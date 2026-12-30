// Task C: !setup / !aikey (+ slash/modal), guild-owner join
// prompt, dashboard secrecy in bot-visible text.
// Env must be set before commands.js (via core.js) loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= 'bot-owner';
process.env.AI_MODE = 'off';
process.env.DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), 'jarvis-setup-aikey-'));

const {
  adminHelpText, aikeyInstructionsText, aikeyStatusText,
  buildAikeyModal, handleAikeyCommand, handleAikeyInteraction,
  handleAikeyModal, handleSetupCommand, helpText, isGuildAdmin,
  looksLikePastedKey, ownerPromptText, promptGuildOwner, route,
  sanitizeBotText, setupText, shouldPromptGuildOwner
} = await import('../src/commands.js');

const SECRET = 'gsk_TESTSECRETKEYVALUE1234567890';

function fakeKeys() {
  const held = new Map();
  return {
    held,
    set(guildId, provider, key, by) {
      held.set(`${guildId}:${provider}`, { key, by });
      return this.status(guildId);
    },
    remove(guildId, provider) {
      for (const p of provider ? [provider] : ['groq', 'gemini']) {
        held.delete(`${guildId}:${p}`);
      }
      return this.status(guildId);
    },
    status(guildId) {
      return {
        groq: held.has(`${guildId}:groq`),
        gemini: held.has(`${guildId}:gemini`),
        updatedAt: held.size ? 1_700_000_000_000 : null
      };
    },
    allStatus() { return {}; }
  };
}

function fakeMsg({
  userId = 'member1', guildOwnerId = 'guild-owner',
  permissions = null, content = '!setup'
} = {}) {
  const sent = [];
  const msg = {
    content, guildId: 'g1', channelId: 'c1',
    author: { id: userId, bot: false },
    guild: { id: 'g1', ownerId: guildOwnerId },
    member: { permissions },
    deleted: false,
    sent,
    reply: async (payload) => { sent.push(payload); return { id: 'r1' }; },
    delete: async () => { msg.deleted = true; },
    channel: { send: async (payload) => { sent.push(payload); } }
  };
  return msg;
}
const textOf = (payload) => (typeof payload === 'string'
  ? payload : JSON.stringify(payload));
const lastText = (msg) => textOf(msg.sent.at(-1));

test('permission gate: bot owner / guild owner / admin only', () => {
  const base = { guildOwnerId: 'go', botOwnerId: 'bot-owner' };
  assert.equal(isGuildAdmin({ ...base, userId: 'bot-owner' }), true);
  assert.equal(isGuildAdmin({ ...base, userId: 'go' }), true);
  assert.equal(isGuildAdmin({
    ...base, userId: 'a', memberPermissions: new Set(['Administrator'])
  }), true);
  assert.equal(isGuildAdmin({
    ...base, userId: 'a', memberPermissions: 0x8n
  }), true);
  assert.equal(isGuildAdmin({
    ...base, userId: 'a',
    memberPermissions: { has: (f) => f === 'Administrator' }
  }), true);
  assert.equal(isGuildAdmin({ ...base, userId: 'a' }), false);
  assert.equal(isGuildAdmin({
    ...base, userId: 'a', memberPermissions: new Set(['ManageGuild'])
  }), false);
  assert.equal(isGuildAdmin({ ...base, userId: null }), false);
});

test('!setup and !aikey deny plain members, allow admins', async () => {
  const keys = fakeKeys();
  const member = fakeMsg();
  await handleSetupCommand(member, [], { keys });
  assert.match(lastText(member), /server owner\/admin only/);
  await handleAikeyCommand(member, [], { keys });
  assert.match(lastText(member), /server owner\/admin only/);

  const admin = fakeMsg({ permissions: new Set(['Administrator']) });
  await handleSetupCommand(admin, [], { keys });
  assert.match(lastText(admin), /!interact all on/);
  assert.match(lastText(admin), /!channels/);
  assert.match(lastText(admin), /\/aikey set/);
  assert.match(lastText(admin), /!help/);

  const owner = fakeMsg({ userId: 'guild-owner' });
  await handleAikeyCommand(owner, [], { keys });
  assert.match(lastText(owner), /console\.groq\.com\/keys/);
  assert.match(lastText(owner), /aistudio\.google\.com\/apikey/);
  assert.match(lastText(owner), /\/aikey set/);
});

