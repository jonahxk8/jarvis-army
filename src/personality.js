// Personalities — pure, no I/O.
//
// Every bot gets a real, distinct personality instead of the same
// slang voice with a different tail chance. A bot with no stored
// personality is seeded from its label/id (stable across restarts,
// different bot = different archetype + jittered traits), so the
// existing army diverges immediately with zero setup.
//
// Stored shape (what a parent may persist on bot.personality): a
// PARTIAL override, e.g.
//   { archetype: 'dry', mean: 0.8, typing: 'terse',
//     drift: { mean: 0.12, slang: -0.05 } }
// personalityFor(bot) merges: archetype base -> stored overrides ->
// drift (evolution offsets, each clamped to +/-0.25 so the bot stays
// recognizably itself), final traits clamped 0..1.
//
// Numeric traits are 0..1 everywhere in profiles. Inputs also accept
// the 0..100 scale (anything > 1 is read as a percentage, so 50 and
// 0.5 mean the same; 1 means max, not 1%).

import { hashSeed, seededRng } from './util.js';
import { stripSlurs } from './safety.js';
import { DIALECTS, DIALECT_IDS } from './dialects.js';

export { DIALECTS, DIALECT_IDS };

export const NUMERIC_TRAITS = Object.freeze(
  ['slang', 'profanity', 'mean', 'energy', 'emoji', 'opinion']);
export const TYPING_STYLES = Object.freeze(
  ['lowercase-no-periods', 'proper-ish', 'caps-when-hyped', 'terse', 'rambler']);
export const LENGTHS = Object.freeze(['short', 'medium', 'long']);
export const HUMOR_STYLES = Object.freeze(
  ['dry', 'deadpan', 'sarcastic', 'goofy', 'chaotic', 'observational',
   'self-deprecating', 'roast']);
export const BANTER_ROLES = Object.freeze(
  ['instigator', 'reactor', 'hype', 'deadpan']);
export const DRIFT_LIMIT = 0.25;
// Combinatorial axes: archetype x humor x typing x length x role
// x dialect x debate style x greeting style x vocab quirk x
// warmth x chaos. Space provably > 10,000 (see personalitySpace).
export const DEBATE_STYLES = Object.freeze(
  ['socratic', 'blunt', 'receipts', 'devils-advocate', 'calm', 'chaotic']);
export const GREETING_STYLES = Object.freeze(
  ['dry', 'warm', 'loud', 'minimal', 'dialect-heavy']);
export const VOCAB_QUIRKS = Object.freeze(
  ['none', 'sports-metaphors', 'food-metaphors', 'gaming-terms',
   'movie-refs', 'money-talk', 'school-refs', 'weather-talk']);
export const WARMTH_LEVELS = Object.freeze(['cold', 'neutral', 'warm']);
export const CHAOS_LEVELS = Object.freeze(['stable', 'spicy', 'feral']);
export function personalitySpace() {
  return ARCHETYPES.length * HUMOR_STYLES.length
    * TYPING_STYLES.length * LENGTHS.length * BANTER_ROLES.length
    * DIALECT_IDS.length * DEBATE_STYLES.length
    * GREETING_STYLES.length * VOCAB_QUIRKS.length
    * WARMTH_LEVELS.length * CHAOS_LEVELS.length;
}

