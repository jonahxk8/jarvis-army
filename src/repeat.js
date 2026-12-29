// Repeat mode — pure eligibility/filter/transform logic. Bots echo
// things people say, with a twist: exact repeat, mocking
// aLtErNaTiNg case, repeat + slang suffix, or just the funniest
// fragment. Occasionally 2-3 bots chant it in staggered unison.
// Runtime (election, budget, sending) lives in chat.js.
//
// Guardrails are the feature: never echo commands, pings, links,
// long messages, slurs/hate, sensitive info, or bot messages, and
// never farm the same person.

import { isSensitive } from './social.js';
import { containsSlur } from './safety.js';

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

export const REPEAT_DEFAULT_RATE = 0.08;
export const REPEAT_MAX_CHARS = 140;
export const REPEAT_MIN_CHARS = 3;
export const REPEAT_USER_COOLDOWN_MS = 5 * 60_000;
export const REPEAT_CHANNEL_COOLDOWN_MS = 45_000;
export const REPEAT_UNISON_CHANCE = 0.15;
export const REPEAT_UNISON_MAX = 3;

// Basic slur/hate filter — deliberately conservative. The bots
// never echo this stuff, even to mock it. (Patterns, not a list to
// read aloud; leetspeak variants included where cheap.)
const BLOCKED = [
  /\bn[i1!|]gg(?:a|er|az|ers)?\b/i,
  /\bf[a@]gg?(?:ot|ots)?\b/i,
  /\br[e3]t[a@]rd(?:ed|s)?\b/i,
  /\btr[a@]nn(?:y|ies)\b/i,
  /\bk[i1]ke[sz]?\b/i,
  /\bsp[i1]c[sz]?\b/i,
  /\bch[i1]nk[sz]?\b/i,
  /\bw[e3]tb[a@]ck[sz]?\b/i,
  /\bgook[sz]?\b/i,
  /\bc[o0]{2}n[sz]?\b/i,
  /\bkys\b/i,
  /\bkill\s*(?:your|ur)\s*self\b/i,
  /\bgo\s+die\b/i
];

export const containsBlocked = (text) =>
  containsSlur(text) || BLOCKED.some((re) => re.test(String(text ?? '')));

const LINK_RE = /(?:https?:\/\/|www\.|\b[\w-]+\.(?:com|net|org|gg|io|co|tv|me|xyz|app|dev)\b)/i;
const MENTION_RE = /<@[!&]?\d+>|<#\d+>|@(?:everyone|here)\b/gi;

