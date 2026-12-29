// Web dashboard — node:http only, no new dependencies.
//
// OFF unless DASHBOARD_TOKEN is set (min 12 chars). When on, it
// serves a clean minimal dark single page mirroring the /config
// panel categories (panel.js CATEGORIES) plus a JSON API, reading
// and writing through an injected settings adapter so this module
// never touches state/store directly:
//
//   adapter = {
//     getSettings(): snapshot | Promise<snapshot>,
//     updateSettings(patch, meta): any | Promise<any>
//       // apply an already-validated patch; throw or return
//       // { ok: false, error } to reject. meta = { via: 'dashboard' }
//   }
//
// Snapshot / patch shape (allowlisted — anything else the adapter
// returns is dropped before it can reach a response, so bot tokens
// in a raw store record can never leak through here):
//   {
//     global:     { presenceEnabled, sleepEnabled, interactDefault,
//                   chatSpeed, scheduleForceOff },
//     automation: { autoMode, revival, banterScale, activeHours },
//     systems:    { activity, events, converse, advanced, realism,
//                   content, retention, voiceLife, slangLearning,
//                   progression, engine },        // booleans
//     channels:   { [channelId]: { interact, reply, react, autoChat,
//                   vibe, speed, repeatEnabled, repeatRate,
//                   reactRate, banterScale, revival, speakReplies } },
//     guilds:     { [guildId]: { welcome: { enabled, channelId },
//                   channelAccess: { mode, text: [], voice: [] } } },
//     bots:       [{ id, label, displayName, enabled, listener,
//                   schedule, pitch, online, asleep }],
//     groups:     [{ name, leaderId, memberIds, settings: {...} }],
//     presets:    [name, ...],                    // read-only
//     status:     { online, total, inVoice, ... } // read-only summary
//   }
// Writable: global, automation, systems, channels, guilds, bots
// (bots: enabled/listener/schedule/pitch only, addressed by id;
// schedule is a canonical string 'always'|'off'|'18:00-02:00'|null).
// groups/presets/status are read-only; patches naming them, or any
// unknown field, are rejected whole (400) — nothing half-applies.
//
// Auth: Authorization: Bearer <DASHBOARD_TOKEN>, or POST /login
// { token } -> HttpOnly SameSite=Strict session cookie. Token
// comparison is constant-time (SHA-256 digests + timingSafeEqual).
// Every write also needs the CSRF token handed out by
// GET /api/settings (header x-csrf-token). Login attempts are
// rate-limited per IP. No static files are served at all, so there
// is no directory traversal surface; unknown routes 404.
//
// Env: DASHBOARD_TOKEN (enables), PORT (Railway; default 3000),
// DASHBOARD_PORT (override when PORT is taken by the health
// server), DASHBOARD_HOST (default 0.0.0.0),
// DASHBOARD_SECURE_COOKIE=1 (force Secure cookie behind a proxy
// that does not forward x-forwarded-proto).
// GET /health is unauthenticated and returns only { ok: true }, so
// the dashboard can own PORT on Railway in place of core.js
// startHealth if the coordinator prefers one server.

import http from 'node:http';
import crypto from 'node:crypto';
import { formatSchedule, validateSchedule } from './schedule.js';

// Mirrors panel.js CATEGORIES (kept as data here so the dashboard
// does not import the whole panel module).
export const DASHBOARD_CATEGORIES = Object.freeze([
  ['chat', 'Chat', 'interact, banter, vibe, speed, repeat'],
  ['channels', 'Channels', 'allowlist: where bots may act'],
  ['voice', 'Voice', 'autojoin, join-to-create, ears'],
  ['personality', 'Personality', 'archetypes, traits, TTS voices, slang'],
  ['activity', 'Activity', 'interventions, events, chaos hour'],
  ['progression', 'Progression', 'xp, levels, onboarding'],
  ['systems', 'Systems', 'kill switches + analytics'],
  ['presence', 'Presence', 'statuses + sleep schedule'],
  ['welcome', 'Welcome', 'welcome squad channel + toggle'],
  ['pack', 'Pack & Games', 'running sessions, stop controls'],
  ['automation', 'Automation', 'auto mode, active hours, revival'],
  ['groups', 'Groups', 'squads: leader, channels, automation'],
  ['presets', 'Presets', 'one-tap bundles + your saved presets'],
  ['pool', 'Pool', 'army status summary']
]);

