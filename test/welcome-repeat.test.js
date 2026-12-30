// Welcome squad + repeat mode tests: election, batching/cooldown,
// rejoin rules, config parsing; repeat eligibility/filter/rate/
// unison cap and transforms. Pure logic — no Discord.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createWelcomeBatcher, electGreeters, parseWelcomeArgs, rejoinDecision,
  welcomeMessage
} from '../src/welcome.js';
import {
  alternatingCase, containsBlocked, funniestFragment, parseRepeatArgs,
  repeatDecision, repeatEligibility, repeatTransform, resolveRepeatMode,
  stripMentions
} from '../src/repeat.js';
import {
  resolveSetting, setChannelSetting
} from '../src/config.js';

const joiner = (n, extra = {}) => ({
  id: `u${n}`, name: `sam${n}`, mention: `<@u${n}>`, ...extra
});

test('welcomeMessage: personal, welcome-back, group with cap', () => {
  const one = welcomeMessage([joiner(1)],
    { server: '/uhh', rng: () => 0 });
  assert.match(one.text, /<@u1>/);
  assert.match(one.text, /\/uhh|welcome/);
  assert.equal(one.kind, 'welcome');

  const back = welcomeMessage([joiner(1)],
    { server: '/uhh', rng: () => 0, welcomeBack: true });
  assert.equal(back.kind, 'welcome-back');
  assert.match(back.text, /BACK|back|returned|respawned|crawled/);

  const group = welcomeMessage(
    Array.from({ length: 9 }, (_, i) => joiner(i)),
    { server: '/uhh', rng: () => 0 });
  assert.equal(group.kind, 'group');
  assert.match(group.text, /\+4 more/, 'names capped at 5 + remainder');

  assert.equal(welcomeMessage([]), null);
});

test('welcome batcher: dedupe, batch window, cooldown, raid cooldown', () => {
  const batcher = createWelcomeBatcher({
    batchMs: 8000, cooldownMs: 60_000, raidCooldownMs: 300_000, raidSize: 8
  });
  const t0 = 1_000_000;
  batcher.add('g1', joiner(1), t0);
  batcher.add('g1', joiner(1), t0 + 100); // mother + army duplicate
  batcher.add('g1', joiner(2), t0 + 200);
  assert.equal(batcher.pendingCount('g1'), 2, 'duplicate join deduped');
  assert.equal(batcher.take('g1', t0 + 1000), null, 'not due yet');
  const batch = batcher.take('g1', t0 + 8000);
  assert.equal(batch.length, 2);
  // Joins during cooldown queue for after it, not immediate spam.
  const queued = batcher.add('g1', joiner(3), t0 + 9000);
  assert.ok(queued.flushInMs >= 50_000, `flushInMs ${queued.flushInMs}`);
  assert.equal(batcher.take('g1', t0 + 20_000), null);
  assert.equal(batcher.take('g1', t0 + 68_000).length, 1);

  // Raid-sized batch earns the long cooldown.
  const raid = createWelcomeBatcher({
    batchMs: 1000, cooldownMs: 60_000, raidCooldownMs: 300_000, raidSize: 8
  });
  for (let i = 0; i < 12; i++) raid.add('g', joiner(i), t0);
  assert.equal(raid.take('g', t0 + 1000).length, 12);
  assert.equal(raid.cooldownUntil('g'), t0 + 1000 + 300_000);
});

test('rejoinDecision: spam guard, welcome-back window, fresh after', () => {
  const now = 10 * 24 * 60 * 60_000;
  assert.deepEqual(rejoinDecision({ lastWelcomedAt: 0, now }),
    { welcome: true, welcomeBack: false });
  assert.equal(rejoinDecision(
    { lastWelcomedAt: now - 10 * 60_000, now }).welcome, false,
  'leave/rejoin spam gets silence');
  assert.deepEqual(rejoinDecision(
    { lastWelcomedAt: now - 2 * 60 * 60_000, now }),
  { welcome: true, welcomeBack: true });
  assert.deepEqual(rejoinDecision(
    { lastWelcomedAt: now - 30 * 24 * 60 * 60_000, now }),
  { welcome: true, welcomeBack: false });
});

