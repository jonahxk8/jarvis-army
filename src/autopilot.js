// Autopilot runtime — everything the army does on its own:
//   banter in live channels, autojoin VC, group automation,
//   the v3 activity scheduler (interventions), scheduled events,
//   retention/onboarding touches, and VC social movement.
//
// Hard rules, in order, for every proactive action below:
//   allowlist (textGate/voiceGate, group restriction intersected)
//   > quiet/interact off > active hours > sleep (awake cast only)
//   > per-system kill switches > cooldowns > message budget.
// No proactive DMs, ever: retention/onboarding lines are in-server
// mentions in an allowed channel or they do not happen. Scheduled
// events respect active hours too — a 3am event slot does not wake
// the army up; dueEvents' grace window lets it start later instead
// only while still inside its slot+grace, otherwise it is skipped
// for that cycle (documented choice: active hours always win).

import {
  autoJoinGuilds, banterAllowed, cfg, guildCfg, liveChannels, saveState, state
} from './state.js';
import { store } from './store.js';
import { attachEars, live } from './army.js';
import {
  currentVoiceChannel, hasVoiceConnection, inVoiceGrace, join,
  leave, speak, voiceJoinedAt, voiceProfileForBot, voiceSlotsOf
} from './voice.js';
import {
  adoptExternalLobby, adoptExternalTemp, externalLobbies,
  externalTemps, jtcTemps, lobbyWaitState, looksLikeJtcLobby,
  normalizeJtc, vcSweepDecision
} from './jtc.js';
import { isBlacklisted } from './channels.js';
import {
  contextStore, greetingRecentlyAnswered, humanActive, isBusy,
  isLightTouchText, lastHumanTopic, revivalTick, runConvo, sendAsBot,
  shortenLightReply, splitSendParts, stripSendDelimiter
} from './chat.js';
import * as chatNs from './chat.js';
import { vibeScale } from './human.js';
import { config, log } from './core.js';
import { parseEnvInt } from './util.js';
import { normalizeVcAuto, vcAutoDecision } from './vc-auto.js';
import { logEvent } from './logging.js';
import { guildApproved } from './whitelist.js';
import { awakeRecords, markActivityFor } from './alive.js';
import {
  actingLeader, automationAllows, dutyGroup, listGroups,
  localHourAt, normalizeAutomation, orderByLeader
} from './config.js';
import {
  effectivePersonality, ensureV3State, guildActivity, guildV3State,
  interventionText, recordCastInteraction, systemEnabled, textGate,
  voiceGate
} from './v3.js';
import {
  dueEvents, endEvent, eventExpired, isChaosHour, pickIntervention,
  readServerStateDetailed, recordIntervention, recordInterventionOutcome,
  tallyVotes, triviaRound, currentMatch
} from './activity.js';
import {
  inactiveMembers, markOnboardingTouch, milestoneCheck, onboardingStep
} from './progression.js';
import { discussionPrompt, vcSilencePrompt } from './content.js';
import { pollLines, storyOpener, nextStoryLine, wouldYouRather } from './games.js';
import {
  affinityBetween, goalFor, moodFor, rivalryBetween, vcOrder
} from './advanced.js';
import { activityRhythm } from './realism.js';
import { callEngine } from './brain.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length) % arr.length];

// Banter cadence: a short exchange every ~1-3 minutes in eligible
// channels. Lively enough to feel alive, sparse enough to not spam.
const MIN_MS = parseEnvInt(process.env.AUTOCHAT_MIN_MS, 60_000, { min: 5000, max: 3_600_000 });
const MAX_MS = Math.max(MIN_MS,
  parseEnvInt(process.env.AUTOCHAT_MAX_MS, 180_000, { min: 5000, max: 3_600_000 }));
const jitter = () => MIN_MS + Math.random() * (MAX_MS - MIN_MS);

let mother = null;
let followActive = () => false;
let reconcile = null;
const busy = new Set(); // subsystem reentrancy guards

const nextBanterAt = new Map(); // channelId -> timestamp
const nextGroupBanterAt = new Map(); // group name -> timestamp
const pendingOutcomes = []; // bounded intervention outcome ledger
const triviaReveals = new Map(); // channelId -> {guildId, answerText, at}
const retentionAt = new Map(); // guildId -> last retention action
const vcPullAt = new Map(); // guildId -> last vc-pull line
const vcSilenceAt = new Map(); // voiceChannelId -> last silence prompt
const vcMoveAt = new Map(); // guildId -> last social VC move
const vcAutoJoinAt = new Map(); // channelId -> last autonomous join
const emptyVcSince = new Map(); // `${botId}:${channelId}` -> since
const sendLog = new Map(); // channelId -> [timestamps] proactive budget

export function start(client, isFollowing) {
  mother = client;
  followActive = isFollowing;
  clearInterval(reconcile);
  ensureV3State(state, { now: Date.now() });
  let beats = 0;
  const run = (name, fn) => {
    if (busy.has(name)) return;
    busy.add(name);
    Promise.resolve()
      .then(fn)
      .catch((e) => log.warn(name, e.message))
      .finally(() => busy.delete(name));
  };
  reconcile = setInterval(() => {
    beats++;
    if (beats % 3 === 0) run('autojoin', tick);
    if (beats % 6 === 0) run('revival', () => revivalTick(mother));
    if (beats % 6 === 0) run('groups', groupAutomationTick);
    if (beats % 6 === 3) run('outcomes', outcomeTick);
    if (beats % 12 === 0) run('activity', activityTick);
    if (beats % 12 === 6) run('events', eventTick);
    if (beats % 12 === 9) run('vc-social', vcSocialTick);
    if (beats % 72 === 36) run('retention', retentionTick);
    run('banter', banterTick);
  }, 5000);
  reconcile.unref?.();
  refresh();
}

export function stop() {
  clearInterval(reconcile);
  reconcile = null;
  nextBanterAt.clear();
  nextGroupBanterAt.clear();
  pendingOutcomes.length = 0;
  triviaReveals.clear();
}

export function refresh() {
  const soon = Date.now() + 15_000 + Math.random() * 30_000;
  for (const id of liveChannels()) {
    if ((nextBanterAt.get(id) ?? Infinity) > soon) nextBanterAt.set(id, soon);
  }
}

export const banterStats = () => ({ channels: nextBanterAt.size, minMs: MIN_MS, maxMs: MAX_MS });
export const autopilotStats = () => ({
  ...banterStats(),
  pendingOutcomes: pendingOutcomes.length,
  triviaReveals: triviaReveals.size,
  busy: [...busy]
});

// --- optional engine (own local AI / retention brain) -----------------
// Loaded dynamically so a missing/older engine module can never take
// the runtime down; every call is shape-tolerant and failure-proof.
let engine = null;
let engineTriedAt = 0;
async function loadEngine() {
  if (engine) return engine;
  if (Date.now() - engineTriedAt < 5 * 60_000) return null;
  engineTriedAt = Date.now();
  try {
    engine = await import('./engine.js');
    if (engine.ensureEngineState) {
      callEngine(engine.ensureEngineState, { state, opts: { state } });
    }
  } catch {
    engine = null;
  }
  return engine;
}
// Retention gate: hard gates (allowlist/interact/active-hours/
// budget) have already passed by the time this runs; the engine
// decides whether the moment is organic. Onboarding/inactive
// touches are schedule-driven, so only a hard-gate refusal blocks
// them; open-loop resumes obey the full decision.
const engineAllows = async (kind, ctx) => {
  const eng = await loadEngine();
  if (!eng?.retentionDecision) return true;
  const now = ctx.now ?? Date.now();
  const signals = ctx.signals ?? {};
  const opts = {
    state, kind, type: kind, ...ctx, now,
    channelAllowed: true, interact: true, activeHours: true,
    budgetRoom: true,
    humansActive: signals.humansActive30m ?? ctx.humansActive ?? 1,
    messagesLastHour: signals.messagesLastHour ?? ctx.messagesLastHour ?? 0,
    vcHumans: signals.vcHumans ?? ctx.vcHumans ?? 0,
    quietMs: ctx.quietMs
      ?? (signals.lastHumanAt ? now - signals.lastHumanAt : 20 * 60_000),
    openLoopDue: kind === 'open-loop',
    newMembers: kind === 'onboarding' ? 1 : signals.newMembersToday ?? 0
  };
  const decision = callEngine(eng.retentionDecision, { state, opts });
  if (typeof decision === 'boolean') return decision;
  if (!decision || typeof decision !== 'object') return true;
  if (decision.allow !== undefined) return Boolean(decision.allow);
  if (decision.action && decision.action !== 'none') return true;
  if (kind === 'onboarding' || kind === 'inactive') {
    return !/not allowed|interaction off|active hours|budget|cooldown/
      .test(decision.reason ?? '');
  }
  return false;
};

