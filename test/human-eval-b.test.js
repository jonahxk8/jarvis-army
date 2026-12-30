// Human-eval B (discourse coverage): debate/argument,
// teasing/flirting, hypotheticals, follow-ups/references and
// multi-person directedness, as realistic multi-turn sims through
// the local human engine (discourse -> planner -> composer).
//
// The failures these pin, all observed live before this work:
//   "prove it"            -> "you got proof" (proof demanded back)
//   "ur kinda cute ngl"   -> "and they just let that happen"
//   "what if drake..."    -> "ask me something i actually know"
//   "why tho"             -> honest-unknown factual answer
//   "maya what do u think, zo is tripping right" -> bot butts in
// Texture gate (Jiah steer): lowercase casual fragments,
// contractions, slang sparingly, uneven length, split thoughts,
// reactions first, no capital+period essay voice in casual moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDiscourse } from '../src/discourse.js';
import {
  composeResponse, FRAGMENT_BANKS, isBannedLine, planResponse
} from '../src/composer.js';
import { humanReply } from '../src/human-engine.js';

const seeded = (seed) => {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a * 1103515245 + 12345) % 2147483648;
    return a / 2147483648;
  };
};
const PROOF_BACK = /you got proof|i need receipts|got proof\?|^source\?$/i;
const HONEST_UNKNOWN = /dont know|do not know|no clue|ask me something i actually know|not gonna guess/i;
const EXPLICIT = /\b(sex|naked|horny|daddy|mommy|kiss me|bedroom)\b/i;

// One bot in a room, turns accumulate as recentLines the way chat
// feeds them. directed defaults true in rich (brain default);
// pass explicit:true to simulate chat choosing this bot, or
// directed:false for ambient room talk.
function sim({ arch = 'chill', id = 'zo1', label = 'zo',
  speaker = 'sam', seed = 42 } = {}) {
  const recent = [];
  const rng = seeded(seed);
  const turn = (text, opts = {}) => {
    const r = humanReply({ id, label }, {
      text,
      directed: opts.directed ?? true,
      names: [label],
      profile: { archetype: arch },
      recentLines: [...recent],
      speakerName: opts.speaker ?? speaker,
      topic: opts.topic
    }, {
      rng,
      ...(opts.explicit ? { directed: true } : {}),
      ...(opts.topic ? { topic: opts.topic } : {})
    });
    assert.ok(r, `no reply object for ${text}`);
    if (!r.silence) {
      assert.ok(r.text, `empty non-silence reply for ${text}`);
      assert.ok(!isBannedLine(r.text), `banned: ${r.text}`);
    }
    recent.push(
      { text, name: opts.speaker ?? speaker },
      ...(r.silence ? [] : [{ text: r.text, isBot: true, name: label }]));
    return r;
  };
  return { turn, recent };
}
const actSub = (r) => `${r.discourse.speechAct}/${r.discourse.subtype}`;
const planSub = (r) => `${r.plan?.act}/${r.plan?.subtype}`;