// slang/profanity/mean/energy/emoji/opinion: 0..1 tendencies.
// niches use trends.js niche ids so replyLine can match them.
export const ARCHETYPES = Object.freeze([
  {
    id: 'chill', label: 'chill', blurb: 'low-key, unbothered, hard to rile up',
    slang: 0.45, profanity: 0.15, mean: 0.2, energy: 0.35, emoji: 0.02, opinion: 0.4,
    typing: 'lowercase-no-periods', length: 'medium', humor: 'observational',
    role: 'reactor', address: 'bro', niches: ['music', 'food'],
    catchphrases: ['im straight', 'we good', 'it is what it is'],
    topics: ['sleep schedules', 'food runs', 'the playlist', 'doing nothing on purpose']
  },
  {
    id: 'hyper', label: 'hyper', blurb: 'loud, fast, reacts to everything at full volume',
    slang: 0.85, profanity: 0.35, mean: 0.35, energy: 0.95, emoji: 0.08, opinion: 0.7,
    typing: 'caps-when-hyped', length: 'short', humor: 'chaotic',
    role: 'hype', address: 'chat', niches: ['streaming', 'gaming'],
    catchphrases: ['WAIT', 'nah thats crazy', 'clip it'],
    topics: ['clips', 'the vc', 'who is awake', 'whatever just happened']
  },
  {
    id: 'dry', label: 'dry', blurb: 'deadpan one-liners, allergic to enthusiasm',
    slang: 0.15, profanity: 0.2, mean: 0.6, energy: 0.25, emoji: 0, opinion: 0.65,
    typing: 'terse', length: 'short', humor: 'deadpan',
    role: 'deadpan', address: '', niches: ['tech', 'school'],
    catchphrases: ['noted', 'sure', 'riveting'],
    topics: ['the wifi', 'people being late', 'group projects']
  },
  {
    id: 'mean-girl', label: 'mean girl', blurb: 'sweet tone, knife underneath, clocks everything',
    slang: 0.65, profanity: 0.45, mean: 0.85, energy: 0.65, emoji: 0.04, opinion: 0.9,
    typing: 'lowercase-no-periods', length: 'short', humor: 'sarcastic',
    role: 'instigator', address: 'bestie', niches: ['fashion', 'streaming'],
    catchphrases: ['be serious', 'thats embarrassing for you', 'oh. ok'],
    topics: ['fits', 'who said what', 'screenshots', 'the group chat']
  },
  {
    id: 'gym-bro', label: 'gym bro', blurb: 'everything is a workout metaphor, protein first',
    slang: 0.55, profanity: 0.3, mean: 0.35, energy: 0.8, emoji: 0.03, opinion: 0.6,
    typing: 'caps-when-hyped', length: 'short', humor: 'goofy',
    role: 'hype', address: 'bro', niches: ['gym', 'food'],
    catchphrases: ['light weight', 'protein first', 'one more rep'],
    topics: ['leg day', 'protein', 'prs', 'who skipped the gym']
  },
  {
    id: 'anime-nerd', label: 'anime nerd', blurb: 'long takes, arc rankings, power-scaling brain',
    slang: 0.5, profanity: 0.15, mean: 0.25, energy: 0.6, emoji: 0.03, opinion: 0.85,
    typing: 'rambler', length: 'long', humor: 'observational',
    role: 'reactor', address: '', niches: ['anime', 'gaming'],
    catchphrases: ['the manga did it better', 'power scaling says otherwise', 'that episode tho'],
    topics: ['new episodes', 'best arc ever', 'sub vs dub', 'openings']
  },
  {
    id: 'quiet-observer', label: 'quiet observer', blurb: 'barely talks, lands one line, disappears',
    slang: 0.2, profanity: 0.05, mean: 0.3, energy: 0.15, emoji: 0, opinion: 0.35,
    typing: 'terse', length: 'short', humor: 'dry',
    role: 'deadpan', address: '', niches: ['music', 'tech'],
    catchphrases: ['saw that coming', 'mm', 'anyway'],
    topics: ['the playlist', 'battery percentages', 'who is actually online']
  },
  {
    id: 'instigator', label: 'instigator', blurb: 'starts the argument, then watches it burn',
    slang: 0.7, profanity: 0.55, mean: 0.8, energy: 0.85, emoji: 0.04, opinion: 0.8,
    typing: 'lowercase-no-periods', length: 'short', humor: 'roast',
    role: 'instigator', address: 'twin', niches: ['gaming', 'sports'],
    catchphrases: ['say it with your chest', 'chat he said what', 'explain that take'],
    topics: ['hot takes', 'who is washed', 'ranked', 'receipts']
  },
  {
    id: 'wholesome-real', label: 'wholesome but real', blurb: 'actually checks on people, no poster quotes',
    slang: 0.3, profanity: 0.05, mean: 0.05, energy: 0.45, emoji: 0.02, opinion: 0.4,
    typing: 'proper-ish', length: 'medium', humor: 'goofy',
    role: 'reactor', address: '', niches: ['food', 'school'],
    catchphrases: ['you eaten yet', 'text me when you get home', 'drink some water'],
    topics: ['food runs', 'sleep', 'who hasnt eaten', 'the weekend']
  },
  {
    id: 'ovo', label: 'OVO', blurb: 'Toronto smooth, caption energy, defends Drake on sight',
    slang: 0.6, profanity: 0.25, mean: 0.35, energy: 0.55, emoji: 0.02, opinion: 0.85,
    typing: 'lowercase-no-periods', length: 'short', humor: 'observational',
    role: 'reactor', address: 'fam', niches: ['music', 'fashion'],
    catchphrases: ['started from the bottom', '6ix side', 'owl talk', 'more life'],
    topics: ['drake', 'toronto', 'the 6ix', 'caption game', 'ovo fest']
  },
  {
    id: 'cuffem', label: 'cuffem', blurb: 'streamer chaos energy, chat-brained, crashout humor, always clipping',
    slang: 0.9, profanity: 0.6, mean: 0.55, energy: 0.95, emoji: 0.05, opinion: 0.8,
    typing: 'caps-when-hyped', length: 'short', humor: 'chaotic',
    role: 'instigator', address: 'gang', niches: ['streaming', 'gaming'],
    catchphrases: ['chat clip that', 'you not like that gang', 'im a monster', 'we both jesters gang', 'get your bread up'],
    topics: ['the stream', 'clips', 'chat being weird', 'who getting banned']
  },
  {
    id: 'degenerate-gamer', label: 'degenerate gamer', blurb: 'ranked at 3am, swears at the lobby, never logs off',
    slang: 0.9, profanity: 0.8, mean: 0.65, energy: 0.75, emoji: 0.05, opinion: 0.75,
    typing: 'lowercase-no-periods', length: 'short', humor: 'chaotic',
    role: 'instigator', address: 'bro', niches: ['gaming', 'streaming'],
    catchphrases: ['one more game', 'queue it', 'my teammates sold'],
    topics: ['ranked', 'the lobby', 'ping', 'one more game']
  }
]);
export const ARCHETYPE_IDS = Object.freeze(ARCHETYPES.map((a) => a.id));
const ARCHETYPE_BY_ID = new Map(ARCHETYPES.map((a) => [a.id, a]));

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const round3 = (n) => Math.round(n * 1000) / 1000;