export const SYSTEM_KEYS = Object.freeze([
  'activity', 'events', 'converse', 'advanced', 'realism', 'content',
  'retention', 'voiceLife', 'slangLearning', 'progression', 'engine'
]);

const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60_000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 10 * 60_000;
const SECRET_KEY_RE = /token|secret|password|passwd|api[-_]?key|auth|credential|private/i;
const DISCORD_ID_RE = /^\d{5,25}$/;
const BOT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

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
  if (!Array.isArray(v) || v.length > 100) return { ok: false };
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

export const SETTINGS_SCHEMA = Object.freeze({
  global: Object.freeze({
    presenceEnabled: vBool, sleepEnabled: vBool,
    interactDefault: vBool, scheduleForceOff: vBool,
    chatSpeed: vSpeed(false)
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
    repeatEnabled: vBool, repeatRate: vNum(0, 1),
    reactRate: vNum(0.02, 1), banterScale: vNum(0.25, 4),
    revival: vBool, speakReplies: vBool
  }),
  bot: Object.freeze({
    enabled: vBool, listener: vBool, schedule: vSchedule,
    pitch: vNum(0.5, 2)
  })
});

const WRITABLE_SECTIONS = new Set(
  ['global', 'automation', 'systems', 'channels', 'guilds', 'bots']);
