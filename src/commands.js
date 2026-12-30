import { store, unseal } from './store.js';
import {
  attachEars, detachEars, joinAll, kill, live, spawn
} from './army.js';
import {
  claimRejoin, connections, currentVoiceChannel, describeEars,
  hasVoiceConnection, inVoiceGrace, join, leave,
  noteExternalVoiceMove, rejoinDecision, summonedIntent,
  listenerCount, parseListenArg, setListenerState, setVoiceState,
  describeSpeakEngine, setSpeakEngineMode, setSpeakQuality, speak, speakTracked,
  speakEngineMode, voiceProfileForBot, voiceSlotsOf,
  voiceStackSummary
} from './voice.js';
import {
  aiDoctor, aiStackStatus, callEngine, memoryStats, reset
} from './brain.js';
// Namespace for the optional per-guild AI test hook
// (testGuildAi/testGuildFreeAi/testAiForGuild) the guild-keys
// work may add to brain.js; guarded so !aikey test degrades to
// status-only until it lands.
import * as brainModule from './brain.js';
import { guildKeys } from './guild-keys.js';
import { formatMemoryForOwner, memoryLongStats } from './memory-long.js';
import {
  alertsStatus, parseAlertsCommand, setAlertsEnabled
} from './alerts.js';
import { getAlertSink, raiseAlert, resolveAlert } from './alert-sink.js';
import {
  cancelRestore, createBackup, formatBackupList, getBackup,
  issueRestoreToken, listBackups, markBackupDone, parseBackupCommand,
  restoreBackup, verifyRestoreToken
} from './backup.js';
import { recoveryStats } from './recovery.js';
import { describeSchedule, formatSchedule } from './schedule.js';
import {
  convoCount, endAllSessions, endSession, gamesCount, interactionStats,
  moodTracker, noteHumanActivity, previewWelcome, reactAll,
  resetChannelMemory, packCount, runConvo, sendAsBot, sessionCount,
  startPack, startSession, stopAllConvos, stopConvo, stopGames
} from './chat.js';
// Namespace import for wake diagnostics (lastWakeDecision /
// explainLastWake / wakeDecisionHistory): accessed defensively via
// typeof guards so !whynot/!doctor degrade cleanly if chat.js is
// mid-rewrite or an export is absent, instead of crashing at load.
import * as chatModule from './chat.js';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder,
  ChannelType, EmbedBuilder, ModalBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle
} from 'discord.js';
// Namespace for optional Components V2 builders: named imports of
// ContainerBuilder would throw at load on older 14.x installs.
import * as discordBuilders from 'discord.js';
import {
  bleedPayload, commandOptions, commandPayload, stripEmbedChrome
} from './ui.js';
import {
  actingLeader as groupActingLeader, applyPreset, createGroup,
  deleteCustomPreset, deleteGroup, describeGroup, getGroup,
  groupMembership, leaderOf, listGroups, orderByLeader, presetNames,
  saveCustomPreset, setGroupLeader, setGroupSetting
} from './config.js';
import {
  buildPanelView, handlePanelAction, panelSession, registerPanel,
  toPayload
} from './panel.js';
import { voiceFor } from './lines.js';
import { normalizeVibe } from './human.js';
import { cfg, clearAllModes, flushState, guildCfg, modeCounts, saveState, setInteractAll, state, welcomeCounts } from './state.js';
import { refresh } from './autopilot.js';
import { brainMode, config, log, ttsProvider } from './core.js';
import { clamp, parseCommand, traitFor, truncate } from './util.js';
import {
  applyNickname, formatNames, parseRenameArgs, planRename, planReset,
  resolveBot, summarizeNickResults
} from './names.js';
import {
  wakeNameWarnings, wakeNamesFor as interactWakeNames
} from './interact.js';
import { effectiveSpeed, parseSpeedArgs, speedLabel } from './speed.js';
import {
  aliveStats, awakeRecords, markActivity, markActivityFor,
  pinPresence, presenceSummary, scheduleSummary, setBotSchedule,
  setPresenceEnabled, setScheduleForceOff, setSleepEnabled,
  shufflePresence, sleepBotNow, sleepSummary, wakeBot, wakeBots
} from './alive.js';
import {
  fetchAvatarImage, formatAvatarError, formatWindow, parseSleepWindow,
  sanitizeStatusText, validateAvatarUrl
} from './presence.js';
import { normalizeWelcomeConfig, parseWelcomeArgs } from './welcome.js';
import { parseRepeatArgs, resolveRepeatMode } from './repeat.js';
import {
  adoptExternalLobby, adoptExternalTemp, externalLobbies,
  externalTemps, jtcDecision, jtcTemps, lobbyWaitState,
  looksLikeExternalTemp, looksLikeJtcLobby, normalizeJtc,
  parseJtcArgs, selectGroup, staggerDelays, tempChannelName
} from './jtc.js';
import {
  allowChannel, blacklistChannel, channelAccessConflicts,
  clearChannelAccess, denyChannel, describeChannelAccess,
  isBlacklisted, normalizeChannelAccess, unblacklistChannel,
  normalizeChannelId, setChannelMode
} from './channels.js';
import { normalizeVcAuto } from './vc-auto.js';
import { normalizeRagebait } from './ragebait.js';
import { forgetReceipts, receiptsFor } from './receipts.js';
import { formatLogs, logEvent, recentLogs } from './logging.js';
import {
  accessPayload, armyInviteButtonRows, armyInviteField,
  fetchOwnerProfile, setupPayload
} from './access.js';
import { armyInviteUrl } from './invite.js';
import {
  invitableArmyBots, looksLikeBotToken, MAX_OWN_BOTS_PER_GUILD,
  ownBotInstructionsText, ownBotListText, ownBotsForGuild
} from './mybot.js';
import {
  claimJoinDm, formatWhitelistList, guildApproved,
  parseWhitelistCommand, removeWhitelist, setWhitelistStatus,
  whitelistStatus, whitelistSummary
} from './whitelist.js';
import { joinDmRecipients, resolveInviter } from './inviter.js';
import {
  authorizeMigration, createDiscordMigrationRunner,
  formatMigrationJob, formatMigrationLog, getMigrationJob,
  listMigrationJobs, migrationRuntime, parseMigrateCommand
} from './migration.js';
import { containsSlur } from './safety.js';
import {
  SYSTEM_KEYS, analyticsSummary, effectivePersonality, ensureV3State,
  guildActivity, guildV3State, setSystemEnabled, syncPersonalityDrift,
  systemEnabled, textGate, voiceGate
} from './v3.js';
import {
  ARCHETYPE_IDS, canonicalTrait, describePersonality,
  rerollPersonality, setPersonalityTrait
} from './personality.js';
import {
  approvedSlang, approveSlang, describeGoal, goalFor, moodFor,
  rejectSlang, rivalsOf, slangCandidates
} from './advanced.js';
import {
  EVENT_TYPES, EVENT_TYPE_LIST, activityAnalytics, endEvent,
  ensureActivityState, setEventEnabled, startEvent
} from './activity.js';
import { checkIn, leaderboard, profileCard } from './progression.js';
import { vcGreeting } from './content.js';
import { createPackSession } from './pack.js';
import { API_GROUPS } from './free-apis.js';
import {
  API_COMMANDS, parseApiCommand, runApiIntent
} from './api-intents.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const followers = new Set();

// After !backup confirm restores state/tokens on disk, in-memory
// state is stale — the process must restart to load the restored
// files. Exit non-zero so Railway's ON_FAILURE policy restarts it.
// Injectable for tests (never exit the test runner).
let restoreRestart = () => {
  setTimeout(() => process.exit(1), 750);
};
export function setRestoreRestart(fn) {
  restoreRestart = typeof fn === 'function' ? fn : restoreRestart;
  return restoreRestart;
}
const lastSaid = new Map();
const MAX_SAY_CHARS = 300;

export function trackMessage(m) {
  if (m.author.bot) return;
  const vcPack = vcPackSessions.get(m.channelId);
  if (vcPack && String(m.author.id) === String(vcPack.targetId)) {
    vcPack.session.onTargetMessage?.(m.content ?? '');
  }
  if (m.guildId) noteHumanActivity(m.channelId, m.content);
  if (!m.content) return;
  lastSaid.delete(m.channelId);
  lastSaid.set(m.channelId, m.content);
  while (lastSaid.size > 200) lastSaid.delete(lastSaid.keys().next().value);
}

// Followers are persisted per bot (rec.follow); rebuild the live set
// after boot so !vcfollow survives restarts.
export function restoreFollowers() {
  followers.clear();
  for (const r of store.all()) if (r.follow && live.has(r.id)) followers.add(r.id);
  return followers.size;
}

const fmtUptime = (sec) => {
  const s = Math.floor(sec);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, `${m}m`].filter(Boolean).join(' ');
};

export function helpText() {
  const p = config.prefix;
  return [
    `**setup** — ${p}setup (server setup steps + army invite links) · ${p}aikey (free AI key for advanced speak; server owner/admin) · /aikey set (private key entry) · ${p}mybot (add your own bot to this server)`,
    `**voice** — ${p}jvc [n] · ${p}jtc <#voice> [min] [max] · ${p}jtc group <name|none> · ${p}jtc off · ${p}summon <label> · ${p}leave · ${p}vcfollow [off] · ${p}vcmute/${p}vcunmute · ${p}listen <label|all|off|<label> off> · ${p}say <label> <words> · ${p}voicetest [label] · ${p}mock [words]`,
    `**channels** — ${p}channels [list] · allow/deny/blacklist/unblacklist <#ch...> · mode all|allowlist · clear (blacklist = bots never act there; owner commands work anywhere)`,
    `**chat** — ${p}chat [@user] [label] · ${p}endchat · ${p}convo [turns] [topic] · ${p}stopconvo · ${p}react [emoji]`,
    `**modes** (this channel) — ${p}interact [off|all on|all off] · ${p}ai [off] · ${p}reactmode [off] · ${p}autochat [on|off|auto] · ${p}vibe chill|normal|chaotic · ${p}speed slow|normal|fast|instant|<0.25-4> (here; ${p}speed global <...>, ${p}speed reset) · ${p}rate <0.02-1>`,
    `**free apis** (anyone, no keys) — ${p}weather <place> · ${p}joke · ${p}trivia · ${p}define <word> · ${p}translate <phrase> to <lang> · ${p}price btc · ${p}convert 100 usd to eur · ${p}wiki <topic> · ${p}fact · ${p}meme · ${p}apis (full list) — or just ask: "weather in berlin", "btc price"`,
    '**anyone** — say `jarvis would you rather` / `debate <topic>` / `roast battle` / `story` / `rate <thing>` / `poll <a> or <b>` · `jarvis forget me` wipes what the army remembers about you',
    `**pack** — ${p}pack @user [rounds] [vc] (vc = roast aloud in target's vc; anyone can say \`jarvis pack me\`, target can say stop anytime)`,
    `**voice profiles** — ${p}voice engine [own|google|auto] · ${p}voice list · ${p}voice <bot> [pitch|rate|lang|variant|energy|pause <value>|preset <name>|test [words]] · ${p}speak on|off (read replies aloud here) · ${p}pitch <bot> <0.7-1.4>`,
    `**people** — ${p}profile [@user] · ${p}leaderboard [xp|clout|streak] · ${p}checkin`,
    `**bots** — ${p}personality [list|<bot> [<archetype>|set <trait> <value>|reroll]] · ${p}relationships [bot] · ${p}slang [list|approve <phrase>|reject <phrase>|add <phrase>]`,
    `**server** — ${p}activity [on|off|status] · ${p}events [list|on|off|start <type>|end] · ${p}systems [list|<key> on|off] · ${p}engine [status]`,
    `**trends** — ${p}trend add <text> · ${p}trend list · ${p}trend remove <n>`,
    `**config** — ${p}config (panel) · ${p}preset <name> [guild|global|group <g>] · ${p}preset save/load/list/delete · ${p}group create/add/remove/list/leader/set/summon/convo/pack/say`,
    `**memory/alerts** — ${p}memory @user (long-term takes/bits the army remembers) · ${p}alerts on|off|test|status (owner health DMs: bot down, dead token, lost intent, send failures, corrupt state, failed backup)`,
    `**backups/schedules** — ${p}backup now|list|restore <id>|confirm <token>|cancel (auto every 6h + on boot, keeps 10; restore restarts the process) · ${p}schedule <bot> 18-2|9-12,18-2|always|off|clear · ${p}schedule list · ${p}schedule guard off|on (guard off = everybody really off duty, no night-watch draft)`,
    `**pool** — ${p}status · ${p}doctor · ${p}whynot [debug] (why the last message did/didn't wake a bot) · ${p}names · ${p}rename <old|@bot> <new name...> · ${p}pitch <label> <0.7-1.4> · ${p}reset · ${p}quiet (panic: everything stops, bots stay online)`,
    "anyone can talk to the bots: say `jarvis` anywhere for one elected bot, or say a bot's own name anywhere and THAT bot answers (name several, max 3). Bots wake by their real Discord username, global display name, and server nickname too, not just their label — `!names` shows every name that triggers each bot. @mention, reply-to, and DMs work too.",
    `**access** — ${p}whitelist list · ${p}whitelist approve|deny|remove <guildId> (server access; pending servers stay silent until approved)`,
    `**migration** — ${p}migrate setinvite <invite> · ${p}migrate setmessage <msg> · ${p}migrate preview|dry-run · ${p}migrate startdm --confirm "<exact old server name>" · ${p}migrate stopdm|status|bots|log [sent|skipped|failed]|addbot|help (invite-DM campaign, no kicks; dry-run first, bot owner or this server's owner only; also /migrate and !setinvite/!setmessage/!startdm/!stopdm)`,
    'pool management (add/remove tokens) is `/token` — owner only, replies are private.'
  ].join('\n');
}

// --- server setup + per-guild AI keys (!setup / !aikey) ------------
// Server-owner UX: a guild owner/admin (or the bot owner) can set
// the server up and add their own FREE AI key for advanced speak.
// Keys are entered ONLY through the /aikey set modal (private,
// ephemeral confirm, never echoed or logged) — a key pasted in
// plain chat is deleted on sight. Status shows set/not-set only.

export const AIKEY_PROVIDERS = ['groq', 'gemini'];
export const OWNER_PROMPT_COOLDOWN_MS = 60_000;

export function normalizeAikeyProvider(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'groq') return 'groq';
  if (v === 'gemini' || v === 'google') return 'gemini';
  return null;
}

// Neutral wording for anything a server member can read: some
// upstream status lines name internal tooling — scrub it here.
export function sanitizeBotText(text) {
  return String(text ?? '')
    .replace(/dashboard\s*\/\s*config/gi, 'config')
    .replace(/\bdashboard\b/gi, 'config');
}

const ADMINISTRATOR_BIT = 0x8n;
function hasAdministrator(perms) {
  if (!perms) return false;
  try {
    if (typeof perms.has === 'function') {
      // discord.js PermissionsBitField accepts the flag name;
      // a Set of names works the same way.
      return Boolean(perms.has('Administrator')
        || perms.has(ADMINISTRATOR_BIT));
    }
    if (Array.isArray(perms)) {
      return perms.some((p) => String(p).toLowerCase() === 'administrator');
    }
    if (typeof perms === 'bigint' || typeof perms === 'number') {
      return (BigInt(perms) & ADMINISTRATOR_BIT) === ADMINISTRATOR_BIT;
    }
    if (typeof perms === 'string' && /^\d+$/.test(perms)) {
      return (BigInt(perms) & ADMINISTRATOR_BIT) === ADMINISTRATOR_BIT;
    }
  } catch { /* fall through */ }
  return false;
}

// Pure permission gate: bot owner anywhere; guild owner or an
// Administrator of that guild. Everyone else: no.
export function isGuildAdmin({
  userId = null, guildOwnerId = null, memberPermissions = null,
  botOwnerId = null
} = {}) {
  if (!userId) return false;
  if (botOwnerId && String(userId) === String(botOwnerId)) return true;
  if (guildOwnerId && String(userId) === String(guildOwnerId)) return true;
  return hasAdministrator(memberPermissions);
}

// Same gate from a message/interaction-shaped object.
export function canManageGuildSetup(source, botOwnerId = config.ownerId) {
  return isGuildAdmin({
    userId: source?.author?.id ?? source?.user?.id ?? null,
    guildOwnerId: source?.guild?.ownerId ?? null,
    memberPermissions: source?.member?.permissions
      ?? source?.memberPermissions ?? null,
    botOwnerId
  });
}

export function aikeyStatusText(status) {
  const s = status ?? {};
  const when = s.updatedAt
    ? ` · updated ${new Date(s.updatedAt).toISOString().slice(0, 10)}`
    : '';
  return `AI keys for this server — groq: ${s.groq ? 'set' : 'not set'}`
    + ` · gemini: ${s.gemini ? 'set' : 'not set'}${when}`;
}

export function aikeyInstructionsText(prefix = config.prefix, status = null) {
  return [
    '**advanced AI speak — add a free key (optional)**',
    'the bots already talk on their own. a free key just makes replies smarter. it stays tied to this server.',
    '1) get a free Groq key: console.groq.com/keys (sign in, create key, copy it)',
    '2) optional backup: a free Gemini key from aistudio.google.com/apikey',
    '3) run **/aikey set** and paste the key in the private box that opens — never paste a key in chat',
    ...(status ? [aikeyStatusText(status)] : []),
    `${prefix}aikey status · ${prefix}aikey test · ${prefix}aikey remove [groq|gemini]`
  ].join('\n');
}

// Army bots a server can add from setup: global pool only
// (other servers' own bots are never offered), name + id +
// OAuth invite link each.
export function armyBotsForSetup(guildId = null, bots = null) {
  return invitableArmyBots(bots ?? store.all(), guildId)
    .map((bot) => ({ ...bot, inviteUrl: armyInviteUrl(bot.id) }));
}

export function setupText(prefix = config.prefix, status = null,
  { armyBots = [] } = {}) {
  const armyField = armyInviteField(armyBots);
  return [
    '**server setup**',
    `1) turn interaction on: ${prefix}interact all on`,
    `2) pick where bots can act: ${prefix}channels (allow/deny channels)`,
    '3) advanced AI speak (optional, free): get a key at console.groq.com/keys, then run /aikey set and paste it in the private box',
    ...(armyField
      ? [`**add the rest of the army**\n${armyField.value}`] : []),
    ownBotInstructionsText(prefix),
    `everything else: ${prefix}help`,
    ...(status ? [aikeyStatusText(status)] : []),
    `${prefix}setup prompt off stops the one-time welcome DM to the server owner`
  ].join('\n');
}

// Setup wizard payload: sleek bleed embed + per-bot invite
// buttons (rows capped in access.js; field carries link list).
export function setupWizardPayload({
  prefix = config.prefix, status = null, armyBots = [],
  guildName = null, ephemeral = false
} = {}) {
  const fields = [
    {
      name: 'Setup',
      value: `1) \`${prefix}interact all on\`\n`
        + `2) \`${prefix}channels\` — pick where bots can act\n`
        + `3) \`${prefix}help\` — all commands`
    },
    {
      name: 'Advanced speak (optional, free)',
      value: '1) free key: console.groq.com/keys\n'
        + '2) run /aikey set, paste it in the private box'
        + (status ? `\n${aikeyStatusText(status)}` : '')
    }
  ];
  const armyField = armyInviteField(armyBots);
  if (armyField) fields.push(armyField);
  fields.push({
    name: 'Your own bot (optional)',
    value: 'run /mybot add and paste your bot token in the '
      + 'private box — it joins the army in this server only, '
      + 'stored encrypted, removable with /mybot remove. '
      + 'a token is full control of that bot: never paste it in chat.'
  });
  return bleedPayload({
    title: 'server setup',
    description: guildName
      ? `setting up **${guildName}**` : null,
    fields
  }, {
    builders: UI_BUILDERS,
    components: armyInviteButtonRows(armyBots, UI_BUILDERS),
    ephemeral, forceClassic: true
  });
}

// Short help for server owners/admins who are not the bot owner:
// setup surface only, no pool management.
export function adminHelpText(prefix = config.prefix) {
  return [
    '**commands**',
    `${prefix}setup — server setup steps + army invite links`,
    `${prefix}aikey — free AI key for advanced speak (status/test/remove; add one with /aikey set)`,
    `${prefix}mybot — add your own bot to this server (add with /mybot add)`,
    `${prefix}interact all on — let people wake the bots`,
    `${prefix}channels — pick where bots can act`,
    `${prefix}migrate setinvite <invite> · setmessage <msg> · preview · startdm — server owner only: invite-DM campaign for moving this server (no kicks; dry-run sends nothing)`,
    'anyone can talk to the bots: say `jarvis`, say a bot\'s name, @mention it, or reply to it.'
  ].join('\n');
}

// Sleek fallback text for the one-time owner DM (the embed in
// access.js setupPayload/accessPayload is what normally sends).
export function ownerPromptText(guildName = null, prefix = config.prefix,
  { status = null } = {}) {
  const joined = `jarvis army just joined${guildName ? ` **${guildName}**` : ' your server'}.`;
  if (status === 'pending' || status === 'denied') {
    return [
      joined,
      'not approved yet, so the bots leave — add the owner below, '
        + 'ask for access, then re-add the bot.'
    ].join('\n');
  }
  return [
    joined,
    `${prefix}setup — setup steps · ${prefix}help — all commands`,
    'advanced speak (optional, free): console.groq.com/keys, '
      + 'then /aikey set and paste the key in the private box.'
  ].join('\n');
}

// Pure prompt-once decision. cfg is the guild's state slice;
// lastPromptAt is the global last-prompt time (rate limit).
export function shouldPromptGuildOwner(cfgLike, {
  now = Date.now(), lastPromptAt = 0,
  cooldownMs = OWNER_PROMPT_COOLDOWN_MS
} = {}) {
  if (!cfgLike || typeof cfgLike !== 'object') {
    return { prompt: false, reason: 'no-guild' };
  }
  if (cfgLike.ownerPromptOptOut) return { prompt: false, reason: 'opted-out' };
  if (cfgLike.ownerPromptedAt) return { prompt: false, reason: 'already-prompted' };
  if (lastPromptAt && now - lastPromptAt < cooldownMs) {
    return {
      prompt: false, reason: 'cooldown',
      retryInMs: cooldownMs - (now - lastPromptAt)
    };
  }
  return { prompt: true, reason: 'first-join' };
}

let lastOwnerPromptAt = 0;
export const resetOwnerPromptCooldown = () => { lastOwnerPromptAt = 0; };

// Guild-join prompt, mother-driven only (index.js wires mother
// guildCreate, plus army joins when mother is present in an
// approved guild — army-only joins never trigger setup). DMs
// the person who
// added the bot (audit log BOT_ADD executor) plus the guild
// owner, deduped; audit unavailable = owner only, as before.
// The owner is prompted once ever; a later re-add still DMs
// the inviter, throttled 1h per guild + person. Falls back to
// the system channel if every DM is closed. Marks
// ownerPromptedAt before sending so a crash/rejoin can never
// double-prompt the owner. Cooldown hits retry once.
export async function promptGuildOwner(guild, deps = {}) {
  const getCfg = deps.getGuildCfg ?? guildCfg;
  const save = deps.save ?? saveState;
  const now = deps.now ?? Date.now();
  const schedule = deps.schedule
    ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); });
  if (!guild?.id) return { prompted: false, reason: 'no-guild' };
  const g = getCfg(guild.id);
  const decision = shouldPromptGuildOwner(g, {
    now, lastPromptAt: deps.lastPromptAt ?? lastOwnerPromptAt,
    cooldownMs: deps.cooldownMs ?? OWNER_PROMPT_COOLDOWN_MS
  });
  if (!decision.prompt && decision.reason !== 'already-prompted') {
    if (decision.reason === 'cooldown' && deps.retry !== false) {
      schedule(() => {
        promptGuildOwner(guild, { ...deps, now: undefined })
          .catch(() => {});
      }, decision.retryInMs + 250);
    }
    return { prompted: false, reason: decision.reason };
  }
  const firstPrompt = decision.prompt;
  if (firstPrompt) {
    g.ownerPromptedAt = now;
    lastOwnerPromptAt = now;
    save();
  }
  const status = deps.status ?? whitelistStatus(state, guild.id);
  // Setup DM (with army OAuth links) ONLY for approved guilds.
  // Pending/denied get the access embed with no invite links;
  // instant leave is the caller's job.
  const approved = status !== 'pending' && status !== 'denied'
    && (status === 'approved'
      || guildApproved(deps.state ?? state, guild.id));
  const text = ownerPromptText(guild.name ?? null,
    deps.prefix ?? config.prefix,
    { status: approved ? 'approved' : 'pending' });
  // One sleek bleed embed, no text wall: approved servers get
  // the setup embed, pending/denied the access embed. Bot owner
  // username fetched at runtime; buttons carry the links. Any
  // failure degrades to the short plain text.
  let payload = text;
  try {
    const botOwnerId = deps.botOwnerId ?? config.ownerId;
    const profile = deps.ownerProfile
      ?? await (deps.fetchOwnerProfile ?? fetchOwnerProfile)(
        guild.client ?? null, botOwnerId).catch(() => null);
    const common = {
      owner: profile, ownerId: botOwnerId,
      motherClientId: deps.motherClientId
        ?? guild.client?.user?.id ?? null,
      guildName: guild.name ?? null,
      builders: deps.builders ?? UI_BUILDERS,
      forceClassic: true
    };
    payload = {
      ...(!approved
        ? accessPayload({ ...common, status, hideInvite: true })
        : setupPayload({
          ...common, prefix: deps.prefix ?? config.prefix,
          armyBots: deps.armyBots ?? armyBotsForSetup(guild.id)
        })),
      allowedMentions: { parse: [] }
    };
  } catch { payload = text; }
  // Inviter (who added the bot) + guild owner, deduped. On a
  // re-add after the owner's one-time prompt, only the inviter
  // is DM'd — and only if their 1h claim is due.
  const inviter = deps.inviter !== undefined
    ? deps.inviter
    : await (deps.resolveInviter ?? resolveInviter)(guild, {
      botId: guild.client?.user?.id ?? null, now
    }).catch(() => null);
  const owner = firstPrompt
    ? deps.owner
      ?? (guild.fetchOwner
        ? await guild.fetchOwner().catch(() => null) : null)
      ?? (guild.ownerId && guild.client?.users?.fetch
        ? await guild.client.users.fetch(guild.ownerId)
          .catch(() => null)
        : null)
    : null;
  const kind = approved ? 'setup' : 'leave';
  const claimState = deps.state ?? state;
  const recipients = joinDmRecipients({ inviter, owner })
    .filter((r) => r.user?.send)
    .filter((r) => claimJoinDm(claimState, guild.id, r.id,
      { now, kind }));
  if (recipients.length) save();
  const dmTo = [];
  for (const recipient of recipients) {
    if (!recipient.user?.send) continue;
    const sent = await recipient.user.send(payload)
      .then(() => true).catch(() => false);
    if (sent) dmTo.push(recipient.id);
  }
  if (dmTo.length) return { prompted: true, via: 'dm', dmTo };
  if (!firstPrompt) {
    return { prompted: false, reason: 'already-prompted' };
  }
  const channel = guild.systemChannel ?? null;
  if (channel?.send) {
    await channel.send(payload).catch(() => null);
    return { prompted: true, via: 'system-channel', dmTo };
  }
  return { prompted: true, via: 'none', dmTo };
}

// A token that could be a pasted key: anything after `set`, or a
// long opaque token where a subcommand belongs.
export function looksLikePastedKey(rest = []) {
  const [first, ...more] = rest.map((t) => String(t));
  if (!first) return false;
  if (first.toLowerCase() === 'set') return more.length > 0;
  if (['status', 'test', 'remove', 'help'].includes(first.toLowerCase())) {
    return more.some((t) => t.length >= 20 && !normalizeAikeyProvider(t));
  }
  return first.length >= 16;
}

const SETUP_DENIED = 'server owner/admin only.';
const AIKEY_KEY_WARNING = 'deleted that — never paste an API key in chat. '
  + 'run /aikey set and use the private box instead. '
  + 'if that was a real key, revoke it and make a new one.';

async function replyText(msg, text) {
  return msg.reply(text);
}

// !aikey handler. deps: { keys, botOwnerId, prefix, testGuildAi }.
export async function handleAikeyCommand(msg, rest = [], deps = {}) {
  const keys = deps.keys ?? guildKeys;
  const prefix = deps.prefix ?? config.prefix;
  // Key in plain chat: delete first, warn, never store/echo it —
  // whoever sent it, admin or not.
  if (looksLikePastedKey(rest)) {
    await msg.delete?.().catch(() => {});
    const warn = msg.channel?.send
      ? msg.channel.send(AIKEY_KEY_WARNING)
      : msg.reply(AIKEY_KEY_WARNING);
    await warn.catch?.(() => {});
    return { ok: false, reason: 'key-in-chat' };
  }
  if (!msg.guildId) {
    return replyText(msg, 'use this in a server — the key is tied to the server.');
  }
  if (!canManageGuildSetup(msg, deps.botOwnerId ?? config.ownerId)) {
    return replyText(msg, SETUP_DENIED);
  }
  const sub = String(rest[0] ?? '').toLowerCase();
  if (!sub || sub === 'help') {
    return replyText(msg,
      aikeyInstructionsText(prefix, keys.status(msg.guildId)));
  }
  if (sub === 'set') {
    return replyText(msg,
      'run /aikey set — a private box opens for the key. '
      + 'keys never go in plain chat.');
  }
  if (sub === 'status') {
    return replyText(msg, aikeyStatusText(keys.status(msg.guildId)));
  }
  if (sub === 'remove') {
    const provider = rest[1] ? normalizeAikeyProvider(rest[1]) : null;
    if (rest[1] && !provider) {
      return replyText(msg,
        `usage: ${prefix}aikey remove [groq|gemini]`);
    }
    const status = keys.remove(msg.guildId, provider ?? undefined);
    return replyText(msg,
      `${provider ? `${provider} key` : 'AI keys'} removed. `
      + aikeyStatusText(status));
  }
  if (sub === 'test') {
    const status = keys.status(msg.guildId);
    if (!status.groq && !status.gemini) {
      return replyText(msg,
        `${aikeyStatusText(status)}\nnothing to test yet — `
        + 'add a free key with /aikey set.');
    }
    const testFn = deps.testGuildAi
      ?? brainModule.testGuildAi ?? brainModule.testGuildFreeAi
      ?? brainModule.testAiForGuild ?? null;
    if (typeof testFn !== 'function') {
      return replyText(msg,
        `${aikeyStatusText(status)}\nkey saved for this server — `
        + 'the bots pick it up automatically for advanced speak.');
    }
    try {
      const r = await testFn(msg.guildId, state);
      const ok = r === true || r?.ok === true;
      const detail = sanitizeBotText(
        r?.error ?? r?.detail ?? '').slice(0, 200);
      return replyText(msg, ok
        ? `test ok — advanced speak is live here.\n${aikeyStatusText(status)}`
        : `test failed${detail ? `: ${detail}` : ''} — bots keep `
          + `talking either way.\n${aikeyStatusText(status)}`);
    } catch (e) {
      return replyText(msg,
        `test failed: ${sanitizeBotText(e.message).slice(0, 200)} — `
        + `bots keep talking either way.\n${aikeyStatusText(status)}`);
    }
  }
  return replyText(msg,
    `usage: ${prefix}aikey [status|test|remove [groq|gemini]] · /aikey set to add a key`);
}

