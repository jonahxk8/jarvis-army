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
//   continuity       -> follow-up to a bot you just exchanged with
//                       in this channel: that same bot, decaying
//   reply mode on    -> ambient: one elected bot, sometimes
//   otherwise        -> ignore (react mode may still react)

export const USER_COOLDOWN_MS = 5_000;
export const AMBIENT_COOLDOWN_MIN_MS = 25_000;
export const AMBIENT_COOLDOWN_MAX_MS = 45_000;
export const CONTINUITY_MS = 5 * 60_000;
// Directed follow-ups ("cash hi" -> "yo" -> "is Jan ugly") only
// count as the same conversation for ~3 minutes after the last
// exchange; the partner record itself is kept a little longer for
// responder preference.
export const CONTINUITY_WINDOW_MS = 3 * 60_000;
export const AMBIENT_QUESTION_CHANCE = 0.8;
export const AMBIENT_STATEMENT_CHANCE = 0.25;

const WAKE_FILLER = /^(?:hey|hi|hello|yo|ok|okay)\b[\s,!:;-]*/i;

// ---- bot identity: every name a bot answers to -------------------
// `labels` entries may be plain label strings or bot records / pool
// entries. A pool entry may nest its record as `rec`; identity fields
// are read from the entry first, then `rec`. Supported fields:
//   label                                  internal slug (routes replies)
//   displayName                            !rename display name
//   aliases []                             previous labels
//   discordUsername | username             real Discord username ("xo")
//   discordDisplayName | globalName |
//     globalDisplayName                    Discord global display name
//   nickname | guildNickname               guild nickname, supplied by
//                                          the caller for the CURRENT
//                                          guild (caller-scoped)
//   nicknamesByGuild { guildId: nickname } guild nickname, only used
//                                          when opts.guildId matches
//   wakeNames []                           extra explicit wake phrases
// So a bot whose Discord name is XO wakes on "Xo hi" even though its
// internal label is something else entirely.
const IDENTITY_FIELDS = [
  'label', 'displayName', 'aliases', 'discordUsername', 'username',
  'discordDisplayName', 'globalName', 'globalDisplayName', 'nickname',
  'guildNickname', 'nicknamesByGuild', 'wakeNames', 'discordId'
];

function identityView(bot) {
  if (!bot) return {};
  if (typeof bot === 'string') return { label: bot };
  const view = {};
  for (const src of [bot.rec, bot]) {
    if (!src || typeof src !== 'object') continue;
    for (const field of IDENTITY_FIELDS) {
      if (src[field] !== undefined && src[field] !== null) view[field] = src[field];
    }
  }
  return view;
}

const cleanName = (v) => {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim().replace(/^@/, '');
  return s || null;
};
const asNameList = (v) => (Array.isArray(v) ? v : v ? [v] : [])
  .map(cleanName).filter(Boolean);

// Normalized identity for display/diagnostics (names.js). Display
// fields keep their original case; wakeNames are the deduped
// lowercase phrases that actually trigger this bot.
export function botIdentity(bot, { guildId = null } = {}) {
  const v = identityView(bot);
  const username = cleanName(v.discordUsername) ?? cleanName(v.username);
  const globalDisplayName = cleanName(v.discordDisplayName)
    ?? cleanName(v.globalName) ?? cleanName(v.globalDisplayName);
  const nicknamesByGuild = (v.nicknamesByGuild
    && typeof v.nicknamesByGuild === 'object') ? v.nicknamesByGuild : {};
  const guildNickname = guildId != null
    ? cleanName(nicknamesByGuild[guildId] ?? nicknamesByGuild[String(guildId)])
    : null;
  const nickname = guildNickname ?? cleanName(v.nickname)
    ?? cleanName(v.guildNickname);
  const label = cleanName(v.label)?.toLowerCase()
    ?? username?.toLowerCase() ?? null;
  return {
    label,
    displayName: cleanName(v.displayName),
    aliases: asNameList(v.aliases),
    username,
    globalDisplayName,
    nickname,
    guildNickname,
    nicknamesByGuild,
    discordId: v.discordId != null ? String(v.discordId) : null,
    wakeNames: wakeNamesFor(bot, { guildId })
  };
}

