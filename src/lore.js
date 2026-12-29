// Lore — deep conversation memory, pure logic, no I/O, no AI.
// A bounded topic graph per channel + per person: what chat keeps
// talking about, who holds which take, running jokes that multiple
// people repeat, and notable events. Feeds days-later callbacks
// ("u still on that X take?"), debate memory, follow-up question
// chains, story continuity, and a compact summary for context /
// optional AI prompts. Everything is capped so state can't balloon.
//
// State shape (created lazily on whatever object the parent passes):
//   state.lore = {
//     channels: { [id]: { lastAt, topics: { [t]: {count, lastAt, people[]} },
//                         takes: [{userId, name, topic, stance, at}],
//                         jokes: [{phrase, count, people[], firstAt, lastAt}],
//                         events: [{userId, name, kind, text, at}],
//                         story: {...} | null } },
//     people: { [`${guildId}:${userId}`]: { name, topics: [], takes: [] } }
//   }

import { extractTopic } from './lines.js';

export const LORE_LIMITS = Object.freeze({
  channels: 60,
  topicsPerChannel: 40,
  peoplePerTopic: 12,
  takesPerChannel: 60,
  jokesPerChannel: 30,
  eventsPerChannel: 30,
  people: 300,
  topicsPerPerson: 20,
  takesPerPerson: 30,
  storyBeats: 20,
  storyCharacters: 12,
  topicChars: 48,
  phraseChars: 60,
  eventChars: 140
});

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const DAY = 86_400_000;

export function ensureLore(state) {
  const s = state && typeof state === 'object' ? state : {};
  // Accept the lore object itself, or any state container.
  if (s.channels && s.people && !s.lore) return s;
  if (!s.lore || typeof s.lore !== 'object') s.lore = { channels: {}, people: {} };
  s.lore.channels ??= {};
  s.lore.people ??= {};
  return s.lore;
}

const personKey = (guildId, userId) => (guildId ? `${guildId}:${userId}` : String(userId));

function ensureChannel(lore, channelId, at) {
  let ch = lore.channels[channelId];
  if (!ch) {
    ch = { lastAt: at, topics: {}, takes: [], jokes: [], events: [], story: null };
    lore.channels[channelId] = ch;
    // Evict least-recently-active channels past the cap.
    const ids = Object.keys(lore.channels);
    if (ids.length > LORE_LIMITS.channels) {
      ids.sort((a, b) => (lore.channels[a].lastAt ?? 0) - (lore.channels[b].lastAt ?? 0));
      for (const id of ids.slice(0, ids.length - LORE_LIMITS.channels)) {
        delete lore.channels[id];
      }
    }
  }
  ch.topics ??= {}; ch.takes ??= []; ch.jokes ??= []; ch.events ??= [];
  ch.lastAt = Math.max(ch.lastAt ?? 0, at);
  return ch;
}

function ensurePerson(lore, guildId, userId, name) {
  const key = personKey(guildId, userId);
  let person = lore.people[key];
  if (!person) {
    person = { name: name ?? null, topics: [], takes: [] };
    lore.people[key] = person;
    const keys = Object.keys(lore.people);
    if (keys.length > LORE_LIMITS.people) {
      for (const k of keys.slice(0, keys.length - LORE_LIMITS.people)) {
        delete lore.people[k];
      }
    }
  }
  if (name) person.name = name;
  person.topics ??= []; person.takes ??= [];
  return { key, person };
}

// --- Topic + stance extraction ---------------------------------------

const TRAILING_FILLER = /\b(fr|tbh|ngl|rn|honestly|lowkey|highkey|lol|lmao|deadass|tho|though|please|today|now|again|anymore|at all|so much|way too much)\b.*$/i;

export function cleanTopic(raw) {
  if (!raw) return null;
  let t = String(raw).toLowerCase()
    .replace(/<@!?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TRAILING_FILLER, '')
    .replace(/^(the|a|an|that|this|my|your|his|her|their)\s+/, '')
    .trim();
  t = t.split(' ').slice(0, 5).join(' ').slice(0, LORE_LIMITS.topicChars).trim();
  return t.length >= 2 ? t : null;
}

