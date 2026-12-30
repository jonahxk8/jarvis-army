import http from 'node:http';
import { normalizeBaseUrl, parseEnvInt } from './util.js';
import { DEFAULT_SLEEP_TZ, normalizeTimeZone } from './presence.js';
import { describeStack, resolveAiConfig } from './freestack.js';
import { legalKindForPath, renderLegalPage } from './legal.js';

// dotenv is a real dependency in production; loading it optionally
// keeps the pure modules importable in tests without node_modules.
try { await import('dotenv/config'); } catch { /* env comes from the host */ }

const need = (k) => {
  const v = process.env[k];
  if (!v) { console.error(`[config] missing env: ${k}`); process.exit(1); }
  return v;
};

// Free-tier AI (v3.5.1): pasting a free key (GROQ_API_KEY /
// GEMINI_API_KEY / OPENROUTER_API_KEY / LLM_*) auto-enables the
// free stack when AI_MODE is unset; AI_MODE=free forces it on,
// AI_MODE=off is a HARD off (zero calls, keys ignored). No key =
// local slang brain only, 100% free. Same rule for STT ears.
// TTS is free Google unless a paid ElevenLabs/OpenAI key was set.
const aiResolved = resolveAiConfig(process.env);
export const aiMode = aiResolved.mode;
export const aiAuto = aiResolved.auto;
// A STACK of free providers rotated under per-model daily budgets
// — see src/freestack.js.
const aiProviders = aiResolved.providers;
const llm = aiProviders.length
  ? {
    provider: aiProviders[0].id, baseUrl: aiProviders[0].baseUrl,
    key: aiProviders[0].key, model: aiProviders[0].models[0].model
  }
  : null;
if (aiMode === 'free' && !llm) {
  console.warn('[config] AI_MODE=free but no free provider configured (set GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, or LLM_*) — using local slang brain');
}
if (aiAuto && llm) {
  console.info(`[config] free ai auto-enabled from key (${aiProviders.map((p) => p.id).join(' + ')}) — set AI_MODE=off to disable`);
}
if (aiMode === 'off' && aiResolved.keysPresent.length) {
  console.info('[config] AI keys set but AI_MODE=off — hard off, no AI calls, local slang brain only');
}
// Ears: Groq Whisper free tier (~100 req/day) rides the same key.
const sttEnv = {
  baseUrl: normalizeBaseUrl(process.env.STT_BASE_URL
    || (process.env.GROQ_API_KEY ? 'https://api.groq.com/openai/v1' : process.env.LLM_BASE_URL)),
  key: process.env.STT_API_KEY || process.env.GROQ_API_KEY || process.env.LLM_API_KEY || null,
  model: process.env.STT_MODEL || 'whisper-large-v3-turbo'
};
const stt = aiMode === 'free' && sttEnv.baseUrl && sttEnv.key ? sttEnv : null;

// Bot owner: OWNER_ID env wins; unset falls back to Jiah's
// Discord user id so owner checks + the access profile button
// (https://discord.com/users/<ownerId>) work out of the box.
export const DEFAULT_OWNER_ID = '763299524789141525';

export const config = {
  motherToken: need('MOTHER_TOKEN'),
  ownerId: process.env.OWNER_ID || DEFAULT_OWNER_ID,
  // Access embed (vanitys style): optional big image + the
  // community server invite shown in the embed/buttons.
  accessEmbedImage: process.env.ACCESS_EMBED_IMAGE || null,
  accessServerInvite: process.env.ACCESS_SERVER_INVITE
    || 'https://discord.gg/uhh',
  aiMode,
  aiAuto,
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
    + (config.aiAuto ? ' [auto-enabled from key]' : '')
    : 'local slang (AI off — 100% free, no keys)';

// Which TTS provider speak() will use — for !doctor, never the key.
export const ttsProvider = () =>
  config.elevenLabs ? 'elevenlabs' : config.openai ? 'openai' : 'google (free)';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const floor = LEVELS[config.level] ?? 2;

// Console redaction parity with logging.js redact() (audit D5):
// stdout/Railway logs must not carry provider keys that happen to
// land in an error message/stack. Shapes: Discord bot tokens,
// sk-/gsk_/ghp_/xox*- provider keys, Gemini AIza… and AQ.… keys,
// Bearer credentials, and KEY=value assignments for secret-named
// env vars. Exported for tests; keep in sync with logging.js.
const CONSOLE_REDACTIONS = [
  [/\b[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}\b/g, '«token»'],
  [/\b(?:sk|gsk|ghp|xox[bap])[-_][\w-]{10,}/g, '«key»'],
  [/\bAIza[\w-]{10,}/g, '«key»'],
  [/\bAQ\.[\w-]{10,}/g, '«key»'],
  [/\bBearer\s+\S+/gi, 'Bearer «redacted»'],
  [/\b([A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)[A-Z0-9_]*)\s*[:=]\s*\S+/g,
    '$1=«redacted»']
];
export function redactConsole(value) {
  let out = String(value ?? '');
  for (const [re, replacement] of CONSOLE_REDACTIONS) {
    out = out.replace(re, replacement);
  }
  return out;
}

const emit = (lvl, args) => {
  if (LEVELS[lvl] > floor) return;
  const line = redactConsole(args.map((a) => (a instanceof Error ? a.stack : typeof a === 'object' ? JSON.stringify(a) : String(a)))
    .join(' '));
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
    // Public legal pages for Discord verification. The dashboard
    // server serves these too when it owns the port; serving them
    // here as well keeps /terms + /privacy reachable when no
    // dashboard token is set. Static text only, no auth.
    let pathname = req.url;
    try { pathname = new URL(req.url ?? '/', 'http://health.local').pathname; }
    catch { /* fall through to 404 below */ }
    const legalKind = legalKindForPath(pathname);
    if (legalKind) {
      if ((req.method ?? 'GET') !== 'GET') {
        return res.writeHead(405, { 'content-type': 'text/plain' }).end('method not allowed');
      }
      return res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
      }).end(renderLegalPage(legalKind));
    }
    if (req.url !== '/health' && req.url !== '/') return res.writeHead(404).end('not found');
    const s = stats();
    const ok = s.online > 0 || s.total === 0;
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
      .end(JSON.stringify({ ok, uptime: Math.round(process.uptime()), ...s }));
  });
  srv.listen(config.port, '0.0.0.0', () => log.info(`health :${config.port}/health`));
  return srv;
}
