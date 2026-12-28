// Pure interaction logic — no discord.js, no env, no I/O. chat.js
// gathers the facts about a message, this module decides what (if
// anything) the army does about it, so the decision table is testable.
//
// Precedence for a human message:
//   command-looking  -> ignore (chat only, never commands)
//   DM               -> the DM'd bot answers
//   pinned session   -> that bot answers ("stop"/"bye" ends it)
//   interact off     -> ignore wake/mention/reply-to/ambient
//   reply to a bot   -> that bot answers
//   a bot's name said anywhere ("yo friday you seeing this",
//     "that was crazy friday", "ask edith") -> THAT bot answers;
//     several names -> each named bot answers briefly (cap 3)
//   "jarvis" said anywhere -> one elected bot answers
//   @mention         -> one elected bot among those mentioned
//   reply mode on    -> ambient: one elected bot, sometimes
//   otherwise        -> ignore (react mode may still react)

export const USER_COOLDOWN_MS = 5_000;
export const AMBIENT_COOLDOWN_MIN_MS = 25_000;
export const AMBIENT_COOLDOWN_MAX_MS = 45_000;
export const CONTINUITY_MS = 5 * 60_000;
export const AMBIENT_QUESTION_CHANCE = 0.8;
export const AMBIENT_STATEMENT_CHANCE = 0.25;

const WAKE_FILLER = /^(?:hey|hi|hello|yo|ok|okay)\b[\s,!:;-]*/i;

// "jarvis what do you think", "hey jarvis, status?", "jarvis2 hi",
// "yo, friday — thoughts?", "big jarvis prime thoughts?" ->
// { kind, label, text }
// Mid-sentence names never wake: "I told jarvis yesterday" -> null.
// The name must be whole: "jarvison" -> null. A bot literally labelled
// "jarvis" is reached by generic election, not label wake.
// `labels` entries may be plain label strings or bot-ish objects
// ({ label, displayName, aliases }) — renamed bots wake by their
// display name (multi-word included) and by old labels too. Longest
// name wins, so "jarvis prime hi" wakes Jarvis Prime, not generic.
export function parseWake(content, labels = []) {
  if (typeof content !== 'string') return null;
  let text = content.trim();
  if (!text) return null;
  text = text.replace(WAKE_FILLER, '').trim();
  if (!text) return null;

  const candidates = [];
  for (const entry of labels ?? []) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      candidates.push({ phrase: entry.toLowerCase(), label: entry.toLowerCase() });
    } else if (entry.label) {
      const label = String(entry.label).toLowerCase();
      candidates.push({ phrase: label, label });
      if (entry.displayName) {
        candidates.push({ phrase: String(entry.displayName).toLowerCase(), label });
      }
      for (const alias of entry.aliases ?? []) {
        candidates.push({ phrase: String(alias).toLowerCase(), label });
      }
    }
  }
  const lower = text.toLowerCase();
  candidates.sort((a, b) => b.phrase.length - a.phrase.length);
  for (const { phrase, label } of candidates) {
    if (!phrase || phrase === 'jarvis') continue; // generic wake below
    if (!lower.startsWith(phrase)) continue;
    const after = text.slice(phrase.length);
    if (after && !/^[\s,!:;.—–-]/.test(after)) continue; // whole name only
    return { kind: 'label', label, text: after.replace(/^[\s,!:;.—–-]+/, '').trim() };
  }

  const m = text.match(/^([a-z][a-z0-9_-]*|j\.a\.r\.v\.i\.s\.?)\b[\s,!:;.—–-]*/i);
  if (!m) return null;
  const word = m[1].toLowerCase().replace(/\./g, '');
  if (word === 'jarvis') {
    return { kind: 'generic', label: null, text: text.slice(m[0].length).trim() };
  }
  return null;
}

// ---- name calls: a bot's name said anywhere ----------------------
// parseWake above only handles name-at-the-start (games/forget/pack
// triggers read the text after it). parseNameCalls finds every bot
// named anywhere in the message so chat.js can route to those bots
// specifically, exactly like "jarvis ..." routes to an elected one.
//
// Distinctive names trigger anywhere. Names that are common words
// (a bot called "chat", "bro", "love", "friday"...) need a stronger
// vocative signal — start of message, comma-adjacent, after an
// address word ("yo chat", "ask love"), or before a question /
// second-person word ("chat you seeing this") — so casual use
// ("the chat is dead", "see you friday", "i love this") stays quiet.
// Matching is case-insensitive, punctuation-tolerant, and
// repeated-letter tolerant ("fridaaay", "jarvisss").

