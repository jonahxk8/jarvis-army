import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  angerFor, angerLevel, crashoutLines, recordBait
} from '../src/ragebait.js';

test('ragebait meter thresholds, decay, crash, grudge', () => {
  const state = {};
  let now = 1_000_000;
  let last;
  for (let i = 0; i < 8; i++) {
    last = recordBait(state, {
      botId: 'cash', userId: 'u1', archetype: 'hyper', now
    });
    now += 1000;
    if (last.crashed) break;
  }
  assert.equal(last.crashed, true);
  assert.equal(angerFor(state, { botId: 'cash', userId: 'u1', now }).level,
    'exhausted');
  assert.equal(angerLevel(40), 'annoyed');
  assert.equal(angerLevel(70), 'heated');
  const chill = {};
  const r = recordBait(chill, {
    botId: 'zo', userId: 'u1', archetype: 'wholesome-real', now
  });
  assert.ok(r.value < 15);
  assert.equal(crashoutLines({ dialect: 'jamaica' }).length, 3);
});
