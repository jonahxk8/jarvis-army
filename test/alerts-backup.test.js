// Health alerts + state backups. Owner-only DM enforcement,
// 1-per-issue-per-hour rate limit, digest batching, rotating
// raw-byte backups, confirm-token restore, corrupt fallback,
// and: no plaintext token in backup files or logs, ever.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  alertsStatus, createAlertDispatcher, formatAlert,
  parseAlertsCommand, raiseIssue, sanitizeAlertText
} from '../src/alerts.js';
import {
  checkStateFiles, createBackup, formatBackupList,
  issueRestoreToken, listBackups, loadWithFallback,
  parseBackupCommand, restoreBackup, validateBackup,
  verifyRestoreToken
} from '../src/backup.js';

const T0 = 1_700_000_000_000;
const OWNER = '123456789012345678';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ab-'));
const dirs = [];
const mkTmp = () => { const d = tmp(); dirs.push(d); return d; };
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// --- Alerts ----------------------------------------------------------

function harness() {
  const state = {};
  const sent = [];
  const dispatcher = createAlertDispatcher({
    state, ownerId: OWNER,
    send: async (userId, text) => { sent.push({ userId, text }); },
    now: () => T0
  });
  return { state, sent, dispatcher };
}

test('alerts DM the owner only — dispatch to anyone else is refused', async () => {
  const { sent, dispatcher } = harness();
  const refused = await dispatcher.dispatchTo('999999999999999999', 'hi');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'not-owner');
  assert.equal(sent.length, 0, 'sender never called for non-owner');
  await dispatcher.raise({ kind: 'bot-died', subject: 'xo', now: T0 });
  await dispatcher.test();
  assert.ok(sent.length >= 2);
  assert.ok(sent.every((m) => m.userId === OWNER),
    'every DM went to the owner id');
});

test('rate limit: 1 per issue per hour, repeats counted not sent', async () => {
  const { state, sent, dispatcher } = harness();
  const first = await dispatcher.raise({ kind: 'bot-died', subject: 'xo', now: T0 });
  assert.equal(first.action, 'sent');
  assert.match(sent[0].text, /xo is down/);
  const again = await dispatcher.raise({
    kind: 'bot-died', subject: 'xo', now: T0 + 30 * 60_000
  });
  assert.equal(again.action, 'suppressed');
  assert.equal(again.reason, 'rate-limited');
  assert.equal(sent.length, 1);
  const later = await dispatcher.raise({
    kind: 'bot-died', subject: 'xo', now: T0 + 61 * 60_000
  });
  assert.equal(later.action, 'sent');
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /\+1 more since last alert/);
  assert.equal(alertsStatus(state).stats.suppressed, 1);
});

test('digest batching: burst of distinct issues becomes one DM', async () => {
  const { sent, dispatcher } = harness();
  await dispatcher.raise({ kind: 'bot-died', subject: 'xo', now: T0 });
  const q1 = await dispatcher.raise({
    kind: 'token-invalid', subject: 'vex', now: T0 + 60_000
  });
  const q2 = await dispatcher.raise({
    kind: 'intent-revoked', subject: 'nyx', now: T0 + 120_000
  });
  assert.equal(q1.action, 'queued-digest');
  assert.equal(q2.action, 'queued-digest');
  assert.equal(sent.length, 1, 'only the first DM went out');
  const early = await dispatcher.flushDigest({ now: T0 + 5 * 60_000 });
  assert.equal(early.sent, false);
  assert.equal(early.reason, 'window');
  const flushed = await dispatcher.flushDigest({ now: T0 + 11 * 60_000 });
  assert.equal(flushed.sent, true);
  assert.equal(flushed.count, 2);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /alerts digest \(2\)/);
  assert.match(sent[1].text, /vex token is dead/);
  assert.match(sent[1].text, /nyx lost an intent/);
  const empty = await dispatcher.flushDigest({ now: T0 + 30 * 60_000 });
  assert.equal(empty.sent, false);
});

test('alerts off: issues recorded silently, test still DMs owner', async () => {
  const { state, sent, dispatcher } = harness();
  dispatcher.setEnabled(false);
  const r = await dispatcher.raise({ kind: 'bot-died', subject: 'xo', now: T0 });
  assert.equal(r.action, 'suppressed');
  assert.equal(r.reason, 'disabled');
  assert.equal(sent.length, 0);
  assert.equal(alertsStatus(state).active, 1, 'still visible in status');
  const t = await dispatcher.test();
  assert.equal(t.ok, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /alerts are currently off/);
  dispatcher.setEnabled(true);
  assert.equal(alertsStatus(state).enabled, true);
});

