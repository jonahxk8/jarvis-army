// Free-tier AI stack — used when AI_MODE=free, or auto-enabled
// when AI_MODE is unset and a free key is present (AI_MODE=off
// is always a hard off).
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
    // Groq model ids carry a publisher prefix; the bare names
    // 404. Normalize known bare ids too, so an old GROQ_MODELS
    // override with unprefixed names heals itself.
    const GROQ_PREFIX = {
      'gpt-oss-120b': 'openai/gpt-oss-120b',
      'gpt-oss-20b': 'openai/gpt-oss-20b',
      'qwen3.8-27b': 'qwen/qwen3.8-27b'
    };
    const models = list(env.GROQ_MODELS)
      .map((m) => GROQ_PREFIX[m] ?? m);
    providers.push({
      id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', key: env.GROQ_API_KEY,
      models: (models.length ? models
        : ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'])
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
// Per-guild stacks pass their own filename
// (ai-budget-guild-<id>.json) so one server's key budget can
// never drain or be drained by another's; basename-only so a
// guild id can never escape the data dir.
export function fileBudgetStore(dataDir, filename = 'ai-budget.json') {
  const file = path.join(dataDir || './data',
    path.basename(String(filename || 'ai-budget.json')));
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
    state = { day: dayKey(), counts: {}, attempts: {}, errors: {},
      exhausted: {} };
  }
  // counts = successes, attempts = every call (quota burns on
  // attempts, display must not call failures "used"). Pre-v3.6.1
  // state counted attempts as counts: migrate those to attempts
  // and restart the success count rather than claim wins that
  // never happened.
  if (typeof state.attempts !== 'object' || !state.attempts) {
    state.attempts = { ...state.counts };
    state.counts = {};
  }
  if (typeof state.errors !== 'object' || !state.errors) state.errors = {};
  if (typeof state.exhausted !== 'object' || !state.exhausted) {
    state.exhausted = {};
  }
  const persist = () => store?.save(state);
  const rollDay = () => {
    if (state.day === dayKey()) return;
    state = { day: dayKey(), counts: {}, attempts: {}, errors: {},
      exhausted: {} };
    persist();
  };
  const keyOf = (p, m) => `${p.id}:${m.model}`;
  const used = (p, m) => state.counts[keyOf(p, m)] ?? 0;
  const attempts = (p, m) => state.attempts[keyOf(p, m)] ?? 0;
  const spent = (p, m) =>
    Boolean(state.exhausted[keyOf(p, m)])
    || (m.budget > 0 && attempts(p, m) >= m.budget);

  // Least-used (by fraction of daily budget) first, so volume spreads
  // across models instead of draining the first one by noon.
  function candidates() {
    rollDay();
    const all = [];
    providers.forEach((p, pi) => p.models.forEach((m, mi) => {
      if (!spent(p, m)) {
        all.push({ p, m, pi, mi, ratio: m.budget > 0 ? attempts(p, m) / m.budget : 0 });
      }
    }));
    return all.sort((a, b) => a.ratio - b.ratio || a.pi - b.pi || a.mi - b.mi);
  }

  function status() {
    rollDay();
    return providers.flatMap((p) => p.models.map((m) => ({
      provider: p.id, model: m.model, used: used(p, m),
      attempts: attempts(p, m),
      failed: Math.max(0, attempts(p, m) - used(p, m)),
      budget: m.budget, exhausted: spent(p, m),
      lastError: state.errors[keyOf(p, m)] ?? null
    })));
  }

  // One chat completion from whichever free model still has budget.
  // tryChatDetailed also returns every per-provider failure
  // ({provider, model, status, type, message}) so the dashboard
  // test can show WHY (401 bad key / 404 bad model / 429 spent)
  // instead of a generic "exhausted or down". tryChat is the
  // plain wrapper chat uses. Null hit = local fallback.
  async function tryChatDetailed(messages,
    { temperature = 0.9, maxTokens = 120 } = {}) {
    const errors = [];
    const recordError = (p, m, entry) => {
      const clean = {
        provider: p.id, model: m.model,
        status: entry.status ?? null, type: entry.type,
        message: String(entry.message ?? '').slice(0, 200) || null,
        at: new Date(now()).toISOString()
      };
      errors.push(clean);
      state.errors[keyOf(p, m)] = clean;
      onEvent?.({ ...clean, error: clean.message });
    };
    for (const { p, m } of candidates()) {
      const k = keyOf(p, m);
      state.attempts[k] = attempts(p, m) + 1; // quota burns per attempt
      try {
        const r = await fetchImpl(`${p.baseUrl}/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: m.model, temperature, max_tokens: maxTokens, messages })
        });
        if (!r.ok) {
          const body = await r.json().catch(() => null);
          const message = body?.error?.message ?? body?.message
            ?? (typeof body?.error === 'string' ? body.error : null)
            ?? `HTTP ${r.status}`;
          const type = r.status === 429 ? 'rate-limited'
            : r.status === 401 || r.status === 403 ? 'auth'
            : r.status === 404 ? 'model-not-found' : 'error';
          // 429 = spent today; 401/403 = bad key; 404 = bad model
          // id. All three are config/quota facts that will not fix
          // themselves by retrying every message: park for the day
          // (status rows carry lastError so the owner sees why).
          if ([429, 401, 403, 404].includes(r.status)) {
            state.exhausted[k] = true;
          }
          recordError(p, m, { status: r.status, type, message });
          persist();
          continue;
        }
        const data = await r.json().catch(() => null);
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text === 'string' && text.trim()) {
          state.counts[k] = used(p, m) + 1; // successes only
          delete state.errors[k];
          persist();
          return {
            hit: { text, provider: p.id, model: m.model }, errors
          };
        }
        recordError(p, m, { status: r.status, type: 'empty',
          message: 'provider returned no text' });
        persist();
      } catch (e) {
        recordError(p, m, { type: 'network', message: e.message });
        persist();
      }
    }
    return { hit: null, errors };
  }

  async function tryChat(messages, opts = {}) {
    const { hit } = await tryChatDetailed(messages, opts);
    return hit;
  }

  // Requests left today across the stack (Infinity if any model is
  // unlimited). For !doctor / aiDoctorInfo.
  function remaining() {
    rollDay();
    let total = 0;
    for (const p of providers) {
      for (const m of p.models) {
        if (spent(p, m)) continue;
        if (!m.budget) return Infinity;
        total += Math.max(0, m.budget - attempts(p, m));
      }
    }
    return total;
  }

  return {
    tryChat, tryChatDetailed, status, remaining,
    candidates: () => candidates().length,
    available: () => candidates().length > 0
  };
}

// The one place AI_MODE is interpreted (v3.5.1 auto-enable):
//   AI_MODE=free            -> free stack on (explicit)
//   AI_MODE unset/empty/auto + a free key present
//                           -> free stack AUTO-enabled (pasting
//                              GROQ_API_KEY is the opt-in; Jiah asked
//                              for free-tier AI use)
//   AI_MODE=off             -> HARD off, zero calls, providers not
//                              even built, keys change nothing
//   any other explicit value (typos) -> off, fail closed
// core.js, voice ears, doctor and dashboard all read this helper
// so they can never disagree.
export const AI_KEY_ENVS = Object.freeze([
  'GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY',
  'LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'
]);

export function resolveAiConfig(env = process.env) {
  const raw = String(env?.AI_MODE ?? '').trim().toLowerCase();
  const keysPresent = AI_KEY_ENVS.filter((k) => env?.[k]);
  const providersIfOn = providersFromEnv(env ?? {});
  const auto = (raw === '' || raw === 'auto') && providersIfOn.length > 0;
  const mode = raw === 'free' || auto ? 'free' : 'off';
  return {
    mode,
    auto,
    explicit: raw !== '',
    keysPresent,
    providers: mode === 'free' ? providersIfOn : []
  };
}

// Plain-string diagnosis for !doctor: exactly what is missing, in
// owner language, never a key value. Accepts any mix of
// { env } / { mode, providers, status } so commands.js can pass
// live config + aiStackStatus() and tests can pass raw env.
// -> { ok, mode, missing: [..], lines: [..] }
// ok = a free-AI call would actually be attempted right now.
export function aiDoctorInfo({ env = null, mode = null, providers = null, status = null } = {}) {
  const resolved = env ? resolveAiConfig(env) : null;
  const aiMode = mode ?? resolved?.mode ?? 'off';
  const provs = providers ?? resolved?.providers ?? [];
  const keysPresent = resolved?.keysPresent
    ?? (provs.length ? ['(configured)'] : []);

  if (aiMode !== 'free') {
    return {
      ok: false, mode: 'off', auto: false,
      missing: keysPresent.length ? ['AI_MODE=free (or unset it to auto-enable)'] : ['a free key (GROQ_API_KEY)'],
      lines: keysPresent.length
        ? [`ai off — AI_MODE=off is a hard off, so ${keysPresent.join(', ')} present but unused, zero ai calls, local slang brain only`,
           'to enable free ai: remove AI_MODE (auto-enables from the key) or set AI_MODE=free, then redeploy']
        : ['ai off — local slang brain only, 100% free, no key needed',
           'optional free ai: get a free key at console.groq.com, set GROQ_API_KEY in Railway → Variables, redeploy — it auto-enables, no AI_MODE needed']
    };
  }
  if (!provs.length) {
    return {
      ok: false, mode: 'free', auto: Boolean(resolved?.auto),
      missing: ['GROQ_API_KEY (or GEMINI_API_KEY / OPENROUTER_API_KEY / LLM_*)'],
      lines: ['AI_MODE=free but no free key configured — local slang brain covering',
        'fix: free key at console.groq.com (no card) → set GROQ_API_KEY in Railway → Variables → redeploy']
    };
  }
  const rows = Array.isArray(status) ? status : [];
  const totalBudget = provs.flatMap((p) => p.models)
    .reduce((n, m) => n + (m.budget || 0), 0);
  const names = provs.map((p) => `${p.id} (${p.models.length} model${p.models.length === 1 ? '' : 's'})`).join(' + ');
  if (rows.length && rows.every((r) => r.exhausted)) {
    return {
      ok: false, mode: 'free', auto: Boolean(resolved?.auto),
      missing: ['daily free budget (resets 00:00 UTC)'],
      lines: [`free ai budget spent for today — ${names}, all models exhausted/rate-limited, local slang brain covering`,
        'budgets reset at 00:00 UTC; add GEMINI_API_KEY for a second free stack if it runs dry early']
    };
  }
  const left = rows.length
    ? rows.reduce((n, r) => n + (r.exhausted || !r.budget
      ? 0 : Math.max(0, r.budget - (r.attempts ?? r.used))), 0)
    : null;
  return {
    ok: true, mode: 'free', auto: Boolean(resolved?.auto), missing: [],
    lines: [`free ai ready${resolved?.auto ? ' (auto-enabled from key)' : ''} — ${names}, ~${totalBudget} req/day`
      + (left !== null ? `, ~${left} left today` : '')
      + ', local engine for casual turns + fallback when spent'
      + ' · disable: AI_MODE=off or dashboard AI toggle']
  };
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
