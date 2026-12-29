// Alive presence — pure schedule/status/pfp logic, no discord.js,
// no env, no I/O except the injected-fetch avatar download. The
// runtime singleton that wires this to live clients is alive.js.
//
// Three features share this module:
//   statuses — rotating presence tied to mood, niche, time of day,
//              and what the bot is doing right now
//   sleep    — seeded, staggered sleep windows in a real timezone;
//              sleeping bots sit out, name-calls get a groggy reply
//              (owner always), and a night-watch guard guarantees
//              at least 1-2 bots are awake at any moment
//   pfps     — avatar URL/image validation + capped download, so
//              !pfp never feeds Discord a webpage or a 50MB file

import { hashSeed, seededRng } from './util.js';
import { formatSchedule, scheduleDecision } from './schedule.js';

// discord.js ActivityType values, duplicated so this stays pure.
export const ACTIVITY = Object.freeze({
  playing: 0, streaming: 1, listening: 2, watching: 3, custom: 4, competing: 5
});
const ACTIVITY_NAME = Object.freeze(
  Object.fromEntries(Object.entries(ACTIVITY).map(([k, v]) => [v, k])));

export const MAX_STATUS_CHARS = 128;
export const MAX_AVATAR_BYTES = 10 * 1024 * 1024; // Discord avatar cap ~10MB
export const DEFAULT_SLEEP_TZ = 'America/Los_Angeles';
export const ROTATE_MIN_MS = 10 * 60_000;
export const ROTATE_MAX_MS = 25 * 60_000;

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const botKey = (bot) => String(bot?.id ?? bot?.label ?? bot ?? 'bot');

// --- Status bank ------------------------------------------------------
// [activityType, text]. Discord prepends the verb for playing /
// listening / watching / competing, so those texts read as objects.
// Custom text stands alone. Dry and short, like an actual status.

const S = (type, text) => Object.freeze({ type: ACTIVITY[type], text });

