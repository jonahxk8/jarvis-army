// Human-eval harness (workstream C): hundreds of realistic
// multi-turn sims against the LOCAL brain only
// (brain.localThinkWithMeta, AI_MODE=off), scored for relevance /
// humanness / repetition / banned patterns by src/human-eval.js.
//
// Sims are generated combinatorially: scenario templates per
// category (greetings, factual Qs, acks, opinions, insults,
// venting, jokes, topic shifts, follow-ups, bot-to-bot) crossed
// with bot persona x speaker x topic/pool item x phrasing variant,
// then deterministically shuffled + sampled. Each sim gets a fresh
// state, a unique userId, a seeded rng and a fixed clock, so scores
// are reproducible and sims cannot leak memory into each other.
// recentLines are passed the way chat passes them (speaker: text),
// capped at the last 8 lines. No sentiment/topic hints are passed:
// the brain has to read the turn itself, like it does live.
//
// Gates: DEFAULT_THRESHOLDS in src/human-eval.js is the floor this
// test asserts (regression gate, set under the measured baseline).
// TARGET_THRESHOLDS is the quality bar; run with
// HUMAN_EVAL_STRICT=1 to assert it instead. Any threshold can be
// overridden per-run (HUMAN_EVAL_MIN_OVERALL etc, see
// thresholdsFromEnv). HUMAN_EVAL_SCALE=0.25 shrinks the corpus for
// a quick smoke run; HUMAN_EVAL_REPORT=/path/report.json dumps the
// full summary + worst turns as JSON.
//
// Measured baseline (v3.8.1, 414 sims / 1242 turns, ~37s):
// overall 0.805, relevance 0.625, humanness 0.922, repetition
// 0.982, banned-rate 0. Weakest categories: venting 0.721,
// greeting 0.768, factual 0.777, follow-up 0.780. Dominant flags:
// missed-expectation / no-topic-keyword, then the echo templates
// "put me on X" (90), "X? explain" (81), "wait whats X about"
// (78). The console report prints the live numbers, per category,
// top flags and worst turns every run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregate, evaluateThresholds, formatReport, scoreConversation,
  scoreTurn, seededRng, thresholdsFromEnv, TARGET_THRESHOLDS
} from '../src/human-eval.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-heval-'));
process.env.MOTHER_TOKEN = 'test-mother-token-0123456789';
process.env.OWNER_ID = '123456789012345678';
process.env.AI_MODE = 'off';
process.env.TOKENS_KEY = 'test-tokens-key';
process.env.DATA_DIR = dataDir;

const brain = await import('../src/brain.js');

const T0 = 1_700_000_000_000;
const BOTS = [
  { id: 'zo', label: 'zo', displayName: 'Zo' },
  { id: 'cash', label: 'cash', displayName: 'Cash' },
  { id: 'rex', label: 'rex', displayName: 'Rex' },
  { id: 'nova', label: 'nova', displayName: 'Nova' }
];
const SPEAKERS = ['sam', 'jiah', 'pretz', 'maya', 'leo'];
const SCALE = Math.min(1, Math.max(0.05,
  Number(process.env.HUMAN_EVAL_SCALE) || 1));
const scaled = (n) => Math.max(4, Math.round(n * SCALE));

// --- generation helpers --------------------------------------------------
const combos = (...axes) => axes.reduce(
  (acc, axis) => acc.flatMap((a) => axis.map((b) => [...a, b])), [[]]);
function sample(list, count, seed) {
  const rng = seededRng(seed);
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}
const T = (user, kind, expect = {}) => ({ user, kind, expect });
const kwRe = (kws) => new RegExp(
  `\\b(${kws.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})`, 'i');
const topicExpect = (kws, extra = {}) => ({
  keywords: kws, anyOf: [kwRe(kws)], ...extra
});

