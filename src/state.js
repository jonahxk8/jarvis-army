import { loadJson, saveJson } from './store.js';

export const state = loadJson('state.json', { channels: {}, guilds: {} });
state.channels ??= {};
state.guilds ??= {};

let timer = null;
export function saveState() {
  clearTimeout(timer);
  timer = setTimeout(() => saveJson('state.json', state), 400);
}

const DEFAULTS = {
  reply: false, react: false, autoChat: false, reactRate: 0.15,
  emojis: ['🐰', '😂', '💀', '🔥', '👀', '🤖', '😭', '🫡']
};

export function cfg(channelId) {
  state.channels[channelId] ??= { ...DEFAULTS, emojis: [...DEFAULTS.emojis] };
  const c = state.channels[channelId];
  c.emojis ??= [...DEFAULTS.emojis];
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