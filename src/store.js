import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, log } from './core.js';
import { cleanLabel, uniqueLabel } from './util.js';
import { normalizePersonality } from './personality.js';
import { normalizeVoiceProfile } from './voice-profile.js';
import { recoverFileFromBackups } from './backup.js';
import { normalizeSchedule } from './schedule.js';

// Real Discord identity (username / global display name / per-guild
// nicknames) is captured from Discord itself — see army.js
// refreshBotIdentity — so wake matching works on the name people
// actually see ("Xo hi") without anyone running !rename first.
// wakeNames are derived from these fields at read time, not stored.
const cleanName = (v) =>
  (typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : null);

// { guildId: nickname } — drop non-objects, blank keys/values.
export function normalizeNicknamesByGuild(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [guildId, nickname] of Object.entries(raw)) {
    const gid = String(guildId).trim();
    const nick = cleanName(nickname);
    if (gid && nick) out[gid] = nick;
  }
  return out;
}

// Stored voice override: canonical partial object, or null when
// unset/reset/garbage (null = seeded voice identity).
export function normalizeStoredVoice(raw, rec = null) {
  if (raw === null || raw === undefined) return null;
  const voice = normalizeVoiceProfile(raw, rec);
  return Object.keys(voice).length ? voice : null;
}

const DIR = path.resolve(config.dataDir);
fs.mkdirSync(DIR, { recursive: true });

const key = config.tokensKey ? crypto.createHash('sha256').update(config.tokensKey).digest() : null;

export const seal = (obj) => {
  const json = JSON.stringify(obj);
  if (!key) return json;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(json), c.final()]);
  return `enc:v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${body.toString('base64')}`;
};

export const unseal = (raw) => {
  if (!raw.startsWith('enc:v1:')) return JSON.parse(raw);
  if (!key) throw new Error('store encrypted but TOKENS_KEY missing');
  const [, , iv, tag, body] = raw.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString());
};

// Corrupt-file recoveries that happened during load, for the
// coordinator to drain on boot into health alerts (alerts state
// lives in state.json, which may itself be the recovered file,
// so store.js cannot raise the alert directly). Entries carry
// names/ids only — never file contents.
export const storeRecoveryEvents = [];
export const drainStoreRecoveryEvents = () =>
  storeRecoveryEvents.splice(0, storeRecoveryEvents.length);

export const storeDir = () => DIR;
export const storeFilePath = (name) =>
  path.join(DIR, path.basename(String(name)));

// Raw sealed-blob access for backups: bytes in/out exactly as on
// disk, no decrypt, no parse, no logging of contents.
export function readRawStore(name) {
  const f = storeFilePath(name);
  return fs.existsSync(f) ? fs.readFileSync(f) : null;
}

export function writeRawStoreAtomic(name, raw) {
  fs.mkdirSync(DIR, { recursive: true });
  const f = storeFilePath(name);
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, raw, { mode: 0o600 });
  fs.renameSync(tmp, f);
}

export function loadJson(name, fallback) {
  const f = path.join(DIR, name);
  if (!fs.existsSync(f)) return fallback;
  try { return { ...fallback, ...unseal(fs.readFileSync(f, 'utf8')) }; }
  catch (e) {
    // Corrupt state auto-fallback (v3.2.0): newest readable backup
    // of this exact file wins; the corrupt original is preserved
    // aside by recoverFileFromBackups. Raw-byte copy — an
    // encrypted tokens.json stays encrypted throughout.
    try {
      const recovered = recoverFileFromBackups({
        dataDir: DIR, name, unseal, logger: log
      });
      if (recovered) {
        storeRecoveryEvents.push({
          kind: 'state-corrupt', subject: path.basename(String(name)),
          detail: `restored from backup ${recovered.backupId}`,
          backupId: recovered.backupId, at: Date.now()
        });
        return { ...fallback, ...recovered.value };
      }
    } catch { /* fall through to the preserve-and-start-empty path */ }
    // Never let the next save overwrite a store we failed to read
    // (corrupt file, wrong TOKENS_KEY...). Move it aside first so the
    // tokens in it are recoverable by hand.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${f}.corrupt-${stamp}`;
    try {
      fs.renameSync(f, backup);
      log.error(`store ${name} unreadable (${e.message}) — backed up to ${path.basename(backup)}, starting empty`);
    } catch (renameError) {
      log.error(`store ${name} unreadable (${e.message}) and backup failed (${renameError.message}) — refusing to overwrite it`);
      throw e;
    }
    return fallback;
  }
}