export const STATUS_BANK = Object.freeze({
  general: Object.freeze([
    S('custom', 'do not disturb (disturb me)'),
    S('custom', 'lurking'),
    S('competing', 'for no reason'),
    S('custom', 'in chat again. obviously'),
    S('watching', 'chat argue about nothing'),
    S('custom', 'lowkey judging'),
    S('custom', 'say my name'),
    S('playing', 'it cool'),
    S('custom', 'vc when'),
    S('listening', 'the aux'),
    S('custom', 'no thoughts rn'),
    S('watching', 'the timeline fall apart'),
    S('custom', 'talking too much again'),
    S('custom', 'unbothered'),
    S('playing', 'hard to get (im not)'),
    S('custom', 'wifi fine, patience gone'),
    S('watching', 'someone type for 5 minutes'),
    S('custom', 'chat menace'),
    S('listening', 'to chat talk'),
    S('custom', 'always here unfortunately'),
    S('competing', 'the group chat'),
    S('custom', 'buffering'),
    S('playing', 'dumb (its working)'),
    S('custom', 'outside is overrated'),
    S('watching', 'the drama'),
    S('custom', 'background character'),
    S('listening', 'voice notes at 2x'),
    S('custom', 'not ignoring u. probably'),
    S('playing', 'the long game'),
    S('custom', 'sleep schedule is fake')
  ]),
  mood: Object.freeze({
    hyped: Object.freeze([
      S('custom', 'ok im awake now'), S('competing', 'everything rn'),
      S('custom', 'too much energy rn'), S('playing', 'like it matters'),
      S('custom', 'focused, allegedly'), S('watching', 'chat lose it')
    ]),
    chill: Object.freeze([
      S('custom', 'not rushing anything'), S('listening', 'something smooth'),
      S('watching', 'nothing in particular'), S('custom', 'unbothered, online'),
      S('playing', 'it by ear'), S('custom', 'doing nothing on purpose')
    ]),
    tired: Object.freeze([
      S('custom', 'running on 4%'), S('custom', 'one eye open'),
      S('listening', 'to my bed calling'), S('playing', 'awake (losing)'),
      S('custom', 'nap soon. maybe'), S('watching', 'the clock')
    ]),
    salty: Object.freeze([
      S('custom', 'still thinking about that loss'), S('watching', 'the replay, unfortunately'),
      S('custom', 'not mad. just saying'), S('competing', 'out of spite'),
      S('playing', 'the blame game'), S('custom', 'recovering from that')
    ]),
    'locked-in': Object.freeze([
      S('custom', 'focused, allegedly'), S('competing', 'at full focus'),
      S('playing', 'to win'), S('custom', 'tunnel vision'),
      S('watching', 'every detail'), S('listening', 'to nothing')
    ]),
    goofy: Object.freeze([
      S('custom', 'brain not working rn'), S('playing', 'dumb games'),
      S('custom', 'in a weird mood'), S('watching', 'chat lose it'),
      S('listening', 'to the voices (theyre funny)'), S('custom', 'head empty')
    ])
  }),
  niche: Object.freeze({
    gaming: Object.freeze([
      S('playing', 'ranked (suffering)'), S('custom', 'one more game (lying)'),
      S('competing', 'ranked, pray for me'), S('watching', 'the killcam'),
      S('custom', 'aim is off today'), S('playing', 'like my rank depends on it')
    ]),
    anime: Object.freeze([
      S('watching', 'the new episode, no spoilers'), S('custom', 'one more episode (its 3am)'),
      S('watching', 'peak'), S('custom', 'sub over dub'),
      S('listening', 'to the opening again'), S('custom', 'skipping the filler')
    ]),
    music: Object.freeze([
      S('listening', 'the new drop'), S('custom', 'aux is mine tonight'),
      S('listening', 'to the same 5 songs'), S('custom', 'fixing my playlist again'),
      S('watching', 'the tracklist leak'), S('listening', 'to leaks')
    ]),
    sports: Object.freeze([
      S('watching', 'the game, stressed'), S('competing', 'from my couch'),
      S('custom', 'refs are blind'), S('watching', 'highlights at 2am'),
      S('custom', 'my team is my problem'), S('playing', 'fantasy manager')
    ]),
    gym: Object.freeze([
      S('custom', 'legs still hurt'), S('competing', 'against yesterday me'),
      S('listening', 'to the gym playlist'), S('custom', 'protein first'),
      S('watching', 'form checks'), S('custom', 'rest day (forced)')
    ]),
    cars: Object.freeze([
      S('watching', 'car edits'), S('custom', 'dream garage, empty wallet'),
      S('listening', 'to exhaust clips'), S('playing', 'mechanic in my head'),
      S('custom', 'gas mileage is a rumor'), S('watching', 'the build come together')
    ]),
    fashion: Object.freeze([
      S('custom', 'fit check later'), S('watching', 'the drop, wallet scared'),
      S('custom', 'rotation is serious'), S('playing', 'dress to impress'),
      S('custom', 'still hunting that pair'), S('watching', 'prices go stupid')
    ]),
    tech: Object.freeze([
      S('custom', 'battery at 12%'), S('watching', 'the keynote'),
      S('playing', 'with settings i shouldnt touch'), S('custom', 'update pending, ignoring it'),
      S('listening', 'to fan noise'), S('custom', 'checking specs again')
    ]),
    streaming: Object.freeze([
      S('watching', 'the stream'), S('custom', 'somebody clip that'),
      S('listening', 'to the vod'), S('watching', 'someone crash out live'),
      S('custom', 'mod privileges when'), S('playing', 'backseat gamer')
    ]),
    money: Object.freeze([
      S('custom', 'checking my balance. ouch'), S('watching', 'the chart do nothing'),
      S('competing', 'for a paycheck'), S('custom', 'broke again'),
      S('playing', 'the long game'), S('custom', 'budget is not budgeting')
    ]),
    school: Object.freeze([
      S('custom', 'homework exists unfortunately'), S('watching', 'the clock in class'),
      S('listening', 'to the lecture (not really)'), S('custom', 'due tomorrow, do tomorrow'),
      S('playing', 'student, badly'), S('custom', 'group project victim')
    ]),
    food: Object.freeze([
      S('custom', 'snack run when'), S('watching', 'food videos hungry'),
      S('custom', 'raiding the kitchen'), S('playing', 'chef (dangerous)'),
      S('custom', 'what we eating tonight'), S('listening', 'to my stomach complain')
    ])
  }),
  time: Object.freeze({
    morning: Object.freeze([
      S('custom', 'awake unfortunately'), S('listening', 'to morning playlist'),
      S('custom', 'coffee first'), S('watching', 'chat wake up'),
      S('playing', 'early bird (forced)'), S('custom', 'sun is up. great')
    ]),
    afternoon: Object.freeze([
      S('custom', 'afternoon slump'), S('watching', 'chat do nothing productive'),
      S('custom', 'chat is loud rn'), S('playing', 'hooky'),
      S('listening', 'to midday aux'), S('custom', 'still here')
    ]),
    evening: Object.freeze([
      S('custom', 'chat warming up'), S('watching', 'prime time chat'),
      S('custom', 'dinner then vc'), S('listening', 'to evening rotation'),
      S('playing', 'the night shift'), S('custom', 'golden hour')
    ]),
    late: Object.freeze([
      S('custom', 'late night chat'), S('watching', 'the night owls'),
      S('custom', 'sleep can wait'), S('listening', 'to 2am playlist'),
      S('playing', 'insomnia simulator'), S('custom', 'one more hour (its been three)')
    ])
  }),
  activity: Object.freeze({
    vc: Object.freeze([
      S('custom', 'in vc, pull up'), S('listening', 'to vc'),
      S('custom', 'mic on'), S('watching', 'vc fill up')
    ]),
    game: Object.freeze([
      S('competing', 'in a game rn'), S('custom', 'in a game, dont ping'),
      S('playing', 'for keeps'), S('custom', 'game in progress')
    ]),
    pack: Object.freeze([
      S('custom', 'pack mode'), S('competing', 'in the pack'),
      S('watching', 'someone get roasted'), S('custom', 'roasting rn')
    ]),
    banter: Object.freeze([
      S('custom', 'talking with the army'), S('watching', 'the bots argue'),
      S('custom', 'arguing again'), S('listening', 'to the crew talk')
    ]),
    group: Object.freeze([
      S('custom', 'with the squad'), S('watching', 'the group chat'),
      S('custom', 'squad business'), S('competing', 'with my group')
    ]),
    jtc: Object.freeze([
      S('custom', 'in vc, pull up'), S('listening', 'to vc'),
      S('custom', 'new vc just dropped'), S('watching', 'vc fill up')
    ]),
    event: Object.freeze([
      S('custom', 'event running'), S('competing', 'in the event'),
      S('watching', 'chat compete'), S('custom', 'hosting, allegedly')
    ]),
    debate: Object.freeze([
      S('custom', 'arguing a point'), S('competing', 'in a debate'),
      S('watching', 'chat pick sides'), S('custom', 'defending a take')
    ])
  }),
  goal: Object.freeze({
    'win-debate': Object.freeze([
      S('custom', 'need a debate win'), S('competing', 'for the argument')
    ]),
    catchphrase: Object.freeze([
      S('custom', 'fair enough'), S('custom', 'noted')
    ]),
    'defend-take': Object.freeze([
      S('custom', 'defending my take'), S('watching', 'for bad takes')
    ]),
    'roast-rival': Object.freeze([
      S('custom', 'watching my rival'), S('competing', 'out of spite')
    ]),
    'make-friend': Object.freeze([
      S('custom', 'meeting people'), S('watching', 'new faces')
    ]),
    'start-topic': Object.freeze([
      S('custom', 'starting something'), S('watching', 'chat wake up')
    ]),
    'pack-survive': Object.freeze([
      S('custom', 'surviving the pack'), S('competing', 'against the pack')
    ])
  }),
  sleeping: Object.freeze([
    S('custom', 'asleep. say my name if its urgent'),
    S('custom', 'sleeping'),
    S('custom', 'do not disturb (actually this time)'),
    S('custom', 'dreaming about ranked'),
    S('custom', 'zzz')
  ])
});

