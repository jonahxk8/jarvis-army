// v3.2.0 integration wiring: dashboard adapter mapping against a
// fake state/store, alert sink registry, pack clapback queue drain,
// state migration defaults, and static wiring assertions for the
// discord.js-bound modules (chat/commands/army/index) that unit
// tests cannot import without node_modules — same pattern as
// integration-chat.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-v320-'));
process.env.MOTHER_TOKEN = 'test-mother-token';
process.env.OWNER_ID = '123456789012345678';
process.env.AI_MODE = 'off';
process.env.DATA_DIR = dataDir;

const { createDashboardAdapter } = await import('../src/dashboard-adapter.js');
const sink = await import('../src/alert-sink.js');
const { createPackSession } = await import('../src/pack.js');
const { migrateState } = await import('../src/state.js');
const { normalizeSchedule } = await import('../src/schedule.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (name) => fs.readFileSync(path.join(here, '../src', name), 'utf8');

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function fakeWorld() {
  const state = {
    channels: {
      '111111111111111111': {
        interact: true, reply: false, react: true, autoChat: null,
        vibe: 'chaotic', speed: null, repeatEnabled: true,
        repeatRate: 0.08, reactRate: 0.15, banterScale: 1,
        revival: true, speakReplies: false
      }
    },
    guilds: {
      '222222222222222222': {
        welcome: { enabled: true, channelId: null },
        channelAccess: { mode: 'all', text: [], voice: [] }
      }
    },
    presenceEnabled: true, sleepEnabled: true, interactDefault: true,
    chatSpeed: 1, scheduleForceOff: false,
    automation: { autoMode: false, revival: true, banterScale: 1, activeHours: null },
    systems: {}, groups: {}, customPresets: {}
  };
  const bots = [
    { id: 'b1', label: 'zo', displayName: null, enabled: true, listener: false, schedule: null, pitch: 1, token: 'SECRET' },
    { id: 'b2', label: 'jo', displayName: 'Jo', enabled: true, listener: true, schedule: normalizeSchedule('18-2'), pitch: 0.9, token: 'SECRET' }
  ];
  const store = {
    all: () => bots,
    byId: (id) => bots.find((b) => b.id === id),
    update: (id, patch) => Object.assign(store.byId(id), patch)
  };
  const calls = [];
  const adapter = createDashboardAdapter({
    state, store,
    liveIds: () => new Set(['b1']),
    asleepIds: () => new Set(['b2']),
    inVoice: () => 1,
    save: () => calls.push('save'),
    refresh: () => calls.push('refresh'),
    setPresenceEnabled: (on) => { state.presenceEnabled = on; calls.push('presence'); },
    setSleepEnabled: (on) => { state.sleepEnabled = on; calls.push('sleep'); },
    setScheduleForceOff: (on) => { state.scheduleForceOff = on; calls.push('guard'); },
    setBotSchedule: (rec, raw) => {
      rec.schedule = raw === null ? null : normalizeSchedule(raw);
      calls.push('schedule');
      return { ok: true, schedule: rec.schedule };
    },
    onBotPatch: async (rec, entry) => { calls.push(`bot:${rec.id}`); }
  });
  return { state, bots, store, adapter, calls };
}

test('dashboard adapter snapshot maps state/store/alive, no tokens', () => {
  const { adapter } = fakeWorld();
  const snap = adapter.getSettings();
  assert.equal(snap.global.presenceEnabled, true);
  assert.equal(snap.global.scheduleForceOff, false);
  assert.equal(snap.channels['111111111111111111'].vibe, 'chaotic');
  assert.equal(snap.guilds['222222222222222222'].welcome.enabled, true);
  assert.equal(snap.bots[0].online, true);
  assert.equal(snap.bots[1].asleep, true);
  assert.equal(snap.bots[1].schedule, '18:00-02:00');
  assert.equal(snap.status.online, 1);
  assert.ok(!JSON.stringify(snap).includes('SECRET'));
});

test('dashboard adapter patch routes through existing setters', async () => {
  const { state, bots, adapter, calls } = fakeWorld();
  const result = await adapter.updateSettings({
    global: { sleepEnabled: false, scheduleForceOff: true, chatSpeed: 2 },
    automation: { autoMode: true, activeHours: { start: 8, end: 23 } },
    systems: { voiceLife: false },
    channels: { '111111111111111111': { vibe: 'chill', autoChat: false } },
    guilds: {
      '222222222222222222': {
        welcome: { enabled: false },
        channelAccess: { mode: 'allowlist', text: ['111111111111111111'], voice: [] }
      }
    },
    bots: [{ id: 'b1', listener: true, schedule: '9-17' }]
  });
  assert.equal(result.ok, true);
  assert.equal(state.sleepEnabled, false);
  assert.equal(state.scheduleForceOff, true);
  assert.equal(state.chatSpeed, 2);
  assert.equal(state.automation.autoMode, true);
  assert.deepEqual(state.automation.activeHours, { start: 8, end: 23 });
  assert.equal(state.systems.voiceLife, false);
  assert.equal(state.channels['111111111111111111'].vibe, 'chill');
  assert.equal(state.channels['111111111111111111'].autoChat, false);
  assert.equal(state.guilds['222222222222222222'].welcome.enabled, false);
  assert.equal(state.guilds['222222222222222222'].channelAccess.mode, 'allowlist');
  assert.equal(bots[0].listener, true);
  assert.equal(bots[0].schedule.raw, '09:00-17:00');
  for (const expected of ['sleep', 'guard', 'schedule', 'bot:b1', 'save', 'refresh']) {
    assert.ok(calls.includes(expected), `setter called: ${expected}`);
  }
});

test('dashboard adapter rejects unknown bot id', async () => {
  const { adapter } = fakeWorld();
  const result = await adapter.updateSettings({
    bots: [{ id: 'nope', listener: true }]
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /unknown bot/);
});

test('alert sink: no-op without dispatcher, forwards with one', async () => {
  sink.setAlertSink(null);
  assert.equal(sink.raiseAlert({ kind: 'bot-died', subject: 'zo' }), null);
  const seen = [];
  sink.setAlertSink({
    raise: async (issue) => { seen.push(['raise', issue.kind]); },
    resolve: (kind, subject) => { seen.push(['resolve', kind, subject]); },
    noteFailure: (input) => { seen.push(['failure', input.subject]); },
    noteSuccess: (subject) => { seen.push(['success', subject]); }
  });
  await sink.raiseAlert({ kind: 'token-invalid', subject: 'zo' });
  sink.resolveAlert('bot-died', 'zo');
  sink.noteAlertSendFailure({ subject: 'zo', detail: 'x' });
  sink.noteAlertSendSuccess('zo');
  assert.deepEqual(seen, [
    ['raise', 'token-invalid'],
    ['resolve', 'bot-died', 'zo'],
    ['failure', 'zo'],
    ['success', 'zo']
  ]);
  // A throwing dispatcher never breaks the caller.
  sink.setAlertSink({ raise: () => { throw new Error('boom'); } });
  assert.equal(sink.raiseAlert({ kind: 'bot-died' }), null);
  sink.setAlertSink(null);
});

test('pack takeQueued drains clapbacks without advancing script', () => {
  const session = createPackSession({
    target: { name: 'bro', likes: [] },
    bots: [{ label: 'zo' }, { label: 'jo' }],
    rounds: 6
  });
  const first = session.next();
  assert.ok(first.text);
  session.onTargetMessage('lol ok that was funny'); // queues clapback
  const queued = session.takeQueued();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].role, 'clapback');
  assert.deepEqual(session.takeQueued(), []);
  // Script still continues from where it was.
  assert.ok(session.next().text);
});

