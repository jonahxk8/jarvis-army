// P2 deep identity + P4 relationship dimensions: every bot is a
// distinct individual (temperament/worldview/habits/dislikes/
// conflict/social/emotional/vocab/rhythm), consistent over long
// conversations, with stance/participation/reaction exports that
// influence generation — plus anti-generic-AI checks on styleLine.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHETYPE_IDS, OPINION_UPDATE_MAX_DELTA, TEMPERAMENT_AXES, WORLDVIEW_AXES,
  antiGenericCheck, cleanGenericLine, createPunchlineTracker,
  emotionalShiftFor, generationPlan, humorDecision, identityDistance,
  identityFor, normalizeIdentity, normalizePersonality, opinionUpdate,
  participationDecision, personalityFor, punchlineFingerprint, reactionFor,
  setPersonalityTrait, stanceFor, styleLine
} from '../src/personality.js';
import { readEmotion } from '../src/emotion.js';
import {
  ensureAdvancedState, forgetRelationship, punchlineSeen, recentPunchlines,
  recordBotInteraction, recordFamiliarity, recordPunchline,
  recordRelationshipEvent, relationshipBetween, relationshipProfile
} from '../src/advanced.js';
import {
  forgetPerson, personRelationshipProfile, recordPerson,
  recordRelationshipSignal
} from '../src/social.js';

const bot = (i, personality) => ({
  id: `b${i}`, label: `bot${i}`, ...(personality ? { personality } : {})
});
const archetypeBots = ARCHETYPE_IDS.map((a, i) => bot(i, { archetype: a }));

test('deep identity: full shape, seeded stable, dialects preserved', () => {
  for (const b of archetypeBots) {
    const p = personalityFor(b);
    const id = p.identity;
    assert.ok(id.temperament && id.communicationStyle && id.conflictStyle);
    assert.ok(id.familiarityPace && id.familiarityPreference.teasingGate >= 0);
    for (const axis of TEMPERAMENT_AXES) {
      assert.ok(id.temperamentAxes[axis] >= 0 && id.temperamentAxes[axis] <= 1, axis);
    }
    for (const axis of WORLDVIEW_AXES) {
      assert.ok(id.worldview[axis] >= -1 && id.worldview[axis] <= 1, axis);
    }
    assert.ok(id.interests.length >= 3 && id.dislikes.length >= 2);
    assert.ok(id.habits.length >= 2 && id.opinions.ranked !== undefined);
    assert.ok(id.socialPreferences.initiation >= 0);
    assert.ok(id.emotionalTendencies.baseline && id.emotionalTendencies.supportStyle);
    assert.equal(id.vocab.dialect, p.dialect);
    assert.ok(id.vocab.signatureWords.length >= 2);
    assert.ok(id.rhythm.pace && id.rhythm.doubleTextChance >= 0);
    assert.equal(id.humor.style, p.humor);
    // Stable across re-resolution (restart / long conversation).
    assert.deepEqual(personalityFor(b).identity, id);
    assert.deepEqual(identityFor(b), id);
  }
  // OVO / cuffem keep their identity cores.
  const ovo = identityFor(bot(1, { archetype: 'ovo' }));
  const cuffem = identityFor(bot(2, { archetype: 'cuffem' }));
  assert.equal(ovo.temperament, 'smooth');
  assert.ok(ovo.worldview.loyalty > 0.7);
  assert.equal(cuffem.temperament, 'chaotic');
  assert.ok(cuffem.temperamentAxes.volatility > 0.7);
});

test('anti-convergence: 20 seeded bots pairwise identity distance', () => {
  const profiles = Array.from({ length: 20 }, (_, i) => personalityFor(bot(i)));
  let min = 1;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < profiles.length; i++) {
    for (let j = i + 1; j < profiles.length; j++) {
      const d = identityDistance(profiles[i], profiles[j]);
      min = Math.min(min, d);
      sum += d;
      pairs++;
    }
  }
  assert.ok(sum / pairs > 0.35, `mean distance ${sum / pairs}`);
  assert.ok(min > 0.08, `min distance ${min} (same-archetype bots still differ)`);
  assert.equal(identityDistance(profiles[0], profiles[0]), 0);
});

