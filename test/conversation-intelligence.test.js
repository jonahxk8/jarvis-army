// Conversation-intelligence P1: reference resolution, contextual
// intent, length policy, participation/silence decisions,
// continuity, development moves — plus measurable quality gates:
// intent accuracy, reference accuracy, silence-decision accuracy
// and repetition rate over a simulated conversation, each with an
// asserted threshold and a diagnostic line reporting the number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEntityTracker, extractEntities, noteEntities,
  resolveReferences, salientEntities
} from '../src/reference.js';
import {
  classifyIntent, contributionValue, conversationMode,
  conversationOwnership, duplicatePreventionHints,
  responseNecessity, sarcasmRead, socialDecision
} from '../src/intent.js';
import { clampToLength, lengthForContext } from '../src/human.js';
import {
  createThread, deserializeThread, developmentMoves,
  detectConversationEnd, familiarityLevel, followUpGuard,
  guardReply, nextDevelopmentMove, noteBotTurn,
  noteDevelopmentMove, noteUnansweredQuestion, noteUserRecognition,
  noteUserTurn, oldestUnanswered, repetitionRate, serializeThread,
  structureFingerprint, structureGuard, threadSummary,
  topRunningJoke, topicDepth
} from '../src/thread-state.js';

const T0 = 1_700_000_000_000;

// ----------------------------------------------------------------
// Golden multi-turn: the PC / 5080 conversation end to end
// ----------------------------------------------------------------
test('golden: PC -> 5080 -> "is it worth it" resolves the decision', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteUserTurn(thread, 'i wanna buy a new PC', { now: T0 });
  noteBotTurn(thread, 'oh word, what specs you looking at?', { now: T0 + 1 });
  noteUserTurn(thread, 'something with a 5080', { now: T0 + 2 });

  const read = noteUserTurn(thread, "you think it's worth it?",
    { now: T0 + 3 });
  assert.equal(read.references.length, 1);
  assert.equal(read.references[0].pronoun, 'it');
  assert.equal(read.references[0].antecedent, 'pc with a 5080');
  assert.ok(read.references[0].confidence >= 0.8);
  assert.equal(read.resolvedText,
    'you think the pc with a 5080 is worth it?');
  assert.equal(thread.focusEntity, 'pc with a 5080');
  assert.match(threadSummary(thread), /it=pc with a 5080/);

  // Intent + length + participation + development all line up:
  // advice, meaningful mode, paragraph-eligible, speak, build.
  const intent = classifyIntent("you think it's worth it?", {
    thread, references: read.references
  });
  assert.equal(intent.intent, 'advice');
  assert.equal(intent.mode, 'meaningful');
  const length = lengthForContext({
    intent, topicDepth: topicDepth(thread),
    seriousness: intent.seriousness, inputLength: 5
  });
  assert.ok(['normal', 'paragraph'].includes(length.mode));
  assert.ok(length.maxWords >= 40);
  const necessity = responseNecessity("you think it's worth it?", {
    thread, intent, addressedToBot: true
  });
  assert.equal(necessity.action, 'speak');
  const move = nextDevelopmentMove(thread, { intent });
  assert.ok(['build', 'ask', 'callback'].includes(move.move));
  assert.match(move.promptHint, /5080|pc/);

  // The bot answering clears the user's unanswered question.
  assert.equal(oldestUnanswered(thread)?.by, 'user');
  noteBotTurn(thread,
    'the 5080 build is worth it if ur monitor is 1440p, otherwise ur paying for frames u cant see',
    { now: T0 + 4 });
  assert.equal(oldestUnanswered(thread), null);
});

