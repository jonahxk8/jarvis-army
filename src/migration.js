// Server migration — invite-DM campaign (Wrd-equivalent).
//
// Ported equivalently from the Wrd Discord Invite Bot model:
// set an invite + message for the old server, then startdm DMs
// every human member the new server's invite. There is NO kick
// or ban anywhere in this feature — members are invited, never
// removed. Army bots are the workers: members are chunked
// across the bots present in the old server and DMed in
// parallel, 1 DM per 1.2s per bot. Bots are skipped; members
// with DMs disabled count as skipped, not failed. stopdm aborts
// via AbortController. Invite/message/stats/log persist in
// state.json; a restart can resume or stop (a job running at
// restart comes back PAUSED, never auto-resumed).
//
// Safeguards kept from the original design: only the bot owner
// (Jiah) or the verified owner of the OLD guild
// (guild.ownerId === requester) can run it — admins / Manage
// Server alone do not count. Dry-run preview is the default
// shape and sends nothing; a real startdm needs the old
// server's name typed exactly as confirmation.
//
// New server: when the invite resolves to a guild id (invite
// fetch), that guild is whitelist-approved at real start so the
// bots stick when they join; otherwise the pending target is
// matched on join by re-fetching the invite code, and a manual
// approve covers the rest. Setup prompt on join is the existing
// approved-join flow (index.js / army.js).
//
// Discord.js-free: the runner takes injected deps
// (fetchGuild/sendDm/botsForGuild/fetchInvite);
// createDiscordMigrationRunner() builds them from duck-typed
// mother/army clients, so tests mock guilds/members plainly.

import {
  setWhitelistStatus, whitelistStatus
} from './whitelist.js';

export const MIGRATION_DM_INTERVAL_MS = 1200; // per worker bot
export const MIGRATION_TARGET_TTL_MS = 30 * 24 * 60 * 60_000;
export const MIGRATION_MAX_MESSAGE = 1800;
export const MIGRATION_DEFAULT_MESSAGE =
  'hey {user} — {server} is moving to a new server. join up:';
export const MIGRATION_STATUSES = Object.freeze([
  'running', 'paused', 'stopped', 'done', 'dry-run', 'failed'
]);
const ACTIVE = new Set(['running', 'paused']);
const MAX_JOBS_KEPT = 12;
const MAX_LOG = 800;

const cleanId = (v) => {
  const id = String(v ?? '').trim();
  return /^\d{5,25}$/.test(id) ? id : null;
};
const cleanText = (v, max) => (typeof v === 'string' && v.trim()
  ? v.trim().slice(0, max) : null);

// --- invite + message -------------------------------------------------

