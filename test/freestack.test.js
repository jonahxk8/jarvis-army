// Free-tier stack: provider defaults from env, rotation across
// models, per-model daily budgets (persisted, reset daily), 429 ->
// next model, all-exhausted -> null (local slang fallback).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreeStack, describeStack, providersFromEnv } from '../src/freestack.js';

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
    ['gpt-oss-120b', 'qwen3.8-27b', 'gpt-oss-20b']);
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
      return model === 'gpt-oss-120b' ? fail(429) : ok(`from ${model}`);
    }
  });
  const hit = await stack.tryChat([{ role: 'user', content: 'hi' }]);
  assert.ok(hit && hit.model !== 'gpt-oss-120b', 'fell through to another model');
  const spent = stack.status().find((s) => s.model === 'gpt-oss-120b');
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