test('send failures only alert at threshold; success resolves', async () => {
  const { state, sent, dispatcher } = harness();
  for (let i = 0; i < 4; i++) {
    const r = await dispatcher.noteFailure({ subject: 'xo', now: T0 + i * 1000 });
    assert.equal(r.action, 'counted');
  }
  assert.equal(sent.length, 0);
  const fifth = await dispatcher.noteFailure({ subject: 'xo', now: T0 + 5000 });
  assert.equal(fifth.action, 'sent');
  assert.match(sent[0].text, /xo keeps failing to send/);
  const resolved = dispatcher.resolve('send-failures', 'xo');
  assert.equal(resolved.resolved, true);
  assert.equal(alertsStatus(state).active, 0);
});

test('alert text sanitizes tokens, mentions, and stays short/dry', () => {
  const fakeToken = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA.Gabcde.'
    + 'abcdefghijklmnopqrstuvwxyz0123456789ABCD';
  const state = {};
  const { issue } = raiseIssue(state, {
    kind: 'token-invalid', subject: 'xo',
    detail: `login failed for ${fakeToken} @everyone <@123456789>`,
    now: T0
  });
  const text = formatAlert(issue);
  assert.ok(!text.includes(fakeToken));
  assert.ok(!text.includes('@everyone'));
  assert.ok(!JSON.stringify(state).includes(fakeToken),
    'token never persisted in alert state');
  assert.ok(text.length < 220);
  assert.equal(sanitizeAlertText('a\n\n b\t c'), 'a b c');
  assert.deepEqual(parseAlertsCommand('on'), { action: 'on' });
  assert.deepEqual(parseAlertsCommand(['off']), { action: 'off' });
  assert.deepEqual(parseAlertsCommand('test'), { action: 'test' });
  assert.deepEqual(parseAlertsCommand(''), { action: 'status' });
  assert.equal(parseAlertsCommand('banana').action, null);
});

// --- Backups ---------------------------------------------------------

test('backup rotation keeps newest N, atomic (no tmp leftovers)', () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ v: 0 }));
  fs.writeFileSync(path.join(dir, 'tokens.json'), 'enc:v1:aaa:bbb:ccc');
  const ids = [];
  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ v: i }));
    const r = createBackup({ dataDir: dir, keep: 10, now: T0 + i * 1000 });
    assert.equal(r.ok, true);
    ids.push(r.id);
  }
  const listed = listBackups({ dataDir: dir });
  assert.equal(listed.length, 10);
  assert.equal(listed[0].id, ids[11], 'newest first');
  assert.ok(!listed.some((b) => b.id === ids[0]), 'oldest pruned');
  assert.ok(!listed.some((b) => b.id === ids[1]));
  const leftovers = [];
  for (const b of listed) {
    for (const f of fs.readdirSync(b.dir)) {
      if (f.endsWith('.tmp')) leftovers.push(f);
    }
  }
  assert.deepEqual(leftovers, []);
  assert.match(formatBackupList(listed), /backups \(10, keeping 10\)/);
});

test('token backup is the exact encrypted blob; no plaintext anywhere', () => {
  const dir = mkTmp();
  // Hand-made enc:v1: blob standing in for store.seal() output
  // (seal itself is covered in store-brain.test.js); backup must
  // copy it byte-for-byte without ever decrypting.
  const secret = 'super-secret-token-value-1234567890';
  const blob = `enc:v1:${Buffer.from('iv').toString('base64')}:`
    + `${Buffer.from('tag').toString('base64')}:`
    + Buffer.from('ciphertext-not-the-token').toString('base64');
  assert.ok(blob.startsWith('enc:v1:'));
  assert.ok(!blob.includes(secret));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ ok: 1 }));
  fs.writeFileSync(path.join(dir, 'tokens.json'), blob);
  const logs = [];
  const logger = {
    info: (m) => logs.push(m), warn: (m) => logs.push(m),
    error: (m) => logs.push(m)
  };
  const r = createBackup({ dataDir: dir, now: T0, logger });
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.manifest.files['tokens.json'].encrypted, true);
  const copied = fs.readFileSync(path.join(r.dir, 'tokens.json'), 'utf8');
  assert.equal(copied, blob, 'byte-for-byte copy of the sealed blob');
  for (const f of fs.readdirSync(r.dir)) {
    const content = fs.readFileSync(path.join(r.dir, f), 'utf8');
    assert.ok(!content.includes(secret), `${f} contains no plaintext token`);
  }
  assert.ok(!logs.join('\n').includes(secret), 'logs contain no token');
  assert.ok(!JSON.stringify(r.manifest).includes(secret));
});

