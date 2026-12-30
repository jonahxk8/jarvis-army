// v3 integration glue — pure state/content helpers, no discord.js.
//
// The phase modules (advanced/activity/progression/lore/converse/
// content/realism/personality/channels) stay independently testable;
// this file owns the shared state shape and the cross-system rules
// every runtime surface must agree on:
//   state.systems                 kill switches, all default on
//                                 (shareAiKey defaults OFF)
//   state.guilds[id].channelAccess allowlist (channels.js)
//   state.guilds[id].activity      activity/events (activity.js)
//   state.progression/onboarding   progression.js
//   state.lore                     lore.js
//   state.converse                 converse.js
//   advanced slices at root        advanced.js
// No quests, no mini-games/duels, no prediction bets, no proactive
// DMs anywhere in this layer. Bots reply to DMs; they never start one.

import { ensureConfigState } from './config.js';
import {
  channelAllowed, groupChannelAllowed, normalizeChannelAccess
} from './channels.js';
import {
  advancedStats, driftDecay, driftFor, ensureAdvancedState,
  recordBotInteraction, recordExperience
} from './advanced.js';
import { activityStats, ensureActivityState } from './activity.js';
import {
  achievementLine, checkIn, ensureProgressionState, forgetUser,
  levelUpLine, progressionStats, recordActivity, setProgressionEnabled
} from './progression.js';
import { ensureLore, forgetLoreUser, pruneLore } from './lore.js';
import {
  converseStats, ensureConverseState, forgetConverseUser, pruneConverse
} from './converse.js';
import {
  discussionPrompt, hotTake, memeOfTheDay, seasonalLine
} from './content.js';
import { normalizePersonality, personalityFor } from './personality.js';
import {
  engineStats, ensureEngineState, forgetEngineUser
} from './engine.js';
import { ensureWhitelistState, guildApproved } from './whitelist.js';

export { guildApproved };

export const SYSTEM_KEYS = Object.freeze([
  'activity', 'events', 'converse', 'advanced', 'realism', 'content',
  'retention', 'voiceLife', 'slangLearning', 'progression', 'engine',
  'religionHelp', 'freeAi', 'aiChat',
  // Free no-key public APIs (src/free-apis.js), one kill switch
  // per group; dashboard Systems toggles render from these keys.
  'apiWeather', 'apiFun', 'apiWords', 'apiMoney', 'apiKnowledge',
  // Share the owner's global free AI key with guilds that have no
  // key of their own. Not a kill switch: defaults OFF, only an
  // explicit true shares (brain.js resolveStackForGuild).
  'shareAiKey'
]);

export const SYSTEM_DEFAULTS = Object.freeze(Object.fromEntries(
  SYSTEM_KEYS.map((key) => [key, key !== 'shareAiKey'])));

export function normalizeSystems(raw) {
  const out = { ...SYSTEM_DEFAULTS };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const key of SYSTEM_KEYS) {
      if (raw[key] !== undefined) out[key] = Boolean(raw[key]);
    }
  }
  return out;
}

// Repair/create every v3 slice in place. Safe on fresh and corrupt
// state. Passing `now` also applies time-based pruning/decay.
export function ensureV3State(state, { now } = {}) {
  const s = state && typeof state === 'object' ? state : {};
  ensureConfigState(s);
  s.people = s.people && typeof s.people === 'object' ? s.people : {};
  s.botSocial = s.botSocial && typeof s.botSocial === 'object'
    ? s.botSocial : {};
  s.trends = Array.isArray(s.trends) ? s.trends.slice(0, 50) : [];
  s.systems = normalizeSystems(s.systems);
  ensureAdvancedState(s, { now });
  ensureProgressionState(s, Number.isFinite(now) ? now : Date.now());
  // Progression has its own persisted enabled flag; keep the kill
  // switch and that flag from disagreeing after a hand-edited save.
  if (s.systems.progression === false) s.progression.enabled = false;
  else if (s.progression.enabled === false) s.systems.progression = false;
  if (!s.lore || typeof s.lore !== 'object') s.lore = { channels: {}, people: {} };
  ensureLore(s);
  s.converse = s.converse && typeof s.converse === 'object'
    ? s.converse : {};
  ensureConverseState(s.converse);
  ensureEngineState(s);
  // Server whitelist slice (additive; migration itself is an
  // explicit boot step in index.js with the live guild list).
  ensureWhitelistState(s);
  for (const guild of Object.values(s.guilds ?? {})) {
    if (!guild || typeof guild !== 'object') continue;
    guild.defaults = guild.defaults && typeof guild.defaults === 'object'
      ? guild.defaults : {};
    guild.welcome ??= { enabled: true, channelId: null };
    guild.welcome.enabled ??= true;
    guild.welcome.channelId ??= null;
    guild.channelAccess = normalizeChannelAccess(guild.channelAccess);
    guild.activity = guild.activity && typeof guild.activity === 'object'
      ? guild.activity : {};
    ensureActivityState(guild.activity);
  }
  // Removed systems never come back through an old save.
  delete s.quests;
  delete s.predictions;
  if (Number.isFinite(now)) {
    driftDecay(s, now);
    pruneLore(s, now);
    pruneConverse(s.converse, now);
  }
  return s;
}

