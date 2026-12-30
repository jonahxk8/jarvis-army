// Free-tier stack: provider defaults from env, rotation across
// models, per-model daily budgets (persisted, reset daily), 429 ->
// next model, all-exhausted -> null (local slang fallback).
// v3.2 cluster A: AI_MODE interpretation, !doctor diagnosis, and
// brain turn shaping — AI_MODE=off with keys set = ZERO fetch calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  aiDoctorInfo, createFreeStack, describeStack, providersFromEnv,
  resolveAiConfig
} from '../src/freestack.js';

const ok = (text) => ({
  status: 200, ok: true,
  json: async () => ({ choices: [{ message: { content: text } }] })
});
const fail = (status) => ({ status, ok: false, json: async () => ({}) });

test('providersFromEnv: paste a key, get sensible free defaults', () => {
  assert.deepEqual(providersFromEnv({}), []);
  const groq = providersFromEnv({ GROQ_API_KEY: 'g' });
  assert.equal(groq[0].id, 'groq');
  assert.deepEqual(groq[0].models.map((m) => m.model),
    ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b']);
  assert.ok(groq[0].models.every((m) => m.budget === 100));
  const both = providersFromEnv({ GROQ_API_KEY: 'g', GEMINI_API_KEY: 'm' });
  assert.deepEqual(both.map((p) => p.id), ['groq', 'gemini']);
  assert.equal(both[1].models[0].model, 'gemini-2.5-flash-lite');
  assert.equal(both[1].models[0].budget, 500);
  const custom = providersFromEnv({
    LLM_BASE_URL: 'https://x.test/v1/', LLM_API_KEY: 'k', LLM_MODEL: 'a,b'
  });
  assert.equal(custom[0].baseUrl, 'https://x.test/v1');
  assert.equal(custom[0].models.length, 2);
  assert.match(describeStack(both), /free AI stack: groq/);
  assert.match(describeStack([]), /AI off/);
});

test('rotation spreads across models by budget fraction', async () => {
  const seen = [];
  const stack = createFreeStack({
    providers: providersFromEnv({ GROQ_API_KEY: 'g' }),
    fetchImpl: async (url, opts) => {
      seen.push(JSON.parse(opts.body).model);
      return ok('yo');
    }
  });
  for (let i = 0; i < 6; i++) await stack.tryChat([{ role: 'user', content: 'hi' }]);
  // Each model used twice before any is used a third time.
  assert.equal(new Set(seen.slice(0, 3)).size, 3);
  assert.equal(new Set(seen.slice(3)).size, 3);
  assert.ok(stack.status().every((s) => s.used === 2));
});

test('429 marks model spent for the day and rotates to next', async () => {
  const stack = createFreeStack({
    providers: providersFromEnv({ GROQ_API_KEY: 'g', GEMINI_API_KEY: 'm' }),
    fetchImpl: async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      return model === 'openai/gpt-oss-120b' ? fail(429) : ok(`from ${model}`);
    }
  });
  const hit = await stack.tryChat([{ role: 'user', content: 'hi' }]);
  assert.ok(hit && hit.model !== 'openai/gpt-oss-120b', 'fell through to another model');
  const spent = stack.status().find((s) => s.model === 'openai/gpt-oss-120b');
  assert.equal(spent.exhausted, true);
});

test('budget exhaustion + persistence + daily reset', async () => {
  let saved = null;
  const store = { load: () => saved, save: (s) => { saved = structuredClone(s); } };
  let clock = Date.UTC(2026, 11, 28, 12);
  const providers = [{
    id: 'groq', baseUrl: 'https://g.test', key: 'k',
    models: [{ model: 'm1', budget: 2 }, { model: 'm2', budget: 1 }]
  }];
  const stack = createFreeStack({
    providers, store, now: () => clock, fetchImpl: async () => ok('yo')
  });
  assert.ok(await stack.tryChat([]));
  assert.ok(await stack.tryChat([]));
  assert.ok(await stack.tryChat([]));
  assert.equal(await stack.tryChat([]), null, 'all spent -> local fallback');
  assert.equal(saved.counts['groq:m1'], 2);

  // Restart same day: counters survive, still spent.
  const again = createFreeStack({
    providers, store, now: () => clock, fetchImpl: async () => ok('yo')
  });
  assert.equal(await again.tryChat([]), null);

  // Next UTC day: budgets reset.
  clock += 24 * 60 * 60_000;
  assert.ok(await again.tryChat([]));
  assert.ok(again.status().every((s) => s.used <= 1));
});

