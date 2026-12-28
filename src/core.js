import http from 'node:http';
import { normalizeBaseUrl, parseEnvInt } from './util.js';

// dotenv is a real dependency in production; loading it optionally
// keeps the pure modules importable in tests without node_modules.
try { await import('dotenv/config'); } catch { /* env comes from the host */ }

const need = (k) => {
  const v = process.env[k];
  if (!v) { console.error(`[config] missing env: ${k}`); process.exit(1); }
  return v;
};

export const config = {
  motherToken: need('MOTHER_TOKEN'),
  ownerId: need('OWNER_ID'),
  llm: {
    baseUrl: normalizeBaseUrl(need('LLM_BASE_URL')),
    key: need('LLM_API_KEY'),
    model: need('LLM_MODEL')
  },
  stt: {
    baseUrl: normalizeBaseUrl(process.env.STT_BASE_URL || process.env.LLM_BASE_URL),
    key: process.env.STT_API_KEY || process.env.LLM_API_KEY,
    model: process.env.STT_MODEL || 'whisper-large-v3-turbo'
  },
  elevenLabs: process.env.ELEVENLABS_API_KEY || null,
  openai: process.env.OPENAI_API_KEY || null,
  tokensKey: process.env.TOKENS_KEY || null,
  bootstrap: (process.env.BOOTSTRAP_TOKENS || '').split(/[\n,|]+/).map((s) => s.trim()).filter(Boolean),
  prefix: process.env.PREFIX || '!',
  dataDir: process.env.DATA_DIR || './data',
  port: parseEnvInt(process.env.PORT, 8080, { min: 1, max: 65535 }),
  maxBots: parseEnvInt(process.env.MAX_BOTS, 40, { min: 1, max: 100 }),
  stagger: parseEnvInt(process.env.JOIN_STAGGER_MS, 1200, { min: 0, max: 60_000 }),
  grace: parseEnvInt(process.env.BOOT_GRACE_MS, 3000, { min: 0, max: 120_000 }),
  level: process.env.LOG_LEVEL || 'info',
  prod: process.env.NODE_ENV === 'production'
};

// Which TTS provider speak() will use — for !doctor, never the key.
export const ttsProvider = () =>
  config.elevenLabs ? 'elevenlabs' : config.openai ? 'openai' : 'google (free)';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const floor = LEVELS[config.level] ?? 2;
const REDACT = /\b[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}\b/g;

const emit = (lvl, args) => {
  if (LEVELS[lvl] > floor) return;
  const line = args.map((a) => (a instanceof Error ? a.stack : typeof a === 'object' ? JSON.stringify(a) : String(a)))
    .join(' ').replace(REDACT, '«token»');
  console[lvl === 'debug' ? 'log' : lvl](`${new Date().toISOString()} ${lvl.toUpperCase()} ${line}`);
};

export const log = {
  error: (...a) => emit('error', a), warn: (...a) => emit('warn', a),
  info: (...a) => emit('info', a), debug: (...a) => emit('debug', a)
};

if (!config.tokensKey && config.prod) log.warn('TOKENS_KEY unset — store will be plaintext');

let stats = () => ({ online: 0, total: 0, inVoice: 0 });
export const setStats = (fn) => { stats = fn; };

export function startHealth() {
  const srv = http.createServer((req, res) => {
    if (req.url !== '/health' && req.url !== '/') return res.writeHead(404).end('not found');
    const s = stats();
    const ok = s.online > 0 || s.total === 0;
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
      .end(JSON.stringify({ ok, uptime: Math.round(process.uptime()), ...s }));
  });
  srv.listen(config.port, '0.0.0.0', () => log.info(`health :${config.port}/health`));
  return srv;
}
