// Voice identity: seeded per-bot TTS profiles on the free stack,
// stored overrides + legacy pitch, spoken-text normalization, and
// the one-speaker-per-channel speech lock. Pure module, fixed
// seeds/clocks everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_LANGS, VOICE_PRESETS, VOICE_PRESET_IDS, VOICE_VARIANTS,
  createSpeechLock, describeVoiceProfile, normalizeVoiceProfile,
  setVoiceTrait, speechPriority, spokenText, voiceProfileFor,
  voiceTestLine
} from '../src/voice-profile.js';
import { seededRng } from '../src/util.js';

const bot = (id, extra = {}) => ({ id, label: id, ...extra });
const signature = (p) =>
  [p.preset, p.pitch, p.rate, p.lang, p.variant, p.energy, p.pauseMs].join(':');
const CORNY = /\b(xd|uwu|rawr|yeet|skibidi|gyatt|main character|touch grass|say less|locked in|you got this|good vibes|fellow humans|lets gooo)\b|!!/i;

test('presets: exact eight, full fields, in range, distinct', () => {
  assert.deepEqual([...VOICE_PRESET_IDS].sort(),
    ['chill', 'deep', 'dry', 'high', 'hyper', 'normal', 'robot-ish', 'warm']);
  for (const [id, p] of Object.entries(VOICE_PRESETS)) {
    assert.ok(p.pitch >= 0.5 && p.pitch <= 1.8, `${id} pitch`);
    assert.ok(p.rate >= 0.6 && p.rate <= 1.6, `${id} rate`);
    assert.ok(VOICE_LANGS.includes(p.lang), `${id} lang`);
    assert.ok(VOICE_VARIANTS.includes(p.variant), `${id} variant`);
    assert.ok(p.energy >= 0 && p.energy <= 1, `${id} energy`);
    assert.ok(p.pauseMs >= 0 && p.pauseMs <= 1200, `${id} pauseMs`);
    assert.ok(p.description && !CORNY.test(p.description), `${id} description`);
  }
  const sigs = new Set(Object.values(VOICE_PRESETS).map(signature));
  assert.equal(sigs.size, 8);
  // Flavor sanity: deep is low, hyper is fast/wired, dry pauses.
  assert.ok(VOICE_PRESETS.deep.pitch < VOICE_PRESETS.normal.pitch);
  assert.ok(VOICE_PRESETS.high.pitch > VOICE_PRESETS.normal.pitch);
  assert.ok(VOICE_PRESETS.hyper.rate > VOICE_PRESETS.chill.rate);
  assert.ok(VOICE_PRESETS.hyper.energy > VOICE_PRESETS.dry.energy);
  assert.ok(VOICE_PRESETS.dry.pauseMs > VOICE_PRESETS.hyper.pauseMs);
});

test('normalizeVoiceProfile: partial, aliases, clamps, garbage', () => {
  assert.deepEqual(normalizeVoiceProfile(null), {});
  assert.deepEqual(normalizeVoiceProfile('banana'), {});
  assert.deepEqual(normalizeVoiceProfile({ pitch: 'banana', nope: 1 }), {});
  assert.deepEqual(normalizeVoiceProfile({ pitch: 0.8 }), { pitch: 0.8 });
  // Clamps + numeric strings + percent energy + pause seconds.
  assert.deepEqual(
    normalizeVoiceProfile({ pitch: 9, rate: '0.1', energy: 80, pause: '0.3s' }),
    { pitch: 1.8, rate: 0.6, energy: 0.8, pauseMs: 300 });
  assert.deepEqual(normalizeVoiceProfile({ energy: 0.25, pauseMs: 99999 }),
    { energy: 0.25, pauseMs: 1200 });
  // Lang aliases/case, unsupported falls back to en-US.
  assert.equal(normalizeVoiceProfile({ language: 'EN_gb' }).lang, 'en-GB');
  assert.equal(normalizeVoiceProfile({ lang: 'british' }).lang, 'en-GB');
  assert.equal(normalizeVoiceProfile({ lang: 'pt-br' }).lang, 'pt-BR');
  assert.equal(normalizeVoiceProfile({ lang: 'xx-YY' }).lang, 'en-US');
  for (const lang of VOICE_LANGS) {
    assert.equal(normalizeVoiceProfile({ lang }).lang, lang);
  }
  // Variant aliases kept, garbage variant dropped.
  assert.equal(normalizeVoiceProfile({ variant: 'monotone' }).variant, 'flat');
  assert.deepEqual(normalizeVoiceProfile({ variant: 'sparkly' }), {});
});

