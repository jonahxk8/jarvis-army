// Advanced social layer: drift, relationships, familiarity, slang
// learning, moods, daily goals, channel memory. Pure logic, fixed
// clocks and seeded rng throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADVANCED_LIMITS, MOODS, absenceLine, absenceNotice, advancedStats, affinityBetween,
  alliesOf, applyDrift, approveSlang, approvedSlang, channelCallback,
  channelCallbacks, dayKey, defendChance, describeGoal, driftDecay,
  driftFor, ensureAdvancedState, familiarityFor, goalFor,
  isSlangPhraseAllowed, maybeSlangInsert, moodEffects, moodFor,
  noteChatActivity, noteDeadChat, observeSlang, pickRoastTarget,
  recordBotInteraction, recordChannelMemory, recordExperience,
  recordFamiliarity, recordGoalProgress, recordPersonSentiment,
  rejectSlang, relationshipBetween, relationshipKey, rivalryBetween,
  rivalsOf, setMood, slangCandidates, slangLine, summaryFor,
  toneForFamiliarity, vcOrder
} from '../src/advanced.js';
import { seededRng } from '../src/util.js';

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

// --- 1. Personality drift -------------------------------------------

test('drift: roasted bots get meaner, chill cools them, bounds hold', () => {
  const state = {};
  for (let i = 0; i < 30; i++) recordExperience(state, 'b1', 'roasted', { at: T0 + i });
  const roasted = driftFor(state, 'b1');
  assert.ok(roasted.mean > 0.05, `mean drifted up: ${roasted.mean}`);
  assert.ok(roasted.profanity > 0);
  assert.equal(state.personalityDrift.b1.counts.roasted, 30);

  for (let i = 0; i < 500; i++) recordExperience(state, 'b1', 'roasted', { at: T0 + i });
  assert.ok(driftFor(state, 'b1').mean <= ADVANCED_LIMITS.driftTrait);
  assert.ok(driftFor(state, 'b1').mean > 0.15, 'approaches but never exceeds cap');

  const chill = {};
  for (let i = 0; i < 30; i++) recordExperience(chill, 'b2', 'chillChat', { at: T0 + i });
  assert.ok(driftFor(chill, 'b2').mean < 0);
  assert.ok(driftFor(chill, 'b2').energy < 0);

  // Unknown bot / unknown kind are safe no-ops with zero offsets.
  assert.equal(driftFor(state, 'nobody').mean, 0);
  assert.equal(recordExperience(state, 'b1', 'nonsense').mean, driftFor(state, 'b1').mean);
});

test('drift: diminishing steps, niche weights, decay toward zero', () => {
  const state = {};
  const first = recordExperience(state, 'b1', 'chaoticChat', { at: T0 }).energy;
  let prev = first;
  let lastStep = first;
  for (let i = 0; i < 20; i++) {
    const next = recordExperience(state, 'b1', 'chaoticChat', { at: T0 + i }).energy;
    lastStep = next - prev;
    prev = next;
  }
  assert.ok(lastStep < first, 'later steps are smaller');

  for (let i = 0; i < 10; i++) {
    recordExperience(state, 'b1', 'nicheExposure', { niche: 'Cars', at: T0 + i });
  }
  const drift = driftFor(state, 'b1');
  assert.ok(drift.nicheWeights.cars > 0.1 && drift.nicheWeights.cars <= 1);
  assert.ok(drift.opinion > 0);

  const before = driftFor(state, 'b1').energy;
  assert.equal(driftDecay(state, T0 + 14 * DAY), 1);
  const after = driftFor(state, 'b1').energy;
  assert.ok(after > 0 && after < before * 0.6, 'roughly halved in 14 days');
  driftDecay(state, T0 + 365 * DAY);
  assert.ok(Math.abs(driftFor(state, 'b1').energy) < 0.01, 'eventually back to base');

  const merged = applyDrift({ mean: 0.9, energy: 0.5 }, { mean: 0.25, energy: -0.1 });
  assert.equal(merged.mean, 1, 'applyDrift clamps to 0..1');
  assert.equal(merged.energy, 0.4);
});

