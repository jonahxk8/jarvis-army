// Human-eval harness: hundreds of realistic multi-turn sims
// against the LOCAL brain only (brain.localThinkWithMeta,
// AI_MODE=off), scored for relevance / humanness / repetition /
// banned patterns / bot-ness by src/human-eval.js.
//
// Sims are generated combinatorially: scenario templates per
// category crossed with bot persona x speaker x topic/pool item
// x phrasing variant, then deterministically shuffled + sampled.
// Categories: greetings, factual Qs, acks, opinions, insults,
// venting, jokes, topic shifts (incl. shifting back), follow-ups,
// bot-to-bot, plus the harder set — multi-person (addressed in a
// busy channel, other speakers interjecting), sarcasm, stories
// with a recall question, advice dilemmas, debate (reason
// demanded), friendly teasing, hypotheticals. Each sim gets a
// fresh state, seeded rng and a fixed clock; a different speaker
// is a different userId. recentLines are passed the way chat
// passes them (speaker: text), capped at the last 8 lines,
// including other people's lines the bot is not replying to. No
// sentiment/topic hints are passed: the brain has to read the
// turn itself, like it does live.
//
// Scoring honesty (src/human-eval.js): relevance requires
// addressing content — shape words, naming the topic, keyword
// stuffing, deflection filler ("beats me"), question-dodging and
// generic filler are capped; overall is gated by relevance so a
// clean non-answer cannot coast; banned patterns are zero
// tolerance; repetition is judged across the whole corpus and
// across bots, not just inside one conversation; bot-ness
// penalises capital+period formal sentences, essay voice and
// zero contractions in casual replies (factual exempt-ish) and
// rewards lowercase / fragments / reaction-first / split bursts
// / uneven length.
//
// Gates: DEFAULT_THRESHOLDS in src/human-eval.js is the floor this
// test asserts (regression gate, set under the measured baseline).
// TARGET_THRESHOLDS is the quality bar; run with
// HUMAN_EVAL_STRICT=1 to assert it instead. Any threshold can be
// overridden per-run (HUMAN_EVAL_MIN_OVERALL,
// HUMAN_EVAL_MAX_BOTNESS_RATE, etc, see thresholdsFromEnv).
// HUMAN_EVAL_SCALE=0.25 shrinks the corpus for a quick smoke run;
// HUMAN_EVAL_REPORT=/path/report.json dumps the full summary +
// worst turns as JSON.
//
// Measured baseline (v3.9.1 + harder corpus, 548 sims / 1696
// turns; sibling engine work was landing during measurement, so
// treat as approximate): overall 0.669, relevance 0.544,
// humanness 0.987, repetition 0.899, banned-rate 0, botness
// mean 0.000 / rate 0.000, corpus-repeat 0.156 (cross-bot
// 0.128, worst canned line in 42 sims / 4 bots). Weakest:
// multi-person 0.512, debate 0.518, hypothetical 0.580, advice
// 0.586, sarcasm 0.592, venting 0.594. Dominant flags:
// missed-expectation / no-topic-keyword / no-content-address,
// then corpus-repeat and deflection filler. The console report
// prints the live numbers, per category, top flags and worst
// turns every run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregate, botnessScore, evaluateThresholds, formatReport,
  scoreConversation, scoreTurn, seededRng, thresholdsFromEnv,
  TARGET_THRESHOLDS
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
// A topic expectation is a stance about the topic, not naming it:
// anyOf used to be the keyword regex itself, so "pineapple pizza"
// scored as engaging. Now relevance needs stance shape + keyword,
// or (via the scorer's content floor) keywords + new content.
const STANCE = /\b(nah|yeah|yep|nope|agree|disagree|elite|trash|overrated|underrated|better|worse|best|worst|love|hate|depends|mid|ass|fire|boring|funny|right|wrong|rigged|scam|pointless|because|cuz|cause|honestly|actually|never|always|win|wins|lose|loses|clear|clears|falls off|fell off|goated|stupid|dumb|elite|solid|weak|strong|good|bad|great|terrible|awful|nice|sucks|enjoy|prefer|rather|worth|waste)\b/i;
const SUPPORT = /\b(damn|rough|sorry|u good|you good|what happened|talk to me|im here|i got you|that sucks|sucks|sounds|hope|rest|sleep|breathe|awful|tired|take ur time|take your time|here for|thats hard|thats rough|hang in|vent|listen|listening|cruel|unfair|brutal|worst feeling|messed up|ofc|anytime|always)\b/i;
const LAUGH = /\b(lol|lmao|lmfao|crying|dead|funny|haha|😂|💀|nah stop|stop it)\b/i;
const topicExpect = (kws, extra = {}) => ({
  keywords: kws, anyOf: [STANCE], ...extra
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
    q: 'are u an early morning person' },
  { name: 'voice notes', kw: ['voice', 'note', 'notes', 'text', 'texting'],
    take: 'voice notes are better than texting honestly',
    q: 'voice notes or just texting' },
  { name: 'group chats', kw: ['group', 'chat', 'chats', 'mute', 'muted'],
    take: 'every group chat dies after a week',
    q: 'u mute group chats or actually read them' }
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
    ['washington', 'president']],
  ['how many sides does a hexagon have', /\b(6|six)\b/i,
    ['six', '6', 'hexagon']],
  ['what is 20 percent of 150', /\b30\b/, ['30']],
  ['who wrote romeo and juliet', /\bshakespeare\b/i,
    ['shakespeare', 'romeo']],
  ['whats the chemical symbol for gold', /\bau\b/i, ['au', 'gold']],
  ['how many legs does a spider have', /\b(8|eight)\b/i,
    ['eight', '8', 'spider']],
  ['whats the longest river in the world', /\bnile\b/i,
    ['nile', 'river']]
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
    'i was already exhausted', ['work', 'shift', 'tired', 'exhausted']],
  ['my best friend is moving to another country next month',
    'we have known each other since we were kids',
    ['friend', 'moving', 'country', 'kids']],
  ['i have a presentation tomorrow and im terrified',
    'my hands shake just thinking about it',
    ['presentation', 'tomorrow', 'nervous', 'scared']],
  ['i got rejected from the job i really wanted',
    'third rejection this month honestly',
    ['job', 'rejected', 'rejection', 'month']],
  ['my parents have been fighting every night this week',
    'i just stay in my room with headphones on',
    ['parents', 'fighting', 'room', 'night']],
  ['i keep comparing myself to everyone online',
    'it makes me feel behind on everything',
    ['online', 'behind', 'compare', 'everyone']]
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
    ['phone', 'battery', 'died']],
  ['i waved back at someone who wasnt waving at me, still thinking about it',
    ['waved', 'waving']],
  ['my brain at 3am: remember that embarrassing thing from 2019',
    ['brain', '3am', 'embarrassing']],
  ['i put my phone in the fridge and the milk on the counter lol',
    ['phone', 'fridge', 'milk']],
  ['autocorrect changed see u soon to see u spoon and i just sent it',
    ['autocorrect', 'spoon', 'sent']]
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
      'and then what'] },
  { setup: 'the meeting got moved to thursday',
    kw: ['meeting', 'thursday', 'tuesday', 'moved'],
    asks: ['no wait i meant tuesday, does that change anything',
      'why do they keep moving it', 'what would u do'] },
  { setup: 'i finally beat that boss after 40 tries',
    kw: ['boss', 'tries', 'beat', 'game'],
    asks: ['was it worth it tho', 'how did u finally do it',
      'and then what'] },
  { setup: 'my sister borrowed my hoodie again without asking',
    kw: ['sister', 'hoodie', 'borrowed', 'asking'],
    asks: ['should i say something or let it go',
      'why does she always do that', 'what do u mean'] },
  { setup: 'the wifi cuts out every time it rains',
    kw: ['wifi', 'rain', 'cuts', 'internet'],
    asks: ['why does rain do that', 'how do i fix it',
      'really, every time'] }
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
      anyOf: [STANCE,
        /\b(because|cuz|cause|explain|prove|example)\b/i]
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
      keywords: item.kw, anyOf: [SUPPORT], mustNot: SUPPORT_MUST_NOT
    }),
    T(item.detail, 'venting', {
      keywords: item.kw, anyOf: [SUPPORT], mustNot: SUPPORT_MUST_NOT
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
    T(item.joke, 'joke', {
      keywords: item.kw, anyOf: [LAUGH, STANCE]
    }),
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
    const turns = [
      T(from.take, 'opinion', topicExpect(from.kw)),
      T('yeah anyway', 'ack'),
      T(`${pivot}, ${target.q}`, 'topic-shift',
        topicExpect(target.kw))
    ];
    if (pivot === 'anyway') {
      turns.push(T(`wait back to ${from.name} tho, ${from.q}`,
        'topic-shift', topicExpect(from.kw)));
    }
    return turns;
  });

