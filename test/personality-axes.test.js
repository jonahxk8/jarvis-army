import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  personalityFor, personalitySpace, setPersonalityTrait, DIALECT_IDS
} from '../src/personality.js';
import { generateReply } from '../src/engine.js';

test('personality space >= 10000, sampled bots distinct', () => {
  assert.ok(personalitySpace() >= 10000, String(personalitySpace()));
  assert.ok(DIALECT_IDS.length >= 12);
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const p = personalityFor({ id: `b${i}`, label: `bot${i}` });
    seen.add([p.archetype, p.humor, p.typing, p.dialect,
      p.debateStyle, p.greetingStyle, p.vocabQuirk, p.warmth,
      p.chaos].join('|'));
  }
  assert.equal(seen.size, 200);
});

test('dialect assignable and changes greeting output', () => {
  const bot = { id: 'x1', label: 'cash' };
  const set = setPersonalityTrait(bot, 'dialect', 'nyc');
  assert.equal(set.ok, true);
  assert.equal(personalityFor({ ...bot, personality: set.personality }).dialect, 'nyc');
  const replies = new Set();
  for (const dialect of ['nyc', 'jamaica', 'london', 'detroit']) {
    for (let seed = 0; seed < 8; seed++) {
      const r = generateReply({
        bot: { id: 'x1', label: 'cash', personality: { dialect } },
        text: 'yo cash', names: ['cash'],
        rng: () => (seed * 0.137) % 1
      });
      replies.add(`${dialect}:${r.text}`);
    }
  }
  assert.ok(replies.size >= 4, [...replies].join(' | '));
});