test('normalizeVoiceProfile: preset bakes values, fields override', () => {
  const deep = normalizeVoiceProfile({ preset: 'deep' });
  assert.equal(deep.preset, 'deep');
  assert.equal(deep.pitch, VOICE_PRESETS.deep.pitch);
  assert.equal(deep.lang, VOICE_PRESETS.deep.lang);
  assert.equal(deep.pauseMs, VOICE_PRESETS.deep.pauseMs);
  const tweaked = normalizeVoiceProfile({ preset: 'robot', pitch: 0.7 });
  assert.equal(tweaked.preset, 'robot-ish');
  assert.equal(tweaked.pitch, 0.7);
  assert.equal(tweaked.variant, 'flat');
  // String raw is a preset name.
  assert.equal(normalizeVoiceProfile('chill').preset, 'chill');
  // Garbage preset dropped, other fields survive.
  assert.deepEqual(normalizeVoiceProfile({ preset: 'wizard', rate: 1.2 }),
    { rate: 1.2 });
});

test('voiceProfileFor: stable, rename-safe, label fallback', () => {
  const a = voiceProfileFor(bot('b1', { label: 'jarvis' }));
  assert.deepEqual(a, voiceProfileFor(bot('b1', { label: 'jarvis' })));
  // Rename: same id, new label -> same voice, new label.
  const renamed = voiceProfileFor(bot('b1', { label: 'friday' }));
  assert.equal(signature(renamed), signature(a));
  assert.equal(renamed.seed, a.seed);
  assert.equal(renamed.label, 'friday');
  // No id: label seeds it, stable per label.
  assert.deepEqual(voiceProfileFor('jarvis'), voiceProfileFor({ label: 'jarvis' }));
  assert.notEqual(signature(voiceProfileFor('jarvis')),
    signature(voiceProfileFor('friday')));
  // Resolved shape is exactly the documented contract.
  assert.deepEqual(Object.keys(a).sort(),
    ['energy', 'label', 'lang', 'pauseMs', 'pitch', 'preset',
      'rate', 'seed', 'stored', 'variant']);
  assert.deepEqual(a.stored, {});
});

test('voiceProfileFor: bots clearly differ from each other', () => {
  const bots = Array.from({ length: 12 }, (_, i) => bot(`b${i + 1}`));
  const profiles = bots.map(voiceProfileFor);
  const sigs = new Set(profiles.map(signature));
  assert.ok(sigs.size >= 11, `only ${sigs.size} distinct voices`);
  assert.ok(new Set(profiles.map((p) => p.lang)).size >= 3, 'lang spread');
  assert.ok(new Set(profiles.map((p) => p.variant)).size >= 3, 'variant spread');
  const pitches = profiles.map((p) => p.pitch);
  assert.ok(Math.max(...pitches) - Math.min(...pitches) >= 0.3, 'pitch spread');
  // Any two bots differ in several audible fields, not just one.
  for (let i = 0; i < profiles.length; i++) {
    for (let j = i + 1; j < profiles.length; j++) {
      const diffs = ['pitch', 'rate', 'lang', 'variant', 'energy']
        .filter((f) => profiles[i][f] !== profiles[j][f]).length;
      assert.ok(diffs >= 3, `b${i + 1} vs b${j + 1}: ${diffs} diffs`);
    }
  }
  for (const p of profiles) {
    assert.ok(p.pitch >= 0.5 && p.pitch <= 1.8);
    assert.ok(p.rate >= 0.6 && p.rate <= 1.6);
    assert.ok(p.energy >= 0 && p.energy <= 1);
    assert.ok(p.pauseMs >= 0 && p.pauseMs <= 1200);
    assert.ok(VOICE_LANGS.includes(p.lang));
    // Seeded lang stays an English variant; other langs are owner-set.
    assert.ok(p.lang.startsWith('en'), p.lang);
  }
});

