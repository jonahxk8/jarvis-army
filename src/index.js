import {
  ChannelType, Client, Events, GatewayIntentBits, SlashCommandBuilder
} from 'discord.js';
import { config, log, setStats, startHealth } from './core.js';
import { store } from './store.js';
import { attachEars, kill, killAll, live, spawn, spawnAll } from './army.js';
import { connections, join } from './voice.js';
import {
  followers, handlePanelInteraction, onVoiceState, panelCtx,
  panelPayload, registerPanel, restoreFollowers, route, trackMessage
} from './commands.js';
import { handleMemberJoin, noteVoiceEvent, reactAll, runConvo, startSession } from './chat.js';
import { cfg, guildCfg, saveState } from './state.js';
import { refresh, start as startAutopilot, stop as stopAutopilot } from './autopilot.js';
import { applyMode, clamp, redactTokens } from './util.js';
import { awakeRecords, startAlive, stopAlive, wakeBot } from './alive.js';

const mother = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

const health = startHealth();
setStats(() => ({ online: live.size, total: store.all().length, inVoice: connections.size }));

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
          'groups', 'presets', 'pool'].map((name) => ({ name, value: name }))));
  await mother.application.commands.set([cmd.toJSON(), configCmd.toJSON()]);
  store.importBootstrap(config.bootstrap);
  await spawnAll();
  const following = restoreFollowers();
  if (following) log.info(`followers restored: ${following}`);
  startAutopilot(mother, () => followers.size > 0);
  startAlive(); // rotating statuses + sleep schedule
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
      const c = live.get(rec.id);
      wakeBot(rec);
      await join(c, ch.id);
      if (rec.listener) attachEars(c, rec);
      return i.editReply(`${rec.label} summoned.`);
    }

    if (sub === 'chat') {
      const user = i.options.getUser('user');
      const label = i.options.getString('label');
      const awakeIds = awakeRecords(store.all())
        .filter((r) => live.has(r.id)).map((r) => r.id);
      const rec = label
        ? store.get(label)
        : store.byId(awakeIds[Math.floor(Math.random() * awakeIds.length)]);
      if (!rec || !live.has(rec.id)) return i.editReply('no bot available.');
      if (label) wakeBot(rec);
      const turns = clamp(i.options.getInteger('turns') ?? 12, 1, 25);
      startSession(i.channelId, user.id, rec.id, turns);
      return i.editReply(`${rec.label} is talking to ${user.username}.`);
    }

    if (sub === 'convo') {
      const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
      const cast = [...live.values()]
        .filter((c) => awakeIds.has(c.jarvis.id))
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
  if (m.author.id !== config.ownerId) return;
  if (!m.content.startsWith(config.prefix)) return;
  await route(m).catch((e) => { log.error('cmd', e.message); m.react('⚠️').catch(() => {}); });
});

// Welcome squad: mother has GuildMembers, so join events land here
// even if some army apps lack the intent. Army bots with the intent
// report the same join; chat.js dedupes/batches.
mother.on(Events.GuildMemberAdd, (member) => {
  handleMemberJoin(member, mother).catch((e) => log.warn('welcome', e.message));
});

mother.on(Events.VoiceStateUpdate, (o, n) => {
  onVoiceState(o, n).catch(() => {});
  // VC awareness in text: a human joining VC sometimes gets a line
  // in a text channel the army is active in (hard rate limit inside).
  if (!o.channelId && n.channelId && n.member && !n.member.user.bot) {
    const guild = n.guild;
    const channel = guild.systemChannel
      ?? guild.channels.cache.find((ch) => ch.isTextBased?.() && ch.viewable);
    if (channel) {
      noteVoiceEvent({
        guildId: guild.id,
        userName: n.member.displayName,
        joined: true,
        channel
      }).catch(() => {});
    }
  }
});

let closing = false;
const shutdown = async (sig) => {
  if (closing) return;
  closing = true;
  log.warn(`${sig} — draining`);
  stopAutopilot();
  stopAlive();
  killAll();
  await new Promise((r) => setTimeout(r, 1500));
  mother.destroy(); health.close();
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('unhandled', e));

mother.login(config.motherToken);
