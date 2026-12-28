// Alive presence tests: status selection, sleep windows (midnight
// wrap, timezone, stagger, never-all-asleep guard), overrides,
// groggy rules, presence manager rotation, pfp validation/download,
// and the v4 state migration. All pure/injected — no Discord.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITY, assignSleepWindows, createPresenceManager,
  evaluateSleep, fetchAvatarImage, formatAvatarError, groggyDecision,
  inSleepWindow, localMinutes, makeSleepOverride, normalizeTimeZone,
  parseSleepWindow, pickStatus, presencePayload, rotationDelay,
  sanitizeStatusText, seededWindow, sniffImageType, statusBankSize,
  validateAvatarUrl, validateImageMeta, windowDurationMin
} from '../src/presence.js';
import { intentsFor, intentsForTier } from '../src/intents.js';

const bot = (n, extra = {}) => ({ id: `b${n}`, label: `bot${n}`, ...extra });
const seqRng = (values) => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
};

test('status bank is big and pickStatus follows context', () => {
  assert.ok(statusBankSize() >= 150, `bank ${statusBankSize()}`);
  // Activity context wins with a low roll.
  const vc = pickStatus({ activity: 'vc', rng: seqRng([0, 0]) });
  assert.equal(vc.source, 'activity');
  // Mood pool.
  const salty = pickStatus({ mood: 'salty', rng: seqRng([0.99, 0]) });
  assert.ok(['mood', 'time', 'general'].includes(salty.source));
  // Niche pool reachable.
  let sawNiche = false;
  for (let i = 0; i < 200 && !sawNiche; i++) {
    const s = pickStatus({ niches: ['gaming'], hour: 15, rng: Math.random });
    if (s.source === 'niche') sawNiche = true;
  }
  assert.ok(sawNiche);
  // Pinned + sleeping override everything.
  assert.deepEqual(
    pickStatus({ pinned: 'my status', activity: 'vc', rng: () => 0 }),
    { type: ACTIVITY.custom, text: 'my status', source: 'pinned' });
  assert.equal(pickStatus({ asleep: true, pinned: 'x', rng: () => 0 }).source,
    'sleeping');
  // Previous text avoided when pool allows.
  const first = pickStatus({ rng: seqRng([0.99, 0]) });
  const second = pickStatus({ rng: seqRng([0.99, 0, 0.5]), previous: first.text });
  assert.notEqual(second.text, first.text);
});

test('sanitizeStatusText strips pings/newlines and caps length', () => {
  assert.equal(sanitizeStatusText('@everyone look\nat <@123> me'), 'everyone look at me');
  assert.equal(sanitizeStatusText('   '), null);
  assert.ok(sanitizeStatusText('x'.repeat(300)).length <= 128);
});

test('presencePayload: custom status name/state split', () => {
  assert.deepEqual(
    presencePayload({ status: 'online', type: ACTIVITY.custom, text: 'aura farming' }),
    { status: 'online', activities: [{ name: 'Custom Status', state: 'aura farming', type: 4 }] });
  assert.deepEqual(
    presencePayload({ status: 'online', type: ACTIVITY.playing, text: 'ranked hell' }),
    { status: 'online', activities: [{ name: 'ranked hell', type: 0 }] });
  assert.deepEqual(presencePayload({ status: 'idle' }),
    { status: 'idle', activities: [] });
});

test('rotationDelay: 10-25m, initial stagger spread by seed', () => {
  for (const rng of [() => 0, () => 0.5, () => 0.999]) {
    const d = rotationDelay(bot(1), { rng });
    assert.ok(d >= 10 * 60_000 && d <= 25 * 60_000, String(d));
  }
  const initials = new Set(
    Array.from({ length: 20 }, (_, i) =>
      rotationDelay(bot(i), { rng: () => 0, initial: true })));
  assert.ok(initials.size > 10, 'bots do not rotate in lockstep');
});

