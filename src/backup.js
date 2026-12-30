// State backups — rotating snapshots of state.json + tokens.json
// + guild-keys.json (per-server AI keys, sealed the same way)
// under DATA_DIR/backups, corrupt-state auto-fallback, and a
// confirm-step restore for !backup restore.
//
// Token safety rule, enforced by construction: backup/restore
// copy RAW BYTES. The token store is sealed (enc:v1:...) when
// TOKENS_KEY is set, and the backup holds that exact encrypted
// blob — this module never decrypts it, never parses it for
// backup purposes, and never logs file contents. Validation via
// an injected `unseal` (store.js) happens in memory only, and
// only its ok/error-kind outcome is reported.
//
// No core.js / store.js import (store.js imports THIS module for
// corrupt-file fallback): dataDir and unseal are injected, the
// logger is injected, and health-alert raising goes through an
// injected onIssue callback or an alerts state slice.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureAlertsState, raiseIssue, sanitizeAlertText } from './alerts.js';

export const DEFAULT_KEEP = 10;
export const BACKUP_FILES = Object.freeze(
  ['state.json', 'tokens.json', 'guild-keys.json']);
export const RESTORE_TOKEN_TTL_MS = 5 * 60_000;
export const BACKUP_INTERVAL_MS = 6 * 60 * 60_000;

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const stampOf = (now) =>
  new Date(now).toISOString().replace(/[:.]/g, '-');
// Backup ids are directory names we generated: ISO stamp + rand.
// Anything else is refused, which also kills path traversal.
const BACKUP_ID_RE = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{6}(-pre-restore)?$/;
export const isBackupId = (id) => BACKUP_ID_RE.test(String(id ?? ''));

export const backupsDir = (dataDir) => path.join(path.resolve(dataDir), 'backups');

const atomicWrite = (file, buf) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  fs.renameSync(tmp, file);
};

const isEncryptedBlob = (buf) =>
  buf.subarray(0, 7).toString('utf8') === 'enc:v1:';

export function ensureBackupState(state = {}) {
  if (!isPlainObject(state)) state = {};
  if (!isPlainObject(state.backups)) state.backups = {};
  const b = state.backups;
  b.version = 1;
  if (!Number.isFinite(b.keep) || b.keep < 1) b.keep = DEFAULT_KEEP;
  b.keep = Math.min(50, Math.floor(b.keep));
  if (!Number.isFinite(b.lastBackupAt)) b.lastBackupAt = 0;
  if (typeof b.lastBackupId !== 'string') b.lastBackupId = null;
  if (!isPlainObject(b.pendingRestore)) b.pendingRestore = null;
  return state;
}

// --- Create + rotate -------------------------------------------------

// Snapshot the given files (raw bytes) into backups/<id>/ with a
// manifest (sizes + sha256 of the raw blobs + encrypted flags).
// Missing files are skipped and reported; if nothing exists to
// back up, no directory is left behind. Rotates to `keep` newest.
export function createBackup({
  dataDir, keep = DEFAULT_KEEP, now = Date.now(),
  files = BACKUP_FILES, label = null, logger = null, rotate = true
} = {}) {
  if (!dataDir) return { ok: false, reason: 'no-data-dir' };
  const dir = path.resolve(dataDir);
  const present = [];
  const missing = [];
  for (const name of files) {
    const safe = path.basename(String(name));
    const src = path.join(dir, safe);
    if (fs.existsSync(src)) present.push({ name: safe, src });
    else missing.push(safe);
  }
  if (!present.length) {
    return { ok: false, reason: 'nothing-to-backup', missing };
  }
  const suffix = label === 'pre-restore' ? '-pre-restore' : '';
  const id = `${stampOf(now)}-${crypto.randomBytes(3).toString('hex')}${suffix}`;
  const destDir = path.join(backupsDir(dir), id);
  const manifest = {
    id, createdAt: now, label: label ?? 'auto', files: {}, missing
  };
  const warnings = [];
  try {
    fs.mkdirSync(destDir, { recursive: true });
    for (const { name, src } of present) {
      const raw = fs.readFileSync(src); // raw bytes, never parsed
      atomicWrite(path.join(destDir, name), raw);
      const encrypted = isEncryptedBlob(raw);
      manifest.files[name] = { bytes: raw.length, sha256: sha256(raw), encrypted };
      if ((name === 'tokens.json' || name === 'guild-keys.json')
        && !encrypted) {
        // Store itself is plaintext (TOKENS_KEY unset): the copy
        // is exactly as (in)secure as the original. Flag it, but
        // never log or return the contents.
        warnings.push(name === 'tokens.json'
          ? 'tokens-plaintext' : 'guild-keys-plaintext');
      }
    }
    atomicWrite(path.join(destDir, 'manifest.json'),
      Buffer.from(JSON.stringify(manifest, null, 2)));
  } catch (e) {
    try { fs.rmSync(destDir, { recursive: true, force: true }); } catch { /* best effort */ }
    logger?.error?.(`backup failed (${sanitizeAlertText(e?.code ?? e?.name ?? 'error', 40)})`);
    return { ok: false, reason: 'write-failed', missing, warnings };
  }
  const pruned = rotate ? rotateBackups({ dataDir: dir, keep }) : [];
  logger?.info?.(`backup ${id} written (${Object.keys(manifest.files).join(', ')})`
    + (warnings.length ? ` — warning: ${warnings.join(', ')}` : ''));
  return { ok: true, id, dir: destDir, manifest, missing, warnings, pruned };
}

