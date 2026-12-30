import { loadJson, saveJson } from './store.js';
import { normalizeSpeed } from './speed.js';
import { ensureConfigState, normalizeAutomation } from './config.js';
import { normalizeChannelAccess } from './channels.js';
import { ensureV3State } from './v3.js';
import { ensureRecoveryState } from './recovery.js';
import { ensureAlertsState } from './alerts.js';
import { ensureBackupState } from './backup.js';
import { ensureMemoryLong } from './memory-long.js';
import { normalizeRepeatMode } from './repeat.js';
import { ensureMigrationState } from './migration.js';

export const state = loadJson('state.json', { channels: {}, guilds: {} });
state.channels ??= {};
state.guilds ??= {};
// Interaction (wake/mention/reply-to) defaults ON, including channels
// saved before the field existed. !quiet flips the global default off
// so brand-new channels stay quiet too; !interact overrides per channel.
state.interactDefault ??= true;
// Overhaul (v2): people memory + bot society, persisted in state.json.
// Bounded in social.js; anyone can wipe theirs with "jarvis forget me".
state.people ??= {};
state.botSocial ??= {};
// Owner-added live trends (!trend add), woven into banter/replies.
state.trends = Array.isArray(state.trends) ? state.trends.slice(0, 50) : [];
// Global chat speed (!speed global ...); channels may override.
state.chatSpeed = normalizeSpeed(state.chatSpeed);
// Alive presence (v2.3.0): rotating statuses + sleep schedule,
// both default ON (Jiah asked for them); !presence off / !sleep off
// are the obvious switches. Per-bot pin/window/override live on the
// bot record in tokens.json.
state.presenceEnabled ??= true;
state.sleepEnabled ??= true;
// Config system (v2.7.0) + v3 systems: groups, presets,
// automation, advanced/activity/progression/lore/converse slices.
ensureV3State(state);
// v3.2.0 cluster B: crash-recovery sessions, health alerts, and
// backup bookkeeping. Additive slices, ensured idempotently on
// every load (no stateVersion bump — coordinator may fold these
// into the next versioned migration).
ensureRecoveryState(state);
ensureAlertsState(state);
ensureBackupState(state);
// v3.2.0: long-term people memory + schedule guard override
// (state.scheduleForceOff = owner forced everybody off duty, the
// night-watch guard stands down; !schedule guard off|on).
ensureMemoryLong(state);
// v3.15.0: server-migration jobs (persisted progress so a
// restart can resume/cancel; recoverMigrations in index boot
// flips running -> paused, never auto-resumes).
ensureMigrationState(state);
state.scheduleForceOff = state.scheduleForceOff === true;
// Global repeat default (!repeat global mode ...); channels may
// override with their own repeatMode/repeatRate.
state.repeatGlobal = {
  mode: normalizeRepeatMode(state.repeatGlobal?.mode),
  rate: Number.isFinite(state.repeatGlobal?.rate)
    ? Math.min(1, Math.max(0, state.repeatGlobal.rate)) : 0.08
};

let timer = null;
export function saveState() {
  clearTimeout(timer);
  timer = setTimeout(() => saveJson('state.json', state), 400);
}

// Immediate synchronous save. Recovery idempotency markers
// (beginStep/markSent) and alert/backup bookkeeping must hit
// disk before the send/action they guard — the 400ms debounce
// above would lose them in a crash.
export function flushState() {
  clearTimeout(timer);
  timer = null;
  saveJson('state.json', state);
}

// autoChat is tri-state: true = banter always, false = banter never
// (explicit !autochat off), null = auto — banter when humans have
// been active in the channel recently. Auto is the default, so the
// army actually talks amongst itself without owner setup.
const DEFAULTS = {
  reply: false, react: false, autoChat: null, reactRate: 0.15, // interact: see cfg()
  vibe: 'normal', // chill | normal | chaotic — scales liveliness, never the budget
  speed: null, // chat-speed override (!speed ...); null = use global
  repeatEnabled: true, // legacy mirror of repeatMode !== 'off'
  repeatMode: null, // null = inherit global; off|twist|exact|random
  repeatRate: null, // null = inherit global rate
  banterScale: 1, // per-channel banter frequency multiplier (config panel)
  revival: true, // dead-chat revival in this channel
  emojis: ['🐰', '😂', '💀', '🔥', '👀', '🤖', '😭', '🫡']
};