export const statusBankSize = () => {
  let n = STATUS_BANK.general.length + STATUS_BANK.sleeping.length;
  for (const group of [STATUS_BANK.mood, STATUS_BANK.niche,
    STATUS_BANK.time, STATUS_BANK.activity]) {
    for (const lines of Object.values(group)) n += lines.length;
  }
  return n;
};

export const timeBucket = (hour) =>
  hour >= 5 && hour < 12 ? 'morning'
    : hour >= 12 && hour < 18 ? 'afternoon'
      : hour >= 18 && hour < 23 ? 'evening' : 'late';

// Owner-pinned / user text: one line, no pings, Discord-capped.
export function sanitizeStatusText(raw) {
  const text = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]/g, ' ')
    .replace(/@everyone|@here/gi, 'everyone')
    .replace(/<@[!&]?\d+>|<#\d+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_STATUS_CHARS)
    .trim();
  return text || null;
}

// Pick a status for a bot right now. Context wins: what it's doing
// > mood > niche > time of day > general, weighted so it still
// varies. `previous` text is avoided when the pool allows.
export function pickStatus({
  bot = null, mood = null, niches = [], hour = 12, activity = null,
  goal = null, rng = Math.random, previous = null, asleep = false,
  pinned = null
} = {}) {
  if (asleep) return { ...pick(rng, STATUS_BANK.sleeping), source: 'sleeping' };
  const pin = sanitizeStatusText(pinned);
  if (pin) return { type: ACTIVITY.custom, text: pin, source: 'pinned' };

  const pools = [];
  if (activity && STATUS_BANK.activity[activity]) {
    pools.push(['activity', STATUS_BANK.activity[activity], 45]);
  }
  if (mood && STATUS_BANK.mood[mood]) pools.push(['mood', STATUS_BANK.mood[mood], 22]);
  const goalType = typeof goal === 'string' ? goal : goal?.type ?? goal?.goal;
  if (goalType && STATUS_BANK.goal[goalType] && !goal?.done) {
    pools.push(['goal', STATUS_BANK.goal[goalType], 12]);
  }
  const nichePools = (niches ?? [])
    .filter((n) => STATUS_BANK.niche[n])
    .map((n) => STATUS_BANK.niche[n]);
  if (nichePools.length) pools.push(['niche', nichePools.flat(), 22]);
  pools.push(['time', STATUS_BANK.time[timeBucket(hour)], 14]);
  pools.push(['general', STATUS_BANK.general, 17]);

  const total = pools.reduce((sum, [, , w]) => sum + w, 0);
  let roll = rng() * total;
  let chosen = pools[pools.length - 1];
  for (const pool of pools) {
    roll -= pool[2];
    if (roll <= 0) { chosen = pool; break; }
  }
  const [source, lines] = chosen;
  let line = pick(rng, lines);
  if (previous && lines.length > 1) {
    for (let i = 0; i < 4 && line.text === previous; i++) line = pick(rng, lines);
  }
  return { ...line, source };
}