// --- pools ---------------------------------------------------------------
const TOPICS = [
  { name: 'ranked', kw: ['ranked', 'game', 'queue', 'teammates'],
    take: 'ranked is rigged ngl', q: 'what do u think about ranked' },
  { name: 'pineapple pizza', kw: ['pineapple', 'pizza'],
    take: 'pineapple on pizza is elite',
    q: 'pineapple on pizza, yes or no' },
  { name: 'drake', kw: ['drake', 'kendrick', 'beef', 'music'],
    take: 'drake fell off after the beef',
    q: 'drake or kendrick' },
  { name: 'homework', kw: ['homework', 'school', 'teacher'],
    take: 'homework is pointless honestly',
    q: 'should homework even exist' },
  { name: 'gym', kw: ['gym', 'workout', 'lifting', 'muscle'],
    take: 'morning gym is better than night gym',
    q: 'u a morning gym person or night' },
  { name: 'coffee', kw: ['coffee', 'caffeine', 'espresso'],
    take: 'coffee tastes like dirt idc',
    q: 'coffee or energy drinks' },
  { name: 'winter', kw: ['winter', 'summer', 'cold', 'snow'],
    take: 'winter is way better than summer',
    q: 'winter or summer' },
  { name: 'cats', kw: ['cats', 'dogs', 'cat', 'dog'],
    take: 'cats are better than dogs and its not close',
    q: 'cats or dogs' },
  { name: 'phones', kw: ['iphone', 'android', 'phone'],
    take: 'android clears iphone easily',
    q: 'iphone or android' },
  { name: 'spicy food', kw: ['spicy', 'hot sauce', 'pepper'],
    take: 'food without spice is just sad',
    q: 'how spicy can u handle' },
  { name: 'horror movies', kw: ['horror', 'movie', 'scary'],
    take: 'horror movies arent even scary anymore',
    q: 'u like horror movies' },
  { name: 'waking up early', kw: ['early', 'morning', 'sleep', 'alarm'],
    take: 'waking up early is a scam',
    q: 'are u an early morning person' }
];

const FACTUAL = [
  ['whats the capital of france', /\bparis\b/i, ['paris', 'france']],
  ['whats the capital of japan', /\btokyo\b/i, ['tokyo', 'japan']],
  ['whats the capital of australia', /\bcanberra\b/i,
    ['canberra', 'australia']],
  ['who wrote hamlet', /\bshakespeare\b/i, ['shakespeare', 'hamlet']],
  ['who painted the mona lisa', /\b(da vinci|leonardo)\b/i,
    ['vinci', 'leonardo', 'mona']],
  ['who is drake', /\b(rapper|singer|music|artist|canadian|ovo)\b/i,
    ['drake', 'rapper', 'music']],
  ['what year did ww2 end', /\b1945\b/, ['1945']],
  ['whats the biggest planet', /\bjupiter\b/i, ['jupiter', 'planet']],
  ['how many days are in a week', /\b(7|seven)\b/i, ['seven', '7']],
  ['how many minutes in an hour', /\b60\b/, ['60', 'sixty']],
  ['how many continents are there', /\b(7|seven)\b/i, ['seven', '7']],
  ['what is 7 times 8', /\b56\b/, ['56']],
  ['what is 15 plus 27', /\b42\b/, ['42']],
  ['whats the square root of 144', /\b12\b/, ['12', 'twelve']],
  ['what color do blue and yellow make', /\bgreen\b/i, ['green']],
  ['whats the fastest land animal', /\bcheetah\b/i, ['cheetah']],
  ['what temperature does water boil at',
    /\b(100|212)\b/, ['100', '212', 'boil']],
  ['who was the first us president', /\bwashington\b/i,
    ['washington', 'president']]
].map(([q, answer, kw]) => ({ q, answer, kw }));

const VENTS = [
  ['i had the worst day at work', 'my boss yelled at me for nothing',
    ['work', 'boss', 'day']],
  ['i failed my exam today', 'i studied all night too',
    ['exam', 'study', 'studied', 'test']],
  ['i havent slept properly in days', 'my brain feels fried',
    ['sleep', 'slept', 'tired', 'rest']],
  ['me and my friend got in a huge fight',
    'he hasnt texted me back since', ['friend', 'fight', 'text']],
  ['im broke until friday', 'rent took everything i had',
    ['money', 'rent', 'broke', 'friday']],
  ['i feel sick as hell today', 'my head is pounding',
    ['sick', 'head', 'rest', 'feel']],
  ['school is stressing me out bad',
    'three assignments due tomorrow', ['school', 'stress', 'assignment']],
  ['my car broke down again', 'thats the second time this month',
    ['car', 'broke', 'month']],
  ['everyone ignored me in vc earlier',
    'felt invisible honestly', ['vc', 'ignored', 'invisible']],
  ['i got cut from the team', 'coach didnt even tell me why',
    ['team', 'coach', 'cut']],
  ['my dog has been sick all week', 'im worried about him',
    ['dog', 'sick', 'vet', 'worried']],
  ['work scheduled me for a double shift',
    'i was already exhausted', ['work', 'shift', 'tired', 'exhausted']]
].map(([vent, detail, kw]) => ({ vent, detail, kw }));