// !setup handler. deps: { keys, botOwnerId, prefix, getGuildCfg, save }.
export async function handleSetupCommand(msg, rest = [], deps = {}) {
  const keys = deps.keys ?? guildKeys;
  const prefix = deps.prefix ?? config.prefix;
  if (!msg.guildId) {
    return replyText(msg, 'use this in a server.');
  }
  if (!canManageGuildSetup(msg, deps.botOwnerId ?? config.ownerId)) {
    return replyText(msg, SETUP_DENIED);
  }
  const sub = String(rest[0] ?? '').toLowerCase();
  if (sub === 'prompt') {
    const want = String(rest[1] ?? '').toLowerCase();
    if (want !== 'off' && want !== 'on') {
      return replyText(msg, `usage: ${prefix}setup prompt off|on`);
    }
    const g = (deps.getGuildCfg ?? guildCfg)(msg.guildId);
    g.ownerPromptOptOut = want === 'off';
    (deps.save ?? saveState)();
    return replyText(msg, want === 'off'
      ? 'welcome prompt off — the server owner will not get the setup DM.'
      : 'welcome prompt on'
        + (g.ownerPromptedAt
          ? ' (already sent once for this server, so it will not send again).'
          : '.'));
  }
  if (sub && sub !== 'help') {
    return replyText(msg, `usage: ${prefix}setup · ${prefix}setup prompt off|on`);
  }
  return msg.reply({
    ...setupWizardPayload({
      prefix, status: keys.status(msg.guildId),
      armyBots: deps.armyBots ?? armyBotsForSetup(msg.guildId),
      guildName: msg.guild?.name ?? null
    }),
    allowedMentions: { parse: [] }
  });
}

// --- slash side (/setup, /aikey, key modal) -------------------------
const ephemeralPayload = (text, title) => commandPayload(text, {
  title, builders: UI_BUILDERS, ephemeral: true, forceClassic: true,
      hideInvite: true
});

// Unapproved server: slash replies are private to the admin who
// asked, so they get the access flow instead of setup steps.
// (Public prefix commands stay silent there — route() gates.)
async function accessGatePayload(i, deps = {}) {
  if (!i.guildId || guildApproved(deps.state ?? state, i.guildId)) {
    return null;
  }
  if (String(i.user?.id) === String(deps.botOwnerId ?? config.ownerId)) {
    return null; // bot owner can always set up / test
  }
  const botOwnerId = deps.botOwnerId ?? config.ownerId;
  const profile = await fetchOwnerProfile(
    i.client ?? null, botOwnerId).catch(() => null);
  return {
    ...accessPayload({
      owner: profile, ownerId: botOwnerId,
      motherClientId: i.client?.user?.id ?? null,
      status: whitelistStatus(deps.state ?? state, i.guildId),
      guildName: i.guild?.name ?? null,
      builders: UI_BUILDERS, ephemeral: true, forceClassic: true
    }),
    allowedMentions: { parse: [] }
  };
}

export function buildAikeyModal(provider = 'groq') {
  const chosen = normalizeAikeyProvider(provider) ?? 'groq';
  return new ModalBuilder()
    .setCustomId('aikey:set')
    .setTitle('Add a free AI key')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('provider')
          .setLabel('Provider (groq or gemini)')
          .setStyle(TextInputStyle.Short)
          .setValue(chosen)
          .setRequired(true)
          .setMaxLength(16)),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('key')
          .setLabel('API key (private — never shown in chat)')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('paste your free key here')
          .setRequired(true)
          .setMaxLength(512)));
}

export async function handleSetupInteraction(i, deps = {}) {
  const keys = deps.keys ?? guildKeys;
  const prefix = deps.prefix ?? config.prefix;
  if (!i.guildId) {
    return i.reply(ephemeralPayload('use this in a server.', 'setup'));
  }
  if (!canManageGuildSetup(i, deps.botOwnerId ?? config.ownerId)) {
    return i.reply(ephemeralPayload(SETUP_DENIED, 'setup'));
  }
  const accessGate = await accessGatePayload(i, deps);
  if (accessGate) return i.reply(accessGate);
  const prompt = i.options?.getString?.('prompt') ?? null;
  if (prompt === 'off' || prompt === 'on') {
    const g = (deps.getGuildCfg ?? guildCfg)(i.guildId);
    g.ownerPromptOptOut = prompt === 'off';
    (deps.save ?? saveState)();
    return i.reply(ephemeralPayload(prompt === 'off'
      ? 'welcome prompt off — the server owner will not get the setup DM.'
      : 'welcome prompt on.', 'setup'));
  }
  return i.reply({
    ...setupWizardPayload({
      prefix, status: keys.status(i.guildId),
      armyBots: deps.armyBots ?? armyBotsForSetup(i.guildId),
      guildName: i.guild?.name ?? null, ephemeral: true
    }),
    allowedMentions: { parse: [] }
  });
}

export async function handleAikeyInteraction(i, deps = {}) {
  const keys = deps.keys ?? guildKeys;
  const prefix = deps.prefix ?? config.prefix;
  if (!i.guildId) {
    return i.reply(ephemeralPayload(
      'use this in a server — the key is tied to the server.', 'aikey'));
  }
  if (!canManageGuildSetup(i, deps.botOwnerId ?? config.ownerId)) {
    return i.reply(ephemeralPayload(SETUP_DENIED, 'aikey'));
  }
  const accessGate = await accessGatePayload(i, deps);
  if (accessGate) return i.reply(accessGate);
  const action = String(i.options?.getString?.('action') ?? '').toLowerCase();
  const provider = normalizeAikeyProvider(
    i.options?.getString?.('provider'));
  if (action === 'set') {
    return i.showModal(buildAikeyModal(provider ?? 'groq'));
  }
  if (action === 'status') {
    return i.reply(ephemeralPayload(
      aikeyStatusText(keys.status(i.guildId)), 'aikey'));
  }
  if (action === 'remove') {
    const status = keys.remove(i.guildId, provider ?? undefined);
    return i.reply(ephemeralPayload(
      `${provider ? `${provider} key` : 'AI keys'} removed. `
      + aikeyStatusText(status), 'aikey'));
  }
  if (action === 'test') {
    // Reuse the prefix logic with a reply shim so both surfaces
    // behave identically (and never echo a key).
    const shim = {
      guildId: i.guildId, guild: i.guild, member: i.member,
      author: i.user,
      reply: (text) => i.reply(ephemeralPayload(text, 'aikey'))
    };
    return handleAikeyCommand(shim, ['test'], deps);
  }
  return i.reply(ephemeralPayload(
    aikeyInstructionsText(prefix, keys.status(i.guildId)), 'aikey'));
}

export async function handleAikeyModal(i, deps = {}) {
  const keys = deps.keys ?? guildKeys;
  if (!i.guildId || !canManageGuildSetup(i, deps.botOwnerId ?? config.ownerId)) {
    return i.reply(ephemeralPayload(SETUP_DENIED, 'aikey'));
  }
  const accessGate = await accessGatePayload(i, deps);
  if (accessGate) return i.reply(accessGate);
  const provider = normalizeAikeyProvider(
    i.fields?.getTextInputValue?.('provider'));
  const key = String(i.fields?.getTextInputValue?.('key') ?? '').trim();
  if (!provider) {
    return i.reply(ephemeralPayload(
      'provider must be groq or gemini — nothing saved.', 'aikey'));
  }
  if (key.length < 10 || /\s/.test(key)) {
    return i.reply(ephemeralPayload(
      'that does not look like a key — nothing saved. '
      + 'copy the whole key and try /aikey set again.', 'aikey'));
  }
  try {
    const status = keys.set(i.guildId, provider, key, i.user.id);
    return i.reply(ephemeralPayload(
      `${provider} key saved for this server. advanced speak is on.\n`
      + aikeyStatusText(status), 'aikey'));
  } catch (e) {
    // Never echo the key, even inside an error message.
    const detail = sanitizeBotText(e.message).split(key).join('«key»');
    return i.reply(ephemeralPayload(
      `could not save the key: ${detail.slice(0, 200)}`, 'aikey'));
  }
}

// --- bring your own bot (/mybot, !mybot) ---------------------------
// Server owner/admin adds their OWN bot token via private modal.
// The bot is scoped to that server only (army.js leaves other
// guilds, chat.js guards sends/DMs), token sealed in store.js,
// removable by guild admin / adder / bot owner. Tokens in plain
// chat are deleted on sight, same as API keys.
const MYBOT_TOKEN_WARNING = 'deleted that — never paste a bot token '
  + 'in chat. run /mybot add and use the private box instead. '
  + 'if that was a real token, reset it in the developer portal now.';

export function buildMybotModal() {
  return new ModalBuilder()
    .setCustomId('mybot:add')
    .setTitle('Add your own bot')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('token')
          .setLabel('Bot token (private — never shown in chat)')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('paste your bot token here')
          .setRequired(true)
          .setMaxLength(200)),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('label')
          .setLabel('Name (optional)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(32)));
}

async function removeOwnBot(guildId, label, userId, deps = {}) {
  const botStore = deps.store ?? store;
  const liveMap = deps.live ?? live;
  const own = ownBotsForGuild(botStore.all(), guildId);
  const wanted = String(label ?? '').trim().toLowerCase();
  const rec = own.find((b) => b.label.toLowerCase() === wanted
    || String(b.discordId ?? '') === wanted
    || String(b.discordUsername ?? '').toLowerCase() === wanted);
  if (!rec) return { ok: false, reason: 'no such own bot here' };
  const isBotOwner = String(userId) === String(
    deps.botOwnerId ?? config.ownerId);
  if (!isBotOwner && String(rec.addedBy ?? '') !== String(userId)
    && !deps.isGuildAdmin) {
    return { ok: false, reason: 'only a server admin or whoever added it can remove it' };
  }
  const client = liveMap.get(rec.id);
  const guild = client?.guilds?.cache?.get?.(guildId);
  if (guild?.leave) await guild.leave().catch(() => {});
  (deps.kill ?? kill)(rec);
  botStore.remove(rec.id);
  logEvent('mybot-remove', {
    bot: rec.label, detail: `guild ${guildId} by ${userId}`
  });
  return { ok: true, rec };
}

export async function handleMybotCommand(msg, rest = [], deps = {}) {
  const prefix = deps.prefix ?? config.prefix;
  if (rest.some((t) => looksLikeBotToken(t))) {
    await msg.delete?.().catch(() => {});
    const warn = msg.channel?.send
      ? msg.channel.send(MYBOT_TOKEN_WARNING)
      : msg.reply(MYBOT_TOKEN_WARNING);
    await warn.catch?.(() => {});
    return { ok: false, reason: 'token-in-chat' };
  }
  if (!msg.guildId) return replyText(msg, 'use this in a server.');
  if (!canManageGuildSetup(msg, deps.botOwnerId ?? config.ownerId)) {
    return replyText(msg, SETUP_DENIED);
  }
  const sub = String(rest[0] ?? '').toLowerCase();
  if (sub === 'add') {
    return replyText(msg,
      'run /mybot add — a private box opens for the token. '
      + 'tokens never go in plain chat.');
  }
  if (sub === 'remove') {
    const result = await removeOwnBot(
      msg.guildId, rest.slice(1).join(' '), msg.author.id,
      { ...deps, isGuildAdmin: true });
    return replyText(msg, result.ok
      ? `${result.rec.label} removed — token deleted. reset it in `
        + 'the portal if you want it fully dead.'
      : result.reason);
  }
  if (sub && sub !== 'list' && sub !== 'help') {
    return replyText(msg,
      `usage: ${prefix}mybot · /mybot add · ${prefix}mybot remove <name>`);
  }
  const liveIds = new Set((deps.live ?? live).keys());
  return replyText(msg,
    `${ownBotListText((deps.store ?? store).all(), msg.guildId, liveIds)}\n`
    + ownBotInstructionsText(prefix));
}

export async function handleMybotInteraction(i, deps = {}) {
  if (!i.guildId) {
    return i.reply(ephemeralPayload('use this in a server.', 'mybot'));
  }
  if (!canManageGuildSetup(i, deps.botOwnerId ?? config.ownerId)) {
    return i.reply(ephemeralPayload(SETUP_DENIED, 'mybot'));
  }
  const accessGate = await accessGatePayload(i, deps);
  if (accessGate) return i.reply(accessGate);
  const action = String(i.options?.getString?.('action') ?? '')
    .toLowerCase();
  if (action === 'add') return i.showModal(buildMybotModal());
  if (action === 'remove') {
    const result = await removeOwnBot(
      i.guildId, i.options?.getString?.('label') ?? '', i.user.id,
      { ...deps, isGuildAdmin: true });
    return i.reply(ephemeralPayload(result.ok
      ? `${result.rec.label} removed — token deleted. reset it in `
        + 'the portal if you want it fully dead.'
      : result.reason, 'mybot'));
  }
  const liveIds = new Set((deps.live ?? live).keys());
  return i.reply(ephemeralPayload(
    `${ownBotListText((deps.store ?? store).all(), i.guildId, liveIds)}\n`
    + ownBotInstructionsText(deps.prefix ?? config.prefix), 'mybot'));
}

export async function handleMybotModal(i, deps = {}) {
  const botStore = deps.store ?? store;
  if (!i.guildId
    || !canManageGuildSetup(i, deps.botOwnerId ?? config.ownerId)) {
    return i.reply(ephemeralPayload(SETUP_DENIED, 'mybot'));
  }
  const accessGate = await accessGatePayload(i, deps);
  if (accessGate) return i.reply(accessGate);
  const token = String(i.fields?.getTextInputValue?.('token') ?? '')
    .trim();
  const label = String(i.fields?.getTextInputValue?.('label') ?? '')
    .trim() || null;
  if (!looksLikeBotToken(token)) {
    return i.reply(ephemeralPayload(
      'that does not look like a bot token — nothing saved. '
      + 'copy the whole token from the Bot page and try again.',
      'mybot'));
  }
  // Own tokens are only accepted when they will be encrypted at
  // rest; plaintext storage of someone else's token is a no.
  if (!(deps.tokensKey ?? config.tokensKey)) {
    return i.reply(ephemeralPayload(
      'own bots are paused until the host enables encrypted '
      + 'token storage — nothing saved. ask the bot owner.',
      'mybot'));
  }
  if (ownBotsForGuild(botStore.all(), i.guildId).length
    >= MAX_OWN_BOTS_PER_GUILD) {
    return i.reply(ephemeralPayload(
      `this server already has ${MAX_OWN_BOTS_PER_GUILD} own bots `
      + '— remove one first with /mybot remove.', 'mybot'));
  }
  if ((deps.live ?? live).size >= config.maxBots) {
    return i.reply(ephemeralPayload(
      'the army is at capacity right now — nothing saved.', 'mybot'));
  }
  let rec = null;
  try {
    rec = botStore.add({
      token, label, scopeGuildId: i.guildId, addedBy: i.user.id
    });
    const client = await (deps.spawn ?? spawn)(rec);
    if (!client?.user?.id) throw new Error('bot did not come online');
    logEvent('mybot-add', {
      bot: rec.label, detail: `guild ${i.guildId} by ${i.user.id}`
    });
    const inGuild = client.guilds?.cache?.has?.(i.guildId);
    return i.reply(ephemeralPayload(
      `${client.user.username} (${client.user.id}) is in as `
      + `**${rec.label}** — this server only.\n`
      + (inGuild
        ? 'it is already here and talking.'
        : `invite it here: ${armyInviteUrl(client.user.id)}`)
      + '\ntoken stored encrypted. /mybot remove deletes it; '
      + 'resetting the token in the portal kills it instantly.',
      'mybot'));
  } catch (e) {
    if (rec) {
      (deps.kill ?? kill)(rec);
      botStore.remove(rec.id);
    }
    const detail = sanitizeBotText(e.message).split(token)
      .join('«token»');
    return i.reply(ephemeralPayload(
      `could not add that bot: ${detail.slice(0, 200)} — nothing saved.`,
      'mybot'));
  }
}

// --- wake diagnostics (!whynot / !doctor per-bot) -------------------
// chat.js records the last human-message wake decision and exports
// lastWakeDecision() / explainLastWake() / wakeDecisionHistory().
// Field names are read through alias lists so this stays correct
// even if the record shape shifts slightly; anything unknown prints
// as '?' rather than being guessed. Owner prefix commands are not
// supposed to be recorded (chat/mother path excludes them) — if the
// last record IS a command, !whynot says so instead of pretending
// it explains a wake attempt.

function callChatExport(name, ...args) {
  try {
    const fn = chatModule?.[name];
    return typeof fn === 'function' ? fn(...args) : undefined;
  } catch { return undefined; }
}

const pickField = (obj, keys) => {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
};

// Flags may sit top-level or under flags/gates/checks.
function decisionFlag(d, keys) {
  const direct = pickField(d, keys);
  if (direct !== undefined) return direct;
  for (const nest of ['flags', 'gates', 'checks']) {
    const v = pickField(d?.[nest], keys);
    if (v !== undefined) return v;
  }
  return undefined;
}

const flagText = (v) => (v === undefined ? '?'
  : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));

const previewOf = (d, max = 120) => {
  const raw = pickField(d, ['contentPreview', 'preview', 'content', 'text', 'message']);
  if (raw === undefined) return null;
  const flat = String(raw).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const decisionTargets = (d) => {
  const many = pickField(d, ['targets', 'targetLabels', 'bots', 'responders']);
  if (Array.isArray(many) && many.length) {
    return many.map((t) => (t && typeof t === 'object'
      ? (t.label ?? t.displayName ?? t.id ?? '?') : String(t)));
  }
  const one = pickField(d, [
    'targetLabel', 'target', 'targetBot', 'botLabel', 'label',
    'electedLabel', 'responderLabel', 'botId', 'targetId'
  ]);
  if (one === undefined) return [];
  return [one && typeof one === 'object'
    ? (one.label ?? one.displayName ?? one.id ?? '?') : String(one)];
};

const decisionSent = (d) => {
  const v = pickField(d, ['sent', 'replied', 'delivered', 'responded']);
  if (v !== undefined) return v;
  const count = pickField(d, ['sentCount', 'replyCount', 'replies']);
  if (typeof count === 'number') return count > 0;
  return undefined;
};

function formatWakeParse(d) {
  const wake = pickField(d, ['wake', 'parseWake', 'wakeParse', 'parsedWake']);
  const calls = pickField(d, ['nameCalls', 'nameCall', 'calls', 'matches']);
  const parts = [];
  if (wake && typeof wake === 'object') {
    parts.push(`wake ${wake.kind ?? '?'}`
      + `${wake.label ? ` -> ${wake.label}` : ''}`
      + `${wake.phrase ?? wake.wakeName ? ` (said "${wake.phrase ?? wake.wakeName}")` : ''}`);
  } else if (wake !== undefined) parts.push(`wake ${flagText(wake)}`);
  const callList = Array.isArray(calls) ? calls : (calls ? [calls] : []);
  if (callList.length) {
    parts.push(`name calls: ${callList.map((c) => (c && typeof c === 'object'
      ? `${c.label ?? c.targetLabel ?? '?'}${c.phrase ?? c.wakeName ?? c.name ? ` ("${c.phrase ?? c.wakeName ?? c.name}")` : ''}`
      : String(c))).join(', ')}`);
  }
  return parts.length ? parts.join(' · ') : 'no wake/name call matched';
}

function decisionWhen(d) {
  const at = pickField(d, ['at', 'timestamp', 'time', 'ts', 'createdAt']);
  if (at === undefined) return null;
  const ms = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(ms)) return String(at);
  const ago = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return ago < 90 ? `${ago}s ago` : `${Math.round(ago / 60)}m ago`;
}

const isCommandDecision = (d) => {
  if (pickField(d, ['isCommand', 'command']) === true) return true;
  const preview = previewOf(d, 200);
  return Boolean(preview && config.prefix
    && preview.startsWith(config.prefix));
};

// One compact line per decision (doctor per-bot + whynot history).
function decisionLine(d) {
  if (!d || typeof d !== 'object') return 'none recorded';
  const preview = previewOf(d, 48);
  const action = pickField(d, ['action', 'decision', 'outcome', 'result']);
  const reason = pickField(d, ['reason', 'why', 'detail']);
  const reasons = pickField(d, ['reasons']);
  const why = reason ?? (Array.isArray(reasons) ? reasons.join(', ') : reasons);
  const sent = decisionSent(d);
  return `${preview ? `"${preview}"` : '(no content)'}`
    + ` -> ${action ?? '?'}${why ? ` (${why})` : ''}`
    + ` · sent ${flagText(sent)}`;
}

function wakeHistory() {
  const history = callChatExport('wakeDecisionHistory');
  if (Array.isArray(history)) return history.filter(Boolean);
  const last = callChatExport('lastWakeDecision');
  return last && typeof last === 'object' ? [last] : [];
}

// explainLastWake() may return a string, lines, or {text|lines}.
function explainedText() {
  const explained = callChatExport('explainLastWake');
  if (typeof explained === 'string') return explained.trim() || null;
  if (Array.isArray(explained)) {
    return explained.map(String).join('\n').trim() || null;
  }
  if (explained && typeof explained === 'object') {
    const text = pickField(explained, ['text', 'summary', 'explanation']);
    if (typeof text === 'string' && text.trim()) return text.trim();
    if (Array.isArray(explained.lines)) {
      return explained.lines.map(String).join('\n').trim() || null;
    }
  }
  return null;
}

function whynotLines(debug = false) {
  const explained = explainedText();
  const last = callChatExport('lastWakeDecision');
  const d = last && typeof last === 'object' ? last : null;
  if (!d) {
    const lines = [
      'whynot — no wake decision recorded yet'
      + (typeof chatModule?.lastWakeDecision !== 'function'
        ? ' (chat diagnostics not loaded)' : '') + '.',
      'checklist: 1) say "hey zo" (or the bot\'s current name) in a channel the bots can read, '
      + `2) then run ${config.prefix}whynot right after, `
      + `3) ${config.prefix}doctor shows per-bot limited/intent status, `
      + `${config.prefix}names shows every wake name.`
    ];
    if (explained) lines.push(`chat says: ${truncate(explained, 500)}`);
    return lines;
  }
  const p = config.prefix;
  const lines = ['whynot — last recorded message:'];
  if (explained) lines.push(truncate(explained, 600));
  const preview = previewOf(d);
  const when = decisionWhen(d);
  const source = pickField(d, ['source', 'via', 'origin', 'path', 'seenBy']);
  const channelId = pickField(d, ['channelId', 'channel']);
  lines.push(`last: ${preview ? `"${preview}"` : '(no content recorded)'}`
    + `${when ? ` · ${when}` : ''}`
    + ` · source ${source ?? '?'} (mother/army)`
    + `${channelId ? ` · in <#${channelId}>` : ''}`);
  if (isCommandDecision(d)) {
    lines.push(`note: that last record was a ${p} command, not a wake attempt — `
      + `${p}whynot itself should not overwrite the decision; say "hey zo" first, then ${p}whynot.`);
  }
  lines.push(`parse: ${formatWakeParse(d)}`);
  const action = pickField(d, ['action', 'decision', 'outcome', 'result']);
  const reason = pickField(d, ['reason', 'why', 'detail']);
  const reasons = pickField(d, ['reasons']);
  const why = reason ?? (Array.isArray(reasons) ? reasons.join(', ') : reasons);
  const targets = decisionTargets(d);
  lines.push(`action ${action ?? '?'}${why ? ` · reason ${why}` : ''}`
    + ` · target ${targets.length ? targets.join(', ') : 'none'}`
    + ` · sent ${flagText(decisionSent(d))}`);
  lines.push('flags — '
    + `interact ${flagText(decisionFlag(d, ['interact', 'interactOn', 'interactEnabled']))}`
    + ` · allowlist ${flagText(decisionFlag(d, ['allowlist', 'allowlisted', 'channelAllowed', 'textGate', 'allowed']))}`
    + ` · asleep ${flagText(decisionFlag(d, ['asleep', 'sleeping', 'sleep']))}`
    + ` · cooldown ${flagText(decisionFlag(d, ['cooldown', 'onCooldown', 'cooldownMs', 'cooldownRemainingMs']))}`
    + ` · budget ${flagText(decisionFlag(d, ['budget', 'budgetOk', 'budgetRemaining', 'withinBudget']))}`
    + ` · limited ${flagText(decisionFlag(d, ['limited', 'membersLimited']))}`);
  if (debug) {
    const history = wakeHistory();
    if (history.length > 1) {
      lines.push('recent decisions:');
      for (const entry of history.slice(-5)) {
        lines.push(`  ${decisionLine(entry)}`);
      }
    }
    let raw;
    try { raw = JSON.stringify(d); } catch { raw = null; }
    if (raw) lines.push(`raw: ${truncate(raw, 1200)}`);
  } else {
    lines.push(`(${p}whynot debug for recent decisions + raw record)`);
  }
  return lines;
}

// Per-bot doctor lines: online, intent/limited status, wake names,
// and the last recorded name-call decision targeting that bot.
function doctorBotLines(guildId) {
  const history = wakeHistory();
  const lines = ['per-bot —'];
  for (const rec of store.all()) {
    const online = live.has(rec.id);
    const intent = rec.limited
      ? 'limited=no Message Content'
      : rec.membersLimited
        ? 'membersLimited=no GuildMembers'
        : 'full';
    let wakes = [];
    try {
      wakes = interactWakeNames(rec, { guildId }) ?? [];
    } catch { wakes = []; }
    const wakeSummary = wakes.length
      ? truncate(wakes.slice(0, 4).join(', '), 80)
        + (wakes.length > 4 ? ` (+${wakes.length - 4})` : '')
      : 'none known';
    const mine = [...history].reverse().find((d) => {
      const targets = decisionTargets(d).map((t) => String(t).toLowerCase());
      const calls = pickField(d, ['nameCalls', 'nameCall', 'calls', 'matches']);
      const callLabels = (Array.isArray(calls) ? calls : calls ? [calls] : [])
        .map((c) => String(c?.label ?? c?.targetLabel ?? '').toLowerCase());
      const wake = pickField(d, ['wake', 'parseWake', 'wakeParse', 'parsedWake']);
      if (wake && typeof wake === 'object' && wake.label) {
        callLabels.push(String(wake.label).toLowerCase());
      }
      const keys = [rec.label, rec.displayName, rec.id, rec.discordId]
        .filter(Boolean).map((v) => String(v).toLowerCase());
      return keys.some((k) => targets.includes(k) || callLabels.includes(k));
    });
    lines.push(`bot ${rec.label} — ${online ? 'online' : 'offline'}`
      + ` · ${intent}${online ? '' : ' (last known)'}`
      + ` · wakes: ${wakeSummary}`
      + ` · last name-call: ${mine ? decisionLine(mine) : 'none recorded'}`);
  }
  if (lines.length === 1) lines.push('bot — pool empty');
  return lines;
}

// Bleed command UI (src/ui.js): every prefix-command reply goes
// out as a Components V2 container when discord.js supports it,
// else a classic no-color embed. Plain titles per command for
// structured multi-line output; small replies description-only.
const UI_BUILDERS = {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ContainerBuilder: discordBuilders.ContainerBuilder,
  TextDisplayBuilder: discordBuilders.TextDisplayBuilder,
  MediaGalleryBuilder: discordBuilders.MediaGalleryBuilder,
  MediaGalleryItemBuilder: discordBuilders.MediaGalleryItemBuilder,
  MessageFlags: discordBuilders.MessageFlags
};
const COMMAND_TITLES = {
  help: 'commands', doctor: 'doctor', whynot: 'whynot',
  status: 'status', profile: 'profile', leaderboard: 'leaderboard',
  names: 'bots', personality: 'personality',
  relationships: 'relationships', activity: 'activity',
  events: 'events', systems: 'systems', engine: 'engine',
  channels: 'channels', group: 'groups', preset: 'presets',
  memory: 'memory', receipts: 'receipts', logs: 'logs',
  schedule: 'schedules', sleep: 'sleep', presence: 'presence',
  welcome: 'welcome', slang: 'slang', trend: 'trends',
  alerts: 'alerts', backup: 'backups', voice: 'voice',
  setup: 'setup', aikey: 'aikey', mybot: 'mybot', whitelist: 'whitelist',
  migrate: 'server migration', setinvite: 'server migration',
  setmessage: 'server migration', startdm: 'server migration',
  stopdm: 'server migration', addbot: 'server migration',
  ragebait: 'ragebait', vcjoin: 'vc join', jtc: 'join-to-create'
};

function commandReplyPayload(payload, cmd) {
  if (typeof payload === 'string') {
    const text = payload.replace(/\s*\|\|\|\s*/g, ' ').trim() || 'ok';
    const multiline = text.includes('\n');
    return commandPayload(text, {
      title: multiline ? (COMMAND_TITLES[cmd] ?? cmd) : null,
      builders: UI_BUILDERS
    });
  }
  if (payload && typeof payload === 'object') {
    if (typeof payload.content === 'string'
      && !payload.embeds && !payload.components) {
      const { content, ephemeral, flags, ...rest } = payload;
      const bleed = commandPayload(content, {
        title: content.includes('\n')
          ? (COMMAND_TITLES[cmd] ?? cmd) : null,
        builders: UI_BUILDERS,
        ephemeral: Boolean(ephemeral)
      });
      return {
        ...bleed,
        ...rest,
        ...(bleed.flags || flags
          ? { flags: (bleed.flags ?? 0) | (flags ?? 0) } : {})
      };
    }
    return stripEmbedChrome(payload);
  }
  return payload;
}

// Reply with structured lines chunked into bleed payloads: title
// (+ page indicator in the title, never a footer), one field per
// item, <=25 fields and under the V2/embed text caps per message.
async function replyChunked(msg, lines, title = null) {
  const flat = [];
  for (const line of lines) {
    const s = String(line);
    if (s.length <= 1000) flat.push(s);
    else for (let i = 0; i < s.length; i += 1000) flat.push(s.slice(i, i + 1000));
  }
  const chunks = [];
  let chunk = [];
  let size = 0;
  for (const line of flat) {
    if (chunk.length && (chunk.length >= 25
      || size + line.length + 24 > 3600)) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(line);
    size += line.length + 24;
  }
  if (chunk.length) chunks.push(chunk);
  for (const [i, part] of chunks.entries()) {
    const heading = title
      ? (chunks.length > 1 ? `${title} (${i + 1}/${chunks.length})` : title)
      : null;
    await msg.reply(bleedPayload(
      commandOptions(part.join('\n'), { title: heading }),
      { builders: UI_BUILDERS }));
  }
}


// --- v3 helpers ---------------------------------------------------
// Owner commands run anywhere (incl. disallowed channels/DMs);
// the allowlist only gates where BOTS speak/join. Every bot-action
// command below checks textGate/voiceGate (+ group restriction)
// before making a bot talk or join, and explains instead of
// silently doing nothing.

const botName = (rec) => rec?.displayName ?? rec?.label ?? rec?.id ?? '?';

// Local engine (src/engine.js) is built alongside this file; load
// it lazily + defensively so commands never crash if it is absent
// or mid-rewrite. API: ensureEngineState/engineStats/
// recordOpenLoop/resumeOpenLoop/retentionDecision/forgetEngineUser.
let engineMod = null;
async function loadEngine() {
  if (engineMod) return engineMod;
  try { engineMod = await import('./engine.js'); }
  catch { engineMod = null; } // retry next call, never cache failure
  if (engineMod?.ensureEngineState) {
    try {
      callEngine(engineMod.ensureEngineState, { state, opts: { state } });
    } catch { /* guarded */ }
  }
  return engineMod;
}

function formatStatsObject(obj, depth = 0) {
  if (!obj || typeof obj !== 'object') return String(obj ?? 'none');
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    if (Array.isArray(v)) parts.push(`${k} ${v.length}`);
    else if (typeof v === 'object') {
      if (depth < 1) {
        const inner = formatStatsObject(v, depth + 1);
        if (inner && inner !== 'none') parts.push(`${k}: ${inner}`);
      }
    } else if (typeof v === 'number' || typeof v === 'string'
      || typeof v === 'boolean') parts.push(`${k} ${v}`);
    if (parts.length >= 14) break;
  }
  return parts.join(' · ') || 'none';
}

