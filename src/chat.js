import { banterAllowed, cfg, flushState, guildCfg, saveState, state } from './state.js';
import { banterExchange, extractTopic, voiceFor } from './lines.js';
import { analyzeDiscourse } from './discourse.js';
import {
  adaptiveCooldownMs, backoffScale, channelVibe, contentKind,
  createBudget, createContextStore, createThreadTracker,
  deadChatDecision, delayedAnswerDecision, deliveryPlan,
  readSentiment, vibeScale
} from './human.js';
import {
  callbackFor, createMoodTracker, greetDecision,
  opinionFor, opinionLabel, peopleCount, personSnippet, recordPerson,
  shiftOpinion
} from './social.js';
import {
  debateLines, nextStoryLine, parseGameTrigger, pollLines,
  rateThing, roastBattle, storyOpener, wouldYouRather
} from './games.js';
import { join as voiceJoin, leave as voiceLeave, speak } from './voice.js';
import { isBlacklisted } from './channels.js';
import { adoptExternalTemp, externalTemps } from './jtc.js';
import {
  createPingLimiter, discordConceptReply, executeDiscordAction,
  parseDiscordAction
} from './discord-actions.js';
import {
  createSpeechLock, spokenText, voiceProfileFor
} from './voice-profile.js';
import { nicheDebateTopic } from './trends.js';
import { createPackCooldown, createPackSession, parsePackTrigger } from './pack.js';
import {
  callEngine, forgetBrainUser, maySpeak, motherDriveDecision, thinkWithMeta
} from './brain.js';
import { store } from './store.js';
import { personalityFor, styleLine } from './personality.js';
import {
  effectivePersonality, ensureV3State, forgetEverywhere,
  recordBotExperience, recordCastInteraction, recordHumanProgress,
  syncPersonalityDrift, systemEnabled, textGate, voiceGate
} from './v3.js';
import {
  absenceLine, approvedSlang, channelCallback, defendChance,
  familiarityFor, goalFor, maybeSlangInsert, moodEffects,
  moodFor as advancedMoodFor, noteChatActivity, noteDeadChat,
  observeSlang, recordChannelMemory, recordFamiliarity,
  recordGoalProgress, recordPersonSentiment,
  setMood, summaryFor as channelMemorySummaryFor
} from './advanced.js';
import {
  analyzeThread, assignRoles, challengeLine, concedeLine,
  converseStats, dropItDecision, entryDecision, entryLine,
  escalateDecision, followUpDue, rebuttalLine, recordPoint,
  startOrJoinDebate, syncFollowUps
} from './converse.js';
import {
  activityRhythm, batteryEffects, createBattery, drainBattery,
  editPlan, readDelayMs, reactThenReply, recoverBattery,
  typoPlan, typingPlan
} from './realism.js';
import {
  callbackLine as loreCallbackLine, channelLoreSummary,
  debateSummary, ensureStory, recordLore, recordStoryBeat
} from './lore.js';
import {
  leaderboard, onboardingStep, profileCard
} from './progression.js';
import {
  closeOpenLoop, engineStats, ensureEngineState,
  learningWeight, perceiveMessage, recordEngineOutcome, recordOpenLoop,
  resumeOpenLoop, retentionDecision, updateDialogueState
} from './engine.js';
import { config, log } from './core.js';
import { claimSlot, messageView, pruneMap } from './util.js';
import { sanitizeBotOutput } from './safety.js';
import { logEvent } from './logging.js';
import { directedScore } from './directed.js';
import { botAllowedInGuild } from './mybot.js';
import { forgetPerson, recordInteraction } from './people-memory.js';
import {
  getOrCreateThread, noteBotTurn, noteUserTurn, resolveShortReply
} from './thread-state.js';
import { effectiveSpeed, scaleDelay } from './speed.js';
import {
  AMBIENT_COOLDOWN_MAX_MS, AMBIENT_COOLDOWN_MIN_MS, CONTINUITY_MS,
  USER_COOLDOWN_MS, continuityDecision, continuitySignals, decideInteraction,
  electResponder,
  isAmbientWorthy,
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
import { repeatDecision, resolveRepeatMode } from './repeat.js';
import {
  actingLeader, automationAllows, dutyGroup, filterDutyPool,
  normalizeAutomation, orderByLeader
} from './config.js';
import { recordMemoryLong } from './memory-long.js';
import { botChainChance } from './conversation-pacing.js';
import {
  ackClose, appendPlanLine, beginStep, completeSession, getSession,
  markSent, nextLine, snapshotConvo, snapshotDebate, snapshotGame,
  snapshotPack
} from './recovery.js';
import {
  noteAlertSendFailure, noteAlertSendSuccess
} from './alert-sink.js';
import { shouldBypassSchedule } from './schedule.js';
import { bumpUserStat, userControlsFor } from './ragebait.js';
import { qualityGate, reasonTurn } from './reasoning.js';
import { isTakeoverPaused, takeovers } from './takeover.js';
import {
  accessPayload, accessRuntime, accessText, fetchOwnerProfile,
  isAccessAsk
} from './access.js';
import { guildApproved, whitelistStatus } from './whitelist.js';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder
} from 'discord.js';
import * as discordBuilders from 'discord.js';

const ACCESS_BUILDERS = {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ContainerBuilder: discordBuilders.ContainerBuilder,
  TextDisplayBuilder: discordBuilders.TextDisplayBuilder,
  MediaGalleryBuilder: discordBuilders.MediaGalleryBuilder,
  MediaGalleryItemBuilder: discordBuilders.MediaGalleryItemBuilder,
  MessageFlags: discordBuilders.MessageFlags
};
// One access embed per channel per minute — helpful, not spammy.
const accessEmbedAt = new Map();

// --- send-boundary delimiter + light-touch (greeting) guards --------
// `|||` is an internal split marker (brain parts, absence/callback
// prepends). It must NEVER reach Discord: every send path in this
// file funnels through splitSendParts/stripSendDelimiter at the
// final boundary (sendAsBot, line(), direct sends, labelled convo
// fallback, TTS text), splitting into separate messages when the
// budget allows and merging to plain spaces when it does not.
export function splitSendParts(text, maxParts = 3) {
  const parts = String(text ?? '').split(/\|{3,}/)
    .map((p) => p.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean);
  if (parts.length <= maxParts) return parts;
  return [...parts.slice(0, maxParts - 1),
    parts.slice(maxParts - 1).join(' ')];
}
export const stripSendDelimiter = (text) =>
  splitSendParts(text, Number.MAX_SAFE_INTEGER).join(' ');

