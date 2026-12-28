// Phases 2-3: people memory (privacy-bounded), greetings, forget-me,
// bot moods / opinions / rivalries.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callbackFor, createMoodTracker, extractPreferences, forgetPerson,
  greetDecision, isSensitive, opinionFor, opinionLabel, peopleCount,
  personSnippet, recordPerson, relationship, shiftOpinion, stanceToward
} from '../src/social.js';
import { seededRng } from '../src/lines.js';

test('extractPreferences: likes/dislikes, sensitive refused', () => {
  assert.deepEqual(extractPreferences('i love ranked and wings').likes, ['ranked']);
  assert.ok(extractPreferences('my favorite food is wings').likes.includes('wings'));
  assert.ok(extractPreferences('i hate homework so much').dislikes.includes('homework'));
  assert.equal(isSensitive('my password is hunter2'), true);
  assert.equal(isSensitive('email me at a@b.com'), true);
  assert.deepEqual(extractPreferences('i love my password is x'), { likes: [], dislikes: [] });
});

test('recordPerson: new/returning/first-today, bounded, forget-me', () => {
  const people = {};
  const t0 = new Date('2026-12-28T10:00:00').getTime();
  const first = recordPerson(people, {
    guildId: 'g', userId: 'u1', name: 'sam', text: 'i love ranked', at: t0
  });
  assert.equal(first.isNew, true);
  assert.equal(first.person.likes[0].value, 'ranked');

  const back = recordPerson(people, {
    guildId: 'g', userId: 'u1', name: 'sam', text: 'ranked again lol',
    at: t0 + 6 * 60 * 60_000, reactions: 4
  });
  assert.equal(back.returning, true);
  assert.equal(back.person.messages, 2);
  assert.ok(back.person.jokes.length >= 1);

  // Sensitive text stores nothing but the visit itself.
  recordPerson(people, {
    guildId: 'g', userId: 'u2', name: 'eve',
    text: 'my password is hunter2 and i love secrets', at: t0
  });
  assert.equal(people['g:u2'].likes.length, 0);
  assert.equal(JSON.stringify(people).includes('hunter2'), false);

  assert.equal(peopleCount(people), 2);
  assert.equal(forgetPerson(people, 'g', 'u1'), true);
  assert.equal(forgetPerson(people, 'g', 'u1'), false);
  assert.equal(peopleCount(people), 1);
});

test('personSnippet + callbackFor stay casual', () => {
  const people = {};
  for (let i = 0; i < 4; i++) {
    recordPerson(people, {
      guildId: 'g', userId: 'u', name: 'sam',
      text: 'i love ranked, ranked is life', at: i * 1000
    });
  }
  const person = people['g:u'];
  assert.match(personSnippet(person), /ranked/);
  const cb = callbackFor(person, () => 0);
  assert.ok(['topic', 'like', 'joke'].includes(cb.kind));
  assert.equal(callbackFor(null), null);
});

test('greetDecision: rate-limited, kind-aware', () => {
  const now = Date.now();
  assert.equal(greetDecision({ isNew: true, now, rng: () => 0 }).kind, 'new');
  assert.equal(greetDecision({ returning: true, now, rng: () => 0 }).kind, 'returning');
  assert.equal(greetDecision({ firstToday: true, now, rng: () => 0 }).kind, 'first-today');
  assert.equal(greetDecision({ isNew: true, now, lastGreetAt: now - 1000, rng: () => 0 }).greet, false);
  assert.equal(greetDecision({ now, rng: () => 0 }).greet, false);
});

test('bot moods drift, nudge, snapshot/restore', () => {
  const tracker = createMoodTracker({ rng: seededRng(3) });
  const bot = { id: 'b1', label: 'jarvis' };
  const start = tracker.moodFor(bot);
  assert.ok(start.mood && start.energy >= 0.1);
  const nudged = tracker.nudge(bot, 'hyped');
  assert.ok(nudged.energy >= start.energy - 0.01);
  const snap = tracker.snapshot();
  const restored = createMoodTracker();
  restored.restore(snap);
  assert.equal(restored.moodFor(bot).mood, tracker.moodFor(bot).mood);
  assert.match(tracker.summary([bot, { id: 'b2', label: 'friday' }]), /×/);
});

test('opinions are persistent, consistent, shift slowly', () => {
  const social = {};
  const a = { id: 'a', label: 'jarvis' };
  const b = { id: 'b', label: 'friday' };
  const first = opinionFor(social, a, 'pineapple pizza');
  assert.equal(opinionFor(social, a, 'pineapple pizza'), first); // consistent
  assert.ok(first >= -1 && first <= 1);
  const shifted = shiftOpinion(social, a, 'pineapple pizza', 0.08);
  assert.ok(Math.abs(shifted - first) <= 0.081);
  // Different bots can disagree — that's the fun.
  const scores = ['jarvis', 'friday', 'edith', 'karen', 'jocasta']
    .map((label) => opinionFor(social, { id: label, label }, 'ranked'));
  assert.ok(new Set(scores).size > 1);
  assert.match(opinionLabel(0.9), /elite/);
  assert.match(opinionLabel(-0.9), /cooked/);
  assert.ok(b); // (cast member)
});

test('rivalries/alliances are seeded and stable', () => {
  const rel = relationship({ label: 'jarvis' }, { label: 'friday' });
  assert.equal(relationship({ label: 'friday' }, { label: 'jarvis' }), rel);
  assert.ok(['allies', 'rivals', 'neutral'].includes(rel));
  const stance = stanceToward({ label: 'jarvis' }, { label: 'friday' }, () => 0);
  assert.ok(['agree', 'roast', 'disagree', 'banterReply'].includes(stance));
});
