// P3 memory architecture: structured short/long/episodic layers,
// episodic due-window lifecycle with fake time, TF-IDF relevance
// retrieval with reasons, privacy + forget completeness, caps.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEMORY_LONG_LIMITS, dueEpisodicCallbacks, ensureMemoryLong,
  episodicCallbackLine, extractEpisodicEvents, forgetMemoryLongUser,
  markEpisodicCallback, memoryLongStats, personMemory,
  pruneMemoryLong, recordMemoryLong, retrieveMemories
} from '../src/memory-long.js';
import {
  forgetPerson, forgetPersonEverywhere, getProfile, greetingFor,
  recordInteraction, relationshipWeight, shortTermMemories
} from '../src/people-memory.js';
import {
  LORE_LIMITS, callbackLines, ensureLore, recordLore
} from '../src/lore.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1, 12); // Sunday
const rec = (state, text, at = T0, extra = {}) => recordMemoryLong(state, {
  guildId: 'g1', userId: 'u1', name: 'sam', text, at, ...extra
});

test('episodic extraction: kinds, generic labels, privacy refusals', () => {
  const at = (text) => extractEpisodicEvents(text, { now: T0 });
  assert.equal(at('i have a robotics competition next week')[0].label,
    'robotics competition');
  assert.equal(at('math exam tomorrow')[0].kind, 'exam');
  assert.equal(at('job interview on friday')[0].label, 'interview');
  assert.equal(at('gta 6 drops next week')[0].label, 'gta 6 release');
  assert.equal(at('finals in two weeks')[0].label, 'finals');
  // Destination / company are never stored.
  const trip = at('im going on a trip to chicago next week')[0];
  assert.equal(trip.label, 'trip');
  assert.ok(!JSON.stringify(trip).includes('chicago'));
  const interview = at('interview at google tomorrow')[0];
  assert.ok(!JSON.stringify(interview).includes('google'));
  // Birthday: casual + relative only; exact date/age refused.
  assert.equal(at('my birthday is next week')[0].kind, 'birthday');
  assert.deepEqual(at('my birthday is march 3'), []);
  assert.deepEqual(at('im turning 17 next week'), []);
  assert.deepEqual(at('sams birthday next week'), []);
  // Sensitive, past-tense and non-events refused.
  assert.deepEqual(at('my password is hunter2, exam tomorrow'), []);
  assert.deepEqual(at('i live in fresno, competition next week'), []);
  assert.deepEqual(at('competition was yesterday'), []);
  assert.deepEqual(at('i love competitions'), []);
  assert.deepEqual(at('testing the bot tomorrow'), []);
  // Two clauses keep separate dates.
  const two = at('exam tomorrow and competition next week');
  assert.deepEqual(two.map((e) => e.kind), ['exam', 'competition']);
  assert.ok(two[0].eventAt < two[1].eventAt);
});

test('episodic lifecycle: due window, relevance/returning, asked once', () => {
  const state = {};
  const { episodic } = rec(state, 'i have a robotics competition next week');
  assert.equal(episodic.length, 1);
  assert.equal(episodic[0].status, 'pending');
  const due = (extra) => dueEpisodicCallbacks(state, {
    userId: 'u1', guildId: 'g1', rng: () => 0, ...extra
  });
  // Before the event / ask window: nothing, even returning.
  assert.deepEqual(due({ now: T0 + 6 * DAY, returning: true }), []);
  // Due, but mid-conversation about something else: not random.
  assert.deepEqual(due({
    now: T0 + 8 * DAY, text: 'pineapple pizza discourse is back again'
  }), []);
  // Venting never gets a callback pivot.
  assert.deepEqual(due({
    now: T0 + 8 * DAY, returning: true, sentiment: { mood: 'venting' }
  }), []);
  // Returning after the event: the natural ask. Query is pure.
  const returning = due({ now: T0 + 8 * DAY, returning: true });
  assert.equal(returning.length, 1);
  assert.equal(returning[0].line,
    "how'd that robotics competition go btw");
  assert.equal(returning[0].reason, 'returning');
  assert.equal(personMemory(state, 'g1', 'u1').episodic[0].status,
    'pending', 'uncommitted query does not mark asked');
  // Relevant mention commits: asked once, never re-asked.
  const relevant = due({
    now: T0 + 8 * DAY, text: 'robotics club was actually wild today',
    commit: true
  });
  assert.equal(relevant[0].reason, 'relevant');
  assert.equal(personMemory(state, 'g1', 'u1').episodic[0].status, 'asked');
  assert.deepEqual(due({ now: T0 + 9 * DAY, returning: true }), []);
  assert.deepEqual(due({
    now: T0 + 9 * DAY, text: 'robotics competition talk again'
  }), []);
});