export function systemEnabled(state, key) {
  if (!SYSTEM_KEYS.includes(key)) return false;
  const systems = normalizeSystems(state?.systems);
  if (!systems[key]) return false;
  if (key === 'progression') return state?.progression?.enabled !== false;
  return true;
}

export function setSystemEnabled(state, key, enabled) {
  ensureV3State(state);
  if (!SYSTEM_KEYS.includes(key)) return false;
  state.systems[key] = Boolean(enabled);
  if (key === 'progression') setProgressionEnabled(state, enabled);
  return state.systems[key];
}

export function guildV3State(state, guildId) {
  ensureV3State(state);
  if (!guildId) return null;
  state.guilds[guildId] ??= {};
  const guild = state.guilds[guildId];
  guild.autoJoin ??= null;
  guild.defaults = guild.defaults && typeof guild.defaults === 'object'
    ? guild.defaults : {};
  guild.welcome ??= { enabled: true, channelId: null };
  guild.welcome.enabled ??= true;
  guild.welcome.channelId ??= null;
  guild.jtc ??= null;
  guild.channelAccess = normalizeChannelAccess(guild.channelAccess);
  guild.activity = guild.activity && typeof guild.activity === 'object'
    ? guild.activity : {};
  ensureActivityState(guild.activity);
  return guild;
}

export const guildActivity = (state, guildId) =>
  guildV3State(state, guildId)?.activity ?? null;

// The one allowlist decision every surface uses. DMs always pass.
// A group restriction intersects with the guild allowlist.
// Server whitelist first: a pending/denied (or post-migration
// unknown) guild is silent everywhere — chat, banter, welcome,
// reactions, VC joins, autopilot all funnel through here.
export function channelGate(state, {
  guildId = null, channelId = null, kind = 'text', group = null
} = {}) {
  if (!guildId) return true;
  if (!guildApproved(state, guildId)) return false;
  if (!channelId) return true;
  const guild = state?.guilds?.[guildId];
  const access = guild?.channelAccess;
  return group
    ? groupChannelAllowed(access, group, channelId, kind)
    : channelAllowed(access, channelId, kind);
}

export const textGate = (state, guildId, channelId, group = null) =>
  channelGate(state, { guildId, channelId, kind: 'text', group });
export const voiceGate = (state, guildId, channelId, group = null) =>
  channelGate(state, { guildId, channelId, kind: 'voice', group });

// Advanced drift lives in state.personalityDrift; personality.js
// reads rec.personality.drift. Sync the two without dropping owner
// trait overrides. Returns true when the record changed (caller
// persists it through the store).
export function syncPersonalityDrift(state, rec) {
  if (!rec?.id) return false;
  ensureAdvancedState(state);
  const drift = driftFor(state, rec.id);
  const cleanDrift = Object.fromEntries(
    Object.entries(drift ?? {})
      .filter(([, v]) => Number.isFinite(v) && Math.round(v * 1000) !== 0)
      .map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
  const current = normalizePersonality(rec.personality, rec);
  const next = { ...current };
  if (Object.keys(cleanDrift).length) next.drift = cleanDrift;
  else delete next.drift;
  const before = JSON.stringify(current);
  const after = JSON.stringify(next);
  if (before === after) return false;
  rec.personality = Object.keys(next).length ? next : null;
  return true;
}

export function recordBotExperience(state, rec, kind, opts = {}) {
  if (!rec?.id || !systemEnabled(state, 'advanced')) {
    return { drift: driftFor(state, rec?.id), changed: false };
  }
  const drift = recordExperience(state, rec.id, kind, opts);
  return { drift, changed: syncPersonalityDrift(state, rec) };
}

export function effectivePersonality(state, rec) {
  syncPersonalityDrift(state, rec);
  const profile = personalityFor(rec);
  profile.nicheWeights = { ...(driftFor(state, rec?.id).nicheWeights ?? {}) };
  return profile;
}

// Pairwise relationship updates for a cast (banter/pack/debate).
export function recordCastInteraction(state, botIds, kind, opts = {}) {
  if (!systemEnabled(state, 'advanced')) return 0;
  const ids = [...new Set((botIds ?? []).filter(Boolean).map(String))];
  let n = 0;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      recordBotInteraction(state, ids[i], ids[j], kind, opts);
      n++;
    }
  }
  return n;
}

