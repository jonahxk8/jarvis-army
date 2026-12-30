// v3.12.0 own speaking engine: Piper local TTS + call-AI
// behaviors (sentence streaming, barge-in, backchannels).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const engine = await import('../src/speak-engine.js');
const voice = await import('../src/voice.js');

const root = new URL('../', import.meta.url);
const wavBuf = (bytes = 400) => {
  const b = Buffer.alloc(bytes);
  b.write('RIFF', 0); b.write('WAVE', 8);
  return b;
};

// Fake fs: one 904-speaker model + piper binary present.
const fakeFs = {
  readdirSync: () => ['en_US-libritts_r-medium.onnx', 'notes.txt'],
  existsSync: () => true,
  statSync: () => ({ size: 75 * 1048576 }),
  readFileSync: () => JSON.stringify({
    num_speakers: 904,
    audio: { sample_rate: 22050, quality: 'medium' },
    language: { code: 'en_US' }
  })
};

function fakeSpawn(calls, { failPiper = false } = {}) {
  return (bin, args) => {
    calls.push({ bin, args });
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      end: (text) => {
        proc.stdinText = text;
        queueMicrotask(() => {
          if (failPiper && String(bin).includes('piper')) {
            proc.stderr.emit('data', Buffer.from('model exploded'));
            proc.emit('close', 1);
            return;
          }
          proc.stdout.emit('data', wavBuf());
          proc.emit('close', 0);
        });
      }
    };
    proc.kill = () => {};
    return proc;
  };
}

test('normalization: slang expanded, links/emoji/caps tamed, ? kept', () => {
  const out = engine.normalizeForSpeech(
    'ngl that was SOOO tuff 💀 check https://x.com @everyone, you in or nah?');
  assert.match(out, /not gonna lie/);
  assert.match(out, /soo tough skull/);
  assert.doesNotMatch(out, /https|everyone|love/);
  assert.match(out, /nah\?$/);
  assert.equal(engine.normalizeForSpeech(''), '');
  assert.match(engine.normalizeForSpeech('wyd rn'), /what you doing right now/);
});

test('splitSentences: streaming chunks, first short, none oversized', () => {
  const chunks = engine.splitSentences(
    'yo whats good. i been thinking about ranked, honestly its '
    + 'cooked right now, but we queue anyway because the grind '
    + 'never stops and somebody has to carry this lobby tonight. '
    + 'you in or nah?');
  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0], 'yo whats good.');
  assert.ok(chunks.every((c) => c.length <= 160));
  assert.deepEqual(engine.splitSentences(''), []);
});

test('discovery + per-bot speaker seeding is stable and spread', () => {
  const voices = engine.discoverVoices({
    voicesDir: '/fake/voices', fsImpl: fakeFs
  });
  assert.equal(voices.length, 1);
  assert.equal(voices[0].speakers, 904);
  const a = engine.voiceForBot('111', {}, voices);
  const b = engine.voiceForBot('111', {}, voices);
  const c = engine.voiceForBot('222', {}, voices);
  assert.equal(a.speaker, b.speaker); // stable across restarts
  assert.notEqual(a.speaker, c.speaker); // bots sound different
  assert.equal(engine.voiceForBot('111', { speaker: 7 }, voices).speaker, 7);
  const status = engine.speakEngineStatus({
    piperBin: '/fake/piper', voicesDir: '/fake/voices', fsImpl: fakeFs
  });
  assert.equal(status.piper.available, true);
  assert.equal(status.piper.totalSpeakers, 904);
  assert.match(engine.describeSpeakEngine(status), /904 speakers/);
});

test('synthesizeLocal: piper args, wav validated, cache hit', async () => {
  engine.clearSynthCache();
  const calls = [];
  const opts = {
    botId: '111', piperBin: '/fake/piper',
    voicesDir: '/fake/voices', fsImpl: fakeFs,
    spawnImpl: fakeSpawn(calls)
  };
  const first = await engine.synthesizeLocal('yo whats good',
    { rate: 1.1, energy: 0.8 }, opts);
  assert.equal(first.engine, 'piper');
  assert.equal(first.cached, false);
  assert.ok(first.buf.length > 100);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.includes('--speaker'));
  assert.ok(calls[0].args.includes('--length_scale'));
  const second = await engine.synthesizeLocal('yo whats good',
    { rate: 1.1, energy: 0.8 }, opts);
  assert.equal(second.cached, true);
  assert.equal(calls.length, 1); // no second spawn
});

test('synthesizeLocal: piper failure falls to espeak, both fail throws', async () => {
  engine.clearSynthCache();
  const calls = [];
  const result = await engine.synthesizeLocal('hello there', {}, {
    botId: '999', piperBin: '/fake/piper',
    voicesDir: '/fake/voices', fsImpl: fakeFs,
    spawnImpl: fakeSpawn(calls, { failPiper: true })
  });
  assert.equal(result.engine, 'espeak');
  assert.equal(calls.length, 2);

  const deadFs = { ...fakeFs, existsSync: () => false, readdirSync: () => [] };
  await assert.rejects(
    engine.synthesizeLocal('hello', {}, {
      piperBin: '/nope/piper', voicesDir: '/nope',
      fsImpl: deadFs,
      spawnImpl: () => { throw new Error('ENOENT'); }
    }),
    /local speaking engine failed/);
});