// Strip every ping form. User mentions become plain @name only
// when the caller supplies a name map; otherwise they vanish.
export function stripMentions(text, names = {}) {
  return String(text ?? '').replace(/\|{3,}/g, ' ')
    .replace(/<@!?(\d+)>/g, (whole, id) => (names[id] ? `@${names[id]}` : ''))
    .replace(/<@&\d+>|<#\d+>/g, '')
    .replace(/@(?:everyone|here)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Is this human message repeatable at all? Pure decision table.
export function repeatEligibility({
  content = '', isBot = false, commandLike = false,
  interact = true, enabled = true, isDM = false
} = {}) {
  const text = String(content ?? '').trim();
  if (!enabled) return { ok: false, reason: 'disabled' };
  if (isBot) return { ok: false, reason: 'bot' };
  if (isDM) return { ok: false, reason: 'dm' };
  if (!interact) return { ok: false, reason: 'interact-off' };
  if (commandLike) return { ok: false, reason: 'command' };
  if (text.length < REPEAT_MIN_CHARS) return { ok: false, reason: 'too-short' };
  if (text.length > REPEAT_MAX_CHARS) return { ok: false, reason: 'too-long' };
  if (LINK_RE.test(text)) return { ok: false, reason: 'link' };
  if (containsBlocked(text)) return { ok: false, reason: 'blocked' };
  if (isSensitive(text)) return { ok: false, reason: 'sensitive' };
  const cleaned = stripMentions(text);
  if (cleaned.length < REPEAT_MIN_CHARS) return { ok: false, reason: 'only-mentions' };
  // Greetings/one-word/smalltalk get no echo pile-on.
  const toks = cleaned.toLowerCase().replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean);
  const LIGHT = new Set((
    'hi hey hello yo sup hiya gm gn morning afternoon evening night ' +
    'good whats what up wsp wsg how are you u doing hru wyd everyone ' +
    'everybody chat guys all lol lmao haha dead fr real ok okay yeah ' +
    'nah nope yes thanks thank bye goodbye same true facts mood ' +
    'crazy wild damn bruh bro dude nice cool awesome great fine bet'
  ).split(/\s+/));
  if (toks.length === 1
    || (toks.length >= 1 && toks.length <= 6 && toks.every((t) => LIGHT.has(t)))
    || (['hi', 'hey', 'hello', 'yo', 'sup', 'gm', 'gn'].includes(toks[0])
      && toks.length <= 3
      && toks.slice(1).filter((t) => !LIGHT.has(t)).length <= 1)) {
    return { ok: false, reason: 'greeting-smalltalk' };
  }
  // Mostly emoji/symbols reads as spam when echoed.
  const letters = (cleaned.match(/[\p{L}\p{N}]/gu) ?? []).length;
  if (letters < 3) return { ok: false, reason: 'no-words' };
  return { ok: true, reason: 'eligible', cleaned };
}

export const alternatingCase = (text) => [...String(text)]
  .map((ch, i) => (i % 2 ? ch.toUpperCase() : ch.toLowerCase()))
  .join('');

const SUFFIXES = Object.freeze([
  'fr', 'real', '💀', 'fr fr', 'chat is this real',
  '😭', 'bro said it not me', 'real talk', '💀💀'
]);

// The funniest fragment: longest clause, or the tail after a
// comma/but, capped so it reads like quoting, not copying.
export function funniestFragment(text) {
  const clauses = String(text)
    .split(/[,;]|\bbut\b|\bso\b|\band then\b/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 4);
  if (!clauses.length) return String(text).trim();
  // Punchline usually lands last: later clauses get a length bonus.
  const best = clauses
    .map((c, i) => ({ c, score: c.length + i * 6 }))
    .sort((a, b) => b.score - a.score)[0].c;
  const words = best.split(/\s+/);
  return words.length > 8 ? words.slice(0, 8).join(' ') : best;
}

export const REPEAT_STYLES = Object.freeze([
  'exact', 'alternating', 'suffix', 'fragment', 'quote'
]);

// Transform a cleaned message into the echo. Weighted: exact and
// suffix are the house style, alternating is the mock, fragment
// and quote are rarer.
export function repeatTransform(text, { rng = Math.random, style = null } = {}) {
  const cleaned = stripMentions(text);
  const roll = rng();
  const chosen = style ?? (
    roll < 0.34 ? 'exact'
      : roll < 0.62 ? 'suffix'
        : roll < 0.8 ? 'alternating'
          : roll < 0.92 ? 'fragment' : 'quote');
  switch (chosen) {
    case 'alternating':
      return { style: chosen, text: alternatingCase(cleaned) };
    case 'suffix':
      return { style: chosen, text: `${cleaned} ${pick(rng, SUFFIXES)}` };
    case 'fragment': {
      const frag = funniestFragment(cleaned);
      return {
        style: chosen,
        text: frag === cleaned ? `${cleaned} ${pick(rng, SUFFIXES)}` : `"${frag}" 💀`
      };
    }
    case 'quote':
      return { style: chosen, text: `"${cleaned}" — chat, probably` };
    default:
      return { style: 'exact', text: cleaned };
  }
}

// Full decision for one message: eligibility, rate roll, cooldowns,
// unison plan. Caller supplies awake pool size + budget room.
export function repeatDecision({
  content = '', isBot = false, commandLike = false, interact = true,
  enabled = true, isDM = false, rate = REPEAT_DEFAULT_RATE,
  rng = Math.random, now = Date.now(),
  lastUserRepeatAt = 0, lastChannelRepeatAt = 0,
  awakeBots = 1, budgetRoom = 1
} = {}) {
  const eligible = repeatEligibility({
    content, isBot, commandLike, interact, enabled, isDM
  });
  if (!eligible.ok) return { repeat: false, reason: eligible.reason };
  if (now - lastUserRepeatAt < REPEAT_USER_COOLDOWN_MS) {
    return { repeat: false, reason: 'user-cooldown' };
  }
  if (now - lastChannelRepeatAt < REPEAT_CHANNEL_COOLDOWN_MS) {
    return { repeat: false, reason: 'channel-cooldown' };
  }
  if (awakeBots < 1 || budgetRoom < 1) {
    return { repeat: false, reason: 'no-awake-bots' };
  }
  const clampedRate = Math.min(1, Math.max(0, Number(rate) || 0));
  if (rng() >= clampedRate) return { repeat: false, reason: 'rate' };

  const { style, text } = repeatTransform(eligible.cleaned, { rng });
  // Unison chant: occasionally 2-3 bots, never more than the awake
  // pool or the remaining budget allows.
  let voices = 1;
  if (awakeBots >= 2 && budgetRoom >= 2 && rng() < REPEAT_UNISON_CHANCE) {
    voices = Math.min(REPEAT_UNISON_MAX, awakeBots, budgetRoom,
      rng() < 0.3 ? 3 : 2);
  }
  return { repeat: true, reason: 'repeat', style, text, voices };
}

// !repeat argument parsing: show | on | off | rate <0-1>.
export function parseRepeatArgs(rest = []) {
  const tokens = rest.filter((t) => String(t ?? '') !== '');
  if (!tokens.length) return { ok: true, action: 'show' };
  const first = String(tokens[0]).toLowerCase();
  if (first === 'on' || first === 'off') {
    return tokens.length === 1
      ? { ok: true, action: first } : { ok: false };
  }
  if (first === 'rate') {
    const value = Number(tokens[1]);
    if (tokens.length !== 2 || !Number.isFinite(value)
      || value < 0 || value > 1) return { ok: false };
    return { ok: true, action: 'rate', value };
  }
  // Bare number = rate shorthand.
  const value = Number(first);
  if (tokens.length === 1 && Number.isFinite(value)
    && value >= 0 && value <= 1) {
    return { ok: true, action: 'rate', value };
  }
  return { ok: false };
}
