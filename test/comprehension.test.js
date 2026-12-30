// Comprehension layer: multi-hop thread reasoning, uncertainty
// calibration, specific clarification, and chat instruction
// following (parse + apply + verify).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reasonThread, calibrate, clarifyQuestion,
  parseInstructions, applyInstructions, verifyInstructions,
  CALIBRATION_THRESHOLDS
} from '../src/comprehension.js';

// --- Multi-hop: comparative chains --------------------------------

test('multi-hop 3-chain: A > B > C answers A vs C by transitivity', () => {
  const r = reasonThread(
    ['A is taller than B', 'B is taller than C'],
    'who is taller, A or C?');
  assert.equal(r.answered, true);
  assert.equal(r.value, 'A');
  assert.match(r.answer, /A is taller than C/);
  assert.deepEqual(r.chain, ['A', 'B', 'C']);
  assert.equal(r.hops, 2);
  assert.equal(r.kind, 'deduction');
  assert.equal(r.action, 'answer');
  assert.equal(r.evidence.length, 2);
});

test('multi-hop 4-chain with yes/no polarity from question order', () => {
  const history = ['A is taller than B', 'B is taller than C', 'C is taller than D'];
  const yes = reasonThread(history, 'is A taller than D?');
  assert.match(yes.answer, /^yes — A is taller than D/);
  assert.equal(yes.hops, 3);
  const no = reasonThread(history, 'is D taller than A?');
  assert.match(no.answer, /^no — A is taller than D/);
  assert.equal(no.value, 'A');
});

test('direct comparative is stated, one hop, high confidence', () => {
  const r = reasonThread(['Lee is taller than Sam'], 'who is taller, Sam or Lee?');
  assert.equal(r.value, 'Lee');
  assert.equal(r.hops, 1);
  assert.equal(r.kind, 'stated');
  assert.ok(r.confidence >= 0.9);
});

test('comparatives combine inside one sentence and across dimensions', () => {
  const r = reasonThread(
    ['Sam is taller than Lee and Lee is taller than Kim'],
    'is Sam taller than Kim?');
  assert.match(r.answer, /^yes/);
  assert.deepEqual(r.chain, ['Sam', 'Lee', 'Kim']);

  const age = reasonThread(
    ['Ana is older than Ben', 'Ben is older than Cara'],
    'who is younger, Ana or Cara?');
  assert.equal(age.value, 'Cara');
  assert.match(age.answer, /Cara is younger than Ana/);
});

test('antonym chains flip correctly (shorter chain -> taller answer)', () => {
  const r = reasonThread(
    ['A is shorter than B', 'B is shorter than C'],
    'who is taller, A or C?');
  assert.equal(r.value, 'C');
  assert.deepEqual(r.chain, ['C', 'B', 'A']);
});

test('lowercase chat names and two-word names both chain', () => {
  const lower = reasonThread(
    ['sam is faster than lee', 'lee is faster than kim'],
    'who is faster, sam or kim?');
  assert.equal(lower.value, 'sam');
  const twoWord = reasonThread(
    ['Mary Ann is older than Bob', 'Bob is older than Kim'],
    'who is the oldest?');
  assert.equal(twoWord.value, 'Mary Ann');
});

test('superlative over a full chain; partial order stays unknown', () => {
  const full = reasonThread(
    ['A is taller than B', 'B is taller than C'], 'who is the tallest?');
  assert.equal(full.value, 'A');
  const shortest = reasonThread(
    ['A is taller than B', 'B is taller than C'], 'who is the shortest?');
  assert.equal(shortest.value, 'C');

  const partial = reasonThread(
    ['A is taller than B', 'C is taller than D'], 'who is the tallest?');
  assert.equal(partial.answered, false);
  assert.equal(partial.answer, null);
  assert.match(partial.clarification, /A|B|C|D/);
});

test('numeric attributes compare across turns', () => {
  const r = reasonThread(
    [{ text: 'Mia is 20 years old' }, { content: 'Noah is 15 years old' }],
    'who is older, Mia or Noah?');
  assert.equal(r.value, 'Mia');
  const tall = reasonThread(
    ['Sam is 180 cm tall', 'Lee is 1.7 m tall'],
    'who is taller, Sam or Lee?');
  assert.equal(tall.value, 'Sam');
});

