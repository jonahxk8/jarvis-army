// Advanced social layer — pure logic on plain state objects, no
// discord.js, no I/O, no AI. The parent persists `state` in
// state.json and wires chat/commands/panel around these functions.
//
// Systems: personality drift from experience, a bot-to-bot
// relationship graph, per-bot familiarity with people, server slang
// learning (candidates only — a human approves before adoption),
// a decaying emotional state machine, deterministic daily goals,
// and compressed per-channel memory. Everything is bounded so
// state.json cannot grow without limit, and rng/clock are
// injectable everywhere they matter so tests are deterministic.
//
// Voice rule for every generated line: dry, short, lowercase-ish, a
// little mean, understated. No hype, no forced meme-speak, no
// brainrot/outdated slang used sincerely, no brand-account energy.
// If a line sounds like it wants to be liked, cut it.

import { clamp, hashSeed, seededRng } from './util.js';

import { isNonTopicWord, isSlurWord } from './safety.js';
import { punchlineFingerprint } from './personality.js';

export const ADVANCED_LIMITS = Object.freeze({
  driftBots: 200,
  driftTrait: 0.25, // max |offset| per personality trait
  driftNiches: 12,
  relationships: 500,
  familiarity: 2000,
  familiarityTopics: 5,
  slangCandidates: 200,
  slangApproved: 100,
  slangRejected: 200,
  slangSpeakers: 25,
  moods: 200,
  dailyGoals: 200,
  channelMemories: 200,
  channelTopics: 30,
  channelJokes: 20,
  channelEvents: 20,
  relationshipJokes: 5,
  relationshipInterests: 5,
  relationshipCount: 10000,
  punchlinesPerBot: 20,
  punchlineBots: 200
});

const DAY_MS = 24 * 60 * 60_000;
const round4 = (n) => Math.round(n * 10000) / 10000;
const finite = (n, fallback = 0) => (Number.isFinite(Number(n)) ? Number(n) : fallback);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const idOf = (bot) => String(bot?.id ?? bot?.label ?? bot ?? '');
const nowOf = (opts = {}) => finite(opts.now ?? opts.at, Date.now());

