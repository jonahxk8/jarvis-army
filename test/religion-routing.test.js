// Religion questions must get the sourced answer from religion.js,
// never a random slang bank (seen live: "tell me about islam" ->
// "i tried islam and whats good, not again").
import test from 'node:test';
import assert from 'node:assert/strict';
import { replyLine } from '../src/lines.js';

const bot = { id: 'a', label: 'cash' };
const rng = () => 0.42;

test('jihad gets the sourced explanation', () => {
  assert.match(replyLine(bot, 'jihad', { rng }), /^Jihad literally means striving/);
});

test('islam overview gets the sourced answer, not a slang bank line', () => {
  const reply = replyLine(bot, 'tell me about Islam and whats good about it', { rng });
  assert.match(reply, /tawhid/);
  assert.doesNotMatch(reply, /i tried islam|not again/);
});
