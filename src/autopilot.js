import { autoJoinGuilds, cfg, liveChannels } from './state.js';
import { store } from './store.js';
import { kill, live } from './army.js';
import { connections, join, leave } from './voice.js';
import { runConvo } from './chat.js';
import { log } from './core.js';

const timers = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const autochatMin = Number(process.env.AUTOCHAT_MIN_MS || 45_000);
export const autochatMax = Number(process.env.AUTOCHAT_MAX_MS || 120_000);

let mother = null;
let followActive = () => false;
let reconcile = null;

export function start(client, isFollowing) {
  mother = client;
  followActive = isFollowing;
  clearInterval(reconcile);
  reconcile = setInterval(() => tickAutoJoin().catch((e) => log.warn('autojoin', e.message)), 15_000);
  refreshAutochat();
}

export function stop() {
  clearInterval(reconcile);
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

/* --- autonomous voice presence --- */
async function tickAutoJoin() {
  if (followActive()) return;
  for (const g of autoJoinGuilds()) {
    const guild = mother.guilds.cache.get(g.guildId);
    if (!guild) continue;
    const ch = guild.channels.cache.get(g.channelId);
    if (!ch) continue;

    const here = [...connections.entries()].filter(([id]) => {
      const c = live.get(id);
      return c && c.guilds.cache.get(g.guildId)?.members.me?.voice.channelId === g.channelId;
    });
    const min = g.min ?? 3, max = g.max ?? 8;

    if (here.length < min) {
      const candidates = [...live.entries()].filter(([id, c]) =>
        !connections.has(id) && c.guilds.cache.get(g.guildId)?.members.me?.voice.channelId !== g.channelId
      ).sort(() => Math.random() - 0.5).slice(0, min - here.length);
      for (const [id, c] of candidates) {
        await join(c, g.channelId).catch(() => {});
        await sleep(1100);
      }
    } else if (here.length > max) {
      for (const [id] of here.sort(() => Math.random() - 0.5).slice(0, here.length - max)) {
        const c = live.get(id);
        if (c) leave(c);
        await sleep(600);
      }
    }
  }
}

/* --- autonomous chat between bots --- */
export function refreshAutochat() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  for (const id of liveChannels()) schedule(id);
}

function schedule(channelId) {
  clearTimeout(timers.get(channelId));
  timers.set(channelId, setTimeout(async () => {
    try { await banter(channelId); } catch (e) { log.warn('autochat', e.message); }
    schedule(channelId);
  }, autochatMin + Math.random() * (autochatMax - autochatMin)));
}

async function banter(channelId) {
  const c = cfg(channelId);
  if (!c.autoChat) return;
  const channel = mother.channels.cache.get(channelId);
  if (!channel) return;
  const pool = [...live.entries()].filter(([id]) => store.byId(id)?.enabled);
  if (pool.length < 2) return;
  const picks = pool.sort(() => Math.random() - 0.5).slice(0, 2).map(([id]) => store.byId(id));
  await runConvo(channel, picks[0], picks[1], 2 + Math.floor(Math.random() * 3), { clients: live });
}

export { kill };