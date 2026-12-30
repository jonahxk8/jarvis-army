// Voice bug regressions: (1) super-fast speech from the
// asetrate sample-rate mismatch, (2) connections stuck in
// signalling with no recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const engine = await import('../src/speak-engine.js');
const voice = await import('../src/voice.js');
const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');

// 16-bit mono wav of `seconds` at `rate`, sine-ish PCM.
function makeWav(seconds, rate = 22050) {
  const frames = Math.round(seconds * rate);
  const pcm = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    pcm.writeInt16LE(Math.round(
      Math.sin(i / rate * 2 * Math.PI * 220) * 8000), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Simulate ffmpeg filter duration semantics on an input rate:
// aresample preserves duration, asetrate=R reinterprets the
// stream (duration scales by currentRate/R), atempo=t scales
// duration by 1/t. Everything else is duration-neutral here.
function durationFactor(filters, inputRate) {
  let rate = inputRate;
  let factor = 1;
  for (const f of filters) {
    let m = f.match(/^aresample=(\d+)$/);
    if (m) { rate = Number(m[1]); continue; }
    m = f.match(/^asetrate=48000\*([\d.]+)$/);
    if (m) {
      const target = 48000 * Number(m[1]);
      factor *= rate / target;
      rate = target;
      continue;
    }
    m = f.match(/^atempo=([\d.]+)$/);
    if (m) factor *= 1 / Number(m[1]);
  }
  return factor;
}

test('mastering: 22050Hz Piper wav keeps duration (no 2.18x speedup)', () => {
  for (const quality of ['pristine', 'balanced', 'fast']) {
    for (const pitch of [0.92, 1, 1.05, 1.08]) {
      const filters = voice.masteringFilters(quality,
        { pitch, rate: 0.92 });
      // Input rate normalized before any asetrate.
      assert.equal(filters[0], 'aresample=48000');
      const factor = durationFactor(filters, 22050);
      // Expected: 1/rate, nowhere near 22050/48000=0.46.
      assert.ok(Math.abs(factor - 1 / 0.92) < 0.02,
        `${quality} pitch ${pitch}: factor ${factor}`);
    }
  }
  // 24kHz Google/OpenAI mp3 input likewise.
  const f = voice.masteringFilters('pristine', { pitch: 1.05, rate: 1 });
  assert.ok(Math.abs(durationFactor(f, 24000) - 1) < 0.02);
});

test('mastering chain through real ffmpeg preserves duration', (t) => {
  const ff = process.env.FFMPEG_PATH || 'ffmpeg';
  const probe = spawnSync(ff, ['-version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    t.skip('ffmpeg not available');
    return;
  }
  const input = makeWav(4, 22050); // Piper-shaped: 22050 mono
  assert.equal(voice.parseWavDurationMs(input), 4000);
  const filters = voice.masteringFilters('pristine',
    { pitch: 1.05, rate: 0.92 });
  const run = spawnSync(ff, [
    '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
    '-filter:a', filters.join(','),
    '-ar', '48000', '-ac', '1', '-f', 'wav', 'pipe:1'
  ], { input, maxBuffer: 16 * 1048576 });
  assert.equal(run.status, 0, String(run.stderr));
  const outMs = voice.parseWavDurationMs(run.stdout);
  const expected = 4000 / 0.92;
  assert.ok(outMs > expected * 0.85 && outMs < expected * 1.15,
    `out ${outMs}ms expected ~${Math.round(expected)}ms `
    + '(bug produced ~1836ms)');
});

test('parseWavDurationMs: header math, non-wav null', () => {
  assert.equal(voice.parseWavDurationMs(makeWav(2.5, 48000)), 2500);
  assert.equal(voice.parseWavDurationMs(Buffer.from('not audio')), null);
  assert.equal(voice.parseWavDurationMs(null), null);
});

test('rate defaults slower, clamped 0.7-1.25 everywhere', () => {
  assert.equal(voice.normalizeSpeechProfile({}).rate, 0.92);
  assert.equal(voice.normalizeSpeechProfile({ rate: 3 }).rate, 1.25);
  assert.equal(voice.normalizeSpeechProfile({ rate: 0.1 }).rate, 0.7);
  assert.equal(engine.clampSpeechRate(undefined), 0.92);
  // Piper length_scale direction: >1 slower.
  assert.ok(Math.abs(engine.piperLengthScale(0.92) - 1.087) < 0.001);
  assert.ok(engine.piperLengthScale(0.7) > 1.4);
  assert.equal(engine.piperLengthScale(9), 0.8);
  // Dashboard slider value wins absolutely; seeded rate scaled.
  const rec = { id: 'b1', label: 'zo', voiceRate: 0.8 };
  assert.equal(voice.voiceProfileForBot(rec).rate, 0.8);
  const seeded = voice.voiceProfileForBot({ id: 'b2', label: 'x' });
  assert.ok(seeded.rate >= 0.7 && seeded.rate <= 1.25);
});

test('synthesizeLocal passes length_scale 1.087 at default rate', async () => {
  const fakeFs = {
    readdirSync: () => ['en_US-libritts_r-medium.onnx'],
    existsSync: () => true,
    statSync: () => ({ size: 75 * 1048576 }),
    readFileSync: () => JSON.stringify({
      num_speakers: 904,
      audio: { sample_rate: 22050, quality: 'medium' },
      language: { code: 'en_US' }
    })
  };
  const calls = [];
  const spawnImpl = (bin, args) => {
    calls.push({ bin, args });
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      end: () => queueMicrotask(() => {
        proc.stdout.emit('data', makeWav(0.5));
        proc.emit('close', 0);
      })
    };
    proc.kill = () => {};
    return proc;
  };
  engine.clearSynthCache();
  const out = await engine.synthesizeLocal('yo whats good',
    { rate: 0.92 }, {
      botId: 'speed-test', piperBin: '/fake/piper',
      voicesDir: '/fake/voices', spawnImpl, fsImpl: fakeFs,
      quality: 'balanced', useCache: false
    });
  assert.equal(out.rateApplied, true);
  const args = calls[0].args;
  const ls = args[args.indexOf('--length_scale') + 1];
  assert.equal(ls, '1.087');
  const silence = args[args.indexOf('--sentence_silence') + 1];
  assert.equal(silence, '0.28');
});

// --- signalling ----------------------------------------------------

function fakeConn(status) {
  const conn = new EventEmitter();
  conn.state = { status };
  conn.destroyed = false;
  conn.destroy = () => {
    conn.destroyed = true;
    conn.state = { status: 'destroyed' };
  };
  return conn;
}
// entersState stand-in: resolves when the fake reaches the
// target, rejects on timeout like the real one.
const fakeEntersState = (conn, target, ms) => new Promise(
  (resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (conn.state.status === target) {
        clearInterval(timer); resolve(conn);
      } else if (Date.now() - started >= ms) {
        clearInterval(timer); reject(new Error('timeout'));
      }
    }, 5);
  });

