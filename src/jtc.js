// Join-to-create (JTC) voice — pure decision logic, no discord.js.
// Owner designates a lobby voice channel; when a human joins it, a
// temp channel is created, the human is moved there, and a GROUP of
// awake bots joins them staggered like real people. Temp channel is
// deleted when no humans remain. commands.js owns the runtime
// (mother client only, so events never double-fire across the army).
//
// A guild may designate a squad for JTC (groupName): its leader
// joins first (shortest stagger delay), then the rest of the
// group in member order. If the leader can't come (asleep for a
// non-owner, already in voice, offline) the first available
// member is acting leader and still lands first.

export const JTC_MAX_TEMPS_PER_GUILD = 5;

// Live temp channels: channelId -> {channelId, guildId, ownerId,
// botIds}. Shared registry (commands.js runtime owns writes) so
// autopilot/dashboard can tell a temp VC from a random channel
// without a circular import.
export const jtcTemps = new Map();

// Temps WE did not create — Bleed voicemaster and friends
// ("1umk's channel"). Adopted when a bot lands in one with a
// human present: our JTC cleanup never deletes them, empty /
// allowlist-miss rules never evict a bot from them while a human
// is there, and moves inside them are followed. Keyed by
// channelId (snowflakes are global); entries carry guildId so
// every rule stays scoped per guild.
// channelId -> {channelId, guildId, ownerId, adoptedAt, lastHumanAt}
export const externalTemps = new Map();

export function adoptExternalTemp({ channelId, guildId, ownerId = null,
  now = Date.now() } = {}) {
  if (!channelId || !guildId) return null;
  const existing = externalTemps.get(channelId);
  if (existing) {
    existing.lastHumanAt = now;
    if (ownerId && !existing.ownerId) existing.ownerId = ownerId;
    return existing;
  }
  const entry = {
    channelId, guildId, ownerId, adoptedAt: now, lastHumanAt: now
  };
  externalTemps.set(channelId, entry);
  return entry;
}