test('voiceProfileFor: personality archetype and traits bias voice', () => {
  const hyper = voiceProfileFor(bot('same', { personality: { archetype: 'hyper' } }));
  const dry = voiceProfileFor(bot('same', { personality: { archetype: 'dry' } }));
  assert.equal(hyper.preset, 'hyper');
  assert.equal(dry.preset, 'dry');
  assert.ok(hyper.rate > dry.rate);
  assert.ok(hyper.energy > dry.energy);
  assert.ok(hyper.pauseMs < dry.pauseMs);
  assert.ok(hyper.pitch > dry.pitch);
  // Same archetype, different bots: still individual.
  const hyper2 = voiceProfileFor(bot('other', { personality: { archetype: 'hyper' } }));
  assert.notEqual(signature(hyper), signature(hyper2));
  // Energy trait alone moves rate/energy/pause monotonically.
  const low = voiceProfileFor(bot('same', { personality: { energy: 0.05 } }));
  const high = voiceProfileFor(bot('same', { personality: { energy: 0.95 } }));
  assert.ok(high.energy > low.energy);
  assert.ok(high.rate > low.rate);
  assert.ok(high.pauseMs < low.pauseMs);
  // Archetype spelling variants resolve.
  assert.equal(
    voiceProfileFor(bot('x', { personality: { archetype: 'mean girl' } })).preset,
    'high');
});

test('voiceProfileFor: stored overrides and legacy pitch merge', () => {
  const seeded = voiceProfileFor(bot('b7'));
  // Partial override: only that field changes.
  const tweaked = voiceProfileFor(bot('b7', { voice: { lang: 'ja' } }));
  assert.equal(tweaked.lang, 'ja');
  assert.equal(tweaked.pitch, seeded.pitch);
  assert.equal(tweaked.rate, seeded.rate);
  assert.deepEqual(tweaked.stored, { lang: 'ja' });
  // Stored preset: exact preset values, no seeded jitter.
  const deep = voiceProfileFor(bot('b7', { voice: { preset: 'deep' } }));
  assert.equal(deep.preset, 'deep');
  assert.equal(deep.pitch, VOICE_PRESETS.deep.pitch);
  assert.equal(deep.rate, VOICE_PRESETS.deep.rate);
  assert.equal(deep.lang, VOICE_PRESETS.deep.lang);
  // Legacy pitch honored when no voice pitch stored...
  const legacy = voiceProfileFor(bot('b7', { pitch: 0.85 }));
  assert.equal(legacy.pitch, 0.85);
  assert.equal(legacy.rate, seeded.rate);
  const legacyTweaked = voiceProfileFor(
    bot('b7', { pitch: 0.85, voice: { rate: 1.3 } }));
  assert.equal(legacyTweaked.pitch, 0.85);
  assert.equal(legacyTweaked.rate, 1.3);
  // ...but stored voice pitch and stored preset both win over it.
  assert.equal(
    voiceProfileFor(bot('b7', { pitch: 0.85, voice: { pitch: 1.2 } })).pitch, 1.2);
  assert.equal(
    voiceProfileFor(bot('b7', { pitch: 1.3, voice: { preset: 'deep' } })).pitch,
    VOICE_PRESETS.deep.pitch);
  // Legacy pitch clamps like everything else.
  assert.equal(voiceProfileFor(bot('b7', { pitch: 5 })).pitch, 1.8);
});

