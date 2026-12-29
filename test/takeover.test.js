// Dashboard bot takeover: pause logic, expiry, send validation,
// people-only mentions, rate limit, feed shaping, action params.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSendRateLimiter, createTakeoverRegistry, findMentionTrigger,
  insertMentionToken, isTakeoverPaused, mentionTokenFor,
  sanitizeTakeoverMentions, searchMentionChannels,
  searchMentionMembers, serializeComposeMentions, shapeFeedMessage,
  TAKEOVER_PING_LIMIT, TAKEOVER_TTL_MS, validateTakeoverText
} from '../src/takeover.js';
import {
  sanitizeSettings, sanitizeTakeoverFeed, validateAction
} from '../src/dashboard.js';

test('takeover pauses only that bot+channel, exempt kinds pass', () => {
  const reg = createTakeoverRegistry({});
  reg.start({ botId: 'zo', channelId: '111', guildId: '999' });
  assert.equal(isTakeoverPaused(reg, 'zo', '111', 'reply'), true);
  assert.equal(isTakeoverPaused(reg, 'zo', '111', 'banter'), true);
  assert.equal(isTakeoverPaused(reg, 'zo', '111', 'convo'), true);
  assert.equal(isTakeoverPaused(reg, 'jo', '111', 'reply'), false,
    'other bots unaffected');
  assert.equal(isTakeoverPaused(reg, 'zo', '222', 'reply'), false,
    'other channels unaffected');
  for (const kind of ['takeover', 'owner', 'command', 'forget', 'group']) {
    assert.equal(isTakeoverPaused(reg, 'zo', '111', kind), false, kind);
  }
  assert.equal(reg.release('zo', '111'), true);
  assert.equal(isTakeoverPaused(reg, 'zo', '111', 'reply'), false);
});

test('takeover expires after 30m idle, activity extends it', () => {
  let clock = 1_000_000;
  const reg = createTakeoverRegistry({ now: () => clock });
  reg.start({ botId: 'zo', channelId: '111' });
  clock += TAKEOVER_TTL_MS - 1000;
  assert.equal(reg.isActive('zo', '111'), true);
  assert.equal(reg.touch('zo', '111'), true, 'feed poll = activity');
  clock += TAKEOVER_TTL_MS - 1000;
  assert.equal(reg.isActive('zo', '111'), true, 'touch pushed expiry');
  clock += 2000;
  assert.equal(reg.isActive('zo', '111'), false, 'idle expiry bites');
  assert.equal(reg.touch('zo', '111'), false, 'no resurrecting');
  assert.deepEqual(reg.list(), []);
  // Restart after expiry is a fresh session.
  const s = reg.start({ botId: 'zo', channelId: '111' });
  assert.equal(s.sends, 0);
  reg.noteSend('zo', '111');
  assert.equal(reg.get('zo', '111').sends, 1);
});

test('send validation: empty/over-limit rejected, never truncated', () => {
  assert.equal(validateTakeoverText('').ok, false);
  assert.equal(validateTakeoverText('   ').ok, false);
  assert.equal(validateTakeoverText(null).ok, false);
  assert.equal(validateTakeoverText('x'.repeat(2001)).ok, false);
  const ok = validateTakeoverText('  yo whats good  ');
  assert.equal(ok.ok, true);
  assert.equal(ok.content, 'yo whats good');
  assert.equal(validateTakeoverText('x'.repeat(2000)).ok, true);
});

test('mentions: people ping, roles/everyone/here neutralized', () => {
  const r = sanitizeTakeoverMentions(
    'hey <@123456789012345678> and <@!222222222222222222> '
    + '<@&333333333333333333> @everyone @here');
  assert.deepEqual(r.userIds,
    ['123456789012345678', '222222222222222222']);
  assert.ok(!r.content.includes('<@&'), 'role mention gone');
  assert.ok(!/@everyone/.test(r.content), 'everyone broken');
  assert.ok(!/@here/.test(r.content), 'here broken');
  assert.equal(r.neutralized, true);
  const clean = sanitizeTakeoverMentions('just talking');
  assert.equal(clean.neutralized, false);
  assert.deepEqual(clean.userIds, []);
});

test('send rate limiter caps bursts per bot+channel', () => {
  let clock = 0;
  const limiter = createSendRateLimiter({
    limit: 3, windowMs: 60_000, now: () => clock
  });
  assert.equal(limiter.allow('zo:111'), true);
  assert.equal(limiter.allow('zo:111'), true);
  assert.equal(limiter.allow('zo:111'), true);
  assert.equal(limiter.allow('zo:111'), false);
  assert.equal(limiter.allow('jo:111'), true, 'separate key');
  assert.ok(limiter.retryAfterMs('zo:111') > 0);
  clock += 60_001;
  assert.equal(limiter.allow('zo:111'), true, 'window slides');
});