// --- 2. Relationship graph ------------------------------------------

test('relationships: affinity/rivalry move the right way, pair is symmetric', () => {
  const state = {};
  assert.equal(relationshipKey('b2', 'b1'), 'b1|b2');
  for (let i = 0; i < 10; i++) recordBotInteraction(state, 'b1', 'b2', 'defended', { at: T0 + i });
  assert.ok(affinityBetween(state, 'b1', 'b2') > 0.3);
  assert.equal(affinityBetween(state, 'b2', 'b1'), affinityBetween(state, 'b1', 'b2'));
  assert.equal(rivalryBetween(state, 'b1', 'b2'), 0);

  for (let i = 0; i < 10; i++) recordBotInteraction(state, 'b1', 'b3', 'roasted', { at: T0 + i });
  assert.ok(affinityBetween(state, 'b1', 'b3') < 0);
  assert.ok(rivalryBetween(state, 'b1', 'b3') > 0.3);
  assert.equal(relationshipBetween(state, 'b1', 'b3').interactions, 10);

  // Self-interactions and junk kinds store nothing.
  recordBotInteraction(state, 'b1', 'b1', 'roasted');
  recordBotInteraction(state, 'b1', 'b2', 'nonsense');
  assert.equal(Object.keys(state.relationships).length, 2);
  assert.equal(affinityBetween(state, 'b1', 'ghost'), 0);
});