test('stanceFor ranked: genuinely different stance/framing/line, consistent', () => {
  const profiles = Array.from({ length: 20 }, (_, i) => personalityFor(bot(i)));
  const stances = profiles.map((p) => stanceFor(p, 'what do you think about ranked?'));
  assert.ok(stances.some((s) => s.score > 0.3), 'some bots for ranked');
  assert.ok(stances.some((s) => s.score < -0.3), 'some bots against ranked');
  assert.ok(new Set(stances.map((s) => s.line)).size >= 12,
    `distinct lines: ${new Set(stances.map((s) => s.line)).size}`);
  assert.ok(new Set(stances.map((s) => s.framing)).size >= 4,
    `framings: ${[...new Set(stances.map((s) => s.framing))]}`);
  assert.ok(new Set(stances.map((s) => s.score)).size >= 15);
  // Same bot, rephrased / repeated over a long conversation: no flips.
  const p = profiles[0];
  const first = stanceFor(p, 'ranked');
  for (const q of ['what do you think about ranked?', 'ranked queue', 'elo', 'ranked']) {
    assert.equal(stanceFor(p, q).score, first.score, q);
    assert.equal(stanceFor(p, q).line, first.line, q);
  }
  // Worldview consistency across topics: competition-heavy bots like
  // both ranked and the gym more than comfort-heavy bots do.
  const degenerate = personalityFor(bot(3, { archetype: 'degenerate-gamer' }));
  const chill = personalityFor(bot(4, { archetype: 'chill' }));
  assert.ok(stanceFor(degenerate, 'ranked').score > stanceFor(chill, 'ranked').score + 0.5);
  assert.ok(stanceFor(degenerate, 'the gym').score > stanceFor(chill, 'the gym').score);
  assert.ok(stanceFor(chill, 'sleep schedules').score
    > stanceFor(degenerate, 'sleep schedules').score);
  // Unknown topics still get a stable, bot-specific stance.
  assert.equal(stanceFor(p, 'karaoke nights').score, stanceFor(p, 'karaoke nights').score);
  assert.equal(stanceFor(p, 'karaoke nights').known, false);
});

test('owner identity override preserved; bounded drift never rewrites core', () => {
  const stored = normalizePersonality({
    archetype: 'dry',
    identity: {
      temperament: 'playful', conflictStyle: 'de-escalates',
      worldview: { competition: 0.9 }, opinions: { ranked: -0.95 },
      habits: ['collects bottle caps'], axes: { patience: 0.11 }
    }
  });
  const p = personalityFor({ id: 'x', label: 'x', personality: stored });
  assert.equal(p.identity.temperament, 'playful');
  assert.equal(p.identity.conflictStyle, 'de-escalates');
  assert.equal(p.identity.worldview.competition, 0.9);
  assert.equal(p.identity.temperamentAxes.patience, 0.11);
  assert.deepEqual(p.identity.habits, ['collects bottle caps']);
  assert.equal(stanceFor(p, 'ranked').score, -0.95);
  // Archetype swap keeps the owner identity override.
  const swapped = setPersonalityTrait(
    { id: 'x', label: 'x', personality: stored }, 'archetype', 'hyper');
  assert.equal(swapped.ok, true);
  assert.equal(swapped.personality.identity.temperament, 'playful');
  // setPersonalityTrait can set identity fields directly.
  const set = setPersonalityTrait(bot(1), 'temperament', 'guarded');
  assert.equal(set.ok, true);
  assert.equal(identityFor({ ...bot(1), personality: set.personality }).temperament, 'guarded');
  assert.equal(setPersonalityTrait(bot(1), 'temperament', 'sparkly').ok, false);
  assert.deepEqual(normalizeIdentity({ temperament: 'nope', seed: 7 }), { seed: 7 });

  // Max drift: numeric axes move at most the identity bound,
  // categorical core + fingerprint + opinion signs hold.
  const base = personalityFor(bot(5, { archetype: 'chill' }));
  const drifted = personalityFor(bot(5, {
    archetype: 'chill',
    drift: { mean: 0.25, energy: 0.25, opinion: 0.25, slang: 0.25 }
  }));
  assert.equal(drifted.identity.temperament, base.identity.temperament);
  assert.equal(drifted.identity.conflictStyle, base.identity.conflictStyle);
  assert.equal(drifted.identity.coreFingerprint, base.identity.coreFingerprint);
  for (const axis of TEMPERAMENT_AXES) {
    assert.ok(Math.abs(drifted.identity.temperamentAxes[axis]
      - base.identity.temperamentAxes[axis]) <= 0.101, axis);
  }
  assert.equal(Math.sign(stanceFor(drifted, 'ranked').score),
    Math.sign(stanceFor(base, 'ranked').score));
});

