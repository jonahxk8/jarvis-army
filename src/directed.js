// Directed-at-bot detection — pure, no I/O, no discord.js.
//
// The live failures this kills:
//   "Shut" then "Up" (two messages, one thought) read as a greeting
//   and got a "yo" back. "Can cash die" (third person, about the
//   bot) got silence. "Dttm cash" (abbreviation + vocative) got
//   nothing. A question dropped into the room right after the bot
//   answered got ignored, while room talk with a stray "you" in it
//   got hijacked.
//
// Three pieces, parent wires them into chat/brain:
//   mergeBursts(messages)        — same person, seconds apart, one
//                                  thought. Classify the MERGED text.
//   expandAbbreviations(text)    — dttm/idc/stfu/... expanded for
//                                  comprehension. Safe by default:
//                                  kys/kms never come back out.
//   directedScore({...})         — is this message FOR this bot?
//                                  Score 0..1, directed at >= 0.5.
//   classifyThirdPersonAboutBot  — "can cash die" is about the bot
//                                  and still deserves an answer.
//
// mergedText / expandedText are safe to feed downstream: slurs are
// stripped and kys/kms are replaced with a bracketed placeholder,
// so no template or echo path can repeat them.

import { containsSlur, isInsultWord, stripSlurs, tokenizeWords }
  from './safety.js';

export const DIRECTED_THRESHOLD = 0.5;

export const INTENT_HINTS = Object.freeze([
  'clapback',               // shut up / ur trash / kys — answer dry, never echo
  'dismissal',              // dttm / idc / stfu — they want the bot to stop
  'third-person-about-bot', // can cash die / cash is funny — answer about self
  'identity-question',      // who is cash / are u a bot
  'question',               // a real question for the bot
  'greeting',               // yo cash / yo (right after the bot spoke)
  'compliment',             // ur actually funny
  'follow-up',              // yeah / wait / what about ranked (continuation)
  'support',                // kms / self-harm — support path, never banter
  'room-talk',              // for chat / another human, not the bot
  'statement',              // ambient statement, no addressee
  'unknown'
]);

// Abbreviation -> expansion. Hostile self-harm ones are flagged in
// HOSTILE_ABBREVIATIONS and expand to a placeholder by default.
export const ABBREVIATIONS = Object.freeze({
  dttm: "don't talk to me",
  dntm: "don't talk to me",
  idc: "i don't care",
  idgaf: "i don't give a fuck",
  idk: "i don't know",
  ik: 'i know',
  ikr: 'i know right',
  icl: "i can't lie",
  ngl: 'not gonna lie',
  tbh: 'to be honest',
  fr: 'for real',
  ong: 'on god',
  istg: 'i swear to god',
  stfu: 'shut the fuck up',
  sybau: 'shut your bitch ass up',
  kys: 'kill yourself',
  kms: 'kill myself',
  wym: 'what do you mean',
  wdym: 'what do you mean',
  wyd: 'what are you doing',
  wya: 'where are you',
  wsg: "what's good",
  wsp: "what's up",
  hbu: 'how about you',
  hru: 'how are you',
  lmk: 'let me know',
  omw: 'on my way',
  brb: 'be right back',
  gtg: 'got to go',
  ttyl: 'talk to you later',
  gn: 'good night',
  gm: 'good morning',
  ty: 'thank you',
  tysm: 'thank you so much',
  np: 'no problem',
  mb: 'my bad',
  pls: 'please',
  plz: 'please',
  bc: 'because',
  cuz: 'because',
  rn: 'right now',
  atm: 'at the moment',
  imo: 'in my opinion',
  imho: 'in my humble opinion',
  smh: 'shaking my head',
  fym: 'fuck you mean',
  tf: 'the fuck',
  af: 'as fuck',
  asf: 'as fuck',
  fw: 'fuck with',
  dw: "don't worry",
  nvm: 'never mind',
  ofc: 'of course',
  ily: 'i love you',
  ilysm: 'i love you so much',
  hbd: 'happy birthday',
  gg: 'good game',
  wp: 'well played',
  ez: 'easy',
  pmo: 'pissing me off',
  ts: 'this shit',
  js: 'just saying',
  dnd: 'do not disturb',
  asl: 'as hell',
  wtf: 'what the fuck',
  wtfym: 'what the fuck do you mean',
  stg: 'swear to god',
  deadass: 'deadass',
  lowkey: 'lowkey',
  highkey: 'highkey'
});

// Never repeated, never encouraged, never a template slot. The safe
// expansion is a placeholder that keeps the meaning (hostile /
// self-harm) without the words.
export const HOSTILE_ABBREVIATIONS = Object.freeze({
  kys: '[hostile insult]',
  kms: '[self-harm statement]'
});

const ABBREV_RE = new RegExp(
  `\\b(${Object.keys(ABBREVIATIONS).sort((a, b) => b.length - a.length).join('|')})\\b`,
  'gi'
);