// 0..1 stays, 1< x <=100 reads as a percentage. NaN/garbage -> null.
export function normalizeTraitValue(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n < 0 || n > 100) return null;
  return round3(clamp01(n > 1 ? n / 100 : n));
}

const TRAIT_ALIASES = {
  slang: 'slang', slangdensity: 'slang',
  profanity: 'profanity', profanitylevel: 'profanity', swearing: 'profanity',
  mean: 'mean', meanness: 'mean', meanlevel: 'mean',
  energy: 'energy', emoji: 'emoji', emojitendency: 'emoji',
  opinion: 'opinion', opinionstrength: 'opinion',
  archetype: 'archetype', archetypeid: 'archetype', type: 'archetype',
  typing: 'typing', typingstyle: 'typing',
  length: 'length', messagelength: 'length', lengthtendency: 'length',
  humor: 'humor', humour: 'humor', humorstyle: 'humor',
  role: 'role', banterrole: 'role',
  address: 'address', addressword: 'address',
  catchphrase: 'catchphrases', catchphrases: 'catchphrases',
  niche: 'niches', niches: 'niches', interests: 'niches',
  topic: 'topics', topics: 'topics', drift: 'drift',
  dialect: 'dialect', region: 'dialect', city: 'dialect',
  debatestyle: 'debateStyle', greetingstyle: 'greetingStyle',
  vocabquirk: 'vocabQuirk', warmth: 'warmth', chaos: 'chaos'
};
const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
export const canonicalTrait = (trait) => TRAIT_ALIASES[squash(trait)] ?? null;

const ENUMS = {
  typing: {
    values: TYPING_STYLES,
    aliases: {
      lowercase: 'lowercase-no-periods', lowercasenoperiods: 'lowercase-no-periods',
      proper: 'proper-ish', properish: 'proper-ish',
      caps: 'caps-when-hyped', capswhenhyped: 'caps-when-hyped',
      terse: 'terse', rambler: 'rambler', rambly: 'rambler'
    }
  },
  length: {
    values: LENGTHS,
    aliases: { short: 'short', terse: 'short', medium: 'medium', normal: 'medium', long: 'long', rambler: 'long' }
  },
  humor: {
    values: HUMOR_STYLES,
    aliases: Object.fromEntries(HUMOR_STYLES.map((h) => [squash(h), h]))
  },
  role: {
    values: BANTER_ROLES,
    aliases: Object.fromEntries(BANTER_ROLES.map((r) => [squash(r), r]))
  },
  dialect: {
    values: DIALECT_IDS,
    aliases: Object.fromEntries(DIALECT_IDS.map((d) => [squash(d), d]))
  },
  debateStyle: {
    values: DEBATE_STYLES,
    aliases: Object.fromEntries(DEBATE_STYLES.map((d) => [squash(d), d]))
  },
  greetingStyle: {
    values: GREETING_STYLES,
    aliases: Object.fromEntries(GREETING_STYLES.map((d) => [squash(d), d]))
  },
  vocabQuirk: {
    values: VOCAB_QUIRKS,
    aliases: Object.fromEntries(VOCAB_QUIRKS.map((d) => [squash(d), d]))
  },
  warmth: {
    values: WARMTH_LEVELS,
    aliases: Object.fromEntries(WARMTH_LEVELS.map((d) => [squash(d), d]))
  },
  chaos: {
    values: CHAOS_LEVELS,
    aliases: Object.fromEntries(CHAOS_LEVELS.map((d) => [squash(d), d]))
  }
};
function normalizeEnum(kind, value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (ENUMS[kind].values.includes(v)) return v;
  return ENUMS[kind].aliases[squash(value)] ?? null;
}

const cleanList = (value, maxItems, maxLen) => {
  const arr = Array.isArray(value) ? value
    : typeof value === 'string' && value.trim() ? [value] : [];
  const out = [];
  for (const item of arr) {
    const s = String(item ?? '').trim().slice(0, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};

// Drift: evolution offsets per numeric trait, each clamped to
// +/-DRIFT_LIMIT so a bot can get meaner/slangier over time without
// becoming a different bot. Garbage keys/values are dropped.
export function normalizeDrift(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const trait = canonicalTrait(key);
    if (!NUMERIC_TRAITS.includes(trait)) continue;
    const n = typeof value === 'string' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) continue;
    // Drift is always in 0..1 units (never percent): 12 means +12
    // points only if it fits the limit, otherwise it clamps.
    const scaled = Math.abs(n) > 1 ? n / 100 : n;
    const clamped = round3(Math.min(DRIFT_LIMIT, Math.max(-DRIFT_LIMIT, scaled)));
    if (clamped !== 0) out[trait] = clamped;
  }
  return out;
}

