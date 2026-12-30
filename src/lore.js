// Lore — deep conversation memory, pure logic, no I/O, no AI.
// A bounded topic graph per channel + per person: what chat keeps
// talking about, who holds which take, running jokes that multiple
// people repeat, and notable events. Feeds days-later callbacks
// ("u still on that X take?"), debate memory, follow-up question
// chains, story continuity, and a compact summary for context /
// optional AI prompts. Everything is capped so state can't balloon.
//
// Memory architecture (P3), three layers across three files:
//   short-term  — people-memory.js profile callbacks/likes/bits and
//                 this file's per-channel topics (what's live now);
//   long-term   — memory-long.js takes/bits/jokes/phrases (semantic,
//                 relevance-decayed, weeks);
//   episodic    — dated future events (competition next week, exam
//                 tomorrow) extracted HERE (shared, no import cycle:
//                 memory-long imports lore, never the reverse),
//                 stored per-person in memory-long.js (authoritative,
//                 dueEpisodicCallbacks) and mirrored per-channel in
//                 ch.events below for channel context. An episodic
//                 event is pending -> due (askAfter..windowEndsAt)
//                 -> asked/resolved/cancelled/expired; the callback
//                 ("how'd that competition go?") only fires inside
//                 the window, when relevant or when they return.
//
// State shape (created lazily on whatever object the parent passes):
//   state.lore = {
//     channels: { [id]: { guildId, lastAt,
//                         topics: { [t]: {count, lastAt, people[]} },
//                         takes: [{userId, guildId, name, topic, stance, at}],
//                         jokes: [{phrase, count, people[], firstAt, lastAt}],
//                         events: [{userId, guildId, name, kind, text, at}],
//                         story: {...} | null } },
//     people: { [`${guildId}:${userId}`]: { name, topics: [], takes: [] } }
//   }

import { extractTopic } from './lines.js';
import { cleanTopicWords, containsSlur } from './safety.js';
import { isSensitive } from './social.js';

export const LORE_LIMITS = Object.freeze({
  channels: 60,
  topicsPerChannel: 40,
  peoplePerTopic: 12,
  takesPerChannel: 60,
  jokesPerChannel: 30,
  eventsPerChannel: 30,
  episodicPerChannel: 20,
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
  if (!s.lore.channels || typeof s.lore.channels !== 'object'
    || Array.isArray(s.lore.channels)) s.lore.channels = {};
  if (!s.lore.people || typeof s.lore.people !== 'object'
    || Array.isArray(s.lore.people)) s.lore.people = {};
  return s.lore;
}

const personKey = (guildId, userId) => (guildId ? `${guildId}:${userId}` : String(userId));

function ensureChannel(lore, channelId, at, guildId = null) {
  let ch = lore.channels[channelId];
  if (!ch) {
    ch = {
      guildId: guildId != null ? String(guildId) : null,
      lastAt: at, topics: {}, takes: [], jokes: [], events: [], story: null
    };
    lore.channels[channelId] = ch;
    // Fair-share cap: evict the least-recently-active channel of
    // whichever guild holds the most lore channels, so one busy
    // guild never flushes another guild's channel lore.
    while (Object.keys(lore.channels).length > LORE_LIMITS.channels) {
      const counts = new Map();
      for (const c of Object.values(lore.channels)) {
        const g = c.guildId ?? 'untagged';
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
      const biggest = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])[0][0];
      const victim = Object.keys(lore.channels)
        .filter((id) => (lore.channels[id].guildId ?? 'untagged') === biggest)
        .sort((a, b) => (lore.channels[a].lastAt ?? 0)
          - (lore.channels[b].lastAt ?? 0))[0];
      delete lore.channels[victim];
    }
  }
  if (guildId != null && ch.guildId == null) ch.guildId = String(guildId);
  ch.topics ??= {}; ch.takes ??= []; ch.jokes ??= []; ch.events ??= [];
  ch.lastAt = Math.max(ch.lastAt ?? 0, at);
  return ch;
}

// Guild guard for channel reads: a channel tagged with another
// guild is invisible; untagged legacy channels stay readable by
// channelId (their origin is unknown, the id is the scope).
const channelVisibleIn = (ch, guildId) => guildId == null
  || ch?.guildId == null
  || String(ch.guildId) === String(guildId);

