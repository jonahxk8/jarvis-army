// Progression + retention — pure logic on plain state, no
// discord.js, no I/O, no AI. Points are "clout". The whole system is
// optional: state.progression.enabled defaults ON and one toggle
// (setProgressionEnabled / panel) turns every award and streak
// into a no-op. Clock and rng are injectable everywhere they matter.
//
// State shape (all bounded, all JSON-safe):
//   state.progression = { enabled, users: { "guildId:userId": user } }
//   state.onboarding  = { "guildId:userId": onboardingRecord }
// user = { xp, level, clout, streak, bestStreak, lastDay, lastSeenAt,
//          achievements: [id], titles: [title], stats: {...},
//          daily: { day, counts: {source: xpAwardedToday}, bots: [] },
//          createdAt, updatedAt }
//
// Level curve: xpForLevel(L) = 100 * (L - 1)^2, so
// levelForXp(xp) = floor(sqrt(xp / 100)) + 1.
// Level 2 at 100 xp, 3 at 400, 5 at 1600, 10 at 8100, 20 at 36100.

import { clamp, seededRng } from './util.js';

export const MAX_PROGRESSION_USERS = 2000;
export const MAX_ONBOARDING = 2000;
const MAX_TITLES = 12;
const MAX_DAILY_BOTS = 24;
const DAY_MS = 24 * 60 * 60_000;

export const userKey = (guildId, userId) => `${guildId ?? 'dm'}:${userId}`;
const splitKey = (key) => {
  const i = String(key).indexOf(':');
  return i < 0
    ? { guildId: 'dm', userId: String(key) }
    : { guildId: String(key).slice(0, i), userId: String(key).slice(i + 1) };
};
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : fallback);
const cleanId = (v) => String(v ?? '').slice(0, 64);

// --- XP sources -------------------------------------------------------
// xp per award + anti-farm daily cap (max xp from that source per
// user per day). Caps are enforced in awardXp/recordAward: partial
// awards land up to the cap, then 0 with capped: true.
export const XP_AWARDS = Object.freeze({
  chat:           { xp: 5,   dailyCap: 100, label: 'chatting' },
  gamePlay:       { xp: 10,  dailyCap: 100, label: 'playing a game' },
  gameWin:        { xp: 50,  dailyCap: 250, label: 'winning a game' },
  debateWin:      { xp: 60,  dailyCap: 240, label: 'winning a debate' },
  packSurvive:    { xp: 75,  dailyCap: 225, label: 'surviving the pack' },
  vcMinute:       { xp: 2,   dailyCap: 120, label: 'voice time' },
  welcomeFriend:  { xp: 30,  dailyCap: 150, label: 'welcoming someone' },
  dailyCheckIn:   { xp: 25,  dailyCap: 25,  label: 'daily check-in' },
  dailyQuestion:  { xp: 20,  dailyCap: 20,  label: 'answering the daily question' },
  pollStart:      { xp: 15,  dailyCap: 45,  label: 'starting a poll' }
});

// Streak milestone bonuses (clout), paid once when the streak lands
// exactly on the milestone day.
export const STREAK_MILESTONES = Object.freeze({ 3: 15, 7: 50, 14: 100, 30: 250, 100: 1000 });

// --- Levels + titles --------------------------------------------------
export const xpForLevel = (level) => 100 * (Math.max(1, Math.trunc(level) || 1) - 1) ** 2;
export const levelForXp = (xp) => Math.floor(Math.sqrt(num(xp) / 100)) + 1;
export function xpProgress(xp) {
  const total = num(xp);
  const level = levelForXp(total);
  const floor = xpForLevel(level);
  const ceil = xpForLevel(level + 1);
  return {
    level, xp: total, levelFloor: floor, nextLevelAt: ceil,
    xpIntoLevel: total - floor, xpToNext: ceil - total,
    fraction: ceil > floor ? (total - floor) / (ceil - floor) : 0
  };
}

