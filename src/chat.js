import { banterAllowed, cfg, guildCfg, saveState, state } from './state.js';
import { banterExchange, extractTopic, voiceFor } from './lines.js';
import {
  adaptiveCooldownMs, backoffScale, channelVibe, contentKind,
  createBudget, createContextStore, createThreadTracker,
  deadChatDecision, delayedAnswerDecision, deliveryPlan,
  readSentiment, resolveReference, vibeScale
} from './human.js';
import {
  callbackFor, createMoodTracker, forgetPerson, greetDecision,
  opinionFor, opinionLabel, peopleCount, personSnippet, recordPerson,
  shiftOpinion
} from './social.js';
import {
  debateLines, nextStoryLine, parseGameTrigger, pollLines,
  rateThing, roastBattle, storyOpener, wouldYouRather
} from './games.js';
import { speak } from './voice.js';
import { nicheDebateTopic } from './trends.js';
import { createPackCooldown, createPackSession, parsePackTrigger } from './pack.js';
import { maySpeak, think } from './brain.js';
import { config, log } from './core.js';
import { claimSlot, pruneMap } from './util.js';
import { effectiveSpeed, scaleDelay } from './speed.js';
import {
  AMBIENT_COOLDOWN_MAX_MS, AMBIENT_COOLDOWN_MIN_MS, CONTINUITY_MS,
  USER_COOLDOWN_MS, decideInteraction, electResponder, isAmbientWorthy,
  isCommandLike, isQuestion, isStopPhrase, parseNameCalls, parseWake
} from './interact.js';
import {
  awakeRecords, isAsleep, markActivityFor, onSleepTransition,
  setMoodProvider, sleepStates, wakeBots
} from './alive.js';
import { groggyDecision, groggyLine, morningLine } from './presence.js';
import {
  createWelcomeBatcher, electGreeters, normalizeWelcomeConfig,
  rejoinDecision, welcomeMessage, welcomeReaction, welcomeSideLine
} from './welcome.js';
import { repeatDecision } from './repeat.js';
import {
  automationAllows, filterDutyPool, normalizeAutomation
} from './config.js';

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

// Overhaul state (phases 1-6), all bounded in-process except people
// memory + bot opinions, which persist in state.json.
export const contextStore = createContextStore({ maxMessages: 30 });
const threads = createThreadTracker();
export const moodTracker = createMoodTracker();
const budget = createBudget({ perMinute: config.botBudgetPerMin });
setMoodProvider((rec) => moodTracker.moodFor(rec).mood);
// Wake-up line: a bot coming off its sleep window sometimes says
// morning in a recently active channel. Hard rate limits: one per
// 6h army-wide, only channels with humans around in the last 30m,
// budget-checked — never a 7am spam cannon into dead channels.
onSleepTransition(async (t) => {
  if (t.to !== 'awake' || t.reason !== 'awake') return; // schedule wakes only
  const now = Date.now();
  if (now - lastMorningLineAt < 6 * 60 * 60_000) return;
  if (Math.random() >= 0.35) return;
  const candidates = [...humanActivity.entries()]
    .filter(([, v]) => now - v.at < HUMAN_ACTIVE_MS)
    .sort((a, b) => b[1].at - a[1].at);
  for (const [channelId] of candidates) {
    const c = cfg(channelId);
    if (c.interact === false) continue;
    if (!budget.allow(channelId, now)) continue;
    const channel = await channelFor(t.client, channelId, null);
    if (!channel?.guildId) continue;
    lastMorningLineAt = now;
    await sendAsBot(t.client, t.rec, channel, morningLine(), 'proactive');
    return;
  }
});
const userHits = new Map(); // userId -> [direct-reply timestamps]
const gamesRunning = new Map(); // channelId -> {game, at, story?}
const packSessions = new Map(); // channelId -> {session, targetId}
const packCooldown = createPackCooldown();
const gameCooldownUntil = new Map(); // channelId -> timestamp
const pendingRoomQuestions = new Set(); // msgIds with a delayed answer armed
const revivals = new Map(); // channelId -> {day, count}
const vcEventNextAt = new Map(); // guildId -> timestamp
const greetedClaim = new Map(); // dedupe greeting plans per message
const repeatUserAt = new Map(); // userId -> last repeat of them
const repeatChannelAt = new Map(); // channelId -> last repeat here
const welcomeBatcher = createWelcomeBatcher();
const welcomeTimers = new Map(); // guildId -> timeout
const welcomedAt = new Map(); // `${guildId}:${userId}` -> last welcome
const welcomeStats = { welcomed: 0, batches: 0, noChannel: 0, lastAt: 0, lastLeadId: null };
const repeatStats = { repeats: 0, unisons: 0 };
let lastMorningLineAt = 0;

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
// Chat speed (!speed): scales pacing delays only — budget and
// cooldowns are untouched, so instant can't become spam.
// channelId null (DMs) = global speed.
export const speedFor = (channelId) =>
  effectiveSpeed(channelId ? cfg(channelId) : null, state.chatSpeed);
const paceSleep = (channelId, ms) => sleep(scaleDelay(ms, speedFor(channelId)));
const humanDelay = (t, channelId = null) =>
  scaleDelay(Math.min(4000, 400 + t.length * 22) + Math.random() * 700,
    speedFor(channelId));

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
    id: rec.id, label: rec.label, displayName: rec.displayName, aliases: rec.aliases,
    discordId: client.user?.id, client, rec
  }];
}

// Sleep-aware pool views. Generic election, games, pack (self),
// proactive, chime-ins and banter only ever pick awake bots; a
// specifically named/mentioned sleeping bot gets the groggy rule.
const awakePool = (pool, now = Date.now()) => {
  const awake = new Set(
    awakeRecords(pool.map((e) => e.rec ?? e), now).map((r) => r.id));
  return pool.filter((e) => awake.has(e.id));
};
const asleepIds = (pool, now = Date.now()) => {
  const states = sleepStates(pool.map((e) => e.rec ?? e), now);
  return new Set([...states.values()].filter((x) => x.asleep).map((x) => x.bot.id));
};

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
  activeChannels: humanActivity.size,
  people: peopleCount(state.people),
  games: gamesRunning.size,
  contextChannels: contextStore.size(),
  threads: threads.size(),
  welcomed: welcomeStats.welcomed,
  welcomeBatches: welcomeStats.batches,
  welcomeNoChannel: welcomeStats.noChannel,
  repeats: repeatStats.repeats,
  repeatUnisons: repeatStats.unisons
});
export const gamesCount = () => gamesRunning.size;
export const packCount = () => packSessions.size;
export function stopGames() {
  const n = gamesRunning.size + packSessions.size;
  gamesRunning.clear();
  for (const { session } of packSessions.values()) session.stop();
  packSessions.clear();
  return n;
}

