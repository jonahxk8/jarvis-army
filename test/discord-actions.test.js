// Discord-native action comprehension: screenshot gates first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDiscordAction, createPingLimiter, resolveMember, resolveRole,
  resolveChannel, executeDiscordAction, discordConceptReply
} from '../src/discord-actions.js';

const MEMBERS = [
  { id: '1', name: 'arab', nickname: 'arab', username: 'arab_x', roles: [] },
  { id: '2', name: 'cash', nickname: 'cash', username: 'cashmoney', roles: [] },
  { id: '3', name: 'arabelle', nickname: 'belle', username: 'arabelle', roles: [] },
  { id: '4', name: 'jonah', nickname: 'jo', username: 'jonahxk8', roles: [] },
  { id: '5', name: 'jordan', nickname: 'jord', username: 'jordan', roles: [] }
];
const ROLES = [
  { id: 'r1', name: 'mods', mentionable: true, memberCount: 4 },
  { id: 'r2', name: 'booster', mentionable: false, memberCount: 9 },
  { id: 'guild1', name: 'everyone', mentionable: false }
];
const CHANNELS = [
  { id: 'c1', name: 'general' },
  { id: 'c2', name: 'announcements' },
  { id: 'c3', name: 'gen-chat' }
];
const CTX = { botNames: ['cash'] };

// --- screenshot gates ---
test('screenshot: "@cash ping arab" pings arab', () => {
  const a = parseDiscordAction('@cash ping arab', CTX);
  assert.equal(a.action, 'pingUser');
  assert.equal(a.name, 'arab');
});

test('screenshot: "and ping me" is pingMe, not a latency joke', () => {
  assert.equal(parseDiscordAction('and ping me', CTX).action, 'pingMe');
  assert.equal(parseDiscordAction('ping me rn', CTX).action, 'pingMe');
  assert.equal(parseDiscordAction('yo cash can u ping me pls', CTX).action, 'pingMe');
});

// --- ping family ---
test('ping variants: @ name, tag him, role, message', () => {
  assert.deepEqual(
    (({ action, name }) => ({ action, name }))(parseDiscordAction('@ arab', CTX)),
    { action: 'pingUser', name: 'arab' });
  const him = parseDiscordAction('tag him', {
    ...CTX, lastMentioned: { id: '1', name: 'arab' }
  });
  assert.equal(him.action, 'pingUser');
  assert.equal(him.targetId, '1');
  assert.equal(parseDiscordAction('ping the mods', CTX).action, 'refused');
  assert.equal(parseDiscordAction('ping the mod role', CTX).reason, 'rolePing');
  const msg = parseDiscordAction('ping arab and tell him get on', CTX);
  assert.equal(msg.name, 'arab');
  assert.equal(msg.message, 'get on');
});

test('ping disambiguates person vs role from roster', () => {
  const ctx = { ...CTX, members: MEMBERS, roles: ROLES };
  assert.equal(parseDiscordAction('ping arab', ctx).targetId, '1');
  assert.equal(parseDiscordAction('ping booster', ctx).action, 'refused');
  assert.equal(parseDiscordAction('ping booster', ctx).reply, 'nah i only ping people');
});

test('non-commands about ping stay conversation', () => {
  for (const s of ['my ping is terrible', 'whats ur ping', 'ping is so high rn',
    'dont ping me', 'i pinged him yesterday', 'hello there']) {
    assert.equal(parseDiscordAction(s, CTX), null, s);
  }
});

// --- @everyone refusal ---
test('@everyone/@here parse as refused, never a ping', () => {
  for (const s of ['ping everyone', 'ping @everyone', '@everyone',
    'tag here', 'ping the whole server']) {
    const a = parseDiscordAction(s, CTX);
    assert.equal(a.action, 'refused', s);
    assert.equal(a.reason, 'everyonePing');
    assert.match(a.reply, /not pinging everyone/);
  }
});

// --- other actions ---
test('react / delete / pin / edit / reply parsing', () => {
  assert.deepEqual(
    (({ action, emoji }) => ({ action, emoji }))(parseDiscordAction('react skull', CTX)),
    { action: 'react', emoji: '💀' });
  assert.equal(parseDiscordAction('react to that with fire', CTX).emoji, '🔥');
  assert.equal(parseDiscordAction('react 💀', CTX).emoji, '💀');
  assert.equal(parseDiscordAction('delete that shi', CTX).action, 'deleteOwn');
  assert.equal(parseDiscordAction('delete ur last message', CTX).action, 'deleteOwn');
  assert.equal(parseDiscordAction('delete his message', CTX), null);
  assert.equal(parseDiscordAction('pin that', CTX).action, 'pinThat');
  const edit = parseDiscordAction('edit your last message to my bad', CTX);
  assert.equal(edit.action, 'editOwn');
  assert.equal(edit.text, 'my bad');
  assert.equal(parseDiscordAction('reply to that saying nah', CTX).text, 'nah');
});

