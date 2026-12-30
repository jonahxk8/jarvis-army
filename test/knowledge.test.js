// Knowledge base: entities, fact QA, math word problems, logic,
// code questions, language detection + phrase translation.
// Unknown must be an honest null — never a fabricated answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerKnowledge, detectLanguage, KNOWLEDGE_ENTITIES, KNOWLEDGE_STATS
} from '../src/knowledge.js';

const ans = (q) => answerKnowledge(q)?.answer ?? null;
const kind = (q) => answerKnowledge(q)?.kind ?? null;

test('coverage: 200+ entities across all nine categories', () => {
  assert.ok(KNOWLEDGE_STATS.entities >= 200, KNOWLEDGE_STATS.entities);
  assert.equal(KNOWLEDGE_STATS.entities, KNOWLEDGE_ENTITIES.length);
  for (const cat of ['artist', 'game', 'anime', 'sports', 'brand',
    'tech', 'science', 'history', 'geography']) {
    assert.ok(KNOWLEDGE_STATS.byCategory[cat] >= 20,
      `${cat}: ${KNOWLEDGE_STATS.byCategory[cat]}`);
  }
  // No duplicate entity names.
  const names = KNOWLEDGE_ENTITIES.map((e) => e.name.toLowerCase());
  assert.equal(new Set(names).size, names.length);
  assert.ok(KNOWLEDGE_STATS.factPatterns >= 50);
  assert.ok(KNOWLEDGE_STATS.codeConcepts >= 30);
  assert.ok(KNOWLEDGE_STATS.phrases >= 20);
  assert.equal(KNOWLEDGE_STATS.languages, 13);
});

test('entity QA: who / where / when / who-made / tell-me-about', () => {
  assert.match(ans('who is drake'), /Canadian rapper/);
  assert.match(ans('who is the weeknd'), /Abel Tesfaye/);
  assert.match(ans('what is jjk'), /Jujutsu Kaisen/);
  assert.match(ans('where is messi from'), /Rosario, Argentina/);
  assert.match(ans('where is mount fuji'), /Japan/);
  assert.match(ans('when was minecraft released'), /2011/);
  assert.match(ans('what year was the iphone released'), /2007/);
  assert.match(ans('when was einstein born'), /1879/);
  assert.match(ans('who created naruto'), /Masashi Kishimoto/);
  assert.match(ans('who founded nike'), /Phil Knight/);
  assert.match(ans('who wrote death note'), /Tsugumi Ohba/);
  assert.match(ans('who developed valorant'), /Riot Games/);
  assert.match(ans('tell me about the sahara'), /largest hot desert/);
  assert.match(ans('what is photosynthesis'), /sunlight/);
  assert.match(ans('how old is taylor swift'), /born in 1989/);
  assert.equal(kind('who is drake'), 'entity');
  const r = answerKnowledge('who is drake');
  assert.ok(r.confidence > 0 && r.confidence <= 1);
});

test('fact QA patterns beyond discourse.js', () => {
  assert.match(ans('how many players on a soccer team'), /11/);
  assert.match(ans('how many squares on a chessboard'), /64/);
  assert.match(ans('how many states are in the united states'), /50/);
  assert.match(ans('who was the first person in space'), /Yuri Gagarin/);
  assert.match(ans('who wrote 1984'), /George Orwell/);
  assert.match(ans('who painted the starry night'), /van Gogh/);
  assert.match(ans('when did world war 2 start'), /1939/);
  assert.match(ans('where is the great barrier reef'), /Australia/);
  assert.match(ans('how many days in june'), /30/);
  assert.match(ans('how many days in february'), /28/);
  assert.equal(kind('how many players on a soccer team'), 'fact');
});

test('math: percentages, discount+tax/tip, interest', () => {
  assert.match(ans('what is 20% of 150'), /= 30/);
  assert.match(ans('what percent of 200 is 50'), /25%/);
  assert.match(ans('50 is what percent of 200'), /25%/);
  assert.match(ans('increase 80 by 25%'), /= 100/);
  assert.match(ans('decrease 80 by 25%'), /= 60/);
  assert.match(ans('from 50 to 75 what is the percent increase'), /50% increase/);
  assert.match(
    ans('a jacket costs 80 dollars, 25% off, then 8% tax, how much do i pay'),
    /\$64\.80/);
  assert.match(
    ans('bill is 60 dollars with a 20% tip split among 4 people'),
    /\$18\.00 each/);
  assert.match(ans('invest 1000 at 5% interest for 2 years'), /\$100\.00 interest/);
  assert.match(ans('invest 1000 at 10% compound interest for 2 years'), /\$1210\.00/);
  assert.equal(kind('what is 20% of 150'), 'math');
});

test('math: ages (multi-step)', () => {
  assert.match(ans('sara is 3 times as old as ben. ben is 7. how old is sara'), /21/);
  assert.match(ans('tom is 5 years older than mia. mia is 12. how old is tom'), /17/);
  assert.match(
    ans('the sum of their ages is 30 and one is 4 years older than the other'),
    /Older: .*17.*Younger: 13/);
  assert.match(
    ans('a father is 4 times as old as his son and the sum of their ages is 50'),
    /Younger: .*10.*Older: 40/);
  assert.match(ans('if ben is 7, how old will he be in 5 years'), /12/);
});