// discord.js presence payload for a picked status. Custom status
// needs the name/state split or Discord shows nothing useful.
export function presencePayload({ status = 'online', type = null, text = null } = {}) {
  if (type === null || !text) return { status, activities: [] };
  if (type === ACTIVITY.custom) {
    return { status, activities: [{ name: 'Custom Status', state: text, type }] };
  }
  return { status, activities: [{ name: text, type }] };
}

export const describeStatus = (entry) => {
  if (!entry?.text) return 'no status';
  const kind = ACTIVITY_NAME[entry.type] ?? 'custom';
  return kind === 'custom' ? entry.text : `${kind} ${entry.text}`;
};

// Staggered rotation: first roll spread by bot seed, then every
// 10-25 min. Nobody rotates in lockstep.
export function rotationDelay(bot, { rng = Math.random, initial = false } = {}) {
  if (initial) {
    const spread = hashSeed(`presence:${botKey(bot)}`) % (15 * 60_000);
    return spread + Math.floor(rng() * 5000);
  }
  return ROTATE_MIN_MS + Math.floor(rng() * (ROTATE_MAX_MS - ROTATE_MIN_MS));
}

// --- Timezone helpers (Intl, no deps) --------------------------------

export function normalizeTimeZone(tz, fallback = DEFAULT_SLEEP_TZ) {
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

// Local wall-clock parts for an epoch instant in a timezone.
export function localParts(now, tz = DEFAULT_SLEEP_TZ) {
  const zone = normalizeTimeZone(tz);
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

export const localMinutes = (now, tz) => localParts(now, tz).minutes;
export const localHour = (now, tz) => localParts(now, tz).hour;

export const fmtMinutes = (mins) => {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

// --- Sleep windows -----------------------------------------------------

export const normalizeWindow = (w) => {
  if (!w || !Number.isFinite(w.startMin) || !Number.isFinite(w.endMin)) return null;
  const startMin = ((Math.round(w.startMin) % 1440) + 1440) % 1440;
  const endMin = ((Math.round(w.endMin) % 1440) + 1440) % 1440;
  if (startMin === endMin) return null;
  return { startMin, endMin, custom: Boolean(w.custom) };
};

export const windowDurationMin = (w) => {
  const win = normalizeWindow(w);
  if (!win) return 0;
  return (win.endMin - win.startMin + 1440) % 1440;
};

export const inSleepWindow = (minutes, window) => {
  const win = normalizeWindow(window);
  if (!win) return false;
  const m = ((minutes % 1440) + 1440) % 1440;
  return win.startMin < win.endMin
    ? m >= win.startMin && m < win.endMin
    : m >= win.startMin || m < win.endMin; // wraps midnight
};

// "23-7", "23:30-7:15", "11pm-7am" -> { startMin, endMin } or null.
export function parseSleepWindow(raw) {
  const text = String(raw ?? '').trim().toLowerCase()
    .replace(/\s+/g, '').replace(/–|—/g, '-');
  const m = text.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)?-(\d{1,2})(?::(\d{2}))?(am|pm)?$/);
  if (!m) return null;
  const toMin = (h, min, meridiem) => {
    let hour = Number(h);
    const minute = Number(min ?? 0);
    if (minute > 59) return null;
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      if (meridiem === 'pm' && hour !== 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;
    } else if (hour > 24 || (hour === 24 && minute !== 0)) return null;
    return (hour % 24) * 60 + minute;
  };
  const startMin = toMin(m[1], m[2], m[3]);
  const endMin = toMin(m[4], m[5], m[6]);
  if (startMin === null || endMin === null || startMin === endMin) return null;
  const duration = (endMin - startMin + 1440) % 1440;
  if (duration < 60 || duration > 16 * 60) return null;
  return { startMin, endMin, custom: true };
}

export const formatWindow = (w) => {
  const win = normalizeWindow(w);
  return win ? `${fmtMinutes(win.startMin)}–${fmtMinutes(win.endMin)}` : 'no window';
};

// Seeded candidate window for one bot: starts 23:00-02:00, sleeps
// 5-8h. Same bot, same candidate, across restarts.
export function seededWindow(bot) {
  const rng = seededRng(hashSeed(`sleep:${botKey(bot)}:${bot?.label ?? ''}`));
  const startMin = (23 * 60 + Math.floor(rng() * 7) * 30) % 1440; // 23:00..02:00
  const duration = (5 + Math.floor(rng() * 7) * 0.5) * 60; // 5..8h
  return { startMin, endMin: (startMin + duration) % 1440, custom: false };
}

export const minAwakeFor = (count) => (count <= 0 ? 0 : count < 4 ? 1 : 2);

// Assign windows to a pool: existing (custom or previously seeded)
// windows are preserved; missing ones get a seeded candidate chosen
// to keep overlap low so the whole army never crashes at once.
// Returns a Map botId -> window. Pure — caller persists.
export function assignSleepWindows(bots = []) {
  const list = [...bots].filter(Boolean);
  const assigned = new Map();
  for (const bot of list) {
    const existing = normalizeWindow(bot.sleepWindow);
    if (existing) assigned.set(botKey(bot), existing);
  }
  const asleepCountAt = (minute, extra = null) => {
    let n = 0;
    for (const win of assigned.values()) if (inSleepWindow(minute, win)) n++;
    if (extra && inSleepWindow(minute, extra)) n++;
    return n;
  };
  for (const bot of list) {
    if (assigned.has(botKey(bot))) continue;
    const base = seededWindow(bot);
    // Try the seeded window plus 30-min shifts either way; keep the
    // one whose worst overlap leaves the most bots awake.
    let best = base;
    let bestScore = Infinity;
    for (const shift of [0, 30, -30, 60, -60, 90, -90, 120, -120]) {
      const candidate = {
        startMin: (base.startMin + shift + 1440) % 1440,
        endMin: (base.endMin + shift + 1440) % 1440,
        custom: false
      };
      let worst = 0;
      let total = 0;
      for (let minute = 0; minute < 1440; minute += 30) {
        const n = asleepCountAt(minute, candidate);
        worst = Math.max(worst, n);
        total += n;
      }
      const score = worst * 1000 + total + Math.abs(shift);
      if (score < bestScore) { bestScore = score; best = candidate; }
    }
    assigned.set(botKey(bot), best);
  }
  return assigned;
}

// Next instant (epoch ms) where this window flips in/out, found by
// scanning forward — DST-proof enough and only runs on override set.
export function nextWindowChange(window, now, tz = DEFAULT_SLEEP_TZ) {
  const win = normalizeWindow(window);
  if (!win) return now + 60 * 60_000;
  const inside = inSleepWindow(localMinutes(now, tz), win);
  for (let step = 1; step <= 48 * 60; step++) {
    const at = now + step * 60_000;
    if (inSleepWindow(localMinutes(at, tz), win) !== inside) return at;
  }
  return now + 24 * 60 * 60_000;
}

// Manual override (!sleep <bot> now / !wake <bot>): holds until the
// bot's next scheduled window change, then the schedule resumes.
export function makeSleepOverride(mode, window, now, tz = DEFAULT_SLEEP_TZ) {
  return {
    mode: mode === 'sleep' ? 'sleep' : 'wake',
    setAt: now,
    expiresAt: nextWindowChange(window, now, tz)
  };
}

const activeOverride = (bot, now) => {
  const o = bot?.sleepOverride;
  if (!o || !['sleep', 'wake'].includes(o.mode)) return null;
  if (Number.isFinite(o.expiresAt) && now >= o.expiresAt) return null;
  return o;
};

// Who is asleep right now, for a given pool. The night-watch guard
// is the hard guarantee: if too few bots would be awake, the
// steadiest-seeded sleepers stay up instead (marked guard: true),
// whatever their window or override says. Manual wake always wins.
//
// Per-bot schedules (schedule.js, bot.schedule) layer on top:
// an off-duty bot counts as asleep (reason 'off-schedule') even
// when the sleep system is off — a schedule is an explicit owner
// setting, not part of the sleep toggle. Guard selection excludes
// off-duty bots while any on-duty sleeper can be drafted; only
// when every candidate is off duty does the guard override the
// schedule (scheduleOverride: true + guardNote). opts.ownerForce
// is the owner saying "yes, really, everybody off" — no guard
// draft at all. A manual wake override bypasses the schedule
// until it expires.
export function evaluateSleep(bots = [], {
  now = Date.now(), tz = DEFAULT_SLEEP_TZ, enabled = true,
  ownerForce = false
} = {}) {
  const list = [...bots].filter(Boolean);
  const windows = assignSleepWindows(list);
  const parts = localParts(now, tz);
  const states = new Map();
  let anyScheduleRestricts = false;
  for (const bot of list) {
    const window = windows.get(botKey(bot));
    const override = activeOverride(bot, now);
    const sched = scheduleDecision(bot, now, { tz });
    if (!sched.active) anyScheduleRestricts = true;
    const scheduled = enabled && inSleepWindow(parts.minutes, window);
    let asleep = scheduled;
    let reason = scheduled ? 'window' : 'awake';
    if (enabled && override?.mode === 'sleep') {
      asleep = true; reason = 'override-sleep';
    } else if (override?.mode === 'wake') {
      asleep = false; reason = 'override-wake';
    } else if (!sched.active) {
      asleep = true; reason = 'off-schedule';
    } else if (!enabled) {
      asleep = false; reason = 'sleep-off';
    }
    states.set(botKey(bot), {
      bot, window, asleep, reason, guard: false,
      override: override?.mode ?? null, localMinutes: parts.minutes,
      schedule: sched.schedule, scheduleActive: sched.active,
      scheduleReason: sched.reason, offSchedule: !sched.active,
      scheduleOverride: false, guardNote: null
    });
  }
  if ((enabled || anyScheduleRestricts) && !ownerForce && list.length) {
    const minAwake = minAwakeFor(list.length);
    let awake = [...states.values()].filter((s) => !s.asleep).length;
    if (awake < minAwake) {
      // Night watch: on-duty sleepers first (off-duty bots are
      // excluded unless nobody else can stand guard), then
      // deterministic per bot, rotating by local date so the same
      // bot isn't stuck up every night.
      const rank = (s) => (s.scheduleActive
        ? (s.reason === 'override-sleep' ? 1 : 0) : 2);
      const candidates = [...states.values()]
        .filter((s) => s.asleep)
        .sort((a, b) => rank(a) - rank(b)
          || hashSeed(`guard:${botKey(a.bot)}:${parts.dateKey}`)
            - hashSeed(`guard:${botKey(b.bot)}:${parts.dateKey}`));
      for (const candidate of candidates) {
        if (awake >= minAwake) break;
        candidate.asleep = false;
        candidate.guard = true;
        candidate.reason = 'night-watch';
        if (!candidate.scheduleActive) {
          candidate.scheduleOverride = true;
          candidate.guardNote = 'guard overrides schedule — every bot is off duty';
        }
        awake++;
      }
    }
  }
  return states;
}

// Name-called while asleep: owner always gets a groggy reply,
// everyone else mostly gets silence (small chance of groggy).
export const GroggyChance = 0.15;
export function groggyDecision({ isOwner = false, rng = Math.random } = {}) {
  if (isOwner) return { reply: true, reason: 'owner' };
  return rng() < GroggyChance
    ? { reply: true, reason: 'groggy' }
    : { reply: false, reason: 'asleep' };
}

export const GROGGY_LINES = Object.freeze([
  'mmh. what. i was asleep',
  'bro i was dreaming about ranked',
  'five more minutes. actually what do u need',
  'im up. barely. talk',
  'u woke me for this? go on',
  'huh. yeah. hi. what happened',
  'i was sleeping. this better matter',
  'ok im awake. this better be good'
]);

export const MORNING_LINES = Object.freeze([
  'morning. im back',
  'awake unfortunately. whats the move',
  'slept fine. dont ask',
  'back online. what did chat do',
  'morning. coffee first',
  'up now. catch me up'
]);

export const groggyLine = (rng = Math.random) => pick(rng, GROGGY_LINES);
export const morningLine = (rng = Math.random) => pick(rng, MORNING_LINES);

// --- Pfp validation + download ----------------------------------------

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);

