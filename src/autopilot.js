import { autoJoinGuilds, banterAllowed, cfg, liveChannels, state } from './state.js';
import { store } from './store.js';
import { live } from './army.js';
import { connections, join, leave } from './voice.js';
import { contextStore, humanActive, isBusy, lastHumanTopic, revivalTick, runConvo } from './chat.js';
import { vibeScale } from './human.js';
import { config, log } from './core.js';
import { parseEnvInt } from './util.js';
import { awakeRecords } from './alive.js';
import {
  automationAllows, listGroups, normalizeAutomation
} from './config.js';

const nextBanterAt = new Map(); // channelId -> timestamp
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Banter cadence: a short exchange every ~1-3 minutes in eligible
// channels. Lively enough to feel alive, sparse enough to not spam.
const MIN_MS = parseEnvInt(process.env.AUTOCHAT_MIN_MS, 60_000, { min: 5000, max: 3_600_000 });
const MAX_MS = Math.max(MIN_MS,
  parseEnvInt(process.env.AUTOCHAT_MAX_MS, 180_000, { min: 5000, max: 3_600_000 }));
const jitter = () => MIN_MS + Math.random() * (MAX_MS - MIN_MS);

let mother = null;
let followActive = () => false;
let reconcile = null;

export function start(client, isFollowing) {
  mother = client;
  followActive = isFollowing;
  clearInterval(reconcile);
  let beats = 0;
  reconcile = setInterval(() => {
    beats++;
    if (beats % 3 === 0) tick().catch((e) => log.warn('autojoin', e.message));
    if (beats % 6 === 0) revivalTick(mother).catch((e) => log.warn('revival', e.message));
    if (beats % 6 === 0) groupAutomationTick().catch((e) => log.warn('groups', e.message));
    banterTick().catch((e) => log.warn('banter', e.message));
  }, 5000);
  refresh();
}

export function stop() {
  clearInterval(reconcile);
  nextBanterAt.clear();
}

async function tick() {
  if (followActive()) return;
  for (const g of autoJoinGuilds()) {
    const guild = mother.guilds.cache.get(g.guildId);
    const ch = guild?.channels.cache.get(g.channelId);
    if (!ch) continue;

    // live is keyed by pool id, connections by Discord user id — keep
    // the two straight, and only count/pick bots that are actually
    // members of this guild (others can never join its channel).
    // Sleeping bots don't wander into voice; awake ones fill in.
    const awake = new Set(awakeRecords(
      [...live.keys()].map((id) => store.byId(id)).filter(Boolean))
      .map((r) => r.id));
    const members = [...live.entries()]
      .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
      .filter(({ id, client, rec }) =>
        rec?.enabled && awake.has(id) && client.guilds.cache.has(g.guildId));
    const here = members.filter(({ client }) =>
      connections.get(client.user.id)?.joinConfig.channelId === g.channelId);
    const min = g.min ?? 3;
    const max = g.max ?? 8;

    if (here.length < min) {
      const picks = members
        .filter(({ client }) => !connections.has(client.user.id))
        .sort(() => Math.random() - 0.5)
        .slice(0, min - here.length);
      for (const { client } of picks) {
        await join(client, g.channelId).catch(() => {});
        await sleep(1100);
      }
    } else if (here.length > max) {
      const excess = [...here].sort(() => Math.random() - 0.5).slice(0, here.length - max);
      for (const { client } of excess) {
        leave(client);
        await sleep(600);
      }
    }
  }
}

// Mode changes call refresh(): re-check banter soon instead of
// waiting out a long timer. Eligibility is re-decided every tick.
export function refresh() {
  const soon = Date.now() + 15_000 + Math.random() * 30_000;
  for (const id of liveChannels()) {
    if ((nextBanterAt.get(id) ?? Infinity) > soon) nextBanterAt.set(id, soon);
  }
}

export const banterStats = () => ({ channels: nextBanterAt.size, minMs: MIN_MS, maxMs: MAX_MS });

