// Live Chat page: bounded buffer, filter/search, activity,
// sanitizer (blacklisted rows dropped, CDN-only avatars), action
// validation. Client parse/render covered in dashboard-client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLiveBuffer, filterLiveMessages, shapeLiveMessage,
  LIVE_PER_CHANNEL
} from '../src/live-chat.js';
import {
  sanitizeLiveFeed, validateAction, DASHBOARD_CATEGORIES
} from '../src/dashboard.js';

const G = '111111111111111111';
const G2 = '222222222222222222';
const C = '333333333333333333';
const C2 = '444444444444444444';
let seq = 0;
const row = (over = {}) => ({
  id: String(100000000000000000n + BigInt(++seq)),
  channelId: C, channelName: 'chat', guildId: G, guildName: 'uhh',
  authorId: '555555555555555555', authorName: 'pretz', bot: false,
  content: 'hello chat', at: new Date(1_700_000_000_000 + seq * 1000)
    .toISOString(),
  attachments: [], reactions: [], ...over
});

test('buffer: per-channel ring cap, dedupe on re-record, order', () => {
  const buf = createLiveBuffer({ perChannel: 5 });
  const rows = Array.from({ length: 8 }, () => row());
  buf.seed(rows);
  const list = buf.list({ channelId: C });
  assert.equal(list.length, 5);
  assert.equal(list[0].id, rows[3].id, 'oldest dropped');
  assert.equal(list.at(-1).id, rows[7].id);
  // Edit re-record replaces, does not duplicate.
  buf.record({ ...rows[7], content: 'edited', edited: true });
  const after = buf.list({ channelId: C });
  assert.equal(after.length, 5);
  assert.equal(after.at(-1).content, 'edited');
  assert.equal(LIVE_PER_CHANNEL, 200);
});

test('buffer: combined view across channels/guilds, filters', () => {
  const buf = createLiveBuffer({});
  buf.record(row({ content: 'in chat' }));
  buf.record(row({
    channelId: C2, channelName: 'media', content: 'in media'
  }));
  buf.record(row({
    guildId: G2, guildName: 'other', channelId: '666666666666666666',
    channelName: 'general', content: 'elsewhere'
  }));
  assert.equal(buf.list({}).length, 3, 'all combined');
  assert.equal(buf.list({ guildId: G }).length, 2);
  assert.equal(buf.list({ channelId: C2 }).length, 1);
  assert.equal(buf.list({ limit: 2 }).length, 2, 'limit keeps newest');
});

test('buffer: activity indicators + recent count', () => {
  const nowMs = 1_700_000_100_000;
  const buf = createLiveBuffer({ now: () => nowMs });
  buf.record(row({ at: new Date(nowMs - 60_000).toISOString() }));
  buf.record(row({ at: new Date(nowMs - 30 * 60_000).toISOString() }));
  buf.record(row({
    channelId: C2, channelName: 'media',
    at: new Date(nowMs - 10 * 60_000).toISOString()
  }));
  const act = buf.activity({ guildId: G });
  assert.equal(act.length, 2);
  const chat = act.find((a) => a.channelId === C);
  assert.equal(chat.buffered, 2);
  assert.equal(chat.recent, 1, 'only last-5m counts as recent');
  assert.equal(chat.lastAuthor, 'pretz');
  assert.equal(act[0].channelId, C, 'most recent channel first');
});

test('buffer: purge channel, remove message/author, channel cap', () => {
  const buf = createLiveBuffer({ maxChannels: 2 });
  buf.record(row());
  buf.record(row({ channelId: C2 }));
  buf.record(row({ channelId: '777777777777777777' }));
  assert.equal(buf.size, 2, 'oldest channel pruned');
  const keep = row({ channelId: C2, authorId: '888888888888888888' });
  buf.record(keep);
  assert.equal(buf.removeMessage(C2, keep.id), true);
  buf.record(row({ channelId: C2, authorId: '888888888888888888' }));
  assert.equal(buf.removeAuthor('888888888888888888'), 1);
  assert.equal(buf.purgeChannel(C2), true);
  assert.equal(buf.list({ channelId: C2 }).length, 0);
});

