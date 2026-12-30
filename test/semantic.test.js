import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTENTS, INTENT_EXAMPLES, classifySemantic, corpusStats,
  explainSemantic, normalizeText, semanticFeatures, stemWord,
  tokenizeSemantic,
} from '../src/semantic.js';

// Held-out paraphrases: written separately from the corpus in
// src/semantic.js, two per intent, and asserted below to share no
// verbatim (normalised) string with any corpus example. Accuracy on
// this set is the honest paraphrase number; corpus self-accuracy would
// be meaningless.
const HELD_OUT = [
  ['greeting', 'well hello there strangers'],
  ['greeting', 'hey all glad to see everyone'],
  ['farewell', 'time for me to head off catch everyone tomorrow'],
  ['farewell', 'night all im logging off now'],
  ['smalltalk', 'how has your week been treating you'],
  ['smalltalk', 'what have you folks been getting up to'],
  ['vent', 'im at my limit with this job honestly i could scream'],
  ['vent', 'everything keeps piling up and im sick of it'],
  ['advice', 'im torn between two offers which path makes sense'],
  ['advice', 'any guidance on handling a coworker who takes credit'],
  ['opinion', 'where do you stand on uniforms in schools'],
  ['opinion', 'your view on tattoos at work'],
  ['factual', 'which country is home to the kangaroo'],
  ['factual', 'in what year did humans first walk on the moon'],
  ['explanation', 'how come the ocean has tides'],
  ['explanation', 'walk me through why metal feels colder than wood'],
  ['math', 'work out thirty six divided by four'],
  ['math', 'a jacket is sixty dollars with half off what do i pay'],
  ['joke', 'drop a corny pun on me'],
  ['joke', 'got a one liner that will crack me up'],
  ['insult', 'you absolute clown stop talking'],
  ['insult', 'your brain is clearly not working moron'],
  ['compliment', 'that was sharp thinking nice work'],
  ['compliment', 'you nailed that answer legend'],
  ['debate', 'take the opposing side on banning homework'],
  ['debate', 'lets spar over whether money can buy happiness'],
  ['story', 'spin a yarn about a sailor and a storm'],
  ['story', 'invent a fairy tale with a brave mouse'],
  ['hypothetical', 'if you woke up with wings what is your first move'],
  ['hypothetical', 'picture a world where nobody needed sleep'],
  ['instruction', 'talk me through changing a bicycle tyre'],
  ['instruction', 'what are the steps for making a paper crane'],
  ['clarification', 'lost me there run that by me again'],
  ['clarification', 'which part did you mean exactly'],
  ['translation', 'render good night in italian for me'],
  ['translation', 'how would a french speaker say see you soon'],
  ['code', 'my loop keeps running forever whats wrong with this script'],
  ['code', 'show me a function in javascript that adds two numbers'],
  ['weather', 'should i bring a coat for the chill outside'],
  ['weather', 'any rain expected over the weekend'],
  ['religion', 'what do muslims do during ramadan'],
  ['religion', 'explain the christian idea of forgiveness'],
  ['appearance', 'does this jacket go with these shoes'],
  ['appearance', 'honest rating of my new profile pic'],
  ['identity', 'are you actually a person behind a screen'],
  ['identity', 'what should i call you and who built you'],
  ['role-request', 'be a pirate captain for the next few messages'],
  ['role-request', 'talk to me as though you are a medieval bard'],
  ['thanks', 'really grateful you sorted that out'],
  ['thanks', 'cheers for the help much appreciated'],
  ['apology', 'i owe you an apology for snapping earlier'],
  ['apology', 'forgive the late reply that was on me'],
  ['agreement', 'could not have put it better myself'],
  ['agreement', 'yup that matches my view entirely'],
  ['disagreement', 'cant get behind that claim at all'],
  ['disagreement', 'that does not add up i think youre off'],
  ['comfort', 'just tell me ill get through this rough patch'],
  ['comfort', 'need some kind words to steady me tonight'],
  ['recommendation', 'pick a film for a cozy night in'],
  ['recommendation', 'what headphones would you point me towards'],
  ['comparison', 'tea versus coffee which comes out on top'],
  ['comparison', 'how do electric bikes stack up against regular ones'],
  ['prediction', 'call it who takes the trophy on sunday'],
  ['prediction', 'do you see our side winning the series'],
  ['memory-recall', 'can you remind me what i mentioned about my cat'],
  ['memory-recall', 'what was the name i gave you last chat'],
  ['bot-action', 'hop into voice and queue a track'],
  ['bot-action', 'clear the spam messages from this channel'],
  ['access-invite', 'how can our community get these bots added'],
  ['access-invite', 'share the link so i can put jarvis in my guild'],
  ['gaming', 'queue up with me for competitive tonight'],
  ['gaming', 'that final boss keeps wiping our squad'],
  ['music', 'that hook has been looping in my head all morning'],
  ['music', 'whose vocals are on that new single'],
  ['news', 'catch me up on todays major headlines'],
  ['news', 'anything big happening in the world this morning'],
  ['time-date', 'how many days are left before the month ends'],
  ['time-date', 'is today a weekday or the weekend'],
  ['relationship', 'the girl i like has not replied in days'],
  ['relationship', 'me and my partner had a huge row last night'],
  ['boredom', 'nothing going on and im restless entertain me'],
  ['boredom', 'stuck with zero plans and bored stiff'],
  ['personal-share', 'just signed the lease on my first apartment'],
  ['personal-share', 'my little brother graduated today proud moment'],
];

