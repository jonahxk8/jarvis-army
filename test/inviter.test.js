// DM the inviter: audit-log BOT_ADD resolution, inviter+owner
// dedupe, owner fallback, 1h claim per guild + person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '763299524789141525';
process.env.AI_MODE = 'off';
process.env.DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), 'jarvis-inviter-'));

const {
  BOT_ADD_AUDIT_TYPE, joinDmRecipients, pickInviterEntry,
  resolveInviter
} = await import('../src/inviter.js');
const {
  claimJoinDm, ensureWhitelistState, joinDmDue, markLeaveDm,
  registerGuildJoin
} = await import('../src/whitelist.js');
const { promptGuildOwner } = await import('../src/commands.js');
const { invitePermissions } = await import('../src/invite.js');

const BOT = '111111111111111111';
const INVITER = '222222222222222222';
const OWNER = '333333333333333333';
const GUILD = '444444444444444444';
const NOW = 1_700_000_000_000;

const entry = (over = {}) => ({
  targetId: BOT,
  executorId: INVITER,
  executor: { id: INVITER, send: async () => {} },
  createdTimestamp: NOW - 5_000,
  ...over
});

test('pickInviterEntry: target, freshness, bot executor rules', () => {
  assert.equal(pickInviterEntry([entry()], { botId: BOT, now: NOW })
    .executorId, INVITER);
  // Another bot's add never matches.
  assert.equal(pickInviterEntry(
    [entry({ targetId: '999999999999999999' })],
    { botId: BOT, now: NOW }), null);
  // Stale add (someone else added a bot long ago) ignored.
  assert.equal(pickInviterEntry(
    [entry({ createdTimestamp: NOW - 31 * 60_000 })],
    { botId: BOT, now: NOW }), null);
  // Bot executor / self-add ignored.
  assert.equal(pickInviterEntry(
    [entry({ executor: { id: INVITER, bot: true } })],
    { botId: BOT, now: NOW }), null);
  assert.equal(pickInviterEntry(
    [entry({ executorId: BOT, executor: { id: BOT } })],
    { botId: BOT, now: NOW }), null);
  // Newest matching entry wins; Collection-like entries work.
  const older = entry({ executorId: OWNER, createdTimestamp: NOW - 60_000 });
  const logs = { entries: new Map([['a', older], ['b', entry()]]) };
  assert.equal(pickInviterEntry(logs, { botId: BOT, now: NOW })
    .executorId, INVITER);
});

test('resolveInviter: audit fetch, lag retry, permission fallback', async () => {
  const calls = [];
  const guild = {
    client: { user: { id: BOT } },
    fetchAuditLogs: async (opts) => {
      calls.push(opts);
      return { entries: [entry()] };
    }
  };
  const inviter = await resolveInviter(guild, { now: NOW });
  assert.equal(inviter.id, INVITER);
  assert.deepEqual(calls, [{ type: BOT_ADD_AUDIT_TYPE, limit: 10 }]);
  assert.equal(BOT_ADD_AUDIT_TYPE, 28);

  // Audit lag: empty first, entry on retry.
  let n = 0;
  const laggy = {
    client: { user: { id: BOT } },
    fetchAuditLogs: async () => ({ entries: n++ ? [entry()] : [] })
  };
  const retried = await resolveInviter(laggy,
    { now: NOW, delayMs: 0, sleep: async () => {} });
  assert.equal(retried.id, INVITER);

  // No View Audit Log permission: null, never throws.
  const denied = {
    client: { user: { id: BOT } },
    fetchAuditLogs: async () => { throw new Error('Missing Permissions'); }
  };
  assert.equal(await resolveInviter(denied, { now: NOW }), null);
  assert.equal(await resolveInviter({}, { now: NOW }), null);
  assert.equal(await resolveInviter(null, { now: NOW }), null);
});

test('joinDmRecipients dedupes inviter == owner', () => {
  const inviter = { id: INVITER, send: async () => {} };
  const owner = { id: OWNER, send: async () => {} };
  assert.deepEqual(
    joinDmRecipients({ inviter, owner }).map((r) => [r.id, r.role]),
    [[INVITER, 'inviter'], [OWNER, 'owner']]);
  assert.deepEqual(
    joinDmRecipients({ inviter, owner: { user: inviter } })
      .map((r) => r.id),
    [INVITER]);
  // Fallbacks: either side missing still DMs the other.
  assert.equal(joinDmRecipients({ owner }).length, 1);
  assert.equal(joinDmRecipients({ inviter }).length, 1);
  assert.equal(joinDmRecipients({}).length, 0);
});

test('1h claim per guild + person + kind', () => {
  const state = {};
  registerGuildJoin(state, { id: GUILD, name: 'srv', ownerId: OWNER },
    { botOwnerId: '763299524789141525', now: NOW });
  assert.equal(claimJoinDm(state, GUILD, INVITER,
    { now: NOW, kind: 'leave' }), true);
  // Same person again within the hour: blocked (mother/army race).
  assert.equal(claimJoinDm(state, GUILD, INVITER,
    { now: NOW + 60_000, kind: 'leave' }), false);
  // Owner is a different person: still due.
  assert.equal(claimJoinDm(state, GUILD, OWNER,
    { now: NOW + 60_000, kind: 'leave' }), true);
  // Setup kind throttles independently of leave.
  assert.equal(joinDmDue(state, GUILD, INVITER,
    { now: NOW + 60_000, kind: 'setup' }), true);
  // After 1h the inviter is due again.
  assert.equal(claimJoinDm(state, GUILD, INVITER,
    { now: NOW + 3600_000, kind: 'leave' }), true);
  // Claims survive state normalization (persisted shape).
  ensureWhitelistState(state);
  assert.equal(joinDmDue(state, GUILD, INVITER,
    { now: NOW + 3600_000 + 1000, kind: 'leave' }), false);
});

