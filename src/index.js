import {
  ChannelType, Client, EmbedBuilder, Events, GatewayIntentBits,
  Partials, SlashCommandBuilder
} from 'discord.js';
// Namespace for optional Components V2 builders (older 14.x
// installs lack them; named imports would throw at load).
import * as discordBuilders from 'discord.js';
import { commandPayload } from './ui.js';
import { config, log, setStats, startHealth } from './core.js';
import { initLogging, logEvent, recentLogs } from './logging.js';
import { drainStoreRecoveryEvents, store, unseal } from './store.js';
import {
  attachEars, detachEars, humansInVc, kill, killAll, live,
  refreshBotIdentity, setGuildJoinPromptHook, spawn, spawnAll
} from './army.js';
import {
  connections, currentVoiceChannel, hasVoiceConnection, join, leave,
  registerArmyBotIds, setVoiceState, speak, speakTracked,
  setSpeakEngineMode, setSpeakQuality, voiceDependencyReport, voiceProfileForBot,
  voiceStackSummary,
  voiceSlotsOf, voiceStateOf
} from './voice.js';
import { adoptExternalTemp, externalTemps } from './jtc.js';
import {
  enforceVoiceAllowlist, followers, handleAikeyInteraction,
  handleAikeyModal, handleMigrateInteraction,
  handleMybotInteraction, handleMybotModal,
  handlePanelInteraction, handleSetupInteraction,
  onVoiceState, panelCtx, panelPayloadClassic, promptGuildOwner,
  registerPanel, restoreFollowers, route, trackMessage
} from './commands.js';
import {
  contextStore, endAllSessions, handleMemberJoin, humanActive,
  isBusy, noteVoiceEvent, onMotherMessage, reactAll,
  resumeRecoverySessions, runConvo, sendAsBot,
  sendRecoveryCloseLines, startPack, startSession, stopAllConvos,
  stopConvo, stopGames
} from './chat.js';
import * as chatNs from './chat.js';
import {
  cfg, clearAllModes, flushState, guildCfg, saveState,
  setInteractAll, state
} from './state.js';
import { aiStackStatus, forgetBrainUser, testFreeAi } from './brain.js';
import { debateLines } from './games.js';
import { API_COMMANDS } from './api-intents.js';
import {
  applyNickname, planRename, summarizeNickResults
} from './names.js';
import {
  fetchAvatarImage, formatAvatarError, validateAvatarUrl
} from './presence.js';
import { userControlsFor } from './ragebait.js';
import { endEvent } from './activity.js';
import { createAlertDispatcher } from './alerts.js';
import { setAlertSink } from './alert-sink.js';
import {
  BACKUP_INTERVAL_MS, backupDue, createBackup, getBackup,
  listBackups, markBackupDone, restoreBackup
} from './backup.js';
import { recoverOnBoot } from './recovery.js';
import { startDashboard } from './dashboard.js';
import { createDashboardAdapter } from './dashboard-adapter.js';
import {
  createSendRateLimiter, searchMentionChannels, searchMentionMembers,
  shapeFeedMessage, shapeMentionMember, TAKEOVER_PING_LIMIT,
  TAKEOVER_PING_WINDOW_MS, takeovers, validateTakeoverText
} from './takeover.js';
import { liveBuffer, shapeLiveMessage } from './live-chat.js';
import { isBlacklisted } from './channels.js';
import { guildKeys } from './guild-keys.js';
import {
  noteMemberJoined, refresh, start as startAutopilot, stop as stopAutopilot
} from './autopilot.js';
import {
  effectivePersonality, ensureV3State, guildActivity,
  recordHumanProgress, setSystemEnabled, systemEnabled,
  textGate, voiceGate
} from './v3.js';
import { vcFarewell, vcGreeting } from './content.js';
import { getGroup, listGroups } from './config.js';
import { applyMode, clamp, parseCommand, redactTokens } from './util.js';
import {
  commandSecretProblem, isDangerousCommand, payloadToText,
  redactCommand
} from './command-catalog.js';
import {
  awakeRecords, setBotSchedule, setPresenceEnabled,
  setScheduleForceOff, setSleepEnabled, sleepStates, startAlive,
  stopAlive, wakeBot, wakeBots
} from './alive.js';
import {
  accessPayload, fetchOwnerProfile, setAccessRuntime
} from './access.js';
import {
  armyJoinSetupDue, autoLeaveDue, claimJoinDm, guildApproved,
  markAutoLeft,
  migrateWhitelist, registerGuildJoin, whitelistStatus
} from './whitelist.js';
import { joinDmRecipients, resolveInviter } from './inviter.js';
import {
  createDiscordMigrationRunner, recoverMigrations,
  resolveMigrationJoin, setMigrationRuntime
} from './migration.js';

initLogging({ dataDir: config.dataDir, level: process.env.LOG_LEVEL || 'info' });
logEvent('boot', { detail: 'mother starting' });
const mother = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.User],
  allowedMentions: { parse: [], roles: [], repliedUser: false }
});

// Spoken chat replies (!speak) need to know where each bot actually
// is in voice and whether humans are there. Mother's caches are the
// reliable source; chat never guesses VC presence without this.
chatNs.setVoicePresenceProvider?.(() => {
  const out = [];
  for (const [botId, client] of live.entries()) {
    for (const slot of voiceSlotsOf(client)) {
      const { guildId, channelId } = slot;
      if (!channelId || !guildId) continue;
      const guild = mother.guilds.cache.get(guildId);
      const channel = guild?.channels?.cache?.get(channelId);
      const humans = channel?.members
        ? [...channel.members.values()]
          .filter((m) => !m.user?.bot).map((m) => m.id)
        : [];
      out.push({ botId, guildId, channelId, humans });
    }
  }
  return out;
});

setStats(() => ({ online: live.size, total: store.all().length, inVoice: connections.size }));

// Bot-owner profile (username/avatar) for access embeds + the
// Invite page, fetched at runtime via config.ownerId. Cached in
// access.js; this snapshot is what the dashboard reads.
let ownerProfile = { id: config.ownerId, username: null, avatarUrl: null };
async function refreshOwnerProfile() {
  const profile = await fetchOwnerProfile(mother, config.ownerId)
    .catch(() => null);
  if (profile?.username) ownerProfile = profile;
  return ownerProfile;
}

// Every guild any bot is currently in (mother + army), for
// whitelist migration/sweeps. Mother's view carries the owner.
function presentGuilds() {
  const out = [];
  for (const guild of mother.guilds.cache.values()) {
    out.push({ id: guild.id, name: guild.name, ownerId: guild.ownerId });
  }
  for (const client of live.values()) {
    for (const guild of client.guilds.cache.values()) {
      out.push({ id: guild.id, name: guild.name, ownerId: guild.ownerId });
    }
  }
  return out;
}

// Leave an unapproved guild: access DM to the person who
// added the bot (audit log) + the guild owner FIRST, deduped
// and throttled 1h per guild + person, then mother + every
// army bot leaves. Audit unavailable = owner only. Used by
// instant leave on join (default on) and the grace-period
// auto-leave sweep. No bot present = nothing to do; the
// pending record stays for approval/pre-approval.
async function leaveUnapprovedGuild({ guildId, status, name, ownerId },
  action = 'instant-leave') {
  const guild = mother.guilds.cache.get(guildId);
  const armyGuilds = [...live.values()]
    .map((client) => client.guilds.cache.get(guildId))
    .filter(Boolean);
  if (!guild && !armyGuilds.length) return 0;
  try {
    const auditGuild = guild ?? armyGuilds[0];
    const inviter = await resolveInviter(auditGuild, {
      botId: auditGuild.client?.user?.id ?? null
    }).catch(() => null);
    const targetOwnerId = guild?.ownerId ?? ownerId;
    const owner = targetOwnerId
      ? await mother.users.fetch(targetOwnerId).catch(() => null)
      : null;
    // Claim synchronously per person before sending: an army
    // bot racing this join can never double-DM anyone.
    const recipients = joinDmRecipients({ inviter, owner })
      .filter((r) => r.user?.send)
      .filter((r) => claimJoinDm(state, guildId, r.id,
        { kind: 'leave' }));
    if (recipients.length) {
      saveState();
      const payload = {
        ...accessPayload({
          owner: ownerProfile, ownerId: config.ownerId,
          motherClientId: mother.user?.id ?? null,
          status, guildName: name ?? guild?.name ?? null,
          builders: {
            EmbedBuilder,
            ActionRowBuilder: discordBuilders.ActionRowBuilder,
            ButtonBuilder: discordBuilders.ButtonBuilder,
            ButtonStyle: discordBuilders.ButtonStyle,
            ContainerBuilder: discordBuilders.ContainerBuilder,
            TextDisplayBuilder: discordBuilders.TextDisplayBuilder,
            MessageFlags: discordBuilders.MessageFlags
          },
          forceClassic: true, hideInvite: true
        }),
        allowedMentions: { parse: [] }
      };
      for (const recipient of recipients) {
        await recipient.user.send(payload).catch(() => null);
      }
    }
  } catch { /* DM is best-effort; leaving still happens */ }
  let left = 0;
  if (guild?.leave) {
    await guild.leave().then(() => left++).catch(() => {});
  }
  for (const armyGuild of armyGuilds) {
    if (armyGuild.leave) {
      await armyGuild.leave().then(() => left++).catch(() => {});
    }
  }
  markAutoLeft(state, guildId, Date.now(), action);
  saveState();
  logEvent(`whitelist-${action}`, {
    detail: `guild ${guildId} ${status}, ${left} bot(s) left`
  });
  log.info(`whitelist ${action}: ${name ?? guildId} (${left} bot(s) left)`);
  return left;
}

// Whitelist sweep (boot + hourly): migration approves existing
// guilds once; then instant-leave (default on) / grace-period
// auto-leave removes the bots from unapproved guilds present.
async function whitelistSweep() {
  try {
    const swept = migrateWhitelist(state, presentGuilds(), {
      botOwnerId: config.ownerId
    });
    if (swept.migrated) {
      log.info(`whitelist migration: ${swept.approved.length} existing server(s) approved`);
      logEvent('whitelist-migration', {
        detail: `${swept.approved.length} existing servers approved`
      });
    } else if (swept.pending.length) {
      log.info(`whitelist: ${swept.pending.length} server(s) pending approval`);
    }
    const instant = state.whitelistConfig?.instantLeave !== false;
    for (const due of autoLeaveDue(state)) {
      await leaveUnapprovedGuild(due,
        instant ? 'instant-leave' : 'auto-leave');
    }
    saveState();
  } catch (e) {
    log.warn('whitelist sweep', e.message);
  }
}

// Health alerts (v3.2.0): the ONE unprompted DM — mother DMs the
// owner (dispatcher enforces owner-only) when a bot dies, a token
// or intent breaks, sends keep failing, state corrupts, or a
// backup fails. Wired before spawnAll so boot failures alert too;
// army/chat/commands raise through the alert sink (no cycles).
const alertDispatcher = createAlertDispatcher({
  state,
  ownerId: config.ownerId,
  send: async (ownerId, text) => {
    const user = await mother.users.fetch(ownerId);
    await user.send(text);
  },
  save: flushState
});
setAlertSink(alertDispatcher);

// --- dashboard action runtime hooks -------------------------------
// adapter.performAction delegates runtime actions here; state-only
// actions live in dashboard-adapter.js. Every hook returns
// { ok, data?, error? } and respects the same allowlist gates as
// the equivalent owner commands.
const dashFail = (error) => ({ ok: false, error });
const dashSleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Bleed command UI builders (V2 container when supported).
const UI_BUILDERS = {
  EmbedBuilder,
  ContainerBuilder: discordBuilders.ContainerBuilder,
  TextDisplayBuilder: discordBuilders.TextDisplayBuilder,
  MessageFlags: discordBuilders.MessageFlags
};
// Interaction replies: classic bleed embed (V2 containers are
// for message sends; interaction edits stay classic, sniper split).
const slashReply = (text, title = null) => commandPayload(text, {
  title, builders: UI_BUILDERS, ephemeral: true, forceClassic: true
});
const panelEphemeral = (ctx, page) => ({
  ...panelPayloadClassic(ctx, page), ephemeral: true
});

async function dashChannel(channelId) {
  if (!channelId) return null;
  return mother.channels.cache.get(String(channelId))
    ?? await mother.channels.fetch(String(channelId)).catch(() => null);
}

async function dashTextChannel(channelId) {
  const channel = await dashChannel(channelId);
  if (!channel?.isTextBased?.() || !channel.guildId) {
    return { error: 'that is not a server text channel' };
  }
  if (!textGate(state, channel.guildId, channel.id)) {
    return { error: 'channel is not on the allowlist (blacklisted?)' };
  }
  return { channel };
}

// Awake live bots that can see this guild, shuffled.
function dashCast(guildId, n = 2) {
  const awake = new Set(awakeRecords(store.all()).map((r) => r.id));
  return [...live.entries()]
    .filter(([id, client]) => awake.has(id)
      && (!guildId || client.guilds.cache.has(guildId)))
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .filter((e) => e.rec)
    .sort(() => Math.random() - 0.5)
    .slice(0, n);
}

