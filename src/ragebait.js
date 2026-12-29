// Ragebait anger meter — pure logic, no I/O.
// Repeated insults/bait raise a per bot+person anger meter:
// annoyed -> heated -> crash out (multi-message roast burst),
// then exhaustion/cooldown. Decays over time; grudges make
// specific people trigger faster; hyper/degenerate crash easier,
// chill/wholesome rarely. Hard lines always: no slurs, protected
// traits, appearance cruelty, real threats, doxxing. Stop/upset
// ends it; religion debate never crash-outs (caller gate).

export const ANGER_LEVELS = Object.freeze(
  ['calm', 'annoyed', 'heated', 'crashout', 'exhausted']);

const CRASH_EASE = {
  hyper: 1.6, 'degenerate-gamer': 1.5, instigator: 1.4,
  'mean-girl': 1.3, dry: 0.8, chill: 0.45, 'wholesome-real': 0.35,
  'quiet-observer': 0.5, 'gym-bro': 0.9, 'anime-nerd': 0.7, ovo: 0.75
};

export function normalizeRagebait(raw) {
  const out = { enabled: true, rate: 1 };
  if (!raw || typeof raw !== 'object') return out;
  if (raw.enabled !== undefined) out.enabled = Boolean(raw.enabled);
  const rate = Number(raw.rate);
  if (Number.isFinite(rate)) out.rate = Math.min(3, Math.max(0.1, rate));
  return out;
}

export function ensureRagebait(state) {
  const s = state && typeof state === 'object' ? state : {};
  s.ragebait ??= { meters: {}, grudges: {} };
  s.ragebait.meters ??= {};
  s.ragebait.grudges ??= {};
  return s.ragebait;
}

const keyOf = (botId, userId) => `${botId}:${userId}`;

export function angerLevel(value) {
  if (value >= 100) return 'crashout';
  if (value >= 65) return 'heated';
  if (value >= 35) return 'annoyed';
  return 'calm';
}

// --- per-user controls + stats (dashboard Users page) -------------
// state.userControls[userId] = { favorite, target, ignore,
//   ragebaitSensitivity (0.1-3), welcomeBack, repeatMe, nickname }
// state.userStats[userId] = { roasted, crashoutsCaused, glazing }
// Pure helpers shared by dashboard-adapter (read/write), chat.js
// (ignore/welcomeBack/repeatMe/nickname gates), brain.js
// (favorite/target tone bias, roasted/crashout/glazing counts),
// and recordBait below (sensitivity multiplier).

export const USER_CONTROL_DEFAULTS = Object.freeze({
  favorite: false, target: false, ignore: false,
  ragebaitSensitivity: 1, welcomeBack: true, repeatMe: true,
  nickname: null
});
export const USER_STAT_KEYS = Object.freeze(
  ['roasted', 'crashoutsCaused', 'glazing']);
const MAX_USER_ROWS = 1000;

