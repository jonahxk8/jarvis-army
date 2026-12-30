// Channel allowlist — pure logic, no I/O, no discord.js.
//
// Per-guild access shape (stored on the guild config by callers):
//   { mode: 'all' | 'allowlist', text: [channelIds],
//     voice: [channelIds], blacklist: [channelIds] }
// Blacklist beats everything: a blacklisted channel (text or
// voice) is never talked in, reacted in, or joined — regardless
// of mode/allowlist/interact/continuity/name-call. Owner
// commands still work there (enforced by callers exempting
// command kinds). Default: all channels minus blacklist.
// mode 'all' (default) = bots may act in every channel, lists are
// ignored. mode 'allowlist' = bots may only act in listed channels,
// separately for text and voice. DMs (null channelId) are never
// restricted. Runtime enforcement lives in commands/chat/autopilot;
// this module only answers "is this channel allowed?" and mutates
// the access object for config commands/panel.
//
// Groups may carry a further restriction
// (group.settings.channels = { text: [], voice: [] }) which
// intersects with the guild allowlist — see groupChannelAllowed.

export const CHANNEL_MODES = ['all', 'allowlist'];

// One id -> canonical string id, or null for garbage. Accepts raw
// ids, numbers, and <#id> mentions.
export function normalizeChannelId(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) raw = String(raw);
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const mention = trimmed.match(/^<#(\d+)>$/)?.[1];
  const id = mention ?? trimmed;
  return id ? id : null;
}