test('plain-chat key is deleted + warned, never stored or echoed', async () => {
  const keys = fakeKeys();
  // Even from a non-admin: deletion happens before the gate.
  const msg = fakeMsg({ content: `!aikey set ${SECRET}` });
  await route(msg);
  assert.equal(msg.deleted, true);
  assert.match(lastText(msg), /never paste an API key in chat/);
  assert.ok(!lastText(msg).includes(SECRET));
  assert.equal(keys.held.size, 0);

  const bare = fakeMsg({ userId: 'guild-owner' });
  const out = await handleAikeyCommand(bare, [SECRET], { keys });
  assert.equal(out.reason, 'key-in-chat');
  assert.equal(bare.deleted, true);
  assert.ok(!lastText(bare).includes(SECRET));
  assert.equal(looksLikePastedKey(['status']), false);
  assert.equal(looksLikePastedKey(['remove', 'groq']), false);
  assert.equal(looksLikePastedKey(['set']), false);
});

test('status/remove/test never leak key material', async () => {
  const keys = fakeKeys();
  keys.set('g1', 'groq', SECRET, 'guild-owner');
  const owner = fakeMsg({ userId: 'guild-owner' });
  await handleAikeyCommand(owner, ['status'], { keys });
  assert.match(lastText(owner), /groq: set/);
  assert.match(lastText(owner), /gemini: not set/);
  assert.ok(!lastText(owner).includes(SECRET));

  await handleAikeyCommand(owner, ['test'], {
    keys, testGuildAi: async () => ({ ok: true })
  });
  assert.match(lastText(owner), /test ok/);
  assert.ok(!lastText(owner).includes(SECRET));

  await handleAikeyCommand(owner, ['remove', 'groq'], { keys });
  assert.match(lastText(owner), /groq key removed/);
  assert.match(lastText(owner), /groq: not set/);

  await handleAikeyCommand(owner, ['test'], { keys });
  assert.match(lastText(owner), /nothing to test yet/);
});

test('/aikey set modal stores via guildKeys, ephemeral, no echo', async () => {
  const keys = fakeKeys();
  const modal = buildAikeyModal('gemini');
  const json = modal.toJSON();
  assert.equal(json.custom_id, 'aikey:set');
  const fields = json.components.flatMap((row) => row.components);
  assert.deepEqual(fields.map((f) => f.custom_id), ['provider', 'key']);

  let shown = null;
  const slash = {
    guildId: 'g1', guild: { ownerId: 'guild-owner' },
    user: { id: 'guild-owner' }, member: { permissions: null },
    options: {
      getString: (name) => (name === 'action' ? 'set' : 'groq')
    },
    showModal: async (m) => { shown = m; },
    reply: async () => { throw new Error('should show modal'); }
  };
  await handleAikeyInteraction(slash, { keys });
  assert.ok(shown);

  let replyPayload = null;
  const submit = {
    guildId: 'g1', guild: { ownerId: 'guild-owner' },
    user: { id: 'guild-owner' }, member: { permissions: null },
    fields: {
      getTextInputValue: (name) => (name === 'provider' ? 'groq' : SECRET)
    },
    reply: async (payload) => { replyPayload = payload; }
  };
  await handleAikeyModal(submit, { keys });
  assert.equal(keys.held.get('g1:groq').key, SECRET);
  assert.equal(keys.held.get('g1:groq').by, 'guild-owner');
  assert.ok(replyPayload.ephemeral || replyPayload.flags);
  assert.ok(!JSON.stringify(replyPayload).includes(SECRET));

  // Non-admin modal submit is refused and stores nothing.
  const denied = {
    ...submit, user: { id: 'member1' },
    reply: async (payload) => { replyPayload = payload; }
  };
  keys.held.clear();
  await handleAikeyModal(denied, { keys });
  assert.equal(keys.held.size, 0);
  assert.match(JSON.stringify(replyPayload), /server owner\/admin only/);
});