async function engineStatsLine() {
  const mod = await loadEngine();
  if (!mod?.engineStats) {
    const slice = state.engine ?? state.dialogue ?? null;
    return slice
      ? `engine — ${formatStatsObject(slice)}`
      : 'engine — not loaded yet (no stats)';
  }
  try {
    const stats = callEngine(mod.engineStats, { state, opts: { state } });
    return `engine — ${formatStatsObject(stats)}`;
  } catch (e) {
    return `engine — stats unavailable (${e.message})`;
  }
}

const guildAccess = (guildId) =>
  guildId ? guildV3State(state, guildId).channelAccess : null;

const relevantGroups = (guildId) => listGroups(state, guildId ?? null);

// Allowlist conflicts: jtc lobby / welcome / group home+vc+channel
// restrictions that fall outside the guild allowlist.
function conflictsFor(guildId) {
  if (!guildId) return [];
  const g = guildCfg(guildId);
  const access = normalizeChannelAccess(g.channelAccess);
  const groups = relevantGroups(guildId);
  const warnings = channelAccessConflicts(access, {
    jtcChannelId: normalizeJtc(g.jtc)?.channelId ?? null,
    welcomeChannelId: g.welcome?.channelId ?? null,
    homeChannelIds: groups.map((x) => x.settings?.homeChannelId)
      .filter(Boolean)
  });
  if (access.mode === 'allowlist') {
    for (const group of groups) {
      const vcId = group.settings?.vcChannelId;
      if (vcId && !voiceGate(state, guildId, vcId)) {
        warnings.push(`group ${group.name} vc <#${vcId}> is not in the voice allowlist — summon/jtc there will refuse`);
      }
      for (const kind of ['text', 'voice']) {
        for (const id of group.settings?.channels?.[kind] ?? []) {
          const ok = kind === 'text'
            ? textGate(state, guildId, id) : voiceGate(state, guildId, id);
          if (!ok) {
            warnings.push(`group ${group.name} ${kind} channel <#${id}> is outside the guild allowlist — that restriction can never match`);
          }
        }
      }
    }
  }
  return [...new Set(warnings)];
}

const conflictSuffix = (guildId) => {
  const warnings = conflictsFor(guildId);
  return warnings.length
    ? `\n⚠️ ${warnings.join('\n⚠️ ')}` : '';
};

// Discord channel type -> allowlist kind. Threads count as text.
function channelKindOf(channel) {
  if (!channel) return null;
  const t = channel.type;
  if (t === 2 || t === 13) return 'voice'; // GuildVoice/StageVoice
  if ([0, 5, 10, 11, 12, 15, 16].includes(t)) return 'text';
  if (channel.isVoiceBased?.()) return 'voice';
  if (channel.isTextBased?.() && !channel.isDMBased?.()) return 'text';
  return null; // category etc.
}
const isThreadChannel = (channel) =>
  [10, 11, 12].includes(channel?.type) || Boolean(channel?.isThread?.());

