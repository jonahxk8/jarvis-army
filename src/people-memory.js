// Remember-people — pure logic on plain state, no I/O, no AI.
//
// The bot should know its regulars: sam loves ranked, hates
// homework, has a "not the ranked arc" bit, roasts the bot every
// day (hater), or defends it (fan/favorite). One profile per user:
//
//   state.peopleProfiles[userId] = {
//     name, nickname, firstSeen, lastSeen, interactions,
//     likes: [string], dislikes: [string], bits: [string],
//     relationship: 'fan'|'hater'|'favorite'|'neutral',
//     toneNotes: string,
//     callbacks: [{ kind, topic, at, refs, guildIds }],
//     guildTags: { 'like:<topic>': [guildId|'dm'], ... },
//     sentiment: { score, positive, negative }  // toward the bot
//   }
//
// Multi-guild isolation: the profile is keyed by user (identity,
// relationship and sentiment travel with the person), but every
// learned like/dislike/bit/callback/nickname is tagged with the
// guild it was learned in. Reads that pass { guildId } only see
// entries tagged for that guild (or legacy untagged entries from
// before tagging, origin unknown) — entries tagged for a
// DIFFERENT guild never surface here. Callers in a guild
// MUST pass guildId to recordInteraction and to the read helpers.
//
// This is the SHORT-TERM layer of the P3 memory architecture
// (long-term semantic = memory-long.js items, episodic = dated
// future events in memory-long.js/lore.js). Profile likes/dislikes/
// bits/callbacks are the fast, shallow "who is this" layer that
// retrieveMemories() ranks alongside the deeper layers; episodic
// events are deliberately NOT duplicated here (one authoritative
// store, one forget path).
//
// Privacy, same door as social.js/memory-long.js: sensitive content
// (credentials, address/school, health, money, age, crisis) is
// refused at extraction, slurs/hostile abbreviations are never
// stored as likes/bits/callbacks, support/venting turns record
// nothing but the visit, and forgetPerson wipes ALL layers
// (profile + long-term + episodic + lore) — see below.
//
// Parent flow per directed message:
//   const hello = greetingFor(getProfile(state, userId), { now });
//   const { profile, learned, returning, gapMs } =
//     recordInteraction(state, { userId, name, text, botLabel, now });
// (greeting first, or pass recordInteraction's gapMs/returning to
// greetingFor — recording updates lastSeen.)

import { extractPreferences, isSensitive } from './social.js';
import {
  containsSlur, isNonTopicWord, sanitizeBotOutput,
  tokenizeWords
} from './safety.js';
import { expandAbbreviations, matchBotName } from './directed.js';
import { forgetMemoryLongUser } from './memory-long.js';
import { forgetLoreUser } from './lore.js';

export const PEOPLE_PROFILE_LIMITS = Object.freeze({
  profiles: 500,        // global cap, least-recently-seen evicted
  likes: 8,
  dislikes: 8,
  bits: 8,
  callbacks: 12,
  nameChars: 64,
  nicknameChars: 32,
  topicChars: 40,
  bitChars: 60,
  toneNotesChars: 140
});

export const RELATIONSHIPS = Object.freeze(
  ['fan', 'hater', 'favorite', 'neutral']);

const DAY = 86_400_000;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const clampText = (v, max) => (typeof v === 'string'
  ? v.replace(/\s+/g, ' ').trim().slice(0, max) || null : null);

// A stored string must be safe to say back: no slurs, no sensitive
// shapes, no insult/profanity topic words, no hostile abbreviations.
function safeStored(value, max = PEOPLE_PROFILE_LIMITS.topicChars) {
  const text = clampText(String(value ?? '').toLowerCase(), max);
  if (!text || text.length < 2 || !/[a-z]/.test(text)) return null;
  if (isSensitive(text) || containsSlur(text)) return null;
  if (/\b(kys|kms|stfu|dttm|sybau)\b/.test(text)) return null;
  if (text.split(' ').some((w) => isNonTopicWord(w))) return null;
  return text;
}

function stringList(raw, maxItems, maxChars) {
  const out = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    // Accept social.js's { value, count } shape as well as strings.
    const rawValue = isObj(entry) ? entry.value : entry;
    const value = typeof rawValue === 'string'
      ? safeStored(rawValue, maxChars) : null;
    if (value && !out.includes(value)) out.push(value);
    if (out.length >= maxItems) break;
  }
  return out;
}

function callbackList(raw) {
  const out = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (!isObj(entry)) continue;
    const topic = safeStored(entry.topic, PEOPLE_PROFILE_LIMITS.bitChars);
    if (!topic) continue;
    const kind = ['like', 'dislike', 'bit'].includes(entry.kind)
      ? entry.kind : 'bit';
    if (out.some((c) => c.kind === kind && c.topic === topic)) continue;
    out.push({
      kind, topic,
      at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0,
      refs: Math.min(99, Math.max(1, Math.round(Number(entry.refs) || 1))),
      ...(Array.isArray(entry.guildIds) && entry.guildIds.length
        ? { guildIds: [...new Set(entry.guildIds.map(String))].slice(0, 10) }
        : {})
    });
    if (out.length >= PEOPLE_PROFILE_LIMITS.callbacks) break;
  }
  return out;
}