test('network errors rotate too, never throw', async () => {
  const stack = createFreeStack({
    providers: providersFromEnv({ GROQ_API_KEY: 'g' }),
    fetchImpl: async () => { throw new Error('down'); }
  });
  assert.equal(await stack.tryChat([]), null);
});

test('resolveAiConfig: key auto-enables, AI_MODE=off is hard off', () => {
  const off = resolveAiConfig({ AI_MODE: 'off', GROQ_API_KEY: 'g' });
  assert.equal(off.mode, 'off');
  assert.deepEqual(off.providers, [], 'hard off: providers not even built');
  assert.deepEqual(off.keysPresent, ['GROQ_API_KEY']);
  const auto = resolveAiConfig({ GROQ_API_KEY: 'g' });
  assert.equal(auto.mode, 'free', 'unset AI_MODE + key auto-enables');
  assert.equal(auto.auto, true);
  assert.equal(auto.providers[0].id, 'groq');
  assert.equal(resolveAiConfig({ AI_MODE: 'auto', GEMINI_API_KEY: 'g' }).mode,
    'free');
  assert.equal(resolveAiConfig({}).mode, 'off', 'no key, no ai');
  assert.equal(resolveAiConfig({ AI_MODE: 'yes', GROQ_API_KEY: 'g' }).mode,
    'off', 'explicit typos fail closed');
  const free = resolveAiConfig({ AI_MODE: 'free', GROQ_API_KEY: 'g' });
  assert.equal(free.mode, 'free');
  assert.equal(free.auto, false);
  assert.equal(free.providers[0].id, 'groq');
});

test('aiDoctorInfo: exactly what is missing, never a key value', () => {
  const secret = 'gsk-secret-value-123';
  const offKeys = aiDoctorInfo({ env: { AI_MODE: 'off', GROQ_API_KEY: secret } });
  assert.equal(offKeys.ok, false);
  assert.match(offKeys.missing.join(' '), /AI_MODE=free/);
  assert.match(offKeys.lines.join('\n'), /zero ai calls/);
  assert.ok(!offKeys.lines.join('\n').includes(secret));

  const offNone = aiDoctorInfo({ env: {} });
  assert.equal(offNone.ok, false);
  assert.match(offNone.lines.join('\n'), /console\.groq\.com/);

  const freeNoKey = aiDoctorInfo({ env: { AI_MODE: 'free' } });
  assert.equal(freeNoKey.ok, false);
  assert.match(freeNoKey.missing.join(' '), /GROQ_API_KEY/);
  assert.match(freeNoKey.lines.join('\n'), /Railway/);

  const providers = providersFromEnv({ GROQ_API_KEY: secret });
  const spent = aiDoctorInfo({
    env: { AI_MODE: 'free', GROQ_API_KEY: secret }, providers,
    status: providers[0].models.map((m) => ({
      provider: 'groq', model: m.model, used: m.budget,
      budget: m.budget, exhausted: true
    }))
  });
  assert.equal(spent.ok, false);
  assert.match(spent.lines.join('\n'), /budget spent/);
  assert.match(spent.lines.join('\n'), /00:00 UTC/);
  assert.ok(!spent.lines.join('\n').includes(secret));

  const ready = aiDoctorInfo({
    env: { AI_MODE: 'free', GROQ_API_KEY: secret }, providers,
    status: providers[0].models.map((m) => ({
      provider: 'groq', model: m.model, used: 3,
      budget: m.budget, exhausted: false
    }))
  });
  assert.equal(ready.ok, true);
  assert.deepEqual(ready.missing, []);
  assert.match(ready.lines.join('\n'), /free ai ready — groq/);
  assert.match(ready.lines.join('\n'), /left today/);
});