// Expand texting abbreviations for comprehension. Returns a string.
// safe (default true): kys/kms become bracketed placeholders, so the
// result can be fed to templates/prompts without repeating them.
// Pass { safe: false } only for internal classification that needs
// the literal expansion — never send that downstream.
export function expandAbbreviations(text, { safe = true } = {}) {
  return String(text ?? '').replace(ABBREV_RE, (match) => {
    const key = match.toLowerCase();
    if (safe && HOSTILE_ABBREVIATIONS[key]) return HOSTILE_ABBREVIATIONS[key];
    return ABBREVIATIONS[key] ?? match;
  });
}

// Which abbreviations were present, in order, deduped. Lets callers
// log/react to "dttm" without re-parsing.
export function abbreviationsIn(text) {
  const found = [];
  for (const m of String(text ?? '').matchAll(ABBREV_RE)) {
    const key = m[1].toLowerCase();
    if (!found.includes(key)) found.push(key);
  }
  return found;
}

// Safe-to-feed version of any user text: slurs stripped, kys/kms
// placeholdered. Everything directedScore hands back goes through
// this, so "kys cash" can never be echoed by a downstream template.
export function safeMergedText(text) {
  const placeholdered = String(text ?? '')
    .replace(/\b(kys|kms)\b/gi, (m) => HOSTILE_ABBREVIATIONS[m.toLowerCase()]);
  return stripSlurs(placeholdered).replace(/\s+/g, ' ').trim();
}

// --- bursts -----------------------------------------------------------
// People type one thought across several messages: "Shut" / "Up",
// "wait" / "actually" / "nvm". Same author, same channel, seconds
// apart, consecutive (nobody else interleaved) = one burst. Classify
// the merged text, answer once.

export const BURST_DEFAULTS = Object.freeze({
  gapMs: 8_000,      // max silence between messages in one burst
  maxSpanMs: 25_000, // a burst can't stretch forever
  maxMessages: 6,
  maxChars: 320
});