test('golden: other-one / them / those / him across turns', () => {
  const tracker = createEntityTracker();
  tracker.note('the red car or the blue car, which one');
  assert.equal(tracker.resolve('the other one')
    .references[0].antecedent, 'red car');

  const shoes = resolveReferences('those are clean btw', {
    messages: [{ speaker: 'sam', text: 'i got the jordans yesterday' }]
  });
  assert.equal(shoes.references[0].antecedent, 'jordans');

  const people = resolveReferences('ask him about it', {
    messages: [{
      speaker: 'sam',
      text: 'Maxim said the ranked game was rigged'
    }]
  });
  assert.deepEqual(people.references.map((r) => r.antecedent),
    ['maxim', 'ranked game']);

  const group = resolveReferences('tell them i said hi', {
    messages: [{ speaker: 'sam', text: 'the boys are in vc rn' }]
  });
  assert.ok(group.references[0].antecedent.includes('boys'));

  // Dummy it / complementizer that never resolve.
  assert.deepEqual(resolveReferences(
    "its raining, forget it, thats it", { topic: 'ranked' })
    .references, []);
  assert.deepEqual(resolveReferences(
    'i think that he is right', { topic: 'ranked' }).references, []);
  // Demonstrative + noun carries its own antecedent.
  assert.equal(resolveReferences('that pc is clean', {})
    .references[0].antecedent, 'pc');
  // No context -> unresolved, not invented.
  const cold = resolveReferences('is it worth it?', {});
  assert.deepEqual(cold.unresolved, ['it']);
  assert.equal(cold.resolvedText, 'is it worth it?');
});

// ----------------------------------------------------------------
// Labeled reference set -> accuracy metric
// ----------------------------------------------------------------
const REFERENCE_CASES = [
  [['i wanna buy a new pc', 'something with a 5080'],
    "you think it's worth it?", 'pc with a 5080'],
  [['my laptop is dying'], 'should i replace it?', 'laptop'],
  [['i got a new phone yesterday'], 'how much was it?', 'phone'],
  [['the red car or the blue car'], 'the other one', 'red car'],
  [['i like the blue car better', 'the red car is cheaper'],
    'the other one', 'blue car'],
  [['i got the jordans'], 'those are clean', 'jordans'],
  [['the boys are in vc'], 'tell them im joining', 'boys'],
  [['Maxim said ranked is rigged'], 'ask him why', 'maxim'],
  [['Leen told me about the exam'], 'what did she say about it', 'leen'],
  [['pineapple pizza is elite'], 'that is so real', 'pizza'],
  [['my older brother got a car'], 'is it fast?', 'car'],
  [['i bought a ps5'], 'is it worth it?', 'ps5'],
  [['the ranked game was rigged'], 'that was so dumb', 'ranked game'],
  [['i need a new gpu', 'maybe a 4070'], 'is it enough for 1440p?', '4070'],
  [['she got the shoes in white'], 'those ones?', 'shoes'],
  [['we watched the new anime'], 'was it good?', 'anime']
];

test('metric: reference resolution accuracy >= 0.85', (t) => {
  let correct = 0;
  const misses = [];
  for (const [setup, text, expected] of REFERENCE_CASES) {
    const state = { entities: [], turnCount: 0 };
    for (const line of setup) {
      state.turnCount++;
      noteEntities(state, line, { turn: state.turnCount });
    }
    const read = resolveReferences(text, state);
    const hit = read.references.some((r) =>
      r.antecedent.includes(expected) || expected.includes(r.antecedent));
    if (hit) correct++;
    else misses.push(`${text} -> ${read.references
      .map((r) => r.antecedent).join(',') || '∅'} (want ${expected})`);
  }
  const accuracy = correct / REFERENCE_CASES.length;
  t.diagnostic(`reference accuracy ${correct}/${REFERENCE_CASES.length} = ${accuracy.toFixed(3)}`);
  assert.ok(accuracy >= 0.85, misses.join('; '));
});

