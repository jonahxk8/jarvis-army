// Phase 1 (+ pure helpers for 4/6): sentiment, context, threads,
// delivery, vibe, content kinds, budget, proactive decisions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptiveCooldownMs, backoffScale, channelVibe, contentKind,
  createBudget, createContextStore, createThreadTracker,
  deadChatDecision, delayedAnswerDecision, deliveryPlan,
  normalizeVibe, readSentiment, resolveReference, toneFor, vibeScale
} from '../src/human.js';
import { seededRng } from '../src/lines.js';

test('readSentiment: moods drive tone, venting never gets roasted', () => {
  assert.equal(readSentiment('LETS GOOO we won').mood, 'hyped');
  assert.equal(readSentiment('lol im dead 💀').mood, 'joking');
  assert.equal(readSentiment('im so sad today').mood, 'sad');
  assert.equal(readSentiment('im pissed, that annoyed me').mood, 'angry');
  assert.equal(readSentiment('i need to vent, everything sucks').mood, 'venting');
  assert.equal(readSentiment('serious question, what should i do').mood, 'serious');
  assert.equal(readSentiment('yo whats up').mood, 'chill');
  assert.equal(toneFor(readSentiment('i need to vent')).roast, 0);
  assert.equal(toneFor(readSentiment('im sad')).roast, 0);
  assert.ok(toneFor(readSentiment('LETS GO')).energy > 0.8);
  assert.equal(readSentiment('WHY IS EVERYONE YELLING TODAY').caps, true);
});

test('context store: rolling 30, decaying topics, summary', () => {
  const ctx = createContextStore({ maxMessages: 30 });
  const now = 1_000_000_000;
  for (let i = 0; i < 35; i++) {
    ctx.record('c1', { speaker: 'sam', text: `msg ${i} about ranked`, at: now - i * 1000 });
  }
  assert.equal(ctx.messageCount('c1'), 30);
  ctx.record('c1', { speaker: 'jarvis', text: 'ranked is pain', at: now, bot: true });
  assert.equal(ctx.lastHumanAt('c1'), now - 6000);
  const topics = ctx.topics('c1', now);
  assert.ok(topics.length >= 1);
  assert.match(ctx.summary('c1', 3), /jarvis: ranked is pain/);
  // Old topics decay below fresh ones.
  const ctx2 = createContextStore();
  ctx2.record('c', { speaker: 'a', text: 'talking about homework', at: now - 60 * 60_000 });
  ctx2.record('c', { speaker: 'b', text: 'talking about pizza', at: now });
  assert.equal(ctx2.currentTopic('c', now), 'pizza');
});

test('resolveReference + thread tracker continuity', () => {
  const context = [
    { speaker: 'sam', text: 'pineapple pizza is elite', bot: false },
    { speaker: 'jarvis', text: 'real', bot: true }
  ];
  assert.deepEqual(resolveReference('what about that though', context), { topic: 'pineapple pizza' });
  assert.equal(resolveReference('hello there', context), null);

  const threads = createThreadTracker({ ttlMs: 1000 });
  threads.note('c', 'u1', { botId: 'b1', topic: 'ranked', mood: 'angry', at: 100 });
  assert.equal(threads.get('c', 'u1', 500).botId, 'b1');
  assert.equal(threads.get('c', 'u1', 5000), null);
});

test('deliveryPlan: delimiter split, sentence split, reactions by mood', () => {
  const rng = seededRng(7);
  const two = deliveryPlan('nah thats crazy ||| tell me everything', { rng });
  assert.deepEqual(two.parts, ['nah thats crazy', 'tell me everything']);
  assert.equal(two.delays.length, 2);

  let splits = 0;
  for (let i = 0; i < 40; i++) {
    const plan = deliveryPlan(
      'thats actually a wild story and i need the full version. what happened after that part though',
      { rng: seededRng(i) });
    if (plan.parts.length === 2) splits++;
    assert.ok(plan.parts.every((p) => p.length > 0));
  }
  assert.ok(splits > 2 && splits < 38, `variation, got ${splits}/40 splits`);

  const vent = deliveryPlan('im here, talk to me', {
    rng: () => 0, sentiment: readSentiment('i need to vent')
  });
  assert.equal(vent.reaction, null); // never react to venting
  const hype = deliveryPlan('LETS GO', { rng: () => 0, sentiment: readSentiment('LETS GO') });
  assert.ok(['🔥', '💀', '🫡'].includes(hype.reaction));
});

test('channelVibe + vibeScale + normalizeVibe', () => {
  const now = Date.now();
  const busy = Array.from({ length: 30 }, (_, i) => ({
    speaker: 'sam', text: 'lets gooo', at: now - i * 10_000, bot: false
  }));
  const vibe = channelVibe(busy, now);
  assert.equal(vibe.level, 'chaotic');
  assert.equal(vibe.mood, 'hyped');
  assert.equal(channelVibe([], now).level, 'quiet');
  assert.ok(vibeScale('chaotic').banter > vibeScale('normal').banter);
  assert.ok(vibeScale('chill').roast < vibeScale('normal').roast);
  assert.equal(normalizeVibe('CHAOTIC'), 'chaotic');
  assert.equal(normalizeVibe('bogus'), 'normal');
});

test('contentKind: links, images, caps, room questions', () => {
  assert.equal(contentKind({ content: 'watch https://youtube.com/watch?v=x' }).linkType, 'video');
  assert.equal(contentKind({ content: 'https://open.spotify.com/track/1' }).linkType, 'song');
  assert.equal(contentKind({ content: '', attachmentCount: 1, attachmentTypes: ['image/png'] }).hasImage, true);
  assert.equal(contentKind({ content: 'x'.repeat(300) }).long, true);
  assert.equal(contentKind({ content: 'anyone know the answer?' }).questionToRoom, true);
  assert.equal(contentKind({ content: 'WHY IS THIS HAPPENING TO ME' }).caps, true);
});

test('budget + adaptive cooldown + backoff', () => {
  const budget = createBudget({ perMinute: 3 });
  const now = 500_000;
  assert.equal(budget.allow('c', now), true);
  budget.record('c', now); budget.record('c', now); budget.record('c', now);
  assert.equal(budget.allow('c', now), false);
  assert.equal(budget.allow('c', now + 61_000), true);
  assert.equal(adaptiveCooldownMs(0), 5_000);
  assert.ok(adaptiveCooldownMs(6) > adaptiveCooldownMs(3));
  assert.ok(adaptiveCooldownMs(50) <= 120_000);
  assert.ok(backoffScale(5) < backoffScale(0));
});

test('proactive decisions: dead chat + delayed answer', () => {
  const now = 10_000_000;
  const base = {
    lastHumanAt: now - 40 * 60_000, lastBotAt: now - 40 * 60_000,
    now, hadActivityToday: true, rng: () => 0
  };
  assert.equal(deadChatDecision(base).revive, true);
  assert.equal(deadChatDecision({ ...base, revivalsToday: 4 }).revive, false);
  assert.equal(deadChatDecision({ ...base, lastHumanAt: now - 60_000 }).revive, false);
  assert.equal(deadChatDecision({ ...base, hadActivityToday: false }).revive, false);
  assert.equal(delayedAnswerDecision({ askedAt: now - 40_000, now }).answer, true);
  assert.equal(delayedAnswerDecision({ askedAt: now - 40_000, now, humanAnswered: true }).answer, false);
  assert.equal(delayedAnswerDecision({ askedAt: now - 5_000, now }).answer, false);
});