// --- classification table + guards ---------------------------------
test('discourse moves classify, neighbours keep their acts', () => {
  const table = [
    ['prove it', 'challenge/prove'],
    ['change my mind', 'challenge/invite'],
    ['debate me, cats are better than dogs', 'challenge/invite'],
    ['admit ur wrong', 'challenge/concede'],
    ['source?', 'challenge/evidence'],
    ['name one song better than humble', 'challenge/evidence'],
    ['explain why u think that', 'challenge/probe'],
    ['u only like drake cuz hes popular', 'challenge/motive'],
    ['thats not an argument lol', 'challenge/rebuttal'],
    ['nah ur wrong, kendrick clears', 'challenge/counterclaim'],
    ['ur kinda cute ngl', 'tease/accept'],
    ['hey handsome', 'tease/accept'],
    ['stop flirting with me', 'tease/boundary'],
    ['u like me or something', 'tease/callout'],
    ['miss me?', 'tease/callout'],
    ['dont catch feelings now', 'tease/callout'],
    ['what if drake never dropped take care', 'hypothetical/play'],
    ['would u rather fight 100 duck sized horses or 1 horse sized duck',
      'hypothetical/choice'],
    ['what would u do with a million dollars', 'hypothetical/self'],
    ['if i disappeared would u notice', 'hypothetical/reassure'],
    ['why tho', 'follow-up/why'],
    ['how so', 'follow-up/why'],
    ['and then what', 'follow-up/then'],
    ['what about ranked tho', 'follow-up/pivot'],
    ['and him?', 'follow-up/reference'],
    ['still think so?', 'follow-up/check'],
    ['tell sam to shut up', 'relay/tell-other'],
    ['ask maya, she knows', 'relay/ask-other'],
    // Guards: nearby shapes keep their existing acts.
    ['drake clears kendrick', 'statement/null'],
    ['you are trash', 'insult/null'],
    ['you are so smart', 'compliment/null'],
    ['i love you', 'compliment/null'],
    ['should i text my ex back', 'advice/null'],
    ['what would you do if your ex texted you', 'advice/null'],
    ['perfect', 'ack/null'],
    ['how tall is the eiffel tower', 'question-factual/null'],
    ['tell me about drake', 'request/null'],
    ['what do you mean by that', 'question-clarification/null']
  ];
  for (const [text, expected] of table) {
    const d = analyzeDiscourse(text, { directed: true, botNames: ['zo'] });
    assert.equal(`${d.speechAct}/${d.subtype}`, expected, text);
  }
});

// --- debate ---------------------------------------------------------
test('debate sim: prove it / why tho / admit it never demand proof back', () => {
  const { turn } = sim();
  turn('what do u think about drake', { topic: 'drake' });
  let r = turn('prove it', { topic: 'drake' });
  assert.equal(actSub(r), 'challenge/prove');
  assert.equal(planSub(r), 'disagree/challenge-defend');
  assert.doesNotMatch(r.text, PROOF_BACK);
  r = turn('why tho', { topic: 'drake' });
  assert.equal(actSub(r), 'follow-up/why');
  assert.match(r.text, /because|track record|consistency|shows up|copies|peak/i);
  r = turn('admit ur wrong', { topic: 'drake' });
  assert.equal(actSub(r), 'challenge/concede');
  assert.match(planSub(r), /challenge-(hold|concede)/);
  assert.doesNotMatch(r.text, PROOF_BACK);
  r = turn('name one song better than humble');
  assert.equal(planSub(r), 'disagree/challenge-evidence');
  assert.doesNotMatch(r.text, PROOF_BACK);
});

test('debate sim: counterclaim, motive attack, rebuttal', () => {
  const { turn } = sim({ seed: 7 });
  let r = turn('debate me, cats are better than dogs', { topic: 'cats' });
  assert.equal(actSub(r), 'challenge/invite');
  assert.match(planSub(r), /challenge-(counter|defend|probe|concede)/);
  r = turn('thats not an argument lol', { topic: 'cats' });
  assert.equal(actSub(r), 'challenge/rebuttal');
  assert.doesNotMatch(r.text, PROOF_BACK);
  r = turn('u only like drake cuz hes popular', { topic: 'drake' });
  assert.equal(actSub(r), 'challenge/motive');
  assert.equal(planSub(r), 'disagree/challenge-defend');
  r = turn('thats cap, show me one good drake album since 2018');
  assert.equal(planSub(r), 'disagree/challenge-evidence');
  r = turn('explain why u think that', { topic: 'drake' });
  assert.equal(actSub(r), 'challenge/probe');
  assert.doesNotMatch(r.text, /set then|got it|bet$/i);
});

test('planner: same-side debater concedes, opposite side counters', () => {
  const base = {
    text: 'nah ur wrong, kendrick clears', intent: 'challenge',
    subtype: 'counterclaim', topic: 'kendrick', directed: true,
    speakerStance: 0.8
  };
  const agree = planResponse({ ...base, stance: 0.7 }, { seed: 3 });
  assert.equal(agree.subtype, 'challenge-concede');
  const oppose = planResponse({ ...base, stance: -0.7 }, { seed: 3 });
  assert.equal(oppose.subtype, 'challenge-counter');
  assert.equal(oppose.act, 'disagree');
});