async function dashUser(guildId, userId) {
  const guild = guildId ? mother.guilds.cache.get(guildId) : null;
  const member = guild?.members.cache.get(String(userId))
    ?? await guild?.members.fetch(String(userId)).catch(() => null);
  const user = member?.user
    ?? await mother.users.fetch(String(userId)).catch(() => null);
  if (!user) return null;
  const controls = userControlsFor(state, userId);
  return {
    id: String(userId), user, member,
    name: controls.nickname ?? member?.displayName ?? user.username
  };
}

async function dashSendLines(channel, cast, lines, kind) {
  let sent = 0;
  for (const [i, line] of lines.entries()) {
    const entry = cast.find((e) => e.rec.label === line.label)
      ?? cast[i % cast.length];
    if (!entry) break;
    const ok = await sendAsBot(entry.client, entry.rec, channel,
      line.text, kind, { guildId: channel.guildId, fastLane: true });
    if (ok) sent++;
    if (i < lines.length - 1) await dashSleep(700);
  }
  return sent;
}



// Voice-control gates/targets for the dashboard Voice page.
function dashVcGate(guildId, channelId = null) {
  if (!guildApproved(state, String(guildId ?? ''))) {
    return { error: 'that server is not approved yet — approve it on the Servers page first' };
  }
  if (!channelId) return {};
  const guild = mother.guilds.cache.get(String(guildId));
  const channel = guild?.channels.cache.get(String(channelId)) ?? null;
  if (!channel?.isVoiceBased?.()) {
    return { error: 'that is not a voice channel in that server' };
  }
  if (!voiceGate(state, String(guildId), String(channelId))) {
    // Owner dashboard join into someone else's J2C temp (Bleed
    // voicemaster) with a human present is allowed; blacklist is not.
    const guild = mother.guilds.cache.get(String(guildId));
    const hard = isBlacklisted(
      state.guilds?.[String(guildId)]?.channelAccess, String(channelId));
    if (hard || (humansInVc(guild, String(channelId)) === 0
      && !externalTemps.has(String(channelId)))) {
      return { error: 'that vc is blacklisted / not on the allowlist' };
    }
    adoptExternalTemp({
      channelId: String(channelId), guildId: String(guildId)
    });
  }
  return { channel };
}
function dashVcTargets(guildId, botIds, group) {
  let ids = null;
  if (Array.isArray(botIds) && botIds.length) ids = botIds;
  else if (group) {
    const found = getGroup(state, group, String(guildId));
    if (!found) return { error: `unknown group ${group}` };
    ids = found.memberIds ?? [];
  }
  const list = [...live.entries()]
    .filter(([id, client]) => (!ids || ids.includes(id))
      && client.guilds.cache.has(String(guildId)))
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .filter((e) => e.rec
      && (!e.rec.scopeGuildId || e.rec.scopeGuildId === String(guildId)));
  if (ids) {
    const missing = ids.filter((id) => !list.some((e) => e.id === id));
    if (missing.length && !list.length) {
      return { error: 'none of the picked bots are online in that server' };
    }
  }
  if (!list.length) return { error: 'no army bots online in that server' };
  return { list };
}
async function dashVcJoin({ guildId, channelId, botIds, group }) {
  const gate = dashVcGate(guildId, channelId);
  if (gate.error) return dashFail(gate.error);
  const targets = dashVcTargets(guildId, botIds, group);
  if (targets.error) return dashFail(targets.error);
  const joined = [];
  const failed = [];
  for (const { rec, client } of targets.list) {
    try {
      wakeBot(rec);
      await join(client, String(channelId), { summonedByOwner: true });
      if (rec.listener) attachEars(client, rec, String(guildId));
      joined.push(rec.label);
      logEvent('vc-join', { bot: rec.label,
        detail: `#${gate.channel.name} (dashboard)` });
      if (targets.list.length > 1) await dashSleep(350);
    } catch (e) {
      failed.push(`${rec.label}: ${e.message}`);
    }
  }
  if (!joined.length) {
    return dashFail(failed[0] ?? 'no bot could join that vc');
  }
  return { ok: true, data: { joined, failed,
    channel: gate.channel.name } };
}

// --- dashboard takeover -------------------------------------------
// Owner drives one bot in one channel by hand. Sends go through
// the bot's OWN client (never mother), people-only mentions,
// rate-limited, audit-logged. Blacklisted channels are an
// explicit owner override: allowed, but flagged in every result
// so the UI can warn. Auto replies pause via chat.js gates.
const takeoverSendLimiter = createSendRateLimiter({});
const takeoverPingLimiter = createSendRateLimiter({
  limit: TAKEOVER_PING_LIMIT, windowMs: TAKEOVER_PING_WINDOW_MS
});
const takeoverTypingAt = new Map();

async function takeoverResolve(botId, channelId) {
  const rec = store.byId(botId);
  if (!rec) return { error: `unknown bot ${botId}` };
  const client = live.get(rec.id);
  if (!client) return { error: `${rec.label} is offline` };
  const channel = client.channels.cache.get(String(channelId))
    ?? await client.channels.fetch(String(channelId)).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.guildId) {
    return { error: `${rec.label} cannot see that text channel` };
  }
  if (!guildApproved(state, channel.guildId)) {
    return { error: 'that server is not approved yet — approve it on the Servers page first' };
  }
  return {
    rec, client, channel,
    blacklisted: !textGate(state, channel.guildId, channel.id)
  };
}

const takeoverAudit = (kind, rec, channel, detail) => logEvent(kind, {
  bot: rec.label,
  detail: `#${channel.name ?? channel.id} ${detail ?? ''}`.trim()
});

// --- dashboard live chat ------------------------------------------
// Mother sees every guild message; record humans AND bots into
// the bounded in-memory buffer the Live Chat page polls.
// Blacklisted channels are excluded (and purged if blacklisted
// after buffering) — the page marks them, never shows content.
const liveSeededAt = new Map(); // channelId -> last history fetch
const liveBlacklisted = (guildId, channelId) => isBlacklisted(
  state.guilds?.[guildId]?.channelAccess, channelId);

function recordLive(msg) {
  try {
    if (!msg?.guildId || !msg.channelId || msg.system) return;
    if (!guildApproved(state, msg.guildId)) return;
    if (liveBlacklisted(msg.guildId, msg.channelId)) {
      liveBuffer.purgeChannel(msg.channelId);
      return;
    }
    const row = shapeLiveMessage(msg);
    if (row) liveBuffer.record(row);
  } catch { /* live view must never break message handling */ }
}

// Seed recent history on open so the page is not empty until
// someone talks. Throttled per channel; polls mostly read the
// buffer mother keeps filling.
async function seedLiveChannel(channel) {
  if (!channel?.messages?.fetch) return;
  if (!guildApproved(state, channel.guildId)) return;
  if (liveBlacklisted(channel.guildId, channel.id)) return;
  const last = liveSeededAt.get(channel.id) ?? 0;
  if (liveBuffer.has(channel.id) && Date.now() - last < 60_000) return;
  liveSeededAt.set(channel.id, Date.now());
  const fetched = await channel.messages.fetch({ limit: 50 })
    .catch(() => null);
  if (!fetched) return;
  for (const m of fetched.values()) {
    if (m.system) continue;
    const row = shapeLiveMessage(m);
    if (row) liveBuffer.record(row);
  }
}


// --- dashboard Commands page --------------------------------------
// Every owner command runs from the dashboard through the SAME
// handlers as Discord: prefix commands go through commands.js
// route() with a captured-reply message in the selected
// server/channel context; /token subcommands share
// runTokenCommand() with the slash handler below. Token add/bulk
// never travel in a command string (dedicated secret actions).
async function dashAddBot({ label = null, token } = {}) {
  const raw = String(token ?? '').trim();
  if (!raw) return dashFail('token is empty');
  if (live.size >= config.maxBots
    || store.all().length >= config.maxBots) {
    return dashFail(`bot cap reached (${config.maxBots})`);
  }
  let rec;
  try {
    rec = store.add({ token: raw, label: label || null });
    const client = await spawn(rec);
    return {
      ok: true,
      data: { bot: { id: rec.id, label: rec.label, username: client.user.username } }
    };
  } catch (e) {
    if (rec) { kill(rec); store.remove(rec.id); }
    return dashFail(redactTokens(e.message).split(raw).join('«token»'));
  }
}

// Shared /token logic (slash + dashboard). opts carry already-
// resolved ids/labels; ctx = { guildId, channelId, channel,
// memberVoiceChannel }. Returns { text, title? } — never a token.
async function runTokenCommand(sub, opts = {}, ctx = {}) {
  const { guildId = null, channelId = null, channel = null } = ctx;
  if (sub === 'add' || sub === 'bulk') {
    return { text: 'use the /token add form — tokens never go in a command line' };
  }
  if (sub === 'list') {
    const rows = store.all().map((b) => `${b.label} — ${live.has(b.id) ? 'online' : 'offline'}${b.limited && live.has(b.id) ? ' (limited: no Message Content)' : b.membersLimited && live.has(b.id) ? ' (no GuildMembers intent)' : ''}${b.lastError ? ` — ${b.lastError}` : ''}`);
    return { text: rows.join('\n').slice(0, 3600) || 'empty.', title: 'bots' };
  }
  if (sub === 'remove' || sub === 'off') {
    const rec = store.get(opts.label);
    if (!rec) return { text: 'no such bot.' };
    kill(rec);
    if (sub === 'remove') store.remove(rec.id);
    else store.update(rec.id, { enabled: false });
    return { text: `${rec.label} ${sub === 'remove' ? 'deleted' : 'offline'}.` };
  }
  if (sub === 'on') {
    const rec = store.get(opts.label);
    if (!rec) return { text: 'no such bot.' };
    store.update(rec.id, { enabled: true });
    await spawn(rec);
    return { text: `${rec.label} back online.` };
  }
  if (sub === 'nuke') { killAll(); return { text: 'all disconnected.' }; }
  if (sub === 'summon') {
    const rec = store.get(opts.label);
    const ch = opts.voiceChannel ?? ctx.memberVoiceChannel ?? null;
    if (!rec || !live.has(rec.id)) return { text: 'no such live bot.' };
    if (!ch) return { text: 'join a voice channel first (or pick one).' };
    if (!voiceGate(state, guildId, ch.id)
      && (isBlacklisted(state.guilds?.[guildId]?.channelAccess, ch.id)
        || humansInVc(ctx.guild ?? null, ch.id) === 0)) {
      return { text: 'that vc is not on the allowlist.' };
    }
    adoptExternalTemp({ channelId: ch.id, guildId });
    const c = live.get(rec.id);
    wakeBot(rec);
    await join(c, ch.id, { summonedByOwner: true });
    if (rec.listener) attachEars(c, rec, guildId);
    return { text: `${rec.label} summoned.` };
  }
  if (sub === 'chat') {
    if (!textGate(state, guildId, channelId)) {
      return { text: 'this channel is not on the allowlist.' };
    }
    const user = opts.user;
    if (!user) return { text: 'pick a user.' };
    const awakeIds = awakeRecords(store.all())
      .filter((r) => live.has(r.id)).map((r) => r.id);
    const inGuild = awakeIds.filter((id) =>
      !guildId || live.get(id)?.guilds.cache.has(guildId));
    const rec = opts.label
      ? store.get(opts.label)
      : store.byId(inGuild[Math.floor(Math.random() * inGuild.length)]);
    if (!rec || !live.has(rec.id)
      || (guildId && !live.get(rec.id).guilds.cache.has(guildId))) {
      return { text: 'no bot available.' };
    }
    if (opts.label) wakeBot(rec);
    const turns = clamp(opts.turns ?? 12, 1, 25);
    startSession(channelId, user.id, rec.id, turns);
    return { text: `${rec.label} is talking to ${user.username}.` };
  }
  if (sub === 'convo') {
    if (!textGate(state, guildId, channelId)) {
      return { text: 'this channel is not on the allowlist.' };
    }
    const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
    const cast = [...live.values()]
      .filter((c) => awakeIds.has(c.jarvis.id)
        && (!guildId || c.guilds.cache.has(guildId)))
      .sort(() => Math.random() - 0.5).slice(0, 2);
    if (cast.length < 2) {
      return { text: 'need two awake bots online (!wake all).' };
    }
    const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
    const topic = opts.topic?.slice(0, 200) || null;
    // Fire and report: a convo runs for minutes; the reply is the
    // start line, the conversation itself lands in the channel.
    runConvo(channel, a, b, clamp(opts.turns ?? 6, 1, 20),
      { clients: live, topic })
      .catch((e) => log.warn('token convo', e.message));
    return {
      text: `starting — ${a.label} vs ${b.label}${topic ? ` on ${topic}` : ''}`
    };
  }
  if (sub === 'react') {
    if (!textGate(state, guildId, channelId)) {
      return { text: 'this channel is not on the allowlist.' };
    }
    const emoji = String(opts.emoji ?? '').trim();
    if (!validEmoji(emoji)) return { text: 'that is not a usable emoji.' };
    if (!live.size) return { text: 'no bots online.' };
    const count = clamp(opts.count ?? 6, 1, Math.min(30, live.size));
    const messageId = String(opts.messageId ?? '').trim();
    let target = null;
    if (messageId) {
      if (!/^\d{5,}$/.test(messageId)) {
        return { text: 'message_id must be a message ID.' };
      }
      target = await channel.messages.fetch(messageId).catch(() => null);
      if (!target) return { text: 'no such message in this channel.' };
    } else {
      const latest = await channel.messages.fetch({ limit: 1 })
        .catch(() => null);
      target = latest?.first() ?? null;
      if (!target) return { text: 'no message here to react to yet.' };
    }
    const n = await reactAll(target, live, emoji, count);
    return { text: `reacted ×${n}` };
  }
  if (sub === 'autojoin') {
    if (!guildId) return { text: 'use this in a server.' };
    const ch = opts.voiceChannel ?? null;
    const g = guildCfg(guildId);
    if (!ch) {
      g.autoJoin = null; saveState();
      return { text: 'autojoin off.' };
    }
    if (ch.type !== ChannelType.GuildVoice
      && ch.type !== ChannelType.GuildStageVoice) {
      return { text: 'autojoin needs a voice channel.' };
    }
    if (!voiceGate(state, guildId, ch.id)) {
      return { text: 'that vc is not on the allowlist.' };
    }
    const min = clamp(opts.min ?? 3, 0, config.maxBots);
    const max = clamp(opts.max ?? 8, 0, config.maxBots);
    if (min > max) {
      return { text: `min (${min}) cannot be more than max (${max}).` };
    }
    g.autoJoin = { channelId: ch.id, min, max };
    saveState();
    return { text: `autojoin ${ch.name} ${min}–${max}.` };
  }
  if (sub === 'mode') {
    const mode = String(opts.mode ?? '').toLowerCase();
    const c = cfg(channelId);
    if (mode === 'vibe') {
      if (!['chill', 'normal', 'chaotic'].includes(opts.level)) {
        return { text: 'usage: mode vibe chill|normal|chaotic' };
      }
      c.vibe = opts.level;
      saveState(); refresh();
      return { text: `vibe ${c.vibe} here.` };
    }
    if (!['interact', 'reply', 'react', 'autochat', 'off'].includes(mode)) {
      return { text: 'usage: mode interact|reply|react|autochat|vibe|off' };
    }
    applyMode(c, mode);
    saveState(); refresh();
    return {
      text: mode === 'off'
        ? 'all modes + interaction off here.' : `${mode} on.`
    };
  }
  return {
    text: 'usage: token list|remove|off|on|nuke|summon|chat|convo|react|autojoin|mode'
  };
}