// --- shared helpers ---------------------------------------------------

const activeHoursOk = (now = Date.now()) =>
  automationAllows(state, { now, timeZone: config.sleepTz });

// Proactive send budget: chat.js budgets reactive lines internally;
// autopilot keeps its own per-channel ledger so interventions,
// events and retention can never stack into spam.
function budgetOk(channelId, now = Date.now(), cap = 6) {
  const list = (sendLog.get(channelId) ?? []).filter((at) => now - at < 60_000);
  sendLog.set(channelId, list);
  if (sendLog.size > 200) {
    for (const [id, rows] of sendLog) if (!rows.length) sendLog.delete(id);
  }
  return list.length < cap;
}
async function sendProactive(entry, channel, text, kind = 'proactive') {
  if (!entry || !channel || !text) return null;
  if (!budgetOk(channel.id)) return null;
  // `|||` splits only when the proactive budget has room for every
  // part; otherwise it merges to plain spaces (never sent raw).
  let parts = splitSendParts(text, 3);
  const used = (sendLog.get(channel.id) ?? [])
    .filter((at) => Date.now() - at < 60_000).length;
  if (parts.length > Math.max(1, 6 - used)) {
    parts = [parts.join(' ')];
  }
  const sent = await sendAsBot(entry.client, entry.rec, channel,
    parts.join(' ||| '), kind);
  if (sent) {
    const list = sendLog.get(channel.id) ?? [];
    for (let i = 0; i < parts.length; i++) list.push(Date.now());
    sendLog.set(channel.id, list);
  }
  return sent;
}

function awakeEntries(guildId = null) {
  const awake = new Set(awakeRecords(
    [...live.keys()].map((id) => store.byId(id)).filter(Boolean))
    .map((r) => r.id));
  return [...live.entries()]
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .filter(({ id, client, rec }) => rec?.enabled && awake.has(id)
      && (!guildId || client.guilds.cache.has(guildId)));
}

const batteryOf = (rec) => {
  const raw = rec?.battery ?? state.batteries?.[rec?.id]
    ?? state.battery?.[rec?.id] ?? null;
  const value = typeof raw === 'object' && raw !== null ? raw.battery : raw;
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
};

// Score a cast: personality energy/topic-drive, advanced mood, daily
// goal, activity rhythm, social battery, group leadership and duty
// are all soft factors; sleep/allowlist already filtered hard.
function scoreEntry(entry, { kind = null, guildId = null, now = Date.now() } = {}) {
  let score = Math.random() * 0.35;
  try {
    const profile = effectivePersonality(state, entry.rec);
    score += (profile.energy ?? 0.5) * 0.5;
    if (kind === 'debate' || kind === 'hot-take' || kind === 'roast') {
      score += (profile.mean ?? 0.5) * 0.35;
    }
    if (kind === 'question' || kind === 'trend-topic') {
      score += (profile.curiosity ?? profile.energy ?? 0.5) * 0.3;
    }
  } catch { /* personality is a soft factor only */ }
  if (systemEnabled(state, 'advanced')) {
    const mood = moodFor(state, entry.id, { now });
    if (mood.mood === 'bored') score += 0.45; // bored bots start topics
    else if (mood.mood === 'hyped') score += 0.3;
    else if (mood.mood === 'tired') score -= 0.4;
    else if (mood.mood === 'salty'
      && (kind === 'debate' || kind === 'roast')) score += 0.25;
    const goal = goalFor(state, entry.rec, { now, timeZone: config.sleepTz });
    if (!goal.done && (goal.type === 'start-topic'
      || (goal.type === 'win-debate' && kind === 'debate')
      || (goal.type === 'roast-rival' && kind === 'roast'))) score += 0.3;
  }
  const battery = batteryOf(entry.rec);
  if (battery !== null) score += (battery - 0.5) * 0.5;
  try {
    score += (activityRhythm(entry.rec, now, config.sleepTz).onlineChance - 0.5) * 0.3;
  } catch { /* rhythm is soft too */ }
  for (const group of listGroups(state)) {
    if (group.guildId && guildId && group.guildId !== guildId) continue;
    if (group.leaderId === entry.id) { score += 0.25; break; }
  }
  return score;
}

function pickCast(guildId, count, { kind = null, group = null, now = Date.now() } = {}) {
  let pool = awakeEntries(guildId);
  if (group) {
    const members = new Set(group.memberIds);
    pool = pool.filter((e) => members.has(e.id));
    pool = orderByLeader(group, pool);
    const leader = actingLeader(group, pool);
    if (leader) pool = [leader, ...pool.filter((e) => e.id !== leader.id)];
    return pool.slice(0, count);
  }
  const duty = dutyGroup(state, 'welcomeDuty', guildId);
  const scored = pool
    .map((entry) => ({
      entry,
      score: scoreEntry(entry, { kind, guildId, now })
        + (duty?.memberIds.includes(entry.id) ? 0.15 : 0)
    }))
    .sort((a, b) => b.score - a.score);
  const cast = [];
  for (const { entry } of scored) {
    if (cast.length >= count) break;
    // Second/third picks lean toward rivals for debate/roast (an
    // actual argument) and allies for everything else.
    if (cast.length && systemEnabled(state, 'advanced')) {
      const rel = rivalryBetween(state, cast[0].id, entry.id)
        - affinityBetween(state, cast[0].id, entry.id);
      const wanted = kind === 'debate' || kind === 'roast' ? rel : -rel;
      if (wanted < -0.6 && scored.length > count + 1) continue;
    }
    cast.push(entry);
  }
  return cast;
}

const channelInteractOn = (channelId) => {
  const raw = state.channels?.[channelId];
  if (raw && raw.interact !== undefined) return raw.interact !== false;
  return state.interactDefault !== false;
};

function textChannelsOf(guild) {
  return [...(guild?.channels?.cache?.values() ?? [])]
    .filter((ch) => ch?.isTextBased?.() && !ch.isThread?.() && ch.viewable !== false);
}
function voiceChannelsOf(guild) {
  return [...(guild?.channels?.cache?.values() ?? [])]
    .filter((ch) => ch?.members && (ch.isVoiceBased?.()
      || ch.type === 2 || ch.type === 13));
}
const humansIn = (channel) => {
  const byId = new Map();
  for (const m of channel?.members?.values?.() ?? []) {
    if (!m.user?.bot) byId.set(m.id, m);
  }
  // Voice-state cache union: channel.members can lag an external
  // temp move; the temp owner must count as present.
  const guild = channel?.guild ?? null;
  for (const vs of guild?.voiceStates?.cache?.values?.() ?? []) {
    if (vs.channelId === channel?.id && vs.member
      && !vs.member.user?.bot) byId.set(vs.id, vs.member);
  }
  return [...byId.values()];
};
const voiceBlacklisted = (guildId, channelId) => isBlacklisted(
  state.guilds?.[guildId]?.channelAccess, channelId);

// External J2C lobby (Bleed "join to create") detection for a
// live channel: registered lobby, lobby-like name, or our own
// configured JTC lobby. Seeing one registers it so the move
// handler and later sweeps agree it is a lobby even if the
// channel is renamed mid-wait.
function lobbyInfoFor(guildId, channel, now = Date.now()) {
  if (!guildId || !channel?.id) return { isLobby: false, adoptedAt: null };
  const ownLobbyId = normalizeJtc(guildCfg(guildId).jtc)?.channelId;
  const isLobby = externalLobbies.has(channel.id)
    || channel.id === ownLobbyId
    || looksLikeJtcLobby({ name: channel.name });
  if (!isLobby) return { isLobby: false, adoptedAt: null };
  const entry = adoptExternalLobby({
    channelId: channel.id, guildId, name: channel.name ?? null, now
  });
  return { isLobby: true, adoptedAt: entry?.adoptedAt ?? null };
}

