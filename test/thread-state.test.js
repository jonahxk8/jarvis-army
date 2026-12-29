// Thread-state unit tests: menu parsing, short-reply resolution,
// topic stack pivots/returns, stance, opener guard, reply
// fingerprint/similarity, menu-once + near-duplicate bans, broad
// questions, expiry and serialization. The screenshot failures are
// pinned first: menu -> "jihad", "speak to me boy", and the broad
// Islam question getting the same generic menu verbatim again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  THREAD_TTL_MINUTES, answerShapeFor, createThread,
  currentTopic, deserializeStore, deserializeThread,
  detectBroadQuestion, extractClaim, getOrCreateThread, guardReply,
  isExpired, isMenuReply, isNearDuplicate, noteBotTurn,
  noteUserTurn, openerGuard, openerOf, parseOfferedOptions,
  popTopic, pruneThreadStore, pushTopic, replyFingerprint,
  replyGuard, replySimilarity, resolveShortReply, returnToTopic,
  serializeStore, serializeThread, stanceOf, threadKey,
  threadSummary
} from '../src/thread-state.js';

const MENU = 'I can help with that. Ask me specifically — a verse '
  + '(like 2:255), a topic (patience, women, jihad), or a claim '
  + 'you heard — and I will answer with sources, respectfully.';
const T0 = 1_700_000_000_000;

const menuThread = () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, MENU, { now: T0, topic: 'islam' });
  return thread;
};

test('screenshot: bot menu is remembered, "jihad" picks the option', () => {
  const thread = menuThread();
  assert.deepEqual(thread.pendingOptions, ['patience', 'women', 'jihad']);
  assert.equal(thread.menuUsed, true);
  assert.equal(thread.menuCount, 1);
  assert.equal(currentTopic(thread), 'islam');
  assert.match(thread.openQuestions[0], /patience, women, jihad/);

  const { resolved } = noteUserTurn(thread, 'jihad', { now: T0 + 1000 });
  assert.equal(resolved.kind, 'option');
  assert.equal(resolved.option, 'jihad');
  assert.equal(resolved.optionIndex, 2);
  assert.equal(resolved.topic, 'islam');
  assert.equal(resolved.subtopic, 'jihad');
  assert.equal(resolved.query, 'what is jihad');
  assert.equal(thread.subtopic, 'jihad');
  assert.deepEqual(thread.pendingOptions, []);
  assert.deepEqual(thread.openQuestions, []);
});

test('screenshot: "speak to me boy" is continue, never a topic', () => {
  const thread = menuThread();
  const { resolved, topic } = noteUserTurn(
    thread, 'speak to me boy', { now: T0 + 1000 });
  assert.equal(resolved.kind, 'continue');
  assert.equal(topic, 'islam');
  assert.ok(!thread.topicStack.includes('speak'));
  assert.deepEqual(thread.pendingOptions, ['patience', 'women', 'jihad'],
    'continue leaves the pending menu intact');

  const cold = createThread({ userId: 'u2', channelId: 'c1', now: T0 });
  const read = noteUserTurn(cold, 'speak to me boy', { now: T0 });
  assert.equal(read.resolved.kind, 'continue');
  assert.equal(read.topic, null);
  assert.deepEqual(cold.topicStack, []);
});

test('screenshot: broad Islam question, menu max once, no verbatim repeat', () => {
  const broad = detectBroadQuestion(
    "tell me about Islam and what's good about it");
  assert.deepEqual(broad, { broad: true, subject: 'islam', domain: 'islam' });
  const shape = answerShapeFor(
    "tell me about Islam and what's good about it");
  assert.equal(shape.domain, 'islam');
  assert.ok(shape.aspects.some((a) => /tawhid/.test(a)));
  assert.ok(shape.aspects.some((a) => /mercy/.test(a)));
  assert.ok(shape.aspects.some((a) => /charity|zakat/.test(a)));
  assert.ok(shape.aspects.some((a) => /community|ummah/.test(a)));
  assert.ok(shape.verseRefs.includes('112:1'));

  // First generic menu in a thread is allowed; the same menu (or a
  // reworded one) after a broad question is banned.
  const fresh = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  assert.equal(replyGuard(fresh, MENU).ok, true);
  const thread = menuThread();
  const verbatim = replyGuard(thread, MENU, {
    userText: "tell me about Islam and what's good about it"
  });
  assert.equal(verbatim.ok, false);
  assert.equal(verbatim.reason, 'menu-repeat');
  assert.match(verbatim.suggestion, /tawhid/);
  const reworded = replyGuard(thread,
    'I can help with that, ask me specifically about patience, '
    + 'women or jihad and I will answer with sources.');
  assert.equal(reworded.ok, false);
  assert.equal(reworded.reason, 'menu-repeat');
});