function ensurePerson(lore, guildId, userId, name) {
  const key = personKey(guildId, userId);
  let person = lore.people[key];
  if (!person) {
    person = { name: name ?? null, topics: [], takes: [] };
    lore.people[key] = person;
    // Fair-share cap per guild (key prefix), oldest-inserted first
    // within the guild holding the most people records.
    while (Object.keys(lore.people).length > LORE_LIMITS.people) {
      const guildOfKey = (k) => (k.includes(':')
        ? k.slice(0, k.lastIndexOf(':')) : 'dm');
      const counts = new Map();
      for (const k of Object.keys(lore.people)) {
        counts.set(guildOfKey(k), (counts.get(guildOfKey(k)) ?? 0) + 1);
      }
      const biggest = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])[0][0];
      const victim = Object.keys(lore.people)
        .find((k) => guildOfKey(k) === biggest);
      delete lore.people[victim];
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
  const cleaned = String(raw).replace(TRAILING_FILLER, '');
  const t = cleanTopicWords(cleaned);
  return t ? t.slice(0, LORE_LIMITS.topicChars).trim() : null;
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
  if (!candidate || containsSlur(candidate)) return null;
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
  if (!raw || raw.length > 300 || isSensitive(raw) || containsSlur(raw)) {
    return null;
  }
  for (const { kind, re } of EVENT_PATTERNS) {
    if (re.test(raw)) {
      // Store a cleaned slice, never mentions/links verbatim.
      const text_ = raw.replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
        .replace(/\s+/g, ' ').trim().slice(0, LORE_LIMITS.eventChars);
      return { kind, text: text_ };
    }
  }
  return null;
}

// --- Episodic events: future-dated, callback when due ---------------
// Casual life events only: competition / exam / trip / interview /
// game release / birthday-ish. Labels are deliberately generic —
// a trip's destination, an interview's company and a birthday's
// exact date/age are NEVER stored (privacy: isSensitive refuses the
// message outright, with one narrow carve-out: "my birthday is next
// week" stores only {kind:'birthday'} + an approximate window, and
// only when no exact date, age or other sensitive content is present).
export const EPISODIC_KINDS = Object.freeze(
  ['competition', 'exam', 'trip', 'interview', 'release', 'birthday']);

export const EPISODIC_DEFAULTS = Object.freeze({
  horizonDays: 180,          // further out than this: not stored
  returningGapMs: 4 * 60 * 60_000, // absence that counts as "returning"
  cooldownMs: 3 * DAY,       // min gap between episodic asks per person
  // Ask this long after the (approximate) event time...
  askDelayMs: Object.freeze({
    competition: 12 * 3_600_000, exam: 12 * 3_600_000,
    interview: 12 * 3_600_000, release: DAY, trip: 4 * DAY, birthday: 0
  }),
  // ...and stop asking this many days after askAfter (stale = weird).
  windowDays: Object.freeze({
    competition: 10, exam: 10, interview: 10,
    release: 14, trip: 14, birthday: 7
  }),
  importance: Object.freeze({
    competition: 1.2, exam: 1.1, interview: 1.2,
    trip: 0.9, release: 0.7, birthday: 1
  })
});

export function episodicWindow(kind, eventAt) {
  const askAfter = eventAt
    + (EPISODIC_DEFAULTS.askDelayMs[kind] ?? 12 * 3_600_000);
  return {
    askAfter,
    windowEndsAt: askAfter
      + (EPISODIC_DEFAULTS.windowDays[kind] ?? 10) * DAY
  };
}

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fourteen: 14
};
const WEEKDAYS = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4,
  friday: 5, saturday: 6
};
const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3,
  april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7,
  august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9,
  nov: 10, november: 10, dec: 11, december: 11
};

