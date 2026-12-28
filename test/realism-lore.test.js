// Realism + lore + content: typing plans, typo safety, social
// battery, activity rhythm, topic/take/joke memory with bounds and
// privacy wipe, seasonal dates, and a no-corny sweep over content.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityRhythm, batteryEffects, createBattery, drainBattery, editPlan,
  normalizePersonality, readDelayMs, reactThenReply, recordChat,
  recoverBattery, typoPlan, typingPlan
} from '../src/realism.js';
import {
  advanceStory, callbackLines, channelLoreSummary, createStory,
  debateMemory, debateSummary, detectStance, ensureLore, forgetLoreUser,
  nextBeatPrompt, pruneLore, questionChain, recordLore, LORE_LIMITS
} from '../src/lore.js';
import {
  CORNY_BANNED, CORNY_PATTERNS, discussionPrompt,
  eventAnnouncement, eventRecap, hotTake, INTERVENTION_KINDS, isCorny,
  memeOfTheDay, pickIntervention, seasonalContext,
  seasonalLines, soundboardBits, triviaFinalLine, triviaIntro,
  triviaQuestionLine, triviaResultLine, vcFarewell, vcGreeting,
  vcSilencePrompt, voiceGameLines
} from '../src/content.js';
import * as contentModule from '../src/content.js';
import { NICHE_NAMES } from '../src/trends.js';
import { seededRng } from '../src/util.js';

const DAY = 86_400_000;
const constRng = (v) => () => v;

// --- Realism: personality + typing ------------------------------------

test('normalizePersonality: names, profiles, and rich objects all fold in', () => {
  assert.ok(normalizePersonality('hyper').energy > normalizePersonality('sleepy').energy);
  assert.equal(normalizePersonality({ name: 'dry', emoji: 0.01 }).typingStyle, 'careful');
  assert.equal(normalizePersonality({ energy: 0.9, typingStyle: 'bursty', nightOwl: true }).chronotype, 'night');
  assert.equal(normalizePersonality(null).name, 'normal');
  assert.equal(normalizePersonality({ label: 'jarvis-2' }).label, 'jarvis-2');
});

test('typingPlan: hyper types faster than sleepy, delays scale with length', () => {
  const text = 'that ranked game was actually insane bro';
  const hyper = typingPlan(text, 'hyper', { rng: constRng(0.99) });
  const sleepy = typingPlan(text, 'sleepy', { rng: constRng(0.99) });
  assert.equal(hyper.parts.length, 1);
  assert.ok(hyper.delays[0] < sleepy.delays[0], `${hyper.delays} !< ${sleepy.delays}`);
  const longer = typingPlan(`${text} and i still cannot believe that last round happened`, 'hyper', { rng: constRng(0.99) });
  assert.ok(longer.delays[0] > hyper.delays[0]);
  assert.deepEqual(typingPlan('', 'hyper'), { parts: [], delays: [], continuation: false });
  const instant = typingPlan(text, 'sleepy', { rng: constRng(0.5), speed: 'instant' });
  assert.ok(instant.delays[0] <= 100);
});

test('typingPlan: long thoughts split at natural breaks, bursty more than careful', () => {
  const long = 'ok so that game was actually crazy, we were down bad the whole first half. '
    + 'then somehow we locked in and won the last three rounds in a row, i still dont get how';
  const plan = typingPlan(long, 'hyper', { rng: constRng(0) });
  assert.ok(plan.parts.length >= 2 && plan.parts.length <= 3);
  assert.equal(plan.delays.length, plan.parts.length);
  assert.ok(plan.parts.join(' ').includes('locked in'));
  assert.ok(plan.delays.every((d) => d >= 25 && d <= 6500));

  const splitRate = (who) => {
    const rng = seededRng(`split:${who}`);
    let splits = 0;
    for (let i = 0; i < 200; i++) {
      if (typingPlan(long, who, { rng }).parts.length > 1) splits += 1;
    }
    return splits;
  };
  assert.ok(splitRate('hyper') > splitRate('careful') + 40);

  const explicit = typingPlan('first part ||| second part', 'chill', { rng: constRng(0.99) });
  assert.deepEqual(explicit.parts, ['first part', 'second part']);
});