test('episodic window expiry + prune; bare call is caller-asserted', () => {
  const state = {};
  rec(state, 'math exam tomorrow');
  // Bare signature call inside the window returns the due callback.
  const bare = dueEpisodicCallbacks(state, {
    now: T0 + 2 * DAY, userId: 'u1', guildId: 'g1', rng: () => 0
  });
  assert.equal(bare.length, 1);
  assert.equal(bare[0].reason, 'due');
  assert.match(bare[0].line, /math exam/);
  // Past the window it is stale: no ask, and prune removes it.
  assert.deepEqual(dueEpisodicCallbacks(state, {
    now: T0 + 30 * DAY, userId: 'u1', guildId: 'g1', returning: true
  }), []);
  pruneMemoryLong(state, T0 + 30 * DAY);
  assert.equal(personMemory(state, 'g1', 'u1'), null);
  assert.equal(memoryLongStats(state, T0 + 30 * DAY).episodic, 0);
});

test('episodic outcomes: resolved, cancelled, postponed, rescheduled', () => {
  const state = {};
  rec(state, 'math exam tomorrow');
  const resolved = rec(state, 'the math exam went well btw', T0 + 2 * DAY);
  assert.equal(resolved.resolvedEpisodic.length, 1);
  assert.equal(resolved.resolvedEpisodic[0].status, 'resolved');
  assert.equal(resolved.resolvedEpisodic[0].outcome, 'positive');
  assert.deepEqual(dueEpisodicCallbacks(state, {
    now: T0 + 3 * DAY, userId: 'u1', guildId: 'g1', returning: true
  }), [], 'already told us: never asked');

  const s2 = {};
  rec(s2, 'job interview on friday');
  rec(s2, 'the interview got cancelled', T0 + DAY);
  assert.equal(personMemory(s2, 'g1', 'u1').episodic[0].status,
    'cancelled');
  assert.equal(personMemory(s2, 'g1', 'u1').episodic.length, 1,
    'cancel report does not re-create the event');

  const s3 = {};
  rec(s3, 'chess tournament next week');
  const before = personMemory(s3, 'g1', 'u1').episodic[0].eventAt;
  rec(s3, 'the tournament got postponed', T0 + DAY);
  assert.equal(personMemory(s3, 'g1', 'u1').episodic[0].eventAt,
    before + 7 * DAY);
  // Mentioning it again with a new date reschedules + bumps refs.
  rec(s3, 'chess tournament in 3 days', T0 + 2 * DAY);
  const ev = personMemory(s3, 'g1', 'u1').episodic[0];
  assert.equal(ev.eventAt, T0 + 5 * DAY);
  assert.ok(ev.refs >= 2);
  assert.equal(personMemory(s3, 'g1', 'u1').episodic.length, 1,
    'dedupe: one live event per kind+label');
});

test('episodic cooldown spaces asks; relevance overrides it', () => {
  const state = {};
  rec(state, 'math exam tomorrow');
  rec(state, 'history exam tomorrow');
  const first = dueEpisodicCallbacks(state, {
    now: T0 + 2 * DAY, userId: 'u1', guildId: 'g1',
    returning: true, commit: true, rng: () => 0
  });
  assert.equal(first.length, 1, 'one ask at a time by default');
  assert.deepEqual(dueEpisodicCallbacks(state, {
    now: T0 + 2 * DAY + 3_600_000, userId: 'u1', guildId: 'g1',
    returning: true
  }), [], 'cooldown blocks a second returning ask');
  const relevant = dueEpisodicCallbacks(state, {
    now: T0 + 2 * DAY + 3_600_000, userId: 'u1', guildId: 'g1',
    text: 'history class is actually so boring today', rng: () => 0
  });
  assert.equal(relevant.length, 1, 'they brought it up: ask anyway');
  // markEpisodicCallback is the send-then-mark path.
  const marked = markEpisodicCallback(state, {
    guildId: 'g1', userId: 'u1', eventId: relevant[0].eventId,
    now: T0 + 2 * DAY
  });
  assert.equal(marked.status, 'asked');
});

