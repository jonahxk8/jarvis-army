import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GREETING_REPLIES, WELCOME_LINES, greetingReply, welcomeLine }
  from '../src/greetings.js';
import { WELCOME_LINES as MERGED } from '../src/welcome.js';

test('200+ unique greetings and welcomes', () => {
  const uniq = (a) => new Set(a.map((x) => x.toLowerCase().trim())).size;
  assert.ok(GREETING_REPLIES.length >= 200);
  assert.equal(uniq(GREETING_REPLIES), GREETING_REPLIES.length);
  assert.ok(WELCOME_LINES.length >= 200);
  assert.equal(uniq(WELCOME_LINES), WELCOME_LINES.length);
  assert.ok(MERGED.length >= 200);
  assert.ok(GREETING_REPLIES.some((l) => /wagwan|wah gwaan|big up/.test(l)));
  assert.ok(WELCOME_LINES.some((l) => /wagwan|wah gwaan|bless up/.test(l)));
  assert.doesNotMatch(greetingReply({ name: 'jan' }), /\{name\}/);
  assert.doesNotMatch(welcomeLine({ name: 'jan' }), /\{name\}/);
});