// Parse channel refs from command tokens: <#id>, raw ids,
// text:<#id>/voice:<#id> (comma lists ok). Bare refs are typed
// from the guild cache; unknown ids are reported, never guessed.
// A thread expands to thread + parent (both text) so whichever id
// a gate checks, the decision matches.
function parseChannelRefs(tokens, guild) {
  const refs = [];
  const unknown = [];
  const seen = new Set();
  const push = (id, kind, channel) => {
    const key = `${kind}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ id, kind, channel: channel ?? null });
  };
  for (const rawToken of tokens ?? []) {
    for (const token of String(rawToken).split(',').filter(Boolean)) {
      const prefixed = token.match(/^(text|voice|vc)[:=](.+)$/i);
      const wantKind = prefixed
        ? (prefixed[1].toLowerCase() === 'text' ? 'text' : 'voice')
        : null;
      const body = prefixed ? prefixed[2] : token;
      const id = normalizeChannelId(body);
      if (!id || !/^\d+$/.test(id)) { unknown.push(token); continue; }
      const channel = guild?.channels?.cache?.get(id) ?? null;
      if (!channel) {
        // Prefixed id not in cache: owner typed the kind on
        // purpose (maybe cache miss) — accept but flag it.
        if (wantKind) { push(id, wantKind, null); unknown.push(`${token} (not in cache, taken as ${wantKind})`); }
        else unknown.push(token);
        continue;
      }
      const kind = channelKindOf(channel);
      if (!kind) { unknown.push(`${token} (not a text/voice channel)`); continue; }
      // Detected type wins over a wrong prefix.
      push(id, kind, channel);
      if (isThreadChannel(channel) && channel.parentId) {
        push(channel.parentId, 'text',
          guild?.channels?.cache?.get(channel.parentId) ?? null);
      }
    }
  }
  return { refs, unknown };
}

// Text gate for a message/channel, thread-parent aware.
function textAllowedHere(guildId, channelId, group = null, channel = null) {
  if (!guildId || !channelId) return true;
  if (textGate(state, guildId, channelId, group)) return true;
  if (channel && isThreadChannel(channel) && channel.parentId) {
    return textGate(state, guildId, channel.parentId, group);
  }
  return false;
}

// Voice gate, JTC-temp aware: a temp vc inherits its lobby's
// allowance (temps are created under the lobby, never listed).
function voiceAllowedHere(guildId, channelId, group = null) {
  if (!guildId || !channelId) return true;
  if (voiceGate(state, guildId, channelId, group)) return true;
  if (jtcTemps.has(channelId)) {
    const lobbyId = normalizeJtc(guildCfg(guildId).jtc)?.channelId;
    if (lobbyId) return voiceGate(state, guildId, lobbyId, group);
  }
  return false;
}

// Humans actually in a VC, counted from BOTH channel.members and
// the guild voice-state cache (either can lag an external temp
// move; the temp owner must never count as absent while present).
export function humansInChannel(guild, channelId) {
  if (!guild || !channelId) return [];
  const ids = new Set();
  const channel = guild.channels?.cache?.get(channelId);
  for (const m of channel?.members?.values?.() ?? []) {
    if (!m.user?.bot) ids.add(m.id);
  }
  for (const vs of guild.voiceStates?.cache?.values?.() ?? []) {
    if (vs.channelId === channelId && vs.member && !vs.member.user?.bot) {
      ids.add(vs.id);
    }
  }
  return [...ids];
}

const voiceBlacklistedHere = (guildId, channelId) => Boolean(guildId
  && channelId
  && isBlacklisted(state.guilds?.[guildId]?.channelAccess, channelId));

// External J2C lobby (Bleed "join to create") or our own JTC
// lobby? Registered lobby, lobby-like channel name, or the
// configured lobby id. Seeing one registers it (adoptedAt is
// the fallback wait clock) so every sweep/move agrees.
function lobbyInfoHere(guild, guildId, channelId) {
  if (!guildId || !channelId) return { isLobby: false, adoptedAt: null };
  const channel = guild?.channels?.cache?.get(channelId) ?? null;
  const ownLobbyId = normalizeJtc(guildCfg(guildId).jtc)?.channelId;
  const isLobby = externalLobbies.has(channelId)
    || channelId === ownLobbyId
    || looksLikeJtcLobby({ name: channel?.name });
  if (!isLobby) return { isLobby: false, adoptedAt: null };
  const entry = adoptExternalLobby({
    channelId, guildId, name: channel?.name ?? null
  });
  return { isLobby: true, adoptedAt: entry?.adoptedAt ?? null };
}

// May a bot JOIN/stay in this VC? Allowlisted, our JTC temp, or
// someone else's temp (Bleed voicemaster) with a human present —
// external temps are never on the allowlist, and refusing /
// evicting there is what bounced bots out of "1umk's channel".
// Blacklist and unapproved server always refuse. A group channel
// restriction still intersects.
function voiceJoinAllowedHere(guildId, channelId, group = null, guild = null) {
  if (!guildId || !channelId) return true;
  if (!guildApproved(state, guildId)) return false;
  if (voiceBlacklistedHere(guildId, channelId)) return false;
  if (voiceAllowedHere(guildId, channelId, group)) return true;
  if (group && !voiceGate(state, guildId, channelId, group)
    && !(jtcTemps.has(channelId)
      && voiceGate(state, guildId,
        normalizeJtc(guildCfg(guildId).jtc)?.channelId, group))) {
    return false; // squad restriction is explicit, humans don't override
  }
  const g = guild ?? [...live.values()]
    .map((c) => c.guilds?.cache?.get(guildId)).find(Boolean) ?? null;
  if (humansInChannel(g, channelId).length > 0) {
    adoptExternalTemp({ channelId, guildId });
    return true;
  }
  return externalTemps.has(channelId);
}

const blockedText = (channelId, group = null) =>
  `bots are not allowed to talk in <#${channelId}>`
  + `${group ? ` for group ${group.name}` : ''} (channel allowlist`
  + `${group ? '/group restriction' : ''}). allow it with `
  + `${config.prefix}channels allow <#${channelId}>`
  + `${group ? ` or fix ${config.prefix}group set ${group.name} channels` : ''}, `
  + 'or run this in an allowed channel. owner commands still work here.';

const blockedVoice = (channelId, group = null) =>
  `bots are not allowed in <#${channelId}>`
  + `${group ? ` for group ${group.name}` : ''} (voice allowlist`
  + `${group ? '/group restriction' : ''}). allow it first: `
  + `${config.prefix}channels allow <#${channelId}>`
  + `${group ? ` / ${config.prefix}group set ${group.name} channels voice:<#${channelId}>` : ''}.`;

// Bots sitting in a now-disallowed VC leave — per guild slot.
// Blacklisted/unapproved evicts instantly; a mere allowlist miss
// (external Bleed temp) never evicts while a human is present,
// inside the join grace, or inside a J2C lobby wait (empty of
// humans by design, external move to a temp still pending).
// Our JTC temps inherit the lobby.
export function enforceVoiceAllowlist(guildId = null) {
  let left = 0;
  for (const rec of store.all()) {
    const client = live.get(rec.id);
    if (!client?.user?.id) continue;
    for (const slot of voiceSlotsOf(client)) {
      const gid = slot.guildId;
      const channelId = slot.channelId;
      if (!gid || !channelId || (guildId && gid !== guildId)) continue;
      if (voiceAllowedHere(gid, channelId)) continue;
      if (!guildApproved(state, gid)) {
        leave(client, 'unapproved-server', gid); left++; continue;
      }
      if (voiceBlacklistedHere(gid, channelId)) {
        leave(client, 'blacklisted', gid); left++; continue;
      }
      const guild = client.guilds?.cache?.get(gid) ?? null;
      const lobby = lobbyInfoHere(guild, gid, channelId);
      if (humansInChannel(guild, channelId).length > 0) {
        if (!lobby.isLobby) adoptExternalTemp({ channelId, guildId: gid });
        continue;
      }
      if (inVoiceGrace(client, Date.now(), gid)) continue;
      if (lobbyWaitState({
        isLobby: lobby.isLobby, joinedAt: slot.joinedAt,
        lobbyAdoptedAt: lobby.adoptedAt
      }).waiting) continue;
      leave(client, 'channel-not-allowed', gid);
      left++;
    }
  }
  return left;
}

// Resolve a bot from tokens, longest display-name match first
// ("!personality big friday dry" -> bot "big friday").
function resolveBotLoose(tokens, start = 0) {
  const list = (tokens ?? []).slice(start);
  for (let n = list.length; n >= 1; n--) {
    const rec = resolveBot(store.all(), list.slice(0, n).join(' '));
    if (rec) return { rec, used: n };
  }
  return { rec: null, used: 0 };
}

function familiaritySummary(rec) {
  const rows = Object.values(state.familiarity ?? {})
    .filter((e) => String(e?.botId) === String(rec.id));
  if (!rows.length) return 'knows nobody yet';
  const close = rows.filter((e) => (e.count ?? 0) >= 25).length;
  const regular = rows.filter((e) => (e.count ?? 0) >= 5
    && (e.count ?? 0) < 25).length;
  const top = [...rows].sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  return `knows ${rows.length} people (${close} close, ${regular} regular)`
    + `${top?.name ? `, most with ${top.name} (${top.count}x)` : ''}`;
}

function relationshipLines(rec, limit = 3) {
  const { allies, rivals } = rivalsOf(state, rec.id,
    { limit, records: store.all() });
  const fmt = (r) => {
    const other = store.byId(r.botId);
    return `${other ? botName(other) : r.botId} `
      + `(affinity ${r.affinity.toFixed(2)}, rivalry ${r.rivalry.toFixed(2)})`;
  };
  return {
    allies: allies.map(fmt),
    rivals: rivals.map(fmt)
  };
}

function personalityDetail(rec) {
  const profile = effectivePersonality(state, rec);
  if (syncPersonalityDrift(state, rec)) {
    store.update(rec.id, { personality: rec.personality });
  }
  const mood = moodFor(state, rec.id);
  const goal = goalFor(state, rec, { timeZone: config.sleepTz });
  const rel = relationshipLines(rec);
  const driftBits = Object.entries(profile.drift ?? {})
    .filter(([, v]) => Math.abs(v) >= 0.01)
    .map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v.toFixed(2)}`);
  return [
    `${botName(rec)} — ${describePersonality(profile)}`,
    `drift ${driftBits.length ? driftBits.join(', ') : 'none'} · mood ${mood.mood}`
      + `${mood.cause ? ` (${mood.cause})` : ''} · today: ${describeGoal(goal)}`
      + `${goal.done ? ' (done)' : ''}`,
    `familiarity — ${familiaritySummary(rec)}`,
    `allies ${rel.allies.join(', ') || 'none'} · rivals ${rel.rivals.join(', ') || 'none'}`
  ].join('\n');
}

// Who leads a group right now among live bots. Owner-explicit
// actions wake sleepers, so asleep only disqualifies when
// wake=false (status display / non-owner JTC).
function leaderRecFor(group, { wake = false } = {}) {
  const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
  const candidates = groupRecords(group).map((rec) => ({
    id: rec.id, rec,
    asleep: !wake && !awakeIds.has(rec.id),
    offline: !live.has(rec.id)
  }));
  const found = groupActingLeader(group, candidates);
  return found?.rec ?? null;
}

function markLeader(group, recs, kind = 'banter') {
  const lead = leaderRecFor(group, { wake: true });
  markActivityFor(recs, kind, 5 * 60_000);
  if (lead) markActivity(lead.id, kind, 10 * 60_000);
  return lead;
}

const groupPool = (group) => orderByLeader(group,
  [...live.entries()]
    .filter(([id]) => group.memberIds.includes(id))
    .map(([id, client]) => {
      const rec = store.byId(id) ?? client.jarvis;
      return { id, label: rec?.label, client, rec };
    })
    .filter((e) => e.rec));

function archetypeCounts() {
  const counts = {};
  for (const rec of store.all()) {
    const id = effectivePersonality(state, rec).archetype;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
}

function leadersLine(guildId) {
  const groups = relevantGroups(guildId);
  if (!groups.length) return 'leaders — no groups';
  return `leaders — ${groups.map((g) => {
    const leader = leaderOf(g, store.all());
    const acting = leaderRecFor(g);
    const leaderName = leader && typeof leader === 'object'
      ? botName(leader) : leader ?? 'none';
    return `${g.name}: ${leaderName}`
      + `${acting && acting.id !== g.leaderId ? ` (acting ${botName(acting)})` : ''}`;
  }).join(' · ')}`;
}

// Start/end an activity event + announce via a live bot when the
// channel allows bot speech. Returns the event/recap or null.
async function announceAsBot(guildId, channel, text) {
  if (!channel || !text) return false;
  if (guildId && !textAllowedHere(guildId, channel.id, null, channel)) {
    return false;
  }
  const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
  const entry = [...live.entries()]
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .find((e) => e.rec && awakeIds.has(e.id)
      && (!guildId || e.client.guilds?.cache?.has(guildId)))
    ?? [...live.entries()]
      .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
      .find((e) => e.rec
        && (!guildId || e.client.guilds?.cache?.has(guildId)));
  if (!entry) return false;
  return Boolean(await sendAsBot(entry.client, entry.rec, channel, text, 'event'));
}

async function startEventHere(guildId, type, channel = null) {
  const activity = guildActivity(state, guildId);
  if (!activity || !EVENT_TYPES[type]) return null;
  ensureActivityState(activity);
  if (activity.events.active
    && activity.events.active.type !== type) {
    endEvent(activity);
  }
  const event = startEvent(activity, type, {
    force: true, channelId: channel?.id ?? null
  });
  saveState();
  if (event && channel) {
    await announceAsBot(guildId, channel, event.announcement);
  }
  return event;
}

async function endEventHere(guildId, channel = null) {
  const activity = guildActivity(state, guildId);
  if (!activity) return null;
  ensureActivityState(activity);
  const done = endEvent(activity);
  saveState();
  if (done && channel) {
    await announceAsBot(guildId, channel, done.recap);
  }
  return done;
}


// --- voice profiles -------------------------------------------------
// src/voice-profile.js (pure, built alongside): VOICE_PRESETS,
// normalizeVoiceProfile, voiceProfileFor(bot), setVoiceTrait(bot,
// trait, value), describeVoiceProfile, spokenText(text),
// createSpeechLock, voiceTestLine. Loaded lazily + defensively so
// commands degrade to pitch-only TTS if it is absent/mid-rewrite.
let voiceMod = null;
async function loadVoiceProfile() {
  if (voiceMod) return voiceMod;
  try { voiceMod = await import('./voice-profile.js'); }
  catch { voiceMod = null; }
  return voiceMod;
}

function voiceProfileOf(rec) {
  try {
    return voiceMod?.voiceProfileFor?.(rec)
      ?? voiceProfileForBot(rec);
  } catch {
    return { pitch: rec?.pitch ?? 1 };
  }
}

function describeVoice(rec) {
  const profile = voiceProfileOf(rec);
  try {
    const described = voiceMod?.describeVoiceProfile?.(profile)
      ?? voiceMod?.describeVoiceProfile?.(rec);
    if (described) return String(described);
  } catch { /* fall through */ }
  const bits = Object.entries(profile ?? {})
    .filter(([, v]) => v != null && typeof v !== 'object')
    .map(([k, v]) => `${k} ${v}`);
  return bits.join(' · ') || `pitch ${rec?.pitch ?? 1}`;
}

const spoken = (text) => {
  try {
    return String(voiceMod?.spokenText?.(text) ?? text);
  } catch { return String(text ?? ''); }
};

// Speak with the bot's individual profile: voice.js speak()
// takes pitch-or-profile third and {priority, leader, channelId,
// guildId} fourth (speech lock + queue priority live there).
function speakWithProfile(client, rec, text, opts = {}) {
  const profile = voiceProfileOf(rec);
  return speak(client, truncate(spoken(text), MAX_SAY_CHARS),
    profile, opts);
}

// Persist a voice change: rec.voice (normalized) + rec.pitch
// synced so every pitch-only caller stays correct.
function persistVoice(rec, rawProfile) {
  let profile = rawProfile;
  try {
    profile = voiceMod?.normalizeVoiceProfile?.(rawProfile, rec)
      ?? voiceMod?.normalizeVoiceProfile?.(rawProfile)
      ?? rawProfile;
  } catch { profile = rawProfile; }
  if (!profile || typeof profile !== 'object') profile = { ...(rec.voice ?? {}) };
  const pitch = Number(profile.pitch) || rec.pitch || 1;
  profile = { ...profile, pitch };
  store.update(rec.id, {
    voice: profile,
    pitch: clamp(pitch, 0.5, 2)
  });
  return store.byId(rec.id);
}

// setVoiceTrait adapter: accept {ok, voice|profile, error},
// a bare profile object, or in-place mutation of rec.voice.
function applyVoiceTrait(rec, trait, value) {
  if (!voiceMod?.setVoiceTrait) {
    // Pitch-only fallback until the module lands.
    if (trait === 'pitch') {
      const n = Number(value);
      if (!Number.isFinite(n)) return { ok: false, error: 'pitch must be a number' };
      return { ok: true, rec: persistVoice(rec, { ...(rec.voice ?? {}), pitch: clamp(n, 0.5, 2) }) };
    }
    return { ok: false, error: 'voice profiles not loaded yet — try again in a moment' };
  }
  let result;
  try { result = voiceMod.setVoiceTrait(rec, trait, value); }
  catch (e) { return { ok: false, error: e.message }; }
  if (result && typeof result === 'object' && result.ok === false) {
    return { ok: false, error: result.error ?? `could not set ${trait}` };
  }
  const profile = result?.voice ?? result?.profile
    ?? (result && typeof result === 'object' && !('ok' in result)
      ? result : rec.voice);
  return { ok: true, rec: persistVoice(rec, profile) };
}

// One-at-a-time speech for VC pack: module lock when its shape is
// recognizable, else a local promise chain. Leader lines enqueue
// first because the cast is leader-ordered.
let speechChain = Promise.resolve();
let moduleSpeechLock = null;
function withSpeechLock(fn) {
  if (voiceMod?.createSpeechLock && !moduleSpeechLock) {
    try { moduleSpeechLock = voiceMod.createSpeechLock(); }
    catch { moduleSpeechLock = null; }
  }
  const lock = moduleSpeechLock;
  if (lock && typeof lock.run === 'function') return lock.run(fn);
  if (lock && typeof lock.withLock === 'function') return lock.withLock(fn);
  if (typeof lock === 'function') return lock(fn);
  const run = speechChain.then(fn, fn);
  speechChain = run.catch(() => {});
  return run;
}

// VC pack sessions run from commands (voice-primary), so target
// stop/uncle is wired through trackMessage below.
const vcPackSessions = new Map(); // channelId -> {session, targetId}
function stopVcPacks() {
  let n = 0;
  for (const { session } of vcPackSessions.values()) {
    session.stop?.();
    n++;
  }
  vcPackSessions.clear();
  return n;
}

// Voice pack: bots join the target's VC and roast aloud in turn
// (leader opens). Text channel gets a dry opener/closer summary
// only — no double spam. If TTS queueing fails for a line, that
// line posts as text instead.
async function runVcPack(msg, pool, target, rounds, {
  group = null, vc, textAllowed = true
} = {}) {
  await loadVoiceProfile();
  if (vcPackSessions.has(msg.channelId) || packCount() > 0) return 'busy';
  const castPool = pool.slice(0, 8); // leader-first when grouped
  const cast = castPool.map((e) => e.rec).filter(Boolean);
  if (!cast.length) return 'empty';
  wakeBots(cast);
  markActivityFor(cast, 'pack', 5 * 60_000);
  if (cast[0]) markActivity(cast[0].id, 'pack', 10 * 60_000);
  const brought = await joinBots(vc.id, cast,
    { guildId: msg.guildId, group });
  if (!brought) return 'empty';
  const session = createPackSession({
    target, bots: cast, rounds,
    vibe: msg.guildId ? cfg(msg.channelId, msg.guildId)?.vibe ?? 'normal' : 'normal'
  });
  if (!session) return 'empty';
  vcPackSessions.set(msg.channelId, { session, targetId: target.id });
  const byLabel = new Map(castPool.map((e) => [e.rec.label, e]));
  let spokenLines = 0;
  let textFallbacks = 0;
  try {
    if (textAllowed) {
      const lead = castPool[0];
      await sendAsBot(lead.client, lead.rec, msg.channel,
        `pack in vc. ${target.name} volunteered, apparently`, 'pack')
        .catch(() => null);
    }
    let guard = 0;
    while (!session.ended && guard++ < 40) {
      const entry = session.next();
      if (!entry) break;
      const found = byLabel.get(entry.label) ?? castPool[0];
      const queued = await withSpeechLock(async () => {
        const ok = speakWithProfile(found.client, found.rec, entry.text, {
          leader: found.rec.id === cast[0]?.id,
          priority: found.rec.id === cast[0]?.id ? 'leader' : undefined,
          channelId: vc.id, guildId: msg.guildId
        });
        if (ok) {
          // Hold the lock roughly for the line's spoken length so
          // bots roast in turn instead of over each other.
          const profile = voiceProfileOf(found.rec);
          const rate = Number(profile?.rate) || 1;
          const ms = clamp(
            1100 + (entry.text.length * 52) / Math.max(0.5, rate),
            1500, 7500);
          await sleep(ms);
        }
        return ok;
      });
      if (queued) spokenLines++;
      else {
        textFallbacks++;
        if (textAllowed) {
          await sendAsBot(found.client, found.rec, msg.channel,
            entry.text, 'pack').catch(() => null);
        }
      }
      if (entry.role === 'closer') break;
    }
  } finally {
    if (vcPackSessions.get(msg.channelId)?.session === session) {
      vcPackSessions.delete(msg.channelId);
    }
  }
  if (textAllowed && spokenLines > 0) {
    const lead = castPool[0];
    await sendAsBot(lead.client, lead.rec, msg.channel,
      textFallbacks
        ? `pack done. ${spokenLines} lines in vc, ${textFallbacks} had to type`
        : 'pack done. vc heard all of it', 'pack').catch(() => null);
  }
  return 'done';
}

// --- Pfp helpers -------------------------------------------------------
// Discord rate-limits avatar changes to roughly 2/hour per bot, so
// every failure path says so plainly instead of a raw API error.
const avatarUrlOf = (client) =>
  client?.user?.avatarURL?.({ size: 512 })
  ?? client?.user?.displayAvatarURL?.({ size: 512 }) ?? null;

function captureOriginalAvatar(rec, client) {
  if (rec.originalAvatarCaptured) return;
  store.update(rec.id, {
    originalAvatarUrl: client?.user?.avatarURL?.({ size: 1024 }) ?? null,
    originalAvatarCaptured: true
  });
}

async function setBotPfp(rec, image, sourceUrl) {
  const client = live.get(rec.id);
  if (!client) return { ok: false, error: `${rec.label} is offline` };
  captureOriginalAvatar(rec, client);
  try {
    await client.user.setAvatar(image.buffer);
    store.update(rec.id, { customAvatarUrl: sourceUrl });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: formatAvatarError(e) };
  }
}

async function resetBotPfp(rec) {
  const client = live.get(rec.id);
  if (!client) return { ok: false, error: `${rec.label} is offline` };
  if (!rec.originalAvatarCaptured) {
    return { ok: false, error: `${rec.label} still has its original pfp — nothing to reset` };
  }
  try {
    if (rec.originalAvatarUrl) {
      const image = await fetchAvatarImage(rec.originalAvatarUrl);
      await client.user.setAvatar(image.buffer);
    } else {
      await client.user.setAvatar(null); // back to default avatar
    }
    store.update(rec.id, { customAvatarUrl: null });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message?.includes('rate-limit')
      ? e.message : formatAvatarError(e) };
  }
}

const firstAttachment = (msg) =>
  msg.attachments?.first?.()
  ?? [...(msg.attachments?.values?.() ?? [])][0] ?? null;

// !whitelist list|approve|deny|remove <guildId> — bot-owner backup
// for server access (the Servers page is the main surface).
// Works in DMs and in pending servers; approve/deny/remove with
// no id act on the current server. Every change is audit-logged.
export async function handleWhitelistCommand(msg, rest = [], deps = {}) {
  const prefix = deps.prefix ?? config.prefix;
  const st = deps.state ?? state;
  const save = deps.save ?? saveState;
  if (String(msg.author?.id) !== String(deps.botOwnerId ?? config.ownerId)) {
    return msg.reply('owner only.');
  }
  const parsed = parseWhitelistCommand(rest);
  if (!parsed.action) {
    return msg.reply(`usage: ${prefix}whitelist ${parsed.usage}`);
  }
  if (parsed.action === 'list') {
    const summary = whitelistSummary(st);
    const lines = [
      `servers — ${summary.approved} approved · ${summary.pending} pending · ${summary.denied} denied`
        + ` · auto-leave ${summary.config.autoLeave ? `on (${summary.config.graceHours}h)` : 'off'}`,
      ...formatWhitelistList(st, { guildId: parsed.guildId ?? null })
    ];
    if (typeof deps.replyLines === 'function') {
      return deps.replyLines(msg, lines);
    }
    return msg.reply(lines.join('\n'));
  }
  const guildId = parsed.guildId ?? msg.guildId ?? null;
  if (!guildId) {
    return msg.reply(
      `usage: ${prefix}whitelist ${parsed.action} <guildId> (or run it in that server)`);
  }
  const name = deps.guildName
    ?? (String(msg.guildId) === String(guildId) ? msg.guild?.name : null)
    ?? st.serverWhitelist?.[guildId]?.name ?? null;
  const by = String(msg.author.id);
  if (parsed.action === 'remove') {
    const removed = removeWhitelist(st, guildId, { by });
    if (!removed) {
      return msg.reply(`no whitelist record for ${guildId}.`);
    }
    save();
    logEvent('whitelist-remove', { detail: `guild ${guildId} by ${by}` });
    return msg.reply(
      `removed ${name ?? guildId} (${guildId}) — bots stay silent there until approved again.`);
  }
  const status = parsed.action === 'approve' ? 'approved' : 'denied';
  const entry = setWhitelistStatus(st, guildId, status, {
    by, name, ownerId: msg.guild?.ownerId ?? null
  });
  if (!entry) return msg.reply(`bad guild id: ${guildId}`);
  save();
  logEvent(`whitelist-${parsed.action}`, {
    detail: `guild ${guildId} by ${by}`
  });
  return msg.reply(status === 'approved'
    ? `approved ${entry.name ?? guildId} (${guildId}) — the army can talk there now.`
    : `denied ${entry.name ?? guildId} (${guildId}) — bots stay silent there.`);
}

// !migrate — invite-DM campaign (src/migration.js, Wrd verbs).
// Bot owner OR the verified owner of the old guild only; admins
// are refused inside the runner's authorization. No kicks or
// bans anywhere: members get the new server's invite by DM.
// Dry-run is the default shape: preview/dry-run and startdm
// without --confirm send nothing.
export function migrateUsage(prefix = config.prefix) {
  return [
    `**migration — invite-DM campaign (no kicks)**`,
    `${prefix}migrate setinvite <invite> — set the new server invite for this server`,
    `${prefix}migrate setmessage <message> — set the DM text (invite auto-appended; {invite} {server} {user})`,
    `${prefix}migrate preview — member breakdown + DM preview + ETA, sends nothing`,
    `${prefix}migrate dry-run — who would be DMed, sends nothing (do this first)`,
    `${prefix}migrate startdm --confirm "<exact old server name>" — DM every human the invite (army bots split the list, 1 DM/1.2s per bot)`,
    `${prefix}migrate stopdm · pause · resume — control a running campaign`,
    `${prefix}migrate status — progress bar + ETA · bots — worker bots here · log [sent|skipped|failed]`,
    `${prefix}migrate addbot — add worker bots · help — this list`,
    `aliases: ${prefix}setinvite ${prefix}setmessage ${prefix}startdm ${prefix}stopdm ${prefix}addbot · slash: /migrate · flag: --guild <id> (old server, default: this one)`
  ].join('\n');
}

export async function handleMigrateCommand(msg, arg = '', deps = {}) {
  const prefix = deps.prefix ?? config.prefix;
  const st = deps.state ?? state;
  const botOwnerId = deps.botOwnerId ?? config.ownerId;
  const requesterId = String(msg.author?.id ?? '');
  const runner = deps.runner ?? migrationRuntime()
    ?? createDiscordMigrationRunner({
      state: st, save: deps.save ?? flushState, logEvent,
      botOwnerId, mother: msg.guild?.client ?? null,
      live, store
    });
  const parsed = parseMigrateCommand(arg);
  if (!parsed.action || parsed.action === 'help') {
    return msg.reply(migrateUsage(prefix));
  }
  const oldGuildId = parsed.guildId ?? msg.guildId ?? null;

  const jobAuth = (job) => authorizeMigration({
    requesterId, botOwnerId,
    guildOwnerId: job?.oldOwnerId ?? null
  });
  const pickJob = (jobId, { activeOnly = false } = {}) => {
    if (jobId) return getMigrationJob(st, jobId);
    const jobs = listMigrationJobs(st).filter((j) =>
      (!activeOnly || ['running', 'paused'].includes(j.status))
      && (String(botOwnerId) === requesterId
        || j.oldOwnerId === requesterId
        || j.createdBy === requesterId)
      && (!msg.guildId || j.oldGuildId === String(msg.guildId)
        || activeOnly));
    return jobs[0] ?? null;
  };
  const needGuild = () => msg.reply(
    'run this in the old server, or pass --guild <id>.\n'
    + migrateUsage(prefix));

  if (parsed.action === 'addbot') {
    // Wrd addbot takes worker tokens; here the army pool IS the
    // worker pool. Tokens never travel in plain chat.
    if (parsed.rest && looksLikeBotToken(parsed.rest)) {
      await msg.delete?.().catch(() => {});
      return msg.reply('never paste a bot token in chat — '
        + 'that message was deleted if possible. add workers '
        + 'privately: bot owner uses /token add, server owner '
        + 'uses /mybot add (this server only).');
    }
    return msg.reply([
      '**migration workers = army bots in this server**',
      'every army bot present here splits the member list and DMs in parallel (1 DM per 1.2s per bot).',
      'add more workers privately — never paste a token in chat:',
      '· bot owner: /token add (adds to the whole army)',
      '· server owner: /mybot add (your own bot, this server only)',
      `${prefix}migrate bots — who would work a campaign here`
    ].join('\n'));
  }

  if (parsed.action === 'status') {
    const job = pickJob(parsed.jobId);
    if (!job) {
      const cfg = oldGuildId ? runner.config(oldGuildId) : null;
      return msg.reply((cfg
        ? `invite set: ${cfg.inviteUrl ?? 'none'} · message: `
          + `${cfg.message ?? '(default)'}\nno campaign yet.\n`
        : 'no migration campaign yet.\n')
        + migrateUsage(prefix));
    }
    const auth = jobAuth(job);
    if (!auth.ok) return msg.reply(auth.error);
    return msg.reply(formatMigrationJob(runner.status(job.id)));
  }

  if (['pause', 'resume', 'stop'].includes(parsed.action)) {
    const job = pickJob(parsed.jobId, { activeOnly: true });
    if (!job) return msg.reply('no active migration campaign.');
    const auth = jobAuth(job);
    if (!auth.ok) return msg.reply(auth.error);
    const result = runner.control(job.id, parsed.action,
      { by: requesterId });
    if (!result.ok) return msg.reply(result.error);
    return msg.reply(formatMigrationJob(result.job));
  }

  if (parsed.action === 'log') {
    const job = pickJob(null);
    if (!job) return msg.reply('no migration campaign yet.');
    const auth = jobAuth(job);
    if (!auth.ok) return msg.reply(auth.error);
    const result = runner.logEntries(job.id, parsed.filter);
    if (!result.ok) return msg.reply(result.error);
    const counts = runner.status(job.id).counts;
    return msg.reply(
      `DM log ${parsed.filter ?? 'all'} — sent ${counts.sent} · `
      + `skipped ${counts.skipped} · failed ${counts.failed}\n`
      + formatMigrationLog(result.data.entries, parsed.filter));
  }

  if (parsed.action === 'bots') {
    if (!oldGuildId) return needGuild();
    const result = await runner.bots({
      requesterId, guildId: oldGuildId
    });
    if (!result.ok) return msg.reply(result.error);
    const workers = result.data.workers;
    return msg.reply(workers.length
      ? `worker bots in ${result.data.guildName ?? oldGuildId} `
        + `(${workers.length}):\n`
        + workers.map((w) => `· ${w.label}`
          + (result.data.activeJobId
            ? ` — ${w.assigned} DMs left, ${w.sent} sent` : ''))
          .join('\n')
        + '\nthey split the member list and DM in parallel, '
        + '1 DM per 1.2s per bot.'
      : 'no worker bots online in this server — add army bots '
        + `first (${prefix}migrate addbot).`);
  }

  if (parsed.action === 'approve-target') {
    if (!parsed.guildId) {
      return msg.reply(
        `usage: ${prefix}migrate approve-target <guildId> [jobId]`);
    }
    const job = pickJob(parsed.jobId);
    if (!job) return msg.reply('no migration campaign found.');
    const result = runner.approveTarget(job.id, parsed.guildId,
      { requesterId });
    if (!result.ok) return msg.reply(result.error);
    const targetGuild = msg.guild?.client?.guilds?.cache
      ?.get?.(parsed.guildId)
      ?? [...live.values()]
        .map((c) => c.guilds?.cache?.get?.(parsed.guildId))
        .find(Boolean) ?? null;
    if (targetGuild) {
      promptGuildOwner(targetGuild, { status: 'approved' })
        .catch(() => {});
    }
    return msg.reply(`new server ${parsed.guildId} approved — `
      + 'the bots will stick there and get the setup prompt.');
  }

  if (!oldGuildId) return needGuild();

  if (parsed.action === 'setinvite') {
    if (!parsed.invite) {
      return msg.reply(`usage: ${prefix}migrate setinvite <invite>`);
    }
    const result = await runner.setInvite({
      requesterId, guildId: oldGuildId, invite: parsed.invite
    });
    if (!result.ok) return msg.reply(result.error);
    const cfg = result.config;
    return msg.reply(`invite set: ${cfg.inviteUrl}`
      + (cfg.targetGuildId
        ? ` (new server: ${cfg.targetGuildName ?? cfg.targetGuildId})`
        : ' (new server id unresolved — auto-approves on bot '
          + 'join via this invite)')
      + `\nnext: ${prefix}migrate setmessage <message>, then `
      + `${prefix}migrate preview`);
  }

  if (parsed.action === 'setmessage') {
    if (!parsed.message) {
      return msg.reply(
        `usage: ${prefix}migrate setmessage <message>`);
    }
    const result = await runner.setMessage({
      requesterId, guildId: oldGuildId, message: parsed.message
    });
    if (!result.ok) return msg.reply(result.error);
    return msg.reply('message set. DM preview:\n'
      + result.renderedMessage
      + `\nnext: ${prefix}migrate preview, then dry-run`);
  }

  // preview | dry-run | startdm
  const opts = {
    requesterId, oldGuildId, invite: parsed.invite,
    message: parsed.message
  };
  if (parsed.action === 'preview') {
    const result = await runner.preview(opts);
    if (!result.ok) return msg.reply(result.error);
    const d = result.data;
    const c = d.counts;
    return msg.reply([
      `migration preview — ${d.oldGuildName ?? d.oldGuildId} -> ${d.inviteUrl}`,
      `members ${c.total}: ${c.humans} humans to DM · ${c.bots} bots (skipped) · ${c.admins} admins included · nobody is kicked or removed`,
      `workers ${d.workers.length || 1} (${d.workers.map((w) => w.label).join(', ') || 'mother fallback'}) · ETA ~${d.etaSec}s at 1 DM/1.2s per bot`,
      d.targetResolved
        ? `new server resolved: ${d.targetGuildName ?? d.targetGuildId} — auto-approved on startdm`
        : 'new server id not resolved from the invite — auto-approves when a bot joins via that invite, or approve-target',
      `DM preview:\n${d.renderedMessage}`,
      `next: ${prefix}migrate dry-run (sends nothing), then ${prefix}migrate startdm --confirm "${d.oldGuildName ?? ''}"`
    ].join('\n'));
  }
  if (parsed.action === 'dry-run'
    || (parsed.action === 'startdm' && !parsed.confirmName)) {
    const result = await runner.createJob({ ...opts, dryRun: true });
    if (!result.ok) return msg.reply(result.error);
    return msg.reply('dry run complete — nothing was sent.\n'
      + formatMigrationJob(result.job)
      + `\nto really send: ${prefix}migrate startdm --confirm `
      + `"${result.job.oldGuildName ?? ''}"`);
  }
  const result = await runner.createJob({
    ...opts, dryRun: false, confirmName: parsed.confirmName
  });
  if (!result.ok) return msg.reply(result.error);
  runner.start(result.jobId);
  return msg.reply('startdm — DMing every human the new invite '
    + `(no kicks). ${prefix}migrate status · stopdm anytime.\n`
    + formatMigrationJob(result.job));
}

// Slash side (/migrate): same handler, ephemeral replies.
// Subcommands mirror the Wrd verbs; addbot explains the private
// token flows instead of taking a token in an option.
export async function handleMigrateInteraction(i, deps = {}) {
  const prefix = deps.prefix ?? config.prefix;
  if (!i.guildId) {
    return i.reply(ephemeralPayload(
      'use /migrate in the old server.', 'migration'));
  }
  const sub = i.options?.getSubcommand?.() ?? 'help';
  const str = (name) => i.options?.getString?.(name) ?? null;
  const arg = {
    setinvite: `setinvite ${str('invite') ?? ''}`,
    setmessage: `setmessage ${str('message') ?? ''}`,
    preview: 'preview',
    'dry-run': 'dry-run',
    startdm: str('confirm')
      ? `startdm --confirm "${str('confirm')}"` : 'startdm',
    stopdm: 'stopdm',
    status: 'status',
    bots: 'bots',
    log: `log ${str('filter') ?? ''}`.trim(),
    addbot: 'addbot',
    help: 'help'
  }[sub] ?? 'help';
  const shim = {
    guildId: i.guildId, guild: i.guild, member: i.member,
    author: i.user,
    delete: async () => {},
    reply: (text) => i.reply(ephemeralPayload(
      String(text).slice(0, 3900), 'migration'))
  };
  return handleMigrateCommand(shim, arg, { ...deps, prefix });
}

export async function route(msg) {
  const parsed = parseCommand(msg.content, config.prefix);
  if (!parsed) return;
  const { name: cmd, arg, rest } = parsed;
  // Central reply wrap: bleed payload (V2 container / classic
  // no-color embed) for every command reply, and the delimiter
  // guarantee — `|||` is an internal split marker and must never
  // reach Discord, even when a reply echoes user text.
  if (typeof msg.reply === 'function' && !msg.__bleedSafe) {
    const originalReply = msg.reply.bind(msg);
    msg.reply = (payload) => originalReply(
      commandReplyPayload(payload, cmd));
    msg.__bleedSafe = true;
  }
  const bots = [...live.values()];
  ensureV3State(state);

  // Server-owner surface: !setup/!aikey/!help/!interact/!channels
  // also route for a guild owner/admin (the !setup wizard steps
  // must work for them; gate inside setup/aikey handlers, admin
  // check below for interact/channels, help is trimmed for
  // non-bot-owners). !migrate routes for anyone but authorizes
  // inside: bot owner OR verified owner of the old guild only.
  // Everything else stays bot-owner only, even if route() is
  // reached without index.js gating first.
  const isBotOwner = String(msg.author?.id) === String(config.ownerId);
  if (!isBotOwner
    && !['help', 'setup', 'aikey', 'mybot', 'interact', 'channels',
      'migrate', 'setinvite', 'setmessage', 'startdm', 'stopdm',
      'addbot'].includes(cmd)
    && !API_COMMANDS.includes(cmd)) {
    return undefined;
  }
  if (!isBotOwner && (cmd === 'interact' || cmd === 'channels')
    && !canManageGuildSetup(msg)) {
    return msg.reply(SETUP_DENIED);
  }
  // Unapproved server: total silence for everyone but the bot
  // owner (who needs !whitelist approve to work right here) and
  // !migrate (its own guild-owner check is the gate). The guild
  // owner already got the access flow by DM on join.
  if (!isBotOwner && !['migrate', 'setinvite', 'setmessage',
    'startdm', 'stopdm', 'addbot'].includes(cmd) && msg.guildId
    && !guildApproved(state, msg.guildId)) {
    return undefined;
  }

  // Free no-key APIs (!weather/!joke/!price/...): anyone may use
  // them, group kill switches live in dashboard Systems.
  if (API_COMMANDS.includes(cmd)) {
    const text = await runApiIntent(parseApiCommand(cmd, arg), {
      prefix: config.prefix, fromCommand: true,
      enabled: (group) => systemEnabled(
        state, API_GROUPS[group].systemKey)
    });
    return text ? msg.reply(text) : undefined;
  }

  switch (cmd) {
    case 'help':
      await replyChunked(msg,
        (isBotOwner ? helpText() : adminHelpText()).split('\n'),
        'commands');
      return undefined;

    case 'setup':
      await handleSetupCommand(msg, rest);
      return undefined;

    case 'aikey':
      await handleAikeyCommand(msg, rest);
      return undefined;

    case 'mybot':
      await handleMybotCommand(msg, rest);
      return undefined;

    case 'whitelist':
      await handleWhitelistCommand(msg, rest, {
        replyLines: (m, lines) => replyChunked(m, lines, 'whitelist')
      });
      return undefined;

    case 'migrate':
      await handleMigrateCommand(msg, arg);
      return undefined;

    // Wrd top-level aliases for the migration verbs.
    case 'setinvite':
    case 'setmessage':
    case 'startdm':
    case 'stopdm':
    case 'addbot':
      await handleMigrateCommand(msg, `${cmd} ${arg}`.trim());
      return undefined;

    case 'whynot': {
      const debug = /^(debug|raw|full)$/i.test(rest[0] ?? '');
      await replyChunked(msg, whynotLines(debug), 'whynot');
      return undefined;
    }

    case 'doctor': {
      ensureV3State(state);
      const modes = modeCounts();
      const listeners = store.all().filter((b) => b.listener).length;
      const analytics = analyticsSummary(state, { guildId: msg.guildId });
      const adv = analytics.advanced ?? {};
      const prog = analytics.progression ?? {};
      const conv = analytics.converse ?? {};
      const access = msg.guildId
        ? normalizeChannelAccess(guildCfg(msg.guildId).channelAccess)
        : null;
      const conflicts = conflictsFor(msg.guildId);
      const activity = msg.guildId ? guildActivity(state, msg.guildId) : null;
      const act = activity ? activityAnalytics(activity) : null;
      // shareAiKey defaults off by design — not a system being off.
      const systemsOff = SYSTEM_KEYS
        .filter((k) => k !== 'shareAiKey' && !systemEnabled(state, k));
      const jtcCfg = msg.guildId
        ? normalizeJtc(guildCfg(msg.guildId).jtc) : null;
      const jtcGroup = jtcCfg?.groupName
        ? getGroup(state, jtcCfg.groupName, msg.guildId) : null;
      const lastActing = msg.guildId
        ? guildCfg(msg.guildId).jtcActingLeader : null;
      const lines = [
        `bots ${live.size}/${store.all().length} online · ${connections.size} in voice · ears ${listeners} set, ${listenerCount()} attached`,
        `sessions ${sessionCount()} · convos ${convoCount()} · followers ${followers.size} · memory contexts ${memoryStats().contexts}`,
        `modes — interact on ${modes.interact} ch, off ${modes.interactOff} ch · reply ${modes.reply} ch · react ${modes.react} ch · banter on ${modes.autoChat} ch, auto ${modes.banterAuto} ch, off ${modes.banterOff} ch · autojoin ${modes.autoJoin} guild(s)`,
        `brain ${brainMode()} · stt ${config.stt ? config.stt.model : 'off (no STT configured)'} · tts ${ttsProvider()} · tokens ${config.tokensKey ? 'encrypted (TOKENS_KEY set)' : 'PLAINTEXT (no TOKENS_KEY)'}`,
        `limited bots ${store.all().filter((b) => b.limited && live.has(b.id)).length} (no Message Content intent — mentions/DMs only) · human-active channels ${interactionStats().activeChannels}`,
        ...doctorBotLines(msg.guildId),
        `people remembered ${interactionStats().people} · games running ${gamesCount()} · packs running ${packCount()} · live trends ${(state.trends ?? []).length} · context channels ${interactionStats().contextChannels} · threads ${interactionStats().threads}`,
        `vibe — chill ${modes.vibeChill} ch · normal ${modes.vibeNormal} ch · chaotic ${modes.vibeChaotic} ch · bot moods ${moodTracker.summary(store.all().filter((b) => live.has(b.id)))}`,
        `chat speed ${speedLabel(state.chatSpeed)} global · ${modes.speedOverrides} channel override(s) · here ${speedLabel(effectiveSpeed(msg.guildId ? cfg(msg.channelId, msg.guildId) : null, state.chatSpeed))}`,
        ...(aiStackStatus().length
          ? [`free AI today — ${aiStackStatus().map((a) => `${a.provider}/${a.model} ${a.used}/${a.budget || '∞'}${a.exhausted ? ' (spent)' : ''}`).join(' · ')}`]
          : []),
        `budget ${config.botBudgetPerMin} bot msgs/min/channel · dead-chat revival after ${Math.round(config.deadChatQuietMs / 60000)}m quiet, cap ${config.deadChatCapPerDay}/day`,
        (() => { const a = aliveStats(); return `alive — presence ${a.presenceEnabled ? 'on' : 'off'} (${a.pinned} pinned) · sleep ${a.sleepEnabled ? 'on' : 'off'} ${a.tz}: ${a.awake} awake, ${a.asleep} asleep${a.asleepNames.length ? ` (${a.asleepNames.join(', ')})` : ''}${a.guardNames.length ? ` · night watch ${a.guardNames.join(', ')}` : ''}`; })(),
        (() => { const w = welcomeCounts(); const st = interactionStats(); return `welcome squad — ${w.on} guild(s) on, ${w.off} off, ${w.pinned} pinned channel(s) · welcomed ${st.welcomed} in ${st.welcomeBatches} batch(es)${st.welcomeNoChannel ? ` · ⚠️ ${st.welcomeNoChannel} welcome(s) had no channel (set !welcome #channel)` : ''} · repeat here ${msg.guildId ? `${resolveRepeatMode(cfg(msg.channelId, msg.guildId), state.repeatGlobal?.mode)} @ ${Math.round((cfg(msg.channelId, msg.guildId).repeatRate ?? state.repeatGlobal?.rate ?? 0.08) * 100)}%` : 'n/a'} (${st.repeats} echoes, ${st.repeatUnisons} unisons)`; })(),
        ...(aliveStats().membersLimited
          ? [`⚠️ ${aliveStats().membersLimited} bot(s) lack the GuildMembers intent — welcome join events rely on mother; enable Server Members Intent in the Developer Portal for every app`]
          : []),
        (() => { const me = msg.guild?.members?.me; const perms = me?.permissions; const missing = jtcCfg && perms ? ['ManageChannels', 'MoveMembers'].filter((x) => !perms.has(x)) : []; const leader = jtcGroup ? leaderOf(jtcGroup, store.all()) : null; return `jtc — ${jtcCfg ? `lobby <#${jtcCfg.channelId}> group ${jtcCfg.min}-${jtcCfg.max}${jtcCfg.groupName ? ` · squad ${jtcCfg.groupName}${leader && typeof leader === 'object' ? ` (leader ${botName(leader)})` : ''}` : ' · no squad (random group)'}` : 'not set (!jtc #voice)'} · ${jtcTemps.size} temp vc(s) live${lastActing?.botId ? ` · last acting leader ${botName(store.byId(lastActing.botId) ?? { label: lastActing.botId })}` : ''}${missing.length ? ` · ⚠️ mother missing ${missing.join(' + ')} — group joins lobby instead of creating a temp vc` : ''}`; })(),
        `config — groups ${listGroups(state, msg.guildId).length}${listGroups(state, msg.guildId).length ? ` (${listGroups(state, msg.guildId).map((g) => g.name).join(', ')})` : ''} · presets ${presetNames(state, msg.guildId).join(', ')} · auto mode ${state.automation?.autoMode ? 'on' : 'off'} · active hours ${state.automation?.activeHours ? `${state.automation.activeHours.start}:00-${state.automation.activeHours.end}:00` : 'always'}`,
        access
          ? `channels — mode ${access.mode} · text allowed ${access.text.length} · voice allowed ${access.voice.length} · ${describeChannelAccess(access)}${access.mode === 'allowlist' && !access.text.length && !access.voice.length ? ' · ⚠️ allowlist empty: bots operate nowhere here' : ''}`
          : 'channels — DM (no allowlist)',
        ...(conflicts.length
          ? conflicts.map((w) => `⚠️ ${w}`) : []),
        ...wakeNameWarnings(store.all(), { guildId: msg.guildId })
          .map((w) => `⚠️ wake names — ${w}`),
        leadersLine(msg.guildId),
        `personalities — ${archetypeCounts()}`,
        `advanced — drifted bots ${adv.driftBots ?? 0} · relationships ${adv.relationships ?? 0} · familiarity ${adv.familiarity ?? 0} · active moods ${adv.activeMoods ?? 0} · goals done ${adv.goalsDone ?? 0}/${adv.dailyGoals ?? 0} · channel memories ${adv.channelMemories ?? 0}`,
        `slang — ${adv.slangReviewable ?? 0} reviewable · ${adv.slangCandidates ?? 0} candidates · ${adv.slangApproved ?? 0} approved · ${adv.slangRejected ?? 0} rejected (never auto-adopted; ${config.prefix}slang list)`,
        act
          ? `activity — ${systemEnabled(state, 'activity') && activity.config.enabled ? 'on' : 'off'} · tried ${act.totals.tried} · replies ${act.totals.replies} · reply rate ${Math.round((act.totals.replyRate ?? 0) * 100)}% · best ${act.best ? `${act.best.kind} (${act.best.score})` : '—'} · worst ${act.worst ? `${act.worst.kind} (${act.worst.score})` : '—'}`
          : 'activity — n/a in DMs',
        act
          ? `events — ${systemEnabled(state, 'events') && activity.config.events.enabled ? 'on' : 'off'} · active ${act.events.active ?? 'none'} · run ${act.events.totalRun} total${Object.keys(act.events.run).length ? ` (${Object.entries(act.events.run).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`
          : 'events — n/a in DMs',
        `progression — ${prog.enabled === false ? 'off' : 'on'} · users ${prog.users ?? 0} · top level ${prog.topLevel ?? 0} · total xp ${prog.totalXp ?? 0} · clout ${prog.totalClout ?? 0} · achievements ${prog.achievementsUnlocked ?? 0} · onboarding ${prog.onboarding ?? 0}`,
        `converse — debates ${conv.debates ?? 0} · points ${conv.points ?? 0} · follow-ups pending ${conv.followUpsPending ?? 0}`,
        `lore — ${analytics.lore?.channels ?? 0} channel(s) · ${analytics.lore?.people ?? 0} people`,
        `systems off — ${systemsOff.length ? systemsOff.join(', ') : 'none (all on)'}`,
        await engineStatsLine(),
        (() => { const speakOn = Object.values(state.channels ?? {}).filter((c) => c.speakReplies).length; const presets = {}; for (const r of store.all()) { const k = r.voice?.preset ?? 'seeded'; presets[k] = (presets[k] ?? 0) + 1; } return `voices — ${Object.entries(presets).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'} · speak replies on in ${speakOn} ch`; })(),
        ...aiDoctor(state).lines.map((line) => sanitizeBotText(line)),
        describeEars({ attached: listenerCount(), set: listeners }),
        voiceStackSummary(),
        (() => { const m = memoryLongStats(state); return `long memory — ${m.people} people, ${m.items} item(s) (takes ${m.takes}, bits ${m.bits}, jokes ${m.jokes}, phrases ${m.phrases}), oldest ${m.oldestDays}d · ${config.prefix}memory @user`; })(),
        (() => { const r = recoveryStats(state); const kinds = Object.entries(r.byKind).map(([k, n]) => `${k} ${n}`).join(', '); return `recovery — ${r.active} active session(s)${kinds ? ` (${kinds})` : ''}, ${r.closedPending} close line(s) pending`; })(),
        alertsStatus(state).text,
        (() => { const backups = listBackups({ dataDir: config.dataDir }); const latest = backups[0]; return `backups — ${backups.length} stored${latest ? `, latest ${latest.id} (${new Date(latest.createdAt).toISOString().replace('T', ' ').slice(0, 16)} UTC)` : ', none yet'} · auto every 6h + on boot · ${config.prefix}backup list`; })(),
        (() => { const a = aliveStats(); return `schedules — off duty now: ${a.offScheduleNames.length ? a.offScheduleNames.join(', ') : 'none'}${a.guardScheduleOverrideNames.length ? ` · guard overriding schedule: ${a.guardScheduleOverrideNames.join(', ')}` : ''} · guard ${a.scheduleForceOff ? 'OFF (owner forced everybody off duty)' : 'on'} · ${config.prefix}schedule list`; })(),
        `uptime ${fmtUptime(process.uptime())} · prefix ${config.prefix} · max bots ${config.maxBots}`
      ];
      // Discord caps messages at 2000 chars; doctor outgrew one.
      await replyChunked(msg, lines, 'doctor');
      return undefined;
    }

    case 'memory': {
      // Owner view of long-term memory for one person.
      const mention = msg.mentions?.users?.first?.();
      const idMatch = String(rest[0] ?? '').match(/^(?:<@!?(\d+)>|(\d{5,}))$/);
      const userId = mention?.id ?? idMatch?.[1] ?? idMatch?.[2] ?? null;
      if (!userId) {
        const m = memoryLongStats(state);
        return msg.reply(
          `usage: ${config.prefix}memory @user — long memory holds `
          + `${m.items} item(s) on ${m.people} people. `
          + 'anyone can wipe theirs with `jarvis forget me`.');
      }
      const name = msg.mentions?.members?.first?.()?.displayName
        ?? mention?.username ?? null;
      return msg.reply(formatMemoryForOwner(state, {
        guildId: msg.guildId ?? null, userId, name
      }));
    }

    case 'alerts': {
      const parsed = parseAlertsCommand(rest);
      const sink = getAlertSink();
      if (!parsed.action) return msg.reply(`usage: ${config.prefix}${parsed.usage.slice(1)}`);
      if (parsed.action === 'status') {
        return msg.reply(alertsStatus(state).text);
      }
      if (parsed.action === 'test') {
        if (!sink?.test) {
          return msg.reply('alerts dispatcher not wired yet (still booting?) — try again in a sec.');
        }
        const sent = await sink.test();
        return msg.reply(sent.ok
          ? 'test alert sent to your DMs.'
          : `test alert failed (${sent.reason ?? 'send failed'}) — are your DMs open to mother?`);
      }
      const on = parsed.action === 'on';
      if (sink?.setEnabled) sink.setEnabled(on);
      else { setAlertsEnabled(state, on); flushState(); }
      return msg.reply(on
        ? 'alerts on — mother DMs you (only you) when a bot dies, a token/intent breaks, sends keep failing, state corrupts, or a backup fails. max 1 DM per issue per hour, rest digest.'
        : 'alerts off — issues still recorded for !alerts status / !doctor, no DMs.');
    }

    case 'backup': {
      const parsed = parseBackupCommand(rest);
      if (!parsed.action) return msg.reply(`usage: ${config.prefix}${parsed.usage.slice(1)}`);
      const keep = state.backups?.keep ?? 10;
      if (parsed.action === 'list') {
        return msg.reply(formatBackupList(
          listBackups({ dataDir: config.dataDir }), { keep }));
      }
      if (parsed.action === 'now') {
        flushState(); // snapshot current state, not the debounce
        const result = createBackup({
          dataDir: config.dataDir, keep, logger: log
        });
        if (!result.ok) {
          raiseAlert({
            kind: 'backup-failed', subject: 'manual',
            detail: result.reason
          });
          return msg.reply(`backup failed (${result.reason}). check disk / data dir.`);
        }
        markBackupDone(state, { id: result.id });
        flushState();
        resolveAlert('backup-failed', 'manual');
        resolveAlert('backup-failed', 'auto');
        return msg.reply(
          `backup ${result.id} written (${Object.keys(result.manifest.files).join(', ')})`
          + `${result.warnings?.includes('tokens-plaintext') ? ' — warning: tokens.json is plaintext (TOKENS_KEY unset), backup copy is too' : ''}`
          + `${result.warnings?.includes('guild-keys-plaintext') ? ' — warning: guild-keys.json is plaintext (TOKENS_KEY unset), backup copy is too' : ''}.`);
      }
      if (parsed.action === 'restore') {
        if (!getBackup({ dataDir: config.dataDir, id: parsed.id })) {
          return msg.reply(`no backup ${parsed.id} — ${config.prefix}backup list`);
        }
        const issued = issueRestoreToken(state, { id: parsed.id });
        if (!issued.ok) return msg.reply(`restore refused (${issued.reason}).`);
        flushState();
        return msg.reply(issued.prompt.replace('!backup',
          `${config.prefix}backup`));
      }
      if (parsed.action === 'cancel') {
        const had = cancelRestore(state);
        flushState();
        return msg.reply(had
          ? 'pending restore cancelled.' : 'no pending restore.');
      }
      // confirm <token>: verify (single-use), flush current state
      // so the pre-restore safety backup captures it, restore raw
      // bytes, reply, then restart — in-memory state is stale and
      // must NOT be flushed over the restored files.
      const verified = verifyRestoreToken(state, parsed.token);
      if (!verified.ok) {
        flushState();
        return msg.reply(`restore not confirmed (${verified.reason}). start again: ${config.prefix}backup restore <id>`);
      }
      flushState();
      const result = restoreBackup({
        dataDir: config.dataDir, id: verified.id, confirmed: true,
        keep, unseal, logger: log
      });
      if (!result.ok) {
        return msg.reply(
          `restore failed (${result.reason}${result.errors ? `: ${result.errors.join(', ')}` : ''}). nothing restarted.`);
      }
      await msg.reply(
        `restored ${result.id} (${result.restored.join(', ')})`
        + `${result.safetyBackupId ? ` · pre-restore safety backup ${result.safetyBackupId}` : ''}. `
        + 'restarting now to load it — give it a minute, then !doctor.');
      restoreRestart();
      return undefined;
    }

    case 'schedule': {
      const p = config.prefix;
      const first = String(rest[0] ?? '').toLowerCase();
      if (!rest.length || first === 'list') {
        const a = aliveStats();
        return msg.reply([
          `schedules (${config.sleepTz}) — off-duty bots read as asleep; `
            + `you calling one by name still gets a reply. `
            + `guard ${a.scheduleForceOff ? 'OFF (everybody really off duty)' : 'on (night watch drafts if all off duty)'}`,
          ...scheduleSummary(),
          `set: ${p}schedule <bot> 18-2 | 9-12,18-2 | always | off | clear · guard: ${p}schedule guard off|on`
        ].join('\n').slice(0, 1900));
      }
      if (first === 'guard') {
        const mode = String(rest[1] ?? '').toLowerCase();
        if (mode !== 'off' && mode !== 'on') {
          return msg.reply(`usage: ${p}schedule guard off|on — guard off = no night-watch draft, everybody off duty stays off`);
        }
        setScheduleForceOff(mode === 'off');
        return msg.reply(mode === 'off'
          ? 'schedule guard off — if every bot is off duty, they all stay off. no night-watch draft.'
          : 'schedule guard on — night watch drafts a bot if every bot would be off duty.');
      }
      const { rec, used } = resolveBotLoose(rest);
      if (!rec) {
        return msg.reply(`usage: ${p}schedule <bot> 18-2|9-12,18-2|always|off|clear · ${p}schedule list · ${p}schedule guard off|on`);
      }
      const spec = rest.slice(used).join(' ').trim();
      if (!spec) {
        return msg.reply(
          `${botName(rec)} — ${describeSchedule(rec, Date.now(), { tz: config.sleepTz })}`
          + `${rec.schedule ? ` [${formatSchedule(rec.schedule)}]` : ''}. `
          + `set: ${p}schedule ${rec.label} 18-2`);
      }
      const result = setBotSchedule(rec, spec, { tz: config.sleepTz });
      if (!result.ok) return msg.reply(result.error);
      const updated = store.byId(rec.id) ?? rec;
      return msg.reply(result.cleared
        ? `${botName(rec)} schedule cleared — always on duty (sleep windows still apply).`
        : `${botName(rec)} schedule ${formatSchedule(result.schedule)} (${config.sleepTz}) — ${describeSchedule(updated, Date.now(), { tz: config.sleepTz })}.`);
    }

    case 'quiet': {
      ensureV3State(state);
      const sessions = endAllSessions();
      const convos = stopAllConvos() + stopGames() + stopVcPacks();
      const following = followers.size;
      followers.clear();
      for (const r of store.all()) if (r.follow) store.update(r.id, { follow: false });
      const modes = clearAllModes();
      // Silence proactive systems too. Undo is explicit per system
      // (!systems activity on etc.) — quiet never half-undoes.
      const silenced = ['activity', 'events', 'converse', 'retention']
        .filter((k) => systemEnabled(state, k));
      for (const k of silenced) setSystemEnabled(state, k, false);
      if (state.automation) state.automation.autoMode = false;
      // End any live event so nothing keeps running half-silenced.
      let eventsEnded = 0;
      for (const gid of Object.keys(state.guilds ?? {})) {
        const act = guildActivity(state, gid);
        if (act?.events?.active && endEvent(act)) eventsEnded++;
      }
      saveState();
      refresh();
      const inVoice = connections.size;
      bots.forEach((c) => leave(c, 'quiet'));
      return msg.reply(
        `quiet. stopped ${sessions} session(s), ${convos} convo(s)/pack(s), ${following} follower(s)`
        + `${eventsEnded ? `, ${eventsEnded} event(s)` : ''}; `
        + `interaction off everywhere (was on in ${modes.interact} ch); modes off `
        + `(reply ${modes.reply}, react ${modes.react}, autochat ${modes.autoChat}, `
        + `autojoin ${modes.autoJoin}); automation auto mode off; `
        + `systems off: ${silenced.length ? silenced.join(', ') : 'already off'}; `
        + `${inVoice} left voice. bots stay online. `
        + `undo: ${config.prefix}interact all on, then ${config.prefix}systems <key> on `
        + `for each system you want back.`);
    }

    case 'names':
      return msg.reply(formatNames(store.all(), new Set(live.keys()),
        { guildId: msg.guildId }));

    case 'rename': {
      const parsedRename = parseRenameArgs(rest);
      if (!parsedRename.ok) {
        return msg.reply(
          `usage: ${config.prefix}rename <old-label|@bot> <new name...> — ` +
          `multi-word ok, up to 32 chars; ${config.prefix}rename <old> reset clears it. ` +
          `${config.prefix}names lists the pool.`);
      }
      const rec = resolveBot(store.all(), parsedRename.target);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      const plan = parsedRename.reset
        ? planReset(rec)
        : planRename(rec, store.all(), parsedRename.nameRaw);
      if (!plan.ok) return msg.reply(plan.error);
      const was = rec.displayName ?? rec.label;
      store.update(rec.id, {
        label: plan.label, displayName: plan.displayName, aliases: plan.aliases
      });
      // Actually change the visible name: guild nickname via the
      // bot's own client, every server it's in (this one first).
      const client = live.get(rec.id);
      let nickLine;
      if (!client) {
        nickLine = 'bot is offline — nickname applies when it next comes online.';
      } else {
        const results = await applyNickname(client, plan.displayName, { guildId: msg.guildId });
        nickLine = summarizeNickResults(results, plan.displayName)
          ?? 'bot is in no servers yet — nickname applies when it joins one.';
        if (results.some((r) => r.status === 'failed')
          && !results.some((r) => r.status !== 'failed')) {
          nickLine = `label/display name saved, but ${nickLine}`;
        }
      }
      return msg.reply(parsedRename.reset
        ? `${was} reset — back to its default name (label ${rec.label}). ${nickLine}`
        : `${was} is now "${plan.displayName}" (label ${rec.label}, ${traitFor(rec.label)}). ` +
          `${nickLine} Say "${plan.displayName} ..." or "${rec.label} ..." to wake it; old name still works.`);
    }


    case 'presence': {
      const first = (rest[0] || '').toLowerCase();
      if (!rest.length) {
        return msg.reply(
          `presence ${state.presenceEnabled !== false ? 'on' : 'off'} — statuses rotate every 10-25m per bot.\n`
          + presenceSummary());
      }
      if (first === 'on' || first === 'off') {
        setPresenceEnabled(first === 'on');
        return msg.reply(first === 'on'
          ? 'presence on — statuses rotating again.'
          : 'presence off — plain online, no status text (sleep still shows idle).');
      }
      if (first === 'shuffle') {
        await shufflePresence();
        return msg.reply(`shuffled.\n${presenceSummary()}`);
      }
      const rec = resolveBot(store.all(), rest[0]);
      if (!rec) {
        return msg.reply(`usage: ${config.prefix}presence [on|off|shuffle|<bot> <status...>|<bot> auto]`);
      }
      const textRaw = rest.slice(1).join(' ').trim();
      if (!textRaw) {
        return msg.reply(rec.presencePin
          ? `${rec.label} status pinned: "${rec.presencePin}" (${config.prefix}presence ${rec.label} auto to unpin)`
          : `${rec.label} status is auto-rotating. Pin one: ${config.prefix}presence ${rec.label} <text...>`);
      }
      if (/^auto$/i.test(textRaw)) {
        pinPresence(rec, null);
        return msg.reply(`${rec.label} status back to auto-rotate.`);
      }
      const text = sanitizeStatusText(textRaw);
      if (!text) return msg.reply('that status has no usable text.');
      pinPresence(rec, text);
      return msg.reply(`${rec.label} status pinned: "${text}" (sleep still overrides it).`);
    }

    case 'pfp': {
      const targetRaw = rest[0];
      if (!targetRaw) {
        return msg.reply(
          `usage: ${config.prefix}pfp <bot|all> <image-url> — or attach an image to the command. `
          + `${config.prefix}pfp <bot> shows its pfp, ${config.prefix}pfp <bot> reset restores the original. `
          + 'Heads up: Discord rate-limits avatar changes to roughly 2/hour per bot.');
      }
      const attachment = firstAttachment(msg);
      const argRaw = rest[1] ?? null;
      const isReset = /^reset$/i.test(argRaw ?? '');
      const urlRaw = !isReset && argRaw ? argRaw : attachment?.url ?? null;

      if (/^all$/i.test(targetRaw)) {
        if (!isReset && !urlRaw) {
          return msg.reply(`usage: ${config.prefix}pfp all <image-url> (or attach an image) · ${config.prefix}pfp all reset`);
        }
        const targets = store.all().filter((r) => live.has(r.id));
        if (!targets.length) return msg.reply('no bots online.');
        let image = null;
        if (!isReset) {
          try { image = await fetchAvatarImage(urlRaw); }
          catch (e) { return msg.reply(e.message); }
        }
        const results = [];
        for (const rec of targets) {
          const result = isReset
            ? await resetBotPfp(rec)
            : await setBotPfp(rec, image, urlRaw);
          results.push(result.ok ? `✅ ${rec.label}` : `❌ ${rec.label}: ${result.error}`);
          await sleep(600); // sequential, gentle on the API
        }
        return msg.reply(
          `${isReset ? 'pfp reset' : 'matching pfp set'}:\n${results.join('\n')}`.slice(0, 1900));
      }

      const rec = resolveBot(store.all(), targetRaw);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      const client = live.get(rec.id);
      if (!argRaw && !attachment) {
        const url = client ? avatarUrlOf(client) : rec.customAvatarUrl;
        return msg.reply(url
          ? `${rec.label} pfp: ${url}${rec.customAvatarUrl ? ' (custom; reset restores original)' : ''}`
          : `${rec.label} is offline and has no custom pfp saved.`);
      }
      if (!client) return msg.reply(`${rec.label} is offline — bring it online first.`);
      if (isReset) {
        const result = await resetBotPfp(rec);
        return msg.reply(result.ok
          ? `${rec.label} pfp restored to the original.`
          : result.error);
      }
      const checked = validateAvatarUrl(urlRaw);
      if (!checked.ok) return msg.reply(checked.error);
      let image;
      try { image = await fetchAvatarImage(checked.url); }
      catch (e) { return msg.reply(e.message); }
      const result = await setBotPfp(rec, image, checked.url);
      return msg.reply(result.ok
        ? `${rec.label} pfp updated. (Discord allows roughly 2 avatar changes/hour per bot.)`
        : result.error);
    }

    case 'sleep': {
      const first = (rest[0] || '').toLowerCase();
      if (!rest.length) {
        return msg.reply(
          `sleep ${state.sleepEnabled !== false ? 'on' : 'off'} (${config.sleepTz}). `
          + 'Sleeping bots sit out of banter/games/pack; saying their name might get a groggy reply (you always do).\n'
          + sleepSummary());
      }
      if (first === 'on' || first === 'off') {
        setSleepEnabled(first === 'on');
        return msg.reply(first === 'on'
          ? `sleep schedule on (${config.sleepTz}) — staggered windows, night watch keeps 1-2 awake.`
          : 'sleep schedule off — whole army awake around the clock.');
      }
      const rec = resolveBot(store.all(), rest[0]);
      if (!rec) {
        return msg.reply(`usage: ${config.prefix}sleep [on|off|<bot> now|<bot> 23-7|<bot> reset]`);
      }
      const argRaw = rest.slice(1).join(' ').trim();
      if (!argRaw) {
        return msg.reply(`${rec.label} sleeps ${formatWindow(rec.sleepWindow)} (${config.sleepTz}). `
          + `${config.prefix}sleep ${rec.label} 23-7 to change, ${config.prefix}sleep ${rec.label} now to send it to bed.`);
      }
      if (/^now$/i.test(argRaw)) {
        sleepBotNow(rec);
        return msg.reply(`${rec.label} sent to sleep until its next window change `
          + '(night watch may keep it up if the whole army would be out).');
      }
      if (/^reset$/i.test(argRaw)) {
        store.update(rec.id, { sleepWindow: null, sleepOverride: null });
        return msg.reply(`${rec.label} sleep window reset to its seeded schedule.`);
      }
      const window = parseSleepWindow(argRaw);
      if (!window) {
        return msg.reply(`usage: ${config.prefix}sleep <bot> 23-7 (24h or 11pm-7am, 1-16h window)`);
      }
      store.update(rec.id, { sleepWindow: window, sleepOverride: null });
      return msg.reply(`${rec.label} now sleeps ${formatWindow(window)} (${config.sleepTz}).`);
    }

    case 'wake': {
      const targetRaw = rest[0];
      if (!targetRaw) return msg.reply(`usage: ${config.prefix}wake <bot|all>`);
      if (/^all$/i.test(targetRaw)) {
        wakeBots(store.all());
        return msg.reply('whole army woken up (until their next sleep window).');
      }
      const rec = resolveBot(store.all(), targetRaw);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      wakeBot(rec);
      return msg.reply(`${rec.label} is up.`);
    }

    case 'welcome': {
      if (!msg.guildId) return msg.reply('welcome squad is per-server — use this in a server.');
      const parsedWelcome = parseWelcomeArgs(rest);
      const usage = `usage: ${config.prefix}welcome [#channel|on|off|test|reset]`;
      if (!parsedWelcome.ok) return msg.reply(usage);
      const g = guildCfg(msg.guildId);
      const current = normalizeWelcomeConfig(g.welcome);
      if (parsedWelcome.action === 'show') {
        return msg.reply(
          `welcome squad ${current.enabled ? 'on' : 'off'} here — channel `
          + `${current.channelId ? `<#${current.channelId}>` : 'server system channel (default)'}. `
          + `${config.prefix}welcome #channel to pin one, ${config.prefix}welcome test to preview.`
          + conflictSuffix(msg.guildId));
      }
      if (parsedWelcome.action === 'on' || parsedWelcome.action === 'off') {
        g.welcome = { ...current, enabled: parsedWelcome.action === 'on' };
        saveState();
        return msg.reply(`welcome squad ${parsedWelcome.action} here.`);
      }
      if (parsedWelcome.action === 'channel') {
        g.welcome = { ...current, enabled: true, channelId: parsedWelcome.channelId };
        saveState();
        return msg.reply(`welcome squad will greet new members in <#${parsedWelcome.channelId}>.`
          + (textGate(state, msg.guildId, parsedWelcome.channelId)
            ? '' : ` ⚠️ that channel is not in the text allowlist — welcomes will not post until you ${config.prefix}channels allow <#${parsedWelcome.channelId}>`));
      }
      if (parsedWelcome.action === 'reset') {
        g.welcome = { enabled: true, channelId: null };
        saveState();
        return msg.reply('welcome squad reset — on, using the server system channel.');
      }
      // test — bots speak here, so the allowlist applies.
      if (!textAllowedHere(msg.guildId, msg.channelId, null, msg.channel)) {
        return msg.reply(blockedText(msg.channelId));
      }
      const lead = await previewWelcome(msg.channel, {
        name: msg.member?.displayName ?? msg.author.username,
        mention: `<@${msg.author.id}>`,
        guildName: msg.guild?.name
      });
      return lead
        ? undefined
        : msg.reply('no awake bots online to preview the welcome.');
    }

    case 'repeat': {
      const parsedRepeat = parseRepeatArgs(rest);
      const usage = `usage: ${config.prefix}repeat [global] `
        + '[mode off|twist|exact|random [rate]|on|off|rate <0-1>]';
      if (!parsedRepeat.ok) return msg.reply(usage);
      const global = parsedRepeat.scope === 'global';
      if (!global && !msg.guildId) {
        return msg.reply('repeat mode is per-channel — use this in a '
          + `server, or ${config.prefix}repeat global mode random.`);
      }
      const pct = (v) => `${Math.round(v * 100)}%`;
      if (parsedRepeat.action === 'show') {
        const g = state.repeatGlobal ?? { mode: 'twist', rate: 0.08 };
        if (global || !msg.guildId) {
          return msg.reply(`repeat global: mode ${g.mode} at ${pct(g.rate)} `
            + `of eligible messages. ${usage}`);
        }
        const c = cfg(msg.channelId, msg.guildId);
        const mode = resolveRepeatMode(c, g.mode);
        const rate = c.repeatRate ?? g.rate;
        return msg.reply(`repeat here: mode ${mode} at ${pct(rate)} `
          + 'of eligible messages (twist = echo with a twist, exact = '
          + 'verbatim, random = coin-flip exact/twist, random bot + '
          + 'delay; commands/pings/links/long/slur messages never '
          + `echo). Global is ${g.mode} @ ${pct(g.rate)}. ${usage}`);
      }
      // Resolve the write target: global default, or this channel.
      const apply = (mode, rate) => {
        if (global) {
          state.repeatGlobal = {
            mode: mode ?? state.repeatGlobal?.mode ?? 'twist',
            rate: rate ?? state.repeatGlobal?.rate ?? 0.08
          };
          // Channels without their own override follow instantly;
          // explicit per-channel modes stay untouched.
          return state.repeatGlobal;
        }
        const c = cfg(msg.channelId, msg.guildId);
        if (mode !== undefined) {
          c.repeatMode = mode;
          c.repeatEnabled = mode !== 'off';
        }
        if (rate !== undefined) c.repeatRate = rate;
        return { mode: resolveRepeatMode(c, state.repeatGlobal?.mode),
          rate: c.repeatRate ?? state.repeatGlobal?.rate ?? 0.08 };
      };
      let result;
      if (parsedRepeat.action === 'on' || parsedRepeat.action === 'off') {
        result = apply(parsedRepeat.action === 'on' ? 'twist' : 'off');
      } else if (parsedRepeat.action === 'rate') {
        result = apply(parsedRepeat.value > 0 ? undefined : 'off',
          parsedRepeat.value);
      } else {
        result = apply(parsedRepeat.mode, parsedRepeat.value);
      }
      saveState();
      return msg.reply(`repeat ${global ? 'global' : 'here'}: mode `
        + `${result.mode} at ${pct(result.rate)} of eligible messages.`);
    }

    case 'pitch': {
      const { rec, used } = resolveBotLoose(rest);
      if (!rec) return msg.reply(`usage: ${config.prefix}pitch <bot> <0.7-1.4>`);
      await loadVoiceProfile();
      const raw = rest[used];
      if (raw === undefined) {
        return msg.reply(`${botName(rec)} pitch ${rec.pitch ?? 1} — ${describeVoice(rec)}`);
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) return msg.reply('pitch must be a number, 0.7 to 1.4.');
      const result = applyVoiceTrait(rec, 'pitch', clamp(value, 0.7, 1.4));
      if (!result.ok) return msg.reply(result.error);
      return msg.reply(`${botName(result.rec)} pitch ${result.rec.pitch}.`);
    }

    case 'react': {
      if (!textAllowedHere(msg.guildId, msg.channelId, null, msg.channel)) {
        return msg.reply(blockedText(msg.channelId));
      }
      const emoji = (rest[0] || '🐰').slice(0, 64);
      const n = await reactAll(msg, live, emoji, 30);
      return msg.reply(`reacted with ${emoji} ×${n}`);
    }

    case 'mock': {
      const text = truncate(arg || lastSaid.get(msg.channelId) || '', MAX_SAY_CHARS);
      if (!text) return msg.reply('nothing to mock yet.');
      enforceVoiceAllowlist(msg.guildId); // nobody mocks from a disallowed vc
      const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
      const cast = bots.filter((b) => awakeIds.has(b.jarvis.id));
      if (!cast.length) return msg.reply('whole army is asleep.');
      await loadVoiceProfile();
      for (const b of cast.sort(() => Math.random() - 0.5).slice(0, 8)) {
        speakWithProfile(b, store.byId(b.jarvis.id) ?? b.jarvis, text,
          { guildId: msg.guildId });
        await sleep(400);
      }
      return msg.react('😂');
    }

    case 'receipts': {
      const target = msg.mentions?.users?.first?.();
      const sub = (rest[0] || '').toLowerCase();
      if (sub === 'clear' && target) {
        forgetReceipts(state, { guildId: msg.guildId, userId: target.id });
        saveState();
        return msg.reply(`receipts cleared for ${target.username}.`);
      }
      if (!target) return msg.reply(`usage: ${config.prefix}receipts @user · clear @user`);
      const items = receiptsFor(state,
        { guildId: msg.guildId, userId: target.id });
      if (!items.length) return msg.reply(`no receipts on ${target.username} yet.`);
      return msg.reply(items.slice(-10).map((i) =>
        `[${i.tag}] ${i.text}`).join('\n').slice(0, 1900));
    }
    case 'logs': {
      const sub = (rest[0] || '20').toLowerCase();
      const entries = sub === 'errors'
        ? recentLogs({ n: 30, level: 'error' })
        : recentLogs({ n: Number(sub) || 20 });
      return msg.reply(formatLogs(entries).slice(0, 1900));
    }
    case 'ragebait': {
      const p = config.prefix;
      state.ragebaitConfig = normalizeRagebait(state.ragebaitConfig);
      const sub = (rest[0] || 'status').toLowerCase();
      if (sub === 'on' || sub === 'off') {
        state.ragebaitConfig.enabled = sub === 'on';
      } else if (sub === 'rate' && Number(rest[1]) > 0) {
        state.ragebaitConfig.rate = Math.min(3, Math.max(0.1, Number(rest[1])));
      } else if (sub !== 'status') {
        return msg.reply(`usage: ${p}ragebait on|off|rate <0.1-3>|status`);
      }
      saveState(); refresh();
      return msg.reply(`ragebait anger meter ${state.ragebaitConfig.enabled ? 'on' : 'off'} · rate ${state.ragebaitConfig.rate}x — repeated bait: annoyed, heated, crash out, then exhaustion.`);
    }
    case 'vcjoin': {
      const p = config.prefix;
      if (!msg.guildId) return msg.reply('vcjoin is per-server.');
      const g = guildV3State(state, msg.guildId);
      g.vcAuto = normalizeVcAuto(g.vcAuto);
      const sub = (rest[0] || 'status').toLowerCase();
      if (sub === 'auto' && ['on', 'off'].includes((rest[1] || '').toLowerCase())) {
        g.vcAuto.enabled = rest[1].toLowerCase() === 'on';
      } else if (sub === 'min' && Number(rest[1]) >= 1) {
        g.vcAuto.minHumans = Math.min(20, Math.round(Number(rest[1])));
      } else if (sub === 'max' && Number(rest[1]) >= 1) {
        g.vcAuto.maxBots = Math.min(8, Math.round(Number(rest[1])));
      } else if (sub !== 'status') {
        return msg.reply(`usage: ${p}vcjoin auto on|off · min <humans> · max <bots> · status`);
      }
      saveState(); refresh();
      return msg.reply(`autonomous VC join ${g.vcAuto.enabled ? 'on' : 'off'} — min ${g.vcAuto.minHumans} human(s), max ${g.vcAuto.maxBots} bot(s), scaled to room size. Blacklisted/allowlist rules still win.`);
    }
    case 'jvc': {
      const ch = msg.member?.voice?.channel;
      if (!ch) return msg.reply('get in a voice channel first.');
      if (!voiceJoinAllowedHere(msg.guildId, ch.id, null, msg.guild)) {
        return msg.reply(blockedVoice(ch.id));
      }
      await msg.react('⏳');
      const n = Math.round(Number(rest[0]));
      if (Number.isFinite(n) && n > 0) {
        const { brought } = await joinGroup(ch.id, n,
          { wake: true, guildId: msg.guildId, channelKind: 'voice' });
        return msg.reply(`brought a group of ${brought} into ${ch.name}.`);
      }
      return msg.reply(`brought ${await joinAll(ch.id, { wake: true })} online into ${ch.name}.`);
    }

    case 'jtc': {
      if (!msg.guildId) return msg.reply('join-to-create is per-server — use this in a server.');
      const parsedJtc = parseJtcArgs(arg);
      const p = config.prefix;
      const usage = `usage: ${p}jtc <#voice-channel> [min] [max] · ${p}jtc group <name|none> · ${p}jtc off · ${p}jtc shows config`;
      const g = guildCfg(msg.guildId);
      const current = normalizeJtc(g.jtc);
      const describeJtc = (jtc) => {
        if (!jtc) return `join-to-create not set here. ${usage}`;
        const group = jtc.groupName ? getGroup(state, jtc.groupName, msg.guildId) : null;
        const leader = group ? leaderOf(group, store.all()) : null;
        return `join-to-create lobby is <#${jtc.channelId}> — joining it spawns a temp vc with ${jtc.groupName ? `squad ${jtc.groupName}` : 'a random group'} of ${jtc.min}-${jtc.max} bots`
          + `${leader && typeof leader === 'object' ? `, leader ${botName(leader)} joins first` : ''}. `
          + `${p}jtc group <name|none> to change squad, ${p}jtc off to disable.`
          + conflictSuffix(msg.guildId);
      };
      const jtcWarnings = (jtc) => {
        const warnings = [];
        if (!voiceGate(state, msg.guildId, jtc.channelId)) {
          warnings.push(`⚠️ lobby <#${jtc.channelId}> is not in the voice allowlist — bots will not join until you ${p}channels allow <#${jtc.channelId}>`);
        }
        const group = jtc.groupName ? getGroup(state, jtc.groupName, msg.guildId) : null;
        if (jtc.groupName && !group) {
          warnings.push(`⚠️ squad ${jtc.groupName} does not exist — random group will be used (${p}group list)`);
        }
        if (group && !voiceGate(state, msg.guildId, jtc.channelId, group)) {
          warnings.push(`⚠️ squad ${group.name} channel restriction excludes the lobby — fix ${p}group set ${group.name} channels or the lobby`);
        }
        const me = msg.guild.members.me;
        const missing = ['ManageChannels', 'MoveMembers']
          .filter((x) => me && !me.permissions.has(x));
        if (missing.length) {
          warnings.push(`⚠️ mother is missing ${missing.join(' + ')} — until granted, the group will just join the lobby instead of a temp vc`);
        }
        return warnings.length ? `\n${warnings.join('\n')}` : '';
      };
      if (parsedJtc.action === 'show') return msg.reply(describeJtc(current));
      if (parsedJtc.action === 'off') {
        g.jtc = null; saveState();
        return msg.reply('join-to-create off here.');
      }
      if (parsedJtc.action === 'usage') return msg.reply(usage);
      if (parsedJtc.action === 'group') {
        if (!current) {
          return msg.reply(`set a lobby first: ${p}jtc <#voice-channel> [min] [max], then ${p}jtc group <name>.`);
        }
        if (parsedJtc.groupName
          && !getGroup(state, parsedJtc.groupName, msg.guildId)) {
          return msg.reply(`no group ${parsedJtc.groupName} — ${p}group list`);
        }
        g.jtc = normalizeJtc({ ...current, groupName: parsedJtc.groupName });
        saveState();
        return msg.reply(describeJtc(g.jtc) + jtcWarnings(g.jtc));
      }
      const lobby = msg.guild.channels.cache.get(parsedJtc.channelId);
      if (!lobby || channelKindOf(lobby) !== 'voice') {
        return msg.reply('that is not a voice channel in this server.');
      }
      // Preserve the assigned squad when only lobby/min/max change.
      g.jtc = normalizeJtc({
        channelId: parsedJtc.channelId, min: parsedJtc.min,
        max: parsedJtc.max, groupName: current?.groupName ?? null
      });
      saveState();
      return msg.reply(
        `join-to-create set: anyone joining <#${parsedJtc.channelId}> gets a temp vc + ${g.jtc.groupName ? `squad ${g.jtc.groupName}` : 'a group'} of ${parsedJtc.min}-${parsedJtc.max} bots.`
        + jtcWarnings(g.jtc));
    }

    case 'summon': {
      const rec = store.get(arg) ?? resolveBotLoose(rest).rec;
      const ch = msg.member?.voice?.channel;
      if (!rec) return msg.reply('unknown bot.');
      if (!ch) return msg.reply('get in a voice channel first.');
      if (!voiceJoinAllowedHere(msg.guildId, ch.id, null, msg.guild)) {
        return msg.reply(blockedVoice(ch.id));
      }
      const c = live.get(rec.id);
      if (!c) return msg.reply(`${rec.label} is offline.`);
      wakeBot(rec); // owner explicitly summoned it
      await join(c, ch.id, { summonedByOwner: true });
      if (rec.listener) attachEars(c, rec, msg.guildId);
      return msg.react('✅');
    }

    case 'voicetest': {
      // Full pipeline diagnostic: join (DAVE handshake) -> TTS
      // fetch -> connection ready -> playing -> finished, with
      // every stage reported. No more silent "Speaking".
      const rec = (arg && (store.get(arg) ?? resolveBotLoose(rest).rec))
        || store.all().find((r) => live.has(r.id));
      if (!rec) return msg.reply('no bots online to test.');
      const c = live.get(rec.id);
      if (!c) return msg.reply(`${rec.label} is offline.`);
      const ch = msg.member?.voice?.channel
        ?? msg.guild?.channels.cache.get(
          currentVoiceChannel(c, msg.guildId) ?? '');
      if (!ch) {
        return msg.reply(`get in a voice channel first, then ${config.prefix}voicetest ${rec.label}\n${voiceStackSummary()}`);
      }
      if (!voiceJoinAllowedHere(msg.guildId, ch.id, null, msg.guild)) {
        return msg.reply(blockedVoice(ch.id));
      }
      wakeBot(rec);
      const stages = [];
      if (currentVoiceChannel(c, msg.guildId) !== ch.id) {
        await join(c, ch.id, { summonedByOwner: true });
        stages.push('joined');
        if (rec.listener) attachEars(c, rec, msg.guildId);
      } else stages.push('already-in-vc');
      setVoiceState(c, { muted: false, deafened: false }, msg.guildId);
      const result = await speakTracked(c,
        `yo, ${rec.displayName ?? rec.label} here. voice check, can you hear me`,
        voiceProfileForBot(rec),
        { priority: 'owner', channelId: ch.id, guildId: msg.guildId });
      const trail = [...stages, ...result.stages.map((x) => x.detail
        ? `${x.stage} (${x.detail})` : x.stage)].join(' -> ');
      return msg.reply(
        `${result.ok ? '✅' : '❌'} voicetest ${rec.label} in ${ch.name}: ${trail}`
        + `${result.ok ? '' : `\nfailed: ${result.error}`}`
        + `\n${voiceStackSummary()}`
        + `\nears: ${rec.listener ? 'on for this bot' : `off (${config.prefix}listen ${rec.label})`} · ${describeEars({ attached: listenerCount(), set: store.all().filter((b) => b.listener).length })}`);
    }

    case 'vcmute':
    case 'vcunmute': {
      const mute = cmd === 'vcmute';
      let n = 0;
      for (const b of bots) {
        const m = msg.guild?.members.cache.get(b.user.id);
        if (m?.voice.channel) { await m.voice.setMute(mute).catch(() => {}); n++; }
        await sleep(150);
      }
      return msg.reply(`${mute ? 'muted' : 'unmuted'} ${n}.`);
    }

    case 'vcfollow': {
      const on = (arg || 'on').toLowerCase() !== 'off';
      followers.clear();
      for (const r of store.all()) {
        store.update(r.id, { follow: on });
        if (on && live.has(r.id)) followers.add(r.id);
      }
      const ownerVc = msg.member?.voice?.channel;
      const vcWarn = on && ownerVc
        && !voiceJoinAllowedHere(msg.guildId, ownerVc.id, null, msg.guild)
        ? ` (not into <#${ownerVc.id}> though — voice allowlist; ${config.prefix}channels allow <#${ownerVc.id}>)`
        : '';
      return msg.reply(on
        ? `following you, ${followers.size} strong.${vcWarn}`
        : 'standing down.');
    }

    case 'leave': {
      bots.forEach((c) => leave(c, 'owner-leave')); followers.clear();
      return msg.reply('all out.');
    }

    case 'interact': {
      const words = arg.toLowerCase().split(/\s+/).filter(Boolean);
      if (words[0] === 'all') {
        if (words[1] !== 'on' && words[1] !== 'off') {
          return msg.reply(`usage: ${config.prefix}interact [on|off|all on|all off]`);
        }
        const on = words[1] === 'on';
        // A guild admin's "all" is their server only; the bot
        // owner's stays army-wide (DM or guild).
        if (!isBotOwner && msg.guildId) {
          setInteractAll(on, { guildId: msg.guildId });
          return msg.reply(on
            ? 'interaction on in this server — say jarvis, @mention a bot, or reply to one.'
            : 'interaction off in this server — wake/mention/reply-to ignored here. DMs and pinned sessions still work.');
        }
        setInteractAll(on);
        return msg.reply(on
          ? 'interaction on everywhere — say jarvis, @mention a bot, or reply to one.'
          : 'interaction off everywhere — wake/mention/reply-to ignored. DMs and pinned sessions still work.');
      }
      if (words.length && words[0] !== 'on' && words[0] !== 'off') {
        return msg.reply(`usage: ${config.prefix}interact [on|off|all on|all off]`);
      }
      const c = cfg(msg.channelId, msg.guildId);
      c.interact = words[0] !== 'off';
      saveState();
      return msg.reply(c.interact
        ? 'interaction on here — say jarvis, @mention a bot, or reply to one.'
        : 'interaction off here — wake/mention/reply-to ignored. sessions and reactions unchanged.');
    }

    case 'ai':
    case 'replymode': {
      const c = cfg(msg.channelId, msg.guildId);
      c.reply = (arg || 'on').toLowerCase() !== 'off';
      saveState(); refresh();
      return msg.reply(`reply mode ${c.reply ? 'on' : 'off'}.`);
    }

    case 'reactmode': {
      const c = cfg(msg.channelId, msg.guildId);
      c.react = (arg || 'on').toLowerCase() !== 'off';
      saveState();
      return msg.reply(`reaction mode ${c.react ? 'on' : 'off'}.`);
    }

    case 'autochat': {
      const c = cfg(msg.channelId, msg.guildId);
      const word = (arg || 'on').toLowerCase();
      if (!['on', 'off', 'auto'].includes(word)) {
        return msg.reply(`usage: ${config.prefix}autochat [on|off|auto] — auto (default) banters when people are around`);
      }
      c.autoChat = word === 'on' ? true : word === 'off' ? false : null;
      saveState(); refresh();
      return msg.reply(word === 'auto'
        ? 'autochat auto — bots banter here when people have been around recently.'
        : `autochat ${word}${word === 'on' ? ' — bots banter here on their own' : ' — no bot banter here'}.`);
    }

    case 'vibe': {
      const word = (arg || '').toLowerCase().trim();
      if (!['chill', 'normal', 'chaotic'].includes(word)) {
        return msg.reply(`usage: ${config.prefix}vibe chill|normal|chaotic — scales banter, chime-ins, ambient + roast meanness (chill light, normal mean, chaotic brutal; pack always escalates)`);
      }
      const c = cfg(msg.channelId, msg.guildId);
      c.vibe = normalizeVibe(word);
      saveState(); refresh();
      return msg.reply(`vibe ${c.vibe} here.`);
    }

    case 'speed': {
      const parsedSpeed = parseSpeedArgs(rest);
      const usage = `usage: ${config.prefix}speed slow|normal|fast|instant|<0.25-4> (this channel) · ` +
        `${config.prefix}speed global <...> (everywhere) · ${config.prefix}speed reset (clear channel override)`;
      if (!parsedSpeed.ok) return msg.reply(usage);
      const c = msg.guildId ? cfg(msg.channelId, msg.guildId) : null;
      if (parsedSpeed.scope === 'show') {
        return msg.reply(
          `chat speed here ${speedLabel(effectiveSpeed(c, state.chatSpeed))}` +
          `${c?.speed != null ? ' (channel override)' : ''} · global ${speedLabel(state.chatSpeed)}. ${usage}`);
      }
      if (parsedSpeed.scope === 'reset') {
        if (!c) return msg.reply('channel override only makes sense in a server channel.');
        c.speed = null;
        saveState();
        return msg.reply(`speed override cleared here — back to global ${speedLabel(state.chatSpeed)}.`);
      }
      if (parsedSpeed.scope === 'global') {
        state.chatSpeed = parsedSpeed.value;
        saveState();
        return msg.reply(`chat speed ${speedLabel(state.chatSpeed)} everywhere` +
          `${c?.speed != null ? ' (this channel keeps its override)' : ''}. ` +
          'Pacing only — message budget/cooldowns unchanged.');
      }
      if (!c) {
        return msg.reply(`in DMs use ${config.prefix}speed global <...> — channel speed needs a server channel.`);
      }
      c.speed = parsedSpeed.value;
      saveState();
      return msg.reply(`chat speed ${speedLabel(c.speed)} here ` +
        `(global ${speedLabel(state.chatSpeed)}). Pacing only — budget/cooldowns unchanged.`);
    }

    case 'pack': {
      const targetUser = msg.mentions.users.first();
      if (!targetUser) {
        return msg.reply(`usage: ${config.prefix}pack @user [rounds] [vc] — anyone can also say jarvis pack me`);
      }
      if (targetUser.bot) return msg.reply('pack is for volunteers, not bots');
      const wantVc = rest.some((w) => /^vc$/i.test(w));
      const textAllowed = textAllowedHere(
        msg.guildId, msg.channelId, null, msg.channel);
      if (!wantVc && !textAllowed) {
        return msg.reply(blockedText(msg.channelId));
      }
      const rounds = Number.parseInt(rest.find((w) => /^\d+$/.test(w)), 10) || 10;
      const pool = [...live.entries()]
        .map(([id, client]) => {
          const rec = store.byId(id) ?? client.jarvis;
          return { id, label: rec?.label, client, rec };
        })
        .filter((e) => e.rec);
      const person = state.people?.[`${msg.guildId}:${targetUser.id}`];
      const target = {
        id: targetUser.id,
        name: msg.mentions.members?.first()?.displayName ?? targetUser.username,
        likes: (person?.likes ?? []).map((l) => l.value)
      };
      if (wantVc) {
        const vc = msg.mentions.members?.first()?.voice?.channel;
        if (!vc) {
          return msg.reply(`${target.name} is not in a voice channel — vc pack needs them in vc. drop vc for a text pack.`);
        }
        if (!voiceAllowedHere(msg.guildId, vc.id)) {
          return msg.reply(blockedVoice(vc.id));
        }
        const vcResult = await runVcPack(msg, pool, target, rounds,
          { vc, textAllowed });
        if (vcResult === 'busy') return msg.reply('a pack is already running here');
        if (vcResult === 'empty') return msg.reply('no bots online to pack with');
        return undefined;
      }
      const result = await startPack(pool, msg.channel, target,
        rounds, { wakeSleeping: true });
      if (result === 'busy') return msg.reply('a pack is already running here');
      if (result === 'cooldown') return msg.reply('that target is on pack cooldown, give it a minute');
      if (result === 'empty') return msg.reply('no bots online to pack with');
      return undefined;
    }

    case 'trend': {
      const sub = (rest[0] || '').toLowerCase().trim();
      state.trends = Array.isArray(state.trends) ? state.trends : [];
      if (sub === 'list' || !sub) {
        return msg.reply(state.trends.length
          ? state.trends.map((t, i) => `${i + 1}. ${t}`).join('\n')
          : `no live trends yet — ${config.prefix}trend add <text>`);
      }
      if (sub === 'add') {
        const text = rest.slice(1).join(' ').trim().slice(0, 80);
        if (!text) return msg.reply(`usage: ${config.prefix}trend add <text>`);
        if (state.trends.length >= 50) return msg.reply('trend list full (50) — remove one first');
        if (containsSlur(text)) return msg.reply('nah, not adding that as a trend.');
        if (!state.trends.includes(text)) state.trends.push(text);
        saveState();
        return msg.reply(`trend added: ${text} — bots will work it in`);
      }
      if (sub === 'remove') {
        const n = Number.parseInt(rest[1], 10);
        if (!n || n < 1 || n > state.trends.length) {
          return msg.reply(`usage: ${config.prefix}trend remove <1-${state.trends.length}>`);
        }
        const [gone] = state.trends.splice(n - 1, 1);
        saveState();
        return msg.reply(`trend removed: ${gone}`);
      }
      return msg.reply(`usage: ${config.prefix}trend add <text> · list · remove <n>`);
    }

    case 'rate': {
      const c = cfg(msg.channelId, msg.guildId);
      c.reactRate = Math.min(1, Math.max(0.02, Number(arg) || 0.15));
      saveState();
      return msg.reply(`reaction rate ${Math.round(c.reactRate * 100)}%.`);
    }

    case 'chat': {
      const target = msg.mentions.users.first() ?? msg.author;
      const label = arg.replace(/<@!?\d+>/g, '').trim().split(/\s+/)[0];
      const awakeIds = awakeRecords(store.all())
        .filter((r) => live.has(r.id)).map((r) => r.id);
      const rec = label
        ? store.get(label)
        : store.byId(awakeIds[Math.floor(Math.random() * awakeIds.length)]);
      if (!rec || !live.has(rec.id)) return msg.reply('no bot available.');
      if (!textAllowedHere(msg.guildId, msg.channelId, null, msg.channel)) {
        return msg.reply(blockedText(msg.channelId));
      }
      if (label) wakeBot(rec); // owner explicitly pinned this bot
      startSession(msg.channelId, target.id, rec.id, 12);
      return msg.reply(`${rec.label} is talking to ${target.username}. 12 turns or 15 min idle.`);
    }

    case 'endchat': {
      const target = msg.mentions.users.first() ?? msg.author;
      endSession(msg.channelId, target.id);
      return msg.reply('session closed.');
    }

    case 'listen': {
      // parseListenArg: all | off | <label> | <label> on|off.
      const parsed = parseListenArg(arg, store.all());
      if (parsed.kind === 'usage') {
        return msg.reply(
          `usage: ${config.prefix}listen <label|all|off|<label> off>`);
      }
      if (parsed.kind === 'unknown') return msg.reply('unknown bot.');
      for (const { id, patch } of setListenerState(
        store.all(), parsed.targets, parsed.on)) {
        store.update(id, patch);
      }
      let attached = 0;
      for (const r of parsed.targets) {
        const rec = store.byId(r.id) ?? r;
        const c = live.get(rec.id);
        if (!c) continue;
        if (!parsed.on) { detachEars(c); continue; }
        // Already in voice + awake? Ears on now, no rejoin needed.
        const awake = awakeRecords([rec]).length > 0;
        const slots = voiceSlotsOf(c).filter((slot) =>
          voiceJoinAllowedHere(slot.guildId, slot.channelId, null,
            c.guilds?.cache?.get(slot.guildId)));
        if (awake && slots.length && attachEars(c, rec)) attached++;
      }
      const names = parsed.targets.map((x) => x.label).join(', ');
      if (!parsed.on) {
        return msg.reply(parsed.kind === 'off'
          ? 'ears off.'
          : `ears off for ${names}.`);
      }
      return msg.reply(attached
        ? `listening: ${names} (${attached} live now).`
        : `listening: ${names} — applies when they join voice.`);
    }

    case 'convo': {
      if (!textAllowedHere(msg.guildId, msg.channelId, null, msg.channel)) {
        return msg.reply(blockedText(msg.channelId));
      }
      const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
      const cast = bots.filter((b) => awakeIds.has(b.jarvis.id))
        .sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return msg.reply('need two awake bots online (!wake all).');
      const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
      // !convo · !convo 8 · !convo space travel · !convo 8 space travel
      let turns = 6;
      let topicWords = rest;
      if (rest.length && /^\d+$/.test(rest[0])) {
        turns = clamp(Number(rest[0]), 1, 20);
        topicWords = rest.slice(1);
      }
      const topic = truncate(topicWords.join(' '), 200) || null;
      const n = await runConvo(msg.channel, a, b, turns, { clients: live, topic });
      return n ? null : msg.reply('a convo is already running here, or it stopped early.');
    }

    case 'stopconvo':
      return msg.reply(stopConvo(msg.channelId)
        ? 'stopping the convo here.'
        : 'no convo running here.');

    case 'say': {
      const [label, ...words] = rest;
      if (!label || !words.length) {
        return msg.reply(`usage: ${config.prefix}say <label> <words>`);
      }
      const rec = store.get(label);
      if (!rec) return msg.reply('unknown bot.');
      const c = live.get(rec.id);
      if (!c) return msg.reply(`${rec.label} is offline.`);
      const slot = voiceSlotsOf(c)
        .find((x) => x.guildId === msg.guildId) ?? voiceSlotsOf(c)[0];
      if (slot && !voiceJoinAllowedHere(slot.guildId, slot.channelId,
        null, c.guilds?.cache?.get(slot.guildId))) {
        enforceVoiceAllowlist(slot.guildId);
        return msg.reply(blockedVoice(slot.channelId));
      }
      wakeBot(rec);
      await loadVoiceProfile();
      const queued = speakWithProfile(c, rec, words.join(' '),
        slot ? { guildId: slot.guildId, channelId: slot.channelId } : {});
      return queued ? msg.react('✅') : msg.reply(`${rec.label}'s speech queue is full.`);
    }

    case 'status': {
      const access = msg.guildId
        ? normalizeChannelAccess(guildCfg(msg.guildId).channelAccess) : null;
      const off = SYSTEM_KEYS
        .filter((k) => k !== 'shareAiKey' && !systemEnabled(state, k));
      return msg.reply(
        `online ${live.size}/${store.all().length} · voice ${connections.size} · ears ` +
        `${store.all().filter((b) => b.listener).length} · sessions ${sessionCount()} · ` +
        `limited ${store.all().filter((b) => b.limited && live.has(b.id)).length} · brain ${brainMode()}` +
        `${access ? `\nchannels mode ${access.mode} (text ${access.text.length}/voice ${access.voice.length})` : ''}` +
        `\n${leadersLine(msg.guildId)}` +
        `\nsystems off: ${off.length ? off.join(', ') : 'none'}`
      );
    }

    case 'reset': {
      reset();
      resetChannelMemory();
      // Engine dialogue/open loops/learning wipe too. People
      // memory + progression stay (per-person wipe is
      // "jarvis forget me"); say so plainly.
      const mod = await loadEngine();
      let engineNote = 'engine dialogue/open loops wiped';
      try {
        if (mod?.resetEngine) {
          callEngine(mod.resetEngine, { state, opts: { state } });
        } else {
          delete state.engine;
          delete state.openLoops;
          delete state.dialogue;
          if (mod?.ensureEngineState) {
            callEngine(mod.ensureEngineState, { state, opts: { state } });
          }
        }
      } catch { engineNote = 'engine wipe hit an error, check !doctor'; }
      if (state.converse) {
        state.converse.debates = {};
        state.converse.followUps = {};
      }
      saveState();
      return msg.reply(
        `memory wiped — brain contexts, channel memory, ${engineNote}, `
        + 'debates/follow-ups cleared. people memory and progression '
        + 'kept (anyone can wipe their own with "jarvis forget me").');
    }


    case 'config': {
      const page = (rest[0] || 'main').toLowerCase();
      const ctx = panelCtx({
        channelId: msg.channelId, guildId: msg.guildId, page
      });
      const sent = await msg.reply(panelPayload(ctx, page));
      registerPanel(sent.id, msg.author.id,
        { channelId: msg.channelId, guildId: msg.guildId }, page);
      return undefined;
    }

    case 'preset': {
      const p = config.prefix;
      const usage = `usage: ${p}preset <name> [guild|global|group <group>] · ${p}preset list · ${p}preset save <name> · ${p}preset load <name> [guild|global|group <group>] · ${p}preset delete <name>`;
      const sub = (rest[0] || '').toLowerCase();
      const ctx = { channelId: msg.channelId, guildId: msg.guildId };
      if (!sub || sub === 'list') {
        return msg.reply(
          `presets: ${presetNames(state, msg.guildId).join(', ')}\n${usage}\n` +
          'channel scope = this channel; guild = this server only (its channels + defaults); global = every channel + guild defaults + automation; group = squad vibe/speed/auto-banter.');
      }
      if (sub === 'save') {
        const saved = saveCustomPreset(state, rest[1], ctx);
        if (saved.ok) saveState();
        return msg.reply(saved.ok
          ? `saved current settings as preset ${saved.name}.`
          : saved.error);
      }
      if (sub === 'delete' || sub === 'remove') {
        const gone = deleteCustomPreset(state, rest[1], msg.guildId);
        if (gone.ok) saveState();
        return msg.reply(gone.ok ? `preset ${gone.name} deleted.` : gone.error);
      }
      const name = sub === 'load' ? rest[1] : rest[0];
      const tail = (sub === 'load' ? rest.slice(2) : rest.slice(1))
        .map((w) => w.toLowerCase());
      if (!name) return msg.reply(usage);
      let scope = 'channel';
      if (tail[0] === 'guild') scope = 'guild';
      else if (tail[0] === 'global') scope = 'global';
      else if (tail[0] === 'group') {
        scope = 'group';
        ctx.groupName = tail[1];
        if (!ctx.groupName) return msg.reply(usage);
      } else if (tail.length) return msg.reply(usage);
      const result = applyPreset(state, name, scope, ctx);
      if (!result.ok) return msg.reply(result.error);
      saveState();
      refresh();
      setPresenceEnabled(state.presenceEnabled !== false);
      setSleepEnabled(state.sleepEnabled !== false);
      return msg.reply(
        `preset ${result.name} applied ${scope === 'global'
          ? 'everywhere (all channels + defaults + automation)'
          : scope === 'guild'
            ? 'in this server (its channels + defaults)'
            : scope === 'group' ? `to group ${result.group}` : 'here'}.`);
    }

    case 'group': {
      const p = config.prefix;
      const usage = `usage: ${p}group create <name> <bot...> · add/remove <name> <bot> · leader <name> <bot> · delete <name> · list · <name> · set <name> <key> <value> · summon <name> · convo <name> [topic] · pack <name> @user [rounds] · say <name> [words]`;
      const sub = (rest[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const groups = listGroups(state, msg.guildId);
        return msg.reply(groups.length
          ? groups.map((g) => describeGroup(g, store.all())).join('\n')
          : `no groups yet — ${p}group create <name> <bot1> <bot2>...`);
      }
      if (sub === 'create') {
        const result = createGroup(state, rest[1], rest.slice(2),
          store.all(), { guildId: msg.guildId });
        if (!result.ok) return msg.reply(result.error);
        saveState();
        return msg.reply(
          `group ${describeGroup(result.group, store.all())} created.` +
          (result.unknown.length
            ? ` unknown bots skipped: ${result.unknown.join(', ')}` : ''));
      }
      if (sub === 'delete' || sub === 'remove-group') {
        const gone = deleteGroup(state, rest[1], msg.guildId);
        if (gone.ok) saveState();
        return msg.reply(gone.ok ? `group ${gone.name} deleted.` : gone.error);
      }
      if (sub === 'add' || sub === 'remove') {
        // Bot may be a multi-word display name: try the rest joined.
        let result = groupMembership(state, rest[1], rest[2],
          store.all(), sub === 'add', msg.guildId);
        if (!result.ok && rest.length > 3) {
          result = groupMembership(state, rest[1],
            rest.slice(2).join(' '), store.all(), sub === 'add',
            msg.guildId);
        }
        if (!result.ok) return msg.reply(result.error);
        saveState();
        return msg.reply(
          `${botName(result.rec)} ${sub === 'add' ? 'added to' : 'removed from'} ${result.group.name}.`
          + `${result.group.leaderId === result.rec.id && sub === 'add' ? ' (leader)' : ''}`);
      }
      if (sub === 'leader') {
        const group = getGroup(state, rest[1], msg.guildId);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        if (!rest[2]) {
          const leader = leaderOf(group, store.all());
          const acting = leaderRecFor(group);
          return msg.reply(
            `${group.name} leader: ${leader && typeof leader === 'object' ? botName(leader) : leader ?? 'none'}`
            + `${acting && acting.id !== group.leaderId ? ` (acting now: ${botName(acting)})` : ''}. `
            + `change with ${p}group leader ${group.name} <bot>`);
        }
        let result = setGroupLeader(state, rest[1], rest[2],
          store.all(), msg.guildId);
        if (!result.ok && rest.length > 3) {
          result = setGroupLeader(state, rest[1],
            rest.slice(2).join(' '), store.all(), msg.guildId);
        }
        if (!result.ok) return msg.reply(result.error);
        saveState();
        markActivity(result.rec.id, 'banter', 10 * 60_000);
        return msg.reply(
          `${botName(result.rec)} leads ${result.group.name} now — joins/speaks first for the group.`);
      }
      if (sub === 'set') {
        const key = (rest[2] || '').toLowerCase();
        // channels: #mentions with optional text:/voice: prefixes,
        // bare mentions typed from the guild cache.
        if (key === 'channels') {
          const group = getGroup(state, rest[1], msg.guildId);
          if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
          const tokens = rest.slice(3);
          if (!tokens.length) {
            const ch = group.settings.channels;
            return msg.reply(
              `${group.name} channels — text ${ch.text.length ? ch.text.map((id) => `<#${id}>`).join(' ') : 'unrestricted'} · voice ${ch.voice.length ? ch.voice.map((id) => `<#${id}>`).join(' ') : 'unrestricted'}\n`
              + `set with ${p}group set ${group.name} channels text:<#ch> voice:<#vc> (bare mentions ok, none clears)`);
          }
          if (tokens.length === 1
            && /^(none|off|clear|all)$/i.test(tokens[0])) {
            const cleared = setGroupSetting(state, rest[1], 'channels',
              'none', msg.guildId);
            if (!cleared.ok) return msg.reply(cleared.error);
            saveState();
            return msg.reply(`${group.name} channel restriction cleared — guild allowlist still applies.`);
          }
          const { refs, unknown } = parseChannelRefs(tokens, msg.guild);
          if (!refs.length) {
            return msg.reply(
              `no usable channels${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}. `
              + `usage: ${p}group set ${group.name} channels text:<#ch> voice:<#vc>`);
          }
          // Only kinds named in this command change; the other
          // kind keeps its current restriction.
          const next = {
            text: [...group.settings.channels.text],
            voice: [...group.settings.channels.voice]
          };
          for (const kind of ['text', 'voice']) {
            const ids = refs.filter((r) => r.kind === kind).map((r) => r.id);
            if (ids.length) next[kind] = [...new Set(ids)];
          }
          const result = setGroupSetting(state, rest[1], 'channels',
            next, msg.guildId);
          if (!result.ok) return msg.reply(result.error);
          saveState();
          const conflicts = msg.guildId ? conflictsFor(msg.guildId)
            .filter((w) => w.includes(group.name)) : [];
          return msg.reply(
            `${group.name} channels = text ${next.text.length ? next.text.map((id) => `<#${id}>`).join(' ') : 'unrestricted'} · voice ${next.voice.length ? next.voice.map((id) => `<#${id}>`).join(' ') : 'unrestricted'} (intersects guild allowlist).`
            + `${unknown.length ? `\nunknown/skipped: ${unknown.join(', ')}` : ''}`
            + `${conflicts.length ? `\n⚠️ ${conflicts.join('\n⚠️ ')}` : ''}`);
        }
        const result = setGroupSetting(state, rest[1], rest[2],
          rest.slice(3).join(' '), msg.guildId);
        if (!result.ok) return msg.reply(result.error);
        saveState();
        if (result.key === 'sleepExempt') {
          setSleepEnabled(state.sleepEnabled !== false);
        }
        const shown = result.value && typeof result.value === 'object'
          ? JSON.stringify(result.value) : result.value;
        return msg.reply(`${result.group.name} ${result.key} = ${shown}.`
          + `${msg.guildId ? conflictSuffix(msg.guildId) : ''}`);
      }
      if (sub === 'summon') {
        const group = getGroup(state, rest[1], msg.guildId);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        const vc = msg.member?.voice?.channel;
        if (!vc) return msg.reply('get in a voice channel first.');
        if (!voiceAllowedHere(msg.guildId, vc.id, group)) {
          return msg.reply(blockedVoice(vc.id, group));
        }
        const recs = orderByLeader(group, groupRecords(group));
        const lead = markLeader(group, recs, 'vc');
        const brought = await joinBots(vc.id, recs,
          { guildId: msg.guildId, group });
        return msg.reply(
          `group ${group.name}: ${brought} bot(s) pulled up to ${vc.name}`
          + `${lead ? `, ${botName(lead)} first` : ''}.`);
      }
      if (sub === 'convo') {
        const group = getGroup(state, rest[1], msg.guildId);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        if (!textAllowedHere(msg.guildId, msg.channelId, group, msg.channel)) {
          return msg.reply(blockedText(msg.channelId, group));
        }
        const topic = truncate(rest.slice(2).join(' '), 200) || null;
        const n = await runGroupConvo(msg.channel, group, topic);
        return n ? undefined
          : msg.reply('group convo could not start (need 2+ online members, no convo already running here).');
      }
      if (sub === 'pack') {
        const group = getGroup(state, rest[1], msg.guildId);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        const targetUser = msg.mentions.users.first();
        if (!targetUser || targetUser.bot) {
          return msg.reply(`usage: ${p}group pack <name> @user [rounds] [vc]`);
        }
        const wantVc = rest.some((w) => /^vc$/i.test(w));
        const textAllowed = textAllowedHere(
          msg.guildId, msg.channelId, group, msg.channel);
        if (!wantVc && !textAllowed) {
          return msg.reply(blockedText(msg.channelId, group));
        }
        const rounds = Number.parseInt(
          rest.find((w) => /^\d+$/.test(w)), 10) || 10;
        const pool = groupPool(group); // leader first
        markLeader(group, pool.map((e) => e.rec), 'pack');
        const person = state.people?.[`${msg.guildId}:${targetUser.id}`];
        const target = {
          id: targetUser.id,
          name: msg.mentions.members?.first()?.displayName
            ?? targetUser.username,
          likes: (person?.likes ?? []).map((l) => l.value)
        };
        if (wantVc) {
          const vc = msg.mentions.members?.first()?.voice?.channel;
          if (!vc) {
            return msg.reply(`${target.name} is not in a voice channel — vc pack needs them in vc. drop vc for a text pack.`);
          }
          if (!voiceAllowedHere(msg.guildId, vc.id, group)) {
            return msg.reply(blockedVoice(vc.id, group));
          }
          const vcResult = await runVcPack(msg, pool, target, rounds,
            { group, vc, textAllowed });
          if (vcResult === 'busy') return msg.reply('a pack is already running here');
          if (vcResult === 'empty') return msg.reply('no group bots online to pack with');
          return undefined;
        }
        const result = await startPack(pool, msg.channel, target,
          rounds, { wakeSleeping: true });
        if (result === 'busy') return msg.reply('a pack is already running here');
        if (result === 'cooldown') return msg.reply('that target is on pack cooldown, give it a minute');
        if (result === 'empty') return msg.reply('no group bots online to pack with');
        return undefined;
      }
      if (sub === 'say') {
        const group = getGroup(state, rest[1], msg.guildId);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        if (!textAllowedHere(msg.guildId, msg.channelId, group, msg.channel)) {
          return msg.reply(blockedText(msg.channelId, group));
        }
        const words = truncate(rest.slice(2).join(' '), MAX_SAY_CHARS);
        const cast = orderByLeader(group,
          groupRecords(group).filter((r) => live.has(r.id)));
        if (!cast.length) return msg.reply('no group bots online.');
        markLeader(group, cast, 'banter');
        for (const rec of cast.slice(0, 8)) {
          wakeBot(rec);
          const text = words || voiceFor(rec).line('smalltalk', {
            topic: group.settings.niche ?? undefined,
            topicChance: group.settings.niche ? 0.5 : 0
          });
          await sendAsBot(live.get(rec.id), rec, msg.channel, text, 'group');
        }
        return undefined;
      }
      const group = getGroup(state, sub, msg.guildId);
      if (group) {
        const s = group.settings;
        const leader = leaderOf(group, store.all());
        const acting = leaderRecFor(group);
        const ch = s.channels ?? { text: [], voice: [] };
        return msg.reply([
          describeGroup(group, store.all()),
          `leader ${leader && typeof leader === 'object' ? botName(leader) : leader ?? 'none'}`
            + `${acting && acting.id !== group.leaderId ? ` · acting ${botName(acting)}` : ''}`
            + ` · channels text ${ch.text.length ? ch.text.map((id) => `<#${id}>`).join(' ') : 'unrestricted'}`
            + ` · voice ${ch.voice.length ? ch.voice.map((id) => `<#${id}>`).join(' ') : 'unrestricted'}`,
          `settings — vibe ${s.vibe ?? 'inherit'} · speed ${s.speed != null ? speedLabel(s.speed) : 'inherit'} · niche ${s.niche ?? '—'} · sleep exempt ${s.sleepExempt ? 'on' : 'off'} · home ${s.homeChannelId ? `<#${s.homeChannelId}>` : '—'} · vc ${s.vcChannelId ? `<#${s.vcChannelId}>` : '—'} · min humans ${s.minHumans ?? 1}`,
          `automation — ${Object.entries(group.automation).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(' · ')}`,
          `change with ${p}group set ${group.name} <key> <value>, ${p}group leader ${group.name} <bot>, or ${p}config`
        ].join('\n'));
      }
      return msg.reply(usage);
    }

    case 'channels': {
      const p = config.prefix;
      const usage = `usage: ${p}channels [list] · allow <#ch...> · deny <#ch...> · blacklist <#ch...> · unblacklist <#ch...> · mode all|allowlist · clear`;
      if (!msg.guildId) {
        return msg.reply('channel allowlist is per-server — use this in a server. DMs are never restricted.');
      }
      const g = guildV3State(state, msg.guildId);
      const access = normalizeChannelAccess(g.channelAccess);
      g.channelAccess = access;
      const sub = (rest[0] || 'list').toLowerCase();
      const summary = () => `channels here — mode ${access.mode} · text ${access.text.length} allowed · voice ${access.voice.length} allowed\n${describeChannelAccess(access)}`
        + `${access.mode === 'allowlist' && !access.text.length && !access.voice.length ? '\n⚠️ allowlist is empty: bots operate nowhere in this server until you allow channels (or mode all)' : ''}`
        + conflictSuffix(msg.guildId);
      if (sub === 'list' || sub === 'show') {
        return msg.reply(`${summary()}\n${usage}`);
      }
      if (sub === 'blacklist' || sub === 'unblacklist') {
        const { refs, unknown } = parseChannelRefs(rest.slice(1), msg.guild);
        if (!refs.length) {
          return msg.reply(`${usage}${unknown.length ? `\nunknown: ${unknown.join(', ')}` : ''}`);
        }
        for (const ref of refs) {
          if (sub === 'blacklist') blacklistChannel(access, ref.id);
          else unblacklistChannel(access, ref.id);
        }
        g.channelAccess = access;
        saveState();
        refresh();
        const left = sub === 'blacklist'
          ? enforceVoiceAllowlist(msg.guildId) : 0;
        return msg.reply(
          `${sub}ed ${refs.map((r) => `<#${r.id}>`).join(' ')}.`
          + `${sub === 'blacklist' ? ' bots will never talk, react, or join VC there (owner commands still work).' : ''}`
          + `${left ? ` ${left} bot(s) left blacklisted voice.` : ''}`
          + `${unknown.length ? `\nunknown/skipped: ${unknown.join(', ')}` : ''}`
          + `\n${summary()}`);
      }
      if (sub === 'allow' || sub === 'add' || sub === 'deny'
        || sub === 'remove') {
        const allow = sub === 'allow' || sub === 'add';
        const { refs, unknown } = parseChannelRefs(rest.slice(1), msg.guild);
        if (!refs.length) {
          return msg.reply(`${usage}${unknown.length ? `\nunknown: ${unknown.join(', ')}` : ''}`);
        }
        for (const ref of refs) {
          if (allow) allowChannel(access, ref.id, ref.kind);
          else denyChannel(access, ref.id, ref.kind);
        }
        g.channelAccess = access;
        saveState();
        refresh();
        const left = allow ? 0 : enforceVoiceAllowlist(msg.guildId);
        return msg.reply(
          `${allow ? 'allowed' : 'denied'} ${refs.map((r) => `<#${r.id}> (${r.kind})`).join(' ')}.`
          + `${access.mode === 'all' ? ` mode is still all — everything is allowed anyway; ${p}channels mode allowlist to enforce this list.` : ''}`
          + `${left ? ` ${left} bot(s) left now-disallowed voice.` : ''}`
          + `${unknown.length ? `\nunknown/skipped: ${unknown.join(', ')}` : ''}`
          + `\n${summary()}`);
      }
      if (sub === 'mode') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!['all', 'allowlist'].includes(wanted)) {
          return msg.reply(`usage: ${p}channels mode all|allowlist`);
        }
        setChannelMode(access, wanted);
        g.channelAccess = access;
        saveState();
        refresh();
        const left = wanted === 'allowlist'
          ? enforceVoiceAllowlist(msg.guildId) : 0;
        return msg.reply(
          `channel mode ${wanted} here.${left ? ` ${left} bot(s) left now-disallowed voice.` : ''}`
          + `\n${summary()}`);
      }
      if (sub === 'clear') {
        clearChannelAccess(access);
        g.channelAccess = access;
        saveState();
        refresh();
        const left = enforceVoiceAllowlist(msg.guildId);
        return msg.reply(
          `allowlist cleared (mode kept: ${access.mode}).`
          + `${access.mode === 'allowlist' ? ' ⚠️ mode is allowlist with an empty list — bots operate nowhere here until you allow channels or switch mode all.' : ''}`
          + `${left ? ` ${left} bot(s) left voice.` : ''}`
          + `\n${summary()}`);
      }
      return msg.reply(usage);
    }

    case 'personality': {
      const p = config.prefix;
      const usage = `usage: ${p}personality list · ${p}personality <bot> · ${p}personality <bot> <archetype> · ${p}personality <bot> set <trait> <value> · ${p}personality <bot> reroll\narchetypes: ${ARCHETYPE_IDS.join(', ')}`;
      const sub = (rest[0] || 'list').toLowerCase();
      if (sub === 'engine') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!wanted || wanted === 'show' || wanted === 'status') {
          return msg.reply(describeSpeakEngine()
            + `\n${p}voice engine own|google|auto — own = local Piper voices only, auto = local first with google fallback`);
        }
        const applied = setSpeakEngineMode(wanted);
        if (!applied) {
          return msg.reply(`unknown engine. ${p}voice engine own|google|auto`);
        }
        state.voiceEngine = applied;
        saveState();
        return msg.reply(`speaking engine ${applied} — ${describeSpeakEngine()}`);
      }
      if (!rest.length || sub === 'list') {
        const lines = store.all().map((rec) => {
          const profile = effectivePersonality(state, rec);
          const mood = moodFor(state, rec.id);
          return `${botName(rec)} — ${profile.archetypeLabel} · slang ${Math.round(profile.slang * 100)}% mean ${Math.round(profile.mean * 100)}% energy ${Math.round(profile.energy * 100)}% · mood ${mood.mood}${live.has(rec.id) ? '' : ' · offline'}`;
        });
        return msg.reply((lines.join('\n') || 'no bots in the pool.').slice(0, 1900));
      }
      if (sub === 'archetypes') return msg.reply(usage);
      const { rec, used } = resolveBotLoose(rest);
      if (!rec) return msg.reply(`unknown bot.\n${usage}`);
      const tail = rest.slice(used);
      if (!tail.length) return msg.reply(personalityDetail(rec));
      if (/^reroll$/i.test(tail[0])) {
        const next = rerollPersonality(rec);
        if (state.personalityDrift) delete state.personalityDrift[rec.id];
        store.update(rec.id, { personality: next });
        saveState();
        return msg.reply(`rerolled. drift cleared.\n${personalityDetail(store.byId(rec.id))}`);
      }
      // Sync advanced drift into the record first so trait/archetype
      // changes preserve it instead of silently dropping evolution.
      effectivePersonality(state, rec);
      if (/^set$/i.test(tail[0])) {
        const trait = tail[1];
        const value = tail.slice(2).join(' ');
        if (!trait || !value) return msg.reply(usage);
        const result = setPersonalityTrait(rec, trait, value);
        if (!result.ok) return msg.reply(result.error);
        store.update(rec.id, { personality: result.personality });
        return msg.reply(`${botName(rec)} ${canonicalTrait(trait) ?? trait} set. drift kept.\n${personalityDetail(store.byId(rec.id))}`);
      }
      const result = setPersonalityTrait(rec, 'archetype', tail.join(' '));
      if (!result.ok) return msg.reply(`${result.error}\n${usage}`);
      store.update(rec.id, { personality: result.personality });
      return msg.reply(`${botName(rec)} is ${tail.join(' ')} now. drift kept.\n${personalityDetail(store.byId(rec.id))}`);
    }

    case 'relationships': {
      if (!rest.length) {
        const lines = store.all().map((rec) => {
          const rel = relationshipLines(rec, 1);
          return `${botName(rec)} — allies ${rel.allies.join(', ') || 'none'} · rivals ${rel.rivals.join(', ') || 'none'}`;
        });
        return msg.reply((lines.join('\n') || 'no bots in the pool.').slice(0, 1900));
      }
      const { rec } = resolveBotLoose(rest);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      const rel = relationshipLines(rec, 5);
      return msg.reply([
        `${botName(rec)} relationships`,
        `allies: ${rel.allies.join('\n  ') || 'none'}`,
        `rivals: ${rel.rivals.join('\n  ') || 'none'}`
      ].join('\n'));
    }

    case 'slang': {
      const p = config.prefix;
      const usage = `usage: ${p}slang list · approve <phrase> · reject <phrase> · add <phrase> (owner add approves directly). slang is never auto-adopted.`;
      const sub = (rest[0] || 'list').toLowerCase();
      if (sub === 'engine') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!wanted || wanted === 'show' || wanted === 'status') {
          return msg.reply(describeSpeakEngine()
            + `\n${p}voice engine own|google|auto — own = local Piper voices only, auto = local first with google fallback`);
        }
        const applied = setSpeakEngineMode(wanted);
        if (!applied) {
          return msg.reply(`unknown engine. ${p}voice engine own|google|auto`);
        }
        state.voiceEngine = applied;
        saveState();
        return msg.reply(`speaking engine ${applied} — ${describeSpeakEngine()}`);
      }
      if (!rest.length || sub === 'list') {
        const reviewable = slangCandidates(state,
          { limit: 15, guildId: msg.guildId });
        const approved = approvedSlang(state, msg.guildId);
        return msg.reply([
          reviewable.length
            ? `reviewable (5+ uses, 3+ people):\n${reviewable.map((c) => `  ${c.phrase} — ${c.count}x from ${c.speakerCount} people`).join('\n')}`
            : 'nothing reviewable yet (needs 5+ uses from 3+ people).',
          `approved: ${approved.length ? approved.join(', ') : 'none'}`,
          usage
        ].join('\n').slice(0, 1900));
      }
      const phrase = rest.slice(1).join(' ').trim();
      if (!phrase) return msg.reply(usage);
      if (sub === 'approve' || sub === 'add') {
        const botNames = store.all()
          .flatMap((r) => [r.label, r.displayName].filter(Boolean));
        const result = approveSlang(state, phrase,
          { botNames, guildId: msg.guildId });
        if (!result.ok) {
          return msg.reply(`"${phrase}" filtered — slang must be 1-3 plain words, not blocked, not just known slang or a bot name.`);
        }
        saveState();
        return msg.reply(`approved: ${result.phrase}. bots may work it in now.`);
      }
      if (sub === 'reject' || sub === 'remove') {
        const result = rejectSlang(state, phrase,
          { guildId: msg.guildId });
        if (!result.ok) return msg.reply(usage);
        saveState();
        return msg.reply(`rejected: ${result.phrase}. it will not be suggested again.`);
      }
      return msg.reply(usage);
    }

    case 'profile': {
      if (!msg.guildId) return msg.reply('profiles are per-server — use this in a server.');
      const target = msg.mentions.users.first() ?? msg.author;
      const name = msg.mentions.members?.first()?.displayName
        ?? msg.member?.displayName ?? target.username;
      const famRows = Object.values(state.familiarity ?? {})
        .filter((e) => String(e?.userId) === String(target.id)
          && String(e?.guildId) === String(msg.guildId));
      const famCount = famRows.reduce((n, e) => Math.max(n, e.count ?? 0), 0);
      const familiarity = famCount >= 25 ? 'known well'
        : famCount >= 5 ? 'known' : famCount > 0 ? 'seen around' : 'new';
      const card = profileCard(state, {
        guildId: msg.guildId, userId: target.id, name, familiarity
      });
      return msg.reply(card.text);
    }

    case 'leaderboard': {
      if (!msg.guildId) return msg.reply('leaderboard is per-server — use this in a server.');
      const by = (rest[0] || 'xp').toLowerCase();
      if (!['xp', 'clout', 'streak'].includes(by)) {
        return msg.reply(`usage: ${config.prefix}leaderboard [xp|clout|streak]`);
      }
      const rows = leaderboard(state, msg.guildId, { by, limit: 10 });
      if (!rows.length) return msg.reply('nobody on the board yet.');
      return msg.reply(rows.map((r) =>
        `${r.rank}. <@${r.userId}> — ${r[by]} ${by} · level ${r.level} · ${r.title}`
      ).join('\n'));
    }

    case 'checkin': {
      if (!msg.guildId) return msg.reply('check-in is per-server — use this in a server.');
      const result = checkIn(state, {
        guildId: msg.guildId, userId: msg.author.id,
        timeZone: config.sleepTz
      });
      saveState();
      if (result.disabled) {
        return msg.reply(`progression is off — ${config.prefix}systems progression on to enable check-ins.`);
      }
      return msg.reply(result.alreadyCheckedIn
        ? `already checked in today. streak ${result.streak} day(s).`
        : `checked in. streak ${result.streak} day(s)${result.milestone ? ` · +${result.milestone.clout} clout milestone` : ''}${result.levelUp ? ` · level ${result.toLevel}` : ''}.`);
    }

    case 'events': {
      const p = config.prefix;
      const usage = `usage: ${p}events list · on|off [type] · start <type> · end\ntypes: ${EVENT_TYPE_LIST.join(', ')}`;
      if (!msg.guildId) return msg.reply('events are per-server — use this in a server.');
      const activity = guildActivity(state, msg.guildId);
      ensureActivityState(activity);
      const aliases = {
        daily: 'daily-question', trivia: 'trivia-night',
        roast: 'roast-tournament', debate: 'debate-league',
        wyr: 'wyr-marathon', bot: 'bot-of-week', chaos: 'chaos-hour'
      };
      const typeOf = (raw) => {
        const key = String(raw ?? '').toLowerCase().replace(/[\s_]+/g, '-');
        return EVENT_TYPES[key] ? key : aliases[key] ?? null;
      };
      const sub = (rest[0] || 'list').toLowerCase();
      if (sub === 'engine') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!wanted || wanted === 'show' || wanted === 'status') {
          return msg.reply(describeSpeakEngine()
            + `\n${p}voice engine own|google|auto — own = local Piper voices only, auto = local first with google fallback`);
        }
        const applied = setSpeakEngineMode(wanted);
        if (!applied) {
          return msg.reply(`unknown engine. ${p}voice engine own|google|auto`);
        }
        state.voiceEngine = applied;
        saveState();
        return msg.reply(`speaking engine ${applied} — ${describeSpeakEngine()}`);
      }
      if (!rest.length || sub === 'list') {
        const active = activity.events.active;
        return msg.reply([
          `events ${systemEnabled(state, 'events') && activity.config.events.enabled ? 'on' : 'off'} here · active: ${active ? `${active.type} (ends <t:${Math.floor(active.endsAt / 1000)}:R>)` : 'none'} · run ${activity.events.history.length} total`,
          ...EVENT_TYPE_LIST.map((type) => {
            const cfgEv = activity.events.config[type];
            const sched = cfgEv.schedule;
            return `${type} — ${cfgEv.enabled ? 'on' : 'off'} · ${sched.kind} ${String(sched.hour).padStart(2, '0')}:${String(sched.minute).padStart(2, '0')}`;
          }),
          usage
        ].join('\n'));
      }
      if (sub === 'on' || sub === 'off') {
        const on = sub === 'on';
        if (rest[1]) {
          const type = typeOf(rest.slice(1).join(' '));
          if (!type) return msg.reply(usage);
          setEventEnabled(activity, type, on);
          saveState();
          return msg.reply(`${type} ${on ? 'on' : 'off'} here.`);
        }
        setSystemEnabled(state, 'events', on);
        activity.config.events.enabled = on;
        saveState();
        refresh();
        return msg.reply(`events ${on ? 'on' : 'off'}${on ? ' — scheduled events will run here' : ' — no scheduled events; manual start still works'}.`);
      }
      if (sub === 'start') {
        const type = typeOf(rest.slice(1).join(' '));
        if (!type) return msg.reply(usage);
        const canAnnounce = textAllowedHere(
          msg.guildId, msg.channelId, null, msg.channel);
        const event = await startEventHere(msg.guildId, type, msg.channel);
        if (!event) return msg.reply(`could not start ${type}.`);
        return msg.reply(
          `${type} started, ends <t:${Math.floor(event.endsAt / 1000)}:R>.`
          + `${canAnnounce ? '' : ' bots cannot announce in this channel (allowlist) — started anyway.'}`
          + `${systemEnabled(state, 'events') ? '' : ' note: events system is off, so nothing else will auto-start.'}`);
      }
      if (sub === 'end' || sub === 'stop') {
        const done = await endEventHere(msg.guildId, msg.channel);
        return msg.reply(done
          ? `${done.event.type} ended. ${done.recap}`
          : 'no event running here.');
      }
      return msg.reply(usage);
    }

    case 'activity': {
      const p = config.prefix;
      const sub = (rest[0] || 'status').toLowerCase();
      const activity = msg.guildId ? guildActivity(state, msg.guildId) : null;
      if (activity) ensureActivityState(activity);
      if (sub === 'on' || sub === 'off') {
        const on = sub === 'on';
        setSystemEnabled(state, 'activity', on);
        if (activity) activity.config.enabled = on;
        saveState();
        refresh();
        return msg.reply(`activity engine ${on ? 'on — bots will work dead chat here' : 'off — no proactive interventions'}.`);
      }
      if (sub !== 'status' && rest.length) {
        return msg.reply(`usage: ${p}activity [on|off|status]`);
      }
      if (!activity) {
        return msg.reply(`activity system ${systemEnabled(state, 'activity') ? 'on' : 'off'} (per-server stats need a server channel).`);
      }
      const act = activityAnalytics(activity);
      return msg.reply(
        `activity ${systemEnabled(state, 'activity') && activity.config.enabled ? 'on' : 'off'} here · tried ${act.totals.tried} · replies ${act.totals.replies} · reply rate ${Math.round((act.totals.replyRate ?? 0) * 100)}%`
        + ` · best ${act.best ? `${act.best.kind} (${act.best.score}, ${act.best.tried} tried)` : '—'}`
        + ` · worst ${act.worst ? `${act.worst.kind} (${act.worst.score}, ${act.worst.tried} tried)` : '—'}`
        + `\n${p}activity on|off · ${p}events list`);
    }

    case 'systems': {
      const p = config.prefix;
      const sub = (rest[0] || 'list').toLowerCase();
      if (sub === 'engine') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!wanted || wanted === 'show' || wanted === 'status') {
          return msg.reply(describeSpeakEngine()
            + `\n${p}voice engine own|google|auto — own = local Piper voices only, auto = local first with google fallback`);
        }
        const applied = setSpeakEngineMode(wanted);
        if (!applied) {
          return msg.reply(`unknown engine. ${p}voice engine own|google|auto`);
        }
        state.voiceEngine = applied;
        saveState();
        return msg.reply(`speaking engine ${applied} — ${describeSpeakEngine()}`);
      }
      if (!rest.length || sub === 'list') {
        return msg.reply(
          `systems — ${SYSTEM_KEYS.map((k) => `${k} ${systemEnabled(state, k) ? 'on' : 'off'}`).join(' · ')}\n`
          + `usage: ${p}systems <key> on|off`);
      }
      const aliases = { slang: 'slangLearning', voice: 'voiceLife' };
      const wanted = aliases[sub]
        ?? SYSTEM_KEYS.find((k) => k.toLowerCase() === sub);
      const onOff = (rest[1] || '').toLowerCase();
      if (!wanted || !['on', 'off'].includes(onOff)) {
        return msg.reply(`usage: ${p}systems <${SYSTEM_KEYS.join('|')}> on|off`);
      }
      const on = onOff === 'on';
      setSystemEnabled(state, wanted, on);
      // Keep per-guild activity/event config in step with the
      // global kill switch for this guild.
      if (msg.guildId && (wanted === 'activity' || wanted === 'events')) {
        const activity = guildActivity(state, msg.guildId);
        if (wanted === 'activity') activity.config.enabled = on;
        else activity.config.events.enabled = on;
      }
      saveState();
      refresh();
      return msg.reply(`${wanted} ${on ? 'on' : 'off'}.`);
    }

    case 'engine': {
      const sub = (rest[0] || 'status').toLowerCase();
      if (sub !== 'status') {
        return msg.reply(`usage: ${config.prefix}engine status`);
      }
      const mod = await loadEngine();
      return msg.reply([
        await engineStatsLine(),
        `retention ${systemEnabled(state, 'retention') ? 'on' : 'off'} · converse ${systemEnabled(state, 'converse') ? 'on' : 'off'} · slang learning ${systemEnabled(state, 'slangLearning') ? 'on' : 'off'}`,
        mod ? 'local engine loaded. no AI calls unless free stack is on.'
          : 'local engine module not loaded.'
      ].join('\n'));
    }

    case 'voice': {
      const p = config.prefix;
      const presets = 'deep|normal|high|robot-ish|chill|hyper|dry|warm';
      const usage = `usage: ${p}voice quality [pristine|balanced|fast] · ${p}voice engine [own|google|auto] · ${p}voice list · ${p}voice <bot> · ${p}voice <bot> pitch|rate|lang|variant|energy|pause <value> · ${p}voice <bot> preset <${presets}> · ${p}voice <bot> test [words]`;
      await loadVoiceProfile();
      const sub = (rest[0] || 'list').toLowerCase();
      if (sub === 'engine') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!wanted || wanted === 'show' || wanted === 'status') {
          return msg.reply(describeSpeakEngine()
            + `\n${p}voice engine own|google|auto — own = local Piper voices only, auto = local first with google fallback`);
        }
        const applied = setSpeakEngineMode(wanted);
        if (!applied) {
          return msg.reply(`unknown engine. ${p}voice engine own|google|auto`);
        }
        state.voiceEngine = applied;
        saveState();
        return msg.reply(`speaking engine ${applied} — ${describeSpeakEngine()}`);
      }
      if (sub === 'quality') {
        const wanted = (rest[1] || '').toLowerCase();
        if (!wanted || wanted === 'show' || wanted === 'status') {
          return msg.reply(describeSpeakEngine()
            + `\n${p}voice quality pristine|balanced|fast — pristine = high model + curated speakers + mastering`);
        }
        const applied = setSpeakQuality(wanted);
        if (!applied) {
          return msg.reply(`unknown quality. ${p}voice quality pristine|balanced|fast`);
        }
        state.voiceQuality = applied;
        saveState();
        return msg.reply(`voice quality ${applied} — ${describeSpeakEngine()}`);
      }
      if (!rest.length || sub === 'list') {
        const lines = store.all().map((rec) =>
          `${botName(rec)} — ${describeVoice(rec)}${live.has(rec.id) ? '' : ' · offline'}`);
        return msg.reply((lines.join('\n') || 'no bots in the pool.').slice(0, 1900));
      }
      const { rec, used } = resolveBotLoose(rest);
      if (!rec) return msg.reply(`unknown bot.\n${usage}`);
      const tail = rest.slice(used);
      if (!tail.length) {
        return msg.reply(`${botName(rec)} voice — ${describeVoice(rec)}`);
      }
      const action = tail[0].toLowerCase();
      if (action === 'test') {
        const vc = msg.member?.voice?.channel;
        if (!vc) return msg.reply('get in a voice channel first — test joins you there.');
        if (!voiceAllowedHere(msg.guildId, vc.id)) {
          return msg.reply(blockedVoice(vc.id));
        }
        const client = live.get(rec.id);
        if (!client) return msg.reply(`${botName(rec)} is offline.`);
        wakeBot(rec);
        const brought = await joinBots(vc.id, [rec], { guildId: msg.guildId });
        if (!brought) return msg.reply(`${botName(rec)} could not join ${vc.name}.`);
        let line = truncate(tail.slice(1).join(' '), MAX_SAY_CHARS);
        if (!line) {
          try {
            line = voiceMod?.voiceTestLine?.(voiceProfileOf(rec))
              ?? voiceMod?.voiceTestLine?.(rec)
              ?? voiceMod?.voiceTestLine?.();
          } catch { line = null; }
          line = typeof line === 'string' && line.trim()
            ? line : `yo, its ${botName(rec)}. this is my voice now`;
        }
        const queued = speakWithProfile(client, rec, line,
          { priority: 'owner', channelId: vc.id, guildId: msg.guildId });
        return queued
          ? msg.reply(`${botName(rec)} testing in ${vc.name}: "${spoken(line)}"`)
          : msg.reply(`${botName(rec)} joined but speech queue is full — try again in a sec.`);
      }
      if (action === 'preset') {
        const name = tail.slice(1).join('-').toLowerCase();
        if (!name) return msg.reply(usage);
        const result = applyVoiceTrait(rec, 'preset', name);
        if (!result.ok) return msg.reply(`${result.error}\npresets: ${presets}`);
        return msg.reply(`${botName(result.rec)} voice preset ${name} — ${describeVoice(result.rec)}`);
      }
      const traits = ['pitch', 'rate', 'lang', 'variant', 'energy', 'pause'];
      if (traits.includes(action)) {
        const rawValue = tail.slice(1).join(' ').trim();
        if (!rawValue) return msg.reply(usage);
        const value = ['pitch', 'rate', 'energy', 'pause'].includes(action)
          ? Number(rawValue) : rawValue;
        if (typeof value === 'number' && !Number.isFinite(value)) {
          return msg.reply(`${action} must be a number.`);
        }
        const result = applyVoiceTrait(rec, action, value);
        if (!result.ok) return msg.reply(result.error);
        return msg.reply(`${botName(result.rec)} voice ${action} = ${rawValue} — ${describeVoice(result.rec)}`);
      }
      return msg.reply(usage);
    }

    case 'speak': {
      const p = config.prefix;
      if (!msg.guildId) {
        return msg.reply('speak replies are per server channel — use this in a server.');
      }
      const c = cfg(msg.channelId, msg.guildId);
      const sub = (rest[0] || '').toLowerCase();
      if (!sub || sub === 'show' || sub === 'status') {
        return msg.reply(
          `speak replies ${c.speakReplies ? 'on' : 'off'} here — `
          + `${c.speakReplies ? 'bots read replies aloud when in vc with you' : 'bots type only'}. `
          + `${p}speak on|off`);
      }
      if (sub !== 'on' && sub !== 'off') {
        return msg.reply(`usage: ${p}speak on|off`);
      }
      c.speakReplies = sub === 'on';
      saveState();
      refresh();
      return msg.reply(c.speakReplies
        ? 'speak replies on here. bots in vc will say their replies out loud (voice allowlist still applies).'
        : 'speak replies off here. typing only.');
    }

    default:
  }
}

