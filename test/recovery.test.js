// Crash recovery: snapshot -> serialize -> restore -> resume
// without repeating the last sent line. Simulated restarts for
// mid-pack and mid-debate, stale closes, pending-step skips.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  appendPlanLine, ackClose, beginStep, classifySessions,
  completeSession, ensureRecoveryState, exportRecovery,
  importRecovery, markSent, nextLine, recoverOnBoot,
  recoveryStats, remainingLines, snapshotDebate, snapshotPack,
  snapshotSession, RESUME_WINDOW_MS
} from '../src/recovery.js';
import { createPackSession } from '../src/pack.js';
import {
  ensureConverseState, recordPoint, startOrJoinDebate
} from '../src/converse.js';
import { debateLines } from '../src/games.js';

const T0 = 1_700_000_000_000;
const seeded = (seed) => {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
};

// Drain a real pack session into the pre-generated plan the
// coordinator would snapshot before pacing sends.
function packPlan() {
  const session = createPackSession({
    target: { id: 'u1', name: 'victim' },
    bots: [{ label: 'xo' }, { label: 'vex' }, { label: 'nyx' }],
    rounds: 8, rng: seeded(42), vibe: 'normal'
  });
  const plan = [];
  let entry;
  while ((entry = session.next()) && plan.length < 20) {
    plan.push({ label: entry.label, text: entry.text, role: entry.role });
    if (session.ended) break;
  }
  return plan;
}

test('mid-pack restart: resume at next step, last sent line never repeats', () => {
  const plan = packPlan();
  assert.ok(plan.length >= 6, `plan long enough (${plan.length})`);
  const state = {};
  const snap = snapshotPack(state, {
    id: 'pack-1', channelId: 'c1', guildId: 'g1',
    target: { id: 'u1', name: 'victim' },
    cast: ['xo', 'vex', 'nyx'], plan, rounds: 8, now: T0
  });
  assert.ok(snap);
  // Send steps 0..2 the way chat.js would: claim, send, confirm.
  const sentTexts = [];
  for (let step = 0; step < 3; step++) {
    const claim = beginStep(state, 'pack-1', { now: T0 + step * 1000 });
    assert.equal(claim.ok, true);
    assert.equal(claim.step, step);
    sentTexts.push(claim.line.text);
    const marked = markSent(state, 'pack-1', {
      step, messageId: `m${step}`, now: T0 + step * 1000 + 10
    });
    assert.equal(marked.ok, true);
  }
  assert.equal(snap.step, 3);
  assert.equal(snap.lastSentStep, 2);
  assert.equal(snap.lastSentMessageId, 'm2');

  // Crash + restart: only the serialized state survives.
  const revived = JSON.parse(JSON.stringify(state));
  const boot = recoverOnBoot(revived, { now: T0 + 60_000 });
  assert.equal(boot.close.length, 0);
  assert.equal(boot.resume.length, 1);
  const resumed = boot.resume[0].session;
  assert.equal(resumed.step, 3);
  assert.equal(boot.resume[0].nextLine.text, plan[3].text);
  assert.ok(!sentTexts.includes(boot.resume[0].nextLine.text),
    'next line is not a repeat of a sent line');
  assert.deepEqual(remainingLines(resumed).map((l) => l.text),
    plan.slice(3).map((l) => l.text));

  // Replay protection after restart: step 2 cannot be re-marked,
  // step 5 cannot jump the queue, step 3 sends exactly once.
  assert.equal(markSent(revived, 'pack-1', { step: 2 }).duplicate, true);
  assert.equal(markSent(revived, 'pack-1', { step: 5 }).reason, 'gap');
  const claim = beginStep(revived, 'pack-1', { now: T0 + 61_000 });
  assert.equal(claim.step, 3);
  assert.equal(beginStep(revived, 'pack-1').reason, 'step-pending');
  assert.equal(markSent(revived, 'pack-1', { step: 3, messageId: 'm3' }).ok, true);
  assert.equal(nextLine(revived.recovery.sessions['pack-1']).text, plan[4].text);
});

