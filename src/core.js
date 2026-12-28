import http from 'node:http';
import { normalizeBaseUrl, parseEnvInt } from './util.js';
import { DEFAULT_SLEEP_TZ, normalizeTimeZone } from './presence.js';
import { describeStack, providersFromEnv } from './freestack.js';

// dotenv is a real dependency in production; loading it optionally
// keeps the pure modules importable in tests without node_modules.
try { await import('dotenv/config'); } catch { /* env comes from the host */ }

const need = (k) => {
  const v = process.env[k];
  if (!v) { console.error(`[config] missing env: ${k}`); process.exit(1); }
  return v;
};

// AI is OFF by default — full stop. The local slang brain
// (src/lines.js) is THE brain; it needs no key and costs nothing.
// AI only ever runs when the owner explicitly opts in with
// AI_MODE=free AND configures a (free-tier) provider via LLM_*.
// Even if LLM_* vars happen to be set, AI_MODE=off means zero AI
// calls. Same for STT ears. TTS is free Google unless the owner
// deliberately set a paid ElevenLabs/OpenAI key.
export const aiMode = String(process.env.AI_MODE ?? 'off').trim().toLowerCase() === 'free'
  ? 'free' : 'off';
// AI_MODE=free = a STACK of free providers (Groq/Gemini/OpenRouter/
// custom LLM_*), rotated under per-model daily budgets — see
// src/freestack.js. Just paste GROQ_API_KEY and/or GEMINI_API_KEY
// (etc.) and it works; generic LLM_* still works too.
const aiProviders = aiMode === 'free' ? providersFromEnv(process.env) : [];
const llm = aiProviders.length
  ? {
    provider: aiProviders[0].id, baseUrl: aiProviders[0].baseUrl,
    key: aiProviders[0].key, model: aiProviders[0].models[0].model
  }
  : null;
if (aiMode === 'free' && !llm) {
  console.warn('[config] AI_MODE=free but no free provider configured (set GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, or LLM_*) — using local slang brain');
}
const anyAiEnv = ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY',
  'LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'].some((k) => process.env[k]);
if (aiMode === 'off' && anyAiEnv) {
  console.info('[config] AI keys set but AI_MODE=off — no AI calls, local slang brain only');
}
// Ears: Groq Whisper free tier (~100 req/day) rides the same key.
const sttEnv = {
  baseUrl: normalizeBaseUrl(process.env.STT_BASE_URL
    || (process.env.GROQ_API_KEY ? 'https://api.groq.com/openai/v1' : process.env.LLM_BASE_URL)),
  key: process.env.STT_API_KEY || process.env.GROQ_API_KEY || process.env.LLM_API_KEY || null,
  model: process.env.STT_MODEL || 'whisper-large-v3-turbo'
};
const stt = aiMode === 'free' && sttEnv.baseUrl && sttEnv.key ? sttEnv : null;

export const config = {
  motherToken: need('MOTHER_TOKEN'),
  ownerId: need('OWNER_ID'),
  aiMode,
  aiProviders,
  llm,
  stt,
  // Chat overhaul tunables (phase 6) — all optional, sane defaults.
  botBudgetPerMin: parseEnvInt(process.env.BOT_BUDGET_PER_MIN, 8, { min: 2, max: 30 }),
  deadChatQuietMs: parseEnvInt(process.env.DEADCHAT_QUIET_MS, 25 * 60_000, { min: 60_000, max: 6 * 60 * 60_000 }),
  deadChatCapPerDay: parseEnvInt(process.env.DEADCHAT_CAP_PER_DAY, 4, { min: 0, max: 24 }),
  roomQuestionWaitMs: parseEnvInt(process.env.ROOM_QUESTION_WAIT_MS, 30_000, { min: 5_000, max: 180_000 }),
  gameCooldownMs: parseEnvInt(process.env.GAME_COOLDOWN_MS, 60_000, { min: 0, max: 600_000 }),
  // Sleep schedule timezone (IANA name); invalid values fall back.
  sleepTz: normalizeTimeZone(process.env.SLEEP_TZ, DEFAULT_SLEEP_TZ),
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

// Which brain answers chat — for !doctor, never the key.
export const brainMode = () =>
  config.llm ? describeStack(config.aiProviders)
    : 'local slang (AI off — 100% free, no keys)';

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

if (!config.llm) log.info('AI off — local slang brain active, bots will still talk (100% free)');
if (!config.stt) log.info('no STT configured — voice listening disabled, chat/TTS unaffected');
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
