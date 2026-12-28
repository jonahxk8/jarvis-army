// Conversation joining & debate participation: thread reading, entry
// back-off rules, dry entry lines, debate sides/points/rebuttals.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeThread, assignRoles, challengeLine, concedeLine, converseStats,
  detectStance, dropItDecision, ensureConverseState, entryDecision,
  entryLine, escalateDecision, followUpDue, forgetConverseUser, isCorny,
  rebuttalLine, recordPoint, startOrJoinDebate, syncFollowUps,
  threadShare, threadShareOk, trackUnanswered, ENTRY_STYLES
} from '../src/converse.js';

const NOW = 1_700_000_000_000;
const msg = (authorId, name, text, at, bot = false) =>
  ({ authorId, name, text, at, bot });
const rng0 = () => 0;

const pizzaThread = () => analyzeThread([
  msg('u1', 'Sam', 'pineapple pizza is elite and i will die on this hill', NOW - 120_000),
  msg('u2', 'Jo', 'pineapple pizza is cooked, fruit on pizza is a crime', NOW - 90_000),
  msg('u1', 'Sam', 'pineapple pizza haters have never actually tried it properly', NOW - 60_000),
  msg('u2', 'Jo', 'i hate pineapple pizza, the texture alone ruins it', NOW - 30_000)
], { now: NOW });

test('analyzeThread: topic, participants, stance sides, debate active', () => {
  const t = pizzaThread();
  assert.match(t.topic, /pineapple|pizza/);
  assert.equal(t.humanCount, 2);
  assert.equal(t.botCount, 0);
  assert.equal(t.debate.active, true);
  assert.equal(t.debate.sides.u1, 'for');
  assert.equal(t.debate.sides.u2, 'against');
  assert.equal(t.lastHumanAt, NOW - 30_000);
  assert.equal(t.seriousness.serious, false);
});

test('detectStance: negation flips like/hate/valid/cooked', () => {
  assert.equal(detectStance('pineapple pizza is elite').stance, 'for');
  assert.equal(detectStance('pineapple pizza is cooked').stance, 'against');
  assert.equal(detectStance('i dont like pineapple pizza').stance, 'against');
  assert.equal(detectStance('pineapple pizza is not trash').stance, 'for');
  assert.equal(detectStance('not a fan of pineapple pizza').stance, 'against');
  assert.equal(detectStance('pineapple pizza exists').stance, 'neutral');
});

test('analyzeThread: seriousness venting/personal/support, flow, energy', () => {
  const vent = analyzeThread([
    msg('u1', 'Sam', 'i need to vent, my girlfriend broke up with me and ive been crying all day', NOW - 60_000),
    msg('u2', 'Jo', 'oh no what happened', NOW - 30_000)
  ], { now: NOW });
  assert.equal(vent.seriousness.serious, true);
  assert.ok(['venting', 'personal'].includes(vent.seriousness.kind));

  const fast = analyzeThread(
    Array.from({ length: 9 }, (_, i) =>
      msg(`u${i % 3}`, `P${i % 3}`, `ranked queue message number ${i}`, NOW - (8 - i) * 3_000)),
    { now: NOW });
  assert.ok(fast.flowRate > 10, `flowRate ${fast.flowRate}`);
  assert.equal(fast.humanCount, 3);
  assert.ok(fast.energy > 0.3);
});

test('analyzeThread: unanswered questions only when nobody replied', () => {
  const t = analyzeThread([
    msg('u1', 'Sam', 'ranked is pain tonight honestly', NOW - 90_000),
    msg('u2', 'Jo', 'why does ranked matchmaking hate me specifically?', NOW - 60_000)
  ], { now: NOW });
  assert.equal(t.unansweredQuestions.length, 1);
  assert.equal(t.unansweredQuestions[0].authorId, 'u2');
  const answered = analyzeThread([
    msg('u2', 'Jo', 'why does ranked matchmaking hate me specifically?', NOW - 60_000),
    msg('u1', 'Sam', 'because u queue at 3am', NOW - 30_000)
  ], { now: NOW });
  assert.equal(answered.unansweredQuestions.length, 0);
});

const bot = (personality) => ({ id: 'b1', label: 'jarvis', personality });
const joinCtx = (extra = {}) => ({
  channelAllowed: true, interact: true, vibe: 'normal',
  now: NOW, rng: rng0, ...extra
});

