// Accuracy layer: 300k+ reachable replies (honest combinatorial
// count + large-sample uniqueness), abbreviation normalization,
// negation, question types, niche/trend recognition, and a 50+
// case table of realistic Discord messages -> fitting replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMessage, CATEGORIES, classifyMessage, combinatorialSpace,
  expandAbbreviations, generateLine, lineBankStats, replyLine, seededRng
} from '../src/lines.js';
import { detectNiche, nicheBanter, nichesFor } from '../src/trends.js';
import { packLineSpace } from '../src/pack.js';
import { extractPreferences } from '../src/social.js';

const jarvis = { id: 'a', label: 'jarvis' };

test('300k+ possible replies: honest reachable-space count', () => {
  const space = combinatorialSpace();
  const stats = lineBankStats();
  assert.ok(space >= 300_000, `reachable space ${space} < 300k`);
  assert.equal(stats.combinations, space);
  assert.ok(stats.cores >= 1200, `cores ${stats.cores}`);
  assert.ok(packLineSpace() > 100, 'pack roast bank adds more');
});

test('5000 generated replies: near-zero duplicates', () => {
  const rng = seededRng('sample-5000');
  const cats = CATEGORIES;
  const seen = new Set();
  for (let i = 0; i < 5000; i++) {
    seen.add(generateLine(jarvis, {
      category: cats[i % cats.length], rng,
      topic: i % 5 === 0 ? 'ranked' : null, name: 'friday'
    }));
  }
  // Raw draws: birthday collisions in a ~1.17M space, still >97% unique.
  assert.ok(seen.size > 4850, `only ${seen.size}/5000 unique raw`);
  // As actually used (per-bot no-repeat window): near-zero duplicates.
  const windowed = new Set();
  const rng2 = seededRng('sample-windowed');
  for (let i = 0; i < 5000; i++) {
    windowed.add(generateLine(jarvis, {
      category: cats[i % cats.length], rng: rng2, recent: windowed,
      topic: i % 5 === 0 ? 'ranked' : null, name: 'friday'
    }));
  }
  assert.ok(windowed.size > 4950, `only ${windowed.size}/5000 unique windowed`);
});

test('abbreviation normalization understands Discord shorthand', () => {
  assert.equal(expandAbbreviations('wyd'), 'what are you doing');
  assert.equal(expandAbbreviations('hbu'), 'what about you');
  assert.match(expandAbbreviations('ngl thats crazy'), /not gonna lie/);
  assert.equal(expandAbbreviations('sooo tired'), 'so tired');
  assert.match(expandAbbreviations('💀'), /lol/);
  assert.equal(classifyMessage('wyd'), 'smalltalk');
  assert.equal(classifyMessage('hbu'), 'howAreYou');
  assert.equal(classifyMessage('omw'), 'hype');
  assert.equal(classifyMessage('brb'), 'signoff');
  assert.equal(classifyMessage('gtg'), 'signoff');
});

test('negation: dont like is a dislike, never a like', () => {
  const read = analyzeMessage('i dont like pineapple pizza');
  assert.equal(read.category, 'dislikeReact');
  assert.equal(read.negated, true);
  assert.match(read.topic, /pineapple pizza/);
  const prefs = extractPreferences('i dont like pineapple pizza');
  assert.deepEqual(prefs.likes, []);
  assert.ok(prefs.dislikes.some((d) => d.includes('pineapple')));
  assert.equal(analyzeMessage('i love pineapple pizza').category, 'likeReact');
});

