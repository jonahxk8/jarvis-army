// Child C eval: memory callback naturalness, bot-to-bot exchanges,
// ambient timing/silence. The failures these lock out were all
// live-shaped: callbacks fired on substrings ("art" in "party"),
// on half a topic ("valorant ranked" <- league ranked), and at
// the same rate whether someone flipped their take or repeated
// it; ambient opinion talk between humans got a bot disagreeing
// 100% of the time; filler ("lol", "fr fr") counted as ambient-
// worthy; bot-to-bot had no chain-depth cap and flat chain odds
// that answered acks as often as takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { composeResponse } from '../src/composer.js';
import {
  callbackAgePhrase, callbackLinesFor, memoryCallbackDecision,
  recordMemoryLong
} from '../src/memory-long.js';
import { callbackFor as peopleCallbackFor } from '../src/people-memory.js';
import { callbackFor as socialCallbackFor } from '../src/social.js';
import {
  botChainChance, botToBotDecision, pacingDecision
} from '../src/conversation-pacing.js';
import { decideInteraction, isAmbientWorthy } from '../src/interact.js';
import { banterExchange, seededRng } from '../src/lines.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1, 12);
const remembered = (text) => {
  const state = {};
  recordMemoryLong(state, {
    guildId: 'g1', userId: 'u1', name: 'sam', text, at: T0
  });
  return state;
};
const decide = (state, text, rng = () => 0) => memoryCallbackDecision(state, {
  guildId: 'g1', userId: 'u1', text, now: T0 + 14 * DAY, rng
});
// Deterministic rng stream for rate assertions.
const lcg = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
};

// --- memory callbacks: specific, timed, not forced ----------------

test('callback: substring and half-topic matches do not fire', () => {
  // Loving "art" is not triggered by a "party".
  assert.equal(decide(remembered('i love art'),
    'the party was actually so fun tonight').reason, 'no-match');
  // "valorant ranked" does not return because league ranked did.
  assert.equal(decide(remembered('i love valorant ranked'),
    'ranked queue in league is cooked today').reason, 'no-match');
  // The head word returning does count.
  assert.ok(decide(remembered('i love valorant ranked'),
    'valorant ranked queue is cooked today').line);
  // people-memory: "drake" memory, "draken" topic — no match.
  assert.equal(peopleCallbackFor(
    { name: 'sam', likes: ['drake'], dislikes: [], bits: [], callbacks: [] },
    'draken'), null);
  // social callback: strongest like only for its own topic.
  const person = { likes: [{ value: 'drake' }] };
  assert.equal(socialCallbackFor(person, () => 0, 'homework'), null);
  assert.equal(socialCallbackFor(person, () => 0, 'drake').value, 'drake');
});

test('callback: a flipped take earns it, repeating the same side mostly does not', () => {
  const flip = decide(remembered('i love drake'),
    'i hate drake now honestly', () => 0.7);
  assert.equal(flip.flip, true);
  assert.match(flip.line, /drake/);
  assert.match(decide(remembered('i love drake'),
    'i hate drake now honestly').line, /wait, u defended drake/);
  assert.match(decide(remembered('i hate homework'),
    'i love homework now honestly').line, /wait, u hated homework/);
  // Same roll that earns the flip does not earn the echo.
  assert.equal(decide(remembered('i love drake'),
    'i love drake so much honestly', () => 0.7).reason, 'roll');
  // An unrelated stance in the same message is not a flip.
  const unrelated = decide(remembered('i love drake'),
    'drake playing while i hate homework honestly', () => 0);
  assert.equal(unrelated.flip, false);
});

test('callback: questions get answers, lines carry rough age, no forced memory claim', () => {
  assert.equal(decide(remembered('i love drake'),
    'u think drake fell off or nah?').reason, 'question');
  assert.equal(callbackAgePhrase(1), 'yesterday');
  assert.equal(callbackAgePhrase(3), 'the other day');
  assert.equal(callbackAgePhrase(7), 'last week');
  assert.equal(callbackAgePhrase(14), 'weeks ago');
  assert.equal(callbackAgePhrase(90), 'a while back');
  const lines = callbackLinesFor(
    { kind: 'take', topic: 'ranked', detail: 'free', stance: 'mixed' },
    { ageDays: 14 });
  assert.ok(lines.some((l) => l.startsWith('weeks ago')));
  for (const item of [
    { kind: 'take', topic: 'ranked', detail: 'free', stance: 'mixed' },
    { kind: 'take', topic: 'drake', stance: 'love' },
    { kind: 'bit', topic: 'ranked arc' },
    { kind: 'phrase', topic: 'lobby incident' }
  ]) {
    for (const name of [null, 'sam']) {
      for (const line of callbackLinesFor(item, { name, ageDays: 14 })) {
        assert.doesNotMatch(line, /i remember|classic u\b|u still think/);
      }
    }
  }
});

// --- ambient timing / silence --------------------------------------