function guildTagMap(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!/^(like|dislike|bit):.+/.test(key) && key !== 'nickname') continue;
    const ids = (Array.isArray(value) ? value : [value])
      .filter((id) => id != null && String(id) !== '')
      .map(String);
    if (ids.length) out[key.slice(0, 80)] = [...new Set(ids)].slice(0, 10);
  }
  return out;
}

function repairProfile(raw, now = 0) {
  const p = isObj(raw) ? raw : {};
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const sentiment = isObj(p.sentiment) ? p.sentiment : {};
  const profile = {
    name: clampText(p.name, PEOPLE_PROFILE_LIMITS.nameChars),
    nickname: safeStored(p.nickname, PEOPLE_PROFILE_LIMITS.nicknameChars),
    firstSeen: num(p.firstSeen, now),
    lastSeen: num(p.lastSeen, now),
    interactions: Math.max(0, Math.round(num(p.interactions, 0))),
    likes: stringList(p.likes, PEOPLE_PROFILE_LIMITS.likes,
      PEOPLE_PROFILE_LIMITS.topicChars),
    dislikes: stringList(p.dislikes, PEOPLE_PROFILE_LIMITS.dislikes,
      PEOPLE_PROFILE_LIMITS.topicChars),
    bits: stringList(p.bits, PEOPLE_PROFILE_LIMITS.bits,
      PEOPLE_PROFILE_LIMITS.bitChars),
    relationship: RELATIONSHIPS.includes(p.relationship)
      ? p.relationship : 'neutral',
    toneNotes: clampText(p.toneNotes, PEOPLE_PROFILE_LIMITS.toneNotesChars) ?? '',
    callbacks: callbackList(p.callbacks),
    // Only present once something is guild-tagged, so legacy
    // profile shape is unchanged until tagging actually happens.
    ...(Object.keys(guildTagMap(p.guildTags)).length
      ? { guildTags: guildTagMap(p.guildTags) } : {}),
    sentiment: {
      score: Math.max(-99, Math.min(99, num(sentiment.score, 0))),
      positive: Math.max(0, Math.round(num(sentiment.positive, 0))),
      negative: Math.max(0, Math.round(num(sentiment.negative, 0)))
    }
  };
  profile.relationship = relationshipFor(profile);
  return profile;
}

// Create/repair state.peopleProfiles in place (migration-safe: old
// saves just gain the key). Returns the profiles map.
const ensuredProfiles = new WeakMap();
export function ensurePeopleProfiles(state) {
  const s = isObj(state) ? state : {};
  if (!isObj(s.peopleProfiles)) s.peopleProfiles = {};
  // Deep repair once per state object (house style, cf.
  // memory-long) so per-message recording stays cheap at cap.
  if (isObj(state) && ensuredProfiles.get(state) === s.peopleProfiles) {
    return s.peopleProfiles;
  }
  for (const [userId, raw] of Object.entries(s.peopleProfiles)) {
    if (!isObj(raw)) { delete s.peopleProfiles[userId]; continue; }
    s.peopleProfiles[userId] = repairProfile(raw);
  }
  if (isObj(state)) ensuredProfiles.set(state, s.peopleProfiles);
  return s.peopleProfiles;
}

export function getProfile(state, userId, guildId = null) {
  if (!isObj(state) || userId == null) return null;
  const profile = ensurePeopleProfiles(state)[String(userId)] ?? null;
  if (!profile || guildId == null) return profile;
  return scopedProfile(profile, guildId);
}

// Entries visible in one guild: tagged for that guild, plus
// legacy untagged entries (learned before tagging; origin
// unknown, kept visible for back-compat). Entries tagged only
// for other guilds are hidden.
const taggedFor = (profile, kind, topic, guildId) => {
  const ids = profile.guildTags?.[`${kind}:${topic}`] ?? [];
  return !ids.length || ids.includes(String(guildId));
};

export function scopedProfile(profile, guildId = null) {
  const p = repairProfile(profile);
  if (guildId == null) return p;
  const gid = String(guildId);
  p.likes = p.likes.filter((t) => taggedFor(p, 'like', t, gid));
  p.dislikes = p.dislikes.filter((t) => taggedFor(p, 'dislike', t, gid));
  p.bits = p.bits.filter((t) => taggedFor(p, 'bit', t, gid));
  p.callbacks = p.callbacks.filter((c) =>
    !c.guildIds?.length || c.guildIds.includes(gid));
  const nickIds = p.guildTags?.nickname ?? [];
  if (nickIds.length && !nickIds.includes(gid)) p.nickname = null;
  // toneNotes may quote a bit from another guild; drop that part
  // unless the bit itself is visible here.
  if (p.toneNotes.includes('bit:')) {
    p.toneNotes = p.toneNotes.split('; ')
      .filter((part) => !part.startsWith('bit:')
        || p.bits.includes(part.slice(4).trim()))
      .join('; ');
  }
  return p;
}

