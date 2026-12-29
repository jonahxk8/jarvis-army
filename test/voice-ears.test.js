// VC ears: Groq Whisper STT path (mock fetch, no real API), VAD,
// echo guards, rate limits, name-call routing, claim/queue, and
// the !listen toggle helpers. Audio decode itself needs
// prism-media + a live VC, so the pipeline is tested from decoded
// PCM (processVoiceUtterance) with synthetic audio.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// voice.js -> core.js needs env at module load.
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
delete process.env.AI_MODE;
delete process.env.GROQ_API_KEY;
const voice = await import('../src/voice.js');
const {
  analyzePcm, capSpokenReply, cleanTranscript, createEarsRateLimiter,
  createUtteranceClaim, createUtteranceQueue, describeEars, echoDecision,
  isArmyBotId, listen, listenerSummary, markBotSpeaking, parseListenArg,
  processVoiceUtterance, registerArmyBotIds, resetEarsState,
  resolveSttConfig, routeVoiceUtterance, setListenerState, transcribe
} = voice;

const GROQ_STT = {
  enabled: true, provider: 'groq',
  baseUrl: 'https://api.groq.com/openai/v1',
  model: 'whisper-large-v3-turbo', key: 'test-key'
};

// Synthetic 48kHz stereo s16le PCM.
function pcm({ ms = 1000, amplitude = 0.3, freq = 220 } = {}) {
  const frames = Math.floor(48000 * ms / 1000);
  const buf = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(
      Math.sin(2 * Math.PI * freq * i / 48000) * amplitude * 32767);
    buf.writeInt16LE(sample, i * 4);
    buf.writeInt16LE(sample, i * 4 + 2);
  }
  return buf;
}
const speechPcm = () => pcm({ ms: 1200, amplitude: 0.35 });

test('STT config: free-only gate, groq defaults, doctor line', () => {
  assert.equal(resolveSttConfig({}, null).enabled, false);
  assert.equal(resolveSttConfig({}, null).reason, 'ai-mode-off');
  assert.equal(
    resolveSttConfig({ AI_MODE: 'free' }, null).reason, 'no-key');
  const groq = resolveSttConfig(
    { AI_MODE: 'free', GROQ_API_KEY: 'k' }, null);
  assert.equal(groq.enabled, true);
  assert.equal(groq.provider, 'groq');
  assert.equal(groq.baseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(groq.model, 'whisper-large-v3-turbo');
  // Key present but AI_MODE=off: hard off.
  assert.equal(resolveSttConfig(
    { AI_MODE: 'off', GROQ_API_KEY: 'k' }, null).enabled, false);
  // Key alone auto-enables ears (v3.5.1).
  assert.equal(resolveSttConfig({ GROQ_API_KEY: 'k' }, null).enabled, true);

  assert.match(describeEars({ env: {}, cfg: null }),
    /ears off — speak-only.*GROQ_API_KEY/);
  const on = describeEars({
    env: { AI_MODE: 'free', GROQ_API_KEY: 'secret-key' }, cfg: null,
    attached: 1, set: 2
  });
  assert.match(on, /ears on — groq whisper/);
  assert.ok(!on.includes('secret-key'), 'doctor never shows the key');
});

test('transcribe: mock Groq fetch, form shape, cleaned text', async () => {
  resetEarsState();
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return {
      ok: true, status: 200,
      json: async () => ({ text: '  zo you there  ' })
    };
  };
  const text = await transcribe(speechPcm(), { fetchImpl, stt: GROQ_STT });
  assert.equal(text, 'zo you there');
  assert.equal(seen.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(seen.init.headers.authorization, 'Bearer test-key');
  assert.equal(seen.init.body.get('model'), 'whisper-large-v3-turbo');
  assert.ok(seen.init.body.get('file'));
});

test('transcribe: ears off = empty + no fetch; 429 arms cooldown', async () => {
  resetEarsState();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: false, status: 429, json: async () => ({}) };
  };
  assert.equal(await transcribe(speechPcm(),
    { fetchImpl, stt: { enabled: false } }), '');
  assert.equal(calls, 0);
  await assert.rejects(
    transcribe(speechPcm(), { fetchImpl, stt: GROQ_STT, now: 1000 }),
    /stt 429/);
  assert.equal(calls, 1);
  // Cooling down: no further API calls.
  assert.equal(await transcribe(speechPcm(),
    { fetchImpl, stt: GROQ_STT, now: 2000 }), '');
  assert.equal(calls, 1);
  resetEarsState();
});

test('cleanTranscript drops hallucinations, keeps short speech', () => {
  assert.equal(cleanTranscript('[Music]'), '');
  assert.equal(cleanTranscript('Thanks for watching!'), '');
  assert.equal(cleanTranscript('  '), '');
  assert.equal(cleanTranscript('zo'), 'zo');
  assert.equal(cleanTranscript('hi'), 'hi');
  assert.equal(cleanTranscript('thank you'), 'thank you');
});

