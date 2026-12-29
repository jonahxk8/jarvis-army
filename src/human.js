// Human conversation engine — pure logic, no discord.js, no I/O.
// Phase 1 of the chat overhaul: sentiment reads, per-channel rolling
// context with decaying topics, per-user thread continuity, and
// human texting delivery (split messages, typing delays, reactions).
// Later phases reuse the vibe / budget / proactive helpers at the
// bottom. rng and clock are injectable everywhere for tests.

import { extractTopic } from './lines.js';
import { scaleDelay } from './speed.js';
import { resolveReferences } from './reference.js';

const clamp01 = (n) => Math.min(1, Math.max(0, n));

// The ||| split delimiter is internal transport only: always split
// it into parts, never let it reach a sent message. Extra segments
// fold into the last part instead of being dropped or leaked.
export const splitDelimiterParts = (text, cap = Infinity) => {
  const segments = String(text ?? '').split('|||')
    .map((part) => part.trim()).filter(Boolean);
  if (segments.length <= cap) return segments;
  return [...segments.slice(0, cap - 1),
    segments.slice(cap - 1).join(' ')];
};
export const stripDelimiter = (text) =>
  splitDelimiterParts(text).join(' ');

// Social/function words are never a channel topic ("hey" is not
// what the room is talking about).
const FUNCTION_TOPICS = new Set(('hey hi hello yo sup wsg wassup '
  + 'thanks thank thx bye goodbye morning afternoon evening night '
  + 'wyd hru whats up good ok okay yeah nah lol').split(' '));
const realTopic = (topic) => {
  if (!topic) return null;
  const words = String(topic).toLowerCase().split(/\s+/).filter(Boolean);
  return words.length && words.every((w) => FUNCTION_TOPICS.has(w))
    ? null : topic;
};

