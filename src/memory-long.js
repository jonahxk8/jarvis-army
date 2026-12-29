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
// State shape (serializable, migration-safe — ensureMemoryLong
// repairs/creates it on any container, old saves just gain the key):
//   state.memoryLong = {
//     v: 1, seq: 0,
//     people: { [`${guildId ?? 'dm'}:${userId}`]: {
//       name, updatedAt, lastCallbackAt,
//       items: [{ id, kind, key, topic, detail, stance, strength,
//                 refs, uniq, firstAt, lastAt, lastRefAt,
//                 lastCallbackAt, callbacks }]
//     } }
//   }
// kind: 'take' | 'bit' | 'joke' | 'phrase'. topic is the matchable
// subject (or the phrase itself for bit/joke/phrase); detail is the
// optional predicate ("free" from "i think ranked is free").

import { extractPreferences, isSensitive } from './social.js';
import { cleanTopic, detectStance, jokePhrase } from './lore.js';
import { containsSlur, isNonTopicWord } from './safety.js';

export const MEMORY_LONG_LIMITS = Object.freeze({
  people: 400,          // global cap on remembered people
  itemsPerPerson: 40,   // per-user cap
  itemsTotal: 6000,     // global cap across everyone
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
    const seen = new Set();
    person.items = (Array.isArray(person.items) ? person.items : [])
      .map(sanitizeItem)
      .filter((item) => item && !seen.has(item.key) && seen.add(item.key))
      .slice(-MEMORY_LONG_LIMITS.itemsPerPerson);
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

// Drop expired + over-cap items, lowest relevance first. Returns the
// number removed. Safe to call on a schedule or after recording.
export function pruneMemoryLong(state, now = Date.now()) {
  const ml = ensureMemoryLong(state);
  let removed = 0;
  const all = [];
  for (const [key, person] of Object.entries(ml.people)) {
    const before = person.items.length;
    person.items = person.items.filter((item) => !expired(item, now));
    removed += before - person.items.length;
    if (person.items.length > MEMORY_LONG_LIMITS.itemsPerPerson) {
      person.items.sort((a, b) =>
        memoryRelevance(b, now) - memoryRelevance(a, now));
      removed += person.items.length - MEMORY_LONG_LIMITS.itemsPerPerson;
      person.items.length = MEMORY_LONG_LIMITS.itemsPerPerson;
    }
    if (!person.items.length) { delete ml.people[key]; continue; }
    for (const item of person.items) all.push({ key, item });
  }
  if (all.length > MEMORY_LONG_LIMITS.itemsTotal) {
    all.sort((a, b) => memoryRelevance(a.item, now) - memoryRelevance(b.item, now));
    const drop = new Set(
      all.slice(0, all.length - MEMORY_LONG_LIMITS.itemsTotal)
        .map(({ item }) => item));
    for (const person of Object.values(ml.people)) {
      const before = person.items.length;
      person.items = person.items.filter((item) => !drop.has(item));
      removed += before - person.items.length;
    }
    for (const [key, person] of Object.entries(ml.people)) {
      if (!person.items.length) delete ml.people[key];
    }
  }
  const keys = Object.keys(ml.people);
  if (keys.length > MEMORY_LONG_LIMITS.people) {
    keys.sort((a, b) => (ml.people[a].updatedAt ?? 0) - (ml.people[b].updatedAt ?? 0));
    for (const key of keys.slice(0, keys.length - MEMORY_LONG_LIMITS.people)) {
      removed += ml.people[key].items.length;
      delete ml.people[key];
    }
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
  if (!userId) return { recorded: [], bumped: [], person: null };
  const mood = typeof sentiment === 'string' ? sentiment : sentiment?.mood;
  if (supportOnly || ['venting', 'sad', 'serious'].includes(mood)) {
    return { recorded: [], bumped: [], person: null, skipped: 'support' };
  }
  const ml = ensureMemoryLong(state);
  const key = memoryLongKey(guildId, userId);
  let person = ml.people[key];
  if (!person) {
    person = { name: name ?? null, updatedAt: at, lastCallbackAt: 0, items: [] };
    ml.people[key] = person;
  }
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
    // one half the server shares.
    let sharers = 0;
    for (const [otherKey, other] of Object.entries(ml.people)) {
      if (otherKey === key) continue;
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

  if (recorded.length || bumped.length) pruneMemoryLong(state, at);
  // prune may have evicted this person entirely if they were stalest
  // and over the people cap; hand back whatever survived.
  return { recorded, bumped, person: ml.people[key] ?? null };
}

// --- callbacks ----------------------------------------------------------
const POSITIVE = new Set(['love', 'like', 'positive']);
const NEGATIVE = new Set(['hate', 'negative']);

// Dry, short candidate lines for one item. Second person by default;
// pass a name to talk about them instead. All templates are corny-
// blocklist safe (asserted in test/memory-long.test.js).
export function callbackLinesFor(item, { name = null } = {}) {
  if (!item?.topic) return [];
  const topic = item.topic.slice(0, 40);
  const who = name ? String(name).slice(0, 32) : 'u';
  let lines;
  if (item.kind === 'take' && item.detail) {
    lines = [
      `last time ${who} said ${topic} was ${item.detail}`,
      `${topic} was ${item.detail} last time ${who} brought it up`,
      `${who} called ${topic} ${item.detail} btw, i remember`
    ];
  } else if (item.kind === 'take' && POSITIVE.has(item.stance)) {
    lines = [
      `last time ${who} defended ${topic}`,
      `${topic} again. ${who} loved that last time`,
      `${who} still think ${topic} is good?`
    ];
  } else if (item.kind === 'take' && NEGATIVE.has(item.stance)) {
    lines = [
      `last time ${who} said ${topic} was trash`,
      `${who} hated ${topic} last time, changed ur mind?`,
      `${topic}. ${who} had thoughts last time`
    ];
  } else if (item.kind === 'take') {
    lines = [
      `${who} had a whole ${topic} take last time`,
      `last time ${topic} came up ${who} had opinions`
    ];
  } else if (item.kind === 'bit') {
    lines = [
      `we are really doing "${topic}" again`,
      `"${topic}" again. classic ${who}`,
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
      `${who} and ur "${topic}" thing`,
      `"${topic}" — ${who} say that a lot`
    ];
  }
  return lines.filter((line) => line.length <= 90);
}

const GREETING = /^(hey+|hi+|hello|yo+|sup|whats up|what's up|gm|gn|good (morning|night|evening)|morning|evening|hiya|howdy)\b([\s!.]+(whats up|what's up|sup|everyone|everybody|chat|guys|all|yall|y'all))*[\s!.]*$/i;
const FACT_QUESTION = /^(what|who|when|where|why|how|which)\b/i;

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
    const match = lowered.includes(item.topic)
      ? 1 : overlap / topicTokens.length;
    if (match < 0.5) continue;                            // topic hasn't returned
    const score = memoryRelevance(item, now) * match;
    if (!best || score > best.score) best = { item, score };
  }
  if (!best) return no('no-match');
  if (rng() >= probability) return no('roll');

  const line = pick(rng, callbackLinesFor(best.item));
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
    ageDays: Math.max(1, Math.round((now - best.item.lastAt) / DAY)),
    reason: 'callback'
  };
}

export const memoryCallback = (state, opts = {}) =>
  memoryCallbackDecision(state, opts).line;

// One-liner for AI prompts / context: top takes + bits, no dossier.
export function memoryLongSnippet(state, {
  guildId = null, userId, now = Date.now()
} = {}) {
  const person = userId ? personMemory(state, guildId, userId) : null;
  if (!person?.items?.length) return null;
  const top = [...person.items]
    .filter((item) => !expired(item, now)
      && (item.kind !== 'phrase' || item.refs >= 2))
    .sort((a, b) => memoryRelevance(b, now) - memoryRelevance(a, now))
    .slice(0, 3);
  if (!top.length) return null;
  const bits = top.map((item) => {
    if (item.kind === 'take' && item.detail) {
      return `said ${item.topic} was ${item.detail}`;
    }
    if (item.kind === 'take' && POSITIVE.has(item.stance)) return `defends ${item.topic}`;
    if (item.kind === 'take' && NEGATIVE.has(item.stance)) return `hates ${item.topic}`;
    if (item.kind === 'take') return `has a ${item.topic} take`;
    return `running bit: "${item.topic}"`;
  });
  return bits.join('; ').slice(0, 240);
}

// --- owner view + stats + privacy ---------------------------------------

export function formatMemoryForOwner(state, {
  guildId = null, userId, name = null, now = Date.now(), limit = 20
} = {}) {
  const person = userId ? personMemory(state, guildId, userId) : null;
  const who = name ?? person?.name ?? userId ?? 'unknown';
  if (!person?.items?.length) return `no long memory for ${who}`;
  const items = [...person.items]
    .sort((a, b) => memoryRelevance(b, now) - memoryRelevance(a, now))
    .slice(0, Math.max(1, limit));
  const lines = [`long memory — ${who}: ${person.items.length} item(s)`];
  for (const item of items) {
    const ageDays = Math.max(0, Math.round((now - item.lastAt) / DAY));
    const detail = item.detail ? ` — "${item.detail}"` : '';
    const stance = item.stance ? ` (${item.stance})` : '';
    lines.push(`- ${item.kind}: ${item.topic}${detail}${stance}`
      + ` · refs x${item.refs} · ${ageDays}d old`
      + ` · relevance ${memoryRelevance(item, now).toFixed(2)}`
      + (item.callbacks ? ` · callbacks x${item.callbacks}` : ''));
  }
  return lines.join('\n').slice(0, 1900);
}

export function memoryLongStats(state, now = Date.now()) {
  const ml = ensureMemoryLong(state);
  const stats = {
    people: 0, items: 0, takes: 0, bits: 0, jokes: 0, phrases: 0,
    oldestDays: 0
  };
  for (const person of Object.values(ml.people)) {
    if (!person.items.length) continue;
    stats.people += 1;
    for (const item of person.items) {
      stats.items += 1;
      stats[`${item.kind}s`] = (stats[`${item.kind}s`] ?? 0) + 1;
      stats.oldestDays = Math.max(
        stats.oldestDays, Math.round((now - item.lastAt) / DAY));
    }
  }
  return stats;
}

// Forget-me: wipe this person from the long-memory store. Guild-scoped
// by default; allGuilds (DM forget-me) wipes every guild + DM record.
export function forgetMemoryLongUser(state, {
  guildId = null, userId, allGuilds = false
} = {}) {
  const ml = ensureMemoryLong(state);
  const id = String(userId ?? '');
  const counts = { people: 0, items: 0 };
  if (!id) return counts;
  for (const key of Object.keys(ml.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : null;
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (keyUser !== id) continue;
    if (!allGuilds && guildId && keyGuild !== String(guildId)) continue;
    counts.items += ml.people[key].items.length;
    delete ml.people[key];
    counts.people += 1;
  }
  return counts;
}
