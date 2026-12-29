// Pure helpers — no discord.js, no env, no I/O. Kept separate so the
// logic that used to hide inside command handlers can be unit tested.

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// Env numbers: "abc", "", undefined -> fallback; result clamped.
export function parseEnvInt(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return clamp(Math.trunc(n), min, max);
}

// "https://api.example.com/v1/" -> "https://api.example.com/v1"
export const normalizeBaseUrl = (url) => String(url ?? '').trim().replace(/\/+$/, '');

export const cleanLabel = (label) =>
  String(label ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);

// Labels are lookup keys (store.get is first-match), so they must be
// unique: jarvis, jarvis-2, jarvis-3, ...
export function uniqueLabel(wanted, taken) {
  const base = cleanLabel(wanted) || 'bot';
  const used = new Set([...taken].map((l) => String(l).toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 32 - String(n).length - 1)}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

// Deterministic per-bot trait: same label always gets the same trait,
// so each army member keeps a stable flavour across restarts.
export const TRAITS = Object.freeze([
  'the driest of the crew',
  'quietly competitive with the others',
  'unfailingly polite, even while roasting',
  'the one who notices everything first',
  'deadpan, with a soft spot for the owner',
  'mildly theatrical about small things',
  'the calm one when the room gets loud',
  'quick with a comeback, slow to start one'
]);

export function traitFor(label) {
  const s = String(label ?? '');
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return TRAITS[(h >>> 0) % TRAITS.length];
}

// "!say jarvis hello" with prefix "!" (or any multi-char prefix).
// Returns { name, arg, rest } or null if not a command / no name.
export function parseCommand(content, prefix = '!') {
  if (typeof content !== 'string' || !prefix || !content.startsWith(prefix)) return null;
  const body = content.slice(prefix.length).trim();
  if (!body) return null;
  const [rawName, ...rest] = body.split(/\s+/);
  return { name: rawName.toLowerCase(), arg: rest.join(' '), rest };
}

// Channel modes: enabling one leaves the others as they are; "off"
// clears them all, interaction included. Returns the config.
export function applyMode(c, which) {
  if (which === 'off') {
    c.reply = false; c.react = false; c.autoChat = false; c.interact = false;
    return c;
  }
  if (which === 'reply') c.reply = true;
  else if (which === 'react') c.react = true;
  else if (which === 'autochat') c.autoChat = true;
  else if (which === 'interact') c.interact = true;
  return c;
}

// Drop entries older than maxAgeMs (values are { at } objects or raw
// timestamps), then oldest-first until within maxSize. Returns count.
export function pruneMap(map, { maxAgeMs = Infinity, maxSize = Infinity, now = Date.now() } = {}) {
  let removed = 0;
  if (Number.isFinite(maxAgeMs)) {
    for (const [k, v] of map) {
      const at = typeof v === 'number' ? v : v?.at;
      if (typeof at === 'number' && now - at > maxAgeMs) { map.delete(k); removed++; }
    }
  }
  while (map.size > maxSize) {
    map.delete(map.keys().next().value);
    removed++;
  }
  return removed;
}

// Cap a claim map entry: true (and counted) while under the cap.
export function claimSlot(map, id, cap, now = Date.now()) {
  const entry = map.get(id) ?? { n: 0, at: now };
  if (entry.n >= cap) return false;
  entry.n++;
  entry.at = now;
  map.delete(id); // refresh insertion order for pruneMap's size cap
  map.set(id, entry);
  return true;
}

const TOKEN_SHAPE = /\b[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}\b/g;
export const redactTokens = (text) => String(text ?? '').replace(TOKEN_SHAPE, '«token»');

export const truncate = (text, max) => {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) : s;
};

export function hashSeed(value) {
  const s = String(value ?? '');
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Deterministic RNG (mulberry32) so a bot's voice is stable and tests
// can replay exact sequences.
export function seededRng(seed) {
  let a = (typeof seed === 'number' ? seed : hashSeed(seed)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A view of a discord.js message as another bot sees it: same
// id/content/author, but that bot's client + channel so replies post
// as that bot. Message#channel/client are getter-only on the
// prototype, so plain assignment throws in ESM strict mode
// ("Cannot set property channel ... only a getter", live 2026-12-29);
// define own properties instead.
export function messageView(msg, client, channel) {
  const view = Object.create(Object.getPrototypeOf(msg) ?? Object.prototype);
  Object.assign(view, msg);
  Object.defineProperty(view, 'client', { value: client, writable: true, configurable: true });
  Object.defineProperty(view, 'channel', { value: channel, writable: true, configurable: true });
  return view;
}
