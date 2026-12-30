// Discourse layer: speech acts, topics that can never be ack/verb/
// unit words, factual answers with honest nulls, thread expiry, and
// the ambient-silence rule. Screenshot failures are named tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeDiscourse, factAnswer, extractTopics, isTopicWord,
  isClosureAct, isQuestionAct, SPEECH_ACTS, DEFAULT_STALE_TOPIC_MS
} from '../src/discourse.js';

const NOW = Date.UTC(2026, 11, 29, 12);
const directed = { directed: true, now: NOW };
const act = (t, c = directed) => analyzeDiscourse(t, c).speechAct;

// --- Screenshot failures -------------------------------------------

test('screenshot: factual question gets a clean fact, no opinion template or tail', () => {
  for (const q of [
    'how tall is the eiffel tower',
    'how many meters is the eiffel tower',
    'how tall is the eiffel tower?'
  ]) {
    const r = analyzeDiscourse(q, directed);
    assert.equal(r.speechAct, 'question-factual', q);
    assert.equal(r.topic, 'eiffel tower', q);
    assert.equal(r.topicTemplateAllowed, false, q);
    assert.equal(r.topicAllowed, false, q);
    assert.equal(r.guidance.mode, 'answer-fact', q);
    assert.match(r.guidance.suggestedReply, /330 meters/);
    assert.ok(r.guidance.forbid.includes('opinion-template'));
    assert.ok(r.guidance.forbid.includes('topic-tail'));
    assert.equal(r.answerability.kind, 'known-fact');
    assert.equal(r.recommendation, 'reply');
  }
});

test('screenshot: "Okay it\'s setup" is an ack that closes, never a stale-topic loop', () => {
  const r = analyzeDiscourse("Okay it's setup", {
    ...directed, topic: 'explain', topicAt: NOW - 60_000
  });
  assert.equal(r.speechAct, 'ack');
  assert.equal(r.topic, null);
  assert.deepEqual(r.topics, []);
  assert.equal(r.thread.relevance, 'closure');
  assert.equal(r.thread.carryTopic, null);
  assert.equal(r.thread.shouldReuseTopic, false);
  assert.equal(r.thread.forbidStaleTopic, true);
  assert.equal(r.recommendation, 'ack-only');
  assert.equal(r.guidance.mode, 'ack-brief');
  assert.ok(r.guidance.maxWords <= 3);
  assert.ok(r.guidance.forbid.includes('stale-topic'));
  assert.ok(r.guidance.forbid.includes('topic-template'));
  assert.ok(r.signals.includes('ack-does-not-revive-topic'));
  // None of the loop lines can be constructed from this analysis.
  assert.ok(!r.topics.includes('explain'));
  assert.ok(!r.topics.includes('setup'));
});

test('screenshot: "Perfect" is an ack even with a fresh carried topic', () => {
  const r = analyzeDiscourse('Perfect', {
    ...directed, topic: 'explain', topicAt: NOW
  });
  assert.equal(r.speechAct, 'ack');
  assert.equal(r.topic, null);
  assert.equal(r.thread.carryTopic, null);
  assert.equal(r.thread.closure, true);
  assert.equal(r.recommendation, 'ack-only');
  assert.equal(r.silence.acceptable, true);
});

test('screenshot: unaddressed ambient meters talk gets stay-silent', () => {
  for (const t of [
    'its like 330 meters boy',
    '330 meters is crazy',
    'eh meters boy',
    'drake is washed',
    'anyone wanna play valorant?',
    'perfect',
    'okay its setup',
    'lol',
    'that game was insane'
  ]) {
    const r = analyzeDiscourse(t, { now: NOW });
    assert.equal(r.directedness.directed, false, t);
    assert.equal(r.recommendation, 'stay-silent', t);
    assert.equal(r.silence.recommended, true, t);
    assert.ok(r.guidance.forbid.includes('ambient-chime'), t);
    assert.equal(r.guidance.suggestedReply, null, t);
  }
  const meters = analyzeDiscourse('its like 330 meters boy', { now: NOW });
  assert.equal(meters.topic, null);
  assert.deepEqual(meters.topics, []);
});