// Dry progression announcements only. Level/achievement/streak
// milestones, never hype text.
export function progressionAnnouncements(result, name = null) {
  if (!result || result.disabled) return [];
  const lines = [];
  const who = name ? `${name}, ` : '';
  if (result.levelUp && result.toLevel) {
    lines.push(`${who}${levelUpLine(result.toLevel)}`);
  }
  for (const achievement of result.newlyUnlocked ?? []) {
    lines.push(`${who}${achievementLine(achievement)}`);
  }
  if (result.milestone?.streak) {
    lines.push(`${who}${result.milestone.streak} day streak. +${result.milestone.clout} clout.`);
  }
  return [...new Set(lines)].slice(0, 3);
}

// One-call human activity hook: XP/stats/achievements + daily
// check-in. Announcements are returned, not sent, so callers can
// budget/rate-limit them. Guild-only; DMs never farm progression.
export function recordHumanProgress(state, {
  guildId, userId, name = null, source = 'chat', units = 1,
  botId = null, now = Date.now(), timeZone
} = {}) {
  if (!guildId || !userId || !systemEnabled(state, 'progression')) {
    return { disabled: true, announcements: [] };
  }
  const activity = recordActivity(state, {
    guildId, userId, source, units, botId, now, timeZone
  });
  const daily = checkIn(state, { guildId, userId, now, timeZone });
  const announcements = [
    ...progressionAnnouncements(activity, name),
    ...progressionAnnouncements(daily, name)
  ];
  return {
    disabled: false,
    activity,
    checkIn: daily,
    announcements: [...new Set(announcements)].slice(0, 3)
  };
}

// Forget-me across every v3 store. allGuilds is for DM forget-me.
export function forgetEverywhere(state, {
  guildId = null, userId, allGuilds = false
} = {}) {
  ensureV3State(state);
  const id = String(userId ?? '');
  const counts = {
    people: 0, familiarity: 0, progression: 0, onboarding: 0,
    lore: 0, converse: 0, slangSpeakers: 0, engine: 0
  };
  if (!id) return counts;
  const guildMatches = (keyGuild) => allGuilds || !guildId
    || String(keyGuild) === String(guildId);

  for (const key of Object.keys(state.people ?? {})) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : null;
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (keyUser === id && guildMatches(keyGuild)) {
      delete state.people[key];
      counts.people++;
    }
  }
  for (const [key, entry] of Object.entries(state.familiarity ?? {})) {
    if (String(entry?.userId ?? '') === id
      && guildMatches(entry?.guildId)) {
      delete state.familiarity[key];
      counts.familiarity++;
    }
  }
  const guildIds = allGuilds
    ? [...new Set([
      ...Object.keys(state.progression.users ?? {}),
      ...Object.keys(state.onboarding ?? {})
    ].map((key) => key.slice(0, key.lastIndexOf(':'))))]
    : [guildId].filter(Boolean);
  for (const gid of guildIds) {
    const removed = forgetUser(state, gid, id);
    if (removed.progression) counts.progression++;
    if (removed.onboarding) counts.onboarding++;
  }
  if (allGuilds) {
    for (const key of Object.keys(state.lore.people ?? {})) {
      if (key === id || key.endsWith(`:${id}`)) {
        delete state.lore.people[key];
        counts.lore++;
      }
    }
    for (const channel of Object.values(state.lore.channels ?? {})) {
      const beforeTakes = channel.takes?.length ?? 0;
      const beforeEvents = channel.events?.length ?? 0;
      channel.takes = (channel.takes ?? [])
        .filter((take) => String(take.userId) !== id);
      channel.events = (channel.events ?? [])
        .filter((event) => String(event.userId) !== id);
      for (const joke of channel.jokes ?? []) {
        joke.people = (joke.people ?? [])
          .filter((personId) => String(personId) !== id);
        joke.confirmed = joke.count >= 3 && joke.people.length >= 2;
      }
      for (const topic of Object.values(channel.topics ?? {})) {
        topic.people = (topic.people ?? [])
          .filter((personId) => String(personId) !== id);
      }
      counts.lore += (beforeTakes - channel.takes.length)
        + (beforeEvents - channel.events.length);
    }
  } else if (guildId) {
    counts.lore += forgetLoreUser(state, guildId, id) ? 1 : 0;
  }
  counts.converse += forgetConverseUser(state.converse, id);
  const engineForgotten = forgetEngineUser(state,
    { guildId, userId: id, allGuilds });
  counts.engine += typeof engineForgotten === 'number'
    ? engineForgotten
    : Object.values(engineForgotten ?? {})
      .reduce((n, v) => n + (Number(v) || 0), 0);
  for (const entry of Object.values(state.slang?.candidates ?? {})) {
    if (!Array.isArray(entry.speakers)) continue;
    const before = entry.speakers.length;
    entry.speakers = entry.speakers.filter((speaker) => String(speaker) !== id);
    counts.slangSpeakers += before - entry.speakers.length;
  }
  return counts;
}