const GENERIC_TOPICS = new Set(['that', 'this', 'it', 'thing', 'stuff', 'chat',
  'bro', 'yeah', 'yes', 'no', 'ok', 'okay', 'lol', 'wait', 'actually', 'really']);

// Stance patterns, strongest first. Each captures the subject.
const STANCE_PATTERNS = [
  { stance: 'love', re: /\bi (?:really |actually |lowkey |highkey )?(?:love|adore)\s+(.+)/i },
  { stance: 'hate', re: /\bi (?:really |actually )?(?:hate|despise|can'?t stand|cannot stand)\s+(.+)/i },
  { stance: 'like', re: /\bi (?:really |actually |lowkey |kinda )?(?:like|fw|mess with)\s+(.+)/i },
  { stance: 'hate', re: /\bi (?:don'?t|do not|never) (?:like|fw)\s+(.+)/i },
  { stance: 'mixed', re: /\bi think\s+(.+?)\s+is\s+(.+)/i },
  // Adjective captured as detail so memory-long can quote it back
  // verbatim ("last time u said ranked was free").
  { stance: 'positive', re: /^(.+?)\s+(?:is|are)\s+(?:so |actually |lowkey )?(goated|elite|fire|valid|underrated|the best|peak|tough|clean)\b/i },
  { stance: 'negative', re: /^(.+?)\s+(?:is|are)\s+(?:so |actually |lowkey )?(overrated|trash|mid|cooked|the worst|garbage|washed|dead|free|boring)\b/i },
  { stance: 'positive', re: /\bteam\s+([a-z0-9' -]{2,30})/i },
  { stance: 'positive', re: /\b([a-z0-9' -]{2,30}?)\s+supremacy\b/i }
];

// -> {topic, stance, detail?} | null. "i love ranked" -> love/ranked;
// "pineapple pizza is valid" -> positive; "i think X is Y" -> mixed.
export function detectStance(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 300) return null;
  for (const { stance, re } of STANCE_PATTERNS) {
    const m = raw.match(re);
    if (!m) continue;
    const topic = cleanTopic(m[1]);
    if (!topic || GENERIC_TOPICS.has(topic)) continue;
    const out = { topic, stance };
    if (m[2]) out.detail = String(m[2]).toLowerCase().slice(0, 60).trim();
    return out;
  }
  return null;
}

export function extractLoreTopic(text, passedTopic = null) {
  const passed = cleanTopic(passedTopic);
  if (passed) return passed;
  const stance = detectStance(text);
  if (stance) return stance.topic;
  const topic = cleanTopic(extractTopic(text));
  return topic && !GENERIC_TOPICS.has(topic) ? topic : null;
}

// --- Running jokes + events ------------------------------------------

const JOKE_STOP = new Set(['lol', 'lmao', 'fr', 'yeah', 'yes', 'no', 'ok', 'okay',
  'bet', 'same', 'real', 'facts', 'true', 'wow', 'damn', 'bruh', 'bro', 'chat',
  'good morning', 'good night', 'whats up', 'thank you', 'thanks']);

// A joke candidate is a short repeatable phrase: a quoted bit, a
// "not the X" bit, an "X arc" bit, or the whole short message.
export function jokePhrase(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 120) return null;
  const quoted = raw.match(/["“]([^"”]{3,50})["”]/)?.[1];
  const notThe = raw.match(/\b(not the [a-z0-9' -]{2,40})/i)?.[1];
  const arc = raw.match(/\b([a-z0-9' -]{2,30} arc)\b/i)?.[1];
  const candidate = (quoted ?? notThe ?? arc
    ?? (raw.split(/\s+/).length <= 6 ? raw : null));
  if (!candidate) return null;
  let phrase = candidate.toLowerCase().replace(/[^a-z0-9' -]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, LORE_LIMITS.phraseChars);
  // "not the ranked arc again lol" and "not the ranked arc" are the
  // same bit; strip trailing filler so repeats actually match.
  phrase = phrase.replace(/\s+(again|lol|lmao|fr|tbh|ngl|please|bro|chat)+$/g, '').trim();
  if (phrase.length < 4 || JOKE_STOP.has(phrase)) return null;
  if (phrase.split(' ').length < 2 && !quoted) return null;
  return phrase;
}

const EVENT_PATTERNS = [
  { kind: 'win', re: /\b(i|we) (just )?(won|beat|passed|aced|graduated|got the job|got hired|got promoted)\b/i },
  { kind: 'loss', re: /\b(i|we) (just )?(lost|failed|got fired|got dumped|broke up)\b/i },
  { kind: 'life', re: /\bi (just )?(moved|started|quit|bought|adopted|got a|turned \d+)\b/i },
  { kind: 'plan', re: /\bi'?m (going|moving|starting|leaving|flying) (to|for)\b/i }
];

export function detectEvent(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 300) return null;
  for (const { kind, re } of EVENT_PATTERNS) {
    if (re.test(raw)) return { kind, text: raw.slice(0, LORE_LIMITS.eventChars) };
  }
  return null;
}

// --- Recording ---------------------------------------------------------
// One call per human message. Returns what was learned so the caller
// can react ("new running joke just dropped") if it wants.
export function recordLore(state, {
  channelId, guildId = null, userId, name = null, text = '',
  topic = null, at = Date.now(), event = null
} = {}) {
  if (!channelId || !userId) return { recorded: false };
  const lore = ensureLore(state);
  const ch = ensureChannel(lore, String(channelId), at);
  const { person } = ensurePerson(lore, guildId, userId, name);
  const body = String(text ?? '');

  const stance = detectStance(body);
  const topicName = extractLoreTopic(body, topic ?? stance?.topic);

  if (topicName) {
    const entry = ch.topics[topicName] ?? { count: 0, lastAt: at, people: [] };
    entry.count += 1;
    entry.lastAt = Math.max(entry.lastAt ?? 0, at);
    entry.people ??= [];
    if (!entry.people.includes(String(userId))) {
      entry.people.push(String(userId));
      if (entry.people.length > LORE_LIMITS.peoplePerTopic) entry.people.shift();
    }
    ch.topics[topicName] = entry;
    // Bound topics: drop the least-mentioned / stalest past the cap.
    const topicKeys = Object.keys(ch.topics);
    if (topicKeys.length > LORE_LIMITS.topicsPerChannel) {
      topicKeys.sort((a, b) =>
        (ch.topics[a].count - ch.topics[b].count)
        || ((ch.topics[a].lastAt ?? 0) - (ch.topics[b].lastAt ?? 0)));
      for (const k of topicKeys.slice(0, topicKeys.length - LORE_LIMITS.topicsPerChannel)) {
        delete ch.topics[k];
      }
    }
    if (!person.topics.includes(topicName)) {
      person.topics.push(topicName);
      while (person.topics.length > LORE_LIMITS.topicsPerPerson) person.topics.shift();
    }
  }

  let take = null;
  if (stance) {
    take = { userId: String(userId), name: name ?? null, topic: stance.topic, stance: stance.stance, at };
    if (stance.detail) take.detail = stance.detail;
    // One live take per person per topic: a changed mind replaces it.
    ch.takes = ch.takes.filter((t) => !(t.userId === take.userId && t.topic === take.topic));
    ch.takes.push(take);
    while (ch.takes.length > LORE_LIMITS.takesPerChannel) ch.takes.shift();
    person.takes = person.takes.filter((t) => t.topic !== take.topic);
    person.takes.push({ topic: take.topic, stance: take.stance, at });
    while (person.takes.length > LORE_LIMITS.takesPerPerson) person.takes.shift();
  }

  let joke = null;
  const phrase = jokePhrase(body);
  if (phrase) {
    joke = ch.jokes.find((j) => j.phrase === phrase);
    if (!joke) {
      joke = { phrase, count: 0, people: [], firstAt: at, lastAt: at };
      ch.jokes.push(joke);
      while (ch.jokes.length > LORE_LIMITS.jokesPerChannel) ch.jokes.shift();
    }
    joke.count += 1;
    joke.lastAt = Math.max(joke.lastAt ?? 0, at);
    joke.people ??= [];
    if (!joke.people.includes(String(userId))) joke.people.push(String(userId));
    joke.confirmed = joke.count >= 3 && joke.people.length >= 2;
  }

  let recordedEvent = null;
  const detected = event
    ? { kind: event.kind ?? 'life', text: String(event.text ?? body).slice(0, LORE_LIMITS.eventChars) }
    : detectEvent(body);
  if (detected && detected.text) {
    recordedEvent = { userId: String(userId), name: name ?? null, ...detected, at };
    ch.events.push(recordedEvent);
    while (ch.events.length > LORE_LIMITS.eventsPerChannel) ch.events.shift();
  }

  return { recorded: true, topic: topicName, stance, take, joke, event: recordedEvent };
}

// --- Callbacks ---------------------------------------------------------
// Days-later lines from old takes / jokes / events. Nothing fresher
// than 12h (that's just the current conversation), prefer 1+ days.
const CALLBACK_MIN_AGE = 12 * 3_600_000;

export function callbackLines(state, {
  channelId, userId = null, now = Date.now(), rng = Math.random, limit = 3
} = {}) {
  const lore = ensureLore(state);
  const ch = channelId ? lore.channels[String(channelId)] : null;
  if (!ch) return [];
  const lines = [];
  const ageDays = (at) => Math.max(1, Math.round((now - at) / DAY));

  const takes = (ch.takes ?? [])
    .filter((t) => now - t.at >= CALLBACK_MIN_AGE)
    .sort((a, b) => {
      const mine = (t) => (userId && t.userId === String(userId) ? 0 : 1);
      return mine(a) - mine(b) || b.at - a.at;
    });
  for (const take of takes.slice(0, 4)) {
    const who = userId && take.userId === String(userId) ? 'u' : (take.name ?? 'someone');
    lines.push(pick(rng, [
      `${who} still on that ${take.topic} take?`,
      `not the ${take.topic} arc again`,
      `${ageDays(take.at)} days later and ${who} still ${take.stance === 'hate' || take.stance === 'negative' ? 'hates' : 'defends'} ${take.topic}, respect`,
      `chat remember when ${who} said ${take.topic} was ${take.stance === 'hate' || take.stance === 'negative' ? 'trash' : 'good'}`
    ]));
  }
  for (const joke of (ch.jokes ?? []).filter((j) => j.confirmed && now - j.lastAt >= CALLBACK_MIN_AGE).slice(0, 2)) {
    lines.push(pick(rng, [
      `not "${joke.phrase}" again`,
      `"${joke.phrase}" lore is never dying huh`,
      `chat we still doing "${joke.phrase}" in ${new Date(now).getFullYear()}`
    ]));
  }
  for (const ev of (ch.events ?? []).filter((e) => now - e.at >= DAY).slice(-2)) {
    const who = userId && ev.userId === String(userId) ? 'u' : (ev.name ?? 'someone');
    lines.push(pick(rng, [
      `wait ${who}, how did that whole thing go btw`,
      `${who} update us, its been ${ageDays(ev.at)} days`
    ]));
  }
  // Shuffle lightly, dedupe, cap.
  const shuffled = [...new Set(lines)].sort(() => rng() - 0.5);
  return shuffled.slice(0, Math.max(0, limit));
}

export const callbackLine = (state, opts = {}) => callbackLines(state, { ...opts, limit: 1 })[0] ?? null;

// --- Debate memory -----------------------------------------------------
// Who said what stance on a topic (substring match), newest first.
export function debateMemory(state, topic, { channelId = null } = {}) {
  const lore = ensureLore(state);
  const wanted = cleanTopic(topic) ?? String(topic ?? '').toLowerCase();
  if (!wanted) return [];
  const channels = channelId
    ? [lore.channels[String(channelId)]].filter(Boolean)
    : Object.values(lore.channels);
  const out = [];
  for (const ch of channels) {
    for (const take of ch.takes ?? []) {
      if (take.topic.includes(wanted) || wanted.includes(take.topic)) out.push({ ...take });
    }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 20);
}

export function debateSummary(state, topic, opts = {}) {
  const takes = debateMemory(state, topic, opts);
  if (!takes.length) return null;
  const sides = takes.map((t) => `${t.name ?? 'someone'}: ${t.stance} ${t.topic}`).join('; ');
  return `on ${topic} — ${sides}`.slice(0, 400);
}

// Follow-up questions that keep a topic alive instead of one-and-done.
export function questionChain(topic, personality = null, rng = Math.random) {
  const t = cleanTopic(topic) ?? 'that';
  const energy = typeof personality === 'object' && personality !== null
    ? (personality.energy ?? personality.hype ?? 0.5) : 0.5;
  const pool = [
    `ok wait, when did u start thinking that about ${t}`,
    `whats ur best example tho, like actually`,
    `rate ${t} out of ten rn, no thinking`,
    `who in here disagrees, i wanna hear it`,
    `what would change ur mind on ${t}`,
    `is that a forever take or a rn take`,
    `ok but whats the worst part of ${t}, be honest`,
    `u defending ${t} with ur life or is it casual`
  ];
  if (energy > 0.75) pool.push(`${t}. yes or no. go`, `defend ${t} in one sentence. go`);
  const count = energy > 0.75 ? 4 : 3;
  const shuffled = [...pool].sort(() => rng() - 0.5);
  return shuffled.slice(0, count);
}

// --- Story continuity --------------------------------------------------
// A running bit/story per channel: characters, setting, last beat.
// Beats are bounded; nextBeatPrompt hands the caller a line that
// picks the story back up where it left off.

export function createStory({ title = null, characters = [], setting = null, at = Date.now() } = {}) {
  return {
    title: title ? String(title).slice(0, 80) : null,
    characters: [...new Set(characters.map((c) => String(c).slice(0, 40)))]
      .slice(0, LORE_LIMITS.storyCharacters),
    setting: setting ? String(setting).slice(0, 120) : null,
    beats: [],
    lastBeat: null,
    startedAt: at,
    updatedAt: at
  };
}

export function advanceStory(story, { beat, character = null, setting = null, at = Date.now() } = {}) {
  const s = story && typeof story === 'object' ? story : createStory({ at });
  s.characters ??= []; s.beats ??= [];
  if (character && !s.characters.includes(String(character))) {
    s.characters.push(String(character).slice(0, 40));
    while (s.characters.length > LORE_LIMITS.storyCharacters) s.characters.shift();
  }
  if (setting) s.setting = String(setting).slice(0, 120);
  if (beat) {
    const text = String(beat).slice(0, 200);
    s.beats.push({ text, character: character ?? null, at });
    while (s.beats.length > LORE_LIMITS.storyBeats) s.beats.shift();
    s.lastBeat = text;
  }
  s.updatedAt = at;
  return s;
}

export function nextBeatPrompt(story, rng = Math.random) {
  if (!story || !story.lastBeat) {
    return pick(rng, [
      'someone start the story. keep it short',
      'chat we need lore. who is this about',
      'set the scene, where are we'
    ]);
  }
  const who = story.characters?.length ? pick(rng, story.characters) : 'he';
  const where = story.setting ? ` back at ${story.setting}` : '';
  return pick(rng, [
    `ok so last time: ${story.lastBeat}. then what`,
    `wait we never finished that story${where}, what did ${who} do next`,
    `${who} lore update when, last beat was crazy`,
    `continue. im listening, barely`
  ]);
}

export const storySummary = (story) => {
  if (!story) return null;
  const parts = [];
  if (story.title) parts.push(story.title);
  if (story.setting) parts.push(`setting: ${story.setting}`);
  if (story.characters?.length) parts.push(`characters: ${story.characters.join(', ')}`);
  if (story.lastBeat) parts.push(`last beat: ${story.lastBeat}`);
  return parts.join(' | ').slice(0, 400) || null;
};

// Channel-attached convenience wrappers.
export function ensureStory(state, channelId, init = {}) {
  const lore = ensureLore(state);
  const ch = ensureChannel(lore, String(channelId), init.at ?? Date.now());
  if (!ch.story) ch.story = createStory(init);
  return ch.story;
}

export function recordStoryBeat(state, channelId, beatOpts = {}) {
  return advanceStory(ensureStory(state, channelId, beatOpts), beatOpts);
}

// --- Summary + privacy -------------------------------------------------
// Compact bounded summary for context / optional AI prompt.
export function channelLoreSummary(state, channelId, { maxChars = 600 } = {}) {
  const lore = ensureLore(state);
  const ch = channelId ? lore.channels[String(channelId)] : null;
  if (!ch) return '';
  const parts = [];
  const topics = Object.entries(ch.topics ?? {})
    .sort((a, b) => b[1].count - a[1].count).slice(0, 6)
    .map(([t, e]) => `${t} (x${e.count})`);
  if (topics.length) parts.push(`chat keeps talking about: ${topics.join(', ')}`);
  const takes = (ch.takes ?? []).slice(-5)
    .map((t) => `${t.name ?? 'someone'} ${t.stance} ${t.topic}`);
  if (takes.length) parts.push(`takes: ${takes.join('; ')}`);
  const jokes = (ch.jokes ?? []).filter((j) => j.confirmed).slice(0, 3)
    .map((j) => `"${j.phrase}"`);
  if (jokes.length) parts.push(`running jokes: ${jokes.join(', ')}`);
  const events = (ch.events ?? []).slice(-3)
    .map((e) => `${e.name ?? 'someone'}: ${e.text}`);
  if (events.length) parts.push(`recent events: ${events.join('; ')}`);
  const story = storySummary(ch.story);
  if (story) parts.push(`ongoing story: ${story}`);
  return parts.join('. ').slice(0, Math.max(0, maxChars));
}

// Privacy wipe: forget everything about one user, everywhere.
// Accepts (state, guildId, userId) or (state, userId).
export function forgetLoreUser(state, guildId, userId) {
  if (userId === undefined) { userId = guildId; guildId = null; }
  const lore = ensureLore(state);
  const id = String(userId);
  const removed = { people: 0, takes: 0, events: 0, jokeMentions: 0, topicMentions: 0 };
  for (const key of Object.keys(lore.people)) {
    if (key === id || key.endsWith(`:${id}`)) {
      delete lore.people[key];
      removed.people += 1;
    }
  }
  for (const ch of Object.values(lore.channels)) {
    const beforeTakes = (ch.takes ?? []).length;
    ch.takes = (ch.takes ?? []).filter((t) => t.userId !== id);
    removed.takes += beforeTakes - ch.takes.length;
    const beforeEvents = (ch.events ?? []).length;
    ch.events = (ch.events ?? []).filter((e) => e.userId !== id);
    removed.events += beforeEvents - ch.events.length;
    for (const joke of ch.jokes ?? []) {
      const before = (joke.people ?? []).length;
      joke.people = (joke.people ?? []).filter((p) => p !== id);
      removed.jokeMentions += before - joke.people.length;
      joke.confirmed = joke.count >= 3 && joke.people.length >= 2;
    }
    ch.jokes = (ch.jokes ?? []).filter((j) => j.people.length > 0);
    for (const entry of Object.values(ch.topics ?? {})) {
      const before = (entry.people ?? []).length;
      entry.people = (entry.people ?? []).filter((p) => p !== id);
      removed.topicMentions += before - entry.people.length;
    }
  }
  return removed;
}

// Drop stale lore (old takes/events/topics) so summaries stay fresh.
export function pruneLore(state, now = Date.now(), { maxAgeMs = 90 * DAY } = {}) {
  const lore = ensureLore(state);
  let pruned = 0;
  for (const ch of Object.values(lore.channels)) {
    const keep = (list) => (list ?? []).filter((e) => now - (e.at ?? e.lastAt ?? now) <= maxAgeMs);
    const before = (ch.takes?.length ?? 0) + (ch.events?.length ?? 0) + (ch.jokes?.length ?? 0);
    ch.takes = keep(ch.takes);
    ch.events = keep(ch.events);
    ch.jokes = (ch.jokes ?? []).filter((j) => now - (j.lastAt ?? now) <= maxAgeMs);
    pruned += before - (ch.takes.length + ch.events.length + ch.jokes.length);
    for (const [topic, entry] of Object.entries(ch.topics ?? {})) {
      if (now - (entry.lastAt ?? now) > maxAgeMs) { delete ch.topics[topic]; pruned += 1; }
    }
  }
  return pruned;
}
