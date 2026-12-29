// Reasoning + quality gate — the Gone Quiet live failure is the
// gate case at the top:
//   Pretz: "do you understand what we're talking about"
//   Zo:    "yeah i understand"        (claimed, did not)
//   Pretz: "put me on Gone Quiet"
//   Zo:    "put me on Gone Quiet"     (echoed the request)
// reasonTurn must read both turns honestly, and qualityGate must
// refuse both of Zo's actual replies while passing the honest
// clarification / known-role action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clarificationLineFor, evaluateSelf, qualityGate, reasonTurn,
  similarityMetrics
} from '../src/reasoning.js';

const ROLES = ['Member', 'VIP', 'Mod'];
const PARTICIPANTS = ['Pretz', 'Milo', 'Zo'];

const comprehensionTurn = (overrides = {}) => reasonTurn({
  text: "do you understand what we're talking about",
  speaker: 'Pretz',
  addressedBot: 'Zo',
  recentLines: [
    { speaker: 'Pretz', text: 'nah because that whole thing earlier was actually crazy' },
    { speaker: 'Milo', text: 'fr it makes no sense' }
  ],
  roles: ROLES,
  participants: PARTICIPANTS,
  ...overrides
});

const roleTurn = (overrides = {}) => reasonTurn({
  text: 'put me on Gone Quiet',
  speaker: 'Pretz',
  addressedBot: 'Zo',
  recentLines: [
    { speaker: 'Pretz', text: "do you understand what we're talking about" },
    { speaker: 'Zo', text: 'yeah i understand', bot: true }
  ],
  roles: ROLES,
  participants: PARTICIPANTS,
  ...overrides
});

// ----------------------------------------------------------------
// The exact live sequence, at reasoning level.
// ----------------------------------------------------------------

test('gone quiet: comprehension check with no tracked topic is not known', () => {
  const r = comprehensionTurn();
  assert.equal(r.type, 'comprehension-check');
  assert.equal(r.speaker, 'Pretz');
  assert.equal(r.addressed, 'Zo');
  assert.equal(r.addressedToBot, true);
  assert.equal(r.previous.speaker, 'Milo');
  assert.match(r.happening, /Pretz/);
  assert.match(r.happening, /understands/);
  assert.equal(r.comprehension.known, false);
  assert.equal(r.comprehension.honestAnswer.canClaimUnderstanding, false);
  assert.equal(r.comprehension.honestAnswer.mustClarify, true);
  assert.match(r.comprehension.honestAnswer.strategy,
    /^admit-(unknown|partial)-and-ask$/);
  assert.ok(r.clarificationLine);
  assert.match(r.clarificationLine,
    /not|lost|missed|context|talking about/i);
  assert.equal(r.shouldRespond, true);
});

