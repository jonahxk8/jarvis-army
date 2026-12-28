import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideInteraction, isCommonWordName, parseNameCalls
} from '../src/interact.js';

const BOTS = [
  { label: 'friday' },
  { label: 'edith' },
  { label: 'karen' },
  { label: 'big-jarvis-prime', displayName: 'Big Jarvis Prime', aliases: ['jarvis2'] },
  { label: 'chat' },
  { label: 'love' }
];
const labels = (content, bots = BOTS) =>
  parseNameCalls(content, bots).map((c) => c.label);

test('name anywhere wakes that specific bot: start, middle, end', () => {
  assert.deepEqual(labels('friday thoughts?'), ['friday']);
  assert.deepEqual(labels('yo friday you seeing this'), ['friday']);
  assert.deepEqual(labels('that was crazy friday'), ['friday']);
  assert.deepEqual(labels('ask edith'), ['edith']);
  assert.deepEqual(labels('someone tell karen the clip is up'), ['karen']);
  assert.deepEqual(labels('EDITH report'), ['edith']); // case-insensitive
  assert.deepEqual(labels('wait... edith?!'), ['edith']); // punctuation
  assert.deepEqual(labels('fridaaay hi'), ['friday']); // repeated letters
  assert.deepEqual(labels('edith'), ['edith']); // just the name
});

test('reply text is the message with name spans removed', () => {
  assert.equal(parseNameCalls('yo friday you seeing this', BOTS)[0].text,
    'yo you seeing this');
  assert.equal(parseNameCalls('that was crazy friday', BOTS)[0].text,
    'that was crazy');
  assert.equal(parseNameCalls('edith', BOTS)[0].text, '');
});

test('generic jarvis anywhere elects; a named bot outranks it in order', () => {
  const [generic] = parseNameCalls('that jarvis guy is wild', BOTS);
  assert.equal(generic.kind, 'generic');
  assert.equal(generic.label, null);
  assert.deepEqual(labels('jarvis and friday thoughts'), [null, 'friday']);
  assert.deepEqual(labels('jarvisss hi'), [null]);
});

test('renamed bots: display name (multi-word) and old alias both call it', () => {
  assert.deepEqual(labels('big jarvis prime thoughts?'), ['big-jarvis-prime']);
  assert.deepEqual(labels('yo big jarvis prime you up'), ['big-jarvis-prime']);
  assert.deepEqual(labels('ask jarvis2'), ['big-jarvis-prime']);
  // Longest name claims the span: no generic jarvis call as well.
  assert.equal(parseNameCalls('big jarvis prime hi', BOTS).length, 1);
});

test('multiple names: each named bot, in mention order, deduped', () => {
  assert.deepEqual(labels('friday and edith thoughts?'), ['friday', 'edith']);
  assert.deepEqual(labels('edith, friday, karen — thoughts'), ['edith', 'friday', 'karen']);
  assert.deepEqual(labels('friday friday friday'), ['friday']);
  assert.deepEqual(labels('edith tell friday i said hi'), ['edith', 'friday']);
});

test('common-word names need a vocative signal', () => {
  assert.equal(isCommonWordName('chat'), true);
  assert.equal(isCommonWordName('edith'), false);
  assert.equal(isCommonWordName('big jarvis prime'), false);
  // Casual use stays quiet.
  assert.deepEqual(labels('the chat is dead'), []);
  assert.deepEqual(labels('i love this song'), []);
  assert.deepEqual(labels('see you friday'), []);
  assert.deepEqual(labels('on friday we go'), []);
  assert.deepEqual(labels('friday night plans'), []);
  assert.deepEqual(labels('this is chat'), []);
  // Addressed use wakes.
  assert.deepEqual(labels('chat you seeing this'), ['chat']);
  assert.deepEqual(labels('yo chat, thoughts'), ['chat']);
  assert.deepEqual(labels('that was crazy, chat'), ['chat']);
  assert.deepEqual(labels('goodnight love'), ['love']);
  assert.deepEqual(labels('ask love what she thinks'), ['love']);
});

test('no name, partial name, empty: no call', () => {
  assert.deepEqual(labels('hello everyone'), []);
  assert.deepEqual(labels('edithson is here'), []);
  assert.deepEqual(labels('friday is the best day', []), []); // no such bot
  assert.deepEqual(parseNameCalls('', BOTS), []);
  assert.deepEqual(parseNameCalls(null, BOTS), []);
});

test('a bot actually named jarvis is called specifically, not generic', () => {
  const bots = [{ label: 'jarvis' }, { label: 'edith' }];
  const [call] = parseNameCalls('yo jarvis you up', bots);
  assert.equal(call.kind, 'label');
  assert.equal(call.label, 'jarvis');
});

test('decision table: name call respects interact-off, commands, bots', () => {
  // chat.js synthesizes this wake shape from a name call.
  const [call] = parseNameCalls('that was crazy friday', BOTS);
  const wake = { kind: call.kind, label: call.label, text: call.text };
  assert.deepEqual(decideInteraction({ wake }),
    { action: 'reply', reason: 'wake-label', target: 'label' });
  assert.equal(decideInteraction({ wake, interact: false }).reason, 'interact-off');
  assert.equal(decideInteraction({ wake, commandLike: true }).reason, 'command');
  // Bot-authored messages never wake by name (no banter loops).
  assert.equal(decideInteraction({ wake, isBot: true }).reason, 'bot-author');
  assert.equal(decideInteraction({ wake, userCooldownReady: false }).reason,
    'user-cooldown');
});