// cfg(channelId, guildId?): pass guildId wherever the caller knows
// it so the channel record is tagged with its guild — that tag is
// what scoped presets / !quiet / counts use to stay inside one
// server. Untagged legacy channels keep working (global scope).
export function cfg(channelId, guildId = null) {
  const isNew = !state.channels[channelId];
  state.channels[channelId] ??= { ...DEFAULTS, emojis: [...DEFAULTS.emojis] };
  const c = state.channels[channelId];
  if (guildId != null) c.guildId = String(guildId);
  c.emojis ??= [...DEFAULTS.emojis];
  // A brand-new channel inherits its guild's interact default
  // (set by a guild-scoped !interact all) before the global one.
  if (c.interact === undefined && isNew && guildId != null) {
    c.interact = state.guilds?.[guildId]?.defaults?.interact;
  }
  c.interact ??= state.interactDefault;
  if (c.autoChat === undefined) c.autoChat = null;
  if (!['chill', 'normal', 'chaotic'].includes(c.vibe)) c.vibe = 'normal';
  c.speed = c.speed === null || c.speed === undefined
    ? null : normalizeSpeed(c.speed, null);
  // Repeat: explicit channel mode wins; legacy repeatEnabled=false
  // reads as off; otherwise inherit the global mode/rate.
  if (c.repeatMode !== null && c.repeatMode !== undefined) {
    c.repeatMode = normalizeRepeatMode(c.repeatMode);
  } else if (c.repeatEnabled === false) {
    c.repeatMode = 'off';
  } else {
    c.repeatMode = null;
  }
  c.repeatEnabled = (c.repeatMode ?? state.repeatGlobal.mode) !== 'off';
  c.repeatRate = Number.isFinite(c.repeatRate)
    ? Math.min(1, Math.max(0, c.repeatRate)) : null;
  c.banterScale = Number.isFinite(c.banterScale)
    ? Math.min(4, Math.max(0.25, c.banterScale)) : 1;
  c.revival ??= true;
  return c;
}

export function guildCfg(guildId) {
  state.guilds[guildId] ??= { autoJoin: null };
  const g = state.guilds[guildId];
  g.autoJoin ??= null;
  // Welcome squad: on by default, system channel until !welcome
  // #channel pins one.
  g.welcome ??= { enabled: true, channelId: null };
  g.welcome.enabled ??= true;
  g.welcome.channelId ??= null;
  // Join-to-create voice lobby (!jtc #channel [min] [max]).
  g.jtc ??= null;
  // Guild channel-defaults (config resolution: channel > group >
  // guild defaults > global). Written by global presets/panel.
  g.defaults = (g.defaults && typeof g.defaults === 'object') ? g.defaults : {};
  // Channel allowlist (v2.8.0): mode 'all' (default, current
  // behavior) or 'allowlist' — bots only operate in listed
  // text/voice channels. Owner commands + DMs always work.
  g.channelAccess = normalizeChannelAccess(g.channelAccess);
  if (!g.activity || typeof g.activity !== 'object') {
    ensureV3State(state);
  }
  return g;
}

// Channels autopilot should watch: any mode on, or interaction on
// (banter-auto channels). Banter itself re-checks eligibility.
export const liveChannels = (guildId = null) =>
  Object.entries(state.channels)
    .filter(([, c]) => guildId == null
      || String(c.guildId ?? '') === String(guildId))
    .filter(([, c]) => c.reply || c.react || c.autoChat === true || c.interact !== false)
    .map(([id]) => id);

// May bots banter here right now? Pure, so the rule is testable:
// interaction must be on, explicit !autochat off always wins, and
// auto (null) needs recent human activity.
export function banterAllowed(c, { humanActive = false } = {}) {
  if (!c || c.interact === false) return false;
  if (c.autoChat === false) return false;
  if (c.autoChat === true) return true;
  return Boolean(humanActive);
}