test('short replies resolve: number, ordinal, name, affirm, deny, why, continue', () => {
  const cases = [
    ['2', 'option', 'women'], ['option 3', 'option', 'jihad'],
    ['the second one', 'option', 'women'],
    ['first one', 'option', 'patience'],
    ['last one', 'option', 'jihad'],
    ['women', 'option', 'women'], ['the women one', 'option', 'women'],
    ['lets do patience', 'option', 'patience'],
    ['yeah', 'affirm', null], ['yeah fr', 'affirm', null],
    ['nah', 'deny', null], ['nah bro', 'deny', null],
    ['why', 'why', null], ['why tho', 'why', null],
    ['wym', 'why', null], ['continue', 'continue', null],
    ['go on', 'continue', null], ['tell me more', 'continue', null],
    ['speak to me', 'continue', null]
  ];
  for (const [input, kind, option] of cases) {
    const resolved = resolveShortReply(menuThread(), input, { now: T0 + 1 });
    assert.equal(resolved?.kind, kind, input);
    assert.equal(resolved?.option ?? null, option, input);
    assert.equal(resolved?.topic, 'islam', input);
  }
  // Substantive turns are not short replies.
  assert.equal(resolveShortReply(menuThread(),
    'jihad is a word people misuse a lot in the media honestly',
    { now: T0 + 1 }), null);
  assert.equal(resolveShortReply(menuThread(),
    'what does the quran say about charity', { now: T0 + 1 }), null);
});

test('bare number with no live menu is unresolved, never a topic', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  const { resolved, topic } = noteUserTurn(thread, '2', { now: T0 });
  assert.equal(resolved.kind, 'option');
  assert.equal(resolved.unresolved, true);
  assert.equal(topic, null);
  // Stale menu: options expire before the thread does.
  const stale = menuThread();
  const late = resolveShortReply(stale, '2', { now: T0 + 16 * 60_000 });
  assert.equal(late.unresolved, true);
  // ...but a bare known subtopic still resolves inside its domain.
  const bare = resolveShortReply(menuThread(), 'jihad',
    { now: T0 + 16 * 60_000 });
  assert.equal(bare.kind, 'option');
  assert.equal(bare.via, 'known-subtopic');
});

test('offered-option parsing shapes and false positives', () => {
  assert.deepEqual(parseOfferedOptions(MENU),
    ['patience', 'women', 'jihad']);
  assert.deepEqual(parseOfferedOptions('want ranked, casual, or customs?'),
    ['ranked', 'casual', 'customs']);
  assert.deepEqual(parseOfferedOptions('pick one: ranked, casual, customs'),
    ['ranked', 'casual', 'customs']);
  assert.deepEqual(parseOfferedOptions('1. patience 2. women 3. jihad'),
    ['patience', 'women', 'jihad']);
  assert.deepEqual(parseOfferedOptions('ranked or casual?'),
    ['ranked', 'casual']);
  assert.deepEqual(parseOfferedOptions('do you want ranked or casual?'),
    ['ranked', 'casual']);
  assert.deepEqual(
    parseOfferedOptions('i like ranked, casual is boring, and customs are dead'),
    []);
  assert.deepEqual(
    parseOfferedOptions('ranked is rigged, the matchmaking is cooked, right?'),
    []);
  assert.deepEqual(parseOfferedOptions('ranked is rigged honestly'), []);
  assert.deepEqual(parseOfferedOptions(''), []);
});

test('menu detection: generic menu vs substantive answer with an offer', () => {
  assert.equal(isMenuReply(MENU), true);
  assert.equal(isMenuReply('what do you want to talk about?'), true);
  assert.equal(isMenuReply(
    'Jihad means striving or struggle, mostly self-discipline '
    + '(2:216). Want patience or women next?'), false);
  assert.equal(isMenuReply('ranked is rigged and everyone knows it'), false);
  assert.equal(extractClaim(MENU), null);
  assert.equal(
    extractClaim('Ranked is rigged. Want casual or customs?'),
    'Ranked is rigged.');
});

