// Config system — pure logic, no I/O, no discord.js.
//
// One place that knows every knob the army has, so the panel
// (panel.js), presets, groups (squads), and automation all read
// and write the same settings the old prefix commands use.
// Everything here operates on the plain state object from
// state.js; callers persist with saveState().
//
// Settings resolution order (documented, tested):
//   channel  >  group (when that group is acting)
//            >  guild defaults  >  global / built-in default
// Channel settings are concrete (panel/presets/commands write
// them); group settings override for group actions (convo, pack,
// summon, group automation); guild defaults seed new channels and
// are what a global preset writes; global toggles (presence,
// sleep, chat speed) sit underneath everything.

import { normalizeSpeed } from './speed.js';

export const VIBES = ['chill', 'normal', 'chaotic'];
const bool = (v) => (v === undefined ? undefined : Boolean(v));
const clampNum = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : undefined;
};

// Every per-channel setting, with its normalizer. autoChat is
// tri-state: true = always, false = never, null = auto.
export const CHANNEL_SETTINGS = {
  interact: { label: 'Interaction', normalize: bool },
  reply: { label: 'Ambient replies', normalize: bool },
  react: { label: 'Reaction mode', normalize: bool },
  autoChat: {
    label: 'Bot banter',
    normalize: (v) => (v === null || v === 'auto' ? null : bool(v))
  },
  vibe: {
    label: 'Vibe',
    normalize: (v) => (VIBES.includes(String(v).toLowerCase())
      ? String(v).toLowerCase() : undefined)
  },
  speed: {
    label: 'Chat speed',
    normalize: (v) => (v === null ? null : normalizeSpeed(v, undefined))
  },
  repeatEnabled: { label: 'Repeat mode', normalize: bool },
  repeatRate: { label: 'Repeat rate', normalize: (v) => clampNum(v, 0, 1) },
  reactRate: { label: 'Reaction rate', normalize: (v) => clampNum(v, 0.02, 1) },
  banterScale: { label: 'Banter frequency', normalize: (v) => clampNum(v, 0.25, 4) },
  revival: { label: 'Dead-chat revival', normalize: bool }
};
export const CHANNEL_KEYS = Object.keys(CHANNEL_SETTINGS);

export const CHANNEL_DEFAULTS = Object.freeze({
  interact: true, reply: false, react: false, autoChat: null,
  vibe: 'normal', speed: null, repeatEnabled: true, repeatRate: 0.08,
  reactRate: 0.15, banterScale: 1, revival: true
});

// Global toggles living directly on state.
export const GLOBAL_SETTINGS = {
  presenceEnabled: { label: 'Statuses', normalize: bool },
  sleepEnabled: { label: 'Sleep schedule', normalize: bool },
  interactDefault: { label: 'Interaction default', normalize: bool },
  chatSpeed: { label: 'Global chat speed', normalize: (v) => normalizeSpeed(v, undefined) }
};

// Automation bundle (state.automation): how the army runs itself.
export const AUTOMATION_DEFAULTS = Object.freeze({
  autoMode: false, // master "run yourselves" switch
  activeHours: null, // null = always, else { start, end } local hours
  revival: true, // dead-chat revival on/off (army-wide)
  banterScale: 1 // army-wide banter frequency multiplier
});

export function normalizeActiveHours(v) {
  if (!v || typeof v !== 'object') return null;
  const start = clampNum(v.start, 0, 23);
  const end = clampNum(v.end, 0, 23);
  if (start === undefined || end === undefined || start === end) return null;
  return { start: Math.round(start), end: Math.round(end) };
}

export function normalizeAutomation(raw = {}) {
  const a = { ...AUTOMATION_DEFAULTS, ...(raw ?? {}) };
  a.autoMode = Boolean(a.autoMode);
  a.revival = a.revival !== false;
  a.banterScale = clampNum(a.banterScale, 0.25, 4) ?? 1;
  a.activeHours = normalizeActiveHours(a.activeHours);
  return a;
}

// Is `hour` (0-23 local) inside the active window? Windows may
// wrap midnight (22 -> 6). No window = always active.
export function inActiveHours(activeHours, hour) {
  const w = normalizeActiveHours(activeHours);
  if (!w) return true;
  const h = ((Math.round(hour) % 24) + 24) % 24;
  return w.start < w.end
    ? h >= w.start && h < w.end
    : h >= w.start || h < w.end;
}

