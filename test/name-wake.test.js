import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideInteraction, isCommonWordName, parseNameCalls, parseWake,
  wakeNamesFor, wakeNameWarnings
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

// Regression: bot's real Discord name is "XO" (xo#2108) but its
// internal label is something else — "Xo hi" got no reply because
// wake matching only knew label/displayName/aliases.
const XO = [{ label: 'bot1', discordUsername: 'xo', discordDisplayName: 'XO' }];

test('real Discord username wakes the bot: "Xo hi" routes to its label', () => {
  const wake = parseWake('Xo hi', XO);
  assert.equal(wake.kind, 'label');
  assert.equal(wake.label, 'bot1'); // internal label, chat routes by it
  assert.equal(wake.text, 'hi');
  assert.equal(wake.phrase, 'xo');
  assert.equal(wake.wakeName, 'xo');
  assert.deepEqual(parseNameCalls('Xo hi', XO).map((c) => c.label), ['bot1']);
});

test('short 2-char name works in every vocative position', () => {
  for (const msg of ['Xo hi', 'yo xo', 'xo?', 'hi xo', 'hey xo, thoughts',
    'that was crazy xo', 'that was crazy, xo', 'xo, you seeing this',
    'ask xo', 'xo']) {
    assert.deepEqual(parseNameCalls(msg, XO).map((c) => c.label),
      ['bot1'], msg);
  }
  assert.equal(parseWake('yo xo', XO).label, 'bot1');
  assert.equal(parseWake('hi xo', XO).label, 'bot1');
  assert.equal(parseWake('xo?', XO).label, 'bot1');
  // Mid-sentence casual mention of a short name stays quiet.
  assert.deepEqual(parseNameCalls('i saw xo yesterday at the store', XO), []);
});

test('"xoxo" never triggers "xo" (whole-token only)', () => {
  assert.deepEqual(parseNameCalls('xoxo', XO), []);
  assert.deepEqual(parseNameCalls('xoxo hi', XO), []);
  assert.deepEqual(parseNameCalls('yo xoxo', XO), []);
  assert.equal(parseWake('xoxo hi', XO), null);
  assert.equal(parseWake('xoxo', XO), null);
});

test('identity fields: username/global/nickname/wakeNames/rec all wake', () => {
  const bots = [
    { label: 'a', username: 'alpha' },
    { label: 'b', globalName: 'Bravo Two' },
    { label: 'c', globalDisplayName: 'Charlie' },
    { label: 'd', discordDisplayName: 'Delta Force' },
    { label: 'e', nickname: 'Echo' },
    { label: 'f', guildNickname: 'Foxtrot' },
    { label: 'g', wakeNames: ['golf cart'] },
    { id: '8', rec: { label: 'h', discordUsername: 'hotel' } },
    { label: 'i', rec: { discordUsername: 'india' } }
  ];
  assert.deepEqual(labels('alpha hi', bots), ['a']);
  assert.deepEqual(labels('bravo two hi', bots), ['b']); // multi-word global
  assert.deepEqual(labels('yo charlie', bots), ['c']);
  assert.deepEqual(labels('delta force thoughts?', bots), ['d']);
  assert.deepEqual(labels('echo hi', bots), ['e']);
  assert.deepEqual(labels('foxtrot hi', bots), ['f']);
  assert.deepEqual(labels('golf cart hi', bots), ['g']);
  assert.deepEqual(labels('hotel hi', bots), ['h']); // nested rec
  assert.deepEqual(labels('india hi', bots), ['i']); // rec under entry
  assert.equal(parseWake('Bravo Two hi', bots).label, 'b');
  assert.equal(parseWake('hotel hi', bots).label, 'h');
});

test('guild nickname only wakes in its own guild', () => {
  const bots = [{ label: 'bot1', nicknamesByGuild: { g1: 'shadowfox' } }];
  assert.deepEqual(
    parseNameCalls('shadowfox hi', bots, { guildId: 'g1' }).map((c) => c.label),
    ['bot1']);
  assert.deepEqual(parseNameCalls('shadowfox hi', bots, { guildId: 'g2' }), []);
  assert.deepEqual(parseNameCalls('shadowfox hi', bots), []); // no guild, no nick
  assert.equal(parseWake('shadowfox hi', bots, { guildId: 'g1' }).label, 'bot1');
  assert.equal(parseWake('shadowfox hi', bots, { guildId: 'g2' }), null);
  // Label still wakes everywhere.
  assert.deepEqual(
    parseNameCalls('bot1 hi', bots, { guildId: 'g2' }).map((c) => c.label),
    ['bot1']);
});

test('multi-word real display name: longest wins over generic jarvis', () => {
  const bots = [
    { label: 'bot1', globalDisplayName: 'Jarvis Prime' },
    { label: 'bot2', discordUsername: 'jarvis' }
  ];
  assert.equal(parseWake('jarvis prime hi', bots).label, 'bot1');
  assert.deepEqual(labels('jarvis prime hi', bots), ['bot1']);
  // Bot whose real username is jarvis is specific, not generic.
  const wake = parseWake('jarvis hi', bots);
  assert.equal(wake.kind, 'label');
  assert.equal(wake.label, 'bot2');
  const [call] = parseNameCalls('yo jarvis you up', bots);
  assert.equal(call.kind, 'label');
  assert.equal(call.label, 'bot2');
});

test('single-char name: exact vocative only', () => {
  const bots = [{ label: 'bot1', discordUsername: 'x' }];
  assert.deepEqual(labels('x hi', bots), ['bot1']);
  assert.deepEqual(labels('yo x', bots), ['bot1']);
  assert.deepEqual(labels('x?', bots), ['bot1']);
  assert.deepEqual(labels('that was crazy x', bots), []); // end alone: no
  assert.deepEqual(labels('i saw x yesterday', bots), []);
});

test('wakeNamesFor: deduped lowercase, guild-scoped nickname', () => {
  const bot = {
    label: 'Bot1', displayName: 'Big One', aliases: ['old'],
    discordUsername: 'XO', globalName: 'Big One',
    nicknamesByGuild: { g1: 'Nick' }, wakeNames: ['extra', 'xo']
  };
  assert.deepEqual(wakeNamesFor(bot),
    ['bot1', 'big one', 'old', 'xo', 'extra']);
  assert.deepEqual(wakeNamesFor(bot, { guildId: 'g1' }),
    ['bot1', 'big one', 'old', 'xo', 'nick', 'extra']);
  assert.deepEqual(wakeNamesFor('friday'), ['friday']);
});

test('wakeNameWarnings: collisions, common words, short names', () => {
  const warnings = wakeNameWarnings([
    { label: 'bot1', discordUsername: 'xo' },
    { label: 'bot2', globalDisplayName: 'xo' },
    { label: 'bot3', discordUsername: 'chat' },
    { label: 'edith' }
  ]);
  assert.ok(warnings.some((w) => /"xo" is claimed by bot1, bot2/.test(w)),
    warnings.join('\n'));
  assert.ok(warnings.some((w) => /"xo" \(bot1\) is only 2 characters/.test(w)));
  assert.ok(warnings.some((w) => /"chat" \(bot3\) is a common word/.test(w)));
  assert.ok(!warnings.some((w) => w.includes('edith')));
  assert.deepEqual(wakeNameWarnings([{ label: 'edith' }]), []);
});