// --- Topics can never be ack/verb/function/unit words --------------

test('explain/setup/okay/perfect/meters are never topics', () => {
  for (const w of ['explain', 'setup', 'okay', 'perfect', 'meters',
    'meter', 'feet', 'kilometers', 'the', 'what', 'think', 'know',
    'bet', 'thanks', 'hello', 'bye', 'whatever', 'quiet', 'gone',
    'good', 'bad', 'trash', 'capital', 'height', 'better']) {
    assert.equal(isTopicWord(w), false, w);
  }
  for (const w of ['drake', 'valorant', 'ranked', 'homework', 'pc',
    'gaming', 'quantum', 'physics', 'update']) {
    assert.equal(isTopicWord(w), true, w);
  }
  const cases = [
    ['explain drake', 'drake'],
    ['explain quantum physics', 'quantum physics'],
    ['rate my setup', null],
    ['what does explain mean', null],
    ['how many meters in a kilometer', null],
    ['tell me about drake', 'drake'],
    ['thoughts on the new update', 'update']
  ];
  for (const [t, topic] of cases) {
    assert.equal(analyzeDiscourse(t, directed).topic, topic, t);
  }
});

test('extractTopics returns only real topics', () => {
  assert.deepEqual(extractTopics('what do you think about drake'), ['drake']);
  assert.deepEqual(extractTopics('perfect'), []);
  assert.deepEqual(extractTopics("okay it's setup"), []);
  assert.ok(!extractTopics('how tall is the eiffel tower in meters')
    .includes('meters'));
});

// --- Speech acts ----------------------------------------------------

test('speech act table', () => {
  const table = [
    ['how tall is the eiffel tower', 'question-factual'],
    ['what is the capital of france', 'question-factual'],
    ['why is the sky blue', 'question-factual'],
    ['what do you think about drake', 'question-opinion'],
    ['do you like drake', 'question-opinion'],
    ['is valorant worth it', 'question-opinion'],
    ['who is better drake or kendrick', 'question-opinion'],
    ['drake or kendrick?', 'question-opinion'],
    ['thoughts on the new update', 'question-opinion'],
    ['should i buy a pc', 'question-opinion'],
    ['is paris in france', 'question-yesno'],
    ['can penguins fly', 'question-yesno'],
    ['can you swim', 'question-yesno'],
    ['how do i make rice', 'question-howto'],
    ['how do i fix my pc', 'question-howto'],
    ['who are you', 'question-identity'],
    ['are you a bot', 'question-identity'],
    ['wdym', 'question-clarification'],
    ['huh', 'question-clarification'],
    ["okay it's setup", 'ack'],
    ['perfect', 'ack'],
    ['bet', 'ack'],
    ['say less', 'ack'],
    ['all set', 'ack'],
    ['got it', 'ack'],
    ['exactly', 'agreement'],
    ['fr', 'agreement'],
    ['yeah', 'agreement'],
    ['nah', 'disagreement'],
    ['cap', 'disagreement'],
    ['drake is washed', 'statement'],
    ['i love minecraft', 'statement'],
    ['ranked is so cooked', 'statement'],
    ['yo', 'greeting'],
    ['whats good', 'greeting'],
    ['how are you', 'greeting'],
    ['gn', 'farewell'],
    ['bye everyone', 'farewell'],
    ['thanks bro', 'thanks'],
    ['ty', 'thanks'],
    ['my bad', 'apology'],
    ['you are trash', 'insult'],
    ['ur trash at valorant', 'insult'],
    ['shut up', 'insult'],
    ['L', 'insult'],
    ['ur actually funny', 'compliment'],
    ['you are so smart', 'compliment'],
    ['W', 'compliment'],
    ['good bot', 'compliment'],
    ['i hate my life', 'vent'],
    ['im so tired', 'vent'],
    ['lol', 'joke'],
    ['jk', 'joke'],
    ['explain drake', 'request'],
    ['can you help me with homework', 'request'],
    ['tell me about drake', 'request'],
    ['rate drake', 'request'],
    ['wow', 'reaction'],
    ['', 'empty']
  ];
  for (const [t, expected] of table) {
    assert.equal(act(t), expected, t);
    assert.ok(SPEECH_ACTS.includes(expected), expected);
  }
});