test('engine modes normalize + runtime switch', () => {
  assert.equal(engine.normalizeSpeakEngineMode('own'), 'own');
  assert.equal(engine.normalizeSpeakEngineMode('local'), 'own');
  assert.equal(engine.normalizeSpeakEngineMode('bogus'), null);
  assert.equal(engine.setSpeakEngineMode('google'), 'google');
  assert.equal(engine.speakEngineMode(), 'google');
  assert.equal(engine.setSpeakEngineMode('auto'), 'auto');
});

test('backchannel intervals never echo-drop a human', () => {
  voice.resetEarsState();
  const finish = voice.markBotSpeaking({
    botId: 'b1', channelId: 'c1', at: 1000, kind: 'backchannel'
  });
  const decision = voice.echoDecision({
    channelId: 'c1', startedAt: 500, endedAt: 4000
  });
  assert.equal(decision.echo, false);
  finish(2000);
  const finish2 = voice.markBotSpeaking({
    botId: 'b1', channelId: 'c1', at: 1000, kind: 'speech'
  });
  assert.equal(voice.echoDecision({
    channelId: 'c1', startedAt: 500, endedAt: 4000
  }).echo, true);
  finish2(2000);
  voice.resetEarsState();
});

// Mocked player/connection harness for streaming + barge-in.
function harness({ synthImpl }) {
  const played = [];
  const player = new EventEmitter();
  player.play = (resource) => {
    played.push(resource);
    queueMicrotask(() => {
      player.emit('stateChange', {}, { status: 'playing' });
      setTimeout(() => player.emit('idle'), 15);
    });
  };
  player.stop = () => queueMicrotask(() => player.emit('idle'));
  voice.setVoiceTestHooks({
    createPlayer: () => player,
    createResource: (buf) => ({ buf }),
    synth: synthImpl
  });
  const client = { user: { id: 'bot1' }, jarvis: { id: 'bot1', label: 'zo' } };
  voice.connections.set(voice.voiceKey('bot1', 'g1'), {
    state: { status: 'ready' },
    joinConfig: { guildId: 'g1', channelId: 'c1' },
    subscribe: () => {}
  });
  return { client, player, played };
}
const cleanupHarness = () => {
  voice.setVoiceTestHooks({});
  voice.connections.delete(voice.voiceKey('bot1', 'g1'));
  voice.destroyPlayer('bot1', 'g1');
};

test('sentence streaming: chunk 2 synthesizes during chunk 1 playback', async () => {
  const order = [];
  const { client, played } = harness({
    synthImpl: async (chunk) => {
      order.push(`synth:${chunk.slice(0, 12)}`);
      return { buf: wavBuf(), engine: 'piper', voice: 'v', speaker: 1, cached: false };
    }
  });
  try {
    const result = await voice.speakTracked(client,
      'first sentence here now. second sentence follows after. third one comes last.',
      1, { channelId: 'c1', guildId: 'g1',
        onStage: (s) => order.push(`stage:${s}`) });
    assert.equal(result.ok, true);
    assert.equal(played.length, 3);
    const stages = result.stages.map((s) => s.stage);
    assert.deepEqual(stages,
      ['queued', 'tts-fetched', 'connection-ready', 'playing', 'finished']);
    assert.match(result.stages[1].detail, /piper/);
    // Prefetch proof: synth of chunk 2 started before finished.
    assert.ok(order.indexOf('synth:second sente')
      < order.indexOf('stage:finished'));
  } finally { cleanupHarness(); }
});

test('barge-in: interruptSpeech stops playing + drops queued', async () => {
  const { client } = harness({
    synthImpl: async () => ({
      buf: wavBuf(), engine: 'piper', voice: 'v', speaker: 1, cached: false
    })
  });
  try {
    const speaking = voice.speakTracked(client,
      'a long story that keeps going. and going some more here. '
      + 'and even more after that honestly.',
      1, { channelId: 'c1', guildId: 'g1' });
    // Wait until actually playing, then human barges in.
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(voice.botSpeakingInChannel('c1'), true);
    const stopped = voice.interruptSpeech({ channelId: 'c1', guildId: 'g1' });
    assert.equal(stopped, 1);
    const result = await speaking;
    assert.equal(result.ok, false);
    assert.match(result.error, /interrupted/);
    assert.equal(voice.botSpeakingInChannel('c1'), false);
  } finally { cleanupHarness(); }
});

test('dockerfile installs piper + voice model + espeak, version bumped', () => {
  const docker = readFileSync(new URL('Dockerfile', root), 'utf8');
  assert.match(docker, /espeak-ng/);
  assert.match(docker, /piper_linux_/);
  assert.match(docker, /en_US-libritts_r-medium\.onnx/);
  assert.match(docker, /sha256sum -c/);
  assert.match(docker, /PIPER_VOICES_DIR/);
  const pkg = JSON.parse(readFileSync(new URL('package.json', root)));
  assert.equal(pkg.version, '3.15.0');
});
