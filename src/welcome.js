// Welcome squad — pure logic: line bank, batching, cooldowns,
// config. Runtime (member-join events, sending) lives in chat.js.
// When a human joins, one lead greeter names them + asks a hook
// question, 1-2 other awake bots react or add a short line. Joins
// are batched so a raid gets one group welcome, not fifty pings.

import { WELCOME_LINES as GREETING_WELCOME_LINES } from './greetings.js';

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

export const WELCOME_BATCH_MS = 8_000; // collect joins this long
export const WELCOME_COOLDOWN_MS = 60_000; // per guild, after a welcome
export const WELCOME_RAID_COOLDOWN_MS = 5 * 60_000; // big batch = longer quiet
export const WELCOME_RAID_SIZE = 8;
export const REJOIN_WELCOME_BACK_MS = 7 * 24 * 60 * 60_000;
export const REJOIN_MIN_GAP_MS = 60 * 60_000; // leave/rejoin spam guard

// {name} = mention, {server} = guild name. Dry, short, names the
// joiner and asks one thing. No welcome-committee energy.
const LOCAL_WELCOME_LINES = Object.freeze([
  'yo {name} welcome to {server}. ranked or casual',
  '{name} made it. what are u here for',
  '{name} welcome. vc person or just chat',
  'new person: {name}. say something so chat can judge u',
  'yo {name}, welcome to {server}. who sent u',
  '{name} just joined. first impression better be good',
  'welcome {name}. dont lurk, whats ur main game',
  '{name} welcome. anime, games, or just here to talk',
  '{name} welcome in. thoughts on chat so far',
  'yo {name} ur stuck here now. what u been playing',
  'welcome {name}. give us a hot take, anything',
  '{name} joined {server}. chat, act normal for once',
  'yo {name} welcome. how would u rate urself out of ten',
  '{name} welcome. what brings u here',
  'welcome {name}. the bots already decided they like u',
  '{name} pull up. u getting in vc or nah',
  '{name} welcome. what song u got on repeat rn',
  'yo {name}. introduce urself before chat makes stuff up'
]);

// 200+ unique welcome lines: curated local bank + greetings pool
// (incl. Jamaican patois variants), deduped.
export const WELCOME_LINES = Object.freeze(
  [...new Set([...LOCAL_WELCOME_LINES, ...GREETING_WELCOME_LINES])]);

export const WELCOME_BACK_LINES = Object.freeze([
  'yo {name} is back. where were u',
  '{name} returned to {server}. nobody noticed. jk',
  'welcome back {name}. what did u miss, nothing much',
  '{name} respawned. took u long enough',
  'look who crawled back. {name}, missed us huh'
]);

export const WELCOME_GROUP_LINES = Object.freeze([
  'a whole group just joined {server}: {names}. welcome, introduce urselves',
  'new people: {names}. welcome in, dont all lurk',
  '{names} just landed in {server}. ranked or casual',
  'ok {names}, welcome. one of u say something'
]);

export const WELCOME_SIDE_LINES = Object.freeze([
  'welcome', 'yo new person', 'chat say hi',
  'another one', 'welcome in', 'yo',
  'hi', 'be nice chat',
  'welcome, ignore half of us', 'who is this'
]);

export const WELCOME_REACTIONS = Object.freeze(['👋', '🔥', '🫡', '💀', '😭', '👀']);

