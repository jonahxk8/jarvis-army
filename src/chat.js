import { banterAllowed, cfg } from './state.js';
import { banterExchange, extractTopic, voiceFor } from './lines.js';
import { speak } from './voice.js';
import { maySpeak, think } from './brain.js';
import { config, log } from './core.js';
import { claimSlot, pruneMap } from './util.js';
import {
  AMBIENT_COOLDOWN_MAX_MS, AMBIENT_COOLDOWN_MIN_MS, CONTINUITY_MS,
  USER_COOLDOWN_MS, decideInteraction, electResponder, isAmbientWorthy,
  isCommandLike, isQuestion, isStopPhrase, parseWake
} from './interact.js';

const sessions = new Map();
const reactCount = new Map();
const running = new Set();
const stopRequested = new Set();

// Interaction bookkeeping, all bounded and in-process: one shared
// plan per human message (so the army elects one responder instead of
// piling on), who spoke last, who a user last talked to, cooldowns,
// and recent bot message ids for reply-to continuity.
const plans = new Map(); // msgId -> { at, promise }
const lastSpokeAt = new Map(); // botId -> timestamp
const partner = new Map(); // `${channelId}:${userId}` -> { botId, at }
const userCooldown = new Map(); // userId -> timestamp of last direct reply
const ambientNextAt = new Map(); // channelId -> earliest next ambient reply
const botMessages = new Map(); // msgId -> { botId, at, kind }
const humanActivity = new Map(); // channelId -> { at, text }
const chimeNextAt = new Map(); // channelId -> earliest next chime-in
const botChainNextAt = new Map(); // channelId -> earliest bot-to-bot reply

const MAX_REACTIONS_PER_MSG = 3;
const SESSION_TTL = 15 * 60_000;
const CLAIM_TTL = 60 * 60_000;
const CLAIM_MAX = 500;
const PLAN_TTL = 5 * 60_000;
export const HUMAN_ACTIVE_MS = 30 * 60_000;
const CHIME_CHANCE = 0.2;
const CHIME_COOLDOWN_MS = 60_000;
const BOT_CHAIN_CHANCE = 0.35;
const BOT_CHAIN_COOLDOWN_MS = 20_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const humanDelay = (t) => Math.min(4000, 400 + t.length * 22) + Math.random() * 700;

const claim = (map, id, cap) => {
  pruneMap(map, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX });
  return claimSlot(map, id, cap);
};

// army.js registers how to list live bots ({ id, label, discordId,
// client, rec }); chat.js must not import army.js (circular). Until
// registered, the bot that received the message is the whole pool.
let responderPool = null;
export function setResponderPool(fn) { responderPool = fn; }

function poolFor(client, rec) {
  const pool = responderPool?.() ?? [];
  const entries = pool.filter((e) => e?.id && e?.client && e?.rec);
  if (entries.some((e) => e.id === rec.id)) return entries;
  return [...entries, {
    id: rec.id, label: rec.label, discordId: client.user?.id, client, rec
  }];
}

export function startSession(channelId, userId, botId, turns = 10) {
  sessions.set(`${channelId}:${userId}`, {
    botId, left: Math.min(turns, 25), expires: Date.now() + SESSION_TTL
  });
}

export function endSession(channelId, userId) {
  return sessions.delete(`${channelId}:${userId}`);
}

export function endAllSessions() {
  const n = sessions.size;
  sessions.clear();
  return n;
}

export function sessionOf(channelId, userId) {
  const k = `${channelId}:${userId}`;
  const s = sessions.get(k);
  if (!s) return null;
  if (Date.now() > s.expires) { sessions.delete(k); return null; }
  return s;
}

function pruneSessions() {
  const now = Date.now();
  for (const [k, s] of sessions) if (now > s.expires) sessions.delete(k);
}

export const sessionCount = () => { pruneSessions(); return sessions.size; };
export const isBusy = (channelId) => running.has(channelId);
export const convoCount = () => running.size;
export const interactionStats = () => ({
  partners: partner.size, trackedBotMessages: botMessages.size,
  activeChannels: humanActivity.size
});

