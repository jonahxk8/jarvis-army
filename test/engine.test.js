// Local AI engine — perception, reference resolution, candidate
// generation/ranking, personality-divergent replies, bounded
// learning, open loops, retention gates, forget-me, and the
// anti-corny sweep over generated samples.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureEngineState, normalizeSlang, perceiveMessage, resolveReferences,
  updateDialogueState, generateCandidates, rankCandidates, generateReply,
  recordEngineOutcome, learningWeight, recordOpenLoop, resumeOpenLoop,
  closeOpenLoop, markOpenLoopResumed, retentionDecision,
  forgetEngineUser, engineStats
} from '../src/engine.js';
import { seededRng } from '../src/util.js';

const bot = (archetype) => ({
  id: `bot-${archetype}`, label: archetype, personality: { archetype }
});

// --- slang + perception ------------------------------------------------

test('normalizeSlang expands slang/abbreviations and records them', () => {
  const out = normalizeSlang('wyd ngl thats sooo cooked 💀');
  assert.match(out.text, /what are you doing/);
  assert.match(out.text, /not gonna lie/);
  assert.match(out.text, /\bso\b/);
  assert.ok(out.tokens.includes('doing'));
  const froms = out.expansions.map((e) => e.from);
  for (const slang of ['wyd', 'ngl', 'cooked']) {
    assert.ok(froms.includes(slang), `expansion for ${slang}`);
  }
  assert.deepEqual(normalizeSlang('').tokens, []);
});

test('perceiveMessage reads intent, topic, entities, niche, stance', () => {
  const p = perceiveMessage(
    'what do you think about pineapple pizza, sam said Valorant ranked is rigged');
  assert.equal(p.intent, 'opinion');
  assert.equal(p.category, 'opinion');
  assert.equal(p.questionType, 'opinion');
  assert.equal(p.topic, 'pineapple pizza');
  assert.ok(p.entities.some((e) => e.text === 'Valorant'));
  assert.equal(p.niche, 'gaming');
  assert.ok(p.keywords.includes('pineapple'));
  assert.equal(p.negated, false);
  assert.equal(p.support, false);
});

test('perceiveMessage catches negation, dislike stance, mentions, quotes', () => {
  const dislike = perceiveMessage('i dont like pineapple pizza');
  assert.equal(dislike.category, 'dislikeReact');
  assert.equal(dislike.negated, true);
  assert.equal(dislike.stance, 'against');
  assert.equal(dislike.topic, 'pineapple pizza');

  const mention = perceiveMessage('<@123> said "pineapple pizza" is elite');
  assert.ok(mention.entities.some(
    (e) => e.type === 'mention' && e.id === '123'));
  assert.ok(mention.entities.some(
    (e) => e.type === 'quote' && e.text === 'pineapple pizza'));
});

test('perceiveMessage flags slang density and support/venting', () => {
  const slangy = perceiveMessage('ngl ranked is cooked fr');
  assert.ok(slangy.slang.found.includes('ngl'));
  assert.ok(slangy.slang.density > 0);
  assert.equal(slangy.niche, 'gaming');

  const vent = perceiveMessage('i need to vent, everything sucks, im so done');
  assert.equal(vent.support, true);
  assert.equal(vent.intent, 'support');
  assert.equal(vent.sentiment.mood, 'venting');
});

// --- reference resolution ------------------------------------------------

test('resolveReferences handles it/that against context', () => {
  const resolved = resolveReferences(
    perceiveMessage('is it actually good?'),
    [{ speaker: 'sam', text: 'pineapple pizza is elite' }]);
  assert.equal(resolved.resolvedTopic, 'pineapple pizza');
  assert.equal(resolved.topic, 'pineapple pizza');
  assert.equal(resolved.referenceText, 'pineapple pizza');
});

test('resolveReferences handles yeah same, what about X, the other one', () => {
  const dialogue = {
    topic: 'sushi',
    entities: [{ text: 'sushi', type: 'topic' }, { text: 'ramen', type: 'topic' }],
    points: [{ text: 'ramen is better', stance: 'for', topic: 'ramen' }]
  };
  const same = resolveReferences(perceiveMessage('yeah same'), dialogue);
  assert.equal(same.resolvedTopic, 'sushi');
  assert.equal(same.ellipsis, true);

  const shift = resolveReferences(perceiveMessage('what about ramen'), dialogue);
  assert.equal(shift.resolvedTopic, 'ramen');

  const other = resolveReferences(perceiveMessage('the other one'), dialogue);
  assert.equal(other.resolvedTopic, 'ramen');
});