test('waitReadyOrRetry: stuck signalling -> destroy + fresh rejoin once', async () => {
  const stuck = fakeConn('signalling');
  const fresh = fakeConn('signalling');
  setTimeout(() => { fresh.state = { status: 'ready' }; }, 60);
  let rejoins = 0;
  const result = await voice.waitReadyOrRetry(stuck, {
    entersStateImpl: fakeEntersState,
    signallingMs: 40, readyMs: 2000, pollMs: 5,
    rejoin: async () => { rejoins++; return fresh; }
  });
  assert.equal(result.ready, true);
  assert.equal(result.retried, true);
  assert.equal(rejoins, 1);
  assert.equal(stuck.destroyed, true);
  assert.equal(result.conn, fresh);
});

test('waitReadyOrRetry: connecting is progress, no retry', async () => {
  const conn = fakeConn('connecting');
  setTimeout(() => { conn.state = { status: 'ready' }; }, 80);
  let rejoins = 0;
  const result = await voice.waitReadyOrRetry(conn, {
    entersStateImpl: fakeEntersState,
    signallingMs: 40, readyMs: 2000, pollMs: 5,
    rejoin: async () => { rejoins++; return fakeConn('ready'); }
  });
  assert.equal(result.ready, true);
  assert.equal(result.retried, false);
  assert.equal(rejoins, 0);
  assert.equal(conn.destroyed, false);
});

test('waitReadyOrRetry: retry also stuck -> not ready, only one rejoin', async () => {
  const stuck = fakeConn('signalling');
  const stuck2 = fakeConn('signalling');
  let rejoins = 0;
  const result = await voice.waitReadyOrRetry(stuck, {
    entersStateImpl: fakeEntersState,
    signallingMs: 30, readyMs: 120, pollMs: 5,
    rejoin: async () => { rejoins++; return stuck2; }
  });
  assert.equal(result.ready, false);
  assert.equal(result.state, 'signalling');
  assert.equal(rejoins, 1);
});

test('missingVoicePermissions: Connect/Speak pre-check', () => {
  assert.deepEqual(voice.missingVoicePermissions(null), []);
  assert.deepEqual(
    voice.missingVoicePermissions(new Set(
      ['ViewChannel', 'Connect', 'Speak'])), []);
  assert.deepEqual(
    voice.missingVoicePermissions(['ViewChannel']),
    ['Connect', 'Speak']);
  const bitfield = { has: (n) => n !== 'Speak' };
  assert.deepEqual(voice.missingVoicePermissions(bitfield), ['Speak']);
});

test('wiring: join guards + dashboard voice rate slider', () => {
  const v = read('src/voice.js');
  assert.match(v, /adapterCreator: guild\.voiceAdapterCreator/);
  assert.match(v, /guild\.client !== client/);
  assert.match(v, /selfMute: false/);
  assert.match(v, /missingVoicePermissions\(perms\)/);
  assert.match(v, /closeCode/);
  assert.match(v, /connection-retry/);
  const d = read('src/dashboard.js');
  assert.match(d, /'Voice rate'/);
  assert.match(d, /voiceRate: vNum\(0\.7, 1\.25\)/);
  assert.match(d, /patchBot\(bot\.id, \{ voiceRate: v \}\)/);
});
