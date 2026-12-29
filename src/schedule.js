// Per-bot schedules — pure logic, no discord.js, no env, no I/O.
//
// A schedule says when ONE bot is on duty, on top of the army-wide
// sleep windows in presence.js:
//   "always"   on duty around the clock (also the legacy default:
//              no schedule stored = always)
//   "off"      never on duty (night-watch guard may still draft it
//              if literally every bot is off — see presence.js
//              evaluateSleep; owner force disables that draft)
//   "18-2"     on duty 18:00-02:00 local, wraps midnight
//   "9-17"     on duty 09:00-17:00 local
//   "9-12,18-2" split shift, comma-separated windows
//   "6pm-2am", "18:30-2:15" also parse.
//
// Stored shape (bot record field `schedule`, persisted by the
// coordinator via store.update — see alive.setBotSchedule):
//   null                                  no schedule = always
//   { kind: 'always'|'off', windows: [], tz: null|string,
//     raw: 'always'|'off' }
//   { kind: 'windows', windows: [{ startMin, endMin }, ...],
//     tz: null|string, raw: '18:00-02:00' }
// startMin/endMin are minutes after local midnight, end exclusive.
// A window with startMin > endMin wraps midnight. tz null means
// "use the army timezone" (SLEEP_TZ via config.sleepTz, passed in
// by alive.js); a per-bot tz string overrides it for that bot.
//
// This module is standalone (its own Intl timezone helpers,
// mirroring presence.js) so presence.js can import it for the
// night-watch guard without an import cycle.

export const DEFAULT_SCHEDULE_TZ = 'America/Los_Angeles';

export function normalizeScheduleTimeZone(tz, fallback = DEFAULT_SCHEDULE_TZ) {
  const wanted = String(tz ?? '').trim();
  if (!wanted) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: wanted });
    return wanted;
  } catch { return fallback; }
}

const formatters = new Map();
function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    }));
  }
  return formatters.get(tz);
}

