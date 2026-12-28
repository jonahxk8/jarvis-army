// Join-to-create: arg parsing, group selection, decision logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  jtcDecision, normalizeJtc, parseJtcArgs, selectGroup,
  staggerDelays, tempChannelName, JTC_MAX_TEMPS_PER_GUILD
} from '../src/jtc.js';
import { seededRng } from '../src/lines.js';

test('parseJtcArgs: show/off/set/defaults/clamps', () => {
  assert.deepEqual(parseJtcArgs(''), { action: 'show' });
  assert.deepEqual(parseJtcArgs('off'), { action: 'off' });
  assert.deepEqual(parseJtcArgs('<#123456789>'),
    { action: 'set', channelId: '123456789', min: 3, max: 5 });
  assert.deepEqual(parseJtcArgs('<#123456789> 2 4'),
    { action: 'set', channelId: '123456789', min: 2, max: 4 });
  assert.equal(parseJtcArgs('nonsense').action, 'usage');
  assert.deepEqual(normalizeJtc({ channelId: '1', min: 9, max: 2 }),
    { channelId: '1', min: 9, max: 9 });
  assert.equal(normalizeJtc(null), null);
  assert.equal(normalizeJtc({}), null);
});

test('selectGroup: awake free bots, min-max count, no yanking', () => {
  const cands = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `a${i}` })),
    { id: 'sleepy', asleep: true },
    { id: 'busy', inVoice: true }
  ];
  for (let i = 0; i < 40; i++) {
    const picked = selectGroup(cands, { min: 3, max: 5, rng: seededRng(`g${i}`) });
    assert.ok(picked.length >= 3 && picked.length <= 5, `${picked.length}`);
    assert.ok(picked.every((c) => !c.asleep && !c.inVoice));
  }
  // Owner may wake sleepers to fill the group; others may not.
  const few = [{ id: 'a' }, { id: 's1', asleep: true }, { id: 's2', asleep: true }];
  assert.equal(selectGroup(few, { min: 3, max: 3, rng: seededRng('o') }).length, 1);
  assert.equal(
    selectGroup(few, { min: 3, max: 3, rng: seededRng('o'), isOwner: true }).length, 3);
});

test('jtcDecision: create/cleanup/caps/bots ignored', () => {
  const config = { channelId: 'lobby', min: 3, max: 5 };
  const base = { config, temps: [], guildId: 'g1', userId: 'u1' };
  assert.equal(jtcDecision({ ...base, newChannelId: 'lobby' }).action, 'create');
  assert.equal(jtcDecision({ ...base, newChannelId: 'other' }).action, 'none');
  assert.equal(jtcDecision({ ...base, newChannelId: 'lobby', isBot: true }).action, 'none');
  assert.equal(jtcDecision({ ...base, config: null, newChannelId: 'lobby' }).action, 'none');
  // Same user already has a temp -> move back, no second temp.
  const mine = [{ channelId: 't1', guildId: 'g1', ownerId: 'u1' }];
  assert.equal(
    jtcDecision({ ...base, temps: mine, newChannelId: 'lobby' }).action,
    'move-existing');
  // Guild cap.
  const full = Array.from({ length: JTC_MAX_TEMPS_PER_GUILD }, (_, i) => ({
    channelId: `t${i}`, guildId: 'g1', ownerId: `x${i}`
  }));
  assert.equal(
    jtcDecision({ ...base, temps: full, newChannelId: 'lobby' }).action, 'full');
  // Cleanup only when no humans remain in the temp.
  const temps = [{ channelId: 't1', guildId: 'g1', ownerId: 'u9' }];
  assert.equal(jtcDecision({
    ...base, temps, oldChannelId: 't1', newChannelId: null, humansInOld: 0
  }).action, 'cleanup');
  assert.equal(jtcDecision({
    ...base, temps, oldChannelId: 't1', newChannelId: null, humansInOld: 2
  }).action, 'none');
});

test('temp name + stagger delays are sane', () => {
  assert.equal(tempChannelName('sam'), "sam's vc");
  assert.equal(tempChannelName('@everyone'), "everyone's vc");
  const d = staggerDelays(5, seededRng('s'));
  assert.equal(d.length, 5);
  assert.ok(d.every((x) => x >= 300 && x <= 2400));
});
