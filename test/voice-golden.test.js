// Voice golden set — Jiah's live screenshots are cases 1-3.
// "study social media and trends and ur own logs and learn how
// to talk like how I want you to also less ai more human"
//
// Rules encoded (late-2026 group-chat research): short by
// default (1-6 words), mirror the input's energy/length,
// greeting -> greeting, slang sparse and current, dead slang
// never sincere, no template-visible structure, no delimiter
// leaks, no topic hallucination (greeting/function words are
// never topics, unmentioned trends never surface).
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMessage, replyLine, seededRng } from '../src/lines.js';
import { generateReply, perceiveMessage } from '../src/engine.js';
import { deliveryPlan } from '../src/human.js';

// brain.js pulls core.js, which needs env at module load.
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const { normalizeEngineReply } = await import('../src/brain.js');

const BOTS = [
  { id: 'zo1', label: 'zo' },
  { id: 'jo1', label: 'jo' },
  { id: 'cash1', label: 'cash' }
];
const NAMES = ['zo', 'jo', 'cash', 'jarvis'];

const DEAD_SLANG = /\b(rizz|slay|bussin|sheesh|cheugy|demure|periodt|bruh|vibe check|no cap|its giving|it's giving|gyatt|skibidi|yeet|on fleek|pookie)\b|\bmid\b(?![-\s](game|sentence|day|night))/i;
const FORMULAIC = /\b(holds up|is solid|situation right now|talk rn is wild|discourse|defend that|standing on that|eating good|respectfully)\b/i;
const SLANG = /\b(cooked|crash out|twin|unc|chopped|tuff|glazing|clanker|lowkey|ngl|fr|deadass|ong|icl|aura|chat|gang)\b/gi;
const words = (s) => String(s).split(/\s+/).filter(Boolean).length;

function assertHuman(reply, input, maxWords) {
  assert.ok(reply && reply.trim(), `"${input}" -> empty reply`);
  assert.ok(!reply.includes('|||'), `"${input}" -> delimiter leak: "${reply}"`);
  assert.ok(words(reply) <= maxWords,
    `"${input}" -> ${words(reply)} words (cap ${maxWords}): "${reply}"`);
  assert.ok(!DEAD_SLANG.test(reply),
    `"${input}" -> dead slang: "${reply}"`);
  assert.ok(!FORMULAIC.test(reply),
    `"${input}" -> formulaic template: "${reply}"`);
  const slang = (reply.match(SLANG) ?? []).length;
  assert.ok(slang <= 1, `"${input}" -> slang-stuffed (${slang}): "${reply}"`);
  assert.ok(!/\bisrael\b/i.test(reply),
    `"${input}" -> hallucinated topic: "${reply}"`);
}

// [input, expectedCategory|null, maxReplyWords]
const GOLDEN = [
  // Screenshot cases first.
  ['zo', 'greeting', 4],
  ['Hey zo', 'greeting', 5],
  ['hi jo', 'greeting', 5],
  // Greetings / name calls / smalltalk.
  ['yo', 'greeting', 5], ['hey', 'greeting', 5],
  ['hello', 'greeting', 5], ['sup', 'greeting', 5],
  ['wsg', 'greeting', 5], ['yo zo', 'greeting', 5],
  ['hey cash', 'greeting', 5], ['jarvis', 'greeting', 5],
  ['yo jarvis', 'greeting', 5], ['heyy', 'greeting', 5],
  ['wyd', 'smalltalk', 7], ['hru', 'howAreYou', 7],
  ['how are you', 'howAreYou', 7], ['you good', 'howAreYou', 7],
  ['whats up', 'greeting', 6], ['hbu', 'howAreYou', 7],
  ['thanks', 'thanksReply', 6], ['thank you', 'thanksReply', 6],
  ['thanks zo', 'thanksReply', 6], ['sorry', 'apologyReply', 8],
  ['my bad', 'apologyReply', 8], ['bye', 'signoff', 6],
  ['gn', 'signoff', 6], ['gtg', 'signoff', 6],
  ['brb', 'signoff', 6], ['later', null, 8],
  // One-word / reactions.
  ['lol', 'reactLaugh', 6], ['lmao', 'reactLaugh', 6],
  ['fr', 'agree', 6], ['real', 'agree', 6],
  ['nah', 'disagree', 6], ['damn', 'reactShock', 6],
  ['wow', 'reactShock', 6], ['huh', 'confusion', 8],
  ['what', 'confusion', 8], ['ok', 'statement', 6],
  ['nice', 'hype', 6], ['fire', 'hype', 6],
  ['help', 'request', 10], ['💀', null, 6],
  ['😭', null, 6], ['yes', 'agree', 6],
  ['nope', 'disagree', 6],
  // Insults / compliments directed at the bot.
  ['youre trash', 'insultReply', 9], ['shut up', 'insultReply', 9],
  ['youre stupid', 'insultReply', 9], ['you suck', 'insultReply', 9],
  ['i hate you', 'insultReply', 9], ['bad bot', 'insultReply', 9],
  ['good bot', 'complimentReply', 7],
  ['youre funny', 'complimentReply', 7],
  ['nice one', 'complimentReply', 7],
  ['love you', 'complimentReply', 7],
  ['well done', 'complimentReply', 7],
  // Feelings / venting (support, never mean, never a take).
  ['im sad today', 'reactSad', 10],
  ['i need to vent everything sucks', 'venting', 12],
  ['im so done', 'venting', 12],
  ['bad day', 'reactSad', 10],
  ['im mad', 'reactAngry', 10],
  ['im bored', 'bored', 9],
  ['wish me luck', 'encouragement', 10],
  ['im nervous about tomorrow', 'encouragement', 10],
  // Questions: answer first, short, no question-back pile-on.
  ['what do you think about ranked', 'opinion', 12],
  ['what do you think about pineapple pizza', 'opinion', 12],
  ['is sushi good?', null, 12],
  ['do you like anime', 'opinion', 12],
  ['why is ranked so hard', null, 14],
  ['how do i get better at valorant', null, 16],
  ['who invented the internet', 'factQuestion', 14],
  ['what year did minecraft come out', 'factQuestion', 14],
  ['should i queue again or sleep', null, 14],
  ['rate my setup', null, 12],
  // Opinions / preferences / statements with real topics.
  ['pineapple pizza is elite', null, 12],
  ['pineapple pizza is trash', null, 12],
  ['i love ranked', 'likeReact', 12],
  ['i dont like homework', 'dislikeReact', 12],
  ['i hate homework', 'dislikeReact', 12],
  ['ranked is rigged', null, 12],
  ['valorant ranked is rigged', null, 12],
  ['i just won my ranked game', null, 12],
  ['we won', null, 10],
  ['i finally passed my exam', null, 12],
  ['guess what happened yesterday', null, 12],
  ['im hungry', 'food', 10],
  ['pizza or burgers', null, 12],
  ['i cant sleep', 'lateNight', 10],
  ['its 3am and im still up', 'lateNight', 12],
  ['school is killing me', 'schoolWork', 12],
  ['i got paid today', 'money', 12],
  ['im broke', 'money', 10],
  // Agreement / disagreement / slang input understood.
  ['ngl ranked is cooked fr', null, 12],
  ['thats crazy', null, 10],
  ['no way', 'reactShock', 8],
  ['wait what', 'reactShock', 8],
  ['exactly', null, 8],
  ['i agree', 'agree', 8],
  ['i disagree', 'disagree', 10],
  ['idk', null, 10],
  ['same', null, 8],
  ['yeah same', null, 8],
  // Requests / misc.
  ['tell me a joke', 'request', 16],
  ['can you help me', 'request', 12],
  ['what do you mean', 'confusion', 10],
  ['im confused', 'confusion', 10],
  ['omw', 'hype', 8],
  ['lets go', null, 8],
  ['good morning', null, 8],
  ['who are you', null, 12],
  ['are you a bot', null, 12]
];

test(`golden voice set (${GOLDEN.length} cases): category, length, no leaks`, () => {
  assert.ok(GOLDEN.length >= 100, `only ${GOLDEN.length} golden cases`);
  for (const [input, category, maxWords] of GOLDEN) {
    const read = analyzeMessage(input, { names: NAMES });
    if (category) {
      assert.equal(read.category, category,
        `"${input}" classified ${read.category}, want ${category}`);
    }
    // Greeting/function words are never topics.
    if (['greeting', 'thanksReply', 'signoff', 'howAreYou',
      'smalltalk', 'insultReply', 'complimentReply']
      .includes(read.category)) {
      assert.equal(read.topic, null,
        `"${input}" topic hallucinated: ${read.topic}`);
    }
    const perception = perceiveMessage(input, { names: NAMES });
    if (['greeting', 'insultReply', 'complimentReply']
      .includes(perception.category)) {
      assert.equal(perception.topic, null,
        `"${input}" engine topic: ${perception.topic}`);
    }
    for (const bot of BOTS) {
      for (let seed = 0; seed < 3; seed++) {
        const reply = generateReply({
          bot, text: input, names: NAMES,
          rng: seededRng(`golden-${input}-${bot.label}-${seed}`),
          // Hostile injection: an unmentioned owner trend must
          // never surface (screenshot case 1). Caller-supplied
          // dialogue topic is a deliberate API, not tested here.
          ownerTrends: ['israel fans eating good']
        });
        assertHuman(reply.text, input, maxWords);
        for (const part of reply.parts) {
          assert.ok(!part.includes('|||'),
            `"${input}" part delimiter leak: "${part}"`);
        }
      }
      const line = replyLine(bot, input, {
        rng: seededRng(`golden-line-${input}-${bot.label}`)
      });
      assertHuman(line, input, Math.max(maxWords, 14));
    }
  }
});

test('screenshot regression: greeting never becomes a debate topic', () => {
  for (const input of ['Hey zo', 'hi jo', 'zo', 'yo cash']) {
    for (let seed = 0; seed < 30; seed++) {
      const reply = generateReply({
        bot: BOTS[seed % BOTS.length], text: input, names: NAMES,
        rng: seededRng(`shot-${input}-${seed}`),
        ownerTrends: ['israel fans eating good']
      });
      assertHuman(reply.text, input, 5);
      assert.ok(!/\bhey\b.*\b(wild|solid|holds)\b/i.test(reply.text),
        reply.text);
    }
  }
});

test('delimiter never survives any normalization path', () => {
  for (const raw of ['nah ||| not happening', 'a ||| b ||| c',
    '||| leading', 'trailing |||', '|||', 'plain']) {
    const normalized = normalizeEngineReply(raw);
    const text = typeof normalized === 'string'
      ? normalized : normalized?.text ?? '';
    assert.ok(!String(text).includes('|||'), `${raw} -> ${text}`);
    for (const part of normalized?.parts ?? []) {
      assert.ok(!part.includes('|||'), `${raw} part ${part}`);
    }
    const plan = deliveryPlan(raw, { rng: seededRng(raw) });
    for (const part of plan.parts ?? [plan.text]) {
      assert.ok(!String(part).includes('|||'), `${raw} plan ${part}`);
    }
  }
});

test('average reply length stays human-short', () => {
  let total = 0;
  let count = 0;
  for (const [input] of GOLDEN) {
    const reply = generateReply({
      bot: BOTS[0], text: input, names: NAMES,
      rng: seededRng(`avg-${input}`)
    });
    total += words(reply.text);
    count++;
  }
  const avg = total / count;
  assert.ok(avg <= 6, `average reply ${avg.toFixed(2)} words`);
});