test('typingPlan: thought continuation adds a wait-actually follow-up', () => {
  // rng 0: no split on a medium line? split roll first, then continuation.
  const plan = typingPlan('that take was actually kind of valid tho', 'hyper', { rng: constRng(0) });
  assert.equal(plan.continuation, true);
  assert.ok(plan.parts.length >= 2);
  assert.match(plan.parts.at(-1), /wait|nah|ok|anyways|hold on|ignore/);
});

// --- Realism: typos -----------------------------------------------------

test('typoPlan: correction format and transform actually changes the word', () => {
  const plan = typoPlan('that ranked game was actually insane bro', 'hyper', { rng: constRng(0) });
  assert.ok(plan);
  assert.match(plan.correction, /^\*[a-z]+$/);
  assert.equal(plan.correction, `*${plan.word}`);
  assert.notEqual(plan.typoWord, plan.word);
  assert.ok(plan.typoText.includes(plan.typoWord));
  assert.ok(plan.correctionDelayMs > 0);
});

test('typoPlan: mentions, urls, numbers, and names are never mangled', () => {
  const text = '<@123456> check https://example.com/path Marcus said ranked 12345 is pain honestly';
  for (let seed = 0; seed < 60; seed++) {
    const plan = typoPlan(text, { typoRate: 0.5 }, { rng: seededRng(seed) });
    if (!plan) continue;
    assert.ok(plan.typoText.includes('<@123456>'), plan.typoText);
    assert.ok(plan.typoText.includes('https://example.com/path'), plan.typoText);
    assert.ok(plan.typoText.includes('Marcus'), plan.typoText);
    assert.ok(plan.typoText.includes('12345'), plan.typoText);
    assert.ok(!['marcus', 'example'].includes(plan.word));
  }
});

test('typoPlan: never in short, serious, or support lines; rate by personality', () => {
  assert.equal(typoPlan('lol true', 'hyper', { rng: constRng(0) }), null);
  assert.equal(typoPlan('im so sorry, hope ur ok, take your time honestly', 'hyper', { rng: constRng(0) }), null);
  assert.equal(typoPlan('that ranked game was actually insane bro', 'hyper', { rng: constRng(0), mood: 'sad' }), null);
  assert.equal(typoPlan('that ranked game was actually insane bro', 'careful', { rng: constRng(0.5) }), null);
  assert.ok(typoPlan('that ranked game was actually insane bro', 'hyper', { rng: constRng(0.05) }));
});

// --- Realism: read / react / edit --------------------------------------

test('readDelayMs: longer messages take longer, hyper skims', () => {
  const short = readDelayMs('yo', 'chill', { rng: constRng(0.5) });
  const long = readDelayMs('x'.repeat(400), 'chill', { rng: constRng(0.5) });
  assert.ok(long > short * 3);
  assert.ok(readDelayMs('x'.repeat(200), 'hyper', { rng: constRng(0.5) })
    < readDelayMs('x'.repeat(200), 'sleepy', { rng: constRng(0.5) }));
});

test('reactThenReply: emoji tendency + mood gate the reaction', () => {
  const yes = reactThenReply('hyper', { mood: 'joking' }, constRng(0));
  assert.equal(yes.react, true);
  assert.equal(yes.reply, true);
  assert.ok(yes.reaction);
  assert.equal(reactThenReply('dry', 'joking', constRng(0.99)).react, false);
  assert.equal(reactThenReply('hyper', 'venting', constRng(0)).react, false);
  assert.equal(reactThenReply('hyper', 'serious', constRng(0)).reaction, null);
});

