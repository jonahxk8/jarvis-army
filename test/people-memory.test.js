// Remember-people: profiles, likes/dislikes/bits, sentiment toward
// the bot, relationships, greetings/callbacks, privacy, bounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PEOPLE_PROFILE_LIMITS, callbackFor, ensurePeopleProfiles,
  forgetPerson, getProfile, greetingFor, profileSnippet,
  recordInteraction, relationshipFor, summaryForDashboard
} from '../src/people-memory.js';

const T0 = Date.UTC(2026, 10, 1, 12);
const DAY = 86_400_000;
const rec = (state, text, extra = {}) => recordInteraction(state, {
  userId: 'u1', name: 'sam', text, botLabel: 'cash', now: T0, ...extra
});

test('profile shape: created on first interaction, updated after', () => {
  const state = {};
  const first = rec(state, 'yo cash');
  assert.equal(first.isNew, true);
  assert.equal(first.returning, false);
  const profile = state.peopleProfiles.u1;
  assert.deepEqual(Object.keys(profile).sort(), [
    'bits', 'callbacks', 'dislikes', 'firstSeen', 'interactions',
    'lastSeen', 'likes', 'name', 'nickname', 'relationship',
    'sentiment', 'toneNotes'
  ]);
  assert.equal(profile.name, 'sam');
  assert.equal(profile.firstSeen, T0);
  assert.equal(profile.interactions, 1);
  assert.equal(profile.relationship, 'neutral');

  const later = rec(state, 'yo again', { now: T0 + 6 * 60 * 60_000 });
  assert.equal(later.isNew, false);
  assert.equal(later.returning, true);
  assert.equal(later.gapMs, 6 * 60 * 60_000);
  assert.equal(profile.interactions, 2);
  assert.equal(profile.firstSeen, T0);
  assert.equal(getProfile(state, 'u1').interactions, 2);
  assert.equal(getProfile(state, 'nobody'), null);
  assert.equal(recordInteraction(state, { text: 'hi' }).profile, null);
});

test('likes, dislikes and bits are learned; changed minds move', () => {
  const state = {};
  assert.deepEqual(rec(state, 'i love ranked').learned.likes, ['ranked']);
  assert.deepEqual(rec(state, 'i hate homework').learned.dislikes, ['homework']);
  assert.deepEqual(rec(state, 'not the ranked arc again lol').learned.bits,
    ['not the ranked arc']);
  const profile = getProfile(state, 'u1');
  assert.deepEqual(profile.likes, ['ranked']);
  assert.deepEqual(profile.dislikes, ['homework']);
  assert.deepEqual(profile.bits, ['not the ranked arc']);
  assert.ok(profile.callbacks.some((c) => c.kind === 'bit'));
  // Repeating bumps refs instead of duplicating.
  rec(state, 'i love ranked');
  assert.deepEqual(getProfile(state, 'u1').likes, ['ranked']);
  assert.equal(getProfile(state, 'u1').callbacks
    .find((c) => c.topic === 'ranked').refs, 2);
  // Changed mind: ranked moves to dislikes.
  rec(state, 'i hate ranked now');
  assert.ok(!getProfile(state, 'u1').likes.includes('ranked'));
  assert.ok(getProfile(state, 'u1').dislikes.includes('ranked'));
  // Quoted bit needs laughs/reactions behind it.
  const s2 = {};
  assert.deepEqual(rec(s2, '"lobby incident"').learned.bits, []);
  assert.deepEqual(rec(s2, '"lobby incident" lol').learned.bits, ['lobby incident']);
});

test('nickname: explicit param and "call me"', () => {
  const state = {};
  assert.equal(rec(state, 'call me sammy').learned.nickname, 'sammy');
  assert.equal(getProfile(state, 'u1').nickname, 'sammy');
  rec(state, 'yo', { nickname: 'samuel' });
  assert.equal(getProfile(state, 'u1').nickname, 'samuel');
});

test('sentiment is toward the bot, not toward topics', () => {
  const state = {};
  // Topic hate is a dislike, never hater energy.
  assert.equal(rec(state, 'i hate ranked').learned.sentiment, 0);
  assert.equal(getProfile(state, 'u1').relationship, 'neutral');
  // Loving the bot by name is sentiment, not a like called "cash".
  const love = rec(state, 'i love cash');
  assert.ok(love.learned.sentiment > 0);
  assert.ok(!getProfile(state, 'u1').likes.includes('cash'));
  assert.equal(getProfile(state, 'u1').relationship, 'fan');
  // Dismissals/insults count against, abbreviations included.
  const s2 = {};
  assert.ok(rec(s2, 'dttm cash').learned.sentiment < 0);
  assert.ok(rec(s2, 'shut up ur trash').learned.sentiment < 0);
  assert.ok(rec(s2, 'kys cash').learned.sentiment < 0);
  assert.equal(getProfile(s2, 'u1').relationship, 'hater');
  // Nothing hostile is ever stored as a like/bit/callback.
  const stored = JSON.stringify(getProfile(s2, 'u1'));
  assert.ok(!/\bkys\b|dttm/.test(stored));
});

test('relationships: fan, favorite, hater, neutral', () => {
  const state = {};
  for (let i = 0; i < 16; i++) {
    rec(state, 'ur actually funny cash', { now: T0 + i * 1000 });
  }
  assert.equal(getProfile(state, 'u1').relationship, 'favorite');
  assert.equal(relationshipFor(getProfile(state, 'u1')), 'favorite');

  const hater = {};
  for (let i = 0; i < 3; i++) rec(hater, 'shut up cash', { now: T0 + i });
  assert.equal(relationshipFor(getProfile(hater, 'u1')), 'hater');

  assert.equal(relationshipFor(null), 'neutral');
  assert.equal(relationshipFor({ interactions: 2 }), 'neutral');
  assert.equal(relationshipFor({
    interactions: 30, sentiment: { score: 8, positive: 6, negative: 0 }
  }), 'favorite');
});