test('sleep windows: parse, wrap midnight, duration bounds', () => {
  assert.deepEqual(parseSleepWindow('23-7'),
    { startMin: 1380, endMin: 420, custom: true });
  assert.deepEqual(parseSleepWindow('11pm-7am'),
    { startMin: 1380, endMin: 420, custom: true });
  assert.deepEqual(parseSleepWindow('23:30-7:15'),
    { startMin: 1410, endMin: 435, custom: true });
  assert.equal(parseSleepWindow('7-7'), null);
  assert.equal(parseSleepWindow('banana'), null);
  assert.equal(parseSleepWindow('23-22'), null, 'over 16h rejected');
  const win = parseSleepWindow('23-7');
  assert.equal(windowDurationMin(win), 480);
  assert.equal(inSleepWindow(23 * 60, win), true);
  assert.equal(inSleepWindow(0, win), true, 'wraps midnight');
  assert.equal(inSleepWindow(6 * 60 + 59, win), true);
  assert.equal(inSleepWindow(7 * 60, win), false);
  assert.equal(inSleepWindow(12 * 60, win), false);
  const day = parseSleepWindow('13-14');
  assert.equal(inSleepWindow(13 * 60 + 30, day), true);
  assert.equal(inSleepWindow(14 * 60, day), false);
});

test('timezone: localMinutes honours IANA zone + fallback', () => {
  // 2026-12-28T08:00:00Z = midnight in Los Angeles (PST, UTC-8).
  const at = Date.UTC(2026, 11, 28, 8, 0);
  assert.equal(localMinutes(at, 'America/Los_Angeles'), 0);
  assert.equal(localMinutes(at, 'UTC'), 8 * 60);
  assert.equal(localMinutes(at, 'America/New_York'), 3 * 60);
  assert.equal(normalizeTimeZone('Not/AZone'), 'America/Los_Angeles');
  assert.equal(normalizeTimeZone('Europe/London'), 'Europe/London');
  // DST: 2026-07-01T07:00Z = midnight PDT (UTC-7).
  assert.equal(localMinutes(Date.UTC(2026, 6, 1, 7, 0), 'America/Los_Angeles'), 0);
});

test('seeded windows: start 23:00-02:00, sleep 5-8h, stable', () => {
  for (let i = 0; i < 50; i++) {
    const win = seededWindow(bot(i));
    const start = win.startMin >= 23 * 60 ? win.startMin - 1440 : win.startMin;
    assert.ok(start >= -60 && start <= 120, `start ${win.startMin}`);
    const dur = windowDurationMin(win);
    assert.ok(dur >= 300 && dur <= 480, `duration ${dur}`);
    assert.deepEqual(seededWindow(bot(i)), win, 'stable per bot');
  }
});

test('assignSleepWindows: staggered, preserves custom, never all asleep', () => {
  for (const n of [2, 3, 5, 10, 20]) {
    const bots = Array.from({ length: n }, (_, i) => bot(i));
    const windows = assignSleepWindows(bots);
    assert.equal(windows.size, n);
    const withWindows = bots.map((b) => ({ ...b, sleepWindow: windows.get(b.id) }));
    // Every half hour of a day: at least minAwake awake.
    for (let step = 0; step < 48; step++) {
      const now = Date.UTC(2026, 11, 28, 8, 0) + step * 30 * 60_000;
      const states = evaluateSleep(withWindows, { now, tz: 'America/Los_Angeles' });
      const awake = [...states.values()].filter((s) => !s.asleep).length;
      assert.ok(awake >= (n < 4 ? 1 : 2), `n=${n} step=${step} awake=${awake}`);
    }
  }
  const custom = { startMin: 60, endMin: 420, custom: true };
  const assigned = assignSleepWindows([bot(1, { sleepWindow: custom }), bot(2)]);
  assert.deepEqual(assigned.get('b1'), custom, 'custom window preserved');
});

test('night-watch guard: identical custom windows still keep bots up', () => {
  const bots = Array.from({ length: 6 }, (_, i) =>
    bot(i, { sleepWindow: { startMin: 1380, endMin: 420, custom: true } }));
  const now = Date.UTC(2026, 11, 28, 11, 0); // 03:00 PST, all in window
  const states = evaluateSleep(bots, { now, tz: 'America/Los_Angeles' });
  const awake = [...states.values()].filter((s) => !s.asleep);
  assert.equal(awake.length, 2);
  assert.ok(awake.every((s) => s.guard && s.reason === 'night-watch'));
  // Sleep off: nobody asleep, no guard needed.
  const off = evaluateSleep(bots, { now, tz: 'America/Los_Angeles', enabled: false });
  assert.ok([...off.values()].every((s) => !s.asleep));
  // Single bot: guard keeps it awake rather than a dead army.
  const solo = evaluateSleep([bots[0]], { now, tz: 'America/Los_Angeles' });
  assert.equal([...solo.values()][0].asleep, false);
});

