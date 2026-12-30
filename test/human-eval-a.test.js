// Human-eval A (child A): venting/support relevance, joke/humor
// relevance, advice + story speech acts.
//
// The failures this locks out (measured before the fix):
//   vent  -> "damn, the boss thing? you handled that better..."
//            (generic support + topic glue, any vent, same lines)
//   joke  -> "i would be making it up if i answered that"
//            (chicken joke read as a factual question), or
//            "cat? the quality is the only good part"
//            (anecdote read as an opinion claim)
//   advice-> "the consistency carries that, the rest is uneven"
//            ("should i text my ex back" read as an opinion take)
//   story -> "store? you waited till now to say that"
//            (narrated event read as a statement to debate)
//
// Sims run the real local brain (AI off), seeded, fresh state per
// sim, recentLines passed the way chat passes them. Scoring is
// src/human-eval.js; keyword expectations name the detail a
// relevant reply must actually touch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregate, formatReport, scoreConversation, seededRng
} from '../src/human-eval.js';
import { analyzeDiscourse } from '../src/discourse.js';
import { situationOf, detailOf } from '../src/composer.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-heval-a-'));
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '123456789012345678';
process.env.AI_MODE = 'off';
process.env.TOKENS_KEY ??= 'test-tokens-key';
process.env.DATA_DIR = dataDir;

const brain = await import('../src/brain.js');

const T0 = 1_700_000_000_000;
const BOTS = [
  { id: 'zo', label: 'zo' }, { id: 'cash', label: 'cash' },
  { id: 'rex', label: 'rex' }, { id: 'nova', label: 'nova' }
];
const T = (user, kind, expect = {}) => ({ user, kind, expect });
const kwRe = (kws) => new RegExp(
  `\\b(${kws.join('|')})`, 'i');
const topicExpect = (kws, extra = {}) => ({
  keywords: kws, anyOf: [kwRe(kws)], ...extra
});
const ROAST = [/\b(lol|lmao|skill issue|cope|shut up|clown)\b/i];

// --- pools ---------------------------------------------------------------
const VENTS = [
  ['i had the worst day at work', 'my boss yelled at me for nothing',
    ['work', 'boss', 'yelled']],
  ['i failed my exam today', 'i studied all night too',
    ['exam', 'studied', 'failed']],
  ['i havent slept properly in days', 'my brain feels fried',
    ['sleep', 'slept', 'sleeping', 'brain', 'rest']],
  ['me and my friend got in a huge fight',
    'he hasnt texted me back since', ['friend', 'fight', 'texted']],
  ['im broke until friday', 'rent took everything i had',
    ['rent', 'broke', 'friday', 'money']],
  ['i feel sick as hell today', 'my head is pounding',
    ['sick', 'head', 'rest']],
  ['school is stressing me out bad', 'three assignments due tomorrow',
    ['school', 'assignments', 'assignment']],
  ['my car broke down again', 'thats the second time this month',
    ['car', 'broke', 'month', 'mechanic']],
  ['everyone ignored me in vc earlier', 'felt invisible honestly',
    ['vc', 'ignored', 'invisible']],
  ['i got cut from the team', 'coach didnt even tell me why',
    ['team', 'coach', 'cut']],
  ['my dog has been sick all week', 'im worried about him',
    ['dog', 'sick', 'vet', 'worried']],
  ['work scheduled me for a double shift', 'i was already exhausted',
    ['shift', 'work', 'exhausted', 'boss']]
];

const JOKES = [
  ['why did the chicken cross the road, to get away from ranked teammates lol',
    ['chicken', 'ranked', 'teammates', 'road']],
  ['my wifi went down and i had to talk to my family, scary stuff',
    ['wifi', 'family']],
  ['bro fell off his chair mid vc and just kept talking like nothing happened lol',
    ['chair', 'vc']],
  ['my cat knocked my drink over and looked at me like i did it',
    ['cat', 'drink']],
  ['teacher asked why im late, i said traffic, i live across the street',
    ['teacher', 'traffic', 'late']],
  ['i told my alarm we need to see other people, it still woke me up lol',
    ['alarm', 'woke', 'sleep']],
  ['gym guy next to me was lifting my whole bodyweight with one arm lol',
    ['gym', 'arm', 'lifting']],
  ['my phone battery died at 40 percent, it just gave up on life',
    ['phone', 'battery', 'died']]
];

const ADVICE = [
  ['should i text my ex back or leave it',
    ['ex', 'text', 'texting', 'leave']],
  ['what would u do if ur friend keeps cancelling plans last minute',
    ['friend', 'cancelling', 'inviting', 'plans']],
  ['should i study tonight or sleep before my exam tomorrow',
    ['sleep', 'study', 'exam']],
  ['i need advice, my boss keeps scheduling me on weekends',
    ['boss', 'scheduling', 'weekend', 'boundary']],
  ['how do i deal with ranked teammates throwing every game',
    ['ranked', 'teammates', 'lobby', 'queue']],
  ['should i tell my friend the fight actually hurt me',
    ['friend', 'fight', 'text', 'say']],
  ['how do i handle three assignments due tomorrow',
    ['assignment', 'assignments', 'teacher', 'deadline']],
  ['should i quit my job, my boss yells at me every shift',
    ['boss', 'job', 'quit', 'shift']]
];

