// Reasoning + quality gate — pure, no I/O, no AI, no env.
//
// The live failure this kills, verbatim shape:
//   Pretz: "do you understand what we're talking about"
//   Zo:    "yeah i understand"            <- claimed, did not
//   Pretz: "put me on Gone Quiet"
//   Zo:    "put me on Gone Quiet"         <- echoed the request
// Zo never checked (a) whether it actually knew what the room was
// talking about, (b) whether "Gone Quiet" was a thing it knew, or
// (c) whether its candidate reply added anything at all.
//
// Three exports for the send path:
//   reasonTurn(input)            -> structured read of the turn:
//     what is happening, who said it, who it is for, what came
//     before, the intention + type, references, concepts the bot
//     does NOT know, an honest comprehension verdict, the social
//     read (sarcasm/banter/teasing/subtle insult/serious-vs-
//     joking), whether to respond at all, and a seeded natural
//     clarification line for when it does not know.
//   qualityGate(candidate, ctx)  -> anti-echo / anti-pretend /
//     anti-circling / anti-generic verdict on a candidate reply:
//     { ok, problems, score, action: 'send'|'regenerate'|'silence' }.
//   evaluateSelf(candidate, reasoning) -> the 7-question self-
//     awareness checklist, each check pass/fail with a detail.
//
// Reuse, no cycles: intent.js (classifyIntent / sarcasmRead /
// responseNecessity) imports only safety.js; thread-state.js
// (replySimilarity) imports converse/reference. Neither imports
// this module, so reasoning sits safely on top of both.

import {
  classifyIntent, responseNecessity, sarcasmRead
} from './intent.js';
import { replySimilarity } from './thread-state.js';
import { tokenizeWords } from './safety.js';

export const REASONING_TYPES = Object.freeze([
  'question', 'command', 'joke', 'insult', 'clarification',
  'continuation', 'role-request', 'comprehension-check',
  'greeting', 'farewell', 'compliment', 'venting', 'argument',
  'topic-change', 'statement'
]);

export const QUALITY_PROBLEM_CODES = Object.freeze([
  'empty', 'echo', 'paraphrase-no-value', 'pretend-understanding',
  'empty-ack', 'not-addressing', 'false-action-claim',
  'unknown-concept-claim', 'circling', 'generic', 'literal-sarcasm',
  'tone-mismatch', 'should-not-respond', 'internal-separator',
  'unverified-action-claim'
]);

// ----------------------------------------------------------------
// Small normalizers — every input field is duck-typed, because the
// callers (chat/engine/panel) hold these in different shapes.
// ----------------------------------------------------------------

const nameOf = (value) => {
  if (value == null || typeof value === 'boolean') return null;
  if (typeof value === 'string') return value.trim() || null;
  return value.name ?? value.displayName ?? value.label
    ?? value.username ?? value.text ?? null;
};

const textOf = (value) => {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return String(value.text ?? value.content ?? value.preview ?? '');
};

const asArray = (value) => value == null ? []
  : Array.isArray(value) ? value : [value];