test('crash between claim and confirm: pending step is skipped, not resent', () => {
  const state = {};
  snapshotPack(state, {
    id: 'pack-2', channelId: 'c1', target: { id: 'u1', name: 'v' },
    cast: ['xo'], now: T0,
    plan: [
      { label: 'xo', text: 'line zero' },
      { label: 'xo', text: 'line one maybe sent' },
      { label: 'xo', text: 'line two' }
    ]
  });
  beginStep(state, 'pack-2', { now: T0 });
  markSent(state, 'pack-2', { step: 0, messageId: 'm0', now: T0 });
  beginStep(state, 'pack-2', { now: T0 + 1000 }); // claimed, then crash
  const revived = JSON.parse(JSON.stringify(state));
  const boot = recoverOnBoot(revived, { now: T0 + 30_000 });
  assert.deepEqual(boot.skippedSteps, [{ id: 'pack-2', step: 1 }]);
  assert.equal(boot.resume[0].session.step, 2);
  assert.equal(boot.resume[0].nextLine.text, 'line two');
  // Second boot is a no-op for the skip (idempotent).
  const boot2 = recoverOnBoot(revived, { now: T0 + 31_000 });
  assert.deepEqual(boot2.skippedSteps, []);
  assert.equal(boot2.resume[0].nextLine.text, 'line two');
});

test('mid-debate restart: sides/points intact, next rebuttal step correct', () => {
  const converse = ensureConverseState({});
  const joined = startOrJoinDebate(converse, {
    channelId: 'c9', topic: 'pineapple pizza',
    bot: { id: 'b1', label: 'xo' }, opinionScore: 0.8,
    now: T0, rng: seeded(7)
  });
  assert.ok(joined.debate);
  recordPoint(converse, {
    channelId: 'c9', participantId: 'u1', name: 'sam',
    text: 'pineapple on pizza is objectively correct and sweet',
    stance: 'for', now: T0 + 1000
  });
  const { lines } = debateLines(
    [{ label: 'xo' }, { label: 'vex' }], 'pineapple pizza',
    { rng: seeded(9), turns: 6 });
  assert.ok(lines.length >= 4);
  const state = {};
  const snap = snapshotDebate(state, {
    id: 'debate-1', channelId: 'c9', guildId: 'g1',
    debate: joined.debate, plan: lines, cast: ['xo', 'vex'], now: T0
  });
  assert.ok(snap);
  for (let step = 0; step < 2; step++) {
    beginStep(state, 'debate-1', { now: T0 + step * 1000 });
    markSent(state, 'debate-1', { step, messageId: `d${step}`, now: T0 + step * 1000 });
  }
  const revived = JSON.parse(JSON.stringify(state));
  const boot = recoverOnBoot(revived, { now: T0 + 2 * 60_000 });
  assert.equal(boot.resume.length, 1);
  const resumed = boot.resume[0].session;
  assert.equal(resumed.payload.topic, 'pineapple pizza');
  assert.equal(resumed.payload.debate.botSides.b1, joined.stance);
  assert.equal(resumed.payload.debate.sides.u1.points.length, 1);
  assert.equal(boot.resume[0].nextLine.text, lines[2].text);
  assert.notEqual(boot.resume[0].nextLine.text, lines[1].text);
});

test('stale session closes gracefully once; ancient and complete drop', () => {
  const state = {};
  snapshotSession(state, {
    id: 'old-pack', kind: 'pack', channelId: 'c1', now: T0,
    plan: [{ label: 'xo', text: 'a' }, { label: 'xo', text: 'b' }]
  });
  snapshotSession(state, {
    id: 'ancient', kind: 'convo', channelId: 'c2', now: T0,
    plan: [{ label: 'xo', text: 'a' }]
  });
  snapshotSession(state, {
    id: 'done', kind: 'game', channelId: 'c3', now: T0,
    plan: [{ label: 'xo', text: 'only' }]
  });
  beginStep(state, 'done', { now: T0 });
  markSent(state, 'done', { step: 0, now: T0 });

  const later = T0 + RESUME_WINDOW_MS.pack + 60_000;
  const classified = classifySessions(state, { now: later });
  assert.equal(classified.close.length, 1);
  assert.match(classified.close[0].closeLine, /pack got interrupted/);
  assert.equal(classified.drop.length, 1); // done; ancient still just stale here

  const boot = recoverOnBoot(state, { now: later });
  assert.equal(boot.close.length, 1); // old-pack (10m window)
  assert.equal(boot.resume.length, 1); // convo still inside its 15m window
  assert.equal(boot.resume[0].session.id, 'ancient');
  assert.equal(recoveryStats(state).active, 1);
  // Claimed closes are never re-offered, even after another crash.
  const revived = JSON.parse(JSON.stringify(state));
  const boot2 = recoverOnBoot(revived, { now: later + 1000 });
  assert.equal(boot2.close.length, 0);
  assert.equal(ackClose(revived, 'old-pack'), true);
  assert.equal(ackClose(revived, 'old-pack'), false);

  // Ancient (>24h) drops silently with no close line.
  const state2 = {};
  snapshotSession(state2, {
    id: 'ancient-2', kind: 'event', channelId: 'c1', now: T0,
    plan: [{ label: 'xo', text: 'a' }]
  });
  const boot3 = recoverOnBoot(state2, { now: T0 + 25 * 60 * 60_000 });
  assert.equal(boot3.close.length, 0);
  assert.equal(boot3.drop.length, 1);
  assert.equal(boot3.drop[0].reason, 'ancient');
});