test('vocative bot name does not break classification', () => {
  const c = { botNames: ['cash'], now: NOW };
  assert.equal(act('yo cash', c), 'greeting');
  assert.equal(act('perfect cash', c), 'ack');
  assert.equal(act('thanks cash', c), 'thanks');
  assert.equal(act('bye cash', c), 'farewell');
  assert.equal(act('cash', c), 'greeting');
  assert.equal(act('cash what do you think about drake', c),
    'question-opinion');
  assert.equal(act('cash is trash', c), 'insult');
  assert.equal(act('cash is funny', c), 'compliment');
  const r = analyzeDiscourse('yo cash', c);
  assert.equal(r.directedness.directed, true);
  assert.equal(r.directedness.addressedName, 'cash');
  assert.equal(r.topic, null);
});

test('question structure carries kind and expectation', () => {
  const f = analyzeDiscourse('how tall is the eiffel tower', directed);
  assert.equal(f.isQuestion, true);
  assert.deepEqual(f.question,
    { kind: 'factual', expects: 'fact', rhetorical: false });
  const o = analyzeDiscourse('do you like drake', directed);
  assert.equal(o.question.expects, 'opinion');
  const a = analyzeDiscourse('perfect', directed);
  assert.equal(a.isQuestion, false);
  assert.equal(a.question, null);
  assert.ok(isQuestionAct('question-yesno'));
  assert.ok(isClosureAct('ack'));
});

// --- factAnswer -----------------------------------------------------

test('factAnswer: curated facts answer cleanly', () => {
  const cases = [
    ['how tall is the eiffel tower', /330 meters/],
    ['how many meters is the eiffel tower', /330 meters/],
    ['what is the capital of france', /Paris/],
    ['what is the capital of australia', /Canberra/],
    ['capital of japan?', /Tokyo/],
    ['what is the currency of japan', /yen/],
    ['what is the largest planet', /Jupiter/],
    ['what is the smallest country', /Vatican City/],
    ['how many continents are there', /seven/],
    ['how many planets are there', /eight/],
    ['is the earth flat', /^No/],
    ['can penguins fly', /^No/],
    ['what is the speed of light', /299,792,458/],
    ['at what temperature does water boil', /100°C/],
    ['who wrote romeo and juliet', /Shakespeare/],
    ['who painted the mona lisa', /da Vinci/],
    ['when did humans first land on the moon', /1969/],
    ['how many bones are in the human body', /206/],
    ['how many sides does a hexagon have', /6 sides/],
    ['what is the chemical symbol for gold', /Au/],
    ['what is the symbol for water', /H₂O/],
    ['what is 2+2', /= 4/],
    ['what is 12 * 7', /= 84/],
    ['calculate (3 + 4) * 5', /= 35/],
    ['how many meters in a kilometer', /1000 meters/],
    ['how many feet in 10 meters', /32\.81 feet/],
    ['convert 5 km to miles', /3\.11 miles/],
    ['100 fahrenheit to celsius', /37\.78°C/],
    ['how many days in a week', /7 days|seven/],
    ['how many minutes in an hour', /60/]
  ];
  for (const [q, re] of cases) {
    const a = factAnswer(q);
    assert.equal(typeof a, 'string', q);
    assert.match(a, re, q);
    assert.ok(!/mixed on|is whatever|eh,/.test(a), q);
  }
});