test('remaining/available + 401 parks the model for the day', async () => {
  const providers = [{
    id: 'groq', baseUrl: 'https://g.test', key: 'bad',
    models: [{ model: 'm1', budget: 5 }, { model: 'm2', budget: 5 }]
  }];
  const stack = createFreeStack({
    providers,
    fetchImpl: async (url, opts) =>
      (JSON.parse(opts.body).model === 'm1' ? fail(401) : ok('yo'))
  });
  assert.equal(stack.remaining(), 10);
  assert.equal(stack.available(), true);
  const hit = await stack.tryChat([{ role: 'user', content: 'hi' }]);
  assert.equal(hit.model, 'm2', 'auth failure rotates');
  assert.equal(stack.status().find((s) => s.model === 'm1').exhausted, true);
  assert.equal(stack.remaining(), 4);
});

// --- brain shaping, imported with AI_MODE=off + keys present ---
// Env must be set before the dynamic import: core.js reads it at
// module load. Keys ARE set — that is the point of the test.
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '123456789012345678';
process.env.AI_MODE = 'off';
process.env.GROQ_API_KEY = 'gsk-test-key-present-but-off';
process.env.GEMINI_API_KEY = 'test-gemini-key-present-but-off';
const brain = await import('../src/brain.js');
const { personalityFor } = await import('../src/personality.js');
const memoryLong = await import('../src/memory-long.js');