const cleanNickname = (raw) => {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(/[@#\n\r`<>]/g, '').trim().slice(0, 32);
  return clean || null;
};

export function normalizeUserControls(raw) {
  const out = { ...USER_CONTROL_DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of ['favorite', 'target', 'ignore',
    'welcomeBack', 'repeatMe']) {
    if (raw[key] !== undefined) out[key] = Boolean(raw[key]);
  }
  const sensitivity = Number(raw.ragebaitSensitivity);
  if (Number.isFinite(sensitivity)) {
    out.ragebaitSensitivity = Math.min(3, Math.max(0.1, sensitivity));
  }
  if (raw.nickname !== undefined) out.nickname = cleanNickname(raw.nickname);
  return out;
}

export const userControlsFor = (state, userId) =>
  normalizeUserControls(
    userId != null ? state?.userControls?.[String(userId)] : null);

function boundUserRows(map) {
  const keys = Object.keys(map);
  if (keys.length > MAX_USER_ROWS) {
    for (const k of keys.slice(0, keys.length - MAX_USER_ROWS)) {
      delete map[k];
    }
  }
}

// Merge a controls patch for one user; returns the normalized row.
export function setUserControls(state, userId, patch = {}) {
  if (!state || typeof state !== 'object' || userId == null) return null;
  if (!state.userControls || typeof state.userControls !== 'object') {
    state.userControls = {};
  }
  const id = String(userId);
  const merged = normalizeUserControls({
    ...userControlsFor(state, id), ...(patch ?? {})
  });
  state.userControls[id] = merged;
  boundUserRows(state.userControls);
  return merged;
}

export function normalizeUserStats(raw) {
  const out = { roasted: 0, crashoutsCaused: 0, glazing: 0 };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of USER_STAT_KEYS) {
    const n = Math.floor(Number(raw[key]));
    if (Number.isFinite(n) && n > 0) out[key] = Math.min(n, 1e9);
  }
  return out;
}

export const userStatsFor = (state, userId) =>
  normalizeUserStats(
    userId != null ? state?.userStats?.[String(userId)] : null);

export function bumpUserStat(state, userId, key, amount = 1) {
  if (!state || typeof state !== 'object' || userId == null
    || !USER_STAT_KEYS.includes(key)) return null;
  if (!state.userStats || typeof state.userStats !== 'object') {
    state.userStats = {};
  }
  const id = String(userId);
  const row = normalizeUserStats(state.userStats[id]);
  row[key] = Math.min(1e9, row[key] + Math.max(0, Math.floor(amount) || 0));
  state.userStats[id] = row;
  boundUserRows(state.userStats);
  return row;
}

// Record one bait/insult event. Returns {value, level, crashed}.
// Gain scales by the target user's ragebaitSensitivity control
// (opts.sensitivity overrides, mainly for tests).
export function recordBait(state, {
  botId, userId, archetype = null, amount = 18, now = Date.now(),
  config = null, sensitivity = null
} = {}) {
  const cfg = normalizeRagebait(config ?? state?.ragebaitConfig);
  const rb = ensureRagebait(state);
  const key = keyOf(botId, userId);
  const meter = rb.meters[key] ?? { value: 0, lastAt: now, crashes: 0 };
  // Decay: 1 point per 20s idle.
  const decayed = Math.max(0,
    meter.value - Math.floor((now - meter.lastAt) / 20_000));
  const grudge = rb.grudges[key] ?? 0;
  const ease = CRASH_EASE[archetype] ?? 1;
  const sens = Number.isFinite(Number(sensitivity))
    && sensitivity !== null
    ? Math.min(3, Math.max(0.1, Number(sensitivity)))
    : userControlsFor(state, userId).ragebaitSensitivity;
  const gain = amount * cfg.rate * ease * sens
    * (1 + Math.min(0.5, grudge * 0.05));
  meter.value = cfg.enabled ? Math.min(130, decayed + gain) : decayed;
  meter.lastAt = now;
  const crashed = meter.value >= 100;
  if (crashed) {
    meter.crashes = (meter.crashes ?? 0) + 1;
    rb.grudges[key] = Math.min(10, grudge + 1);
    meter.value = 20; // exhaustion after crash-out
    meter.exhaustedUntil = now + 10 * 60_000;
  }
  rb.meters[key] = meter;
  // Bound state.
  const keys = Object.keys(rb.meters);
  if (keys.length > 500) {
    keys.sort((a, b) => rb.meters[a].lastAt - rb.meters[b].lastAt);
    for (const k of keys.slice(0, keys.length - 500)) delete rb.meters[k];
  }
  return {
    value: Math.round(meter.value),
    level: crashed ? 'crashout' : angerLevel(meter.value),
    crashed
  };
}

export function angerFor(state, { botId, userId, now = Date.now() } = {}) {
  const rb = ensureRagebait(state);
  const meter = rb.meters[keyOf(botId, userId)];
  if (!meter) return { value: 0, level: 'calm' };
  if (meter.exhaustedUntil && now < meter.exhaustedUntil) {
    return { value: Math.round(meter.value), level: 'exhausted' };
  }
  const decayed = Math.max(0,
    meter.value - Math.floor((now - meter.lastAt) / 20_000));
  return { value: Math.round(decayed), level: angerLevel(decayed) };
}

export function calmDown(state, { botId, userId } = {}) {
  const rb = ensureRagebait(state);
  delete rb.meters[keyOf(botId, userId)];
}

// Crash-out burst lines by level/personality flavor. Clean hard
// lines: roast the behavior, never protected traits/appearance.
export function crashoutLines({ dialect = null, rng = Math.random } = {}) {
  const pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length];
  const opener = pick([
    'NAH IM DONE BEING NICE', 'OK U WANTED THIS', 'THATS IT. THATS THE LAST ONE',
    'U BEEN BAITING ALL DAY, CONGRATS IT WORKED'
  ]);
  const middle = pick([
    'u type like ur keyboard scared of u',
    'every take u drop needs a warning label',
    'ur whole personality is replying to a bot, think about that',
    'chat been watching u lose this argument in real time'
  ]);
  const closer = dialect === 'jamaica'
    ? 'seen? dun know, mi done'
    : dialect === 'nyc' ? 'deadass im done, word to'
    : pick(['im done, dont @ me', 'crash out complete. im logging off mentally',
      'anyway. im calm now. mostly']);
  return [opener, middle, closer];
}

export function heatedLine(rng = Math.random) {
  const lines = [
    'say it again. slower', 'u really wanna do this rn',
    'keep going, see what happens', 'im THIS close bro',
    'last warning, twin'
  ];
  return lines[Math.floor(rng() * lines.length) % lines.length];
}