test('gone quiet: "yeah i understand" is pretend-understanding, regenerate', () => {
  const reasoning = comprehensionTurn();
  const gate = qualityGate('yeah i understand', {
    userText: reasoning.text, reasoning
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.action, 'regenerate');
  assert.ok(gate.problemCodes.includes('pretend-understanding'));
  assert.ok(gate.problemCodes.includes('empty-ack'));
  assert.ok(gate.score < 0.6);
  const self = evaluateSelf('yeah i understand', reasoning);
  assert.equal(self.ok, false);
  assert.ok(self.failures.includes('understands-ask'));
  assert.ok(self.failures.includes('honest-about-unknowns'));
});

test('gone quiet: honest admission passes the gate', () => {
  const reasoning = comprehensionTurn();
  for (const candidate of [
    reasoning.comprehension.honestAnswer.line,
    reasoning.clarificationLine,
    'honestly not fully, catch me up?'
  ]) {
    const gate = qualityGate(candidate, {
      userText: reasoning.text, reasoning
    });
    assert.equal(gate.ok, true, candidate);
    assert.equal(gate.action, 'send', candidate);
  }
});

test('gone quiet: role request names an unknown concept', () => {
  const r = roleTurn();
  assert.equal(r.type, 'role-request');
  assert.deepEqual(r.unknownConcepts, ['Gone Quiet']);
  assert.equal(r.roleRequest.role, 'Gone Quiet');
  assert.equal(r.roleRequest.target, 'self');
  assert.equal(r.roleRequest.action, 'grant');
  assert.equal(r.roleRequest.knownRole, false);
  assert.equal(r.comprehension.known, false);
  assert.equal(r.comprehension.honestAnswer.strategy,
    'clarify-unknown-concept');
  assert.match(r.clarificationLine, /Gone Quiet/);
  assert.match(r.clarificationLine, /\?/);
  assert.equal(r.shouldRespond, true);
  assert.equal(r.previous.text, 'yeah i understand');
  assert.deepEqual(r.recentBotLines, ['yeah i understand']);
});

test('gone quiet: echoing the request hard-fails', () => {
  const reasoning = roleTurn();
  const gate = qualityGate('put me on Gone Quiet', {
    userText: reasoning.text, reasoning
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.action, 'regenerate');
  assert.ok(gate.problemCodes.includes('echo'));
  assert.equal(gate.metrics.echo.containment, 1);
  const self = evaluateSelf('put me on Gone Quiet', reasoning);
  assert.ok(self.failures.includes('adds-value'));
  assert.ok(self.failures.includes('addresses-intention'));
});

test('gone quiet: paraphrasing the request adds no value', () => {
  const reasoning = roleTurn();
  const gate = qualityGate('so you want me to put you on Gone Quiet', {
    userText: reasoning.text, reasoning
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.action, 'regenerate');
  assert.ok(gate.problemCodes.includes('paraphrase-no-value'));
});

test('gone quiet: claiming the unknown role was applied hard-fails', () => {
  const reasoning = roleTurn();
  for (const candidate of [
    'done, added you to Gone Quiet',
    'Gone Quiet is the quiet role, obviously'
  ]) {
    const gate = qualityGate(candidate, {
      userText: reasoning.text, reasoning
    });
    assert.equal(gate.ok, false, candidate);
    assert.ok(
      gate.problemCodes.includes('false-action-claim')
      || gate.problemCodes.includes('unknown-concept-claim'),
      `${candidate}: ${gate.problemCodes}`);
  }
});

test('gone quiet: the clarification line passes and self-checks clean', () => {
  const reasoning = roleTurn();
  const gate = qualityGate(reasoning.clarificationLine, {
    userText: reasoning.text, reasoning
  });
  assert.equal(gate.ok, true);
  assert.equal(gate.action, 'send');
  assert.deepEqual(gate.problemCodes, []);
  const self = evaluateSelf(reasoning.clarificationLine, reasoning);
  assert.equal(self.total, 7);
  assert.equal(self.passed, 7);
  assert.equal(self.ok, true);
});

test('gone quiet: known role in the list is known, action passes', () => {
  const reasoning = roleTurn({ roles: [...ROLES, 'Gone Quiet'] });
  assert.deepEqual(reasoning.unknownConcepts, []);
  assert.equal(reasoning.roleRequest.knownRole, true);
  assert.equal(reasoning.comprehension.known, true);
  assert.equal(reasoning.clarificationLine, null);
  const gate = qualityGate("done, you're on Gone Quiet now", {
    userText: reasoning.text, reasoning
  });
  assert.equal(gate.ok, true);
  assert.equal(gate.action, 'send');
});

test('gone quiet: role already explained in recent lines is context', () => {
  const reasoning = roleTurn({
    recentLines: [
      { speaker: 'Milo', text: 'the Gone Quiet role is for people who went silent' }
    ]
  });
  assert.deepEqual(reasoning.unknownConcepts, []);
});

// ----------------------------------------------------------------
// Comprehension honesty.
// ----------------------------------------------------------------

test('comprehension: tracked topic earns confirm-with-specifics', () => {
  const reasoning = comprehensionTurn({
    topic: 'the ranked grind',
    recentLines: [
      { speaker: 'Pretz', text: 'the ranked grind is killing me tonight' }
    ]
  });
  assert.equal(reasoning.comprehension.known, true);
  assert.equal(reasoning.comprehension.topic, 'the ranked grind');
  assert.equal(reasoning.comprehension.honestAnswer.strategy,
    'confirm-with-specifics');
  assert.match(reasoning.comprehension.honestAnswer.line,
    /ranked grind/);
  const specific = qualityGate(
    'yeah, we are talking about the ranked grind',
    { userText: reasoning.text, reasoning });
  assert.equal(specific.ok, true);
  // Bare ack when it genuinely knows: weak (soft), not a lie.
  const bare = qualityGate('yeah i understand', {
    userText: reasoning.text, reasoning
  });
  assert.equal(bare.ok, true);
  assert.ok(!bare.problemCodes.includes('pretend-understanding'));
  assert.ok(bare.problems.every((p) => p.severity === 'soft'));
});

test('comprehension: substantive room talk, no topic, is partial', () => {
  const reasoning = comprehensionTurn({
    recentLines: [
      { speaker: 'Pretz', text: 'the new update broke ranked matchmaking completely' },
      { speaker: 'Milo', text: 'queue times doubled since the patch dropped yesterday' }
    ]
  });
  assert.equal(reasoning.comprehension.level, 'partial');
  assert.equal(reasoning.comprehension.known, false);
  assert.equal(reasoning.comprehension.honestAnswer.strategy,
    'admit-partial-and-ask');
  const gate = qualityGate('yeah i understand', {
    userText: reasoning.text, reasoning
  });
  assert.ok(gate.problemCodes.includes('pretend-understanding'));
});

// ----------------------------------------------------------------
// Unknown concepts.
// ----------------------------------------------------------------

test('unknown concepts: capitalized phrase, known list, participants', () => {
  const base = { speaker: 'Pretz', addressedBot: 'Zo' };
  const unknown = reasonTurn({
    ...base, text: 'have you seen Starfall Arena yet'
  });
  assert.deepEqual(unknown.unknownConcepts, ['Starfall Arena']);
  assert.equal(unknown.type, 'question');
  const known = reasonTurn({
    ...base, text: 'have you seen Starfall Arena yet',
    knownConcepts: ['Starfall Arena']
  });
  assert.deepEqual(known.unknownConcepts, []);
  const person = reasonTurn({
    text: 'ask Pretz about it', speaker: 'Milo', addressedBot: 'Zo',
    participants: PARTICIPANTS
  });
  assert.deepEqual(person.unknownConcepts, []);
  // Sentence-initial capitalization is grammar, not a proper noun.
  const grammar = reasonTurn({ ...base, text: 'Ranked is rigged' });
  assert.deepEqual(grammar.unknownConcepts, []);
  // Lowercase role target is still an unknown concept claim.
  const lower = reasonTurn({
    ...base, text: 'put me on gone quiet', roles: ROLES
  });
  assert.equal(lower.type, 'role-request');
  assert.deepEqual(lower.unknownConcepts, ['gone quiet']);
});

// ----------------------------------------------------------------
// Turn types + social read.
// ----------------------------------------------------------------

test('types: question command joke insult clarification continuation', () => {
  const base = { speaker: 'Pretz', addressedBot: 'Zo' };
  const cases = [
    ['what time is the event', 'question'],
    ['send the clip', 'command'],
    ['tell me a joke', 'joke'],
    ['fuck you zo', 'insult'],
    ['wym', 'clarification'],
    ['yeah fr', 'continuation'],
    ['yo whats up everyone', 'greeting'],
    ['give me a second', 'command'],
    ['put me on game', 'command']
  ];
  for (const [text, type] of cases) {
    assert.equal(reasonTurn({ ...base, text }).type, type, text);
  }
});

test('social: sarcasm, teasing, subtle insult, serious vs joking', () => {
  const sarcastic = reasonTurn({
    text: 'oh great, ranked again', speaker: 'Pretz',
    addressedBot: 'Zo',
    recentLines: [
      { speaker: 'Milo', text: 'we lost ranked again, worst game ever' }
    ]
  });
  assert.equal(sarcastic.social.sarcasm, true);
  assert.equal(sarcastic.social.banter, true);
  assert.equal(sarcastic.social.seriousVsJoking, 'joking');
  const literal = qualityGate('glad you are excited for ranked', {
    userText: sarcastic.text, reasoning: sarcastic
  });
  assert.equal(literal.ok, false);
  assert.ok(literal.problemCodes.includes('literal-sarcasm'));

  const subtle = reasonTurn({
    text: 'must be nice, good for you', speaker: 'Pretz',
    addressedBot: 'Zo'
  });
  assert.equal(subtle.social.subtleInsult, true);
  assert.equal(subtle.social.seriousVsJoking, 'mixed');

  const venting = reasonTurn({
    text: 'i am so done, worst day ever, everything sucks',
    speaker: 'Pretz', addressedBot: 'Zo'
  });
  assert.equal(venting.type, 'venting');
  assert.equal(venting.social.seriousVsJoking, 'serious');
  const mocked = qualityGate('lol skill issue', {
    userText: venting.text, reasoning: venting
  });
  assert.equal(mocked.ok, false);
  assert.ok(mocked.problemCodes.includes('tone-mismatch'));
});

// ----------------------------------------------------------------
// Quality gate mechanics.
// ----------------------------------------------------------------

test('gate: generic filler and bare ack to a question fail', () => {
  const reasoning = reasonTurn({
    text: 'what time is the event', speaker: 'Pretz',
    addressedBot: 'Zo'
  });
  const generic = qualityGate('lol fr thats interesting', {
    userText: reasoning.text, reasoning
  });
  assert.equal(generic.ok, false);
  assert.ok(generic.problemCodes.includes('generic'));
  const ack = qualityGate('yeah got it', {
    userText: reasoning.text, reasoning
  });
  assert.equal(ack.ok, false);
  assert.ok(ack.problemCodes.includes('empty-ack'));
  const real = qualityGate('event starts at 8, doors at 7', {
    userText: reasoning.text, reasoning
  });
  assert.equal(real.ok, true);
  assert.equal(real.action, 'send');
});

test('gate: circling a recent bot line fails, fresh line passes', () => {
  const reasoning = reasonTurn({
    text: 'what about ranked tonight', speaker: 'Pretz',
    addressedBot: 'Zo'
  });
  const line = 'ranked is rigged and the queue is cooked tonight';
  const circling = qualityGate(line, {
    userText: reasoning.text, reasoning, recentBotLines: [line]
  });
  assert.equal(circling.ok, false);
  assert.ok(circling.problemCodes.includes('circling'));
  assert.equal(circling.metrics.circling.matchedIndex, 0);
  const fresh = qualityGate('queue was fine earlier, try after 9', {
    userText: reasoning.text, reasoning, recentBotLines: [line]
  });
  assert.ok(!fresh.problemCodes.includes('circling'));
});

test('gate: empty candidate regenerates, silence when not addressed', () => {
  const reasoning = reasonTurn({
    text: 'what time is the event', speaker: 'Pretz',
    addressedBot: 'Zo'
  });
  const empty = qualityGate('', {
    userText: reasoning.text, reasoning
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.action, 'regenerate');
  assert.ok(empty.problemCodes.includes('empty'));

  const room = reasonTurn({
    text: 'yo whats up everyone', speaker: 'Pretz',
    addressedBot: 'Zo', addressedToBot: false, humanRate: 5
  });
  assert.equal(room.shouldRespond, false);
  const silent = qualityGate('yo whats up', {
    userText: room.text, reasoning: room
  });
  assert.equal(silent.action, 'silence');
  assert.equal(silent.ok, false);

  const own = roleTurn({ speaker: 'Zo' });
  assert.equal(own.shouldRespond, false);
});

test('gate: works without precomputed reasoning', () => {
  const gate = qualityGate('put me on Gone Quiet', {
    userText: 'put me on Gone Quiet', roles: ROLES
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.action, 'regenerate');
  assert.ok(gate.problemCodes.includes('echo'));
  assert.equal(gate.reasoning.type, 'role-request');
});

test('similarityMetrics: containment catches short-line echo', () => {
  const echo = similarityMetrics(
    'put me on Gone Quiet', 'put me on Gone Quiet');
  assert.equal(echo.containment, 1);
  assert.equal(echo.jaccard, 1);
  const action = similarityMetrics(
    "done, you're on Gone Quiet now", 'put me on Gone Quiet');
  assert.ok(action.containment < 0.8);
  assert.deepEqual(action.shared.sort(), ['gone', 'quiet']);
});

// ----------------------------------------------------------------
// Clarification lines + self checklist shape.
// ----------------------------------------------------------------

test('clarification: seeded, deterministic, rotates, neutral', () => {
  const reasoning = roleTurn();
  assert.equal(clarificationLineFor(reasoning, 3),
    clarificationLineFor(reasoning, 3));
  const variants = new Set(
    [0, 1, 2, 3, 4, 5, 6, 7].map((seed) =>
      clarificationLineFor(reasoning, seed)));
  assert.ok(variants.size > 1);
  for (const line of variants) {
    assert.match(line, /Gone Quiet/);
    assert.doesNotMatch(line, /\b(bro|fr|ong|ngl|tbh)\b/);
  }
  assert.equal(reasoning.clarificationVariants.length, 4);
  assert.ok(reasoning.clarificationVariants
    .includes(reasoning.clarificationLine));
});

test('evaluateSelf: seven named checks, failures listed', () => {
  const reasoning = roleTurn();
  const self = evaluateSelf('yeah got it', reasoning);
  assert.equal(self.total, 7);
  assert.deepEqual(self.checks.map((c) => c.id), [
    'understands-ask', 'adds-value', 'honest-about-unknowns',
    'addresses-intention', 'not-circling', 'tone-matches',
    'should-speak'
  ]);
  for (const check of self.checks) {
    assert.equal(typeof check.pass, 'boolean');
    assert.ok(check.question.length > 5);
    assert.ok(check.detail.length > 0);
  }
  assert.equal(self.ok, false);
  assert.ok(self.failures.includes('addresses-intention'));
  assert.equal(self.passed + self.failures.length, 7);
});
