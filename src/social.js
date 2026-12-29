// Social awareness + bot society — pure logic on plain objects, no
// discord.js, no I/O. Phases 2-3 of the chat overhaul.
//
// People memory is deliberately shallow and casual: display name,
// when they were around, things they said they like/dislike, topics
// they bring up, phrases chat laughed at. NEVER sensitive info —
// anything password/address/phone/health-shaped is refused at the
// door, and anyone can wipe their record with "jarvis forget me".

import { extractTopic, hashSeed, seededRng } from './lines.js';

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
  const words = String(raw ?? '').toLowerCase()
    .replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean)
    .filter((w) => !['the', 'a', 'an', 'so', 'really', 'very', 'just'].includes(w));
  const phrase = words.slice(0, 4).join(' ').trim();
  return phrase.length >= 3 && phrase.length <= 40 && !isSensitive(phrase) ? phrase : null;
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
    if ((reactions >= 3 || laughs) && text.trim().length >= 4 && text.trim().length <= 60) {
      bump(person.jokes, text.trim().toLowerCase(), MAX_JOKES);
    }
  }
  people[key] = person;

  // Bound the whole store: evict least-recently-seen people.
  const keys = Object.keys(people);
  if (keys.length > MAX_PEOPLE) {
    keys.sort((a, b) => (people[a].lastSeen ?? 0) - (people[b].lastSeen ?? 0));
    for (const k of keys.slice(0, keys.length - MAX_PEOPLE)) delete people[k];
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
// rolls first; this just picks the material.
export function callbackFor(person, rng = Math.random) {
  if (!person) return null;
  const options = [];
  if (person.topics?.[0]?.count >= 3) options.push({ kind: 'topic', value: person.topics[0].value });
  if (person.likes?.[0]) options.push({ kind: 'like', value: person.likes[0].value });
  if (person.jokes?.[0]) options.push({ kind: 'joke', value: person.jokes[0].value });
  if (!options.length) return null;
  return options[Math.floor(rng() * options.length) % options.length];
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
