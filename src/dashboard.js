// Web dashboard — node:http only, no new dependencies.
//
// OFF unless DASHBOARD_TOKEN is set (min 12 chars). When on, it
// serves a mobile-first dark single-page dashboard (sidebar nav on
// desktop, bottom nav on phones) plus a JSON API, reading and
// writing through an injected settings adapter so this module never
// touches state/store directly:
//
//   adapter = {
//     getSettings(): snapshot | Promise<snapshot>,
//     updateSettings(patch, meta): any | Promise<any>,
//       // apply an already-validated patch; throw or return
//       // { ok: false, error } to reject. meta = { via: 'dashboard' }
//     getLogs({ n, level }): entries | { logs: entries },  // optional
//     performAction(action, params): any | Promise<any>    // optional
//   }
//
// Snapshot shape (allowlisted — anything else the adapter returns
// is dropped before it can reach a response, so bot tokens in a raw
// store record can never leak through here):
//   {
//     meta:       { version, uptimeSec },
//     global:     { presenceEnabled, sleepEnabled, interactDefault,
//                   chatSpeed, scheduleForceOff },
//     automation: { autoMode, revival, banterScale, activeHours },
//     systems:    { activity, events, converse, advanced, realism,
//                   content, retention, voiceLife, slangLearning,
//                   progression, engine, religionHelp }, // booleans
//     servers:    [{ id, name, iconUrl, memberCount,
//                   channels: [{ id, name, type, parentName }] }],
//     channels:   { [channelId]: { interact, reply, react, autoChat,
//                   vibe, speed, repeatEnabled, repeatRate,
//                   reactRate, banterScale, revival, speakReplies,
//                   name, guildId, guildName, type, blacklisted } },
//     guilds:     { [guildId]: { name, iconUrl,
//                   welcome: { enabled, channelId },
//                   vcAuto: { enabled, minHumans, maxBots },
//                   channelAccess: { mode, text: [], voice: [],
//                                    blacklist: [] } } },
//     bots:       [{ id, label, displayName, username, avatarUrl,
//                   enabled, listener, schedule, pitch, online,
//                   asleep, inVoice,
//                   personality: { archetype, archetypeLabel,
//                     dialect, humor, typing, warmth, chaos,
//                     mean, energy } }],
//     groups:     [{ name, leaderId, memberIds, settings: {...} }],
//     presets:    [name, ...],                    // read-only
//     features:   { ragebait: { enabled, rate }, religionHelp,
//                   receipts: { people, entries } },
//     stats:      { repliesToday, crashoutsToday, vcJoinsToday,
//                   errorsToday },               // read-only
//     status:     { online, total, inVoice, ... },// read-only summary
//     users:      [{ id, name, avatarUrl, familiarity, receipts,
//                    anger, grudge, lastSeenAt,
//                    stats: { roasted, crashoutsCaused, glazing },
//                    controls: { favorite, target, ignore,
//                      ragebaitSensitivity, welcomeBack, repeatMe,
//                      nickname } }],
//     backups:    [{ id, at, size }],            // read-only
//     alerts:     { enabled },                   // via action
//     doctor:     { lines: [string] },           // read-only
//     presets:    [{ name, builtin }] (strings accepted too),
//     trends:     [string], slangCandidates: [string],
//     quiet:      boolean                        // panic state
//   }
//   guilds[id] may also carry jtc: { channelId, min, max,
//   groupName } (join-to-create lobby; channelId null = off).
//   groups carry their full settings/automation objects through
//   (sanitized primitives only).
// The sanitizer also adds options: { archetypes: [{ id, label,
// blurb }], dialects: [{ id, label }] } built from personality.js,
// so the UI pickers always match the real ids.
//
// Writable: global, automation, systems, channels, guilds
// (welcome, vcAuto, channelAccess incl. blacklist), bots (enabled/
// listener/schedule/pitch/personality { archetype, dialect },
// addressed by id; schedule is a canonical string
// 'always'|'off'|'18:00-02:00'|null), features (ragebait
// { enabled, rate 0.1-3 }, religionHelp, receipts { clearAll:
// true }), and top-level receipts { clearAll: true } as an alias.
// users is writable as [{ id, controls: {...} }] (controls only).
// meta/servers/groups/presets/stats/status/options/backups/alerts/
// doctor/trends/slangCandidates/quiet are read-only in patches;
// patches naming them, or any unknown field, are rejected whole
// (400) — nothing half-applies.
//
// POST /api/action { action, params } (auth + CSRF) runs one
// allowlisted action through the optional adapter.performAction
// (see DASHBOARD_ACTIONS); without it the route answers 501.
// Params are validated per action here first — ids, capped
// strings, https URLs, and the addBot token shape — and the token
// is never echoed back or logged. Adapter results are sanitized
// (primitives/strings/arrays, secret keys dropped) before reply.
//
// GET /api/logs?n=100&level=error (auth required) reads the
// optional adapter.getLogs and returns sanitized entries
// { at, level, kind, bot, detail }; adapters without getLogs get
// { ok: true, logs: [] }.
//
// Auth: Authorization: Bearer <DASHBOARD_TOKEN>, or POST /login
// { token } -> HttpOnly SameSite=Strict session cookie. Token
// comparison is constant-time (SHA-256 digests + timingSafeEqual).
// Every write also needs the CSRF token handed out by
// GET /api/settings (header x-csrf-token). Login attempts are
// rate-limited per IP. No static files are served at all, so there
// is no directory traversal surface; unknown routes 404. The only
// external images/media allowed by CSP are the feed media hosts:
// Discord's CDN plus Tenor/Giphy (avatars/icons stay Discord-only).
//
// Env: DASHBOARD_TOKEN (enables), PORT (Railway; default 3000),
// DASHBOARD_PORT (override when PORT is taken by the health
// server), DASHBOARD_HOST (default 0.0.0.0),
// DASHBOARD_SECURE_COOKIE=1 (force Secure cookie behind a proxy
// that does not forward x-forwarded-proto).
// GET /health is unauthenticated and returns only { ok: true }, so
// the dashboard can own PORT on Railway in place of core.js
// startHealth if the coordinator prefers one server.
// GET /terms and GET /privacy are also unauthenticated (Discord
// app verification needs public Terms/Privacy URLs) — see
// src/legal.js. They expose nothing but the policy text.

import http from 'node:http';
import crypto from 'node:crypto';
import { formatSchedule, validateSchedule } from './schedule.js';
import {
  ARCHETYPES, ARCHETYPE_IDS, DIALECTS, DIALECT_IDS
} from './personality.js';
import { legalKindForPath, renderLegalPage } from './legal.js';
import { COMMAND_CATALOG, COMMAND_GROUPS } from './command-catalog.js';

// Dashboard navigation. Ids double as client page ids.
export const DASHBOARD_CATEGORIES = Object.freeze([
  ['overview', 'Overview', 'status, today\u2019s numbers, quick toggles'],
  ['bots', 'Bots', 'the pool: enable, ears, schedules, voices'],
  ['users', 'Users', 'people the army knows: controls + leaderboards'],
  ['chat', 'Chat', 'per-channel behavior, by channel name'],
  ['takeover', 'Takeover', 'drive a bot by hand in a channel'],
  ['live', 'Live Chat', 'watch server chat as it happens'],
  ['voice', 'Voice', 'auto-join voice + ears per bot'],
  ['personalities', 'Personalities', 'archetype + dialect per bot'],
  ['groups', 'Groups', 'squads and who is in them'],
  ['servers', 'Servers', 'server access: approve, deny, auto-leave'],
  ['migration', 'Migration', 'invite-DM campaign: DM members the new server invite'],
  ['invite', 'Invite', 'invite links for mother + the whole army'],
  ['religion', 'Religion', 'sourced, respectful religion answers'],
  ['ai', 'Free AI', 'free-tier ai mode, providers, daily budget'],
  ['logs', 'Logs', 'recent events from the army'],
  ['commands', 'Commands', 'every owner command, run from here'],
  ['settings', 'Settings', 'global switches, systems, ragebait, receipts']
]);

export const SYSTEM_KEYS = Object.freeze([
  'activity', 'events', 'converse', 'advanced', 'realism', 'content',
  'retention', 'voiceLife', 'slangLearning', 'progression', 'engine',
  'religionHelp', 'freeAi', 'aiChat',
  // Share the owner's global free key with servers that have no
  // key of their own. Unlike the kill switches above this
  // defaults OFF (only explicit true shares) and lives on the
  // Free AI page, not the Settings systems list.
  'shareAiKey'
]);

export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);

const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60_000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 10 * 60_000;
const SECRET_KEY_RE = /token|secret|password|passwd|api[-_]?key|auth|credential|private/i;
const DISCORD_ID_RE = /^\d{5,25}$/;
const BOT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// Only Discord's own image CDN may reach an avatar/icon <img src>.
// Feed media (attachments, stickers, embed art, Tenor/Giphy
// unfurls) may also use the Tenor/Giphy hosts. CSP mirrors both.
const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const MEDIA_HOSTS = new Set([
  'cdn.discordapp.com', 'media.discordapp.net',
  'media.tenor.com', 'tenor.com',
  'i.giphy.com', 'media.giphy.com', 'giphy.com'
]);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest();

// Constant-time token check that also hides length.
export function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}

// --- field validators -------------------------------------------------
// Each returns { ok: true, value } or { ok: false }.

const vBool = (v) => (typeof v === 'boolean' ? { ok: true, value: v } : { ok: false });
const vNum = (lo, hi) => (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi
    ? { ok: true, value: n } : { ok: false };
};
const vInt = (lo, hi) => (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi
    ? { ok: true, value: n } : { ok: false };
};
const vEnum = (values) => (v) => (values.includes(v)
  ? { ok: true, value: v } : { ok: false });
const vSpeed = (allowNull) => (v) => {
  if (v === null) return allowNull ? { ok: true, value: null } : { ok: false };
  if (v === 'instant') return { ok: true, value: 'instant' };
  return vNum(0.25, 4)(v);
};
const vTriState = (v) => (v === null || typeof v === 'boolean'
  ? { ok: true, value: v } : { ok: false });
const vActiveHours = (v) => {
  if (v === null) return { ok: true, value: null };
  if (!isObj(v)) return { ok: false };
  const start = Number(v.start);
  const end = Number(v.end);
  const hourOk = (h) => Number.isInteger(h) && h >= 0 && h <= 23;
  return hourOk(start) && hourOk(end) && start !== end
    ? { ok: true, value: { start, end } } : { ok: false };
};
const vIdList = (v) => {
  if (!Array.isArray(v) || v.length > 500) return { ok: false };
  const ids = v.map((id) => String(id));
  return ids.every((id) => DISCORD_ID_RE.test(id))
    ? { ok: true, value: [...new Set(ids)] } : { ok: false };
};
const vChannelIdOrNull = (v) => (v === null
  ? { ok: true, value: null }
  : DISCORD_ID_RE.test(String(v)) ? { ok: true, value: String(v) } : { ok: false });
const vSchedule = (v) => {
  if (v === null) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false };
  const result = validateSchedule(v);
  if (!result.ok) return { ok: false };
  return {
    ok: true,
    value: result.schedule ? formatSchedule(result.schedule) : null
  };
};
// Receipts can only be wiped, never edited entry by entry.
const vClearAll = (v) => (v === true ? { ok: true, value: true } : { ok: false });
// Personality override: archetype/dialect only, both real ids.
const vPersonalityPatch = (v) => {
  if (!isObj(v)) return { ok: false };
  const out = {};
  for (const [key, value] of Object.entries(v)) {
    if (key === 'archetype' && ARCHETYPE_IDS.includes(value)) {
      out.archetype = value;
    } else if (key === 'dialect' && DIALECT_IDS.includes(value)) {
      out.dialect = value;
    } else return { ok: false };
  }
  return Object.keys(out).length ? { ok: true, value: out } : { ok: false };
};

const vText = (max) => (v) => (typeof v === 'string'
  ? { ok: true, value: v.slice(0, max) } : { ok: false });
const vNickname = (v) => {
  if (v === null) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false };
  const clean = v.trim().slice(0, 32);
  return { ok: true, value: clean || null };
};
// Join-to-create lobby. channelId null turns JTC off for the guild.
const vJtcGroupName = (v) => {
  if (v === null) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false };
  const clean = v.trim().toLowerCase().slice(0, 32);
  return /^[a-z0-9][a-z0-9-]*$/.test(clean)
    ? { ok: true, value: clean } : { ok: false };
};

export const SETTINGS_SCHEMA = Object.freeze({
  global: Object.freeze({
    presenceEnabled: vBool, sleepEnabled: vBool,
    interactDefault: vBool, scheduleForceOff: vBool,
    chatSpeed: vSpeed(false),
    repeatMode: vEnum(['off', 'twist', 'exact', 'random']),
    repeatRate: vNum(0, 1),
    voiceEngine: vEnum(['auto', 'own', 'google']),
    voiceQuality: vEnum(['pristine', 'balanced', 'fast']),
    voiceEngineStatus: vText(300)
  }),
  automation: Object.freeze({
    autoMode: vBool, revival: vBool,
    banterScale: vNum(0.25, 4), activeHours: vActiveHours
  }),
  systems: Object.freeze(
    Object.fromEntries(SYSTEM_KEYS.map((k) => [k, vBool]))),
  channel: Object.freeze({
    interact: vBool, reply: vBool, react: vBool, autoChat: vTriState,
    vibe: vEnum(['chill', 'normal', 'chaotic']), speed: vSpeed(true),
    repeatEnabled: vBool, repeatMode: vEnum(['off', 'twist', 'exact', 'random']), repeatRate: vNum(0, 1),
    reactRate: vNum(0.02, 1), banterScale: vNum(0.25, 4),
    revival: vBool, speakReplies: vBool
  }),
  welcome: Object.freeze({ enabled: vBool, channelId: vChannelIdOrNull }),
  vcAuto: Object.freeze({
    enabled: vBool, minHumans: vInt(1, 20), maxBots: vInt(1, 8)
  }),
  channelAccess: Object.freeze({
    mode: vEnum(['all', 'allowlist']),
    text: vIdList, voice: vIdList, blacklist: vIdList
  }),
  jtc: Object.freeze({
    channelId: vChannelIdOrNull, min: vInt(1, 10), max: vInt(1, 15),
    groupName: vJtcGroupName
  }),
  userControls: Object.freeze({
    favorite: vBool, target: vBool, ignore: vBool,
    ragebaitSensitivity: vNum(0.1, 3),
    welcomeBack: vBool, repeatMe: vBool, nickname: vNickname
  }),
  ragebait: Object.freeze({ enabled: vBool, rate: vNum(0.1, 3) }),
  ai: Object.freeze({
    mode: vEnum(['off', 'free']), shareAiKey: vBool
  }),
  receipts: Object.freeze({ clearAll: vClearAll }),
  whitelistConfig: Object.freeze({
    instantLeave: vBool, autoLeave: vBool,
    graceHours: vInt(1, 24 * 30)
  }),
  bot: Object.freeze({
    enabled: vBool, listener: vBool, schedule: vSchedule,
    pitch: vNum(0.5, 2), voiceRate: vNum(0.7, 1.25),
    personality: vPersonalityPatch
  })
});

const WRITABLE_SECTIONS = new Set([
  'global', 'automation', 'systems', 'channels', 'guilds', 'bots',
  'features', 'receipts', 'users', 'whitelistConfig'
]);
const READONLY_SECTIONS = new Set([
  'groups', 'presets', 'status', 'categories', 'meta', 'servers',
  'stats', 'options', 'backups', 'alerts', 'doctor', 'trends',
  'slangCandidates', 'quiet', 'takeover', 'invites', 'whitelist',
  'migration'
]);

// Validate a settings patch against the allowlist. Returns
// { ok: true, patch } (clean copy) or { ok: false, errors: [] }.
export function validateSettingsPatch(raw) {
  if (!isObj(raw)) return { ok: false, errors: ['patch must be an object'] };
  const errors = [];
  const patch = {};
  const section = (name, schema, value) => {
    if (!isObj(value)) { errors.push(`${name} must be an object`); return null; }
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      const validate = schema[key];
      if (!validate) { errors.push(`${name}.${key} is not a dashboard setting`); continue; }
      const r = validate(v);
      if (!r.ok) { errors.push(`${name}.${key} has an invalid value`); continue; }
      out[key] = r.value;
    }
    return out;
  };

  for (const [name, value] of Object.entries(raw)) {
    if (READONLY_SECTIONS.has(name)) {
      errors.push(`${name} is read-only on the dashboard`);
      continue;
    }
    if (!WRITABLE_SECTIONS.has(name)) {
      errors.push(`${name} is not a dashboard setting`);
      continue;
    }
    if (name === 'global' || name === 'automation' || name === 'systems'
      || name === 'whitelistConfig') {
      const out = section(name, SETTINGS_SCHEMA[name], value);
      if (out) patch[name] = out;
    } else if (name === 'channels') {
      if (!isObj(value)) { errors.push('channels must be an object'); continue; }
      patch.channels = {};
      for (const [id, channelPatch] of Object.entries(value)) {
        if (!DISCORD_ID_RE.test(id)) {
          errors.push(`channels.${id} is not a channel id`); continue;
        }
        const out = section(`channels.${id}`, SETTINGS_SCHEMA.channel, channelPatch);
        if (out) patch.channels[id] = out;
      }
    } else if (name === 'guilds') {
      if (!isObj(value)) { errors.push('guilds must be an object'); continue; }
      patch.guilds = {};
      for (const [id, guildPatch] of Object.entries(value)) {
        if (!DISCORD_ID_RE.test(id)) {
          errors.push(`guilds.${id} is not a guild id`); continue;
        }
        if (!isObj(guildPatch)) { errors.push(`guilds.${id} must be an object`); continue; }
        const out = {};
        for (const [key, v] of Object.entries(guildPatch)) {
          const schema = SETTINGS_SCHEMA[key];
          if (key !== 'welcome' && key !== 'vcAuto'
            && key !== 'channelAccess' && key !== 'jtc') {
            errors.push(`guilds.${id}.${key} is not a dashboard setting`);
            continue;
          }
          const clean = section(`guilds.${id}.${key}`, schema, v);
          if (clean) out[key] = clean;
        }
        patch.guilds[id] = out;
      }
    } else if (name === 'bots') {
      if (!Array.isArray(value) || value.length > 100) {
        errors.push('bots must be an array of at most 100 entries');
        continue;
      }
      patch.bots = [];
      for (const entry of value) {
        if (!isObj(entry) || !BOT_ID_RE.test(String(entry.id ?? ''))) {
          errors.push('each bots entry needs a valid id');
          continue;
        }
        const { id, ...rest } = entry;
        const out = section(`bots.${id}`, SETTINGS_SCHEMA.bot, rest);
        if (out) patch.bots.push({ id: String(id), ...out });
      }
    } else if (name === 'users') {
      if (!Array.isArray(value) || value.length > 200) {
        errors.push('users must be an array of at most 200 entries');
        continue;
      }
      patch.users = [];
      for (const entry of value) {
        if (!isObj(entry) || !DISCORD_ID_RE.test(String(entry.id ?? ''))) {
          errors.push('each users entry needs a valid id');
          continue;
        }
        const keys = Object.keys(entry).filter((k) => k !== 'id');
        if (keys.some((k) => k !== 'controls')) {
          errors.push(`users.${entry.id} only controls are writable`);
          continue;
        }
        const controls = section(`users.${entry.id}.controls`,
          SETTINGS_SCHEMA.userControls, entry.controls ?? {});
        if (controls) patch.users.push({ id: String(entry.id), controls });
      }
    } else if (name === 'features') {
      if (!isObj(value)) { errors.push('features must be an object'); continue; }
      const out = {};
      for (const [key, v] of Object.entries(value)) {
        if (key === 'ragebait') {
          const clean = section('features.ragebait', SETTINGS_SCHEMA.ragebait, v);
          if (clean) out.ragebait = clean;
        } else if (key === 'religionHelp') {
          const r = vBool(v);
          if (r.ok) out.religionHelp = r.value;
          else errors.push('features.religionHelp has an invalid value');
        } else if (key === 'ai') {
          const clean = section('features.ai', SETTINGS_SCHEMA.ai, v);
          if (clean) out.ai = clean;
        } else if (key === 'receipts') {
          const clean = section('features.receipts', SETTINGS_SCHEMA.receipts, v);
          if (clean) out.receipts = clean;
        } else {
          errors.push(`features.${key} is not a dashboard setting`);
        }
      }
      patch.features = out;
    } else if (name === 'receipts') {
      const out = section('receipts', SETTINGS_SCHEMA.receipts, value);
      if (out) patch.receipts = out;
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, patch };
}

// --- read sanitizer ---------------------------------------------------
// The adapter may hand back raw store/state slices. Only allowlisted
// fields survive; secret-shaped keys are dropped at every depth as
// a second line of defense.

const cleanString = (v, max = 120) => (typeof v === 'string' && v.trim()
  ? v.trim().slice(0, max) : null);
const cleanPrimitive = (v) => {
  if (typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') return v.slice(0, 200);
  return undefined;
};
const cleanCount = (v, max = 100_000_000) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0
    ? Math.min(max, Math.floor(n)) : null;
};
// Avatar/icon URLs: https on Discord's CDN only, nothing else.
const cleanHostUrl = (v, hosts, max = 500) => {
  if (typeof v !== 'string' || v.length > max) return null;
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:' || !hosts.has(url.hostname)
      || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
};
const cleanCdnUrl = (v) => cleanHostUrl(v, CDN_HOSTS);
// Invite/profile links: only Discord's own OAuth2 authorize and
// user profile shapes survive — nothing else can ride along.
const cleanInviteUrl = (v) => {
  if (typeof v !== 'string' || v.length > 500) return null;
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:' || url.hostname !== 'discord.com'
      || url.pathname !== '/oauth2/authorize'
      || !DISCORD_ID_RE.test(url.searchParams.get('client_id') ?? '')
      || !/^\d+$/.test(url.searchParams.get('permissions') ?? '')) {
      return null;
    }
    return url.href;
  } catch { return null; }
};
const cleanProfileUrl = (v) => {
  if (typeof v !== 'string' || v.length > 200) return null;
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:' || url.hostname !== 'discord.com'
      || !/^\/users\/\d{5,25}$/.test(url.pathname)) return null;
    return url.href;
  } catch { return null; }
};
// Feed media URLs: https on the media allowlist only, else dropped.
const cleanMediaUrl = (v) => cleanHostUrl(v, MEDIA_HOSTS, 1000);
const cleanDim = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 && n <= 20_000 ? n : null;
};
const CHANNEL_TYPES = {
  0: 'text', 1: 'dm', 2: 'voice', 3: 'group-dm', 4: 'category',
  5: 'announcement', 10: 'announcement-thread', 11: 'public-thread',
  12: 'private-thread', 13: 'stage', 14: 'directory', 15: 'forum',
  16: 'media'
};
const cleanChannelType = (v) => {
  if (typeof v === 'number') return CHANNEL_TYPES[v] ?? null;
  if (typeof v !== 'string') return null;
  const type = v.trim().toLowerCase().slice(0, 24);
  return /^[a-z][a-z-]*$/.test(type) ? type : null;
};
// Trait values: 0..1, with >1 read as a percentage (personality.js
// convention). Garbage becomes null so the UI can hide the bar.
const cleanTrait = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(Math.min(1, n > 1 ? n / 100 : n) * 1000) / 1000;
};

// Deep-copy a value keeping only primitives, capped strings and
// id lists; secret-shaped keys drop at every depth. Used for group
// settings passthrough and action results.
function sanitizePrimitives(value, depth = 0) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return redactSafe(value);
  if (depth >= 4) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 100)
      .map((v) => sanitizePrimitives(v, depth + 1))
      .filter((v) => v !== undefined);
  }
  if (isObj(value)) {
    const out = {};
    for (const [key, v] of Object.entries(value).slice(0, 60)) {
      if (SECRET_KEY_RE.test(key)) continue;
      const clean = sanitizePrimitives(v, depth + 1);
      if (clean !== undefined) out[key.slice(0, 60)] = clean;
    }
    return out;
  }
  return undefined;
}
// Defined below with the log sanitizer; hoisted function decl.
function redactSafe(v, max = 1000) {
  return String(v)
    .replace(/[\w-]{24,}\.[\w-]{6,}\.[\w-]{27,}/g, '[redacted]')
    .replace(/\b(sk|gsk|ghp|xox[bap])[-_][\w-]{10,}|\bAIza[\w-]{10,}|\bAQ\.[\w-]{10,}/g, '[redacted]')
    .slice(0, max);
}

function sanitizeSection(schema, value) {
  const out = {};
  if (!isObj(value)) return out;
  for (const [key, validate] of Object.entries(schema)) {
    if (value[key] === undefined) continue;
    const r = validate(value[key]);
    if (r.ok) out[key] = r.value;
  }
  return out;
}

function sanitizeStatus(value) {
  const out = {};
  if (!isObj(value)) return out;
  for (const [key, v] of Object.entries(value).slice(0, 40)) {
    if (SECRET_KEY_RE.test(key)) continue;
    const clean = cleanPrimitive(v);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function sanitizePersonality(value) {
  if (!isObj(value)) return null;
  const archetype = ARCHETYPE_IDS.includes(value.archetype)
    ? value.archetype : null;
  const known = ARCHETYPES.find((a) => a.id === archetype);
  return {
    archetype,
    archetypeLabel: cleanString(value.archetypeLabel, 60)
      ?? known?.label ?? null,
    dialect: DIALECT_IDS.includes(value.dialect) ? value.dialect : null,
    humor: cleanString(value.humor, 40),
    typing: cleanString(value.typing, 40),
    warmth: cleanString(value.warmth, 40),
    chaos: cleanString(value.chaos, 40),
    mean: cleanTrait(value.mean),
    energy: cleanTrait(value.energy)
  };
}

export function sanitizeSettings(raw) {
  const src = isObj(raw) ? raw : {};
  const out = {
    categories: DASHBOARD_CATEGORIES.map(([id, label, description]) =>
      ({ id, label, description })),
    options: {
      archetypes: ARCHETYPES.map((a) => ({
        id: a.id, label: a.label, blurb: a.blurb
      })),
      dialects: DIALECT_IDS.map((id) => ({
        id, label: DIALECTS[id]?.label ?? id
      }))
    },
    meta: {
      version: cleanString(isObj(src.meta) ? src.meta.version : null, 32),
      uptimeSec: cleanCount(isObj(src.meta) ? src.meta.uptimeSec : null,
        10 * 365 * 24 * 3600)
    },
    global: sanitizeSection(SETTINGS_SCHEMA.global, src.global),
    automation: sanitizeSection(SETTINGS_SCHEMA.automation, src.automation),
    systems: sanitizeSection(SETTINGS_SCHEMA.systems, src.systems),
    servers: [],
    channels: {},
    guilds: {},
    bots: [],
    users: [],
    groups: [],
    presets: [],
    backups: [],
    alerts: { enabled: null },
    doctor: { lines: [] },
    trends: [],
    slangCandidates: [],
    quiet: false,
    takeover: [],
    invites: {
      owner: null,
      mother: {
        clientId: null, name: 'mother', username: null,
        avatarUrl: null, online: false, inviteUrl: null,
        permissions: []
      },
      army: [], armyPermissions: []
    },
    whitelist: {
      config: { instantLeave: true, autoLeave: false, graceHours: 24 },
      migratedAt: null,
      summary: { approved: 0, pending: 0, denied: 0 },
      servers: [], audit: []
    },
    migration: { configs: [], jobs: [], defaultMessage: null,
      dmIntervalMs: 1200 },
    features: {
      ragebait: { enabled: true, rate: 1 },
      religionHelp: null,
      receipts: { people: 0, entries: 0 },
      ai: { mode: 'off', auto: false, configured: false,
        providers: [], remaining: null, lines: [],
        shareAiKey: false, guildKeys: [] }
    },
    stats: {
      repliesToday: null, crashoutsToday: null,
      vcJoinsToday: null, errorsToday: null
    },
    status: sanitizeStatus(src.status)
  };
  if (Array.isArray(src.servers)) {
    for (const server of src.servers.slice(0, 50)) {
      if (!isObj(server) || !DISCORD_ID_RE.test(String(server.id ?? ''))) {
        continue;
      }
      const channels = [];
      if (Array.isArray(server.channels)) {
        for (const channel of server.channels.slice(0, 500)) {
          if (!isObj(channel)
            || !DISCORD_ID_RE.test(String(channel.id ?? ''))) continue;
          channels.push({
            id: String(channel.id),
            name: cleanString(channel.name, 100) ?? 'channel',
            type: cleanChannelType(channel.type),
            parentName: cleanString(channel.parentName, 100),
            voiceMembers: (Array.isArray(channel.voiceMembers)
              ? channel.voiceMembers : []).slice(0, 100)
              .filter((m) => isObj(m)
                && DISCORD_ID_RE.test(String(m.id ?? '')))
              .map((m) => ({
                id: String(m.id),
                name: cleanString(m.name, 80) ?? 'someone',
                avatarUrl: cleanCdnUrl(m.avatarUrl),
                bot: Boolean(m.bot),
                selfMute: Boolean(m.selfMute),
                selfDeaf: Boolean(m.selfDeaf),
                serverMute: Boolean(m.serverMute),
                serverDeaf: Boolean(m.serverDeaf)
              }))
          });
        }
      }
      out.servers.push({
        id: String(server.id),
        name: cleanString(server.name, 100) ?? 'Server',
        iconUrl: cleanCdnUrl(server.iconUrl),
        memberCount: cleanCount(server.memberCount),
        ownerId: DISCORD_ID_RE.test(String(server.ownerId ?? ''))
          ? String(server.ownerId) : null,
        ownerName: cleanString(server.ownerName, 80),
        motherPresent: server.motherPresent !== false,
        botsPresent: (Array.isArray(server.botsPresent)
          ? server.botsPresent : [])
          .map((b) => cleanString(b, 64)).filter(Boolean).slice(0, 50),
        botIdsPresent: (Array.isArray(server.botIdsPresent)
          ? server.botIdsPresent : [])
          .map((b) => String(b))
          .filter((b) => BOT_ID_RE.test(b)).slice(0, 50),
        channels
      });
    }
  }
  if (isObj(src.channels)) {
    for (const [id, channel] of Object.entries(src.channels).slice(0, 500)) {
      if (!DISCORD_ID_RE.test(id) || !isObj(channel)) continue;
      out.channels[id] = {
        ...sanitizeSection(SETTINGS_SCHEMA.channel, channel),
        name: cleanString(channel.name, 100),
        guildId: DISCORD_ID_RE.test(String(channel.guildId ?? ''))
          ? String(channel.guildId) : null,
        guildName: cleanString(channel.guildName, 100),
        type: cleanChannelType(channel.type),
        blacklisted: Boolean(channel.blacklisted)
      };
    }
  }
  if (isObj(src.guilds)) {
    for (const [id, guild] of Object.entries(src.guilds).slice(0, 50)) {
      if (!DISCORD_ID_RE.test(id) || !isObj(guild)) continue;
      const vcAuto = sanitizeSection(SETTINGS_SCHEMA.vcAuto, guild.vcAuto);
      const access = sanitizeSection(
        SETTINGS_SCHEMA.channelAccess, guild.channelAccess);
      out.guilds[id] = {
        name: cleanString(guild.name, 100),
        iconUrl: cleanCdnUrl(guild.iconUrl),
        welcome: {
          enabled: true, channelId: null,
          ...sanitizeSection(SETTINGS_SCHEMA.welcome, guild.welcome)
        },
        vcAuto: { enabled: true, minHumans: 1, maxBots: 3, ...vcAuto },
        channelAccess: {
          mode: 'all', text: [], voice: [], blacklist: [], ...access
        },
        jtc: isObj(guild.jtc)
          ? {
            channelId: null, min: 3, max: 5, groupName: null,
            ...sanitizeSection(SETTINGS_SCHEMA.jtc, guild.jtc)
          }
          : null
      };
    }
  }
  if (Array.isArray(src.bots)) {
    for (const bot of src.bots.slice(0, 100)) {
      if (!isObj(bot) || !BOT_ID_RE.test(String(bot.id ?? ''))) continue;
      out.bots.push({
        id: String(bot.id),
        label: cleanString(bot.label) ?? String(bot.id),
        displayName: cleanString(bot.displayName),
        username: cleanString(bot.username, 64),
        avatarUrl: cleanCdnUrl(bot.avatarUrl),
        enabled: bot.enabled !== false,
        listener: Boolean(bot.listener),
        // Schedule may arrive as stored object or canonical string.
        schedule: bot.schedule == null ? null
          : formatSchedule(bot.schedule),
        pitch: Number.isFinite(Number(bot.pitch))
          ? Math.min(2, Math.max(0.5, Number(bot.pitch))) : null,
        voiceRate: bot.voiceRate != null
          && Number.isFinite(Number(bot.voiceRate))
          ? Math.min(1.25, Math.max(0.7, Number(bot.voiceRate))) : null,
        online: Boolean(bot.online),
        guildIds: (Array.isArray(bot.guildIds) ? bot.guildIds : [])
          .map((g) => String(g))
          .filter((g) => DISCORD_ID_RE.test(g)).slice(0, 50),
        scopeGuildId: DISCORD_ID_RE.test(String(bot.scopeGuildId ?? ''))
          ? String(bot.scopeGuildId) : null,
        asleep: Boolean(bot.asleep),
        inVoice: Boolean(bot.inVoice),
        voiceChannelId: DISCORD_ID_RE.test(
          String(bot.voiceChannelId ?? ''))
          ? String(bot.voiceChannelId) : null,
        voiceGuildId: DISCORD_ID_RE.test(String(bot.voiceGuildId ?? ''))
          ? String(bot.voiceGuildId) : null,
        voiceMuted: Boolean(bot.voiceMuted),
        voiceDeafened: Boolean(bot.voiceDeafened),
        voiceStates: (Array.isArray(bot.voiceStates)
          ? bot.voiceStates : []).slice(0, 50)
          .filter((x) => x && typeof x === 'object')
          .map((x) => ({
            channelId: DISCORD_ID_RE.test(String(x.channelId ?? ''))
              ? String(x.channelId) : null,
            guildId: DISCORD_ID_RE.test(String(x.guildId ?? ''))
              ? String(x.guildId) : null,
            muted: Boolean(x.muted),
            deafened: Boolean(x.deafened)
          }))
          .filter((x) => x.channelId && x.guildId),
        personality: sanitizePersonality(bot.personality)
      });
    }
  }
  const groupList = Array.isArray(src.groups)
    ? src.groups
    : isObj(src.groups) ? Object.values(src.groups) : [];
  for (const group of groupList.slice(0, 50)) {
    if (!isObj(group)) continue;
    const settings = isObj(group.settings) ? group.settings : {};
    const cleanSettings = sanitizePrimitives(settings) ?? {};
    out.groups.push({
      name: cleanString(group.name) ?? 'group',
      leaderId: BOT_ID_RE.test(String(group.leaderId ?? ''))
        ? String(group.leaderId) : null,
      memberIds: (Array.isArray(group.memberIds) ? group.memberIds : [])
        .map(String).filter((id) => BOT_ID_RE.test(id)).slice(0, 100),
      guildId: DISCORD_ID_RE.test(String(group.guildId ?? ''))
        ? String(group.guildId) : null,
      settings: {
        ...cleanSettings,
        vibe: ['chill', 'normal', 'chaotic'].includes(settings.vibe)
          ? settings.vibe : null,
        niche: cleanString(settings.niche, 40),
        sleepExempt: Boolean(settings.sleepExempt)
      },
      automation: sanitizePrimitives(
        isObj(group.automation) ? group.automation : {}) ?? {}
    });
  }
  if (Array.isArray(src.presets)) {
    for (const preset of src.presets.slice(0, 100)) {
      const name = cleanString(
        typeof preset === 'string' ? preset : preset?.name, 60);
      if (!name) continue;
      out.presets.push({
        name,
        builtin: typeof preset === 'string'
          ? false : Boolean(preset.builtin ?? preset.custom === false)
      });
    }
  }
  if (Array.isArray(src.users)) {
    for (const user of src.users.slice(0, 500)) {
      if (!isObj(user) || !DISCORD_ID_RE.test(String(user.id ?? ''))) {
        continue;
      }
      const controls = isObj(user.controls) ? user.controls : {};
      const userStats = isObj(user.stats) ? user.stats : {};
      const sensitivity = Number(controls.ragebaitSensitivity);
      out.users.push({
        id: String(user.id),
        name: cleanString(user.name, 80) ?? 'someone',
        guildIds: (Array.isArray(user.guildIds) ? user.guildIds : [])
          .map((g) => String(g))
          .filter((g) => DISCORD_ID_RE.test(g)).slice(0, 50),
        avatarUrl: cleanCdnUrl(user.avatarUrl),
        familiarity: typeof user.familiarity === 'string'
          ? cleanString(user.familiarity, 40)
          : cleanCount(user.familiarity),
        receipts: cleanCount(user.receipts) ?? 0,
        anger: cleanCount(user.anger, 1000) ?? 0,
        grudge: Boolean(user.grudge),
        lastSeenAt: typeof user.lastSeenAt === 'number'
          && Number.isFinite(user.lastSeenAt)
          ? new Date(user.lastSeenAt).toISOString()
          : cleanString(user.lastSeenAt, 40),
        stats: {
          roasted: cleanCount(userStats.roasted) ?? 0,
          crashoutsCaused: cleanCount(userStats.crashoutsCaused) ?? 0,
          glazing: cleanCount(userStats.glazing) ?? 0
        },
        controls: {
          favorite: Boolean(controls.favorite),
          target: Boolean(controls.target),
          ignore: Boolean(controls.ignore),
          ragebaitSensitivity: Number.isFinite(sensitivity)
            ? Math.min(3, Math.max(0.1, sensitivity)) : 1,
          welcomeBack: controls.welcomeBack !== false,
          repeatMe: controls.repeatMe !== false,
          nickname: cleanString(controls.nickname, 32)
        }
      });
    }
  }
  if (Array.isArray(src.backups)) {
    for (const backup of src.backups.slice(0, 50)) {
      if (!isObj(backup)) continue;
      const id = cleanString(backup.id, 80);
      if (!id || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) continue;
      out.backups.push({
        id,
        at: typeof backup.at === 'number' && Number.isFinite(backup.at)
          ? new Date(backup.at).toISOString()
          : typeof backup.createdAt === 'number'
            && Number.isFinite(backup.createdAt)
            ? new Date(backup.createdAt).toISOString()
            : cleanString(backup.at ?? backup.createdAt, 40),
        size: cleanCount(backup.size, 10_000_000_000),
        label: cleanString(backup.label, 60)
      });
    }
  }
  if (isObj(src.alerts) && typeof src.alerts.enabled === 'boolean') {
    out.alerts.enabled = src.alerts.enabled;
  }
  if (isObj(src.doctor) && Array.isArray(src.doctor.lines)) {
    out.doctor.lines = src.doctor.lines
      .map((line) => (typeof line === 'string'
        ? redactSafe(line).slice(0, 300) : null))
      .filter(Boolean).slice(0, 60);
  }
  const cleanStringList = (list, max, cap) => (Array.isArray(list)
    ? list.map((v) => cleanString(
      typeof v === 'string' ? v : v?.phrase ?? v?.name ?? v?.text, cap))
      .filter(Boolean).slice(0, max)
    : []);
  out.trends = cleanStringList(src.trends, 50, 120);
  out.slangCandidates = cleanStringList(src.slangCandidates, 100, 80);
  out.quiet = src.quiet === true;
  if (Array.isArray(src.takeover)) {
    for (const session of src.takeover.slice(0, 50)) {
      if (!isObj(session)
        || !BOT_ID_RE.test(String(session.botId ?? ''))
        || !DISCORD_ID_RE.test(String(session.channelId ?? ''))) continue;
      out.takeover.push({
        botId: String(session.botId),
        channelId: String(session.channelId),
        guildId: DISCORD_ID_RE.test(String(session.guildId ?? ''))
          ? String(session.guildId) : null,
        startedAt: cleanCount(session.startedAt, 4_102_444_800_000),
        expiresAt: cleanCount(session.expiresAt, 4_102_444_800_000),
        sends: cleanCount(session.sends) ?? 0
      });
    }
  }
  if (isObj(src.invites)) {
    const inv = src.invites;
    const cleanPerms = (list) => (Array.isArray(list) ? list : [])
      .slice(0, 30).filter(isObj)
      .map((p) => ({
        name: cleanString(p.name, 40) ?? 'permission',
        why: cleanString(p.why, 200)
      }));
    if (isObj(inv.owner)
      && DISCORD_ID_RE.test(String(inv.owner.id ?? ''))) {
      out.invites.owner = {
        id: String(inv.owner.id),
        username: cleanString(inv.owner.username, 64),
        avatarUrl: cleanCdnUrl(inv.owner.avatarUrl),
        profileUrl: cleanProfileUrl(inv.owner.profileUrl)
      };
    }
    if (isObj(inv.mother)) {
      out.invites.mother = {
        clientId: DISCORD_ID_RE.test(String(inv.mother.clientId ?? ''))
          ? String(inv.mother.clientId) : null,
        name: cleanString(inv.mother.name, 80) ?? 'mother',
        username: cleanString(inv.mother.username, 64),
        avatarUrl: cleanCdnUrl(inv.mother.avatarUrl),
        online: inv.mother.online === true,
        inviteUrl: cleanInviteUrl(inv.mother.inviteUrl),
        permissions: cleanPerms(inv.mother.permissions)
      };
    }
    out.invites.army = (Array.isArray(inv.army) ? inv.army : [])
      .slice(0, 100).filter(isObj)
      .filter((b) => BOT_ID_RE.test(String(b.botId ?? '')))
      .map((b) => ({
        botId: String(b.botId),
        label: cleanString(b.label, 80) ?? String(b.botId),
        displayName: cleanString(b.displayName, 80),
        username: cleanString(b.username, 64),
        avatarUrl: cleanCdnUrl(b.avatarUrl),
        clientId: DISCORD_ID_RE.test(String(b.clientId ?? ''))
          ? String(b.clientId) : null,
        online: b.online === true,
        inviteUrl: cleanInviteUrl(b.inviteUrl)
      }));
    out.invites.armyPermissions = cleanPerms(inv.armyPermissions);
  }
  if (isObj(src.whitelist)) {
    const wl = src.whitelist;
    out.whitelist.config = {
      instantLeave: true, autoLeave: false, graceHours: 24,
      ...sanitizeSection(SETTINGS_SCHEMA.whitelistConfig, wl.config)
    };
    out.whitelist.migratedAt = cleanCount(wl.migratedAt,
      4_102_444_800_000);
    if (isObj(wl.summary)) {
      out.whitelist.summary = {
        approved: cleanCount(wl.summary.approved) ?? 0,
        pending: cleanCount(wl.summary.pending) ?? 0,
        denied: cleanCount(wl.summary.denied) ?? 0
      };
    }
    out.whitelist.servers = (Array.isArray(wl.servers) ? wl.servers : [])
      .slice(0, 100).filter(isObj)
      .filter((s) => DISCORD_ID_RE.test(String(s.guildId ?? '')))
      .map((s) => ({
        guildId: String(s.guildId),
        name: cleanString(s.name, 100),
        iconUrl: cleanCdnUrl(s.iconUrl),
        memberCount: cleanCount(s.memberCount),
        ownerId: DISCORD_ID_RE.test(String(s.ownerId ?? ''))
          ? String(s.ownerId) : null,
        ownerName: cleanString(s.ownerName, 80),
        motherPresent: s.motherPresent === true,
        botsPresent: (Array.isArray(s.botsPresent) ? s.botsPresent : [])
          .map((b) => cleanString(b, 64)).filter(Boolean).slice(0, 50),
        present: s.present === true,
        status: ['approved', 'pending', 'denied', 'unknown']
          .includes(s.status) ? s.status : 'unknown',
        at: cleanCount(s.at, 4_102_444_800_000),
        by: cleanString(s.by, 64),
        leftAt: cleanCount(s.leftAt, 4_102_444_800_000),
        joins: cleanCount(s.joins) ?? 0,
        lastJoinAt: cleanCount(s.lastJoinAt, 4_102_444_800_000)
      }));
    out.whitelist.audit = (Array.isArray(wl.audit) ? wl.audit : [])
      .slice(0, 50).filter(isObj)
      .filter((e) => DISCORD_ID_RE.test(String(e.guildId ?? '')))
      .map((e) => ({
        at: cleanCount(e.at, 4_102_444_800_000),
        guildId: String(e.guildId),
        action: cleanString(e.action, 32) ?? 'change',
        by: cleanString(e.by, 64),
        name: cleanString(e.name, 100)
      }));
  }
  if (isObj(src.migration)) {
    const mig = src.migration;
    out.migration.defaultMessage = typeof mig.defaultMessage
      === 'string' ? redactSafe(mig.defaultMessage, 500) : null;
    out.migration.dmIntervalMs = cleanCount(mig.dmIntervalMs,
      60_000) ?? 1200;
    const inviteOf = (v) => (typeof v === 'string'
      && /^https:\/\/discord\.gg\/[A-Za-z0-9-]{2,64}$/.test(v)
      ? v : null);
    out.migration.configs = (Array.isArray(mig.configs)
      ? mig.configs : []).slice(0, 50).filter(isObj)
      .filter((c) => DISCORD_ID_RE.test(String(c.guildId ?? '')))
      .map((c) => ({
        guildId: String(c.guildId),
        guildName: cleanString(c.guildName, 100),
        inviteUrl: inviteOf(c.inviteUrl),
        targetGuildId: DISCORD_ID_RE.test(
          String(c.targetGuildId ?? ''))
          ? String(c.targetGuildId) : null,
        targetGuildName: cleanString(c.targetGuildName, 100),
        message: typeof c.message === 'string'
          ? redactSafe(c.message, 500) : null,
        updatedAt: cleanCount(c.updatedAt, 4_102_444_800_000)
      }));
    const countKeys = ['total', 'humans', 'bots', 'admins', 'owner',
      'dmTargets', 'sent', 'failed', 'skipped', 'pending',
      'wouldDm', 'processed', 'percent'];
    out.migration.jobs = (Array.isArray(mig.jobs) ? mig.jobs : [])
      .slice(0, 12).filter(isObj)
      .filter((j) => /^[A-Za-z0-9_-]{1,64}$/.test(String(j.id ?? ''))
        && DISCORD_ID_RE.test(String(j.oldGuildId ?? '')))
      .map((j) => ({
        id: String(j.id),
        status: ['running', 'paused', 'stopped', 'done',
          'dry-run', 'failed'].includes(j.status)
          ? j.status : 'paused',
        dryRun: j.dryRun === true,
        oldGuildId: String(j.oldGuildId),
        oldGuildName: cleanString(j.oldGuildName, 100),
        inviteUrl: inviteOf(j.inviteUrl),
        targetGuildId: DISCORD_ID_RE.test(
          String(j.targetGuildId ?? ''))
          ? String(j.targetGuildId) : null,
        targetGuildName: cleanString(j.targetGuildName, 100),
        targetApprovedAt: cleanCount(j.targetApprovedAt,
          4_102_444_800_000),
        targetApprovedGuildId: DISCORD_ID_RE.test(
          String(j.targetApprovedGuildId ?? ''))
          ? String(j.targetApprovedGuildId) : null,
        targetPending: j.targetPending === true,
        message: typeof j.message === 'string'
          ? redactSafe(j.message, 500) : null,
        workerCount: cleanCount(j.workerCount) ?? 0,
        etaSec: cleanCount(j.etaSec) ?? 0,
        createdAt: cleanCount(j.createdAt, 4_102_444_800_000),
        updatedAt: cleanCount(j.updatedAt, 4_102_444_800_000),
        finishedAt: cleanCount(j.finishedAt, 4_102_444_800_000),
        counts: Object.fromEntries(countKeys.map((k) => [
          k, cleanCount(isObj(j.counts) ? j.counts[k] : null) ?? 0
        ])),
        log: (Array.isArray(j.log) ? j.log : []).slice(-60)
          .filter(isObj).map((l) => ({
            at: cleanCount(l.at, 4_102_444_800_000),
            kind: cleanString(l.kind, 40) ?? 'info',
            detail: typeof l.detail === 'string'
              ? redactSafe(l.detail, 300) : ''
          })),
        dmLog: (Array.isArray(j.dmLog) ? j.dmLog : [])
          .slice(0, 200).filter(isObj).map((e) => ({
            name: cleanString(e.name, 80) ?? 'member',
            bot: e.bot === true, admin: e.admin === true,
            owner: e.owner === true,
            dmStatus: ['sent', 'skipped', 'failed', 'would-dm']
              .includes(e.dmStatus) ? e.dmStatus : 'skipped',
            skipReason: cleanString(e.skipReason, 40),
            workerLabel: cleanString(e.workerLabel, 64),
            dmError: typeof e.dmError === 'string'
              ? redactSafe(e.dmError, 200) : null,
            dmAt: cleanCount(e.dmAt, 4_102_444_800_000)
          }))
      }));
  }
  if (isObj(src.features)) {
    const f = src.features;
    if (isObj(f.ragebait)) {
      const clean = sanitizeSection(SETTINGS_SCHEMA.ragebait, f.ragebait);
      out.features.ragebait = { ...out.features.ragebait, ...clean };
    }
    if (typeof f.religionHelp === 'boolean') {
      out.features.religionHelp = f.religionHelp;
    }
    if (isObj(f.receipts)) {
      out.features.receipts = {
        people: cleanCount(f.receipts.people) ?? 0,
        entries: cleanCount(f.receipts.entries) ?? 0
      };
    }
    if (isObj(f.ai)) {
      out.features.ai = {
        mode: f.ai.mode === 'free' ? 'free' : 'off',
        auto: f.ai.auto === true,
        configured: f.ai.configured === true,
        remaining: cleanCount(f.ai.remaining),
        providers: (Array.isArray(f.ai.providers) ? f.ai.providers : [])
          .slice(0, 20).filter(isObj).map((r) => ({
            provider: cleanString(r.provider, 40) ?? 'provider',
            model: cleanString(r.model, 80) ?? 'model',
            used: cleanCount(r.used) ?? 0,
            attempts: cleanCount(r.attempts) ?? cleanCount(r.used) ?? 0,
            failed: cleanCount(r.failed) ?? 0,
            budget: cleanCount(r.budget) ?? 0,
            exhausted: r.exhausted === true,
            lastError: isObj(r.lastError) ? {
              status: cleanCount(r.lastError.status, 999),
              type: cleanString(r.lastError.type, 40),
              message: typeof r.lastError.message === 'string'
                ? redactSafe(r.lastError.message).slice(0, 200) : null
            } : null
          })),
        lines: (Array.isArray(f.ai.lines) ? f.ai.lines : [])
          .map((l) => (typeof l === 'string'
            ? redactSafe(l).slice(0, 300) : null))
          .filter(Boolean).slice(0, 6),
        // Share toggle: explicit true only (default OFF).
        shareAiKey: f.ai.shareAiKey === true,
        // Per-server key status: set-or-not booleans ONLY. Any
        // key-shaped field the adapter might hand back is dropped
        // here by construction (allowlisted fields only).
        guildKeys: (Array.isArray(f.ai.guildKeys) ? f.ai.guildKeys : [])
          .slice(0, 100).filter(isObj)
          .filter((r) => DISCORD_ID_RE.test(String(r.guildId ?? '')))
          .map((r) => ({
            guildId: String(r.guildId),
            name: cleanString(r.name, 100),
            groq: r.groq === true,
            gemini: r.gemini === true,
            updatedAt: cleanCount(r.updatedAt, 4_102_444_800_000)
          }))
      };
    }
  }
  if (isObj(src.stats)) {
    for (const key of Object.keys(out.stats)) {
      out.stats[key] = cleanCount(src.stats[key]);
    }
  }
  return out;
}

// --- log sanitizer ----------------------------------------------------
// Entries are rebuilt field by field; secret-shaped keys never
// survive, and token-shaped substrings inside free text are
// redacted even if the adapter forgot to.

const redactText = (v, max) => String(v)
  .replace(/[\w-]{24,}\.[\w-]{6,}\.[\w-]{27,}/g, '[redacted]')
  .replace(/\b(sk|gsk|ghp|xox[bap])[-_][\w-]{10,}|\bAIza[\w-]{10,}|\bAQ\.[\w-]{10,}/g, '[redacted]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
  .replace(/\b\d{17,19}\b/g, (m) => `${m.slice(0, 4)}\u2026${m.slice(-2)}`)
  .slice(0, max);

export function sanitizeLogs(raw, { level = null, n = 100 } = {}) {
  const list = Array.isArray(raw) ? raw
    : Array.isArray(raw?.logs) ? raw.logs : [];
  const out = [];
  for (const entry of list.slice(-500)) {
    if (!isObj(entry)) continue;
    const entryLevel = LOG_LEVELS.includes(entry.level)
      ? entry.level : 'info';
    if (level && entryLevel !== level) continue;
    const at = typeof entry.at === 'number' && Number.isFinite(entry.at)
      ? new Date(entry.at).toISOString()
      : cleanString(entry.at, 40);
    const detail = entry.detail == null ? null
      : redactText(entry.detail, 500).trim() || null;
    out.push({
      at,
      level: entryLevel,
      kind: entry.kind == null ? 'event' : redactText(entry.kind, 80),
      bot: entry.bot == null ? null : redactText(entry.bot, 80),
      guildId: DISCORD_ID_RE.test(String(entry.guildId ?? ''))
        ? String(entry.guildId) : null,
      detail
    });
  }
  const cap = Math.min(200, Math.max(1, Math.floor(Number(n)) || 100));
  return out.slice(-cap);
}

// --- actions ----------------------------------------------------------
// POST /api/action allowlist. Each action declares its params:
//   id    Discord snowflake (channel/guild/user)
//   bot   bot record id        name  capped plain string
//   text  capped free text     url   https URL
//   token Discord bot token shape (never echoed or logged)
//   bool / int / backup (backup id) / preset / group / phrase
// Unknown params are rejected, missing required ones too, so the
// adapter only ever sees clean, complete input.

const ACTION_PARAMS = {
  quiet: {},
  wakeAll: {},
  convo: { channelId: 'id', topic: 'text?' },
  stopConvo: { channelId: 'id' },
  summon: { channelId: 'id', botId: 'bot?' },
  say: { channelId: 'id', botId: 'bot', text: 'text' },
  pack: { channelId: 'id', userId: 'id' },
  userDebate: { channelId: 'id', userId: 'id', topic: 'text?' },
  userHype: { channelId: 'id', userId: 'id' },
  userCompliment: { channelId: 'id', userId: 'id' },
  backupNow: {},
  restoreBackup: { backupId: 'backup' },
  alertsTest: {},
  aiTest: {},
  alertsToggle: { enabled: 'bool?' },
  renameBot: { botId: 'bot', name: 'name' },
  pfpBot: { botId: 'bot', url: 'url' },
  addBot: { label: 'name', token: 'token' },
  removeBot: { botId: 'bot' },
  applyPreset: { name: 'preset' },
  groupCreate: { name: 'group', memberIds: 'bots?' },
  groupDelete: { name: 'group' },
  groupLeader: { name: 'group', botId: 'bot' },
  groupMember: { name: 'group', botId: 'bot', add: 'bool' },
  trendAdd: { text: 'phrase' },
  trendRemove: { text: 'phrase' },
  slangApprove: { phrase: 'phrase' },
  slangReject: { phrase: 'phrase' },
  memoryView: { userId: 'id' },
  receiptsView: { userId: 'id' },
  forgetUser: { userId: 'id' },
  whitelistApprove: { guildId: 'id' },
  whitelistDeny: { guildId: 'id' },
  whitelistRemove: { guildId: 'id' },
  // Server migration (invite-DM campaign, no kicks):
  // setinvite/setmessage persist per-guild config; preview and
  // dry-run start send nothing; a real start needs confirmName
  // = exact old server name (verified server-side).
  migrationSetInvite: { guildId: 'id', invite: 'invite' },
  migrationSetMessage: { guildId: 'id', message: 'longtext' },
  migrationPreview: {
    guildId: 'id', invite: 'invite?', message: 'longtext?'
  },
  migrationStart: {
    guildId: 'id', invite: 'invite?', message: 'longtext?',
    dryRun: 'bool?', confirmName: 'guildname?'
  },
  migrationPause: { jobId: 'bot' },
  migrationResume: { jobId: 'bot' },
  migrationStop: { jobId: 'bot' },
  migrationStatus: { jobId: 'bot?' },
  migrationApproveTarget: { jobId: 'bot', guildId: 'id' },
  takeoverStart: { botId: 'bot', channelId: 'id' },
  takeoverRelease: { botId: 'bot', channelId: 'id' },
  takeoverFeed: { botId: 'bot', channelId: 'id' },
  takeoverSend: {
    botId: 'bot', channelId: 'id', text: 'longtext', replyToId: 'id?'
  },
  takeoverTyping: { botId: 'bot', channelId: 'id' },
  takeoverReact: {
    botId: 'bot', channelId: 'id', messageId: 'id', emoji: 'emoji'
  },
  takeoverDelete: { botId: 'bot', channelId: 'id', messageId: 'id' },
  // Compose @/# autocomplete: member + channel picker search.
  mentionSearch: { guildId: 'id?', channelId: 'id?', query: 'phrase?' },
  // Live Chat stream: no params = every server/channel combined.
  liveFeed: { guildId: 'id?', channelId: 'id?' },
  // Voice control: pick bots explicitly, a group, or neither
  // (= every army bot in that server).
  vcJoin: { guildId: 'id', channelId: 'id', botIds: 'bots?', group: 'group?' },
  vcLeave: { guildId: 'id', botIds: 'bots?', group: 'group?' },
  vcState: {
    guildId: 'id', botIds: 'bots?', group: 'group?',
    muted: 'bool?', deafened: 'bool?'
  },
  vcSpeak: {
    guildId: 'id', channelId: 'id', botId: 'bot', text: 'phrase?'
  },
  // Commands page: one owner command line, run as the owner in
  // the selected server/channel. Dangerous lines need confirmed.
  runCommand: {
    command: 'command', guildId: 'id?', channelId: 'id?',
    confirmed: 'bool?'
  },
  tokenBulk: { tokens: 'tokens' }
};
export const DASHBOARD_ACTIONS = Object.freeze(Object.keys(ACTION_PARAMS));

// Discord bot token: three dot-separated base64url-ish segments.
// Shape check only — the value is passed to the adapter untouched
// and never appears in any response or log line from here.
const BOT_TOKEN_RE = /^[A-Za-z0-9_-]{20,40}\.[A-Za-z0-9_-]{5,10}\.[A-Za-z0-9_-]{20,60}$/;
const BACKUP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const paramValidators = {
  id: (v) => (DISCORD_ID_RE.test(String(v ?? ''))
    ? { ok: true, value: String(v) } : { ok: false }),
  bot: (v) => (BOT_ID_RE.test(String(v ?? ''))
    ? { ok: true, value: String(v) } : { ok: false }),
  bots: (v) => (Array.isArray(v) && v.length <= 50
    && v.every((id) => BOT_ID_RE.test(String(id)))
    ? { ok: true, value: [...new Set(v.map(String))] } : { ok: false }),
  name: (v) => {
    const clean = typeof v === 'string' ? v.trim().slice(0, 64) : '';
    return clean ? { ok: true, value: clean } : { ok: false };
  },
  preset: (v) => paramValidators.name(v),
  group: (v) => {
    const clean = typeof v === 'string'
      ? v.trim().toLowerCase().slice(0, 32) : '';
    return /^[a-z0-9][a-z0-9-]*$/.test(clean)
      ? { ok: true, value: clean } : { ok: false };
  },
  text: (v) => {
    const clean = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
    return clean ? { ok: true, value: clean } : { ok: false };
  },
  phrase: (v) => {
    const clean = typeof v === 'string' ? v.trim().slice(0, 120) : '';
    return clean ? { ok: true, value: clean } : { ok: false };
  },
  // Takeover compose box: Discord's 2000-char message limit,
  // rejected whole over the limit (never silently truncated).
  longtext: (v) => {
    if (typeof v !== 'string') return { ok: false };
    const clean = v.trim();
    return clean && clean.length <= 2000
      ? { ok: true, value: clean } : { ok: false };
  },
  // Unicode emoji (incl. ZWJ sequences) or a custom Discord
  // emoji reference; plain words are not reactions.
  emoji: (v) => {
    if (typeof v !== 'string') return { ok: false };
    const clean = v.trim();
    if (/^<a?:[A-Za-z0-9_]{2,32}:\d{5,25}>$/.test(clean)) {
      return { ok: true, value: clean };
    }
    return clean.length >= 1 && clean.length <= 16
      && /\p{Extended_Pictographic}/u.test(clean)
      && !/[A-Za-z0-9<@#]/.test(clean)
      ? { ok: true, value: clean } : { ok: false };
  },
  url: (v) => {
    if (typeof v !== 'string' || v.length > 1000) return { ok: false };
    try {
      const url = new URL(v);
      return url.protocol === 'https:' && !url.username && !url.password
        ? { ok: true, value: url.href } : { ok: false };
    } catch { return { ok: false }; }
  },
  token: (v) => (typeof v === 'string' && BOT_TOKEN_RE.test(v.trim())
    ? { ok: true, value: v.trim() } : { ok: false }),
  // Owner command line: capped, single line, never echoed in
  // validation errors (secret check happens in the runtime hook).
  command: (v) => {
    if (typeof v !== 'string') return { ok: false };
    const clean = v.trim();
    return clean && clean.length <= 1000 && !/[\r\n]/.test(clean)
      ? { ok: true, value: clean } : { ok: false };
  },
  // Bulk bot tokens: shape-checked list, never echoed/logged.
  tokens: (v) => {
    if (typeof v !== 'string' || v.length > 20000) return { ok: false };
    const parts = v.split(/[\s,|]+/).map((t) => t.trim()).filter(Boolean);
    return parts.length && parts.length <= 100
      && parts.every((t) => BOT_TOKEN_RE.test(t))
      ? { ok: true, value: parts.join(' ') } : { ok: false };
  },
  bool: (v) => (typeof v === 'boolean'
    ? { ok: true, value: v } : { ok: false }),
  int: (v) => (Number.isInteger(v) && v >= 0 && v <= 3600
    ? { ok: true, value: v } : { ok: false }),
  // Discord invite link/code: single token, shape-checked for
  // real in migration.js parseDiscordInvite.
  invite: (v) => {
    const clean = typeof v === 'string' ? v.trim() : '';
    return clean && clean.length <= 300 && !/\s/.test(clean)
      ? { ok: true, value: clean } : { ok: false };
  },
  // Exact guild name for the migration hard confirm: outer
  // whitespace trimmed, inner text preserved byte-for-byte.
  guildname: (v) => {
    const clean = typeof v === 'string' ? v.trim() : '';
    return clean && clean.length <= 100 && !/[\r\n]/.test(clean)
      ? { ok: true, value: clean } : { ok: false };
  },
  backup: (v) => (BACKUP_ID_RE.test(String(v ?? ''))
    && !String(v).includes('..')
    ? { ok: true, value: String(v) } : { ok: false })
};

// -> { ok: true, action, params } | { ok: false, errors: [] }
export function validateAction(raw) {
  if (!isObj(raw) || typeof raw.action !== 'string') {
    return { ok: false, errors: ['action is required'] };
  }
  const spec = ACTION_PARAMS[raw.action];
  if (!spec) return { ok: false, errors: [`unknown action ${raw.action.slice(0, 40)}`] };
  const given = isObj(raw.params) ? raw.params : {};
  const errors = [];
  const params = {};
  for (const key of Object.keys(given)) {
    if (!(key in spec)) errors.push(`${raw.action}.${key} is not a parameter`);
  }
  for (const [key, kind] of Object.entries(spec)) {
    const optional = kind.endsWith('?');
    const validate = paramValidators[optional ? kind.slice(0, -1) : kind];
    const value = given[key];
    if (value === undefined || value === null || value === '') {
      if (!optional) errors.push(`${raw.action}.${key} is required`);
      continue;
    }
    const r = validate(value);
    if (!r.ok) {
      // Never echo the offending value (it may be a token).
      errors.push(`${raw.action}.${key} has an invalid value`);
      continue;
    }
    params[key] = r.value;
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, action: raw.action, params };
}

// Adapter action results: primitives/strings/arrays only, secret
// keys dropped, token-shaped substrings redacted, size capped.
export function sanitizeActionData(value) {
  const clean = sanitizePrimitives(value);
  if (clean === undefined) return null;
  const json = JSON.stringify(clean);
  return json.length > 64 * 1024 ? { truncated: true } : clean;
}

// Takeover/live feed rows get a dedicated sanitizer: message
// content may legitimately run to Discord's 2000 chars (the
// generic action sanitizer caps strings at 1000), avatars stay
// Discord-CDN-only, every media URL (attachment, sticker, embed
// art, unfurl) must be https on the media allowlist or it drops
// to null, secret keys never survive.
const MEDIA_KINDS = new Set(['image', 'video', 'audio', 'file']);
const UNFURL_KINDS = new Set(['image', 'video', 'link']);
const sanitizeEmbedMedia = (m) => {
  if (!isObj(m)) return null;
  const url = cleanMediaUrl(m.url);
  return url
    ? { url, width: cleanDim(m.width), height: cleanDim(m.height) }
    : null;
};
function sanitizeEmbed(e) {
  if (!isObj(e)) return null;
  const author = isObj(e.author) ? {
    name: cleanString(e.author.name, 120),
    url: cleanMediaUrl(e.author.url),
    iconUrl: cleanMediaUrl(e.author.iconUrl)
  } : null;
  const footer = isObj(e.footer) ? {
    text: cleanString(e.footer.text, 200),
    iconUrl: cleanMediaUrl(e.footer.iconUrl)
  } : null;
  const shaped = {
    type: cleanString(e.type, 20),
    title: cleanString(e.title, 256),
    description: typeof e.description === 'string'
      && e.description.trim()
      ? redactSafe(e.description, 1000) : null,
    url: cleanMediaUrl(e.url),
    color: typeof e.color === 'string'
      && /^#[0-9a-f]{6}$/i.test(e.color.trim())
      ? e.color.trim().toLowerCase() : null,
    provider: cleanString(e.provider, 80),
    author: author?.name || author?.iconUrl ? author : null,
    footer: footer?.text || footer?.iconUrl ? footer : null,
    image: sanitizeEmbedMedia(e.image),
    thumbnail: sanitizeEmbedMedia(e.thumbnail),
    video: sanitizeEmbedMedia(e.video),
    fields: (Array.isArray(e.fields) ? e.fields : []).slice(0, 10)
      .filter(isObj).map((f) => ({
        name: cleanString(f.name, 100),
        value: typeof f.value === 'string' && f.value.trim()
          ? redactSafe(f.value, 500) : null,
        inline: f.inline === true
      })).filter((f) => f.name || f.value)
  };
  const hasContent = shaped.title || shaped.description
    || shaped.image || shaped.thumbnail || shaped.video
    || shaped.author || shaped.footer || shaped.fields.length;
  return hasContent ? shaped : null;
}
function sanitizeFeedMessages(list, cap) {
  const messages = [];
  for (const m of (Array.isArray(list) ? list : []).slice(0, cap)) {
    if (!isObj(m) || !DISCORD_ID_RE.test(String(m.id ?? ''))) continue;
    messages.push({
      id: String(m.id),
      authorId: DISCORD_ID_RE.test(String(m.authorId ?? ''))
        ? String(m.authorId) : null,
      authorName: cleanString(m.authorName, 80) ?? 'someone',
      avatarUrl: cleanCdnUrl(m.avatarUrl),
      bot: m.bot === true,
      own: m.own === true,
      content: typeof m.content === 'string'
        ? redactSafe(m.content, 2000) : '',
      at: cleanString(m.at, 40),
      replyToId: DISCORD_ID_RE.test(String(m.replyToId ?? ''))
        ? String(m.replyToId) : null,
      edited: m.edited === true,
      channelId: DISCORD_ID_RE.test(String(m.channelId ?? ''))
        ? String(m.channelId) : null,
      channelName: cleanString(m.channelName, 100),
      guildId: DISCORD_ID_RE.test(String(m.guildId ?? ''))
        ? String(m.guildId) : null,
      guildName: cleanString(m.guildName, 100),
      blacklisted: m.blacklisted === true,
      attachments: (Array.isArray(m.attachments) ? m.attachments : [])
        .slice(0, 10).filter(isObj).map((a) => ({
          id: DISCORD_ID_RE.test(String(a.id ?? ''))
            ? String(a.id) : null,
          name: cleanString(a.name, 120) ?? 'attachment',
          description: cleanString(a.description, 300),
          contentType: cleanString(a.contentType, 60),
          size: a.size == null ? null
            : cleanCount(a.size, 500_000_000),
          width: cleanDim(a.width),
          height: cleanDim(a.height),
          url: cleanMediaUrl(a.url),
          proxyUrl: cleanMediaUrl(a.proxyUrl),
          spoiler: a.spoiler === true,
          kind: MEDIA_KINDS.has(a.kind) ? a.kind : null
        })),
      stickers: (Array.isArray(m.stickers) ? m.stickers : [])
        .slice(0, 3).filter(isObj).map((st) => ({
          id: DISCORD_ID_RE.test(String(st.id ?? ''))
            ? String(st.id) : null,
          name: cleanString(st.name, 60) ?? 'sticker',
          format: cleanString(st.format, 10),
          url: cleanMediaUrl(st.url)
        })),
      embeds: (Array.isArray(m.embeds) ? m.embeds : [])
        .slice(0, 10).map(sanitizeEmbed).filter(Boolean),
      media: (Array.isArray(m.media) ? m.media : [])
        .slice(0, 5).filter(isObj)
        .map((md) => ({
          url: cleanMediaUrl(md.url),
          pageUrl: cleanMediaUrl(md.pageUrl),
          kind: UNFURL_KINDS.has(md.kind) ? md.kind : 'link',
          source: md.source === 'tenor' || md.source === 'giphy'
            ? md.source : null
        }))
        .filter((md) => md.url && md.source),
      reactions: (Array.isArray(m.reactions) ? m.reactions : [])
        .slice(0, 10).filter(isObj).map((r) => ({
          emoji: cleanString(r.emoji, 16) ?? '?',
          count: cleanCount(r.count) ?? 0
        }))
    });
  }
  return messages;
}

export function sanitizeTakeoverFeed(value) {
  const src = isObj(value) ? value : {};
  return {
    botId: BOT_ID_RE.test(String(src.botId ?? ''))
      ? String(src.botId) : null,
    channelId: DISCORD_ID_RE.test(String(src.channelId ?? ''))
      ? String(src.channelId) : null,
    channelName: cleanString(src.channelName, 100),
    guildId: DISCORD_ID_RE.test(String(src.guildId ?? ''))
      ? String(src.guildId) : null,
    guildName: cleanString(src.guildName, 100),
    blacklisted: src.blacklisted === true,
    active: src.active === true,
    expiresAt: cleanCount(src.expiresAt, 4_102_444_800_000),
    messages: sanitizeFeedMessages(src.messages, 60)
  };
}

// Live Chat stream: same message rows (with channel/guild tags)
// plus per-channel activity for the channel-list indicators.
// Blacklisted rows never survive, whatever the adapter sent.
export function sanitizeLiveFeed(value) {
  const src = isObj(value) ? value : {};
  const channels = [];
  for (const c of (Array.isArray(src.channels) ? src.channels : [])
    .slice(0, 300)) {
    if (!isObj(c) || !DISCORD_ID_RE.test(String(c.channelId ?? ''))) {
      continue;
    }
    channels.push({
      channelId: String(c.channelId),
      channelName: cleanString(c.channelName, 100),
      guildId: DISCORD_ID_RE.test(String(c.guildId ?? ''))
        ? String(c.guildId) : null,
      guildName: cleanString(c.guildName, 100),
      blacklisted: c.blacklisted === true,
      buffered: cleanCount(c.buffered) ?? 0,
      recent: cleanCount(c.recent) ?? 0,
      lastAt: cleanString(c.lastAt, 40),
      lastAuthor: cleanString(c.lastAuthor, 80)
    });
  }
  return {
    guildId: DISCORD_ID_RE.test(String(src.guildId ?? ''))
      ? String(src.guildId) : null,
    channelId: DISCORD_ID_RE.test(String(src.channelId ?? ''))
      ? String(src.channelId) : null,
    blacklisted: src.blacklisted === true,
    generatedAt: cleanString(src.generatedAt, 40),
    channels,
    messages: sanitizeFeedMessages(src.messages, 250)
      .filter((m) => !m.blacklisted)
  };
}

// Compose @/# picker results: names/avatars only, bounded,
// CDN-only avatars, secret keys never survive.
export function sanitizeMentionSearch(value) {
  const src = isObj(value) ? value : {};
  const members = [];
  for (const m of (Array.isArray(src.members) ? src.members : [])
    .slice(0, 25)) {
    if (!isObj(m) || !DISCORD_ID_RE.test(String(m.id ?? ''))) continue;
    members.push({
      id: String(m.id),
      name: cleanString(m.name, 80) ?? 'someone',
      displayName: cleanString(m.displayName, 80)
        ?? cleanString(m.name, 80) ?? 'someone',
      nickname: cleanString(m.nickname, 80),
      username: cleanString(m.username, 80),
      globalName: cleanString(m.globalName, 80),
      avatarUrl: cleanCdnUrl(m.avatarUrl),
      bot: m.bot === true,
      recent: m.recent === true
    });
  }
  const channels = [];
  for (const c of (Array.isArray(src.channels) ? src.channels : [])
    .slice(0, 25)) {
    if (!isObj(c) || !DISCORD_ID_RE.test(String(c.id ?? ''))) continue;
    channels.push({
      id: String(c.id),
      name: cleanString(c.name, 100) ?? 'channel',
      type: cleanChannelType(c.type),
      parentName: cleanString(c.parentName, 100),
      guildId: DISCORD_ID_RE.test(String(c.guildId ?? ''))
        ? String(c.guildId) : null,
      guildName: cleanString(c.guildName, 100),
      blacklisted: c.blacklisted === true
    });
  }
  return {
    guildId: DISCORD_ID_RE.test(String(src.guildId ?? ''))
      ? String(src.guildId) : null,
    channelId: DISCORD_ID_RE.test(String(src.channelId ?? ''))
      ? String(src.channelId) : null,
    query: cleanString(src.query, 80),
    members,
    channels
  };
}

// In-memory adapter: tests + coordinator smoke checks. Deep-merges
// validated patches the same way the real adapter is expected to.
export function createMemoryAdapter(initial = {}) {
  let state = structuredClone(isObj(initial) ? initial : {});
  const adapter = {
    getSettings: () => structuredClone(state),
    updateSettings(patch) {
      for (const name of ['global', 'automation', 'systems']) {
        if (patch[name]) state[name] = { ...(state[name] ?? {}), ...patch[name] };
      }
      for (const name of ['channels', 'guilds']) {
        if (!patch[name]) continue;
        state[name] ??= {};
        for (const [id, value] of Object.entries(patch[name])) {
          const merged = { ...(state[name][id] ?? {}) };
          for (const [key, v] of Object.entries(value)) {
            merged[key] = isObj(v) && isObj(merged[key])
              ? { ...merged[key], ...v } : v;
          }
          state[name][id] = merged;
        }
      }
      if (patch.bots) {
        state.bots = Array.isArray(state.bots) ? state.bots : [];
        for (const entry of patch.bots) {
          const bot = state.bots.find((b) => String(b.id) === entry.id);
          if (!bot) { state.bots.push(structuredClone(entry)); continue; }
          const { personality, ...rest } = entry;
          Object.assign(bot, rest);
          if (personality) {
            bot.personality = { ...(bot.personality ?? {}), ...personality };
          }
        }
      }
      if (patch.users) {
        state.users = Array.isArray(state.users) ? state.users : [];
        for (const entry of patch.users) {
          const user = state.users.find((u) => String(u.id) === entry.id);
          if (user) {
            user.controls = { ...(user.controls ?? {}), ...entry.controls };
          } else {
            state.users.push({ id: entry.id, controls: { ...entry.controls } });
          }
        }
      }
      if (patch.features) {
        state.features = isObj(state.features) ? state.features : {};
        if (patch.features.ragebait) {
          state.features.ragebait = {
            ...(state.features.ragebait ?? {}), ...patch.features.ragebait
          };
        }
        if (patch.features.religionHelp !== undefined) {
          state.features.religionHelp = patch.features.religionHelp;
        }
        if (patch.features.ai) {
          state.features.ai = {
            ...(state.features.ai ?? {}), ...patch.features.ai
          };
          state.systems = isObj(state.systems) ? state.systems : {};
          if (patch.features.ai.mode) {
            state.systems.freeAi = patch.features.ai.mode === 'free';
          }
          if (typeof patch.features.ai.shareAiKey === 'boolean') {
            state.systems.shareAiKey = patch.features.ai.shareAiKey;
          }
        }
        if (patch.features.receipts?.clearAll) clearReceipts();
      }
      if (patch.receipts?.clearAll) clearReceipts();
      return { ok: true };
    },
    // Test/inspection hook; not part of the adapter contract.
    _state: () => structuredClone(state)
  };
  function clearReceipts() {
    state.features = isObj(state.features) ? state.features : {};
    state.features.receipts = { people: 0, entries: 0 };
    if (isObj(state.receipts)) state.receipts = { people: 0, entries: 0 };
  }
  if (Array.isArray(initial?.logs)) {
    adapter.getLogs = ({ n = 100, level = null } = {}) => state.logs
      .filter((e) => !level || e?.level === level)
      .slice(-Math.min(500, Math.max(1, n)));
  }
  return adapter;
}

// --- single-page UI ---------------------------------------------------
// Inline, no external assets (feed media hosts only, per CSP).
// Client JS builds DOM with textContent only — bot labels, channel
// names and log lines can never inject markup.

export function dashboardPageHtml(nonce) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#08090b">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>jarvis-army dashboard</title>
<style nonce="${nonce}">
:root{color-scheme:dark;--bg:#08090b;--bg2:#0c0e11;--panel:#121419;
--panel2:#171a20;--panel3:#1d2129;--line:rgba(255,255,255,.08);
--line2:rgba(255,255,255,.14);--text:#f4f4f6;--muted:#a1a8b3;
--faint:#6e7684;--red:#e5323e;--red2:#ff4757;--red-soft:rgba(229,50,62,.14);
--green:#34c98e;--amber:#e8a33d;--radius:16px;--radius-s:11px;
--shadow:0 10px 30px rgba(0,0,0,.35)}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{scrollbar-color:#2a2f38 transparent}
body{margin:0;color:var(--text);background:
radial-gradient(900px 420px at 85% -120px,rgba(229,50,62,.13),transparent 60%),
radial-gradient(700px 500px at -10% 0,rgba(255,255,255,.04),transparent 55%),
var(--bg);
font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,Helvetica,Arial,sans-serif;
min-height:100vh}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
input,select,textarea{font:inherit;color:var(--text);background:var(--bg2);
border:1px solid var(--line2);border-radius:10px;padding:9px 12px;min-height:40px}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--red);
box-shadow:0 0 0 3px var(--red-soft)}
input[type=range]{padding:0;min-height:0;accent-color:var(--red);width:100%}
::placeholder{color:var(--faint)}
h1,h2,h3{margin:0;font-weight:700;letter-spacing:-.01em}
p{margin:0}
[hidden]{display:none!important}
.brand{display:flex;align-items:center;gap:11px;min-width:0}
.brand-mark{width:36px;height:36px;flex:none;border-radius:11px;display:grid;
place-items:center;background:linear-gradient(145deg,#ff4757,#b80f1d);
box-shadow:0 6px 18px rgba(229,50,62,.4);font-weight:800;font-size:17px;color:#fff}
.brand-name{font-size:16px;font-weight:750;line-height:1.15;white-space:nowrap}
.brand-sub{font-size:11.5px;color:var(--faint);line-height:1.2;white-space:nowrap}
/* login + boot */
.center-wrap{min-height:100dvh;display:grid;place-items:center;padding:20px}
.login-card{width:100%;max-width:380px;background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:22px;padding:30px 26px;box-shadow:var(--shadow)}
.login-card .brand{flex-direction:column;text-align:center;gap:14px;margin-bottom:8px}
.login-card .brand-mark{width:56px;height:56px;border-radius:17px;font-size:26px}
.login-card h1{font-size:21px}
.login-sub{color:var(--muted);font-size:13.5px;text-align:center;margin:6px 0 20px}
.login-card input{width:100%;text-align:center;letter-spacing:.04em}
.login-err{color:var(--red2);font-size:13px;min-height:20px;text-align:center;padding-top:8px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;
background:var(--panel3);border:1px solid var(--line2);border-radius:11px;
padding:9px 16px;font-size:14px;font-weight:600;min-height:40px;transition:.15s}
.btn:hover{border-color:rgba(255,255,255,.28)}
.btn:active{transform:scale(.98)}
.btn.primary{background:linear-gradient(180deg,#f03a47,#cf1a28);border-color:transparent;
color:#fff;box-shadow:0 6px 18px rgba(229,50,62,.32)}
.btn.primary:hover{filter:brightness(1.07)}
.btn.danger{color:var(--red2);border-color:rgba(229,50,62,.45);background:var(--red-soft)}
.btn.ghost{background:transparent;border-color:transparent;color:var(--muted)}
.btn.ghost:hover{color:var(--text);background:var(--panel2)}
.btn.block{width:100%}
.btn.small{min-height:34px;padding:6px 12px;font-size:13px;border-radius:9px}
.btn svg{width:16px;height:16px;flex:none}
.skeleton{width:100%;max-width:880px}
.sk{border-radius:14px;background:linear-gradient(100deg,var(--panel) 40%,var(--panel3) 50%,var(--panel) 60%);
background-size:200% 100%;animation:shimmer 1.3s infinite;margin-bottom:14px}
@keyframes shimmer{to{background-position:-200% 0}}
/* app frame */
#app{display:grid;grid-template-columns:238px minmax(0,1fr);min-height:100dvh}
#sidebar{position:sticky;top:0;height:100dvh;display:flex;flex-direction:column;
gap:6px;padding:20px 14px 16px;border-right:1px solid var(--line);
background:rgba(10,11,14,.72);backdrop-filter:blur(14px)}
#sidebar .brand{padding:2px 8px 18px}
.nav-label{font-size:11px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;
color:var(--faint);padding:10px 10px 6px}
.nav-btn{display:flex;align-items:center;gap:11px;width:100%;text-align:left;
padding:10px 11px;border-radius:11px;color:var(--muted);font-size:14.5px;
font-weight:550;transition:.13s;position:relative}
.nav-btn svg{width:19px;height:19px;flex:none}
.nav-btn:hover{color:var(--text);background:var(--panel2)}
.nav-btn.active{color:#fff;background:linear-gradient(90deg,var(--red-soft),rgba(229,50,62,.04))}
.nav-btn.active::before{content:"";position:absolute;left:-14px;top:9px;bottom:9px;
width:3px;border-radius:3px;background:var(--red)}
.nav-btn.active svg{color:var(--red2)}
.sidebar-foot{margin-top:auto;padding-top:14px;border-top:1px solid var(--line);
display:flex;flex-direction:column;gap:10px}
#content{min-width:0;display:flex;flex-direction:column}
#topbar{position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:14px;
padding:14px 24px;border-bottom:1px solid var(--line);
background:rgba(8,9,11,.78);backdrop-filter:blur(16px)}
#topbar .brand{display:none}
.page-head{min-width:0;flex:1}
.page-head h1{font-size:19px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.page-head p{font-size:12.5px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.server-picker{display:flex;align-items:center;gap:9px;background:var(--panel);
border:1px solid var(--line2);border-radius:12px;padding:5px 6px 5px 8px;min-height:44px}
.server-picker select{background:transparent;border:0;min-height:0;padding:4px 2px;
font-weight:600;font-size:14px;max-width:190px}
.server-picker select:focus{box-shadow:none}
.server-context{display:flex;align-items:center;gap:12px;flex-wrap:wrap;flex:none;
background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:var(--radius);
padding:12px 16px;margin-bottom:16px}
.server-context .sc-name{font-weight:700;font-size:15px}
.server-context .sc-meta{color:var(--muted);font-size:12.5px}
.server-context .sc-spacer{flex:1}
.status-pill{display:flex;align-items:center;gap:8px;background:var(--panel);
border:1px solid var(--line);border-radius:999px;padding:8px 13px;font-size:12.5px;
color:var(--muted);white-space:nowrap;font-weight:550}
.dot{width:8px;height:8px;border-radius:50%;background:var(--faint);flex:none}
.dot.on{background:var(--green);box-shadow:0 0 0 3px rgba(52,201,142,.18)}
.dot.warn{background:var(--amber);box-shadow:0 0 0 3px rgba(232,163,61,.16)}
.dot.off{background:#565d68}
.icon-btn{width:40px;height:40px;flex:none;display:grid;place-items:center;
border-radius:11px;color:var(--muted);border:1px solid var(--line);background:var(--panel)}
.icon-btn:hover{color:var(--text)}
.icon-btn svg{width:17px;height:17px}
#main{width:100%;max-width:1060px;margin:0 auto;padding:24px 24px 60px}
#main.busy{opacity:.55;pointer-events:none;transition:opacity .15s}
#bottomnav{display:none}
/* cards + rows */
.card{background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:var(--radius);padding:18px;
margin-bottom:16px;box-shadow:0 4px 18px rgba(0,0,0,.22)}
.card.flush{padding:6px 18px}
.card-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:6px}
.card-head h2{font-size:15.5px}
.card-head p{font-size:13px;color:var(--muted);margin-top:2px}
.card-head .spacer{flex:1}
.grid{display:grid;gap:14px}
.grid.stats{grid-template-columns:repeat(auto-fit,minmax(148px,1fr));margin-bottom:16px}
.grid.bots{grid-template-columns:repeat(auto-fill,minmax(262px,1fr))}
.grid.two{grid-template-columns:repeat(auto-fit,minmax(290px,1fr))}
.stat{background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:var(--radius);padding:16px}
.stat .stat-top{display:flex;align-items:center;gap:8px;color:var(--faint);
font-size:11.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase}
.stat .stat-top svg{width:15px;height:15px;color:var(--red2)}
.stat .stat-num{font-size:27px;font-weight:780;letter-spacing:-.02em;margin-top:7px;line-height:1.1}
.stat .stat-sub{font-size:12.5px;color:var(--muted);margin-top:3px}
.hero{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.hero h2{font-size:20px}
.hero .hero-sub{color:var(--muted);font-size:13.5px;margin-top:3px}
.banner{display:flex;gap:11px;align-items:flex-start;border:1px solid rgba(232,163,61,.4);
background:rgba(232,163,61,.09);border-radius:var(--radius);padding:14px 16px;
margin-bottom:16px;font-size:13.5px}
.banner svg{width:18px;height:18px;color:var(--amber);flex:none;margin-top:1px}
.banner b{display:block}
.banner span{color:var(--muted)}
.toggle-row{display:flex;align-items:center;gap:14px;padding:13px 0;
border-bottom:1px solid var(--line)}
.toggle-row:last-child{border-bottom:0}
.toggle-row .grow{flex:1;min-width:0}
.row-label{font-weight:600;font-size:14.5px}
.row-desc{font-size:12.8px;color:var(--muted);margin-top:1px}
.switch{position:relative;width:48px;height:28px;flex:none;border-radius:999px;
background:#2b3038;border:1px solid var(--line2);transition:.18s;padding:0}
.switch::after{content:"";position:absolute;top:2px;left:2px;width:22px;height:22px;
border-radius:50%;background:#c9ced6;transition:.18s}
.switch[aria-checked="true"]{background:linear-gradient(180deg,#f03a47,#cf1a28);
border-color:transparent}
.switch[aria-checked="true"]::after{left:22px;background:#fff}
.switch:disabled{opacity:.4}
.segmented{display:inline-flex;background:var(--bg2);border:1px solid var(--line2);
border-radius:11px;padding:3px;gap:2px;flex-wrap:wrap}
.segmented button{padding:6px 13px;border-radius:8px;font-size:13px;font-weight:600;
color:var(--muted);min-height:32px}
.segmented button.active{background:var(--panel3);color:#fff;
box-shadow:0 2px 8px rgba(0,0,0,.35)}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:6px;background:var(--panel3);
border:1px solid var(--line);border-radius:999px;padding:5px 11px;
font-size:12.5px;font-weight:550;color:var(--muted)}
.chip.on{color:#fff;border-color:rgba(229,50,62,.55);background:var(--red-soft)}
button.chip:hover{color:var(--text)}
.badge{display:inline-flex;align-items:center;gap:6px;border-radius:999px;
padding:3px 9px;font-size:11.5px;font-weight:650;background:var(--panel3);
color:var(--muted);border:1px solid var(--line);white-space:nowrap}
.badge.green{color:#7fe3bb;border-color:rgba(52,201,142,.35);background:rgba(52,201,142,.1)}
.badge.amber{color:#f5c67c;border-color:rgba(232,163,61,.35);background:rgba(232,163,61,.1)}
.badge.red{color:#ff9aa2;border-color:rgba(229,50,62,.45);background:var(--red-soft)}
.avatar{position:relative;flex:none;display:grid;place-items:center;overflow:hidden;
border-radius:50%;background:linear-gradient(145deg,#2a2f38,#191d24);
color:#d7dbe1;font-weight:750;border:1px solid var(--line2)}
.avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.avatar.sq{border-radius:13px}
.avatar-wrap{position:relative;flex:none}
.avatar-wrap .dot{position:absolute;right:-1px;bottom:-1px;width:12px;height:12px;
border:2.5px solid var(--panel);z-index:2}
.empty{border:1.5px dashed var(--line2);border-radius:var(--radius);
padding:34px 22px;text-align:center;color:var(--muted);margin-bottom:16px}
.empty svg{width:30px;height:30px;color:var(--faint);margin-bottom:10px}
.empty h3{color:var(--text);font-size:15px;margin-bottom:4px}
.empty p{font-size:13.5px;max-width:420px;margin:0 auto}
.toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:16px}
.search{flex:1;min-width:180px;position:relative}
.search svg{position:absolute;left:12px;top:50%;transform:translateY(-50%);
width:16px;height:16px;color:var(--faint);pointer-events:none}
.search input{width:100%;padding-left:37px;border-radius:12px;min-height:44px}
.group-head{display:flex;align-items:center;gap:10px;margin:22px 2px 10px}
.group-head:first-child{margin-top:2px}
.group-head h3{font-size:13px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)}
.group-head .line{flex:1;height:1px;background:var(--line)}
.group-head .count{font-size:12px;color:var(--faint)}
/* bot cards */
.bot-card{background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:var(--radius);padding:17px;
display:flex;flex-direction:column;gap:12px}
.bot-top{display:flex;gap:13px;align-items:center;min-width:0}
.bot-name{font-weight:720;font-size:15.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bot-sub{font-size:12.5px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bot-badges{display:flex;gap:6px;flex-wrap:wrap}
.bot-meta{font-size:13px;color:var(--muted)}
.bot-card .toggle-row{padding:9px 0}
.schedule-row{display:flex;gap:8px}
.schedule-row input{flex:1;min-width:0}
.field-label{font-size:11.5px;font-weight:700;letter-spacing:.07em;
text-transform:uppercase;color:var(--faint);margin-bottom:7px}
.slider-row{display:flex;align-items:center;gap:13px}
.slider-row input{flex:1}
.slider-val{font-variant-numeric:tabular-nums;font-weight:650;font-size:13.5px;
min-width:52px;text-align:right;color:var(--muted)}
/* channel rows */
.channel{background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:var(--radius);margin-bottom:10px;overflow:hidden}
.channel.blacklisted{border-color:rgba(229,50,62,.4)}
.channel-head{display:flex;align-items:center;gap:11px;width:100%;text-align:left;
padding:14px 16px;min-height:56px}
.channel-hash{width:32px;height:32px;flex:none;display:grid;place-items:center;
border-radius:9px;background:var(--panel3);color:var(--muted);font-weight:700}
.channel-hash svg{width:16px;height:16px}
.channel-name{font-weight:650;font-size:14.8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.channel-sub{font-size:12px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.channel-head .chev{margin-left:auto;color:var(--faint);flex:none;transition:.18s;display:grid}
.channel-head .chev svg{width:18px;height:18px}
.channel.open .chev{transform:rotate(180deg)}
.channel-body{border-top:1px solid var(--line);padding:4px 16px 14px}
.channel-body .toggle-row{padding:11px 0}
.more-head{font-size:11.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;
color:var(--faint);margin:16px 0 4px}
.stepper{display:inline-flex;align-items:center;gap:4px;background:var(--bg2);
border:1px solid var(--line2);border-radius:11px;padding:3px}
.stepper button{width:34px;height:34px;border-radius:8px;font-size:17px;color:var(--muted)}
.stepper button:hover{background:var(--panel3);color:#fff}
.stepper .step-val{min-width:34px;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
.select-row{display:flex;align-items:center;gap:14px;padding:13px 0;border-bottom:1px solid var(--line)}
.select-row:last-child{border-bottom:0}
.select-row select{max-width:220px}
.trait{margin-top:9px}
.trait-top{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:5px}
.trait-bar{height:6px;border-radius:6px;background:#262b33;overflow:hidden}
.trait-fill{height:100%;border-radius:6px;background:linear-gradient(90deg,#b80f1d,var(--red2))}
.roster{display:flex;flex-wrap:wrap;gap:9px}
.roster-chip{display:flex;align-items:center;gap:9px;background:var(--panel3);
border:1px solid var(--line);border-radius:999px;padding:5px 13px 5px 6px;
font-size:13px;font-weight:600}
.roster-chip:hover{border-color:var(--line2)}
.roster-chip .sub{color:var(--faint);font-weight:500;font-size:12px}
.stack{display:flex}
.stack .avatar{border:2px solid var(--panel);margin-left:-9px}
.stack .avatar:first-child{margin-left:0}
.member-line{font-size:13px;color:var(--muted);line-height:1.65}
.log-list{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.8px}
.log-row{display:flex;gap:10px;padding:9px 2px;border-bottom:1px solid var(--line);
align-items:baseline;flex-wrap:wrap}
.log-row:last-child{border-bottom:0}
.log-time{color:var(--faint);flex:none;font-variant-numeric:tabular-nums}
.log-kind{font-weight:700;color:var(--text)}
.log-bot{color:#ff9aa2}
.log-detail{color:var(--muted);word-break:break-word;flex:1;min-width:180px}
.level{flex:none;font-size:10.5px;font-weight:800;letter-spacing:.06em;
text-transform:uppercase;padding:2px 7px;border-radius:6px;background:var(--panel3);color:var(--muted)}
.level.warn{color:#f5c67c;background:rgba(232,163,61,.13)}
.level.error{color:#ff9aa2;background:var(--red-soft)}
.level.debug{color:#8ea6c8}
.note{font-size:12.8px;color:var(--faint);margin-top:10px}
.note b{color:var(--muted)}
ul.plain{margin:8px 0 0;padding-left:19px;color:var(--muted);font-size:13.8px}
ul.plain li{margin:5px 0}
#toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,16px);
background:#1e232c;border:1px solid var(--line2);color:var(--text);
border-radius:13px;padding:11px 18px;font-size:13.5px;font-weight:600;
box-shadow:var(--shadow);opacity:0;pointer-events:none;transition:.22s;z-index:60;
max-width:min(92vw,480px);text-align:center}
#toast.show{opacity:1;transform:translate(-50%,0)}
#toast.err{border-color:rgba(229,50,62,.55);color:#ffb3ba}
.btn-row{display:flex;gap:9px;flex-wrap:wrap;align-items:center}
.cmd-tabs{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 12px;
scrollbar-width:none;-webkit-overflow-scrolling:touch}
.cmd-tabs::-webkit-scrollbar{display:none}
.cmd-tab{flex:none;display:inline-flex;align-items:center;gap:7px;
min-height:42px;padding:9px 15px;border-radius:999px;background:var(--panel2);
border:1px solid var(--line);color:var(--muted);font:inherit;font-weight:650;
font-size:13.5px;cursor:pointer}
.cmd-tab svg{width:16px;height:16px}
.cmd-tab.active{background:var(--red);border-color:var(--red);color:#fff}
.cmd-grid{display:grid;gap:10px;grid-template-columns:1fr}
@media(min-width:640px){.cmd-grid{grid-template-columns:1fr 1fr}}
@media(min-width:1100px){.cmd-grid{grid-template-columns:1fr 1fr 1fr}}
.cmd-card{background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line);border-radius:16px;overflow:hidden}
.cmd-card.danger{border-color:rgba(229,50,62,.35)}
.cmd-card-main{display:flex;align-items:center;gap:12px;width:100%;
background:none;border:0;color:inherit;padding:14px;cursor:pointer;
font:inherit;text-align:left;min-height:64px}
.cmd-card-main>svg{width:18px;height:18px;color:var(--faint);flex:none;
transform:rotate(-90deg)}
.cmd-tile{width:42px;height:42px;flex:none;display:grid;place-items:center;
border-radius:12px;background:var(--red-soft);color:#ff9aa2}
.cmd-tile svg{width:20px;height:20px}
.cmd-card-titles{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.cmd-card-name{font-weight:700;font-size:15px;display:flex;align-items:center;
gap:8px;flex-wrap:wrap}
.cmd-card-desc{font-size:12.8px;color:var(--muted);line-height:1.35}
.cmd-quick{display:flex;gap:6px;padding:0 14px 14px;flex-wrap:wrap}
.cmd-quick-btn{flex:1;min-width:52px;min-height:40px;padding:8px 10px;
border-radius:10px;background:var(--bg2);border:1px solid var(--line2);
color:var(--muted);font:inherit;font-weight:650;font-size:13px;cursor:pointer}
.cmd-quick-btn.active{background:var(--red);border-color:var(--red);color:#fff}
.cmd-quick-btn.run{background:var(--panel3);color:var(--text)}
.cmd-quick-btn.run.danger{color:#ff9aa2;border-color:rgba(229,50,62,.45)}
.cmd-chips{display:flex;flex-wrap:wrap;gap:7px}
.cmd-chips.scroll{max-height:216px;overflow-y:auto;padding:2px}
.cmd-chips.scroll-x{flex-wrap:nowrap;overflow-x:auto;padding:2px;
scrollbar-width:none;-webkit-overflow-scrolling:touch}
.cmd-chips.scroll-x::-webkit-scrollbar{display:none}
.cmd-chip{flex:none;display:inline-flex;align-items:center;gap:7px;
min-height:42px;padding:7px 14px;border-radius:999px;background:var(--bg2);
border:1px solid var(--line2);color:var(--text);font:inherit;
font-weight:600;font-size:13.5px;cursor:pointer}
.cmd-chip.active{background:var(--red);border-color:var(--red);color:#fff}
.cmd-chip-sub{font-size:11.5px;color:var(--faint);font-weight:500}
.cmd-chip.active .cmd-chip-sub{color:rgba(255,255,255,.75)}
.cmd-field{margin-bottom:16px}
.cmd-field input[type=text],.cmd-field input[type=password],
.cmd-field textarea{width:100%}
.cmd-stepper button{width:44px;height:44px;font-size:19px}
.cmd-stepper .step-val{min-width:48px;font-size:16px}
.cmd-preview{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;
color:var(--muted);background:var(--bg2);border:1px solid var(--line);
border-radius:10px;padding:10px 12px;margin:4px 0 12px;word-break:break-word}
.cmd-preview.error{color:#ff9aa2;border-color:rgba(229,50,62,.45)}
.cmd-run{width:100%;min-height:52px;justify-content:center;font-size:15px;
position:sticky;bottom:0}
.cmd-output{margin-top:14px;border:1px solid var(--border);border-radius:12px;
padding:12px 14px;background:rgba(0,0,0,.18)}
.cmd-output.error{border-color:rgba(229,50,62,.45)}
.cmd-output-head{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;
color:var(--muted);margin-bottom:8px;word-break:break-word}
.cmd-output pre{margin:0;max-height:420px;overflow:auto}
.cmd-advanced{margin-top:18px}
.cmd-advanced summary{cursor:pointer;font-weight:650;color:var(--muted);
min-height:28px}
.cmd-advanced input{width:100%}
.form-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}
.form-grid .full{grid-column:1/-1}
.form-grid label{display:block}
.form-grid input,.form-grid select,.form-grid textarea{width:100%}
textarea{border-radius:11px;padding:10px 12px;resize:vertical;min-height:64px}
.kv{display:flex;justify-content:space-between;gap:14px;padding:9px 0;
border-bottom:1px solid var(--line);font-size:13.8px}
.kv:last-child{border-bottom:0}
.kv .k{color:var(--muted)}
.kv .v{font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
.leader-row{display:flex;align-items:center;gap:11px;padding:9px 0;border-bottom:1px solid var(--line)}
.leader-row:last-child{border-bottom:0}
.rank{width:24px;height:24px;flex:none;display:grid;place-items:center;border-radius:8px;
background:var(--panel3);font-size:12px;font-weight:800;color:var(--muted)}
.rank.first{background:var(--red-soft);color:#ff9aa2}
.modal-backdrop{position:fixed;inset:0;z-index:70;background:rgba(4,5,7,.72);
backdrop-filter:blur(6px);display:grid;place-items:end center;padding:0}
.modal{width:100%;max-width:620px;max-height:88dvh;overflow:auto;
background:linear-gradient(180deg,var(--panel2),var(--panel));
border:1px solid var(--line2);border-radius:22px 22px 0 0;padding:22px;
box-shadow:var(--shadow)}
.modal-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:14px}
.modal-head h2{font-size:17px}
.modal-head p{color:var(--muted);font-size:13px;margin-top:2px}
.modal .close-x{margin-left:auto}
.prewrap{white-space:pre-wrap;word-break:break-word;font-size:13.8px;color:var(--muted);
background:var(--bg2);border:1px solid var(--line);border-radius:12px;padding:14px}
.highlight{animation:hl 1.6s ease}
@keyframes hl{0%,55%{box-shadow:0 0 0 3px var(--red-soft),0 0 0 1.5px var(--red)}100%{box-shadow:none}}
.danger-zone{border-color:rgba(229,50,62,.35)}
.search-results{margin-top:10px;display:flex;flex-direction:column;gap:6px}
.search-hit{display:flex;align-items:center;gap:11px;text-align:left;width:100%;
background:var(--panel3);border:1px solid var(--line);border-radius:12px;padding:11px 14px}
.search-hit:hover{border-color:var(--line2)}
.search-hit .where{margin-left:auto;font-size:11.5px;color:var(--faint);
text-transform:uppercase;letter-spacing:.06em;font-weight:700;flex:none}
.tk-feed{max-height:52dvh;overflow:auto;display:flex;flex-direction:column;gap:4px;
padding:6px 2px;margin-bottom:12px}
.tk-msg{display:flex;gap:10px;padding:8px;border-radius:12px}
.tk-msg:hover{background:var(--panel3)}
.tk-msg.own{background:var(--red-soft)}
.tk-body{flex:1;min-width:0}
.tk-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.tk-author{font-weight:700;font-size:14px}
.tk-time{color:var(--faint);font-size:11.5px}
.tk-text{white-space:pre-wrap;word-break:break-word;font-size:14.5px;margin-top:2px}
.tk-reply-ref{color:var(--muted);font-size:12.5px;border-left:2px solid var(--line2);
padding-left:8px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tk-att,.tk-reactions{color:var(--muted);font-size:12.5px;margin-top:3px}
.tk-actions{display:flex;gap:4px;margin-top:5px;flex-wrap:wrap}
.tk-emoji{padding:2px 7px}
.tk-reply-banner{display:flex;align-items:center;gap:10px;background:var(--panel3);
border:1px solid var(--line);border-radius:12px;padding:8px 12px;margin-bottom:10px;
font-size:13px;color:var(--muted)}
.tk-reply-banner .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#tk-compose{width:100%;min-height:56px}
/* live chat: discord-like shell */
body.lv-page #content{height:100dvh}
body.lv-page #main{flex:1;min-height:0;max-width:none;margin:0;padding:0;display:flex;flex-direction:column}
body.lv-full #sidebar,body.lv-full #topbar,body.lv-full #bottomnav{display:none!important}
body.lv-full #app{grid-template-columns:minmax(0,1fr)}
body.lv-full #content{height:100dvh}
body.lv-full #main{flex:1;min-height:0;max-width:none;margin:0;padding:0;display:flex;flex-direction:column}
.dc-shell{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:240px minmax(0,1fr) 220px;
background:#1e1f22;border-top:1px solid var(--line);overflow:hidden;width:100%}
.dc-shell.no-members{grid-template-columns:240px minmax(0,1fr)}
.dc-side{background:#2b2d31;display:flex;flex-direction:column;min-height:0;border-right:1px solid rgba(0,0,0,.35)}
.dc-server{padding:14px 14px 12px;border-bottom:1px solid rgba(0,0,0,.4);box-shadow:0 1px 0 rgba(255,255,255,.04)}
.dc-server .nm{font-weight:750;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-server select{width:100%;margin-top:9px;background:#1e1f22;border-color:transparent;min-height:36px;font-size:13.5px}
.dc-chans{flex:1;overflow-y:auto;padding:10px 8px 16px;scrollbar-width:thin}
.dc-cat{font-size:11px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;
color:#949ba4;padding:14px 8px 5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-chan{display:flex;align-items:center;gap:6px;width:100%;text-align:left;
padding:6px 8px;border-radius:6px;color:#949ba4;font-size:15px;font-weight:500;position:relative}
.dc-chan:hover{background:rgba(78,80,88,.3);color:#dbdee1}
.dc-chan.active{background:rgba(78,80,88,.6);color:#fff}
.dc-chan.unread{color:#fff;font-weight:700}
.dc-chan.unread::before{content:"";position:absolute;left:-8px;width:4px;height:8px;border-radius:4px;background:#fff}
.dc-chan .hash{color:#80848e;font-size:19px;font-weight:400;flex:none;line-height:1}
.dc-chan .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-chan .sub{font-size:11px;color:#80848e;flex:none}
.dc-chan .lv-dot{flex:none}
.lv-dot{width:8px;height:8px;border-radius:50%;background:#4e5058}
.lv-dot.hot{background:#23a55a;box-shadow:0 0 0 3px rgba(35,165,90,.2)}
.lv-dot.warm{background:#f0b232}
.dc-userbar{background:#232428;padding:9px 10px;display:flex;align-items:center;gap:9px;font-size:13px}
.dc-userbar .grow{flex:1;min-width:0}
.dc-userbar .nm{font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-userbar .sub{color:#949ba4;font-size:11.5px}
.dc-pane{display:flex;flex-direction:column;min-width:0;min-height:0;background:#313338;position:relative}
.dc-head{display:flex;align-items:center;gap:10px;padding:10px 14px;
border-bottom:1px solid rgba(0,0,0,.35);box-shadow:0 1px 0 rgba(255,255,255,.04);flex-wrap:wrap}
.dc-head .hash{color:#80848e;font-size:24px;line-height:1}
.dc-head .title{font-weight:750;font-size:16px;white-space:nowrap}
.dc-head .topic{color:#b5bac1;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:60px}
.dc-head .search{flex:0 1 210px;min-width:130px}
.dc-head .search input{background:#1e1f22;border-color:transparent;min-height:34px;border-radius:6px;font-size:13.5px}
.dc-hbtn{width:34px;height:34px;display:grid;place-items:center;border-radius:7px;color:#b5bac1;flex:none}
.dc-hbtn:hover{color:#fff;background:rgba(78,80,88,.45)}
.dc-hbtn.on{color:#fff;background:rgba(78,80,88,.65)}
.dc-hbtn svg{width:19px;height:19px}
.dc-feed{flex:1;overflow-y:auto;padding:14px 0 8px;min-height:0;scrollbar-width:thin;overscroll-behavior:contain}
.dc-msg{display:flex;gap:14px;padding:2px 16px;position:relative}
.dc-msg.group-start{margin-top:16px}
.dc-msg:hover{background:rgba(4,4,5,.07)}
.dc-msg .avatar-wrap{margin-top:2px}
.dc-gutter{width:40px;flex:none;text-align:right;color:#949ba4;font-size:10.5px;
opacity:0;padding-top:4px;font-variant-numeric:tabular-nums}
.dc-msg:hover .dc-gutter{opacity:1}
.dc-body{flex:1;min-width:0}
.dc-msghead{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dc-author{font-weight:650;font-size:15.5px;color:#f2f3f5}
.dc-author:hover{text-decoration:underline;cursor:default}
.dc-app{background:#5865f2;color:#fff;font-size:10px;font-weight:700;border-radius:4px;padding:1px 5px;text-transform:uppercase}
.dc-chan-tag{color:#949ba4;font-size:11.5px;font-weight:600}
.dc-time{color:#949ba4;font-size:11.5px}
.dc-text{white-space:pre-wrap;word-break:break-word;font-size:15.5px;line-height:1.42;color:#dbdee1}
.dc-reply-ref{display:flex;gap:6px;align-items:center;color:#b5bac1;font-size:13px;
margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-reply-ref b{color:#f2f3f5;font-weight:650}
.dc-img{max-width:min(420px,88%);max-height:340px;border-radius:9px;margin-top:7px;
display:block;cursor:pointer;border:1px solid rgba(0,0,0,.35)}
.dc-att{display:inline-flex;gap:8px;align-items:center;background:#2b2d31;border:1px solid rgba(0,0,0,.4);
border-radius:9px;padding:9px 13px;margin-top:7px;font-size:13.5px;color:#dbdee1}
.dc-att a{color:#00a8fc;text-decoration:none}
.dc-att a:hover{text-decoration:underline}
/* feed media: attachments, stickers, embeds, unfurls (both feeds) */
.md-img{max-width:min(420px,88%);max-height:340px;width:auto;height:auto;
border-radius:9px;margin-top:7px;display:block;cursor:zoom-in;
border:1px solid rgba(0,0,0,.35);background:rgba(0,0,0,.25)}
.md-img.spoiler{filter:blur(22px);cursor:pointer}
.md-video{max-width:min(480px,92%);max-height:360px;width:auto;border-radius:9px;
margin-top:7px;display:block;background:#000;border:1px solid rgba(0,0,0,.4)}
.md-audio{margin-top:7px;display:block;max-width:min(420px,92%);width:100%}
.md-caption{color:#949ba4;font-size:12px;margin-top:3px;word-break:break-word}
.md-file{display:inline-flex;gap:8px;align-items:center;background:#2b2d31;
border:1px solid rgba(0,0,0,.4);border-radius:9px;padding:9px 13px;
margin-top:7px;font-size:13.5px;color:#dbdee1;max-width:92%}
.md-file .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.md-file a{color:#00a8fc;text-decoration:none;flex:none}
.md-file a:hover{text-decoration:underline}
.md-sticker{width:160px;height:160px;object-fit:contain;margin-top:7px;
display:block;cursor:zoom-in}
.md-unfurl-link{display:inline-flex;gap:8px;align-items:center;background:#2b2d31;
border:1px solid rgba(0,0,0,.4);border-radius:9px;padding:8px 12px;
margin-top:7px;font-size:13.5px;color:#00a8fc;text-decoration:none}
.md-unfurl-link:hover{text-decoration:underline}
.md-embed{margin-top:7px;max-width:min(520px,94%);background:#2b2d31;
border:1px solid rgba(0,0,0,.35);border-left:4px solid #4e5058;
border-radius:8px;padding:12px 14px;color:#dbdee1}
.md-embed-provider{color:#949ba4;font-size:11.5px;font-weight:650;
text-transform:uppercase;letter-spacing:.04em;margin-bottom:5px}
.md-embed-author{display:flex;align-items:center;gap:8px;font-size:13.5px;
font-weight:650;margin-bottom:6px}
.md-embed-author img{width:24px;height:24px;border-radius:50%;object-fit:cover}
.md-embed-title{font-size:15px;font-weight:700;line-height:1.35}
.md-embed-title a{color:#00a8fc;text-decoration:none}
.md-embed-title a:hover{text-decoration:underline}
.md-embed-desc{font-size:14px;line-height:1.45;margin-top:5px;
white-space:pre-wrap;word-break:break-word;color:#dbdee1}
.md-embed-fields{display:flex;flex-wrap:wrap;gap:10px 18px;margin-top:9px}
.md-embed-field{min-width:110px;max-width:100%}
.md-embed-field .fn{font-size:12.5px;font-weight:700;color:#f2f3f5}
.md-embed-field .fv{font-size:13.5px;white-space:pre-wrap;word-break:break-word}
.md-embed-main{display:flex;gap:12px;align-items:flex-start}
.md-embed-body{flex:1;min-width:0}
.md-embed-thumb{width:80px;height:80px;object-fit:cover;border-radius:7px;
cursor:zoom-in;flex:none}
.md-embed-img{max-width:100%;max-height:320px;width:auto;height:auto;
border-radius:7px;margin-top:10px;display:block;cursor:zoom-in}
.md-embed .md-video{max-width:100%}
.md-embed-footer{display:flex;align-items:center;gap:7px;color:#949ba4;
font-size:12px;margin-top:10px}
.md-embed-footer img{width:18px;height:18px;border-radius:50%;object-fit:cover}
.media-lightbox{position:fixed;inset:0;z-index:90;background:rgba(4,5,7,.9);
display:flex;flex-direction:column;align-items:center;justify-content:center;
gap:12px;padding:22px;cursor:zoom-out}
.media-lightbox img{max-width:96vw;max-height:86dvh;object-fit:contain;
border-radius:10px;box-shadow:0 18px 60px rgba(0,0,0,.6)}
.media-lightbox .lb-cap{color:#dbdee1;font-size:13.5px;display:flex;gap:14px;
align-items:center;max-width:96vw}
.media-lightbox .lb-cap a{color:#00a8fc;text-decoration:none}
.media-lightbox .lb-cap a:hover{text-decoration:underline}
.dc-reactions{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.dc-reaction{background:rgba(88,101,242,.16);border:1px solid rgba(88,101,242,.5);
border-radius:8px;padding:2px 8px;font-size:13px;color:#dbdee1}
.dc-hover{position:absolute;right:14px;top:-15px;display:none;gap:2px;background:#313338;
border:1px solid rgba(0,0,0,.45);border-radius:8px;padding:2px;z-index:5;box-shadow:0 4px 14px rgba(0,0,0,.35)}
.dc-msg:focus-within .dc-hover,.dc-msg.actions-open .dc-hover{display:flex}
.dc-hover button{padding:4px 8px;border-radius:6px;font-size:14px;color:#b5bac1}
.dc-hover button:hover{background:rgba(78,80,88,.6);color:#fff}
/* Desktop: actions on hover only. Touch: hidden until the message
   is tapped (.actions-open, one at a time) — never every message. */
@media(hover:hover) and (pointer:fine){.dc-msg:hover .dc-hover{display:flex}}
@media(hover:none){.dc-gutter{opacity:.55}
.dc-msg.actions-open{background:rgba(4,4,5,.12)}
.dc-hover{top:-13px;right:8px;padding:1px}
.dc-hover button{padding:5px 7px;font-size:13px;min-width:32px;min-height:32px}}
.dc-divider{display:flex;align-items:center;gap:10px;margin:14px 16px 2px;color:#f23f43;
font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em}
.dc-divider::before,.dc-divider::after{content:"";flex:1;height:1px;background:#f23f43}
.dc-jump{position:absolute;right:18px;bottom:96px;z-index:6;background:#5865f2;color:#fff;
border-radius:999px;padding:8px 15px;font-size:13px;font-weight:700;box-shadow:0 6px 18px rgba(0,0,0,.4)}
.dc-compose{padding:6px 16px calc(14px + env(safe-area-inset-bottom));background:#313338}
.dc-reply-banner{display:flex;align-items:center;gap:10px;background:#2b2d31;
border-radius:9px 9px 0 0;padding:8px 13px;font-size:13px;color:#b5bac1}
.dc-reply-banner .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dc-inputrow{display:flex;align-items:flex-end;gap:9px;background:#383a40;border-radius:10px;padding:7px 8px 7px 13px}
.dc-reply-banner + .dc-inputrow{border-radius:0 0 10px 10px}
.dc-inputrow textarea{flex:1;background:transparent;border:0;min-height:26px;max-height:150px;
padding:5px 0;resize:none;font-size:15.5px}
.dc-inputrow textarea:focus{box-shadow:none}
.dc-inputrow select{background:#2b2d31;border-color:transparent;min-height:36px;max-width:150px;font-size:13.5px}
.dc-send{width:38px;height:38px;flex:none;display:grid;place-items:center;border-radius:8px;color:#b5bac1}
.dc-send:hover{color:#fff;background:rgba(88,101,242,.5)}
.dc-send svg{width:19px;height:19px}
.dc-compose-meta{display:flex;gap:10px;align-items:center;color:#949ba4;font-size:11.5px;padding:6px 3px 0;flex-wrap:nowrap;white-space:nowrap}
.dc-compose-hint{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dc-compose-meta .spacer{flex:1}
/* compose @/# mention autocomplete */
.mention-wrap{position:relative;flex:1;min-width:0}
.mention-wrap textarea{width:100%}
.dc-inputrow .mention-wrap textarea{width:100%}
.mention-menu{position:absolute;left:0;right:0;bottom:calc(100% + 8px);z-index:60;
background:#111214;border:1px solid rgba(255,255,255,.08);border-radius:10px;
box-shadow:0 12px 32px rgba(0,0,0,.55);max-height:264px;overflow-y:auto;padding:6px}
.mention-menu[hidden]{display:none}
.mention-head{color:#949ba4;font-size:11px;font-weight:750;letter-spacing:.06em;
text-transform:uppercase;padding:6px 8px 4px}
.mention-row{display:flex;align-items:center;gap:10px;width:100%;text-align:left;
padding:7px 8px;border-radius:7px;color:#dbdee1;font-size:14.5px}
.mention-row:hover,.mention-row.active{background:rgba(88,101,242,.35);color:#fff}
.mention-row .grow{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mention-row .sub{color:#949ba4;font-size:12.5px}
.mention-row.active .sub{color:#c9cdf5}
.mention-hash{width:32px;height:32px;flex:none;display:grid;place-items:center;
border-radius:50%;background:#2b2d31;color:#b5bac1;font-size:18px}
.mention-empty{color:#949ba4;font-size:13.5px;padding:10px 8px}
.dc-members{background:#2b2d31;overflow-y:auto;padding:14px 9px;min-height:0;scrollbar-width:thin}
.dc-members .dc-cat{padding-top:8px}
.dc-member{display:flex;align-items:center;gap:10px;padding:5px 8px;border-radius:7px;color:#b5bac1;font-size:14.5px;font-weight:550}
.dc-member:hover{background:rgba(78,80,88,.3);color:#f2f3f5}
.dc-member .grow{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-member .sub{font-size:11.5px;color:#949ba4;font-weight:500}
.dc-member.offline{opacity:.42}
.dc-skel{padding:8px 16px}
.dc-skel .sk{height:42px;margin-bottom:12px;background:linear-gradient(100deg,#2b2d31 40%,#383a40 50%,#2b2d31 60%);background-size:200% 100%}
.dc-empty{padding:44px 24px;text-align:center;color:#949ba4}
.dc-empty h3{color:#f2f3f5;font-size:17px;margin-bottom:5px}
.dc-drawer-btn{display:none}
.dc-scrim{display:none}
@media(max-width:1100px){.dc-shell{grid-template-columns:220px minmax(0,1fr) 190px}
.dc-shell.no-members{grid-template-columns:220px minmax(0,1fr)}}
@media(max-width:820px){
.server-context{padding:10px 12px;margin-bottom:12px;gap:9px}
.dc-shell,.dc-shell.no-members{grid-template-columns:minmax(0,1fr)}
.dc-side{position:fixed;top:0;bottom:0;left:0;width:min(82vw,300px);z-index:55;
transform:translateX(-105%);transition:transform .22s ease;box-shadow:8px 0 30px rgba(0,0,0,.5)}
.dc-shell.drawer-open .dc-side{transform:none}
.dc-scrim{display:block;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:54;opacity:0;pointer-events:none;transition:opacity .22s}
.dc-shell.drawer-open .dc-scrim{opacity:1;pointer-events:auto}
.dc-members{display:none}
.dc-drawer-btn{display:grid}
.dc-head .topic{display:none}
.dc-head .search{flex:1}
body.lv-page #main{padding-bottom:calc(64px + env(safe-area-inset-bottom))}
body.lv-full #main{padding-bottom:0}
.dc-msg{padding-left:12px;padding-right:12px;gap:10px}
}
@media(min-width:901px){.modal-backdrop{place-items:center;padding:24px}
.modal{border-radius:22px}}
@media(max-width:900px){
#app{grid-template-columns:minmax(0,1fr)}
#sidebar{display:none}
#topbar{flex-wrap:wrap;padding:12px 16px;gap:10px}
#topbar .brand{display:flex;flex:1}
.page-head{display:none}
.server-picker{order:5;flex:1 1 100%}
.server-picker select{flex:1;max-width:none}
.status-pill{padding:7px 11px}
#main{padding:18px 15px 110px}
#bottomnav{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:40;
overflow-x:auto;scrollbar-width:none;gap:2px;
padding:8px 10px calc(8px + env(safe-area-inset-bottom));
background:rgba(10,11,14,.88);backdrop-filter:blur(18px);
border-top:1px solid var(--line)}
#bottomnav::-webkit-scrollbar{display:none}
#bottomnav .nav-btn{flex-direction:column;gap:3px;width:auto;flex:1 0 auto;
padding:7px 10px;font-size:10.5px;border-radius:12px;text-align:center}
#bottomnav .nav-btn svg{width:20px;height:20px}
#bottomnav .nav-btn.active::before{display:none}
#toast{bottom:calc(92px + env(safe-area-inset-bottom))}
.grid.bots{grid-template-columns:1fr}
.grid.stats{grid-template-columns:repeat(2,1fr)}
.select-row{flex-wrap:wrap}
.select-row select{max-width:none;flex:1}
}
@media(min-width:901px){.mobile-only{display:none!important}}
</style></head><body>
<div id="boot" class="center-wrap"><div class="skeleton" aria-label="Loading">
<div class="sk" style="height:54px"></div><div class="sk" style="height:150px"></div>
<div class="sk" style="height:110px"></div><div class="sk" style="height:110px"></div>
</div></div>
<div id="login" class="center-wrap" hidden><div class="login-card">
<div class="brand"><div class="brand-mark">J</div>
<div><h1>jarvis-army</h1><div class="brand-sub">control dashboard</div></div></div>
<p class="login-sub">Enter your dashboard token to manage the army.</p>
<input id="token" type="password" autocomplete="current-password"
placeholder="Dashboard token" aria-label="Dashboard token">
<div class="login-err" id="err" role="alert"></div>
<button class="btn primary block" id="loginbtn">Open dashboard</button>
<p class="note" style="text-align:center">The token is your DASHBOARD_TOKEN setting. It never leaves this server.</p>
</div></div>
<div id="app" hidden>
<aside id="sidebar">
<div class="brand"><div class="brand-mark">J</div>
<div><div class="brand-name">jarvis-army</div>
<div class="brand-sub" id="brand-sub">control dashboard</div></div></div>
<div class="nav-label">Manage</div>
<nav id="nav" aria-label="Dashboard"></nav>
<div class="sidebar-foot">
<div class="status-pill" id="side-status"></div>
<button class="btn ghost" id="logout-side" style="justify-content:flex-start"></button>
</div>
</aside>
<div id="content">
<header id="topbar">
<div class="brand"><div class="brand-mark">J</div>
<div><div class="brand-name">jarvis-army</div>
<div class="brand-sub" id="brand-sub-mobile">control dashboard</div></div></div>
<div class="page-head"><h1 id="page-title">Overview</h1><p id="page-sub"></p></div>
<div class="server-picker" id="server-picker"></div>
<div class="status-pill" id="status-pill"></div>
<button class="icon-btn" id="refresh" title="Refresh" aria-label="Refresh"></button>
<button class="icon-btn mobile-only" id="logout-top" title="Log out" aria-label="Log out"></button>
</header>
<main id="main"></main>
</div>
<nav id="bottomnav" aria-label="Dashboard"></nav>
</div>
<noscript><div class="center-wrap"><p>This dashboard needs JavaScript.</p></div></noscript>
<div id="toast" role="status"></div>
<script nonce="${nonce}">${CLIENT_JS}</` + `script>
</body></html>`;
}

export const pageHtml = dashboardPageHtml;

const COMMAND_CATALOG_JSON = JSON.stringify(COMMAND_CATALOG)
  .replace(/</g, '\\u003c');
const COMMAND_GROUPS_JSON = JSON.stringify(COMMAND_GROUPS);
const CLIENT_JS = `
var COMMAND_CATALOG = ${COMMAND_CATALOG_JSON};
var COMMAND_GROUPS = ${COMMAND_GROUPS_JSON};
var S = null, CSRF = null, PAGE = 'overview', SERVER = 'all';
var CH_SEARCH = '', CH_FILTER = 'all', BOT_SEARCH = '', BOT_FILTER = 'all';
var USER_SEARCH = '', USER_SORT = 'recent';
var EXPANDED = {}, EXPANDED_USER = {}, USER_CHANNEL = {};
var LOGS = null, LOG_LEVEL = '', LOG_N = 100, LOG_LOADING = false;
var SAVING = false, CREATE_MEMBERS = {}, PENDING_ANCHOR = null;

var ICONS = {
  overview: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M14 14h7v7h-7z', 'M3 14h7v7H3z'],
  bots: ['M5 5h14v14H5z', 'M9.5 9.5h5v5h-5z', 'M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3'],
  users: ['M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  takeover: ['M12 2a7 7 0 0 1 7 7c0 2.4-1.2 4.2-2.6 5.6L12 22l-4.4-7.4C6.2 13.2 5 11.4 5 9a7 7 0 0 1 7-7z', 'M9 9h.01M15 9h.01'],
  live: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  chat: ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'],
  voice: ['M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z', 'M19 10v1a7 7 0 0 1-14 0v-1', 'M12 18v4'],
  personalities: ['M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5l-1.9-4.6L5.5 9l4.6-1.4z', 'M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z'],
  groups: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  servers: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9 11.5l2 2 4-4.5'],
  migration: ['M5 12h14', 'M13 6l6 6-6 6', 'M5 5v14'],
  invite: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
  religion: ['M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z', 'M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z'],
  logs: ['M4 6h16', 'M4 12h16', 'M4 18h10'],
  ai: ['M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5l-1.9-4.6L5.5 9l4.6-1.4z', 'M5 19l.7 1.8L7.5 21.5l-1.8.7L5 24l-.7-1.8L2.5 21.5l1.8-.7z'],
  commands: ['M4 17l6-6-6-6', 'M12 19h8'],
  settings: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1.5 14h5', 'M9.5 8h5', 'M17.5 16h5'],
  refresh: ['M23 4v6h-6', 'M1 20v-6h6', 'M3.5 9a9 9 0 0 1 14.9-3.4L23 10', 'M1 14l4.6 4.4A9 9 0 0 0 20.5 15'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  search: ['M21 21l-4.35-4.35'],
  chevron: ['M6 9l6 6 6-6'],
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  zap: ['M13 2L3 14h7l-1 8 10-12h-7z'],
  flame: ['M12 22c4 0 7-2.9 7-6.8 0-3-2-5.2-3.5-7C14 6.5 13 4.5 13 2c-3 2-5 4.6-5 7-1-.7-1.7-1.7-2-3-1.2 1.4-2 3.4-2 5.2C4 15.4 7.6 22 12 22z'],
  eye: ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z'],
  alert: ['M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'],
  moon: ['M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'],
  sun: ['M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4'],
  hash: ['M4 9h16', 'M4 15h16', 'M10 3L8 21', 'M16 3l-2 18'],
  volume: ['M11 5L6 9H2v6h4l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 5.5a9 9 0 0 1 0 13'],
  heart: ['M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z'],
  star: ['M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1z'],
  x: ['M18 6L6 18', 'M6 6l12 12'],
  plus: ['M12 5v14', 'M5 12h14'],
  send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
  database: ['M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z', 'M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5', 'M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3'],
  bell: ['M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.7 21a2 2 0 0 1-3.4 0'],
  pause: ['M9 5v14', 'M15 5v14'],
  expand: ['M8 3H5a2 2 0 0 0-2 2v3', 'M16 3h3a2 2 0 0 1 2 2v3', 'M16 21h3a2 2 0 0 0 2-2v-3', 'M8 21H5a2 2 0 0 1-2-2v-3'],
  trash: ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6']
};
var ICON_CIRCLES = {
  users: [[9, 7, 4]], groups: [[9, 7, 4]], search: [[11, 11, 7]],
  eye: [[12, 12, 3]]
};

function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function icon(name) {
  var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  (ICONS[name] || ICONS.activity).forEach(function (d) {
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  });
  (ICON_CIRCLES[name] || []).forEach(function (c) {
    var circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', c[0]); circle.setAttribute('cy', c[1]);
    circle.setAttribute('r', c[2]);
    svg.appendChild(circle);
  });
  return svg;
}
var toastTimer = null;
function toast(msg, isErr) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.className = ''; }, 3200);
}
function api(path, opts) {
  opts = opts || {};
  opts.headers = Object.assign({ 'content-type': 'application/json' },
    opts.headers || {});
  if (CSRF && opts.method && opts.method !== 'GET') {
    opts.headers['x-csrf-token'] = CSRF;
  }
  return fetch(path, opts).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (body) {
      return { status: r.status, body: body };
    });
  }).catch(function () { return { status: 0, body: {} }; });
}
function busy(on) {
  SAVING = on;
  document.getElementById('main').classList.toggle('busy', on);
}
function refreshSettings() {
  return api('/api/settings').then(function (r) {
    if (r.status === 200) { S = r.body.settings; CSRF = r.body.csrfToken || CSRF; }
    render();
  });
}
function save(patch, quiet) {
  busy(true);
  return api('/api/settings', {
    method: 'POST', body: JSON.stringify({ patch: patch })
  }).then(function (r) {
    busy(false);
    if (r.status === 200) {
      S = r.body.settings; CSRF = r.body.csrfToken || CSRF;
      if (!quiet) toast('Saved');
      render();
    } else {
      toast('Not saved: ' + ((r.body.errors
        || [r.body.error || 'error ' + r.status]).join(', ')), true);
      render();
    }
  });
}
function act(action, params, opts) {
  opts = opts || {};
  if (opts.confirmMsg && !confirm(opts.confirmMsg)) return Promise.resolve();
  busy(true);
  return api('/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: action, params: params || {} })
  }).then(function (r) {
    busy(false);
    if (r.status === 501) {
      toast('That action is not wired up on the server yet', true);
      return r;
    }
    if (r.status !== 200) {
      var failText = (r.body.errors
        || [r.body.error || 'error ' + r.status]).join('\\n');
      if (failText.length > 140) {
        showDataModal('That failed', failText);
      } else {
        toast('Failed: ' + failText, true);
      }
      return r;
    }
    if (opts.showData) showDataModal(opts.showData, r.body.data);
    else toast(opts.successMsg || 'Done');
    if (opts.onDone) opts.onDone(r.body.data);
    if (opts.reload !== false) return refreshSettings().then(function () { return r; });
    render();
    return r;
  });
}
function showDataModal(title, data) {
  var lines = [];
  function walk(v, prefix) {
    if (v == null) return;
    if (typeof v === 'string' || typeof v === 'number'
      || typeof v === 'boolean') {
      lines.push(prefix ? prefix + ': ' + v : String(v));
    } else if (Array.isArray(v)) {
      if (!v.length) lines.push(prefix ? prefix + ': (empty)' : '(empty)');
      v.forEach(function (item) { walk(item, prefix); });
    } else if (typeof v === 'object') {
      Object.keys(v).forEach(function (k) {
        if (k === 'ok') return;
        walk(v[k], prefix ? prefix + ' ' + k : k);
      });
    }
  }
  walk(data, '');
  var body = el('div', 'prewrap',
    lines.length ? lines.join('\\n') : 'Nothing stored.');
  modal(title, '', body);
}
function modal(title, sub, bodyEl) {
  closeModal();
  var backdrop = el('div', 'modal-backdrop');
  backdrop.id = 'modal-backdrop';
  var box = el('div', 'modal');
  var head = el('div', 'modal-head');
  var titles = el('div');
  titles.appendChild(el('h2', '', title));
  if (sub) titles.appendChild(el('p', '', sub));
  var close = el('button', 'icon-btn close-x');
  close.appendChild(icon('x'));
  close.setAttribute('aria-label', 'Close');
  close.onclick = closeModal;
  head.appendChild(titles); head.appendChild(close);
  box.appendChild(head); box.appendChild(bodyEl);
  backdrop.appendChild(box);
  backdrop.onclick = function (e) { if (e.target === backdrop) closeModal(); };
  document.body.appendChild(backdrop);
}
function closeModal() {
  var old = document.getElementById('modal-backdrop');
  if (old) old.remove();
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeModal();
});

// --- data helpers -----------------------------------------------------
function bots() { return S.bots || []; }
function botById(id) {
  return bots().filter(function (b) { return b.id === id; })[0] || null;
}
function botName(bot) {
  return bot ? (bot.displayName || bot.label || bot.id) : 'unknown bot';
}
function botStatus(bot) {
  if (!bot.enabled) return { label: 'disabled', cls: 'red', dot: 'off' };
  if (!bot.online) return { label: 'offline', cls: '', dot: 'off' };
  if (bot.asleep) return { label: 'asleep', cls: 'amber', dot: 'warn' };
  return { label: 'online', cls: 'green', dot: 'on' };
}
function serversList() {
  var byId = {};
  (S.servers || []).forEach(function (srv) { byId[srv.id] = srv; });
  Object.keys(S.guilds || {}).forEach(function (id) {
    if (!byId[id]) {
      byId[id] = {
        id: id, name: S.guilds[id].name || 'Server',
        iconUrl: S.guilds[id].iconUrl || null, memberCount: null,
        channels: []
      };
    }
  });
  return Object.keys(byId).map(function (id) { return byId[id]; })
    .sort(function (a, b) { return a.name.localeCompare(b.name); });
}
function serverById(id) {
  return serversList().filter(function (s) { return s.id === id; })[0] || null;
}
function guildCfg(id) { return (S.guilds || {})[id] || {}; }
// Per-server scoping: these pages always show ONE server (the
// picker auto-selects instead of offering All). Overview and
// Servers keep All; Bots/Personalities/Invite/Religion/Free AI
// are army-wide by nature and also allow All.
var SCOPED_PAGES = { users: 1, chat: 1, takeover: 1, live: 1,
  voice: 1, groups: 1, settings: 1, logs: 1, commands: 1 };
function pageScoped() { return Boolean(SCOPED_PAGES[PAGE]); }
function whitelistStatusOf(id) {
  var rows = (S.whitelist && S.whitelist.servers) || [];
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].guildId === id) return rows[i].status || 'unknown';
  }
  return 'unknown';
}
function defaultServerId() {
  var servers = serversList();
  var pick = servers.filter(function (srv) {
    return srv.motherPresent !== false
      && whitelistStatusOf(srv.id) === 'approved';
  })[0] || servers.filter(function (srv) {
    return srv.motherPresent !== false;
  })[0] || servers[0];
  return pick ? pick.id : null;
}
function persistUi() {
  try {
    localStorage.setItem('jarvis-server', SERVER);
    localStorage.setItem('jarvis-page', PAGE);
  } catch (e) { /* private mode: selection just will not stick */ }
}
function restoreUi() {
  try {
    var page = localStorage.getItem('jarvis-page');
    if (page && PAGE_TITLES[page]) PAGE = page;
    var server = localStorage.getItem('jarvis-server');
    if (server) SERVER = server;
  } catch (e) { /* ignore */ }
}
function ensureServerScope() {
  if (SERVER !== 'all' && !serverById(SERVER)) SERVER = 'all';
  if (pageScoped() && SERVER === 'all') {
    var fallback = defaultServerId();
    if (fallback) SERVER = fallback;
  }
  persistUi();
}
function scopedUsers() {
  var users = S.users || [];
  if (SERVER === 'all') return users;
  return users.filter(function (u) {
    return (u.guildIds || []).indexOf(SERVER) >= 0;
  });
}
function serverContextBar() {
  var current = SERVER === 'all' ? null : serverById(SERVER);
  if (!current) return null;
  var bar = el('div', 'server-context');
  bar.appendChild(avatarEl(current.name, current.iconUrl, 40, true));
  var text = el('div');
  text.appendChild(el('div', 'sc-name', current.name));
  var status = whitelistStatusOf(current.id);
  var bits = [fmtNum(current.memberCount) + ' members',
    visibleChannels('text').length + ' text channels',
    (current.botsPresent || []).length + ' bots in'];
  if (current.motherPresent === false) bits.push('mother not in');
  text.appendChild(el('div', 'sc-meta', bits.join(' \\u00b7 ')));
  bar.appendChild(text);
  bar.appendChild(el('span', 'sc-spacer'));
  bar.appendChild(badge(status,
    status === 'approved' ? 'green'
      : status === 'pending' ? 'amber'
      : status === 'denied' ? 'red' : ''));
  return bar;
}
function accessOf(guildId) {
  return guildCfg(guildId).channelAccess
    || { mode: 'all', text: [], voice: [], blacklist: [] };
}
var TEXT_TYPES = ['text', 'announcement', 'public-thread',
  'private-thread', 'announcement-thread', 'forum', 'media', null];
function isVoiceType(type) { return type === 'voice' || type === 'stage'; }
function channelList() {
  var byId = {};
  serversList().forEach(function (srv) {
    (srv.channels || []).forEach(function (ch) {
      byId[ch.id] = {
        id: ch.id, name: ch.name, type: ch.type,
        parentName: ch.parentName, guildId: srv.id, guildName: srv.name,
        voiceMembers: ch.voiceMembers || []
      };
    });
  });
  Object.keys(S.channels || {}).forEach(function (id) {
    var cfg = S.channels[id];
    var base = byId[id] || { id: id };
    base.name = base.name || cfg.name || null;
    base.type = base.type || cfg.type || null;
    base.guildId = base.guildId || cfg.guildId || null;
    base.guildName = base.guildName || cfg.guildName
      || (base.guildId && serverById(base.guildId)
        ? serverById(base.guildId).name : null);
    base.parentName = base.parentName || null;
    base.configured = true;
    base.blacklistedFlag = Boolean(cfg.blacklisted);
    byId[id] = base;
  });
  return Object.keys(byId).map(function (id) {
    var ch = byId[id];
    ch.name = ch.name || 'Unnamed channel';
    ch.blacklisted = Boolean(ch.blacklistedFlag)
      || (ch.guildId
        && (accessOf(ch.guildId).blacklist || []).indexOf(ch.id) >= 0);
    return ch;
  }).filter(function (ch) { return ch.type !== 'category'; })
    .sort(function (a, b) {
      return String(a.guildName || '').localeCompare(String(b.guildName || ''))
        || String(a.parentName || '').localeCompare(String(b.parentName || ''))
        || a.name.localeCompare(b.name);
    });
}
function visibleChannels(kind) {
  return channelList().filter(function (ch) {
    if (SERVER !== 'all' && ch.guildId !== SERVER) return false;
    if (kind === 'voice') return isVoiceType(ch.type);
    if (kind === 'text') return !isVoiceType(ch.type);
    return true;
  });
}
function fmtNum(n) {
  if (n == null) return '\\u2014';
  return Number(n).toLocaleString('en-US');
}
function fmtUptime(sec) {
  if (sec == null) return null;
  sec = Math.floor(sec);
  var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600);
  var m = Math.floor(sec % 3600 / 60);
  if (d) return d + 'd ' + h + 'h';
  if (h) return h + 'h ' + m + 'm';
  return Math.max(1, m) + 'm';
}
function fmtAgo(iso) {
  if (!iso) return 'never seen';
  var then = new Date(iso).getTime();
  if (!isFinite(then)) return 'last seen unknown';
  var diff = Math.max(0, Date.now() - then);
  var mins = Math.floor(diff / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return mins + 'm ago';
  var hours = Math.floor(mins / 60);
  if (hours < 24) return hours + 'h ago';
  var days = Math.floor(hours / 24);
  if (days < 30) return days + 'd ago';
  return new Date(iso).toLocaleDateString();
}
function fmtDateTime(iso) {
  if (!iso) return 'unknown date';
  var d = new Date(iso);
  if (!isFinite(d.getTime())) return String(iso).slice(0, 40);
  return d.toLocaleDateString() + ' '
    + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtBytes(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
function patchChannel(id, fields) {
  var patch = { channels: {} };
  patch.channels[id] = fields;
  return save(patch);
}
function patchGuild(id, fields) {
  var patch = { guilds: {} };
  patch.guilds[id] = fields;
  return save(patch);
}
function patchBot(id, fields) {
  var entry = { id: id };
  Object.assign(entry, fields);
  return save({ bots: [entry] });
}
function patchUser(id, controls) {
  return save({ users: [{ id: id, controls: controls }] });
}

// --- components -------------------------------------------------------
function badge(text, cls) { return el('span', 'badge ' + (cls || ''), text); }
function safeImg(url) {
  return typeof url === 'string'
    && (url.indexOf('https://cdn.discordapp.com/') === 0
      || url.indexOf('https://media.discordapp.net/') === 0);
}
function avatarEl(name, url, size, square) {
  var wrap = el('span', 'avatar-wrap');
  var box = el('span', 'avatar' + (square ? ' sq' : ''),
    (name || '?').trim().charAt(0).toUpperCase() || '?');
  box.style.width = size + 'px'; box.style.height = size + 'px';
  box.style.fontSize = Math.round(size * 0.42) + 'px';
  if (safeImg(url)) {
    var img = document.createElement('img');
    img.src = url; img.alt = ''; img.loading = 'lazy';
    img.onerror = function () { img.remove(); };
    box.appendChild(img);
  }
  wrap.appendChild(box);
  return wrap;
}
function botAvatar(bot, size) {
  var wrap = avatarEl(botName(bot), bot.avatarUrl, size);
  var dot = el('span', 'dot ' + botStatus(bot).dot);
  wrap.appendChild(dot);
  return wrap;
}
// --- feed media rendering (Live Chat + Takeover) --------------------
// Attachments, stickers, embeds, Tenor/Giphy unfurls. Server
// already allowlisted every URL; safeMediaUrl re-checks before
// anything reaches a src/href. DOM is built with textContent
// only, same as the rest of the client.
var MEDIA_HOSTS = ['cdn.discordapp.com', 'media.discordapp.net',
  'media.tenor.com', 'tenor.com', 'i.giphy.com', 'media.giphy.com',
  'giphy.com'];
function safeMediaUrl(url) {
  if (typeof url !== 'string') return false;
  for (var i = 0; i < MEDIA_HOSTS.length; i++) {
    var prefix = 'https://' + MEDIA_HOSTS[i];
    if (url === prefix || url.indexOf(prefix + '/') === 0
      || url.indexOf(prefix + '?') === 0) return true;
  }
  return false;
}
function mediaExtOf(value) {
  var clean = String(value || '').split('?')[0].split('#')[0];
  var dot = clean.lastIndexOf('.');
  return dot > 0 ? clean.slice(dot + 1).toLowerCase() : '';
}
function mediaKindOf(a) {
  if (!a) return 'file';
  if (['image', 'video', 'audio', 'file'].indexOf(a.kind) >= 0) {
    return a.kind;
  }
  var type = String(a.contentType || '').toLowerCase();
  if (type.indexOf('image/') === 0 && type !== 'image/svg+xml') {
    return 'image';
  }
  if (type.indexOf('video/') === 0) return 'video';
  if (type.indexOf('audio/') === 0) return 'audio';
  var ext = mediaExtOf(a.name) || mediaExtOf(a.url);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp']
    .indexOf(ext) >= 0) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v'].indexOf(ext) >= 0) return 'video';
  if (['mp3', 'ogg', 'wav', 'm4a', 'flac', 'opus'].indexOf(ext) >= 0) {
    return 'audio';
  }
  return 'file';
}
var LIGHTBOX_KEY = null;
function closeLightbox() {
  var old = document.getElementById('media-lightbox');
  if (old) old.remove();
  if (LIGHTBOX_KEY && document.removeEventListener) {
    document.removeEventListener('keydown', LIGHTBOX_KEY);
  }
  LIGHTBOX_KEY = null;
}
function openLightbox(url, caption) {
  if (!safeMediaUrl(url)) return;
  closeLightbox();
  var box = el('div', 'media-lightbox');
  box.id = 'media-lightbox';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', caption || 'image');
  var img = document.createElement('img');
  img.src = url;
  img.alt = caption || 'image';
  box.appendChild(img);
  var cap = el('div', 'lb-cap');
  if (caption) cap.appendChild(el('span', '', caption));
  var open = el('a', '', 'open original');
  open.href = url;
  open.target = '_blank';
  open.rel = 'noopener noreferrer';
  open.onclick = function (e) { e.stopPropagation(); };
  cap.appendChild(open);
  box.appendChild(cap);
  box.onclick = closeLightbox;
  LIGHTBOX_KEY = function (e) {
    if (e.key === 'Escape') closeLightbox();
  };
  if (document.addEventListener) {
    document.addEventListener('keydown', LIGHTBOX_KEY);
  }
  document.body.appendChild(box);
}
function mediaImg(url, alt, cls, dims, spoiler) {
  var img = document.createElement('img');
  img.className = cls + (spoiler ? ' spoiler' : '');
  img.src = url;
  img.alt = alt || 'image';
  img.title = spoiler ? 'spoiler - click to reveal' : (alt || '');
  img.loading = 'lazy';
  if (dims && dims.width) img.width = dims.width;
  if (dims && dims.height) img.height = dims.height;
  img.onerror = function () { img.remove(); };
  img.onclick = function () {
    if (spoiler && img.className.indexOf('spoiler') >= 0) {
      img.className = cls;
      img.title = alt || '';
      return;
    }
    openLightbox(url, alt);
  };
  return img;
}
function mediaVideo(url, dims, gifLike) {
  var video = document.createElement('video');
  video.className = 'md-video';
  video.src = url;
  video.controls = true;
  video.preload = 'metadata';
  video.playsInline = true;
  if (gifLike) {
    // Tenor/Giphy mp4s are GIFs in a video container: loop muted
    // like Discord, controls stay available.
    video.autoplay = true;
    video.muted = true;
    video.loop = true;
  }
  return video;
}
function mediaFileChip(name, url, size) {
  var chip = el('div', 'md-file');
  chip.appendChild(el('span', 'nm', name || 'attachment'));
  if (size != null) chip.appendChild(el('span', 'md-caption',
    fmtBytes(size)));
  if (safeMediaUrl(url)) {
    var link = el('a', '', 'download');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    chip.appendChild(link);
  }
  return chip;
}
function attachmentEl(a) {
  var kind = mediaKindOf(a);
  var url = safeMediaUrl(a.url) ? a.url
    : safeMediaUrl(a.proxyUrl) ? a.proxyUrl : null;
  if (!url) return mediaFileChip(a.name, null, a.size);
  if (kind === 'image') {
    return mediaImg(url, a.description || a.name, 'md-img', a,
      a.spoiler === true);
  }
  if (kind === 'video' || kind === 'audio') {
    var wrap = el('div', 'md-wrap');
    if (kind === 'video') {
      wrap.appendChild(mediaVideo(url, a, false));
    } else {
      var audio = document.createElement('audio');
      audio.className = 'md-audio';
      audio.src = url;
      audio.controls = true;
      audio.preload = 'metadata';
      wrap.appendChild(audio);
    }
    wrap.appendChild(el('div', 'md-caption',
      (a.name || kind) + (a.size != null
        ? ' - ' + fmtBytes(a.size) : '')));
    return wrap;
  }
  return mediaFileChip(a.name, url, a.size);
}
function stickerEl(st) {
  if (!safeMediaUrl(st.url) || st.format === 'lottie') {
    return mediaFileChip('sticker: ' + (st.name || 'sticker'),
      null, null);
  }
  return mediaImg(st.url, st.name || 'sticker', 'md-sticker',
    null, false);
}
function embedEl(e) {
  var cardEl = el('div', 'md-embed');
  if (typeof e.color === 'string' && e.color.length === 7
    && e.color.charAt(0) === '#'
    && /^[0-9a-f]+$/.test(e.color.slice(1).toLowerCase())) {
    cardEl.style.borderLeftColor = e.color;
  }
  var main = el('div', 'md-embed-main');
  var body = el('div', 'md-embed-body');
  if (e.provider) {
    body.appendChild(el('div', 'md-embed-provider', e.provider));
  }
  if (e.author && (e.author.name || e.author.iconUrl)) {
    var author = el('div', 'md-embed-author');
    if (safeMediaUrl(e.author.iconUrl)) {
      var icon = document.createElement('img');
      icon.src = e.author.iconUrl;
      icon.alt = '';
      icon.loading = 'lazy';
      icon.onerror = function () { icon.remove(); };
      author.appendChild(icon);
    }
    if (e.author.name) {
      author.appendChild(el('span', '', e.author.name));
    }
    body.appendChild(author);
  }
  if (e.title) {
    var title = el('div', 'md-embed-title');
    if (safeMediaUrl(e.url)) {
      var link = el('a', '', e.title);
      link.href = e.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      title.appendChild(link);
    } else {
      title.textContent = e.title;
    }
    body.appendChild(title);
  }
  if (e.description) {
    body.appendChild(el('div', 'md-embed-desc', e.description));
  }
  if (e.fields && e.fields.length) {
    var fields = el('div', 'md-embed-fields');
    e.fields.forEach(function (f) {
      var field = el('div', 'md-embed-field');
      if (f.name) field.appendChild(el('div', 'fn', f.name));
      if (f.value) field.appendChild(el('div', 'fv', f.value));
      fields.appendChild(field);
    });
    body.appendChild(fields);
  }
  main.appendChild(body);
  // A gifv/video embed's thumbnail is the same GIF paused;
  // showing both doubles it.
  if (!e.video && e.thumbnail && safeMediaUrl(e.thumbnail.url)) {
    main.appendChild(mediaImg(e.thumbnail.url,
      e.title || 'thumbnail', 'md-embed-thumb', e.thumbnail, false));
  }
  cardEl.appendChild(main);
  if (e.video && safeMediaUrl(e.video.url)) {
    var gifLike = e.type === 'gifv'
      || e.video.url.indexOf('tenor.com') >= 0
      || e.video.url.indexOf('giphy.com') >= 0;
    cardEl.appendChild(mediaVideo(e.video.url, e.video, gifLike));
  } else if (e.image && safeMediaUrl(e.image.url)) {
    cardEl.appendChild(mediaImg(e.image.url, e.title || 'image',
      'md-embed-img', e.image, false));
  }
  if (e.footer && (e.footer.text || e.footer.iconUrl)) {
    var footer = el('div', 'md-embed-footer');
    if (safeMediaUrl(e.footer.iconUrl)) {
      var ficon = document.createElement('img');
      ficon.src = e.footer.iconUrl;
      ficon.alt = '';
      ficon.loading = 'lazy';
      ficon.onerror = function () { ficon.remove(); };
      footer.appendChild(ficon);
    }
    if (e.footer.text) {
      footer.appendChild(el('span', '', e.footer.text));
    }
    cardEl.appendChild(footer);
  }
  return cardEl;
}
function unfurlEl(md) {
  var label = (md.source === 'tenor' ? 'Tenor' : 'Giphy') + ' GIF';
  if (md.kind === 'image' && safeMediaUrl(md.url)) {
    return mediaImg(md.url, label, 'md-img', null, false);
  }
  if (md.kind === 'video' && safeMediaUrl(md.url)) {
    return mediaVideo(md.url, null, true);
  }
  if (!safeMediaUrl(md.url)) return null;
  var link = el('a', 'md-unfurl-link', label + ' - open');
  link.href = md.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
function mediaLabel(m) {
  if (!m) return 'an earlier message';
  if (m.content) return m.content.slice(0, 90);
  if (m.stickers && m.stickers.length) return 'sticker';
  if (m.embeds && m.embeds.length) {
    return m.embeds[0].title || 'embed';
  }
  if (m.media && m.media.length) return 'GIF';
  if (m.attachments && m.attachments.length) {
    var kind = mediaKindOf(m.attachments[0]);
    return kind === 'image' ? 'image' : kind;
  }
  return 'message';
}
function mediaEls(m) {
  var out = [];
  (m.attachments || []).forEach(function (a) {
    out.push(attachmentEl(a));
  });
  (m.stickers || []).forEach(function (st) {
    out.push(stickerEl(st));
  });
  (m.embeds || []).forEach(function (e) { out.push(embedEl(e)); });
  (m.media || []).forEach(function (md) {
    var node = unfurlEl(md);
    if (node) out.push(node);
  });
  return out;
}
function btn(label, cls, onclick, iconName) {
  var b = el('button', 'btn ' + (cls || ''));
  if (iconName) b.appendChild(icon(iconName));
  if (label) b.appendChild(el('span', '', label));
  b.onclick = onclick;
  return b;
}
function card(anchor) {
  var c = el('div', 'card');
  if (anchor) c.dataset.anchor = anchor;
  return c;
}
function cardHead(title, desc) {
  var head = el('div', 'card-head');
  var titles = el('div');
  titles.appendChild(el('h2', '', title));
  if (desc) titles.appendChild(el('p', '', desc));
  head.appendChild(titles);
  head.appendChild(el('div', 'spacer'));
  return head;
}
function switchBtn(value, onChange, label) {
  var sw = el('button', 'switch');
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', value ? 'true' : 'false');
  if (label) sw.setAttribute('aria-label', label);
  sw.onclick = function () { onChange(!value); };
  return sw;
}
function toggleRow(label, desc, value, onChange, anchor) {
  var row = el('div', 'toggle-row');
  if (anchor) row.dataset.anchor = anchor;
  var grow = el('div', 'grow');
  grow.appendChild(el('div', 'row-label', label));
  if (desc) grow.appendChild(el('div', 'row-desc', desc));
  row.appendChild(grow);
  row.appendChild(switchBtn(value, onChange, label));
  return row;
}
function segmented(options, current, onChange) {
  var wrap = el('div', 'segmented');
  options.forEach(function (opt) {
    var b = el('button', opt.value === current ? 'active' : '', opt.label);
    b.onclick = function () { if (opt.value !== current) onChange(opt.value); };
    wrap.appendChild(b);
  });
  return wrap;
}
function selectEl(options, current, onChange, label) {
  var sel = document.createElement('select');
  if (label) sel.setAttribute('aria-label', label);
  var has = options.some(function (o) { return String(o.value) === String(current); });
  if (!has && current != null && current !== '') {
    options = [{ value: current, label: String(current) }].concat(options);
  }
  options.forEach(function (opt) {
    var o = el('option', '', opt.label);
    o.value = opt.value == null ? '' : String(opt.value);
    if (String(opt.value) === String(current)) o.selected = true;
    sel.appendChild(o);
  });
  sel.onchange = function () { onChange(sel.value); };
  return sel;
}
function sliderRow(label, desc, min, max, step, value, format, onChange) {
  var wrap = el('div');
  wrap.style.padding = '11px 0';
  wrap.appendChild(el('div', 'row-label', label));
  if (desc) wrap.appendChild(el('div', 'row-desc', desc));
  var row = el('div', 'slider-row');
  row.style.marginTop = '8px';
  var input = document.createElement('input');
  input.type = 'range'; input.min = min; input.max = max; input.step = step;
  input.value = value;
  input.setAttribute('aria-label', label);
  var val = el('span', 'slider-val', format(Number(value)));
  input.oninput = function () { val.textContent = format(Number(input.value)); };
  input.onchange = function () { onChange(Number(input.value)); };
  row.appendChild(input); row.appendChild(val);
  wrap.appendChild(row);
  return wrap;
}
function stepperRow(label, desc, value, min, max, onChange) {
  var row = el('div', 'select-row');
  var grow = el('div', 'grow');
  grow.style.flex = '1';
  grow.appendChild(el('div', 'row-label', label));
  if (desc) grow.appendChild(el('div', 'row-desc', desc));
  row.appendChild(grow);
  var stepper = el('div', 'stepper');
  var minus = el('button', '', '\\u2212');
  minus.setAttribute('aria-label', 'Decrease ' + label);
  minus.onclick = function () { if (value > min) onChange(value - 1); };
  var plus = el('button', '', '+');
  plus.setAttribute('aria-label', 'Increase ' + label);
  plus.onclick = function () { if (value < max) onChange(value + 1); };
  stepper.appendChild(minus);
  stepper.appendChild(el('span', 'step-val', String(value)));
  stepper.appendChild(plus);
  row.appendChild(stepper);
  return row;
}
function emptyState(iconName, title, desc) {
  var box = el('div', 'empty');
  box.appendChild(icon(iconName));
  box.appendChild(el('h3', '', title));
  box.appendChild(el('p', '', desc));
  return box;
}
function groupHead(title, count) {
  var head = el('div', 'group-head');
  head.appendChild(el('h3', '', title));
  head.appendChild(el('div', 'line'));
  if (count != null) head.appendChild(el('span', 'count', String(count)));
  return head;
}
function field(label, control, full) {
  var wrap = el('label', full ? 'full' : '');
  wrap.appendChild(el('div', 'field-label', label));
  wrap.appendChild(control);
  return wrap;
}
function textInput(placeholder, value, type) {
  var input = document.createElement('input');
  input.type = type || 'text';
  input.placeholder = placeholder || '';
  if (value != null) input.value = value;
  if (type === 'password') input.autocomplete = 'new-password';
  return input;
}
function channelSelect(kind, selected, label, guildId) {
  var sel = document.createElement('select');
  sel.setAttribute('aria-label', label || 'Channel');
  var list = channelList().filter(function (ch) {
    if (guildId && ch.guildId !== guildId) return false;
    if (!guildId && SERVER !== 'all' && ch.guildId !== SERVER) return false;
    return kind === 'voice' ? isVoiceType(ch.type) : !isVoiceType(ch.type);
  });
  if (!list.length) {
    var none = el('option', '', 'No channels found');
    none.value = '';
    sel.appendChild(none);
    return sel;
  }
  var groups = {};
  list.forEach(function (ch) {
    var key = ch.guildName || 'Channels';
    groups[key] = groups[key] || [];
    groups[key].push(ch);
  });
  Object.keys(groups).forEach(function (key) {
    var parent = sel;
    if (Object.keys(groups).length > 1) {
      parent = document.createElement('optgroup');
      parent.label = key;
      sel.appendChild(parent);
    }
    groups[key].forEach(function (ch) {
      var o = el('option', '',
        (kind === 'voice' ? '' : '#') + ch.name
        + (ch.parentName ? '  \\u00b7  ' + ch.parentName : ''));
      o.value = ch.id;
      o.title = ch.id;
      if (ch.id === selected) o.selected = true;
      parent.appendChild(o);
    });
  });
  return sel;
}
function botSelect(selected, anyLabel) {
  var options = [];
  if (anyLabel) options.push({ value: '', label: anyLabel });
  bots().forEach(function (bot) {
    options.push({ value: bot.id, label: botName(bot) });
  });
  return selectEl(options, selected || (options[0] && options[0].value),
    function () {}, 'Bot');
}
function searchBox(placeholder, value, onInput) {
  var wrap = el('div', 'search');
  wrap.appendChild(icon('search'));
  var input = textInput(placeholder, value);
  input.setAttribute('aria-label', placeholder);
  input.oninput = function () { onInput(input.value); };
  wrap.appendChild(input);
  return wrap;
}

// --- shell ------------------------------------------------------------
var PAGE_TITLES = {
  overview: ['Overview', 'Status, today\\u2019s numbers and quick toggles'],
  bots: ['Bots', 'The pool: enable, ears, schedules and voices'],
  users: ['Users', 'People the army knows'],
  chat: ['Chat', 'Per-channel behavior, by channel name'],
  takeover: ['Takeover', 'Drive a bot by hand in a channel'],
  live: ['Live Chat', 'Server chat as it happens'],
  voice: ['Voice', 'Auto-join voice, join-to-create and ears'],
  personalities: ['Personalities', 'Archetype and dialect per bot'],
  groups: ['Groups', 'Squads, leaders and presets'],
  servers: ['Servers', 'Server access — pending servers stay silent'],
  migration: ['Migration', 'Invite-DM campaign — no kicks, dry-run first'],
  invite: ['Invite', 'Add mother first, then the army'],
  religion: ['Religion', 'Sourced, respectful religion answers'],
  ai: ['Free AI', 'Free-tier AI for complex turns, local engine for casual'],
  logs: ['Logs', 'Recent events from the army'],
  settings: ['Settings', 'Global switches, systems and safety nets']
};
function goPage(page, anchor) {
  if (page !== 'takeover' && typeof tkStopPoll === 'function') tkStopPoll();
  if (page !== 'live' && typeof lvStopPoll === 'function') lvStopPoll();
  if (page !== 'live' && typeof lvExitFull === 'function') lvExitFull();
  if (page !== 'migration' && typeof migStopPoll === 'function') migStopPoll();
  PAGE = page;
  persistUi();
  PENDING_ANCHOR = anchor || null;
  render();
  if (!anchor) window.scrollTo(0, 0);
  if (page === 'logs' && !LOGS) loadLogs();
}
function renderNav() {
  var cats = S.categories && S.categories.length ? S.categories
    : Object.keys(PAGE_TITLES).map(function (id) {
      return { id: id, label: PAGE_TITLES[id][0] };
    });
  ['nav', 'bottomnav'].forEach(function (navId) {
    var nav = document.getElementById(navId);
    nav.textContent = '';
    cats.forEach(function (cat) {
      var b = el('button', 'nav-btn' + (cat.id === PAGE ? ' active' : ''));
      b.appendChild(icon(cat.id));
      b.appendChild(el('span', '', cat.label));
      if (cat.description) b.title = cat.description;
      b.onclick = function () { goPage(cat.id); };
      nav.appendChild(b);
    });
  });
}
function renderHeader() {
  var meta = S.meta || {};
  var version = meta.version
    ? (String(meta.version).charAt(0) === 'v'
      ? meta.version : 'v' + meta.version)
    : null;
  var sub = version ? 'control dashboard \\u00b7 ' + version
    : 'control dashboard';
  document.getElementById('brand-sub').textContent = sub;
  document.getElementById('brand-sub-mobile').textContent = sub;
  var titles = PAGE_TITLES[PAGE] || [PAGE, ''];
  document.getElementById('page-title').textContent = titles[0];
  document.getElementById('page-sub').textContent = titles[1];

  var picker = document.getElementById('server-picker');
  picker.textContent = '';
  var servers = serversList();
  ensureServerScope();
  var current = SERVER === 'all' ? null : serverById(SERVER);
  picker.appendChild(avatarEl(current ? current.name : 'All servers',
    current ? current.iconUrl : null, 30, true));
  var sel = document.createElement('select');
  sel.setAttribute('aria-label', 'Server');
  if (!pageScoped()) {
    var allOpt = el('option', '', 'All servers');
    allOpt.value = 'all';
    if (SERVER === 'all') allOpt.selected = true;
    sel.appendChild(allOpt);
  }
  servers.forEach(function (srv) {
    var o = el('option', '', srv.name);
    o.value = srv.id;
    if (srv.id === SERVER) o.selected = true;
    sel.appendChild(o);
  });
  sel.onchange = function () {
    SERVER = sel.value; persistUi(); render();
  };
  picker.appendChild(sel);

  var st = S.status || {};
  var online = st.online != null ? st.online
    : bots().filter(function (b) { return b.online; }).length;
  var total = st.total != null ? st.total : bots().length;
  var parts = [online + '/' + total + ' online'];
  var up = fmtUptime(meta.uptimeSec);
  if (up) parts.push('up ' + up);
  if (version) parts.push(version);
  ['status-pill', 'side-status'].forEach(function (id) {
    var pill = document.getElementById(id);
    pill.textContent = '';
    pill.appendChild(el('span',
      'dot ' + (S.quiet ? 'warn' : online ? 'on' : 'off')));
    pill.appendChild(el('span', '',
      (S.quiet ? 'quiet \\u00b7 ' : '') + parts.join(' \\u00b7 ')));
  });
}
function render() {
  if (!S) return;
  var scrollY = window.scrollY;
  renderNav();
  renderHeader();
  var main = document.getElementById('main');
  if (document.body && document.body.classList) {
    document.body.classList.toggle('lv-page', PAGE === 'live');
  }
  main.textContent = '';
  var builders = {
    overview: pageOverview, bots: pageBots, users: pageUsers,
    chat: pageChat, takeover: pageTakeover, live: pageLive, voice: pageVoice,
    personalities: pagePersonalities, groups: pageGroups,
    servers: pageServers, migration: pageMigration,
    invite: pageInvite,
    religion: pageReligion, ai: pageAi, logs: pageLogs,
    commands: pageCommands, settings: pageSettings
  };
  // Live is a full-height Discord shell that already names the server
  // in its own sidebar; a context bar sibling in the flex #main
  // stretched full-height and squeezed the shell off-screen (v3.7.5).
  var contextBar = (PAGE !== 'live'
    && (pageScoped() || PAGE === 'overview'))
    ? serverContextBar() : null;
  if (contextBar) main.appendChild(contextBar);
  (builders[PAGE] || pageOverview)(main);
  if (PENDING_ANCHOR) {
    var target = main.querySelector(
      '[data-anchor="' + PENDING_ANCHOR + '"]');
    PENDING_ANCHOR = null;
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('highlight');
      return;
    }
  }
  window.scrollTo(0, scrollY);
}

// --- commands -------------------------------------------------------
// Every owner command as tap-first cards. Catalog is embedded from
// src/command-catalog.js; tapping a card opens a bottom sheet with
// picker chips / segmented toggles / sliders (typing only for
// genuinely free text like say-words or a new name), and the sheet
// builds the exact command line runCommand executes server-side as
// the owner in the selected server/channel (same handlers as
// Discord). Quick toggles on cards run immediately with live state.
// The raw command box is demoted to a collapsed advanced section.
var CMD_SEARCH = '', CMD_GROUP = 'all', CMD_CHANNEL = '';
var CMD_RESULT = null, CMD_RUNNING = false, CMD_ADVANCED = false;
var CMD_DANGER = [/^!quiet\\b/, /^!reset\\b/, /^!token\\s+(remove|nuke)\\b/,
  /^!backup\\s+(restore|confirm)\\b/, /^!whitelist\\s+(deny|remove)\\b/,
  /^!group\\s+delete\\b/, /^!preset\\s+(delete|remove)\\b/,
  /^!mybot\\s+remove\\b/, /^!channels\\s+clear\\b/,
  /^!migrate\\s+(startdm|execute|start|run)\\b.*--confirm\\b/,
  /^!startdm\\b.*--confirm\\b/];
var CMD_GROUP_ICONS = { Pool: 'bots', Chat: 'chat', Voice: 'voice',
  Bots: 'personalities', Config: 'settings', People: 'users',
  Server: 'servers', Access: 'shield', System: 'activity' };
function cmdIsDangerous(line) {
  var text = String(line || '').trim().toLowerCase();
  return CMD_DANGER.some(function (re) { return re.test(text); });
}
function cmdFormatArg(arg, value) {
  var v = String(value == null ? '' : value).trim();
  if (!v) return '';
  if (arg.kind === 'user' && /^\\d{5,25}$/.test(v)) return '<@' + v + '>';
  if ((arg.kind === 'channel' || arg.kind === 'voice')
    && /^\\d{5,25}$/.test(v)) return '<#' + v + '>';
  return v;
}
function cmdBuildLine(entry, values) {
  var missing = null;
  var byKey = {};
  (entry.args || []).forEach(function (a) { byKey[a.key] = a; });
  var line = String(entry.template || '').replace(/\\{(\\w+)\\}/g,
    function (_, key) {
      var arg = byKey[key] || { key: key, kind: 'text' };
      var formatted = cmdFormatArg(arg, values[key]);
      if (!formatted && arg.required) missing = arg.label || key;
      return formatted;
    });
  if (entry.id === 'welcome' && values.channel) {
    line = '!welcome ' + cmdFormatArg({ kind: 'channel' }, values.channel);
  }
  if ((entry.id === 'jtc' || entry.id === 'sleep'
    || entry.id === 'presence') && values.mode) {
    line = '!' + entry.id + ' ' + String(values.mode).trim();
  }
  if (missing) return { error: missing + ' is required' };
  return { line: line.replace(/\\s+/g, ' ').trim() };
}
function cmdConfirm(title, body, onYes) {
  var wrap = el('div');
  wrap.appendChild(el('p', 'row-desc', body));
  var row = el('div', 'btn-row');
  row.style.marginTop = '14px';
  row.appendChild(btn('Cancel', 'ghost', closeModal));
  row.appendChild(btn('Run it', 'danger', function () {
    closeModal(); onYes();
  }));
  wrap.appendChild(row);
  modal(title, '', wrap);
}
function cmdFinish(result) {
  CMD_RUNNING = false;
  CMD_RESULT = result;
  // Refresh live state so card toggles reflect what just ran.
  refreshSettings();
}
function cmdRun(line, confirmed) {
  if (CMD_RUNNING) return;
  if (!confirmed && cmdIsDangerous(line)) {
    cmdConfirm('Are you sure?',
      line + ' is destructive / hard to undo. Run it in '
      + (serverById(SERVER) ? serverById(SERVER).name : 'the selected server')
      + '?',
      function () { cmdRun(line, true); });
    return;
  }
  closeModal();
  CMD_RUNNING = true;
  CMD_RESULT = { command: line, output: 'running…' };
  render();
  api('/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: 'runCommand', params: {
      command: line,
      guildId: SERVER !== 'all' ? SERVER : undefined,
      channelId: CMD_CHANNEL || undefined,
      confirmed: Boolean(confirmed)
    } })
  }).then(function (r) {
    if (r.status === 200 && r.body.data) {
      cmdFinish({
        command: r.body.data.command || line,
        output: r.body.data.output || 'done',
        where: (r.body.data.server || '') + ' · #'
          + (r.body.data.channel || '')
      });
    } else {
      cmdFinish({
        command: line,
        output: 'failed: ' + ((r.body.errors
          || [r.body.error || 'error ' + r.status]).join(', ')),
        error: true
      });
    }
  });
}
function cmdRunAction(entry, values) {
  var params = {};
  (entry.args || []).forEach(function (a) {
    if (values[a.key]) params[a.key] = values[a.key];
  });
  var missing = (entry.args || []).filter(function (a) {
    return a.required && !values[a.key];
  })[0];
  if (missing) { toast(missing.label + ' is required', true); return; }
  closeModal();
  CMD_RUNNING = true;
  CMD_RESULT = { command: entry.name, output: 'running…' };
  render();
  api('/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: entry.action, params: params })
  }).then(function (r) {
    if (r.status === 200) {
      var d = r.body.data || {};
      toast('Done');
      cmdFinish({
        command: entry.name,
        output: d.output || (d.bot
          ? d.bot.label + ' online as ' + d.bot.username : 'done')
      });
    } else {
      cmdFinish({
        command: entry.name,
        output: 'failed: ' + ((r.body.errors
          || [r.body.error || 'error ' + r.status]).join(', ')),
        error: true
      });
    }
  });
}
// --- picker data ------------------------------------------------------
function cmdFieldOptions(arg) {
  var opts = [];
  (arg.options || []).forEach(function (o) {
    if (o) opts.push({ value: o, label: o });
  });
  if (arg.kind === 'bot') {
    bots().forEach(function (b) {
      opts.push({ value: b.label, label: botName(b), bot: b,
        sub: b.online ? 'online' : 'offline' });
    });
  } else if (arg.kind === 'user') {
    (S.users || []).filter(function (u) {
      return SERVER === 'all'
        || (u.guildIds || []).indexOf(SERVER) >= 0;
    }).slice(0, 200).forEach(function (u) {
      opts.push({ value: u.id, label: u.name || u.id, user: u });
    });
  } else if (arg.kind === 'channel' || arg.kind === 'voice') {
    visibleChannels(arg.kind === 'voice' ? 'voice' : 'text')
      .forEach(function (ch) {
        opts.push({ value: ch.id,
          label: (arg.kind === 'voice' ? '' : '#') + ch.name,
          sub: ch.parentName || '' });
      });
  } else if (arg.kind === 'server') {
    serversList().forEach(function (srv) {
      opts.push({ value: srv.id, label: srv.name, server: srv });
    });
  } else if (arg.kind === 'group') {
    (S.groups || []).forEach(function (g) {
      opts.push({ value: g.name, label: g.name });
    });
  }
  return opts;
}
// Tap options for fields the catalog declares as free text but that
// have a known value set. Returns { chips, textToo } or null when
// the field is genuinely free text.
function cmdTextChips(entry, arg, values) {
  var key = entry.id + '.' + arg.key;
  var plain = function (list) {
    return list.map(function (v) {
      return typeof v === 'string' ? { value: v, label: v || 'Default' } : v;
    });
  };
  if (arg.key === 'emoji') {
    return { chips: plain(['🔥', '💀', '❤️', '😂', '👍', '👀', '🫡']),
      textToo: true };
  }
  if (key === 'systems.key') {
    var keys = ['activity', 'events', 'converse', 'advanced', 'realism',
      'content', 'retention', 'voiceLife', 'slangLearning', 'progression',
      'engine', 'religionHelp', 'freeAi', 'aiChat'];
    return { chips: plain([''].concat(keys)), textToo: false };
  }
  if (key === 'events.type') {
    return { chips: plain(['daily-question', 'trivia-night',
      'roast-tournament', 'debate-league', 'wyr-marathon',
      'bot-of-week', 'chaos-hour']), textToo: false };
  }
  if (key === 'personality.setting') {
    var chips = [{ value: '', label: 'Show' },
      { value: 'reroll', label: 'Reroll' }];
    ((S.options && S.options.archetypes) || []).forEach(function (a) {
      chips.push({ value: a.id, label: a.label || a.id });
    });
    ((S.options && S.options.dialects) || []).forEach(function (d) {
      chips.push({ value: 'set dialect ' + d.id,
        label: 'dialect: ' + (d.label || d.id) });
    });
    return { chips: chips, textToo: true };
  }
  if (key === 'preset.name') {
    var names = (S.presets || []).map(function (p) {
      return typeof p === 'string' ? p : p.name;
    }).filter(Boolean);
    return { chips: plain(names), textToo: true };
  }
  if (key === 'preset.scope') {
    var scopes = [{ value: '', label: 'This channel' },
      { value: 'guild', label: 'Whole server' },
      { value: 'global', label: 'Everywhere' }];
    (S.groups || []).forEach(function (g) {
      scopes.push({ value: 'group ' + g.name, label: 'group: ' + g.name });
    });
    return { chips: scopes, textToo: false };
  }
  if (key === 'schedule.window') {
    return { chips: plain(['always', 'off', 'clear', '18-2', '9-17',
      '6pm-2am', 'on']), textToo: true };
  }
  if (key === 'sleep.window') {
    return { chips: plain(['now', 'reset', '23-7', '11pm-7am', '2-10']),
      textToo: true };
  }
  if (key === 'presence.status') {
    return { chips: plain(['auto']), textToo: true };
  }
  if (key === 'voice.value') {
    return { chips: plain(['deep', 'normal', 'high', 'robot-ish',
      'chill', 'hyper', 'dry', 'warm', 'en', 'en-GB', 'es', 'fr',
      'de', 'ja', '0.8', '1.0', '1.2']), textToo: true };
  }
  if (key === 'logs.arg') {
    return { chips: plain(['', '20', '50', '100', 'errors']),
      textToo: false };
  }
  if (key === 'backup.id') {
    var ids = (S.backups || []).map(function (b) { return String(b.id); });
    return { chips: plain(ids), textToo: true };
  }
  if (key === 'mybot.name') {
    return { chips: plain(bots().map(function (b) { return b.label; })),
      textToo: true };
  }
  if (key === 'pfp.url' || key === 'rename.name') {
    return { chips: plain(['reset']), textToo: true };
  }
  if (key === 'trend.text' && values.mode === 'remove') {
    var nums = (S.trends || []).map(function (_, i) { return String(i + 1); });
    return { chips: plain(nums), textToo: false };
  }
  if (key === 'slang.phrase') {
    var cand = (S.slangCandidates || []).map(function (c) {
      return typeof c === 'string' ? c : (c.phrase || c.text || '');
    }).filter(Boolean);
    return { chips: plain(cand), textToo: true };
  }
  if (key === 'token-react.messageId') {
    return { chips: [{ value: '', label: 'Latest message' }],
      textToo: true };
  }
  return null;
}
function cmdNumberSpec(entry, arg) {
  var key = entry.id + '.' + arg.key;
  if (key === 'rate.value') {
    return { slider: true, min: 0.02, max: 1, step: 0.01, def: 0.2,
      fmt: function (v) { return Math.round(v * 100) + '%'; } };
  }
  if (key === 'pitch.value') {
    return { slider: true, min: 0.7, max: 1.4, step: 0.05, def: 1,
      fmt: function (v) { return Number(v).toFixed(2) + 'x'; } };
  }
  if (key === 'ragebait.rate') {
    return { slider: true, min: 0.1, max: 3, step: 0.1, def: 1,
      fmt: function (v) { return Number(v).toFixed(1) + 'x'; } };
  }
  var defs = { turns: 10, rounds: 10, count: 3, n: 3, min: 3, max: 5,
    value: 2 };
  return { min: 0, max: 50, step: 1,
    def: defs[arg.key] != null ? defs[arg.key] : 1 };
}
function cmdDefaultValue(entry, arg) {
  if (arg.kind === 'number') return String(cmdNumberSpec(entry, arg).def);
  if (entry.id === 'repeat' && arg.key === 'rate') return '0.25';
  if (arg.kind === 'select') {
    var opts = (arg.options || []).filter(Boolean);
    if (arg.required && opts.length) return opts[0];
    return '';
  }
  if (arg.kind === 'bot' && arg.required) {
    var online = bots().filter(function (b) { return b.online; })[0]
      || bots()[0];
    return online ? online.label : '';
  }
  return '';
}
// --- sheet field controls ---------------------------------------------
function cmdChip(opt, active, onclick) {
  var chip = el('button', 'cmd-chip' + (active ? ' active' : ''));
  chip.type = 'button';
  if (opt.bot) chip.appendChild(botAvatar(opt.bot, 22));
  else if (opt.user) {
    chip.appendChild(avatarEl(opt.label, opt.user.avatarUrl, 22));
  } else if (opt.server) {
    chip.appendChild(avatarEl(opt.label, opt.server.iconUrl, 22, true));
  }
  chip.appendChild(el('span', '', opt.label));
  if (opt.sub) chip.appendChild(el('span', 'cmd-chip-sub', opt.sub));
  chip.onclick = onclick;
  return chip;
}
function cmdSheetField(entry, arg, values, onChange) {
  var wrap = el('div', 'cmd-field');
  wrap.appendChild(el('div', 'field-label',
    arg.label + (arg.required ? ' *' : '')));
  var body = el('div');
  wrap.appendChild(body);
  function set(v) { values[arg.key] = v; draw(); onChange(); }
  function draw() {
    body.textContent = '';
    var current = values[arg.key] == null ? '' : String(values[arg.key]);
    // Multi-pick extra channels for !channels.
    if (entry.id === 'channels' && arg.key === 'extra') {
      var picked = current ? current.split(' ') : [];
      var multi = el('div', 'cmd-chips scroll');
      cmdFieldOptions({ kind: 'channel' }).forEach(function (opt) {
        var mention = '<#' + opt.value + '>';
        multi.appendChild(cmdChip(opt, picked.indexOf(mention) >= 0,
          function () {
            var next = picked.indexOf(mention) >= 0
              ? picked.filter(function (m) { return m !== mention; })
              : picked.concat([mention]);
            set(next.join(' '));
          }));
      });
      body.appendChild(multi);
      return;
    }
    if (['bot', 'user', 'channel', 'voice', 'server', 'group', 'select']
      .indexOf(arg.kind) >= 0) {
      var opts = arg.kind === 'select'
        ? (arg.options || []).map(function (o) {
          return { value: o, label: o || 'Default' };
        })
        : cmdFieldOptions(arg);
      if (!arg.required && arg.kind !== 'select') {
        opts = [{ value: '', label: 'Default' }].concat(opts);
      }
      if (!opts.length) {
        body.appendChild(el('div', 'row-desc', 'Nothing to pick here yet.'));
        return;
      }
      var chips = el('div',
        'cmd-chips' + (opts.length > 14 ? ' scroll' : ''));
      opts.forEach(function (opt) {
        chips.appendChild(cmdChip(opt, String(opt.value) === current,
          function () { set(String(opt.value)); }));
      });
      body.appendChild(chips);
      return;
    }
    if (arg.kind === 'number'
      || (entry.id === 'repeat' && arg.key === 'rate')) {
      var spec = entry.id === 'repeat'
        ? { slider: true, min: 0, max: 1, step: 0.05, def: 0.25,
          fmt: function (v) { return Math.round(v * 100) + '%'; } }
        : cmdNumberSpec(entry, arg);
      if (spec.slider) {
        var row = el('div', 'slider-row');
        var input = document.createElement('input');
        input.type = 'range';
        input.min = spec.min; input.max = spec.max; input.step = spec.step;
        input.value = current || spec.def;
        input.setAttribute('aria-label', arg.label);
        var val = el('span', 'slider-val',
          spec.fmt(Number(input.value)));
        input.oninput = function () {
          values[arg.key] = input.value;
          val.textContent = spec.fmt(Number(input.value));
          onChange();
        };
        row.appendChild(input); row.appendChild(val);
        body.appendChild(row);
      } else {
        var num = Number(current || spec.def);
        var stepper = el('div', 'stepper cmd-stepper');
        var minus = el('button', '', '−');
        minus.setAttribute('aria-label', 'Decrease ' + arg.label);
        minus.onclick = function () {
          set(String(Math.max(spec.min, num - spec.step)));
        };
        var plus = el('button', '', '+');
        plus.setAttribute('aria-label', 'Increase ' + arg.label);
        plus.onclick = function () {
          set(String(Math.min(spec.max, num + spec.step)));
        };
        stepper.appendChild(minus);
        stepper.appendChild(el('span', 'step-val', String(num)));
        stepper.appendChild(plus);
        body.appendChild(stepper);
      }
      return;
    }
    // Text-ish: known value set -> chips; free text -> input.
    var known = cmdTextChips(entry, arg, values);
    if (known && known.chips.length) {
      var chipWrap = el('div',
        'cmd-chips' + (known.chips.length > 14 ? ' scroll' : ''));
      known.chips.forEach(function (opt) {
        chipWrap.appendChild(cmdChip(opt, String(opt.value) === current,
          function () { set(String(opt.value)); }));
      });
      body.appendChild(chipWrap);
    }
    if (!known || known.textToo) {
      var input = arg.kind === 'textarea'
        ? document.createElement('textarea')
        : textInput(arg.label, current,
          arg.kind === 'password' ? 'password' : 'text');
      if (arg.kind === 'textarea') {
        input.rows = 4;
        input.placeholder = arg.label;
        input.value = current;
      }
      input.oninput = function () {
        values[arg.key] = input.value;
        onChange();
      };
      if (known && known.chips.length) input.style.marginTop = '8px';
      body.appendChild(input);
    }
  }
  draw();
  return wrap;
}
// !group is one free-text arg in the catalog; build it from taps.
function cmdGroupBuilder(values, onChange) {
  var wrap = el('div');
  var state = { sub: 'list', group: '', bots: [], user: '', text: '' };
  function assemble() {
    var parts = [state.sub];
    if (state.sub !== 'list' && state.sub !== 'create') {
      if (state.group) parts.push(state.group);
    }
    if (state.sub === 'create' && state.text) parts.push(state.text);
    if (['create', 'add', 'remove', 'leader'].indexOf(state.sub) >= 0) {
      parts = parts.concat(state.bots);
    }
    if (state.sub === 'pack' && state.user) {
      parts.push('<@' + state.user + '>');
    }
    if ((state.sub === 'say' || state.sub === 'convo') && state.text) {
      parts.push(state.text);
    }
    values.rest = parts.join(' ');
    onChange();
  }
  function draw() {
    wrap.textContent = '';
    var subs = ['list', 'create', 'add', 'remove', 'leader', 'summon',
      'convo', 'pack', 'say', 'delete'];
    var subWrap = el('div', 'cmd-field');
    subWrap.appendChild(el('div', 'field-label', 'Action'));
    var subChips = el('div', 'cmd-chips');
    subs.forEach(function (sub) {
      subChips.appendChild(cmdChip({ value: sub, label: sub },
        state.sub === sub, function () {
          state.sub = sub; draw(); assemble();
        }));
    });
    subWrap.appendChild(subChips);
    wrap.appendChild(subWrap);
    if (state.sub !== 'list' && state.sub !== 'create') {
      var gWrap = el('div', 'cmd-field');
      gWrap.appendChild(el('div', 'field-label', 'Group'));
      var gChips = el('div', 'cmd-chips');
      (S.groups || []).forEach(function (g) {
        gChips.appendChild(cmdChip({ value: g.name, label: g.name },
          state.group === g.name, function () {
            state.group = g.name; draw(); assemble();
          }));
      });
      if (!(S.groups || []).length) {
        gChips.appendChild(el('div', 'row-desc', 'No groups yet.'));
      }
      gWrap.appendChild(gChips);
      wrap.appendChild(gWrap);
    }
    if (['create', 'add', 'remove', 'leader'].indexOf(state.sub) >= 0) {
      var bWrap = el('div', 'cmd-field');
      bWrap.appendChild(el('div', 'field-label', 'Bots'));
      var bChips = el('div', 'cmd-chips');
      bots().forEach(function (b) {
        bChips.appendChild(cmdChip(
          { value: b.label, label: botName(b), bot: b },
          state.bots.indexOf(b.label) >= 0, function () {
            state.bots = state.bots.indexOf(b.label) >= 0
              ? state.bots.filter(function (x) { return x !== b.label; })
              : state.bots.concat([b.label]);
            draw(); assemble();
          }));
      });
      bWrap.appendChild(bChips);
      wrap.appendChild(bWrap);
    }
    if (state.sub === 'pack') {
      var uWrap = el('div', 'cmd-field');
      uWrap.appendChild(el('div', 'field-label', 'Target'));
      var uChips = el('div', 'cmd-chips scroll');
      cmdFieldOptions({ kind: 'user' }).forEach(function (opt) {
        uChips.appendChild(cmdChip(opt, state.user === opt.value,
          function () { state.user = opt.value; draw(); assemble(); }));
      });
      uWrap.appendChild(uChips);
      wrap.appendChild(uWrap);
    }
    if (['create', 'say', 'convo'].indexOf(state.sub) >= 0) {
      var tWrap = el('div', 'cmd-field');
      tWrap.appendChild(el('div', 'field-label',
        state.sub === 'create' ? 'Group name'
          : state.sub === 'say' ? 'Words' : 'Topic'));
      var input = textInput(state.sub === 'create' ? 'squad' : '…',
        state.text, 'text');
      input.oninput = function () { state.text = input.value; assemble(); };
      tWrap.appendChild(input);
      wrap.appendChild(tWrap);
    }
  }
  draw();
  assemble();
  return wrap;
}
function cmdOpenSheet(entry) {
  var values = {};
  (entry.args || []).forEach(function (arg) {
    values[arg.key] = cmdDefaultValue(entry, arg);
  });
  var wrap = el('div', 'cmd-sheet');
  var preview = el('div', 'cmd-preview');
  var runBtn = btn(entry.danger ? 'Run (careful)' : 'Run',
    entry.danger ? 'danger' : 'primary', function () {
      if (entry.action) { cmdRunAction(entry, values); return; }
      var built = cmdBuildLine(entry, values);
      if (built.error) { toast(built.error, true); return; }
      cmdRun(built.line, false);
    }, 'send');
  runBtn.className += ' cmd-run';
  function refreshPreview() {
    if (entry.action) {
      preview.textContent = entry.usage;
      return;
    }
    var built = cmdBuildLine(entry, values);
    preview.textContent = built.error ? built.error : built.line;
    preview.className = 'cmd-preview' + (built.error ? ' error' : '');
  }
  if (entry.id === 'group') {
    wrap.appendChild(cmdGroupBuilder(values, refreshPreview));
  } else {
    (entry.args || []).forEach(function (arg) {
      wrap.appendChild(cmdSheetField(entry, arg, values, refreshPreview));
    });
  }
  if (!(entry.args || []).length) {
    wrap.appendChild(el('p', 'row-desc', 'No options. Tap Run.'));
  }
  wrap.appendChild(preview);
  wrap.appendChild(runBtn);
  refreshPreview();
  modal(entry.name, entry.desc, wrap);
}
// --- quick actions on cards -------------------------------------------
function cmdChannelCfg() {
  return (S.channels || {})[CMD_CHANNEL] || {};
}
function cmdGuildCfg() {
  return (S.guilds || {})[SERVER] || {};
}
function cmdQuick(entry) {
  var cfg = cmdChannelCfg();
  var guild = cmdGuildCfg();
  var onOff = function (current, line) {
    return { options: [{ value: 'on', label: 'On' },
      { value: 'off', label: 'Off' }],
      current: current == null ? null : (current ? 'on' : 'off'),
      run: function (v) { cmdRun(line + ' ' + v, false); } };
  };
  switch (entry.id) {
    case 'interact': return onOff(cfg.interact !== false, '!interact');
    case 'ai':
    case 'replymode': return onOff(cfg.reply !== false, '!' + entry.id);
    case 'reactmode': return onOff(cfg.react !== false, '!reactmode');
    case 'speak': return onOff(Boolean(cfg.speakReplies), '!speak');
    case 'autochat': return {
      options: [{ value: 'on', label: 'On' },
        { value: 'auto', label: 'Auto' }, { value: 'off', label: 'Off' }],
      current: cfg.autoChat === true ? 'on'
        : cfg.autoChat === false ? 'off' : 'auto',
      run: function (v) { cmdRun('!autochat ' + v, false); } };
    case 'vibe': return {
      options: ['chill', 'normal', 'chaotic'].map(function (v) {
        return { value: v, label: v };
      }),
      current: cfg.vibe || 'normal',
      run: function (v) { cmdRun('!vibe ' + v, false); } };
    case 'speed': return {
      options: ['slow', 'normal', 'fast', 'instant'].map(function (v) {
        return { value: v, label: v };
      }),
      current: cfg.speed === 'instant' ? 'instant'
        : cfg.speed == null ? 'normal'
        : cfg.speed < 0.9 ? 'slow' : cfg.speed > 1.4 ? 'fast' : 'normal',
      run: function (v) { cmdRun('!speed ' + v, false); } };
    case 'repeat': return {
      options: ['off', 'twist', 'exact', 'random'].map(function (v) {
        return { value: v, label: v };
      }),
      current: cfg.repeatMode
        || (S.global && S.global.repeatMode) || 'twist',
      run: function (v) { cmdRun('!repeat mode ' + v, false); } };
    case 'presence':
      return onOff(!S.global || S.global.presenceEnabled !== false,
        '!presence');
    case 'sleep':
      return onOff(!S.global || S.global.sleepEnabled !== false, '!sleep');
    case 'ragebait': return onOff(
      Boolean(S.features && S.features.ragebait
        && S.features.ragebait.enabled), '!ragebait');
    case 'alerts':
      return onOff(Boolean(S.alerts && S.alerts.enabled), '!alerts');
    case 'activity':
      return onOff(!S.systems || S.systems.activity !== false,
        '!activity');
    case 'welcome': return onOff(
      !guild.welcome || guild.welcome.enabled !== false, '!welcome');
    case 'vcjoin': return {
      options: [{ value: 'auto on', label: 'Auto on' },
        { value: 'auto off', label: 'Off' }],
      current: guild.vcAuto && guild.vcAuto.enabled ? 'auto on' : 'auto off',
      run: function (v) { cmdRun('!vcjoin ' + v, false); } };
    case 'vcfollow': return onOff(null, '!vcfollow');
    default: return null;
  }
}
function cmdEntryCard(entry) {
  var box = el('div', 'cmd-card' + (entry.danger ? ' danger' : ''));
  box.dataset.search = (entry.name + ' ' + entry.usage + ' '
    + entry.desc + ' ' + entry.group).toLowerCase();
  box.dataset.group = entry.group;
  var main = el('button', 'cmd-card-main');
  main.type = 'button';
  var tile = el('span', 'cmd-tile');
  tile.appendChild(icon(CMD_GROUP_ICONS[entry.group] || 'commands'));
  main.appendChild(tile);
  var titles = el('span', 'cmd-card-titles');
  var nameRow = el('span', 'cmd-card-name', entry.name);
  if (entry.danger) nameRow.appendChild(badge('danger', 'red'));
  if (entry.id === 'quiet' && S.quiet) {
    nameRow.appendChild(badge('on now', 'amber'));
  }
  titles.appendChild(nameRow);
  titles.appendChild(el('span', 'cmd-card-desc', entry.desc));
  main.appendChild(titles);
  main.appendChild(icon('chevron'));
  main.onclick = function () { cmdOpenSheet(entry); };
  box.appendChild(main);
  var quick = cmdQuick(entry);
  if (quick) {
    var row = el('div', 'cmd-quick');
    quick.options.forEach(function (opt) {
      var b = el('button',
        'cmd-quick-btn' + (opt.value === quick.current ? ' active' : ''),
        opt.label);
      b.type = 'button';
      b.onclick = function () {
        if (opt.value !== quick.current) quick.run(opt.value);
      };
      row.appendChild(b);
    });
    box.appendChild(row);
  } else if (!(entry.args || []).length && !entry.action) {
    var runRow = el('div', 'cmd-quick');
    var run = el('button',
      'cmd-quick-btn run' + (entry.danger ? ' danger' : ''), 'Run');
    run.type = 'button';
    run.onclick = function () { cmdRun(entry.template, false); };
    runRow.appendChild(run);
    box.appendChild(runRow);
  }
  return box;
}
function pageCommands(main) {
  var server = SERVER !== 'all' ? serverById(SERVER) : null;
  var textChans = visibleChannels('text');
  if (!textChans.some(function (ch) { return ch.id === CMD_CHANNEL; })) {
    CMD_CHANNEL = textChans.length ? textChans[0].id : '';
  }
  var head = card();
  head.appendChild(cardHead('Commands',
    'Tap a card, pick options, run. Runs as you (owner) in '
    + (server ? server.name : 'the selected server') + '.'));
  var chanLabel = el('div', 'field-label', 'Channel');
  head.appendChild(chanLabel);
  var chanChips = el('div', 'cmd-chips scroll-x');
  textChans.forEach(function (ch) {
    chanChips.appendChild(cmdChip(
      { value: ch.id, label: '#' + ch.name },
      ch.id === CMD_CHANNEL, function () {
        CMD_CHANNEL = ch.id; render();
      }));
  });
  if (!textChans.length) {
    chanChips.appendChild(el('span', 'row-desc', 'No text channels found.'));
  }
  head.appendChild(chanChips);
  var search = textInput('Search commands…', CMD_SEARCH, 'search');
  search.style.marginTop = '12px';
  search.oninput = function () {
    CMD_SEARCH = search.value;
    cmdApplyFilter(main);
  };
  head.appendChild(search);
  if (CMD_RESULT) {
    var out = el('div', 'cmd-output' + (CMD_RESULT.error ? ' error' : ''));
    out.appendChild(el('div', 'cmd-output-head',
      CMD_RESULT.command
      + (CMD_RESULT.where ? '  ·  ' + CMD_RESULT.where : '')));
    out.appendChild(el('pre', 'prewrap', CMD_RESULT.output));
    head.appendChild(out);
  }
  main.appendChild(head);

  var presentGroups = COMMAND_GROUPS.filter(function (group) {
    return COMMAND_CATALOG.some(function (e) { return e.group === group; });
  });
  var tabs = el('div', 'cmd-tabs');
  ['all'].concat(presentGroups).forEach(function (group) {
    var count = group === 'all' ? COMMAND_CATALOG.length
      : COMMAND_CATALOG.filter(function (e) {
        return e.group === group;
      }).length;
    var tab = el('button',
      'cmd-tab' + (CMD_GROUP === group ? ' active' : ''));
    tab.type = 'button';
    tab.dataset.group = group;
    tab.appendChild(icon(group === 'all' ? 'commands'
      : (CMD_GROUP_ICONS[group] || 'commands')));
    tab.appendChild(el('span', '',
      (group === 'all' ? 'All' : group) + ' ' + count));
    tab.onclick = function () {
      CMD_GROUP = group;
      tabs.querySelectorAll('.cmd-tab').forEach(function (t) {
        t.className = 'cmd-tab'
          + (t.dataset.group === group ? ' active' : '');
      });
      cmdApplyFilter(main);
    };
    tabs.appendChild(tab);
  });
  main.appendChild(tabs);

  var list = el('div');
  list.id = 'cmd-list';
  presentGroups.forEach(function (group) {
    var entries = COMMAND_CATALOG.filter(function (e) {
      return e.group === group;
    });
    var section = el('div', 'cmd-section');
    section.dataset.group = group;
    section.appendChild(groupHead(group, entries.length));
    var grid = el('div', 'cmd-grid');
    entries.forEach(function (entry) {
      grid.appendChild(cmdEntryCard(entry));
    });
    section.appendChild(grid);
    list.appendChild(section);
  });
  main.appendChild(list);

  var advanced = document.createElement('details');
  advanced.className = 'cmd-advanced card';
  if (CMD_ADVANCED) advanced.open = true;
  var summary = document.createElement('summary');
  summary.textContent = 'Advanced: type a raw command';
  summary.onclick = function () { CMD_ADVANCED = !CMD_ADVANCED; };
  advanced.appendChild(summary);
  var raw = textInput('!doctor · !pack @user · !token list', '', 'text');
  raw.style.marginTop = '10px';
  raw.onkeydown = function (e) {
    if (e.key === 'Enter' && raw.value.trim()) cmdRun(raw.value.trim(), false);
  };
  advanced.appendChild(raw);
  var rawRow = el('div', 'btn-row');
  rawRow.style.marginTop = '10px';
  rawRow.appendChild(btn('Run raw command', 'primary', function () {
    if (raw.value.trim()) cmdRun(raw.value.trim(), false);
    else toast('Type a command first', true);
  }, 'send'));
  advanced.appendChild(rawRow);
  main.appendChild(advanced);
  cmdApplyFilter(main);
}
function cmdApplyFilter(main) {
  var q = CMD_SEARCH.trim().toLowerCase();
  main.querySelectorAll('.cmd-section').forEach(function (section) {
    var visible = 0;
    section.querySelectorAll('.cmd-card').forEach(function (entry) {
      var show = (CMD_GROUP === 'all'
        || entry.dataset.group === CMD_GROUP)
        && (!q || entry.dataset.search.indexOf(q) >= 0);
      entry.style.display = show ? '' : 'none';
      if (show) visible++;
    });
    section.style.display = visible ? '' : 'none';
  });
}

// --- overview ---------------------------------------------------------
function statCard(iconName, label, num, sub) {
  var box = el('div', 'stat');
  var top = el('div', 'stat-top');
  top.appendChild(icon(iconName));
  top.appendChild(el('span', '', label));
  box.appendChild(top);
  box.appendChild(el('div', 'stat-num', num));
  if (sub) box.appendChild(el('div', 'stat-sub', sub));
  return box;
}
function pageOverview(main) {
  var g = S.global || {}, a = S.automation || {};
  var st = S.status || {}, stats = S.stats || {};
  var servers = serversList();
  var current = SERVER === 'all' ? null : serverById(SERVER);

  if (S.quiet) {
    var banner = el('div', 'banner');
    banner.appendChild(icon('moon'));
    var bText = el('div');
    bText.appendChild(el('b', '', 'Quiet mode is on'));
    bText.appendChild(el('span', '',
      'Everything is stopped but the bots stay online. Wake them when you are ready.'));
    banner.appendChild(bText);
    main.appendChild(banner);
  }
  if (g.scheduleForceOff) {
    var banner2 = el('div', 'banner');
    banner2.appendChild(icon('alert'));
    var b2 = el('div');
    b2.appendChild(el('b', '', 'Force-off is on'));
    b2.appendChild(el('span', '',
      'Every bot is held offline by the owner override, whatever their schedules say.'));
    banner2.appendChild(b2);
    main.appendChild(banner2);
  }

  var hero = card();
  var heroRow = el('div', 'hero');
  heroRow.appendChild(avatarEl(current ? current.name : 'jarvis-army',
    current ? current.iconUrl : null, 54, true));
  var heroText = el('div');
  heroText.style.flex = '1';
  heroText.style.minWidth = '180px';
  heroText.appendChild(el('h2', '',
    current ? current.name : 'All servers'));
  var members = current ? current.memberCount
    : servers.reduce(function (sum, s) {
      return sum + (s.memberCount || 0);
    }, 0);
  heroText.appendChild(el('p', 'hero-sub',
    (current ? '' : servers.length + ' server'
      + (servers.length === 1 ? '' : 's') + ' \\u00b7 ')
    + fmtNum(members || null) + ' members \\u00b7 '
    + visibleChannels('text').length + ' text channels'));
  heroRow.appendChild(heroText);
  var heroBtns = el('div', 'btn-row');
  heroBtns.appendChild(btn('Wake all', 'primary', function () {
    act('wakeAll', {}, { successMsg: 'Waking everybody up' });
  }, 'sun'));
  heroBtns.appendChild(btn('Quiet', 'danger', function () {
    act('quiet', {}, {
      confirmMsg: 'Quiet mode stops everything everywhere. '
        + 'Bots stay online but will not talk, join voice or act. Continue?',
      successMsg: 'Quiet mode on'
    });
  }, 'moon'));
  heroRow.appendChild(heroBtns);
  hero.appendChild(heroRow);
  main.appendChild(hero);

  var online = st.online != null ? st.online
    : bots().filter(function (b) { return b.online; }).length;
  var total = st.total != null ? st.total : bots().length;
  var inVoice = st.inVoice != null ? st.inVoice
    : bots().filter(function (b) { return b.inVoice; }).length;
  var statsGrid = el('div', 'grid stats');
  statsGrid.appendChild(statCard('bots', 'Bots online',
    online + '/' + total,
    bots().filter(function (b) { return b.asleep; }).length + ' asleep'));
  statsGrid.appendChild(statCard('voice', 'In voice', fmtNum(inVoice),
    bots().filter(function (b) { return b.listener; }).length + ' with ears on'));
  statsGrid.appendChild(statCard('chat', 'Replies today',
    fmtNum(stats.repliesToday), 'messages sent'));
  statsGrid.appendChild(statCard('flame', 'Crashouts today',
    fmtNum(stats.crashoutsToday), 'ragebait meltdowns'));
  statsGrid.appendChild(statCard('volume', 'VC joins today',
    fmtNum(stats.vcJoinsToday), 'voice pull-ups'));
  statsGrid.appendChild(statCard('alert', 'Errors today',
    fmtNum(stats.errorsToday), 'check Logs if this climbs'));
  main.appendChild(statsGrid);

  var grid = el('div', 'grid two');
  var quick = card('overview-quick');
  quick.appendChild(cardHead('Quick toggles', 'The switches you reach for most'));
  quick.appendChild(toggleRow('Auto mode',
    'The army runs itself: banter, revival and voice socializing',
    Boolean(a.autoMode),
    function (v) { save({ automation: { autoMode: v } }); }));
  quick.appendChild(toggleRow('Dead-chat revival',
    'Bots restart a conversation when chat goes quiet',
    a.revival !== false,
    function (v) { save({ automation: { revival: v } }); }));
  quick.appendChild(toggleRow('Interaction default',
    'People can wake bots in brand-new channels',
    g.interactDefault !== false,
    function (v) { save({ global: { interactDefault: v } }); }));
  quick.appendChild(toggleRow('Sleep schedule',
    'Staggered sleep windows with a night watch',
    g.sleepEnabled !== false,
    function (v) { save({ global: { sleepEnabled: v } }); }));
  quick.appendChild(toggleRow('Statuses',
    'Rotating presence lines on every bot',
    g.presenceEnabled !== false,
    function (v) { save({ global: { presenceEnabled: v } }); }));
  grid.appendChild(quick);

  var health = card('overview-health');
  health.appendChild(cardHead('Health', 'Doctor, backups and alerts'));
  var lines = (S.doctor && S.doctor.lines) || [];
  if (lines.length) {
    var pre = el('div', 'prewrap', lines.join('\\n'));
    pre.style.marginBottom = '6px';
    health.appendChild(pre);
  } else {
    health.appendChild(el('p', 'note',
      'No doctor report right now. It shows up here when the server sends one.'));
  }
  var backups = S.backups || [];
  var kv1 = el('div', 'kv');
  kv1.appendChild(el('span', 'k', 'Backups'));
  kv1.appendChild(el('span', 'v', backups.length
    ? backups.length + ' \\u00b7 latest ' + fmtAgo(backups[0].at)
    : 'none yet'));
  health.appendChild(kv1);
  var kv2 = el('div', 'kv');
  kv2.appendChild(el('span', 'k', 'Owner alerts'));
  kv2.appendChild(el('span', 'v',
    S.alerts && S.alerts.enabled == null ? 'unknown'
      : S.alerts.enabled ? 'on' : 'off'));
  health.appendChild(kv2);
  var healthBtns = el('div', 'btn-row');
  healthBtns.style.marginTop = '12px';
  healthBtns.appendChild(btn('Back up now', '', function () {
    act('backupNow', {}, { successMsg: 'Backup started' });
  }, 'database'));
  healthBtns.appendChild(btn('Test alert', '', function () {
    act('alertsTest', {}, { successMsg: 'Test alert sent' });
  }, 'bell'));
  healthBtns.appendChild(btn('Manage', 'ghost', function () {
    goPage('settings', 'settings-backups');
  }));
  health.appendChild(healthBtns);
  grid.appendChild(health);
  main.appendChild(grid);

  var roster = card();
  roster.appendChild(cardHead('The army', 'Tap a bot to manage it'));
  if (!bots().length) {
    roster.appendChild(el('p', 'note', 'No bots in the pool yet. Add one on the Bots page.'));
  } else {
    var chips = el('div', 'roster');
    bots().forEach(function (bot) {
      var chip = el('button', 'roster-chip');
      chip.appendChild(botAvatar(bot, 26));
      chip.appendChild(el('span', '', botName(bot)));
      var label = bot.personality && bot.personality.archetypeLabel;
      if (label) chip.appendChild(el('span', 'sub', label));
      chip.onclick = function () { goPage('bots'); };
      chips.appendChild(chip);
    });
    roster.appendChild(chips);
  }
  main.appendChild(roster);
}

// --- bots -------------------------------------------------------------
function pageBots(main) {
  var add = card('bots-add');
  add.appendChild(cardHead('Add a bot',
    'Paste a Discord bot token. It goes straight to the server and is never shown again.'));
  var form = el('div', 'form-grid');
  var labelInput = textInput('Label, e.g. zo');
  var tokenInput = textInput('Bot token', null, 'password');
  form.appendChild(field('Label', labelInput));
  form.appendChild(field('Token', tokenInput));
  add.appendChild(form);
  var addRow = el('div', 'btn-row');
  addRow.style.marginTop = '14px';
  addRow.appendChild(btn('Add bot', 'primary', function () {
    var label = labelInput.value.trim();
    var token = tokenInput.value.trim();
    tokenInput.value = '';
    if (!label || !token) { toast('Label and token are both required', true); return; }
    act('addBot', { label: label, token: token }, {
      confirmMsg: 'Add "' + label + '" to the pool?',
      successMsg: 'Bot added'
    });
  }, 'plus'));
  add.appendChild(addRow);
  main.appendChild(add);

  var toolbar = el('div', 'toolbar');
  toolbar.appendChild(searchBox('Search bots', BOT_SEARCH, function (v) {
    BOT_SEARCH = v;
    var list = document.getElementById('bot-list');
    if (list) { list.textContent = ''; fillBotList(list); }
  }));
  var filters = el('div', 'chips');
  var filterPairs = [['all', 'All'], ['online', 'Online'],
    ['asleep', 'Asleep'], ['offline', 'Offline'], ['voice', 'In voice']];
  if (SERVER !== 'all') {
    filterPairs.splice(1, 0, ['in-server', 'In this server']);
  }
  filterPairs.forEach(function (pair) {
    var chip = el('button',
      'chip' + (BOT_FILTER === pair[0] ? ' on' : ''), pair[1]);
    chip.onclick = function () { BOT_FILTER = pair[0]; render(); };
    filters.appendChild(chip);
  });
  toolbar.appendChild(filters);
  main.appendChild(toolbar);

  var list = el('div');
  list.id = 'bot-list';
  fillBotList(list);
  main.appendChild(list);
}
function fillBotList(list) {
  var query = BOT_SEARCH.trim().toLowerCase();
  var shown = bots().filter(function (bot) {
    if (query && (botName(bot) + ' ' + (bot.username || '') + ' '
      + bot.label).toLowerCase().indexOf(query) < 0) return false;
    if (BOT_FILTER === 'online') return bot.online && !bot.asleep;
    if (BOT_FILTER === 'asleep') return bot.asleep;
    if (BOT_FILTER === 'offline') return !bot.online;
    if (BOT_FILTER === 'voice') return bot.inVoice;
    if (BOT_FILTER === 'in-server') {
      return (bot.guildIds || []).indexOf(SERVER) >= 0;
    }
    return true;
  });
  if (SERVER !== 'all') {
    shown.sort(function (a, b) {
      var ai = (a.guildIds || []).indexOf(SERVER) >= 0 ? 0 : 1;
      var bi = (b.guildIds || []).indexOf(SERVER) >= 0 ? 0 : 1;
      return ai - bi;
    });
  }
  if (!shown.length) {
    list.appendChild(emptyState('bots', 'No bots match',
      bots().length ? 'Try a different search or filter.'
        : 'Add your first bot above and it will show up here.'));
    return;
  }
  var grid = el('div', 'grid bots');
  shown.forEach(function (bot) { grid.appendChild(botCard(bot)); });
  list.appendChild(grid);
}
function botCard(bot) {
  var status = botStatus(bot);
  var box = el('div', 'bot-card');
  var top = el('div', 'bot-top');
  top.appendChild(botAvatar(bot, 48));
  var names = el('div');
  names.style.minWidth = '0';
  names.appendChild(el('div', 'bot-name', botName(bot)));
  names.appendChild(el('div', 'bot-sub',
    bot.username ? '@' + bot.username : bot.label));
  top.appendChild(names);
  box.appendChild(top);

  var badges = el('div', 'bot-badges');
  badges.appendChild(badge(status.label, status.cls));
  if (SERVER !== 'all') {
    badges.appendChild((bot.guildIds || []).indexOf(SERVER) >= 0
      ? badge('in this server', 'green')
      : badge('not in this server', ''));
  }
  if (bot.scopeGuildId) {
    var home = serverById(bot.scopeGuildId);
    badges.appendChild(badge('own bot \\u00b7 '
      + (home ? home.name : 'one server only'), 'amber'));
  }
  if (bot.inVoice) badges.appendChild(badge('in voice', ''));
  if (bot.listener) badges.appendChild(badge('ears on', ''));
  var p = bot.personality;
  if (p && p.archetypeLabel) {
    badges.appendChild(badge(p.archetypeLabel
      + (p.dialect ? ' \\u00b7 ' + p.dialect : ''), ''));
  }
  box.appendChild(badges);

  box.appendChild(toggleRow('Enabled',
    bot.enabled ? 'In the pool and allowed online' : 'Parked offline',
    bot.enabled, function (v) {
      if (!v && !confirm('Disable ' + botName(bot)
        + '? It goes offline until you turn it back on.')) { render(); return; }
      patchBot(bot.id, { enabled: v });
    }));
  box.appendChild(toggleRow('Ears',
    'Listens in voice and can answer out loud',
    bot.listener, function (v) { patchBot(bot.id, { listener: v }); }));

  var schedWrap = el('div');
  schedWrap.appendChild(el('div', 'field-label', 'Schedule'));
  var schedRow = el('div', 'schedule-row');
  var schedInput = textInput('always, off, or 18-2', bot.schedule || 'always');
  schedRow.appendChild(schedInput);
  schedRow.appendChild(btn('Save', 'small', function () {
    patchBot(bot.id, { schedule: schedInput.value.trim() || 'always' });
  }));
  schedWrap.appendChild(schedRow);
  var schedChips = el('div', 'chips');
  schedChips.style.marginTop = '8px';
  ['always', 'off'].forEach(function (value) {
    var chip = el('button',
      'chip' + ((bot.schedule || 'always') === value ? ' on' : ''), value);
    chip.onclick = function () { patchBot(bot.id, { schedule: value }); };
    schedChips.appendChild(chip);
  });
  schedWrap.appendChild(schedChips);
  box.appendChild(schedWrap);

  box.appendChild(sliderRow('Voice pitch', 'How high this bot speaks',
    0.5, 2, 0.05, bot.pitch == null ? 1 : bot.pitch,
    function (v) { return v.toFixed(2) + 'x'; },
    function (v) { patchBot(bot.id, { pitch: v }); }));
  box.appendChild(sliderRow('Voice rate',
    'How fast this bot speaks (0.92 is natural)',
    0.7, 1.25, 0.01, bot.voiceRate == null ? 0.92 : bot.voiceRate,
    function (v) { return v.toFixed(2) + 'x'; },
    function (v) { patchBot(bot.id, { voiceRate: v }); }));

  var manage = el('div');
  manage.appendChild(el('div', 'field-label', 'Manage'));
  var renameRow = el('div', 'schedule-row');
  var renameInput = textInput('New name', botName(bot));
  renameRow.appendChild(renameInput);
  renameRow.appendChild(btn('Rename', 'small', function () {
    var name = renameInput.value.trim();
    if (!name) { toast('Name cannot be empty', true); return; }
    act('renameBot', { botId: bot.id, name: name },
      { successMsg: 'Renamed to ' + name });
  }));
  manage.appendChild(renameRow);
  var pfpRow = el('div', 'schedule-row');
  pfpRow.style.marginTop = '8px';
  var pfpInput = textInput('https:// image URL for profile picture');
  pfpRow.appendChild(pfpInput);
  pfpRow.appendChild(btn('Set picture', 'small', function () {
    var url = pfpInput.value.trim();
    if (!url) { toast('Paste an image URL first', true); return; }
    act('pfpBot', { botId: bot.id, url: url },
      { successMsg: 'Profile picture updated' });
  }));
  manage.appendChild(pfpRow);
  var removeRow = el('div', 'btn-row');
  removeRow.style.marginTop = '10px';
  removeRow.appendChild(btn('Remove bot', 'danger small', function () {
    act('removeBot', { botId: bot.id }, {
      confirmMsg: 'Remove ' + botName(bot)
        + ' from the pool for good? Its token and settings go with it.',
      successMsg: botName(bot) + ' removed'
    });
  }, 'trash'));
  manage.appendChild(removeRow);
  box.appendChild(manage);
  return box;
}

// --- users ------------------------------------------------------------
function angerBadge(anger) {
  if (!anger) return badge('calm', 'green');
  if (anger >= 100) return badge('crashout level', 'red');
  if (anger >= 65) return badge('heated', 'red');
  if (anger >= 35) return badge('annoyed', 'amber');
  return badge('a little heated', 'amber');
}
function pageUsers(main) {
  var users = scopedUsers();
  var board = card('users-leaderboard');
  board.appendChild(cardHead('Leaderboard',
    'Who the army has been cooking'));
  var cols = el('div', 'grid two');
  [['Most roasted', 'roasted'], ['Most crashouts caused', 'crashoutsCaused']]
    .forEach(function (pair) {
      var col = el('div');
      col.appendChild(el('div', 'field-label', pair[0]));
      var top = users.slice().sort(function (a, b) {
        return (b.stats[pair[1]] || 0) - (a.stats[pair[1]] || 0);
      }).filter(function (u) { return u.stats[pair[1]] > 0; }).slice(0, 5);
      if (!top.length) {
        col.appendChild(el('p', 'note', 'Nobody yet. Peaceful server.'));
      }
      top.forEach(function (user, i) {
        var row = el('div', 'leader-row');
        row.appendChild(el('span', 'rank' + (i === 0 ? ' first' : ''),
          String(i + 1)));
        row.appendChild(avatarEl(user.name, user.avatarUrl, 30));
        var name = el('span', '', user.name);
        name.style.flex = '1';
        row.appendChild(name);
        row.appendChild(el('b', '', fmtNum(user.stats[pair[1]])));
        col.appendChild(row);
      });
      cols.appendChild(col);
    });
  board.appendChild(cols);
  main.appendChild(board);

  var toolbar = el('div', 'toolbar');
  toolbar.appendChild(searchBox('Search people', USER_SEARCH, function (v) {
    USER_SEARCH = v;
    var list = document.getElementById('user-list');
    if (list) { list.textContent = ''; fillUserList(list); }
  }));
  toolbar.appendChild(segmented([
    { value: 'recent', label: 'Recent' },
    { value: 'roasted', label: 'Roasted' },
    { value: 'anger', label: 'Anger' }
  ], USER_SORT, function (v) { USER_SORT = v; render(); }));
  main.appendChild(toolbar);

  var list = el('div');
  list.id = 'user-list';
  fillUserList(list);
  main.appendChild(list);
}
function fillUserList(list) {
  var query = USER_SEARCH.trim().toLowerCase();
  var shown = scopedUsers().filter(function (user) {
    return !query || user.name.toLowerCase().indexOf(query) >= 0
      || (user.controls.nickname || '').toLowerCase().indexOf(query) >= 0;
  }).sort(function (a, b) {
    if (USER_SORT === 'roasted') return b.stats.roasted - a.stats.roasted;
    if (USER_SORT === 'anger') return b.anger - a.anger;
    return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
  });
  if (!shown.length) {
    list.appendChild(emptyState('users', 'No people yet',
      'As people talk in the server, the army remembers them and they show up here.'));
    return;
  }
  var grid = el('div', 'grid bots');
  shown.forEach(function (user) { grid.appendChild(userCard(user)); });
  list.appendChild(grid);
}
function userCard(user) {
  var c = user.controls;
  var box = el('div', 'bot-card');
  var top = el('div', 'bot-top');
  top.appendChild(avatarEl(user.name, user.avatarUrl, 48));
  var names = el('div');
  names.style.minWidth = '0';
  names.appendChild(el('div', 'bot-name',
    c.nickname ? user.name + ' (' + c.nickname + ')' : user.name));
  names.appendChild(el('div', 'bot-sub',
    (user.familiarity != null ? user.familiarity + ' \\u00b7 ' : '')
    + fmtAgo(user.lastSeenAt)));
  top.appendChild(names);
  box.appendChild(top);

  var badges = el('div', 'bot-badges');
  badges.appendChild(angerBadge(user.anger));
  if (user.grudge) badges.appendChild(badge('grudge held', 'red'));
  if (c.favorite) badges.appendChild(badge('favorite', 'green'));
  if (c.target) badges.appendChild(badge('target', 'amber'));
  if (c.ignore) badges.appendChild(badge('ignored', ''));
  if (user.receipts) {
    badges.appendChild(badge(user.receipts + ' receipts', ''));
  }
  box.appendChild(badges);
  box.appendChild(el('p', 'bot-meta',
    'Roasted ' + fmtNum(user.stats.roasted)
    + ' \\u00b7 crashouts caused ' + fmtNum(user.stats.crashoutsCaused)
    + ' \\u00b7 glazed ' + fmtNum(user.stats.glazing)));

  var open = Boolean(EXPANDED_USER[user.id]);
  var expandBtn = btn(open ? 'Hide controls' : 'Controls', 'small ghost',
    function () {
      EXPANDED_USER[user.id] = !open;
      render();
    }, 'chevron');
  box.appendChild(expandBtn);
  if (!open) return box;

  box.appendChild(toggleRow('Favorite',
    'Bots are warmer with them and check in more',
    c.favorite, function (v) { patchUser(user.id, { favorite: v }); }));
  box.appendChild(toggleRow('Target',
    'Bots focus their banter and roasts on them',
    c.target, function (v) { patchUser(user.id, { target: v }); }));
  box.appendChild(toggleRow('Ignore',
    'Bots leave them completely alone',
    c.ignore, function (v) { patchUser(user.id, { ignore: v }); }));
  box.appendChild(toggleRow('Welcome back',
    'Greet them when they return after being away',
    c.welcomeBack, function (v) { patchUser(user.id, { welcomeBack: v }); }));
  box.appendChild(toggleRow('Repeat callbacks',
    'Bots may repeat their funny lines back later',
    c.repeatMe, function (v) { patchUser(user.id, { repeatMe: v }); }));
  box.appendChild(sliderRow('Ragebait sensitivity',
    'How fast baiting them heats the bots up',
    0.1, 3, 0.1, c.ragebaitSensitivity,
    function (v) { return v.toFixed(1) + 'x'; },
    function (v) { patchUser(user.id, { ragebaitSensitivity: v }); }));

  var nickWrap = el('div');
  nickWrap.appendChild(el('div', 'field-label', 'Nickname bots use'));
  var nickRow = el('div', 'schedule-row');
  var nickInput = textInput('e.g. twin', c.nickname || '');
  nickRow.appendChild(nickInput);
  nickRow.appendChild(btn('Save', 'small', function () {
    patchUser(user.id, { nickname: nickInput.value.trim() || null });
  }));
  nickWrap.appendChild(nickRow);
  box.appendChild(nickWrap);

  var actWrap = el('div');
  actWrap.appendChild(el('div', 'field-label', 'Send the army'));
  var chanSel = channelSelect('text', USER_CHANNEL[user.id], 'Channel');
  chanSel.style.width = '100%';
  chanSel.onchange = function () { USER_CHANNEL[user.id] = chanSel.value; };
  actWrap.appendChild(chanSel);
  var actRow = el('div', 'btn-row');
  actRow.style.marginTop = '10px';
  function userAction(action, label, confirmMsg, successMsg) {
    return btn(label, 'small', function () {
      if (!chanSel.value) { toast('Pick a channel first', true); return; }
      act(action, { channelId: chanSel.value, userId: user.id }, {
        confirmMsg: confirmMsg, successMsg: successMsg
      });
    });
  }
  actRow.appendChild(userAction('pack', 'Pack',
    'Start pack mode on ' + user.name
    + '? The whole army roasts them, playful only, and saying stop ends it instantly.',
    'Pack started'));
  actRow.appendChild(userAction('userDebate', 'Debate', null,
    'Debate started'));
  actRow.appendChild(userAction('userHype', 'Hype up', null, 'Hyping them up'));
  actRow.appendChild(userAction('userCompliment', 'Compliment', null,
    'Compliment sent'));
  actWrap.appendChild(actRow);
  var viewRow = el('div', 'btn-row');
  viewRow.style.marginTop = '8px';
  viewRow.appendChild(btn('Memory', 'small ghost', function () {
    act('memoryView', { userId: user.id },
      { showData: 'What the army remembers about ' + user.name, reload: false });
  }, 'eye'));
  viewRow.appendChild(btn('Receipts', 'small ghost', function () {
    act('receiptsView', { userId: user.id },
      { showData: 'Receipts on ' + user.name, reload: false });
  }, 'logs'));
  viewRow.appendChild(btn('Forget them', 'danger small', function () {
    act('forgetUser', { userId: user.id }, {
      confirmMsg: 'Forget everything about ' + user.name
        + '? Memory, receipts and grudges all go. This cannot be undone.',
      successMsg: user.name + ' forgotten'
    });
  }, 'trash'));
  actWrap.appendChild(viewRow);
  box.appendChild(actWrap);
  return box;
}

// --- chat -------------------------------------------------------------
function pageChat(main) {
  var repeatCard = card('chat-repeat');
  repeatCard.appendChild(cardHead('Random repeat',
    'Bots randomly repeat what users say. Global default for '
    + 'channels without their own repeat style; per-channel '
    + 'controls are on each channel card below.'));
  var gMode = (S.global && S.global.repeatMode) || 'twist';
  var gRate = S.global
    && typeof S.global.repeatRate === 'number'
    ? S.global.repeatRate : 0.08;
  repeatCard.appendChild(toggleRow('Random repeat everywhere',
    'Turn the global repeat mode on (random) or off',
    gMode !== 'off', function (v) {
      save({ global: { repeatMode: v ? 'random' : 'off' } });
    }));
  var gRow = el('div', 'select-row');
  var gGrow = el('div', 'grow');
  gGrow.style.flex = '1';
  gGrow.appendChild(el('div', 'row-label', 'Global repeat style'));
  gGrow.appendChild(el('div', 'row-desc',
    'Twist, exact verbatim, or random coin-flip per message.'));
  gRow.appendChild(gGrow);
  gRow.appendChild(segmented([
    { value: 'off', label: 'Off' },
    { value: 'twist', label: 'Twist' },
    { value: 'exact', label: 'Exact' },
    { value: 'random', label: 'Random' }
  ], gMode, function (v) { save({ global: { repeatMode: v } }); }));
  repeatCard.appendChild(gRow);
  repeatCard.appendChild(sliderRow('Global repeat rate',
    'Chance an eligible message gets repeated',
    0, 1, 0.01, gRate,
    function (v) { return Math.round(v * 100) + '%'; },
    function (v) { save({ global: { repeatRate: v } }); }));
  main.appendChild(repeatCard);

  var actions = card('chat-actions');
  actions.appendChild(cardHead('Start something',
    'Convos, speaking as a bot, and summoning'));
  var form = el('div', 'form-grid');
  var convoChan = channelSelect('text', null, 'Convo channel');
  var topicInput = textInput('Topic, e.g. is cereal soup');
  form.appendChild(field('Convo channel', convoChan));
  form.appendChild(field('Topic (optional)', topicInput));
  actions.appendChild(form);
  var convoRow = el('div', 'btn-row');
  convoRow.style.marginTop = '12px';
  convoRow.appendChild(btn('Start convo', 'primary', function () {
    if (!convoChan.value) { toast('Pick a channel first', true); return; }
    var params = { channelId: convoChan.value };
    if (topicInput.value.trim()) params.topic = topicInput.value.trim();
    act('convo', params, { successMsg: 'Convo started' });
  }, 'chat'));
  convoRow.appendChild(btn('Stop convo', '', function () {
    if (!convoChan.value) { toast('Pick a channel first', true); return; }
    act('stopConvo', { channelId: convoChan.value },
      { successMsg: 'Convo stopped' });
  }));
  actions.appendChild(convoRow);

  var sayForm = el('div', 'form-grid');
  sayForm.style.marginTop = '18px';
  var sayBot = botSelect(null, null);
  var sayChan = channelSelect('text', null, 'Say channel');
  var sayText = textInput('What should they say?');
  sayForm.appendChild(field('Say as', sayBot));
  sayForm.appendChild(field('In channel', sayChan));
  sayForm.appendChild(field('Message', sayText, true));
  actions.appendChild(sayForm);
  var sayRow = el('div', 'btn-row');
  sayRow.style.marginTop = '12px';
  sayRow.appendChild(btn('Send', 'primary', function () {
    if (!sayBot.value || !sayChan.value || !sayText.value.trim()) {
      toast('Bot, channel and message are all required', true); return;
    }
    act('say', {
      botId: sayBot.value, channelId: sayChan.value,
      text: sayText.value.trim()
    }, { successMsg: 'Sent' });
  }, 'send'));
  actions.appendChild(sayRow);

  var summonForm = el('div', 'form-grid');
  summonForm.style.marginTop = '18px';
  var summonBot = botSelect('', 'Any awake bot');
  var summonChan = channelSelect('text', null, 'Summon channel');
  summonForm.appendChild(field('Summon', summonBot));
  summonForm.appendChild(field('To channel', summonChan));
  actions.appendChild(summonForm);
  var summonRow = el('div', 'btn-row');
  summonRow.style.marginTop = '12px';
  summonRow.appendChild(btn('Summon', '', function () {
    if (!summonChan.value) { toast('Pick a channel first', true); return; }
    var params = { channelId: summonChan.value };
    if (summonBot.value) params.botId = summonBot.value;
    act('summon', params, { successMsg: 'Summoned' });
  }, 'zap'));
  actions.appendChild(summonRow);
  main.appendChild(actions);

  serversList().filter(function (srv) {
    return SERVER === 'all' || srv.id === SERVER;
  }).forEach(function (srv) {
    main.appendChild(serverAccessCard(srv));
  });

  var toolbar = el('div', 'toolbar');
  toolbar.appendChild(searchBox('Search channels', CH_SEARCH, function (v) {
    CH_SEARCH = v;
    var list = document.getElementById('channel-list');
    if (list) { list.textContent = ''; fillChannelList(list); }
  }));
  var filters = el('div', 'chips');
  [['all', 'All'], ['blacklisted', 'Blacklisted'],
   ['configured', 'Configured']].forEach(function (pair) {
    var chip = el('button',
      'chip' + (CH_FILTER === pair[0] ? ' on' : ''), pair[1]);
    chip.onclick = function () { CH_FILTER = pair[0]; render(); };
    filters.appendChild(chip);
  });
  toolbar.appendChild(filters);
  main.appendChild(toolbar);

  var list = el('div');
  list.id = 'channel-list';
  fillChannelList(list);
  main.appendChild(list);
}
function serverAccessCard(srv) {
  var cfg = guildCfg(srv.id);
  var access = accessOf(srv.id);
  var welcome = cfg.welcome || { enabled: true, channelId: null };
  var box = card();
  var head = cardHead(srv.name, 'Where bots may act, and the welcome squad');
  head.insertBefore(avatarEl(srv.name, srv.iconUrl, 38, true), head.firstChild);
  box.appendChild(head);
  var modeRow = el('div', 'select-row');
  var grow = el('div', 'grow');
  grow.style.flex = '1';
  grow.appendChild(el('div', 'row-label', 'Channel access'));
  grow.appendChild(el('div', 'row-desc', access.mode === 'allowlist'
    ? 'Bots only act in allowlisted channels (DMs always work)'
    : 'Bots may act everywhere except blacklisted channels'));
  modeRow.appendChild(grow);
  modeRow.appendChild(segmented([
    { value: 'all', label: 'All channels' },
    { value: 'allowlist', label: 'Allowlist only' }
  ], access.mode, function (v) {
    patchGuild(srv.id, { channelAccess: { mode: v } });
  }));
  box.appendChild(modeRow);
  box.appendChild(toggleRow('Welcome squad',
    'Bots greet new members when they join',
    welcome.enabled !== false, function (v) {
      patchGuild(srv.id, { welcome: { enabled: v } });
    }));
  var welcomeRow = el('div', 'select-row');
  var wGrow = el('div', 'grow');
  wGrow.style.flex = '1';
  wGrow.appendChild(el('div', 'row-label', 'Welcome channel'));
  wGrow.appendChild(el('div', 'row-desc',
    'Where the greeting lands. System channel uses Discord\\u2019s default.'));
  welcomeRow.appendChild(wGrow);
  var welcomeSel = channelSelect('text', welcome.channelId,
    'Welcome channel', srv.id);
  var sysOpt = el('option', '', 'System channel');
  sysOpt.value = '';
  if (!welcome.channelId) sysOpt.selected = true;
  welcomeSel.insertBefore(sysOpt, welcomeSel.firstChild);
  welcomeSel.onchange = function () {
    patchGuild(srv.id, {
      welcome: { channelId: welcomeSel.value || null }
    });
  };
  welcomeRow.appendChild(welcomeSel);
  box.appendChild(welcomeRow);
  return box;
}
function fillChannelList(list) {
  var query = CH_SEARCH.trim().toLowerCase();
  var shown = visibleChannels('text').filter(function (ch) {
    if (CH_FILTER === 'blacklisted' && !ch.blacklisted) return false;
    if (CH_FILTER === 'configured' && !ch.configured) return false;
    if (!query) return true;
    return (ch.name + ' ' + (ch.guildName || '') + ' '
      + (ch.parentName || '')).toLowerCase().indexOf(query) >= 0;
  });
  if (!shown.length) {
    list.appendChild(emptyState('chat', 'No channels found',
      'Once the bots are in a server, its channels show up here by name.'));
    return;
  }
  var lastGroup = null;
  shown.forEach(function (ch) {
    var groupParts = [];
    if (SERVER === 'all') groupParts.push(ch.guildName || 'Other channels');
    if (ch.parentName) groupParts.push(ch.parentName);
    var group = groupParts.join(' \\u00b7 ');
    if (group && group !== lastGroup) {
      list.appendChild(groupHead(group));
      lastGroup = group;
    }
    list.appendChild(channelRow(ch));
  });
}
function channelRow(ch) {
  var cfg = (S.channels || {})[ch.id] || {};
  var val = function (key, def) {
    return cfg[key] === undefined ? def : cfg[key];
  };
  var open = Boolean(EXPANDED[ch.id]);
  var box = el('div', 'channel' + (open ? ' open' : '')
    + (ch.blacklisted ? ' blacklisted' : ''));
  var head = el('button', 'channel-head');
  head.title = ch.id;
  var hash = el('span', 'channel-hash');
  hash.appendChild(icon('hash'));
  head.appendChild(hash);
  var names = el('div');
  names.style.minWidth = '0';
  names.appendChild(el('div', 'channel-name', ch.name));
  var sub = [];
  if (SERVER === 'all' && ch.guildName) sub.push(ch.guildName);
  if (ch.parentName) sub.push(ch.parentName);
  if (ch.type && ch.type !== 'text') sub.push(ch.type);
  if (!ch.configured) sub.push('using defaults');
  if (sub.length) names.appendChild(el('div', 'channel-sub', sub.join(' \\u00b7 ')));
  head.appendChild(names);
  if (ch.blacklisted) head.appendChild(badge('blacklisted', 'red'));
  else if (val('interact', true) === false) {
    head.appendChild(badge('interaction off', 'amber'));
  }
  var chev = el('span', 'chev');
  chev.appendChild(icon('chevron'));
  head.appendChild(chev);
  head.onclick = function () { EXPANDED[ch.id] = !open; render(); };
  box.appendChild(head);
  if (!open) return box;

  var body = el('div', 'channel-body');
  body.appendChild(toggleRow('Let people wake bots here',
    'Bots respond when mentioned or called by name',
    val('interact', true), function (v) {
      patchChannel(ch.id, { interact: v });
    }));
  body.appendChild(toggleRow('Ambient replies',
    'Bots occasionally join in without being mentioned',
    val('reply', false), function (v) {
      patchChannel(ch.id, { reply: v });
    }));
  body.appendChild(toggleRow('Reactions',
    'Bots react to messages here',
    val('react', false), function (v) {
      patchChannel(ch.id, { react: v });
    }));
  var autoRow = el('div', 'select-row');
  var autoGrow = el('div', 'grow');
  autoGrow.style.flex = '1';
  autoGrow.appendChild(el('div', 'row-label', 'Auto-chat'));
  autoGrow.appendChild(el('div', 'row-desc',
    'Bots start conversations on their own. Auto follows the global setting.'));
  autoRow.appendChild(autoGrow);
  var autoVal = val('autoChat', null);
  autoRow.appendChild(segmented([
    { value: 'auto', label: 'Auto' },
    { value: 'on', label: 'On' },
    { value: 'off', label: 'Off' }
  ], autoVal === null ? 'auto' : autoVal ? 'on' : 'off', function (v) {
    patchChannel(ch.id, {
      autoChat: v === 'auto' ? null : v === 'on'
    });
  }));
  body.appendChild(autoRow);
  body.appendChild(toggleRow('Speak replies',
    'Bots read their replies aloud when they are in voice',
    val('speakReplies', false), function (v) {
      patchChannel(ch.id, { speakReplies: v });
    }));
  body.appendChild(toggleRow('Dead-chat revival',
    'Bots can restart the conversation when it dies here',
    val('revival', true), function (v) {
      patchChannel(ch.id, { revival: v });
    }));
  body.appendChild(toggleRow('Random repeat',
    'Bots randomly repeat what people say here',
    val('repeatMode', 'twist') !== 'off', function (v) {
      patchChannel(ch.id, {
        repeatEnabled: v, repeatMode: v ? 'random' : 'off'
      });
    }));
  var repeatRow = el('div', 'select-row');
  var repeatGrow = el('div', 'grow');
  repeatGrow.style.flex = '1';
  repeatGrow.appendChild(el('div', 'row-label', 'Repeat style'));
  repeatGrow.appendChild(el('div', 'row-desc',
    'Twist echoes with a twist, exact repeats verbatim, '
    + 'random flips a coin (random bot, random delay).'));
  repeatRow.appendChild(repeatGrow);
  repeatRow.appendChild(segmented([
    { value: 'off', label: 'Off' },
    { value: 'twist', label: 'Twist' },
    { value: 'exact', label: 'Exact' },
    { value: 'random', label: 'Random' }
  ], val('repeatMode', 'twist'), function (v) {
    patchChannel(ch.id, { repeatMode: v, repeatEnabled: v !== 'off' });
  }));
  body.appendChild(repeatRow);

  var vibeRow = el('div', 'select-row');
  var vibeGrow = el('div', 'grow');
  vibeGrow.style.flex = '1';
  vibeGrow.appendChild(el('div', 'row-label', 'Vibe'));
  vibeGrow.appendChild(el('div', 'row-desc',
    'How unhinged the bots get in this channel'));
  vibeRow.appendChild(vibeGrow);
  vibeRow.appendChild(segmented([
    { value: 'chill', label: 'Chill' },
    { value: 'normal', label: 'Normal' },
    { value: 'chaotic', label: 'Chaotic' }
  ], val('vibe', 'normal'), function (v) {
    patchChannel(ch.id, { vibe: v });
  }));
  body.appendChild(vibeRow);

  if (ch.guildId && accessOf(ch.guildId).mode === 'allowlist') {
    var list = accessOf(ch.guildId).text || [];
    body.appendChild(toggleRow('On the allowlist',
      'Allowlist mode is on, so bots only act in listed channels',
      list.indexOf(ch.id) >= 0, function (v) {
        var next = v ? list.concat([ch.id])
          : list.filter(function (id) { return id !== ch.id; });
        patchGuild(ch.guildId, { channelAccess: { text: next } });
      }));
  }
  if (ch.guildId) {
    body.appendChild(toggleRow('Blacklisted',
      'Bots never act here. Beats every other setting.',
      ch.blacklisted, function (v) {
        var list = accessOf(ch.guildId).blacklist || [];
        var next = v ? list.concat([ch.id])
          : list.filter(function (id) { return id !== ch.id; });
        patchGuild(ch.guildId, { channelAccess: { blacklist: next } });
      }));
  }

  body.appendChild(el('div', 'more-head', 'Fine tuning'));
  var speedRow = el('div', 'select-row');
  var speedGrow = el('div', 'grow');
  speedGrow.style.flex = '1';
  speedGrow.appendChild(el('div', 'row-label', 'Reply speed'));
  speedGrow.appendChild(el('div', 'row-desc', 'How fast bots type back here'));
  speedRow.appendChild(speedGrow);
  var speedVal = val('speed', null);
  speedRow.appendChild(selectEl([
    { value: '', label: 'Global speed' },
    { value: 'instant', label: 'Instant' },
    { value: '0.5', label: '0.5x (slow)' },
    { value: '0.75', label: '0.75x' },
    { value: '1', label: '1x' },
    { value: '1.5', label: '1.5x' },
    { value: '2', label: '2x (fast)' }
  ], speedVal === null ? '' : String(speedVal), function (v) {
    patchChannel(ch.id, {
      speed: v === '' ? null : v === 'instant' ? 'instant' : Number(v)
    });
  }, 'Reply speed'));
  body.appendChild(speedRow);
  body.appendChild(sliderRow('Banter amount',
    'How much back-and-forth bots stir up here',
    0.25, 4, 0.25, val('banterScale', 1),
    function (v) { return v.toFixed(2).replace(/0$/, '') + 'x'; },
    function (v) { patchChannel(ch.id, { banterScale: v }); }));
  body.appendChild(sliderRow('Reaction rate',
    'Chance a message gets a reaction',
    0.02, 1, 0.01, val('reactRate', 0.15),
    function (v) { return Math.round(v * 100) + '%'; },
    function (v) { patchChannel(ch.id, { reactRate: v }); }));
  body.appendChild(sliderRow('Repeat rate',
    'Chance a message gets repeated back',
    0, 1, 0.01, val('repeatRate', 0.08),
    function (v) { return Math.round(v * 100) + '%'; },
    function (v) { patchChannel(ch.id, { repeatRate: v }); }));
  box.appendChild(body);
  return box;
}

// --- voice ------------------------------------------------------------
var VC_TARGET = 'all', VC_SPEAK_TEXT = '';
function vcTargetParams() {
  if (VC_TARGET.indexOf('group:') === 0) {
    return { group: VC_TARGET.slice(6) };
  }
  if (VC_TARGET !== 'all') return { botIds: [VC_TARGET] };
  return {};
}
function voiceControlCard(srv) {
  var box = card('voice-control');
  box.appendChild(cardHead('Voice control',
    'Who is in voice, and move the army around. Blacklisted '
    + 'channels and unapproved servers are refused.'));
  var inGuild = bots().filter(function (b) {
    return (b.guildIds || []).indexOf(srv.id) >= 0;
  });
  var pickRow = el('div', 'select-row');
  var pickGrow = el('div', 'grow');
  pickGrow.style.flex = '1';
  pickGrow.appendChild(el('div', 'row-label', 'Bots'));
  pickGrow.appendChild(el('div', 'row-desc',
    'One bot, a whole group, or every army bot in this server'));
  pickRow.appendChild(pickGrow);
  var options = [{ value: 'all', label: 'All bots in server' }]
    .concat((S.groups || []).filter(function (g) {
      return !g.guildId || g.guildId === srv.id;
    }).map(function (g) {
      return { value: 'group:' + g.name, label: 'Group: ' + g.name };
    }))
    .concat(inGuild.map(function (b) {
      return { value: b.id, label: botName(b)
        + (b.online ? '' : ' (offline)') };
    }));
  if (!options.some(function (o) { return o.value === VC_TARGET; })) {
    VC_TARGET = 'all';
  }
  pickRow.appendChild(selectEl(options, VC_TARGET, function (v) {
    VC_TARGET = v;
  }, 'Bots to control'));
  box.appendChild(pickRow);

  var voiceChannels = channelList().filter(function (ch) {
    return ch.guildId === srv.id && isVoiceType(ch.type);
  });
  if (!voiceChannels.length) {
    box.appendChild(el('p', 'note', 'No voice channels visible here.'));
  }
  voiceChannels.forEach(function (ch) {
    var row = el('div', 'toggle-row');
    var hash = el('span', 'channel-hash');
    hash.appendChild(icon('volume'));
    row.appendChild(hash);
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'row-label', ch.name
      + (ch.blacklisted ? ' (blacklisted)' : '')));
    var members = ch.voiceMembers || [];
    grow.appendChild(el('div', 'row-desc', members.length
      ? members.map(function (m) {
        return m.name + (m.bot ? ' [bot]' : '')
          + (m.selfMute || m.serverMute ? ' (muted)' : '')
          + (m.selfDeaf || m.serverDeaf ? ' (deafened)' : '');
      }).join(', ')
      : 'Empty'));
    row.appendChild(grow);
    var joinBtn = btn('Join / move here', 'ghost', function () {
      var params = vcTargetParams();
      params.guildId = srv.id;
      params.channelId = ch.id;
      act('vcJoin', params, { successMsg: 'Bots joined ' + ch.name });
    });
    if (ch.blacklisted) joinBtn.disabled = true;
    row.appendChild(joinBtn);
    box.appendChild(row);
  });

  var voiceStateHere = function (b) {
    var states = b.voiceStates && b.voiceStates.length
      ? b.voiceStates
      : (b.voiceGuildId ? [{ channelId: b.voiceChannelId,
          guildId: b.voiceGuildId, muted: b.voiceMuted,
          deafened: b.voiceDeafened }] : []);
    return states.filter(function (x) { return x.guildId === srv.id; })[0]
      || null;
  };
  var inVoice = inGuild.filter(function (b) {
    return Boolean(voiceStateHere(b));
  });
  box.appendChild(el('div', 'more-head', 'Bots in voice'));
  if (!inVoice.length) {
    box.appendChild(el('p', 'note', 'No army bots in voice here right now.'));
  }
  inVoice.forEach(function (bot) {
    var row = el('div', 'toggle-row');
    row.appendChild(botAvatar(bot, 36));
    var grow = el('div', 'grow');
    var vsHere = voiceStateHere(bot) || {};
    var chan = voiceChannels.filter(function (c) {
      return c.id === vsHere.channelId;
    })[0];
    grow.appendChild(el('div', 'row-label', botName(bot)));
    grow.appendChild(el('div', 'row-desc',
      (chan ? chan.name : 'voice')
      + (vsHere.muted ? ' \\u00b7 muted' : '')
      + (vsHere.deafened ? ' \\u00b7 deafened' : '')));
    row.appendChild(grow);
    row.appendChild(btn(vsHere.muted ? 'Unmute' : 'Mute', 'ghost',
      function () {
        act('vcState', { guildId: srv.id, botIds: [bot.id],
          muted: !vsHere.muted }, { successMsg: 'Mute updated' });
      }));
    row.appendChild(btn(vsHere.deafened ? 'Undeafen' : 'Deafen',
      'ghost', function () {
        act('vcState', { guildId: srv.id, botIds: [bot.id],
          deafened: !vsHere.deafened },
        { successMsg: 'Deafen updated' });
      }));
    row.appendChild(btn('Leave', 'ghost', function () {
      act('vcLeave', { guildId: srv.id, botIds: [bot.id] },
        { successMsg: botName(bot) + ' left voice' });
    }));
    box.appendChild(row);
  });

  var bulk = el('div', 'btn-row');
  bulk.style.marginTop = '12px';
  bulk.appendChild(btn('Leave (picked)', 'ghost', function () {
    var params = vcTargetParams();
    params.guildId = srv.id;
    act('vcLeave', params, { successMsg: 'Picked bots left voice' });
  }));
  bulk.appendChild(btn('Mute picked', 'ghost', function () {
    var params = vcTargetParams();
    params.guildId = srv.id;
    params.muted = true;
    act('vcState', params, { successMsg: 'Picked bots muted' });
  }));
  bulk.appendChild(btn('Unmute picked', 'ghost', function () {
    var params = vcTargetParams();
    params.guildId = srv.id;
    params.muted = false;
    act('vcState', params, { successMsg: 'Picked bots unmuted' });
  }));
  box.appendChild(bulk);

  box.appendChild(el('div', 'more-head', 'Speak test'));
  var speakRow = el('div', 'select-row');
  var speakBot = selectEl(inGuild.filter(function (b) {
    return b.online;
  }).map(function (b) {
    return { value: b.id, label: botName(b) };
  }), null, function () {}, 'Bot to speak');
  var speakChan = selectEl(voiceChannels.filter(function (c) {
    return !c.blacklisted;
  }).map(function (c) {
    return { value: c.id, label: c.name };
  }), null, function () {}, 'Voice channel');
  var speakText = el('input');
  speakText.type = 'text';
  speakText.placeholder = 'Say this (blank = voice check)';
  speakText.value = VC_SPEAK_TEXT;
  speakText.oninput = function () { VC_SPEAK_TEXT = speakText.value; };
  speakRow.appendChild(speakBot);
  speakRow.appendChild(speakChan);
  speakRow.appendChild(speakText);
  speakRow.appendChild(btn('Speak', '', function () {
    if (!speakBot.value || !speakChan.value) {
      toast('Pick a bot and a voice channel first', true);
      return;
    }
    var params = { guildId: srv.id, channelId: speakChan.value,
      botId: speakBot.value };
    if (VC_SPEAK_TEXT.trim()) params.text = VC_SPEAK_TEXT.trim();
    act('vcSpeak', params, { showData: 'Speak test result' });
  }, 'voice'));
  box.appendChild(speakRow);
  return box;
}
function pageVoice(main) {
  var engineCard = card('voice-engine');
  engineCard.appendChild(cardHead('Speaking engine',
    'Own = local Piper neural voices on this server (904 speakers, '
    + 'no Google). Auto = local first, Google only if local fails.'));
  var engineRow = el('div', 'select-row');
  var engineGrow = el('div', 'grow');
  engineGrow.style.flex = '1';
  engineGrow.appendChild(el('div', 'row-label', 'Engine'));
  engineGrow.appendChild(el('div', 'row-desc',
    (S.global && S.global.voiceEngineStatus) || 'Local speaking engine'));
  engineRow.appendChild(engineGrow);
  engineRow.appendChild(segmented([
    { value: 'own', label: 'Own' },
    { value: 'auto', label: 'Auto' },
    { value: 'google', label: 'Google' }
  ], (S.global && S.global.voiceEngine) || 'auto', function (v) {
    save({ global: { voiceEngine: v } });
  }));
  engineCard.appendChild(engineRow);
  var qualityRow = el('div', 'select-row');
  var qualityGrow = el('div', 'grow');
  qualityGrow.style.flex = '1';
  qualityGrow.appendChild(el('div', 'row-label', 'Voice quality'));
  qualityGrow.appendChild(el('div', 'row-desc',
    'Pristine = high model, curated speakers, studio mastering. '
    + 'Balanced = medium + light mastering. Fast = lowest latency.'));
  qualityRow.appendChild(qualityGrow);
  qualityRow.appendChild(segmented([
    { value: 'pristine', label: 'Pristine' },
    { value: 'balanced', label: 'Balanced' },
    { value: 'fast', label: 'Fast' }
  ], (S.global && S.global.voiceQuality) || 'pristine', function (v) {
    save({ global: { voiceQuality: v } });
  }));
  engineCard.appendChild(qualityRow);
  main.appendChild(engineCard);
  var servers = serversList().filter(function (srv) {
    return SERVER === 'all' || srv.id === SERVER;
  });
  if (!servers.length) {
    main.appendChild(emptyState('voice', 'No servers yet',
      'Voice controls appear once the bots join a server.'));
  }
  servers.forEach(function (srv) {
    main.appendChild(voiceControlCard(srv));
    main.appendChild(voiceServerCard(srv));
  });

  var ears = card();
  ears.appendChild(cardHead('Ears',
    'Bots that listen in voice and can answer out loud. '
    + 'Speech-to-text needs the free AI mode; without it they only speak.'));
  if (!bots().length) {
    ears.appendChild(el('p', 'note', 'No bots in the pool yet.'));
  }
  bots().forEach(function (bot) {
    var row = el('div', 'toggle-row');
    row.appendChild(botAvatar(bot, 38));
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'row-label', botName(bot)));
    grow.appendChild(el('div', 'row-desc',
      botStatus(bot).label + (bot.inVoice ? ' \\u00b7 in voice now' : '')));
    row.appendChild(grow);
    row.appendChild(switchBtn(bot.listener, function (v) {
      patchBot(bot.id, { listener: v });
    }, 'Ears for ' + botName(bot)));
    ears.appendChild(row);
  });
  main.appendChild(ears);
}
function voiceServerCard(srv) {
  var cfg = guildCfg(srv.id);
  var vcAuto = cfg.vcAuto || { enabled: true, minHumans: 1, maxBots: 3 };
  var jtc = cfg.jtc || null;
  var box = card('voice-jtc');
  var head = cardHead(srv.name, 'Voice behavior in this server');
  head.insertBefore(avatarEl(srv.name, srv.iconUrl, 38, true), head.firstChild);
  box.appendChild(head);

  box.appendChild(toggleRow('Auto-join voice',
    'Bots pull up on their own when people are in voice, scaled to the room',
    vcAuto.enabled !== false, function (v) {
      patchGuild(srv.id, { vcAuto: { enabled: v } });
    }));
  box.appendChild(stepperRow('Minimum people',
    'How many humans before bots join in',
    vcAuto.minHumans == null ? 1 : vcAuto.minHumans, 1, 20, function (v) {
      patchGuild(srv.id, { vcAuto: { minHumans: v } });
    }));
  box.appendChild(stepperRow('Most bots at once',
    'Cap so a small VC never gets flooded',
    vcAuto.maxBots == null ? 3 : vcAuto.maxBots, 1, 8, function (v) {
      patchGuild(srv.id, { vcAuto: { maxBots: v } });
    }));

  box.appendChild(el('div', 'more-head', 'Join-to-create'));
  var jtcRow = el('div', 'select-row');
  var jtcGrow = el('div', 'grow');
  jtcGrow.style.flex = '1';
  jtcGrow.appendChild(el('div', 'row-label', 'Lobby channel'));
  jtcGrow.appendChild(el('div', 'row-desc',
    'Joining it spins up a temp VC and a squad of bots joins you'));
  jtcRow.appendChild(jtcGrow);
  var jtcSel = channelSelect('voice', jtc ? jtc.channelId : null,
    'Join-to-create lobby', srv.id);
  var offOpt = el('option', '', 'Off');
  offOpt.value = '';
  if (!jtc || !jtc.channelId) offOpt.selected = true;
  jtcSel.insertBefore(offOpt, jtcSel.firstChild);
  jtcSel.onchange = function () {
    if (!jtcSel.value) {
      patchGuild(srv.id, { jtc: { channelId: null } });
    } else {
      patchGuild(srv.id, {
        jtc: {
          channelId: jtcSel.value,
          min: jtc && jtc.min ? jtc.min : 3,
          max: jtc && jtc.max ? jtc.max : 5
        }
      });
    }
  };
  jtcRow.appendChild(jtcSel);
  box.appendChild(jtcRow);
  if (jtc && jtc.channelId) {
    box.appendChild(stepperRow('Fewest bots',
      'Squad size floor for the temp channel',
      jtc.min == null ? 3 : jtc.min, 1, 10, function (v) {
        patchGuild(srv.id, { jtc: { min: v } });
      }));
    box.appendChild(stepperRow('Most bots',
      'Squad size ceiling for the temp channel',
      jtc.max == null ? 5 : jtc.max, 1, 15, function (v) {
        patchGuild(srv.id, { jtc: { max: v } });
      }));
    var groupRow = el('div', 'select-row');
    var groupGrow = el('div', 'grow');
    groupGrow.style.flex = '1';
    groupGrow.appendChild(el('div', 'row-label', 'Squad'));
    groupGrow.appendChild(el('div', 'row-desc',
      'Which group answers the lobby. The leader joins first.'));
    groupRow.appendChild(groupGrow);
    var groupOptions = [{ value: '', label: 'Any awake bots' }]
      .concat((S.groups || []).map(function (g) {
        return { value: g.name, label: g.name };
      }));
    groupRow.appendChild(selectEl(groupOptions, jtc.groupName || '',
      function (v) {
        patchGuild(srv.id, { jtc: { groupName: v || null } });
      }, 'Join-to-create squad'));
    box.appendChild(groupRow);
  }

  var voiceChannels = channelList().filter(function (ch) {
    return ch.guildId === srv.id && isVoiceType(ch.type);
  });
  if (voiceChannels.length) {
    box.appendChild(el('div', 'more-head', 'Voice channels'));
    voiceChannels.forEach(function (ch) {
      var row = el('div', 'toggle-row');
      var hash = el('span', 'channel-hash');
      hash.appendChild(icon('volume'));
      row.appendChild(hash);
      var grow = el('div', 'grow');
      grow.appendChild(el('div', 'row-label', ch.name));
      grow.appendChild(el('div', 'row-desc', ch.blacklisted
        ? 'Blacklisted: bots never join here'
        : 'Bots may join here'));
      row.appendChild(grow);
      row.appendChild(switchBtn(!ch.blacklisted, function (v) {
        var list = accessOf(srv.id).blacklist || [];
        var next = v ? list.filter(function (id) { return id !== ch.id; })
          : list.concat([ch.id]);
        patchGuild(srv.id, { channelAccess: { blacklist: next } });
      }, 'Allow bots in ' + ch.name));
      box.appendChild(row);
    });
  }
  return box;
}

// --- personalities ------------------------------------------------------
function traitBar(label, value) {
  var wrap = el('div', 'trait');
  var top = el('div', 'trait-top');
  top.appendChild(el('span', '', label));
  top.appendChild(el('span', '', Math.round(value * 100) + '%'));
  wrap.appendChild(top);
  var bar = el('div', 'trait-bar');
  var fill = el('div', 'trait-fill');
  fill.style.width = Math.round(value * 100) + '%';
  bar.appendChild(fill);
  wrap.appendChild(bar);
  return wrap;
}
function pagePersonalities(main) {
  var intro = card();
  intro.appendChild(cardHead('Personalities',
    'Every bot has its own archetype and dialect. Changes apply to new replies right away.'));
  main.appendChild(intro);
  if (!bots().length) {
    main.appendChild(emptyState('personalities', 'No bots yet',
      'Add a bot first, then shape how it talks here.'));
    return;
  }
  var archetypes = (S.options && S.options.archetypes) || [];
  var dialects = (S.options && S.options.dialects) || [];
  var grid = el('div', 'grid bots');
  bots().forEach(function (bot) {
    var p = bot.personality || {};
    var box = el('div', 'bot-card');
    var top = el('div', 'bot-top');
    top.appendChild(botAvatar(bot, 48));
    var names = el('div');
    names.style.minWidth = '0';
    names.appendChild(el('div', 'bot-name', botName(bot)));
    names.appendChild(el('div', 'bot-sub',
      p.archetypeLabel || 'seeded personality'));
    top.appendChild(names);
    box.appendChild(top);

    var archOptions = archetypes.map(function (a) {
      return { value: a.id, label: a.label };
    });
    if (!p.archetype) {
      archOptions = [{ value: '', label: 'Choose archetype' }]
        .concat(archOptions);
    }
    var archField = field('Archetype', selectEl(archOptions,
      p.archetype || '', function (v) {
        if (v) patchBot(bot.id, { personality: { archetype: v } });
      }, 'Archetype for ' + botName(bot)));
    archField.querySelector('select').style.width = '100%';
    box.appendChild(archField);
    var known = archetypes.filter(function (a) {
      return a.id === p.archetype;
    })[0];
    if (known && known.blurb) {
      box.appendChild(el('p', 'bot-meta', known.blurb));
    }

    var dialectOptions = dialects.map(function (d) {
      return typeof d === 'string'
        ? { value: d, label: d } : { value: d.id, label: d.label };
    });
    if (!p.dialect) {
      dialectOptions = [{ value: '', label: 'Choose dialect' }]
        .concat(dialectOptions);
    }
    var dialectField = field('Dialect', selectEl(dialectOptions,
      p.dialect || '', function (v) {
        if (v) patchBot(bot.id, { personality: { dialect: v } });
      }, 'Dialect for ' + botName(bot)));
    dialectField.querySelector('select').style.width = '100%';
    box.appendChild(dialectField);

    var chips = el('div', 'chips');
    [['humor', p.humor], ['typing', p.typing],
     ['warmth', p.warmth], ['chaos', p.chaos]].forEach(function (pair) {
      if (pair[1]) chips.appendChild(el('span', 'chip',
        pair[0] + ': ' + pair[1]));
    });
    if (chips.childNodes.length) box.appendChild(chips);
    if (p.mean != null) box.appendChild(traitBar('Mean', p.mean));
    if (p.energy != null) box.appendChild(traitBar('Energy', p.energy));
    grid.appendChild(box);
  });
  main.appendChild(grid);
}

// --- groups -------------------------------------------------------------
function presetsCard(anchor) {
  var box = card(anchor);
  box.appendChild(cardHead('Presets',
    'One-tap bundles. Applying one rewrites the matching settings.'));
  var presets = S.presets || [];
  if (!presets.length) {
    box.appendChild(el('p', 'note', 'No presets reported yet.'));
    return box;
  }
  presets.forEach(function (preset) {
    var name = typeof preset === 'string' ? preset : preset.name;
    var row = el('div', 'toggle-row');
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'row-label', name));
    grow.appendChild(el('div', 'row-desc',
      preset.builtin ? 'Built in' : 'Your preset'));
    row.appendChild(grow);
    row.appendChild(btn('Apply', 'small', function () {
      act('applyPreset', { name: name }, {
        confirmMsg: 'Apply the "' + name
          + '" preset? It overwrites the settings it covers.',
        successMsg: 'Preset "' + name + '" applied'
      });
    }));
    box.appendChild(row);
  });
  return box;
}
function pageGroups(main) {
  var create = card('groups-create');
  create.appendChild(cardHead('Create a group',
    'A squad of bots that acts together. The first member leads.'));
  var nameInput = textInput('Group name, e.g. night-shift');
  create.appendChild(field('Name', nameInput));
  create.appendChild(el('div', 'field-label', 'Members'));
  var memberChips = el('div', 'chips');
  bots().forEach(function (bot) {
    var chip = el('button',
      'chip' + (CREATE_MEMBERS[bot.id] ? ' on' : ''), botName(bot));
    chip.onclick = function () {
      CREATE_MEMBERS[bot.id] = !CREATE_MEMBERS[bot.id];
      render();
    };
    memberChips.appendChild(chip);
  });
  if (!bots().length) {
    memberChips.appendChild(el('span', 'note', 'No bots to add yet.'));
  }
  create.appendChild(memberChips);
  var createRow = el('div', 'btn-row');
  createRow.style.marginTop = '14px';
  createRow.appendChild(btn('Create group', 'primary', function () {
    var name = nameInput.value.trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!name) { toast('Give the group a name first', true); return; }
    var memberIds = Object.keys(CREATE_MEMBERS)
      .filter(function (id) { return CREATE_MEMBERS[id]; });
    act('groupCreate', { name: name, memberIds: memberIds }, {
      successMsg: 'Group "' + name + '" created',
      onDone: function () { CREATE_MEMBERS = {}; }
    });
  }, 'plus'));
  create.appendChild(createRow);
  main.appendChild(create);

  var groups = (S.groups || []).filter(function (group) {
    return SERVER === 'all' || !group.guildId
      || group.guildId === SERVER;
  });
  if (!groups.length) {
    main.appendChild(emptyState('groups', 'No groups yet',
      'Groups let a squad share a vibe, channels and voice duty.'));
  }
  groups.forEach(function (group) {
    main.appendChild(groupCard(group));
  });
  main.appendChild(presetsCard('groups-presets'));
}
function groupCard(group) {
  var box = card();
  var head = cardHead(group.name,
    group.memberIds.length + ' bot'
    + (group.memberIds.length === 1 ? '' : 's'));
  head.appendChild(btn('Delete', 'danger small', function () {
    act('groupDelete', { name: group.name }, {
      confirmMsg: 'Delete the "' + group.name + '" group? Bots stay in the pool.',
      successMsg: 'Group deleted'
    });
  }, 'trash'));
  box.appendChild(head);

  var members = group.memberIds.map(botById).filter(Boolean);
  if (members.length) {
    var stackRow = el('div', 'btn-row');
    var stack = el('div', 'stack');
    members.slice(0, 8).forEach(function (bot) {
      stack.appendChild(avatarEl(botName(bot), bot.avatarUrl, 34));
    });
    stackRow.appendChild(stack);
    stackRow.appendChild(el('span', 'member-line',
      members.map(botName).join(', ')));
    box.appendChild(stackRow);
  } else {
    box.appendChild(el('p', 'note', 'No members yet. Add some below.'));
  }

  var chips = el('div', 'chips');
  chips.style.marginTop = '12px';
  var gs = group.settings || {};
  if (gs.vibe) chips.appendChild(el('span', 'chip', 'vibe: ' + gs.vibe));
  if (gs.niche) chips.appendChild(el('span', 'chip', 'niche: ' + gs.niche));
  if (gs.sleepExempt) chips.appendChild(el('span', 'chip', 'sleep exempt'));
  var automation = group.automation || {};
  Object.keys(automation).forEach(function (key) {
    if (automation[key]) chips.appendChild(el('span', 'chip', key + ' on'));
  });
  if (chips.childNodes.length) box.appendChild(chips);

  if (members.length) {
    var leaderRow = el('div', 'select-row');
    var leaderGrow = el('div', 'grow');
    leaderGrow.style.flex = '1';
    leaderGrow.appendChild(el('div', 'row-label', 'Leader'));
    leaderGrow.appendChild(el('div', 'row-desc',
      'Acts first for the squad, including join-to-create'));
    leaderRow.appendChild(leaderGrow);
    leaderRow.appendChild(selectEl(members.map(function (bot) {
      return { value: bot.id, label: botName(bot) };
    }), group.leaderId || members[0].id, function (v) {
      act('groupLeader', { name: group.name, botId: v },
        { successMsg: 'Leader updated' });
    }, 'Leader of ' + group.name));
    box.appendChild(leaderRow);
  }

  members.forEach(function (bot) {
    var row = el('div', 'toggle-row');
    row.appendChild(botAvatar(bot, 34));
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'row-label', botName(bot)
      + (bot.id === group.leaderId ? ' (leader)' : '')));
    grow.appendChild(el('div', 'row-desc', botStatus(bot).label));
    row.appendChild(grow);
    row.appendChild(btn('Remove', 'small ghost', function () {
      act('groupMember', { name: group.name, botId: bot.id, add: false },
        { successMsg: botName(bot) + ' removed from ' + group.name });
    }));
    box.appendChild(row);
  });

  var nonMembers = bots().filter(function (bot) {
    return group.memberIds.indexOf(bot.id) < 0;
  });
  if (nonMembers.length) {
    var addRow = el('div', 'schedule-row');
    addRow.style.marginTop = '12px';
    var addSel = selectEl(nonMembers.map(function (bot) {
      return { value: bot.id, label: botName(bot) };
    }), nonMembers[0].id, function () {}, 'Add bot to ' + group.name);
    addSel.style.flex = '1';
    addRow.appendChild(addSel);
    addRow.appendChild(btn('Add to group', 'small', function () {
      act('groupMember', { name: group.name, botId: addSel.value, add: true },
        { successMsg: 'Added to ' + group.name });
    }, 'plus'));
    box.appendChild(addRow);
  }
  return box;
}

// --- religion -----------------------------------------------------------
function religionOn() {
  if (S.features && S.features.religionHelp != null) {
    return S.features.religionHelp;
  }
  return !S.systems || S.systems.religionHelp !== false;
}
// --- servers (whitelist) + invite -------------------------------------
function copyText(text, label) {
  function done() { toast((label || 'Link') + ' copied'); }
  function fallback() {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); }
    catch (e) { toast('Copy failed — long-press the link', true); }
    ta.remove();
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, fallback);
  } else fallback();
}
function statusBadge(status) {
  if (status === 'approved') return badge('approved', 'green');
  if (status === 'pending') return badge('pending', 'amber');
  if (status === 'denied') return badge('denied', 'red');
  return badge('unknown', '');
}
function pageServers(main) {
  var wl = S.whitelist || {};
  var cfg = wl.config || {};
  var summary = wl.summary || {};
  var servers = wl.servers || [];
  var head = card('servers-head');
  head.appendChild(cardHead('Server access',
    'Unapproved servers lose the bots instantly (owner gets the '
    + 'access DM first) and stay pending here until you approve '
    + 'them. Pre-approve a server ID below so a join sticks. '
    + 'Your own servers always pass.'));
  var counts = el('div', 'btn-row');
  counts.appendChild(badge((summary.pending || 0) + ' pending',
    summary.pending ? 'amber' : ''));
  counts.appendChild(badge((summary.approved || 0) + ' approved', 'green'));
  counts.appendChild(badge((summary.denied || 0) + ' denied',
    summary.denied ? 'red' : ''));
  head.appendChild(counts);
  main.appendChild(head);

  var pending = servers.filter(function (s) { return s.status === 'pending'; });
  var rest = servers.filter(function (s) { return s.status !== 'pending'; });
  function serverCard(srv) {
    var box = card();
    if (srv.status === 'pending') {
      box.style.borderColor = 'rgba(232,163,61,.55)';
      box.style.background = 'rgba(232,163,61,.05)';
    }
    var row = el('div', 'select-row');
    row.appendChild(avatarEl(srv.name || 'Server', srv.iconUrl, 42, true));
    var grow = el('div', 'grow');
    grow.style.flex = '1';
    grow.style.marginLeft = '10px';
    var title = el('div', 'row-label', srv.name || 'Server');
    title.appendChild(document.createTextNode(' '));
    title.appendChild(statusBadge(srv.status));
    grow.appendChild(title);
    var bits = [];
    if (srv.memberCount != null) bits.push(fmtNum(srv.memberCount) + ' members');
    if (srv.ownerName) bits.push('owner ' + srv.ownerName);
    else if (srv.ownerId) bits.push('owner ' + srv.ownerId);
    bits.push(srv.present
      ? ((srv.motherPresent ? 'mother' : 'no mother')
        + (srv.botsPresent && srv.botsPresent.length
          ? ' + ' + srv.botsPresent.join(', ') : ' + no army bots'))
      : 'bots not in this server');
    if (srv.at) bits.push('since ' + fmtDateTime(new Date(srv.at).toISOString()));
    if (srv.by) bits.push('by ' + srv.by);
    if (srv.joins > 1) bits.push(srv.joins + ' join attempts');
    if (srv.leftAt) bits.push('bots left');
    grow.appendChild(el('div', 'row-desc', bits.join(' \\u00b7 ')));
    grow.appendChild(el('div', 'row-desc', srv.guildId));
    row.appendChild(grow);
    box.appendChild(row);
    var actions = el('div', 'btn-row');
    actions.style.marginTop = '10px';
    if (srv.status !== 'approved') {
      actions.appendChild(btn('Approve', 'primary small', function () {
        act('whitelistApprove', { guildId: srv.guildId },
          { successMsg: 'Approved ' + (srv.name || srv.guildId) });
      }, 'shield'));
    }
    if (srv.status !== 'denied') {
      actions.appendChild(btn('Deny', 'danger small', function () {
        act('whitelistDeny', { guildId: srv.guildId },
          { successMsg: 'Denied ' + (srv.name || srv.guildId) });
      }, 'x'));
    }
    if (srv.status !== 'unknown') {
      actions.appendChild(btn('Remove', 'ghost small', function () {
        act('whitelistRemove', { guildId: srv.guildId }, {
          successMsg: 'Removed ' + (srv.name || srv.guildId),
          confirmMsg: 'Remove the access record for '
            + (srv.name || srv.guildId)
            + '? The bots stay silent there until approved again.'
        });
      }, 'trash'));
    }
    box.appendChild(actions);
    return box;
  }
  if (pending.length) {
    main.appendChild(groupHead('Waiting on you', pending.length));
    pending.forEach(function (srv) { main.appendChild(serverCard(srv)); });
  }
  if (rest.length) {
    main.appendChild(groupHead('All servers', rest.length));
    rest.forEach(function (srv) { main.appendChild(serverCard(srv)); });
  }
  if (!servers.length) {
    main.appendChild(emptyState('servers', 'No servers yet',
      'When a bot joins a server it shows up here for approval.'));
  }

  var pre = card('servers-preapprove');
  pre.appendChild(cardHead('Pre-approve by server ID',
    'Approve a server before the bots join — the join sticks '
    + 'instead of instant-leaving.'));
  var preRow = el('div', 'btn-row');
  var preInput = textInput('Server ID (17-19 digits)');
  preInput.inputMode = 'numeric';
  preRow.appendChild(preInput);
  preRow.appendChild(btn('Pre-approve', 'primary small', function () {
    var gid = String(preInput.value || '').trim();
    if (!/^\\d{5,25}$/.test(gid)) {
      toast('Enter a valid server ID', true);
      return;
    }
    act('whitelistApprove', { guildId: gid },
      { successMsg: 'Pre-approved ' + gid });
  }, 'shield'));
  pre.appendChild(preRow);
  main.appendChild(pre);

  var leave = card('servers-autoleave');
  leave.appendChild(cardHead('Instant leave',
    'On by default. Bots DM the server owner the access '
    + 'instructions, then leave unapproved servers immediately. '
    + 'Turn off to let them sit silent, with optional '
    + 'grace-period auto-leave below.'));
  leave.appendChild(toggleRow('Leave unapproved servers instantly',
    'DM the owner first, then every bot leaves',
    cfg.instantLeave !== false, function (v) {
      save({ whitelistConfig: { instantLeave: v } });
    }));
  leave.appendChild(toggleRow('Auto-leave unapproved servers',
    'Only when instant leave is off: leave after the grace period',
    cfg.autoLeave === true, function (v) {
      save({ whitelistConfig: { autoLeave: v } });
    }));
  leave.appendChild(stepperRow('Grace period', 'Hours before leaving',
    cfg.graceHours || 24, 1, 720, function (v) {
      save({ whitelistConfig: { graceHours: v } });
    }));
  main.appendChild(leave);

  var audit = wl.audit || [];
  if (audit.length) {
    var log = card('servers-audit');
    log.appendChild(cardHead('Access log', 'Latest decisions first'));
    var list = el('ul', 'plain');
    audit.slice(0, 20).forEach(function (e) {
      list.appendChild(el('li', '',
        e.action + ' — ' + (e.name || e.guildId)
        + (e.by ? ' · by ' + e.by : '')
        + (e.at ? ' · ' + fmtAgo(new Date(e.at).toISOString()) : '')));
    });
    log.appendChild(list);
    main.appendChild(log);
  }
}
function inviteRow(name, sub, avatarUrl, inviteUrl, online) {
  var row = el('div', 'select-row');
  row.appendChild(avatarEl(name, avatarUrl, 40, false));
  var grow = el('div', 'grow');
  grow.style.flex = '1';
  grow.style.marginLeft = '10px';
  var title = el('div', 'row-label', name);
  if (online != null) {
    title.appendChild(document.createTextNode(' '));
    title.appendChild(badge(online ? 'online' : 'offline',
      online ? 'green' : ''));
  }
  grow.appendChild(title);
  if (sub) grow.appendChild(el('div', 'row-desc', sub));
  row.appendChild(grow);
  if (inviteUrl) {
    var link = el('a', 'btn primary small', 'Add');
    link.href = inviteUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    row.appendChild(link);
    row.appendChild(btn('Copy', 'small', function () {
      copyText(inviteUrl, name + ' invite');
    }));
  } else {
    row.appendChild(badge('no client id yet', 'amber'));
  }
  return row;
}
function permList(perms) {
  var list = el('ul', 'plain');
  (perms || []).forEach(function (p) {
    list.appendChild(el('li', '', p.name + (p.why ? ' — ' + p.why : '')));
  });
  return list;
}
// --- migration (invite-DM campaign, no kicks) -------------------------
var MIG = { guildId: '', invite: '', message: '', dryRun: true,
  preview: null, logFilter: 'all', poll: null, touched: false };
function migStopPoll() {
  if (MIG.poll) { clearInterval(MIG.poll); MIG.poll = null; }
}
function migConfigOf(guildId) {
  var rows = (S.migration && S.migration.configs) || [];
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].guildId === guildId) return rows[i];
  }
  return null;
}
function migEta(sec) {
  if (!sec) return '';
  return sec >= 60 ? '~' + Math.ceil(sec / 60) + 'm left'
    : '~' + sec + 's left';
}
function migRendered() {
  var srv = serverById(MIG.guildId);
  var text = String(MIG.message || '');
  var invite = String(MIG.invite || '').trim();
  var out = text.split('{invite}').join(invite || 'discord.gg/...')
    .split('{server}').join(srv ? srv.name : 'this server')
    .split('{user}').join('@member')
    .split('{newServer}').join('the new server');
  if (text.indexOf('{invite}') < 0 && invite) out += '\\n' + invite;
  return out;
}
function migJobCard(job) {
  var c = job.counts || {};
  var box = card();
  var row = el('div', 'select-row');
  var grow = el('div', 'grow');
  grow.style.flex = '1';
  var title = el('div', 'row-label',
    (job.oldGuildName || job.oldGuildId) + ' ');
  title.appendChild(badge(job.status + (job.dryRun ? ' · dry run' : ''),
    job.status === 'running' ? 'amber'
      : job.status === 'done' ? 'green'
      : job.status === 'stopped' || job.status === 'failed'
        ? 'red' : ''));
  grow.appendChild(title);
  grow.appendChild(el('div', 'row-desc',
    job.id + ' · ' + (job.inviteUrl || '')
    + (job.targetApprovedAt
      ? ' · new server approved'
      : job.targetPending ? ' · new server approval pending' : '')));
  row.appendChild(grow);
  box.appendChild(row);
  var barOuter = el('div');
  barOuter.style.cssText = 'height:10px;border-radius:6px;'
    + 'background:var(--panel3);margin:12px 0 8px;overflow:hidden';
  var barInner = el('div');
  barInner.style.cssText = 'height:100%;border-radius:6px;'
    + 'background:var(--red);width:' + (c.percent || 0) + '%';
  barOuter.appendChild(barInner);
  box.appendChild(barOuter);
  box.appendChild(el('div', 'row-desc',
    (c.percent || 0) + '% · sent ' + (c.sent || 0)
    + ' · skipped ' + (c.skipped || 0)
    + ' · failed ' + (c.failed || 0)
    + ' · pending ' + (c.pending || 0)
    + (c.wouldDm ? ' · would DM ' + c.wouldDm : '')
    + ' · workers ' + (job.workerCount || 0)
    + (job.etaSec ? ' · ETA ' + migEta(job.etaSec) : '')));
  var actions = el('div', 'btn-row');
  actions.style.marginTop = '10px';
  if (job.status === 'running') {
    actions.appendChild(btn('Pause', 'small', function () {
      act('migrationPause', { jobId: job.id },
        { successMsg: 'Paused' });
    }, 'pause'));
  }
  if (job.status === 'paused') {
    actions.appendChild(btn('Resume', 'primary small', function () {
      act('migrationResume', { jobId: job.id },
        { successMsg: 'Resumed' });
    }, 'send'));
  }
  if (job.status === 'running' || job.status === 'paused') {
    actions.appendChild(btn('Stop DM', 'danger small', function () {
      act('migrationStop', { jobId: job.id }, {
        successMsg: 'Stopped — no further DMs',
        confirmMsg: 'Stop this campaign now? Members already '
          + 'DMed keep the invite; nobody else gets one.'
      });
    }, 'x'));
  }
  if (actions.children.length) box.appendChild(actions);
  if (job.targetPending) {
    var approveRow = el('div', 'btn-row');
    approveRow.style.marginTop = '10px';
    var gidInput = textInput('New server ID to approve manually');
    gidInput.inputMode = 'numeric';
    approveRow.appendChild(gidInput);
    approveRow.appendChild(btn('Approve new server',
      'primary small', function () {
        var gid = String(gidInput.value || '').trim();
        if (!/^\\d{5,25}$/.test(gid)) {
          toast('Enter a valid server ID', true);
          return;
        }
        act('migrationApproveTarget',
          { jobId: job.id, guildId: gid },
          { successMsg: 'New server approved' });
      }, 'shield'));
    box.appendChild(approveRow);
  }
  var dmLog = job.dmLog || [];
  if (dmLog.length) {
    var filterRow = el('div', 'btn-row');
    filterRow.style.marginTop = '12px';
    filterRow.appendChild(segmented([
      { value: 'all', label: 'All log' },
      { value: 'sent', label: 'Sent' },
      { value: 'skipped', label: 'Skipped' },
      { value: 'failed', label: 'Failed' }
    ], MIG.logFilter, function (v) {
      MIG.logFilter = v; render();
    }));
    box.appendChild(filterRow);
    var rows = dmLog.filter(function (e) {
      return MIG.logFilter === 'all'
        || e.dmStatus === MIG.logFilter;
    }).slice(0, 50);
    var list = el('ul', 'plain');
    rows.forEach(function (e) {
      list.appendChild(el('li', '',
        e.dmStatus + ' — ' + e.name
        + (e.workerLabel ? ' via ' + e.workerLabel : '')
        + (e.skipReason ? ' (' + e.skipReason + ')' : '')
        + (e.dmError ? ' — ' + e.dmError : '')));
    });
    if (!rows.length) {
      list.appendChild(el('li', '', 'nothing in this filter yet'));
    }
    box.appendChild(list);
  }
  var events = job.log || [];
  if (events.length) {
    box.appendChild(groupHead('Campaign log', null));
    var evList = el('ul', 'plain');
    events.slice(-12).forEach(function (l) {
      evList.appendChild(el('li', '', l.kind + ': ' + l.detail));
    });
    box.appendChild(evList);
  }
  return box;
}
function renderMigJobs(container) {
  container.textContent = '';
  var jobs = (S.migration && S.migration.jobs) || [];
  container.appendChild(groupHead('Campaigns', jobs.length));
  if (!jobs.length) {
    container.appendChild(emptyState('migration',
      'No campaigns yet',
      'Set the invite and message above, preview, dry-run, '
      + 'then start DM.'));
    return;
  }
  jobs.forEach(function (job) {
    container.appendChild(migJobCard(job));
  });
}
function migPoll() {
  if (MIG.poll) return;
  MIG.poll = setInterval(function () {
    if (PAGE !== 'migration') { migStopPoll(); return; }
    api('/api/action', {
      method: 'POST',
      body: JSON.stringify({ action: 'migrationStatus', params: {} })
    }).then(function (r) {
      if (r.status === 200 && r.body.data) {
        S.migration = r.body.data;
        var box = document.getElementById('migration-jobs');
        if (box) renderMigJobs(box);
        var active = (S.migration.jobs || []).some(function (j) {
          return j.status === 'running' || j.status === 'paused';
        });
        if (!active) { migStopPoll(); refreshSettings(); }
      }
    });
  }, 3000);
}
function pageMigration(main) {
  var mig = S.migration || {};
  var servers = serversList().filter(function (srv) {
    return srv.motherPresent !== false
      || (srv.botsPresent && srv.botsPresent.length);
  });
  if (!servers.some(function (s) { return s.id === MIG.guildId; })) {
    MIG.guildId = servers.length ? servers[0].id : '';
    MIG.touched = false;
    MIG.preview = null;
  }
  var cfg = migConfigOf(MIG.guildId);
  if (!MIG.touched) {
    MIG.invite = (cfg && cfg.inviteUrl) || '';
    MIG.message = (cfg && cfg.message) || mig.defaultMessage || '';
  }
  var head = card('migration-head');
  head.appendChild(cardHead('Server migration',
    'Invite-DM campaign: army bots DM every human in the old '
    + 'server the new server invite, chunked across workers at '
    + '1 DM per 1.2s per bot. Nobody is kicked or removed. '
    + 'Dry-run first — it sends nothing.'));
  main.appendChild(head);
  if (!servers.length) {
    main.appendChild(emptyState('servers', 'No servers yet',
      'The bots need to be in the old server first.'));
    return;
  }
  var form = card('migration-form');
  form.appendChild(cardHead('Campaign setup',
    'Saved per old server (setinvite / setmessage).'));
  var grid = el('div', 'form-grid');
  grid.appendChild(field('Old server', selectEl(
    servers.map(function (srv) {
      return { value: srv.id, label: srv.name
        + (srv.memberCount != null
          ? ' (' + fmtNum(srv.memberCount) + ' members)' : '') };
    }), MIG.guildId, function (v) {
      MIG.guildId = v; MIG.touched = false; MIG.preview = null;
      render();
    }, 'Old server'), true));
  var inviteInput = textInput('discord.gg/... new server invite',
    MIG.invite);
  inviteInput.oninput = function () {
    MIG.invite = inviteInput.value; MIG.touched = true;
  };
  grid.appendChild(field('New server invite', inviteInput, true));
  var msgInput = document.createElement('textarea');
  msgInput.value = MIG.message;
  msgInput.rows = 4;
  msgInput.setAttribute('aria-label', 'DM message');
  msgInput.oninput = function () {
    MIG.message = msgInput.value; MIG.touched = true;
    var prev = document.getElementById('migration-rendered');
    if (prev) prev.textContent = migRendered();
  };
  grid.appendChild(field(
    'DM message — {invite} {server} {user}, invite auto-appended',
    msgInput, true));
  form.appendChild(grid);
  var rendered = el('div', 'prewrap', migRendered());
  rendered.id = 'migration-rendered';
  rendered.style.marginTop = '10px';
  form.appendChild(el('div', 'field-label', 'DM preview'));
  form.appendChild(rendered);
  var setRow = el('div', 'btn-row');
  setRow.style.marginTop = '12px';
  setRow.appendChild(btn('Set invite', 'small', function () {
    act('migrationSetInvite',
      { guildId: MIG.guildId, invite: MIG.invite.trim() },
      { successMsg: 'Invite set' });
  }, 'invite'));
  setRow.appendChild(btn('Set message', 'small', function () {
    act('migrationSetMessage',
      { guildId: MIG.guildId, message: MIG.message },
      { successMsg: 'Message set' });
  }, 'chat'));
  setRow.appendChild(btn('Preview', 'small', function () {
    act('migrationPreview', {
      guildId: MIG.guildId,
      invite: MIG.invite.trim() || undefined,
      message: MIG.message || undefined
    }, {
      reload: false, successMsg: 'Preview ready',
      onDone: function (data) { MIG.preview = data; }
    });
  }, 'eye'));
  form.appendChild(setRow);
  form.appendChild(toggleRow('Dry run',
    'On (default): report who would be DMed, send nothing. '
    + 'Off: real start, needs the server name typed exactly.',
    MIG.dryRun, function (v) { MIG.dryRun = v; render(); }));
  var startRow = el('div', 'btn-row');
  startRow.style.marginTop = '10px';
  startRow.appendChild(btn(
    MIG.dryRun ? 'Run dry run' : 'Start DM',
    'primary', function () {
      if (MIG.dryRun) {
        act('migrationStart', {
          guildId: MIG.guildId,
          invite: MIG.invite.trim() || undefined,
          message: MIG.message || undefined, dryRun: true
        }, { successMsg: 'Dry run complete — nothing sent' });
        return;
      }
      var srv = serverById(MIG.guildId);
      var wrap = el('div');
      wrap.appendChild(el('p', 'row-desc',
        'This DMs every human in ' + (srv ? srv.name : 'the old '
        + 'server') + ' the new invite. Nobody is kicked. '
        + 'Type the old server name exactly to start:'));
      var confirmInput = textInput(srv ? srv.name : 'Server name');
      confirmInput.style.marginTop = '10px';
      confirmInput.style.width = '100%';
      wrap.appendChild(confirmInput);
      var btnRow = el('div', 'btn-row');
      btnRow.style.marginTop = '14px';
      btnRow.appendChild(btn('Cancel', 'ghost', closeModal));
      var goBtn = btn('Start DM', 'danger', function () {
        var name = confirmInput.value;
        if (!srv || name !== srv.name) {
          toast('Name does not match exactly', true);
          return;
        }
        closeModal();
        act('migrationStart', {
          guildId: MIG.guildId,
          invite: MIG.invite.trim() || undefined,
          message: MIG.message || undefined,
          dryRun: false, confirmName: name
        }, { successMsg: 'Campaign started' });
      });
      btnRow.appendChild(goBtn);
      wrap.appendChild(btnRow);
      modal('Start invite-DM campaign', '', wrap);
      confirmInput.focus();
    }, 'send'));
  form.appendChild(startRow);
  main.appendChild(form);

  if (MIG.preview) {
    var d = MIG.preview;
    var c = d.counts || {};
    var prev = card('migration-preview');
    prev.appendChild(cardHead('Preview',
      (d.oldGuildName || '') + ' -> ' + (d.inviteUrl || '')));
    prev.appendChild(el('div', 'row-desc',
      'members ' + (c.total || 0) + ': ' + (c.humans || 0)
      + ' humans to DM · ' + (c.bots || 0) + ' bots skipped · '
      + (c.admins || 0) + ' admins included · workers '
      + ((d.workers || []).length || 1) + ' · ETA '
      + migEta(d.etaSec)));
    prev.appendChild(el('div', 'row-desc', d.targetResolved
      ? 'new server resolved: '
        + (d.targetGuildName || d.targetGuildId)
        + ' — auto-approved on start'
      : 'new server id unresolved — auto-approves when a bot '
        + 'joins via this invite, or approve manually below'));
    var prevText = el('div', 'prewrap', d.renderedMessage || '');
    prevText.style.marginTop = '8px';
    prev.appendChild(prevText);
    if ((d.wouldDm || []).length) {
      prev.appendChild(el('div', 'row-desc',
        'would DM: ' + d.wouldDm.join(', ')
        + (c.dmTargets > d.wouldDm.length
          ? ' +' + (c.dmTargets - d.wouldDm.length) + ' more'
          : '')));
    }
    main.appendChild(prev);
  }

  var srvNow = serverById(MIG.guildId);
  var botsBox = card('migration-bots');
  botsBox.appendChild(cardHead('Worker bots',
    'Army bots in the old server split the member list. '
    + 'Add more with /token add (army) or /mybot add '
    + '(server owner, own bot) — never paste a token in chat.'));
  var workerNames = (srvNow && srvNow.botsPresent) || [];
  botsBox.appendChild(el('div', 'row-desc', workerNames.length
    ? workerNames.join(', ') + ' (' + workerNames.length
      + ' worker' + (workerNames.length === 1 ? '' : 's') + ')'
    : 'no army bots in this server — mother would send alone'));
  main.appendChild(botsBox);

  var jobsBox = el('div');
  jobsBox.id = 'migration-jobs';
  main.appendChild(jobsBox);
  renderMigJobs(jobsBox);
  var active = (mig.jobs || []).some(function (j) {
    return j.status === 'running' || j.status === 'paused';
  });
  if (active) migPoll(); else migStopPoll();
}
function pageInvite(main) {
  var inv = S.invites || {};
  var mother = inv.mother || {};
  var army = inv.army || [];
  var how = card('invite-how');
  how.appendChild(cardHead('Add the whole army',
    'Servers need your approval first — new servers land on the '
    + 'Servers page as pending and stay silent until approved.'));
  var steps = el('ol', 'plain');
  [
    'Add mother first (link below). She takes commands and setup.',
    'Approve the server on the Servers page.',
    'Then add each army bot. They hang out in chat and voice.',
    'In the server, run !setup to finish.'
  ].forEach(function (line) { steps.appendChild(el('li', '', line)); });
  how.appendChild(steps);
  if (inv.owner && inv.owner.profileUrl) {
    var ownerRow = el('div', 'btn-row');
    ownerRow.style.marginTop = '10px';
    var profile = el('a', 'btn small',
      'Owner profile' + (inv.owner.username
        ? ' @' + inv.owner.username : ''));
    profile.href = inv.owner.profileUrl;
    profile.target = '_blank';
    profile.rel = 'noopener noreferrer';
    ownerRow.appendChild(profile);
    ownerRow.appendChild(btn('Copy profile link', 'ghost small',
      function () { copyText(inv.owner.profileUrl, 'Profile link'); }));
    how.appendChild(ownerRow);
  }
  main.appendChild(how);

  var motherBox = card('invite-mother');
  motherBox.appendChild(cardHead('Mother',
    'Commands, setup, join-to-create. Add her first.'));
  motherBox.appendChild(inviteRow(
    mother.name || 'mother',
    mother.username ? '@' + mother.username : null,
    mother.avatarUrl, mother.inviteUrl, mother.online));
  if (mother.inviteUrl) {
    var urlRow = el('div', 'row-desc', mother.inviteUrl);
    urlRow.style.marginTop = '8px';
    urlRow.style.wordBreak = 'break-all';
    motherBox.appendChild(urlRow);
  }
  motherBox.appendChild(groupHead('Mother permissions', null));
  motherBox.appendChild(permList(mother.permissions));
  main.appendChild(motherBox);

  var armyBox = card('invite-army');
  armyBox.appendChild(cardHead('Army bots',
    'Chat + voice. Add them after mother and approval.'));
  if (!army.length) {
    armyBox.appendChild(emptyState('bots', 'No army bots yet',
      'Add bot tokens on the Bots page first.'));
  }
  army.forEach(function (bot) {
    armyBox.appendChild(inviteRow(
      bot.displayName || bot.label,
      bot.username ? '@' + bot.username : bot.label,
      bot.avatarUrl, bot.inviteUrl, bot.online));
  });
  if (army.length) {
    var allRow = el('div', 'btn-row');
    allRow.style.marginTop = '10px';
    allRow.appendChild(btn('Copy all army links', 'small', function () {
      copyText(army.filter(function (b) { return b.inviteUrl; })
        .map(function (b) {
          return (b.displayName || b.label) + ': ' + b.inviteUrl;
        }).join('\\n'), 'Army links');
    }));
    armyBox.appendChild(allRow);
  }
  armyBox.appendChild(groupHead('Army permissions', null));
  armyBox.appendChild(permList(inv.armyPermissions));
  main.appendChild(armyBox);
}
function pageReligion(main) {
  var box = card('religion-toggle');
  var head = cardHead('Religion help',
    'When someone asks about Islam or religion, bots answer with sourced verses and plain explanations.');
  head.insertBefore(avatarEl('Religion', null, 38, true), head.firstChild);
  box.appendChild(head);
  box.appendChild(toggleRow('Religion help',
    'Sourced answers to religion questions, in every channel',
    religionOn(), function (v) {
      save({
        systems: { religionHelp: v },
        features: { religionHelp: v }
      });
    }));
  var list = el('ul', 'plain');
  [
    'Verses come with references, never made-up quotes.',
    'Bots explain, they do not preach, mock or debate anyone\\u2019s faith.',
    'Ragebait and pack mode never apply to religion. A heated thread gets calmed down, not crashed out on.',
    'Turn it off and bots simply steer religion questions away.'
  ].forEach(function (line) { list.appendChild(el('li', '', line)); });
  box.appendChild(list);
  main.appendChild(box);

  var note = card();
  note.appendChild(cardHead('Related controls', ''));
  note.appendChild(el('p', 'note',
    'Ragebait strength and receipts live in Settings. Per-person sensitivity is on the Users page.'));
  var row = el('div', 'btn-row');
  row.style.marginTop = '12px';
  row.appendChild(btn('Open Settings', '', function () {
    goPage('settings', 'settings-ragebait');
  }, 'settings'));
  row.appendChild(btn('Open Users', 'ghost', function () {
    goPage('users');
  }, 'users'));
  note.appendChild(row);
  main.appendChild(note);
}

// --- logs ---------------------------------------------------------------
function loadLogs() {
  LOG_LOADING = true;
  if (PAGE === 'logs') render();
  var query = '/api/logs?n=' + LOG_N
    + (LOG_LEVEL ? '&level=' + encodeURIComponent(LOG_LEVEL) : '');
  return api(query).then(function (r) {
    LOG_LOADING = false;
    LOGS = r.status === 200 && Array.isArray(r.body.logs) ? r.body.logs : [];
    if (PAGE === 'logs') render();
  });
}
function pageAi(main) {
  var ai = (S.features && S.features.ai) || {};
  var mode = ai.mode === 'free' ? 'free' : 'off';
  var box = card('ai-toggle');
  box.appendChild(cardHead('Free AI',
    'Directed chat, questions and debates use free-tier AI with no '
    + 'artificial per-user or per-channel caps — only the provider '
    + 'free daily budget applies. Greetings and insults stay local.'));
  var row = el('div', 'select-row');
  var grow = el('div', 'grow'); grow.style.flex = '1';
  grow.appendChild(el('div', 'row-label', 'Mode'));
  grow.appendChild(el('div', 'row-desc', ai.configured
    ? (ai.auto ? 'Auto-enabled from your free key. Off = local only, zero AI calls.'
      : 'Free key configured. Off = local only, zero AI calls.')
    : 'No free key yet: console.groq.com (free, no card) → Railway Variables → GROQ_API_KEY → redeploy. It auto-enables.'));
  row.appendChild(grow);
  row.appendChild(segmented([
    { value: 'off', label: 'Off' }, { value: 'free', label: 'Free' }
  ], mode, function (v) {
    save({ features: { ai: { mode: v } }, systems: { freeAi: v === 'free' } });
  }));
  box.appendChild(row);
  var shareOn = ai.shareAiKey === true
    || (S.systems && S.systems.shareAiKey === true);
  box.appendChild(toggleRow('Share my key with other servers',
    shareOn
      ? 'On: servers without their own key use your key and your daily budget.'
      : 'Off (default): servers without their own free key stay on the local engine — your key and budget are only for your servers and DMs.',
    shareOn, function (v) {
      save({ systems: { shareAiKey: v },
        features: { ai: { shareAiKey: v } } });
    }, 'ai-share-key'));
  (ai.lines || []).forEach(function (line) {
    box.appendChild(el('p', 'note', line));
  });
  main.appendChild(box);

  var prov = card('ai-providers');
  prov.appendChild(cardHead('Providers + daily budget',
    ai.remaining == null ? 'Usage resets 00:00 UTC'
      : 'About ' + ai.remaining + ' free requests left today · resets 00:00 UTC'));
  var rows = ai.providers || [];
  if (!rows.length) {
    prov.appendChild(el('p', 'note',
      'No provider configured. Add GROQ_API_KEY (and optionally GEMINI_API_KEY for a second stack).'));
  }
  rows.forEach(function (r) {
    var line = el('div', 'toggle-row');
    var g = el('div', 'grow');
    g.appendChild(el('div', 'row-label', r.provider + ' · ' + r.model));
    var desc = r.used + ' ok · ' + (r.attempts != null ? r.attempts : r.used)
      + ' attempts / ' + (r.budget || '∞') + ' today'
      + (r.failed ? ' · ' + r.failed + ' failed' : '')
      + (r.exhausted ? ' · spent/parked, local engine covering' : '');
    if (r.lastError) {
      desc += ' · last error ' + (r.lastError.status || r.lastError.type || '')
        + (r.lastError.message ? ': ' + r.lastError.message : '');
    }
    g.appendChild(el('div', 'row-desc', desc));
    line.appendChild(g);
    prov.appendChild(line);
  });
  var btnRow = el('div', 'btn-row');
  btnRow.appendChild(btn('Test free AI', 'primary', function () {
    act('aiTest', {}, { showData: 'Free AI test', successMsg: 'Free AI works' });
  }));
  prov.appendChild(btnRow);
  main.appendChild(prov);

  var perServer = card('ai-guild-keys');
  perServer.appendChild(cardHead('Per-server keys',
    'A server with its own free key uses that key and its own daily budget. Keys themselves are never shown here — only whether one is set.'));
  var keyRows = ai.guildKeys || [];
  if (!keyRows.length) {
    perServer.appendChild(el('p', 'note',
      'No servers known yet. Server admins can add a free key in their server with /aikey set.'));
  }
  keyRows.forEach(function (r) {
    var line = el('div', 'toggle-row');
    var g = el('div', 'grow');
    g.appendChild(el('div', 'row-label',
      (r.name || 'server') + ' · ' + r.guildId));
    g.appendChild(el('div', 'row-desc',
      'groq: ' + (r.groq ? 'set' : 'not set')
      + ' · gemini: ' + (r.gemini ? 'set' : 'not set')
      + (r.groq || r.gemini
        ? ' — uses its own key'
        : shareOn
          ? ' — using your shared key'
          : ' — local engine only (no key, sharing off)')));
    line.appendChild(g);
    perServer.appendChild(line);
  });
  main.appendChild(perServer);
}
function pageLogs(main) {
  var toolbar = el('div', 'toolbar');
  toolbar.appendChild(segmented([
    { value: '', label: 'All' },
    { value: 'info', label: 'Info' },
    { value: 'warn', label: 'Warn' },
    { value: 'error', label: 'Error' },
    { value: 'debug', label: 'Debug' }
  ], LOG_LEVEL, function (v) { LOG_LEVEL = v; loadLogs(); }));
  toolbar.appendChild(selectEl([
    { value: '50', label: 'Last 50' },
    { value: '100', label: 'Last 100' },
    { value: '200', label: 'Last 200' }
  ], String(LOG_N), function (v) { LOG_N = Number(v); loadLogs(); },
    'How many logs'));
  toolbar.appendChild(btn('Refresh', '', function () { loadLogs(); },
    'refresh'));
  main.appendChild(toolbar);

  var box = card('logs-list');
  box.appendChild(cardHead('Recent events',
    'Newest last. Tokens and secrets are redacted before they get here.'));
  if (LOG_LOADING && !LOGS) {
    box.appendChild(el('p', 'note', 'Loading logs\\u2026'));
  } else if (!LOGS || !LOGS.length) {
    box.appendChild(emptyState('logs', 'No logs yet',
      'When the army does something worth writing down, it lands here.'));
  } else {
    var list = el('div', 'log-list');
    var shownLogs = LOGS.filter(function (entry) {
      return SERVER === 'all' || !entry.guildId
        || entry.guildId === SERVER;
    });
    if (shownLogs.length < LOGS.length) {
      box.appendChild(el('p', 'note',
        (LOGS.length - shownLogs.length)
        + ' entries from other servers hidden.'));
    }
    shownLogs.forEach(function (entry) {
      var row = el('div', 'log-row');
      var time = entry.at ? new Date(entry.at) : null;
      row.appendChild(el('span', 'log-time',
        time && isFinite(time.getTime())
          ? time.toLocaleTimeString([], { hour12: false })
          : '--:--:--'));
      row.appendChild(el('span', 'level ' + entry.level, entry.level));
      row.appendChild(el('span', 'log-kind', entry.kind || 'event'));
      if (entry.bot) row.appendChild(el('span', 'log-bot', entry.bot));
      if (entry.detail) {
        row.appendChild(el('span', 'log-detail', entry.detail));
      }
      list.appendChild(row);
    });
    box.appendChild(list);
  }
  main.appendChild(box);
}

// --- compose @/# mention autocomplete ---------------------------------
// Typing @ opens a member picker (recent talkers first), # opens
// channels. The compose box shows a readable @Name / #channel
// token; picker selections serialize to real <@id> / <#id> pings
// at send time. Hand-typed lookalikes never ping. @everyone/@here
// and role mentions stay neutralized server-side.
function mentionTrigger(text, caret) {
  var value = String(text || '');
  var end = caret == null ? value.length
    : Math.min(value.length, Math.max(0, caret));
  var before = value.slice(0, end);
  for (var i = before.length - 1; i >= 0 && before.length - i <= 42; i--) {
    var ch = before.charAt(i);
    if (ch === '@' || ch === '#') {
      var prev = i ? before.charAt(i - 1) : '';
      if (prev && !/[\\s([{"']/.test(prev)) return null;
      var query = before.slice(i + 1);
      if (/[<>\\n@#]/.test(query)) return null;
      if (ch === '#' && /\\s/.test(query)) return null;
      if (/\\s{2,}/.test(query) || /[.!?;:,]$/.test(query.trim())
        || /[.!?;:,]\\s/.test(query)) {
        return null;
      }
      return {
        kind: ch === '@' ? 'user' : 'channel', trigger: ch,
        query: query.trim(), start: i, end: end
      };
    }
    if (ch === '\\n') return null;
  }
  return null;
}
function mentionSerialize(text, mentions, guildId) {
  var content = String(text || '');
  var userIds = [], channelIds = [], seen = {};
  var usable = (mentions || []).filter(function (m) {
    return m && m.token && /^\\d{5,25}$/.test(String(m.id || ''))
      && (!guildId || !m.guildId || String(m.guildId) === String(guildId));
  }).sort(function (a, b) {
    return String(b.token).length - String(a.token).length;
  });
  usable.forEach(function (mention) {
    var token = String(mention.token);
    var key = mention.kind + ':' + mention.id + ':' + token;
    if (seen[key]) return;
    seen[key] = 1;
    var replacement = mention.kind === 'channel'
      ? '<#' + mention.id + '>' : '<@' + mention.id + '>';
    var out = '', at = 0, replaced = false;
    for (;;) {
      var found = content.indexOf(token, at);
      if (found < 0) { out += content.slice(at); break; }
      var before = found ? content.charAt(found - 1) : '';
      var after = content.charAt(found + token.length) || '';
      var bounded = !/[\\w@#]/.test(before) && !/\\w/.test(after);
      out += content.slice(at, found) + (bounded ? replacement : token);
      if (bounded) replaced = true;
      at = found + token.length;
    }
    content = out;
    if (replaced) {
      var list = mention.kind === 'channel' ? channelIds : userIds;
      if (list.indexOf(String(mention.id)) < 0) {
        list.push(String(mention.id));
      }
    }
  });
  return { content: content, userIds: userIds, channelIds: channelIds };
}
function mentionTokenFor(row, kind, rows) {
  if (kind === 'channel') {
    var dupChan = (rows || []).filter(function (r) {
      return r.name === row.name && r.id !== row.id;
    }).length;
    return '#' + row.name
      + (dupChan && row.parentName ? ' (' + row.parentName + ')' : '')
      + (dupChan && !row.parentName
        ? ' (' + String(row.id).slice(-4) + ')' : '');
  }
  var name = row.displayName || row.name || row.username || 'someone';
  var dup = (rows || []).filter(function (r) {
    return (r.displayName || r.name) === name && r.id !== row.id;
  }).length;
  return '@' + name
    + (dup && row.username && row.username !== name
      ? ' (' + row.username + ')' : '');
}
function localMentionItems(kind, query, guildId) {
  var q = String(query || '').toLowerCase();
  if (kind === 'channel') {
    return channelList().filter(function (c) {
      return !isVoiceType(c.type)
        && (!guildId || c.guildId === guildId)
        && (!q || c.name.toLowerCase().indexOf(q) >= 0);
    }).slice(0, 25);
  }
  return (S.users || []).filter(function (u) {
    return !q || String(u.name || '').toLowerCase().indexOf(q) >= 0;
  }).slice(0, 25).map(function (u) {
    return {
      id: u.id, name: u.name, displayName: u.name,
      username: null, avatarUrl: u.avatarUrl, recent: false
    };
  });
}
function attachMentionAutocomplete(textarea, opts) {
  var menu = el('div', 'mention-menu');
  menu.hidden = true;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Mention picker');
  if (textarea.parentNode) textarea.parentNode.appendChild(menu);
  var items = [], active = 0, trigger = null, timer = null, seq = 0;
  var cache = {};
  function close() {
    trigger = null; items = []; menu.hidden = true; menu.textContent = '';
  }
  function renderMenu() {
    menu.textContent = '';
    if (!trigger) { menu.hidden = true; return; }
    menu.appendChild(el('div', 'mention-head',
      trigger.kind === 'user' ? 'Members' : 'Channels'));
    if (!items.length) {
      menu.appendChild(el('div', 'mention-empty',
        trigger.kind === 'user'
          ? 'No members match' : 'No channels match'));
    }
    items.forEach(function (row, i) {
      var btnEl = el('button', 'mention-row' + (i === active ? ' active' : ''));
      btnEl.type = 'button';
      btnEl.setAttribute('role', 'option');
      if (trigger.kind === 'user') {
        btnEl.appendChild(avatarEl(
          row.displayName || row.name, row.avatarUrl, 32));
        var grow = el('span', 'grow');
        grow.appendChild(el('span', '',
          row.displayName || row.name || 'someone'));
        var sub = row.username && row.username !== (row.displayName || row.name)
          ? ' @' + row.username : '';
        if (row.recent) sub += (sub ? ' - ' : ' ') + 'recent';
        if (sub) grow.appendChild(el('span', 'sub', sub));
        btnEl.appendChild(grow);
      } else {
        btnEl.appendChild(el('span', 'mention-hash', '#'));
        var grow2 = el('span', 'grow');
        grow2.appendChild(el('span', '', row.name));
        if (row.parentName || row.blacklisted) {
          grow2.appendChild(el('span', 'sub',
            ' ' + (row.blacklisted ? 'blacklisted'
              : row.parentName)));
        }
        btnEl.appendChild(grow2);
      }
      btnEl.onmousedown = function (e) { e.preventDefault(); };
      btnEl.onclick = function () { pick(i); };
      btnEl.onmouseenter = function () {
        if (active !== i) { active = i; renderMenu(); }
      };
      menu.appendChild(btnEl);
    });
    menu.hidden = false;
    var activeEl = menu.querySelector('.mention-row.active');
    if (activeEl && activeEl.scrollIntoView) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }
  function pick(i) {
    var row = items[i];
    if (!row || !trigger) return;
    var kind = trigger.kind;
    var token = mentionTokenFor(row, kind, items);
    var head = textarea.value.slice(0, trigger.start);
    var tail = textarea.value.slice(trigger.end);
    var spacer = tail && !/^[\\s.,!?;:]/.test(tail) ? ' ' : tail ? '' : ' ';
    textarea.value = head + token + spacer + tail;
    var caret = head.length + token.length + spacer.length;
    var mentions = (opts.getMentions() || []).slice();
    var guildId = opts.getGuildId ? opts.getGuildId() : null;
    if (!mentions.some(function (m) {
      return m.kind === kind && String(m.id) === String(row.id)
        && m.token === token;
    })) {
      mentions.push({
        kind: kind, id: String(row.id), token: token, guildId: guildId
      });
    }
    opts.setMentions(mentions);
    close();
    if (opts.onChange) opts.onChange(textarea.value);
    textarea.focus();
    try { textarea.setSelectionRange(caret, caret); } catch (e) {}
  }
  function fetchItems() {
    if (!trigger) return;
    var kind = trigger.kind, query = trigger.query;
    var guildId = opts.getGuildId ? opts.getGuildId() : null;
    var channelId = opts.getChannelId ? opts.getChannelId() : null;
    var key = (guildId || '') + ':' + (channelId || '') + ':'
      + kind + ':' + query.toLowerCase();
    if (cache[key]) {
      items = cache[key]; active = 0; renderMenu(); return;
    }
    items = localMentionItems(kind, query, guildId);
    active = 0;
    renderMenu();
    var mySeq = ++seq;
    var params = {};
    if (guildId) params.guildId = guildId;
    if (channelId) params.channelId = channelId;
    if (query) params.query = query;
    api('/api/action', {
      method: 'POST',
      body: JSON.stringify({ action: 'mentionSearch', params: params })
    }).then(function (r) {
      if (mySeq !== seq || !trigger || trigger.kind !== kind
        || trigger.query !== query) return;
      if (r.status !== 200 || !r.body.data) return;
      var server = kind === 'user'
        ? (r.body.data.members || []) : (r.body.data.channels || []);
      var seen = {};
      items = server.concat(items).filter(function (row) {
        if (!row || seen[row.id]) return false;
        seen[row.id] = 1;
        return true;
      }).slice(0, 25);
      cache[key] = items;
      active = 0;
      renderMenu();
    }).catch(function () {});
  }
  function refresh() {
    var caret = typeof textarea.selectionStart === 'number'
      ? textarea.selectionStart : textarea.value.length;
    var next = mentionTrigger(textarea.value, caret);
    if (!next) { close(); return; }
    var changed = !trigger || trigger.kind !== next.kind
      || trigger.query !== next.query || trigger.start !== next.start;
    trigger = next;
    if (changed) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fetchItems, 120);
      renderMenu();
    }
  }
  textarea.addEventListener('input', refresh);
  textarea.addEventListener('click', refresh);
  textarea.addEventListener('blur', function () {
    setTimeout(close, 150);
  });
  return {
    close: close,
    refresh: refresh,
    handleKeydown: function (e) {
      if (!trigger || menu.hidden) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (items.length) {
          active = (active + (e.key === 'ArrowDown' ? 1 : -1)
            + items.length) % items.length;
          renderMenu();
        }
        return true;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && items.length) {
        e.preventDefault();
        pick(active);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return true;
      }
      return false;
    }
  };
}

// --- takeover ---------------------------------------------------------
// Owner drives one bot in one channel by hand: live feed (polled),
// compose/reply/react/delete as that bot. While active, that bot's
// auto replies in the channel pause server-side; 30m idle expiry.
var TK_BOT = null, TK_CHAN = null, TK_FEED = null, TK_REPLY = null;
var TK_DRAFT = '', TK_POLL = null, TK_TYPING_AT = 0, TK_LOADING = false;
var TK_MENTIONS = [], TK_MENTION_CTL = null;
function tkGuildId() {
  var chan = channelList().filter(function (c) {
    return c.id === TK_CHAN;
  })[0];
  return chan ? chan.guildId : (TK_FEED && TK_FEED.guildId) || null;
}
function tkSerialized() {
  return mentionSerialize(TK_DRAFT, TK_MENTIONS, tkGuildId());
}

function tkSession() {
  return (S.takeover || []).filter(function (t) {
    return t.botId === TK_BOT && t.channelId === TK_CHAN;
  })[0] || null;
}
function tkActive() {
  return Boolean(tkSession() || (TK_FEED && TK_FEED.active
    && TK_FEED.botId === TK_BOT && TK_FEED.channelId === TK_CHAN));
}
function tkStopPoll() {
  if (TK_POLL) { clearInterval(TK_POLL); TK_POLL = null; }
}
function tkAct(action, params) {
  return api('/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: action, params: params })
  }).then(function (r) {
    if (r.status !== 200) {
      var failText = (r.body.errors
        || [r.body.error || 'error ' + r.status]).join('\\n');
      toast(failText, true);
      return null;
    }
    return r.body.data;
  });
}
function tkLoadFeed() {
  if (!TK_BOT || !TK_CHAN || TK_LOADING) return Promise.resolve();
  TK_LOADING = true;
  var bot = TK_BOT, chan = TK_CHAN;
  return tkAct('takeoverFeed', { botId: bot, channelId: chan })
    .then(function (data) {
      TK_LOADING = false;
      if (!data || bot !== TK_BOT || chan !== TK_CHAN) return;
      TK_FEED = data;
      tkRenderFeed();
      tkRenderStatus();
    });
}
function tkRenderStatus() {
  var box = document.getElementById('tk-status');
  if (!box) return;
  box.textContent = '';
  var bot = botById(TK_BOT);
  var chan = channelList().filter(function (c) {
    return c.id === TK_CHAN;
  })[0] || null;
  var blacklisted = Boolean((TK_FEED && TK_FEED.blacklisted)
    || (chan && chan.blacklisted));
  if (bot) box.appendChild(botAvatar(bot, 38));
  var grow = el('div', 'grow'); grow.style.flex = '1';
  grow.appendChild(el('div', 'row-label',
    bot ? botName(bot) + ' · ' + botStatus(bot).label : 'Pick a bot'));
  var session = tkSession();
  var desc = chan
    ? '#' + chan.name + (chan.guildName ? ' · ' + chan.guildName : '')
    : 'Pick a channel';
  if (tkActive()) {
    var exp = (session && session.expiresAt)
      || (TK_FEED && TK_FEED.expiresAt);
    var mins = exp ? Math.max(1, Math.round((exp - Date.now()) / 60000)) : 30;
    desc += ' · TAKEN OVER — auto replies paused here, expires in ~'
      + mins + 'm idle';
  } else {
    desc += ' · not taken over';
  }
  if (blacklisted) desc += ' · BLACKLISTED channel (owner override)';
  grow.appendChild(el('div', 'row-desc', desc));
  box.appendChild(grow);
  if (tkActive()) {
    box.appendChild(badge('taken over', 'amber'));
    box.appendChild(btn('Release', 'danger small', function () {
      tkAct('takeoverRelease', { botId: TK_BOT, channelId: TK_CHAN })
        .then(function (data) {
          if (!data) return;
          toast('Released — auto replies back on');
          if (TK_FEED) TK_FEED.active = false;
          refreshSettings();
        });
    }));
  } else {
    box.appendChild(btn('Take over', 'primary small', function () {
      if (!TK_BOT || !TK_CHAN) {
        toast('Pick a bot and channel first', true); return;
      }
      if (blacklisted && !confirm('#' + (chan ? chan.name : 'channel')
        + ' is blacklisted. Take over anyway? Bots normally never '
        + 'act there; your sends will still post.')) return;
      tkAct('takeoverStart', { botId: TK_BOT, channelId: TK_CHAN })
        .then(function (data) {
          if (!data) return;
          toast('You are driving ' + data.bot + ' in #' + data.channel);
          refreshSettings().then(tkLoadFeed);
        });
    }, 'zap'));
  }
}
function tkMsgTime(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (!isFinite(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function tkRenderFeed() {
  var feed = document.getElementById('tk-feed');
  if (!feed) return;
  var nearBottom = feed.scrollHeight - feed.scrollTop
    - feed.clientHeight < 140;
  var first = !feed.dataset.loaded;
  feed.textContent = '';
  var messages = (TK_FEED && TK_FEED.messages) || [];
  if (!messages.length) {
    feed.appendChild(emptyState('chat', 'No messages yet',
      'Recent messages in this channel will show here.'));
  }
  messages.forEach(function (m) {
    var row = el('div', 'tk-msg' + (m.own ? ' own' : ''));
    row.appendChild(avatarEl(m.authorName, m.avatarUrl, 34));
    var body = el('div', 'tk-body');
    var head = el('div', 'tk-head');
    head.appendChild(el('span', 'tk-author', m.authorName));
    if (m.bot) head.appendChild(badge('bot', ''));
    if (m.own) head.appendChild(badge('you, as bot', 'amber'));
    head.appendChild(el('span', 'tk-time', tkMsgTime(m.at)
      + (m.edited ? ' · edited' : '')));
    body.appendChild(head);
    if (m.replyToId) {
      var target = messages.filter(function (x) {
        return x.id === m.replyToId;
      })[0];
      body.appendChild(el('div', 'tk-reply-ref',
        'replying to ' + (target
          ? target.authorName + ': ' + mediaLabel(target)
          : 'an earlier message')));
    }
    if (m.content) body.appendChild(el('div', 'tk-text', m.content));
    mediaEls(m).forEach(function (node) { body.appendChild(node); });
    if (m.reactions && m.reactions.length) {
      body.appendChild(el('div', 'tk-reactions',
        m.reactions.map(function (r) {
          return r.emoji + ' ' + r.count;
        }).join('  ')));
    }
    var actions = el('div', 'tk-actions');
    actions.appendChild(btn('Reply', 'small ghost', function () {
      TK_REPLY = m;
      render();
      var box = document.getElementById('tk-compose');
      if (box) box.focus();
    }));
    ['🔥', '💀', '❤️', '😂', '👍'].forEach(function (emoji) {
      var rb = el('button', 'btn small ghost tk-emoji', emoji);
      rb.setAttribute('aria-label', 'React ' + emoji);
      rb.onclick = function () {
        if (!tkActive()) { toast('Take over first', true); return; }
        tkAct('takeoverReact', {
          botId: TK_BOT, channelId: TK_CHAN,
          messageId: m.id, emoji: emoji
        }).then(function (data) { if (data) tkLoadFeed(); });
      };
      actions.appendChild(rb);
    });
    if (m.own) {
      actions.appendChild(btn('Delete', 'small danger', function () {
        if (!confirm('Delete this bot message?')) return;
        tkAct('takeoverDelete', {
          botId: TK_BOT, channelId: TK_CHAN, messageId: m.id
        }).then(function (data) { if (data) tkLoadFeed(); });
      }, 'trash'));
    }
    body.appendChild(actions);
    row.appendChild(body);
    feed.appendChild(row);
  });
  feed.dataset.loaded = '1';
  if (first || nearBottom) feed.scrollTop = feed.scrollHeight;
}
function pageTakeover(main) {
  var textChans = visibleChannels('text');
  if (!TK_BOT || !botById(TK_BOT)) {
    var firstOnline = bots().filter(function (b) { return b.online; })[0]
      || bots()[0];
    TK_BOT = firstOnline ? firstOnline.id : null;
  }
  if (!TK_CHAN || !textChans.some(function (c) { return c.id === TK_CHAN; })) {
    TK_CHAN = textChans.length ? textChans[0].id : null;
    TK_FEED = null;
  }
  var box = card('takeover-main');
  box.appendChild(cardHead('Takeover',
    'Drive a bot by hand. Its auto replies pause in this channel '
    + 'while you are in control (30m idle expiry). Only you see '
    + 'the taken-over state — nothing public changes.'));
  var form = el('div', 'form-grid');
  var botSel = botSelect(TK_BOT, null);
  botSel.onchange = function () {
    TK_BOT = botSel.value; TK_FEED = null; TK_REPLY = null;
    render();
  };
  var chanSel = channelSelect('text', TK_CHAN, 'Takeover channel');
  chanSel.onchange = function () {
    TK_CHAN = chanSel.value; TK_FEED = null; TK_REPLY = null;
    render();
  };
  form.appendChild(field('Bot', botSel));
  form.appendChild(field('Server + channel', chanSel));
  box.appendChild(form);
  var status = el('div', 'select-row');
  status.id = 'tk-status';
  status.style.marginTop = '12px';
  box.appendChild(status);
  var sessions = S.takeover || [];
  if (sessions.length) {
    var list = el('div', 'btn-row');
    list.style.marginTop = '10px';
    sessions.forEach(function (t) {
      var b = botById(t.botId);
      var c = channelList().filter(function (x) {
        return x.id === t.channelId;
      })[0];
      list.appendChild(badge('taken over: '
        + (b ? botName(b) : t.botId)
        + ' in #' + (c ? c.name : 'channel'), 'amber'));
    });
    box.appendChild(list);
  }
  main.appendChild(box);

  var feedCard = card('takeover-feed');
  feedCard.appendChild(cardHead('Live channel',
    'Auto-refreshes. Reply, react, or delete the bot\u2019s own '
    + 'messages from here.'));
  var feed = el('div', 'tk-feed');
  feed.id = 'tk-feed';
  feedCard.appendChild(feed);
  if (TK_REPLY) {
    var banner = el('div', 'tk-reply-banner');
    banner.appendChild(el('span', 'grow',
      'Replying to ' + TK_REPLY.authorName + ': '
      + TK_REPLY.content.slice(0, 100)));
    banner.appendChild(btn('Cancel', 'small ghost', function () {
      TK_REPLY = null; render();
    }, 'x'));
    feedCard.appendChild(banner);
  }
  var compose = document.createElement('textarea');
  compose.id = 'tk-compose';
  compose.placeholder = tkActive()
    ? 'Message as ' + (botById(TK_BOT) ? botName(botById(TK_BOT)) : 'bot')
      + '\u2026 @ to ping someone, # for a channel (Enter to send)'
    : 'Take over first, then type here\u2026';
  compose.value = TK_DRAFT;
  compose.maxLength = 2000;
  var counter = el('span', 'note',
    tkSerialized().content.length + ' / 2000');
  compose.oninput = function () {
    TK_DRAFT = compose.value;
    counter.textContent = tkSerialized().content.length + ' / 2000';
    if (tkActive() && TK_DRAFT.trim()
      && Date.now() - TK_TYPING_AT > 4000) {
      TK_TYPING_AT = Date.now();
      tkAct('takeoverTyping', { botId: TK_BOT, channelId: TK_CHAN });
    }
  };
  var sendNow = function () {
    var text = tkSerialized().content.trim();
    if (!text) return;
    if (!tkActive()) { toast('Take over first', true); return; }
    var params = { botId: TK_BOT, channelId: TK_CHAN, text: text };
    if (TK_REPLY) params.replyToId = TK_REPLY.id;
    tkAct('takeoverSend', params).then(function (data) {
      if (!data) return;
      TK_DRAFT = '';
      TK_MENTIONS = [];
      TK_REPLY = null;
      if (data.neutralized) {
        toast('Sent (role/@everyone ping neutralized — people only)');
      }
      render();
      tkLoadFeed();
    });
  };
  compose.onkeydown = function (e) {
    if (TK_MENTION_CTL && TK_MENTION_CTL.handleKeydown(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendNow();
    }
  };
  var composeWrap = el('div', 'mention-wrap');
  composeWrap.appendChild(compose);
  feedCard.appendChild(composeWrap);
  TK_MENTION_CTL = attachMentionAutocomplete(compose, {
    getGuildId: tkGuildId,
    getChannelId: function () { return TK_CHAN; },
    getMentions: function () { return TK_MENTIONS; },
    setMentions: function (m) { TK_MENTIONS = m; },
    onChange: function (value) {
      TK_DRAFT = value;
      counter.textContent = tkSerialized().content.length + ' / 2000';
    }
  });
  var row = el('div', 'btn-row');
  row.style.marginTop = '10px';
  row.appendChild(btn('Send as bot', 'primary', sendNow, 'send'));
  row.appendChild(btn('Refresh feed', 'ghost', function () {
    tkLoadFeed();
  }, 'refresh'));
  var spacer = el('div', 'spacer');
  row.appendChild(spacer);
  row.appendChild(counter);
  feedCard.appendChild(row);
  feedCard.appendChild(el('p', 'note',
    'Type @ to ping a person, # to mention a channel. '
    + 'People-only pings (10/min): @everyone, @here and role '
    + 'mentions are neutralized. Sends are audit-logged.'));
  main.appendChild(feedCard);

  tkRenderStatus();
  tkRenderFeed();
  tkLoadFeed();
  tkStopPoll();
  TK_POLL = setInterval(function () {
    if (PAGE !== 'takeover') { tkStopPoll(); return; }
    tkLoadFeed();
  }, 4000);
}

// --- live chat ----------------------------------------------------------
// Discord-like fullscreen chat: channel sidebar, grouped message
// stream (incremental append, scroll preserved), compose as the
// selected bot directly (auto-takeover), members panel, mobile
// drawer. Blacklisted channels marked + excluded server-side.
var LV_CHAN = 'all', LV_DATA = null, LV_POLL = null;
var LV_PAUSED = false, LV_SEARCH = '', LV_BOT = null;
var LV_LOADING = false, LV_UNREAD = 0, LV_LAST_ID = null;
var LV_ROWS = {}, LV_SIGS = {}, LV_ORDER = [], LV_SEEN = {};
var LV_FULL = false, LV_MEMBERS = true, LV_DRAWER = false;
var LV_DRAFT = '', LV_REPLY = null, LV_UNREAD_FROM = null;
var LV_MENTIONS = [], LV_MENTION_CTL = null;
function lvGuildId() {
  var chan = channelList().filter(function (c) {
    return c.id === LV_CHAN;
  })[0];
  return chan ? chan.guildId
    : (typeof SERVER !== 'undefined' && SERVER !== 'all' ? SERVER : null);
}
function lvSerialized() {
  return mentionSerialize(LV_DRAFT, LV_MENTIONS, lvGuildId());
}
var LV_TYPING_AT = 0, LV_STARTING = false, LV_KEY = '';

function lvStopPoll() {
  if (LV_POLL) { clearInterval(LV_POLL); LV_POLL = null; }
}
function lvExitFull() {
  LV_FULL = false;
  if (document.body && document.body.classList) {
    document.body.classList.remove('lv-full');
  }
}
function lvSetFull(on) {
  LV_FULL = Boolean(on);
  if (document.body && document.body.classList) {
    document.body.classList.toggle('lv-full', LV_FULL);
  }
  try {
    if (LV_FULL && document.documentElement.requestFullscreen) {
      var p = document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function () {});
    } else if (!LV_FULL && document.fullscreenElement
      && document.exitFullscreen) {
      document.exitFullscreen();
    }
  } catch (e) { /* CSS fullscreen still applies */ }
  var btnEl = document.getElementById('lv-full-btn');
  if (btnEl) {
    btnEl.classList.toggle('on', LV_FULL);
    btnEl.title = LV_FULL ? 'Exit fullscreen (Esc)' : 'Fullscreen';
  }
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && LV_FULL) lvSetFull(false);
  if (e.key === 'Escape' && LV_DRAWER) {
    LV_DRAWER = false;
    var shell = document.getElementById('lv-shell');
    if (shell) shell.classList.remove('drawer-open');
  }
});
function lvParams() {
  var params = {};
  if (SERVER !== 'all') params.guildId = SERVER;
  if (LV_CHAN !== 'all') params.channelId = LV_CHAN;
  return params;
}
function lvSessionActive(botId, channelId) {
  return (S.takeover || []).some(function (t) {
    return t.botId === botId && t.channelId === channelId;
  });
}
function lvEnsureTakeover(channelId) {
  if (!LV_BOT || !channelId) {
    toast('Pick a bot and a channel first', true);
    return Promise.resolve(false);
  }
  if (lvSessionActive(LV_BOT, channelId)) return Promise.resolve(true);
  if (LV_STARTING) return Promise.resolve(false);
  var chan = channelList().filter(function (c) {
    return c.id === channelId;
  })[0];
  if (chan && chan.blacklisted && !confirm('#' + chan.name
    + ' is blacklisted. Send there anyway as owner override?')) {
    return Promise.resolve(false);
  }
  LV_STARTING = true;
  var botId = LV_BOT;
  return tkAct('takeoverStart', { botId: botId, channelId: channelId })
    .then(function (data) {
      LV_STARTING = false;
      if (!data) return false;
      S.takeover = (S.takeover || []).filter(function (t) {
        return !(t.botId === botId && t.channelId === channelId);
      });
      S.takeover.push({ botId: botId, channelId: channelId,
        expiresAt: data.expiresAt || null });
      toast('Driving ' + data.bot + ' in #' + data.channel
        + ' - auto replies paused there');
      lvRenderUserbar();
      return true;
    });
}
function lvLoad() {
  if (LV_LOADING || LV_PAUSED) return Promise.resolve();
  LV_LOADING = true;
  var key = SERVER + ':' + LV_CHAN;
  return tkAct('liveFeed', lvParams()).then(function (data) {
    LV_LOADING = false;
    if (!data || key !== SERVER + ':' + LV_CHAN) return;
    var msgs = data.messages || [];
    var lastId = msgs.length ? msgs[msgs.length - 1].id : null;
    var feed = document.getElementById('lv-feed');
    var nearBottom = !feed || LV_KEY !== key
      || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
    if (lastId && LV_LAST_ID && lastId !== LV_LAST_ID && !nearBottom
      && LV_KEY === key) {
      var seen = {};
      ((LV_DATA && LV_DATA.messages) || []).forEach(function (m) {
        seen[m.id] = 1;
      });
      var fresh = msgs.filter(function (m) { return !seen[m.id]; });
      if (fresh.length) {
        LV_UNREAD += fresh.length;
        if (!LV_UNREAD_FROM) LV_UNREAD_FROM = fresh[0].id;
      }
    } else if (nearBottom) {
      LV_UNREAD = 0;
      LV_UNREAD_FROM = null;
    }
    LV_LAST_ID = lastId;
    LV_KEY = key;
    LV_DATA = data;
    if (LV_CHAN !== 'all') LV_SEEN[LV_CHAN] = Date.now();
    lvRenderChans();
    lvRenderFeed(nearBottom);
    lvRenderMembers();
    lvRenderStatus();
  });
}
function lvActivity() {
  var byId = {};
  ((LV_DATA && LV_DATA.channels) || []).forEach(function (c) {
    byId[c.channelId] = c;
  });
  return byId;
}
function lvDotClass(act) {
  if (!act || !act.lastAt) return '';
  var age = Date.now() - new Date(act.lastAt).getTime();
  if (age < 120000) return ' hot';
  if (age < 900000) return ' warm';
  return '';
}
function lvPickChannel(value) {
  if (LV_CHAN === value) { LV_DRAWER = false; render(); return; }
  LV_CHAN = value;
  LV_DATA = null; LV_LAST_ID = null; LV_UNREAD = 0;
  LV_UNREAD_FROM = null; LV_REPLY = null; LV_DRAWER = false;
  if (value !== 'all') LV_SEEN[value] = Date.now();
  render();
}
function lvRenderChans() {
  var box = document.getElementById('lv-chans');
  if (!box) return;
  var scroll = box.scrollTop;
  box.textContent = '';
  var act = lvActivity();
  var chans = visibleChannels('text');
  var mkBtn = function (value, name, sub, dotCls, blacklisted, unread) {
    var b = el('button', 'dc-chan'
      + (LV_CHAN === value ? ' active' : '')
      + (unread && LV_CHAN !== value ? ' unread' : ''));
    b.appendChild(el('span', 'hash', '#'));
    b.appendChild(el('span', 'nm', name));
    if (sub) b.appendChild(el('span', 'sub', sub));
    if (dotCls) b.appendChild(el('span', 'lv-dot' + dotCls));
    if (blacklisted) b.appendChild(badge('blacklisted', 'red'));
    b.onclick = function () { lvPickChannel(value); };
    return b;
  };
  box.appendChild(mkBtn('all', 'all-channels',
    SERVER === 'all' ? 'every server' : 'combined', '', false, false));
  var lastCat = null;
  chans.forEach(function (ch) {
    var cat = (SERVER === 'all' && ch.guildName ? ch.guildName + ' - ' : '')
      + (ch.parentName || 'Text channels');
    if (cat !== lastCat) {
      lastCat = cat;
      box.appendChild(el('div', 'dc-cat', cat));
    }
    var a = act[ch.id];
    var sub = '';
    if (a && a.recent) sub = a.recent + '/5m';
    var unread = Boolean(a && a.lastAt
      && new Date(a.lastAt).getTime() > (LV_SEEN[ch.id] || 0));
    box.appendChild(mkBtn(ch.id, ch.name, sub,
      lvDotClass(a), ch.blacklisted, unread));
  });
  if (!chans.length) {
    box.appendChild(el('p', 'note', 'No text channels found.'));
  }
  box.scrollTop = scroll;
}
function lvFiltered() {
  var q = LV_SEARCH.trim().toLowerCase();
  return ((LV_DATA && LV_DATA.messages) || []).filter(function (m) {
    if (!q) return true;
    var hay = [m.content, m.authorName, m.channelName, m.guildName];
    (m.attachments || []).forEach(function (a) { hay.push(a.name); });
    (m.stickers || []).forEach(function (st) { hay.push(st.name); });
    (m.embeds || []).forEach(function (e) {
      hay.push(e.title); hay.push(e.description);
    });
    return hay.some(function (v) {
      return String(v || '').toLowerCase().indexOf(q) >= 0;
    });
  });
}
function lvIsImage(a) {
  if (!a || !a.url) return false;
  if (a.contentType && a.contentType.indexOf('image/') === 0) return true;
  return /\\.(png|jpe?g|gif|webp)(\\?|$)/i.test(a.url)
    || /\\.(png|jpe?g|gif|webp)$/i.test(a.name || '');
}
function lvGroupStart(messages, i) {
  if (i === 0) return true;
  var m = messages[i], prev = messages[i - 1];
  if (m.replyToId) return true;
  var sameAuthor = (m.authorId && prev.authorId
    ? m.authorId === prev.authorId
    : m.authorName === prev.authorName);
  if (!sameAuthor || m.channelId !== prev.channelId) return true;
  var gap = new Date(m.at).getTime() - new Date(prev.at).getTime();
  return !(gap >= 0 && gap < 5 * 60000);
}
function lvMsgSig(m, groupStart) {
  return [groupStart ? 1 : 0, m.content, m.edited ? 1 : 0,
    m.replyToId || '', m.authorName,
    (m.reactions || []).map(function (r) {
      return r.emoji + ':' + r.count;
    }).join(','),
    (m.attachments || []).map(function (a) {
      return (a.url || a.name) + ':' + (a.kind || '');
    }).join(','),
    (m.stickers || []).map(function (st) {
      return st.url || st.name;
    }).join(','),
    (m.embeds || []).map(function (e) {
      return [e.title || '', e.description || '',
        (e.image && e.image.url) || '',
        (e.thumbnail && e.thumbnail.url) || '',
        (e.video && e.video.url) || ''].join('~');
    }).join(','),
    (m.media || []).map(function (md) { return md.url; }).join(',')
  ].join('|');
}
function lvReact(m, emoji) {
  lvEnsureTakeover(m.channelId).then(function (ok) {
    if (!ok) return;
    tkAct('takeoverReact', {
      botId: LV_BOT, channelId: m.channelId,
      messageId: m.id, emoji: emoji
    }).then(function (data) { if (data) lvLoad(); });
  });
}
function lvReplyTo(m) {
  LV_REPLY = m;
  if (LV_CHAN !== m.channelId) {
    LV_CHAN = m.channelId;
    LV_DATA = null; LV_LAST_ID = null; LV_UNREAD = 0;
    LV_UNREAD_FROM = null;
    render();
  } else {
    lvRenderCompose();
  }
  var box = document.getElementById('lv-compose');
  if (box) box.focus();
}
function lvJumpTakeover(m) {
  if (!LV_BOT) { toast('Pick a reply bot first', true); return; }
  TK_BOT = LV_BOT;
  TK_CHAN = m.channelId;
  TK_REPLY = m;
  TK_FEED = null;
  lvExitFull();
  goPage('takeover');
}
function lvCloseActions(except) {
  document.querySelectorAll('.dc-msg.actions-open').forEach(
    function (row) {
      if (row !== except) row.classList.remove('actions-open');
    });
}
function lvBuildMsg(m, groupStart, byId) {
  var row = el('div', 'dc-msg' + (groupStart ? ' group-start' : ''));
  row.dataset.mid = m.id;
  if (groupStart) {
    row.appendChild(avatarEl(m.authorName, m.avatarUrl, 40));
  } else {
    row.appendChild(el('div', 'dc-gutter', tkMsgTime(m.at)));
  }
  var body = el('div', 'dc-body');
  if (m.replyToId) {
    var target = byId[m.replyToId];
    var ref = el('div', 'dc-reply-ref');
    ref.appendChild(el('span', '', '\\u21a9'));
    if (target) {
      ref.appendChild(el('b', '', '@' + target.authorName));
      ref.appendChild(el('span', '', mediaLabel(target)));
    } else {
      ref.appendChild(el('span', '', 'replying to an earlier message'));
    }
    body.appendChild(ref);
  }
  if (groupStart) {
    var head = el('div', 'dc-msghead');
    head.appendChild(el('span', 'dc-author', m.authorName));
    if (m.bot) head.appendChild(el('span', 'dc-app', 'app'));
    if (LV_CHAN === 'all') {
      head.appendChild(el('span', 'dc-chan-tag',
        '#' + (m.channelName || 'channel')
        + (SERVER === 'all' && m.guildName ? ' - ' + m.guildName : '')));
    }
    head.appendChild(el('span', 'dc-time',
      fmtDateTime(m.at) + (m.edited ? ' (edited)' : '')));
    body.appendChild(head);
  }
  if (m.content) body.appendChild(el('div', 'dc-text', m.content));
  mediaEls(m).forEach(function (node) { body.appendChild(node); });
  if (m.reactions && m.reactions.length) {
    var reacts = el('div', 'dc-reactions');
    m.reactions.forEach(function (r) {
      reacts.appendChild(el('span', 'dc-reaction',
        r.emoji + ' ' + r.count));
    });
    body.appendChild(reacts);
  }
  row.appendChild(body);
  var hover = el('div', 'dc-hover');
  var replyBtn = el('button', '', '\\u21a9');
  replyBtn.title = 'Reply as bot';
  replyBtn.setAttribute('aria-label', 'Reply as bot');
  replyBtn.onclick = function () { lvReplyTo(m); };
  hover.appendChild(replyBtn);
  ['\\ud83d\\udd25', '\\ud83d\\udc80', '\\u2764\\ufe0f'].forEach(
    function (emoji) {
      var rb = el('button', '', emoji);
      rb.title = 'React as bot';
      rb.setAttribute('aria-label', 'React ' + emoji);
      rb.onclick = function () { lvReact(m, emoji); };
      hover.appendChild(rb);
    });
  var tkBtn = el('button', '', '\\u2699');
  tkBtn.title = 'Open in Takeover';
  tkBtn.setAttribute('aria-label', 'Open in Takeover');
  tkBtn.onclick = function () { lvJumpTakeover(m); };
  hover.appendChild(tkBtn);
  row.appendChild(hover);
  // Touch: tap a message to show its actions (one at a time),
  // tap again / another message / scroll to dismiss. Desktop
  // keeps hover; clicks on buttons/links/media never toggle.
  row.onclick = function (e) {
    if (window.matchMedia
      && !window.matchMedia('(hover: none)').matches) return;
    var t = e && e.target;
    if (t && t.closest && t.closest(
      'button,a,input,textarea,select,video,audio,.md-img,.md-sticker')) {
      return;
    }
    var wasOpen = row.classList.contains('actions-open');
    lvCloseActions();
    if (!wasOpen) row.classList.add('actions-open');
  };
  return row;
}
function lvRenderFeed(stick) {
  var feed = document.getElementById('lv-feed');
  if (!feed) return;
  var atBottom = feed.scrollHeight - feed.scrollTop
    - feed.clientHeight < 160;
  var scrollTop = feed.scrollTop;
  var messages = lvFiltered();
  var all = (LV_DATA && LV_DATA.messages) || [];
  var byId = {};
  all.forEach(function (m) { byId[m.id] = m; });

  var empty = document.getElementById('lv-empty');
  var showEmpty = !messages.length;
  if (showEmpty && !empty) {
    empty = el('div', 'dc-empty');
    empty.id = 'lv-empty';
    feed.appendChild(empty);
  }
  if (empty) {
    empty.hidden = !showEmpty;
    if (showEmpty) {
      empty.textContent = '';
      if (!LV_DATA) {
        var skel = el('div', 'dc-skel');
        for (var i = 0; i < 5; i++) {
          var sk = el('div', 'sk');
          sk.style.width = (55 + i * 9) + '%';
          skel.appendChild(sk);
        }
        empty.appendChild(skel);
      } else if (LV_DATA.blacklisted) {
        empty.appendChild(el('h3', '', 'Blacklisted channel'));
        empty.appendChild(el('p', '',
          'Live chat excludes blacklisted channels. '
          + 'Unblacklist it on the Chat page to watch it here.'));
      } else {
        empty.appendChild(el('h3', '',
          LV_SEARCH ? 'No matches' : 'Nothing here yet'));
        empty.appendChild(el('p', '',
          LV_SEARCH ? 'No loaded messages match that search.'
            : 'Messages will stream in as people talk.'));
      }
    }
  }

  // Incremental diff: keep unchanged row nodes, replace changed
  // ones, append new ones. Full reorder only when history shifts.
  var wanted = {};
  messages.forEach(function (m) { wanted[m.id] = 1; });
  Object.keys(LV_ROWS).forEach(function (id) {
    if (!wanted[id]) {
      LV_ROWS[id].remove();
      delete LV_ROWS[id];
      delete LV_SIGS[id];
    }
  });
  var ids = messages.map(function (m) { return m.id; });
  var appendOnly = LV_ORDER.length <= ids.length
    && LV_ORDER.every(function (id, i) { return ids[i] === id; });
  var divider = document.getElementById('lv-divider');
  if (LV_UNREAD_FROM && wanted[LV_UNREAD_FROM] && !LV_SEARCH) {
    if (!divider) {
      divider = el('div', 'dc-divider', 'new');
      divider.id = 'lv-divider';
    }
  } else if (divider) {
    divider.remove();
    divider = null;
  }
  messages.forEach(function (m, i) {
    var groupStart = lvGroupStart(messages, i);
    var sig = lvMsgSig(m, groupStart);
    var row = LV_ROWS[m.id];
    if (row && LV_SIGS[m.id] !== sig) {
      var fresh = lvBuildMsg(m, groupStart, byId);
      row.replaceWith(fresh);
      LV_ROWS[m.id] = fresh;
      LV_SIGS[m.id] = sig;
      row = fresh;
    } else if (!row) {
      row = lvBuildMsg(m, groupStart, byId);
      LV_ROWS[m.id] = row;
      LV_SIGS[m.id] = sig;
      if (appendOnly) feed.appendChild(row);
    }
    if (!appendOnly) feed.appendChild(row);
    if (divider && LV_UNREAD_FROM === m.id) {
      feed.insertBefore(divider, row);
    }
  });
  if (empty && showEmpty) feed.appendChild(empty);
  LV_ORDER = ids;
  if (stick || atBottom) {
    feed.scrollTop = feed.scrollHeight;
    if (LV_UNREAD && atBottom) {
      LV_UNREAD = 0;
      LV_UNREAD_FROM = null;
    }
  } else {
    feed.scrollTop = scrollTop;
  }
  lvRenderJump();
}
function lvRenderJump() {
  var jump = document.getElementById('lv-jump');
  if (!jump) return;
  jump.hidden = !LV_UNREAD;
  jump.textContent = LV_UNREAD + ' new message'
    + (LV_UNREAD === 1 ? '' : 's') + ' \\u2193';
}
function lvRenderMembers() {
  var box = document.getElementById('lv-members');
  if (!box) return;
  var scroll = box.scrollTop;
  box.textContent = '';
  var online = bots().filter(function (b) { return b.online; });
  var offline = bots().filter(function (b) { return !b.online; });
  box.appendChild(el('div', 'dc-cat',
    'Army - ' + online.length + ' online'));
  online.concat(offline).forEach(function (bot) {
    var row = el('div', 'dc-member'
      + (bot.online ? '' : ' offline'));
    row.appendChild(botAvatar(bot, 32));
    var grow = el('div', 'grow');
    grow.appendChild(el('div', '', botName(bot)));
    grow.appendChild(el('div', 'sub', botStatus(bot).label
      + (bot.id === LV_BOT ? ' - composing as' : '')));
    row.appendChild(grow);
    row.title = 'Compose as ' + botName(bot);
    row.onclick = function () {
      LV_BOT = bot.id;
      render();
    };
    box.appendChild(row);
  });
  var people = {};
  ((LV_DATA && LV_DATA.messages) || []).forEach(function (m) {
    if (!m.bot && m.authorId) {
      people[m.authorId] = { name: m.authorName, avatar: m.avatarUrl };
    }
  });
  var names = Object.keys(people);
  if (names.length) {
    box.appendChild(el('div', 'dc-cat',
      'Recently talking - ' + names.length));
    names.slice(0, 40).forEach(function (id) {
      var row = el('div', 'dc-member');
      row.appendChild(avatarEl(people[id].name, people[id].avatar, 32));
      row.appendChild(el('div', 'grow', people[id].name));
      box.appendChild(row);
    });
  }
  box.scrollTop = scroll;
}
function lvRenderUserbar() {
  var box = document.getElementById('lv-userbar');
  if (!box) return;
  box.textContent = '';
  var bot = botById(LV_BOT);
  if (bot) box.appendChild(botAvatar(bot, 34));
  var grow = el('div', 'grow');
  grow.appendChild(el('div', 'nm', bot ? botName(bot) : 'No bot'));
  grow.appendChild(el('div', 'sub',
    LV_CHAN !== 'all' && lvSessionActive(LV_BOT, LV_CHAN)
      ? 'taken over - auto replies paused'
      : 'compose as this bot'));
  box.appendChild(grow);
}
function lvRenderStatus() {
  var box = document.getElementById('lv-status');
  if (box) {
    var count = ((LV_DATA && LV_DATA.messages) || []).length;
    box.textContent = (LV_PAUSED ? 'paused' : 'live')
      + ' - ' + count + ' loaded';
  }
  var pauseBtn = document.getElementById('lv-pause-btn');
  if (pauseBtn) {
    pauseBtn.classList.toggle('on', LV_PAUSED);
    pauseBtn.title = LV_PAUSED ? 'Resume stream' : 'Pause stream';
  }
  lvRenderJump();
}
function lvRenderCompose() {
  var banner = document.getElementById('lv-reply-banner');
  if (banner) {
    banner.hidden = !LV_REPLY;
    banner.textContent = '';
    if (LV_REPLY) {
      banner.appendChild(el('span', 'grow',
        'Replying to ' + LV_REPLY.authorName + ': '
        + (LV_REPLY.content || 'attachment').slice(0, 100)));
      var cancel = el('button', 'dc-hbtn', '\\u2715');
      cancel.setAttribute('aria-label', 'Cancel reply');
      cancel.onclick = function () {
        LV_REPLY = null;
        lvRenderCompose();
      };
      banner.appendChild(cancel);
    }
  }
  var input = document.getElementById('lv-compose');
  if (input) {
    var chan = channelList().filter(function (c) {
      return c.id === LV_CHAN;
    })[0];
    input.placeholder = LV_CHAN === 'all'
      ? 'Pick a channel to message as '
        + (botById(LV_BOT) ? botName(botById(LV_BOT)) : 'bot')
      : 'Message #' + (chan ? chan.name : 'channel') + ' as '
        + (botById(LV_BOT) ? botName(botById(LV_BOT)) : 'bot');
    input.disabled = LV_CHAN === 'all';
  }
}
function lvSend() {
  var text = lvSerialized().content.trim();
  if (!text) return;
  if (LV_CHAN === 'all') {
    toast('Pick a channel first', true);
    return;
  }
  var channelId = LV_CHAN;
  lvEnsureTakeover(channelId).then(function (ok) {
    if (!ok) return;
    var params = { botId: LV_BOT, channelId: channelId, text: text };
    if (LV_REPLY) params.replyToId = LV_REPLY.id;
    tkAct('takeoverSend', params).then(function (data) {
      if (!data) return;
      LV_DRAFT = '';
      LV_MENTIONS = [];
      LV_REPLY = null;
      var input = document.getElementById('lv-compose');
      if (input) { input.value = ''; input.style.height = ''; }
      var counter = document.getElementById('lv-counter');
      if (counter) counter.textContent = '0 / 2000';
      lvRenderCompose();
      if (data.neutralized) {
        toast('Sent (role/@everyone ping neutralized)');
      }
      var was = LV_PAUSED;
      LV_PAUSED = false;
      lvLoad().then(function () {
        LV_PAUSED = was;
        var feed = document.getElementById('lv-feed');
        if (feed) feed.scrollTop = feed.scrollHeight;
        lvRenderStatus();
      });
    });
  });
}
function pageLive(main) {
  if (!LV_BOT || !botById(LV_BOT)) {
    var firstOnline = bots().filter(function (b) { return b.online; })[0]
      || bots()[0];
    LV_BOT = firstOnline ? firstOnline.id : null;
  }
  if (LV_CHAN !== 'all'
    && !visibleChannels('text').some(function (c) {
      return c.id === LV_CHAN;
    })) {
    LV_CHAN = 'all';
    LV_DATA = null; LV_LAST_ID = null;
  }
  LV_ROWS = {}; LV_SIGS = {}; LV_ORDER = [];
  var shell = el('div', 'dc-shell'
    + (LV_MEMBERS ? '' : ' no-members')
    + (LV_DRAWER ? ' drawer-open' : ''));
  shell.id = 'lv-shell';
  shell.dataset.anchor = 'live-main';

  var scrim = el('div', 'dc-scrim');
  scrim.onclick = function () {
    LV_DRAWER = false;
    shell.classList.remove('drawer-open');
  };
  shell.appendChild(scrim);

  var side = el('aside', 'dc-side');
  var serverHead = el('div', 'dc-server');
  var current = SERVER === 'all' ? null : serverById(SERVER);
  serverHead.appendChild(el('div', 'nm',
    current ? current.name : 'All servers'));
  var serverOpts = [{ value: 'all', label: 'All servers' }]
    .concat(serversList().map(function (srv) {
      return { value: srv.id, label: srv.name };
    }));
  serverHead.appendChild(selectEl(serverOpts, SERVER, function (v) {
    SERVER = v;
    LV_CHAN = 'all'; LV_DATA = null; LV_LAST_ID = null;
    LV_UNREAD = 0; LV_UNREAD_FROM = null; LV_REPLY = null;
    render();
  }, 'Server'));
  side.appendChild(serverHead);
  var chans = el('div', 'dc-chans');
  chans.id = 'lv-chans';
  side.appendChild(chans);
  var userbar = el('div', 'dc-userbar');
  userbar.id = 'lv-userbar';
  side.appendChild(userbar);
  shell.appendChild(side);

  var pane = el('section', 'dc-pane');
  var head = el('div', 'dc-head');
  var drawerBtn = el('button', 'dc-hbtn dc-drawer-btn');
  drawerBtn.appendChild(icon('logs'));
  drawerBtn.title = 'Channels';
  drawerBtn.setAttribute('aria-label', 'Channels');
  drawerBtn.onclick = function () {
    LV_DRAWER = !LV_DRAWER;
    shell.classList.toggle('drawer-open', LV_DRAWER);
  };
  head.appendChild(drawerBtn);
  head.appendChild(el('span', 'hash', '#'));
  var chan = channelList().filter(function (c) {
    return c.id === LV_CHAN;
  })[0];
  head.appendChild(el('span', 'title',
    LV_CHAN === 'all' ? 'all-channels' : (chan ? chan.name : 'channel')));
  head.appendChild(el('span', 'topic',
    LV_CHAN === 'all'
      ? 'every channel combined - pick one to compose'
      : (chan && chan.guildName ? chan.guildName : '')
        + (chan && chan.blacklisted ? ' - blacklisted, excluded' : '')));
  head.appendChild(searchBox('Search', LV_SEARCH, function (v) {
    LV_SEARCH = v;
    lvRenderFeed(false);
  }));
  var pauseBtn = el('button', 'dc-hbtn');
  pauseBtn.id = 'lv-pause-btn';
  pauseBtn.appendChild(icon('pause'));
  pauseBtn.onclick = function () {
    LV_PAUSED = !LV_PAUSED;
    lvRenderStatus();
    if (!LV_PAUSED) lvLoad();
  };
  head.appendChild(pauseBtn);
  var membersBtn = el('button', 'dc-hbtn' + (LV_MEMBERS ? ' on' : ''));
  membersBtn.appendChild(icon('users'));
  membersBtn.title = 'Toggle members panel';
  membersBtn.setAttribute('aria-label', 'Toggle members panel');
  membersBtn.onclick = function () {
    LV_MEMBERS = !LV_MEMBERS;
    render();
  };
  head.appendChild(membersBtn);
  var fullBtn = el('button', 'dc-hbtn' + (LV_FULL ? ' on' : ''));
  fullBtn.id = 'lv-full-btn';
  fullBtn.appendChild(icon('expand'));
  fullBtn.title = LV_FULL ? 'Exit fullscreen (Esc)' : 'Fullscreen';
  fullBtn.setAttribute('aria-label', 'Toggle fullscreen');
  fullBtn.onclick = function () { lvSetFull(!LV_FULL); };
  head.appendChild(fullBtn);
  pane.appendChild(head);

  var feed = el('div', 'dc-feed');
  feed.id = 'lv-feed';
  feed.onscroll = function () {
    lvCloseActions();
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80
      && LV_UNREAD) {
      LV_UNREAD = 0;
      LV_UNREAD_FROM = null;
      var divider = document.getElementById('lv-divider');
      if (divider) divider.remove();
      lvRenderStatus();
    }
  };
  pane.appendChild(feed);
  var jump = el('button', 'dc-jump');
  jump.id = 'lv-jump';
  jump.hidden = true;
  jump.onclick = function () {
    feed.scrollTop = feed.scrollHeight;
    LV_UNREAD = 0;
    LV_UNREAD_FROM = null;
    var divider = document.getElementById('lv-divider');
    if (divider) divider.remove();
    lvRenderStatus();
  };
  pane.appendChild(jump);

  var composeWrap = el('div', 'dc-compose');
  var banner = el('div', 'dc-reply-banner');
  banner.id = 'lv-reply-banner';
  banner.hidden = true;
  composeWrap.appendChild(banner);
  var inputRow = el('div', 'dc-inputrow');
  var botSel = botSelect(LV_BOT, null);
  botSel.setAttribute('aria-label', 'Compose as bot');
  botSel.onchange = function () {
    LV_BOT = botSel.value;
    lvRenderUserbar();
    lvRenderMembers();
    lvRenderCompose();
  };
  inputRow.appendChild(botSel);
  var input = document.createElement('textarea');
  input.id = 'lv-compose';
  input.rows = 1;
  input.maxLength = 2000;
  input.value = LV_DRAFT;
  input.oninput = function () {
    LV_DRAFT = input.value;
    input.style.height = 'auto';
    input.style.height = Math.min(150, input.scrollHeight) + 'px';
    var counter = document.getElementById('lv-counter');
    if (counter) {
      counter.textContent = lvSerialized().content.length + ' / 2000';
    }
    if (LV_CHAN !== 'all' && LV_DRAFT.trim()
      && Date.now() - LV_TYPING_AT > 4000) {
      LV_TYPING_AT = Date.now();
      lvEnsureTakeover(LV_CHAN).then(function (ok) {
        if (ok) {
          tkAct('takeoverTyping',
            { botId: LV_BOT, channelId: LV_CHAN });
        }
      });
    }
  };
  input.onkeydown = function (e) {
    if (LV_MENTION_CTL && LV_MENTION_CTL.handleKeydown(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      lvSend();
    }
  };
  var inputWrap = el('div', 'mention-wrap');
  inputWrap.appendChild(input);
  inputRow.appendChild(inputWrap);
  LV_MENTION_CTL = attachMentionAutocomplete(input, {
    getGuildId: lvGuildId,
    getChannelId: function () {
      return LV_CHAN === 'all' ? null : LV_CHAN;
    },
    getMentions: function () { return LV_MENTIONS; },
    setMentions: function (m) { LV_MENTIONS = m; },
    onChange: function (value) {
      LV_DRAFT = value;
      var counter2 = document.getElementById('lv-counter');
      if (counter2) {
        counter2.textContent = lvSerialized().content.length + ' / 2000';
      }
    }
  });
  var sendBtn = el('button', 'dc-send');
  sendBtn.appendChild(icon('send'));
  sendBtn.title = 'Send as bot';
  sendBtn.setAttribute('aria-label', 'Send as bot');
  sendBtn.onclick = lvSend;
  inputRow.appendChild(sendBtn);
  composeWrap.appendChild(inputRow);
  var meta = el('div', 'dc-compose-meta');
  var status = el('span', '', LV_PAUSED ? 'paused' : 'live');
  status.id = 'lv-status';
  meta.appendChild(status);
  meta.appendChild(el('span', 'dc-compose-hint',
    'Enter sends - @ pings a person, # mentions a channel'));
  meta.appendChild(el('span', 'spacer'));
  var counter = el('span', '',
    lvSerialized().content.length + ' / 2000');
  counter.id = 'lv-counter';
  meta.appendChild(counter);
  composeWrap.appendChild(meta);
  pane.appendChild(composeWrap);
  shell.appendChild(pane);

  if (LV_MEMBERS) {
    var members = el('aside', 'dc-members');
    members.id = 'lv-members';
    shell.appendChild(members);
  }
  main.appendChild(shell);

  lvRenderChans();
  lvRenderFeed(true);
  lvRenderMembers();
  lvRenderUserbar();
  lvRenderCompose();
  lvRenderStatus();
  lvLoad();
  lvStopPoll();
  LV_POLL = setInterval(function () {
    if (PAGE !== 'live') { lvStopPoll(); return; }
    lvLoad();
  }, 2500);
}

// --- settings -----------------------------------------------------------
var SYSTEM_INFO = {
  activity: ['Activity', 'Interventions, events and chaos moments'],
  events: ['Events', 'Server events and announcements'],
  converse: ['Converse', 'Bots talk to each other, not just to people'],
  advanced: ['Advanced', 'The advanced behavior layer'],
  realism: ['Realism', 'Human-like timing, typos and imperfections'],
  content: ['Content', 'Trend and content awareness'],
  retention: ['Retention', 'Long-term memory of people and moments'],
  voiceLife: ['Voice life', 'Bots hang out in voice channels'],
  slangLearning: ['Slang learning', 'Bots pick up the server\\u2019s slang'],
  progression: ['Progression', 'XP, levels and onboarding'],
  engine: ['Engine', 'The core reply engine. Off means silence.'],
  religionHelp: ['Religion help', 'Sourced answers to religion questions'],
  freeAi: ['Free AI', 'Free-tier AI master switch (needs a free key)'],
  aiChat: ['AI chat', 'Free AI as primary brain for directed conversation'],
  apiWeather: ['Weather APIs', 'Open-Meteo weather + sunrise/sunset (free, no key)'],
  apiFun: ['Fun APIs', 'Jokes, trivia, facts, advice, memes (free, no key)'],
  apiWords: ['Word APIs', 'Dictionary + translation (free, no key)'],
  apiMoney: ['Money APIs', 'Crypto prices + currency conversion (free, no key)'],
  apiKnowledge: ['Knowledge APIs', 'Wikipedia, country info, holidays (free, no key)']
};
var SEARCH_INDEX = [
  ['Quiet mode / wake all', 'panic stop and restart', 'overview', null],
  ['Doctor and health', 'diagnostics, backups, alerts', 'overview', 'overview-health'],
  ['Add a bot', 'token, new bot', 'bots', 'bots-add'],
  ['Bot schedule and pitch', 'sleep hours, voice pitch', 'bots', null],
  ['Rename or remove a bot', 'profile picture, delete', 'bots', null],
  ['User controls', 'favorite, target, ignore, nickname', 'users', null],
  ['Leaderboard', 'most roasted, crashouts caused', 'users', 'users-leaderboard'],
  ['Start a convo', 'topic, stop convo', 'chat', 'chat-actions'],
  ['Say as a bot', 'send a message as a bot', 'chat', 'chat-actions'],
  ['Takeover', 'drive a bot, reply as bot, live channel', 'takeover', 'takeover-main'],
  ['Live Chat', 'watch chat live, messages stream, channels', 'live', 'live-main'],
  ['Summon a bot', 'call a bot to a channel', 'chat', 'chat-actions'],
  ['Channel access and blacklist', 'allowlist, welcome squad', 'chat', null],
  ['Auto-join voice', 'vc auto, minimum people', 'voice', null],
  ['Join-to-create', 'jtc lobby, squad size', 'voice', 'voice-jtc'],
  ['Ears', 'listen in voice, speak replies', 'voice', null],
  ['Archetype and dialect', 'personality per bot', 'personalities', null],
  ['Create a group', 'squad, leader, members', 'groups', 'groups-create'],
  ['Presets', 'apply a bundle', 'groups', 'groups-presets'],
  ['Religion help', 'verses, sourced answers', 'religion', 'religion-toggle'],
  ['Free AI', 'groq, gemini, budget, ai mode, test', 'ai', 'ai-toggle'],
  ['Logs', 'events, errors, warnings', 'logs', 'logs-list'],
  ['Global switches', 'presence, sleep, chat speed, force off', 'settings', 'settings-global'],
  ['Automation', 'auto mode, revival, active hours, banter', 'settings', 'settings-automation'],
  ['Systems kill switches', 'activity, engine, realism and more', 'settings', 'settings-systems'],
  ['Ragebait', 'anger meter, crashouts, rate', 'settings', 'settings-ragebait'],
  ['Receipts', 'clear stored receipts', 'settings', 'settings-receipts'],
  ['Trends', 'add or remove live trends', 'settings', 'settings-trends'],
  ['Slang candidates', 'approve learned slang', 'settings', 'settings-slang'],
  ['Backups', 'backup now, restore', 'settings', 'settings-backups'],
  ['Owner alerts', 'alert toggle and test', 'settings', 'settings-alerts']
];
function settingsSearchCard(main) {
  var box = card('settings-search');
  box.appendChild(cardHead('Find a setting',
    'Search every page. Tap a result to jump to it.'));
  var wrap = searchBox('Search settings, e.g. blacklist or sleep', '',
    function (v) { runSettingsSearch(v); });
  wrap.style.width = '100%';
  box.appendChild(wrap);
  var results = el('div', 'search-results');
  results.id = 'search-results';
  box.appendChild(results);
  return box;
}
function runSettingsSearch(query) {
  var results = document.getElementById('search-results');
  if (!results) return;
  results.textContent = '';
  var q = query.trim().toLowerCase();
  // Live-filter the rows on this page too.
  document.querySelectorAll('#main .card[data-searchable]')
    .forEach(function (cardEl) {
      var anyVisible = false;
      cardEl.querySelectorAll('.toggle-row, .select-row')
        .forEach(function (row) {
          var match = !q
            || row.textContent.toLowerCase().indexOf(q) >= 0;
          row.style.display = match ? '' : 'none';
          if (match) anyVisible = true;
        });
      var titleMatch = !q
        || cardEl.textContent.toLowerCase().indexOf(q) >= 0;
      cardEl.style.display = (anyVisible || titleMatch) ? '' : 'none';
    });
  if (!q) return;
  var hits = SEARCH_INDEX.filter(function (entry) {
    return (entry[0] + ' ' + entry[1]).toLowerCase().indexOf(q) >= 0;
  }).slice(0, 8);
  if (!hits.length) {
    results.appendChild(el('p', 'note', 'Nothing matches "' + query + '".'));
    return;
  }
  hits.forEach(function (entry) {
    var hit = el('button', 'search-hit');
    var text = el('span');
    text.appendChild(el('span', 'row-label', entry[0]));
    text.appendChild(el('div', 'row-desc', entry[1]));
    hit.appendChild(text);
    hit.appendChild(el('span', 'where',
      (PAGE_TITLES[entry[2]] || [entry[2]])[0]));
    hit.onclick = function () { goPage(entry[2], entry[3]); };
    results.appendChild(hit);
  });
}
function searchable(box) {
  box.dataset.searchable = '1';
  return box;
}
function hourLabel(h) {
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? h + 'am' : (h - 12) + 'pm';
}
function pageSettings(main) {
  var g = S.global || {}, a = S.automation || {};
  var current = SERVER === 'all' ? null : serverById(SERVER);
  if (current) {
    var srvCard = card('settings-server');
    srvCard.appendChild(cardHead(current.name,
      'This server: ' + whitelistStatusOf(current.id)
      + ' \\u00b7 ' + fmtNum(current.memberCount) + ' members. '
      + 'Channel, welcome and voice settings for it live on '
      + 'Chat and Voice; access lives on Servers. '
      + 'Everything below is army-wide.'));
    var srvBtns = el('div', 'btn-row');
    srvBtns.appendChild(btn('Chat settings', 'small', function () {
      goPage('chat');
    }));
    srvBtns.appendChild(btn('Voice settings', 'small', function () {
      goPage('voice');
    }));
    srvBtns.appendChild(btn('Server access', 'small', function () {
      goPage('servers');
    }));
    srvCard.appendChild(srvBtns);
    main.appendChild(srvCard);
  }
  var features = S.features || {};
  var ragebait = features.ragebait || { enabled: true, rate: 1 };
  var receipts = features.receipts || { people: 0, entries: 0 };
  main.appendChild(settingsSearchCard(main));

  var global = searchable(card('settings-global'));
  global.appendChild(cardHead('Global', 'Army-wide behavior'));
  global.appendChild(toggleRow('Statuses',
    'Rotating presence lines on every bot',
    g.presenceEnabled !== false,
    function (v) { save({ global: { presenceEnabled: v } }); }));
  global.appendChild(toggleRow('Sleep schedule',
    'Staggered sleep windows with a night watch',
    g.sleepEnabled !== false,
    function (v) { save({ global: { sleepEnabled: v } }); }));
  global.appendChild(toggleRow('Interaction default',
    'People can wake bots in brand-new channels',
    g.interactDefault !== false,
    function (v) { save({ global: { interactDefault: v } }); }));
  var speedRow = el('div', 'select-row');
  var speedGrow = el('div', 'grow');
  speedGrow.style.flex = '1';
  speedGrow.appendChild(el('div', 'row-label', 'Chat speed'));
  speedGrow.appendChild(el('div', 'row-desc',
    'How fast bots type back, everywhere'));
  speedRow.appendChild(speedGrow);
  speedRow.appendChild(selectEl([
    { value: 'instant', label: 'Instant' },
    { value: '0.5', label: '0.5x (slow)' },
    { value: '0.75', label: '0.75x' },
    { value: '1', label: '1x' },
    { value: '1.5', label: '1.5x' },
    { value: '2', label: '2x (fast)' }
  ], String(g.chatSpeed == null ? 1 : g.chatSpeed), function (v) {
    save({ global: {
      chatSpeed: v === 'instant' ? 'instant' : Number(v)
    } });
  }, 'Chat speed'));
  global.appendChild(speedRow);
  global.appendChild(toggleRow('Force everybody off',
    'Owner override: every bot stays offline, schedules ignored',
    Boolean(g.scheduleForceOff), function (v) {
      if (v && !confirm('Force every bot off? '
        + 'They stay offline until you turn this back off.')) {
        render(); return;
      }
      save({ global: { scheduleForceOff: v } });
    }));
  main.appendChild(global);

  var automation = searchable(card('settings-automation'));
  automation.appendChild(cardHead('Automation',
    'How much the army does on its own'));
  automation.appendChild(toggleRow('Auto mode',
    'The army runs itself: banter, revival and voice socializing',
    Boolean(a.autoMode),
    function (v) { save({ automation: { autoMode: v } }); }));
  automation.appendChild(toggleRow('Dead-chat revival',
    'Bots restart a conversation when chat goes quiet',
    a.revival !== false,
    function (v) { save({ automation: { revival: v } }); }));
  automation.appendChild(sliderRow('Banter amount',
    'How much back-and-forth bots stir up',
    0.25, 4, 0.25, a.banterScale == null ? 1 : a.banterScale,
    function (v) { return v.toFixed(2).replace(/0$/, '') + 'x'; },
    function (v) { save({ automation: { banterScale: v } }); }));
  var hours = a.activeHours || null;
  var hoursRow = el('div', 'select-row');
  var hoursGrow = el('div', 'grow');
  hoursGrow.style.flex = '1';
  hoursGrow.appendChild(el('div', 'row-label', 'Active hours'));
  hoursGrow.appendChild(el('div', 'row-desc', hours
    ? 'Bots are active ' + hourLabel(hours.start)
      + ' to ' + hourLabel(hours.end)
    : 'Bots can be active around the clock'));
  hoursRow.appendChild(hoursGrow);
  if (!hours) {
    hoursRow.appendChild(btn('Set hours', 'small', function () {
      save({ automation: { activeHours: { start: 18, end: 2 } } });
    }));
  } else {
    var hourOptions = [];
    for (var h = 0; h < 24; h++) {
      hourOptions.push({ value: String(h), label: hourLabel(h) });
    }
    hoursRow.appendChild(selectEl(hourOptions, String(hours.start),
      function (v) {
        if (Number(v) === hours.end) {
          toast('Start and end cannot match', true); render(); return;
        }
        save({ automation: {
          activeHours: { start: Number(v), end: hours.end }
        } });
      }, 'Active from'));
    hoursRow.appendChild(el('span', 'note', 'to'));
    hoursRow.appendChild(selectEl(hourOptions, String(hours.end),
      function (v) {
        if (Number(v) === hours.start) {
          toast('Start and end cannot match', true); render(); return;
        }
        save({ automation: {
          activeHours: { start: hours.start, end: Number(v) }
        } });
      }, 'Active until'));
    hoursRow.appendChild(btn('Always', 'small ghost', function () {
      save({ automation: { activeHours: null } });
    }));
  }
  automation.appendChild(hoursRow);
  main.appendChild(automation);

  var systems = searchable(card('settings-systems'));
  systems.appendChild(cardHead('Systems',
    'Kill switches. Turning one off stops that whole layer.'));
  Object.keys(SYSTEM_INFO).forEach(function (key) {
    var info = SYSTEM_INFO[key];
    var on = key === 'religionHelp' ? religionOn()
      : !S.systems || S.systems[key] !== false;
    systems.appendChild(toggleRow(info[0], info[1], on, function (v) {
      if (key === 'religionHelp') {
        save({ systems: { religionHelp: v },
          features: { religionHelp: v } });
      } else {
        var patch = { systems: {} };
        patch.systems[key] = v;
        save(patch);
      }
    }));
  });
  main.appendChild(systems);

  var rage = searchable(card('settings-ragebait'));
  rage.appendChild(cardHead('Ragebait',
    'Repeated bait heats a bot up until it crashes out, then it cools off. Hard lines always hold: no slurs, no protected traits, no real threats.'));
  rage.appendChild(toggleRow('Ragebait meter',
    'Bots get visibly heated when people bait them',
    ragebait.enabled !== false, function (v) {
      save({ features: { ragebait: { enabled: v } } });
    }));
  rage.appendChild(sliderRow('Heat rate',
    'How fast the meter climbs',
    0.1, 3, 0.1, ragebait.rate == null ? 1 : ragebait.rate,
    function (v) { return v.toFixed(1) + 'x'; },
    function (v) { save({ features: { ragebait: { rate: v } } }); }));
  main.appendChild(rage);

  var receiptsCard = searchable(card('settings-receipts'));
  receiptsCard.appendChild(cardHead('Receipts',
    'Things people said that bots can throw back at them later'));
  var rKv = el('div', 'kv');
  rKv.appendChild(el('span', 'k', 'Stored'));
  rKv.appendChild(el('span', 'v',
    fmtNum(receipts.entries) + ' receipts on '
    + fmtNum(receipts.people) + ' people'));
  receiptsCard.appendChild(rKv);
  var rRow = el('div', 'btn-row');
  rRow.style.marginTop = '12px';
  rRow.appendChild(btn('Clear all receipts', 'danger', function () {
    if (!confirm('Clear every stored receipt? '
      + 'Bots forget all of it and it cannot be undone.')) return;
    save({ features: { receipts: { clearAll: true } },
      receipts: { clearAll: true } });
  }, 'trash'));
  receiptsCard.appendChild(rRow);
  main.appendChild(receiptsCard);

  main.appendChild(searchable(presetsCard('settings-presets')));

  var trends = searchable(card('settings-trends'));
  trends.appendChild(cardHead('Live trends',
    'Current phrases bots weave into banter. Keep them fresh.'));
  var trendChips = el('div', 'chips');
  (S.trends || []).forEach(function (trend) {
    var chip = el('span', 'chip', trend + '  ');
    var remove = el('button', '', '\\u00d7');
    remove.setAttribute('aria-label', 'Remove trend ' + trend);
    remove.style.color = 'var(--red2)';
    remove.style.fontWeight = '800';
    remove.onclick = function () {
      act('trendRemove', { text: trend }, { successMsg: 'Trend removed' });
    };
    chip.appendChild(remove);
    trendChips.appendChild(chip);
  });
  if (!(S.trends || []).length) {
    trendChips.appendChild(el('span', 'note', 'No live trends right now.'));
  }
  trends.appendChild(trendChips);
  var trendRow = el('div', 'schedule-row');
  trendRow.style.marginTop = '14px';
  var trendInput = textInput('Add a trend phrase');
  trendRow.appendChild(trendInput);
  trendRow.appendChild(btn('Add', 'small', function () {
    var text = trendInput.value.trim();
    if (!text) { toast('Type a trend first', true); return; }
    act('trendAdd', { text: text }, { successMsg: 'Trend added' });
  }, 'plus'));
  trends.appendChild(trendRow);
  main.appendChild(trends);

  var slang = searchable(card('settings-slang'));
  slang.appendChild(cardHead('Slang candidates',
    'Phrases bots heard and want to adopt. Nothing is learned without your say-so.'));
  if (!(S.slangCandidates || []).length) {
    slang.appendChild(el('p', 'note',
      'No candidates waiting. Bots suggest new slang as they hear it.'));
  }
  (S.slangCandidates || []).forEach(function (phrase) {
    var row = el('div', 'toggle-row');
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'row-label', phrase));
    row.appendChild(grow);
    row.appendChild(btn('Approve', 'small primary', function () {
      act('slangApprove', { phrase: phrase },
        { successMsg: 'Slang approved' });
    }));
    row.appendChild(btn('Reject', 'small ghost', function () {
      act('slangReject', { phrase: phrase },
        { successMsg: 'Slang rejected' });
    }));
    slang.appendChild(row);
  });
  main.appendChild(slang);

  var backups = searchable(card('settings-backups'));
  var backupsHead = cardHead('Backups',
    'Snapshots of state and tokens. Restoring takes a safety backup first.');
  backupsHead.appendChild(btn('Back up now', 'small primary', function () {
    act('backupNow', {}, { successMsg: 'Backup started' });
  }, 'database'));
  backups.appendChild(backupsHead);
  if (!(S.backups || []).length) {
    backups.appendChild(el('p', 'note',
      'No backups yet. Take one before big changes.'));
  }
  (S.backups || []).forEach(function (backup) {
    var row = el('div', 'toggle-row');
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'row-label',
      backup.label || fmtDateTime(backup.at)));
    grow.appendChild(el('div', 'row-desc',
      fmtDateTime(backup.at)
      + (backup.size ? ' \\u00b7 ' + fmtBytes(backup.size) : '')));
    row.appendChild(grow);
    row.appendChild(btn('Restore', 'danger small', function () {
      act('restoreBackup', { backupId: backup.id }, {
        confirmMsg: 'Restore the backup from ' + fmtDateTime(backup.at)
          + '? Current state is backed up first, then replaced. '
          + 'Bots may restart.',
        successMsg: 'Restore started'
      });
    }));
    backups.appendChild(row);
  });
  main.appendChild(backups);

  var alerts = searchable(card('settings-alerts'));
  alerts.appendChild(cardHead('Owner alerts',
    'A DM when something breaks: crashes, login failures, dead bots.'));
  var alertsOn = S.alerts && S.alerts.enabled;
  alerts.appendChild(toggleRow('Alerts',
    S.alerts && S.alerts.enabled == null
      ? 'Current state unknown until the server reports it'
      : 'Send owner alerts when things break',
    Boolean(alertsOn), function (v) {
      act('alertsToggle', { enabled: v },
        { successMsg: v ? 'Alerts on' : 'Alerts off' });
    }));
  var alertRow = el('div', 'btn-row');
  alertRow.style.marginTop = '12px';
  alertRow.appendChild(btn('Send test alert', '', function () {
    act('alertsTest', {}, { successMsg: 'Test alert sent' });
  }, 'bell'));
  alerts.appendChild(alertRow);
  main.appendChild(alerts);

  var about = card();
  about.appendChild(cardHead('About', ''));
  var meta = S.meta || {};
  [['Version', meta.version || 'unknown'],
   ['Uptime', fmtUptime(meta.uptimeSec) || 'unknown'],
   ['Servers', String(serversList().length)],
   ['Bots', String(bots().length)],
   ['People known', String((S.users || []).length)]
  ].forEach(function (pair) {
    var kv = el('div', 'kv');
    kv.appendChild(el('span', 'k', pair[0]));
    kv.appendChild(el('span', 'v', pair[1]));
    about.appendChild(kv);
  });
  main.appendChild(about);
}

// --- boot ---------------------------------------------------------------
function showApp() {
  document.getElementById('boot').hidden = true;
  document.getElementById('login').hidden = true;
  document.getElementById('app').hidden = false;
  render();
}
function showLogin() {
  document.getElementById('boot').hidden = true;
  document.getElementById('app').hidden = true;
  document.getElementById('login').hidden = false;
}
function load() {
  return api('/api/settings').then(function (r) {
    if (r.status === 200) {
      S = r.body.settings; CSRF = r.body.csrfToken;
      showApp();
    } else showLogin();
  });
}
function doLogin() {
  var token = document.getElementById('token').value;
  var err = document.getElementById('err');
  err.textContent = '';
  api('/login', { method: 'POST', body: JSON.stringify({ token: token }) })
    .then(function (r) {
      if (r.status === 200) {
        document.getElementById('token').value = '';
        CSRF = r.body.csrfToken;
        load();
      } else {
        err.textContent = r.status === 429
          ? 'Too many attempts. Wait a few minutes and try again.'
          : 'That token did not work.';
      }
    });
}
function doLogout() {
  api('/logout', { method: 'POST', body: '{}' }).then(function () {
    S = null; CSRF = null; LOGS = null;
    showLogin();
  });
}
document.getElementById('loginbtn').onclick = doLogin;
document.getElementById('token').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') doLogin();
});
var refreshBtn = document.getElementById('refresh');
refreshBtn.appendChild(icon('refresh'));
refreshBtn.onclick = function () {
  refreshSettings().then(function () { toast('Refreshed'); });
  if (PAGE === 'logs') loadLogs();
};
['logout-top'].forEach(function (id) {
  var b = document.getElementById(id);
  b.appendChild(icon('logout'));
  b.onclick = doLogout;
});
var logoutSide = document.getElementById('logout-side');
logoutSide.appendChild(icon('logout'));
logoutSide.appendChild(el('span', '', 'Log out'));
logoutSide.onclick = doLogout;
restoreUi();
load();
`;

// --- server -----------------------------------------------------------

const parseCookies = (header) => {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    try {
      out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch { /* malformed cookie value: ignore it */ }
  }
  return out;
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  const type = String(req.headers['content-type'] ?? '');
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try { return JSON.parse(raw); } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

export function createDashboard({
  token, adapter, port = 3000, host = '0.0.0.0',
  secureCookie = false, logger = console, now = () => Date.now()
} = {}) {
  if (!token || String(token).length < 12) {
    throw new Error('dashboard token must be at least 12 characters');
  }
  if (!adapter?.getSettings || !adapter?.updateSettings) {
    throw new Error('dashboard adapter needs getSettings + updateSettings');
  }
  const sessions = new Map(); // id -> { csrf, expiresAt }
  const loginFailures = new Map(); // ip -> [timestamps]
  // Bearer clients have no session; their CSRF token is derived
  // from the dashboard token, so only a token holder can fetch it
  // (via GET /api/settings) and cross-site forms cannot forge it.
  const bearerCsrf = crypto.createHmac('sha256', String(token))
    .update('jarvis-dashboard-csrf-v1').digest('hex');

  const pruneSessions = () => {
    for (const [id, s] of sessions) {
      if (s.expiresAt <= now()) sessions.delete(id);
    }
  };

  // -> { via: 'bearer'|'cookie', csrf } | null
  function authenticate(req) {
    const auth = String(req.headers.authorization ?? '');
    if (auth.startsWith('Bearer ')
      && tokenMatches(auth.slice(7).trim(), token)) {
      return { via: 'bearer', csrf: bearerCsrf };
    }
    pruneSessions();
    const sessionId = parseCookies(req.headers.cookie).dash_session;
    const session = sessionId ? sessions.get(sessionId) : null;
    if (session) return { via: 'cookie', csrf: session.csrf, sessionId };
    return null;
  }

  function securityHeaders(res, nonce = null) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('content-security-policy', nonce
      ? `default-src 'none'; script-src 'nonce-${nonce}'; `
        + `style-src 'nonce-${nonce}'; connect-src 'self'; `
        + `img-src https://cdn.discordapp.com `
        + `https://media.discordapp.net https://media.tenor.com `
        + `https://tenor.com https://i.giphy.com `
        + `https://media.giphy.com https://giphy.com; `
        + `media-src https://cdn.discordapp.com `
        + `https://media.discordapp.net https://media.tenor.com `
        + `https://tenor.com https://i.giphy.com `
        + `https://media.giphy.com https://giphy.com; `
        + `base-uri 'none'; `
        + `form-action 'none'; frame-ancestors 'none'`
      : "default-src 'none'; frame-ancestors 'none'");
  }

  const sendJson = (res, status, body) => {
    securityHeaders(res);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const loginRateLimited = (ip) => {
    const cutoff = now() - LOGIN_WINDOW_MS;
    const recent = (loginFailures.get(ip) ?? []).filter((t) => t > cutoff);
    loginFailures.set(ip, recent);
    return recent.length >= LOGIN_MAX_FAILURES;
  };

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://dashboard.local');
    } catch {
      return sendJson(res, 400, { error: 'bad request' });
    }
    // Exact routes only; nothing is read from disk, so encoded or
    // dot-dot paths simply miss every route and 404.
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/health') {
      if (method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      return sendJson(res, 200, { ok: true });
    }

    // Public legal pages (Discord verification): no auth, no
    // session, no adapter data — static policy text only.
    const legalKind = legalKindForPath(path);
    if (legalKind) {
      if (method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      const nonce = crypto.randomBytes(16).toString('base64');
      securityHeaders(res, nonce);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(renderLegalPage(legalKind, nonce));
    }

    if (path === '/') {
      if (method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      const nonce = crypto.randomBytes(16).toString('base64');
      securityHeaders(res, nonce);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(dashboardPageHtml(nonce));
    }

    if (path === '/login') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      const ip = req.socket?.remoteAddress ?? 'unknown';
      if (loginRateLimited(ip)) {
        return sendJson(res, 429, { error: 'too many login attempts' });
      }
      const body = await readJson(req);
      if (!tokenMatches(body?.token, token)) {
        const failures = loginFailures.get(ip) ?? [];
        failures.push(now());
        loginFailures.set(ip, failures);
        return sendJson(res, 401, { error: 'unauthorized' });
      }
      loginFailures.delete(ip);
      const sessionId = crypto.randomBytes(32).toString('base64url');
      const csrf = crypto.randomBytes(32).toString('base64url');
      sessions.set(sessionId, { csrf, expiresAt: now() + SESSION_TTL_MS });
      const secure = secureCookie
        || String(req.headers['x-forwarded-proto'] ?? '').includes('https');
      securityHeaders(res);
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': `dash_session=${sessionId}; HttpOnly; SameSite=Strict; `
          + `Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
          + (secure ? '; Secure' : '')
      });
      return res.end(JSON.stringify({ ok: true, csrfToken: csrf }));
    }

    if (path === '/logout') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      const auth = authenticate(req);
      if (!auth) return sendJson(res, 401, { error: 'unauthorized' });
      if (!tokenMatches(req.headers['x-csrf-token'], auth.csrf)) {
        return sendJson(res, 403, { error: 'csrf token required' });
      }
      if (auth.sessionId) sessions.delete(auth.sessionId);
      securityHeaders(res);
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'dash_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
      });
      return res.end(JSON.stringify({ ok: true }));
    }

    if (path === '/api/settings') {
      const auth = authenticate(req);
      if (!auth) return sendJson(res, 401, { error: 'unauthorized' });
      if (method === 'GET') {
        const settings = sanitizeSettings(await adapter.getSettings());
        return sendJson(res, 200, { ok: true, settings, csrfToken: auth.csrf });
      }
      if (method === 'POST') {
        if (!tokenMatches(req.headers['x-csrf-token'], auth.csrf)) {
          return sendJson(res, 403, { error: 'csrf token required' });
        }
        const body = await readJson(req);
        const result = validateSettingsPatch(body?.patch ?? body);
        if (!result.ok) {
          return sendJson(res, 400, { error: 'invalid patch', errors: result.errors });
        }
        const applied = await adapter.updateSettings(result.patch, { via: 'dashboard' });
        if (applied && applied.ok === false) {
          return sendJson(res, 400, {
            error: 'adapter rejected patch',
            errors: [redactSafe(applied.error ?? 'rejected', 1000)]
          });
        }
        const settings = sanitizeSettings(await adapter.getSettings());
        return sendJson(res, 200, { ok: true, settings, csrfToken: auth.csrf });
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    if (path === '/api/logs') {
      const auth = authenticate(req);
      if (!auth) return sendJson(res, 401, { error: 'unauthorized' });
      if (method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      if (typeof adapter.getLogs !== 'function') {
        return sendJson(res, 200, { ok: true, logs: [] });
      }
      const nRaw = Number.parseInt(url.searchParams.get('n') ?? '', 10);
      const n = Number.isFinite(nRaw)
        ? Math.min(200, Math.max(1, nRaw)) : 100;
      const levelRaw = url.searchParams.get('level');
      const level = LOG_LEVELS.includes(levelRaw) ? levelRaw : null;
      const raw = await adapter.getLogs({ n, level });
      return sendJson(res, 200, {
        ok: true, logs: sanitizeLogs(raw, { n, level })
      });
    }

    if (path === '/api/action') {
      const auth = authenticate(req);
      if (!auth) return sendJson(res, 401, { error: 'unauthorized' });
      if (method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      if (!tokenMatches(req.headers['x-csrf-token'], auth.csrf)) {
        return sendJson(res, 403, { error: 'csrf token required' });
      }
      const body = await readJson(req);
      const result = validateAction(body);
      if (!result.ok) {
        return sendJson(res, 400, { error: 'invalid action', errors: result.errors });
      }
      if (typeof adapter.performAction !== 'function') {
        return sendJson(res, 501, {
          error: 'actions are not available on this server yet'
        });
      }
      let applied;
      try {
        // Params may carry an addBot token: never log them.
        applied = await adapter.performAction(
          result.action, result.params, { via: 'dashboard' });
      } catch (e) {
        logger.error?.('dashboard action failed', result.action);
        return sendJson(res, 500, { error: 'action failed' });
      }
      if (applied && applied.ok === false) {
        return sendJson(res, 400, {
          error: 'action rejected',
          errors: [redactSafe(applied.error ?? 'rejected', 1000)]
        });
      }
      const data = applied && typeof applied === 'object'
        && 'data' in applied ? applied.data : applied;
      return sendJson(res, 200, {
        ok: true, action: result.action,
        data: result.action === 'takeoverFeed'
          ? sanitizeTakeoverFeed(data)
          : result.action === 'liveFeed'
            ? sanitizeLiveFeed(data)
            : result.action === 'mentionSearch'
              ? sanitizeMentionSearch(data)
              : sanitizeActionData(data ?? null)
      });
    }

    return sendJson(res, 404, { error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) {
        sendJson(res, e.status ?? 500,
          { error: e.status ? e.message : 'internal error' });
      } else res.end();
      if (!e.status) logger.error?.('dashboard', redactSafe(e.message));
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const address = server.address();
        logger.info?.(`dashboard on http://${host}:${address.port} (token auth)`);
        resolve(address);
      });
    }),
    close: () => new Promise((resolve) => {
      sessions.clear();
      server.close(() => resolve());
      server.closeAllConnections?.();
    })
  };
}

// Env entry point for the coordinator. Returns null (dashboard off)
// unless DASHBOARD_TOKEN is set to something usable.
export function startDashboard({ env = process.env, adapter, logger = console } = {}) {
  const token = String(env.DASHBOARD_TOKEN ?? '').trim();
  if (!token) {
    logger.info?.('dashboard off (set DASHBOARD_TOKEN to enable)');
    return null;
  }
  if (token.length < 12) {
    logger.warn?.('dashboard off: DASHBOARD_TOKEN is too short (min 12 chars)');
    return null;
  }
  const portRaw = env.DASHBOARD_PORT ?? env.PORT ?? 3000;
  const port = Number.parseInt(portRaw, 10);
  const dashboard = createDashboard({
    token,
    adapter,
    port: Number.isFinite(port) && port >= 0 && port <= 65535 ? port : 3000,
    host: env.DASHBOARD_HOST || '0.0.0.0',
    secureCookie: env.DASHBOARD_SECURE_COOKIE === '1',
    logger
  });
  dashboard.listen().catch((e) =>
    logger.error?.('dashboard failed to start', redactSafe(e.message)));
  return dashboard;
}
