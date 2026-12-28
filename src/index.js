import {
  Client, Events, GatewayIntentBits, SlashCommandBuilder
} from 'discord.js';
import { config, log, setStats, startHealth } from './core.js';
import { store } from './store.js';
import { kill, killAll, live, spawn, spawnAll } from './army.js';
import { connections } from './voice.js';
import { onVoiceState, route, trackMessage } from './commands.js';

const mother = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent,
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
    .addSubcommand((s) => s.setName('bulk').setDescription('Paste many tokens, comma or newline separated')
      .addStringOption((o) => o.setName('tokens').setDescription('tokens').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Show the pool'))
    .addSubcommand((s) => s.setName('remove').setDescription('Delete a bot')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('off').setDescription('Take a bot offline')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('on').setDescription('Bring a stored bot back')
      .addStringOption((o) => o.setName('label').setDescription('Label').setRequired(true)))
    .addSubcommand((s) => s.setName('nuke').setDescription('Disconnect everything'));

  await mother.application.commands.set([cmd.toJSON()]);
  store.importBootstrap(config.bootstrap);
  await spawnAll();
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
    if (sub === 'list')
      return i.editReply(store.all().map((b) => `${live.has(b.id) ? '🟢' : '⚪'} ${b.label}${b.lastError ? ` — ${b.lastError}` : ''}`).join('\n').slice(0, 1900) || 'empty.');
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
  killAll();
  await new Promise((r) => setTimeout(r, 1500));
  mother.destroy(); health.close();
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('unhandled', e));

mother.login(config.motherToken);