// --- Join-to-create runtime -------------------------------------
// Mother client only (index.js wires VoiceStateUpdate on mother),
// so army clients never double-create temps. temps: channelId ->
// {channelId, guildId, ownerId, botIds}
export { jtcTemps }; // shared registry from jtc.js
const jtcBusy = new Set(); // userIds mid-creation (dedupe rapid joins)

// Bring a group of n bots into a voice channel, staggered.
// opts (backward compatible): { wake, isOwner, group, guildId,
// channelKind, greetName, greet } — group = config group object
// (leader joins first, followers in member order; group channel
// restriction intersects the guild allowlist). guildId enables
// the voice allowlist gate; without it the guild is inferred
// from a live bot's cache when possible.
export async function joinGroup(channelId, n, {
  wake = false, isOwner = false, group = null, guildId = null,
  channelKind = 'voice', greetName = null, greet = true
} = {}) {
  await loadVoiceProfile();
  const gid = guildId ?? [...live.values()]
    .find((c) => c.guilds?.cache?.some?.(
      (g) => g.channels?.cache?.has(channelId)))
    ?.guilds?.cache?.find?.((g) => g.channels?.cache?.has(channelId))?.id
    ?? null;
  if (gid && channelKind === 'voice'
    && !voiceJoinAllowedHere(gid, channelId, group)) {
    log.warn('jtc', `voice gate refused <#${channelId}> in guild ${gid}`
      + `${group ? ` for group ${group.name}` : ''} (allowlist)`);
    return { brought: 0, botIds: [], leaderId: null, actingLeaderId: null, blocked: true };
  }
  const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
  let candidates = [...live.entries()].map(([id, client]) => ({
    id, client, rec: store.byId(id),
    asleep: !awakeIds.has(id),
    // In voice IN THIS GUILD elsewhere = never yanked. A VC in
    // another server does not block joining here.
    inVoice: Boolean(client.user?.id && gid
      && hasVoiceConnection(client, gid)
      && currentVoiceChannel(client, gid) !== channelId)
  })).filter((c) => c.rec?.enabled);
  if (group) {
    const members = new Set(group.memberIds);
    candidates = candidates.filter((c) => members.has(c.id));
  }
  const picked = selectGroup(candidates, {
    min: n, max: n, isOwner: isOwner || wake,
    leaderId: group?.leaderId ?? null,
    memberOrder: group?.memberIds ?? []
  });
  // Cumulative stagger: sleep only the gap between successive
  // offsets so join order always matches selectGroup order.
  const delays = staggerDelays(picked.length);
  let brought = 0;
  const broughtIds = [];
  for (let i = 0; i < picked.length; i++) {
    const { client, rec, asleep } = picked[i];
    if (asleep && wake) wakeBot(rec);
    await sleep(i === 0 ? delays[0] : delays[i] - delays[i - 1]);
    try {
      await join(client, channelId,
        { summonedByOwner: Boolean(isOwner || wake) });
      if (rec.listener) attachEars(client, rec, gid);
      brought++;
      broughtIds.push(rec.id);
      markActivity(rec.id, 'vc', i === 0 ? 10 * 60_000 : 5 * 60_000);
      if (brought === 1 && greet) {
        // Leader/acting leader greets, dry, no text spam.
        const profile = effectivePersonality(state, rec);
        const line = greetName
          ? vcGreeting(greetName, profile)
          : 'yo, we pulled up';
        setTimeout(() => speakWithProfile(client, rec, line,
          { leader: true, priority: 'leader', channelId, guildId: gid }), 1200);
      }
    } catch { /* bot may lack access to that vc; group continues */ }
  }
  return {
    brought, botIds: broughtIds,
    leaderId: group?.leaderId ?? null,
    actingLeaderId: broughtIds[0] ?? null
  };
}

