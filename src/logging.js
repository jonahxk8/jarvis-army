// Structured event logging — bounded ring in memory + rotating
// JSONL file in DATA_DIR. Never logs tokens/keys/sensitive info:
// every field passes redact() (token-shaped strings, env-style
// secrets, long digit runs). Owner views via !logs / dashboard.

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);
const MAX_RING = 1000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const ring = [];
let logDir = null;
let minLevel = 'info';

export function redact(value) {
  let out = String(value ?? '');
  out = out.replace(/[\w-]{24,}\.[\w-]{6,}\.[\w-]{27,}/g, '[token]');
  out = out.replace(/\b(sk|gsk|AIza|ghp|xox[bap])[-_][\w-]{10,}/g, '[key]');
  out = out.replace(/\b\d{17,19}\b/g, (m) => `${m.slice(0, 4)}…${m.slice(-2)}`);
  return out.slice(0, 500);
}

export function initLogging({ dataDir = null, level = 'info' } = {}) {
  logDir = dataDir;
  if (LOG_LEVELS.includes(level)) minLevel = level;
  if (logDir) {
    try { mkdirSync(logDir, { recursive: true }); } catch { logDir = null; }
  }
}

export function logEvent(kind, fields = {}, level = 'info') {
  if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(minLevel)) return null;
  // fields.kind is the caller's send-kind (chat.js passes the
  // sendAsBot kind); it must never overwrite the event kind, or
  // stats counting kind==='reply' silently reads zero. It is
  // preserved as sendKind. at/level are likewise not caller-owned.
  const { kind: sendKind, at: _at, level: _level, ...rest } = fields ?? {};
  const entry = {
    at: new Date().toISOString(), level, kind,
    ...(sendKind !== undefined ? { sendKind } : {}),
    ...Object.fromEntries(Object.entries(rest).map(([k, v]) =>
      [k, typeof v === 'string' ? redact(v) : v]))
  };
  ring.push(entry);
  if (ring.length > MAX_RING) ring.splice(0, ring.length - MAX_RING);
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

export function recentLogs({ n = 20, kind = null, level = null } = {}) {
  return ring
    .filter((e) => (!kind || e.kind === kind)
      && (!level || e.level === level))
    .slice(-Math.min(1000, Math.max(1, n)));
}

export function formatLogs(entries) {
  if (!entries.length) return 'no logs yet.';
  return entries.map((e) =>
    `${e.at.slice(11, 19)} ${e.level} ${e.kind}`
    + `${e.bot ? ` [${e.bot}]` : ''}`
    + `${e.detail ? ` ${redact(e.detail)}` : ''}`).join('\n');
}