// ----------------------------------------------------------------
// Labeled intent set (40+) -> accuracy metric. Includes
// same-sentence/different-context pairs: sarcasm vs affirm,
// tease vs insult, compliment vs sarcasm.
// ----------------------------------------------------------------
const INTENT_CASES = [
  ['yo whats up', {}, 'greeting'],
  ['hey how are you', {}, 'greeting'],
  ['what is the capital of france', {}, 'factual'],
  ['who won the game last night', {}, 'factual'],
  ['what does jihad mean', {}, 'factual'],
  ['what do you think about drake', {}, 'question'],
  ['do you like ranked or casual', {}, 'question'],
  ['knock knock', {}, 'joke'],
  ['tell me a joke', {}, 'joke'],
  ['lmao', { priorIntent: 'joke' }, 'joke'],
  ['yeah right', { previousText: 'i never lose im him' }, 'sarcasm'],
  ['yeah right', { previousText: 'u coming to vc?' }, 'continue'],
  ['nice', { previousText: 'my pc died yesterday' }, 'sarcasm'],
  ['nice', { previousText: 'we won lets go' }, 'compliment'],
  ['thanks a lot', { previousText: 'sorry i deleted ur file, my bad' }, 'sarcasm'],
  ['thanks a lot', { previousText: 'here i fixed it for you' }, 'compliment'],
  ['good job bro proud of you', {}, 'compliment'],
  ['you are stupid', {}, 'insult'],
  ['shut up', {}, 'insult'],
  ['shut up lol', { priorIntent: 'joke' }, 'tease'],
  ['youre dumb lol jk', {}, 'tease'],
  ['skill issue', {}, 'tease'],
  ['thats cap prove it', {}, 'argument'],
  ['no youre wrong about ranked', {}, 'argument'],
  ['i need to vent, everything sucks at school', {}, 'venting'],
  ['im so done with homework i hate it', {}, 'venting'],
  ['i cant do this anymore, nobody would care if i disappeared', {}, 'distress'],
  ['so yesterday i was walking home and then this guy suddenly ran past me', {}, 'story'],
  ['story time, one time i got locked out of my house', {}, 'story'],
  ['i just hit diamond lets go', {}, 'brag'],
  ['im him, nobody better than me at this game', {}, 'brag'],
  ['youre cute', {}, 'flirt'],
  ['miss you, date me already', {}, 'flirt'],
  ['should i buy the pc or wait', {}, 'advice'],
  ['you think its worth it?', {
    references: [{ pronoun: 'it', antecedent: 'pc with a 5080' }]
  }, 'advice'],
  ['kinda want a new phone but idk', {}, 'advice'],
  ['what if we skipped school tomorrow', {}, 'hypothetical'],
  ['would you rather fight a horse sized duck', {}, 'hypothetical'],
  ['why are you like this', {}, 'rhetorical'],
  ['are you serious rn', {}, 'rhetorical'],
  ['btw new topic, thoughts on ramen', {}, 'topic-change'],
  ['anyway, what about the game tonight', { topic: 'homework' }, 'topic-change'],
  ['back to ranked', { previousTopics: ['ranked', 'school'] }, 'topic-change'],
  ['go on', { priorIntent: 'story' }, 'continue'],
  ['and then?', { priorIntent: 'story' }, 'continue'],
  ['yeah fr', { topic: 'ranked' }, 'continue'],
  ['sure', { previousText: 'wanna play ranked?' }, 'continue'],
  ['sure', { previousText: 'trust me i never miss, guaranteed' }, 'sarcasm'],
  ['whatever', { priorIntent: 'argument' }, 'argument'],
  ['gn everyone', {}, 'farewell']
];

test('metric: intent accuracy >= 0.90 on labeled set', (t) => {
  let correct = 0;
  const misses = [];
  for (const [text, context, expected] of INTENT_CASES) {
    const read = classifyIntent(text, context);
    if (read.intent === expected) correct++;
    else misses.push(`"${text}" -> ${read.intent} (want ${expected})`);
  }
  const accuracy = correct / INTENT_CASES.length;
  t.diagnostic(`intent accuracy ${correct}/${INTENT_CASES.length} = ${accuracy.toFixed(3)}`);
  assert.ok(INTENT_CASES.length >= 40);
  assert.ok(accuracy >= 0.9, misses.join('; '));
});

test('intent modes: debate/teasing/storytelling/meaningful registers', () => {
  assert.equal(classifyIntent('thats cap prove it').mode, 'debate');
  assert.equal(classifyIntent('skill issue lol').mode, 'teasing');
  assert.equal(classifyIntent('go on', { priorIntent: 'story' }).mode,
    'storytelling');
  assert.equal(conversationMode('advice'), 'meaningful');
  assert.equal(conversationMode('hypothetical'), 'spontaneous');
  assert.equal(classifyIntent('i need to vent everything sucks').mode,
    'support');
  const distress = classifyIntent(
    'i cant breathe, panic attack rn');
  assert.equal(distress.intent, 'distress');
  assert.equal(distress.seriousness, 1);
});

