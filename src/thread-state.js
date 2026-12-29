// Conversation thread state — pure logic, no I/O, no AI, no env.
//
// One thread per (userId, channelId): what the conversation is
// about, what the bot last offered/claimed, and how a short reply
// ("jihad", "the second one", "yeah", "why", "speak to me boy")
// resolves against that state instead of being read as a brand-new
// topic. This is the layer that fixes, by construction:
//
//   bot:  "...a topic (patience, women, jihad), or a claim..."
//   user: "jihad"            -> option pick, NOT a new topic, and
//                               NOT the same generic menu again
//   user: "speak to me boy"  -> continue command, topic "speak"
//                               must never exist
//   user: "tell me about Islam and what's good about it"
//                            -> broad question; the generic menu
//                               is allowed at most once per thread
//                               and a near-duplicate reply to the
//                               same user is banned in every
//                               category (replyGuard/guardReply)
//
// Integration contract for the caller (chat/brain):
//   const thread = getOrCreateThread(store, { userId, channelId });
//   const { resolved } = noteUserTurn(thread, text);
//   // resolved.kind 'option'  -> answer resolved.query (expanded,
//   //   e.g. "what is jihad"), topic=resolved.topic,
//   //   subtopic=resolved.subtopic; never re-send the menu.
//   // 'continue'/'why'/'affirm'/'deny' -> answer about
//   //   resolved.topic / resolved.refersTo (botLastClaim or the
//   //   open question), pass topic + threadSummary(thread) into
//   //   localThink opts.topic / opts.dialogue.
//   const guard = guardReply(thread, candidate, { userText: text });
//   if (!guard.ok) regenerate — guard.reason says why
//     ('menu-repeat' | 'near-duplicate' | 'repeated-opener') and
//     guard.shape gives the expected answer shape for broad
//     questions. guard.revised is set when only the opener clashed.
//   noteBotTurn(thread, sentText, { topic });  // after sending
//
// Threads are plain JSON-safe objects (serializeThread /
// deserializeThread / serializeStore) so the caller can persist
// them in state.json as-is. All time is injectable ({ now }) and
// every function mutates the thread in place and also returns a
// summary, so callers can use whichever style fits.

import { detectStance } from './converse.js';

export const THREAD_STATE_VERSION = 1;
// A thread with no turn for this long is stale: note* resets it,
// getOrCreateThread replaces it, pruneThreadStore drops it.
export const THREAD_TTL_MINUTES = 30;
// Offered options go stale faster than the thread itself: "2"
// twenty minutes after a menu is not a menu pick anymore.
export const OPTIONS_TTL_MINUTES = 15;
export const MAX_TOPIC_STACK = 6;
export const MAX_OPEN_QUESTIONS = 4;
export const MAX_PENDING_OPTIONS = 8;
export const MAX_USED_OPENERS = 12;
export const MAX_REPLY_HISTORY = 12;
// Near-duplicate ban: Jaccard over content tokens, or containment
// (one reply almost wholly inside the other) for reworded menus.
export const SIMILARITY_THRESHOLD = 0.7;
export const CONTAINMENT_THRESHOLD = 0.85;

// Alternate openers openerGuard suggests from. Dry, short, no hype.
export const DEFAULT_OPENERS = Object.freeze([
  'nah', 'wait', 'look', 'honestly', 'real talk', 'ok so', 'bro',
  'see', 'thing is', 'lowkey', 'listen', 'yeah'
]);
const OPENER_WORDS = new Set([
  'nah', 'yeah', 'yea', 'ok', 'okay', 'lol', 'bro', 'wait', 'look',
  'honestly', 'listen', 'see', 'lowkey', 'fr', 'well', 'so', 'aight',
  'right', 'true', 'facts', 'hmm', 'oh', 'yo', 'hey', 'alright'
]);
const OPENER_PHRASES = ['real talk', 'ok so', 'thing is', 'no but',
  'yeah but', 'nah but', 'i mean'];

// Bare words that are commands/short replies, never topics. The
// whole point: "speak" / "why" / "yeah" must not become a topic.
const CONTINUE_REPLIES = new Set([
  'speak to me', 'talk to me', 'speak', 'talk', 'say something',
  'say more', 'tell me more', 'go on', 'continue', 'keep going',
  'keep talking', 'and then', 'then what', 'what then', 'more',
  'elaborate', 'explain', 'explain that', 'explain it',
  'expand', 'expand on that', 'whats next', 'what next',
  'im listening', 'listening', 'finish', 'finish that', 'and',
  'so', 'then', 'go ahead', 'your turn', 'spit it out'
]);
const WHY_REPLIES = new Set([
  'why', 'why tho', 'why though', 'how come', 'wym',
  'what do you mean', 'what u mean', 'huh', 'what', 'wait what',
  'explain why', 'reason', 'how so', 'says who', 'prove it',
  'based on what', 'why not'
]);
const AFFIRM_REPLIES = new Set([
  'yeah', 'yea', 'yes', 'yep', 'yup', 'fr', 'real', 'true',
  'facts', 'agreed', 'agree', 'exactly', 'right', 'correct',
  'sure', 'ok', 'okay', 'aight', 'bet', 'word', 'valid', 'mhm',
  'uh huh', 'definitely', 'of course', '100', 'ong', 'on god',
  'makes sense', 'fair', 'fair enough', 'true that'
]);
const DENY_REPLIES = new Set([
  'nah', 'no', 'nope', 'never', 'not really', 'disagree', 'cap',
  'false', 'wrong', 'not true', 'hell no', 'no way', 'negative',
  'nahh', 'youre wrong', 'ur wrong', 'thats cap', 'big cap'
]);
const FILLER_TOKENS = new Set([
  'boy', 'bro', 'bruh', 'fr', 'lol', 'lmao', 'please', 'man',
  'dude', 'gang', 'chat', 'tho', 'though', 'then', 'pls', 'ngl'
]);
const NON_TOPIC_WORDS = new Set([
  ...CONTINUE_REPLIES, ...WHY_REPLIES, ...AFFIRM_REPLIES,
  ...DENY_REPLIES, 'you', 'u', 'me', 'it', 'that', 'this', 'what',
  'why', 'how', 'who', 'when', 'where', 'stupid', 'dumb', 'ugly',
  'fat', 'thanks', 'thank', 'bye', 'gn', 'hello', 'hi', 'hey',
  'yo', 'sup', 'morning', 'night'
]);