async function handleJtc(oldS, newS) {
  const guild = newS.guild ?? oldS.guild;
  if (!guild) return;
  ensureV3State(state);
  const g = guildCfg(guild.id);
  const jtc = normalizeJtc(g.jtc);
  // Humans left in the old channel (for temp cleanup decision).
  let humansInOld = null;
  if (oldS.channelId && jtcTemps.has(oldS.channelId)) {
    humansInOld = humansInChannel(guild, oldS.channelId).length;
  }
  const decision = jtcDecision({
    config: jtc, temps: jtcTemps, guildId: guild.id,
    userId: newS.id, isBot: Boolean(newS.member?.user?.bot),
    oldChannelId: oldS.channelId, newChannelId: newS.channelId,
    humansInOld
  });
  // Unapproved server: no temp channels, no moving people —
  // cleanup of a leftover temp is the only allowed action.
  if (!guildApproved(state, guild.id)
    && decision.action !== 'cleanup') return;
  if (decision.action === 'cleanup') {
    const temp = decision.temp;
    jtcTemps.delete(temp.channelId);
    for (const botId of temp.botIds ?? []) {
      const c = live.get(botId);
      // A bot a mod moved out of the temp stays where it was put;
      // cleanup only collects bots still sitting in the temp.
      if (c && currentVoiceChannel(c, temp.guildId) === temp.channelId) {
        leave(c, 'jtc-temp-empty', temp.guildId);
      }
    }
    const ch = guild.channels.cache.get(temp.channelId);
    await ch?.delete('join-to-create: empty').catch(() => {});
    return;
  }
  if (decision.action === 'move-existing') {
    await newS.member?.voice?.setChannel(decision.temp.channelId).catch(() => {});
    return;
  }
  if (decision.action !== 'create') return;
  if (jtcBusy.has(newS.id)) return;
  const group = jtc.groupName
    ? getGroup(state, jtc.groupName, guild.id) : null;
  // Allowlist: lobby must be voice-allowed (and inside the squad
  // restriction). Temp inherits the lobby. Refuse before creating
  // anything; doctor/!jtc show the conflict.
  if (!voiceGate(state, guild.id, jtc.channelId, group)) {
    log.warn('jtc',
      `lobby <#${jtc.channelId}> not voice-allowlisted`
      + `${group ? ` for squad ${group.name}` : ''} — bots not joining. `
      + `allow it with ${config.prefix}channels allow <#${jtc.channelId}>`);
    g.jtcLastBlockedAt = Date.now();
    saveState();
    return;
  }
  jtcBusy.add(newS.id);
  try {
    const lobby = guild.channels.cache.get(jtc.channelId);
    const member = newS.member;
    if (!lobby || !member) return;
    const isOwner = newS.id === config.ownerId;
    const count = jtc.min + Math.floor(Math.random() * (jtc.max - jtc.min + 1));
    let targetId = lobby.id; // fallback: group joins the lobby
    let temp = null;
    try {
      temp = await guild.channels.create({
        name: tempChannelName(member.displayName ?? member.user.username),
        type: 2, // GuildVoice
        parent: lobby.parentId ?? undefined,
        permissionOverwrites: lobby.permissionOverwrites?.cache
          ? [...lobby.permissionOverwrites.cache.values()].map((o) => ({
            id: o.id, allow: o.allow, deny: o.deny, type: o.type
          }))
          : undefined,
        reason: 'join-to-create'
      });
      await member.voice.setChannel(temp.id);
      targetId = temp.id;
      // Register before bots join so the temp inherits the
      // lobby's allowlist allowance everywhere.
      jtcTemps.set(temp.id, {
        channelId: temp.id, guildId: guild.id,
        ownerId: newS.id, botIds: [], createdAt: Date.now()
      });
    } catch {
      // Missing Manage Channels / Move Members: never crash, the
      // group simply joins the lobby VC instead (!doctor explains).
      if (temp) {
        jtcTemps.delete(temp.id);
        await temp.delete().catch(() => {});
      }
      temp = null;
      targetId = lobby.id;
    }
    const { botIds, actingLeaderId } = await joinGroup(targetId, count, {
      isOwner, group, guildId: guild.id, channelKind: 'voice',
      greetName: member.displayName ?? member.user.username
    });
    if (temp) {
      const entry = jtcTemps.get(temp.id);
      if (entry) entry.botIds = botIds;
      else jtcTemps.set(temp.id, {
        channelId: temp.id, guildId: guild.id,
        ownerId: newS.id, botIds, createdAt: Date.now()
      });
    }
    if (actingLeaderId) {
      const acting = store.byId(actingLeaderId);
      const isActing = group && actingLeaderId !== group.leaderId;
      if (isActing) {
        log.info('jtc',
          `leader ${botName(store.byId(group.leaderId) ?? {})} unavailable, `
          + `${botName(acting)} acting leader for ${group.name}`);
      }
      g.jtcActingLeader = {
        botId: actingLeaderId, groupName: group?.name ?? null,
        acting: Boolean(isActing), at: Date.now()
      };
      saveState();
    }
  } finally {
    jtcBusy.delete(newS.id);
  }
}

