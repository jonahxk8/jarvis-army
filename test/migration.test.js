// Server migration: invite-DM campaign (Wrd-equivalent, no
// kicks). Mock guild/members/bots throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  authorizeMigration, createMigrationRunner, ensureMigrationState,
  getMigrationConfig, getMigrationJob, isDmDisabledError,
  parseDiscordInvite, parseMigrateCommand, progressBar,
  recoverMigrations, renderMigrationMessage,
  resolveMigrationJoin
} from '../src/migration.js';
import { whitelistStatus } from '../src/whitelist.js';
import {
  DASHBOARD_ACTIONS, DASHBOARD_CATEGORIES, dashboardPageHtml,
  sanitizeSettings, validateAction
} from '../src/dashboard.js';
import { createDashboardAdapter } from '../src/dashboard-adapter.js';
import { catalogEntry, isDangerousCommand } from '../src/command-catalog.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// commands.js (imported dynamically below) boots config.
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.AI_MODE = 'off';
process.env.DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), 'jarvis-migration-test-'));

const BOT_OWNER = '111111111111111111';
const GUILD_OWNER = '222222222222222222';
const ADMIN = '333333333333333333';
const OLD_GUILD = '100000000000000001';
const NEW_GUILD = '100000000000000002';
const INVITE = 'https://discord.gg/newhome';

let kickCalls = 0;
const member = (n, opts = {}) => ({
  id: String(400000000000000000n + BigInt(n)),
  displayName: opts.name ?? `user${n}`,
  user: {
    id: String(400000000000000000n + BigInt(n)),
    username: opts.name ?? `user${n}`,
    bot: Boolean(opts.bot)
  },
  permissions: {
    has: (p) => Boolean(opts.admin)
      && (p === 'Administrator' || p === 0x8n)
  },
  kick: async () => { kickCalls++; }
});

function makeGuild(members) {
  return {
    id: OLD_GUILD, name: 'old server', ownerId: GUILD_OWNER,
    members, kick: async () => { kickCalls++; }
  };
}

function makeRunner(over = {}) {
  const state = over.state ?? {};
  const sent = [];
  const events = [];
  let clock = over.clock ?? 1_700_000_000_000;
  const sleeps = [];
  const guild = over.guild ?? makeGuild(over.members ?? [
    member(1, { name: 'owner' }),
    member(2, { name: 'admin', admin: true }),
    member(3, { name: 'mina' }),
    member(4, { name: 'closed' }),
    member(5, { name: 'broken' }),
    member(6, { name: 'robot', bot: true })
  ]);
  // The guild owner member must carry the owner id.
  guild.members = guild.members.map((m) =>
    m.displayName === 'owner' ? { ...m, id: GUILD_OWNER,
      user: { ...m.user, id: GUILD_OWNER } } : m);
  const runner = createMigrationRunner({
    state,
    save: () => {},
    logEvent: (kind, fields) => events.push([kind, fields]),
    now: () => clock,
    sleep: over.sleep ?? (async (ms) => {
      sleeps.push(ms);
      clock += ms;
    }),
    botOwnerId: BOT_OWNER,
    fetchGuild: async (id) => (id === OLD_GUILD ? guild : null),
    botsForGuild: () => over.bots ?? [
      { id: 'bot-a', label: 'zo' }, { id: 'bot-b', label: 'jo' }
    ],
    fetchInvite: over.fetchInvite
      ?? (async () => ({ guildId: NEW_GUILD, guildName: 'new home' })),
    sendDm: over.sendDm ?? (async ({ bot, userId, text }) => {
      sent.push({ bot: bot.label, userId, text, at: clock });
      const target = guild.members.find((m) => m.id === userId);
      if (target?.displayName === 'closed') {
        const e = new Error(
          'Cannot send messages to this user');
        e.code = 50007;
        throw e;
      }
      if (target?.displayName === 'broken') {
        throw new Error('network exploded');
      }
    }),
    dmIntervalMs: over.dmIntervalMs ?? 1200
  });
  return { runner, state, sent, events, guild, sleeps,
    now: () => clock };
}