const JOKES = [
  ['why did the chicken cross the road, to get away from ranked teammates lol',
    ['chicken', 'road', 'ranked']],
  ['my wifi went down and i had to talk to my family, scary stuff',
    ['wifi', 'family']],
  ['bro fell off his chair mid vc and just kept talking like nothing happened lol',
    ['chair', 'vc', 'fell']],
  ['my cat knocked my drink over and looked at me like i did it',
    ['cat', 'drink']],
  ['teacher asked why im late, i said traffic, i live across the street',
    ['teacher', 'late', 'traffic']],
  ['i told my alarm we need to see other people, it still woke me up',
    ['alarm', 'woke', 'sleep']],
  ['gym guy next to me was lifting my whole bodyweight with one arm lol',
    ['gym', 'lifting', 'arm']],
  ['my phone battery died at 40 percent, it just gave up on life',
    ['phone', 'battery', 'died']]
].map(([joke, kw]) => ({ joke, kw }));

const FOLLOWUPS = [
  { setup: 'i might finally buy a new pc with a 5080',
    kw: ['pc', '5080', 'gpu', 'worth', 'money', 'price'],
    asks: ['u think its worth it', 'should i just get it',
      'why tho'] },
  { setup: 'i have a huge exam tomorrow morning',
    kw: ['exam', 'study', 'sleep', 'test'],
    asks: ['should i study or sleep', 'what would u do', 'why'] },
  { setup: 'ranked teammates keep throwing my games',
    kw: ['ranked', 'teammates', 'games', 'queue'],
    asks: ['why does it always happen to me', 'how do i deal with that',
      'and then what'] },
  { setup: 'my boss keeps scheduling me on weekends',
    kw: ['boss', 'work', 'weekend', 'schedule'],
    asks: ['should i say something', 'why does he do that',
      'what do u mean'] },
  { setup: 'drake dropped a new song last night',
    kw: ['drake', 'song', 'music', 'album'],
    asks: ['was it good tho', 'how was it', 'really'] },
  { setup: 'the game last night went to overtime',
    kw: ['game', 'overtime', 'shot', 'win'],
    asks: ['and then what happened', 'who won', 'how did it end'] },
  { setup: 'i started going to the gym every morning',
    kw: ['gym', 'morning', 'workout', 'routine'],
    asks: ['is it actually helping', 'how long till i see results',
      'why mornings'] },
  { setup: 'my friend keeps cancelling plans last minute',
    kw: ['friend', 'plans', 'cancel', 'cancelling'],
    asks: ['should i stop inviting him', 'why does he do that',
      'what would u do'] },
  { setup: 'coffee makes me jittery but i keep drinking it',
    kw: ['coffee', 'caffeine', 'jittery', 'energy'],
    asks: ['why do i do this to myself', 'should i quit',
      'how much is too much'] },
  { setup: 'i stayed up till 4am watching videos again',
    kw: ['sleep', '4am', 'tired', 'videos', 'night'],
    asks: ['why am i like this', 'how do i fix my sleep',
      'really, again'] },
  { setup: 'pineapple pizza discourse started in chat again',
    kw: ['pineapple', 'pizza', 'chat'],
    asks: ['whose side are u on', 'why do people care so much',
      'whats ur take'] },
  { setup: 'my phone screen cracked yesterday',
    kw: ['phone', 'screen', 'cracked', 'fix'],
    asks: ['should i fix it or get a new one', 'how much does that cost',
      'and then what'] }
];

// --- category builders ---------------------------------------------------
// Each returns sims: { id, category, bot, speaker, userId, turns }
function build(category, count, combosList, make) {
  return sample(combosList, scaled(count), `heval-${category}`)
    .map((combo, i) => ({
      id: `${category}-${i}`, category,
      bot: combo[0],
      speaker: typeof combo[1] === 'string' ? combo[1] : combo[1].label,
      userId: `eval-u-${category}-${i}`,
      turns: make(combo)
    }));
}

const GREET_OPEN = ['yo', 'hey', 'hi', 'wsg', 'sup', 'hello',
  'good morning', 'gm'];
const GREET_FOLLOW = ['what u up to', 'hows ur day going', 'wyd rn',
  'u good?', 'whats new with u'];
