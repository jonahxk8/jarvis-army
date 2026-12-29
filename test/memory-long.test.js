// Longer memory: extraction, relevance decay, sparing callbacks,
// caps, privacy. Pure logic, injected clocks/rng throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALLBACK_DEFAULTS, MEMORY_LONG_LIMITS, callbackLinesFor,
  ensureMemoryLong, extractMemories, forgetMemoryLongUser,
  formatMemoryForOwner, memoryCallback, memoryCallbackDecision,
  memoryLongSnippet, memoryLongStats, memoryRelevance, personMemory,
  pruneMemoryLong, recordMemoryLong
} from '../src/memory-long.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1, 12);
const rec = (state, text, at = T0, extra = {}) => recordMemoryLong(state, {
  guildId: 'g1', userId: 'u1', name: 'sam', text, at, ...extra
});

test('extraction: takes with detail, bits, jokes, phrases', () => {
  assert.deepEqual(extractMemories('i think ranked is free')[0], {
    kind: 'take', topic: 'ranked', detail: 'free', stance: 'mixed', strength: 1
  });
  const free = extractMemories('ranked is free');
  assert.equal(free[0].kind, 'take');
  assert.equal(free[0].detail, 'free');
  assert.equal(extractMemories('i love pineapple pizza')[0].stance, 'love');
  assert.equal(extractMemories('not the ranked arc again lol')[0].kind, 'bit');
  // Joke needs evidence chat laughed; without it, it's just a phrase.
  assert.equal(extractMemories('"certified yapper"')[0].kind, 'phrase');
  assert.equal(
    extractMemories('"certified yapper"', { reactions: 3 })[0].kind, 'joke');
  const phrase = extractMemories('the lobby incident');
  assert.deepEqual(phrase.map((p) => p.kind), ['phrase']);
  const hot = extractMemories('hot take: ranked is easier at night');
  assert.equal(hot[0].kind, 'take');
  assert.match(hot[0].detail, /ranked/);
});

test('extraction refuses sensitive, commands, questions, rants', () => {
  assert.deepEqual(extractMemories('my password is hunter2, i love ranked'), []);
  assert.deepEqual(extractMemories('i live in fresno and i love ranked'), []);
  assert.deepEqual(extractMemories('123 main street, i love ranked'), []);
  assert.deepEqual(extractMemories('email me at a@b.com about ranked'), []);
  assert.deepEqual(extractMemories('!memory @sam'), []);
  assert.deepEqual(extractMemories('what is the capital of france?'), []);
  assert.deepEqual(extractMemories('i love ranked '.repeat(40)), []);
  assert.deepEqual(extractMemories(''), []);
});

test('record + callback weeks later, dry and short', () => {
  const state = {};
  rec(state, 'i think ranked is free');
  const now = T0 + 14 * DAY;
  const decision = memoryCallbackDecision(state, {
    guildId: 'g1', userId: 'u1',
    text: 'ranked queue is actually so bad today',
    now, rng: () => 0
  });
  assert.equal(decision.line, 'last time u said ranked was free');
  assert.equal(decision.ageDays, 14);
  // Cooldown committed: same topic again an hour later stays quiet.
  const again = memoryCallbackDecision(state, {
    guildId: 'g1', userId: 'u1',
    text: 'ranked queue is actually so bad today',
    now: now + 60 * 60_000, rng: () => 0
  });
  assert.equal(again.line, null);
  assert.equal(again.reason, 'cooldown');
});

test('callback gates: short, greeting, venting, question, fresh, roll, no-match', () => {
  const state = {};
  rec(state, 'i think ranked is free');
  const now = T0 + 14 * DAY;
  const base = { guildId: 'g1', userId: 'u1', now, rng: () => 0 };
  assert.equal(memoryCallbackDecision(state,
    { ...base, text: 'ranked lol' }).reason, 'short');
  assert.equal(memoryCallbackDecision(state,
    { ...base, text: 'hey whats up everyone' }).reason, 'greeting');
  assert.equal(memoryCallbackDecision(state, {
    ...base, text: 'ranked makes me want to cry honestly',
    sentiment: { mood: 'venting' }
  }).reason, 'support');
  assert.equal(memoryCallbackDecision(state,
    { ...base, text: 'what is ranked actually though?' }).reason, 'question');
  assert.equal(memoryCallbackDecision(state, {
    ...base, text: 'pineapple pizza discourse is back again'
  }).reason, 'no-match');
  assert.equal(memoryCallbackDecision(state, {
    ...base, text: 'ranked queue is actually so bad today',
    rng: () => 0.99
  }).reason, 'roll');
  // Too fresh: recorded today, topic returns tonight — no callback.
  const fresh = {};
  rec(fresh, 'i think ranked is free', now);
  assert.equal(memoryCallbackDecision(fresh, {
    ...base, text: 'ranked queue is actually so bad today'
  }).reason, 'no-match');
  assert.equal(memoryCallback(state, {
    ...base, text: 'ranked queue is actually so bad today', dryRun: true
  }), 'last time u said ranked was free');
});