test('corpus is large: 600+ examples across ~40 intents', () => {
  const stats = corpusStats();
  assert.ok(stats.examples >= 600, `examples=${stats.examples}`);
  assert.ok(stats.intents >= 40, `intents=${stats.intents}`);
  assert.equal(stats.intents, INTENTS.length);
  for (const intent of INTENTS) {
    assert.ok(INTENT_EXAMPLES[intent].length >= 12,
      `${intent} has only ${INTENT_EXAMPLES[intent].length} examples`);
  }
  assert.ok(stats.vocabulary > 5000, `vocabulary=${stats.vocabulary}`);
});

test('held-out phrases are not verbatim corpus examples', () => {
  const corpus = new Set();
  for (const examples of Object.values(INTENT_EXAMPLES)) {
    for (const example of examples) corpus.add(normalizeText(example));
  }
  assert.equal(HELD_OUT.length, INTENTS.length * 2);
  for (const [intent, phrase] of HELD_OUT) {
    assert.ok(INTENTS.includes(intent), `unknown held-out intent ${intent}`);
    assert.ok(!corpus.has(normalizeText(phrase)),
      `held-out phrase is verbatim in corpus: ${phrase}`);
  }
});

test('held-out paraphrase accuracy', () => {
  const misses = [];
  let top3 = 0;
  for (const [expected, phrase] of HELD_OUT) {
    const result = classifySemantic(phrase);
    if (result.intent === expected) continue;
    if (result.top.slice(0, 3).some((entry) => entry.intent === expected)) {
      top3 += 1;
    }
    misses.push(`"${phrase}" expected ${expected}, got ${result.intent} `
      + `(conf=${result.confidence}, top=${result.top
        .map((e) => `${e.intent}:${e.score}`).join(' ')})`);
  }
  const correct = HELD_OUT.length - misses.length;
  const accuracy = correct / HELD_OUT.length;
  const top3Accuracy = (correct + top3) / HELD_OUT.length;
  console.log(`semantic held-out: ${correct}/${HELD_OUT.length} `
    + `= ${(accuracy * 100).toFixed(1)}% top-1, `
    + `${(top3Accuracy * 100).toFixed(1)}% top-3`);
  for (const miss of misses) console.log(`  miss: ${miss}`);
  assert.ok(accuracy >= 0.8,
    `held-out accuracy ${(accuracy * 100).toFixed(1)}% < 80%\n`
    + misses.join('\n'));
  assert.ok(top3Accuracy >= 0.9,
    `held-out top-3 ${(top3Accuracy * 100).toFixed(1)}% < 90%`);
});

test('result shape, ordering, margin and k', () => {
  const result = classifySemantic('what is 47 plus 38');
  assert.equal(result.intent, 'math');
  assert.equal(result.top.length, 5);
  assert.equal(result.top[0].intent, result.intent);
  for (let i = 1; i < result.top.length; i += 1) {
    assert.ok(result.top[i - 1].score >= result.top[i].score,
      'top must be sorted by score descending');
  }
  assert.ok(Math.abs(result.margin
    - (result.top[0].score - result.top[1].score)) < 1e-5);
  assert.ok(result.confidence > 0 && result.confidence <= 1);
  assert.equal(classifySemantic('hello there', { k: 1 }).top.length, 1);
  assert.equal(classifySemantic('hello there', { k: 999 }).top.length,
    INTENTS.length);
  assert.equal(classifySemantic('hello there', { k: 0 }).top.length, 5);
});