// Pack mode: whole army roasts one volunteer. One per channel,
// per-target cooldown, budget-checked every line, target can stop
// it instantly by saying stop/uncle/chill (handled in planFor).
export async function startPack(pool, channel, target, rounds = 10,
  { wakeSleeping = false } = {}) {
  if (!channel?.id || packSessions.has(channel.id)) return 'busy';
  if (!packCooldown.canPack(target.id)) return 'cooldown';
  // Sleeping bots sit out — unless the owner explicitly ordered the
  // pack, in which case the whole army gets woken for it.
  let castPool = pool;
  if (wakeSleeping) {
    wakeBots(pool.map((e) => e.rec).filter(Boolean));
  } else {
    const awake = new Set(awakeRecords(pool.map((e) => e.rec)).map((r) => r.id));
    castPool = pool.filter((e) => awake.has(e.id));
  }
  const cast = castPool.map((e) => e.rec).filter(Boolean);
  markActivityFor(cast, 'pack', 5 * 60_000);
  const session = createPackSession({
    target, bots: cast, rounds, vibe: cfg(channel.id)?.vibe ?? 'normal'
  });
  if (!session) return 'empty';
  packCooldown.mark(target.id);
  packSessions.set(channel.id, { session, targetId: target.id });
  try {
    let guard = 0;
    while (!session.ended && guard++ < 40) {
      if (!budget.allow(channel.id, Date.now())) {
        await sleep(3000);
        if (!budget.allow(channel.id, Date.now())) break;
      }
      const entry = session.next();
      if (!entry) break;
      const found = entryFor(castPool, entry.label) ?? castPool[0];
      if (!found) break;
      await sendAsBot(found.client, found.rec, channel, entry.text, 'game');
      await paceSleep(channel.id, 700 + Math.random() * 1100);
    }
  } finally {
    if (packSessions.get(channel.id)?.session === session) {
      packSessions.delete(channel.id);
    }
  }
  return 'done';
}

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

