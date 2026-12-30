// Longer memory — people's takes, inside jokes, running bits and
// repeated phrases, kept for weeks. Pure logic, no I/O, no AI.
//
// This is the deep layer under social.js (shallow likes/topics) and
// lore.js (per-channel topics/jokes): per-person, stance-aware, and
// decayed by RELEVANCE (recency x references x uniqueness), not age
// alone — a six-week-old take chat keeps bringing up outlives
// yesterday's one-off phrase. Callbacks are sparing by construction:
// topic must return, item must be old enough to be a callback (not
// the current conversation), per-user + per-item cooldowns, and a
// probability roll. Never on greetings, short messages, questions,
// or venting/support turns.
//
// Privacy: sensitive content is refused at extraction (social.js
// isSensitive + extra guards below), nothing is stored from support
// turns, and forgetMemoryLongUser wipes a person everywhere in this
// store. brain.forgetBrainUser calls it, so "jarvis forget me"
// covers this layer without extra wiring.
//
// P3 architecture — three structured layers:
//   short-term  people-memory.js profile (likes/dislikes/bits +
//               callbacks) and lore.js channel topics: what's live.
//   long-term   THIS file's items (semantic memory): takes/bits/
//               jokes/phrases, relevance-decayed over weeks.
//   episodic    THIS file's per-person events (authoritative) +
//               lore.js channel mirror: dated future events with a
//               due window, so "competition next week" becomes
//               "how'd that competition go?" days later — only when
//               relevant or when they return, never random.
// retrieveMemories() ranks across all three layers (see its header
// for the TF-IDF-vs-embeddings decision).
//
// State shape (serializable, migration-safe — ensureMemoryLong
// repairs/creates it on any container, old saves just gain the key):
//   state.memoryLong = {
//     v: 1, seq: 0,
//     people: { [`${guildId ?? 'dm'}:${userId}`]: {
//       name, updatedAt, lastCallbackAt, lastEpisodicCallbackAt,
//       items: [{ id, kind, key, topic, detail, stance, strength,
//                 refs, uniq, firstAt, lastAt, lastRefAt,
//                 lastCallbackAt, callbacks }],
//       episodic: [{ id, kind, label, status, importance, confidence,
//                    firstAt, lastAt, eventAt, askAfter, windowEndsAt,
//                    refs, lastCallbackAt, callbacks, outcome,
//                    resolvedAt }]
//     } }
//   }
// kind: 'take' | 'bit' | 'joke' | 'phrase'. topic is the matchable
// subject (or the phrase itself for bit/joke/phrase); detail is the
// optional predicate ("free" from "i think ranked is free").
// episodic kind: competition|exam|trip|interview|release|birthday;
// status: pending|asked|resolved|cancelled (expired = past window,
// pruned). Labels are generic by design — no destination, company,
// school, exact birthday or age is ever stored (see lore.js).

import { extractPreferences, isSensitive } from './social.js';
import {
  EPISODIC_DEFAULTS, EPISODIC_KINDS, cleanTopic, detectEpisodicOutcome,
  detectStance, episodicCallbackLine, episodicMentioned,
  episodicWindow, extractEpisodicEvents, jokePhrase, parseFutureWhen
} from './lore.js';
import { containsSlur, isNonTopicWord } from './safety.js';

// Episodic extraction/window/line helpers live in lore.js (shared
// with the channel mirror, avoids an import cycle); re-exported
// here so memory callers have one import surface.
export {
  EPISODIC_DEFAULTS, EPISODIC_KINDS, detectEpisodicOutcome,
  episodicCallbackLine, episodicMentioned, episodicWindow,
  extractEpisodicEvents, parseFutureWhen
};

export const MEMORY_LONG_LIMITS = Object.freeze({
  people: 400,          // global cap on remembered people
  itemsPerPerson: 40,   // per-user cap (long-term layer)
  itemsTotal: 6000,     // global cap across everyone
  episodicPerPerson: 12, // per-user cap (episodic layer)
  episodicTotal: 2000,  // global episodic cap across everyone
  episodicLabelChars: 48,
  topicChars: 48,
  detailChars: 60,
  halfLifeDays: 21,     // recency decay half-life
  softExpiryDays: 120,  // drop past this unless referenced 3+ times
  hardExpiryDays: 180   // drop past this no matter what
});

export const CALLBACK_DEFAULTS = Object.freeze({
  minAgeMs: 20 * 60 * 60_000,        // younger = current convo, not a callback
  userCooldownMs: 12 * 60 * 60_000,  // at most ~2 callbacks/day/person
  itemCooldownMs: 7 * 24 * 60 * 60_000,
  probability: 0.35                  // per eligible opportunity
});

const DAY = 86_400_000;
const KINDS = new Set(['take', 'bit', 'joke', 'phrase']);
const KIND_WEIGHT = { take: 1, bit: 1.1, joke: 1, phrase: 0.55 };
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

export const memoryLongKey = (guildId, userId) =>
  `${guildId ?? 'dm'}:${userId}`;

// --- state ------------------------------------------------------------

function sanitizeItem(raw) {
  if (!isObj(raw) || !KINDS.has(raw.kind)) return null;
  const topic = typeof raw.topic === 'string'
    ? raw.topic.slice(0, MEMORY_LONG_LIMITS.topicChars).trim() : '';
  if (topic.length < 2 || isSensitive(topic) || containsSlur(topic)
    || topic.split(' ').some((w) => isNonTopicWord(w))) return null;
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const at = num(raw.lastAt, 0);
  return {
    id: typeof raw.id === 'string' ? raw.id : `ml_legacy_${topic}`,
    kind: raw.kind,
    key: typeof raw.key === 'string' ? raw.key : `${raw.kind}:${topic}`,
    topic,
    detail: typeof raw.detail === 'string'
      ? raw.detail.slice(0, MEMORY_LONG_LIMITS.detailChars) : null,
    stance: typeof raw.stance === 'string' ? raw.stance : null,
    strength: Math.min(2, Math.max(0.1, num(raw.strength, 1))),
    refs: Math.min(50, Math.max(1, Math.round(num(raw.refs, 1)))),
    uniq: Math.min(1, Math.max(0.05, num(raw.uniq, 1))),
    firstAt: num(raw.firstAt, at),
    lastAt: at,
    lastRefAt: num(raw.lastRefAt, at),
    lastCallbackAt: num(raw.lastCallbackAt, 0),
    callbacks: Math.max(0, Math.round(num(raw.callbacks, 0)))
  };
}

const EPISODIC_STATUSES = new Set(
  ['pending', 'asked', 'resolved', 'cancelled']);