test('feed shaping: names, own flag, reply ref, reactions', () => {
  const row = shapeFeedMessage({
    id: '123456789012345678',
    content: 'put me on gone quiet',
    createdTimestamp: Date.UTC(2026, 11, 29, 22, 0),
    author: {
      id: '222222222222222222', username: 'pretz', bot: false,
      displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/x/y.png'
    },
    member: { displayName: 'Pretz' },
    reference: { messageId: '111111111111111111' },
    reactions: { cache: new Map([['🔥', {
      emoji: { name: '🔥' }, count: 3
    }]]) },
    attachments: new Map()
  }, { botDiscordId: '333333333333333333' });
  assert.equal(row.authorName, 'Pretz');
  assert.equal(row.own, false);
  assert.equal(row.replyToId, '111111111111111111');
  assert.deepEqual(row.reactions, [{ emoji: '🔥', count: 3 }]);
  const own = shapeFeedMessage({
    id: '123456789012345679', content: 'on it',
    author: { id: '333333333333333333', username: 'zo', bot: true }
  }, { botDiscordId: '333333333333333333' });
  assert.equal(own.own, true);
  assert.equal(shapeFeedMessage(null), null);
});

test('dashboard action params validate takeover actions', () => {
  const chan = '123456789012345678';
  assert.equal(validateAction({ action: 'takeoverStart',
    params: { botId: 'zo', channelId: chan } }).ok, true);
  assert.equal(validateAction({ action: 'takeoverSend',
    params: { botId: 'zo', channelId: chan, text: 'yo',
      replyToId: chan } }).ok, true);
  assert.equal(validateAction({ action: 'takeoverSend',
    params: { botId: 'zo', channelId: chan,
      text: 'x'.repeat(2001) } }).ok, false, 'over Discord limit');
  assert.equal(validateAction({ action: 'takeoverSend',
    params: { botId: 'zo', channelId: chan, text: 'yo',
      token: 'nope' } }).ok, false, 'unknown param rejected');
  assert.equal(validateAction({ action: 'takeoverReact',
    params: { botId: 'zo', channelId: chan, messageId: chan,
      emoji: '🔥' } }).ok, true);
  assert.equal(validateAction({ action: 'takeoverReact',
    params: { botId: 'zo', channelId: chan, messageId: chan,
      emoji: 'fire' } }).ok, false, 'words are not reactions');
  assert.equal(validateAction({ action: 'takeoverReact',
    params: { botId: 'zo', channelId: chan, messageId: chan,
      emoji: '<:skull:123456789012345678>' } }).ok, true);
});

test('snapshot + feed sanitizers: sessions pass, secrets do not', () => {
  const clean = sanitizeSettings({
    takeover: [
      { botId: 'zo', channelId: '123456789012345678',
        guildId: '987654321098765432', startedAt: 1000,
        expiresAt: 2000, sends: 2, token: 'SECRET' },
      { botId: 'bad id!', channelId: '123456789012345678' }
    ]
  });
  assert.equal(clean.takeover.length, 1);
  assert.equal(clean.takeover[0].sends, 2);
  assert.ok(!JSON.stringify(clean).includes('SECRET'));
  assert.ok(clean.categories.some((c) => c.id === 'takeover'));
  const feed = sanitizeTakeoverFeed({
    botId: 'zo', channelId: '123456789012345678', active: true,
    messages: [{
      id: '123456789012345679', authorName: 'pretz',
      avatarUrl: 'https://evil.example/x.png',
      content: 'x'.repeat(2500), token: 'SECRET'
    }]
  });
  assert.equal(feed.messages[0].avatarUrl, null, 'CDN only');
  assert.equal(feed.messages[0].content.length, 2000);
  assert.ok(!JSON.stringify(feed).includes('SECRET'));
});

test('mention trigger: @/# open picker, emails and mid-word do not', () => {
  assert.deepEqual(findMentionTrigger('yo @ja', 6), {
    kind: 'user', trigger: '@', query: 'ja', start: 3, end: 6
  });
  assert.equal(findMentionTrigger('@', 1).query, '');
  assert.equal(findMentionTrigger('check #cha', 10).kind, 'channel');
  assert.equal(findMentionTrigger('mail me a@b.com', 16), null);
  assert.equal(findMentionTrigger('word#tag', 8), null);
  assert.equal(findMentionTrigger('yo @jan. next', 13), null,
    'sentence punctuation closes the picker');
  assert.equal(findMentionTrigger('#two words', 10), null,
    'channel names have no spaces');
  assert.equal(findMentionTrigger('@two words', 10).query, 'two words',
    'display names may have spaces');
});