export function saveJson(name, value) {
  fs.mkdirSync(DIR, { recursive: true });
  const f = path.join(DIR, name);
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, seal(value), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

let state = loadJson('tokens.json', { bots: [] });
state.bots ??= [];
// Older records stored pitch as a string; normalize on load.
// displayName/aliases arrived with real renaming (v2.1.0).
for (const b of state.bots) {
  if (b.pitch !== undefined) b.pitch = Number(b.pitch) || 1;
  b.displayName ??= null;
  if (!Array.isArray(b.aliases)) b.aliases = [];
  // Alive presence (v2.3.0): pinned status, sleep window/override,
  // and the original avatar so !pfp reset can restore it.
  b.presencePin ??= null;
  b.sleepWindow ??= null;
  b.sleepOverride ??= null;
  b.originalAvatarUrl ??= null;
  b.originalAvatarCaptured ??= false;
  b.customAvatarUrl ??= null;
  b.membersLimited = Boolean(b.membersLimited);
  // limited = no Message Content intent at last spawn; mother
  // drives guild wake/chat for these. Cleared on a full-intent
  // spawn (army.js writes both flags from the successful tier).
  b.limited = Boolean(b.limited);
  // Personality override (v2.8.0): null = seeded archetype from id;
  // !personality writes a partial override here. Rename-safe.
  const personality = normalizePersonality(b.personality, b);
  b.personality = Object.keys(personality).length ? personality : null;
  // Discord identity + voice override (v3.1): captured identity so
  // wake-by-real-name works; voice null = seeded profile.
  b.discordUsername = cleanName(b.discordUsername);
  b.discordDisplayName = cleanName(b.discordDisplayName);
  b.nicknamesByGuild = normalizeNicknamesByGuild(b.nicknamesByGuild);
  b.voice = normalizeStoredVoice(b.voice, b);
  if (b.voice?.pitch !== undefined) b.pitch = b.voice.pitch;
  // Per-bot on-duty schedule (v3.2.0): null = always on duty.
  // Garbage/hand-edited values normalize back to null.
  b.schedule = normalizeSchedule(b.schedule ?? null);
  // Bring-your-own bots (v3.7.5): scopeGuildId pins the bot to
  // one server (null = global pool); addedBy is who supplied it.
  b.scopeGuildId = /^\d{5,25}$/.test(String(b.scopeGuildId ?? ''))
    ? String(b.scopeGuildId) : null;
  b.addedBy = /^\d{5,25}$/.test(String(b.addedBy ?? ''))
    ? String(b.addedBy) : null;
}
const save = () => saveJson('tokens.json', state);

export const store = {
  all: () => state.bots,
  enabled: () => state.bots.filter((b) => b.enabled),
  // Resolve by label, then old label (alias), then display name,
  // then real Discord identity (username / global name / any guild
  // nickname) — so commands keep working after a rename and also
  // answer to the name people see in Discord ("xo").
  get: (label) => {
    const wanted = String(label).toLowerCase();
    const is = (v) => v && String(v).toLowerCase() === wanted;
    return state.bots.find((b) => b.label.toLowerCase() === wanted)
      ?? state.bots.find((b) => (b.aliases ?? []).some(is))
      ?? state.bots.find((b) => is(b.displayName))
      ?? state.bots.find((b) => is(b.discordUsername) || is(b.discordDisplayName))
      ?? state.bots.find((b) => Object.values(b.nicknamesByGuild ?? {}).some(is));
  },
  byId: (id) => state.bots.find((b) => b.id === id),
  byDiscordId: (discordId) => (discordId
    ? state.bots.find((b) => b.discordId && String(b.discordId) === String(discordId))
    : undefined),
  has: (token) => state.bots.some((b) => b.token === token),

  add({ token, label, scopeGuildId = null, addedBy = null }) {
    if (this.has(token)) throw new Error('token already in pool');
    const rec = {
      id: `b${crypto.randomBytes(5).toString('hex')}`,
      token,
      label: uniqueLabel(cleanLabel(label) || `bot${state.bots.length + 1}`,
        state.bots.map((b) => b.label)),
      displayName: null, aliases: [],
      presencePin: null, sleepWindow: null, sleepOverride: null,
      originalAvatarUrl: null, originalAvatarCaptured: false,
      customAvatarUrl: null, membersLimited: false, personality: null,
      enabled: true, follow: false, listener: false, limited: false,
      pitch: Number((0.92 + Math.random() * 0.2).toFixed(2)),
      // Filled in from Discord on spawn (army.refreshBotIdentity);
      // voice null = seeded voice profile until owner overrides.
      discordUsername: null, discordDisplayName: null,
      nicknamesByGuild: {}, voice: null, schedule: null,
      discordId: null, lastError: null,
      scopeGuildId: /^\d{5,25}$/.test(String(scopeGuildId ?? ''))
        ? String(scopeGuildId) : null,
      addedBy: /^\d{5,25}$/.test(String(addedBy ?? ''))
        ? String(addedBy) : null
    };
    state.bots.push(rec); save(); return rec;
  },

  update(id, patch) {
    const rec = this.byId(id);
    if (rec) {
      const next = { ...patch };
      if (next.label !== undefined) {
        next.label = uniqueLabel(next.label,
          state.bots.filter((b) => b.id !== id).map((b) => b.label));
      }
      if (next.pitch !== undefined) next.pitch = Number(next.pitch) || rec.pitch || 1;
      if (next.personality !== undefined) {
        const personality = normalizePersonality(next.personality, rec);
        next.personality = Object.keys(personality).length ? personality : null;
      }
      if (next.discordUsername !== undefined) {
        next.discordUsername = cleanName(next.discordUsername);
      }
      if (next.discordDisplayName !== undefined) {
        next.discordDisplayName = cleanName(next.discordDisplayName);
      }
      if (next.nicknamesByGuild !== undefined) {
        next.nicknamesByGuild = normalizeNicknamesByGuild(next.nicknamesByGuild);
      }
      if (next.schedule !== undefined) {
        next.schedule = normalizeSchedule(next.schedule ?? null);
      }
      if (next.voice !== undefined) {
        next.voice = normalizeStoredVoice(next.voice, rec);
        // Keep the legacy pitch field in sync: voice.pitch wins
        // when a voice override carries one.
        if (next.voice?.pitch !== undefined && next.pitch === undefined) {
          next.pitch = next.voice.pitch;
        }
      } else if (next.pitch !== undefined && rec.voice?.pitch !== undefined) {
        // Legacy pitch write: mirror into the stored voice so the
        // voice profile (which prefers voice.pitch) agrees.
        next.voice = { ...rec.voice, pitch: next.pitch };
      }
      Object.assign(rec, next); save();
    }
    return rec;
  },

  remove(id) { state.bots = state.bots.filter((b) => b.id !== id); save(); },

  importBootstrap(list) {
    let n = 0;
    for (const entry of list) {
      const i = entry.indexOf(':');
      const label = i > -1 ? entry.slice(0, i) : null;
      const token = (i > -1 ? entry.slice(i + 1) : entry).trim();
      if (!token || this.has(token)) continue;
      try { this.add({ token, label }); n++; } catch { /* dup */ }
    }
    if (n) log.info(`imported ${n} token(s)`);
    return n;
  }
};
