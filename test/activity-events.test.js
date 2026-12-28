// Activity engine + events: scheduler decisions, effectiveness
// learning, event scheduling, trivia, bracket, votes, chaos hour,
// and storage bounds. Conversation-first interventions; no
// mini-games/duels, no prediction-bets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENT_TYPES, EVENT_TYPE_LIST, INTERVENTION_KINDS, MAX_EVENT_HISTORY,
  MAX_INTERVENTION_HISTORY, TRIVIA_BANK, activityAnalytics, activityStats,
  advanceBracket, bracketChampion, castVote, checkTriviaAnswer,
  createBracket, currentMatch, dueEvents, endEvent, ensureActivityState,
  eventAnnouncement, eventExpired, eventRecap, isChaosHour, pickIntervention,
  readServerState, recordIntervention,
  recordInterventionOutcome, setEventEnabled, setInterventionEnabled,
  startEvent, tallyVotes, triviaRound, weekKeyFor
} from '../src/activity.js';
import * as activity from '../src/activity.js';

// Deterministic rng for reproducible picks.
const seeded = (seed = 1) => {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const NOW = Date.UTC(2026, 11, 28, 18, 0, 0); // a Monday evening UTC

test('readServerState labels dead/quiet/active/popping/vc-live', () => {
  assert.equal(readServerState({ humansActive30m: 0, messagesLastHour: 0, vcHumans: 0 }), 'dead');
  assert.equal(readServerState({ humansActive30m: 1, messagesLastHour: 4, vcHumans: 0 }), 'quiet');
  assert.equal(readServerState({ humansActive30m: 2, messagesLastHour: 12, vcHumans: 0 }), 'quiet');
  assert.equal(readServerState({ humansActive30m: 4, messagesLastHour: 40, vcHumans: 0 }), 'active');
  assert.equal(readServerState({ humansActive30m: 10, messagesLastHour: 90, vcHumans: 0 }), 'popping');
  assert.equal(readServerState({ humansActive30m: 2, messagesLastHour: 10, vcHumans: 3 }), 'vc-live');
  assert.equal(readServerState({}), 'dead');
});

test('pickIntervention: dead chat gets a revival kind, never none', () => {
  const rng = seeded(7);
  for (let i = 0; i < 50; i++) {
    const pick = pickIntervention('dead', { now: NOW, rng, exploration: 0 });
    assert.ok(['question', 'debate', 'trend-topic', 'hot-take', 'poll', 'story', 'wyr', 'trivia', 'game']
      .includes(pick.kind), pick.kind);
    assert.ok(pick.cooldownMs > 0);
    assert.match(pick.reason, /dead/);
  }
});

test('pickIntervention: conversation dominates, game/wyr/trivia rare', () => {
  // Debate/question/trend-topic/hot-take carry the rotation in dead
  // and quiet rooms; game-ish kinds are rare seasoning, and bounded
  // exploration never lands on them either.
  const CONVO = ['debate', 'question', 'trend-topic', 'hot-take'];
  const RARE = ['game', 'wyr', 'trivia'];
  for (const label of ['dead', 'quiet']) {
    for (const exploration of [0, 0.6]) {
      const rng = seeded(3);
      const counts = {};
      for (let i = 0; i < 600; i++) {
        const { kind } = pickIntervention(label, { now: NOW, rng, exploration });
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
      const convo = CONVO.reduce((n, k) => n + (counts[k] ?? 0), 0);
      const rare = RARE.reduce((n, k) => n + (counts[k] ?? 0), 0);
      assert.ok(convo > 600 * 0.7, `${label} exploration=${exploration} convo ${convo}/600`);
      assert.ok(rare < 600 * 0.12, `${label} exploration=${exploration} rare ${rare}/600`);
      assert.ok(!counts.none && !counts['vc-invite'], label);
    }
  }
  const rng = seeded(3);

  let invites = 0;
  for (let i = 0; i < 200; i++) {
    if (pickIntervention('vc-live', { now: NOW, rng, exploration: 0, hasVc: true }).kind === 'vc-invite') invites++;
  }
  assert.ok(invites > 50, `vc-invite picked ${invites}/200`);
  // No voice channel available -> never invite people to nowhere.
  for (let i = 0; i < 50; i++) {
    assert.notEqual(pickIntervention('vc-live', { now: NOW, rng, hasVc: false }).kind, 'vc-invite');
  }
});

test('pickIntervention: active/popping mostly stays out of the way', () => {
  const rng = seeded(11);
  let noneActive = 0; let nonePopping = 0;
  for (let i = 0; i < 400; i++) {
    if (pickIntervention('active', { now: NOW, rng, exploration: 0 }).kind === 'none') noneActive++;
    if (pickIntervention('popping', { now: NOW, rng, exploration: 0 }).kind === 'none') nonePopping++;
  }
  assert.ok(noneActive > 200, `active none ${noneActive}/400`);
  assert.ok(nonePopping > 300, `popping none ${nonePopping}/400`);
  // Even exploration never interrupts a popping room with a game.
  for (let i = 0; i < 100; i++) {
    const kind = pickIntervention('popping', { now: NOW, rng, exploration: 0.6 }).kind;
    assert.ok(['none', 'hot-take'].includes(kind), kind);
  }
});

test('pickIntervention: new members pull welcome-back into dead chat', () => {
  const rng = seeded(5);
  let welcomes = 0;
  for (let i = 0; i < 200; i++) {
    if (pickIntervention('dead', { now: NOW, rng, exploration: 0, newMembers: 2 }).kind === 'welcome-back') welcomes++;
  }
  assert.ok(welcomes > 10, `welcome-back ${welcomes}/200`);
});

test('pickIntervention: disabled, active-hours off, per-kind toggles', () => {
  assert.equal(pickIntervention('dead', { now: NOW, enabled: false }).kind, 'none');
  assert.equal(pickIntervention('dead', { now: NOW, activeHoursOff: true }).kind, 'none');
  assert.equal(pickIntervention('dead', { now: NOW, inActiveHours: false }).kind, 'none');
  const state = ensureActivityState({});
  state.config.enabled = false;
  assert.equal(pickIntervention('dead', { now: NOW, activityState: state }).kind, 'none');
  state.config.enabled = true;
  setInterventionEnabled(state, 'question', false);
  const rng = seeded(9);
  for (let i = 0; i < 100; i++) {
    assert.notEqual(
      pickIntervention('dead', { now: NOW, rng, activityState: state }).kind, 'question');
  }
});

test('pickIntervention: global + per-kind cooldowns block and report retry', () => {
  const global = pickIntervention('dead', {
    now: NOW, cooldowns: { globalUntil: NOW + 10 * 60_000, byKind: {} }
  });
  assert.equal(global.kind, 'none');
  assert.equal(global.retryAfterMs, 10 * 60_000);

  const recent = pickIntervention('dead', { now: NOW, lastBotActionAt: NOW - 60_000 });
  assert.equal(recent.kind, 'none'); // default 30m global gap

  // Every dead-chat kind on cooldown -> none with earliest retry.
  const byKind = Object.fromEntries(INTERVENTION_KINDS.map((k) => [k, NOW + 5 * 60_000]));
  const blocked = pickIntervention('dead', { now: NOW, cooldowns: { globalUntil: 0, byKind } });
  assert.equal(blocked.kind, 'none');
  assert.equal(blocked.retryAfterMs, 5 * 60_000);

  // One kind cooling down just removes it from the pool.
  const rng = seeded(2);
  for (let i = 0; i < 100; i++) {
    assert.notEqual(pickIntervention('dead', {
      now: NOW, rng, cooldowns: { byKind: { question: NOW + 60_000 } }
    }).kind, 'question');
  }
});

test('recordIntervention sets cooldowns + bounded history', () => {
  const state = ensureActivityState({});
  recordIntervention(state, { kind: 'question', channelId: 'c1', at: NOW });
  assert.equal(state.effectiveness.question.tried, 1);
  assert.ok(state.cooldowns.globalUntil > NOW);
  assert.ok(state.cooldowns.byKind.question > state.cooldowns.globalUntil);
  assert.equal(recordIntervention(state, { kind: 'bogus', at: NOW }), null);
  for (let i = 0; i < MAX_INTERVENTION_HISTORY + 40; i++) {
    recordIntervention(state, { kind: 'poll', at: NOW + i });
  }
  assert.equal(state.interventions.length, MAX_INTERVENTION_HISTORY);
});

test('effectiveness learning: scores move, picks follow, variety survives', () => {
  const state = ensureActivityState({});
  // Questions always land, stories always flop.
  for (let i = 0; i < 30; i++) {
    recordIntervention(state, { kind: 'question', at: NOW + i });
    recordInterventionOutcome(state, { kind: 'question', humanReplies: 4, withinMs: 5 * 60_000 });
    recordIntervention(state, { kind: 'story', at: NOW + i });
    recordInterventionOutcome(state, { kind: 'story', humanReplies: 0, withinMs: 30 * 60_000 });
  }
  assert.ok(state.effectiveness.question.score > 0.85);
  assert.ok(state.effectiveness.story.score < 0.15);
  assert.equal(state.effectiveness.question.avgReplies, 4);

  const rng = seeded(21);
  const counts = {};
  for (let i = 0; i < 600; i++) {
    const { kind } = pickIntervention('dead', {
      now: NOW, rng, effectiveness: state.effectiveness
    });
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  assert.ok(counts.question > counts.story * 3,
    `question ${counts.question} vs story ${counts.story}`);
  // Bounded exploration + bounded weights: no total collapse.
  assert.ok(Object.keys(counts).length >= 5, JSON.stringify(counts));
  assert.ok(counts.question < 450, `question collapsed: ${counts.question}/600`);
});

test('effectiveness: late replies discounted, counters decay-bounded', () => {
  const state = ensureActivityState({});
  recordInterventionOutcome(state, { kind: 'poll', humanReplies: 3, withinMs: 3 * 60 * 60_000 });
  assert.ok(state.effectiveness.poll.replyEvents < 0.2);
  for (let i = 0; i < 500; i++) {
    recordIntervention(state, { kind: 'wyr', at: NOW + i });
    recordInterventionOutcome(state, { kind: 'wyr', humanReplies: 1, withinMs: 60_000 });
  }
  assert.ok(state.effectiveness.wyr.tried <= 220,
    `tried grew unbounded: ${state.effectiveness.wyr.tried}`);
  assert.ok(state.effectiveness.wyr.score > 0.8);
});

test('activityAnalytics + activityStats shapes for doctor/panel', () => {
  const state = ensureActivityState({});
  for (let i = 0; i < 5; i++) {
    recordIntervention(state, { kind: 'trivia', at: NOW + i });
    recordInterventionOutcome(state, { kind: 'trivia', humanReplies: 2, withinMs: 60_000 });
    recordIntervention(state, { kind: 'roast', at: NOW + i });
    recordInterventionOutcome(state, { kind: 'roast', humanReplies: 0, withinMs: 60_000 });
  }
  const a = activityAnalytics(state);
  assert.equal(a.totals.tried, 10);
  assert.equal(a.perKind.trivia.tried, 5);
  assert.equal(a.perKind.trivia.replyRate, 1);
  assert.equal(a.best.kind, 'trivia');
  assert.equal(a.worst.kind, 'roast');
  assert.equal(a.kinds.length, INTERVENTION_KINDS.length);
  const stats = activityStats(state);
  assert.equal(stats.bestKind, 'trivia');
  assert.equal(stats.interventions, 10);
  assert.equal(stats.activeEvent, null);
});

test('ensureActivityState fills defaults, preserves toggles, prunes junk', () => {
  const state = ensureActivityState({
    config: { interventions: { roast: false }, scheduler: { exploration: 9 } },
    effectiveness: { question: { tried: 3, outcomes: 3, replyEvents: 3 }, bogus: { tried: 9 } },
    events: { config: { 'trivia-night': { enabled: false } }, history: [{ type: 'nope' }] }
  });
  assert.equal(state.config.interventions.roast, false);
  assert.equal(state.config.interventions.question, true);
  assert.equal(state.config.scheduler.exploration, 0.6); // clamped
  assert.equal(state.effectiveness.bogus, undefined);
  assert.ok(state.effectiveness.question.score > 0.5);
  assert.equal(state.events.config['trivia-night'].enabled, false);
  assert.equal(state.events.config['daily-question'].enabled, true);
  assert.equal(state.events.history.length, 0);
  // Root-state form delegates to .activity.
  const root = { activity: {} };
  const inner = ensureActivityState(root);
  assert.equal(inner, root.activity);
  assert.ok(inner.events.config['chaos-hour']);
});

test('EVENT_TYPES: all seven, each described + scheduled + gated', () => {
  assert.deepEqual([...EVENT_TYPE_LIST].sort(), [
    'bot-of-week', 'chaos-hour', 'daily-question', 'debate-league',
    'roast-tournament', 'trivia-night', 'wyr-marathon'
  ]);
  for (const type of EVENT_TYPE_LIST) {
    const meta = EVENT_TYPES[type];
    assert.ok(meta.description.length > 20, type);
    assert.ok(['daily', 'weekly', 'weekend'].includes(meta.schedule.kind), type);
    assert.ok(meta.durationMs > 0 && meta.minHumans >= 1, type);
  }
});

test('dueEvents respects schedule, toggles, lastRun, minHumans, active', () => {
  const state = ensureActivityState({});
  // Monday 17:30 -> daily question due, nothing weekly/weekend.
  let due = dueEvents(state, { now: NOW, dayOfWeek: 1, hour: 17, minute: 30, humans: 5 });
  assert.deepEqual(due.map((d) => d.type), ['daily-question']);
  // Too early.
  assert.equal(dueEvents(state, { now: NOW, dayOfWeek: 1, hour: 10, humans: 5 }).length, 0);
  // Friday 20:15 -> trivia night (and chaos hour window).
  due = dueEvents(state, { now: NOW, dayOfWeek: 5, hour: 20, minute: 15, humans: 5 });
  assert.ok(due.some((d) => d.type === 'trivia-night'));
  assert.ok(due.some((d) => d.type === 'chaos-hour'));
  // Not enough humans for trivia.
  due = dueEvents(state, { now: NOW, dayOfWeek: 5, hour: 20, minute: 15, humans: 1 });
  assert.ok(!due.some((d) => d.type === 'trivia-night'));
  // Disabled type never due.
  setEventEnabled(state, 'trivia-night', false);
  due = dueEvents(state, { now: NOW, dayOfWeek: 5, hour: 20, minute: 15, humans: 9 });
  assert.ok(!due.some((d) => d.type === 'trivia-night'));
  // Ran an hour ago -> not due again today.
  state.events.lastRun['daily-question'] = NOW - 60 * 60_000;
  due = dueEvents(state, { now: NOW, dayOfWeek: 1, hour: 17, minute: 30, humans: 5 });
  assert.ok(!due.some((d) => d.type === 'daily-question'));
  // An active event blocks new ones (maxConcurrent 1).
  startEvent(state, 'daily-question', { now: NOW, topic: 'pineapple pizza?' });
  assert.equal(dueEvents(state, { now: NOW, dayOfWeek: 5, hour: 20, humans: 9 }).length, 0);
  // Whole events system off.
  const off = ensureActivityState({ config: { events: { enabled: false } } });
  assert.equal(dueEvents(off, { now: NOW, dayOfWeek: 1, hour: 17, humans: 9 }).length, 0);
});

test('startEvent/endEvent: announcement, recap, history cap, expiry', () => {
  const state = ensureActivityState({});
  const active = startEvent(state, 'trivia-night', {
    now: NOW, topic: 'anime edition', participants: ['a', 'b', 'c'], rng: seeded(1)
  });
  assert.equal(active.type, 'trivia-night');
  assert.match(active.announcement, /trivia/);
  assert.equal(active.endsAt, NOW + EVENT_TYPES['trivia-night'].durationMs);
  assert.equal(state.events.lastRun['trivia-night'], NOW);
  // Second start while active is refused.
  assert.equal(startEvent(state, 'daily-question', { now: NOW }), null);
  assert.equal(eventExpired(state, NOW + 61 * 60_000), true);
  assert.equal(eventExpired(state, NOW + 10 * 60_000), false);

  const ended = endEvent(state, { now: NOW + 3600_000, results: { winner: 'a', score: 7 } });
  assert.match(ended.recap, /trivia over: a/);
  assert.equal(state.events.active, null);
  assert.equal(state.events.history.length, 1);
  assert.equal(state.events.history[0].results.winner, 'a');
  assert.equal(endEvent(state, { now: NOW }), null);

  // History is bounded no matter how many events run.
  for (let i = 0; i < MAX_EVENT_HISTORY + 25; i++) {
    startEvent(state, 'daily-question', { now: NOW + i * 1000, force: true });
    endEvent(state, { now: NOW + i * 1000 + 1, results: {} });
  }
  assert.equal(state.events.history.length, MAX_EVENT_HISTORY);
  assert.equal(startEvent(state, 'bogus-event', { now: NOW }), null);
});

test('trivia bank: 50+ questions, valid answers, round + checking', () => {
  assert.ok(TRIVIA_BANK.length >= 50, `bank has ${TRIVIA_BANK.length}`);
  const ids = new Set();
  for (const q of TRIVIA_BANK) {
    assert.ok(!ids.has(q.id)); ids.add(q.id);
    assert.equal(q.choices.length, 4);
    assert.equal(q.choices[q.answer], q.answerText);
  }
  const round = triviaRound(seeded(4), []);
  assert.equal(round.choices.length, 4);
  assert.equal(round.choices[round.answer], round.answerText);
  assert.equal(checkTriviaAnswer(round, round.answer), true);
  assert.equal(checkTriviaAnswer(round, 'abcd'[round.answer]), true);
  assert.equal(checkTriviaAnswer(round, round.answerText), true);
  assert.equal(checkTriviaAnswer(round, `its ${round.answerText} obviously`), true);
  const wrong = round.choices.find((c) => c !== round.answerText);
  assert.equal(checkTriviaAnswer(round, wrong), false);
  assert.equal(checkTriviaAnswer(round, ''), false);
  assert.equal(checkTriviaAnswer('nope', 'tokyo'), false);
  // Used ids are avoided until the bank is exhausted.
  const used = TRIVIA_BANK.filter((q) => q.id !== round.id).map((q) => q.id);
  assert.equal(triviaRound(seeded(4), used).id, round.id);
  const recycled = triviaRound(seeded(4), TRIVIA_BANK.map((q) => q.id));
  assert.ok(recycled.id);
  // Category filter.
  assert.equal(triviaRound({ rng: seeded(2), category: 'anime' }).category, 'anime');
});

test('roast bracket: single elim to a champion, byes, invalid winners', () => {
  const bracket = createBracket(['a', 'b', 'c', 'd']);
  assert.equal(bracket.rounds[0].length, 2);
  assert.equal(currentMatch(bracket).a, 'a');
  assert.equal(advanceBracket(bracket, 'zzz').advanced, false);
  assert.equal(advanceBracket(bracket, 'c').advanced, false); // not in current match
  advanceBracket(bracket, 'a');
  const semi = advanceBracket(bracket, 'd');
  assert.equal(semi.champion, null);
  assert.deepEqual([semi.nextMatch.a, semi.nextMatch.b], ['a', 'd']);
  const final = advanceBracket(bracket, 'd');
  assert.equal(final.champion, 'd');
  assert.equal(bracketChampion(bracket), 'd');
  assert.equal(advanceBracket(bracket, 'a').advanced, false); // already crowned

  // Odd field: top seed gets a bye, still ends with one champion.
  const odd = createBracket(['x', 'y', 'z']);
  assert.equal(odd.rounds[0][0].bye, true);
  advanceBracket(odd, 'z');
  assert.equal(advanceBracket(odd, 'x').champion, 'x');
  assert.equal(createBracket(['solo']).champion, 'solo');
  assert.equal(createBracket([]).champion, null);

  // Through activity state (roast tournament event wires the bracket).
  const state = ensureActivityState({});
  startEvent(state, 'roast-tournament', { now: NOW, participants: ['p', 'q'] });
  assert.ok(state.events.bracket);
  advanceBracket(state, 'q');
  assert.equal(bracketChampion(state), 'q');
  const ended = endEvent(state, { now: NOW + 1000, results: {} });
  assert.equal(ended.results.winner, 'q'); // champion auto-fills recap
});

test('prediction-bets: removed entirely, legacy state dropped', () => {
  // No APIs, no event type, no lines.
  for (const name of ['openPrediction', 'placeBet', 'settlePrediction', 'predictionOdds']) {
    assert.equal(activity[name], undefined, name);
  }
  assert.equal(activity.MAX_BETS, undefined);
  assert.equal(activity.MAX_PREDICTION_HISTORY, undefined);
  assert.ok(!EVENT_TYPE_LIST.includes('prediction'));
  assert.equal(eventAnnouncement('prediction', { rng: seeded(1) }), null);
  assert.equal(eventRecap('prediction', { winner: 'sam' }, { rng: seeded(1) }), null);
  const state = ensureActivityState({});
  assert.equal(startEvent(state, 'prediction', { now: NOW, topic: 'who wins' }), null);
  assert.equal(setEventEnabled(state, 'prediction', true), false);
  assert.equal('predictionOpen' in activityStats(state), false);
  // Legacy saves carrying prediction state/config/history get cleaned.
  const legacy = ensureActivityState({
    events: {
      predictions: { active: { question: 'q', options: ['a', 'b'], bets: {} }, history: [{}] },
      config: { prediction: { enabled: true, schedule: { kind: 'weekend', days: [6], hour: 15, minute: 0 } } },
      active: { type: 'prediction', endsAt: NOW + 1000 },
      history: [{ type: 'prediction' }],
      lastRun: { prediction: NOW }
    }
  });
  assert.equal(legacy.events.predictions, undefined);
  assert.equal(legacy.events.config.prediction, undefined);
  assert.equal(legacy.events.active, null);
  assert.equal(legacy.events.history.length, 0);
  assert.equal(legacy.events.lastRun.prediction, undefined);
});

test('bot-of-week votes: one per user, switching moves the vote, tally', () => {
  const state = ensureActivityState({});
  castVote(state, 'u1', 'jarvis', '2026-W52');
  castVote(state, 'u2', 'jarvis', '2026-W52');
  castVote(state, 'u3', 'friday', '2026-W52');
  let tally = tallyVotes(state, '2026-W52');
  assert.equal(tally.winner, 'jarvis');
  assert.equal(tally.total, 3);
  assert.deepEqual(tally.counts, { jarvis: 2, friday: 1 });
  // Same user voting again switches instead of stacking.
  const switched = castVote(state, 'u1', 'friday', '2026-W52');
  assert.equal(switched.changed, true);
  tally = tallyVotes(state, '2026-W52');
  assert.deepEqual(tally.counts, { jarvis: 1, friday: 2 });
  assert.equal(tally.winner, 'friday');
  assert.equal(tally.total, 3);
  // Weeks are independent and bounded.
  for (let w = 1; w <= 12; w++) castVote(state, 'u9', 'edith', `2027-W${String(w).padStart(2, '0')}`);
  assert.ok(Object.keys(state.events.votes).length <= 8);
  assert.match(weekKeyFor(new Date(2026, 11, 28)), /^2026-W\d{2}$/);
});

test('chaos hour: weekend window, toggles, wrap-midnight, state form', () => {
  const cfg = { enabled: true, days: [5, 6], startHour: 20, endHour: 21 };
  assert.equal(isChaosHour(cfg, { dayOfWeek: 5, hour: 20 }), true);  // Fri 8pm
  assert.equal(isChaosHour(cfg, { dayOfWeek: 6, hour: 20 }), true);  // Sat 8pm
  assert.equal(isChaosHour(cfg, { dayOfWeek: 5, hour: 21 }), false); // window over
  assert.equal(isChaosHour(cfg, { dayOfWeek: 1, hour: 20 }), false); // Monday
  assert.equal(isChaosHour({ ...cfg, enabled: false }, { dayOfWeek: 5, hour: 20 }), false);
  // Wrap past midnight.
  const late = { enabled: true, days: [6], startHour: 23, endHour: 1 };
  assert.equal(isChaosHour(late, { dayOfWeek: 6, hour: 23 }), true);
  assert.equal(isChaosHour(late, { dayOfWeek: 6, hour: 0 }), true);
  assert.equal(isChaosHour(late, { dayOfWeek: 6, hour: 12 }), false);
  // Activity-state form respects the event toggle.
  const state = ensureActivityState({});
  assert.equal(isChaosHour(state, { dayOfWeek: 5, hour: 20 }), true);
  setEventEnabled(state, 'chaos-hour', false);
  assert.equal(isChaosHour(state, { dayOfWeek: 5, hour: 20 }), false);
  // Scheduler leans chaotic during chaos hour but still respects popping.
  const rng = seeded(13);
  let roasts = 0;
  for (let i = 0; i < 300; i++) {
    if (pickIntervention('quiet', { now: NOW, rng, exploration: 0, vibe: 'chaotic', chaosHour: true }).kind === 'roast') roasts++;
  }
  assert.ok(roasts > 30, `chaos roasts ${roasts}/300`);
});

test('tone: no corny/dorkish lines anywhere user-facing', () => {
  // Jiah, hard rule: dry, short, lowercase, a little mean. Nothing
  // brand-account, school-assembly, motivational, or slang-stuffed.
  const BANNED = [
    /\bxd\b/i, /\brawr\b/i, /\buwu\b/i, /\bowo\b/i, /\byeet\b/i,
    /\bdab\b/i, /on fleek/i, /brainrot/i, /\bskibidi\b/i, /\bsigma\b/i,
    /\bgyatt\b/i, /\bfam\b/i, /squad goals/i, /\bvibes?\b/i,
    /let'?s (go|get)/i, /get ready/i, /\bamazing\b/i, /\bawesome\b/i,
    /\bepic\b/i, /\bparty\b/i, /no mercy/i, /mercy off/i, /zero mercy/i,
    /bragging rights/i, /regularly scheduled/i, /hit the books/i,
    /take notes/i, /champion behavior/i, /nobody is safe/i,
    /fence sitting/i, /put your .* where your mouth/i, /losers split/i,
    /clout has changed/i, /stays humble/i, /believers?\b/i, /takes it/i,
    /just dropped/i, /turn it all the way up/i, /no chill/i,
    /you got this/i, /believe in yourself/i, /stay positive/i,
    /[\u{1F300}-\u{1FAFF}]/u, /[\u{2600}-\u{27BF}]/u, /!/
  ];
  const lines = [];
  for (const type of EVENT_TYPE_LIST) {
    lines.push(EVENT_TYPES[type].description.toLowerCase());
    for (let seed = 1; seed <= 6; seed++) {
      lines.push(eventAnnouncement(type, { topic: 'test topic', rng: seeded(seed) }));
      lines.push(eventAnnouncement(type, { rng: seeded(seed) }));
      lines.push(eventRecap(type, { winner: 'someone' }, { rng: seeded(seed) }));
      lines.push(eventRecap(type, {}, { rng: seeded(seed) }));
    }
  }
  // Roast tournament stays a scheduled event, but its lines carry no
  // 1v1 duel framing.
  const roastLines = [
    EVENT_TYPES['roast-tournament'].description.toLowerCase(),
    ...[1, 2, 3].map((seed) => eventAnnouncement('roast-tournament', { rng: seeded(seed) })),
    eventRecap('roast-tournament', { winner: 'someone' }, { rng: seeded(1) })
  ];
  for (const line of roastLines) {
    assert.doesNotMatch(line, /\bduel\b|\bvs\b|versus|1v1|\bmatch\b|head.to.head/i, line);
  }
  lines.push(...roastLines);
  // Scheduler reasons are panel-facing; same rule.
  for (const label of ['dead', 'quiet', 'active', 'popping', 'vc-live']) {
    lines.push(pickIntervention(label, { now: NOW, rng: seeded(1) }).reason);
  }
  for (const line of lines) {
    assert.ok(line && line.length <= 90, `too long: ${line}`);
    assert.equal(line, line.toLowerCase(), `not lowercase: ${line}`);
    for (const pattern of BANNED) {
      assert.doesNotMatch(line, pattern, `banned ${pattern} in: ${line}`);
    }
  }
});
