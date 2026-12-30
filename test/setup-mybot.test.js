// Setup expansion + gating + own bots + dashboard per-server scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '763299524789141525';
process.env.AI_MODE = 'off';
process.env.DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), 'jarvis-setup-mybot-'));

const {
  armyInviteButtonRows, armyInviteField, setupPayload
} = await import('../src/access.js');
const {
  armyBotsForSetup, handleMybotCommand, handleMybotModal,
  promptGuildOwner, setupText, setupWizardPayload
} = await import('../src/commands.js');
const {
  botAllowedInGuild, invitableArmyBots, looksLikeBotToken,
  MAX_OWN_BOTS_PER_GUILD
} = await import('../src/mybot.js');
const { armyJoinSetupDue } = await import('../src/whitelist.js');
const { sanitizeLogs, sanitizeSettings } = await import(
  '../src/dashboard.js');

const GUILD = '444444444444444444';
const OTHER = '555555555555555555';
const OWNER = '333333333333333333';
const INVITER = '222222222222222222';
const bot = (n) => ({
  id: `1000000000000000${String(n).padStart(2, '0')}`, name: `bot${n}`
});
const TOKEN = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA.Gabcde.'
  + 'abcdefghijklmnopqrstuvwxyz0123456789ABC';

test('setup army links: name + id + OAuth, buttons capped 2 rows', () => {
  const bots = Array.from({ length: 12 }, (_, i) => bot(i));
  const field = armyInviteField(bots);
  assert.match(field.value, /bot0 · 100000000000000000 — \[Add\]\(https:\/\/discord\.com\/oauth2\/authorize\?client_id=100000000000000000/);
  const rows = armyInviteButtonRows(bots);
  assert.equal(rows.length, 2);
  assert.equal(rows.flatMap((r) => r.components).length, 10);
  assert.equal(rows[0].components[0].label, 'Add bot0');
  const payload = setupPayload({
    ownerId: OWNER, guildName: 'srv', armyBots: bots,
    forceClassic: true
  });
  const json = JSON.stringify(payload);
  assert.match(json, /Add the rest of the army/);
  assert.match(json, /\/mybot add/);
  assert.doesNotMatch(json, /dashboard/i);
  // Many bots: field stays bounded with a +n more line.
  const many = armyInviteField(
    Array.from({ length: 60 }, (_, i) => bot(i)));
  assert.ok(many.value.length <= 1024);
  assert.match(many.value, /more — run !setup/);
});

test('setup wizard + text carry army links and own-bot option', () => {
  const bots = [bot(1), bot(2)];
  const wizard = JSON.stringify(setupWizardPayload({
    prefix: '!', armyBots: bots, guildName: 'srv', ephemeral: true
  }));
  assert.match(wizard, /Add bot1/);
  assert.match(wizard, /Your own bot/);
  assert.match(wizard, /never paste it in chat/);
  const text = setupText('!', null, { armyBots: bots });
  assert.match(text, /add the rest of the army/);
  assert.match(text, /\/mybot add/);
  assert.match(text, /encrypted/);
});

test('invitable bots: global + own-for-this-guild only', () => {
  const recs = [
    { id: 'a', label: 'zo', discordId: bot(1).id },
    { id: 'b', label: 'mine', discordId: bot(2).id,
      scopeGuildId: GUILD },
    { id: 'c', label: 'theirs', discordId: bot(3).id,
      scopeGuildId: OTHER },
    { id: 'd', label: 'offline-no-id' }
  ];
  assert.deepEqual(
    invitableArmyBots(recs, GUILD).map((b) => b.name),
    ['zo', 'mine']);
  assert.deepEqual(
    armyBotsForSetup(GUILD, recs).map((b) => b.name),
    ['zo', 'mine']);
  assert.equal(botAllowedInGuild(recs[1], GUILD), true);
  assert.equal(botAllowedInGuild(recs[1], OTHER), false);
  assert.equal(botAllowedInGuild(recs[1], null), false);
  assert.equal(botAllowedInGuild(recs[0], OTHER), true);
});

test('army-join setup gate: mother present + approved only', () => {
  assert.equal(armyJoinSetupDue(
    { motherPresent: true, approved: true, scoped: false }), true);
  assert.equal(armyJoinSetupDue(
    { motherPresent: false, approved: true, scoped: false }), false);
  assert.equal(armyJoinSetupDue(
    { motherPresent: true, approved: false, scoped: false }), false);
  assert.equal(armyJoinSetupDue(
    { motherPresent: true, approved: true, scoped: true }), false);
});

function fakeGuild(sent) {
  const user = (id) => ({
    id, send: async (payload) => { sent.push({ id, payload }); }
  });
  return {
    id: GUILD, name: 'srv', ownerId: OWNER,
    client: { user: { id: bot(9).id },
      users: { fetch: async (id) => user(id) } },
    fetchOwner: async () => ({ user: user(OWNER) }),
    systemChannel: null,
    _user: user
  };
}

test('prompt: approved = setup+links to inviter+owner; pending = access, no links', async () => {
  for (const [status, expectSetup] of
    [['approved', true], ['pending', false], ['denied', false]]) {
    const sent = [];
    const guild = fakeGuild(sent);
    const state = {
      serverWhitelist: { [GUILD]: { status, ownerId: OWNER } },
      whitelistMigratedAt: 1
    };
    const result = await promptGuildOwner(guild, {
      status, state, now: Date.now(), cooldownMs: 0,
      lastPromptAt: 0,
      getGuildCfg: () => ({}), save: () => {},
      ownerProfile: { id: OWNER, username: 'jiah' },
      inviter: guild._user(INVITER),
      armyBots: [bot(1)]
    });
    assert.equal(result.prompted, true, status);
    assert.deepEqual(result.dmTo.sort(), [INVITER, OWNER].sort());
    const json = JSON.stringify(sent.map((s) => s.payload));
    if (expectSetup) {
      assert.match(json, /Add the rest of the army/);
      assert.match(json, /oauth2\/authorize\?client_id=100000000000000001/);
      assert.match(json, /\/mybot add/);
    } else {
      assert.doesNotMatch(json, /Add the rest of the army/);
      assert.doesNotMatch(json, /Add bot1/);
      assert.doesNotMatch(json, /Add the bot/);
      assert.doesNotMatch(json, /\/mybot add/);
    }
  }
});

function fakeStore(records = []) {
  return {
    records,
    all() { return this.records; },
    add({ token, label, scopeGuildId, addedBy }) {
      const rec = {
        id: `rec${this.records.length + 1}`,
        label: label ?? 'own', token, scopeGuildId, addedBy
      };
      this.records.push(rec);
      return rec;
    },
    remove(id) {
      this.records = this.records.filter((r) => r.id !== id);
    }
  };
}

function fakeModal({ token = TOKEN, label = 'mine' } = {}) {
  const replies = [];
  return {
    guildId: GUILD,
    user: { id: OWNER },
    member: { permissions: { has: () => true } },
    fields: {
      getTextInputValue: (name) => (name === 'token' ? token : label)
    },
    reply: async (payload) => { replies.push(payload); },
    replies
  };
}

const approvedState = {
  serverWhitelist: { [GUILD]: { status: 'approved', ownerId: OWNER } },
  whitelistMigratedAt: 1
};

test('mybot modal: scoped add, invite link, token never echoed', async () => {
  const store = fakeStore();
  const i = fakeModal();
  await handleMybotModal(i, {
    store, state: approvedState, tokensKey: 'k'.repeat(32),
    live: new Map(),
    spawn: async () => ({
      user: { id: bot(7).id, username: 'minebot' },
      guilds: { cache: new Map() }
    })
  });
  assert.equal(store.records.length, 1);
  assert.equal(store.records[0].scopeGuildId, GUILD);
  assert.equal(store.records[0].addedBy, OWNER);
  const json = JSON.stringify(i.replies);
  assert.match(json, /this server only/);
  assert.match(json, /oauth2\/authorize\?client_id=100000000000000007/);
  assert.doesNotMatch(json, new RegExp(TOKEN.slice(0, 20)));
});

test('mybot modal: no TOKENS_KEY, bad token, cap, spawn failure', async () => {
  // No encryption key: refuse, nothing saved.
  let store = fakeStore();
  let i = fakeModal();
  await handleMybotModal(i, {
    store, state: approvedState, tokensKey: '',
    live: new Map(), spawn: async () => ({})
  });
  assert.equal(store.records.length, 0);
  assert.match(JSON.stringify(i.replies), /encrypted/);

  // Bad token shape.
  store = fakeStore();
  i = fakeModal({ token: 'nope' });
  await handleMybotModal(i, {
    store, state: approvedState, tokensKey: 'k'.repeat(32),
    live: new Map(), spawn: async () => ({})
  });
  assert.equal(store.records.length, 0);
  assert.equal(looksLikeBotToken(TOKEN), true);
  assert.equal(looksLikeBotToken('hello.world'), false);

  // Per-guild cap.
  store = fakeStore(Array.from(
    { length: MAX_OWN_BOTS_PER_GUILD },
    (_, n) => ({ id: `r${n}`, label: `b${n}`, scopeGuildId: GUILD })));
  i = fakeModal();
  await handleMybotModal(i, {
    store, state: approvedState, tokensKey: 'k'.repeat(32),
    live: new Map(), spawn: async () => ({})
  });
  assert.equal(store.records.length, MAX_OWN_BOTS_PER_GUILD);
  assert.match(JSON.stringify(i.replies), /remove one first/);

  // Spawn failure removes the record, error redacted.
  store = fakeStore();
  i = fakeModal();
  await handleMybotModal(i, {
    store, state: approvedState, tokensKey: 'k'.repeat(32),
    live: new Map(), kill: () => {},
    spawn: async () => { throw new Error(`bad token ${TOKEN}`); }
  });
  assert.equal(store.records.length, 0);
  assert.doesNotMatch(
    JSON.stringify(i.replies), new RegExp(TOKEN.slice(0, 20)));
});

test('mybot command: token in chat deleted + warned', async () => {
  let deleted = false;
  const sent = [];
  const msg = {
    guildId: GUILD, author: { id: OWNER },
    delete: async () => { deleted = true; },
    channel: { send: async (t) => { sent.push(t); } },
    reply: async (t) => { sent.push(t); }
  };
  const result = await handleMybotCommand(msg, [TOKEN], {});
  assert.equal(result.reason, 'token-in-chat');
  assert.equal(deleted, true);
  assert.match(JSON.stringify(sent), /never|reset/i);
});

test('dashboard scope data: guildIds survive sanitizers, logs guildId', () => {
  const clean = sanitizeSettings({
    servers: [{
      id: GUILD, name: 'srv', memberCount: 42,
      botsPresent: ['zo'], botIdsPresent: ['rec1', 'bad id!'],
      channels: []
    }],
    bots: [{
      id: 'rec1', label: 'zo', guildIds: [GUILD, 'nope'],
      scopeGuildId: GUILD
    }],
    users: [{
      id: INVITER, name: 'person', guildIds: [GUILD, OTHER],
      stats: {}, controls: {}
    }]
  });
  assert.deepEqual(clean.servers[0].botIdsPresent, ['rec1']);
  assert.deepEqual(clean.bots[0].guildIds, [GUILD]);
  assert.equal(clean.bots[0].scopeGuildId, GUILD);
  assert.deepEqual(clean.users[0].guildIds, [GUILD, OTHER]);
  const logs = sanitizeLogs([
    { at: 1, level: 'info', kind: 'x', guildId: GUILD },
    { at: 2, level: 'info', kind: 'y', guildId: 'junk' }
  ]);
  assert.equal(logs[0].guildId, GUILD);
  assert.equal(logs[1].guildId, null);
});

test('dashboard client: scoped pages, persistence, context bar', () => {
  const src = fs.readFileSync(
    new URL('../src/dashboard.js', import.meta.url), 'utf8');
  assert.match(src, /SCOPED_PAGES = \{ users: 1, chat: 1, takeover: 1, live: 1,/);
  assert.match(src, /localStorage\.setItem\('jarvis-server', SERVER\)/);
  assert.match(src, /restoreUi\(\);\nload\(\);/);
  assert.match(src, /function serverContextBar\(\)/);
  assert.match(src, /whitelistStatusOf\(current\.id\)/);
  assert.match(src, /if \(!pageScoped\(\)\) \{/);
  assert.match(src, /scopedUsers\(\)/);
  // Wiring: army hook + mother gate in index/army.
  const index = fs.readFileSync(
    new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(index, /setGuildJoinPromptHook/);
  assert.match(index, /armyJoinSetupDue/);
  const army = fs.readFileSync(
    new URL('../src/army.js', import.meta.url), 'utf8');
  assert.match(army, /guildJoinPromptHook\(\{/);
});
