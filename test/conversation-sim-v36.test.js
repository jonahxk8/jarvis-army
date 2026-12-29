// v3.6 realistic Discord conversation simulations: multi-person,
// bursts, indirect requests, sarcasm, slang, role requests,
// references, talking over, jokes/insults, ambiguity, multi-bot,
// and the EXACT Gone Quiet regression sequence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasonTurn, qualityGate } from '../src/reasoning.js';
import {
  parseDiscordAction, executeDiscordAction, createRoleLimiter
} from '../src/discord-actions.js';

const ROLES = [
  { id: '1', name: 'Gone Quiet', permissions: ['ViewChannel'],
    position: 2, managed: false },
  { id: '2', name: 'Admin', permissions: ['Administrator'],
    position: 9, managed: false }
];

test('EXACT Gone Quiet regression: honesty, no echo, action/clarify', async () => {
  // Turn 1: comprehension check with no tracked topic.
  const r1 = reasonTurn({
    text: 'zo do you understand what we are talking about',
    speaker: 'Pretz', addressedBot: 'zo', recentLines: []
  });
  assert.equal(r1.type, 'comprehension-check');
  assert.equal(r1.comprehension.known, false);
  assert.equal(r1.comprehension.honestAnswer.canClaimUnderstanding, false);
  const lie = qualityGate('yeah i understand', {
    userText: 'do you understand what we are talking about', reasoning: r1
  });
  assert.equal(lie.ok, false);
  assert.ok(lie.problemCodes.includes('pretend-understanding'));

  // Turn 2: role request, role exists and is safe -> assign.
  const action = parseDiscordAction('put me on Gone Quiet',
    { botNames: ['zo'] });
  assert.equal(action.type, 'roleRequest');
  assert.equal(action.roleQuery, 'Gone Quiet');
  let assigned = null;
  const res = await executeDiscordAction(action, {
    authorId: 'u1', guildId: 'g', channelId: 'c', roles: ROLES,
    botHighestRolePosition: 10, memberRoleIds: [],
    roleLimiter: createRoleLimiter({}),
    assignRole: async (a) => { assigned = a; },
    audit: () => {}
  });
  assert.equal(res.ok, true);
  assert.deepEqual(assigned, { roleId: '1', userId: 'u1' });
  assert.ok(!/put me on/i.test(res.reply), 'never echoes the request');

  // Same request, role unknown -> clarification, never echo/claim.
  const r2 = reasonTurn({
    text: 'put me on Gone Quiet', speaker: 'Pretz',
    addressedBot: 'zo', roles: ['Member']
  });
  assert.deepEqual(r2.unknownConcepts, ['Gone Quiet']);
  assert.ok(r2.clarificationLine);
  for (const bad of ['put me on Gone Quiet',
    'so you want me to put you on Gone Quiet',
    'done, added you to Gone Quiet']) {
    assert.equal(qualityGate(bad, {
      userText: 'put me on Gone Quiet', reasoning: r2
    }).ok, false, bad);
  }
  assert.equal(qualityGate(r2.clarificationLine, {
    userText: 'put me on Gone Quiet', reasoning: r2
  }).ok, true);
});

test('privileged role request refused, staff suggested', async () => {
  const action = parseDiscordAction('give me the Admin role', {});
  const res = await executeDiscordAction(action, {
    authorId: 'u1', guildId: 'g', channelId: 'c', roles: ROLES,
    botHighestRolePosition: 10, memberRoleIds: [],
    roleLimiter: createRoleLimiter({}),
    assignRole: async () => { throw new Error('must not assign'); },
    audit: () => {}
  });
  assert.equal(res.ok, false);
  assert.match(res.reply, /staff/i);
});

test('multi-person talking over: addressed bot + previous tracked', () => {
  const r = reasonTurn({
    text: 'zo what do u think', speaker: 'Jan', addressedBot: 'zo',
    participants: ['Jan', 'Pretz', 'cash'],
    recentLines: ['Pretz: ranked is free rn', 'Jan: no way',
      'cash: ranked at 3am is honest']
  });
  assert.equal(r.speaker, 'Jan');
  assert.equal(r.addressedToBot, true);
  assert.ok(r.previous);
});

test('sarcasm + slang + subtle insult read socially, not literally', () => {
  const s = reasonTurn({
    text: 'great, another monday, just what i needed',
    speaker: 'Pretz', addressedBot: 'zo'
  });
  assert.ok(s.social.sarcasm || s.intent?.intent === 'sarcasm');
  const gate = qualityGate('glad you are happy about monday', {
    userText: 'great, another monday, just what i needed', reasoning: s
  });
  assert.equal(gate.ok, false);
});

test('ambiguity + indirect request clarifies instead of pretending', () => {
  const r = reasonTurn({
    text: 'can u do the thing from earlier', speaker: 'Pretz',
    addressedBot: 'zo', recentLines: []
  });
  assert.equal(r.comprehension.known, false);
});

test('multi-bot: same turn, gate blocks duplicate/circling lines', () => {
  const r = reasonTurn({
    text: 'ranked is rigged ngl', speaker: 'Jan', addressedBot: 'cash'
  });
  const dup = qualityGate('ranked is rigged fr', {
    userText: 'ranked is rigged ngl', reasoning: r,
    recentBotLines: ['ranked is rigged fr']
  });
  assert.equal(dup.ok, false);
});

test('metrics: echo detection across simulated bad replies', () => {
  const cases = [
    ['put me on Gone Quiet', 'put me on Gone Quiet'],
    ['give me the role', 'give me the role'],
    ['do you understand', 'yeah i understand'],
    ['what is Gone Quiet', 'what is Gone Quiet']
  ];
  let blocked = 0;
  for (const [user, bad] of cases) {
    const reasoning = reasonTurn({
      text: user, speaker: 'Pretz', addressedBot: 'zo', roles: []
    });
    if (!qualityGate(bad, { userText: user, reasoning }).ok) blocked++;
  }
  assert.equal(blocked, cases.length);
});

test('cognitive-v2 adopted: delimiter + unverified action claim', () => {
  const r = reasonTurn({
    text: 'put me on Gone Quiet', speaker: 'Pretz',
    addressedBot: 'zo', roles: ['Gone Quiet']
  });
  assert.equal(qualityGate('bet ||| youre on', {
    userText: 'put me on Gone Quiet', reasoning: r, final: true
  }).ok, false);
  assert.equal(qualityGate('done, youre on Gone Quiet', {
    userText: 'put me on Gone Quiet', reasoning: r,
    requireActionConfirmation: true
  }).ok, false);
  assert.equal(qualityGate('done, youre on Gone Quiet', {
    userText: 'put me on Gone Quiet', reasoning: r,
    requireActionConfirmation: true, actionConfirmed: true
  }).ok, true);
});
