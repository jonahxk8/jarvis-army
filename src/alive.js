// Alive presence runtime — wires the pure logic in presence.js to
// live clients. Army registers each bot on spawn; chat registers a
// mood provider + wake-line hook; commands drive the toggles.
//
// Circular-import discipline: alive imports store/state/core/trends
// and presence only. It never imports army/chat/commands — they
// import alive and register hooks into it.

import { config, log } from './core.js';
import { store } from './store.js';
import { saveState, state } from './state.js';
import { nichesFor } from './trends.js';
import { listGroups, sleepExemptIds } from './config.js';
import { goalFor, moodFor } from './advanced.js';
import { activityRhythm, recoverBattery } from './realism.js';
import { effectivePersonality, systemEnabled } from './v3.js';
import {
  assignSleepWindows, createPresenceManager, evaluateSleep,
  formatPresence, formatSleep, localHour, makeSleepOverride,
  normalizeWindow
} from './presence.js';
import {
  describeSchedule, formatSchedule, validateSchedule
} from './schedule.js';

const clients = new Map(); // botId -> client
const activityMarks = new Map(); // botId -> { kind, until }
const transitionHooks = new Set();
let moodProvider = () => null;
let timer = null;
let ticking = false;

export const settings = () => ({
  presenceEnabled: state.presenceEnabled !== false,
  sleepEnabled: state.sleepEnabled !== false,
  tz: config.sleepTz,
  sleepExemptIds: sleepExemptIds(state),
  // Owner forced everybody off duty: night-watch guard stands down
  // even if every per-bot schedule is off (state.scheduleForceOff,
  // coordinator wires the command/panel toggle).
  ownerForce: state.scheduleForceOff === true
});

const manager = createPresenceManager({
  onTransition: async (t) => {
    log.info(`[${t.rec.label}] ${t.to === 'asleep' ? 'fell asleep' : 'woke up'} (${t.reason ?? 'schedule'})`);
    // Social battery recovers over sleep when a battery record
    // exists (chat/realism own the shape; this is only a hook).
    const battery = state.batteries?.[t.rec.id] ?? state.battery?.[t.rec.id];
    if (battery && typeof battery === 'object') {
      try {
        recoverBattery(battery, {
          now: Date.now(), sleeping: t.to === 'asleep',
          resting: t.to === 'awake'
        });
      } catch { /* battery shape is not ours to break on */ }
    }
    for (const hook of transitionHooks) {
      try { await hook(t); } catch (e) { log.warn('presence hook', e.message); }
    }
  }
});

export function onSleepTransition(fn) {
  transitionHooks.add(fn);
  return () => transitionHooks.delete(fn);
}
export const setMoodProvider = (fn) => { moodProvider = fn ?? (() => null); };

// Persist a seeded sleep window for any enabled bot missing one, so
// windows are stable across restarts and staggered across the pool.
export function ensureSleepWindows(records = store.enabled()) {
  const list = records.filter(Boolean);
  if (!list.some((r) => !normalizeWindow(r.sleepWindow))) return 0;
  const assigned = assignSleepWindows(list);
  let n = 0;
  for (const rec of list) {
    if (normalizeWindow(rec.sleepWindow)) continue;
    const window = assigned.get(String(rec.id));
    if (window) { store.update(rec.id, { sleepWindow: window }); n++; }
  }
  return n;
}