// Name/shape heuristic for another system's temp VC. Adoption
// does not require this (human-present is enough); it only
// labels/logs and lets doctor explain what a channel probably is.
export function looksLikeExternalTemp({ name = null, createdTimestamp = null,
  now = Date.now() } = {}) {
  if (name && /['’]s\s+(channel|vc|room|voice)$/i.test(String(name).trim())) {
    return true;
  }
  return Boolean(createdTimestamp
    && now - createdTimestamp < 15 * 60_000
    && name && /['’]s\b/.test(String(name)));
}
// --- External J2C lobbies (Bleed voicemaster "join to create") ---
//
// The lobby is the opposite of a temp: it is SUPPOSED to sit
// empty of humans. A human (or bot) landing in it is moved by
// the external system into a fresh temp seconds later, so a bot
// in a lobby with no human yet is mid-move, not abandoned.
// Empty/allowlist sweeps must wait out the move instead of
// bouncing the bot in the same minute it joined (cash/zo in the
// Bleed lobby, gone before Bleed moved them). The wait is
// bounded: if the external system never moves the bot (Bleed
// ignores bots in some configs), normal empty rules resume
// after it and the bot leaves instead of camping forever.
export const JTC_LOBBY_WAIT_MS = 5 * 60_000;

// Lobbies WE did not designate, seen by name or by a bot landing
// in one. Keyed by channelId like externalTemps; adoptedAt is
// the fallback wait clock for a slot with no tracked joinedAt.
// channelId -> {channelId, guildId, name, adoptedAt, lastSeenAt}
export const externalLobbies = new Map();

export function adoptExternalLobby({ channelId, guildId, name = null,
  now = Date.now() } = {}) {
  if (!channelId || !guildId) return null;
  const existing = externalLobbies.get(channelId);
  if (existing) {
    existing.lastSeenAt = now;
    if (name) existing.name = name;
    return existing;
  }
  const entry = {
    channelId, guildId, name, adoptedAt: now, lastSeenAt: now
  };
  externalLobbies.set(channelId, entry);
  return entry;
}

// Name heuristic for another system's J2C lobby. Decorations
// (➕, ・, 【】, emoji) are stripped before matching so
// "➕ Join to Create" and "join-to-create" both hit. A bare
// "lobby" counts: a false positive only buys the bounded wait
// above, never a permanent stay.
export function looksLikeJtcLobby({ name = null } = {}) {
  if (!name) return false;
  const clean = String(name).toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!clean) return false;
  return /\b(join to create|join 2 create|join for create|j2c|jtc|voicemaster)\b/.test(clean)
    || /\b(join|create) (a )?(vc|voice|channel|room|temp)\b/.test(clean)
    || /\b(temp|voice|vc) (create|creator|lobby)\b/.test(clean)
    || /\bcreate\b.*\b(join|vc|voice|channel|room)\b/.test(clean)
    || clean === 'lobby' || /\blobby\b/.test(clean);
}

// Is this slot still inside its lobby wait? The clock is the
// bot's arrival in THIS channel (joinedAt, restarted on every
// move); lobbyAdoptedAt is only a fallback when joinedAt is
// unknown, so the wait stays bounded either way. A known lobby
// with no clock at all waits — tracking stamps joinedAt on the
// stay, and the next sweep re-evaluates against it.
export function lobbyWaitState({
  isLobby = false, joinedAt = null, lobbyAdoptedAt = null,
  now = Date.now(), waitMs = JTC_LOBBY_WAIT_MS
} = {}) {
  if (!isLobby) return { isLobby: false, waiting: false, waitUntil: null };
  const since = joinedAt ?? lobbyAdoptedAt ?? null;
  if (since === null) {
    return { isLobby: true, waiting: true, waitUntil: now + waitMs };
  }
  const waitUntil = since + waitMs;
  return { isLobby: true, waiting: now < waitUntil, waitUntil };
}

// Pure per-slot sweep decision (autopilot vc-social tick calls
// this for every bot x guild slot). Blacklist / unapproved
// server evict instantly, lobby or not. A mere allowlist miss
// never evicts with a human present (adopt the external temp),
// inside join grace, in an adopted temp, or inside the lobby
// wait. Empty-channel leave needs emptyLeaveMs of continuous
// emptiness AND the lobby wait over: the empty clock may run
// during the wait (so a stranded bot leaves on the normal
// empty schedule, not wait+empty stacked), but the leave
// itself is suppressed until the wait ends.
// -> {action:'stay'|'leave', reason, emptySince} where
// emptySince is the caller's next timer value (null = cleared).
export function vcSweepDecision({
  approved = true, blacklisted = false, allowed = true,
  humans = 0, adopted = false, isLobby = false, isAutoJoin = false,
  joinedAt = null, lobbyAdoptedAt = null, emptySince = null,
  now = Date.now(), graceMs = 2 * 60_000,
  lobbyWaitMs = JTC_LOBBY_WAIT_MS, emptyLeaveMs = 10 * 60_000
} = {}) {
  if (!approved) {
    return { action: 'leave', reason: 'unapproved-server', emptySince: null };
  }
  if (blacklisted) {
    return { action: 'leave', reason: 'blacklisted', emptySince: null };
  }
  const lobby = lobbyWaitState({
    isLobby, joinedAt, lobbyAdoptedAt, now, waitMs: lobbyWaitMs
  });
  const inGrace = joinedAt !== null && now - joinedAt < graceMs;
  if (!allowed && humans === 0 && !adopted && !inGrace
    && !lobby.waiting) {
    return { action: 'leave', reason: 'channel-not-allowed', emptySince: null };
  }
  if (humans > 0 || isAutoJoin) {
    return {
      action: 'stay',
      reason: humans > 0
        ? (allowed ? 'human-present' : 'external-temp-adopted')
        : 'autojoin-home',
      emptySince: null
    };
  }
  // Empty from here. Grace (non-lobby) does not start the clock.
  if (inGrace && !lobby.isLobby) {
    return { action: 'stay', reason: 'join-grace', emptySince: null };
  }
  const since = emptySince ?? now;
  if (lobby.waiting) {
    return { action: 'stay', reason: 'j2c-lobby-wait', emptySince: since };
  }
  if (now - since > emptyLeaveMs) {
    return { action: 'leave', reason: 'empty-vc', emptySince: null };
  }
  return {
    action: 'stay',
    reason: lobby.isLobby ? 'j2c-lobby-wait-over' : 'empty-wait',
    emptySince: since
  };
}

export const JTC_DEFAULT_MIN = 3;
export const JTC_DEFAULT_MAX = 5;

// Group names are config.js group keys (lowercase, [a-z0-9-]).
const cleanGroupName = (raw) => {
  const name = String(raw ?? '').toLowerCase().trim()
    .replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-')
    .replace(/^-|-$/g, '').slice(0, 32);
  return name && !/^(none|off)$/.test(name) ? name : null;
};

export function normalizeJtc(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const channelId = raw.channelId ? String(raw.channelId) : null;
  if (!channelId) return null;
  let min = Math.round(Number(raw.min)) || JTC_DEFAULT_MIN;
  let max = Math.round(Number(raw.max)) || JTC_DEFAULT_MAX;
  min = Math.min(10, Math.max(1, min));
  max = Math.min(15, Math.max(min, max));
  const cfg = { channelId, min, max };
  // Only present when a squad is designated, so legacy configs
  // keep their exact { channelId, min, max } shape.
  const groupName = cleanGroupName(raw.groupName);
  if (groupName) cfg.groupName = groupName;
  return cfg;
}

// `!jtc` show · `!jtc off` · `!jtc #channel [min] [max]` ·
// `!jtc group <name>` / `!jtc group none` (designate/clear squad)
// (channel may be a mention, raw id, or resolved by caller name).
export function parseJtcArgs(arg) {
  const parts = String(arg ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { action: 'show' };
  if (/^(off|disable|none|reset)$/i.test(parts[0])) return { action: 'off' };
  if (/^group$/i.test(parts[0])) {
    if (parts.length < 2) return { action: 'usage' };
    // Multi-word names join like createGroup cleans them.
    return { action: 'group', groupName: cleanGroupName(parts.slice(1).join('-')) };
  }
  const mention = parts[0].match(/^<#(\d+)>$/)?.[1];
  const channelId = mention ?? (/^\d{5,}$/.test(parts[0]) ? parts[0] : null);
  if (!channelId) return { action: 'usage' };
  const nums = parts.slice(1).map(Number).filter((n) => Number.isFinite(n));
  const cfg = normalizeJtc({
    channelId,
    min: nums[0] ?? JTC_DEFAULT_MIN,
    max: nums[1] ?? nums[0] ?? JTC_DEFAULT_MAX
  });
  return { action: 'set', ...cfg };
}

export function tempChannelName(userName) {
  const clean = String(userName ?? 'someone')
    .replace(/[@#\n\r]/g, '').trim().slice(0, 60) || 'someone';
  return `${clean}'s vc`;
}

const candId = (c) => {
  const id = c?.id ?? c?.rec?.id;
  return id != null && String(id).trim() ? String(id) : null;
};
const flaggedLeader = (c) => Boolean(c)
  && (c.isLeader === true || c.actingLeader === true || c.leaderRank === 0);

// Who would lead this candidate pool: the designated leader when
// available (not in voice, awake — or asleep for the owner, who
// may wake them), else the first available bot in memberOrder,
// else the first available candidate. Leader is identified by
// leaderId, else a flagged candidate (isLeader/actingLeader/
// leaderRank 0), else memberOrder[0]. Returns the candidate or
// null when nobody can come.
export function actingLeaderFrom(candidates, leaderId = null,
  memberOrder = [], { isOwner = false } = {}) {
  const pool = (candidates ?? []).filter((c) => c && !c.inVoice);
  const available = (c) => c && (!c.asleep || isOwner);
  const order = (memberOrder ?? []).map(String);
  const byId = new Map(pool.map((c) => [candId(c), c]));
  const wantedId = leaderId != null && String(leaderId).trim()
    ? String(leaderId)
    : candId(pool.find(flaggedLeader)) ?? order[0] ?? null;
  if (wantedId && available(byId.get(wantedId))) return byId.get(wantedId);
  for (const id of order) {
    if (available(byId.get(id))) return byId.get(id);
  }
  // No member order to fall back on: a flagged acting leader,
  // then simply the first available candidate.
  return pool.find((c) => flaggedLeader(c) && available(c))
    ?? pool.find(available) ?? null;
}

// Pick the group: awake + free bots first; sleeping bots only for
// the owner (and only if awake ones can't fill the minimum);
// bots already in another VC are never yanked. Count is random
// in [min,max], clamped to who's available.
//
// Leader ordering (only when leader info is supplied — a flagged
// candidate, opts.leaderId, or opts.memberOrder): the leader is
// always included when available (awake, or asleep for the
// owner, displacing a follower if the group is full) and is
// FIRST in the returned order; followers follow in memberOrder
// when given (non-members after, pick order preserved), else in
// pick order. With memberOrder, group members also fill slots
// before non-members. When the leader can't come, the acting
// leader (first picked in memberOrder) is first instead. With
// no leader info the behavior is exactly the original shuffle.
export function selectGroup(candidates, {
  min = JTC_DEFAULT_MIN, max = JTC_DEFAULT_MAX,
  rng = Math.random, isOwner = false,
  leaderId = null, memberOrder = []
} = {}) {
  const pool = (candidates ?? []).filter((c) => c && !c.inVoice);
  const awake = pool.filter((c) => !c.asleep);
  const asleep = pool.filter((c) => c.asleep);
  const want = Math.min(
    Math.max(1, min + Math.floor(rng() * (Math.max(min, max) - min + 1))),
    Math.max(awake.length, isOwner ? pool.length : awake.length)
  );
  const order = (memberOrder ?? [])
    .filter((id) => id != null && String(id).trim()).map(String);
  const hasLeaderInfo = leaderId != null || order.length > 0
    || pool.some(flaggedLeader);
  if (!hasLeaderInfo) {
    const shuffled = [...awake].sort(() => rng() - 0.5);
    const picked = shuffled.slice(0, want);
    if (isOwner && picked.length < want) {
      picked.push(...[...asleep].sort(() => rng() - 0.5)
        .slice(0, want - picked.length));
    }
    return picked;
  }

  // The designated leader proper; when they can't come, the
  // acting leader is forced only if we know who that is (first
  // available in memberOrder, or a flagged acting leader).
  // Otherwise nobody is forced and the first pick leads.
  const designatedId = leaderId != null && String(leaderId).trim()
    ? String(leaderId)
    : candId(pool.find(flaggedLeader)) ?? order[0] ?? null;
  const designated = designatedId
    ? pool.find((c) => candId(c) === designatedId) : null;
  let leader = designated && (!designated.asleep || isOwner)
    ? designated : null;
  if (!leader && order.length) {
    leader = actingLeaderFrom(pool, leaderId, order, { isOwner });
  }
  if (!leader) {
    leader = pool.find((c) => c !== designated && flaggedLeader(c)
      && (!c.asleep || isOwner)) ?? null;
  }
  const memberRank = (c) => {
    const i = order.indexOf(candId(c));
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  // Fill order: leader first (forced), then awake members,
  // awake non-members, then (owner only) asleep members,
  // asleep non-members — shuffled within each tier so which
  // followers come still varies.
  const tiers = [
    awake.filter((c) => memberRank(c) !== Number.MAX_SAFE_INTEGER),
    awake.filter((c) => memberRank(c) === Number.MAX_SAFE_INTEGER),
    ...(isOwner ? [
      asleep.filter((c) => memberRank(c) !== Number.MAX_SAFE_INTEGER),
      asleep.filter((c) => memberRank(c) === Number.MAX_SAFE_INTEGER)
    ] : [])
  ];
  const picked = [];
  if (leader && want > 0) picked.push(leader);
  for (const tier of tiers) {
    if (picked.length >= want) break;
    const shuffled = [...tier].sort(() => rng() - 0.5);
    for (const c of shuffled) {
      if (picked.length >= want) break;
      if (!picked.includes(c)) picked.push(c);
    }
  }
  // Order: (acting) leader first, followers by member order
  // (stable for non-members). Without memberOrder, followers
  // keep pick order; a flagged acting leader still leads.
  const lead = picked.includes(leader) ? leader
    : picked.find(flaggedLeader) ?? null;
  const followers = picked.filter((c) => c !== lead);
  if (order.length) {
    followers.sort((a, b) => memberRank(a) - memberRank(b));
  }
  return lead ? [lead, ...followers] : followers;
}

// Decide what a voice-state change means for JTC.
// temps: Map/array of {channelId, guildId, ownerId}
// Returns {action:'create'|'cleanup'|'move-existing'|'none', ...}
export function jtcDecision({
  config, temps = [], guildId, userId, isBot = false,
  oldChannelId = null, newChannelId = null, humansInOld = null,
  now = Date.now(), graceMs = 2 * 60_000
} = {}) {
  const list = temps instanceof Map ? [...temps.values()] : [...temps];
  // Cleanup first: someone left a temp channel and no humans remain.
  // Only temps WE created are ever in this registry, so external
  // (Bleed voicemaster) temps are never cleaned up by us. A temp
  // younger than the join grace is never cleaned either: the owner
  // may still be mid-move into it and member caches lag.
  const oldTemp = oldChannelId
    ? list.find((t) => t.channelId === oldChannelId) : null;
  if (oldTemp && oldChannelId !== newChannelId && humansInOld === 0) {
    if (oldTemp.createdAt && now - oldTemp.createdAt < graceMs) {
      return { action: 'none', reason: 'temp-grace', temp: oldTemp };
    }
    return { action: 'cleanup', temp: oldTemp };
  }
  if (isBot || !config?.channelId || newChannelId !== config.channelId) {
    return { action: 'none' };
  }
  if (oldChannelId === newChannelId) return { action: 'none' };
  const mine = list.find((t) => t.guildId === guildId && t.ownerId === userId);
  if (mine) return { action: 'move-existing', temp: mine };
  const guildTemps = list.filter((t) => t.guildId === guildId);
  if (guildTemps.length >= JTC_MAX_TEMPS_PER_GUILD) {
    return { action: 'full', reason: 'guild cap' };
  }
  return { action: 'create', min: config.min, max: config.max };
}

// Staggered join delays (ms) so the group trickles in like
// people. Delays are CUMULATIVE offsets from the start: index 0
// (the leader) is shortest, and every follower lands at least
// JTC_STAGGER_GAP_MS after the bot before them, so join order
// always matches selectGroup order. Callers should schedule
// each join at start+delay (or sleep only the difference
// between successive delays), not sleep each delay in full.
export const JTC_STAGGER_GAP_MS = 200;
export function staggerDelays(count, rng = Math.random) {
  const delays = [];
  for (let i = 0; i < count; i++) {
    delays.push(i === 0
      ? 300 + Math.floor(rng() * 300)
      : delays[i - 1] + JTC_STAGGER_GAP_MS + Math.floor(rng() * 250));
  }
  return delays;
}