// Is this bot still waiting out an external system's move from
// a J2C lobby to its temp? While true, no empty/allowlist/
// excess/social-move rule in this file may bounce it out —
// only blacklist/unapproved (checked by callers first) or an
// explicit leave ends the wait early.
function inLobbyWait(client, guildId, channel, now = Date.now()) {
  const info = lobbyInfoFor(guildId, channel, now);
  if (!info.isLobby) return false;
  return lobbyWaitState({
    isLobby: true,
    joinedAt: voiceJoinedAt(client, guildId),
    lobbyAdoptedAt: info.adoptedAt,
    now
  }).waiting;
}

// Signals for one guild, approximated from what the runtime can see:
// contextStore (distinct human speakers / human messages), voice
// channel membership, onboarding joinedAt + member cache joins.
function guildSignals(guild, now = Date.now()) {
  const speakers = new Set();
  let messagesLastHour = 0;
  let lastHumanAt = 0;
  const perChannel = new Map();
  for (const ch of textChannelsOf(guild)) {
    let channelLast = 0;
    for (const m of contextStore.recent(ch.id, 30)) {
      if (m.bot) continue;
      if (now - m.at < 30 * 60_000) speakers.add(m.speaker);
      if (now - m.at < 60 * 60_000) messagesLastHour++;
      channelLast = Math.max(channelLast, m.at);
    }
    perChannel.set(ch.id, channelLast);
    lastHumanAt = Math.max(lastHumanAt, channelLast);
  }
  let vcHumans = 0;
  let bestVc = null;
  for (const ch of voiceChannelsOf(guild)) {
    const humans = humansIn(ch).length;
    vcHumans += humans;
    if (humans && (!bestVc || humans > bestVc.humans)) {
      bestVc = { channel: ch, humans };
    }
  }
  const dayStart = now - 24 * 60 * 60_000;
  let newMembersToday = 0;
  for (const [key, rec] of Object.entries(state.onboarding ?? {})) {
    if (key.startsWith(`${guild.id}:`) && rec?.joinedAt > dayStart) {
      newMembersToday++;
    }
  }
  if (!newMembersToday) {
    for (const member of guild.members?.cache?.values() ?? []) {
      if (!member.user?.bot && member.joinedTimestamp > dayStart) {
        newMembersToday++;
      }
    }
  }
  return {
    humansActive30m: speakers.size,
    messagesLastHour,
    vcHumans,
    newMembersToday,
    hour: localHourAt(now, config.sleepTz),
    lastHumanAt,
    perChannel,
    bestVc
  };
}

// Allowed text channel for a proactive line: prefer the most
// recently human-active allowed channel with interact on; fall back
// to welcome/home/system only when those are allowed too.
function chooseTextChannel(guild, signals, { group = null } = {}) {
  const usable = textChannelsOf(guild).filter((ch) =>
    textGate(state, guild.id, ch.id, group)
    && channelInteractOn(ch.id)
    && !isBusy(ch.id)
    && budgetOk(ch.id));
  if (!usable.length) return null;
  const byId = new Map(usable.map((ch) => [ch.id, ch]));
  const recent = usable
    .filter((ch) => (signals?.perChannel?.get(ch.id) ?? 0) > 0)
    .sort((a, b) => (signals.perChannel.get(b.id) ?? 0)
      - (signals.perChannel.get(a.id) ?? 0));
  if (recent.length
    && Date.now() - (signals.perChannel.get(recent[0].id) ?? 0) < 6 * 60 * 60_000) {
    return recent[0];
  }
  const g = guildCfg(guild.id);
  const fallbacks = [
    g.welcome?.channelId,
    group?.settings?.homeChannelId,
    guild.systemChannelId,
    ...listGroups(state)
      .filter((grp) => !grp.guildId || grp.guildId === guild.id)
      .map((grp) => grp.settings?.homeChannelId)
  ];
  for (const id of fallbacks) if (id && byId.has(id)) return byId.get(id);
  return recent[0]
    ?? usable.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
}

function qualifyingVc(guild, signals) {
  const g = guildCfg(guild.id);
  const configured = [g.autoJoin?.channelId, g.jtc?.channelId,
    ...listGroups(state)
      .filter((grp) => !grp.guildId || grp.guildId === guild.id)
      .map((grp) => grp.settings?.vcChannelId)].filter(Boolean);
  if (signals.bestVc
    && voiceGate(state, guild.id, signals.bestVc.channel.id)) {
    return signals.bestVc.channel;
  }
  for (const id of configured) {
    const ch = guild.channels.cache.get(id);
    if (ch && voiceGate(state, guild.id, id)) return ch;
  }
  return null;
}

const noteIntervention = (payload) => {
  try {
    const fn = chatNs.noteActivityIntervention;
    if (typeof fn === 'function') {
      Promise.resolve(fn(payload)).catch(() => {});
    }
  } catch { /* learning hook is optional */ }
};

// --- autojoin ---------------------------------------------------------

async function tick() {
  if (!mother || followActive()) return;
  if (!activeHoursOk()) return;
  for (const g of autoJoinGuilds()) {
    const guild = mother.guilds.cache.get(g.guildId);
    const ch = guild?.channels.cache.get(g.channelId);
    if (!ch) continue;
    const members = awakeEntries(g.guildId);
    const here = members.filter(({ client }) =>
      currentVoiceChannel(client, g.guildId) === g.channelId);
    if (!voiceGate(state, g.guildId, g.channelId)) {
      // Blacklist/unapproved wins over a stale autojoin config.
      // Allowlist-miss alone never evicts with a human present or
      // inside join grace (external temp protection).
      const hard = !guildApproved(state, g.guildId)
        || voiceBlacklisted(g.guildId, g.channelId);
      if (hard || (humansIn(ch).length === 0)) {
        for (const { client } of here) {
          if (!hard && inVoiceGrace(client, Date.now(), g.guildId)) continue;
          // J2C lobby: empty is normal, Bleed move still pending.
          if (!hard && inLobbyWait(client, g.guildId, ch)) continue;
          leave(client, hard ? 'blacklisted' : 'channel-not-allowed',
            g.guildId);
        }
      }
      continue;
    }
    const min = g.min ?? 3;
    const max = g.max ?? 8;
    if (here.length < min) {
      const group = listGroups(state).find((grp) =>
        grp.settings?.vcChannelId === g.channelId
        && (!grp.guildId || grp.guildId === g.guildId));
      let picks = members.filter(({ client }) =>
        !hasVoiceConnection(client, g.guildId));
      if (group) {
        picks = orderByLeader(group, picks);
      } else {
        const leaderIds = new Set(listGroups(state)
          .filter((grp) => !grp.guildId || grp.guildId === g.guildId)
          .map((grp) => grp.leaderId).filter(Boolean));
        picks = [
          ...picks.filter((e) => leaderIds.has(e.id)),
          ...vcOrder(state, picks.filter((e) => !leaderIds.has(e.id)))
        ];
      }
      for (const entry of picks.slice(0, min - here.length)) {
        const joined = await join(entry.client, g.channelId)
          .then(() => true).catch(() => false);
        if (joined && entry.rec.listener) {
          attachEars(entry.client, entry.rec, g.guildId);
        }
        if (joined) markActivityFor([entry.rec], 'vc', 10 * 60_000);
        await sleep(1100);
      }
    } else if (here.length > max) {
      // Never excess-evict a bot inside its join grace or its
      // J2C lobby wait (the external move has not landed yet).
      const excess = [...here]
        .filter(({ client }) => !inVoiceGrace(client, Date.now(), g.guildId)
          && !inLobbyWait(client, g.guildId, ch))
        .sort(() => Math.random() - 0.5)
        .slice(0, here.length - max);
      for (const { client } of excess) {
        leave(client, 'autojoin-over-max', g.guildId);
        await sleep(600);
      }
    }
  }
}

// --- banter -----------------------------------------------------------