test('AI_MODE=off with keys set: zero fetch calls, local brain answers', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('must not fetch'); };
  try {
    const rec = { id: 'boff1', label: 'jarvis' };
    for (const text of [
      'what is the capital of france?',
      'ranked is trash and ur wrong about it',
      'yo whats good'
    ]) {
      const out = await brain.think(rec, {
        speaker: 'sam', text, contextId: 'text:off',
        userId: 'u1', guildId: 'g1', state: {}
      });
      assert.ok(typeof out === 'string' && out.length > 1,
        `local reply for "${text}"`);
    }
    assert.equal(calls, 0, 'zero fetch calls with AI_MODE=off');
    assert.match(brain.brainMode(), /local slang \(AI off/);
    const doctor = brain.aiDoctor();
    assert.equal(doctor.ok, false);
    assert.match(doctor.missing.join(' '), /AI_MODE=free/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('classifyAiTurn: factual vs debate vs chat', () => {
  const kind = (opts) => brain.classifyAiTurn(opts);
  assert.equal(kind({ text: 'what is the capital of france?' }), 'factual');
  assert.equal(kind({ text: 'how many days in a leap year' }), 'factual');
  assert.equal(kind({ text: 'who invented the telephone' }), 'factual');
  assert.equal(kind({ text: 'what do u think about ranked' }), 'chat');
  assert.equal(kind({ text: 'how are you' }), 'chat');
  assert.equal(kind({ text: 'whats up' }), 'chat');
  assert.equal(kind({ text: 'why are u like this' }), 'chat');
  assert.equal(kind({ text: 'ranked is trash', debate: { topic: 'ranked' } }),
    'debate');
  assert.equal(kind({
    text: 'nah ur wrong', opinion: { score: 0.8, stance: 'for' }
  }), 'debate');
  assert.equal(kind({ text: 'anything', aiKind: 'factual' }), 'factual');
});

test('cleanAiReply: strips tells, caps length, rejects corny', () => {
  const profile = personalityFor({ label: 'jarvis' });
  // Lowercase-ish per personality; proper names keep their case
  // beyond the first letter, short answers lose the full stop.
  assert.equal(
    brain.cleanAiReply('Great question! The capital of France is Paris.',
      { kind: 'factual', profile: { typing: 'lowercase-no-periods' } }),
    'the capital of France is Paris');
  assert.equal(
    brain.cleanAiReply('As an AI language model, I cannot say. Paris.',
      { kind: 'factual' }),
    'Paris.');
  assert.equal(brain.cleanAiReply('no cap that rizz is bussin', {}), null);
  assert.equal(brain.cleanAiReply('**bold** claim `code`', {}),
    'bold claim code');
  const essay = 'word '.repeat(120).trim();
  assert.equal(brain.cleanAiReply(essay, { kind: 'chat' }), null,
    'essay rejected, local engine covers');
  const long = brain.cleanAiReply(
    'ranked is fine actually, the queue times are the real problem here and everyone knows it',
    { kind: 'debate', profile });
  assert.ok(long && long.split(/\s+/).length <= 24, `capped: "${long}"`);
  assert.equal(brain.cleanAiReply('', {}), null);
  assert.equal(brain.cleanAiReply(null, {}), null);
  // Legacy contract: no profile keeps near-verbatim text.
  assert.equal(brain.cleanAiReply('Very good, sir.', {}), 'Very good, sir.');
});

test('buildSystemPrompt: factual + debate shapes, opponent point, memory', () => {
  const rec = { id: 'bprompt', label: 'jarvis' };
  const factual = brain.buildSystemPrompt(rec,
    { text: 'what is the capital of france?', speaker: 'sam' });
  assert.match(factual, /factual question/);
  assert.match(factual, /not sure, dont quote me/);
  assert.doesNotMatch(factual, /usually 1-6 words/);

  const state = {};
  memoryLong.recordMemoryLong(state, {
    guildId: 'g1', userId: 'u1', text: 'i think ranked is free',
    at: Date.now() - 14 * 86_400_000
  });
  const debate = brain.buildSystemPrompt(rec, {
    text: 'nah ranked is actually hard now', speaker: 'sam',
    debate: { topic: 'ranked', lastPoint: 'sam: ranked takes real skill' },
    topic: 'ranked', state, userId: 'u1', guildId: 'g1'
  });
  assert.match(debate, /This is a debate about ranked/);
  assert.match(debate, /Their last point: "sam: ranked takes real skill"/);
  assert.match(debate, /Long memory on the person talking: said ranked was free/);
});

test('localThink prepends gated memory callback; forget wipes memory-long', () => {
  const state = {};
  const t0 = Date.now() - 14 * 86_400_000;
  memoryLong.recordMemoryLong(state, {
    guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'i think ranked is free', at: t0
  });
  const { text, meta } = brain.localThinkWithMeta(
    { id: 'bmem', label: 'jarvis' }, {
      speaker: 'sam', text: 'ranked queue is actually so bad today',
      userId: 'u1', guildId: 'g1', channelId: 'c1', state,
      rng: () => 0
    });
  assert.ok(meta.memoryCallback.startsWith('last time u said ranked was free'), meta.memoryCallback);
  assert.ok(text.startsWith('last time u said ranked was free'),
    `callback leads: "${text}"`);
  assert.ok(meta.parts[0].startsWith('last time u said ranked was free'), meta.parts[0]);

  brain.forgetBrainUser({ userId: 'u1', guildId: 'g1', state });
  assert.equal(memoryLong.personMemory(state, 'g1', 'u1'), null,
    'forget-me wipes longer memory');
});

// AI_MODE=free needs a fresh process (core.js reads env at load):
// factual answers come from the free stack, 429s fall back local.
test('AI_MODE=free subprocess: factual via stack, 429 -> local fallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-free-ai-'));
  const brainUrl = new URL('../src/brain.js', import.meta.url).href;
  const script = path.join(dir, 'probe.mjs');
  fs.writeFileSync(script, `
    let calls = 0; let lastBody = null; let mode = 'ok';
    globalThis.fetch = async (url, opts) => {
      calls++; lastBody = JSON.parse(opts.body);
      if (mode === '429') return { status: 429, ok: false, json: async () => ({}) };
      return { status: 200, ok: true, json: async () => ({
        choices: [{ message: { content: 'The capital of France is Paris.' } }]
      }) };
    };
    const brain = await import(${JSON.stringify(brainUrl)});
    const rec = { id: 'bfree', label: 'jarvis' };
    // shareAiKey on: global-key behavior in a guild is the point
    // here (share-off default would stay local by design).
    const shared = { systems: { shareAiKey: true } };
    const casual = await brain.thinkWithMeta(rec, {
      speaker: 'sam', text: 'yo whats good',
      contextId: 'text:casual', userId: 'u1', guildId: 'g1',
      state: shared
    });
    const casualCalls = calls;
    const factual = await brain.thinkWithMeta(rec, {
      speaker: 'sam', text: 'what is the capital of france?',
      contextId: 'text:free', personality: { archetypeId: undefined },
      userId: 'u1', guildId: 'g1', state: shared
    });
    const factualCalls = calls;
    const sys = lastBody.messages[0].content;
    mode = '429';
    const fallback = await brain.think(rec, {
      speaker: 'sam', text: 'what is the capital of france?',
      contextId: 'text:free2', userId: 'u1', guildId: 'g1',
      state: shared
    });
    console.log(JSON.stringify({
      factual: factual.text, source: factual.meta.source,
      aiKind: factual.meta.aiKind, factualCalls,
      sysHasFactual: sys.includes('factual question'),
      temperature: lastBody.temperature,
      fallback, totalCalls: calls,
      casualSource: casual.meta.source, casualCalls,
      doctorAuto: brain.aiDoctor().auto
    }));
  `);
  try {
    const run = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        MOTHER_TOKEN: 'test-mother-token',
        OWNER_ID: '123456789012345678',
        AI_MODE: '',
        GROQ_API_KEY: 'gsk-test-free-key',
        GEMINI_API_KEY: '',
        DATA_DIR: dir
      }
    });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout.trim().split('\n').at(-1));
    assert.equal(out.casualCalls, 0, 'casual turn stays local, zero ai calls');
    assert.notEqual(out.casualSource, 'free-ai');
    assert.equal(out.doctorAuto, true, 'auto-enabled from key alone');
    assert.equal(out.source, 'free-ai');
    assert.equal(out.aiKind, 'factual');
    assert.match(out.factual, /capital of france is paris/i);
    assert.equal(out.factualCalls, 1, 'factual spends exactly one call');
    assert.equal(out.sysHasFactual, true);
    assert.ok(out.fallback.length > 1, '429s fall back to local, never silent');
    assert.ok(out.totalCalls > out.factualCalls, 'rotation tried other models');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('aiRouteDecision: ai where it helps, local for casual', () => {
  const r = (opts) => brain.aiRouteDecision(opts);
  assert.equal(r({ text: 'yo whats good' }).useAi, false);
  assert.equal(r({ text: 'ur trash lol', intent: 'insult' }).useAi, false);
  assert.equal(r({ text: 'hi cash', intent: 'greeting' }).useAi, false);
  assert.equal(r({ text: 'what is the capital of france?' }).reason,
    'factual');
  assert.equal(r({ text: 'nah ur wrong', debate: {} }).reason, 'debate');
  assert.equal(r({
    text: 'explain the difference between a 5080 and a 5090 for 1440p gaming'
  }).useAi, true);
  assert.equal(r({ text: 'yeah right, great another monday' }).reason,
    'sarcasm-nuance');
  assert.equal(r({
    text: 'islam oppresses women, defend that'
  }).reason, 'religion-debate');
  const long = 'i have been thinking about switching schools next year '
    + 'because the commute is killing me and my friends all go to the '
    + 'other one but the programs here are better for what i want';
  assert.equal(r({ text: long }).reason, 'long-discussion');
});