test('ambient: opinion talk between humans is mostly silence, directed still answers', () => {
  const rate = (input) => {
    const rng = lcg(42);
    let spoke = 0;
    for (let i = 0; i < 400; i++) {
      if (composeResponse(input, { rng }).act !== 'silence') spoke++;
    }
    return spoke / 400;
  };
  const ambient = rate({
    text: 'drake clears kendrick fr', intent: 'opinion',
    topic: 'drake', directed: false, ambient: true
  });
  assert.ok(ambient > 0.05 && ambient < 0.6,
    `ambient opinion joins sometimes, not always (${ambient})`);
  assert.equal(rate({
    text: 'drake clears kendrick fr', intent: 'opinion',
    topic: 'drake', directed: true
  }), 1);
  // A question thrown to the room invites a side more often than
  // a statement does.
  const asked = rate({
    text: 'drake or kendrick', intent: 'opinion-question',
    topic: 'drake', directed: false, ambient: true
  });
  assert.ok(asked > ambient, `room question ${asked} > statement ${ambient}`);
  // Ambient insult between humans: almost always stay out.
  const insult = rate({
    text: 'u are actually so dumb', intent: 'insult',
    directed: false, ambient: true
  });
  assert.ok(insult < 0.35, `ambient insult join rate ${insult}`);
});

test('ambient: filler is not worthy, human conversation suppresses', () => {
  for (const filler of ['lol', 'fr fr', 'same', 'real', 'lmao', 'bet']) {
    assert.equal(isAmbientWorthy(filler), false, filler);
  }
  assert.equal(isAmbientWorthy('fr?'), true);
  assert.equal(isAmbientWorthy('lol that was actually funny'), true);
  assert.equal(isAmbientWorthy('drake clears'), true);

  const base = { replyMode: true, ambientWorthy: true, ambientReady: true };
  // Statement inside a human-human conversation: never ambient.
  assert.deepEqual(
    decideInteraction({ ...base, roll: 0, humanConversation: true }),
    { action: 'ignore', reason: 'ambient-human-conversation', target: null });
  // Question there needs a much better roll than in an open room.
  assert.equal(decideInteraction({
    ...base, roll: 0.5, question: true, humanConversation: true
  }).action, 'ignore');
  assert.equal(decideInteraction({
    ...base, roll: 0.5, question: true
  }).action, 'reply');
});

test('pacing: addressed-to-human and just-spoke are silence, soft brakes apply', () => {
  assert.equal(pacingDecision({
    directed: false, humanAddressedOther: true, rng: () => 0
  }).action, 'silence');
  assert.equal(pacingDecision({
    directed: false, lastBotSpokeMsAgo: 2_000, rng: () => 0
  }).action, 'silence');
  // Same roll joins a quiet room but not a bot-heavy, fast one.
  const join = (ctx) => pacingDecision({
    directed: false, energy: 1, battery: 1, rng: () => 0.4, ...ctx
  }).action;
  assert.equal(join({}), 'reply');
  assert.equal(join({ botShare: 0.3, humansTalking: 2, humanFlowPerMin: 7 }),
    'silence');
  // Directed is untouched by all of it.
  assert.equal(pacingDecision({
    directed: true, humanAddressedOther: true, rng: () => 0.4
  }).action, 'reply');
});

// --- bot-to-bot -----------------------------------------------------

test('bot-to-bot: chain cap, no repeat kind, affinity alone rolls', () => {
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: true, chainDepth: 2
  }).action, 'silence');
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: true,
    chainDepth: 1, lastKind: 'disagree'
  }).action, 'silence');
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: true,
    humanSpokeMsAgo: 20 * 60_000
  }).action, 'silence');
  // Genuine disagreement still fires first exchange.
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: true, chainDepth: 0
  }).kind, 'disagree');
  assert.equal(botToBotDecision({
    sharedJoke: true, humansActive: true, chainDepth: 1, lastKind: 'disagree'
  }).kind, 'callback');
  // Affinity with nothing to say: sometimes, not always.
  assert.equal(botToBotDecision({
    affinity: 0.9, humansActive: true, rng: () => 0.9
  }).action, 'silence');
  assert.equal(botToBotDecision({
    affinity: 0.9, humansActive: true, rng: () => 0.1
  }).kind, 'back-up');
});

test('bot-chain odds: takes and questions invite, filler dies, share brakes', () => {
  assert.ok(botChainChance({ text: 'drake clears kendrick fr' })
    > botChainChance({ text: 'real' }) * 2);
  assert.ok(botChainChance({ text: 'what do u think about ranked?' })
    > botChainChance({ text: 'ranked is a thing that exists' }));
  assert.ok(botChainChance({
    text: 'drake clears kendrick fr', botShare: 0.35, humanFlowRate: 8
  }) < botChainChance({ text: 'drake clears kendrick fr' }) / 2);
  assert.equal(botChainChance({ text: '' }), 0);
});

test('banter: lands the last line, de-escalates, anchors explicit topic', () => {
  const cast = [{ id: '1', label: 'cash' }, { id: '2', label: 'friday' }];
  let topicMentions = 0;
  let lines = 0;
  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    const ex = banterExchange(cast, {
      turns: 6, topic: 'ranked', rng: seededRng(seed)
    });
    assert.equal(ex.length, 6);
    const last = ex[ex.length - 1].category;
    assert.match(last, /agree|reactLaugh|banter/i,
      `closing line lands, got ${last} (${seed})`);
    // Never three roast/disagree turns in a row.
    let heat = 0;
    for (const e of ex) {
      heat = /roast|disagree|insult/i.test(e.category) ? heat + 1 : 0;
      assert.ok(heat < 3, `heat streak ${heat} (${seed})`);
      lines++;
      if (/ranked/i.test(e.text)) topicMentions++;
    }
    assert.equal(new Set(ex.map((e) => e.text)).size, 6, 'no repeats');
  }
  assert.ok(topicMentions >= 4,
    `explicit topic actually comes up (${topicMentions}/${lines})`);
});