test('participationDecision: quiet silent, talkative yields, distress gates', () => {
  const quiet = personalityFor(bot(1, { archetype: 'quiet-observer' }));
  const hyper = personalityFor(bot(2, { archetype: 'hyper' }));
  const dry = personalityFor(bot(3, { archetype: 'dry' }));
  const wholesome = personalityFor(bot(4, { archetype: 'wholesome-real' }));
  const undirected = (p) => participationDecision(p, { seed: 'same' });
  assert.ok(undirected(quiet).probability < 0.3, undirected(quiet).probability);
  assert.ok(undirected(dry).probability < undirected(hyper).probability - 0.3);
  assert.ok(undirected(hyper).probability > 0.6);
  // Talkative still yields in a crowd; nobody is at 100%.
  const crowded = participationDecision(hyper, { otherBotsSpoke: 5, seed: 'same' });
  assert.ok(crowded.probability < undirected(hyper).probability - 0.25);
  assert.ok(crowded.factors.crowdYield < 0);
  assert.ok(participationDecision(hyper, { directedAtBot: true, seed: 'x' }).probability <= 0.95);
  // Directed questions pull quiet bots in.
  assert.ok(participationDecision(quiet,
    { directedAtBot: true, isQuestion: true, seed: 'x' }).probability > 0.55);
  // Topic interest + relationship pull a bot in.
  const rankedBot = personalityFor(bot(5, { archetype: 'degenerate-gamer' }));
  assert.ok(participationDecision(rankedBot, { topic: 'ranked', seed: 'x' }).probability
    > participationDecision(rankedBot, { topic: 'homework', seed: 'x' }).probability);
  assert.ok(participationDecision(quiet,
    { relationship: { closeness: 0.9 }, seed: 'x' }).probability
    > undirected(quiet).probability);
  // Genuine distress: warm bot steps up, roast bot is capped.
  const distress = readEmotion('im serious, that actually hurt, leave me alone');
  const mean = personalityFor(bot(6, { archetype: 'instigator' }));
  assert.ok(participationDecision(mean,
    { topic: 'ranked', emotion: distress, relationship: { closeness: 0.1 }, seed: 'x' })
    .probability <= 0.35);
  assert.ok(participationDecision(wholesome,
    { emotion: distress, seed: 'x' }).probability
    > participationDecision(mean, { emotion: distress, seed: 'x' }).probability);
  const decision = undirected(quiet);
  assert.equal(typeof decision.speak, 'boolean');
  assert.ok(decision.reason.length > 0);
});

