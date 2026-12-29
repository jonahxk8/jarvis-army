import {
  ChannelType, Client, Events, GatewayIntentBits, Partials,
  SlashCommandBuilder
} from 'discord.js';
import { config, log, setStats, startHealth } from './core.js';
import { initLogging, logEvent } from './logging.js';
import { drainStoreRecoveryEvents, store } from './store.js';
import {
  attachEars, detachEars, kill, killAll, live, refreshBotIdentity,
  spawn, spawnAll
} from './army.js';
import {
  connections, join, registerArmyBotIds, speak, voiceProfileForBot
} from './voice.js';
import {
  enforceVoiceAllowlist, followers, handlePanelInteraction,
  onVoiceState, panelCtx, panelPayload, registerPanel,
  restoreFollowers, route, trackMessage
} from './commands.js';
import {
  contextStore, handleMemberJoin, humanActive, noteVoiceEvent,
  onMotherMessage, reactAll, resumeRecoverySessions, runConvo,
  sendRecoveryCloseLines, startSession
} from './chat.js';
import * as chatNs from './chat.js';
import { cfg, flushState, guildCfg, saveState, state } from './state.js';
import { createAlertDispatcher } from './alerts.js';
import { setAlertSink } from './alert-sink.js';
import {
  BACKUP_INTERVAL_MS, backupDue, createBackup, markBackupDone
} from './backup.js';
import { recoverOnBoot } from './recovery.js';
import { startDashboard } from './dashboard.js';
import { createDashboardAdapter } from './dashboard-adapter.js';
import {
  noteMemberJoined, refresh, start as startAutopilot, stop as stopAutopilot
} from './autopilot.js';
import {
  effectivePersonality, ensureV3State, recordHumanProgress, systemEnabled,
  textGate, voiceGate
} from './v3.js';
import { vcFarewell, vcGreeting } from './content.js';
import { listGroups } from './config.js';
import { applyMode, clamp, redactTokens } from './util.js';
import {
  awakeRecords, setBotSchedule, setPresenceEnabled,
  setScheduleForceOff, setSleepEnabled, sleepStates, startAlive,
  stopAlive, wakeBot
} from './alive.js';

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
  partials: [Partials.Message, Partials.Reaction, Partials.User]
});

// Spoken chat replies (!speak) need to know where each bot actually
// is in voice and whether humans are there. Mother's caches are the
// reliable source; chat never guesses VC presence without this.
chatNs.setVoicePresenceProvider?.(() => {
  const out = [];
  for (const [botId, client] of live.entries()) {
    const conn = client?.user?.id ? connections.get(client.user.id) : null;
    const channelId = conn?.joinConfig?.channelId ?? null;
    const guildId = conn?.joinConfig?.guildId ?? null;
    if (!channelId || !guildId) continue;
    const channel = mother.guilds.cache.get(guildId)
      ?.channels?.cache?.get(channelId);
    const humans = channel?.members
      ? [...channel.members.values()]
        .filter((m) => !m.user?.bot).map((m) => m.id)
      : [];
    out.push({ botId, guildId, channelId, humans });
  }
  return out;
});

