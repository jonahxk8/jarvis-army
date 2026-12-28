import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ambientChance, decideInteraction, electResponder, isAmbientWorthy,
  isCommandLike, isQuestion, isStopPhrase, parseWake
} from '../src/interact.js';

const LABELS = ['jarvis2', 'friday', 'edith'];

test('parseWake: generic jarvis, with filler and punctuation', () => {
  assert.deepEqual(parseWake('jarvis what do you think', LABELS),
    { kind: 'generic', label: null, text: 'what do you think' });
  assert.deepEqual(parseWake('hey jarvis, status?', LABELS),
    { kind: 'generic', label: null, text: 'status?' });
  assert.deepEqual(parseWake('yo jarvis', LABELS),
    { kind: 'generic', label: null, text: '' });
  assert.deepEqual(parseWake('Jarvis: tell me a joke', LABELS),
    { kind: 'generic', label: null, text: 'tell me a joke' });
  assert.equal(parseWake('ok jarvis — thoughts?', LABELS).text, 'thoughts?');
});

test('parseWake: a bot label wakes that bot', () => {
  assert.deepEqual(parseWake('jarvis2 what do you think', LABELS),
    { kind: 'label', label: 'jarvis2', text: 'what do you think' });
  assert.deepEqual(parseWake('hey friday, hi', LABELS),
    { kind: 'label', label: 'friday', text: 'hi' });
  assert.equal(parseWake('EDITH report', LABELS).label, 'edith');
});

test('parseWake: start-of-message only (anywhere = parseNameCalls)', () => {
  assert.equal(parseWake('I told jarvis yesterday', LABELS), null);
  assert.equal(parseWake('that jarvis2 guy', LABELS), null);
  assert.equal(parseWake('jarvison is here', LABELS), null);
  assert.equal(parseWake('friday is the best day', []), null); // no such bot
  assert.equal(parseWake('hello everyone', LABELS), null);
  assert.equal(parseWake('', LABELS), null);
  assert.equal(parseWake(null, LABELS), null);
});

test('isQuestion / ambientChance', () => {
  assert.equal(isQuestion('what time is it'), true);
  assert.equal(isQuestion('you good?'), true);
  assert.equal(isQuestion('that was wild'), false);
  assert.ok(ambientChance('why though') > ambientChance('nice one'));
});

test('isStopPhrase only matches whole-message sign-offs', () => {
  for (const t of ['stop', 'bye', 'ok bye', 'bye jarvis', 'goodbye!', "that's all", 'end chat']) {
    assert.equal(isStopPhrase(t), true, t);
  }
  for (const t of ['stop the music', 'bye the way', 'never gonna give you up', '']) {
    assert.equal(isStopPhrase(t), false, t);
  }
});

test('isCommandLike catches owner and foreign commands, not chat', () => {
  assert.equal(isCommandLike('!doctor', '!'), true);
  assert.equal(isCommandLike('!!doctor', '!!'), true);
  assert.equal(isCommandLike('/roll 20', '!'), true);
  assert.equal(isCommandLike('.play lofi', '!'), true);
  assert.equal(isCommandLike('-5 degrees out', '!'), false);
  assert.equal(isCommandLike('jarvis hi', '!'), false);
  assert.equal(isCommandLike('! jarvis hi', '!'), false);
});

test('isAmbientWorthy needs real words', () => {
  assert.equal(isAmbientWorthy('that play was actually insane'), true);
  assert.equal(isAmbientWorthy('https://example.com/clip'), false);
  assert.equal(isAmbientWorthy(''), false); // attachment-only
  assert.equal(isAmbientWorthy('💀💀💀'), false);
  assert.equal(isAmbientWorthy('k'), false);
  assert.equal(isAmbientWorthy('<@123456> lol'), true);
});