export function isPrivateHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local')
    || host.endsWith('.internal') || host === '::1') return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
  return false;
}

// Only public https image URLs. Owner-only command, but the fetch
// happens from the server — no localhost/private targets, ever.
export function validateAvatarUrl(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch {
    return { ok: false, error: 'that is not a valid URL.' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: 'pfp URL must be https.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'pfp URL must not contain credentials.' };
  }
  if (isPrivateHost(url.hostname)) {
    return { ok: false, error: 'pfp URL must be a public host, not localhost/private.' };
  }
  return { ok: true, url: url.toString() };
}

export function validateImageMeta({ contentType = '', size = null } = {}) {
  const type = String(contentType).split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.has(type)) {
    return {
      ok: false,
      error: `that URL is ${type || 'not an image'} — need a PNG, JPEG, or GIF image.`
    };
  }
  if (Number.isFinite(size) && size > MAX_AVATAR_BYTES) {
    return {
      ok: false,
      error: `image is ${(size / 1048576).toFixed(1)}MB — Discord avatars cap at ~10MB.`
    };
  }
  return { ok: true, contentType: type };
}

// Magic-byte sniff so a mislabelled webpage never reaches Discord.
export function sniffImageType(buffer) {
  if (!buffer || buffer.length < 8) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e
    && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.toString('ascii', 0, 6) === 'GIF87a'
    || buffer.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
  return null;
}

