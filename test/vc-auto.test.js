import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVcAuto, targetBotsFor, vcAutoDecision }
  from '../src/vc-auto.js';

test('vc auto scaling + gates', () => {
  assert.equal(targetBotsFor(1), 1);
  assert.equal(targetBotsFor(4), 2);
  assert.equal(targetBotsFor(9), 3);
  assert.equal(targetBotsFor(9, { maxBots: 2 }), 2);
  assert.equal(vcAutoDecision({ humans: 2, botsHere: 0 }).action, 'join');
  assert.equal(vcAutoDecision({ humans: 2, botsHere: 1 }).reason, 'enough-bots');
  assert.equal(vcAutoDecision({ humans: 3, userLimit: 3, members: 3 }).reason, 'full');
  assert.equal(vcAutoDecision({ humans: 3, allowed: false }).action, 'leave');
  assert.equal(vcAutoDecision({ config: { enabled: false }, humans: 3 }).reason, 'disabled');
  assert.equal(normalizeVcAuto({ maxBots: 99 }).maxBots, 8);
});
