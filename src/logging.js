// Structured event logging + in-process metrics (v3.7 observability).
//
// Backward compatible: logEvent(kind, fields, level), recentLogs(),
// formatLogs(), redact(), initLogging() keep their old shapes —
// entries still carry { at, level, kind, bot?, detail?, sendKind? }
// for !logs and the dashboard sanitizer. New entries additionally
// carry the structured fields an operator/alerting pipeline needs:
//   ts            epoch ms (at stays the ISO string)
//   severity      alias of level (debug|info|warn|error)
//   component     emitting subsystem (caller-supplied, else derived
//                 from the kind prefix, else 'jarvis')
//   event         alias of kind (stable event name)
//   correlationId caller-supplied (fields.correlationId / corrId)
//                 or generated per entry, so one turn's events can
//                 be joined when callers thread an id through.
//
// Privacy: no private content logging. Every string passes redact()
// (Discord tokens, provider keys incl. AIza…/AQ.… Gemini shapes,
// Bearer headers, KEY=value assignments, long digit runs/snowflakes).
// Fields whose NAME says content (content/message/text/body/prompt/
// reply/transcript) are never stored — only their length. Secret-
// named keys (token/key/secret/password/authorization/cookie) are
// dropped to '[redacted]' at any nesting depth. Callers should still
// not pass user text in `detail`; detail is short operator context
// (channel name, problem codes, error class) and is capped.
//
// Metrics: bounded counters + latency histograms, exportable as a
// plain object via metricsSnapshot() for the dashboard/doctor.
// logEvent auto-counts known outcomes (replies, quality-gate
// rejections, fallbacks, failures, backups); recordMetric() /
// observeLatency() let other modules count explicitly. Cardinality
// is capped so a bad caller cannot grow memory.

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);
const MAX_RING = 1000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_DETAIL = 300;
const MAX_COUNTERS = 200;
const MAX_LATENCY_SERIES = 64;
const LATENCY_BUCKETS_MS = Object.freeze(
  [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000]);
const ring = [];
let logDir = null;
let minLevel = 'info';
const startedAt = Date.now();

const SECRET_KEY_RE =
  /(token|secret|password|passwd|authorization|cookie|api[-_]?key|private[-_]?key)/i;
const CONTENT_KEY_RE =
  /^(content|message|text|body|prompt|reply|transcript|utterance)$/i;

export function redact(value) {
  let out = String(value ?? '');
  out = out.replace(/[\w-]{24,}\.[\w-]{6,}\.[\w-]{27,}/g, '[token]');
  out = out.replace(/\b(?:sk|gsk|ghp|xox[bap])[-_][\w-]{10,}/g, '[key]');
  out = out.replace(/\bAIza[\w-]{10,}/g, '[key]');
  out = out.replace(/\bAQ\.[\w-]{10,}/g, '[key]');
  out = out.replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]');
  out = out.replace(
    /\b([A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)[A-Z0-9_]*)\s*[:=]\s*\S+/g,
    '$1=[redacted]');
  out = out.replace(/\b\d{17,19}\b/g, (m) => `${m.slice(0, 4)}…${m.slice(-2)}`);
  return out.slice(0, 500);
}

// Recursively sanitize a field value: strings redacted, secret keys
// dropped, content keys reduced to a length, depth/size bounded so a
// caller passing a whole state object cannot bloat the ring/file.
function sanitizeValue(key, value, depth = 0) {
  if (SECRET_KEY_RE.test(key)) return '[redacted]';
  if (CONTENT_KEY_RE.test(key)) {
    return `[content omitted: ${String(value ?? '').length} chars]`;
  }
  if (typeof value === 'string') {
    return redact(value).slice(0, key === 'detail' ? MAX_DETAIL : 500);
  }
  if (value === null || typeof value === 'number'
    || typeof value === 'boolean') return value;
  if (depth >= 3) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => sanitizeValue(key, v, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 30)
      .map(([k, v]) => [k, sanitizeValue(k, v, depth + 1)]));
  }
  return String(value).slice(0, 200);
}

export const newCorrelationId = () => randomBytes(6).toString('hex');

const cleanName = (v, fallback) => {
  const s = String(v ?? '').trim().toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-').slice(0, 48);
  return s || fallback;
};

export function initLogging({ dataDir = null, level = 'info' } = {}) {
  logDir = dataDir;
  if (LOG_LEVELS.includes(level)) minLevel = level;
  if (logDir) {
    try { mkdirSync(logDir, { recursive: true }); } catch { logDir = null; }
  }
}

// --- metrics ---------------------------------------------------------
const counters = new Map();
const latencies = new Map();

export function recordMetric(name, by = 1) {
  const key = cleanName(name, null);
  if (!key || !Number.isFinite(by)) return null;
  if (!counters.has(key) && counters.size >= MAX_COUNTERS) return null;
  const next = (counters.get(key) ?? 0) + by;
  counters.set(key, next);
  return next;
}

export function observeLatency(name, ms) {
  const key = cleanName(name, null);
  const value = Number(ms);
  if (!key || !Number.isFinite(value) || value < 0) return null;
  let s = latencies.get(key);
  if (!s) {
    if (latencies.size >= MAX_LATENCY_SERIES) return null;
    s = {
      count: 0, sumMs: 0, minMs: Infinity, maxMs: 0,
      buckets: LATENCY_BUCKETS_MS.map(() => 0), overMs: 0
    };
    latencies.set(key, s);
  }
  s.count++;
  s.sumMs += value;
  s.minMs = Math.min(s.minMs, value);
  s.maxMs = Math.max(s.maxMs, value);
  const i = LATENCY_BUCKETS_MS.findIndex((b) => value <= b);
  if (i === -1) s.overMs++; else s.buckets[i]++;
  return s.count;
}