// Accepts discord.gg/<code>, discord.com/invite/<code>,
// discordapp.com/invite/<code> (https optional, www optional,
// trailing slash/query ok). Everything else is refused.
export function parseDiscordInvite(raw) {
  let text = String(raw ?? '').trim();
  if (!text || text.length > 300 || /\s/.test(text)) return null;
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let code = null;
  if (host === 'discord.gg') {
    code = url.pathname.replace(/^\//, '').replace(/\/$/, '');
  } else if (host === 'discord.com' || host === 'discordapp.com') {
    code = url.pathname.match(/^\/invite\/([^/]+)\/?$/)?.[1] ?? null;
  } else return null;
  if (!code || !/^[A-Za-z0-9][A-Za-z0-9-]{1,63}$/.test(code)) {
    return null;
  }
  return { code, url: `https://discord.gg/${code}` };
}

// {invite} new-server invite · {server} old server name ·
// {user} member mention · {newServer} resolved target name.
// Wrd behavior: the invite is auto-appended when the message
// does not already carry {invite}.
export function renderMigrationMessage(template, {
  invite = '', server = '', newServer = '', userId = null,
  userName = null
} = {}) {
  const tpl = cleanText(template, MIGRATION_MAX_MESSAGE)
    ?? MIGRATION_DEFAULT_MESSAGE;
  const user = cleanId(userId)
    ? `<@${cleanId(userId)}>`
    : (cleanText(userName, 64) ?? 'there');
  let out = tpl
    .replaceAll('{invite}', invite)
    .replaceAll('{server}', server || 'this server')
    .replaceAll('{newServer}', newServer || 'the new server')
    .replaceAll('{user}', user);
  if (!tpl.includes('{invite}') && invite) out = `${out}\n${invite}`;
  return out.slice(0, 2000);
}

export function validateMigrationMessage(template) {
  if (template == null || template === '') return { ok: true };
  if (String(template).trim().length > MIGRATION_MAX_MESSAGE) {
    return {
      ok: false,
      error: `message is too long (max ${MIGRATION_MAX_MESSAGE} chars)`
    };
  }
  return { ok: true };
}

// --- authorization ----------------------------------------------------

// Bot owner anywhere; guild owner for their own guild only.
export function authorizeMigration({
  requesterId = null, botOwnerId = null, guildOwnerId = null
} = {}) {
  const requester = cleanId(requesterId);
  if (!requester) {
    return { ok: false, error: 'no requester — migration refused' };
  }
  if (botOwnerId && requester === String(botOwnerId)) {
    return { ok: true, via: 'bot-owner' };
  }
  if (guildOwnerId && requester === String(guildOwnerId)) {
    return { ok: true, via: 'guild-owner' };
  }
  return {
    ok: false,
    error: 'only the bot owner or this server\'s owner can '
      + 'run a migration here — refused'
  };
}

// --- member planning --------------------------------------------------

const ADMINISTRATOR_BIT = 0x8n;
function memberIsAdmin(member) {
  if (member?.admin === true || member?.isAdmin === true) return true;
  const perms = member?.permissions;
  if (!perms) return false;
  try {
    if (typeof perms.has === 'function') {
      return Boolean(perms.has('Administrator')
        || perms.has(ADMINISTRATOR_BIT));
    }
    if (Array.isArray(perms)) {
      return perms.some(
        (p) => String(p).toLowerCase() === 'administrator');
    }
    if (typeof perms === 'bigint' || typeof perms === 'number'
      || (typeof perms === 'string' && /^\d+$/.test(perms))) {
      return (BigInt(perms) & ADMINISTRATOR_BIT)
        === ADMINISTRATOR_BIT;
    }
  } catch { /* not provably admin */ }
  return false;
}

export function normalizeMigrationMember(member, {
  guildOwnerId = null
} = {}) {
  const id = cleanId(member?.id ?? member?.user?.id);
  if (!id) return null;
  return {
    id,
    name: cleanText(member?.displayName ?? member?.user?.username
      ?? member?.username ?? member?.name, 80) ?? id,
    bot: Boolean(member?.user?.bot ?? member?.bot),
    admin: memberIsAdmin(member),
    owner: Boolean(guildOwnerId && id === String(guildOwnerId))
  };
}

// Who gets the invite DM. Bots are skipped; every human —
// owner and admins included — is a target. Nobody is removed
// from the old server, ever.
export function planMigrationMembers(members = [], {
  guildOwnerId = null
} = {}) {
  const seen = new Set();
  const entries = [];
  for (const raw of members ?? []) {
    const m = normalizeMigrationMember(raw, { guildOwnerId });
    if (!m || seen.has(m.id)) continue;
    seen.add(m.id);
    entries.push({
      ...m,
      dmStatus: m.bot ? 'skipped' : 'pending',
      skipReason: m.bot ? 'bot' : null,
      workerId: null, workerLabel: null,
      dmError: null, dmAt: null
    });
  }
  return entries;
}

export function summarizeMigrationEntries(entries = []) {
  const counts = {
    total: entries.length, humans: 0, bots: 0, admins: 0,
    owner: 0, dmTargets: 0, sent: 0, failed: 0, skipped: 0,
    pending: 0, wouldDm: 0, processed: 0, percent: 0
  };
  for (const e of entries) {
    if (e.bot) counts.bots++;
    else { counts.humans++; counts.dmTargets++; }
    if (e.admin && !e.bot) counts.admins++;
    if (e.owner) counts.owner++;
    if (e.dmStatus === 'sent') counts.sent++;
    else if (e.dmStatus === 'failed') counts.failed++;
    else if (e.dmStatus === 'skipped') counts.skipped++;
    else if (e.dmStatus === 'would-dm') counts.wouldDm++;
    else counts.pending++;
    if (e.dmStatus !== 'pending') counts.processed++;
  }
  counts.percent = counts.total
    ? Math.round((counts.processed / counts.total) * 100) : 100;
  return counts;
}

export function progressBar(percent, width = 20) {
  const filled = Math.round(
    (Math.min(100, Math.max(0, percent)) / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

// DMs-disabled (50007) is a skip, not a failure (Wrd behavior).
export function isDmDisabledError(error) {
  if (Number(error?.code) === 50007) return true;
  return /cannot send messages to this user|dms? (are )?disabled|blocked/i
    .test(String(error?.message ?? error ?? ''));
}

// --- persisted state --------------------------------------------------
// state.migrations = {
//   configs: { [guildId]: { invite, message, target..., by, at } },
//   jobs: { [jobId]: campaign job with per-member entries + log }
// }

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanId(raw.id);
  if (!id) return null;
  return {
    id,
    name: cleanText(raw.name, 80) ?? id,
    bot: raw.bot === true,
    admin: raw.admin === true,
    owner: raw.owner === true,
    dmStatus: ['pending', 'sent', 'failed', 'skipped', 'would-dm']
      .includes(raw.dmStatus) ? raw.dmStatus : 'pending',
    skipReason: cleanText(raw.skipReason, 40),
    workerId: cleanText(raw.workerId, 64),
    workerLabel: cleanText(raw.workerLabel, 64),
    dmError: cleanText(raw.dmError, 200),
    dmAt: Number.isFinite(raw.dmAt) ? raw.dmAt : null
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const guildId = cleanId(raw.guildId);
  if (!guildId) return null;
  const invite = raw.inviteUrl
    ? parseDiscordInvite(raw.inviteUrl) : null;
  return {
    guildId,
    guildName: cleanText(raw.guildName, 100),
    ownerId: cleanId(raw.ownerId),
    inviteUrl: invite?.url ?? null,
    inviteCode: invite?.code ?? null,
    targetGuildId: cleanId(raw.targetGuildId),
    targetGuildName: cleanText(raw.targetGuildName, 100),
    message: cleanText(raw.message, MIGRATION_MAX_MESSAGE),
    updatedBy: cleanId(raw.updatedBy),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null
  };
}

function normalizeJob(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanText(raw.id, 64);
  const oldGuildId = cleanId(raw.oldGuildId);
  if (!id || !oldGuildId) return null;
  const invite = parseDiscordInvite(raw.inviteUrl ?? raw.invite);
  if (!invite) return null;
  return {
    id,
    status: MIGRATION_STATUSES.includes(raw.status)
      ? raw.status : 'paused',
    dryRun: raw.dryRun === true,
    oldGuildId,
    oldGuildName: cleanText(raw.oldGuildName, 100),
    oldOwnerId: cleanId(raw.oldOwnerId),
    inviteUrl: invite.url,
    inviteCode: invite.code,
    targetGuildId: cleanId(raw.targetGuildId),
    targetGuildName: cleanText(raw.targetGuildName, 100),
    targetApprovedAt: Number.isFinite(raw.targetApprovedAt)
      ? raw.targetApprovedAt : null,
    targetApprovedGuildId: cleanId(raw.targetApprovedGuildId),
    message: cleanText(raw.message, MIGRATION_MAX_MESSAGE)
      ?? MIGRATION_DEFAULT_MESSAGE,
    workerCount: Number.isFinite(raw.workerCount)
      ? Math.max(0, Math.floor(raw.workerCount)) : 0,
    createdBy: cleanId(raw.createdBy),
    createdVia: cleanText(raw.createdVia, 32),
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : null,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : null,
    finishedAt: Number.isFinite(raw.finishedAt)
      ? raw.finishedAt : null,
    entries: (Array.isArray(raw.entries) ? raw.entries : [])
      .map(normalizeEntry).filter(Boolean),
    log: (Array.isArray(raw.log) ? raw.log : []).slice(-MAX_LOG)
      .filter((l) => l && typeof l === 'object')
      .map((l) => ({
        at: Number.isFinite(l.at) ? l.at : null,
        kind: cleanText(l.kind, 40) ?? 'info',
        detail: cleanText(l.detail, 300) ?? ''
      }))
  };
}

// Normalize once per state object: re-normalizing on every read
// would replace job/entry objects while parallel workers hold
// references to them, losing their progress updates.
const ensuredStates = new WeakSet();
export function ensureMigrationState(state) {
  if (!state || typeof state !== 'object') return state;
  if (ensuredStates.has(state) && state.migrations?.jobs
    && state.migrations?.configs) return state;
  const configs = {};
  const rawConfigs = state.migrations?.configs;
  if (rawConfigs && typeof rawConfigs === 'object'
    && !Array.isArray(rawConfigs)) {
    for (const value of Object.values(rawConfigs)) {
      const cfg = normalizeConfig(value);
      if (cfg) configs[cfg.guildId] = cfg;
    }
  }
  const jobs = {};
  const rawJobs = state.migrations?.jobs;
  if (rawJobs && typeof rawJobs === 'object'
    && !Array.isArray(rawJobs)) {
    for (const value of Object.values(rawJobs)) {
      const job = normalizeJob(value);
      if (job) jobs[job.id] = job;
    }
  }
  const sorted = Object.values(jobs)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  let keptTerminal = 0;
  for (const job of sorted) {
    if (ACTIVE.has(job.status)) continue;
    keptTerminal++;
    if (keptTerminal > MAX_JOBS_KEPT) delete jobs[job.id];
  }
  state.migrations = { configs, jobs };
  ensuredStates.add(state);
  return state;
}

export const getMigrationConfig = (state, guildId) => {
  ensureMigrationState(state);
  return state.migrations.configs[String(guildId ?? '')] ?? null;
};

export const getMigrationJob = (state, jobId) => {
  ensureMigrationState(state);
  return state.migrations.jobs[String(jobId ?? '')] ?? null;
};

export const listMigrationJobs = (state) => {
  ensureMigrationState(state);
  // Newest first; insertion order breaks same-ms ties so a real
  // campaign created right after its dry run wins status/log.
  return Object.values(state.migrations.jobs)
    .map((job, i) => [job, i])
    .sort((a, b) => (b[0].createdAt ?? 0) - (a[0].createdAt ?? 0)
      || b[1] - a[1])
    .map(([job]) => job);
};

export const activeMigrationForGuild = (state, guildId) =>
  listMigrationJobs(state).find((j) => !j.dryRun
    && ACTIVE.has(j.status)
    && j.oldGuildId === String(guildId)) ?? null;

export function migrationEtaSec(job, counts) {
  if (!job || job.status !== 'running' || !counts?.pending) return 0;
  const workers = Math.max(1, job.workerCount || 1);
  return Math.ceil(
    (counts.pending / workers) * (MIGRATION_DM_INTERVAL_MS / 1000));
}

export function migrationJobView(job) {
  if (!job) return null;
  const counts = summarizeMigrationEntries(job.entries);
  const dmLog = job.entries
    .filter((e) => e.dmStatus !== 'pending')
    .slice()
    .sort((a, b) => (b.dmAt ?? 0) - (a.dmAt ?? 0))
    .slice(0, 200)
    .map((e) => ({
      id: e.id, name: e.name, bot: e.bot, admin: e.admin,
      owner: e.owner, dmStatus: e.dmStatus,
      skipReason: e.skipReason, workerLabel: e.workerLabel,
      dmError: e.dmError, dmAt: e.dmAt
    }));
  return {
    id: job.id, status: job.status, dryRun: job.dryRun,
    oldGuildId: job.oldGuildId, oldGuildName: job.oldGuildName,
    oldOwnerId: job.oldOwnerId,
    inviteUrl: job.inviteUrl, inviteCode: job.inviteCode,
    targetGuildId: job.targetGuildId,
    targetGuildName: job.targetGuildName,
    targetApprovedAt: job.targetApprovedAt,
    targetApprovedGuildId: job.targetApprovedGuildId,
    targetPending: !job.dryRun && !job.targetApprovedAt
      && job.status !== 'stopped',
    message: job.message, workerCount: job.workerCount,
    createdBy: job.createdBy, createdVia: job.createdVia,
    createdAt: job.createdAt, updatedAt: job.updatedAt,
    startedAt: job.startedAt, finishedAt: job.finishedAt,
    counts, etaSec: migrationEtaSec(job, counts),
    progressBar: progressBar(counts.percent),
    log: job.log.slice(-60),
    dmLog
  };
}

export function migrationSnapshot(state) {
  ensureMigrationState(state);
  return {
    configs: Object.values(state.migrations.configs),
    jobs: listMigrationJobs(state).map(migrationJobView),
    defaultMessage: MIGRATION_DEFAULT_MESSAGE,
    dmIntervalMs: MIGRATION_DM_INTERVAL_MS
  };
}

function jobLog(job, kind, detail, now) {
  job.log.push({
    at: now, kind: String(kind).slice(0, 40),
    detail: String(detail ?? '').slice(0, 300)
  });
  if (job.log.length > MAX_LOG) job.log = job.log.slice(-MAX_LOG);
  job.updatedAt = now;
}

// Restart recovery: running at death -> paused, progress intact.
export function recoverMigrations(state, { now = Date.now() } = {}) {
  ensureMigrationState(state);
  let recovered = 0;
  for (const job of Object.values(state.migrations.jobs)) {
    if (job.status !== 'running') continue;
    job.status = 'paused';
    jobLog(job, 'recovered',
      'interrupted by restart — resume or stop', now);
    recovered++;
  }
  return recovered;
}

// --- new-server whitelist target --------------------------------------

export function approveMigrationTarget(state, guild, {
  job = null, by = 'migration', now = Date.now()
} = {}) {
  const guildId = cleanId(guild?.id ?? guild?.guildId ?? guild);
  if (!guildId) return false;
  if (whitelistStatus(state, guildId) !== 'approved') {
    setWhitelistStatus(state, guildId, 'approved', {
      by, name: cleanText(guild?.name, 100),
      ownerId: cleanId(guild?.ownerId), now,
      auditAction: 'migration-approve'
    });
  }
  if (job) {
    job.targetGuildId = guildId;
    job.targetGuildName = cleanText(guild?.name, 100)
      ?? job.targetGuildName;
    job.targetApprovedAt = now;
    job.targetApprovedGuildId = guildId;
    jobLog(job, 'target-approved',
      `new server ${job.targetGuildName ?? guildId} `
      + `(${guildId}) whitelist-approved`, now);
  }
  return true;
}

const targetLive = (job, now) => job && !job.dryRun
  && job.status !== 'stopped' && !job.targetApprovedAt
  && Number.isFinite(job.createdAt)
  && now - job.createdAt <= MIGRATION_TARGET_TTL_MS;

// A bot joined a guild: pending migration target? Match by
// recorded guild id, else re-fetch pending invite codes.
export async function resolveMigrationJoin(state, guild, {
  fetchInvite = null, now = Date.now()
} = {}) {
  ensureMigrationState(state);
  const guildId = cleanId(guild?.id ?? guild?.guildId);
  if (!guildId) return { approved: false, via: null };
  const jobs = listMigrationJobs(state)
    .filter((j) => targetLive(j, now));
  for (const job of jobs) {
    if (job.targetGuildId === guildId) {
      approveMigrationTarget(state, guild, { job, now });
      return { approved: true, via: 'recorded-id', jobId: job.id };
    }
  }
  if (typeof fetchInvite === 'function') {
    for (const job of jobs) {
      if (!job.inviteCode) continue;
      const resolved = await fetchInvite(job.inviteCode)
        .catch(() => null);
      const resolvedId = cleanId(resolved?.guildId
        ?? resolved?.guild?.id);
      if (resolvedId === guildId) {
        approveMigrationTarget(state, {
          id: guildId,
          name: guild?.name ?? resolved?.guildName
            ?? resolved?.guild?.name,
          ownerId: guild?.ownerId
        }, { job, now });
        return { approved: true, via: 'invite-code', jobId: job.id };
      }
    }
  }
  return { approved: false, via: null };
}

// --- runner -----------------------------------------------------------
// Loop/abort state is module-level so a campaign started from
// the dashboard can be stopped from Discord (and vice versa)
// through any runner instance; persisted state is the truth.
const runningLoops = new Map(); // jobId -> Promise
const abortControllers = new Map(); // jobId -> AbortController

export const migrationLoopRunning = (jobId) =>
  runningLoops.has(String(jobId));

const errText = (e) => String(e?.message ?? e ?? 'failed')
  .slice(0, 200);

export function createMigrationRunner({
  state,
  save = () => {},
  logEvent = () => {},
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  botOwnerId = null,
  fetchGuild = null, // (guildId) -> {id,name,ownerId,members}
  sendDm = null, // ({bot,userId,text,job,entry,signal})
  botsForGuild = null, // (guildId) -> [{id,label}] workers present
  fetchInvite = null, // (code) -> {guildId,guildName} | null
  dmIntervalMs = MIGRATION_DM_INTERVAL_MS
} = {}) {
  if (!state) throw new Error('migration runner needs state');
  ensureMigrationState(state);

  const persist = () => { try { save(); } catch { /* next save */ } };
  const event = (kind, detail) => {
    try { logEvent(kind, { detail }); } catch { /* logging only */ }
  };

  async function authorizedGuild(requesterId, guildId) {
    const id = cleanId(guildId);
    if (!id) return { ok: false, error: 'pick the old server' };
    if (typeof fetchGuild !== 'function') {
      return { ok: false, error: 'migration is not wired up' };
    }
    const guild = await fetchGuild(id).catch(() => null);
    if (!guild) {
      return {
        ok: false,
        error: 'the bots are not in that server (or it is gone)'
      };
    }
    const auth = authorizeMigration({
      requesterId, botOwnerId, guildOwnerId: guild.ownerId
    });
    if (!auth.ok) return auth;
    return { ok: true, auth, guild };
  }

  function saveConfig(guild, patch, requesterId) {
    ensureMigrationState(state);
    const prev = state.migrations.configs[guild.id] ?? {};
    const cfg = normalizeConfig({
      ...prev, ...patch,
      guildId: guild.id, guildName: guild.name,
      ownerId: guild.ownerId, updatedBy: requesterId,
      updatedAt: now()
    });
    state.migrations.configs[guild.id] = cfg;
    persist();
    return cfg;
  }

  // Wrd setinvite: persist the new server's invite for this
  // old guild (target resolved now, approved at real start).
  async function setInvite({ requesterId, guildId, invite } = {}) {
    const parsed = parseDiscordInvite(invite);
    if (!parsed) {
      return {
        ok: false,
        error: 'that is not a Discord invite link '
          + '(discord.gg/<code> or discord.com/invite/<code>)'
      };
    }
    const found = await authorizedGuild(requesterId, guildId);
    if (!found.ok) return found;
    let target = null;
    if (typeof fetchInvite === 'function') {
      target = await fetchInvite(parsed.code).catch(() => null);
    }
    const targetGuildId = cleanId(target?.guildId
      ?? target?.guild?.id);
    if (targetGuildId && targetGuildId === found.guild.id) {
      return {
        ok: false,
        error: 'that invite points back at the old server'
      };
    }
    const cfg = saveConfig(found.guild, {
      inviteUrl: parsed.url, targetGuildId,
      targetGuildName: cleanText(target?.guildName
        ?? target?.guild?.name, 100)
    }, requesterId);
    event('migration-setinvite',
      `${found.guild.name ?? found.guild.id} -> ${parsed.url}`);
    return { ok: true, config: cfg };
  }

  // Wrd setmessage: persist the DM template; the invite is
  // auto-appended at send time when {invite} is absent.
  async function setMessage({ requesterId, guildId, message } = {}) {
    const check = validateMigrationMessage(message);
    if (!check.ok) return check;
    if (!cleanText(message, MIGRATION_MAX_MESSAGE)) {
      return { ok: false, error: 'message is empty' };
    }
    const found = await authorizedGuild(requesterId, guildId);
    if (!found.ok) return found;
    const cfg = saveConfig(found.guild, {
      message: cleanText(message, MIGRATION_MAX_MESSAGE)
    }, requesterId);
    return {
      ok: true, config: cfg,
      renderedMessage: renderMigrationMessage(cfg.message, {
        invite: cfg.inviteUrl ?? 'https://discord.gg/invite',
        server: found.guild.name ?? '',
        newServer: cfg.targetGuildName ?? '',
        userName: 'member'
      })
    };
  }

  async function prepare({
    requesterId, oldGuildId, invite = null, message = null
  }) {
    const found = await authorizedGuild(requesterId, oldGuildId);
    if (!found.ok) return found;
    const { guild, auth } = found;
    const cfg = getMigrationConfig(state, guild.id);
    const parsed = parseDiscordInvite(invite ?? cfg?.inviteUrl);
    if (!parsed) {
      return {
        ok: false,
        error: 'no invite set — run setinvite <invite> first'
      };
    }
    const msgCheck = validateMigrationMessage(message);
    if (!msgCheck.ok) return msgCheck;
    const entries = planMigrationMembers(guild.members ?? [], {
      guildOwnerId: guild.ownerId
    });
    let targetGuildId = cfg?.inviteCode === parsed.code
      ? cfg.targetGuildId : null;
    let targetGuildName = cfg?.inviteCode === parsed.code
      ? cfg.targetGuildName : null;
    if (!targetGuildId && typeof fetchInvite === 'function') {
      const target = await fetchInvite(parsed.code)
        .catch(() => null);
      targetGuildId = cleanId(target?.guildId
        ?? target?.guild?.id);
      targetGuildName = cleanText(target?.guildName
        ?? target?.guild?.name, 100);
    }
    if (targetGuildId && targetGuildId === guild.id) {
      return {
        ok: false,
        error: 'that invite points back at the old server'
      };
    }
    // Persist what this run uses, so status/dashboard agree.
    saveConfig(guild, {
      inviteUrl: parsed.url, targetGuildId, targetGuildName,
      message: cleanText(message, MIGRATION_MAX_MESSAGE)
        ?? cfg?.message ?? null
    }, requesterId);
    const workers = typeof botsForGuild === 'function'
      ? (await Promise.resolve(botsForGuild(guild.id))
        .catch(() => [])) ?? [] : [];
    return {
      ok: true, auth, guild, entries, invite: parsed,
      targetGuildId, targetGuildName, workers,
      message: cleanText(message, MIGRATION_MAX_MESSAGE)
        ?? cfg?.message ?? MIGRATION_DEFAULT_MESSAGE
    };
  }

  function previewView(prep) {
    const counts = summarizeMigrationEntries(prep.entries);
    const workerCount = Math.max(1, prep.workers.length);
    return {
      oldGuildId: prep.guild.id,
      oldGuildName: prep.guild.name ?? null,
      oldOwnerId: prep.guild.ownerId ?? null,
      inviteUrl: prep.invite.url, inviteCode: prep.invite.code,
      targetGuildId: prep.targetGuildId,
      targetGuildName: prep.targetGuildName,
      targetResolved: Boolean(prep.targetGuildId),
      message: prep.message,
      renderedMessage: renderMigrationMessage(prep.message, {
        invite: prep.invite.url,
        server: prep.guild.name ?? '',
        newServer: prep.targetGuildName ?? '',
        userName: 'member'
      }),
      workers: prep.workers.map((b) => ({
        id: String(b.id), label: b.label ?? String(b.id)
      })),
      etaSec: Math.ceil((counts.dmTargets / workerCount)
        * (dmIntervalMs / 1000)),
      counts,
      wouldDm: prep.entries.filter((e) => !e.bot)
        .slice(0, 25).map((e) => e.name),
      skipped: prep.entries.filter((e) => e.skipReason)
        .slice(0, 25)
        .map((e) => ({ name: e.name, reason: e.skipReason }))
    };
  }

  async function preview(opts) {
    const prep = await prepare(opts);
    if (!prep.ok) return prep;
    return { ok: true, data: previewView(prep) };
  }

  // Worker list for a guild (Wrd bots), with chunk sizes from
  // the active campaign when one is running.
  async function bots({ requesterId, guildId } = {}) {
    const found = await authorizedGuild(requesterId, guildId);
    if (!found.ok) return found;
    const workers = typeof botsForGuild === 'function'
      ? (await Promise.resolve(botsForGuild(found.guild.id))
        .catch(() => [])) ?? [] : [];
    const active = activeMigrationForGuild(state, found.guild.id);
    return {
      ok: true,
      data: {
        guildId: found.guild.id,
        guildName: found.guild.name ?? null,
        workers: workers.map((b) => ({
          id: String(b.id), label: b.label ?? String(b.id),
          assigned: active ? active.entries.filter((e) =>
            e.workerId === String(b.id)
            && e.dmStatus === 'pending').length : 0,
          sent: active ? active.entries.filter((e) =>
            e.workerId === String(b.id)
            && e.dmStatus === 'sent').length : 0
        })),
        activeJobId: active?.id ?? null
      }
    };
  }

  // Create a campaign. Dry-run (default) completes instantly as
  // a report and sends nothing. A real startdm needs the exact
  // old-server name as confirmName.
  async function createJob({
    requesterId, oldGuildId, invite = null, message = null,
    dryRun = true, confirmName = null
  } = {}) {
    const prep = await prepare({
      requesterId, oldGuildId, invite, message
    });
    if (!prep.ok) return prep;
    const isDry = dryRun !== false;
    if (!isDry) {
      if (String(confirmName ?? '')
        !== String(prep.guild.name ?? '')) {
        return {
          ok: false,
          error: 'confirm name does not match the old server '
            + 'name exactly — nothing was sent'
        };
      }
      const active = activeMigrationForGuild(state, prep.guild.id);
      if (active) {
        return {
          ok: false,
          error: `a campaign is already ${active.status} for `
            + `this server (${active.id}) — stopdm it first`
        };
      }
    }
    const at = now();
    const job = normalizeJob({
      id: `mig-${at.toString(36)}-`
        + Math.random().toString(36).slice(2, 6),
      status: isDry ? 'dry-run' : 'running',
      dryRun: isDry,
      oldGuildId: prep.guild.id,
      oldGuildName: prep.guild.name,
      oldOwnerId: prep.guild.ownerId,
      inviteUrl: prep.invite.url,
      targetGuildId: prep.targetGuildId,
      targetGuildName: prep.targetGuildName,
      message: prep.message,
      workerCount: prep.workers.length,
      createdBy: requesterId,
      createdVia: prep.auth.via,
      createdAt: at, updatedAt: at,
      startedAt: isDry ? null : at,
      finishedAt: isDry ? at : null,
      entries: prep.entries, log: []
    });
    ensureMigrationState(state);
    state.migrations.jobs[job.id] = job;
    const counts = summarizeMigrationEntries(job.entries);
    if (isDry) {
      for (const e of job.entries) {
        if (e.dmStatus === 'pending') e.dmStatus = 'would-dm';
      }
      jobLog(job, 'dry-run',
        `dry run: would DM ${counts.dmTargets} humans `
        + `(${counts.bots} bots skipped) across `
        + `${Math.max(1, prep.workers.length)} worker(s) — `
        + 'nothing sent', at);
      event('migration-dry-run',
        `${job.oldGuildName ?? job.oldGuildId}: would DM `
        + `${counts.dmTargets}`);
    } else {
      jobLog(job, 'started',
        `startdm by ${requesterId} (${prep.auth.via}): `
        + `${counts.dmTargets} invite DMs, invite `
        + `${job.inviteUrl}`, at);
      if (job.targetGuildId) {
        approveMigrationTarget(state, {
          id: job.targetGuildId, name: job.targetGuildName
        }, { job, now: at });
      } else {
        jobLog(job, 'target-pending',
          'invite did not resolve to a server id — new server '
          + 'auto-approves on bot join via the invite code, or '
          + 'approve it manually', at);
      }
      event('migration-started',
        `${job.oldGuildName ?? job.oldGuildId} -> `
        + `${job.inviteUrl}: ${counts.dmTargets} DMs`);
    }
    persist();
    return { ok: true, job: migrationJobView(job), jobId: job.id };
  }

  // Interruptible wait: stop/pause/abort end it immediately.
  async function waitWhile(jobId, ms, signal) {
    let remaining = ms;
    while (remaining > 0) {
      if (signal?.aborted) return false;
      const job = getMigrationJob(state, jobId);
      if (!job || job.status !== 'running') return false;
      const step = Math.min(remaining, 200);
      await sleep(step);
      remaining -= step;
    }
    const job = getMigrationJob(state, jobId);
    return Boolean(job && job.status === 'running'
      && !signal?.aborted);
  }

  async function workerRun(job, bot, signal) {
    const botKey = String(bot.id ?? bot.label ?? 'bot');
    const queue = job.entries
      .filter((e) => e.dmStatus === 'pending'
        && e.workerId === botKey)
      .map((e) => e.id);
    let lastAttemptAt = 0;
    for (const userId of queue) {
      const current = getMigrationJob(state, job.id);
      if (!current || current.status !== 'running'
        || signal?.aborted) return;
      const entry = current.entries.find((e) => e.id === userId);
      if (!entry || entry.dmStatus !== 'pending') continue;
      const wait = lastAttemptAt + dmIntervalMs - now();
      if (wait > 0
        && !(await waitWhile(job.id, wait, signal))) return;
      const fresh = getMigrationJob(state, job.id);
      if (!fresh || fresh.status !== 'running'
        || signal?.aborted) return;
      const freshEntry = fresh.entries.find((e) => e.id === userId);
      if (!freshEntry || freshEntry.dmStatus !== 'pending') {
        continue;
      }
      const text = renderMigrationMessage(fresh.message, {
        invite: fresh.inviteUrl,
        server: fresh.oldGuildName ?? '',
        newServer: fresh.targetGuildName ?? '',
        userId: freshEntry.id, userName: freshEntry.name
      });
      lastAttemptAt = now();
      try {
        await sendDm({
          bot, userId: freshEntry.id, text,
          job: fresh, entry: freshEntry, signal
        });
        freshEntry.dmStatus = 'sent';
        freshEntry.dmAt = now();
        jobLog(fresh, 'sent',
          `invite DM sent to ${freshEntry.name} via `
          + `${bot.label ?? botKey}`, now());
      } catch (e) {
        freshEntry.dmAt = now();
        if (isDmDisabledError(e)) {
          freshEntry.dmStatus = 'skipped';
          freshEntry.skipReason = 'dms-disabled';
          jobLog(fresh, 'skipped',
            `${freshEntry.name} skipped (DMs disabled)`, now());
        } else {
          freshEntry.dmStatus = 'failed';
          freshEntry.dmError = errText(e);
          jobLog(fresh, 'failed',
            `DM failed for ${freshEntry.name}: `
            + freshEntry.dmError, now());
          event('migration-dm-failed',
            `${fresh.oldGuildName ?? fresh.oldGuildId}: DM to `
            + `${freshEntry.name} failed`);
        }
      }
      persist();
    }
  }

  async function loop(jobId) {
    const job = getMigrationJob(state, jobId);
    if (!job || job.dryRun || job.status !== 'running') return;
    // Re-verify before touching anyone (resume included).
    const found = await authorizedGuild(job.createdBy,
      job.oldGuildId);
    if (!found.ok) {
      job.status = 'paused';
      jobLog(job, 'paused',
        `cannot verify old server/authorization — paused `
        + `(${found.error})`, now());
      persist();
      return;
    }
    const workers = typeof botsForGuild === 'function'
      ? (await Promise.resolve(botsForGuild(job.oldGuildId))
        .catch(() => [])) ?? [] : [];
    if (!workers.length || typeof sendDm !== 'function') {
      job.status = 'paused';
      jobLog(job, 'paused',
        'no worker bot online in the old server — paused, '
        + 'resume when a bot is back', now());
      event('migration-paused',
        `${job.oldGuildName ?? job.oldGuildId}: no workers`);
      persist();
      return;
    }
    // Chunk pending members across workers (round-robin);
    // persisted assignment is what status/bots report.
    const pending = job.entries
      .filter((e) => e.dmStatus === 'pending');
    pending.forEach((entry, i) => {
      const bot = workers[i % workers.length];
      entry.workerId = String(bot.id ?? bot.label ?? 'bot');
      entry.workerLabel = bot.label ?? entry.workerId;
    });
    job.workerCount = workers.length;
    jobLog(job, 'workers',
      `${pending.length} DMs chunked across ${workers.length} `
      + `worker(s): ${workers.map((b) => b.label ?? b.id)
        .join(', ')}`, now());
    persist();
    const controller = new AbortController();
    abortControllers.set(job.id, controller);
    try {
      await Promise.all(workers.map((bot) =>
        workerRun(job, bot, controller.signal)));
    } finally {
      abortControllers.delete(job.id);
    }
    const current = getMigrationJob(state, jobId);
    if (!current || current.status !== 'running') return;
    const counts = summarizeMigrationEntries(current.entries);
    if (counts.pending > 0) {
      current.status = 'paused';
      jobLog(current, 'paused',
        `${counts.pending} DMs still pending (worker went `
        + 'offline?) — resume to re-chunk them', now());
      persist();
      return;
    }
    current.status = 'done';
    current.finishedAt = now();
    jobLog(current, 'done',
      `campaign done: ${counts.sent} sent, ${counts.skipped} `
      + `skipped, ${counts.failed} failed`, now());
    event('migration-done',
      `${current.oldGuildName ?? current.oldGuildId}: `
      + `${counts.sent} sent, ${counts.skipped} skipped, `
      + `${counts.failed} failed`);
    persist();
  }

  function start(jobId) {
    const id = String(jobId);
    if (runningLoops.has(id)) {
      // Pause aborts the live loop; a fast resume must chain a
      // fresh loop behind it instead of joining the dying one.
      return runningLoops.get(id).then(() => {
        const job = getMigrationJob(state, id);
        return job?.status === 'running' && !job.dryRun
          ? start(id) : undefined;
      });
    }
    const promise = loop(id)
      .catch((e) => {
        const job = getMigrationJob(state, id);
        if (job && ACTIVE.has(job.status)) {
          job.status = 'paused';
          jobLog(job, 'paused',
            `campaign loop error, paused: ${errText(e)}`, now());
          persist();
        }
        event('migration-error', errText(e));
      })
      .finally(() => runningLoops.delete(id));
    runningLoops.set(id, promise);
    return promise;
  }

  function control(jobId, action, { by = null } = {}) {
    const job = getMigrationJob(state, jobId);
    if (!job) return { ok: false, error: 'no such campaign' };
    if (job.dryRun) {
      return { ok: false, error: 'a dry run has nothing to control' };
    }
    const at = now();
    if (action === 'pause') {
      if (job.status !== 'running') {
        return { ok: false, error: `campaign is ${job.status}` };
      }
      job.status = 'paused';
      abortControllers.get(job.id)?.abort();
      jobLog(job, 'paused', `paused by ${by ?? 'owner'}`, at);
      event('migration-paused',
        `${job.oldGuildName ?? job.oldGuildId} paused`);
    } else if (action === 'resume') {
      if (job.status !== 'paused') {
        return { ok: false, error: `campaign is ${job.status}` };
      }
      job.status = 'running';
      jobLog(job, 'resumed', `resumed by ${by ?? 'owner'}`, at);
      event('migration-resumed',
        `${job.oldGuildName ?? job.oldGuildId} resumed`);
      persist();
      start(job.id);
      return { ok: true, job: migrationJobView(job) };
    } else if (action === 'stop' || action === 'cancel') {
      if (!ACTIVE.has(job.status)) {
        return { ok: false, error: `campaign is ${job.status}` };
      }
      job.status = 'stopped';
      job.finishedAt = at;
      abortControllers.get(job.id)?.abort();
      jobLog(job, 'stopped',
        `stopdm by ${by ?? 'owner'} — no further DMs`, at);
      event('migration-stopped',
        `${job.oldGuildName ?? job.oldGuildId} stopped`);
    } else {
      return { ok: false, error: `unknown control ${action}` };
    }
    persist();
    return { ok: true, job: migrationJobView(job) };
  }

  // Wrd log [sent|skipped|failed]: per-member DM outcomes.
  function logEntries(jobId, filter = null) {
    const job = getMigrationJob(state, jobId);
    if (!job) return { ok: false, error: 'no such campaign' };
    const wanted = ['sent', 'skipped', 'failed'].includes(filter)
      ? filter : null;
    const entries = job.entries
      .filter((e) => e.dmStatus !== 'pending')
      .filter((e) => !wanted || e.dmStatus === wanted)
      .map((e) => ({
        id: e.id, name: e.name, dmStatus: e.dmStatus,
        skipReason: e.skipReason, workerLabel: e.workerLabel,
        dmError: e.dmError, dmAt: e.dmAt
      }));
    return {
      ok: true,
      data: { jobId: job.id, filter: wanted, entries }
    };
  }

  function approveTarget(jobId, guildId, {
    requesterId = null, guildName = null
  } = {}) {
    const job = getMigrationJob(state, jobId);
    if (!job) return { ok: false, error: 'no such campaign' };
    const auth = authorizeMigration({
      requesterId, botOwnerId, guildOwnerId: job.oldOwnerId
    });
    if (!auth.ok) return auth;
    const id = cleanId(guildId);
    if (!id) return { ok: false, error: 'bad server id' };
    if (id === job.oldGuildId) {
      return { ok: false, error: 'that is the old server' };
    }
    approveMigrationTarget(state, { id, name: guildName },
      { job, by: String(requesterId), now: now() });
    persist();
    event('migration-target-approved',
      `new server ${id} approved for ${job.id}`);
    return { ok: true, job: migrationJobView(job) };
  }

  return {
    setInvite, setMessage, preview, bots, createJob, start,
    control, logEntries, approveTarget,
    pause: (id, opts) => control(id, 'pause', opts),
    resume: (id, opts) => control(id, 'resume', opts),
    stop: (id, opts) => control(id, 'stop', opts),
    cancel: (id, opts) => control(id, 'stop', opts),
    config: (guildId) => getMigrationConfig(state, guildId),
    status: (jobId = null) => jobId
      ? migrationJobView(getMigrationJob(state, jobId))
      : migrationSnapshot(state)
  };
}

// --- Discord wiring (duck-typed clients) ------------------------------
// Army bots present in the old guild are the DM workers; mother
// is the fallback worker when no army bot is in there.
export function createDiscordMigrationRunner({
  state, save, logEvent, botOwnerId,
  mother = null, live = new Map(), store = null, dmIntervalMs
} = {}) {
  const guildOf = (guildId) => {
    const id = String(guildId);
    const motherGuild = mother?.guilds?.cache?.get?.(id) ?? null;
    if (motherGuild) return motherGuild;
    for (const client of live.values()) {
      const guild = client?.guilds?.cache?.get?.(id);
      if (guild) return guild;
    }
    return null;
  };
  const fetchGuild = async (guildId) => {
    const guild = guildOf(guildId);
    if (!guild) return null;
    let members;
    try {
      members = [...(await guild.members.fetch()).values()];
    } catch {
      members = [...(guild.members?.cache?.values?.() ?? [])];
    }
    return {
      id: guild.id, name: guild.name, ownerId: guild.ownerId,
      memberCount: guild.memberCount ?? members.length, members
    };
  };
  const botsForGuild = (guildId) => {
    const id = String(guildId);
    const bots = [];
    for (const [botId, client] of live.entries()) {
      const rec = store?.byId?.(botId) ?? null;
      if (rec?.scopeGuildId && rec.scopeGuildId !== id) continue;
      if (!client?.guilds?.cache?.has?.(id)) continue;
      bots.push({ id: botId, label: rec?.label ?? botId, client });
    }
    if (!bots.length && mother?.guilds?.cache?.has?.(id)) {
      bots.push({ id: 'mother', label: 'mother', client: mother });
    }
    return bots;
  };
  const sendDm = async ({ bot, userId, text }) => {
    const client = bot?.client
      ?? (bot?.id === 'mother' ? mother : live.get(bot?.id));
    if (!client?.users?.fetch) throw new Error('worker offline');
    const user = await client.users.fetch(String(userId));
    await user.send({
      content: text, allowedMentions: { parse: [] }
    });
  };
  const fetchInvite = async (code) => {
    const client = mother?.fetchInvite ? mother
      : [...live.values()].find((c) => c?.fetchInvite);
    if (!client) return null;
    const invite = await client.fetchInvite(code).catch(() => null);
    if (!invite?.guild?.id) return null;
    return {
      guildId: invite.guild.id,
      guildName: invite.guild.name ?? null,
      code: invite.code ?? code
    };
  };
  return createMigrationRunner({
    state, save, logEvent, botOwnerId,
    fetchGuild, sendDm, botsForGuild, fetchInvite, dmIntervalMs
  });
}

let runtimeRunner = null;
export function setMigrationRuntime(runner) {
  runtimeRunner = runner ?? null;
  return runtimeRunner;
}
export const migrationRuntime = () => runtimeRunner;

// --- !migrate parsing -------------------------------------------------
// Wrd verbs under !migrate (setinvite/setmessage/startdm/
// stopdm also work as top-level aliases):
//   setinvite <invite> · setmessage <message...>
//   preview|dry-run [invite] [message...]
//   startdm [--confirm "<exact old server name>"] [invite]
//   stopdm|pause|resume [jobId] · status [jobId]
//   bots · log [sent|skipped|failed] · addbot · help
//   approve-target <guildId> [jobId]
// Flags: --guild <id>. startdm without --confirm is a dry run.
export function parseMigrateCommand(arg = '') {
  const text = String(arg ?? '').trim();
  if (!text) return { action: 'help' };
  const [head, ...tail] = text.split(/\s+/);
  const sub = head.toLowerCase();
  if (['help', '?'].includes(sub)) return { action: 'help' };
  if (sub === 'status') {
    return { action: 'status', jobId: tail[0] ?? null };
  }
  if (['stopdm', 'stop', 'cancel'].includes(sub)) {
    return { action: 'stop', jobId: tail[0] ?? null };
  }
  if (['pause', 'resume'].includes(sub)) {
    return { action: sub, jobId: tail[0] ?? null };
  }
  if (sub === 'bots') return { action: 'bots' };
  if (sub === 'log') {
    const filter = ['sent', 'skipped', 'failed']
      .includes((tail[0] ?? '').toLowerCase())
      ? tail[0].toLowerCase() : null;
    return { action: 'log', filter };
  }
  if (sub === 'addbot') {
    return { action: 'addbot', rest: tail.join(' ') };
  }
  if (['approve-target', 'approve'].includes(sub)) {
    return {
      action: 'approve-target',
      guildId: cleanId(tail[0]), jobId: tail[1] ?? null
    };
  }
  let rest = text.slice(head.length).trim();
  const out = {
    action: null, invite: null, guildId: null,
    confirmName: null, message: null
  };
  const guildFlag = rest.match(/--guild\s+(\d{5,25})/);
  if (guildFlag) {
    out.guildId = guildFlag[1];
    rest = rest.replace(guildFlag[0], ' ').trim();
  }
  if (sub === 'setinvite') {
    out.action = 'setinvite';
    out.invite = rest.split(/\s+/).filter(Boolean)[0] ?? null;
    return out;
  }
  if (sub === 'setmessage') {
    out.action = 'setmessage';
    out.message = rest || null;
    return out;
  }
  const verbs = {
    preview: 'preview', 'dry-run': 'dry-run', dryrun: 'dry-run',
    dry: 'dry-run', startdm: 'startdm', start: 'startdm',
    execute: 'startdm', run: 'startdm'
  };
  if (!verbs[sub]) return { action: null };
  out.action = verbs[sub];
  const confirm = rest.match(
    /--confirm\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
  if (confirm) {
    out.confirmName = confirm[1] ?? confirm[2] ?? confirm[3];
    rest = rest.replace(confirm[0], ' ').trim();
  }
  const parts = rest.split(/\s+/).filter(Boolean);
  if (parts.length && parseDiscordInvite(parts[0])) {
    out.invite = parts[0];
    out.message = parts.slice(1).join(' ') || null;
  } else {
    out.message = rest || null;
  }
  return out;
}

export function formatMigrationJob(job) {
  if (!job) return 'no migration campaign found.';
  const c = job.counts;
  const eta = job.etaSec > 0
    ? ` · ETA ~${job.etaSec >= 60
      ? `${Math.ceil(job.etaSec / 60)}m` : `${job.etaSec}s`}` : '';
  const lines = [
    `${job.id} — ${job.status}${job.dryRun ? ' (dry run)' : ''}`
    + ` · ${job.oldGuildName ?? job.oldGuildId} -> ${job.inviteUrl}`,
    `[${job.progressBar}] ${c.percent}%${eta}`,
    `members ${c.total} (${c.humans} humans, ${c.bots} bots, `
    + `${c.admins} admins) · sent ${c.sent} · skipped `
    + `${c.skipped} · failed ${c.failed} · pending ${c.pending}`
    + `${c.wouldDm ? ` · would DM ${c.wouldDm}` : ''}`
    + ` · workers ${job.workerCount}`,
    job.targetApprovedAt
      ? `new server approved (${job.targetApprovedGuildId})`
      : job.dryRun
        ? 'new server not approved (dry run)'
        : 'new server approval pending (auto on bot join, '
          + 'or approve-target)'
  ];
  for (const l of job.log.slice(-8)) {
    lines.push(`· ${l.kind}: ${l.detail}`);
  }
  return lines.join('\n');
}

export function formatMigrationLog(entries = [], filter = null) {
  if (!entries.length) {
    return `no ${filter ?? ''} DM log entries yet.`.replace('  ', ' ');
  }
  const lines = entries.slice(0, 50).map((e) =>
    `${e.dmStatus} — ${e.name}`
    + `${e.workerLabel ? ` via ${e.workerLabel}` : ''}`
    + `${e.skipReason ? ` (${e.skipReason})` : ''}`
    + `${e.dmError ? ` — ${e.dmError}` : ''}`);
  if (entries.length > 50) {
    lines.push(`+${entries.length - 50} more`);
  }
  return lines.join('\n');
}