test('electResponder: continuity first, then least-recently-spoke', () => {
  const pool = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const last = new Map([['a', 300], ['b', 100], ['c', 200]]);
  assert.equal(electResponder(pool, { lastSpokeAt: last }).id, 'b');
  assert.equal(electResponder(pool, { preferredId: 'c', lastSpokeAt: last }).id, 'c');
  // Preferred bot offline -> fall back to least-recent.
  assert.equal(electResponder(pool, { preferredId: 'zzz', lastSpokeAt: last }).id, 'b');
  // Never spoke beats spoke-long-ago; pool order breaks ties.
  assert.equal(electResponder(pool, { lastSpokeAt: new Map([['a', 1]]) }).id, 'b');
  assert.equal(electResponder([], {}), null);
});

test('decideInteraction: direct address always answers when interact on', () => {
  const wake = parseWake('jarvis hi', LABELS);
  assert.deepEqual(decideInteraction({ wake }),
    { action: 'reply', reason: 'wake', target: 'elected' });
  assert.deepEqual(decideInteraction({ wake: parseWake('friday hi', LABELS) }),
    { action: 'reply', reason: 'wake-label', target: 'label' });
  assert.deepEqual(decideInteraction({ mentioned: true }),
    { action: 'reply', reason: 'mention', target: 'mentioned' });
  assert.deepEqual(decideInteraction({ replyToArmyBot: true, wake }),
    { action: 'reply', reason: 'reply-to', target: 'reply-to' });
  // No reply mode needed for any of the above.
  assert.equal(decideInteraction({ wake, replyMode: false }).action, 'reply');
});

test('decideInteraction: DM and session paths', () => {
  assert.deepEqual(decideInteraction({ isDM: true }),
    { action: 'reply', reason: 'dm', target: 'dm' });
  assert.equal(decideInteraction({ isDM: true, userCooldownReady: false }).action, 'ignore');
  assert.deepEqual(decideInteraction({ session: true }),
    { action: 'reply', reason: 'session', target: 'session' });
  assert.deepEqual(decideInteraction({ session: true, stopPhrase: true }),
    { action: 'end-session', reason: 'stop', target: 'session' });
  // Session survives interact off; wake does not.
  assert.equal(decideInteraction({ session: true, interact: false }).action, 'reply');
});

test('decideInteraction: interact off, commands, bots, cooldowns', () => {
  const wake = parseWake('jarvis hi', LABELS);
  assert.equal(decideInteraction({ wake, interact: false }).reason, 'interact-off');
  assert.equal(decideInteraction({ mentioned: true, interact: false }).action, 'ignore');
  assert.equal(decideInteraction({ replyToArmyBot: true, interact: false }).action, 'ignore');
  assert.equal(decideInteraction({ wake, commandLike: true }).reason, 'command');
  assert.equal(decideInteraction({ wake, isBot: true }).reason, 'bot-author');
  // Cooldown blocks direct address and never falls through to ambient.
  const blocked = decideInteraction({
    wake, userCooldownReady: false, replyMode: true,
    ambientWorthy: true, question: true, roll: 0
  });
  assert.deepEqual(blocked, { action: 'ignore', reason: 'user-cooldown', target: null });
});

test('decideInteraction: ambient needs reply mode, words, cooldown, roll', () => {
  const base = { replyMode: true, ambientWorthy: true, ambientReady: true };
  assert.deepEqual(decideInteraction({ ...base, question: true, roll: 0.5 }),
    { action: 'reply', reason: 'ambient', target: 'elected' });
  assert.equal(decideInteraction({ ...base, question: false, roll: 0.5 }).action, 'ignore');
  assert.equal(decideInteraction({ ...base, question: false, roll: 0.1 }).action, 'reply');
  assert.equal(decideInteraction({ ...base, question: true, roll: 0, ambientReady: false }).action, 'ignore');
  assert.equal(decideInteraction({ ...base, question: true, roll: 0, ambientWorthy: false }).action, 'ignore');
  assert.equal(decideInteraction({ ...base, replyMode: false, question: true, roll: 0 }).reason, 'no-trigger');
  assert.equal(decideInteraction({}).reason, 'no-trigger');
});
