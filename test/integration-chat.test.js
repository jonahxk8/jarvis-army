// Chat/brain integration helpers. chat.js itself imports voice.js
// (native deps, absent in CI), so this file tests the brain-side
// exported helpers chat relies on, plus static wiring assertions
// for the allowlist / identity / spoken-reply gates in chat.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-army-test-'));
process.env.MOTHER_TOKEN = 'test-mother-token';
process.env.OWNER_ID = '123456789012345678';
process.env.AI_MODE = 'off'; // local engine only, no external AI
process.env.TOKENS_KEY = 'test-tokens-key';
process.env.DATA_DIR = dataDir;

const brain = await import('../src/brain.js');
const interact = await import('../src/interact.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const chatSrc = fs.readFileSync(path.join(here, '../src/chat.js'), 'utf8');

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const rec = { id: 'bot-xo', label: 'xo', displayName: 'XO' };

test('normalizeEngineReply keeps split parts and meta', () => {
  const out = brain.normalizeEngineReply({
    parts: ['nah', 'not happening'], category: 'disagree',
    style: 'dry', archetype: 'dry-wit'
  });
  // Delimiter never leaks into the single-string text; the split
  // travels as a parts array instead.
  assert.equal(out.text, 'nah not happening');
  assert.deepEqual(out.parts, ['nah', 'not happening']);
  assert.equal(out.category, 'disagree');
  assert.equal(brain.normalizeEngineReply('  yo ').text, 'yo');
  assert.equal(brain.normalizeEngineReply(''), null);
  assert.equal(brain.normalizeEngineReply(null), null);
});

test('engineCallArgs adapts to declared signatures', () => {
  const state = { engine: {} };
  const opts = { guildId: 'g1', channelId: 'c1', userId: 'u1' };
  const byState = brain.engineCallArgs(
    function f(state, opts) { return [state, opts]; },
    { state, rec, text: 'hi', opts });
  assert.equal(byState[0], state);
  assert.equal(byState[1].guildId, 'g1');
  assert.equal(byState[1].bot, rec);
  const byText = brain.engineCallArgs(
    function g(text, opts) { return [text, opts]; },
    { state, rec, text: 'xo hi', opts });
  assert.equal(byText[0], 'xo hi');
  const byCtx = brain.engineCallArgs(
    function h(ctx = {}) { return ctx; },
    { state, rec, text: 'hi', opts });
  assert.equal(byCtx[0].state, state);
  assert.equal(byCtx[0].rec, rec);
});

test('local brain answers via engine with meta, AI off', async () => {
  const state = {};
  const { text, meta } = await brain.thinkWithMeta(rec, {
    text: 'xo hi', speaker: 'jiah', state,
    guildId: 'g1', channelId: 'c1', userId: 'u1',
    approvedSlang: ['fr'], recentLines: []
  });
  assert.ok(text && text.length > 0);
  assert.ok(meta, 'meta present for outcome learning');
  assert.ok(state.engine, 'engine state ensured on caller state');
  assert.match(brain.brainMode(), /local slang \(AI off/);
});

test('venting stays support-only in local path', () => {
  const { text } = brain.localThinkWithMeta(rec, {
    text: 'i feel awful today, everything is falling apart',
    speaker: 'jiah', state: {}, sentiment: { mood: 'venting' }
  });
  assert.ok(text && text.length > 0);
  assert.ok(!/lol|lmao/i.test(text));
});

test('buildSystemPrompt carries personality, slang, lore, dialogue', () => {
  const prompt = brain.buildSystemPrompt(rec, {
    approvedSlang: ['cooked'],
    loreSummary: 'the great pineapple debate',
    dialogue: { summary: 'talking about ranked' },
    channelMemorySummary: 'channel loves ranked'
  });
  assert.match(prompt, /cooked/);
  assert.match(prompt, /pineapple/);
  assert.match(prompt, /ranked/);
});

test('forgetBrainUser drops contexts containing the user', async () => {
  await brain.think(rec, {
    text: 'hello there', speaker: 'jiah',
    contextId: 'text:c9', userId: 'forget-me-user'
  });
  const before = brain.memoryStats();
  const dropped = brain.forgetBrainUser({
    userId: 'forget-me-user', state: {}, allGuilds: true
  });
  assert.ok(dropped >= 1);
  assert.ok(brain.memoryStats().contexts <= before.contexts);
});

test('chat wiring: allowlist, identity, spoken replies exported', () => {
  // Allowlist gate on the shared plan + central send path.
  assert.match(chatSrc, /channel-not-allowed/);
  assert.match(chatSrc, /export const gateAllows/);
  // Real Discord identity into wake/name parsing with guildId.
  assert.match(chatSrc, /export function identityForEntry/);
  assert.match(chatSrc, /parseNameCalls\(msg\.content, identities, \{ guildId: msg\.guildId \}\)/);
  assert.match(chatSrc, /parseWake\(msg\.content, identities, \{ guildId: msg\.guildId \}\)/);
  assert.match(chatSrc, /export function entryForNameCall/);
  // Spoken replies: provider setter + safe-text gate.
  assert.match(chatSrc, /export function setVoicePresenceProvider/);
  assert.match(chatSrc, /export function speakEligibleText/);
  // Outcome / intervention / reaction exports for index + autopilot.
  assert.match(chatSrc, /export function noteReactionOutcome/);
  assert.match(chatSrc, /export function noteActivityIntervention/);
  // Forget-me bypasses the allowlist.
  assert.match(chatSrc, /forgetEverywhere/);
});


// --- mother-driven wake path (live "hey zo" / "pall hi" failure) ---
// Pool jo/cash/zo online but limited (no Message Content): army
// handlers saw empty content and cached an ignore plan, so name
// calls never replied. Mother has the intent and drives instead.
const POOL = [
  { id: 'b-jo', label: 'jo' },
  { id: 'b-cash', label: 'cash' },
  { id: 'b-zo', label: 'zo', nicknamesByGuild: { g1: 'pall' } }
];

test('mother-drive simulation: limited army defers, mother drives "pall hi" to zo', () => {
  // What zo's limited client sees: guild message, empty content.
  const armyView = brain.motherDriveDecision({
    source: 'army', isDM: false, content: '', limited: true,
    isOwner: true, prefix: '!'
  });
  assert.equal(armyView.action, 'defer');
  assert.equal(armyView.drive, false);
  assert.equal(armyView.reason, 'limited-no-message-content');

  // What mother sees: the real words, nickname included.
  const motherView = brain.motherDriveDecision({
    source: 'mother', isDM: false, content: 'pall hi',
    isOwner: true, prefix: '!'
  });
  assert.equal(motherView.action, 'drive');
  assert.equal(motherView.drive, true);

  // The named bot is selected by nickname and the verdict replies.
  const wake = interact.parseWake('pall hi', POOL, { guildId: 'g1' });
  const calls = interact.parseNameCalls('pall hi', POOL, { guildId: 'g1' });
  assert.equal(wake.kind, 'label');
  assert.equal(wake.label, 'zo');
  assert.deepEqual(calls.map((c) => c.label), ['zo']);
  const verdict = interact.decideInteraction({
    interact: true, wake, userCooldownReady: true // owner bypass
  });
  assert.deepEqual(verdict, { action: 'reply', reason: 'wake-label', target: 'label' });

  // "hey zo" (filler + short name) routes the same way.
  const heyWake = interact.parseWake('hey zo', POOL, { guildId: 'g1' });
  assert.equal(heyWake.kind, 'label');
  assert.equal(heyWake.label, 'zo');
  assert.equal(interact.decideInteraction({
    interact: true, wake: heyWake, userCooldownReady: true
  }).action, 'reply');
});

test('mother-drive dedupe: exactly once across mother + army', () => {
  // Mother claimed first: even a full army handler stands down.
  assert.equal(brain.motherDriveDecision({
    source: 'army', content: 'pall hi', limited: false,
    claimedBy: 'mother', prefix: '!'
  }).action, 'stand-down');
  // A full army handler claimed first: mother stands down.
  assert.equal(brain.motherDriveDecision({
    source: 'mother', content: 'pall hi',
    claimedBy: 'army', prefix: '!'
  }).action, 'stand-down');
  // A second army handler stands down too (same source).
  assert.equal(brain.motherDriveDecision({
    source: 'army', content: 'pall hi', limited: false,
    claimedBy: 'army', prefix: '!'
  }).action, 'stand-down');
});

test('mother-drive routing table: DMs, commands, bots, mentions', () => {
  const d = brain.motherDriveDecision;
  // DMs stay army-client driven; mother never intercepts.
  assert.equal(d({ source: 'mother', isDM: true, content: 'hi' }).reason,
    'dm-army-only');
  assert.equal(d({ source: 'army', isDM: true, content: 'hi', limited: true }).drive,
    true);
  // Prefix/command-shaped: mother + owner-army skip (index routes);
  // non-owner prefix still reaches the army plan (!forgetme).
  assert.equal(d({ source: 'mother', content: '!whynot', isOwner: true }).action,
    'ignore');
  assert.equal(d({ source: 'army', content: '!whynot', isOwner: true }).reason,
    'owner-command');
  assert.equal(d({ source: 'army', content: '!forgetme', isOwner: false }).drive,
    true);
  // Bot-authored stays army-only: mother never drives the chain.
  assert.equal(d({ source: 'mother', authorBot: true, content: 'lol' }).action,
    'ignore');
  // Limited but mentioned / replied-to: content is supplied, drive.
  assert.equal(d({
    source: 'army', content: '<@9> hi', limited: true, mentionedSelf: true
  }).drive, true);
  assert.equal(d({
    source: 'army', content: '', limited: true, replyToArmyBot: true
  }).drive, true);
  // Full bot staring at empty content still defers to mother.
  assert.equal(d({ source: 'army', content: '', limited: false }).action,
    'defer');
  assert.equal(d({ source: 'army', content: 'hey zo', limited: false }).drive,
    true);
});

test('chat wiring: mother path, dedupe claim, wake diagnostics', () => {
  assert.match(chatSrc, /export async function onMotherMessage\(mother, msg\)/);
  assert.match(chatSrc, /export function claimMessageForTreatment\(msgId, source/);
  assert.match(chatSrc, /export function shouldArmyDeferToMother/);
  assert.match(chatSrc, /motherDriveDecision\(/);
  // Shared plan cannot be poisoned by an empty-content handler.
  assert.match(chatSrc, /!entry\.contentful && contentful/);
  // Sends go through the acting bot's own client/channel, never
  // mother's channel object.
  assert.match(chatSrc, /channel\.client === client \? channel : null/);
  assert.match(chatSrc, /msg\.channel\?\.client === client \? msg\.channel : null/);
  // Diagnostics exports + bounded history + record fields.
  assert.match(chatSrc, /export function lastWakeDecision\(\)/);
  assert.match(chatSrc, /export function wakeDecisionHistory\(\)/);
  assert.match(chatSrc, /export function explainLastWake\(\)/);
  assert.match(chatSrc, /WAKE_HISTORY_MAX = 20/);
  for (const field of [
    'contentPreview', 'handlerBotLabel', 'parseWake', 'parseNameCalls',
    'targetBotId', 'targetLabel', 'allowlisted', 'cooldownReady',
    'budgetRoom', 'isOwner', 'limited', 'sent', 'error'
  ]) {
    assert.match(chatSrc, new RegExp(field), `diag field ${field}`);
  }
  // interactionStats carries the last-decision summary.
  assert.match(chatSrc, /lastWakeDecision: \(\(\) => \{/);
  // Owner cooldown bypass + direct-name budget soft-cap note.
  assert.match(chatSrc, /const cooldownReady = isOwner/);
  assert.match(chatSrc, /budgetBypassed/);
});

// --- voice fix cluster C: greeting pile-on + ||| delimiter leak ---
const converse = await import('../src/converse.js');
const repeat = await import('../src/repeat.js');
const games = await import('../src/games.js');
const pack = await import('../src/pack.js');
const welcome = await import('../src/welcome.js');
const activity = await import('../src/activity.js');
const autopilotSrc = fs.readFileSync(
  path.join(here, '../src/autopilot.js'), 'utf8');

test('delimiter never leaks from pure line generators', () => {
  const cast = [{ label: 'zo' }, { label: 'jo' }, { label: 'cash' }];
  const texts = [
    ...games.wouldYouRather(cast, { topic: 'cats ||| dogs' }).lines.map((l) => l.text),
    ...games.debateLines(cast, 'pineapple ||| pizza').lines.map((l) => l.text),
    ...games.roastBattle(cast).map((l) => l.text),
    games.storyOpener(cast, { topic: 'the ||| incident' }).text,
    games.nextStoryLine(cast[0], { cast }),
    ...games.rateThing(cast, 'ranked ||| queue').map((l) => l.text),
    games.pollLines(cast, ['cats |||', '||| dogs']).opener.text,
    ...games.pollLines(cast, ['cats', 'dogs']).votes.map((l) => l.text),
    welcome.welcomeMessage([{ id: '1', name: 'sam ||| x' }],
      { server: 'uhh ||| server', trend: 'ranked |||' }).text,
    activity.eventAnnouncement('daily-question', { topic: 'ranked ||| queue' }),
    activity.eventRecap('trivia-night', { winner: 'sam ||| x' }),
    repeat.repeatTransform('ranked is a horror ||| game').text,
    repeat.stripMentions('hey ||| chat')
  ];
  const session = pack.createPackSession({
    target: { id: 'u1', name: 'sam ||| x', likes: ['ranked |||'] },
    bots: cast, rounds: 6
  });
  for (let i = 0; i < 8; i++) texts.push(session.next()?.text ?? '');
  for (const text of texts) assert.ok(!text.includes('|||'), text);
});

test('greeting/smalltalk: converse + repeat never join unaddressed', () => {
  const now = Date.now();
  const greeting = converse.analyzeThread([
    { authorId: 'u1', name: 'Sam', bot: false, text: 'hey zo', at: now - 1000 }
  ], { now });
  assert.equal(greeting.greetingExchange, true);
  assert.equal(converse.entryDecision(greeting, { id: 'b-cash', label: 'cash' },
    { now, rng: () => 0 }).join, false);
  // Bot just answered the greeting: next bot backs off.
  const answered = converse.analyzeThread([
    { authorId: 'u1', name: 'Sam', bot: false, text: 'hi jo', at: now - 5000 },
    { authorId: 'b-jo', name: 'jo', bot: true, text: 'yo whats good', at: now - 3000 },
    { authorId: 'u2', name: 'Jo', bot: false, text: 'ranked queue is broken tonight', at: now - 1000 }
  ], { now });
  assert.equal(converse.entryDecision(answered, { id: 'b-cash', label: 'cash' },
    { now, rng: () => 0 }).reason, 'greeting-just-answered');
  // Function words are not a topic.
  const funcs = converse.analyzeThread([
    { authorId: 'u1', name: 'Sam', bot: false, text: 'what is this thing', at: now - 1000 },
    { authorId: 'u2', name: 'Jo', bot: false, text: 'yeah what is that', at: now - 500 }
  ], { now });
  assert.equal(converse.hasRealTopic(funcs), false);
  assert.equal(repeat.repeatEligibility({ content: 'hey zo' }).reason,
    'greeting-smalltalk');
  assert.equal(repeat.repeatEligibility({ content: 'lol same' }).ok, false);
});

test('chat wiring: send-boundary delimiter + named-bot-only greetings', () => {
  // Helper + every final send boundary in chat.js.
  assert.match(chatSrc, /export function splitSendParts\(text, maxParts = 3\)/);
  assert.match(chatSrc, /export const stripSendDelimiter/);
  assert.match(chatSrc, /content: stripSendDelimiter\(text\)/);
  assert.match(chatSrc, /const body = stripSendDelimiter\(first && typo/);
  assert.match(chatSrc, /let parts = splitSendParts\(body, 3\)/);
  assert.match(chatSrc, /const sent = await own\.send\(part\)/);
  assert.doesNotMatch(chatSrc, /own\.send\(body\)/);
  assert.doesNotMatch(chatSrc, /\$\{plan\.absenceLine\} \|\|\|/);
  assert.match(chatSrc, /prependCallbackLine\(plan\.absenceLine, reply\)/);
  assert.match(chatSrc, /export function prependCallbackLine/);
  // Light-touch classification, ambient/multi-name/chime/chain guards.
  assert.match(chatSrc, /export function isLightTouchText\(text, names = \[\]\)/);
  assert.match(chatSrc, /reason: lightTouch \? 'greeting-light-touch'/);
  assert.match(chatSrc, /hasRealTopic\(msg\.content, botNames\) \? namedEntries/);
  assert.match(chatSrc, /greetingRecentlyAnswered\(msg\.channelId\)\) return;/);
  assert.match(chatSrc, /shortenLightReply\(reply\)/);
  assert.match(chatSrc, /noteGreetingAnswered\(msg\.channelId, rec\.id\)/);
  // Autopilot proactive split respects its budget; banter defers.
  assert.match(autopilotSrc, /parts\.length > Math\.max\(1, 6 - used\)/);
  assert.match(autopilotSrc, /greetingRecentlyAnswered\(channelId, now\)/);
  assert.match(autopilotSrc, /greetingRecentlyAnswered\(channel\.id, now\)\) return null/);
});

test('continuity wiring: partner follow-up, signals, whynot', () => {
  assert.match(chatSrc, /continuityDecision\(\{/);
  assert.match(chatSrc, /continuitySignals\(\{/);
  assert.match(chatSrc, /verdict\.target === 'continuity'\) entry = partnerEntry/);
  assert.match(chatSrc, /continuity: plan\?\.continuity/);
  assert.match(chatSrc, /continuity: \$\{c\.state\}/);
  assert.match(chatSrc, /continuity\?\.topicShift \? null/);
});