test('VAD: speech passes, silence/quiet/too-short dropped', () => {
  assert.equal(analyzePcm(speechPcm()).ok, true);
  assert.equal(analyzePcm(pcm({ ms: 1200, amplitude: 0 })).ok, false);
  assert.equal(analyzePcm(pcm({ ms: 1200, amplitude: 0.002 })).reason,
    'too-quiet');
  assert.equal(analyzePcm(pcm({ ms: 100 })).reason, 'too-short');
  assert.equal(analyzePcm(Buffer.alloc(0)).reason, 'empty');
  const stats = analyzePcm(speechPcm());
  assert.ok(stats.voicedMs >= 200 && stats.peak > 0.03);
});

test('echo guard: speaking intervals block overlapping utterances', () => {
  resetEarsState();
  const finish = markBotSpeaking({ botId: 'bot1', channelId: 'vc1', at: 10_000 });
  finish(13_000);
  // Started while bot speaking.
  assert.equal(echoDecision(
    { channelId: 'vc1', startedAt: 11_000, endedAt: 12_000 }).echo, true);
  // Started in the tail window right after TTS ends.
  assert.equal(echoDecision(
    { channelId: 'vc1', startedAt: 13_500, endedAt: 14_500 }).echo, true);
  // Well after: clear.
  assert.equal(echoDecision(
    { channelId: 'vc1', startedAt: 15_000, endedAt: 16_000 }).echo, false);
  // Other channel: clear.
  assert.equal(echoDecision(
    { channelId: 'vc2', startedAt: 11_000, endedAt: 12_000 }).echo, false);
  resetEarsState();
});

test('army bot ids are never transcribed', () => {
  resetEarsState();
  registerArmyBotIds(['111', '222']);
  assert.equal(isArmyBotId('111'), true);
  assert.equal(isArmyBotId('999'), false);
  resetEarsState();
});

test('rate limiter: per-user, per-bot gap, owner bypass', () => {
  const limiter = createEarsRateLimiter({
    perUser: { max: 2, windowMs: 60_000 },
    perBot: { max: 10, windowMs: 60_000 },
    perChannel: { max: 24, windowMs: 60_000 },
    botGapMs: 3_000
  });
  const at = (now, extra = {}) => ({
    userId: 'u1', botId: 'b1', channelId: 'vc1', now, ...extra
  });
  assert.equal(limiter.check(at(0)).ok, true);
  limiter.record(at(0));
  // Bot gap: same bot too soon.
  assert.equal(limiter.check(at(1000)).reason, 'rate-bot-gap');
  limiter.record(at(4000));
  // User window full (2 in a minute).
  assert.equal(limiter.check(at(8000)).reason, 'rate-user');
  // Owner bypasses the user window, not the bot gap.
  assert.equal(limiter.check(at(8000, { bypassUser: true })).ok, true);
  assert.equal(limiter.check(at(61_000)).ok, true, 'window slides');
});

test('claim: one transcriber per utterance; queue serializes', async () => {
  const claim = createUtteranceClaim();
  assert.equal(claim.claim('vc1:u1', 'botA', 0), true);
  assert.equal(claim.claim('vc1:u1', 'botB', 10), false);
  claim.release('vc1:u1', 'botA');
  assert.equal(claim.claim('vc1:u1', 'botB', 20), true);

  const queue = createUtteranceQueue({ maxPending: 2 });
  const order = [];
  const slow = queue.enqueue('vc1', async () => {
    await new Promise((r) => setTimeout(r, 30));
    order.push('first');
  });
  const second = queue.enqueue('vc1', async () => { order.push('second'); });
  const dropped = await queue.enqueue('vc1', async () => { order.push('third'); });
  assert.equal(dropped.queued, false);
  await Promise.all([slow, second]);
  assert.deepEqual(order, ['first', 'second']);
});

const BOTS = [
  { id: 'b1', label: 'zo', discordUsername: 'zo.real', listener: true, inChannel: true },
  { id: 'b2', label: 'jo', listener: true, inChannel: true },
  { id: 'b3', label: 'cash', listener: false, inChannel: true }
];

test('routing: name-call routes to that bot, even ears-off', () => {
  const route = routeVoiceUtterance({
    text: 'zo you there', bots: BOTS, listenerBotId: 'b2'
  });
  assert.equal(route.kind, 'named');
  assert.deepEqual(route.targetIds, ['b1']);
  assert.equal(route.text, 'you there');
  // Ears off but in VC: still the target.
  const cash = routeVoiceUtterance({
    text: 'cash what do you think', bots: BOTS, listenerBotId: 'b1'
  });
  assert.deepEqual(cash.targetIds, ['b3']);
  // Real Discord username wakes it too.
  const byUsername = routeVoiceUtterance({
    text: 'zo.real pull up', bots: BOTS, listenerBotId: 'b2'
  });
  assert.equal(byUsername.kind, 'named');
});