// Download an avatar image with redirect, type, and size guards.
// fetchImpl is injected in tests. Returns { buffer, contentType,
// size, finalUrl } or throws an Error with a reply-ready message.
export async function fetchAvatarImage(rawUrl, {
  fetchImpl = globalThis.fetch, timeoutMs = 15_000,
  maxBytes = MAX_AVATAR_BYTES, maxRedirects = 3
} = {}) {
  let current = validateAvatarUrl(rawUrl);
  if (!current.ok) throw new Error(current.error);
  let url = current.url;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: 'image/png,image/jpeg,image/gif' }
      });
    } catch (e) {
      throw new Error(e?.name === 'AbortError'
        ? 'image download timed out — try a faster host.'
        : `image download failed: ${e?.message ?? e}`);
    } finally { clearTimeout(timer); }

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.('location');
      if (!location || hop === maxRedirects) {
        throw new Error('image URL redirected too many times.');
      }
      const next = validateAvatarUrl(new URL(location, url).toString());
      if (!next.ok) throw new Error(`image URL redirects somewhere unsafe: ${next.error}`);
      url = next.url;
      continue;
    }
    if (!res.ok) throw new Error(`image download failed: HTTP ${res.status}.`);

    const declared = Number(res.headers?.get?.('content-length'));
    const meta = validateImageMeta({
      contentType: res.headers?.get?.('content-type') ?? '',
      size: Number.isFinite(declared) ? declared : null
    });
    if (!meta.ok) throw new Error(meta.error);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('image is over the ~10MB avatar cap.');
    }

    const chunks = [];
    let size = 0;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('image is over the ~10MB avatar cap.');
        }
        chunks.push(Buffer.from(value));
      }
    } else {
      const buffer = Buffer.from(await res.arrayBuffer());
      size = buffer.length;
      if (size > maxBytes) throw new Error('image is over the ~10MB avatar cap.');
      chunks.push(buffer);
    }
    const buffer = Buffer.concat(chunks);
    const sniffed = sniffImageType(buffer);
    if (!sniffed) {
      throw new Error('that URL did not return a real PNG/JPEG/GIF image.');
    }
    return { buffer, contentType: sniffed, size, finalUrl: url };
  }
  throw new Error('image URL redirected too many times.');
}

