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
import { normalizeRepeatMode, REPEAT_MODES } from './repeat.js';
import { normalizeChannelLists } from './channels.js';
import {
  EVENT_TYPE_LIST, INTERVENTION_KINDS, ensureActivityState,
  normalizeActivityConfig
} from './activity.js';
import {
  ensureProgressionState, setProgressionEnabled
} from './progression.js';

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
  repeatMode: {
    label: 'Repeat style',
    normalize: (v) => (v === null ? null
      : REPEAT_MODES.includes(String(v).toLowerCase())
        ? normalizeRepeatMode(v) : undefined)
  },
  repeatRate: {
    label: 'Repeat rate',
    normalize: (v) => (v === null ? null : clampNum(v, 0, 1))
  },
  reactRate: { label: 'Reaction rate', normalize: (v) => clampNum(v, 0.02, 1) },
  banterScale: { label: 'Banter frequency', normalize: (v) => clampNum(v, 0.25, 4) },
  revival: { label: 'Dead-chat revival', normalize: bool },
  // Speak text replies aloud in voice (per-bot TTS voice profile).
  speakReplies: { label: 'Speak replies', normalize: bool }
};
export const CHANNEL_KEYS = Object.keys(CHANNEL_SETTINGS);

export const CHANNEL_DEFAULTS = Object.freeze({
  interact: true, reply: false, react: false, autoChat: null,
  vibe: 'normal', speed: null, repeatEnabled: true, repeatMode: 'twist', repeatRate: 0.08,
  reactRate: 0.15, banterScale: 1, revival: true, speakReplies: false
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
  for (const [key, g] of Object.entries(state.groups)) {
    state.groups[key] = normalizeGroup(g);
  }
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
export function setChannelSetting(state, channelId, key, value,
  guildId = null) {
  const def = CHANNEL_SETTINGS[key];
  if (!def) return undefined;
  const v = def.normalize(value);
  if (v === undefined) return undefined;
  const channel = channelOf(state, channelId);
  channel[key] = v;
  // Keep the legacy on/off mirror in sync with the mode, both ways.
  if (key === 'repeatMode') channel.repeatEnabled = v !== 'off' && v !== null
    ? true : v === null ? channel.repeatEnabled !== false : false;
  if (key === 'repeatEnabled') {
    channel.repeatMode = v ? (channel.repeatMode === 'off'
      || !channel.repeatMode ? 'twist' : channel.repeatMode) : 'off';
  }
  if (guildId != null) channel.guildId = String(guildId);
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
  // Cross-guild layers never resolve here: a channel record or
  // squad homed in another guild is invisible to this guild.
  const channel = channelId ? state.channels?.[channelId] : null;
  const layers = [
    channel && !(guildId && channel.guildId
      && String(channel.guildId) !== String(guildId)) ? channel : null,
    group && !(guildId && group.guildId
      && String(group.guildId) !== String(guildId))
      ? group.settings ?? null : null,
    guildId ? state.guilds?.[guildId]?.defaults : null
  ];
  for (const layer of layers) {
    if (layer && layer[key] !== undefined && layer[key] !== null) {
      const v = def.normalize(layer[key]);
      if (v !== undefined) return v;
    }
  }
  if (key === 'repeatMode') {
    return normalizeRepeatMode(state.repeatGlobal?.mode);
  }
  if (key === 'repeatRate') {
    return clampNum(state.repeatGlobal?.rate, 0, 1) ?? 0.08;
  }
  if (key === 'speed') return normalizeSpeed(state.chatSpeed);
  if (key === 'interact') return state.interactDefault !== false;
  return CHANNEL_DEFAULTS[key];
}

// --- Presets -------------------------------------------------------
// A preset is a bundle: channel settings + guild bits + global
// toggles + automation. Scope decides how much of it lands:
//   channel — channel settings, this channel only
//   guild   — channel settings to this guild's channels + its
//             defaults/welcome/activity only; nothing army-wide
//   global  — channel settings to every known channel + guild
//             defaults, plus guild/global/automation parts
//             (explicit army-wide owner scope; channels tagged
//             with a different guild than ctx.guildId and other
//             guilds' activity are still left alone)
//   group   — the group-mappable parts (vibe/speed + automation
//             toggles) onto one squad. A group preset never flips
//             global systems/activity/progression.
// Systems/activity/progression bundles only land at global scope:
// systems + progression are army-wide, activity config is written
// to every known guild (it is stored per guild). Channel scope
// stays channel settings only, exactly as before.

// System kill switches a preset may flip (state.systems). Mirrors
// v3.js SYSTEM_KEYS — config.js cannot import v3.js (v3 imports
// config), so keep the two lists in sync. Unknown keys in a
// hand-edited/custom preset are ignored on apply.
export const PRESET_SYSTEM_KEYS = Object.freeze([
  'activity', 'events', 'converse', 'advanced', 'realism', 'content',
  'retention', 'voiceLife', 'slangLearning', 'progression', 'engine',
  'religionHelp', 'apiWeather', 'apiFun', 'apiWords', 'apiMoney',
  'apiKnowledge'
]);

const systemsBundle = (off = []) => Object.fromEntries(
  PRESET_SYSTEM_KEYS.map((key) => [key, !off.includes(key)]));

const boolMap = (keys, value, overrides = {}) => Object.fromEntries(
  keys.map((key) => [key,
    overrides[key] !== undefined ? Boolean(overrides[key]) : Boolean(value)]));

// Activity bundle shape (also what snapshotPreset writes):
//   { config: { enabled, scheduler: {enabled}, interventions: {kind:bool},
//               events: {enabled}, chaosHour: {enabled} },
//     events: { [eventType]: bool } }
// `interventions`/`eventTypes` accept a bool (all kinds/types) or
// an overrides map on top of `interventionsDefault`.
function activityBundle({
  enabled = true, scheduler = enabled, interventions = enabled,
  interventionsDefault = interventions, events = enabled,
  eventTypes = events, chaosHour = false
} = {}) {
  const interventionMap = typeof interventions === 'object'
    ? boolMap(INTERVENTION_KINDS, interventionsDefault, interventions)
    : boolMap(INTERVENTION_KINDS, interventions);
  const eventMap = typeof eventTypes === 'object'
    ? boolMap(EVENT_TYPE_LIST, events, eventTypes)
    : boolMap(EVENT_TYPE_LIST, eventTypes);
  return {
    config: {
      enabled: Boolean(enabled),
      scheduler: { enabled: Boolean(scheduler) },
      interventions: interventionMap,
      events: { enabled: Boolean(events) },
      chaosHour: { enabled: Boolean(chaosHour) }
    },
    events: eventMap
  };
}

const ALL_ON = () => ({
  systems: systemsBundle(),
  activity: activityBundle({ chaosHour: true }),
  progression: { enabled: true }
});
// Nothing proactive: activity/events/converse/retention off at the
// kill-switch layer AND in the per-guild activity config.
const QUIET_SYSTEMS = ['activity', 'events', 'converse', 'retention'];
const QUIET = (extraOff = []) => ({
  systems: systemsBundle([...QUIET_SYSTEMS, ...extraOff]),
  activity: activityBundle({
    enabled: false, scheduler: false, interventions: false,
    events: false, eventTypes: false, chaosHour: false
  }),
  progression: { enabled: true }
});

export const BUILTIN_PRESETS = Object.freeze({
  chill: {
    description: 'light teasing, slow pacing, sparse banter',
    channel: {
      interact: true, reply: false, react: true, autoChat: null,
      vibe: 'chill', speed: 0.5, repeatEnabled: true, repeatRate: 0.03,
      reactRate: 0.08, banterScale: 0.5, revival: true, speakReplies: false
    },
    automation: { banterScale: 0.5, revival: true },
    systems: systemsBundle(),
    activity: activityBundle({ chaosHour: false }),
    progression: { enabled: true }
  },
  normal: {
    description: 'the default army: mean, awake, banter when people are around',
    channel: {
      interact: true, reply: false, react: false, autoChat: null,
      vibe: 'normal', speed: 1, repeatEnabled: true, repeatRate: 0.08,
      reactRate: 0.15, banterScale: 1, revival: true, speakReplies: false
    },
    guild: { welcomeEnabled: true },
    global: { presenceEnabled: true, sleepEnabled: true },
    automation: { banterScale: 1, revival: true },
    ...ALL_ON()
  },
  chaotic: {
    description: 'brutal roasts, fast, banter always, chaos hour + events on',
    channel: {
      interact: true, reply: true, react: true, autoChat: true,
      vibe: 'chaotic', speed: 2, repeatEnabled: true, repeatRate: 0.2,
      reactRate: 0.3, banterScale: 2, revival: true, speakReplies: false
    },
    automation: { banterScale: 2, revival: true },
    ...ALL_ON()
  },
  'dead-chat': {
    description: 'revive a quiet server: banter, revival, activity + events on',
    channel: {
      interact: true, reply: true, react: true, autoChat: true,
      vibe: 'normal', speed: 1, repeatEnabled: true, repeatRate: 0.08,
      banterScale: 3, revival: true, speakReplies: false
    },
    automation: { autoMode: true, banterScale: 2, revival: true },
    ...ALL_ON()
  },
  'vc-party': {
    description: 'voice night: army awake, statuses on, welcome on (set !jtc / autojoin once)',
    channel: {
      interact: true, autoChat: null, vibe: 'chaotic', speed: 1,
      repeatEnabled: true, repeatRate: 0.1, banterScale: 1.5, speakReplies: true
    },
    guild: { welcomeEnabled: true },
    global: { presenceEnabled: true, sleepEnabled: false },
    automation: { autoMode: true, banterScale: 1.5, revival: true },
    ...ALL_ON()
  },
  ghost: {
    description: 'answers when spoken to; activity/events/converse/retention off',
    channel: {
      interact: true, reply: false, react: false, autoChat: false,
      vibe: 'chill', repeatEnabled: false, repeatRate: 0,
      banterScale: 0.25, revival: false, speakReplies: false
    },
    automation: { revival: false, banterScale: 0.25 },
    ...QUIET(['content', 'voiceLife'])
  },
  sleepy: {
    description: 'sleep schedule + statuses, slow banter, events off',
    channel: {
      interact: true, autoChat: null, vibe: 'chill', speed: 0.5,
      repeatEnabled: true, repeatRate: 0.03, banterScale: 0.4,
      revival: false, speakReplies: false
    },
    global: { presenceEnabled: true, sleepEnabled: true },
    automation: { banterScale: 0.4, revival: false },
    systems: systemsBundle(['events', 'content', 'voiceLife']),
    activity: activityBundle({
      enabled: true, scheduler: true, interventionsDefault: false,
      interventions: { question: true, 'hot-take': true, 'welcome-back': true },
      events: false, eventTypes: false, chaosHour: false
    }),
    progression: { enabled: true }
  },
  raid: {
    description: 'raid lockdown: no banter/activity/events/converse/retention',
    channel: {
      interact: true, reply: false, react: false, autoChat: false,
      vibe: 'normal', repeatEnabled: false, repeatRate: 0,
      banterScale: 0.25, revival: false, speakReplies: false
    },
    guild: { welcomeEnabled: true },
    automation: { revival: false, banterScale: 0.25 },
    ...QUIET(['content', 'voiceLife', 'slangLearning'])
  },
  auto: {
    description: 'auto mode: automation + activity/events/converse/retention on',
    channel: {
      interact: true, reply: false, react: true, autoChat: null,
      vibe: 'normal', speed: 1, repeatEnabled: true, repeatRate: 0.08,
      reactRate: 0.15, banterScale: 1, revival: true, speakReplies: false
    },
    guild: { welcomeEnabled: true },
    global: { presenceEnabled: true, sleepEnabled: true },
    automation: { autoMode: true, activeHours: null, revival: true, banterScale: 1 },
    ...ALL_ON()
  }
});

// Custom presets are saved from one guild's settings, so they are
// tagged with that guild: with a guildId, another guild's presets
// are not listed/loadable (legacy untagged presets stay visible
// for back-compat). Built-ins are shared everywhere.
const presetVisibleIn = (preset, guildId) => guildId == null
  || preset?.guildId == null
  || String(preset.guildId) === String(guildId);

export const presetNames = (state, guildId = null) => [
  ...Object.keys(BUILTIN_PRESETS),
  ...Object.entries(state?.customPresets ?? {})
    .filter(([, preset]) => presetVisibleIn(preset, guildId))
    .map(([name]) => name)
];

export function getPreset(state, name, guildId = null) {
  const key = String(name ?? '').toLowerCase().trim();
  if (BUILTIN_PRESETS[key]) return { name: key, custom: false, ...BUILTIN_PRESETS[key] };
  const custom = state?.customPresets?.[key];
  if (custom && presetVisibleIn(custom, guildId)) {
    return { name: key, custom: true, ...custom };
  }
  return null;
}

function applyChannelBundle(state, channelId, bundle, applied) {
  for (const [key, value] of Object.entries(bundle ?? {})) {
    if (setChannelSetting(state, channelId, key, value) !== undefined) {
      applied.push(key);
    }
  }
}

const isPlainObject = (v) =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// Current kill switches, defaults on, progression kept in sync with
// its own persisted flag (same rule as v3.ensureV3State).
function currentSystems(state) {
  const out = systemsBundle();
  if (isPlainObject(state?.systems)) {
    for (const key of PRESET_SYSTEM_KEYS) {
      if (state.systems[key] !== undefined) out[key] = Boolean(state.systems[key]);
    }
  }
  if (state?.progression?.enabled === false) out.progression = false;
  return out;
}

// Merge one activity bundle into a guild's activity state. Partial
// bundles merge section-by-section; flat aliases (schedulerEnabled,
// eventsEnabled, chaosHourEnabled, top-level interventions/event
// types) are accepted for hand-edited custom presets.
function applyActivityBundle(guild, bundle) {
  if (!isPlainObject(bundle)) return false;
  guild.activity = isPlainObject(guild.activity) ? guild.activity : {};
  ensureActivityState(guild.activity);
  const act = guild.activity;
  const cfg = isPlainObject(bundle.config) ? bundle.config : bundle;
  const merged = {
    ...act.config,
    ...(cfg.enabled !== undefined ? { enabled: cfg.enabled } : {}),
    scheduler: {
      ...act.config.scheduler,
      ...(isPlainObject(cfg.scheduler) ? cfg.scheduler : {}),
      ...(cfg.schedulerEnabled !== undefined
        ? { enabled: cfg.schedulerEnabled } : {})
    },
    interventions: {
      ...act.config.interventions,
      ...(isPlainObject(cfg.interventions) ? cfg.interventions
        : isPlainObject(bundle.interventions) ? bundle.interventions : {})
    },
    events: {
      ...act.config.events,
      ...(isPlainObject(cfg.events) ? cfg.events : {}),
      ...(cfg.eventsEnabled !== undefined
        ? { enabled: cfg.eventsEnabled } : {})
    },
    chaosHour: {
      ...act.config.chaosHour,
      ...(isPlainObject(cfg.chaosHour) ? cfg.chaosHour : {}),
      ...(cfg.chaosHourEnabled !== undefined
        ? { enabled: cfg.chaosHourEnabled } : {})
    }
  };
  act.config = normalizeActivityConfig(merged);
  const eventTypes = isPlainObject(bundle.events) ? bundle.events
    : isPlainObject(bundle.eventTypes) ? bundle.eventTypes
      : isPlainObject(cfg.eventTypes) ? cfg.eventTypes : null;
  if (eventTypes) {
    for (const type of EVENT_TYPE_LIST) {
      const v = eventTypes[type];
      if (v === undefined) continue;
      act.events.config[type].enabled = isPlainObject(v)
        ? v.enabled !== false : Boolean(v);
    }
  }
  return true;
}

function snapshotActivity(state, guildId) {
  // A named guild snapshots only its own activity — never another
  // guild's (that leaked one server's config into a preset saved
  // in a different server). Unscoped snapshots may use any guild.
  const guild = guildId
    ? (state.guilds?.[guildId] ?? null)
    : Object.values(state.guilds ?? {})
      .find((g) => isPlainObject(g?.activity)) ?? null;
  if (!guild) return activityBundle({ chaosHour: true });
  guild.activity = isPlainObject(guild.activity) ? guild.activity : {};
  ensureActivityState(guild.activity);
  return {
    config: normalizeActivityConfig(guild.activity.config),
    events: Object.fromEntries(EVENT_TYPE_LIST.map((type) => [
      type, guild.activity.events.config[type].enabled !== false
    ]))
  };
}

// Apply a preset. ctx: { channelId, guildId, groupName }.
// Returns { ok, name, scope, applied } or { ok:false, error }.
export function applyPreset(state, name, scope = 'channel', ctx = {}) {
  ensureConfigState(state);
  const preset = getPreset(state, name, ctx.guildId ?? null);
  if (!preset) {
    return { ok: false, error: `unknown preset — try ${presetNames(state, ctx.guildId ?? null).join(', ')}` };
  }
  const applied = [];
  if (scope === 'group') {
    const group = getGroup(state, ctx.groupName, ctx.guildId ?? null);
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
  if (scope === 'guild') {
    // Guild-wide, contained: this guild's tagged channels (plus
    // the ctx channel) + its defaults/welcome/activity. Global
    // toggles, automation, systems and progression are army-wide
    // and deliberately NOT touched from inside one server.
    if (!ctx.guildId) {
      return { ok: false, error: 'guild preset needs a server' };
    }
    for (const [channelId, channel] of Object.entries(state.channels)) {
      if (String(channel?.guildId ?? '') === String(ctx.guildId)
        || channelId === ctx.channelId) {
        applyChannelBundle(state, channelId, preset.channel, []);
      }
    }
    if (ctx.channelId) {
      applyChannelBundle(state, ctx.channelId, preset.channel, []);
      channelOf(state, ctx.channelId).guildId = String(ctx.guildId);
    }
    const g = guildOf(state, ctx.guildId);
    for (const [key, value] of Object.entries(preset.channel ?? {})) {
      const v = CHANNEL_SETTINGS[key]?.normalize(value);
      if (v !== undefined) g.defaults[key] = v;
    }
    if (preset.guild?.welcomeEnabled !== undefined) {
      g.welcome.enabled = Boolean(preset.guild.welcomeEnabled);
      applied.push('welcome');
    }
    if (isPlainObject(preset.activity)
      && applyActivityBundle(g, preset.activity)) {
      applied.push('activity');
    }
    applied.push(...Object.keys(preset.channel ?? {}));
    return { ok: true, name: preset.name, scope, applied };
  }
  if (scope === 'global') {
    // Every known channel + guild defaults (seeds future channels),
    // except channels tagged with a different guild than the ctx:
    // even the army-wide scope does not rewrite a named other
    // server's channels from inside this one. Untagged legacy
    // channels still apply (no home guild known).
    for (const [channelId, channel] of Object.entries(state.channels)) {
      if (ctx.guildId && channel?.guildId
        && String(channel.guildId) !== String(ctx.guildId)) continue;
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
    // Kill switches + progression (army-wide). An explicit
    // progression bundle wins over systems.progression; the two
    // flags are always written in sync.
    const progressionEnabled = typeof preset.progression === 'boolean'
      ? preset.progression
      : isPlainObject(preset.progression)
        && preset.progression.enabled !== undefined
        ? Boolean(preset.progression.enabled)
        : isPlainObject(preset.systems)
          && preset.systems.progression !== undefined
          ? Boolean(preset.systems.progression) : undefined;
    if (isPlainObject(preset.systems) || progressionEnabled !== undefined) {
      state.systems = currentSystems(state);
      if (isPlainObject(preset.systems)) {
        for (const key of PRESET_SYSTEM_KEYS) {
          if (preset.systems[key] !== undefined) {
            state.systems[key] = Boolean(preset.systems[key]);
          }
        }
        applied.push('systems');
      }
      if (progressionEnabled !== undefined) {
        ensureProgressionState(state);
        setProgressionEnabled(state, progressionEnabled);
        state.systems.progression = progressionEnabled;
        applied.push('progression');
      }
    }
    // Activity config is per guild: with a ctx guild, a global
    // preset writes only that guild's activity; unscoped (owner
    // view) it writes every known guild.
    if (isPlainObject(preset.activity)) {
      let landed = false;
      if (ctx.guildId) {
        landed = applyActivityBundle(
          guildOf(state, ctx.guildId), preset.activity);
      } else {
        for (const guild of Object.values(state.guilds)) {
          if (isPlainObject(guild)) {
            landed = applyActivityBundle(guild, preset.activity) || landed;
          }
        }
      }
      if (landed) applied.push('activity');
    }
    applied.push(...Object.keys(preset.channel ?? {}));
    return { ok: true, name: preset.name, scope, applied };
  }
  // channel scope (default)
  if (!ctx.channelId) return { ok: false, error: 'channel preset needs a channel' };
  applyChannelBundle(state, ctx.channelId, preset.channel, applied);
  if (ctx.guildId) {
    channelOf(state, ctx.channelId).guildId = String(ctx.guildId);
  }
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
  const systems = currentSystems(state);
  return {
    description: 'custom preset',
    guildId: guildId != null ? String(guildId) : null,
    channel,
    guild,
    global: {
      presenceEnabled: state.presenceEnabled !== false,
      sleepEnabled: state.sleepEnabled !== false,
      chatSpeed: normalizeSpeed(state.chatSpeed)
    },
    automation: normalizeAutomation(state.automation),
    systems,
    activity: snapshotActivity(state, guildId),
    progression: { enabled: systems.progression }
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
  const existing = state.customPresets[key];
  if (existing && ctx.guildId != null
    && !presetVisibleIn(existing, ctx.guildId)) {
    return { ok: false, error: `preset ${key} already exists — pick another name` };
  }
  state.customPresets[key] = snapshotPreset(state, ctx);
  return { ok: true, name: key };
}

export function deleteCustomPreset(state, name, guildId = null) {
  ensureConfigState(state);
  const key = cleanPresetName(name);
  if (BUILTIN_PRESETS[key]) return { ok: false, error: 'built-in presets cannot be deleted' };
  if (!state.customPresets[key]
    || !presetVisibleIn(state.customPresets[key], guildId)) {
    return { ok: false, error: `no custom preset ${key}` };
  }
  delete state.customPresets[key];
  return { ok: true, name: key };
}

// --- Groups (squads) -----------------------------------------------
// Named sets of bots with their own settings + automation.
// Membership is by bot id, so renames never break a group; a bot
// can be in several groups. Every non-empty group has a leader
// (leaderId, always a member): the first member by default, the
// next member auto-promoted when the leader leaves. The leader
// acts first for the group (JTC joins, group actions); when the
// leader is asleep/offline the first available member is the
// acting leader. settings.channels = { text, voice } optionally
// restricts where the group may act (empty list = unrestricted
// for that kind; intersected with the guild allowlist in
// channels.js groupChannelAllowed).

export const GROUP_SETTING_KEYS = [
  'vibe', 'speed', 'niche', 'sleepExempt',
  'homeChannelId', 'vcChannelId', 'minHumans', 'channels'
];
export const GROUP_AUTOMATION_KEYS = [
  'autoBanter', 'autoJoinVc', 'welcomeDuty', 'repeatDuty'
];

export function normalizeGroup(group) {
  if (!group || typeof group !== 'object' || Array.isArray(group)) {
    group = {};
  }
  group.memberIds = Array.isArray(group.memberIds)
    ? [...new Set(group.memberIds
      .filter((id) => id != null && String(id).trim())
      .map((id) => String(id).trim()))]
    : [];
  group.settings = (group.settings && typeof group.settings === 'object'
    && !Array.isArray(group.settings)) ? group.settings : {};
  group.settings.channels = normalizeChannelLists(group.settings.channels);
  group.automation = (group.automation && typeof group.automation === 'object')
    ? group.automation : {};
  for (const key of GROUP_AUTOMATION_KEYS) {
    group.automation[key] = Boolean(group.automation[key]);
  }
  // Leader must be a member; legacy groups (no leaderId) and
  // stale leaders (left/removed) fall back to the first member.
  const leaderId = group.leaderId != null && String(group.leaderId).trim()
    ? String(group.leaderId).trim() : null;
  group.leaderId = leaderId && group.memberIds.includes(leaderId)
    ? leaderId : (group.memberIds[0] ?? null);
  group.guildId ??= null;
  return group;
}

export const groupKey = (name) => cleanPresetName(name);

// With a guildId, squads homed in another guild are invisible
// (untagged squads are army-wide and stay visible everywhere).
const groupVisibleIn = (group, guildId) => guildId == null
  || group?.guildId == null
  || String(group.guildId) === String(guildId);

export function getGroup(state, name, guildId = null) {
  if (!name) return null;
  const group = state?.groups?.[groupKey(name)] ?? null;
  return group && groupVisibleIn(group, guildId) ? group : null;
}

export const listGroups = (state, guildId = null) =>
  Object.values(state?.groups ?? {})
    .filter((group) => groupVisibleIn(group, guildId))
    .map(normalizeGroup);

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
    name: key, memberIds, leaderId: memberIds[0] ?? null,
    settings: {}, automation: {}, guildId, createdAt: Date.now()
  });
  state.groups[key] = group;
  return { ok: true, group, unknown };
}

export function deleteGroup(state, name, guildId = null) {
  ensureConfigState(state);
  const key = groupKey(name);
  if (!state.groups[key] || !groupVisibleIn(state.groups[key], guildId)) {
    return { ok: false, error: `no group ${key}` };
  }
  delete state.groups[key];
  return { ok: true, name: key };
}

export function groupMembership(state, name, ref, records, add,
  guildId = null) {
  const found = getGroup(state, name, guildId);
  if (!found) return { ok: false, error: `no group ${groupKey(name)}` };
  const group = normalizeGroup(found);
  const rec = resolveBotRef(records, ref);
  if (!rec) return { ok: false, error: `unknown bot ${ref}` };
  if (add) {
    const wasEmpty = group.memberIds.length === 0;
    if (!group.memberIds.includes(rec.id)) group.memberIds.push(rec.id);
    // First bot into an empty group leads it.
    if (wasEmpty) group.leaderId = rec.id;
  } else {
    const wasLeader = group.leaderId === rec.id;
    group.memberIds = group.memberIds.filter((id) => id !== rec.id);
    // Leader left: next member in order is auto-promoted.
    if (wasLeader) group.leaderId = group.memberIds[0] ?? null;
  }
  normalizeGroup(group);
  return { ok: true, group, rec, leaderId: group.leaderId };
}

// Reassign the leader. The bot must already be a member —
// leadership never silently adds bots to a group.
export function setGroupLeader(state, name, ref, records,
  guildId = null) {
  const found = getGroup(state, name, guildId);
  if (!found) return { ok: false, error: `no group ${groupKey(name)}` };
  const group = normalizeGroup(found);
  const rec = resolveBotRef(records, ref);
  if (!rec) return { ok: false, error: `unknown bot ${ref}`, group };
  if (!group.memberIds.includes(rec.id)) {
    return {
      ok: false, group, rec,
      error: `${rec.displayName ?? rec.label ?? rec.id} is not in group `
        + `${group.name} — add them first, then make them leader`
    };
  }
  group.leaderId = rec.id;
  return { ok: true, group, rec, leaderId: group.leaderId };
}

// The group's leader id (first member when leaderId is missing or
// stale), or the leader's record when `records` is given and
// contains it. Null for an empty/missing group. Read-only: does
// not normalize/mutate the group.
export function leaderOf(group, records = null) {
  if (!group || typeof group !== 'object') return null;
  const memberIds = Array.isArray(group.memberIds)
    ? group.memberIds.map(String) : [];
  if (!memberIds.length) return null;
  const leaderId = group.leaderId != null
    && memberIds.includes(String(group.leaderId))
    ? String(group.leaderId) : memberIds[0];
  if (records) {
    return records.find((b) => b.id === leaderId) ?? leaderId;
  }
  return leaderId;
}

const entryId = (entry) => {
  const id = entry?.id ?? entry?.rec?.id;
  return id != null && String(id).trim() ? String(id) : null;
};

// Who leads right now: the leader when available (present in
// candidates, not asleep, not offline), else the first available
// member in member order, else null. Returns the candidate entry
// itself. inVoice does not disqualify here — a bot in voice can
// still lead chat; voice callers filter candidates first (as
// jtc.js selectGroup does). Non-member candidates never lead.
export function actingLeader(group, candidates) {
  if (!group || typeof group !== 'object') return null;
  const memberIds = Array.isArray(group.memberIds)
    ? group.memberIds.map(String) : [];
  const byId = new Map();
  for (const c of candidates ?? []) {
    const id = entryId(c);
    if (id && !byId.has(id)) byId.set(id, c);
  }
  const available = (id) => {
    const c = byId.get(id);
    return c && !c.asleep && !c.offline ? c : null;
  };
  const leaderId = leaderOf(group);
  if (leaderId && available(leaderId)) return available(leaderId);
  for (const id of memberIds) {
    if (available(id)) return available(id);
  }
  return null;
}

// Order entries leader-first, then the rest in group member
// order; non-members (and id-less entries) keep their relative
// order after all members. Entries carry .id or .rec.id. Input
// is not mutated.
export function orderByLeader(group, entries) {
  const list = [...(entries ?? [])];
  if (!group || typeof group !== 'object') return list;
  const memberIds = Array.isArray(group.memberIds)
    ? group.memberIds.map(String) : [];
  const leaderId = leaderOf(group);
  const rank = (entry) => {
    const id = entryId(entry);
    if (!id) return Number.MAX_SAFE_INTEGER;
    if (id === leaderId) return -1;
    const i = memberIds.indexOf(id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return list
    .map((entry, i) => ({ entry, i, rank: rank(entry) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ entry }) => entry);
}

// !group set <name> <key> <value> — value parsing per key.
export function setGroupSetting(state, name, key, rawValue,
  guildId = null) {
  const found = getGroup(state, name, guildId);
  if (!found) return { ok: false, error: `no group ${groupKey(name)}` };
  const group = normalizeGroup(found);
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
    case 'channels': {
      // Group channel restriction. Accepts an object/array of
      // parsed ids, 'none'/'off'/'clear' (unrestrict both kinds),
      // or 'text:id1,id2 voice:id3' (mentions ok, bare ids count
      // as text, 'voice:none' clears just that kind). Only kinds
      // named in the value change; the other kind keeps its list.
      // Empty list for a kind = no restriction for that kind.
      if (rawValue && typeof rawValue === 'object') {
        group.settings.channels = normalizeChannelLists(rawValue);
        return {
          ok: true, group, key: k,
          value: { ...group.settings.channels }
        };
      }
      if (/^(none|off|clear|all)$/i.test(raw)) {
        group.settings.channels = { text: [], voice: [] };
        return { ok: true, group, key: k, value: { text: [], voice: [] } };
      }
      const next = {
        text: [...group.settings.channels.text],
        voice: [...group.settings.channels.voice]
      };
      let touched = false;
      for (const token of raw.split(/\s+/).filter(Boolean)) {
        const m = token.match(/^(text|voice|vc)[:=](.*)$/i);
        const kind = m
          ? (m[1].toLowerCase() === 'text' ? 'text' : 'voice') : 'text';
        const idsPart = m ? m[2] : token;
        if (/^(none|off|clear)$/i.test(idsPart)) {
          next[kind] = [];
          touched = true;
          continue;
        }
        const ids = normalizeChannelLists({
          [kind]: idsPart.split(',').filter(Boolean)
        })[kind];
        // Bare non-id words are a typo, not a channel.
        if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
          return {
            ok: false,
            error: 'channels takes text:<#id>,<#id> voice:<#id> (or none)'
          };
        }
        next[kind] = ids;
        touched = true;
      }
      if (!touched) {
        return {
          ok: false,
          error: 'channels takes text:<#id>,<#id> voice:<#id> (or none)'
        };
      }
      group.settings.channels = next;
      return { ok: true, group, key: k, value: { ...next } };
    }
    case 'leader':
      // Leadership has its own command (setGroupLeader) so it can
      // validate membership; it is not a plain setting.
      return {
        ok: false,
        error: 'leader is not a set key — use the group leader command'
      };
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
  const candidates = listGroups(state).filter((g) => g.automation[job]
    && (!g.guildId || !guildId
      || String(g.guildId) === String(guildId)));
  // A squad homed in this guild beats an army-wide one on duty.
  return candidates.find((g) => guildId
    && String(g.guildId ?? '') === String(guildId))
    ?? candidates[0] ?? null;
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
  normalizeGroup(group);
  const nameOf = (id) => {
    const rec = records.find((b) => b.id === id);
    return rec ? (rec.displayName ?? rec.label ?? id) : id;
  };
  const names = group.memberIds.map(nameOf);
  const auto = GROUP_AUTOMATION_KEYS.filter((k) => group.automation[k]);
  const restricted = group.settings.channels.text.length
    || group.settings.channels.voice.length;
  return `${group.name} — ${names.join(', ') || 'no bots'}`
    + `${group.leaderId ? ` · leader ${nameOf(group.leaderId)}` : ''}`
    + `${group.settings.vibe ? ` · vibe ${group.settings.vibe}` : ''}`
    + `${group.settings.niche ? ` · niche ${group.settings.niche}` : ''}`
    + `${restricted
      ? ` · channels text ${group.settings.channels.text.length}`
        + `/voice ${group.settings.channels.voice.length}` : ''}`
    + `${auto.length ? ` · auto: ${auto.join(', ')}` : ''}`;
};