test('validateAiReply: no invented memory or scripture', () => {
  assert.equal(brain.validateAiReply('last time you said ranked was free').ok,
    false);
  assert.equal(brain.validateAiReply(
    'last time you said ranked was free',
    { memorySnippet: 'said ranked was free' }).ok, true);
  assert.equal(brain.validateAiReply('as the quran says in 99:99').ok, false,
    'fabricated citation rejected');
  assert.equal(brain.validateAiReply('patience, 2:153').ok, true,
    'verified embedded citation allowed');
  assert.equal(brain.validateAiReply('plain answer').ok, true);
});

test('rankAiVsLocal: ai must earn chat, wins factual ties', () => {
  const factual = brain.rankAiVsLocal({
    aiText: 'the capital of france is paris',
    localText: 'not sure dont quote me',
    kind: 'factual', input: 'what is the capital of france?'
  });
  assert.equal(factual.winner, 'free-ai');
  const echo = brain.rankAiVsLocal({
    aiText: 'ranked is trash and ur wrong about it',
    localText: 'ranked at 3am is the only honest place left',
    kind: 'chat', input: 'ranked is trash and ur wrong about it'
  });
  assert.equal(echo.winner, 'local', 'echo loses to personality');
});

test('bare Groq model ids in GROQ_MODELS heal to prefixed ids', () => {
  const groq = providersFromEnv({
    GROQ_API_KEY: 'g', GROQ_MODELS: 'gpt-oss-120b,qwen3.8-27b,custom-x'
  });
  assert.deepEqual(groq[0].models.map((m) => m.model),
    ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'custom-x']);
});