// ----------------------------------------------------------------
// Participation / silence decisions -> accuracy metric
// ----------------------------------------------------------------
const SILENCE_CASES = [
  ['jarvis what is the capital of france',
    { names: ['jarvis'] }, 'speak'],
  ['should i buy the pc', { addressedToBot: true }, 'speak'],
  ['yo jarvis', { names: ['jarvis'] }, 'speak'],
  ['lol that game was crazy',
    { humanRate: 5, humanTurnsSinceBot: 6 }, 'silence'],
  ['ranked is so rigged honestly',
    { humanRate: 4, humanTurnsSinceBot: 5 }, 'silence'],
  ['anyone know when the update drops',
    { humanRate: 2 }, 'silence'],
  ['why are you like this', {}, 'react-only'],
  ['knock knock', {}, 'react-only'],
  ['yo whats up everyone', {}, 'react-only'],
  ['i need to vent, everything sucks', {}, 'silence'],
  ['i need to vent, everything sucks',
    { addressedToBot: true }, 'speak'],
  ['i cant do this anymore nobody would care if i disappeared',
    { humanRate: 6, humanTurnsSinceBot: 8 }, 'speak'],
  ['so yesterday i was walking home and then this guy ran past me',
    {}, 'react-only'],
  ['so yesterday i was walking home and then this guy ran past me',
    { addressedToBot: true }, 'speak'],
  ['yeah fr', { topic: 'ranked', humanRate: 0.5 }, 'speak'],
  ['yeah fr', { humanRate: 5, humanTurnsSinceBot: 6 }, 'silence'],
  ['what do you think about drake',
    { addressedToBot: true }, 'speak'],
  ['gn everyone', {}, 'react-only']
];

test('metric: silence-decision accuracy >= 0.85', (t) => {
  let correct = 0;
  const misses = [];
  for (const [text, context, expected] of SILENCE_CASES) {
    const read = responseNecessity(text, context);
    if (read.action === expected) correct++;
    else misses.push(`"${text}" -> ${read.action}/${read.reason} (want ${expected})`);
    assert.ok(read.reason, 'every decision carries a reason');
    if (read.action === 'speak') assert.ok(read.delayMs >= 0);
  }
  const accuracy = correct / SILENCE_CASES.length;
  t.diagnostic(`silence accuracy ${correct}/${SILENCE_CASES.length} = ${accuracy.toFixed(3)}`);
  assert.ok(accuracy >= 0.85, misses.join('; '));
});