// Normalized phrase for matching: lowercase, apostrophes gone,
// punctuation to spaces. "Gone Quiet" -> "gone quiet".
export const normalizePhrase = (value) => tokenizeWords(textOf(value))
  .map((t) => t.replace(/'/g, '')).join(' ');

const bareOf = (text) => normalizePhrase(text);

const STOPWORDS = new Set(('the a an and or but is are was were be been '
  + 'to of in on for with that this it i you u me my your ur we they '
  + 'he she do does did can could will would should if so as at by '
  + 'from not no yes yeah nah just like about what why how when who '
  + 'there here have has had get got one really very im youre dont '
  + 'cant wont thats whats lets').split(' '));

const contentTokens = (text) => [...new Set(
  tokenizeWords(text).map((t) => t.replace(/'/g, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t)))];

// Token similarity between two lines: Jaccard + containment over
// content tokens, plus the shared set. Containment is the echo
// signal Jaccard misses on short lines ("put me on Gone Quiet"
// echoed back shares 2/2 content tokens even though the lines are
// short); replySimilarity alone requires >=5 tokens before it
// counts containment, so the gate computes its own and reports
// thread-state's number alongside.
export function similarityMetrics(a, b) {
  const setA = new Set(contentTokens(textOf(a)));
  const setB = new Set(contentTokens(textOf(b)));
  const shared = [...setA].filter((t) => setB.has(t));
  if (!setA.size || !setB.size) {
    const same = bareOf(textOf(a)) !== ''
      && bareOf(textOf(a)) === bareOf(textOf(b));
    return {
      jaccard: same ? 1 : 0, containment: same ? 1 : 0,
      shared, similarity: same ? 1 : 0
    };
  }
  const jaccard = shared.length / (setA.size + setB.size - shared.length);
  const containment = shared.length / Math.min(setA.size, setB.size);
  return {
    jaccard, containment, shared,
    similarity: Math.max(jaccard, containment)
  };
}

const containsPhrase = (haystackNorm, phraseNorm) => Boolean(
  phraseNorm && (` ${haystackNorm} `).includes(` ${phraseNorm} `));

// Deterministic seed -> index, so the same turn picks the same
// clarification variant every time (reproducible in tests/logs)
// while different seeds rotate through the variants.
function seededIndex(seed, length) {
  const s = String(seed ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return length ? hash % length : 0;
}

function normalizeLines(recentLines, thread) {
  const raw = asArray(recentLines);
  const lines = raw.map((line) => {
    if (typeof line === 'string') {
      return { speaker: null, text: line, bot: false };
    }
    return {
      speaker: nameOf(line?.speaker ?? line?.author ?? line?.name
        ?? line?.displayName ?? line?.username),
      text: textOf(line),
      bot: Boolean(line?.bot ?? line?.isBot ?? line?.fromBot)
    };
  }).filter((line) => line.text.trim());
  if (!lines.length && thread?.botLastText) {
    lines.push({ speaker: null, text: thread.botLastText, bot: true });
  }
  return lines;
}

// ----------------------------------------------------------------
// Unknown-concept extraction.
//
// A capitalized / proper-noun phrase the bot has no record of is
// exactly the thing it must not bluff about. A phrase counts as
// KNOWN when it matches (phrase-boundary) any of: knownConcepts,
// the guild role list, entities (input or thread), participants /
// speaker / addressed bot, the thread topic stack, or text that
// already appeared in recent lines — if the room already said
// "Gone Quiet" three lines ago, it is context, not a mystery.
// ----------------------------------------------------------------

const COMMON_CAP_WORDS = new Set([
  'i', 'discord', 'internet', 'english', 'monday', 'tuesday',
  'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december',
  'good', 'morning', 'afternoon', 'evening', 'night', 'hello',
  'hey', 'yo', 'thanks', 'thank', 'please', 'sorry', 'yeah', 'nah',
  'ok', 'okay', 'lol', 'lmao', 'wtf', 'idk', 'dm', 'vc', 'ai', 'fr'
]);
const CAP_CONNECTORS = new Set(['of', 'the', 'and', 'de', 'la']);

const isCapitalizedToken = (tok) => /^[A-Z][a-z]/.test(tok)
  || (/^[A-Z]{2,}$/.test(tok) && !COMMON_CAP_WORDS.has(tok.toLowerCase()));

// Capitalized phrases in the raw text, original casing preserved.
// A single capitalized word opening a sentence is just grammar
// ("Ranked is rigged") and is skipped; a multi-word capitalized
// phrase is a proper noun wherever it sits ("Gone Quiet is...").
function capitalizedPhrases(text) {
  const raw = String(text ?? '');
  const tokens = [...raw.matchAll(/[A-Za-z][A-Za-z0-9'’-]*/g)]
    .map((m) => ({ tok: m[0], index: m.index }));
  const phrases = [];
  let i = 0;
  while (i < tokens.length) {
    if (!isCapitalizedToken(tokens[i].tok)) { i++; continue; }
    const group = [tokens[i]];
    let j = i + 1;
    while (j < tokens.length) {
      const prev = tokens[j - 1];
      const cur = tokens[j];
      const gap = raw.slice(prev.index + prev.tok.length, cur.index);
      if (!/^\s+$/.test(gap)) break; // punctuation breaks the phrase
      if (isCapitalizedToken(cur.tok)) { group.push(cur); j++; continue; }
      // "League of Legends": lowercase connector between two caps.
      if (CAP_CONNECTORS.has(cur.tok.toLowerCase())
        && tokens[j + 1] && isCapitalizedToken(tokens[j + 1].tok)) {
        group.push(cur, tokens[j + 1]);
        j += 2;
        continue;
      }
      break;
    }
    i = j;
    // Drop leading articles/common openers riding along ("The Gone
    // Quiet" -> "Gone Quiet", "Good Morning" -> nothing).
    while (group.length
      && COMMON_CAP_WORDS.has(group[0].tok.toLowerCase())) group.shift();
    while (group.length
      && COMMON_CAP_WORDS.has(group[group.length - 1].tok.toLowerCase())) {
      group.pop();
    }
    if (!group.length) continue;
    const atSentenceStart = /(^|[.!?]\s*)$/
      .test(raw.slice(0, group[0].index));
    if (group.length === 1 && atSentenceStart) continue;
    const phrase = group.map((g) => g.tok.replace(/['’]s$/i, ''))
      .join(' ');
    if (phrase.length >= 2) phrases.push(phrase);
  }
  return phrases;
}

function quotedPhrases(text) {
  return [...String(text ?? '').matchAll(/["“]([^"”]{2,40})["”]/g)]
    .map((m) => m[1].trim()).filter(Boolean);
}

// ----------------------------------------------------------------
// Role requests: "put me on Gone Quiet" is an action request with
// a target, never a topic and never something to echo. The target
// is captured with its original casing; whether it is a real role
// is decided against the role list, not assumed.
// ----------------------------------------------------------------

const ROLE_SLANG_TARGETS = new Set([
  'game', 'blast', 'hold', 'mute', 'deafen', 'something', 'that',
  'this', 'it', 'there', 'here'
]);
const ROLE_WORD_TARGETS = new Set([
  'mod', 'moderator', 'admin', 'vip', 'member', 'staff', 'owner',
  'helper', 'muted', 'verified', 'og', 'booster'
]);

function cleanRoleTarget(rawTarget) {
  return String(rawTarget ?? '')
    .replace(/["“”]/g, '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/\s+(role|please|pls|tho|though|bro|fr|rn)$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

function parseRoleRequest(text, rolesNorm) {
  const raw = String(text ?? '').trim();
  const patterns = [
    { action: 'grant', re: /\b(?:put|add|assign|move)\s+(me|him|her|them|us)\s+(?:on|in|to|into)\s+(?:the\s+)?(.+?)[.!?]*$/i },
    { action: 'remove', re: /\b(?:take|remove)\s+(me|him|her|them|us)\s+(?:off|from)\s+(?:the\s+)?(.+?)[.!?]*$/i },
    { action: 'grant', re: /\b(?:give|grant|assign)\s+(me|him|her|them|us)\s+(?:the\s+)?(.+?)[.!?]*$/i, needsSignal: true },
    { action: 'grant', re: /\bcan\s+i\s+(?:get|have)\s+(?:the\s+)?(.+?)[.!?]*$/i, self: true, needsSignal: true },
    { action: 'grant', re: /\bi\s+want\s+(?:the\s+)?(.+?)\s+role\b/i, self: true },
    { action: 'grant', re: /\b(?:add|remove)\s+(?:the\s+)?(.+?)\s+role\s+(?:to|from)\s+(me|him|her|them)\b/i, swapped: true }
  ];
  for (const pattern of patterns) {
    const m = raw.match(pattern.re);
    if (!m) continue;
    const targetRaw = pattern.swapped ? m[1] : (pattern.self ? m[1] : m[2]);
    const who = pattern.self ? 'me' : (pattern.swapped ? m[2] : m[1]);
    const target = cleanRoleTarget(targetRaw);
    const targetNorm = normalizePhrase(target);
    if (!target || !targetNorm) continue;
    if (ROLE_SLANG_TARGETS.has(targetNorm)) continue;
    if (targetNorm.startsWith('to ')) continue; // "put me on to X"
    if (target.split(/\s+/).length > 5) continue;
    const knownRole = rolesNorm.has(targetNorm);
    // "give me a second" / "can i get some water" are not role
    // requests: the give/get shapes need a role signal — the word
    // "role", a known role, a capitalized target, or a role word.
    if (pattern.needsSignal && !knownRole
      && !/\brole\b/i.test(raw)
      && !ROLE_WORD_TARGETS.has(targetNorm)
      && !/[A-Z]/.test(target)) continue;
    return {
      action: pattern.action,
      target: who === 'me' ? 'self' : 'other',
      who,
      role: target,
      roleNorm: targetNorm,
      knownRole
    };
  }
  return null;
}

// ----------------------------------------------------------------
// Turn-type reads that classifyIntent does not name directly.
// ----------------------------------------------------------------

const COMPREHENSION_CHECK_RE = new RegExp(
  '\\b(do|does|did) (you|u) (understand|get|follow)\\b'
  + '|\\b(do|does) (you|u) know what (we|i|they) '
  + '(are|re|were|was)? ?(talking|saying|mean)\\b'
  + '|\\b(you|u) (understand|following) (what|this|that|me|us)?\\b'
  + '|\\b(are|r) (you|u) following\\b'
  + '|\\bdoes (that|this) make sense( to (you|u))?\\b'
  + '|\\bmake sense to (you|u)\\b'
  + '|\\b(you|u) know what i mean\\s*\\?');

const CLARIFICATION_RE = new RegExp(
  '^(wym|huh|what|wait what|what do you mean|what u mean|'
  + 'what does that mean|meaning|clarify|explain that|which one|'
  + 'who|where|when)\\?*$'
  + '|\\b(what do you mean|what u mean|can you clarify|'
  + 'say that again|come again)\\b');

const COMMAND_RE = new RegExp(
  '^(send|show|tell|give|ping|mute|unmute|kick|ban|timeout|stop|'
  + 'start|play|skip|join|leave|open|close|check|look|read|write|'
  + 'make|do|say|repeat|translate|remind|set|turn|bring|fetch|'
  + 'find|get|put|add|remove|take)\\b'
  + '|\\b(can|could|will) (you|u) (send|show|tell|ping|mute|kick|'
  + 'ban|play|join|check|do|make|say|repeat|translate|remind)\\b');

const SUBTLE_INSULT_RE = new RegExp(
  '\\b(must be nice|good for you|bless your heart|no offense but|'
  + 'not to be rude but|interesting choice|you tried|at least you|'
  + 'for someone like you|surprisingly (good|smart|decent)|'
  + 'not bad for|wow ok|ok then|if you say so|whatever you say|'
  + 'sure jan|cool story)\\b');

const LAUGH_RE = /(lol|lmao|lmfao|haha|hehe|💀|😭|😂|\bjk\b|just kidding|joking|playin)/;

function typeForTurn(bare, classified, roleRequest, raw = '') {
  if (COMPREHENSION_CHECK_RE.test(bare)) {
    return { type: 'comprehension-check', confidence: 0.95 };
  }
  if (roleRequest) return { type: 'role-request', confidence: 0.93 };
  if (CLARIFICATION_RE.test(bare)
    || classified.intent === 'confusion') {
    return { type: 'clarification', confidence: 0.9 };
  }
  const intent = classified.intent;
  if (intent === 'insult' || intent === 'accusation') {
    return { type: 'insult', confidence: classified.confidence };
  }
  if (intent === 'joke' || intent === 'sarcasm'
    || intent === 'tease') {
    return { type: 'joke', confidence: classified.confidence };
  }
  if (['greeting', 'farewell', 'compliment'].includes(intent)) {
    return { type: intent, confidence: classified.confidence };
  }
  if (intent === 'venting' || intent === 'distress') {
    return { type: 'venting', confidence: classified.confidence };
  }
  if (COMMAND_RE.test(bare)
    && ['continue', 'question', 'factual'].includes(intent)) {
    return { type: 'command', confidence: 0.85 };
  }
  if (['factual', 'advice', 'question'].includes(intent)
    || classified.isQuestion
    || /\?\s*$/.test(raw)
    || /^(do|does|did|have|has|is|are|can|could|will|would|should) (you|u|we|they|he|she|it)\b/
      .test(bare)) {
    return { type: 'question', confidence: classified.confidence };
  }
  if (intent === 'continue') {
    // classifyIntent's low-confidence statement fallthrough is a
    // statement, not a continuation cue ("ranked is rigged").
    const statement = bare.split(' ').filter(Boolean).length >= 3
      && classified.signals?.some((s) =>
        s === 'casual-statement' || s === 'substantive-statement');
    return {
      type: statement ? 'statement' : 'continuation',
      confidence: classified.confidence
    };
  }
  if (['argument', 'topic-change'].includes(intent)) {
    return { type: intent, confidence: classified.confidence };
  }
  return { type: 'statement', confidence: classified.confidence };
}

// ----------------------------------------------------------------
// Clarification lines: natural, personality-neutral (no slang the
// caller has to strip, no persona baked in — the personality layer
// can re-voice it), seeded so a turn is reproducible.
// ----------------------------------------------------------------

const CLARIFICATION_VARIANTS = {
  unknownRole: [
    (x) => `wait, what's ${x}? i don't see a role by that name`,
    (x) => `what's ${x} exactly? it's not on the role list i have`,
    (x) => `hold on, is ${x} a role here? i don't have it listed`,
    (x) => `i don't know a role called ${x} — is that the exact name?`
  ],
  unknownConcept: [
    (x) => `wait, what's ${x}? i don't want to guess wrong`,
    (x) => `hold on — what's ${x}? not familiar with that one`,
    (x) => `what's ${x} exactly? don't think i've seen that before`,
    (x) => `i don't actually know what ${x} is, what is it?`
  ],
  comprehensionUnknown: [
    () => 'honestly, not fully — what are we talking about?',
    () => 'not really, i missed part of it. catch me up?',
    () => 'i am a bit lost on this one, what is the context?',
    () => 'no, i do not think i do — what are we talking about?'
  ],
  comprehensionPartial: [
    () => 'only partly. fill me in on what i missed?',
    () => 'i have the gist, not all of it — catch me up?',
    () => 'partly, but i missed some of it. what is the context?',
    () => 'some of it. what part am i missing?'
  ],
  generic: [
    () => 'wait, what do you mean exactly?',
    () => 'hold on, can you say that a different way?',
    () => 'not sure i follow — what do you mean?',
    () => 'which part do you mean?'
  ]
};

// clarificationLineFor(reasoningOrOpts, seed?)
// Accepts a reasonTurn result, or { unknownConcepts, roleRequest,
// type, comprehension } — anything carrying those fields. The seed
// defaults to the reasoning's own seed/text so repeat calls agree.
export function clarificationLineFor(source = {}, seed = null) {
  const unknown = asArray(source?.unknownConcepts).filter(Boolean);
  const roleRequest = source?.roleRequest ?? null;
  let kind = 'generic';
  let subject = unknown[0] ?? null;
  if (roleRequest && !roleRequest.knownRole && roleRequest.role) {
    kind = roleRequest.rolesProvided === false
      ? 'unknownConcept' : 'unknownRole';
    subject = roleRequest.role;
  } else if (unknown.length) {
    kind = 'unknownConcept';
  } else if (source?.type === 'comprehension-check'
    && source?.comprehension && !source.comprehension.known) {
    kind = source.comprehension.level === 'partial'
      ? 'comprehensionPartial' : 'comprehensionUnknown';
    subject = null;
  }
  const variants = CLARIFICATION_VARIANTS[kind];
  const effectiveSeed = seed ?? source?.seed ?? source?.text ?? kind;
  return variants[seededIndex(effectiveSeed, variants.length)](subject);
}

export function clarificationVariantsFor(source = {}) {
  const unknown = asArray(source?.unknownConcepts).filter(Boolean);
  const roleRequest = source?.roleRequest ?? null;
  let kind = 'generic';
  let subject = unknown[0] ?? null;
  if (roleRequest && !roleRequest.knownRole && roleRequest.role) {
    kind = roleRequest.rolesProvided === false
      ? 'unknownConcept' : 'unknownRole';
    subject = roleRequest.role;
  } else if (unknown.length) kind = 'unknownConcept';
  else if (source?.type === 'comprehension-check'
    && source?.comprehension && !source.comprehension.known) {
    kind = source.comprehension.level === 'partial'
      ? 'comprehensionPartial' : 'comprehensionUnknown';
    subject = null;
  } else if (source?.comprehension?.known) return [];
  return CLARIFICATION_VARIANTS[kind].map((make) => make(subject));
}

// ----------------------------------------------------------------
// reasonTurn
//
// input: {
//   text, speaker, addressedBot, recentLines, thread, topic,
//   knownConcepts, roles, participants,
//   // optional: entities, seed, addressedToBot, humanRate,
//   // humanTurnsSinceBot, familiarity
// }
// speaker/addressedBot/participants: name string or {name|label|
// displayName|username}. recentLines: strings or
// {speaker, text, bot}. roles/knownConcepts: strings or {name}.
// ----------------------------------------------------------------

export function reasonTurn(input = {}) {
  const text = textOf(input.text ?? input.message ?? '').trim();
  const bare = bareOf(text);
  const speaker = nameOf(input.speaker ?? input.author);
  const addressedBot = nameOf(input.addressedBot ?? input.bot
    ?? input.botName);
  const thread = input.thread ?? null;
  const topic = nameOf(input.topic) ?? thread?.topic
    ?? thread?.topicStack?.[thread.topicStack.length - 1] ?? null;
  const participants = asArray(input.participants).map(nameOf)
    .filter(Boolean);
  const rolesProvided = Array.isArray(input.roles);
  const roles = asArray(input.roles).map(nameOf).filter(Boolean);
  const rolesNorm = new Set(roles.map(normalizePhrase));
  const knownConcepts = asArray(input.knownConcepts)
    .map((c) => nameOf(c) ?? textOf(c)).filter(Boolean);
  const entities = [
    ...asArray(input.entities),
    ...asArray(thread?.entities)
  ].map((e) => nameOf(e) ?? textOf(e)).filter(Boolean);

  let lines = normalizeLines(input.recentLines ?? input.recent, thread);
  // Callers sometimes include the current message in recentLines;
  // it is not its own previous turn or its own context.
  if (lines.length && speaker
    && lines[lines.length - 1].speaker === speaker
    && bareOf(lines[lines.length - 1].text) === bare && bare) {
    lines = lines.slice(0, -1);
  }
  const previous = lines.length ? lines[lines.length - 1] : null;
  const recentBotLines = lines.filter((l) => l.bot).map((l) => l.text);
  const recentContextNorm = lines.map((l) => bareOf(l.text)).join(' | ');

  const names = [addressedBot, ...participants].filter(Boolean);
  const addressedToBot = input.addressedToBot
    ?? input.directedAtBot
    ?? (addressedBot ? speaker !== addressedBot : false);
  const intentContext = {
    thread, topic, names,
    previousText: previous?.text ?? null,
    lastBotText: recentBotLines[recentBotLines.length - 1] ?? null,
    directedAtBot: Boolean(addressedToBot),
    familiarity: input.familiarity ?? thread?.familiarity
  };
  const classified = classifyIntent(text, intentContext);
  const sarcasm = sarcasmRead(text, intentContext);

  const roleRequest = parseRoleRequest(text, rolesNorm);
  if (roleRequest) roleRequest.rolesProvided = rolesProvided;
  const { type, confidence } = text
    ? typeForTurn(bare, classified, roleRequest, text)
    : { type: 'continuation', confidence: 0.3 };

  // --- Known vs unknown concepts.
  const knownPhrases = [
    ...knownConcepts, ...roles, ...entities, ...participants,
    speaker, addressedBot, topic,
    ...asArray(thread?.previousTopics),
    ...asArray(thread?.topicStack),
    ...asArray(thread?.pendingOptions)
  ].filter(Boolean).map(normalizePhrase).filter(Boolean);
  const isKnownPhrase = (phrase) => {
    const norm = normalizePhrase(phrase);
    if (!norm) return true;
    if (knownPhrases.some((known) => known === norm
      || containsPhrase(known, norm)
      || containsPhrase(norm, known))) return true;
    // Already said in the room: context, not a mystery.
    return containsPhrase(recentContextNorm, norm);
  };

  const candidatePhrases = [
    ...capitalizedPhrases(text),
    ...quotedPhrases(text)
  ];
  // A role target is a concept claim even when typed lowercase:
  // "put me on gone quiet" with no such role is still unknown.
  if (roleRequest && !roleRequest.knownRole) {
    candidatePhrases.push(roleRequest.role);
  }
  const references = [];
  const unknownConcepts = [];
  const seenPhrases = new Set();
  for (const phrase of candidatePhrases) {
    const norm = normalizePhrase(phrase);
    if (!norm || seenPhrases.has(norm)) continue;
    seenPhrases.add(norm);
    const known = isKnownPhrase(phrase);
    references.push({
      phrase, kind: roleRequest && norm === roleRequest.roleNorm
        ? 'role' : 'proper-noun',
      known
    });
    if (!known) unknownConcepts.push(phrase);
  }
  // Pronouns with nothing to attach to are unresolved references:
  // "put me on it" with no topic and no prior line means nothing.
  const unresolvedReferences = [];
  if (/\b(it|that|them|those|the other one)\b/.test(bare)
    && !topic && !previous && !entities.length
    && ['command', 'role-request', 'question'].includes(type)) {
    unresolvedReferences.push('it/that');
  }
  // Vague back-references with no history to attach to.
  if (/\b(the thing|that thing|from earlier|what i said|like before|the usual)\b/
    .test(bare) && !topic && !previous && !entities.length) {
    unresolvedReferences.push('the thing from earlier');
  }

  // --- Comprehension: can the bot honestly claim to follow?
  // Strict on purpose. Known requires an actual topic (given, on
  // the thread, or a matched known concept) and no unknown
  // concepts. Substantive recent lines with no topic label are
  // 'partial' — the gist may be there, the claim "yeah i
  // understand" still is not earned.
  const matchedKnown = references.filter((r) => r.known)
    .map((r) => r.phrase);
  const comprehensionTopic = topic ?? matchedKnown[0] ?? null;
  const substantiveRecent = lines.filter((l) => !l.bot
    && contentTokens(l.text).length >= 4).length;
  let level = 'unknown';
  if (!unknownConcepts.length && !unresolvedReferences.length
    && (comprehensionTopic || type !== 'comprehension-check')) {
    level = 'known';
  } else if (!unknownConcepts.length && substantiveRecent >= 2) {
    level = 'partial';
  }
  if (type === 'comprehension-check' && !comprehensionTopic
    && level === 'known') {
    level = substantiveRecent >= 2 ? 'partial' : 'unknown';
  }
  const known = level === 'known';
  const honestStrategy = known
    ? (type === 'comprehension-check'
      ? 'confirm-with-specifics' : 'proceed')
    : unknownConcepts.length ? 'clarify-unknown-concept'
      : level === 'partial' ? 'admit-partial-and-ask'
        : 'admit-unknown-and-ask';

  const seed = input.seed ?? `${speaker ?? ''}:${text}`;
  const reasoningDraft = {
    text, type, unknownConcepts, roleRequest, seed,
    comprehension: { known, level }
  };
  const clarificationLine = known && type !== 'clarification'
    ? null : clarificationLineFor(reasoningDraft, seed);
  const honestLine = type === 'comprehension-check'
    ? (known
      ? `yeah, we're talking about ${comprehensionTopic}`
      : clarificationLineFor(
        { ...reasoningDraft, unknownConcepts: [] }, seed))
    : clarificationLine;

  // --- Social read.
  const laugh = LAUGH_RE.test(text.toLowerCase());
  const subtleInsult = SUBTLE_INSULT_RE.test(bare);
  const teasing = classified.intent === 'tease'
    || (classified.intent === 'insult' && laugh);
  const banter = Boolean(sarcasm.isSarcasm || teasing || laugh
    || classified.intent === 'joke');
  const seriousness = classified.seriousness ?? 0.25;
  const seriousVsJoking = classified.intent === 'distress'
    || classified.intent === 'venting' || seriousness >= 0.65
    ? 'serious'
    : sarcasm.isSarcasm || teasing || classified.intent === 'joke'
      || laugh ? 'joking'
        : subtleInsult || type === 'insult' ? 'mixed' : 'neutral';

  // --- Should the bot speak at all?
  const ownTurn = Boolean(speaker && addressedBot
    && speaker === addressedBot);
  const necessity = text && !ownTurn
    ? responseNecessity(text, {
      ...intentContext,
      intent: classified,
      addressedToBot: Boolean(addressedToBot),
      humanRate: input.humanRate ?? null,
      humanTurnsSinceBot: input.humanTurnsSinceBot ?? null,
      botEngaged: Boolean(topic || lines.some((l) => l.bot))
    })
    : { action: 'silence', speak: false, reason: 'own-or-empty-turn' };
  const mustAnswer = Boolean(addressedToBot)
    && ['comprehension-check', 'role-request', 'question',
      'command', 'clarification'].includes(type);
  const shouldRespond = Boolean(text) && !ownTurn
    && (mustAnswer || necessity.speak);

  const who = speaker ?? 'someone';
  const whom = addressedBot ?? 'the bot';
  const happening = !text ? 'an empty turn'
    : type === 'comprehension-check'
      ? `${who} is asking ${whom} whether it understands `
        + 'what the conversation is about'
      : type === 'role-request'
        ? `${who} is asking ${whom} to ${roleRequest.action === 'remove' ? 'remove' : 'give'} `
          + `${roleRequest.target === 'self' ? 'them' : roleRequest.who} `
          + `the "${roleRequest.role}" role`
          + (roleRequest.knownRole
            ? ', which is a known role'
            : ', which is not a role the bot knows')
        : type === 'clarification'
          ? `${who} did not follow and is asking for clarification`
          : `${who} sent a ${type} addressed to ${whom}`;
  const intention = {
    'comprehension-check': 'check whether the bot is actually '
      + 'following before relying on it',
    'role-request': roleRequest?.knownRole
      ? 'get the role applied (or refused with a reason)'
      : 'get a role applied that the bot cannot identify',
    clarification: 'get the previous point explained, not repeated',
    question: 'get an actual answer',
    command: 'get the bot to do the thing',
    joke: 'play — react in kind, do not answer literally',
    insult: 'get a reaction / clapback',
    continuation: 'keep the current thread going'
  }[type] ?? 'be heard in the conversation';

  return {
    text,
    happening,
    speaker,
    addressed: addressedBot,
    addressedToBot: Boolean(addressedToBot),
    previous,
    previousText: previous?.text ?? null,
    recentLines: lines,
    recentBotLines,
    intention,
    type,
    confidence,
    intent: classified,
    roleRequest,
    references,
    unknownConcepts,
    knownConceptsMatched: matchedKnown,
    unresolvedReferences,
    comprehension: {
      known,
      level,
      topic: comprehensionTopic,
      basis: unknownConcepts.length
        ? `unknown concept(s): ${unknownConcepts.join(', ')}`
        : comprehensionTopic ? `topic: ${comprehensionTopic}`
          : known ? 'no unknown concepts or unresolved references'
            : substantiveRecent >= 2
            ? 'recent lines exist but no tracked topic'
            : 'no tracked topic or context',
      honestAnswer: {
        strategy: honestStrategy,
        line: honestLine,
        canClaimUnderstanding: known,
        mustClarify: !known && (type === 'comprehension-check'
          || type === 'role-request' || unknownConcepts.length > 0)
      }
    },
    social: {
      sarcasm: sarcasm.isSarcasm,
      sarcasmConfidence: sarcasm.confidence,
      banter,
      teasing,
      subtleInsult,
      seriousVsJoking,
      seriousness,
      valence: classified.valence ?? 0
    },
    shouldRespond,
    responseNecessity: necessity,
    clarificationLine,
    clarificationVariants: clarificationLine
      ? clarificationVariantsFor(reasoningDraft) : [],
    seed,
    signals: [
      `type:${type}`,
      ...(unknownConcepts.length
        ? unknownConcepts.map((c) => `unknown:${c}`) : []),
      ...(sarcasm.isSarcasm ? ['sarcasm'] : []),
      ...(subtleInsult ? ['subtle-insult'] : []),
      `comprehension:${level}`
    ]
  };
}

// ----------------------------------------------------------------
// Candidate analysis shared by qualityGate and evaluateSelf.
// ----------------------------------------------------------------

const ACK_ONLY_RE = new RegExp(
  '^((yeah|yea|yes|yep|yup|ok|okay|sure|bet|fr|real|true|facts|'
  + 'got it|understood|i understand|i get it|makes sense|aight|'
  + 'right|word|valid|mhm|uh huh|lol|haha|lmao|damn|wow|oh|same|'
  + 'mood|ong|deadass|bro) ?)+[.!]*$');
const CLAIM_UNDERSTANDING_RE = new RegExp(
  '\\b(i understand|i get it|i know what you mean|i follow|'
  + 'yeah i (understand|get|know)|yes i (understand|get|know)|'
  + 'of course i (understand|get|know)|makes sense to me|'
  + 'i know what (we|you) (are|re) talking about)\\b');
const ADMIT_UNKNOWN_RE = new RegExp(
  '\\b(not (fully|really)|i missed|im lost|i am lost|a bit lost|'
  + 'dont know|do not know|not sure|no idea|catch me up|fill me in|'
  + 'what are we talking about|what is the context|'
  + 'whats the context|not familiar|never heard)\\b');
const CLARIFYING_RE = new RegExp(
  '\\b(what|which|who|where|when|why|how)\\b[^.!]*\\?'
  + '|\\b(what do you mean|which one|say that again)\\b');
const ACTION_DONE_RE = new RegExp(
  '\\b(done|added|gave you|given|youre on|you are on|removed|'
  + 'took you off|applied|granted|sorted|there you go|'
  + 'you have it now|role added)\\b');
const REFUSAL_RE = new RegExp(
  '\\b(cant|cannot|can not|no perms|no permission|dont have access|'
  + 'do not have access|not allowed|ask a mod|ask an admin|'
  + 'i cant do that|wont do that|no can do)\\b');
const GENERIC_RE = new RegExp(
  '\\b(thats interesting|that is interesting|good point|i see|'
  + 'makes sense|fair enough|true that|real talk|it depends|'
  + 'what about you|how about you|anything else|'
  + 'let me know if you need anything|as an ai)\\b');
const PARAPHRASE_FRAME_RE = new RegExp(
  '^(so |wait )?(you|u) (want|wanna|are asking|asked|mean|said)\\b'
  + '|^(so |ok so )?(youre|you are) (asking|saying)\\b');

function analyzeCandidate(candidate, {
  userText = '', reasoning = null, recentBotLines = []
} = {}) {
  const text = textOf(candidate).trim();
  const bare = bareOf(text);
  const type = reasoning?.type ?? null;
  const unknownConcepts = reasoning?.unknownConcepts ?? [];
  const comprehensionKnown = reasoning?.comprehension?.known ?? true;
  const echoMetrics = similarityMetrics(text, userText);
  const threadSim = replySimilarity(text, userText);
  const candidateTokens = contentTokens(text);
  const userTokens = new Set(contentTokens(userText));
  const newTokens = candidateTokens.filter((t) => !userTokens.has(t));

  const ackOnly = ACK_ONLY_RE.test(bare);
  const claimsUnderstanding = CLAIM_UNDERSTANDING_RE.test(bare)
    || (ackOnly && type === 'comprehension-check'
      && /^(yeah|yea|yes|yep|yup|of course|i understand|got it)/.test(bare));
  const admitsUnknown = ADMIT_UNKNOWN_RE.test(bare);
  const clarifying = CLARIFYING_RE.test(bare)
    || (text.includes('?') && unknownConcepts.some((c) =>
      containsPhrase(bare, normalizePhrase(c))));
  const actionDone = ACTION_DONE_RE.test(bare);
  const refusal = REFUSAL_RE.test(bare);
  const mentionsUnknown = unknownConcepts.filter((c) =>
    containsPhrase(bare, normalizePhrase(c)));

  // Echo: the candidate is mostly the user's own words handed
  // back, with almost nothing new. A reply that names the role
  // while acting/clarifying ("done, you're on Gone Quiet") shares
  // tokens too, but brings action words and low containment.
  const verbatim = bare !== '' && bare === bareOf(userText);
  const paraphraseFrame = PARAPHRASE_FRAME_RE.test(bare);
  const echo = Boolean(text && userText) && (verbatim
    || (!paraphraseFrame && echoMetrics.shared.length >= 2
      && newTokens.length <= 2
      && (echoMetrics.containment >= 0.8
        || echoMetrics.jaccard >= 0.6)));
  // Paraphrase-no-value: "so you want me to put you on Gone Quiet"
  // — the request restated in a frame, no action, no answer, no
  // clarifying question. Restating is not responding.
  const paraphrase = Boolean(text && userText) && !verbatim
    && paraphraseFrame
    && echoMetrics.shared.length >= 2
    && echoMetrics.containment >= 0.5
    && !actionDone && !refusal && !clarifying && !admitsUnknown;

  const pretendUnderstanding = !comprehensionKnown
    && claimsUnderstanding && !admitsUnknown && !clarifying;

  const falseActionClaim = Boolean(reasoning?.roleRequest
    && !reasoning.roleRequest.knownRole && actionDone
    && !clarifying && !admitsUnknown);
  const unknownConceptClaim = mentionsUnknown.length > 0
    && !clarifying && !admitsUnknown
    && (actionDone
      || /\b(is a|is the|means|stands for|thats the|that is the)\b/
        .test(bare));

  // Not addressing the actual intention, by turn type.
  let notAddressing = false;
  let notAddressingDetail = null;
  if (text) {
    if (type === 'role-request'
      && !actionDone && !refusal && !clarifying && !admitsUnknown) {
      notAddressing = true;
      notAddressingDetail = 'role request answered with neither '
        + 'action, refusal, nor clarification';
    } else if (type === 'comprehension-check'
      && !claimsUnderstanding && !admitsUnknown && !clarifying
      && !ackOnly
      && !contentTokens(reasoning?.comprehension?.topic ?? '')
        .some((t) => bare.split(' ').includes(t))) {
      notAddressing = true;
      notAddressingDetail = 'comprehension check not answered '
        + 'honestly either way';
    } else if (type === 'question' && ackOnly) {
      notAddressing = true;
      notAddressingDetail = 'question answered with a bare ack';
    } else if (type === 'command'
      && !actionDone && !refusal && !clarifying && ackOnly) {
      notAddressing = true;
      notAddressingDetail = 'command answered with a bare ack';
    } else if (type === 'clarification' && ackOnly) {
      notAddressing = true;
      notAddressingDetail = 'confused user got a bare ack, '
        + 'not an explanation';
    }
  }

  // Circling: near-duplicate of something the bot already said.
  let circling = { maxSimilarity: 0, matchedIndex: null };
  asArray(recentBotLines).forEach((line, index) => {
    const sim = Math.max(
      replySimilarity(text, textOf(line)),
      similarityMetrics(text, textOf(line)).jaccard);
    if (sim > circling.maxSimilarity) {
      circling = { maxSimilarity: sim, matchedIndex: index };
    }
  });

  const topicTokens = new Set(contentTokens(
    reasoning?.comprehension?.topic ?? ''));
  const specificTokens = candidateTokens.filter((t) =>
    topicTokens.has(t) || userTokens.has(t)
    || mentionsUnknown.some((c) =>
      normalizePhrase(c).split(' ').includes(t)));
  const generic = Boolean(text) && (ackOnly || GENERIC_RE.test(bare))
    && specificTokens.length === 0 && !clarifying && !actionDone;

  const literalSarcasm = Boolean(reasoning?.social?.sarcasm)
    && /\b(glad|happy|excited|thanks|thank you|appreciate|congrats|awesome|great news)\b/
      .test(bare)
    && !LAUGH_RE.test(bare);
  const toneMismatch = Boolean(reasoning)
    && ((reasoning.social?.seriousVsJoking === 'serious'
      && (LAUGH_RE.test(bare) || /\b(skill issue|cope|ratio)\b/.test(bare)))
      || literalSarcasm);

  return {
    text, bare, type, echoMetrics, threadSim, newTokens,
    ackOnly, claimsUnderstanding, admitsUnknown, clarifying,
    actionDone, refusal, mentionsUnknown, echo, paraphrase,
    pretendUnderstanding, falseActionClaim, unknownConceptClaim,
    notAddressing, notAddressingDetail, circling, generic,
    literalSarcasm, toneMismatch, comprehensionKnown
  };
}

// ----------------------------------------------------------------
// evaluateSelf — the 7-question checklist, run on the candidate
// BEFORE sending. Each check names the question the bot should
// have asked itself; failures are the send-blockers.
// ----------------------------------------------------------------

export function evaluateSelf(candidate, reasoning = {}) {
  const userText = reasoning?.text ?? '';
  const recentBotLines = reasoning?.recentBotLines
    ?? asArray(reasoning?.recentLines)
      .filter((l) => l?.bot).map((l) => textOf(l));
  const a = analyzeCandidate(candidate, {
    userText, reasoning, recentBotLines
  });
  const checks = [
    {
      id: 'understands-ask',
      question: 'Do I actually understand what is being asked?',
      pass: a.comprehensionKnown || a.admitsUnknown || a.clarifying,
      detail: a.comprehensionKnown
        ? 'comprehension is tracked/known'
        : a.admitsUnknown || a.clarifying
          ? 'does not know, and says so / asks instead of bluffing'
          : 'does not know, and does not admit it'
    },
    {
      id: 'adds-value',
      question: 'Am I adding anything beyond echoing or '
        + 'paraphrasing them?',
      pass: Boolean(a.text) && !a.echo && !a.paraphrase,
      detail: !a.text ? 'empty candidate'
        : a.echo ? 'candidate echoes the user message'
          : a.paraphrase ? 'candidate only restates the request'
            : `brings ${a.newTokens.length} new content token(s)`
    },
    {
      id: 'honest-about-unknowns',
      question: 'Am I honest about what I do not know?',
      pass: !a.pretendUnderstanding && !a.falseActionClaim
        && !a.unknownConceptClaim,
      detail: a.pretendUnderstanding
        ? 'claims understanding it does not have'
        : a.falseActionClaim
          ? 'claims to have applied a role it cannot identify'
          : a.unknownConceptClaim
            ? 'asserts facts about an unknown concept'
            : 'no false claim about unknown things'
    },
    {
      id: 'addresses-intention',
      question: 'Does this address their actual intention?',
      pass: Boolean(a.text) && !a.notAddressing
        && !(a.ackOnly && ['question', 'command', 'role-request',
          'clarification'].includes(a.type)),
      detail: a.notAddressingDetail
        ?? (a.text ? `addresses the ${a.type ?? 'turn'}`
          : 'empty candidate')
    },
    {
      id: 'not-circling',
      question: 'Am I repeating myself or going in circles?',
      pass: a.circling.maxSimilarity < 0.7,
      detail: a.circling.matchedIndex == null
        ? 'no recent bot line to repeat'
        : `max similarity to a recent bot line: `
          + a.circling.maxSimilarity.toFixed(2)
    },
    {
      id: 'tone-matches',
      question: 'Does the tone match serious vs joking?',
      pass: !a.toneMismatch,
      detail: a.literalSarcasm
        ? 'answers sarcasm literally'
        : a.toneMismatch
          ? 'jokes at a serious turn'
          : `matches ${reasoning?.social?.seriousVsJoking ?? 'neutral'} read`
    },
    {
      id: 'should-speak',
      question: 'Should I be speaking at all, and is this '
        + 'worth sending?',
      pass: Boolean(a.text)
        && reasoning?.shouldRespond !== false
        && !(a.generic && reasoning?.shouldRespond === false),
      detail: !a.text ? 'empty candidate'
        : reasoning?.shouldRespond === false
          ? 'turn does not call for a bot reply'
          : 'turn calls for a reply'
    }
  ];
  const failures = checks.filter((c) => !c.pass).map((c) => c.id);
  return {
    ok: failures.length === 0,
    passed: checks.length - failures.length,
    total: checks.length,
    checks,
    failures
  };
}

// ----------------------------------------------------------------
// qualityGate(candidate, { userText, recentBotLines, threadLines,
// reasoning })
//
// Hard problems block the send. Score starts at 1, hard -0.45,
// soft -0.15. action: 'send' when ok; 'silence' when the turn
// never called for a reply; otherwise 'regenerate'.
// ----------------------------------------------------------------

export function qualityGate(candidate, context = {}) {
  const userText = textOf(context.userText ?? context.text
    ?? context.reasoning?.text ?? '');
  const reasoning = context.reasoning
    ?? (userText ? reasonTurn({
      text: userText,
      speaker: context.speaker ?? null,
      addressedBot: context.addressedBot ?? null,
      // A candidate exists, so the bot already decided to speak;
      // without this the auto-read would silence every gate call
      // that omits reasoning.
      addressedToBot: context.addressedToBot ?? true,
      recentLines: context.threadLines ?? context.recentLines,
      thread: context.thread ?? null,
      topic: context.topic ?? null,
      roles: context.roles,
      knownConcepts: context.knownConcepts,
      participants: context.participants
    }) : null);
  const recentBotLines = context.recentBotLines
    ?? reasoning?.recentBotLines
    ?? asArray(context.threadLines)
      .filter((l) => l?.bot).map((l) => textOf(l));
  const a = analyzeCandidate(candidate, {
    userText, reasoning, recentBotLines
  });

  const problems = [];
  const hard = (code, detail) =>
    problems.push({ code, severity: 'hard', detail });
  const soft = (code, detail) =>
    problems.push({ code, severity: 'soft', detail });

  if (!a.text) hard('empty', 'candidate is empty');
  // Cognitive-engine v2 candidate rules, adapted: a FINAL
  // candidate must not leak the internal ||| split marker
  // (generation-stage candidates may carry it; send boundary
  // splits), and generation must not claim an action succeeded
  // without executor confirmation.
  if (context.final && /\|\|\|/.test(a.text)) {
    hard('internal-separator', 'final candidate leaks ||| delimiter');
  }
  if (context.requireActionConfirmation
    && reasoning?.roleRequest && a.actionDone
    && context.actionConfirmed !== true) {
    hard('unverified-action-claim',
      'claims role action done without executor confirmation');
  }
  if (a.echo) {
    hard('echo', 'candidate echoes the user message '
      + `(containment ${a.echoMetrics.containment.toFixed(2)}, `
      + `jaccard ${a.echoMetrics.jaccard.toFixed(2)})`);
  }
  if (a.paraphrase) {
    hard('paraphrase-no-value',
      'candidate only restates the request, adds nothing');
  }
  if (a.pretendUnderstanding) {
    hard('pretend-understanding',
      'claims understanding while comprehension is not known');
  }
  const needsSubstance = ['question', 'command', 'role-request',
    'clarification', 'comprehension-check'].includes(a.type);
  if (a.text && a.ackOnly && needsSubstance) {
    // Bare ack to a comprehension check the bot CAN pass is weak
    // but honest; anywhere substance was owed, it is a failure.
    if (a.type === 'comprehension-check' && a.comprehensionKnown) {
      soft('empty-ack', 'bare ack; confirm with specifics instead');
    } else {
      hard('empty-ack',
        `bare acknowledgement to a ${a.type} that needed substance`);
    }
  }
  if (a.notAddressing && !a.echo && !a.paraphrase) {
    hard('not-addressing', a.notAddressingDetail);
  }
  if (a.falseActionClaim) {
    hard('false-action-claim',
      'claims to have applied a role that is not known to exist');
  }
  if (a.unknownConceptClaim && !a.falseActionClaim) {
    hard('unknown-concept-claim',
      `asserts facts about unknown concept(s): `
      + a.mentionsUnknown.join(', '));
  }
  if (a.text && a.circling.maxSimilarity >= 0.7) {
    hard('circling', 'near-duplicate of a recent bot line '
      + `(similarity ${a.circling.maxSimilarity.toFixed(2)})`);
  } else if (a.text && a.circling.maxSimilarity >= 0.55) {
    soft('circling', 'close to a recent bot line '
      + `(similarity ${a.circling.maxSimilarity.toFixed(2)})`);
  }
  if (a.generic && !a.ackOnly) {
    if (needsSubstance) {
      hard('generic', 'generic filler with nothing specific');
    } else {
      soft('generic', 'generic filler with nothing specific');
    }
  }
  if (a.literalSarcasm) {
    hard('literal-sarcasm', 'answers sarcasm as if it were sincere');
  } else if (a.toneMismatch) {
    hard('tone-mismatch', 'tone fights the serious/joking read');
  }
  if (reasoning?.shouldRespond === false && a.text) {
    soft('should-not-respond',
      'turn does not call for a bot reply');
  }

  const score = Math.max(0, Math.min(1, 1
    - problems.filter((p) => p.severity === 'hard').length * 0.45
    - problems.filter((p) => p.severity === 'soft').length * 0.15));
  const ok = !problems.some((p) => p.severity === 'hard')
    && score >= 0.6;
  const action = ok && reasoning?.shouldRespond !== false
    ? 'send'
    : reasoning?.shouldRespond === false ? 'silence' : 'regenerate';

  return {
    ok: action === 'send',
    problems,
    problemCodes: problems.map((p) => p.code),
    score,
    action,
    metrics: {
      echo: {
        jaccard: a.echoMetrics.jaccard,
        containment: a.echoMetrics.containment,
        shared: a.echoMetrics.shared,
        replySimilarity: a.threadSim
      },
      circling: a.circling
    },
    selfAwareness: reasoning ? evaluateSelf(candidate, reasoning) : null,
    reasoning
  };
}