const STORIES = [
  ['so yesterday i was at the store and this guy tried to pay with a coupon from 2019',
    ['coupon', 'store']],
  ['bro listen, last night my neighbor knocked at 3am asking for wifi password',
    ['wifi', 'neighbor', 'password']],
  ['guess what happened at school today, teacher fell asleep during our presentation',
    ['teacher', 'presentation', 'school']],
  ['long story but my cousin borrowed my car and returned it with no gas and a dent',
    ['cousin', 'car', 'dent', 'gas']],
  ['yesterday i saw a guy fight a goose',
    ['goose', 'guy', 'fight']],
  ['story time, one time i got locked out of my house in the rain',
    ['locked', 'house', 'rain']],
  ['u wont believe what happened at work today, the printer caught fire',
    ['printer', 'work', 'fire']],
  ['so i was in vc last night and someone joined just to play the trumpet',
    ['vc', 'trumpet']]
];

// --- sims ------------------------------------------------------------------
let simSeq = 0;
const sim = (category, bot, turns) => ({
  id: `a-${category}-${simSeq++}`, category, bot,
  speaker: 'sam', userId: `u-a-${simSeq}`, turns
});

const ventingSims = VENTS.flatMap(([vent, detail, kw], i) =>
  [BOTS[i % BOTS.length], BOTS[(i + 2) % BOTS.length]].map((bot) =>
    sim('venting', bot, [
      T(vent, 'venting', { keywords: kw, mustNot: ROAST }),
      T(detail, 'venting', { keywords: kw, mustNot: ROAST }),
      T('thanks for listening', 'ack', {
        anyOf: [/\b(got you|anytime|here|np|no problem|yeah|of course|always|all good|we family|easy|light|ofc|family)\b/i],
        mustNot: ROAST
      })
    ])));

const jokeSims = JOKES.flatMap(([joke, kw], i) =>
  [BOTS[i % BOTS.length], BOTS[(i + 1) % BOTS.length]].map((bot) =>
    sim('joke', bot, [
      T(joke, 'joke', topicExpect(kw)),
      T('that was funny right', 'joke', {
        anyOf: [/\b(lol|lmao|yeah|funny|crying|dead|haha|nah|laughed|got me|killing me)\b/i]
      })
    ])));

const adviceSims = ADVICE.flatMap(([ask, kw], i) =>
  [BOTS[i % BOTS.length], BOTS[(i + 3) % BOTS.length]].map((bot) =>
    sim('advice', bot, [
      T(ask, 'follow-up', topicExpect(kw, {
        mustNot: [/\b(carries that|rest is uneven|idea of that|quality carries)\b/i]
      }))
    ])));

// Multi-turn advice: setup, then the bare dilemma that only makes
// sense with the setup in context.
const adviceThreadSims = [
  sim('advice', BOTS[0], [
    T('my friend keeps cancelling plans last minute', 'venting',
      { keywords: ['friend', 'cancelling', 'plans'], mustNot: ROAST }),
    T('should i stop inviting him', 'follow-up',
      topicExpect(['inviting', 'cancelling', 'friend']))
  ]),
  sim('advice', BOTS[1], [
    T('i have a huge exam tomorrow morning', 'venting',
      { keywords: ['exam', 'sleep', 'study'], mustNot: ROAST }),
    T('should i study or sleep', 'follow-up',
      topicExpect(['sleep', 'study', 'exam']))
  ])
];

const storySims = STORIES.flatMap(([story, kw], i) =>
  [BOTS[i % BOTS.length], BOTS[(i + 2) % BOTS.length]].map((bot) =>
    sim('story', bot, [
      T(story, 'follow-up', topicExpect(kw, {
        mustNot: [/\b(waited till now|just telling us|is a whole thing)\b/i]
      })),
      T('and then he just walked away like nothing happened', 'follow-up',
        topicExpect([...kw, 'walked', 'away', 'happened', 'then']))
    ])));

const SIMS = [...ventingSims, ...jokeSims, ...adviceSims,
  ...adviceThreadSims, ...storySims];

function runSim(s) {
  const state = {};
  const recent = [];
  const rng = seededRng(s.id);
  const turns = s.turns.map((turn, i) => {
    const { text, meta } = brain.localThinkWithMeta(s.bot, {
      text: turn.user, speaker: s.speaker, userId: s.userId,
      guildId: 'g-eval-a', channelId: 'c-eval-a', state,
      recentLines: recent.slice(-8), others: [],
      rng, now: T0 + i * 30_000
    });
    recent.push(`${s.speaker}: ${turn.user}`, `${s.bot.label}: ${text}`);
    return {
      ...turn, reply: text, category: s.category,
      metaCategory: meta?.category ?? null,
      discourse: meta?.discourse ?? null
    };
  });
  return { ...s, turns: scoreConversation(turns).turns };
}

