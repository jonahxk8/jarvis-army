// Access flow + invite links + server whitelist.
// Env first: commands/chat pull core.js at load. OWNER_ID is
// deliberately unset here to prove the Jiah default fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MOTHER_TOKEN ??= 'test-mother-token';
delete process.env.OWNER_ID;
process.env.AI_MODE = 'off';
process.env.DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), 'jarvis-access-'));

const { config, DEFAULT_OWNER_ID } = await import('../src/core.js');
const { isAccessAsk, detectIntent } = await import('../src/intent.js');
const {
  accessButtons, accessEmbedData, accessPayload, accessText,
  resetAccessRuntime, setAccessRuntime, setupEmbedData, setupPayload
} = await import('../src/access.js');
const {
  ARMY_PERMISSIONS, MOTHER_PERMISSIONS, armyInviteUrl,
  invitePermissions, inviteUrl, motherInviteUrl, userProfileUrl
} = await import('../src/invite.js');
const {
  autoLeaveDue, ensureWhitelistState, formatWhitelistList,
  guildApproved, instantLeaveApplies, leaveDmDue, markAutoLeft,
  markLeaveDm, migrateWhitelist, parseWhitelistCommand,
  registerGuildJoin, removeWhitelist, setWhitelistConfig,
  setWhitelistStatus, whitelistStatus
} = await import('../src/whitelist.js');
const { textGate, voiceGate } = await import('../src/v3.js');
const {
  sanitizeSettings, validateAction, validateSettingsPatch,
  DASHBOARD_CATEGORIES
} = await import('../src/dashboard.js');
const { createDashboardAdapter } =
  await import('../src/dashboard-adapter.js');
const { handleWhitelistCommand } = await import('../src/commands.js');

const OWNER = '763299524789141525';
const MOTHER_ID = '111111111111111111';
const ARMY_ID = '222222222222222222';
const G1 = '333333333333333333';
const G2 = '444444444444444444';
const G3 = '555555555555555555';

test('owner id defaults to Jiah when OWNER_ID is unset', () => {
  assert.equal(DEFAULT_OWNER_ID, OWNER);
  assert.equal(config.ownerId, OWNER);
  assert.equal(userProfileUrl(config.ownerId),
    `https://discord.com/users/${OWNER}`);
});

test('access ask intent: strong forms anywhere', () => {
  const names = ['cash', 'zo'];
  for (const text of [
    'how do i get this bot',
    'how do i add this bot to my server',
    'how to get jarvis',
    'can i add jarvis',
    'can i add jarvis to my server',
    'can i invite you to my server',
    'i want this bot in my server',
    'want to add you to my server',
    'join my server',
    'can u join my server',
    'bot invite?',
    'invite link for the bot',
    'how do i get cash in my server',
    'is this bot public'
  ]) {
    assert.equal(isAccessAsk(text, { names }), true, text);
    assert.equal(detectIntent(text, { names })?.intent, 'accessAsk', text);
  }
});

test('access ask intent: negatives stay conversation', () => {
  const names = ['cash', 'zo'];
  for (const text of [
    'how do i add a bot to my server',
    'how do i get rich',
    'i want you',
    'can i get you',
    'add me',
    'invite him to vc',
    'how do i get a girlfriend',
    'cash is ugly'
  ]) {
    assert.equal(isAccessAsk(text, { names }), false, text);
  }
  // Bare invite link only counts when directed at a bot.
  assert.equal(isAccessAsk('invite link?', { names }), false);
  assert.equal(isAccessAsk('invite link?', { names, directed: true }), true);
  assert.equal(isAccessAsk('jarvis invite link', { names, directed: true }), true);
  assert.equal(isAccessAsk('send the invite', { names, directed: true }), true);
});

