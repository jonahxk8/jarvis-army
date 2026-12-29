import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  botToBotDecision, interruptionDecision, pacingDecision,
  spokenShape, textThreadKey, voiceThreadKey
} from '../src/conversation-pacing.js';

test('pacing: directed answers, fast human flow gets silence', () => {
  assert.equal(pacingDecision({ directed: true, rng: () => 0.5 }).action,
    'reply');
  assert.equal(pacingDecision({
    directed: false, humanFlowPerMin: 14, humansTalking: 4
  }).action, 'silence');
  assert.equal(pacingDecision({
    directed: false, botShare: 0.6
  }).action, 'silence');
  assert.equal(pacingDecision({
    directed: false, intent: 'distress'
  }).action, 'support-or-silence');
});

test('bot-to-bot: genuine disagreement/callback only, budget hard', () => {
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: true
  }).kind, 'disagree');
  assert.equal(botToBotDecision({
    sharedJoke: true, humansActive: true
  }).kind, 'callback');
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: true,
    botMessagesLast10Min: 6
  }).action, 'silence');
  assert.equal(botToBotDecision({
    stanceA: 'for', stanceB: 'against', humansActive: false
  }).action, 'silence');
});

test('voice continuity keys + interruption + spoken shape', () => {
  assert.match(voiceThreadKey({ guildId: 'g', channelId: 'c', userId: 'u' }),
    /^voice:g:c:u$/);
  assert.match(textThreadKey({ guildId: 'g', channelId: 'c', userId: 'u' }),
    /^text:g:c:u$/);
  assert.equal(interruptionDecision({ addressedBot: true }).action,
    'stop-and-listen');
  assert.equal(interruptionDecision({ speakerIsBot: true }).action, 'ignore');
  assert.equal(spokenShape('yo **check** https://x.com 😭 this out'),
    'yo check this out');
});