// Known domain subtopics: a bare "jihad" inside (or even opening)
// an Islam thread is a subtopic pick, even if menu parsing missed
// the offer. Query hints expand the pick into a question the
// religion module actually answers; wording stays religion.js's.
export const DOMAIN_SUBTOPICS = Object.freeze({
  islam: Object.freeze([
    'patience', 'women', 'jihad', 'hijab', 'sharia', 'tawhid',
    'ramadan', 'fasting', 'prayer', 'mercy', 'justice', 'jesus',
    'charity', 'zakat', 'forgiveness', 'peace', 'violence',
    'prophet', 'quran', 'allah', 'heaven', 'hell', 'marriage',
    'equality', 'kindness', 'gratitude', 'hardship', 'anxiety'
  ])
});
const OPTION_QUERY_HINTS = Object.freeze({
  jihad: 'what is jihad',
  sharia: 'what is sharia',
  tawhid: 'what is tawhid',
  allah: 'who is allah',
  jesus: 'do muslims believe in jesus',
  hijab: 'why do women wear hijab',
  ramadan: 'why do muslims fast',
  fasting: 'why do muslims fast'
});
const RELIGION_TOPIC_RE = /\b(islam|muslim|muslims|quran|allah|jihad|hijab|sharia|tawhid|ramadan|mosque|prophet muhammad|deen|ummah|zakat|hadith|sunnah)\b/;

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'is', 'are', 'was', 'were',
  'be', 'been', 'to', 'of', 'in', 'on', 'for', 'with', 'that',
  'this', 'it', 'i', 'you', 'u', 'me', 'my', 'your', 'ur', 'we',
  'they', 'he', 'she', 'do', 'does', 'did', 'can', 'could', 'will',
  'would', 'should', 'if', 'so', 'as', 'at', 'by', 'from', 'not',
  'no', 'yes', 'yeah', 'nah', 'just', 'like', 'about', 'what',
  'why', 'how', 'when', 'who', 'there', 'here', 'have', 'has',
  'had', 'get', 'got', 'one', 'really', 'very', 'more', 'most'
]);