test('reactionFor: same user, different bots; same bot, different users', () => {
  const playful = readEmotion('youre trash lol run it back', { closeness: 0.9, banter: true });
  const close = { closeness: 0.9, runningJokes: ['ping incident'] };
  const reactions = archetypeBots.map((b) => reactionFor(b, {
    emotion: playful, relationship: close, userId: 'u1'
  }));
  assert.ok(new Set(reactions.map((r) => r.line)).size >= 8,
    reactions.map((r) => r.line).join(' | '));
  assert.ok(new Set(reactions.map((r) => r.kind)).size >= 2);
  // Same bot, close friend vs stranger: teasing gate + callback.
  const meanGirl = bot(3, { archetype: 'mean-girl' });
  const friend = reactionFor(meanGirl, { emotion: playful, relationship: close, userId: 'u1' });
  const stranger = reactionFor(meanGirl, {
    emotion: playful, relationship: { closeness: 0.05 }, userId: 'u2'
  });
  assert.equal(friend.teasing, true);
  assert.equal(friend.callback, 'ping incident');
  assert.equal(stranger.teasing, false);
  assert.equal(stranger.callback, null);
  assert.notEqual(friend.line, stranger.line);
  assert.ok(friend.slangLevel > stranger.slangLevel);
  // Genuine distress: nobody teases, whatever the relationship.
  const distress = readEmotion('im serious, that actually hurt, please stop');
  for (const b of archetypeBots) {
    const r = reactionFor(b, { emotion: distress, relationship: close, userId: 'u1' });
    assert.equal(r.teasing, false, b.personality.archetype);
    assert.ok(['check-in', 'comfort', 'back-off'].includes(r.kind), r.kind);
  }
  // Emotional variation is bounded and core-intact.
  const shift = emotionalShiftFor(meanGirl, playful);
  assert.equal(shift.coreIntact, true);
  assert.ok(Math.abs(shift.meanDelta) <= 0.15 && Math.abs(shift.energyDelta) <= 0.15);
  assert.equal(emotionalShiftFor(meanGirl, distress).meanDelta <= 0, true);
  assert.equal(shift.coreFingerprint, identityFor(meanGirl).coreFingerprint);
});

test('differentiation: >=12 bots, identical conversation, metric above threshold', () => {
  const script = [
    { topic: 'ranked', emotion: readEmotion('youre trash lol run it back'),
      relationship: { closeness: 0.85, runningJokes: ['ping incident'] }, userId: 'u1' },
    { topic: 'the gym', emotion: readEmotion('lets gooo we won'),
      relationship: { closeness: 0.2 }, userId: 'u1' },
    { topic: 'mornings', emotion: readEmotion('im serious that hurt, leave me alone'),
      relationship: { closeness: 0.2 }, userId: 'u1' },
    { text: 'yo', relationship: { closeness: 0.3 }, userId: 'u1' },
    { text: 'yo what do you think', directedAtBot: true, isQuestion: true,
      relationship: { closeness: 0.3 }, userId: 'u1' },
    { text: 'yo', otherBotsSpoke: 4, relationship: { closeness: 0.3 }, userId: 'u1' }
  ];
  const outputs = archetypeBots.map((b) => {
    const profile = personalityFor(b);
    return script.map((ctx) => {
      const plan = generationPlan(profile, { ...ctx, seed: 'identical' });
      return {
        stance: plan.stance?.score ?? 0, framing: plan.stance?.framing ?? '',
        line: plan.stance?.line ?? '', probability: plan.participation.probability,
        kind: plan.reaction.kind, reactionLine: plan.reaction.line,
        length: plan.style.length, slang: plan.style.slang
      };
    });
  });
  // Pairwise distance over stance/length/slang/participation/reaction.
  const distance = (a, b) => {
    let numeric = 0;
    let categorical = 0;
    for (let i = 0; i < a.length; i++) {
      numeric += Math.abs(a[i].stance - b[i].stance) / 2
        + Math.abs(a[i].probability - b[i].probability)
        + Math.abs(a[i].slang - b[i].slang);
      categorical += (a[i].kind !== b[i].kind) + (a[i].line !== b[i].line)
        + (a[i].reactionLine !== b[i].reactionLine)
        + (a[i].length !== b[i].length) + (a[i].framing !== b[i].framing);
    }
    return (numeric / (a.length * 3)) * 0.6 + (categorical / (a.length * 5)) * 0.4;
  };
  let min = 1;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < outputs.length; i++) {
    for (let j = i + 1; j < outputs.length; j++) {
      const d = distance(outputs[i], outputs[j]);
      min = Math.min(min, d);
      sum += d;
      pairs++;
    }
  }
  assert.ok(outputs.length >= 12);
  assert.ok(sum / pairs > 0.3, `mean differentiation ${sum / pairs}`);
  assert.ok(min > 0.12, `min differentiation ${min}`);
});

test('same bot across a long conversation stays itself', () => {
  const b = bot(7, { archetype: 'anime-nerd' });
  const before = personalityFor(b);
  const topics = ['ranked', 'the gym', 'mornings', 'anime', 'ranked',
    'group projects', 'ranked', 'sleep schedules'];
  const rankedScores = topics.filter((t) => t === 'ranked')
    .map((t) => stanceFor(b, t).score);
  assert.ok(rankedScores.every((s) => s === rankedScores[0]));
  for (const topic of topics) generationPlan(b, { topic, seed: topic, userId: 'u1' });
  const after = personalityFor(b);
  assert.deepEqual(after.identity, before.identity);
  assert.equal(after.identity.coreFingerprint, before.identity.coreFingerprint);
});