test('greetingFor: regular by name with memory, null for strangers', () => {
  assert.equal(greetingFor(null, { now: T0 }), null);
  const state = {};
  rec(state, 'i love ranked');
  assert.equal(greetingFor(getProfile(state, 'u1'), { now: T0 + DAY }), null);
  for (let i = 0; i < 10; i++) rec(state, 'yo cash', { now: T0 + i * 1000 });
  const hello = greetingFor(getProfile(state, 'u1'), { now: T0 + 8 * DAY });
  assert.match(hello, /sam/);
  assert.ok(hello.length <= 60);

  const hater = {};
  for (let i = 0; i < 5; i++) rec(hater, 'shut up cash', { now: T0 + i });
  const dry = greetingFor(getProfile(hater, 'u1'), {
    now: T0 + DAY, gapMs: DAY, returning: true, rng: () => 0
  });
  assert.match(dry, /sam/);
});

test('callbackFor: topic match, strongest fallback, no match', () => {
  const state = {};
  rec(state, 'i love ranked');
  rec(state, 'i hate homework');
  rec(state, 'not the ranked arc again lol');
  const profile = getProfile(state, 'u1');
  const ranked = callbackFor(profile, 'ranked');
  assert.match(ranked.line, /ranked/);
  assert.ok(['bit', 'like'].includes(ranked.kind));
  assert.match(callbackFor(profile, 'homework').line, /homework/);
  assert.ok(callbackFor(profile).line.length > 0);
  assert.equal(callbackFor(profile, 'chess'), null);
  assert.equal(callbackFor(null, 'ranked'), null);
});

test('sensitive and support turns learn nothing', () => {
  const state = {};
  const r = rec(state, 'my password is hunter2, i love ranked');
  assert.deepEqual(r.learned.likes, []);
  assert.deepEqual(getProfile(state, 'u1').likes, []);
  assert.ok(!JSON.stringify(state).includes('hunter2'));
  rec(state, 'i live in fresno and i love ranked');
  assert.deepEqual(getProfile(state, 'u1').likes, []);
  rec(state, 'email me at a@b.com, i love ranked');
  assert.deepEqual(getProfile(state, 'u1').likes, []);
  const support = rec(state, 'i love ranked', { supportOnly: true });
  assert.deepEqual(support.learned.likes, []);
  // The visit still counts.
  assert.equal(getProfile(state, 'u1').interactions, 4);
});

test('forgetPerson wipes the profile, every key shape', () => {
  const state = {};
  rec(state, 'i love ranked');
  state.peopleProfiles['g1:u1'] = { ...getProfile(state, 'u1') };
  rec(state, 'yo', { userId: 'u2', name: 'rex' });
  assert.equal(forgetPerson(state, 'u1'), 2);
  assert.equal(getProfile(state, 'u1'), null);
  assert.ok(getProfile(state, 'u2'));
  assert.equal(forgetPerson(state, 'u1'), 0);
  assert.equal(forgetPerson(state, null), 0);
});

test('bounds: lists capped, profiles evicted LRU, corrupt repaired', () => {
  const state = {};
  for (let i = 0; i < 20; i++) {
    rec(state, `i love topic${i}`, { now: T0 + i });
  }
  const profile = getProfile(state, 'u1');
  assert.ok(profile.likes.length <= PEOPLE_PROFILE_LIMITS.likes);
  assert.ok(profile.callbacks.length <= PEOPLE_PROFILE_LIMITS.callbacks);

  const many = {};
  for (let i = 0; i < PEOPLE_PROFILE_LIMITS.profiles + 5; i++) {
    recordInteraction(many, {
      userId: `user${i}`, name: `n${i}`, text: 'yo', now: T0 + i
    });
  }
  assert.equal(Object.keys(many.peopleProfiles).length,
    PEOPLE_PROFILE_LIMITS.profiles);
  assert.equal(getProfile(many, 'user0'), null);
  assert.ok(getProfile(many, `user${PEOPLE_PROFILE_LIMITS.profiles + 4}`));

  const corrupt = {
    peopleProfiles: {
      u1: {
        name: 'sam', likes: [{ value: 'ranked', count: 3 }, 'ranked', 42],
        bits: 'nope', relationship: 'bogus', interactions: '7',
        sentiment: { score: 'x' }
      },
      bad: 'not-an-object'
    }
  };
  const profiles = ensurePeopleProfiles(corrupt);
  assert.deepEqual(profiles.u1.likes, ['ranked']);
  assert.deepEqual(profiles.u1.bits, []);
  assert.equal(profiles.u1.interactions, 7);
  assert.equal(profiles.bad, undefined);
});

test('summaryForDashboard and profileSnippet are plain and bounded', () => {
  const state = {};
  rec(state, 'i love ranked');
  rec(state, 'ur actually funny cash');
  const summary = summaryForDashboard(getProfile(state, 'u1'),
    { userId: 'u1', now: T0 + DAY });
  assert.equal(summary.userId, 'u1');
  assert.equal(summary.displayName, 'sam');
  assert.equal(summary.relationship, 'fan');
  assert.deepEqual(summary.likes, ['ranked']);
  assert.equal(summary.lastSeenAgoMs, DAY);
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary);
  assert.equal(summaryForDashboard(null), null);
  assert.match(profileSnippet(getProfile(state, 'u1')), /ranked/);
  assert.equal(profileSnippet(null), null);
});