test('setVoiceTrait: sets, presets, tweaks, resets, no mutation', () => {
  const b = bot('b1', { voice: { pitch: 0.8 } });
  const rate = setVoiceTrait(b, 'rate', '1.25');
  assert.equal(rate.ok, true);
  assert.equal(rate.error, null);
  assert.deepEqual(rate.voice, { pitch: 0.8, rate: 1.25 });
  assert.deepEqual(b.voice, { pitch: 0.8 }, 'bot record untouched');

  assert.equal(setVoiceTrait(b, 'language', 'en-gb').voice.lang, 'en-GB');
  assert.equal(setVoiceTrait(b, 'variant', 'soft').voice.variant, 'soft');
  assert.equal(setVoiceTrait(b, 'energy', 80).voice.energy, 0.8);
  assert.equal(setVoiceTrait(b, 'pause', '300ms').voice.pauseMs, 300);
  assert.equal(setVoiceTrait(b, 'pauseMs', '0.45s').voice.pauseMs, 450);
  assert.equal(setVoiceTrait(b, 'pitch', 9).voice.pitch, 1.8, 'clamps');

  // Preset application replaces stored shape with baked values,
  // then individual tweaks land on top and keep the preset name.
  const preset = setVoiceTrait(b, 'preset', 'deep');
  assert.equal(preset.voice.preset, 'deep');
  assert.equal(preset.voice.pitch, VOICE_PRESETS.deep.pitch);
  assert.equal(preset.voice.lang, VOICE_PRESETS.deep.lang);
  const tweaked = setVoiceTrait(
    bot('b1', { voice: preset.voice }), 'pitch', 0.66);
  assert.equal(tweaked.voice.preset, 'deep');
  assert.equal(tweaked.voice.pitch, 0.66);
  assert.equal(tweaked.voice.rate, VOICE_PRESETS.deep.rate);

  // Reset: field back to seeded (no preset) or preset base.
  assert.deepEqual(
    setVoiceTrait(b, 'pitch', 'reset').voice, {});
  const presetReset = setVoiceTrait(
    bot('b1', { voice: tweaked.voice }), 'pitch', 'reset');
  assert.equal(presetReset.voice.pitch, VOICE_PRESETS.deep.pitch);
  assert.deepEqual(setVoiceTrait(b, 'preset', 'reset').voice, {});
});

test('setVoiceTrait: invalid input errors dry, voice unchanged', () => {
  const b = bot('b1', { voice: { pitch: 0.8 } });
  for (const [trait, value] of [
    ['nonsense', 1], ['preset', 'wizard'], ['lang', 'xx-YY'],
    ['variant', 'sparkly'], ['pitch', 'banana'], ['rate', null],
    ['energy', {}], ['pause', 'soon']
  ]) {
    const res = setVoiceTrait(b, trait, value);
    assert.equal(res.ok, false, `${trait}=${value}`);
    assert.ok(res.error && !CORNY.test(res.error), res.error);
    assert.deepEqual(res.voice, { pitch: 0.8 });
  }
  assert.match(setVoiceTrait(b, 'preset', 'wizard').error, /deep/);
  assert.match(setVoiceTrait(b, 'lang', 'xx').error, /en-US/);
});

test('describeVoiceProfile: one dry line, bot or profile', () => {
  const profile = voiceProfileFor(bot('b1', { label: 'jarvis' }));
  const line = describeVoiceProfile(profile);
  assert.equal(line, describeVoiceProfile(bot('b1', { label: 'jarvis' })));
  assert.ok(!line.includes('\n'));
  assert.match(line, /jarvis/);
  assert.match(line, new RegExp(profile.preset));
  assert.match(line, /pitch \d\.\d\d/);
  assert.match(line, /rate \d\.\d\d/);
  assert.ok(line.includes(`${profile.lang}/${profile.variant}`), line);
  assert.match(line, /energy \d+%/);
  assert.match(line, /pause \d+ms/);
  assert.ok(!CORNY.test(line), line);
  // Stored shape describes too.
  assert.match(describeVoiceProfile({ preset: 'deep', pitch: 0.72, rate: 0.92, lang: 'en-US' }), /deep/);
});

