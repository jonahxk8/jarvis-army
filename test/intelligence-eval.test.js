// v3.5 conversational evaluation suite: 20 categories, golden
// multi-turn, metrics with thresholds, ultimate tests.
// Deterministic: seeded rng, local engine only (AI off).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-eval-'));
process.env.MOTHER_TOKEN = process.env.MOTHER_TOKEN || 'test-mother';
process.env.OWNER_ID = process.env.OWNER_ID || '123456789012345678';
process.env.AI_MODE = 'off';
process.env.TOKENS_KEY = process.env.TOKENS_KEY || 'test-tokens-key';
process.env.DATA_DIR = dataDir;

const { processTurn, evaluateCandidate } =
  await import('../src/intelligence.js');
const brain = await import('../src/brain.js');
const { identityDistance, identityFor } =
  await import('../src/personality.js');

const rec = { id: 'bot-cash', label: 'cash' };
const turn = (text, ctx = {}) =>
  processTurn({ rec, text, directed: true, rng: () => 0.5, ...ctx });

// 20 categories: [text, expectedIntent|array, ctx]
const CASES = [
  ['yo whats good', ['greeting', 'continue']],
  ['what do you think about ranked', ['question']],
  ['should i buy the 5080 or wait', ['advice']],
  ['great, another monday, just what i needed', ['sarcasm']],
  ['ur actually funny ngl', ['compliment', 'tease']],
  ['ur trash at this game', ['insult', 'tease']],
  ['nah ur wrong, ranked is free', ['argument']],
  ['honestly today has been awful', ['venting']],
  ['i cant do this anymore i need help', ['distress', 'venting']],
  ['so yesterday i was at the store and then this guy just ran out', ['story']],
  ['i just hit diamond lets go', ['brag']],
  ['nice try buddy', ['tease', 'sarcasm']],
  ['whats the capital of japan', ['factual', 'question']],
  ['what if we just ran it back all night', ['hypothetical']],
  ['who even asked', ['rhetorical', 'tease', 'question']],
  ['anyway, what about drake', ['topic-change', 'question', 'continue']],
  ['yeah and then what', ['continue', 'question']],
  ['knock knock', ['joke']],
  ['ur cute ngl', ['flirt', 'compliment']],
  ['gn guys', ['farewell', 'greeting']]
];

test('eval: intent accuracy across 20 categories', () => {
  let hits = 0;
  const misses = [];
  for (const [text, expected] of CASES) {
    const got = turn(text).intent.intent;
    if (expected.includes(got)) hits++;
    else misses.push(`${text} -> ${got} (want ${expected.join('/')})`);
  }
  const accuracy = hits / CASES.length;
  assert.ok(accuracy >= 0.8,
    `intent accuracy ${accuracy.toFixed(2)}; misses: ${misses.join('; ')}`);
});

test('eval: PC/GPU reference resolution multi-turn', () => {
  const recent = [
    'sam: i might finally buy a new pc',
    'cash: what are you looking at',
    'sam: probably something with a 5080'
  ];
  const t = turn('you think its worth it?', { recentLines: recent });
  assert.equal(t.intent.intent, 'advice');
  const refs = JSON.stringify(t.references ?? {});
  assert.match(refs.toLowerCase(), /5080|pc|gpu/,
    `reference should resolve to pc/5080: ${refs.slice(0, 300)}`);
});

test('eval: length by situation, two words or paragraph', () => {
  assert.equal(turn('yo').length.mode, 'short');
  const serious = turn(
    'honestly i have been struggling a lot lately and i dont know '
    + 'how to talk to my parents about dropping the class, what '
    + 'would you do if you were me');
  assert.ok(['normal', 'paragraph'].includes(serious.length.mode),
    `serious length ${serious.length.mode}`);
  assert.ok(serious.length.maxWords > turn('yo').length.maxWords);
});

test('eval: silence when nothing to say (ultimate test)', () => {
  const t = processTurn({
    rec, text: 'lol', directed: false, humanFlowPerMin: 16,
    humansTalking: 5, rng: () => 0.99
  });
  assert.equal(t.speak, false);
});

test('eval: recognizable without username (ultimate test)', () => {
  const bots = Array.from({ length: 12 }, (_, i) => ({
    id: `bot-${i}`, label: `bot${i}`
  }));
  const identities = bots.map((b) => identityFor(b));
  let pairs = 0; let distant = 0;
  for (let i = 0; i < identities.length; i++) {
    for (let j = i + 1; j < identities.length; j++) {
      pairs++;
      if (identityDistance(identities[i], identities[j]) > 0.15) distant++;
    }
  }
  assert.ok(distant / pairs >= 0.7,
    `differentiation ${distant}/${pairs} pairs distant`);
});

test('eval: golden multi-turn conversation stays coherent', () => {
  const state = {};
  const script = [
    'cash yo',
    'what do you think about ranked',
    'nah ur wrong ranked is free',
    'prove it then',
    'anyway drake or kendrick',
    'gn'
  ];
  const replies = [];
  for (const text of script) {
    const { text: out, meta } = brain.localThinkWithMeta(rec, {
      text, speaker: 'sam', userId: 'u1', guildId: 'g1',
      channelId: 'c1', state, rng: () => 0.42
    });
    assert.ok(out && out.trim(), `empty reply to ${text}`);
    assert.ok(!out.includes('|||'), 'delimiter leaked');
    replies.push(out);
    void meta;
  }
  const unique = new Set(replies.map((r) => r.toLowerCase()));
  assert.ok(unique.size >= 4,
    `repetition: ${replies.join(' | ')}`);
});

test('eval: quality gate catches generic AI + support roast', () => {
  assert.equal(evaluateCandidate('great question, certainly!', {}).ok,
    false);
  const t = turn('honestly today has been awful');
  assert.equal(evaluateCandidate('lol skill issue', t).ok, false);
  assert.equal(evaluateCandidate('damn, what happened', t).ok, true);
});

test('eval: episodic memory callback after weeks (ultimate test)', async () => {
  const { recordMemoryLong, dueEpisodicCallbacks } =
    await import('../src/memory-long.js');
  const state = {};
  const t0 = Date.now() - 21 * 86_400_000;
  recordMemoryLong(state, {
    guildId: 'g1', userId: 'u9', name: 'sam',
    text: 'i have a robotics competition next week', at: t0
  });
  const due = dueEpisodicCallbacks(state, {
    now: t0 + 10 * 86_400_000, userId: 'u9', guildId: 'g1',
    returning: true
  });
  assert.ok(due.length >= 1, 'episodic callback should be due');
  assert.match(due[0].line, /competition/);
});