const READONLY_SECTIONS = new Set(['groups', 'presets', 'status', 'categories']);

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
    if (name === 'global' || name === 'automation' || name === 'systems') {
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
          if (key === 'welcome') {
            const welcome = section(`guilds.${id}.welcome`, {
              enabled: vBool, channelId: vChannelIdOrNull
            }, v);
            if (welcome) out.welcome = welcome;
          } else if (key === 'channelAccess') {
            const access = section(`guilds.${id}.channelAccess`, {
              mode: vEnum(['all', 'allowlist']), text: vIdList, voice: vIdList
            }, v);
            if (access) out.channelAccess = access;
          } else {
            errors.push(`guilds.${id}.${key} is not a dashboard setting`);
          }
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

export function sanitizeSettings(raw) {
  const src = isObj(raw) ? raw : {};
  const out = {
    categories: DASHBOARD_CATEGORIES.map(([id, label, description]) =>
      ({ id, label, description })),
    global: sanitizeSection(SETTINGS_SCHEMA.global, src.global),
    automation: sanitizeSection(SETTINGS_SCHEMA.automation, src.automation),
    systems: sanitizeSection(SETTINGS_SCHEMA.systems, src.systems),
    channels: {},
    guilds: {},
    bots: [],
    groups: [],
    presets: [],
    status: sanitizeStatus(src.status)
  };
  if (isObj(src.channels)) {
    for (const [id, channel] of Object.entries(src.channels).slice(0, 200)) {
      if (!DISCORD_ID_RE.test(id)) continue;
      out.channels[id] = sanitizeSection(SETTINGS_SCHEMA.channel, channel);
    }
  }
  if (isObj(src.guilds)) {
    for (const [id, guild] of Object.entries(src.guilds).slice(0, 50)) {
      if (!DISCORD_ID_RE.test(id) || !isObj(guild)) continue;
      const clean = {};
      if (isObj(guild.welcome)) {
        clean.welcome = sanitizeSection(
          { enabled: vBool, channelId: vChannelIdOrNull }, guild.welcome);
      }
      if (isObj(guild.channelAccess)) {
        clean.channelAccess = sanitizeSection({
          mode: vEnum(['all', 'allowlist']), text: vIdList, voice: vIdList
        }, guild.channelAccess);
      }
      out.guilds[id] = clean;
    }
  }
  if (Array.isArray(src.bots)) {
    for (const bot of src.bots.slice(0, 100)) {
      if (!isObj(bot) || !BOT_ID_RE.test(String(bot.id ?? ''))) continue;
      const clean = {
        id: String(bot.id),
        label: cleanString(bot.label) ?? String(bot.id),
        displayName: cleanString(bot.displayName),
        enabled: bot.enabled !== false,
        listener: Boolean(bot.listener),
        // Schedule may arrive as stored object or canonical string.
        schedule: bot.schedule == null ? null
          : formatSchedule(bot.schedule),
        pitch: Number.isFinite(Number(bot.pitch))
          ? Math.min(2, Math.max(0.5, Number(bot.pitch))) : null,
        online: Boolean(bot.online),
        asleep: Boolean(bot.asleep)
      };
      out.bots.push(clean);
    }
  }
  const groupList = Array.isArray(src.groups)
    ? src.groups
    : isObj(src.groups) ? Object.values(src.groups) : [];
  for (const group of groupList.slice(0, 50)) {
    if (!isObj(group)) continue;
    const settings = isObj(group.settings) ? group.settings : {};
    out.groups.push({
      name: cleanString(group.name) ?? 'group',
      leaderId: BOT_ID_RE.test(String(group.leaderId ?? ''))
        ? String(group.leaderId) : null,
      memberIds: (Array.isArray(group.memberIds) ? group.memberIds : [])
        .map(String).filter((id) => BOT_ID_RE.test(id)).slice(0, 100),
      settings: {
        vibe: ['chill', 'normal', 'chaotic'].includes(settings.vibe)
          ? settings.vibe : null,
        niche: cleanString(settings.niche, 40),
        sleepExempt: Boolean(settings.sleepExempt)
      }
    });
  }
  if (Array.isArray(src.presets)) {
    out.presets = src.presets.map((p) => cleanString(
      typeof p === 'string' ? p : p?.name, 60)).filter(Boolean).slice(0, 100);
  }
  return out;
}

// In-memory adapter: tests + coordinator smoke checks. Deep-merges
// validated patches the same way the real adapter is expected to.
export function createMemoryAdapter(initial = {}) {
  let state = structuredClone(isObj(initial) ? initial : {});
  return {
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
          if (bot) Object.assign(bot, entry);
          else state.bots.push({ ...entry });
        }
      }
      return { ok: true };
    },
    // Test/inspection hook; not part of the adapter contract.
    _state: () => structuredClone(state)
  };
}

// --- single-page UI ---------------------------------------------------
// Inline, no external assets. Client JS builds DOM with textContent
// only (bot labels / preset names can never inject markup).

