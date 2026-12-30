// Understanding layer: entities, relations, coreference, negation
// & scope, quantifiers, temporal reasoning. Tricky cases are named
// tests: double negation, not-all, he-gave-it-to-her, pronoun
// chains across three turns.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeUnderstanding, resolveReferences, extractEntities,
  extractRelations, analyzeNegation, analyzeQuantifiers,
  analyzeTemporal
} from '../src/understanding.js';

// Tuesday 2026-12-29 (UTC) — weekday offsets are computed from it.
const NOW = Date.UTC(2026, 11, 29, 12);
const at = (text, history = []) =>
  analyzeUnderstanding(text, history, { now: NOW });

// --- Entities -------------------------------------------------------

test('entities: people mentions, @names, discord ids', () => {
  const r = at('ask @sarah and <@123456> about it');
  assert.deepEqual(r.people.map((p) => p.text), ['@sarah', '<@123456>']);
  assert.equal(r.people[1].value, '123456');
  assert.ok(r.people.every((p) => p.mention));
});

test('entities: proper nouns, known names are people with gender', () => {
  const r = at('Marcus met Sarah in New York');
  const marcus = r.entities.find((e) => e.text === 'Marcus');
  const sarah = r.entities.find((e) => e.text === 'Sarah');
  const york = r.entities.find((e) => e.text === 'New York');
  assert.equal(marcus.type, 'person');
  assert.equal(marcus.gender, 'male');
  assert.equal(sarah.gender, 'female');
  assert.equal(york.type, 'proper');
  assert.ok(r.properNouns.length >= 3);
});

test('entities: sentence-initial common word is not a proper noun', () => {
  const r = at('Pizza is great');
  assert.deepEqual(r.properNouns, []);
  assert.deepEqual(r.people, []);
});

test('entities: role nouns are people, plurals are plural', () => {
  const r = at('my brother and the boys left');
  const brother = r.people.find((p) => p.text === 'my brother');
  const boys = r.people.find((p) => p.text === 'boys');
  assert.equal(brother.gender, 'male');
  assert.equal(boys.plural, true);
});

test('entities: numbers — digits, words, percent, ordinals', () => {
  const r = at('twenty three people, 50% sure, first place, 7 cars');
  assert.deepEqual(r.numbers.map((n) => n.value), [23, 50, 1, 7]);
  assert.equal(r.numbers[1].unit, '%');
  assert.equal(r.numbers[2].ordinal, true);
});

test('entities: bare "one" is a pronoun, "one dog" is a number', () => {
  assert.deepEqual(at('i want the red one').numbers, []);
  assert.deepEqual(at('one dog').numbers.map((n) => n.value), [1]);
});

test('entities: dates in ISO, slash, and month-name forms', () => {
  assert.equal(at('on 2026-12-29').dates[0].value, '2026-12-29');
  assert.equal(at('on 12/29/2026').dates[0].value, '2026-12-29');
  assert.deepEqual(at('on Dec 29').dates[0].value,
    { month: 12, day: 29, year: null });
  assert.deepEqual(at('on 29 December 2026').dates[0].value,
    { month: 12, day: 29, year: 2026 });
});

test('entities: times normalize to 24h', () => {
  const r = at('at 3:52 AM, 15:30, 3pm, noon, midnight');
  assert.deepEqual(r.times.map((t) => t.value),
    ['03:52', '15:30', '15:00', '12:00', '00:00']);
});

test('entities: money — symbols, k multiplier, words', () => {
  const r = at('it was $1,200.50, then €50, £10, $50k, fifty dollars, 20 bucks');
  assert.deepEqual(r.money.map((m) => [m.value, m.currency]), [
    [1200.5, 'USD'], [50, 'EUR'], [10, 'GBP'],
    [50000, 'USD'], [50, 'USD'], [20, 'USD']
  ]);
});

