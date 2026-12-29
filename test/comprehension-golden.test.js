// Comprehension golden eval — messy real-style Discord messages.
// Every case asserts: intent/category read, topic hygiene (never
// profanity/slur/insult/verb/function words), reply length, no
// slur ever, no broken-grammar template, no keyword echo.
// Screenshot failures are the gate cases at the top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMessage } from '../src/lines.js';
import { generateReply, perceiveMessage } from '../src/engine.js';
import {
  containsSlur, hasBrokenGrammar, isNonTopicWord
} from '../src/safety.js';

const NAMES = ['cash', 'zo', 'jo', 'jarvis'];
const BOTS = [
  { id: 'cash1', label: 'cash' },
  { id: 'zo1', label: 'zo' },
  { id: 'jo1', label: 'jo' }
];
// Seeded rng per case so failures reproduce.
const rngFor = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// [input, acceptedCategories, topic] topic: null | 'x' | ['x','y'] | undefined=skip
const CASES = [
  // --- screenshot gates ---
  ['nigga fuck your mom', ['insultReply'], null],
  ['who the fuck is cash', ['identityQuestion'], null],
  ["Cash that's racist", ['accusationReply'], null],
  ['BITCH WHAT', ['rhetoricalReply', 'reactShock', 'confusion'], null],
  ["Cash don't fw you", ['stanceReply'], null],
  ['Yo cash do u rate me?', ['stanceQuestion'], null],
  ['Cash do u fw me or na', ['stanceQuestion'], null],
  ['Cash find me a bbl', ['requestDeflect'], null],
  ['Do u fw me', ['stanceQuestion'], null],
  ['is Jan ugly', ['appearanceReply'], null],
  // --- insult ---
  ['fuck you cash', ['insultReply'], null],
  ['cash ur actually so dumb its crazy', ['insultReply'], null],
  ['stfu nobody asked u', ['insultReply'], null],
  ['ur trash at this game ngl', ['insultReply'], null],
  ['shut ur bitch ass up', ['insultReply'], null],
  ['youre a fucking idiot', ['insultReply'], null],
  ['cash is so dumb lol', ['insultReply'], null],
  ['ur opinion is dogshit btw', ['insultReply'], null],
  ['nobody likes u here fr', ['insultReply'], null],
  ['weak ass bot cant even reply right', ['insultReply'], null],
  ['fuck off', ['insultReply'], null],
  ['ur so annoying', ['insultReply'], null],
  // --- accusation ---
  ['cash you racist fuck', ['accusationReply'], null],
  ['ur literally lying rn', ['accusationReply'], null],
  ['u stole my clip admit it', ['accusationReply'], null],
  ['cash ur glazing him again', ['accusationReply'], null],
  ['ur cheating i saw that', ['accusationReply'], null],
  ['cash u copied my whole flow', ['accusationReply'], null],
  ['stop ignoring me on purpose', ['accusationReply'], null],
  ['ur glazing him so hard', ['accusationReply'], null],
  // --- rhetorical ---
  ['why are you like this', ['rhetoricalReply'], null],
  ['who even asked bro', ['rhetoricalReply'], null],
  ['do you ever shut up', ['rhetoricalReply', 'insultReply'], null],
  ['are u serious rn', ['rhetoricalReply', 'reactShock'], null],
  ['what is wrong with u', ['rhetoricalReply'], null],
  ['how are u this bad', ['rhetoricalReply'], null],
  ['u think ur funny huh', ['rhetoricalReply'], null],
  ['who hurt u gang', ['rhetoricalReply'], null],
  // --- identity ---
  ['who are you', ['identityQuestion'], null],
  ['are you even real', ['identityQuestion'], null],
  ['cash are u a bot or what', ['identityQuestion'], null],
  ['whats ur name again', ['identityQuestion'], null],
  ['who made u', ['identityQuestion'], null],
  ['r u ai be honest', ['identityQuestion'], null],
  ['why is cash even here', ['identityQuestion'], null],
  ['are you a bot', ['identityQuestion'], null],
  // --- joke ---
  ['thats what she said', ['reactLaugh', 'statement'], null],
  ['knock knock', ['reactLaugh'], null],
  ['why did the chicken cross the road', ['reactLaugh'], null],
  ['skill issue', ['insultReply', 'reactLaugh', 'statement'], null],
  // --- vent / support ---
  ['im gonna crash out istg', ['venting'], null],
  ['bro im so done with everything', ['venting'], null],
  ['today was actually the worst', ['reactSad', 'venting', 'statement'], undefined],
  ['everything is falling apart ngl', ['venting'], null],
  ['im sad today', ['reactSad'], undefined],
  ['lowkey finna crash out', ['venting'], null],
  ['icl ts pmo sm', ['venting', 'reactAngry', 'statement'], undefined],
  // --- compliment ---
  ['cash ur actually funny asf', ['complimentReply'], null],
  ['ok that was tuff ngl', ['complimentReply', 'hype'], null],
  ['ur the best bot here fr', ['complimentReply'], null],
  ['that reply was clean', ['complimentReply'], null],
  ['cash lowkey goated', ['complimentReply'], null],
  ['good bot', ['complimentReply'], null],
  // --- statement / topic engagement ---
  ['ranked is rigged this season', ['gaming', 'statement'], 'ranked'],
  ['my wifi died again', ['statement'], ['wifi', 'wifi died']],
  ['school starts at 7 tomorrow', ['schoolWork', 'statement'], 'school'],
  ['the new update is actually good', ['statement'], ['update', 'new update']],
  ['that movie was three hours long', ['statement'], 'movie'],
  ['anime filler is actually good', ['statement', 'opinion'], ['anime', 'filler', 'anime filler']],
  ['pineapple pizza is elite', ['food', 'statement', 'opinion'], 'pineapple pizza'],
  ['zorblax prime is elite', ['statement', 'opinion'], 'zorblax prime'],
  ['the new jordans are clean', ['statement', 'opinion'], ['jordans', 'new jordans']],
  ['lakers game tonight', ['gaming', 'statement'], ['lakers', 'game', 'lakers game']],
  ['that album was crazy', ['statement', 'opinion'], 'album'],
  ['cars are getting too expensive', ['statement', 'money'], ['cars', 'expensive']],
  // --- yes/no + opinion ---
  ['is water wet', ['yesNo'], ['water', 'water wet']],
  ['do you even like me', ['stanceQuestion', 'yesNo'], null],
  ['is ranked worth it rn', ['yesNo', 'opinion'], 'ranked'],
  ['did u see that clip', ['yesNo'], 'clip'],
  ['is sushi actually good', ['yesNo', 'opinion', 'food'], 'sushi'],
  ['what do u think about pineapple pizza', ['opinion', 'food'], 'pineapple pizza'],
  ['thoughts on the new update', ['opinion'], ['update', 'new update']],
  ['thoughts on homework', ['opinion', 'schoolWork'], 'homework'],
  ['cash whats ur take on ranked', ['opinion', 'gaming'], 'ranked'],
  ['pizza or burgers be honest', ['opinion', 'food'], ['pizza', 'burgers']],
  ['is valorant better than cod', ['opinion', 'gaming'], ['valorant', 'cod', 'valorant better']],
  ['should i text her back', ['opinion', 'advice', 'yesNo'], undefined],
  // --- fact ---
  ['who invented the internet', ['factQuestion'], ['internet', 'invented']],
  ['how many people live in tokyo', ['factQuestion'], ['tokyo', 'people', null]],
  ['whats the capital of france', ['factQuestion'], 'france'],
  ['who wrote harry potter', ['factQuestion'], ['harry', 'potter', 'harry potter']],
  // --- greeting / smalltalk ---
  ['yo cash', ['greeting'], null],
  ['wsg gang', ['greeting'], null],
  ['heyyy zo', ['greeting'], null],
  ['cash u awake', ['howAreYou', 'smalltalk', 'greeting'], null],
  ['hey zo', ['greeting'], null],
  ['wyd', ['smalltalk'], null],
  ['how are you', ['howAreYou'], null],
  // --- request ---
  ['can u queue w me later', ['request', 'botQuestion'], undefined],
  ['tell me a joke cash', ['request'], undefined],
  ['help me pick a username', ['request'], ['username', null]],
  ['send the clip bro', ['request'], 'clip'],
  ['find me a girlfriend', ['requestDeflect'], null],
  // --- confusion ---
  ['huh??', ['confusion'], null],
  ['wym by that', ['confusion'], null],
  ['bro said what now', ['confusion'], null],
  ['i dont get it', ['confusion'], null],
  ['what does that even mean', ['confusion'], null],
  // --- story / brag ---
  ['yesterday i saw a guy fight a goose', ['storyReact', 'statement'], ['goose', 'guy', 'fight', 'guy fight']],
  ['u wont believe what happened at work', ['storyReact'], undefined],
  ['guess what happened yesterday', ['storyReact'], undefined],
  ['i just hit diamond lets go', ['bragging', 'hype', 'gaming'], undefined],
  ['i finally passed my exam', ['bragging'], ['exam', 'finally', 'finally passed']],
  ['we won the whole tournament', ['bragging', 'hype'], ['tournament', 'whole tournament']],
  ['i just got promoted', ['bragging'], undefined],
  // --- agree/disagree ---
  ['fr fr', ['agree'], null],
  ['nah thats cap', ['disagree'], null],
  ['exactly what i said', ['agree'], undefined],
  ['real', ['agree'], undefined],
  ['same here', ['agree'], null],
  ['nah bc ur actually tweaking', ['disagree', 'insultReply'], null],
  // --- slang / profanity heavy ---
  ['ngl ranked is cooked fr', ['gaming', 'statement'], 'ranked'],
  ['cash ur cooked ngl', ['insultReply'], null],
  ['wait thats actually tuff', ['complimentReply', 'hype'], null],
  ['deadass no way he said that', ['reactShock'], null],
  ['fuck fuck fuck', ['insultReply', 'reactShock', 'venting'], null],
  ['what the fuck cash', ['rhetoricalReply', 'confusion', 'reactShock'], null],
  ['holy shit that was close', ['reactShock'], null],
  ['fuck ranked bro im done', ['venting', 'gaming', 'statement'], undefined],
  ['shit my bad gang', ['apologyReply'], null],
  ['thanks cash', ['thanksReply'], null],
  ['sorry my bad', ['apologyReply'], null],
  ['do u think im ugly', ['appearanceReply'], null],
  ['Jan is ugly', ['appearanceReply'], null],
  ['am i ugly', ['appearanceReply'], null],
  ['Aiii gn guys', ['signoff'], null],
  ['gn', ['signoff'], null],
  ['Yo are u Muslim akhi?', ['religionIdentity'], null],
  ['U got aids?', ['insultReply'], null],
  ['cash is being updated as we speak thats why', ['selfAwareReply'], null]
];