test('relationships: rivals/allies, roast target bias, defend chance, vc order', () => {
  const state = {};
  for (let i = 0; i < 15; i++) {
    recordBotInteraction(state, 'b1', 'rival', 'cookedBy', { at: T0 + i });
    recordBotInteraction(state, 'b1', 'ally', 'sided', { at: T0 + i });
  }
  const { rivals, allies } = rivalsOf(state, 'b1');
  assert.equal(rivals[0].botId, 'rival');
  assert.equal(allies[0].botId, 'ally');
  assert.equal(alliesOf(state, 'b1')[0].botId, 'ally');
  // Records filter/echo.
  const filtered = rivalsOf(state, 'b1', [{ id: 'ally', label: 'ally' }]);
  assert.equal(filtered.rivals.length, 0);
  assert.equal(filtered.allies[0].record.label, 'ally');

  const rng = seededRng(7);
  let rivalPicks = 0;
  for (let i = 0; i < 200; i++) {
    if (pickRoastTarget(state, 'b1', ['ally', 'rival', 'b1'], rng) === 'rival') rivalPicks++;
  }
  assert.ok(rivalPicks > 140, `rivals get roasted most: ${rivalPicks}/200`);
  assert.equal(pickRoastTarget(state, 'b1', ['b1'], rng), null);
  assert.equal(pickRoastTarget(state, 'b1', [], rng), null);

  assert.ok(defendChance(state, 'b1', 'ally') > 0.4);
  assert.ok(defendChance(state, 'b1', 'rival') < 0.1);
  assert.ok(defendChance(state, 'b1', 'stranger') >= 0.02);

  // Allies adjacent: b1-ally and b3-b4 are pairs, cross pairs hostile.
  const vc = {};
  for (let i = 0; i < 10; i++) {
    recordBotInteraction(vc, 'b1', 'b2', 'sided', { at: T0 + i });
    recordBotInteraction(vc, 'b3', 'b4', 'sided', { at: T0 + i });
    recordBotInteraction(vc, 'b1', 'b3', 'roasted', { at: T0 + i });
    recordBotInteraction(vc, 'b2', 'b4', 'roasted', { at: T0 + i });
  }
  // Both ally pairs end up adjacent, rivals spaced apart.
  assert.deepEqual(vcOrder(vc, ['b1', 'b3', 'b2', 'b4']), ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual(vcOrder(vc, ['b1', 'b1']), ['b1']);
});

test('relationships: pruning keeps the strongest pairs', () => {
  const state = {};
  for (let i = 0; i < 15; i++) recordBotInteraction(state, 'keep-a', 'keep-b', 'defended', { at: T0 });
  for (let i = 0; i < ADVANCED_LIMITS.relationships + 50; i++) {
    recordBotInteraction(state, `x${i}`, `y${i}`, 'banter', { at: T0 + i });
  }
  assert.ok(Object.keys(state.relationships).length <= ADVANCED_LIMITS.relationships);
  assert.ok(state.relationships['keep-a|keep-b'], 'strong pair survived pruning');
});

// --- 3. Familiarity --------------------------------------------------

test('familiarity: tiers by count, per-bot separation, topics', () => {
  const state = {};
  const talk = (botId, n, at) => {
    let view;
    for (let i = 0; i < n; i++) {
      view = recordFamiliarity(state, {
        botId, guildId: 'g', userId: 'u1', name: 'sam', topic: 'ranked', at: at + i
      });
    }
    return view;
  };
  assert.equal(talk('b1', 2, T0).level, 'stranger');
  assert.equal(talk('b1', 6, T0).level, 'regular');
  const close = talk('b1', 30, T0);
  assert.equal(close.level, 'close');
  assert.deepEqual(close.lastTopics, ['ranked']);
  // Another bot barely knows sam.
  assert.equal(familiarityFor(state, { botId: 'b2', guildId: 'g', userId: 'u1', now: T0 }).level, 'stranger');
  // Long absence erodes close -> regular.
  const later = familiarityFor(state, { botId: 'b1', guildId: 'g', userId: 'u1', now: T0 + 60 * DAY + 1000 });
  assert.equal(later.level, 'regular');
  assert.equal(later.absentDays, 60);
});

test('familiarity: absence notice, tone multipliers, grudge/favorite decay', () => {
  const state = {};
  for (let i = 0; i < 10; i++) {
    recordFamiliarity(state, { botId: 'b1', guildId: 'g', userId: 'u1', name: 'sam', at: T0 + i });
  }
  const back = recordFamiliarity(state, {
    botId: 'b1', guildId: 'g', userId: 'u1', name: 'sam', at: T0 + 5 * DAY + 1000
  });
  assert.equal(back.absentDays, 5);
  assert.equal(back.prevLevel, 'regular');
  assert.deepEqual(back.absence, { notice: true, days: 5, level: 'regular' });
  assert.equal(absenceNotice(back).notice, true);
  assert.equal(absenceNotice({ level: 'stranger', absentDays: 9 }).notice, false);
  assert.equal(absenceNotice({ level: 'close', absentDays: 2 }).notice, false);

  assert.ok(toneForFamiliarity('close').teasing > toneForFamiliarity('stranger').teasing);
  assert.ok(toneForFamiliarity('stranger').polite > toneForFamiliarity('close').polite);
  assert.deepEqual(toneForFamiliarity({ level: 'regular' }), toneForFamiliarity('regular'));

  for (let i = 0; i < 5; i++) {
    recordPersonSentiment(state, { botId: 'b1', guildId: 'g', userId: 'u2', kind: 'insult', at: T0 });
    recordPersonSentiment(state, { botId: 'b1', guildId: 'g', userId: 'u3', kind: 'compliment', at: T0 });
  }
  const grudge = familiarityFor(state, { botId: 'b1', guildId: 'g', userId: 'u2', now: T0 });
  const favorite = familiarityFor(state, { botId: 'b1', guildId: 'g', userId: 'u3', now: T0 });
  assert.equal(grudge.grudge, true);
  assert.equal(favorite.favorite, true);
  assert.equal(grudge.count, 0, 'sentiment alone is not familiarity');
  const faded = familiarityFor(state, { botId: 'b1', guildId: 'g', userId: 'u2', now: T0 + 90 * DAY });
  assert.ok(Math.abs(faded.sentiment) < 0.05, 'grudges fade');
});

// --- 4. Slang learning -----------------------------------------------

test('slang: filters reject slurs, links, pings, commands, long words, numbers', () => {
  const state = {};
  const bad = [
    'that n1gga moment', // leetspeak slur
    'check https://example.com/purplemonkey now', // link contents
    '!purplemonkey command',
    'supercalifragilisticexpialidocious energy', // >20 chars
    'purplemonkey123 was there' // digits
  ];
  for (const text of bad) {
    const { observed } = observeSlang(state, { text, userId: 'u1', at: T0 });
    assert.ok(!observed.some((p) => p.includes('purplemonkey')), text);
    assert.ok(!observed.some((p) => p.length > 20), text);
  }
  // Pings are stripped, not learned; the rest of the message counts.
  const ping = observeSlang(state, { text: '<@123456> purplemonkey', userId: 'u1', at: T0 });
  assert.deepEqual(ping.observed, ['purplemonkey']);
  // Bot names never form candidates or bigrams.
  const botName = observeSlang(state, {
    text: 'jarvis zanzibar', userId: 'u1', at: T0, botNames: ['zanzibar']
  });
  assert.deepEqual(botName.observed, []);
  const stop = observeSlang(state, { text: 'the and but lol fr bro chat', userId: 'u1', at: T0 });
  assert.deepEqual(stop.observed, []);
  assert.equal(isSlangPhraseAllowed('purple monkey'), true);
  assert.equal(isSlangPhraseAllowed('nigger'), false);
  assert.equal(isSlangPhraseAllowed('the'), false);
  assert.equal(approveSlang(state, 'faggot').ok, false, 'manual adds are filtered too');
});

test('slang: candidate thresholds need count>=5 AND >=3 speakers, never auto-adopts', () => {
  const state = {};
  // One speaker spamming never becomes reviewable.
  for (let i = 0; i < 10; i++) {
    observeSlang(state, { text: 'purplemonkey moment', userId: 'u1', at: T0 + i });
  }
  assert.equal(slangCandidates(state).length, 0, 'one speaker is not server slang');
  assert.deepEqual(approvedSlang(state), [], 'nothing auto-adopted');

  let newly = [];
  for (const userId of ['u2', 'u3']) {
    newly = observeSlang(state, { text: 'purplemonkey moment', userId, at: T0 + 20 }).reviewable;
  }
  assert.ok(newly.includes('purplemonkey'), 'third speaker crosses the threshold');
  const reviewable = slangCandidates(state);
  assert.ok(reviewable.some((c) => c.phrase === 'purplemonkey' && c.speakerCount === 3));
  assert.deepEqual(approvedSlang(state), [], 'reviewable is still not adopted');

  // Repeated in one message counts once.
  const before = state.slang.candidates.purplemonkey.count;
  observeSlang(state, { text: 'purplemonkey purplemonkey purplemonkey', userId: 'u9', at: T0 + 30 });
  assert.equal(state.slang.candidates.purplemonkey.count, before + 1);
});

test('slang: approve/reject flow, lines, insertion', () => {
  const state = {};
  for (const userId of ['u1', 'u2', 'u3']) {
    for (let i = 0; i < 2; i++) {
      observeSlang(state, { text: 'glaze factory behavior', userId, at: T0 + i });
    }
  }
  assert.ok(slangCandidates(state).some((c) => c.phrase === 'glaze factory'));
  const approved = approveSlang(state, 'glaze factory');
  assert.equal(approved.ok, true);
  assert.deepEqual(approvedSlang(state), ['glaze factory']);
  assert.ok(!slangCandidates(state, { all: true }).some((c) => c.phrase.includes('glaze')),
    'overlapping candidates cleared');
  // Approved phrases are not re-observed as candidates.
  observeSlang(state, { text: 'glaze factory again', userId: 'u4', at: T0 + 9 });
  assert.ok(!state.slang.candidates['glaze factory']);

  assert.match(slangLine(state, seededRng(1)), /glaze factory/);
  assert.match(slangLine('purple monkey', seededRng(2)), /purple monkey/);
  assert.equal(slangLine({}, seededRng(1)), null);
  assert.match(maybeSlangInsert('that was wild', state, () => 0, 1), /glaze factory/);
  assert.equal(maybeSlangInsert('that was wild', state, () => 0.99, 0.08), 'that was wild');

  assert.equal(rejectSlang(state, 'glaze factory').ok, true);
  assert.deepEqual(approvedSlang(state), []);
  observeSlang(state, { text: 'glaze factory returns', userId: 'u5', at: T0 + 10 });
  assert.ok(!state.slang.candidates['glaze factory'], 'rejected stays rejected');
});

test('slang: candidate store is bounded, reviewable survive', () => {
  const state = {};
  for (const userId of ['u1', 'u2', 'u3']) {
    for (let i = 0; i < 2; i++) observeSlang(state, { text: 'keeper phrase', userId, at: T0 });
  }
  for (let i = 0; i < 400; i++) {
    // Distinct uncommon-looking words.
    const word = `zqx${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}word`;
    observeSlang(state, { text: word, userId: 'u1', at: T0 + i });
  }
  assert.ok(Object.keys(state.slang.candidates).length <= ADVANCED_LIMITS.slangCandidates);
  assert.ok(state.slang.candidates.keeper, 'reviewable candidate kept');
});

// --- 5. Moods ---------------------------------------------------------

test('moods: set/decay back to neutral, effects scale with intensity', () => {
  const state = {};
  setMood(state, 'b1', 'salty', { cause: 'got cooked', intensity: 0.9, now: T0 });
  const fresh = moodFor(state, 'b1', { now: T0 + 5 * 60_000 });
  assert.equal(fresh.mood, 'salty');
  assert.ok(fresh.intensity < 0.9 && fresh.intensity > 0.5);
  assert.equal(fresh.cause, 'got cooked');

  const stale = moodFor(state, 'b1', { now: T0 + 90 * 60_000 });
  assert.equal(stale.mood, 'neutral', 'moods live ~30-60 min');
  assert.equal(stale.decayedFrom, 'salty');

  assert.ok(moodEffects('salty').meanBoost > 0.1);
  assert.ok(moodEffects('tired').speedScale < 1);
  assert.ok(moodEffects('bored').topicDrive > moodEffects('neutral').topicDrive);
  const faint = moodEffects({ mood: 'hyped', intensity: 0.2 });
  assert.ok(faint.speedScale > 1 && faint.speedScale < moodEffects('hyped').speedScale);

  // Near sleep derives tired over neutral, not over strong hyped.
  assert.equal(moodFor(state, 'b2', { now: T0, nearSleep: true }).mood, 'tired');
  setMood(state, 'b3', 'hyped', { intensity: 1, now: T0 });
  assert.equal(moodFor(state, 'b3', { now: T0, nearSleep: true }).mood, 'hyped');
  // Junk mood coerces to neutral; cause is trimmed.
  assert.equal(setMood(state, 'b4', 'banana', { now: T0 }).mood, 'neutral');
});

test('moods: dead chat bores, activity clears, strong moods resist', () => {
  const state = {};
  const bored = noteDeadChat(state, 'b1', { now: T0, idleMinutes: 45 });
  assert.equal(bored.mood, 'bored');
  assert.ok(bored.intensity >= 0.5);
  assert.equal(noteChatActivity(state, 'b1', { now: T0 + HOUR }).mood, 'neutral');

  setMood(state, 'b2', 'hyped', { intensity: 0.95, now: T0 });
  assert.equal(noteDeadChat(state, 'b2', { now: T0 + 5 * 60_000, idleMinutes: 60 }).mood, 'hyped');
});

// --- 6. Daily goals ---------------------------------------------------

test('goals: deterministic per bot per day, reset next day, progress completes', () => {
  const a = {};
  const b = {};
  const goalA = goalFor(a, { id: 'b1', label: 'jarvis' }, { now: T0 });
  const goalB = goalFor(b, { id: 'b1', label: 'jarvis' }, { now: T0 + HOUR });
  assert.equal(goalA.type, goalB.type, 'same bot/day, same goal');
  assert.equal(goalA.target, goalB.target);
  assert.equal(goalA.day, '2026-12-28');
  assert.ok(describeGoal(goalA).length > 5);

  // Progress survives re-asking; wrong kinds do nothing.
  assert.equal(recordGoalProgress(a, 'b1', 'nonsense', { now: T0 }).done, false);
  const kinds = {
    'win-debate': 'debateWin', catchphrase: 'catchphraseHeard',
    'defend-take': 'defendTake', 'roast-rival': 'roastedRival',
    'make-friend': 'newPerson', 'start-topic': 'topicStarted',
    'pack-survive': 'packSurvived'
  };
  const done = recordGoalProgress(a, 'b1', kinds[goalA.type], { now: T0 + HOUR });
  assert.equal(done.done, true);
  assert.equal(done.justCompleted, true);
  assert.equal(goalFor(a, 'b1', { now: T0 + 2 * HOUR }).done, true, 'progress persisted');
  assert.equal(recordGoalProgress(a, 'b1', kinds[goalA.type], { now: T0 }).justCompleted, false);

  const tomorrow = goalFor(a, 'b1', { now: T0 + DAY });
  assert.equal(tomorrow.day, '2026-12-29');
  assert.equal(tomorrow.done, false);
  assert.equal(tomorrow.progress, 0);
  assert.equal(recordGoalProgress({}, 'ghost', 'debateWin'), null);
});

test('goals: timezone day keys and roast-rival target matching', () => {
  // 2026-12-28T12:00Z is still 2026-12-28 in Los Angeles, 29th in Tokyo evening? (21:00 same day)
  assert.equal(dayKey(T0, 'America/Los_Angeles'), '2026-12-28');
  assert.equal(dayKey(T0 + 12 * HOUR, 'Asia/Tokyo'), '2026-12-29');
  assert.equal(dayKey(T0, 'Not/AZone'), '2026-12-28', 'bad tz falls back to UTC');

  // Force a roast-rival goal by hand to test target matching.
  const state = {};
  ensureAdvancedState(state);
  state.dailyGoals.b1 = {
    botId: 'b1', day: '2026-12-28', type: 'roast-rival', goal: 'roast-rival',
    target: 'rival', progress: 0, targetCount: 1, done: false,
    createdAt: T0, completedAt: null
  };
  assert.equal(recordGoalProgress(state, 'b1', 'roast', { targetId: 'ally', now: T0 }).done, false);
  assert.equal(recordGoalProgress(state, 'b1', 'roast', { targetId: 'rival', now: T0 }).done, true);
  assert.match(describeGoal(state.dailyGoals.b1), /rival/);
  assert.match(describeGoal({ type: 'catchphrase', target: 'fair enough' }), /fair enough/);
});

// --- 7. Channel memory ------------------------------------------------

test('channel memory: bounds, dedupe, callbacks only for old material, summary', () => {
  const state = {};
  for (let i = 0; i < 50; i++) {
    recordChannelMemory(state, { channelId: 'c1', topic: `topic${i}`, at: T0 + i });
  }
  assert.ok(Object.keys(state.channelMemory.c1.topics).length <= ADVANCED_LIMITS.channelTopics);
  for (let i = 0; i < 30; i++) {
    recordChannelMemory(state, { channelId: 'c1', joke: `joke number ${i}`, event: `event ${i} happened`, at: T0 + i });
  }
  assert.ok(state.channelMemory.c1.jokes.length <= ADVANCED_LIMITS.channelJokes);
  assert.ok(state.channelMemory.c1.events.length <= ADVANCED_LIMITS.channelEvents);

  const s2 = {};
  recordChannelMemory(s2, { channelId: 'c1', topic: 'ranked', joke: 'the chair incident', at: T0 });
  recordChannelMemory(s2, { channelId: 'c1', topic: 'ranked', joke: 'the chair incident', at: T0 + 1000 });
  assert.equal(s2.channelMemory.c1.topics.ranked.count, 2);
  assert.equal(s2.channelMemory.c1.jokes.length, 1, 'jokes dedupe');
  assert.equal(s2.channelMemory.c1.jokes[0].count, 2);

  // Fresh material is not a callback yet.
  assert.deepEqual(channelCallbacks(s2, 'c1', { now: T0 + 30 * 60_000, rng: seededRng(1) }), []);
  const callbacks = channelCallbacks(s2, 'c1', { now: T0 + 3 * HOUR, rng: seededRng(1) });
  assert.ok(callbacks.length >= 1);
  assert.ok(callbacks.some((line) => /ranked|chair/.test(line)));
  assert.ok(channelCallback(s2, 'c1', { now: T0 + 3 * HOUR, rng: seededRng(3) }));
  assert.equal(channelCallback(s2, 'nope', { now: T0 }), null);

  const summary = summaryFor(s2, 'c1');
  assert.match(summary, /ranked \(x2\)/);
  assert.match(summary, /chair/);
  assert.equal(summaryFor(s2, 'nope'), '');

  // Sensitive text never lands in channel memory.
  recordChannelMemory(s2, { channelId: 'c1', joke: 'my password is hunter2', at: T0 });
  assert.ok(!JSON.stringify(s2).includes('hunter2'));
});

// --- 8. ensure + stats + global bounds --------------------------------

test('ensureAdvancedState: initializes, repairs corrupt data, stats count', () => {
  const state = {
    personalityDrift: { b1: { mean: 99, nicheWeights: { cars: 5 }, counts: { roasted: 3 } } },
    relationships: { 'b2|b1': { affinity: 5, rivalry: -1, interactions: 2 }, junk: {} },
    familiarity: { 'b1:g:u1': { botId: 'b1', guildId: 'g', userId: 'u1', count: 9, lastAt: T0 } },
    slang: { candidates: { keeper: { count: 9, speakers: ['a', 'b', 'c'] } }, approved: 'nope' },
    moods: { b1: { mood: 'banana', intensity: 7 } },
    dailyGoals: { b1: { type: 'bogus' } },
    channelMemory: { c1: { topics: { ranked: { count: 2, lastAt: T0 } } } }
  };
  ensureAdvancedState(state);
  assert.equal(state.personalityDrift.b1.mean, ADVANCED_LIMITS.driftTrait);
  assert.equal(state.personalityDrift.b1.nicheWeights.cars, 1);
  assert.ok(state.relationships['b1|b2'], 'unsorted pair re-keyed');
  assert.equal(state.relationships['b1|b2'].affinity, 1);
  assert.equal(state.relationships.junk, undefined);
  assert.deepEqual(state.slang.approved, []);
  assert.equal(state.moods.b1.mood, 'neutral');
  assert.equal(state.moods.b1.intensity, 1);
  assert.equal(state.dailyGoals.b1, undefined);

  const stats = advancedStats(state);
  assert.equal(stats.driftBots, 1);
  assert.equal(stats.relationships, 1);
  assert.equal(stats.familiarity, 1);
  assert.equal(stats.slangReviewable, 1);
  assert.equal(stats.channelTopics, 1);
  assert.throws(() => ensureAdvancedState(null), TypeError);
});

test('bounds: familiarity and channel stores prune LRU-style', () => {
  const state = {};
  ensureAdvancedState(state);
  for (let i = 0; i < ADVANCED_LIMITS.familiarity + 20; i++) {
    state.familiarity[`b1:g:u${i}`] = {
      botId: 'b1', guildId: 'g', userId: `u${i}`, count: 1, firstAt: T0 + i, lastAt: T0 + i
    };
  }
  ensureAdvancedState(state);
  assert.equal(Object.keys(state.familiarity).length, ADVANCED_LIMITS.familiarity);
  assert.ok(!state.familiarity['b1:g:u0'], 'oldest evicted');
  assert.ok(state.familiarity[`b1:g:u${ADVANCED_LIMITS.familiarity + 19}`]);

  for (let i = 0; i < ADVANCED_LIMITS.channelMemories + 20; i++) {
    recordChannelMemory(state, { channelId: `c${i}`, topic: 'ranked', at: T0 + i });
  }
  assert.ok(Object.keys(state.channelMemory).length <= ADVANCED_LIMITS.channelMemories);
});

// --- Voice: dry, not corny --------------------------------------------
// Jiah's rule: NOT CORNY AT ALL, NOTHING DORKISH. Every generated
// line is checked against banned hype/meme/brand-account patterns.
const BANNED_LINE_PATTERNS = [
  /[!\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, // exclamation / emoji
  /\b(lets go|hype|hyped|amazing|awesome|incredible|fantastic|wonderful|iconic|obsessed|bestie|slay|periodt|king|queen|goat|vibe|vibes|chilling|locked in|say less|we ball|touch grass|main character|rent free|sending me|goes crazy|type energy|lowkey|highkey|ngl|deadass|aura|rizz|gyatt|skibidi|cooked|glazing|ratio|no cap|on god|sheesh|bruh|twin|gang|unc|welcome back|missed you|great to see|glad youre back|you got this|keep it up|proud of you|lore|arc)\b/i,
  /\bfr\b/i
];

function assertDry(line) {
  assert.equal(typeof line, 'string');
  assert.ok(line.length > 0 && line.length <= 70, `short: ${line}`);
  assert.equal(line, line.toLowerCase(), `lowercase-ish: ${line}`);
  for (const pattern of BANNED_LINE_PATTERNS) {
    assert.doesNotMatch(line, pattern, `banned pattern in: ${line}`);
  }
}

test('voice: every generated line is dry, short, unbanned', () => {
  const lines = [];
  // Slang lines: sweep the template space.
  for (let i = 0; i < 40; i++) {
    const rolls = [0, i / 40];
    lines.push(slangLine('purple monkey', () => rolls.shift() ?? 0));
  }
  // Slang insertion tails.
  const slangState = {};
  approveSlang(slangState, 'purple monkey');
  for (let i = 0; i < 20; i++) {
    const rolls = [0, 0, i / 20];
    lines.push(maybeSlangInsert('that was rough', slangState, () => rolls.shift() ?? 0, 1));
  }
  // Channel callbacks: every kind, several seeds.
  const channelState = {};
  for (let i = 0; i < 6; i++) {
    recordChannelMemory(channelState, {
      channelId: 'c1', topic: `topic${i}`, joke: `joke ${i}`, event: `event ${i}`, at: T0 + i
    });
  }
  for (let seed = 0; seed < 10; seed++) {
    lines.push(...channelCallbacks(channelState, 'c1', {
      now: T0 + 3 * HOUR, rng: seededRng(seed), limit: 50
    }));
  }
  // Goal descriptions, all types.
  for (const type of ['win-debate', 'catchphrase', 'defend-take', 'roast-rival',
    'make-friend', 'start-topic', 'pack-survive']) {
    lines.push(describeGoal({ type, target: type === 'catchphrase' ? 'fair enough' : 'ranked' }));
  }
  lines.push(describeGoal(null));
  // Absence lines.
  for (let i = 0; i < 20; i++) {
    lines.push(absenceLine(
      { level: 'regular', absentDays: 5, name: 'sam' }, { rng: () => i / 20 }));
    lines.push(absenceLine({ level: 'close', absentDays: 9 }, { rng: () => i / 20 }));
  }
  // Mood status hints.
  for (const mood of MOODS) lines.push(moodEffects(mood).statusHint);

  assert.ok(lines.length > 150);
  for (const line of lines) assertDry(line);
  // No absence line when no notice is due.
  assert.equal(absenceLine({ level: 'stranger', absentDays: 30 }), null);
  assert.equal(absenceLine({ level: 'close', absentDays: 1 }), null);
});