function noteBotMessage(msgId, botId, kind = 'reply', extra = {}) {
  if (extra.channelId && extra.text) {
    contextStore.record(extra.channelId, {
      speaker: extra.speaker ?? 'jarvis', text: extra.text, bot: true
    });
  }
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
  const awake = awakePool(pool, now);
  const sleeping = asleepIds(pool, now);
  const isDM = !msg.guildId;
  const c = isDM ? null : cfg(msg.channelId);
  const pinned = isDM ? null : sessionOf(msg.channelId, msg.author.id);
  // Wake by name anywhere: a bot's label/display name/old label said
  // at the start, middle, or end calls THAT bot, same as "jarvis"
  // calls an elected one. parseWake still handles name-at-start
  // (game/forget/pack triggers read the text after it); a name call
  // anywhere else synthesizes the same wake shape. Several names ->
  // each named bot answers briefly (cap 3, budget-checked below).
  // Humans only — bot-authored messages never reach planFor, so
  // banter name-drops can't start a name-call loop.
  const poolRecs = pool.map((e) => e.rec ?? e);
  const nameCalls = isDM ? [] : parseNameCalls(msg.content, poolRecs);
  let wake = parseWake(msg.content, poolRecs);
  if (!wake && nameCalls.length) {
    wake = {
      kind: nameCalls[0].kind, label: nameCalls[0].label,
      text: nameCalls[0].text
    };
  }
  const namedEntries = nameCalls
    .filter((call) => call.kind === 'label')
    .map((call) => pool.find(
      (e) => String(e.label).toLowerCase() === call.label))
    .filter(Boolean);
  const namedEntry = namedEntries[0] ?? null;
  const mentionedIds = new Set(
    [...(msg.mentions?.users?.keys?.() ?? [])]
      .filter((id) => pool.some((e) => e.discordId === id)));
  const replyToId = isDM || pinned ? null : await replyToBotId(msg, pool);
  const partnerKey = `${msg.channelId}:${msg.author.id}`;
  const recent = partner.get(partnerKey);
  const thread = threads.get(msg.channelId, msg.author.id, now);
  const preferredId = (recent && now - recent.at < CONTINUITY_MS ? recent.botId : null)
    ?? thread?.botId ?? null;
  // Adaptive cooldown: wake-word spam makes the wait grow.
  const hits = (userHits.get(msg.author.id) ?? []).filter((at) => now - at < 5 * 60_000);
  userHits.set(msg.author.id, hits);
  const cooldownReady = msg.author.id === config.ownerId
    || now - (userCooldown.get(msg.author.id) ?? 0) >= adaptiveCooldownMs(hits.length, USER_COOLDOWN_MS);

  // Phase 1/2 bookkeeping, once per message (shared plan): rolling
  // context, people memory, sentiment, content kind, channel vibe.
  const speakerName = msg.member?.displayName ?? msg.author.username;
  const sentiment = readSentiment(msg.content);
  const content = contentKind({
    content: msg.content,
    attachmentCount: msg.attachments?.size ?? 0,
    attachmentTypes: [...(msg.attachments?.values?.() ?? [])].map((a) => a.contentType ?? '')
  });
  let personFacts = null;
  if (!isDM) {
    contextStore.record(msg.channelId, { speaker: speakerName, text: msg.content, at: now });
    personFacts = recordPerson(state.people, {
      guildId: msg.guildId, userId: msg.author.id, name: speakerName,
      text: msg.content, at: now
    });
    saveState();
  }
  const vibe = c?.vibe ?? 'normal';
  const vibeNow = channelVibe(contextStore.recent(msg.channelId, 30), now);
  const ambientScale = vibeScale(vibe).ambient * backoffScale(vibeNow.humanRate);
  const wakeText = wake ? wake.text : '';
  const forgetMe = /^forget me\b/i.test(wakeText.trim())
    || msg.content.trim().toLowerCase() === `${config.prefix}forgetme`;
  const game = !isDM && wake && c?.interact !== false
    ? parseGameTrigger(wakeText) : null;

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
    // Vibe + fast-chat back-off scale ambient probability.
    roll: Math.random() / Math.max(0.05, ambientScale),
    ambientReady: now >= (ambientNextAt.get(msg.channelId) ?? 0),
    userCooldownReady: cooldownReady
  });

  const plan = {
    ...verdict, targetBotId: null, alsoBotIds: [], text: '', reactAllowed: false,
    sentiment, content, vibe, person: personFacts?.person ?? null,
    personFacts, speakerName,
    topic: extractTopic(msg.content) ?? contextStore.currentTopic(msg.channelId, now),
    callback: personFacts ? callbackFor(personFacts.person) : null,
    greet: null, game: null
  };
  // Privacy first: "jarvis forget me" / !forgetme always works,
  // even with interaction off. One elected bot confirms.
  if (forgetMe) {
    const entry = (namedEntry && !sleeping.has(namedEntry.id) ? namedEntry : null)
      ?? electResponder(awake.length ? awake : pool, { preferredId, lastSpokeAt });
    if (entry) {
      if (isDM) {
        // DM forget-me wipes every guild record for this user.
        for (const key of Object.keys(state.people)) {
          if (key.endsWith(`:${msg.author.id}`)) delete state.people[key];
        }
      } else {
        forgetPerson(state.people, msg.guildId, msg.author.id);
      }
      saveState();
      return { ...plan, action: 'forget', reason: 'forget-me', targetBotId: entry.id };
    }
  }
  // Pack mode: self-volunteer only ("jarvis pack me" / "roast me").
  // Non-owners can never pack somebody else; owner uses !pack.
  const packTrigger = !isDM && wake && c?.interact !== false
    ? parsePackTrigger(wakeText) : null;
  if (packTrigger && !packSessions.has(msg.channelId)) {
    const entry = (namedEntry && !sleeping.has(namedEntry.id) ? namedEntry : null)
      ?? electResponder(awake, { preferredId, lastSpokeAt });
    if (entry) {
      return {
        ...plan, action: 'pack', reason: 'pack:self',
        targetBotId: entry.id, pool: awake,
        packTarget: {
          id: msg.author.id, name: speakerName,
          likes: (personFacts?.person?.likes ?? []).map((l) => l.value)
        }
      };
    }
  }
  // Target talking back mid-pack: clapbacks queue, stop/upset ends.
  const activePack = packSessions.get(msg.channelId);
  if (activePack && activePack.targetId === msg.author.id) {
    const result = activePack.session.onTargetMessage(msg.content);
    if (result.ended) {
      packSessions.delete(msg.channelId);
      const entry = electResponder(awake.length ? awake : pool, { preferredId, lastSpokeAt });
      if (entry && result.line) {
        return {
          ...plan, action: 'pack-end', reason: `pack:${result.kind}`,
          targetBotId: entry.id, packLine: result.line.text, pool
        };
      }
    }
    return { ...plan, action: 'ignore', reason: 'pack-target' };
  }
  // Games: anyone can start one by wake word; per-channel cooldown
  // and the message budget keep them from spamming.
  if (game && now >= (gameCooldownUntil.get(msg.channelId) ?? 0)
    && !gamesRunning.has(msg.channelId)
    && budget.allow(msg.channelId, now, 3)) {
    const entry = (namedEntry && !sleeping.has(namedEntry.id) ? namedEntry : null)
      ?? electResponder(awake, { preferredId, lastSpokeAt });
    if (entry) {
      gameCooldownUntil.set(msg.channelId, now + config.gameCooldownMs);
      return {
        ...plan, action: 'game', reason: `game:${game.game}`,
        targetBotId: entry.id, game, pool: awake
      };
    }
  }
  // Greeting decision (welcome back / new person / first today).
  if (personFacts && c?.interact !== false) {
    const decision = greetDecision({
      isNew: personFacts.isNew, returning: personFacts.returning,
      firstToday: personFacts.firstToday,
      lastGreetAt: personFacts.person.lastGreetAt ?? 0, now, vibe
    });
    if (decision.greet) {
      personFacts.person.lastGreetAt = now;
      saveState();
      plan.greet = decision.kind;
    }
  }
  if (verdict.action === 'ignore') {
    // Reactions are their own mode: they still fire when interaction
    // is off or ambient passed, never on commands or cooldown blocks.
    plan.reactAllowed = !isDM && Boolean(c?.react) && awake.length > 0
      && verdict.reason !== 'command' && verdict.reason !== 'user-cooldown';
    return plan;
  }

  // Resolve the verdict's target into one concrete bot.
  let entry = null;
  if (verdict.target === 'dm') entry = pool.find((e) => e.id === rec.id);
  else if (verdict.target === 'session') {
    entry = pool.find((e) => e.id === pinned.botId)
      ?? electResponder(awake, { preferredId, lastSpokeAt });
    if (entry && verdict.action === 'reply') pinned.botId = entry.id;
  }
  else if (verdict.target === 'reply-to') entry = pool.find((e) => e.id === replyToId);
  else if (verdict.target === 'label') {
    entry = pool.find((e) => String(e.label).toLowerCase() === wake.label);
  } else if (verdict.target === 'mentioned') {
    const mentioned = pool.filter((e) => mentionedIds.has(e.discordId));
    const mentionedAwake = mentioned.filter((e) => !sleeping.has(e.id));
    entry = electResponder(
      mentionedAwake.length ? mentionedAwake : mentioned,
      { preferredId, lastSpokeAt });
  } else entry = electResponder(awake.length ? awake : pool, { preferredId, lastSpokeAt });

  // A named bot outranks generic election ("jarvis ask friday" ->
  // friday answers), and every other named bot chimes in briefly
  // after the primary — cap 3 named bots total, and only while the
  // per-channel budget has room for them. Direct address only;
  // sessions/DMs stay one-bot.
  if (!isDM && namedEntry
    && ['wake', 'wake-label', 'mention', 'reply-to'].includes(verdict.reason)) {
    if (verdict.reason === 'wake' || verdict.reason === 'wake-label') {
      entry = namedEntry;
    }
    const extras = namedEntries
      .filter((e) => e.id !== entry?.id && !sleeping.has(e.id)).slice(0, 2);
    while (extras.length
      && !budget.allow(msg.channelId, now, extras.length + 1)) {
      extras.pop();
    }
    plan.alsoBotIds = extras.map((e) => e.id);
    for (const extra of extras) lastSpokeAt.set(extra.id, now);
  }

  if (!entry) return { ...plan, action: 'ignore', reason: 'no-responder' };

  // Sleeping target: direct address (name/mention/reply/DM/session)
  // gets the groggy rule — owner always, others rarely. Ambient
  // election already picked an awake bot, so this is direct-only.
  if (sleeping.has(entry.id)) {
    const direct = isDM || namedEntry?.id === entry.id
      || ['wake-label', 'mention', 'reply-to', 'session'].includes(verdict.reason);
    if (!direct) {
      const substitute = electResponder(awake, { preferredId, lastSpokeAt });
      if (!substitute) return { ...plan, action: 'ignore', reason: 'asleep' };
      entry = substitute;
    } else {
      const groggy = groggyDecision({ isOwner: msg.author.id === config.ownerId });
      if (!groggy.reply) {
        return { ...plan, action: 'ignore', reason: 'asleep', reactAllowed: false };
      }
      userCooldown.set(msg.author.id, now);
      hits.push(now);
      userHits.set(msg.author.id, hits);
      lastSpokeAt.set(entry.id, now);
      return {
        ...plan, action: 'groggy', reason: `groggy:${groggy.reason}`,
        targetBotId: entry.id, groggyText: groggyLine()
      };
    }
  }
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
    hits.push(now);
    userHits.set(msg.author.id, hits);
    pruneMap(userHits, { maxSize: CLAIM_MAX, now });
    pruneMap(userCooldown, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  }
  if (verdict.reason === 'ambient') {
    const scale = vibeScale(vibe).ambient;
    ambientNextAt.set(msg.channelId, now + (AMBIENT_COOLDOWN_MIN_MS
      + Math.random() * (AMBIENT_COOLDOWN_MAX_MS - AMBIENT_COOLDOWN_MIN_MS)) / scale);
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
    if (isAsleep(rec.id)) return;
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

  // Open chain story: a human line sometimes gets a bot continuation.
  const openStory = gamesRunning.get(msg.channelId);
  if (openStory?.game === 'story' && plan.action === 'ignore'
    && plan.reason !== 'command' && Math.random() < 0.6
    && !isAsleep(rec.id)
    && budget.allow(msg.channelId, Date.now())) {
    if (claim(reactCount, `story:${msg.id}`, 1)) {
      const text = nextStoryLine(rec, {
        cast: awakePool(poolFor(client, rec)).map((e) => e.rec),
        prevText: msg.content
      });
      await sendAsBot(client, rec, msg.channel, text, 'game');
      return;
    }
  }

  if (plan.action === 'ignore') {
    // Repeat mode: an elected awake bot echoes the message with a
    // twist. Runs before proactive so a message gets one treatment.
    if (msg.guildId && plan.reason !== 'command') {
      const repeated = await maybeRepeat(client, rec, msg, plan);
      if (repeated) return;
    }
    // Proactive layer (phase 4) + greetings (phase 2): only the
    // first bot handler to claim the message acts, budget-gated.
    if (msg.guildId && plan.reason !== 'command' && plan.reason !== 'user-cooldown'
      && !isAsleep(rec.id)) {
      const acted = await maybeProactive(client, rec, msg, plan);
      if (acted) return;
    }
    // Roll first, claim second — a failed roll must not burn one of
    // the message's reaction slots for bots that would have reacted.
    const c = msg.guildId ? cfg(msg.channelId) : null;
    if (plan.reactAllowed && c && !isAsleep(rec.id)
      && Math.random() < c.reactRate
      && claim(reactCount, msg.id, MAX_REACTIONS_PER_MSG)) {
      await paceSleep(msg.channelId, Math.random() * 1600);
      const emoji = c.emojis[Math.floor(Math.random() * c.emojis.length)];
      await msg.react(emoji).catch(() => {});
    }
    return;
  }

  if (plan.targetBotId !== rec.id) return; // another bot has this one

  if (plan.action === 'forget') {
    const sent = await msg.channel.send({
      content: 'done, forgot you. clean slate, no hard feelings',
      reply: { messageReference: msg.id, failIfNotExists: false }
    }).catch(() => null);
    noteBotMessage(sent?.id, rec.id, 'reply', {
      channelId: msg.channelId, speaker: rec.label,
      text: 'done, forgot you. clean slate, no hard feelings'
    });
    return;
  }

  if (plan.action === 'groggy') {
    const sent = await msg.channel.send({
      content: plan.groggyText,
      reply: { messageReference: msg.id, failIfNotExists: false }
    }).catch(() => null);
    noteBotMessage(sent?.id, rec.id, 'reply', {
      channelId: msg.channelId, speaker: rec.label, text: plan.groggyText
    });
    if (msg.guildId) budget.record(msg.channelId);
    return;
  }

  if (plan.action === 'game') {
    await runGame(client, rec, msg, plan);
    return;
  }

  if (plan.action === 'pack') {
    const result = await startPack(plan.pool, msg.channel, plan.packTarget);
    if (result === 'cooldown') {
      await sendAsBot(client, rec, msg.channel,
        'pack cooldown, give it a minute first', 'game');
    }
    return;
  }

  if (plan.action === 'pack-end') {
    await sendAsBot(client, rec, msg.channel, plan.packLine, 'game');
    return;
  }

  if (plan.action === 'end-session') {
    const signoff = voiceFor(rec).line('signoff');
    const sent = await msg.channel.send({
      content: signoff,
      reply: { messageReference: msg.id, failIfNotExists: false }
    }).catch(() => null);
    noteBotMessage(sent?.id, rec.id, 'reply', {
      channelId: msg.channelId, speaker: rec.label, text: signoff
    });
    return;
  }

  const reply = await line(client, rec, msg, plan.text, { replyTo: true, plan });
  // Other bots named in the same message each add a brief answer of
  // their own (planned + budget-checked in planFor, re-checked here).
  if (reply && msg.guildId && plan.alsoBotIds?.length) {
    const pool = poolFor(client, rec);
    for (const botId of plan.alsoBotIds) {
      const extra = pool.find((e) => e.id === botId);
      if (!extra || !budget.allow(msg.channelId, Date.now())) continue;
      try {
        await paceSleep(msg.channelId, 900 + Math.random() * 1200);
        const channel = await channelFor(extra.client, msg.channelId, null);
        if (!channel) continue;
        await channel.sendTyping?.().catch(() => {});
        const text = voiceFor(extra.rec).reply(plan.text, {
          speaker: plan.speakerName
        });
        const sent = await channel.send(text);
        budget.record(msg.channelId);
        noteBotMessage(sent?.id, extra.id, 'name-call', {
          channelId: msg.channelId, speaker: extra.rec.label, text
        });
        lastSpokeAt.set(extra.id, Date.now());
      } catch (e) { log.warn('name-call', e.message); }
    }
  } else if (reply && msg.guildId) {
    await maybeChimeIn(client, rec, msg, reply);
  }
}