async function banterTick() {
  if (!mother) return;
  const now = Date.now();
  const automation = normalizeAutomation(state.automation);
  if (!automationAllows(state, { now, timeZone: config.sleepTz })) return;
  for (const channelId of liveChannels()) {
    const due = nextBanterAt.get(channelId);
    if (due === undefined) {
      nextBanterAt.set(channelId, now + 20_000 + Math.random() * 40_000);
      continue;
    }
    if (now < due) continue;

    const channel = mother.channels.cache.get(channelId);
    if (!channel?.guildId || !channel.isTextBased?.() || isBusy(channelId)) {
      nextBanterAt.set(channelId, now + 30_000);
      continue;
    }
    if (!textGate(state, channel.guildId, channelId)) {
      nextBanterAt.set(channelId, now + 60_000); // allowlist wins
      continue;
    }
    const c = cfg(channelId, channel.guildId);
    if (!banterAllowed(c, { humanActive: humanActive(channelId, now) })) {
      nextBanterAt.set(channelId, now + 30_000);
      continue;
    }
    if (greetingRecentlyAnswered(channelId, now)) {
      nextBanterAt.set(channelId, now + 60_000);
      continue;
    }
    const homeGroup = listGroups(state).find((grp) =>
      grp.settings?.homeChannelId === channelId
      && (!grp.guildId || grp.guildId === channel.guildId));
    let cast = pickCast(channel.guildId, 3, { group: homeGroup ?? null, now });
    if (cast.length < 2 && homeGroup) {
      cast = pickCast(channel.guildId, 3, { now });
    }
    if (cast.length < 2) {
      nextBanterAt.set(channelId, now + 30_000);
      continue;
    }
    nextBanterAt.set(channelId, now + jitter()
      / (vibeScale(c.vibe).banter * (c.banterScale ?? 1) * automation.banterScale));
    const chosen = cast.slice(0, Math.min(cast.length, 2 + (Math.random() < 0.4 ? 1 : 0)))
      .map(({ rec }) => rec);
    const turns = 2 + Math.floor(Math.random() * 4);
    await runConvo(channel, chosen[0], chosen[1], turns, {
      clients: live, cast: chosen,
      topic: (() => {
        const t = contextStore.currentTopic(channelId)
          ?? lastHumanTopic(channelId);
        return t && !isLightTouchText(t) ? t : null;
      })()
    });
  }
  const known = new Set(liveChannels());
  for (const id of nextBanterAt.keys()) if (!known.has(id)) nextBanterAt.delete(id);
}

// --- group automation -------------------------------------------------

async function groupAutomationTick() {
  if (!mother) return;
  const now = Date.now();
  if (!activeHoursOk(now)) return;
  for (const group of listGroups(state)) {
    const guildId = group.guildId
      ?? mother.channels.cache.get(
        group.settings.homeChannelId ?? group.settings.vcChannelId)?.guildId
      ?? null;
    const members = awakeEntries(guildId)
      .filter((e) => group.memberIds.includes(e.id));
    const ordered = orderByLeader(group, members);
    const leader = actingLeader(group, ordered);
    const castOrder = leader
      ? [leader, ...ordered.filter((e) => e.id !== leader.id)] : ordered;

    if (group.automation.autoBanter && group.settings.homeChannelId
      && castOrder.length >= 2) {
      const due = nextGroupBanterAt.get(group.name) ?? 0;
      const channel = mother.channels.cache.get(group.settings.homeChannelId);
      if (now >= due && channel?.guildId && channel.isTextBased?.()
        && !greetingRecentlyAnswered(channel.id, now)
        && !isBusy(channel.id)
        && textGate(state, channel.guildId, channel.id, group)
        && banterAllowed(cfg(channel.id, channel.guildId), { humanActive: humanActive(channel.id, now) })) {
        const cast = castOrder
          .filter((e) => e.client.guilds.cache.has(channel.guildId))
          .slice(0, 3);
        if (cast.length >= 2) {
          const scale = normalizeAutomation(state.automation).banterScale;
          nextGroupBanterAt.set(group.name, now + jitter() / Math.max(0.25, scale));
          markActivityFor(cast.map((e) => e.rec), 'group', 5 * 60_000);
          const recs = cast.map((e) => e.rec);
          await runConvo(channel, recs[0], recs[1],
            2 + Math.floor(Math.random() * 4), {
              clients: live, cast: recs,
              topic: group.settings.niche
                ?? contextStore.currentTopic(channel.id)
                ?? lastHumanTopic(channel.id),
              vibe: group.settings.vibe ?? undefined,
              speedScale: group.settings.speed === 'instant'
                ? 4 : (group.settings.speed ?? 1)
            });
        }
      }
    }

    if (group.automation.autoJoinVc && group.settings.vcChannelId
      && castOrder.length) {
      const channel = mother.channels.cache.get(group.settings.vcChannelId);
      if (!channel?.guildId || !channel.members) continue;
      const allowed = voiceGate(state, channel.guildId, channel.id, group);
      const humans = humansIn(channel).length;
      const minHumans = group.settings.minHumans ?? 1;
      if (allowed && humans >= minHumans) {
        // Leader first, staggered, relationship order after that.
        const joinOrder = [castOrder[0],
          ...vcOrder(state, castOrder.slice(1))].filter(Boolean);
        for (const entry of joinOrder) {
          if (!entry.client.guilds.cache.has(channel.guildId)) continue;
          if (hasVoiceConnection(entry.client, channel.guildId)) continue;
          const joined = await join(entry.client, channel.id)
            .then(() => true).catch(() => false);
          if (joined && entry.rec.listener) {
            attachEars(entry.client, entry.rec, channel.guildId);
          }
          if (joined) markActivityFor([entry.rec], 'group', 10 * 60_000);
          await sleep(900);
        }
      } else if (!allowed || humans === 0) {
        for (const entry of castOrder) {
          if (currentVoiceChannel(entry.client, channel.guildId)
            !== channel.id) continue;
          // Grace + human-present + J2C lobby-wait protection,
          // scoped to this guild. An empty lobby is mid-move,
          // not a dead group VC.
          if (humans > 0 && !voiceBlacklisted(channel.guildId, channel.id)) {
            continue;
          }
          if (inVoiceGrace(entry.client, Date.now(), channel.guildId)
            && !voiceBlacklisted(channel.guildId, channel.id)) continue;
          if (inLobbyWait(entry.client, channel.guildId, channel)
            && !voiceBlacklisted(channel.guildId, channel.id)) continue;
          leave(entry.client,
            humans === 0 ? 'group-vc-empty' : 'channel-not-allowed',
            channel.guildId);
        }
      }
    }
  }
}

// --- activity scheduler ------------------------------------------------

function welcomeBackTarget(guild, now) {
  // A new/inactive member who is still in the server, or null.
  for (const [key, rec] of Object.entries(state.onboarding ?? {})) {
    if (!key.startsWith(`${guild.id}:`)) continue;
    const userId = key.slice(guild.id.length + 1);
    const member = guild.members?.cache?.get(userId);
    if (member && !member.user.bot
      && now - (rec.joinedAt ?? 0) < 7 * 24 * 60 * 60_000) return member;
  }
  for (const [key, user] of Object.entries(state.progression?.users ?? {})) {
    if (!key.startsWith(`${guild.id}:`)) continue;
    const userId = key.slice(guild.id.length + 1);
    const member = guild.members?.cache?.get(userId);
    if (member && !member.user.bot
      && now - (user.lastSeenAt ?? 0) > 7 * 24 * 60 * 60_000) return member;
  }
  return null;
}

