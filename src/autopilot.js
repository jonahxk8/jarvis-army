import { autoJoinGuilds, cfg, liveChannels } from './state.js';
import { store } from './store.js';
import { live } from './army.js';
import { connections, join, leave } from './voice.js';
import { runConvo } from './chat.js';
import { log } from './core.js';

const timers = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIN_MS = Number(process.env.AUTOCHAT_MIN_MS || 45000);
const MAX_MS = Number(process.env.AUTOCHAT_MAX_MS || 120000);

let mother = null;
let followActive = () => false;
let reconcile = null;

export function start(client, isFollowing) {
  mother = client;
  followActive = isFollowing;
  clearInterval(reconcile);
  reconcile = setInterval(() => tick().catch((e) => log.warn('autojoin', e.message)), 15000);
  refresh();
}

export function stop() {
  clearInterval(reconcile);
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

async function tick() {
  if (followActive()) return;
  for (const g of autoJoinGuilds()) {
    const guild = mother.guilds.cache.get(g.guildId);
    const ch = guild?.channels.cache.get(g.channelId);
    if (!ch) continue;

    const here = [...connections.keys()].filter((id) => {
      const c = live.get(id);
      return c?.guilds.cache.get(g.guildId)?.members.me?.voice.channelId === g.channelId;
    });
    const min = g.min ?? 3;
    const max = g.max ?? 8;

    if (here.length < min) {
      const picks = [...live.entries()]
        .filter(([id]) => !connections.has(id))
        .sort(() => Math.random() - 0.5)
        .slice(0, min - here.length);
      for (const [id, c] of picks) { await join(c, g.channelId).catch(() => {}); await sleep(1100); }
    } else if (here.length > max) {
      for (const id of here.sort(() => Math.random() - 0.5).slice(0, here.length - max)) {
        const c = live.get(id);
        if (c) leave(c);
        await sleep(600);
      }
    }
  }
}

export function refresh() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  for (const id of liveChannels()) schedule(id);
}

function schedule(channelId) {
  clearTimeout(timers.get(channelId));
  timers.set(channelId, setTimeout(async () => {
    await banter(channelId).catch((e) => log.warn('autochat', e.message));
    schedule(channelId);
  }, MIN_MS + Math.random() * (MAX_MS - MIN_MS)));
}

async function banter(channelId) {
  if (!cfg(channelId).autoChat) return;
  const channel = mother.channels.cache.get(channelId);
  if (!channel) return;
  const pool = [...live.keys()].filter((id) => store.byId(id)?.enabled);
  if (pool.length < 2) return;
  const picks = pool.sort(() => Math.random() - 0.5).slice(0, 2).map((id) => store.byId(id));
  await runConvo(channel, picks[0], picks[1], 2 + Math.floor(Math.random() * 3), { clients: live });
}