function sanitizeEpisodic(raw) {
  if (!isObj(raw) || !EPISODIC_KINDS.includes(raw.kind)) return null;
  const label = typeof raw.label === 'string'
    ? raw.label.toLowerCase().replace(/[^a-z0-9' -]/g, ' ')
      .replace(/\s+/g, ' ').trim()
      .slice(0, MEMORY_LONG_LIMITS.episodicLabelChars) : '';
  if (label.length < 2 || isSensitive(label) || containsSlur(label)) {
    return null;
  }
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const eventAt = num(raw.eventAt, 0);
  if (!eventAt) return null;
  const win = episodicWindow(raw.kind, eventAt);
  return {
    id: typeof raw.id === 'string' ? raw.id : `ep_legacy_${raw.kind}_${label}`,
    kind: raw.kind,
    label,
    status: EPISODIC_STATUSES.has(raw.status) ? raw.status : 'pending',
    importance: Math.min(1.6, Math.max(0.1, num(raw.importance, 1))),
    confidence: Math.min(1, Math.max(0, num(raw.confidence, 0.5))),
    firstAt: num(raw.firstAt, num(raw.lastAt, eventAt)),
    lastAt: num(raw.lastAt, eventAt),
    eventAt,
    askAfter: num(raw.askAfter, win.askAfter),
    windowEndsAt: num(raw.windowEndsAt, win.windowEndsAt),
    refs: Math.min(50, Math.max(1, Math.round(num(raw.refs, 1)))),
    lastCallbackAt: num(raw.lastCallbackAt, 0),
    callbacks: Math.max(0, Math.round(num(raw.callbacks, 0))),
    outcome: ['positive', 'negative', 'done'].includes(raw.outcome)
      ? raw.outcome : null,
    resolvedAt: num(raw.resolvedAt, 0) || null
  };
}

// Accepts the root state or the memoryLong slice itself (house style,
// same as ensureLore). Repairs corrupt/legacy shapes in place. Deep
// sanitize runs once per state object (WeakMap fast path, same as
// ensureEngineState) so per-message recording stays cheap at cap.
const ensuredMemory = new WeakMap();
export function ensureMemoryLong(state) {
  const s = isObj(state) ? state : {};
  if (isObj(s.people) && !s.memoryLong && s.v !== undefined) return s;
  if (!isObj(s.memoryLong)) s.memoryLong = { v: 1, seq: 0, people: {} };
  const ml = s.memoryLong;
  if (isObj(state) && ensuredMemory.get(state) === ml && isObj(ml.people)) {
    return ml;
  }
  ml.v = 1;
  if (!Number.isFinite(Number(ml.seq))) ml.seq = 0;
  if (!isObj(ml.people)) ml.people = {};
  for (const [key, person] of Object.entries(ml.people)) {
    if (!isObj(person)) { delete ml.people[key]; continue; }
    person.name = typeof person.name === 'string' ? person.name.slice(0, 64) : null;
    person.updatedAt = Number.isFinite(Number(person.updatedAt))
      ? Number(person.updatedAt) : 0;
    person.lastCallbackAt = Number.isFinite(Number(person.lastCallbackAt))
      ? Number(person.lastCallbackAt) : 0;
    person.lastEpisodicCallbackAt =
      Number.isFinite(Number(person.lastEpisodicCallbackAt))
        ? Number(person.lastEpisodicCallbackAt) : 0;
    const seen = new Set();
    person.items = (Array.isArray(person.items) ? person.items : [])
      .map(sanitizeItem)
      .filter((item) => item && !seen.has(item.key) && seen.add(item.key))
      .slice(-MEMORY_LONG_LIMITS.itemsPerPerson);
    const seenEp = new Set();
    person.episodic = (Array.isArray(person.episodic) ? person.episodic : [])
      .map(sanitizeEpisodic)
      .filter((ev) => {
        if (!ev) return false;
        const k = `${ev.kind}:${ev.label}:${ev.status}`;
        if (seenEp.has(k)) return false;
        seenEp.add(k);
        return true;
      })
      .slice(-MEMORY_LONG_LIMITS.episodicPerPerson);
  }
  if (isObj(state)) ensuredMemory.set(state, ml);
  return ml;
}

export function personMemory(state, guildId, userId) {
  const ml = ensureMemoryLong(state);
  return ml.people[memoryLongKey(guildId, userId)] ?? null;
}

// --- relevance / decay --------------------------------------------------
// recency (21d half-life, floored so referenced old stuff survives)
// x references (log-scaled) x uniqueness x kind x strength, with
// callback fatigue so the same bit doesn't get milked forever.
export function memoryRelevance(item, now = Date.now()) {
  if (!item) return 0;
  const ageDays = Math.max(0, (now - (item.lastAt ?? now)) / DAY);
  const recency = 0.35 + 0.65 * 0.5 ** (ageDays / MEMORY_LONG_LIMITS.halfLifeDays);
  const refs = 1 + 0.45 * Math.log1p(Math.min(50, item.refs ?? 1));
  const uniq = 0.6 + 0.4 * (item.uniq ?? 1);
  const fatigue = 1 / (1 + 0.5 * (item.callbacks ?? 0));
  return recency * refs * uniq * (KIND_WEIGHT[item.kind] ?? 1)
    * (item.strength ?? 1) * fatigue;
}

const expired = (item, now) => {
  const ageDays = (now - (item.lastAt ?? now)) / DAY;
  return ageDays > MEMORY_LONG_LIMITS.hardExpiryDays
    || (ageDays > MEMORY_LONG_LIMITS.softExpiryDays && (item.refs ?? 1) < 3);
};

// An episodic event is dead weight once its ask window (+7d grace)
// passes unasked, or 30 days after it resolved/was cancelled.
const episodicExpired = (ev, now) => {
  if (['resolved', 'cancelled'].includes(ev.status)) {
    return now - (ev.resolvedAt ?? ev.lastAt ?? ev.eventAt) > 30 * DAY;
  }
  return now > (ev.windowEndsAt ?? ev.eventAt) + 7 * DAY;
};

// Drop expired + over-cap items/events, lowest relevance first.
// Returns the number removed (items + episodic). A person with only
// episodic events (no takes yet) is kept. Safe on a schedule or
// after recording.
export function pruneMemoryLong(state, now = Date.now()) {
  const ml = ensureMemoryLong(state);
  let removed = 0;
  const all = [];
  const allEpisodic = [];
  for (const [key, person] of Object.entries(ml.people)) {
    person.items ??= [];
    person.episodic ??= [];
    const before = person.items.length;
    person.items = person.items.filter((item) => !expired(item, now));
    removed += before - person.items.length;
    if (person.items.length > MEMORY_LONG_LIMITS.itemsPerPerson) {
      person.items.sort((a, b) =>
        memoryRelevance(b, now) - memoryRelevance(a, now));
      removed += person.items.length - MEMORY_LONG_LIMITS.itemsPerPerson;
      person.items.length = MEMORY_LONG_LIMITS.itemsPerPerson;
    }
    const beforeEp = person.episodic.length;
    person.episodic = person.episodic
      .filter((ev) => !episodicExpired(ev, now));
    removed += beforeEp - person.episodic.length;
    if (person.episodic.length > MEMORY_LONG_LIMITS.episodicPerPerson) {
      // Resolved/cancelled/asked go first, then least important,
      // then furthest-out pending events.
      const rank = (ev) => (['resolved', 'cancelled'].includes(ev.status)
        ? 0 : ev.status === 'asked' ? 1 : 2);
      person.episodic.sort((a, b) => rank(b) - rank(a)
        || (b.importance ?? 1) - (a.importance ?? 1)
        || a.eventAt - b.eventAt);
      removed += person.episodic.length
        - MEMORY_LONG_LIMITS.episodicPerPerson;
      person.episodic.length = MEMORY_LONG_LIMITS.episodicPerPerson;
    }
    if (!person.items.length && !person.episodic.length) {
      delete ml.people[key];
      continue;
    }
    for (const item of person.items) all.push({ key, item });
    for (const ev of person.episodic) allEpisodic.push({ key, ev });
  }
  // Global caps are fair-share per guild: overflow drops the
  // weakest entries of whichever guild holds the most, so one
  // busy guild's memory never evicts another guild's.
  const guildOfKey = (key) => key.slice(0, key.lastIndexOf(':'));
  const fairDrop = (entries, cap, weakestFirst) => {
    const drop = new Set();
    const byGuild = new Map();
    for (const entry of entries) {
      const g = guildOfKey(entry.key);
      if (!byGuild.has(g)) byGuild.set(g, []);
      byGuild.get(g).push(entry);
    }
    for (const list of byGuild.values()) list.sort(weakestFirst);
    let total = entries.length;
    while (total > cap) {
      const biggest = [...byGuild.entries()]
        .filter(([, list]) => list.length)
        .sort((a, b) => b[1].length - a[1].length)[0];
      if (!biggest) break;
      drop.add(biggest[1].shift().value);
      total -= 1;
    }
    return drop;
  };
  if (all.length > MEMORY_LONG_LIMITS.itemsTotal) {
    const drop = fairDrop(
      all.map(({ key, item }) => ({ key, value: item })),
      MEMORY_LONG_LIMITS.itemsTotal,
      (a, b) => memoryRelevance(a.value, now)
        - memoryRelevance(b.value, now));
    for (const person of Object.values(ml.people)) {
      const before = person.items.length;
      person.items = person.items.filter((item) => !drop.has(item));
      removed += before - person.items.length;
    }
  }
  if (allEpisodic.length > MEMORY_LONG_LIMITS.episodicTotal) {
    const rank = (ev) => (['resolved', 'cancelled'].includes(ev.status)
      ? 0 : ev.status === 'asked' ? 1 : 2);
    const drop = fairDrop(
      allEpisodic.map(({ key, ev }) => ({ key, value: ev })),
      MEMORY_LONG_LIMITS.episodicTotal,
      (a, b) => rank(a.value) - rank(b.value)
        || (a.value.importance ?? 1) - (b.value.importance ?? 1)
        || b.value.eventAt - a.value.eventAt);
    for (const person of Object.values(ml.people)) {
      const before = person.episodic.length;
      person.episodic = person.episodic.filter((ev) => !drop.has(ev));
      removed += before - person.episodic.length;
    }
  }
  for (const [key, person] of Object.entries(ml.people)) {
    if (!person.items.length && !person.episodic.length) {
      delete ml.people[key];
    }
  }
  while (Object.keys(ml.people).length > MEMORY_LONG_LIMITS.people) {
    const counts = new Map();
    for (const key of Object.keys(ml.people)) {
      const g = guildOfKey(key);
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    const victim = Object.keys(ml.people)
      .filter((key) => guildOfKey(key) === biggest)
      .sort((a, b) => (ml.people[a].updatedAt ?? 0)
        - (ml.people[b].updatedAt ?? 0))[0];
    removed += ml.people[victim].items.length
      + (ml.people[victim].episodic?.length ?? 0);
    delete ml.people[victim];
  }
  return removed;
}

// --- extraction ---------------------------------------------------------
// Refused outright, on top of social.js isSensitive: self-harm /
// crisis content, where someone lives or goes to school, real names,
// street addresses, links/mentions as the substance of the message.
const REFUSE = /\b(kill myself|killing myself|end it all|self[- ]?harm|suicid\w*|i live (in|at|near)|my (house|home|school|real name|actual name) is|go to school at)\b|\b\d{1,5}\s+[a-z]+(?:\s+[a-z]+)?\s+(street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd)\b/i;

const COMMON = new Set(('the a an and or but so if then that this it its is are was were '
  + 'i you he she we they me him her us them my your his our their what why how when '
  + 'where who with about into over just like really actually honestly literally '
  + 'yeah yep nah nope okay wait damn bro chat lol lmao fr tbh ngl rn tho please '
  + 'thanks thank sorry hello hey hi yo sup good morning night today tomorrow '
  + 'gonna wanna gotta kinda sorta maybe probably gonna going get got one two').split(' '));

const contentTokens = (text) => String(text ?? '').toLowerCase()
  .replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
  .split(/[^a-z0-9']+/).map((t) => t.replace(/'/g, ''))
  .filter((t) => t.length > 2 && !COMMON.has(t));

const normalizePhrase = (raw) => String(raw ?? '').toLowerCase()
  .replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
  .replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/\s+(lol|lmao|fr|tbh|ngl|please|bro|chat)+$/g, '').trim();

const EXPLICIT_TAKE = /\b(?:hot take|mark my words|calling it(?: now)?|remember this|quote me(?: on this)?)\b\s*[:,-]?\s*(.+)/i;

// One message -> memory candidates [{kind, topic, detail, stance,
// strength}]. Pure; recordMemoryLong decides what actually sticks.
export function extractMemories(text, { reactions = 0 } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 300) return [];
  if (/^[!/]/.test(raw)) return []; // commands are not memories
  if (isSensitive(raw) || REFUSE.test(raw) || containsSlur(raw)) return [];
  const out = [];
  const seen = new Set();
  const add = (item) => {
    if (!item?.topic || item.topic.length < 2) return;
    if (isSensitive(item.topic) || containsSlur(item.topic)
      || item.topic.split(' ').some((w) => isNonTopicWord(w))
      || (item.detail && (isSensitive(item.detail) || containsSlur(item.detail)))) return;
    const key = `${item.kind}:${item.topic}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      kind: item.kind,
      topic: item.topic.slice(0, MEMORY_LONG_LIMITS.topicChars),
      detail: item.detail
        ? String(item.detail).toLowerCase().replace(/[^a-z0-9' -]/g, ' ')
          .replace(/\s+/g, ' ').trim()
          .slice(0, MEMORY_LONG_LIMITS.detailChars) || null
        : null,
      stance: item.stance ?? null,
      strength: item.strength ?? 1
    });
  };

  // Opinion statements: lore's stance patterns (love/hate/like,
  // "i think X is Y", "X is trash/goated", team X, X supremacy).
  const stance = detectStance(raw);
  if (stance) {
    add({
      kind: 'take', topic: stance.topic, detail: stance.detail ?? null,
      stance: stance.stance,
      strength: ['love', 'hate'].includes(stance.stance) ? 1.2 : 1
    });
  }
  // Explicitly-flagged takes carry their own wording as the detail.
  const explicit = raw.match(EXPLICIT_TAKE)?.[1];
  if (explicit && explicit.trim().length >= 4) {
    const detail = normalizePhrase(explicit).slice(0, MEMORY_LONG_LIMITS.detailChars);
    const topic = cleanTopic(explicit) ?? contentTokens(explicit).slice(0, 3).join(' ');
    if (topic && detail) {
      add({ kind: 'take', topic, detail, stance: 'stated', strength: 1.3 });
    }
  }
  // Likes/dislikes the stance patterns missed.
  const prefs = extractPreferences(raw);
  for (const like of prefs.likes) {
    add({ kind: 'take', topic: like, stance: 'like', strength: 0.9 });
  }
  for (const dislike of prefs.dislikes) {
    add({ kind: 'take', topic: dislike, stance: 'hate', strength: 0.9 });
  }

  const isQuestion = /\?\s*$/.test(raw);
  if (!isQuestion) {
    // Running bits ("not the X", "X arc") stick on sight; jokes need
    // evidence chat actually laughed (reactions or laugh emoji).
    const phrase = jokePhrase(raw);
    const laughed = reactions >= 2 || /💀|😭/.test(raw);
    if (phrase && (/^not the\b/.test(phrase) || /\barc$/.test(phrase))) {
      add({ kind: 'bit', topic: phrase, strength: 1.1 });
    } else if (phrase && laughed) {
      add({ kind: 'joke', topic: phrase, strength: 1 });
    }
    // Repeated-phrase candidates: short, distinctive, not smalltalk.
    // Stored weak (kind weight + strength); only a repeat (refs >= 2)
    // makes one callback-eligible, and decay drops one-offs first.
    const normalized = normalizePhrase(raw);
    const words = normalized.split(' ').filter(Boolean);
    if (!out.length && words.length >= 2 && words.length <= 6
      && contentTokens(normalized).some((t) => t.length >= 5)
      && !/^(good|happy|thank|thanks|sorry|please|welcome|see you|whats up|how are)/.test(normalized)) {
      add({ kind: 'phrase', topic: normalized, strength: 0.5 });
    }
  }
  return out;
}

// --- recording ----------------------------------------------------------
// One call per human message (guild or DM). Returns what was learned.
// Support/venting turns record NOTHING — people don't get their worst
// moments filed as lore.
export function recordMemoryLong(state, {
  guildId = null, userId, name = null, text = '', at = Date.now(),
  reactions = 0, sentiment = null, supportOnly = false
} = {}) {
  if (!userId) {
    return { recorded: [], bumped: [], episodic: [], resolvedEpisodic: [], person: null };
  }
  const mood = typeof sentiment === 'string' ? sentiment : sentiment?.mood;
  if (supportOnly || ['venting', 'sad', 'serious'].includes(mood)) {
    return {
      recorded: [], bumped: [], episodic: [], resolvedEpisodic: [],
      person: null, skipped: 'support'
    };
  }
  const ml = ensureMemoryLong(state);
  const key = memoryLongKey(guildId, userId);
  let person = ml.people[key];
  if (!person) {
    person = {
      name: name ?? null, updatedAt: at, lastCallbackAt: 0,
      lastEpisodicCallbackAt: 0, items: [], episodic: []
    };
    ml.people[key] = person;
  }
  person.items ??= [];
  person.episodic ??= [];
  if (name) person.name = String(name).slice(0, 64);
  person.updatedAt = Math.max(person.updatedAt ?? 0, at);

  const candidates = extractMemories(text, { reactions });
  const candidateKeys = new Set(candidates.map((c) => `${c.kind}:${c.topic}`));
  const recorded = [];
  const bumped = [];

  // Topic returning counts as a reference even when the message
  // itself extracts nothing new — that's what keeps old takes alive.
  // One reference per item per hour, so spam can't inflate relevance.
  const textTokens = new Set(contentTokens(text));
  const lowered = String(text ?? '').toLowerCase();
  for (const item of person.items) {
    if (candidateKeys.has(item.key)) continue;
    if (at - (item.lastRefAt ?? 0) < 60 * 60_000) continue;
    const topicTokens = contentTokens(item.topic);
    const mentioned = topicTokens.length
      && (lowered.includes(item.topic)
        || topicTokens.every((t) => textTokens.has(t)));
    if (mentioned) {
      item.refs = Math.min(50, item.refs + 1);
      item.lastRefAt = at;
      bumped.push(item);
    }
  }

  for (const candidate of candidates) {
    const itemKey = `${candidate.kind}:${candidate.topic}`;
    const existing = person.items.find((item) => item.key === itemKey);
    if (existing) {
      existing.refs = Math.min(50, existing.refs + 1);
      existing.lastAt = at;
      existing.lastRefAt = at;
      // A changed mind replaces the stance/detail, keeps the history.
      if (candidate.stance) existing.stance = candidate.stance;
      if (candidate.detail) existing.detail = candidate.detail;
      existing.strength = Math.max(existing.strength, candidate.strength);
      bumped.push(existing);
      continue;
    }
    // Uniqueness: a take only this person holds is worth more than
    // one half the server shares. Counted within this guild only —
    // another server holding the same take says nothing here.
    let sharers = 0;
    const guildPrefix = `${guildId ?? 'dm'}:`;
    for (const [otherKey, other] of Object.entries(ml.people)) {
      if (otherKey === key || !otherKey.startsWith(guildPrefix)) continue;
      if (other.items.some((item) => item.topic === candidate.topic)) sharers++;
    }
    ml.seq += 1;
    const item = {
      id: `ml_${ml.seq}`,
      kind: candidate.kind,
      key: itemKey,
      topic: candidate.topic,
      detail: candidate.detail,
      stance: candidate.stance,
      strength: candidate.strength,
      refs: 1,
      uniq: 1 / (1 + sharers),
      firstAt: at,
      lastAt: at,
      lastRefAt: at,
      lastCallbackAt: 0,
      callbacks: 0
    };
    person.items.push(item);
    recorded.push(item);
  }

  // Episodic layer: first let an outcome report close out a pending
  // event ("competition went well" / "exam got cancelled"), then
  // extract any newly-mentioned future event. Same privacy door:
  // extractEpisodicEvents refuses sensitive content (generic labels
  // only — no destination/company/exact birthday, see lore.js).
  const episodic = [];
  const resolvedEpisodic = [];
  const episodicCandidates = extractEpisodicEvents(text, { now: at });
  const outcome = detectEpisodicOutcome(text);
  if (outcome) {
    const live = person.episodic.filter((ev) =>
      ['pending', 'asked'].includes(ev.status));
    const targets = outcome.kinds.length
      ? live.filter((ev) => outcome.kinds.includes(ev.kind)
        || episodicMentioned(ev, text))
      : (live.length === 1 ? live : []);
    for (const ev of targets) {
      if (outcome.status === 'postponed'
        && episodicCandidates.some((c) => c.kind === ev.kind
          && c.explicit)) {
        continue; // candidate below carries the new date
      }
      if (outcome.status === 'postponed') {
        ev.eventAt += 7 * DAY;
        Object.assign(ev, episodicWindow(ev.kind, ev.eventAt));
        ev.status = 'pending';
      } else {
        ev.status = outcome.status;
        ev.outcome = outcome.outcome;
        ev.resolvedAt = at;
      }
      ev.lastAt = at;
      resolvedEpisodic.push(ev);
    }
  }
  for (const candidate of episodicCandidates) {
    // "the interview got cancelled" must not re-create the event it
    // just closed; same for an outcome report.
    if (outcome && outcome.status !== 'postponed'
      && (outcome.kinds.includes(candidate.kind)
        || resolvedEpisodic.some((ev) => ev.kind === candidate.kind))) {
      continue;
    }
    // Dedupe exact label first, then generic<->specific label
    // ("tournament" vs "chess tournament") for the same kind.
    const live = person.episodic.filter((ev) =>
      ev.kind === candidate.kind
      && ['pending', 'asked'].includes(ev.status));
    const existing = live.find((ev) => ev.label === candidate.label)
      ?? live.find((ev) => ev.label.endsWith(` ${candidate.label}`)
        || candidate.label.endsWith(` ${ev.label}`));
    if (existing) {
      existing.refs = Math.min(50, existing.refs + 1);
      existing.lastAt = at;
      existing.importance = Math.max(existing.importance, candidate.importance);
      existing.confidence = Math.max(existing.confidence, candidate.confidence);
      // A materially different date is a reschedule: move the window
      // and make it askable again.
      if (candidate.explicit
        && Math.abs(candidate.eventAt - existing.eventAt) > 12 * 3_600_000) {
        existing.eventAt = candidate.eventAt;
        existing.askAfter = candidate.askAfter;
        existing.windowEndsAt = candidate.windowEndsAt;
        existing.status = 'pending';
      }
      episodic.push(existing);
      continue;
    }
    ml.seq += 1;
    const ev = {
      id: `ep_${ml.seq}`,
      kind: candidate.kind,
      label: candidate.label,
      status: 'pending',
      importance: candidate.importance,
      confidence: candidate.confidence,
      firstAt: at,
      lastAt: at,
      eventAt: candidate.eventAt,
      askAfter: candidate.askAfter,
      windowEndsAt: candidate.windowEndsAt,
      refs: 1,
      lastCallbackAt: 0,
      callbacks: 0,
      outcome: null,
      resolvedAt: null
    };
    person.episodic.push(ev);
    episodic.push(ev);
  }

  if (recorded.length || bumped.length || episodic.length
    || resolvedEpisodic.length) pruneMemoryLong(state, at);
  // prune may have evicted this person entirely if they were stalest
  // and over the people cap; hand back whatever survived.
  return {
    recorded, bumped, episodic, resolvedEpisodic,
    person: ml.people[key] ?? null
  };
}

// --- callbacks ----------------------------------------------------------
const POSITIVE = new Set(['love', 'like', 'positive']);
const NEGATIVE = new Set(['hate', 'negative']);

// How long ago, in words a person would actually use. Vague
// "last time" for a take from yesterday AND from two months ago
// reads like a database; a rough age reads like memory.
export function callbackAgePhrase(ageDays) {
  const d = Number(ageDays);
  if (!Number.isFinite(d) || d < 1) return null;
  if (d < 2) return 'yesterday';
  if (d < 5) return 'the other day';
  if (d < 10) return 'last week';
  if (d < 45) return 'weeks ago';
  return 'a while back';
}

// Dry, short candidate lines for one item. Second person by default;
// pass a name to talk about them instead. `flip` = they just took
// the opposite side of the remembered take — the one moment a
// callback is never forced, so those lines lead. `ageDays` adds a
// timed variant. All templates are corny-blocklist safe (asserted
// in test/memory-long.test.js).
export function callbackLinesFor(item, { name = null, ageDays = null, flip = false } = {}) {
  if (!item?.topic) return [];
  const topic = item.topic.slice(0, 40);
  const who = name ? String(name).slice(0, 32) : 'u';
  const ago = callbackAgePhrase(ageDays);
  let lines;
  if (flip && item.kind === 'take' && POSITIVE.has(item.stance)) {
    lines = [
      `wait, ${who} defended ${topic} last time`,
      `${who} loved ${topic} last time, what changed`,
      `thought ${who} fw ${topic}`
    ];
  } else if (flip && item.kind === 'take' && NEGATIVE.has(item.stance)) {
    lines = [
      `wait, ${who} hated ${topic} last time`,
      `${who} said ${topic} was trash last time, what changed`,
      `thought ${who} couldnt stand ${topic}`
    ];
  } else if (flip && item.kind === 'take' && item.detail) {
    lines = [
      `wait, last time ${who} said ${topic} was ${item.detail}`,
      `${who} called ${topic} ${item.detail} last time tho`
    ];
  } else if (item.kind === 'take' && item.detail) {
    lines = [
      `last time ${who} said ${topic} was ${item.detail}`,
      `${topic} was ${item.detail} last time ${who} brought it up`,
      `${who} called ${topic} ${item.detail} btw`
    ];
    if (ago) lines.push(`${ago} ${who} said ${topic} was ${item.detail}`);
  } else if (item.kind === 'take' && POSITIVE.has(item.stance)) {
    lines = [
      `last time ${who} defended ${topic}`,
      `${topic} again. ${who} loved that last time`,
      name ? `${who} still thinks ${topic} is good?`
        : `still think ${topic} is good?`
    ];
    if (ago) lines.push(`${who} was defending ${topic} ${ago}`);
  } else if (item.kind === 'take' && NEGATIVE.has(item.stance)) {
    lines = [
      `last time ${who} said ${topic} was trash`,
      name ? `${who} hated ${topic} last time, changed their mind?`
        : `${who} hated ${topic} last time, changed ur mind?`,
      `${topic}. ${who} had thoughts last time`
    ];
    if (ago) lines.push(`${who} was hating on ${topic} ${ago}`);
  } else if (item.kind === 'take') {
    lines = [
      `${who} had a whole ${topic} take last time`,
      `last time ${topic} came up ${who} had opinions`
    ];
    if (ago) lines.push(`${who} had a ${topic} take ${ago}`);
  } else if (item.kind === 'bit') {
    lines = [
      `we are really doing "${topic}" again`,
      name ? `"${topic}" again. classic ${who}` : `"${topic}" again. classic`,
      `the "${topic}" bit is back huh`
    ];
  } else if (item.kind === 'joke') {
    lines = [
      `"${topic}" again huh`,
      `chat, "${topic}" lore`,
      `the "${topic}" thing is back`
    ];
  } else { // phrase
    lines = [
      name ? `${who} and their "${topic}" thing` : `${who} and ur "${topic}" thing`,
      name ? `"${topic}" — ${who} says that a lot`
        : `"${topic}" — ${who} say that a lot`
    ];
  }
  return lines.filter((line) => line.length <= 90);
}

const stancePolarity = (stance) => POSITIVE.has(stance) ? 1
  : NEGATIVE.has(stance) ? -1 : 0;
const DETAIL_POLARITY = {
  free: -1, trash: -1, mid: -1, cooked: -1, overrated: -1,
  washed: -1, garbage: -1, boring: -1, dead: -1,
  goated: 1, elite: 1, fire: 1, valid: 1, underrated: 1,
  peak: 1, tough: 1, clean: 1, good: 1, great: 1
};

const GREETING = /^(hey+|hi+|hello|yo+|sup|whats up|what's up|gm|gn|good (morning|night|evening)|morning|evening|hiya|howdy)\b([\s!.]+(whats up|what's up|sup|everyone|everybody|chat|guys|all|yall|y'all))*[\s!.]*$/i;
// Any real question gets an answer, not a callback parked in front
// of one — factual ("what is ranked?") and directed opinion alike
// ("u think drake fell off?").
const FACT_QUESTION = /^(what|who|when|where|why|how|which|do u|do you|u think|you think|is|are|can|could|should|would)\b/i;
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Decide whether THIS message earns a callback. Returns
// { line, kind, topic, itemId, ageDays, reason } — line null + a
// reason when gated out, so callers/tests can see why. Commits the
// cooldowns on success unless dryRun.
export function memoryCallbackDecision(state, {
  guildId = null, userId, text = '', topic = null, now = Date.now(),
  rng = Math.random, sentiment = null, intent = null,
  supportOnly = false, dryRun = false,
  probability = CALLBACK_DEFAULTS.probability,
  minAgeMs = CALLBACK_DEFAULTS.minAgeMs,
  userCooldownMs = CALLBACK_DEFAULTS.userCooldownMs,
  itemCooldownMs = CALLBACK_DEFAULTS.itemCooldownMs
} = {}) {
  const no = (reason) => ({ line: null, reason });
  const body = String(text ?? '').trim();
  const words = body.split(/\s+/).filter(Boolean).length;
  if (words < 4) return no('short');
  if (intent === 'greeting' || GREETING.test(body)) return no('greeting');
  const mood = typeof sentiment === 'string' ? sentiment : sentiment?.mood;
  if (supportOnly || ['venting', 'sad', 'serious'].includes(mood)
    || ['venting', 'thanks', 'signoff'].includes(intent)) return no('support');
  // A question gets an answer, not a callback instead of one.
  if (/\?\s*$/.test(body) && FACT_QUESTION.test(body)) return no('question');
  if (!userId) return no('no-user');

  const person = personMemory(state, guildId, userId);
  if (!person?.items?.length) return no('no-memory');
  if (now - (person.lastCallbackAt ?? 0) < userCooldownMs) return no('cooldown');

  const haystack = `${body} ${topic ?? ''}`;
  const hayTokens = new Set(contentTokens(haystack));
  const lowered = haystack.toLowerCase();
  // What side are they taking RIGHT NOW (only counts when the
  // stance is about a topic we remember — an unrelated take in the
  // same message is not a flip).
  const nowStance = detectStance(body);
  const nowPolarity = stancePolarity(nowStance?.stance);
  const nowTopicTokens = new Set(contentTokens(nowStance?.topic ?? ''));
  let best = null;
  for (const item of person.items) {
    if (now - item.lastAt < minAgeMs) continue;          // too fresh
    if (now - (item.lastCallbackAt ?? 0) < itemCooldownMs
      && item.lastCallbackAt) continue;                  // milked recently
    if (item.kind === 'phrase' && item.refs < 2) continue; // one-off
    if (expired(item, now)) continue;
    const topicTokens = contentTokens(item.topic);
    if (!topicTokens.length) continue;
    const overlap = topicTokens.filter((t) => hayTokens.has(t)).length;
    // Word boundaries, not substrings: loving "art" is not a
    // callback trigger when someone mentions a "party". And a
    // multi-word topic needs its head word back — "valorant
    // ranked" does not return because league ranked came up.
    const exact = new RegExp(`\\b${escapeRe(item.topic)}\\b`).test(lowered);
    const match = exact ? 1 : overlap / topicTokens.length;
    if (match < 0.5) continue;                            // topic hasn't returned
    if (!exact && topicTokens.length > 1
      && !hayTokens.has(topicTokens[0])) continue;
    const itemPolarity = stancePolarity(item.stance)
      || DETAIL_POLARITY[String(item.detail ?? '').toLowerCase()] || 0;
    const stanceAboutItem = nowPolarity !== 0 && itemPolarity !== 0
      && topicTokens.some((t) => nowTopicTokens.has(t));
    const flip = stanceAboutItem && nowPolarity === -itemPolarity;
    const sameSide = stanceAboutItem && nowPolarity === itemPolarity;
    // A flip is the callback moment; repeating the same side they
    // just stated back at them is the forced one.
    const score = memoryRelevance(item, now) * match
      * (flip ? 1.6 : sameSide ? 0.6 : 1);
    if (!best || score > best.score) best = { item, score, flip, sameSide };
  }
  if (!best) return no('no-match');
  const ageDays = Math.max(1, Math.round((now - best.item.lastAt) / DAY));
  const effectiveP = Math.min(0.85, probability
    * (best.flip ? 2.2 : best.sameSide ? 0.45 : 1)
    / (1 + 0.4 * (best.item.callbacks ?? 0))); // milked bits fade
  if (rng() >= effectiveP) return no('roll');

  const line = pick(rng, callbackLinesFor(best.item,
    { ageDays, flip: best.flip }));
  if (!line) return no('no-line');
  if (!dryRun) {
    person.lastCallbackAt = now;
    best.item.lastCallbackAt = now;
    best.item.callbacks += 1;
  }
  return {
    line,
    kind: best.item.kind,
    topic: best.item.topic,
    itemId: best.item.id,
    ageDays,
    flip: best.flip,
    reason: 'callback'
  };
}

export const memoryCallback = (state, opts = {}) =>
  memoryCallbackDecision(state, opts).line;

// --- episodic due callbacks -------------------------------------------
// The "how'd that competition go?" moment. An event is due only
// inside [askAfter, windowEndsAt], only while still pending (asked
// once = never re-asked), and only at a natural moment:
//   relevant   — current text/topic mentions the event, or
//   returning  — they're back after an absence (returning/gapMs), or
//   due        — bare call with no text: the caller asserts the
//                moment (e.g. greeting path), we just check windows.
// Text that is neither relevant nor a return gets [] — not random.
// Venting/support turns get []. A per-person cooldown spaces asks
// out (a relevant mention overrides it: they brought it up).
// commit:false (default) is a pure query; commit:true marks the
// returned events asked — call it only when the line will be sent,
// or send first and call markEpisodicCallback after.
// -> [{ eventId, kind, label, line, reason, score, eventAt,
//       askAfter, windowEndsAt, daysSinceEvent, guildId, userId }]
export function dueEpisodicCallbacks(state, {
  now = Date.now(), userId, guildId = null, text = null, topic = null,
  returning = false, gapMs = 0, limit = 1, commit = false,
  rng = Math.random, sentiment = null, supportOnly = false,
  cooldownMs = EPISODIC_DEFAULTS.cooldownMs
} = {}) {
  if (!userId) return [];
  const mood = typeof sentiment === 'string' ? sentiment : sentiment?.mood;
  if (supportOnly || ['venting', 'sad', 'serious'].includes(mood)) return [];
  const ml = ensureMemoryLong(state);
  const id = String(userId);
  const persons = [];
  for (const [key, person] of Object.entries(ml.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : 'dm';
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (keyUser !== id) continue;
    if (guildId && keyGuild !== String(guildId)) continue;
    persons.push({ person, guildId: keyGuild === 'dm' ? null : keyGuild });
  }
  const haystack = [text, topic].filter(Boolean).join(' ');
  const isReturning = returning
    || gapMs >= EPISODIC_DEFAULTS.returningGapMs;
  const callerAsserted = !haystack && !isReturning;
  const due = [];
  for (const { person, guildId: personGuild } of persons) {
    person.episodic ??= [];
    const cooledDown = now - (person.lastEpisodicCallbackAt ?? 0)
      >= cooldownMs;
    for (const ev of person.episodic) {
      if (ev.status !== 'pending') continue;
      if (now < ev.askAfter || now > ev.windowEndsAt) continue;
      const relevant = haystack
        ? episodicMentioned(ev, haystack) : false;
      if (!relevant && !isReturning && !callerAsserted) continue;
      if (!relevant && !cooledDown) continue;
      const windowMs = Math.max(1, ev.windowEndsAt - ev.askAfter);
      const urgency = 1 - (ev.windowEndsAt - now) / windowMs;
      const score = (ev.importance ?? 1) + 0.5 * urgency
        + (relevant ? 0.5 : 0)
        + 0.1 * Math.log1p(Math.min(50, ev.refs ?? 1));
      due.push({
        eventId: ev.id, id: ev.id, kind: ev.kind, label: ev.label,
        line: episodicCallbackLine(ev, { now, rng }),
        reason: relevant && isReturning ? 'relevant+returning'
          : relevant ? 'relevant' : isReturning ? 'returning' : 'due',
        score: Number(score.toFixed(3)),
        eventAt: ev.eventAt, askAfter: ev.askAfter,
        windowEndsAt: ev.windowEndsAt,
        daysSinceEvent: Math.max(0, Math.round((now - ev.eventAt) / DAY)),
        guildId: personGuild, userId: id,
        _person: person, _event: ev
      });
    }
  }
  due.sort((a, b) => b.score - a.score || a.windowEndsAt - b.windowEndsAt);
  const picked = due.slice(0, Math.min(3, Math.max(1, limit)));
  for (const entry of picked) {
    if (commit) {
      entry._event.status = 'asked';
      entry._event.callbacks += 1;
      entry._event.lastCallbackAt = now;
      entry._person.lastEpisodicCallbackAt = now;
      // Share the take-callback cooldown: one memory callback at a
      // time, not a take AND an episodic ask in the same breath.
      entry._person.lastCallbackAt = now;
    }
    delete entry._person;
    delete entry._event;
  }
  return picked;
}

// Mark one episodic event asked (after its line was actually sent).
// Returns the event, or null when not found.
export function markEpisodicCallback(state, {
  guildId = null, userId, eventId, now = Date.now()
} = {}) {
  const ml = ensureMemoryLong(state);
  for (const [key, person] of Object.entries(ml.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : 'dm';
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (userId && keyUser !== String(userId)) continue;
    if (guildId && keyGuild !== String(guildId)) continue;
    const ev = (person.episodic ?? []).find((e) => e.id === eventId);
    if (!ev) continue;
    ev.status = 'asked';
    ev.callbacks += 1;
    ev.lastCallbackAt = now;
    person.lastEpisodicCallbackAt = now;
    person.lastCallbackAt = now;
    return ev;
  }
  return null;
}

// Close an episodic event out explicitly (outcome known to caller).
export function markEpisodicResolved(state, {
  guildId = null, userId, eventId, outcome = 'done', now = Date.now()
} = {}) {
  const ml = ensureMemoryLong(state);
  for (const [key, person] of Object.entries(ml.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : 'dm';
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (userId && keyUser !== String(userId)) continue;
    if (guildId && keyGuild !== String(guildId)) continue;
    const ev = (person.episodic ?? []).find((e) => e.id === eventId);
    if (!ev) continue;
    ev.status = outcome === 'cancelled' ? 'cancelled' : 'resolved';
    ev.outcome = ['positive', 'negative', 'done'].includes(outcome)
      ? outcome : null;
    ev.resolvedAt = now;
    ev.lastAt = now;
    return ev;
  }
  return null;
}

// --- relevance retrieval across layers --------------------------------
// Embeddings, evaluated and rejected for now: a local embedding
// model (transformers.js/ONNX) means a 20-100MB+ model download,
// native/WASM runtime weight and cold-start memory on Railway, and
// a paid embedding API breaks the owner's free-only rule. The
// corpus here is tiny (<= ~60 short docs per person: capped items +
// episodic + profile), so TF-IDF with stemming + a synonym map is
// deterministic, zero-dependency, instant, and — unlike embeddings —
// can explain itself (reasons/components below). Revisit only if
// the per-person corpus grows by orders of magnitude or a model can
// be bundled without hurting boot/memory.
//
// retrieveMemories(state, query, opts) ranks short + long +
// episodic (+ channel lore when channelId given) by:
//   score = 2.2*semantic(TF-IDF cosine) + 0.55*recency
//         + 0.45*frequency + 0.5*importance + 0.35*relationship
//         + 0.6*context + dueBoost (episodic due 0.8, upcoming 0.2)
// opts: { guildId, userId, now, limit=5, channelId, relationship,
//         contextTopics: string[]|string, layers: string[],
//         minScore=0 }
// With a non-empty query, docs with no semantic/context/due signal
// are excluded — retrieval never surfaces random memories. Empty
// query = "what matters about this person right now" (greeting /
// context building), ranked by the non-semantic components.
// -> [{ id, layer, kind, topic, detail, stance, score, reasons,
//       components: {semantic, recency, frequency, importance,
//       relationship, context, due}, refs, lastAt, eventAt?,
//       askAfter?, due?, guildId, userId }]
const RETRIEVAL_SYNONYMS = {
  tournament: 'competition', championship: 'competition',
  match: 'competition', test: 'exam', finals: 'exam', final: 'exam',
  midterm: 'exam', quiz: 'exam', vacation: 'trip', travel: 'trip',
  traveling: 'trip', flight: 'trip', bday: 'birthday',
  dropped: 'release', drops: 'release', launch: 'release',
  launched: 'release', interviewing: 'interview'
};
const stemToken = (w) => {
  let t = RETRIEVAL_SYNONYMS[w] ?? w;
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`;
  else if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith('es')) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith('s')) t = t.slice(0, -1);
  return RETRIEVAL_SYNONYMS[t] ?? t;
};
const retrievalTokens = (text) => String(text ?? '').toLowerCase()
  .replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
  .split(/[^a-z0-9']+/).map((t) => t.replace(/'/g, ''))
  .filter((t) => (t.length > 2 || /^\d+$/.test(t)) && !COMMON.has(t))
  .map(stemToken);