// One-time migration: old versions persisted autoChat:false as the
// default for every channel they had ever seen, which would block
// banter-auto forever. Convert those to auto (null) exactly once;
// an explicit !autochat off after the migration sticks.
export function migrateState(target) {
  let changed = false;
  if (!(target.banterVersion >= 1)) {
    for (const c of Object.values(target.channels ?? {})) {
      if (c.autoChat === false) c.autoChat = null;
    }
    target.banterVersion = 1;
    changed = true;
  }
  // v2 (chat overhaul): people memory, bot society, per-channel vibe.
  // Old state.json files load cleanly; nothing existing is touched.
  if (!(target.stateVersion >= 2)) {
    target.people ??= {};
    target.botSocial ??= {};
    target.trends ??= [];
    for (const c of Object.values(target.channels ?? {})) {
      if (!['chill', 'normal', 'chaotic'].includes(c.vibe)) c.vibe = 'normal';
    }
    target.stateVersion = 2;
    changed = true;
  }
  // v3 (v2.1.0): chat speed — global default normal, per-channel
  // override null (inherit). Existing channels untouched otherwise.
  if (!(target.stateVersion >= 3)) {
    target.chatSpeed = normalizeSpeed(target.chatSpeed);
    for (const c of Object.values(target.channels ?? {})) {
      c.speed = c.speed === null || c.speed === undefined
        ? null : normalizeSpeed(c.speed, null);
    }
    target.stateVersion = 3;
    changed = true;
  }
  // v4 (v2.3.0/v2.4.0): alive presence toggles, per-channel repeat
  // mode (default on, low rate), per-guild welcome squad config.
  if (!(target.stateVersion >= 4)) {
    target.presenceEnabled ??= true;
    target.sleepEnabled ??= true;
    for (const c of Object.values(target.channels ?? {})) {
      c.repeatEnabled ??= true;
      c.repeatRate = Number.isFinite(c.repeatRate)
        ? Math.min(1, Math.max(0, c.repeatRate)) : 0.08;
    }
    for (const g of Object.values(target.guilds ?? {})) {
      g.welcome ??= { enabled: true, channelId: null };
      g.welcome.enabled ??= true;
      g.welcome.channelId ??= null;
    }
    target.stateVersion = 4;
    changed = true;
  }
  // v5 (v2.7.0): config system — groups, custom presets,
  // automation bundle, per-channel banterScale/revival, guild
  // channel-defaults. Existing settings untouched.
  if (!(target.stateVersion >= 5)) {
    ensureConfigState(target);
    target.automation = normalizeAutomation(target.automation);
    for (const c of Object.values(target.channels ?? {})) {
      c.banterScale = Number.isFinite(c.banterScale)
        ? Math.min(4, Math.max(0.25, c.banterScale)) : 1;
      c.revival ??= true;
    }
    for (const g of Object.values(target.guilds ?? {})) {
      g.defaults = (g.defaults && typeof g.defaults === 'object') ? g.defaults : {};
    }
    target.stateVersion = 5;
    changed = true;
  }
  // v6 (v2.8.0): per-guild channel allowlist (default mode 'all',
  // so existing servers see no behavior change) + group leaders
  // (normalizeGroup in ensureConfigState promotes first member).
  if (!(target.stateVersion >= 6)) {
    ensureConfigState(target);
    for (const g of Object.values(target.guilds ?? {})) {
      g.channelAccess = normalizeChannelAccess(g.channelAccess);
    }
    target.stateVersion = 6;
    changed = true;
  }
  // v7 (v3.0.0): 12-phase systems — kill switches, advanced social
  // state, per-guild activity/events, progression/onboarding, lore,
  // converse debates. Legacy quest/prediction/DM-opt-in data is
  // purged by the module ensurers; existing settings untouched.
  if (!(target.stateVersion >= 7)) {
    ensureV3State(target, { now: Date.now() });
    target.stateVersion = 7;
    changed = true;
  }
  // v3.2.0 cluster B slices (recovery/alerts/backups): ensured
  // unconditionally — additive + idempotent, no version bump so
  // parallel clusters don't fight over stateVersion. Existing
  // settings untouched; malformed slices are repaired in place.
  const before = JSON.stringify([target.recovery, target.alerts,
    target.backups, target.memoryLong, target.scheduleForceOff]);
  ensureRecoveryState(target);
  ensureAlertsState(target);
  ensureBackupState(target);
  ensureMemoryLong(target);
  target.scheduleForceOff = target.scheduleForceOff === true;
  if (JSON.stringify([target.recovery, target.alerts, target.backups,
    target.memoryLong, target.scheduleForceOff]) !== before) {
    changed = true;
  }
  return changed;
}
if (migrateState(state)) saveState();