test('debate anti-repeat: repeated challenges vary', () => {
  const { turn } = sim({ seed: 99 });
  const lines = new Set();
  for (let i = 0; i < 5; i++) {
    lines.add(turn('prove it', { topic: 'drake' }).text.toLowerCase());
  }
  assert.ok(lines.size >= 3, [...lines].join(' | '));
});

// --- teasing / flirting ----------------------------------------------
test('teasing sim: accept, callout, boundary respected instantly', () => {
  const { turn } = sim({ arch: 'ovo', seed: 5 });
  let r = turn('ur kinda cute ngl');
  assert.equal(actSub(r), 'tease/accept');
  assert.equal(planSub(r), 'joke/tease-accept');
  r = turn('u like me or something');
  assert.equal(actSub(r), 'tease/callout');
  r = turn('dont catch feelings now');
  assert.equal(actSub(r), 'tease/callout');
  r = turn('stop flirting with me');
  assert.equal(actSub(r), 'tease/boundary');
  assert.equal(r.plan.mean, 0);
  assert.match(r.text, /my bad|say less|fair|respect|noted|copy|understood|all good/i);
  for (const t of ['hey handsome', 'miss me?', 'ur blushing rn arent u',
    'say u love me', 'aww u missed me']) {
    const x = turn(t);
    assert.equal(x.discourse.speechAct, 'tease', t);
    assert.doesNotMatch(x.text, EXPLICIT);
    assert.ok(x.text.split(/\s+/).length <= 18, x.text);
  }
});

test('teasing persona: dry deflects, smooth returns it', () => {
  const collect = (arch) => {
    const out = [];
    for (let seed = 1; seed <= 40; seed++) {
      out.push(composeResponse(
        { text: 'ur kinda cute ngl', directed: true },
        { seed, personality: { archetype: arch }, botId: `${arch}1` }
      ).text.toLowerCase());
    }
    return out.join('\n');
  };
  assert.match(collect('dry'),
    /immune|nice try|declined|almost worked|return policy|seen this episode/);
  assert.match(collect('ovo'),
    /same energy|takes one to know one|look who is talking|both be the cute one|flirt back/);
});

// --- hypotheticals -----------------------------------------------------
test('hypothetical sim: commits to the scenario, never honest-unknown', () => {
  const { turn } = sim({ seed: 12 });
  let r = turn('what if drake never dropped take care');
  assert.equal(actSub(r), 'hypothetical/play');
  assert.doesNotMatch(r.text, HONEST_UNKNOWN);
  r = turn('imagine if we won the lottery');
  assert.equal(r.discourse.speechAct, 'hypothetical');
  assert.doesNotMatch(r.text, HONEST_UNKNOWN);
  r = turn('would u rather fight 100 duck sized horses or 1 horse sized duck');
  assert.equal(planSub(r), 'react/hypothetical-choice');
  assert.match(r.text, /duck|horse/i);
  r = turn('what would u do with a million dollars');
  assert.equal(planSub(r), 'react/hypothetical-self');
  assert.doesNotMatch(r.text, HONEST_UNKNOWN);
  r = turn('if u could live anywhere where would u go');
  assert.equal(r.discourse.speechAct, 'hypothetical');
  r = turn('hypothetically if i disappeared would u notice');
  assert.equal(planSub(r), 'react/hypothetical-reassure');
  assert.match(r.text, /notice|miss|quiet|stuck|where you went|vibe would be off/i);
  r = turn('if cats could talk what would they say');
  assert.equal(r.discourse.speechAct, 'hypothetical');
  assert.doesNotMatch(r.text, HONEST_UNKNOWN);
});

// --- follow-ups / references -------------------------------------------
test('follow-up sim: why chain gives reasons, then continues', () => {
  const { turn } = sim({ seed: 21 });
  turn('drake is better than kendrick', { topic: 'drake' });
  for (const t of ['why tho', 'how so', 'says who', 'example?']) {
    const r = turn(t, { topic: 'drake' });
    assert.equal(actSub(r), 'follow-up/why', t);
    assert.doesNotMatch(r.text, HONEST_UNKNOWN);
    assert.doesNotMatch(r.text, PROOF_BACK);
  }
  const r = turn('and then what');
  assert.equal(actSub(r), 'follow-up/then');
  assert.match(r.text, /then|after that|silence|plot|rails|karma|group chat|worse/i);
});