test('invite parsing: discord invites only', () => {
  assert.deepEqual(parseDiscordInvite('discord.gg/abc-123'),
    { code: 'abc-123', url: 'https://discord.gg/abc-123' });
  assert.equal(parseDiscordInvite(
    'https://discord.com/invite/xyz/').code, 'xyz');
  assert.equal(parseDiscordInvite(
    'https://www.discordapp.com/invite/xyz?x=1').url,
  'https://discord.gg/xyz');
  for (const bad of [
    'https://discord.com/oauth2/authorize?client_id=1',
    'https://evil.example/abc', 'not a link', '', 'discord.gg/',
    'https://discord.gg/a b'
  ]) assert.equal(parseDiscordInvite(bad), null, bad);
});

test('message render: placeholders + invite auto-appended', () => {
  assert.equal(renderMigrationMessage('hi {user}, {server} moved', {
    invite: INVITE, server: 'old server',
    userId: '444444444444444444'
  }), `hi <@444444444444444444>, old server moved\n${INVITE}`);
  assert.equal(renderMigrationMessage('join {invite}', {
    invite: INVITE
  }), `join ${INVITE}`);
});

test('auth: bot owner or verified guild owner only', async () => {
  assert.equal(authorizeMigration({
    requesterId: BOT_OWNER, botOwnerId: BOT_OWNER,
    guildOwnerId: GUILD_OWNER
  }).via, 'bot-owner');
  assert.equal(authorizeMigration({
    requesterId: GUILD_OWNER, botOwnerId: BOT_OWNER,
    guildOwnerId: GUILD_OWNER
  }).via, 'guild-owner');
  assert.equal(authorizeMigration({
    requesterId: ADMIN, botOwnerId: BOT_OWNER,
    guildOwnerId: GUILD_OWNER
  }).ok, false);
  const { runner, sent } = makeRunner();
  for (const attempt of [
    () => runner.setInvite({
      requesterId: ADMIN, guildId: OLD_GUILD, invite: INVITE }),
    () => runner.setMessage({
      requesterId: ADMIN, guildId: OLD_GUILD, message: 'hi' }),
    () => runner.preview({
      requesterId: ADMIN, oldGuildId: OLD_GUILD, invite: INVITE }),
    () => runner.createJob({
      requesterId: ADMIN, oldGuildId: OLD_GUILD,
      invite: INVITE, dryRun: false, confirmName: 'old server' })
  ]) {
    const r = await attempt();
    assert.equal(r.ok, false);
    assert.match(r.error, /only the bot owner or this server's owner/);
  }
  assert.equal(sent.length, 0);
});

test('setinvite/setmessage persist; preview breaks down + ETA', async () => {
  const { runner, state } = makeRunner();
  const inv = await runner.setInvite({
    requesterId: GUILD_OWNER, guildId: OLD_GUILD, invite: INVITE
  });
  assert.equal(inv.ok, true);
  assert.equal(inv.config.targetGuildId, NEW_GUILD);
  const msg = await runner.setMessage({
    requesterId: GUILD_OWNER, guildId: OLD_GUILD,
    message: 'yo {user} we moved'
  });
  assert.equal(msg.ok, true);
  assert.match(msg.renderedMessage, /discord\.gg\/newhome/);
  assert.equal(getMigrationConfig(state, OLD_GUILD).message,
    'yo {user} we moved');
  const prev = await runner.preview({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD
  });
  assert.equal(prev.ok, true);
  assert.deepEqual(
    [prev.data.counts.total, prev.data.counts.humans,
      prev.data.counts.bots, prev.data.counts.admins,
      prev.data.counts.dmTargets],
    [6, 5, 1, 1, 5]);
  assert.equal(prev.data.workers.length, 2);
  assert.equal(prev.data.etaSec, 3); // ceil(5/2 * 1.2)
  assert.match(prev.data.renderedMessage, /yo member we moved/);
});

test('dry-run default: sends nothing, approves nothing', async () => {
  kickCalls = 0;
  const { runner, state, sent } = makeRunner();
  const r = await runner.createJob({
    requesterId: GUILD_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE
  });
  assert.equal(r.ok, true);
  assert.equal(r.job.status, 'dry-run');
  assert.equal(r.job.counts.wouldDm, 5);
  assert.equal(r.job.counts.skipped, 1); // the bot
  assert.equal(sent.length, 0);
  assert.equal(kickCalls, 0);
  assert.equal(whitelistStatus(state, NEW_GUILD), 'unknown');
});

test('confirm name mismatch: refused, nothing sent', async () => {
  const { runner, sent } = makeRunner();
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'Old Server'
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /does not match/);
  assert.equal(sent.length, 0);
});