test('electGreeters: lead + up to 2 side, avoids repeat lead', () => {
  const pool = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const { lead, side } = electGreeters(pool, { rng: () => 0.5 });
  assert.ok(lead);
  assert.equal(side.length, 2);
  assert.ok(!side.some((e) => e.id === lead.id));
  const solo = electGreeters([{ id: 'a' }], { rng: () => 0 });
  assert.equal(solo.lead.id, 'a');
  assert.equal(solo.side.length, 0);
  assert.equal(electGreeters([]).lead, null);
  // Last lead is rotated out when others exist.
  let rotated = false;
  for (let i = 0; i < 50; i++) {
    const pick2 = electGreeters(pool, { rng: Math.random, lastLeadId: 'a' });
    if (pick2.lead.id !== 'a') rotated = true;
    assert.notEqual(pick2.lead.id, 'a');
  }
  assert.ok(rotated);
});

test('parseWelcomeArgs: show/on/off/test/channel/reset/junk', () => {
  assert.deepEqual(parseWelcomeArgs([]), { ok: true, action: 'show' });
  assert.deepEqual(parseWelcomeArgs(['off']), { ok: true, action: 'off' });
  assert.deepEqual(parseWelcomeArgs(['test']), { ok: true, action: 'test' });
  assert.deepEqual(parseWelcomeArgs(['<#123456789>']),
    { ok: true, action: 'channel', channelId: '123456789' });
  assert.deepEqual(parseWelcomeArgs(['reset']), { ok: true, action: 'reset' });
  assert.equal(parseWelcomeArgs(['banana']).ok, false);
});

test('repeatEligibility: guardrails all fire', () => {
  const base = { content: 'ranked is actually a horror game' };
  assert.equal(repeatEligibility(base).ok, true);
  assert.equal(repeatEligibility({ ...base, isBot: true }).reason, 'bot');
  assert.equal(repeatEligibility({ ...base, commandLike: true }).reason, 'command');
  assert.equal(repeatEligibility({ ...base, interact: false }).reason, 'interact-off');
  assert.equal(repeatEligibility({ ...base, enabled: false }).reason, 'disabled');
  assert.equal(repeatEligibility({ content: 'hi' }).reason, 'too-short');
  assert.equal(repeatEligibility(
    { content: 'x'.repeat(200) }).reason, 'too-long');
  assert.equal(repeatEligibility(
    { content: 'check this https://example.com lol' }).reason, 'link');
  assert.equal(repeatEligibility(
    { content: 'join discord.gg/uhh rn' }).reason, 'link');
  assert.equal(repeatEligibility(
    { content: 'my password is hunter2 ok' }).reason, 'sensitive');
  assert.equal(repeatEligibility(
    { content: '<@123456> <@&789>' }).reason, 'only-mentions');
  assert.equal(repeatEligibility({ content: '💀💀💀' }).reason, 'no-words');
});

test('repeat filter: slurs/hate never echo, normal slang fine', () => {
  assert.equal(containsBlocked('shut up n1gga'), true);
  assert.equal(containsBlocked('kys bro'), true);
  assert.equal(containsBlocked('go die lol'), true);
  assert.equal(containsBlocked('nah thats crazy fr'), false);
  assert.equal(containsBlocked('bro is cooked 💀'), false);
  assert.equal(repeatEligibility(
    { content: 'shut up n1gga fr' }).reason, 'blocked');
});

test('stripMentions: pings removed, names kept when known', () => {
  assert.equal(stripMentions('@everyone look at this'), 'look at this');
  assert.equal(stripMentions('<@111> said hi <@&222>'), 'said hi');
  assert.equal(
    stripMentions('<@111> said hi', { 111: 'sam' }), '@sam said hi');
});