test('overrides: wake/sleep hold until next window change, then expire', () => {
  const win = { startMin: 1380, endMin: 420, custom: true };
  const asleepAt = Date.UTC(2026, 11, 28, 11, 0); // 03:00 PST
  const wake = makeSleepOverride('wake', win, asleepAt, 'America/Los_Angeles');
  assert.ok(wake.expiresAt > asleepAt);
  const bots = [bot(1, { sleepWindow: win, sleepOverride: wake }), bot(2), bot(3)];
  assert.equal(evaluateSleep(bots, { now: asleepAt, tz: 'America/Los_Angeles' })
    .get('b1').asleep, false);
  // After expiry (next night), schedule rules again.
  const nextNight = wake.expiresAt + 20 * 60 * 60_000;
  const later = evaluateSleep(bots, { now: nextNight, tz: 'America/Los_Angeles' });
  assert.notEqual(later.get('b1').reason, 'override-wake');

  const dayAt = Date.UTC(2026, 11, 28, 20, 0); // noon PST
  const sleep = makeSleepOverride('sleep', win, dayAt, 'America/Los_Angeles');
  const dayBots = [bot(1, { sleepWindow: win, sleepOverride: sleep }), bot(2), bot(3)];
  const dayStates = evaluateSleep(dayBots, { now: dayAt, tz: 'America/Los_Angeles' });
  assert.equal(dayStates.get('b1').asleep, true);
  assert.equal(dayStates.get('b1').reason, 'override-sleep');
});

test('groggyDecision: owner always, others rarely', () => {
  assert.equal(groggyDecision({ isOwner: true, rng: () => 0.99 }).reply, true);
  assert.equal(groggyDecision({ isOwner: false, rng: () => 0.01 }).reply, true);
  assert.equal(groggyDecision({ isOwner: false, rng: () => 0.9 }).reply, false);
});

test('presence manager: rotation, pin, sleep flip, presence off', async () => {
  const calls = [];
  const fakeClient = (label) => ({
    user: {
      id: label,
      setPresence: async (payload) => { calls.push([label, payload]); }
    }
  });
  const transitions = [];
  const manager = createPresenceManager({
    rng: () => 0.5,
    onTransition: (t) => transitions.push(t)
  });
  const recs = [bot(1), bot(2), bot(3), bot(4)];
  const entries = recs.map((rec) => ({
    rec, client: fakeClient(rec.label), mood: 'chill', niches: ['gaming']
  }));
  const settings = { presenceEnabled: true, sleepEnabled: true, tz: 'UTC' };
  const noon = Date.UTC(2026, 11, 28, 12, 0);
  const first = await manager.tick(entries, settings, noon);
  assert.equal(first.updated, 4);
  assert.ok(calls.every(([, p]) => p.status === 'online' && p.activities.length === 1));
  // Not due again immediately — no presence spam.
  const again = await manager.tick(entries, settings, noon + 60_000);
  assert.equal(again.updated, 0);
  // Due after rotation window.
  const later = await manager.tick(entries, settings, noon + 26 * 60_000);
  assert.equal(later.updated, 4);
  // Pin applies on shuffle.
  recs[0].presencePin = 'pinned status';
  await manager.shuffle(entries, settings, noon + 27 * 60_000);
  assert.equal(manager.current('b1').text, 'pinned status');
  // Presence off: plain online, no activity.
  await manager.shuffle(entries,
    { ...settings, presenceEnabled: false }, noon + 28 * 60_000);
  assert.equal(manager.current('b2').text, null);
  assert.equal(manager.current('b2').status, 'online');
  // Sleep flip: custom windows covering 03:00 UTC, guard keeps 2 up.
  for (const rec of recs) rec.sleepWindow = { startMin: 0, endMin: 420, custom: true };
  const night = Date.UTC(2026, 11, 29, 3, 0);
  const nightTick = await manager.tick(entries, settings, night);
  const asleepCount = recs
    .filter((r) => manager.current(r.id)?.asleep).length;
  assert.equal(asleepCount, 2, 'guard keeps 2 of 4 awake');
  assert.ok(nightTick.transitions.length >= 2);
  const asleepEntry = recs.find((r) => manager.current(r.id)?.asleep);
  assert.equal(manager.current(asleepEntry.id).status, 'idle');
});