test('anti-generic-AI: styleLine strips support tone, self-explaining, punctuation spam', () => {
  const chill = personalityFor(bot(1, { archetype: 'chill' }));
  const generic = 'Great question! As an AI, I understand your frustration!!! '
    + 'Furthermore, let me know if you need anything else; delve into it — really — truly. '
    + 'Hope this helps!';
  const check = antiGenericCheck(generic);
  assert.equal(check.ok, false);
  assert.ok(check.issues.includes('as-an-ai'));
  assert.ok(check.issues.includes('punctuation-overuse'));
  const styled = styleLine(generic, chill, { rng: () => 0.99 });
  assert.equal(antiGenericCheck(styled).ok, true, styled);
  assert.doesNotMatch(styled, /great question|as an ai|furthermore|let me know|hope this helps|delve|;/i);
  assert.ok((styled.match(/!/g) ?? []).length <= 1, styled);
  // Customer-support + self-explaining shapes.
  for (const line of [
    'Thank you for reaching out! Sorry for the inconvenience, I am happy to help.',
    'The reason I said that is because ranked is cooked, to be clear.',
    'I just wanted to say that its important to note that mornings are rough....'
  ]) {
    const out = styleLine(line, chill, { rng: () => 0.99 });
    assert.equal(antiGenericCheck(out).ok, true, `${line} -> ${out}`);
  }
  assert.equal(cleanGenericLine('utilize this in order to win'), 'use this to win');
  assert.equal(antiGenericCheck('ranked is cooked, queue anyway').ok, true);
  // Every archetype stance/reaction line passes the check.
  for (const b of archetypeBots) {
    assert.equal(antiGenericCheck(stanceFor(b, 'ranked').line).ok, true);
    assert.equal(antiGenericCheck(reactionFor(b, {
      emotion: 'happy', relationship: { closeness: 0.5 }, userId: 'u1'
    }).line).ok, true);
  }
});

test('relationship dimensions: per-bot state, bounded, forget-me wipes', () => {
  const state = {};
  const t0 = Date.UTC(2026, 11, 1, 12);
  const day = 86400000;
  for (let d = 0; d < 10; d++) {
    recordFamiliarity(state, {
      botId: 'b1', guildId: 'g', userId: 'u1', name: 'sam',
      topic: 'ranked', at: t0 + d * day
    });
    recordRelationshipEvent(state, {
      botId: 'b1', guildId: 'g', userId: 'u1', kind: 'laughed', at: t0 + d * day
    });
    recordRelationshipEvent(state, {
      botId: 'b1', guildId: 'g', userId: 'u1', kind: 'shared-experience', at: t0 + d * day
    });
  }
  recordRelationshipEvent(state, {
    botId: 'b1', guildId: 'g', userId: 'u1', kind: 'running-joke',
    joke: 'ping incident', at: t0
  });
  recordRelationshipEvent(state, {
    botId: 'b1', guildId: 'g', userId: 'u1', kind: 'shared-interest',
    interest: 'ranked', at: t0
  });
  // A different bot barely knows the same user: relationships are per-bot.
  recordRelationshipEvent(state, {
    botId: 'b2', guildId: 'g', userId: 'u1', kind: 'disagreement', at: t0
  });
  const botProfile = personalityFor(bot(1, { archetype: 'degenerate-gamer' }));
  const close = relationshipProfile(state, {
    botId: 'b1', guildId: 'g', userId: 'u1', now: t0 + 10 * day, botProfile
  });
  const distant = relationshipProfile(state, {
    botId: 'b2', guildId: 'g', userId: 'u1', now: t0 + 10 * day, botProfile
  });
  for (const dim of Object.values(close.dimensions)) {
    assert.ok(dim >= 0 && dim <= 1);
  }
  assert.ok(close.closeness > distant.closeness + 0.3);
  assert.ok(close.dimensions.trust > distant.dimensions.trust);
  assert.ok(close.dimensions.humorCompatibility > 0.6);
  assert.ok(close.dimensions.sharedExperiences > 0.7);
  assert.ok(close.sharedInterestList.includes('ranked'));
  assert.deepEqual(close.runningJokes, ['ping incident']);
  assert.equal(close.counts.activeDays, 10);
  assert.ok(close.tone.teasing > distant.tone.teasing);
  // Bounded: joke/interest lists cap, sensitive text refused.
  for (let i = 0; i < 12; i++) {
    recordRelationshipEvent(state, {
      botId: 'b1', guildId: 'g', userId: 'u1', kind: 'running-joke',
      joke: `joke ${i}`, at: t0 + i
    });
  }
  recordRelationshipEvent(state, {
    botId: 'b1', guildId: 'g', userId: 'u1', kind: 'running-joke',
    joke: 'my password is hunter2', at: t0
  });
  const bounded = relationshipProfile(state, {
    botId: 'b1', guildId: 'g', userId: 'u1', now: t0 + 10 * day
  });
  assert.ok(bounded.runningJokeList.length <= 5);
  assert.equal(JSON.stringify(state).includes('hunter2'), false);
  // Survives state repair; forget-me removes every dimension.
  ensureAdvancedState(state, { now: t0 + 10 * day });
  assert.ok(relationshipProfile(state,
    { botId: 'b1', guildId: 'g', userId: 'u1', now: t0 }).closeness > 0.3);
  assert.equal(forgetRelationship(state, { userId: 'u1' }), 2);
  assert.equal(relationshipProfile(state,
    { botId: 'b1', guildId: 'g', userId: 'u1', now: t0 }).closeness < 0.2, true);
});

