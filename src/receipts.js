// Receipts — per-person log of what people SAID/DID: takes,
// contradictions, glazing, flip-flops, dork moments. Used as
// argument callbacks ("u literally said X yesterday").
// HARD EXCLUSIONS: never log/infer/use sexual orientation or
// other sensitive/protected attributes; never identity as
// insult. Receipts are about statements/behavior only.
// Bounded, casual only, forget-me wipes.

import { isSensitive } from './social.js';
import { containsSlur } from './safety.js';

const MAX_PEOPLE = 400;
const MAX_PER_PERSON = 30;

// Sensitive/protected content is refused at the door, always.
const PROTECTED = /\b(gay|lesbian|bisexual|trans|queer|straight|sexuality|orientation|race|racial|ethnic|religion|muslim|christian|jewish|hindu|atheist|disabled|disability|autistic|adhd|depression|anxiety|pregnant|immigrant|citizenship)\b/i;

export function ensureReceipts(state) {
  const s = state && typeof state === 'object' ? state : {};
  s.receipts ??= { people: {} };
  s.receipts.people ??= {};
  return s.receipts;
}

const keyOf = (guildId, userId) => `${guildId ?? 'dm'}:${userId}`;

const TAGS = [
  ['glazing', /\b(glazing|glaze|dickriding|meatriding)\b/i],
  ['flip-flop', /\b(actually nvm|never ?mind|changed my mind|i take it back)\b/i],
  ['cringe-take', /\b(hot take|unpopular opinion|mark my words)\b/i],
  ['brag', /\b(i just|guess who|lets go+|i finally)\b.*\b(won|hit|got|passed|paid)\b/i],
  ['self-own', /\b(my bad|i messed up|i sold|that was my fault)\b/i]
];

export function tagReceipt(text) {
  for (const [tag, re] of TAGS) if (re.test(text)) return tag;
  return 'take';
}

export function recordReceipt(state, {
  guildId = null, userId, name = null, text = '', at = Date.now()
} = {}) {
  if (!userId) return null;
  const raw = String(text ?? '').trim();
  if (raw.length < 8 || raw.length > 160) return null;
  if (/^[!/]/.test(raw)) return null;
  if (isSensitive(raw) || PROTECTED.test(raw) || containsSlur(raw)) {
    return null;
  }
  // Only log statement-shaped messages (takes/claims), not chat filler.
  const statement = /\b(is|are|was|will|never|always|best|worst|better|trash|goated|elite|overrated|underrated|i think|i said|mark my|hot take|glazing|changed my mind)\b/i
    .test(raw);
  if (!statement) return null;
  const receipts = ensureReceipts(state);
  const key = keyOf(guildId, userId);
  const person = receipts.people[key] ?? { name, items: [] };
  if (name) person.name = name;
  const item = {
    text: raw.slice(0, 160), tag: tagReceipt(raw), at,
    guildId: guildId != null ? String(guildId) : null,
    topic: raw.toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/).filter((w) => w.length > 3).slice(0, 4).join(' ')
  };
  if (person.items.some((i) => i.text === item.text)) return null;
  person.items.push(item);
  person.items = person.items.slice(-MAX_PER_PERSON);
  receipts.people[key] = person;
  // Fair-share bound: over cap, evict oldest-inserted people from
  // whichever guild holds the most records, so one busy guild's
  // receipts never evict another guild's (per-guild budget).
  while (Object.keys(receipts.people).length > MAX_PEOPLE) {
    const counts = new Map();
    for (const k of Object.keys(receipts.people)) {
      const g = k.slice(0, k.lastIndexOf(':'));
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    const biggest = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])[0][0];
    const victim = Object.keys(receipts.people)
      .find((k) => k.slice(0, k.lastIndexOf(':')) === biggest);
    delete receipts.people[victim];
  }
  return item;
}

// Contradiction: new statement flips polarity on a shared topic.
export function findContradiction(state, {
  guildId = null, userId, text = ''
} = {}) {
  const receipts = ensureReceipts(state);
  const person = receipts.people[keyOf(guildId, userId)];
  if (!person) return null;
  const pos = /\b(good|great|elite|goated|best|love|like|valid|fire)\b/i;
  const neg = /\b(trash|bad|worst|hate|overrated|garbage|cooked|mid)\b/i;
  const nowPos = pos.test(text);
  const nowNeg = neg.test(text);
  if (!nowPos && !nowNeg) return null;
  const words = new Set(String(text).toLowerCase()
    .split(/[^a-z0-9]+/).filter((w) => w.length > 3));
  for (const item of [...person.items].reverse()) {
    const shared = item.topic.split(' ').some((w) => words.has(w));
    if (!shared) continue;
    if ((nowPos && neg.test(item.text)) || (nowNeg && pos.test(item.text))) {
      return item;
    }
  }
  return null;
}

export function receiptCallback(state, {
  guildId = null, userId, text = '', rng = Math.random
} = {}) {
  const contra = findContradiction(state, { guildId, userId, text });
  if (contra) {
    return `u literally said "${contra.text.slice(0, 60)}" before, now look at u`;
  }
  const receipts = ensureReceipts(state);
  const person = receipts.people[keyOf(guildId, userId)];
  if (!person?.items.length || rng() > 0.3) return null;
  const item = person.items[Math.floor(rng() * person.items.length)
    % person.items.length];
  return item.tag === 'glazing'
    ? `werent u just glazing like "${item.text.slice(0, 50)}"`
    : `u literally said "${item.text.slice(0, 60)}" btw`;
}

export function receiptsFor(state, { guildId = null, userId } = {}) {
  const receipts = ensureReceipts(state);
  return receipts.people[keyOf(guildId, userId)]?.items ?? [];
}

// Guild-scoped when guildId is given (a forget/clear in one guild
// must not wipe the same person's receipts in another); no guildId
// (DM forget-me / owner clear) wipes every guild + DM record.
export function forgetReceipts(state, { guildId = null, userId } = {}) {
  const receipts = ensureReceipts(state);
  if (userId == null || String(userId) === '') return 0;
  let removed = 0;
  for (const key of Object.keys(receipts.people)) {
    const splitAt = key.lastIndexOf(':');
    const keyGuild = splitAt > -1 ? key.slice(0, splitAt) : 'dm';
    const keyUser = splitAt > -1 ? key.slice(splitAt + 1) : key;
    if (keyUser !== String(userId)) continue;
    if (guildId != null && keyGuild !== String(guildId)) continue;
    delete receipts.people[key];
    removed++;
  }
  return removed;
}
