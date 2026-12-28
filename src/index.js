import {
  Client, Events, GatewayIntentBits, SlashCommandBuilder
} from 'discord.js';
import { config, log, setStats, startHealth } from './core.js';
import { store } from './store.js';
import { attachEars, kill, killAll, live, spawn, spawnAll } from './army.js';
import { connections, join } from './voice.js';
import { followers, onVoiceState, route, trackMessage } from './commands.js';
import { reactAll, runConvo, startSession } from './chat.js';
import { cfg, guildCfg, saveState } from './state.js';
import { refresh, start as startAutopilot, stop as stopAutopilot } from './autopilot.js';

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
      .addIntegerOption((o) => o.setName('turns').setDescription('Default 6, max 20')))
    .addSubcommand((s) => s.setName('react').setDescription('Bots react to a message you reply to')
      .addStringOption((o) => o.setName('emoji').setDescription('Emoji').setRequired(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many bots, default 6')))
    .addSubcommand((s) => s.setName('autojoin').setDescription('Bots wander into a channel on their own')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel, omit to turn off'))
      .addIntegerOption((o) => o.setName('min').setDescription('Minimum bots, default 3'))
      .addIntegerOption((o) => o.setName('max').setDescription('Maximum bots, default 8')))
    .addSubcommandGroup((g) => g.setName('mode').setDescription('Channel behavior')
      .addSubcommand((s) => s.setName('reply').setDescription('Bots answer people here'))
      .addSubcommand((s) => s.setName('react').setDescription('Bots react to people here'))
      .addSubcommand((s) => s.setName('autochat').setDescription('Bots talk to each other here'))
      .addSubcommand((s) => s.setName('off').setDescription('All modes off here')));

  await mother.application.commands.set([cmd.toJSON()]);
  store.importBootstrap(config.bootstrap);
  await spawnAll();
  startAutopilot(mother, () => followers.size > 0);
});

mother.on(Events.InteractionCreate, async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== 'token') return;
  if (i.user.id !== config.ownerId) return i.reply({ content: 'owner only.', ephemeral: true });
  await i.deferReply();

  const sub = i.options.getSubcommand();
  try {
    if (sub === 'add' || sub === 'bulk') {
      const raw = sub === 'add' ? [i.options.getString('token')] : i.options.getString('tokens').split(/[\s,|]+/);
      const ok = [], bad = [];
      for (const token of raw.map((t) => t.trim()).filter(Boolean)) {
        if (live.size >= config.maxBots) { bad.push('cap reached'); break; }
        try {
          const rec = store.add({ token, label: sub === 'add' ? i.options.getString('label') : null });
          const c = await spawn(rec);
          ok.push(`${rec.label} → ${c.user.username}`);
        } catch (e) { bad.push(e.message); }
        await new Promise((r) => setTimeout(r, 1200));
      }
      return i.editReply(`online: ${ok.join(', ') || 'none'}${bad.length ? `\nfailed: ${bad.join(' | ')}` : ''}`);
    }

    if (sub === 'list') {
      const rows = store.all().map((b) => `${live.has(b.id) ? '🟢' : '⚪'} ${b.label}${b.lastError ? ` — ${b.lastError}` : ''}`);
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
      await join(c, ch.id);
      if (rec.listener) attachEars(c, rec);
      return i.editReply(`${rec.label} summoned.`);
    }

    if (sub === 'chat') {
      const user = i.options.getUser('user');
      const label = i.options.getString('label');
      const rec = label
        ? store.get(label)
        : store.byId([...live.keys()][Math.floor(Math.random() * live.size)]);
      if (!rec || !live.has(rec.id)) return i.editReply('no bot available.');
      startSession(i.channelId, user.id, rec.id, i.options.getInteger('turns') ?? 12);
      return i.editReply(`${rec.label} is talking to ${user.username}.`);
    }

    if (sub === 'convo') {
      const cast = [...live.values()].sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return i.editReply('need two bots online.');
      const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
      await i.editReply(`starting — ${a.label} vs ${b.label}`);
      await runConvo(i.channel, a, b, Math.min(i.options.getInteger('turns') ?? 6, 20), { clients: live });
      return;
    }

    if (sub === 'react') {
      const own = await i.channel.messages.fetch(i.targetId).catch(() => null);
      const refId = own?.reference?.messageId ?? i.targetId;
      const ref = await i.channel.messages.fetch(refId).catch(() => null);
      if (!ref) return i.editReply('reply to a message first, or run it without a target.');
      const n = await reactAll(ref, live, i.options.getString('emoji'), i.options.getInteger('count') ?? 6);
      return i.editReply(`reacted ×${n}`);
    }

    if (sub === 'autojoin') {
      const ch = i.options.getChannel('channel');
      const g = guildCfg(i.guildId);
      if (!ch) { g.autoJoin = null; saveState(); return i.editReply('autojoin off.'); }
      g.autoJoin = {
        channelId: ch.id,
        min: i.options.getInteger('min') ?? 3,
        max: i.options.getInteger('max') ?? 8
      };
      saveState();
      return i.editReply(`autojoin ${ch.name} ${g.autoJoin.min}–${g.autoJoin.max}.`);
    }

    if (i.options.getSubcommandGroup(false) === 'mode') {
      const which = sub;
      const c = cfg(i.channelId);
      const on = which !== 'off';
      c.reply = on; c.react = on; c.autoChat = on;
      saveState(); refresh();
      return i.editReply(which === 'off' ? 'all modes off.' : `${which} on.`);
    }
  } catch (e) { return i.editReply(`error: ${e.message}`); }
});

mother.on(Events.MessageCreate, async (m) => {
  if (m.author.bot || !m.content.startsWith(config.prefix)) return;
  trackMessage(m);
  if (m.author.id !== config.ownerId) return;
  await route(m).catch((e) => { log.error('cmd', e.message); m.react('⚠️').catch(() => {}); });
});

mother.on(Events.VoiceStateUpdate, (o, n) => onVoiceState(o, n).catch(() => {}));

let closing = false;
const shutdown = async (sig) => {
  if (closing) return;
  closing = true;
  log.warn(`${sig} — draining`);
  stopAutopilot();
  killAll();
  await new Promise((r) => setTimeout(r, 1500));
  mother.destroy(); health.close();
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('unhandled', e));

mother.login(config.motherToken);