// Human presence drives banter-auto: bots talk amongst themselves in
// channels where people have actually been around (last 30 min).
export function noteHumanActivity(channelId, text = '') {
  if (!channelId) return;
  humanActivity.delete(channelId);
  humanActivity.set(channelId, { at: Date.now(), text: String(text ?? '').slice(0, 300) });
  pruneMap(humanActivity, { maxAgeMs: HUMAN_ACTIVE_MS, maxSize: CLAIM_MAX });
}
export const humanActive = (channelId, now = Date.now()) =>
  now - (humanActivity.get(channelId)?.at ?? 0) < HUMAN_ACTIVE_MS;
export const lastHumanTopic = (channelId) =>
  extractTopic(humanActivity.get(channelId)?.text ?? '');

// Ask a running convo to stop after its current line. Returns false
// when nothing is running in that channel.
export function stopConvo(channelId) {
  if (!running.has(channelId)) return false;
  stopRequested.add(channelId);
  return true;
}

export function stopAllConvos() {
  let n = 0;
  for (const id of running) { stopRequested.add(id); n++; }
  return n;
}

function noteBotMessage(msgId, botId, kind = 'reply') {
  if (!msgId || !botId) return;
  botMessages.delete(msgId);
  botMessages.set(msgId, { botId, at: Date.now(), kind });
  pruneMap(botMessages, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX });
}

// Strip army-bot mentions; turn human mentions into @names so the
// brain sees people, not raw IDs.
function cleanText(msg, pool, raw = msg.content) {
  const botIds = new Set(pool.map((e) => e.discordId).filter(Boolean));
  return String(raw ?? '').replace(/<@!?(\d+)>/g, (whole, id) => {
    if (botIds.has(id)) return '';
    const user = msg.mentions?.users?.get?.(id);
    return user ? `@${user.username}` : whole;
  }).replace(/\s+/g, ' ').trim();
}

const brainText = (msg, text) =>
  text || (msg.attachments?.size ? 'sent an attachment' : 'hello');

// Which army bot authored the message this one replies to, if any.
// Tracked ids first (no API call); fetch as fallback (restart, or a
// message from before tracking). Any failure just means "not a
// reply-to trigger" — wake/mention/ambient still get their chance.
async function replyToBotId(msg, pool) {
  const refId = msg.reference?.messageId;
  if (!refId) return null;
  const tracked = botMessages.get(refId)?.botId;
  if (tracked && pool.some((e) => e.id === tracked)) return tracked;
  const ref = await msg.channel?.messages?.fetch?.(refId).catch(() => null);
  if (!ref?.author?.bot) return null;
  return pool.find((e) => e.discordId === ref.author.id)?.id ?? null;
}

