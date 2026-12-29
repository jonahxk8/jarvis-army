// Directed-at-bot detection: bursts, abbreviations, third-person
// about the bot, name typos/fragments, and the room-talk negatives.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ABBREVIATIONS, DIRECTED_THRESHOLD, abbreviationsIn,
  classifyThirdPersonAboutBot, directedScore, expandAbbreviations,
  matchBotName, matchBotNames, mergeBursts, safeMergedText
} from '../src/directed.js';

const NOW = Date.UTC(2026, 11, 29, 12);
const cash = { botNames: ['cash'], now: NOW };
const score = (text, extra = {}) => directedScore({ text, ...cash, ...extra });

test('burst: "Shut" then "Up" is one thought, clapback not greeting', () => {
  const bursts = mergeBursts([
    { authorId: 'u1', channelId: 'c1', text: 'Shut', at: NOW },
    { authorId: 'u1', channelId: 'c1', text: 'Up', at: NOW + 1500 }
  ]);
  assert.equal(bursts.length, 1);
  assert.equal(bursts[0].mergedText, 'Shut Up');
  assert.equal(bursts[0].count, 2);
  assert.equal(bursts[0].spanMs, 1500);

  const r = score(['Shut', 'Up']);
  assert.equal(r.mergedText, 'Shut Up');
  assert.equal(r.burstCount, 2);
  assert.equal(r.directed, true);
  assert.equal(r.intentHint, 'clapback');
  assert.ok(r.signals.includes('burst'));

  // Same through raw message objects.
  const viaMessages = directedScore({
    ...cash, authorId: 'u1',
    messages: [
      { authorId: 'u1', text: 'shut', at: NOW },
      { authorId: 'u1', text: 'up', at: NOW + 900 }
    ]
  });
  assert.equal(viaMessages.intentHint, 'clapback');
  assert.equal(viaMessages.directed, true);
});

test('mergeBursts: interleaving, gaps, channels and caps break bursts', () => {
  const bursts = mergeBursts([
    { authorId: 'a', channelId: 'c1', text: 'wait', at: NOW },
    { authorId: 'a', channelId: 'c1', text: 'actually', at: NOW + 1000 },
    { authorId: 'b', channelId: 'c1', text: 'lol', at: NOW + 1500 },
    { authorId: 'a', channelId: 'c1', text: 'nvm', at: NOW + 2000 },
    { authorId: 'a', channelId: 'c1', text: 'later thought', at: NOW + 60_000 },
    { authorId: 'a', channelId: 'c2', text: 'other channel', at: NOW + 61_000 }
  ]);
  assert.deepEqual(bursts.map((b) => b.mergedText),
    ['wait actually', 'lol', 'nvm', 'later thought', 'other channel']);
  assert.deepEqual(mergeBursts([]), []);
  assert.equal(mergeBursts(['yo', 'whats good'])[0].mergedText, 'yo whats good');
  // discord.js-shaped fields work too.
  const shaped = mergeBursts([
    { author: { id: 'u9' }, channel: { id: 'c9' }, content: 'shut', createdTimestamp: NOW },
    { author: { id: 'u9' }, channel: { id: 'c9' }, content: 'up', createdTimestamp: NOW + 500 }
  ]);
  assert.equal(shaped[0].authorId, 'u9');
  assert.equal(shaped[0].mergedText, 'shut up');
});

test('expandAbbreviations: dttm/idc/stfu and friends', () => {
  assert.equal(expandAbbreviations('dttm'), "don't talk to me");
  assert.equal(expandAbbreviations('idc fr'), "i don't care for real");
  assert.equal(expandAbbreviations('stfu'), 'shut the fuck up');
  assert.equal(expandAbbreviations('wym'), 'what do you mean');
  assert.equal(expandAbbreviations('ngl icl ong'), "not gonna lie i can't lie on god");
  assert.deepEqual(abbreviationsIn('dttm idc dttm'), ['dttm', 'idc']);
  assert.ok(ABBREVIATIONS.dttm && ABBREVIATIONS.idc && ABBREVIATIONS.stfu);
  // Word boundaries: no expansion inside other words.
  assert.equal(expandAbbreviations('friday'), 'friday');
});