test('factAnswer: honest null for opinion, personal, volatile, unknown', () => {
  for (const q of [
    'what do you think about drake',
    'do you like drake',
    'is valorant worth it',
    'should i buy a pc',
    'how tall is my brother',
    'what is the capital of atlantis',
    'what is the currency of narnia',
    'who is the president right now',
    'what is the price of bitcoin',
    'how many people live in paris',
    'why is the sky blue',
    'is paris in france',
    'who won the game last night',
    'perfect',
    "okay it's setup",
    '',
    'drake is washed'
  ]) {
    assert.equal(factAnswer(q), null, q);
  }
});

test('unknown factual question: honest-unknown guidance plus lookup hook', () => {
  const r = analyzeDiscourse('why is the sky blue', directed);
  assert.equal(r.speechAct, 'question-factual');
  assert.equal(r.answerability.answerable, false);
  assert.equal(r.answerability.kind, 'unknown-fact');
  assert.equal(r.answerability.honestUnknown, true);
  assert.equal(r.answerability.lookupHook.type, 'fact-lookup');
  assert.equal(r.answerability.lookupHook.topic, 'sky');
  assert.equal(r.guidance.mode, 'honest-unknown-or-lookup');
  assert.match(r.guidance.fallbackReply, /not gonna guess/);
  assert.equal(r.guidance.suggestedReply, null);
  assert.ok(r.guidance.forbid.includes('opinion-template'));
});

test('pronoun question without context needs context, not a guess', () => {
  const r = analyzeDiscourse('is he coming', directed);
  assert.equal(r.speechAct, 'question-yesno');
  assert.equal(r.answerability.kind, 'needs-context');
  assert.equal(r.answerability.needsContext, true);
  assert.equal(r.answerability.lookupHook, null);
  assert.equal(r.guidance.mode, 'clarify');
});

// --- Directedness and silence ---------------------------------------

test('directedness: names, mentions, replies, DMs, other people', () => {
  const c = { botNames: ['cash'], now: NOW };
  assert.equal(analyzeDiscourse('yo cash', c).directedness.directed, true);
  assert.equal(analyzeDiscourse('what do you think', c)
    .directedness.directed, true);
  assert.equal(analyzeDiscourse('drake is washed', c)
    .directedness.target, 'room');
  assert.equal(analyzeDiscourse('hello', { ...c, isDM: true })
    .directedness.score, 1);
  assert.equal(analyzeDiscourse('yeah', { ...c, isReplyToBot: true })
    .directedness.directed, true);
  assert.equal(analyzeDiscourse('<@123> perfect',
    { ...c, mentionsBot: true }).directedness.directed, true);
  const other = analyzeDiscourse('<@999> perfect',
    { ...c, mentionsBot: false });
  assert.equal(other.directedness.target, 'other-person');
  assert.equal(other.recommendation, 'stay-silent');
  const addressedOther = analyzeDiscourse('perfect',
    { ...c, addressedToOther: true });
  assert.equal(addressedOther.recommendation, 'stay-silent');
  const botAuthor = analyzeDiscourse('drake is washed',
    { ...c, authorIsBot: true });
  assert.equal(botAuthor.recommendation, 'stay-silent');
  assert.equal(botAuthor.directedness.target, 'self');
});

test('follow-up right after the bot spoke is still directed', () => {
  const r = analyzeDiscourse('yeah exactly', {
    botNames: ['cash'], now: NOW, topic: 'drake', topicAt: NOW - 5000,
    recentLines: [{ text: 'drake run was unmatched', isBot: true, at: NOW - 5000 }]
  });
  assert.equal(r.directedness.directed, true);
  assert.ok(r.directedness.hints.includes('follow-up-after-bot'));
  assert.equal(r.thread.relevance, 'continuation');
  assert.equal(r.thread.carryTopic, 'drake');
});