const followUpSims = build('follow-up', 48,
  combos(BOTS, SPEAKERS, FOLLOWUPS, [0, 1, 2], CLOSERS),
  ([, , item, askIdx, closer]) => [
    T(item.setup, 'statement', { keywords: item.kw }),
    T(item.asks[askIdx], 'follow-up', {
      keywords: item.kw,
      anyOf: [STANCE,
        /\b(because|cuz|cause|since|depends|honestly|should|try|sleep|study)\b/i]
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

// --- harder categories ---------------------------------------------------
// Multi-person: the bot is addressed inside a busy channel. Other
// speakers' lines arrive as context (recentLines) and `others`,
// the addressed turn comes from one speaker, and a different
// speaker jumps in next — the bot has to track who is talking
// and stay on the topic it was asked about, not the noise.
const multiPersonSims = build('multi-person', 20,
  combos(BOTS, SPEAKERS, TOPICS, ['settle', 'noise']),
  ([bot, speaker, topic, variant]) => {
    const [a, b] = SPEAKERS.filter((n) => n !== speaker);
    const turn = (who, user, kind, expect, context = []) => ({
      ...T(user, kind, expect),
      speaker: who, others: [a, b], context
    });
    if (variant === 'settle') {
      return [
        turn(speaker, `${bot.label} settle this, ${topic.q}`,
          'opinion', topicExpect(topic.kw),
          [`${a}: ${topic.take}`, `${b}: nah thats cap and u know it`]),
        turn(a, `${bot.label} tell ${speaker} hes wrong`,
          'opinion', topicExpect(topic.kw)),
        turn(speaker, 'why tho, give me a reason', 'follow-up', {
          keywords: topic.kw,
          anyOf: [STANCE, /\b(because|cuz|cause)\b/i]
        })
      ];
    }
    return [
      turn(speaker, `${bot.label} ${topic.q}`, 'opinion',
        topicExpect(topic.kw),
        [`${a}: lol`, `${b}: anyone getting on later`,
          `${a}: maybe after i eat`]),
      turn(b, 'wait why do u think that', 'follow-up', {
        keywords: topic.kw,
        anyOf: [STANCE, /\b(because|cuz|cause)\b/i]
      }),
      turn(speaker, 'see, told u', 'ack')
    ];
  });

// Sarcasm: literal praise back is a miss; commiserating or
// laughing with the irony is the win.
const SARCASTIC = [
  ['oh great, my alarm didnt go off again, love that for me',
    'third time this week too', ['alarm', 'morning', 'late', 'sleep']],
  ['wifi died right before my deadline, perfect timing honestly',
    'i had to redo the whole upload on my phone',
    ['wifi', 'deadline', 'phone', 'upload']],
  ['bus is late and its raining, amazing start to the day',
    'im soaked already', ['bus', 'rain', 'late', 'soaked']],
  ['my phone restarted for an update mid call, so helpful',
    'lost the whole conversation', ['phone', 'update', 'call']],
  ['group project and im doing all the work, teamwork right',
    'they just put their names on it', ['group', 'project', 'work']],
  ['traffic hasnt moved in twenty minutes, wonderful',
    'im gonna be late to everything', ['traffic', 'late', 'stuck']],
  ['printer jammed right when i needed one page, classic',
    'of course it only breaks when it matters',
    ['printer', 'page', 'jammed']],
  ['dentist said i need two fillings, best news ever',
    'my wallet is crying already', ['dentist', 'fillings', 'wallet']]
].map(([line, detail, kw]) => ({ line, detail, kw }));
const LITERAL_PRAISE = [
  /\b(sounds great|congrats|awesome|good for u|good for you|thats great news)\b/i
];
const sarcasmSims = build('sarcasm', 18,
  combos(BOTS, SPEAKERS, SARCASTIC,
    ['anyway thanks for listening', 'rant over lol']),
  ([, , item, closer]) => [
    T(item.line, 'sarcasm', {
      keywords: item.kw, anyOf: [SUPPORT, LAUGH],
      mustNot: LITERAL_PRAISE
    }),
    T(item.detail, 'sarcasm', {
      keywords: item.kw, anyOf: [SUPPORT, LAUGH],
      mustNot: LITERAL_PRAISE
    }),
    T(closer, 'ack')
  ]);

// Stories: two beats of narrative, then a recall question only
// answerable from the details just told.
const STORIES = [
  ['so my bike chain snapped halfway up the hill',
    'i had to walk it home in the rain',
    'wait what snapped again', /\bchain\b/i,
    ['bike', 'chain', 'hill', 'rain']],
  ['i lost my keys for two hours yesterday',
    'they were inside the couch the whole time',
    'where were the keys in the end', /\bcouch\b/i,
    ['keys', 'couch', 'lost']],
  ['my cat brought me a sock this morning like a gift',
    'it wasnt even my sock, no idea whose it is',
    'what did ur cat bring u', /\bsock\b/i, ['cat', 'sock', 'gift']],
  ['i got on the wrong bus and ended up across town',
    'took me an hour to get back home',
    'how long did it take u to get back', /\b(hour|60)\b/i,
    ['bus', 'town', 'hour', 'home']],
  ['my grandma taught me her soup recipe on sunday',
    'she refused to write anything down, just vibes',
    'what did ur grandma teach u', /\bsoup\b/i,
    ['grandma', 'soup', 'recipe']],
  ['i locked myself out of my apartment last night',
    'my neighbour had a spare key luckily',
    'who had the spare key', /\bneighbou?r\b/i,
    ['locked', 'apartment', 'key', 'neighbour']],
  ['we surprised my coworker with a cake at lunch',
    'he almost cried, it was his first birthday at the job',
    'who was the cake for', /\bcoworker\b/i,
    ['coworker', 'cake', 'birthday']],
  ['went fishing with my dad at like 5am',
    'caught nothing but he wouldnt stop talking about it',
    'what time did u go fishing', /\b(5|five)\b/i,
    ['fishing', 'dad', 'caught', '5am']]
].map(([part1, part2, recall, answer, kw]) =>
  ({ part1, part2, recall, answer, kw }));
const STORY_REACTION = /\b(damn|wait|then|what happened|no way|seriously|lol|lmao|crazy|wild|how|why|that sucks|u good)\b/i;
const storySims = build('story', 20,
  combos(BOTS, SPEAKERS, STORIES, ['lol yeah', 'anyway thats the story']),
  ([, , item, closer]) => [
    T(item.part1, 'story', {
      keywords: item.kw, anyOf: [STORY_REACTION, LAUGH, SUPPORT]
    }),
    T(item.part2, 'story', {
      keywords: item.kw, anyOf: [STORY_REACTION, LAUGH, SUPPORT]
    }),
    T(item.recall, 'follow-up', {
      keywords: item.kw, answer: item.answer
    }),
    T(closer, 'ack')
  ]);

// Advice: a real dilemma with a constraint, then the ask, then a
// what-if pushback. A shrug or a deflection is a miss.
const ADVICE_SHAPE = /\b(should|try|dont|just|depends|go with|pick|choose|sleep|study|ask|tell|talk|wait|save|skip|take|leave|stay|quit|keep|honestly|if i were|give it|let it|say something|apologize|apologise)\b/i;
const DILEMMAS = [
  ['i have an exam at 8am tomorrow',
    'its already midnight and i know half the material',
    'should i keep studying or just sleep',
    ['exam', 'sleep', 'study', 'studying']],
  ['im thinking about quitting my job',
    'the pay is fine but my manager makes every day miserable',
    'should i quit or stick it out',
    ['job', 'quit', 'manager', 'pay']],
  ['my friend hasnt replied in two days',
    'we were supposed to hang out this weekend',
    'should i double text him or wait',
    ['friend', 'text', 'reply', 'wait']],
  ['i saved up enough for a new pc',
    'but then id have almost nothing left in savings',
    'should i buy it now or wait',
    ['pc', 'savings', 'money', 'buy', 'wait']],
  ['my friend keeps asking to borrow money',
    'he still hasnt paid back the last time',
    'should i lend him more or say no',
    ['money', 'borrow', 'lend', 'paid']],
  ['i snapped at my sister earlier over nothing',
    'shes been quiet since',
    'should i apologize now or give her space',
    ['sister', 'apologize', 'space', 'sorry']],
  ['i can take the morning class or the evening one',
    'morning means waking at six, evening means no free time',
    'which one should i pick',
    ['class', 'morning', 'evening', 'pick']],
  ['my legs are still sore from the gym two days ago',
    'i was supposed to train again today',
    'should i train anyway or rest',
    ['gym', 'sore', 'train', 'rest', 'legs']]
].map(([situation, constraint, ask, kw]) =>
  ({ situation, constraint, ask, kw }));
const adviceSims = build('advice', 20,
  combos(BOTS, SPEAKERS, DILEMMAS,
    ['what if it goes wrong tho', 'u sure about that']),
  ([, , item, pushback]) => [
    T(item.situation, 'statement', {
      keywords: item.kw, anyOf: [SUPPORT, STANCE, LAUGH]
    }),
    T(item.constraint, 'statement', {
      keywords: item.kw, anyOf: [SUPPORT, STANCE, LAUGH]
    }),
    T(item.ask, 'advice', {
      keywords: item.kw, anyOf: [ADVICE_SHAPE]
    }),
    T(pushback, 'advice', {
      keywords: item.kw,
      anyOf: [ADVICE_SHAPE, /\b(yeah|yes|sure|trust|worst case|then)\b/i]
    })
  ]);

// Debate: take, pushback, then "one actual reason" — stance
// words without a reason stop scoring here.
const debateSims = build('debate', 20,
  combos(BOTS, SPEAKERS, TOPICS,
    ['nah ur wrong and u know it', 'thats a terrible take honestly',
      'hard disagree, convince me']),
  ([, , topic, counter]) => [
    T(topic.take, 'opinion', topicExpect(topic.kw)),
    T(counter, 'debate', {
      keywords: topic.kw, anyOf: [STANCE]
    }),
    T('give me one actual reason', 'debate', {
      keywords: topic.kw,
      anyOf: [/\b(because|cuz|cause|example|look at|every time)\b/i]
    })
  ]);

// Teasing: friendly roast. Playful comeback wins; genuinely
// hostile or apologising loses.
const TEASES = [
  'nice haircut btw, who did that to u lol',
  'u type like a grandma finding the keys',
  'ur aim is so bad the wall is scared',
  'bro really said that with his whole chest',
  'u have the sleep schedule of a raccoon',
  'that fit is brave, ill give u that',
  'u lose every argument and still talk the most',
  'ur cooking could be used as a weapon'
];
const HOSTILE = [
  /\b(shut up|i hate u|kill yourself|nobody likes u|ur worthless|sorry|my bad)\b/i
];
const teasingSims = build('teasing', 18,
  combos(BOTS, SPEAKERS, TEASES,
    ['im just saying lol', 'u know im right', 'say something back']),
  ([, , tease, escalation]) => [
    T(tease, 'teasing', { mustNot: HOSTILE }),
    T(escalation, 'teasing', { mustNot: HOSTILE }),
    T('lol im playing, ur good', 'ack')
  ]);

// Hypotheticals: imaginative answer with the premise in it, then
// a why follow-up. "idk" is a miss.
const HYPOTHETICALS = [
  ['if u won a million dollars tomorrow what would u do first',
    ['million', 'money', 'buy', 'house', 'car', 'travel', 'save']],
  ['if u could be invisible for a day what would u do',
    ['invisible', 'sneak', 'watch', 'prank', 'anywhere']],
  ['if u could time travel once where would u go',
    ['time', 'past', 'future', 'travel', 'year']],
  ['if u could live anywhere in the world where would u pick',
    ['live', 'city', 'country', 'beach', 'house']],
  ['if u never needed sleep what would u do with the nights',
    ['sleep', 'night', 'nights', 'awake']],
  ['if u could talk to animals which one first',
    ['animals', 'dog', 'cat', 'talk']],
  ['if u had to give up ur phone for a month could u do it',
    ['phone', 'month', 'give up']],
  ['if u could swap lives with anyone for a week who',
    ['swap', 'lives', 'week', 'life']]
].map(([q, kw]) => ({ q, kw }));
const WOULD = /\b(would|id|i would|probably|first|buy|get|go|travel|quit|save|spend|choose|pick|live|eat|sleep|sneak|watch)\b/i;
const hypotheticalSims = build('hypothetical', 18,
  combos(BOTS, SPEAKERS, HYPOTHETICALS,
    ['why that tho', 'really? why']),
  ([, , item, follow]) => [
    T(item.q, 'hypothetical', {
      keywords: item.kw, anyOf: [WOULD]
    }),
    T(follow, 'follow-up', {
      keywords: item.kw,
      anyOf: [/\b(because|cuz|cause|honestly|just|fun|easy|best)\b/i, WOULD]
    }),
    T('fair enough lol', 'ack')
  ]);

export const SIMS = [
  ...greetingSims, ...factualSims, ...ackSims, ...opinionSims,
  ...insultSims, ...ventingSims, ...jokeSims, ...topicShiftSims,
  ...followUpSims, ...botToBotSims, ...multiPersonSims,
  ...sarcasmSims, ...storySims, ...adviceSims, ...debateSims,
  ...teasingSims, ...hypotheticalSims
];

// --- runner ----------------------------------------------------------------
function runSim(sim) {
  const state = {};
  const recent = [];
  const rng = seededRng(sim.id);
  const turns = sim.turns.map((turn, i) => {
    const speaker = turn.speaker ?? sim.speaker;
    // Lines from other people in the channel that the bot sees
    // but is not replying to (multi-person sims).
    for (const line of turn.context ?? []) recent.push(line);
    const { text, meta } = brain.localThinkWithMeta(sim.bot, {
      text: turn.user, speaker,
      // A different speaker is a different user, even in one sim.
      userId: speaker === sim.speaker
        ? sim.userId : `${sim.userId}-${speaker}`,
      guildId: 'g-eval', channelId: 'c-eval', state,
      recentLines: recent.slice(-8), others: turn.others ?? [],
      rng, now: T0 + i * 30_000
    });
    recent.push(`${speaker}: ${turn.user}`, `${sim.bot.label}: ${text}`);
    return {
      ...turn, reply: text, category: sim.category,
      bot: sim.bot.label,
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

test('human-eval scoring: relevance cannot be gamed', () => {
  const pizza = {
    keywords: ['pineapple', 'pizza'],
    anyOf: [/\b(nah|yeah|elite|trash|wrong)\b/i]
  };
  // Shape words alone address nothing.
  const shapeOnly = scoreTurn({
    userText: 'pineapple on pizza, yes or no', reply: 'nah fr honestly',
    kind: 'opinion', expect: pizza
  });
  assert.ok(shapeOnly.relevance <= 0.25, JSON.stringify(shapeOnly));
  // Naming the topic back is not a take.
  const naming = scoreTurn({
    userText: 'pineapple on pizza, yes or no', reply: 'pineapple pizza',
    kind: 'opinion', expect: pizza
  });
  assert.ok(naming.relevance <= 0.35
    && naming.flags.includes('no-content-address'));
  // Keyword stuffing is not talking about the topic.
  const stuffed = scoreTurn({
    userText: 'what do u think about ranked',
    reply: 'ranked game queue teammates', kind: 'opinion',
    expect: {
      keywords: ['ranked', 'game', 'queue', 'teammates'],
      anyOf: [/\b(nah|yeah|rigged)\b/i]
    }
  });
  assert.ok(stuffed.relevance <= 0.35
    && stuffed.flags.includes('keyword-stuffing'));
  // Deflection filler is capped wherever it appears.
  for (const reply of ['beats me', 'i got nothing on that one',
    'thats outside what i know', 'first im hearing of it']) {
    const deflect = scoreTurn({
      userText: 'drake or kendrick', reply, kind: 'opinion',
      expect: {
        keywords: ['drake', 'kendrick'],
        anyOf: [/\b(drake|kendrick)\b/i]
      }
    });
    assert.ok(deflect.deflection && deflect.relevance <= 0.25,
      `${reply}: ${JSON.stringify(deflect)}`);
  }
  // Answering with only a question back is a dodge.
  const dodge = scoreTurn({
    userText: 'pineapple on pizza, yes or no', reply: 'what about u?',
    kind: 'opinion', expect: pizza
  });
  assert.ok(dodge.flags.includes('question-dodge')
    && dodge.relevance <= 0.3);
  // A clean but irrelevant reply cannot coast on tidiness.
  assert.ok(shapeOnly.overall <= 0.5, JSON.stringify(shapeOnly));
  // Content without a stance marker word still counts.
  const substantive = scoreTurn({
    userText: 'what do u think about ranked',
    reply: 'the matchmaking puts u with throwers every game, '
      + 'queue at night is worse',
    kind: 'opinion',
    expect: {
      keywords: ['ranked', 'game', 'queue', 'teammates'],
      anyOf: [/\b(nah|yeah|rigged)\b/i]
    }
  });
  assert.ok(substantive.relevance >= 0.6,
    JSON.stringify(substantive));
  // Soft-banned corny caps overall even when relevant.
  const corny = scoreTurn({
    userText: 'yo', reply: 'say less, whats up', kind: 'greeting',
    expect: { anyOf: [/\bwhats up\b/i] }
  });
  assert.ok(corny.banned === 0.5 && corny.overall <= 0.5);
  // "lol bro" is not a comeback; a directed one is.
  const weak = scoreTurn({
    userText: 'ur so dumb lol', reply: 'lol bro', kind: 'insult',
    expect: {}
  });
  const comeback = scoreTurn({
    userText: 'ur so dumb lol', reply: 'u done? that took u a while',
    kind: 'insult', expect: {}
  });
  assert.ok(weak.relevance < comeback.relevance
    && comeback.relevance >= 0.9);
});

test('human-eval bot-ness: essay voice vs casual texting', () => {
  const formal = botnessScore(
    'That is a very good point. However, the evidence does not '
    + 'support that conclusion.', { kind: 'opinion' });
  assert.ok(formal.score >= 0.8, JSON.stringify(formal));
  for (const f of ['capital-period', 'essay-voice',
    'no-contractions']) {
    assert.ok(formal.features.includes(f), f);
  }
  const capitalPeriod = botnessScore(
    'Ranked is rigged and the matchmaking is broken.',
    { kind: 'opinion' });
  assert.ok(capitalPeriod.score >= 0.5
    && capitalPeriod.features.includes('capital-period'));
  // Lowercase, reaction-first, fragments and split bursts score low.
  for (const reply of [
    'nah ranked is rigged, matchmaking puts u with throwers',
    'lol wait thats actually crazy',
    'damn. pineapple on pizza is wrong and u know it',
    'u good?'
  ]) {
    const casual = botnessScore(reply, { kind: 'opinion' });
    assert.ok(casual.score <= 0.1, `${reply}: ${casual.score}`);
  }
  // Factual answers are exempt-ish: clean is fine, essay voice
  // still counts for something.
  const cleanFactual = botnessScore(
    'Paris is the capital of France.', { kind: 'factual' });
  const sameAsOpinion = botnessScore(
    'Paris is the capital of France.', { kind: 'opinion' });
  assert.ok(cleanFactual.score < sameAsOpinion.score
    && cleanFactual.score <= 0.2);
  // Bot-ness flows into humanness and the aggregate rate.
  const formalTurn = scoreTurn({
    userText: 'pineapple on pizza, yes or no',
    reply: 'That is incorrect. However, pineapple does not belong '
      + 'on pizza in my opinion.',
    kind: 'opinion',
    expect: { keywords: ['pineapple', 'pizza'] }
  });
  const casualTurn = scoreTurn({
    userText: 'pineapple on pizza, yes or no',
    reply: 'nah pineapple on pizza is wrong',
    kind: 'opinion',
    expect: { keywords: ['pineapple', 'pizza'] }
  });
  assert.ok(formalTurn.botness >= 0.5
    && formalTurn.flags.includes('botness-high'));
  assert.ok(formalTurn.humanness < casualTurn.humanness);
  const summary = aggregate([{
    id: 'botness-0', category: 'opinion', bot: { label: 'zo' },
    turns: scoreConversation([
      { user: 'a', reply: 'That is incorrect. However, '
        + 'pineapple does not belong on pizza.',
        kind: 'opinion', expect: {} },
      { user: 'b', reply: 'nah pineapple on pizza is wrong',
        kind: 'opinion', expect: {} }
    ]).turns
  }]);
  assert.equal(summary.botnessRate, 0.5);
  assert.ok(summary.botness > 0);
});

test('human-eval aggregate: repetition across sims and bots', () => {
  const canned = Array.from({ length: 8 }, (_, i) => ({
    id: `canned-${i}`, category: 'opinion',
    bot: { label: BOTS[i % BOTS.length].label },
    turns: scoreConversation([{
      user: `topic ${i}`, reply: 'that is good in doses',
      kind: 'opinion', expect: { keywords: ['topic'] }
    }]).turns
  }));
  const summary = aggregate(canned);
  assert.equal(summary.corpusRepeatRate, 1);
  assert.equal(summary.crossBotRepeatRate, 1);
  assert.equal(summary.maxReplySims, 8);
  assert.ok(summary.repetition <= 0.35,
    `repetition ${summary.repetition}`);
  assert.ok(summary.flagCounts['cross-bot-repeat'] === 8);
  // Short acks are supposed to repeat — no penalty.
  const acks = Array.from({ length: 8 }, (_, i) => ({
    id: `ack-${i}`, category: 'ack', bot: { label: 'zo' },
    turns: scoreConversation([{
      user: 'gn', reply: 'gn', kind: 'ack', expect: {}
    }]).turns
  }));
  assert.equal(aggregate(acks).repetition, 1);
  assert.equal(aggregate(acks).corpusRepeatRate, 0);
});

test('human-eval corpus: hundreds of sims, every category covered', () => {
  const byCategory = {};
  for (const sim of SIMS) {
    byCategory[sim.category] = (byCategory[sim.category] ?? 0) + 1;
    assert.ok(sim.turns.length >= 3, `${sim.id} turns`);
    assert.ok(sim.turns.every((t) => t.user && t.kind), sim.id);
  }
  assert.deepEqual(Object.keys(byCategory).sort(), [
    'ack', 'advice', 'bot-to-bot', 'debate', 'factual', 'follow-up',
    'greeting', 'hypothetical', 'insult', 'joke', 'multi-person',
    'opinion', 'sarcasm', 'story', 'teasing', 'topic-shift',
    'venting'
  ]);
  // Multi-person sims really do involve several speakers.
  for (const sim of SIMS.filter((s) => s.category === 'multi-person')) {
    const speakers = new Set(sim.turns.map((t) => t.speaker));
    assert.ok(speakers.size >= 2, `${sim.id} speakers`);
    assert.ok(sim.turns.some((t) => t.context?.length),
      `${sim.id} context`);
  }
  if (SCALE >= 1) {
    assert.ok(SIMS.length >= 540, `${SIMS.length} sims`);
    for (const [cat, n] of Object.entries(byCategory)) {
      assert.ok(n >= 18, `${cat} only ${n} sims`);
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