test('plaintext token store is flagged, contents still never logged', () => {
  const dir = mkTmp();
  const secret = 'plaintext-token-should-not-log-999';
  fs.writeFileSync(path.join(dir, 'tokens.json'),
    JSON.stringify({ bots: [{ token: secret }] }));
  const logs = [];
  const r = createBackup({
    dataDir: dir, now: T0,
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) }
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ['tokens-plaintext']);
  assert.equal(r.manifest.files['tokens.json'].encrypted, false);
  assert.ok(!logs.join('\n').includes(secret));
});

test('restore round-trip needs the confirm token; safety backup taken', () => {
  const dir = mkTmp();
  const state = {};
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ marker: 'good' }));
  fs.writeFileSync(path.join(dir, 'tokens.json'), 'enc:v1:aaa:bbb:ccc');
  const backup = createBackup({ dataDir: dir, now: T0 });
  assert.equal(backup.ok, true);
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ marker: 'wrecked' }));

  // No confirm at all / wrong token / traversal id all refused.
  assert.equal(restoreBackup({ dataDir: dir, id: backup.id }).reason,
    'confirm-required');
  const issued = issueRestoreToken(state, { id: backup.id, now: T0 });
  assert.equal(issued.ok, true);
  assert.match(issued.prompt, /!backup confirm [0-9a-f]{6}/);
  assert.ok(!JSON.stringify(state).includes(issued.token),
    'only the token hash is persisted');
  assert.equal(restoreBackup({
    dataDir: dir, id: backup.id, state, confirmToken: '000000', now: T0
  }).reason, 'bad-token');
  assert.equal(restoreBackup({
    dataDir: dir, id: '../state.json', state, confirmToken: issued.token, now: T0
  }).reason, 'bad-id');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).marker,
    'wrecked', 'nothing overwritten before confirm');

  const restored = restoreBackup({
    dataDir: dir, id: backup.id, state, confirmToken: issued.token, now: T0 + 1000
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.restartRequired, true);
  assert.deepEqual(restored.restored.sort(), ['state.json', 'tokens.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).marker,
    'good');
  assert.ok(restored.safetyBackupId, 'pre-restore safety backup exists');
  assert.ok(listBackups({ dataDir: dir })
    .some((b) => b.id === restored.safetyBackupId));
  // Token is single-use.
  assert.equal(verifyRestoreToken(state, issued.token, { now: T0 + 2000 }).ok, false);
  // Expired token refused.
  const again = issueRestoreToken(state, { id: backup.id, now: T0 });
  assert.equal(verifyRestoreToken(state, again.token,
    { now: T0 + 6 * 60_000 }).reason, 'expired');
});

test('restoring the oldest backup is not pruned by its own safety copy', () => {
  const dir = mkTmp();
  let oldest = null;
  for (let i = 0; i < 10; i++) {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ v: i }));
    const r = createBackup({ dataDir: dir, keep: 10, now: T0 + i * 1000 });
    oldest ??= r.id;
  }
  const r = restoreBackup({
    dataDir: dir, id: oldest, confirmed: true, keep: 10, now: T0 + 99_000
  });
  assert.equal(r.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).v, 0);
  assert.equal(listBackups({ dataDir: dir }).length, 10);
});

test('tampered backup fails validation and restore is refused', () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ v: 1 }));
  const backup = createBackup({ dataDir: dir, now: T0 });
  fs.writeFileSync(path.join(backup.dir, 'state.json'), JSON.stringify({ v: 2 }));
  const entry = listBackups({ dataDir: dir })[0];
  const validation = validateBackup(entry);
  assert.equal(validation.ok, false);
  assert.match(validation.errors.join(','), /hash-mismatch/);
  const r = restoreBackup({ dataDir: dir, id: backup.id, confirmed: true, now: T0 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'backup-invalid');
});

