// Per-bot schedules: parse, timezone windows, owner bypass, and
// the sleep/night-watch interaction in presence.evaluateSleep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeSchedule, formatSchedule, isActive, nextScheduleChange,
  normalizeSchedule, parseSchedule, partitionBySchedule,
  scheduleDecision, shouldBypassSchedule, validateSchedule
} from '../src/schedule.js';
import { evaluateSleep, formatSleep } from '../src/presence.js';

const atUtc = (hour, minute = 0) => Date.UTC(2026, 0, 15, hour, minute);
const bot = (n, extra = {}) => ({
  id: `b${n}`, label: `bot${n}`,
  // Sleep window 03:00-04:00 UTC: at noon nobody is window-asleep,
  // so schedule effects are isolated.
  sleepWindow: { startMin: 180, endMin: 240, custom: true },
  ...extra
});

test('parse: always/off/windows/meridiem/split shift', () => {
  assert.equal(parseSchedule('always').kind, 'always');
  assert.equal(parseSchedule('24/7').kind, 'always');
  assert.equal(parseSchedule('off').kind, 'off');
  assert.equal(parseSchedule('never').kind, 'off');
  assert.deepEqual(parseSchedule('18-2').windows,
    [{ startMin: 1080, endMin: 120 }]);
  assert.deepEqual(parseSchedule('9-17').windows,
    [{ startMin: 540, endMin: 1020 }]);
  assert.deepEqual(parseSchedule('6pm-2am').windows,
    [{ startMin: 1080, endMin: 120 }]);
  assert.deepEqual(parseSchedule('18:30-2:15').windows,
    [{ startMin: 1110, endMin: 135 }]);
  assert.equal(parseSchedule('9-12,18-2').windows.length, 2);
  assert.equal(formatSchedule('18-2'), '18:00-02:00');
  assert.equal(formatSchedule(null), 'always');
  // Stored object round-trips.
  const stored = parseSchedule('18-2');
  assert.deepEqual(normalizeSchedule(stored), stored);
  // Garbage is null (no schedule), never a crash.
  for (const bad of ['bogus', '25-2', '9-9', '18-', '', null, undefined, 42, {}]) {
    assert.equal(normalizeSchedule(bad), null, String(bad));
  }
});

test('validateSchedule: clear + usage error', () => {
  assert.deepEqual(validateSchedule('clear'),
    { ok: true, schedule: null, cleared: true });
  assert.equal(validateSchedule('').cleared, true);
  const bad = validateSchedule('whenever lol');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /always \| off \| 18-2/);
  assert.equal(validateSchedule('18-2').schedule.raw, '18:00-02:00');
});

test('isActive: wrap midnight, boundaries, split shift', () => {
  const night = { schedule: '18-2' };
  assert.equal(isActive(night, atUtc(17, 59), { tz: 'UTC' }), false);
  assert.equal(isActive(night, atUtc(18), { tz: 'UTC' }), true);
  assert.equal(isActive(night, atUtc(23, 30), { tz: 'UTC' }), true);
  assert.equal(isActive(night, atUtc(1, 59), { tz: 'UTC' }), true);
  assert.equal(isActive(night, atUtc(2), { tz: 'UTC' }), false);
  assert.equal(isActive(night, atUtc(12), { tz: 'UTC' }), false);

  const split = { schedule: '9-12,18-2' };
  assert.equal(isActive(split, atUtc(10), { tz: 'UTC' }), true);
  assert.equal(isActive(split, atUtc(15), { tz: 'UTC' }), false);
  assert.equal(isActive(split, atUtc(20), { tz: 'UTC' }), true);

  assert.equal(isActive({ schedule: 'always' }, atUtc(3), { tz: 'UTC' }), true);
  assert.equal(isActive({ schedule: 'off' }, atUtc(12), { tz: 'UTC' }), false);
  assert.equal(isActive({}, atUtc(12), { tz: 'UTC' }), true, 'no schedule = always');
  assert.equal(isActive('9-17', atUtc(12), { tz: 'UTC' }), true);
});

test('timezone: same instant, different duty; per-bot tz wins', () => {
  // 2026-01-15 20:00 UTC = 12:00 PST.
  const now = atUtc(20);
  assert.equal(isActive({ schedule: '18-2' }, now, { tz: 'UTC' }), true);
  assert.equal(
    isActive({ schedule: '18-2' }, now, { tz: 'America/Los_Angeles' }), false);
  const withTz = { schedule: { ...parseSchedule('18-2'), tz: 'UTC' } };
  assert.equal(isActive(withTz, now, { tz: 'America/Los_Angeles' }), true);
  // Invalid tz falls back instead of throwing.
  assert.equal(isActive({ schedule: 'always' }, now, { tz: 'Nope/Zone' }), true);
});