test('prompt-once logic: first join only, opt-out, cooldown', () => {
  assert.deepEqual(shouldPromptGuildOwner({}, { now: 1000 }),
    { prompt: true, reason: 'first-join' });
  assert.equal(shouldPromptGuildOwner(
    { ownerPromptedAt: 5 }, { now: 1000 }).reason, 'already-prompted');
  assert.equal(shouldPromptGuildOwner(
    { ownerPromptOptOut: true }, { now: 1000 }).reason, 'opted-out');
  const cooling = shouldPromptGuildOwner({}, {
    now: 1_030_000, lastPromptAt: 1_000_000, cooldownMs: 60_000
  });
  assert.equal(cooling.reason, 'cooldown');
  assert.equal(cooling.retryInMs, 30_000);
});

test('promptGuildOwner DMs owner once, falls back to system channel', async () => {
  const cfgs = new Map();
  const deps = {
    getGuildCfg: (id) => {
      if (!cfgs.has(id)) cfgs.set(id, {});
      return cfgs.get(id);
    },
    save: () => {}, retry: false, lastPromptAt: 0
  };
  const dms = [];
  const guild = {
    id: 'g9', name: 'cool server', ownerId: 'go9',
    fetchOwner: async () => ({ user: { send: async (t) => dms.push(t) } })
  };
  const first = await promptGuildOwner(guild, {
    ...deps, now: 1000, botOwnerId: '763299524789141525',
    ownerProfile: { id: '763299524789141525', username: 'jiah', avatarUrl: null }
  });
  assert.equal(first.prompted, true);
  assert.equal(first.via, 'dm');
  // One DM: sleek setup embed only, no text wall.
  assert.equal(dms[0].content, undefined);
  const promptJson = JSON.stringify(dms[0]);
  assert.match(promptJson, /!setup/);
  assert.match(promptJson, /!help/);
  assert.match(promptJson, /console\.groq\.com\/keys/);
  assert.match(promptJson, /\/aikey set/);
  assert.ok(promptJson.length < 2000, promptJson);
  assert.match(promptJson, /Discord Account/);
  assert.match(promptJson, /Add Friend/);
  assert.match(promptJson, /discord\.gg\/uhh/);
  assert.match(promptJson, /Join Discord/);
  assert.match(promptJson, /Discord Acc/);
  assert.equal(cfgs.get('g9').ownerPromptedAt, 1000);

  const second = await promptGuildOwner(guild, { ...deps, now: 2000 });
  assert.equal(second.prompted, false);
  assert.equal(dms.length, 1);

  const posted = [];
  const closedDms = {
    id: 'g10', name: 'closed', ownerId: 'go10',
    fetchOwner: async () => ({
      user: { send: async () => { throw new Error('DMs closed'); } }
    }),
    systemChannel: { send: async (t) => posted.push(t) }
  };
  const fallback = await promptGuildOwner(closedDms,
    { ...deps, now: 5000, lastPromptAt: 0 });
  assert.equal(fallback.prompted, true);
  assert.equal(fallback.via, 'system-channel');
  assert.equal(posted.length, 1);
});

test('!setup prompt off opts out of the welcome DM', async () => {
  const g = {};
  const owner = fakeMsg({ userId: 'guild-owner' });
  await handleSetupCommand(owner, ['prompt', 'off'], {
    keys: fakeKeys(), getGuildCfg: () => g, save: () => {}
  });
  assert.equal(g.ownerPromptOptOut, true);
  assert.match(lastText(owner), /welcome prompt off/);
  assert.equal(shouldPromptGuildOwner(g, { now: 1 }).prompt, false);
});

test('route keeps other commands bot-owner only for admins', async () => {
  const admin = fakeMsg({
    permissions: new Set(['Administrator']), content: '!doctor'
  });
  await route(admin);
  assert.equal(admin.sent.length, 0);
  const help = fakeMsg({ content: '!help' });
  await route(help);
  assert.match(JSON.stringify(help.sent), /setup/);
  assert.doesNotMatch(JSON.stringify(help.sent), /token/);
});

test('no "dashboard" in help/setup/aikey/prompt text', () => {
  const texts = [
    helpText(), adminHelpText(), setupText('!'),
    aikeyInstructionsText('!', { groq: true, gemini: false }),
    aikeyStatusText({ groq: false, gemini: false }),
    ownerPromptText('some server', '!')
  ];
  for (const text of texts) assert.doesNotMatch(text, /dashboard/i);
  assert.equal(
    sanitizeBotText('toggled OFF in dashboard/config — see dashboard'),
    'toggled OFF in config — see config');
});