// Local hour in an IANA timezone, no deps (same trick as
// presence.js). Invalid tz falls back to UTC hour.
export function localHourAt(now, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hour: 'numeric', hour12: false
    }).formatToParts(new Date(now));
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    return Number.isFinite(h) ? h % 24 : new Date(now).getUTCHours();
  } catch {
    return new Date(now).getUTCHours();
  }
}

// May automation act right now? Auto mode is not required for the
// individual features (they have their own toggles); active hours
// gate proactive stuff (banter/revival/group automation) only —
// people talking to bots always works.
export function automationAllows(state, { now = Date.now(), timeZone = 'UTC' } = {}) {
  const a = normalizeAutomation(state?.automation);
  return inActiveHours(a.activeHours, localHourAt(now, timeZone));
}

// --- State shape ---------------------------------------------------

export function ensureConfigState(state) {
  state.channels ??= {};
  state.guilds ??= {};
  state.groups = (state.groups && typeof state.groups === 'object'
    && !Array.isArray(state.groups)) ? state.groups : {};
  state.customPresets = (state.customPresets
    && typeof state.customPresets === 'object'
    && !Array.isArray(state.customPresets)) ? state.customPresets : {};
  state.automation = normalizeAutomation(state.automation);
  for (const g of Object.values(state.groups)) normalizeGroup(g);
  return state;
}

const channelOf = (state, channelId) => {
  state.channels[channelId] ??= {};
  return state.channels[channelId];
};
const guildOf = (state, guildId) => {
  state.guilds[guildId] ??= {};
  const g = state.guilds[guildId];
  g.defaults = (g.defaults && typeof g.defaults === 'object') ? g.defaults : {};
  g.welcome ??= { enabled: true, channelId: null };
  return g;
};

// Write one channel setting (normalized). Returns the value set,
// or undefined for an unknown key / unusable value.
export function setChannelSetting(state, channelId, key, value) {
  const def = CHANNEL_SETTINGS[key];
  if (!def) return undefined;
  const v = def.normalize(value);
  if (v === undefined) return undefined;
  channelOf(state, channelId)[key] = v;
  return v;
}

export function setGlobalSetting(state, key, value) {
  const def = GLOBAL_SETTINGS[key];
  if (!def) return undefined;
  const v = def.normalize(value);
  if (v === undefined) return undefined;
  state[key] = v;
  return v;
}

// Resolution: channel > group > guild defaults > global/default.
// Sparse layers: a layer only wins when it actually sets the key.
export function resolveSetting(state, key, {
  channelId = null, guildId = null, group = null
} = {}) {
  const def = CHANNEL_SETTINGS[key];
  if (!def) return undefined;
  const layers = [
    channelId ? state.channels?.[channelId] : null,
    group?.settings ?? null,
    guildId ? state.guilds?.[guildId]?.defaults : null
  ];
  for (const layer of layers) {
    if (layer && layer[key] !== undefined) {
      const v = def.normalize(layer[key]);
      if (v !== undefined) return v;
    }
  }
  if (key === 'speed') return normalizeSpeed(state.chatSpeed);
  if (key === 'interact') return state.interactDefault !== false;
  return CHANNEL_DEFAULTS[key];
}

// --- Presets -------------------------------------------------------
// A preset is a bundle: channel settings + guild bits + global
// toggles + automation. Scope decides how much of it lands:
//   channel — channel settings, this channel only
//   global  — channel settings to every known channel + guild
//             defaults, plus guild/global/automation parts
//   group   — the group-mappable parts (vibe/speed + automation
//             toggles) onto one squad