test('owner direct call bypasses; ambient/generic does not', () => {
  const off = { schedule: 'off' };
  const d = scheduleDecision(off, atUtc(12), { tz: 'UTC', ownerCall: true });
  assert.equal(d.active, true);
  assert.equal(d.reason, 'owner-bypass');
  assert.equal(shouldBypassSchedule({ isOwner: true, directCall: true }), true);
  assert.equal(shouldBypassSchedule({ isOwner: true, directCall: false }), false);
  assert.equal(shouldBypassSchedule({ isOwner: false, directCall: true }), false);
});

test('nextScheduleChange + describe + partition', () => {
  const flip = nextScheduleChange('18-2', atUtc(12), 'UTC');
  assert.equal(new Date(flip).getUTCHours(), 18);
  assert.equal(nextScheduleChange('always', atUtc(12), 'UTC'), null);
  assert.match(describeSchedule({ schedule: '18-2' }, atUtc(12), { tz: 'UTC' }),
    /off duty, on at 18:00/);
  assert.equal(describeSchedule({}, atUtc(12), { tz: 'UTC' }), 'always on duty');
  const { onDuty, offDuty } = partitionBySchedule(
    [bot(1, { schedule: '9-17' }), bot(2, { schedule: 'off' }), bot(3)],
    atUtc(12), { tz: 'UTC' });
  assert.deepEqual(onDuty.map((b) => b.id), ['b1', 'b3']);
  assert.deepEqual(offDuty.map((b) => b.id), ['b2']);
});

test('evaluateSleep: off-duty bot reads asleep, on-duty awake', () => {
  const bots = [bot(1, { schedule: '18-2' }), bot(2), bot(3)];
  const states = evaluateSleep(bots, { now: atUtc(12), tz: 'UTC' });
  assert.equal(states.get('b1').asleep, true);
  assert.equal(states.get('b1').reason, 'off-schedule');
  assert.equal(states.get('b1').scheduleActive, false);
  assert.equal(states.get('b2').asleep, false);
  // Schedule applies even when the sleep system is off.
  const sleepOff = evaluateSleep(bots,
    { now: atUtc(12), tz: 'UTC', enabled: false });
  assert.equal(sleepOff.get('b1').asleep, true);
  assert.equal(sleepOff.get('b2').asleep, false);
  assert.equal(sleepOff.get('b2').reason, 'sleep-off');
});

test('guard excludes off-duty bots while an on-duty sleeper exists', () => {
  // Noon UTC: b1 off-duty, b2/b3 on duty but in sleep window.
  const window = { startMin: 660, endMin: 780, custom: true }; // 11-13
  const bots = [
    bot(1, { schedule: 'off' }),
    bot(2, { sleepWindow: window }),
    bot(3, { sleepWindow: window }),
    bot(4, { sleepWindow: window })
  ];
  const states = evaluateSleep(bots, { now: atUtc(12), tz: 'UTC' });
  const awake = [...states.values()].filter((s) => !s.asleep);
  assert.ok(awake.length >= 2, 'minAwake guard holds');
  assert.equal(states.get('b1').asleep, true, 'off-duty bot not drafted');
  assert.ok(awake.every((s) => s.guard && s.scheduleActive));
});

test('all off duty: guard overrides schedule and notes it', () => {
  const bots = [bot(1, { schedule: 'off' }), bot(2, { schedule: '18-2' }),
    bot(3, { schedule: 'off' })];
  const states = evaluateSleep(bots, { now: atUtc(12), tz: 'UTC' });
  const awake = [...states.values()].filter((s) => !s.asleep);
  assert.equal(awake.length, 1, 'at least one guard awake');
  assert.equal(awake[0].guard, true);
  assert.equal(awake[0].scheduleOverride, true);
  assert.match(awake[0].guardNote, /guard overrides schedule/);
  // formatSleep surfaces the override instead of hiding it.
  const lines = formatSleep(
    bots.map((rec) => ({ rec, online: true })), states,
    { tz: 'UTC', enabled: true });
  assert.match(lines, /guard overrides schedule/);
  assert.match(lines, /off duty \(schedule/);
});

test('ownerForce: everybody really off, no guard draft', () => {
  const bots = [bot(1, { schedule: 'off' }), bot(2, { schedule: 'off' })];
  const states = evaluateSleep(bots,
    { now: atUtc(12), tz: 'UTC', ownerForce: true });
  assert.ok([...states.values()].every((s) => s.asleep && !s.guard));
});

test('manual wake override bypasses schedule until expiry', () => {
  const bots = [
    bot(1, {
      schedule: 'off',
      sleepOverride: { mode: 'wake', setAt: atUtc(11), expiresAt: atUtc(13) }
    }),
    bot(2), bot(3)
  ];
  const states = evaluateSleep(bots, { now: atUtc(12), tz: 'UTC' });
  assert.equal(states.get('b1').asleep, false);
  assert.equal(states.get('b1').reason, 'override-wake');
  const later = evaluateSleep(bots, { now: atUtc(14), tz: 'UTC' });
  assert.equal(later.get('b1').reason, 'off-schedule');
});
