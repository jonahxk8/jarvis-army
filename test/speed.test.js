// Chat speed tests: scaling math, parsing/clamping, migration
// default, and budget still enforced at instant. State migration is
// tested on plain objects (migrateState is pure over its target) —
// importing state.js itself would need env + a data dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveSpeed, normalizeSpeed, parseSpeedArgs, scaleDelay, speedLabel
} from '../src/speed.js';
import { createBudget, deliveryPlan } from '../src/human.js';

test('scaleDelay: multiplier divides, slow stretches, floor + zero', () => {
  assert.equal(scaleDelay(1000, 1), 1000);
  assert.equal(scaleDelay(1000, 2), 500); // fast
  assert.equal(scaleDelay(1000, 0.5), 2000); // slow
  assert.equal(scaleDelay(1000, 4), 250);
  assert.equal(scaleDelay(40, 4), 25); // floor, no zero-delay bursts
  assert.equal(scaleDelay(0, 'instant'), 0);
  assert.equal(scaleDelay(-5, 2), 0);
  assert.equal(scaleDelay(1000, 'garbage'), 1000); // falls back to normal
});

test('scaleDelay: instant is near-zero with tiny jitter', () => {
  for (const rng of [() => 0, () => 0.5, () => 1]) {
    const d = scaleDelay(5000, 'instant', rng);
    assert.ok(d >= 30 && d <= 100, `instant delay ${d}`);
  }
});

test('normalizeSpeed: clamps to 0.25-4, instant passes, junk falls back', () => {
  assert.equal(normalizeSpeed(100), 4);
  assert.equal(normalizeSpeed(0.01), 0.25);
  assert.equal(normalizeSpeed('2'), 2);
  assert.equal(normalizeSpeed('instant'), 'instant');
  assert.equal(normalizeSpeed(undefined), 1);
  assert.equal(normalizeSpeed('fast'), 1); // presets are parse-level, not values
  assert.equal(normalizeSpeed(null, null), null);
  assert.equal(speedLabel(0.5), 'slow (0.5x)');
  assert.equal(speedLabel(1), 'normal (1x)');
  assert.equal(speedLabel(3), '3x');
  assert.equal(speedLabel('instant'), 'instant');
});

test('parseSpeedArgs: show, channel, global, reset, numeric, clamping', () => {
  assert.deepEqual(parseSpeedArgs([]), { ok: true, scope: 'show' });
  assert.deepEqual(parseSpeedArgs(['fast']),
    { ok: true, scope: 'channel', value: 2 });
  assert.deepEqual(parseSpeedArgs(['INSTANT']),
    { ok: true, scope: 'channel', value: 'instant' });
  assert.deepEqual(parseSpeedArgs(['global', 'slow']),
    { ok: true, scope: 'global', value: 0.5 });
  assert.deepEqual(parseSpeedArgs(['reset']), { ok: true, scope: 'reset' });
  assert.deepEqual(parseSpeedArgs(['0.5']),
    { ok: true, scope: 'channel', value: 0.5 });
  assert.deepEqual(parseSpeedArgs(['2x']),
    { ok: true, scope: 'channel', value: 2 });
  assert.deepEqual(parseSpeedArgs(['global', '99']),
    { ok: true, scope: 'global', value: 4 }); // clamped
  assert.equal(parseSpeedArgs(['banana']).ok, false);
  assert.equal(parseSpeedArgs(['global']).ok, false);
  assert.equal(parseSpeedArgs(['fast', 'please']).ok, false);
  assert.equal(parseSpeedArgs(['0']).ok, false);
  assert.equal(parseSpeedArgs(['-2']).ok, false);
});

test('effectiveSpeed: channel override wins over global', () => {
  assert.equal(effectiveSpeed({ speed: 'instant' }, 0.5), 'instant');
  assert.equal(effectiveSpeed({ speed: null }, 2), 2);
  assert.equal(effectiveSpeed(null, undefined), 1);
  assert.equal(effectiveSpeed({}, 'instant'), 'instant');
});

test('deliveryPlan: speed scales typing + split gaps', () => {
  const rng = () => 0.5;
  const text = 'nah thats crazy ||| tell me everything right now';
  const normal = deliveryPlan(text, { rng, speed: 1 });
  const fast = deliveryPlan(text, { rng, speed: 2 });
  const instant = deliveryPlan(text, { rng, speed: 'instant' });
  assert.equal(normal.parts.length, 2);
  assert.ok(fast.delays[0] < normal.delays[0]);
  assert.ok(fast.delays[1] < normal.delays[1]);
  assert.ok(instant.delays.every((d) => d <= 100));
});

test('state migration v3: speed defaults normal, overrides preserved', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  process.env.MOTHER_TOKEN ??= 'test';
  process.env.OWNER_ID ??= '123';
  process.env.DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-speed-'));
  const { migrateState } = await import('../src/state.js');
  const legacy = {
    channels: { a: { vibe: 'chaotic' }, b: { speed: 'instant' }, c: { speed: 99 } },
    guilds: {}, banterVersion: 1, stateVersion: 2
  };
  assert.equal(migrateState(legacy), true);
  assert.equal(legacy.chatSpeed, 1, 'global defaults to normal');
  assert.equal(legacy.channels.a.speed, null, 'no override = inherit');
  assert.equal(legacy.channels.a.vibe, 'chaotic', 'existing settings untouched');
  assert.equal(legacy.channels.b.speed, 'instant', 'override preserved');
  assert.equal(legacy.channels.c.speed, 4, 'override clamped');
  assert.equal(migrateState(legacy), false, 'migration runs once');
  // A persisted global speed survives migration untouched.
  const saved = { channels: {}, guilds: {}, stateVersion: 2, chatSpeed: 0.5 };
  migrateState(saved);
  assert.equal(saved.chatSpeed, 0.5);
});

test('budget still enforced at instant speed', () => {
  // Simulate a pack/game loop at instant: delays ~0, but every line
  // is budget-checked first — speed never bypasses the cap.
  const budget = createBudget({ perMinute: 8 });
  const now = 1_000_000;
  let sent = 0;
  for (let i = 0; i < 40; i++) {
    scaleDelay(1500, 'instant', () => 0); // pacing is free...
    if (!budget.allow('chan', now)) break; // ...budget is not
    budget.record('chan', now);
    sent++;
  }
  assert.equal(sent, 8);
  assert.equal(budget.allow('chan', now), false);
  assert.equal(budget.allow('chan', now + 61_000), true); // window slides
});