// After a bot answers a human, another bot sometimes adds one slang
// line reacting to it. Hard caps: 20% chance, one per minute per
// channel, never chains (chime lines are tracked and ignored above).
async function maybeChimeIn(client, rec, msg, replyText) {
  const c = cfg(msg.channelId);
  if (c.interact === false) return;
  const now = Date.now();
  if (now < (chimeNextAt.get(msg.channelId) ?? 0)) return;
  const vibeNow = channelVibe(contextStore.recent(msg.channelId, 30), now);
  const chance = CHIME_CHANCE * vibeScale(c.vibe).chime
    * backoffScale(vibeNow.humanRate);
  if (Math.random() >= chance) return;
  if (!budget.allow(msg.channelId, now)) return;
  const pool = awakePool(poolFor(client, rec)).filter((e) => e.id !== rec.id);
  if (!pool.length) return;
  const entry = pool[Math.floor(Math.random() * pool.length)];
  chimeNextAt.set(msg.channelId, now + CHIME_COOLDOWN_MS);
  pruneMap(chimeNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  try {
    await paceSleep(msg.channelId, 1500 + Math.random() * 2500);
    const channel = await channelFor(entry.client, msg.channelId, msg.channel);
    if (!channel) return;
    await channel.sendTyping?.().catch(() => {});
    const text = voiceFor(entry.rec).reply(replyText, {
      speaker: rec.label, fromBot: true
    });
    const sent = await channel.send(text);
    budget.record(msg.channelId);
    noteBotMessage(sent?.id, entry.id, 'chime', {
      channelId: msg.channelId, speaker: entry.rec.label, text
    });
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

export async function line(client, rec, msg, text,
  { replyTo = true, kind = 'reply', plan = null } = {}) {
  const channel = msg.channel;
  try {
    if (channel.partial) await channel.fetch().catch(() => {});
    await channel.sendTyping().catch(() => {});
    const sentiment = plan?.sentiment ?? readSentiment(text);
    const topic = plan?.topic ?? extractTopic(text);
    const mood = moodTracker.moodFor(rec).mood;
    moodTracker.nudge(rec, sentiment.mood);
    const opinionScore = topic ? opinionFor(state.botSocial, rec, topic) : null;
    const reply = await think(rec, {
      speaker: msg.member?.displayName ?? msg.author.username,
      text: text || 'hello',
      contextId: msg.guildId ? `text:${msg.channelId}` : `dm:${msg.author.id}`,
      sentiment,
      callback: plan?.callback ?? null,
      topic,
      opinion: opinionScore === null ? null
        : { score: opinionScore, label: opinionLabel(opinionScore) },
      mood,
      contextSummary: msg.guildId ? contextStore.summary(msg.channelId, 8) : '',
      personSnippet: plan?.person ? personSnippet(plan.person) : null,
      opinions: topic && opinionScore !== null
        ? [{ topic, label: opinionLabel(opinionScore) }] : [],
      vibe: plan?.vibe ?? 'normal',
      ownerTrends: state.trends ?? []
    });
    // Human delivery: sometimes two short messages, fitting reaction.
    const delivery = deliveryPlan(reply, {
      sentiment, vibe: plan?.vibe ?? 'normal',
      speed: speedFor(msg.guildId ? msg.channelId : null)
    });
    if (delivery.reaction && replyTo) {
      msg.react(delivery.reaction).catch(() => {});
    }
    let first = true;
    for (const part of delivery.parts) {
      await sleep(delivery.delays[delivery.parts.indexOf(part)] ?? humanDelay(part, msg.guildId ? msg.channelId : null));
      const sent = await channel.send(replyTo && first
        ? { content: part, reply: { messageReference: msg.id, failIfNotExists: false } }
        : { content: part });
      noteBotMessage(sent?.id, rec.id, kind, {
        channelId: msg.channelId, speaker: rec.label, text: part
      });
      if (msg.guildId) budget.record(msg.channelId);
      first = false;
    }
    lastSpokeAt.set(rec.id, Date.now());
    if (msg.guildId && !msg.author.bot) {
      threads.note(msg.channelId, msg.author.id, {
        botId: rec.id, topic, mood: sentiment.mood, text
      });
    }
    return reply;
  } catch (e) { log.error('chat', e.message); return null; }
}

// Bots talking to each other in a channel. Cast of 2-3, each line
// sent by that bot's own client when available. With no LLM the
// whole exchange comes from the slang bank (coherent, name-dropping,
// no repeats); with an LLM each turn thinks, falling back to slang
// on any failure. Either way it never goes silent mid-convo.
export async function runConvo(channel, recA, recB, turns,
  { speakVoice = false, clients = new Map(), topic = null, cast = null,
    wakeSleeping = false, vibe = null, speedScale = 1 } = {}) {
  if (running.has(channel.id)) return 0;
  let members = (cast?.length ? cast : [recA, recB]).filter(Boolean);
  if (wakeSleeping) wakeBots(members);
  else members = awakeRecords(members);
  if (members.length < 2) return 0;
  markActivityFor(members, 'banter', 5 * 60_000);
  running.add(channel.id);
  stopRequested.delete(channel.id);
  let done = 0;
  const sendAs = async (rec, text) => {
    const cl = clients.get(rec.id);
    const own = cl ? await channelFor(cl, channel.id, null) : null;
    const sent = own
      ? await own.send(text)
      : await channel.send(`**${rec.label}:** ${text}`);
    noteBotMessage(sent?.id, rec.id, 'convo', {
      channelId: channel.id, speaker: rec.label, text
    });
    budget.record(channel.id);
    lastSpokeAt.set(rec.id, Date.now());
    if (speakVoice && cl) speak(cl, text, rec.pitch);
    done++;
  };
  try {
    if (!config.llm) {
      const exchange = banterExchange(members, { turns, topic, ownerTrends: state.trends ?? [], vibe: vibe ?? cfg(channel.id)?.vibe ?? 'normal' });
      for (const entry of exchange) {
        if (stopRequested.has(channel.id)) break;
        const rec = members.find((m) => m.label === entry.label) ?? members[0];
        const cl = clients.get(rec.id);
        const own = cl ? await channelFor(cl, channel.id, channel) : channel;
        await own.sendTyping?.().catch(() => {});
        await sleep(humanDelay(entry.text, channel.id) / speedScale);
        if (stopRequested.has(channel.id)) break;
        await sendAs(rec, entry.text);
        await paceSleep(channel.id, (600 + Math.random() * 900) / speedScale);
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
        await sleep(humanDelay(text, channel.id));
        await sendAs(cur, text);
        last = text; who = cur.label;
        await paceSleep(channel.id, 500);
      }
    }
  } catch (e) { log.error('convo', e.message); }
  finally {
    running.delete(channel.id);
    stopRequested.delete(channel.id);
  }
  return done;
}


// Send one line as a specific bot (its own client/channel view),
// recording context + budget. Used by games/proactive/revival.
export async function sendAsBot(client, rec, channel, text, kind = 'reply') {
  try {
    const own = await channelFor(client, channel.id, channel);
    if (!own) return null;
    await own.sendTyping?.().catch(() => {});
    await sleep(humanDelay(text, channel.id));
    const sent = await own.send(text);
    budget.record(channel.id);
    noteBotMessage(sent?.id, rec.id, kind, {
      channelId: channel.id, speaker: rec.label, text
    });
    lastSpokeAt.set(rec.id, Date.now());
    return sent;
  } catch (e) { log.warn('sendAsBot', e.message); return null; }
}


// Repeat mode: one elected awake bot echoes a human message with a
// twist; occasionally 2-3 chant it in staggered unison (speed
// setting scales the stagger). All guardrails live in repeat.js;
// budget + cooldowns + claim live here. Only the first handler to
// claim the message runs the decision, so the rate roll is once.
async function maybeRepeat(client, rec, msg, plan) {
  const c = cfg(msg.channelId);
  if (c.repeatEnabled === false || c.interact === false) return false;
  if (!claim(reactCount, `repeat:${msg.id}`, 1)) return false;
  const now = Date.now();
  const pool = filterDutyPool(state, 'repeatDuty',
    awakePool(poolFor(client, rec))
      .filter((e) => e.client?.guilds?.cache?.has(msg.guildId)),
    msg.guildId);
  const budgetRoom = Math.max(0, config.botBudgetPerMin - budget.used(msg.channelId, now));
  const decision = repeatDecision({
    content: msg.content,
    isBot: msg.author.bot,
    commandLike: isCommandLike(msg.content, config.prefix),
    interact: c.interact !== false,
    enabled: c.repeatEnabled !== false,
    rate: c.repeatRate ?? 0.08,
    now,
    lastUserRepeatAt: repeatUserAt.get(msg.author.id) ?? 0,
    lastChannelRepeatAt: repeatChannelAt.get(msg.channelId) ?? 0,
    awakeBots: pool.length,
    budgetRoom
  });
  if (!decision.repeat) return false;

  repeatUserAt.set(msg.author.id, now);
  repeatChannelAt.set(msg.channelId, now);
  pruneMap(repeatUserAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  pruneMap(repeatChannelAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });

  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  const voices = shuffled.slice(0, decision.voices);
  repeatStats.repeats++;
  if (voices.length > 1) repeatStats.unisons++;
  for (const [i, entry] of voices.entries()) {
    if (!budget.allow(msg.channelId, Date.now())) break;
    if (i > 0) await paceSleep(msg.channelId, 500 + Math.random() * 700);
    const channel = await channelFor(entry.client, msg.channelId, msg.channel);
    if (!channel) continue;
    await channel.sendTyping?.().catch(() => {});
    await paceSleep(msg.channelId, 350 + Math.random() * 600);
    const sent = await channel.send(decision.text).catch(() => null);
    if (!sent) continue;
    budget.record(msg.channelId);
    noteBotMessage(sent.id, entry.id, 'repeat', {
      channelId: msg.channelId, speaker: entry.rec.label, text: decision.text
    });
    lastSpokeAt.set(entry.id, Date.now());
  }
  return true;
}

// Welcome squad runtime. Member-join events arrive from mother and
// from every army bot with GuildMembers; the batcher dedupes by
// user and collects joins for a few seconds so a raid gets one
// group welcome. Lead greeter names them + asks a hook; side bots
// react or add a short line. Sleeping bots sit out.
export async function handleMemberJoin(member, sourceClient = null) {
  if (!member?.guild || !member.user || member.user.bot) return false;
  const guildId = member.guild.id;
  const welcomeCfg = normalizeWelcomeConfig(guildCfg(guildId).welcome);
  if (!welcomeCfg.enabled) return false;
  const now = Date.now();
  const rejoin = rejoinDecision({
    lastWelcomedAt: welcomedAt.get(`${guildId}:${member.user.id}`) ?? 0, now
  });
  if (!rejoin.welcome) return false;
  const { flushInMs } = welcomeBatcher.add(guildId, {
    id: member.user.id,
    name: member.displayName ?? member.user.username,
    mention: `<@${member.user.id}>`,
    welcomeBack: rejoin.welcomeBack,
    guildName: member.guild.name,
    systemChannelId: member.guild.systemChannelId ?? null,
    sourceClient
  }, now);
  if (!welcomeTimers.has(guildId)) {
    const timer = setTimeout(() => {
      welcomeTimers.delete(guildId);
      flushWelcome(guildId).catch((e) => log.warn('welcome', e.message));
    }, flushInMs);
    timer.unref?.();
    welcomeTimers.set(guildId, timer);
  }
  return true;
}

async function flushWelcome(guildId) {
  const batch = welcomeBatcher.take(guildId, Date.now());
  if (!batch?.length) {
    // Cooldown pushed the flush out; reschedule for the remainder.
    if (welcomeBatcher.pendingCount(guildId)) {
      const wait = Math.max(1000,
        welcomeBatcher.cooldownUntil(guildId) - Date.now());
      const timer = setTimeout(() => {
        welcomeTimers.delete(guildId);
        flushWelcome(guildId).catch((e) => log.warn('welcome', e.message));
      }, wait);
      timer.unref?.();
      welcomeTimers.set(guildId, timer);
    }
    return false;
  }
  const welcomeCfg = normalizeWelcomeConfig(guildCfg(guildId).welcome);
  if (!welcomeCfg.enabled) return false;
  const pool = filterDutyPool(state, 'welcomeDuty',
    awakePool(responderPool?.() ?? [])
      .filter((e) => e.client?.guilds?.cache?.has(guildId)),
    guildId);
  if (!pool.length) return false;

  const channelId = welcomeCfg.channelId ?? batch[0].systemChannelId;
  let channel = null;
  if (channelId) {
    for (const entry of pool) {
      channel = await channelFor(entry.client, channelId, null);
      if (channel?.isTextBased?.()) break;
      channel = null;
    }
  }
  if (!channel) {
    welcomeStats.noChannel++;
    log.warn(`welcome: no welcome channel in guild ${guildId} — set one with !welcome #channel`);
    return false;
  }
  if (cfg(channel.id).interact === false && !welcomeCfg.channelId) return false;
  if (!budget.allow(channel.id, Date.now())) return false;

  const { lead, side } = electGreeters(pool, {
    lastLeadId: welcomeStats.lastLeadId
  });
  if (!lead) return false;
  const trends = state.trends ?? [];
  const message = welcomeMessage(batch, {
    server: batch[0].guildName ?? 'the server',
    welcomeBack: batch.length === 1 && batch[0].welcomeBack,
    trend: trends.length ? trends[Math.floor(Math.random() * trends.length)] : null
  });
  if (!message) return false;

  const sent = await sendAsBot(lead.client, lead.rec, channel, message.text, 'welcome');
  if (!sent) return false;
  welcomeStats.welcomed += batch.length;
  welcomeStats.batches++;
  welcomeStats.lastAt = Date.now();
  welcomeStats.lastLeadId = lead.id;
  for (const joiner of batch) {
    welcomedAt.set(`${guildId}:${joiner.id}`, Date.now());
  }
  pruneMap(welcomedAt, { maxAgeMs: 30 * 24 * 60 * 60_000, maxSize: 2000 });

  // Side bots: one reacts, one may add a short line (budget-checked).
  for (const [i, entry] of side.entries()) {
    const own = await channelFor(entry.client, channel.id, null);
    if (!own) continue;
    if (i === 0 || Math.random() < 0.5) {
      const target = await own.messages?.fetch?.(sent.id).catch(() => null);
      await target?.react?.(welcomeReaction()).catch(() => {});
    }
    if (i === 0 && Math.random() < 0.6
      && budget.allow(channel.id, Date.now())) {
      await paceSleep(channel.id, 800 + Math.random() * 1200);
      await sendAsBot(entry.client, entry.rec, channel,
        welcomeSideLine(), 'welcome');
    }
  }
  return true;
}

// !welcome test: preview in the current channel, naming the owner,
// without touching cooldowns or the welcomed ledger.
export async function previewWelcome(channel, { name, mention, guildName }) {
  const pool = awakePool(responderPool?.() ?? [])
    .filter((e) => !channel.guildId
      || e.client?.guilds?.cache?.has(channel.guildId));
  if (!pool.length) return null;
  const { lead, side } = electGreeters(pool, {
    lastLeadId: welcomeStats.lastLeadId
  });
  const message = welcomeMessage(
    [{ id: 'preview', name, mention }],
    { server: guildName ?? 'the server' });
  const sent = await sendAsBot(lead.client, lead.rec, channel,
    `(test) ${message.text}`, 'welcome');
  if (sent && side[0]) {
    const own = await channelFor(side[0].client, channel.id, null);
    const target = await own?.messages?.fetch?.(sent.id).catch(() => null);
    await target?.react?.(welcomeReaction()).catch(() => {});
  }
  return lead.rec.label;
}

export const welcomeStatsSnapshot = () => ({ ...welcomeStats });
export const repeatStatsSnapshot = () => ({ ...repeatStats });

const entryFor = (pool, label) =>
  pool.find((e) => String(e.label).toLowerCase() === String(label).toLowerCase());

async function sendGameLines(pool, channel, lines) {
  for (const entry of lines) {
    if (!budget.allow(channel.id, Date.now())) break;
    const found = entryFor(pool, entry.label) ?? pool[0];
    if (!found) break;
    await sendAsBot(found.client, found.rec, channel, entry.text, 'game');
    await paceSleep(channel.id, 500 + Math.random() * 900);
  }
}

// Games (phase 3/4): WYR, debate, roast battle, story, rate, poll.
// Anyone starts them by wake word; cooldown + budget in planFor.
async function runGame(client, rec, msg, plan) {
  const pool = plan.pool ?? poolFor(client, rec);
  const cast = pool.map((e) => e.rec);
  const channel = msg.channel;
  const { game, topic, options } = plan.game;
  gamesRunning.set(msg.channelId, { game, at: Date.now() });
  markActivityFor(cast, 'game', 5 * 60_000);
  try {
    if (game === 'wyr') {
      const { lines } = wouldYouRather(cast, { topic });
      await sendGameLines(pool, channel, lines);
    } else if (game === 'debate') {
      const debateTopic = topic || nicheDebateTopic(rec);
      const { lines, sides } = debateLines(cast.slice(0, 3), debateTopic,
        { botSocial: state.botSocial, turns: 6 });
      await sendGameLines(pool, channel, lines);
      // Debates nudge opinions slightly; consistency mostly holds.
      for (const side of sides) {
        shiftOpinion(state.botSocial, side.bot, debateTopic,
          side.side === 'for' ? 0.04 : -0.04);
      }
      saveState();
    } else if (game === 'roast') {
      await sendGameLines(pool, channel, roastBattle(cast.slice(0, 3), { turns: 6, vibe: plan.vibe ?? 'normal' }));
      // Escalation path: invite a volunteer into full pack mode.
      if (Math.random() < 0.4 && budget.allow(channel.id, Date.now())) {
        await sendAsBot(client, rec, channel,
          'chat, who brave enough for the full pack? say jarvis pack me', 'game');
      }
    } else if (game === 'rate') {
      await sendGameLines(pool, channel,
        rateThing(cast, topic, { botSocial: state.botSocial }));
      saveState();
    } else if (game === 'poll') {
      const { opener, votes } = pollLines(cast, options);
      const sent = await sendAsBot(client, rec, channel, opener.text, 'game');
      if (sent) {
        await sent.react('1️⃣').catch(() => {});
        await sent.react('2️⃣').catch(() => {});
      }
      await paceSleep(channel.id, 4000 + Math.random() * 4000);
      await sendGameLines(pool, channel, votes);
    } else if (game === 'story') {
      const opener = storyOpener(cast, { topic });
      await sendGameLines(pool, channel, [opener]);
      const second = cast[1] ?? cast[0];
      const entry = entryFor(pool, second.label) ?? pool[0];
      await sendAsBot(entry.client, entry.rec, channel,
        nextStoryLine(second, { cast }), 'game');
      // Stay open: humans add lines, bots continue (see onMessage).
      setTimeout(() => {
        if (gamesRunning.get(msg.channelId)?.game === 'story') {
          gamesRunning.delete(msg.channelId);
        }
      }, 5 * 60_000).unref?.();
      return; // story stays registered until timeout/quiet
    }
  } catch (e) {
    log.warn('game', e.message);
  } finally {
    if (game !== 'story') gamesRunning.delete(msg.channelId);
  }
}

// Proactive layer (phase 4) + greetings (phase 2) for messages the
// decision table ignored: welcome-backs, link/image/caps/long
// reactions, and delayed answers to questions asked to the room.
async function maybeProactive(client, rec, msg, plan) {
  const c = cfg(msg.channelId);
  if (c.interact === false) return false;
  const now = Date.now();
  const scale = vibeScale(plan.vibe ?? c.vibe);
  const vibeNow = channelVibe(contextStore.recent(msg.channelId, 30), now);
  const backoff = backoffScale(vibeNow.humanRate);

  // Delayed room-question answer: arm once, answer only if no human did.
  if (plan.content?.questionToRoom && !pendingRoomQuestions.has(msg.id)) {
    pendingRoomQuestions.add(msg.id);
    const askedAt = now;
    const channelId = msg.channelId;
    setTimeout(async () => {
      pendingRoomQuestions.delete(msg.id);
      const answered = contextStore.recent(channelId, 30)
        .some((m) => !m.bot && m.at > askedAt + 1000);
      const decision = delayedAnswerDecision({
        askedAt, now: Date.now(),
        waitMs: config.roomQuestionWaitMs, humanAnswered: answered
      });
      if (!decision.answer || cfg(channelId).interact === false) return;
      if (!budget.allow(channelId, Date.now())) return;
      const pool = awakePool(poolFor(client, rec));
      const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
      if (!entry) return;
      const text = voiceFor(entry.rec).reply(msg.content, {});
      await sendAsBot(entry.client, entry.rec, msg.channel, text, 'proactive');
    }, config.roomQuestionWaitMs).unref?.();
    return true;
  }

  if (!budget.allow(msg.channelId, now)) return false;
  if (!claim(reactCount, `proactive:${msg.id}`, 1)) return false;

  let category = null;
  let chance = 0;
  if (plan.greet === 'returning') { category = 'welcomeBack'; chance = 0.9; }
  else if (plan.greet === 'new') { category = 'newPerson'; chance = 0.9; }
  else if (plan.greet === 'first-today') { category = 'greeting'; chance = 0.8; }
  else if (plan.content?.hasImage) { category = 'imageReact'; chance = 0.35; }
  else if (plan.content?.linkType) { category = 'linkReact'; chance = 0.3; }
  else if (plan.content?.caps) { category = 'capsReact'; chance = 0.4; }
  else if (plan.content?.long) { category = 'longReact'; chance = 0.3; }
  if (!category) return false;
  if (Math.random() >= chance * scale.chime * backoff) return false;

  const pool = awakePool(poolFor(client, rec));
  const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
  if (!entry) return false;
  const name = plan.speakerName;
  let text = voiceFor(entry.rec).line(category, {
    topic: plan.topic, topicChance: 0.25
  });
  if (plan.greet && name && Math.random() < 0.6) text = `${name}, ${text}`;
  await sendAsBot(entry.client, entry.rec, msg.channel, text, 'proactive');
  return true;
}

// Dead-chat revival (phase 4), driven by autopilot ticks: a channel
// that had people today but went quiet gets a topic drop sometimes,
// capped per day, never on a fixed schedule.
export async function revivalTick(mother) {
  if (!mother) return 0;
  const automation = normalizeAutomation(state.automation);
  if (!automation.revival) return 0;
  if (!automationAllows(state, { timeZone: config.sleepTz })) return 0;
  const now = Date.now();
  const today = new Date(now).toDateString();
  let revived = 0;
  for (const channelId of [...contextStoreChannels()]) {
    const c = cfg(channelId);
    if (c.interact === false || c.autoChat === false || c.revival === false) continue;
    const lastHuman = contextStore.lastHumanAt(channelId);
    if (!lastHuman) continue;
    const record = revivals.get(channelId);
    const count = record?.day === today ? record.count : 0;
    const decision = deadChatDecision({
      lastHumanAt: lastHuman,
      lastBotAt: lastBotSpokeIn(channelId),
      now,
      quietMs: config.deadChatQuietMs,
      revivalsToday: count,
      capPerDay: config.deadChatCapPerDay,
      hadActivityToday: new Date(lastHuman).toDateString() === today,
      chance: Math.min(1, 0.7 * vibeScale(c.vibe).revive * (c.banterScale ?? 1))
    });
    if (!decision.revive) continue;
    if (!budget.allow(channelId, now)) continue;
    const channel = mother.channels.cache.get(channelId);
    if (!channel?.guildId || !channel.isTextBased?.()) continue;
    const pool = awakePool(responderPool?.() ?? [])
      .filter((e) => e.rec && e.client?.guilds?.cache?.has(channel.guildId));
    if (!pool.length) continue;
    const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
    const topic = contextStore.currentTopic(channelId, now);
    const text = voiceFor(entry.rec).line('deadChat', {
      topic, topicChance: topic ? 0.4 : 0
    });
    revivals.set(channelId, { day: today, count: count + 1 });
    await sendAsBot(entry.client, entry.rec, channel, text, 'proactive');
    revived++;
  }
  return revived;
}

function contextStoreChannels() {
  // Channels the context store knows about, via recent activity map.
  return humanActivity.keys();
}
function lastBotSpokeIn(channelId) {
  let latest = 0;
  for (const m of contextStore.recent(channelId, 30)) {
    if (m.bot && m.at > latest) latest = m.at;
  }
  return latest;
}

// VC awareness in text (phase 4): occasional line when people join
// VC. Hard rate limit per guild; mother calls this on voice updates.
export async function noteVoiceEvent({ guildId, userName, joined, channel }) {
  if (!joined || !guildId || !channel) return false;
  const now = Date.now();
  if (now < (vcEventNextAt.get(guildId) ?? 0)) return false;
  if (Math.random() >= 0.25) return false;
  const c = cfg(channel.id);
  if (c.interact === false) return false;
  if (!budget.allow(channel.id, now)) return false;
  const pool = awakePool(responderPool?.() ?? [])
    .filter((e) => e.rec && e.client?.guilds?.cache?.has(guildId));
  if (!pool.length) return false;
  vcEventNextAt.set(guildId, now + 5 * 60_000);
  const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
  const text = voiceFor(entry.rec).line('vcReact');
  await sendAsBot(entry.client, entry.rec, channel,
    userName && Math.random() < 0.5 ? `${userName} in vc, ${text}` : text,
    'proactive');
  return true;
}

export async function reactAll(msg, clients, emoji, count = 6) {
  const awake = [...clients.values()]
    .filter((b) => !b.jarvis?.id || !isAsleep(b.jarvis.id));
  const picked = awake.sort(() => Math.random() - 0.5).slice(0, count);
  let n = 0;
  for (const b of picked) {
    await b.rest
      .put(`/channels/${msg.channelId}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}/@me`)
      .then(() => n++).catch(() => {});
    await paceSleep(msg.channelId, 140);
  }
  return n;
}

export function resetChannelMemory() {
  sessions.clear(); reactCount.clear();
  plans.clear(); partner.clear(); userCooldown.clear();
  ambientNextAt.clear(); botMessages.clear(); lastSpokeAt.clear();
  humanActivity.clear(); chimeNextAt.clear(); botChainNextAt.clear();
  contextStore.clear(); threads.clear(); budget.clear();
  userHits.clear(); gamesRunning.clear(); gameCooldownUntil.clear();
  pendingRoomQuestions.clear(); revivals.clear(); vcEventNextAt.clear();
  repeatUserAt.clear(); repeatChannelAt.clear();
}