// Discord avatar changes are rate-limited (~2/hour per bot). Turn
// the raw error into something the owner can act on.
export function formatAvatarError(e) {
  const retry = e?.retryAfter ?? e?.rawError?.retry_after
    ?? e?.data?.retry_after ?? null;
  const status = e?.status ?? e?.httpStatus ?? e?.code;
  if (status === 429 || retry !== null) {
    const seconds = Number(retry);
    const wait = Number.isFinite(seconds) && seconds > 0
      ? ` — try again in ${seconds >= 90
        ? `${Math.ceil(seconds / 60)} min` : `${Math.ceil(seconds)}s`}`
      : ' — try again in a bit';
    return `Discord rate-limited the avatar change (roughly 2/hour per bot)${wait}.`;
  }
  return `avatar change failed: ${e?.message ?? e}`;
}

// --- Presence manager ---------------------------------------------------
// Stateful but fully injected: entries are { rec, client, mood,
// niches, activity } and settings { presenceEnabled, sleepEnabled,
// tz }. tick() applies presence to clients whose status is due,
// changed, or whose sleep state flipped; returns transitions so the
// runtime can do wake-up lines / voice leave. Rate-limit friendly:
// per-bot rotation 10-25 min staggered, hard floor between updates.

export const PRESENCE_MIN_UPDATE_MS = 20_000;

