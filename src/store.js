import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, log } from './core.js';

const DIR = path.resolve(config.dataDir);
const TOKENS = path.join(DIR, 'tokens.json');
fs.mkdirSync(DIR, { recursive: true });

const key = config.tokensKey ? crypto.createHash('sha256').update(config.tokensKey).digest() : null;

const seal = (obj) => {
  const json = JSON.stringify(obj);
  if (!key) return json;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(json), c.final()]);
  return `enc:v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${body.toString('base64')}`;
};

const unseal = (raw) => {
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
  catch (e) { log.error(`store ${name} —`, e.message); return fallback; }
}

export function saveJson(name, value) {
  const f = path.join(DIR, name);
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, seal(value), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

let state = loadJson('tokens.json', { bots: [] });
state.bots ??= [];
const save = () => saveJson('tokens.json', state);

export const store = {
  all: () => state.bots,
  enabled: () => state.bots.filter((b) => b.enabled),
  get: (label) => state.bots.find((b) => b.label.toLowerCase() === String(label).toLowerCase()),
  byId: (id) => state.bots.find((b) => b.id === id),
  has: (token) => state.bots.some((b) => b.token === token),

  add({ token, label }) {
    if (this.has(token)) throw new Error('token already in pool');
    const rec = {
      id: `b${crypto.randomBytes(5).toString('hex')}`,
      token,
      label: label ? String(label).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32) : `bot${state.bots.length + 1}`,
      enabled: true, follow: false, listener: false,
      pitch: (0.92 + Math.random() * 0.2).toFixed(2),
      discordId: null, lastError: null
    };
    state.bots.push(rec); save(); return rec;
  },

  update(id, patch) {
    const rec = this.byId(id);
    if (rec) { Object.assign(rec, patch); save(); }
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