setStats(() => ({ online: live.size, total: store.all().length, inVoice: connections.size }));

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
        else if (connections.has(client.user.id)) attachEars(client, rec);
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
  log.info(`mother online as ${mother.user.tag}`);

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
  ensureV3State(state, { now: Date.now() });
  await mother.application.commands.set([cmd.toJSON(), configCmd.toJSON()]);
  store.importBootstrap(config.bootstrap);
  registerArmyBotIds([mother.user.id]); // ears never transcribe mother
  await spawnAll();
  sweepArmyIdentity(); // real Discord names/nicknames into the store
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
  // Config panel buttons/selects (owner check inside).
  if ((i.isButton() || i.isStringSelectMenu() || i.isChannelSelectMenu())
    && String(i.customId).startsWith('cfg:')) {
    return handlePanelInteraction(i).catch((e) => log.warn('panel', e.message));
  }
  if (i.isChatInputCommand() && i.commandName === 'config') {
    if (i.user.id !== config.ownerId) {
      return i.reply({ content: 'owner only.', ephemeral: true });
    }
    const page = i.options.getString('page') ?? 'main';
    const ctx = panelCtx({ channelId: i.channelId, guildId: i.guildId, page });
    await i.reply({ ...panelPayload(ctx, page), ephemeral: true });
    const sent = await i.fetchReply().catch(() => null);
    if (sent) {
      registerPanel(sent.id, i.user.id,
        { channelId: i.channelId, guildId: i.guildId }, page);
    }
    return undefined;
  }
  if (!i.isChatInputCommand() || i.commandName !== 'token') return;
  if (i.user.id !== config.ownerId) return i.reply({ content: 'owner only.', ephemeral: true });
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
      return i.editReply(`online: ${ok.join(', ') || 'none'}${bad.length ? `\nfailed: ${bad.join(' | ')}` : ''}`);
    }

    if (sub === 'list') {
      const rows = store.all().map((b) => `${live.has(b.id) ? '🟢' : '⚪'} ${b.label}${b.limited && live.has(b.id) ? ' (limited: no Message Content)' : b.membersLimited && live.has(b.id) ? ' (no GuildMembers intent)' : ''}${b.lastError ? ` — ${b.lastError}` : ''}`);
      return i.editReply(rows.join('\n').slice(0, 1900) || 'empty.');
    }

    if (sub === 'remove' || sub === 'off') {
      const rec = store.get(i.options.getString('label'));
      if (!rec) return i.editReply('no such bot.');
      kill(rec);
      sub === 'remove' ? store.remove(rec.id) : store.update(rec.id, { enabled: false });
      return i.editReply(`${rec.label} ${sub === 'remove' ? 'deleted' : 'offline'}.`);
    }

    if (sub === 'on') {
      const rec = store.get(i.options.getString('label'));
      if (!rec) return i.editReply('no such bot.');
      store.update(rec.id, { enabled: true });
      await spawn(rec);
      return i.editReply(`${rec.label} back online.`);
    }

    if (sub === 'nuke') { killAll(); return i.editReply('all disconnected.'); }

    if (sub === 'summon') {
      const rec = store.get(i.options.getString('label'));
      const ch = i.member?.voice?.channel;
      if (!rec || !live.has(rec.id)) return i.editReply('no such live bot.');
      if (!ch) return i.editReply('join a voice channel first.');
      if (!voiceGate(state, i.guildId, ch.id)) {
        return i.editReply('that vc is not on the allowlist.');
      }
      const c = live.get(rec.id);
      wakeBot(rec);
      await join(c, ch.id);
      if (rec.listener) attachEars(c, rec);
      return i.editReply(`${rec.label} summoned.`);
    }

    if (sub === 'chat') {
      if (!textGate(state, i.guildId, i.channelId)) {
        return i.editReply('this channel is not on the allowlist.');
      }
      const user = i.options.getUser('user');
      const label = i.options.getString('label');
      const awakeIds = awakeRecords(store.all())
        .filter((r) => live.has(r.id)).map((r) => r.id);
      const inGuild = awakeIds.filter((id) =>
        !i.guildId || live.get(id)?.guilds.cache.has(i.guildId));
      const rec = label
        ? store.get(label)
        : store.byId(inGuild[Math.floor(Math.random() * inGuild.length)]);
      if (!rec || !live.has(rec.id)
        || (i.guildId && !live.get(rec.id).guilds.cache.has(i.guildId))) {
        return i.editReply('no bot available.');
      }
      if (label) wakeBot(rec);
      const turns = clamp(i.options.getInteger('turns') ?? 12, 1, 25);
      startSession(i.channelId, user.id, rec.id, turns);
      return i.editReply(`${rec.label} is talking to ${user.username}.`);
    }

    if (sub === 'convo') {
      if (!textGate(state, i.guildId, i.channelId)) {
        return i.editReply('this channel is not on the allowlist.');
      }
      const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
      const cast = [...live.values()]
        .filter((c) => awakeIds.has(c.jarvis.id)
          && (!i.guildId || c.guilds.cache.has(i.guildId)))
        .sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return i.editReply('need two awake bots online (!wake all).');
      const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
      const topic = i.options.getString('topic')?.slice(0, 200) || null;
      await i.editReply(`starting — ${a.label} vs ${b.label}${topic ? ` on ${topic}` : ''}`);
      await runConvo(i.channel, a, b,
        clamp(i.options.getInteger('turns') ?? 6, 1, 20), { clients: live, topic });
      return;
    }

    if (sub === 'react') {
      if (!textGate(state, i.guildId, i.channelId)) {
        return i.editReply('this channel is not on the allowlist.');
      }
      const emoji = i.options.getString('emoji').trim();
      if (!validEmoji(emoji)) return i.editReply('that is not a usable emoji.');
      if (!live.size) return i.editReply('no bots online.');
      const count = clamp(i.options.getInteger('count') ?? 6, 1, Math.min(30, live.size));
      const messageId = i.options.getString('message_id')?.trim();
      let target = null;
      if (messageId) {
        if (!/^\d{5,}$/.test(messageId)) return i.editReply('message_id must be a message ID.');
        target = await i.channel.messages.fetch(messageId).catch(() => null);
        if (!target) return i.editReply('no such message in this channel.');
      } else {
        const latest = await i.channel.messages.fetch({ limit: 1 }).catch(() => null);
        target = latest?.first() ?? null;
        if (!target) return i.editReply('no message here to react to yet.');
      }
      const n = await reactAll(target, live, emoji, count);
      return i.editReply(`reacted ×${n}`);
    }

    if (sub === 'autojoin') {
      if (!i.guildId) return i.editReply('use this in a server.');
      const ch = i.options.getChannel('channel');
      const g = guildCfg(i.guildId);
      if (!ch) { g.autoJoin = null; saveState(); return i.editReply('autojoin off.'); }
      if (ch.type !== ChannelType.GuildVoice && ch.type !== ChannelType.GuildStageVoice) {
        return i.editReply('autojoin needs a voice channel.');
      }
      if (!voiceGate(state, i.guildId, ch.id)) {
        return i.editReply('that vc is not on the allowlist.');
      }
      const min = clamp(i.options.getInteger('min') ?? 3, 0, config.maxBots);
      const max = clamp(i.options.getInteger('max') ?? 8, 0, config.maxBots);
      if (min > max) return i.editReply(`min (${min}) cannot be more than max (${max}).`);
      g.autoJoin = { channelId: ch.id, min, max };
      saveState();
      return i.editReply(`autojoin ${ch.name} ${min}–${max}.`);
    }

    if (i.options.getSubcommandGroup(false) === 'mode') {
      const c = cfg(i.channelId);
      if (sub === 'vibe') {
        c.vibe = i.options.getString('level');
        saveState(); refresh();
        return i.editReply(`vibe ${c.vibe} here.`);
      }
      applyMode(c, sub); // only the named mode; 'off' clears all
      saveState(); refresh();
      return i.editReply(sub === 'off' ? 'all modes + interaction off here.' : `${sub} on.`);
    }
  } catch (e) { return i.editReply(`error: ${redactTokens(e.message)}`); }
});

mother.on(Events.MessageCreate, async (m) => {
  if (m.author.bot) return;
  trackMessage(m); // every human message, so !mock has something to mock
  const isCommand = m.author.id === config.ownerId
    && m.content.startsWith(config.prefix);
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
mother.on(Events.GuildCreate, (guild) => {
  for (const rec of store.all()) {
    if (!rec.discordId) continue;
    const member = guild.members.cache.get(rec.discordId);
    if (member) refreshArmyIdentity({ guildId: guild.id, member });
  }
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
      && connections.get(client.user.id)?.joinConfig.channelId === channelId
      && connections.get(client.user.id)?.joinConfig.guildId === guildId);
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