// A list of ids -> deduped string ids, order preserved, garbage
// dropped. A lone id (string/number) becomes a one-item list.
export function normalizeChannelList(raw) {
  const items = Array.isArray(raw) ? raw
    : raw == null ? [] : [raw];
  const out = [];
  for (const item of items) {
    const id = normalizeChannelId(item);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// { text, voice } lists from any tolerant shape. Legacy aliases:
// textChannels/voiceChannels, and a shared channels/allowlist/
// allowed list applying to both kinds when a kind is unspecified.
export function normalizeChannelLists(raw) {
  if (Array.isArray(raw)) {
    const both = normalizeChannelList(raw);
    return { text: [...both], voice: [...both] };
  }
  if (!raw || typeof raw !== 'object') return { text: [], voice: [] };
  const shared = raw.channels ?? raw.allowlist ?? raw.allowed;
  return {
    text: normalizeChannelList(raw.text ?? raw.textChannels ?? shared),
    voice: normalizeChannelList(raw.voice ?? raw.voiceChannels ?? shared)
  };
}

const MODE_ALIASES = {
  all: 'all', open: 'all', unrestricted: 'all',
  allowlist: 'allowlist', allow: 'allowlist', whitelist: 'allowlist',
  list: 'allowlist', restricted: 'allowlist'
};

// Canonical mode string, or null when unrecognizable.
export function normalizeChannelMode(raw) {
  return MODE_ALIASES[String(raw ?? '').trim().toLowerCase()] ?? null;
}

// Any legacy/missing/garbage value -> canonical access object.
// A bare array is a legacy allowlist for both kinds. An object
// with lists but no mode implies 'allowlist' (someone listed
// channels on purpose); no lists and no mode means 'all'.
export function normalizeChannelAccess(raw) {
  if (Array.isArray(raw)) {
    return { mode: 'allowlist', ...normalizeChannelLists(raw), blacklist: [] };
  }
  if (!raw || typeof raw !== 'object') {
    return { mode: 'all', text: [], voice: [], blacklist: [] };
  }
  const lists = normalizeChannelLists(raw);
  const mode = normalizeChannelMode(raw.mode)
    ?? ((lists.text.length || lists.voice.length) ? 'allowlist' : 'all');
  return {
    mode, ...lists,
    blacklist: normalizeChannelList(raw.blacklist ?? raw.blacklisted)
  };
}

// 'text' | 'voice' | 'any' ('both'/'vc' accepted; unknown kinds
// fall back to 'text', the common case).
const normalizeKind = (kind) => {
  const k = String(kind ?? 'text').trim().toLowerCase();
  if (k === 'voice' || k === 'vc') return 'voice';
  if (k === 'any' || k === 'both') return 'any';
  return 'text';
};

// May bots act in this channel? kind 'any' = listed for either
// kind. A null/empty channelId is a DM — always allowed.
export function channelAllowed(access, channelId, kind = 'text') {
  const id = normalizeChannelId(channelId);
  if (!id) return true;
  const a = normalizeChannelAccess(access);
  if (a.blacklist.includes(id)) return false;
  if (a.mode === 'all') return true;
  const k = normalizeKind(kind);
  if (k === 'any') return a.text.includes(id) || a.voice.includes(id);
  return a[k].includes(id);
}

// Mutators: canonicalize `access` in place and return it, so the
// stored guild object stays in shape. A non-object access can't
// be mutated — a fresh object is returned instead (use the return
// value). Adding/removing ids never flips an explicit mode: in
// mode 'all' the lists are inert until setChannelMode switches
// over (allowChannel on a modeless object infers 'allowlist').
function mutateAccess(access, fn) {
  const target = (access && typeof access === 'object' && !Array.isArray(access))
    ? access : {};
  const a = normalizeChannelAccess(
    Array.isArray(access) ? access : target);
  fn(a);
  target.mode = a.mode;
  target.text = a.text;
  target.voice = a.voice;
  target.blacklist = a.blacklist;
  for (const legacy of ['channels', 'allowlist', 'allowed',
    'textChannels', 'voiceChannels']) delete target[legacy];
  return target;
}

const kindsFor = (kind) => {
  const k = normalizeKind(kind);
  return k === 'any' ? ['text', 'voice'] : [k];
};

export function allowChannel(access, channelId, kind = 'text') {
  const id = normalizeChannelId(channelId);
  // No explicit mode yet (fresh/legacy object): listing a channel
  // implies allowlist, same inference as normalizeChannelAccess.
  // An explicit mode is never flipped by adding ids.
  const hadMode = Boolean(access && typeof access === 'object'
    && !Array.isArray(access) && normalizeChannelMode(access.mode));
  const target = mutateAccess(access, (a) => {
    if (!id) return;
    for (const k of kindsFor(kind)) {
      if (!a[k].includes(id)) a[k].push(id);
    }
  });
  if (!hadMode && id) target.mode = 'allowlist';
  return target;
}

export function denyChannel(access, channelId, kind = 'text') {
  const id = normalizeChannelId(channelId);
  return mutateAccess(access, (a) => {
    if (!id) return;
    for (const k of kindsFor(kind)) {
      a[k] = a[k].filter((x) => x !== id);
    }
  });
}

// Empty both lists but KEEP the mode: clearing an allowlist means
// "nothing allowed", not "everything allowed" — callers reopen a
// guild explicitly with setChannelMode(access, 'all').
export function blacklistChannel(access, channelId) {
  const id = normalizeChannelId(channelId);
  return mutateAccess(access, (a) => {
    if (id && !a.blacklist.includes(id)) a.blacklist.push(id);
  });
}

export function unblacklistChannel(access, channelId) {
  const id = normalizeChannelId(channelId);
  return mutateAccess(access, (a) => {
    if (id) a.blacklist = a.blacklist.filter((x) => x !== id);
  });
}

export const isBlacklisted = (access, channelId) => {
  const id = normalizeChannelId(channelId);
  return Boolean(id
    && normalizeChannelAccess(access).blacklist.includes(id));
};

export function clearChannelAccess(access) {
  return mutateAccess(access, (a) => { a.text = []; a.voice = []; });
}

// Validated mode switch. Returns the access object on success, or
// null (access untouched) for an unrecognized mode.
export function setChannelMode(access, mode) {
  const m = normalizeChannelMode(mode);
  if (!m) return null;
  return mutateAccess(access, (a) => { a.mode = m; });
}

// Guild allowlist AND group restriction intersect. The group
// restriction (group.settings.channels) only narrows: an empty or
// missing list for a kind means no group restriction for that
// kind; a non-empty list means only those channels. A null group
// (or null channelId/DM) adds no restriction.
export function groupChannelAllowed(access, group, channelId, kind = 'text',
  guildId = null) {
  const id = normalizeChannelId(channelId);
  if (!id) return true;
  // A squad homed in another guild never acts here (untagged
  // groups are army-wide by design and stay allowed).
  if (guildId != null && group?.guildId != null
    && String(group.guildId) !== String(guildId)) return false;
  if (!channelAllowed(access, id, kind)) return false;
  const restriction = normalizeChannelLists(
    group?.settings?.channels ?? group?.channels ?? null);
  const k = normalizeKind(kind);
  if (k === 'any') {
    if (!restriction.text.length && !restriction.voice.length) return true;
    return restriction.text.includes(id) || restriction.voice.includes(id);
  }
  return !restriction[k].length || restriction[k].includes(id);
}

const mentionList = (ids) => {
  if (!ids.length) return 'none';
  const shown = ids.slice(0, 8).map((id) => `<#${id}>`).join(' ');
  return ids.length > 8 ? `${shown} +${ids.length - 8} more` : shown;
};

// One-liner for doctor/commands/panel.
export function describeChannelAccess(access) {
  const a = normalizeChannelAccess(access);
  const black = a.blacklist.length
    ? ` · blacklisted ${mentionList(a.blacklist)}` : '';
  if (a.mode === 'all') {
    return a.blacklist.length
      ? `all channels except blacklisted ${mentionList(a.blacklist)}`
      : 'all channels allowed';
  }
  return `allowlist — text ${mentionList(a.text)} · voice ${mentionList(a.voice)}${black}`;
}

// Warnings when channels other features depend on fall outside
// the allowlist (they would silently stop working). Only
// allowlist mode can conflict. JTC lobby is checked as voice;
// welcome/home channels as text.
export function channelAccessConflicts(access, {
  jtcChannelId = null, welcomeChannelId = null,
  homeChannelIds = [], homeChannelId = null
} = {}) {
  const a = normalizeChannelAccess(access);
  if (a.mode !== 'allowlist' && !a.blacklist.length) return [];
  const warnings = [];
  const check = (rawId, kind, what) => {
    const id = normalizeChannelId(rawId);
    if (id && !channelAllowed(a, id, kind)) {
      warnings.push(
        a.blacklist.includes(id)
          ? `${what} <#${id}> is blacklisted — it will not work until unblacklisted`
          : `${what} <#${id}> is not in the ${kind} allowlist — it will not work until allowed`);
    }
  };
  check(jtcChannelId, 'voice', 'jtc lobby');
  check(welcomeChannelId, 'text', 'welcome channel');
  const homes = normalizeChannelList(
    [...(Array.isArray(homeChannelIds) ? homeChannelIds : [homeChannelIds]),
      homeChannelId]);
  for (const id of homes) check(id, 'text', 'group home channel');
  return warnings;
}