test('empty and gibberish input is unknown with low confidence', () => {
  for (const text of ['', '   ', null, undefined, '!!!', 'zxqv blorp fnord']) {
    const result = classifySemantic(text);
    assert.equal(result.intent, 'unknown', JSON.stringify(text));
    assert.ok(result.confidence < 0.35,
      `${JSON.stringify(text)} confidence=${result.confidence}`);
  }
  assert.deepEqual(classifySemantic('').top, []);
});

test('confidence is calibrated: clear >> contested >> gibberish', () => {
  const clear = classifySemantic('translate hello to spanish');
  const gibberish = classifySemantic('zxqv blorp fnord');
  assert.equal(clear.intent, 'translation');
  assert.ok(clear.confidence > 0.7, `clear=${clear.confidence}`);
  assert.ok(clear.confidence > gibberish.confidence + 0.4);
  assert.ok(clear.margin > 0);
});

test('slang and contraction expansion', () => {
  assert.equal(normalizeText('hru'), 'how are you');
  assert.equal(normalizeText("don't u know"), 'do not you know');
  assert.equal(normalizeText('gtg ttyl'), 'got to go talk to you later');
  assert.deepEqual(tokenizeSemantic('wyd rn'),
    ['what', 'are', 'you', 'doing', 'right', 'now']);
  assert.equal(classifySemantic('hru').intent, 'smalltalk');
  assert.equal(classifySemantic('thx bro').intent, 'thanks');
  assert.equal(classifySemantic('gtg bye').intent, 'farewell');
  assert.equal(classifySemantic('wdym').intent, 'clarification');
  assert.equal(classifySemantic('stfu clown').intent, 'insult');
});

test('elongations and typos still classify via char n-grams', () => {
  assert.equal(classifySemantic('heyyy everyone').intent, 'greeting');
  assert.equal(classifySemantic('thanksss so much').intent, 'thanks');
  assert.equal(classifySemantic('whats the wether like today').intent,
    'weather');
  assert.equal(classifySemantic('tell me a jokeee').intent, 'joke');
});

test('structural cues: math, code, language names', () => {
  assert.equal(classifySemantic('what is 12 * 9?').intent, 'math');
  assert.equal(classifySemantic('fix this python function please').intent,
    'code');
  assert.equal(classifySemantic('how do you say hello in arabic').intent,
    'translation');
  const features = semanticFeatures('what is 12 * 9?');
  assert.ok(features.has('f:__math_expr'));
  assert.ok(features.has('f:__question'));
  assert.ok(features.has('w:#num'));
});

test('synonym canonicals bridge unseen paraphrase words', () => {
  // "miserable" appears in the corpus; its group-mates must carry the
  // same canonical feature so either wording lands in the same place.
  assert.ok(semanticFeatures('i feel miserable').has('y:_sad'));
  assert.ok(semanticFeatures('i feel depressed').has('y:_sad'));
  assert.ok(semanticFeatures('my bad').has('p:_ph_apology'));
  assert.equal(classifySemantic('i apologize').intent, 'apology');
  assert.equal(classifySemantic('my bad').intent, 'apology');
});

test('stemmer bridges morphological variants', () => {
  assert.equal(stemWord('stories'), 'story');
  assert.equal(stemWord('running'), 'run');
  assert.equal(stemWord('thanks'), 'thanks');
  assert.equal(stemWord('this'), 'this');
  assert.equal(classifySemantic('recommendations for a film please').intent,
    'recommendation');
});

test('deterministic and explainable', () => {
  const a = classifySemantic('who will win the match tonight');
  const b = classifySemantic('who will win the match tonight');
  assert.deepEqual(a, b);
  const explained = explainSemantic('who will win the match tonight');
  assert.equal(explained.intent, a.intent);
  assert.ok(explained.tokens.includes('win'));
  assert.ok(explained.topFeatures.length > 0);
  assert.ok(explained.nearestExamples.length > 0);
  assert.equal(explained.nearestExamples[0].intent, 'prediction');
});

test('classifies fast enough for chat (no per-call corpus rebuild)', () => {
  const start = performance.now();
  for (let i = 0; i < 200; i += 1) {
    classifySemantic(HELD_OUT[i % HELD_OUT.length][1]);
  }
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 2000, `200 classifications took ${elapsed}ms`);
});