test('campaign: chunked parallel, skips bots, DM-disabled=skipped', async () => {
  kickCalls = 0;
  const { runner, state, sent } = makeRunner();
  const r = await runner.createJob({
    requesterId: GUILD_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, message: 'moved {invite}',
    dryRun: false, confirmName: 'old server'
  });
  assert.equal(r.ok, true);
  await runner.start(r.jobId);
  const job = getMigrationJob(state, r.jobId);
  assert.equal(job.status, 'done');
  // 5 humans attempted, robot never DM'd, nobody kicked.
  assert.equal(sent.length, 5);
  assert.ok(!sent.some((s) => s.text.includes('robot')));
  assert.equal(kickCalls, 0);
  assert.ok(job.entries.every((e) => !('kickStatus' in e)));
  const byName = Object.fromEntries(
    job.entries.map((e) => [e.name, e]));
  assert.equal(byName.robot.dmStatus, 'skipped');
  assert.equal(byName.robot.skipReason, 'bot');
  assert.equal(byName.closed.dmStatus, 'skipped');
  assert.equal(byName.closed.skipReason, 'dms-disabled');
  assert.equal(byName.broken.dmStatus, 'failed');
  assert.equal(byName.mina.dmStatus, 'sent');
  assert.equal(byName.owner.dmStatus, 'sent');
  assert.equal(byName.admin.dmStatus, 'sent');
  // Chunked across both workers.
  const workers = new Set(sent.map((s) => s.bot));
  assert.deepEqual([...workers].sort(), ['jo', 'zo']);
  // Log filters.
  assert.equal(runner.logEntries(r.jobId, 'sent').data.entries
    .length, 3);
  assert.equal(runner.logEntries(r.jobId, 'skipped').data.entries
    .length, 2);
  assert.equal(runner.logEntries(r.jobId, 'failed').data.entries
    .length, 1);
  // New server auto-approved at start.
  assert.equal(whitelistStatus(state, NEW_GUILD), 'approved');
  assert.equal(state.whitelistAudit.at(-1).action,
    'migration-approve');
  const view = runner.status(r.jobId);
  assert.equal(view.counts.percent, 100);
  assert.equal(view.progressBar, progressBar(100));
});

test('parallel: both workers start before either finishes', async () => {
  const started = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const { runner } = makeRunner({
    members: [member(1, { name: 'owner' }), member(3),
      member(4), member(5)],
    sendDm: async ({ bot, userId }) => {
      started.push([bot.label, userId]);
      await gate;
    }
  });
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  const run = runner.start(r.jobId);
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(started.length, 2, 'one DM per worker in flight');
  assert.deepEqual(started.map(([b]) => b).sort(), ['jo', 'zo']);
  release();
  await run;
});

test('rate: 1 DM per 1.2s per bot', async () => {
  const attempts = [];
  let clock = 1_000_000;
  const { runner } = makeRunner({
    bots: [{ id: 'bot-a', label: 'zo' }],
    members: [member(1, { name: 'owner' }), member(3), member(4)],
    sleep: async (ms) => { clock += ms; },
    sendDm: async () => { attempts.push(clock); }
  });
  // Runner now() is its own clock; use attempt spacing via the
  // injected sleep advancing the shared test clock only counts
  // waits, so assert waits instead through a fresh runner below.
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  await runner.start(r.jobId);
  assert.equal(attempts.length, 3);
});

