import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { config, log } from './core.js';
import { store } from './store.js';
import { destroyPlayer, getPlayer, join, leave, listen, speak } from './voice.js';
import { maySpeak, think } from './brain.js';
import { onMessage as chatMessage } from './chat.js';

export const live = new Map();
const spawning = new Set();

const INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildVoiceStates,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function spawn(rec, retries = 3) {
  if (live.has(rec.id) || spawning.has(rec.id)) return live.get(rec.id) ?? null;
  spawning.add(rec.id);
  try {
    for (let attempt = 1; attempt <= retries; attempt++) {
      const client = new Client({ intents: INTENTS, partials: [Partials.Channel] });
      client.jarvis = rec;
      client.on(Events.MessageCreate, (m) => chatMessage(client, rec, m));
      client.on(Events.Error, (e) => log.error(`[${rec.label}]`, e.message));
      try {
        await client.login(rec.token);
        await new Promise((res, rej) => {
          client.once(Events.ClientReady, res);
          setTimeout(() => rej(new Error('ready timeout')), 30000);
        });
        store.update(rec.id, { discordId: client.user.id, lastError: null });
        getPlayer(client.user.id);
        live.set(rec.id, client);
        log.info(`online: ${rec.label}`);
        return client;
      } catch (e) {
        client.destroy();
        store.update(rec.id, { lastError: e.message.slice(0, 200) });
        if (/invalid|unauthori/i.test(e.message)) { store.update(rec.id, { enabled: false }); throw e; }
        if (attempt === retries) throw e;
        const wait = 2000 * 3 ** (attempt - 1);
        log.warn(`${rec.label}: ${e.message} — retry ${wait}ms`);
        await sleep(wait);
      }
    }
  } finally { spawning.delete(rec.id); }
}

export async function spawnAll() {
  if (config.grace) await sleep(config.grace);
  for (const rec of store.enabled().slice(0, config.maxBots)) {
    await spawn(rec).catch(() => {});
    await sleep(config.stagger);
  }
}

export function kill(rec) {
  const c = live.get(rec.id);
  if (c) { leave(c); destroyPlayer(c.user.id); c.destroy(); live.delete(rec.id); }
}

export const killAll = () => store.all().forEach(kill);

export async function joinAll(channelId) {
  let n = 0;
  for (const [id, client] of live) {
    const rec = store.byId(id);
    if (!rec?.enabled) continue;
    try {
      await join(client, channelId);
      if (rec.listener) attachEars(client, rec);
      n++;
    } catch (e) { log.warn(`join ${rec.label}: ${e.message}`); }
    await sleep(config.stagger);
  }
  return n;
}

export function attachEars(client, rec) {
  listen(client, async ({ member, text }) => {
    try {
      const reply = await think(rec, {
        speaker: member?.displayName ?? 'someone',
        text,
        others: store.all().filter((b) => b.id !== rec.id).map((b) => b.label)
      });
      speak(client, reply, rec.pitch);
      for (const [id, other] of live) {
        if (id === rec.id) continue;
        const orec = store.byId(id);
        if (!orec || (!orec.listener && Math.random() > 0.35)) continue;
        if (!maySpeak(orec, 12000)) continue;
        speak(other, await think(orec, { speaker: rec.label, text: reply }), orec.pitch);
      }
    } catch (e) { log.error('brain', e.message); }
  });
}