// Free-tier AI stack — ONLY used when AI_MODE=free.
//
// Why a stack: free tiers got cut hard (checked Dec 2026). Groq free
// is ~100 requests/day PER MODEL, Gemini Flash ~20/day but
// Flash-Lite ~500/day and Gemma ~14,400/day, OpenRouter :free
// ~50/day. One provider alone runs dry by lunch, so we rotate across
// every configured free provider/model, keep a persisted per-model
// daily counter, skip exhausted models, try the next on 429, and
// fall back to the local slang brain when everything is spent.
// No paid anything, no card, no key required to run the bots.
//
// Pure-ish: fetch/clock/store injectable for tests.

import fs from 'node:fs';
import path from 'node:path';

const trimUrl = (u) => String(u ?? '').trim().replace(/\/+$/, '') || null;
const list = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const budgetOf = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback; // 0 = unlimited
};

// Sensible free defaults per provider. Model lists are overridable
// (GROQ_MODELS=a,b,c) because free catalogs churn — check current
// limits/models before relying on these numbers.
export function providersFromEnv(env = process.env) {
  const providers = [];
  if (env.GROQ_API_KEY) {
    const models = list(env.GROQ_MODELS);
    providers.push({
      id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', key: env.GROQ_API_KEY,
      models: (models.length ? models : ['gpt-oss-120b', 'qwen3.8-27b', 'gpt-oss-20b'])
        .map((model) => ({ model, budget: budgetOf(env.GROQ_DAILY_BUDGET, 100) }))
    });
  }
  if (env.GEMINI_API_KEY) {
    const models = list(env.GEMINI_MODELS);
    const defaults = [
      { model: 'gemini-2.5-flash-lite', budget: 500 },
      { model: 'gemma-3-27b-it', budget: 14_400 },
      { model: 'gemini-2.5-flash', budget: 20 }
    ];
    providers.push({
      id: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      key: env.GEMINI_API_KEY,
      models: models.length
        ? models.map((model) => ({ model, budget: budgetOf(env.GEMINI_DAILY_BUDGET, 500) }))
        : defaults.map((d) => ({ ...d, budget: budgetOf(env.GEMINI_DAILY_BUDGET, d.budget) }))
    });
  }
  if (env.OPENROUTER_API_KEY) {
    const models = list(env.OPENROUTER_MODELS);
    providers.push({
      id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', key: env.OPENROUTER_API_KEY,
      models: (models.length ? models : ['meta-llama/llama-3.3-70b-instruct:free'])
        .map((model) => ({ model, budget: budgetOf(env.OPENROUTER_DAILY_BUDGET, 50) }))
    });
  }
  // Generic OpenAI-compatible endpoint still works (any free tier).
  if (trimUrl(env.LLM_BASE_URL) && env.LLM_API_KEY && env.LLM_MODEL) {
    providers.push({
      id: 'custom', baseUrl: trimUrl(env.LLM_BASE_URL), key: env.LLM_API_KEY,
      models: list(env.LLM_MODEL).map((model) => ({
        model, budget: budgetOf(env.LLM_DAILY_BUDGET, 100)
      }))
    });
  }
  return providers;
}

// Persisted counters: DATA_DIR/ai-budget.json, tiny and bounded
// (one entry per configured model, reset when the UTC day rolls).
export function fileBudgetStore(dataDir) {
  const file = path.join(dataDir || './data', 'ai-budget.json');
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
    },
    save(state) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(state));
      } catch { /* counters are best-effort; never crash chat */ }
    }
  };
}

export function createFreeStack({
  providers = [], fetchImpl = fetch, now = () => Date.now(),
  store = null, timeoutMs = 20_000, onEvent = null
} = {}) {
  const dayKey = () => new Date(now()).toISOString().slice(0, 10); // UTC day
  let state = store?.load() ?? null;
  if (!state || state.day !== dayKey() || typeof state.counts !== 'object') {
    state = { day: dayKey(), counts: {}, exhausted: {} };
  }
  const persist = () => store?.save(state);
  const rollDay = () => {
    if (state.day === dayKey()) return;
    state = { day: dayKey(), counts: {}, exhausted: {} };
    persist();
  };
  const keyOf = (p, m) => `${p.id}:${m.model}`;
  const used = (p, m) => state.counts[keyOf(p, m)] ?? 0;
  const spent = (p, m) =>
    Boolean(state.exhausted[keyOf(p, m)]) || (m.budget > 0 && used(p, m) >= m.budget);

  // Least-used (by fraction of daily budget) first, so volume spreads
  // across models instead of draining the first one by noon.
  function candidates() {
    rollDay();
    const all = [];
    providers.forEach((p, pi) => p.models.forEach((m, mi) => {
      if (!spent(p, m)) {
        all.push({ p, m, pi, mi, ratio: m.budget > 0 ? used(p, m) / m.budget : 0 });
      }
    }));
    return all.sort((a, b) => a.ratio - b.ratio || a.pi - b.pi || a.mi - b.mi);
  }

  function status() {
    rollDay();
    return providers.flatMap((p) => p.models.map((m) => ({
      provider: p.id, model: m.model, used: used(p, m),
      budget: m.budget, exhausted: spent(p, m)
    })));
  }

  // One chat completion from whichever free model still has budget.
  // Returns { text, provider, model } or null (caller falls back to
  // the local slang brain — bots never go silent).
  async function tryChat(messages, { temperature = 0.9, maxTokens = 120 } = {}) {
    for (const { p, m } of candidates()) {
      const k = keyOf(p, m);
      try {
        const r = await fetchImpl(`${p.baseUrl}/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: m.model, temperature, max_tokens: maxTokens, messages })
        });
        state.counts[k] = used(p, m) + 1; // attempts count against quota
        if (r.status === 429) {
          state.exhausted[k] = true; // done for today, rotate on
          persist();
          onEvent?.({ type: 'rate-limited', provider: p.id, model: m.model });
          continue;
        }
        if (!r.ok) {
          persist();
          onEvent?.({ type: 'error', provider: p.id, model: m.model, status: r.status });
          continue;
        }
        const data = await r.json().catch(() => null);
        const text = data?.choices?.[0]?.message?.content;
        persist();
        if (typeof text === 'string' && text.trim()) {
          return { text, provider: p.id, model: m.model };
        }
        onEvent?.({ type: 'empty', provider: p.id, model: m.model });
      } catch (e) {
        state.counts[k] = used(p, m) + 1;
        persist();
        onEvent?.({ type: 'error', provider: p.id, model: m.model, error: e.message });
      }
    }
    return null;
  }

  return { tryChat, status, candidates: () => candidates().length };
}

// One-line summary for !doctor / logs. Never includes keys.
export function describeStack(providers = []) {
  if (!providers.length) return 'local slang (AI off — 100% free, no keys)';
  const parts = providers.map((p) =>
    `${p.id} [${p.models.map((m) => `${m.model} ${m.budget || '∞'}/day`).join(', ')}]`);
  const total = providers.flatMap((p) => p.models)
    .reduce((n, m) => n + (m.budget || 0), 0);
  return `free AI stack: ${parts.join(' + ')} (~${total} req/day, local slang fallback)`;
}