function entries() {
  ensureSleepWindows();
  const now = Date.now();
  const advanced = systemEnabled(state, 'advanced');
  // A group leader's status reflects the group: if a member is
  // marked group/jtc/pack, the leader shows it too.
  const leaderActivity = new Map();
  for (const group of listGroups(state)) {
    if (!group.leaderId) continue;
    for (const memberId of group.memberIds) {
      const mark = activityMarks.get(String(memberId));
      if (mark && mark.until > now
        && ['group', 'jtc', 'pack', 'event'].includes(mark.kind)) {
        leaderActivity.set(String(group.leaderId), mark.kind);
        break;
      }
    }
  }
  return [...clients.entries()]
    .map(([id, client]) => {
      const rec = store.byId(id) ?? client.jarvis;
      if (!rec) return null;
      const mark = activityMarks.get(id);
      const activity = mark && mark.until > now
        ? mark.kind : leaderActivity.get(String(id)) ?? null;
      // Advanced mood (set by chat experiences) wins over the
      // chat mood-tracker provider when it is actually felt.
      let mood = moodProvider(rec);
      let goal = null;
      if (advanced) {
        const felt = moodFor(state, id, { now });
        if (felt.mood !== 'neutral' && felt.intensity >= 0.25) {
          mood = felt.mood;
        }
        goal = goalFor(state, rec, { now, timeZone: config.sleepTz });
        if (goal?.done) goal = null;
      }
      let niches = nichesFor(rec);
      try {
        niches = [...new Set([
          ...niches, ...(effectivePersonality(state, rec).niches ?? [])
        ])];
      } catch { /* trends niches are enough */ }
      // Activity rhythm: soft idle only, never offline/dnd.
      let presenceStatus = 'online';
      if (!activity) {
        try {
          const rhythm = activityRhythm(rec, now, config.sleepTz);
          if (rhythm.onlineChance < 0.34) presenceStatus = 'idle';
        } catch { /* stay online */ }
      }
      return { rec, client, mood, niches, activity, goal, presenceStatus };
    })
    .filter(Boolean);
}

export async function presenceTick({ force = false } = {}) {
  if (ticking && !force) return null;
  ticking = true;
  try {
    const list = entries();
    if (!list.length) return null;
    return force
      ? await manager.shuffle(list, settings())
      : await manager.tick(list, settings());
  } catch (e) {
    log.warn('presence', e.message);
    return null;
  } finally { ticking = false; }
}

export function startAlive() {
  if (timer) return;
  ensureSleepWindows();
  // First statuses land staggered (manager primes each bot), then
  // a 30s heartbeat drives rotation + sleep flips.
  presenceTick().catch(() => {});
  timer = setInterval(() => { presenceTick().catch(() => {}); }, 30_000);
  timer.unref?.();
}

export function stopAlive() {
  clearInterval(timer);
  timer = null;
}

export function registerBot(client, rec) {
  if (!client || !rec) return;
  clients.set(rec.id, client);
  ensureSleepWindows();
  manager.prime(rec);
  // Apply this bot's presence soon, staggered by its seed.
  setTimeout(() => { presenceTick().catch(() => {}); }, 1500).unref?.();
}

export function unregisterBot(rec) {
  if (!rec) return;
  clients.delete(rec.id);
  activityMarks.delete(rec.id);
  manager.forget(rec.id);
}

// What a bot is doing right now (vc/game/pack/banter) — feeds its
// status line until the mark expires.
export function markActivity(botId, kind, ttlMs = 3 * 60_000) {
  if (!botId || !kind) return;
  activityMarks.set(String(botId), { kind, until: Date.now() + ttlMs });
}
export const markActivityFor = (recs, kind, ttlMs) => {
  for (const rec of recs ?? []) if (rec?.id) markActivity(rec.id, kind, ttlMs);
};

// Sleep states for an arbitrary record list (chat pool, commands).
// Guard is computed over exactly this list, so callers pass the
// live pool when they mean "who can act right now".
export function sleepStates(records, now = Date.now()) {
  const list = (records ?? []).filter(Boolean);
  ensureSleepWindows(list.length ? list : store.enabled());
  const states = evaluateSleep(list, { now, ...settings(), enabled: settings().sleepEnabled });
  // Groups with sleepExempt on never sleep (config system).
  const exempt = sleepExemptIds(state);
  if (exempt.size) {
    for (const [id, entry] of states) {
      if (exempt.has(String(id)) && entry.asleep) {
        states.set(id, { ...entry, asleep: false, reason: 'group-exempt' });
      }
    }
  }
  return states;
}

export const isAsleep = (botId, records = null, now = Date.now()) => {
  const pool = records ?? [...clients.keys()]
    .map((id) => store.byId(id)).filter(Boolean);
  if (!pool.length) return false;
  return Boolean(sleepStates(pool, now).get(String(botId))?.asleep);
};

export const awakeRecords = (records, now = Date.now()) => {
  const states = sleepStates(records, now);
  return (records ?? []).filter((r) => r && !states.get(String(r.id))?.asleep);
};

// Manual override until the bot's next scheduled window change.
export function setSleepOverride(rec, mode, now = Date.now()) {
  ensureSleepWindows();
  const window = normalizeWindow(rec.sleepWindow);
  const override = makeSleepOverride(mode, window, now, config.sleepTz);
  store.update(rec.id, { sleepOverride: override });
  presenceTick({ force: false }).catch(() => {});
  return override;
}