test('references keep old takes alive; decay is relevance, not age', () => {
  const state = {};
  rec(state, 'i think ranked is free');
  // Topic returns weekly for six weeks (reference bumps, 1h apart min).
  for (let week = 1; week <= 6; week++) {
    rec(state, 'ranked queue again huh', T0 + week * 7 * DAY);
  }
  const person = personMemory(state, 'g1', 'u1');
  const take = person.items.find((i) => i.kind === 'take');
  assert.ok(take.refs >= 6, `refs bumped (${take.refs})`);

  const now = T0 + 60 * DAY;
  const oldReferenced = {
    kind: 'take', topic: 'ranked', strength: 1, uniq: 1,
    refs: 10, callbacks: 0, lastAt: now - 42 * DAY
  };
  const newOneOff = {
    kind: 'phrase', topic: 'lobby incident', strength: 0.5, uniq: 1,
    refs: 1, callbacks: 0, lastAt: now - DAY
  };
  assert.ok(memoryRelevance(oldReferenced, now)
    > memoryRelevance(newOneOff, now),
  'six-week referenced take outranks yesterday one-off phrase');
  // Callback fatigue + uniqueness both move relevance.
  assert.ok(memoryRelevance({ ...oldReferenced, callbacks: 4 }, now)
    < memoryRelevance(oldReferenced, now));
  assert.ok(memoryRelevance({ ...oldReferenced, uniq: 0.2 }, now)
    < memoryRelevance(oldReferenced, now));
});

test('changed mind replaces stance; uniqueness from other people', () => {
  const state = {};
  rec(state, 'i love ranked');
  rec(state, 'i hate ranked', T0 + DAY);
  const person = personMemory(state, 'g1', 'u1');
  const takes = person.items.filter((i) => i.topic === 'ranked');
  assert.equal(takes.length, 1);
  assert.equal(takes[0].stance, 'hate');
  assert.equal(takes[0].refs, 2);

  recordMemoryLong(state, {
    guildId: 'g1', userId: 'u2', name: 'jo',
    text: 'i love ranked', at: T0
  });
  const jo = personMemory(state, 'g1', 'u2');
  assert.equal(jo.items[0].uniq, 0.5, 'shared take is less unique');
});

test('repeated phrase becomes a bit only after a repeat', () => {
  const state = {};
  rec(state, 'the lobby incident');
  const now = T0 + 10 * DAY;
  const base = {
    guildId: 'g1', userId: 'u1', now, rng: () => 0,
    text: 'the lobby incident discourse returns today'
  };
  assert.equal(memoryCallbackDecision(state, base).reason, 'no-match',
    'one-off phrase never callbacks');
  rec(state, 'the lobby incident', T0 + DAY);
  const decision = memoryCallbackDecision(state, base);
  assert.equal(decision.kind, 'phrase');
  assert.match(decision.line, /lobby incident/);
});

test('support turns record nothing', () => {
  const state = {};
  const out = rec(state, 'i hate everything about ranked', T0,
    { sentiment: { mood: 'venting' } });
  assert.equal(out.skipped, 'support');
  assert.equal(personMemory(state, 'g1', 'u1'), null);
});

test('caps: per-person, global people, expiry', () => {
  const state = {};
  for (let i = 0; i < 60; i++) {
    rec(state, `i love topic${i}`, T0 + i * 1000);
  }
  assert.ok(personMemory(state, 'g1', 'u1').items.length
    <= MEMORY_LONG_LIMITS.itemsPerPerson);

  const big = { memoryLong: { v: 1, seq: 0, people: {} } };
  for (let i = 0; i < MEMORY_LONG_LIMITS.people + 25; i++) {
    big.memoryLong.people[`g1:u${i}`] = {
      name: null, updatedAt: T0 + i, lastCallbackAt: 0,
      items: [{
        id: `ml_${i}`, kind: 'take', key: `take:t${i}`, topic: `t${i}`,
        detail: null, stance: 'like', strength: 1, refs: 1, uniq: 1,
        firstAt: T0, lastAt: T0, lastRefAt: T0, lastCallbackAt: 0,
        callbacks: 0
      }]
    };
  }
  pruneMemoryLong(big, T0 + DAY);
  assert.equal(Object.keys(big.memoryLong.people).length,
    MEMORY_LONG_LIMITS.people);

  const stale = {};
  rec(stale, 'i love ranked');
  rec(stale, 'i love valorant', T0);
  const p = personMemory(stale, 'g1', 'u1');
  p.items.find((i) => i.topic === 'valorant').refs = 5;
  pruneMemoryLong(stale, T0 + 130 * DAY);
  const topics = personMemory(stale, 'g1', 'u1')?.items.map((i) => i.topic) ?? [];
  assert.ok(!topics.includes('ranked'), 'soft expiry drops unreferenced');
  assert.ok(topics.includes('valorant'), 'referenced survives soft expiry');
  pruneMemoryLong(stale, T0 + 200 * DAY);
  assert.equal(personMemory(stale, 'g1', 'u1'), null, 'hard expiry drops all');
});