test('spokenText: slang expands, numbers and meaning survive', () => {
  assert.equal(spokenText('ngl fr that was crazy tbh'),
    'not gonna lie for real that was crazy to be honest');
  assert.equal(spokenText('idk imo rn btw omw'),
    "i don't know in my opinion right now by the way on my way");
  assert.equal(spokenText('wyd hbu'), 'what are you doing how about you');
  assert.equal(spokenText('bc u said pls thx'),
    'because you said please thanks');
  assert.equal(spokenText('get in vc and dm me'),
    'get in voice chat and DM me');
  // ur by context.
  assert.equal(spokenText('ur going to lose'), 'you are going to lose');
  assert.equal(spokenText('ur mic is muted'), 'your mic is muted');
  assert.equal(spokenText('ur welcome'), 'you are welcome');
  // Numbers keep, including decimals and thousands.
  assert.equal(spokenText('paid 42 for 3.5k, like 1,000 total at 3:30'),
    'paid 42 for 3.5k, like 1,000 total at 3:30');
  // Laughs: light token inline, whole-line skull too.
  assert.equal(spokenText('thats funny lol'), 'thats funny ha');
  assert.equal(spokenText('lmaooo nah'), 'ha nah');
  assert.equal(spokenText('💀'), 'ha');
  assert.equal(spokenText('💀😭💀'), 'ha');
});

test('spokenText: pings, links, code, markdown, emoji stripped', () => {
  assert.equal(spokenText('<@123> <@&456> <#789> @everyone @here check this'),
    'check this');
  assert.equal(spokenText('@sam you good'), 'you good');
  assert.equal(spokenText('https://example.com/very/long/path'), '');
  assert.equal(spokenText('discord.gg/uhh'), '');
  assert.equal(spokenText('check https://example.com/x rn'),
    'check right now');
  assert.equal(spokenText('[the clip](https://example.com/x) was clean'),
    'the clip was clean');
  assert.equal(spokenText('run `rm -rf everything` now'), 'run now');
  assert.equal(spokenText('```js\nconst x = 1;\n```'), '');
  assert.equal(spokenText('**bold** and *italic* and ~~gone~~'),
    'bold and italic and gone');
  assert.equal(spokenText('thats funny 💀💀 🔥'), 'thats funny');
  assert.equal(spokenText('🔥🔥🔥'), '');
  assert.equal(spokenText('<:pepe:123456> real'), 'real');
  assert.equal(spokenText(''), '');
  assert.equal(spokenText(null), '');
  assert.equal(spokenText('   '), '');
  assert.equal(spokenText('!!!'), '');
});

test('spokenText: repeats collapse, length caps at boundaries', () => {
  assert.equal(spokenText('soooo noooo wait???'), 'soo noo wait?');
  assert.equal(spokenText('no no no no stop'), 'no no stop');
  assert.equal(spokenText('wait!!! really?!'), 'wait! really?');

  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
  const capped = spokenText(long);
  assert.ok(capped.length <= 180, `${capped.length}`);
  assert.ok(long.startsWith(capped), 'word boundary, no partial word');
  assert.ok(!capped.endsWith(' '));

  const sentences = `${'this is a full sentence about ranked. '.repeat(10)}tail`;
  const sentenceCapped = spokenText(sentences);
  assert.ok(sentenceCapped.length <= 180);
  assert.ok(sentenceCapped.endsWith('.'), sentenceCapped);

  assert.equal(spokenText('hello there friend', { maxChars: 11 }), 'hello there');
  assert.equal(spokenText('hello', { maxChars: 0 }), '');
  // One giant token is not speakable.
  assert.equal(spokenText('abc123'.repeat(50)), '');
});