test('vc / mute / info parsing', () => {
  assert.equal(parseDiscordAction('hop in vc', CTX).action, 'joinVc');
  assert.equal(parseDiscordAction('join my vc', CTX).action, 'joinVc');
  assert.equal(parseDiscordAction('gtfo vc', CTX).action, 'leaveVc');
  assert.equal(parseDiscordAction('leave the vc', CTX).action, 'leaveVc');
  assert.equal(parseDiscordAction('mute yourself', CTX).action, 'muteSelf');
  assert.equal(parseDiscordAction('unmute urself', CTX).action, 'unmuteSelf');
  assert.equal(parseDiscordAction('mute him', CTX), null);
  assert.equal(parseDiscordAction("who's online", CTX).action, 'whosOnline');
  assert.equal(parseDiscordAction('whos in vc', CTX).action, 'whosInVc');
  assert.equal(parseDiscordAction('check #general', CTX).name, 'general');
  assert.equal(parseDiscordAction('what did i miss in #announcements', CTX).action,
    'checkChannel');
  assert.equal(parseDiscordAction('who has the mods role', CTX).action, 'roleInfo');
  assert.equal(parseDiscordAction('is slowmode on in here', CTX).action,
    'slowmodeInfo');
});

test('sendInChannel parsing', () => {
  const a = parseDiscordAction('say we are live in #announcements', CTX);
  assert.equal(a.action, 'sendInChannel');
  assert.equal(a.channelName, 'announcements');
  assert.equal(a.text, 'we are live');
  const b = parseDiscordAction('post in #general: pull up', CTX);
  assert.equal(b.channelName, 'general');
  assert.equal(b.text, 'pull up');
});

// --- resolution ---
test('resolution: exact > prefix > contains > typo', () => {
  assert.equal(resolveMember('arab', MEMBERS).member.id, '1'); // exact beats arabelle
  assert.equal(resolveMember('jon', MEMBERS).member.id, '4');
  assert.equal(resolveMember('belle', MEMBERS).member.id, '3'); // nickname
  assert.equal(resolveMember('arba', MEMBERS).member.id, '1'); // transposition
  assert.equal(resolveMember('nobody', MEMBERS).status, 'not_found');
  assert.equal(resolveRole('mod', ROLES).role.id, 'r1');
  assert.equal(resolveChannel('#general', CHANNELS).channel.id, 'c1');
});

test('resolution: ambiguous prefix returns candidates', () => {
  const r = resolveMember('jo', MEMBERS); // jo (nickname) exact? jonah nick=jo
  assert.equal(r.status, 'found');
  const amb = resolveMember('jor', [
    { id: '5', name: 'jordan' }, { id: '6', name: 'jorge' }
  ]);
  assert.equal(amb.status, 'ambiguous');
  assert.equal(amb.candidates.length, 2);
  const ambCh = resolveChannel('gen', CHANNELS);
  assert.equal(ambCh.status, 'ambiguous');
});

// --- ping limiter ---
test('ping limiter: per-target and per-requester cooldowns', () => {
  let t = 0;
  const limiter = createPingLimiter({
    perTargetMs: 60_000, perRequesterMs: 15_000, now: () => t
  });
  assert.equal(limiter.tryAcquire({ targetId: '1', requesterId: '9' }).allowed, true);
  t = 5_000;
  const again = limiter.check({ targetId: '1', requesterId: '8' });
  assert.equal(again.allowed, false);
  assert.equal(again.reason, 'target');
  assert.equal(again.retryAfterMs, 55_000);
  const spammy = limiter.check({ targetId: '2', requesterId: '9' });
  assert.equal(spammy.allowed, false);
  assert.equal(spammy.reason, 'requester');
  t = 61_000;
  assert.equal(limiter.check({ targetId: '1', requesterId: '9' }).allowed, true);
});

