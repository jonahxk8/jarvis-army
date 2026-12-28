// Corny audit — Jiah's hard rule: NOT corny, nothing dorkish.
// Voice target: dry, short, lowercase-ish, a little mean, funny
// because understated + specific. Brand account / school assembly
// lines fail here.
//
// Scope: welcome/presence/games/pack/trends banks, the v3 banks
// (content/activity/progression/converse/advanced/personality),
// the lines.js core bank, and sampled generated output —
// interventions, events, profiles, onboarding, entry/debate
// lines, styled personality lines. No engine.js import: the
// engine is audited through the banks it ranks, so this file
// never depends on integration landing first.
// To extend to another bank, import CORNY_PATTERNS +
// assertNotCorny from this file and feed it the bank's lines —
// same rules, no copy-paste.
//
// One documented exception: trends BRAINROT_JOKES may name
// brainrot terms because the joke is ABOUT brainrot. It gets its
// own test below instead of the blocklist.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WELCOME_LINES, WELCOME_BACK_LINES, WELCOME_GROUP_LINES,
  WELCOME_SIDE_LINES, welcomeMessage
} from '../src/welcome.js';
import { STATUS_BANK, GROGGY_LINES, MORNING_LINES } from '../src/presence.js';
import {
  WYR_PAIRS, wouldYouRather, debateLines, roastBattle, storyOpener,
  nextStoryLine, rateThing, pollLines, gameRng
} from '../src/games.js';
import {
  ROAST_BANKS, PACK_MEAN, PACK_BRUTAL, createPackSession
} from '../src/pack.js';
import { NICHES, BRAINROT_JOKES, nicheBanter } from '../src/trends.js';
import {
  seededRng, LINE_BANKS, LINE_OPENERS, LINE_TAILS
} from '../src/lines.js';
import {
  pickIntervention, memeOfTheDay, hotTake, discussionPrompt,
  seasonalLine, vcGreeting, vcFarewell, vcSilencePrompt,
  soundboardBits, SOUNDBOARD_KINDS, triviaIntro,
  triviaQuestionLine, triviaResultLine, triviaFinalLine,
  eventAnnouncement as contentEventAnnouncement,
  eventRecap as contentEventRecap
} from '../src/content.js';
import {
  EVENT_TYPES, EVENT_TYPE_LIST, INTERVENTION_KINDS, TRIVIA_BANK,
  eventAnnouncement, eventRecap
} from '../src/activity.js';
import {
  ACHIEVEMENTS, TITLES, XP_AWARDS, achievementLine, badgeLine,
  ensureProgressionState, inactiveMembers, levelUpLine,
  milestoneCheck, onboardingStep, profileCard, recordActivity
} from '../src/progression.js';
import {
  ENTRY_STYLES, challengeLine, concedeLine, entryLine, rebuttalLine
} from '../src/converse.js';
import {
  absenceLine, channelCallbacks, describeGoal, ensureAdvancedState,
  goalFor, recordChannelMemory, slangLine, summaryFor
} from '../src/advanced.js';
import { ARCHETYPES, styleLine } from '../src/personality.js';
import {
  interventionText, memeText, progressionAnnouncements
} from '../src/v3.js';
import { batteryBackLine, batteryBreakLine } from '../src/realism.js';