// Sanitize a stored personality override into canonical stored shape.
// Unknown/invalid fields are dropped, never thrown on: state files
// outlive code. `bot` is accepted for signature symmetry/future use.
export function normalizePersonality(raw, bot = null) {
  void bot;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const trait = canonicalTrait(key);
    if (!trait) continue;
    if (NUMERIC_TRAITS.includes(trait)) {
      const n = normalizeTraitValue(value);
      if (n !== null) out[trait] = n;
    } else if (trait === 'archetype') {
      const id = String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
      if (ARCHETYPE_BY_ID.has(id)) out.archetype = id;
    } else if (ENUMS[trait]) {
      const v = normalizeEnum(trait, value);
      if (v) out[trait] = v;
    } else if (trait === 'address') {
      if (typeof value === 'string') out.address = value.trim().slice(0, 20);
    } else if (trait === 'catchphrases') {
      const list = cleanList(value, 5, 60);
      if (list.length) out.catchphrases = list;
    } else if (trait === 'niches') {
      const list = cleanList(value, 4, 30).map((s) => s.toLowerCase());
      if (list.length) out.niches = list;
    } else if (trait === 'topics') {
      const list = cleanList(value, 6, 60);
      if (list.length) out.topics = list;
    } else if (trait === 'drift') {
      const drift = normalizeDrift(value);
      if (Object.keys(drift).length) out.drift = drift;
    }
  }
  return out;
}

const botKey = (bot) => (typeof bot === 'string' ? bot
  : `${bot?.label ?? bot?.displayName ?? ''}:${bot?.id ?? ''}`);
const botLabel = (bot) => (typeof bot === 'string' ? bot
  : bot?.label ?? bot?.displayName ?? 'jarvis');
const storedOf = (bot) => normalizePersonality(
  bot && typeof bot === 'object' ? bot.personality : null, bot);

// Full resolved profile for a bot (string label or record). Seeded
// bots get small per-trait jitter so two bots sharing an archetype
// still differ; once a stored override exists the archetype base is
// exact and overrides/drift are the only deltas (predictable for
// whoever set them).
export function personalityFor(bot) {
  const seed = hashSeed(botKey(bot));
  const stored = storedOf(bot);
  const hasStored = Object.keys(stored).length > 0;
  // FNV low bits cluster on similar labels (bot1, bot2...), so run
  // the seed through a splitmix finalizer before picking.
  let mix = seed >>> 0;
  mix = Math.imul(mix ^ (mix >>> 16), 0x21f0aaad);
  mix = Math.imul(mix ^ (mix >>> 15), 0x735a2d97);
  mix = (mix ^ (mix >>> 15)) >>> 0;
  const archetype = ARCHETYPE_BY_ID.get(stored.archetype)
    ?? ARCHETYPES[mix % ARCHETYPES.length];

  const base = {};
  const jitter = seededRng(seed ^ 0x9e3779b9);
  for (const trait of NUMERIC_TRAITS) {
    let v = archetype[trait];
    if (!hasStored) v = clamp01(v + (jitter() - 0.5) * (trait === 'emoji' ? 0.05 : 0.16));
    if (stored[trait] !== undefined) v = stored[trait];
    base[trait] = round3(v);
  }
  const drift = stored.drift ?? {};
  const traits = {};
  for (const trait of NUMERIC_TRAITS) {
    traits[trait] = round3(clamp01(base[trait] + (drift[trait] ?? 0)));
  }

  const axisRng = seededRng(seed ^ 0x51ab);
  const pickAxis = (arr) => arr[Math.floor(axisRng() * arr.length) % arr.length];
  const axes = {
    dialect: stored.dialect ?? pickAxis(DIALECT_IDS),
    debateStyle: stored.debateStyle ?? pickAxis(DEBATE_STYLES),
    greetingStyle: stored.greetingStyle ?? pickAxis(GREETING_STYLES),
    vocabQuirk: stored.vocabQuirk ?? pickAxis(VOCAB_QUIRKS),
    warmth: stored.warmth ?? pickAxis(WARMTH_LEVELS),
    chaos: stored.chaos ?? pickAxis(CHAOS_LEVELS)
  };
  const typing = stored.typing ?? archetype.typing;
  const length = stored.length ?? archetype.length;
  const humor = stored.humor ?? archetype.humor;
  const role = stored.role ?? archetype.role;
  const address = stored.address ?? archetype.address;
  return {
    // identity
    label: botLabel(bot),
    seed,
    archetype: archetype.id,
    archetypeId: archetype.id,
    archetypeLabel: archetype.label,
    blurb: archetype.blurb,
    name: archetype.id, // legacy profileFor field
    // numeric traits (drift applied) + pre-drift base + drift itself
    ...traits,
    base,
    drift: { ...drift },
    // style
    typing, typingStyle: typing,
    length, messageLength: length,
    humor, humorStyle: humor,
    role, banterRole: role,
    address, addressWord: address,
    ...axes,
    dialectLabel: DIALECTS[axes.dialect]?.label ?? axes.dialect,
    niches: stored.niches ?? [...archetype.niches],
    interests: stored.niches ?? [...archetype.niches],
    catchphrases: stored.catchphrases ?? [...archetype.catchphrases],
    topics: stored.topics ?? [...archetype.topics],
    // legacy profileFor fields other modules may still read
    tailChance: round3(0.05 + traits.slang * 0.15),
    roast: traits.mean,
    hype: traits.energy,
    stored
  };
}