// ----------------------------------------------------------------
// Length policy: two words or a paragraph, by situation
// ----------------------------------------------------------------
test('length policy table', () => {
  const cases = [
    // [input, expectedMode, maxWordsCeiling]
    [{ intent: 'greeting', topicDepth: 9, seriousness: 1, inputLength: 100, personality: 'yapper' }, 'short', 20],
    [{ intent: 'farewell' }, 'short', 16],
    [{ intent: 'tease' }, 'short', 20],
    [{ intent: 'joke', mode: 'humor' }, 'short', 28],
    [{ intent: 'continue', topicDepth: 1, seriousness: 0.2 }, 'short', 24],
    [{ intent: 'factual', seriousness: 0.5, inputLength: 8 }, 'normal', 60],
    [{ intent: 'question', seriousness: 0.4, inputLength: 10 }, 'normal', 50],
    [{ intent: 'venting', seriousness: 0.75 }, 'normal', 55],
    [{ intent: 'distress', seriousness: 1 }, 'normal', 65],
    [{ intent: 'advice', topicDepth: 4, seriousness: 0.7, inputLength: 30 }, 'paragraph', 110],
    [{ intent: 'argument', mode: 'debate', topicDepth: 5, seriousness: 0.6, inputLength: 40 }, 'paragraph', 110],
    [{ intent: 'story', mode: 'storytelling', topicDepth: 3, seriousness: 0.4, inputLength: 80 }, 'paragraph', 110],
    [{ intent: 'factual', topicDepth: 6, seriousness: 0.85, inputLength: 25 }, 'paragraph', 130]
  ];
  for (const [input, mode, ceiling] of cases) {
    const policy = lengthForContext(input);
    assert.equal(policy.mode, mode, JSON.stringify(input));
    assert.ok(policy.maxWords <= ceiling, JSON.stringify(policy));
    assert.ok(policy.maxWords >= 10, 'never forced 1-6 words');
    assert.ok(policy.sentences >= 1);
    if (mode === 'paragraph') assert.ok(policy.minWords >= 30);
    if (input.intent === 'greeting') assert.equal(policy.sentences, 1);
  }
  // Personality stretches/compresses inside the mode.
  const quiet = lengthForContext({ intent: 'advice', personality: 'quiet' });
  const yapper = lengthForContext({ intent: 'advice', personality: 'yapper' });
  assert.ok(yapper.maxWords > quiet.maxWords);
  // String inputLength is counted as words.
  assert.equal(lengthForContext({
    intent: 'story', inputLength: 'word '.repeat(70)
  }).mode, 'paragraph');
  // clampToLength respects the cap at sentence boundaries.
  const policy = lengthForContext({ intent: 'tease' });
  const clamped = clampToLength(
    'skill issue honestly. that last round was actually painful to watch for everyone in the vc tonight bro.', policy);
  assert.ok(clamped.split(/\s+/).length <= policy.maxWords);
});

// ----------------------------------------------------------------
// Continuity: unanswered, topic return, running joke, end,
// repetitive follow-up, structure variety, familiarity
// ----------------------------------------------------------------
test('continuity: unanswered bot question ages, then answers', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, 'ranked or casual tonight?', { now: T0 });
  assert.equal(oldestUnanswered(thread)?.by, 'bot');
  // User changes subject with their own question: bot's stays open.
  noteUserTurn(thread, 'wait what time is the update?', { now: T0 + 1 });
  const botQ = thread.unansweredQuestions.find((q) => q.by === 'bot');
  assert.ok(botQ && botQ.turnsWaiting >= 1);
  // A pick answers it.
  noteUserTurn(thread, 'ranked', { now: T0 + 2 });
  assert.ok(!thread.unansweredQuestions.some((q) => q.by === 'bot'));
  // Bot answering clears the user's question; manual hooks work.
  noteBotTurn(thread, 'update drops at midnight btw', { now: T0 + 3 });
  noteUnansweredQuestion(thread, { text: 'u still there?', by: 'bot', now: T0 + 4 });
  assert.equal(oldestUnanswered(thread).text, 'u still there?');
});

test('continuity: topic return, running joke, natural end', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteUserTurn(thread, 'ranked is rigged', { now: T0 });
  noteUserTurn(thread, 'school is trash', { now: T0 + 1 });
  const back = noteUserTurn(thread, 'back to ranked', { now: T0 + 2 });
  assert.equal(back.returnedTo, 'ranked');
  assert.equal(back.topic, 'ranked');

  const jokeThread = createThread({ userId: 'u2', channelId: 'c1', now: T0 });
  noteUserTurn(jokeThread, 'skill issue honestly', { now: T0 });
  noteBotTurn(jokeThread, 'real, total skill issue', { now: T0 + 1 });
  noteUserTurn(jokeThread, 'skill issue again bro', { now: T0 + 2 });
  assert.equal(topRunningJoke(jokeThread)?.phrase, 'skill issue');
  const moves = developmentMoves(jokeThread, { intent: 'tease' });
  assert.ok(moves.some((m) => m.move === 'callback'));

  assert.equal(detectConversationEnd('gn everyone').ended, true);
  assert.equal(detectConversationEnd('thanks thats all i needed').reason,
    'satisfied-close');
  const endThread = createThread({ userId: 'u3', channelId: 'c1', now: T0 });
  noteBotTurn(endThread, 'ranked is rigged and everyone knows it', { now: T0 });
  const end = noteUserTurn(endThread, 'gn', { now: T0 + 1 });
  assert.equal(end.ended, true);
  assert.equal(nextDevelopmentMove(endThread).move, 'close');
  // A substantive turn reopens it.
  const reopened = noteUserTurn(endThread,
    'wait actually what about the update tomorrow', { now: T0 + 2 });
  assert.equal(reopened.ended, false);
});