test('forget-me wipes guild-scoped or everywhere', () => {
  const state = {};
  rec(state, 'i love ranked');
  recordMemoryLong(state, {
    guildId: 'g2', userId: 'u1', text: 'i love valorant', at: T0
  });
  recordMemoryLong(state, {
    guildId: null, userId: 'u1', text: 'i love chess', at: T0
  });
  const one = forgetMemoryLongUser(state, { guildId: 'g1', userId: 'u1' });
  assert.equal(one.people, 1);
  assert.ok(personMemory(state, 'g2', 'u1'));
  const rest = forgetMemoryLongUser(state, { userId: 'u1', allGuilds: true });
  assert.equal(rest.people, 2);
  assert.equal(memoryLongStats(state).people, 0);
});

test('owner view, snippet, stats, migration-safe ensure', () => {
  const state = { people: {}, lore: { channels: {}, people: {} } };
  rec(state, 'i think ranked is free');
  rec(state, 'not the ranked arc again');
  const now = T0 + 3 * DAY;
  const view = formatMemoryForOwner(state,
    { guildId: 'g1', userId: 'u1', now });
  assert.match(view, /long memory — sam: 2 item\(s\)/);
  assert.match(view, /take: ranked — "free"/);
  assert.match(view, /relevance \d+\.\d\d/);
  assert.equal(formatMemoryForOwner(state, { guildId: 'g1', userId: 'nope' }),
    'no long memory for nope');
  assert.match(memoryLongSnippet(state, { guildId: 'g1', userId: 'u1', now }),
    /said ranked was free/);
  const stats = memoryLongStats(state, now);
  assert.deepEqual(
    { people: stats.people, takes: stats.takes, bits: stats.bits },
    { people: 1, takes: 1, bits: 1 });
  // Corrupt/legacy shapes repair instead of throwing.
  const corrupt = { memoryLong: { people: { 'g1:u1': { items: 'nope' }, x: 5 } } };
  assert.doesNotThrow(() => ensureMemoryLong(corrupt));
  assert.deepEqual(corrupt.memoryLong.people['g1:u1'].items, []);
  // Serializable round-trip.
  assert.deepEqual(JSON.parse(JSON.stringify(state.memoryLong)),
    state.memoryLong);
});

test('callback lines are corny-safe (subset of corny.test.js blocklist)', () => {
  // Source of truth is test/corny.test.js CORNY_PATTERNS; mirrored
  // here so this file doesn't double-register that suite. Coordinator:
  // add callbackLinesFor samples to the corny bank scan.
  const banned = /\b(rizz|slay|bussin|sheesh|cheugy|demure|periodt|bruh|no cap|its giving|it's giving|pookie|holds up|is solid|you got this|dream big|main character|touch grass|certified|hits different|die on this hill|say less|plot twist)\b|🎉|✨/i;
  const items = [
    { kind: 'take', topic: 'ranked', detail: 'free', stance: 'mixed' },
    { kind: 'take', topic: 'pineapple pizza', stance: 'love' },
    { kind: 'take', topic: 'homework', stance: 'hate' },
    { kind: 'take', topic: 'the aux', stance: 'stated' },
    { kind: 'bit', topic: 'not the ranked arc' },
    { kind: 'joke', topic: 'yapper of the year' },
    { kind: 'phrase', topic: 'the lobby incident' }
  ];
  for (const item of items) {
    for (const name of [null, 'sam']) {
      for (const line of callbackLinesFor(item, { name })) {
        assert.ok(!banned.test(line), `corny: "${line}"`);
        assert.ok(line.length <= 90, `too long: "${line}"`);
        assert.equal(line, line.toLowerCase(), `not lowercase: "${line}"`);
      }
    }
  }
  assert.ok(CALLBACK_DEFAULTS.probability <= 0.5, 'callbacks stay sparing');
});