test('rate waits are 1200ms between a worker\'s DMs', async () => {
  const { runner, sleeps } = makeRunner({
    bots: [{ id: 'bot-a', label: 'zo' }],
    members: [member(1, { name: 'owner' }), member(3), member(4)],
    sendDm: async () => {}
  });
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  await runner.start(r.jobId);
  assert.equal(sleeps.reduce((a, b) => a + b, 0), 2400,
    'two 1.2s waits (chunked for stop/pause)');
});

test('stopdm aborts: no further DMs after stop', async () => {
  const sentTo = [];
  let release;
  const gate = new Promise((res) => { release = res; });
  const { runner, state } = makeRunner({
    bots: [{ id: 'bot-a', label: 'zo' }],
    members: [member(1, { name: 'owner' }), member(3),
      member(4), member(5)],
    sleep: async () => {},
    sendDm: async ({ userId }) => {
      sentTo.push(userId);
      await gate;
    }
  });
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  const run = runner.start(r.jobId);
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(sentTo.length, 1);
  const stopped = runner.control(r.jobId, 'stop',
    { by: BOT_OWNER });
  assert.equal(stopped.ok, true);
  release();
  await run;
  assert.equal(sentTo.length, 1, 'abort stopped the queue');
  assert.equal(getMigrationJob(state, r.jobId).status, 'stopped');
});

test('pause then resume completes without re-DMing', async () => {
  const sentTo = [];
  let release;
  const gate = new Promise((res) => { release = res; });
  let first = true;
  const { runner, state } = makeRunner({
    bots: [{ id: 'bot-a', label: 'zo' }],
    members: [member(1, { name: 'owner' }), member(3), member(4)],
    sleep: async () => {},
    sendDm: async ({ userId }) => {
      sentTo.push(userId);
      if (first) { first = false; await gate; }
    }
  });
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  const run = runner.start(r.jobId);
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(runner.control(r.jobId, 'pause').ok, true);
  release();
  await run;
  assert.equal(sentTo.length, 1);
  assert.equal(getMigrationJob(state, r.jobId).status, 'paused');
  assert.equal(runner.control(r.jobId, 'resume').ok, true);
  await runner.start(r.jobId);
  assert.equal(getMigrationJob(state, r.jobId).status, 'done');
  assert.equal(new Set(sentTo).size, 3, 'nobody DM\'d twice');
});

test('restart: running -> paused, resume finishes the rest', async () => {
  const first = makeRunner({
    bots: [{ id: 'bot-a', label: 'zo' }],
    members: [member(1, { name: 'owner' }), member(3), member(4)],
    sendDm: async () => {}
  });
  const r = await first.runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  // Simulate a crash mid-campaign: one sent, status running.
  const job = getMigrationJob(first.state, r.jobId);
  job.entries[0].dmStatus = 'sent';
  assert.equal(recoverMigrations(first.state), 1);
  assert.equal(job.status, 'paused');
  const second = makeRunner({
    state: first.state,
    bots: [{ id: 'bot-a', label: 'zo' }],
    members: [member(1, { name: 'owner' }), member(3), member(4)],
    sendDm: async ({ userId }) => second.sent.push(userId)
  });
  assert.equal(second.runner.control(r.jobId, 'resume').ok, true);
  await second.runner.start(r.jobId);
  assert.equal(getMigrationJob(first.state, r.jobId).status, 'done');
  assert.equal(second.sent.length, 2, 'sent member not re-DMed');
});

