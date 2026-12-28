import { store } from './store.js';
import { cfg, liveChannels, saveState } from './state.js';
import { speak } from './voice.js';
import { maySpeak, think } from './brain.js';
import { log } from './core.js';

const sessions = new Map();      // `${channelId}:${userId}` -> { botId, left, expires }
const claimed = new Map();       // messageId -> replies claimed
const reactCount = new Map();    // messageId -> reactions fired
const running = new Set();       // channelIds with an active convo

const MAX_REPLIES_PER_MSG = 2;
const MAX_REACTIONS_PER_MSG = 3;
const SESSION_TTL = 15 * 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const humanDelay = (t) => Math.min(4000, 400 + t.length * 22) + Math.random() * 700;

const claim = (map, id, cap) => {
  const n = map.get(id) ?? 0;
  if (n >= cap) return false;
  map.set(id, n + 1);
  return true;
};

export function startSession(channelId, userId, botId, turns = 10) {
  sessions.set(`${channelId}:${userId}`, { botId, left: Math.min(turns, 25), expires: Date.now() + SESSION_TTL });
}

export function endSession(channelId, userId) {
  sessions.delete(`${channelId}:${userId}`);
}

export function sessionOf(channelId, userId) {
  const s = sessions.get(`${channelId}:${userId}`);
  if (!s) return null;
  if (Date.now() > s.expires) { sessions.delete(`${channelId}:${userId}`); return null; }
  return s;
}

export const sessionCount = () => sessions.size;
export const isBusy = (channelId) => running.has(channelId);

export async function onMessage(client, rec, msg) {
  const c = cfg(msg.channelId);

  if (msg.author.bot) {
    if (msg.author.id === client.user.id) return;
    if (!c.autoChat || !maySpeak(rec, 9000)) return;
    await line(client, rec, msg, msg.content, { replyTo: false });
    return;
  }

  const pinned = sessionOf(msg.channelId, msg.author.id);
  if (pinned) {
    if (pinned.botId !== rec.id) return;
    pinned.left--;
    if (pinned.left <= 0) endSession(msg.channelId, msg.author.id);
    await line(client, rec, msg, msg.content, { replyTo: true });
    return;
  }

  const mentioned = msg.mentions.users.has(client.user.id);
  if (mentioned) {
    if (!maySpeak(rec, 4000)) return;
    if (!claim(claimed, msg.id, MAX_REPLIES_PER_MSG)) return;
    await line(client, rec, msg, msg.content.replace(/<@!?\d+>/g, '').trim(), { replyTo: true });
    return;
  }

  if (c.reply && Math.random() < 0.4) {
    if (!maySpeak(rec, 15000)) return;
    if (!claim(claimed, msg.id, 1)) return;
    await line(client, rec, msg, msg.content, { replyTo: true, voice: false });
    return;
  }

  if (c.react && claim(reactCount, msg.id, MAX_REACTIONS_PER_MSG)) {
    if (Math.random() > c.reactRate) return;
    await sleep(Math.random() * 1600);
    const emoji = c.emojis[Math.floor(Math.random() * c.emojis.length)];
    await msg.react(emoji).catch(() => {});
  }
}

export async function line(client, rec, msg, text, { replyTo = true, voice = false } = {}) {
  const channel = msg.channel;
  try {
    await channel.sendTyping().catch(() => {});
    const reply = await think(rec, { speaker: msg.member?.displayName ?? msg.author.username, text: text || 'you said nothing' });
    await sleep(humanDelay(reply));
    await channel.send(replyTo ? { content: reply, reply: { messageReference: msg.id, failIfNotExists: false } } : { content: reply });
    if (voice) speak(client, reply, rec.pitch);
  } catch (e) { log.error('chat', e.message); }
}

export async function runConvo(channel, recA, recB, turns, { speakVoice = false, clients = new Map() } = {}) {
  if (running.has(channel.id)) return 0;
  running.add(channel.id);
  let done = 0;
  try {
    let last = 'the room has gone quiet';
    let who = 'System';
    for (let i = 0; i < turns; i++) {
      const cur = i % 2 === 0 ? recA : recB;
      const other = i % 2 === 0 ? recB : recA;
      const text = await think(cur, { speaker: who, text: last, others: [other.label] });
      await channel.sendTyping().catch(() => {});
      await sleep(humanDelay(text));
      await channel.send(`**${cur.label}:** ${text}`);
      const cl = clients.get(cur.id);
      if (speakVoice && cl) speak(cl, text, cur.pitch);
      last = text; who = cur.label; done++;
      await sleep(500);
    }
  } catch (e) { log.error('convo', e.message); }
  finally { running.delete(channel.id); }
  return done;
}

export async function reactAll(msg, clients, emoji, count = 6) {
  const picked = [...clients.values()].sort(() => Math.random() - 0.5).slice(0, count);
  let n = 0;
  for (const b of picked) {
    await b.rest.put(`/channels/${msg.channelId}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}/@me`)
      .then(() => n++).catch(() => {});
    await sleep(140);
  }
  return n;
}

export function resetChannelMemory() { sessions.clear(); claimed.clear(); reactCount.clear(); }
export { liveChannels, saveState, store };