import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, log } from './core.js';
import { cleanLabel, uniqueLabel } from './util.js';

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

export function loadJson(name, fallback) {
  const f = path.join(DIR, name);
  if (!fs.existsSync(f)) return fallback;
  try { return { ...fallback, ...unseal(fs.readFileSync(f, 'utf8')) }; }
  catch (e) {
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
  b.membersLimited ??= false;
}
const save = () => saveJson('tokens.json', state);

export const store = {
  all: () => state.bots,
  enabled: () => state.bots.filter((b) => b.enabled),
  // Resolve by label, then old label (alias), then display name —
  // so commands keep working after a rename.
  get: (label) => {
    const wanted = String(label).toLowerCase();
    return state.bots.find((b) => b.label.toLowerCase() === wanted)
      ?? state.bots.find((b) => (b.aliases ?? []).some((a) => String(a).toLowerCase() === wanted))
      ?? state.bots.find((b) => b.displayName && b.displayName.toLowerCase() === wanted);
  },
  byId: (id) => state.bots.find((b) => b.id === id),
  has: (token) => state.bots.some((b) => b.token === token),

  add({ token, label }) {
    if (this.has(token)) throw new Error('token already in pool');
    const rec = {
      id: `b${crypto.randomBytes(5).toString('hex')}`,
      token,
      label: uniqueLabel(cleanLabel(label) || `bot${state.bots.length + 1}`,
        state.bots.map((b) => b.label)),
      displayName: null, aliases: [],
      presencePin: null, sleepWindow: null, sleepOverride: null,
      originalAvatarUrl: null, originalAvatarCaptured: false,
      customAvatarUrl: null, membersLimited: false,
      enabled: true, follow: false, listener: false, limited: false,
      pitch: Number((0.92 + Math.random() * 0.2).toFixed(2)),
      discordId: null, lastError: null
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