// fan / hater / favorite / neutral, from sentiment toward the bot
// plus how much history there is. Pure — safe on a raw profile.
export function relationshipFor(profile) {
  if (!isObj(profile)) return 'neutral';
  const sentiment = isObj(profile.sentiment) ? profile.sentiment : {};
  const score = Number(sentiment.score) || 0;
  const positive = Number(sentiment.positive) || 0;
  const negative = Number(sentiment.negative) || 0;
  const interactions = Number(profile.interactions) || 0;
  if (score <= -3 && negative > positive) return 'hater';
  if (score >= 6 && positive >= 4 && interactions >= 15) return 'favorite';
  if (score >= 2 && positive > negative) return 'fan';
  // A stored relationship with no counters (legacy/imported) stands.
  if (!positive && !negative && RELATIONSHIPS.includes(profile.relationship)) {
    return profile.relationship;
  }
  return 'neutral';
}

const displayNameOf = (profile) =>
  profile?.nickname ?? profile?.name ?? null;

// 0..1 relationship/familiarity weight for relevance retrieval:
// favorites' memories surface first, haters' stay available but
// less proactive. Pure — safe on a raw profile.
export function relationshipWeight(profile) {
  if (!isObj(profile)) return 0.3;
  const base = { favorite: 1, fan: 0.75, neutral: 0.4, hater: 0.2 }
    [relationshipFor(profile)] ?? 0.4;
  const familiarity = Math.min(1,
    Math.log1p(Number(profile.interactions) || 0) / Math.log1p(100));
  return Number((0.6 * base + 0.4 * familiarity).toFixed(3));
}

// Normalized short-term layer for retrieval/context builders:
// [{ layer:'short', kind, topic, refs, at, importance }], deduped
// by kind+topic, strongest first, bounded.
export function shortTermMemories(profile,
  { limit = 12, guildId = null } = {}) {
  if (!isObj(profile)) return [];
  const p = scopedProfile(profile, guildId);
  const pool = [
    ...p.callbacks.map((c) => ({
      kind: c.kind, topic: c.topic, refs: c.refs, at: c.at
    })),
    ...p.bits.map((topic) => ({ kind: 'bit', topic, refs: 1, at: p.lastSeen })),
    ...p.likes.map((topic) => ({ kind: 'like', topic, refs: 1, at: p.lastSeen })),
    ...p.dislikes.map((topic) => ({
      kind: 'dislike', topic, refs: 1, at: p.lastSeen
    }))
  ];
  const seen = new Set();
  return pool
    .filter((entry) => {
      const key = `${entry.kind}:${entry.topic}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((entry) => ({
      layer: 'short', ...entry,
      importance: entry.kind === 'bit' ? 0.8 : 0.6
    }))
    .sort((a, b) => b.refs - a.refs || (b.at ?? 0) - (a.at ?? 0))
    .slice(0, Math.min(24, Math.max(0, limit)));
}

// --- extraction ---------------------------------------------------------

const POSITIVE_BOT = [
  /\b(love|adore) (u|you)\b/, /\bily\b/, /\b(ur|youre|you are) (so |actually |really )?(funny|goated|valid|cool|smart|cute|the best|my favorite|my favourite)\b/,
  /\b(best|favorite|favourite) bot\b/, /\b(fw|fuck with) (u|you)\b/,
  /\b(goated|valid) bot\b/, /\bthank(s| you)\b/, /\bty\b/,
  /\b(u|you) (always )?(make me laugh|cheer me up)\b/,
  /\bdefend(ing)? (u|you)\b/, /\bmiss(ed)? (u|you)\b/
];
const NEGATIVE_BOT = [
  /\b(hate|despise) (u|you)\b/, /\b(shut up|shutup|stfu|sybau|dttm)\b/,
  /\bdon'?t talk to me\b/, /\bkys\b/, /\bkill yourself\b/,
  /\b(ur|youre|you are) (so |actually |really )?(dumb|stupid|trash|annoying|useless|ugly|chopped|cooked|washed|lame|weak)\b/,
  /\b(fuck you|fuck u|fuck off)\b/, /\bnobody likes (u|you)\b/,
  /\b(worst|dumbest|annoying) bot\b/, /\b(u|you) suck\b/,
  /\bgo away\b/, /\bleave me alone\b/
];

// Sentiment TOWARD THE BOT only. "i hate ranked" is a dislike, not
// hater energy; it needs a bot reference (name, second person,
// dismissal/hostile phrase) or the caller saying directed: true.
function botSentiment(text, { botNames, directed }) {
  const expanded = expandAbbreviations(text).toLowerCase();
  const bare = tokenizeWords(expanded).map((t) => t.replace(/'/g, '')).join(' ');
  const named = Boolean(matchBotName(expanded, botNames));
  const secondPerson = /\b(you|u|ur|your|youre)\b/.test(bare);
  const dismissal = /\b(don'?t talk to me|shut up|stfu|kys|go away|leave me alone)\b/.test(bare)
    || /\b(dttm|stfu|kys|sybau)\b/.test(String(text).toLowerCase());
  const addressed = directed === true || named || secondPerson || dismissal;
  if (!addressed) return 0;
  let score = 0;
  // Name-as-object stance: "i love cash" / "i hate cash" / "cash is trash".
  for (const name of [].concat(botNames).filter(Boolean)) {
    const n = String(name).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b(love|like|adore|miss) ${n}\\b`).test(bare)
      || new RegExp(`\\b${n} is (so |actually )?(funny|goated|valid|cool|the best)\\b`).test(bare)) score += 2;
    if (new RegExp(`\\b(hate|despise) ${n}\\b`).test(bare)
      || new RegExp(`\\b${n} is (so |actually )?(dumb|stupid|trash|annoying|useless)\\b`).test(bare)) score -= 2;
  }
  if (POSITIVE_BOT.some((re) => re.test(bare))) score += 2;
  // kys/sybau expand to placeholders, so check the raw text for them.
  if (NEGATIVE_BOT.some((re) => re.test(bare))
    || /\b(kys|sybau)\b/.test(String(text).toLowerCase())) score -= 2;
  if (/\b(my favorite|my favourite|best bot)\b/.test(bare) && addressed) score += 1;
  return Math.max(-3, Math.min(3, score));
}