const clean = (text) => String(text ?? '')
  .replace(/\|{3,}/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
const fill = (line, { name, server, names }) => clean(line
  .replaceAll('{name}', name ?? 'new person')
  .replaceAll('{server}', clean(server) || 'the server')
  .replaceAll('{names}', names ?? name ?? 'new people'));

// One welcome message for a batch of joiners. 1 = personal,
// 2-3 = named group, 4+ = named few + "+n more".
export function welcomeMessage(joiners = [], {
  server = 'the server', rng = Math.random, welcomeBack = false,
  trend = null
} = {}) {
  const list = joiners.filter(Boolean);
  if (!list.length) return null;
  const mention = (j) => j.mention ?? `@${j.name ?? 'new person'}`;
  if (list.length === 1) {
    const bank = welcomeBack ? WELCOME_BACK_LINES : WELCOME_LINES;
    let text = fill(pick(rng, bank), { name: mention(list[0]), server });
    if (trend && rng() < 0.25) text = clean(`${text} also thoughts on ${clean(trend)}`);
    return { text, kind: welcomeBack ? 'welcome-back' : 'welcome', named: 1 };
  }
  const named = list.slice(0, 5).map(mention);
  const extra = list.length - named.length;
  const names = named.join(' ')
    + (extra > 0 ? ` +${extra} more` : '');
  return {
    text: fill(pick(rng, WELCOME_GROUP_LINES), { names, server }),
    kind: 'group', named: named.length
  };
}

export const welcomeSideLine = (rng = Math.random) =>
  pick(rng, WELCOME_SIDE_LINES);
export const welcomeReaction = (rng = Math.random) =>
  pick(rng, WELCOME_REACTIONS);

// Batching/cooldown state machine, injected clock. Joins collect
// for WELCOME_BATCH_MS; a welcome then cools the guild down —
// joins during cooldown queue into the next batch instead of
// spamming, and a raid-sized batch earns a longer cooldown.
export function createWelcomeBatcher({
  batchMs = WELCOME_BATCH_MS,
  cooldownMs = WELCOME_COOLDOWN_MS,
  raidCooldownMs = WELCOME_RAID_COOLDOWN_MS,
  raidSize = WELCOME_RAID_SIZE
} = {}) {
  const guilds = new Map(); // guildId -> {pending:[], flushAt, cooldownUntil}
  const ensure = (guildId) => {
    if (!guilds.has(guildId)) {
      guilds.set(guildId, { pending: [], flushAt: null, cooldownUntil: 0 });
    }
    return guilds.get(guildId);
  };
  return {
    // Returns { queued, flushInMs } — caller schedules a flush.
    add(guildId, joiner, now = Date.now()) {
      const g = ensure(guildId);
      if (!g.pending.some((j) => j.id === joiner.id)) g.pending.push(joiner);
      if (g.flushAt === null) {
        g.flushAt = Math.max(now + batchMs, g.cooldownUntil);
      }
      return { queued: g.pending.length, flushInMs: Math.max(0, g.flushAt - now) };
    },
    due(guildId, now = Date.now()) {
      const g = guilds.get(guildId);
      return Boolean(g?.pending.length && g.flushAt !== null && now >= g.flushAt);
    },
    // Take the batch if due; starts the cooldown. Null if not due.
    take(guildId, now = Date.now()) {
      const g = guilds.get(guildId);
      if (!g?.pending.length || g.flushAt === null || now < g.flushAt) return null;
      const batch = g.pending;
      g.pending = [];
      g.flushAt = null;
      g.cooldownUntil = now
        + (batch.length >= raidSize ? raidCooldownMs : cooldownMs);
      return batch;
    },
    pendingCount: (guildId) => guilds.get(guildId)?.pending.length ?? 0,
    cooldownUntil: (guildId) => guilds.get(guildId)?.cooldownUntil ?? 0,
    clear: (guildId) => guilds.delete(guildId)
  };
}

// Rejoin handling: someone welcomed before who rejoins within a
// week gets the welcome-back variant — but leave/rejoin spam
// (under an hour since the last welcome) gets silence.
export function rejoinDecision({ lastWelcomedAt = 0, now = Date.now() } = {}) {
  if (!lastWelcomedAt) return { welcome: true, welcomeBack: false };
  const gap = now - lastWelcomedAt;
  if (gap < REJOIN_MIN_GAP_MS) return { welcome: false, welcomeBack: false, reason: 'rejoin-spam' };
  if (gap <= REJOIN_WELCOME_BACK_MS) return { welcome: true, welcomeBack: true };
  return { welcome: true, welcomeBack: false };
}

// Elect greeters from awake pool entries: one lead, up to two
// side bots. Deterministic-ish shuffle with injected rng; the
// least-recently-greeted lead is preferred when known.
export function electGreeters(pool = [], { rng = Math.random, lastLeadId = null } = {}) {
  const list = [...pool].filter(Boolean);
  if (!list.length) return { lead: null, side: [] };
  const shuffled = list
    .map((entry) => ({ entry, roll: rng() }))
    .sort((a, b) => a.roll - b.roll)
    .map(({ entry }) => entry);
  let lead = shuffled[0];
  if (lead.id === lastLeadId && shuffled.length > 1) lead = shuffled[1];
  const side = shuffled.filter((e) => e.id !== lead.id).slice(0, 2);
  return { lead, side };
}

// !welcome argument parsing. rest = tokens after the command.
export function parseWelcomeArgs(rest = []) {
  const tokens = rest.filter((t) => String(t ?? '') !== '');
  if (!tokens.length) return { ok: true, action: 'show' };
  const first = String(tokens[0]).toLowerCase();
  if (first === 'on' || first === 'off') return { ok: true, action: first };
  if (first === 'test') return { ok: true, action: 'test' };
  if (first === 'reset' || first === 'default') return { ok: true, action: 'reset' };
  const channel = String(tokens[0]).match(/^<#(\d+)>$/)?.[1]
    ?? (/^\d{5,}$/.test(String(tokens[0])) ? String(tokens[0]) : null);
  if (channel && tokens.length === 1) {
    return { ok: true, action: 'channel', channelId: channel };
  }
  return { ok: false };
}

export const normalizeWelcomeConfig = (raw) => ({
  enabled: raw?.enabled !== false,
  channelId: raw?.channelId ? String(raw.channelId) : null
});