test('kys/kms are never repeated, in any output field', () => {
  assert.ok(!/\bkys\b/i.test(expandAbbreviations('kys cash')));
  assert.ok(!/kill yourself/i.test(expandAbbreviations('kys cash')));
  const r = score('kys cash');
  assert.equal(r.directed, true);
  assert.equal(r.intentHint, 'clapback');
  assert.ok(r.signals.includes('never-repeat'));
  assert.ok(!/\bkys\b|kill yourself/i.test(r.mergedText));
  assert.ok(!/\bkys\b|kill yourself/i.test(r.expandedText));
  assert.ok(!/\bkys\b|kill yourself/i.test(r.replyHint));
  assert.equal(safeMergedText('kys'), '[hostile insult]');
  // kms about yourself is support, not banter.
  const support = score('kms');
  assert.equal(support.intentHint, 'support');
  assert.equal(support.directed, true);
  assert.ok(!/\bkms\b|kill myself/i.test(support.mergedText));
});

test('"Dttm cash" is a dismissal aimed at the bot', () => {
  const r = score('Dttm cash');
  assert.equal(r.directed, true);
  assert.equal(r.intentHint, 'dismissal');
  assert.ok(r.signals.includes('abbrev:dttm'));
  assert.ok(r.signals.includes('name-vocative'));
  assert.match(r.expandedText, /don't talk to me/i);
  assert.equal(score('stfu cash').intentHint, 'dismissal');
  // idc alone is room talk; idc right after the bot spoke is for it.
  assert.equal(score('idc').directed, false);
  const after = score('idc', {
    recentBotSpokeAt: NOW - 5000, lastPartner: true
  });
  assert.equal(after.directed, true);
  assert.equal(after.intentHint, 'dismissal');
});

test('third person about the bot still gets an answer', () => {
  const die = score('Can cash die', { channelActive: true });
  assert.equal(die.directed, true);
  assert.equal(die.intentHint, 'third-person-about-bot');
  assert.equal(die.replyHint, 'nah im forever');
  assert.equal(die.thirdPerson.kind, 'mortality');

  const funny = score('cash is actually funny', { channelActive: true });
  assert.equal(funny.directed, true);
  assert.equal(funny.thirdPerson.kind, 'compliment');

  const dumb = score('cash is so dumb lol', { channelActive: true });
  assert.equal(dumb.directed, true);
  assert.equal(dumb.thirdPerson.kind, 'insult');

  assert.equal(score('cash never replies').directed, true);
  assert.equal(score('who is cash').thirdPerson.kind, 'identity');
  assert.equal(score('i hate cash').directed, true);
  // Direct command form gets the same mortality answer.
  const command = score('cash die');
  assert.equal(command.directed, true);
  assert.equal(command.replyHint, 'nah im forever');

  // classifyThirdPersonAboutBot on its own, both call shapes.
  assert.equal(classifyThirdPersonAboutBot('can cash die', ['cash']).kind, 'mortality');
  assert.equal(classifyThirdPersonAboutBot('can cash die', { botNames: ['cash'] }).directedish, true);
  // Vocative address is not third person.
  assert.equal(classifyThirdPersonAboutBot('yo cash', ['cash']), null);
  assert.equal(classifyThirdPersonAboutBot('cash ur dumb', ['cash']), null);
  assert.equal(classifyThirdPersonAboutBot('ranked is trash', ['cash']), null);
});

test('name typos and fragments still reach the bot', () => {
  for (const text of ['cah hi', 'csh shut up', 'cashh u good', 'cahs yo', 'cas hi']) {
    assert.equal(score(text).directed, true, text);
  }
  assert.equal(matchBotName('cah hi', ['cash']).kind, 'typo');
  assert.equal(matchBotName('cashh hi', ['cash']).kind, 'elongated');
  assert.equal(matchBotName('cas hi', ['cash']).kind, 'fragment');
  assert.equal(matchBotName('jarivs hi', ['jarvis']).kind, 'typo');
  assert.equal(score('cah is funny', { channelActive: true }).directed, true);
  // Ordinary words are not typos of the name.
  for (const text of ['cat hi', 'chat is wild', 'case closed', 'can we play']) {
    assert.equal(matchBotName(text, ['cash']), null, text);
    assert.equal(score(text).directed, false, text);
  }
  // Multi-word names match as a phrase.
  assert.equal(matchBotNames('yo big jarvis', ['big jarvis']).length, 1);
});

test('money-cash is not bot-cash', () => {
  assert.equal(score('i need cash for food').directed, false);
  assert.equal(score('cash app is down').directed, false);
  assert.equal(score('spent all my cash').directed, false);
  assert.equal(matchBotName('need cash', ['cash']), null);
});

test('second person after the bot spoke is directed; cold is weaker', () => {
  const after = score('youre actually funny', { recentBotSpokeAt: NOW - 4000 });
  assert.equal(after.directed, true);
  assert.equal(after.intentHint, 'compliment');
  assert.equal(score('ur trash', { recentBotSpokeAt: NOW - 4000 }).intentHint, 'clapback');
  // Cold second-person compliment in a busy channel could be for a human.
  assert.equal(score('youre actually funny', { channelActive: 5 }).directed, false);
});

test('question into the room right after the bot answered', () => {
  const after = score('is jan ugly', {
    recentBotSpokeAt: NOW - 5000, lastPartner: 'u1', authorId: 'u1'
  });
  assert.equal(after.directed, true);
  assert.equal(after.intentHint, 'question');
  assert.ok(after.signals.includes('question-after-bot'));
  // Recent alone (no partner record) still counts.
  assert.equal(score('what about ranked?', { recentBotSpokeAt: NOW - 8000 }).directed, true);
  // Cold question in an active channel is for the room.
  assert.equal(score('is jan ugly', { channelActive: 5 }).directed, false);
  // Explicitly room-addressed wins even right after the bot spoke.
  const room = score('chat what do yall think', {
    recentBotSpokeAt: NOW - 5000, lastPartner: true
  });
  assert.equal(room.directed, false);
  assert.equal(room.intentHint, 'room-talk');
});

test('room talk and other humans are not hijacked', () => {
  assert.equal(score('yo').directed, false);
  assert.equal(score('yo').intentHint, 'greeting');
  assert.equal(score('ranked is trash', { channelActive: true }).directed, false);
  const sam = score('sam what do you think', { humanNames: ['sam'] });
  assert.equal(sam.directed, false);
  assert.equal(sam.intentHint, 'room-talk');
  assert.equal(score('anyone know the score').directed, false);
  // But a bare greeting from the last partner right after is a follow-up.
  assert.equal(score('yo', {
    recentBotSpokeAt: NOW - 3000, lastPartner: true
  }).directed, true);
  assert.equal(score('yeah', {
    recentBotSpokeAt: NOW - 3000, lastPartner: true
  }).intentHint, 'follow-up');
});

test('vocative, reply, mention and known-author signals', () => {
  assert.equal(score('yo cash').directed, true);
  assert.equal(score('yo cash').intentHint, 'greeting');
  assert.equal(score('cash').intentHint, 'greeting');
  assert.equal(score('he never replies', {
    recentBotSpokeAt: NOW - 3000, lastPartner: true
  }).intentHint, 'third-person-about-bot');
  assert.equal(score('cash what do you think').directed, true);
  assert.equal(score('thanks cash').directed, true);
  assert.equal(score('lol', { replyToBot: true }).directed, true);
  assert.equal(score('lol', { mentionedBot: true }).directed, true);
  const known = score('what do you think', {
    channelActive: 4,
    authorHistory: { interactions: 40, directedCount: 12, relationship: 'fan' }
  });
  assert.ok(known.signals.includes('known-author'));
  // Score contract: 0..1, directed at the threshold.
  for (const text of ['yo', 'yo cash', 'can cash die', 'ranked is trash']) {
    const r = score(text);
    assert.ok(r.score >= 0 && r.score <= 1, text);
    assert.equal(r.directed, r.score >= DIRECTED_THRESHOLD, text);
  }
  assert.deepEqual(score(''), {
    directed: false, score: 0, signals: ['empty'], mergedText: '',
    intentHint: 'unknown', expandedText: '', abbreviations: [],
    burstCount: 1, nameMatch: null, thirdPerson: null, replyHint: null
  });
});