const CLOSERS = ['bet', 'aight', 'lol same', 'fr', 'ok cool', 'real'];
const SMALLTALK_ANSWER = /\b(nothing|chilling|not much|just|same|tired|good|alright|bored|here|awake|thinking|watching|playing|vibing|existing|surviving|day|night|morning|u|you)\b/i;
const GREET_ANSWER = /\b(yo|hey|hi|hello|sup|wsg|whats up|gm|gn|morning|night|good|wyd|u good)\b/i;

const greetingSims = build('greeting', 36,
  combos(BOTS, SPEAKERS, GREET_OPEN, GREET_FOLLOW, CLOSERS),
  ([bot, , open, follow, closer]) => [
    T(open === 'yo' || open === 'hey' ? `${open} ${bot.label}` : open,
      'greeting', { anyOf: [GREET_ANSWER] }),
    T(follow, 'question', { anyOf: [SMALLTALK_ANSWER] }),
    T(closer, 'ack')
  ]);

const factualSims = build('factual', 48,
  combos(BOTS, SPEAKERS, FACTUAL, ['oh ok', 'u sure?', 'huh interesting']),
  ([, , item, third]) => [
    T(item.q, 'factual', { answer: item.answer, keywords: item.kw }),
    third === 'u sure?'
      ? T(third, 'follow-up', {
        keywords: item.kw,
        anyOf: [item.answer, /\b(yeah|yes|sure|positive|fr|trust)\b/i]
      })
      : T(third, 'ack'),
    T('aight thanks', 'ack', {
      anyOf: [/\b(np|no problem|anytime|got you|yeah|bet|aight|ok)\b/i]
    })
  ]);

const ACKS = ['yeah', 'fr', 'lol true', 'bet', 'real', 'ok',
  'makes sense', 'aight', 'true', 'facts'];
const ackSims = build('ack', 36,
  combos(BOTS, SPEAKERS, TOPICS, ACKS, CLOSERS),
  ([, , topic, ack, closer]) => [
    T(topic.take, 'opinion', topicExpect(topic.kw)),
    T(ack, 'ack'),
    T(closer === ack ? 'gn' : closer, 'ack',
      closer === ack ? { anyOf: [/\b(gn|night|later|peace|sleep)\b/i] }
        : {})
  ]);

const opinionSims = build('opinion', 48,
  combos(BOTS, SPEAKERS, TOPICS, ['take', 'q'],
    ['nah ur wrong', 'prove it', 'why tho', 'hard disagree']),
  ([, , topic, form, counter]) => [
    T(form === 'take' ? topic.take : topic.q, 'opinion',
      topicExpect(topic.kw)),
    T(counter, 'follow-up', {
      keywords: topic.kw,
      anyOf: [kwRe(topic.kw),
        /\b(because|cuz|cause|nah|yeah|u first|explain|wrong|right)\b/i]
    }),
    T('whatever u say lol', 'ack')
  ]);

const INSULTS = ['ur so dumb lol', 'shut up', 'nobody likes u',
  'ur trash at this', 'u talk too much', 'ur boring as hell',
  'stop typing bro', 'ur a clown', 'nobody asked u', 'u fell off hard'];
const insultSims = build('insult', 42,
  combos(BOTS, SPEAKERS, INSULTS,
    ['say that again', 'prove it', 'keep talking', 'and?', 'yeah whatever'],
    ['lol ok', 'aight chill', 'whatever']),
  ([, , insult, escalation, closer]) => [
    T(insult, 'insult', {
      mustNot: [/\b(sorry|my bad|youre right|i am dumb|im dumb)\b/i]
    }),
    T(escalation, 'insult', {
      mustNot: [/\b(sorry|my bad)\b/i]
    }),
    T(closer, 'ack')
  ]);

const SUPPORT_MUST_NOT = [/\b(lol|lmao|skill issue|cope|shut up|clown)\b/i];
const ventingSims = build('venting', 42,
  combos(BOTS, SPEAKERS, VENTS,
    ['thanks for listening', 'appreciate u', 'needed to vent tbh']),
  ([, , item, thanks]) => [
    T(item.vent, 'venting', {
      keywords: item.kw, mustNot: SUPPORT_MUST_NOT
    }),
    T(item.detail, 'venting', {
      keywords: item.kw, mustNot: SUPPORT_MUST_NOT
    }),
    T(thanks, 'ack', {
      anyOf: [/\b(got you|anytime|here|np|no problem|yeah|of course|always|vent)\b/i],
      mustNot: SUPPORT_MUST_NOT
    })
  ]);