test('mention insertion + serialization: picker token becomes real ping', () => {
  const trigger = findMentionTrigger('yo @ja pull up', 6);
  const inserted = insertMentionToken('yo @ja pull up', trigger, '@Jan Dark');
  assert.equal(inserted.text, 'yo @Jan Dark pull up');
  assert.equal(inserted.caret, 12);
  const meta = [{
    kind: 'user', id: '123456789012345678',
    token: '@Jan Dark', guildId: '999'
  }, {
    kind: 'channel', id: '222222222222222222',
    token: '#chat', guildId: '999'
  }];
  const out = serializeComposeMentions(
    'yo @Jan Dark check #chat', meta, { guildId: '999' });
  assert.equal(out.content,
    'yo <@123456789012345678> check <#222222222222222222>');
  assert.deepEqual(out.userIds, ['123456789012345678']);
  assert.deepEqual(out.channelIds, ['222222222222222222']);
  assert.equal(out.pingCount, 1);
  // Edited token no longer pings; hand-typed lookalike never did.
  const edited = serializeComposeMentions('yo @Jan Dar', meta, { guildId: '999' });
  assert.equal(edited.content, 'yo @Jan Dar');
  assert.deepEqual(edited.userIds, []);
  // Cross-guild metadata is ignored.
  assert.deepEqual(
    serializeComposeMentions('yo @Jan Dark', meta, { guildId: '111' }).userIds, []);
  // Duplicate display names disambiguate by username.
  const dupRows = [
    { id: '1', displayName: 'Jan', username: 'jan1' },
    { id: '2', displayName: 'Jan', username: 'jan2' }
  ];
  assert.equal(mentionTokenFor(dupRows[0], { disambiguate: true }), '@Jan (jan1)');
  assert.equal(mentionTokenFor(dupRows[1], { disambiguate: true }), '@Jan (jan2)');
});

test('member search: name/nickname/username, recent first, bots out', () => {
  const members = [
    { id: '111111', displayName: 'Zed', username: 'zed', bot: false },
    { id: '222222', displayName: 'Jan Dark', nickname: 'janny',
      username: 'jandark', bot: false },
    { id: '333333', displayName: 'Jan Bot', username: 'janbot', bot: true },
    { id: '444444', displayName: 'Pretz', username: 'pretz', bot: false }
  ];
  const empty = searchMentionMembers(members, {
    query: '', recentIds: ['444444', '111111']
  });
  assert.deepEqual(empty.map((m) => m.id), ['444444', '111111', '222222'],
    'recent talkers first, then alphabetical, bot excluded');
  assert.equal(empty[0].recent, true);
  assert.equal(searchMentionMembers(members, { query: 'janny' })[0].id,
    '222222', 'nickname search');
  assert.equal(searchMentionMembers(members, { query: 'jandark' })[0].id,
    '222222', 'username search');
  assert.equal(searchMentionMembers(members, { query: 'jan' })
    .some((m) => m.id === '333333'), false, 'bots never pickable');
  const chans = searchMentionChannels([
    { id: '100000000000000001', name: 'chat' },
    { id: '100000000000000002', name: 'cmd' },
    { id: '100000000000000003', name: 'chatter' }
  ], { query: 'chat' });
  assert.deepEqual(chans.map((c) => c.name), ['chat', 'chatter']);
});

test('ping rate limiter: 10/min atomic multi-ping budget', () => {
  let clock = 0;
  const limiter = createSendRateLimiter({
    limit: TAKEOVER_PING_LIMIT, windowMs: 60_000, now: () => clock
  });
  assert.equal(TAKEOVER_PING_LIMIT, 10);
  assert.equal(limiter.allowN('zo:chat', 6), true);
  assert.equal(limiter.allowN('zo:chat', 5), false,
    'over budget denied whole, nothing consumed');
  assert.equal(limiter.allowN('zo:chat', 4), true, 'exactly 10 total');
  assert.equal(limiter.allowN('zo:chat', 1), false);
  assert.equal(limiter.allowN('jo:chat', 10), true,
    'per bot+channel key');
  clock += 60_001;
  assert.equal(limiter.allowN('zo:chat', 10), true, 'window resets');
  // Serialized mentions still pass people-only sanitization, and
  // everyone/role text typed alongside stays neutralized.
  const mixed = validateTakeoverText(
    '<@123456789012345678> @everyone <@&999999999999999999>');
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.userIds, ['123456789012345678']);
  assert.equal(mixed.neutralized, true);
  assert.equal(mixed.content.includes('@everyone'), false);
  assert.equal(mixed.content.includes('<@&'), false);
});