function pageHtml(nonce) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>jarvis-army dashboard</title>'
    + '<style nonce="' + nonce + '">'
    + ':root{color-scheme:dark;--bg:#0b0d10;--panel:#14181d;--line:#232a32;'
    + '--text:#e8ecf1;--muted:#93a1b0;--accent:#7ee2a8;--bad:#ff8a8a}'
    + '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);'
    + 'font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}'
    + 'header{display:flex;gap:16px;align-items:center;padding:16px 20px;'
    + 'border-bottom:1px solid var(--line)}header h1{font-size:17px;margin:0;'
    + 'font-weight:650;letter-spacing:.01em}#statusline{color:var(--muted);'
    + 'font-size:13px;flex:1}button{background:#1b2129;color:var(--text);'
    + 'border:1px solid var(--line);border-radius:8px;padding:7px 12px;'
    + 'cursor:pointer;font:inherit;font-size:14px}button:hover{border-color:#39434f}'
    + 'button.on{color:var(--accent);border-color:#2c4a38}'
    + 'input,select{background:#0f1216;color:var(--text);border:1px solid var(--line);'
    + 'border-radius:8px;padding:7px 10px;font:inherit;font-size:14px}'
    + '.layout{display:grid;grid-template-columns:190px 1fr;min-height:calc(100vh - 57px)}'
    + 'nav{border-right:1px solid var(--line);padding:14px 10px;display:flex;'
    + 'flex-direction:column;gap:2px}nav button{text-align:left;border:0;'
    + 'background:none;color:var(--muted);padding:8px 10px;border-radius:8px}'
    + 'nav button.active{background:var(--panel);color:var(--text)}'
    + 'main{padding:20px;max-width:880px}section{display:none}'
    + 'section.active{display:block}h2{font-size:16px;margin:0 0 4px}'
    + '.sub{color:var(--muted);font-size:13px;margin:0 0 16px}'
    + '.row{display:flex;gap:12px;align-items:center;justify-content:space-between;'
    + 'padding:11px 14px;background:var(--panel);border:1px solid var(--line);'
    + 'border-radius:10px;margin-bottom:8px}.row .label{font-weight:550}'
    + '.row .hint{color:var(--muted);font-size:13px}'
    + 'table{width:100%;border-collapse:collapse;background:var(--panel);'
    + 'border:1px solid var(--line);border-radius:10px;overflow:hidden}'
    + 'th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);'
    + 'font-size:14px}th{color:var(--muted);font-weight:550;font-size:12px;'
    + 'text-transform:uppercase;letter-spacing:.06em}'
    + '.logintitle{font-size:17px;margin:0}'
    + '#login{max-width:360px;margin:12vh auto;padding:24px;background:var(--panel);'
    + 'border:1px solid var(--line);border-radius:14px}#login input{width:100%;'
    + 'margin:12px 0}#login button{width:100%}#err{color:var(--bad);font-size:13px;'
    + 'min-height:18px}#toast{position:fixed;bottom:18px;right:18px;background:#1b2129;'
    + 'border:1px solid var(--line);border-radius:10px;padding:10px 14px;display:none}'
    + '@media(max-width:700px){.layout{grid-template-columns:1fr}'
    + 'nav{flex-direction:row;flex-wrap:wrap;border-right:0;'
    + 'border-bottom:1px solid var(--line)}}'
    + '</style></head><body>'
    + '<div id="login" hidden><h1 class="logintitle">jarvis-army</h1>'
    + '<p class="sub">Dashboard token required.</p>'
    + '<input id="token" type="password" autocomplete="current-password" '
    + 'placeholder="DASHBOARD_TOKEN"><div id="err"></div>'
    + '<button id="loginbtn">Open dashboard</button></div>'
    + '<div id="app" hidden><header><h1>jarvis-army</h1>'
    + '<span id="statusline"></span><button id="logout">Log out</button></header>'
    + '<div class="layout"><nav id="nav"></nav><main id="main"></main></div></div>'
    + '<div id="toast"></div>'
    + '<script nonce="' + nonce + '">' + CLIENT_JS + '</' + 'script>'
    + '</body></html>';
}