test('topic stack: pivot pushes, "back to X" pops, commands do not pivot', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  let read = noteUserTurn(thread, 'ranked is rigged', { now: T0 });
  assert.equal(read.topic, 'ranked');
  assert.equal(thread.userStance, 'against');
  read = noteUserTurn(thread, 'school is trash', { now: T0 + 1 });
  assert.equal(read.pivot, true);
  assert.deepEqual(thread.topicStack, ['ranked', 'school']);
  read = noteUserTurn(thread, 'back to ranked', { now: T0 + 2 });
  assert.equal(read.returnedTo, 'ranked');
  assert.deepEqual(thread.topicStack, ['ranked']);
  read = noteUserTurn(thread, 'you are stupid', { now: T0 + 3 });
  assert.equal(read.topic, 'ranked');
  assert.equal(read.pivot, false);
  read = noteUserTurn(thread, 'what is jihad', { now: T0 + 4 });
  assert.equal(read.topic, 'islam');
  assert.equal(read.subtopic, 'jihad');
  assert.deepEqual(thread.topicStack, ['ranked', 'islam']);
  assert.equal(returnToTopic(thread, 'ranked').found, true);
  assert.equal(popTopic(thread), 'ranked');
  pushTopic(thread, 'homework');
  assert.equal(currentTopic(thread), 'homework');
});

test('stance and agreement tracking', () => {
  assert.equal(stanceOf('ranked is rigged').stance, 'against');
  assert.equal(stanceOf('pineapple pizza is elite').stance, 'for');
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, 'ranked is rigged and everyone knows it', { now: T0 });
  assert.equal(thread.botLastClaim, 'ranked is rigged and everyone knows it');
  const { resolved } = noteUserTurn(thread, 'yeah', { now: T0 + 1 });
  assert.equal(resolved.kind, 'affirm');
  assert.equal(resolved.refersTo, thread.botLastClaim);
  assert.equal(thread.agreement, 'affirm');
  noteUserTurn(thread, 'nah', { now: T0 + 2 });
  assert.equal(thread.agreement, 'deny');
  const why = noteUserTurn(thread, 'why', { now: T0 + 3 });
  assert.equal(why.resolved.refersTo, thread.botLastClaim);
});

test('opener guard rejects repeats and suggests an unused alternate', () => {
  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, 'nah ranked is rigged and everyone knows it', { now: T0 });
  assert.equal(openerOf('nah ranked is rigged'), 'nah');
  assert.equal(openerOf('real talk ranked is rigged'), 'real talk');
  assert.equal(openerOf('ranked is rigged'), null);
  const guard = openerGuard(thread, 'nah thats just wrong honestly');
  assert.equal(guard.ok, false);
  assert.equal(guard.repeated, true);
  assert.ok(guard.suggestion && guard.suggestion !== 'nah');
  assert.ok(guard.revised.startsWith(guard.suggestion));
  assert.match(guard.revised, /thats just wrong/);
  assert.equal(openerGuard(thread, 'wait thats just wrong').ok, true);
  const merged = guardReply(thread, 'nah thats just wrong honestly');
  assert.equal(merged.ok, false);
  assert.equal(merged.reason, 'repeated-opener');
  assert.equal(merged.revised, guard.revised);
});