test('filter: search, guild/channel, blacklisted excluded', () => {
  const msgs = [
    row({ content: 'gone quiet role pls' }),
    row({ channelId: C2, channelName: 'media', content: 'nice clip' }),
    row({ blacklisted: true, content: 'secret stuff' }),
    row({ authorName: 'zo', bot: true, content: 'yo' })
  ];
  assert.equal(filterLiveMessages(msgs, {}).length, 3);
  assert.equal(filterLiveMessages(msgs,
    { includeBlacklisted: true }).length, 4);
  assert.equal(filterLiveMessages(msgs, { search: 'QUIET' }).length, 1);
  assert.equal(filterLiveMessages(msgs, { search: 'media' }).length, 1);
  assert.equal(filterLiveMessages(msgs, { search: 'zo' }).length, 1);
  assert.equal(filterLiveMessages(msgs, { channelId: C2 }).length, 1);
  assert.equal(filterLiveMessages(msgs, { guildId: G2 }).length, 0);
});

test('shapeLiveMessage: channel/guild tags from discord message', () => {
  const shaped = shapeLiveMessage({
    id: '999999999999999999', channelId: C, guildId: G,
    channel: { id: C, name: 'chat' }, guild: { id: G, name: 'uhh' },
    author: { id: '555555555555555555', username: 'pretz', bot: false },
    member: { displayName: 'Pretz' },
    content: 'put me on gone quiet', createdTimestamp: 1_700_000_000_000,
    reference: { messageId: '888888888888888888' },
    attachments: [], reactions: []
  });
  assert.equal(shaped.channelName, 'chat');
  assert.equal(shaped.guildName, 'uhh');
  assert.equal(shaped.authorName, 'Pretz');
  assert.equal(shaped.replyToId, '888888888888888888');
  assert.equal(shaped.blacklisted, false);
});

test('sanitizeLiveFeed: caps, CDN-only, blacklisted dropped, secrets', () => {
  const clean = sanitizeLiveFeed({
    guildId: G, channelId: null, blacklisted: false,
    generatedAt: '2026-12-29T00:00:00.000Z',
    token: 'should-not-survive',
    channels: [{
      channelId: C, channelName: 'chat', guildId: G, guildName: 'uhh',
      buffered: 3, recent: 2, lastAt: '2026-12-29T00:00:00.000Z',
      lastAuthor: 'pretz', secret: 'x'
    }, { channelId: 'not-an-id' }],
    messages: [
      row({
        avatarUrl: 'https://evil.example.com/x.png',
        attachments: [{ name: 'a.png', url: 'javascript:alert(1)' }]
      }),
      row({
        avatarUrl: 'https://cdn.discordapp.com/avatars/1/2.png',
        attachments: [{ name: 'b.png', url: 'https://cdn.discordapp.com/b.png' }],
        reactions: [{ emoji: '🔥', count: 3 }]
      }),
      row({ blacklisted: true, content: 'never shown' }),
      { id: 'bad', content: 'dropped' }
    ]
  });
  assert.equal(clean.messages.length, 2);
  assert.equal(clean.messages[0].avatarUrl, null, 'non-CDN avatar dropped');
  assert.equal(clean.messages[0].attachments[0].url, null);
  assert.match(clean.messages[1].avatarUrl, /cdn\.discordapp\.com/);
  assert.equal(clean.messages[1].reactions[0].count, 3);
  assert.equal(clean.channels.length, 1);
  assert.equal(clean.channels[0].recent, 2);
  assert.ok(!JSON.stringify(clean).includes('should-not-survive'));
  assert.ok(!JSON.stringify(clean).includes('never shown'));
});

test('liveFeed action validation + category registered', () => {
  assert.deepEqual(validateAction({ action: 'liveFeed', params: {} }),
    { ok: true, action: 'liveFeed', params: {} });
  const scoped = validateAction({
    action: 'liveFeed', params: { guildId: G, channelId: C }
  });
  assert.equal(scoped.ok, true);
  assert.equal(validateAction({
    action: 'liveFeed', params: { channelId: 'nope' }
  }).ok, false);
  assert.equal(validateAction({
    action: 'liveFeed', params: { evil: 'x' }
  }).ok, false);
  assert.ok(DASHBOARD_CATEGORIES.some(([id]) => id === 'live'));
});