const CLIENT_JS = `
var S = null, CSRF = null, PAGE = 'pool';
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function toast(msg) {
  var t = document.getElementById('toast');
  t.textContent = msg; t.style.display = 'block';
  setTimeout(function () { t.style.display = 'none'; }, 2600);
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
  });
}
function save(patch) {
  return api('/api/settings', {
    method: 'POST', body: JSON.stringify({ patch: patch })
  }).then(function (r) {
    if (r.status === 200) {
      S = r.body.settings; CSRF = r.body.csrfToken || CSRF;
      toast('saved'); render();
    } else {
      toast('not saved: ' + ((r.body.errors || [r.body.error || r.status]).join(', ')));
    }
  });
}
function toggle(label, hint, value, onChange) {
  var row = el('div', 'row');
  var left = el('div');
  left.appendChild(el('div', 'label', label));
  if (hint) left.appendChild(el('div', 'hint', hint));
  var btn = el('button', value ? 'on' : '', value ? 'On' : 'Off');
  btn.onclick = function () { onChange(!value); };
  row.appendChild(left); row.appendChild(btn);
  return row;
}
function section(id, title, sub) {
  var s = el('section', id === PAGE ? 'active' : '');
  s.id = 'page-' + id;
  s.appendChild(el('h2', '', title));
  s.appendChild(el('p', 'sub', sub || ''));
  return s;
}
function botPatch(id, fields) {
  var entry = { id: id };
  Object.assign(entry, fields);
  return save({ bots: [entry] });
}
function botsTable(mode) {
  var table = el('table');
  var head = el('tr');
  var cols = mode === 'voice'
    ? ['Bot', 'Online', 'Ears (!listen)']
    : ['Bot', 'Online', 'Schedule (always | off | 18-2)', ''];
  cols.forEach(function (c) { head.appendChild(el('th', '', c)); });
  table.appendChild(head);
  (S.bots || []).forEach(function (bot) {
    var tr = el('tr');
    tr.appendChild(el('td', '', bot.displayName || bot.label));
    tr.appendChild(el('td', '', bot.online ? (bot.asleep ? 'asleep' : 'awake') : 'offline'));
    if (mode === 'voice') {
      var td = el('td');
      var btn = el('button', bot.listener ? 'on' : '', bot.listener ? 'On' : 'Off');
      btn.onclick = function () { botPatch(bot.id, { listener: !bot.listener }); };
      td.appendChild(btn); tr.appendChild(td);
    } else {
      var td2 = el('td');
      var input = el('input');
      input.value = bot.schedule || 'always';
      input.size = 16;
      td2.appendChild(input); tr.appendChild(td2);
      var td3 = el('td');
      var saveBtn = el('button', '', 'Save');
      saveBtn.onclick = function () {
        botPatch(bot.id, { schedule: input.value.trim() || 'always' });
      };
      td3.appendChild(saveBtn); tr.appendChild(td3);
    }
    table.appendChild(tr);
  });
  if (!(S.bots || []).length) {
    var tr2 = el('tr');
    var td4 = el('td', '', 'no bots in pool');
    td4.colSpan = cols.length; tr2.appendChild(td4); table.appendChild(tr2);
  }
  return table;
}
function render() {
  var nav = document.getElementById('nav');
  nav.textContent = '';
  S.categories.forEach(function (cat) {
    var b = el('button', cat.id === PAGE ? 'active' : '', cat.label);
    b.title = cat.description;
    b.onclick = function () { PAGE = cat.id; render(); };
    nav.appendChild(b);
  });
  var st = S.status || {};
  document.getElementById('statusline').textContent =
    (st.online != null ? st.online + '/' + (st.total != null ? st.total : '?')
      + ' bots online' : '')
    + (st.inVoice != null ? ' · ' + st.inVoice + ' in voice' : '')
    + (st.ears ? ' · ears: ' + st.ears : '');
  var main = document.getElementById('main');
  main.textContent = '';
  var g = S.global || {}, a = S.automation || {};

  var pool = section('pool', 'Pool', 'army status summary');
  Object.keys(st).forEach(function (k) {
    var row = el('div', 'row');
    row.appendChild(el('span', 'label', k));
    row.appendChild(el('span', '', String(st[k])));
    pool.appendChild(row);
  });
  if (!Object.keys(st).length) pool.appendChild(el('p', 'sub', 'no status reported'));
  main.appendChild(pool);

  var chat = section('chat', 'Chat', 'global defaults + per-channel settings');
  chat.appendChild(toggle('Interaction default',
    'people can wake bots in new channels', g.interactDefault !== false,
    function (v) { save({ global: { interactDefault: v } }); }));
  Object.keys(S.channels || {}).forEach(function (id) {
    var c = S.channels[id];
    var row = el('div', 'row');
    row.appendChild(el('span', 'label', '#' + id));
    var controls = el('span');
    [['interact', 'Interact'], ['reply', 'Ambient'], ['react', 'React'],
     ['speakReplies', 'Speak'], ['revival', 'Revival']].forEach(function (pair) {
      var b = el('button', c[pair[0]] ? 'on' : '', pair[1]);
      b.style.marginLeft = '6px';
      b.onclick = function () {
        var patch = { channels: {} };
        patch.channels[id] = {};
        patch.channels[id][pair[0]] = !c[pair[0]];
        save(patch);
      };
      controls.appendChild(b);
    });
    var vibe = el('select');
    ['chill', 'normal', 'chaotic'].forEach(function (v) {
      var o = el('option', '', v); o.value = v;
      if (c.vibe === v) o.selected = true;
      vibe.appendChild(o);
    });
    vibe.style.marginLeft = '6px';
    vibe.onchange = function () {
      var patch = { channels: {} };
      patch.channels[id] = { vibe: vibe.value };
      save(patch);
    };
    controls.appendChild(vibe);
    row.appendChild(controls);
    chat.appendChild(row);
  });
  main.appendChild(chat);

  var channels = section('channels', 'Channels',
    'allowlist: where bots may act (DMs always work)');
  Object.keys(S.guilds || {}).forEach(function (id) {
    var guild = S.guilds[id];
    var access = guild.channelAccess || { mode: 'all', text: [], voice: [] };
    var row = el('div', 'row');
    var left = el('div');
    left.appendChild(el('div', 'label', 'guild ' + id));
    left.appendChild(el('div', 'hint',
      'text: ' + (access.text || []).join(', ') + ' · voice: '
      + (access.voice || []).join(', ')));
    var mode = el('select');
    ['all', 'allowlist'].forEach(function (m) {
      var o = el('option', '', m); o.value = m;
      if (access.mode === m) o.selected = true;
      mode.appendChild(o);
    });
    mode.onchange = function () {
      var patch = { guilds: {} };
      patch.guilds[id] = { channelAccess: { mode: mode.value } };
      save(patch);
    };
    row.appendChild(left); row.appendChild(mode);
    channels.appendChild(row);
  });
  if (!Object.keys(S.guilds || {}).length) {
    channels.appendChild(el('p', 'sub', 'no guilds reported yet'));
  }
  main.appendChild(channels);

  var voice = section('voice', 'Voice',
    'ears per bot — needs AI_MODE=free + GROQ_API_KEY for STT, speak-only otherwise');
  voice.appendChild(botsTable('voice'));
  main.appendChild(voice);

  var presence = section('presence', 'Presence',
    'statuses + sleep schedule + per-bot schedules');
  presence.appendChild(toggle('Statuses', 'rotating presence',
    g.presenceEnabled !== false,
    function (v) { save({ global: { presenceEnabled: v } }); }));
  presence.appendChild(toggle('Sleep schedule', 'staggered windows + night watch',
    g.sleepEnabled !== false,
    function (v) { save({ global: { sleepEnabled: v } }); }));
  presence.appendChild(toggle('Force everybody off',
    'owner override: night-watch guard stands down even if all schedules are off',
    Boolean(g.scheduleForceOff),
    function (v) { save({ global: { scheduleForceOff: v } }); }));
  presence.appendChild(botsTable('schedule'));
  main.appendChild(presence);

  var automation = section('automation', 'Automation',
    'auto mode, active hours, revival');
  automation.appendChild(toggle('Auto mode', 'army runs itself',
    Boolean(a.autoMode),
    function (v) { save({ automation: { autoMode: v } }); }));
  automation.appendChild(toggle('Dead-chat revival', '', a.revival !== false,
    function (v) { save({ automation: { revival: v } }); }));
  main.appendChild(automation);

  var systems = section('systems', 'Systems', 'kill switches');
  Object.keys(S.systems || {}).forEach(function (key) {
    systems.appendChild(toggle(key, '', S.systems[key] !== false,
      function (v) {
        var patch = { systems: {} };
        patch.systems[key] = v;
        save(patch);
      }));
  });
  main.appendChild(systems);

  var welcome = section('welcome', 'Welcome', 'welcome squad per guild');
  Object.keys(S.guilds || {}).forEach(function (id) {
    var w = (S.guilds[id] || {}).welcome || {};
    welcome.appendChild(toggle('guild ' + id,
      w.channelId ? 'channel ' + w.channelId : 'system channel',
      w.enabled !== false, function (v) {
        var patch = { guilds: {} };
        patch.guilds[id] = { welcome: { enabled: v } };
        save(patch);
      }));
  });
  main.appendChild(welcome);

  var groups = section('groups', 'Groups', 'squads (read-only here)');
  (S.groups || []).forEach(function (group) {
    var row = el('div', 'row');
    row.appendChild(el('span', 'label', group.name));
    row.appendChild(el('span', 'hint',
      (group.memberIds || []).length + ' bot(s)'));
    groups.appendChild(row);
  });
  if (!(S.groups || []).length) groups.appendChild(el('p', 'sub', 'no groups'));
  main.appendChild(groups);

  var presets = section('presets', 'Presets', 'one-tap bundles (apply in /config)');
  (S.presets || []).forEach(function (name) {
    var row = el('div', 'row');
    row.appendChild(el('span', 'label', name));
    presets.appendChild(row);
  });
  if (!(S.presets || []).length) presets.appendChild(el('p', 'sub', 'none reported'));
  main.appendChild(presets);

  ['personality', 'activity', 'progression', 'pack'].forEach(function (id) {
    var cat = S.categories.filter(function (c) { return c.id === id; })[0];
    var s = section(id, cat ? cat.label : id, cat ? cat.description : '');
    s.appendChild(el('p', 'sub',
      'managed in the Discord /config panel for now'));
    main.appendChild(s);
  });
}
function showApp() {
  document.getElementById('login').hidden = true;
  document.getElementById('app').hidden = false;
  render();
}
function load() {
  return api('/api/settings').then(function (r) {
    if (r.status === 200) {
      S = r.body.settings; CSRF = r.body.csrfToken;
      showApp();
    } else {
      document.getElementById('login').hidden = false;
      document.getElementById('app').hidden = true;
    }
  });
}
document.getElementById('loginbtn').onclick = function () {
  var token = document.getElementById('token').value;
  api('/login', { method: 'POST', body: JSON.stringify({ token: token }) })
    .then(function (r) {
      if (r.status === 200) { CSRF = r.body.csrfToken; load(); }
      else {
        document.getElementById('err').textContent =
          r.status === 429 ? 'too many attempts — wait a bit'
            : 'wrong token';
      }
    });
};
document.getElementById('logout').onclick = function () {
  api('/logout', { method: 'POST', body: '{}' }).then(function () {
    S = null; CSRF = null;
    document.getElementById('app').hidden = true;
    document.getElementById('login').hidden = false;
  });
};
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
        + `img-src 'none'; base-uri 'none'; form-action 'none'; `
        + `frame-ancestors 'none'`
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

    if (path === '/') {
      if (method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      const nonce = crypto.randomBytes(16).toString('base64');
      securityHeaders(res, nonce);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(pageHtml(nonce));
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
            errors: [String(applied.error ?? 'rejected').slice(0, 200)]
          });
        }
        const settings = sanitizeSettings(await adapter.getSettings());
        return sendJson(res, 200, { ok: true, settings, csrfToken: auth.csrf });
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    return sendJson(res, 404, { error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) {
        sendJson(res, e.status ?? 500,
          { error: e.status ? e.message : 'internal error' });
      } else res.end();
      if (!e.status) logger.error?.('dashboard', e.message);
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
    logger.error?.('dashboard failed to start', e.message));
  return dashboard;
}
