import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { config, log } from './core.js';
import { store } from './store.js';
import { destroyPlayer, getPlayer, join, leave, listen, speak, unlisten } from './voice.js';
import { maySpeak, think } from './brain.js';
import { onMessage as chatMessage, setResponderPool } from './chat.js';
import { redactTokens } from './util.js';
import { intentsFor, isDisallowedIntentsError } from './intents.js';
import { reapplyNickname, summarizeNickResults } from './names.js';

export const live = new Map();
const spawning = new Set();

const intentBits = (limited) =>
  intentsFor({ limited }).map((name) => GatewayIntentBits[name]);

// chat.js elects one responder per human message from this pool; it
// can't import army.js itself (circular), so army registers the list.
setResponderPool(() => [...live.entries()]
  .map(([id, client]) => {
    const rec = store.byId(id) ?? client.jarvis;
    return {
      id, label: rec?.label, displayName: rec?.displayName, aliases: rec?.aliases,
      discordId: client.user?.id, client, rec
    };
  })
  .filter((e) => e.rec && e.discordId));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function spawn(rec, retries = 3) {
  if (live.has(rec.id) || spawning.has(rec.id)) return live.get(rec.id) ?? null;
  spawning.add(rec.id);
  let limited = false;
  try {
    for (let attempt = 1; attempt <= retries; attempt++) {
      const client = new Client({
        intents: intentBits(limited), partials: [Partials.Channel]
      });
      client.jarvis = rec;
      client.on(Events.MessageCreate, (m) => chatMessage(client, rec, m));
      client.on(Events.Error, (e) => log.error(`[${rec.label}]`, e.message));
      // Register the ready waiter BEFORE login — ClientReady can fire
      // during login, and a listener added after would wait forever.
      let readyTimer = null;
      const ready = new Promise((res, rej) => {
        client.once(Events.ClientReady, res);
        readyTimer = setTimeout(() => rej(new Error('ready timeout')), 30000);
      });
      ready.catch(() => {}); // login may fail first; don't leak a rejection
      try {
        await client.login(rec.token);
        await ready;
        store.update(rec.id, { discordId: client.user.id, lastError: null, limited });
        getPlayer(client.user.id);
        live.set(rec.id, client);
        log.info(limited
          ? `online (limited, no Message Content intent): ${rec.label} — mentions/DMs still work; enable the intent in the Developer Portal for full chat`
          : `online: ${rec.label}`);
        // Re-apply a persisted rename as guild nicknames (best-
        // effort, skips servers already correct, never blocks boot).
        if (rec.displayName) {
          reapplyNickname(client, rec)
            .then((results) => {
              const summary = summarizeNickResults(results, rec.displayName);
              if (summary) log.info(`[${rec.label}] rename re-apply: ${summary}`);
            })
            .catch((e) => log.warn(`[${rec.label}] rename re-apply failed: ${e.message}`));
        }
        return client;
      } catch (e) {
        client.destroy();
        // Privileged intent off for this app: retry without it
        // instead of leaving the bot offline forever.
        if (!limited && isDisallowedIntentsError(e)) {
          limited = true;
          store.update(rec.id, { limited: true });
          log.warn(`${rec.label}: disallowed intents — retrying limited (no Message Content)`);
          attempt--; // the limited retry is not a failed attempt
          continue;
        }
        store.update(rec.id, { lastError: redactTokens(e.message).slice(0, 200) });
        if (/invalid|unauthori/i.test(e.message)) { store.update(rec.id, { enabled: false }); throw e; }
        if (attempt === retries) throw e;
        const wait = 2000 * 3 ** (attempt - 1);
        log.warn(`${rec.label}: ${e.message} — retry ${wait}ms`);
        await sleep(wait);
      } finally {
        clearTimeout(readyTimer);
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
  if (!c) return;
  live.delete(rec.id);
  leave(c); // guards a missing user itself
  if (c.user?.id) destroyPlayer(c.user.id);
  c.destroy();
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
  return listen(client, async ({ member, text, channelId }) => {
    const contextId = `voice:${channelId ?? 'unknown'}`;
    try {
      const reply = await think(rec, {
        speaker: member?.displayName ?? 'someone',
        text,
        others: store.all().filter((b) => b.id !== rec.id).map((b) => b.label),
        contextId
      });
      speak(client, reply, rec.pitch);
      for (const [id, other] of live) {
        if (id === rec.id) continue;
        const orec = store.byId(id);
        if (!orec || (!orec.listener && Math.random() > 0.35)) continue;
        if (!maySpeak(orec, 12000)) continue;
        speak(other, await think(orec, {
          speaker: rec.label, text: reply, contextId
        }), orec.pitch);
      }
    } catch (e) { log.error('brain', e.message); }
  });
}

export const detachEars = (client) => unlisten(client);