test('relationship dimensions: social person record + bot-bot inside jokes', () => {
  const people = {};
  const t0 = Date.UTC(2026, 11, 1, 12);
  for (let i = 0; i < 15; i++) {
    recordPerson(people, {
      guildId: 'g', userId: 'u1', name: 'sam',
      text: 'i love ranked', at: t0 + i * 3600000
    });
  }
  recordRelationshipSignal(people, {
    guildId: 'g', userId: 'u1', kind: 'laughed', at: t0
  });
  recordRelationshipSignal(people, {
    guildId: 'g', userId: 'u1', kind: 'running-joke', joke: 'ping incident', at: t0
  });
  recordRelationshipSignal(people, {
    guildId: 'g', userId: 'u1', kind: 'disagreement', at: t0
  });
  const botProfile = personalityFor(bot(1, { archetype: 'degenerate-gamer' }));
  const profile = personRelationshipProfile(people['g:u1'],
    { botProfile, now: t0 + 86400000 });
  assert.ok(profile.dimensions.familiarity > 0.3);
  assert.ok(profile.dimensions.sharedInterests > 0);
  assert.ok(profile.dimensions.disagreements > 0);
  assert.equal(profile.runningJokeList[0].value, 'ping incident');
  assert.ok(profile.closeness > 0.25);
  assert.equal(forgetPerson(people, 'g', 'u1'), true);
  assert.equal(people['g:u1'], undefined);

  // Bot-bot: inside jokes + rivalry/alliance dimensions persist.
  const state = {};
  recordBotInteraction(state, 'b1', 'b2', 'inside-joke',
    { joke: 'the ping incident', at: t0 });
  recordBotInteraction(state, 'b1', 'b2', 'laughed-together', { at: t0 });
  recordBotInteraction(state, 'b1', 'b3', 'disagreed', { at: t0 });
  const allies = relationshipBetween(state, 'b2', 'b1');
  assert.equal(allies.insideJokes[0].value, 'the ping incident');
  assert.ok(allies.affinity > 0);
  assert.ok(relationshipBetween(state, 'b1', 'b3').rivalry > 0);
  ensureAdvancedState(state, { now: t0 });
  assert.equal(relationshipBetween(state, 'b1', 'b2').insideJokes.length, 1);
});