const normToken = (t) => t.toLowerCase().replace(/'/g, '').replace(/(.)\1+/g, '$1');
const COMMON_WORD_NAMES = new Set([
  'chat', 'bro', 'sis', 'love', 'king', 'queen', 'prince', 'angel',
  'star', 'moon', 'sun', 'sky', 'rain', 'snow', 'hope', 'grace',
  'faith', 'joy', 'peace', 'ace', 'red', 'blue', 'black', 'white',
  'gold', 'silver', 'echo', 'shadow', 'ghost', 'wolf', 'bear',
  'lion', 'tiger', 'fox', 'cat', 'dog', 'bird', 'fish', 'day',
  'night', 'baby', 'girl', 'boy', 'man', 'guy', 'dude', 'friend',
  'boss', 'chief', 'captain', 'major', 'general', 'doctor', 'prof',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
  'sunday', 'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
  'summer', 'winter', 'spring', 'fall', 'autumn', 'home', 'life',
  'world', 'fire', 'water', 'earth', 'wind', 'storm', 'thunder',
  'lightning', 'diamond', 'ruby', 'pearl', 'rose', 'lily', 'daisy',
  'honey', 'sugar', 'cookie', 'candy', 'peach', 'cherry', 'apple'
].map(normToken));
const TEMPORAL_NAMES = new Set([
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
  'sunday', 'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
].map(normToken));
const ADDRESS_PREV = new Set([
  'yo', 'hey', 'hi', 'hello', 'ask', 'tell', 'thanks', 'thank', 'ok',
  'okay', 'nah', 'wait', 'listen', 'look', 'pls', 'please', 'sorry',
  'and', 'but', 'so', 'well', 'um', 'uh', 'aye', 'oi'
].map(normToken));
const ADDRESS_NEXT = new Set([
  'you', 'u', 'what', 'why', 'how', 'when', 'where', 'who', 'can',
  'could', 'do', 'does', 'are', 'was', 'were', 'should', 'would',
  'will', 'thoughts', 'help', 'look', 'check', 'say', 'tell',
  'answer', 'reply', 'respond', 'pls', 'please', 'wake', 'come',
  'get', 'give', 'show', 'explain', 'rate', 'debate', 'roast'
].map(normToken));
const FILLER_TOKENS = new Set(['hey', 'hi', 'hello', 'yo', 'ok', 'okay', 'aye', 'oi'].map(normToken));

// normToken (above) collapses repeated letters so "fridaaay" ~
// "friday", "chaaat" ~ "chat". Applied to both sides, so legit
// double letters ("hello" -> "helo") still match themselves.
const phraseTokens = (phrase) =>
  String(phrase ?? '').toLowerCase().split(/[^a-z0-9']+/).filter(Boolean).map(normToken);

function tokenize(content) {
  const tokens = [];
  for (const m of String(content).matchAll(/[a-z0-9]+(?:'[a-z0-9]+)*/gi)) {
    tokens.push({
      raw: m[0], norm: normToken(m[0]),
      start: m.index, end: m.index + m[0].length
    });
  }
  return tokens;
}

export const isCommonWordName = (phrase) => {
  const toks = phraseTokens(phrase);
  return toks.length === 1
    && (toks[0].length <= 2 || COMMON_WORD_NAMES.has(toks[0]));
};

// Strong vocative signal for a common-word name at tokens[i..j).
function hasVocativeSignal(content, tokens, i, j) {
  const prev = tokens[i - 1]?.norm;
  const prev2 = tokens[i - 2]?.norm;
  const next = tokens[j]?.norm;
  const name = tokens[i].norm;
  // Temporal use is never a call: "see you friday", "on friday",
  // "next friday", "friday night".
  if (TEMPORAL_NAMES.has(name)) {
    if (['on', 'by', 'this', 'next', 'last', 'every', 'until', 'before',
      'after', 'since'].includes(prev)) return false;
    if ((prev === 'you' || prev === 'u') && ['see', 'c'].map(normToken).includes(prev2)) return false;
    if (['morning', 'night', 'evening', 'afternoon'].includes(next)) return false;
  }
  // Article use is talking ABOUT it, not TO it: "the chat is dead".
  const before = content.slice(0, tokens[i].start);
  const after = content.slice(tokens[j - 1].end);
  const commaBefore = /,\s*$/.test(before);
  const commaAfter = /^\s*,/.test(after);
  if (['the', 'a', 'an', 'my', 'this', 'that'].includes(prev)
    && !commaBefore) return false;
  if (i === 0) return true; // start of message
  if (tokens.slice(0, i).every((t) => FILLER_TOKENS.has(t.norm))) return true;
  if (i === tokens.length - 1 && j === tokens.length && tokens.length === 1) return true;
  if (commaBefore || commaAfter) return true; // "that was crazy, chat"
  if (ADDRESS_PREV.has(prev)) return true; // "yo chat", "ask love"
  if (ADDRESS_NEXT.has(next)) return true; // "chat you seeing this"
  // Name closing the message is vocative: "that was crazy friday",
  // "goodnight chat", "is that real chat?" — unless it's a predicate
  // ("this is chat", "it was friday" handled by temporal guard too).
  if (j === tokens.length
    && !['is', 'was', 'are', 'were', 'be', 'been', 'the', 'a', 'an']
      .includes(prev)) return true;
  return false;
}

// Every bot named in the message, in order of first mention, deduped
// per bot. Returns [{ kind: 'label'|'generic', label, phrase, text }]
// where text is the message with all name spans removed (what the
// bot should reply to). "jarvis" is a generic call (elected bot)
// unless a bot is actually named jarvis, then it's that bot.
// Longest names win their span: "big jarvis prime" calls that bot,
// not generic jarvis. Bot-authored messages never reach this —
// chat.js only runs it for humans, so banter name-drops can't loop.
export function parseNameCalls(content, labels = []) {
  if (typeof content !== 'string' || !content.trim()) return [];
  const tokens = tokenize(content);
  if (!tokens.length) return [];

  const candidates = [];
  const seen = new Set();
  const add = (phrase, label, kind) => {
    const toks = phraseTokens(phrase);
    if (!toks.length) return;
    const key = `${kind}:${label ?? ''}:${toks.join(' ')}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ phrase: String(phrase).toLowerCase(), label, kind, toks });
  };
  let hasJarvisBot = false;
  for (const entry of labels ?? []) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      add(entry, entry.toLowerCase(), 'label');
      if (entry.toLowerCase() === 'jarvis') hasJarvisBot = true;
    } else if (entry.label) {
      const label = String(entry.label).toLowerCase();
      add(label, label, 'label');
      if (entry.displayName) add(entry.displayName, label, 'label');
      for (const alias of entry.aliases ?? []) add(alias, label, 'label');
      if (label === 'jarvis'
        || String(entry.displayName ?? '').toLowerCase() === 'jarvis') {
        hasJarvisBot = true;
      }
    }
  }
  if (!hasJarvisBot) add('jarvis', null, 'generic');
  // Longest phrase first so multi-word names claim their span.
  candidates.sort((a, b) => b.toks.length - a.toks.length
    || b.phrase.length - a.phrase.length);

  const claimed = new Array(tokens.length).fill(false);
  const matches = [];
  for (const cand of candidates) {
    const n = cand.toks.length;
    for (let i = 0; i + n <= tokens.length; i++) {
      if (claimed.slice(i, i + n).some(Boolean)) continue;
      if (!cand.toks.every((t, k) => tokens[i + k].norm === t)) continue;
      if (isCommonWordName(cand.phrase)
        && !hasVocativeSignal(content, tokens, i, i + n)) continue;
      for (let k = i; k < i + n; k++) claimed[k] = true;
      matches.push({
        kind: cand.kind, label: cand.label, phrase: cand.phrase,
        index: i, start: tokens[i].start, end: tokens[i + n - 1].end
      });
    }
  }
  if (!matches.length) return [];
  matches.sort((a, b) => a.index - b.index);

  // Reply text: message minus every name span, tidied.
  let text = content;
  for (const m of [...matches].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, m.start) + ' ' + text.slice(m.end);
  }
  text = text.replace(/\s+/g, ' ').replace(/^[\s,!:;.—–-]+/, '')
    .replace(/^(?:and|but)\s+/i, '').replace(/[\s,]+$/, '').trim();

  const calls = [];
  const called = new Set();
  for (const m of matches) {
    const key = m.kind === 'generic' ? 'generic' : m.label;
    if (called.has(key)) continue;
    called.add(key);
    calls.push({ kind: m.kind, label: m.label, phrase: m.phrase, text });
  }
  return calls;
}

export function isQuestion(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (t.endsWith('?')) return true;
  return /^(?:who|what|when|where|why|how|which|whose|whom|can|could|do|does|did|is|are|was|were|should|would|will|have|has)\b/i.test(t);
}

// Whole-message sign-offs only: "bye", "ok stop", "bye jarvis".
// "stop the music" is a request, not a sign-off.
export function isStopPhrase(text) {
  const t = String(text ?? '').trim().toLowerCase()
    .replace(/^(?:ok|okay|alright|thanks|thank you)[\s,]+/, '')
    .replace(/[\s.!]+$/, '')
    .replace(/\s+(?:jarvis|friday|edith|karen)$/, '');
  return /^(?:stop|bye|goodbye|bye bye|end chat|that'?s all|leave me alone|go away|shut up|never ?mind)$/.test(t);
}

// Owner prefix commands and other bots' command-looking messages are
// never chat. "-5 degrees" is not a command; "!help" / "/roll" are.
export function isCommandLike(content, prefix = '!') {
  if (typeof content !== 'string') return false;
  const t = content.trimStart();
  if (!t) return false;
  if (prefix && t.startsWith(prefix) && /[a-z]/i.test(t[prefix.length] ?? '')) return true;
  return /^[!\/.,?;$#~+=-][a-z]/i.test(t);
}

// Ambient replies need actual words: link-only, attachment-only,
// emoji-only and "k" don't get a bot chiming in. Wake/mention/DM
// still answer those — this only gates ambient.
export function isAmbientWorthy(content) {
  const t = String(content ?? '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<@!?\d+>|<#\d+>|<@&\d+>|<a?:\w+:\d+>/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return t.replace(/\s+/g, '').length >= 3;
}

export const ambientChance = (text) =>
  isQuestion(text) ? AMBIENT_QUESTION_CHANCE : AMBIENT_STATEMENT_CHANCE;

// Pick one responder: continuity partner first (if still in the pool),
// otherwise whoever spoke least recently (never = first). Pool order
// breaks ties, so election is deterministic given the same inputs.
export function electResponder(pool, { preferredId = null, lastSpokeAt = new Map() } = {}) {
  const entries = [...pool].filter(Boolean);
  if (!entries.length) return null;
  if (preferredId) {
    const preferred = entries.find((e) => e.id === preferredId);
    if (preferred) return preferred;
  }
  let best = entries[0];
  for (const entry of entries.slice(1)) {
    if ((lastSpokeAt.get(entry.id) ?? 0) < (lastSpokeAt.get(best.id) ?? 0)) best = entry;
  }
  return best;
}

// The decision table. Facts in, verdict out:
// { action: 'reply'|'end-session'|'ignore', reason, target }
// target: 'dm'|'session'|'reply-to'|'label'|'elected'|'mentioned'|null
// chat.js turns 'elected'/'mentioned' into a concrete bot and the
// specific targets into the bot they name.
export function decideInteraction(facts = {}) {
  const {
    isBot = false, isDM = false, commandLike = false,
    interact = true, replyMode = false,
    session = false, stopPhrase = false,
    replyToArmyBot = false, wake = null, mentioned = false,
    ambientWorthy = false, question = false, roll = 1,
    ambientReady = true, userCooldownReady = true
  } = facts;

  const ignore = (reason) => ({ action: 'ignore', reason, target: null });
  const reply = (reason, target) => ({ action: 'reply', reason, target });

  if (isBot) return ignore('bot-author');
  if (commandLike) return ignore('command');

  if (isDM) {
    return userCooldownReady ? reply('dm', 'dm') : ignore('user-cooldown');
  }

  // A pinned session is the owner explicitly putting a bot on someone;
  // it runs even if channel interaction is off (!quiet ends sessions).
  if (session) {
    if (stopPhrase) return { action: 'end-session', reason: 'stop', target: 'session' };
    return reply('session', 'session');
  }

  if (!interact) return ignore('interact-off');

  // Direct address: reply-to, label wake, generic wake, mention.
  // All subject to the per-user cooldown so one person can't farm
  // the whole army by spamming "jarvis" — and a blocked direct
  // address never falls through to an ambient reply.
  const direct = replyToArmyBot ? ['reply-to', 'reply-to']
    : wake?.kind === 'label' ? ['wake-label', 'label']
    : wake?.kind === 'generic' ? ['wake', 'elected']
    : mentioned ? ['mention', 'mentioned']
    : null;
  if (direct) {
    return userCooldownReady ? reply(direct[0], direct[1]) : ignore('user-cooldown');
  }

  if (replyMode && ambientWorthy && ambientReady
    && roll < (question ? AMBIENT_QUESTION_CHANCE : AMBIENT_STATEMENT_CHANCE)) {
    return reply('ambient', 'elected');
  }
  return ignore(replyMode ? 'ambient-pass' : 'no-trigger');
}