test('closure loop: bot acked, user acks again -> stay silent', () => {
  const r = analyzeDiscourse('bet', {
    ...directed,
    recentLines: [{ text: 'bet', isBot: true, at: NOW - 1000 }]
  });
  assert.equal(r.recommendation, 'stay-silent');
  assert.match(r.guidance.reason, /closure/);
  assert.ok(r.guidance.forbid.includes('ack-loop'));
});

test('directed ack/thanks/farewell are ack-only with brief suggestions', () => {
  const ack = analyzeDiscourse('perfect', directed);
  assert.equal(ack.recommendation, 'ack-only');
  assert.equal(ack.guidance.suggestedReply, 'bet');
  const thanks = analyzeDiscourse('thanks bro', directed);
  assert.equal(thanks.guidance.suggestedReply, 'anytime');
  const gn = analyzeDiscourse('gn', directed);
  assert.equal(gn.guidance.suggestedReply, 'night');
  for (const r of [ack, thanks, gn]) {
    assert.equal(r.silence.recommended, false);
    assert.equal(r.silence.acceptable, true);
    assert.equal(r.topicTemplateAllowed, false);
  }
});

// --- Thread relevance and stale expiry ------------------------------

test('stale topic expires and is never reused by the bot', () => {
  const staleAt = NOW - DEFAULT_STALE_TOPIC_MS - 1;
  const r = analyzeDiscourse('yeah exactly', {
    ...directed, topic: 'drake', topicAt: staleAt
  });
  assert.equal(r.thread.contextTopicStale, true);
  assert.equal(r.thread.carryTopic, null);
  assert.equal(r.thread.shouldReuseTopic, false);
  assert.equal(r.thread.forbidStaleTopic, true);
  assert.ok(r.signals.includes('stale-context-topic'));

  const fresh = analyzeDiscourse('yeah exactly', {
    ...directed, topic: 'drake', topicAt: NOW - 1000
  });
  assert.equal(fresh.thread.contextTopicStale, false);
  assert.equal(fresh.thread.carryTopic, 'drake');
});

test('user re-raising an old topic is a returning topic, owned by them', () => {
  const r = analyzeDiscourse('drake is washed', {
    ...directed, topic: 'drake', topicAt: NOW - 3_600_000
  });
  assert.equal(r.thread.relevance, 'returning-topic');
  assert.equal(r.thread.carryTopic, 'drake');
  assert.equal(r.thread.contextTopicStale, true);
});

test('topic shift and new topic carry the new topic only', () => {
  const shift = analyzeDiscourse('what do you think about kendrick', {
    ...directed, topic: 'drake', topicAt: NOW - 1000
  });
  assert.equal(shift.thread.relevance, 'topic-shift');
  assert.equal(shift.thread.carryTopic, 'kendrick');
  const fresh = analyzeDiscourse('what do you think about kendrick',
    directed);
  assert.equal(fresh.thread.relevance, 'new-topic');
  assert.equal(fresh.thread.carryTopic, 'kendrick');
});

test('custom staleAfterMs is honored', () => {
  const r = analyzeDiscourse('yeah', {
    ...directed, topic: 'drake', topicAt: NOW - 2000, staleAfterMs: 1000
  });
  assert.equal(r.thread.contextTopicStale, true);
  assert.equal(r.thread.staleAfterMs, 1000);
});

// --- Stance and emotion ---------------------------------------------

test('stance: like/dislike/agree/mixed, neutral for questions', () => {
  assert.equal(analyzeDiscourse('i love minecraft', directed)
    .stance.label, 'like');
  assert.equal(analyzeDiscourse('i hate valorant', directed)
    .stance.polarity, 'negative');
  assert.equal(analyzeDiscourse('drake is washed', directed)
    .stance.polarity, 'negative');
  assert.equal(analyzeDiscourse('valorant is good but ranked is trash',
    directed).stance.polarity, 'mixed');
  assert.equal(analyzeDiscourse('exactly', directed).stance.label, 'agree');
  assert.equal(analyzeDiscourse('nah', directed).stance.label, 'disagree');
  // Asking about an opinion is not holding one.
  assert.equal(analyzeDiscourse('do you like drake', directed)
    .stance.polarity, 'neutral');
  assert.equal(analyzeDiscourse('gn', directed).stance.polarity, 'neutral');
  const s = analyzeDiscourse('i love minecraft', directed).stance;
  assert.equal(s.target, 'minecraft');
  assert.ok(s.strength > 0.5);
});

