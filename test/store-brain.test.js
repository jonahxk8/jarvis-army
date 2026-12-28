// Store + brain tests. Env must be set before the dynamic imports:
// core.js reads it at module load and exits if required vars are gone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-army-test-'));
process.env.MOTHER_TOKEN = 'dummy-mother-token';
process.env.OWNER_ID = '123456789012345678';
process.env.LLM_BASE_URL = 'https://llm.example.test/v1/'; // trailing slash on purpose
process.env.LLM_API_KEY = 'dummy-llm-key';
process.env.LLM_MODEL = 'test-model';
process.env.TOKENS_KEY = 'test-tokens-key';
process.env.DATA_DIR = dataDir;

const { config } = await import('../src/core.js');
const { loadJson, saveJson, seal, store, unseal } = await import('../src/store.js');
const brain = await import('../src/brain.js');

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('config normalizes the LLM base URL (no double slash)', () => {
  assert.equal(config.llm.baseUrl, 'https://llm.example.test/v1');
  assert.equal(config.stt.baseUrl, 'https://llm.example.test/v1');
});

test('seal/unseal roundtrip is encrypted at rest', () => {
  const sealed = seal({ bots: [{ token: 'secret-token-value' }] });
  assert.ok(sealed.startsWith('enc:v1:'));
  assert.ok(!sealed.includes('secret-token-value'));
  assert.deepEqual(unseal(sealed), { bots: [{ token: 'secret-token-value' }] });
});

test('store.add makes labels unique and pitch numeric', () => {
  const a = store.add({ token: 'token-a', label: 'jarvis' });
  const b = store.add({ token: 'token-b', label: 'jarvis' });
  const c = store.add({ token: 'token-c', label: 'Jarvis!' });
  assert.equal(a.label, 'jarvis');
  assert.equal(b.label, 'jarvis-2');
  assert.equal(c.label, 'jarvis-3');
  assert.equal(typeof a.pitch, 'number');
  assert.equal(store.get('jarvis').id, a.id);
  assert.throws(() => store.add({ token: 'token-a', label: 'dupe' }), /already in pool/);
});

test('store.update renames uniquely and keeps pitch numeric', () => {
  const [a, b] = store.all();
  store.update(b.id, { label: 'jarvis' }); // collides with a
  assert.equal(store.byId(b.id).label, 'jarvis-2');
  store.update(a.id, { pitch: '1.20' });
  assert.equal(store.byId(a.id).pitch, 1.2);
  store.update(a.id, { label: 'prime' });
  assert.equal(store.get('prime').id, a.id);
});

test('corrupt store file is backed up, not overwritten', () => {
  const file = path.join(dataDir, 'broken.json');
  fs.writeFileSync(file, 'enc:v1:not:valid:at-all');
  const loaded = loadJson('broken.json', { bots: [] });
  assert.deepEqual(loaded, { bots: [] });
  assert.ok(!fs.existsSync(file), 'original moved aside');
  const backups = fs.readdirSync(dataDir).filter((f) => f.startsWith('broken.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(dataDir, backups[0]), 'utf8'),
    'enc:v1:not:valid:at-all');
  // A later save writes a fresh file and leaves the backup alone.
  saveJson('broken.json', { bots: [1] });
  assert.deepEqual(loadJson('broken.json', {}), { bots: [1] });
  assert.ok(fs.existsSync(path.join(dataDir, backups[0])));
});

test('saveJson leaves no tmp files behind', () => {
  saveJson('tidy.json', { ok: true });
  const leftovers = fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

// --- brain, with a mocked fetch ---
const realFetch = globalThis.fetch;
let requests = [];
let responder = () => ({
  ok: true,
  json: async () => ({ choices: [{ message: { content: 'Very good, sir.' } }] })
});
before(() => {
  globalThis.fetch = async (url, opts) => {
    requests.push({ url, body: JSON.parse(opts.body), signal: opts.signal });
    return responder(url, opts);
  };
});
after(() => { globalThis.fetch = realFetch; });

const rec = { id: 'btest1', label: 'jarvis' };

test('think posts to a clean URL with persona, trait, and a timeout signal', async () => {
  requests = [];
  const out = await brain.think(rec, { speaker: 'Jiah', text: 'status?', contextId: 'text:1' });
  assert.equal(out, 'Very good, sir.');
  assert.equal(requests[0].url, 'https://llm.example.test/v1/chat/completions');
  assert.ok(requests[0].signal instanceof AbortSignal);
  const sys = requests[0].body.messages[0].content;
  assert.match(sys, /Designation: jarvis/);
  assert.match(sys, /Trait: /);
  assert.ok(sys.includes(brain.traitFor('jarvis')));
});

test('history is isolated per context, shared within one', async () => {
  requests = [];
  await brain.think(rec, { speaker: 'Jiah', text: 'second message', contextId: 'text:1' });
  const inContext = requests.at(-1).body.messages.map((m) => m.content).join('\n');
  assert.match(inContext, /status\?/); // earlier turn in same channel

  await brain.think(rec, { speaker: 'Jiah', text: 'elsewhere', contextId: 'voice:9' });
  const otherContext = requests.at(-1).body.messages.map((m) => m.content).join('\n');
  assert.doesNotMatch(otherContext, /status\?/); // no bleed into voice
  assert.doesNotMatch(otherContext, /second message/);

  // A different bot in the same channel has its own memory too.
  await brain.think({ id: 'btest2', label: 'friday' },
    { speaker: 'Jiah', text: 'hi', contextId: 'text:1' });
  const otherBot = requests.at(-1).body.messages.map((m) => m.content).join('\n');
  assert.doesNotMatch(otherBot, /second message/);
});

test('reset(botId) wipes only that bot, across contexts', async () => {
  brain.reset(rec.id);
  requests = [];
  await brain.think(rec, { speaker: 'Jiah', text: 'fresh start', contextId: 'text:1' });
  const sent = requests.at(-1).body.messages.map((m) => m.content).join('\n');
  assert.doesNotMatch(sent, /second message/);
});

test('think surfaces llm errors instead of crashing on empty choices', async () => {
  responder = () => ({ ok: false, status: 500, json: async () => ({}) });
  await assert.rejects(
    brain.think(rec, { speaker: 'Jiah', text: 'x', contextId: 'text:1' }), /llm 500/);

  responder = () => ({ ok: true, json: async () => ({ choices: [] }) });
  await assert.rejects(
    brain.think(rec, { speaker: 'Jiah', text: 'x', contextId: 'text:1' }), /no reply/);

  responder = () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); };
  await assert.rejects(
    brain.think(rec, { speaker: 'Jiah', text: 'x', contextId: 'text:1' }), /timed out/);

  responder = () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: 'Back, sir.' } }] })
  });
});

test('maySpeak rate-limits per bot', () => {
  const r = { id: 'brate', label: 'x' };
  assert.equal(brain.maySpeak(r, 6000), true);
  assert.equal(brain.maySpeak(r, 6000), false);
  assert.equal(brain.maySpeak({ id: 'brate2', label: 'y' }, 6000), true);
});