test('math: rates, trains meeting, catching up, work together', () => {
  assert.match(
    ans('two trains are 300 miles apart moving toward each other at 60 mph and 40 mph, when do they meet'),
    /3 hours/);
  assert.match(
    ans('two cars start 100 miles apart, one at 70 mph behind the other at 50 mph in the same direction, when does it catch up'),
    /5 hours/);
  assert.match(
    ans('they drive in opposite directions at 60 mph and 40 mph, how far apart after 2 hours'),
    /200 apart/);
  assert.match(ans('a car travels 180 miles in 3 hours, what is its speed'), /60 mph/);
  assert.match(ans('how far do you travel at 50 mph for 2 hours'), /= 100/);
  assert.match(ans('how long to travel 200 miles at 50 mph'), /4 hours/);
  assert.match(
    ans('alice can paint a house in 6 hours and bob can paint it in 3 hours, how long together'),
    /Together: 2 hours/);
});

test('math: averages and fractions', () => {
  assert.match(ans('average of 4, 8, 15, 16'), /10\.75/);
  assert.match(ans('what is the average of 10, 20 and 30'), /= 20/);
  assert.match(
    ans('i scored 80, 90 and 70 on tests. what score do i need on the next test to average 85'),
    /must be 100/);
  assert.match(ans('what is 3/4 of 20'), /= 15/);
  assert.match(ans('what is 1/2 + 1/3'), /5\/6/);
  assert.match(ans('simplify 12/18'), /2\/3/);
  assert.match(ans('she had 3/4 of a pizza and ate 1/4, how much is left'), /1\/2 left/);
  assert.match(ans('he spends 1/3 of 90 dollars, how much is left'), /leaving 60/);
  assert.match(ans('half of 50'), /25/);
});

test('math: shopping, geometry, sequences, word numbers', () => {
  assert.match(
    ans('buys 3 shirts at 10 dollars each and 2 hats at 5 dollars each, how much total'),
    /\$40\.00/);
  assert.match(ans('what is the perimeter of a rectangle with length 5 and width 3'), /= 16/);
  assert.match(ans('area of a rectangle 5 by 3'), /= 15/);
  assert.match(ans('three consecutive numbers sum is 30'), /9, 10 and 11/);
  assert.match(ans('what is twenty percent of fifty'), /= 10/);
  assert.match(ans('what is 2 + 3 * 4'), /= 14/);
});

test('logic: syllogisms (valid and invalid)', () => {
  assert.match(
    ans('all cats are mammals. all mammals are animals. are all cats animals'),
    /^Yes/);
  assert.match(
    ans('some birds are penguins. all penguins are flightless. are some birds flightless'),
    /^Yes/);
  assert.match(
    ans('no reptiles are mammals. all snakes are reptiles. are any snakes mammals'),
    /^No/);
  assert.match(
    ans('all dogs are mammals. all cats are mammals. are all dogs cats'),
    /Not necessarily/);
  assert.equal(kind('all cats are mammals. all mammals are animals. are all cats animals'),
    'logic');
});