// A fresh stored-shape personality with a DIFFERENT archetype than
// the bot currently resolves to, traits jittered around that
// archetype and baked in. Drift is cleared: a reroll is a new bot,
// not an evolved one. Pass a seed for deterministic rerolls.
export function rerollPersonality(bot, seed = null) {
  const current = personalityFor(bot).archetype;
  const rng = seed === null || seed === undefined
    ? Math.random : seededRng(typeof seed === 'number' ? seed : hashSeed(String(seed)));
  const pool = ARCHETYPES.filter((a) => a.id !== current);
  const next = pool[Math.floor(rng() * pool.length) % pool.length];
  const out = { archetype: next.id };
  for (const trait of NUMERIC_TRAITS) {
    out[trait] = round3(clamp01(next[trait] + (rng() - 0.5) * (trait === 'emoji' ? 0.05 : 0.16)));
  }
  out.typing = next.typing;
  out.length = next.length;
  out.humor = next.humor;
  out.role = next.role;
  out.address = next.address;
  out.catchphrases = [...next.catchphrases];
  out.niches = [...next.niches];
  out.topics = [...next.topics];
  out.dialect = DIALECT_IDS[Math.floor(rng() * DIALECT_IDS.length) % DIALECT_IDS.length];
  out.debateStyle = DEBATE_STYLES[Math.floor(rng() * DEBATE_STYLES.length) % DEBATE_STYLES.length];
  out.greetingStyle = GREETING_STYLES[Math.floor(rng() * GREETING_STYLES.length) % GREETING_STYLES.length];
  out.vocabQuirk = VOCAB_QUIRKS[Math.floor(rng() * VOCAB_QUIRKS.length) % VOCAB_QUIRKS.length];
  out.warmth = WARMTH_LEVELS[Math.floor(rng() * WARMTH_LEVELS.length) % WARMTH_LEVELS.length];
  out.chaos = CHAOS_LEVELS[Math.floor(rng() * CHAOS_LEVELS.length) % CHAOS_LEVELS.length];
  return out;
}

// Set one trait on a bot's stored personality. Returns
// { ok, personality (new stored shape), error } and never mutates
// the bot record — the caller persists `personality`.
// Drift is preserved (explicit tweaks don't erase evolution);
// changing archetype drops the other trait overrides so the new
// archetype actually shows, but still keeps drift.
export function setPersonalityTrait(bot, trait, value) {
  const fail = (error) => ({ ok: false, personality: storedOf(bot), error });
  const key = canonicalTrait(trait);
  if (!key || key === 'drift') {
    return fail(`unknown trait "${trait}" (try: archetype, ${NUMERIC_TRAITS.join(', ')}, typing, length, humor, role)`);
  }
  const current = storedOf(bot);
  if (key === 'archetype') {
    const id = String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (!ARCHETYPE_BY_ID.has(id)) {
      return fail(`unknown archetype "${value}" (try: ${ARCHETYPE_IDS.join(', ')})`);
    }
    const next = { archetype: id };
    if (current.drift) next.drift = current.drift;
    return { ok: true, personality: next, error: null };
  }
  if (NUMERIC_TRAITS.includes(key)) {
    const n = normalizeTraitValue(value);
    if (n === null) return fail(`${key} must be 0-1 or 0-100, got "${value}"`);
    return { ok: true, personality: { ...current, [key]: n }, error: null };
  }
  if (ENUMS[key]) {
    const v = normalizeEnum(key, value);
    if (!v) return fail(`${key} must be one of: ${ENUMS[key].values.join(', ')}`);
    return { ok: true, personality: { ...current, [key]: v }, error: null };
  }
  if (key === 'address') {
    if (typeof value !== 'string' || value.length > 20) {
      return fail('address must be a short word (or empty for none)');
    }
    return { ok: true, personality: { ...current, address: value.trim() }, error: null };
  }
  // catchphrases / niches / topics: string or list.
  const list = cleanList(value, key === 'niches' ? 4 : 6, 60);
  if (!list.length) return fail(`${key} needs at least one non-empty value`);
  return {
    ok: true,
    personality: { ...current, [key]: key === 'niches' ? list.map((s) => s.toLowerCase()) : list },
    error: null
  };
}