// Local wall-clock parts for an epoch instant (same contract as
// presence.localParts).
export function scheduleLocalParts(now, tz = DEFAULT_SCHEDULE_TZ) {
  const zone = normalizeScheduleTimeZone(tz);
  const parts = Object.fromEntries(
    formatter(zone).formatToParts(new Date(now))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]));
  const hour = parts.hour % 24;
  return {
    year: parts.year, month: parts.month, day: parts.day,
    hour, minute: parts.minute,
    minutes: hour * 60 + parts.minute,
    dateKey: `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
  };
}

export const fmtScheduleMinutes = (mins) => {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

const ALWAYS_WORDS = new Set(['always', 'on', '24/7', '24-7', 'anytime', 'all']);
const OFF_WORDS = new Set(['off', 'never', 'none', 'disabled', 'parked']);

const toMinute = (h, min, meridiem) => {
  let hour = Number(h);
  const minute = Number(min ?? 0);
  if (!Number.isFinite(hour) || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'pm' && hour !== 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
  } else if (hour > 24 || (hour === 24 && minute !== 0)) return null;
  return (hour % 24) * 60 + minute;
};

function parseWindow(text) {
  const m = text.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)?-(\d{1,2})(?::(\d{2}))?(am|pm)?$/);
  if (!m) return null;
  const startMin = toMinute(m[1], m[2], m[3]);
  const endMin = toMinute(m[4], m[5], m[6]);
  if (startMin === null || endMin === null || startMin === endMin) return null;
  return { startMin, endMin };
}

const formatWindows = (windows) => windows
  .map((w) => `${fmtScheduleMinutes(w.startMin)}-${fmtScheduleMinutes(w.endMin)}`)
  .join(',');

export function formatSchedule(schedule) {
  const s = normalizeSchedule(schedule);
  if (!s) return 'always';
  if (s.kind !== 'windows') return s.kind;
  return formatWindows(s.windows);
}

// Normalize anything schedule-shaped (raw string, stored object,
// garbage) into the stored shape, or null for "no schedule".
// Invalid input also returns null — callers that must tell the
// owner "that didn't parse" use validateSchedule instead.
export function normalizeSchedule(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase().replace(/\s+/g, '')
      .replace(/–|—/g, '-');
    if (!text) return null;
    if (ALWAYS_WORDS.has(text)) {
      return { kind: 'always', windows: [], tz: null, raw: 'always' };
    }
    if (OFF_WORDS.has(text)) {
      return { kind: 'off', windows: [], tz: null, raw: 'off' };
    }
    const windows = [];
    for (const part of text.split(',')) {
      const win = parseWindow(part);
      if (!win) return null;
      windows.push(win);
    }
    if (!windows.length || windows.length > 4) return null;
    const out = { kind: 'windows', windows, tz: null, raw: null };
    out.raw = formatWindows(windows);
    return out;
  }
  if (typeof raw === 'object') {
    const tz = raw.tz ? normalizeScheduleTimeZone(raw.tz, null) : null;
    if (raw.kind === 'always' || raw.kind === 'off') {
      return { kind: raw.kind, windows: [], tz, raw: raw.kind };
    }
    if (Array.isArray(raw.windows) && raw.windows.length) {
      const windows = [];
      for (const w of raw.windows.slice(0, 4)) {
        if (!w || !Number.isFinite(w.startMin) || !Number.isFinite(w.endMin)) {
          return null;
        }
        const startMin = ((Math.round(w.startMin) % 1440) + 1440) % 1440;
        const endMin = ((Math.round(w.endMin) % 1440) + 1440) % 1440;
        if (startMin === endMin) return null;
        windows.push({ startMin, endMin });
      }
      const out = { kind: 'windows', windows, tz, raw: null };
      out.raw = formatWindows(windows);
      return out;
    }
    // A stored object with only a raw string re-parses from it.
    if (typeof raw.raw === 'string') {
      const parsed = normalizeSchedule(raw.raw);
      if (parsed && tz) parsed.tz = tz;
      return parsed;
    }
  }
  return null;
}

// Owner-facing validation for !schedule / panel / dashboard writes.
// { ok: true, schedule } — schedule null means "clear it" (empty /
// 'clear' / 'reset'). { ok: false, error } with a usage hint.
export function validateSchedule(raw, { tz = null } = {}) {
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
  if (text === '' || text === null || text === undefined
    || ['clear', 'reset', 'default'].includes(text)) {
    return { ok: true, schedule: null, cleared: true };
  }
  const schedule = normalizeSchedule(raw);
  if (!schedule) {
    return {
      ok: false,
      error: 'usage: always | off | 18-2 | 9-17 | 9-12,18-2 (local hours, wraps midnight)'
    };
  }
  if (tz) schedule.tz = normalizeScheduleTimeZone(tz, null);
  return { ok: true, schedule, cleared: false };
}

export const scheduleOf = (bot) =>
  normalizeSchedule(bot?.schedule ?? bot ?? null);

export function inScheduleWindow(minutes, window) {
  if (!window) return false;
  const m = ((minutes % 1440) + 1440) % 1440;
  return window.startMin < window.endMin
    ? m >= window.startMin && m < window.endMin
    : m >= window.startMin || m < window.endMin; // wraps midnight
}

// Next epoch-ms instant where this schedule flips active/inactive,
// or null for always/off (never flips). Minute scan, DST-safe
// enough (same approach as presence.nextWindowChange).
export function nextScheduleChange(schedule, now, tz = DEFAULT_SCHEDULE_TZ) {
  const s = normalizeSchedule(schedule);
  if (!s || s.kind !== 'windows') return null;
  const zone = s.tz ?? tz;
  const activeAt = (at) => {
    const mins = scheduleLocalParts(at, zone).minutes;
    return s.windows.some((w) => inScheduleWindow(mins, w));
  };
  const inside = activeAt(now);
  for (let step = 1; step <= 48 * 60; step++) {
    const at = now + step * 60_000;
    if (activeAt(at) !== inside) return at;
  }
  return null;
}

// The one decision everything else reads. `bot` is a bot record
// (reads bot.schedule) or a schedule/string directly.
// opts: { tz (army tz, SLEEP_TZ), ownerCall / bypass — an owner
// directly calling this bot by name/DM/summon overrides its
// schedule for that interaction }.
export function scheduleDecision(bot, now = Date.now(), {
  tz = DEFAULT_SCHEDULE_TZ, ownerCall = false, bypass = false,
  withNextChange = false
} = {}) {
  const schedule = scheduleOf(bot);
  const zone = normalizeScheduleTimeZone(schedule?.tz ?? tz);
  const parts = scheduleLocalParts(now, zone);
  const base = {
    schedule, tz: zone, localMinutes: parts.minutes,
    // Minute-scan; opt-in so hot paths (evaluateSleep tick) stay cheap.
    nextChangeAt: withNextChange && schedule
      ? nextScheduleChange(schedule, now, zone) : null
  };
  if (ownerCall || bypass) {
    return { ...base, active: true, reason: 'owner-bypass' };
  }
  if (!schedule || schedule.kind === 'always') {
    return { ...base, active: true, reason: schedule ? 'always' : 'no-schedule' };
  }
  if (schedule.kind === 'off') {
    return { ...base, active: false, reason: 'off' };
  }
  const active = schedule.windows.some((w) => inScheduleWindow(parts.minutes, w));
  return { ...base, active, reason: active ? 'window' : 'outside-window' };
}

export const isActive = (bot, now = Date.now(), opts = {}) =>
  scheduleDecision(bot, now, opts).active;

// Owner direct call = owner named/mentioned/DM'd/summoned THIS bot
// (not ambient, not generic "jarvis"). That bypasses the schedule
// for the interaction; it does not rewrite the schedule. A manual
// !wake override also bypasses until it expires (presence.js).
export const shouldBypassSchedule = ({ isOwner = false, directCall = false } = {}) =>
  Boolean(isOwner && directCall);

// Split a pool by schedule at `now`. Used by guard selection and
// by coordinator code that wants "who is on duty" without sleep.
export function partitionBySchedule(bots = [], now = Date.now(), opts = {}) {
  const onDuty = [];
  const offDuty = [];
  for (const bot of bots ?? []) {
    if (!bot) continue;
    (isActive(bot, now, opts) ? onDuty : offDuty).push(bot);
  }
  return { onDuty, offDuty };
}

// One-line human summary for !schedule list / panel / doctor.
// Alias matching the owner-facing verb.
export const parseSchedule = normalizeSchedule;

export function describeSchedule(bot, now = Date.now(), opts = {}) {
  const d = scheduleDecision(bot, now, { ...opts, withNextChange: true });
  const label = formatSchedule(d.schedule);
  if (!d.schedule || d.schedule.kind === 'always') return 'always on duty';
  if (d.schedule.kind === 'off') return 'off (never on duty)';
  const flip = d.nextChangeAt
    ? `, ${d.active ? 'off at' : 'on at'} ${fmtScheduleMinutes(
      scheduleLocalParts(d.nextChangeAt, d.tz).minutes)}`
    : '';
  return `${label} ${d.tz} — ${d.active ? 'on duty' : 'off duty'}${flip}`;
}