// The blocklist. Each entry: [label, regex]. Add new corny tells
// here and every bank scanned below picks them up.
export const CORNY_PATTERNS = [
  ['xd/rawr/uwu', /\b(xd|rawr|uwu|owo)\b/i],
  ['dead slang sincere', /\b(yeet|dab|dabbing|on fleek)\b/i],
  // Late-2026 research: these read corny/dated used sincerely.
  // (Input recognition and brainrot-jokes-about-brainrot are the
  // only exceptions, and those banks aren't scanned as lines.)
  ['dead slang 2026',
    /\b(rizz|slay|bussin|sheesh|cheugy|demure|periodt|bruh|vibe check|no cap|its giving|it's giving|pookie)\b/i],
  ['sincere mid', /\bmid\b(?![-\s](game|sentence|day|night))/i],
  ['formulaic template',
    /\b(holds up|is solid|situation right now|talk rn is wild|defend that|standing on that)\b/i],
  ['fellow humans', /\b(fellow humans|greetings,? humans|hello fellow)\b/i],
  ['lets gooo', /\blets gooo+\b|\blets go,? team\b|\bgo team\b/i],
  ['motivational poster', /\b(you got this|you can do it|believe in yourself|dream big|never give up|stay positive|good vibes only)\b/i],
  ['praise-bot', /\b(amazing job|great job,? team|awesome sauce|weak sauce)\b/i],
  ['brainrot sincere', /\b(skibidi|gyatt|fanum)\b/i],
  ['party emoji', /🎉|✨|🌟|🥳/],
  ['energy-speak', /\b(main character|side quest) energy\b/i],
  ['aura farming', /\baura farming\b/i],
  ['touch grass', /\btouch grass\b/i],
  ['certified X', /\bcertified\b/i],
  ['in my era', /\bin my \w+ era\b/i],
  ['hits different', /\bhits? different\b/i],
  ['screaming hype', /\boh{3,}\b|\bchat is screaming\b/i],
  ['welcome committee', /\b(welcome (gang|squad|fam)|fresh blood|new face alert)\b/i],
  ['die on this hill', /\bdie on this hill\b/i],
  ['im team X', /\bim team\b/i],
  ['side quest', /\bside quests?\b/i],
  ['say less', /\bsay less\b/i],
  // Sincere "locked in" only: the internal mood name and slang
  // recognition lists are not lines anyone says.
  ['locked in sincere',
    /\b(im|i am|we|hes|shes|theyre|youre|stay|staying|get|got|being) locked[ -]in\b|\blocked[ -]in (rn|fr|mode)\b/i],
  // Wagering phrasing only. Slang "bet" as agreement ("bet, yes")
  // is normal chat and stays allowed.
  ['bets',
    /\b(place|placing|make|making|take|taking|hedge|hedging) (a |your |some )?bets?\b|\bbetting\b|\bbets are (open|closed)\b|\bprediction bets?\b/i]
];

// Stricter set for the v3 banks, where the bar is highest.
export const V3_CORNY_PATTERNS = [
  ['plot twist', /\bplot twist\b/i]
];

const emojiCount = (line) =>
  (String(line).match(/\p{Extended_Pictographic}/gu) ?? []).length
  + (String(line).match(/[0-9#*]️⃣/g) ?? []).length;

// Slang-stuffing guard for the banks in this file's scope: real
// people use slang sparsely, so 3+ slang tokens in one line is a
// costume, not a person. (Not applied to sampled game output,
// whose reasons come from lines.js.)
const SLANG_TOKENS = /\b(aura|cooked|rizz|cap|fr|ngl|lowkey|bet|glazing|glaze|tweaking|chopped|unc|ratio|locked in|crash out)\b/gi;
const slangCount = (line) => (String(line).match(SLANG_TOKENS) ?? []).length;

// Reusable: assertNotCorny(lines, 'bank name', { slang: true }).
// v3: true also applies V3_CORNY_PATTERNS. Null/empty entries are
// skipped so sampled generators that legitimately return null
// (concede, absence) can be fed in directly.
export function assertNotCorny(lines, label,
  { slang = false, v3 = false, maxLength = 140 } = {}) {
  const patterns = v3
    ? [...CORNY_PATTERNS, ...V3_CORNY_PATTERNS] : CORNY_PATTERNS;
  for (const line of lines) {
    if (line == null || line === '') continue;
    const text = String(line);
    for (const [name, re] of patterns) {
      assert.ok(!re.test(text), `${label}: ${name} in "${text}"`);
    }
    assert.ok(emojiCount(text) < 2,
      `${label}: 2+ emoji in "${text}"`);
    assert.ok(text.length <= maxLength,
      `${label}: over ${maxLength} chars (${text.length}) "${text}"`);
    if (slang) {
      assert.ok(slangCount(text) < 3,
        `${label}: slang-stuffed "${text}"`);
    }
  }
}

const fill = (line) => line
  .replaceAll('{name}', 'sam').replaceAll('{names}', 'sam jo')
  .replaceAll('{server}', '/uhh').replaceAll('{like}', 'ranked')
  .replaceAll('{other}', 'friday');

test('welcome banks are not corny', () => {
  assertNotCorny(
    [...WELCOME_LINES, ...WELCOME_BACK_LINES, ...WELCOME_GROUP_LINES,
      ...WELCOME_SIDE_LINES].map(fill),
    'welcome', { slang: true });
  // Sampled messages still name the joiner + ask something.
  for (let i = 0; i < 40; i++) {
    const msg = welcomeMessage(
      [{ id: 'u1', name: 'sam', mention: '@sam' }],
      { server: '/uhh', rng: seededRng(`welcome-${i}`) });
    assert.match(msg.text, /@sam/);
    assertNotCorny([msg.text], 'welcome sample');
  }
});

test('presence status bank is not corny', () => {
  const lines = [...STATUS_BANK.general, ...STATUS_BANK.sleeping];
  for (const group of [STATUS_BANK.mood, STATUS_BANK.niche,
    STATUS_BANK.time, STATUS_BANK.activity]) {
    for (const bank of Object.values(group)) lines.push(...bank);
  }
  assertNotCorny(lines.map((s) => s.text), 'presence', { slang: true });
  assertNotCorny([...GROGGY_LINES, ...MORNING_LINES], 'presence wake',
    { slang: true });
});

test('games lines are not corny (pairs + sampled output)', () => {
  assertNotCorny(WYR_PAIRS.flat(), 'wyr pairs', { slang: true });
  const cast = [
    { id: 'a', label: 'jarvis' }, { id: 'b', label: 'friday' },
    { id: 'c', label: 'edith' }, { id: 'd', label: 'karen' }
  ];
  for (let i = 0; i < 60; i++) {
    const rng = gameRng(`corny-${i}`);
    const poll = pollLines(cast, ['cats', 'dogs'], { rng });
    const lines = [
      ...wouldYouRather(cast, { rng }).lines,
      ...debateLines(cast, 'pineapple pizza', { rng, botSocial: {} }).lines,
      ...roastBattle(cast, { rng, vibe: 'chaotic' }),
      ...rateThing(cast, 'my setup', { rng, botSocial: {} }),
      poll.opener, ...poll.votes,
      storyOpener(cast, { rng }),
      { text: nextStoryLine(cast[1], { rng, cast }) }
    ];
    assertNotCorny(lines.map((l) => l.text), `games seed ${i}`);
  }
});

test('pack banks + sessions are not corny', () => {
  const bankLines = [
    ...Object.values(ROAST_BANKS).flat(), ...PACK_MEAN, ...PACK_BRUTAL
  ].map(fill);
  assertNotCorny(bankLines, 'pack banks', { slang: true });

  // Full sessions across vibes/seeds cover openers, hype,
  // callbacks, clapbacks, verdicts; stop/upset cover the exits.
  for (const vibe of ['chill', 'normal', 'chaotic']) {
    for (let i = 0; i < 25; i++) {
      const s = createPackSession({
        target: { id: 'u1', name: 'sam', likes: ['ranked'] },
        bots: ['jarvis', 'friday', 'edith', 'karen'],
        rounds: 16, rng: seededRng(`corny-pack-${vibe}-${i}`), vibe
      });
      const texts = [];
      let entry;
      while ((entry = s.next())) texts.push(entry.text);
      assertNotCorny(texts, `pack ${vibe} ${i}`, { slang: true });
    }
  }
  for (const reply of ['stop', 'uncle', 'im actually upset, that hurts',
    'lmao', 'nah wait actually listen',
    'ratio, you bots got negative aura and no rizz at all',
    'your comeback was mid and trash honestly']) {
    const s = createPackSession({
      target: { id: 'u1', name: 'sam', likes: ['ranked'] },
      bots: ['jarvis', 'friday', 'edith'],
      rounds: 10, rng: seededRng(`corny-exit-${reply}`)
    });
    s.next();
    const res = s.onTargetMessage(reply);
    const texts = res.line ? [res.line.text] : [];
    let entry;
    while ((entry = s.next())) texts.push(entry.text);
    assertNotCorny(texts, `pack exit "${reply}"`, { slang: true });
  }
});

test('trends niche lines are not corny', () => {
  const lines = [];
  for (const pack of Object.values(NICHES)) {
    lines.push(...pack.takes, ...pack.questions, ...pack.banter,
      ...pack.debate);
  }
  assertNotCorny(lines, 'trends niches', { slang: true });
  for (let i = 0; i < 40; i++) {
    assertNotCorny(
      [nicheBanter('jarvis', {
        rng: seededRng(`corny-trend-${i}`), ownerTrends: ['the update']
      })],
      'trends banter', { slang: true });
  }
});

test('brainrot terms only appear as jokes about brainrot', () => {
  // The one bank allowed to name them must be mocking, and no
  // niche line may use them sincerely (blocklist covers that).
  for (const line of BRAINROT_JOKES) {
    assert.match(line,
      /brainrot|jokes|seek help|older than|retire|is crazy/i, line);
    assert.ok(emojiCount(line) < 2 && line.length <= 140, line);
  }
});

// --- v3 banks -----------------------------------------------------
// Fixed dates/seeds everywhere: deterministic, no clock, no I/O.
const V3_DATES = [
  '2026-01-01', '2026-02-14', '2026-07-04',
  '2026-10-31', '2026-12-25', '2026-12-31'
].map((d) => new Date(`${d}T12:00:00Z`));
const V3_NOW = Date.UTC(2026, 11, 28, 12);

test('content lines are not corny (sampled generators)', () => {
  const lines = [];
  for (let i = 0; i < 60; i++) {
    const rng = seededRng(`corny-content-${i}`);
    const date = V3_DATES[i % V3_DATES.length];
    lines.push(
      pickIntervention({
        rng, cast: ['friday', 'edith'], date,
        inVc: i % 3 === 0, trends: ['the update']
      }).text,
      memeOfTheDay(date, rng).text,
      hotTake(null, rng).text,
      discussionPrompt({ rng, date, trends: ['the update'] }),
      seasonalLine(date, rng),
      vcGreeting('sam', null, rng),
      vcFarewell('sam', null, rng),
      vcSilencePrompt(rng),
      triviaIntro({ questions: 10 }, rng),
      triviaQuestionLine({
        index: 2, total: 10, question: 'capital of japan'
      }),
      triviaResultLine({ name: 'sam', correct: i % 2 === 0, score: 3 }, rng),
      triviaFinalLine({ winner: 'sam', score: 8 }, rng),
      contentEventAnnouncement(
        { kind: 'trivia', title: 'trivia night', when: 'friday', questions: 10 },
        rng),
      contentEventRecap({ kind: 'trivia', winner: 'sam', score: 8 }, rng),
      batteryBreakLine(rng),
      batteryBackLine(rng)
    );
    for (const kind of SOUNDBOARD_KINDS) {
      lines.push(soundboardBits(rng, kind).text);
    }
  }
  assertNotCorny(lines, 'content', { v3: true });
});

test('activity events + trivia bank are not corny', () => {
  const lines = [
    ...Object.values(EVENT_TYPES)
      .flatMap((e) => [e.label, e.description]),
    ...TRIVIA_BANK.flatMap((q) => [q.question, ...q.choices])
  ];
  for (const type of EVENT_TYPE_LIST) {
    for (let i = 0; i < 10; i++) {
      lines.push(
        eventAnnouncement(type, {
          topic: 'ranked', rng: seededRng(`corny-event-${type}-${i}`)
        }),
        eventRecap(type, { winner: 'sam' }));
    }
  }
  assertNotCorny(lines, 'activity', { v3: true });
});

test('generated intervention lines are dry (v3 glue)', () => {
  const lines = [];
  for (const kind of INTERVENTION_KINDS) {
    for (let i = 0; i < 10; i++) {
      const out = interventionText(kind, {
        bot: { label: 'friday' }, topic: 'ranked',
        rng: seededRng(`corny-intervention-${kind}-${i}`),
        date: V3_DATES[0]
      });
      assert.ok(out?.text, `intervention ${kind} produced no line`);
      lines.push(out.text);
    }
  }
  lines.push(memeText({ date: V3_DATES[0], rng: seededRng('corny-meme') }).text);
  assertNotCorny(lines, 'interventions', { v3: true });
});

test('progression profile/event lines are dry', () => {
  const state = {};
  ensureProgressionState(state, V3_NOW);
  recordActivity(state, {
    guildId: 'g', userId: 'u', source: 'chat', now: V3_NOW
  });
  const lines = [
    ...profileCard(state, { guildId: 'g', userId: 'u', name: 'sam' }).lines,
    ...TITLES.map((t) => t.title),
    ...ACHIEVEMENTS.flatMap((a) => [
      a.name, a.desc, achievementLine(a), badgeLine(a)
    ]),
    ...Object.values(XP_AWARDS).map((a) => a.label),
    levelUpLine(5),
    ...progressionAnnouncements({
      levelUp: true, toLevel: 5,
      newlyUnlocked: [ACHIEVEMENTS[0]],
      milestone: { streak: 7, clout: 50 }
    }, 'sam'),
    ...milestoneCheck({
      memberCount: 1000, prevCount: 999,
      messageCount: 100000, prevMessageCount: 99999
    }).map((m) => m.line),
    ...inactiveMembers(state, {
      guildId: 'g', now: V3_NOW,
      lastSeenMap: { u: V3_NOW - 27 * 86400000 }
    }).map((m) => m.line)
  ];
  // Onboarding is in-server only: every due step says so.
  for (let age = 0; age < 20; age++) {
    const step = onboardingStep({}, {
      guildId: 'g', userId: `u${age}`,
      joinedAt: V3_NOW - age * 86400000, now: V3_NOW,
      name: 'sam', rng: seededRng(`corny-onboard-${age}`)
    });
    if (!step) continue;
    assert.equal(step.channel, 'server');
    lines.push(step.line);
  }
  assertNotCorny(lines, 'progression', { v3: true });
});

test('converse entry/debate lines are not corny', () => {
  const lines = [];
  for (let i = 0; i < 40; i++) {
    const rng = seededRng(`corny-converse-${i}`);
    for (const style of ENTRY_STYLES) {
      lines.push(entryLine({
        style, topic: 'ranked', bot: { label: 'friday' }, rng
      }));
    }
    lines.push(
      rebuttalLine({
        bot: { label: 'friday' }, opponentPoint: 'ranked is fine', rng
      }),
      concedeLine({ bot: { label: 'friday' }, rng }),
      challengeLine({ label: 'friday' }, 'ranked is fine', rng)
    );
  }
  assertNotCorny(lines, 'converse', { v3: true });
});

test('advanced lines are not corny', () => {
  const state = {};
  ensureAdvancedState(state);
  recordChannelMemory(state, {
    channelId: 'c1', topic: 'ranked', joke: 'the ranked incident',
    event: 'sam lost ranked', userId: 'u', name: 'sam'
  });
  const lines = [
    ...channelCallbacks(state, 'c1', { rng: seededRng('corny-cb') }),
    summaryFor(state, 'c1')
  ];
  for (let i = 0; i < 40; i++) {
    const rng = seededRng(`corny-advanced-${i}`);
    lines.push(
      absenceLine(
        { level: 'close', absentDays: 9 },
        { name: 'sam', rng, now: V3_NOW }),
      slangLine('ranked incident', rng),
      describeGoal(goalFor(state,
        { id: `b${i}`, label: 'friday' }, { now: V3_NOW }))
    );
  }
  assertNotCorny(lines, 'advanced', { v3: true });
});

test('personality archetypes + styled lines are not corny', () => {
  assert.equal(ARCHETYPES.length, 10);
  const lines = ARCHETYPES.flatMap((a) => [
    a.label, a.blurb, ...a.catchphrases, ...a.topics
  ]);
  assertNotCorny(lines, 'archetypes', { v3: true, slang: true });
  const styled = [];
  for (const archetype of ARCHETYPES) {
    for (let i = 0; i < 20; i++) {
      styled.push(styleLine('ranked again, clockwork', {
        label: 'x', personality: { archetype: archetype.id }
      }, { rng: seededRng(`corny-style-${archetype.id}-${i}`) }));
    }
  }
  assertNotCorny(styled, 'styled lines', { v3: true });
});

test('lines core bank audit (legacy exceptions pinned)', () => {
  // The full core bank under the full blocklist, v3 patterns
  // included. A handful of pre-v3 cores still trip it; they are
  // pinned by exact text so any NEW corny core fails, and
  // cleaning a pinned one up just shrinks the list (subset
  // check, not equality). Do not add to this list — fix the line.
  const LEGACY = new Set([]);
  const cores = [
    ...Object.values(LINE_BANKS).flat(),
    ...LINE_OPENERS, ...LINE_TAILS
  ];
  assert.ok(cores.length > 2000, `core bank shrank: ${cores.length}`);
  const patterns = [...CORNY_PATTERNS, ...V3_CORNY_PATTERNS];
  for (const core of cores) {
    const text = String(core);
    assert.ok(text.length <= 140, `lines: over 140 chars "${text}"`);
    assert.ok(emojiCount(text) < 2, `lines: 2+ emoji in "${text}"`);
    for (const [name, re] of patterns) {
      if (re.test(text)) {
        assert.ok(LEGACY.has(text),
          `lines: ${name} in "${text}" (not a pinned legacy core)`);
      }
    }
  }
});