test('fingerprint, similarity and near-duplicate ban in all categories', () => {
  const fp = replyFingerprint(MENU);
  assert.equal(fp.hash, replyFingerprint(MENU).hash);
  assert.ok(fp.tokens.includes('patience'));
  assert.equal(replySimilarity(MENU, MENU), 1);
  assert.ok(isNearDuplicate(MENU,
    'I can help with that, ask me specifically about patience '
    + 'women or jihad and I will answer with sources'));
  assert.ok(!isNearDuplicate(MENU,
    'Jihad means striving or struggle, mostly self discipline '
    + 'and patience, not terrorism (2:216).'));

  const thread = createThread({ userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, 'ranked is rigged and everyone knows it', { now: T0 });
  const dupe = replyGuard(thread, 'ranked is rigged and everyone knows it');
  assert.equal(dupe.ok, false);
  assert.equal(dupe.reason, 'near-duplicate');
  assert.equal(dupe.similarity, 1);
  assert.equal(replyGuard(thread,
    'casual is where the actual fun is honestly').ok, true);
  // Same text in a DIFFERENT thread (other user/channel) is fine.
  const other = createThread({ userId: 'u2', channelId: 'c9', now: T0 });
  assert.equal(replyGuard(other,
    'ranked is rigged and everyone knows it').ok, true);
});

test('bot turn bookkeeping: options spent by a substantive answer', () => {
  const thread = menuThread();
  noteUserTurn(thread, 'jihad', { now: T0 + 1 });
  const bot = noteBotTurn(thread,
    'Jihad means striving or struggle (2:216).', { now: T0 + 2 });
  assert.equal(bot.isMenu, false);
  assert.deepEqual(thread.pendingOptions, []);
  assert.match(thread.botLastClaim, /striving/);
  assert.equal(thread.botTurns, 2);
  assert.equal(thread.menuCount, 1, 'substantive answer is not a menu');
  // Short ack leaves a pending menu alone.
  const acked = menuThread();
  noteBotTurn(acked, 'yeah', { now: T0 + 1 });
  assert.deepEqual(acked.pendingOptions, ['patience', 'women', 'jihad']);
});

test('expiry, store helpers and pruning', () => {
  const store = {};
  const thread = getOrCreateThread(store,
    { userId: 'u1', channelId: 'c1', now: T0 });
  noteBotTurn(thread, MENU, { now: T0, topic: 'islam' });
  assert.equal(store[threadKey('u1', 'c1')], thread);
  const later = T0 + (THREAD_TTL_MINUTES + 1) * 60_000;
  assert.equal(isExpired(thread, { now: later }), true);
  const fresh = getOrCreateThread(store,
    { userId: 'u1', channelId: 'c1', now: later });
  assert.notEqual(fresh, thread);
  assert.equal(fresh.menuUsed, false);
  assert.deepEqual(fresh.pendingOptions, []);
  // noteUserTurn on an expired thread resets it in place.
  const stale = menuThread();
  noteUserTurn(stale, 'ranked is rigged', { now: later });
  assert.equal(stale.menuUsed, false);
  assert.equal(currentTopic(stale), 'ranked');
  // Prune drops only expired entries, Map or plain object.
  const map = new Map([['a', menuThread()], ['b', fresh]]);
  assert.deepEqual(pruneThreadStore(map, { now: later }), ['a']);
  assert.ok(map.has('b'));
});

test('serialization round-trip keeps menu, stack, guards and summary', () => {
  const thread = menuThread();
  noteUserTurn(thread, 'ranked is rigged', { now: T0 + 1 });
  noteBotTurn(thread, 'nah ranked is rigged and everyone knows it',
    { now: T0 + 2 });
  const plain = serializeThread(thread);
  assert.deepEqual(JSON.parse(JSON.stringify(plain)), plain);
  const revived = deserializeThread(plain);
  assert.equal(revived.menuUsed, true);
  assert.deepEqual(revived.topicStack, thread.topicStack);
  assert.deepEqual(revived.usedOpeners, ['nah']);
  assert.equal(revived.replyHistory.length, thread.replyHistory.length);
  assert.equal(replyGuard(revived, MENU).reason, 'menu-repeat');
  assert.match(threadSummary(revived), /generic menu already used/);
  const store = deserializeStore(serializeStore({ [thread.key]: thread }));
  assert.equal(store[thread.key].userId, 'u1');
  // Tolerant revive of junk / old shapes.
  assert.equal(deserializeThread(null), null);
  const coerced = deserializeThread({ userId: 'u9', topicStack: 'nope' });
  assert.deepEqual(coerced.topicStack, []);
  assert.equal(coerced.key, 'dm:u9');
});

test('broad question variants', () => {
  for (const input of ['tell me about islam', 'explain islam',
    'why islam', 'what is good about islam',
    'what do muslims believe']) {
    const broad = detectBroadQuestion(input);
    assert.equal(broad?.domain, 'islam', input);
    assert.equal(broad?.subject, 'islam', input);
  }
  assert.equal(detectBroadQuestion('explain that'), null);
  assert.equal(detectBroadQuestion('why'), null);
  assert.equal(detectBroadQuestion('ranked is rigged'), null);
  assert.equal(answerShapeFor('tell me about ranked').domain, null);
});