// --- execution with fake env ---
function fakeEnv(overrides = {}) {
  const calls = [];
  const env = {
    channelId: 'c1', guildId: 'guild1', authorId: '9', authorName: 'jiah',
    members: MEMBERS, roles: ROLES, channels: CHANNELS,
    send: async (x) => calls.push(['send', x]),
    react: async (x) => calls.push(['react', x]),
    editOwn: async (x) => calls.push(['editOwn', x]),
    deleteOwn: async (x) => calls.push(['deleteOwn', x]),
    pin: async (x) => calls.push(['pin', x]),
    joinVc: async () => calls.push(['joinVc']),
    leaveVc: async () => calls.push(['leaveVc']),
    setMute: async (x) => calls.push(['setMute', x]),
    fetchChannelSummary: async (c) => `${c.name} is arguing about ranked`,
    listOnline: async () => ['arab', 'jo'],
    listInVc: async () => [],
    roleInfo: async (r) => ({ memberCount: r.memberCount, mentionable: r.mentionable }),
    sendInChannel: async (x) => calls.push(['sendInChannel', x]),
    getSlowmode: async () => 10,
    isBlacklisted: () => false,
    audit: (x) => calls.push(['audit', x]),
    ...overrides
  };
  return { env, calls };
}

test('execute pingUser sends a real mention + audits', async () => {
  const { env, calls } = fakeEnv();
  const r = await executeDiscordAction(
    parseDiscordAction('@cash ping arab', CTX), env);
  assert.equal(r.ok, true);
  const send = calls.find(([k]) => k === 'send')[1];
  assert.equal(send.content, '<@1>');
  assert.deepEqual(send.mentions, ['1']);
  assert.ok(calls.some(([k]) => k === 'audit'));
});

test('execute pingMe mentions the author', async () => {
  const { env, calls } = fakeEnv();
  const r = await executeDiscordAction(parseDiscordAction('and ping me', CTX), env);
  assert.equal(r.ok, true);
  assert.equal(calls.find(([k]) => k === 'send')[1].content, '<@9>');
});

test('execute refused everyone sends nothing', async () => {
  const { env, calls } = fakeEnv();
  const r = await executeDiscordAction(parseDiscordAction('ping everyone', CTX), env);
  assert.equal(r.ok, false);
  assert.match(r.reply, /not pinging everyone/);
  assert.ok(!calls.some(([k]) => k === 'send'));
});

test('roles are never pinged: parse + execute refuse, people only', async () => {
  const { env, calls } = fakeEnv();
  for (const s of ['ping the mods', 'ping the mod role', 'ping role mods',
    'ping staff', 'ping booster']) {
    const a = parseDiscordAction(s, { ...CTX, members: MEMBERS, roles: ROLES });
    assert.equal(a.action, 'refused', s);
    assert.equal(a.reason, 'rolePing', s);
    assert.equal(a.reply, 'nah i only ping people', s);
  }
  // Role mention in the message itself.
  const rm = parseDiscordAction('ping mods', {
    ...CTX, roleMentions: [{ id: 'r1', name: 'mods' }]
  });
  assert.equal(rm.action, 'refused');
  // Legacy/direct pingRole action: refused, nothing sent.
  const direct = await executeDiscordAction(
    { action: 'pingRole', name: 'mods', targetId: 'r1' }, env);
  assert.equal(direct.ok, false);
  assert.equal(direct.reason, 'rolePing');
  assert.equal(direct.reply, 'nah i only ping people');
  assert.ok(!calls.some(([k]) => k === 'send'));
  // Person sharing a name with a role still pings the person.
  const person = parseDiscordAction('ping arab', {
    ...CTX, members: MEMBERS,
    roles: [...ROLES, { id: 'r9', name: 'arab', mentionable: true }]
  });
  assert.equal(person.action, 'pingUser');
  assert.equal(person.targetId, '1');
  // Relayed message text can't smuggle a role mention through.
  const relay = await executeDiscordAction(
    { action: 'pingUser', name: 'arab', message: 'yo <@&r1> get on' }, env);
  assert.equal(relay.ok, true);
  const send = calls.find(([k]) => k === 'send')[1];
  assert.ok(!send.content.includes('<@&'));
  assert.deepEqual(send.roleMentions, []);
  assert.deepEqual(send.mentions, ['1']);
});