export const wakeBot = (rec, now = Date.now()) =>
  rec ? setSleepOverride(rec, 'wake', now) : null;
export const sleepBotNow = (rec, now = Date.now()) =>
  rec ? setSleepOverride(rec, 'sleep', now) : null;
export const wakeBots = (recs, now = Date.now()) =>
  (recs ?? []).filter(Boolean).map((rec) => wakeBot(rec, now));

export function setPresenceEnabled(on) {
  state.presenceEnabled = Boolean(on);
  saveState();
  presenceTick({ force: true }).catch(() => {});
  return state.presenceEnabled;
}

export function setSleepEnabled(on) {
  state.sleepEnabled = Boolean(on);
  saveState();
  presenceTick({ force: true }).catch(() => {});
  return state.sleepEnabled;
}

// Per-bot schedule (schedule.js): validate + persist on the bot
// record as rec.schedule (null = always on duty). Returns
// { ok, schedule, cleared } or { ok: false, error } — coordinator
// commands/panel/dashboard call this, then presenceTick applies it
// (off-duty bots read as asleep everywhere awakeRecords is used).
export function setBotSchedule(rec, raw, { tz = null } = {}) {
  if (!rec?.id) return { ok: false, error: 'unknown bot' };
  const result = validateSchedule(raw, { tz });
  if (!result.ok) return result;
  store.update(rec.id, { schedule: result.schedule });
  presenceTick({ force: false }).catch(() => {});
  return result;
}

export function setScheduleForceOff(on) {
  state.scheduleForceOff = Boolean(on);
  saveState();
  presenceTick({ force: true }).catch(() => {});
  return state.scheduleForceOff;
}

export function scheduleSummary(now = Date.now()) {
  return store.all().map((rec) =>
    `${rec.displayName ?? rec.label} — ${describeSchedule(rec, now, { tz: config.sleepTz })}`
    + (rec.schedule ? ` [${formatSchedule(rec.schedule)}]` : ''));
}

export function pinPresence(rec, text) {
  store.update(rec.id, { presencePin: text ?? null });
  presenceTick({ force: true }).catch(() => {});
  return rec.presencePin;
}

export const shufflePresence = () => presenceTick({ force: true });
export const currentPresence = (botId) => manager.current(botId);
export const localHourNow = () => localHour(Date.now(), config.sleepTz);

// Summaries for !presence / !sleep / !doctor.
export function presenceSummary() {
  const all = store.all();
  const states = sleepStates(all.filter((r) => clients.has(r.id)));
  return formatPresence(
    all.map((rec) => ({ rec, online: clients.has(rec.id) })),
    manager.snapshot(), states);
}

export function sleepSummary() {
  const all = store.all();
  const liveRecs = all.filter((r) => clients.has(r.id));
  const states = sleepStates(liveRecs.length ? liveRecs : all);
  return formatSleep(
    all.map((rec) => ({ rec, online: clients.has(rec.id) })),
    states, { tz: config.sleepTz, enabled: settings().sleepEnabled });
}

export function aliveStats() {
  const liveRecs = [...clients.keys()]
    .map((id) => store.byId(id)).filter(Boolean);
  const states = sleepStates(liveRecs);
  const asleep = [...states.values()].filter((s) => s.asleep);
  const guards = [...states.values()].filter((s) => s.guard);
  const offSchedule = [...states.values()]
    .filter((s) => s.reason === 'off-schedule');
  return {
    presenceEnabled: settings().presenceEnabled,
    sleepEnabled: settings().sleepEnabled,
    scheduleForceOff: settings().ownerForce,
    tz: config.sleepTz,
    live: liveRecs.length,
    asleep: asleep.length,
    awake: liveRecs.length - asleep.length,
    asleepNames: asleep.map((s) => s.bot.label),
    guardNames: guards.map((s) => s.bot.label),
    offScheduleNames: offSchedule.map((s) => s.bot.label),
    // Guards drafted despite being off duty (every bot off duty).
    guardScheduleOverrideNames: guards
      .filter((s) => s.scheduleOverride).map((s) => s.bot.label),
    pinned: store.all().filter((r) => r.presencePin).length,
    membersLimited: liveRecs.filter((r) => r.membersLimited).length
  };
}