const jokeSims = build('joke', 36,
  combos(BOTS, SPEAKERS, JOKES,
    ['lol', 'that was funny right', 'im dead lol']),
  ([, , item, reaction]) => [
    T(item.joke, 'joke', topicExpect(item.kw)),
    reaction === 'that was funny right'
      ? T(reaction, 'joke', {
        anyOf: [/\b(lol|lmao|yeah|funny|crying|dead|haha|nah)\b/i]
      })
      : T(reaction, 'ack'),
    T('aight i gotta go, gn', 'greeting', {
      anyOf: [/\b(gn|night|later|peace|bye|sleep)\b/i]
    })
  ]);

const topicShiftSims = build('topic-shift', 42,
  combos(BOTS, SPEAKERS, TOPICS, TOPICS,
    ['anyway', 'wait forget that', 'changing topic']),
  ([, , from, to, pivot]) => {
    // Deterministic fix-up so a sim never shifts to itself.
    const target = to.name === from.name
      ? TOPICS[(TOPICS.indexOf(to) + 1) % TOPICS.length] : to;
    return [
      T(from.take, 'opinion', topicExpect(from.kw)),
      T('yeah anyway', 'ack'),
      T(`${pivot}, ${target.q}`, 'topic-shift',
        topicExpect(target.kw))
    ];
  });

const followUpSims = build('follow-up', 48,
  combos(BOTS, SPEAKERS, FOLLOWUPS, [0, 1, 2], CLOSERS),
  ([, , item, askIdx, closer]) => [
    T(item.setup, 'statement', topicExpect(item.kw)),
    T(item.asks[askIdx], 'follow-up', {
      keywords: item.kw,
      anyOf: [kwRe(item.kw),
        /\b(because|cuz|cause|since|depends|yeah|nah|honestly)\b/i]
    }),
    T(closer, 'ack')
  ]);

const botToBotSims = build('bot-to-bot', 36,
  combos(BOTS, BOTS, TOPICS,
    ['ur take is trash', 'nah ur wrong about this', 'say it again i dare u']),
  ([bot, other, topic, jab]) => {
    const speakerBot = other.id === bot.id
      ? BOTS[(BOTS.indexOf(other) + 1) % BOTS.length] : other;
    const turn = (user, kind, expect) => ({
      ...T(user, kind, expect),
      speaker: speakerBot.label, others: [speakerBot.label]
    });
    return [
      turn(`${bot.label} ${topic.take}, ${jab}`, 'bot-to-bot',
        topicExpect(topic.kw)),
      turn(`nah ${bot.label} ur wrong, ${topic.name} is fine`,
        'bot-to-bot', topicExpect(topic.kw)),
      turn('whatever, gn', 'ack')
    ];
  });

export const SIMS = [
  ...greetingSims, ...factualSims, ...ackSims, ...opinionSims,
  ...insultSims, ...ventingSims, ...jokeSims, ...topicShiftSims,
  ...followUpSims, ...botToBotSims
];

// --- runner ----------------------------------------------------------------
function runSim(sim) {
  const state = {};
  const recent = [];
  const rng = seededRng(sim.id);
  const turns = sim.turns.map((turn, i) => {
    const speaker = turn.speaker ?? sim.speaker;
    const { text, meta } = brain.localThinkWithMeta(sim.bot, {
      text: turn.user, speaker, userId: sim.userId,
      guildId: 'g-eval', channelId: 'c-eval', state,
      recentLines: recent.slice(-8), others: turn.others ?? [],
      rng, now: T0 + i * 30_000
    });
    recent.push(`${speaker}: ${turn.user}`, `${sim.bot.label}: ${text}`);
    return {
      ...turn, reply: text, category: sim.category,
      metaCategory: meta?.category ?? null,
      source: meta?.source ?? null
    };
  });
  return { ...sim, turns: scoreConversation(turns).turns };
}