// --- dialogue state --------------------------------------------------------

test('updateDialogueState persists bounded thread state', () => {
  const state = {};
  const thread = updateDialogueState(state, {
    guildId: 'g1', channelId: 'c1', userId: 'u1', botId: 'b1',
    speaker: 'u1', text: 'pineapple pizza is elite',
    perception: perceiveMessage('pineapple pizza is elite'), now: 1000
  });
  assert.equal(thread.topic, 'pineapple pizza');
  assert.equal(thread.turns, 1);
  assert.equal(thread.lastSpeaker, 'u1');
  assert.equal(thread.points.length, 1);
  assert.equal(state.engine.dialogue.threads['g1:c1:u1'], thread);

  for (let i = 0; i < 10; i++) {
    updateDialogueState(state, {
      guildId: 'g1', channelId: 'c1', userId: 'u1',
      text: `is sushi good ${i}?`,
      perception: perceiveMessage('is sushi good?'), now: 2000 + i
    });
  }
  assert.ok(thread.openQuestions.length <= 5);
  for (let i = 0; i < 12; i++) {
    updateDialogueState(state, {
      guildId: 'g1', channelId: 'c1', userId: 'u1',
      text: 'sushi is elite',
      perception: perceiveMessage('sushi is elite'), now: 3000 + i
    });
  }
  assert.ok(thread.points.length <= 8);
  assert.ok(thread.entities.length <= 12);
});

test('dialogue threads are capped', () => {
  const state = {};
  for (let i = 0; i < 320; i++) {
    updateDialogueState(state, {
      guildId: 'g1', channelId: 'c1', userId: `u${i}`,
      text: 'sushi is elite',
      perception: perceiveMessage('sushi is elite'), now: 1000 + i
    });
  }
  assert.ok(Object.keys(state.engine.dialogue.threads).length <= 300);
});

test('ensureEngineState repairs corrupt state', () => {
  const state = {
    engine: { dialogue: { threads: { x: 'junk' } }, learning: 'no', openLoops: 'no' }
  };
  const engine = ensureEngineState(state);
  assert.equal(typeof engine.dialogue.threads.x, 'object');
  assert.deepEqual(engine.learning.channels, {});
  assert.deepEqual(engine.openLoops, []);
  assert.deepEqual(ensureEngineState({}).openLoops, []);
});

// --- candidates + ranking ----------------------------------------------------

test('generateCandidates mixes retrieval, template, followup, personality', () => {
  const candidates = generateCandidates({
    bot: bot('instigator'),
    text: 'what do you think about pineapple pizza',
    rng: seededRng(2)
  });
  const sources = new Set(candidates.map((c) => c.source));
  for (const source of ['retrieval', 'template', 'followup', 'personality']) {
    assert.ok(sources.has(source), `source ${source}`);
  }
  for (const c of candidates) {
    assert.ok(c.text && c.style && c.category && Array.isArray(c.parts));
  }
  assert.ok(candidates.some((c) => c.text.toLowerCase().includes('pineapple pizza')));
});

test('generateCandidates references entities, niche and owner trends', () => {
  const entityCands = generateCandidates({
    bot: bot('dry'), text: 'sam said Valorant ranked is rigged, thoughts?',
    rng: seededRng(3)
  });
  assert.ok(entityCands.some((c) => c.source === 'entity'
    && c.text.includes('Valorant')));
  assert.ok(entityCands.some((c) => c.source === 'niche'));

  const trendCands = generateCandidates({
    bot: bot('chill'), text: 'pineapple pizza discourse again',
    ownerTrends: ['pineapple pizza'], rng: seededRng(3)
  });
  assert.ok(trendCands.some((c) => c.source === 'trend'));
});

test('support/venting candidates are support-only, no roast or debate', () => {
  for (const archetype of ['mean-girl', 'instigator', 'degenerate-gamer']) {
    const candidates = generateCandidates({
      bot: bot(archetype), vibe: 'chaotic',
      text: 'i need to vent, everything sucks and im so done',
      rng: seededRng(archetype)
    });
    assert.ok(candidates.length > 0);
    for (const c of candidates) {
      assert.equal(c.style, 'support', `${archetype}: ${c.text}`);
      assert.ok(!/roast|brutal|mean/i.test(c.category), c.category);
    }
  }
});