// --- Sentiment / mood read -------------------------------------------
// Coarse on purpose: it only steers tone. Venting and serious must
// never get roasted; hype gets matched; jokes get laughed with.
export function readSentiment(text) {
  const raw = String(text ?? '');
  const t = ` ${raw.toLowerCase()} `;
  const letters = raw.replace(/[^a-z]/gi, '');
  const capsRatio = letters.length >= 8
    ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0;
  const exclaims = (raw.match(/!/g) ?? []).length;
  let mood = 'chill';
  let energy = 0.3 + Math.min(0.3, exclaims * 0.1) + capsRatio * 0.3;

  if (/\b(i (just )?need to vent|venting|rant incoming|im so done|i'?m so done|can'?t do this anymore|everything (is|sucks)|worst day|i give up)\b/.test(t)) {
    mood = 'venting'; energy = Math.max(energy, 0.6);
  } else if (/\b(im|i'?m|feeling) (so )?(sad|down|depressed|lonely|miserable|crying)\b|\bbad day\b|\bi miss\b/.test(t)) {
    mood = 'sad'; energy = Math.min(energy, 0.35);
  } else if (/\b(im|i'?m|feeling) (so )?(mad|angry|pissed|furious|heated|annoyed)\b|\bthat (pissed|annoys|annoyed) me\b|\bwtf\b/.test(t)) {
    mood = 'angry'; energy = Math.max(energy, 0.7);
  } else if (/\b(serious(ly)?|real talk|no jokes|genuine question|i need advice|what should i do|help me decide)\b/.test(t)) {
    mood = 'serious'; energy = Math.min(energy, 0.45);
  } else if (/\b(lol|lmao|lmfao|haha+|im dead|i'?m dead|💀|😭)\b/.test(t)) {
    mood = 'joking'; energy = Math.max(energy, 0.55);
  } else if (/\b(lets go+|let'?s go+|we won|i won|huge|insane|clutch|goated|elite|fire|🔥|w{3,}|yess+|finally)\b/.test(t)
    || capsRatio > 0.7) {
    mood = 'hyped'; energy = Math.max(energy, 0.8);
  }
  return { mood, energy: clamp01(energy), caps: capsRatio > 0.7 };
}

// Tone steering for the local brain + LLM prompt. `roast` is a
// multiplier: venting/sad/serious get ~0, joking/hyped can take it.
export function toneFor(sentiment) {
  switch (sentiment?.mood) {
    case 'venting': return { roast: 0, support: 1, energy: 0.35, label: 'supportive, no roasting, let them vent' };
    case 'sad': return { roast: 0, support: 0.9, energy: 0.3, label: 'gentle, supportive' };
    case 'serious': return { roast: 0.1, support: 0.6, energy: 0.4, label: 'straight answer first, slang light' };
    case 'angry': return { roast: 0.2, support: 0.7, energy: 0.65, label: 'on their side, match some heat' };
    case 'hyped': return { roast: 0.5, support: 0.3, energy: 0.95, label: 'match the hype, caps ok' };
    case 'joking': return { roast: 0.8, support: 0.2, energy: 0.7, label: 'laugh with them, roast back lightly' };
    default: return { roast: 0.5, support: 0.4, energy: 0.5, label: 'normal group chat' };
  }
}

// --- Rolling channel context -----------------------------------------
// Last ~30 messages per channel (humans + bots), topic keywords with
// time decay. Bounded: channel count and messages per channel capped.
export function createContextStore({ maxChannels = 100, maxMessages = 30 } = {}) {
  const channels = new Map(); // id -> [{speaker, text, at, bot}]
  const prune = () => {
    while (channels.size > maxChannels) channels.delete(channels.keys().next().value);
  };
  return {
    record(channelId, { speaker, text, at = Date.now(), bot = false } = {}) {
      if (!channelId || !text) return;
      const list = channels.get(channelId) ?? [];
      list.push({ speaker: String(speaker ?? 'someone'), text: String(text).slice(0, 300), at, bot: Boolean(bot) });
      while (list.length > maxMessages) list.shift();
      channels.delete(channelId);
      channels.set(channelId, list);
      prune();
    },
    recent(channelId, limit = 12) {
      return [...(channels.get(channelId) ?? [])].slice(-limit);
    },
    // Decayed topic scores: a keyword mentioned 1 min ago weighs ~1,
    // 30 min ago ~0.1. Returns [{topic, score}] strongest first.
    topics(channelId, now = Date.now()) {
      const scores = new Map();
      for (const m of channels.get(channelId) ?? []) {
        const topic = realTopic(extractTopic(m.text));
        if (!topic) continue;
        const ageMin = Math.max(0, (now - m.at) / 60_000);
        const weight = 1 / (1 + ageMin / 8);
        scores.set(topic, (scores.get(topic) ?? 0) + weight);
      }
      return [...scores.entries()]
        .map(([topic, score]) => ({ topic, score: Math.round(score * 100) / 100 }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
    },
    currentTopic(channelId, now = Date.now()) {
      return this.topics(channelId, now)[0]?.topic ?? null;
    },
    // Compact summary for LLM prompts / callbacks.
    summary(channelId, limit = 8) {
      return this.recent(channelId, limit)
        .map((m) => `${m.speaker}: ${stripDelimiter(m.text)}`)
        .join('\n');
    },
    lastHumanAt(channelId) {
      let latest = 0;
      for (const m of channels.get(channelId) ?? []) {
        if (!m.bot && m.at > latest) latest = m.at;
      }
      return latest;
    },
    size: () => channels.size,
    messageCount: (channelId) => (channels.get(channelId) ?? []).length,
    clear(channelId) {
      if (channelId) channels.delete(channelId);
      else channels.clear();
    }
  };
}

// Pronoun/reference resolution against context: "what about him" /
// "that thing" -> most recent topic or person mentioned by someone
// else. Returns {topic} or {person} or null.
export function resolveReference(text, context = []) {
  const t = String(text ?? '').toLowerCase();
  if (!/\b(him|her|them|that|it|those|that guy|that girl|that thing)\b/.test(t)) return null;
  // Composite decisions ("pc with a 5080") outrank topic keywords:
  // "something with a 5080" is not a topic named "something".
  const decision = resolveReferences(text, context).references
    .find((r) => r.kind === 'decision' && r.confidence >= 0.6);
  if (decision) return { topic: decision.antecedent };
  for (let i = context.length - 1; i >= 0; i--) {
    if (context[i].bot) continue; // resolve to what people said, not bot filler
    const topic = realTopic(extractTopic(context[i].text));
    if (topic) return { topic };
  }
  // Entity-level fallback: "is it worth it" after pc/5080 turns
  // resolves to the composite decision, which topic extraction
  // alone cannot see. Shape stays {topic} for existing callers.
  const resolved = resolveReferences(text, context);
  const ref = resolved.references.find((r) => r.confidence >= 0.6);
  if (ref) return ref.entity?.person
    ? { person: ref.antecedent } : { topic: ref.antecedent };
  const other = [...context].reverse().find((m) => !m.bot);
  return other ? { person: other.speaker } : null;
}

// --- Per-user thread continuity --------------------------------------
// Who a user last talked to, about what, in what mood — so the same
// bot picks the thread back up instead of starting cold.
export function createThreadTracker({ ttlMs = 30 * 60_000, max = 500 } = {}) {
  const threads = new Map(); // `${channelId}:${userId}` -> {..., at}
  return {
    note(channelId, userId, { botId, topic = null, mood = 'chill', text = '', at = Date.now() } = {}) {
      const key = `${channelId}:${userId}`;
      threads.delete(key);
      threads.set(key, { botId, topic, mood, text: String(text).slice(0, 200), at });
      while (threads.size > max) threads.delete(threads.keys().next().value);
    },
    get(channelId, userId, now = Date.now()) {
      const thread = threads.get(`${channelId}:${userId}`);
      if (!thread || now - thread.at > ttlMs) return null;
      return thread;
    },
    size: () => threads.size,
    clear: () => threads.clear()
  };
}

// --- Human texting delivery ------------------------------------------
// Sometimes two short messages instead of one, typing delay scaled to
// length, occasional fitting reaction. Variation is the point: most
// replies stay one message with no reaction.
const REACTIONS = {
  hyped: ['🔥', '💀', '🫡'],
  joking: ['💀', '😭', '😂'],
  sad: ['🫡'],
  venting: [],
  serious: [],
  angry: ['👀'],
  chill: ['👀', '🔥', '💀']
};

export const typingDelay = (text, rng = Math.random) =>
  Math.round(Math.min(4200, 350 + String(text ?? '').length * 24) * (0.7 + rng() * 0.7));

export function deliveryPlan(text, { rng = Math.random, sentiment = null, vibe = 'normal', speed = 1 } = {}) {
  const raw = String(text ?? '').trim();
  // The ||| delimiter (LLM/brain two-parter marker) is always split
  // into parts — including trailing/leading/only-delimiter and
  // 3+-segment cases, which previously leaked it into a message.
  let parts = raw.includes('|||') ? splitDelimiterParts(raw, 2) : null;
  if (parts && !parts.length) {
    return { parts: [], delays: [], reaction: null };
  }
  const body = stripDelimiter(raw);
  if (!parts) {
    const splitChance = vibe === 'chaotic' ? 0.4 : vibe === 'chill' ? 0.12 : 0.25;
    if (body.length >= 55 && rng() < splitChance) {
      const cut = body.search(/(?<=[.!?])\s+(?=[a-z])/i);
      const comma = body.indexOf(', ', Math.floor(body.length / 3));
      const at = cut > 12 ? cut + 1 : (comma > 12 && comma < body.length - 12 ? comma + 1 : -1);
      if (at > 0) {
        const a = body.slice(0, at).trim().replace(/,$/, '');
        const b = body.slice(at).trim();
        if (a && b) parts = [a, b];
      }
    }
  }
  if (!parts) parts = body ? [body] : [];
  const mood = sentiment?.mood ?? 'chill';
  const pool = REACTIONS[mood] ?? REACTIONS.chill;
  const reactionChance = vibe === 'chaotic' ? 0.3 : vibe === 'chill' ? 0.08 : 0.16;
  const reaction = pool.length && rng() < reactionChance
    ? pool[Math.floor(rng() * pool.length) % pool.length] : null;
  return {
    parts,
    // Typing delay + split-message gap, scaled by chat speed.
    delays: parts.map((p, i) =>
      scaleDelay(typingDelay(p, rng) + (i ? 500 + rng() * 900 : 0), speed, rng)),
    reaction
  };
}

// --- Channel vibe ------------------------------------------------------
// Activity + dominant mood over recent context. Quiet channels get
// gentler bots; fast channels get energy (but see budget back-off).
export function channelVibe(messages = [], now = Date.now()) {
  const recent = messages.filter((m) => now - m.at < 10 * 60_000);
  const humans = recent.filter((m) => !m.bot);
  const rate = humans.length / 10; // human msgs per minute, 10-min window
  const moods = {};
  for (const m of humans) {
    const { mood } = readSentiment(m.text);
    moods[mood] = (moods[mood] ?? 0) + 1;
  }
  const mood = Object.entries(moods).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'chill';
  const level = rate >= 3 ? 'chaotic' : rate >= 1 ? 'active' : rate >= 0.3 ? 'normal' : 'quiet';
  return { level, mood, humanRate: Math.round(rate * 100) / 100, recentHumans: humans.length };
}

// !vibe chill|normal|chaotic multipliers (phase 6). Anti-spam budget
// still caps everything; these only scale probabilities/cadence.
export function vibeScale(vibe) {
  switch (vibe) {
    case 'chill': return { banter: 0.45, chime: 0.4, ambient: 0.5, roast: 0.4, revive: 0.5 };
    case 'chaotic': return { banter: 1.8, chime: 1.9, ambient: 1.6, roast: 1.4, revive: 1.6 };
    default: return { banter: 1, chime: 1, ambient: 1, roast: 1, revive: 1 };
  }
}
export const VIBES = Object.freeze(['chill', 'normal', 'chaotic']);
export const normalizeVibe = (v) => (VIBES.includes(String(v ?? '').toLowerCase())
  ? String(v).toLowerCase() : 'normal');

// --- Content awareness (phase 4) ---------------------------------------
const LINK_TYPES = [
  [/youtube\.com|youtu\.be/i, 'video'],
  [/tiktok\.com|instagram\.com\/(reel|p)\//i, 'clip'],
  [/spotify\.com|soundcloud\.com|music\.apple/i, 'song'],
  [/twitch\.tv/i, 'stream'],
  [/twitter\.com|x\.com/i, 'post'],
  [/reddit\.com/i, 'post'],
  [/github\.com/i, 'code'],
  [/\.(png|jpe?g|gif|webp)(\?|$)/i, 'image'],
  [/\.(mp4|mov|webm)(\?|$)/i, 'video'],
  [/news|bbc|cnn|nytimes/i, 'news']
];

export function contentKind({ content = '', attachmentCount = 0, attachmentTypes = [] } = {}) {
  const text = String(content ?? '');
  const url = text.match(/https?:\/\/([^\s/]+)([^\s]*)/i);
  let linkType = null;
  let domain = null;
  if (url) {
    domain = url[1].replace(/^www\./, '').toLowerCase();
    linkType = LINK_TYPES.find(([re]) => re.test(url[0]))?.[1] ?? 'link';
  }
  const hasImage = attachmentTypes.some((t) => String(t).startsWith('image/'))
    || linkType === 'image';
  return {
    linkType,
    domain,
    hasImage,
    hasAttachment: attachmentCount > 0,
    long: text.length >= 280,
    caps: readSentiment(text).caps,
    questionToRoom: /\?\s*$/.test(text.trim())
      && /\b(anyone|anybody|yall|y'?all|chat|guys|someone)\b/i.test(text)
  };
}

// --- Anti-spam (phase 6) -----------------------------------------------
// Per-channel bot message budget per rolling minute. Hard cap: vibe
// and liveliness never override it.
export function createBudget({ perMinute = 8, maxChannels = 200 } = {}) {
  const hits = new Map(); // channelId -> [timestamps]
  const prune = (id, now) => {
    const list = (hits.get(id) ?? []).filter((at) => now - at < 60_000);
    if (list.length) hits.set(id, list); else hits.delete(id);
    return list;
  };
  return {
    allow(channelId, now = Date.now(), cost = 1) {
      return prune(channelId, now).length + cost <= perMinute;
    },
    record(channelId, now = Date.now(), cost = 1) {
      const list = prune(channelId, now);
      for (let i = 0; i < cost; i++) list.push(now);
      hits.set(channelId, list);
      while (hits.size > maxChannels) hits.delete(hits.keys().next().value);
    },
    used: (channelId, now = Date.now()) => prune(channelId, now).length,
    clear: () => hits.clear()
  };
}

// Wake-word spam makes the cooldown grow: 5s, 10s, 20s... capped.
// `recentHits` = direct-address replies to this user in last 5 min.
export const adaptiveCooldownMs = (recentHits = 0, baseMs = 5_000) =>
  Math.min(120_000, baseMs * 2 ** Math.max(0, recentHits - 2));

// Humans talking fast -> bots back off (ambient/chime scale).
export const backoffScale = (humanRate = 0) =>
  humanRate >= 4 ? 0.15 : humanRate >= 2.5 ? 0.4 : humanRate >= 1.5 ? 0.7 : 1;

// --- Proactive decisions (phase 4) -------------------------------------
export function deadChatDecision({
  lastHumanAt = 0, lastBotAt = 0, now = Date.now(), quietMs = 25 * 60_000,
  revivalsToday = 0, capPerDay = 4, hadActivityToday = false, rng = Math.random, chance = 0.7
} = {}) {
  if (!hadActivityToday || revivalsToday >= capPerDay) return { revive: false, reason: 'cap-or-no-activity' };
  if (now - lastHumanAt < quietMs) return { revive: false, reason: 'not-quiet' };
  if (now - lastBotAt < quietMs) return { revive: false, reason: 'bot-spoke-recently' };
  if (rng() >= chance) return { revive: false, reason: 'roll' };
  return { revive: true, reason: 'dead-chat' };
}

// Question to the room: wait, and only answer if no human did.
export function delayedAnswerDecision({
  askedAt = 0, now = Date.now(), waitMs = 30_000, humanAnswered = false
} = {}) {
  if (humanAnswered) return { answer: false, reason: 'human-answered' };
  if (now - askedAt < waitMs) return { answer: false, reason: 'waiting' };
  return { answer: true, reason: 'nobody-answered' };
}

// --- Response-length policy ------------------------------------------
// Length by situation, not by template: a greeting is two words, a
// real discussion earns a paragraph, and nothing is ever forced
// into a 1-6 word stub or a wall of text for "yo". This is the
// policy the reply generator budgets against; deliveryPlan above
// decides how the result is sent.
//
// lengthForContext({ intent, mode, topicDepth, seriousness,
//   inputLength, personality })
//   intent: classifyIntent intent string (or its result object)
//   mode: conversation mode (casual/debate/teasing/storytelling/
//     humor/meaningful/spontaneous/support/factual)
//   topicDepth: turns already spent on this topic (0 = fresh)
//   seriousness: 0..1
//   inputLength: user input in WORDS (a string is counted; a
//     number > 140 is read as characters)
//   personality: 'quiet'|'chill'|'chaotic'|'yapper'|'serious'|
//     { verbosity: 0..1, archetype, vibe, familiarity }
// Returns { mode: 'short'|'normal'|'paragraph', maxWords,
//   minWords, targetWords, sentences, reason }.
// maxWords is a cap, never a quota; minWords only guards against
// stub replies on substantive intents. Greeting/farewell can
// never be paragraph, whatever the other inputs say.
const SHORT_INTENTS = new Set(['greeting', 'farewell', 'compliment',
  'tease', 'flirt', 'joke', 'sarcasm', 'rhetorical', 'confusion']);
const DISCUSSION_INTENTS = new Set(['advice', 'argument', 'factual',
  'hypothetical', 'question', 'story', 'venting', 'accusation']);

export function lengthForContext({
  intent = null, mode = null, topicDepth = 0, seriousness = 0,
  inputLength = 0, personality = null
} = {}) {
  const intentName = typeof intent === 'string' ? intent
    : intent?.intent ?? null;
  const convMode = mode ?? (typeof intent === 'object'
    ? intent?.mode : null) ?? null;
  const serious = Math.min(1, Math.max(0,
    seriousness ?? (typeof intent === 'object'
      ? intent?.seriousness ?? 0 : 0)));
  const depth = Math.max(0, Number(topicDepth) || 0);
  const inputWords = typeof inputLength === 'string'
    ? inputLength.trim().split(/\s+/).filter(Boolean).length
    : (Number(inputLength) || 0) > 140
      ? Math.round((Number(inputLength) || 0) / 5)
      : Math.max(0, Number(inputLength) || 0);

  // Personality verbosity multiplier: quiet bots stay tighter,
  // yappers/chaotic stretch, never past the mode's own ceiling
  // logic below (greeting stays greeting).
  let verbosity = 1;
  if (typeof personality === 'string') {
    verbosity = { quiet: 0.7, chill: 0.9, chaotic: 1.15,
      yapper: 1.35, serious: 1.1 }[personality] ?? 1;
  } else if (personality && typeof personality === 'object') {
    if (typeof personality.verbosity === 'number') {
      verbosity = 0.65 + Math.min(1, Math.max(0,
        personality.verbosity)) * 0.8;
    } else if (personality.vibe === 'chaotic') verbosity = 1.15;
    else if (personality.vibe === 'chill') verbosity = 0.9;
    if (typeof personality.familiarity === 'number'
      && personality.familiarity >= 0.7) verbosity *= 1.05;
  }

  const finish = (lengthMode, maxWords, sentences, reason) => {
    const cap = Math.max(10, Math.round(maxWords * verbosity));
    return {
      mode: lengthMode,
      maxWords: cap,
      // Never a forced stub: substantive modes keep a floor, but
      // short stays genuinely short (two words is allowed).
      minWords: lengthMode === 'paragraph' ? 35
        : lengthMode === 'normal' ? 12 : 2,
      targetWords: Math.round(cap * (lengthMode === 'short'
        ? 0.55 : 0.7)),
      sentences,
      reason
    };
  };

  // Hard caps first: social beats never become paragraphs.
  if (intentName === 'greeting' || intentName === 'farewell') {
    return finish('short', 14, 1, 'greeting-never-paragraph');
  }
  if (intentName === 'distress') {
    // Present and human, not a wall: a few real sentences.
    return finish('normal', 60, 3, 'distress-present-not-wall');
  }
  if (SHORT_INTENTS.has(intentName)
    || convMode === 'teasing' || convMode === 'humor') {
    // A deep teasing thread can stretch to a normal-length roast,
    // but banter that turns into an essay kills the joke.
    if (depth >= 5 && inputWords >= 25) {
      return finish('normal', 40, 2, 'banter-stretched-by-depth');
    }
    return finish('short', intentName === 'joke' ? 24 : 18, 1,
      'casual-short');
  }
  if (intentName === 'continue' && serious < 0.5 && depth < 3) {
    return finish('short', 20, 1, 'ack-short');
  }
  if (intentName === 'venting' || convMode === 'support') {
    return finish('normal', depth >= 3 ? 70 : 50, 3,
      'venting-acknowledge-then-build');
  }

  // Discussion-shaped intents scale with depth, seriousness and
  // how much the user actually said. Matching a long story with
  // "damn" is as wrong as paragraphing a greeting.
  const discussion = DISCUSSION_INTENTS.has(intentName)
    || ['debate', 'meaningful', 'storytelling', 'factual']
      .includes(convMode);
  const weight = serious * 2 + Math.min(depth, 6) * 0.45
    + Math.min(inputWords, 80) / 40;
  if (discussion && (weight >= 3.2 || serious >= 0.8
    || (depth >= 4 && serious >= 0.45)
    || inputWords >= 60)) {
    return finish('paragraph',
      convMode === 'factual' || intentName === 'factual' ? 110 : 95,
      5, 'discussion-earns-paragraph');
  }
  if (discussion || intentName === 'brag' || intentName === 'story'
    || inputWords >= 20) {
    return finish('normal',
      intentName === 'factual' ? 55 : 45, 3, 'normal-discussion');
  }
  if (depth >= 3 || serious >= 0.55) {
    return finish('normal', 40, 2, 'deepening-thread');
  }
  return finish('short', 22, 2, 'casual-default');
}

// Trim a candidate reply to a length policy without butchering
// it: drop whole trailing sentences first, then hard-cap words
// at a clause boundary. Returns the (possibly unchanged) text.
export function clampToLength(text, policy) {
  const raw = String(text ?? '').trim();
  if (!raw || !policy?.maxWords) return raw;
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length <= policy.maxWords) return raw;
  const sentences = raw.split(/(?<=[.!?])\s+/).filter(Boolean);
  let kept = '';
  for (const sentence of sentences) {
    const next = kept ? `${kept} ${sentence}` : sentence;
    if (next.split(/\s+/).length > policy.maxWords) break;
    kept = next;
    if (kept.split(/\s+/).length >= policy.maxWords * 0.7) break;
  }
  if (kept && kept.split(/\s+/).length >= 4) return kept;
  const capped = words.slice(0, policy.maxWords).join(' ');
  const clause = capped.lastIndexOf(',');
  return (clause > capped.length * 0.6
    ? capped.slice(0, clause) : capped).replace(/[,;:]$/, '');
}