test('entities: urls incl. bare discord.gg invites, punctuation trimmed', () => {
  const r = at('see https://example.com/x, or discord.gg/uhh.');
  assert.deepEqual(r.urls.map((u) => u.text),
    ['https://example.com/x', 'discord.gg/uhh']);
});

test('entities: numbers inside money/dates are not double-counted', () => {
  assert.deepEqual(at('it cost $50').numbers, []);
  assert.deepEqual(at('on 2026-12-29').numbers, []);
  assert.deepEqual(at('at 3:52 AM').numbers, []);
});

test('entities: noun phrases are things with modifiers kept', () => {
  const r = at('Marcus bought a red car');
  const car = r.entities.find((e) => e.type === 'thing');
  assert.equal(car.text, 'red car');
  assert.ok(car.span.start < car.span.end);
});

// --- Relations ------------------------------------------------------

test('relations: X is Y, X is from Y, X lives in Y', () => {
  const [is] = at('Marcus is a teacher').relations;
  assert.deepEqual([is.subject, is.predicate, is.object],
    ['Marcus', 'is', 'teacher']);
  const [from] = at('Sarah is from Paris').relations;
  assert.deepEqual([from.subject, from.predicate, from.object],
    ['Sarah', 'is-from', 'Paris']);
  const [lives] = at('Marcus lives in Paris').relations;
  assert.equal(lives.predicate, 'live-in');
});

test('relations: X likes/hates Y, negation flips polarity', () => {
  const [like] = at('Marcus likes pizza').relations;
  assert.deepEqual([like.subject, like.predicate, like.object,
    like.negated], ['Marcus', 'like', 'pizza', false]);
  const [hate] = at("Sarah doesn't hate the movie").relations;
  assert.deepEqual([hate.predicate, hate.object, hate.negated,
    hate.polarity], ['hate', 'movie', true, 'negative']);
});

test('relations: X gave Y to Z and X gave Z Y', () => {
  const [a] = at('Marcus gave the book to Sarah').relations;
  assert.deepEqual([a.subject, a.predicate, a.object, a.recipient],
    ['Marcus', 'give', 'book', 'Sarah']);
  const [b] = at('Marcus gave her the book', ['Sarah is here']).relations;
  assert.deepEqual([b.object, b.recipient], ['book', 'Sarah']);
});

test('relations: questions and dummy subjects are not relations', () => {
  assert.deepEqual(at('what is the capital of france').relations, []);
  assert.deepEqual(at("it's raining").relations, []);
});

test('relations: extractRelations standalone, no history', () => {
  const [r] = extractRelations('Marcus likes pizza');
  assert.equal(r.object, 'pizza');
});

// --- Coreference ----------------------------------------------------

test('coreference: he/she/it/they by gender, number, and type', () => {
  const history = ['Marcus met Sarah', 'the boys bought a red car'];
  const r = resolveReferences('he told her they love it', history);
  const byPronoun = Object.fromEntries(
    r.references.map((ref) => [ref.pronoun, ref.antecedent]));
  assert.equal(byPronoun.he, 'Marcus');
  assert.equal(byPronoun.her, 'Sarah');
  assert.equal(byPronoun.they, 'boys');
  assert.equal(byPronoun.it, 'red car');
  assert.deepEqual(r.unresolved, []);
});

test('coreference: he never resolves to a known woman', () => {
  const r = resolveReferences('he left', ['Sarah met Marcus']);
  assert.equal(r.references[0].antecedent, 'Marcus');
  const r2 = resolveReferences('she left', ['Marcus met Sarah']);
  assert.equal(r2.references[0].antecedent, 'Sarah');
});

test('tricky: "he gave it to her yesterday" resolves all three', () => {
  const r = at('he gave it to her yesterday',
    ['Marcus bought a book for Sarah']);
  assert.equal(r.resolvedText,
    'Marcus gave the book to Sarah yesterday');
  const [relation] = r.relations;
  assert.deepEqual([relation.subject, relation.predicate,
    relation.object, relation.recipient],
    ['Marcus', 'give', 'book', 'Sarah']);
  assert.equal(r.temporal.expressions[0].offsetDays, -1);
});