test('opinionUpdate: convincing reasoning only, bounded, recorded', () => {
  const dry = bot(1, { archetype: 'dry' });
  const before = stanceFor(dry, 'ranked').score;
  // Weak argument: no random disagreement, nothing recorded.
  const weak = opinionUpdate(dry, 'ranked',
    { reasonStrength: 0.3, direction: 1, reason: 'trust me', at: 1 });
  assert.equal(weak.ok, true);
  assert.equal(weak.changed, false);
  assert.equal(weak.newScore, before);
  assert.equal(weak.recorded, null);
  // Strong, evidenced counter-argument: bounded step, recorded,
  // persisted opinion actually moves the stance.
  const strong = opinionUpdate(dry, 'ranked', {
    reasonStrength: 1, evidenceQuality: 1, sourceTrust: 1,
    direction: 1, reason: 'vod review shows queue quality up', at: 2
  });
  assert.equal(strong.changed, true);
  assert.ok(strong.delta > 0 && strong.delta <= OPINION_UPDATE_MAX_DELTA);
  assert.equal(strong.recorded.from, before);
  assert.equal(strong.recorded.to, strong.newScore);
  assert.equal(stanceFor({ ...dry, personality: strong.personality }, 'ranked').score,
    strong.newScore);
  assert.equal(strong.personality.identity.opinionHistory.length, 1);
  // Stubborn bots move less than easygoing ones on the same argument.
  const chill = bot(2, { archetype: 'chill' });
  const chillUpdate = opinionUpdate(chill, 'ranked', {
    reasonStrength: 1, evidenceQuality: 1, sourceTrust: 1, direction: 1, at: 2
  });
  assert.ok(chillUpdate.delta >= strong.delta);
  // Excess agreement: reinforcing argument barely moves the score.
  const agree = opinionUpdate(chill, 'ranked',
    { reasonStrength: 1, direction: -1, at: 3 });
  assert.ok(Math.abs(agree.delta) <= 0.03, agree.delta);
  // Invalid input is a clean failure, history is capped/sanitized.
  assert.equal(opinionUpdate(dry, 'ranked', { direction: 1 }).ok, false);
  const normalized = normalizeIdentity({
    opinionHistory: Array.from({ length: 30 }, (_, i) => ({
      topic: 'ranked', from: 0, to: 0.1, reason: 'x', at: i
    }))
  });
  assert.equal(normalized.opinionHistory.length, 20);
});

test('humor: relationship/atmosphere/timing gates, no repeated punchlines', () => {
  const meanGirl = bot(3, { archetype: 'mean-girl' });
  const close = { closeness: 0.9, dimensions: { humorCompatibility: 0.9 } };
  const playful = readEmotion('youre trash lol run it back',
    { closeness: 0.9, banter: true });
  const tracker = createPunchlineTracker();
  const first = reactionFor(meanGirl,
    { emotion: playful, relationship: close, userId: 'u1', punchlineTracker: tracker });
  tracker.record(meanGirl, first.line);
  const second = reactionFor(meanGirl,
    { emotion: playful, relationship: close, userId: 'u1', punchlineTracker: tracker });
  assert.notEqual(second.line, first.line);
  assert.equal(tracker.has(meanGirl, second.line), false);
  assert.equal(tracker.has(bot(9), first.line), false, 'punchlines are per-bot');
  assert.deepEqual(punchlineFingerprint('Thats a throw, diff!'),
    punchlineFingerprint('thats a throw diff'));
  // Atmosphere blocks humor outright; timing suppresses it.
  const distress = readEmotion('im serious, that actually hurt, please stop');
  const blocked = humorDecision(meanGirl, { emotion: distress, relationship: close });
  assert.equal(blocked.useHumor, false);
  assert.equal(blocked.blocked, 'atmosphere');
  const fresh = humorDecision(meanGirl,
    { emotion: 'happy', relationship: close, seed: 's' });
  const tooSoon = humorDecision(meanGirl,
    { emotion: 'happy', relationship: close, msSinceHumor: 5000, seed: 's' });
  assert.ok(tooSoon.probability < fresh.probability * 0.5);
  // Repeated candidate punchline is hard-blocked.
  const repeat = humorDecision(meanGirl, {
    emotion: 'happy', relationship: close,
    candidateLine: first.line, punchlineTracker: tracker
  });
  assert.equal(repeat.repeatBlocked, true);
  assert.equal(repeat.useHumor, false);
  // Strangers get less teasing humor than close, compatible friends.
  const stranger = humorDecision(meanGirl, {
    emotion: 'happy', seed: 's',
    relationship: { closeness: 0.05, dimensions: { humorCompatibility: 0.3 } }
  });
  assert.ok(fresh.probability > stranger.probability);
  assert.equal(stranger.teasing, false);
  // Persistent per-bot fingerprints in advanced state.
  const state = {};
  recordPunchline(state, 'zo', 'thats a throw, diff', 1000);
  assert.equal(punchlineSeen(state, 'zo', 'thats a throw diff!'), true);
  assert.equal(punchlineSeen(state, 'cash', 'thats a throw, diff'), false);
  ensureAdvancedState(state, { now: 2000 });
  assert.equal(recentPunchlines(state, 'zo').length, 1);
  assert.equal(JSON.stringify(state.punchlines).includes('throw'), false,
    'fingerprints only, no raw lines');
});