test('retrieval: TF-IDF ranking, reasons, layers, no random surfacing', () => {
  const state = {};
  rec(state, 'i think ranked lobby is free', T0);
  rec(state, 'i think ranked queue is free', T0 + 20 * DAY);
  for (let i = 1; i <= 5; i++) {
    rec(state, 'ranked queue again huh', T0 + (20 + i) * DAY);
  }
  rec(state, 'i have a robotics competition next week', T0 + 25 * DAY);
  recordInteraction(state, {
    userId: 'u1', name: 'sam', text: 'i love chess', now: T0 + 25 * DAY
  });
  const now = T0 + 26 * DAY;
  const ranked = retrieveMemories(state, 'ranked', {
    guildId: 'g1', userId: 'u1', now
  });
  assert.equal(ranked[0].topic, 'ranked queue',
    'recent + frequent beats old one-off on the same token');
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(ranked[0].reasons.some((r) => r.startsWith('semantic:')));
  assert.ok(ranked[0].reasons.some((r) => r.startsWith('frequent')));
  assert.ok(ranked[0].components.semantic > 0);
  // Synonym expansion: tournament finds the competition event.
  const tourney = retrieveMemories(state, 'tournament', {
    guildId: 'g1', userId: 'u1', now
  });
  assert.equal(tourney[0].layer, 'episodic');
  assert.ok(tourney[0].reasons.includes('upcoming-event'));
  // Short layer is in the corpus.
  const chess = retrieveMemories(state, 'chess', {
    guildId: 'g1', userId: 'u1', now
  });
  assert.equal(chess[0].layer, 'short');
  // Unrelated query surfaces nothing (no due event in this state).
  assert.deepEqual(retrieveMemories(state, 'pineapple pizza', {
    guildId: 'g1', userId: 'u1', now
  }), []);
  // Empty query = what matters now, across layers.
  const layers = new Set(retrieveMemories(state, '', {
    guildId: 'g1', userId: 'u1', now, limit: 10
  }).map((r) => r.layer));
  assert.ok(layers.has('long') && layers.has('episodic')
    && layers.has('short'));
  // Relationship moves the score; context topics boost context.
  const fan = retrieveMemories(state, 'ranked queue', {
    guildId: 'g1', userId: 'u1', now, relationship: 'favorite'
  })[0];
  const hater = retrieveMemories(state, 'ranked queue', {
    guildId: 'g1', userId: 'u1', now, relationship: 'hater'
  })[0];
  assert.ok(fan.score > hater.score);
  assert.ok(fan.reasons.includes('favorite'));
  const contextual = retrieveMemories(state, '', {
    guildId: 'g1', userId: 'u1', now, contextTopics: ['ranked queue']
  });
  assert.equal(contextual[0].topic, 'ranked queue');
  assert.ok(contextual[0].components.context >= 0.5);
});

test('retrieval: due episodic surfaces with due reason + boost', () => {
  const state = {};
  rec(state, 'i have a robotics competition next week');
  rec(state, 'i love chess');
  const now = T0 + 8 * DAY;
  const results = retrieveMemories(state, 'competition', {
    guildId: 'g1', userId: 'u1', now
  });
  assert.equal(results[0].layer, 'episodic');
  assert.equal(results[0].due, true);
  assert.ok(results[0].reasons.includes('episodic-due'));
  assert.equal(results[0].components.due, 0.8);
});

