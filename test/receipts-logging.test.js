import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findContradiction, forgetReceipts, receiptCallback, recordReceipt
} from '../src/receipts.js';
import { formatLogs, logEvent, recentLogs, redact }
  from '../src/logging.js';

test('receipts log takes, refuse protected, contradiction, wipe', () => {
  const state = {};
  assert.ok(recordReceipt(state, {
    guildId: 'g', userId: 'u1', text: 'ranked is elite and i love it'
  }));
  assert.equal(recordReceipt(state, {
    guildId: 'g', userId: 'u1', text: 'he is gay and thats a take'
  }), null);
  const contra = findContradiction(state, {
    guildId: 'g', userId: 'u1', text: 'ranked is trash honestly'
  });
  assert.ok(contra);
  assert.match(receiptCallback(state, {
    guildId: 'g', userId: 'u1', text: 'ranked is trash honestly'
  }), /literally said/);
  forgetReceipts(state, { guildId: 'g', userId: 'u1' });
  assert.equal(findContradiction(state, {
    guildId: 'g', userId: 'u1', text: 'ranked is trash'
  }), null);
});

test('logging redacts tokens and ids', () => {
  assert.doesNotMatch(redact('tok abcdefghijklmnopqrstuvwx.abcdef.abcdefghijklmnopqrstuvwxyz123'),
    /abcdefghijklmnopqrstuvwx/);
  logEvent('test-kind', { detail: 'hello 123456789012345678' });
  const entries = recentLogs({ n: 5, kind: 'test-kind' });
  assert.ok(entries.length >= 1);
  assert.doesNotMatch(formatLogs(entries), /123456789012345678/);
});