test('continuity: repetitive follow-up + structure variety guards', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, 'ranked was pain tonight. what about you?',
    { now: T0 });
  assert.equal(followUpGuard(thread, 'casual was chill. how about you?').ok,
    false, 'generic follow-up rewording still counts');
  const guard = guardReply(thread,
    'honestly casual was better. what about you?');
  assert.equal(guard.ok, false);
  assert.equal(guard.reason, 'repetitive-follow-up');

  const shapeThread = createThread({ userId: 'u2', channelId: 'c1', now: T0 });
  noteBotTurn(shapeThread, 'nah ranked is rigged. what about you?', { now: T0 });
  noteBotTurn(shapeThread, 'wait casual is dead. u still playing?', { now: T0 + 1 });
  assert.equal(structureFingerprint('nah x is y. what about you?').shape,
    'opener+claim+question');
  const structure = structureGuard(shapeThread,
    'look school is trash. how was ur day?');
  assert.equal(structure.ok, false);
  assert.equal(structure.reason, 'structure-repeat');
  assert.equal(structureGuard(shapeThread,
    'ranked matchmaking genuinely needs a full rework at this point').ok,
    true);
});

test('familiarity: recognition hooks scale guidance', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  assert.equal(familiarityLevel(thread).level, 'new');
  assert.equal(familiarityLevel(thread).guidance.teaseOk, false);
  noteUserRecognition(thread, {
    displayName: 'sam', returning: true,
    knownFacts: ['plays ranked', 'building a pc with a 5080',
      'hates homework', 'in vc most nights']
  });
  for (let i = 0; i < 30; i++) {
    noteUserTurn(thread, `ranked game number ${i} was something`,
      { now: T0 + i });
  }
  const fam = familiarityLevel(thread);
  assert.ok(['regular', 'close'].includes(fam.level), fam.level);
  assert.equal(fam.guidance.useName, true);
  assert.equal(fam.guidance.callbackOk, true);
  assert.equal(fam.displayName, 'sam');
  // Familiarity flips playful-insult reads in intent too.
  assert.equal(classifyIntent('youre dumb bro love you', {
    familiarity: fam.level
  }).intent, 'tease');
});

test('development moves: build/ask/challenge, variety demotion', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteUserTurn(thread, 'ranked is rigged', { now: T0 });
  const moves = developmentMoves(thread, { intent: 'argument' });
  assert.ok(moves.some((m) => m.move === 'challenge'));
  assert.ok(moves.some((m) => m.move === 'build'));
  const first = nextDevelopmentMove(thread, { intent: 'argument' });
  noteDevelopmentMove(thread, first.move);
  noteDevelopmentMove(thread, first.move);
  const after = developmentMoves(thread, { intent: 'argument' });
  const demoted = after.find((m) => m.move === first.move);
  assert.ok(demoted.score < first.score, 'recent move demoted');
});

test('serialization round-trip keeps continuity state', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteUserTurn(thread, 'i wanna buy a new pc', { now: T0 });
  noteUserTurn(thread, 'something with a 5080', { now: T0 + 1 });
  noteBotTurn(thread, 'worth it at 1440p. what monitor u got?',
    { now: T0 + 2 });
  const revived = deserializeThread(
    JSON.parse(JSON.stringify(serializeThread(thread))));
  assert.equal(revived.focusEntity, 'pc with a 5080');
  assert.ok(revived.entities.some((e) => e.text === '5080'));
  assert.equal(oldestUnanswered(revived)?.by, 'bot');
  assert.ok(revived.structureHistory.length >= 1);
  assert.ok(revived.followUps.length >= 1);
  const read = noteUserTurn(revived, "you think it's worth it?",
    { now: T0 + 3 });
  assert.equal(read.references[0].antecedent, 'pc with a 5080');
});