test('rankCandidates puts relevant over generic, with breakdown', () => {
  const candidates = [
    { text: 'real', style: 'reaction', category: 'statement', source: 'retrieval', parts: ['real'] },
    {
      text: 'pineapple pizza is mid at best, defend that take?',
      style: 'take', category: 'opinion', source: 'template',
      parts: ['pineapple pizza is mid at best, defend that take?']
    }
  ];
  const ranked = rankCandidates(candidates, {
    bot: bot('dry'), text: 'what do you think about pineapple pizza'
  });
  assert.match(ranked[0].text, /pineapple pizza/);
  assert.ok(ranked[0].score > ranked[1].score);
  assert.deepEqual(Object.keys(ranked[0].scoreBreakdown).sort(),
    ['continuity', 'humorMean', 'learning', 'novelty', 'opening',
      'personality', 'relevance']);
  assert.equal(candidates[0].score, undefined, 'input not mutated');
});

test('rankCandidates penalizes repeats and is deterministic with rng', () => {
  const candidates = [
    {
      text: 'pineapple pizza is mid at best', style: 'take',
      category: 'opinion', source: 'template',
      parts: ['pineapple pizza is mid at best']
    },
    {
      text: 'who put you on pineapple pizza?', style: 'question',
      category: 'questionBack', source: 'followup',
      parts: ['who put you on pineapple pizza?']
    }
  ];
  const ctx = {
    bot: bot('chill'), text: 'what do you think about pineapple pizza',
    recentLines: ['pineapple pizza is mid at best']
  };
  const ranked = rankCandidates(candidates, ctx);
  assert.match(ranked[0].text, /who put you on/);
  assert.ok(ranked[1].scoreBreakdown.novelty < 0.2);

  const a = rankCandidates(candidates, { ...ctx, rng: seededRng(9) });
  const b = rankCandidates(candidates, { ...ctx, rng: seededRng(9) });
  assert.deepEqual(a.map((c) => c.text), b.map((c) => c.text));
});

// --- generateReply -------------------------------------------------------------

test('generateReply references the exact topic and differs by personality', () => {
  const replies = {};
  for (const archetype of ['dry', 'mean-girl', 'wholesome-real', 'hyper']) {
    const reply = generateReply({
      bot: bot(archetype),
      text: 'what do you think about pineapple pizza',
      rng: seededRng('same-seed')
    });
    replies[archetype] = reply.text;
    assert.ok(reply.text.toLowerCase().includes('pineapple pizza'),
      `${archetype}: ${reply.text}`);
    assert.ok(reply.scoreBreakdown && reply.perception && reply.parts.length);
  }
  assert.notEqual(replies.dry, replies['mean-girl']);
  assert.ok(new Set(Object.values(replies)).size >= 3,
    JSON.stringify(replies));
});

test('generateReply references the exact entity someone named', () => {
  const reply = generateReply({
    bot: bot('dry'), text: 'sam said Valorant ranked is rigged, thoughts?',
    rng: seededRng(3)
  });
  assert.ok(reply.text.toLowerCase().includes('valorant'), reply.text);
});

test('generateReply stays supportive for venting, even for mean bots', () => {
  for (const archetype of ['mean-girl', 'instigator', 'dry']) {
    const reply = generateReply({
      bot: bot(archetype), vibe: 'chaotic',
      text: 'i need to vent, everything sucks and im so done',
      rng: seededRng(archetype)
    });
    assert.equal(reply.style, 'support', `${archetype}: ${reply.text}`);
    assert.ok(!/trash|shut up|embarrassing|expired|defend/i.test(reply.text),
      reply.text);
  }
});

test('generateReply updates dialogue and resolves ellipsis next turn', () => {
  const state = {};
  const first = generateReply({
    state, guildId: 'g1', channelId: 'c1', userId: 'u1',
    bot: bot('dry'), text: 'pineapple pizza is elite',
    rng: seededRng(1), now: 1000
  });
  assert.equal(first.dialogue.topic, 'pineapple pizza');
  const second = generateReply({
    state, guildId: 'g1', channelId: 'c1', userId: 'u1',
    bot: bot('dry'), text: 'yeah same', rng: seededRng(7), now: 2000
  });
  assert.equal(second.perception.resolvedTopic, 'pineapple pizza');
  assert.equal(second.dialogue.turns, 2);
});

