// Enterprise hardening (docs/AUDIT-ENTERPRISE.md D4/D5): TTS fetch
// timeouts and console-log redaction parity with logging.js.
// No real network: fetch is injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// voice.js -> core.js needs env at module load.
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
delete process.env.AI_MODE;
delete process.env.GROQ_API_KEY;
const { redactConsole } = await import('../src/core.js');
const { fetchTts, TTS_FETCH_TIMEOUT_MS } = await import('../src/voice.js');

test('D5: console redaction covers provider key shapes', () => {
  const cases = [
    ['gemini AIzaSyD1234567890abcdefghijklmnopqrstu end', /AIzaSy/],
    ['gemini AQ.Ab8RN61234567890abcdefghij end', /Ab8RN6/],
    ['groq gsk_1234567890abcdefghijklmnop end', /gsk_1234/],
    ['openai sk-1234567890abcdefghijklmnop end', /sk-1234/],
    ['Authorization: Bearer abc.def.ghi-secret', /abc\.def/],
    ['GROQ_API_KEY=gsk_1234567890abcdefghijklmnop', /gsk_1234/],
    ['GEMINI_API_KEY: AIzaSyD1234567890abcdefghijklmnopqrstu', /AIzaSy/],
    ['tok abcdefghijklmnopqrstuvwx.abcdef.abcdefghijklmnopqrstuvwxyz123 end',
      /abcdefghijklmnopqrstuvwx/]
  ];
  for (const [input, leaked] of cases) {
    assert.doesNotMatch(redactConsole(input), leaked, input);
  }
  // Ordinary log text survives untouched.
  assert.equal(redactConsole('bot online in 3 guilds, queue=0'),
    'bot online in 3 guilds, queue=0');
  assert.equal(redactConsole(null), '');
});

test('D4: fetchTts passes an abort signal with a bounded default', async () => {
  assert.ok(Number.isFinite(TTS_FETCH_TIMEOUT_MS)
    && TTS_FETCH_TIMEOUT_MS > 0 && TTS_FETCH_TIMEOUT_MS <= 60_000);
  let seen = null;
  const fetchImpl = async (url, opts) => { seen = { url, opts }; return { ok: true }; };
  const r = await fetchTts('https://example.invalid/tts',
    { method: 'POST' }, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(seen.opts.method, 'POST');
  assert.ok(seen.opts.signal instanceof AbortSignal);
  assert.equal(seen.opts.signal.aborted, false);
});

test('D4: fetchTts aborts a hung provider fetch at timeoutMs', async () => {
  const fetchImpl = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort',
      () => reject(opts.signal.reason), { once: true });
  });
  await assert.rejects(
    fetchTts('https://example.invalid/tts', {}, { fetchImpl, timeoutMs: 10 }),
    (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError');
});

test('D4: fetchTts respects a caller signal and bad timeout values', async () => {
  const controller = new AbortController();
  let seen = null;
  const fetchImpl = async (url, opts) => { seen = opts; return { ok: true }; };
  await fetchTts('https://example.invalid/tts',
    { signal: controller.signal }, { fetchImpl, timeoutMs: Number.NaN });
  assert.equal(seen.signal, controller.signal);
  // Invalid timeoutMs falls back to the default instead of throwing
  // (AbortSignal.timeout(NaN) would) or disabling the bound.
  await fetchTts('https://example.invalid/tts', {},
    { fetchImpl, timeoutMs: -5 });
  assert.ok(seen.signal instanceof AbortSignal);
});

test('D4: synth() routes every provider fetch through fetchTts', () => {
  const src = readFileSync(new URL('../src/voice.js', import.meta.url), 'utf8');
  const synth = src.split('async function synthGoogle')[1].split('export function speak')[0];
  assert.doesNotMatch(synth, /(?<!fetchTts|fetchImpl)await fetch\(/);
  assert.match(synth, /fetchTts\('https:\/\/api\.elevenlabs\.io/);
  assert.match(synth, /fetchTts\('https:\/\/api\.openai\.com/);
  assert.match(synth, /fetchTts\(u\.url[,)]/);
});

test('D3: brain receipt-callback log carries ids/length, not content', () => {
  const src = readFileSync(new URL('../src/brain.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /detail:\s*receipt\b/);
  assert.match(src, /receipt-callback[\s\S]{0,300}len=\$\{receipt\.length\}/);
});