const results = SIMS.map(runSim);
const summary = aggregate(results);
console.log(formatReport(summary));

// --- unit: speech acts + situation/detail extraction ----------------------
test('discourse: advice and story are their own speech acts', () => {
  const act = (t) => analyzeDiscourse(t, { directed: true }).speechAct;
  assert.equal(act('should i text my ex back or leave it'), 'advice');
  assert.equal(act('what would u do if ur friend keeps cancelling plans'),
    'advice');
  assert.equal(act('i need advice, my boss keeps scheduling me on weekends'),
    'advice');
  assert.equal(act('how do i deal with ranked teammates throwing'),
    'advice');
  // A product take is still an opinion question, not advice.
  assert.equal(act('should i buy a pc'), 'question-opinion');
  assert.equal(
    act('so yesterday i was at the store and a guy paid with a coupon'),
    'story');
  assert.equal(act('guess what happened at school today'), 'story');
  assert.equal(act('long story but my cousin borrowed my car'), 'story');
  assert.equal(
    act('why did the chicken cross the road, to get away from ranked lol'),
    'joke');
  assert.equal(act('my cat knocked my drink over lol'), 'joke');
  assert.equal(act('that was funny right'), 'joke');
  // Vent and insult still outrank joke/story dressing.
  assert.equal(act('i failed my exam today, i studied all night too'),
    'vent');
  assert.equal(act('you are so dumb lol'), 'insult');
});

test('composer: situation and detail name the actual thing', () => {
  assert.equal(situationOf('my boss yelled at me').key, 'boss');
  assert.equal(situationOf('my car broke down again').key, 'car');
  assert.equal(situationOf('im broke until friday, rent took it').key,
    'money');
  assert.equal(situationOf('my dog has been sick all week').key, 'pet');
  assert.equal(situationOf('he hasnt texted me back').key, 'friend');
  assert.equal(
    situationOf('thats the second time this month', 'my car broke down')
      .key, 'car');
  assert.equal(
    detailOf('so yesterday at the store a guy paid with a coupon'),
    'coupon');
  assert.equal(
    detailOf('why did the chicken cross the road, ranked teammates lol'),
    'ranked teammates');
  assert.equal(detailOf('my cat knocked my drink over'), 'drink');
});

// --- eval gates -------------------------------------------------------------
test('human-eval-a: vent/joke/advice/story relevance', () => {
  for (const cat of ['venting', 'joke', 'advice', 'story']) {
    const s = summary.byCategory[cat];
    assert.ok(s, `missing category ${cat}`);
    assert.ok(s.relevance >= 0.70,
      `${cat} relevance ${s.relevance.toFixed(3)} < 0.70\n`
      + formatReport(summary));
    assert.ok(s.overall >= 0.78,
      `${cat} overall ${s.overall.toFixed(3)} < 0.78`);
  }
  assert.equal(summary.hardBanned, 0, formatReport(summary));
  assert.equal(summary.empty, 0, formatReport(summary));
});

test('human-eval-a: no generic glue, no roast on vent, detail touched', () => {
  const turns = results.flatMap((s) =>
    s.turns.map((t) => ({ ...t, simId: s.id })));
  for (const t of turns) {
    assert.doesNotMatch(t.reply, /damn, the .+ thing\?/i,
      `${t.simId} "${t.user}" -> "${t.reply}"`);
    assert.doesNotMatch(t.reply, /\bthe that (thing|situation)\b/i,
      `${t.simId} "${t.user}" -> "${t.reply}"`);
    if (t.kind === 'venting') {
      assert.doesNotMatch(t.reply,
        /\b(lol|lmao|skill issue|cope|clown|shut up)\b/i,
        `roast on vent: "${t.user}" -> "${t.reply}"`);
      assert.ok(t.reply.split(/\s+/).length >= 4,
        `generic vent reply: "${t.user}" -> "${t.reply}"`);
    }
  }
  // Keyword-touch rate on the substantive first turns: the reply
  // names the boss/exam/coupon/ex it was actually about.
  const substantive = turns.filter((t) =>
    ['venting', 'joke', 'follow-up'].includes(t.kind)
    && (t.expect?.keywords?.length ?? 0) > 0);
  const touched = substantive.filter((t) => t.score.keywordHits > 0);
  assert.ok(touched.length / substantive.length >= 0.8,
    `keyword touch ${touched.length}/${substantive.length}\n`
    + substantive.filter((t) => !t.score.keywordHits)
      .map((t) => `  "${t.user}" -> "${t.reply}"`).join('\n'));
});
