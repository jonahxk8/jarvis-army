import { loadJson, saveJson } from './store.js';
import { normalizeSpeed } from './speed.js';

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

let timer = null;
export function saveState() {
  clearTimeout(timer);
  timer = setTimeout(() => saveJson('state.json', state), 400);
}

// autoChat is tri-state: true = banter always, false = banter never
// (explicit !autochat off), null = auto — banter when humans have
// been active in the channel recently. Auto is the default, so the
// army actually talks amongst itself without owner setup.
const DEFAULTS = {
  reply: false, react: false, autoChat: null, reactRate: 0.15, // interact: see cfg()
  vibe: 'normal', // chill | normal | chaotic — scales liveliness, never the budget
  speed: null, // chat-speed override (!speed ...); null = use global
  emojis: ['🐰', '😂', '💀', '🔥', '👀', '🤖', '😭', '🫡']
};

export function cfg(channelId) {
  state.channels[channelId] ??= { ...DEFAULTS, emojis: [...DEFAULTS.emojis] };
  const c = state.channels[channelId];
  c.emojis ??= [...DEFAULTS.emojis];
  c.interact ??= state.interactDefault;
  if (c.autoChat === undefined) c.autoChat = null;
  if (!['chill', 'normal', 'chaotic'].includes(c.vibe)) c.vibe = 'normal';
  c.speed = c.speed === null || c.speed === undefined
    ? null : normalizeSpeed(c.speed, null);
  return c;
}

export function guildCfg(guildId) {
  state.guilds[guildId] ??= { autoJoin: null };
  return state.guilds[guildId];
}

// Channels autopilot should watch: any mode on, or interaction on
// (banter-auto channels). Banter itself re-checks eligibility.
export const liveChannels = () =>
  Object.entries(state.channels)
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
  return changed;
}
if (migrateState(state)) saveState();

export const autoJoinGuilds = () =>
  Object.entries(state.guilds).filter(([, g]) => g.autoJoin?.channelId).map(([id, g]) => ({ guildId: id, ...g.autoJoin }));

// Counts for !doctor: channels with each mode on, autojoin guilds.
export function modeCounts() {
  const counts = { reply: 0, react: 0, autoChat: 0, banterAuto: 0, banterOff: 0, autoJoin: 0, interact: 0, interactOff: 0, vibeChill: 0, vibeNormal: 0, vibeChaotic: 0, speedOverrides: 0 };
  for (const c of Object.values(state.channels)) {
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
  }
  counts.autoJoin = autoJoinGuilds().length;
  return counts;
}

// !interact all on|off: global default plus every known channel.
export function setInteractAll(on) {
  state.interactDefault = Boolean(on);
  for (const c of Object.values(state.channels)) c.interact = Boolean(on);
  saveState();
  return state.interactDefault;
}

// !quiet: every mode, interaction, and autojoin off everywhere.
// Returns what was on.
export function clearAllModes() {
  const was = modeCounts();
  state.interactDefault = false;
  for (const c of Object.values(state.channels)) {
    // autoChat back to auto (null): interaction off is what silences
    // banter, so !interact all on fully undoes a !quiet.
    c.reply = false; c.react = false; c.autoChat = null; c.interact = false;
  }
  for (const g of Object.values(state.guilds)) g.autoJoin = null;
  saveState();
  return was;
}