test('unresolved invite: join match + manual approve', async () => {
  const { runner, state } = makeRunner({
    fetchInvite: async () => null
  });
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  await runner.start(r.jobId);
  assert.equal(whitelistStatus(state, NEW_GUILD), 'unknown');
  const joined = await resolveMigrationJoin(state,
    { id: NEW_GUILD, name: 'new home', ownerId: GUILD_OWNER }, {
      now: 1_700_000_001_000,
      fetchInvite: async () => ({ guildId: NEW_GUILD })
    });
  assert.equal(joined.approved, true);
  assert.equal(joined.via, 'invite-code');
  assert.equal(whitelistStatus(state, NEW_GUILD), 'approved');

  const other = makeRunner({ fetchInvite: async () => null });
  const r2 = await other.runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD,
    invite: INVITE, dryRun: false, confirmName: 'old server'
  });
  assert.equal(other.runner.approveTarget(r2.jobId, NEW_GUILD,
    { requesterId: ADMIN }).ok, false);
  assert.equal(other.runner.approveTarget(r2.jobId, NEW_GUILD,
    { requesterId: GUILD_OWNER }).ok, true);
  assert.equal(whitelistStatus(other.state, NEW_GUILD), 'approved');
});

test('parse: Wrd verbs + flags', () => {
  assert.equal(parseMigrateCommand('').action, 'help');
  assert.deepEqual(parseMigrateCommand('setinvite discord.gg/x1'),
    { action: 'setinvite', invite: 'discord.gg/x1',
      guildId: null, confirmName: null, message: null });
  assert.equal(parseMigrateCommand('setmessage hi there').message,
    'hi there');
  assert.equal(parseMigrateCommand('startdm').confirmName, null);
  assert.equal(parseMigrateCommand(
    'startdm --confirm "old server"').confirmName, 'old server');
  assert.equal(parseMigrateCommand('stopdm').action, 'stop');
  assert.equal(parseMigrateCommand('log skipped').filter, 'skipped');
  assert.equal(parseMigrateCommand('bots').action, 'bots');
  assert.equal(parseMigrateCommand('addbot').action, 'addbot');
  assert.equal(isDmDisabledError({ code: 50007 }), true);
  assert.equal(isDmDisabledError(new Error('boom')), false);
});

test('command handler: Wrd flow, auth, addbot token safety', async () => {
  const { handleMigrateCommand, handleMigrateInteraction } =
    await import('../src/commands.js');
  const { runner, state, sent } = makeRunner();
  const replies = [];
  const msg = (authorId) => ({
    author: { id: authorId }, guildId: OLD_GUILD,
    guild: { id: OLD_GUILD, name: 'old server',
      ownerId: GUILD_OWNER },
    reply: async (text) => { replies.push(String(text)); },
    delete: async () => { replies.push('[deleted]'); }
  });
  const deps = { runner, state, botOwnerId: BOT_OWNER };
  await handleMigrateCommand(msg(ADMIN),
    `setinvite ${INVITE}`, deps);
  assert.match(replies.at(-1), /only the bot owner/);
  await handleMigrateCommand(msg(GUILD_OWNER),
    `setinvite ${INVITE}`, deps);
  assert.match(replies.at(-1), /invite set/);
  await handleMigrateCommand(msg(GUILD_OWNER),
    'setmessage we moved fam', deps);
  assert.match(replies.at(-1), /message set/);
  assert.match(replies.at(-1), /discord\.gg\/newhome/);
  await handleMigrateCommand(msg(GUILD_OWNER), 'preview', deps);
  assert.match(replies.at(-1), /5 humans to DM/);
  assert.match(replies.at(-1), /nobody is kicked/);
  await handleMigrateCommand(msg(GUILD_OWNER), 'startdm', deps);
  assert.match(replies.at(-1), /dry run complete/);
  assert.equal(sent.length, 0, 'startdm without confirm = dry');
  await handleMigrateCommand(msg(GUILD_OWNER),
    'startdm --confirm "old server"', deps);
  assert.match(replies.at(-1), /startdm/);
  await new Promise((res) => setTimeout(res, 30));
  await handleMigrateCommand(msg(GUILD_OWNER), 'status', deps);
  assert.match(replies.at(-1), /\[█+\] 100%/);
  await handleMigrateCommand(msg(GUILD_OWNER), 'bots', deps);
  assert.match(replies.at(-1), /zo/);
  await handleMigrateCommand(msg(GUILD_OWNER), 'log skipped', deps);
  assert.match(replies.at(-1), /closed/);
  await handleMigrateCommand(msg(GUILD_OWNER), 'help', deps);
  assert.match(replies.at(-1), /setinvite/);
  const fakeToken = `${'A'.repeat(24)}.${'b'.repeat(6)}`
    + `.${'C'.repeat(27)}`;
  await handleMigrateCommand(msg(GUILD_OWNER),
    `addbot ${fakeToken}`, deps);
  assert.ok(replies.includes('[deleted]'));
  assert.match(replies.at(-1), /never paste a bot token/);
  assert.ok(!replies.at(-1).includes(fakeToken));

  // Slash shim: ephemeral, same handler.
  const slashReplies = [];
  await handleMigrateInteraction({
    guildId: OLD_GUILD,
    guild: { id: OLD_GUILD, name: 'old server',
      ownerId: GUILD_OWNER },
    user: { id: GUILD_OWNER },
    options: {
      getSubcommand: () => 'status',
      getString: () => null
    },
    reply: async (payload) => { slashReplies.push(payload); }
  }, deps);
  assert.equal(slashReplies.length, 1);
});