export const BUILTIN_PRESETS = Object.freeze({
  chill: {
    description: 'light teasing, slow pacing, sparse banter',
    channel: {
      interact: true, reply: false, react: true, autoChat: null,
      vibe: 'chill', speed: 0.5, repeatEnabled: true, repeatRate: 0.03,
      reactRate: 0.08, banterScale: 0.5, revival: true
    },
    automation: { banterScale: 0.5, revival: true }
  },
  normal: {
    description: 'the default army: mean, awake, banter when people are around',
    channel: {
      interact: true, reply: false, react: false, autoChat: null,
      vibe: 'normal', speed: 1, repeatEnabled: true, repeatRate: 0.08,
      reactRate: 0.15, banterScale: 1, revival: true
    },
    guild: { welcomeEnabled: true },
    global: { presenceEnabled: true, sleepEnabled: true },
    automation: { banterScale: 1, revival: true }
  },
  chaotic: {
    description: 'brutal roasts, fast, banter always, repeat turned up',
    channel: {
      interact: true, reply: true, react: true, autoChat: true,
      vibe: 'chaotic', speed: 2, repeatEnabled: true, repeatRate: 0.2,
      reactRate: 0.3, banterScale: 2, revival: true
    },
    automation: { banterScale: 2, revival: true }
  },
  'dead-chat': {
    description: 'revive a quiet server: frequent banter + revival',
    channel: {
      interact: true, reply: true, react: true, autoChat: true,
      vibe: 'normal', speed: 1, repeatEnabled: true, repeatRate: 0.08,
      banterScale: 3, revival: true
    },
    automation: { autoMode: true, banterScale: 2, revival: true }
  },
  'vc-party': {
    description: 'voice night: army awake, statuses on, welcome on (set !jtc / autojoin once)',
    channel: {
      interact: true, autoChat: null, vibe: 'chaotic', speed: 1,
      repeatEnabled: true, repeatRate: 0.1, banterScale: 1.5
    },
    guild: { welcomeEnabled: true },
    global: { presenceEnabled: true, sleepEnabled: false },
    automation: { autoMode: true, banterScale: 1.5, revival: true }
  },
  ghost: {
    description: 'quiet but awake: answers when spoken to, nothing proactive',
    channel: {
      interact: true, reply: false, react: false, autoChat: false,
      vibe: 'chill', repeatEnabled: false, repeatRate: 0,
      banterScale: 0.25, revival: false
    },
    automation: { revival: false, banterScale: 0.25 }
  },
  sleepy: {
    description: 'sleep schedule + statuses, low activity',
    channel: {
      interact: true, autoChat: null, vibe: 'chill', speed: 0.5,
      repeatEnabled: true, repeatRate: 0.03, banterScale: 0.4,
      revival: false
    },
    global: { presenceEnabled: true, sleepEnabled: true },
    automation: { banterScale: 0.4, revival: false }
  },
  raid: {
    description: 'raid lockdown: no repeat/ambient/banter, welcome batching stays strict',
    channel: {
      interact: true, reply: false, react: false, autoChat: false,
      vibe: 'normal', repeatEnabled: false, repeatRate: 0,
      banterScale: 0.25, revival: false
    },
    guild: { welcomeEnabled: true },
    automation: { revival: false, banterScale: 0.25 }
  },
  auto: {
    description: 'auto mode: the sensible automation bundle, army runs itself',
    channel: {
      interact: true, reply: false, react: true, autoChat: null,
      vibe: 'normal', speed: 1, repeatEnabled: true, repeatRate: 0.08,
      reactRate: 0.15, banterScale: 1, revival: true
    },
    guild: { welcomeEnabled: true },
    global: { presenceEnabled: true, sleepEnabled: true },
    automation: { autoMode: true, activeHours: null, revival: true, banterScale: 1 }
  }
});

export const presetNames = (state) => [
  ...Object.keys(BUILTIN_PRESETS),
  ...Object.keys(state?.customPresets ?? {})
];

export function getPreset(state, name) {
  const key = String(name ?? '').toLowerCase().trim();
  if (BUILTIN_PRESETS[key]) return { name: key, custom: false, ...BUILTIN_PRESETS[key] };
  const custom = state?.customPresets?.[key];
  if (custom) return { name: key, custom: true, ...custom };
  return null;
}

function applyChannelBundle(state, channelId, bundle, applied) {
  for (const [key, value] of Object.entries(bundle ?? {})) {
    if (setChannelSetting(state, channelId, key, value) !== undefined) {
      applied.push(key);
    }
  }
}