test('relationship intelligence: per bot x user, no transfer, gradual only', () => {
  const state = {};
  const t0 = Date.UTC(2026, 11, 1, 12);
  const cashBefore = relationshipProfile(state,
    { botId: 'cash', guildId: 'g', userId: 'sam', now: t0 });
  const zoBefore = relationshipProfile(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', now: t0 });
  // One event: small gradual step, never a jump.
  recordRelationshipEvent(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', kind: 'laughed', at: t0 });
  const zoAfterOne = relationshipProfile(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', now: t0 });
  assert.ok(zoAfterOne.closeness - zoBefore.closeness < 0.06,
    zoAfterOne.closeness - zoBefore.closeness);
  assert.ok(Math.abs(zoAfterOne.dimensions.trust - zoBefore.dimensions.trust) < 0.08);
  // Even a huge weight is clamped to one gradual step.
  recordRelationshipEvent(state, {
    botId: 'zo', guildId: 'g', userId: 'sam', kind: 'positive',
    weight: 100, at: t0
  });
  const zoAfterWeight = relationshipProfile(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', now: t0 });
  assert.ok(zoAfterWeight.closeness - zoAfterOne.closeness < 0.06);
  // Many events build zo's relationship; cash's is byte-identical.
  for (let i = 0; i < 30; i++) {
    recordFamiliarity(state,
      { botId: 'zo', guildId: 'g', userId: 'sam', name: 'sam', at: t0 + i * 86400000 });
    recordRelationshipEvent(state,
      { botId: 'zo', guildId: 'g', userId: 'sam', kind: 'positive', at: t0 + i });
  }
  const zoClose = relationshipProfile(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', now: t0 + 30 * 86400000 });
  assert.ok(zoClose.closeness > zoBefore.closeness + 0.25);
  assert.deepEqual(relationshipProfile(state,
    { botId: 'cash', guildId: 'g', userId: 'sam', now: t0 }), cashBefore);
  // One disagreement does not crater an established relationship.
  recordRelationshipEvent(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', kind: 'argument', at: t0 });
  const zoAfterFight = relationshipProfile(state,
    { botId: 'zo', guildId: 'g', userId: 'sam', now: t0 + 30 * 86400000 });
  assert.ok(zoClose.dimensions.trust - zoAfterFight.dimensions.trust < 0.08);

  // Social layer: botId-scoped signals never leak between bots.
  const people = {};
  recordPerson(people,
    { guildId: 'g', userId: 'sam', name: 'sam', text: 'yo', at: t0 });
  const cashSocialBefore = personRelationshipProfile(people['g:sam'],
    { botId: 'cash', now: t0 });
  for (let i = 0; i < 10; i++) {
    recordRelationshipSignal(people,
      { guildId: 'g', userId: 'sam', botId: 'zo', kind: 'laughed', at: t0 });
  }
  assert.ok(personRelationshipProfile(people['g:sam'], { botId: 'zo', now: t0 })
    .closeness > cashSocialBefore.closeness);
  assert.deepEqual(personRelationshipProfile(people['g:sam'],
    { botId: 'cash', now: t0 }), cashSocialBefore);
});