async function executeIntervention(guild, channel, kind, signals, now) {
  if (greetingRecentlyAnswered(channel.id, now)) return null;
  const cast = pickCast(guild.id, 3, { kind, now });
  if (!cast.length) return null;
  const [lead, second] = cast;
  const topic = contextStore.currentTopic(channel.id, now)
    ?? lastHumanTopic(channel.id) ?? null;
  const vibe = cfg(channel.id, guild.id).vibe ?? 'normal';
  let executed = kind;
  let lines = []; // [{entry, text}]
  let reactions = null;

  const opener = (k, extra = {}) => interventionText(k, {
    bot: lead.rec, topic, trends: state.trends ?? [],
    niche: effectivePersonality(state, lead.rec).niches?.[0] ?? null,
    date: new Date(now), ...extra
  });

  switch (kind) {
    case 'welcome-back': {
      const target = welcomeBackTarget(guild, now);
      if (!target) { executed = 'question'; lines = [{ entry: lead, text: opener('question').text }]; break; }
      lines = [{
        entry: lead,
        text: pick([
          `<@${target.id}> say something so chat can judge u`,
          `<@${target.id}> ur turn. drop a take`,
          `<@${target.id}> been quiet. whats ur excuse`
        ])
      }];
      break;
    }
    case 'vc-invite': {
      const vc = qualifyingVc(guild, signals);
      if (!vc) { executed = 'question'; lines = [{ entry: lead, text: opener('question').text }]; break; }
      lines = [{ entry: lead, text: opener('vc-invite', { vcName: vc.name }).text }];
      const inVc = cast.find((e) =>
        currentVoiceChannel(e.client, guild.id) === vc.id);
      if (inVc && inVc.id !== lead.id) {
        lines.push({ entry: inVc, text: 'im already in there. its fine' });
      }
      break;
    }
    case 'poll': {
      const options = topic?.includes(' or ')
        ? topic.split(/\s+or\s+/i).slice(0, 2)
        : pick([['morning person', 'night owl'], ['texting', 'calling'],
          ['early', 'late'], ['sweet', 'salty']]);
      const poll = pollLines(cast.map((e) => e.rec), options);
      lines = [{ entry: lead, text: poll.opener.text }];
      if (second && poll.votes[1]) lines.push({ entry: second, text: poll.votes[1].text });
      reactions = ['1️⃣', '2️⃣'];
      break;
    }
    case 'story': {
      const recs = cast.map((e) => e.rec);
      lines = [{ entry: lead, text: storyOpener(recs, { topic }).text }];
      if (second) {
        lines.push({
          entry: second,
          text: nextStoryLine(second.rec, { cast: recs })
        });
      }
      break;
    }
    case 'wyr':
    case 'game': {
      const recs = cast.map((e) => e.rec);
      const { lines: wyr } = wouldYouRather(recs, { topic });
      lines = [{ entry: lead, text: wyr[0].text }];
      if (second && wyr[1]) lines.push({ entry: second, text: wyr[1].text });
      lines.push({ entry: cast[cast.length - 1], text: 'your turn chat' });
      executed = 'wyr';
      break;
    }
    case 'trivia': {
      const round = triviaRound();
      lines = [{
        entry: lead,
        text: `trivia. ${round.question} ${round.choices
          .map((c, i) => `${i + 1}. ${c}`).join(' ')}`
      }];
      triviaReveals.set(channel.id, {
        guildId: guild.id, answerText: round.answerText, at: now + 3 * 60_000
      });
      break;
    }
    case 'roast':
      lines = [{ entry: lead, text: opener('roast').text }];
      break;
    case 'debate': {
      const o = opener('debate');
      lines = [{ entry: lead, text: o.text }];
      if (second) {
        const against = rivalryBetween(state, lead.id, second.id) > 0.2
          || Math.random() < 0.6;
        lines.push({
          entry: second,
          text: against
            ? `against. ${o.topic ?? 'that'} is not that deep`
            : `for. and its not close`
        });
      }
      break;
    }
    case 'hot-take': {
      lines = [{ entry: lead, text: opener('hot-take').text }];
      if (second && Math.random() < 0.6) {
        lines.push({
          entry: second,
          text: pick(['hes right btw', 'wrong and loud about it',
            'finally someone said it', 'that take is doing cardio'])
        });
      }
      break;
    }
    default: { // question / trend-topic
      lines = [{ entry: lead, text: opener(kind).text }];
      if (second && Math.random() < 0.35) {
        lines.push({
          entry: second,
          text: pick(['my answer is the boring one and im right',
            'chat is gonna lie about this one', 'easy. next'])
        });
      }
    }
  }
  void vibe;

  let sent = null;
  for (const [i, line] of lines.entries()) {
    if (i > 0) await sleep(900 + Math.random() * 1400);
    const text = kind === 'trivia' ? stripSendDelimiter(line.text)
      : shortenLightReply(line.text, 160);
    const result = await sendProactive(line.entry, channel, text, 'proactive');
    if (i === 0) sent = result;
    if (!result && i === 0) return null; // never burn a cooldown on a failed send
  }
  if (reactions && sent) {
    for (const emoji of reactions) await sent.react?.(emoji).catch(() => {});
  }
  markActivityFor(cast.map((e) => e.rec),
    kind === 'debate' ? 'debate' : 'banter', 5 * 60_000);
  recordCastInteraction(state, cast.map((e) => e.id),
    kind === 'debate' || kind === 'roast' ? 'debate' : 'banter', { now });
  return { kind: executed, cast, topic };
}