// Every phrase that wakes this bot, deduped lowercase, in identity
// order (label first). Guild nicknames from nicknamesByGuild are
// included only for the matching guild; a plain nickname field is
// caller-scoped to the current guild and always included.
export function wakeNamesFor(bot, { guildId = null } = {}) {
  const v = identityView(bot);
  const nicknamesByGuild = (v.nicknamesByGuild
    && typeof v.nicknamesByGuild === 'object') ? v.nicknamesByGuild : {};
  const raw = [
    v.label, v.displayName, ...asNameList(v.aliases),
    v.discordUsername, v.username,
    v.discordDisplayName, v.globalName, v.globalDisplayName,
    v.nickname, v.guildNickname,
    guildId != null
      ? (nicknamesByGuild[guildId] ?? nicknamesByGuild[String(guildId)])
      : null,
    ...asNameList(v.wakeNames)
  ];
  const seen = new Set();
  const names = [];
  for (const item of raw) {
    const name = cleanName(item)?.toLowerCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

// Doctor diagnostics: wake phrases claimed by more than one bot,
// common-word names, and very short names (which only wake when
// clearly addressed). Returns human-readable warning strings.
export function wakeNameWarnings(records, { guildId = null } = {}) {
  const warnings = [];
  const claimedBy = new Map(); // normalized phrase -> Map(label -> phrase)
  for (const bot of records ?? []) {
    const { label } = botIdentity(bot, { guildId });
    if (!label) continue;
    for (const phrase of wakeNamesFor(bot, { guildId })) {
      const toks = phraseTokens(phrase);
      if (!toks.length) {
        warnings.push(`wake name "${phrase}" (${label}) has no letters/numbers — it can never trigger`);
        continue;
      }
      const key = toks.join(' ');
      if (!claimedBy.has(key)) claimedBy.set(key, new Map());
      claimedBy.get(key).set(label, phrase);
      if (toks.length === 1 && toks[0].length <= 2) {
        warnings.push(`wake name "${phrase}" (${label}) is only ${toks[0].length} character${toks[0].length === 1 ? '' : 's'} — it wakes only when clearly addressed (start/end of message, comma-adjacent, "yo ${phrase}"), not mid-sentence`);
      } else if (isCommonWordName(phrase)) {
        warnings.push(`wake name "${phrase}" (${label}) is a common word — it wakes only when clearly addressed, casual use stays quiet`);
      }
    }
  }
  for (const owners of claimedBy.values()) {
    if (owners.size > 1) {
      const phrase = [...owners.values()][0];
      warnings.push(`wake name "${phrase}" is claimed by ${[...owners.keys()].join(', ')} — only the first matching bot answers; rename one or drop the duplicate name`);
    } else if ([...owners.values()][0] === 'jarvis') {
      warnings.push(`wake name "jarvis" belongs to ${[...owners.keys()][0]} — saying "jarvis" calls that bot specifically, generic election is off`);
    }
  }
  return warnings;
}

// "jarvis what do you think", "hey jarvis, status?", "jarvis2 hi",
// "yo, friday — thoughts?", "big jarvis prime thoughts?", "Xo hi" ->
// { kind, label, text } (+ phrase/wakeName when the name said was not
// the internal label itself). label is always the internal label, so
// chat routes by label no matter which real name was used.
// Mid-sentence names never wake: "I told jarvis yesterday" -> null.
// The name must be whole: "jarvison" / "xoxo" -> null. A bot actually
// named "jarvis" (label, username, nickname...) is called
// specifically; generic election only happens when no bot owns it.
// Longest name wins, so "jarvis prime hi" wakes Jarvis Prime.
export function parseWake(content, labels = [], { guildId = null } = {}) {
  if (typeof content !== 'string') return null;
  let text = content.trim();
  if (!text) return null;
  text = text.replace(WAKE_FILLER, '').trim();
  if (!text) return null;

  const candidates = [];
  for (const entry of labels ?? []) {
    if (!entry) continue;
    const { label } = botIdentity(entry, { guildId });
    if (!label) continue;
    for (const phrase of wakeNamesFor(entry, { guildId })) {
      candidates.push({ phrase, label });
    }
  }
  const lower = text.toLowerCase();
  candidates.sort((a, b) => b.phrase.length - a.phrase.length);
  for (const { phrase, label } of candidates) {
    if (!phrase) continue;
    if (!lower.startsWith(phrase)) continue;
    const after = text.slice(phrase.length);
    if (after && !/^[\s,!:;?.—–\-)\]"]/.test(after)) continue; // whole name only
    const wake = {
      kind: 'label', label,
      text: after.replace(/^[\s,!:;?.—–\-)\]"]+/, '').trim()
    };
    if (phrase !== label) { wake.phrase = phrase; wake.wakeName = phrase; }
    return wake;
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

// Strong vocative signal for a common-word / short name at
// tokens[i..j). Short names (2 chars, "xo") count as common-word
// names, so they need this signal — but every clearly-addressed
// position qualifies: start ("Xo hi"), after a greeting/address word
// ("yo xo", "hi xo", "ask xo"), comma-adjacent, "xo?", or closing
// the message ("that was crazy xo"). Whole-token matching keeps
// "xoxo" from ever triggering "xo". Single-char names are stricter:
// closing the message or a following address word alone is not
// enough ("that was crazy x" stays quiet).
function hasVocativeSignal(content, tokens, i, j, { singleChar = false } = {}) {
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
  if (ADDRESS_PREV.has(prev)) return true; // "yo chat", "ask love", "hi xo"
  if (!singleChar && ADDRESS_NEXT.has(next)) return true; // "chat you seeing this"
  // Name closing the message is vocative: "that was crazy friday",
  // "goodnight chat", "is that real chat?", "that was crazy xo" —
  // unless it's a predicate ("this is chat", "it was friday" handled
  // by temporal guard too). Not for single-char names.
  if (!singleChar && j === tokens.length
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
export function parseNameCalls(content, labels = [], { guildId = null } = {}) {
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
    const { label } = botIdentity(entry, { guildId });
    if (!label) continue;
    for (const phrase of wakeNamesFor(entry, { guildId })) {
      add(phrase, label, 'label');
      // A bot owning "jarvis" by ANY real name (username, nickname,
      // display...) is called specifically; no generic election.
      if (phraseTokens(phrase).join(' ') === 'jarvis') hasJarvisBot = true;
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
        && !hasVocativeSignal(content, tokens, i, i + n,
          { singleChar: cand.toks.length === 1 && cand.toks[0].length === 1 })) continue;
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
    calls.push({
      kind: m.kind, label: m.label, phrase: m.phrase, wakeName: m.phrase, text
    });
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
// emoji-only and "k" don't get a bot chiming in. Filler-only
// reactions ("lol", "fr fr", "same", "real") are the room already
// reacting — a bot adding its own "fr" on top is pile-on, not
// conversation. Wake/mention/DM still answer those; this only
// gates ambient. A question mark rescues it ("fr?" invites).
const AMBIENT_FILLER = new Set(['lol', 'lmao', 'lmfao', 'rofl', 'fr',
  'real', 'same', 'facts', 'fact', 'bet', 'ok', 'okay', 'k', 'yeah',
  'yea', 'yes', 'nah', 'no', 'wow', 'damn', 'bruh', 'bro', 'haha',
  'hahaha', 'hehe', 'dead', 'crying', 'true', 'valid', 'word',
  'aight', 'ight', 'sure', 'cool', 'nice', 'gg', 'w', 'l', 'rip']);
export function isAmbientWorthy(content) {
  const raw = String(content ?? '');
  const t = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<@!?\d+>|<#\d+>|<@&\d+>|<a?:\w+:\d+>/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const tokens = t.toLowerCase().split(/\s+/).filter(Boolean);
  // A mention plus filler ("<@123> lol") is addressed at someone,
  // not room noise — directed paths decide, ambient-worthy passes.
  if (/<@!?\d+>/.test(raw) && tokens.length) return true;
  if (t.replace(/\s+/g, '').length < 3) {
    // "fr?" is a real (tiny) question to the room; "k" is not.
    return raw.includes('?') && tokens.some((tok) => tok.length >= 2);
  }
  if (!raw.includes('?')
    && tokens.every((tok) => AMBIENT_FILLER.has(tok))) return false;
  return true;
}

export const ambientChance = (text) =>
  isQuestion(text) ? AMBIENT_QUESTION_CHANCE : AMBIENT_STATEMENT_CHANCE;

// Conversation continuity: a human who just exchanged with a bot in
// this channel is almost certainly still talking to that bot, even
// with no name/mention on the follow-up. Probability decays with
// time since the last exchange and with consecutive continuity
// turns, and drops hard when other humans are actively talking to
// each other (don't hijack their conversation). A fresh question
// with nobody else around always answers — that is the live bug
// this fixes ("cash hi" -> "yo" -> "is Jan ugly" -> silence).
export function continuityProbability({
  ageMs = Infinity, turns = 0, question = false,
  ambientWorthy = true, lightTouch = false,
  otherHumans = 0, otherHumanMessages = 0, roomAddressed = false
} = {}) {
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > CONTINUITY_WINDOW_MS) return 0;
  if (question && ageMs <= 90_000 && otherHumans === 0 && !roomAddressed) return 1;
  let p = question ? 0.98 : 0.9;
  p *= ageMs <= 30_000 ? 1
    : ageMs <= 60_000 ? 0.97
    : ageMs <= 120_000 ? 0.88
    : 0.72;
  p *= 0.94 ** Math.min(Math.max(turns, 0), 10);
  if (otherHumans >= 2 && otherHumanMessages >= 3) p *= 0.35;
  else if (otherHumans >= 1 && otherHumanMessages >= 2) p *= 0.65;
  if (roomAddressed) p *= 0.4;
  if (!ambientWorthy && !question) p *= 0.35;
  if (lightTouch && !question) p *= 0.6;
  return Math.min(0.98, p);
}

// Directed-at-bot signals for a follow-up message. Reply-to is
// only one strong signal — plain consecutive messages count; it is
// never required. Also classifies topic continuation vs shift so
// a pivot ("cash hi" -> "yo" -> "is Jan ugly", ranked -> food)
// follows the NEW topic instead of dragging the old one along.
const topicTokens = (topic) => new Set(String(topic ?? '').toLowerCase()
  .split(/[^a-z0-9']+/).filter((w) => w.length > 2));

export function continuitySignals({
  text = '', previousTopic = null, topic = null,
  replyToBot = false, botAskedQuestion = false,
  botNames = [], humanNames = []
} = {}) {
  const raw = String(text ?? '').trim();
  const lower = raw.toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);
  const question = isQuestion(raw);
  const secondPerson = /\b(?:you|u|ur|your|yours|youre|you're)\b/.test(lower);
  const continuationWord = /^(?:and|but|also|wait|nah|yeah|yea|ok|okay|so|then|what about|how about)\b/
    .test(lower);
  const shortFollowUp = words.length > 0 && words.length <= 6;
  const answeringBotQuestion = Boolean(botAskedQuestion)
    && (words.length <= 8
      || /^(?:yes|yeah|yea|nah|no|nope|idk|maybe|both|neither)\b/.test(lower));
  const pronounReference = /\b(?:it|that|this|them|they|he|she|him|her|those|these|one)\b/
    .test(lower);
  const prevTokens = topicTokens(previousTopic);
  const newTokens = topicTokens(topic);
  const sameTopic = Boolean(topic && previousTopic)
    && [...newTokens].some((w) => prevTokens.has(w));
  const topicShift = Boolean(topic) && !sameTopic && !pronounReference
    && (Boolean(previousTopic) || question);
  const topicKind = sameTopic || (pronounReference && previousTopic)
    ? 'continuation'
    : topicShift ? 'shift' : 'none';
  // Talking ABOUT the bot to the room ("cash is so dumb lol",
  // "he never replies") is not talking TO it. A vocative name
  // ("cash hi", "yo cash") is direct address, handled earlier.
  const partnerNames = botNames.map((n) => String(n).toLowerCase()).filter(Boolean);
  const namedInText = partnerNames.some((n) =>
    new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower));
  const vocative = partnerNames.some((n) => {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`^(?:hey|hi|hello|yo|ok|okay)[\\s,!:;-]+${esc}\\b`).test(lower)) return true;
    if (new RegExp(`[,\\s]${esc}[.!?]*$`).test(lower)) return true;
    // Name-first only counts as address when what follows talks TO
    // it ("cash hi", "cash what do you think"), not about it
    // ("cash is so dumb", "cash never replies").
    const after = lower.match(new RegExp(`^${esc}[\\s,!:;-]+(\\w+)`))?.[1];
    return Boolean(after) && !/^(?:is|was|never|always|said|says|thinks|looks|seems)$/.test(after);
  });
  const thirdPersonBot = namedInText && !vocative && !secondPerson
    && /\b(?:he|she|they|him|her|is|was|never|always)\b/.test(lower);
  // Naming another human vocatively ("sam what do you think",
  // "hey sam") means the message is for them, not the bot.
  const vocativeHuman = humanNames
    .map((n) => String(n).toLowerCase().trim()).filter(Boolean)
    .some((n) => {
      const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`^(?:hey|hi|hello|yo)?[\\s,!:;-]*${esc}\\b`).test(lower)
        || new RegExp(`[,\\s]${esc}[.!?]*$`).test(lower);
    });
  let directedScore = 0;
  if (replyToBot) directedScore += 3;
  if (question) directedScore += 2;
  if (secondPerson) directedScore += 2;
  if (answeringBotQuestion) directedScore += 2;
  if (continuationWord) directedScore += 1.5;
  if (sameTopic) directedScore += 1.5;
  if (shortFollowUp) directedScore += 1;
  if (pronounReference && previousTopic) directedScore += 1;
  if (thirdPersonBot) directedScore -= 3;
  if (vocativeHuman) directedScore -= 3;
  return {
    question, secondPerson, continuationWord, shortFollowUp,
    answeringBotQuestion, pronounReference, sameTopic,
    topicShift, topicKind, topic: topic ?? null,
    previousTopic: previousTopic ?? null,
    thirdPersonBot, vocativeHuman,
    notDirected: thirdPersonBot || vocativeHuman,
    directedScore
  };
}

// Classify a possible continuity follow-up. States:
//   none    — no recent partner; ambient rules apply as before
//   expired — partner too old; ambient rules apply
//   broken  — human addressed someone else / signed off; the
//             caller drops the partner and bots stay out of it
//   blocked — gates win (partner asleep/off-schedule, no budget);
//             no substitute bot piles in
//   active  — same bot answers with `probability`
export function continuityDecision(facts = {}) {
  const {
    partnerBotId = null, lastAt = 0, now = Date.now(), turns = 0,
    question = false, ambientWorthy = true, lightTouch = false,
    mentionsOtherHuman = false, namedOtherBot = false,
    stopPhrase = false, roomAddressed = false,
    otherHumans = 0, otherHumanMessages = 0,
    partnerAsleep = false, budgetRoom = true, signals = null
  } = facts;
  if (!partnerBotId || !lastAt) return { state: 'none', probability: 0, reason: 'no-partner' };
  const ageMs = now - lastAt;
  if (ageMs > CONTINUITY_WINDOW_MS) {
    return { state: 'expired', probability: 0, reason: 'continuity-expired', ageMs };
  }
  if (stopPhrase) return { state: 'broken', probability: 0, reason: 'continuity-stop', ageMs };
  if (mentionsOtherHuman) {
    return { state: 'broken', probability: 0, reason: 'continuity-other-human', ageMs };
  }
  if (namedOtherBot) {
    return { state: 'broken', probability: 0, reason: 'continuity-other-bot', ageMs };
  }
  if (signals?.notDirected) {
    return {
      state: 'broken', probability: 0,
      reason: signals.thirdPersonBot
        ? 'continuity-third-person' : 'continuity-other-human',
      ageMs, signals
    };
  }
  if (partnerAsleep) {
    return { state: 'blocked', probability: 0, reason: 'continuity-asleep', ageMs, signals };
  }
  if (!budgetRoom) {
    return { state: 'blocked', probability: 0, reason: 'continuity-budget', ageMs, signals };
  }
  let probability = continuityProbability({
    ageMs, turns, question, ambientWorthy, lightTouch,
    otherHumans, otherHumanMessages, roomAddressed
  });
  // Directed-at-bot signals sharpen the timer: clearly-to-the-bot
  // follow-ups almost always answer; no signal at all on a longer
  // statement reads more like room talk.
  const score = signals?.directedScore ?? 0;
  if (score >= 3) probability = Math.max(probability, 0.97);
  else if (score >= 1.5) probability = Math.min(0.98, probability * 1.05);
  else if (score < 0) probability *= 0.3;
  else if (score === 0 && !question) probability *= 0.75;
  return {
    state: 'active',
    probability,
    reason: 'continuity',
    ageMs,
    signals,
    topicKind: signals?.topicKind ?? 'none',
    topicShift: Boolean(signals?.topicShift)
  };
}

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
// target: 'dm'|'session'|'reply-to'|'label'|'elected'|'mentioned'|'continuity'|null
// chat.js turns 'elected'/'mentioned' into a concrete bot and the
// specific targets into the bot they name.
export function decideInteraction(facts = {}) {
  const {
    isBot = false, isDM = false, commandLike = false,
    interact = true, replyMode = false,
    session = false, stopPhrase = false,
    replyToArmyBot = false, wake = null, mentioned = false,
    ambientWorthy = false, question = false, roll = 1,
    ambientReady = true, userCooldownReady = true,
    continuity = null, continuityRoll = 1,
    // Other humans actively talking to each other (not room-
    // addressed): ambient statements stay out entirely, ambient
    // questions need a much better roll — humans stay center.
    humanConversation = false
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

  // Continuity follow-up: still talking to the bot from the last
  // exchange. Exempt from the per-user cooldown (the greeting that
  // started this just spent it) but never from interact/allowlist
  // (checked by caller/above), budget, or sleep — those arrive as
  // continuity.state 'blocked'/'broken' and bots stay out entirely
  // instead of a substitute hijacking the thread.
  if (continuity?.state === 'active') {
    return continuityRoll < continuity.probability
      ? reply('continuity', 'continuity')
      : ignore('continuity-pass');
  }
  if (continuity?.state === 'blocked' || continuity?.state === 'broken') {
    return ignore(continuity.reason ?? `continuity-${continuity.state}`);
  }

  if (replyMode && ambientWorthy && ambientReady) {
    const chance = question ? AMBIENT_QUESTION_CHANCE
      : AMBIENT_STATEMENT_CHANCE;
    const effective = humanConversation
      ? (question ? chance * 0.3 : 0) : chance;
    if (roll < effective) return reply('ambient', 'elected');
    if (humanConversation && roll < chance) {
      return ignore('ambient-human-conversation');
    }
  }
  return ignore(replyMode ? 'ambient-pass' : 'no-trigger');
}