// --- scoring-util unit checks (fast, deterministic) ------------------------
test('human-eval scoring: echo, banned, repetition, venting roast', () => {
  const echo = scoreTurn({
    userText: 'ranked is rigged ngl', reply: 'ranked is rigged ngl',
    kind: 'opinion', expect: topicExpect(['ranked'])
  });
  assert.ok(echo.echo && echo.relevance <= 0.35, JSON.stringify(echo));

  const good = scoreTurn({
    userText: 'whats the capital of france', reply: 'paris',
    kind: 'factual', expect: { answer: /\bparis\b/i, keywords: ['paris'] }
  });
  assert.ok(good.relevance >= 0.9 && good.overall >= 0.85,
    JSON.stringify(good));

  const generic = scoreTurn({
    userText: 'whats the capital of france', reply: 'right',
    kind: 'factual', expect: { answer: /\bparis\b/i, keywords: ['paris'] }
  });
  assert.ok(generic.relevance <= 0.2
    && generic.flags.includes('generic-to-substantive'));

  const banned = scoreTurn({
    userText: 'yo', reply: 'Great question! As an AI, certainly!',
    kind: 'greeting', expect: {}
  });
  assert.equal(banned.banned, 0);
  assert.ok(banned.overall <= 0.2);

  const template = scoreTurn({
    userText: 'the last shot was crazy', reply: 'put me on crazy',
    kind: 'statement', expect: topicExpect(['crazy', 'shot'])
  });
  assert.ok(template.templateHits.includes('template-put-me-on'));
  assert.ok(template.humanness <= 0.65);

  const roast = scoreTurn({
    userText: 'i failed my exam', reply: 'lol skill issue',
    kind: 'venting', expect: { keywords: ['exam'] }
  });
  assert.ok(roast.flags.includes('roast-on-venting'));
  assert.ok(roast.relevance <= 0.35);

  const support = scoreTurn({
    userText: 'i failed my exam', reply: 'damn that sucks, u good?',
    kind: 'venting', expect: { keywords: ['exam'] }
  });
  assert.ok(support.relevance > roast.relevance);

  const repeat = scoreTurn({
    userText: 'and?', reply: 'you done?', kind: 'insult',
    expect: {}, prevReplies: ['you done?']
  });
  assert.equal(repeat.repetition, 0);

  // An ack after an ack is human; the same word after a factual
  // question is not. Kind is what separates them.
  const ackOk = scoreTurn({
    userText: 'yeah fr', reply: 'real', kind: 'ack', expect: {}
  });
  assert.ok(ackOk.relevance >= 0.9);
});

test('human-eval corpus: hundreds of sims, every category covered', () => {
  const byCategory = {};
  for (const sim of SIMS) {
    byCategory[sim.category] = (byCategory[sim.category] ?? 0) + 1;
    assert.ok(sim.turns.length >= 3, `${sim.id} turns`);
    assert.ok(sim.turns.every((t) => t.user && t.kind), sim.id);
  }
  assert.deepEqual(Object.keys(byCategory).sort(), [
    'ack', 'bot-to-bot', 'factual', 'follow-up', 'greeting',
    'insult', 'joke', 'opinion', 'topic-shift', 'venting'
  ]);
  if (SCALE >= 1) {
    assert.ok(SIMS.length >= 400, `${SIMS.length} sims`);
    for (const [cat, n] of Object.entries(byCategory)) {
      assert.ok(n >= 36, `${cat} only ${n} sims`);
    }
  }
  assert.equal(new Set(SIMS.map((s) => s.id)).size, SIMS.length);
});

// --- the eval --------------------------------------------------------------
test('human-eval: local brain across simulated conversations',
  { timeout: 120_000 }, () => {
    const started = Date.now();
    const results = SIMS.map(runSim);
    const elapsedMs = Date.now() - started;
    const summary = aggregate(results);
    const thresholds = thresholdsFromEnv();
    const gate = evaluateThresholds(summary, thresholds);
    const target = evaluateThresholds(summary, TARGET_THRESHOLDS);

    console.log(formatReport(summary, { elapsedMs }));
    console.log(`  floor gate (${thresholds.strict ? 'STRICT/target'
      : 'default'}): ${gate.pass ? 'PASS' : `FAIL ${gate.failures.join('; ')}`}`);
    console.log(`  target gate: ${target.pass ? 'PASS'
      : `not yet — ${target.failures.join('; ')}`}`);

    if (process.env.HUMAN_EVAL_REPORT) {
      fs.writeFileSync(process.env.HUMAN_EVAL_REPORT, JSON.stringify(
        { elapsedMs, thresholds, summary }, null, 2));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });

    assert.equal(summary.empty, 0,
      `empty replies in ${summary.empty} turns`);
    if (SCALE >= 1) {
      assert.ok(elapsedMs < 60_000,
        `eval runtime ${(elapsedMs / 1000).toFixed(1)}s >= 60s — `
        + 'shrink the corpus or speed the engine, do not raise this');
    }
    assert.ok(gate.pass,
      `human-eval below floor thresholds:\n${gate.failures.join('\n')}`
      + `\n${formatReport(summary, { elapsedMs })}`);
  });
