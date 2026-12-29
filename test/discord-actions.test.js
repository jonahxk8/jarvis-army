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

// --- role requests: self-service, fail closed ---
const { createRoleLimiter } = await import('../src/discord-actions.js');

const GONE_QUIET = {
  id: 'r-gq', name: 'Gone Quiet',
  permissions: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'],
  position: 2, managed: false
};

function roleEnv(overrides = {}) {
  const { env, calls } = fakeEnv({
    roles: [GONE_QUIET],
    botHighestRolePosition: 10,
    memberRoleIds: [],
    roleLimiter: createRoleLimiter(),
    ...overrides
  });
  if (!overrides.assignRole) {
    env.assignRole = async (x) => calls.push(['assignRole', x]);
  }
  return { env, calls };
}
const assigns = (calls) => calls.filter(([k]) => k === 'assignRole');

test('roleRequest parse variants incl multiword Gone Quiet + bot prefix', () => {
  const cases = [
    ['put me on Gone Quiet', 'Gone Quiet'],
    ['cash put me on Gone Quiet', 'Gone Quiet'],
    ['@cash put me on the Gone Quiet role pls', 'Gone Quiet'],
    ['yo cash can u put me on Gone Quiet rn', 'Gone Quiet'],
    ['give me Gone Quiet role', 'Gone Quiet'],
    ['give me the Gone Quiet role', 'Gone Quiet'],
    ['can i get Gone Quiet', 'Gone Quiet'],
    ['can i get the Gone Quiet role?', 'Gone Quiet'],
    ['add me to Gone Quiet', 'Gone Quiet'],
    ['add me to the Gone Quiet role bro', 'Gone Quiet'],
    ['put me on booster', 'booster']
  ];
  for (const [text, roleQuery] of cases) {
    const a = parseDiscordAction(text, CTX);
    assert.equal(a.type, 'roleRequest', text);
    assert.equal(a.action, 'roleRequest', text);
    assert.equal(a.roleQuery, roleQuery, text);
    assert.equal(a.target, 'self', text);
  }
  // Ordinary conversation / negations are not role requests.
  for (const s of ['give me water', 'can i get a break', 'dont put me on Gone Quiet',
    'can i get in vc', 'add me to the vc']) {
    assert.equal(parseDiscordAction(s, CTX), null, s);
  }
});

test('roleRequest safe assign: array perms and bitfield perms', async () => {
  const { env, calls } = roleEnv();
  const r = await executeDiscordAction(
    parseDiscordAction('put me on Gone Quiet', CTX), env);
  assert.equal(r.ok, true);
  assert.match(r.reply, /Gone Quiet/);
  assert.deepEqual(assigns(calls).map(([, x]) => x),
    [{ roleId: 'r-gq', userId: '9' }]);
  const audit = calls.find(([k]) => k === 'audit')[1];
  assert.equal(audit.type, 'roleRequest');
  assert.equal(audit.roleId, 'r-gq');
  assert.equal(audit.ok, true);

  // Bitfield string: ViewChannel (1<<10) | SendMessages (1<<11).
  const bitfield = roleEnv({
    roles: [{ ...GONE_QUIET, permissions: String((1 << 10) | (1 << 11)) }]
  });
  const r2 = await executeDiscordAction(
    { type: 'roleRequest', roleQuery: 'gone quiet', target: 'self' },
    bitfield.env);
  assert.equal(r2.ok, true);
  assert.equal(assigns(bitfield.calls).length, 1);
});

test('roleRequest privileged refuse: Administrator + MentionEveryone', async () => {
  const admin = roleEnv({
    roles: [{
      id: 'r-admin', name: 'Admin', permissions: ['Administrator'],
      position: 3, managed: false
    }]
  });
  const r = await executeDiscordAction(
    parseDiscordAction('give me Admin role', CTX), admin.env);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'privileged_role');
  assert.match(r.reply, /ask staff/);
  assert.equal(assigns(admin.calls).length, 0);

  // MentionEveryone (1<<17) smuggled into an otherwise benign bitfield.
  const mention = roleEnv({
    roles: [{
      ...GONE_QUIET,
      permissions: String((1 << 10) | (1 << 17))
    }]
  });
  const r2 = await executeDiscordAction(
    parseDiscordAction('can i get Gone Quiet', CTX), mention.env);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'privileged_role');
  assert.match(r2.reply, /ask staff/);
  assert.equal(assigns(mention.calls).length, 0);

  // Unknown permission flags fail closed too.
  const weird = roleEnv({
    roles: [{ ...GONE_QUIET, permissions: ['ViewChannel', 'FlyToMoon'] }]
  });
  const r3 = await executeDiscordAction(
    parseDiscordAction('add me to Gone Quiet', CTX), weird.env);
  assert.equal(r3.ok, false);
  assert.equal(assigns(weird.calls).length, 0);
});