// Bots talk amongst themselves on their own: in channels where
// interaction is on and either autochat is explicitly on or humans
// were active in the last 30 minutes (the default), 2-3 bots have a
// short slang exchange every ~1-3 minutes. !autochat off, !interact
// off, and !quiet all stop it; see state.banterAllowed.
async function banterTick() {
  if (!mother) return;
  const now = Date.now();
  const automation = normalizeAutomation(state.automation);
  if (!automationAllows(state, { now, timeZone: config.sleepTz })) return;
  for (const channelId of liveChannels()) {
    const due = nextBanterAt.get(channelId);
    if (due === undefined) {
      // First sight of a channel: talk soon, not in 3 minutes.
      nextBanterAt.set(channelId, now + 20_000 + Math.random() * 40_000);
      continue;
    }
    if (now < due) continue;

    const c = cfg(channelId);
    if (!banterAllowed(c, { humanActive: humanActive(channelId, now) })) {
      nextBanterAt.set(channelId, now + 30_000); // re-check when humans show up
      continue;
    }
    const channel = mother.channels.cache.get(channelId);
    if (!channel?.guildId || !channel.isTextBased?.() || isBusy(channelId)) {
      nextBanterAt.set(channelId, now + 30_000);
      continue;
    }
    const awake = new Set(awakeRecords(
      [...live.keys()].map((id) => store.byId(id)).filter(Boolean))
      .map((r) => r.id));
    const pool = [...live.entries()]
      .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
      .filter(({ id, client, rec }) =>
        rec?.enabled && awake.has(id) && client.guilds.cache.has(channel.guildId));
    if (pool.length < 2) {
      nextBanterAt.set(channelId, now + 30_000);
      continue;
    }
    nextBanterAt.set(channelId, now + jitter()
      / (vibeScale(c.vibe).banter * (c.banterScale ?? 1) * automation.banterScale));
    const cast = pool.sort(() => Math.random() - 0.5)
      .slice(0, Math.min(pool.length, 2 + (Math.random() < 0.4 ? 1 : 0)))
      .map(({ rec }) => rec);
    const turns = 2 + Math.floor(Math.random() * 4); // 2-5 lines
    await runConvo(channel, cast[0], cast[1], turns, {
      clients: live, cast, topic: contextStore.currentTopic(channelId) ?? lastHumanTopic(channelId)
    });
  }
  // Forget channels that no longer exist in state.
  const known = new Set(liveChannels());
  for (const id of nextBanterAt.keys()) if (!known.has(id)) nextBanterAt.delete(id);
}

// Group automation (config system): squads can banter in their
// home channel on their own, and pull into a VC when enough
// humans are there. Gated by active hours like other proactive
// stuff; sleeping members sit out (unless sleep-exempt).
const nextGroupBanterAt = new Map(); // group name -> timestamp

async function groupAutomationTick() {
  if (!mother) return;
  const now = Date.now();
  if (!automationAllows(state, { now, timeZone: config.sleepTz })) return;
  const awake = new Set(awakeRecords(
    [...live.keys()].map((id) => store.byId(id)).filter(Boolean))
    .map((r) => r.id));
  for (const group of listGroups(state)) {
    const members = group.memberIds
      .map((id) => store.byId(id))
      .filter((r) => r?.enabled && live.has(r.id) && awake.has(r.id));

    if (group.automation.autoBanter && group.settings.homeChannelId
      && members.length >= 2) {
      const due = nextGroupBanterAt.get(group.name) ?? 0;
      const channel = mother.channels.cache.get(group.settings.homeChannelId);
      if (now >= due && channel?.guildId && channel.isTextBased?.()
        && !isBusy(channel.id)
        && banterAllowed(cfg(channel.id), { humanActive: humanActive(channel.id, now) })) {
        const cast = members
          .filter((r) => live.get(r.id).guilds.cache.has(channel.guildId))
          .sort(() => Math.random() - 0.5).slice(0, 3);
        if (cast.length >= 2) {
          const scale = normalizeAutomation(state.automation).banterScale;
          nextGroupBanterAt.set(group.name, now + jitter() / Math.max(0.25, scale));
          await runConvo(channel, cast[0], cast[1],
            2 + Math.floor(Math.random() * 4), {
              clients: live, cast,
              topic: group.settings.niche
                ?? contextStore.currentTopic(channel.id)
                ?? lastHumanTopic(channel.id),
              vibe: group.settings.vibe ?? undefined,
              speedScale: group.settings.speed === 'instant'
                ? 4 : (group.settings.speed ?? 1)
            });
        }
      }
    }

    if (group.automation.autoJoinVc && group.settings.vcChannelId
      && members.length) {
      const channel = mother.channels.cache.get(group.settings.vcChannelId);
      if (!channel?.guildId || !channel.members) continue;
      const humans = [...channel.members.values()]
        .filter((m) => !m.user.bot).length;
      const minHumans = group.settings.minHumans ?? 1;
      if (humans >= minHumans) {
        for (const rec of members) {
          const client = live.get(rec.id);
          if (!client.guilds.cache.has(channel.guildId)) continue;
          if (connections.has(client.user.id)) continue;
          await join(client, channel.id).catch(() => {});
          await sleep(900);
        }
      } else if (humans === 0) {
        // Nobody there: group bots leave instead of haunting an
        // empty VC (only ones sitting in that exact channel).
        for (const rec of members) {
          const client = live.get(rec.id);
          if (connections.get(client.user.id)?.joinConfig.channelId
            === channel.id) leave(client);
        }
      }
    }
  }
}