test('speechPriority: owner > leader > acting leader > normal', () => {
  assert.equal(speechPriority({}), 0);
  assert.equal(speechPriority(), 0);
  assert.ok(speechPriority({ ownerCommand: true })
    > speechPriority({ leader: true }));
  assert.ok(speechPriority({ leader: true })
    > speechPriority({ actingLeader: true }));
  assert.ok(speechPriority({ actingLeader: true }) > speechPriority({}));
  // Flags combine by max, not stacking.
  assert.equal(
    speechPriority({ leader: true, ownerCommand: true }),
    speechPriority({ ownerCommand: true }));
});

test('speech lock: one speaker, FIFO queue, release advances', () => {
  let now = 1000;
  const lock = createSpeechLock({ now: () => now });
  const a = lock.acquire({ guildId: 'g', channelId: 'vc1', botId: 'a' });
  assert.equal(a.ok, true);
  assert.equal(a.granted, true);
  assert.equal(a.position, 0);
  const b = lock.acquire({ channelId: 'vc1', botId: 'b' });
  const c = lock.acquire({ channelId: 'vc1', botId: 'c' });
  assert.equal(b.granted, false);
  assert.equal(b.queued, true);
  assert.equal(b.position, 1);
  assert.equal(c.position, 2);
  assert.equal(lock.queueLength('vc1'), 2);
  assert.equal(lock.current('vc1').botId, 'a');
  // Other channels are independent.
  assert.equal(lock.acquire({ channelId: 'vc2', botId: 'b' }).granted, true);

  now += 5000;
  const released = lock.release(a.token);
  assert.equal(released.ok, true);
  assert.equal(released.released.botId, 'a');
  assert.equal(released.next.botId, 'b');
  assert.equal(released.next.granted, true);
  assert.equal(lock.current('vc1').botId, 'b');
  assert.equal(lock.queueLength('vc1'), 1);

  // Release by key object and by key string.
  assert.equal(lock.release({ channelId: 'vc1', botId: 'b' }).next.botId, 'c');
  assert.equal(lock.release('vc1:c').next, null);
  assert.equal(lock.current('vc1'), null);
  // Unknown token errors, does not throw.
  const bad = lock.release('spk_nope');
  assert.equal(bad.ok, false);
  assert.ok(bad.error);
  // Invalid acquire errors.
  assert.equal(lock.acquire({ channelId: 'vc1' }).ok, false);
  assert.equal(lock.acquire({}).ok, false);
});

test('speech lock: leader jumps queue, never preempts, FIFO in priority', () => {
  const lock = createSpeechLock({ now: () => 0 });
  const speaker = lock.acquire({ channelId: 'vc', botId: 'a' });
  lock.acquire({ channelId: 'vc', botId: 'b' });
  lock.acquire({ channelId: 'vc', botId: 'c' });
  const leader = lock.acquire({
    channelId: 'vc', botId: 'leader',
    priority: speechPriority({ leader: true })
  });
  assert.equal(leader.granted, false, 'no preemption');
  assert.equal(leader.position, 1, 'jumps the queue');
  const owner = lock.acquire({
    channelId: 'vc', botId: 'owner-bot',
    priority: speechPriority({ ownerCommand: true })
  });
  assert.equal(owner.position, 1);
  const leader2 = lock.acquire({
    channelId: 'vc', botId: 'leader2',
    priority: speechPriority({ leader: true })
  });
  assert.equal(leader2.position, 3, 'FIFO within leader priority');
  assert.equal(lock.current('vc').botId, 'a');

  const order = [];
  let res = lock.release(speaker);
  while (res.next) {
    order.push(res.next.botId);
    res = lock.release(res.next);
  }
  assert.deepEqual(order, ['owner-bot', 'leader', 'leader2', 'b', 'c']);
});