test('repeatTransform: styles produce the twist', () => {
  assert.equal(alternatingCase('hello there'), 'hElLo tHeRe');
  assert.deepEqual(
    repeatTransform('ranked is pain', { style: 'exact' }),
    { style: 'exact', text: 'ranked is pain' });
  const suffix = repeatTransform('ranked is pain',
    { style: 'suffix', rng: () => 0 });
  assert.match(suffix.text, /^ranked is pain /);
  assert.equal(funniestFragment('i went to the store, and then everything exploded'),
    'everything exploded');
  const frag = repeatTransform(
    'i went to the store, and then everything exploded',
    { style: 'fragment', rng: () => 0 });
  assert.match(frag.text, /everything exploded/);
  // Mentions stripped in every style.
  assert.ok(!repeatTransform('@everyone ranked is pain',
    { style: 'exact' }).text.includes('@everyone'));
});

test('repeatDecision: rate, cooldowns, unison cap, budget', () => {
  const msg = { content: 'ranked is actually a horror game', now: 1_000_000 };
  // Rate 0 never repeats; rate 1 always (eligible).
  assert.equal(repeatDecision({ ...msg, rate: 0, rng: () => 0 }).repeat, false);
  const yes = repeatDecision({ ...msg, rate: 1, rng: () => 0.5 });
  assert.equal(yes.repeat, true);
  assert.equal(yes.voices, 1);
  // Cooldowns.
  assert.equal(repeatDecision({
    ...msg, rate: 1, rng: () => 0, lastUserRepeatAt: msg.now - 1000
  }).reason, 'user-cooldown');
  assert.equal(repeatDecision({
    ...msg, rate: 1, rng: () => 0, lastChannelRepeatAt: msg.now - 1000
  }).reason, 'channel-cooldown');
  // No awake bots / no budget.
  assert.equal(repeatDecision(
    { ...msg, rate: 1, rng: () => 0, awakeBots: 0 }).reason, 'no-awake-bots');
  assert.equal(repeatDecision(
    { ...msg, rate: 1, rng: () => 0, budgetRoom: 0 }).reason, 'no-awake-bots');
  // Unison: low rolls trigger it, capped by pool and budget.
  const unison = repeatDecision({
    ...msg, rate: 1, awakeBots: 5, budgetRoom: 5,
    rng: (() => { const v = [0, 0, 0, 0, 0, 0]; let i = 0; return () => v[i++]; })()
  });
  assert.ok(unison.voices >= 2 && unison.voices <= 3,
    `voices ${unison.voices}`);
  const capped = repeatDecision({
    ...msg, rate: 1, awakeBots: 5, budgetRoom: 2,
    rng: (() => { const v = [0, 0, 0, 0, 0, 0]; let i = 0; return () => v[i++]; })()
  });
  assert.ok(capped.voices <= 2, 'budget caps unison');
  // Default rate is low: most eligible messages pass by.
  let repeats = 0;
  for (let i = 0; i < 1000; i++) {
    if (repeatDecision({ ...msg, awakeBots: 3, budgetRoom: 3 }).repeat) repeats++;
  }
  assert.ok(repeats > 30 && repeats < 160, `default-rate repeats ${repeats}/1000`);
});

test('parseRepeatArgs: show/on/off/rate/mode/global/junk', () => {
  assert.deepEqual(parseRepeatArgs([]),
    { ok: true, action: 'show', scope: 'channel' });
  assert.deepEqual(parseRepeatArgs(['off']),
    { ok: true, action: 'off', scope: 'channel' });
  assert.deepEqual(parseRepeatArgs(['rate', '0.2']),
    { ok: true, action: 'rate', scope: 'channel', value: 0.2 });
  assert.deepEqual(parseRepeatArgs(['0.5']),
    { ok: true, action: 'rate', scope: 'channel', value: 0.5 });
  assert.deepEqual(parseRepeatArgs(['mode', 'random']),
    { ok: true, action: 'mode', scope: 'channel', mode: 'random',
      value: undefined });
  assert.deepEqual(parseRepeatArgs(['mode', 'exact', '25%']),
    { ok: true, action: 'mode', scope: 'channel', mode: 'exact',
      value: 0.25 });
  assert.deepEqual(parseRepeatArgs(['global', 'mode', 'random', '0.3']),
    { ok: true, action: 'mode', scope: 'global', mode: 'random',
      value: 0.3 });
  assert.deepEqual(parseRepeatArgs(['random']),
    { ok: true, action: 'mode', scope: 'channel', mode: 'random',
      value: undefined });
  assert.equal(parseRepeatArgs(['rate', '2']).ok, false);
  assert.equal(parseRepeatArgs(['mode', 'banana']).ok, false);
  assert.equal(parseRepeatArgs(['banana']).ok, false);
});