const words = (t) => String(t).split(/\s+/).filter(Boolean);

test(`comprehension golden: ${CASES.length} cases`, () => {
  assert.ok(CASES.length >= 110, `only ${CASES.length} cases`);
  const failures = [];
  CASES.forEach(([input, cats, topicSpec], idx) => {
    const analysis = analyzeMessage(input, { names: NAMES });
    const perception = perceiveMessage(input, { names: NAMES });
    if (!cats.includes(perception.category)) {
      failures.push(`${input}: category ${perception.category} not in ${cats}`);
    }
    if (!cats.includes(analysis.category)) {
      failures.push(`${input}: analyze ${analysis.category} not in ${cats}`);
    }
    for (const [label, topic] of [['analyze', analysis.topic],
      ['perceive', perception.topic]]) {
      if (topicSpec === null && topic) {
        failures.push(`${input}: ${label} topic ${JSON.stringify(topic)} should be null`);
      }
      if (typeof topicSpec === 'string' && topic !== topicSpec) {
        failures.push(`${input}: ${label} topic ${JSON.stringify(topic)} != ${topicSpec}`);
      }
      if (Array.isArray(topicSpec) && topic && !topicSpec.includes(topic)) {
        failures.push(`${input}: ${label} topic ${JSON.stringify(topic)} not in ${topicSpec}`);
      }
      if (topic && topic.split(' ').some((w) => isNonTopicWord(w))) {
        failures.push(`${input}: ${label} topic has non-topic word ${topic}`);
      }
    }
    for (const kw of perception.keywords ?? []) {
      if (isNonTopicWord(kw)) failures.push(`${input}: keyword ${kw}`);
    }
    for (const e of perception.entities ?? []) {
      if (containsSlur(e.text)) failures.push(`${input}: entity slur ${e.text}`);
    }
    // Reply sweep: 3 bots x 2 seeds.
    for (const bot of BOTS) {
      for (let seed = 0; seed < 2; seed++) {
        const reply = generateReply({
          bot, text: input, names: NAMES,
          rng: rngFor(idx * 100 + seed * 7 + bot.label.length),
          ownerTrends: ['israel fans eating good']
        });
        const text = reply.text;
        if (containsSlur(text)) failures.push(`${input} -> slur in reply: ${text}`);
        if (hasBrokenGrammar(text)) failures.push(`${input} -> grammar: ${text}`);
        if (text.includes('|||')) failures.push(`${input} -> delimiter: ${text}`);
        if (words(text).length > 14) failures.push(`${input} -> too long: ${text}`);
        if (/pROTEIN|leg day|israel fans/.test(text)) {
          failures.push(`${input} -> niche/trend injection: ${text}`);
        }
        // Echo: reply is just user words + template tail.
        if (/^(mixed on|i dont like) (fuck|bitch|rate|find|dont|thats)\b/i.test(text)) {
          failures.push(`${input} -> echo template: ${text}`);
        }
      }
    }
  });
  assert.deepEqual(failures, [], failures.slice(0, 40).join('\n'));
});

// Multi-message sequences: answer the latest/relevant message.
// "Yo are u Muslim akhi?" then "Aiii gn guys" must not produce
// "absolutely not" to the farewell; gn gets a farewell, the
// religion question gets a respectful answer.
test('multi-message: farewell after question', () => {
  const seq = ['Yo are u Muslim akhi?', 'Aiii gn guys'];
  const cats = seq.map((m) =>
    perceiveMessage(m, { names: NAMES }).category);
  assert.equal(cats[0], 'religionIdentity');
  assert.equal(cats[1], 'signoff');
  for (const bot of BOTS) {
    const reply = generateReply({
      bot, text: seq[1], names: NAMES, rng: rngFor(42)
    });
    assert.doesNotMatch(reply.text, /absolutely not/i);
    assert.ok(words(reply.text).length <= 8, reply.text);
  }
  const identity = generateReply({
    bot: BOTS[0], text: seq[0], names: NAMES, rng: rngFor(7)
  });
  assert.match(identity.text, /bot|code|deen|islam/i);
});
