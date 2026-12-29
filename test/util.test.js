import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRAITS, applyMode, claimSlot, cleanLabel, clamp, messageView, normalizeBaseUrl,
  parseCommand, parseEnvInt, pruneMap, redactTokens, traitFor, truncate,
  uniqueLabel
} from '../src/util.js';

test('clamp and parseEnvInt are NaN-proof', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(parseEnvInt(undefined, 8080), 8080);
  assert.equal(parseEnvInt('', 8080), 8080);
  assert.equal(parseEnvInt('abc', 8080), 8080);
  assert.equal(parseEnvInt('NaN', 40), 40);
  assert.equal(parseEnvInt('12', 40), 12);
  assert.equal(parseEnvInt('99999', 8080, { min: 1, max: 65535 }), 65535);
  assert.equal(parseEnvInt('-5', 1200, { min: 0 }), 0);
  assert.equal(parseEnvInt('3.9', 1), 3);
});

test('normalizeBaseUrl strips trailing slashes only', () => {
  assert.equal(normalizeBaseUrl('https://api.x.test/v1/'), 'https://api.x.test/v1');
  assert.equal(normalizeBaseUrl('https://api.x.test/v1///'), 'https://api.x.test/v1');
  assert.equal(normalizeBaseUrl('https://api.x.test/v1'), 'https://api.x.test/v1');
  assert.equal(normalizeBaseUrl('  https://api.x.test/v1/ '), 'https://api.x.test/v1');
});

test('cleanLabel + uniqueLabel keep lookup keys unique', () => {
  assert.equal(cleanLabel('Jarvis Prime!'), 'jarvisprime');
  assert.equal(cleanLabel('a'.repeat(40)).length, 32);
  assert.equal(uniqueLabel('jarvis', []), 'jarvis');
  assert.equal(uniqueLabel('jarvis', ['jarvis']), 'jarvis-2');
  assert.equal(uniqueLabel('jarvis', ['jarvis', 'jarvis-2']), 'jarvis-3');
  assert.equal(uniqueLabel('JARVIS', ['jarvis']), 'jarvis-2');
  assert.equal(uniqueLabel('', []), 'bot');
  assert.equal(uniqueLabel('!!!', ['bot']), 'bot-2');
  const long = uniqueLabel('x'.repeat(32), ['x'.repeat(32)]);
  assert.ok(long.length <= 32 && long.endsWith('-2'));
});

test('traitFor is deterministic and spreads across traits', () => {
  assert.equal(traitFor('jarvis'), traitFor('jarvis'));
  assert.ok(TRAITS.includes(traitFor('friday')));
  const seen = new Set(
    ['jarvis', 'friday', 'edith', 'karen', 'jocasta', 'tadashi', 'bot1', 'bot2',
      'alpha', 'bravo', 'charlie', 'delta'].map(traitFor));
  assert.ok(seen.size >= 4, `expected variety, got ${seen.size}`);
});

test('parseCommand honours multi-char prefixes', () => {
  assert.deepEqual(parseCommand('!say jarvis hello there', '!'),
    { name: 'say', arg: 'jarvis hello there', rest: ['jarvis', 'hello', 'there'] });
  assert.deepEqual(parseCommand('!!say jarvis hi', '!!'),
    { name: 'say', arg: 'jarvis hi', rest: ['jarvis', 'hi'] });
  assert.equal(parseCommand('!!say jarvis hi', '!').name, '!say'); // wrong prefix, wrong parse
  assert.equal(parseCommand('say jarvis hi', '!'), null);
  assert.equal(parseCommand('!', '!'), null);
  assert.equal(parseCommand('!   ', '!'), null);
  assert.equal(parseCommand(null, '!'), null);
  assert.equal(parseCommand('!STATUS', '!').name, 'status');
});

test('applyMode enables only the named mode, off clears all', () => {
  const c = { reply: false, react: false, autoChat: false, interact: true };
  applyMode(c, 'reply');
  assert.deepEqual(c, { reply: true, react: false, autoChat: false, interact: true });
  applyMode(c, 'react');
  assert.deepEqual(c, { reply: true, react: true, autoChat: false, interact: true });
  applyMode(c, 'autochat');
  assert.deepEqual(c, { reply: true, react: true, autoChat: true, interact: true });
  applyMode(c, 'off');
  assert.deepEqual(c, { reply: false, react: false, autoChat: false, interact: false });
  applyMode(c, 'interact');
  assert.deepEqual(c, { reply: false, react: false, autoChat: false, interact: true });
  applyMode(c, 'bogus');
  assert.deepEqual(c, { reply: false, react: false, autoChat: false, interact: true });
});

test('pruneMap drops by age then oldest-first by size', () => {
  const now = 1_000_000;
  const m = new Map([
    ['old', { n: 1, at: now - 10_000 }],
    ['fresh', { n: 1, at: now - 10 }],
    ['raw', now - 20_000]
  ]);
  assert.equal(pruneMap(m, { maxAgeMs: 1000, now }), 2);
  assert.deepEqual([...m.keys()], ['fresh']);

  const big = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
  assert.equal(pruneMap(big, { maxSize: 2 }), 2);
  assert.deepEqual([...big.keys()], ['c', 'd']);
});

test('claimSlot caps per id and refreshes order', () => {
  const m = new Map();
  assert.equal(claimSlot(m, 'msg1', 2), true);
  assert.equal(claimSlot(m, 'msg1', 2), true);
  assert.equal(claimSlot(m, 'msg1', 2), false);
  assert.equal(claimSlot(m, 'msg2', 2), true);
  assert.equal(m.get('msg1').n, 2);
});

test('redactTokens and truncate', () => {
  const token = `${'A'.repeat(24)}.${'b'.repeat(6)}.${'c'.repeat(30)}`;
  assert.equal(redactTokens(`failed for ${token} ok`), 'failed for «token» ok');
  assert.equal(redactTokens('nothing here'), 'nothing here');
  assert.equal(truncate('abcdef', 3), 'abc');
  assert.equal(truncate('ab', 3), 'ab');
  assert.equal(truncate(null, 3), '');
});

test('messageView overrides getter-only channel/client (live bug 2026-12-29)', () => {
  class FakeMessage {
    constructor() { this.id = '1'; this.content = 'cash hi'; }
    get channel() { return 'mother-channel'; }
    get client() { return 'mother-client'; }
  }
  const view = messageView(new FakeMessage(), 'cash-client', 'cash-channel');
  assert.equal(view.channel, 'cash-channel');
  assert.equal(view.client, 'cash-client');
  assert.equal(view.content, 'cash hi');
  assert.equal(view.id, '1');
});