export const autoJoinGuilds = () =>
  Object.entries(state.guilds).filter(([, g]) => g.autoJoin?.channelId).map(([id, g]) => ({ guildId: id, ...g.autoJoin }));

// Counts for !doctor: channels with each mode on, autojoin guilds.
// Guild-scoped when guildId is given (only channels tagged with
// that guild count; untagged legacy channels are global-only).
export function modeCounts(guildId = null) {
  const counts = { reply: 0, react: 0, autoChat: 0, banterAuto: 0, banterOff: 0, autoJoin: 0, interact: 0, interactOff: 0, vibeChill: 0, vibeNormal: 0, vibeChaotic: 0, speedOverrides: 0, repeatOn: 0, repeatOff: 0 };
  for (const c of Object.values(state.channels)) {
    if (guildId != null && String(c.guildId ?? '') !== String(guildId)) {
      continue;
    }
    if (c.reply) counts.reply++;
    if (c.react) counts.react++;
    if (c.autoChat === true) counts.autoChat++;
    else if (c.autoChat === false) counts.banterOff++;
    else counts.banterAuto++;
    if (c.interact === false) counts.interactOff++;
    else counts.interact++;
    if (c.vibe === 'chill') counts.vibeChill++;
    else if (c.vibe === 'chaotic') counts.vibeChaotic++;
    else counts.vibeNormal++;
    if (c.speed !== null && c.speed !== undefined) counts.speedOverrides++;
    if (c.repeatEnabled === false) counts.repeatOff++;
    else counts.repeatOn++;
  }
  counts.autoJoin = guildId == null
    ? autoJoinGuilds().length
    : (state.guilds?.[guildId]?.autoJoin?.channelId ? 1 : 0);
  return counts;
}

// !interact all on|off: global default plus every known channel.
// Guild-scoped with { guildId }: only that guild's tagged channels
// flip, and its guild default seeds future channels there — other
// guilds and the global default are untouched.
export function setInteractAll(on, { guildId = null } = {}) {
  if (guildId != null) {
    const g = guildCfg(guildId);
    g.defaults.interact = Boolean(on);
    for (const c of Object.values(state.channels)) {
      if (String(c.guildId ?? '') === String(guildId)) {
        c.interact = Boolean(on);
      }
    }
    saveState();
    return Boolean(on);
  }
  state.interactDefault = Boolean(on);
  for (const c of Object.values(state.channels)) c.interact = Boolean(on);
  saveState();
  return state.interactDefault;
}

// !quiet: every mode, interaction, and autojoin off everywhere.
// Guild-scoped with { guildId }: silences only that guild (its
// tagged channels + its autojoin + its interact default), leaving
// other guilds running. Returns what was on.
export function clearAllModes({ guildId = null } = {}) {
  const was = modeCounts(guildId);
  if (guildId == null) state.interactDefault = false;
  else guildCfg(guildId).defaults.interact = false;
  for (const c of Object.values(state.channels)) {
    if (guildId != null && String(c.guildId ?? '') !== String(guildId)) {
      continue;
    }
    // autoChat back to auto (null): interaction off is what silences
    // banter, so !interact all on fully undoes a !quiet.
    c.reply = false; c.react = false; c.autoChat = null; c.interact = false;
  }
  if (guildId == null) {
    for (const g of Object.values(state.guilds)) g.autoJoin = null;
  } else if (state.guilds[guildId]) {
    state.guilds[guildId].autoJoin = null;
  }
  saveState();
  return was;
}

// Welcome-squad config summary for !doctor (guild-scoped when
// guildId is given).
export function welcomeCounts(guildId = null) {
  let on = 0, off = 0, pinned = 0;
  const guilds = guildId == null
    ? Object.values(state.guilds)
    : [state.guilds?.[guildId]].filter(Boolean);
  for (const g of guilds) {
    if (g.welcome?.enabled === false) off++;
    else on++;
    if (g.welcome?.channelId) pinned++;
  }
  return { on, off, pinned, guilds: guilds.length };
}