export const normalizeText = (text) => String(text ?? '')
  .toLowerCase().replace(/['’]/g, '')
  .replace(/[^a-z0-9: ]/g, ' ').replace(/\s+/g, ' ').trim();

const tokensOf = (text) => normalizeText(text).split(' ')
  .filter(Boolean);
const contentTokens = (text) => [...new Set(tokensOf(text)
  .filter((t) => t.length >= 3 && !STOPWORDS.has(t)))];

// Core of a short reply: filler/vocatives stripped from both ends
// so "speak to me boy", "yeah fr", "nah bro" read as the command.
function coreReply(text) {
  const toks = tokensOf(text);
  while (toks.length > 1 && FILLER_TOKENS.has(toks[toks.length - 1])) {
    toks.pop();
  }
  while (toks.length > 1 && ['yo', 'hey', 'ok', 'aight', 'so']
    .includes(toks[0]) && !AFFIRM_REPLIES.has(toks.join(' '))) {
    toks.shift();
  }
  return toks.join(' ');
}

// ----------------------------------------------------------------
// Thread lifecycle
// ----------------------------------------------------------------

export const threadKey = (userId, channelId) =>
  `${channelId ?? 'dm'}:${userId ?? 'unknown'}`;

export function createThread({
  userId = null, channelId = null, guildId = null, botId = null,
  now = Date.now()
} = {}) {
  return {
    v: THREAD_STATE_VERSION,
    key: threadKey(userId, channelId),
    userId, channelId, guildId, botId,
    topicStack: [],        // oldest -> current, strings
    topic: null,           // === top of topicStack
    subtopic: null,        // e.g. 'jihad' inside topic 'islam'
    openQuestions: [],     // bot questions awaiting an answer
    pendingOptions: [],    // last menu the bot offered, strings
    pendingOptionsAt: null,
    optionsTopic: null,    // topic the pending menu belongs to
    botLastClaim: null,    // last substantive claim the bot made
    botLastText: null,
    userStance: null,      // 'for' | 'against' | 'neutral' | null
    userStanceTopic: null,
    agreement: null,       // 'affirm' | 'deny' vs botLastClaim
    lastResolved: null,    // last resolveShortReply result
    turnCount: 0, userTurns: 0, botTurns: 0,
    createdAt: now, lastAt: now,
    usedOpeners: [],
    replyHistory: [],      // [{ fp, tokens, menu, at, preview }]
    menuUsed: false,       // generic menu already sent this thread
    menuCount: 0, lastMenuAt: null
  };
}

export const currentTopic = (thread) =>
  thread?.topicStack?.[thread.topicStack.length - 1]
  ?? thread?.topic ?? null;

export function isExpired(thread, {
  now = Date.now(), ttlMinutes = THREAD_TTL_MINUTES
} = {}) {
  if (!thread) return true;
  return now - (thread.lastAt ?? 0) > ttlMinutes * 60_000;
}

export function resetThread(thread, { now = Date.now() } = {}) {
  const fresh = createThread({
    userId: thread.userId, channelId: thread.channelId,
    guildId: thread.guildId, botId: thread.botId, now
  });
  Object.assign(thread, fresh);
  return thread;
}

const storeGet = (store, key) =>
  store instanceof Map ? store.get(key) : store?.[key];
const storeSet = (store, key, value) => {
  if (store instanceof Map) store.set(key, value);
  else if (store && typeof store === 'object') store[key] = value;
};
const storeDelete = (store, key) => {
  if (store instanceof Map) store.delete(key);
  else if (store && typeof store === 'object') delete store[key];
};
const storeKeys = (store) => store instanceof Map
  ? [...store.keys()] : Object.keys(store ?? {});

// Fetch the live thread for user+channel from a Map or plain
// object store, creating (or replacing an expired) one as needed.
export function getOrCreateThread(store, {
  userId, channelId, guildId = null, botId = null,
  now = Date.now(), ttlMinutes = THREAD_TTL_MINUTES
} = {}) {
  const key = threadKey(userId, channelId);
  let thread = storeGet(store, key);
  if (!thread || isExpired(thread, { now, ttlMinutes })) {
    thread = createThread({ userId, channelId, guildId, botId, now });
    storeSet(store, key, thread);
  }
  return thread;
}

export function pruneThreadStore(store, {
  now = Date.now(), ttlMinutes = THREAD_TTL_MINUTES
} = {}) {
  const removed = [];
  for (const key of storeKeys(store)) {
    if (isExpired(storeGet(store, key), { now, ttlMinutes })) {
      storeDelete(store, key);
      removed.push(key);
    }
  }
  return removed;
}

// ----------------------------------------------------------------
// Topic stack
// ----------------------------------------------------------------

const cleanTopic = (topic) => {
  const t = normalizeText(topic)
    .replace(/^(the|a|an) /, '').trim();
  if (!t || t.split(' ').length > 4) return null;
  if (NON_TOPIC_WORDS.has(t)) return null;
  return t;
};

export function pushTopic(thread, topic, { subtopic = null } = {}) {
  const t = cleanTopic(topic);
  if (!t) return currentTopic(thread);
  thread.topicStack = thread.topicStack.filter((x) => x !== t);
  thread.topicStack.push(t);
  thread.topicStack = thread.topicStack.slice(-MAX_TOPIC_STACK);
  thread.topic = t;
  if (subtopic !== null) thread.subtopic = cleanTopic(subtopic);
  else if (thread.subtopic && !DOMAIN_SUBTOPICS[t]
    ?.includes(thread.subtopic)) thread.subtopic = null;
  return t;
}

export function popTopic(thread) {
  const popped = thread.topicStack.pop() ?? null;
  thread.topic = currentTopic(thread);
  thread.subtopic = null;
  return popped;
}

// "back to X": pop until X is current. Unknown X is pushed (the
// user named it, so it is the topic now either way).
export function returnToTopic(thread, topic) {
  const t = cleanTopic(topic);
  if (!t) return { found: false, topic: currentTopic(thread) };
  const idx = thread.topicStack.lastIndexOf(t);
  if (idx === -1) {
    pushTopic(thread, t);
    return { found: false, topic: t };
  }
  thread.topicStack = thread.topicStack.slice(0, idx + 1);
  thread.topic = t;
  thread.subtopic = null;
  return { found: true, topic: t };
}

// ----------------------------------------------------------------
// Parsing bot turns: offered options, claim, open questions, menu
// ----------------------------------------------------------------

const cleanOption = (raw) => {
  let item = normalizeText(raw)
    .replace(/^(and|or) /, '')
    .replace(/^(a|an|the) /, '')
    .replace(/ (please|one)$/, '')
    .trim();
  // Strip offer-cue prefixes that ride along in the first item:
  // "do you want ranked" -> "ranked", "pick between ranked".
  item = item.replace(
    /^(do you want|you want|u want|want|pick|choose|which|either|between|tell me about|ask me about|talk about|is it|are we doing|we doing|topic|topics|option|options) /, '');
  if (!item || item.split(' ').length > 3) return null;
  if (/\d+:\d+/.test(item)) return null; // verse refs are not options
  if (STOPWORDS.has(item) || NON_TOPIC_WORDS.has(item)) return null;
  if (/\b(is|are|was|were|has|have|you|your|i|we|they)\b/.test(item)
    && item.split(' ').length > 1) return null;
  return item;
};

const validOptions = (items) => {
  const out = [...new Set(items.map(cleanOption).filter(Boolean))];
  return out.length >= 2 ? out.slice(0, MAX_PENDING_OPTIONS) : [];
};

const OFFER_CUE_RE = /\b(pick|choose|which|want|prefer|either|between|options?|topics?|tell me|ask me|talk about|go with)\b/i;

// Options the bot just offered, from the shapes bots actually use:
// numbered lists, "(patience, women, jihad)", "pick one: a, b, c",
// "want ranked, casual, or customs?", "ranked or casual?".
// Plain comma sentences with no offer cue are NOT a menu.
export function parseOfferedOptions(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return [];

  // 1. Numbered: "1. patience 2. women 3. jihad" / "1) ranked..."
  const numbered = [...raw.matchAll(
    /(?:^|[\s\n])(\d)[.)]\s*([^,.;\n]+?)(?=\s*\d[.)]|[.;\n]|$)/g)]
    .map((m) => m[2]);
  if (numbered.length >= 2) {
    const out = validOptions(numbered);
    if (out.length) return out;
  }

  // 2. Parenthetical list: "a topic (patience, women, jihad)".
  //    Skips "(like 2:255)" / "(for example ...)" asides.
  for (const m of raw.matchAll(/\(([^)]+)\)/g)) {
    const inner = m[1].trim();
    if (/^(like|for example|e\.?g\.?|i\.?e\.?)\b/i.test(inner)) continue;
    if (!/[,/]|\bor\b/i.test(inner)) continue;
    const out = validOptions(inner.split(/\s*,\s*|\s+or\s+|\s*\/\s*/));
    if (out.length) return out;
  }

  const sentences = raw.split(/(?<=[?.!])\s+/);
  for (const sentence of sentences) {
    const isQuestion = sentence.trim().endsWith('?');
    if (!isQuestion && !OFFER_CUE_RE.test(sentence)) continue;

    // 3. Colon list: "pick one: ranked, casual, customs"
    const colon = sentence.match(/:\s*([^?.!]+)/);
    if (colon && (OFFER_CUE_RE.test(sentence) || isQuestion)) {
      const out = validOptions(
        colon[1].split(/\s*,\s*|\s+or\s+|\s*\/\s*/));
      if (out.length) return out;
    }

    // 4. Comma/or list: "want ranked, casual, or customs?"
    const list = sentence.match(
      /([a-z][a-z' -]{1,40}?)(?:,\s*([a-z][a-z' -]{1,30}?))?,?\s+or\s+([a-z][a-z' -]{1,30}?)\s*[?.!]?$/i);
    if (list && (isQuestion || OFFER_CUE_RE.test(sentence))) {
      const out = validOptions([list[1], list[2], list[3]]
        .filter(Boolean)
        .map((item) => item.split(/\s*,\s*/).pop()));
      if (out.length) return out;
    }

    // 5. Slash list in an offer: "ranked/casual/customs?"
    if (sentence.includes('/') && (isQuestion || OFFER_CUE_RE.test(sentence))) {
      const seg = sentence.split(/[:?]/)[0].split(/\s+/).pop();
      const out = validOptions(String(seg ?? '').split('/'));
      if (out.length) return out;
    }
  }
  return [];
}

const GENERIC_MENU_RE = [
  /\bi can help with that\b/i,
  /\bask me specifically\b/i,
  /\bwhat (do you|u) (want|wanna) (to )?(talk|ask|know) about\b/i,
  /\btell me what you('d| would)? like to (know|talk about)\b/i,
  /\b(pick|choose) (a|one|from)\b[^?.!]{0,40}\b(topic|option|below)\b/i,
  /\bi('m| am) here to help\b/i
];

// A generic/default menu or deflection — as opposed to a
// substantive answer that merely ends with an options offer.
// The generic menu is allowed at most once per thread.
export function isMenuReply(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return false;
  if (GENERIC_MENU_RE.some((re) => re.test(raw))) return true;
  const options = parseOfferedOptions(raw);
  return options.length >= 2 && !extractClaim(raw)
    && /\b(help|ask|pick|choose|topics?|options?)\b/i.test(raw);
}

// First substantive declarative sentence: what "why?" / "yeah" /
// "go on" will refer back to. Menu boilerplate is not a claim.
export function extractClaim(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  for (const sentence of raw.split(/(?<=[.!])\s+/)) {
    const s = sentence.trim();
    if (s.length < 12 || s.endsWith('?')) continue;
    if (GENERIC_MENU_RE.some((re) => re.test(s))) continue;
    if (/^(ok|okay|yeah|nah|lol|fr|real|bet|aight)[.!]?$/i.test(s)) continue;
    return s.slice(0, 280);
  }
  return null;
}

export function extractOpenQuestions(text, options = []) {
  const raw = String(text ?? '');
  const questions = raw.split(/(?<=[?.!])\s+/)
    .map((s) => s.trim()).filter((s) => s.endsWith('?'));
  if (options.length >= 2
    && !questions.some((q) => options.some((o) => q.includes(o)))) {
    questions.push(`which one: ${options.join(', ')}?`);
  }
  return [...new Set(questions)].slice(-MAX_OPEN_QUESTIONS);
}

// ----------------------------------------------------------------
// Reply fingerprint / similarity / anti-repeat guards
// ----------------------------------------------------------------

// Stable fingerprint of a reply: normalized text, content-token
// set, and a short hash. Stored per thread (bounded) so the
// near-duplicate ban survives serialization.
export function replyFingerprint(text) {
  const normalized = normalizeText(text);
  const tokens = contentTokens(text).sort();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return { hash: hash.toString(16).padStart(8, '0'), normalized, tokens };
}

const tokenSetOf = (value) => new Set(
  Array.isArray(value) ? value : contentTokens(value));

// 0..1 similarity: max of Jaccard and containment over content
// tokens. Verbatim repeats score 1; a reworded menu scores high
// via containment; a substantive answer on the same topic does not.
export function replySimilarity(a, b) {
  const setA = tokenSetOf(a);
  const setB = tokenSetOf(b);
  if (!setA.size || !setB.size) {
    return normalizeText(a) && normalizeText(a) === normalizeText(b)
      ? 1 : 0;
  }
  let shared = 0;
  for (const t of setA) if (setB.has(t)) shared++;
  const jaccard = shared / (setA.size + setB.size - shared);
  const containment = shared / Math.min(setA.size, setB.size);
  return Math.max(jaccard, containment >= CONTAINMENT_THRESHOLD
    && Math.min(setA.size, setB.size) >= 5 ? containment : 0);
}

export const isNearDuplicate = (a, b, {
  threshold = SIMILARITY_THRESHOLD
} = {}) => replySimilarity(a, b) >= threshold;

// Broad-question read: "tell me about Islam and what's good about
// it" needs a substantive answer, never the generic menu.
export function detectBroadQuestion(text) {
  const raw = String(text ?? '').trim();
  const norm = normalizeText(raw);
  if (!norm) return null;
  const patterns = [
    /\btell me about (.+?)(?: and .*)?$/,
    /\bteach me about (.+)$/,
    /\bwhat(?:s| is) good about (.+)$/,
    /\bwhat is (.+?) about$/,
    /\bexplain (.+)$/,
    /\boverview of (.+)$/,
    /\beverything about (.+)$/,
    /\bwhy (.+)$/,
    /\bwhat do (muslims|christians|jews) believe\b/
  ];
  for (const re of patterns) {
    const m = norm.match(re);
    if (!m) continue;
    let subject = (m[1] ?? '').trim()
      .replace(/^(the|a|an) /, '')
      .replace(/\b(and whats good about it|please|pls)\b.*$/, '')
      .trim();
    if (/muslims believe/.test(norm)) subject = 'islam';
    if (!subject || subject.split(' ').length > 5) continue;
    if (NON_TOPIC_WORDS.has(subject)) continue;
    const domain = RELIGION_TOPIC_RE.test(norm) || subject === 'islam'
      ? 'islam' : null;
    return { broad: true, subject, domain };
  }
  return null;
}

// Expected shape for a substantive broad answer. Routing hint for
// the caller/regeneration prompt — reply wording belongs to the
// owning module (religion.js for Islam), not to thread state.
export function answerShapeFor(textOrSubject) {
  const broad = detectBroadQuestion(textOrSubject);
  const subject = broad?.subject ?? normalizeText(textOrSubject);
  if (broad?.domain === 'islam' || subject === 'islam'
    || RELIGION_TOPIC_RE.test(subject)) {
    return {
      domain: 'islam', subject: 'islam',
      aspects: [
        'tawhid: absolute oneness of Allah',
        'mercy: Prophet as mercy to the worlds, repentance open',
        'charity/zakat and care for parents, orphans, the needy',
        'community/ummah: equality by righteousness, not lineage',
        'practice and character: prayer, patience, honesty'
      ],
      verseRefs: ['112:1', '21:107', '49:13', '4:36', '2:153'],
      avoid: 'generic menu / ask-me-specifically deflection'
    };
  }
  return {
    domain: null, subject: subject || null,
    aspects: ['what it is', 'why it matters', 'a concrete example',
      'evidence or a source'],
    verseRefs: [],
    avoid: 'generic menu / ask-me-specifically deflection'
  };
}

// Anti-repeat gate for a candidate bot reply in this thread, all
// categories: no near-duplicate of anything already sent to this
// user here, and the generic menu at most once per thread (even
// reworded). Call before sending; noteBotTurn records the send.
export function replyGuard(thread, candidate, {
  userText = null, threshold = SIMILARITY_THRESHOLD
} = {}) {
  const text = String(candidate ?? '');
  const menu = isMenuReply(text);
  const shape = userText ? answerShapeFor(userText) : null;
  if (menu && thread?.menuUsed) {
    return {
      ok: false, reason: 'menu-repeat', isMenu: true,
      menuUsed: true, similarity: null, matchedIndex: null, shape,
      suggestion: 'generic menu already used in this thread; '
        + 'answer substantively'
        + (shape ? ` (${shape.aspects.join('; ')})` : '')
    };
  }
  let best = 0, matchedIndex = null;
  (thread?.replyHistory ?? []).forEach((entry, i) => {
    const sim = replySimilarity(entry.tokens, text);
    if (sim > best) { best = sim; matchedIndex = i; }
  });
  if (best >= threshold) {
    return {
      ok: false, reason: 'near-duplicate', isMenu: menu,
      menuUsed: Boolean(thread?.menuUsed), similarity: best,
      matchedIndex, shape,
      suggestion: 'near-duplicate of an earlier reply in this '
        + 'thread; say something new'
        + (shape ? ` (${shape.aspects.join('; ')})` : '')
    };
  }
  return {
    ok: true, reason: null, isMenu: menu,
    menuUsed: Boolean(thread?.menuUsed), similarity: best,
    matchedIndex: null, shape, suggestion: null
  };
}

// ----------------------------------------------------------------
// Openers
// ----------------------------------------------------------------

export function openerOf(text) {
  const norm = normalizeText(text);
  if (!norm) return null;
  for (const phrase of OPENER_PHRASES) {
    if (norm === phrase || norm.startsWith(`${phrase} `)) return phrase;
  }
  const first = norm.split(' ')[0];
  return OPENER_WORDS.has(first) ? first : null;
}

// Reject a candidate whose opener already opened a reply in this
// thread; suggest (and apply) the first unused alternate.
export function openerGuard(thread, candidate, {
  alternatives = DEFAULT_OPENERS, rng = null
} = {}) {
  const text = String(candidate ?? '');
  const opener = openerOf(text);
  const used = thread?.usedOpeners ?? [];
  if (!opener || !used.includes(opener)) {
    return { ok: true, opener, repeated: false, suggestion: null, revised: text };
  }
  const fresh = alternatives.filter((a) => a !== opener && !used.includes(a));
  const suggestion = fresh.length
    ? fresh[typeof rng === 'function'
      ? Math.floor(rng() * fresh.length) % fresh.length : 0]
    : null;
  let revised = text;
  if (suggestion) {
    // Swap the opener token(s), preserving the rest verbatim.
    const words = text.trim().split(/\s+/);
    const drop = opener.split(' ').length;
    const rest = words.slice(drop).join(' ').replace(/^[,—-]\s*/, '');
    revised = rest ? `${suggestion} ${rest}` : suggestion;
  }
  return { ok: false, opener, repeated: true, suggestion, revised };
}

// One gate for the send path: replyGuard + openerGuard merged.
// A repeated opener alone is fixable in place (guard.revised);
// menu-repeat / near-duplicate need regeneration.
export function guardReply(thread, candidate, opts = {}) {
  const reply = replyGuard(thread, candidate, opts);
  const opener = openerGuard(thread, candidate, opts);
  if (!reply.ok) return { ...reply, opener, revised: null };
  if (!opener.ok) {
    return {
      ...reply, ok: false, reason: 'repeated-opener', opener,
      revised: opener.revised,
      suggestion: `opener "${opener.opener}" already used in this `
        + `thread; use "${opener.suggestion ?? 'a fresh opener'}"`
    };
  }
  return { ...reply, opener, revised: String(candidate ?? '') };
}

// ----------------------------------------------------------------
// Short-reply resolution
// ----------------------------------------------------------------

const ORDINALS = {
  first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5,
  seventh: 6, eighth: 7, '1st': 0, '2nd': 1, '3rd': 2, '4th': 3
};

const liveOptions = (thread, now, optionsTtlMinutes) => {
  if (!thread?.pendingOptions?.length) return [];
  const at = thread.pendingOptionsAt ?? thread.lastAt ?? 0;
  return now - at <= optionsTtlMinutes * 60_000
    ? thread.pendingOptions : [];
};

function optionQuery(thread, option) {
  if (OPTION_QUERY_HINTS[option]) return OPTION_QUERY_HINTS[option];
  const topic = thread?.optionsTopic ?? currentTopic(thread);
  if (topic === 'islam' || DOMAIN_SUBTOPICS.islam.includes(option)) {
    return `what does islam say about ${option}`;
  }
  return `what is ${option}`;
}

function matchOptionByName(options, core) {
  const stripped = core
    .replace(/^(the|that) /, '')
    .replace(/^(lets do|let us do|do|go with|pick|choose|i want|give me|talk about) /, '')
    .replace(/ (one|please)$/, '')
    .trim();
  const exact = options.findIndex((o) => normalizeText(o) === stripped);
  if (exact !== -1) return exact;
  if (stripped.split(' ').length > 6) return -1;
  // Option tokens contained in the reply ("jihad one please",
  // "the women topic") or reply is one distinctive option token.
  const coreTokens = new Set(tokensOf(stripped));
  const contained = options
    .map((o, i) => [o, i])
    .filter(([o]) => tokensOf(o).every((t) => coreTokens.has(t)));
  if (contained.length === 1) return contained[0][1];
  const tokenHits = options
    .map((o, i) => [o, i])
    .filter(([o]) => tokensOf(o).includes(stripped));
  return tokenHits.length === 1 ? tokenHits[0][1] : -1;
}

// Resolve a short reply against thread state. Returns null when
// the message is a substantive new turn (caller handles normally),
// otherwise { kind, option, optionIndex, topic, subtopic, query,
// refersTo, via, unresolved, raw }. Clear commands are checked
// first and are never treated as a topic or an option name.
export function resolveShortReply(thread, text, {
  now = Date.now(), optionsTtlMinutes = OPTIONS_TTL_MINUTES
} = {}) {
  const raw = String(text ?? '');
  const core = coreReply(raw);
  if (!core) return null;
  const topic = currentTopic(thread);
  const base = {
    option: null, optionIndex: null, topic,
    subtopic: thread?.subtopic ?? null, query: null,
    refersTo: thread?.botLastClaim ?? null,
    unresolved: false, raw
  };

  if (CONTINUE_REPLIES.has(core)) {
    return { ...base, kind: 'continue', via: 'command' };
  }
  if (WHY_REPLIES.has(core)) {
    return { ...base, kind: 'why', via: 'command' };
  }

  const options = liveOptions(thread, now, optionsTtlMinutes);
  const pick = (index, via) => {
    const option = options[index];
    return {
      ...base, kind: 'option', option, optionIndex: index,
      topic: thread?.optionsTopic ?? topic
        ?? (DOMAIN_SUBTOPICS.islam.includes(option) ? 'islam' : null),
      subtopic: option, query: optionQuery(thread, option),
      refersTo: thread?.openQuestions?.[0] ?? base.refersTo, via
    };
  };

  // Option by number / ordinal: "2", "option 2", "the second one".
  const numeric = core.match(/^(?:option |number |#)?(\d{1,2})$/);
  const ordinal = core.match(
    /^(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|4th|last)(?: one)?$/);
  if (numeric || ordinal) {
    const index = numeric ? Number(numeric[1]) - 1
      : ordinal[1] === 'last' ? options.length - 1
        : ORDINALS[ordinal[1]];
    if (options[index]) return pick(index, numeric ? 'number' : 'ordinal');
    // A bare number with no live menu is still never a topic.
    return { ...base, kind: 'option', via: 'number', unresolved: true };
  }

  // Option by name, only for short replies (a long sentence that
  // merely mentions an option is a substantive turn).
  if (options.length && core.split(' ').length <= 6) {
    const index = matchOptionByName(options, core);
    if (index !== -1) return pick(index, 'name');
  }

  if (AFFIRM_REPLIES.has(core)) {
    return {
      ...base, kind: 'affirm', via: 'command',
      refersTo: thread?.openQuestions?.[0] ?? base.refersTo
    };
  }
  if (DENY_REPLIES.has(core)) {
    return {
      ...base, kind: 'deny', via: 'command',
      refersTo: thread?.openQuestions?.[0] ?? base.refersTo
    };
  }

  // Bare known subtopic ("jihad") even when no menu is pending:
  // a subtopic pick inside its domain, not a fresh topic.
  if (core.split(' ').length <= 2) {
    for (const [domain, subtopics] of Object.entries(DOMAIN_SUBTOPICS)) {
      if (subtopics.includes(core)
        && (topic === domain || topic === null)) {
        return {
          ...base, kind: 'option', option: core, optionIndex: null,
          topic: domain, subtopic: core,
          query: optionQuery({ ...thread, optionsTopic: domain }, core),
          via: 'known-subtopic'
        };
      }
    }
  }
  return null;
}

// ----------------------------------------------------------------
// Noting turns
// ----------------------------------------------------------------

function extractTopicCandidate(text) {
  const norm = normalizeText(text);
  const patterns = [
    /\bback to (.+)$/, /\breturn to (.+)$/,
    /\btell me about (.+?)(?: and .*)?$/,
    /\btalk about (.+)$/, /\bwhat about (.+)$/,
    /\bhow about (.+)$/, /\bopinions? on (.+)$/,
    /\bthoughts on (.+)$/, /\bthink about (.+)$/,
    /\bswitch(?:ing)? to (.+)$/,
    /\bnew topic[: ]+(.+)$/,
    /\bwhat (?:is|are) (.+)$/, /\bexplain (.+)$/
  ];
  for (const re of patterns) {
    const m = norm.match(re);
    if (!m) continue;
    const candidate = cleanTopic(m[1]
      .replace(/\b(please|pls|tho|though)\b/g, '').trim());
    if (candidate && !/^(it|that|this|you|u|good|bad)$/.test(candidate)) {
      // "what is jihad" / "what about hijab": domain topic with a
      // subtopic, never a bare topic named after the subtopic.
      if (DOMAIN_SUBTOPICS.islam.includes(candidate)) {
        return { topic: 'islam', subtopic: candidate, explicit: true };
      }
      return { topic: candidate, explicit: true };
    }
  }
  const verseAbout = norm.match(/\bverse about ([a-z]+)\b/);
  if (verseAbout && DOMAIN_SUBTOPICS.islam.includes(verseAbout[1])) {
    return { topic: 'islam', subtopic: verseAbout[1], explicit: true };
  }
  // Subject-stance statements: "ranked is rigged",
  // "pineapple pizza is elite", "i hate homework".
  const subject = norm.match(
    /^([a-z][a-z0-9 ]{1,28}?) is (?:so |actually |really )?(rigged|elite|peak|trash|cooked|washed|good|bad|valid|mid|dead|better|worse|overrated|underrated|boring|fun)\b/);
  if (subject) {
    const candidate = cleanTopic(subject[1]);
    if (candidate && !/^(it|that|this|he|she|they)$/.test(candidate)) {
      return { topic: candidate, explicit: false };
    }
  }
  const loveHate = norm.match(
    /\bi (?:really )?(?:love|hate|like|prefer) ([a-z][a-z0-9 ]{1,28})$/);
  if (loveHate) {
    const candidate = cleanTopic(loveHate[1]);
    if (candidate) return { topic: candidate, explicit: false };
  }
  if (RELIGION_TOPIC_RE.test(norm)) {
    const sub = DOMAIN_SUBTOPICS.islam.find((s) =>
      new RegExp(`\\b${s}\\b`).test(norm) && s !== 'islam');
    return { topic: 'islam', subtopic: sub ?? null, explicit: false };
  }
  return null;
}

// Stance toward the current topic: converse.detectStance plus the
// subject-adjective shapes it does not score ("ranked is rigged").
export function stanceOf(text) {
  const read = detectStance(text);
  if (read.score !== 0) return read;
  const norm = normalizeText(text);
  if (/\bis (?:so |actually |really )?(rigged|trash|cooked|washed|dead|mid|bad|boring|overrated)\b/.test(norm)
    || /\bi (?:really )?hate\b/.test(norm)) {
    return { stance: 'against', score: -1 };
  }
  if (/\bis (?:so |actually |really )?(elite|peak|valid|good|fun|underrated)\b/.test(norm)
    || /\bi (?:really )?(?:love|prefer)\b/.test(norm)) {
    return { stance: 'for', score: 1 };
  }
  return read;
}

// Record a user turn: resolve short replies first (commands and
// menu picks never become topics), then pivot/return detection,
// then stance. Returns { thread, resolved, pivot, returnedTo,
// topic, subtopic, broad }.
export function noteUserTurn(thread, text, {
  now = Date.now(), topic: topicHint = null,
  ttlMinutes = THREAD_TTL_MINUTES,
  optionsTtlMinutes = OPTIONS_TTL_MINUTES
} = {}) {
  if (isExpired(thread, { now, ttlMinutes }) && thread.turnCount > 0) {
    resetThread(thread, { now });
  }
  const raw = String(text ?? '');
  thread.turnCount++;
  thread.userTurns++;
  thread.lastAt = now;

  const resolved = resolveShortReply(thread, raw, {
    now, optionsTtlMinutes
  });
  thread.lastResolved = resolved;
  let pivot = false;
  let returnedTo = null;

  if (resolved?.kind === 'option' && !resolved.unresolved) {
    if (resolved.topic) pushTopic(thread, resolved.topic);
    thread.subtopic = resolved.subtopic;
    thread.pendingOptions = [];
    thread.pendingOptionsAt = null;
    thread.optionsTopic = null;
    thread.openQuestions = [];
  } else if (resolved?.kind === 'affirm'
    || resolved?.kind === 'deny') {
    thread.agreement = resolved.kind;
    thread.openQuestions = [];
  } else if (!resolved) {
    const back = normalizeText(raw).match(
      /^(?:anyway |ok |aight )?(?:back to|return to|go back to) (.+)$/);
    if (back) {
      const result = returnToTopic(thread,
        back[1].replace(/\b(tho|though|please)\b/g, '').trim());
      returnedTo = result.topic;
      pivot = true;
    } else {
      const candidate = topicHint
        ? { topic: cleanTopic(topicHint), explicit: true }
        : extractTopicCandidate(raw);
      if (candidate?.topic) {
        const before = currentTopic(thread);
        if (candidate.topic !== before) {
          if (thread.topicStack.includes(candidate.topic)) {
            returnedTo = returnToTopic(thread, candidate.topic).topic;
          } else {
            pushTopic(thread, candidate.topic);
          }
          pivot = true;
        }
        if (candidate.subtopic) thread.subtopic = candidate.subtopic;
      }
    }
  }
  // continue / why / unresolved: topic, subtopic and any pending
  // menu stay exactly as they were — that is the coherence point.

  const { stance, score } = stanceOf(raw);
  if (score !== 0 && !resolved) {
    thread.userStance = stance;
    thread.userStanceTopic = currentTopic(thread);
  }

  return {
    thread, resolved, pivot, returnedTo,
    topic: currentTopic(thread), subtopic: thread.subtopic,
    broad: detectBroadQuestion(raw)
  };
}

// Record a bot turn after sending: offered options become the
// pending menu, the claim/open questions are what short replies
// refer to, opener + fingerprint feed the anti-repeat guards, and
// a generic menu flips menuUsed for the rest of the thread.
export function noteBotTurn(thread, text, {
  now = Date.now(), topic: topicHint = null, subtopic = null,
  claim: claimHint = null, ttlMinutes = THREAD_TTL_MINUTES
} = {}) {
  if (isExpired(thread, { now, ttlMinutes }) && thread.turnCount > 0) {
    resetThread(thread, { now });
  }
  const raw = String(text ?? '');
  thread.turnCount++;
  thread.botTurns++;
  thread.lastAt = now;
  thread.botLastText = raw.slice(0, 500);

  if (topicHint) pushTopic(thread, topicHint);
  else if (RELIGION_TOPIC_RE.test(normalizeText(raw))
    && currentTopic(thread) === null) pushTopic(thread, 'islam');
  if (subtopic) thread.subtopic = cleanTopic(subtopic);

  const options = parseOfferedOptions(raw);
  const menu = isMenuReply(raw);
  const claim = claimHint ?? extractClaim(raw);
  if (claim) thread.botLastClaim = claim;

  if (options.length) {
    thread.pendingOptions = options;
    thread.pendingOptionsAt = now;
    thread.optionsTopic = currentTopic(thread);
  } else if (claim || raw.trim().split(/\s+/).length > 4) {
    // Substantive answer with no new offer: the old menu is spent.
    // A short ack ("yeah") leaves a pending menu untouched.
    thread.pendingOptions = [];
    thread.pendingOptionsAt = null;
    thread.optionsTopic = null;
  }
  thread.openQuestions = extractOpenQuestions(raw, options);

  if (menu) {
    thread.menuUsed = true;
    thread.menuCount++;
    thread.lastMenuAt = now;
  }
  const opener = openerOf(raw);
  if (opener) {
    thread.usedOpeners = [...thread.usedOpeners, opener]
      .slice(-MAX_USED_OPENERS);
  }
  const fp = replyFingerprint(raw);
  thread.replyHistory = [...thread.replyHistory, {
    fp: fp.hash, tokens: fp.tokens, menu, at: now,
    preview: raw.slice(0, 120)
  }].slice(-MAX_REPLY_HISTORY);

  return {
    thread, options, isMenu: menu, claim,
    topic: currentTopic(thread), subtopic: thread.subtopic
  };
}

// ----------------------------------------------------------------
// Serialization + summary
// ----------------------------------------------------------------

const THREAD_FIELDS = [
  'v', 'key', 'userId', 'channelId', 'guildId', 'botId',
  'topicStack', 'topic', 'subtopic', 'openQuestions',
  'pendingOptions', 'pendingOptionsAt', 'optionsTopic',
  'botLastClaim', 'botLastText', 'userStance', 'userStanceTopic',
  'agreement', 'lastResolved', 'turnCount', 'userTurns', 'botTurns',
  'createdAt', 'lastAt', 'usedOpeners', 'replyHistory',
  'menuUsed', 'menuCount', 'lastMenuAt'
];

// Plain JSON-safe copy, whitelisted fields only.
export function serializeThread(thread) {
  if (!thread) return null;
  const out = {};
  for (const field of THREAD_FIELDS) {
    out[field] = thread[field] === undefined ? null : thread[field];
  }
  return JSON.parse(JSON.stringify(out));
}

// Tolerant revive: missing/old fields fall back to createThread
// defaults, arrays/numbers are coerced, unknown fields dropped.
export function deserializeThread(data, { now = Date.now() } = {}) {
  if (!data || typeof data !== 'object') return null;
  const thread = createThread({
    userId: data.userId ?? null, channelId: data.channelId ?? null,
    guildId: data.guildId ?? null, botId: data.botId ?? null,
    now: Number.isFinite(data.createdAt) ? data.createdAt : now
  });
  for (const field of THREAD_FIELDS) {
    if (data[field] !== undefined) thread[field] = data[field];
  }
  for (const field of ['topicStack', 'openQuestions',
    'pendingOptions', 'usedOpeners', 'replyHistory']) {
    if (!Array.isArray(thread[field])) thread[field] = [];
  }
  thread.topicStack = thread.topicStack
    .map(cleanTopic).filter(Boolean).slice(-MAX_TOPIC_STACK);
  thread.topic = currentTopic(thread);
  thread.pendingOptions = thread.pendingOptions
    .map((o) => cleanOption(o)).filter(Boolean)
    .slice(0, MAX_PENDING_OPTIONS);
  for (const field of ['turnCount', 'userTurns', 'botTurns',
    'menuCount']) {
    thread[field] = Number.isFinite(thread[field])
      ? Math.max(0, Math.trunc(thread[field])) : 0;
  }
  thread.menuUsed = Boolean(thread.menuUsed);
  thread.key = threadKey(thread.userId, thread.channelId);
  thread.v = THREAD_STATE_VERSION;
  return thread;
}

export function serializeStore(store) {
  const out = {};
  for (const key of storeKeys(store)) {
    out[key] = serializeThread(storeGet(store, key));
  }
  return out;
}

export function deserializeStore(data, { now = Date.now() } = {}) {
  const out = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    const thread = deserializeThread(value, { now });
    if (thread) out[key] = thread;
  }
  return out;
}

// One-line context for prompts/debug: pass as localThink
// opts.dialogue alongside opts.topic = currentTopic(thread).
export function threadSummary(thread) {
  if (!thread) return '';
  const parts = [];
  if (thread.topicStack.length) {
    parts.push(`topics: ${thread.topicStack.join(' > ')}`);
  }
  if (thread.subtopic) parts.push(`subtopic: ${thread.subtopic}`);
  if (thread.pendingOptions.length) {
    parts.push(`awaiting pick: ${thread.pendingOptions.join('/')}`);
  }
  if (thread.botLastClaim) {
    parts.push(`bot last claimed: "${thread.botLastClaim}"`);
  }
  if (thread.openQuestions.length) {
    parts.push(`open question: "${thread.openQuestions[0]}"`);
  }
  if (thread.userStance) {
    parts.push(`user stance on ${thread.userStanceTopic ?? 'topic'}: ${thread.userStance}`);
  }
  if (thread.menuUsed) parts.push('generic menu already used');
  parts.push(`turns: ${thread.turnCount}`);
  return parts.join('; ');
}