// [input, expectedCategory, extras]
const CASES = [
  ['yo', 'greeting'], ['heyyy', 'greeting'], ['whats up', 'greeting'],
  ['wyd', 'smalltalk'], ['what are you doing', 'smalltalk'],
  ['hru', 'howAreYou'], ['how are you', 'howAreYou'], ['hbu', 'howAreYou'],
  ['bye jarvis', 'signoff'], ['gn', 'signoff'], ['gtg', 'signoff'],
  ['thanks bro', 'thanksReply'], ['thx', 'thanksReply'],
  ['you are so funny', 'complimentReply'], ['good bot', 'complimentReply'],
  ['shut up stupid bot', 'insultReply'], ['you suck', 'insultReply'],
  ['lol', 'reactLaugh'], ['lmao that was funny', 'reactLaugh'],
  ['im sad today', 'reactSad'], ['i miss her', 'reactSad'],
  ['im so mad rn', 'reactAngry'], ['that pissed me off', 'reactAngry'],
  ['wait what no way', 'reactShock'], ['damn', 'reactShock'],
  ['sorry my bad', 'apologyReply'], ['date me jarvis', 'flirtDeflect'],
  ['i need to vent, everything sucks', 'venting'],
  ['im so tired of this', 'venting'],
  ['i need advice, what should i do', 'advice'],
  ['guess what, i finally passed', 'bragging'],
  ['i just got promoted', 'bragging'],
  ['so basically you wont believe what happened', 'storyReact'],
  ['yesterday i saw the craziest thing', 'storyReact'],
  ['who invented the internet', 'factQuestion'],
  ['how many people live in tokyo', 'factQuestion'],
  ['what do you think about pineapple pizza', 'opinion'],
  ['should i text her back', 'opinion'],
  ['do you like ranked', 'opinion'],
  ['im so bored', 'bored'], ['nothing to do', 'bored'],
  ['im hungry, pizza sounds elite', 'food'],
  ['queue ranked with me', 'gaming'],
  ['my aim in valorant is cooked', 'gaming'],
  ['i just got paid', 'money'], ['rent is due and im broke', 'money'],
  ['school is killing me', 'schoolWork'],
  ['cant sleep, its 3am', 'lateNight'],
  ['idk man', 'idk'], ['i dont know', 'idk'],
  ['why is it like this', 'why'], ['how do i get better', 'how'],
  ['is that true?', 'yesNo'], ['can you help me', 'request'],
  ['tell me a joke', 'request'], ['help', 'request'],
  ['wish me luck, interview tomorrow', 'encouragement'],
  ['i give up', 'encouragement'],
  ['huh', 'confusion'], ['wym', 'confusion'],
  ['i love ranked', 'likeReact'], ['i hate homework', 'dislikeReact'],
  ['i dont like pineapple pizza', 'dislikeReact'],
  ['fr', 'agree'], ['facts', 'agree'], ['nah', 'disagree'],
  ['omw', 'hype'], ['lets gooo', 'hype'],
  ['what is the plan?', 'question'],
  ['the weather is nice today', 'statement'],
  ['ngl thats crazy', 'statement']
];

test(`accuracy table: ${CASES.length} realistic inputs`, () => {
  assert.ok(CASES.length >= 50);
  for (const [input, expected] of CASES) {
    assert.equal(classifyMessage(input), expected, `"${input}"`);
    const reply = replyLine(jarvis, input, { rng: seededRng(input) });
    assert.ok(reply && reply.length >= 2, `empty reply for "${input}"`);
  }
});

test('question types get fitting answers', () => {
  assert.equal(analyzeMessage('is that true?').questionType, 'yesNo');
  assert.equal(analyzeMessage('what do you think about ranked').questionType, 'opinion');
  assert.equal(analyzeMessage('who invented wifi').questionType, 'fact');
  assert.equal(analyzeMessage('why do we sleep').questionType, 'why');
  assert.equal(analyzeMessage('how do i cook rice').questionType, 'how');
  // Factual: honest, admits uncertainty instead of hallucinating.
  for (let i = 0; i < 10; i++) {
    const reply = replyLine(jarvis, 'who invented the internet', { rng: seededRng(i) });
    assert.match(reply, /verify|guess|look|uncertain|dont quote|chat probably|memory|invent|lore|certainty|cap|check|pay grade/i, reply);
  }
});

test('replies reference the actual topic (opinion/like/dislike)', () => {
  const hits = (input, needle) => {
    let n = 0;
    for (let i = 0; i < 20; i++) {
      if (replyLine(jarvis, input, { rng: seededRng(i * 7 + 1) })
        .toLowerCase().includes(needle)) n++;
    }
    return n;
  };
  assert.ok(hits('what do you think about pineapple pizza', 'pineapple') >= 12);
  assert.ok(hits('i love ranked', 'ranked') >= 12);
  assert.ok(hits('i dont like homework', 'homework') >= 12);
});

test('trends/niches: recognition + topic-aware replies', () => {
  assert.equal(detectNiche('my aim in ranked is cooked')?.name, 'gaming');
  assert.equal(detectNiche('new jujutsu episode dropped')?.name, 'anime');
  assert.equal(detectNiche('leg day destroyed me')?.name, 'gym');
  assert.equal(detectNiche('those jordans are clean')?.name, 'fashion');
  assert.equal(detectNiche('the lakers game tonight')?.name, 'sports');
  assert.equal(analyzeMessage('that supra exhaust sounds insane').niche, 'cars');
  // Niche replies use pack vocabulary at least sometimes.
  let nicheHits = 0;
  for (let i = 0; i < 30; i++) {
    const reply = replyLine(jarvis, 'ranked is actually a horror game',
      { rng: seededRng(i * 13) });
    if (/ranked|queue|aim|game sense|grind|lobby|clutch/i.test(reply)) nicheHits++;
  }
  assert.ok(nicheHits >= 8, `niche-aware replies ${nicheHits}/30`);
  // Per-bot favorite niches are stable.
  assert.deepEqual(nichesFor('jarvis'), nichesFor('jarvis'));
  assert.equal(nichesFor('jarvis').length, 2);
  // Owner trends weave into banter.
  let trendHits = 0;
  for (let i = 0; i < 30; i++) {
    if (nicheBanter('jarvis', { rng: seededRng(i), ownerTrends: ['the big update'] })
      .includes('the big update')) trendHits++;
  }
  assert.ok(trendHits >= 3, `owner trend banter ${trendHits}/30`);
});