// An army bot was moved/disconnected by someone else (mod drag,
// temp-channel shuffle). Staying is the default: retarget tracked
// voice state so ears/TTS/dashboard follow, never leave/rejoin.
// Only unapproved servers and disallowed (blacklisted / not
// allowlisted) destinations — or an explicit disconnect — end it.
function handleBotVoiceMove(oldS, newS) {
  const guild = newS.guild ?? oldS.guild;
  if (!guild || !newS.member?.user?.bot) return null;
  const entry = [...live.entries()]
    .find(([, c]) => c.user?.id === newS.id);
  if (!entry) return null;
  const [recId, client] = entry;
  if (!hasVoiceConnection(client, guild.id)) return null;
  const humans = newS.channelId
    ? humansInChannel(guild, newS.channelId).length : 0;
  const approved = guildApproved(state, guild.id);
  const blacklisted = voiceBlacklistedHere(guild.id, newS.channelId);
  // External J2C: register the lobby/temp BEFORE the decision so
  // the verdict sees it. A lobby is empty of humans by design
  // (Bleed moves joiners to a temp); a move OUT of a lobby is
  // that delivery landing. Neither may read as "empty
  // disallowed channel, leave" — that bounced cash/zo out of
  // the Bleed lobby in the same minute they joined it.
  const destLobby = lobbyInfoHere(guild, guild.id, newS.channelId);
  const fromLobby = oldS.channelId && oldS.channelId !== newS.channelId
    ? lobbyInfoHere(guild, guild.id, oldS.channelId).isLobby : false;
  const destChannel = newS.channelId
    ? guild.channels.cache.get(newS.channelId) : null;
  if (approved && !blacklisted && newS.channelId
    && !destLobby.isLobby && !jtcTemps.has(newS.channelId)
    && looksLikeExternalTemp({
      name: destChannel?.name,
      createdTimestamp: destChannel?.createdTimestamp
    })) {
    adoptExternalTemp({ channelId: newS.channelId, guildId: guild.id });
  }
  const decision = noteExternalVoiceMove(client, {
    guildId: guild.id,
    oldChannelId: oldS.channelId ?? null,
    newChannelId: newS.channelId ?? null,
    approved,
    allowed: !newS.channelId
      || voiceAllowedHere(guild.id, newS.channelId),
    blacklisted,
    humans,
    adopted: Boolean(newS.channelId && externalTemps.has(newS.channelId)),
    isLobby: destLobby.isLobby,
    fromLobby,
    lobbyAdoptedAt: destLobby.adoptedAt
  });
  if (decision.action === 'stay') {
    if (destLobby.isLobby) {
      log.info('voice',
        `${store.byId(recId)?.label ?? recId} waiting in J2C lobby `
        + `<#${newS.channelId}> for the external move to a temp `
        + `(${decision.reason})`);
    } else if (newS.channelId && !jtcTemps.has(newS.channelId)
      && !voiceAllowedHere(guild.id, newS.channelId)) {
      // Someone else's temp (Bleed voicemaster): adopt it so empty /
      // allowlist rules never evict from it while a human is there.
      // Our own temps are already registered; never double-register.
      // A lobby is never adopted as a temp: its wait is bounded,
      // a temp adoption would strand bots there past it.
      const ch = guild.channels.cache.get(newS.channelId);
      adoptExternalTemp({
        channelId: newS.channelId, guildId: guild.id
      });
      log.info('voice',
        `${store.byId(recId)?.label ?? recId} adopted external temp `
        + `<#${newS.channelId}>${looksLikeExternalTemp({
          name: ch?.name, createdTimestamp: ch?.createdTimestamp
        }) ? ' (voicemaster-style)' : ''} — staying while humans present`);
    }
    // Keep JTC temp membership truthful for cleanup (this guild).
    for (const temp of jtcTemps.values()) {
      if (temp.guildId !== guild.id) continue;
      temp.botIds = (temp.botIds ?? []).filter((id) => id !== recId);
      if (temp.channelId === newS.channelId) temp.botIds.push(recId);
    }
    log.info('voice',
      `${store.byId(recId)?.label ?? recId} moved to <#${newS.channelId}> in ${guild.name ?? guild.id} — staying (${decision.reason})`);
  }
  if (decision.action === 'disconnected' && oldS.channelId) {
    // External disconnect (Bleed lock/limit kick, mod, shuffle):
    // owner-summoned bots rejoin ONCE while a human is still
    // there; a second kick is respected.
    const intent = summonedIntent(client, guild.id);
    const humansThere = humansInChannel(guild, oldS.channelId).length;
    const verdict = rejoinDecision({
      intent, guildId: guild.id, channelId: oldS.channelId,
      humans: humansThere,
      approved: guildApproved(state, guild.id),
      blacklisted: voiceBlacklistedHere(guild.id, oldS.channelId),
      channelExists: Boolean(guild.channels.cache.get(oldS.channelId))
    });
    logEvent('vc-disconnect', {
      bot: store.byId(recId)?.label ?? recId, guildId: guild.id,
      detail: `removed-from-voice <#${oldS.channelId}> rejoin=${verdict.reason}`
    });
    if (verdict.rejoin) {
      claimRejoin(client, guild.id);
      const rec = store.byId(recId);
      setTimeout(async () => {
        try {
          await join(client, oldS.channelId);
          if (rec?.listener) attachEars(client, rec, guild.id);
          logEvent('vc-rejoin', {
            bot: rec?.label ?? recId, guildId: guild.id,
            detail: `rejoined <#${oldS.channelId}> after external disconnect`
          });
        } catch (e) {
          log.warn('voice rejoin', e.message);
        }
      }, 3000).unref?.();
    }
  }
  return decision;
}

