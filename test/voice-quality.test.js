// v3.13.0 pristine voice quality: tiers, curated speakers,
// prosody, mastering chain, dashboard/command wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const engine = await import('../src/speak-engine.js');
const voice = await import('../src/voice.js');
const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');

const fakeFs = {
  readdirSync: () => [
    'en_US-libritts-high.onnx', 'en_US-libritts_r-medium.onnx'],
  existsSync: () => true,
  statSync: () => ({ size: 100 * 1048576 }),
  readFileSync: (p) => JSON.stringify({
    num_speakers: 904,
    audio: {
      sample_rate: 22050,
      quality: String(p).includes('high') ? 'high' : 'medium'
    },
    language: { code: 'en_US' }
  })
};

test('quality tiers normalize + set', () => {
  assert.equal(engine.normalizeSpeakQuality('pristine'), 'pristine');
  assert.equal(engine.normalizeSpeakQuality('best'), 'pristine');
  assert.equal(engine.normalizeSpeakQuality('medium'), 'balanced');
  assert.equal(engine.normalizeSpeakQuality('speed'), 'fast');
  assert.equal(engine.normalizeSpeakQuality('nope'), null);
  assert.equal(engine.setSpeakQuality('balanced'), 'balanced');
  assert.equal(engine.speakQuality(), 'balanced');
  engine.setSpeakQuality('pristine');
});

test('pristine picks high model + curated speaker; fast medium', () => {
  const voices = engine.discoverVoices({
    voicesDir: '/fake/q', fsImpl: fakeFs
  });
  assert.equal(voices.length, 2);
  for (const bot of ['111', '222', '333', '444']) {
    const p = engine.voiceForBot(bot, {}, voices, 'pristine');
    assert.equal(p.voice.id, 'en_US-libritts-high');
    assert.ok(engine.CURATED_SPEAKERS.includes(p.speaker),
      `speaker ${p.speaker} curated`);
    const b = engine.voiceForBot(bot, {}, voices, 'balanced');
    assert.equal(b.voice.id, 'en_US-libritts_r-medium');
    assert.ok(engine.CURATED_SPEAKERS.includes(b.speaker));
    const f = engine.voiceForBot(bot, {}, voices, 'fast');
    assert.equal(f.voice.id, 'en_US-libritts_r-medium');
  }
  // Explicit override still wins.
  assert.equal(
    engine.voiceForBot('111', { speaker: 42 }, voices, 'pristine').speaker,
    42);
});

test('prosody shaping: pauses + question contour', () => {
  assert.match(engine.shapeProsody('honestly ranked is cooked'),
    /honestly, ranked/);
  assert.match(engine.shapeProsody('you in or nah'), /\?$/);
  assert.match(engine.shapeProsody('we queue but its late'),
    /, but/);
});

test('mastering chain per tier', () => {
  const pristine = voice.masteringFilters('pristine', { pitch: 1.3 });
  const joined = pristine.join(',');
  assert.match(joined, /loudnorm=I=-16/);
  assert.match(joined, /deesser/);
  assert.match(joined, /acompressor/);
  assert.match(joined, /alimiter/);
  assert.match(joined, /aresample=48000/);
  // Pitch clamped to 1.08 in pristine (formants stay natural).
  assert.match(joined, /asetrate=48000\*1\.0800/);
  const balanced = voice.masteringFilters('balanced', {});
  assert.match(balanced.join(','), /loudnorm/);
  assert.doesNotMatch(balanced.join(','), /deesser/);
  const fast = voice.masteringFilters('fast', { energy: 0.5 });
  assert.doesNotMatch(fast.join(','), /loudnorm/);
});

test('wiring: dashboard picker, command, docker high model, version', () => {
  assert.match(read('src/dashboard.js'), /voiceQuality/);
  assert.match(read('src/dashboard.js'), /Pristine/);
  assert.match(read('src/dashboard-adapter.js'), /setSpeakQuality/);
  assert.match(read('src/commands.js'), /voice quality pristine\|balanced\|fast/);
  assert.match(read('Dockerfile'), /en_US-libritts-high\.onnx/);
  assert.match(read('Dockerfile'),
    /9127a559e11603f10b366d1a20ac7426826081dbc521de4c2420c57728d73f0f/);
  assert.equal(JSON.parse(read('package.json')).version, '3.13.0');
});