// Keep the N newest backup dirs; delete older ones. Only dirs
// matching our id pattern are touched.
export function rotateBackups({ dataDir, keep = DEFAULT_KEEP } = {}) {
  const n = Math.max(1, Math.min(50, Math.floor(keep) || DEFAULT_KEEP));
  const all = listBackups({ dataDir });
  const pruned = [];
  for (const entry of all.slice(n)) {
    try {
      fs.rmSync(entry.dir, { recursive: true, force: true });
      pruned.push(entry.id);
    } catch { /* leave it; next rotation retries */ }
  }
  return pruned;
}

// Newest first. Manifest is read when present; a backup without a
// readable manifest still lists (files discovered on disk).
export function listBackups({ dataDir } = {}) {
  if (!dataDir) return [];
  const root = backupsDir(dataDir);
  let names;
  try { names = fs.readdirSync(root); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!isBackupId(name)) continue;
    const dir = path.join(root, name);
    let stat;
    try { stat = fs.statSync(dir); } catch { continue; }
    if (!stat.isDirectory()) continue;
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    } catch { manifest = null; }
    const files = manifest?.files && isPlainObject(manifest.files)
      ? Object.keys(manifest.files)
      : BACKUP_FILES.filter((f) => fs.existsSync(path.join(dir, f)));
    out.push({
      id: name,
      dir,
      createdAt: Number.isFinite(manifest?.createdAt)
        ? manifest.createdAt : stat.mtimeMs,
      label: manifest?.label ?? null,
      files,
      manifest
    });
  }
  return out.sort((a, b) => (b.createdAt - a.createdAt)
    || b.id.localeCompare(a.id));
}

export const getBackup = ({ dataDir, id } = {}) => {
  if (!isBackupId(id)) return null;
  return listBackups({ dataDir }).find((b) => b.id === id) ?? null;
};

// Validate a backup's files: manifest hashes must match, and when
// `unseal` is injected each file must unseal/parse in memory.
// Returns error KINDS + file names only — never contents.
export function validateBackup(entry, { unseal = null } = {}) {
  if (!entry?.dir) return { ok: false, errors: ['no-backup'] };
  const errors = [];
  for (const name of entry.files) {
    const file = path.join(entry.dir, path.basename(name));
    let raw;
    try { raw = fs.readFileSync(file); } catch { errors.push(`${name}:missing`); continue; }
    if (!raw.length) { errors.push(`${name}:empty`); continue; }
    const expected = entry.manifest?.files?.[name]?.sha256;
    if (expected && sha256(raw) !== expected) {
      errors.push(`${name}:hash-mismatch`);
      continue;
    }
    if (unseal) {
      try { unseal(raw.toString('utf8')); }
      catch { errors.push(`${name}:unreadable`); }
    } else if (!isEncryptedBlob(raw)) {
      try { JSON.parse(raw.toString('utf8')); }
      catch { errors.push(`${name}:unreadable`); }
    }
  }
  return { ok: errors.length === 0, errors };
}