test('tricky: pronoun chain across three turns stays on antecedents', () => {
  const history = [
    'Marcus bought a red car',
    'he loves it',
    'it is fast and he drives it daily'
  ];
  const r = resolveReferences('he still drives it', history);
  assert.equal(r.resolvedText, 'Marcus still drives the red car');
  assert.deepEqual(r.unresolved, []);
});

test('coreference: unknown-gender people still split he/her', () => {
  const r = resolveReferences('he gave it to her',
    ['Alex met Jordan and bought a book']);
  const [he, , her] = r.references;
  assert.notEqual(he.antecedent, her.antecedent);
  assert.ok(['Alex', 'Jordan'].includes(he.antecedent));
  assert.ok(['Alex', 'Jordan'].includes(her.antecedent));
});

test('coreference: gender is learned from pronoun use in history', () => {
  // Alex was "he" in history, so a later "she" is Jordan.
  const r = resolveReferences('she left',
    ['Alex said he was tired', 'Jordan arrived']);
  assert.equal(r.references[0].antecedent, 'Jordan');
});

test('coreference: that / one point at the salient thing', () => {
  const history = ['Marcus bought a red car', 'Sarah bought a blue bike'];
  assert.equal(resolveReferences('i like that', history)
    .references[0].antecedent, 'blue bike');
  assert.equal(resolveReferences('i want that one', history)
    .resolvedText, 'i want the blue bike');
  assert.equal(resolveReferences('i want the red one',
    ['Marcus bought a red car']).resolvedText, 'i want the red car');
});

test('coreference: dummy it and complementizer that are not references', () => {
  const r = resolveReferences(
    "it's raining and i think that he is late, is it worth it?",
    ['Marcus bought a car']);
  assert.deepEqual(r.references.map((ref) => ref.pronoun),
    ['he', 'it']);
  assert.equal(r.references[0].antecedent, 'Marcus');
  assert.equal(r.references[1].antecedent, 'car');
});

test('coreference: possessives her/its resolve and rewrite', () => {
  assert.equal(resolveReferences('her book is here', ['Sarah left'])
    .resolvedText, "Sarah's book is here");
  assert.equal(resolveReferences('its color is red',
    ['Marcus bought a car']).resolvedText, "The car's color is red");
});

test('coreference: same-turn antecedent and speaker history', () => {
  const r = resolveReferences('Marcus bought a car and he loves it');
  assert.deepEqual(r.references.map((ref) => ref.antecedent),
    ['Marcus', 'car']);
  const s = resolveReferences('he said hi',
    [{ speaker: 'Marcus', text: 'i bought a car' }]);
  assert.equal(s.references[0].antecedent, 'Marcus');
});

test('coreference: no antecedent stays unresolved, never guessed', () => {
  const r = resolveReferences('he gave it to her');
  assert.deepEqual(r.references, []);
  assert.deepEqual(r.unresolved, ['he', 'it', 'her']);
  assert.equal(r.resolvedText, 'he gave it to her');
});

// --- Negation & scope -----------------------------------------------

test('negation: don\'t scopes over the verb phrase', () => {
  const n = analyzeNegation("i don't like pizza");
  assert.equal(n.negated, true);
  assert.equal(n.polarity, 'negative');
  assert.deepEqual(n.negatedVerbs, ['like']);
  assert.equal(n.markers[0].scope.text, "don't like pizza");
});

test('tricky: "i don\'t not like it" is a double negation, positive', () => {
  const r = at("i don't not like it", ['Marcus bought a red car']);
  assert.equal(r.negation.doubleNegation, true);
  assert.equal(r.negation.negated, false);
  assert.equal(r.negation.polarity, 'positive');
  const [relation] = r.relations;
  assert.equal(relation.predicate, 'like');
  assert.equal(relation.object, 'red car');
  assert.equal(relation.negated, false);
  assert.equal(relation.doubleNegation, true);
});