test('entryDecision: joins a normal debate, delay bounded', () => {
  const d = entryDecision(pizzaThread(), bot({ archetype: 'instigator' }), joinCtx());
  assert.equal(d.join, true);
  assert.equal(d.style, 'call-out');
  assert.ok(d.delayMs >= 600 && d.delayMs <= 12_000);
});

test('entryDecision: every back-off hard rule', () => {
  const t = pizzaThread();
  assert.equal(entryDecision(t, bot(), joinCtx({ channelAllowed: false })).reason,
    'channel-not-allowed');
  assert.equal(entryDecision(t, bot(), joinCtx({ interact: false })).reason,
    'interact-off');
  assert.equal(entryDecision(t, bot(), joinCtx({ cooldownUntil: NOW + 60_000 })).reason,
    'cooldown');
  assert.equal(entryDecision(t, bot(), joinCtx({ battery: 10 })).reason, 'low-battery');
  assert.equal(entryDecision(t, bot(), joinCtx({ battery: 0.1 })).reason, 'low-battery');

  const serious = analyzeThread([
    msg('u1', 'Sam', 'i need to vent, my dad is in hospital and im overwhelmed', NOW - 30_000),
    msg('u2', 'Jo', 'im here, talk to me', NOW - 10_000)
  ], { now: NOW });
  assert.equal(entryDecision(serious, bot({ archetype: 'instigator' }), joinCtx()).join, false);

  const botHeavy = analyzeThread([
    msg('u1', 'Sam', 'pineapple pizza is elite', NOW - 50_000),
    msg('b1', 'jarvis', 'pineapple pizza discourse', NOW - 40_000, true),
    msg('b2', 'jarvis2', 'pineapple pizza again', NOW - 30_000, true),
    msg('b3', 'jarvis3', 'pizza pizza pizza', NOW - 20_000, true),
    msg('u2', 'Jo', 'pineapple pizza is cooked', NOW - 10_000)
  ], { now: NOW });
  assert.ok(botHeavy.botShare > 0.4);
  assert.equal(entryDecision(botHeavy, bot(), joinCtx()).reason, 'bot-share-cap');

  const flowing = analyzeThread(
    Array.from({ length: 12 }, (_, i) =>
      msg(`u${i % 4}`, `P${i % 4}`, `ranked queue is moving fast ${i}`, NOW - (11 - i) * 2_000)),
    { now: NOW });
  assert.equal(entryDecision(flowing, bot(), joinCtx()).reason, 'humans-flowing');

  const stale = analyzeThread([
    msg('u1', 'Sam', 'pineapple pizza is elite', NOW - 60 * 60_000)
  ], { now: NOW });
  assert.equal(entryDecision(stale, bot(), joinCtx()).reason, 'stale-thread');
  assert.equal(entryDecision(analyzeThread([], { now: NOW }), bot(), joinCtx()).reason,
    'no-humans');
  // Chill vibe + unlucky roll = pass, not forced entry.
  assert.equal(entryDecision(t, bot(), joinCtx({ vibe: 'chill', rng: () => 0.99 })).reason,
    'passed');
});

test('entryDecision: named bot joins, but never past allowlist/interact', () => {
  const serious = analyzeThread([
    msg('u1', 'Sam', 'i need to vent, my girlfriend broke up with me, crying rn', NOW - 30_000)
  ], { now: NOW });
  const d = entryDecision(serious, bot({ archetype: 'instigator' }),
    joinCtx({ namedBot: true, cooldownUntil: NOW + 99_999, battery: 1 }));
  assert.equal(d.join, true);
  assert.equal(d.style, 'mediator'); // support only, no debate entry
  assert.equal(d.reason, 'named-support');
  assert.equal(entryDecision(serious, bot(),
    joinCtx({ namedBot: true, channelAllowed: false })).join, false);
  assert.equal(entryDecision(serious, bot(),
    joinCtx({ namedBot: true, interact: false })).join, false);
});

test('entryDecision: style by personality', () => {
  const t = pizzaThread();
  const style = (p, extra = {}) =>
    entryDecision(t, bot(p), joinCtx(extra)).style;
  assert.equal(style({ archetype: 'instigator' }), 'call-out');
  assert.equal(style({ archetype: 'dry' }), 'reactor');
  assert.equal(style({ archetype: 'quiet-observer' }), 'reactor');
  assert.equal(style({ archetype: 'wholesome-real' }), 'mediator');
  assert.equal(style('instigator'), 'call-out'); // string personality
  // Strong opinion against the majority -> devil's advocate.
  assert.equal(style({ archetype: 'chill', mean: 0.8 }, { opinionScore: -0.9 }),
    'devils-advocate'); // tied sides read as 'for' majority; bot is against
});

