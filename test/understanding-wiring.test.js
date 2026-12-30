// Understanding wiring — semantic / understanding / knowledge /
// comprehension modules integrated into the local brain
// (human-engine bridge + brain final pass + AI prompt summary).
// Examples are deliberately varied, not copies of the
// comprehension-eval corpus.
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.AI_MODE = 'off';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR ??= fs.mkdtempSync(
  path.join(os.tmpdir(), 'jarvis-uwiring-'));
const brain = await import('../src/brain.js');
const bridge = await import('../src/understanding-bridge.js');

const zo = { id: 'zo', label: 'zo' };
let seq = 0;
function think(text, opts = {}) {
  seq += 1;
  return brain.localThinkWithMeta(zo, {
    text, state: { systems: {} }, directed: true,
    rng: () => 0.42, recentLines: [],
    channelId: `uw-${seq}`, userId: `uw-${seq}`,
    speakerName: 'sam', now: 1_700_000_000_000, ...opts
  });
}
const withHistory = (setup, probe) => think(probe, {
  recentLines: [`sam: ${setup}`, 'zo: ok']
});

test('knowledge answers are clean single parts (fact/math/code/translation)', () => {
  const cases = [
    ['what money do they use in germany', /euro/i],
    ['silver is represented by which chemical symbol', /\bAg\b/],
    ['a pentagon has how many sides in total', /\b5\b/],
    ['add 31 and 14 together for me', /\b45\b/],
    ['what is 20 percent of 150', /\b30\b/],
    ['how do you say house in german', /haus/i],
    ['what does merci mean in english', /thank/i],
    ['what is a variable in javascript', /variable/i]
  ];
  for (const [text, expect] of cases) {
    const r = think(text);
    assert.match(r.text, expect, `${text} -> ${r.text}`);
    assert.equal(r.meta.parts.length, 1, text);
    assert.equal(r.meta.cleanAnswer, true, text);
  }
});

test('thread reasoning: transfers, containment, comparatives, kinship', () => {
  assert.match(
    withHistory('alex handed the notebook to priya', 'who has it now').text,
    /priya/i);
  assert.match(
    withHistory('the keys are in the coat and the coat is in the hall',
      'which room are the keys in').text,
    /hall/i);
  assert.match(
    withHistory('kim is faster than jo and jo is faster than lee',
      'who is the slowest').text,
    /lee/i);
  assert.match(
    withHistory('rosa is emmas mother and emma is liams mother',
      'what is rosa to liam').text,
    /grandmother/i);
  assert.match(
    withHistory('ben has 9 stickers and amy has twice as many as ben',
      'how many stickers does amy have').text,
    /\b18\b/);
});

test('negation and temporal questions about the thread', () => {
  assert.match(
    withHistory('i do not hate broccoli at all',
      'so do i like broccoli or not').text,
    /^yeah/i);
  assert.match(
    withHistory('the shop is not closed yet', 'is the shop still open').text,
    /^yeah/i);
  assert.match(
    withHistory('no one missed the bus', 'did anyone miss the bus').text,
    /^no/i);
  assert.match(think('if today is thursday, what day is tomorrow').text,
    /friday/i);
  assert.match(
    withHistory('the class starts at 4 and lasts 3 hours',
      'what time does it end').text,
    /\b7\b/);
  assert.match(
    withHistory('nina arrived after omar but before tess',
      'who arrived second').text,
    /nina/i);
});

test('math word problems compute, not deflect', () => {
  assert.match(
    think('i have 11 oranges and give away 4, how many do i have left').text,
    /\b7\b/);
  assert.match(
    think('a van goes 50 mph for 3 hours, how many miles does it travel').text,
    /\b150\b/);
  assert.match(
    think('36 cookies shared equally between 6 friends, how many does each friend get').text,
    /\b6\b/);
});

test('instruction constraints parse and apply to the final answer', () => {
  assert.equal(
    think('answer in exactly one word: what color is grass').text
      .split(/\s+/).length,
    1);
  assert.match(
    think('reply with only yes or no: is ice cold').text,
    /^(yes|no)$/i);
  const five = think('use exactly five words to describe summer').text;
  assert.equal(five.split(/\s+/).length, 5, five);
  assert.match(five, /summer|hot|bright/i);
  const started = think(
    'start your reply with the word mango, then tell me a fact about dogs').text;
  assert.match(started, /^mango\b/i);
  assert.match(started, /dog/i);
  const listed = think('list three colors but do not include blue').text;
  assert.doesNotMatch(listed, /\bblue\b/i);
  assert.ok(listed.split(',').length >= 3, listed);
  assert.match(
    think('answer with a number only: how many legs does a spider have').text,
    /^\d+$/);
  const lower = think(
    'reply in all lowercase: what is the capital of spain').text;
  assert.equal(lower, lower.toLowerCase());
  assert.match(lower, /madrid/);
  assert.match(
    think('repeat this exactly: silver river lantern').text,
    /^silver river lantern$/i);
  // Final-answer pass is also exported for AI replies.
  assert.equal(
    bridge.applyInstructionConstraints(
      'the capital of spain is madrid',
      'answer in exactly one word: what is the capital of spain'),
    'madrid');
  // A score is not a list instruction.
  assert.equal(bridge.hasInstructions('i scored 9 points today'), false);
});

test('clarification for unknown concepts and missing referents', () => {
  assert.match(think('my flarnbox is broken again').text, /\?/);
  assert.doesNotMatch(think('my flarnbox is broken again').text,
    /flarnbox is a|fix it by/i);
  assert.match(think('send it to her please').text, /\?/);
  assert.match(
    withHistory('yo', 'jules told marco he won the race').text,
    /who/i);
});

test('honest uncertainty instead of fabrication', () => {
  for (const text of [
    'what is the capital of eldorado',
    'who is the president of the moon',
    'what is my wifi password',
    'exactly how many grains of sand are on this beach'
  ]) {
    const r = think(text);
    assert.match(r.text,
      /idk|dont know|no idea|not sure|drawing a blank|outside what i know/i,
      `${text} -> ${r.text}`);
  }
});

test('semantic fallback catches paraphrased social moves', () => {
  assert.match(think('hey whats good').text,
    /yo|hey|hi|sup|whats good|whats up|u good/i);
  assert.match(think('aight im heading out').text,
    /later|bye|night|peace|see u|catch u/i);
  const r = think('what is the capital of france');
  assert.equal(r.meta.semantic.intent, 'factual');
  assert.ok(r.meta.understanding);
});

test('ambient turns are not hijacked by the bridge', () => {
  const r = think('what is the capital of france', { directed: false });
  assert.equal(r.meta.silence, true);
  assert.equal(r.text, '');
});

test('debate follow-ups still belong to the composer', () => {
  const r = withHistory('what do u think about drake', 'why tho');
  assert.doesNotMatch(r.text, /idk|dont know|no idea/i);
});

test('AI system prompt carries the understanding summary', () => {
  const prompt = brain.buildSystemPrompt(zo, {
    text: 'answer in exactly one word: who has it now',
    speaker: 'sam', directed: true,
    recentLines: ['sam: maya gave leo her bike yesterday']
  });
  assert.match(prompt, /Understanding read on their last message:/);
  assert.match(prompt, /references resolved: "it" = bike/);
  assert.match(prompt, /format constraints to obey exactly: exactly one word/);
  const neg = brain.buildSystemPrompt(zo, {
    text: 'i do not not like it', speaker: 'sam', directed: true
  });
  assert.match(neg, /double negative/i);
});