test('approved slang is integrated sparsely, never stacked', () => {
  const candidates = generateCandidates({
    bot: bot('chill'), text: 'what do you think about pineapple pizza',
    approvedSlang: ['no shot'], rng: seededRng(5)
  });
  assert.ok(candidates.some((c) => c.source === 'approved-slang'
    && c.text.includes('no shot')));
  const reply = generateReply({
    bot: bot('chill'), text: 'pineapple pizza is elite honestly',
    approvedSlang: ['no shot'], rng: () => 0.01
  });
  assert.ok(reply.text.includes('no shot'), reply.text);
  assert.equal(reply.text.match(/no shot/g).length, 1);
});

// --- learning ------------------------------------------------------------------

test('learning weights shift with outcomes and stay bounded', () => {
  const state = {};
  const query = {
    guildId: 'g1', channelId: 'c1', userId: 'u1', archetype: 'dry',
    style: 'question', category: 'opinion'
  };
  assert.equal(learningWeight(state, query), 1);
  for (let i = 0; i < 30; i++) {
    recordEngineOutcome(state, {
      ...query, responded: true, laughed: true, now: 1000 + i
    });
  }
  const praised = learningWeight(state, query);
  assert.ok(praised > 1.2, `praised weight ${praised}`);
  assert.ok(praised <= 1.8);
  for (let i = 0; i < 200; i++) {
    recordEngineOutcome(state, {
      ...query, responded: true, laughed: true, reaction: true, now: 2000 + i
    });
  }
  assert.ok(learningWeight(state, query) <= 1.8);
  for (let i = 0; i < 80; i++) {
    recordEngineOutcome(state, { ...query, responded: false, now: 3000 + i });
  }
  const cooled = learningWeight(state, query);
  assert.ok(cooled < praised, `${cooled} < ${praised}`);
  assert.ok(cooled >= 0.55);
});

test('learning decays and halves so evidence never collapses', () => {
  const state = {};
  const query = {
    guildId: 'g1', channelId: 'c1', userId: 'u1', archetype: 'dry',
    style: 'take', category: 'opinion'
  };
  for (let i = 0; i < 500; i++) {
    recordEngineOutcome(state, { ...query, responded: true, now: 1000 + i });
  }
  const stat = state.engine.learning.personalities.dry.styles.take;
  assert.ok(stat.n <= 45, `halving caps effective n, got ${stat.n}`);

  const state2 = {};
  for (let i = 0; i < 30; i++) {
    recordEngineOutcome(state2, { ...query, responded: true, now: 1000 + i });
  }
  recordEngineOutcome(state2, {
    ...query, responded: true, now: 1000 + 60 * 86_400_000
  });
  const decayed = state2.engine.learning.personalities.dry.styles.take;
  assert.ok(decayed.n < 5, `time decay shrinks n, got ${decayed.n}`);
});

test('learning weight influences ranking when state is supplied', () => {
  const state = {};
  for (let i = 0; i < 40; i++) {
    recordEngineOutcome(state, {
      guildId: 'g1', channelId: 'c1', userId: 'u1', archetype: 'chill',
      style: 'question', category: 'questionBack',
      responded: true, laughed: true, now: 1000 + i
    });
  }
  const ranked = rankCandidates([
    {
      text: 'who put you on pineapple pizza?', style: 'question',
      category: 'questionBack', source: 'followup',
      parts: ['who put you on pineapple pizza?']
    }
  ], {
    state, guildId: 'g1', channelId: 'c1', userId: 'u1',
    bot: bot('chill'), text: 'pineapple pizza is elite'
  });
  assert.ok(ranked[0].scoreBreakdown.learning > 1);
});

// --- open loops ------------------------------------------------------------------

test('open loops record, dedupe, resume when due, and cool down', () => {
  const state = {};
  const loop = recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'debate',
    topic: 'pineapple pizza', summary: 'nobody won',
    participants: ['u1'], now: 10_000
  });
  const again = recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'debate',
    topic: 'pineapple pizza', participants: ['u2'], now: 11_000
  });
  assert.equal(again.id, loop.id);
  assert.deepEqual(again.participants.sort(), ['u1', 'u2']);

  assert.equal(resumeOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', now: 12_000, rng: seededRng(1)
  }), null, 'not due yet');

  const resumed = resumeOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', now: 10_000 + 21 * 60_000,
    rng: seededRng(1)
  });
  assert.ok(resumed.line.includes('pineapple pizza'), resumed.line);
  assert.equal(resumed.loop.resumeCount, 1);

  assert.equal(resumeOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', now: 10_000 + 22 * 60_000,
    rng: seededRng(1)
  }), null, 'recently resumed');

  const later = resumeOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', now: 10_000 + 60 * 60_000,
    rng: seededRng(1)
  });
  assert.ok(later, 'resumes again after cooldown');
});