test('forget-me wipes every layer incl episodic, scoped or everywhere', () => {
  const state = {};
  recordInteraction(state, {
    userId: 'u1', name: 'sam', text: 'i love ranked', now: T0
  });
  rec(state, 'i have a robotics competition next week');
  recordMemoryLong(state, {
    guildId: 'g2', userId: 'u1', text: 'math exam tomorrow', at: T0
  });
  recordMemoryLong(state, {
    guildId: 'g1', userId: 'u2', text: 'i love chess', at: T0
  });
  recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'i have a robotics competition next week', at: T0
  });
  recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'i love ranked', at: T0
  });

  const scoped = forgetPersonEverywhere(state,
    { userId: 'u1', guildId: 'g1' });
  assert.equal(scoped.profiles, 1);
  assert.equal(scoped.memoryLong.episodic, 1);
  assert.ok(scoped.lore.episodic >= 1 && scoped.lore.takes >= 1);
  assert.equal(getProfile(state, 'u1'), null);
  assert.equal(personMemory(state, 'g1', 'u1'), null);
  assert.ok(personMemory(state, 'g2', 'u1'),
    'guild-scoped forget leaves other guilds');
  assert.ok(personMemory(state, 'g1', 'u2'), 'other people untouched');
  assert.ok(!JSON.stringify(state.lore).includes('robotics'),
    'lore episodic mirror wiped');
  // Unscoped forgetPerson (back-compat) wipes the rest everywhere.
  forgetPerson(state, 'u1');
  assert.equal(personMemory(state, 'g2', 'u1'), null);
  assert.equal(forgetMemoryLongUser(state,
    { userId: 'u1', allGuilds: true }).people, 0);
});

test('caps: episodic per-person, global, lore per-channel', () => {
  const state = {};
  for (let i = 0; i < 20; i++) {
    rec(state, `comp${i} competition next week`, T0 + i * 1000);
  }
  assert.ok(personMemory(state, 'g1', 'u1').episodic.length
    <= MEMORY_LONG_LIMITS.episodicPerPerson);

  const big = { memoryLong: { v: 1, seq: 0, people: {} } };
  for (let i = 0; i < 250; i++) {
    big.memoryLong.people[`g1:u${i}`] = {
      name: null, updatedAt: T0 + i, lastCallbackAt: 0, items: [],
      episodic: Array.from({ length: 12 }, (_, j) => ({
        id: `ep_${i}_${j}`, kind: 'competition',
        label: `event${j} competition`, status: 'pending',
        importance: 1, confidence: 0.8, firstAt: T0, lastAt: T0,
        eventAt: T0 + 7 * DAY, askAfter: T0 + 8 * DAY,
        windowEndsAt: T0 + 18 * DAY, refs: 1, lastCallbackAt: 0,
        callbacks: 0, outcome: null, resolvedAt: null
      }))
    };
  }
  pruneMemoryLong(big, T0 + DAY);
  const totalEpisodic = Object.values(big.memoryLong.people)
    .reduce((n, p) => n + p.episodic.length, 0);
  assert.ok(totalEpisodic <= MEMORY_LONG_LIMITS.episodicTotal,
    `global episodic cap (${totalEpisodic})`);
  assert.ok(Object.keys(big.memoryLong.people).length
    <= MEMORY_LONG_LIMITS.people);

  const loreState = {};
  for (let i = 0; i < 25; i++) {
    recordLore(loreState, {
      channelId: 'c1', guildId: 'g1', userId: `u${i}`, name: `n${i}`,
      text: 'math exam tomorrow', at: T0 + i
    });
  }
  const channel = ensureLore(loreState).channels.c1;
  assert.ok(channel.events.filter((e) => e.episodic).length
    <= LORE_LIMITS.episodicPerChannel);
  assert.ok(channel.events.length <= LORE_LIMITS.eventsPerChannel);
});

test('lore mirror: due lines relevant/returning only; sensitive refused', () => {
  const state = {};
  recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'i have a robotics competition next week', at: T0
  });
  const now = T0 + 8 * DAY;
  const returning = callbackLines(state, {
    channelId: 'c1', userId: 'u1', now, rng: () => 0, returning: true
  });
  assert.ok(returning.some((l) => /robotics competition/.test(l)));
  const unrelated = callbackLines(state, {
    channelId: 'c1', userId: 'u1', now, rng: () => 0,
    text: 'pineapple pizza discourse is back again'
  });
  assert.ok(!unrelated.some((l) => /robotics/.test(l)));
  // Sensitive content records nothing in lore at all.
  const refused = recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'my password is hunter2 and i love ranked', at: T0
  });
  assert.equal(refused.recorded, false);
  assert.ok(!JSON.stringify(state.lore).includes('hunter2'));
  // Support turns record nothing when the caller passes sentiment.
  const support = recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'math exam tomorrow', at: T0, sentiment: { mood: 'venting' }
  });
  assert.equal(support.recorded, false);
  assert.ok(!JSON.stringify(state.lore).includes('math exam'));
});