export const TITLES = Object.freeze([
  { minLevel: 1, title: 'new' },
  { minLevel: 3, title: 'regular' },
  { minLevel: 5, title: 'known' },
  { minLevel: 8, title: 'established' },
  { minLevel: 12, title: 'veteran' },
  { minLevel: 16, title: 'fixture' },
  { minLevel: 20, title: 'long-timer' },
  { minLevel: 30, title: 'original' }
]);
export function titleForLevel(level) {
  let title = TITLES[0].title;
  for (const t of TITLES) if (level >= t.minLevel) title = t.title;
  return title;
}
// Earned titles (user.titles) win over the level title; latest first.
export const titleForUser = (user) =>
  user?.titles?.[user.titles.length - 1] ?? titleForLevel(user?.level ?? 1);

// --- Day / week keys (timezone aware) ---------------------------------
export function dayKey(now = Date.now(), timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date(now));
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}
const dayNumber = (key) => Math.floor(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
// ISO-ish week key from a day key: "2026-W52" (Monday-start weeks).
export function weekKey(now = Date.now(), timeZone) {
  const key = typeof now === 'string' ? now : dayKey(now, timeZone);
  const d = new Date(`${key}T00:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
  const thursday = new Date(monday.getTime() + 3 * DAY_MS);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / (7 * DAY_MS)) + 1;
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
function localHour(now, timeZone) {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || undefined, hour: '2-digit', hourCycle: 'h23'
    }).format(new Date(now))) % 24;
  } catch {
    return new Date(now).getHours();
  }
}

// --- State plumbing ---------------------------------------------------
const STAT_KEYS = [
  'messages', 'games', 'wins', 'debateWins', 'packsSurvived', 'vcMinutes',
  'welcomes', 'pollsStarted', 'questionsAnswered',
  'nightMessages', 'trendsStarted', 'botChats', 'checkIns'
];
const freshStats = () => Object.fromEntries(STAT_KEYS.map((k) => [k, 0]));

function normalizeUser(raw, now) {
  const u = (raw && typeof raw === 'object') ? raw : {};
  u.xp = num(u.xp);
  u.level = levelForXp(u.xp);
  u.clout = num(u.clout);
  u.streak = Math.trunc(num(u.streak));
  u.bestStreak = Math.max(Math.trunc(num(u.bestStreak)), u.streak);
  u.lastDay = typeof u.lastDay === 'string' ? u.lastDay : null;
  u.lastSeenAt = num(u.lastSeenAt);
  u.achievements = Array.isArray(u.achievements)
    ? [...new Set(u.achievements.filter((a) => typeof a === 'string'))].slice(0, 64) : [];
  u.titles = Array.isArray(u.titles)
    ? [...new Set(u.titles.filter((t) => typeof t === 'string' && t))].slice(-MAX_TITLES) : [];
  const stats = freshStats();
  if (u.stats && typeof u.stats === 'object') {
    for (const k of STAT_KEYS) stats[k] = num(u.stats[k]);
  }
  u.stats = stats;
  if (!u.daily || typeof u.daily !== 'object') u.daily = { day: null, counts: {}, bots: [] };
  u.daily.counts = (u.daily.counts && typeof u.daily.counts === 'object') ? u.daily.counts : {};
  u.daily.bots = Array.isArray(u.daily.bots) ? u.daily.bots.slice(0, MAX_DAILY_BOTS) : [];
  u.createdAt = num(u.createdAt) || now;
  u.updatedAt = num(u.updatedAt) || u.createdAt;
  return u;
}

export function ensureProgressionState(state, now = Date.now()) {
  state.progression = (state.progression && typeof state.progression === 'object')
    ? state.progression : {};
  state.progression.enabled ??= true; // default ON, easy off
  state.progression.users = (state.progression.users && typeof state.progression.users === 'object')
    ? state.progression.users : {};
  delete state.quests; // legacy store from a removed feature; purge it
  state.onboarding = (state.onboarding && typeof state.onboarding === 'object')
    ? state.onboarding : {};
  pruneProgression(state, { now });
  return state.progression;
}

export const progressionEnabled = (state) => state?.progression?.enabled !== false;
export function setProgressionEnabled(state, enabled) {
  ensureProgressionState(state);
  state.progression.enabled = Boolean(enabled);
  return state.progression.enabled;
}

// Bound every store, fair-share per guild: evict the
// least-recently-updated record of whichever guild holds the
// most records, so one busy guild's XP table never evicts
// another guild's users at the global cap.
export function pruneProgression(state, {
  now = Date.now(), maxUsers = MAX_PROGRESSION_USERS,
  maxOnboarding = MAX_ONBOARDING
} = {}) {
  let removed = 0;
  const prune = (obj, cap, stampOf) => {
    if (!obj) return;
    while (Object.keys(obj).length > cap) {
      const counts = new Map();
      for (const k of Object.keys(obj)) {
        const g = splitKey(k).guildId;
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
      const biggest = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])[0][0];
      const victim = Object.keys(obj)
        .filter((k) => splitKey(k).guildId === biggest)
        .sort((a, b) => stampOf(obj[a]) - stampOf(obj[b]))[0];
      delete obj[victim];
      removed++;
    }
  };
  prune(state?.progression?.users, maxUsers, (u) => num(u?.updatedAt) || num(u?.lastSeenAt));
  prune(state?.onboarding, maxOnboarding, (o) => num(o?.lastTouchAt) || num(o?.joinedAt));
  void now;
  return removed;
}

export function getUser(state, guildId, userId, { create = false, now = Date.now() } = {}) {
  ensureProgressionState(state, now);
  const key = userKey(guildId, userId);
  let user = state.progression.users[key];
  if (!user && create) {
    user = normalizeUser({}, now);
    state.progression.users[key] = user;
    pruneProgression(state, { now });
    // Pruning must never evict the record we just created for a caller
    // about to mutate it; if it did (all others newer), re-add.
    if (!state.progression.users[key]) state.progression.users[key] = user;
  } else if (user) {
    user = normalizeUser(user, now);
    state.progression.users[key] = user;
  }
  return user ?? null;
}

// --- Core award path --------------------------------------------------
// Internal: add xp, detect level-ups, pay clout bonus per level gained
// (10 x new level). No caps here — callers decide.
function addXp(user, amount, now) {
  const from = user.level;
  user.xp += Math.max(0, Math.trunc(amount));
  user.level = levelForXp(user.xp);
  let cloutBonus = 0;
  for (let l = from + 1; l <= user.level; l++) cloutBonus += 10 * l;
  user.clout += cloutBonus;
  user.updatedAt = now;
  user.lastSeenAt = Math.max(user.lastSeenAt, now);
  return { levelUp: user.level > from, fromLevel: from, toLevel: user.level, cloutBonus };
}

function resetDailyIfNeeded(user, today) {
  if (user.daily.day !== today) user.daily = { day: today, counts: {}, bots: [] };
}

// awardXp(state, { guildId, userId, amount, reason, now, timeZone })
// amount defaults to XP_AWARDS[reason].xp. Known reasons are capped
// per day (anti-farm); unknown reasons with an explicit amount are
// uncapped (owner grants). Returns what actually landed.
export function awardXp(state, {
  guildId, userId, amount, reason = 'chat', now = Date.now(), timeZone
} = {}) {
  ensureProgressionState(state, now);
  if (!progressionEnabled(state)) {
    return { awarded: 0, capped: false, disabled: true, levelUp: false, user: null, newlyUnlocked: [] };
  }
  const user = getUser(state, guildId, userId, { create: true, now });
  const spec = XP_AWARDS[reason];
  const wanted = Math.max(0, Math.trunc(amount ?? spec?.xp ?? 0));
  resetDailyIfNeeded(user, dayKey(now, timeZone));
  let awarded = wanted;
  let capped = false;
  if (spec) {
    const used = num(user.daily.counts[reason]);
    awarded = Math.min(wanted, Math.max(0, spec.dailyCap - used));
    capped = awarded < wanted;
    user.daily.counts[reason] = used + awarded;
  }
  const up = addXp(user, awarded, now);
  const newlyUnlocked = checkAchievements(state, user);
  return {
    awarded, capped, disabled: false, reason, user,
    levelUp: up.levelUp, fromLevel: up.fromLevel, toLevel: up.toLevel,
    cloutBonus: up.cloutBonus, newlyUnlocked
  };
}

// Which stat each award source bumps.
const SOURCE_STATS = {
  chat: ['messages'], gamePlay: ['games'], gameWin: ['games', 'wins'],
  debateWin: ['games', 'wins', 'debateWins'], packSurvive: ['packsSurvived'],
  vcMinute: ['vcMinutes'], welcomeFriend: ['welcomes'],
  dailyQuestion: ['questionsAnswered'], pollStart: ['pollsStarted'],
  dailyCheckIn: ['checkIns']
};

// recordAward: awardXp + stat bookkeeping for that source. Stats count
// even when xp is capped out — the activity still happened.
// amount = xp override; units = how many stat units (e.g. vc minutes).
export function recordAward(state, {
  guildId, userId, source = 'chat', amount, units = 1, now = Date.now(), timeZone
} = {}) {
  const result = awardXp(state, { guildId, userId, amount, reason: source, now, timeZone });
  if (result.disabled) return result;
  const user = result.user;
  for (const k of SOURCE_STATS[source] ?? []) user.stats[k] += Math.max(0, units);
  if (source === 'chat') {
    const hour = localHour(now, timeZone);
    if (hour < 5) user.stats.nightMessages += Math.max(0, units);
  }
  result.newlyUnlocked = [
    ...result.newlyUnlocked, ...checkAchievements(state, user)
  ].filter((a, i, arr) => arr.findIndex((b) => b.id === a.id) === i);
  return result;
}

// Bump a stat directly (trends started, bot chats, ...). No xp.
export function recordStat(state, {
  guildId, userId, kind, amount = 1, botId, now = Date.now(), timeZone
} = {}) {
  ensureProgressionState(state, now);
  if (!progressionEnabled(state)) return { disabled: true, user: null, newlyUnlocked: [] };
  const user = getUser(state, guildId, userId, { create: true, now });
  let counted = Math.max(0, amount);
  if (kind === 'botChats' && botId) {
    // "talk to 3 different bots" must mean different: dedupe per day.
    resetDailyIfNeeded(user, dayKey(now, timeZone));
    const id = cleanId(botId);
    if (user.daily.bots.includes(id)) counted = 0;
    else if (user.daily.bots.length < MAX_DAILY_BOTS) user.daily.bots.push(id);
  }
  if (STAT_KEYS.includes(kind)) user.stats[kind] += counted;
  user.updatedAt = now;
  user.lastSeenAt = Math.max(user.lastSeenAt, now);
  return { disabled: false, counted, user, newlyUnlocked: checkAchievements(state, user) };
}

// One-call activity hook for the runtime: xp + stats + achievements.
// source is an XP_AWARDS key; botId also records a distinct-bot chat
// (deduped per day) in stats.botChats.
export function recordActivity(state, {
  guildId, userId, source = 'chat', amount, units = 1, botId,
  now = Date.now(), timeZone
} = {}) {
  const award = recordAward(state, { guildId, userId, source, amount, units, now, timeZone });
  if (award.disabled) return award;
  if (botId) {
    const stat = recordStat(state, { guildId, userId, kind: 'botChats', botId, now, timeZone });
    award.newlyUnlocked = [
      ...award.newlyUnlocked, ...stat.newlyUnlocked
    ].filter((a, i, arr) => arr.findIndex((b) => b.id === a.id) === i);
  }
  return award;
}

// --- Streaks ----------------------------------------------------------
// Daily check-in. Same day = no-op, yesterday = streak + 1, older =
// reset to 1. Milestone days pay a clout bonus + the check-in xp.
export function checkIn(state, { guildId, userId, now = Date.now(), timeZone } = {}) {
  ensureProgressionState(state, now);
  if (!progressionEnabled(state)) {
    return { disabled: true, streak: 0, alreadyCheckedIn: false, milestone: null, user: null };
  }
  const user = getUser(state, guildId, userId, { create: true, now });
  const today = dayKey(now, timeZone);
  if (user.lastDay === today) {
    return {
      disabled: false, alreadyCheckedIn: true, streak: user.streak,
      bestStreak: user.bestStreak, milestone: null, awarded: 0, user, newlyUnlocked: []
    };
  }
  const gap = user.lastDay ? dayNumber(today) - dayNumber(user.lastDay) : Infinity;
  user.streak = gap === 1 ? user.streak + 1 : 1;
  user.bestStreak = Math.max(user.bestStreak, user.streak);
  user.lastDay = today;
  const milestoneClout = STREAK_MILESTONES[user.streak] ?? 0;
  if (milestoneClout) user.clout += milestoneClout;
  const award = recordAward(state, { guildId, userId, source: 'dailyCheckIn', now, timeZone });
  return {
    disabled: false, alreadyCheckedIn: false, streak: user.streak,
    bestStreak: user.bestStreak, reset: gap > 1,
    milestone: milestoneClout ? { streak: user.streak, clout: milestoneClout } : null,
    awarded: award.awarded, levelUp: award.levelUp, toLevel: award.toLevel,
    user,
    newlyUnlocked: checkAchievements(state, user)
  };
}

// --- Achievements -----------------------------------------------------
const ach = (id, badge, name, desc, test, clout = 25) =>
  Object.freeze({ id, badge, name, desc, test, clout });
export const ACHIEVEMENTS = Object.freeze([
  ach('first-message', '✉️', 'first message', 'send 1 message', (u) => u.stats.messages >= 1, 10),
  ach('messages-500', '💬', '500 messages', 'send 500 messages', (u) => u.stats.messages >= 500, 50),
  ach('messages-2000', '🗨️', '2000 messages', 'send 2000 messages', (u) => u.stats.messages >= 2000, 150),
  ach('pack-survived', '🐺', 'pack survived', 'survive 1 pack roast', (u) => u.stats.packsSurvived >= 1, 25),
  ach('pack-x10', '🐺', 'pack x10', 'survive 10 pack roasts', (u) => u.stats.packsSurvived >= 10, 100),
  ach('debate-won', '🎤', 'debate won', 'win 1 debate', (u) => u.stats.debateWins >= 1, 25),
  ach('debates-x5', '🎤', 'debates x5', 'win 5 debates', (u) => u.stats.debateWins >= 5, 100),
  ach('first-win', '🏆', 'first win', 'win 1 game', (u) => u.stats.wins >= 1, 25),
  ach('games-25', '🎮', '25 games', 'play 25 games', (u) => u.stats.games >= 25, 75),
  ach('voice-2h', '🎧', 'voice 2h', 'spend 2 hours in voice', (u) => u.stats.vcMinutes >= 120, 50),
  ach('voice-10h', '🎧', 'voice 10h', 'spend 10 hours in voice', (u) => u.stats.vcMinutes >= 600, 150),
  ach('welcomed-one', '👋', 'welcomed one', 'welcome 1 new member', (u) => u.stats.welcomes >= 1, 15),
  ach('welcomed-5', '👋', 'welcomed 5', 'welcome 5 new members', (u) => u.stats.welcomes >= 5, 75),
  ach('streak-3', '🔥', 'streak 3', '3-day check-in streak', (u) => u.bestStreak >= 3, 20),
  ach('streak-7', '🔥', 'streak 7', '7-day check-in streak', (u) => u.bestStreak >= 7, 75),
  ach('streak-30', '🔥', 'streak 30', '30-day check-in streak', (u) => u.bestStreak >= 30, 300),
  ach('check-ins-x10', '✓', 'check-ins x10', 'check in 10 times', (u) => u.stats.checkIns >= 10, 40),
  ach('wins-x10', '🏆', 'wins x10', 'win 10 games', (u) => u.stats.wins >= 10, 150),
  ach('night-messages', '🌙', 'night messages', 'send 10 messages after midnight', (u) => u.stats.nightMessages >= 10, 40),
  ach('trends-x3', '📈', 'trends x3', 'start 3 trends', (u) => u.stats.trendsStarted >= 3, 60),
  ach('polls-x5', '📊', 'polls x5', 'start 5 polls', (u) => u.stats.pollsStarted >= 5, 40),
  ach('level-5', '⭐', 'level 5', 'reach level 5', (u) => u.level >= 5, 50),
  ach('level-10', '⭐', 'level 10', 'reach level 10', (u) => u.level >= 10, 150),
  ach('level-20', '⭐', 'level 20', 'reach level 20', (u) => u.level >= 20, 400),
  ach('clout-1000', '●', '1000 clout', 'hold 1000 clout', (u) => u.clout >= 1000, 100)
]);
export const achievementById = (id) => ACHIEVEMENTS.find((a) => a.id === id) ?? null;
export const badgeLine = (a) => `${a.badge} ${a.name}`;

// checkAchievements(state, user) or (state, { guildId, userId }).
// Unlocks once, pays the clout bonus, returns the newly unlocked list.
export function checkAchievements(state, userOrRef) {
  let user = null;
  if (userOrRef && typeof userOrRef === 'object' && userOrRef.stats) {
    user = normalizeUser(userOrRef, Date.now());
  } else if (userOrRef && typeof userOrRef === 'object') {
    user = getUser(state, userOrRef.guildId, userOrRef.userId);
  }
  if (!user) return [];
  const newly = [];
  for (const a of ACHIEVEMENTS) {
    if (!user.achievements.includes(a.id) && a.test(user)) {
      user.achievements.push(a.id);
      user.clout += a.clout;
      newly.push(a);
    }
  }
  return newly;
}

// --- Leaderboard + profile --------------------------------------------
export function leaderboard(state, guildId, { by = 'xp', limit = 10 } = {}) {
  ensureProgressionState(state);
  const field = ['xp', 'clout', 'streak'].includes(by) ? by : 'xp';
  const prefix = `${guildId ?? 'dm'}:`;
  return Object.entries(state.progression.users)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, raw]) => {
      const u = normalizeUser(raw, Date.now());
      return {
        userId: splitKey(key).userId, guildId: guildId ?? 'dm',
        xp: u.xp, level: u.level, clout: u.clout, streak: u.streak,
        title: titleForUser(u), achievements: u.achievements.length
      };
    })
    .sort((a, b) => b[field] - a[field] || b.xp - a.xp || b.clout - a.clout)
    .slice(0, clamp(Math.trunc(limit) || 10, 1, 100))
    .map((row, i) => ({ rank: i + 1, ...row }));
}

const bar = (fraction, width = 10) => {
  const filled = clamp(Math.round(fraction * width), 0, width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
};

// Text card for `jarvis profile @user`. familiarity: string, number
// (0..1 or message count) or { label } — rendered only when given.
export function profileCard(state, {
  guildId, userId, name, familiarity, achievements
} = {}) {
  ensureProgressionState(state);
  const user = getUser(state, guildId, userId) ?? normalizeUser({}, Date.now());
  const prog = xpProgress(user.xp);
  const ids = achievements ?? user.achievements;
  const badges = ids.map((a) => (typeof a === 'string' ? achievementById(a) : a))
    .filter(Boolean).map(badgeLine);
  const displayName = String(name ?? userId ?? 'someone').slice(0, 48);
  const lines = [
    `${displayName} — ${titleForUser(user)}`,
    `level ${prog.level} · ${prog.xp} xp · ${prog.xpToNext} to level ${prog.level + 1}`,
    `${bar(prog.fraction)} ${Math.round(prog.fraction * 100)}%`,
    `clout ${user.clout} · streak ${user.streak} day${user.streak === 1 ? '' : 's'} (best ${user.bestStreak})`,
    `badges: ${badges.length ? badges.join(' · ') : 'none'}`,
    `messages ${user.stats.messages} · games ${user.stats.games} · wins ${user.stats.wins} · debates won ${user.stats.debateWins}`,
    `packs survived ${user.stats.packsSurvived} · vc ${user.stats.vcMinutes}m · welcomes ${user.stats.welcomes} · check-ins ${user.stats.checkIns}`
  ];
  if (familiarity !== undefined && familiarity !== null && familiarity !== '') {
    const label = typeof familiarity === 'object'
      ? familiarity.label
      : typeof familiarity === 'number'
        ? (familiarity >= 0.75 ? 'known well'
          : familiarity >= 0.4 ? 'known'
            : familiarity > 0 ? 'seen around' : 'new')
        : String(familiarity);
    if (label) lines.push(`familiarity: ${label}`);
  }
  if (!progressionEnabled(state)) lines.push('progression: off');
  return {
    name: displayName, title: titleForUser(user), level: prog.level,
    xp: prog.xp, xpToNext: prog.xpToNext, clout: user.clout,
    streak: user.streak, badges, lines, text: lines.join('\n'), user
  };
}

// Dry one-liners for the runtime. No hype, just the numbers.
export const levelUpLine = (level) => `level ${level}.`;
export const achievementLine = (a) =>
  a ? `achievement: ${a.name}. +${a.clout ?? 0} clout.` : 'achievement.';

// --- Onboarding + retention -------------------------------------------
export const ONBOARDING_STAGES = Object.freeze(['new', 'day1', 'day3', 'week1', 'done']);
const ONBOARDING_DUE = [
  { stage: 'new', action: 'day1-question', afterDays: 1, next: 'day1',
    lines: [
      '{name}, day one. drop a take.',
      '{name}, settled in? say something.'
    ] },
  { stage: 'day1', action: 'day3-game-invite', afterDays: 3, next: 'day3',
    lines: [
      '{name}, game running if you want in.',
      '{name}, debate or game later. your call.'
    ] },
  { stage: 'day3', action: 'week1-profile', afterDays: 7, next: 'done',
    lines: [
      '{name}, one week. jarvis profile has your stats.',
      '{name}, week one done. profile is up if you want it.'
    ] }
];

function onboardingRecord(state, guildId, userId, { joinedAt, now }) {
  ensureProgressionState(state, now);
  const key = userKey(guildId, userId);
  let rec = state.onboarding[key];
  if (!rec || typeof rec !== 'object') {
    rec = {
      joinedAt: num(joinedAt) || now, stage: 'new',
      lastTouchAt: 0
    };
    state.onboarding[key] = rec;
    pruneProgression(state, { now });
    if (!state.onboarding[key]) state.onboarding[key] = rec;
  }
  if (!ONBOARDING_STAGES.includes(rec.stage)) rec.stage = 'new';
  delete rec.optInDm; // legacy field; proactive DMs are not a thing
  rec.joinedAt = num(rec.joinedAt) || num(joinedAt) || now;
  rec.lastTouchAt = num(rec.lastTouchAt);
  return rec;
}

// Due onboarding action for a member, or null. Sequential: a member
// first seen on day 8 still gets day1 first, one touch at a time.
// Does not advance the stage — call markOnboardingTouch after sending.
export function onboardingStep(state, {
  guildId, userId, joinedAt, now = Date.now(), name, rng
} = {}) {
  const rec = onboardingRecord(state, guildId, userId, { joinedAt, now });
  const due = ONBOARDING_DUE.find((d) => d.stage === rec.stage);
  if (!due) return null;
  const ageDays = (now - rec.joinedAt) / DAY_MS;
  if (ageDays < due.afterDays) return null;
  const pick = typeof rng === 'function' ? rng : seededRng(`${guildId}:${userId}:${due.action}`);
  const line = due.lines[clamp(Math.floor(pick() * due.lines.length), 0, due.lines.length - 1)]
    .replace('{name}', String(name ?? 'friend').slice(0, 48));
  return {
    action: due.action, stage: rec.stage, nextStage: due.next,
    ageDays: Math.floor(ageDays), line,
    // In-server only. Bots reply to DMs, they never start one.
    channel: 'server'
  };
}

export function markOnboardingTouch(state, {
  guildId, userId, action, now = Date.now()
} = {}) {
  const rec = onboardingRecord(state, guildId, userId, { now });
  const due = ONBOARDING_DUE.find((d) => d.stage === rec.stage && (!action || d.action === action));
  if (due) rec.stage = due.next === 'done' ? 'done' : due.next;
  else if (rec.stage === 'week1') rec.stage = 'done';
  rec.lastTouchAt = now;
  return rec;
}

const REENGAGE_LINES = [
  '{name}, been a while.',
  '{name}, you still around?',
  '{name}, quiet lately. all good?'
];
// In-server re-engagement list. Always channel: 'server' — bots reply
// to DMs, they never start one, so there is no DM path here at all.
export function inactiveMembers(state, {
  guildId, now = Date.now(), lastSeenMap = {}, inactiveDays = 7, limit = 20
} = {}) {
  ensureProgressionState(state, now);
  const entries = lastSeenMap instanceof Map
    ? [...lastSeenMap.entries()] : Object.entries(lastSeenMap ?? {});
  const rows = [];
  for (const [userId, raw] of entries) {
    const lastSeenAt = num(typeof raw === 'object' && raw !== null
      ? (raw.lastSeenAt ?? raw.lastSeen ?? raw.at) : raw);
    if (!lastSeenAt) continue;
    const daysInactive = Math.floor((now - lastSeenAt) / DAY_MS);
    if (daysInactive < inactiveDays) continue;
    const rng = seededRng(`${guildId}:${userId}:${dayKey(now)}`);
    rows.push({
      userId: String(userId), guildId: guildId ?? 'dm', lastSeenAt, daysInactive,
      channel: 'server',
      line: REENGAGE_LINES[Math.floor(rng() * REENGAGE_LINES.length)]
        .replace('{name}', String(raw?.name ?? 'friend').slice(0, 48))
    });
  }
  return rows.sort((a, b) => b.daysInactive - a.daysInactive)
    .slice(0, clamp(Math.trunc(limit) || 20, 1, 100));
}

// --- Milestones -------------------------------------------------------
export const MEMBER_MILESTONES = Object.freeze(
  [50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000]);
export const MESSAGE_MILESTONES = Object.freeze(
  [1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000]);

// Celebration lines for thresholds crossed since the previous counts.
// anniversaries: [{ label, at }] due within the last day, or
// { serverAgeDays, prevAgeDays } for yearly server anniversaries.
export function milestoneCheck({
  memberCount, prevCount, messageCount, prevMessageCount,
  anniversaries = [], serverAgeDays, prevAgeDays, now = Date.now()
} = {}) {
  const out = [];
  const crossed = (thresholds, prev, current) => thresholds.filter(
    (t) => num(prev) < t && num(current) >= t);
  if (memberCount !== undefined && prevCount !== undefined) {
    for (const t of crossed(MEMBER_MILESTONES, prevCount, memberCount)) {
      out.push({
        kind: 'members', threshold: t,
        line: `${t} members.`
      });
    }
  }
  if (messageCount !== undefined && prevMessageCount !== undefined) {
    for (const t of crossed(MESSAGE_MILESTONES, prevMessageCount, messageCount)) {
      out.push({
        kind: 'messages', threshold: t,
        line: `${t.toLocaleString('en-US')} messages.`
      });
    }
  }
  if (serverAgeDays !== undefined && prevAgeDays !== undefined) {
    for (let years = 1; years * 365 <= num(serverAgeDays); years++) {
      if (num(prevAgeDays) < years * 365) {
        out.push({
          kind: 'anniversary', threshold: years,
          line: `${years} year${years === 1 ? '' : 's'}.`
        });
      }
    }
  }
  for (const a of anniversaries ?? []) {
    const at = num(a?.at);
    if (at && at <= now && now - at < DAY_MS) {
      out.push({
        kind: 'anniversary', label: String(a.label ?? 'anniversary').slice(0, 64),
        line: `${String(a.label ?? 'anniversary').slice(0, 64)} today.`
      });
    }
  }
  return out;
}

// --- Privacy + stats --------------------------------------------------
// forget-me covers the new data too: progression and onboarding.
export function forgetUser(state, guildId, userId) {
  ensureProgressionState(state);
  const key = userKey(guildId, userId);
  const removed = {
    progression: Boolean(state.progression.users[key]),
    onboarding: Boolean(state.onboarding[key])
  };
  delete state.progression.users[key];
  delete state.onboarding[key];
  return { ...removed, removed: removed.progression || removed.onboarding };
}

export function progressionStats(state) {
  ensureProgressionState(state);
  const users = Object.values(state.progression.users);
  const guilds = new Set(Object.keys(state.progression.users).map((k) => splitKey(k).guildId));
  let totalXp = 0, totalClout = 0, achievementsUnlocked = 0, topLevel = 0;
  for (const raw of users) {
    const u = normalizeUser(raw, Date.now());
    totalXp += u.xp;
    totalClout += u.clout;
    achievementsUnlocked += u.achievements.length;
    topLevel = Math.max(topLevel, u.level);
  }
  return {
    enabled: progressionEnabled(state),
    users: users.length, guilds: guilds.size,
    onboarding: Object.keys(state.onboarding).length,
    totalXp, totalClout, achievementsUnlocked, topLevel
  };
}