// Plain-object snapshot, safe to JSON-serialize into a dashboard
// payload or !doctor output. Counts only — never content/ids/keys.
export function metricsSnapshot({ now = Date.now() } = {}) {
  const latency = {};
  for (const [name, s] of latencies) {
    latency[name] = {
      count: s.count,
      avgMs: s.count ? Math.round((s.sumMs / s.count) * 10) / 10 : 0,
      minMs: s.count ? s.minMs : 0,
      maxMs: s.maxMs,
      bucketsMs: [...LATENCY_BUCKETS_MS],
      buckets: [...s.buckets],
      overMs: s.overMs
    };
  }
  return {
    startedAt: new Date(startedAt).toISOString(),
    uptimeMs: Math.max(0, now - startedAt),
    counters: Object.fromEntries([...counters.entries()].sort()),
    latency
  };
}

export function resetMetrics() {
  counters.clear();
  latencies.clear();
}

function countEvent(entry) {
  recordMetric(`events.${entry.kind}`);
  if (entry.level === 'error') recordMetric('failures.total');
  if (entry.kind === 'reply') recordMetric('replies.sent');
  if (entry.kind === 'quality-gate') recordMetric('quality_gate.rejections');
  if (entry.kind.startsWith('backup')) {
    recordMetric(entry.kind.includes('fail')
      ? 'backups.failed' : 'backups.events');
  }
  if (entry.kind.includes('fallback')) recordMetric('fallbacks.total');
  const outcome = String(entry.outcome ?? '').toLowerCase();
  if (outcome === 'fallback') recordMetric('fallbacks.total');
  if (outcome === 'rejected') recordMetric('rejections.total');
  if (outcome === 'failure' || outcome === 'failed') {
    recordMetric('failures.total');
  }
  const ms = entry.latencyMs ?? entry.durationMs;
  if (Number.isFinite(ms)) observeLatency(entry.component, ms);
}

export function logEvent(kind, fields = {}, level = 'info') {
  const sev = LOG_LEVELS.includes(level) ? level : 'info';
  if (LOG_LEVELS.indexOf(sev) < LOG_LEVELS.indexOf(minLevel)) return null;
  // fields.kind is the caller's send-kind (chat.js passes the
  // sendAsBot kind); it must never overwrite the event kind, or
  // stats counting kind==='reply' silently reads zero. Preserved as
  // sendKind. at/level/severity/event/ts are not caller-owned.
  const {
    kind: sendKind, at: _at, level: _level, severity: _sev,
    event: _event, ts: _ts, corrId, correlationId, component,
    ...rest
  } = fields ?? {};
  const event = cleanName(kind, 'event');
  const now = Date.now();
  const entry = {
    at: new Date(now).toISOString(),
    ts: now,
    level: sev,
    severity: sev,
    kind: event,
    event,
    component: cleanName(component, event.split(/[-_.]/)[0] || 'jarvis'),
    correlationId: cleanName(correlationId ?? corrId, null)
      ?? newCorrelationId(),
    ...(sendKind !== undefined
      ? { sendKind: sanitizeValue('sendKind', sendKind) } : {}),
    ...Object.fromEntries(Object.entries(rest).map(([k, v]) =>
      // guildId is an operator routing key for per-server log
      // filtering, not content: keep a snowflake-shaped value
      // intact instead of redact() mangling it.
      [k, k === 'guildId' && /^\d{5,25}$/.test(String(v))
        ? String(v) : sanitizeValue(k, v)]))
  };
  ring.push(entry);
  if (ring.length > MAX_RING) ring.splice(0, ring.length - MAX_RING);
  try { countEvent(entry); } catch { /* metrics never break logging */ }
  if (logDir) {
    try {
      const file = join(logDir, 'events.jsonl');
      try {
        if (statSync(file).size > MAX_FILE_BYTES) {
          renameSync(file, join(logDir, 'events.1.jsonl'));
        }
      } catch { /* first write */ }
      appendFileSync(file, `${JSON.stringify(entry)}\n`);
    } catch { /* logging never breaks the bot */ }
  }
  return entry;
}

export function recentLogs({
  n = 20, kind = null, level = null, component = null,
  correlationId = null
} = {}) {
  return ring
    .filter((e) => (!kind || e.kind === kind)
      && (!level || e.level === level)
      && (!component || e.component === component)
      && (!correlationId || e.correlationId === correlationId))
    .slice(-Math.min(1000, Math.max(1, n)));
}

export function formatLogs(entries) {
  if (!entries.length) return 'no logs yet.';
  return entries.map((e) =>
    `${String(e.at).slice(11, 19)} ${e.level} ${e.kind}`
    + `${e.component && e.component !== e.kind ? ` (${e.component})` : ''}`
    + `${e.bot ? ` [${e.bot}]` : ''}`
    + `${e.detail ? ` ${redact(e.detail)}` : ''}`
    + `${e.correlationId ? ` #${String(e.correlationId).slice(0, 8)}` : ''}`
  ).join('\n');
}