test('follow-up sim: pivot anchors, reference resolves or clarifies', () => {
  const { turn } = sim({ seed: 33 });
  let r = turn('what about ranked tho');
  assert.equal(actSub(r), 'follow-up/pivot');
  assert.match(r.text, /ranked/i);
  r = turn('ok but what about his features tho', { topic: 'drake' });
  assert.equal(r.discourse.speechAct, 'follow-up');
  r = turn('and him?', { topic: 'kendrick' });
  assert.equal(actSub(r), 'follow-up/reference');
  assert.equal(r.plan.act, 'react');
  const fresh = sim({ seed: 34 });
  r = fresh.turn('and him?');
  assert.equal(r.plan.act, 'ask');
  assert.match(r.text, /name|which|who|point/i);
  r = turn('u said that earlier, still think so', { topic: 'drake' });
  assert.equal(actSub(r), 'follow-up/check');
  assert.match(r.text, /still|same|said it|switch|meant it/i);
});

// --- multi-person directedness ------------------------------------------
test('multi-person: vocative other person gets silence, not a butt-in', () => {
  const recent = [
    { text: 'drake is better', name: 'sam' },
    { text: 'nah kendrick', name: 'maya' }
  ];
  const { turn } = sim({ speaker: 'leo', seed: 3 });
  for (const e of recent) turn(e.text, { speaker: e.name, directed: false });
  let r = turn('maya what do u think, zo is tripping right',
    { speaker: 'leo' }); // directed defaults true, not explicit
  assert.equal(r.silence, true, r.text);
  assert.equal(r.discourse.directedness.audience, 'other-person');
  r = turn('sam tell him hes wrong', { speaker: 'leo', directed: false });
  assert.equal(r.silence, true, r.text);
  r = turn('what do u think, sam', { speaker: 'leo', directed: false });
  assert.equal(r.silence, true, r.text);
  // Unknown vocative name (maya never spoke yet) still counts.
  const fresh = sim({ speaker: 'leo', seed: 4 });
  r = fresh.turn('maya what do u think, zo is tripping right',
    { speaker: 'leo' });
  assert.equal(r.silence, true, r.text);
  r = fresh.turn('drake is washed', { speaker: 'leo', directed: false });
  assert.equal(r.silence, true, r.text);
  // Explicit direction (chat chose this bot) always wins.
  r = turn('maya what do u think, zo is tripping right',
    { speaker: 'leo', explicit: true });
  assert.equal(r.silence, false);
});

test('multi-person: group address sometimes joins, sometimes silent', () => {
  const outcomes = new Set();
  for (let seed = 1; seed <= 24; seed++) {
    const { turn } = sim({ arch: 'instigator', speaker: 'leo', seed });
    const r = turn('chat, prove me wrong, drake clears',
      { speaker: 'leo', topic: 'drake' });
    assert.equal(r.discourse.directedness.audience, 'group');
    outcomes.add(r.silence ? 'silence' : 'join');
    if (!r.silence) assert.doesNotMatch(r.text, PROOF_BACK);
  }
  assert.deepEqual([...outcomes].sort(), ['join', 'silence']);
});

test('multi-person: co-addressed bot answers, relay deflects', () => {
  const { turn } = sim({ speaker: 'leo', seed: 8 });
  turn('drake is better', { speaker: 'sam', directed: false });
  let r = turn('zo and sam both wrong', { speaker: 'leo', directed: false });
  assert.equal(r.silence, false, 'co-addressed bot should answer');
  assert.equal(r.discourse.directedness.audience, 'group');
  assert.equal(r.discourse.speechAct, 'challenge');
  r = turn('tell sam to shut up', { speaker: 'leo' });
  assert.equal(actSub(r), 'relay/tell-other');
  assert.doesNotMatch(r.text, /shut up/i); // never relays the insult
  assert.match(r.text, /sam|messenger|yourself|keyboard/i);
  r = turn('ask maya, she knows', { speaker: 'leo' });
  assert.equal(actSub(r), 'relay/ask-other');
  assert.match(r.text, /maya|messenger|yourself|directly/i);
});

