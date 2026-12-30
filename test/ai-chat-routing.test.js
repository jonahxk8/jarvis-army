// Directed-primary free AI chat: directed casual/banter/follow-up/
// clarification/unknown-concept/role-request turns route to the free
// stack, ambient casual + greetings/insults stay local, per-user/
// channel rate limits and the budget reserve fall back local, echo
// replies are rejected, systems.aiChat=false kills AI chat (factual
// still runs), systems.freeAi=false / AI_MODE=off = zero AI calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Env before the dynamic import: core.js reads it at module load.
// Keys present + AI_MODE=off is the hard-off proof.
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '123456789012345678';
process.env.AI_MODE = 'off';
process.env.GROQ_API_KEY = 'gsk-test-key-present-but-off';
const brain = await import('../src/brain.js');
const r = (opts) => brain.aiRouteDecision(opts);

test('directed chat routes to AI: casual/banter/followup/clarify/unknown/role', () => {
  const casual = r({
    text: 'ranked queue been cooking me all night', directed: true
  });
  assert.equal(casual.useAi, true);
  assert.equal(casual.reason, 'directed-casual');
  assert.equal(casual.primary, true);
  assert.equal(r({
    text: 'that play was actually insane lol', directed: true
  }).reason, 'directed-banter');
  assert.equal(r({ text: 'why tho', directed: true }).reason,
    'directed-followup');
  assert.equal(r({ text: 'wdym by that', directed: true }).reason,
    'directed-clarification');
  assert.equal(r({
    text: 'thoughts on glorpmaxxing', directed: true,
    reasoning: { unknownConcepts: ['glorpmaxxing'] }
  }).reason, 'directed-unknown-concept');
  assert.equal(r({
    text: 'act as my gym coach and fix my split', directed: true
  }).reason, 'directed-role-request');
  assert.equal(r({
    text: 'how was ur day', directed: true, intent: 'smalltalk'
  }).useAi, true, 'directed smalltalk is AI chat, not factual');
  // Directed flag shapes callers already have: context object,
  // directedScore() result, DM.
  assert.equal(r({
    text: 'ranked queue been cooking me',
    context: { directed: { directed: true, score: 0.9 } }
  }).useAi, true);
  assert.equal(r({
    text: 'ranked queue been cooking me', directed: { directed: true }
  }).useAi, true);
  assert.equal(r({
    text: 'ranked queue been cooking me', isDM: true
  }).useAi, true);
  assert.equal(brain.isDirectedTurn({ directed: false, isDM: true }),
    false, 'explicit directed:false wins over DM');
});

test('ambient casual stays local; greetings/insults instant-local even directed', () => {
  assert.equal(r({ text: 'ranked queue been cooking me all night' }).useAi,
    false);
  assert.equal(r({
    text: 'ranked queue been cooking me all night', directed: false
  }).reason, 'casual-local');
  assert.equal(r({ text: 'yo whats good', directed: true }).reason,
    'local-greeting');
  assert.equal(r({
    text: 'hi cash', directed: true, intent: 'greeting'
  }).useAi, false);
  assert.equal(r({ text: 'ur trash lol', directed: true }).reason,
    'local-insult');
  assert.equal(r({
    text: 'you are so dumb', directed: true, intent: 'insult'
  }).useAi, false);
  // A greeting carrying a real factual question still gets answered.
  assert.equal(r({
    text: 'yo what is the capital of france?', directed: true,
    intent: 'greeting'
  }).reason, 'factual');
});

test('aiChat off -> directed chat local, factual still AI; freeAi off -> all local', () => {
  const aiChatOff = { systems: { aiChat: false } };
  assert.equal(r({
    text: 'ranked queue been cooking me', directed: true, state: aiChatOff
  }).reason, 'ai-chat-off');
  assert.equal(r({
    text: 'what is the capital of france?', directed: true,
    state: aiChatOff
  }).useAi, true, 'aiChat is the conversational toggle, not master');
  const freeAiOff = { systems: { freeAi: false } };
  assert.equal(r({
    text: 'what is the capital of france?', directed: true,
    state: freeAiOff
  }).reason, 'free-ai-off');
  assert.equal(r({
    text: 'ranked queue been cooking me', directed: true,
    state: freeAiOff, forceAi: true
  }).useAi, false, 'master toggle beats forceAi');
});

test('budget reserve: low budget keeps directed questions, casual goes local', () => {
  const low = [{ provider: 'groq', model: 'm', used: 90, budget: 100, exhausted: false }];
  assert.equal(brain.aiBudgetFractionRemaining(low), 0.1);
  assert.equal(brain.aiBudgetFractionRemaining([]), null);
  assert.equal(brain.aiBudgetFractionRemaining(
    [{ used: 5, budget: 0, exhausted: false }]), null, 'uncapped = not scarce');
  assert.equal(r({
    text: 'ranked queue been cooking me', directed: true, budgetStatus: low
  }).reason, 'budget-reserve');
  assert.equal(r({
    text: 'should i queue ranked tonight?', directed: true,
    budgetStatus: low
  }).useAi, true, 'directed question prioritized over casual');
  assert.equal(r({
    text: 'thoughts on glorpmaxxing', directed: true,
    reasoning: { unknownConcepts: ['glorpmaxxing'] }, budgetStatus: low
  }).useAi, true, 'unknown-concept clarification still spends');
  const healthy = [{ used: 10, budget: 100, exhausted: false }];
  assert.equal(r({
    text: 'ranked queue been cooking me', directed: true,
    budgetStatus: healthy
  }).useAi, true);
});