test('negation: never, no longer (formerly), is not happy', () => {
  const never = analyzeNegation('he never calls');
  assert.equal(never.negated, true);
  assert.deepEqual(never.negatedVerbs, ['call']);
  const longer = analyzeNegation('she no longer likes him');
  assert.equal(longer.negated, true);
  assert.equal(longer.formerly, true);
  assert.deepEqual(longer.negatedVerbs, ['like']);
  const happy = analyzeNegation('he is not happy');
  assert.equal(happy.negated, true);
  assert.deepEqual(happy.negatedVerbs, ['be']);
});

test('negation: two clauses are not a double negation', () => {
  const n = analyzeNegation("i don't like it, and he doesn't either");
  assert.equal(n.count, 2);
  assert.equal(n.doubleNegation, false);
  assert.equal(n.negated, true);
  assert.equal(n.clauses.length, 2);
});

test('negation: negative concord counts once, not only is exempt', () => {
  const concord = analyzeNegation("ain't nobody got time");
  assert.equal(concord.negativeConcord, true);
  assert.equal(concord.negated, true);
  assert.equal(concord.doubleNegation, false);
  assert.equal(analyzeNegation('not only smart but kind').count, 0);
});

// --- Quantifiers ----------------------------------------------------

test('quantifiers: all/some/none/most/few/every with scope and kind', () => {
  const cases = [
    ['all of them came', 'universal', 'of them', 1],
    ['some people came', 'existential', 'people', null],
    ['none of them came', 'none', 'of them', 0],
    ['most people agree', 'majority', 'people', 0.75],
    ['few of them stayed', 'minority', 'of them', 0.1],
    ['every day counts', 'universal', 'day', 1],
    ['a few people stayed', 'minority', 'people', 0.15],
    ['no cars left', 'none', 'cars', 0]
  ];
  for (const [text, kind, scope, proportion] of cases) {
    const [q] = analyzeQuantifiers(text);
    assert.equal(q.kind, kind, text);
    assert.equal(q.scope, scope, text);
    assert.equal(q.proportion, proportion, text);
  }
});

test('tricky: "not all of them" is partial, never none', () => {
  const r = at('not all of them like it', ['the boys saw the movie']);
  const [q] = r.quantifiers;
  assert.equal(q.kind, 'not-all');
  assert.equal(q.negated, true);
  assert.match(q.effective, /some-not/);
  assert.equal(r.negation.quantifierNegation, true);
  assert.equal(r.negation.negated, false);
  assert.equal(r.negation.polarity, 'partial');
  const [relation] = r.relations;
  assert.deepEqual([relation.subject, relation.predicate,
    relation.object, relation.polarity, relation.quantifier],
    ['boys', 'like', 'movie', 'partial', 'not all']);
  assert.equal(r.resolvedText,
    'not all of the boys like the movie');
});

test('quantifiers: not any is none; all + don\'t is ambiguous scope', () => {
  assert.equal(analyzeQuantifiers('not any of them came')[0].kind,
    'none');
  const [q] = analyzeQuantifiers("all of them don't like it");
  assert.equal(q.kind, 'universal');
  assert.equal(q.ambiguousScope, true);
});

// --- Temporal -------------------------------------------------------

test('temporal: yesterday/tomorrow/next week offsets and dates', () => {
  const cases = [
    ['see you yesterday', -1, '2026-12-28'],
    ['see you tomorrow', 1, '2026-12-30'],
    ['see you today', 0, '2026-12-29'],
    ['see you next week', 7, '2027-01-05'],
    ['see you last week', -7, '2026-12-22']
  ];
  for (const [text, offsetDays, resolvedDate] of cases) {
    const [e] = analyzeTemporal(text, { now: NOW }).expressions;
    assert.equal(e.offsetDays, offsetDays, text);
    assert.equal(e.resolvedDate, resolvedDate, text);
  }
});