async function activityTick() {
  if (!mother) return;
  const now = Date.now();
  if (!systemEnabled(state, 'activity')) return;
  if (!activeHoursOk(now)) return;
  ensureV3State(state, { now });

  // Trivia reveals ride this tick (one dry line, then done).
  for (const [channelId, reveal] of [...triviaReveals]) {
    if (now < reveal.at) continue;
    triviaReveals.delete(channelId);
    const guild = mother.guilds.cache.get(reveal.guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (!channel || !textGate(state, reveal.guildId, channelId)) continue;
    const cast = pickCast(reveal.guildId, 1, { now });
    if (cast[0]) {
      await sendProactive(cast[0], channel,
        `answer was ${reveal.answerText}. noted`, 'proactive');
    }
  }

  for (const guild of mother.guilds.cache.values()) {
    const activity = guildActivity(state, guild.id);
    if (!activity?.config?.enabled || !activity.config.scheduler?.enabled) continue;
    const signals = guildSignals(guild, now);
    const serverState = readServerStateDetailed(signals);
    const channel = chooseTextChannel(guild, signals);
    if (!channel) continue;
    const vibe = cfg(channel.id, guild.id).vibe ?? guildCfg(guild.id).defaults?.vibe ?? 'normal';
    const chaos = systemEnabled(state, 'events')
      && isChaosHour(activity, now, { timeZone: config.sleepTz });
    const pickResult = pickIntervention(serverState, {
      now,
      config: activity.config,
      cooldowns: activity.cooldowns,
      effectiveness: activity.effectiveness,
      vibe: chaos ? 'chaotic' : vibe,
      hasVc: Boolean(qualifyingVc(guild, signals)),
      vcHumans: signals.vcHumans,
      newMembers: signals.newMembersToday,
      chaosHour: chaos,
      greetingRecent: greetingRecentlyAnswered(channel.id, now),
      inActiveHours: true // already gated above; active hours always win
    });
    if (!pickResult || pickResult.kind === 'none') continue;
    const done = await executeIntervention(
      guild, channel, pickResult.kind, signals, now);
    if (!done) continue;
    recordIntervention(activity, {
      kind: done.kind, channelId: channel.id, at: now
    });
    noteIntervention({
      guildId: guild.id, channelId: channel.id, kind: done.kind,
      botId: done.cast[0]?.id ?? null, topic: done.topic, at: now,
      serverState: serverState.label
    });
    pendingOutcomes.push({
      guildId: guild.id, channelId: channel.id, kind: done.kind,
      topic: done.topic, at: now, dueAt: now + 20 * 60_000
    });
    if (pendingOutcomes.length > 100) {
      pendingOutcomes.splice(0, pendingOutcomes.length - 100);
    }
    saveState();
  }
}

async function outcomeTick() {
  const now = Date.now();
  for (let i = pendingOutcomes.length - 1; i >= 0; i--) {
    const pending = pendingOutcomes[i];
    const replies = contextStore.recent(pending.channelId, 30)
      .filter((m) => !m.bot && m.at > pending.at).length;
    const ripe = now >= pending.dueAt || replies >= 3
      || now - pending.at > 2 * 60 * 60_000;
    if (!ripe) continue;
    pendingOutcomes.splice(i, 1);
    const activity = guildActivity(state, pending.guildId);
    if (activity) {
      recordInterventionOutcome(activity, {
        kind: pending.kind, humanReplies: replies,
        withinMs: now - pending.at, at: now
      });
    }
    if (!replies && pending.topic) {
      // Dropped thread: let the engine remember it as an open loop
      // for a later quiet moment (retention tick resumes it).
      const eng = await loadEngine();
      if (eng?.recordOpenLoop) {
        const opts = {
          state, kind: pending.kind, type: pending.kind,
          guildId: pending.guildId, channelId: pending.channelId,
          topic: pending.topic, text: pending.topic, summary: pending.topic,
          at: pending.at, now
        };
        callEngine(eng.recordOpenLoop, { state, text: pending.topic, opts });
      }
    }
    saveState();
  }
}

// --- events -------------------------------------------------------------

function eventOpening(guild, type, cast, signals, now) {
  const lead = cast[0];
  const topic = signals.lastHumanAt
    ? contextStore.currentTopic(
      chooseTextChannel(guild, signals)?.id ?? '', now) : null;
  switch (type) {
    case 'daily-question':
      return {
        topic: null,
        lines: [{ entry: lead, text: discussionPrompt({ trends: state.trends ?? [] }) }]
      };
    case 'trivia-night': {
      const round = triviaRound();
      return {
        topic: null, usedTriviaIds: [round.id],
        lines: [{
          entry: lead,
          text: `first one. ${round.question} ${round.choices
            .map((c, i) => `${i + 1}. ${c}`).join(' ')}`
        }]
      };
    }
    case 'debate-league': {
      const o = interventionText('debate', { topic, bot: lead.rec });
      return {
        topic: o.topic,
        lines: [
          { entry: lead, text: `${o.topic}. im for it` },
          ...(cast[1] ? [{ entry: cast[1], text: 'against. obviously' }] : []),
          { entry: cast[cast.length - 1], text: 'chat picks a side. commit' }
        ]
      };
    }
    case 'wyr-marathon': {
      const { lines } = wouldYouRather(cast.map((e) => e.rec), { topic });
      return { topic, lines: [{ entry: lead, text: lines[0].text }] };
    }
    case 'roast-tournament': {
      const names = new Set();
      for (const ch of textChannelsOf(guild)) {
        for (const m of contextStore.recent(ch.id, 30)) {
          if (!m.bot && now - m.at < 24 * 60 * 60_000) names.add(m.speaker);
        }
      }
      const participants = [...names].slice(0, 6);
      for (const entry of cast) {
        if (participants.length >= 8) break;
        participants.push(entry.rec.label);
      }
      return { topic: null, participants, lines: [] }; // match line added by caller
    }
    case 'bot-of-week': {
      const names = awakeEntries(guild.id).slice(0, 12)
        .map((e) => e.rec.label).join(', ');
      return {
        topic: null,
        participants: awakeEntries(guild.id).map((e) => e.id),
        lines: [{
          entry: lead,
          text: `say jarvis vote <name>. options: ${names}`
        }]
      };
    }
    case 'chaos-hour':
      return {
        topic: null,
        lines: [{
          entry: lead,
          text: interventionText('hot-take', { bot: lead.rec, topic }).text
        }]
      };
    default:
      return { topic: null, lines: [] };
  }
}

async function eventTick() {
  if (!mother) return;
  const now = Date.now();
  // Active hours gate event starts AND prompt advances; expiry
  // recaps still go out (closing an event is not proactive spam).
  const hoursOk = activeHoursOk(now);
  for (const guild of mother.guilds.cache.values()) {
    const activity = guildActivity(state, guild.id);
    if (!activity) continue;
    const signals = guildSignals(guild, now);
    const active = activity.events.active;

    if (active && eventExpired(activity, now)) {
      const results = {};
      if (active.type === 'bot-of-week') {
        const tally = tallyVotes(activity);
        const winner = tally.winner
          ? (store.byId(tally.winner)?.label
            ?? store.all().find((r) => r.discordId === tally.winner)?.label
            ?? tally.winner) : null;
        if (winner) results.winner = winner;
      }
      const scores = Object.entries(active.scores ?? {})
        .sort((a, b) => b[1] - a[1]);
      if (scores.length && !results.winner) results.winner = scores[0][0];
      const ended = endEvent(activity, { now, results });
      saveState();
      if (ended?.recap && systemEnabled(state, 'events')) {
        const channel = (active.channelId
          && textGate(state, guild.id, active.channelId)
          && guild.channels.cache.get(active.channelId))
          || chooseTextChannel(guild, signals);
        const cast = pickCast(guild.id, 1, { now });
        if (channel && cast[0]) {
          await sendProactive(cast[0], channel, ended.recap, 'proactive');
        }
      }
      continue;
    }

    if (active) {
      // Advance trivia/wyr sparingly, only after humans responded.
      if (!hoursOk || !systemEnabled(state, 'events')) continue;
      if (!['trivia-night', 'wyr-marathon'].includes(active.type)) continue;
      const runtime = active.runtime ??= { lastPromptAt: active.startedAt, prompts: 0 };
      if (runtime.prompts >= 8 || now - runtime.lastPromptAt < 4 * 60_000) continue;
      const channel = active.channelId
        ? guild.channels.cache.get(active.channelId) : null;
      if (!channel || !textGate(state, guild.id, channel.id)
        || !channelInteractOn(channel.id) || isBusy(channel.id)) continue;
      const responded = contextStore.recent(channel.id, 30)
        .some((m) => !m.bot && m.at > runtime.lastPromptAt);
      if (!responded) continue;
      const cast = pickCast(guild.id, 2, { now });
      if (!cast.length) continue;
      let text = null;
      if (active.type === 'trivia-night') {
        const round = triviaRound({ usedIds: runtime.usedTriviaIds ?? [] });
        runtime.usedTriviaIds = [...(runtime.usedTriviaIds ?? []), round.id].slice(-20);
        text = `next. ${round.question} ${round.choices
          .map((c, i) => `${i + 1}. ${c}`).join(' ')}`;
      } else {
        text = wouldYouRather(cast.map((e) => e.rec)).lines[0].text;
      }
      const sent = await sendProactive(cast[0], channel, text, 'proactive');
      if (sent) {
        runtime.lastPromptAt = now;
        runtime.prompts++;
        active.rounds = (active.rounds ?? 0) + 1;
        markActivityFor(cast.map((e) => e.rec), 'event', 10 * 60_000);
        saveState();
      }
      continue;
    }

    if (!hoursOk || !systemEnabled(state, 'events')
      || !systemEnabled(state, 'activity')) continue;
    const humans = signals.humansActive30m + signals.vcHumans;
    const due = dueEvents(activity, {
      now, timeZone: config.sleepTz, humans
    });
    if (!due.length) continue;
    const channel = chooseTextChannel(guild, signals);
    if (!channel) continue;
    const cast = pickCast(guild.id, 3, { now });
    if (!cast.length) continue;
    const type = due[0].type;
    const opening = eventOpening(guild, type, cast, signals, now);
    if (type === 'roast-tournament'
      && (opening.participants?.length ?? 0) < 2) continue;
    const previousLastRun = activity.events.lastRun[type] ?? 0;
    const started = startEvent(activity, type, {
      now, topic: opening.topic ?? null,
      participants: opening.participants ?? cast.map((e) => e.id),
      channelId: channel.id
    });
    if (!started) continue;
    started.runtime = {
      lastPromptAt: now, prompts: 0,
      usedTriviaIds: opening.usedTriviaIds ?? []
    };
    const lines = [
      { entry: cast[0], text: started.announcement },
      ...opening.lines
    ];
    if (type === 'roast-tournament') {
      const match = currentMatch(activity);
      if (match) {
        lines.push({
          entry: cast[1] ?? cast[0],
          text: `first match: ${match.a} vs ${match.b}. chat votes, say the name`
        });
      }
    }
    let announced = null;
    for (const [i, line] of lines.entries()) {
      if (!line.text) continue;
      if (i > 0) await sleep(900 + Math.random() * 1200);
      const sent = await sendProactive(line.entry, channel, line.text, 'proactive');
      if (i === 0) announced = sent;
    }
    if (!announced) {
      // Roll back so a failed announce does not burn the schedule.
      activity.events.active = null;
      if (previousLastRun) activity.events.lastRun[type] = previousLastRun;
      else delete activity.events.lastRun[type];
      continue;
    }
    markActivityFor(cast.map((e) => e.rec), 'event', 15 * 60_000);
    recordCastInteraction(state, cast.map((e) => e.id), 'event', { now });
    saveState();
  }
}

// --- retention / onboarding / milestones -------------------------------

function retentionState(guildId) {
  const g = guildV3State(state, guildId);
  g.retention = g.retention && typeof g.retention === 'object' ? g.retention : {};
  return g.retention;
}

export async function checkGuildMilestones(guild, { announce = true } = {}) {
  if (!guild?.id || !mother) return [];
  const now = Date.now();
  const retention = retentionState(guild.id);
  let messageCount = 0;
  for (const [key, user] of Object.entries(state.progression?.users ?? {})) {
    if (key.startsWith(`${guild.id}:`)) {
      messageCount += user.stats?.messages ?? 0;
    }
  }
  const memberCount = guild.memberCount ?? guild.members?.cache?.size ?? 0;
  const crossed = (retention.prevMemberCount === undefined
    && retention.prevMessageCount === undefined)
    ? [] // first sight: baseline only, never announce history
    : milestoneCheck({
      memberCount, prevCount: retention.prevMemberCount ?? memberCount,
      messageCount, prevMessageCount: retention.prevMessageCount ?? messageCount,
      now
    });
  retention.prevMemberCount = memberCount;
  retention.prevMessageCount = messageCount;
  if (crossed.length && announce && systemEnabled(state, 'retention')
    && activeHoursOk(now)) {
    const signals = guildSignals(guild, now);
    const channel = chooseTextChannel(guild, signals);
    const cast = pickCast(guild.id, 1, { now });
    if (channel && cast[0] && !greetingRecentlyAnswered(channel.id, now)) {
      await sendProactive(cast[0], channel,
        shortenLightReply(crossed[0].line, 160), 'proactive');
    }
  }
  if (crossed.length) saveState();
  return crossed;
}

// Index calls this on member join: onboarding record + milestone.
export async function noteMemberJoined(member) {
  if (!member?.guild || !member.user || member.user.bot) return;
  // Unapproved server: no onboarding record, no milestone line.
  if (!guildApproved(state, member.guild.id)) return;
  try {
    onboardingStep(state, {
      guildId: member.guild.id, userId: member.user.id,
      joinedAt: member.joinedTimestamp ?? Date.now(),
      name: member.displayName ?? member.user.username
    });
  } catch { /* onboarding record is best-effort */ }
  saveState();
  await checkGuildMilestones(member.guild).catch(() => {});
}

async function retentionTick() {
  if (!mother) return;
  const now = Date.now();
  if (!systemEnabled(state, 'retention') || !activeHoursOk(now)) return;
  for (const guild of mother.guilds.cache.values()) {
    if (now - (retentionAt.get(guild.id) ?? 0) < 30 * 60_000) continue;
    const signals = guildSignals(guild, now);
    const serverState = readServerStateDetailed(signals).label;
    const channel = chooseTextChannel(guild, signals);
    if (!channel) continue;
    if (greetingRecentlyAnswered(channel.id, now)) continue;
    const cast = pickCast(guild.id, 1, { now });
    if (!cast.length) continue;
    const lead = cast[0];
    const retention = retentionState(guild.id);
    let acted = false;

    // 1. Onboarding touch (in-server mention, mark only after send).
    for (const [key, rec] of Object.entries(state.onboarding ?? {})) {
      if (!key.startsWith(`${guild.id}:`)) continue;
      const userId = key.slice(guild.id.length + 1);
      const member = guild.members?.cache?.get(userId);
      if (!member || member.user.bot) continue;
      const name = member.displayName ?? member.user.username;
      const step = onboardingStep(state, {
        guildId: guild.id, userId, joinedAt: rec.joinedAt, now, name
      });
      if (!step) continue;
      if (!(await engineAllows('onboarding', {
        guildId: guild.id, channelId: channel.id, userId, signals, now
      }))) break;
      const text = step.line.includes(name)
        ? step.line.replace(name, `<@${userId}>`)
        : `<@${userId}> ${step.line}`;
      const sent = await sendProactive(lead, channel,
        shortenLightReply(text, 160), 'proactive');
      if (sent) {
        markOnboardingTouch(state, {
          guildId: guild.id, userId, action: step.action, now
        });
        acted = true;
      }
      break;
    }

    // 2. Open-loop resume at a quiet moment.
    if (!acted && (serverState === 'dead' || serverState === 'quiet')) {
      const eng = await loadEngine();
      if (eng?.resumeOpenLoop
        && await engineAllows('open-loop', {
          guildId: guild.id, channelId: channel.id, serverState, signals, now
        })) {
        const opts = {
          state, guildId: guild.id, channelId: channel.id,
          botId: lead.id, serverState, now, at: now
        };
        const loop = callEngine(eng.resumeOpenLoop, {
          state, rec: lead.rec, opts
        });
        const text = typeof loop === 'string' ? loop
          : loop?.text ?? loop?.line ?? loop?.prompt ?? loop?.reply
            ?? (loop?.topic ? `we never settled ${loop.topic}. continue` : null);
        if (text) {
          acted = Boolean(await sendProactive(
            lead, channel, shortenLightReply(String(text), 160), 'proactive'));
        }
      }
    }

    // 3. Inactive member, gentle, at most one per guild per day.
    if (!acted && now - (retention.lastInactiveAt ?? 0) > 24 * 60 * 60_000) {
      const lastSeenMap = {};
      for (const [key, user] of Object.entries(state.progression?.users ?? {})) {
        if (!key.startsWith(`${guild.id}:`)) continue;
        const userId = key.slice(guild.id.length + 1);
        const member = guild.members?.cache?.get(userId);
        if (!member || member.user.bot) continue;
        lastSeenMap[userId] = {
          lastSeenAt: user.lastSeenAt ?? 0,
          name: member.displayName ?? member.user.username
        };
      }
      const touched = retention.inactiveTouched ??= {};
      const candidates = inactiveMembers(state, {
        guildId: guild.id, now, lastSeenMap, inactiveDays: 7, limit: 5
      }).filter((row) => now - (touched[row.userId] ?? 0) > 14 * 24 * 60 * 60_000);
      const row = candidates[0];
      if (row && await engineAllows('inactive', {
        guildId: guild.id, channelId: channel.id, userId: row.userId,
        signals, now
      })) {
        const member = guild.members.cache.get(row.userId);
        const name = member?.displayName ?? member?.user?.username ?? '';
        const text = name && row.line.includes(name)
          ? row.line.replace(name, `<@${row.userId}>`)
          : `<@${row.userId}> ${row.line}`;
        const sent = await sendProactive(lead, channel,
          shortenLightReply(text, 160), 'proactive');
        if (sent) {
          retention.lastInactiveAt = now;
          touched[row.userId] = now;
          for (const [id, at] of Object.entries(touched)) {
            if (now - at > 30 * 24 * 60 * 60_000) delete touched[id];
          }
          acted = true;
        }
      }
    }

    // 4. VC pull when text is hot and an allowed VC has humans.
    if (!acted && (signals.messagesLastHour >= 30 || signals.humansActive30m >= 3)
      && signals.bestVc
      && voiceGate(state, guild.id, signals.bestVc.channel.id)
      && now - (vcPullAt.get(guild.id) ?? 0) > 2 * 60 * 60_000) {
      const sent = await sendProactive(lead, channel,
        `vc is in ${signals.bestVc.channel.name}. typing is optional`,
        'proactive');
      if (sent) {
        vcPullAt.set(guild.id, now);
        acted = true;
      }
    }

    if (acted) {
      retentionAt.set(guild.id, now);
      saveState();
    }
  }
}

// --- VC social ----------------------------------------------------------

async function vcSocialTick() {
  if (!mother) return;
  const now = Date.now();
  const hoursOk = activeHoursOk(now);
  const entries = awakeEntries();
  const allEntries = [...live.entries()]
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .filter((e) => e.rec);

  // Per bot x guild slot: leave blacklisted/unapproved VCs
  // immediately; leave long-empty VCs (except the configured
  // autojoin channel, which is meant to hold bots). A mere
  // allowlist miss NEVER evicts while a human is present or
  // inside join grace — that is someone else's J2C temp (Bleed
  // voicemaster), adopted instead. Our JTC temps inherit lobby
  // allowance; external temps are never cleaned up by us.
  // An external J2C LOBBY ("join to create") is empty of humans
  // by design while Bleed moves joiners to a temp: bots there
  // wait out JTC_LOBBY_WAIT_MS with no empty/allowlist eviction
  // (vcSweepDecision in jtc.js owns the rules; this loop only
  // supplies live state and applies the verdict).
  for (const entry of allEntries) {
    for (const slot of voiceSlotsOf(entry.client)) {
      const channelId = slot.channelId;
      const guildId = slot.guildId;
      if (!channelId || !guildId) continue;
      const guild = mother.guilds.cache.get(guildId);
      if (!guild) continue; // no cache, no eviction on a guess
      const channel = guild.channels.cache.get(channelId);
      const key = `${entry.id}:${guildId}:${channelId}`;
      const tempLobbyId = jtcTemps.has(channelId)
        ? normalizeJtc(guildCfg(guildId).jtc)?.channelId : null;
      const allowedHere = voiceGate(state, guildId, channelId)
        || (tempLobbyId && voiceGate(state, guildId, tempLobbyId));
      if (!channel) {
        // Channel gone from cache: hard gates still evict, the
        // empty/allowlist rules need a live channel to judge.
        if (!guildApproved(state, guildId)) {
          leave(entry.client, 'unapproved-server', guildId);
          emptyVcSince.delete(key);
        } else if (voiceBlacklisted(guildId, channelId)) {
          leave(entry.client, 'blacklisted', guildId);
          emptyVcSince.delete(key);
        }
        continue;
      }
      const humans = humansIn(channel).length;
      const lobby = lobbyInfoFor(guildId, channel, now);
      const decision = vcSweepDecision({
        approved: guildApproved(state, guildId),
        blacklisted: voiceBlacklisted(guildId, channelId),
        allowed: Boolean(allowedHere),
        humans,
        adopted: externalTemps.has(channelId),
        isLobby: lobby.isLobby,
        isAutoJoin: guildCfg(guildId).autoJoin?.channelId === channelId,
        joinedAt: slot.joinedAt,
        lobbyAdoptedAt: lobby.adoptedAt,
        emptySince: emptyVcSince.get(key) ?? null,
        now
      });
      if (humans > 0 && !allowedHere && !lobby.isLobby
        && decision.action === 'stay') {
        adoptExternalTemp({ channelId, guildId });
      }
      if (decision.emptySince === null) emptyVcSince.delete(key);
      else emptyVcSince.set(key, decision.emptySince);
      if (decision.action === 'leave') {
        leave(entry.client, decision.reason, guildId);
        emptyVcSince.delete(key);
        if (decision.reason === 'empty-vc'
          && externalTemps.has(channelId)) {
          externalTemps.delete(channelId);
        }
      }
    }
  }
  if (!hoursOk || !systemEnabled(state, 'voiceLife')) return;

  for (const guild of mother.guilds.cache.values()) {
    const vcs = voiceChannelsOf(guild)
      .filter((ch) => voiceGate(state, guild.id, ch.id));
    // Autonomous VC socializing: notice humans, pull up scaled
    // to the room (leader first, staggered), greet by name.
    const vcAuto = normalizeVcAuto(guildCfg(guild.id).vcAuto);
    if (vcAuto.enabled) {
      for (const ch of vcs) {
        const humans = humansIn(ch);
        const botsHere = entries.filter((e) =>
          currentVoiceChannel(e.client, guild.id) === ch.id);
        const decision = vcAutoDecision({
          config: vcAuto, humans: humans.length,
          botsHere: botsHere.length,
          userLimit: ch.userLimit ?? 0,
          members: ch.members?.size ?? humans.length,
          allowed: true, now,
          lastJoinAt: vcAutoJoinAt.get(ch.id) ?? 0
        });
        if (decision.action !== 'join') continue;
        let picks = entries.filter((e) =>
          e.client.guilds.cache.has(guild.id)
          && !hasVoiceConnection(e.client, guild.id));
        const squad = listGroups(state).find((grp) =>
          (!grp.guildId || grp.guildId === guild.id)
          && grp.memberIds.some((id) => picks.some((e) => e.id === id)));
        if (squad) picks = orderByLeader(squad, picks);
        let joinedAny = false;
        for (const entry of picks.slice(0, decision.count)) {
          const joined = await join(entry.client, ch.id)
            .then(() => true).catch(() => false);
          if (!joined) continue;
          joinedAny = true;
          logEvent('vc-join', { bot: entry.rec.label, detail: ch.name });
          if (entry.rec.listener) attachEars(entry.client, entry.rec, guild.id);
          markActivityFor([entry.rec], 'vc', 10 * 60_000);
          const first = humans[0];
          const name = first?.displayName ?? first?.user?.username;
          setTimeout(() => speak(entry.client,
            stripSendDelimiter(name
              ? pick([`yo ${name}`, `wagwan ${name}`, `pulled up, ${name}`])
              : pick(['yo', 'wagwan', 'pulled up'])),
            voiceProfileForBot(entry.rec),
            { channelId: ch.id, guildId: guild.id }), 900).unref?.();
          await sleep(1200);
        }
        if (joinedAny) vcAutoJoinAt.set(ch.id, now);
      }
    }
    // Silence prompts: humans + bots present, hard per-channel cooldown.
    for (const ch of vcs) {
      const humans = humansIn(ch).length;
      if (humans < 2) continue;
      if (now - (vcSilenceAt.get(ch.id) ?? 0) < 25 * 60_000) continue;
      const host = entries.find((e) =>
        currentVoiceChannel(e.client, guild.id) === ch.id);
      if (!host || Math.random() >= 0.35) continue;
      vcSilenceAt.set(ch.id, now);
      speak(host.client, stripSendDelimiter(vcSilencePrompt()),
        voiceProfileForBot(host.rec),
        { channelId: ch.id, guildId: guild.id, leader: true });
      markActivityFor([host.rec], 'vc', 5 * 60_000);
    }
    // Social movement: one bot drifts from a dead VC to a live one.
    if (now - (vcMoveAt.get(guild.id) ?? 0) < 45 * 60_000) continue;
    if (Math.random() >= 0.25) continue;
    const liveVc = vcs
      .map((ch) => ({ ch, humans: humansIn(ch).length }))
      .filter(({ humans }) => humans >= 2)
      .sort((a, b) => b.humans - a.humans)[0];
    if (!liveVc) continue;
    const botsThere = entries.filter((e) =>
      currentVoiceChannel(e.client, guild.id) === liveVc.ch.id);
    if (botsThere.length >= 3) continue;
    const mover = entries.find((e) => {
      if (!e.client.guilds.cache.has(guild.id)) return false;
      const hereChannel = currentVoiceChannel(e.client, guild.id);
      if (!hereChannel) return true; // idle in this guild can pull up
      if (guildCfg(guild.id).autoJoin?.channelId === hereChannel) {
        return false;
      }
      if (inVoiceGrace(e.client, now, guild.id)) return false;
      const from = guild.channels.cache.get(hereChannel);
      // Never drift out of a J2C lobby mid-wait: the external
      // move to a temp is still coming.
      if (from && inLobbyWait(e.client, guild.id, from, now)) return false;
      return from && humansIn(from).length <= 1
        && hereChannel !== liveVc.ch.id;
    });
    if (!mover) continue;
    // Group restriction still applies to the destination.
    const moverGroup = listGroups(state).find((grp) =>
      grp.memberIds.includes(mover.id)
      && (grp.settings.channels?.voice?.length ?? 0) > 0);
    if (moverGroup && !voiceGate(state, guild.id, liveVc.ch.id, moverGroup)) {
      continue;
    }
    const joined = await join(mover.client, liveVc.ch.id)
      .then(() => true).catch(() => false);
    if (!joined) continue;
    vcMoveAt.set(guild.id, now);
    if (mover.rec.listener) attachEars(mover.client, mover.rec, guild.id);
    markActivityFor([mover.rec], 'vc', 10 * 60_000);
    setTimeout(() => speak(mover.client,
      stripSendDelimiter(pick(['pulled up. what did i miss', 'yo. continue',
        'heard noise. im here now'])), voiceProfileForBot(mover.rec),
      { channelId: liveVc.ch.id, guildId: guild.id }), 1000).unref?.();
  }
}
