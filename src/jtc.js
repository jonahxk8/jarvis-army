// Join-to-create (JTC) voice — pure decision logic, no discord.js.
// Owner designates a lobby voice channel; when a human joins it, a
// temp channel is created, the human is moved there, and a GROUP of
// awake bots joins them staggered like real people. Temp channel is
// deleted when no humans remain. commands.js owns the runtime
// (mother client only, so events never double-fire across the army).

export const JTC_MAX_TEMPS_PER_GUILD = 5;
export const JTC_DEFAULT_MIN = 3;
export const JTC_DEFAULT_MAX = 5;

export function normalizeJtc(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const channelId = raw.channelId ? String(raw.channelId) : null;
  if (!channelId) return null;
  let min = Math.round(Number(raw.min)) || JTC_DEFAULT_MIN;
  let max = Math.round(Number(raw.max)) || JTC_DEFAULT_MAX;
  min = Math.min(10, Math.max(1, min));
  max = Math.min(15, Math.max(min, max));
  return { channelId, min, max };
}

// `!jtc` show · `!jtc off` · `!jtc #channel [min] [max]`
// (channel may be a mention, raw id, or resolved by caller name).
export function parseJtcArgs(arg) {
  const parts = String(arg ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { action: 'show' };
  if (/^(off|disable|none|reset)$/i.test(parts[0])) return { action: 'off' };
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

// Pick the group: awake + free bots first; sleeping bots only for
// the owner (and only if awake ones can't fill the minimum);
// bots already in another VC are never yanked. Count is random
// in [min,max], clamped to who's available.
export function selectGroup(candidates, { min = JTC_DEFAULT_MIN, max = JTC_DEFAULT_MAX, rng = Math.random, isOwner = false } = {}) {
  const pool = (candidates ?? []).filter((c) => c && !c.inVoice);
  const awake = pool.filter((c) => !c.asleep);
  const asleep = pool.filter((c) => c.asleep);
  const want = Math.min(
    Math.max(1, min + Math.floor(rng() * (Math.max(min, max) - min + 1))),
    Math.max(awake.length, isOwner ? pool.length : awake.length)
  );
  const shuffled = [...awake].sort(() => rng() - 0.5);
  const picked = shuffled.slice(0, want);
  if (isOwner && picked.length < want) {
    picked.push(...[...asleep].sort(() => rng() - 0.5)
      .slice(0, want - picked.length));
  }
  return picked;
}

// Decide what a voice-state change means for JTC.
// temps: Map/array of {channelId, guildId, ownerId}
// Returns {action:'create'|'cleanup'|'move-existing'|'none', ...}
export function jtcDecision({
  config, temps = [], guildId, userId, isBot = false,
  oldChannelId = null, newChannelId = null, humansInOld = null
} = {}) {
  const list = temps instanceof Map ? [...temps.values()] : [...temps];
  // Cleanup first: someone left a temp channel and no humans remain.
  const oldTemp = oldChannelId
    ? list.find((t) => t.channelId === oldChannelId) : null;
  if (oldTemp && oldChannelId !== newChannelId && humansInOld === 0) {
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

// Staggered join delays (ms) so the group trickles in like people.
export function staggerDelays(count, rng = Math.random) {
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? 300 + Math.floor(rng() * 700)
      : 800 + Math.floor(rng() * 1600));
}