test('validateAiReply: echo rejected, real answers and short agreements pass', () => {
  const user = 'ranked is trash and ur wrong about it';
  assert.equal(brain.validateAiReply(user, { userText: user }).reason, 'echo');
  assert.equal(brain.validateAiReply(
    `yeah ${user} fr`, { userText: user }).reason, 'echo',
  'containment echo rejected');
  assert.equal(brain.validateAiReply(
    'the capital of france is paris',
    { userText: 'what is the capital of france?' }).ok, true);
  assert.equal(brain.validateAiReply('yeah', { userText: 'yeah' }).ok, true);
  assert.equal(brain.validateAiReply(
    'queue at this hour is just punishment',
    { userText: 'ranked queue been cooking me all night' }).ok, true);
});

test('rate limits: per-user + per-channel, sliding window, reset', () => {
  brain.resetAiChatRateLimits();
  const limits = { userPerHour: 2, channelPerHour: 3, windowMs: 1000 };
  const hit = (userId, channelId, now = 10_000) =>
    brain.aiChatRateLimitDecision(
      { userId, channelId, now, consume: true, limits });
  assert.equal(hit('u1', 'c1').allowed, true);
  assert.equal(hit('u1', 'c1').allowed, true);
  const userBlocked = hit('u1', 'c2');
  assert.equal(userBlocked.allowed, false);
  assert.equal(userBlocked.reason, 'rate-limited-user');
  assert.equal(hit('u2', 'c1').allowed, true, 'channel at 3 now');
  const channelBlocked = hit('u3', 'c1');
  assert.equal(channelBlocked.allowed, false);
  assert.equal(channelBlocked.reason, 'rate-limited-channel');
  assert.equal(hit('u1', 'c1', 11_001).allowed, true,
    'window slides: old hits expire');
  brain.resetAiChatRateLimits();
  assert.equal(hit('u1', 'c1').allowed, true);
  brain.resetAiChatRateLimits();
  assert.equal(brain.AI_CHAT_RATE_LIMITS.userPerHour, 20);
  assert.equal(brain.AI_CHAT_RATE_LIMITS.channelPerHour, 60);
});