export function retrieveMemories(state, query = '', opts = {}) {
  const {
    guildId = null, userId = null, now = Date.now(), limit = 5,
    channelId = null, contextTopics = null, layers = null,
    minScore = 0
  } = opts;
  const wantLayer = (layer) => !layers || layers.includes(layer);
  const ml = ensureMemoryLong(state);
  const profile = userId
    ? (state?.peopleProfiles?.[String(userId)] ?? null) : null;
  const relationship = opts.relationship ?? profile?.relationship
    ?? 'neutral';
  const relWeight = { favorite: 1, fan: 0.75, neutral: 0.4, hater: 0.2 }
    [relationship] ?? 0.4;
  const familiarity = profile
    ? Math.min(1, Math.log1p(profile.interactions ?? 0) / Math.log1p(100))
    : 0.2;
  const relationshipScore = 0.6 * relWeight + 0.4 * familiarity;

  const contextText = Array.isArray(contextTopics)
    ? contextTopics.join(' ') : String(contextTopics ?? '');
  const rawChannel = channelId
    ? (state?.lore?.channels?.[String(channelId)] ?? null) : null;
  // A lore channel tagged with another guild contributes nothing.
  const channel = rawChannel && !(guildId && rawChannel.guildId
    && String(rawChannel.guildId) !== String(guildId))
    ? rawChannel : null;
  const channelTopicText = channel
    ? Object.keys(channel.topics ?? {}).join(' ') : '';
  const contextTokens = new Set(
    retrievalTokens(`${contextText} ${channelTopicText}`));

  const docs = [];
  const seenTopics = new Set();
  const addDoc = (doc) => {
    const dedupeKey = doc.topic.toLowerCase();
    if (seenTopics.has(dedupeKey)) return;
    seenTopics.add(dedupeKey);
    docs.push({ ...doc, tokens: retrievalTokens(doc.text) });
  };

  for (const [key, person] of Object.entries(ml.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : 'dm';
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (userId && keyUser !== String(userId)) continue;
    if (guildId && keyGuild !== String(guildId)) continue;
    const docGuild = keyGuild === 'dm' ? null : keyGuild;
    if (wantLayer('long')) {
      for (const item of person.items ?? []) {
        if (expired(item, now)) continue;
        if (item.kind === 'phrase' && item.refs < 2) continue;
        addDoc({
          id: item.id, layer: 'long', kind: item.kind, topic: item.topic,
          detail: item.detail ?? null, stance: item.stance ?? null,
          text: `${item.topic} ${item.detail ?? ''} ${item.kind}`,
          refs: item.refs ?? 1, lastAt: item.lastAt ?? now,
          importance: Math.min(1, ((item.strength ?? 1)
            * (0.6 + 0.4 * (item.uniq ?? 1))
            * (KIND_WEIGHT[item.kind] ?? 1)) / 1.4),
          halfLifeDays: MEMORY_LONG_LIMITS.halfLifeDays,
          guildId: docGuild, userId: keyUser
        });
      }
    }
    if (wantLayer('episodic')) {
      for (const ev of person.episodic ?? []) {
        if (['resolved', 'cancelled'].includes(ev.status)) continue;
        if (now > ev.windowEndsAt + 7 * DAY) continue;
        const due = ev.status === 'pending'
          && now >= ev.askAfter && now <= ev.windowEndsAt;
        addDoc({
          id: ev.id, layer: 'episodic', kind: ev.kind, topic: ev.label,
          detail: null, stance: null,
          text: `${ev.label} ${ev.kind}`,
          refs: ev.refs ?? 1, lastAt: ev.lastAt ?? ev.eventAt,
          importance: Math.min(1, (ev.importance ?? 1) / 1.6),
          halfLifeDays: 14, eventAt: ev.eventAt, askAfter: ev.askAfter,
          due, upcoming: ev.status === 'pending' && now < ev.askAfter,
          guildId: docGuild, userId: keyUser
        });
      }
    }
  }

  if (profile && wantLayer('short')) {
    // Short layer is guild-tagged in people-memory: with a guildId
    // entries learned in other guilds don't retrieve (legacy
    // untagged entries remain visible for back-compat).
    const tagged = (kind, topic) => {
      if (!guildId) return true;
      const ids = profile.guildTags?.[`${kind}:${topic}`] ?? [];
      return !ids.length || ids.includes(String(guildId));
    };
    const shortDocs = [
      ...(profile.likes ?? []).filter((t) => tagged('like', t))
        .map((topic) => ({ kind: 'like', topic, refs: 1 })),
      ...(profile.dislikes ?? []).filter((t) => tagged('dislike', t))
        .map((topic) => ({ kind: 'dislike', topic, refs: 1 })),
      ...(profile.bits ?? []).filter((t) => tagged('bit', t))
        .map((topic) => ({ kind: 'bit', topic, refs: 1 })),
      ...(profile.callbacks ?? [])
        .filter((c) => !guildId || !c.guildIds?.length
          || c.guildIds.includes(String(guildId)))
        .map((c) => ({
          kind: c.kind, topic: c.topic, refs: c.refs ?? 1, at: c.at
        }))
    ];
    for (const doc of shortDocs) {
      addDoc({
        id: `short:${doc.kind}:${doc.topic}`, layer: 'short',
        kind: doc.kind, topic: doc.topic, detail: null, stance: null,
        text: `${doc.topic} ${doc.kind}`, refs: doc.refs,
        lastAt: doc.at || profile.lastSeen || now,
        importance: doc.kind === 'bit' ? 0.8 : 0.6,
        halfLifeDays: 7, guildId, userId: String(userId)
      });
    }
  }

  if (channel && wantLayer('lore')) {
    for (const [topic, entry] of Object.entries(channel.topics ?? {})) {
      addDoc({
        id: `lore:topic:${topic}`, layer: 'lore', kind: 'topic', topic,
        detail: null, stance: null, text: topic,
        refs: entry.count ?? 1, lastAt: entry.lastAt ?? now,
        importance: 0.5, halfLifeDays: 14,
        guildId, userId: userId ? String(userId) : null
      });
    }
    for (const take of channel.takes ?? []) {
      if (userId && take.userId !== String(userId)) continue;
      const takeGuild = take.guildId ?? channel.guildId;
      if (guildId && takeGuild
        && String(takeGuild) !== String(guildId)) continue;
      addDoc({
        id: `lore:take:${take.userId}:${take.topic}`, layer: 'lore',
        kind: 'take', topic: take.topic, detail: take.detail ?? null,
        stance: take.stance ?? null,
        text: `${take.topic} ${take.detail ?? ''}`,
        refs: 1, lastAt: take.at ?? now, importance: 0.6,
        halfLifeDays: 14, guildId, userId: take.userId
      });
    }
    for (const joke of channel.jokes ?? []) {
      if (!joke.confirmed) continue;
      addDoc({
        id: `lore:joke:${joke.phrase}`, layer: 'lore', kind: 'joke',
        topic: joke.phrase, detail: null, stance: null, text: joke.phrase,
        refs: joke.count ?? 1, lastAt: joke.lastAt ?? now,
        importance: 0.7, halfLifeDays: 14,
        guildId, userId: userId ? String(userId) : null
      });
    }
  }
  if (!docs.length) return [];

  // TF-IDF over this small corpus (smoothed idf, sublinear tf).
  const df = new Map();
  for (const doc of docs) {
    for (const token of new Set(doc.tokens)) {
      df.set(token, (df.get(token) ?? 0) + 1);
    }
  }
  const idf = (token) => Math.log((docs.length + 1)
    / ((df.get(token) ?? 0) + 1)) + 1;
  const vector = (tokens) => {
    const counts = new Map();
    for (const token of tokens) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    const vec = new Map();
    let norm = 0;
    for (const [token, count] of counts) {
      const weight = (1 + Math.log(count)) * idf(token);
      vec.set(token, weight);
      norm += weight * weight;
    }
    return { vec, norm: Math.sqrt(norm) || 1 };
  };
  const queryTokens = retrievalTokens(
    typeof query === 'string' ? query : (query?.text ?? query?.topic ?? ''));
  const queryVec = vector(queryTokens);

  const results = [];
  for (const doc of docs) {
    const docVec = vector(doc.tokens);
    let dot = 0;
    const matched = [];
    for (const [token, weight] of queryVec.vec) {
      const docWeight = docVec.vec.get(token);
      if (docWeight) { dot += weight * docWeight; matched.push(token); }
    }
    const semantic = queryTokens.length
      ? dot / (queryVec.norm * docVec.norm) : 0;
    const ageDays = Math.max(0, (now - doc.lastAt) / DAY);
    let recency = 0.5 ** (ageDays / doc.halfLifeDays);
    if (doc.layer === 'episodic') {
      recency = doc.due ? 1
        : doc.upcoming
          ? Math.max(0.2, 1 - (doc.askAfter - now) / (21 * DAY))
          : 0.4;
    }
    const frequency = Math.min(1,
      Math.log1p(doc.refs) / Math.log1p(20));
    const contextOverlap = doc.tokens.length
      ? doc.tokens.filter((t) => contextTokens.has(t)).length
        / doc.tokens.length
      : 0;
    const context = Math.max(contextOverlap,
      channelId && doc.layer === 'lore' ? 0.5 : 0,
      guildId && doc.guildId === String(guildId) ? 0.2 : 0);
    const dueBoost = doc.due ? 0.8 : doc.upcoming ? 0.2 : 0;
    if (queryTokens.length && semantic <= 0.02 && context < 0.5
      && !doc.due) continue;
    const components = {
      semantic: Number(semantic.toFixed(3)),
      recency: Number(recency.toFixed(3)),
      frequency: Number(frequency.toFixed(3)),
      importance: Number(doc.importance.toFixed(3)),
      relationship: Number(relationshipScore.toFixed(3)),
      context: Number(context.toFixed(3)),
      due: dueBoost
    };
    const score = 2.2 * semantic + 0.55 * recency + 0.45 * frequency
      + 0.5 * doc.importance + 0.35 * relationshipScore
      + 0.6 * context + dueBoost;
    if (score < minScore) continue;
    const reasons = [];
    if (matched.length) reasons.push(`semantic:${matched.join(',')}`);
    if (doc.due) reasons.push('episodic-due');
    else if (doc.upcoming) reasons.push('upcoming-event');
    if (context >= 0.5) reasons.push('channel-context');
    if (recency >= 0.7 && doc.layer !== 'episodic') reasons.push('recent');
    if (doc.refs >= 3) reasons.push(`frequent x${doc.refs}`);
    if (doc.importance >= 0.7) reasons.push('important');
    if (relationship === 'favorite' || relationship === 'fan') {
      reasons.push(relationship);
    } else if (familiarity >= 0.6) reasons.push('regular');
    const { tokens, text, halfLifeDays, upcoming, ...rest } = doc;
    results.push({
      ...rest, score: Number(score.toFixed(3)), reasons, components
    });
  }
  results.sort((a, b) => b.score - a.score || b.lastAt - a.lastAt);
  return results.slice(0, Math.min(20, Math.max(1, limit)));
}

// One-liner for AI prompts / context: top takes + bits, no dossier.
export function memoryLongSnippet(state, {
  guildId = null, userId, now = Date.now()
} = {}) {
  const person = userId ? personMemory(state, guildId, userId) : null;
  if (!person?.items?.length && !person?.episodic?.length) return null;
  const top = [...(person.items ?? [])]
    .filter((item) => !expired(item, now)
      && (item.kind !== 'phrase' || item.refs >= 2))
    .sort((a, b) => memoryRelevance(b, now) - memoryRelevance(a, now))
    .slice(0, 3);
  const bits = top.map((item) => {
    if (item.kind === 'take' && item.detail) {
      return `said ${item.topic} was ${item.detail}`;
    }
    if (item.kind === 'take' && POSITIVE.has(item.stance)) return `defends ${item.topic}`;
    if (item.kind === 'take' && NEGATIVE.has(item.stance)) return `hates ${item.topic}`;
    if (item.kind === 'take') return `has a ${item.topic} take`;
    return `running bit: "${item.topic}"`;
  });
  // One episodic note max: due beats upcoming, never a dossier.
  const episodic = [...(person.episodic ?? [])]
    .filter((ev) => ev.status === 'pending' && now <= ev.windowEndsAt)
    .sort((a, b) => (now >= b.askAfter) - (now >= a.askAfter)
      || (b.importance ?? 1) - (a.importance ?? 1))[0];
  if (episodic) {
    bits.push(now >= episodic.askAfter
      ? `had a ${episodic.label} recently, outcome unknown`
      : `has a ${episodic.label} coming up`);
  }
  return bits.length ? bits.join('; ').slice(0, 240) : null;
}

// --- owner view + stats + privacy ---------------------------------------

export function formatMemoryForOwner(state, {
  guildId = null, userId, name = null, now = Date.now(), limit = 20
} = {}) {
  const person = userId ? personMemory(state, guildId, userId) : null;
  const who = name ?? person?.name ?? userId ?? 'unknown';
  if (!person?.items?.length && !person?.episodic?.length) {
    return `no long memory for ${who}`;
  }
  const items = [...(person.items ?? [])]
    .sort((a, b) => memoryRelevance(b, now) - memoryRelevance(a, now))
    .slice(0, Math.max(1, limit));
  const episodic = [...(person.episodic ?? [])]
    .sort((a, b) => a.eventAt - b.eventAt);
  const lines = [`long memory — ${who}: ${(person.items ?? []).length} item(s)`
    + (episodic.length ? ` + ${episodic.length} episodic event(s)` : '')];
  for (const item of items) {
    const ageDays = Math.max(0, Math.round((now - item.lastAt) / DAY));
    const detail = item.detail ? ` — "${item.detail}"` : '';
    const stance = item.stance ? ` (${item.stance})` : '';
    lines.push(`- ${item.kind}: ${item.topic}${detail}${stance}`
      + ` · refs x${item.refs} · ${ageDays}d old`
      + ` · relevance ${memoryRelevance(item, now).toFixed(2)}`
      + (item.callbacks ? ` · callbacks x${item.callbacks}` : ''));
  }
  for (const ev of episodic.slice(0, Math.max(1, limit))) {
    const whenDays = Math.round((ev.eventAt - now) / DAY);
    const when = whenDays > 0 ? `in ${whenDays}d`
      : whenDays < 0 ? `${-whenDays}d ago` : 'today';
    const due = ev.status === 'pending'
      && now >= ev.askAfter && now <= ev.windowEndsAt ? ' · DUE' : '';
    lines.push(`- episodic/${ev.kind}: ${ev.label} (${ev.status})`
      + ` · ${when}${due} · refs x${ev.refs}`);
  }
  return lines.join('\n').slice(0, 1900);
}

export function memoryLongStats(state, now = Date.now()) {
  const ml = ensureMemoryLong(state);
  const stats = {
    people: 0, items: 0, takes: 0, bits: 0, jokes: 0, phrases: 0,
    episodic: 0, episodicPending: 0, episodicDue: 0, oldestDays: 0
  };
  for (const person of Object.values(ml.people)) {
    if (!person.items?.length && !person.episodic?.length) continue;
    stats.people += 1;
    for (const ev of person.episodic ?? []) {
      stats.episodic += 1;
      if (ev.status === 'pending') {
        stats.episodicPending += 1;
        if (now >= ev.askAfter && now <= ev.windowEndsAt) {
          stats.episodicDue += 1;
        }
      }
    }
    for (const item of person.items ?? []) {
      stats.items += 1;
      stats[`${item.kind}s`] = (stats[`${item.kind}s`] ?? 0) + 1;
      stats.oldestDays = Math.max(
        stats.oldestDays, Math.round((now - item.lastAt) / DAY));
    }
  }
  return stats;
}

// Forget-me: wipe this person from the long-memory store, episodic
// events included (they live on the same person record). Guild-scoped
// when guildId is given; allGuilds (DM forget-me) wipes every guild
// + DM record. No guildId + no allGuilds also wipes everywhere
// (legacy behaviour, kept: forget-me errs on the side of forgetting).
export function forgetMemoryLongUser(state, {
  guildId = null, userId, allGuilds = false
} = {}) {
  const ml = ensureMemoryLong(state);
  const id = String(userId ?? '');
  const counts = { people: 0, items: 0, episodic: 0 };
  if (!id) return counts;
  for (const key of Object.keys(ml.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : null;
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (keyUser !== id) continue;
    if (!allGuilds && guildId && keyGuild !== String(guildId)) continue;
    counts.items += ml.people[key].items?.length ?? 0;
    counts.episodic += ml.people[key].episodic?.length ?? 0;
    delete ml.people[key];
    counts.people += 1;
  }
  return counts;
}
