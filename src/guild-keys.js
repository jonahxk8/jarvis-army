// Per-server free AI keys (v3.7): a guild admin can bring their
// own free Groq/Gemini key so that server's AI turns run on THEIR
// quota/budget instead of the owner's global key. Keys persist in
// DATA_DIR/guild-keys.json through store.js loadJson/saveJson, so
// they are sealed (AES-256-GCM) whenever TOKENS_KEY is set, same
// as bot tokens. Plaintext only when TOKENS_KEY is unset (store.js
// already warns about that in prod).
//
// Hard rules:
// - status()/allStatus() NEVER carry a key value — booleans only.
// - get()/providersFor() are internal (brain routing); their
//   output contains live keys and must never be logged, sent to
//   Discord, or put in a dashboard snapshot.
// - Validation errors never echo the offending key.
// - Nothing here logs at all.
//
// Injectable for tests: createGuildKeys({ load, save, now }) where
// load() -> persisted object | null and save(obj) persists it.
// The `guildKeys` singleton wires load/save to store.js.

import { providersFromEnv } from './freestack.js';
import { loadJson, saveJson } from './store.js';

export const GUILD_KEY_PROVIDERS = Object.freeze(['groq', 'gemini']);
export const GUILD_KEYS_FILE = 'guild-keys.json';

// Discord snowflakes in prod; lenient shape so tests/tools can use
// short ids, but no path separators / whitespace ever (the id also
// names the per-guild budget file in brain.js).
const GUILD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// Key shapes. Groq keys are gsk_ + ~52 chars. Gemini keys are
// AIza + ~35 (legacy) or AQ. + ~50 (new AI Studio format); both
// accepted so a valid new-format key is never rejected. Length
// caps keep a pasted paragraph from being stored as a "key".
const KEY_SHAPES = {
  groq: /^gsk_[A-Za-z0-9]{20,180}$/,
  gemini: /^(AIza[0-9A-Za-z_-]{20,180}|AQ\.[0-9A-Za-z_-]{20,180})$/
};

export function validateGuildKey(provider, key) {
  if (!GUILD_KEY_PROVIDERS.includes(provider)) {
    return { ok: false, error: 'provider must be groq or gemini' };
  }
  const clean = typeof key === 'string' ? key.trim() : '';
  if (!clean || clean.length > 200 || !KEY_SHAPES[provider].test(clean)) {
    return {
      ok: false,
      error: provider === 'groq'
        ? 'that does not look like a Groq key (gsk_...)'
        : 'that does not look like a Gemini key (AIza... or AQ....)'
    };
  }
  return { ok: true, value: clean };
}

const cleanGuildId = (guildId) => {
  const id = guildId == null ? '' : String(guildId).trim();
  return GUILD_ID_RE.test(id) ? id : null;
};

// Defensive normalize of whatever was persisted (hand-edited file,
// older shape): only known providers with plausible key strings,
// numeric updatedAt, string updatedBy. Anything else is dropped
// rather than trusted.
function normalizeData(raw) {
  const guilds = {};
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    && raw.guilds && typeof raw.guilds === 'object'
    && !Array.isArray(raw.guilds) ? raw.guilds : {};
  for (const [id, rec] of Object.entries(src)) {
    const gid = cleanGuildId(id);
    if (!gid || !rec || typeof rec !== 'object') continue;
    const entry = { groq: null, gemini: null, updatedAt: null, updatedBy: null };
    for (const provider of GUILD_KEY_PROVIDERS) {
      const v = validateGuildKey(provider, rec[provider]);
      if (v.ok) entry[provider] = v.value;
    }
    if (!entry.groq && !entry.gemini) continue;
    entry.updatedAt = Number.isFinite(rec.updatedAt) ? rec.updatedAt : null;
    entry.updatedBy = rec.updatedBy == null
      ? null : String(rec.updatedBy).slice(0, 64);
    guilds[gid] = entry;
  }
  return { guilds };
}