test('logic: ordering puzzles, determinate and not', () => {
  assert.match(
    ans('Alice is taller than Bob. Bob is taller than Carol. Who is tallest?'),
    /Alice is the tallest/);
  assert.match(
    ans('Dan is older than Eve. Eve is older than Fay. Who is youngest?'),
    /Fay is the youngest/);
  assert.match(
    ans('order from tallest to shortest: Alice is taller than Bob. Bob is taller than Carol.'),
    /Alice > Bob > Carol/);
  assert.match(
    ans('Alice is taller than Bob. Carol is taller than Dan. Who is tallest?'),
    /Can't tell/);
});

test('logic: true/false and if-then', () => {
  assert.match(ans('true or false: spiders have six legs'), /^False/);
  assert.match(ans('true or false: 7 is prime'), /^True/);
  assert.match(ans('true or false: 8 is prime'), /^False/);
  assert.match(ans('true or false: 2 + 2 = 5'), /^False/);
  assert.match(ans('true or false: drake is an artist'), /^True/);
  assert.match(ans('true or false: minecraft is an anime'), /^False/);
  assert.match(
    ans('if it rains then the ground is wet. it rains. is the ground wet'),
    /^Yes/);
  // Unknown proposition: honest null, not a coin flip.
  assert.equal(ans('true or false: zorblax is purple'), null);
});

test('code: concept explanations and differences', () => {
  assert.match(ans('what is a loop in coding'), /repeats/);
  assert.match(ans('what is a function'), /reusable/);
  assert.match(ans('what is a variable'), /named container/);
  assert.match(ans('what is an api'), /Application Programming Interface/);
  assert.match(ans('explain recursion'), /calls itself/);
  assert.match(ans('what does json stand for'), /JavaScript Object Notation/);
  assert.match(ans('difference between let and const'), /reassign/);
  assert.match(ans('== vs ==='), /strictly/);
  assert.match(ans('what is a bug in coding'), /flaw in code/);
  assert.equal(kind('what is an api'), 'code');
  // Ambiguous everyday sense without a coding cue stays unknown.
  assert.equal(ans('what is a bug'), null);
});

test('code: JS snippet output prediction (safe interpreter)', () => {
  assert.match(ans('what does this print: console.log(2 + 3 * 4)'), /14/);
  assert.match(ans('what does this print: let x = 5; x += 2; console.log(x * 3)'), /21/);
  assert.match(ans('what does this print: console.log("a" + "b")'), /\nab/);
  assert.match(ans('what does this print: for (let i = 0; i < 3; i++) console.log(i)'),
    /0\n1\n2/);
  assert.match(
    ans('what does this print: let s = 0; for (let i = 1; i <= 4; i++) s += i; console.log(s)'),
    /10/);
  assert.match(
    ans('what does this print: function add(a, b) { return a + b; } console.log(add(2, 3))'),
    /5/);
  assert.match(ans('what does this print: console.log([1, 2, 3].length)'), /3/);
  assert.match(ans('what does this print: let a = [1, 2, 3]; console.log(a.map(x => x * 2))'),
    /\[ 2, 4, 6 \]/);
  assert.match(ans('what does this print: console.log(typeof 5)'), /number/);
  assert.match(ans('console.log(2 + 3 * 4)'), /14/);
  assert.match(ans('what does this print: console.log(x)'), /ReferenceError/);
  // Outside the supported subset: honest null, never a guessed output.
  assert.equal(ans('what does this print: console.log(fetch("https://example.com"))'), null);
});

test('language detection: script languages', () => {
  assert.equal(detectLanguage('こんにちは').code, 'ja');
  assert.equal(detectLanguage('ありがとうございます').code, 'ja');
  assert.equal(detectLanguage('안녕하세요').code, 'ko');
  assert.equal(detectLanguage('你好谢谢').code, 'zh');
  assert.equal(detectLanguage('مرحبا شكرا').code, 'ar');
  assert.equal(detectLanguage('привет спасибо').code, 'ru');
  assert.equal(detectLanguage('नमस्ते धन्यवाद').code, 'hi');
  // Kana + kanji is still Japanese, not Chinese.
  assert.equal(detectLanguage('今日はいい天気です').code, 'ja');
});

test('language detection: Latin-script stopwords', () => {
  assert.equal(detectLanguage('hello how are you today').code, 'en');
  assert.equal(detectLanguage('the quick brown fox and the dog').code, 'en');
  assert.equal(detectLanguage('hola amigo gracias por todo').code, 'es');
  assert.equal(detectLanguage('bonjour merci beaucoup').code, 'fr');
  assert.equal(detectLanguage('guten morgen danke').code, 'de');
  assert.equal(detectLanguage('obrigado bom dia amigo').code, 'pt');
  assert.equal(detectLanguage('grazie ciao amico').code, 'it');
  assert.equal(detectLanguage('bedankt goedemorgen').code, 'nl');
  const r = detectLanguage('hola amigo gracias por todo');
  assert.equal(r.language, 'Spanish');
  assert.ok(r.confidence > 0 && r.confidence <= 1);
  // No signal: honest null.
  assert.equal(detectLanguage('asdf qwer zxcv'), null);
  assert.equal(detectLanguage('12345 !!!'), null);
  assert.equal(detectLanguage(''), null);
  assert.equal(detectLanguage(null), null);
});

test('translation dictionary phrases, both directions', () => {
  assert.match(ans('how do you say thank you in japanese'), /ありがとう/);
  assert.match(ans('translate hello to french'), /bonjour/);
  assert.match(ans('say please in arabic'), /من فضلك/);
  assert.match(ans('what is goodbye in german'), /auf Wiedersehen/);
  assert.match(ans('how do you say good morning in korean'), /좋은 아침/);
  assert.match(ans('how do you say happy birthday in spanish'), /feliz cumpleaños/);
  assert.match(ans('what does gracias mean'), /Spanish for "thank you"/);
  assert.match(ans('what does bonjour mean'), /French for "hello"/);
  assert.match(ans('what does arigato mean'), /Japanese for "thank you"/);
  assert.match(ans('what language is this: hola gracias amigo'), /Spanish/);
  assert.equal(kind('translate hello to french'), 'translation');
});

test('honest null: unknown, opinion, personal, volatile', () => {
  for (const q of [
    'who is zorblax the destroyer',
    'what is the capital of atlantis',
    'how do you say quantum entanglement in spanish',
    'what does flibberty mean',
    'what do you think about drake',
    'who is better drake or kendrick',
    'my brother is 5 years older than me how old is he',
    'who is the president right now',
    'what will bitcoin price be tomorrow',
    'what is the meaning of life',
    'drake is washed',
    'when was zorblax born',
    'who created the zorblax',
    '',
    'hello there friend',
  ]) {
    assert.equal(answerKnowledge(q), null, q);
  }
  assert.equal(answerKnowledge(null), null);
  assert.equal(answerKnowledge(undefined), null);
  assert.equal(answerKnowledge(42), null);
});