test('entryLine: references topic or a named participant point, never corny', () => {
  const t = pizzaThread();
  for (const style of ENTRY_STYLES) {
    for (const r of [0, 0.3, 0.6, 0.99]) {
      const line = entryLine({ style, thread: t, bot: bot(), rng: () => r });
      assert.ok(line, `${style} produced a line`);
      assert.ok(/pineapple|pizza|sam|jo/.test(line), `${style}: "${line}"`);
      assert.equal(isCorny(line), false, line);
      assert.equal(line, line.toLowerCase(), line);
    }
  }
  // Nothing real to reference -> silence, not a generic line.
  assert.equal(entryLine({ style: 'reactor', thread: analyzeThread([], { now: NOW }) }), null);
  // Serious thread: support line, no mocking.
  const serious = analyzeThread([
    msg('u1', 'Sam', 'i need to vent, my dad is in hospital and im crying', NOW - 30_000)
  ], { now: NOW });
  const support = entryLine({ style: 'mediator', thread: serious, rng: rng0 });
  assert.match(support, /sam/);
  assert.equal(isCorny(support), false);
});

test('debate: side from opinion sign, consistent on rejoin', () => {
  const state = ensureConverseState({});
  const a = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: 0.8, now: NOW
  });
  assert.equal(a.stance, 'for');
  assert.equal(a.created, true);
  const again = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: -0.9, now: NOW
  });
  assert.equal(again.stance, 'for'); // stays on its side
  const other = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'pineapple pizza',
    bot: { id: 'b2' }, opinionScore: -0.7, now: NOW
  });
  assert.equal(other.stance, 'against');
  assert.equal(state.debates.c1.botSides.b2, 'against');
});

test('debate: contrarian takes minority, relationship aligns neutral bot', () => {
  const state = ensureConverseState({});
  startOrJoinDebate(state, { channelId: 'c1', topic: 'ranked', bot: { id: 'b1' }, opinionScore: 1, now: NOW });
  recordPoint(state, { channelId: 'c1', participantId: 'u1', text: 'ranked is elite actually', now: NOW });
  const contra = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'ranked', bot: { id: 'b2', personality: { archetype: 'instigator' } },
    opinionScore: 0, now: NOW
  });
  assert.equal(contra.stance, 'against');
  const loyal = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'ranked', bot: { id: 'b3', personality: { archetype: 'chill' } },
    opinionScore: 0.05, relationships: { u1: 90 }, now: NOW
  });
  assert.equal(loyal.stance, 'for');
});

test('recordPoint: extracts keywords, dedupes repeated points, tracks stance/heat', () => {
  const state = ensureConverseState({});
  startOrJoinDebate(state, { channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: 1, now: NOW });
  const first = recordPoint(state, {
    channelId: 'c1', participantId: 'u2', name: 'Jo',
    text: 'pineapple pizza texture is soggy and ruins every slice', now: NOW
  });
  assert.equal(first.recorded, true);
  assert.ok(first.keywords.includes('texture'));
  const dupe = recordPoint(state, {
    channelId: 'c1', participantId: 'u3',
    text: 'the soggy texture of pineapple pizza ruins every slice', now: NOW + 1000
  });
  assert.equal(dupe.recorded, false);
  assert.equal(dupe.duplicate, true);
  const fresh = recordPoint(state, {
    channelId: 'c1', participantId: 'u2',
    text: 'pineapple pizza is cooked because sweet and salty clash', now: NOW + 2000
  });
  assert.equal(fresh.recorded, true);
  assert.equal(state.debates.c1.sides.u2.stance, 'against');
  assert.ok(state.debates.c1.heat > 0.3);
  assert.equal(recordPoint(state, { channelId: 'nope', participantId: 'u1', text: 'hi there friend' }).recorded, false);
});

test('rebuttalLine references the specific point and does not repeat itself', () => {
  const state = ensureConverseState({});
  const { debate } = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: 1, now: NOW
  });
  recordPoint(state, {
    channelId: 'c1', participantId: 'u2', name: 'Jo',
    text: 'pineapple pizza texture is soggy and ruins every slice', now: NOW
  });
  const seen = new Set();
  for (let i = 0; i < 4; i++) {
    const line = rebuttalLine({ debate, bot: bot(), rng: rng0 });
    assert.ok(line);
    assert.match(line, /texture|soggy|pineapple|jo/);
    assert.equal(isCorny(line), false, line);
    assert.ok(!seen.has(line), `repeated rebuttal: ${line}`);
    seen.add(line);
  }
  assert.equal(rebuttalLine({ debate: null, bot: bot() }), null);
});