test('contradictory chain is not guessed; clarification names it', () => {
  const r = reasonThread(
    ['A is taller than B', 'B is taller than A'], 'who is taller, A or B?');
  assert.equal(r.answered, false);
  assert.match(r.clarification, /don't line up/);
  assert.match(r.clarification, /A or B/);
});

test('unrelated people: unknown, never a guessed name', () => {
  const r = reasonThread(['Sam is taller than Lee'], 'who is taller, Sam or Kim?');
  assert.equal(r.answered, false);
  assert.equal(r.value, null);
  assert.equal(r.action, 'clarify');
});

// --- Multi-hop: ownership chains ----------------------------------

test('ownership 3-chain: "so who has it now" follows transfers', () => {
  const r = reasonThread(
    ['Ana gave the keys to Ben', 'Ben gave them to Cara'],
    'so who has it now?');
  assert.equal(r.answered, true);
  assert.equal(r.value, 'Cara');
  assert.match(r.answer, /Cara has the keys now/);
  assert.equal(r.hops, 2);
  assert.equal(r.kind, 'deduction');
});

test('ownership: has -> lent -> returned lands back on the owner', () => {
  const r = reasonThread(
    ['Ana has the book', 'Ana gave the book to Ben',
     'Ben lent it to Cara', 'Cara gave it back to Ana'],
    'who has the book now?');
  assert.equal(r.value, 'Ana');
});

test('ownership: took-from and ditransitive gave forms', () => {
  const took = reasonThread(
    ['Ben has the phone', 'Cara took the phone from Ben'],
    'who has the phone now?');
  assert.equal(took.value, 'Cara');
  const ditransitive = reasonThread(
    ['Ana gave Ben the ticket'], 'who has the ticket?');
  assert.equal(ditransitive.value, 'Ben');
  assert.equal(ditransitive.kind, 'stated');
});

test('ownership unknown item asks which, naming known items', () => {
  const r = reasonThread(
    ['Ana has the keys', 'Ben has the wallet'], 'who has it now?');
  // Two candidate items, pronoun unresolved: the last-mentioned
  // item wins only if tracked; either way it must not invent.
  if (r.answered) assert.ok(['Ana', 'Ben'].includes(r.value));
  else assert.match(r.clarification, /keys|wallet/);
  const empty = reasonThread([], 'who has it now?');
  assert.equal(empty.answered, false);
  assert.ok(empty.clarification.length > 0);
});

// --- Multi-hop: location chains -----------------------------------

test('location 3-chain: where-is reports direct + outermost', () => {
  const r = reasonThread(
    ['the keys are in the drawer', 'the drawer is in the kitchen',
     'the kitchen is in the house'],
    'where are the keys?');
  assert.equal(r.answered, true);
  assert.match(r.answer, /keys are in the drawer/);
  assert.match(r.answer, /house/);
  assert.deepEqual(r.chain, ['keys', 'drawer', 'kitchen', 'house']);
  assert.equal(r.hops, 3);
});

test('location containment answers yes/no through the chain', () => {
  const history = ['the keys are in the drawer', 'the drawer is in the kitchen'];
  const yes = reasonThread(history, 'are the keys in the kitchen?');
  assert.match(yes.answer, /^yes/);
  assert.equal(yes.value, true);
  const no = reasonThread(history, 'are the keys in the garage?');
  assert.match(no.answer, /^no/);
  assert.equal(no.value, false);
});

test('location: people and proper nouns, put-in form', () => {
  const paris = reasonThread(
    ['Paris is in France', 'France is in Europe'], 'where is Paris?');
  assert.match(paris.answer, /^Paris is in France/);
  assert.match(paris.answer, /Europe/);
  const wallet = reasonThread(
    ['Sam put the wallet in the bag', 'the bag is in the car'],
    'where is the wallet?');
  assert.match(wallet.answer, /wallet is in the bag/);
  assert.match(wallet.answer, /car/);
});

// --- Calibration ---------------------------------------------------

test('calibration ordering: known fact > inference > guess', () => {
  const known = calibrate({ kind: 'known-fact' });
  const inference = calibrate({ kind: 'inference' });
  const guess = calibrate({ kind: 'guess' });
  assert.ok(known.confidence > inference.confidence);
  assert.ok(inference.confidence > guess.confidence);
  assert.equal(known.level, 'high');
  assert.equal(inference.level, 'medium');
  assert.equal(guess.level, 'low');
});

test('calibration actions at the thresholds', () => {
  assert.equal(calibrate('known-fact').action, 'answer');
  assert.equal(calibrate({ kind: 'inference' }).action, 'hedge');
  assert.equal(calibrate({ kind: 'inference' }).hedge, true);
  assert.equal(calibrate({ kind: 'guess' }).action, 'abstain');
  assert.equal(calibrate({ kind: 'unknown' }).action, 'abstain');
  assert.equal(
    calibrate({ kind: 'unknown', ambiguity: 'which Alex' }).action, 'clarify');
  assert.equal(CALIBRATION_THRESHOLDS.answer, 0.8);
});

test('calibration: hops, contradictions, ambiguity, corroboration move the score', () => {
  const short = calibrate({ kind: 'deduction', hops: 2 });
  const long = calibrate({ kind: 'deduction', hops: 5 });
  assert.ok(short.confidence > long.confidence);
  assert.equal(short.action, 'answer');

  const contradicted = calibrate({ kind: 'stated', contradictions: 1 });
  assert.ok(contradicted.confidence < calibrate({ kind: 'stated' }).confidence);
  assert.equal(contradicted.action, 'clarify');

  const ambiguous = calibrate({ kind: 'inference', candidates: ['Alex A', 'Alex B'] });
  assert.equal(ambiguous.action, 'clarify');

  const corroborated = calibrate({ kind: 'inference', sources: 3 });
  assert.ok(corroborated.confidence > calibrate({ kind: 'inference' }).confidence);

  const stale = calibrate({ kind: 'stated', stale: true });
  assert.ok(stale.confidence < calibrate({ kind: 'stated' }).confidence);
  assert.ok(calibrate({ kind: 'known-fact' }).reasons.length > 0);
});

// --- Clarification quality -----------------------------------------

test('clarify: candidates become "do you mean A or B"', () => {
  const q = clarifyQuestion({ entity: 'Alex', candidates: ['from school', 'from work'] });
  assert.match(q, /which Alex/);
  assert.match(q, /Alex from school or Alex from work/);
  const bare = clarifyQuestion({ candidates: ['the house keys', 'the car keys'] });
  assert.match(bare, /do you mean the house keys or the car keys/);
});

test('clarify: timeframe, person, place, concept name the missing slot', () => {
  assert.match(clarifyQuestion({ type: 'timeframe' }), /what timeframe/);
  assert.match(clarifyQuestion({ type: 'timeframe' }), /today/);
  assert.match(clarifyQuestion('he said he would do it'), /who are you referring to/);
  assert.match(clarifyQuestion({ type: 'place', entity: 'the meetup' }), /where exactly/);
  assert.match(clarifyQuestion({ type: 'concept', entity: 'aura farming' }),
    /what do you mean by "aura farming"/);
  assert.match(clarifyQuestion({ type: 'contradiction', candidates: ['Sam has it', 'Lee has it'] }),
    /don't line up/);
});

test('clarify: never generic, even with no analysis', () => {
  for (const input of ['', null, undefined, {}, 'that thing', 'later']) {
    const q = clarifyQuestion(input);
    assert.ok(q.endsWith('?'), q);
    assert.doesNotMatch(q, /explain|can you clarify|more detail/i, q);
    assert.ok(q.length > 15, q);
  }
});

// --- Instruction parsing -------------------------------------------

test('parse: every constraint type is recognised', () => {
  assert.equal(parseInstructions('answer in one word').oneWord, true);
  assert.equal(parseInstructions('only yes or no').yesNoOnly, true);
  assert.equal(parseInstructions('list 3').listCount, 3);
  assert.equal(parseInstructions('give me three reasons').listCount, 3);
  assert.equal(parseInstructions('make it rhyme').rhyme, true);
  assert.equal(parseInstructions('all caps').case, 'upper');
  assert.equal(parseInstructions('all lowercase').case, 'lower');
  assert.equal(parseInstructions("without the letter e").noLetter, 'e');
  assert.equal(parseInstructions('start with well').startWith, 'well');
  assert.equal(parseInstructions("start with 'listen'").startWith, 'listen');
  assert.equal(parseInstructions('keep it short').length, 'short');
  assert.equal(parseInstructions('in detail please').length, 'long');
  assert.equal(parseInstructions('bullet points').format, 'bullets');
  assert.equal(parseInstructions('numbered list').format, 'numbered');
  assert.equal(parseInstructions('in two sentences').sentences, 2);
  assert.equal(parseInstructions('max 5 words').maxWords, 5);
  assert.equal(parseInstructions('what is the capital').constraints.length, 0);
});

test('parse: later case correction wins', () => {
  assert.equal(parseInstructions('all caps, actually lowercase').case, 'lower');
  assert.equal(parseInstructions('lowercase, no wait, all caps').case, 'upper');
});

// --- Instruction application + verification ------------------------

const compliant = (answer, instruction) => {
  const ins = parseInstructions(instruction);
  const out = applyInstructions(answer, ins);
  const verdict = verifyInstructions(out, ins);
  assert.equal(verdict.ok, true,
    `${instruction} -> ${JSON.stringify(out)} violations ${verdict.violations}`);
  return out;
};

test('apply+verify: one word extracts the payload word', () => {
  assert.equal(compliant('the capital is Paris', 'answer in one word'), 'Paris');
  assert.equal(compliant('Paris', 'one word only'), 'Paris');
});

test('apply+verify: only yes/no from polarity, negation flips', () => {
  assert.equal(compliant('the sky is blue', 'only yes or no'), 'yes');
  assert.equal(compliant('it is not raining', 'yes or no only'), 'no');
  assert.equal(compliant("no, that isn't right", 'only yes or no'), 'no');
});

test('apply+verify: list 3 trims to exactly three, bullets/numbered format', () => {
  const numbered = compliant('apples, bananas, oranges, grapes', 'list 3');
  assert.equal(numbered.split('\n').length, 3);
  assert.match(numbered, /^1\. apples/);
  const bullets = compliant('apples, bananas and oranges', 'list 3 in bullet points');
  assert.ok(bullets.split('\n').every((l) => l.startsWith('- ')));
  const plain = compliant('one\ntwo\nthree\nfour', 'numbered list');
  assert.match(plain, /4\. four/);
});

test('apply+verify: rhyme produces a rhyming couplet, keeps content', () => {
  const out = compliant('the answer is 42', 'make it rhyme');
  assert.match(out, /42/);
  assert.equal(out.split('\n').length, 2);
  // Already-rhyming input is left alone.
  const kept = compliant('we found the light\nand it felt right', 'make it rhyme');
  assert.match(kept, /found the light/);
});

test('apply+verify: uppercase / lowercase', () => {
  assert.equal(compliant('hello there', 'all caps'), 'HELLO THERE');
  assert.equal(compliant('Hello There', 'all lowercase'), 'hello there');
});

test('apply+verify: no letter e (lipogram)', () => {
  const out = compliant('the cat is here', 'without the letter e');
  assert.doesNotMatch(out, /e/i);
  const yes = compliant('yes, the answer is true', 'no letter e');
  assert.doesNotMatch(yes, /e/i);
});

test('apply+verify: start with X, end with X', () => {
  assert.match(compliant('it is fine', 'start with well'), /^well /);
  assert.match(compliant("it is fine", "start with 'listen'"), /^listen /);
  assert.match(compliant('it is fine', 'end with thanks'), /thanks$/);
});

test('apply+verify: short truncates, long elaborates', () => {
  const short = compliant(
    'this is a very long answer with many many words in it that keeps going on and on',
    'keep it short');
  assert.ok(short.split(/\s+/).length <= 12);
  const long = compliant('yes', 'give a long answer in detail');
  assert.ok(long.split(/\s+/).length >= 40);
  assert.match(long, /yes/);
});

test('apply+verify: max words and sentence count', () => {
  const capped = compliant('one two three four five six seven', 'max 5 words');
  assert.equal(capped.split(/\s+/).length, 5);
  const two = compliant('First point here. Second point here. Third point here.',
    'in two sentences');
  assert.equal((two.match(/\./g) ?? []).length, 2);
});

test('apply: combined constraints compose (bullets + caps, one word + caps)', () => {
  const out = compliant('apples, bananas, oranges', 'list 3 in bullet points, all caps');
  assert.match(out, /- APPLES/);
  assert.equal(compliant('the capital is Paris', 'one word, all lowercase'), 'paris');
  assert.equal(compliant('the sky is blue', 'only yes or no, all caps'), 'YES');
});

test('apply: accepts raw instruction text and constraint arrays too', () => {
  assert.equal(applyInstructions('hello', 'all caps'), 'HELLO');
  const ins = parseInstructions('all caps');
  assert.equal(applyInstructions('hello', ins.constraints), 'HELLO');
  assert.equal(applyInstructions('hello', null), 'hello');
  assert.equal(applyInstructions('', 'all caps'), '');
});

test('verify: catches non-compliant answers constraint by constraint', () => {
  const ins = parseInstructions('answer in one word, all caps, without the letter e');
  const verdict = verifyInstructions('hello there friend', ins);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.violations.includes('one-word'));
  assert.ok(verdict.violations.includes('case'));
  assert.ok(verdict.violations.includes('no-letter'));
  assert.ok(verdict.checks.every((c) => typeof c.detail === 'string'));

  const listVerdict = verifyInstructions('only one item', parseInstructions('list 3'));
  assert.equal(listVerdict.ok, false);
  assert.deepEqual(listVerdict.violations, ['list-count']);
});