// Apply a preset. ctx: { channelId, guildId, groupName }.
// Returns { ok, name, scope, applied } or { ok:false, error }.
export function applyPreset(state, name, scope = 'channel', ctx = {}) {
  ensureConfigState(state);
  const preset = getPreset(state, name);
  if (!preset) {
    return { ok: false, error: `unknown preset — try ${presetNames(state).join(', ')}` };
  }
  const applied = [];
  if (scope === 'group') {
    const group = getGroup(state, ctx.groupName);
    if (!group) return { ok: false, error: `unknown group ${ctx.groupName ?? ''}`.trim() };
    for (const key of ['vibe', 'speed']) {
      if (preset.channel?.[key] !== undefined) {
        group.settings[key] = CHANNEL_SETTINGS[key].normalize(preset.channel[key]);
        applied.push(key);
      }
    }
    if (preset.automation?.autoMode !== undefined) {
      group.automation.autoBanter = Boolean(preset.automation.autoMode);
      applied.push('autoBanter');
    }
    return { ok: true, name: preset.name, scope, applied, group: group.name };
  }
  if (scope === 'global') {
    // Every known channel + guild defaults (seeds future channels).
    for (const channelId of Object.keys(state.channels)) {
      applyChannelBundle(state, channelId, preset.channel, []);
    }
    if (ctx.channelId) applyChannelBundle(state, ctx.channelId, preset.channel, []);
    if (ctx.guildId) {
      const g = guildOf(state, ctx.guildId);
      for (const [key, value] of Object.entries(preset.channel ?? {})) {
        const v = CHANNEL_SETTINGS[key]?.normalize(value);
        if (v !== undefined) g.defaults[key] = v;
      }
      if (preset.guild?.welcomeEnabled !== undefined) {
        g.welcome.enabled = Boolean(preset.guild.welcomeEnabled);
        applied.push('welcome');
      }
    }
    for (const [key, value] of Object.entries(preset.global ?? {})) {
      if (setGlobalSetting(state, key, value) !== undefined) applied.push(key);
    }
    if (preset.automation) {
      state.automation = normalizeAutomation({
        ...state.automation, ...preset.automation
      });
      applied.push('automation');
    }
    applied.push(...Object.keys(preset.channel ?? {}));
    return { ok: true, name: preset.name, scope, applied };
  }
  // channel scope (default)
  if (!ctx.channelId) return { ok: false, error: 'channel preset needs a channel' };
  applyChannelBundle(state, ctx.channelId, preset.channel, applied);
  return { ok: true, name: preset.name, scope: 'channel', applied };
}

// Snapshot current settings as a custom preset.
export function snapshotPreset(state, { channelId = null, guildId = null } = {}) {
  const channel = {};
  const src = (channelId && state.channels?.[channelId]) || {};
  for (const key of CHANNEL_KEYS) {
    const v = src[key] !== undefined
      ? CHANNEL_SETTINGS[key].normalize(src[key])
      : resolveSetting(state, key, { channelId, guildId });
    if (v !== undefined) channel[key] = v;
  }
  const guild = {};
  if (guildId && state.guilds?.[guildId]?.welcome) {
    guild.welcomeEnabled = state.guilds[guildId].welcome.enabled !== false;
  }
  return {
    description: 'custom preset',
    channel,
    guild,
    global: {
      presenceEnabled: state.presenceEnabled !== false,
      sleepEnabled: state.sleepEnabled !== false,
      chatSpeed: normalizeSpeed(state.chatSpeed)
    },
    automation: normalizeAutomation(state.automation)
  };
}

const cleanPresetName = (name) => String(name ?? '')
  .toLowerCase().trim().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-')
  .replace(/^-|-$/g, '').slice(0, 32);

export function saveCustomPreset(state, name, ctx = {}) {
  ensureConfigState(state);
  const key = cleanPresetName(name);
  if (!key) return { ok: false, error: 'preset name needs letters/numbers' };
  if (BUILTIN_PRESETS[key]) {
    return { ok: false, error: `${key} is a built-in preset — pick another name` };
  }
  state.customPresets[key] = snapshotPreset(state, ctx);
  return { ok: true, name: key };
}

export function deleteCustomPreset(state, name) {
  ensureConfigState(state);
  const key = cleanPresetName(name);
  if (BUILTIN_PRESETS[key]) return { ok: false, error: 'built-in presets cannot be deleted' };
  if (!state.customPresets[key]) return { ok: false, error: `no custom preset ${key}` };
  delete state.customPresets[key];
  return { ok: true, name: key };
}