test('emotion: angry, sad, tired, amused, affectionate, distressed', () => {
  assert.equal(analyzeDiscourse('shut up', directed).emotion.label, 'angry');
  assert.equal(analyzeDiscourse('i am so sad', directed).emotion.label, 'sad');
  assert.equal(analyzeDiscourse('im so tired', directed).emotion.label, 'tired');
  assert.equal(analyzeDiscourse('lol', directed).emotion.label, 'amused');
  assert.equal(analyzeDiscourse('thanks bro', directed)
    .emotion.label, 'affectionate');
  const distress = analyzeDiscourse('i want to die', { now: NOW });
  assert.equal(distress.speechAct, 'vent');
  assert.equal(distress.emotion.label, 'distressed');
  assert.equal(distress.recommendation, 'reply');
  assert.equal(distress.guidance.mode, 'support');
  assert.equal(distress.silence.recommended, false);
  const caps = analyzeDiscourse('SHUT UP', directed);
  assert.ok(caps.emotion.intensity > analyzeDiscourse('shut up', directed)
    .emotion.intensity);
});

// --- Entities, guidance modes, shape --------------------------------

test('entities are typed and in message order', () => {
  const r = analyzeDiscourse('who is better drake or kendrick', directed);
  assert.deepEqual(r.topics, ['drake', 'kendrick']);
  assert.equal(r.entities[0].name, 'drake');
  assert.equal(r.entities[0].kind, 'artist');
  const paris = analyzeDiscourse('is paris in france', directed);
  assert.equal(paris.topic, 'paris');
});

test('opinion question is the one place a topic template is allowed', () => {
  const r = analyzeDiscourse('what do you think about drake', directed);
  assert.equal(r.guidance.mode, 'opinion');
  assert.equal(r.topicTemplateAllowed, true);
  const ambient = analyzeDiscourse('what do you think about drake',
    { now: NOW });
  // Second-person question with no name: possibly for the bot, but
  // never template-first without clear directedness.
  assert.equal(ambient.topicTemplateAllowed, false);
  const stmt = analyzeDiscourse('drake is washed', directed);
  assert.equal(stmt.topicTemplateAllowed, true);
  const vent = analyzeDiscourse('i hate this, ranked is so annoying', directed);
  assert.equal(vent.topicTemplateAllowed, false);
});

test('result shape is complete and JSON-safe', () => {
  const r = analyzeDiscourse('how tall is the eiffel tower', directed);
  for (const key of ['text', 'normalized', 'tokens', 'speechAct',
    'secondaryActs', 'confidence', 'isQuestion', 'question',
    'entities', 'topics', 'topic', 'topicAllowed',
    'topicTemplateAllowed', 'stance', 'emotion', 'directedness',
    'answerability', 'thread', 'recommendation', 'replyWorthiness',
    'silence', 'guidance', 'signals']) {
    assert.ok(key in r, key);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  assert.ok(r.confidence > 0 && r.confidence <= 1);
  assert.ok(r.replyWorthiness >= 0 && r.replyWorthiness <= 1);
});

test('empty and junk input never throw and stay silent', () => {
  for (const t of ['', '   ', null, undefined, '???', '...', '12345']) {
    const r = analyzeDiscourse(t, { now: NOW });
    assert.equal(r.recommendation, 'stay-silent', String(t));
    assert.equal(r.topic, null, String(t));
  }
});