// Compute the one shared plan for a human message. Runs once, in
// whichever bot's handler gets there first; every other bot awaits
// the same plan and only the elected/target bot acts. Cooldowns,
// session turns, continuity and last-spoke are reserved here so a
// burst of messages can't double-spend them.
async function planFor(client, rec, msg) {
  const now = Date.now();
  const pool = poolFor(client, rec);
  const isDM = !msg.guildId;
  const c = isDM ? null : cfg(msg.channelId);
  const pinned = isDM ? null : sessionOf(msg.channelId, msg.author.id);
  const wake = parseWake(msg.content, pool.map((e) => e.label));
  const mentionedIds = new Set(
    [...(msg.mentions?.users?.keys?.() ?? [])]
      .filter((id) => pool.some((e) => e.discordId === id)));
  const replyToId = isDM || pinned ? null : await replyToBotId(msg, pool);
  const partnerKey = `${msg.channelId}:${msg.author.id}`;
  const recent = partner.get(partnerKey);
  const preferredId = recent && now - recent.at < CONTINUITY_MS ? recent.botId : null;
  const cooldownReady = msg.author.id === config.ownerId
    || now - (userCooldown.get(msg.author.id) ?? 0) >= USER_COOLDOWN_MS;

  const verdict = decideInteraction({
    isBot: false,
    isDM,
    commandLike: isCommandLike(msg.content, config.prefix),
    interact: isDM ? true : c.interact !== false,
    replyMode: Boolean(c?.reply),
    session: Boolean(pinned),
    stopPhrase: isStopPhrase(msg.content),
    replyToArmyBot: Boolean(replyToId),
    wake,
    mentioned: mentionedIds.size > 0,
    ambientWorthy: isAmbientWorthy(msg.content),
    question: isQuestion(msg.content),
    roll: Math.random(),
    ambientReady: now >= (ambientNextAt.get(msg.channelId) ?? 0),
    userCooldownReady: cooldownReady
  });

  const plan = {
    ...verdict, targetBotId: null, text: '', reactAllowed: false
  };
  if (verdict.action === 'ignore') {
    // Reactions are their own mode: they still fire when interaction
    // is off or ambient passed, never on commands or cooldown blocks.
    plan.reactAllowed = !isDM && Boolean(c?.react)
      && verdict.reason !== 'command' && verdict.reason !== 'user-cooldown';
    return plan;
  }

  // Resolve the verdict's target into one concrete bot.
  let entry = null;
  if (verdict.target === 'dm') entry = pool.find((e) => e.id === rec.id);
  else if (verdict.target === 'session') {
    entry = pool.find((e) => e.id === pinned.botId)
      ?? electResponder(pool, { preferredId, lastSpokeAt });
    if (entry && verdict.action === 'reply') pinned.botId = entry.id;
  }
  else if (verdict.target === 'reply-to') entry = pool.find((e) => e.id === replyToId);
  else if (verdict.target === 'label') {
    entry = pool.find((e) => String(e.label).toLowerCase() === wake.label);
  } else if (verdict.target === 'mentioned') {
    entry = electResponder(
      pool.filter((e) => mentionedIds.has(e.discordId)),
      { preferredId, lastSpokeAt });
  } else entry = electResponder(pool, { preferredId, lastSpokeAt });

  if (!entry) return { ...plan, action: 'ignore', reason: 'no-responder' };
  plan.targetBotId = entry.id;
  plan.text = brainText(msg, cleanText(msg, pool,
    wake ? wake.text : msg.content));

  // Reserve the side effects.
  if (verdict.action === 'end-session') {
    endSession(msg.channelId, msg.author.id);
  } else if (verdict.reason === 'session') {
    pinned.left--;
    pinned.expires = now + SESSION_TTL;
    if (pinned.left <= 0) endSession(msg.channelId, msg.author.id);
  }
  if (['dm', 'reply-to', 'wake', 'wake-label', 'mention'].includes(verdict.reason)) {
    userCooldown.set(msg.author.id, now);
    pruneMap(userCooldown, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  }
  if (verdict.reason === 'ambient') {
    ambientNextAt.set(msg.channelId, now + AMBIENT_COOLDOWN_MIN_MS
      + Math.random() * (AMBIENT_COOLDOWN_MAX_MS - AMBIENT_COOLDOWN_MIN_MS));
    pruneMap(ambientNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  }
  lastSpokeAt.set(entry.id, now);
  partner.delete(partnerKey);
  partner.set(partnerKey, { botId: entry.id, at: now });
  pruneMap(partner, { maxAgeMs: CONTINUITY_MS, maxSize: CLAIM_MAX, now });
  return plan;
}

function sharedPlan(client, rec, msg) {
  pruneMap(plans, { maxAgeMs: PLAN_TTL, maxSize: CLAIM_MAX });
  let entry = plans.get(msg.id);
  if (!entry) {
    entry = {
      at: Date.now(),
      promise: planFor(client, rec, msg).catch((e) => {
        log.error('chat plan', e.message);
        return null;
      })
    };
    plans.set(msg.id, entry);
  }
  return entry.promise;
}

export async function onMessage(client, rec, msg) {
  if (msg.author.bot) {
    if (msg.author.id === client.user.id || !msg.guildId) return;
    // Replies to humans are interaction, not banter fodder.
    if (msg.reference?.messageId) return;
    // Our own banter/convo/chime lines never feed the chain — that is
    // how bot-to-bot talk loops forever.
    const tracked = botMessages.get(msg.id);
    if (tracked && tracked.kind !== 'reply') return;
    if (/^\*\*[^*]+:\*\*/.test(msg.content ?? '')) return; // labelled fallback lines
    const c = cfg(msg.channelId);
    if (!banterAllowed(c, { humanActive: humanActive(msg.channelId) })) return;
    // One bot answers a bot message, sometimes, with a channel
    // cooldown — lively, never a pile-on. Claim before speaking so
    // every other bot handler for this message stands down.
    const now = Date.now();
    if (now < (botChainNextAt.get(msg.channelId) ?? 0)) return;
    if (Math.random() >= BOT_CHAIN_CHANCE) return;
    if (!claim(reactCount, `chain:${msg.id}`, 1)) return;
    if (!maySpeak(rec, 6000)) return;
    botChainNextAt.set(msg.channelId, now + BOT_CHAIN_COOLDOWN_MS);
    pruneMap(botChainNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
    await line(client, rec, msg, msg.content, { replyTo: false, kind: 'chain' });
    return;
  }

  noteHumanActivity(msg.channelId, msg.content);
  const plan = await sharedPlan(client, rec, msg);
  if (!plan) return;

  if (plan.action === 'ignore') {
    // Roll first, claim second — a failed roll must not burn one of
    // the message's reaction slots for bots that would have reacted.
    const c = msg.guildId ? cfg(msg.channelId) : null;
    if (plan.reactAllowed && c && Math.random() < c.reactRate
      && claim(reactCount, msg.id, MAX_REACTIONS_PER_MSG)) {
      await sleep(Math.random() * 1600);
      const emoji = c.emojis[Math.floor(Math.random() * c.emojis.length)];
      await msg.react(emoji).catch(() => {});
    }
    return;
  }

  if (plan.targetBotId !== rec.id) return; // another bot has this one

  if (plan.action === 'end-session') {
    const sent = await msg.channel.send({
      content: voiceFor(rec).line('signoff'),
      reply: { messageReference: msg.id, failIfNotExists: false }
    }).catch(() => null);
    noteBotMessage(sent?.id, rec.id);
    return;
  }

  const reply = await line(client, rec, msg, plan.text, { replyTo: true });
  if (reply && msg.guildId) await maybeChimeIn(client, rec, msg, reply);
}

// After a bot answers a human, another bot sometimes adds one slang
// line reacting to it. Hard caps: 20% chance, one per minute per
// channel, never chains (chime lines are tracked and ignored above).
async function maybeChimeIn(client, rec, msg, replyText) {
  const c = cfg(msg.channelId);
  if (c.interact === false) return;
  const now = Date.now();
  if (now < (chimeNextAt.get(msg.channelId) ?? 0)) return;
  if (Math.random() >= CHIME_CHANCE) return;
  const pool = poolFor(client, rec).filter((e) => e.id !== rec.id);
  if (!pool.length) return;
  const entry = pool[Math.floor(Math.random() * pool.length)];
  chimeNextAt.set(msg.channelId, now + CHIME_COOLDOWN_MS);
  pruneMap(chimeNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  try {
    await sleep(1500 + Math.random() * 2500);
    const channel = await channelFor(entry.client, msg.channelId, msg.channel);
    if (!channel) return;
    await channel.sendTyping?.().catch(() => {});
    const text = voiceFor(entry.rec).reply(replyText, {
      speaker: rec.label, fromBot: true
    });
    const sent = await channel.send(text);
    noteBotMessage(sent?.id, entry.id, 'chime');
    lastSpokeAt.set(entry.id, Date.now());
  } catch (e) { log.warn('chime', e.message); }
}

// The channel as a specific bot sees it, so banter/convo/chime lines
// are sent BY that bot, not by mother with a label glued on.
async function channelFor(client, channelId, fallback = null) {
  const cached = client?.channels?.cache?.get?.(channelId);
  if (cached) return cached;
  const fetched = await client?.channels?.fetch?.(channelId).catch(() => null);
  return fetched ?? fallback;
}

export async function line(client, rec, msg, text, { replyTo = true, kind = 'reply' } = {}) {
  const channel = msg.channel;
  try {
    if (channel.partial) await channel.fetch().catch(() => {});
    await channel.sendTyping().catch(() => {});
    const reply = await think(rec, {
      speaker: msg.member?.displayName ?? msg.author.username,
      text: text || 'hello',
      contextId: msg.guildId ? `text:${msg.channelId}` : `dm:${msg.author.id}`
    });
    await sleep(humanDelay(reply));
    const sent = await channel.send(replyTo
      ? { content: reply, reply: { messageReference: msg.id, failIfNotExists: false } }
      : { content: reply });
    noteBotMessage(sent?.id, rec.id, kind);
    lastSpokeAt.set(rec.id, Date.now());
    return reply;
  } catch (e) { log.error('chat', e.message); return null; }
}

// Bots talking to each other in a channel. Cast of 2-3, each line
// sent by that bot's own client when available. With no LLM the
// whole exchange comes from the slang bank (coherent, name-dropping,
// no repeats); with an LLM each turn thinks, falling back to slang
// on any failure. Either way it never goes silent mid-convo.
export async function runConvo(channel, recA, recB, turns,
  { speakVoice = false, clients = new Map(), topic = null, cast = null } = {}) {
  if (running.has(channel.id)) return 0;
  const members = (cast?.length ? cast : [recA, recB]).filter(Boolean);
  if (members.length < 2) return 0;
  running.add(channel.id);
  stopRequested.delete(channel.id);
  let done = 0;
  const sendAs = async (rec, text) => {
    const cl = clients.get(rec.id);
    const own = cl ? await channelFor(cl, channel.id, null) : null;
    const sent = own
      ? await own.send(text)
      : await channel.send(`**${rec.label}:** ${text}`);
    noteBotMessage(sent?.id, rec.id, 'convo');
    lastSpokeAt.set(rec.id, Date.now());
    if (speakVoice && cl) speak(cl, text, rec.pitch);
    done++;
  };
  try {
    if (!config.llm) {
      const exchange = banterExchange(members, { turns, topic });
      for (const entry of exchange) {
        if (stopRequested.has(channel.id)) break;
        const rec = members.find((m) => m.label === entry.label) ?? members[0];
        const cl = clients.get(rec.id);
        const own = cl ? await channelFor(cl, channel.id, channel) : channel;
        await own.sendTyping?.().catch(() => {});
        await sleep(humanDelay(entry.text));
        if (stopRequested.has(channel.id)) break;
        await sendAs(rec, entry.text);
        await sleep(600 + Math.random() * 900);
      }
    } else {
      let last = topic ? `the topic is: ${topic}` : 'the room has gone quiet';
      let who = 'System';
      for (let i = 0; i < turns; i++) {
        if (stopRequested.has(channel.id)) break;
        const cur = members[i % members.length];
        const others = members.filter((m) => m.id !== cur.id).map((m) => m.label);
        const text = await think(cur, {
          speaker: who, text: last, others,
          contextId: `convo:${channel.id}`
        });
        if (stopRequested.has(channel.id)) break;
        const cl = clients.get(cur.id);
        const own = cl ? await channelFor(cl, channel.id, channel) : channel;
        await own.sendTyping?.().catch(() => {});
        await sleep(humanDelay(text));
        await sendAs(cur, text);
        last = text; who = cur.label;
        await sleep(500);
      }
    }
  } catch (e) { log.error('convo', e.message); }
  finally {
    running.delete(channel.id);
    stopRequested.delete(channel.id);
  }
  return done;
}

export async function reactAll(msg, clients, emoji, count = 6) {
  const picked = [...clients.values()].sort(() => Math.random() - 0.5).slice(0, count);
  let n = 0;
  for (const b of picked) {
    await b.rest
      .put(`/channels/${msg.channelId}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}/@me`)
      .then(() => n++).catch(() => {});
    await sleep(140);
  }
  return n;
}

export function resetChannelMemory() {
  sessions.clear(); reactCount.clear();
  plans.clear(); partner.clear(); userCooldown.clear();
  ambientNextAt.clear(); botMessages.clear(); lastSpokeAt.clear();
  humanActivity.clear(); chimeNextAt.clear(); botChainNextAt.clear();
}