// --- Groups (squads) -----------------------------------------------
// Named sets of bots with their own settings + automation.
// Membership is by bot id, so renames never break a group; a bot
// can be in several groups.

export const GROUP_SETTING_KEYS = [
  'vibe', 'speed', 'niche', 'sleepExempt',
  'homeChannelId', 'vcChannelId', 'minHumans'
];
export const GROUP_AUTOMATION_KEYS = [
  'autoBanter', 'autoJoinVc', 'welcomeDuty', 'repeatDuty'
];

export function normalizeGroup(group) {
  group.memberIds = Array.isArray(group.memberIds)
    ? [...new Set(group.memberIds.map(String))] : [];
  group.settings = (group.settings && typeof group.settings === 'object')
    ? group.settings : {};
  group.automation = (group.automation && typeof group.automation === 'object')
    ? group.automation : {};
  for (const key of GROUP_AUTOMATION_KEYS) {
    group.automation[key] = Boolean(group.automation[key]);
  }
  group.guildId ??= null;
  return group;
}

export const groupKey = (name) => cleanPresetName(name);

export function getGroup(state, name) {
  if (!name) return null;
  return state?.groups?.[groupKey(name)] ?? null;
}

export const listGroups = (state) =>
  Object.values(state?.groups ?? {}).map(normalizeGroup);

// Resolve a bot reference (id, label, alias, display name, mention)
// against records. Kept here so config logic is self-contained.
export function resolveBotRef(records, ref) {
  const raw = String(ref ?? '').trim();
  const mention = raw.match(/^<@!?(\d+)>$/)?.[1];
  const wanted = raw.toLowerCase();
  return (records ?? []).find((b) => b.id === raw)
    ?? (mention
      ? (records ?? []).find((b) => String(b.discordId) === mention)
      : null)
    ?? (records ?? []).find((b) => b.label?.toLowerCase() === wanted)
    ?? (records ?? []).find((b) => (b.aliases ?? [])
      .some((a) => String(a).toLowerCase() === wanted))
    ?? (records ?? []).find((b) => b.displayName
      && b.displayName.toLowerCase() === wanted)
    ?? null;
}

export function createGroup(state, name, memberRefs = [], records = [], {
  guildId = null
} = {}) {
  ensureConfigState(state);
  const key = groupKey(name);
  if (!key) return { ok: false, error: 'group name needs letters/numbers' };
  if (state.groups[key]) return { ok: false, error: `group ${key} already exists` };
  const memberIds = [];
  const unknown = [];
  for (const ref of memberRefs) {
    const rec = resolveBotRef(records, ref);
    if (rec) { if (!memberIds.includes(rec.id)) memberIds.push(rec.id); }
    else unknown.push(ref);
  }
  const group = normalizeGroup({
    name: key, memberIds, settings: {}, automation: {},
    guildId, createdAt: Date.now()
  });
  state.groups[key] = group;
  return { ok: true, group, unknown };
}

export function deleteGroup(state, name) {
  ensureConfigState(state);
  const key = groupKey(name);
  if (!state.groups[key]) return { ok: false, error: `no group ${key}` };
  delete state.groups[key];
  return { ok: true, name: key };
}

export function groupMembership(state, name, ref, records, add) {
  const group = getGroup(state, name);
  if (!group) return { ok: false, error: `no group ${groupKey(name)}` };
  const rec = resolveBotRef(records, ref);
  if (!rec) return { ok: false, error: `unknown bot ${ref}` };
  if (add) {
    if (!group.memberIds.includes(rec.id)) group.memberIds.push(rec.id);
  } else {
    group.memberIds = group.memberIds.filter((id) => id !== rec.id);
  }
  return { ok: true, group, rec };
}