// Short, storage-safe text: no pings, no links, no newlines.
function cleanText(raw, max = 120) {
  return String(raw ?? '')
    .replace(/<[@#][!&]?\d+>/g, ' ')
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/@(everyone|here)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const SENSITIVE = /\b(password|passwd|ssn|social security|credit card|bank account|routing number|home address|phone number|diagnosed|medication|prescription)\b|[\w.+-]+@[\w-]+\.[\w.]+|\b\d{3}[- ]\d{3}[- ]\d{4}\b/i;
const isSensitiveText = (text) => SENSITIVE.test(String(text ?? ''));

// Prune an object map to `max` entries, evicting by `score` ascending
// (weakest/oldest first). Returns how many were removed.
function pruneObject(obj, max, score) {
  const keys = Object.keys(obj);
  if (keys.length <= max) return 0;
  keys.sort((a, b) => score(obj[a], a) - score(obj[b], b));
  let removed = 0;
  for (const key of keys.slice(0, keys.length - max)) { delete obj[key]; removed++; }
  return removed;
}

// Fair-share prune for guild-keyed maps: evict weakest entries
// from whichever guild bucket holds the most, so one busy guild
// never evicts another guild's records at the global cap.
function pruneByGuild(obj, max, guildOf, score) {
  while (Object.keys(obj).length > max) {
    const counts = new Map();
    for (const entry of Object.values(obj)) {
      const g = guildOf(entry) ?? 'untagged';
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    const victim = Object.keys(obj)
      .filter((k) => (guildOf(obj[k]) ?? 'untagged') === biggest)
      .sort((a, b) => score(obj[a], a) - score(obj[b], b))[0];
    delete obj[victim];
  }
}

const pruneFamiliarity = (state) => pruneByGuild(
  state.familiarity, ADVANCED_LIMITS.familiarity,
  (e) => e?.guildId ?? 'dm', (e) => finite(e?.lastAt));

// Light per-call setup: make sure the slices exist with the right
// container shapes. Full repair/pruning is ensureAdvancedState's
// job (parent calls it at load); functions normalize only the
// entry they touch, so per-message calls stay cheap at full bounds.
function ensureSlices(state) {
  if (!isObj(state)) throw new TypeError('advanced state must be a plain object');
  for (const slice of ['personalityDrift', 'relationships', 'familiarity',
    'moods', 'dailyGoals', 'channelMemory', 'punchlines']) {
    if (!isObj(state[slice])) state[slice] = {};
  }
  const slang = state.slang;
  if (!isObj(slang) || !isObj(slang.candidates)
    || !isObj(slang.approvedGuilds) || !isObj(slang.rejectedGuilds)
    || !Array.isArray(slang.approved) || !Array.isArray(slang.rejected)
    || slang.approved.some((x) => typeof x !== 'string')
    || slang.rejected.some((x) => typeof x !== 'string')) {
    state.slang = normalizeSlang(slang);
  }
  return state;
}

// ---------------------------------------------------------------------
// 1. Personality evolution (drift)
// ---------------------------------------------------------------------

export const DRIFT_TRAITS = Object.freeze(
  ['mean', 'slang', 'profanity', 'energy', 'emoji', 'opinion']);

// Per-experience trait nudges. Small on purpose: personality should
// move over days of chat, not one argument. Signs are the point —
// roasted bots get meaner/defensive, chill rooms cool a bot down.
const EXPERIENCE_EFFECTS = {
  roasted: { mean: 0.012, profanity: 0.006, energy: 0.004, opinion: 0.004 },
  insulted: { mean: 0.009, profanity: 0.005, energy: 0.002 },
  chillChat: { mean: -0.01, energy: -0.008, profanity: -0.004, emoji: 0.002 },
  chaoticChat: { energy: 0.012, slang: 0.008, emoji: 0.006, profanity: 0.004, mean: 0.003 },
  nicheExposure: { opinion: 0.008, slang: 0.004, energy: 0.003 },
  packWin: { mean: 0.01, energy: 0.008, opinion: 0.006, slang: 0.004 },
  packLoss: { mean: 0.008, energy: -0.006, opinion: -0.004 },
  debateWin: { opinion: 0.012, mean: 0.004, energy: 0.006 },
  debateLoss: { mean: 0.006, energy: -0.004, opinion: -0.003 },
  complimented: { mean: -0.008, energy: 0.006, emoji: 0.004 },
  ignored: { energy: -0.008, mean: 0.004, opinion: -0.003, emoji: -0.002 }
};
const EXPERIENCE_ALIASES = {
  roast: 'roasted', insult: 'insulted', chill: 'chillChat',
  chaotic: 'chaoticChat', niche: 'nicheExposure',
  compliment: 'complimented', packwin: 'packWin', packloss: 'packLoss'
};
export const EXPERIENCE_KINDS = Object.freeze(Object.keys(EXPERIENCE_EFFECTS));

function emptyDrift(at = 0) {
  return {
    mean: 0, slang: 0, profanity: 0, energy: 0, emoji: 0, opinion: 0,
    nicheWeights: {}, counts: {}, updatedAt: at
  };
}

function normalizeDrift(entry, at = 0) {
  const drift = emptyDrift(finite(entry?.updatedAt, at));
  if (!isObj(entry)) return drift;
  for (const trait of DRIFT_TRAITS) {
    drift[trait] = round4(clamp(finite(entry[trait]), -ADVANCED_LIMITS.driftTrait, ADVANCED_LIMITS.driftTrait));
  }
  if (isObj(entry.nicheWeights)) {
    for (const [niche, weight] of Object.entries(entry.nicheWeights)) {
      const key = cleanText(niche, 40).toLowerCase();
      if (key) drift.nicheWeights[key] = round4(clamp(finite(weight), 0, 1));
    }
    pruneObject(drift.nicheWeights, ADVANCED_LIMITS.driftNiches, (w) => w);
  }
  if (isObj(entry.counts)) {
    for (const kind of EXPERIENCE_KINDS) {
      const n = Math.trunc(finite(entry.counts[kind]));
      if (n > 0) drift.counts[kind] = n;
    }
  }
  return drift;
}

// Offsets to merge into bot.personality.drift. Zeros for unknown bots.
export function driftFor(state, botId) {
  ensureSlices(state);
  const entry = state.personalityDrift[idOf(botId)];
  const out = { nicheWeights: { ...(isObj(entry?.nicheWeights) ? entry.nicheWeights : {}) } };
  for (const trait of DRIFT_TRAITS) out[trait] = entry?.[trait] ?? 0;
  return out;
}

// Merge drift offsets onto base 0..1 personality traits.
export function applyDrift(base = {}, drift = {}) {
  const out = { ...(isObj(base) ? base : {}) };
  for (const trait of DRIFT_TRAITS) {
    if (out[trait] !== undefined || drift[trait]) {
      out[trait] = round4(clamp(finite(out[trait], 0.5) + finite(drift[trait]), 0, 1));
    }
  }
  if (isObj(drift.nicheWeights) && Object.keys(drift.nicheWeights).length) {
    out.nicheWeights = { ...(isObj(out.nicheWeights) ? out.nicheWeights : {}) };
    for (const [niche, weight] of Object.entries(drift.nicheWeights)) {
      out.nicheWeights[niche] = round4(clamp(finite(out.nicheWeights[niche]) + finite(weight), 0, 1));
    }
  }
  return out;
}

// Record one experience. Steps shrink as the same kind repeats
// (diminishing) and as a trait nears its ±0.25 bound (headroom), so
// drift asymptotes instead of slamming into the cap.
// opts: { niche|topic, weight (0..3), at|now }
export function recordExperience(state, botId, kind, opts = {}) {
  ensureSlices(state);
  const id = idOf(botId);
  const canonical = EXPERIENCE_EFFECTS[kind] ? kind : EXPERIENCE_ALIASES[kind];
  if (!id || !canonical) return driftFor(state, id);
  const at = nowOf(opts);
  const entry = normalizeDrift(state.personalityDrift[id], at);
  const seen = entry.counts[canonical] ?? 0;
  const weight = clamp(finite(opts.weight, 1), 0, 3);
  const diminishing = weight / (1 + seen * 0.15);
  for (const [trait, delta] of Object.entries(EXPERIENCE_EFFECTS[canonical])) {
    const current = entry[trait];
    const headroom = Math.sign(delta) === Math.sign(current)
      ? Math.max(0.12, 1 - Math.abs(current) / ADVANCED_LIMITS.driftTrait)
      : 1;
    entry[trait] = round4(clamp(
      current + delta * diminishing * headroom,
      -ADVANCED_LIMITS.driftTrait, ADVANCED_LIMITS.driftTrait));
  }
  const niche = cleanText(opts.niche ?? opts.topic ?? '', 40).toLowerCase();
  if (canonical === 'nicheExposure' && niche) {
    const current = finite(entry.nicheWeights[niche]);
    entry.nicheWeights[niche] = round4(clamp(
      current + 0.03 * diminishing * Math.max(0.1, 1 - current), 0, 1));
    pruneObject(entry.nicheWeights, ADVANCED_LIMITS.driftNiches, (w) => w);
  }
  entry.counts[canonical] = seen + 1;
  entry.updatedAt = at;
  state.personalityDrift[id] = entry;
  pruneObject(state.personalityDrift, ADVANCED_LIMITS.driftBots,
    (e) => finite(e?.updatedAt));
  return { ...driftFor(state, id), counts: { ...entry.counts }, updatedAt: at };
}

// Drift relaxes back toward the bot's base personality, very slowly
// (default half-life 14 days). Returns how many bots decayed.
export function driftDecay(state, now = Date.now(), { halfLifeDays = 14 } = {}) {
  ensureSlices(state);
  const at = finite(now, Date.now());
  let changed = 0;
  for (const [id, raw] of Object.entries(state.personalityDrift)) {
    const entry = normalizeDrift(raw);
    state.personalityDrift[id] = entry;
    const elapsedDays = (at - finite(entry.updatedAt, at)) / DAY_MS;
    if (elapsedDays <= 0) continue;
    const factor = Math.pow(0.5, elapsedDays / Math.max(1, halfLifeDays));
    for (const trait of DRIFT_TRAITS) entry[trait] = round4(entry[trait] * factor);
    for (const niche of Object.keys(entry.nicheWeights)) {
      entry.nicheWeights[niche] = round4(entry.nicheWeights[niche] * factor);
      if (entry.nicheWeights[niche] < 0.005) delete entry.nicheWeights[niche];
    }
    entry.updatedAt = at;
    changed++;
  }
  return changed;
}

// ---------------------------------------------------------------------
// 2. Bot-to-bot relationship graph
// ---------------------------------------------------------------------

const RELATIONSHIP_EFFECTS = {
  sided: { affinity: 0.06, rivalry: -0.02 },
  agreed: { affinity: 0.04, rivalry: -0.015 },
  roasted: { affinity: -0.05, rivalry: 0.07 },
  cookedBy: { affinity: -0.04, rivalry: 0.08 },
  debateVs: { affinity: -0.02, rivalry: 0.05 },
  packTogether: { affinity: 0.05, rivalry: -0.01 },
  banter: { affinity: 0.015, rivalry: 0.02 },
  defended: { affinity: 0.08, rivalry: -0.03 },
  insideJoke: { affinity: 0.05, rivalry: 0.01 },
  laughedTogether: { affinity: 0.05, rivalry: -0.01 },
  sharedExperience: { affinity: 0.04, rivalry: 0 },
  disagreed: { affinity: -0.02, rivalry: 0.04 }
};
const RELATIONSHIP_ALIASES = {
  side: 'sided', agree: 'agreed', roast: 'roasted', cooked: 'cookedBy',
  debate: 'debateVs', pack: 'packTogether', defend: 'defended',
  insidejoke: 'insideJoke', 'inside-joke': 'insideJoke',
  laughed: 'laughedTogether', 'laughed-together': 'laughedTogether',
  sharedexperience: 'sharedExperience', 'shared-experience': 'sharedExperience',
  disagree: 'disagreed'
};
export const RELATIONSHIP_KINDS = Object.freeze(Object.keys(RELATIONSHIP_EFFECTS));

export const relationshipKey = (aId, bId) =>
  [idOf(aId), idOf(bId)].sort().join('|');

function normalizeRelationship(entry) {
  const out = {
    affinity: round4(clamp(finite(entry?.affinity), -1, 1)),
    rivalry: round4(clamp(finite(entry?.rivalry), 0, 1)),
    interactions: Math.max(0, Math.trunc(finite(entry?.interactions))),
    lastAt: finite(entry?.lastAt),
    counts: {},
    insideJokes: []
  };
  if (Array.isArray(entry?.insideJokes)) {
    for (const joke of entry.insideJokes) {
      const value = cleanText(joke?.value ?? joke, 60).toLowerCase();
      if (!value || isSensitiveText(value) || isSlurWord(value)) continue;
      out.insideJokes.push({
        value,
        count: Math.min(ADVANCED_LIMITS.relationshipCount,
          Math.max(1, Math.trunc(finite(joke?.count, 1)))),
        lastAt: finite(joke?.lastAt, out.lastAt)
      });
    }
    out.insideJokes = out.insideJokes.slice(0, ADVANCED_LIMITS.relationshipJokes);
  }
  if (isObj(entry?.counts)) {
    for (const kind of RELATIONSHIP_KINDS) {
      const n = Math.trunc(finite(entry.counts[kind]));
      if (n > 0) out.counts[kind] = n;
    }
  }
  return out;
}

const relationshipStrength = (e) =>
  Math.abs(finite(e?.affinity)) + finite(e?.rivalry)
  + Math.min(20, finite(e?.interactions)) / 100 + finite(e?.lastAt) / 1e15;

function pruneRelationships(state) {
  pruneObject(state.relationships, ADVANCED_LIMITS.relationships, relationshipStrength);
}

// kind is from aId's perspective (a roasted b / a was cookedBy b /
// a defended b); the stored pair is symmetric either way.
export function recordBotInteraction(state, aId, bId, kind, opts = {}) {
  ensureSlices(state);
  const a = idOf(aId);
  const b = idOf(bId);
  const canonical = RELATIONSHIP_EFFECTS[kind] ? kind : RELATIONSHIP_ALIASES[kind];
  if (!a || !b || a === b || !canonical) return relationshipBetween(state, a, b);
  const at = typeof opts === 'number' ? opts : nowOf(opts);
  const weight = typeof opts === 'number' ? 1 : clamp(finite(opts.weight, 1), 0, 3);
  const key = relationshipKey(a, b);
  const entry = normalizeRelationship(state.relationships[key]);
  const diminishing = weight / (1 + entry.interactions * 0.05);
  const effect = RELATIONSHIP_EFFECTS[canonical];
  const affHeadroom = Math.sign(effect.affinity) === Math.sign(entry.affinity)
    ? Math.max(0.12, 1 - Math.abs(entry.affinity)) : 1;
  entry.affinity = round4(clamp(
    entry.affinity + effect.affinity * diminishing * affHeadroom, -1, 1));
  entry.rivalry = round4(clamp(
    entry.rivalry + effect.rivalry * diminishing
      * (effect.rivalry > 0 ? Math.max(0.12, 1 - entry.rivalry) : 1), 0, 1));
  entry.interactions++;
  entry.counts[canonical] = (entry.counts[canonical] ?? 0) + 1;
  entry.lastAt = at;
  const joke = typeof opts === 'object' ? cleanText(opts.joke ?? '', 60).toLowerCase() : '';
  if (joke && !isSensitiveText(joke) && !isSlurWord(joke)) {
    const found = entry.insideJokes.find((j) => j.value === joke);
    if (found) { found.count++; found.lastAt = at; }
    else entry.insideJokes.push({ value: joke, count: 1, lastAt: at });
    entry.insideJokes.sort((x, y) => y.count - x.count || y.lastAt - x.lastAt);
    entry.insideJokes.length = Math.min(
      entry.insideJokes.length, ADVANCED_LIMITS.relationshipJokes);
  }
  state.relationships[key] = entry;
  pruneRelationships(state);
  return { key, ...entry, counts: { ...entry.counts },
    insideJokes: entry.insideJokes.map((j) => ({ ...j })) };
}

export function relationshipBetween(state, aId, bId) {
  ensureSlices(state);
  const a = idOf(aId);
  const b = idOf(bId);
  const entry = a && b && a !== b ? state.relationships[relationshipKey(a, b)] : null;
  const base = entry ? normalizeRelationship(entry) : normalizeRelationship(null);
  return { key: relationshipKey(a, b), ...base, counts: { ...base.counts },
    insideJokes: base.insideJokes.map((j) => ({ ...j })) };
}

export const affinityBetween = (state, aId, bId) =>
  relationshipBetween(state, aId, bId).affinity;
export const rivalryBetween = (state, aId, bId) =>
  relationshipBetween(state, aId, bId).rivalry;

// Top rivals and allies for one bot. Third arg: a limit number, an
// array of bot ids/records to restrict to (records are echoed back
// as `record`), or { limit, records }.
export function rivalsOf(state, botId, recordsOrLimit = 5) {
  ensureSlices(state);
  const id = idOf(botId);
  let limit = 5;
  let records = null;
  if (typeof recordsOrLimit === 'number') limit = recordsOrLimit;
  else if (Array.isArray(recordsOrLimit)) records = recordsOrLimit;
  else if (isObj(recordsOrLimit)) {
    limit = finite(recordsOrLimit.limit, 5);
    records = recordsOrLimit.records ?? null;
  }
  const allowed = records
    ? new Map(records.map((r) => [idOf(r), r]).filter(([k]) => k && k !== id))
    : null;
  const rows = [];
  for (const [key, entry] of Object.entries(state.relationships)) {
    const [a, b] = key.split('|');
    const other = a === id ? b : b === id ? a : null;
    if (!other || (allowed && !allowed.has(other))) continue;
    rows.push({
      botId: other, affinity: finite(entry?.affinity), rivalry: finite(entry?.rivalry),
      interactions: finite(entry?.interactions), lastAt: finite(entry?.lastAt),
      insideJokes: (entry?.insideJokes ?? []).map((j) => j.value ?? j),
      ...(allowed && isObj(allowed.get(other)) ? { record: allowed.get(other) } : {})
    });
  }
  const rivals = rows
    .filter((r) => r.rivalry > 0.05 || r.affinity < -0.05)
    .sort((x, y) => (y.rivalry - y.affinity) - (x.rivalry - x.affinity))
    .slice(0, Math.max(0, limit));
  const allies = rows
    .filter((r) => r.affinity > 0.05)
    .sort((x, y) => y.affinity - x.affinity)
    .slice(0, Math.max(0, limit));
  return { rivals, allies };
}

export const alliesOf = (state, botId, recordsOrLimit) =>
  rivalsOf(state, botId, recordsOrLimit).allies;

// Weighted pick biased hard toward rivals, away from allies.
// Candidates may be ids or bot records; the chosen element is
// returned as passed. Null when there is nobody to roast.
export function pickRoastTarget(state, botId, candidateIds = [], rng = Math.random) {
  ensureSlices(state);
  const id = idOf(botId);
  const seen = new Set();
  const candidates = [];
  for (const candidate of candidateIds ?? []) {
    const cid = idOf(candidate);
    if (!cid || cid === id || seen.has(cid)) continue;
    seen.add(cid);
    const { affinity, rivalry } = relationshipBetween(state, id, cid);
    const weight = Math.max(0.1,
      1 + rivalry * 4 + Math.max(0, -affinity) * 3 - Math.max(0, affinity) * 0.7);
    candidates.push({ candidate, weight });
  }
  if (!candidates.length) return null;
  let roll = clamp(finite(rng(), 0), 0, 0.999999)
    * candidates.reduce((sum, c) => sum + c.weight, 0);
  for (const { candidate, weight } of candidates) {
    roll -= weight;
    if (roll < 0) return candidate;
  }
  return candidates[candidates.length - 1].candidate;
}

// Chance defenderId jumps in for targetId: allies defend, rivals
// watch. Strangers still occasionally pile on (base 0.1).
export function defendChance(state, defenderId, targetId) {
  const { affinity, rivalry } = relationshipBetween(state, defenderId, targetId);
  return round4(clamp(
    0.1 + Math.max(0, affinity) * 0.65 + Math.min(0, affinity) * 0.2 - rivalry * 0.3,
    0.02, 0.9));
}

// Greedy VC join order: start from the first bot, then repeatedly
// add whoever gets along best with the last one placed, so allies
// end up adjacent-ish and rivals get spaced out.
export function vcOrder(state, botIds = []) {
  ensureSlices(state);
  const seen = new Set();
  const pool = [];
  for (const bot of botIds ?? []) {
    const id = idOf(bot);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    pool.push(bot);
  }
  if (pool.length <= 1) return pool;
  const ordered = [pool.shift()];
  while (pool.length) {
    const last = idOf(ordered[ordered.length - 1]);
    let bestIndex = 0;
    let bestScore = -Infinity;
    pool.forEach((bot, index) => {
      const { affinity, rivalry } = relationshipBetween(state, last, idOf(bot));
      const score = affinity - rivalry * 0.8;
      if (score > bestScore) { bestScore = score; bestIndex = index; }
    });
    ordered.push(pool.splice(bestIndex, 1)[0]);
  }
  return ordered;
}

// ---------------------------------------------------------------------
// 3. Per-person familiarity (per bot: each bot knows people its own way)
// ---------------------------------------------------------------------

export const FAMILIARITY_LEVELS = Object.freeze(['stranger', 'regular', 'close']);

export const familiarityKey = (botId, guildId, userId) =>
  `${idOf(botId)}:${guildId ?? 'dm'}:${userId ?? ''}`;

// Relationship dimensions beyond count, stored inside the
// familiarity entry so forget-me (which deletes familiarity rows)
// wipes them with everything else. All counters/list sizes bounded.
function normalizeRel(entry) {
  const rel = {
    positive: 0, disagreements: 0, sharedExperiences: 0,
    humorHits: 0, humorMisses: 0, defended: 0, boundaryCrossed: 0,
    activeDays: 0, lastDay: '', runningJokes: [], sharedInterests: []
  };
  if (!isObj(entry)) return rel;
  for (const key of ['positive', 'disagreements', 'sharedExperiences',
    'humorHits', 'humorMisses', 'defended', 'boundaryCrossed', 'activeDays']) {
    rel[key] = round4(Math.min(ADVANCED_LIMITS.relationshipCount,
      Math.max(0, finite(entry[key]))));
  }
  rel.lastDay = cleanText(entry.lastDay ?? '', 16);
  const list = (raw, cap) => {
    const out = [];
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
      const value = cleanText(item?.value ?? item, 60).toLowerCase();
      if (!value || isSensitiveText(value) || isSlurWord(value)) continue;
      out.push({
        value,
        count: Math.min(ADVANCED_LIMITS.relationshipCount,
          Math.max(1, Math.trunc(finite(item?.count, 1)))),
        lastAt: finite(item?.lastAt)
      });
      if (out.length >= cap) break;
    }
    return out;
  };
  rel.runningJokes = list(entry.runningJokes, ADVANCED_LIMITS.relationshipJokes);
  rel.sharedInterests = list(entry.sharedInterests, ADVANCED_LIMITS.relationshipInterests);
  return rel;
}

function normalizeFamiliarity(entry) {
  const out = {
    botId: String(entry?.botId ?? ''),
    guildId: entry?.guildId ?? 'dm',
    userId: String(entry?.userId ?? ''),
    name: cleanText(entry?.name ?? 'someone', 32) || 'someone',
    count: Math.max(0, Math.trunc(finite(entry?.count))),
    firstAt: finite(entry?.firstAt),
    lastAt: finite(entry?.lastAt),
    lastTopics: [],
    sentiment: round4(clamp(finite(entry?.sentiment), -1, 1)),
    sentimentAt: finite(entry?.sentimentAt),
    sentimentCounts: {},
    rel: normalizeRel(entry?.rel)
  };
  if (Array.isArray(entry?.lastTopics)) {
    for (const topic of entry.lastTopics) {
      const value = cleanText(isObj(topic) ? topic.topic : topic, 40).toLowerCase();
      if (!value) continue;
      out.lastTopics.push({
        topic: value,
        count: Math.max(1, Math.trunc(finite(topic?.count, 1))),
        lastAt: finite(topic?.lastAt, out.lastAt)
      });
    }
    out.lastTopics = out.lastTopics.slice(0, ADVANCED_LIMITS.familiarityTopics);
  }
  if (isObj(entry?.sentimentCounts)) {
    for (const kind of ['insult', 'compliment', 'packSurvived']) {
      const n = Math.trunc(finite(entry.sentimentCounts[kind]));
      if (n > 0) out.sentimentCounts[kind] = n;
    }
  }
  return out;
}

// Count builds familiarity, absence erodes it: a close friend gone
// a month reads as a regular until they hang around again.
export function familiarityScore(entry, now = Date.now()) {
  if (!entry) return 0;
  const base = 1 - Math.exp(-Math.max(0, finite(entry.count)) / 18);
  const daysSince = Math.max(0, (finite(now, Date.now()) - finite(entry.lastAt)) / DAY_MS);
  const recency = daysSince <= 2 ? 1 : daysSince <= 7 ? 0.92 : daysSince <= 30 ? 0.8 : 0.65;
  return round4(base * recency);
}

export function familiarityLevel(entry, now = Date.now()) {
  if (!entry) return 'stranger';
  const score = familiarityScore(entry, now);
  if (entry.count >= 25 && score >= 0.62) return 'close';
  if (entry.count >= 5 && score >= 0.18) return 'regular';
  return 'stranger';
}

// How a bot should talk to someone at each level (multipliers the
// parent folds into casual/teasing/politeness rolls).
export function toneForFamiliarity(levelOrFam) {
  const level = isObj(levelOrFam) ? levelOrFam.level : levelOrFam;
  if (level === 'close') return { casual: 1, teasing: 1, polite: 0.3 };
  if (level === 'regular') return { casual: 0.75, teasing: 0.65, polite: 0.55 };
  return { casual: 0.35, teasing: 0.25, polite: 1 };
}

// Sentiment (grudge/favorite) fades with a 14-day half-life.
function decayedSentiment(entry, at) {
  if (!entry?.sentiment) return 0;
  const days = Math.max(0, (at - finite(entry.sentimentAt, at)) / DAY_MS);
  return round4(entry.sentiment * Math.pow(0.5, days / 14));
}

function familiarityView(entry, now) {
  const absentDays = entry?.lastAt
    ? Math.max(0, Math.floor((now - entry.lastAt) / DAY_MS)) : 0;
  const level = familiarityLevel(entry, now);
  const sentiment = decayedSentiment(entry, now);
  return {
    level,
    score: familiarityScore(entry, now),
    count: entry?.count ?? 0,
    name: entry?.name ?? null,
    absentDays,
    daysSinceLast: absentDays,
    lastTopics: (entry?.lastTopics ?? []).map((t) => t.topic),
    sentiment,
    grudge: sentiment <= -0.35,
    favorite: sentiment >= 0.35,
    tone: toneForFamiliarity(level)
  };
}

// familiarityFor(state, {botId, guildId, userId, now}) — positional
// (state, botId, guildId, userId, now) also works.
export function familiarityFor(state, query, guildId, userId, now) {
  ensureSlices(state);
  const q = isObj(query) ? query : { botId: query, guildId, userId, now };
  const at = nowOf(q);
  const raw = state.familiarity[familiarityKey(q.botId, q.guildId, q.userId)];
  return familiarityView(isObj(raw) ? normalizeFamiliarity(raw) : null, at);
}

// Record one interaction between a bot and a person. The returned
// absentDays/prevLevel describe the gap BEFORE this interaction, so
// the parent can greet a returning regular. Topic is optional.
export function recordFamiliarity(state, {
  botId, guildId, userId, name, topic, topics, at, now
} = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const key = familiarityKey(botId, guildId, userId);
  const existing = isObj(state.familiarity[key])
    ? normalizeFamiliarity(state.familiarity[key]) : null;
  const prevLevel = existing ? familiarityLevel(existing, when) : 'stranger';
  const absentDays = existing?.lastAt
    ? Math.max(0, Math.floor((when - existing.lastAt) / DAY_MS)) : 0;
  const entry = existing ?? normalizeFamiliarity({
    botId: idOf(botId), guildId: guildId ?? 'dm', userId,
    name, firstAt: when, lastAt: when
  });
  if (name) entry.name = cleanText(name, 32) || entry.name;
  entry.count++;
  entry.firstAt = entry.firstAt || when;
  entry.lastAt = when;
  const day = new Date(when).toDateString();
  if (entry.rel.lastDay !== day) {
    entry.rel.lastDay = day;
    entry.rel.activeDays = Math.min(
      ADVANCED_LIMITS.relationshipCount, entry.rel.activeDays + 1);
  }
  const topicList = [...(Array.isArray(topics) ? topics : []), ...(topic ? [topic] : [])];
  for (const raw of topicList) {
    const value = cleanText(raw, 40).toLowerCase();
    if (!value || isSensitiveText(value)) continue;
    const found = entry.lastTopics.find((t) => t.topic === value);
    if (found) { found.count++; found.lastAt = when; }
    else entry.lastTopics.push({ topic: value, count: 1, lastAt: when });
  }
  entry.lastTopics.sort((a, b) => b.lastAt - a.lastAt || b.count - a.count);
  entry.lastTopics.length = Math.min(entry.lastTopics.length, ADVANCED_LIMITS.familiarityTopics);
  state.familiarity[key] = entry;
  // LRU-ish bound: least recently seen people fall off first.
  pruneFamiliarity(state);
  const view = familiarityView(entry, when);
  return {
    ...view,
    absentDays, // gap before this interaction, not 0
    prevLevel,
    isNew: !existing,
    absence: absenceNotice({ level: prevLevel, absentDays }, when)
  };
}

// Should the bot remark on someone being back? Accepts a
// recordFamiliarity result, a familiarityFor view, or a raw entry.
export function absenceNotice(fam, now = Date.now()) {
  if (!fam) return { notice: false, days: 0, level: 'stranger' };
  const level = fam.prevLevel ?? fam.level
    ?? familiarityLevel(fam, finite(now, Date.now()));
  let days = finite(fam.absentDays, NaN);
  if (!Number.isFinite(days) && fam.lastAt) {
    days = Math.max(0, Math.floor((finite(now, Date.now()) - fam.lastAt) / DAY_MS));
  }
  days = Math.max(0, Math.trunc(finite(days)));
  return {
    notice: days >= 3 && (level === 'regular' || level === 'close'),
    days,
    level
  };
}

// Dry line for a returning regular/close person, or null when no
// notice is due. Accepts a recordFamiliarity result (preferred:
// it carries the pre-return gap) or a familiarity view/entry.
export function absenceLine(fam, { name, rng = Math.random, now } = {}) {
  const notice = absenceNotice(fam, now ?? Date.now());
  if (!notice.notice) return null;
  const who = cleanText(name ?? fam?.name ?? '', 32).toLowerCase();
  const days = notice.days;
  const options = who ? [
    `${who}. been a while`,
    `look who remembered us, ${who}`,
    `${who} exists again`,
    `${days} days, ${who}. noted`
  ] : [
    'been a while',
    'look who remembered us',
    `${days} days. noted`
  ];
  return options[Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * options.length)];
}

const SENTIMENT_EFFECTS = { insult: -0.18, compliment: 0.15, packSurvived: 0.1 };
const SENTIMENT_ALIASES = {
  insulted: 'insult', complimented: 'compliment',
  'pack-survived': 'packSurvived', pack: 'packSurvived'
};

// Light grudge/favorite score per bot+person, -1..1, decaying.
// Does not count as a familiarity interaction by itself.
export function recordPersonSentiment(state, {
  botId, guildId, userId, name, kind, at, now, weight = 1
} = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const canonical = SENTIMENT_EFFECTS[kind] !== undefined ? kind : SENTIMENT_ALIASES[kind];
  const key = familiarityKey(botId, guildId, userId);
  let entry = isObj(state.familiarity[key])
    ? normalizeFamiliarity(state.familiarity[key]) : null;
  if (!entry) {
    entry = normalizeFamiliarity({
      botId: idOf(botId), guildId: guildId ?? 'dm', userId,
      name, firstAt: when, lastAt: when
    });
    state.familiarity[key] = entry;
    pruneObject(state.familiarity, ADVANCED_LIMITS.familiarity,
      (e) => finite(e?.lastAt));
  }
  state.familiarity[key] = entry;
  if (canonical) {
    const current = decayedSentiment(entry, when);
    const delta = SENTIMENT_EFFECTS[canonical] * clamp(finite(weight, 1), 0, 3);
    const headroom = Math.sign(delta) === Math.sign(current)
      ? Math.max(0.15, 1 - Math.abs(current)) : 1;
    entry.sentiment = round4(clamp(current + delta * headroom, -1, 1));
    entry.sentimentAt = when;
    entry.sentimentCounts[canonical] = (entry.sentimentCounts[canonical] ?? 0) + 1;
  }
  return familiarityFor(state, { botId, guildId, userId, now: when });
}

// ---------------------------------------------------------------------
// 3b. Relationship dimensions (per bot + person, beyond count)
// ---------------------------------------------------------------------
// Parent integration: recordRelationshipEvent(state, {...}) on
// notable moments (laughed at the bot's joke, disagreed, shared an
// experience, running joke landed, boundary crossed...);
// relationshipProfile(state, {botId, guildId, userId, botProfile,
// person}) before generation to fold closeness/trust/humor/teasing
// into personality.participationDecision/reactionFor ctx.relationship.
// Dimensions live in the familiarity entry: forgetRelationship (or
// the existing forget-me familiarity wipe) removes them entirely.

export const RELATIONSHIP_EVENT_KINDS = Object.freeze([
  'positive', 'compliment', 'agreed', 'laughed', 'humor-hit',
  'humor-miss', 'disagreement', 'argument', 'shared-experience',
  'running-joke', 'shared-interest', 'defended', 'boundary-respected',
  'boundary-crossed'
]);

const saturateRel = (count, scale) =>
  round4(1 - Math.exp(-Math.max(0, finite(count)) / scale));

function bumpRelEntry(list, value, at, cap) {
  const clean = cleanText(value ?? '', 60).toLowerCase();
  if (!clean || isSensitiveText(clean) || isSlurWord(clean)) return;
  const found = list.find((e) => e.value === clean);
  if (found) { found.count++; found.lastAt = at; }
  else list.push({ value: clean, count: 1, lastAt: at });
  list.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  list.length = Math.min(list.length, cap);
}

// Gradual change only: one event moves counters by at most
// weight<=1 unit, so trust/closeness can never jump or crater from
// a single interaction. Per bot x user: events for one bot never
// touch another bot's row for the same user (no transfer).
export function recordRelationshipEvent(state, {
  botId, guildId, userId, name, kind, joke, interest, topic, at, now, weight = 1
} = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const canonical = String(kind ?? '').toLowerCase().replace(/[\s_]+/g, '-');
  const key = familiarityKey(botId, guildId, userId);
  let entry = isObj(state.familiarity[key])
    ? normalizeFamiliarity(state.familiarity[key]) : null;
  if (!entry) {
    entry = normalizeFamiliarity({
      botId: idOf(botId), guildId: guildId ?? 'dm', userId,
      name, firstAt: when, lastAt: when
    });
  }
  if (name) entry.name = cleanText(name, 32) || entry.name;
  if (RELATIONSHIP_EVENT_KINDS.includes(canonical)) {
    const rel = entry.rel;
    const step = clamp(finite(weight, 1), 0, 1);
    const inc = (field) => {
      rel[field] = round4(Math.min(
        ADVANCED_LIMITS.relationshipCount, rel[field] + step));
    };
    if (['positive', 'compliment', 'agreed'].includes(canonical)) inc('positive');
    else if (canonical === 'laughed' || canonical === 'humor-hit') { inc('humorHits'); inc('positive'); }
    else if (canonical === 'humor-miss') inc('humorMisses');
    else if (canonical === 'disagreement' || canonical === 'argument') inc('disagreements');
    else if (canonical === 'shared-experience') { inc('sharedExperiences'); inc('positive'); }
    else if (canonical === 'defended') { inc('defended'); inc('positive'); }
    else if (canonical === 'boundary-respected') inc('positive');
    else if (canonical === 'boundary-crossed') { inc('boundaryCrossed'); inc('disagreements'); }
    if (canonical === 'running-joke' || joke) {
      bumpRelEntry(rel.runningJokes, joke, when, ADVANCED_LIMITS.relationshipJokes);
    }
    if (canonical === 'shared-interest' || interest) {
      bumpRelEntry(rel.sharedInterests, interest ?? topic, when,
        ADVANCED_LIMITS.relationshipInterests);
    }
    entry.lastAt = Math.max(entry.lastAt, when);
  }
  state.familiarity[key] = entry;
  pruneFamiliarity(state);
  return relationshipProfile(state, { botId, guildId, userId, now: when });
}

// relationshipProfile(state, {botId, guildId, userId, now,
// botProfile?, botIdentity?, person?}) — positional
// (state, botId, guildId, userId, now) also works. Same dimension
// shape as social.personRelationshipProfile.
export function relationshipProfile(state, query, guildId, userId, now) {
  ensureSlices(state);
  const q = isObj(query) ? query : { botId: query, guildId, userId, now };
  const at = nowOf(q);
  const raw = state.familiarity[familiarityKey(q.botId, q.guildId, q.userId)];
  const entry = isObj(raw) ? normalizeFamiliarity(raw) : null;
  const rel = entry?.rel ?? normalizeRel(null);
  const fam = familiarityView(entry, at);
  const person = isObj(q.person) ? q.person : null;
  const positive = rel.positive;
  const disagreements = rel.disagreements;
  const trust = round4(clamp(
    0.3 + saturateRel(positive, 12) * 0.45
    + saturateRel(rel.defended, 4) * 0.2
    - saturateRel(disagreements, 8) * 0.25
    - saturateRel(rel.boundaryCrossed, 3) * 0.35
    + fam.score * 0.15 + fam.sentiment * 0.15, 0, 1));
  const botInterests = [
    ...(q.botIdentity?.interests ?? q.botProfile?.identity?.interests ?? []),
    ...(q.botProfile?.niches ?? []), ...(q.botProfile?.topics ?? [])
  ].map((x) => String(x).toLowerCase());
  const personInterests = [
    ...rel.sharedInterests.map((e) => e.value),
    ...(entry?.lastTopics ?? []).map((t) => t.topic),
    ...((person?.likes ?? []).map((e) => e.value)),
    ...((person?.topics ?? []).map((e) => e.value))
  ].map((x) => String(x).toLowerCase());
  const sharedList = [...new Set(personInterests.filter((interest) =>
    botInterests.some((b) => b.includes(interest)
      || interest.includes(b.split(' ')[0]))))];
  const sharedInterests = botInterests.length
    ? round4(clamp(sharedList.length / 3
      + saturateRel(rel.sharedInterests.length, 3) * 0.3, 0, 1))
    : round4(clamp(saturateRel(personInterests.length, 4) * 0.6
      + saturateRel(rel.sharedInterests.length, 3) * 0.4, 0, 1));
  const jokeEntries = [...rel.runningJokes, ...((person?.jokes ?? []))];
  const jokeTotal = jokeEntries.reduce((s, e) => s + (finite(e.count, 1) || 1), 0);
  const humorCompatibility = round4(clamp(
    (rel.humorHits + 2) / (rel.humorHits + rel.humorMisses + 4) * 0.8
    + saturateRel(jokeTotal, 6) * 0.2, 0, 1));
  const spanDays = entry?.firstAt && entry?.lastAt
    ? Math.max(1, (entry.lastAt - entry.firstAt) / DAY_MS) : 1;
  const frequency = round4(clamp(
    saturateRel((entry?.count ?? 0) / spanDays, 3) * 0.6
    + saturateRel(rel.activeDays, 7) * 0.25
    + fam.score * 0.15, 0, 1));
  const dimensions = {
    familiarity: fam.score,
    trust,
    sharedInterests,
    humorCompatibility,
    frequency,
    sharedExperiences: saturateRel(rel.sharedExperiences, 6),
    positiveInteractions: saturateRel(positive, 10),
    disagreements: saturateRel(disagreements, 8),
    runningJokes: saturateRel(jokeTotal, 5)
  };
  const closeness = round4(clamp(
    dimensions.familiarity * 0.25 + dimensions.trust * 0.2
    + dimensions.sharedInterests * 0.12 + dimensions.humorCompatibility * 0.13
    + dimensions.frequency * 0.1 + dimensions.sharedExperiences * 0.1
    + dimensions.positiveInteractions * 0.05 + dimensions.runningJokes * 0.05
    - dimensions.disagreements * 0.08, 0, 1));
  const level = closeness >= 0.72 ? 'inner-circle'
    : closeness >= 0.5 ? 'close' : closeness >= 0.28 ? 'regular' : 'stranger';
  return {
    dimensions, closeness, level,
    familiarityLevel: fam.level, familiarityScore: fam.score,
    count: entry?.count ?? 0, name: entry?.name ?? person?.name ?? null,
    sentiment: fam.sentiment, grudge: fam.grudge, favorite: fam.favorite,
    counts: {
      interactions: entry?.count ?? 0, positive, disagreements,
      sharedExperiences: rel.sharedExperiences,
      humorHits: rel.humorHits, humorMisses: rel.humorMisses,
      activeDays: rel.activeDays, runningJokes: jokeTotal
    },
    disagreementRate: round4(disagreements / Math.max(1, positive + disagreements)),
    sharedInterestList: sharedList.slice(0, 5),
    runningJokeList: jokeEntries.slice(0, ADVANCED_LIMITS.relationshipJokes)
      .map((e) => ({ value: e.value, count: e.count ?? 1 })),
    runningJokes: jokeEntries.slice(0, ADVANCED_LIMITS.relationshipJokes)
      .map((e) => e.value),
    tone: {
      casual: round4(clamp(0.3 + closeness * 0.7, 0, 1)),
      teasing: round4(clamp(closeness * humorCompatibility * 1.2, 0, 1)),
      polite: round4(clamp(1 - closeness * 0.65, 0, 1)),
      callbackChance: round4(clamp(
        dimensions.runningJokes * 0.5 + dimensions.sharedExperiences * 0.2, 0, 1))
    }
  };
}

// Forget-me for relationship dimensions: deletes the familiarity
// entries (which carry rel) for a user. guildId/botId narrow it;
// omit both to wipe everywhere. Returns rows removed.
export function forgetRelationship(state, { userId, guildId, botId } = {}) {
  ensureSlices(state);
  const id = String(userId ?? '');
  if (!id) return 0;
  let removed = 0;
  for (const [key, entry] of Object.entries(state.familiarity)) {
    if (String(entry?.userId ?? '') !== id) continue;
    if (guildId !== undefined && guildId !== null
      && String(entry?.guildId ?? 'dm') !== String(guildId)) continue;
    if (botId !== undefined && botId !== null
      && String(entry?.botId ?? '') !== idOf(botId)) continue;
    delete state.familiarity[key];
    removed++;
  }
  return removed;
}

// Recent punchline fingerprints per bot (hashes only, no raw lines,
// no user data). Parent: recordPunchline after a joke lands;
// pass recentPunchlines(state, botId) into personality.reactionFor /
// humorDecision context so the bot never repeats itself.
export function recordPunchline(state, botId, line, at = Date.now()) {
  ensureSlices(state);
  const id = idOf(botId);
  if (!id || !String(line ?? '').trim()) return recentPunchlines(state, id);
  const list = Array.isArray(state.punchlines[id]) ? state.punchlines[id] : [];
  list.push({ ...punchlineFingerprint(line), at: finite(at, Date.now()) });
  state.punchlines[id] = list.slice(-ADVANCED_LIMITS.punchlinesPerBot);
  pruneObject(state.punchlines, ADVANCED_LIMITS.punchlineBots,
    (entries) => finite(entries?.at?.(-1)?.at));
  return recentPunchlines(state, id);
}

export function recentPunchlines(state, botId) {
  ensureSlices(state);
  const list = state.punchlines[idOf(botId)];
  return Array.isArray(list) ? list.map((e) => ({ ...e })) : [];
}

export function punchlineSeen(state, botId, line) {
  const fp = punchlineFingerprint(line);
  return recentPunchlines(state, botId)
    .some((e) => e.exact === fp.exact || e.content === fp.content);
}

// ---------------------------------------------------------------------
// 4. Server slang learning (candidates only; humans approve)
// ---------------------------------------------------------------------

// Common English + already-known chat slang: learning means finding
// what THIS server says that isn't already in the bots' vocabulary.
const STOPWORDS = new Set(('the a an and or but if then else when while of at by for with about into through after over between out against during without before under around among i you he she it we they me him her us them my your his its our their mine yours this that these those am is are was were be been being have has had do does did will would shall should can could may might must im youre hes shes its were theyre ive youve weve id youd hed wed ill youll well what which who whom whose where why how all any both each few more most other some such no nor not only own same so than too very just as to from in on off up down here there again once now literally actually really basically kinda sorta gonna wanna gotta yeah yea yes nah nope okay ok oh wow damn shit fuck fucking hell ass bitch dude man guys guy girl people someone anyone everyone nobody something anything everything nothing thing things stuff way ways day days time times today tomorrow yesterday tonight morning night home school work game games play playing played win won lose lost good bad great nice cool crazy wild insane sick fire lit trash mid peak goated goat king queen best worst better worse big small little long short new old young first last next same different right left true false real fake sure maybe probably definitely always never sometimes often ever still already yet even also back away around get got getting make made take took see saw look looking know think thought feel felt want wanted need needed like love hate loved liked say said says saying tell told talk talking speak ask asked answer call called go going went come came coming keep kept let lets put set try tried use used find found give gave show showed mean meant help helped start started play move moved live lived bring brought happen happened write wrote sit sat stand stood lose pay meet met continue learn change lead understand watch follow stop create speak read allow add spend grow open walk teach offer remember consider appear buy wait serve die send build stay fall cut reach kill remain suggest raise pass sell require report decide pull return explain hope develop carry break receive agree support hit produce eat cover catch draw choose cause point listen wish thank').split(/\s+/));
const KNOWN_SLANG = new Set(('lol lmao lmfao rofl fr ngl deadass bro bruh chat twin gang unc aura rizz gyatt skibidi cooked cooking glaze glazing ratio bet cap facts period lowkey highkey lolol haha hahaha hehe bruhh sheesh oof rip gg wp ez').split(/\s+/));

// Basic slur/hate filter. Exact-token match after leetspeak and
// repeated-letter normalization, so innocent words containing these
// letters are untouched. Candidates are owner-reviewed, but slurs
// should never even reach the review list.
const BLOCKED_WORDS = new Set([
  'nigger', 'niggers', 'nigga', 'niggas', 'faggot', 'faggots', 'fag', 'fags',
  'retard', 'retards', 'retarded', 'tranny', 'trannies', 'kike', 'kikes',
  'chink', 'chinks', 'spic', 'spics', 'wetback', 'wetbacks', 'gook', 'gooks',
  'towelhead', 'raghead', 'beaner', 'beaners', 'coon', 'coons', 'darkie',
  'dyke', 'dykes', 'cripple', 'cripples', 'shemale', 'he-she', 'negro',
  'negroes', 'jigaboo', 'porchmonkey', 'zipperhead', 'sandnigger', 'paki',
  'pakis', 'wop', 'wops', 'dago', 'kraut', 'slope', 'squaw', 'redskin',
  'redskins', 'injun', 'mongoloid', 'spastic', 'spaz', 'homo', 'homos'
]);
const BLOCKED_PHRASES = ['kill yourself', 'kys', 'kill urself', 'neck yourself'];

const deLeet = (word) => word
  .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
  .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
  .replace(/@/g, 'a').replace(/\$/g, 's');
const collapseRepeats = (word) => word.replace(/(.)\1+/g, '$1');

function isBlockedWord(word) {
  const plain = deLeet(word).replace(/[^a-z-]/g, '');
  return isSlurWord(word) || isNonTopicWord(word)
    || BLOCKED_WORDS.has(plain)
    || BLOCKED_WORDS.has(collapseRepeats(plain))
    || BLOCKED_WORDS.has(plain.replace(/-/g, ''));
}

// One word is slang-candidate material when it is uncommon, sane
// length, and passes every filter. Known slang alone is not new,
// but it may join a bigram with an uncommon word ("glaze factory"
// is server slang even though "glaze" is not).
function isPhraseWord(word, exclude = new Set()) {
  if (!word || word.length < 3 || word.length > 20) return false;
  if (!/^[a-z][a-z'-]*$/.test(word)) return false;
  if (/(.)\1{2,}/.test(word)) return false; // soooo, yessss
  if (STOPWORDS.has(word) || exclude.has(word)) return false;
  if (isBlockedWord(word)) return false;
  return true;
}
const isCandidateWord = (word, exclude = new Set()) =>
  isPhraseWord(word, exclude) && !KNOWN_SLANG.has(word);

// Would this phrase be allowed into the slang vocabulary at all?
// (Used by approveSlang for manual adds, and by the panel.)
export function isSlangPhraseAllowed(phrase, { botNames = [] } = {}) {
  const words = String(phrase ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 3) return false;
  if (BLOCKED_PHRASES.some((p) => words.join(' ').includes(p))) return false;
  const exclude = new Set(['jarvis', ...botNames.map((n) => String(n).toLowerCase())]);
  return words.every((w) => isPhraseWord(w, exclude))
    && words.some((w) => isCandidateWord(w, exclude));
}

const normalizeSlangPhrase = (phrase) =>
  String(phrase ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60);

// Slang is per-server: candidates carry per-guild counts/speakers
// (entry.guilds), approvals/rejections carry the guilds they were
// decided in (approvedGuilds/rejectedGuilds; 'global' or a legacy
// untagged decision applies everywhere). A phrase approved in one
// guild is not used in another, and reviewability (count/speakers)
// is judged within one guild, never pooled across servers.
function normalizeSlang(slang) {
  const out = {
    candidates: {}, approved: [], rejected: [],
    approvedGuilds: {}, rejectedGuilds: {}
  };
  if (!isObj(slang)) return out;
  const cleanSpeakers = (list) => (Array.isArray(list)
    ? [...new Set(list.map(String))].slice(0, ADVANCED_LIMITS.slangSpeakers)
    : []);
  if (isObj(slang.candidates)) {
    for (const [phrase, entry] of Object.entries(slang.candidates)) {
      const key = normalizeSlangPhrase(phrase);
      if (!key || !isObj(entry)) continue;
      const guilds = {};
      if (isObj(entry.guilds)) {
        for (const [gid, g] of Object.entries(entry.guilds)) {
          if (!isObj(g)) continue;
          guilds[String(gid)] = {
            count: Math.max(0, Math.trunc(finite(g.count))),
            speakers: cleanSpeakers(g.speakers),
            firstAt: finite(g.firstAt),
            lastAt: finite(g.lastAt)
          };
        }
      }
      out.candidates[key] = {
        count: Math.max(0, Math.trunc(finite(entry.count))),
        speakers: cleanSpeakers(entry.speakers),
        firstAt: finite(entry.firstAt),
        lastAt: finite(entry.lastAt),
        ...(Object.keys(guilds).length ? { guilds } : {})
      };
    }
    pruneSlangCandidates(out);
  }
  const cleanList = (list, max) => (Array.isArray(list)
    ? [...new Set(list.map(normalizeSlangPhrase).filter(Boolean))].slice(-max)
    : []);
  out.approved = cleanList(slang.approved, ADVANCED_LIMITS.slangApproved);
  out.rejected = cleanList(slang.rejected, ADVANCED_LIMITS.slangRejected)
    .filter((p) => !out.approved.includes(p));
  const cleanGuildMap = (raw, phrases) => {
    const map = {};
    if (!isObj(raw)) return map;
    for (const phrase of phrases) {
      const ids = raw[phrase];
      if (Array.isArray(ids) && ids.length) {
        map[phrase] = [...new Set(ids.map(String))].slice(0, 20);
      }
    }
    return map;
  };
  out.approvedGuilds = cleanGuildMap(slang.approvedGuilds, out.approved);
  out.rejectedGuilds = cleanGuildMap(slang.rejectedGuilds, out.rejected);
  for (const phrase of [...out.approved, ...out.rejected]) {
    // Only a global decision removes the candidate everywhere;
    // a guild-scoped decision leaves other guilds' counts intact.
    const decided = out.approved.includes(phrase)
      ? out.approvedGuilds[phrase] : out.rejectedGuilds[phrase];
    if (!decided?.length || decided.includes('global')) {
      delete out.candidates[phrase];
    }
  }
  return out;
}

// Is a slang decision (approved/rejected) in force for this guild?
// No guildId = unscoped owner view. Legacy untagged decisions and
// explicit 'global' decisions apply everywhere.
const slangDecidedFor = (slang, kind, phrase, guildId) => {
  if (!slang[kind].includes(phrase)) return false;
  if (guildId == null) return true;
  const ids = slang[`${kind}Guilds`]?.[phrase] ?? [];
  return !ids.length || ids.includes('global')
    || ids.includes(String(guildId));
};

function pruneSlangCandidates(slang) {
  // Reviewable candidates are precious; one-off noise goes first.
  pruneObject(slang.candidates, ADVANCED_LIMITS.slangCandidates, (entry) =>
    (isReviewable(entry) ? 1e12 : 0) + finite(entry?.count) * 1e6 + finite(entry?.lastAt) / 1e6);
}

const isReviewable = (entry) =>
  finite(entry?.count) >= 5 && (entry?.speakers?.length ?? 0) >= 3;

// Extract candidate phrases from one human message. This NEVER
// adopts slang: phrases only become candidates, and a candidate
// only becomes reviewable at count>=5 from >=3 distinct speakers.
// opts: { text, userId, guildId, at, botNames } — parent filters
// channels. Counts/speakers are tracked per guild; a phrase
// decided (approved/rejected) for this guild is not re-observed
// here, but another guild's decision doesn't block learning here.
export function observeSlang(state,
  { text, userId, guildId = null, at, now, botNames = [] } = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const raw = String(text ?? '');
  const none = { observed: [], reviewable: [] };
  if (!raw.trim() || raw.trim().length > 500) return none;
  if (/^[!/.>$]/.test(raw.trim())) return none; // command, not chat
  const lowered = raw.toLowerCase();
  if (BLOCKED_PHRASES.some((p) => lowered.includes(p))) return none;
  const exclude = new Set(['jarvis', ...botNames.map((n) => String(n).toLowerCase())]);
  const stripped = lowered
    .replace(/<[@#][!&]?\d+>/g, ' ') // pings / channel mentions
    .replace(/<a?:[a-z0-9_]+:\d+>/g, ' ') // custom emoji
    .replace(/https?:\/\/\S+|www\.\S+|\S+\.(com|gg|net|io|org|tv)\b\S*/g, ' ') // links
    .replace(/@(everyone|here)\b/g, ' ');
  // Raw tokens keep digit/@/# markers so those tokens can be refused
  // outright instead of being mangled into innocent-looking words.
  const tokens = stripped.split(/[^a-z0-9'@#$-]+/).filter(Boolean)
    .map((token) => token.replace(/^['-]+|['-]+$/g, ''));
  const words = tokens.map((token) => (
    /[0-9@#$]/.test(token) ? null : token.replace(/'/g, '')
  ));
  const phrases = new Set();
  words.forEach((word, i) => {
    if (isCandidateWord(word, exclude)) phrases.add(word);
    const next = words[i + 1];
    if (isPhraseWord(word, exclude) && isPhraseWord(next, exclude)
      && (isCandidateWord(word, exclude) || isCandidateWord(next, exclude))) {
      phrases.add(`${word} ${next}`);
    }
  });
  const observed = [];
  const reviewable = [];
  const gid = guildId != null ? String(guildId) : 'dm';
  for (const phrase of phrases) {
    if (slangDecidedFor(state.slang, 'approved', phrase, gid)
      || slangDecidedFor(state.slang, 'rejected', phrase, gid)) continue;
    const rawEntry = state.slang.candidates[phrase];
    const entry = isObj(rawEntry) ? {
      count: Math.max(0, Math.trunc(finite(rawEntry.count))),
      speakers: Array.isArray(rawEntry.speakers) ? rawEntry.speakers.map(String) : [],
      firstAt: finite(rawEntry.firstAt, when),
      lastAt: finite(rawEntry.lastAt, when),
      guilds: isObj(rawEntry.guilds) ? rawEntry.guilds : {}
    } : { count: 0, speakers: [], firstAt: when, lastAt: when, guilds: {} };
    const guildEntry = isObj(entry.guilds[gid]) ? entry.guilds[gid] : {
      count: 0, speakers: [], firstAt: when, lastAt: when
    };
    const wasReviewable = isReviewable(guildEntry);
    entry.count++; // once per message, however often repeated in it
    guildEntry.count++;
    const speaker = String(userId ?? 'unknown');
    for (const list of [entry.speakers, guildEntry.speakers]) {
      if (!list.includes(speaker)
        && list.length < ADVANCED_LIMITS.slangSpeakers) {
        list.push(speaker);
      }
    }
    entry.lastAt = when;
    guildEntry.lastAt = when;
    entry.guilds[gid] = guildEntry;
    state.slang.candidates[phrase] = entry;
    observed.push(phrase);
    if (!wasReviewable && isReviewable(guildEntry)) reviewable.push(phrase);
  }
  pruneSlangCandidates(state.slang);
  return { observed, reviewable };
}

// Reviewable candidates, best first. { all: true } includes the
// not-yet-reviewable ones too (for a doctor/debug view).
export function slangCandidates(state,
  { all = false, limit = 50, guildId = null } = {}) {
  ensureSlices(state);
  return Object.entries(state.slang.candidates)
    .filter(([, raw]) => guildId == null
      || isObj(raw?.guilds?.[String(guildId)])
      || !isObj(raw?.guilds))
    .map(([phrase, raw]) => {
      const entry = isObj(raw) ? raw : {};
      // Guild view reports that guild's own count/speakers.
      const scoped = guildId != null
        && isObj(entry.guilds?.[String(guildId)])
        ? entry.guilds[String(guildId)] : entry;
      const speakers = Array.isArray(scoped.speakers)
        ? scoped.speakers.map(String) : [];
      return {
        phrase,
        count: finite(scoped.count),
        speakers,
        speakerCount: speakers.length,
        firstAt: finite(scoped.firstAt ?? entry.firstAt),
        lastAt: finite(scoped.lastAt ?? entry.lastAt),
        reviewable: isReviewable({ count: scoped.count, speakers })
      };
    })
    .filter((c) => all || c.reviewable)
    .sort((a, b) => b.count - a.count
      || b.speakerCount - a.speakerCount || b.lastAt - a.lastAt)
    .slice(0, Math.max(0, limit));
}

export const approvedSlang = (state, guildId = null) => {
  ensureSlices(state);
  return state.slang.approved.filter((phrase) =>
    slangDecidedFor(state.slang, 'approved', phrase, guildId));
};

// Owner approval is the ONLY way slang enters the vocabulary.
// Approving also clears overlapping candidates ("purple" / "purple
// monkey" / "monkey") so the review list stays clean. Manual adds
// of never-observed phrases are allowed if they pass the filters.
export function approveSlang(state, phrase,
  { botNames = [], guildId = null } = {}) {
  ensureSlices(state);
  const key = normalizeSlangPhrase(phrase);
  if (!key) return { ok: false, reason: 'empty' };
  if (!isSlangPhraseAllowed(key, { botNames })) return { ok: false, reason: 'filtered' };
  const gid = guildId != null ? String(guildId) : 'global';
  // Approving here un-rejects here; another guild's rejection of
  // the same phrase stands.
  if (slangDecidedFor(state.slang, 'rejected', key, gid)) {
    const ids = (state.slang.rejectedGuilds[key] ?? [])
      .filter((id) => id !== gid && id !== 'global');
    if (ids.length) state.slang.rejectedGuilds[key] = ids;
    else {
      delete state.slang.rejectedGuilds[key];
      state.slang.rejected = state.slang.rejected.filter((p) => p !== key);
    }
  }
  if (!state.slang.approved.includes(key)) {
    state.slang.approved.push(key);
    if (state.slang.approved.length > ADVANCED_LIMITS.slangApproved) {
      const dropped = state.slang.approved.splice(
        0, state.slang.approved.length - ADVANCED_LIMITS.slangApproved);
      for (const phrase of dropped) delete state.slang.approvedGuilds[phrase];
    }
  }
  const approvedIds = state.slang.approvedGuilds[key] ?? [];
  if (!approvedIds.includes(gid)) approvedIds.push(gid);
  state.slang.approvedGuilds[key] = approvedIds;
  const overlaps = (a, b) => a === b
    || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
  for (const candidate of Object.keys(state.slang.candidates)) {
    if (!overlaps(candidate, key)) continue;
    if (gid === 'global'
      || !isObj(state.slang.candidates[candidate]?.guilds)) {
      // Legacy untagged candidate: the decision consumes it.
      delete state.slang.candidates[candidate];
    } else if (isObj(state.slang.candidates[candidate]?.guilds)) {
      delete state.slang.candidates[candidate].guilds[gid];
      if (!Object.keys(state.slang.candidates[candidate].guilds).length) {
        delete state.slang.candidates[candidate];
      }
    }
  }
  return {
    ok: true, phrase: key,
    approved: approvedSlang(state, guildId)
  };
}

// Rejecting removes a candidate (and un-approves it if needed) and
// remembers the phrase so it is never re-suggested.
export function rejectSlang(state, phrase, { guildId = null } = {}) {
  ensureSlices(state);
  const key = normalizeSlangPhrase(phrase);
  if (!key) return { ok: false, reason: 'empty' };
  const gid = guildId != null ? String(guildId) : 'global';
  if (gid === 'global') {
    delete state.slang.candidates[key];
    state.slang.approved = state.slang.approved.filter((p) => p !== key);
    delete state.slang.approvedGuilds[key];
  } else {
    // Rejecting here un-approves here only; other guilds keep
    // their approval and their candidate counts.
    if (isObj(state.slang.candidates[key]?.guilds)) {
      delete state.slang.candidates[key].guilds[gid];
      if (!Object.keys(state.slang.candidates[key].guilds).length) {
        delete state.slang.candidates[key];
      }
    } else {
      delete state.slang.candidates[key];
    }
    const ids = (state.slang.approvedGuilds[key] ?? [])
      .filter((id) => id !== gid);
    if (state.slang.approved.includes(key) && ids.length) {
      state.slang.approvedGuilds[key] = ids;
    } else if (state.slang.approved.includes(key)) {
      state.slang.approved = state.slang.approved.filter((p) => p !== key);
      delete state.slang.approvedGuilds[key];
    }
  }
  if (!state.slang.rejected.includes(key)) {
    state.slang.rejected.push(key);
    if (state.slang.rejected.length > ADVANCED_LIMITS.slangRejected) {
      const dropped = state.slang.rejected.splice(
        0, state.slang.rejected.length - ADVANCED_LIMITS.slangRejected);
      for (const phrase of dropped) delete state.slang.rejectedGuilds[phrase];
    }
  }
  const rejectedIds = state.slang.rejectedGuilds[key] ?? [];
  if (!rejectedIds.includes(gid)) rejectedIds.push(gid);
  state.slang.rejectedGuilds[key] = rejectedIds;
  return {
    ok: true, phrase: key,
    rejected: state.slang.rejected.filter((p) =>
      slangDecidedFor(state.slang, 'rejected', p, guildId))
  };
}

const SLANG_TEMPLATES = [
  (p) => `${p}`,
  (p) => `${p}. noted`,
  (p) => `so were saying ${p} now`,
  (p) => `not ${p} again`,
  (p) => `${p}. sure`,
  (p) => `who taught chat ${p}`,
  (p) => `${p}, apparently`,
  (p) => `say ${p} again. go on`
];

// A line built around one approved phrase. Accepts a phrase string,
// an array of phrases, or the whole state (picks from approved).
export function slangLine(slang, rng = Math.random) {
  const pool = Array.isArray(slang) ? slang
    : isObj(slang) ? approvedSlang(slang)
      : slang ? [String(slang)] : [];
  const phrases = pool.map(normalizeSlangPhrase).filter(Boolean);
  if (!phrases.length) return null;
  const phrase = phrases[Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * phrases.length)];
  const template = SLANG_TEMPLATES[
    Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * SLANG_TEMPLATES.length)];
  return template(phrase);
}

// Occasionally weave an approved phrase into an existing line.
export function maybeSlangInsert(line, state, rng = Math.random,
  chance = 0.08, guildId = null) {
  const text = String(line ?? '');
  if (!text) return text;
  const gid = isObj(guildId) ? guildId.guildId ?? null : guildId;
  const approved = approvedSlang(state, gid);
  if (!approved.length) return text;
  if (rng() >= clamp(finite(chance, 0.08), 0, 1)) return text;
  const phrase = approved[
    Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * approved.length)];
  if (text.toLowerCase().includes(phrase)) return text;
  const tails = [`, ${phrase}`, ` — ${phrase}`, `. ${phrase}`, ` ${phrase}, apparently`];
  const tail = tails[Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * tails.length)];
  return text.replace(/[.!?]+$/, '') + tail;
}

// ---------------------------------------------------------------------
// 5. Emotional state machine
// ---------------------------------------------------------------------

export const MOODS = Object.freeze(
  ['neutral', 'hyped', 'salty', 'bored', 'tired', 'locked-in', 'chill']);
const MOOD_ALIASES = {
  goofy: 'hyped', angry: 'salty', sleepy: 'tired',
  focused: 'locked-in', calm: 'chill', normal: 'neutral'
};
const canonicalMood = (mood) =>
  MOODS.includes(mood) ? mood : MOOD_ALIASES[mood] ?? 'neutral';

function normalizeMood(entry) {
  return {
    mood: canonicalMood(entry?.mood),
    intensity: round4(clamp(finite(entry?.intensity), 0, 1)),
    cause: cleanText(entry?.cause ?? '', 60) || null,
    since: finite(entry?.since),
    updatedAt: finite(entry?.updatedAt)
  };
}

export function setMood(state, botId, mood, { cause, intensity = 0.7, now, at } = {}) {
  ensureSlices(state);
  const id = idOf(botId);
  const when = finite(at ?? now, Date.now());
  const next = canonicalMood(mood);
  const existing = state.moods[id];
  const entry = {
    mood: next,
    intensity: next === 'neutral' ? 0 : round4(clamp(finite(intensity, 0.7), 0, 1)),
    cause: cleanText(cause ?? '', 60) || null,
    since: existing?.mood === next ? finite(existing.since, when) : when,
    updatedAt: when
  };
  if (id) {
    state.moods[id] = entry;
    pruneObject(state.moods, ADVANCED_LIMITS.moods, (e) => finite(e?.updatedAt));
  }
  return { ...entry };
}

// Current mood with decay applied: intensity halves roughly every
// 20 minutes, and below 0.15 the bot is effectively neutral again
// (so moods live ~30-60 min). Read-only — decay is derived, not
// stored. nearSleep derives a tired mood over weak/neutral ones.
export function moodFor(state, botId, { now, at, nearSleep = false } = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const entry = state.moods[idOf(botId)] ?? normalizeMood(null);
  const elapsedMin = Math.max(0, (when - finite(entry.updatedAt, when)) / 60_000);
  const intensity = round4(entry.intensity * Math.pow(0.5, elapsedMin / 20));
  let view = entry.mood === 'neutral' || intensity < 0.15
    ? {
      mood: 'neutral', intensity, cause: null,
      since: entry.since, updatedAt: entry.updatedAt,
      decayedFrom: entry.mood !== 'neutral' ? entry.mood : null
    }
    : { ...entry, intensity, decayedFrom: null };
  if (nearSleep && (view.mood === 'neutral' || view.mood === 'bored'
    || view.mood === 'chill' || view.intensity < 0.5)) {
    view = {
      mood: 'tired', intensity: Math.max(view.intensity, 0.45),
      cause: 'near sleep', since: view.since, updatedAt: view.updatedAt,
      decayedFrom: view.decayedFrom
    };
  }
  return view;
}

// Dead chat makes bots bored (and bored bots start topics — see
// moodEffects topicDrive). Strong moods resist: a hyped bot does
// not instantly flatline because chat paused.
export function noteDeadChat(state, botId, { now, at, idleMinutes = 15, minutes } = {}) {
  const when = finite(at ?? now, Date.now());
  const idle = Math.max(0, finite(minutes ?? idleMinutes, 15));
  const current = moodFor(state, botId, { now: when });
  if (current.mood !== 'neutral' && current.mood !== 'bored' && current.intensity >= 0.3) {
    return current;
  }
  const intensity = clamp(0.3 + idle / 90, 0.3, 1);
  return setMood(state, botId, 'bored', {
    cause: 'dead chat', intensity: Math.max(intensity, current.intensity), now: when
  });
}

// Chat waking up clears boredom.
export function noteChatActivity(state, botId, { now, at } = {}) {
  const when = finite(at ?? now, Date.now());
  const current = moodFor(state, botId, { now: when });
  if (current.mood === 'bored') {
    return setMood(state, botId, 'neutral', { cause: 'chat woke up', now: when });
  }
  return current;
}

const MOOD_EFFECTS = {
  neutral: { speedScale: 1, meanBoost: 0, energyBoost: 0, statusHint: 'around', topicDrive: 0.3 },
  hyped: { speedScale: 1.35, meanBoost: 0.05, energyBoost: 0.25, statusHint: 'awake', topicDrive: 0.8 },
  salty: { speedScale: 0.9, meanBoost: 0.18, energyBoost: 0.05, statusHint: 'salty', topicDrive: 0.45 },
  bored: { speedScale: 1.15, meanBoost: 0, energyBoost: -0.1, statusHint: 'bored', topicDrive: 1 },
  tired: { speedScale: 0.65, meanBoost: -0.05, energyBoost: -0.3, statusHint: 'half asleep', topicDrive: 0.1 },
  'locked-in': { speedScale: 1.1, meanBoost: 0.08, energyBoost: 0.15, statusHint: 'busy', topicDrive: 0.6 },
  chill: { speedScale: 0.8, meanBoost: -0.12, energyBoost: -0.05, statusHint: 'quiet', topicDrive: 0.35 }
};

// Effects for a mood name or a moodFor() entry. With an entry, the
// numbers scale by intensity (a faint salty is barely salty).
export function moodEffects(moodOrEntry) {
  const mood = canonicalMood(isObj(moodOrEntry) ? moodOrEntry.mood : moodOrEntry);
  const base = MOOD_EFFECTS[mood];
  const intensity = isObj(moodOrEntry)
    ? clamp(finite(moodOrEntry.intensity, 1), 0, 1) : 1;
  if (mood === 'neutral' || intensity >= 1) return { ...base };
  const neutral = MOOD_EFFECTS.neutral;
  return {
    speedScale: round4(neutral.speedScale + (base.speedScale - neutral.speedScale) * intensity),
    meanBoost: round4(base.meanBoost * intensity),
    energyBoost: round4(base.energyBoost * intensity),
    statusHint: intensity >= 0.25 ? base.statusHint : neutral.statusHint,
    topicDrive: round4(neutral.topicDrive + (base.topicDrive - neutral.topicDrive) * intensity)
  };
}

// ---------------------------------------------------------------------
// 6. Daily goals (deterministic per bot per day)
// ---------------------------------------------------------------------

export const GOAL_TYPES = Object.freeze([
  'win-debate', 'catchphrase', 'defend-take', 'roast-rival',
  'make-friend', 'start-topic', 'pack-survive'
]);

const CATCHPHRASES = [
  'fair enough', 'noted', 'run it back', 'one more', 'thats rough',
  'my bad', 'agreed', 'whatever works'
];
const GOAL_TOPICS = [
  'ranked', 'the aux', 'snacks', 'sleep schedules', 'the gym',
  'pineapple pizza', 'mornings', 'the playlist', 'phone batteries'
];
const GOAL_NICHES = ['gaming', 'anime', 'cars', 'music', 'sports', 'food'];

// Which progress kinds complete which goal type.
export const GOAL_PROGRESS_KINDS = Object.freeze({
  'win-debate': Object.freeze(['win-debate', 'debateWin', 'debate-win']),
  catchphrase: Object.freeze(['catchphrase', 'catchphraseHeard', 'someoneSaidIt', 'catchphrase-heard']),
  'defend-take': Object.freeze(['defend-take', 'defendTake', 'takeDefended', 'nicheDefended']),
  'roast-rival': Object.freeze(['roast-rival', 'roastRival', 'roastedRival', 'roast']),
  'make-friend': Object.freeze(['make-friend', 'makeFriend', 'newPerson', 'talkedToNewPerson']),
  'start-topic': Object.freeze(['start-topic', 'startTopic', 'topicStarted']),
  'pack-survive': Object.freeze(['pack-survive', 'packSurvive', 'packSurvived'])
});

export function dayKey(now = Date.now(), timeZone) {
  const date = new Date(finite(now, Date.now()));
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(date);
      const get = (type) => parts.find((p) => p.type === type)?.value;
      return `${get('year')}-${get('month')}-${get('day')}`;
    } catch { /* bad timezone: fall through to UTC */ }
  }
  return date.toISOString().slice(0, 10);
}

function normalizeGoal(entry) {
  if (!isObj(entry) || !GOAL_TYPES.includes(entry.type ?? entry.goal)) return null;
  const type = entry.type ?? entry.goal;
  const targetCount = Math.max(1, Math.trunc(finite(entry.targetCount, 1)));
  const progress = clamp(Math.trunc(finite(entry.progress)), 0, targetCount);
  return {
    botId: String(entry.botId ?? ''),
    day: String(entry.day ?? ''),
    type,
    goal: type,
    target: entry.target ?? null,
    progress,
    targetCount,
    done: Boolean(entry.done) || progress >= targetCount,
    createdAt: finite(entry.createdAt),
    completedAt: entry.completedAt ? finite(entry.completedAt) : null
  };
}

// Today's goal for a bot. Same bot + same day always rolls the same
// goal (seeded), so restarts don't reroll; progress survives.
// bot may be an id or a record { id, label, niches?, personality? }.
export function goalFor(state, bot, { now, at, timeZone } = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const botId = idOf(bot);
  const day = dayKey(when, timeZone);
  const existing = normalizeGoal(state.dailyGoals[botId]);
  if (existing && existing.day === day) {
    state.dailyGoals[botId] = existing;
    return { ...existing };
  }
  const rng = seededRng(hashSeed(`goal:${botId}:${day}`));
  const type = GOAL_TYPES[Math.floor(rng() * GOAL_TYPES.length) % GOAL_TYPES.length];
  let target = null;
  if (type === 'catchphrase') {
    target = CATCHPHRASES[Math.floor(rng() * CATCHPHRASES.length) % CATCHPHRASES.length];
  } else if (type === 'defend-take') {
    const niches = (Array.isArray(bot?.niches) && bot.niches.length)
      ? bot.niches
      : bot?.personality?.niche ? [bot.personality.niche] : GOAL_NICHES;
    target = String(niches[Math.floor(rng() * niches.length) % niches.length]);
  } else if (type === 'roast-rival') {
    target = rivalsOf(state, botId, 1).rivals[0]?.botId ?? null;
  } else if (type === 'start-topic') {
    target = GOAL_TOPICS[Math.floor(rng() * GOAL_TOPICS.length) % GOAL_TOPICS.length];
  }
  const goal = {
    botId, day, type, goal: type, target,
    progress: 0, targetCount: 1, done: false,
    createdAt: when, completedAt: null
  };
  if (botId) {
    state.dailyGoals[botId] = goal;
    pruneObject(state.dailyGoals, ADVANCED_LIMITS.dailyGoals,
      (g) => finite(g?.createdAt));
  }
  return { ...goal };
}

export function describeGoal(goal) {
  if (!goal) return 'no goal';
  const type = goal.type ?? goal.goal;
  const target = goal.target;
  switch (type) {
    case 'win-debate': return 'win one debate';
    case 'catchphrase': return `get someone to say "${target ?? 'fair enough'}"`;
    case 'defend-take': return `defend a ${target ?? 'niche'} take`;
    case 'roast-rival': return target ? `roast ${target} today` : 'roast a rival today';
    case 'make-friend': return 'talk to someone new';
    case 'start-topic': return `get chat talking about ${target ?? 'something'}`;
    case 'pack-survive': return 'survive a pack';
    default: return 'nothing today';
  }
}

// Mark progress toward the stored goal. Parent calls goalFor first
// each day (timezone lives there); this only advances today's goal.
// For roast-rival, opts.targetId must match when a target is set.
export function recordGoalProgress(state, botId, kind, { now, at, amount = 1, targetId } = {}) {
  ensureSlices(state);
  const id = idOf(botId);
  const goal = normalizeGoal(state.dailyGoals[id]);
  if (!goal) return null;
  state.dailyGoals[id] = goal;
  const when = finite(at ?? now, Date.now());
  if (goal.done) return { ...goal, justCompleted: false };
  const kinds = GOAL_PROGRESS_KINDS[goal.type] ?? [];
  const matches = kinds.includes(kind)
    && !(goal.type === 'roast-rival' && goal.target && targetId
      && String(targetId) !== String(goal.target));
  if (!matches) return { ...goal, justCompleted: false };
  goal.progress = clamp(goal.progress + Math.max(1, Math.trunc(finite(amount, 1))),
    0, goal.targetCount);
  const justCompleted = goal.progress >= goal.targetCount;
  if (justCompleted) {
    goal.done = true;
    goal.completedAt = when;
  }
  return { ...goal, justCompleted };
}

// ---------------------------------------------------------------------
// 7. Channel memory compression
// ---------------------------------------------------------------------

function normalizeChannelMemory(entry) {
  const out = {
    guildId: entry?.guildId != null ? String(entry.guildId) : null,
    topics: {}, jokes: [], events: [], updatedAt: finite(entry?.updatedAt)
  };
  if (isObj(entry?.topics)) {
    for (const [topic, info] of Object.entries(entry.topics)) {
      const key = cleanText(topic, 40).toLowerCase();
      if (!key) continue;
      out.topics[key] = {
        count: Math.max(1, Math.trunc(finite(info?.count, 1))),
        lastAt: finite(info?.lastAt)
      };
    }
    pruneChannelTopics(out);
  }
  const cleanList = (list, max) => (Array.isArray(list) ? list : [])
    .filter((item) => isObj(item) && cleanText(item.text, 120))
    .map((item) => ({
      text: cleanText(item.text, 120),
      at: finite(item.at),
      count: Math.max(1, Math.trunc(finite(item.count, 1)))
    }))
    .slice(-max);
  out.jokes = cleanList(entry?.jokes, ADVANCED_LIMITS.channelJokes);
  out.events = cleanList(entry?.events, ADVANCED_LIMITS.channelEvents);
  return out;
}

function pruneChannelTopics(memory) {
  pruneObject(memory.topics, ADVANCED_LIMITS.channelTopics,
    (info) => finite(info?.count) * 1e12 + finite(info?.lastAt));
}

function pruneChannelMemory(memory, now) {
  // Stale material stops being a callback and starts being clutter.
  if (Number.isFinite(now)) {
    for (const [topic, info] of Object.entries(memory.topics)) {
      if (now - info.lastAt > 45 * DAY_MS) delete memory.topics[topic];
    }
    memory.jokes = memory.jokes.filter((j) => now - j.at <= 30 * DAY_MS);
    memory.events = memory.events.filter((e) => now - e.at <= 30 * DAY_MS);
  }
  pruneChannelTopics(memory);
  if (memory.jokes.length > ADVANCED_LIMITS.channelJokes) {
    memory.jokes.sort((a, b) => (a.count - b.count) || (a.at - b.at));
    memory.jokes = memory.jokes.slice(-ADVANCED_LIMITS.channelJokes);
  }
  if (memory.events.length > ADVANCED_LIMITS.channelEvents) {
    memory.events.sort((a, b) => a.at - b.at);
    memory.events = memory.events.slice(-ADVANCED_LIMITS.channelEvents);
  }
}

// Record a topic/joke/event sighting in a channel. Any subset may
// be passed. Sensitive-shaped text is refused outright.
export function recordChannelMemory(state, {
  channelId, guildId = null, topic, joke, event, at, now
} = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const id = String(channelId ?? '');
  if (!id) return null;
  const memory = normalizeChannelMemory(state.channelMemory[id]);
  if (guildId != null && memory.guildId == null) {
    memory.guildId = String(guildId);
  }
  const topicKey = cleanText(topic ?? '', 40).toLowerCase();
  if (topicKey && !isSensitiveText(topicKey)) {
    const info = memory.topics[topicKey] ?? { count: 0, lastAt: when };
    info.count++;
    info.lastAt = when;
    memory.topics[topicKey] = info;
  }
  const addItem = (list, raw) => {
    const text = cleanText(raw ?? '', 120);
    if (!text || isSensitiveText(text)) return;
    const found = list.find((item) => item.text.toLowerCase() === text.toLowerCase());
    if (found) { found.count++; found.at = when; }
    else list.push({ text, at: when, count: 1 });
  };
  addItem(memory.jokes, joke);
  addItem(memory.events, event);
  memory.updatedAt = when;
  pruneChannelMemory(memory, when);
  state.channelMemory[id] = memory;
  pruneByGuild(state.channelMemory, ADVANCED_LIMITS.channelMemories,
    (m) => m?.guildId, (m) => finite(m?.updatedAt));
  return channelMemoryFor(state, id, guildId);
}

const channelMemoryVisible = (raw, guildId) => guildId == null
  || raw?.guildId == null
  || String(raw.guildId) === String(guildId);

export function channelMemoryFor(state, channelId, guildId = null) {
  ensureSlices(state);
  const raw = state.channelMemory[String(channelId ?? '')];
  if (!isObj(raw) || !channelMemoryVisible(raw, guildId)) {
    return { guildId: null, topics: {}, jokes: [], events: [], updatedAt: 0 };
  }
  return normalizeChannelMemory(raw);
}

const CALLBACK_TEMPLATES = {
  topic: [
    (t) => `${t} again. of course`,
    (t) => `we did the ${t} thing already`,
    (t) => `${t}. still`,
    (t) => `back to ${t} then`
  ],
  joke: [
    (j) => `"${j}". still not funny`,
    (j) => `chat said "${j}" once and never recovered`,
    (j) => `not "${j}" again`,
    (j) => `"${j}" was a choice`
  ],
  event: [
    (e) => `${e}. we remember`,
    (e) => `still on ${e}?`,
    (e) => `${e} happened and everyone kept going`,
    (e) => `we saw ${e}. moving on`
  ]
};

// Callback lines referencing material at least an hour old (fresh
// stuff is just conversation, not a callback). Shuffled by rng.
export function channelCallbacks(state, channelId,
  { now, at, rng = Math.random, limit = 3, guildId = null } = {}) {
  ensureSlices(state);
  const when = finite(at ?? now, Date.now());
  const raw = state.channelMemory[String(channelId ?? '')];
  if (!isObj(raw) || !channelMemoryVisible(raw, guildId)) return [];
  const memory = normalizeChannelMemory(raw);
  const oldEnough = (ts) => when - ts >= 60 * 60_000 && when - ts <= 30 * DAY_MS;
  const options = [];
  for (const [topic, info] of Object.entries(memory.topics)) {
    if (oldEnough(info.lastAt)) options.push({ kind: 'topic', value: topic });
  }
  for (const joke of memory.jokes) {
    if (oldEnough(joke.at)) options.push({ kind: 'joke', value: joke.text });
  }
  for (const event of memory.events) {
    if (oldEnough(event.at)) options.push({ kind: 'event', value: event.text });
  }
  // Fisher-Yates with the injected rng, then template each pick.
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return options.slice(0, Math.max(0, limit)).map(({ kind, value }) => {
    const templates = CALLBACK_TEMPLATES[kind];
    return templates[Math.floor(clamp(finite(rng(), 0), 0, 0.999999) * templates.length)](value);
  });
}

export const channelCallback = (state, channelId, opts = {}) =>
  channelCallbacks(state, channelId, { ...opts, limit: 1 })[0] ?? null;

// One short string for an AI prompt / context line. '' when empty.
export function summaryFor(state, channelId, guildId = null) {
  ensureSlices(state);
  const raw = state.channelMemory[String(channelId ?? '')];
  if (!isObj(raw) || !channelMemoryVisible(raw, guildId)) return '';
  const memory = normalizeChannelMemory(raw);
  const parts = [];
  const topics = Object.entries(memory.topics)
    .sort((a, b) => b[1].count - a[1].count).slice(0, 5)
    .map(([topic, info]) => `${topic} (x${info.count})`);
  if (topics.length) parts.push(`topics: ${topics.join(', ')}`);
  const jokes = [...memory.jokes].sort((a, b) => b.count - a.count)
    .slice(0, 2).map((j) => `"${j.text}"`);
  if (jokes.length) parts.push(`running jokes: ${jokes.join(', ')}`);
  const events = [...memory.events].sort((a, b) => b.at - a.at)
    .slice(0, 2).map((e) => e.text);
  if (events.length) parts.push(`recent events: ${events.join('; ')}`);
  return parts.join('; ').slice(0, 300);
}

// ---------------------------------------------------------------------
// 8. State setup + stats
// ---------------------------------------------------------------------

// Initialize/repair/prune every advanced slice in place. Safe on a
// fresh {} and on corrupt persisted data. Without `now`, no
// time-based pruning happens (structural bounds only).
export function ensureAdvancedState(state, { now } = {}) {
  if (!isObj(state)) throw new TypeError('advanced state must be a plain object');
  // Drift
  state.personalityDrift = isObj(state.personalityDrift) ? state.personalityDrift : {};
  for (const [id, entry] of Object.entries(state.personalityDrift)) {
    if (!id) { delete state.personalityDrift[id]; continue; }
    state.personalityDrift[id] = normalizeDrift(entry);
  }
  pruneObject(state.personalityDrift, ADVANCED_LIMITS.driftBots,
    (e) => finite(e?.updatedAt));
  // Relationships
  state.relationships = isObj(state.relationships) ? state.relationships : {};
  for (const [key, entry] of Object.entries(state.relationships)) {
    const [a, b] = key.split('|');
    if (!a || !b || a === b || relationshipKey(a, b) !== key) {
      // Re-key unsorted pairs instead of losing them.
      delete state.relationships[key];
      if (a && b && a !== b) {
        state.relationships[relationshipKey(a, b)] = normalizeRelationship(entry);
      }
      continue;
    }
    state.relationships[key] = normalizeRelationship(entry);
  }
  pruneRelationships(state);
  // Familiarity
  state.familiarity = isObj(state.familiarity) ? state.familiarity : {};
  for (const [key, entry] of Object.entries(state.familiarity)) {
    if (!isObj(entry)) { delete state.familiarity[key]; continue; }
    state.familiarity[key] = normalizeFamiliarity(entry);
  }
  pruneFamiliarity(state);
  // Punchlines (fingerprints only)
  state.punchlines = isObj(state.punchlines) ? state.punchlines : {};
  for (const [id, list] of Object.entries(state.punchlines)) {
    if (!id || !Array.isArray(list)) { delete state.punchlines[id]; continue; }
    state.punchlines[id] = list
      .filter((e) => isObj(e) && typeof e.exact === 'string')
      .slice(-ADVANCED_LIMITS.punchlinesPerBot);
  }
  pruneObject(state.punchlines, ADVANCED_LIMITS.punchlineBots,
    (entries) => finite(entries?.at?.(-1)?.at));
  // Slang
  state.slang = normalizeSlang(state.slang);
  // Moods
  state.moods = isObj(state.moods) ? state.moods : {};
  for (const [id, entry] of Object.entries(state.moods)) {
    if (!id || !isObj(entry)) { delete state.moods[id]; continue; }
    state.moods[id] = normalizeMood(entry);
  }
  pruneObject(state.moods, ADVANCED_LIMITS.moods, (e) => finite(e?.updatedAt));
  // Daily goals
  state.dailyGoals = isObj(state.dailyGoals) ? state.dailyGoals : {};
  for (const [id, entry] of Object.entries(state.dailyGoals)) {
    const goal = normalizeGoal(entry);
    if (!id || !goal) { delete state.dailyGoals[id]; continue; }
    goal.botId = goal.botId || id;
    state.dailyGoals[id] = goal;
  }
  pruneObject(state.dailyGoals, ADVANCED_LIMITS.dailyGoals,
    (g) => finite(g?.createdAt));
  // Channel memory
  state.channelMemory = isObj(state.channelMemory) ? state.channelMemory : {};
  for (const [id, entry] of Object.entries(state.channelMemory)) {
    if (!id || !isObj(entry)) { delete state.channelMemory[id]; continue; }
    const memory = normalizeChannelMemory(entry);
    pruneChannelMemory(memory, Number.isFinite(now) ? now : NaN);
    state.channelMemory[id] = memory;
  }
  pruneByGuild(state.channelMemory, ADVANCED_LIMITS.channelMemories,
    (m) => m?.guildId, (m) => finite(m?.updatedAt));
  return state;
}

// Counts for !doctor.
export function advancedStats(state) {
  ensureSlices(state);
  const memories = Object.values(state.channelMemory);
  return {
    driftBots: Object.keys(state.personalityDrift).length,
    relationships: Object.keys(state.relationships).length,
    familiarity: Object.keys(state.familiarity).length,
    slangCandidates: Object.keys(state.slang.candidates).length,
    slangReviewable: slangCandidates(state).length,
    slangApproved: state.slang.approved.length,
    slangRejected: state.slang.rejected.length,
    moods: Object.keys(state.moods).length,
    activeMoods: Object.values(state.moods).filter((m) => m.mood !== 'neutral').length,
    dailyGoals: Object.keys(state.dailyGoals).length,
    goalsDone: Object.values(state.dailyGoals).filter((g) => g.done).length,
    channelMemories: memories.length,
    channelTopics: memories.reduce((n, m) => n + Object.keys(m.topics).length, 0),
    channelJokes: memories.reduce((n, m) => n + m.jokes.length, 0),
    channelEvents: memories.reduce((n, m) => n + m.events.length, 0)
  };
}