test('roleRequest unknown clarifies, ambiguous asks which', async () => {
  const { env, calls } = roleEnv();
  const unknown = await executeDiscordAction(
    parseDiscordAction('put me on Gone Quiet', CTX),
    { ...env, roles: [] });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, 'not_found');
  assert.equal(unknown.reply, 'gone quiet is a role or what? i dont see it');
  assert.equal(assigns(calls).length, 0);

  const amb = roleEnv({
    roles: [GONE_QUIET, { ...GONE_QUIET, id: 'r-gl', name: 'Gone Loud' }]
  });
  const r = await executeDiscordAction(
    parseDiscordAction('put me on gone', CTX), amb.env);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'ambiguous');
  assert.match(r.reply, /which one, Gone Quiet or Gone Loud\?/);
  assert.equal(assigns(amb.calls).length, 0);
});

test('roleRequest hierarchy + managed + unverified refuse', async () => {
  // Equal position is not below the bot: refuse.
  const high = roleEnv({ roles: [{ ...GONE_QUIET, position: 10 }] });
  const r = await executeDiscordAction(
    parseDiscordAction('put me on Gone Quiet', CTX), high.env);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'hierarchy');
  assert.match(r.reply, /ask staff/);
  assert.equal(assigns(high.calls).length, 0);

  const managed = roleEnv({ roles: [{ ...GONE_QUIET, managed: true }] });
  const r2 = await executeDiscordAction(
    parseDiscordAction('put me on Gone Quiet', CTX), managed.env);
  assert.equal(r2.reason, 'managed_role');
  assert.equal(assigns(managed.calls).length, 0);

  // Missing permissions or hierarchy data: cannot verify, refuse.
  for (const overrides of [
    { roles: [{ id: 'r-gq', name: 'Gone Quiet', position: 2 }] },
    { roles: [{ ...GONE_QUIET, position: undefined }] },
    { botHighestRolePosition: undefined }
  ]) {
    const unverified = roleEnv(overrides);
    const r3 = await executeDiscordAction(
      parseDiscordAction('put me on Gone Quiet', CTX), unverified.env);
    assert.equal(r3.ok, false);
    assert.equal(r3.reason, 'unverified_role');
    assert.equal(assigns(unverified.calls).length, 0);
  }
});

test('roleRequest rate limit: 3/hour per user, then blocked', async () => {
  const { env, calls } = roleEnv();
  const a = parseDiscordAction('put me on Gone Quiet', CTX);
  for (let i = 0; i < 3; i++) {
    assert.equal((await executeDiscordAction(a, env)).ok, true, `assign ${i}`);
  }
  const fourth = await executeDiscordAction(a, env);
  assert.equal(fourth.ok, false);
  assert.equal(fourth.reason, 'rate_limited');
  assert.match(fourth.reply, /chill/);
  assert.equal(assigns(calls).length, 3);

  // Refused requests do not burn quota; another user is unaffected.
  const other = roleEnv({
    roles: [{
      id: 'r-admin', name: 'Admin', permissions: ['Administrator'],
      position: 3, managed: false
    }, GONE_QUIET]
  });
  for (let i = 0; i < 4; i++) {
    const refused = await executeDiscordAction(
      parseDiscordAction('give me Admin role', CTX), other.env);
    assert.equal(refused.reason, 'privileged_role');
  }
  assert.equal((await executeDiscordAction(a, other.env)).ok, true);

  // Default in-module limiter applies when none is injected.
  const def = roleEnv({ authorId: 'rate-default-user', roleLimiter: undefined });
  for (let i = 0; i < 3; i++) {
    assert.equal((await executeDiscordAction(a, def.env)).ok, true);
  }
  assert.equal((await executeDiscordAction(a, def.env)).reason, 'rate_limited');
  assert.equal(assigns(def.calls).length, 3);
});

test('roleRequest already-has + assign failure is honest', async () => {
  const has = roleEnv({ memberRoleIds: ['r-gq'] });
  const r = await executeDiscordAction(
    parseDiscordAction('put me on Gone Quiet', CTX), has.env);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'already_has');
  assert.match(r.reply, /already got Gone Quiet/);
  assert.equal(assigns(has.calls).length, 0);

  const failing = roleEnv({
    assignRole: async () => { throw new Error('Missing Permissions'); }
  });
  const r2 = await executeDiscordAction(
    parseDiscordAction('put me on Gone Quiet', CTX), failing.env);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'assign_failed');
  assert.match(r2.reply, /discord said no/);
});