// Running bits: "not the ranked arc", "the lobby incident arc",
// a quoted phrase chat laughed at. Stricter than a topic — a bit
// has to look like a bit, or have reactions/laughs behind it.
function extractBit(text, reactions) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 120 || /^[!/]/.test(raw)) return null;
  if (isSensitive(raw) || containsSlur(raw)) return null;
  const laughed = reactions >= 2 || /💀|😭|\b(lol|lmao)\b/i.test(raw);
  const quoted = raw.match(/["“]([^"”]{3,50})["”]/)?.[1];
  const notThe = raw.match(/\b(not the [a-z0-9' -]{2,40})/i)?.[1];
  const arc = raw.match(/\b([a-z0-9' -]{2,30} arc)\b/i)?.[1];
  let candidate = notThe ?? arc ?? (laughed ? quoted : null);
  if (!candidate && laughed && raw.split(/\s+/).length <= 5) {
    candidate = raw.replace(/\b(lol|lmao|fr|tbh|ngl)\b/gi, '').trim();
  }
  if (!candidate) return null;
  const bit = safeStored(candidate.replace(/[^a-z0-9' -]/gi, ' ')
    .replace(/(?:\s+(?:again|lol|lmao|fr|tbh|ngl|please|bro|chat))+$/i, ''),
  PEOPLE_PROFILE_LIMITS.bitChars);
  if (!bit || bit.split(' ').length < 2) return null;
  // A bit is not just their like/dislike restated.
  if (/^(i )?(love|like|hate) /.test(bit)) return null;
  return bit;
}

function extractNickname(text) {
  const m = String(text ?? '').match(
    /\b(?:call me|my nickname is|nickname is|i go by)\s+([a-z0-9][a-z0-9' -]{0,30})/i);
  if (!m) return null;
  const nick = safeStored(
    m[1].split(/\b(?:but|and|because|so|when|if|please)\b/i)[0]
      .replace(/[^a-z0-9' -]/gi, ' '),
    PEOPLE_PROFILE_LIMITS.nicknameChars);
  // One or two words, not a sentence fragment.
  return nick && nick.split(' ').length <= 2 ? nick : null;
}

function toneNotesFor(profile, lastText) {
  const notes = [];
  const { positive, negative } = profile.sentiment;
  if (profile.relationship === 'hater') notes.push('roasts the bot a lot, keep it dry');
  else if (profile.relationship === 'favorite') notes.push('genuinely fw the bot');
  else if (profile.relationship === 'fan') notes.push('warm to the bot');
  else if (negative > positive && negative >= 2) notes.push('mostly here to argue');
  else if (positive > negative && positive >= 2) notes.push('friendly');
  const words = String(lastText ?? '').trim().split(/\s+/).filter(Boolean).length;
  if (words > 0 && words <= 3 && profile.interactions >= 5) {
    notes.push('short messages');
  } else if (words >= 25) notes.push('long messages');
  if (/\b(fr|ngl|icl|ong|tbh|deadass|lowkey)\b/i.test(String(lastText ?? ''))) {
    notes.push('slang heavy');
  }
  if (profile.bits.length) notes.push(`bit: ${profile.bits[0]}`);
  return notes.join('; ').slice(0, PEOPLE_PROFILE_LIMITS.toneNotesChars);
}

const tagEntry = (profile, kind, topic, guildTag) => {
  if (!guildTag) return;
  profile.guildTags ??= {};
  const key = `${kind}:${topic}`;
  const ids = profile.guildTags[key] ?? [];
  if (!ids.includes(guildTag)) ids.push(guildTag);
  profile.guildTags[key] = ids.slice(-10);
};

// Fair-share cap: drop the oldest entry of whichever guild holds
// the most entries in this list, so one guild's likes/bits never
// evict another guild's from the shared profile.
function capTaggedList(profile, kind, list, cap) {
  while (list.length > cap) {
    const bucketOf = (topic) =>
      profile.guildTags?.[`${kind}:${topic}`]?.[0] ?? 'untagged';
    const counts = new Map();
    for (const topic of list) {
      counts.set(bucketOf(topic), (counts.get(bucketOf(topic)) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    for (let i = list.length - 1; i >= 0; i--) {
      if (bucketOf(list[i]) === biggest) {
        const [dropped] = list.splice(i, 1);
        if (profile.guildTags) delete profile.guildTags[`${kind}:${dropped}`];
        break;
      }
    }
  }
}

function bumpString(profile, kind, list, value, cap, guildTag) {
  if (!value) return false;
  const existing = list.indexOf(value);
  if (existing >= 0) list.splice(existing, 1);
  list.unshift(value);
  tagEntry(profile, kind, value, guildTag);
  capTaggedList(profile, kind, list, cap);
  return existing < 0;
}

// A changed mind in one guild untags that guild from the opposite
// list; the entry survives for other guilds that still hold it.
// Untagged legacy entries (unknown origin) are removed outright.
function untagOpposite(profile, kind, list, topic, guildTag) {
  const key = `${kind}:${topic}`;
  const ids = profile.guildTags?.[key];
  if (!guildTag || !ids?.length) {
    const i = list.indexOf(topic);
    if (i >= 0) list.splice(i, 1);
    if (profile.guildTags) delete profile.guildTags[key];
    return;
  }
  profile.guildTags[key] = ids.filter((id) => id !== guildTag);
  if (!profile.guildTags[key].length) {
    const i = list.indexOf(topic);
    if (i >= 0) list.splice(i, 1);
    delete profile.guildTags[key];
  }
}

function bumpCallback(profile, kind, topic, now, guildTag) {
  if (!topic) return;
  const existing = profile.callbacks.find(
    (c) => c.kind === kind && c.topic === topic);
  if (existing) {
    existing.refs = Math.min(99, existing.refs + 1);
    existing.at = now;
    if (guildTag) {
      existing.guildIds ??= [];
      if (!existing.guildIds.includes(guildTag)) {
        existing.guildIds.push(guildTag);
      }
    }
  } else {
    profile.callbacks.unshift({
      kind, topic, at: now, refs: 1,
      ...(guildTag ? { guildIds: [guildTag] } : {})
    });
  }
  profile.callbacks.sort((a, b) => b.refs - a.refs || b.at - a.at);
  while (profile.callbacks.length > PEOPLE_PROFILE_LIMITS.callbacks) {
    const bucketOf = (c) => c.guildIds?.[0] ?? 'untagged';
    const counts = new Map();
    for (const c of profile.callbacks) {
      counts.set(bucketOf(c), (counts.get(bucketOf(c)) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    for (let i = profile.callbacks.length - 1; i >= 0; i--) {
      if (bucketOf(profile.callbacks[i]) === biggest) {
        profile.callbacks.splice(i, 1);
        break;
      }
    }
  }
}

function evictProfiles(profiles, keepUserId) {
  // Fair-share: evict LRU from the guild bucket holding the most
  // profiles (bucket = first guild any entry was learned in).
  while (Object.keys(profiles).length > PEOPLE_PROFILE_LIMITS.profiles) {
    const bucketOf = (id) => {
      for (const ids of Object.values(profiles[id]?.guildTags ?? {})) {
        if (ids?.length) return ids[0];
      }
      return 'untagged';
    };
    const counts = new Map();
    for (const id of Object.keys(profiles)) {
      counts.set(bucketOf(id), (counts.get(bucketOf(id)) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    const victim = Object.keys(profiles)
      .filter((id) => id !== keepUserId && bucketOf(id) === biggest)
      .sort((a, b) => (profiles[a].lastSeen ?? 0)
        - (profiles[b].lastSeen ?? 0))[0]
      ?? Object.keys(profiles).find((id) => id !== keepUserId);
    if (!victim) return;
    delete profiles[victim];
  }
}

// Record one interaction. Call it for directed messages (and any
// message where remembering the person is wanted); pass directed
// from directedScore so sentiment is attributed correctly.
//   recordInteraction(state, { userId, guildId, name, nickname,
//     text, botLabel, botNames, now, reactions, directed,
//     supportOnly })
// guildId tags everything learned (null = DM, undefined = origin
// unknown/legacy-untagged). Guild callers must pass it.
// -> { profile, isNew, returning, gapMs, relationship,
//      learned: { likes, dislikes, bits, nickname, sentiment } }
// learned lists only what THIS message added (sentiment is the
// signed delta toward the bot, -3..3). Sensitive/support turns
// learn nothing; the visit itself still counts.
export function recordInteraction(state, opts = {}) {
  const {
    userId, name = null, nickname = null, text = '',
    botLabel = null, now = Date.now(), reactions = 0,
    directed = undefined, supportOnly = false
  } = opts;
  const botNames = [].concat(opts.botNames ?? botLabel ?? []).filter(Boolean);
  const guildTag = opts.guildId === undefined ? null
    : opts.guildId == null ? 'dm' : String(opts.guildId);
  const learned = { likes: [], dislikes: [], bits: [], nickname: null, sentiment: 0 };
  if (!isObj(state) || userId == null || String(userId) === '') {
    return { profile: null, isNew: false, returning: false, gapMs: 0, relationship: 'neutral', learned };
  }
  const profiles = ensurePeopleProfiles(state);
  const id = String(userId);
  const isNew = !profiles[id];
  // Repair in place so references a caller already holds stay live.
  const existing = profiles[id];
  const profile = isObj(existing)
    ? Object.assign(existing, repairProfile(existing, now))
    : repairProfile({}, now);
  const gapMs = isNew ? 0 : Math.max(0, now - (profile.lastSeen || now));
  if (isNew) { profile.firstSeen = now; profile.lastSeen = now; }
  profile.lastSeen = Math.max(profile.lastSeen || now, now);
  profile.interactions += 1;
  const cleanName = clampText(name, PEOPLE_PROFILE_LIMITS.nameChars);
  if (cleanName && !containsSlur(cleanName)) profile.name = cleanName;
  const cleanNickname = safeStored(nickname, PEOPLE_PROFILE_LIMITS.nicknameChars);
  if (cleanNickname) {
    profile.nickname = cleanNickname;
    if (guildTag) {
      profile.guildTags ??= {};
      const ids = profile.guildTags.nickname ?? [];
      if (!ids.includes(guildTag)) ids.push(guildTag);
      profile.guildTags.nickname = ids.slice(-10);
    }
  }
  profiles[id] = profile;

  const body = String(text ?? '');
  const refused = supportOnly || isSensitive(body) || body.length > 500
    || /^[!/]/.test(body.trim());
  if (!refused && body.trim()) {
    const nick = extractNickname(body);
    if (nick && nick !== profile.nickname) {
      profile.nickname = nick;
      learned.nickname = nick;
      if (guildTag) {
        profile.guildTags ??= {};
        profile.guildTags.nickname = [guildTag];
      }
    } else if (nick && guildTag) {
      profile.guildTags ??= {};
      const ids = profile.guildTags.nickname ?? [];
      if (!ids.includes(guildTag)) ids.push(guildTag);
      profile.guildTags.nickname = ids.slice(-10);
    }
    // Likes/dislikes, minus the bot itself ("i love cash" is
    // sentiment, not a like called "cash").
    const botTokens = new Set(botNames.flatMap((n) =>
      tokenizeWords(n).map((t) => t.replace(/'/g, ''))));
    const prefs = extractPreferences(body);
    const cleanPref = (raw) => safeStored(String(raw)
      .replace(/(?:\s+(?:now|today|anymore|again|fr|lol|lmao|tbh|ngl|tho|though))+$/i, ''));
    for (const like of prefs.likes) {
      const topic = cleanPref(like);
      if (!topic || botTokens.has(topic)) continue;
      if (bumpString(profile, 'like', profile.likes, topic,
        PEOPLE_PROFILE_LIMITS.likes, guildTag)) {
        learned.likes.push(topic);
      }
      bumpCallback(profile, 'like', topic, now, guildTag);
      // A changed mind moves the topic in this guild; another
      // guild's opposite take on it stands.
      untagOpposite(profile, 'dislike', profile.dislikes, topic, guildTag);
    }
    for (const dislike of prefs.dislikes) {
      const topic = cleanPref(dislike);
      if (!topic || botTokens.has(topic)) continue;
      if (bumpString(profile, 'dislike', profile.dislikes, topic,
        PEOPLE_PROFILE_LIMITS.dislikes, guildTag)) {
        learned.dislikes.push(topic);
      }
      bumpCallback(profile, 'dislike', topic, now, guildTag);
      untagOpposite(profile, 'like', profile.likes, topic, guildTag);
    }
    const bit = extractBit(body, reactions);
    if (bit) {
      if (bumpString(profile, 'bit', profile.bits, bit,
        PEOPLE_PROFILE_LIMITS.bits, guildTag)) {
        learned.bits.push(bit);
      }
      bumpCallback(profile, 'bit', bit, now, guildTag);
    }
    const delta = botSentiment(body, { botNames, directed });
    if (delta !== 0) {
      learned.sentiment = delta;
      profile.sentiment.score = Math.max(-99, Math.min(99,
        profile.sentiment.score + delta));
      if (delta > 0) profile.sentiment.positive += 1;
      else profile.sentiment.negative += 1;
    }
  }
  profile.relationship = relationshipFor(profile);
  profile.toneNotes = toneNotesFor(profile, refused ? '' : body);
  evictProfiles(profiles, id);
  return {
    profile: profiles[id] ?? profile,
    isNew,
    returning: !isNew && gapMs >= 4 * 60 * 60_000,
    gapMs,
    relationship: profile.relationship,
    learned
  };
}

// A greeting that knows them, or null when there's nothing to know
// yet (no profile / barely met). Regulars get greeted by name with
// a memory attached; haters get the dry version. Pure — call it
// before recordInteraction, or pass { gapMs, returning } from it.
// Pass a due episodic callback ({ episodic: { line } } from
// memory-long's dueEpisodicCallbacks) and a returning regular gets
// the natural "yo sam, how'd that competition go btw" instead.
//   greetingFor(profile, { now, gapMs, returning, rng, episodic })
export function greetingFor(profile, opts = {}) {
  if (!isObj(profile)) return null;
  const now = opts.now ?? Date.now();
  const interactions = Number(profile.interactions) || 0;
  const name = displayNameOf(scopedProfile(profile, opts.guildId ?? null));
  if (interactions < 3) return null;
  const gapMs = opts.gapMs ?? (profile.lastSeen
    ? Math.max(0, now - profile.lastSeen) : 0);
  const returning = opts.returning ?? gapMs >= 4 * 60 * 60_000;
  const regular = interactions >= 10 || returning;
  if (!regular && interactions < 5) return null;
  const p = scopedProfile(profile, opts.guildId ?? null);
  const who = name ? ` ${name}` : '';
  const relationship = relationshipFor(p);
  const memory = p.bits[0]
    ? `${p.bits[0]} again?`
    : p.likes[0] ? `still on ${p.likes[0]}?`
      : p.dislikes[0] ? `${p.dislikes[0]} still trash?` : null;
  const longGap = gapMs >= 7 * DAY;
  const episodicLine = typeof opts.episodic === 'string'
    ? opts.episodic : opts.episodic?.line;
  if (episodicLine && returning && relationship !== 'hater') {
    const clean = String(episodicLine).replace(/\s+/g, ' ').trim();
    if (clean) {
      return sanitizeBotOutput(name && !clean.includes(name)
        ? `yo ${name}, ${clean}` : clean);
    }
  }
  let lines;
  if (relationship === 'hater') {
    lines = [
      `oh. ${name ?? 'u'} again`,
      `yo${who}, here to hate again?`,
      longGap ? `${name ?? 'u'} lives` : `sup${who}`
    ];
  } else if (relationship === 'favorite') {
    lines = [
      `yo${who}, whats good`,
      memory ? `yo${who}, ${memory}` : `ayo${who}`,
      longGap ? `yo${who}, where u been` : `whats good${who}`
    ];
  } else if (relationship === 'fan') {
    lines = [
      `yo${who}`,
      memory ? `yo${who}, ${memory}` : `whats good${who}`,
      longGap ? `${name ?? 'yo'} back from the dead` : `sup${who}`
    ];
  } else {
    lines = [
      `yo${who}`,
      memory && returning ? `yo${who}, ${memory}` : `whats good${who}`,
      longGap ? `yo${who}, been a minute` : `sup${who}`
    ];
  }
  const pick = typeof opts.rng === 'function'
    ? Math.floor(opts.rng() * lines.length) % lines.length
    : interactions % lines.length;
  return sanitizeBotOutput(lines[pick]);
}

// A callback line for a topic coming back up, or the strongest
// remembered thing when topic is null. Returns
// { line, kind, topic } or null. Caller decides how often — this
// just finds the material, it doesn't rate-limit.
export function callbackFor(profile, topic = null, opts = {}) {
  if (!isObj(profile)) return null;
  const p = scopedProfile(profile, opts.guildId ?? null);
  const wanted = topic ? safeStored(topic, PEOPLE_PROFILE_LIMITS.bitChars) : null;
  const wantedTokens = new Set(wanted ? wanted.split(' ') : []);
  const matchesTopic = (candidate) => {
    if (!wanted) return true;
    if (candidate === wanted) return true;
    // Whole words only: remembering "drake" must not fire on
    // "draken", and a bit about "ranked arc" matches "ranked"
    // because the word itself came back, not a substring of one.
    const tokens = candidate.split(' ');
    return tokens.some((t) => t.length > 2 && wantedTokens.has(t));
  };
  const pool = [
    ...p.callbacks.map((c) => ({ kind: c.kind, topic: c.topic, refs: c.refs })),
    ...p.bits.map((topic_) => ({ kind: 'bit', topic: topic_, refs: 1 })),
    ...p.likes.map((topic_) => ({ kind: 'like', topic: topic_, refs: 1 })),
    ...p.dislikes.map((topic_) => ({ kind: 'dislike', topic: topic_, refs: 1 }))
  ].filter((entry, i, all) =>
    all.findIndex((e) => e.kind === entry.kind && e.topic === entry.topic) === i);
  const hit = pool.filter((entry) => matchesTopic(entry.topic))
    .sort((a, b) => b.refs - a.refs)[0];
  if (!hit) return null;
  const name = displayNameOf(p);
  const who = name ?? 'u';
  let line;
  if (hit.kind === 'bit') {
    line = wanted
      ? (name ? `"${hit.topic}" again. classic ${who}`
        : `"${hit.topic}" again. classic`)
      : `we are really doing "${hit.topic}" again`;
  } else if (hit.kind === 'like') {
    line = `${hit.topic} again. ${who} loved that last time`;
  } else {
    line = `last time ${who} said ${hit.topic} was trash`;
  }
  return { line: sanitizeBotOutput(line), kind: hit.kind, topic: hit.topic };
}

// Forget-me across ALL memory layers: short-term profile (here) +
// long-term items AND episodic events (memory-long.js) + channel
// lore (lore.js: takes, events incl. episodic mirror, joke/topic
// mentions). Scope: pass { guildId } to strip that guild's tagged
// profile entries (plus untagged legacy entries of unknown
// origin) and that guild's long/lore records, leaving entries
// learned in other guilds; the profile itself is deleted when
// nothing remains. { allGuilds: true } / no scope wipes
// everywhere (DM forget-me). Returns per-layer counts.
export function forgetPersonEverywhere(state, {
  userId, guildId = null, allGuilds = false
} = {}) {
  const counts = {
    profiles: 0,
    memoryLong: { people: 0, items: 0, episodic: 0 },
    lore: { people: 0, takes: 0, events: 0, episodic: 0,
      jokeMentions: 0, topicMentions: 0 }
  };
  if (!isObj(state)) return counts;
  const id = String(isObj(userId) ? (userId.userId ?? '') : (userId ?? ''));
  if (!id) return counts;
  const profiles = ensurePeopleProfiles(state);
  const scopedGuild = !allGuilds && guildId != null
    ? String(guildId) : null;
  for (const key of Object.keys(profiles)) {
    if (key !== id && !key.endsWith(`:${id}`)) continue;
    if (!scopedGuild || key !== id) {
      // Unscoped wipe, or a legacy guild-keyed profile row: the
      // row itself is the scope, delete it whole.
      if (!scopedGuild || key.startsWith(`${scopedGuild}:`)) {
        delete profiles[key];
        counts.profiles += 1;
      }
      continue;
    }
    // Guild-scoped: strip this guild's (and untagged legacy)
    // entries; other guilds' entries keep the profile alive.
    const profile = repairProfile(profiles[key]);
    profile.guildTags ??= {};
    const strip = (kind, list) => list.filter((topic) => {
      const ids = profile.guildTags[`${kind}:${topic}`] ?? [];
      const kept = ids.filter((g) => g !== scopedGuild);
      if (kept.length) {
        profile.guildTags[`${kind}:${topic}`] = kept;
        return true;
      }
      delete profile.guildTags[`${kind}:${topic}`];
      return false;
    });
    profile.likes = strip('like', profile.likes);
    profile.dislikes = strip('dislike', profile.dislikes);
    profile.bits = strip('bit', profile.bits);
    profile.callbacks = profile.callbacks.filter((c) => {
      c.guildIds = (c.guildIds ?? []).filter((g) => g !== scopedGuild);
      if (!c.guildIds.length) delete c.guildIds;
      return Boolean(c.guildIds?.length);
    });
    const nickIds = (profile.guildTags.nickname ?? [])
      .filter((g) => g !== scopedGuild);
    if (nickIds.length) profile.guildTags.nickname = nickIds;
    else {
      profile.nickname = null;
      delete profile.guildTags.nickname;
    }
    if (!profile.likes.length && !profile.dislikes.length
      && !profile.bits.length && !profile.callbacks.length
      && !profile.nickname) {
      delete profiles[key];
      counts.profiles += 1;
    } else {
      if (!Object.keys(profile.guildTags).length) delete profile.guildTags;
      profiles[key] = profile;
      counts.profileStripped = true;
    }
  }
  counts.memoryLong = forgetMemoryLongUser(state, {
    guildId, userId: id, allGuilds: allGuilds || !guildId
  });
  counts.lore = forgetLoreUser(state,
    allGuilds ? null : guildId, id);
  return counts;
}

// Back-compat entry point: wipes every layer (see above) and
// returns how many profiles were removed, as before. Callers that
// need guild scoping pass { guildId, allGuilds } — the chat
// forget-me path should pass its guild (allGuilds in DMs).
export function forgetPerson(state, userId, opts = {}) {
  if (!isObj(state)) return 0;
  return forgetPersonEverywhere(state, {
    userId, guildId: opts.guildId ?? null,
    allGuilds: opts.allGuilds ?? false
  }).profiles;
}

// Dashboard-safe summary: plain JSON, no raw messages, bounded
// lists. summaryForDashboard(profile, { userId, now }) or null.
export function summaryForDashboard(profile, opts = {}) {
  if (!isObj(profile)) return null;
  const now = opts.now ?? Date.now();
  const p = scopedProfile(profile, opts.guildId ?? null);
  return {
    userId: opts.userId != null ? String(opts.userId) : null,
    name: p.name,
    nickname: p.nickname,
    displayName: displayNameOf(p),
    relationship: relationshipFor(p),
    relationshipWeight: relationshipWeight(p),
    interactions: p.interactions,
    isRegular: p.interactions >= 10,
    firstSeen: p.firstSeen || null,
    lastSeen: p.lastSeen || null,
    lastSeenAgoMs: p.lastSeen ? Math.max(0, now - p.lastSeen) : null,
    likes: [...p.likes],
    dislikes: [...p.dislikes],
    bits: [...p.bits],
    toneNotes: p.toneNotes,
    sentiment: { ...p.sentiment },
    callbacks: p.callbacks.map((c) => ({ kind: c.kind, topic: c.topic, refs: c.refs }))
  };
}

// One-liner for brain context/prompts — who this is to the bot,
// never a dossier. profileSnippet(profile) -> string | null.
export function profileSnippet(profile, { guildId = null } = {}) {
  if (!isObj(profile)) return null;
  const p = scopedProfile(profile, guildId);
  const bits = [];
  const relationship = relationshipFor(p);
  if (relationship !== 'neutral') bits.push(relationship);
  if (p.interactions >= 25) bits.push('regular');
  else if (p.interactions <= 3) bits.push('pretty new');
  if (p.likes[0]) bits.push(`likes ${p.likes[0]}`);
  if (p.dislikes[0]) bits.push(`hates ${p.dislikes[0]}`);
  if (p.bits[0]) bits.push(`bit: "${p.bits[0]}"`);
  if (p.toneNotes) bits.push(p.toneNotes);
  return bits.length ? bits.join('; ').slice(0, 200) : null;
}