test('pfp validation: https public image only', () => {
  assert.equal(validateAvatarUrl('https://cdn.example.com/a.png').ok, true);
  assert.equal(validateAvatarUrl('http://cdn.example.com/a.png').ok, false);
  assert.equal(validateAvatarUrl('https://localhost/a.png').ok, false);
  assert.equal(validateAvatarUrl('https://192.168.1.1/a.png').ok, false);
  assert.equal(validateAvatarUrl('https://10.0.0.5/a.png').ok, false);
  assert.equal(validateAvatarUrl('not a url').ok, false);
  assert.equal(validateImageMeta({ contentType: 'image/png', size: 100 }).ok, true);
  assert.equal(validateImageMeta({ contentType: 'text/html' }).ok, false);
  assert.equal(validateImageMeta({ contentType: 'image/webp' }).ok, false);
  assert.equal(validateImageMeta(
    { contentType: 'image/png', size: 11 * 1024 * 1024 }).ok, false);
  assert.equal(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])), 'image/png');
  assert.equal(sniffImageType(Buffer.from('GIF89a....')), 'image/gif');
  assert.equal(sniffImageType(Buffer.from('<html>nope</html>')), null);
});

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64)
]);
const fakeResponse = ({ status = 200, type = 'image/png', body = PNG, headers = {} } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {
    get: (name) => headers[name.toLowerCase()]
      ?? (name.toLowerCase() === 'content-type' ? type
        : name.toLowerCase() === 'content-length' ? String(body.length) : null)
  },
  body: null,
  arrayBuffer: async () => body.buffer.slice(
    body.byteOffset, body.byteOffset + body.byteLength)
});

test('fetchAvatarImage: success, redirect guards, type/size caps', async () => {
  const ok = await fetchAvatarImage('https://cdn.example.com/a.png', {
    fetchImpl: async () => fakeResponse()
  });
  assert.equal(ok.contentType, 'image/png');
  assert.equal(ok.size, PNG.length);

  await assert.rejects(
    fetchAvatarImage('https://cdn.example.com/a.png', {
      fetchImpl: async () => fakeResponse({ type: 'text/html', body: Buffer.from('<html>') })
    }), /not an image|PNG, JPEG, or GIF/);

  await assert.rejects(
    fetchAvatarImage('https://cdn.example.com/a.png', {
      fetchImpl: async () => fakeResponse({
        status: 302, headers: { location: 'http://evil.example.com/a.png' }
      })
    }), /redirects somewhere unsafe/);

  await assert.rejects(
    fetchAvatarImage('https://cdn.example.com/big.png', {
      fetchImpl: async () => fakeResponse({
        headers: { 'content-length': String(20 * 1024 * 1024) }
      })
    }), /10MB/);

  // Mislabelled content-type with non-image bytes is caught by sniffing.
  await assert.rejects(
    fetchAvatarImage('https://cdn.example.com/fake.png', {
      fetchImpl: async () => fakeResponse({ body: Buffer.from('<html>fake</html>') })
    }), /real PNG/);
});

test('formatAvatarError: 429 explains the ~2/hour limit', () => {
  assert.match(formatAvatarError({ status: 429, retryAfter: 1800 }),
    /rate-limited.*2\/hour.*30 min/);
  assert.match(formatAvatarError(new Error('boom')), /boom/);
});

test('intent tiers: members intent drops before message content', () => {
  assert.ok(intentsForTier(0).includes('GuildMembers'));
  assert.ok(intentsForTier(0).includes('MessageContent'));
  assert.ok(!intentsForTier(1).includes('GuildMembers'));
  assert.ok(intentsForTier(1).includes('MessageContent'),
    'tier 1 keeps chat intact');
  assert.ok(!intentsForTier(2).includes('MessageContent'));
  assert.deepEqual(intentsFor({ limited: true }), intentsForTier(2));
});

test('state migration v4: alive/repeat/welcome defaults, once only', async () => {
  process.env.MOTHER_TOKEN ??= 'test';
  process.env.OWNER_ID ??= '123';
  const { migrateState } = await import('../src/state.js');
  const legacy = {
    channels: { a: { vibe: 'normal' }, b: { repeatRate: 0.5 } },
    guilds: { g1: { autoJoin: null } },
    banterVersion: 1, stateVersion: 3, chatSpeed: 1
  };
  assert.equal(migrateState(legacy), true);
  assert.equal(legacy.presenceEnabled, true);
  assert.equal(legacy.sleepEnabled, true);
  assert.equal(legacy.channels.a.repeatEnabled, true);
  assert.equal(legacy.channels.a.repeatRate, 0.08);
  assert.equal(legacy.channels.b.repeatRate, 0.5, 'existing rate untouched');
  assert.deepEqual(legacy.guilds.g1.welcome, { enabled: true, channelId: null });
  assert.equal(migrateState(legacy), false, 'migration runs once');
});