test('concedeLine: chance-gated, references point, sweeping claims rarely', () => {
  const opp = { text: 'the crust on pineapple pizza gets soggy fast', name: 'Jo' };
  assert.equal(concedeLine({ opponentPoint: opp, rng: () => 0.99 }), null);
  const line = concedeLine({ opponentPoint: opp, rng: rng0 });
  assert.match(line, /crust|pineapple|pizza|soggy/);
  assert.equal(isCorny(line), false);
  const sweeping = { text: 'pineapple pizza is always terrible for everyone' };
  assert.equal(concedeLine({ opponentPoint: sweeping, rng: () => 0.1 }), null);
});

test('challengeLine: direct, references the take', () => {
  const line = challengeLine(bot(), { text: 'ranked players are all washed now', name: 'Sam' }, { rng: rng0 });
  assert.match(line, /ranked|washed|sam/);
  assert.equal(isCorny(line), false);
  assert.equal(challengeLine(bot(), ''), null);
});

test('escalateDecision: only hot + humans engaged + room for a bot', () => {
  const state = ensureConverseState({});
  const { debate } = startOrJoinDebate(state, {
    channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: 1, now: NOW
  });
  debate.heat = 0.8; debate.turns = 6;
  const engaged = { humanCount: 3, lastHumanAt: NOW - 30_000 };
  const esc = escalateDecision(state, { channelId: 'c1', thread: engaged, now: NOW });
  assert.equal(esc.escalate, true);
  assert.equal(esc.side, 'against'); // opposite the bot already in
  debate.heat = 0.4;
  assert.equal(escalateDecision(debate, { thread: engaged, now: NOW }).escalate, false);
  debate.heat = 0.8;
  assert.equal(escalateDecision(debate, {
    thread: { humanCount: 0, lastHumanAt: NOW - 30 * 60_000 }, now: NOW
  }).reason, 'humans-not-engaged');
});

test('dropItDecision: too hot / personal / humans stopped / drift, with exit line', () => {
  const mk = () => {
    const state = ensureConverseState({});
    const { debate } = startOrJoinDebate(state, {
      channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: 1, now: NOW
    });
    return { state, debate };
  };
  let { state, debate } = mk();
  debate.heat = 0.95;
  let d = dropItDecision(state, { channelId: 'c1', now: NOW, rng: rng0 });
  assert.equal(d.drop, true); assert.equal(d.reason, 'too-hot');
  assert.match(d.line, /pineapple pizza/);
  assert.equal(state.debates.c1, undefined); // cleaned up

  ({ state, debate } = mk());
  d = dropItDecision(debate, {
    thread: { seriousness: { serious: true }, humanCount: 2, lastHumanAt: NOW },
    now: NOW, rng: rng0
  });
  assert.equal(d.reason, 'turned-personal');

  ({ state, debate } = mk());
  d = dropItDecision(debate, {
    thread: { humanCount: 2, lastHumanAt: NOW - 10 * 60_000 }, now: NOW, rng: rng0
  });
  assert.equal(d.reason, 'humans-stopped');

  ({ state, debate } = mk());
  d = dropItDecision(debate, {
    thread: { humanCount: 2, lastHumanAt: NOW, topic: 'homework deadlines',
              messages: [1, 2, 3, 4] },
    now: NOW, rng: rng0
  });
  assert.equal(d.reason, 'topic-drift');

  ({ state, debate } = mk());
  assert.equal(dropItDecision(debate, {
    thread: { humanCount: 2, lastHumanAt: NOW, topic: 'pineapple pizza', messages: [1, 2, 3, 4] },
    now: NOW
  }).drop, false);
});

test('assignRoles: distinct roles by archetype fit', () => {
  const roles = assignRoles([
    { id: 'b1', personality: { archetype: 'instigator' } },
    { id: 'b2', personality: { archetype: 'dry' } },
    { id: 'b3', personality: { archetype: 'anime-nerd' } },
    { id: 'b4', personality: { archetype: 'wholesome-real' } }
  ]);
  assert.deepEqual(roles, {
    b1: 'instigator', b2: 'reactor', b3: 'commentator', b4: 'mediator'
  });
  assert.equal(new Set(Object.values(roles)).size, 4);
  // Parallel personalities array + extras stay reactor/commentator.
  const many = assignRoles(['a', 'b', 'c', 'd', 'e'],
    ['instigator', 'dry', 'anime-nerd', 'wholesome-real', 'hyper']);
  assert.ok(['reactor', 'commentator'].includes(many.e));
});