test('failures: attempts counted, successes not, per-provider errors', async () => {
  const stack = createFreeStack({
    providers: [
      { id: 'groq', baseUrl: 'https://g.test', key: 'k',
        models: [{ model: 'openai/gpt-oss-120b', budget: 100 }] },
      { id: 'custom', baseUrl: 'https://c.test', key: 'k',
        models: [{ model: 'whatever', budget: 100 }] }
    ],
    fetchImpl: async (url) => url.includes('g.test')
      ? { status: 404, ok: false,
          json: async () => ({ error: { message: 'model not found' } }) }
      : { status: 401, ok: false,
          json: async () => ({ error: { message: 'bad key' } }) }
  });
  const { hit, errors } = await stack.tryChatDetailed([]);
  assert.equal(hit, null);
  assert.deepEqual(errors.map((e) => [e.provider, e.status, e.type]), [
    ['groq', 404, 'model-not-found'], ['custom', 401, 'auth']
  ]);
  assert.match(errors[0].message, /model not found/);
  for (const row of stack.status()) {
    assert.equal(row.used, 0, 'failures are not "used"');
    assert.equal(row.attempts, 1);
    assert.equal(row.failed, 1);
    assert.equal(row.exhausted, true, '404/401 park for the day');
    assert.ok(row.lastError?.status, 'last error surfaced on row');
  }
  // Parked: a second call attempts nothing, errors empty.
  const again = await stack.tryChatDetailed([]);
  assert.equal(again.hit, null);
  assert.deepEqual(again.errors, []);
});

test('old budget state migrates attempts, restarts success count', async () => {
  const today = new Date().toISOString().slice(0, 10);
  let saved = { day: today, counts: { 'groq:m1': 17 }, exhausted: {} };
  const store = { load: () => saved, save: (s) => { saved = structuredClone(s); } };
  const stack = createFreeStack({
    providers: [{ id: 'groq', baseUrl: 'https://g.test', key: 'k',
      models: [{ model: 'm1', budget: 100 }] }],
    store, fetchImpl: async () => ok('yo')
  });
  let row = stack.status()[0];
  assert.equal(row.attempts, 17, 'old count was attempts');
  assert.equal(row.used, 0, 'not 17 successes');
  assert.ok(await stack.tryChat([]));
  row = stack.status()[0];
  assert.equal(row.used, 1);
  assert.equal(row.attempts, 18);
  assert.equal(row.failed, 17);
});