test('editPlan: rare, appends a clarification, never on serious text', () => {
  const plan = editPlan('that whole ranked session was actually a movie bro', constRng(0));
  assert.ok(plan.edit);
  assert.ok(plan.editedText.startsWith('that whole ranked session'));
  assert.ok(plan.editedText.length > 'that whole ranked session was actually a movie bro'.length);
  assert.equal(editPlan('that whole ranked session was actually a movie bro', constRng(0.99)), null);
  assert.equal(editPlan('short', constRng(0)), null);
});

// --- Realism: battery + rhythm -----------------------------------------

test('social battery: drains with chat, recovers idle, faster asleep', () => {
  const t0 = 1_000_000_000;
  const b = createBattery(t0);
  assert.equal(b.battery, 1);
  for (let i = 0; i < 20; i++) recordChat(b, { now: t0 + i * 1000, chars: 200 });
  assert.ok(b.battery < 0.55, `battery ${b.battery}`);
  const drained = b.battery;
  recoverBattery(b, { now: t0 + 20_000 + 2 * 3_600_000 });
  assert.ok(b.battery > drained + 0.25);

  const idle = { battery: 0.2, lastAt: t0 };
  const asleep = { battery: 0.2, lastAt: t0 };
  recoverBattery(idle, { now: t0 + 3_600_000 });
  recoverBattery(asleep, { now: t0 + 3_600_000, sleeping: true });
  assert.ok(asleep.battery > idle.battery + 0.2);
  assert.ok(asleep.battery <= 1);

  const voice = createBattery(t0);
  const textOnly = createBattery(t0);
  recordChat(voice, { now: t0, voice: true });
  recordChat(textOnly, { now: t0 });
  assert.ok(voice.battery < textOnly.battery);
});

test('batteryEffects: drained bots reply less, shorter, and need a break', () => {
  const full = batteryEffects(1);
  const half = batteryEffects(0.5);
  const empty = batteryEffects(0.05);
  assert.equal(full.replyChanceScale, 1);
  assert.equal(full.needsBreak, false);
  assert.ok(half.replyChanceScale < full.replyChanceScale);
  assert.ok(half.lengthScale < full.lengthScale);
  assert.ok(empty.replyChanceScale < half.replyChanceScale);
  assert.ok(empty.lengthScale < half.lengthScale);
  assert.equal(empty.needsBreak, true);
  assert.equal(batteryEffects({ battery: 0.9 }).label, 'charged');
});

test('activityRhythm: night owls peak late, early birds peak in the morning', () => {
  const at = (hour) => new Date(Date.UTC(2026, 0, 15, hour, 0));
  const owlNight = activityRhythm({ nightOwl: true }, at(2), 'UTC');
  const earlyNight = activityRhythm({ earlyBird: true }, at(2), 'UTC');
  assert.ok(owlNight.onlineChance > earlyNight.onlineChance + 0.3);
  const owlMorning = activityRhythm({ nightOwl: true }, at(9), 'UTC');
  const earlyMorning = activityRhythm({ earlyBird: true }, at(9), 'UTC');
  assert.ok(earlyMorning.onlineChance > owlMorning.onlineChance + 0.3);
  assert.equal(earlyMorning.status, 'online');
  assert.ok(['online', 'idle', 'dnd', 'offline'].includes(owlMorning.status));
  assert.equal(activityRhythm('nightowl', at(23), 'UTC').chronotype, 'night');
});

// --- Lore ----------------------------------------------------------------

test('detectStance: love/hate/like/think patterns extract topic + stance', () => {
  assert.deepEqual(detectStance('i love ranked'), { topic: 'ranked', stance: 'love' });
  assert.equal(detectStance('i hate camping fr').stance, 'hate');
  assert.equal(detectStance('pineapple pizza is valid').stance, 'positive');
  assert.equal(detectStance('that skin is overrated').stance, 'negative');
  assert.equal(detectStance('i think pineapple pizza is elite').topic, 'pineapple pizza');
  assert.equal(detectStance('yo whats up'), null);
});

