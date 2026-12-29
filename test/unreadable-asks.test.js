// Questions and commands the engine can't read should get a request
// for a clearer version, never an agree/hype/statement reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replyLine, looksLikeAskOrCommand } from '../src/lines.js';

const bot = { id: 'a', label: 'cash' };
const AGREE = /\b(right same|honestly|facts|tracks|thats it|no doubt|true)\b/;

test('detects asks and commands, with the bot name stripped', () => {
  assert.equal(looksLikeAskOrCommand('speak to me boy', bot), true);
  assert.equal(looksLikeAskOrCommand('cash can u die', bot), true);
  assert.equal(looksLikeAskOrCommand('put me on pack shed', bot), true);
  assert.equal(looksLikeAskOrCommand('HAHAAA', bot), false);
});

test('unreadable commands get a clarifying reply, not agreement', () => {
  for (const t of ['speak to me boy', 'put me on pack shed']) {
    for (let i = 0; i < 25; i++) {
      const r = replyLine(bot, t, { rng: () => (i + 1) / 26 });
      assert.doesNotMatch(r.toLowerCase(), AGREE, `${t} -> ${r}`);
    }
  }
});