test('repeat modes: exact verbatim, twist never plain, random flips', () => {
  const text = 'ranked is actually a horror game';
  assert.deepEqual(repeatTransform(text, { mode: 'exact' }),
    { style: 'exact', text });
  // Exact still strips pings (safety beats literal).
  assert.equal(
    repeatTransform('<@123> ranked is pain fr', { mode: 'exact' }).text,
    'ranked is pain fr');
  for (let i = 0; i < 200; i++) {
    assert.notEqual(repeatTransform(text, { mode: 'twist' }).style,
      'exact');
  }
  const styles = new Set();
  for (let i = 0; i < 200; i++) {
    styles.add(repeatTransform(text, { mode: 'random' }).style);
  }
  assert.ok(styles.has('exact') && styles.size > 1,
    `random styles ${[...styles]}`);
  // Deterministic flip: low roll exact, high roll twist.
  assert.equal(repeatTransform(text,
    { mode: 'random', rng: () => 0 }).style, 'exact');
  assert.notEqual(repeatTransform(text,
    { mode: 'random', rng: () => 0.99 }).style, 'exact');
});

test('repeatDecision: mode off/exact/random + safety in every mode', () => {
  const msg = { content: 'ranked is actually a horror game',
    now: 1_000_000, rate: 1 };
  assert.equal(repeatDecision({ ...msg, mode: 'off', rng: () => 0 })
    .repeat, false);
  const exact = repeatDecision({ ...msg, mode: 'exact', rng: () => 0.5 });
  assert.equal(exact.text, msg.content);
  assert.equal(exact.mode, 'exact');
  const random = repeatDecision({ ...msg, mode: 'random',
    rng: (() => { const v = [0, 0, 0.9, 0.9]; let i = 0;
      return () => v[i++]; })() });
  assert.equal(random.repeat, true);
  assert.ok(random.delayMs >= 400 && random.delayMs <= 4000,
    `random delay ${random.delayMs}`);
  // Safety holds even in exact/random: links, slurs, commands, long.
  for (const mode of ['exact', 'random', 'twist']) {
    for (const content of [
      'check https://example.com now please',
      '!repeat mode exact please now',
      'x'.repeat(200)
    ]) {
      assert.equal(repeatDecision({ content, mode, rate: 1,
        commandLike: content.startsWith('!'), rng: () => 0 }).repeat,
      false, `${mode}: ${content.slice(0, 24)}`);
    }
  }
});

test('repeat mode resolution: channel > global, legacy off, config sync', () => {
  assert.equal(resolveRepeatMode({}, 'random'), 'random');
  assert.equal(resolveRepeatMode({ repeatMode: 'exact' }, 'random'),
    'exact');
  assert.equal(resolveRepeatMode({ repeatEnabled: false }, 'random'),
    'off');
  assert.equal(resolveRepeatMode({ repeatMode: null }, undefined),
    'twist');
  const state = { channels: {}, guilds: {},
    repeatGlobal: { mode: 'random', rate: 0.3 } };
  assert.equal(resolveSetting(state, 'repeatMode',
    { channelId: 'c1' }), 'random');
  assert.equal(resolveSetting(state, 'repeatRate',
    { channelId: 'c1' }), 0.3);
  setChannelSetting(state, 'c1', 'repeatMode', 'off');
  assert.equal(state.channels.c1.repeatEnabled, false);
  setChannelSetting(state, 'c1', 'repeatEnabled', true);
  assert.equal(state.channels.c1.repeatMode, 'twist');
  assert.equal(setChannelSetting(state, 'c1', 'repeatMode', 'banana'),
    undefined);
});