test('access embed: vanitys fields, links, button order', () => {
  resetAccessRuntime();
  const data = accessEmbedData({
    ownerId: OWNER, ownerUsername: 'jiah', status: 'pending',
    guildName: 'cool server'
  });
  const account = data.fields.find((f) => f.name === 'Discord Account');
  assert.equal(account.value,
    `@jiah — [Add Friend](https://discord.com/users/${OWNER})`);
  assert.equal(data.title, 'get the army');
  assert.equal(data.description,
    'the army only moves into approved servers.');
  const server = data.fields.find((f) => f.name === 'Discord Server');
  // Plain URL: masked links with URL-looking labels render
  // literally in Discord (the screenshot bug).
  assert.equal(server.value, 'https://discord.gg/uhh');
  const access = data.fields.find((f) => f.name === 'Access');
  assert.equal(access.value,
    'add the owner and ask for access for **cool server**'
    + ' — once approved, add the bot below and the rest of'
    + ' the army follows.');
  assert.deepEqual(data.fields.map((f) => f.name),
    ['Discord Account', 'Discord Server', 'Access']);
  assert.doesNotMatch(JSON.stringify(data), /\[discord\.gg/);
  assert.doesNotMatch(JSON.stringify(data), /dashboard/i);

  const payload = accessPayload({
    owner: { id: OWNER, username: 'jiah', avatarUrl: 'https://cdn.discordapp.com/a.png' },
    ownerId: OWNER, motherClientId: MOTHER_ID, status: 'pending'
  });
  // No builders -> classic bleed embed, no chrome keys.
  const embed = payload.embeds[0];
  for (const banned of ['color', 'author', 'footer', 'timestamp']) {
    assert.equal(banned in embed, false, banned);
  }
  assert.equal(embed.thumbnail.url, 'https://cdn.discordapp.com/a.png');
  const buttons = payload.components[0].components;
  assert.deepEqual(buttons.map((b) => b.label),
    ['Join Discord', 'Discord Acc', 'Add the bot']);
  assert.equal(buttons[0].url, 'https://discord.gg/uhh');
  assert.equal(buttons[1].url, `https://discord.com/users/${OWNER}`);
  const addBot = new URL(buttons[2].url);
  assert.equal(addBot.searchParams.get('client_id'), MOTHER_ID);
  assert.equal(addBot.searchParams.get('scope'),
    'bot applications.commands');
  assert.ok(buttons.every((b) => b.style === 5)); // link buttons
});

test('access embed: big image configurable, bleed container', async () => {
  const discord = await import('discord.js');
  const builders = {
    EmbedBuilder: discord.EmbedBuilder,
    ActionRowBuilder: discord.ActionRowBuilder,
    ButtonBuilder: discord.ButtonBuilder,
    ButtonStyle: discord.ButtonStyle,
    ContainerBuilder: discord.ContainerBuilder,
    TextDisplayBuilder: discord.TextDisplayBuilder,
    MediaGalleryBuilder: discord.MediaGalleryBuilder,
    MediaGalleryItemBuilder: discord.MediaGalleryItemBuilder,
    MessageFlags: discord.MessageFlags
  };
  // Classic: ACCESS_EMBED_IMAGE-style big image + avatar thumbnail.
  const classic = accessPayload({
    ownerId: OWNER, ownerUsername: 'jiah',
    ownerAvatarUrl: 'https://cdn.discordapp.com/a.png',
    motherClientId: MOTHER_ID,
    imageUrl: 'https://example.com/banner.png',
    builders, forceClassic: true
  });
  assert.equal(classic.embeds[0].data.image.url,
    'https://example.com/banner.png');
  assert.equal(classic.embeds[0].data.thumbnail.url,
    'https://cdn.discordapp.com/a.png');
  // V2 container when builders support it, gallery carries image.
  if (builders.ContainerBuilder) {
    const v2 = accessPayload({
      ownerId: OWNER, motherClientId: MOTHER_ID,
      imageUrl: 'https://example.com/banner.png', builders
    });
    assert.ok(v2.flags & (1 << 15), 'components v2 flag');
    const json = JSON.stringify(v2.components[0].toJSON());
    assert.match(json, /Discord Account/);
    assert.match(json, /Add Friend/);
    assert.match(json, /example\.com\/banner\.png/);
    assert.match(json, /Join Discord/);
  }
  // Runtime registry supplies image/invite defaults.
  setAccessRuntime({
    motherClientId: MOTHER_ID, ownerId: OWNER,
    imageUrl: 'https://example.com/rt.png'
  });
  const viaRuntime = accessPayload({ builders, forceClassic: true });
  assert.equal(viaRuntime.embeds[0].data.image.url,
    'https://example.com/rt.png');
  resetAccessRuntime();
  assert.match(accessText({ ownerId: OWNER, motherClientId: MOTHER_ID }),
    /Discord Account: \[Add Friend\]/);
  assert.equal(accessButtons({ ownerId: OWNER }).components.length, 2);
});

test('invite urls: scopes, minimal justified permissions', () => {
  const mother = new URL(motherInviteUrl(MOTHER_ID));
  assert.equal(mother.origin + mother.pathname,
    'https://discord.com/oauth2/authorize');
  assert.equal(mother.searchParams.get('client_id'), MOTHER_ID);
  assert.equal(mother.searchParams.get('scope'),
    'bot applications.commands');
  assert.equal(mother.searchParams.get('permissions'),
    MOTHER_PERMISSIONS.toString());
  const army = new URL(armyInviteUrl(ARMY_ID));
  assert.equal(army.searchParams.get('permissions'),
    ARMY_PERMISSIONS.toString());

  const m = invitePermissions('mother');
  const a = invitePermissions('army');
  // Mother: JTC + key deletion + vcmute; no voice, no roles.
  for (const name of ['ManageChannels', 'MoveMembers',
    'ManageMessages', 'MuteMembers']) {
    assert.ok(m.names.includes(name), `mother ${name}`);
  }
  for (const name of ['Connect', 'Speak', 'ManageRoles']) {
    assert.equal(m.names.includes(name), false, `mother lacks ${name}`);
  }
  // Army: voice + self-rename + safe roles; no channel admin.
  for (const name of ['Connect', 'Speak', 'ChangeNickname',
    'ManageRoles']) {
    assert.ok(a.names.includes(name), `army ${name}`);
  }
  for (const name of ['ManageChannels', 'MoveMembers',
    'ManageMessages']) {
    assert.equal(a.names.includes(name), false, `army lacks ${name}`);
  }
  // Shared chat core + every bit justified, no Administrator (8),
  // no AttachFiles (1<<15) — nothing sends attachments.
  for (const name of ['ViewChannel', 'SendMessages', 'EmbedLinks',
    'ReadMessageHistory', 'AddReactions', 'SendMessagesInThreads']) {
    assert.ok(m.names.includes(name) && a.names.includes(name), name);
  }
  for (const role of [m, a]) {
    assert.equal(role.permissions & 8n, 0n, 'no administrator');
    assert.equal(role.permissions & (1n << 15n), 0n, 'no attach files');
    assert.ok(role.bits.every((b) => b.why && b.bit));
    assert.equal(
      role.bits.reduce((sum, b) => sum | BigInt(b.bit), 0n),
      role.permissions);
  }
  assert.throws(() => inviteUrl('not-a-token'), /client id/);
  assert.throws(() => inviteUrl(MOTHER_ID, ['Nope']), /unknown permission/);
  assert.equal(new URL(inviteUrl(MOTHER_ID, ['ViewChannel']))
    .searchParams.get('permissions'), '1024');
});

test('whitelist gate: pending/denied silent, DM + approved pass', () => {
  const state = {};
  ensureWhitelistState(state);
  // Pre-migration unknown guild: legacy behavior, allowed.
  assert.equal(guildApproved(state, G1), true);
  assert.equal(textGate(state, G1, '123456789012345678'), true);
  // New join -> pending -> silent on text + voice gates.
  const joined = registerGuildJoin(state,
    { id: G1, name: 'new server', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000 });
  assert.equal(joined.status, 'pending');
  assert.equal(joined.prompt, true);
  assert.equal(guildApproved(state, G1), false);
  assert.equal(textGate(state, G1, '123456789012345678'), false);
  assert.equal(voiceGate(state, G1, '123456789012345678'), false);
  assert.equal(guildApproved(state, null), true); // DM always works
  // Approve -> gates open. Deny -> closed again.
  setWhitelistStatus(state, G1, 'approved', { by: OWNER, now: 2000 });
  assert.equal(textGate(state, G1, '123456789012345678'), true);
  setWhitelistStatus(state, G1, 'denied', { by: 'dashboard', now: 3000 });
  assert.equal(guildApproved(state, G1), false);
  // Denied survives rejoin; no second prompt.
  const rejoined = registerGuildJoin(state,
    { id: G1, name: 'new server', ownerId: G2 },
    { botOwnerId: OWNER, now: 4000 });
  assert.equal(rejoined.status, 'denied');
  assert.equal(rejoined.prompt, false);
  // Remove -> unknown; post-migration unknown is silent.
  state.whitelistMigratedAt = 5000;
  assert.equal(removeWhitelist(state, G1, { by: OWNER, now: 6000 }), true);
  assert.equal(whitelistStatus(state, G1), 'unknown');
  assert.equal(guildApproved(state, G1), false);
  // Audit trail recorded every decision.
  assert.deepEqual(state.whitelistAudit.map((e) => e.action),
    ['pending', 'approved', 'denied', 'remove']);
});

test('whitelist: owner guild auto-approves', () => {
  const state = {};
  const result = registerGuildJoin(state,
    { id: G1, name: 'home', ownerId: OWNER },
    { botOwnerId: OWNER, now: 1000 });
  assert.equal(result.status, 'approved');
  assert.equal(result.prompt, false);
  assert.equal(state.serverWhitelist[G1].by, 'auto');
});

test('whitelist migration: existing guilds approved, new pending', () => {
  const state = {};
  // A join registered pending during boot (before migration ran)
  // and a hand-denied guild: migration approves the first,
  // respects the denial.
  registerGuildJoin(state, { id: G1, name: 'existing', ownerId: G2 },
    { botOwnerId: OWNER, now: 100 });
  setWhitelistStatus(state, G3, 'denied', { by: OWNER, now: 100 });
  const first = migrateWhitelist(state, [
    { id: G1, name: 'existing', ownerId: G2 },
    { id: G2, name: 'also existing', ownerId: G3 },
    { id: G3, name: 'denied one', ownerId: G2 }
  ], { botOwnerId: OWNER, now: 1000 });
  assert.equal(first.migrated, true);
  assert.deepEqual(first.approved.sort(), [G1, G2].sort());
  assert.equal(whitelistStatus(state, G1), 'approved');
  assert.equal(whitelistStatus(state, G2), 'approved');
  assert.equal(whitelistStatus(state, G3), 'denied');
  assert.equal(state.serverWhitelist[G1].by, 'migration');
  // Later boot sweep: a guild that appeared since is pending,
  // known guilds keep their status.
  const G4 = '666666666666666666';
  const sweep = migrateWhitelist(state, [
    { id: G1, name: 'existing', ownerId: G2 },
    { id: G4, name: 'brand new', ownerId: G2 }
  ], { botOwnerId: OWNER, now: 2000 });
  assert.equal(sweep.migrated, false);
  assert.deepEqual(sweep.pending, [G4]);
  assert.equal(whitelistStatus(state, G1), 'approved');
  assert.equal(guildApproved(state, G4), false);
});

test('whitelist auto-leave: grace path when instant leave is off', () => {
  const state = {};
  setWhitelistConfig(state, { instantLeave: false });
  registerGuildJoin(state, { id: G1, name: 'pending', ownerId: G2 },
    { botOwnerId: OWNER, now: 0 });
  assert.deepEqual(autoLeaveDue(state, 10 ** 13), []); // grace OFF
  setWhitelistConfig(state, { autoLeave: true, graceHours: 24 });
  assert.deepEqual(autoLeaveDue(state, 23 * 3600_000), []);
  const due = autoLeaveDue(state, 24 * 3600_000);
  assert.equal(due.length, 1);
  assert.equal(due[0].guildId, G1);
  markAutoLeft(state, G1, 25 * 3600_000);
  assert.deepEqual(autoLeaveDue(state, 100 * 3600_000), []);
  // Rejoin restarts the grace clock.
  registerGuildJoin(state, { id: G1, name: 'pending', ownerId: G2 },
    { botOwnerId: OWNER, now: 100 * 3600_000 });
  assert.deepEqual(autoLeaveDue(state, 110 * 3600_000), []);
  assert.equal(autoLeaveDue(state, 124 * 3600_000).length, 1);
  // Approved never leaves.
  setWhitelistStatus(state, G1, 'approved', { by: OWNER, now: 0 });
  assert.deepEqual(autoLeaveDue(state, 10 ** 13), []);
});

test('whitelist command parse + handler approve flow', async () => {
  assert.deepEqual(parseWhitelistCommand([]), { action: 'list' });
  assert.deepEqual(parseWhitelistCommand(['approve', G1]),
    { action: 'approve', guildId: G1 });
  assert.equal(parseWhitelistCommand(['bogus']).action, null);

  const state = {};
  registerGuildJoin(state, { id: G1, name: 'pending', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000 });
  const sent = [];
  const msg = {
    author: { id: OWNER }, guildId: null, guild: null,
    reply: async (t) => sent.push(t)
  };
  await handleWhitelistCommand(msg, ['list'],
    { state, save: () => {}, botOwnerId: OWNER });
  assert.match(sent[0], /1 pending/);
  assert.match(sent[0], /pending — pending/);
  await handleWhitelistCommand(msg, ['approve', G1],
    { state, save: () => {}, botOwnerId: OWNER });
  assert.equal(whitelistStatus(state, G1), 'approved');
  assert.match(sent[1], /approved pending/);
  // Non-owner is refused, nothing changes.
  const stranger = {
    author: { id: G2 }, guildId: null, guild: null,
    reply: async (t) => sent.push(t)
  };
  await handleWhitelistCommand(stranger, ['deny', G1],
    { state, save: () => {}, botOwnerId: OWNER });
  assert.match(sent[2], /owner only/);
  assert.equal(whitelistStatus(state, G1), 'approved');
  assert.match(formatWhitelistList(state)[0], /^approved/);
});

test('dashboard: servers/invite pages, sanitize, actions, patch', async () => {
  const ids = DASHBOARD_CATEGORIES.map(([id]) => id);
  assert.ok(ids.includes('servers') && ids.includes('invite'));

  const state = { channels: {}, guilds: {} };
  registerGuildJoin(state, { id: G1, name: 'pending srv', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000 });
  const store = {
    all: () => [{
      id: 'b1', label: 'zo', displayName: 'ZO',
      discordUsername: 'zo', discordId: ARMY_ID,
      token: 'SECRET-TOKEN', enabled: true
    }],
    byId: (id) => store.all().find((b) => b.id === id) ?? null,
    update: () => {}
  };
  const adapter = createDashboardAdapter({
    state, store,
    liveIds: () => new Set(['b1']),
    directory: () => [{
      id: G1, name: 'pending srv', iconUrl: null, memberCount: 42,
      ownerId: G2, ownerName: 'someone', motherPresent: true,
      botsPresent: ['ZO'], channels: [], users: []
    }],
    motherInfo: () => ({
      clientId: MOTHER_ID, name: 'mother', username: 'mother',
      avatarUrl: null, online: true
    }),
    ownerInfo: () => ({ id: OWNER, username: 'jiah', avatarUrl: null }),
    save: () => {}, refresh: () => {}
  });
  const snap = sanitizeSettings(adapter.getSettings());
  assert.equal(snap.whitelist.servers[0].status, 'pending');
  assert.equal(snap.whitelist.servers[0].memberCount, 42);
  assert.deepEqual(snap.whitelist.servers[0].botsPresent, ['ZO']);
  assert.equal(snap.whitelist.summary.pending, 1);
  assert.equal(new URL(snap.invites.mother.inviteUrl)
    .searchParams.get('client_id'), MOTHER_ID);
  assert.equal(new URL(snap.invites.army[0].inviteUrl)
    .searchParams.get('client_id'), ARMY_ID);
  assert.equal(snap.invites.owner.profileUrl,
    `https://discord.com/users/${OWNER}`);
  assert.ok(snap.invites.mother.permissions.length > 5);
  assert.doesNotMatch(JSON.stringify(snap), /SECRET-TOKEN/);

  // Approve via dashboard action, audit logged in state.
  assert.equal(validateAction({
    action: 'whitelistApprove', params: { guildId: G1 }
  }).ok, true);
  const approved = await adapter.performAction(
    'whitelistApprove', { guildId: G1 });
  assert.equal(approved.ok, true);
  assert.equal(whitelistStatus(state, G1), 'approved');
  assert.equal(state.whitelistAudit.at(-1).by, 'dashboard');
  const denied = await adapter.performAction(
    'whitelistDeny', { guildId: G1 });
  assert.equal(denied.data.status, 'denied');
  const removed = await adapter.performAction(
    'whitelistRemove', { guildId: G1 });
  assert.equal(removed.ok, true);
  assert.equal(whitelistStatus(state, G1), 'unknown');

  // Auto-leave config patch round-trips through validation.
  const patch = validateSettingsPatch({
    whitelistConfig: { autoLeave: true, graceHours: 48 }
  });
  assert.equal(patch.ok, true);
  await adapter.updateSettings(patch.patch);
  assert.deepEqual(state.whitelistConfig,
    { instantLeave: true, autoLeave: true, graceHours: 48 });
  assert.equal(validateSettingsPatch({
    whitelistConfig: { graceHours: 0 }
  }).ok, false);
  assert.equal(validateSettingsPatch({ invites: {} }).ok, false);
});

test('wiring: chat gate, access plan, join registration', () => {
  const read = (f) => fs.readFileSync(
    new URL(`../src/${f}`, import.meta.url), 'utf8');
  const chat = read('chat.js');
  assert.match(chat, /server-not-whitelisted/);
  assert.match(chat, /action: 'access'/);
  assert.match(chat, /guildApproved\(state, msg\.guildId\)/);
  const index = read('index.js');
  assert.match(index, /registerGuildJoin\(state, guild/);
  assert.match(index, /migrateWhitelist\(state, presentGuilds\(\)/);
  assert.match(index, /setAccessRuntime\(/);
  const army = read('army.js');
  assert.match(army, /registerGuildJoin\(state, guild/);
  // Instant leave wiring: mother DM-then-leave, army leaves too.
  assert.match(index, /leaveUnapprovedGuild/);
  assert.match(index, /result\.leave/);
  assert.match(army, /result\.leave && guild\.leave/);
  assert.match(army, /claimJoinDm/);
  assert.match(army, /resolveInviter/);
  assert.match(index, /resolveInviter/);
  const dash = read('dashboard.js');
  assert.match(dash, /Pre-approve by server ID/);
  assert.match(dash, /instantLeave/);
  // Bot-visible access copy never names internal tooling.
  assert.doesNotMatch(read('access.js'), /dashboard/i);
});

test('instant leave: default on, join attempts recorded, DM throttled', () => {
  const state = {};
  // Legacy persisted config without the field still defaults ON.
  state.whitelistConfig = { autoLeave: false, graceHours: 24 };
  ensureWhitelistState(state);
  assert.equal(state.whitelistConfig.instantLeave, true);
  assert.equal(instantLeaveApplies(state, 'pending'), true);
  assert.equal(instantLeaveApplies(state, 'approved'), false);

  const first = registerGuildJoin(state,
    { id: G1, name: 'new srv', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000, source: 'mother-join' });
  assert.equal(first.status, 'pending');
  assert.equal(first.leave, true);
  assert.equal(first.entry.joins, 1);
  // Army seeing the same join a second later: still leave, but
  // not a second attempt.
  const army = registerGuildJoin(state,
    { id: G1, name: 'new srv', ownerId: G2 },
    { botOwnerId: OWNER, now: 2000, source: 'army-join' });
  assert.equal(army.leave, true);
  assert.equal(army.entry.joins, 1);
  // DM claim + leave marking, audit once.
  assert.equal(leaveDmDue(state, G1, 2000), true);
  markLeaveDm(state, G1, 2000);
  assert.equal(leaveDmDue(state, G1, 3000), false);
  assert.equal(leaveDmDue(state, G1, 2000 + 3600_000), true);
  assert.equal(markAutoLeft(state, G1, 2500, 'instant-leave'), true);
  assert.equal(markAutoLeft(state, G1, 2600, 'instant-leave'), false);
  assert.equal(state.whitelistAudit
    .filter((e) => e.action === 'instant-leave').length, 1);
  assert.deepEqual(autoLeaveDue(state, 3000), []); // already left

  // Rejoin an hour later: another attempt, leave again, pending
  // record intact for approval.
  const again = registerGuildJoin(state,
    { id: G1, name: 'new srv', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000 + 3600_000, source: 'mother-join' });
  assert.equal(again.leave, true);
  assert.equal(again.entry.joins, 2);
  assert.equal(again.entry.leftAt, undefined);
  assert.equal(autoLeaveDue(state, 1000 + 3600_000).length, 1);
  assert.match(formatWhitelistList(state)[0], /2 join attempts/);

  // Toggle off: pending sits silent, no leave.
  setWhitelistConfig(state, { instantLeave: false });
  const off = registerGuildJoin(state,
    { id: G3, name: 'quiet srv', ownerId: G2 },
    { botOwnerId: OWNER, now: 5000, source: 'mother-join' });
  assert.equal(off.leave, false);
  assert.deepEqual(autoLeaveDue(state, 10 ** 13), []);
});

test('pre-approve by guild id: rejoin sticks, owner guild unaffected', async () => {
  const state = { channels: {}, guilds: {} };
  const store = {
    all: () => [], byId: () => null, update: () => {}
  };
  const adapter = createDashboardAdapter({
    state, store, liveIds: () => new Set(),
    directory: () => [],
    motherInfo: () => ({ clientId: MOTHER_ID, online: true }),
    ownerInfo: () => ({ id: OWNER, username: 'jiah' }),
    save: () => {}, refresh: () => {}
  });
  // Guild never seen: approve = pre-approval, audit says so.
  const pre = await adapter.performAction(
    'whitelistApprove', { guildId: G1 });
  assert.equal(pre.ok, true);
  assert.equal(pre.data.status, 'approved');
  assert.equal(state.whitelistAudit.at(-1).action, 'pre-approve');
  // Join after pre-approval: stays, no leave, gate passes.
  const joined = registerGuildJoin(state,
    { id: G1, name: 'pre srv', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000, source: 'mother-join' });
  assert.equal(joined.status, 'approved');
  assert.equal(joined.leave, false);
  assert.equal(guildApproved(state, G1), true);
  // Approving a pending attempt keeps its join history.
  registerGuildJoin(state, { id: G3, name: 'tried', ownerId: G2 },
    { botOwnerId: OWNER, now: 1000, source: 'mother-join' });
  markAutoLeft(state, G3, 1100, 'instant-leave');
  await adapter.performAction('whitelistApprove', { guildId: G3 });
  assert.equal(state.serverWhitelist[G3].joins, 1);
  const rejoin = registerGuildJoin(state,
    { id: G3, name: 'tried', ownerId: G2 },
    { botOwnerId: OWNER, now: 2000, source: 'mother-join' });
  assert.equal(rejoin.leave, false);
  // Owner's own guild auto-approves and never leaves.
  const own = registerGuildJoin(state,
    { id: G2, name: 'mine', ownerId: OWNER },
    { botOwnerId: OWNER, now: 3000, source: 'mother-join' });
  assert.equal(own.status, 'approved');
  assert.equal(own.leave, false);
});

test('setup DM embed is sleek: few lines, setup/help/key/profile', () => {
  const data = setupEmbedData({
    guildName: 'cool server', prefix: '!',
    ownerId: OWNER, ownerUsername: 'jiah'
  });
  const text = [data.title, data.description,
    ...data.fields.flatMap((f) => [f.name, f.value])].join('\n');
  // Setup + Advanced speak + Your own bot + Discord Account.
  assert.ok(data.fields.length <= 4);
  assert.ok(text.split('\n').length <= 12, text);
  assert.ok(text.length < 800, text);
  assert.match(text, /\/mybot add/);
  assert.match(text, /!setup/);
  assert.match(text, /!help/);
  assert.match(text, /console\.groq\.com\/keys/);
  assert.match(text, /\/aikey set/);
  assert.match(text, /Add Friend/);
  const payload = setupPayload({
    ownerId: OWNER, ownerUsername: 'jiah',
    motherClientId: MOTHER_ID, guildName: 'cool server',
    forceClassic: true
  });
  const json = JSON.stringify(payload);
  assert.match(json, /Discord Acc/);
  assert.match(json, /Join Discord/);
  assert.doesNotMatch(json, /dashboard/i);
});
