// Social awareness + bot society — pure logic on plain objects, no
// discord.js, no I/O. Phases 2-3 of the chat overhaul.
//
// People memory is deliberately shallow and casual: display name,
// when they were around, things they said they like/dislike, topics
// they bring up, phrases chat laughed at. NEVER sensitive info —
// anything password/address/phone/health-shaped is refused at the
// door, and anyone can wipe their record with "jarvis forget me".

import { extractTopic, hashSeed, seededRng } from './lines.js';
import { cleanTopicWords, containsSlur } from './safety.js';

export const MAX_PEOPLE = 1000;
const MAX_TRAITS = 8; // likes / dislikes / topics each
const MAX_JOKES = 5;

// Refused at the door everywhere memory is written (social, lore
// callers, memory-long): credentials, contact/address/school, health,
// money, age/birthday, crisis content. Widening this only ever
// refuses MORE storage; nothing here gates replying.
const SENSITIVE = /\b(password|passwd|ssn|social security|credit card|debit card|bank account|routing number|home address|my address|phone number|email|diagnosed|medication|prescription|therapy|depression|anxiety disorder|hospital|pregnant|salary is|i make \$|born in|my birthday is|i'?m \d{1,2} years old|i am \d{1,2} years old|kill myself|killing myself|end it all|self[- ]?harm|suicid\w*|i live (in|at|near)|my (house|home|school|real name|actual name) is|go to school at)\b|[\w.+-]+@[\w-]+\.[\w.]+|\b\d{3}[- ]\d{3}[- ]\d{4}\b|\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b|\b\d{1,5}\s+[a-z]+(?:\s+[a-z]+)?\s+(street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd)\b/i;

export const isSensitive = (text) => SENSITIVE.test(String(text ?? ''));

const cleanPhrase = (raw) => {
  const phrase = cleanTopicWords(raw);
  return phrase && phrase.length <= 40 && !isSensitive(phrase) ? phrase : null;
};

// "i love ranked", "i hate homework", "my favorite food is wings"
export function extractPreferences(text) {
  const t = String(text ?? '');
  if (isSensitive(t)) return { likes: [], dislikes: [] };
  const likes = [];
  const dislikes = [];
  const grab = (re, into) => {
    for (const m of t.matchAll(re)) {
      const phrase = cleanPhrase(m[1]?.split(/\b(?:but|and|because|so|when|if)\b/i)[0]);
      if (phrase && !into.includes(phrase)) into.push(phrase);
    }
  };
  // Negation first: "i dont like X" is a dislike, never a like.
  grab(/\bi (?:dont|don't|do not|never) (?:really )?(?:like|love|enjoy)\s+([a-z0-9' -]{3,40})/gi, dislikes);
  grab(/(?<!dont |don't |do not |never )\bi (?:really )?(?:love|like|enjoy|adore)\s+([a-z0-9' -]{3,40})/gi, likes);
  grab(/\bmy fav(?:orite|ourite)?(?:\s+\w+)?\s+is\s+([a-z0-9' -]{3,40})/gi, likes);
  grab(/\bi (?:really )?(?:hate|dislike|despise|can'?t stand)\s+([a-z0-9' -]{3,40})/gi, dislikes);
  return { likes: likes.slice(0, 3), dislikes: dislikes.slice(0, 3) };
}

const bump = (list, value, cap = MAX_TRAITS) => {
  if (!value) return;
  const found = list.find((e) => e.value === value);
  if (found) found.count++;
  else list.push({ value, count: 1 });
  list.sort((a, b) => b.count - a.count);
  list.length = Math.min(list.length, cap);
};

export const personKey = (guildId, userId) => `${guildId ?? 'dm'}:${userId}`;

const dayOf = (at) => new Date(at).toDateString();

// Record a human message. Returns greeting-relevant facts so chat.js
// can decide about welcome-backs without re-deriving them.
export function recordPerson(people, {
  guildId, userId, name, text = '', at = Date.now(), reactions = 0
} = {}) {
  const key = personKey(guildId, userId);
  const existing = people[key];
  const isNew = !existing;
  const gapMs = existing ? at - existing.lastSeen : 0;
  const person = existing ?? {
    guildId: guildId != null ? String(guildId) : null,
    userId: userId != null ? String(userId) : null,
    name: name ?? 'someone', firstSeen: at, lastSeen: at, messages: 0,
    likes: [], dislikes: [], topics: [], jokes: [], lastGreetAt: 0
  };
  const firstToday = !isNew && dayOf(person.lastSeen) !== dayOf(at);
  person.name = name ?? person.name;
  person.lastSeen = at;
  person.messages++;

  if (!isSensitive(text)) {
    const { likes, dislikes } = extractPreferences(text);
    for (const like of likes) bump(person.likes, like);
    for (const dislike of dislikes) bump(person.dislikes, dislike);
    const topic = extractTopic(text);
    if (topic) bump(person.topics, topic);
    // Inside-joke candidate: a short phrase chat reacted/laughed at.
    const laughs = /\b(lol|lmao|💀|😭)\b/i.test(text);
    if ((reactions >= 3 || laughs) && !containsSlur(text) && text.trim().length >= 4 && text.trim().length <= 60) {
      bump(person.jokes, text.trim().toLowerCase(), MAX_JOKES);
    }
  }
  people[key] = person;

  // Bound the whole store, fair-share per guild: evict the
  // least-recently-seen person from whichever guild currently
  // holds the most records, so a busy guild flooding in new
  // people never evicts a quieter guild's regulars.
  while (Object.keys(people).length > MAX_PEOPLE) {
    const counts = new Map();
    for (const k of Object.keys(people)) {
      const g = k.slice(0, k.lastIndexOf(':'));
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    const victim = Object.keys(people)
      .filter((k) => k.slice(0, k.lastIndexOf(':')) === biggest)
      .sort((a, b) => (people[a].lastSeen ?? 0) - (people[b].lastSeen ?? 0))[0];
    delete people[victim];
  }
  return {
    person, isNew, firstToday,
    returning: !isNew && gapMs >= 4 * 60 * 60_000,
    gapMs
  };
}

export function forgetPerson(people, guildId, userId) {
  const key = personKey(guildId, userId);
  const had = Boolean(people[key]);
  delete people[key];
  return had;
}

export const peopleCount = (people) => Object.keys(people ?? {}).length;

// Short natural snippet for prompts/callbacks — never a dossier dump.
export function personSnippet(person) {
  if (!person) return null;
  const bits = [];
  if (person.likes?.[0]) bits.push(`likes ${person.likes[0].value}`);
  if (person.dislikes?.[0]) bits.push(`hates ${person.dislikes[0].value}`);
  if (person.topics?.[0] && person.topics[0].count >= 3) {
    bits.push(`always talking about ${person.topics[0].value}`);
  }
  if (person.messages >= 50) bits.push('a regular here');
  else if (person.messages <= 3) bits.push('pretty new here');
  return bits.length ? bits.join(', ') : null;
}

// A callback the bot can drop naturally, or null. Sparingly: caller
// rolls first; this just picks the material. Pass the current
// message's topic and only memories ABOUT that topic qualify —
// without it this returned their strongest like/topic/joke for
// any message at all, which is how "drake again" got prepended
// to a homework question. Whole-word match, never substring.
export function callbackFor(person, rng = Math.random, topic = null) {
  if (!person) return null;
  const options = [];
  if (person.topics?.[0]?.count >= 3) options.push({ kind: 'topic', value: person.topics[0].value });
  if (person.likes?.[0]) options.push({ kind: 'like', value: person.likes[0].value });
  if (person.jokes?.[0]) options.push({ kind: 'joke', value: person.jokes[0].value });
  const wanted = topic
    ? new Set(String(topic).toLowerCase().split(/[^a-z0-9']+/)
      .filter((t) => t.length > 2))
    : null;
  const pool = wanted?.size
    ? options.filter((o) => String(o.value).toLowerCase()
      .split(/[^a-z0-9']+/).some((t) => wanted.has(t)))
    : topic ? [] : options;
  if (!pool.length) return null;
  return pool[Math.floor(rng() * pool.length) % pool.length];
}

// Welcome-back / new-person greeting decision. Hard rate limit: at
// most one greeting per user per day, and only sometimes even then.
export function greetDecision({
  isNew = false, returning = false, firstToday = false,
  lastGreetAt = 0, now = Date.now(), rng = Math.random, vibe = 'normal'
} = {}) {
  if (now - lastGreetAt < 20 * 60 * 60_000) return { greet: false, kind: null };
  const scale = vibe === 'chaotic' ? 1.5 : vibe === 'chill' ? 0.6 : 1;
  if (isNew) return { greet: rng() < 0.55 * scale, kind: 'new' };
  if (returning) return { greet: rng() < 0.65 * scale, kind: 'returning' };
  if (firstToday) return { greet: rng() < 0.3 * scale, kind: 'first-today' };
  return { greet: false, kind: null };
}

// --- Relationship dimensions (beyond message count) --------------------
// A relationship is not a counter. Dimensions are all 0..1, derived
// from the shallow person record plus explicit signals the parent
// records (positive moments, disagreements, shared experiences,
// humor hits/misses, running jokes, shared interests). Everything
// lives on the person record, so forgetPerson wipes it all.
// Parent integration: recordRelationshipSignal on notable moments;
// personRelationshipProfile(person, {botProfile}) before replying
// to fold closeness/teasing/callbacks into generation. The per-bot
// stateful twin is advanced.relationshipProfile(state, {...}).

export const RELATIONSHIP_DIMENSIONS = Object.freeze([
  'familiarity', 'trust', 'sharedInterests', 'humorCompatibility',
  'frequency', 'sharedExperiences', 'positiveInteractions',
  'disagreements', 'runningJokes'
]);
export const RELATIONSHIP_SIGNAL_KINDS = Object.freeze([
  'positive', 'compliment', 'agreed', 'laughed', 'humor-hit',
  'humor-miss', 'disagreement', 'argument', 'shared-experience',
  'running-joke', 'shared-interest', 'defended', 'boundary-respected',
  'boundary-crossed'
]);
const MAX_REL_COUNT = 10000;
const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));
const round3 = (n) => Math.round(n * 1000) / 1000;
const saturate = (count, scale) => round3(1 - Math.exp(-Math.max(0, count) / scale));

// Per bot x user, no transfer: with a botId, signals live in
// person.relByBot[botId] and profiles read only that bot's row —
// zo's trust with sam says nothing about cash's. Without a botId
// the legacy army-wide person.rel is used. Gradual only: one signal
// moves counters by at most weight<=1.
function ensureRel(person, botId = null) {
  let holder = person;
  let key = 'rel';
  if (botId !== null && botId !== undefined && botId !== '') {
    if (!person.relByBot || typeof person.relByBot !== 'object'
      || Array.isArray(person.relByBot)) person.relByBot = {};
    holder = person.relByBot;
    key = String(botId);
  }
  if (!holder[key] || typeof holder[key] !== 'object' || Array.isArray(holder[key])) {
    holder[key] = {
      positive: 0, disagreements: 0, sharedExperiences: 0,
      humorHits: 0, humorMisses: 0, defended: 0, boundaryCrossed: 0,
      runningJokes: [], sharedInterests: []
    };
  }
  const rel = holder[key];
  for (const field of ['positive', 'disagreements', 'sharedExperiences',
    'humorHits', 'humorMisses', 'defended', 'boundaryCrossed']) {
    rel[field] = Math.min(MAX_REL_COUNT,
      Math.max(0, Number(rel[field]) || 0));
  }
  if (!Array.isArray(rel.runningJokes)) rel.runningJokes = [];
  if (!Array.isArray(rel.sharedInterests)) rel.sharedInterests = [];
  return rel;
}

const bumpRelList = (list, value, at) => {
  const clean = typeof value === 'string' ? value.trim().toLowerCase().slice(0, 60) : '';
  if (!clean || isSensitive(clean) || containsSlur(clean)) return;
  const found = list.find((e) => e.value === clean);
  if (found) { found.count = Math.min(MAX_REL_COUNT, found.count + 1); found.lastAt = at; }
  else list.push({ value: clean, count: 1, lastAt: at });
  list.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  list.length = Math.min(list.length, MAX_JOKES);
};

// Record one notable relationship moment. Accepts a person record
// directly, or (people, {guildId, userId, ...}) to look it up.
// Unknown kinds / sensitive joke or interest text are no-ops.
export function recordRelationshipSignal(personOrPeople, opts = {}) {
  let person = personOrPeople;
  if (opts && (opts.guildId !== undefined || opts.userId !== undefined)
    && personOrPeople && typeof personOrPeople === 'object'
    && !('messages' in personOrPeople)) {
    person = personOrPeople[personKey(opts.guildId, opts.userId)] ?? null;
  }
  if (!person || typeof person !== 'object') return null;
  const kind = String(opts.kind ?? '').toLowerCase().replace(/[\s_]+/g, '-');
  if (!RELATIONSHIP_SIGNAL_KINDS.includes(kind)) return personRelationshipProfile(person, opts);
  const rel = ensureRel(person, opts.botId ?? null);
  const at = Number(opts.at ?? opts.now) || Date.now();
  const step = Math.min(1, Math.max(0, Number(opts.weight ?? 1) || 0));
  const inc = (key) => { rel[key] = Math.min(MAX_REL_COUNT, rel[key] + step); };
  if (['positive', 'compliment', 'agreed'].includes(kind)) inc('positive');
  else if (kind === 'laughed' || kind === 'humor-hit') { inc('humorHits'); inc('positive'); }
  else if (kind === 'humor-miss') inc('humorMisses');
  else if (kind === 'disagreement' || kind === 'argument') inc('disagreements');
  else if (kind === 'shared-experience') { inc('sharedExperiences'); inc('positive'); }
  else if (kind === 'defended') { inc('defended'); inc('positive'); }
  else if (kind === 'boundary-respected') inc('positive');
  else if (kind === 'boundary-crossed') { inc('boundaryCrossed'); inc('disagreements'); }
  if (kind === 'running-joke' || opts.joke) bumpRelList(rel.runningJokes, opts.joke ?? opts.value, at);
  if (kind === 'shared-interest' || opts.interest) {
    bumpRelList(rel.sharedInterests, opts.interest ?? opts.topic ?? opts.value, at);
  }
  rel.lastSignalAt = at;
  return personRelationshipProfile(person, opts);
}

// Full dimensional profile for one person (optionally vs one bot's
// identity/profile for shared-interest overlap).
export function personRelationshipProfile(person, opts = {}) {
  const now = Number(opts.now ?? opts.at) || Date.now();
  const rel = (opts.botId !== undefined && opts.botId !== null && opts.botId !== ''
    ? person?.relByBot?.[String(opts.botId)]
    : person?.rel) ?? {};
  const count = (key) => Math.max(0, Number(rel[key]) || 0);
  const messages = Math.max(0, Number(person?.messages) || 0);
  const daysSince = person?.lastSeen
    ? Math.max(0, (now - person.lastSeen) / 86400000) : 999;
  const recency = daysSince <= 2 ? 1 : daysSince <= 7 ? 0.92
    : daysSince <= 30 ? 0.8 : 0.6;
  const familiarity = round3(saturate(messages, 25) * recency);
  const positive = count('positive');
  const disagreements = count('disagreements');
  const trust = round3(clamp01(0.3 + saturate(positive, 12) * 0.45
    + saturate(count('defended'), 4) * 0.2
    - saturate(disagreements, 8) * 0.25
    - saturate(count('boundaryCrossed'), 3) * 0.35
    + familiarity * 0.15));
  const botInterests = [
    ...(opts.botIdentity?.interests ?? opts.botProfile?.identity?.interests ?? []),
    ...(opts.botProfile?.niches ?? []), ...(opts.botProfile?.topics ?? [])
  ].map((x) => String(x).toLowerCase());
  const personInterests = [
    ...(person?.likes ?? []).map((e) => e.value),
    ...(person?.topics ?? []).map((e) => e.value),
    ...(rel.sharedInterests ?? []).map((e) => e.value)
  ].map((x) => String(x).toLowerCase());
  const sharedList = [...new Set(personInterests.filter((interest) =>
    botInterests.some((b) => b.includes(interest) || interest.includes(b.split(' ')[0]))))];
  const sharedInterests = botInterests.length
    ? round3(clamp01(sharedList.length / 3 + saturate((rel.sharedInterests ?? []).length, 3) * 0.3))
    : round3(clamp01(saturate(personInterests.length, 4) * 0.6
      + saturate((rel.sharedInterests ?? []).length, 3) * 0.4));
  const humorHits = count('humorHits');
  const humorMisses = count('humorMisses');
  const jokeEntries = [...(rel.runningJokes ?? []), ...(person?.jokes ?? [])];
  const jokeTotal = jokeEntries.reduce((s, e) => s + (Number(e.count) || 1), 0);
  const humorCompatibility = round3(clamp01(
    (humorHits + 2) / (humorHits + humorMisses + 4) * 0.8
    + saturate(jokeTotal, 6) * 0.2));
  const spanDays = person?.firstSeen && person?.lastSeen
    ? Math.max(1, (person.lastSeen - person.firstSeen) / 86400000) : 1;
  const frequency = round3(clamp01(
    saturate(messages / spanDays, 3) * 0.7 + recency * saturate(messages, 20) * 0.3));
  const dimensions = {
    familiarity,
    trust,
    sharedInterests,
    humorCompatibility,
    frequency,
    sharedExperiences: saturate(count('sharedExperiences'), 6),
    positiveInteractions: saturate(positive, 10),
    disagreements: saturate(disagreements, 8),
    runningJokes: saturate(jokeTotal, 5)
  };
  const closeness = round3(clamp01(
    dimensions.familiarity * 0.25 + dimensions.trust * 0.2
    + dimensions.sharedInterests * 0.12 + dimensions.humorCompatibility * 0.13
    + dimensions.frequency * 0.1 + dimensions.sharedExperiences * 0.1
    + dimensions.positiveInteractions * 0.05 + dimensions.runningJokes * 0.05
    - dimensions.disagreements * 0.08));
  const level = closeness >= 0.72 ? 'inner-circle'
    : closeness >= 0.5 ? 'close' : closeness >= 0.28 ? 'regular' : 'stranger';
  return {
    dimensions, closeness, level,
    counts: {
      messages, positive, disagreements,
      sharedExperiences: count('sharedExperiences'),
      humorHits, humorMisses, runningJokes: jokeTotal
    },
    disagreementRate: round3(disagreements / Math.max(1, positive + disagreements)),
    sharedInterestList: sharedList.slice(0, 5),
    runningJokeList: jokeEntries.slice(0, MAX_JOKES)
      .map((e) => ({ value: e.value, count: e.count ?? 1 })),
    tone: {
      casual: round3(clamp01(0.3 + closeness * 0.7)),
      teasing: round3(clamp01(closeness * humorCompatibility * 1.2)),
      polite: round3(clamp01(1 - closeness * 0.65)),
      callbackChance: round3(clamp01(dimensions.runningJokes * 0.5
        + dimensions.sharedExperiences * 0.2))
    }
  };
}

// --- Bot society: moods, opinions, rivalries ---------------------------

export const BOT_MOODS = Object.freeze(['hyped', 'chill', 'tired', 'salty', 'locked-in', 'goofy']);

export const baselineMood = (bot) =>
  BOT_MOODS[hashSeed(`mood:${bot?.label ?? bot}:${bot?.id ?? ''}`) % BOT_MOODS.length];

// In-process mood drift: baseline per bot, nudged by interactions,
// slowly wandering back. Persisted lightly via snapshot()/restore().
export function createMoodTracker({ rng = Math.random } = {}) {
  const moods = new Map(); // botId -> {mood, energy, at}
  const ensure = (bot) => {
    const id = String(bot?.id ?? bot?.label ?? bot);
    if (!moods.has(id)) {
      moods.set(id, { mood: baselineMood(bot), energy: 0.4 + rng() * 0.4, at: Date.now() });
    }
    return moods.get(id);
  };
  return {
    moodFor(bot, now = Date.now()) {
      const entry = ensure(bot);
      // Drift: every ~20 min idle, chance to wander to a nearby mood.
      if (now - entry.at > 20 * 60_000 && rng() < 0.5) {
        entry.mood = BOT_MOODS[Math.floor(rng() * BOT_MOODS.length) % BOT_MOODS.length];
        entry.energy = 0.3 + rng() * 0.6;
        entry.at = now;
      }
      return { ...entry };
    },
    // Interactions push mood: hype/humor lifts, insults salt, venting calms.
    nudge(bot, sentimentMood, now = Date.now()) {
      const entry = ensure(bot);
      const map = {
        hyped: ['hyped', 0.15], joking: ['goofy', 0.1], angry: ['salty', 0.1],
        sad: ['chill', -0.05], venting: ['chill', -0.05], serious: ['locked-in', 0.05]
      };
      const [mood, delta] = map[sentimentMood] ?? [entry.mood, 0];
      if (rng() < 0.6) entry.mood = mood;
      entry.energy = Math.min(1, Math.max(0.1, entry.energy + delta));
      entry.at = now;
      return { ...entry };
    },
    summary(bots = []) {
      const counts = {};
      for (const bot of bots) {
        const { mood } = this.moodFor(bot);
        counts[mood] = (counts[mood] ?? 0) + 1;
      }
      return Object.entries(counts).map(([m, n]) => `${m}×${n}`).join(' ') || 'no bots';
    },
    snapshot: () => Object.fromEntries(moods),
    restore(data = {}) {
      moods.clear();
      for (const [id, entry] of Object.entries(data ?? {})) {
        if (entry && BOT_MOODS.includes(entry.mood)) moods.set(id, entry);
      }
    }
  };
}

// Persistent opinions: seeded per bot+topic in [-1, 1], stored in
// state.botSocial so a bot stays consistent across restarts, and
// debates shift them only slightly.
export const OPINION_TOPICS = Object.freeze([
  'ranked', 'pineapple pizza', 'mornings', 'the gym', 'homework',
  'sleep schedules', 'group projects', 'the aux', 'snacks',
  'being late', 'phone batteries', 'the playlist'
]);

export function ensureBotSocial(botSocial, bot) {
  const id = String(bot?.id ?? bot?.label ?? bot);
  botSocial[id] ??= { opinions: {}, debates: 0 };
  botSocial[id].opinions ??= {};
  return botSocial[id];
}

export function opinionFor(botSocial, bot, topic) {
  const entry = ensureBotSocial(botSocial, bot);
  const key = String(topic ?? '').toLowerCase().trim();
  if (!key) return 0;
  if (entry.opinions[key] === undefined) {
    const rng = seededRng(hashSeed(`opinion:${bot?.label ?? bot}:${key}`));
    entry.opinions[key] = Math.round((rng() * 2 - 1) * 100) / 100;
    // Bound stored opinions per bot.
    const keys = Object.keys(entry.opinions);
    if (keys.length > 40) delete entry.opinions[keys[0]];
  }
  return entry.opinions[key];
}

export function shiftOpinion(botSocial, bot, topic, delta = 0.08) {
  const entry = ensureBotSocial(botSocial, bot);
  const key = String(topic ?? '').toLowerCase().trim();
  const current = opinionFor(botSocial, bot, key);
  entry.opinions[key] = Math.round(
    Math.min(1, Math.max(-1, current + delta)) * 100) / 100;
  entry.debates = (entry.debates ?? 0) + 1;
  return entry.opinions[key];
}

export const opinionLabel = (score) =>
  score >= 0.55 ? 'good, no debate'
    : score >= 0.2 ? 'good, i mess with it'
      : score > -0.2 ? 'whatever, honestly'
        : score > -0.55 ? 'overrated, fight me'
          : 'cooked, absolutely not';

// Seeded pairwise dynamics: same pair always gets the same dynamic.
export function relationship(a, b) {
  const pair = [String(a?.label ?? a), String(b?.label ?? b)].sort().join('|');
  const roll = seededRng(hashSeed(`rel:${pair}`))();
  if (roll < 0.35) return 'allies';
  if (roll < 0.7) return 'rivals';
  return 'neutral';
}

// Who backs whom in a debate/banter: allies agree, rivals roast.
export function stanceToward(a, b, rng = Math.random) {
  const rel = relationship(a, b);
  if (rel === 'allies') return rng() < 0.75 ? 'agree' : 'banterReply';
  if (rel === 'rivals') return rng() < 0.65 ? 'roast' : 'disagree';
  return rng() < 0.5 ? 'agree' : 'disagree';
}