// --- Restore confirm step --------------------------------------------
// !backup restore <id> issues a short token (owner repeats it back
// with !backup confirm <token>); only its sha256 is persisted, it
// expires in 5 minutes, and it is single-use. This stops a stray
// or fat-fingered command from overwriting live state.

export function issueRestoreToken(state, {
  id, now = Date.now(), ttlMs = RESTORE_TOKEN_TTL_MS
} = {}) {
  ensureBackupState(state);
  if (!isBackupId(id)) return { ok: false, reason: 'bad-id' };
  const token = crypto.randomBytes(3).toString('hex'); // 6 hex chars
  state.backups.pendingRestore = {
    id: String(id),
    tokenHash: sha256(Buffer.from(token)),
    issuedAt: now,
    expiresAt: now + ttlMs
  };
  return {
    ok: true, id: String(id), token, expiresAt: now + ttlMs,
    prompt: `restore ${id}? this overwrites current state + tokens. `
      + `confirm within ${Math.round(ttlMs / 60_000)}m: !backup confirm ${token}`
  };
}

export function verifyRestoreToken(state, token, { now = Date.now() } = {}) {
  ensureBackupState(state);
  const pending = state.backups.pendingRestore;
  if (!pending) return { ok: false, reason: 'no-pending-restore' };
  if (now > pending.expiresAt) {
    state.backups.pendingRestore = null;
    return { ok: false, reason: 'expired' };
  }
  const given = sha256(Buffer.from(String(token ?? '').trim().toLowerCase()));
  const a = Buffer.from(given);
  const b = Buffer.from(String(pending.tokenHash ?? ''));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad-token' };
  }
  state.backups.pendingRestore = null; // single-use
  return { ok: true, id: pending.id };
}

export const cancelRestore = (state) => {
  ensureBackupState(state);
  const had = Boolean(state.backups.pendingRestore);
  state.backups.pendingRestore = null;
  return had;
};

// Restore a backup over the live files. Requires either a valid
// confirm token (state + confirmToken) or confirmed:true for
// internal callers (auto-fallback uses recoverFileFromBackups,
// not this). A pre-restore safety backup is taken first when any
// live file exists. Raw-byte copy both ways; hashes verified
// after. NOTE: in-memory state/store are stale after a restore —
// coordinator must restart the process (or reload) afterwards.
export function restoreBackup({
  dataDir, id, state = null, confirmToken = null, confirmed = false,
  keep = DEFAULT_KEEP, now = Date.now(), unseal = null, logger = null
} = {}) {
  if (!dataDir) return { ok: false, reason: 'no-data-dir' };
  if (!isBackupId(id)) return { ok: false, reason: 'bad-id' };
  if (!confirmed) {
    if (!state || !confirmToken) return { ok: false, reason: 'confirm-required' };
    const check = verifyRestoreToken(state, confirmToken, { now });
    if (!check.ok) return { ok: false, reason: check.reason };
    if (check.id !== id) return { ok: false, reason: 'id-mismatch' };
  }
  const dir = path.resolve(dataDir);
  const entry = getBackup({ dataDir: dir, id });
  if (!entry) return { ok: false, reason: 'not-found' };
  const validation = validateBackup(entry, { unseal });
  if (!validation.ok) {
    return { ok: false, reason: 'backup-invalid', errors: validation.errors };
  }
  // rotate:false — rotation here could prune the very backup
  // being restored (when it is the oldest of `keep`).
  const safety = createBackup({
    dataDir: dir, keep, now, label: 'pre-restore', logger, rotate: false
  });
  const restored = [];
  try {
    for (const name of entry.files) {
      const safe = path.basename(name);
      const raw = fs.readFileSync(path.join(entry.dir, safe));
      atomicWrite(path.join(dir, safe), raw);
      const after = fs.readFileSync(path.join(dir, safe));
      if (sha256(after) !== sha256(raw)) {
        return { ok: false, reason: 'verify-failed', restored, safetyBackupId: safety.id ?? null };
      }
      restored.push(safe);
    }
  } catch (e) {
    logger?.error?.(`restore ${id} failed (${sanitizeAlertText(e?.code ?? e?.name ?? 'error', 40)})`);
    return { ok: false, reason: 'write-failed', restored, safetyBackupId: safety.id ?? null };
  }
  rotateBackups({ dataDir: dir, keep });
  logger?.info?.(`restored backup ${id} (${restored.join(', ')})`);
  return {
    ok: true, id, restored,
    safetyBackupId: safety.ok ? safety.id : null,
    restartRequired: true
  };
}