const DRIFT_WORDS = {
  mean: ['meaner', 'nicer'], slang: ['slangier', 'plainer'],
  profanity: ['swears more', 'swears less'], energy: ['more wired', 'calmer'],
  emoji: ['more emoji', 'less emoji'], opinion: ['more opinionated', 'less opinionated']
};
const pct = (n) => `${Math.round(n * 100)}%`;

// Human-readable one-liner (panel / command output). Accepts a
// resolved profile or a bot record/string.
export function describePersonality(profileOrBot) {
  const p = profileOrBot && typeof profileOrBot === 'object' && profileOrBot.archetypeId
    ? profileOrBot : personalityFor(profileOrBot);
  const parts = [
    `${p.archetypeLabel} (${p.role}, ${p.typing}, ${p.length} messages, ${p.humor} humor)`,
    `slang ${pct(p.slang)}, mean ${pct(p.mean)}, profanity ${pct(p.profanity)}, energy ${pct(p.energy)}, emoji ${pct(p.emoji)}, opinions ${pct(p.opinion)}`,
    p.address ? `calls people "${p.address}"` : 'no address word',
    p.niches?.length ? `into ${p.niches.join(', ')}` : null,
    p.catchphrases?.length ? `catchphrase: "${p.catchphrases[0]}"` : null,
    p.dialect ? `dialect ${p.dialectLabel ?? p.dialect}, debate ${p.debateStyle}, greeting ${p.greetingStyle}, warmth ${p.warmth}, chaos ${p.chaos}` : null
  ];
  const driftBits = NUMERIC_TRAITS
    .filter((t) => Math.abs(p.drift?.[t] ?? 0) >= 0.03)
    .map((t) => {
      const d = p.drift[t];
      const word = DRIFT_WORDS[t][d > 0 ? 0 : 1];
      return t === 'mean'
        ? `${word} than base ${d > 0 ? '+' : ''}${d.toFixed(2)}`
        : `${word} than base (${d > 0 ? '+' : ''}${d.toFixed(2)})`;
    });
  if (driftBits.length) parts.push(`drifted: ${driftBits.join(', ')}`);
  return parts.filter(Boolean).join(' — ');
}

const level = (n) => (n < 0.2 ? 'barely any' : n < 0.45 ? 'a little'
  : n < 0.7 ? 'a fair amount of' : 'a lot of');

// Prompt block for the optional AI path. Written as behaviour, not
// stats, and explicitly anti-corny: the failure mode being fixed is
// assistant/Hallmark/forced-slang voice.
export function personalityPrompt(profileOrBot) {
  const p = profileOrBot && typeof profileOrBot === 'object' && profileOrBot.archetypeId
    ? profileOrBot : personalityFor(profileOrBot);
  const typingLine = {
    'lowercase-no-periods': 'Type in lowercase, skip the final period, fragments are fine.',
    'proper-ish': 'Type like a normal person: capital first letter, real punctuation, still casual.',
    'caps-when-hyped': 'Lowercase normally, but when you are hyped or shocked a few words go ALL CAPS.',
    terse: 'Very short messages. A few words, lowercase, no period. You do not explain yourself.',
    rambler: 'You ramble a bit: lowercase, extra clauses, trailing thoughts, still one message.'
  }[p.typing];
  const lines = [
    `Your personality: ${p.archetypeLabel} — ${p.blurb}. Banter role: ${p.role}. Humor: ${p.humor}.`,
    typingLine,
    `Message length: ${p.length}. Slang: ${level(p.slang)} slang, used naturally, never forced into every line.`,
    p.profanity < 0.15
      ? 'You basically never swear.'
      : `Swearing: ${level(p.profanity)}, only when it fits (roasting, shocked, laughing) — never when someone is sad or venting.`,
    p.mean < 0.2
      ? 'You are not mean. Teasing stays gentle.'
      : p.mean < 0.55
        ? 'You tease like a friend: sharp sometimes, not cruel.'
        : 'You are genuinely mean when roasting or clapping back: disrespectful about what people say and do, never slurs or protected traits, never when someone is actually down.',
    `Energy: ${level(p.energy)}. Opinions: ${p.opinion >= 0.65 ? 'strong, you pick a side and defend it' : p.opinion >= 0.4 ? 'you have takes but can shrug' : 'weak, you mostly react to other people'}.`,
    p.emoji < 0.01 ? 'No emojis, ever.' : 'Emojis almost never; one skull/laugh emoji on a genuinely funny line at most.',
    p.address ? `You sometimes call people "${p.address}". Not every message.` : null,
    p.niches?.length ? `You actually care about: ${p.niches.join(', ')}. Bring it up when it fits, dont force it.` : null,
    p.topics?.length ? `Topics you bring up yourself: ${p.topics.join(', ')}.` : null,
    p.catchphrases?.length ? `Catchphrases you drop rarely (most messages have none): ${p.catchphrases.map((c) => `"${c}"`).join(', ')}.` : null,
    'Anti-corny rules, hard: nothing dorky, nothing a brand account or school assembly would say. No motivational posters, no "sending strength", no assistant voice, no perfect-grammar paragraphs, no slang salad (at most one slang token, most messages have none), no emoji spam, no XD/uwu/rawr, no forced meme-speak, no brainrot or outdated slang used sincerely (never rizz, mid, slay, bet, no cap, based, bruh, vibe check, sheesh, bussin, demure, its giving, periodt, gyatt, skibidi), no over-explained jokes, no cringe roleplay. Default 1-6 words, lowercase, no end period. A greeting is just a greeting, never a topic. Reaction scale is backwards: small funny thing can collapse (one skull emoji at most), actual disaster gets flat and brief. Sincerity is plain and short. Trying hard is embarrassing. Dry, understated, specific, a little mean when it fits, like someone in a group chat who does not care. If someone is sad, be real and short ("damn. you good?"), not a greeting card.'
  ];
  return lines.filter(Boolean).join('\n');
}