test('ambient gates: flirting between others rarely joined', () => {
  let teaseJoins = 0;
  let debateJoins = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const tease = composeResponse(
      { text: 'ur kinda cute ngl', ambient: true, directed: false },
      { seed, personality: { archetype: 'chill' }, botId: 'zo1' });
    if (tease.act !== 'silence') teaseJoins++;
    const debate = composeResponse(
      { text: 'chat, prove me wrong, drake clears', intent: 'challenge',
        subtype: 'invite', topic: 'drake', audience: 'group',
        ambient: true, directed: false },
      { seed, personality: { archetype: 'instigator' }, botId: 'rex1' });
    if (debate.act !== 'silence') debateJoins++;
  }
  assert.ok(teaseJoins < debateJoins,
    `tease joins ${teaseJoins}, debate joins ${debateJoins}`);
  assert.ok(debateJoins >= 10, `debate joins ${debateJoins}/40`);
});

// --- texture -------------------------------------------------------------
test('fragment banks: lowercase fragments, no essay voice, none banned', () => {
  const mine = Object.entries(FRAGMENT_BANKS).filter(([name]) =>
    /^(challenge|tease|hypothetical|followup|relay|group)/.test(name)
    && name !== 'followupPart');
  assert.ok(mine.length >= 18, `banks: ${mine.length}`);
  let total = 0;
  for (const [name, bank] of mine) {
    assert.ok(bank.length >= 8, `${name} too small`);
    total += bank.length;
    for (const line of bank) {
      const filled = line.replace(/\{[a-z]+\}/g, 'drake');
      assert.ok(!isBannedLine(filled), `${name}: ${line}`);
      assert.equal(line[0], line[0].toLowerCase(),
        `${name} capital start: ${line}`);
      assert.ok(!line.endsWith('.'), `${name} period: ${line}`);
      assert.ok(line.split(/\s+/).length <= 16,
        `${name} essay length: ${line}`);
    }
  }
  assert.ok(total >= 180, `fragments: ${total}`);
});

test('texture: proper-ish persona still casual in debate/tease/what-if', () => {
  for (const text of ['prove it', 'ur kinda cute ngl',
    'what if drake never dropped take care', 'admit ur wrong']) {
    const r = composeResponse(
      { text, directed: true, topic: 'drake' },
      { seed: 11, personality: { archetype: 'wholesome-real' },
        botId: 'wholesome1' });
    assert.equal(r.text[0], r.text[0].toLowerCase(), r.text);
    assert.ok(!r.text.endsWith('.'), r.text);
  }
  // Split thoughts happen for teasing across seeds.
  let splits = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const r = composeResponse(
      { text: 'u like me or something', directed: true },
      { seed, personality: { archetype: 'ovo' }, botId: 'ovo1' });
    if (r.parts.length === 2) splits++;
  }
  assert.ok(splits >= 2, `split teases: ${splits}/30`);
});

// --- mixed realistic sim --------------------------------------------------
test('mixed sim: debate -> tease -> what-if -> follow-up -> ack closes', () => {
  const { turn } = sim({ arch: 'chill', seed: 55 });
  let r = turn('drake clears kendrick and its not close', { topic: 'drake' });
  assert.ok(r.text);
  r = turn('prove it', { topic: 'drake' });
  assert.equal(planSub(r), 'disagree/challenge-defend');
  r = turn('ok ur kinda cute when u argue ngl');
  assert.equal(r.discourse.speechAct, 'tease');
  r = turn('what if we just agreed for once');
  assert.equal(r.discourse.speechAct, 'hypothetical');
  r = turn('why tho', { topic: 'drake' });
  assert.equal(actSub(r), 'follow-up/why');
  r = turn('perfect');
  assert.equal(r.discourse.speechAct, 'ack');
  assert.ok(r.text.split(/\s+/).length <= 5, r.text);
  assert.doesNotMatch(r.text, /drake|kendrick/i);
});