test('short layer helpers + greeting with due episodic line', () => {
  const state = {};
  for (let i = 0; i < 12; i++) {
    recordInteraction(state, {
      userId: 'u1', name: 'sam', text: 'ur actually funny cash',
      botLabel: 'cash', now: T0 + i * 1000
    });
  }
  recordInteraction(state, {
    userId: 'u1', name: 'sam', text: 'i love ranked', now: T0
  });
  const profile = getProfile(state, 'u1');
  assert.ok(relationshipWeight(profile) > relationshipWeight(null));
  const short = shortTermMemories(profile);
  assert.ok(short.length && short.every((m) => m.layer === 'short'));
  assert.ok(short.some((m) => m.topic === 'ranked'));
  const hello = greetingFor(profile, {
    now: T0 + 8 * DAY, gapMs: 8 * DAY, returning: true,
    episodic: { line: "how'd that robotics competition go btw" }
  });
  assert.equal(hello,
    "yo sam, how'd that robotics competition go btw");
});

test('migration: legacy person gains episodic; corrupt entries sanitized', () => {
  const state = {
    memoryLong: {
      v: 1, seq: 3,
      people: {
        'g1:u1': {
          name: 'sam', updatedAt: T0, lastCallbackAt: 0,
          items: [{
            id: 'ml_1', kind: 'take', key: 'take:ranked', topic: 'ranked',
            detail: 'free', stance: 'mixed', strength: 1, refs: 2,
            uniq: 1, firstAt: T0, lastAt: T0, lastRefAt: T0,
            lastCallbackAt: 0, callbacks: 0
          }]
        },
        'g1:u2': {
          name: null, updatedAt: T0, items: [],
          episodic: [
            { kind: 'bogus', label: 'x', eventAt: T0 },
            { kind: 'exam', label: 'my password is hunter2', eventAt: T0 },
            'garbage',
            {
              kind: 'exam', label: 'math exam', status: 'pending',
              eventAt: T0 + DAY, askAfter: T0 + 2 * DAY,
              windowEndsAt: T0 + 12 * DAY
            }
          ]
        }
      }
    }
  };
  const ml = ensureMemoryLong(state);
  assert.deepEqual(ml.people['g1:u1'].episodic, []);
  assert.equal(ml.people['g1:u2'].episodic.length, 1);
  assert.ok(!JSON.stringify(ml).includes('hunter2'));
  assert.deepEqual(dueEpisodicCallbacks(state, {
    now: T0 + 3 * DAY, userId: 'u1', guildId: 'g1', returning: true
  }), []);
  assert.equal(retrieveMemories(state, 'ranked', {
    guildId: 'g1', userId: 'u1', now: T0 + DAY
  })[0].topic, 'ranked');
  assert.deepEqual(JSON.parse(JSON.stringify(ml)), ml,
    'state stays serializable');
});

test('episodic lines are dry, lowercase, corny-safe for every kind', () => {
  const banned = /\b(rizz|slay|bussin|sheesh|no cap|pookie|you got this|main character|certified|hits different|say less|plot twist)\b|🎉|✨/i;
  const events = [
    { kind: 'competition', label: 'robotics competition', eventAt: T0 },
    { kind: 'exam', label: 'math exam', eventAt: T0 },
    { kind: 'trip', label: 'road trip', eventAt: T0 },
    { kind: 'interview', label: 'interview', eventAt: T0 },
    { kind: 'release', label: 'gta 6 release', eventAt: T0 },
    { kind: 'birthday', label: 'birthday', eventAt: T0 }
  ];
  for (const ev of events) {
    for (const now of [T0, T0 + 3 * DAY]) {
      for (const name of [null, 'sam']) {
        const line = episodicCallbackLine(ev, { name, now, rng: () => 0 });
        assert.ok(line && line.length <= 90, line);
        assert.equal(line, line.toLowerCase(), line);
        assert.ok(!banned.test(line), line);
      }
    }
  }
  assert.equal(episodicCallbackLine(events[5], { now: T0, rng: () => 0 }),
    'happy birthday btw');
});