test('open loops expire, close, and stay bounded', () => {
  const state = {};
  const loop = recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'story', topic: 'the heist',
    now: 0, expiresAt: 5_000, dueAt: 1_000
  });
  assert.equal(resumeOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', now: 6_000, rng: seededRng(1)
  }), null, 'expired');

  const loop2 = recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'question', topic: 'sushi',
    now: 0, dueAt: 1_000
  });
  assert.equal(markOpenLoopResumed(state, loop2.id, { now: 2_000 }).resumeCount, 1);
  assert.equal(closeOpenLoop(state, loop2, { now: 3_000 }).status, 'closed');
  assert.equal(resumeOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', now: 10 * 60_000, rng: seededRng(1)
  }), null, 'closed loops do not resume');
  assert.equal(closeOpenLoop(state, 'loop_missing'), null);
  void loop;

  const big = {};
  for (let i = 0; i < 150; i++) {
    recordOpenLoop(big, {
      guildId: 'g1', channelId: 'c1', type: 'topic',
      topic: `topic ${i}`, now: i
    });
  }
  assert.ok(big.engine.openLoops.length <= 120);
});

// --- retention ---------------------------------------------------------------------

test('retention hard-blocks on every gate', () => {
  const goSignals = { openLoopDue: true, humansActive: 3, quietMs: 600_000 };
  for (const block of ['channelAllowed', 'interact', 'activeHours',
    'cooldownReady', 'budgetRoom']) {
    const decision = retentionDecision({ ...goSignals, [block]: false });
    assert.equal(decision.action, 'none', block);
    assert.equal(decision.lineKind, null);
    assert.ok(decision.cooldownMs > 0);
  }
  assert.equal(retentionDecision({ ...goSignals, budgetRoom: 0 }).action, 'none');
});

test('retention picks organic moves and leaves hot/empty rooms alone', () => {
  assert.equal(retentionDecision({
    vcHumans: 3, quietMs: 600_000, humansActive: 2
  }).action, 'vc-pull');
  assert.equal(retentionDecision({
    packEnded: true, humansActive: 2
  }).action, 'rematch');
  assert.equal(retentionDecision({
    openLoopDue: true, humansActive: 2
  }).action, 'open-loop');
  assert.equal(retentionDecision({
    debateEnded: true, humansActive: 2
  }).action, 'cliffhanger');
  assert.equal(retentionDecision({
    topicReturned: 'sushi', humansActive: 2
  }).action, 'topic-return');
  assert.equal(retentionDecision({
    newMembers: 1, textHot: true
  }).action, 'new-member');
  assert.equal(retentionDecision({
    quietMs: 30 * 60_000, humansActive: 2, messagesLastHour: 4
  }).action, 'callback');
  assert.equal(retentionDecision({
    textHot: true, openLoopDue: true, humansActive: 5
  }).action, 'none');
  assert.equal(retentionDecision({
    openLoopDue: true, humansActive: 0
  }).action, 'none');
  assert.equal(retentionDecision({
    quietMs: 30_000, humansActive: 3
  }).action, 'none');
});

// --- forget-me + stats ----------------------------------------------------------------

test('forgetEngineUser wipes dialogue, learning and loop refs for one user', () => {
  const state = {};
  for (const userId of ['u1', 'u2']) {
    updateDialogueState(state, {
      guildId: 'g1', channelId: 'c1', userId, text: 'sushi is elite',
      perception: perceiveMessage('sushi is elite'), now: 1000
    });
    recordEngineOutcome(state, {
      guildId: 'g1', channelId: 'c1', userId, archetype: 'dry',
      style: 'take', category: 'opinion', responded: true, now: 1000
    });
  }
  recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'debate', topic: 'sushi',
    participants: ['u1', 'u2'], now: 1000
  });
  recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'story', topic: 'ramen',
    participants: ['u1'], now: 1000
  });

  const counts = forgetEngineUser(state, { guildId: 'g1', userId: 'u1' });
  assert.equal(counts.dialogueThreads, 1);
  assert.equal(counts.learningPeople, 1);
  assert.equal(counts.openLoopRefs, 2);
  assert.equal(counts.openLoopsRemoved, 1);
  assert.ok(counts.total >= 4);
  assert.ok(state.engine.dialogue.threads['g1:c1:u2'], 'u2 untouched');
  assert.equal(state.engine.openLoops.length, 1);
  assert.deepEqual(state.engine.openLoops[0].participants, ['u2']);
  assert.equal(state.engine.learning.people['g1:u1'], undefined);
});