test('snapshot validation: bad kind/channel/non-serializable rejected', () => {
  const state = {};
  assert.equal(snapshotSession(state, { kind: 'nope', channelId: 'c' }), null);
  assert.equal(snapshotSession(state, { kind: 'pack' }), null);
  assert.equal(snapshotSession(state, {
    kind: 'pack', channelId: 'c', payload: { fn: () => 1 }
  }), null);
  assert.equal(snapshotSession(state, {
    kind: 'pack', channelId: 'c', payload: { big: 'x'.repeat(40_000) }
  }), null);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(snapshotSession(state, {
    kind: 'pack', channelId: 'c', payload: cyclic
  }), null);
  assert.equal(recoveryStats(state).active, 0);
});

test('appendPlanLine inserts clapback as next line; completeSession forgets', () => {
  const state = {};
  snapshotPack(state, {
    id: 'p', channelId: 'c1', now: T0,
    plan: [{ label: 'xo', text: 'one' }, { label: 'xo', text: 'two' }]
  });
  beginStep(state, 'p', { now: T0 });
  markSent(state, 'p', { step: 0, now: T0 });
  appendPlanLine(state, 'p', { label: 'vex', text: 'clapback' },
    { insertAtStep: true });
  const snap = state.recovery.sessions.p;
  assert.equal(nextLine(snap).text, 'clapback');
  assert.deepEqual(remainingLines(snap).map((l) => l.text), ['clapback', 'two']);
  assert.equal(completeSession(state, 'p'), true);
  assert.equal(completeSession(state, 'p'), false);
});

test('export/import round-trip and malformed slice repair', () => {
  const state = {};
  snapshotSession(state, {
    id: 'x', kind: 'activity', channelId: 'c1', now: T0,
    plan: [{ label: 'xo', text: 'hi' }]
  });
  const json = exportRecovery(state);
  const target = {};
  assert.ok(importRecovery(target, json));
  assert.equal(target.recovery.sessions.x.kind, 'activity');
  assert.equal(importRecovery(target, '{nope'), null);
  const broken = { recovery: { sessions: { bad: { kind: 'nope' } }, closed: [] } };
  ensureRecoveryState(broken);
  assert.deepEqual(broken.recovery.sessions, {});
  assert.deepEqual(broken.recovery.closed, {});
});

// State integration: slices ensured on load + migrate, flushState
// writes synchronously. Env first — core.js exits without it.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-recovery-'));
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '123456789012345678';
process.env.DATA_DIR = dataDir;
process.env.TOKENS_KEY ??= 'test-tokens-key';
const { state, migrateState, flushState } = await import('../src/state.js');
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('state.js ensures recovery/alerts/backups slices; flushState is sync', () => {
  assert.ok(state.recovery && state.alerts && state.backups);
  assert.equal(state.alerts.enabled, true);
  assert.equal(state.backups.keep, 10);
  const legacy = { channels: {}, guilds: {}, stateVersion: 7 };
  assert.equal(migrateState(legacy), true);
  assert.ok(legacy.recovery && legacy.alerts && legacy.backups);
  assert.equal(legacy.stateVersion, 7, 'no version bump from cluster B');
  assert.equal(migrateState(legacy), false, 'migration idempotent');
  snapshotSession(state, {
    id: 'flush-check', kind: 'convo', channelId: 'c1',
    plan: [{ label: 'xo', text: 'hi' }]
  });
  flushState();
  const raw = fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8');
  assert.ok(raw.startsWith('enc:v1:'), 'state sealed at rest');
  completeSession(state, 'flush-check');
  flushState();
});