test('recordLore + debateMemory: takes are remembered per person and topic', () => {
  const state = {};
  const now = Date.now();
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam', text: 'i love pineapple pizza', at: now });
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u2', name: 'alex', text: 'i hate pineapple pizza', at: now + 1000 });
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam', text: 'pineapple pizza again??', at: now + 2000 });
  const debate = debateMemory(state, 'pineapple pizza');
  assert.equal(debate.length, 2);
  assert.deepEqual(debate.map((t) => t.stance).sort(), ['hate', 'love']);
  assert.match(debateSummary(state, 'pineapple pizza'), /sam: love/);
  // Changed mind replaces the old take instead of stacking.
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam', text: 'i hate pineapple pizza now', at: now + 3000 });
  assert.equal(debateMemory(state, 'pineapple pizza').length, 2);
  assert.equal(debateMemory(state, 'pineapple pizza').find((t) => t.userId === 'u1').stance, 'hate');
  const lore = ensureLore(state);
  assert.ok(lore.channels.c1.topics['pineapple pizza'].count >= 3);
  assert.ok(lore.people['g1:u1'].topics.includes('pineapple pizza'));
});

test('callbackLines: days-later callbacks, nothing from the current convo', () => {
  const state = {};
  const now = Date.now();
  recordLore(state, { channelId: 'c1', userId: 'u1', name: 'sam', text: 'i love ranked', at: now - 3 * DAY });
  const lines = callbackLines(state, { channelId: 'c1', userId: 'u1', now, rng: seededRng(7) });
  assert.ok(lines.length >= 1);
  assert.ok(lines.some((l) => l.includes('ranked')), lines.join(' | '));

  const fresh = {};
  recordLore(fresh, { channelId: 'c1', userId: 'u1', name: 'sam', text: 'i love ranked', at: now - 60_000 });
  assert.deepEqual(callbackLines(fresh, { channelId: 'c1', userId: 'u1', now }), []);
  assert.deepEqual(callbackLines(state, { channelId: 'nope', now }), []);
});

test('running jokes: repeated phrase by multiple people gets confirmed', () => {
  const state = {};
  const now = Date.now();
  const at = now - 2 * DAY;
  recordLore(state, { channelId: 'c1', userId: 'u1', name: 'sam', text: 'not the ranked arc again', at });
  recordLore(state, { channelId: 'c1', userId: 'u2', name: 'alex', text: 'not the ranked arc', at: at + 1000 });
  const third = recordLore(state, { channelId: 'c1', userId: 'u1', name: 'sam', text: 'not the ranked arc lol', at: at + 2000 });
  assert.ok(third.joke);
  assert.equal(third.joke.confirmed, true);
  assert.equal(third.joke.people.length, 2);
  const lines = callbackLines(state, { channelId: 'c1', now, rng: seededRng(3), limit: 5 });
  assert.ok(lines.some((l) => l.includes('ranked arc')), lines.join(' | '));
});

test('lore bounds: channels, topics, and takes all stay capped', () => {
  const state = {};
  const now = Date.now();
  for (let i = 0; i < 80; i++) {
    recordLore(state, { channelId: 'c1', userId: `u${i}`, name: `p${i}`, text: `i love topic${i}`, topic: `topic${i}`, at: now + i });
  }
  const lore = ensureLore(state);
  assert.ok(Object.keys(lore.channels.c1.topics).length <= LORE_LIMITS.topicsPerChannel);
  assert.ok(lore.channels.c1.takes.length <= LORE_LIMITS.takesPerChannel);
  for (let i = 0; i < 80; i++) {
    recordLore(state, { channelId: `chan${i}`, userId: 'u1', text: 'ranked talk', at: now + 1000 + i });
  }
  assert.ok(Object.keys(lore.channels).length <= LORE_LIMITS.channels);
});