// ----------------------------------------------------------------
// Simulated conversation -> repetition-rate metric. Candidate
// replies go through guardReply; only accepted ones are "sent".
// A bot with working guards stays fresh; the same pool without
// guards repeats itself.
// ----------------------------------------------------------------
test('metric: repetition rate < 0.10 across simulated conversation', (t) => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  const userTurns = [
    'ranked is rigged', 'the matchmaking is cooked',
    'i keep losing to campers', 'casual is more fun honestly',
    'my aim was off today', 'we almost won that last one'
  ];
  const candidates = [
    'nah ranked matchmaking is genuinely broken rn',
    'nah ranked matchmaking is genuinely broken rn', // verbatim dupe
    'wait the camper spots on that map are actually unfair. u still queueing?',
    'honestly casual lobbies have been better all week, less sweats more actual fun',
    'ur aim being off is just a warmup diff, run one deathmatch first',
    'that last round was winnable, the rotate call came way too late',
    'nah ranked matchmaking is genuinely broken rn', // dupe again
    'look, solo queue on a friday night is self sabotage and u know it',
    'what sensitivity u running these days?',
    'the ranked grind only pays off if ur actually reviewing ur deaths'
  ];
  const sent = [];
  let blocked = 0;
  candidates.forEach((candidate, i) => {
    noteUserTurn(thread, userTurns[i % userTurns.length],
      { now: T0 + i * 2 });
    const guard = guardReply(thread, candidate,
      { userText: userTurns[i % userTurns.length] });
    if (!guard.ok) { blocked++; return; }
    sent.push(guard.revised);
    noteBotTurn(thread, guard.revised, { now: T0 + i * 2 + 1 });
  });
  const rate = repetitionRate(sent);
  const shapes = new Set(sent.map((s) => structureFingerprint(s).shape));
  t.diagnostic(`repetition rate ${rate} over ${sent.length} sent `
    + `(${blocked} blocked, ${shapes.size} distinct structures)`);
  assert.ok(blocked >= 2, 'guards blocked the verbatim repeats');
  assert.ok(rate < 0.1, `repetition rate ${rate}`);
  assert.ok(shapes.size >= 3, 'structure variety maintained');
  assert.equal(repetitionRate(['same reply here', 'same reply here']), 1);
});

test('entity extraction sanity', () => {
  const found = extractEntities('ask Maxim about the new iphone 16');
  assert.ok(found.some((e) => e.text === 'maxim' && e.person));
  assert.ok(found.some((e) => e.text === 'iphone 16'));
  const ranked = salientEntities({
    entities: [
      { text: 'pc', kind: 'thing', mentions: 1, lastTurn: 1 },
      { text: '5080', kind: 'model', mentions: 2, lastTurn: 3 }
    ],
    turnCount: 3
  });
  assert.equal(ranked[0].text, '5080');
});

// ----------------------------------------------------------------
// Unified add-ons: sarcasm end-to-end, social decision,
// autonomous contribution value
// ----------------------------------------------------------------
test('sarcasm e2e: detect -> tease play-as -> playful guidance', () => {
  const cases = [
    ['yeah right', { previousText: 'i never lose, im him' }, 'affirm'],
    ['nice', { previousText: 'my pc died yesterday' }, 'compliment'],
    ['thanks a lot', { previousText: 'sorry i deleted ur file, my bad' }, 'gratitude'],
    ['oh great, ranked again', {}, null]
  ];
  for (const [text, context, literal] of cases) {
    const read = sarcasmRead(text, context);
    assert.equal(read.isSarcasm, true, text);
    assert.equal(read.intent, 'sarcasm', text);
    assert.equal(read.playAs, 'tease', text);
    assert.equal(read.mode, 'teasing', text);
    assert.equal(read.literal, false, text);
    if (literal) assert.equal(read.literalIntent, literal, text);
    // Guidance is playful, explicitly not defensive/literal.
    assert.equal(read.guidance.tone, 'playful', text);
    assert.ok(read.guidance.avoid.includes('defensive'), text);
    assert.ok(read.guidance.avoid.includes('literal-answer'), text);
    assert.equal(read.guidance.lengthHint, 'short', text);
    // classifyIntent carries the same read for the pipeline, and
    // the length policy keeps the reply short.
    const classified = classifyIntent(text, context);
    assert.equal(classified.sarcasm, true, text);
    assert.equal(classified.responseGuidance.tone, 'playful', text);
    assert.equal(lengthForContext({ intent: classified }).mode, 'short', text);
  }
  // Sincere praise is NOT sarcasm and keeps compliment guidance.
  const sincere = sarcasmRead('nice', { previousText: 'we won lets go' });
  assert.equal(sincere.isSarcasm, false);
  assert.equal(sincere.intent, 'compliment');
  // Addressed sarcasm still gets a (short, playful) reply; room
  // sarcasm in fast flow does not interrupt.
  assert.equal(socialDecision('yeah right', {
    previousText: 'i never lose, im him', addressedToBot: true
  }).action, 'speak');
  assert.equal(socialDecision('yeah right', {
    previousText: 'i never lose, im him',
    humanRate: 5, humanTurnsSinceBot: 6
  }).action, 'silence');
});