test('migrateState ensures v3.2.0 slices with safe defaults', () => {
  const state = { channels: {}, guilds: {} };
  migrateState(state);
  assert.deepEqual(state.memoryLong, { v: 1, seq: 0, people: {} });
  assert.equal(state.scheduleForceOff, false);
  assert.ok(state.recovery && state.alerts && state.backups);
  const forced = { channels: {}, guilds: {}, scheduleForceOff: true };
  migrateState(forced);
  assert.equal(forced.scheduleForceOff, true);
});

test('chat wiring: memory, owner schedule bypass, recovery, send alerts', () => {
  const chat = src('chat.js');
  assert.match(chat, /recordMemoryLong\(state, \{/);
  assert.match(chat, /shouldBypassSchedule\(\{ isOwner, directCall: true \}\)/);
  assert.match(chat, /reason === 'off-schedule'/);
  assert.match(chat, /snapshotPack/);
  assert.match(chat, /snapshotDebate/);
  assert.match(chat, /snapshotConvo/);
  assert.match(chat, /beginStep\(state, recoveryId\)/);
  assert.match(chat, /markSent\(state, recoveryId/);
  assert.match(chat, /export async function resumeRecoverySessions/);
  assert.match(chat, /export async function sendRecoveryCloseLines/);
  assert.match(chat, /noteAlertSendFailure/);
  assert.match(chat, /noteAlertSendSuccess/);
});

test('commands wiring: new owner commands + doctor + listen upgrade', () => {
  const commands = src('commands.js');
  for (const name of ['memory', 'alerts', 'backup', 'schedule']) {
    assert.match(commands, new RegExp(`case '${name}':`));
  }
  assert.match(commands, /formatMemoryForOwner/);
  assert.match(commands, /parseAlertsCommand/);
  assert.match(commands, /parseBackupCommand/);
  assert.match(commands, /verifyRestoreToken/);
  assert.match(commands, /restoreRestart\(\)/);
  assert.match(commands, /setBotSchedule\(rec, spec/);
  assert.match(commands, /setScheduleForceOff\(mode === 'off'\)/);
  assert.match(commands, /parseListenArg\(arg, store\.all\(\)\)/);
  assert.match(commands, /setListenerState\(/);
  assert.match(commands, /aiDoctor\(state\)\.lines/);
  assert.match(commands, /memoryLongStats\(state\)/);
  assert.match(commands, /recoveryStats\(state\)/);
  assert.match(commands, /alertsStatus\(state\)\.text/);
  assert.match(commands, /describeEars\(/);
  assert.match(commands, /offScheduleNames/);
});

test('army wiring: spawn alerts, ears routing, army id registration', () => {
  const army = src('army.js');
  assert.match(army, /kind: 'token-invalid'/);
  assert.match(army, /kind: 'intent-revoked'/);
  assert.match(army, /'bot-died'/);
  assert.match(army, /registerArmyBotIds\(\[client\.user\.id\]\)/);
  assert.match(army, /getBots:/);
  assert.match(army, /isAwake:/);
  assert.match(army, /capSpokenReply\(reply\)/);
  assert.match(army, /voiceProfileForBot\(speakRec\)/);
});

test('index wiring: dispatcher, recovery boot, backups, dashboard port', () => {
  const index = src('index.js');
  assert.match(index, /createAlertDispatcher\(/);
  assert.match(index, /setAlertSink\(alertDispatcher\)/);
  assert.match(index, /mother\.users\.fetch\(ownerId\)/);
  assert.match(index, /drainStoreRecoveryEvents\(\)/);
  assert.match(index, /recoverOnBoot\(state\)/);
  assert.match(index, /sendRecoveryCloseLines\(/);
  assert.match(index, /resumeRecoverySessions\(/);
  assert.match(index, /flushDigest\(\)/);
  assert.match(index, /backupDue\(state\)/);
  assert.match(index, /runBackup\('boot'\)/);
  assert.match(index, /startDashboard\(/);
  assert.match(index, /dashboard owns/);
});

test('panel presence: schedule display + guard toggle', () => {
  const panel = src('panel.js');
  assert.match(panel, /Bot schedules/);
  assert.match(panel, /describeSchedule\(rec\)/);
  assert.match(panel, /cfg:global:scheduleForceOff/);
  assert.match(panel, /effects\.push\('scheduleGuard'\)/);
});