test('speech lock: duplicate acquire, queued release, clear', () => {
  const lock = createSpeechLock({ now: () => 0 });
  const a = lock.acquire({ channelId: 'vc', botId: 'a' });
  const again = lock.acquire({ channelId: 'vc', botId: 'a' });
  assert.equal(again.token, a.token);
  assert.equal(again.granted, true);
  const b = lock.acquire({ channelId: 'vc', botId: 'b' });
  const bAgain = lock.acquire({
    channelId: 'vc', botId: 'b', priority: speechPriority({ leader: true })
  });
  assert.equal(bAgain.token, b.token, 'same entry, priority upgraded');
  assert.equal(lock.queueLength('vc'), 1);
  // Releasing a queued entry removes it, speaker unaffected.
  const res = lock.release(b.token);
  assert.equal(res.ok, true);
  assert.equal(res.next, null);
  assert.equal(lock.current('vc').botId, 'a');
  assert.equal(lock.queueLength('vc'), 0);

  lock.acquire({ channelId: 'vc', botId: 'x' });
  lock.acquire({ channelId: 'other', botId: 'y' });
  assert.equal(lock.queueLength(), 1, 'total waiting across channels');
  assert.equal(lock.clear('vc'), 2);
  assert.equal(lock.current('vc'), null);
  assert.equal(lock.clear(), 1);
  assert.equal(lock.clear(), 0);
});

test('speech lock: stale lock and stale queue entries expire', () => {
  let now = 0;
  const lock = createSpeechLock({ now: () => now, staleMs: 30000 });
  lock.acquire({ channelId: 'vc', botId: 'a' });
  lock.acquire({ channelId: 'vc', botId: 'b' });
  now = 20000;
  lock.acquire({ channelId: 'vc', botId: 'c' });
  // a never released; at 31s its lock is stale, b queued at 0 is
  // stale too, c (queued at 20s) gets promoted.
  now = 31000;
  assert.equal(lock.current('vc').botId, 'c');
  assert.equal(lock.queueLength('vc'), 0);
  // Explicit now overrides the clock.
  const lock2 = createSpeechLock({ staleMs: 1000 });
  lock2.acquire({ channelId: 'vc', botId: 'a', now: 0 });
  lock2.acquire({ channelId: 'vc', botId: 'b', now: 500 });
  assert.equal(lock2.current('vc', 1500).botId, 'b');
  assert.equal(lock2.current('vc', 2600), null);
});

test('voiceTestLine: dry, short, stable, flavored, corny-safe', () => {
  const b = bot('b1', { label: 'jarvis' });
  assert.equal(voiceTestLine(b), voiceTestLine(b), 'stable per bot');
  assert.ok(voiceTestLine(b, seededRng(1)));
  assert.ok(voiceTestLine(b, () => 0));
  // Personality flavor shows.
  const dry = bot('same', { personality: { archetype: 'dry' } });
  const hyper = bot('same', { personality: { archetype: 'hyper' } });
  assert.notEqual(voiceTestLine(dry, () => 0), voiceTestLine(hyper, () => 0));
  // Every preset and archetype pool is clean at every roll.
  const archetypes = ['chill', 'hyper', 'dry', 'mean-girl', 'gym-bro',
    'anime-nerd', 'quiet-observer', 'instigator', 'wholesome-real',
    'degenerate-gamer'];
  const bots = [
    ...VOICE_PRESET_IDS.map((preset) => bot(`p-${preset}`, { voice: { preset } })),
    ...archetypes.map((archetype) =>
      bot(`a-${archetype}`, { personality: { archetype } }))
  ];
  for (const candidate of bots) {
    for (const roll of [0, 0.34, 0.67, 0.99]) {
      const line = voiceTestLine(candidate, () => roll);
      assert.ok(line.length > 0 && line.length <= 60, line);
      assert.ok(!CORNY.test(line), line);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(line), line);
      assert.equal(spokenText(line), line, `speakable as-is: ${line}`);
    }
  }
});