test('temporal: in 3 days, 3 days ago, 2 hours ago, in a week', () => {
  const [in3] = analyzeTemporal('in 3 days', { now: NOW }).expressions;
  assert.deepEqual([in3.offsetDays, in3.direction, in3.resolvedDate],
    [3, 'future', '2027-01-01']);
  const [ago3] = analyzeTemporal('3 days ago', { now: NOW }).expressions;
  assert.deepEqual([ago3.offsetDays, ago3.direction], [-3, 'past']);
  const [ago2h] = analyzeTemporal('2 hours ago', { now: NOW }).expressions;
  assert.deepEqual([ago2h.offsetDays, ago2h.offsetHours], [null, -2]);
  const [inWeek] = analyzeTemporal('in a week', { now: NOW }).expressions;
  assert.equal(inWeek.offsetDays, 7);
});

test('temporal: last friday / next friday from a Tuesday', () => {
  const [last] = analyzeTemporal('last friday', { now: NOW }).expressions;
  assert.deepEqual([last.offsetDays, last.resolvedDate, last.weekday],
    [-4, '2026-12-25', 'friday']);
  const [next] = analyzeTemporal('next friday', { now: NOW }).expressions;
  assert.deepEqual([next.offsetDays, next.resolvedDate],
    [3, '2027-01-01']);
  // Same weekday: last/next jump a full week, this is today.
  const friday = Date.UTC(2027, 0, 1, 12);
  assert.equal(analyzeTemporal('last friday', { now: friday })
    .expressions[0].offsetDays, -7);
  assert.equal(analyzeTemporal('next friday', { now: friday })
    .expressions[0].offsetDays, 7);
  assert.equal(analyzeTemporal('this friday', { now: friday })
    .expressions[0].offsetDays, 0);
});

test('temporal: before/after ordering both directions, first/then', () => {
  const [before] = analyzeTemporal('dinner before the movie').ordering;
  assert.deepEqual([before.relation, before.earlier, before.later],
    ['before', 'dinner', 'the movie']);
  const [after] = analyzeTemporal('dinner after the movie').ordering;
  assert.deepEqual([after.relation, after.earlier, after.later],
    ['after', 'the movie', 'dinner']);
  const seq = analyzeTemporal('first we eat, then we leave').ordering;
  assert.ok(seq.some((o) => o.earlier === 'we eat'
    && o.later === 'we leave'));
  const [clause] = analyzeTemporal(
    'last friday he left before she arrived', { now: NOW }).ordering;
  assert.deepEqual([clause.earlier, clause.later],
    ['he left', 'she arrived']);
});

test('temporal: tense from verbs and expressions', () => {
  assert.equal(analyzeTemporal('he left yesterday',
    { now: NOW }).tense, 'past');
  assert.equal(analyzeTemporal('he will leave tomorrow',
    { now: NOW }).tense, 'future');
  assert.equal(analyzeTemporal('he is here', { now: NOW }).tense,
    'present');
});

// --- Whole-object shape ---------------------------------------------

test('shape: complete, JSON-safe, history not mutated', () => {
  const history = [{ speaker: 'Marcus', text: 'i bought a car' },
    'he loves it'];
  const snapshot = JSON.stringify(history);
  const r = at('he drives it tomorrow', history);
  for (const key of ['text', 'normalized', 'tokens', 'entities',
    'people', 'properNouns', 'numbers', 'dates', 'times', 'money',
    'urls', 'relations', 'references', 'resolvedText', 'unresolved',
    'negation', 'quantifiers', 'temporal']) {
    assert.ok(key in r, key);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  assert.equal(JSON.stringify(history), snapshot);
  assert.equal(r.resolvedText, 'Marcus drives the car tomorrow');
});

test('empty and junk input never throw', () => {
  for (const t of ['', '   ', null, undefined, '???', '...']) {
    const r = analyzeUnderstanding(t, null, { now: NOW });
    assert.deepEqual(r.entities, []);
    assert.deepEqual(r.relations, []);
    assert.equal(r.negation.polarity, 'neutral');
  }
  assert.deepEqual(extractEntities(''), []);
});