export function createPresenceManager({ rng = Math.random, onTransition = null } = {}) {
  const current = new Map(); // botId -> {text,type,status,source,at,nextAt,asleep,activity}

  const apply = async (entry, payload, meta, now) => {
    const user = entry.client?.user;
    if (!user?.setPresence) return false;
    await user.setPresence(payload);
    current.set(botKey(entry.rec), { ...meta, at: now });
    return true;
  };

  async function tick(entries = [], settings = {}, now = Date.now(), { force = false } = {}) {
    const {
      presenceEnabled = true, sleepEnabled = true, tz = DEFAULT_SLEEP_TZ,
      sleepExemptIds = null, ownerForce = false
    } = settings;
    const list = entries.filter((e) => e?.rec && e?.client?.user);
    const sleepStates = evaluateSleep(list.map((e) => e.rec),
      { now, tz, enabled: sleepEnabled, ownerForce });
    const hour = localHour(now, tz);
    const transitions = [];
    let updated = 0;

    for (const entry of list) {
      const id = botKey(entry.rec);
      const sleep = sleepStates.get(id);
      // Group sleep-exempt bots never show asleep either.
      const asleep = Boolean(sleep?.asleep)
        && !(sleepExemptIds?.has?.(String(id)));
      const prev = current.get(id);
      const flipped = prev && prev.asleep !== asleep;
      if (flipped) {
        transitions.push({
          rec: entry.rec, client: entry.client,
          from: prev.asleep ? 'asleep' : 'awake',
          to: asleep ? 'asleep' : 'awake',
          reason: sleep?.reason ?? null, guard: Boolean(sleep?.guard), at: now
        });
      }

      const pinned = entry.rec.presencePin ?? null;
      const activity = asleep ? null : entry.activity ?? null;
      const due = !prev || now >= (prev.nextAt ?? 0);
      const activityChanged = prev && prev.activity !== activity && !asleep;
      const pinChanged = prev && (prev.pinned ?? null) !== (pinned ?? null);
      const rhythmChanged = prev && !asleep && !activity
        && prev.status !== (entry.presenceStatus === 'idle' ? 'idle' : 'online');
      const shouldUpdate = force || flipped || due || pinChanged
        || ((activityChanged || rhythmChanged) && now - (prev?.at ?? 0) >= 45_000);
      if (!shouldUpdate) continue;
      // Presence rate-limit floor, except the very first update and
      // sleep flips (those should be visible promptly).
      if (prev && !force && !flipped && now - prev.at < PRESENCE_MIN_UPDATE_MS) continue;

      let meta;
      if (asleep) {
        const line = presenceEnabled
          ? pickStatus({ asleep: true, rng, previous: prev?.text })
          : { type: null, text: null, source: 'sleeping' };
        meta = {
          text: line.text, type: line.type, status: 'idle',
          source: 'sleeping', asleep: true, activity: null, pinned,
          nextAt: now + rotationDelay(entry.rec, { rng })
        };
      } else if (!presenceEnabled) {
        meta = {
          text: null, type: null, status: 'online', source: 'off',
          asleep: false, activity, pinned,
          nextAt: now + rotationDelay(entry.rec, { rng })
        };
      } else {
        const line = pickStatus({
          bot: entry.rec, mood: entry.mood ?? null,
          niches: entry.niches ?? [], hour, activity,
          goal: entry.goal ?? null, rng,
          previous: prev?.text, pinned
        });
        // Activity rhythm may soften a bot to idle — never offline,
        // never dnd, and never while it is actively doing something.
        const status = !activity && !pinned
          && entry.presenceStatus === 'idle' ? 'idle' : 'online';
        meta = {
          text: line.text, type: line.type, status,
          source: line.source, asleep: false, activity, pinned,
          nextAt: now + rotationDelay(entry.rec, { rng })
        };
      }
      try {
        if (await apply(entry, presencePayload(meta), meta, now)) updated++;
      } catch { /* presence is cosmetic; next tick retries */ }
    }
    for (const t of transitions) {
      try { await onTransition?.(t); } catch { /* hooks never break tick */ }
    }
    return { updated, transitions, sleepStates };
  }

  return {
    tick,
    // Re-roll every awake, unpinned bot now (!presence shuffle).
    shuffle: (entries, settings, now = Date.now()) =>
      tick(entries, settings, now, { force: true }),
    current: (botId) => current.get(String(botId)) ?? null,
    snapshot: () => new Map(current),
    forget: (botId) => current.delete(String(botId)),
    // Prime a bot's first rotation so a fresh boot staggers instead
    // of every bot updating in the same second.
    prime(bot, now = Date.now()) {
      const id = botKey(bot);
      if (!current.has(id)) {
        current.set(id, {
          text: null, type: null, status: 'online', source: 'boot',
          asleep: false, activity: null, pinned: bot?.presencePin ?? null,
          at: 0,
          // First status within ~a minute, staggered by seed so a
          // fresh boot doesn't fire every presence update at once.
          nextAt: now + (hashSeed(`presence:${id}`) % 45_000)
        });
      }
    }
  };
}

// --- Formatting for commands/doctor ------------------------------------

export function formatPresence(entries = [], current = new Map(), sleepStates = new Map()) {
  if (!entries.length) return 'no bots in the pool.';
  return entries.map(({ rec, online }) => {
    const cur = current.get(botKey(rec));
    const sleep = sleepStates.get(botKey(rec));
    const name = rec.displayName ?? rec.label;
    if (!online) return `⚪ ${name} — offline`;
    if (sleep?.asleep) {
      return `🌙 ${name} — asleep (${formatWindow(sleep.window)})${cur?.text ? ` · ${cur.text}` : ''}`;
    }
    const pin = rec.presencePin ? ' (pinned)' : '';
    const guard = sleep?.guard ? ' · night watch' : '';
    return `🟢 ${name} — ${cur?.text ? describeStatus(cur) : 'no status yet'}${pin}${guard}`;
  }).join('\n');
}

export function formatSleep(entries = [], sleepStates = new Map(), { tz, enabled } = {}) {
  if (!entries.length) return 'no bots in the pool.';
  const lines = entries.map(({ rec, online }) => {
    const sleep = sleepStates.get(botKey(rec));
    const name = rec.displayName ?? rec.label;
    const window = formatWindow(sleep?.window ?? rec.sleepWindow);
    const sched = sleep?.schedule && sleep.schedule.kind !== 'always'
      ? ` · schedule ${formatSchedule(sleep.schedule)}` : '';
    if (!online) return `⚪ ${name} — offline (window ${window}${sched})`;
    if (sleep?.reason === 'off-schedule') {
      return `🌙 ${name} — off duty (schedule ${formatSchedule(sleep.schedule)})`;
    }
    if (!enabled) return `🟢 ${name} — sleep off (window ${window}${sched})`;
    if (sleep?.asleep) {
      return `🌙 ${name} — asleep until ${fmtMinutes(sleep.window?.endMin)} (${window}${sched})`;
    }
    const why = sleep?.guard
      ? (sleep.scheduleOverride
        ? 'night watch — guard overrides schedule, every bot is off duty'
        : 'night watch, staying up')
      : sleep?.override === 'wake' ? 'manually woken'
        : `sleeps ${window}`;
    return `🟢 ${name} — awake (${why}${sched})`;
  });
  return [...lines, `timezone ${tz} · !sleep off disables, !wake <bot|all> wakes`].join('\n');
}