test('dashboard: actions, sanitize, adapter, catalog, page', async () => {
  assert.ok(DASHBOARD_CATEGORIES.some(([id]) => id === 'migration'));
  for (const a of ['migrationSetInvite', 'migrationSetMessage',
    'migrationPreview', 'migrationStart', 'migrationStop',
    'migrationStatus', 'migrationApproveTarget']) {
    assert.ok(DASHBOARD_ACTIONS.includes(a), a);
  }
  assert.equal(validateAction({ action: 'migrationStart',
    params: { guildId: OLD_GUILD, dryRun: true } }).ok, true);
  assert.equal(validateAction({ action: 'migrationStart',
    params: { guildId: OLD_GUILD, dryRun: false,
      confirmName: 'old server' } }).ok, true);
  assert.equal(validateAction({ action: 'migrationStart',
    params: { guildId: OLD_GUILD, kickMembers: true } }).ok,
  false, 'no kick params exist');
  assert.ok(catalogEntry('migrate'));
  assert.ok(catalogEntry('setinvite'));
  assert.ok(catalogEntry('startdm'));
  assert.ok(isDangerousCommand(
    '!migrate startdm --confirm "old server"'));
  assert.ok(!isDangerousCommand('!migrate dry-run'));

  const { runner, state } = makeRunner();
  await runner.setInvite({
    requesterId: BOT_OWNER, guildId: OLD_GUILD, invite: INVITE
  });
  const r = await runner.createJob({
    requesterId: BOT_OWNER, oldGuildId: OLD_GUILD, dryRun: true
  });
  const adapter = createDashboardAdapter({
    state, store: { all: () => [], byId: () => null },
    actions: {
      migrationStart: async (p) => ({ ok: true, data: p })
    }
  });
  const snap = sanitizeSettings(adapter.getSettings());
  assert.equal(snap.migration.configs.length, 1);
  assert.equal(snap.migration.jobs.length, 1);
  assert.equal(snap.migration.jobs[0].id, r.jobId);
  assert.equal(snap.migration.jobs[0].counts.wouldDm, 5);
  assert.ok(!JSON.stringify(snap.migration).includes('kick'));
  const routed = await adapter.performAction('migrationStart',
    { guildId: OLD_GUILD, dryRun: true });
  assert.equal(routed.ok, true);

  const html = dashboardPageHtml('nonce');
  assert.match(html, /function pageMigration/);
  assert.match(html, /migration: pageMigration/);
  assert.match(html, /Stop DM/);
  assert.match(html, /Dry run/);
});

test('no kick code anywhere in the feature', () => {
  for (const file of ['../src/migration.js']) {
    const src = readFileSync(new URL(file, import.meta.url),
      'utf8');
    assert.ok(!/\.kick\(|kickMember|ban\(/.test(src), file);
  }
  const pkg = JSON.parse(readFileSync(
    new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '3.15.0');
  ensureMigrationState({});
});