test('routing: unavailable named bot, generic election, ambient', () => {
  const asleep = BOTS.map((b) => b.id === 'b1' ? { ...b, awake: false } : b);
  const route = routeVoiceUtterance({
    text: 'zo you there', bots: asleep, listenerBotId: 'b2'
  });
  assert.equal(route.kind, 'named');
  assert.deepEqual(route.targetIds, []);
  assert.equal(route.unavailable[0].reason, 'asleep');

  const generic = routeVoiceUtterance({
    text: 'jarvis what do you think', bots: BOTS,
    lastSpokeAt: new Map([['b1', 5000], ['b2', 1000], ['b3', 9000]])
  });
  assert.equal(generic.kind, 'generic');
  assert.deepEqual(generic.targetIds, ['b2'], 'least recently spoke');

  const ambient = routeVoiceUtterance({
    text: 'that game was actually crazy', bots: BOTS, listenerBotId: 'b2'
  });
  assert.equal(ambient.kind, 'ambient');
  assert.deepEqual(ambient.targetIds, ['b2']);
});

test('capSpokenReply keeps spoken replies short', () => {
  const long = 'that play was actually insane and nobody in this '
    + 'voice channel expected it to work at all. '.repeat(6);
  const capped = capSpokenReply(long);
  assert.ok(capped.length <= 180, String(capped.length));
  assert.ok(capped.split(/\s+/).length <= 30);
  assert.equal(capSpokenReply('yeah im here'), 'yeah im here');
});

test('!listen helpers: parse, patches, summary', () => {
  const records = [
    { id: 'b1', label: 'zo', listener: false },
    { id: 'b2', label: 'jo', listener: true }
  ];
  assert.equal(parseListenArg('all', records).on, true);
  assert.equal(parseListenArg('off', records).on, false);
  assert.deepEqual(parseListenArg('zo', records).targets.map((r) => r.id), ['b1']);
  assert.equal(parseListenArg('zo off', records).on, false);
  assert.equal(parseListenArg('nope', records).kind, 'unknown');
  // Only actual flips become patches.
  assert.deepEqual(setListenerState(records, records, true),
    [{ id: 'b1', patch: { listener: true } }]);
  assert.deepEqual(listenerSummary(records, ['b2']),
    { set: 1, attached: 1, names: ['jo'], attachedNames: ['jo'] });
});

test('listen() stays off without STT (speak-only)', () => {
  const fakeClient = { user: { id: 'bot1' }, jarvis: { id: 'b1', label: 'zo' } };
  assert.equal(listen(fakeClient, async () => {}), false);
});

test('pipeline: PCM -> STT -> name-call route -> handler', async () => {
  resetEarsState();
  const heard = [];
  const drops = [];
  const entry = {
    bot: BOTS[1], clientId: 'discord-b2',
    opts: {
      stt: GROQ_STT,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({ text: 'zo you there' })
      }),
      getBots: () => BOTS,
      rateLimiter: createEarsRateLimiter({ botGapMs: 0 }),
      onDrop: (d) => drops.push(d.reason)
    },
    onUtterance: async (payload) => { heard.push(payload); }
  };
  await processVoiceUtterance({
    entry, member: null, userId: 'human1', pcm: speechPcm(),
    startedAt: 100_000, endedAt: 101_200,
    channelId: 'vc1', guildId: 'g1',
    drop: (reason) => drops.push(reason)
  });
  assert.equal(heard.length, 1);
  assert.equal(heard[0].text, 'zo you there');
  assert.equal(heard[0].replyText, 'you there');
  assert.equal(heard[0].route.kind, 'named');
  assert.deepEqual(heard[0].route.targetIds, ['b1']);
  assert.deepEqual(drops, []);
});

test('pipeline: silence and echo never reach STT', async () => {
  resetEarsState();
  let fetches = 0;
  const drops = [];
  const entry = {
    bot: BOTS[0], clientId: 'discord-b1',
    opts: {
      stt: GROQ_STT,
      fetchImpl: async () => {
        fetches++;
        return { ok: true, status: 200, json: async () => ({ text: 'hi' }) };
      },
      getBots: () => BOTS,
      rateLimiter: createEarsRateLimiter({ botGapMs: 0 })
    },
    onUtterance: async () => { throw new Error('must not be called'); }
  };
  const run = (over) => processVoiceUtterance({
    entry, member: null, userId: 'human1', pcm: speechPcm(),
    startedAt: 200_000, endedAt: 201_200,
    channelId: 'vc1', guildId: 'g1',
    drop: (reason) => drops.push(reason), ...over
  });
  await run({ pcm: pcm({ ms: 1200, amplitude: 0 }) });
  assert.match(drops[0], /^vad-/);
  // Bot speaking over the whole utterance: echo.
  const finish = markBotSpeaking({ botId: 'discord-b1', channelId: 'vc1', at: 199_000 });
  finish(202_000);
  await run({});
  assert.equal(drops[1], 'echo');
  assert.equal(fetches, 0, 'no STT quota spent on silence/echo');
  resetEarsState();
});