test('engineStats summarizes dialogue, learning and loops', () => {
  const state = {};
  updateDialogueState(state, {
    guildId: 'g1', channelId: 'c1', userId: 'u1',
    text: 'is sushi good?', perception: perceiveMessage('is sushi good?'),
    now: 1000
  });
  recordEngineOutcome(state, {
    guildId: 'g1', channelId: 'c1', userId: 'u1', archetype: 'dry',
    style: 'take', category: 'opinion', responded: true, now: 1000
  });
  recordOpenLoop(state, {
    guildId: 'g1', channelId: 'c1', type: 'debate', topic: 'sushi',
    now: 0, dueAt: 500
  });
  const stats = engineStats(state, { now: 1000 });
  assert.equal(stats.dialogue.threads, 1);
  assert.equal(stats.dialogue.openQuestions, 1);
  assert.equal(stats.learning.people, 1);
  assert.equal(stats.learning.totalOutcomes, 1);
  assert.ok(stats.learning.weights.samples > 0);
  assert.equal(stats.openLoops.open, 1);
  assert.equal(stats.openLoops.due, 1);
  assert.equal(stats.openLoops.byType.debate, 1);
});

// --- anti-corny sweep -------------------------------------------------------------------

const CORNY_PATTERNS = [
  /\b(xd|rawr|uwu|owo|yeet|dab|on fleek|poggers|amazeballs)\b/i,
  /\b(fellow humans|hello fellow|fellow kids)\b/i,
  /\blets gooo+\b|\bgo team\b/i,
  /\b(you got this|you can do it|believe in yourself|dream big|never give up|stay positive|good vibes only)\b/i,
  /\b(amazing job|great job|awesome sauce|weak sauce)\b/i,
  /\b(skibidi|gyatt|fanum|mewing|sigma grindset)\b/i,
  /🎉|✨|🌟|🥳/,
  /\b(main character|side quest) energy\b|\baura farming\b|\btouch grass\b/i,
  /\bcertified\b|\bin my \w+ era\b|\bhits? different\b/i,
  /\bdie on this hill\b|\bim team\b/i,
  // Removed systems never come back through generated lines.
  /\b(side )?quest(s|ing)?\b/i,
  /\bduel(s|ing)?\b/i,
  /\b(place|placing|make|making) (a )?bet\b|\bbet on\b|\bwager\b/i,
  /\b(dm me|check your dms|slide into (my|your) dms)\b/i
];
const SLANG_TOKENS = /\b(aura|cooked|rizz|cap|fr|ngl|lowkey|bet|glazing|tweaking|chopped|ratio|deadass|bestie)\b/gi;

test('generated samples are never corny and stay short', () => {
  const prompts = [
    'yo', 'what do you think about pineapple pizza',
    'i dont like ranked anymore', 'valorant ranked is rigged',
    'im so bored', 'i need to vent everything sucks',
    'lol thats funny', 'youre trash', 'thanks bro',
    'sam said the new update is trash', 'i love sushi',
    'cant sleep again', 'is sushi better than ramen?',
    'ngl that take is cooked', 'guess what i finally passed'
  ];
  const archetypes = ['dry', 'mean-girl', 'wholesome-real', 'hyper',
    'instigator', 'chill', 'gym-bro', 'anime-nerd', 'quiet-observer',
    'degenerate-gamer'];
  let samples = 0;
  for (const prompt of prompts) {
    for (const archetype of archetypes) {
      for (let i = 0; i < 4; i++) {
        const reply = generateReply({
          bot: bot(archetype), text: prompt,
          rng: seededRng(`${prompt}:${archetype}:${i}`),
          vibe: i % 3 === 0 ? 'chaotic' : i % 3 === 1 ? 'chill' : 'normal',
          ownerTrends: ['the new update'], approvedSlang: ['no shot']
        });
        samples++;
        for (const pattern of CORNY_PATTERNS) {
          assert.ok(!pattern.test(reply.text),
            `${pattern} in "${reply.text}" (${prompt}, ${archetype})`);
        }
        assert.ok(reply.text.length <= 140, reply.text);
        assert.ok((reply.text.match(SLANG_TOKENS) ?? []).length < 3,
          `slang-stuffed: ${reply.text}`);
      }
    }
  }
  assert.equal(samples, prompts.length * archetypes.length * 4);
});