test('prompt carries reasoning package + never-echo/unknown rules, no ids', () => {
  const prompt = brain.buildSystemPrompt({ id: 'b1', label: 'jarvis' }, {
    text: 'thoughts on glorpmaxxing', speaker: 'sam', directed: true,
    reasoning: {
      thread: { topic: 'ranked', summary: 'sam is tilted about queue' },
      topic: 'ranked',
      participants: [{ name: 'sam', role: 'speaker', id: '999888777' }],
      relationship: 'close friend',
      personality: { archetype: 'dry', traits: ['blunt', 'loyal'] },
      unknownConcepts: ['glorpmaxxing'],
      requestedRole: null
    }
  });
  assert.match(prompt, /Reasoning package:/);
  assert.match(prompt, /Thread: topic ranked/);
  assert.match(prompt, /Participants: sam \(speaker\)/);
  assert.match(prompt, /Relationship: close friend/);
  assert.match(prompt, /Unknown concepts \(do NOT pretend to know these/);
  assert.match(prompt, /glorpmaxxing/);
  assert.match(prompt, /never echo or parrot/);
  assert.match(prompt, /do not pretend to understand it/);
  assert.match(prompt, /Answer what was actually asked/);
  assert.ok(!prompt.includes('999888777'), 'participant ids never prompted');
});

test('AI_MODE=off: directed casual makes zero fetch calls', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('must not fetch'); };
  try {
    const out = await brain.thinkWithMeta({ id: 'boff', label: 'jarvis' }, {
      speaker: 'sam', text: 'ranked queue been cooking me all night',
      directed: true, contextId: 'text:off', channelId: 'c1',
      userId: 'u1', guildId: 'g1', state: {}
    });
    assert.ok(out.text.length > 1, 'local reply, never silence');
    assert.notEqual(out.meta.source, 'free-ai');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// AI on needs a fresh process (core.js reads env at load): mock
// fetch, directed casual spends one call and wins, ambient/greeting/
// aiChat-off spend zero, echo + rate-limit fall back local.
test('AI on subprocess: directed casual uses AI, fallbacks stay local', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ai-chat-'));
  const brainUrl = new URL('../src/brain.js', import.meta.url).href;
  const script = path.join(dir, 'probe.mjs');
  fs.writeFileSync(script, `
    let calls = 0; let reply = 'ok'; let lastBody = null;
    globalThis.fetch = async (url, opts) => {
      calls++; lastBody = JSON.parse(opts.body);
      return { status: 200, ok: true, json: async () => ({
        choices: [{ message: { content: reply } }]
      }) };
    };
    const brain = await import(${JSON.stringify(brainUrl)});
    const rec = { id: 'bchat', label: 'jarvis' };
    // shareAiKey on: this probe exercises the owner's global key
    // in a guild (share-off default would stay local by design).
    const base = { speaker: 'sam', guildId: 'g1',
      state: { systems: { shareAiKey: true } } };
    const snap = (out) => ({
      text: out.text, source: out.meta.source,
      aiRoute: out.meta.aiRoute, calls
    });

    reply = 'queue at this hour is just punishment, log off before it gets worse';
    const ambient = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'ranked queue been cooking me all night', directed: false,
      contextId: 'text:c1', channelId: 'c1', userId: 'u-amb' }));
    const greeting = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'yo whats good', directed: true,
      contextId: 'text:c1', channelId: 'c1', userId: 'u1' }));
    const directed = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'ranked queue been cooking me all night', directed: true,
      contextId: 'text:c1', channelId: 'c1', userId: 'u1',
      reasoning: { thread: { topic: 'ranked' },
        participants: [{ name: 'sam', role: 'speaker', id: '999' }],
        relationship: 'close friend' } }));
    const directedSys = lastBody.messages[0].content;
    const aiChatOff = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'ranked queue been cooking me all night', directed: true,
      contextId: 'text:c1', channelId: 'c1', userId: 'u2',
      state: { systems: { aiChat: false, shareAiKey: true } } }));

    reply = 'wait whats glorpmaxxing mean, never heard that one';
    const unknown = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'thoughts on glorpmaxxing', directed: true,
      contextId: 'text:c1', channelId: 'c1', userId: 'u5',
      reasoning: { unknownConcepts: ['glorpmaxxing'] } }));
    const unknownSys = lastBody.messages[0].content;

    reply = 'my aim has been actual garbage today';
    const echo = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'my aim has been actual garbage today', directed: true,
      contextId: 'text:c1', channelId: 'c1', userId: 'u3' }));

    brain.AI_CHAT_RATE_LIMITS.userPerHour = 1;
    reply = 'then stop queueing at 3am, thats the whole problem';
    const rateFirst = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'queue times are actually unplayable rn', directed: true,
      contextId: 'text:c9', channelId: 'c9', userId: 'u4' }));
    const rateSecond = snap(await brain.thinkWithMeta(rec, { ...base,
      text: 'nah fr the queue is cooked tonight', directed: true,
      contextId: 'text:c9', channelId: 'c9', userId: 'u4' }));

    console.log(JSON.stringify({ ambient, greeting, directed,
      directedSysHasReasoning: directedSys.includes('Reasoning package:'),
      directedSysHasEchoRule: directedSys.includes('never echo or parrot'),
      aiChatOff, unknown,
      unknownSysHasUnknown: unknownSys.includes('Unknown concepts'),
      echo, rateFirst, rateSecond }));
  `);
  try {
    const run = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        MOTHER_TOKEN: 'test-mother-token',
        OWNER_ID: '123456789012345678',
        AI_MODE: '',
        GROQ_API_KEY: 'gsk-test-free-key',
        GEMINI_API_KEY: '',
        DATA_DIR: dir
      }
    });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout.trim().split('\n').at(-1));

    assert.equal(out.ambient.calls, 0, 'ambient casual: zero ai calls');
    assert.notEqual(out.ambient.source, 'free-ai');
    assert.equal(out.greeting.calls, 0, 'directed greeting: instant local');
    assert.equal(out.greeting.aiRoute, 'local-greeting');

    assert.equal(out.directed.source, 'free-ai',
      'directed casual is AI-primary');
    assert.equal(out.directed.aiRoute, 'directed-casual');
    assert.equal(out.directed.calls, 1, 'exactly one ai call');
    assert.match(out.directed.text, /punishment/);
    assert.equal(out.directedSysHasReasoning, true);
    assert.equal(out.directedSysHasEchoRule, true);

    assert.equal(out.aiChatOff.calls, 1, 'aiChat off: no new ai call');
    assert.equal(out.aiChatOff.aiRoute, 'ai-chat-off');
    assert.notEqual(out.aiChatOff.source, 'free-ai');
    assert.ok(out.aiChatOff.text.length > 1);

    assert.equal(out.unknown.source, 'free-ai');
    assert.equal(out.unknown.aiRoute, 'directed-unknown-concept');
    assert.equal(out.unknownSysHasUnknown, true);

    assert.notEqual(out.echo.source, 'free-ai',
      'echo reply rejected -> local fallback');
    assert.ok(out.echo.text.length > 1);
    assert.notEqual(out.echo.text, 'my aim has been actual garbage today');

    assert.equal(out.rateFirst.source, 'free-ai');
    assert.equal(out.rateSecond.aiRoute, 'rate-limited-user');
    assert.notEqual(out.rateSecond.source, 'free-ai');
    assert.equal(out.rateSecond.calls, out.rateFirst.calls,
      'rate-limited turn spends no ai call');
    assert.ok(out.rateSecond.text.length > 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