// Approximate future time from casual phrasing. UTC weekday math so
// it is deterministic under an injected clock; the due window is
// days wide, so timezone slop is absorbed. Returns
// { at, whenLabel, confidence, explicit } | null. `explicit:false`
// means a vague "coming up / soon" (caller defaults ~a week out).
export function parseFutureWhen(text, now = Date.now()) {
  const t = ` ${String(text ?? '').toLowerCase()} `;
  const num = (s) => (NUMBER_WORDS[s] ?? Number(s));
  let m = t.match(/\bin\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen)\s+(day|week|month)s?\b/)
    ?? t.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen)\s+(day|week|month)s?\s+from now\b/);
  if (m) {
    const days = num(m[1]) * (m[2] === 'week' ? 7 : m[2] === 'month' ? 30 : 1);
    return { at: now + days * DAY, whenLabel: m[0].trim(), confidence: 0.9, explicit: true };
  }
  if (/\bday after tomorrow\b/.test(t)) {
    return { at: now + 2 * DAY, whenLabel: 'day after tomorrow', confidence: 0.95, explicit: true };
  }
  if (/\btomorrow\b/.test(t)) {
    return { at: now + DAY, whenLabel: 'tomorrow', confidence: 0.95, explicit: true };
  }
  if (/\bnext week\b/.test(t)) {
    return { at: now + 7 * DAY, whenLabel: 'next week', confidence: 0.85, explicit: true };
  }
  if (/\bnext month\b/.test(t)) {
    return { at: now + 30 * DAY, whenLabel: 'next month', confidence: 0.8, explicit: true };
  }
  if (/\bin a few days\b/.test(t)) {
    return { at: now + 3 * DAY, whenLabel: 'in a few days', confidence: 0.6, explicit: true };
  }
  if (/\bin a couple( of)? days\b/.test(t)) {
    return { at: now + 2 * DAY, whenLabel: 'in a couple days', confidence: 0.65, explicit: true };
  }
  const dow = new Date(now).getUTCDay();
  m = t.match(/\b(this|next)\s+weekend\b/);
  if (m) {
    let ahead = (6 - dow + 7) % 7; // days to Saturday
    if (m[1] === 'next') ahead += 7;
    return { at: now + ahead * DAY, whenLabel: m[0].trim(), confidence: 0.8, explicit: true };
  }
  m = t.match(/\b(?:(this|next|on)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (m) {
    let ahead = (WEEKDAYS[m[2]] - dow + 7) % 7;
    if (ahead === 0 && m[1] === 'next') ahead = 7;
    return { at: now + ahead * DAY, whenLabel: m[0].trim(), confidence: 0.85, explicit: true };
  }
  m = t.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (m) {
    const d = new Date(now);
    let at = Date.UTC(d.getUTCFullYear(), MONTHS[m[1]], Number(m[2]),
      d.getUTCHours());
    if (at < now - DAY) {
      at = Date.UTC(d.getUTCFullYear() + 1, MONTHS[m[1]], Number(m[2]),
        d.getUTCHours());
    }
    return { at, whenLabel: m[0].trim(), confidence: 0.9, explicit: true, exactDate: true };
  }
  if (/\b(today|tonight)\b/.test(t)) {
    return { at: now, whenLabel: 'today', confidence: 0.9, explicit: true };
  }
  if (/\bthis week\b/.test(t)) {
    return { at: now + 3 * DAY, whenLabel: 'this week', confidence: 0.5, explicit: true };
  }
  if (/\b(coming up|upcoming|soon|around the corner)\b/.test(t)) {
    return { at: now + 7 * DAY, whenLabel: 'coming up', confidence: 0.4, explicit: false };
  }
  return null;
}

const EPISODIC_REFUSE = /\b(kill myself|killing myself|end it all|self[- ]?harm|suicid\w*|i live (in|at|near)|my (house|home|school|real name|actual name) is|go to school at)\b|\b\d{1,5}\s+[a-z]+(?:\s+[a-z]+)?\s+(street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd)\b/i;
const EXACT_BIRTHDAY = /\b(turning|turns|turn)\s+\d+|\b\d{1,2}(st|nd|rd|th)\s+birthday\b|\bborn (in|on)\b|\b\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?\b|\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+\d{1,2}\b/i;
const LABEL_STOP = new Set(('the a an my our this that next big huge '
  + 'really very so i im ive got have has had is are was were '
  + 'for to of in on at and or but with about into upcoming coming '
  + 'tomorrow today tonight week weekend month soon').split(' '));
const EXAM_SUBJECTS = new Set(('math algebra geometry calculus english '
  + 'history science biology chemistry physics spanish french geography '
  + 'economics psychology cs coding french german latin anatomy').split(' '));

const labelWordsBefore = (clause, keywordIndex, max = 2) => {
  const before = clause.slice(0, keywordIndex).toLowerCase()
    .replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean);
  const kept = [];
  for (let i = before.length - 1; i >= 0 && kept.length < max; i--) {
    const w = before[i].replace(/'/g, '');
    if (LABEL_STOP.has(w) || (w.length < 2 && !/^\d+$/.test(w))) {
      if (kept.length) break;
      continue;
    }
    kept.unshift(w);
  }
  return kept;
};

function episodicFromClause(clause, now) {
  const t = clause.toLowerCase();
  const when = parseFutureWhen(t, now);
  const futureIntent = Boolean(when)
    || /\b(have|got|getting|preparing|studying|training|practicing|going to|gonna|will|entering|competing)\b/.test(t);
  if (!futureIntent) return null;
  // Past-tense report with no future marker is history, not episodic.
  if (!when && /\b(yesterday|last week|last night|had|went|finished)\b/.test(t)) {
    return null;
  }
  const eventAt = when?.at ?? now + 7 * DAY;
  if (eventAt < now - 12 * 3_600_000
    || eventAt > now + EPISODIC_DEFAULTS.horizonDays * DAY) return null;
  const boost = /\b(big|huge|final|championship|state|national|important)\b/.test(t)
    ? 0.25 : 0;
  const make = (kind, label) => ({
    kind,
    label: label.slice(0, LORE_LIMITS.topicChars),
    eventAt,
    ...episodicWindow(kind, eventAt),
    importance: Math.min(1.6,
      (EPISODIC_DEFAULTS.importance[kind] ?? 1) + boost),
    confidence: when?.confidence ?? 0.45,
    whenLabel: when?.whenLabel ?? null,
    explicit: when?.explicit ?? false
  });

  let m;
  // Birthday: own, casual, relative timing only. Exact date/age was
  // refused by the caller; someone else's birthday is not stored.
  if (/\b(my|our)\s+(birthday|bday)\b/.test(t)
    || /\bbirthday party\b[^.]*\b(for me|my)\b/.test(t)
    || /\bmy birthday party\b/.test(t)) {
    if (!when) return null; // needs a rough when, else it never comes due
    return make('birthday', /party/.test(t) ? 'birthday party' : 'birthday');
  }
  if ((m = t.match(/\b(competition|tournament|championship|tryouts?|audition|recital|meet|race|match)\b/))) {
    const activity = labelWordsBefore(t, m.index)
      .filter((w) => !['state', 'national'].includes(w));
    const word = m[1].startsWith('tryout') ? 'tryouts' : m[1];
    return make('competition',
      [...activity, word].join(' ').trim() || word);
  }
  if ((m = t.match(/\b(exam|finals?|midterm|quiz|test)\b/))) {
    // Bare "test" needs ownership/subject ("testing the bot" is not
    // an exam); the other keywords are unambiguous enough.
    const subject = labelWordsBefore(t, m.index, 1)
      .find((w) => EXAM_SUBJECTS.has(w));
    if (m[1] === 'test' && !subject
      && !/\b(my|have|got|a|the|studying for)\b[^.]*\btest\b/.test(t)) {
      return null;
    }
    const word = m[1] === 'final' ? 'final' : m[1];
    return make('exam', subject ? `${subject} ${word}` : word);
  }
  if (/\b(interview|interviewing)\b/.test(t)
    && !/\b(watching|watch|seen|seeing|saw)\b[^.]*\binterview\b/.test(t)) {
    return make('interview', 'interview');
  }
  if ((m = t.match(/\b(road trip|trip|vacation|flight|traveling|travelling|flying|going away)\b/))
    && !/\b(dont|don't|do not|never)\s+trip\b/.test(t)) {
    // Destination is never captured: label stays generic on purpose.
    const label = m[1] === 'road trip' ? 'road trip'
      : m[1] === 'vacation' ? 'vacation' : 'trip';
    return make('trip', label);
  }
  if ((m = t.match(/\b(drops|releases|comes out|launches|launching|releasing)\b/))) {
    const title = labelWordsBefore(t, m.index, 4)
      .filter((w) => !['game', 'new', 'it', 'that', 'this'].includes(w));
    if (!title.length) return null; // "it drops tomorrow": no label, no store
    return make('release', `${title.join(' ')} release`);
  }
  if ((m = t.match(/\b([a-z0-9][a-z0-9' -]{1,30}?)\s+release\b/)) && when) {
    const title = m[1].split(/\s+/)
      .filter((w) => !LABEL_STOP.has(w) && w !== 'game' && w !== 'new')
      .slice(-4);
    if (title.length) return make('release', `${title.join(' ')} release`);
  }
  return null;
}

// One message -> episodic candidates (usually 0 or 1; clauses split
// so "exam tomorrow and competition next week" keeps separate dates).
export function extractEpisodicEvents(text, { now = Date.now(), at } = {}) {
  const raw = String(text ?? '').trim();
  const base = at ?? now;
  if (!raw || raw.length > 300 || /^[!/]/.test(raw)) return [];
  if (containsSlur(raw) || EPISODIC_REFUSE.test(raw)) return [];
  if (EXACT_BIRTHDAY.test(raw) && /\b(birthday|bday|born)\b/i.test(raw)) {
    return [];
  }
  if (isSensitive(raw)) {
    // Narrow birthday carve-out (see header): only the phrase
    // "my birthday is" may be the sensitive trigger, nothing else.
    const stripped = raw.replace(/\bmy birthday is\b/gi, ' ');
    if (stripped === raw || isSensitive(stripped)) return [];
  }
  const clauses = raw.split(/\s*(?:,|;|\band\b|\bbut\b)\s*/i)
    .filter((c) => c.trim().length >= 3);
  const out = [];
  const seen = new Set();
  for (const clause of clauses.length ? clauses : [raw]) {
    const event = episodicFromClause(clause, base);
    if (!event) continue;
    const key = `${event.kind}:${event.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(event);
  }
  return out;
}

const EPISODIC_SYNONYMS = {
  competition: ['competition', 'tournament', 'championship', 'match',
    'tryouts', 'audition', 'recital', 'race', 'meet'],
  exam: ['exam', 'test', 'final', 'finals', 'midterm', 'quiz'],
  trip: ['trip', 'vacation', 'travel', 'traveling', 'flight'],
  interview: ['interview', 'interviewing'],
  release: ['release', 'drops', 'dropped', 'launch', 'launched'],
  birthday: ['birthday', 'bday', 'party']
};

// Does this text mention the event (label words or kind synonyms)?
export function episodicMentioned(event, text) {
  if (!event || !text) return false;
  const tokens = new Set(String(text).toLowerCase()
    .replace(/[^a-z0-9' -]/g, ' ').split(/\s+/)
    .map((w) => w.replace(/'/g, '')).filter(Boolean));
  const labelTokens = String(event.label ?? '').toLowerCase().split(/\s+/)
    .filter((w) => w.length > 2);
  if (labelTokens.length
    && labelTokens.every((w) => tokens.has(w))) return true;
  // A distinctive label word ("robotics") alone counts as relevant.
  const distinctive = labelTokens.filter((w) =>
    !(EPISODIC_SYNONYMS[event.kind] ?? []).includes(w));
  if (distinctive.some((w) => tokens.has(w))) return true;
  return (EPISODIC_SYNONYMS[event.kind] ?? [event.kind])
    .some((w) => tokens.has(w));
}

// Outcome/cancel/postpone report for a pending event, or null.
// kinds: which event kinds the text mentions (empty = generic
// "it went well", caller only applies it when unambiguous).
export function detectEpisodicOutcome(text) {
  const t = String(text ?? '').toLowerCase();
  if (!t || t.length > 300 || isSensitive(t)) return null;
  const kinds = EPISODIC_KINDS.filter((kind) =>
    (EPISODIC_SYNONYMS[kind] ?? []).some((w) =>
      new RegExp(`\\b${w}\\b`).test(t)));
  if (/\b(cancelled|canceled|called off|not happening anymore)\b/.test(t)) {
    return { status: 'cancelled', outcome: null, kinds };
  }
  if (/\b(postponed|pushed back|rescheduled|moved to|delayed)\b/.test(t)) {
    return { status: 'postponed', outcome: null, kinds };
  }
  const positive = /\b(won|aced|passed|crushed it|went (really |so )?well|went (really |so )?good|it was (fun|great|amazing)|got the job|got hired|back from|just got back|nailed it|smashed it)\b/.test(t);
  const negative = /\b(lost|failed|bombed|flopped|went (really |so )?bad|went (really |so )?terrible|didnt get|didn't get|choked|threw)\b/.test(t);
  const done = /\b(it happened|its over|it's over|finally done|done with|finished|survived)\b/.test(t);
  if (!positive && !negative && !done) return null;
  // A generic outcome with no event mention only counts when it is
  // clearly about a finished thing ("it went well"), not smalltalk.
  if (!kinds.length && !/\bit (went|was)\b|\bjust got back\b/.test(t)) {
    return null;
  }
  return {
    status: 'resolved',
    outcome: positive ? 'positive' : negative ? 'negative' : 'done',
    kinds
  };
}

// Dry one-liner asking about a due event. Second person by default;
// pass a name to ask about them. Lowercase, short, corny-safe.
export function episodicCallbackLine(event, {
  name = null, now = Date.now(), rng = Math.random
} = {}) {
  if (!event?.kind) return null;
  const label = String(event.label ?? event.kind).slice(0, 40);
  const who = name ? `${String(name).slice(0, 32)}, ` : '';
  let lines;
  if (event.kind === 'birthday') {
    lines = now - (event.eventAt ?? now) < 1.5 * DAY
      ? [`${who}happy birthday btw`, 'happy birthday btw']
      : [`${who}how was ur birthday btw`, 'how was the birthday btw'];
  } else if (event.kind === 'trip') {
    lines = [`${who}how was the ${label} btw`, `how was the ${label}`];
  } else if (event.kind === 'release') {
    const title = label.replace(/\s+release$/, '');
    lines = [`${who}u try ${title} yet?`, `${title} dropped btw, u play it yet?`];
  } else if (event.kind === 'interview') {
    lines = [`${who}how'd the interview go btw`, 'how did the interview go'];
  } else {
    lines = [
      `${who}how'd that ${label} go btw`,
      `wait, how did the ${label} go`,
      `${label} update. how'd it go`
    ];
  }
  const line = pick(rng, lines.filter((l) => l.length <= 90));
  return line ? line.toLowerCase() : null;
}

// --- Recording ---------------------------------------------------------
// One call per human message. Returns what was learned so the caller
// can react ("new running joke just dropped") if it wants.
export function recordLore(state, {
  channelId, guildId = null, userId, name = null, text = '',
  topic = null, at = Date.now(), event = null,
  sentiment = null, supportOnly = false
} = {}) {
  if (!channelId || !userId) return { recorded: false };
  // Support/venting turns record nothing (caller passes sentiment,
  // same gate as memory-long/people-memory).
  const mood = typeof sentiment === 'string' ? sentiment : sentiment?.mood;
  if (supportOnly || ['venting', 'sad', 'serious'].includes(mood)) {
    return { recorded: false, skipped: 'support' };
  }
  const lore = ensureLore(state);
  const ch = ensureChannel(lore, String(channelId), at, guildId);
  const { person } = ensurePerson(lore, guildId, userId, name);
  const body = String(text ?? '');
  // Privacy door: sensitive/slur content records NOTHING here (topic,
  // take, joke or event). Sole exception is the casual-birthday
  // episodic carve-out inside extractEpisodicEvents, which stores
  // only a generic label + rough window.
  const episodicCandidates = body ? extractEpisodicEvents(body, { now: at }) : [];
  const sensitive = Boolean(body) && (isSensitive(body) || containsSlur(body));
  if (sensitive && !episodicCandidates.length) {
    return { recorded: false, skipped: 'sensitive' };
  }

  const stance = sensitive ? null : detectStance(body);
  const topicName = sensitive ? null
    : extractLoreTopic(body, topic ?? stance?.topic);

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
    take = {
      userId: String(userId),
      guildId: guildId != null ? String(guildId) : null,
      name: name ?? null, topic: stance.topic, stance: stance.stance, at
    };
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
  const phrase = sensitive ? null : jokePhrase(body);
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

  // Episodic lifecycle in-channel: an outcome report resolves the
  // pending event so nobody asks about it again; a fresh mention of
  // a future event creates/updates the pending entry (dedupe by
  // user+kind+label, a new date reschedules it).
  const resolvedEpisodic = [];
  const outcome = sensitive ? null : detectEpisodicOutcome(body);
  if (outcome) {
    const mine = (ch.events ?? []).filter((e) => e.episodic
      && e.userId === String(userId)
      && ['pending', 'asked'].includes(e.status ?? 'pending'));
    const targets = outcome.kinds.length
      ? mine.filter((e) => outcome.kinds.includes(e.kind)
        || episodicMentioned(e, body))
      : (mine.length === 1 ? mine : []);
    for (const entry of targets) {
      if (outcome.status === 'postponed'
        && episodicCandidates.some((c) => c.kind === entry.kind
          && c.explicit)) {
        continue; // extraction below carries the new date
      }
      if (outcome.status === 'postponed') {
        entry.eventAt += 7 * DAY;
        Object.assign(entry, episodicWindow(entry.kind, entry.eventAt));
        entry.status = 'pending';
      } else {
        entry.status = outcome.status;
        entry.outcome = outcome.outcome;
        entry.resolvedAt = at;
      }
      entry.lastAt = at;
      resolvedEpisodic.push(entry);
    }
  }
  const episodic = [];
  for (const candidate of episodicCandidates) {
    if (outcome && outcome.status !== 'postponed'
      && (outcome.kinds.includes(candidate.kind)
        || resolvedEpisodic.some((e) => e.kind === candidate.kind))) {
      continue; // outcome report closes it; don't re-create it
    }
    const live = (ch.events ?? []).filter((e) => e.episodic
      && e.userId === String(userId) && e.kind === candidate.kind
      && ['pending', 'asked'].includes(e.status ?? 'pending'));
    let entry = live.find((e) => e.label === candidate.label)
      ?? live.find((e) => e.label.endsWith(` ${candidate.label}`)
        || candidate.label.endsWith(` ${e.label}`));
    if (entry) {
      entry.refs = Math.min(50, (entry.refs ?? 1) + 1);
      entry.lastAt = at;
      if (candidate.explicit
        && Math.abs(candidate.eventAt - entry.eventAt) > 12 * 3_600_000) {
        entry.eventAt = candidate.eventAt;
        entry.askAfter = candidate.askAfter;
        entry.windowEndsAt = candidate.windowEndsAt;
        entry.status = 'pending';
      }
      entry.importance = Math.max(entry.importance ?? 1, candidate.importance);
    } else {
      entry = {
        userId: String(userId),
        guildId: guildId != null ? String(guildId) : null,
        name: name ?? null,
        kind: candidate.kind, label: candidate.label,
        text: candidate.label, episodic: true, status: 'pending',
        eventAt: candidate.eventAt, askAfter: candidate.askAfter,
        windowEndsAt: candidate.windowEndsAt,
        importance: candidate.importance, confidence: candidate.confidence,
        refs: 1, at, firstAt: at, lastAt: at, lastCallbackAt: 0
      };
      ch.events.push(entry);
    }
    episodic.push(entry);
  }
  // Bound episodic entries separately so a burst of plans can't
  // evict all channel history (and vice versa via eventsPerChannel).
  let episodicCount = (ch.events ?? []).filter((e) => e.episodic).length;
  while (episodicCount > LORE_LIMITS.episodicPerChannel) {
    const idx = ch.events.findIndex((e) => e.episodic
      && !['pending', 'asked'].includes(e.status ?? 'pending'));
    ch.events.splice(idx >= 0 ? idx
      : ch.events.findIndex((e) => e.episodic), 1);
    episodicCount -= 1;
  }

  let recordedEvent = episodic[0] ?? null;
  const detected = event
    ? { kind: event.kind ?? 'life',
        text: String(event.text ?? body)
          .replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
          .replace(/\s+/g, ' ').trim().slice(0, LORE_LIMITS.eventChars) }
    : (episodic.length ? null : detectEvent(body));
  if (detected && detected.text && !isSensitive(detected.text)) {
    recordedEvent = {
      userId: String(userId),
      guildId: guildId != null ? String(guildId) : null,
      name: name ?? null, ...detected, at
    };
    ch.events.push(recordedEvent);
  }
  while (ch.events.length > LORE_LIMITS.eventsPerChannel) ch.events.shift();

  return {
    recorded: true, topic: topicName, stance, take, joke,
    event: recordedEvent, episodic, resolvedEpisodic
  };
}

// --- Callbacks ---------------------------------------------------------
// Days-later lines from old takes / jokes / events. Nothing fresher
// than 12h (that's just the current conversation), prefer 1+ days.
const CALLBACK_MIN_AGE = 12 * 3_600_000;

export function callbackLines(state, {
  channelId, guildId = null, userId = null, now = Date.now(),
  rng = Math.random, limit = 3, text = null, returning = false, gapMs = 0
} = {}) {
  const lore = ensureLore(state);
  const ch = channelId ? lore.channels[String(channelId)] : null;
  if (!ch || !channelVisibleIn(ch, guildId)) return [];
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
  // Due episodic events first: inside the ask window, and only when
  // the topic is live again, they're returning after an absence, or
  // the caller supplied no context (caller-asserted moment). Never
  // random mid-conversation. Pure: marking asked is
  // memory-long's dueEpisodicCallbacks({commit:true}) job.
  const isReturning = returning
    || gapMs >= EPISODIC_DEFAULTS.returningGapMs;
  for (const ev of (ch.events ?? []).filter((e) => e.episodic
    && (e.status ?? 'pending') === 'pending'
    && now >= (e.askAfter ?? Infinity) && now <= (e.windowEndsAt ?? 0)
    && (!userId || e.userId === String(userId))).slice(-2)) {
    if (text && !isReturning && !episodicMentioned(ev, text)) continue;
    const line = episodicCallbackLine(ev, {
      name: userId && ev.userId === String(userId) ? null : ev.name,
      now, rng
    });
    if (line) lines.unshift(line);
  }
  for (const ev of (ch.events ?? []).filter((e) => !e.episodic
    && now - e.at >= DAY).slice(-2)) {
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
export function debateMemory(state, topic,
  { channelId = null, guildId = null } = {}) {
  const lore = ensureLore(state);
  const wanted = cleanTopic(topic) ?? String(topic ?? '').toLowerCase();
  if (!wanted) return [];
  // With a guildId, other guilds' channels/takes don't count
  // (untagged legacy entries stay visible for back-compat).
  // Unscoped keeps the old everywhere view (owner/debug).
  const channels = (channelId
    ? [lore.channels[String(channelId)]].filter(Boolean)
    : Object.values(lore.channels))
    .filter((ch) => channelVisibleIn(ch, guildId));
  const out = [];
  for (const ch of channels) {
    for (const take of ch.takes ?? []) {
      const takeGuild = take.guildId ?? ch.guildId;
      if (guildId != null && takeGuild
        && String(takeGuild) !== String(guildId)) continue;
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
export function channelLoreSummary(state, channelId,
  { maxChars = 600, guildId = null } = {}) {
  const lore = ensureLore(state);
  const ch = channelId ? lore.channels[String(channelId)] : null;
  if (!ch || !channelVisibleIn(ch, guildId)) return '';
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
    .map((e) => (e.episodic
      ? `${e.name ?? 'someone'}: ${e.label} (${e.status ?? 'pending'})`
      : `${e.name ?? 'someone'}: ${e.text}`));
  if (events.length) parts.push(`recent events: ${events.join('; ')}`);
  const story = storySummary(ch.story);
  if (story) parts.push(`ongoing story: ${story}`);
  return parts.join('. ').slice(0, Math.max(0, maxChars));
}

// Privacy wipe: forget everything about one user — people
// record, takes, events (incl. episodic mirror), joke/topic
// mentions. Accepts (state, guildId, userId) or (state, userId).
// With a guildId the wipe is scoped to that guild's people record
// and channels (untagged legacy channels, origin unknown, are
// wiped too — forget-me errs on the side of forgetting); other
// guilds' records stand. No guildId wipes everywhere.
export function forgetLoreUser(state, guildId, userId) {
  if (userId === undefined) { userId = guildId; guildId = null; }
  const lore = ensureLore(state);
  const id = String(userId);
  const removed = { people: 0, takes: 0, events: 0, episodic: 0, jokeMentions: 0, topicMentions: 0 };
  for (const key of Object.keys(lore.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : null;
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (keyUser !== id) continue;
    if (guildId != null && keyGuild != null
      && keyGuild !== String(guildId)) continue;
    delete lore.people[key];
    removed.people += 1;
  }
  for (const ch of Object.values(lore.channels)) {
    if (guildId != null && ch.guildId != null
      && String(ch.guildId) !== String(guildId)) continue;
    const beforeTakes = (ch.takes ?? []).length;
    ch.takes = (ch.takes ?? []).filter((t) => t.userId !== id);
    removed.takes += beforeTakes - ch.takes.length;
    const beforeEvents = (ch.events ?? []).length;
    removed.episodic += (ch.events ?? [])
      .filter((e) => e.userId === id && e.episodic).length;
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
    // Episodic entries live by their due window (+7d grace), not by
    // mention age; resolved/cancelled ones go after 30 days.
    ch.events = (ch.events ?? []).filter((e) => {
      if (!e.episodic) return now - (e.at ?? e.lastAt ?? now) <= maxAgeMs;
      if (['resolved', 'cancelled'].includes(e.status)) {
        return now - (e.resolvedAt ?? e.lastAt ?? e.at ?? now) <= 30 * DAY;
      }
      return now <= (e.windowEndsAt ?? e.at ?? now) + 7 * DAY;
    });
    ch.jokes = (ch.jokes ?? []).filter((j) => now - (j.lastAt ?? now) <= maxAgeMs);
    pruned += before - (ch.takes.length + ch.events.length + ch.jokes.length);
    for (const [topic, entry] of Object.entries(ch.topics ?? {})) {
      if (now - (entry.lastAt ?? now) > maxAgeMs) { delete ch.topics[topic]; pruned += 1; }
    }
  }
  return pruned;
}