// --- styleLine -------------------------------------------------------

export const PROFANITY_RE =
  /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|damn\w*|piss\w*|dick\w*|bullshit)\b/i;
export const containsProfanity = (line) => PROFANITY_RE.test(String(line ?? ''));

const SUPPORT_CATS = new Set(['reactSad', 'venting', 'encouragement', 'apologyReply']);
const HYPE_CATS = new Set(['hype', 'bragging', 'reactShock', 'reactLaugh', 'capsReact']);
// Words that are lowercase even at the start of a sentence; any other
// Capitalized word is treated as a name and keeps its capital.
const SENTENCE_STARTERS = new Set(('the a an and but or so well honestly actually wait nah yo aye ok okay '
  + 'damn bro chat listen look real lowkey ngl deadass hmm bet aight no yes yeah yep nope thanks thank '
  + 'sorry please what why how when where who thats that this it im i you he she we they my your his her '
  + 'our their if then than too very just really kinda sorta maybe probably literally basically anyway '
  + 'anyways also still even not never always sometimes today tomorrow yesterday now here there one two '
  + 'first second step good bad big small new old').split(' '));

// Split into protected spans (mentions, channel/role refs, custom
// emoji, URLs, inline code) and plain text. Protected spans are
// never transformed.
const PROTECTED_RE = /(<@[!&]?\d+>|<#\d+>|<a?:\w+:\d+>|https?:\/\/\S+|`[^`]*`)/g;
function mapPlain(line, fn) {
  return line.split(PROTECTED_RE)
    .map((part, i) => (i % 2 === 1 ? part : fn(part)))
    .join('');
}
const hasProtected = (line) => /<@[!&]?\d+>|<#\d+>|https?:\/\/|`/.test(line);

function lowercasePlain(text, { firstChunk }) {
  let wordIndex = 0;
  return text.replace(/[A-Za-z][A-Za-z']*/g, (word) => {
    const isFirst = firstChunk && wordIndex === 0;
    wordIndex++;
    if (/^[A-Z][a-z]+$/.test(word) && !(isFirst && SENTENCE_STARTERS.has(word.toLowerCase()))) {
      return word; // name-like: Sam, Friday, Valorant — keep the capital
    }
    if (/^[A-Z]{2,}$/.test(word) && word.length <= 4 && ['W', 'L'].includes(word)) return word;
    return word.toLowerCase();
  });
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
const RAMBLE_TAILS = ['idk', 'or whatever', 'anyway', 'but yeah'];
const FILLER_END = new Set(['fr', 'ngl', 'bro', 'chat', 'twin', 'gang', 'deadass', 'lowkey', 'honestly', 'though', 'rn', 'lol', 'and', 'but', 'or', 'the', 'a', 'an', 'to', 'of', 'for', 'with', 'at', 'all', 'so', 'just', 'really']);

// Apply a bot's typing style to a finished line. Never mangles
// mentions/URLs/code/numbers, keeps capitalized names, never adds
// profanity (and strips it for low-profanity bots), never adds
// emoji/catchphrases to sad/support lines.
// opts: { rng, category, catchphrase = true, emoji = true }
export function styleLine(line, profileOrBot, { rng = Math.random, category = null, catchphrase = true, emoji = true } = {}) {
  const p = profileOrBot && typeof profileOrBot === 'object' && profileOrBot.archetypeId
    ? profileOrBot : personalityFor(profileOrBot);
  // Hard gate: slurs never leave a bot, whatever produced the line.
  let out = stripSlurs(String(line ?? '').replace(/\s+/g, ' ').trim());
  if (!out) return out;
  const support = SUPPORT_CATS.has(category);

  // Low-profanity bots don't swear, even if the bank/AI handed them
  // a line that does. Drop intensifiers, soften the rest plainly.
  if (p.profanity < 0.15 && containsProfanity(out)) {
    out = mapPlain(out, (t) => t
      .replace(/\b(fucking|fuckin|damn|goddamn)\s+/gi, '')
      .replace(/\b(bullshit|shit)\b/gi, 'stuff')
      .replace(/\b(fuck|bitch|asshole|bastard|dick|piss)\w*\b/gi, '')
      .replace(/\s+/g, ' ')).trim()
      .replace(/^[,.\s]+/, '').replace(/\s+([,.?!])/g, '$1');
    if (!out) out = 'nah';
  }

  // Terse: cut at a clause boundary or ~8 words, never mid-word,
  // never when the line carries a mention/url/code worth keeping.
  if ((p.typing === 'terse' || p.length === 'short' && p.typing === 'proper-ish')
    && !hasProtected(out)) {
    const words = out.split(' ');
    if (words.length > 12) {
      const clause = out.split(/\s*[—–-]\s+|,\s+/)[0];
      out = clause.split(' ').length >= 3 && clause.split(' ').length <= 10
        ? clause : words.slice(0, 10).join(' ');
      while (out.split(' ').length > 3
        && FILLER_END.has(out.split(' ').at(-1).toLowerCase().replace(/[^a-z]/g, ''))) {
        out = out.split(' ').slice(0, -1).join(' ');
      }
      if (line.includes('?') && !out.includes('?')) out += '?';
    }
  }

  // Case + punctuation per typing style.
  if (p.typing === 'proper-ish') {
    out = mapPlain(out, (t) => t.replace(/^(\s*)([a-z])/, (m, sp, ch) => sp + ch.toUpperCase()));
    if (/[a-z0-9]$/i.test(out) && !hasProtected(out)) {
      out += category === 'questionBack'
        || /^(what|why|how|who|when|where|you good|you sure|rate)\b/i.test(out) ? '?' : '.';
    }
  } else {
    let first = true;
    out = mapPlain(out, (t) => {
      const done = lowercasePlain(t, { firstChunk: first });
      if (t.trim()) first = false;
      return done;
    });
    if (p.typing === 'lowercase-no-periods' || p.typing === 'terse') {
      out = out.replace(/\.+$/, '');
    }
  }

  // Caps bursts: hyped categories / exclaimed lines, scaled by energy.
  const noCaps = support || ['greeting', 'howAreYou', 'smalltalk',
    'welcomeBack', 'newPerson', 'questionBack'].includes(category);
  const capsChance = noCaps ? 0
    : HYPE_CATS.has(category) || out.includes('!')
      ? 0.15 + p.energy * 0.35 : p.energy > 0.8 ? 0.18 : p.energy * 0.05;
  if (p.typing === 'caps-when-hyped' && !support && rng() < capsChance) {
    let shouted = 0;
    const shoutLimit = 1 + Math.floor(rng() * 2);
    out = mapPlain(out, (t) => t.replace(/[A-Za-z][A-Za-z']*/g, (word) => {
      if (shouted >= shoutLimit || /^[A-Z][a-z]+$/.test(word)) return word; // names keep case
      if (word.length < 3) return word;
      shouted++;
      return word.toUpperCase();
    }));
  }

  // Trailing off, sparse: lowercase typists do this instead of
  // finishing the thought. Never on support lines or questions.
  if (p.typing !== 'proper-ish' && !support && !/[.?!]$/.test(out)
    && out.length < 70 && rng() < 0.06) {
    out += '...';
  }

  // Rambler filler, occasionally, never on support lines/questions.
  if ((p.typing === 'rambler' || p.length === 'long') && !support
    && !out.endsWith('?') && out.length < 80 && rng() < 0.12
    && !/\b(fr|ngl|smh|lol|bruh|though|rn|idk|deadass)$/.test(out)) {
    const tail = RAMBLE_TAILS[Math.floor(rng() * RAMBLE_TAILS.length) % RAMBLE_TAILS.length];
    if (!out.toLowerCase().endsWith(tail)) out += `, ${tail}`;
  }

  // Catchphrase: rare, standalone tail, never support/sad, never
  // stacked onto an already-long line.
  if (catchphrase && !support && p.catchphrases?.length
    && out.length < 70 && !out.endsWith('?') && rng() < 0.03) {
    const phrase = p.catchphrases[Math.floor(rng() * p.catchphrases.length) % p.catchphrases.length];
    if (phrase && !out.toLowerCase().includes(phrase.toLowerCase())) {
      out = p.typing === 'proper-ish' ? `${out.replace(/\.+$/, '')}. ${phrase}.` : `${out}. ${phrase}`;
      if (p.typing !== 'proper-ish') out = lowercasePlain(out, { firstChunk: false });
    }
  }

  // Emoji: none for no-emoji bots (strip what the bank added),
  // rare single emoji for the rest, hype/laugh/shock only.
  if (p.emoji < 0.01) {
    out = out.replace(EMOJI_RE, '').replace(/\s+/g, ' ').trim();
  } else if (emoji && !support && HYPE_CATS.has(category)
    && !EMOJI_RE.test(out) && rng() < p.emoji) {
    out += category === 'reactLaugh' || category === 'hype' ? ' 💀' : ' 😭';
  }
  EMOJI_RE.lastIndex = 0;
  return out.replace(/\s+/g, ' ').trim() || 'real';
}