// !group set <name> <key> <value> — value parsing per key.
export function setGroupSetting(state, name, key, rawValue) {
  const group = getGroup(state, name);
  if (!group) return { ok: false, error: `no group ${groupKey(name)}` };
  const k = String(key ?? '').trim();
  const raw = String(rawValue ?? '').trim();
  const onOff = () => {
    if (/^(on|true|yes)$/i.test(raw)) return true;
    if (/^(off|false|no)$/i.test(raw)) return false;
    return undefined;
  };
  if (GROUP_AUTOMATION_KEYS.includes(k)) {
    const v = onOff();
    if (v === undefined) return { ok: false, error: `${k} takes on|off` };
    group.automation[k] = v;
    return { ok: true, group, key: k, value: v };
  }
  switch (k) {
    case 'vibe': {
      const v = CHANNEL_SETTINGS.vibe.normalize(raw);
      if (!v) return { ok: false, error: 'vibe is chill|normal|chaotic' };
      group.settings.vibe = v;
      return { ok: true, group, key: k, value: v };
    }
    case 'speed': {
      const presets = { slow: 0.5, normal: 1, fast: 2, instant: 'instant' };
      const v = presets[raw.toLowerCase()] ?? normalizeSpeed(raw, undefined);
      if (v === undefined) return { ok: false, error: 'speed is slow|normal|fast|instant|<0.25-4>' };
      group.settings.speed = v;
      return { ok: true, group, key: k, value: v };
    }
    case 'niche':
      group.settings.niche = raw.toLowerCase() === 'none' || !raw
        ? null : raw.slice(0, 40);
      return { ok: true, group, key: k, value: group.settings.niche };
    case 'sleepExempt': {
      const v = onOff();
      if (v === undefined) return { ok: false, error: 'sleepExempt takes on|off' };
      group.settings.sleepExempt = v;
      return { ok: true, group, key: k, value: v };
    }
    case 'home':
    case 'homeChannelId': {
      const id = raw.match(/<#(\d+)>/)?.[1] ?? (/^\d+$/.test(raw) ? raw : null);
      if (!id && raw.toLowerCase() !== 'none') {
        return { ok: false, error: 'home takes a #channel (or none)' };
      }
      group.settings.homeChannelId = id;
      return { ok: true, group, key: 'homeChannelId', value: id };
    }
    case 'vc':
    case 'vcChannelId': {
      const id = raw.match(/<#(\d+)>/)?.[1] ?? (/^\d+$/.test(raw) ? raw : null);
      if (!id && raw.toLowerCase() !== 'none') {
        return { ok: false, error: 'vc takes a voice #channel (or none)' };
      }
      group.settings.vcChannelId = id;
      return { ok: true, group, key: 'vcChannelId', value: id };
    }
    case 'minHumans': {
      const v = clampNum(raw, 1, 20);
      if (v === undefined) return { ok: false, error: 'minHumans is a number 1-20' };
      group.settings.minHumans = Math.round(v);
      return { ok: true, group, key: k, value: group.settings.minHumans };
    }
    default:
      return {
        ok: false,
        error: `unknown group setting ${k} — try ${[...GROUP_SETTING_KEYS, ...GROUP_AUTOMATION_KEYS].join(', ')}`
      };
  }
}

// Bot ids exempt from sleep via any group (alive.js consults this).
export function sleepExemptIds(state) {
  const ids = new Set();
  for (const group of listGroups(state)) {
    if (group.settings.sleepExempt) {
      for (const id of group.memberIds) ids.add(id);
    }
  }
  return ids;
}

// The group on duty for a job ('welcomeDuty' | 'repeatDuty') in a
// guild, or null. Duty groups restrict who greets/echoes; if the
// duty group has no available members callers fall back to all.
export function dutyGroup(state, job, guildId = null) {
  return listGroups(state).find((g) => g.automation[job]
    && (!g.guildId || !guildId || g.guildId === guildId)) ?? null;
}

export function filterDutyPool(state, job, pool, guildId = null) {
  const group = dutyGroup(state, job, guildId);
  if (!group) return pool;
  const members = new Set(group.memberIds);
  const filtered = pool.filter((e) => members.has(e.id ?? e.rec?.id));
  return filtered.length ? filtered : pool;
}

// Human-readable one-liners for commands/panel.
export const describeGroup = (group, records = []) => {
  const names = group.memberIds.map((id) => {
    const rec = records.find((b) => b.id === id);
    return rec ? (rec.displayName ?? rec.label) : id;
  });
  const auto = GROUP_AUTOMATION_KEYS.filter((k) => group.automation[k]);
  return `${group.name} — ${names.join(', ') || 'no bots'}`
    + `${group.settings.vibe ? ` · vibe ${group.settings.vibe}` : ''}`
    + `${group.settings.niche ? ` · niche ${group.settings.niche}` : ''}`
    + `${auto.length ? ` · auto: ${auto.join(', ')}` : ''}`;
};