// Greetings / name-calls / one-word / smalltalk are light-touch:
// only the addressed bot answers, briefly. Unaddressed bots never
// pile on (no ambient, chime, converse entry, bot-chain, repeat,
// announcement, or banter right after), because humans do not all
// answer a greeting. A real question/topic is not light-touch.
const LIGHT_TOKENS = new Set((
  'hi hey hello yo sup hiya heyy hii yoo gm gn morning afternoon ' +
  'evening night good whats what up wsp wsg how are you u doing ' +
  'hru wyd there everyone everybody anybody anyone someone chat ' +
  'guys all lol lmao lmfao haha hahaha dead fr frfr real ok okay ' +
  'k kk yeah yea yep yup nah nope no yes thanks thank ty thx np ' +
  'bye goodbye see ya later same true facts mood valid crazy wild ' +
  'damn bruh bro dude man pls please sorry mb my bad wait hold on ' +
  'actually btw tho though just like honestly tbh idk idc ikr ong ' +
  'smh wow oh oof rip gg wp nice cool awesome great fine alright ' +
  'aight bet word period exactly literally basically ' +
  'this that it its is are was were be been the a an and or but if ' +
  'then so as at by for with about into to from in on of i me my ' +
  'we our they them their he she him her his can could do does ' +
  'did have has had will would should when where why who which '
).split(/\s+/));
const GREETING_TOKENS = new Set([
  'hi', 'hey', 'hello', 'yo', 'sup', 'hiya', 'heyy', 'hii', 'yoo',
  'gm', 'gn', 'morning', 'afternoon', 'evening', 'wsp', 'wsg'
]);
const lightTokens = (text) => String(text ?? '')
  .replace(/<@[!&]?\d+>|<#\d+>/g, ' ')
  .toLowerCase().replace(/['’]/g, '')
  .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
  .split(/\s+/).filter(Boolean);

// Remove addressed bot names (phrases) so "hey zo" / "zo jo hi"
// classify on what was actually said to them.
function withoutNames(tokens, names = []) {
  let out = [...tokens];
  const phrases = (names ?? [])
    .map((n) => lightTokens(n)).filter((p) => p.length)
    .sort((a, b) => b.length - a.length);
  for (const phrase of phrases) {
    const kept = [];
    for (let i = 0; i < out.length;) {
      if (phrase.every((t, k) => out[i + k] === t)) { i += phrase.length; continue; }
      kept.push(out[i++]);
    }
    out = kept;
  }
  return out;
}

export function isLightTouchText(text, names = []) {
  const tokens = withoutNames(lightTokens(text), names);
  if (!tokens.length) return true; // pure name-call
  if (tokens.length === 1) return true; // one-word
  if (tokens.length <= 6 && tokens.every((t) => LIGHT_TOKENS.has(t))) {
    return true;
  }
  // Name + greeting with at most one extra word ("hey zo", "hi jo",
  // "yo cash whats good" is all-light above).
  if (GREETING_TOKENS.has(tokens[0]) && tokens.length <= 3
    && tokens.slice(1).filter((t) => !LIGHT_TOKENS.has(t)).length <= 1) {
    return true;
  }
  return false;
}

// A real topic/question worth more than one bot: not light-touch,
// and either an actual question or >=3 content words. Function-word
// fragments ("what is this", "zo jo ranked") do not qualify.
export function hasRealTopic(text, names = []) {
  if (isLightTouchText(text, names)) return false;
  const tokens = withoutNames(lightTokens(text), names);
  const content = tokens.filter((t) => !LIGHT_TOKENS.has(t) && t.length >= 3);
  return isQuestion(text) ? content.length >= 1 : content.length >= 3;
}

// Greeting replies stay short and human: first split part, capped
// at a word boundary, no ellipsis, no second message.
export function shortenLightReply(text, maxChars = 70) {
  const first = splitSendParts(text)[0] ?? '';
  if (first.length <= maxChars) return first;
  const cut = first.slice(0, maxChars);
  const at = cut.lastIndexOf(' ');
  return (at > 20 ? cut.slice(0, at) : cut)
    .replace(/[\s,;:—–-]+$/, '').trim();
}

// Absence/callback prepend: never on a greeting or an already-short
// reply, and never when it would make the whole thing long. Returns
// the reply unchanged when the prepend is skipped; the internal
// delimiter is split at the send boundary, never sent raw.
export function prependCallbackLine(prefix, reply, { lightTouch = false } = {}) {
  const cleanPrefix = stripSendDelimiter(prefix);
  const cleanReply = String(reply ?? '');
  if (!cleanPrefix || lightTouch) return cleanReply;
  const replyText = stripSendDelimiter(cleanReply);
  if (replyText.length <= 40 || replyText.split(/\s+/).filter(Boolean).length <= 6) {
    return cleanReply;
  }
  if (cleanPrefix.length + replyText.length > 180) return cleanReply;
  return `${cleanPrefix} ||| ${cleanReply}`;
}

// One bot answered a greeting here recently: everyone else backs
// off instead of joining the exchange.
const greetingAnsweredAt = new Map(); // channelId -> {at, botId}
export const GREETING_BACKOFF_MS = 90_000;
export function greetingRecentlyAnswered(channelId, now = Date.now()) {
  if (!channelId) return false;
  const hit = greetingAnsweredAt.get(channelId);
  return Boolean(hit && now - hit.at < GREETING_BACKOFF_MS);
}
function noteGreetingAnswered(channelId, botId = null) {
  if (!channelId) return;
  greetingAnsweredAt.delete(channelId);
  greetingAnsweredAt.set(channelId, { at: Date.now(), botId });
  pruneMap(greetingAnsweredAt, { maxAgeMs: GREETING_BACKOFF_MS * 4, maxSize: 500 });
}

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
const partner = new Map(); // `${channelId}:${userId}` -> { botId, at, turns }
const userCooldown = new Map(); // userId -> timestamp of last direct reply
const ambientNextAt = new Map(); // channelId -> earliest next ambient reply
const botMessages = new Map(); // msgId -> { botId, at, kind }
const humanActivity = new Map(); // channelId -> { at, text }
const chimeNextAt = new Map(); // channelId -> earliest next chime-in
const botChainNextAt = new Map(); // channelId -> earliest bot-to-bot reply

// --- mother-driven treatment: exactly-once claim + wake diagnostics --
// Mother has MessageContent; limited army bots see empty guild
// content. Whichever handler (mother or a full army bot) claims a
// human message first drives its plan/treatment exactly once, and
// the elected/named bot sends through ITS OWN client/channel. Every
// other handler stands down; limited/empty army handlers defer
// without planning, so they can never poison the shared plan cache
// with an empty-content "ignore" (the live "hey zo" failure).
const treatmentClaims = new Map(); // msgId -> { source, at }
const TREATMENT_CLAIM_TTL_MS = 10 * 60_000;
const TREATMENT_CLAIM_MAX = 1000;

// Synchronous check-and-set: callers must claim before any await so
// concurrent mother/army handlers cannot both win. Returns true for
// the one driver, false for everyone else.
export function claimMessageForTreatment(msgId, source, now = Date.now()) {
  if (!msgId) return true; // unkeyable message: drive, nothing to dedupe
  pruneMap(treatmentClaims, {
    maxAgeMs: TREATMENT_CLAIM_TTL_MS, maxSize: TREATMENT_CLAIM_MAX, now
  });
  if (treatmentClaims.has(msgId)) return false;
  treatmentClaims.set(msgId, { source, at: now });
  pruneMap(treatmentClaims, { maxSize: TREATMENT_CLAIM_MAX, now });
  return true;
}
export const treatmentClaimedBy = (msgId) =>
  treatmentClaims.get(msgId)?.source ?? null;

// Would this army handler defer to mother for this message? Pure
// routing table lives in brain.js (motherDriveDecision) so tests can
// simulate limited-army + mother without importing chat/voice.
export function shouldArmyDeferToMother({
  rec = null, msg = null, mentionedSelf = false, replyToArmyBot = false
} = {}) {
  const fresh = rec?.id ? store.byId(rec.id) : null;
  return motherDriveDecision({
    source: 'army',
    isDM: !msg?.guildId,
    authorBot: Boolean(msg?.author?.bot),
    content: msg?.content ?? '',
    limited: Boolean(fresh?.limited ?? rec?.limited),
    mentionedSelf, replyToArmyBot,
    isOwner: msg?.author?.id === config.ownerId,
    prefix: config.prefix
  }).action === 'defer';
}

// Bounded wake-decision history for !whynot / !doctor: the last 20
// human guild messages as each handler decided them, including
// defer/stand-down records. lastWakeDecision() skips defer and
// stand-down entries so a limited bot deferring AFTER mother already
// answered never overwrites the decision that explains the reply.
const WAKE_HISTORY_MAX = 20;
const wakeHistory = [];
const WAKE_STANDDOWN_ACTIONS = new Set(['defer', 'stand-down', 'deduped']);

const sanitizeWakeParse = (wake) => (wake ? {
  kind: wake.kind ?? null, label: wake.label ?? null,
  botId: wake.botId ?? wake.id ?? null,
  phrase: wake.phrase ?? wake.wakeName ?? null,
  text: wake.text ?? ''
} : null);
const sanitizeNameCalls = (calls) => (calls ?? []).map((c) => ({
  kind: c.kind ?? null, label: c.label ?? null,
  botId: c.botId ?? c.id ?? null,
  phrase: c.phrase ?? c.wakeName ?? null,
  text: c.text ?? ''
}));

function recordWakeDecision(entry) {
  const record = {
    at: Date.now(), msgId: null, guildId: null, channelId: null,
    authorId: null, authorName: null, isOwner: false,
    contentPreview: '', source: 'army', handlerBotLabel: null,
    limited: false, parseWake: null, parseNameCalls: [],
    action: 'ignore', reason: 'no-trigger',
    targetBotId: null, targetLabel: null,
    interact: null, allowlisted: null, asleep: null,
    cooldownReady: null, budgetRoom: null,
    sent: null, error: null,
    ...entry
  };
  // Aliases commands.js reads (!whynot/!doctor flag + parse lines).
  record.wake = record.parseWake;
  record.nameCalls = record.parseNameCalls;
  record.allowlist = record.allowlisted;
  record.cooldown = record.cooldownReady;
  record.budget = record.budgetRoom;
  wakeHistory.push(record);
  while (wakeHistory.length > WAKE_HISTORY_MAX) wakeHistory.shift();
  // Direct wake/name decisions always log at info — a named bot
  // missing is exactly the failure that must be visible live.
  // Ambient ignores stay at debug so busy channels don't spam.
  const direct = Boolean(record.parseWake)
    || record.parseNameCalls.length > 0
    || ['wake', 'wake-label', 'mention', 'reply-to'].includes(record.reason);
  const line = `wake ${record.source}`
    + `${record.handlerBotLabel ? `/${record.handlerBotLabel}` : ''}`
    + ` "${record.contentPreview}" -> ${record.action} (${record.reason})`
    + `${record.targetLabel ? ` target ${record.targetLabel}` : ''}`
    + ` interact=${record.interact} allowlisted=${record.allowlisted}`
    + ` asleep=${record.asleep} cooldownReady=${record.cooldownReady}`
    + ` budgetRoom=${record.budgetRoom} limited=${record.limited}`;
  if (!WAKE_STANDDOWN_ACTIONS.has(record.action)
    && (direct || record.action !== 'ignore')) log.info(line);
  else log.debug(line);
  return record;
}

function finalizeWakeDecision(record, { sent = null, error = null } = {}) {
  if (!record) return;
  if (sent !== null) record.sent = Boolean(sent);
  if (error) {
    record.error = String(error?.message ?? error);
    log.warn(`wake ${record.source} "${record.contentPreview}"`
      + ` -> ${record.action} (${record.reason})`
      + `${record.targetLabel ? ` target ${record.targetLabel}` : ''}`
      + ` sent=${record.sent} error=${record.error}`);
  }
}

export function wakeDecisionHistory() {
  return wakeHistory.map((r) => ({
    ...r, parseNameCalls: [...r.parseNameCalls], nameCalls: [...r.nameCalls]
  }));
}

export function lastWakeDecision() {
  for (let i = wakeHistory.length - 1; i >= 0; i--) {
    if (!WAKE_STANDDOWN_ACTIONS.has(wakeHistory[i].action)) {
      const r = wakeHistory[i];
      return {
        ...r, parseNameCalls: [...r.parseNameCalls],
        nameCalls: [...r.nameCalls]
      };
    }
  }
  const r = wakeHistory[wakeHistory.length - 1] ?? null;
  return r ? { ...r, parseNameCalls: [...r.parseNameCalls], nameCalls: [...r.nameCalls] } : null;
}

// Dry lines for !whynot: what the last human guild message did and
// every gate that decided it. Array of strings.
export function explainLastWake() {
  const d = lastWakeDecision();
  if (!d) {
    return ['no wake decision recorded yet — say "hey <bot name>" in a'
      + ' server channel, then ask again'];
  }
  const calls = d.parseNameCalls.length
    ? d.parseNameCalls.map((c) => `${c.label ?? c.kind}`
      + `${c.phrase ? ` ("${c.phrase}")` : ''}`).join(', ')
    : 'none';
  const wake = d.parseWake
    ? `${d.parseWake.kind}${d.parseWake.label ? ` -> ${d.parseWake.label}` : ''}`
      + `${d.parseWake.phrase ? ` ("${d.parseWake.phrase}")` : ''}`
    : 'none';
  const lines = [
    `last: "${d.contentPreview || '(no content seen)'}"`
      + ` from ${d.authorName ?? d.authorId ?? '?'}${d.isOwner ? ' (owner)' : ''}`
      + ` via ${d.source}${d.handlerBotLabel ? `/${d.handlerBotLabel}` : ''}`
      + `${d.limited ? ' (limited: no Message Content)' : ''}`,
    `parse: wake ${wake} · name calls ${calls}`,
    `decision: ${d.action} (${d.reason})`
      + ` · target ${d.targetLabel ?? d.targetBotId ?? 'none'}`
      + ` · sent ${d.sent === null ? 'pending' : d.sent ? 'yes' : 'no'}`
      + `${d.error ? ` · error ${d.error}` : ''}`,
    `gates: interact ${d.interact} · allowlisted ${d.allowlisted}`
      + ` · asleep ${d.asleep} · cooldownReady ${d.cooldownReady}`
      + ` · budgetRoom ${d.budgetRoom}`
  ];
  if (d.continuity) {
    const c = d.continuity;
    const s = c.signals ?? {};
    const sig = [
      s.question && 'question', s.secondPerson && 'second-person',
      s.continuationWord && 'continuation-word',
      s.answeringBotQuestion && 'answering-bot-question',
      s.shortFollowUp && 'short', s.sameTopic && 'same-topic',
      s.pronounReference && 'pronoun-ref',
      s.thirdPersonBot && 'third-person-bot',
      s.vocativeHuman && 'vocative-human'
    ].filter(Boolean).join(', ') || 'none';
    lines.push(`continuity: ${c.state} (${c.reason})`
      + ` · p=${(c.probability ?? 0).toFixed(2)}`
      + ` · age ${Math.round((c.ageMs ?? 0) / 1000)}s`
      + ` · topic ${s.topicKind ?? c.topicKind ?? 'none'}`
      + `${s.previousTopic ? ` ${s.previousTopic} ->` : ''}`
      + `${s.topic ? ` ${s.topic}` : ''}`
      + ` · signals ${sig} · score ${s.directedScore ?? 0}`);
  }
  const others = wakeHistory.filter((r) => r.msgId === d.msgId && r !== d
    && WAKE_STANDDOWN_ACTIONS.has(r.action));
  if (others.length) {
    lines.push(`other handlers: ${others.map((r) => `${r.source}`
      + `${r.handlerBotLabel ? `/${r.handlerBotLabel}` : ''} ${r.action}`
      + ` (${r.reason})`).join(', ')}`);
  }
  if (d.action === 'ignore' && (d.parseWake || d.parseNameCalls.length)) {
    lines.push(`named but ignored: ${d.reason} — check interact/allowlist`
      + ' for this channel, sleep, and cooldown above');
  }
  return lines;
}

// Overhaul state (phases 1-6), all bounded in-process except people
// memory + bot opinions, which persist in state.json.
export const contextStore = createContextStore({ maxMessages: 30 });
const threads = createThreadTracker();
export const moodTracker = createMoodTracker();
const budget = createBudget({ perMinute: config.botBudgetPerMin });
// Advanced mood is the source for status/chat when one is active;
// the in-process tracker is the baseline fallback (presence.js has
// no neutral/bored status bank, so those fall through to it).
setMoodProvider((rec) => presenceMoodFor(rec));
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
    const knownGuildId = humanActivity.get(channelId)?.guildId;
    const c = cfg(channelId, knownGuildId ?? null);
    if (c.interact === false) continue;
    if (knownGuildId && !textGate(state, knownGuildId, channelId)) continue;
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

// --- v3 integration state (all bounded, in-process) -------------------
// threadMessages carries author ids (contextStore only has speaker
// names) so converse.js can tell humans from bots and who said what.
const threadMessages = new Map(); // channelId -> [{authorId,name,bot,botId,text,at}]
const batteries = new Map(); // botId -> realism battery state
const lastBotReply = new Map(); // channelId -> outcome-learning record
const replyMetaByMsg = new Map(); // msgId -> same record
const activityInterventions = new Map(); // channelId -> {guildId,kind,botId,topic,at}
const entryNextAt = new Map(); // channelId -> earliest converse entry
const followUpNextAt = new Map(); // channelId -> earliest follow-up/open-loop resume
const announceNextAt = new Map(); // `${guildId}:${userId}` -> earliest progression announcement
const profileNextAt = new Map(); // userId -> earliest profile/leaderboard/check-in
const driftPersistAt = new Map(); // botId -> last tokens.json drift write
let outcomesRecorded = 0;

function ensureSlices() {
  if (!state.systems || !state.converse || !state.lore || !state.guilds) {
    ensureV3State(state);
  }
  callEngine(ensureEngineState, { state, opts: { state } });
}
ensureSlices();

// The one allowlist check for guild text. DMs always pass; owner
// prefix commands never reach chat.js planning as bot activity, and
// forget-me confirmation is exempted at its call sites.
export const gateAllows = (guildId, channelId) =>
  !guildId || !channelId || textGate(state, guildId, channelId);

const sysOn = (key) => systemEnabled(state, key);
const approvedSlangList = (guildId = null) =>
  (sysOn('slangLearning') ? approvedSlang(state, guildId) : []);

function recordThreadMessage(channelId, entry) {
  if (!channelId || !entry?.text) return;
  const list = threadMessages.get(channelId) ?? [];
  list.push({
    authorId: String(entry.authorId ?? entry.name ?? 'unknown'),
    name: entry.name ?? null,
    bot: Boolean(entry.bot),
    botId: entry.botId ?? null,
    text: String(entry.text).slice(0, 300),
    at: entry.at ?? Date.now()
  });
  while (list.length > 40) list.shift();
  threadMessages.delete(channelId);
  threadMessages.set(channelId, list);
  while (threadMessages.size > 100) {
    threadMessages.delete(threadMessages.keys().next().value);
  }
}
const threadOf = (channelId) => [...(threadMessages.get(channelId) ?? [])];

// --- personality / mood / battery -------------------------------------
export function profileOf(rec) {
  try {
    return sysOn('advanced') ? effectivePersonality(state, rec)
      : personalityFor(rec);
  } catch { return personalityFor(rec); }
}

// Map a personality profile onto realism.js typing feel: hyper and
// instigator types type bursty, dry/quiet types type careful.
export function realismProfileFor(profile = {}) {
  const archetype = profile.archetype ?? profile.archetypeId ?? '';
  const energy = Number.isFinite(profile.energy) ? profile.energy : 0.5;
  let typingStyle = 'normal';
  if (['hyper', 'instigator', 'degenerate-gamer', 'mean-girl'].includes(archetype)
    || profile.typing === 'caps-when-hyped' || energy >= 0.8) {
    typingStyle = 'bursty';
  } else if (['gym-bro'].includes(archetype) || profile.typing === 'rambler'
    || energy >= 0.65) {
    typingStyle = 'fast';
  } else if (['dry', 'quiet-observer'].includes(archetype)
    || profile.typing === 'terse' || profile.typing === 'proper-ish'
    || energy <= 0.3) {
    typingStyle = 'careful';
  }
  const typoBase = { bursty: 0.09, fast: 0.06, normal: 0.04, careful: 0.015 }[typingStyle];
  return {
    name: archetype || 'normal',
    energy,
    typingStyle,
    typoRate: typoBase * (0.6 + energy * 0.6),
    emojiChance: Math.min(0.25, (profile.emoji ?? 0.02) * 2),
    chronotype: archetype === 'degenerate-gamer' || archetype === 'anime-nerd'
      ? 'night' : archetype === 'gym-bro' || archetype === 'wholesome-real'
        ? 'early' : 'day'
  };
}
export const typingStyleForProfile = (profile) =>
  realismProfileFor(profile).typingStyle;

const PRESENCE_MOODS = new Set(['hyped', 'chill', 'tired', 'salty', 'locked-in', 'goofy']);
function presenceMoodFor(rec) {
  if (sysOn('advanced')) {
    const entry = advancedMoodFor(state, rec.id);
    if (PRESENCE_MOODS.has(entry.mood) && entry.intensity >= 0.15) {
      return entry.mood;
    }
  }
  return moodTracker.moodFor(rec).mood;
}

// Current mood entry for chat: advanced mood when active, tracker
// baseline otherwise (goofy reads as hyped to the engine).
function moodEntryFor(rec) {
  if (sysOn('advanced')) {
    const entry = advancedMoodFor(state, rec.id);
    if (entry.mood !== 'neutral' && entry.intensity >= 0.15) return entry;
  }
  const tracked = moodTracker.moodFor(rec);
  return {
    mood: tracked.mood === 'goofy' ? 'hyped' : tracked.mood,
    intensity: 0.45, cause: 'baseline'
  };
}

function nudgeMood(rec, sentimentMood, cause = 'chat') {
  moodTracker.nudge(rec, sentimentMood);
  if (!sysOn('advanced')) return;
  const map = {
    hyped: ['hyped', 0.65], joking: ['hyped', 0.45],
    angry: ['salty', 0.55], sad: ['chill', 0.5],
    venting: ['chill', 0.5], serious: ['locked-in', 0.55]
  };
  const hit = map[sentimentMood];
  if (hit) setMood(state, rec.id, hit[0], { cause, intensity: hit[1] });
  else noteChatActivity(state, rec.id);
}

function batteryFor(rec) {
  let battery = batteries.get(rec.id);
  if (!battery) {
    battery = createBattery();
    batteries.set(rec.id, battery);
    while (batteries.size > 200) batteries.delete(batteries.keys().next().value);
  }
  if (sysOn('realism')) {
    recoverBattery(battery, { sleeping: isAsleep(rec.id) });
  }
  return battery;
}
const batteryFx = (rec) => (sysOn('realism')
  ? batteryEffects(batteryFor(rec))
  : { battery: 1, replyChanceScale: 1, lengthScale: 1, needsBreak: false, label: 'charged' });
function drain(rec, text = '', voice = false) {
  if (!sysOn('realism') || !rec?.id) return;
  drainBattery(batteryFor(rec), { chars: String(text).length, voice });
}

// Low battery direct replies still answer, just shorter. Never cut
// support lines or anything carrying a mention/url.
export function shortenForBattery(text, effects) {
  const body = String(text ?? '');
  if (!effects?.needsBreak || body.length <= 70
    || /<[@#]|https?:/.test(body)) return body;
  const first = body.split(/(?<=[.!?])\s+/)[0];
  if (first.length >= 12 && first.length < body.length) return first;
  const words = body.split(' ');
  return words.length > 9 ? words.slice(0, 9).join(' ') : body;
}

// --- drift / goals / relationships ------------------------------------
// Drift syncs to the bot record in memory every time; the tokens
// file write is throttled so banter doesn't rewrite it per line.
function persistDrift(rec, force = false) {
  const changed = syncPersonalityDrift(state, rec);
  if (!changed && !force) return false;
  const now = Date.now();
  if (!force && now - (driftPersistAt.get(rec.id) ?? 0) < 5 * 60_000) {
    return true;
  }
  driftPersistAt.set(rec.id, now);
  try { store.update(rec.id, { personality: rec.personality }); } catch { /* record may not be stored */ }
  return true;
}

function experience(rec, kind, opts = {}) {
  if (!rec?.id || !sysOn('advanced')) return;
  recordBotExperience(state, rec, kind, opts);
  persistDrift(rec);
}

function castHooks(recs, kind, experienceKind = null, opts = {}) {
  const ids = [...new Set((recs ?? []).map((r) => r?.id).filter(Boolean))];
  if (ids.length > 1 && sysOn('advanced')) {
    recordCastInteraction(state, ids, kind, opts);
  }
  if (experienceKind) {
    for (const rec of recs ?? []) experience(rec, experienceKind, opts);
  }
  saveState();
}

function goalHooks(rec, kinds, opts = {}) {
  if (!rec?.id || !sysOn('advanced')) return null;
  const goal = goalFor(state, rec, { timeZone: config.sleepTz });
  let result = null;
  for (const kind of [].concat(kinds)) {
    result = recordGoalProgress(state, rec.id, kind, opts) ?? result;
  }
  return result ?? goal;
}

// --- engine outcome / open-loop helpers --------------------------------
export function laughScore(text) {
  const t = String(text ?? '');
  let score = 0;
  if (/\b(lol|lmao|lmfao|haha+|im dead|i'?m dead)\b/i.test(t)) score += 1;
  if (/💀|😭|😂/.test(t)) score += 1;
  return score;
}

export function outcomeForHumanText(text, sentiment = null) {
  const t = String(text ?? '');
  if (isStopPhrase(t)) return { outcome: 'negative', score: -1, reason: 'stop' };
  const laughs = laughScore(t);
  if (laughs) return { outcome: 'positive', score: Math.min(1, 0.6 + laughs * 0.2), reason: 'laugh' };
  if (/\b(stupid bot|dumb bot|shut up|ur trash|you'?re trash|bad bot)\b/i.test(t)) {
    return { outcome: 'negative', score: -0.8, reason: 'insult' };
  }
  if (sentiment?.mood === 'venting' || sentiment?.mood === 'sad') {
    return { outcome: 'engaged', score: 0.3, reason: 'support-continued' };
  }
  if (t.includes('?')) return { outcome: 'engaged', score: 0.5, reason: 'follow-up-question' };
  if (t.trim().length >= 12) return { outcome: 'engaged', score: 0.35, reason: 'continued' };
  return { outcome: 'neutral', score: 0.1, reason: 'short-reply' };
}

function recordOutcome(record, { userId, emoji = null, text = '', sentiment = null } = {}) {
  if (!record || record.outcomeRecorded) return false;
  record.outcomeRecorded = true;
  outcomesRecorded++;
  const judged = emoji
    ? {
      outcome: /💀|😭|😂|🔥|❤️|🫡|👍/.test(emoji) ? 'positive'
        : /👎|🖕/.test(emoji) ? 'negative' : 'neutral',
      score: /💀|😭|😂|🔥|❤️|🫡|👍/.test(emoji) ? 0.8
        : /👎|🖕/.test(emoji) ? -0.8 : 0,
      reason: 'reaction'
    }
    : outcomeForHumanText(text, sentiment);
  const now = Date.now();
  callEngine(recordEngineOutcome, {
    state,
    rec: { id: record.botId },
    text,
    opts: {
      state, botId: record.botId, guildId: record.guildId,
      channelId: record.channelId, userId: userId ?? record.userId,
      category: record.category, style: record.style,
      archetype: record.archetype, kind: record.kind,
      outcome: judged.outcome, score: judged.score, reason: judged.reason,
      responded: judged.outcome !== 'negative',
      laughed: judged.reason === 'laugh',
      reaction: emoji || null,
      latencyMs: now - record.at,
      emoji, text, at: now, now,
      withinMs: now - record.at
    }
  });
  // Activity effectiveness is owned by autopilot's pending-outcome
  // aggregate (replies within the window); recording here too would
  // double-count every intervention. Chat only feeds engine learning.
  activityInterventions.delete(record.channelId);
  saveState();
  return true;
}

// Autopilot/activity hook: remember that a bot line in this channel
// was an intervention, so the next human response teaches both the
// engine and the activity effectiveness table.
export function noteActivityIntervention({
  guildId = null, channelId = null, kind = null, botId = null,
  topic = null, at = Date.now(), serverState = null
} = {}) {
  if (!channelId || !kind) return false;
  const entry = { guildId, channelId, kind, botId, topic, at, serverState };
  activityInterventions.set(channelId, entry);
  pruneMap(activityInterventions, { maxAgeMs: 60 * 60_000, maxSize: CLAIM_MAX });
  const last = lastBotReply.get(channelId);
  if (last && Math.abs(last.at - at) < 5 * 60_000) last.intervention = entry;
  return true;
}

// Index reaction-event hook.
export function noteReactionOutcome({
  guildId = null, channelId = null, userId = null,
  emoji = null, messageId = null
} = {}) {
  const record = (messageId && replyMetaByMsg.get(messageId))
    || (channelId ? lastBotReply.get(channelId) : null);
  if (!record) return false;
  if (guildId && record.guildId && guildId !== record.guildId) return false;
  if (!gateAllows(record.guildId, record.channelId)) return false;
  return recordOutcome(record, { userId, emoji: String(emoji ?? '') });
}

function openLoop(kind, {
  guildId = null, channelId = null, botId = null, userId = null,
  topic = null, text = null
} = {}) {
  if (!channelId || !sysOn('retention')) return null;
  return callEngine(recordOpenLoop, {
    state,
    rec: botId ? { id: botId } : null,
    text: text ?? topic ?? '',
    opts: {
      state, kind, type: kind, guildId, channelId, botId, userId,
      topic, text, summary: text ?? topic ?? '',
      participants: [userId, botId].filter(Boolean),
      at: Date.now(), now: Date.now()
    }
  });
}

function closeLoop(kind, { guildId = null, channelId = null, topic = null } = {}) {
  if (!channelId) return null;
  // closeOpenLoop takes a loop id; find the matching open loop here.
  const loops = state.engine?.openLoops ?? [];
  const loop = [...loops].reverse().find((l) => l.status === 'open'
    && String(l.channelId) === String(channelId)
    && (!kind || l.type === kind)
    && (!topic || String(l.topic ?? '').toLowerCase()
      === String(topic).toLowerCase()));
  if (!loop) return null;
  return callEngine(closeOpenLoop, {
    state,
    opts: {
      state, idOrLoop: loop.id, kind, type: kind, guildId, channelId,
      topic, at: Date.now(), now: Date.now()
    }
  });
}

// Resume one due open loop as a dry line, or null. Retention
// decision + caller cooldown/budget/gate all still apply.
function resumedLoopLine({ guildId, channelId, rec, topic = null, quietMs = 25 * 60_000, humansActive = 1 }) {
  if (!sysOn('retention')) return null;
  const decision = callEngine(retentionDecision, {
    state, rec,
    opts: {
      state, guildId, channelId, botId: rec?.id ?? null, topic,
      channelAllowed: gateAllows(guildId, channelId),
      interact: cfg(channelId, guildId).interact !== false,
      budgetRoom: budget.allow(channelId, Date.now()),
      cooldownReady: true, openLoopDue: true,
      quietMs, humansActive,
      now: Date.now(), at: Date.now()
    }
  });
  if (decision === false || decision?.action === 'none'
    || decision?.allow === false || decision?.revive === false
    || decision?.decision === false || decision?.resume === false) {
    return null;
  }
  const resumed = callEngine(resumeOpenLoop, {
    state, rec,
    opts: {
      state, guildId, channelId, botId: rec?.id ?? null, topic,
      now: Date.now(), at: Date.now()
    }
  });
  if (!resumed) return null;
  if (typeof resumed === 'string') return resumed;
  const text = resumed.text ?? resumed.line ?? resumed.reply ?? null;
  if (text) return String(text);
  const loopTopic = resumed.topic ?? resumed.loop?.topic ?? topic;
  if (!loopTopic) return null;
  const kind = resumed.kind ?? resumed.type ?? resumed.loop?.kind ?? 'topic';
  const lines = {
    debate: `we never settled ${loopTopic} btw`,
    story: `that ${loopTopic} story still has no ending`,
    rematch: `${loopTopic} rematch when`,
    pack: `${loopTopic} survived the pack and got quiet`,
    question: `still no answer on ${loopTopic} btw`,
    topic: `${loopTopic} again. of course`
  };
  return lines[kind] ?? lines.topic;
}

// --- retention triggers (wake-word, not prefix commands) ---------------
export function parseRetentionTrigger(wakeText) {
  const t = String(wakeText ?? '').trim().replace(/[!?.]+$/, '');
  let m = t.match(/^profile(?:\s+(?:<@!?(\d+)>|@?([\w.-]{2,32})))?$/i);
  if (m) {
    return { kind: 'profile', targetId: m[1] ?? null, targetName: m[2] ?? null };
  }
  if (/^(leaderboard|lb|top)$/i.test(t)) return { kind: 'leaderboard' };
  if (/^(check ?in|streak)$/i.test(t)) return { kind: 'checkin' };
  return null;
}

const INSULT_BOT_RE = /\b(stupid|dumb|trash|useless|annoying|shut up|bad bot|worst bot)\b/i;
const COMPLIMENT_BOT_RE = /\b(good bot|love (u|you)|ur (funny|the best|goated|elite)|you'?re (funny|the best|goated|elite)|thanks jarvis|thank you jarvis|W jarvis)\b/i;
function personSentimentKind(text, poolLabels = []) {
  const t = String(text ?? '');
  const addressed = /\bjarvis\b/i.test(t)
    || poolLabels.some((label) => label
      && new RegExp(`\\b${String(label).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t));
  if (COMPLIMENT_BOT_RE.test(t)) return 'compliment';
  if (addressed && INSULT_BOT_RE.test(t)) return 'insult';
  return null;
}


// --- optional spoken replies (TTS) --------------------------------------
// Army/index registers where bots actually are in voice:
//   setVoicePresenceProvider(() => [{ botId, guildId, channelId, humans }])
// humans may be a count or an array of ids/objects. No provider, no
// speech — chat never guesses VC presence. Text always posts first;
// TTS failure never affects it.
let voicePresenceProvider = null;
export function setVoicePresenceProvider(fn) {
  voicePresenceProvider = typeof fn === 'function' ? fn : null;
}
const speakNextAt = new Map(); // `${channelId}:${botId}` -> earliest next spoken reply
const speakChannelNextAt = new Map(); // channelId -> earliest next spoken reply (any bot)
const speakQueues = new Map(); // vcKey -> promise chain serializing cross-bot TTS
let speechLock = null;
try { speechLock = createSpeechLock(); } catch { speechLock = null; }

function voicePresenceFor(botId, guildId) {
  if (!voicePresenceProvider) return null;
  let raw = null;
  try { raw = voicePresenceProvider(botId, guildId); } catch { raw = null; }
  if (raw === null || raw === undefined) {
    try { raw = voicePresenceProvider(); } catch { return null; }
  }
  const entries = Array.isArray(raw) ? raw
    : raw instanceof Map ? [...raw.values()]
      : raw && typeof raw === 'object' ? [raw] : [];
  const entry = entries.find((e) => e
    && String(e.botId ?? e.id ?? '') === String(botId)
    && (!guildId || !e.guildId || String(e.guildId) === String(guildId)))
    ?? (entries.length === 1 && !entries[0]?.botId ? entries[0] : null);
  if (!entry) return null;
  const channelId = entry.channelId ?? entry.voiceChannelId ?? entry.vcId ?? null;
  if (!channelId) return null;
  const humansRaw = entry.humans ?? entry.humanCount ?? entry.members ?? 0;
  const humanIds = Array.isArray(humansRaw)
    ? humansRaw.map((h) => String(h?.id ?? h)).filter(Boolean) : [];
  const humans = Array.isArray(humansRaw) ? humansRaw.length
    : Number.isFinite(humansRaw) ? humansRaw : 0;
  return {
    botId, guildId: entry.guildId ?? guildId,
    channelId: String(channelId), humans, humanIds
  };
}

export function speakEligibleText(text, { sentiment = null } = {}) {
  const body = stripSendDelimiter(text);
  if (!body || body.length > 160) return null;
  if (/https?:|www\.|<[@#]|@everyone|@here|`/.test(body)) return null;
  if (sentiment?.mood === 'venting') return null;
  if (['sad', 'serious'].includes(sentiment?.mood) && body.length > 90) return null;
  let spoken = null;
  try { spoken = spokenText(body); } catch { spoken = null; }
  spoken = String(spoken ?? '').trim();
  if (!spoken || spoken.length > 160
    || /https?:|www\.|<[@#]|@everyone|@here/.test(spoken)) return null;
  return spoken;
}

// Speak one already-posted line if every gate passes. Returns true
// when queued. explicitVc (owner/pack vc flag) bypasses the
// speakReplies channel toggle, never the VC/human/safety gates.
function maybeSpeak(client, rec, {
  guildId = null, channelId = null, text = '', sentiment = null,
  explicitVc = false, targetId = null, priority = 'normal',
  fastLane = false
} = {}) {
  try {
    if (!client || !rec?.id || !guildId || !channelId) return false;
    if (!gateAllows(guildId, channelId)) return false;
    if (!explicitVc && cfg(channelId, guildId).speakReplies !== true) return false;
    const spoken = speakEligibleText(text, { sentiment });
    if (!spoken) return false;
    const presence = voicePresenceFor(rec.id, guildId);
    if (!presence || presence.humans < 1) return false;
    // External temp (Bleed) with humans present may speak;
    // blacklist/unapproved still block.
    if (!guildApproved(state, guildId)
      || isBlacklisted(state.guilds?.[guildId]?.channelAccess,
        presence.channelId)) return false;
    if (!voiceGate(state, guildId, presence.channelId)
      && !externalTemps.has(presence.channelId)) {
      adoptExternalTemp({ channelId: presence.channelId, guildId });
    }
    if (targetId && presence.humanIds.length
      && !presence.humanIds.includes(String(targetId))
      && !fastLane) return false;
    const now = Date.now();
    const botKey = `${channelId}:${rec.id}`;
    const botGap = fastLane ? 1200 : 15_000;
    const channelGap = fastLane ? 900 : 8_000;
    if (now < (speakNextAt.get(botKey) ?? 0)) return false;
    if (now < (speakChannelNextAt.get(channelId) ?? 0)) return false;
    speakNextAt.set(botKey, now + botGap);
    speakChannelNextAt.set(channelId, now + channelGap);
    pruneMap(speakNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
    pruneMap(speakChannelNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });

    const vcKey = `${guildId}:${presence.channelId}`;
    const run = async () => {
      const profile = voiceProfileFor(rec);
      const result = speak(client, spoken, profile, {
        priority, guildId, channelId: presence.channelId
      });
      if (result && typeof result.catch === 'function') await result.catch(() => {});
    };
    const enqueue = () => {
      if (speechLock && typeof speechLock.run === 'function') {
        return Promise.resolve(speechLock.run(vcKey, run)).catch(() => {});
      }
      if (speechLock && typeof speechLock.acquire === 'function') {
        return Promise.resolve(speechLock.acquire(vcKey))
          .then(async (release) => {
            try { await run(); } finally {
              if (typeof release === 'function') release();
              else speechLock.release?.(vcKey);
            }
          }).catch(() => {});
      }
      const prev = speakQueues.get(vcKey) ?? Promise.resolve();
      const next = prev.then(run).catch(() => {});
      speakQueues.set(vcKey, next);
      next.finally(() => {
        if (speakQueues.get(vcKey) === next) speakQueues.delete(vcKey);
      });
      return next;
    };
    enqueue().catch(() => {});
    drain(rec, spoken, true);
    return true;
  } catch (e) {
    log.warn('speak-reply', e.message);
    return false;
  }
}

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
  effectiveSpeed(channelId
    ? cfg(channelId, state.channels?.[channelId]?.guildId ?? null)
    : null, state.chatSpeed);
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

// Real Discord identity for wake/name parsing. Internal label alone
// misses bots whose Discord name differs ("XO" / xo#2108): merge
// rec fields, responder-entry fields, the live client user, and the
// guild member nickname, in the exact field names interact.js /
// names.js consume. Pure given entry+msg shapes; exported for tests.
export function identityForEntry(entry, msg = null) {
  const rec = entry?.rec ?? entry ?? {};
  const guildId = msg?.guildId ?? null;
  const discordId = entry?.discordId ?? rec.discordId
    ?? entry?.client?.user?.id ?? null;
  const user = entry?.client?.user ?? null;
  let member = null;
  if (guildId && discordId) {
    member = msg?.guild?.members?.cache?.get?.(discordId)
      ?? entry?.client?.guilds?.cache?.get?.(guildId)
        ?.members?.cache?.get?.(discordId)
      ?? null;
  }
  const nickname = member?.nickname ?? rec.nickname ?? entry?.nickname ?? null;
  const guildNickname = member?.nickname
    ?? rec.guildNickname ?? entry?.guildNickname ?? null;
  const nicknamesByGuild = {
    ...(rec.nicknamesByGuild ?? {}), ...(entry?.nicknamesByGuild ?? {})
  };
  if (guildId && member?.nickname) nicknamesByGuild[guildId] = member.nickname;
  const pick = (...vals) => vals.find((v) => v != null && v !== '') ?? null;
  return {
    id: entry?.id ?? rec.id ?? null,
    botId: entry?.id ?? rec.id ?? null,
    discordId,
    label: pick(rec.label, entry?.label),
    displayName: pick(rec.displayName, entry?.displayName,
      member?.displayName, user?.displayName, user?.globalName),
    aliases: [...new Set([
      ...(rec.aliases ?? []), ...(entry?.aliases ?? [])
    ].filter(Boolean))],
    discordUsername: pick(rec.discordUsername, entry?.discordUsername,
      user?.username),
    username: pick(rec.username, entry?.username, user?.username),
    discordDisplayName: pick(rec.discordDisplayName,
      entry?.discordDisplayName, user?.displayName, user?.globalName),
    globalName: pick(rec.globalName, entry?.globalName, user?.globalName),
    globalDisplayName: pick(rec.globalDisplayName,
      entry?.globalDisplayName, user?.globalName, user?.displayName),
    nickname,
    guildNickname,
    memberDisplayName: member?.displayName ?? null,
    nicknamesByGuild,
    wakeNames: [...new Set([
      ...(rec.wakeNames ?? []), ...(entry?.wakeNames ?? [])
    ].filter(Boolean))]
  };
}

// Match a parse result back to a pool entry: bot id first (when the
// parser supplies it), then internal label (case-insensitive).
export function entryForNameCall(pool, call) {
  if (!call) return null;
  const botId = call.botId ?? call.id ?? null;
  if (botId) {
    const byId = pool.find((e) => String(e.id) === String(botId));
    if (byId) return byId;
  }
  if (call.label) {
    return pool.find((e) => String(e.label ?? e.rec?.label ?? '')
      .toLowerCase() === String(call.label).toLowerCase()) ?? null;
  }
  return null;
}

function poolFor(client, rec, guildId = undefined) {
  const pool = responderPool?.() ?? [];
  // Scoped own bots only ever enter their home server's pool
  // (guildId null = DMs: scoped bots never answer those).
  const entries = pool.filter((e) => e?.id && e?.client && e?.rec)
    .filter((e) => guildId === undefined
      || botAllowedInGuild(e.rec, guildId));
  // Mother-driven path: no driver rec, the live pool is the pool.
  if (!rec) return entries;
  if (entries.some((e) => e.id === rec.id)) return entries;
  if (guildId !== undefined && !botAllowedInGuild(rec, guildId)) {
    return entries;
  }
  return [...entries, {
    id: rec.id, label: rec.label, displayName: rec.displayName,
    aliases: rec.aliases, discordId: client.user?.id, client, rec,
    discordUsername: rec.discordUsername ?? client.user?.username,
    username: rec.username ?? client.user?.username,
    discordDisplayName: rec.discordDisplayName
      ?? client.user?.displayName ?? client.user?.globalName,
    globalName: rec.globalName ?? client.user?.globalName,
    globalDisplayName: rec.globalDisplayName ?? client.user?.globalName,
    nickname: rec.nickname, guildNickname: rec.guildNickname,
    nicknamesByGuild: rec.nicknamesByGuild, wakeNames: rec.wakeNames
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
export const interactionStats = () => {
  ensureSlices();
  const batteryList = [...batteries.values()];
  const engine = callEngine(engineStats, { state, opts: { state } }) ?? {};
  return {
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
    repeatUnisons: repeatStats.unisons,
    // v3 additions (additive; old shape preserved above)
    engine,
    converse: sysOn('converse') ? converseStats(state.converse) : null,
    battery: {
      bots: batteryList.length,
      low: batteryList.filter((b) => batteryEffects(b).needsBreak).length,
      avg: batteryList.length
        ? Math.round(batteryList.reduce((n, b) => n + b.battery, 0)
          / batteryList.length * 100) / 100
        : 1
    },
    openLoops: engine.openLoops ?? engine.loops
      ?? (state.engine?.openLoops ?? []).filter((l) => l.status === 'open').length,
    outcomesRecorded,
    threadChannels: threadMessages.size,
    interventionsTracked: activityInterventions.size,
    // Wake diagnostics summary (!whynot/!doctor read the full record
    // via lastWakeDecision()/wakeDecisionHistory()).
    lastWakeDecision: (() => {
      const d = lastWakeDecision();
      return d ? {
        at: d.at, source: d.source, action: d.action, reason: d.reason,
        targetLabel: d.targetLabel, sent: d.sent, error: d.error,
        contentPreview: d.contentPreview
      } : null;
    })(),
    wakeDecisionsRecorded: wakeHistory.length
  };
};
export const gamesCount = () => gamesRunning.size;
export const packCount = () => packSessions.size;
export function stopGames() {
  const n = gamesRunning.size + packSessions.size;
  gamesRunning.clear();
  for (const entry of packSessions.values()) {
    entry.session.stop();
    if (entry.recoveryId) completeSession(state, entry.recoveryId);
  }
  packSessions.clear();
  if (n) flushState();
  return n;
}

// --- crash recovery (v3.2.0) -------------------------------------
// Pack/debate/game/convo snapshot their line plan at start, then
// pace it beginStep -> flushState -> send -> markSent -> flush.
// A crash mid-session leaves the snapshot in state.json; index.js
// recoverOnBoot + resumeRecoverySessions() below re-pace the
// remaining lines after restart. A step claimed but unconfirmed
// at crash time is skipped on boot (at-most-once: a skipped line
// beats a duplicate). Budget/gates/stop behavior are unchanged —
// recovery only records progress at the existing send points.
function snapshotPlan(fn, input) {
  try {
    const snap = fn(state, input);
    if (!snap) return null;
    flushState();
    return snap.id;
  } catch (e) {
    log.warn('recovery snapshot', e.message);
    return null;
  }
}

async function recoverySend(recoveryId, sendFn) {
  if (!recoveryId) return sendFn();
  const begin = beginStep(state, recoveryId);
  if (!begin.ok) return null; // already sent / complete: never resend
  flushState(); // pending marker on disk BEFORE the send
  let sent = null;
  try { sent = await sendFn(); } catch { sent = null; }
  // Mark even when the send returned null: delivery is uncertain
  // (a part may have landed), and at-most-once wins over retrying.
  markSent(state, recoveryId, {
    step: begin.step, messageId: sent?.id ?? null
  });
  flushState();
  return sent;
}

function completeRecovery(recoveryId) {
  if (!recoveryId) return;
  try {
    if (completeSession(state, recoveryId)) flushState();
  } catch { /* recovery bookkeeping never breaks chat */ }
}

// Pack mode: whole army roasts one volunteer. One per channel,
// per-target cooldown, budget-checked every line, target can stop
// it instantly by saying stop/uncle/chill (handled in planFor).
export async function startPack(pool, channel, target, rounds = 10,
  { wakeSleeping = false, vc = false, speakVc = false, starterId = null } = {}) {
  if (!channel?.id || packSessions.has(channel.id)) return 'busy';
  const guildId = channel.guildId ?? null;
  if (guildId && !gateAllows(guildId, channel.id)) return 'disallowed';
  if (!packCooldown.canPack(target.id)) return 'cooldown';
  // Sleeping bots sit out — unless the owner explicitly ordered the
  // pack, in which case the whole army gets woken for it. Cast order
  // is the caller's (leader first when ordered that way); the pack
  // session opener is cast[0].
  let castPool = pool;
  if (wakeSleeping) {
    wakeBots(pool.map((e) => e.rec).filter(Boolean));
  } else {
    const awake = new Set(awakeRecords(pool.map((e) => e.rec)).map((r) => r.id));
    castPool = pool.filter((e) => awake.has(e.id));
  }
  castPool = castPool.filter((e) => e?.rec);
  const cast = castPool.map((e) => e.rec);
  if (!cast.length) return 'empty';
  markActivityFor(cast, 'pack', 5 * 60_000);
  for (const rec of cast) {
    goalFor(state, rec, { timeZone: config.sleepTz });
    if (sysOn('advanced')) {
      setMood(state, rec.id, 'hyped', { cause: 'pack', intensity: 0.6 });
    }
  }
  const vibe = cfg(channel.id, guildId)?.vibe ?? 'normal';
  // Live session: registered for target messages (stop/upset/
  // clapbacks). Twin session: drained up front into the recovery
  // plan so a crash mid-pack resumes the exact remaining script.
  const session = createPackSession({ target, bots: cast, rounds, vibe });
  if (!session) return 'empty';
  const planSession = createPackSession({ target, bots: cast, rounds, vibe });
  const plan = [];
  if (planSession) {
    let line;
    while ((line = planSession.next()) && plan.length < 40) plan.push(line);
  }
  const recoveryId = plan.length ? snapshotPlan(snapshotPack, {
    channelId: channel.id, guildId,
    target: { id: target.id, name: target.name },
    cast: cast.map((r) => r.label), plan, rounds, vibe
  }) : null;
  packCooldown.mark(target.id);
  packSessions.set(channel.id,
    { session, targetId: target.id, guildId, recoveryId });
  const explicitVc = Boolean(vc || speakVc);
  let packLinesSent = 0;
  try {
    // Defend chance: a bot that actually likes the volunteer may
    // say so once before the pack starts. The pack still runs —
    // they volunteered.
    if (guildId && sysOn('advanced') && castPool.length > 1) {
      const defender = castPool.slice(1).find((e) => {
        const fam = familiarityFor(state, {
          botId: e.id, guildId, userId: target.id
        });
        return fam.favorite
          && Math.random() < defendChance(state, e.id, target.id) + 0.35;
      });
      if (defender && budget.allow(channel.id, Date.now())) {
        await sendAsBot(defender.client, defender.rec, channel,
          `nah leave ${target.name} alone, theyre alright`, 'pack-defend',
          { explicitVc, targetId: target.id, fastLane: true, priority: 'high' });
        castHooks([defender.rec, cast[0]], 'defended');
      }
    }
    let guard = 0;
    let planIndex = 0; // fallback pacing if the snapshot failed
    while (!session.ended && guard++ < 40) {
      if (guildId && !gateAllows(guildId, channel.id)) break;
      if (!budget.allow(channel.id, Date.now())) {
        await sleep(3000);
        if (!budget.allow(channel.id, Date.now())) break;
      }
      if (session.ended) break;
      // Target clapbacks splice in as the next plan step.
      for (const clap of session.takeQueued()) {
        if (recoveryId) {
          appendPlanLine(state, recoveryId, clap, { insertAtStep: true });
          flushState();
        } else plan.splice(planIndex, 0, clap);
      }
      const snap = recoveryId ? getSession(state, recoveryId) : null;
      const entry = snap ? nextLine(snap) : plan[planIndex++];
      if (!entry) break;
      const found = entryFor(castPool, entry.label) ?? castPool[0];
      if (!found) break;
      const sentLine = await recoverySend(recoveryId, () =>
        sendAsBot(found.client, found.rec, channel, entry.text, 'game',
          { explicitVc, targetId: target.id, fastLane: true, priority: 'high' }));
      if (sentLine) packLinesSent++;
      await paceSleep(channel.id, 700 + Math.random() * 1100);
    }
  } finally {
    if (packSessions.get(channel.id)?.session === session) {
      packSessions.delete(channel.id);
    }
    completeRecovery(recoveryId);
  }
  // Dashboard leaderboard: roasted += pack lines actually sent.
  if (packLinesSent > 0 && target.id) {
    bumpUserStat(state, target.id, 'roasted', packLinesSent);
    saveState();
  }
  // Hooks: relationships/drift/goals, target sentiment + progression
  // for surviving, rematch open loop. Upset/stop ends get none of
  // the rematch framing.
  const endedKind = session.ended ?? 'done';
  castHooks(cast, 'packTogether', 'packWin');
  for (const rec of cast) {
    if (String(target.id) === String(rec.id)) {
      goalHooks(rec, 'pack-survive');
    }
  }
  if (guildId && target.id && endedKind === 'done') {
    if (sysOn('advanced')) {
      recordPersonSentiment(state, {
        botId: cast[0].id, guildId, userId: target.id,
        name: target.name, kind: 'packSurvived'
      });
    }
    recordHumanProgress(state, {
      guildId, userId: target.id, name: target.name,
      source: 'packSurvive', botId: cast[0].id,
      timeZone: config.sleepTz
    });
    openLoop('rematch', {
      guildId, channelId: channel.id, botId: cast[0].id,
      userId: target.id, topic: `${target.name} pack rematch`,
      text: `${target.name} survived the pack`
    });
    recordChannelMemory(state, {
      channelId: channel.id, guildId,
      event: `${target.name} survived the pack`
    });
    saveState();
  }
  return 'done';
}

// Human presence drives banter-auto: bots talk amongst themselves in
// channels where people have actually been around (last 30 min).
export function noteHumanActivity(channelId, text = '', guildId = null) {
  if (!channelId) return;
  if (guildId && !gateAllows(guildId, channelId)) return;
  humanActivity.delete(channelId);
  humanActivity.set(channelId, {
    at: Date.now(), text: String(text ?? '').slice(0, 300), guildId
  });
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

const threadStore = new Map();
function noteBotMessage(msgId, botId, kind = 'reply', extra = {}) {
  if (extra.channelId && extra.userId && extra.text) {
    try {
      const thread = getOrCreateThread(threadStore, {
        userId: extra.userId, channelId: extra.channelId
      });
      noteBotTurn(thread, extra.text, {});
    } catch { /* thread state never breaks chat */ }
  }
  if (extra.channelId && extra.text) {
    contextStore.record(extra.channelId, {
      speaker: extra.speaker ?? 'jarvis', text: extra.text, bot: true
    });
    recordThreadMessage(extra.channelId, {
      authorId: botId, name: extra.speaker ?? 'jarvis',
      bot: true, botId, text: extra.text
    });
  }
  if (extra.channelId && botId && kind !== 'forget' && !extra.noOutcome) {
    // Outcome-learning record: the next human response/laugh (or a
    // reaction via noteReactionOutcome) teaches the engine.
    const record = {
      botId, guildId: extra.guildId ?? null, channelId: extra.channelId,
      userId: extra.userId ?? null, kind,
      category: extra.meta?.category ?? extra.category ?? kind,
      style: extra.meta?.style ?? extra.style ?? null,
      archetype: extra.meta?.archetype ?? extra.archetype ?? null,
      at: Date.now(), outcomeRecorded: false,
      intervention: activityInterventions.get(extra.channelId) ?? null
    };
    lastBotReply.set(extra.channelId, record);
    // Refine the continuity partner with what the bot actually
    // said: did it ask a question (next short message is likely
    // the answer), and what topic is live now.
    if (extra.userId) {
      const key = `${extra.channelId}:${extra.userId}`;
      const rec2 = partner.get(key);
      if (rec2 && rec2.botId === botId) {
        rec2.askedQuestion = /\?/.test(extra.text);
        rec2.topic = extractTopic(extra.text) ?? rec2.topic ?? null;
        rec2.at = Date.now();
      }
    }
    if (msgId) replyMetaByMsg.set(msgId, record);
    pruneMap(lastBotReply, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX });
    pruneMap(replyMetaByMsg, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX });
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
  ensureSlices();
  const now = Date.now();
  const pool = poolFor(client, rec, msg.guildId ?? null);
  const awake = awakePool(pool, now);
  const sleepStateById = sleepStates(pool.map((e) => e.rec ?? e), now);
  const sleeping = new Set([...sleepStateById.values()]
    .filter((x) => x.asleep).map((x) => x.bot.id));
  const isDM = !msg.guildId;
  const c = isDM ? null : cfg(msg.channelId, msg.guildId);
  const allowed = isDM || gateAllows(msg.guildId, msg.channelId);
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
  // Real Discord identity (username/global name/guild nickname), not
  // just internal labels — "Xo hi" must reach the bot named XO.
  const identities = pool.map((e) => identityForEntry(e, msg));
  const nameCalls = isDM ? []
    : parseNameCalls(msg.content, identities, { guildId: msg.guildId });
  let wake = parseWake(msg.content, identities, { guildId: msg.guildId });
  if (!wake && nameCalls.length) {
    wake = {
      kind: nameCalls[0].kind, label: nameCalls[0].label,
      botId: nameCalls[0].botId ?? nameCalls[0].id ?? null,
      text: nameCalls[0].text
    };
  }
  const namedEntries = [];
  for (const call of nameCalls) {
    if (call.kind !== 'label') continue;
    const found = entryForNameCall(pool, call);
    if (found && !namedEntries.some((e) => e.id === found.id)) {
      namedEntries.push(found);
    }
  }
  // A name-at-start wake counts as a direct name call even if the
  // anywhere-parser missed it (short names like "xo").
  if (wake?.kind === 'label') {
    const wakeEntry = entryForNameCall(pool, wake);
    if (wakeEntry && !namedEntries.some((e) => e.id === wakeEntry.id)) {
      namedEntries.unshift(wakeEntry);
    }
  }
  const namedEntry = namedEntries[0] ?? null;
  const botNames = identities.flatMap((i) => [
    i.label, i.displayName, i.discordUsername, i.username,
    i.globalName, i.nickname, i.guildNickname, ...i.aliases,
    ...i.wakeNames
  ]).filter(Boolean);
  const lightTouch = isLightTouchText(msg.content, botNames);
  const mentionedIds = new Set(
    [...(msg.mentions?.users?.keys?.() ?? [])]
      .filter((id) => pool.some((e) => e.discordId === id)));
  const wakeText = wake ? wake.text : '';
  const forgetMe = /^forget me\b/i.test(wakeText.trim())
    || msg.content.trim().toLowerCase() === `${config.prefix}forgetme`;
  // Dashboard user controls for this author: nickname is what
  // bots call them; ignore/welcomeBack/repeatMe gate below.
  const userControls = userControlsFor(state, msg.author.id);
  const speakerName = userControls.nickname
    ?? msg.member?.displayName ?? msg.author.username;
  const sentiment = readSentiment(msg.content);
  const content = contentKind({
    content: msg.content,
    attachmentCount: msg.attachments?.size ?? 0,
    attachmentTypes: [...(msg.attachments?.values?.() ?? [])].map((a) => a.contentType ?? '')
  });
  const vibe = c?.vibe ?? 'normal';
  // Owner never skips and never waits on the user cooldown: "hey zo"
  // from the owner must answer even mid-spam-window. Computed before
  // every early return so wake diagnostics always carry the gates.
  const isOwner = msg.author.id === config.ownerId;
  const hits = (userHits.get(msg.author.id) ?? [])
    .filter((at) => now - at < 5 * 60_000);
  userHits.set(msg.author.id, hits);
  const cooldownReady = isOwner
    || now - (userCooldown.get(msg.author.id) ?? 0)
      >= adaptiveCooldownMs(hits.length, USER_COOLDOWN_MS);
  const basePlan = {
    action: 'ignore', reason: 'no-trigger', target: null,
    targetBotId: null, alsoBotIds: [], text: '', reactAllowed: false,
    sentiment, content, vibe, person: null, personFacts: null,
    speakerName, userControls,
    topic: extractTopic(msg.content), callback: null,
    greet: null, game: null, allowed, announcements: [],
    lightTouch, botNames,
    recentLines: [], threadAnalysis: null, perception: null,
    dialogue: null, dialogueUpdated: false, debate: null,
    entryStyle: null, familiarity: null, absenceLine: null,
    loreSummary: '', channelMemorySummary: '',
    approvedSlang: approvedSlangList(msg.guildId),
    // Wake diagnostics snapshot (recorded by the driving handler).
    // Fresh channels default interact on (state.interactDefault) and
    // allowlist-all (channelGate), so both read true unless the
    // owner explicitly turned this channel off / restricted it.
    diagWake: sanitizeWakeParse(wake),
    diagNameCalls: sanitizeNameCalls(nameCalls),
    isOwner,
    interact: isDM ? true : c.interact !== false,
    cooldownReady,
    budgetRoom: isDM ? true : budget.allow(msg.channelId, now),
    budgetBypassed: false,
    asleepTarget: namedEntry ? sleeping.has(namedEntry.id) : null,
    targetLabel: namedEntry?.label ?? namedEntry?.rec?.label ?? null
  };

  // Server whitelist beats everything in a guild: pending/denied
  // servers get total silence (no chat, reactions, banter,
  // welcome, VC) and nothing is recorded. DMs always work —
  // forget-me and access asks included.
  if (!isDM && !guildApproved(state, msg.guildId)) {
    return {
      ...basePlan, action: 'ignore', reason: 'server-not-whitelisted',
      reactAllowed: false,
      whitelistStatus: whitelistStatus(state, msg.guildId)
    };
  }

  // Privacy first: "jarvis forget me" / !forgetme always works —
  // disallowed channel, interaction off, sleeping army. The
  // confirmation reply is the one exempt guild message.
  if (forgetMe) {
    const entry = (namedEntry && !sleeping.has(namedEntry.id) ? namedEntry : null)
      ?? electResponder(awake.length ? awake : pool, { lastSpokeAt })
      ?? pool[0];
    forgetPerson(state, msg.author.id);
    forgetEverywhere(state, {
      guildId: msg.guildId ?? null, userId: msg.author.id, allGuilds: isDM
    });
    forgetBrainUser({
      userId: msg.author.id, guildId: msg.guildId ?? null,
      allGuilds: isDM, state
    });
    endSession(msg.channelId, msg.author.id);
    partner.delete(`${msg.channelId}:${msg.author.id}`);
    if (isDM) {
      contextStore.clear();
      threadMessages.clear();
    } else {
      contextStore.clear(msg.channelId);
      const list = threadMessages.get(msg.channelId) ?? [];
      threadMessages.set(msg.channelId,
        list.filter((m) => String(m.authorId) !== String(msg.author.id)));
    }
    for (const [channelId, record] of lastBotReply) {
      if (String(record.userId) === String(msg.author.id)) {
        lastBotReply.delete(channelId);
      }
    }
    saveState();
    return {
      ...basePlan, action: 'forget', reason: 'forget-me',
      targetBotId: entry?.id ?? rec?.id ?? null,
      targetLabel: entry?.label ?? entry?.rec?.label ?? null,
      asleepTarget: entry ? sleeping.has(entry.id) : null
    };
  }

  // Dashboard ignore control: bots never engage this user — no
  // reply/react/repeat/session/game, nothing recorded. Owner is
  // exempt (their commands route in index.js before chat anyway).
  // Forget-me above still works. One carve-out: an ignored pack
  // target saying stop still ends the pack, silently.
  if (userControls.ignore && !isOwner) {
    const activePack = packSessions.get(msg.channelId);
    if (activePack && activePack.targetId === msg.author.id && !isDM) {
      const result = activePack.session.onTargetMessage(msg.content);
      if (result.ended) {
        packSessions.delete(msg.channelId);
        completeRecovery(activePack.recoveryId);
      }
    }
    return {
      ...basePlan, action: 'ignore', reason: 'user-ignored',
      reactAllowed: false
    };
  }

  // Allowlist wins over everything else in guilds: no reply, no
  // reaction, no session turn spent, and nothing is recorded —
  // no slang/lore/people/progression/familiarity from here.
  if (!allowed) {
    return { ...basePlan, reason: 'channel-not-allowed' };
  }

  const replyToId = isDM || pinned ? null : await replyToBotId(msg, pool);

  // Access ask: "how do i get this bot" / "can i add jarvis" /
  // directed "invite link?" — one access embed (add the owner +
  // add the bot buttons), never a topic take. Respects interact
  // off, the message budget, and a per-channel cooldown.
  const directedAtBot = isDM || Boolean(wake) || Boolean(namedEntry)
    || mentionedIds.size > 0 || Boolean(replyToId) || Boolean(pinned);
  if ((isDM || c?.interact !== false)
    && isAccessAsk(msg.content, { names: botNames, directed: directedAtBot })) {
    const lastAccess = accessEmbedAt.get(msg.channelId) ?? 0;
    if (now - lastAccess < 60_000
      || (!isDM && !budget.allow(msg.channelId, now))) {
      return { ...basePlan, action: 'ignore', reason: 'access-cooldown' };
    }
    const mentionedAwake = pool.filter((e) => mentionedIds.has(e.discordId)
      && !sleeping.has(e.id));
    const entry = (namedEntry && !sleeping.has(namedEntry.id)
      ? namedEntry : null)
      ?? mentionedAwake[0]
      ?? electResponder(awake.length ? awake : pool, { lastSpokeAt })
      ?? pool[0];
    if (entry) {
      accessEmbedAt.set(msg.channelId, now);
      pruneMap(accessEmbedAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
      return {
        ...basePlan, action: 'access', reason: 'access-ask',
        targetBotId: entry.id,
        targetLabel: entry.label ?? entry.rec?.label ?? null,
        asleepTarget: sleeping.has(entry.id)
      };
    }
  }

  const partnerKey = `${msg.channelId}:${msg.author.id}`;
  const recent = partner.get(partnerKey);
  const thread = threads.get(msg.channelId, msg.author.id, now);
  const preferredId = namedEntry?.id
    ?? (recent && now - recent.at < CONTINUITY_MS ? recent.botId : null)
    ?? thread?.botId ?? null;
  const commandLike = isCommandLike(msg.content, config.prefix);

  // Conversation continuity: "cash hi" -> "yo" -> "is Jan ugly"
  // (no name) is still talking to cash. The partner record is set
  // on every bot reply below; here we classify the follow-up
  // before bookkeeping records this message into the thread, so
  // other-human activity counts only what came before it.
  const partnerEntry = recent
    ? pool.find((e) => e.id === recent.botId) ?? null : null;
  const armyDiscordIds = new Set(pool.map((e) => e.discordId).filter(Boolean));
  const mentionsOtherHuman = !isDM && (Boolean(msg.mentions?.everyone)
    || [...(msg.mentions?.users?.keys?.() ?? [])].some((id) =>
      id !== msg.author.id && !armyDiscordIds.has(id)));
  const otherHumanMsgs = isDM ? [] : threadOf(msg.channelId).filter((m) =>
    !m.bot && String(m.authorId) !== String(msg.author.id)
    && now - m.at < 2 * 60_000);
  const continuitySig = isDM || !partnerEntry ? null
    : continuitySignals({
      text: msg.content,
      previousTopic: recent?.topic ?? null,
      topic: extractTopic(msg.content, botNames),
      // Reply-to is one strong signal, never a requirement: plain
      // consecutive messages are the normal continuity path.
      replyToBot: Boolean(replyToId),
      botAskedQuestion: Boolean(recent?.askedQuestion),
      botNames: partnerEntry ? [
        partnerEntry.label, partnerEntry.rec?.label,
        partnerEntry.rec?.displayName, partnerEntry.rec?.discordUsername
      ].filter(Boolean) : [],
      humanNames: [...new Set(otherHumanMsgs.map((m) => m.name).filter(Boolean))]
    });
  const continuity = isDM || pinned || commandLike ? null
    : continuityDecision({
      signals: continuitySig,
      partnerBotId: partnerEntry?.id ?? null,
      lastAt: recent?.at ?? 0,
      now,
      turns: recent?.turns ?? 0,
      question: isQuestion(msg.content),
      ambientWorthy: isAmbientWorthy(msg.content),
      lightTouch,
      mentionsOtherHuman,
      namedOtherBot: Boolean(namedEntry && recent
        && namedEntry.id !== recent.botId),
      stopPhrase: isStopPhrase(msg.content),
      roomAddressed: /^(?:chat|everyone|y'?all|guys|anyone)\b/i
        .test(msg.content.trim()),
      otherHumans: new Set(otherHumanMsgs.map((m) => m.authorId)).size,
      otherHumanMessages: otherHumanMsgs.length,
      partnerAsleep: partnerEntry ? sleeping.has(partnerEntry.id) : false,
      budgetRoom: basePlan.budgetRoom
    });
  if (continuity?.state === 'broken' || continuity?.state === 'expired') {
    partner.delete(partnerKey);
  }

  // Bookkeeping, once per message (shared plan). Commands only get
  // rolling context; everything learned comes from real chat.
  let personFacts = null;
  let threadAnalysis = null;
  let perception = null;
  let dialogue = null;
  let progress = null;
  const announcements = [];
  if (!isDM) {
    contextStore.record(msg.channelId, { speaker: speakerName, text: msg.content, at: now });
    recordThreadMessage(msg.channelId, {
      authorId: msg.author.id, name: speakerName, bot: false,
      text: msg.content, at: now
    });
    threadAnalysis = analyzeThread(threadOf(msg.channelId), { now });
    if (!commandLike) {
      // Outcome learning: this human message may be the response to
      // the last bot line here (laugh = it landed).
      const last = lastBotReply.get(msg.channelId);
      if (last && !last.outcomeRecorded && now - last.at < 10 * 60_000
        && (String(last.userId) === String(msg.author.id)
          || laughScore(msg.content) > 0 || replyToId
          || last.intervention)) {
        recordOutcome(last, {
          userId: msg.author.id, text: msg.content, sentiment
        });
      }
      personFacts = recordPerson(state.people, {
        guildId: msg.guildId, userId: msg.author.id, name: speakerName,
        text: msg.content, at: now
      });
      // Long-term memory (v3.2.0): same allowlist + non-command
      // gating as recordPerson/recordLore above (this block only
      // runs for human guild chat in allowed channels; bots and
      // commands never reach it). Support turns record nothing —
      // recordMemoryLong enforces that from the sentiment.
      try {
        recordMemoryLong(state, {
          guildId: msg.guildId, userId: msg.author.id,
          name: speakerName, text: msg.content, at: now, sentiment
        });
      } catch { /* memory never breaks chat */ }
      const topic0 = extractTopic(msg.content)
        ?? threadAnalysis?.topic
        ?? contextStore.currentTopic(msg.channelId, now);
      if (sysOn('slangLearning')) {
        observeSlang(state, {
          text: msg.content, userId: msg.author.id,
          guildId: msg.guildId, at: now,
          botNames: identities.flatMap((i) => [
            i.label, i.displayName, i.discordUsername, i.username,
            i.globalName, i.nickname, i.guildNickname, ...i.aliases,
            ...i.wakeNames
          ]).filter(Boolean)
        });
      }
      const lore = recordLore(state, {
        channelId: msg.channelId, guildId: msg.guildId,
        userId: msg.author.id, name: speakerName,
        text: msg.content, topic: topic0, at: now
      });
      if (sysOn('advanced')) {
        recordChannelMemory(state, {
          channelId: msg.channelId, guildId: msg.guildId, topic: topic0,
          joke: lore?.joke?.confirmed ? lore.joke.phrase : null,
          event: lore?.event?.text ?? null, at: now
        });
      }
      if (sysOn('converse')) {
        syncFollowUps(state.converse, msg.channelId, threadAnalysis, now);
        // Record the human's debate point when a debate is live.
        const existingDebate = state.converse.debates?.[msg.channelId];
        if (threadAnalysis?.debate?.active
          || (existingDebate && now - (existingDebate.lastAt ?? 0) < 30 * 60_000)) {
          if (existingDebate) {
            recordPoint(state.converse, {
              channelId: msg.channelId, participantId: msg.author.id,
              text: msg.content, name: speakerName, now
            });
          }
        }
      }
      progress = recordHumanProgress(state, {
        guildId: msg.guildId, userId: msg.author.id, name: speakerName,
        source: 'chat', timeZone: config.sleepTz, now
      });
      announcements.push(...(progress?.announcements ?? []));
      perception = callEngine(perceiveMessage, {
        text: msg.content,
        opts: {
          text: msg.content, topic: topic0, speaker: speakerName,
          guildId: msg.guildId, channelId: msg.channelId,
          userId: msg.author.id, now
        }
      });
      dialogue = callEngine(updateDialogueState, {
        state,
        rec: pool.find((e) => e.id === preferredId)?.rec ?? rec,
        text: msg.content,
        opts: {
          state, guildId: msg.guildId, channelId: msg.channelId,
          userId: msg.author.id, botId: preferredId,
          speaker: speakerName, text: msg.content, perception, now
        }
      });
      saveState();
    }
  }

  const vibeNow = isDM ? { humanRate: 0 }
    : channelVibe(contextStore.recent(msg.channelId, 30), now);
  // Ambient scale: vibe + fast-chat back-off + social battery +
  // activity rhythm as a soft factor only. Budget/cooldowns below
  // are untouched by all of it.
  const awakeBattery = awake.length
    ? awake.reduce((n, e) => n + batteryFx(e.rec).replyChanceScale, 0) / awake.length
    : 1;
  const rhythmBot = awake[0]?.rec ?? rec;
  const rhythm = sysOn('realism')
    ? activityRhythm(realismProfileFor(profileOf(rhythmBot)), now, config.sleepTz)
    : { onlineChance: 0.6 };
  const ambientScale = vibeScale(vibe).ambient * backoffScale(vibeNow.humanRate)
    * awakeBattery * (0.7 + rhythm.onlineChance * 0.6);
  const game = !isDM && wake && c?.interact !== false
    ? parseGameTrigger(wakeText) : null;
  const retention = wake && !commandLike
    ? parseRetentionTrigger(wakeText) : null;

  let verdict = decideInteraction({
    isBot: false,
    isDM,
    commandLike,
    interact: isDM ? true : c.interact !== false,
    replyMode: Boolean(c?.reply),
    session: Boolean(pinned),
    stopPhrase: isStopPhrase(msg.content),
    replyToArmyBot: Boolean(replyToId),
    wake,
    mentioned: mentionedIds.size > 0,
    ambientWorthy: isAmbientWorthy(msg.content),
    question: isQuestion(msg.content),
    roll: Math.random() / Math.max(0.05, ambientScale),
    ambientReady: now >= (ambientNextAt.get(msg.channelId) ?? 0),
    userCooldownReady: cooldownReady,
    continuity,
    continuityRoll: Math.random(),
    // Two+ other humans mid-conversation and this message isn't
    // thrown to the room: ambient stays out (humans center).
    humanConversation: !isDM && otherHumanMsgs.length >= 2
      && new Set(otherHumanMsgs.map((m) => m.authorId)).size >= 1
      && !/^(?:chat|everyone|y'?all|guys|anyone)\b/i
        .test(msg.content.trim())
  });

  if (verdict.reason === 'ambient'
    && (lightTouch || greetingRecentlyAnswered(msg.channelId, now))) {
    verdict = {
      action: 'ignore',
      reason: lightTouch ? 'greeting-light-touch' : 'greeting-just-answered',
      target: null
    };
  }

  // Directed-at-bot rescue: bursts ("Shut"+"Up"), third-person about
  // the bot ("can cash die"), abbrevs ("dttm cash"), second-person
  // after the bot spoke — people talking TO the bot without reply.
  if (verdict.action === 'ignore' && !isDM && c?.interact !== false
    && !['command', 'user-cooldown', 'stop'].includes(verdict.reason)
    && awake.length && budget.allow(msg.channelId, now)) {
    const recentMsgs = (threadMessages.get(msg.channelId) ?? [])
      .filter((m) => now - m.at < 60_000)
      .map((m) => ({ authorId: m.authorId, text: m.text, at: m.at }));
    const directed = directedScore({
      text: msg.content, messages: recentMsgs,
      botNames, authorId: msg.author.id,
      lastPartner: partnerEntry ? { botId: partnerEntry.id } : null,
      channelActive: recentMsgs.length >= 3, now
    });
    if (directed.directed) {
      verdict = { action: 'reply', reason: 'directed', target: 'continuity' };
      if (directed.mergedText && directed.burstCount > 1) {
        basePlan.directedText = directed.expandedText || directed.mergedText;
      } else if (directed.abbreviations?.length) {
        basePlan.directedText = directed.expandedText || null;
      }
      basePlan.directed = directed;
    }
  }

  const plan = {
    ...basePlan, ...verdict,
    person: personFacts?.person ?? null,
    personFacts,
    topic: extractTopic(msg.content) ?? threadAnalysis?.topic
      ?? (isDM ? null : contextStore.currentTopic(msg.channelId, now)),
    // Topic pivot: follow the new thing cleanly — no old-topic
    // callback dragged into the answer. And no callback at all
    // unless THIS message's own topic matches the memory: the
    // strongest remembered like is not relevant to every message.
    callback: continuity?.topicShift ? null
      : !personFacts || !extractTopic(msg.content) ? null
      : callbackFor(personFacts.person, Math.random,
        extractTopic(msg.content)),
    announcements, progress, perception, dialogue,
    continuity,
    dialogueUpdated: Boolean(dialogue),
    threadAnalysis,
    recentLines: isDM ? [] : threadOf(msg.channelId).slice(-12),
    loreSummary: isDM ? ''
      : channelLoreSummary(state, msg.channelId, { guildId: msg.guildId }),
    channelMemorySummary: isDM || !sysOn('advanced') ? ''
      : channelMemorySummaryFor(state, msg.channelId, msg.guildId)
  };

  // Wake-word retention: jarvis profile [@user] / leaderboard /
  // check-in. Not a prefix command, so no duplicate handling.
  if (retention && (isDM || c?.interact !== false)) {
    const profileReady = msg.author.id === config.ownerId
      || now >= (profileNextAt.get(msg.author.id) ?? 0);
    if (profileReady && (isDM || budget.allow(msg.channelId, now))) {
      const entry = (namedEntry && !sleeping.has(namedEntry.id) ? namedEntry : null)
        ?? electResponder(awake.length ? awake : pool, { preferredId, lastSpokeAt });
      if (entry) {
        profileNextAt.set(msg.author.id, now + 20_000);
        pruneMap(profileNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
        return {
          ...plan, action: 'retention', reason: `retention:${retention.kind}`,
          targetBotId: entry.id, retention, pool: awake,
          targetLabel: entry.label ?? entry.rec?.label ?? null,
          asleepTarget: sleeping.has(entry.id)
        };
      }
    }
    return { ...plan, action: 'ignore', reason: 'retention-cooldown' };
  }

  // Pack mode: self-volunteer only ("jarvis pack me" / "roast me").
  // Non-owners can never pack somebody else; owner uses !pack.
  const packTrigger = !isDM && wake && c?.interact !== false
    ? parsePackTrigger(wakeText) : null;
  if (packTrigger && !packSessions.has(msg.channelId)) {
    const entry = (namedEntry && !sleeping.has(namedEntry.id) ? namedEntry : null)
      ?? electResponder(awake, { preferredId, lastSpokeAt });
    if (entry) {
      const gameProgress = recordHumanProgress(state, {
        guildId: msg.guildId, userId: msg.author.id, name: speakerName,
        source: 'gamePlay', botId: entry.id, timeZone: config.sleepTz, now
      });
      plan.announcements.push(...(gameProgress?.announcements ?? []));
      saveState();
      return {
        ...plan, action: 'pack', reason: 'pack:self',
        targetBotId: entry.id, pool: awake,
        targetLabel: entry.label ?? entry.rec?.label ?? null,
        asleepTarget: sleeping.has(entry.id),
        packTarget: {
          id: msg.author.id, name: speakerName,
          likes: (personFacts?.person?.likes ?? []).map((l) => l.value)
        }
      };
    }
  }
  // Target talking back mid-pack: clapbacks queue, stop/upset ends.
  const activePack = packSessions.get(msg.channelId);
  if (activePack && activePack.targetId === msg.author.id && !isDM) {
    const result = activePack.session.onTargetMessage(msg.content);
    if (result.ended) {
      packSessions.delete(msg.channelId);
      completeRecovery(activePack.recoveryId);
      const entry = electResponder(awake.length ? awake : pool, { preferredId, lastSpokeAt });
      if (entry && result.line) {
        return {
          ...plan, action: 'pack-end', reason: `pack:${result.kind}`,
          targetBotId: entry.id, packLine: result.line.text, pool,
          targetLabel: entry.label ?? entry.rec?.label ?? null,
          asleepTarget: sleeping.has(entry.id),
          packEndedKind: result.kind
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
      const gameProgress = recordHumanProgress(state, {
        guildId: msg.guildId, userId: msg.author.id, name: speakerName,
        source: 'gamePlay', botId: entry.id, timeZone: config.sleepTz, now
      });
      plan.announcements.push(...(gameProgress?.announcements ?? []));
      saveState();
      return {
        ...plan, action: 'game', reason: `game:${game.game}`,
        targetBotId: entry.id, game, pool: awake,
        targetLabel: entry.label ?? entry.rec?.label ?? null,
        asleepTarget: sleeping.has(entry.id)
      };
    }
  }
  // Greeting decision (welcome back / new person / first today).
  // welcomeBack control off = no greeting theatrics for them.
  if (personFacts && c?.interact !== false
    && userControls.welcomeBack !== false) {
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
  else if (verdict.target === 'continuity') entry = partnerEntry;
  else if (verdict.target === 'label') {
    entry = entryForNameCall(pool, wake) ?? namedEntry;
  } else if (verdict.target === 'mentioned') {
    const mentioned = pool.filter((e) => mentionedIds.has(e.discordId));
    const mentionedAwake = mentioned.filter((e) => !sleeping.has(e.id));
    entry = electResponder(
      mentionedAwake.length ? mentionedAwake : mentioned,
      { preferredId, lastSpokeAt });
  } else entry = electResponder(awake.length ? awake : pool, { preferredId, lastSpokeAt });

  // A named bot outranks generic election ("jarvis ask friday" ->
  // friday answers). Other named bots add a brief answer ONLY for a
  // real question/topic — never for a greeting/name-call/smalltalk,
  // where the one addressed bot answers alone. Cap 3 named bots
  // total, budget-checked. Direct address only; sessions/DMs one-bot.
  if (!isDM && namedEntry
    && ['wake', 'wake-label', 'mention', 'reply-to'].includes(verdict.reason)) {
    if (verdict.reason === 'wake' || verdict.reason === 'wake-label') {
      entry = namedEntry;
    }
    const extras = hasRealTopic(msg.content, botNames) ? namedEntries
      .filter((e) => e.id !== entry?.id
        && (!sleeping.has(e.id)
          || (isOwner
            && sleepStateById.get(String(e.id))?.reason === 'off-schedule')))
      .slice(0, 2)
      : [];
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
    // Owner direct-call schedule bypass: an off-duty bot (per-bot
    // schedule, reads as asleep) still answers the owner by name /
    // mention / DM with a real reply, not a groggy line. Sleep-
    // window sleep keeps the groggy rule below.
    const entrySleep = sleepStateById.get(String(entry.id));
    if (direct && entrySleep?.reason === 'off-schedule'
      && shouldBypassSchedule({ isOwner, directCall: true })) {
      plan.scheduleBypass = true;
    } else if (verdict.reason === 'continuity') {
      // Partner fell asleep/off-schedule between classification and
      // resolution: gates win, no substitute hijacks the thread.
      return { ...plan, action: 'ignore', reason: 'continuity-asleep' };
    } else if (!direct) {
      const substitute = electResponder(awake, { preferredId, lastSpokeAt });
      if (!substitute) return { ...plan, action: 'ignore', reason: 'asleep' };
      entry = substitute;
    } else {
      const groggy = groggyDecision({ isOwner: msg.author.id === config.ownerId });
      if (!groggy.reply) {
        return {
          ...plan, action: 'ignore', reason: 'asleep', reactAllowed: false,
          targetBotId: entry.id,
          targetLabel: entry.label ?? entry.rec?.label ?? null,
          asleepTarget: true
        };
      }
      userCooldown.set(msg.author.id, now);
      hits.push(now);
      userHits.set(msg.author.id, hits);
      lastSpokeAt.set(entry.id, now);
      return {
        ...plan, action: 'groggy', reason: `groggy:${groggy.reason}`,
        targetBotId: entry.id, groggyText: groggyLine(),
        targetLabel: entry.label ?? entry.rec?.label ?? null,
        asleepTarget: true
      };
    }
  }

  // Ambient replies must also pass the humans-stay-center gates:
  // bot share, fast human flow, serious thread, battery, entry
  // cooldown. Direct address is exempt (a human asked).
  if (verdict.reason === 'ambient' && sysOn('converse') && threadAnalysis) {
    const decision = entryDecision(threadAnalysis, entry.rec, {
      channelAllowed: true, interact: true, vibe,
      personality: profileOf(entry.rec),
      battery: batteryFx(entry.rec).battery,
      cooldownUntil: entryNextAt.get(msg.channelId) ?? 0,
      opinionScore: plan.topic
        ? opinionFor(state.botSocial, entry.rec, plan.topic) : null,
      rng: () => 0
    });
    if (!decision.join) {
      return {
        ...plan, action: 'ignore', reason: `converse:${decision.reason}`,
        reactAllowed: Boolean(c?.react)
      };
    }
    plan.entryStyle = decision.style;
    entryNextAt.set(msg.channelId, now + 90_000);
  }

  plan.targetBotId = entry.id;
  plan.targetLabel = entry.label ?? entry.rec?.label ?? null;
  plan.asleepTarget = sleeping.has(entry.id);
  plan.budgetBypassed = !plan.budgetRoom
    && ['wake', 'wake-label', 'mention', 'reply-to', 'dm', 'session']
      .includes(verdict.reason);
  plan.text = brainText(msg, cleanText(msg, pool,
    plan.directedText ?? (wake ? wake.text : msg.content)));

  // Per-bot familiarity/tone/absence, daily goal, person sentiment.
  if (!isDM && sysOn('advanced')) {
    const fam = recordFamiliarity(state, {
      botId: entry.id, guildId: msg.guildId, userId: msg.author.id,
      name: speakerName, topic: plan.topic, at: now
    });
    plan.familiarity = fam;
    plan.absenceLine = continuity?.topicShift
      || userControls.welcomeBack === false
      ? null
      : absenceLine(fam, { name: speakerName });
    const goal = goalFor(state, entry.rec, { timeZone: config.sleepTz });
    plan.goal = goal;
    if (personFacts?.isNew) goalHooks(entry.rec, 'make-friend');
    if (goal?.type === 'catchphrase' && goal.target
      && msg.content.toLowerCase().includes(String(goal.target).toLowerCase())) {
      goalHooks(entry.rec, 'catchphrase');
    }
    const sentimentKind = personSentimentKind(msg.content,
      identities.flatMap((i) => [i.label, i.discordUsername, i.nickname]).filter(Boolean));
    if (sentimentKind) {
      recordPersonSentiment(state, {
        botId: entry.id, guildId: msg.guildId, userId: msg.author.id,
        name: speakerName, kind: sentimentKind, at: now
      });
      experience(entry.rec,
        sentimentKind === 'insult' ? 'insulted' : 'complimented');
    }
    noteChatActivity(state, entry.id);
    saveState();
  }

  // Named/direct pull-in joins a live debate on a consistent side.
  if (!isDM && sysOn('converse') && threadAnalysis?.debate?.active
    && ['wake', 'wake-label', 'mention', 'reply-to'].includes(verdict.reason)
    && sentiment.mood !== 'venting' && sentiment.mood !== 'sad') {
    const topic = threadAnalysis.topic ?? plan.topic ?? 'this';
    const relationships = {};
    for (const p of threadAnalysis.participants ?? []) {
      if (!p.bot && sysOn('advanced')) {
        relationships[p.id] = familiarityFor(state, {
          botId: entry.id, guildId: msg.guildId, userId: p.id
        }).sentiment;
      }
    }
    const joined = startOrJoinDebate(state.converse, {
      channelId: msg.channelId, topic, bot: entry.rec,
      opinionScore: opinionFor(state.botSocial, entry.rec, topic),
      relationships, personality: profileOf(entry.rec), now
    });
    if (joined.debate) {
      plan.debate = {
        topic, stance: joined.stance, debate: joined.debate,
        summary: debateSummary(state, topic,
          { channelId: msg.channelId, guildId: msg.guildId })
      };
      closeLoop('debate', {
        guildId: msg.guildId, channelId: msg.channelId, topic
      });
      saveState();
    }
  }

  // Reserve the side effects.
  if (verdict.action === 'end-session') {
    endSession(msg.channelId, msg.author.id);
  } else if (verdict.reason === 'session') {
    pinned.left--;
    pinned.expires = now + SESSION_TTL;
    if (pinned.left <= 0) endSession(msg.channelId, msg.author.id);
  }
  if (['dm', 'reply-to', 'wake', 'wake-label', 'mention', 'continuity']
    .includes(verdict.reason)) {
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
  partner.set(partnerKey, {
    botId: entry.id, at: now,
    // Continuity turns decay probability; any direct address (or a
    // different bot) resets the chain. Topic/asked-question are
    // refined by noteBotMessage once the reply text exists.
    turns: verdict.reason === 'continuity' && recent?.botId === entry.id
      ? (recent.turns ?? 0) + 1 : 0,
    topic: plan.topic ?? recent?.topic ?? null,
    askedQuestion: false
  });
  pruneMap(partner, { maxAgeMs: CONTINUITY_MS, maxSize: CLAIM_MAX, now });
  return plan;
}

// One shared plan per human message, keyed by message id — but a
// plan computed from an empty/limited view must never poison a
// handler that can see the content. Limited army handlers defer
// before planning now; this guard is the belt to that suspenders:
// if a cached plan was made without content and a contentful view
// arrives (mother/full bot), replan from the real text.
function sharedPlan(client, rec, msg, { source = 'army', limited = false } = {}) {
  pruneMap(plans, { maxAgeMs: PLAN_TTL, maxSize: CLAIM_MAX });
  const contentful = Boolean(String(msg.content ?? '').trim())
    || Boolean(msg.attachments?.size);
  let entry = plans.get(msg.id);
  if (entry && !entry.contentful && contentful) {
    log.debug(`wake replan ${msg.id}: cached plan had no content`
      + ` (${entry.source}${entry.limited ? '/limited' : ''}),`
      + ` replanning from ${source} view`);
    entry = null;
    plans.delete(msg.id);
  }
  if (!entry) {
    entry = {
      at: Date.now(), contentful, source, limited: Boolean(limited),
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
  // Scoped own bot: home server only, never DMs.
  if (!botAllowedInGuild(store.byId(rec.id) ?? rec, msg.guildId ?? null)) {
    return;
  }
  if (msg.author.bot) {
    if (msg.author.id === client.user.id || !msg.guildId) return;
    // Bot-chain stays army-only (mother never drives bot messages),
    // but a limited/empty-content handler must not burn the chain
    // claim on a message it cannot read — a full bot may chain.
    const botLimited = Boolean(store.byId(rec.id)?.limited ?? rec.limited);
    if ((botLimited || !String(msg.content ?? '').trim())
      && !msg.mentions?.users?.has?.(client.user.id)) return;
    if (!gateAllows(msg.guildId, msg.channelId)) return;
    // Replies to humans are interaction, not banter fodder.
    if (msg.reference?.messageId) return;
    // Our own banter/convo/chime lines never feed the chain — that is
    // how bot-to-bot talk loops forever.
    const tracked = botMessages.get(msg.id);
    if (tracked && tracked.kind !== 'reply') return;
    if (/^\*\*[^*]+:\*\*/.test(msg.content ?? '')) return; // labelled fallback lines
    const c = cfg(msg.channelId, msg.guildId);
    if (!banterAllowed(c, { humanActive: humanActive(msg.channelId) })) return;
    if (isLightTouchText(msg.content)
      || greetingRecentlyAnswered(msg.channelId)) return;
    // Record the bot line once (every army handler sees it).
    if (claim(reactCount, `botmsg:${msg.id}`, 1)) {
      contextStore.record(msg.channelId, {
        speaker: msg.author.username, text: msg.content, bot: true
      });
      recordThreadMessage(msg.channelId, {
        authorId: msg.author.id, name: msg.author.username,
        bot: true, text: msg.content
      });
    }
    const thread = analyzeThread(threadOf(msg.channelId));
    if (thread.botShare > 0.4 && thread.messages.length >= 5) return;
    if (thread.humanFlowRate > 10 && thread.humanCount >= 3) return;
    // One bot answers a bot message, sometimes, with a channel
    // cooldown — lively, never a pile-on. Claim before speaking so
    // every other bot handler for this message stands down.
    const now = Date.now();
    if (now < (botChainNextAt.get(msg.channelId) ?? 0)) return;
    // Content-aware odds: a bot question/take invites one reply,
    // a filler bot line ("real") dies there. Flat chance made
    // bots answer acks and ignore actual takes equally.
    const chainChance = botChainChance({
      text: msg.content, botShare: thread.botShare,
      humanFlowRate: thread.humanFlowRate, base: BOT_CHAIN_CHANCE
    });
    if (Math.random() >= chainChance * batteryFx(rec).replyChanceScale) return;
    if (isAsleep(rec.id) || batteryFx(rec).needsBreak) return;
    if (!claim(reactCount, `chain:${msg.id}`, 1)) return;
    if (!maySpeak(rec, 6000)) return;
    botChainNextAt.set(msg.channelId, now + BOT_CHAIN_COOLDOWN_MS);
    pruneMap(botChainNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
    const pool = poolFor(client, rec);
    const authorEntry = pool.find((e) => e.discordId === msg.author.id);
    const reply = await line(client, rec, msg, msg.content, {
      replyTo: false, kind: 'chain',
      plan: {
        speakerName: msg.author.username, sentiment: readSentiment(msg.content),
        topic: extractTopic(msg.content), vibe: c.vibe,
        recentLines: threadOf(msg.channelId).slice(-12),
        threadAnalysis: thread,
        approvedSlang: approvedSlangList(msg.guildId),
        loreSummary: channelLoreSummary(state, msg.channelId,
          { guildId: msg.guildId }),
        channelMemorySummary: sysOn('advanced')
          ? channelMemorySummaryFor(state, msg.channelId, msg.guildId) : ''
      }
    });
    if (reply && authorEntry) {
      castHooks([rec, authorEntry.rec], 'banter',
        c.vibe === 'chaotic' ? 'chaoticChat' : 'chillChat');
      goalHooks(rec, 'roast-rival', { targetId: authorEntry.id });
    }
    return;
  }

  // Human message, army handler. Routing + claim are synchronous
  // (no await above this point in the human path) so mother and
  // army handlers cannot both win treatment of one message.
  const fresh = store.byId(rec.id);
  const limited = Boolean(fresh?.limited ?? rec.limited);
  const mentionedSelf = Boolean(client.user?.id
    && msg.mentions?.users?.has?.(client.user.id));
  const replyToArmyBot = Boolean(msg.reference?.messageId
    && botMessages.has(msg.reference.messageId));
  const decision = motherDriveDecision({
    source: 'army', isDM: !msg.guildId, authorBot: false,
    content: msg.content ?? '', limited, mentionedSelf, replyToArmyBot,
    isOwner: msg.author.id === config.ownerId, prefix: config.prefix,
    claimedBy: treatmentClaimedBy(msg.id)
  });
  if (decision.action === 'defer' || decision.action === 'stand-down') {
    // Limited/empty view: never plan, never claim — mother (who has
    // Message Content) drives instead. Already-claimed: the winner
    // is driving; this handler stands down.
    recordStanddown({
      source: 'army', handlerBotLabel: rec.label, limited,
      msg, decision, client, rec
    });
    return;
  }
  if (!decision.drive) {
    // Owner prefix command: index routes it on mother; recording it
    // would also overwrite the wake decision !whynot explains.
    log.debug(`wake army/${rec.label} skip (${decision.reason})`);
    return;
  }
  if (!claimMessageForTreatment(msg.id, 'army')) {
    recordStanddown({
      source: 'army', handlerBotLabel: rec.label, limited, msg,
      decision: { action: 'stand-down', reason: 'already-claimed' },
      client, rec
    });
    return;
  }
  await driveHumanMessage({ source: 'army', client, rec, msg, limited });
}

// Mother-driven guild chat. Mother has MessageContent even when
// army apps do not, so she drives every human guild message through
// the same plan/election/treatment; the named/elected bot then
// sends through its OWN client/channel (never as mother). DMs stay
// army-client driven, bot-authored messages stay army-only (the
// bot-chain logic dedupes itself), and prefix/command-shaped
// messages are index's to route. Exactly-once against army
// handlers via claimMessageForTreatment: if a full army handler
// claimed first, mother stands down, and vice versa.
export async function onMotherMessage(mother, msg) {
  if (!msg?.author || msg.author.bot) return null;
  const decision = motherDriveDecision({
    source: 'mother', isDM: !msg.guildId, authorBot: false,
    content: msg.content ?? '',
    isOwner: msg.author.id === config.ownerId, prefix: config.prefix,
    claimedBy: treatmentClaimedBy(msg.id)
  });
  if (decision.action === 'stand-down') {
    recordStanddown({
      source: 'mother', handlerBotLabel: 'mother', limited: false,
      msg, decision, client: mother, rec: null
    });
    return null;
  }
  if (!decision.drive) {
    log.debug(`wake mother skip (${decision.reason})`);
    return null;
  }
  if (!claimMessageForTreatment(msg.id, 'mother')) {
    recordStanddown({
      source: 'mother', handlerBotLabel: 'mother', limited: false, msg,
      decision: { action: 'stand-down', reason: 'already-claimed' },
      client: mother, rec: null
    });
    return null;
  }
  const pool = poolFor(mother, null, msg.guildId ?? null);
  if (!pool.length) {
    recordWakeDecision({
      msgId: msg.id, guildId: msg.guildId, channelId: msg.channelId,
      authorId: msg.author.id,
      authorName: msg.member?.displayName ?? msg.author.username,
      isOwner: msg.author.id === config.ownerId,
      contentPreview: String(msg.content ?? '').replace(/\s+/g, ' ')
        .trim().slice(0, 120),
      source: 'mother', handlerBotLabel: 'mother', limited: false,
      parseWake: sanitizeWakeParse(
        parseWake(msg.content ?? '', [], { guildId: msg.guildId })),
      parseNameCalls: sanitizeNameCalls(
        parseNameCalls(msg.content ?? '', [], { guildId: msg.guildId })),
      action: 'ignore', reason: 'no-pool-online',
      interact: state.channels?.[msg.channelId]?.interact !== false
        && state.interactDefault !== false,
      allowlisted: gateAllows(msg.guildId, msg.channelId),
      sent: false, error: 'no army bots online'
    });
    return null;
  }
  // Driver rec only seeds plan fallbacks (dialogue/rhythm); election
  // itself is by name/continuity/last-spoke, never driver-biased.
  return driveHumanMessage({
    source: 'mother', client: mother, rec: pool[0].rec, msg,
    limited: false
  });
}

// Defer/stand-down diagnostic record (debug-logged; never replaces
// the driving decision in lastWakeDecision()).
function recordStanddown({
  source, handlerBotLabel, limited, msg, decision, client, rec
}) {
  if (!msg.guildId) return;
  let diagWake = null;
  let diagNameCalls = [];
  try {
    const identities = poolFor(client, rec)
      .map((e) => identityForEntry(e, msg));
    diagWake = sanitizeWakeParse(
      parseWake(msg.content ?? '', identities, { guildId: msg.guildId }));
    diagNameCalls = sanitizeNameCalls(
      parseNameCalls(msg.content ?? '', identities, { guildId: msg.guildId }));
  } catch { /* diagnostics must never break routing */ }
  const channelCfg = state.channels?.[msg.channelId];
  recordWakeDecision({
    msgId: msg.id, guildId: msg.guildId, channelId: msg.channelId,
    authorId: msg.author.id,
    authorName: msg.member?.displayName ?? msg.author.username,
    isOwner: msg.author.id === config.ownerId,
    contentPreview: String(msg.content ?? '').replace(/\s+/g, ' ')
      .trim().slice(0, 120),
    source, handlerBotLabel, limited: Boolean(limited),
    parseWake: diagWake, parseNameCalls: diagNameCalls,
    action: decision.action, reason: decision.reason,
    targetLabel: diagNameCalls[0]?.label ?? diagWake?.label ?? null,
    interact: channelCfg ? channelCfg.interact !== false
      : state.interactDefault !== false,
    allowlisted: gateAllows(msg.guildId, msg.channelId),
    sent: false
  });
}


// The one human-message treatment path, whoever claimed it: shared
// plan, wake-decision record, then treatment by the elected/named
// bot through its own client. Returns the plan (or null).
async function driveHumanMessage({ source, client, rec, msg, limited = false }) {
  if (!msg.guildId || gateAllows(msg.guildId, msg.channelId)) {
    noteHumanActivity(msg.channelId, msg.content, msg.guildId ?? null);
  }
  if (!msg.author.bot && (!msg.guildId || gateAllows(msg.guildId, msg.channelId))) {
    try {
      recordInteraction(state, {
        userId: msg.author.id, guildId: msg.guildId ?? null,
        name: msg.member?.displayName ?? msg.author.username,
        text: msg.content, botLabel: rec?.label ?? null
      });
    } catch { /* memory never breaks chat */ }
  }
  const plan = await sharedPlan(client, rec, msg, { source, limited });
  const record = msg.guildId ? recordWakeDecision({
    msgId: msg.id, guildId: msg.guildId, channelId: msg.channelId,
    authorId: msg.author.id,
    authorName: plan?.speakerName
      ?? msg.member?.displayName ?? msg.author.username,
    isOwner: plan?.isOwner ?? msg.author.id === config.ownerId,
    contentPreview: String(msg.content ?? '').replace(/\s+/g, ' ')
      .trim().slice(0, 120),
    source,
    handlerBotLabel: source === 'mother' ? 'mother' : rec.label,
    limited: Boolean(limited),
    parseWake: plan?.diagWake ?? null,
    parseNameCalls: plan?.diagNameCalls ?? [],
    action: plan?.action ?? 'ignore',
    reason: plan?.reason ?? 'plan-failed',
    targetBotId: plan?.targetBotId ?? null,
    targetLabel: plan?.targetLabel ?? null,
    interact: plan?.interact ?? null,
    allowlisted: plan?.allowed ?? gateAllows(msg.guildId, msg.channelId),
    asleep: plan?.asleepTarget ?? null,
    cooldownReady: plan?.cooldownReady ?? null,
    budgetRoom: plan?.budgetRoom ?? null,
    budgetBypassed: Boolean(plan?.budgetBypassed),
    continuity: plan?.continuity ?? null
  }) : null;
  if (!plan) {
    finalizeWakeDecision(record, { sent: false, error: 'plan-failed' });
    return null;
  }
  try {
    const sent = await treatPlan({ source, client, rec, msg, plan });
    finalizeWakeDecision(record, { sent });
  } catch (e) {
    log.error('chat treat', e.message);
    finalizeWakeDecision(record, { sent: false, error: e });
  }
  return plan;
}


// Discord-native actions ("ping me", "react skull", "hop in vc"):
// parsed + executed for real instead of riffed on as topics.
const pingLimiter = createPingLimiter({});
async function tryDiscordAction(entry, msg, actingChannel, plan) {
  if (!msg.guildId || !actingChannel) return null;
  if (isTakeoverPaused(takeovers, entry.rec.id, msg.channelId, 'reply')) {
    return null;
  }
  const text = plan.text ?? msg.content ?? '';
  const action = parseDiscordAction(text, {
    botNames: [entry.rec.label, entry.rec.displayName].filter(Boolean)
  });
  const concept = action ? null : discordConceptReply(text);
  if (!action && !concept) return null;
  if (concept) {
    const sent = await actingChannel.send({
      content: concept,
      reply: { messageReference: msg.id, failIfNotExists: false },
      allowedMentions: { parse: [] }
    }).catch(() => null);
    if (sent) budget.record(msg.channelId);
    return Boolean(sent);
  }
  const guild = msg.guild;
  const members = guild?.members?.cache
    ? [...guild.members.cache.values()].map((m) => ({
      id: m.id, name: m.displayName, nickname: m.nickname,
      username: m.user?.username, bot: Boolean(m.user?.bot)
    })) : [];
  const actingGuild = entry.client?.guilds?.cache?.get(msg.guildId)
    ?? guild;
  const roles = actingGuild?.roles?.cache
    ? [...actingGuild.roles.cache.values()].map((r) => ({
      id: r.id, name: r.name, mentionable: r.mentionable,
      memberCount: r.members?.size ?? null,
      permissions: r.permissions?.toArray?.() ?? null,
      position: r.position ?? null, managed: Boolean(r.managed)
    })) : [];
  const botMe = actingGuild?.members?.cache?.get(entry.client.user?.id);
  const authorMember = actingGuild?.members?.cache?.get(msg.author.id)
    ?? msg.member;
  const channels = guild?.channels?.cache
    ? [...guild.channels.cache.values()].map((c) => ({
      id: c.id, name: c.name, type: c.type
    })) : [];
  const ownLast = async () => {
    const fetched = await actingChannel.messages?.fetch({ limit: 20 })
      .catch(() => null);
    if (!fetched) return null;
    return [...fetched.values()]
      .find((m) => m.author?.id === entry.client.user?.id) ?? null;
  };
  const result = await executeDiscordAction(action, {
    channelId: msg.channelId, guildId: msg.guildId,
    authorId: msg.author.id,
    authorName: msg.member?.displayName ?? msg.author.username,
    referencedMessageId: msg.reference?.messageId ?? null,
    members, roles, channels, pingLimiter,
    botHighestRolePosition: botMe?.roles?.highest?.position ?? null,
    memberRoleIds: authorMember?.roles?.cache
      ? [...authorMember.roles.cache.keys()] : [],
    assignRole: async ({ roleId, userId }) => {
      const member = await actingGuild.members.fetch(userId);
      await member.roles.add(roleId, 'jarvis-army role request');
    },
    isBlacklisted: (id) => !gateAllows(msg.guildId, id),
    audit: (a) => logEvent('discord-action',
      { bot: entry.rec.label, detail: `${a.action} ok=${a.ok}` }),
    // People only: role mentions are never allowed through.
    send: ({ content, mentions }) => actingChannel.send({
      content,
      allowedMentions: { users: mentions ?? [], roles: [] }
    }),
    react: async ({ emoji, messageId }) => {
      const target = messageId
        ? await actingChannel.messages.fetch(messageId).catch(() => null)
        : msg;
      const view = target?.channel?.client === entry.client ? target
        : await actingChannel.messages.fetch(target?.id ?? msg.id)
          .catch(() => null);
      if (!view) throw new Error('no message to react to');
      await view.react(emoji);
    },
    replyTo: async ({ text: t, messageId }) => {
      await actingChannel.send({
        content: t || 'yo',
        reply: { messageReference: messageId ?? msg.id, failIfNotExists: false },
        allowedMentions: { parse: [] }
      });
    },
    editOwn: async ({ text: t }) => {
      const own = await ownLast();
      if (!own) throw new Error('nothing of mine to edit');
      await own.edit({ content: t, allowedMentions: { parse: [] } });
    },
    deleteOwn: async () => {
      const own = await ownLast();
      if (!own) throw new Error('nothing of mine to delete');
      await own.delete();
    },
    pin: async ({ messageId }) => {
      const target = await actingChannel.messages
        .fetch(messageId ?? msg.id).catch(() => null);
      if (!target) throw new Error('nothing to pin');
      await target.pin();
    },
    unpin: async ({ messageId }) => {
      const target = await actingChannel.messages
        .fetch(messageId ?? msg.id).catch(() => null);
      if (!target) throw new Error('nothing to unpin');
      await target.unpin();
    },
    joinVc: async () => {
      const vcId = msg.member?.voice?.channelId;
      if (!vcId) throw new Error('youre not in vc');
      // Voice gate (not text): allowlisted, or external J2C temp
      // with the asker/human in it. Blacklist/unapproved refuse.
      const hard = !guildApproved(state, msg.guildId)
        || isBlacklisted(state.guilds?.[msg.guildId]?.channelAccess, vcId);
      if (hard || (!voiceGate(state, msg.guildId, vcId)
        && !externalTemps.has(vcId))) {
        if (!hard) adoptExternalTemp({ channelId: vcId, guildId: msg.guildId });
        else throw new Error('missing access');
      }
      await voiceJoin(entry.client, vcId, {
        summonedByOwner: msg.author.id === config.ownerId
      });
    },
    leaveVc: async () => {
      voiceLeave(entry.client, 'asked-to-leave', msg.guildId);
    },
    setMute: async (muted) => {
      const me = guild?.members?.cache?.get(entry.client.user?.id);
      if (!me?.voice?.channelId) throw new Error('not in vc');
      await me.voice.setMute(muted);
    },
    fetchChannelSummary: async (channel) => {
      const ch = await channelFor(entry.client, channel.id, null);
      if (!ch) return null;
      const recent = await ch.messages?.fetch({ limit: 5 }).catch(() => null);
      const count = recent?.size ?? 0;
      return count
        ? `#${channel.name} has ${count} recent messages, last from `
          + `${[...recent.values()][0]?.author?.username ?? 'someone'}`
        : `#${channel.name} is dead rn`;
    },
    listOnline: async () => members
      .filter((m) => !m.bot).slice(0, 15).map((m) => m.name),
    listInVc: async () => (guild?.members?.cache
      ? [...guild.members.cache.values()]
        .filter((m) => m.voice?.channelId && !m.user?.bot)
        .map((m) => m.displayName) : []),
    roleInfo: async (role) => role,
    sendInChannel: async ({ channelId, text: t }) => {
      const ch = await channelFor(entry.client, channelId, null);
      if (!ch) throw new Error('missing access');
      await ch.send({ content: t, allowedMentions: { parse: [] } });
    },
    getSlowmode: async () => actingChannel.rateLimitPerUser ?? 0
  });
  if (result?.reply) {
    const sent = await actingChannel.send({
      content: result.reply,
      reply: { messageReference: msg.id, failIfNotExists: false },
      allowedMentions: { parse: [] }
    }).catch(() => null);
    if (sent) {
      budget.record(msg.channelId);
      noteBotMessage(sent.id, entry.rec.id, 'reply', {
        channelId: msg.channelId, speaker: entry.rec.label,
        text: result.reply, guildId: msg.guildId, userId: msg.author.id
      });
    }
    return Boolean(sent);
  }
  return result?.ok ? true : null;
}

// Treatment: act on the plan exactly once, through the target
// bot's own client/channel. Returns whether anything was sent.
async function treatPlan({ source, client, rec, msg, plan }) {
  const pool = poolFor(client, rec);
  const awake = awakePool(pool);

  // Open chain story: a human line sometimes gets a bot continuation.
  const openStory = gamesRunning.get(msg.channelId);
  if (openStory?.game === 'story' && plan.action === 'ignore'
    && !plan.lightTouch
    && plan.reason !== 'command' && plan.reason !== 'channel-not-allowed'
    && plan.reason !== 'server-not-whitelisted'
    && Math.random() < 0.6
    && awake.length
    && budget.allow(msg.channelId, Date.now())) {
    if (claim(reactCount, `story:${msg.id}`, 1)) {
      const teller = awake.find((e) => e.id === rec.id) ?? awake[0];
      const cast = awake.map((e) => e.rec);
      recordStoryBeat(state, msg.channelId, {
        beat: msg.content, character: plan.speakerName
      });
      const text = nextStoryLine(teller.rec, { cast, prevText: msg.content });
      recordStoryBeat(state, msg.channelId, {
        beat: text, character: teller.rec.label
      });
      saveState();
      const sent = await sendAsBot(teller.client, teller.rec, msg.channel,
        text, 'game', { guildId: msg.guildId, userId: msg.author.id });
      return Boolean(sent);
    }
  }

  if (plan.action === 'ignore') {
    if (msg.guildId && plan.reason !== 'command'
      && plan.reason !== 'channel-not-allowed'
      && plan.reason !== 'server-not-whitelisted') {
      // Repeat mode first (rare), then greetings/proactive, then
      // conversation joining/debate, then progression announcement.
      // Each elects its own sender from the pool; the driver client/
      // rec only seed poolFor, so mother-driving changes nothing.
      if (await maybeRepeat(client, rec, msg, plan)) return true;
      if (plan.reason !== 'user-cooldown' && awake.length) {
        if (await maybeProactive(client, rec, msg, plan)) return true;
        if (await maybeConverse(client, rec, msg, plan)) return true;
      }
      if (await maybeAnnounce(client, rec, msg, plan)) return true;
    }
    // Roll first, claim second — a failed roll must not burn one of
    // the message's reaction slots. The reactor is an awake army
    // bot reacting through its own client, never mother.
    const c = msg.guildId ? cfg(msg.channelId, msg.guildId) : null;
    const reactor = awake.find((e) => e.id === rec.id) ?? awake[0] ?? null;
    if (plan.reactAllowed && c && reactor
      && Math.random() < c.reactRate
      && claim(reactCount, msg.id, MAX_REACTIONS_PER_MSG)) {
      await paceSleep(msg.channelId, Math.random() * 1600);
      const emoji = c.emojis[Math.floor(Math.random() * c.emojis.length)];
      const channel = await channelFor(reactor.client, msg.channelId, null);
      const target = channel?.messages?.fetch
        ? await channel.messages.fetch(msg.id).catch(() => null) : null;
      if (target) await target.react(emoji).catch(() => {});
      else if (source === 'army') await msg.react(emoji).catch(() => {});
    }
    return false;
  }

  // Resolve the acting bot. The driver (mother or whichever army
  // handler claimed) treats the plan; the target sends as itself.
  const entry = pool.find((e) => e.id === plan.targetBotId)
    ?? (plan.targetBotId === rec.id
      ? { id: rec.id, label: rec.label, client, rec } : null);
  if (!entry) {
    log.warn(`wake treat: target ${plan.targetBotId} not in pool`
      + ` (${plan.action}/${plan.reason})`);
    return false;
  }
  const actingChannel = await channelFor(entry.client, msg.channelId,
    msg.channel?.client === entry.client ? msg.channel : null);
  const actingMsg = actingChannel && actingChannel !== msg.channel
    ? messageView(msg, entry.client, actingChannel) : msg;
  const sendDirect = async (text) => {
    if (!actingChannel) return null;
    return actingChannel.send({
      content: stripSendDelimiter(text),
      reply: { messageReference: msg.id, failIfNotExists: false }
    }).catch(() => null);
  };

  if (plan.action === 'forget') {
    const text = 'done, forgot you. clean slate, no hard feelings';
    const sent = await sendDirect(text);
    noteBotMessage(sent?.id, entry.rec.id, 'forget', {
      channelId: msg.channelId, speaker: entry.rec.label, text,
      guildId: msg.guildId ?? null, userId: msg.author.id
    });
    if (msg.guildId && sent) budget.record(msg.channelId);
    return Boolean(sent);
  }

  if (plan.action === 'access') {
    // Access embed: owner username/avatar fetched at runtime,
    // profile + mother-invite link buttons. Plain-text fallback
    // if the embed send is refused for any reason.
    const owner = await fetchOwnerProfile(entry.client, config.ownerId)
      .catch(() => ({ id: config.ownerId, username: null, avatarUrl: null }));
    const motherClientId = accessRuntime().motherClientId;
    let sent = null;
    if (actingChannel) {
      sent = await actingChannel.send({
        ...accessPayload({
          owner, ownerId: config.ownerId, motherClientId,
          builders: ACCESS_BUILDERS
        }),
        reply: { messageReference: msg.id, failIfNotExists: false },
        allowedMentions: { parse: [] }
      }).catch(() => null);
    }
    if (!sent) {
      sent = await sendDirect(accessText({
        ownerId: config.ownerId, ownerUsername: owner.username,
        motherClientId
      }));
    }
    noteBotMessage(sent?.id, entry.rec.id, 'access', {
      channelId: msg.channelId, speaker: entry.rec.label,
      text: 'access embed',
      guildId: msg.guildId ?? null, userId: msg.author.id
    });
    if (msg.guildId && sent) budget.record(msg.channelId);
    return Boolean(sent);
  }

  if (plan.action === 'groggy') {
    const sent = await sendDirect(plan.groggyText);
    noteBotMessage(sent?.id, entry.rec.id, 'reply', {
      channelId: msg.channelId, speaker: entry.rec.label,
      text: plan.groggyText,
      guildId: msg.guildId ?? null, userId: msg.author.id
    });
    if (msg.guildId && sent) budget.record(msg.channelId);
    if (sent) drain(entry.rec, plan.groggyText);
    return Boolean(sent);
  }

  if (plan.action === 'retention') {
    await runRetention(entry.client, entry.rec, actingMsg, plan);
    await maybeAnnounce(client, rec, msg, plan);
    return true;
  }

  if (plan.action === 'game') {
    await runGame(entry.client, entry.rec, actingMsg, plan);
    await maybeAnnounce(client, rec, msg, plan);
    return true;
  }

  if (plan.action === 'pack') {
    const result = await startPack(plan.pool, actingChannel ?? msg.channel,
      plan.packTarget, 10, { starterId: msg.author.id });
    if (result === 'cooldown') {
      await sendAsBot(entry.client, entry.rec, msg.channel,
        'pack cooldown, give it a minute first', 'game',
        { guildId: msg.guildId, userId: msg.author.id });
    }
    await maybeAnnounce(client, rec, msg, plan);
    return result === 'done' || result === 'cooldown';
  }

  if (plan.action === 'pack-end') {
    const sent = await sendAsBot(entry.client, entry.rec, msg.channel,
      plan.packLine, 'game',
      { guildId: msg.guildId, userId: msg.author.id });
    if (sysOn('advanced')) {
      setMood(state, entry.rec.id, 'chill',
        { cause: 'pack ended', intensity: 0.5 });
      saveState();
    }
    return Boolean(sent);
  }

  if (plan.action === 'end-session') {
    const signoff = voiceFor(entry.rec).line('signoff');
    const sent = await sendDirect(signoff);
    noteBotMessage(sent?.id, entry.rec.id, 'reply', {
      channelId: msg.channelId, speaker: entry.rec.label, text: signoff,
      guildId: msg.guildId ?? null, userId: msg.author.id
    });
    if (msg.guildId && sent) budget.record(msg.channelId);
    if (sent) drain(entry.rec, signoff);
    return Boolean(sent);
  }

  // Thread state: short replies resolve against pending options /
  // open questions ("jihad" after a menu, "the second one", "why").
  try {
    const thread = getOrCreateThread(threadStore, {
      userId: msg.author.id, channelId: msg.channelId
    });
    const resolved = resolveShortReply(thread, plan.text ?? msg.content, {});
    if (resolved?.kind === 'option' && resolved.option) {
      plan.text = resolved.query ?? `explain ${resolved.option}`;
      plan.topic = resolved.topic ?? plan.topic;
    } else if (resolved?.kind === 'continue' && resolved.topic) {
      plan.text = `continue about ${resolved.topic}`;
    } else if (resolved?.kind === 'why' && resolved.refersTo) {
      plan.text = `why: ${resolved.refersTo}`;
    }
    noteUserTurn(thread, msg.content, {});
  } catch { /* thread state never breaks chat */ }
  const acted = await tryDiscordAction(entry, msg, actingChannel, plan)
    .catch(() => null);
  if (acted) return true;
  const reply = await line(entry.client, entry.rec, actingMsg, plan.text,
    { replyTo: true, plan });
  // Other bots named in the same message each add a brief answer of
  // their own (planned + budget-checked in planFor, re-checked here).
  if (reply && msg.guildId && plan.alsoBotIds?.length) {
    for (const botId of plan.alsoBotIds) {
      const extra = pool.find((e) => e.id === botId);
      if (!extra || !budget.allow(msg.channelId, Date.now())) continue;
      try {
        await paceSleep(msg.channelId, 900 + Math.random() * 1200);
        const channel = await channelFor(extra.client, msg.channelId, null);
        if (!channel) continue;
        const { text, meta } = await thinkWithMeta(extra.rec, {
          speaker: plan.speakerName, text: plan.text,
          others: pool.filter((e) => e.id !== extra.id).map((e) => e.label),
          contextId: `text:${msg.channelId}`,
          sentiment: plan.sentiment, topic: plan.topic,
          personality: profileOf(extra.rec),
          mood: moodEntryFor(extra.rec),
          vibe: plan.vibe, ownerTrends: state.trends ?? [],
          state, guildId: msg.guildId, channelId: msg.channelId,
          userId: msg.author.id, approvedSlang: plan.approvedSlang,
          recentLines: plan.recentLines, dialogue: plan.dialogue,
          dialogueUpdated: plan.dialogueUpdated,
          perception: plan.perception,
          loreSummary: plan.loreSummary,
          channelMemorySummary: plan.channelMemorySummary,
          familiarity: sysOn('advanced') ? familiarityFor(state, {
            botId: extra.id, guildId: msg.guildId, userId: msg.author.id
          }) : null,
          debate: plan.debate ?? null, directed: true
        });
        await sendAsBot(extra.client, extra.rec, channel,
          shortenLightReply(text, 110), 'name-call', {
            guildId: msg.guildId, userId: msg.author.id, meta,
            sentiment: plan.sentiment
          });
        if (sysOn('advanced')) {
          recordFamiliarity(state, {
            botId: extra.id, guildId: msg.guildId, userId: msg.author.id,
            name: plan.speakerName, topic: plan.topic
          });
          saveState();
        }
      } catch (e) { log.warn('name-call', e.message); }
    }
    castHooks([entry.rec, ...plan.alsoBotIds.map((id) =>
      pool.find((e) => e.id === id)?.rec).filter(Boolean)], 'banter');
  } else if (reply && msg.guildId) {
    await maybeChimeIn(entry.client, entry.rec, actingMsg, reply);
  }
  await maybeAnnounce(client, rec, msg, plan);
  return Boolean(reply);
}

// Dry progression announcements, rate-limited per user and
// budget-checked. One handler claims each message.
async function maybeAnnounce(client, rec, msg, plan) {
  if (!msg.guildId || !plan.announcements?.length) return false;
  if (plan.lightTouch) return false;
  if (!gateAllows(msg.guildId, msg.channelId)) return false;
  const key = `${msg.guildId}:${msg.author.id}`;
  const now = Date.now();
  if (now < (announceNextAt.get(key) ?? 0)) return false;
  if (!budget.allow(msg.channelId, now)) return false;
  if (!claim(reactCount, `announce:${msg.id}`, 1)) return false;
  const pool = awakePool(poolFor(client, rec));
  const entry = pool.find((e) => e.id === rec.id) ?? pool[0];
  if (!entry) return false;
  announceNextAt.set(key, now + 15 * 60_000);
  pruneMap(announceNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  const text = [...new Set(plan.announcements)].slice(0, 2).join(' · ');
  await sendAsBot(entry.client, entry.rec, msg.channel, text, 'announcement',
    { guildId: msg.guildId, userId: msg.author.id });
  return true;
}

// jarvis profile / leaderboard / check-in, answered by the elected
// bot. Progression is per-server; DMs get a dry redirect.
async function runRetention(client, rec, msg, plan) {
  const { retention } = plan;
  if (!msg.guildId) {
    const text = 'profile is per server. say it in chat';
    const sent = await msg.channel.send({
      content: stripSendDelimiter(text),
      reply: { messageReference: msg.id, failIfNotExists: false }
    }).catch(() => null);
    noteBotMessage(sent?.id, rec.id, 'profile', {
      channelId: msg.channelId, speaker: rec.label, text,
      userId: msg.author.id
    });
    drain(rec, text);
    return true;
  }
  if (!sysOn('progression')) {
    await sendAsBot(client, rec, msg.channel, 'progression is off', 'profile',
      { guildId: msg.guildId, userId: msg.author.id });
    return true;
  }
  let text = null;
  if (retention.kind === 'profile') {
    const mentioned = [...(msg.mentions?.users?.values?.() ?? [])]
      .find((u) => !u.bot);
    const targetId = retention.targetId ?? mentioned?.id ?? msg.author.id;
    const targetName = targetId === msg.author.id ? plan.speakerName
      : mentioned?.username
        ?? state.people?.[`${msg.guildId}:${targetId}`]?.name
        ?? retention.targetName ?? 'someone';
    const fam = sysOn('advanced') ? familiarityFor(state, {
      botId: rec.id, guildId: msg.guildId, userId: targetId
    }) : null;
    text = profileCard(state, {
      guildId: msg.guildId, userId: targetId, name: targetName,
      familiarity: fam?.level ?? null
    }).text;
  } else if (retention.kind === 'leaderboard') {
    const rows = leaderboard(state, msg.guildId, { limit: 5 });
    text = rows.length
      ? ['leaderboard', ...rows.map((row) => {
        const name = state.people?.[`${msg.guildId}:${row.userId}`]?.name
          ?? 'someone';
        return `${row.rank}. ${name} — level ${row.level} · ${row.xp} xp · ${row.clout} clout`;
      })].join('\n')
      : 'no stats yet. talk more';
  } else {
    const check = plan.progress?.checkIn;
    const streak = check?.streak ?? 0;
    text = check?.alreadyCheckedIn
      ? `already checked in. streak ${streak} day${streak === 1 ? '' : 's'}`
      : `checked in. streak ${streak} day${streak === 1 ? '' : 's'}`;
  }
  await sendAsBot(client, rec, msg.channel, text, 'profile',
    { guildId: msg.guildId, userId: msg.author.id });
  if (sysOn('advanced')) {
    recordFamiliarity(state, {
      botId: rec.id, guildId: msg.guildId, userId: msg.author.id,
      name: plan.speakerName, topic: plan.topic
    });
    saveState();
  }
  return true;
}

// Conversation joining + debate participation for messages the
// decision table ignored. Humans stay center: entryDecision owns
// bot-share/fast-flow/serious/battery/cooldown gates, one bot
// enters, escalation adds at most one more (debate cap in
// converse.js), and every line references the actual thread.
async function maybeConverse(client, rec, msg, plan) {
  if (!msg.guildId || !sysOn('converse')) return false;
  if (plan.lightTouch || isLightTouchText(msg.content, plan.botNames ?? [])
    || greetingRecentlyAnswered(msg.channelId)) return false;
  const c = cfg(msg.channelId, msg.guildId);
  if (c.interact === false || !gateAllows(msg.guildId, msg.channelId)) {
    return false;
  }
  const now = Date.now();
  const thread = plan.threadAnalysis
    ?? analyzeThread(threadOf(msg.channelId), { now });
  if (!thread || thread.humanCount === 0) return false;
  const pool = awakePool(poolFor(client, rec))
    .filter((e) => e.client?.guilds?.cache?.has(msg.guildId)
      || e.id === rec.id);
  if (!pool.length) return false;
  if (!claim(reactCount, `converse:${msg.id}`, 1)) return false;

  const existingDebate = state.converse.debates?.[msg.channelId] ?? null;
  // Drop a debate that turned personal/overheated/drifted.
  if (existingDebate && (thread.seriousness?.serious
    || (existingDebate.heat ?? 0) >= 0.9
    || (existingDebate.turns ?? 0) > 40)) {
    const summary = debateSummary(state, existingDebate.topic,
      { channelId: msg.channelId, guildId: msg.guildId });
    const drop = dropItDecision(state.converse, {
      channelId: msg.channelId, thread, now
    });
    if (drop.drop) {
      if (summary && sysOn('advanced')) {
        recordChannelMemory(state, {
          channelId: msg.channelId, guildId: msg.guildId,
          topic: existingDebate.topic,
          event: summary.slice(0, 120), at: now
        });
      }
      if (drop.reason !== 'turned-personal') {
        openLoop('debate', {
          guildId: msg.guildId, channelId: msg.channelId,
          topic: existingDebate.topic, text: summary
        });
      }
      saveState();
      if (drop.line && budget.allow(msg.channelId, now)
        && now >= (entryNextAt.get(msg.channelId) ?? 0)) {
        const entry = pool[0];
        entryNextAt.set(msg.channelId, now + 90_000);
        await sendAsBot(entry.client, entry.rec, msg.channel,
          styleLine(drop.line, profileOf(entry.rec),
            { catchphrase: false, emoji: false }),
          'debate', { guildId: msg.guildId, userId: msg.author.id });
        return true;
      }
      return false;
    }
  }

  const roles = assignRoles(pool.map((e) => e.rec),
    Object.fromEntries(pool.map((e) => [e.id, profileOf(e.rec)])));
  const roleRank = { instigator: 0, commentator: 1, reactor: 2, mediator: 3 };
  const debateBotIds = new Set(
    Object.keys(existingDebate?.botSides ?? {}));
  const candidates = [...pool].sort((a, b) => {
    const inDebate = (debateBotIds.has(b.id) ? 1 : 0)
      - (debateBotIds.has(a.id) ? 1 : 0);
    if (inDebate) return inDebate;
    const role = (roleRank[roles[a.id]] ?? 2) - (roleRank[roles[b.id]] ?? 2);
    if (role) return role;
    return batteryFx(b.rec).battery - batteryFx(a.rec).battery;
  });
  const entry = candidates.find((e) => !batteryFx(e.rec).needsBreak)
    ?? candidates[0];
  if (!entry) return false;
  const profile = profileOf(entry.rec);
  const weight = Number(callEngine(learningWeight, {
    state,
    opts: {
      state, guildId: msg.guildId, channelId: msg.channelId,
      userId: msg.author.id, botId: entry.id,
      archetype: profile.archetype
    }
  })) || 1;
  const decision = entryDecision(thread, entry.rec, {
    channelAllowed: true, interact: true, vibe: plan.vibe,
    personality: profile,
    battery: batteryFx(entry.rec).battery,
    cooldownUntil: entryNextAt.get(msg.channelId) ?? 0,
    opinionScore: thread.topic
      ? opinionFor(state.botSocial, entry.rec, thread.topic) : null,
    rng: () => Math.min(0.99, Math.random() / Math.max(0.4, weight))
  });

  if (decision.join && budget.allow(msg.channelId, now)) {
    const isDebate = Boolean(thread.debate?.active || existingDebate);
    let text = null;
    let debateInfo = null;
    if (isDebate && !thread.seriousness?.serious) {
      if (debateBotIds.size >= 4 && !debateBotIds.has(entry.id)) {
        return false;
      }
      const topic = thread.topic ?? existingDebate?.topic ?? plan.topic ?? 'this';
      const relationships = {};
      for (const p of thread.participants ?? []) {
        if (!p.bot && sysOn('advanced')) {
          relationships[p.id] = familiarityFor(state, {
            botId: entry.id, guildId: msg.guildId, userId: p.id
          }).sentiment;
        }
      }
      const joined = startOrJoinDebate(state.converse, {
        channelId: msg.channelId, topic, bot: entry.rec,
        opinionScore: opinionFor(state.botSocial, entry.rec, topic),
        relationships, personality: profile, now
      });
      if (!joined.debate) return false;
      if (!existingDebate) {
        recordPoint(state.converse, {
          channelId: msg.channelId, participantId: msg.author.id,
          text: msg.content, name: plan.speakerName, now
        });
      }
      debateInfo = { ...joined, topic };
      text = concedeLine({ debate: joined.debate, bot: entry.rec })
        ?? rebuttalLine({ debate: joined.debate, bot: entry.rec })
        ?? (Math.random() < 0.4
          ? challengeLine(entry.rec,
            { text: msg.content, name: plan.speakerName })
          : null)
        ?? entryLine({
          style: decision.style, topic, thread, bot: entry.rec
        });
    } else {
      if (thread.humanCount < 2 && !thread.unansweredQuestions?.length) {
        return false;
      }
      text = entryLine({
        style: decision.style, topic: thread.topic, thread, bot: entry.rec
      });
    }
    if (!text) return false;
    entryNextAt.set(msg.channelId, now + 90_000);
    pruneMap(entryNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
    await paceSleep(msg.channelId, Math.min(decision.delayMs ?? 1500, 4000));
    if (!gateAllows(msg.guildId, msg.channelId)) return false;
    const styled = styleLine(text, profile,
      { catchphrase: false, emoji: false });
    const channel = await channelFor(entry.client, msg.channelId, msg.channel);
    await sendAsBot(entry.client, entry.rec, channel, styled,
      debateInfo ? 'debate' : 'entry', {
        guildId: msg.guildId, userId: msg.author.id,
        sentiment: plan.sentiment, targetId: msg.author.id,
        fastLane: Boolean(debateInfo), priority: debateInfo ? 'high' : 'normal',
        meta: {
          category: debateInfo ? 'debate' : 'entry',
          style: decision.style, archetype: profile.archetype
        }
      });
    // Hooks: familiarity, mood, goals, drift, relationships, lore.
    if (sysOn('advanced')) {
      recordFamiliarity(state, {
        botId: entry.id, guildId: msg.guildId, userId: msg.author.id,
        name: plan.speakerName, topic: thread.topic, at: now
      });
      noteChatActivity(state, entry.id);
      if (debateInfo) {
        setMood(state, entry.id, 'salty',
          { cause: 'debate', intensity: 0.45 });
        recordChannelMemory(state, {
          channelId: msg.channelId, guildId: msg.guildId,
          topic: debateInfo.topic, at: now
        });
      }
    }
    if (debateInfo) {
      recordPoint(state.converse, {
        channelId: msg.channelId, participantId: entry.id,
        text: styled, name: entry.rec.label,
        stance: debateInfo.stance, now: Date.now()
      });
      goalHooks(entry.rec, 'defend-take');
      experience(entry.rec, 'nicheExposure', { topic: debateInfo.topic });
      const debateRecs = pool
        .filter((e) => debateInfo.debate.botSides[e.id])
        .map((e) => e.rec);
      if (debateRecs.length > 1) {
        const sides = new Set(debateRecs.map(
          (r) => debateInfo.debate.botSides[r.id]));
        castHooks(debateRecs, sides.size > 1 ? 'debateVs' : 'agreed');
      }
      openLoop('debate', {
        guildId: msg.guildId, channelId: msg.channelId,
        botId: entry.id, userId: msg.author.id, topic: debateInfo.topic
      });
      // Escalation: one more bot, opposite side, only while humans
      // are engaged and the budget allows. Hard cap via converse.
      const escalate = escalateDecision(state.converse, {
        channelId: msg.channelId, thread, now: Date.now()
      });
      if (escalate.escalate && budget.allow(msg.channelId, Date.now())) {
        const second = candidates.find((e) => e.id !== entry.id
          && !debateInfo.debate.botSides[e.id]
          && !batteryFx(e.rec).needsBreak);
        if (second) {
          const joined2 = startOrJoinDebate(state.converse, {
            channelId: msg.channelId, topic: debateInfo.topic,
            bot: second.rec,
            opinionScore: escalate.side === 'for' ? 0.8 : -0.8,
            personality: profileOf(second.rec), now: Date.now()
          });
          const text2 = rebuttalLine({
            debate: joined2.debate, bot: second.rec
          }) ?? entryLine({
            style: 'devils-advocate', topic: debateInfo.topic,
            thread, bot: second.rec
          });
          if (text2) {
            await paceSleep(msg.channelId, 1200 + Math.random() * 1500);
            const channel2 = await channelFor(second.client,
              msg.channelId, msg.channel);
            await sendAsBot(second.client, second.rec, channel2,
              styleLine(text2, profileOf(second.rec),
                { catchphrase: false, emoji: false }),
              'debate', {
                guildId: msg.guildId, userId: msg.author.id,
                targetId: msg.author.id, fastLane: true, priority: 'high',
                meta: {
                  category: 'debate', style: 'escalate',
                  archetype: profileOf(second.rec).archetype
                }
              });
            castHooks([entry.rec, second.rec], 'debateVs');
          }
        }
      }
    } else {
      goalHooks(entry.rec, 'start-topic');
      experience(entry.rec,
        plan.vibe === 'chaotic' ? 'chaoticChat' : 'chillChat');
      if (thread.unansweredQuestions?.length) {
        openLoop('question', {
          guildId: msg.guildId, channelId: msg.channelId,
          botId: entry.id, userId: msg.author.id,
          topic: thread.topic ?? plan.topic,
          text: thread.unansweredQuestions.at(-1)?.text
        });
      }
    }
    saveState();
    return true;
  }

  // Unanswered-question follow-up, sparingly.
  if (!thread.seriousness?.serious
    && now >= (followUpNextAt.get(msg.channelId) ?? 0)
    && budget.allow(msg.channelId, now)) {
    const pending = state.converse.followUps?.[msg.channelId] ?? [];
    const due = pending.some((f) => !f.remindedAt
      && now - f.at >= 10 * 60_000 && now - f.at <= 6 * 60 * 60_000);
    if (due) {
      const hit = followUpDue(state.converse, msg.channelId, now);
      if (hit?.line) {
        followUpNextAt.set(msg.channelId, now + 30 * 60_000);
        pruneMap(followUpNextAt,
          { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
        const channel = await channelFor(entry.client,
          msg.channelId, msg.channel);
        await sendAsBot(entry.client, entry.rec, channel,
          styleLine(hit.line, profile, { catchphrase: false, emoji: false }),
          'follow-up', { guildId: msg.guildId, userId: msg.author.id });
        saveState();
        return true;
      }
    }
  }
  return false;
}

// After a bot answers a human, another bot sometimes adds one line
// reacting to it. Hard caps: chance scaled by vibe/back-off/battery,
// one per minute per channel, bot-share gate, never chains.
async function maybeChimeIn(client, rec, msg, replyText) {
  // The addressed bot already answered; a greeting/name-call/
  // smalltalk gets no second bot, and neither does the minute
  // after a greeting was answered.
  if (isLightTouchText(msg.content) || isLightTouchText(replyText)
    || greetingRecentlyAnswered(msg.channelId)) return;
  // Never chime on a factual Q&A or an ack closure — that was the
  // "eh, meters, boy" pile-on. Silence is the human move.
  try {
    const d = analyzeDiscourse(msg.content, { directed: false });
    if (['question-factual', 'ack', 'greeting', 'farewell', 'thanks']
      .includes(d.speechAct)) return;
  } catch { /* gate never breaks chat */ }
  const c = cfg(msg.channelId, msg.guildId);
  if (c.interact === false || !gateAllows(msg.guildId, msg.channelId)) return;
  const now = Date.now();
  if (now < (chimeNextAt.get(msg.channelId) ?? 0)) return;
  const thread = analyzeThread(threadOf(msg.channelId), { now });
  if (thread.botShare > 0.4 && thread.messages.length >= 5) return;
  if (thread.humanFlowRate > 10 && thread.humanCount >= 3) return;
  if (thread.seriousness?.serious) return;
  const vibeNow = channelVibe(contextStore.recent(msg.channelId, 30), now);
  const chance = CHIME_CHANCE * vibeScale(c.vibe).chime
    * backoffScale(vibeNow.humanRate);
  if (Math.random() >= chance) return;
  if (!budget.allow(msg.channelId, now)) return;
  const pool = awakePool(poolFor(client, rec))
    .filter((e) => e.id !== rec.id && !batteryFx(e.rec).needsBreak);
  if (!pool.length) return;
  const roles = assignRoles(pool.map((e) => e.rec),
    Object.fromEntries(pool.map((e) => [e.id, profileOf(e.rec)])));
  const preferred = pool.filter(
    (e) => ['reactor', 'commentator'].includes(roles[e.id]));
  const choices = preferred.length ? preferred : pool;
  const entry = choices[Math.floor(Math.random() * choices.length)];
  chimeNextAt.set(msg.channelId, now + CHIME_COOLDOWN_MS);
  pruneMap(chimeNextAt, { maxAgeMs: CLAIM_TTL, maxSize: CLAIM_MAX, now });
  try {
    await paceSleep(msg.channelId, 1500 + Math.random() * 2500);
    if (!gateAllows(msg.guildId, msg.channelId)) return;
    const channel = await channelFor(entry.client, msg.channelId, msg.channel);
    if (!channel) return;
    const { text, meta } = await thinkWithMeta(entry.rec, {
      speaker: rec.label, text: replyText,
      others: pool.map((e) => e.label),
      contextId: `text:${msg.channelId}`,
      personality: profileOf(entry.rec), mood: moodEntryFor(entry.rec),
      topic: extractTopic(replyText), vibe: c.vibe,
      ownerTrends: state.trends ?? [], state,
      guildId: msg.guildId, channelId: msg.channelId,
      userId: msg.author.id,
      approvedSlang: approvedSlangList(msg.guildId),
      recentLines: threadOf(msg.channelId).slice(-12),
      role: roles[entry.id] ?? null
    });
    await sendAsBot(entry.client, entry.rec, channel, text, 'chime', {
      guildId: msg.guildId, userId: msg.author.id, meta
    });
    castHooks([rec, entry.rec], 'banter',
      c.vibe === 'chaotic' ? 'chaoticChat' : 'chillChat');
    goalHooks(entry.rec, 'roast-rival', { targetId: rec.id });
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
  const isDM = !msg.guildId;
  // Whitelist is absolute in guilds — even forget-me confirmations
  // (DMs always work for those).
  if (!isDM && !guildApproved(state, msg.guildId)) return null;
  if (!isDM && kind !== 'forget'
    && !gateAllows(msg.guildId, msg.channelId)) return null;
  // Dashboard takeover: owner is driving this bot in this channel
  // by hand, so its auto replies pause (others unaffected).
  if (!isDM && isTakeoverPaused(takeovers, rec.id, msg.channelId, kind)) {
    return null;
  }
  // The acting bot sends through its OWN client/channel. On the
  // mother-driven path msg is mother's view; posting through
  // msg.channel would post as mother. No own channel, no post.
  const channel = await channelFor(client, msg.channelId,
    msg.channel?.client === client ? msg.channel : null);
  if (!channel) {
    log.warn(`line: ${rec.label} has no channel ${msg.channelId}`);
    return null;
  }
  try {
    if (channel.partial) await channel.fetch().catch(() => {});
    const sentiment = plan?.sentiment ?? readSentiment(text);
    const topic = plan?.topic ?? extractTopic(text);
    const profile = profileOf(rec);
    const mood = moodEntryFor(rec);
    nudgeMood(rec, sentiment.mood, kind);
    const fx = batteryFx(rec);
    const realism = sysOn('realism');
    const rProfile = realismProfileFor(profile);
    // Long incoming messages take a beat to read first.
    if (realism && String(text ?? '').length > 140) {
      await paceSleep(isDM ? null : msg.channelId,
        Math.min(readDelayMs(text, rProfile), 2500));
    }
    await channel.sendTyping().catch(() => {});
    const opinionScore = topic ? opinionFor(state.botSocial, rec, topic) : null;
    // v3.6 reasoning layer: one structured read of the turn
    // (who/addressed/previous/intention/unknown concepts/social)
    // feeds generation; comprehension honesty short-circuits
    // pretend-understanding before any generator runs.
    const recentForReasoning = plan?.recentLines
      ?? (isDM ? [] : threadOf(msg.channelId).slice(-12));
    let reasoning = null;
    try {
      reasoning = reasonTurn({
        text, speaker: plan?.speakerName
          ?? msg.member?.displayName ?? msg.author.username,
        addressedBot: rec.label, recentLines: recentForReasoning,
        topic, participants: plan?.others ?? [],
        roles: msg.guild?.roles?.cache
          ? [...msg.guild.roles.cache.values()].map((r) => r.name) : []
      });
    } catch { reasoning = null; }
    const mustClarify = reasoning?.comprehension?.honestAnswer
      ?.mustClarify
      && ['comprehension-check', 'role-request'].includes(reasoning.type);
    let thought; let meta;
    if (mustClarify && reasoning.clarificationLine) {
      thought = reasoning.clarificationLine;
      meta = { source: 'reasoning-clarify', category: reasoning.type };
    } else {
    ({ text: thought, meta } = await thinkWithMeta(rec, {
      speaker: plan?.speakerName
        ?? msg.member?.displayName ?? msg.author.username,
      text: text || 'hello',
      others: plan?.others ?? [],
      contextId: isDM ? `dm:${msg.author.id}` : `text:${msg.channelId}`,
      sentiment,
      callback: plan?.callback ?? null,
      topic,
      opinion: opinionScore === null ? null
        : { score: opinionScore, label: opinionLabel(opinionScore) },
      mood,
      personality: profile,
      contextSummary: isDM ? '' : contextStore.summary(msg.channelId, 8),
      personSnippet: plan?.person ? personSnippet(plan.person) : null,
      opinions: topic && opinionScore !== null
        ? [{ topic, label: opinionLabel(opinionScore) }] : [],
      vibe: plan?.vibe ?? 'normal',
      ownerTrends: state.trends ?? [],
      state: isDM ? null : state,
      guildId: msg.guildId ?? null,
      channelId: msg.channelId,
      userId: msg.author.id,
      isDM, full: isDM,
      approvedSlang: plan?.approvedSlang
        ?? approvedSlangList(msg.guildId),
      recentLines: plan?.recentLines
        ?? (isDM ? [] : threadOf(msg.channelId).slice(-12)),
      dialogue: plan?.dialogue ?? null,
      dialogueUpdated: plan?.dialogueUpdated ?? false,
      perception: plan?.perception ?? null,
      loreSummary: plan?.loreSummary ?? '',
      channelMemorySummary: plan?.channelMemorySummary ?? '',
      familiarity: plan?.familiarity ?? null,
      goal: plan?.goal ?? null,
      battery: fx.battery,
      role: plan?.entryStyle ?? null,
      debate: plan?.debate ?? null,
      stance: plan?.debate?.stance ?? null,
      directed: isDM || !['ambient', 'chain'].includes(plan?.reason ?? kind),
      reasoning
    }));
    if (meta?.silence || !thought) return null;
    // Anti-echo quality gate: regenerate once, else clarify/silence.
    try {
      const gate = qualityGate(thought, {
        userText: text, reasoning,
        recentBotLines: reasoning?.recentBotLines ?? [],
        requireActionConfirmation: true
      });
      if (!gate.ok && gate.action !== 'send') {
        logEvent('quality-gate', { bot: rec.label,
          detail: gate.problemCodes.join(',') });
        if (reasoning?.clarificationLine
          && gate.problemCodes.some((c) => ['echo',
            'paraphrase-no-value', 'pretend-understanding',
            'not-addressing', 'false-action-claim'].includes(c))) {
          thought = reasoning.clarificationLine;
        } else if (gate.action === 'silence') {
          return null;
        } else {
          const retry = await thinkWithMeta(rec, {
            speaker: plan?.speakerName ?? msg.author.username,
            text, state: isDM ? null : state,
            guildId: msg.guildId ?? null, channelId: msg.channelId,
            userId: msg.author.id, directed: isDM || !['ambient', 'chain'].includes(plan?.reason ?? kind), reasoning,
            recentLines: recentForReasoning, topic,
            personality: profile, mood, vibe: plan?.vibe ?? 'normal'
          });
          const gate2 = qualityGate(retry.text, {
            userText: text, reasoning,
            recentBotLines: reasoning?.recentBotLines ?? [],
            requireActionConfirmation: true
          });
          if (gate2.ok) { thought = retry.text; meta = retry.meta; }
          else if (reasoning?.clarificationLine) {
            thought = reasoning.clarificationLine;
          } else return null;
        }
      }
    } catch { /* gate never breaks chat */ }
    }
    let reply = thought;
    const cleanAnswer = Boolean(meta?.cleanAnswer
      || meta?.aiKind === 'factual' || meta?.category === 'factQuestion');
    const support = ['venting', 'sad', 'serious'].includes(sentiment.mood);
    const lightTouch = !support && (plan?.lightTouch
      ?? isLightTouchText(text, plan?.botNames ?? []));
    if (lightTouch) {
      // Greeting/name-call/smalltalk: one short human reply, no
      // absence/callback prepend, no split, no continuation.
      reply = shortenLightReply(reply);
    } else {
      // Returning-regular absence line or an old lore/channel
      // callback, sparingly, as its own first message — never on a
      // short reply, never past the total-length cap (helper).
      if (!cleanAnswer && !isDM && !support && plan?.absenceLine && Math.random() < 0.7) {
        reply = prependCallbackLine(plan.absenceLine, reply);
      } else if (!cleanAnswer && !isDM && !support && Math.random() < 0.06) {
        const callback = loreCallbackLine(state, {
          channelId: msg.channelId, guildId: msg.guildId,
          userId: msg.author.id
        }) ?? (sysOn('advanced')
          ? channelCallback(state, msg.channelId,
            { guildId: msg.guildId }) : null);
        if (callback) reply = prependCallbackLine(callback, reply);
      }
      if (!cleanAnswer && !isDM && !support) reply = shortenForBattery(reply, fx);
    }
    // Normalize the internal delimiter so delivery plans cannot
    // drop segments past their part cap; extras merge to spaces.
    reply = cleanAnswer ? splitSendParts(reply, 1).join(' ')
      : splitSendParts(reply, realism ? 3 : 2).join(' ||| ');

    // Realism delivery: typing splits/delays by personality + mood
    // speed + chat speed; react-then-reply; rare typo+correction
    // and self-edit. Budget records every part and correction.
    let parts;
    let delays;
    let reaction = null;
    let reactDelayMs = 0;
    if (realism) {
      const speed = speedFor(isDM ? null : msg.channelId)
        * moodEffects(mood).speedScale;
      const typing = typingPlan(reply, rProfile, { speed });
      parts = typing.parts.length ? typing.parts : [reply];
      if (typing.continuation
        && !['hyper', 'instigator', 'degenerate-gamer'].includes(profile.archetype)) {
        parts = parts.slice(0, -1);
      }
      delays = typing.delays;
      const react = reactThenReply(rProfile, sentiment);
      if (react.react) {
        reaction = react.reaction;
        reactDelayMs = react.reactDelayMs;
      }
    } else {
      const delivery = deliveryPlan(reply, {
        sentiment, vibe: plan?.vibe ?? 'normal',
        speed: speedFor(isDM ? null : msg.channelId)
      });
      parts = delivery.parts;
      delays = delivery.delays;
      reaction = delivery.reaction;
    }
    if (reaction && replyTo) {
      setTimeout(async () => {
        const target = channel.messages?.fetch
          ? await channel.messages.fetch(msg.id).catch(() => null) : null;
        if (target) await target.react(reaction).catch(() => {});
        else if (msg.channel?.client === client) {
          await msg.react(reaction).catch(() => {});
        }
      }, reactDelayMs).unref?.();
    }
    // Final send boundary: no part may carry the delimiter, and
    // split parts respect the per-channel budget (excess merges
    // into the last affordable message instead of sending raw).
    parts = splitSendParts(parts.flatMap((part) => splitSendParts(part))
      .join(' ||| '), 3);
    if (lightTouch) parts = parts.slice(0, 1);
    if (!isDM && parts.length > 1) {
      const room = Math.max(1,
        config.botBudgetPerMin - budget.used(msg.channelId));
      if (parts.length > room) {
        parts = [...parts.slice(0, room - 1),
          parts.slice(room - 1).join(' ')];
      }
    }
    if (!parts.length) return null;
    const typo = realism && !support && !lightTouch
      ? typoPlan(parts[0], { ...rProfile, typoRate: rProfile.typoRate * 0.6 },
        { mood: mood.mood, sentiment })
      : null;
    const edit = realism && parts.length === 1 && !support && !lightTouch
      ? editPlan(parts[0], { rate: 0.02, mood: mood.mood, sentiment })
      : null;

    let first = true;
    let lastSent = null;
    for (const [i, part] of parts.entries()) {
      await sleep(delays[i]
        ?? humanDelay(part, isDM ? null : msg.channelId));
      if (!isDM && !gateAllows(msg.guildId, msg.channelId)) return null;
      const body = stripSendDelimiter(first && typo ? typo.typoText : part);
      const sent = await channel.send(replyTo && first
        ? { content: body, reply: { messageReference: msg.id, failIfNotExists: false } }
        : { content: body });
      lastSent = sent;
      noteBotMessage(sent?.id, rec.id, kind, {
        channelId: msg.channelId, speaker: rec.label, text: part,
        guildId: msg.guildId ?? null, userId: msg.author.id, meta
      });
      if (!isDM) budget.record(msg.channelId);
      drain(rec, part);
      if (first && typo) {
        await paceSleep(isDM ? null : msg.channelId,
          typo.correctionDelayMs);
        const correction = await channel.send(
          stripSendDelimiter(typo.correction)).catch(() => null);
        noteBotMessage(correction?.id, rec.id, 'typo-correction', {
          channelId: msg.channelId, speaker: rec.label,
          text: typo.correction, guildId: msg.guildId ?? null,
          userId: msg.author.id, noOutcome: true
        });
        if (!isDM) budget.record(msg.channelId);
        drain(rec, typo.correction);
      }
      first = false;
    }
    if (edit && lastSent?.edit) {
      const sentRef = lastSent;
      setTimeout(async () => {
        if (!isDM && !gateAllows(msg.guildId, msg.channelId)) return;
        const done = await sentRef.edit({
          content: stripSendDelimiter(edit.editedText),
          allowedMentions: { parse: [] }
        }).catch(() => null);
        if (done && !isDM) budget.record(msg.channelId);
      }, edit.delayMs).unref?.();
    }
    lastSpokeAt.set(rec.id, Date.now());
    if (lightTouch && !isDM && !msg.author.bot && lastSent) {
      noteGreetingAnswered(msg.channelId, rec.id);
    }
    const spokenReply = stripSendDelimiter(parts.join(' '));
    if (!isDM && !msg.author.bot) {
      threads.note(msg.channelId, msg.author.id, {
        botId: rec.id, topic, mood: sentiment.mood, text
      });
      // Bot turn into dialogue state + debate point bookkeeping.
      callEngine(updateDialogueState, {
        state, rec, text: spokenReply,
        opts: {
          state, guildId: msg.guildId, channelId: msg.channelId,
          userId: msg.author.id, botId: rec.id, speaker: rec.label,
          text: spokenReply, now: Date.now()
        }
      });
      if (plan?.debate && sysOn('converse')) {
        recordPoint(state.converse, {
          channelId: msg.channelId, participantId: rec.id,
          text: spokenReply, name: rec.label,
          stance: plan.debate.stance, now: Date.now()
        });
        goalHooks(rec, 'defend-take');
        openLoop('debate', {
          guildId: msg.guildId, channelId: msg.channelId,
          botId: rec.id, userId: msg.author.id, topic: plan.debate.topic
        });
      }
      if (plan?.entryStyle) goalHooks(rec, 'start-topic');
      saveState();
      // Optional spoken reply, after the text has posted.
      maybeSpeak(client, rec, {
        guildId: msg.guildId, channelId: msg.channelId,
        text: spokenReply, sentiment, targetId: msg.author.id
      });
    }
    return spokenReply;
  } catch (e) { log.error('chat', e.message); return null; }
}

// Bots talking to each other in a channel. Cast order is the
// caller's (leader first speaks first), capped at 4. Every turn
// thinks through the local engine (or free AI when opted in), with
// the slang banter exchange as the never-silent floor.
export async function runConvo(channel, recA, recB, turns,
  { speakVoice = false, clients = new Map(), topic = null, cast = null,
    wakeSleeping = false, vibe = null, speedScale = 1,
    allowDisallowed = false, vc = false, speakVc = false } = {}) {
  if (running.has(channel.id)) return 0;
  if (topic && isLightTouchText(topic)) topic = null;
  const guildId = channel.guildId ?? null;
  if (guildId && !allowDisallowed
    && !gateAllows(guildId, channel.id)) return 0;
  let members = (cast?.length ? cast : [recA, recB]).filter(Boolean)
    .filter((m) => !isTakeoverPaused(takeovers, m.id, channel.id, 'convo'));
  if (wakeSleeping) wakeBots(members);
  else members = awakeRecords(members);
  members = members.slice(0, 4);
  if (members.length < 2) return 0;
  markActivityFor(members, 'banter', 5 * 60_000);
  const convoVibe = vibe ?? cfg(channel.id, guildId)?.vibe ?? 'normal';
  const roles = assignRoles(members,
    Object.fromEntries(members.map((m) => [m.id, profileOf(m)])));
  for (const member of members) {
    goalFor(state, member, { timeZone: config.sleepTz });
    if (sysOn('advanced')) {
      setMood(state, member.id,
        convoVibe === 'chill' ? 'chill' : 'hyped',
        { cause: 'banter', intensity: 0.45 });
    }
  }
  running.add(channel.id);
  stopRequested.delete(channel.id);
  let done = 0;
  const explicitVc = Boolean(vc || speakVc || speakVoice);
  const sendAs = async (rec, text, meta = null) => {
    const cl = clients.get(rec.id);
    let sent = null;
    if (cl) {
      sent = await sendAsBot(cl, rec, channel, text, 'convo', {
        guildId, meta, explicitVc, fastLane: true, speak: false
      });
    } else {
      let parts = splitSendParts(text, 3);
      const room = Math.max(1,
        config.botBudgetPerMin - budget.used(channel.id));
      if (parts.length > room) {
        parts = [...parts.slice(0, room - 1), parts.slice(room - 1).join(' ')];
      }
      for (const part of parts) {
        sent = await channel.send(`**${rec.label}:** ${part}`);
        noteBotMessage(sent?.id, rec.id, 'convo', {
          channelId: channel.id, speaker: rec.label, text: part,
          guildId, meta
        });
        budget.record(channel.id);
        drain(rec, part);
      }
      lastSpokeAt.set(rec.id, Date.now());
    }
    if (sent && cl && guildId) {
      const spoke = maybeSpeak(cl, rec, {
        guildId, channelId: channel.id, text,
        explicitVc, fastLane: true
      });
      // Legacy speakVoice with no presence provider: the caller
      // explicitly asked for voice, so speak directly.
      if (!spoke && speakVoice && !voicePresenceProvider) {
        try {
          const spoken = speakEligibleText(text);
          if (spoken) {
            const result = speak(cl, spoken, voiceProfileFor(rec),
              { priority: 'normal', guildId });
            if (result?.catch) result.catch(() => {});
          }
        } catch { /* TTS never breaks text */ }
      }
    }
    if (sent) done++;
    return sent;
  };
  let recoveryId = null;
  try {
    const fallback = banterExchange(members, {
      turns, topic, ownerTrends: state.trends ?? [], vibe: convoVibe
    });
    // Recovery plan = the fallback script. Live lines are thought
    // up per turn, but step progress is marked against this plan,
    // so a crash resumes with coherent remaining banter lines
    // instead of dropping the convo (or repeating sent ones).
    recoveryId = fallback.length ? snapshotPlan(snapshotConvo, {
      channelId: channel.id, guildId,
      cast: members.map((m) => m.label),
      plan: fallback.map((l) => ({ label: l.label, text: l.text })),
      payload: { topic, turns }
    }) : null;
    let last = topic ? `the topic is: ${topic}` : 'the room has gone quiet';
    let who = members[1]?.label ?? 'chat';
    for (let i = 0; i < turns; i++) {
      if (stopRequested.has(channel.id)) break;
      if (guildId && !allowDisallowed
        && !gateAllows(guildId, channel.id)) break;
      if (!budget.allow(channel.id, Date.now())) break;
      const cur = members[i % members.length];
      const others = members.filter((m) => m.id !== cur.id)
        .map((m) => m.label);
      let text = null;
      let meta = null;
      try {
        const thought = await thinkWithMeta(cur, {
          speaker: who, text: last, others,
          contextId: `convo:${channel.id}`,
          personality: profileOf(cur), mood: moodEntryFor(cur),
          topic, vibe: convoVibe, ownerTrends: state.trends ?? [],
          state: guildId ? state : null, guildId,
          channelId: channel.id, approvedSlang: approvedSlangList(guildId),
          recentLines: threadOf(channel.id).slice(-12),
          loreSummary: guildId
            ? channelLoreSummary(state, channel.id, { guildId }) : '',
          channelMemorySummary: guildId && sysOn('advanced')
            ? channelMemorySummaryFor(state, channel.id, guildId) : '',
          battery: batteryFx(cur).battery,
          role: roles[cur.id] ?? null
        });
        text = thought.text;
        meta = thought.meta;
      } catch { text = null; }
      if (!text?.trim()) text = fallback[i]?.text ?? 'real';
      text = shortenForBattery(text, batteryFx(cur));
      // Banter stays short/human: at most two short parts.
      text = splitSendParts(text, 2)
        .map((part) => shortenLightReply(part, 140)).join(' ||| ');
      if (stopRequested.has(channel.id)) break;
      const cl = clients.get(cur.id);
      const own = cl ? await channelFor(cl, channel.id, channel) : channel;
      await own.sendTyping?.().catch(() => {});
      await sleep(humanDelay(text, channel.id) / speedScale);
      if (stopRequested.has(channel.id)) break;
      await recoverySend(recoveryId, () => sendAs(cur, text, meta));
      last = stripSendDelimiter(text);
      who = cur.label;
      await paceSleep(channel.id, (600 + Math.random() * 900) / speedScale);
    }
  } catch (e) { log.error('convo', e.message); }
  finally {
    running.delete(channel.id);
    stopRequested.delete(channel.id);
    completeRecovery(recoveryId);
  }
  if (done > 0) {
    castHooks(members, 'banter',
      convoVibe === 'chaotic' ? 'chaoticChat' : 'chillChat');
    for (const member of members) {
      const rival = members.find((m) => m.id !== member.id);
      if (rival) goalHooks(member, 'roast-rival', { targetId: rival.id });
      if (topic) goalHooks(member, 'start-topic');
    }
    if (guildId && topic && sysOn('advanced')) {
      recordChannelMemory(state, { channelId: channel.id, guildId, topic });
    }
    if (guildId && topic && done >= 4 && Math.random() < 0.3) {
      openLoop('topic', {
        guildId, channelId: channel.id, botId: members[0].id, topic
      });
    }
    saveState();
  }
  return done;
}

// Send one line as a specific bot (its own client/channel view),
// recording context + budget + battery. Allowlist-gated by default;
// owner-command kinds and explicit allowDisallowed are exempt.
// Used by games/proactive/revival/welcome/entry/debate.
export async function sendAsBot(client, rec, channel, text, kind = 'reply',
  opts = {}) {
  try {
    const guildId = opts.guildId ?? channel.guildId ?? null;
    // Scoped own bot: home server only, never DMs, no exemptions.
    if (!botAllowedInGuild(store.byId(rec.id) ?? rec, guildId)) {
      return null;
    }
    // Whitelist beats every exemption: no kind of send lands in a
    // pending/denied server.
    if (guildId && !guildApproved(state, guildId)) return null;
    const exempt = opts.allowDisallowed
      || ['forget', 'owner', 'command', 'group'].includes(kind);
    if (guildId && !exempt && !gateAllows(guildId, channel.id)) {
      return null;
    }
    if (guildId && isTakeoverPaused(takeovers, rec.id, channel.id, kind)) {
      return null;
    }
    let body = sanitizeBotOutput(String(text ?? ''), '');
    logEvent('reply', { bot: rec.label, kind, detail: `len=${body.length}` });
    if (!body.trim()) return null;
    if (opts.maxChars) body = shortenLightReply(body, opts.maxChars);
    // Approved slang, sparse, only on conversational kinds.
    if (!opts.noSlang && sysOn('slangLearning')
      && ['entry', 'debate', 'chime', 'convo', 'proactive', 'game', 'follow-up']
        .includes(kind)
      && !['venting', 'sad', 'serious'].includes(opts.sentiment?.mood)) {
      body = maybeSlangInsert(body, state, Math.random, 0.04, guildId);
    }
    // Delimiter guarantee: split into separate messages when the
    // budget has room for them; otherwise merge to plain spaces.
    // The raw marker never reaches Discord on any path through here.
    let parts = splitSendParts(body, 3);
    if (!parts.length) return null;
    if (!exempt && parts.length > 1) {
      const room = Math.max(1,
        config.botBudgetPerMin - budget.used(channel.id));
      if (parts.length > room) {
        parts = [...parts.slice(0, room - 1),
          parts.slice(room - 1).join(' ')];
      }
    }
    const own = await channelFor(client, channel.id,
      channel.client === client ? channel : null);
    if (!own) {
      log.warn(`sendAsBot: ${rec.label} has no channel ${channel.id}`);
      noteAlertSendFailure({
        subject: rec.label, detail: 'no channel access for send'
      });
      return null;
    }
    await own.sendTyping?.().catch(() => {});
    const moodSpeed = moodEffects(moodEntryFor(rec)).speedScale;
    await sleep(humanDelay(parts[0], channel.id) / moodSpeed);
    let firstSent = null;
    for (const [i, part] of parts.entries()) {
      if (i > 0) await paceSleep(channel.id, 500 + Math.random() * 700);
      if (guildId && !exempt && !gateAllows(guildId, channel.id)) {
        return firstSent;
      }
      const sent = await own.send(part);
      if (!firstSent) firstSent = sent;
      budget.record(channel.id);
      noteBotMessage(sent?.id, rec.id, kind, {
        channelId: channel.id, speaker: rec.label, text: part,
        guildId, userId: opts.userId ?? null,
        meta: opts.meta ?? null,
        category: opts.category, style: opts.style,
        archetype: opts.archetype
      });
      lastSpokeAt.set(rec.id, Date.now());
      drain(rec, part);
    }
    if (opts.speak !== false && guildId
      && !['profile', 'announcement', 'welcome', 'repeat', 'forget']
        .includes(kind)) {
      maybeSpeak(client, rec, {
        guildId, channelId: channel.id, text: parts.join(' '),
        sentiment: opts.sentiment ?? null,
        explicitVc: Boolean(opts.explicitVc),
        targetId: opts.targetId ?? opts.userId ?? null,
        priority: opts.priority ?? 'normal',
        fastLane: Boolean(opts.fastLane)
      });
    }
    if (firstSent) noteAlertSendSuccess(rec.label);
    return firstSent;
  } catch (e) {
    log.warn('sendAsBot', e.message);
    noteAlertSendFailure({ subject: rec.label, detail: e.message });
    return null;
  }
}

// --- boot recovery resume (called from index.js) ------------------
// Re-pace remaining plan lines of sessions recoverOnBoot() judged
// fresh, resolving cast labels to live bots. Same gates/budget as
// the original run; a session whose channel is no longer allowed
// (or whose cast is gone) is completed silently instead of
// spamming somewhere the owner turned off. Pack resumes register
// a live session so the target can still say stop; convo resumes
// register in `running` so !stopconvo works.
export async function resumeRecoverySessions({
  resume = [], clients = new Map(), fetchChannel = null
} = {}) {
  const pool = (responderPool?.() ?? [])
    .filter((e) => e?.id && e?.client && e?.rec);
  const entryByLabel = (label) =>
    entryFor(pool, label)
    ?? pool.find((e) => String(e.displayName ?? '').toLowerCase()
      === String(label ?? '').toLowerCase())
    ?? null;
  let resumed = 0;
  let lines = 0;
  for (const offer of resume ?? []) {
    const snap = offer?.session ?? offer;
    if (!snap?.id || !snap.channelId) continue;
    const guildId = snap.guildId ?? null;
    if (guildId && !gateAllows(guildId, snap.channelId)) {
      completeRecovery(snap.id);
      continue;
    }
    if (snap.kind === 'pack' && packSessions.has(snap.channelId)) continue;
    if (snap.kind === 'convo' && running.has(snap.channelId)) continue;
    const castPool = (snap.cast ?? []).map(entryByLabel).filter(Boolean);
    const fallbackEntry = castPool[0] ?? pool[0] ?? null;
    if (!fallbackEntry) { completeRecovery(snap.id); continue; }
    const channel = (fetchChannel
      ? await fetchChannel(snap.channelId, guildId).catch(() => null)
      : null)
      ?? await channelFor(fallbackEntry.client, snap.channelId, null);
    if (!channel) { completeRecovery(snap.id); continue; }
    if (!channel.guildId && guildId) {
      try { channel.guildId = guildId; } catch { /* real channel: read-only */ }
    }

    let liveSession = null;
    if (snap.kind === 'pack') {
      liveSession = createPackSession({
        target: {
          id: snap.target?.id ?? 'unknown',
          name: snap.target?.name ?? 'bro', likes: []
        },
        bots: castPool.map((e) => e.rec),
        rounds: snap.payload?.rounds ?? 10,
        vibe: snap.payload?.vibe ?? 'normal'
      });
      if (liveSession) {
        packSessions.set(snap.channelId, {
          session: liveSession, targetId: snap.target?.id,
          guildId, recoveryId: snap.id
        });
      }
    }
    if (snap.kind === 'convo') {
      running.add(snap.channelId);
      stopRequested.delete(snap.channelId);
    }
    let sentHere = 0;
    try {
      let guard = 0;
      while (guard++ < 64) {
        if (liveSession?.ended) break;
        if (snap.kind === 'convo' && stopRequested.has(snap.channelId)) break;
        if (guildId && !gateAllows(guildId, snap.channelId)) break;
        const current = getSession(state, snap.id);
        const entry = current ? nextLine(current) : null;
        if (!entry) break;
        if (!budget.allow(snap.channelId, Date.now())) break;
        const found = entryByLabel(entry.label) ?? fallbackEntry;
        const sent = await recoverySend(snap.id, () =>
          sendAsBot(found.client, found.rec, channel, entry.text,
            snap.kind === 'convo' ? 'convo' : 'game',
            { guildId, fastLane: true, priority: 'high',
              targetId: snap.target?.id ?? null }));
        if (sent) { sentHere++; lines++; }
        await paceSleep(snap.channelId, 700 + Math.random() * 1100);
      }
    } finally {
      if (liveSession
        && packSessions.get(snap.channelId)?.session === liveSession) {
        packSessions.delete(snap.channelId);
      }
      if (snap.kind === 'convo') {
        running.delete(snap.channelId);
        stopRequested.delete(snap.channelId);
      }
      // Drained or stopped: forget it. Budget-blocked with lines
      // left: keep the snapshot; it stale-closes on a later boot
      // instead of retrying forever.
      const current = getSession(state, snap.id);
      if (!current || !nextLine(current) || liveSession?.ended
        || (guildId && !gateAllows(guildId, snap.channelId))) {
        completeRecovery(snap.id);
      }
    }
    if (sentHere) resumed++;
  }
  return { resumed, lines };
}

// Send the one dry close line for stale sessions recoverOnBoot()
// claimed, then ackClose each (sent or not — never offered twice).
export async function sendRecoveryCloseLines({
  close = [], fetchChannel = null
} = {}) {
  const pool = (responderPool?.() ?? [])
    .filter((e) => e?.id && e?.client && e?.rec);
  let sent = 0;
  for (const offer of close ?? []) {
    const snap = offer?.session ?? offer;
    const line = offer?.closeLine ?? offer?.closeRecord?.closeLine;
    try {
      if (snap?.channelId && line && pool.length
        && (!snap.guildId || gateAllows(snap.guildId, snap.channelId))) {
        const entry = entryFor(pool, snap.cast?.[0]) ?? pool[0];
        const channel = (fetchChannel
          ? await fetchChannel(snap.channelId, snap.guildId)
            .catch(() => null)
          : null)
          ?? await channelFor(entry.client, snap.channelId, null);
        if (channel) {
          if (!channel.guildId && snap.guildId) {
            try { channel.guildId = snap.guildId; } catch { /* read-only */ }
          }
          const ok = await sendAsBot(entry.client, entry.rec, channel,
            line, 'proactive', { guildId: snap.guildId ?? null });
          if (ok) sent++;
        }
      }
    } catch (e) { log.warn('recovery close', e.message); }
    if (snap?.id) ackClose(state, snap.id);
  }
  if ((close ?? []).length) flushState();
  return sent;
}


// Repeat mode: one elected awake bot echoes a human message with a
// twist; occasionally 2-3 chant it in staggered unison (speed
// setting scales the stagger). All guardrails live in repeat.js;
// budget + cooldowns + claim live here. Only the first handler to
// claim the message runs the decision, so the rate roll is once.
async function maybeRepeat(client, rec, msg, plan) {
  // repeatMe control off (or ignore) = never echo this user.
  if (plan.userControls?.repeatMe === false
    || plan.userControls?.ignore) return false;
  if (plan.lightTouch || greetingRecentlyAnswered(msg.channelId)) return false;
  try {
    const r = reasonTurn({ text: msg.content, addressedToBot: false });
    if (['role-request', 'comprehension-check', 'command', 'question']
      .includes(r.type)) return false;
  } catch { /* repeat guard never breaks chat */ }
  const c = cfg(msg.channelId, msg.guildId);
  const repeatMode = resolveRepeatMode(c, state.repeatGlobal?.mode);
  if (repeatMode === 'off' || c.interact === false) return false;
  if (!gateAllows(msg.guildId, msg.channelId)) return false;
  if (plan.sentiment?.mood === 'venting' || plan.sentiment?.mood === 'sad') {
    return false;
  }
  const thread = plan.threadAnalysis
    ?? analyzeThread(threadOf(msg.channelId));
  if (thread.botShare > 0.4 && thread.messages.length >= 5) return false;
  if (!claim(reactCount, `repeat:${msg.id}`, 1)) return false;
  const now = Date.now();
  const pool = filterDutyPool(state, 'repeatDuty',
    awakePool(poolFor(client, rec))
      .filter((e) => (e.client?.guilds?.cache?.has(msg.guildId)
        || e.id === rec.id) && !batteryFx(e.rec).needsBreak),
    msg.guildId);
  if (!pool.length) return false;
  const budgetRoom = Math.max(0, config.botBudgetPerMin - budget.used(msg.channelId, now));
  const decision = repeatDecision({
    content: msg.content,
    isBot: msg.author.bot,
    commandLike: isCommandLike(msg.content, config.prefix),
    interact: c.interact !== false,
    enabled: repeatMode !== 'off',
    mode: repeatMode,
    rate: (c.repeatRate ?? state.repeatGlobal?.rate ?? 0.08)
      * (pool.reduce((n, e) => n + batteryFx(e.rec).replyChanceScale, 0)
        / pool.length),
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

  // Leader-first when a duty group orders the pool; otherwise the
  // existing shuffle. Cast order from the caller is preserved.
  const group = dutyGroup(state, 'repeatDuty', msg.guildId);
  const ordered = group ? orderByLeader(group, pool)
    : [...pool].sort(() => Math.random() - 0.5);
  const voices = ordered.slice(0, Math.min(decision.voices, 3));
  repeatStats.repeats++;
  if (voices.length > 1) repeatStats.unisons++;
  for (const [i, entry] of voices.entries()) {
    if (!budget.allow(msg.channelId, Date.now())) break;
    if (!gateAllows(msg.guildId, msg.channelId)) break;
    if (i > 0) await paceSleep(msg.channelId, 500 + Math.random() * 700);
    const channel = await channelFor(entry.client, msg.channelId, msg.channel);
    if (!channel) continue;
    await paceSleep(msg.channelId,
      i === 0 ? (decision.delayMs ?? 350) : 350 + Math.random() * 600);
    await sendAsBot(entry.client, entry.rec, channel, decision.text,
      'repeat', { guildId: msg.guildId, userId: msg.author.id });
  }
  castHooks(voices.map((e) => e.rec), 'banter', 'chaoticChat');
  return true;
}

// Welcome squad runtime. Member-join events arrive from mother and
// from every army bot with GuildMembers; the batcher dedupes by
// user and collects joins for a few seconds so a raid gets one
// group welcome. Lead greeter names them + asks a hook; side bots
// react or add a short line. Sleeping bots sit out. Onboarding is
// recorded on join regardless of the welcome toggle; touches are
// autopilot's job.
export async function handleMemberJoin(member, sourceClient = null) {
  if (!member?.guild || !member.user || member.user.bot) return false;
  ensureSlices();
  const guildId = member.guild.id;
  // Unapproved server: no welcome, no onboarding record.
  if (!guildApproved(state, guildId)) return false;
  const now = Date.now();
  if (sysOn('retention') || sysOn('progression')) {
    onboardingStep(state, {
      guildId, userId: member.user.id,
      joinedAt: member.joinedTimestamp ?? now, now,
      name: member.displayName ?? member.user.username
    });
    saveState();
  }
  const welcomeCfg = normalizeWelcomeConfig(guildCfg(guildId).welcome);
  if (!welcomeCfg.enabled) return false;
  // Dashboard controls: ignored / welcomeBack-off users get no
  // welcome squad greeting on (re)join.
  const joinControls = userControlsFor(state, member.user.id);
  if (joinControls.ignore || joinControls.welcomeBack === false) {
    return false;
  }
  const rejoin = rejoinDecision({
    lastWelcomedAt: welcomedAt.get(`${guildId}:${member.user.id}`) ?? 0, now
  });
  if (!rejoin.welcome) return false;
  const { flushInMs } = welcomeBatcher.add(guildId, {
    id: member.user.id,
    name: joinControls.nickname
      ?? member.displayName ?? member.user.username,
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
  let pool = filterDutyPool(state, 'welcomeDuty',
    awakePool(responderPool?.() ?? [])
      .filter((e) => e.client?.guilds?.cache?.has(guildId)),
    guildId);
  if (!pool.length) return false;
  // Leader/duty ordering: duty group leader greets first.
  const group = dutyGroup(state, 'welcomeDuty', guildId);
  if (group) pool = orderByLeader(group, pool);

  const channelId = welcomeCfg.channelId ?? batch[0].systemChannelId;
  if (!channelId || !gateAllows(guildId, channelId)) return false;
  let channel = null;
  for (const entry of pool) {
    channel = await channelFor(entry.client, channelId, null);
    if (channel?.isTextBased?.()) break;
    channel = null;
  }
  if (!channel) {
    welcomeStats.noChannel++;
    log.warn(`welcome: no welcome channel in guild ${guildId} — set one with !welcome #channel`);
    return false;
  }
  if (cfg(channel.id, guildId).interact === false && !welcomeCfg.channelId) return false;
  if (!budget.allow(channel.id, Date.now())) return false;

  let lead;
  let side;
  const leader = group ? actingLeader(group, pool) : null;
  if (leader) {
    lead = leader;
    side = pool.filter((e) => e.id !== lead.id).slice(0, 2);
  } else {
    ({ lead, side } = electGreeters(pool, {
      lastLeadId: welcomeStats.lastLeadId
    }));
  }
  if (!lead) return false;
  const trends = state.trends ?? [];
  const message = welcomeMessage(batch, {
    server: batch[0].guildName ?? 'the server',
    welcomeBack: batch.length === 1 && batch[0].welcomeBack,
    trend: trends.length ? trends[Math.floor(Math.random() * trends.length)] : null
  });
  if (!message) return false;
  const styled = styleLine(message.text, profileOf(lead.rec),
    { catchphrase: false, emoji: false });

  const sent = await sendAsBot(lead.client, lead.rec, channel, styled,
    'welcome', { guildId, userId: batch[0].id, speak: false });
  if (!sent) return false;
  // Voice greeting: only when the greeter is in VC with the new
  // member (or other humans) and speakReplies is on for the channel.
  const spokenWelcome = styled.replace(/<@!?\d+>/g, batch[0].name ?? 'new person');
  maybeSpeak(lead.client, lead.rec, {
    guildId, channelId: channel.id, text: spokenWelcome,
    targetId: batch.length === 1 ? batch[0].id : null
  });
  welcomeStats.welcomed += batch.length;
  welcomeStats.batches++;
  welcomeStats.lastAt = Date.now();
  welcomeStats.lastLeadId = lead.id;
  for (const joiner of batch) {
    welcomedAt.set(`${guildId}:${joiner.id}`, Date.now());
  }
  pruneMap(welcomedAt, { maxAgeMs: 30 * 24 * 60 * 60_000, maxSize: 2000 });
  goalHooks(lead.rec, 'make-friend');
  experience(lead.rec, 'chillChat');
  if (sysOn('advanced')) {
    setMood(state, lead.rec.id, 'chill',
      { cause: 'welcome', intensity: 0.4 });
    recordChannelMemory(state, {
      channelId: channel.id, guildId,
      event: `${batch.map((j) => j.name).join(', ')} joined`
    });
  }
  if (batch.length === 1) {
    recordLore(state, {
      channelId: channel.id, guildId, userId: batch[0].id,
      name: batch[0].name, text: '',
      event: { kind: 'join', text: `${batch[0].name} joined` }
    });
  }
  saveState();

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
        styleLine(welcomeSideLine(), profileOf(entry.rec),
          { catchphrase: false, emoji: false }),
        'welcome', { guildId, userId: batch[0].id, speak: false });
    }
  }
  castHooks([lead.rec, ...side.map((e) => e.rec)], 'agreed');
  return true;
}

// !welcome test: preview in the current channel, naming the owner,
// without touching cooldowns or the welcomed ledger. Owner-ordered,
// so it works even in a disallowed channel.
export async function previewWelcome(channel, { name, mention, guildName }) {
  let pool = awakePool(responderPool?.() ?? [])
    .filter((e) => !channel.guildId
      || e.client?.guilds?.cache?.has(channel.guildId));
  if (!pool.length) return null;
  if (channel.guildId) {
    pool = filterDutyPool(state, 'welcomeDuty', pool, channel.guildId);
    const group = dutyGroup(state, 'welcomeDuty', channel.guildId);
    if (group) pool = orderByLeader(group, pool);
  }
  const group = channel.guildId
    ? dutyGroup(state, 'welcomeDuty', channel.guildId) : null;
  const leader = group ? actingLeader(group, pool) : null;
  const { lead, side } = leader
    ? { lead: leader, side: pool.filter((e) => e.id !== leader.id).slice(0, 2) }
    : electGreeters(pool, { lastLeadId: welcomeStats.lastLeadId });
  const message = welcomeMessage(
    [{ id: 'preview', name, mention }],
    { server: guildName ?? 'the server' });
  const sent = await sendAsBot(lead.client, lead.rec, channel,
    `(test) ${styleLine(message.text, profileOf(lead.rec),
      { catchphrase: false, emoji: false })}`,
    'welcome', { guildId: channel.guildId ?? null, allowDisallowed: true, speak: false });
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

async function sendGameLines(pool, channel, lines, opts = {}) {
  // Snapshot the whole plan first (debate/game crash-resume);
  // opts.recovery = { kind: 'debate'|'game', debate?, topic? }.
  let recoveryId = null;
  if (opts.recovery && lines.length) {
    const cast = [...new Set(lines.map((l) => l.label).filter(Boolean))];
    recoveryId = opts.recovery.kind === 'debate'
      ? snapshotPlan(snapshotDebate, {
        channelId: channel.id, guildId: channel.guildId ?? null,
        debate: opts.recovery.debate ?? null, plan: lines, cast
      })
      : snapshotPlan(snapshotGame, {
        channelId: channel.id, guildId: channel.guildId ?? null,
        game: opts.game ?? null, topic: opts.recovery.topic ?? null,
        plan: lines, cast
      });
  }
  try {
    for (const entry of lines) {
      if (!budget.allow(channel.id, Date.now())) break;
      if (channel.guildId && !gateAllows(channel.guildId, channel.id)) break;
      const found = entryFor(pool, entry.label) ?? pool[0];
      if (!found) break;
      await recoverySend(recoveryId, () =>
        sendAsBot(found.client, found.rec, channel, entry.text, 'game', {
          guildId: channel.guildId ?? null,
          userId: opts.userId ?? null,
          targetId: opts.userId ?? null,
          fastLane: Boolean(opts.fastLane),
          priority: opts.fastLane ? 'high' : 'normal',
          meta: { category: opts.game ?? 'game', style: entry.label }
        }));
      opts.onLine?.(found.rec, entry);
      await paceSleep(channel.id, 500 + Math.random() * 900);
    }
  } finally {
    completeRecovery(recoveryId);
  }
}

// Games (phase 3/4): WYR, debate, roast battle, story, rate, poll.
// Anyone starts them by wake word; cooldown + budget in planFor.
// Cast order is preserved (leader first); hooks record
// relationships/drift/goals/lore/open loops per game.
async function runGame(client, rec, msg, plan) {
  if (!gateAllows(msg.guildId, msg.channelId)) return;
  const pool = plan.pool ?? poolFor(client, rec);
  const cast = pool.map((e) => e.rec).filter(Boolean);
  const channel = msg.channel;
  const { game, topic, options } = plan.game;
  gamesRunning.set(msg.channelId, { game, at: Date.now(), topic });
  markActivityFor(cast, 'game', 5 * 60_000);
  const roles = assignRoles(cast,
    Object.fromEntries(cast.map((r) => [r.id, profileOf(r)])));
  for (const member of cast) {
    goalFor(state, member, { timeZone: config.sleepTz });
    if (sysOn('advanced')) {
      setMood(state, member.id, 'hyped',
        { cause: `game:${game}`, intensity: 0.5 });
    }
  }
  try {
    if (game === 'wyr') {
      const { lines } = wouldYouRather(cast, { topic });
      await sendGameLines(pool, channel, lines,
        { game, userId: msg.author.id,
          recovery: { kind: 'game', topic } });
      castHooks(cast.slice(0, 4), 'banter', 'chillChat');
      openLoop('question', {
        guildId: msg.guildId, channelId: channel.id,
        botId: cast[0]?.id, userId: msg.author.id,
        topic: topic ?? 'would you rather'
      });
    } else if (game === 'debate') {
      const debateTopic = topic || nicheDebateTopic(rec);
      const debateCast = cast.slice(0, 3);
      const { lines, sides } = debateLines(debateCast, debateTopic,
        { botSocial: state.botSocial, turns: 6 });
      if (sysOn('converse')) {
        for (const side of sides) {
          startOrJoinDebate(state.converse, {
            channelId: channel.id, topic: debateTopic, bot: side.bot,
            opinionScore: side.side === 'for' ? 0.8 : -0.8,
            personality: profileOf(side.bot), now: Date.now()
          });
        }
      }
      await sendGameLines(pool, channel, lines, {
        game, userId: msg.author.id, fastLane: true,
        recovery: {
          kind: 'debate',
          debate: state.converse?.debates?.[channel.id] ?? null
        },
        onLine: (botRec, entry) => {
          if (sysOn('converse')) {
            recordPoint(state.converse, {
              channelId: channel.id, participantId: botRec.id,
              text: entry.text, name: botRec.label, now: Date.now()
            });
          }
        }
      });
      // Debates nudge opinions slightly; consistency mostly holds.
      for (const side of sides) {
        shiftOpinion(state.botSocial, side.bot, debateTopic,
          side.side === 'for' ? 0.04 : -0.04);
        goalHooks(side.bot, 'defend-take');
        experience(side.bot, 'nicheExposure', { topic: debateTopic });
      }
      const sideSet = new Set(sides.map((s) => s.side));
      castHooks(debateCast, sideSet.size > 1 ? 'debateVs' : 'agreed');
      if (sysOn('advanced')) {
        recordChannelMemory(state, {
          channelId: channel.id, guildId: msg.guildId, topic: debateTopic,
          event: debateSummary(state, debateTopic,
            { channelId: channel.id, guildId: msg.guildId })
            ?.slice(0, 120) ?? null
        });
      }
      openLoop('debate', {
        guildId: msg.guildId, channelId: channel.id,
        botId: cast[0]?.id, userId: msg.author.id, topic: debateTopic
      });
      saveState();
    } else if (game === 'roast') {
      const roastCast = cast.slice(0, 3);
      await sendGameLines(pool, channel,
        roastBattle(roastCast, { turns: 6, vibe: plan.vibe ?? 'normal' }),
        { game, userId: msg.author.id, fastLane: true,
          recovery: { kind: 'game', topic: 'roast battle' } });
      castHooks(roastCast, 'roasted', 'chaoticChat');
      for (const member of roastCast) {
        const rival = roastCast.find((r) => r.id !== member.id);
        if (rival) goalHooks(member, 'roast-rival', { targetId: rival.id });
      }
      openLoop('rematch', {
        guildId: msg.guildId, channelId: channel.id,
        botId: cast[0]?.id, userId: msg.author.id, topic: 'roast battle'
      });
      // Escalation path: invite a volunteer into full pack mode.
      if (Math.random() < 0.4 && budget.allow(channel.id, Date.now())) {
        await sendAsBot(client, rec, channel,
          'chat, who brave enough for the full pack? say jarvis pack me',
          'game', { guildId: msg.guildId, userId: msg.author.id });
      }
    } else if (game === 'rate') {
      await sendGameLines(pool, channel,
        rateThing(cast, topic, { botSocial: state.botSocial }),
        { game, userId: msg.author.id,
          recovery: { kind: 'game', topic } });
      castHooks(cast.slice(0, 4), 'banter');
      if (topic && sysOn('advanced')) {
        recordChannelMemory(state, {
          channelId: channel.id, guildId: msg.guildId, topic
        });
      }
      saveState();
    } else if (game === 'poll') {
      const { opener, votes } = pollLines(cast, options);
      const sent = await sendAsBot(client, rec, channel, opener.text,
        'game', { guildId: msg.guildId, userId: msg.author.id });
      if (sent) {
        await sent.react('1️⃣').catch(() => {});
        await sent.react('2️⃣').catch(() => {});
      }
      recordHumanProgress(state, {
        guildId: msg.guildId, userId: msg.author.id,
        name: plan.speakerName, source: 'pollStart',
        timeZone: config.sleepTz
      });
      await paceSleep(channel.id, 4000 + Math.random() * 4000);
      await sendGameLines(pool, channel, votes,
        { game, userId: msg.author.id,
          recovery: { kind: 'game', topic: options?.join(' or ') ?? topic } });
      castHooks(cast.slice(0, 4), 'banter', 'chillChat');
      openLoop('question', {
        guildId: msg.guildId, channelId: channel.id,
        botId: cast[0]?.id, userId: msg.author.id,
        topic: options?.join(' or ') ?? topic
      });
    } else if (game === 'story') {
      const story = ensureStory(state, channel.id, {
        title: topic ?? null,
        characters: [...cast.map((r) => r.label), plan.speakerName]
      });
      const opener = storyOpener(cast, { topic });
      const second = cast[1] ?? cast[0];
      const secondLine = nextStoryLine(second, { cast });
      await sendGameLines(pool, channel,
        [opener, { label: second.label, text: secondLine }],
        { game, userId: msg.author.id,
          recovery: { kind: 'game', topic } });
      recordStoryBeat(state, channel.id, {
        beat: opener.text, character: opener.label
      });
      recordStoryBeat(state, channel.id, {
        beat: secondLine, character: second.label
      });
      castHooks(cast.slice(0, 4), 'agreed', 'chillChat');
      openLoop('story', {
        guildId: msg.guildId, channelId: channel.id,
        botId: cast[0]?.id, userId: msg.author.id,
        topic: topic ?? story.title ?? 'the story'
      });
      saveState();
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
  saveState();
}

// Proactive layer (phase 4) + greetings (phase 2) for messages the
// decision table ignored: welcome-backs, link/image/caps/long
// reactions, and delayed answers to questions asked to the room.
async function maybeProactive(client, rec, msg, plan) {
  const c = cfg(msg.channelId, msg.guildId);
  if (c.interact === false || !gateAllows(msg.guildId, msg.channelId)) {
    return false;
  }
  if (!sysOn('activity') && !plan.greet) return false;
  const now = Date.now();
  const scale = vibeScale(plan.vibe ?? c.vibe);
  const vibeNow = channelVibe(contextStore.recent(msg.channelId, 30), now);
  const backoff = backoffScale(vibeNow.humanRate);
  const thread = plan.threadAnalysis
    ?? analyzeThread(threadOf(msg.channelId), { now });
  if (thread.botShare > 0.4 && thread.messages.length >= 5) return false;
  if (thread.seriousness?.serious && !plan.greet) return false;

  // Delayed room-question answer: arm once, answer only if no human did.
  if (!plan.lightTouch && plan.content?.questionToRoom
    && !pendingRoomQuestions.has(msg.id)) {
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
      if (!decision.answer
        || cfg(channelId, msg.guildId).interact === false) return;
      if (!gateAllows(msg.guildId, channelId)) return;
      if (!budget.allow(channelId, Date.now())) return;
      const pool = awakePool(poolFor(client, rec))
        .filter((e) => !batteryFx(e.rec).needsBreak);
      const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
      if (!entry) return;
      const { text, meta } = await thinkWithMeta(entry.rec, {
        speaker: plan.speakerName, text: msg.content,
        contextId: `text:${channelId}`,
        personality: profileOf(entry.rec), mood: moodEntryFor(entry.rec),
        topic: plan.topic, vibe: plan.vibe,
        ownerTrends: state.trends ?? [], state,
        guildId: msg.guildId, channelId, userId: msg.author.id,
        approvedSlang: plan.approvedSlang,
        recentLines: threadOf(channelId).slice(-12),
        loreSummary: plan.loreSummary,
        channelMemorySummary: plan.channelMemorySummary
      });
      await sendAsBot(entry.client, entry.rec, msg.channel, text,
        'proactive', { guildId: msg.guildId, userId: msg.author.id, meta });
      closeLoop('question', {
        guildId: msg.guildId, channelId, topic: plan.topic
      });
      saveState();
    }, config.roomQuestionWaitMs).unref?.();
    return true;
  }

  if (greetingRecentlyAnswered(msg.channelId, now)) return false;
  if (plan.lightTouch && !plan.greet) return false;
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

  const pool = awakePool(poolFor(client, rec))
    .filter((e) => !batteryFx(e.rec).needsBreak);
  const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
  if (!entry) return false;
  const batteryScale = batteryFx(entry.rec).replyChanceScale;
  if (Math.random() >= chance * scale.chime * backoff * batteryScale) {
    return false;
  }
  const name = plan.speakerName;
  let text = null;
  // Absence line beats a generic greeting for returning regulars.
  if (plan.greet === 'returning' && sysOn('advanced')) {
    const fam = familiarityFor(state, {
      botId: entry.id, guildId: msg.guildId, userId: msg.author.id
    });
    text = absenceLine(
      { ...fam, absentDays: Math.max(fam.absentDays, 3) },
      { name });
  }
  if (!text) {
    text = voiceFor(entry.rec).line(category, {
      topic: plan.topic, topicChance: 0.25
    });
    if (plan.greet && name && Math.random() < 0.6) text = `${name}, ${text}`;
  }
  text = styleLine(text, profileOf(entry.rec),
    { catchphrase: false, emoji: false });
  if (plan.greet) text = shortenLightReply(text);
  const sentGreet = await sendAsBot(entry.client, entry.rec, msg.channel,
    text, 'proactive',
    { guildId: msg.guildId, userId: msg.author.id, sentiment: plan.sentiment });
  if (sentGreet && plan.greet && plan.lightTouch) {
    noteGreetingAnswered(msg.channelId, entry.id);
  }
  if (sysOn('advanced')) {
    recordFamiliarity(state, {
      botId: entry.id, guildId: msg.guildId, userId: msg.author.id,
      name, topic: plan.topic, at: now
    });
    noteChatActivity(state, entry.id);
    saveState();
  }
  if (plan.greet === 'new') goalHooks(entry.rec, 'make-friend');
  return true;
}

// Dead-chat revival (phase 4), driven by autopilot ticks: a channel
// that had people today but went quiet gets a topic drop sometimes,
// capped per day, never on a fixed schedule. Text priority: due
// follow-up, due open loop, lore/channel callback, dead-chat line.
export async function revivalTick(mother) {
  if (!mother) return 0;
  ensureSlices();
  const automation = normalizeAutomation(state.automation);
  if (!automation.revival) return 0;
  if (!automationAllows(state, { timeZone: config.sleepTz })) return 0;
  if (!sysOn('activity') && !sysOn('retention')) return 0;
  const now = Date.now();
  const today = new Date(now).toDateString();
  let revived = 0;
  for (const channelId of [...contextStoreChannels()]) {
    const guildId = humanActivity.get(channelId)?.guildId ?? null;
    const c = cfg(channelId, guildId);
    if (c.interact === false || c.autoChat === false || c.revival === false) continue;
    if (guildId && !gateAllows(guildId, channelId)) continue;
    const lastHuman = contextStore.lastHumanAt(channelId);
    if (!lastHuman) continue;
    if (greetingRecentlyAnswered(channelId, now)) continue;
    const record = revivals.get(channelId);
    const count = record?.day === today ? record.count : 0;
    const channel = mother.channels.cache.get(channelId);
    if (!channel?.guildId || !channel.isTextBased?.()) continue;
    if (!gateAllows(channel.guildId, channelId)) continue;
    const pool = awakePool(responderPool?.() ?? [])
      .filter((e) => e.rec && e.client?.guilds?.cache?.has(channel.guildId)
        && !batteryFx(e.rec).needsBreak);
    if (!pool.length) continue;
    const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
    const rhythm = sysOn('realism')
      ? activityRhythm(realismProfileFor(profileOf(entry.rec)),
        now, config.sleepTz)
      : { onlineChance: 0.6 };
    const decision = deadChatDecision({
      lastHumanAt: lastHuman,
      lastBotAt: lastBotSpokeIn(channelId),
      now,
      quietMs: config.deadChatQuietMs,
      revivalsToday: count,
      capPerDay: config.deadChatCapPerDay,
      hadActivityToday: new Date(lastHuman).toDateString() === today,
      chance: Math.min(1, 0.7 * vibeScale(c.vibe).revive
        * (c.banterScale ?? 1)
        * batteryFx(entry.rec).replyChanceScale
        * (0.7 + rhythm.onlineChance * 0.6))
    });
    if (!decision.revive) continue;
    if (!budget.allow(channelId, now)) continue;
    if (sysOn('advanced')) {
      noteDeadChat(state, entry.id, {
        now, idleMinutes: (now - lastHuman) / 60_000
      });
    }
    const topic = contextStore.currentTopic(channelId, now);
    let text = null;
    let kind = 'proactive';
    // Due unanswered-question follow-up first.
    if (sysOn('converse') && now >= (followUpNextAt.get(channelId) ?? 0)) {
      const pending = state.converse.followUps?.[channelId] ?? [];
      const due = pending.some((f) => !f.remindedAt
        && now - f.at >= 10 * 60_000 && now - f.at <= 6 * 60 * 60_000);
      if (due) {
        const hit = followUpDue(state.converse, channelId, now);
        if (hit?.line) {
          text = hit.line;
          kind = 'follow-up';
          followUpNextAt.set(channelId, now + 30 * 60_000);
        }
      }
    }
    if (!text) {
      text = resumedLoopLine({
        guildId: channel.guildId, channelId, rec: entry.rec, topic,
        quietMs: now - lastHuman, humansActive: 1
      });
      if (text) kind = 'follow-up';
    }
    if (!text && Math.random() < 0.35) {
      text = loreCallbackLine(state, { channelId, guildId: channel.guildId })
        ?? (sysOn('advanced')
          ? channelCallback(state, channelId,
            { guildId: channel.guildId }) : null);
    }
    if (!text) {
      text = voiceFor(entry.rec).line('deadChat', {
        topic, topicChance: topic ? 0.4 : 0
      });
    }
    text = styleLine(text, profileOf(entry.rec),
      { catchphrase: false, emoji: false });
    revivals.set(channelId, { day: today, count: count + 1 });
    const sent = await sendAsBot(entry.client, entry.rec, channel, text,
      kind, { guildId: channel.guildId });
    if (sent) {
      revived++;
      noteActivityIntervention({
        guildId: channel.guildId, channelId, kind: 'question',
        botId: entry.id, topic, at: Date.now()
      });
      if (sysOn('advanced')) noteChatActivity(state, entry.id);
      goalHooks(entry.rec, 'start-topic');
      if (text.includes('?')) {
        openLoop('question', {
          guildId: channel.guildId, channelId, botId: entry.id,
          topic, text
        });
      }
      saveState();
    }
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
// userId is optional — when supplied, progression records the VC
// event (capped in progression.js).
export async function noteVoiceEvent({
  guildId, userId = null, userName, joined, channel
}) {
  if (!joined || !guildId || !channel) return false;
  if (greetingRecentlyAnswered(channel.id)) return false;
  if (!gateAllows(guildId, channel.id)) return false;
  const now = Date.now();
  if (now < (vcEventNextAt.get(guildId) ?? 0)) return false;
  if (Math.random() >= 0.25) return false;
  const c = cfg(channel.id, guildId);
  if (c.interact === false) return false;
  if (!budget.allow(channel.id, now)) return false;
  const pool = awakePool(responderPool?.() ?? [])
    .filter((e) => e.rec && e.client?.guilds?.cache?.has(guildId)
      && !batteryFx(e.rec).needsBreak);
  if (!pool.length) return false;
  vcEventNextAt.set(guildId, now + 5 * 60_000);
  const entry = electResponder(pool, { lastSpokeAt }) ?? pool[0];
  const text = voiceFor(entry.rec).line('vcReact');
  const styled = styleLine(
    userName && Math.random() < 0.5 ? `${userName} in vc, ${text}` : text,
    profileOf(entry.rec), { catchphrase: false, emoji: false });
  await sendAsBot(entry.client, entry.rec, channel, styled, 'proactive',
    { guildId, userId });
  if (userId) {
    recordHumanProgress(state, {
      guildId, userId, name: userName, source: 'vcMinute', units: 1,
      botId: entry.id, timeZone: config.sleepTz, now
    });
    if (sysOn('advanced')) {
      recordFamiliarity(state, {
        botId: entry.id, guildId, userId, name: userName, at: now
      });
      setMood(state, entry.id, 'hyped',
        { cause: 'vc join', intensity: 0.4 });
    }
    saveState();
  }
  return true;
}

export async function reactAll(msg, clients, emoji, count = 6) {
  if (msg.guildId && !gateAllows(msg.guildId, msg.channelId)) return 0;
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
  threadMessages.clear(); lastBotReply.clear(); replyMetaByMsg.clear();
  activityInterventions.clear(); entryNextAt.clear();
  followUpNextAt.clear(); announceNextAt.clear(); profileNextAt.clear();
  speakNextAt.clear(); speakChannelNextAt.clear(); speakQueues.clear();
  greetingAnsweredAt.clear();
  accessEmbedAt.clear();
}