test('threadShareOk: humans stay center', () => {
  const ok = [msg('u1', 'Sam', 'hi', NOW), msg('b1', 'jarvis', 'yo', NOW, true),
              msg('u2', 'Jo', 'hey', NOW)];
  assert.equal(threadShareOk(ok), true);
  const bad = [...ok, msg('b2', 'j2', 'x', NOW, true), msg('b3', 'j3', 'y', NOW, true)];
  assert.equal(threadShareOk(bad), false);
  assert.ok(threadShare(bad).botShare > 0.4);
});

test('follow-ups: track, due once with callback line, answered clears', () => {
  const state = ensureConverseState({});
  const item = trackUnanswered(state, {
    channelId: 'c1', question: 'why does ranked matchmaking hate me?',
    authorId: 'u2', name: 'Jo', topic: 'ranked matchmaking', at: NOW
  });
  assert.ok(item);
  assert.equal(trackUnanswered(state, {
    channelId: 'c1', question: 'why does ranked matchmaking hate me?',
    authorId: 'u2', at: NOW
  }), null); // dedupe
  assert.equal(followUpDue(state, 'c1', NOW + 60_000), null); // too soon
  const due = followUpDue(state, 'c1', NOW + 15 * 60_000, { rng: rng0 });
  assert.match(due.line, /ranked matchmaking/);
  assert.equal(isCorny(due.line), false);
  assert.equal(followUpDue(state, 'c1', NOW + 20 * 60_000), null); // once only

  // syncFollowUps: answered questions are cleared, not followed up.
  const state2 = ensureConverseState({});
  const unanswered = analyzeThread([
    msg('u2', 'Jo', 'why does ranked matchmaking hate me?', NOW)
  ], { now: NOW });
  syncFollowUps(state2, 'c1', unanswered, NOW);
  assert.equal(state2.followUps.c1.length, 1);
  const answered = analyzeThread([
    msg('u2', 'Jo', 'why does ranked matchmaking hate me?', NOW),
    msg('u1', 'Sam', 'u queue at 3am thats why', NOW + 60_000)
  ], { now: NOW + 60_000 });
  syncFollowUps(state2, 'c1', answered, NOW + 60_000);
  assert.equal(state2.followUps.c1.length, 0);
});

test('stats + forgetConverseUser removes sides, points, follow-ups', () => {
  const state = ensureConverseState({});
  startOrJoinDebate(state, { channelId: 'c1', topic: 'pineapple pizza', bot: bot(), opinionScore: 1, now: NOW });
  recordPoint(state, { channelId: 'c1', participantId: 'u2', name: 'Jo', text: 'pineapple pizza texture is soggy', now: NOW });
  trackUnanswered(state, { channelId: 'c1', question: 'why pizza tho?', authorId: 'u2', at: NOW });
  const stats = converseStats(state);
  assert.equal(stats.debates, 1);
  assert.equal(stats.points, 1);
  assert.equal(stats.followUpsPending, 1);
  assert.ok(forgetConverseUser(state, 'u2') >= 2);
  assert.equal(state.debates.c1.sides.u2, undefined);
  assert.equal(converseStats(state).followUpsPending, 0);
  assert.ok(forgetConverseUser(state, 'b1') >= 1);
  assert.equal(state.debates.c1.botSides.b1, undefined);
});

test('corny detector catches the banned stuff', () => {
  for (const bad of ['lets gooo 🔥', 'you got this bestie!!', 'no cap fr fr',
                     'good vibes only', 'slay queen', 'stay strong king behavior']) {
    assert.equal(isCorny(bad), true, bad);
  }
  assert.equal(isCorny('sam not wrong about pineapple pizza'), false);
});

test('entryDecision: greeting/name-call/smalltalk never joined unaddressed', () => {
  for (const text of ['hey zo', 'hi jo', 'hello everyone', 'lol', 'wyd']) {
    const t = analyzeThread([msg('u1', 'Sam', text, NOW - 1000)], { now: NOW });
    const d = entryDecision(t, bot({ archetype: 'instigator' }), joinCtx());
    assert.equal(d.join, false, text);
  }
  // Named bot may still answer its own greeting.
  const named = analyzeThread(
    [msg('u1', 'Sam', 'hey zo', NOW - 1000)], { now: NOW });
  assert.equal(entryDecision(named, bot(),
    joinCtx({ namedBot: true })).join, true);
});