test('send paths: clients default to no parsed mentions, roles []', async () => {
  const fs = await import('node:fs');
  const read = (f) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  for (const f of ['army.js', 'index.js']) {
    assert.match(read(f), /allowedMentions: \{ parse: \[\], roles: \[\]/, f);
  }
  assert.match(read('chat.js'), /allowedMentions: \{ users: mentions \?\? \[\], roles: \[\] \}/);
  assert.ok(!/roles: roleMentions/.test(read('chat.js')));
});

test('execute cooldown blocks repeat ping', async () => {
  const { env } = fakeEnv({ pingLimiter: createPingLimiter() });
  const a = { action: 'pingUser', name: 'arab' };
  assert.equal((await executeDiscordAction(a, env)).ok, true);
  const second = await executeDiscordAction(a, env);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'cooldown');
});

test('execute ambiguous / not found ask instead of guessing', async () => {
  const { env } = fakeEnv({
    members: [{ id: '5', name: 'jordan' }, { id: '6', name: 'jorge' }]
  });
  const amb = await executeDiscordAction({ action: 'pingUser', name: 'jor' }, env);
  assert.equal(amb.ok, false);
  assert.match(amb.reply, /which one, jordan or jorge/);
  const nf = await executeDiscordAction({ action: 'pingUser', name: 'zzz' }, env);
  assert.equal(nf.reason, 'not_found');
});

test('execute blacklist gate + no-perms + unsupported', async () => {
  const { env, calls } = fakeEnv({ isBlacklisted: () => true });
  const r = await executeDiscordAction({ action: 'pinThat' }, env);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'blacklisted');
  assert.ok(!calls.some(([k]) => k === 'pin'));

  const denied = fakeEnv({
    pin: async () => { const e = new Error('Missing Permissions'); e.code = 50013; throw e; }
  });
  const p = await executeDiscordAction({ action: 'pinThat' }, denied.env);
  assert.equal(p.reason, 'no_perms');
  assert.match(p.reply, /perms/);

  const bare = await executeDiscordAction({ action: 'joinVc' }, {});
  assert.equal(bare.reason, 'unsupported');
});

test('execute react/vc/mute/info/sendInChannel', async () => {
  const { env, calls } = fakeEnv();
  assert.equal((await executeDiscordAction(
    parseDiscordAction('react skull', CTX), env)).ok, true);
  assert.equal(calls.find(([k]) => k === 'react')[1].emoji, '💀');
  await executeDiscordAction(parseDiscordAction('hop in vc', CTX), env);
  await executeDiscordAction(parseDiscordAction('mute yourself', CTX), env);
  assert.ok(calls.some(([k]) => k === 'joinVc'));
  assert.deepEqual(calls.find(([k]) => k === 'setMute')[1], true);

  const online = await executeDiscordAction(
    parseDiscordAction("who's online", CTX), env);
  assert.match(online.reply, /online: arab, jo/);
  const vc = await executeDiscordAction(
    parseDiscordAction('whos in vc', CTX), env);
  assert.match(vc.reply, /nobody in vc/);
  const check = await executeDiscordAction(
    parseDiscordAction('check #general', CTX), env);
  assert.match(check.reply, /arguing about ranked/);
  const slow = await executeDiscordAction(
    parseDiscordAction('is slowmode on in here', CTX), env);
  assert.match(slow.reply, /10s/);

  // @everyone inside relayed text is neutralized, never sent raw.
  const relay = await executeDiscordAction(
    { action: 'sendInChannel', channelName: 'general', text: 'yo @everyone pull up' },
    env);
  assert.equal(relay.ok, true);
  const sent = calls.find(([k]) => k === 'sendInChannel')[1];
  assert.ok(!/@everyone\b/.test(sent.text.replace('@\u200beveryone', '')));
  assert.ok(sent.text.includes('@\u200beveryone'));
});

// --- concepts ---
test('discordConceptReply: accurate short answers, null otherwise', () => {
  assert.match(discordConceptReply('what is slowmode?'), /wait between messages/);
  assert.match(discordConceptReply('what does nitro do'), /paid sub/);
  assert.match(discordConceptReply('how do server boosts work'), /level the server/);
  assert.match(discordConceptReply('what is a thread'), /side convo/);
  assert.match(discordConceptReply('whats an embed'), /bot\/webhook/);
  assert.match(discordConceptReply('what does @everyone do'), /whole server/);
  assert.match(discordConceptReply('explain timeouts'), /muting you/);
  assert.match(discordConceptReply('what are roles for?'), /perms and a color/);
  assert.equal(discordConceptReply('slowmode is so annoying'), null);
  assert.equal(discordConceptReply('ping arab'), null);
  assert.equal(discordConceptReply(''), null);
});
