// A sincere "are you a bot / a real person?" must never get a dodge.
// Teasing questions ("who is this guy") may keep the persona voice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectIntent } from '../src/intent.js';
import { replyLine, HONEST_IDENTITY } from '../src/lines.js';

const bot = { id: 'a', label: 'jarvis' };
const seeded = (seed) => {
  let s = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) || 1;
  return () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
};
const DODGES = /right here|the one ur talking|me\. |its me|im \w+,? obviously|cash\. obviously|keep up/;

test('sincere bot/human questions are flagged sincere', () => {
  for (const q of ['are you a bot', 'are you a real person', 'r u ai be honest', 'are u real']) {
    assert.equal(detectIntent(q).sincere, true, q);
  }
});

test('teasing identity questions are not flagged sincere', () => {
  assert.notEqual(detectIntent('who is this guy').sincere, true);
});

test('sincere questions get an honest answer, never a dodge', () => {
  for (const q of ['are you a bot', 'are you a real person', 'r u ai be honest']) {
    for (let i = 0; i < 40; i++) {
      const reply = replyLine(bot, q, { rng: seeded(q + i) });
      assert.ok(HONEST_IDENTITY.some((h) => reply.toLowerCase().includes(h.toLowerCase().split(',')[0].split('.')[0].slice(0, 8)))
        || /bot|software|not human|not a person/.test(reply.toLowerCase()), `${q} -> ${reply}`);
      assert.doesNotMatch(reply, DODGES, `${q} -> ${reply}`);
    }
  }
});