test('social decision: ownership + duplicate prevention hints', () => {
  assert.equal(conversationOwnership({ addressedToBot: true }).owner, 'bot');
  assert.equal(conversationOwnership({
    humanRate: 5, humanTurnsSinceBot: 6
  }).handoff, 'yield');
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, 'nah ranked is rigged. what about you?', { now: T0 });
  noteBotTurn(thread, 'wait casual is dead. u still playing?', { now: T0 + 1 });
  assert.equal(conversationOwnership({ thread }).owner, 'user',
    'bot question open -> user owns the next turn');
  const hints = duplicatePreventionHints({ thread });
  assert.ok(hints.avoidOpeners.includes('nah'));
  assert.ok(hints.avoidStructures.includes('opener+claim+question'));
  assert.ok(hints.avoidFollowUps.some((f) => f.includes('what about you')));
  const decision = socialDecision('ranked is rigged', {
    thread, addressedToBot: true,
    candidate: 'the matchmaking puts u against stacks because solo queue has no stack protection, thats the actual problem'
  });
  assert.equal(decision.action, 'speak');
  assert.equal(decision.ownership.owner, 'bot');
  assert.ok(decision.duplicateHints.hints.length >= 2);
  assert.ok(decision.contribution.score > 0.4);
});

test('contribution value: new info/callback/question vs noise', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteUserTurn(thread, 'i wanna buy a new pc', { now: T0 });
  noteUserTurn(thread, 'something with a 5080', { now: T0 + 1 });
  noteBotTurn(thread, 'the 5080 build is worth it at 1440p', { now: T0 + 2 });

  const valuable = contributionValue(
    'the 5080 is worth it specifically at 1440p because at 1080p ur cpu bottlenecks it, what monitor u running?',
    { thread });
  assert.ok(valuable.score >= 0.55, JSON.stringify(valuable));
  assert.equal(valuable.verdict, 'contribute');
  assert.ok(valuable.components.newInfo > 0.4);
  assert.ok(valuable.components.question >= 0.8);

  const noise = contributionValue('lol fr thats interesting',
    { thread });
  assert.equal(noise.verdict, 'skip');
  assert.ok(noise.penalties.generic > 0);

  const repeat = contributionValue(
    'the 5080 build is worth it at 1440p', { thread });
  assert.ok(repeat.penalties.repetition > 0, JSON.stringify(repeat));
  assert.ok(repeat.score < valuable.score);

  const interrupting = contributionValue(
    'the 5080 build is worth it specifically at 1440p because of the cpu bottleneck',
    { thread, humanRate: 6, humanTurnsSinceBot: 8 });
  assert.ok(interrupting.penalties.interruption > 0);
  assert.ok(interrupting.score < valuable.score);

  // Low-value candidate vetoes unaddressed speaking in the
  // unified decision; addressed/distress still speak.
  const vetoed = socialDecision('ranked is rigged', {
    thread, topic: 'ranked', candidate: 'lol fr'
  });
  assert.equal(vetoed.action, 'silence');
  assert.equal(vetoed.reason, 'low-value-contribution');
});