test('legacy guild-level leave DM throttles owner, not inviter', () => {
  const state = {};
  registerGuildJoin(state, { id: GUILD, name: 'srv', ownerId: OWNER },
    { botOwnerId: '763299524789141525', now: NOW });
  markLeaveDm(state, GUILD, NOW); // pre-v3.7.5 shape: no person
  assert.equal(joinDmDue(state, GUILD, OWNER,
    { now: NOW + 1000, kind: 'leave' }), false);
  assert.equal(joinDmDue(state, GUILD, INVITER,
    { now: NOW + 1000, kind: 'leave' }), true);
});

test('promptGuildOwner DMs inviter + owner, deduped, claimed', async () => {
  const cfgs = new Map();
  const state = {};
  registerGuildJoin(state, { id: GUILD, name: 'srv', ownerId: OWNER },
    { botOwnerId: '763299524789141525', now: NOW });
  const sent = [];
  const user = (id) => ({ id, send: async () => sent.push(id) });
  const deps = {
    getGuildCfg: (id) => {
      if (!cfgs.has(id)) cfgs.set(id, {});
      return cfgs.get(id);
    },
    save: () => {}, retry: false, lastPromptAt: 0, state,
    status: 'approved',
    ownerProfile: { id: '763299524789141525', username: 'jiah' }
  };
  let auditAt = NOW - 1000; // fresh BOT_ADD entry per (re-)add
  const guild = {
    id: GUILD, name: 'srv', ownerId: OWNER,
    client: { user: { id: BOT } },
    fetchOwner: async () => ({ user: user(OWNER) }),
    fetchAuditLogs: async () => ({
      entries: [entry({
        createdTimestamp: auditAt,
        executor: user(INVITER)
      })]
    })
  };
  const first = await promptGuildOwner(guild, { ...deps, now: NOW });
  assert.equal(first.via, 'dm');
  assert.deepEqual([...sent].sort(), [INVITER, OWNER].sort());
  assert.deepEqual([...first.dmTo].sort(), [INVITER, OWNER].sort());

  // Re-add within the hour: owner already prompted, inviter
  // claim not due — nobody is DM'd again.
  sent.length = 0;
  const second = await promptGuildOwner(guild,
    { ...deps, now: NOW + 60_000 });
  assert.equal(second.prompted, false);
  assert.equal(sent.length, 0);

  // Re-add after 1h by the same inviter: inviter DM'd again,
  // owner is not (one-time owner prompt).
  auditAt = NOW + 3600_000 - 1000;
  const third = await promptGuildOwner(guild,
    { ...deps, now: NOW + 3600_000 });
  assert.equal(third.via, 'dm');
  assert.deepEqual(sent, [INVITER]);
});

test('promptGuildOwner: inviter == owner gets exactly one DM', async () => {
  const sent = [];
  const ownerUser = { id: OWNER, send: async () => sent.push(OWNER) };
  const guild = {
    id: '555555555555555555', name: 'srv', ownerId: OWNER,
    client: { user: { id: BOT } },
    fetchOwner: async () => ({ user: ownerUser }),
    fetchAuditLogs: async () => ({
      entries: [entry({
        executorId: OWNER, executor: ownerUser,
        createdTimestamp: NOW - 1000
      })]
    })
  };
  const result = await promptGuildOwner(guild, {
    getGuildCfg: () => ({}), save: () => {}, retry: false,
    lastPromptAt: 0, now: NOW, status: 'approved', state: {},
    ownerProfile: { id: '763299524789141525', username: 'jiah' }
  });
  assert.equal(result.via, 'dm');
  assert.deepEqual(sent, [OWNER]);
});

test('promptGuildOwner: no audit permission falls back to owner', async () => {
  const sent = [];
  const guild = {
    id: '666666666666666666', name: 'srv', ownerId: OWNER,
    client: { user: { id: BOT } },
    fetchOwner: async () => ({
      user: { id: OWNER, send: async () => sent.push(OWNER) }
    }),
    fetchAuditLogs: async () => { throw new Error('Missing Permissions'); }
  };
  const result = await promptGuildOwner(guild, {
    getGuildCfg: () => ({}), save: () => {}, retry: false,
    lastPromptAt: 0, now: NOW, status: 'approved', state: {},
    ownerProfile: { id: '763299524789141525', username: 'jiah' }
  });
  assert.equal(result.via, 'dm');
  assert.deepEqual(sent, [OWNER]);
});

test('invite bits include View Audit Log for mother + army', () => {
  for (const role of ['mother', 'army']) {
    const perms = invitePermissions(role);
    assert.ok(perms.names.includes('ViewAuditLog'), role);
    assert.equal(perms.permissions & (1n << 7n), 1n << 7n);
  }
});