const authorIdOf = (m) => {
  if (!m || typeof m !== 'object') return null;
  const id = m.authorId ?? m.userId ?? m.author?.id
    ?? (typeof m.author === 'string' ? m.author : null);
  return id == null ? null : String(id);
};
const channelIdOf = (m) => {
  if (!m || typeof m !== 'object') return null;
  const id = m.channelId ?? m.channel?.id
    ?? (typeof m.channel === 'string' ? m.channel : null);
  return id == null ? null : String(id);
};
const atOf = (m) => {
  if (!m || typeof m !== 'object') return null;
  const at = m.at ?? m.timestamp ?? m.createdTimestamp ?? m.time ?? m.ts;
  const n = Number(at);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const textOf = (m) => (typeof m === 'string' ? m : String(m?.text ?? m?.content ?? ''));

// messages: [{ authorId|userId|author, channelId, text|content,
// at|timestamp|createdTimestamp }] or plain strings (one author).
// Returns [{ authorId, channelId, text, mergedText, count, messages,
// messageIds, firstAt, lastAt, spanMs }] in input order. text and
// mergedText are the same safe-to-feed merged string.
export function mergeBursts(messages, opts = {}) {
  const { gapMs, maxSpanMs, maxMessages, maxChars } = { ...BURST_DEFAULTS, ...opts };
  const list = (Array.isArray(messages) ? messages : [messages])
    .filter((m) => m != null && textOf(m).trim() !== '');
  const bursts = [];
  let current = null;
  const flush = () => { if (current) bursts.push(current); current = null; };

  for (const message of list) {
    const authorId = authorIdOf(message);
    const channelId = channelIdOf(message);
    const at = atOf(message);
    const text = textOf(message).trim();
    const canJoin = current
      && current.authorId === authorId
      && current.channelId === channelId
      && current.count < maxMessages
      && current.mergedText.length + 1 + text.length <= maxChars
      // No timestamps = caller handed us a pre-sliced burst window;
      // consecutive same-author messages still merge.
      && (at == null || current.lastAt == null
        || (at - current.lastAt <= gapMs && at - current.firstAt <= maxSpanMs));
    if (!canJoin) {
      flush();
      current = {
        authorId, channelId, text: '', mergedText: '', count: 0,
        messages: [], messageIds: [], firstAt: at, lastAt: at, spanMs: 0,
        _parts: []
      };
    }
    current._parts.push(text);
    current.messages.push(message);
    if (message && typeof message === 'object' && message.id != null) {
      current.messageIds.push(String(message.id));
    }
    current.count += 1;
    if (at != null) {
      if (current.firstAt == null) current.firstAt = at;
      current.lastAt = at;
    }
    current.spanMs = current.firstAt != null && current.lastAt != null
      ? Math.max(0, current.lastAt - current.firstAt) : 0;
    current.mergedText = safeMergedText(current._parts.join(' '));
    current.text = current.mergedText;
  }
  flush();
  for (const burst of bursts) delete burst._parts;
  return bursts;
}

// --- bot-name matching, typos and fragments included ------------------
// "cah hi", "csh shut up", "cashh u good", "jarivs" — people mistype
// the name they are talking to. Fuzzy match is deliberately narrow:
// edit distance 1, elongation collapse, or a >=3-letter prefix
// fragment, and never when the token is an ordinary English word
// ("cat", "chat", "case" are not typos of "cash").

const COMMON_WORDS = new Set(('the a an and or but if then so to of in on at for with '
  + 'is are was were be been i you he she it we they me him her us them my your his '
  + 'cat can cap car chat case cast catch cashless jar jars java join joke just '
  + 'call calm came card care cars cats chatty check chill class clean close club '
  + 'come cook cool copy corn cost could count crash crazy crew cry cut '
  + 'what when where why how who which this that these those there here '
  + 'good great guys girl game get got give go going gone gonna '
  + 'home hope hot house how huge human '
  + 'just keep kind king know '
  + 'last late later laugh leave let lets like line little live long look lose love '
  + 'make man many mark may maybe mean meet men money more most move much music must '
  + 'name need never new next nice night no not now '
  + 'off oh ok old once one only open or other our out over '
  + 'people play please point poor pretty put '
  + 'rain rank rather read real really right room run '
  + 'said same say school see seem send set several she short should show shut side '
  + 'sign similar simple since sing sit six size sleep slow small so some something '
  + 'soon sorry sound space speak spell stand star start state stay still stop story '
  + 'such sure system '
  + 'table take talk tell ten than thank that the their them then there these they '
  + 'thing think third this those though thought thousand three through thus time '
  + 'to together too took toward town tree try turn two '
  + 'under until up us use '
  + 'very voice '
  + 'wait walk want war was watch water way we week well went were west what when '
  + 'where which while white who why will win wind window wish with word work world '
  + 'would write wrong '
  + 'year yes yet you young your').split(' '));

// Names that are also ordinary nouns: "i need cash" is about money,
// not the bot named Cash. Only these get the context guard.
const NOUN_NAMES = new Set(['cash', 'bill', 'mark', 'will', 'grace', 'hope',
  'faith', 'chase', 'grant', 'miles', 'roman', 'king', 'prince', 'angel',
  'river', 'storm', 'sky', 'star', 'moon', 'sun', 'wolf', 'bear', 'fox']);
const NOUN_BEFORE = new Set(['need', 'got', 'have', 'has', 'spent', 'spend',
  'make', 'made', 'earn', 'earned', 'lost', 'lose', 'pay', 'paid', 'some',
  'no', 'more', 'free', 'quick', 'easy', 'extra', 'get', 'getting', 'want',
  'wants', 'send', 'sent', 'take', 'took', 'grab', 'count', 'counting',
  'my', 'the', 'that', 'this', 'all', 'any', 'real', 'your', 'ur', 'his',
  'her', 'their', 'our']);
const NOUN_AFTER = new Set(['app', 'money', 'register', 'flow', 'prize',
  'back', 'only', 'payment', 'card', 'or', 'and', 'in', 'out', 'outta']);

const collapseRepeats = (w) => w.replace(/(.)\1+/g, '$1');

// Levenshtein, capped early — names are short.
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

const nameList = (botNames) => [...new Set([].concat(botNames ?? [])
  .filter(Boolean).map((n) => String(n).trim().toLowerCase()).filter(Boolean))];

// How one token relates to one single-word bot name, or null.
// kind: 'exact' | 'elongated' | 'typo' | 'fragment'
function tokenNameKind(token, name) {
  if (!token || !name || name.includes(' ')) return null;
  if (token === name) return 'exact';
  if (collapseRepeats(token) === collapseRepeats(name)
    && token.length > name.length) return 'elongated';
  // Ordinary words are never typos/fragments of a name.
  if (COMMON_WORDS.has(token)) return null;
  if (token.length >= 3 && name.length > token.length
    && name.startsWith(token)) return 'fragment';
  // Adjacent transposition ("cahs", "jarivs") is one typo, not two.
  if (token.length === name.length && token.length >= 3) {
    const diff = [...token].map((c, i) => (c === name[i] ? -1 : i)).filter((i) => i >= 0);
    if (diff.length === 2 && diff[1] === diff[0] + 1
      && token[diff[0]] === name[diff[1]] && token[diff[1]] === name[diff[0]]) {
      return 'typo';
    }
  }
  if (name.length >= 3 && token.length >= 3
    && Math.abs(token.length - name.length) <= 1
    && editDistance(token, name) <= 1) return 'typo';
  return null;
}

// Find every bot-name mention (exact, elongated, typo, fragment, or
// multi-word phrase). Returns [{ name, matched, index, kind, fuzzy }]
// where index is the token position. Money-noun uses of a name
// ("need cash", "cash app") are excluded.
export function matchBotNames(text, botNames) {
  const names = nameList(botNames);
  if (!names.length) return [];
  const tokens = tokenizeWords(text).map((t) => t.replace(/'/g, ''));
  const matches = [];
  for (const name of names) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length > 1) {
      for (let i = 0; i + parts.length <= tokens.length; i++) {
        if (parts.every((p, j) => tokens[i + j] === p)) {
          matches.push({ name, matched: name, index: i, kind: 'exact', fuzzy: false });
        }
      }
      continue;
    }
    tokens.forEach((token, index) => {
      const kind = tokenNameKind(token, name);
      if (!kind) return;
      if (kind === 'exact' && NOUN_NAMES.has(name)) {
        const before = tokens[index - 1];
        const after = tokens[index + 1];
        if (NOUN_BEFORE.has(before) || NOUN_AFTER.has(after)) return;
      }
      matches.push({ name, matched: token, index, kind, fuzzy: kind !== 'exact' });
    });
  }
  return matches.sort((a, b) => a.index - b.index);
}

export const matchBotName = (text, botNames) =>
  matchBotNames(text, botNames)[0] ?? null;

// --- third person about the bot ----------------------------------------
// "Can cash die", "cash is actually funny", "cash never replies",
// "who is cash" — nobody is talking TO the bot, they are talking
// ABOUT it, in a channel it is sitting in. That is directed-ish:
// the bot answers about itself ("nah im forever") instead of
// staying silent or treating its own name as a topic.

const SECOND_PERSON = new Set(['you', 'u', 'your', 'ur', 'youre', 'yours',
  'yourself', 'ya']);
const GREETING_WORDS = new Set(['yo', 'hey', 'hi', 'hello', 'sup', 'wsg',
  'wsp', 'ayo', 'hiya', 'howdy']);
const THIRD_VERBS = new Set(['is', 'was', 'are', 'were', 'never', 'always',
  'said', 'says', 'thinks', 'thought', 'looks', 'seems', 'got', 'gets',
  'does', 'did', 'do', 'can', 'could', 'will', 'would', 'should', 'died',
  'dies', 'die', 'talks', 'talking', 'replies', 'replying', 'ignores',
  'ignoring', 'hates', 'loves', 'likes', 'knows', 'wants', 'needs',
  'has', 'had', 'aint', 'isnt', 'wasnt', 'dont', 'doesnt', 'cant',
  'wont', 'fell', 'sucks', 'stinks', 'exists', 'real', 'back', 'gone',
  'here', 'online', 'offline', 'asleep', 'awake', 'alive', 'dead',
  'funny', 'dumb', 'stupid', 'trash', 'annoying', 'goated', 'valid',
  'cooked', 'chopped', 'washed', 'mid', 'lame', 'weak', 'ugly']);
const MODALS = new Set(['can', 'could', 'will', 'would', 'should', 'does',
  'did', 'is', 'was', 'are', 'has', 'do']);
const COMPLIMENT_WORDS = new Set(['funny', 'goated', 'valid', 'real',
  'cool', 'smart', 'best', 'favorite', 'favourite', 'king', 'queen',
  'legend', 'goat', 'him', 'her', 'cute', 'handsome', 'pretty',
  'amazing', 'great', 'good', 'nice', 'sweet', 'talented', 'funniest']);
const MORTALITY = /\b(die|died|dies|dead|kill|killed|killing|delete|deleted|ban|banned|gone forever|shut down|turn off|unplug)\b/;

const tokensOf = (text) => tokenizeWords(expandAbbreviations(text))
  .map((t) => t.replace(/'/g, ''));

// Is the name mention a vocative (talking TO it: "yo cash",
// "dttm cash", "cash shut up", "cash what do you think") rather
// than a subject (talking ABOUT it: "cash is dumb")?
function isVocative(tokens, match) {
  const before = tokens[match.index - 1];
  const after = tokens[match.index + match.name.split(/\s+/).length];
  const atStart = match.index === 0
    || (match.index === 1 && GREETING_WORDS.has(tokens[0]));
  if (before && GREETING_WORDS.has(before)) return true;
  if (atStart) {
    if (!after) return true; // just the name — a summons
    // Name-first + third-person verb = subject, not address.
    // ("cash is dumb" / "cash never replies" / "cash die" is a
    // command at it, handled by the caller as mortality.)
    return !THIRD_VERBS.has(after) || after === 'die';
  }
  // Name last: vocative when what precedes talks to someone
  // ("shut up cash", "dttm cash", "thanks cash", "u good cash").
  // Name last after a statement verb is an object ("i hate cash"
  // is about it — still directed-ish, classified third-person).
  if (!after) {
    return ['up', 'me', 'thanks', 'thank', 'please', 'pls', 'good',
      'bro', 'yo', 'hey', 'hi', 'hello', 'now', 'fr', 'ong'].includes(before)
      || SECOND_PERSON.has(before)
      || GREETING_WORDS.has(before);
  }
  // Name mid-sentence followed by second person / command = address.
  return SECOND_PERSON.has(after)
    || ['shut', 'stop', 'look', 'listen', 'answer', 'talk', 'say'].includes(after);
}

// classifyThirdPersonAboutBot(text, { botNames }) — botNames may
// also be passed as a bare array/string second argument.
// Returns null when the bot is not being talked about in third
// person (including direct vocative address), else:
// { aboutBot: true, kind, directedish: true, score, signals,
//   name, matchedName, fuzzy, replyHint }
// kind: 'mortality'|'insult'|'compliment'|'identity'|'behavior'|
//       'question'|'statement'
export function classifyThirdPersonAboutBot(text, opts = {}) {
  const botNames = Array.isArray(opts) || typeof opts === 'string'
    ? opts : (opts.botNames ?? opts.names ?? []);
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const expanded = expandAbbreviations(raw);
  const tokens = tokensOf(raw);
  const matches = matchBotNames(expanded, botNames);
  if (!matches.length) return null;
  const match = matches[0];
  const secondPerson = tokens.some((t) => SECOND_PERSON.has(t));
  // "cash ur dumb" / "yo cash" is direct address, not third person.
  if (isVocative(tokens, match)) return null;
  if (secondPerson && match.index === 0) return null;

  const bare = tokens.join(' ');
  const after = tokens[match.index + match.name.split(/\s+/).length];
  const before = tokens[match.index - 1];
  const subjectShape = THIRD_VERBS.has(after)
    || MODALS.has(before)                    // "can cash die"
    || ['about', 'of', 'is', 'was', 'hate', 'love', 'like', 'miss',
      'remember', 'know', 'see', 'saw'].includes(before)
    || match.index === 0;
  if (!subjectShape && !secondPerson) {
    // A bare name mention mid-statement ("ranked with cash later")
    // is still about the bot, just weaker.
    if (!['with', 'and', 'or'].includes(before)) return null;
  }

  let kind = 'statement';
  let replyHint = null;
  const signals = ['third-person-about-bot'];
  if (match.fuzzy) signals.push(`name-${match.kind}`);
  if (/\b(who|what) (is|are|was)\b/.test(bare) || /\bwhy is\b.*\bhere\b/.test(bare)) {
    kind = 'identity';
    signals.push('identity-question');
  } else if (MORTALITY.test(bare)) {
    kind = 'mortality';
    replyHint = 'nah im forever';
    signals.push('bot-mortality');
  } else if (tokens.some((t) => isInsultWord(t))
    || /\b(never replies|ignores (me|us|everyone)|so annoying|hate (him|her|them))\b/.test(bare)
    || (before === 'hate')) {
    kind = 'insult';
    replyHint = 'im right here';
    signals.push('third-person-insult');
  } else if (tokens.some((t) => COMPLIMENT_WORDS.has(t))
    || before === 'love' || before === 'like') {
    kind = 'compliment';
    replyHint = 'i know';
    signals.push('third-person-compliment');
  } else if (/\b(never|always|replies|ignores|talking|talks|said|says|doing|online|offline|asleep|awake|back|gone|here)\b/.test(bare)) {
    kind = 'behavior';
    signals.push('bot-behavior');
  } else if (/\?\s*$/.test(raw)
    || /^(who|what|why|how|when|where|can|could|will|would|does|did|is|are)\b/.test(bare)) {
    kind = 'question';
    signals.push('third-person-question');
  }
  return {
    aboutBot: true,
    kind,
    directedish: true,
    score: match.fuzzy ? 0.62 : 0.72,
    signals,
    name: match.name,
    matchedName: match.matched,
    fuzzy: match.fuzzy,
    replyHint
  };
}

// --- the scorer ---------------------------------------------------------
// directedScore({
//   text,                 // string, or string[] = burst parts
//   messages,             // alternative: raw message objects; the
//                         // last burst (or authorId's) is scored
//   botNames,             // string | string[] — label, display name,
//                         // aliases, wake names
//   recentBotSpokeAt,     // epoch ms this bot last spoke (or null)
//   botSpokeAgoMs,        // ...or how long ago, if that's what you have
//   lastPartner,          // true | userId | { userId|id, at } — the
//                         // human this bot was just talking with
//   authorId,             // who sent this (for lastPartner matching)
//   channelActive,        // bool | number (other humans/messages) |
//                         // { active, otherHumans }
//   authorHistory,        // { interactions, directedCount,
//                         //   relationship } | array of past texts
//   humanNames,           // other humans present — vocative = not us
//   replyToBot, mentionedBot,
//   now
// }) -> { directed, score, signals, mergedText, intentHint,
//         expandedText, abbreviations, burstCount, nameMatch,
//         thirdPerson, replyHint }
// score is 0..1; directed = score >= DIRECTED_THRESHOLD (0.5).
// mergedText/expandedText are safe to feed downstream (see header).

const DISMISSAL_STRONG = /\b(don't talk to me|do not talk to me|dont talk to me|stop talking to me|leave me alone|go away|shut the fuck up|shut your bitch ass up)\b/;
const DISMISSAL_WEAK = /\b(i don't care|i dont care|idc|whatever|nobody asked|who asked|didn't ask|didnt ask)\b/;
const CLAPBACK_PHRASE = /^(shut up|shutup|shush|shut it|sunup)\b|\b(shut up|shut ur .* up|shut your .* up|fuck you|fuck u|fuck off|hate you|hate u|nobody likes (u|you))\b/;
const IMPERATIVE = /^(talk|speak|say something|answer( me)?|look|listen|stop|wait|come here|say it|do it|try it|rate me|roast me|help me)\b/;
const CONTINUATION = /^(yeah|yea|yes|yep|nah|no|nope|wait|actually|and|but|also|so|then|ok|okay|aight|bet|fr|ong|really|what about|how about|wym|huh)\b/;
const ROOM_ADDRESS = /^(chat|guys|everyone|everybody|yall|y'all|anyone|anybody|someone|somebody|gang|fam)\b|\b(what do yall|what do you all|anyone know|anybody know|does anyone|does anybody|can someone|can somebody)\b/;
const COMPLIMENT_PHRASE = /\b(ur|youre|you are|u are) (so |actually |really )?(funny|goated|valid|cool|smart|cute|real|the best|my favorite|my favourite)\b|\b(best bot|favorite bot|favourite bot|love (u|you)|ily|fw (u|you)|fuck with (u|you))\b/;
const THANKS = /^(thanks|thank you|ty|tysm|thx|appreciate (it|u|you))\b|\b(thanks|thank you)\b.*$/;
const APOLOGY = /^(sorry|my bad|mb|sry)\b/;

function partnerInfo(lastPartner, authorId, now) {
  if (!lastPartner) return { isPartner: false, ageMs: null };
  if (lastPartner === true) return { isPartner: true, ageMs: null };
  if (typeof lastPartner === 'string' || typeof lastPartner === 'number') {
    return {
      isPartner: authorId == null || String(lastPartner) === String(authorId),
      ageMs: null
    };
  }
  const id = lastPartner.userId ?? lastPartner.id ?? lastPartner.authorId;
  const at = Number(lastPartner.at ?? lastPartner.lastAt ?? lastPartner.since);
  return {
    isPartner: id == null || authorId == null || String(id) === String(authorId),
    ageMs: Number.isFinite(at) && at > 0 ? Math.max(0, now - at) : null
  };
}

function channelInfo(channelActive) {
  if (!channelActive) return { active: false, busy: false, otherHumans: 0 };
  if (channelActive === true) return { active: true, busy: false, otherHumans: 1 };
  if (typeof channelActive === 'number') {
    return { active: channelActive > 0, busy: channelActive >= 3, otherHumans: channelActive };
  }
  const otherHumans = Number(channelActive.otherHumans
    ?? channelActive.humans ?? channelActive.messages ?? 0) || 0;
  return {
    active: channelActive.active !== false && (channelActive.active === true || otherHumans > 0),
    busy: otherHumans >= 3 || channelActive.busy === true,
    otherHumans
  };
}

function historyBoost(authorHistory) {
  if (!authorHistory) return 0;
  if (Array.isArray(authorHistory)) {
    return Math.min(0.08, authorHistory.length * 0.01);
  }
  const directed = Number(authorHistory.directedCount
    ?? authorHistory.directed ?? 0) || 0;
  const interactions = Number(authorHistory.interactions ?? 0) || 0;
  let boost = Math.min(0.08, directed * 0.01 + interactions * 0.001);
  if (['fan', 'favorite', 'hater'].includes(authorHistory.relationship)) {
    boost += 0.02; // known quantities talk to the bot on purpose
  }
  return Math.min(0.1, boost);
}

export function directedScore(input = {}) {
  const {
    botNames = [], recentBotSpokeAt = null, botSpokeAgoMs = null,
    lastPartner = null, authorId = null, channelActive = false,
    authorHistory = null, humanNames = [], replyToBot = false,
    mentionedBot = false, now = Date.now()
  } = input;

  // Resolve the text: explicit burst parts, raw messages, or a string.
  let rawText = '';
  let burstCount = 1;
  if (Array.isArray(input.messages) && input.messages.length) {
    const bursts = mergeBursts(input.messages, input.burstOpts);
    const mine = authorId != null
      ? [...bursts].reverse().find((b) => b.authorId === String(authorId))
      : null;
    const burst = mine ?? bursts[bursts.length - 1];
    rawText = burst?.mergedText ?? '';
    burstCount = burst?.count ?? 1;
  } else if (Array.isArray(input.text)) {
    const bursts = mergeBursts(input.text.map((t) => ({
      authorId: authorId ?? 'author', text: t
    })), input.burstOpts);
    rawText = bursts[bursts.length - 1]?.mergedText ?? '';
    burstCount = bursts[bursts.length - 1]?.count ?? 1;
  } else {
    rawText = String(input.text ?? '');
  }

  const mergedText = safeMergedText(rawText);
  const expandedText = safeMergedText(expandAbbreviations(rawText));
  const abbreviations = abbreviationsIn(rawText);
  const tokens = tokensOf(rawText);
  const bare = tokens.join(' ');
  const signals = [];
  let score = 0;
  const add = (points, signal) => {
    score += points;
    if (signal && !signals.includes(signal)) signals.push(signal);
  };

  if (!mergedText) {
    return {
      directed: false, score: 0, signals: ['empty'], mergedText,
      intentHint: 'unknown', expandedText, abbreviations,
      burstCount, nameMatch: null, thirdPerson: null, replyHint: null
    };
  }
  if (burstCount > 1) add(0.05, 'burst');
  for (const abbr of abbreviations) signals.push(`abbrev:${abbr}`);

  // Self-harm: never banter, never repeat. Directed at the room/bot
  // for the support path regardless of name/recent signals.
  const selfHarm = abbreviations.includes('kms')
    || /\b(kill myself|killing myself|end it all|want to die|wanna die)\b/.test(bare);
  const hostile = abbreviations.includes('kys')
    || /\bkill yourself\b/.test(String(rawText).toLowerCase());
  if (hostile) signals.push('hostile-insult', 'never-repeat');
  if (selfHarm) signals.push('self-harm', 'never-repeat');

  // Name: vocative (to the bot) vs third person (about the bot).
  const nameMatches = matchBotNames(expandAbbreviations(rawText), botNames);
  const nameMatch = nameMatches[0] ?? null;
  const thirdPerson = classifyThirdPersonAboutBot(rawText, { botNames });
  const vocative = Boolean(nameMatch) && !thirdPerson
    && isVocative(tokens, nameMatch);
  if (nameMatch) {
    if (nameMatch.fuzzy) signals.push(`name-${nameMatch.kind}`);
    if (vocative) add(nameMatch.fuzzy ? 0.7 : 0.78, 'name-vocative');
    else if (thirdPerson) {
      add(thirdPerson.score, 'third-person-about-bot');
      for (const s of thirdPerson.signals) {
        if (!signals.includes(s)) signals.push(s);
      }
    } else add(0.35, 'name-mention');
  }
  if (replyToBot) add(0.9, 'reply-to-bot');
  if (mentionedBot) add(0.9, 'mention');

  // Recency + partner: the conversation the bot is already in.
  let botAgoMs = null;
  if (botSpokeAgoMs != null && Number.isFinite(Number(botSpokeAgoMs))) {
    botAgoMs = Math.max(0, Number(botSpokeAgoMs));
  } else if (recentBotSpokeAt != null) {
    const at = Number(recentBotSpokeAt);
    if (Number.isFinite(at) && at > 0) botAgoMs = Math.max(0, now - at);
  }
  const partner = partnerInfo(lastPartner, authorId, now);
  const recent = botAgoMs != null && botAgoMs <= 10 * 60_000;
  if (botAgoMs != null) {
    if (botAgoMs <= 30_000) add(0.35, 'bot-just-spoke');
    else if (botAgoMs <= 90_000) add(0.28, 'bot-recently-spoke');
    else if (botAgoMs <= 3 * 60_000) add(0.18, 'bot-recently-spoke');
    else if (botAgoMs <= 10 * 60_000) add(0.08, 'bot-spoke-earlier');
  }
  if (partner.isPartner) {
    const fresh = partner.ageMs == null || partner.ageMs <= 10 * 60_000;
    if (fresh) add(recent ? 0.3 : 0.2, 'last-partner');
  }
  const inConversation = recent || partner.isPartner;

  const channel = channelInfo(channelActive);
  const secondPerson = tokens.some((t) => SECOND_PERSON.has(t));
  const question = /\?\s*$/.test(rawText.trim())
    || /^(who|what|why|how|when|where|which|is|are|do|does|did|can|could|will|would|should|am)\b/.test(bare);
  const greeting = GREETING_WORDS.has(tokens[0])
    || (tokens.length <= 4 && tokens.some((t) => GREETING_WORDS.has(t)))
    || /^(whats good|whats up|good morning|good night|gm|gn)\b/.test(bare);
  const roomAddressed = ROOM_ADDRESS.test(bare);
  const otherHuman = nameList(humanNames).some((human) => {
    const humanTokens = human.split(/\s+/);
    const idx = tokens.findIndex((t, i) =>
      humanTokens.every((p, j) => tokens[i + j] === p));
    if (idx < 0) return false;
    // Vocative human: name first, after a greeting, or name last
    // after a command/question — the message is for them.
    return idx === 0 || GREETING_WORDS.has(tokens[idx - 1])
      || idx + humanTokens.length === tokens.length;
  });

  // Meaning-first phrases: these are aimed at an interlocutor even
  // with no name attached ("Shut" + "Up" merged, "dttm", "ur trash").
  const dismissalStrong = DISMISSAL_STRONG.test(bare)
    || abbreviations.includes('dttm') || abbreviations.includes('stfu')
    || abbreviations.includes('sybau');
  const dismissalWeak = DISMISSAL_WEAK.test(bare) || abbreviations.includes('idc');
  const clapback = CLAPBACK_PHRASE.test(bare) || hostile;
  const insultDirected = secondPerson && tokens.some((t) => isInsultWord(t));
  const compliment = COMPLIMENT_PHRASE.test(bare)
    || (secondPerson && tokens.some((t) => COMPLIMENT_WORDS.has(t)
      && !['good', 'nice', 'great', 'real'].includes(t)));
  const identity = /\b(who|what) (is|are) (you|u|this|that)\b/.test(bare)
    || /\bare (you|u) (a |an )?(bot|ai|real|human|robot)\b/.test(bare)
    || thirdPerson?.kind === 'identity';

  if (dismissalStrong) add(0.55, 'dismissal');
  else if (dismissalWeak) add(inConversation ? 0.3 : 0.18, 'dismissal-weak');
  if (clapback && !dismissalStrong) add(0.55, 'clapback-phrase');
  if (insultDirected && !clapback) add(0.35, 'directed-insult');
  if (compliment) add(0.15, 'compliment');
  if (IMPERATIVE.test(bare) && !clapback && !dismissalStrong) {
    add(inConversation || vocative ? 0.3 : 0.2, 'imperative');
  }
  if (secondPerson) add(0.3, 'second-person');
  if (question) {
    add(0.2, 'question');
    // A question into the room right after the bot answered is for
    // the bot ("is jan ugly" after "yo") — the synergy is the point.
    if (recent && !roomAddressed && !otherHuman) add(0.18, 'question-after-bot');
  }
  if (greeting) add(vocative || inConversation ? 0.12 : 0.04, 'greeting');
  if (THANKS.test(bare) || APOLOGY.test(bare)) {
    add(inConversation || vocative ? 0.25 : 0.08,
      THANKS.test(bare) ? 'thanks' : 'apology');
  }
  if (CONTINUATION.test(bare) && inConversation && tokens.length <= 8) {
    add(0.18, 'continuation');
  }
  // Pronoun about the bot right after it spoke: "he never replies".
  if (!nameMatch && inConversation
    && /^(he|she|they|him|her|them)\b/.test(bare)
    && /\b(never|always|replies|ignores|said|says|talking|dumb|funny|trash)\b/.test(bare)) {
    add(0.25, 'pronoun-about-bot');
  }
  // Talking about the bot by name in an active channel counts —
  // the bot is present and being discussed, it can answer.
  if (thirdPerson && channel.active) add(0.08, 'active-channel');

  const boost = historyBoost(authorHistory);
  if (boost > 0 && (inConversation || nameMatch || secondPerson)) {
    add(boost, 'known-author');
  }

  // Counter-signals: explicitly for the room or another human.
  if (roomAddressed && !vocative && !replyToBot && !mentionedBot) {
    add(-0.45, 'room-addressed');
  }
  if (otherHuman && !vocative && !replyToBot && !mentionedBot) {
    add(-0.6, 'other-human-vocative');
  }
  if (channel.busy && !nameMatch && !inConversation && !replyToBot) {
    add(-0.12, 'busy-channel');
  }
  if (containsSlur(rawText)) signals.push('slur-present');

  score = Math.max(0, Math.min(1, Math.round(score * 100) / 100));
  const directed = selfHarm ? true : score >= DIRECTED_THRESHOLD;

  let intentHint = 'unknown';
  let replyHint = thirdPerson?.replyHint ?? null;
  if (selfHarm) intentHint = 'support';
  else if (hostile) { intentHint = 'clapback'; replyHint = 'nah im good'; }
  else if (dismissalStrong || dismissalWeak) intentHint = 'dismissal';
  else if (clapback || insultDirected) intentHint = 'clapback';
  else if (thirdPerson || signals.includes('pronoun-about-bot')) {
    intentHint = 'third-person-about-bot';
  }
  else if (identity) intentHint = 'identity-question';
  else if ((greeting || (vocative && tokens.length <= 2))
    && !(roomAddressed && !directed)) intentHint = 'greeting';
  else if (compliment) intentHint = 'compliment';
  else if (question && !(roomAddressed && !directed)) intentHint = 'question';
  else if (directed && CONTINUATION.test(bare)) intentHint = 'follow-up';
  else if (!directed && (roomAddressed || otherHuman)) intentHint = 'room-talk';
  else if (!directed) intentHint = tokens.length ? 'statement' : 'unknown';
  else if (question) intentHint = 'question';
  // "cash die" — direct command, same answer as the third-person read.
  if (!replyHint && nameMatch && MORTALITY.test(bare)
    && /\b(die|dead|delete|kill)\b/.test(bare) && !selfHarm && !hostile) {
    replyHint = 'nah im forever';
    if (intentHint === 'unknown' || intentHint === 'statement') {
      intentHint = 'clapback';
    }
  }

  return {
    directed, score, signals, mergedText, intentHint,
    expandedText, abbreviations, burstCount,
    nameMatch, thirdPerson, replyHint
  };
}
