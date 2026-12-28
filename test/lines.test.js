// Local slang brain + intent helpers. Pure modules, no env needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  banterExchange, classifyMessage, createVoice, extractTopic,
  generateLines, lineBankStats, profileFor, replyLine, seededRng
} from '../src/lines.js';
import {
  FULL_INTENTS, LIMITED_INTENTS, intentsFor, isDisallowedIntentsError
} from '../src/intents.js';

const jarvis = { id: 'b1', label: 'jarvis' };
const friday = { id: 'b2', label: 'friday' };

test('each bot can say 1000+ unique lines', () => {
  for (const bot of [jarvis, friday, { id: 'b3', label: 'edith' }]) {
    const lines = generateLines(bot, 1000);
    assert.equal(lines.length, 1000);
    assert.equal(new Set(lines).size, 1000, `${bot.label} lines are unique`);
    for (const line of lines) {
      assert.ok(line.length >= 2 && line.length <= 120, line);
    }
  }
  const stats = lineBankStats();
  assert.ok(stats.combinations > 100_000, `bank space ${stats.combinations}`);
  assert.ok(stats.categories >= 25);
});

test('different bots sound different (seeded divergence)', () => {
  const a = generateLines(jarvis, 100);
  const b = generateLines(friday, 100);
  const overlap = a.filter((line) => b.includes(line)).length;
  assert.ok(overlap < 25, `first-100 overlap ${overlap} should be small`);
  // Same bot, same seed: stable voice across restarts.
  assert.deepEqual(generateLines(jarvis, 20), generateLines(jarvis, 20));
  assert.notEqual(profileFor(jarvis).seed, profileFor(friday).seed);
});

test('a voice never repeats inside its recent window', () => {
  const voice = createVoice(jarvis);
  const said = [];
  for (let i = 0; i < 150; i++) said.push(voice.line());
  for (let i = 0; i < said.length; i++) {
    const window = said.slice(Math.max(0, i - 100), i);
    assert.ok(!window.includes(said[i]), `repeat within 100 at ${i}: ${said[i]}`);
  }
  const replies = [];
  for (let i = 0; i < 60; i++) replies.push(voice.reply('yo what do you think'));
  assert.equal(new Set(replies).size, replies.length);
});

test('classifyMessage reads the room', () => {
  const cases = [
    ['yo jarvis', 'greeting'],
    ['hey', 'greeting'],
    ['how are you', 'howAreYou'],
    ['bye jarvis', 'signoff'],
    ['thanks bro', 'thanksReply'],
    ['you are so funny', 'complimentReply'],
    ['shut up stupid bot', 'insultReply'],
    ['lol that was funny', 'reactLaugh'],
    ['im sad today', 'reactSad'],
    ['im so mad rn', 'reactAngry'],
    ['wait what no way', 'reactShock'],
    ['im so bored', 'bored'],
    ['im hungry, pizza sounds elite', 'food'],
    ['queue ranked with me', 'gaming'],
    ['i just got paid', 'money'],
    ['school is killing me', 'schoolWork'],
    ['cant sleep, its 3am', 'lateNight'],
    ['idk man', 'idk'],
    ['what do you think about pineapple pizza', 'opinion'],
    ['should i text her back', 'opinion'],
    ['why is it like this', 'why'],
    ['how do i get better', 'how'],
    ['is that true?', 'yesNo'],
    ['what is the plan?', 'question'],
    ['the weather is nice today', 'statement']
  ];
  for (const [text, expected] of cases) {
    assert.equal(classifyMessage(text), expected, text);
  }
});

test('extractTopic finds the subject', () => {
  assert.equal(extractTopic('what do you think about pineapple pizza'), 'pineapple pizza');
  assert.equal(extractTopic('thoughts on ranked'), 'ranked');
  assert.equal(extractTopic('yo'), null);
});

test('replies are contextual slang, not non-sequiturs', () => {
  const rng = seededRng('reply-test');
  const greeting = replyLine(jarvis, 'yo', { rng });
  assert.ok(greeting.length > 1);
  const yesNo = replyLine(jarvis, 'is that true?', { rng: seededRng(7) });
  assert.match(yesNo, /yeah|yep|yes|nah|nope|absolutely|bet/i);
  // Topic shows up in topic replies at least sometimes.
  let sawTopic = false;
  for (let i = 0; i < 30 && !sawTopic; i++) {
    const line = replyLine(jarvis, 'what do you think about pineapple pizza',
      { rng: seededRng(i) });
    if (line.includes('pineapple pizza')) sawTopic = true;
  }
  assert.ok(sawTopic, 'topic referenced in replies');
  // No butler act.
  for (let i = 0; i < 50; i++) {
    assert.doesNotMatch(replyLine(jarvis, 'yo whats up', { rng: seededRng(i + 100) }),
      /at your service|very good, sir/i);
  }
});

test('banter exchange alternates, names names, never repeats', () => {
  const exchange = banterExchange([jarvis, friday], {
    turns: 6, topic: 'ranked', rng: seededRng('banter')
  });
  assert.equal(exchange.length, 6);
  for (let i = 1; i < exchange.length; i++) {
    assert.notEqual(exchange[i].label, exchange[i - 1].label, 'speakers alternate');
  }
  assert.equal(new Set(exchange.map((e) => e.text)).size, 6, 'no repeated lines');
  assert.ok(exchange.some((e) => /jarvis|friday/.test(e.text)),
    'bots address each other by name sometimes');
  assert.ok(exchange.every((e) => e.topic === 'ranked'));

  const trio = banterExchange([jarvis, friday, { id: 'b3', label: 'edith' }],
    { turns: 5, rng: seededRng('trio') });
  assert.equal(trio.length, 5);
  assert.deepEqual(banterExchange([jarvis], { turns: 4 }), []);
});

test('intent fallback helpers', () => {
  assert.ok(FULL_INTENTS.includes('MessageContent'));
  assert.ok(!LIMITED_INTENTS.includes('MessageContent'));
  assert.ok(LIMITED_INTENTS.includes('DirectMessages'));
  assert.deepEqual(intentsFor({ limited: true }), [...LIMITED_INTENTS]);
  assert.deepEqual(intentsFor(), [...FULL_INTENTS]);
  assert.equal(isDisallowedIntentsError({ code: 4014, message: 'x' }), true);
  assert.equal(isDisallowedIntentsError(new Error('Used disallowed intents')), true);
  assert.equal(isDisallowedIntentsError(new Error('invalid token')), false);
  assert.equal(isDisallowedIntentsError(null), false);
});