export function createGuildKeys({ load, save, now = () => Date.now() } = {}) {
  if (typeof load !== 'function' || typeof save !== 'function') {
    throw new Error('createGuildKeys needs load + save');
  }
  let data = null; // lazy: first use reads the store
  const ensure = () => {
    if (!data) data = normalizeData(load());
    return data;
  };
  const persist = () => save(structuredClone(data));

  const statusOf = (gid) => {
    const rec = ensure().guilds[gid] ?? null;
    return {
      guildId: gid,
      groq: Boolean(rec?.groq),
      gemini: Boolean(rec?.gemini),
      updatedAt: rec?.updatedAt ?? null,
      updatedBy: rec?.updatedBy ?? null
    };
  };

  const api = {
    // Store/replace one provider key for a guild. Returns the
    // key-free status. Throws (safe message, no key echo) on a
    // bad guild id / provider / key shape.
    set(guildId, provider, key, byUserId = null) {
      const gid = cleanGuildId(guildId);
      if (!gid) throw new Error('invalid guild id');
      const v = validateGuildKey(provider, key);
      if (!v.ok) throw new Error(v.error);
      const d = ensure();
      const rec = d.guilds[gid]
        ?? { groq: null, gemini: null, updatedAt: null, updatedBy: null };
      rec[provider] = v.value;
      rec.updatedAt = now();
      rec.updatedBy = byUserId == null
        ? null : String(byUserId).slice(0, 64);
      d.guilds[gid] = rec;
      persist();
      return statusOf(gid);
    },

    // INTERNAL ONLY: live keys for brain routing, or null when
    // the guild has none. Never log/return this to a user.
    get(guildId) {
      const gid = cleanGuildId(guildId);
      const rec = gid ? ensure().guilds[gid] : null;
      if (!rec || (!rec.groq && !rec.gemini)) return null;
      return { groq: rec.groq ?? null, gemini: rec.gemini ?? null };
    },

    // remove(guildId) drops both keys; remove(guildId, provider)
    // drops one. Returns the key-free status afterwards.
    remove(guildId, provider = null) {
      const gid = cleanGuildId(guildId);
      if (!gid) throw new Error('invalid guild id');
      if (provider != null && !GUILD_KEY_PROVIDERS.includes(provider)) {
        throw new Error('provider must be groq or gemini');
      }
      const d = ensure();
      const rec = d.guilds[gid];
      if (rec) {
        if (provider) {
          rec[provider] = null;
          rec.updatedAt = now();
          if (!rec.groq && !rec.gemini) delete d.guilds[gid];
        } else {
          delete d.guilds[gid];
        }
        persist();
      }
      return statusOf(gid);
    },

    // Key-free status for one guild (booleans only, always —
    // even for a guild with no keys / a garbage id).
    status(guildId) {
      const gid = cleanGuildId(guildId);
      return gid
        ? statusOf(gid)
        : { guildId: null, groq: false, gemini: false,
            updatedAt: null, updatedBy: null };
    },

    // Key-free status for every guild that has a key, sorted by
    // guild id: [{ guildId, groq, gemini, updatedAt, updatedBy }].
    // Dashboard/doctor safe.
    allStatus() {
      return Object.keys(ensure().guilds).sort()
        .map((gid) => statusOf(gid));
    },

    // INTERNAL ONLY: freestack provider list built from this
    // guild's keys. Model/budget env overrides are shared with
    // the global stack, but global KEYS (openrouter/custom/llm)
    // are never mixed in — a guild stack is that guild's quota
    // only. [] when the guild has no key.
    providersFor(guildId, env = process.env) {
      const keys = api.get(guildId);
      if (!keys) return [];
      return providersFromEnv({
        GROQ_API_KEY: keys.groq ?? undefined,
        GEMINI_API_KEY: keys.gemini ?? undefined,
        GROQ_MODELS: env?.GROQ_MODELS,
        GROQ_DAILY_BUDGET: env?.GROQ_DAILY_BUDGET,
        GEMINI_MODELS: env?.GEMINI_MODELS,
        GEMINI_DAILY_BUDGET: env?.GEMINI_DAILY_BUDGET
      });
    },

    // Re-read the persisted file (e.g. after a manual restore).
    reload() {
      data = normalizeData(load());
      return api.allStatus();
    }
  };
  return api;
}

// Singleton used by brain/commands/dashboard in prod. loadJson
// merges the fallback shallowly; saveJson seals when TOKENS_KEY
// is set. First use reads the file — importing this module does
// not touch guild-keys.json itself.
export const guildKeys = createGuildKeys({
  load: () => loadJson(GUILD_KEYS_FILE, { guilds: {} }),
  save: (value) => saveJson(GUILD_KEYS_FILE, value)
});
