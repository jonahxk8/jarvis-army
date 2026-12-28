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
//   "label ..."      -> that bot answers
//   "jarvis ..."     -> one elected bot answers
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