test('forgetLoreUser: wipes one user everywhere, leaves everyone else', () => {
  const state = {};
  const now = Date.now();
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam', text: 'i love ranked', at: now });
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u2', name: 'alex', text: 'i hate ranked', at: now });
  recordLore(state, { channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam', text: 'i just won the whole tournament', at: now });
  const removed = forgetLoreUser(state, 'g1', 'u1');
  assert.ok(removed.takes >= 1 && removed.events >= 1 && removed.people >= 1);
  const debate = debateMemory(state, 'ranked');
  assert.equal(debate.length, 1);
  assert.equal(debate[0].userId, 'u2');
  assert.equal(ensureLore(state).people['g1:u1'], undefined);
  assert.ok(ensureLore(state).people['g1:u2']);
});

test('channelLoreSummary is bounded; pruneLore drops stale entries', () => {
  const state = {};
  const now = Date.now();
  recordLore(state, { channelId: 'c1', userId: 'u1', name: 'sam', text: 'i love ranked', at: now - 200 * DAY });
  recordLore(state, { channelId: 'c1', userId: 'u2', name: 'alex', text: 'i hate camping', at: now });
  const summary = channelLoreSummary(state, 'c1', { maxChars: 120 });
  assert.ok(summary.length <= 120);
  assert.match(channelLoreSummary(state, 'c1'), /camping/);
  assert.equal(channelLoreSummary(state, 'missing'), '');
  assert.ok(pruneLore(state, now) >= 1);
  assert.equal(debateMemory(state, 'ranked').length, 0);
});

test('questionChain + story continuity keep threads alive', () => {
  const chain = questionChain('ranked', { energy: 0.9 }, seededRng(5));
  assert.ok(chain.length >= 3);
  assert.ok(chain.every((q) => typeof q === 'string' && q.length > 8));

  let story = createStory({ title: 'the vc saga', characters: ['sam'], setting: 'the vc' });
  story = advanceStory(story, { beat: 'sam muted himself mid-sentence', character: 'alex' });
  assert.equal(story.lastBeat, 'sam muted himself mid-sentence');
  assert.ok(story.characters.includes('alex'));
  const prompt = nextBeatPrompt(story, seededRng(2));
  assert.ok(prompt.length > 10);
  for (let i = 0; i < 40; i++) story = advanceStory(story, { beat: `beat ${i}` });
  assert.ok(story.beats.length <= LORE_LIMITS.storyBeats);
});

// --- Content -------------------------------------------------------------

test('seasonalContext + seasonalLines: holiday and season dates', () => {
  const at = (y, m, d) => new Date(y, m - 1, d, 12);
  assert.equal(seasonalContext(at(2026, 12, 25)).holiday, 'christmas');
  assert.equal(seasonalContext(at(2026, 10, 31)).holiday, 'halloween');
  assert.equal(seasonalContext(at(2026, 2, 14)).holiday, 'valentines');
  assert.equal(seasonalContext(at(2026, 4, 1)).holiday, 'april-fools');
  assert.equal(seasonalContext(at(2027, 1, 1)).holiday, 'new-year');
  assert.equal(seasonalContext(at(2026, 12, 31)).holiday, 'new-year');
  assert.equal(seasonalContext(at(2026, 8, 20)).holiday, 'back-to-school');
  assert.equal(seasonalContext(at(2026, 11, 26)).holiday, 'thanksgiving');
  assert.equal(seasonalContext(at(2026, 7, 10)).season, 'summer');
  assert.equal(seasonalContext(at(2026, 1, 20)).season, 'winter');
  assert.ok(seasonalLines(at(2026, 12, 25)).some((l) => /christmas|gift|santa/i.test(l)));
  assert.ok(seasonalLines(at(2026, 10, 31)).length >= 3);
});

test('memeOfTheDay: deterministic per date, format + topic filled in', () => {
  const a = memeOfTheDay(new Date(2026, 11, 28, 12));
  const b = memeOfTheDay(new Date(2026, 11, 28, 23));
  assert.deepEqual(a, b);
  assert.ok(a.text.length > 15 && a.format && a.topic);
  const seeded = memeOfTheDay(new Date(2026, 0, 1), seededRng(9));
  assert.ok(seeded.text.length > 15);
});

test('hotTake: every niche has an opinionated take with a stance', () => {
  for (const niche of NICHE_NAMES) {
    const take = hotTake(niche, seededRng(niche));
    assert.equal(take.niche, niche);
    assert.ok(take.text.length > 15, `${niche}: ${take.text}`);
    assert.ok(take.stance);
  }
  const byPersonality = hotTake({ niches: ['anime', 'gaming'] }, seededRng(4));
  assert.ok(['anime', 'gaming'].includes(byPersonality.niche));
  assert.ok(hotTake(null, seededRng(1)).text.length > 15);
});

test('discussionPrompt: trends, niche, season, and generic paths', () => {
  assert.match(
    discussionPrompt({ trends: ['the new update'], rng: constRng(0) }),
    /new update/);
  const nichePrompt = discussionPrompt({ niche: 'gaming', rng: constRng(0.5) });
  assert.ok(nichePrompt.length > 10);
  const seasonal = discussionPrompt({ date: new Date(2026, 11, 25, 12), rng: constRng(0.8) });
  assert.ok(seasonalLines(new Date(2026, 11, 25, 12)).includes(seasonal));
  assert.ok(discussionPrompt({ rng: constRng(0.99) }).length > 10);
});

test('vc lines + voice games + soundboard bits are spoken-friendly', () => {
  assert.match(vcGreeting('sam', 'hyper', seededRng(1)), /sam/);
  assert.match(vcFarewell('sam', null, seededRng(1)), /sam/);
  assert.ok(vcSilencePrompt(seededRng(1)).length > 10);
  for (const kind of ['trivia', 'roast', 'wyr']) {
    const lines = voiceGameLines(kind, ['sam', 'alex'], seededRng(kind));
    assert.ok(lines.length >= 3, kind);
    assert.ok(lines.every((l) => !/[#*_`🔥💀]/.test(l)), `${kind}: ${lines}`);
  }
  assert.ok(voiceGameLines('roast', ['sam'], seededRng(2)).some((l) => l.includes('sam')));
  const horn = soundboardBits(constRng(0), 'airhorn');
  assert.equal(horn.kind, 'airhorn');
  assert.match(horn.text, /BWAAAH/);
  assert.ok(soundboardBits(seededRng(3)).text.length > 3);
});

test('content sweep: no corny banned phrases anywhere sampled', () => {
  const lines = [];
  for (let seed = 0; seed < 120; seed++) {
    lines.push(memeOfTheDay(new Date(2026, 0, 1 + (seed % 28)), seededRng(seed)).text);
    lines.push(hotTake(null, seededRng(seed + 500)).text);
    lines.push(discussionPrompt({ trends: ['the update'], niche: 'gaming', rng: seededRng(seed) }));
    lines.push(vcGreeting('sam', null, seededRng(seed)), vcFarewell('sam', null, seededRng(seed)));
    lines.push(vcSilencePrompt(seededRng(seed)), soundboardBits(seededRng(seed)).text);
    lines.push(...voiceGameLines('trivia', ['sam'], seededRng(seed)));
    lines.push(...voiceGameLines('wyr', ['sam', 'alex'], seededRng(seed)));
    lines.push(...voiceGameLines('roast', ['sam', 'alex'], seededRng(seed)));
  }
  for (let month = 1; month <= 12; month++) {
    lines.push(...seasonalLines(new Date(2026, month - 1, 15, 12)));
    lines.push(...seasonalLines(new Date(2026, month - 1, 28, 12)));
  }
  for (const niche of NICHE_NAMES) {
    for (let seed = 0; seed < 25; seed++) lines.push(hotTake(niche, seededRng(seed)).text);
  }
  lines.push(...questionChain('ranked', { energy: 0.9 }, seededRng(1)));
  assert.ok(lines.length > 1000);
  for (const line of lines) {
    const lower = ` ${line.toLowerCase()} `;
    for (const banned of CORNY_BANNED) {
      assert.ok(!lower.includes(banned), `"${line}" contains banned "${banned}"`);
    }
  }
});

test('announcements/recaps/trivia: dry, minimal, zero corny patterns', () => {
  const lines = [];
  for (let seed = 0; seed < 80; seed++) {
    const rng = seededRng(seed);
    lines.push(eventAnnouncement({ kind: 'trivia', questions: 10 }, rng));
    lines.push(eventAnnouncement({ kind: 'trivia', when: 'tonight at 8', prize: 'a role' }, rng));
    lines.push(eventAnnouncement({ kind: 'tournament', when: 'friday' }, rng));
    lines.push(eventAnnouncement({ kind: 'movie-night', host: 'sam' }, rng));
    lines.push(eventAnnouncement({ kind: 'giveaway' }, rng));
    lines.push(eventRecap({ kind: 'trivia', winner: 'sam', score: '8/10', loser: 'alex' }, rng));
    lines.push(eventRecap({ kind: 'tournament', winner: 'alex' }, rng));
    lines.push(eventRecap({ kind: 'trivia' }, rng));
    lines.push(triviaIntro({ questions: 10 }, rng));
    lines.push(triviaQuestionLine({ index: 3, total: 10, question: 'what planet is closest to the sun', name: 'sam' }));
    lines.push(triviaResultLine({ name: 'sam', correct: true, score: 4 }, rng));
    lines.push(triviaResultLine({ name: 'alex', correct: false }, rng));
    lines.push(triviaFinalLine({ winner: 'sam', score: '8/10' }, rng));
    lines.push(...voiceGameLines('trivia', ['sam', 'alex'], rng));
  }
  assert.ok(lines.length > 800);
  for (const line of lines) {
    // No emoji, no hype words, no motivational filler, no brainrot,
    // no exclamation spam — the full banned-pattern set.
    for (const pattern of CORNY_PATTERNS) {
      assert.ok(!pattern.test(line), `"${line}" matches banned pattern ${pattern}`);
    }
    assert.ok(!isCorny(line), `"${line}" is corny`);
    // Dry + short + lowercase-ish: no shouting, no hype-man length.
    assert.ok(!/[A-Z]{3,}/.test(line), `"${line}" shouts`);
    assert.ok(line.length <= 140, `"${line}" too long`);
    assert.equal(line, line.replace(/!+/g, ''), `"${line}" has exclamation hype`);
  }
  // The template Jiah asked for, verbatim shape.
  assert.match(eventAnnouncement({ kind: 'trivia', questions: 10 }, seededRng(1)),
    /^trivia\. 10 questions\./);
  assert.match(triviaIntro({ questions: 10 }, seededRng(1)), /^trivia\. 10 questions\./);
  assert.match(eventRecap({ kind: 'trivia', winner: 'sam', score: '8/10' }, seededRng(1)), /sam/);
});

test('isCorny catches the dorkish stuff and passes dry lines', () => {
  assert.equal(isCorny('🎉 AMAZING JOB CHAMPION, you did it!!'), true);
  assert.equal(isCorny('get ready everyone, join us for an exciting night'), true);
  assert.equal(isCorny('you got this, believe in yourself'), true);
  assert.equal(isCorny('skibidi rizz aura moment'), true);
  assert.equal(isCorny('trivia. 10 questions. dont embarrass yourself.'), false);
  assert.equal(isCorny('sam won. everyone else, reflect.'), false);
});

test('no mini-games, duels, or prediction bets anywhere in content', () => {
  // Jiah: no mini-games/duels/prediction-bets. The exports are gone,
  // not just unused, so nothing downstream can wire them back in.
  for (const banned of ['MINI_GAME_KINDS', 'miniGameLines', 'pickMiniGame',
    'coinflipResult', 'placeBet', 'openPrediction', 'settlePrediction']) {
    assert.equal(contentModule[banned], undefined, `${banned} must not exist`);
  }
  for (const name of Object.keys(contentModule)) {
    assert.doesNotMatch(name, /mini.?game|duel|coinflip|typing.?race|betting|wager/i, name);
  }
  // Trivia framing stays: trivia night is an event, not a duel.
  assert.match(triviaIntro({ questions: 10 }, seededRng(1)), /^trivia\. 10 questions\./);
  assert.ok(voiceGameLines('trivia', ['sam'], seededRng(1)).length >= 3);
});

test('pickIntervention: conversation/debate/topic/vc only, never a duel', () => {
  const kinds = new Set();
  const lines = [];
  for (let seed = 0; seed < 200; seed++) {
    const move = pickIntervention({
      rng: seededRng(seed), cast: ['sam', 'alex'], quietMs: 30 * 60_000, niche: 'gaming'
    });
    kinds.add(move.kind);
    lines.push(move.text);
    assert.ok(INTERVENTION_KINDS.includes(move.kind), move.kind);
    assert.ok(move.text.length > 8);
    assert.deepEqual(move.lines, [move.text]);
    assert.equal(move.players, undefined);
  }
  // Conversation kinds actually rotate; no duel/game kind ever appears.
  for (const expected of ['discussion', 'debate', 'topic', 'hot-take']) {
    assert.ok(kinds.has(expected), `${expected} missing from ${[...kinds].join(',')}`);
  }
  for (const kind of kinds) {
    assert.doesNotMatch(kind, /duel|game|coinflip|race|bet/i, kind);
  }
  // Solo, empty, and crowded casts all get conversation, not matchups.
  for (const cast of [[], ['sam'], ['sam', 'alex', 'jo', 'kim']]) {
    for (let seed = 0; seed < 40; seed++) {
      const move = pickIntervention({ rng: seededRng(seed), cast, quietMs: 3_600_000 });
      assert.ok(INTERVENTION_KINDS.includes(move.kind), move.kind);
      lines.push(move.text);
    }
  }
  // Recent kinds are avoided; VC gets a VC prompt in rotation.
  for (let seed = 0; seed < 40; seed++) {
    const move = pickIntervention({
      rng: seededRng(seed), cast: ['sam'], recent: ['discussion', 'debate']
    });
    assert.ok(!['discussion', 'debate'].includes(move.kind), move.kind);
  }
  const vcKinds = new Set();
  for (let seed = 0; seed < 80; seed++) {
    vcKinds.add(pickIntervention({ rng: seededRng(seed), cast: [], inVc: true }).kind);
  }
  assert.ok(vcKinds.has('vc-silence'), [...vcKinds].join(','));
  // Debate uses a supplied topic; topic kind surfaces it too.
  let sawTopic = false;
  for (let seed = 0; seed < 60 && !sawTopic; seed++) {
    const move = pickIntervention({ rng: seededRng(seed), topic: 'ranked teammates' });
    if (['debate', 'topic'].includes(move.kind)) {
      assert.match(move.text, /ranked teammates/);
      sawTopic = true;
    }
  }
  assert.ok(sawTopic);
  for (const line of lines) {
    assert.doesNotMatch(line,
      /\b(duel|mini.?game|coinflip|typing race|quests?|challenges?|place (a |ur )?bet|wager)\b/i, line);
    assert.ok(!isCorny(line), `"${line}" is corny`);
    assert.ok(!/[A-Z]{3,}/.test(line), `"${line}" shouts`);
  }
});
