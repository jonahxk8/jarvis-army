import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContextPackage, pickBestCandidate, rankReplyCandidates,
  renderContextPackage
} from '../src/context-package.js';

const pkg = () => buildContextPackage({
  rec: { label: 'cash' },
  profile: { archetype: 'ovo', dialect: 'toronto', humor: 'dry' },
  trait: 'quietly competitive',
  opinions: [{ topic: 'ranked', label: 'unpaid employment' }],
  mood: 'locked in',
  familiarity: { level: 'regular', absentDays: 4 },
  topic: 'ranked',
  others: ['zo'],
  vibe: 'normal',
  memories: ['sam said ranked was free last week'],
  intent: 'argument',
  length: { mode: 'normal', maxWords: 25 }
});

test('context package is structured and renders deterministically', () => {
  const p = pkg();
  assert.equal(p.identity.label, 'cash');
  assert.equal(p.relationship.familiarity, 'regular');
  assert.equal(p.length.mode, 'normal');
  const rendered = renderContextPackage(p);
  assert.match(rendered, /\[context package\]/);
  assert.match(rendered, /ranked = unpaid employment/);
  assert.match(rendered, /retrieved memories/);
  assert.equal(rendered, renderContextPackage(pkg()));
});

test('no memories retrieved means model is told not to claim any', () => {
  const p = buildContextPackage({ rec: { label: 'zo' } });
  assert.match(renderContextPackage(p), /do not claim to remember/);
});

test('candidate ranking penalises hallucinated memory and repeats', () => {
  const p = pkg();
  const ranked = rankReplyCandidates([
    'last time u said ranked was free, now its employment?',
    'remember when you told me about your boat',
    'ranked is unpaid employment and u know it',
    'great question, ranked is interesting'
  ], p, {
    input: 'ranked is actually good now',
    recentBotLines: ['ranked is unpaid employment and u know it']
  });
  assert.equal(ranked[0].text,
    'last time u said ranked was free, now its employment?');
  const hallucinated = ranked.find((r) => r.text.includes('boat'));
  assert.ok(hallucinated.reasons.includes('hallucinated-memory'));
  const repeat = ranked.find((r) => r.reasons.includes('repeat'));
  assert.ok(repeat);
  assert.equal(pickBestCandidate([], p), null);
});