// --- Corrupt detection + auto-fallback -------------------------------

// Per-file health without mutating anything. `unseal` (store.js)
// decides readability; without it, enc:v1: blobs count as
// "present, unverifiable" and plaintext must parse as JSON.
export function checkStateFiles({
  dataDir, files = BACKUP_FILES, unseal = null
} = {}) {
  const dir = path.resolve(dataDir ?? '.');
  const out = {};
  for (const name of files) {
    const safe = path.basename(String(name));
    const file = path.join(dir, safe);
    if (!fs.existsSync(file)) {
      out[safe] = { exists: false, ok: false, errorKind: 'missing' };
      continue;
    }
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch { out[safe] = { exists: true, ok: false, errorKind: 'unreadable' }; continue; }
    if (!raw.trim()) {
      out[safe] = { exists: true, ok: false, errorKind: 'empty' };
      continue;
    }
    try {
      if (unseal) unseal(raw);
      else if (!raw.startsWith('enc:v1:')) JSON.parse(raw);
      out[safe] = { exists: true, ok: true, encrypted: raw.startsWith('enc:v1:') };
    } catch {
      // Error kind only: parse errors can echo file contents.
      out[safe] = { exists: true, ok: false, errorKind: 'corrupt' };
    }
  }
  return out;
}

// Find the newest backup containing a readable copy of `name`,
// move the corrupt live file aside (preserved for hand recovery),
// and copy the backup's raw bytes into place. Returns
// {value, backupId, corruptAside} or null when no good backup
// exists (live file left untouched in that case, so the caller's
// existing corrupt handling still applies).
export function recoverFileFromBackups({
  dataDir, name, unseal = null, now = Date.now(), logger = null
} = {}) {
  if (!dataDir || !name) return null;
  const dir = path.resolve(dataDir);
  const safe = path.basename(String(name));
  for (const entry of listBackups({ dataDir: dir })) {
    if (!entry.files.includes(safe)) continue;
    const candidate = path.join(entry.dir, safe);
    let raw;
    try { raw = fs.readFileSync(candidate); } catch { continue; }
    if (!raw.length) continue;
    const expected = entry.manifest?.files?.[safe]?.sha256;
    if (expected && sha256(raw) !== expected) continue;
    let value;
    try {
      value = unseal ? unseal(raw.toString('utf8'))
        : (isEncryptedBlob(raw) ? null : JSON.parse(raw.toString('utf8')));
    } catch { continue; }
    if (value === null || typeof value !== 'object') continue;
    // Good copy found: preserve the corrupt original, then swap.
    const live = path.join(dir, safe);
    let corruptAside = null;
    if (fs.existsSync(live)) {
      corruptAside = `${live}.corrupt-${stampOf(now)}`;
      try { fs.renameSync(live, corruptAside); }
      catch { return null; }
    }
    try {
      atomicWrite(live, raw);
    } catch {
      // Put the corrupt original back rather than leaving a hole.
      if (corruptAside) {
        try { fs.renameSync(corruptAside, live); } catch { /* best effort */ }
      }
      return null;
    }
    logger?.warn?.(`store ${safe} corrupt — restored from backup ${entry.id}, `
      + `corrupt copy kept as ${corruptAside ? path.basename(corruptAside) : 'none'}`);
    return {
      value, backupId: entry.id,
      corruptAside: corruptAside ? path.basename(corruptAside) : null
    };
  }
  return null;
}