export async function onVoiceState(oldS, newS) {
  // Bot moves first (stay + retarget), then join-to-create for
  // humans, then owner vcfollow.
  try { handleBotVoiceMove(oldS, newS); } catch { /* never crash VC */ }
  await handleJtc(oldS, newS).catch(() => {});
  if (newS.id !== config.ownerId || !newS.channelId) return;
  const guildId = newS.guild?.id ?? oldS.guild?.id ?? null;
  if (guildId && !voiceJoinAllowedHere(guildId, newS.channelId,
    null, newS.guild ?? oldS.guild)) {
    log.warn('vcfollow',
      `owner in disallowed vc <#${newS.channelId}> — followers staying out`);
    return;
  }
  for (const id of followers) {
    const c = live.get(id);
    if (!c) continue;
    const followerRec = store.byId(id);
    if (followerRec) wakeBot(followerRec); // following the owner = up
    if (currentVoiceChannel(c, guildId) === newS.channelId) continue;
    const joined = await join(c, newS.channelId, { summonedByOwner: true })
      .then(() => true).catch(() => false);
    const rec = store.byId(id);
    if (joined && rec?.listener) attachEars(c, rec, guildId);
    if (joined) markActivity(id, 'vc', 5 * 60_000);
    await sleep(900);
  }
}

// --- Config panel runtime ------------------------------------------
// Bleed-style category panel (panel.js view models -> discord.js
// components). /config is ephemeral; !config posts in channel.
// Either way only the owner can click, sessions expire in 10m.

const PANEL_BUILDERS = {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType,
  ContainerBuilder: discordBuilders.ContainerBuilder,
  TextDisplayBuilder: discordBuilders.TextDisplayBuilder,
  MessageFlags: discordBuilders.MessageFlags
};

export function panelCtx({ channelId = null, guildId = null, page = 'main' } = {}) {
  ensureV3State(state);
  const alive = aliveStats();
  const access = guildId
    ? normalizeChannelAccess(guildCfg(guildId).channelAccess) : null;
  const activity = guildId ? guildActivity(state, guildId) : null;
  if (activity) ensureActivityState(activity);
  const analytics = analyticsSummary(state, { guildId });
  const leaders = {};
  for (const group of listGroups(state, guildId)) {
    const leader = leaderOf(group, store.all());
    const acting = leaderRecFor(group);
    leaders[group.name] = {
      leaderId: group.leaderId,
      leaderName: leader && typeof leader === 'object'
        ? botName(leader) : leader,
      actingLeaderId: acting?.id ?? null,
      actingLeaderName: acting ? botName(acting) : null
    };
  }
  let engineStats = null;
  if (engineMod?.engineStats) {
    try {
      engineStats = callEngine(engineMod.engineStats,
        { state, opts: { state } });
    } catch { engineStats = null; }
  }
  return {
    state,
    channelId,
    guildId,
    page,
    records: store.all(),
    liveIds: new Set(live.keys()),
    extras: {
      listeners: store.all().filter((b) => b.listener).length,
      inVoice: connections.size,
      packs: packCount(),
      games: gamesCount(),
      convos: convoCount(),
      brain: brainMode(),
      awake: alive.awake,
      aliveSummary: `presence ${alive.presenceEnabled ? 'on' : 'off'} · sleep ${alive.sleepEnabled ? 'on' : 'off'} (${alive.tz}) · ${alive.awake} awake, ${alive.asleep} asleep`,
      // v3 extras for the panel agent (additive; panelPayload
      // shape unchanged).
      analytics,
      leaders,
      channelAccess: access,
      channelAccessConflicts: conflictsFor(guildId),
      channelConflicts: conflictsFor(guildId),
      slangCandidates: slangCandidates(state,
        { limit: 20, guildId }),
      approvedSlang: approvedSlang(state, guildId),
      activity: activity ? {
        config: activity.config,
        bestKind: activityAnalytics(activity).best?.kind ?? null,
        stats: activityAnalytics(activity),
        activeEvent: activity.events.active,
        eventHistory: activity.events.history.slice(-10)
      } : null,
      events: activity ? {
        enabled: systemEnabled(state, 'events')
          && activity.config.events.enabled,
        active: activity.events.active,
        config: activity.events.config
      } : null,
      systems: Object.fromEntries(
        SYSTEM_KEYS.map((k) => [k, systemEnabled(state, k)])),
      engine: engineStats ? formatStatsObject(engineStats) : null,
      engineStats,
      personalities: Object.fromEntries(store.all().map((rec) => [
        rec.id, effectivePersonality(state, rec)
      ])),
      voices: Object.fromEntries(store.all().map((rec) => [
        rec.id, voiceProfileOf(rec)
      ])),
      speakReplies: channelId
        ? Boolean(state.channels?.[channelId]?.speakReplies) : false
    }
  };
}

export const panelPayload = (ctx, page = 'main') =>
  toPayload(buildPanelView(ctx, page), PANEL_BUILDERS);
// Slash /config: classic embed (interaction edits stay classic,
// same split sniper4L uses: V2 for message sends, embed for
// interaction replies).
export const panelPayloadClassic = (ctx, page = 'main') =>
  toPayload(buildPanelView(ctx, page), PANEL_BUILDERS,
    { forceClassic: true });

// Bring specific bots into a voice channel, staggered (group
// summon / panel). Owner-explicit, so sleepers wake. Refuses a
// disallowed VC (allowlist/group restriction) instead of joining.
export async function joinBots(channelId, recs, {
  wake = true, guildId = null, group = null
} = {}) {
  const gid = guildId ?? group?.guildId ?? null;
  if (gid && !voiceJoinAllowedHere(gid, channelId, group)) {
    log.warn('summon', `voice gate refused <#${channelId}> (allowlist)`);
    return 0;
  }
  const ordered = group ? orderByLeader(group, recs) : recs;
  let brought = 0;
  for (const rec of ordered) {
    const client = live.get(rec.id);
    if (!client) continue;
    if (wake) wakeBot(rec);
    const ok = await join(client, channelId, { summonedByOwner: wake })
      .then(() => true).catch(() => false);
    if (ok) {
      brought++;
      if (rec.listener) attachEars(client, rec, gid);
      markActivity(rec.id, 'vc',
        brought === 1 ? 10 * 60_000 : 5 * 60_000);
    }
    await sleep(700);
  }
  return brought;
}

export function groupRecords(group) {
  return (group?.memberIds ?? [])
    .map((id) => store.byId(id)).filter(Boolean);
}

async function runGroupConvo(channel, group, topic = null) {
  const guildId = channel?.guildId ?? group.guildId ?? null;
  if (guildId && !textAllowedHere(guildId, channel.id, group, channel)) {
    return 0;
  }
  // Leader-first cast: leader opens, then member order.
  const cast = orderByLeader(group,
    groupRecords(group).filter((r) => live.has(r.id)));
  if (cast.length < 2) return 0;
  markLeader(group, cast.slice(0, 3), 'banter');
  return runConvo(channel, cast[0], cast[1],
    4 + Math.floor(Math.random() * 4), {
      clients: live, cast: cast.slice(0, 3),
      topic: topic ?? group.settings.niche ?? null,
      wakeSleeping: true,
      vibe: group.settings.vibe ?? undefined,
      speedScale: group.settings.speed === 'instant'
        ? 4 : (group.settings.speed ?? 1)
    });
}

// Runtime side effects panel actions ask for. ctx carries the
// interaction/message context (channel, member voice, author).
export async function runPanelEffects(effects, ctx) {
  ensureV3State(state);
  for (const effect of effects ?? []) {
    try {
      if (effect === 'refresh') refresh();
      else if (effect === 'presence') setPresenceEnabled(state.presenceEnabled !== false);
      else if (effect === 'sleep') setSleepEnabled(state.sleepEnabled !== false);
      else if (effect === 'scheduleGuard') setScheduleForceOff(state.scheduleForceOff === true);
      else if (effect === 'shufflePresence') await shufflePresence();
      else if (effect === 'wakeAll') wakeBots(store.all());
      else if (effect === 'welcomeTest' && ctx.channel) {
        if (ctx.guildId && !textAllowedHere(
          ctx.guildId, ctx.channel.id, null, ctx.channel)) {
          log.warn('panel', 'welcomeTest skipped: channel not allowlisted');
        } else {
          await previewWelcome(ctx.channel, {
            name: ctx.member?.displayName ?? ctx.user?.username ?? 'owner',
            mention: `<@${ctx.user.id}>`,
            guildName: ctx.guild?.name
          });
        }
      } else if (effect === 'stopConvo') stopConvo(ctx.channelId);
      else if (effect === 'stopGames') stopGames();
      else if (effect === 'listenAll' || effect === 'listenOff') {
        const on = effect === 'listenAll';
        for (const r of store.all()) {
          store.update(r.id, { listener: on });
          const c = live.get(r.id);
          if (!c) continue;
          if (!on) detachEars(c);
          else {
            if (voiceSlotsOf(c).some((slot) => voiceJoinAllowedHere(
              slot.guildId, slot.channelId, null,
              c.guilds?.cache?.get(slot.guildId)))) attachEars(c, r);
          }
        }
      } else if (effect === 'channelsChanged') {
        enforceVoiceAllowlist(ctx.guildId ?? null);
        saveState();
        refresh();
      } else if (effect.startsWith('personalityChanged:')) {
        // Panel mutated rec.personality in place; persist it.
        const botId = effect.slice('personalityChanged:'.length);
        const rec = store.all().find((r) => String(r.id) === botId)
          ?? store.byId(botId);
        if (rec) {
          syncPersonalityDrift(state, rec);
          store.update(rec.id, { personality: rec.personality });
        }
        refresh();
      } else if (effect.startsWith('voiceChanged:')) {
        await loadVoiceProfile();
        const botId = effect.slice('voiceChanged:'.length);
        const rec = store.all().find((r) => String(r.id) === botId)
          ?? store.byId(botId);
        if (rec) persistVoice(rec, rec.voice);
        refresh();
      } else if (effect === 'slangChanged'
        || effect === 'systemsChanged'
        || effect === 'activityChanged'
        || effect === 'progressionChanged') {
        saveState();
        refresh();
      } else if (effect.startsWith('eventStart:')) {
        const type = effect.slice('eventStart:'.length);
        if (ctx.guildId && EVENT_TYPES[type]) {
          await startEventHere(ctx.guildId, type, ctx.channel ?? null);
        }
        refresh();
      } else if (effect === 'eventEnd') {
        if (ctx.guildId) {
          await endEventHere(ctx.guildId, ctx.channel ?? null);
        }
        refresh();
      } else if (effect.startsWith('group:')) {
        const [, kind, name] = effect.split(':');
        const group = getGroup(state, name, ctx.guildId ?? null);
        if (!group) continue;
        if (kind === 'summon') {
          const vc = ctx.member?.voice?.channel;
          if (vc && voiceAllowedHere(ctx.guildId, vc.id, group)) {
            const recs = orderByLeader(group, groupRecords(group));
            markLeader(group, recs, 'vc');
            await joinBots(vc.id, recs,
              { guildId: ctx.guildId, group });
          } else if (vc) {
            log.warn('panel',
              `group summon refused: <#${vc.id}> not allowlisted for ${group.name}`);
          }
        } else if (kind === 'convo' && ctx.channel) {
          if (textAllowedHere(
            ctx.guildId, ctx.channel.id, group, ctx.channel)) {
            await runGroupConvo(ctx.channel, group);
          }
        }
      }
    } catch (e) {
      // Panel effects are best-effort; the setting already saved.
      console.warn('[panel]', effect, e.message);
    }
  }
}

// Component interactions from the panel (index.js wires this).
export async function handlePanelInteraction(i) {
  const found = panelSession(i.message.id, i.user.id);
  if (!found.ok) {
    return i.reply(commandPayload(found.error, {
      builders: UI_BUILDERS, ephemeral: true, forceClassic: true
    })).catch(() => {});
  }
  const { session } = found;
  const ctx = {
    ...panelCtx({
      channelId: session.ctx.channelId ?? i.channelId,
      guildId: session.ctx.guildId ?? i.guildId,
      page: session.page
    }),
    channel: i.channel,
    guild: i.guild,
    member: i.member,
    user: i.user
  };
  const { view, notice, effects, page } = handlePanelAction(
    ctx, i.customId, i.values ?? []);
  session.page = page;
  session.ctx = { channelId: ctx.channelId, guildId: ctx.guildId };
  saveState();
  // Keep the message's original format: V2 container panels
  // update as V2, classic embed panels update as classic.
  const wasV2 = Boolean(i.message?.flags?.has?.('IsComponentsV2')
    || (Number(i.message?.flags?.bitfield ?? 0) & (1 << 15)));
  await i.update(toPayload(view, PANEL_BUILDERS,
    { forceClassic: !wasV2, forceV2: wasV2 })).catch(() => {});
  if (notice) {
    await i.followUp(commandPayload(notice, {
      builders: UI_BUILDERS, ephemeral: true, forceClassic: true
    })).catch(() => {});
  }
  await runPanelEffects(effects, ctx);
}

export { registerPanel };