const DEBATE_SEEDS = [
  'pineapple on pizza', 'ranked is rigged', 'breakfast food at night',
  'texting back fast is desperate', 'being early is worse than being late',
  'leftovers taste better the next day', 'the group chat needs a mute button'
];

// Text for one activity intervention. Multi-line kinds (poll/story/
// wyr/trivia) return a dry opener; the runtime may expand them with
// the existing game helpers. Conversation kinds dominate by design
// in activity.js weights.
export function interventionText(kind, {
  bot = null, topic = null, trends = [], niche = null,
  rng = Math.random, date = new Date(), vcName = null
} = {}) {
  const cleanTopic = topic ? String(topic).slice(0, 80) : null;
  const pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length];
  switch (kind) {
    case 'debate': {
      const subject = cleanTopic ?? pick(DEBATE_SEEDS);
      return {
        kind, topic: subject,
        text: pick([
          `debate. ${subject}. pick a side`,
          `${subject}. for or against, no middle`,
          `settle this: ${subject}`
        ])
      };
    }
    case 'trend-topic':
      return {
        kind, topic: cleanTopic,
        text: discussionPrompt({ trends, niche, date, rng })
      };
    case 'hot-take': {
      // Double-text relevance: with a live thread topic, the
      // follow-up stays on that topic/person — never a random
      // unrelated hot-take dropped into a stalled convo.
      if (cleanTopic) {
        return {
          kind, topic: cleanTopic,
          text: pick([
            `anyway ${cleanTopic} still stands`,
            `nobody answered the ${cleanTopic} thing btw`,
            `${cleanTopic}. we just gonna leave it there`,
            `still thinking about ${cleanTopic} ngl`
          ])
        };
      }
      const take = hotTake(bot ?? niche, rng);
      return { kind, topic: take.niche, text: take.text };
    }
    case 'poll':
      return {
        kind, topic: cleanTopic,
        text: cleanTopic
          ? `poll: ${cleanTopic}. 1 or 2, commit`
          : 'poll: morning person or night owl. 1 or 2, commit'
      };
    case 'story':
      return { kind, topic: cleanTopic, text: 'story. one line each, keep it moving' };
    case 'roast':
      return { kind, topic: cleanTopic, text: 'who is volunteering for the pack. say jarvis pack me' };
    case 'vc-invite':
      return {
        kind, topic: cleanTopic,
        text: vcName ? `vc is in ${vcName}. pull up or stay typing` : 'vc. pull up or stay typing'
      };
    case 'wyr':
      return { kind, topic: cleanTopic, text: 'would you rather: no music for a month or no games for a month' };
    case 'trivia':
      return { kind, topic: cleanTopic, text: 'trivia. first right answer gets remembered' };
    case 'game':
      return { kind, topic: cleanTopic, text: 'jarvis would you rather. somebody start it properly' };
    case 'welcome-back':
      return { kind, topic: cleanTopic, text: 'new people, say something so chat can judge u' };
    case 'question':
    default:
      return {
        kind: 'question', topic: cleanTopic,
        text: rng() < 0.12
          ? seasonalLine(date, rng)
          : discussionPrompt({ trends, niche, date, rng })
      };
  }
}

export function memeText({ date = new Date(), rng = Math.random } = {}) {
  return memeOfTheDay(date, rng);
}

export function analyticsSummary(state, { guildId = null } = {}) {
  ensureV3State(state);
  const activity = guildId && state.guilds[guildId]?.activity
    ? activityStats(state.guilds[guildId].activity)
    : null;
  return {
    systems: { ...state.systems },
    advanced: advancedStats(state),
    progression: progressionStats(state),
    converse: converseStats(state.converse),
    engine: engineStats(state),
    lore: {
      channels: Object.keys(state.lore.channels ?? {}).length,
      people: Object.keys(state.lore.people ?? {}).length
    },
    activity
  };
}