test('corrupt state auto-falls back to latest good backup + alert issue', () => {
  const dir = mkTmp();
  const alertsState = {};
  fs.writeFileSync(path.join(dir, 'state.json'),
    JSON.stringify({ channels: { c1: {} }, marker: 'from-backup' }));
  fs.writeFileSync(path.join(dir, 'tokens.json'), 'enc:v1:aaa:bbb:ccc');
  const backup = createBackup({ dataDir: dir, now: T0 });
  assert.equal(backup.ok, true);
  // Corrupt the live file (truncated write / disk ate it).
  fs.writeFileSync(path.join(dir, 'state.json'), '{"channels":{');
  const logs = [];
  const loaded = loadWithFallback({
    dataDir: dir, name: 'state.json', fallback: { channels: {} },
    now: T0 + 1000, alertsState,
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) }
  });
  assert.equal(loaded.source, 'backup');
  assert.equal(loaded.value.marker, 'from-backup');
  assert.equal(loaded.backupId, backup.id);
  assert.ok(loaded.corruptAside, 'corrupt original preserved aside');
  assert.ok(fs.existsSync(path.join(dir, loaded.corruptAside)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).marker,
    'from-backup', 'live file repaired in place');
  const status = alertsStatus(alertsState);
  assert.equal(status.active, 1);
  assert.equal(status.issues[0].kind, 'state-corrupt');
  assert.ok(!logs.join('\n').includes('{"channels"'),
    'file contents never logged');
});

test('corrupt with no good backup: fallback + issue, corrupt preserved', () => {
  const dir = mkTmp();
  const alertsState = {};
  fs.writeFileSync(path.join(dir, 'state.json'), 'enc:v1:not:valid:at-all');
  const loaded = loadWithFallback({
    dataDir: dir, name: 'state.json', fallback: { channels: {} },
    now: T0, alertsState,
    unseal: (raw) => {
      if (raw.startsWith('enc:v1:')) throw new Error('bad seal');
      return JSON.parse(raw);
    }
  });
  assert.equal(loaded.source, 'fallback');
  assert.deepEqual(loaded.value, { channels: {} });
  assert.ok(fs.existsSync(path.join(dir, loaded.corruptAside)));
  assert.equal(alertsStatus(alertsState).issues[0].kind, 'state-corrupt');
  const health = checkStateFiles({ dataDir: dir });
  assert.equal(health['state.json'].exists, false, 'moved aside, not overwritten');
  assert.equal(health['tokens.json'].errorKind, 'missing');
  assert.deepEqual(parseBackupCommand('now'), { action: 'now' });
  assert.deepEqual(parseBackupCommand(''), { action: 'list' });
  assert.equal(parseBackupCommand('restore ../../etc').action, null);
  assert.deepEqual(parseBackupCommand('confirm ABC123'),
    { action: 'confirm', token: 'abc123' });
});

// Store integration: corrupt state.json at boot falls back to the
// backup inside loadJson and queues a recovery event for alerts.
// Env + pre-seeded data dir must exist before importing store/state.
const bootDir = mkTmp();
const bootBackupId = '2026-01-01T00-00-00-000Z-abc123';
fs.mkdirSync(path.join(bootDir, 'backups', bootBackupId), { recursive: true });
fs.writeFileSync(path.join(bootDir, 'backups', bootBackupId, 'state.json'),
  JSON.stringify({ channels: {}, guilds: {}, marker: 'boot-recovered' }));
fs.writeFileSync(path.join(bootDir, 'backups', bootBackupId, 'manifest.json'),
  JSON.stringify({
    id: bootBackupId, createdAt: T0, label: 'auto',
    files: { 'state.json': { bytes: 10, encrypted: false } }, missing: []
  }));
fs.writeFileSync(path.join(bootDir, 'state.json'), 'enc:v1:corrupt:corrupt:corrupt');
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= OWNER;
process.env.DATA_DIR = bootDir;
process.env.TOKENS_KEY ??= 'test-tokens-key';
const storeMod = await import('../src/store.js');
const { state: bootState } = await import('../src/state.js');

test('boot: store loadJson recovers corrupt state.json from backup', () => {
  assert.equal(bootState.marker, 'boot-recovered');
  const events = storeMod.drainStoreRecoveryEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'state-corrupt');
  assert.equal(events[0].backupId, bootBackupId);
  assert.equal(storeMod.drainStoreRecoveryEvents().length, 0, 'drained');
  const aside = fs.readdirSync(bootDir)
    .filter((f) => f.startsWith('state.json.corrupt-'));
  assert.equal(aside.length, 1, 'corrupt original preserved');
  // Raw helpers round-trip the sealed blob untouched.
  storeMod.writeRawStoreAtomic('tokens.json', Buffer.from('enc:v1:x:y:z'));
  assert.equal(storeMod.readRawStore('tokens.json').toString(), 'enc:v1:x:y:z');
  assert.equal(storeMod.readRawStore('nope.json'), null);
});