// Load one state file with corrupt auto-fallback + alert issue.
// Used by tests and available to the coordinator; store.js wires
// recoverFileFromBackups into loadJson directly (same behavior).
// onIssue({kind,subject,detail}) or alertsState raises the
// state-corrupt health alert; contents are never logged/returned
// in error paths.
export function loadWithFallback({
  dataDir, name = 'state.json', fallback = {}, unseal = null,
  now = Date.now(), logger = null, onIssue = null, alertsState = null
} = {}) {
  const dir = path.resolve(dataDir ?? '.');
  const safe = path.basename(String(name));
  const file = path.join(dir, safe);
  const raise = (detail) => {
    const issue = { kind: 'state-corrupt', subject: safe, detail, now };
    try { onIssue?.(issue); } catch { /* alerting must not break load */ }
    if (alertsState) {
      ensureAlertsState(alertsState);
      raiseIssue(alertsState, issue);
    }
    return issue;
  };
  if (!fs.existsSync(file)) {
    return { value: fallback, source: 'missing', issue: null };
  }
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const value = unseal ? unseal(raw) : JSON.parse(raw);
    return { value: { ...fallback, ...value }, source: 'live', issue: null };
  } catch {
    const recovered = recoverFileFromBackups({
      dataDir: dir, name: safe, unseal, now, logger
    });
    if (recovered) {
      const issue = raise(`restored from backup ${recovered.backupId}`);
      return {
        value: { ...fallback, ...recovered.value },
        source: 'backup', backupId: recovered.backupId,
        corruptAside: recovered.corruptAside, issue
      };
    }
    // No good backup: preserve the corrupt file, start from
    // fallback, and make noise. Never overwrite it silently.
    const aside = `${file}.corrupt-${stampOf(now)}`;
    try { fs.renameSync(file, aside); } catch { /* caller sees source */ }
    logger?.error?.(`store ${safe} corrupt and no good backup — kept as ${path.basename(aside)}, starting from fallback`);
    const issue = raise('no good backup, started empty');
    return {
      value: fallback, source: 'fallback',
      corruptAside: path.basename(aside), issue
    };
  }
}

// --- Scheduling + command helpers ------------------------------------

export function backupDue(state, {
  now = Date.now(), intervalMs = BACKUP_INTERVAL_MS
} = {}) {
  ensureBackupState(state);
  return !state.backups.lastBackupAt
    || now - state.backups.lastBackupAt >= intervalMs;
}

export function markBackupDone(state, { id = null, now = Date.now() } = {}) {
  ensureBackupState(state);
  state.backups.lastBackupAt = now;
  if (id) state.backups.lastBackupId = String(id);
  return state.backups;
}

// !backup [now|list|restore <id>|confirm <token>|cancel]
export function parseBackupCommand(args) {
  const parts = Array.isArray(args)
    ? args.map((a) => String(a))
    : String(args ?? '').trim().split(/\s+/).filter(Boolean);
  const [first, second] = parts;
  const action = String(first ?? 'list').toLowerCase();
  if (['now', 'create', 'make'].includes(action)) return { action: 'now' };
  if (['list', 'ls', 'status'].includes(action)) return { action: 'list' };
  if (action === 'restore') {
    return second && isBackupId(second)
      ? { action: 'restore', id: second }
      : { action: null, usage: '!backup restore <id> (see !backup list)' };
  }
  if (action === 'confirm') {
    return second
      ? { action: 'confirm', token: second.toLowerCase() }
      : { action: null, usage: '!backup confirm <token>' };
  }
  if (action === 'cancel') return { action: 'cancel' };
  return { action: null, usage: '!backup now|list|restore <id>|confirm <token>|cancel' };
}

export function formatBackupList(entries, { keep = DEFAULT_KEEP } = {}) {
  const list = entries ?? [];
  if (!list.length) return 'no backups yet. !backup now makes one.';
  const lines = list.slice(0, keep).map((e) => {
    const when = new Date(e.createdAt).toISOString().replace('T', ' ').slice(0, 16);
    const files = e.files.join('+') || 'empty';
    return `- ${e.id} (${when} UTC, ${files}${e.label && e.label !== 'auto' ? `, ${e.label}` : ''})`;
  });
  return [`backups (${list.length}, keeping ${keep}):`, ...lines].join('\n');
}
