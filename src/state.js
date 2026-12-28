import { loadJson, saveJson } from './store.js';

export const state = loadJson('state.json', { channels: {}, guilds: {} });
state.channels ??= {};
state.guilds ??= {};
// Interaction (wake/mention/reply-to) defaults ON, including channels
// saved before the field existed. !quiet flips the global default off
// so brand-new channels stay quiet too; !interact overrides per channel.
state.interactDefault ??= true;

let timer = null;
export function saveState() {
  clearTimeout(timer);
  timer = setTimeout(() => saveJson('state.json', state), 400);
}

const DEFAULTS = {
  reply: false, react: false, autoChat: false, reactRate: 0.15, // interact: see cfg()
  emojis: ['🐰', '😂', '💀', '🔥', '👀', '🤖', '😭', '🫡']
};

export function cfg(channelId) {
  state.channels[channelId] ??= { ...DEFAULTS, emojis: [...DEFAULTS.emojis] };
  const c = state.channels[channelId];
  c.emojis ??= [...DEFAULTS.emojis];
  c.interact ??= state.interactDefault;
  return c;
}

export function guildCfg(guildId) {
  state.guilds[guildId] ??= { autoJoin: null };
  return state.guilds[guildId];
}

export const liveChannels = () =>
  Object.entries(state.channels).filter(([, c]) => c.reply || c.react || c.autoChat).map(([id]) => id);

export const autoJoinGuilds = () =>
  Object.entries(state.guilds).filter(([, g]) => g.autoJoin?.channelId).map(([id, g]) => ({ guildId: id, ...g.autoJoin }));

// Counts for !doctor: channels with each mode on, autojoin guilds.
export function modeCounts() {
  const counts = { reply: 0, react: 0, autoChat: 0, autoJoin: 0, interact: 0, interactOff: 0 };
  for (const c of Object.values(state.channels)) {
    if (c.reply) counts.reply++;
    if (c.react) counts.react++;
    if (c.autoChat) counts.autoChat++;
    if (c.interact === false) counts.interactOff++;
    else counts.interact++;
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
    c.reply = false; c.react = false; c.autoChat = false; c.interact = false;
  }
  for (const g of Object.values(state.guilds)) g.autoJoin = null;
  saveState();
  return was;
}