// Run one owner command line from the dashboard as the owner, in
// the selected server/channel. Replies are captured (not posted);
// bot actions (convo/pack/say/voice) happen in that channel for
// real, exactly as if typed there.
async function dashRunCommand({ command, guildId = null,
  channelId = null, confirmed = false } = {}) {
  const line = String(command ?? '').trim();
  const parsed = parseCommand(line, config.prefix);
  if (!parsed) {
    return dashFail(`commands start with ${config.prefix} (e.g. ${config.prefix}doctor)`);
  }
  const secret = commandSecretProblem(line, config.prefix);
  if (secret) return dashFail(secret);
  if (isDangerousCommand(line, config.prefix) && confirmed !== true) {
    return dashFail(
      `confirm required: ${redactCommand(line)} is destructive`);
  }
  // Resolve context: picked channel > picked server's first text
  // channel > first approved server mother is in.
  let channel = channelId ? await dashChannel(channelId) : null;
  let guild = channel?.guild
    ?? (guildId ? mother.guilds.cache.get(String(guildId)) : null);
  if (!guild) {
    guild = [...mother.guilds.cache.values()]
      .find((g) => guildApproved(state, g.id))
      ?? [...mother.guilds.cache.values()][0] ?? null;
  }
  if (guild && (!channel || channel.guildId !== guild.id)) {
    channel = guild.systemChannel
      ?? [...guild.channels.cache.values()]
        .find((ch) => ch.isTextBased?.() && !ch.isThread?.())
      ?? null;
  }
  if (!guild || !channel?.isTextBased?.()) {
    return dashFail('no server text channel available — pick a server');
  }
  const member = guild.members.cache.get(String(config.ownerId)) ?? null;
  const ctx = {
    guildId: guild.id, channelId: channel.id, channel, guild,
    memberVoiceChannel: member?.voice?.channel ?? null
  };
  logEvent('dashboard-command', {
    detail: `${redactCommand(line).slice(0, 200)} (#${channel.name})`
  });
  try {
    if (parsed.name === 'token') {
      const [subRaw, ...rest] = parsed.rest;
      const sub = String(subRaw ?? 'list').toLowerCase();
      const mentionId = (re) => line.match(re)?.[1] ?? null;
      const voiceId = mentionId(/<#(\d{5,25})>/);
      const userId = mentionId(/<@!?(\d{5,25})>/);
      const nums = rest.filter((w) => /^\d+$/.test(w)).map(Number);
      const opts = {
        label: rest.find((w) => !/^[<#@]/.test(w)
          && !/^\d+$/.test(w)) ?? null,
        voiceChannel: voiceId ? await dashChannel(voiceId) : null,
        user: userId
          ? (await dashUser(guild.id, userId))?.user ?? null : null,
        turns: nums[0] ?? null,
        topic: sub === 'convo'
          ? rest.filter((w) => !/^\d+$/.test(w)).join(' ') || null
          : null,
        emoji: sub === 'react' ? rest[0] : null,
        count: sub === 'react' ? nums[0] ?? null : null,
        messageId: sub === 'react'
          ? rest.find((w) => /^\d{5,25}$/.test(w)) ?? null : null,
        min: sub === 'autojoin' ? nums[0] ?? null : null,
        max: sub === 'autojoin' ? nums[1] ?? null : null,
        mode: sub === 'mode' ? rest[0] : null,
        level: sub === 'mode' ? rest[1] : null
      };
      if (sub === 'chat') {
        opts.label = rest.find((w) => !/^[<#@]/.test(w)
          && !/^\d+$/.test(w)) ?? null;
      }
      const r = await runTokenCommand(sub, opts, ctx);
      return {
        ok: true,
        data: {
          command: redactCommand(line), output: r.text,
          server: guild.name, channel: channel.name
        }
      };
    }
    // Prefix command: fake owner message, captured replies.
    const outputs = [];
    const reactions = [];
    const Collection = discordBuilders.Collection;
    const users = new Collection();
    const members = new Collection();
    for (const m of line.matchAll(/<@!?(\d{5,25})>/g)) {
      const found = await dashUser(guild.id, m[1]).catch(() => null);
      if (found?.user) users.set(m[1], found.user);
      if (found?.member) members.set(m[1], found.member);
    }
    const fakeReply = async (payload) => {
      const text = payloadToText(payload);
      if (text) outputs.push(text);
      return {
        id: `dashboard-${Date.now()}`,
        edit: async (p) => { outputs.push(payloadToText(p)); },
        react: async () => {},
        delete: async () => {}
      };
    };
    const msg = {
      id: `dashboard-${Date.now()}`,
      content: line,
      author: {
        id: String(config.ownerId),
        username: ownerProfile?.username ?? 'owner', bot: false
      },
      member: member ?? {
        displayName: ownerProfile?.username ?? 'owner',
        voice: { channel: null },
        permissions: { has: () => true }
      },
      guild, guildId: guild.id,
      channel, channelId: channel.id,
      mentions: { users, members, channels: new Collection() },
      attachments: new Collection(),
      reply: fakeReply,
      react: async (emoji) => { reactions.push(String(emoji)); },
      delete: async () => {}
    };
    let stillRunning = false;
    const run = route(msg).catch((e) => {
      outputs.push(`error: ${redactTokens(e.message)}`);
    });
    await Promise.race([
      run,
      dashSleep(20_000).then(() => { stillRunning = true; })
    ]);
    const output = outputs.filter(Boolean).join('\n')
      || (reactions.length ? reactions.join(' ') : '')
      || (stillRunning
        ? `started in #${channel.name} — watch it there`
        : `done in #${channel.name}`);
    return {
      ok: true,
      data: {
        command: redactCommand(line),
        output: redactCommand(output).slice(0, 8000),
        server: guild.name, channel: channel.name, stillRunning
      }
    };
  } catch (e) {
    return dashFail(redactTokens(e.message).slice(0, 300));
  }
}

// Server migration (invite-DM campaign, no kicks): one runner
// shared by !migrate, /migrate and the dashboard Migration page.
const migrationRunner = createDiscordMigrationRunner({
  state, save: flushState, logEvent, botOwnerId: config.ownerId,
  mother, live, store
});
setMigrationRuntime(migrationRunner);
const migrationFail = (r) => (r?.ok
  ? { ok: true, data: r.data ?? r.job ?? r.config ?? {} }
  : dashFail(r?.error ?? 'migration failed'));

const dashboardActions = {
  // Full !quiet (minus VC-pack sessions, which live in commands.js;
  // text packs/games/convos/sessions all stop here). Off =
  // interact back on everywhere; systems stay off until re-enabled
  // individually, same contract as !quiet's undo note.
  quiet: ({ on = true } = {}) => {
    if (!on) {
      setInteractAll(true);
      refresh();
      return {
        ok: true,
        data: {
          quiet: false,
          note: 'interaction back on; systems silenced by quiet '
            + 'stay off until re-enabled'
        }
      };
    }
    const sessions = endAllSessions();
    const convos = stopAllConvos() + stopGames();
    const following = followers.size;
    followers.clear();
    for (const r of store.all()) {
      if (r.follow) store.update(r.id, { follow: false });
    }
    clearAllModes();
    const silenced = ['activity', 'events', 'converse', 'retention']
      .filter((k) => systemEnabled(state, k));
    for (const k of silenced) setSystemEnabled(state, k, false);
    if (state.automation) state.automation.autoMode = false;
    for (const gid of Object.keys(state.guilds ?? {})) {
      const act = guildActivity(state, gid);
      if (act?.events?.active) endEvent(act);
    }
    saveState();
    refresh();
    const inVoice = connections.size;
    for (const client of live.values()) leave(client, 'quiet');
    return {
      ok: true,
      data: { quiet: true, sessions, convos, following, silenced, inVoice }
    };
  },
  wakeAll: () => {
    wakeBots(store.all());
    return { ok: true, data: { woken: store.all().length } };
  },
  aiTest: async () => {
    const r = await testFreeAi(state);
    return r.ok ? { ok: true, data: r } : dashFail(r.error);
  },
  convo: async ({ channelId, topic = null, rounds = 6 } = {}) => {
    const { channel, error } = await dashTextChannel(channelId);
    if (error) return dashFail(error);
    if (isBusy(channel.id)) {
      return dashFail('a convo is already running there');
    }
    const cast = dashCast(channel.guildId, 2);
    if (cast.length < 2) {
      return dashFail('need two awake bots online (wake all first)');
    }
    const turns = clamp(Math.round(Number(rounds)) || 6, 1, 20);
    runConvo(channel, cast[0].rec, cast[1].rec, turns, {
      clients: live,
      topic: topic ? String(topic).slice(0, 200) : null
    }).catch((e) => log.warn('dashboard convo', e.message));
    return {
      ok: true,
      data: { started: true, bots: cast.map((e) => e.rec.label), turns }
    };
  },
  stopConvo: ({ channelId } = {}) => (stopConvo(String(channelId ?? ''))
    ? { ok: true, data: { stopped: true } }
    : dashFail('no convo running there')),
  // Voice channel = join the VC; text channel = wake the bot
  // (or any awake bot) and drop an arrival line there.
  summon: async ({ channelId, botId = null } = {}) => {
    const channel = await dashChannel(channelId);
    if (!channel?.guildId) return dashFail('unknown channel');
    let rec = botId ? store.byId(botId) : null;
    if (botId && !rec) return dashFail(`unknown bot ${botId}`);
    if (!rec) rec = dashCast(channel.guildId, 1)[0]?.rec ?? null;
    if (!rec) return dashFail('no awake bots online');
    const client = live.get(rec.id);
    if (!client) return dashFail(`${rec.label} is offline`);
    wakeBot(rec);
    if (channel.isVoiceBased?.()) {
      if (!voiceGate(state, channel.guildId, channel.id)
        && (isBlacklisted(state.guilds?.[channel.guildId]?.channelAccess,
          channel.id)
          || humansInVc(mother.guilds.cache.get(channel.guildId),
            channel.id) === 0)) {
        return dashFail('that vc is not on the allowlist');
      }
      adoptExternalTemp({ channelId: channel.id, guildId: channel.guildId });
      await join(client, channel.id, { summonedByOwner: true });
      if (rec.listener) attachEars(client, rec, channel.guildId);
      return { ok: true, data: { bot: rec.label, channel: channel.name } };
    }
    if (!channel.isTextBased?.()) return dashFail('unknown channel type');
    if (!textGate(state, channel.guildId, channel.id)) {
      return dashFail('channel is not on the allowlist (blacklisted?)');
    }
    const sent = await sendAsBot(client, rec, channel,
      'summoned. whats good', 'owner', { guildId: channel.guildId });
    return sent
      ? { ok: true, data: { bot: rec.label, channel: channel.name } }
      : dashFail(`${rec.label} could not send there`);
  },
  // --- dashboard voice control -----------------------------------
  // Pick bots explicitly, a group, or neither (= every army bot in
  // that server). Whitelist + voice allowlist/blacklist always
  // apply; scoped own bots only ever act in their home server.
  vcJoin: async ({ guildId, channelId, botIds = null, group = null } = {}) =>
    dashVcJoin({ guildId, channelId, botIds, group }),
  vcLeave: ({ guildId, botIds = null, group = null } = {}) => {
    const gate = dashVcGate(guildId);
    if (gate.error) return dashFail(gate.error);
    const targets = dashVcTargets(guildId, botIds, group);
    if (targets.error) return dashFail(targets.error);
    const left = [];
    for (const { rec, client } of targets.list) {
      if (!hasVoiceConnection(client, String(guildId))) continue;
      leave(client, 'dashboard-leave', String(guildId));
      left.push(rec.label);
    }
    logEvent('vc-leave', { detail: `${left.length} bot(s) left voice` });
    return { ok: true, data: { left } };
  },
  vcState: ({ guildId, botIds = null, group = null,
    muted = undefined, deafened = undefined } = {}) => {
    if (muted === undefined && deafened === undefined) {
      return dashFail('pick mute or deafen');
    }
    const gate = dashVcGate(guildId);
    if (gate.error) return dashFail(gate.error);
    const targets = dashVcTargets(guildId, botIds, group);
    if (targets.error) return dashFail(targets.error);
    const changed = [];
    for (const { rec, client } of targets.list) {
      if (!hasVoiceConnection(client, String(guildId))) continue;
      if (setVoiceState(client, { muted, deafened }, String(guildId))) {
        changed.push(rec.label);
      }
    }
    if (!changed.length) return dashFail('no picked bots are in voice there');
    return { ok: true, data: { changed, muted, deafened } };
  },
  vcSpeak: async ({ guildId, channelId, botId, text = null } = {}) => {
    const gate = dashVcGate(guildId, channelId);
    if (gate.error) return dashFail(gate.error);
    const rec = store.byId(botId);
    if (!rec) return dashFail(`unknown bot ${botId}`);
    const client = live.get(rec.id);
    if (!client) return dashFail(`${rec.label} is offline`);
    if (rec.scopeGuildId && rec.scopeGuildId !== String(guildId)) {
      return dashFail(`${rec.label} only acts in its home server`);
    }
    if (!client.guilds.cache.has(String(guildId))) {
      return dashFail(`${rec.label} is not in that server`);
    }
    wakeBot(rec);
    const stages = [];
    if (currentVoiceChannel(client, String(guildId)) !== String(channelId)) {
      await join(client, String(channelId), { summonedByOwner: true });
      stages.push('joined');
      if (rec.listener) attachEars(client, rec, String(guildId));
    } else stages.push('already-in-vc');
    // A persisted dashboard mute must not make the test silent.
    setVoiceState(client, { muted: false, deafened: false },
      String(guildId));
    const line = String(text ?? '').trim().slice(0, 200)
      || `yo, ${rec.displayName ?? rec.label} here. voice check`;
    // Await the real pipeline: tts fetched -> connection ready
    // -> playing -> finished. "Speaking" is only claimed when
    // audio actually played.
    const result = await speakTracked(client, line,
      voiceProfileForBot(rec),
      { priority: 'owner', channelId: String(channelId),
        guildId: String(guildId) });
    const trail = [...stages,
      ...result.stages.map((x) => x.detail
        ? `${x.stage} (${x.detail})` : x.stage)].join(' -> ');
    return result.ok
      ? { ok: true, data: { bot: rec.label, channel: gate.channel.name,
          stages: trail, ms: result.ms, stack: voiceStackSummary() } }
      : dashFail(`${rec.label} did not speak: ${result.error} [${trail}]`);
  },
  say: async ({ channelId, botId, text } = {}) => {
    const rec = store.byId(botId);
    if (!rec) return dashFail(`unknown bot ${botId}`);
    const client = live.get(rec.id);
    if (!client) return dashFail(`${rec.label} is offline`);
    const body = String(text ?? '').trim().slice(0, 500);
    if (!body) return dashFail('say text is empty');
    const { channel, error } = await dashTextChannel(channelId);
    if (error) return dashFail(error);
    wakeBot(rec);
    const sent = await sendAsBot(client, rec, channel, body, 'owner',
      { guildId: channel.guildId });
    return sent
      ? { ok: true, data: { bot: rec.label } }
      : dashFail(`${rec.label} could not send there`);
  },
  pack: async ({ channelId, userId } = {}) => {
    const { channel, error } = await dashTextChannel(channelId);
    if (error) return dashFail(error);
    const target = await dashUser(channel.guildId, userId);
    if (!target) return dashFail('unknown user');
    if (target.user.bot) return dashFail('pack is for people, not bots');
    const pool = [...live.entries()]
      .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
      .filter((e) => e.rec);
    if (!pool.length) return dashFail('no bots online to pack with');
    const person = state.people?.[`${channel.guildId}:${target.id}`];
    const run = startPack(pool, channel, {
      id: target.id, name: target.name,
      likes: (person?.likes ?? []).map((l) => l.value)
    }, 10, { wakeSleeping: true });
    // startPack settles fast on busy/cooldown/empty; a running
    // pack takes a while, so race a short window then report
    // started (the pack itself is stoppable by the target).
    const early = await Promise.race([
      run, dashSleep(1500).then(() => 'started')
    ]).catch((e) => `error: ${e.message}`);
    if (early === 'busy') return dashFail('a pack is already running there');
    if (early === 'cooldown') {
      return dashFail('that user is on pack cooldown, give it a minute');
    }
    if (early === 'empty' || early === 'disallowed') {
      return dashFail(`pack could not start (${early})`);
    }
    if (typeof early === 'string' && early.startsWith('error:')) {
      return dashFail(early);
    }
    return { ok: true, data: { started: true, target: target.name } };
  },
  userDebate: async ({ channelId, userId, topic = null } = {}) => {
    const { channel, error } = await dashTextChannel(channelId);
    if (error) return dashFail(error);
    const target = await dashUser(channel.guildId, userId);
    if (!target) return dashFail('unknown user');
    const cast = dashCast(channel.guildId, 2);
    if (cast.length < 2) return dashFail('need two awake bots online');
    const subject = String(topic ?? 'the group chat').slice(0, 120);
    const { lines } = debateLines(cast.map((e) => e.rec), subject,
      { botSocial: state.botSocial ?? {}, turns: 4 });
    lines[0] = {
      ...lines[0],
      text: `<@${target.id}> debate: ${subject}. pick a side, `
        + 'we already picked ours'
    };
    const sent = await dashSendLines(channel, cast, lines, 'debate');
    return sent
      ? { ok: true, data: { sent, topic: subject } }
      : dashFail('bots could not send there');
  },
  userHype: async ({ channelId, userId } = {}) => {
    const { channel, error } = await dashTextChannel(channelId);
    if (error) return dashFail(error);
    const target = await dashUser(channel.guildId, userId);
    if (!target) return dashFail('unknown user');
    const cast = dashCast(channel.guildId, 3);
    if (!cast.length) return dashFail('no awake bots online');
    const bank = [
      `${target.name} actually tuff rn, not gonna lie`,
      `nah ${target.name} been carrying chat lately`,
      `${target.name} w. thats it thats the message`,
      `chat sleeping on ${target.name} fr`
    ];
    const lines = cast.map((e, i) => ({
      label: e.rec.label, text: bank[i % bank.length]
    }));
    const sent = await dashSendLines(channel, cast, lines, 'hype');
    return sent
      ? { ok: true, data: { sent } }
      : dashFail('bots could not send there');
  },
  userCompliment: async ({ channelId, userId } = {}) => {
    const { channel, error } = await dashTextChannel(channelId);
    if (error) return dashFail(error);
    const target = await dashUser(channel.guildId, userId);
    if (!target) return dashFail('unknown user');
    const cast = dashCast(channel.guildId, 2);
    if (!cast.length) return dashFail('no awake bots online');
    const bank = [
      `${target.name} ur actually solid, dont let it go to ur head`,
      `lowkey ${target.name} is one of the good ones here`,
      `${target.name} got taste, ill give u that`
    ];
    const lines = cast.map((e, i) => ({
      label: e.rec.label, text: bank[i % bank.length]
    }));
    const sent = await dashSendLines(channel, cast, lines, 'compliment');
    return sent
      ? { ok: true, data: { sent } }
      : dashFail('bots could not send there');
  },
  backupNow: () => {
    const result = runBackup('owner');
    return result?.ok
      ? { ok: true, data: { id: result.id } }
      : dashFail(`backup failed (${result?.reason ?? 'error'})`);
  },
  // Dashboard is owner-auth + CSRF, which stands in for the
  // !backup confirm token. Restores raw bytes, then restarts the
  // process (in-memory state is stale after a restore) exactly
  // like the command path.
  restoreBackup: ({ id, backupId } = {}) => {
    id = id ?? backupId;
    if (!getBackup({ dataDir: config.dataDir, id })) {
      return dashFail(`no backup ${id}`);
    }
    flushState();
    const result = restoreBackup({
      dataDir: config.dataDir, id, confirmed: true,
      keep: state.backups?.keep ?? 10, unseal, logger: log
    });
    if (!result.ok) {
      return dashFail(`restore failed (${result.reason}`
        + `${result.errors ? `: ${result.errors.join(', ')}` : ''})`);
    }
    log.warn(`dashboard restored backup ${id} — restarting`);
    setTimeout(() => process.exit(1), 750).unref?.();
    return {
      ok: true,
      data: {
        id, restored: result.restored,
        safetyBackupId: result.safetyBackupId, restartRequired: true
      }
    };
  },
  alertsTest: async () => {
    const sent = await alertDispatcher.test();
    return sent.ok
      ? { ok: true, data: { sent: true } }
      : dashFail(`test alert failed (${sent.reason ?? 'send failed'})`);
  },
  alertsToggle: ({ on, enabled } = {}) => ({
    ok: true,
    data: {
      enabled: alertDispatcher.setEnabled((enabled ?? on) !== false)
    }
  }),
  renameBot: async ({ botId, name } = {}) => {
    const rec = store.byId(botId);
    if (!rec) return dashFail(`unknown bot ${botId}`);
    const plan = planRename(rec, store.all(), name);
    if (!plan.ok) return dashFail(plan.error);
    store.update(rec.id, {
      label: plan.label, displayName: plan.displayName,
      aliases: plan.aliases
    });
    const client = live.get(rec.id);
    let nick = 'bot offline — nickname applies when it comes online';
    if (client) {
      const results = await applyNickname(client, plan.displayName);
      nick = summarizeNickResults(results, plan.displayName)
        ?? 'bot is in no servers yet';
    }
    return {
      ok: true,
      data: { label: plan.label, displayName: plan.displayName, nick }
    };
  },
  pfpBot: async ({ botId, url } = {}) => {
    const rec = store.byId(botId);
    if (!rec) return dashFail(`unknown bot ${botId}`);
    const client = live.get(rec.id);
    if (!client) return dashFail(`${rec.label} is offline`);
    const checked = validateAvatarUrl(url);
    if (!checked.ok) return dashFail(checked.error);
    let image;
    try { image = await fetchAvatarImage(checked.url); }
    catch (e) { return dashFail(e.message); }
    if (!rec.originalAvatarCaptured) {
      store.update(rec.id, {
        originalAvatarUrl: client.user.avatarURL({ size: 1024 }) ?? null,
        originalAvatarCaptured: true
      });
    }
    try {
      await client.user.setAvatar(image.buffer);
    } catch (e) {
      return dashFail(formatAvatarError(e));
    }
    store.update(rec.id, { customAvatarUrl: checked.url });
    return { ok: true, data: { bot: rec.label } };
  },
  // Token is never echoed back or logged, including in errors.
  addBot: dashAddBot,
  tokenBulk: async ({ tokens } = {}) => {
    const raw = String(tokens ?? '').split(/[\s,|]+/)
      .map((t) => t.trim()).filter(Boolean);
    if (!raw.length) return dashFail('no tokens given');
    const ok = [], bad = [];
    for (const token of raw.slice(0, config.maxBots)) {
      const r = await dashAddBot({ token });
      if (r.ok) ok.push(`${r.data.bot.label} → ${r.data.bot.username}`);
      else bad.push(r.error);
      await dashSleep(1200);
    }
    if (raw.length > config.maxBots) {
      bad.push(`bulk capped at ${config.maxBots} tokens`);
    }
    logEvent('dashboard-command', { detail: 'token bulk (redacted)' });
    return {
      ok: ok.length > 0,
      ...(ok.length
        ? { data: { output: `online: ${ok.join(', ')}${bad.length ? `\nfailed: ${bad.join(' | ')}` : ''}` } }
        : { error: bad.join(' | ') || 'no bot came online' })
    };
  },
  runCommand: dashRunCommand,
  removeBot: ({ botId } = {}) => {
    const rec = store.byId(botId);
    if (!rec) return dashFail(`unknown bot ${botId}`);
    kill(rec);
    store.remove(rec.id);
    return { ok: true, data: { removed: rec.label } };
  },
  takeoverStart: async ({ botId, channelId } = {}) => {
    const r = await takeoverResolve(botId, channelId);
    if (r.error) return dashFail(r.error);
    wakeBot(r.rec);
    const session = takeovers.start({
      botId: r.rec.id, channelId: r.channel.id,
      guildId: r.channel.guildId
    });
    takeoverAudit('takeover-start', r.rec, r.channel,
      r.blacklisted ? '(blacklisted channel, owner override)' : '');
    return {
      ok: true,
      data: {
        active: true, bot: r.rec.label, channel: r.channel.name,
        blacklisted: r.blacklisted, expiresAt: session.expiresAt
      }
    };
  },
  takeoverRelease: async ({ botId, channelId } = {}) => {
    const rec = store.byId(botId);
    const released = takeovers.release(botId, channelId);
    if (rec) {
      logEvent('takeover-release', { bot: rec.label,
        detail: released ? 'released by owner' : 'was not active' });
    }
    return { ok: true, data: { active: false, released } };
  },
  takeoverFeed: async ({ botId, channelId } = {}) => {
    const r = await takeoverResolve(botId, channelId);
    if (r.error) return dashFail(r.error);
    // Polling the feed counts as activity: expiry only bites
    // when the owner actually walks away.
    takeovers.touch(r.rec.id, r.channel.id);
    const fetched = await r.channel.messages.fetch({ limit: 50 })
      .catch(() => null);
    if (!fetched) return dashFail('could not read that channel history');
    const messages = [...fetched.values()]
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => shapeFeedMessage(m,
        { botDiscordId: r.client.user?.id }))
      .filter(Boolean);
    const session = takeovers.get(r.rec.id, r.channel.id);
    return {
      ok: true,
      data: {
        botId: r.rec.id, channelId: r.channel.id,
        channelName: r.channel.name, guildId: r.channel.guildId,
        guildName: r.channel.guild?.name ?? null,
        blacklisted: r.blacklisted,
        active: Boolean(session),
        expiresAt: session?.expiresAt ?? null,
        messages
      }
    };
  },
  takeoverSend: async ({ botId, channelId, text, replyToId } = {}) => {
    const r = await takeoverResolve(botId, channelId);
    if (r.error) return dashFail(r.error);
    if (!takeovers.isActive(r.rec.id, r.channel.id)) {
      return dashFail('takeover is not active (expired?) — start it again');
    }
    const valid = validateTakeoverText(text);
    if (!valid.ok) return dashFail(valid.error);
    const limitKey = `${r.rec.id}:${r.channel.id}`;
    // People pings: 10/min per bot+channel (reply ping counts).
    const pingCount = valid.userIds.length + (replyToId ? 1 : 0);
    if (!takeoverPingLimiter.allowN(limitKey, pingCount)) {
      const wait = Math.ceil(
        takeoverPingLimiter.retryAfterMs(limitKey) / 1000);
      return dashFail(
        `ping rate limit (${TAKEOVER_PING_LIMIT}/min) — try again in ${wait}s`);
    }
    if (!takeoverSendLimiter.allow(limitKey)) {
      const wait = Math.ceil(
        takeoverSendLimiter.retryAfterMs(limitKey) / 1000);
      return dashFail(`slow down — try again in ${wait}s`);
    }
    let sent;
    try {
      sent = await r.channel.send({
        content: valid.content,
        ...(replyToId ? {
          reply: { messageReference: String(replyToId),
            failIfNotExists: false }
        } : {}),
        allowedMentions: {
          users: valid.userIds, roles: [], repliedUser: Boolean(replyToId)
        }
      });
    } catch (e) {
      return dashFail(`send failed: ${e.message}`.slice(0, 200));
    }
    takeovers.noteSend(r.rec.id, r.channel.id);
    takeoverAudit('takeover-send', r.rec, r.channel,
      `${valid.content.slice(0, 300)}`
      + (valid.userIds.length
        ? ` [pings: ${valid.userIds.join(', ')}]` : '')
      + (valid.neutralized ? ' [role/everyone neutralized]' : ''));
    return {
      ok: true,
      data: {
        sent: true, messageId: sent.id, bot: r.rec.label,
        blacklisted: r.blacklisted,
        neutralized: valid.neutralized,
        pingedUserIds: valid.userIds,
        message: shapeFeedMessage(sent,
          { botDiscordId: r.client.user?.id })
      }
    };
  },
  takeoverTyping: async ({ botId, channelId } = {}) => {
    const r = await takeoverResolve(botId, channelId);
    if (r.error) return dashFail(r.error);
    if (!takeovers.isActive(r.rec.id, r.channel.id)) {
      return { ok: true, data: { typing: false, active: false } };
    }
    takeovers.touch(r.rec.id, r.channel.id);
    const key = `${r.rec.id}:${r.channel.id}`;
    const last = takeoverTypingAt.get(key) ?? 0;
    if (Date.now() - last < 5000) {
      return { ok: true, data: { typing: true, throttled: true } };
    }
    takeoverTypingAt.set(key, Date.now());
    await r.channel.sendTyping().catch(() => {});
    return { ok: true, data: { typing: true } };
  },
  takeoverReact: async ({ botId, channelId, messageId, emoji } = {}) => {
    const r = await takeoverResolve(botId, channelId);
    if (r.error) return dashFail(r.error);
    if (!takeovers.isActive(r.rec.id, r.channel.id)) {
      return dashFail('takeover is not active (expired?) — start it again');
    }
    const msg = await r.channel.messages.fetch(String(messageId))
      .catch(() => null);
    if (!msg) return dashFail('message not found (deleted?)');
    try {
      await msg.react(emoji);
    } catch (e) {
      return dashFail(`react failed: ${e.message}`.slice(0, 200));
    }
    takeovers.touch(r.rec.id, r.channel.id);
    takeoverAudit('takeover-react', r.rec, r.channel, emoji);
    return { ok: true, data: { reacted: true, emoji } };
  },
  takeoverDelete: async ({ botId, channelId, messageId } = {}) => {
    const r = await takeoverResolve(botId, channelId);
    if (r.error) return dashFail(r.error);
    if (!takeovers.isActive(r.rec.id, r.channel.id)) {
      return dashFail('takeover is not active (expired?) — start it again');
    }
    const msg = await r.channel.messages.fetch(String(messageId))
      .catch(() => null);
    if (!msg) return dashFail('message not found (already deleted?)');
    if (String(msg.author?.id) !== String(r.client.user?.id)) {
      return dashFail('can only delete this bot\'s own messages');
    }
    try {
      await msg.delete();
    } catch (e) {
      return dashFail(`delete failed: ${e.message}`.slice(0, 200));
    }
    takeovers.touch(r.rec.id, r.channel.id);
    takeoverAudit('takeover-delete', r.rec, r.channel,
      `len=${String(msg.content ?? '').length}`);
    return { ok: true, data: { deleted: true, messageId: String(messageId) } };
  },
  // Compose @/# autocomplete. Bounded picker data only: cached
  // guild members (plus a Discord member search when the cache is
  // thin), recent talkers first, text channels for # mentions.
  mentionSearch: async ({ guildId = null, channelId = null,
    query = '' } = {}) => {
    let guild = guildId
      ? mother.guilds.cache.get(String(guildId)) : null;
    if (channelId) {
      const channel = await dashChannel(channelId);
      if (channel?.guildId) {
        guild = mother.guilds.cache.get(channel.guildId) ?? guild;
        guildId = channel.guildId;
      }
    }
    if (!guild) return dashFail('pick a server channel first');
    const q = String(query ?? '').trim().replace(/^[@#]/, '').slice(0, 64);
    // Recent talkers (this channel first, then the guild) from the
    // live buffer mother already maintains.
    const recentRows = [
      ...liveBuffer.list({ guildId: guild.id, channelId, limit: 250 }),
      ...liveBuffer.list({ guildId: guild.id, limit: 250 })
    ].reverse();
    const recentIds = [];
    const recentMembers = [];
    for (const row of recentRows) {
      if (!row.authorId || row.bot || recentIds.includes(row.authorId)) {
        continue;
      }
      recentIds.push(row.authorId);
      recentMembers.push({
        id: row.authorId, displayName: row.authorName,
        avatarUrl: row.avatarUrl, user: { bot: false }
      });
      if (recentIds.length >= 50) break;
    }
    let members = [...guild.members.cache.values()];
    if (q && members.length < 25 && guild.members.search) {
      const searched = await guild.members.search(
        { query: q, limit: 25 }).catch(() => null);
      if (searched?.size) {
        const seen = new Set(members.map((m) => m.id));
        for (const m of searched.values()) {
          if (!seen.has(m.id)) members.push(m);
        }
      }
    }
    // Recent talkers who are not in the member cache still pick.
    const cachedIds = new Set(members.map((m) => String(m.id)));
    for (const row of recentMembers) {
      if (!cachedIds.has(row.id)) members.push(row);
    }
    const channels = [...guild.channels.cache.values()]
      .filter((c) => c.isTextBased?.()
        && c.type !== ChannelType.GuildCategory)
      .map((c) => ({
        id: c.id, name: c.name,
        type: c.type === ChannelType.GuildVoice ? 'voice'
          : c.type === ChannelType.GuildStageVoice ? 'stage'
          : [ChannelType.PublicThread, ChannelType.PrivateThread,
            ChannelType.AnnouncementThread].includes(c.type)
            ? 'thread' : 'text',
        parentName: c.parent?.name ?? null,
        guildId: guild.id, guildName: guild.name,
        blacklisted: liveBlacklisted(guild.id, c.id)
      }));
    return {
      ok: true,
      data: {
        guildId: guild.id,
        channelId: channelId ? String(channelId) : null,
        query: q,
        members: searchMentionMembers(
          members.map((m) => shapeMentionMember(m)).filter(Boolean),
          { query: q, recentIds }),
        channels: searchMentionChannels(channels, { query: q })
      }
    };
  },
  liveFeed: async ({ guildId = null, channelId = null } = {}) => {
    let blacklisted = false;
    if (channelId) {
      const channel = await dashChannel(channelId);
      if (!channel?.guildId || !channel.isTextBased?.()) {
        return dashFail('that is not a server text channel');
      }
      guildId = channel.guildId;
      blacklisted = liveBlacklisted(guildId, channel.id);
      if (blacklisted) liveBuffer.purgeChannel(channel.id);
      else await seedLiveChannel(channel);
    } else {
      // Combined view: seed a bounded set of text channels so
      // first open shows recent chat, not an empty stream.
      const guilds = guildId
        ? [mother.guilds.cache.get(String(guildId))].filter(Boolean)
        : [...mother.guilds.cache.values()].slice(0, 10);
      const chans = guilds.flatMap((g) =>
        [...g.channels.cache.values()]
          .filter((c) => c.isTextBased?.() && c.messages?.fetch
            && !liveBlacklisted(g.id, c.id))
          .slice(0, 12));
      await Promise.all(chans.slice(0, 24).map(seedLiveChannel));
    }
    return {
      ok: true,
      data: {
        guildId: guildId ? String(guildId) : null,
        channelId: channelId ? String(channelId) : null,
        blacklisted,
        generatedAt: new Date().toISOString(),
        channels: liveBuffer.activity({ guildId }),
        messages: blacklisted ? []
          : liveBuffer.list({ guildId, channelId, limit: 250 })
      }
    };
  },
  // Migration page: dashboard is bot-owner-only; the runner
  // still verifies bot-owner/guild-owner authorization.
  migrationSetInvite: async ({ guildId, invite } = {}) =>
    migrationFail(await migrationRunner.setInvite({
      requesterId: config.ownerId, guildId, invite
    })),
  migrationSetMessage: async ({ guildId, message } = {}) =>
    migrationFail(await migrationRunner.setMessage({
      requesterId: config.ownerId, guildId, message
    })),
  migrationPreview: async ({ guildId, invite, message } = {}) =>
    migrationFail(await migrationRunner.preview({
      requesterId: config.ownerId, oldGuildId: guildId,
      invite: invite ?? null, message: message ?? null
    })),
  migrationStart: async ({ guildId, invite, message,
    dryRun, confirmName } = {}) => {
    const result = await migrationRunner.createJob({
      requesterId: config.ownerId, oldGuildId: guildId,
      invite: invite ?? null, message: message ?? null,
      dryRun: dryRun !== false, confirmName: confirmName ?? null
    });
    if (!result.ok) return dashFail(result.error);
    if (dryRun === false) migrationRunner.start(result.jobId);
    return { ok: true, data: result.job };
  },
  migrationPause: ({ jobId } = {}) => migrationFail(
    migrationRunner.control(jobId, 'pause',
      { by: config.ownerId })),
  migrationResume: ({ jobId } = {}) => migrationFail(
    migrationRunner.control(jobId, 'resume',
      { by: config.ownerId })),
  migrationStop: ({ jobId } = {}) => migrationFail(
    migrationRunner.control(jobId, 'stop',
      { by: config.ownerId })),
  migrationStatus: ({ jobId } = {}) => ({
    ok: true,
    data: migrationRunner.status(jobId ?? null)
  }),
  migrationApproveTarget: async ({ jobId, guildId } = {}) => {
    const result = migrationRunner.approveTarget(jobId, guildId, {
      requesterId: config.ownerId,
      guildName: mother.guilds.cache.get(String(guildId))?.name
        ?? null
    });
    if (!result.ok) return dashFail(result.error);
    const guild = mother.guilds.cache.get(String(guildId));
    if (guild) {
      promptGuildOwner(guild, { status: 'approved' })
        .catch(() => {});
    }
    return { ok: true, data: result.job };
  },
  onForgetUser: (userId) => {
    forgetBrainUser({ userId, allGuilds: true, state });
    liveBuffer.removeAuthor(userId);
  }
};

// Dashboard vs health port: with DASHBOARD_TOKEN set (min 12
// chars) the dashboard owns PORT and serves /health itself, so
// Railway's healthcheck still passes with one server. A distinct
// DASHBOARD_PORT runs both (local dev). No token = health only.
const dashboardAdapter = createDashboardAdapter({
  state,
  store,
  liveIds: () => new Set(live.keys()),
  asleepIds: () => new Set(
    [...sleepStates([...live.keys()]
      .map((id) => store.byId(id)).filter(Boolean)).values()]
      .filter((x) => x.asleep).map((x) => x.bot.id)),
  inVoice: () => connections.size,
  // Dashboard directory: mother's guild/channel caches, channels
  // in Discord position order. Caps mirror the adapter's.
  directory: () => {
    const rows = [...mother.guilds.cache.values()].slice(0, 50)
    .map((guild) => ({
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL({ size: 128 }) ?? null,
      memberCount: guild.memberCount ?? null,
      ownerId: guild.ownerId ?? null,
      ownerName: guild.members.cache.get(guild.ownerId)?.displayName
        ?? guild.members.cache.get(guild.ownerId)?.user?.username ?? null,
      motherPresent: true,
      botsPresent: [...live.entries()]
        .filter(([, client]) => client.guilds.cache.has(guild.id))
        .map(([id]) => store.byId(id)?.displayName
          ?? store.byId(id)?.label ?? id),
      botIdsPresent: [...live.entries()]
        .filter(([, client]) => client.guilds.cache.has(guild.id))
        .map(([id]) => id),
      channels: [...guild.channels.cache.values()]
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .slice(0, 500)
        .map((ch) => ({
          id: ch.id,
          name: ch.name,
          type: ch.type === ChannelType.GuildVoice ? 'voice'
            : ch.type === ChannelType.GuildStageVoice ? 'stage'
            : ch.type === ChannelType.GuildCategory ? 'category'
            : [ChannelType.PublicThread, ChannelType.PrivateThread,
              ChannelType.AnnouncementThread].includes(ch.type)
              ? 'thread' : 'text',
          parentName: ch.parent?.name ?? null,
          voiceMembers: (ch.isVoiceBased?.()
            ? [...(ch.members?.values() ?? [])] : []).slice(0, 100)
            .map((m) => ({
              id: m.id,
              name: m.displayName ?? m.user?.username ?? 'someone',
              avatarUrl: m.displayAvatarURL?.({ size: 64 }) ?? null,
              bot: Boolean(m.user?.bot),
              selfMute: Boolean(m.voice?.selfMute),
              selfDeaf: Boolean(m.voice?.selfDeaf),
              serverMute: Boolean(m.voice?.serverMute),
              serverDeaf: Boolean(m.voice?.serverDeaf)
            }))
        })),
      // Cached non-bot members (names/avatar for Users page +
      // compose mention picker). Cache may be partial until
      // members are seen; cap 200.
      users: [...guild.members.cache.values()]
        .filter((m) => !m.user?.bot)
        .slice(0, 200)
        .map((m) => ({
          id: m.id,
          name: m.displayName ?? m.user.username,
          displayName: m.displayName ?? m.user.username,
          nickname: m.nickname ?? null,
          username: m.user.username ?? null,
          globalName: m.user.globalName ?? null,
          avatarUrl: m.displayAvatarURL?.({ size: 128 })
            ?? m.user.displayAvatarURL?.({ size: 128 }) ?? null
        }))
    }));
    // Army-only guilds (mother not invited there): presence rows
    // for the Servers page; no channels/users directory.
    const seen = new Set(rows.map((r) => r.id));
    for (const client of live.values()) {
      for (const guild of client.guilds.cache.values()) {
        if (seen.has(guild.id) || rows.length >= 50) continue;
        seen.add(guild.id);
        rows.push({
          id: guild.id, name: guild.name,
          iconUrl: guild.iconURL({ size: 128 }) ?? null,
          memberCount: guild.memberCount ?? null,
          ownerId: guild.ownerId ?? null, ownerName: null,
          motherPresent: false,
          botsPresent: [...live.entries()]
            .filter(([, c]) => c.guilds.cache.has(guild.id))
            .map(([id]) => store.byId(id)?.displayName
              ?? store.byId(id)?.label ?? id),
          botIdsPresent: [...live.entries()]
            .filter(([, c]) => c.guilds.cache.has(guild.id))
            .map(([id]) => id),
          channels: [], users: []
        });
      }
    }
    return rows;
  },
  listBackups: () => listBackups({ dataDir: config.dataDir }),
  aiStatus: () => ({ status: aiStackStatus() }),
  // Per-server AI key status for the dashboard AI page: booleans
  // only (guildKeys.allStatus never carries a key value).
  guildKeysStatus: () => guildKeys.allStatus(),
  takeoverSessions: () => takeovers.list(),
  motherInfo: () => ({
    clientId: mother.user?.id ?? null,
    name: mother.user?.globalName ?? mother.user?.username ?? 'mother',
    username: mother.user?.username ?? null,
    avatarUrl: mother.user?.displayAvatarURL({ size: 128 }) ?? null,
    online: Boolean(mother.user)
  }),
  ownerInfo: () => ownerProfile,
  actions: dashboardActions,
  botAvatar: (rec) => live.get(rec.id)?.user
    ?.displayAvatarURL({ size: 128 }) ?? rec.customAvatarUrl ?? null,
  inVoiceIds: () => new Set([...live.entries()]
    .filter(([, client]) => hasVoiceConnection(client))
    .map(([id]) => id)),
  // Every guild slot the bot holds (multi-server occupants).
  voiceStateOf: (rec) => {
    const client = live.get(rec.id);
    const slots = voiceSlotsOf(client);
    if (!slots.length) return null;
    const states = slots.map((slot) => ({
      channelId: slot.channelId,
      guildId: slot.guildId,
      ...voiceStateOf(client, slot.guildId)
    }));
    return { ...states[0], states };
  },
  logs: recentLogs,
  save: saveState,
  refresh: () => { refresh(); enforceVoiceAllowlist(); },
  setPresenceEnabled,
  setSleepEnabled,
  setScheduleForceOff,
  setBotSchedule,
  onBotPatch: async (rec, entry) => {
    if (entry.enabled === false && live.has(rec.id)) kill(rec);
    else if (entry.enabled === true && !live.has(rec.id)) {
      await spawn(rec).catch((e) => log.warn('dashboard spawn', e.message));
    }
    if (entry.listener !== undefined) {
      const client = live.get(rec.id);
      if (client) {
        if (!entry.listener) detachEars(client);
        else if (hasVoiceConnection(client)) attachEars(client, rec);
      }
    }
  }
});
const dashboardToken = String(process.env.DASHBOARD_TOKEN ?? '').trim();
let dashboard = null;
let health = null;
if (dashboardToken && dashboardToken.length >= 12) {
  dashboard = startDashboard({
    env: { ...process.env, PORT: process.env.PORT ?? String(config.port) },
    adapter: dashboardAdapter,
    logger: log
  });
  const dashPort = Number.parseInt(
    process.env.DASHBOARD_PORT ?? process.env.PORT ?? config.port, 10);
  if (dashPort !== config.port) health = startHealth();
  else log.info(`dashboard owns :${config.port} (serves /health)`);
} else {
  if (dashboardToken) {
    log.warn('dashboard off: DASHBOARD_TOKEN is too short (min 12 chars)');
  } else log.info('dashboard off (set DASHBOARD_TOKEN to enable)');
  health = startHealth();
}

// Rotating state backups: one on boot (after recovery), then a
// due-check every BACKUP_INTERVAL_MS (6h). Failures alert owner.
function runBackup(source) {
  try {
    flushState();
    const result = createBackup({
      dataDir: config.dataDir,
      keep: state.backups?.keep ?? 10,
      logger: log
    });
    if (result.ok) {
      markBackupDone(state, { id: result.id });
      flushState();
      alertDispatcher.resolve('backup-failed', source);
      log.info(`backup ${result.id} (${source})`);
    } else {
      log.warn(`backup failed (${source}): ${result.reason}`);
      alertDispatcher.raise({
        kind: 'backup-failed', subject: source, detail: result.reason
      }).catch(() => {});
    }
    return result;
  } catch (e) {
    log.warn('backup', e.message);
    alertDispatcher.raise({
      kind: 'backup-failed', subject: source, detail: e.message
    }).catch(() => {});
    return { ok: false, reason: 'error' };
  }
}
const digestTimer = setInterval(() => {
  alertDispatcher.flushDigest().catch(() => {});
}, 2 * 60_000);
digestTimer.unref?.();
const backupTimer = setInterval(() => {
  if (backupDue(state)) runBackup('auto');
}, BACKUP_INTERVAL_MS);
backupTimer.unref?.();

// Mother-side Discord identity refresh for army bots. Mother has
// GuildMembers even when an army app does not (intent tier >= 1),
// so her member/user events are the reliable path for nickname /
// username / global-name changes to reach the store — that is
// what lets wake matching answer to the real Discord name ("Xo")
// with no !rename. Matches store records by discordId; unknown
// users (humans, other bots) are ignored. Never throws.
function refreshArmyIdentity({ guildId = null, member = null, user = null } = {}) {
  try {
    const discordId = member?.id ?? member?.user?.id ?? user?.id ?? null;
    const rec = store.byDiscordId(discordId);
    if (!rec) return null;
    return refreshBotIdentity(live.get(rec.id) ?? null, rec,
      { guildId, member, user });
  } catch (e) {
    log.warn('identity', e.message);
    return null;
  }
}

// Ready sweep: capture identity/nicknames for every army bot
// mother can see, including offline ones (their wake names are
// then correct the moment they spawn). Only-if-changed writes.
function sweepArmyIdentity() {
  for (const guild of mother.guilds.cache.values()) {
    for (const rec of store.all()) {
      if (!rec.discordId) continue;
      const member = guild.members.cache.get(rec.discordId);
      if (member) {
        refreshArmyIdentity({ guildId: guild.id, member });
      }
    }
  }
}

const validEmoji = (emoji) =>
  /^<a?:\w{2,32}:\d{5,}>$/.test(emoji)
  || (emoji.length <= 16 && /\p{Extended_Pictographic}/u.test(emoji));

mother.once(Events.ClientReady, async () => {
  // Persisted speaking-engine choice (dashboard / !voice engine)
  // wins over the TTS_ENGINE env seed.
  if (state.voiceEngine) setSpeakEngineMode(state.voiceEngine);
  if (state.voiceQuality) setSpeakQuality(state.voiceQuality);
  log.info(`mother online as ${mother.user.tag}`);
  log.info('voice-stack', voiceStackSummary());
  log.info('voice-deps', voiceDependencyReport().replace(/\n/g, ' | '));

  const cmd = new SlashCommandBuilder().setName('token').setDescription('Manage the bot pool')
    .addSubcommand((s) => s.setName('add').setDescription('Add a token and bring it online')
      .addStringOption((o) => o.setName('token').setDescription('Bot token').setRequired(true))
      .addStringOption((o) => o.setName('label').setDescription('Name')))
    .addSubcommand((s) => s.setName('bulk').setDescription('Paste many tokens')
      .addStringOption((o) => o.setName('tokens').setDescription('tokens').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Show the pool'))
    .addSubcommand((s) => s.setName('remove').setDescription('Delete a bot')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('off').setDescription('Take a bot offline')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('on').setDescription('Bring a stored bot back')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('nuke').setDescription('Disconnect everything'))
    .addSubcommand((s) => s.setName('summon').setDescription('Pull one bot to your channel')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('chat').setDescription('Pin a bot to a person here')
      .addUserOption((o) => o.setName('user').setDescription('Who to talk to').setRequired(true))
      .addStringOption((o) => o.setName('label').setDescription('Specific bot'))
      .addIntegerOption((o) => o.setName('turns').setDescription('Turn budget, default 12')))
    .addSubcommand((s) => s.setName('convo').setDescription('Bots talk to each other in chat')
      .addIntegerOption((o) => o.setName('turns').setDescription('Default 6, max 20'))
      .addStringOption((o) => o.setName('topic').setDescription('What they talk about')))
    .addSubcommand((s) => s.setName('react').setDescription('Bots react to a message')
      .addStringOption((o) => o.setName('emoji').setDescription('Emoji').setRequired(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many bots, default 6'))
      .addStringOption((o) => o.setName('message_id')
        .setDescription('Message to react to (default: latest in channel)')))
    .addSubcommand((s) => s.setName('autojoin').setDescription('Bots wander into a channel on their own')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel, omit to turn off')
        .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addIntegerOption((o) => o.setName('min').setDescription('Minimum bots, default 3'))
      .addIntegerOption((o) => o.setName('max').setDescription('Maximum bots, default 8')))
    .addSubcommandGroup((g) => g.setName('mode').setDescription('Channel behavior')
      .addSubcommand((s) => s.setName('interact').setDescription('People can wake/mention/reply to bots here'))
      .addSubcommand((s) => s.setName('reply').setDescription('Bots chime in on people here (ambient)'))
      .addSubcommand((s) => s.setName('react').setDescription('Bots react to people here'))
      .addSubcommand((s) => s.setName('autochat').setDescription('Bots talk to each other here'))
      .addSubcommand((s) => s.setName('vibe').setDescription('Channel energy: chill, normal, or chaotic')
        .addStringOption((o) => o.setName('level').setDescription('Energy level').setRequired(true)
          .addChoices(
            { name: 'chill', value: 'chill' },
            { name: 'normal', value: 'normal' },
            { name: 'chaotic', value: 'chaotic' })))
      .addSubcommand((s) => s.setName('off').setDescription('All modes + interaction off here')));

  const configCmd = new SlashCommandBuilder()
    .setName('config')
    .setDescription('Army config panel: chat, voice, presence, automation, groups, presets')
    .addStringOption((o) => o.setName('page').setDescription('Open a category')
      .addChoices(
        ...['chat', 'voice', 'presence', 'welcome', 'pack', 'automation',
          'groups', 'presets', 'pool', 'channels', 'personality',
          'activity', 'progression', 'systems']
          .map((name) => ({ name, value: name }))));
  // Server-owner surface: /setup + /aikey (guild owner/admin or
  // bot owner; gate in commands.js, replies ephemeral). /aikey
  // bare = instructions; set opens the private key modal — keys
  // never travel through plain chat or slash options.
  const setupCmd = new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Server setup steps (server owner/admin)')
    .addStringOption((o) => o.setName('prompt')
      .setDescription('One-time welcome DM to the server owner')
      .addChoices(
        { name: 'off', value: 'off' },
        { name: 'on', value: 'on' }));
  const aikeyCmd = new SlashCommandBuilder()
    .setName('aikey')
    .setDescription('Free AI key for advanced speak (server owner/admin)')
    .addStringOption((o) => o.setName('action')
      .setDescription('What to do (omit for instructions)')
      .addChoices(
        { name: 'set', value: 'set' },
        { name: 'status', value: 'status' },
        { name: 'test', value: 'test' },
        { name: 'remove', value: 'remove' }))
    .addStringOption((o) => o.setName('provider')
      .setDescription('Key provider')
      .addChoices(
        { name: 'groq', value: 'groq' },
        { name: 'gemini', value: 'gemini' }));
  const mybotCmd = new SlashCommandBuilder()
    .setName('mybot')
    .setDescription('Add your own bot to this server (server owner/admin)')
    .addStringOption((o) => o.setName('action')
      .setDescription('What to do (omit for instructions)')
      .addChoices(
        { name: 'add', value: 'add' },
        { name: 'list', value: 'list' },
        { name: 'remove', value: 'remove' }))
    .addStringOption((o) => o.setName('label')
      .setDescription('Bot name (for remove)'));
  const migrateCmd = new SlashCommandBuilder()
    .setName('migrate')
    .setDescription(
      'Invite-DM campaign for this server (server owner only)')
    .addSubcommand((s) => s.setName('setinvite')
      .setDescription('Set the new server invite')
      .addStringOption((o) => o.setName('invite')
        .setDescription('discord.gg/... invite link')
        .setRequired(true)))
    .addSubcommand((s) => s.setName('setmessage')
      .setDescription('Set the invite DM message')
      .addStringOption((o) => o.setName('message')
        .setDescription('DM text; invite auto-appended')
        .setRequired(true).setMaxLength(1800)))
    .addSubcommand((s) => s.setName('preview')
      .setDescription('Preview members, DM text and ETA'))
    .addSubcommand((s) => s.setName('dry-run')
      .setDescription('Dry run: who would be DMed, sends nothing'))
    .addSubcommand((s) => s.setName('startdm')
      .setDescription('DM every human the new invite (no kicks)')
      .addStringOption((o) => o.setName('confirm')
        .setDescription('Type this server name exactly to send')
        .setMaxLength(100)))
    .addSubcommand((s) => s.setName('stopdm')
      .setDescription('Stop the campaign now'))
    .addSubcommand((s) => s.setName('status')
      .setDescription('Progress bar and ETA'))
    .addSubcommand((s) => s.setName('bots')
      .setDescription('Worker bots in this server'))
    .addSubcommand((s) => s.setName('log')
      .setDescription('DM log')
      .addStringOption((o) => o.setName('filter')
        .setDescription('Only show one outcome')
        .addChoices(
          { name: 'sent', value: 'sent' },
          { name: 'skipped', value: 'skipped' },
          { name: 'failed', value: 'failed' })))
    .addSubcommand((s) => s.setName('addbot')
      .setDescription('How to add worker bots'))
    .addSubcommand((s) => s.setName('help')
      .setDescription('Migration commands'));
  ensureV3State(state, { now: Date.now() });
  await mother.application.commands.set([
    cmd.toJSON(), configCmd.toJSON(),
    setupCmd.toJSON(), aikeyCmd.toJSON(), mybotCmd.toJSON(),
    migrateCmd.toJSON()
  ]);
  store.importBootstrap(config.bootstrap);
  registerArmyBotIds([mother.user.id]); // ears never transcribe mother
  await spawnAll();
  sweepArmyIdentity(); // real Discord names/nicknames into the store
  // Access flow + server whitelist: mother client id for invite
  // buttons, owner profile for embeds, then migration/sweep —
  // guilds already joined are approved (first boot), unknown
  // guilds register pending. Hourly sweep covers auto-leave.
  setAccessRuntime({
    motherClientId: mother.user.id, ownerId: config.ownerId,
    imageUrl: config.accessEmbedImage,
    serverInviteUrl: config.accessServerInvite
  });
  await refreshOwnerProfile().catch(() => {});
  await whitelistSweep();
  const recoveredMigrations = recoverMigrations(state);
  if (recoveredMigrations) {
    flushState();
    log.info(`migration: ${recoveredMigrations} campaign(s) `
      + 'paused after restart — resume or stopdm');
    logEvent('migration-recovered', {
      detail: `${recoveredMigrations} campaign(s) paused`
    });
  }
  const whitelistTimer = setInterval(() => {
    refreshOwnerProfile().catch(() => {});
    whitelistSweep().catch(() => {});
  }, 60 * 60_000);
  whitelistTimer.unref?.();
  const following = restoreFollowers();
  if (following) log.info(`followers restored: ${following}`);
  startAutopilot(mother, () => followers.size > 0);
  startAlive(); // rotating statuses + sleep schedule

  // Corrupt-file fallbacks that happened during store load.
  for (const event of drainStoreRecoveryEvents()) {
    alertDispatcher.raise({
      kind: event.kind ?? 'state-corrupt',
      subject: event.subject ?? 'state.json',
      detail: event.detail ?? null
    }).catch(() => {});
  }

  // Crash recovery: fresh pack/debate/game/convo sessions resume
  // their remaining plan lines; stale ones get one dry close
  // line; ancient/complete ones drop silently. Background — line
  // pacing must not block interactions.
  const recovery = recoverOnBoot(state);
  flushState();
  if (recovery.resume.length || recovery.close.length
    || recovery.skippedSteps.length) {
    log.info(`recovery: ${recovery.resume.length} session(s) resuming, `
      + `${recovery.close.length} closing, `
      + `${recovery.skippedSteps.length} step(s) skipped (at-most-once)`);
  }
  const fetchChannel = async (channelId) =>
    mother.channels.fetch(channelId).catch(() => null);
  (async () => {
    await sendRecoveryCloseLines({ close: recovery.close, fetchChannel });
    const resumed = await resumeRecoverySessions({
      resume: recovery.resume, clients: live, fetchChannel
    });
    if (resumed.lines) {
      log.info(`recovery: resumed ${resumed.resumed} session(s), `
        + `${resumed.lines} line(s) sent`);
    }
  })().catch((e) => log.warn('recovery resume', e.message));

  runBackup('boot');
});

mother.on(Events.InteractionCreate, async (i) => {
  // /aikey key modal submit (permission re-checked inside; the
  // key is stored via guild-keys and never echoed or logged).
  if (i.isModalSubmit() && String(i.customId).startsWith('aikey:')) {
    return handleAikeyModal(i).catch((e) => log.warn('aikey modal', e.message));
  }
  if (i.isModalSubmit() && String(i.customId).startsWith('mybot:')) {
    return handleMybotModal(i).catch((e) => log.warn('mybot modal', e.message));
  }
  // Server-owner slash commands (guild owner/admin or bot owner).
  if (i.isChatInputCommand() && i.commandName === 'migrate') {
    return handleMigrateInteraction(i)
      .catch((e) => log.warn('migrate', e.message));
  }
  if (i.isChatInputCommand()
    && ['setup', 'aikey', 'mybot'].includes(i.commandName)) {
    const handler = i.commandName === 'setup'
      ? handleSetupInteraction
      : i.commandName === 'mybot'
        ? handleMybotInteraction : handleAikeyInteraction;
    return handler(i).catch((e) => log.warn(i.commandName, e.message));
  }
  // Config panel buttons/selects (owner check inside).
  if ((i.isButton() || i.isStringSelectMenu() || i.isChannelSelectMenu())
    && String(i.customId).startsWith('cfg:')) {
    return handlePanelInteraction(i).catch((e) => log.warn('panel', e.message));
  }
  if (i.isChatInputCommand() && i.commandName === 'config') {
    if (i.user.id !== config.ownerId) {
      return i.reply(slashReply('owner only.'));
    }
    const page = i.options.getString('page') ?? 'main';
    const ctx = panelCtx({ channelId: i.channelId, guildId: i.guildId, page });
    await i.reply(panelEphemeral(ctx, page));
    const sent = await i.fetchReply().catch(() => null);
    if (sent) {
      registerPanel(sent.id, i.user.id,
        { channelId: i.channelId, guildId: i.guildId }, page);
    }
    return undefined;
  }
  if (!i.isChatInputCommand() || i.commandName !== 'token') return;
  if (i.user.id !== config.ownerId) return i.reply(slashReply('owner only.'));
  // Always ephemeral: add/bulk handle raw bot tokens, and pool details
  // are nobody else's business either.
  await i.deferReply({ ephemeral: true });

  const sub = i.options.getSubcommand();
  try {
    if (sub === 'add' || sub === 'bulk') {
      let raw = sub === 'add'
        ? [i.options.getString('token')]
        : i.options.getString('tokens').split(/[\s,|]+/).map((t) => t.trim()).filter(Boolean);
      const ok = [], bad = [];
      if (raw.length > config.maxBots) {
        bad.push(`bulk capped at ${config.maxBots} tokens, ${raw.length - config.maxBots} ignored`);
        raw = raw.slice(0, config.maxBots);
      }
      for (const token of raw) {
        if (live.size >= config.maxBots) { bad.push('cap reached'); break; }
        try {
          const rec = store.add({ token, label: sub === 'add' ? i.options.getString('label') : null });
          const c = await spawn(rec);
          ok.push(`${rec.label} → ${c.user.username}`);
        } catch (e) {
          // Never echo token text back, even inside an error message.
          bad.push(redactTokens(e.message).split(token).join('«token»'));
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      return i.editReply(slashReply(`online: ${ok.join(', ') || 'none'}${bad.length ? `\nfailed: ${bad.join(' | ')}` : ''}`));
    }

    // Everything else shares runTokenCommand with the dashboard
    // Commands page — one implementation, two surfaces.
    const group = i.options.getSubcommandGroup(false);
    const r = await runTokenCommand(group === 'mode' ? 'mode' : sub, {
      label: i.options.getString('label'),
      voiceChannel: i.options.getChannel('channel'),
      user: i.options.getUser('user'),
      turns: i.options.getInteger('turns'),
      topic: i.options.getString('topic'),
      emoji: i.options.getString('emoji'),
      count: i.options.getInteger('count'),
      messageId: i.options.getString('message_id'),
      min: i.options.getInteger('min'),
      max: i.options.getInteger('max'),
      mode: group === 'mode' ? sub : null,
      level: i.options.getString('level')
    }, {
      guildId: i.guildId, channelId: i.channelId, channel: i.channel,
      guild: i.guild, memberVoiceChannel: i.member?.voice?.channel ?? null
    });
    return i.editReply(slashReply(r.text, r.title ?? null));
  } catch (e) { return i.editReply(slashReply(`error: ${redactTokens(e.message)}`)); }
});

mother.on(Events.MessageCreate, async (m) => {
  recordLive(m); // dashboard Live Chat (humans + bots)
  if (m.author.bot) return;
  trackMessage(m); // every human message, so !mock has something to mock
  // Bot-owner commands, plus the server-owner surface
  // (!setup/!aikey/!help/!interact/!channels — guild owner/admin
  // gate inside route(), so the !setup steps actually work).
  const cmdName = m.content.startsWith(config.prefix)
    ? m.content.slice(config.prefix.length).trim().split(/\s+/)[0]?.toLowerCase()
    : null;
  const isCommand = Boolean(cmdName)
    && (m.author.id === config.ownerId
      || ['help', 'setup', 'aikey', 'interact', 'channels',
        'migrate', 'setinvite', 'setmessage', 'startdm',
        'stopdm', 'addbot'].includes(cmdName)
      || API_COMMANDS.includes(cmdName));
  if (isCommand) {
    await route(m).catch((e) => { log.error('cmd', e.message); m.react('⚠️').catch(() => {}); });
    return; // commands only — never chat-reply to a !command
  }
  // Mother drives guild wake/chat. Army bots whose app lacks the
  // Message Content intent (rec.limited) receive guild messages
  // with empty content, so "hey zo" never reached them; mother
  // has the intent and hands every human guild message to chat,
  // which dedupes/defers against army clients that CAN see it
  // (full-intent bots, mentions, DMs stay on the army path).
  // Prefix messages from anyone are command-shaped: skip.
  if (m.guildId && !m.content.startsWith(config.prefix)) {
    await onMotherMessage(mother, m)
      .catch((e) => log.warn('mother-wake', e.message));
  }
});

mother.on(Events.MessageUpdate, (_old, m) => {
  if (m?.guildId && !m.partial) recordLive(m);
});
mother.on(Events.MessageDelete, (m) => {
  if (m?.channelId && m?.id) liveBuffer.removeMessage(m.channelId, m.id);
});

// Welcome squad: mother has GuildMembers, so join events land here
// even if some army apps lack the intent. Army bots with the intent
// report the same join; chat.js dedupes/batches.
mother.on(Events.GuildMemberAdd, (member) => {
  // An army bot (re)joining: capture its identity/nickname here.
  refreshArmyIdentity({ guildId: member.guild?.id, member });
  handleMemberJoin(member, mother).catch((e) => log.warn('welcome', e.message));
  // Onboarding record + member milestone (in-server only, no DMs).
  noteMemberJoined(member).catch((e) => log.warn('onboarding', e.message));
});

// Army-bot identity changes mother can see: nickname edits,
// username/global-name changes, members becoming available, and
// mother joining a guild where army bots already sit.
mother.on(Events.GuildMemberUpdate, (_old, member) => {
  refreshArmyIdentity({ guildId: member.guild?.id, member });
});
mother.on(Events.GuildMemberAvailable, (member) => {
  refreshArmyIdentity({ guildId: member.guild?.id, member });
});
mother.on(Events.UserUpdate, (_old, user) => {
  refreshArmyIdentity({ user });
});
// Army bot joins an approved guild mother is already in: setup
// DM to that bot's inviter + guild owner (deduped/claimed inside
// promptGuildOwner). Army-only guilds never trigger setup.
setGuildJoinPromptHook(async ({ guild, rec, client }) => {
  const motherGuild = mother.guilds.cache.get(guild.id) ?? null;
  if (!armyJoinSetupDue({
    motherPresent: Boolean(motherGuild),
    approved: guildApproved(state, guild.id),
    scoped: Boolean(rec?.scopeGuildId)
  })) return;
  const inviter = await resolveInviter(guild, {
    botId: client?.user?.id ?? rec?.discordId ?? null
  }).catch(() => null);
  await promptGuildOwner(motherGuild, { status: 'approved', inviter });
});
mother.on(Events.GuildCreate, async (guild) => {
  for (const rec of store.all()) {
    if (!rec.discordId) continue;
    const member = guild.members.cache.get(rec.discordId);
    if (member) refreshArmyIdentity({ guildId: guild.id, member });
  }
  // Server access: a new guild starts pending until the bot
  // owner approves it; the owner's own guilds auto-approve.
  // Instant leave (default on): unapproved guilds get the
  // access DM to their owner, then every bot leaves at once.
  // The pending record stays, so approval + rejoin works.
  let status = whitelistStatus(state, guild.id);
  let leave = false;
  // Migration target: a pending invite-DM campaign's new server
  // auto-approves on join (recorded id or invite-code match),
  // so the bots stick and the setup prompt below fires.
  try {
    const mig = await resolveMigrationJoin(state, guild, {
      fetchInvite: async (code) => {
        const inv = await mother.fetchInvite(code)
          .catch(() => null);
        return inv?.guild?.id
          ? { guildId: inv.guild.id, guildName: inv.guild.name }
          : null;
      }
    });
    if (mig.approved) {
      saveState();
      logEvent('migration-target-approved', {
        detail: `guild ${guild.id} via ${mig.via} (${mig.jobId})`
      });
      log.info(`migration: new server ${guild.name} `
        + `(${guild.id}) auto-approved`);
    }
  } catch (e) { log.warn('migration join', e.message); }
  try {
    const result = registerGuildJoin(state, guild, {
      botOwnerId: config.ownerId, source: 'mother-join'
    });
    status = result.status;
    leave = result.leave === true;
    if (result.changed) {
      saveState();
      logEvent(`whitelist-${result.status}`, {
        detail: `guild ${guild.id} via mother join`
      });
      if (result.status === 'pending' && !leave) {
        log.info(`whitelist: ${guild.name} (${guild.id}) pending approval — bots silent there`);
      }
    }
  } catch (e) { log.warn('whitelist', e.message); }
  if (leave) {
    leaveUnapprovedGuild({
      guildId: guild.id, status, name: guild.name,
      ownerId: guild.ownerId
    }).catch((e) => log.warn('whitelist instant-leave', e.message));
    return;
  }
  // One-time sleek setup DM (mother only — army bots never
  // prompt, so no duplicates; opt-out via !setup prompt off).
  promptGuildOwner(guild, { status })
    .catch((e) => log.warn('owner prompt', e.message));
});

// Reaction outcomes feed chat's learning (which bot lines land).
mother.on(Events.MessageReactionAdd, async (reaction, user) => {
  try {
    if (!user || user.bot) return;
    if (reaction.partial) await reaction.fetch().catch(() => null);
    if (reaction.message?.partial) {
      await reaction.message.fetch().catch(() => null);
    }
    const msg = reaction.message;
    if (!msg?.guildId || !msg.channelId) return;
    if (!textGate(state, msg.guildId, msg.channelId)) return;
    const fn = chatNs.noteReactionOutcome;
    if (typeof fn === 'function') {
      await fn({
        guildId: msg.guildId,
        channelId: msg.channelId,
        messageId: msg.id,
        userId: user.id,
        emoji: reaction.emoji?.name ?? null,
        authorId: msg.author?.id ?? null,
        at: Date.now()
      });
    }
  } catch (e) { log.warn('reaction', e.message); }
});

// VC runtime: greetings/farewells by name from the host/leader bot
// already in the channel, VC-minute progression, and the text-side
// VC awareness line in an allowed, recently active channel.
const vcJoinedAt = new Map(); // `${guildId}:${userId}` -> joinedAt
const vcGreetAt = new Map(); // `${guildId}:${userId}` -> last greeting
const vcChannelGreetAt = new Map(); // channelId -> last greeting

function hostBotIn(guildId, channelId) {
  const awake = new Set(awakeRecords(store.all()).map((r) => r.id));
  const present = [...live.entries()]
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .filter(({ id, client, rec }) => rec?.enabled && awake.has(id)
      && currentVoiceChannel(client, guildId) === channelId);
  if (!present.length) return null;
  const leaderIds = new Set(listGroups(state)
    .filter((g) => !g.guildId || g.guildId === guildId)
    .map((g) => g.leaderId).filter(Boolean));
  return present.find((e) => leaderIds.has(e.id)) ?? present[0];
}

function vcSpeak(guildId, channelId, userId, name, farewell) {
  if (!systemEnabled(state, 'voiceLife')) return;
  if (!voiceGate(state, guildId, channelId)) return;
  const now = Date.now();
  if (now - (vcGreetAt.get(`${guildId}:${userId}`) ?? 0) < 5 * 60_000) return;
  if (now - (vcChannelGreetAt.get(channelId) ?? 0) < 45_000) return;
  const host = hostBotIn(guildId, channelId);
  if (!host) return;
  vcGreetAt.set(`${guildId}:${userId}`, now);
  vcChannelGreetAt.set(channelId, now);
  const personality = effectivePersonality(state, host.rec);
  const text = farewell
    ? vcFarewell(name, personality) : vcGreeting(name, personality);
  setTimeout(() => speak(host.client, text, voiceProfileForBot(host.rec),
    { channelId, guildId, leader: true }), 800).unref?.();
}

function allowedActiveTextChannel(guild) {
  const usable = [...guild.channels.cache.values()]
    .filter((ch) => ch.isTextBased?.() && !ch.isThread?.() && ch.viewable
      && textGate(state, guild.id, ch.id)
      && (state.channels?.[ch.id]?.interact
        ?? state.interactDefault) !== false);
  if (!usable.length) return null;
  usable.sort((a, b) =>
    (contextStore.lastHumanAt(b.id) || (humanActive(b.id) ? 1 : 0))
    - (contextStore.lastHumanAt(a.id) || (humanActive(a.id) ? 1 : 0)));
  if (contextStore.lastHumanAt(usable[0].id) > 0) return usable[0];
  const welcomeId = guildCfg(guild.id).welcome?.channelId;
  return usable.find((ch) => ch.id === welcomeId)
    ?? usable.find((ch) => ch.id === guild.systemChannelId)
    ?? usable[0];
}

mother.on(Events.VoiceStateUpdate, (o, n) => {
  onVoiceState(o, n).catch(() => {});
  const member = n.member ?? o.member;
  if (!member) return;
  if (member.user.bot) {
    // Opportunistic: an army bot moving in VC refreshes its
    // stored nickname for this guild (covers intent-tier gaps).
    refreshArmyIdentity({
      guildId: (n.guild ?? o.guild)?.id, member
    });
    return;
  }
  const guild = n.guild ?? o.guild;
  if (!guild) return;
  const now = Date.now();
  const key = `${guild.id}:${member.id}`;
  const name = member.displayName ?? member.user.username;

  if (!o.channelId && n.channelId) {
    vcJoinedAt.set(key, now);
    if (vcJoinedAt.size > 2000) {
      for (const [k, at] of vcJoinedAt) {
        if (now - at > 12 * 60 * 60_000) vcJoinedAt.delete(k);
      }
    }
    vcSpeak(guild.id, n.channelId, member.id, name, false);
    const channel = allowedActiveTextChannel(guild);
    if (channel) {
      noteVoiceEvent({
        guildId: guild.id, userId: member.id, userName: name,
        joined: true, channel
      }).catch(() => {});
    }
  } else if (o.channelId && !n.channelId) {
    const joinedAt = vcJoinedAt.get(key);
    vcJoinedAt.delete(key);
    if (joinedAt) {
      const minutes = Math.min(180,
        Math.floor((now - joinedAt) / 60_000));
      if (minutes >= 1) {
        recordHumanProgress(state, {
          guildId: guild.id, userId: member.id, name,
          source: 'vcMinute', units: minutes, now,
          timeZone: config.sleepTz
        });
        saveState();
      }
    }
    vcSpeak(guild.id, o.channelId, member.id, name, true);
  } else if (o.channelId && n.channelId && o.channelId !== n.channelId) {
    if (!vcJoinedAt.has(key)) vcJoinedAt.set(key, now);
    vcSpeak(guild.id, n.channelId, member.id, name, false);
  }
});

let closing = false;
const shutdown = async (sig) => {
  if (closing) return;
  closing = true;
  log.warn(`${sig} — draining`);
  stopAutopilot();
  stopAlive();
  ensureV3State(state, { now: Date.now() });
  flushState();
  clearInterval(digestTimer);
  clearInterval(backupTimer);
  killAll();
  await new Promise((r) => setTimeout(r, 1500));
  mother.destroy();
  health?.close();
  await dashboard?.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('unhandled', e));

mother.login(config.motherToken);
