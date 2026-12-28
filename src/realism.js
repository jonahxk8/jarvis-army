// Realism — pure human typing / presence logic, no discord.js, no I/O.
// Typing plans with per-personality speed + natural splits, occasional
// self-corrected typos, read delays, react-then-reply decisions, rare
// self-edits, a social battery that drains/recharges, and an activity
// rhythm (night owl vs early bird). rng + clock are injectable.
//
// Personality input is deliberately loose so the parent can pass
// whatever it has: a style name ('hyper', 'dry', ...), a profileFor()
// profile ({name, emoji, hype, roast}), a bot ({label, id}), or a
// richer personality object ({energy, typingStyle, typoRate,
// emojiChance, nightOwl / chronotype, ...}). normalizePersonality()
// folds all of those into one shape; everything else uses that.

import { scaleDelay } from './speed.js';

const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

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

// Style-name defaults. Energy drives typing speed, split chance and
// reaction odds; typingStyle drives the feel (bursty = fast multi-
// message, careful = slow single well-formed message).
const STYLE_DEFAULTS = {
  hyper: { energy: 0.92, typingStyle: 'bursty', typoRate: 0.14, emojiChance: 0.3 },
  hype: { energy: 0.88, typingStyle: 'bursty', typoRate: 0.11, emojiChance: 0.26 },
  chaotic: { energy: 0.95, typingStyle: 'bursty', typoRate: 0.15, emojiChance: 0.34 },
  roaster: { energy: 0.72, typingStyle: 'fast', typoRate: 0.09, emojiChance: 0.18 },
  competitive: { energy: 0.7, typingStyle: 'fast', typoRate: 0.08, emojiChance: 0.14 },
  chill: { energy: 0.45, typingStyle: 'normal', typoRate: 0.06, emojiChance: 0.1 },
  laidback: { energy: 0.42, typingStyle: 'normal', typoRate: 0.06, emojiChance: 0.12 },
  normal: { energy: 0.55, typingStyle: 'normal', typoRate: 0.07, emojiChance: 0.14 },
  dry: { energy: 0.38, typingStyle: 'careful', typoRate: 0.03, emojiChance: 0.04 },
  sleepy: { energy: 0.24, typingStyle: 'slow', typoRate: 0.1, emojiChance: 0.06 },
  quiet: { energy: 0.3, typingStyle: 'careful', typoRate: 0.03, emojiChance: 0.05 },
  careful: { energy: 0.45, typingStyle: 'careful', typoRate: 0.02, emojiChance: 0.06 },
  early: { energy: 0.6, typingStyle: 'normal', typoRate: 0.05, emojiChance: 0.1, chronotype: 'early' },
  nightowl: { energy: 0.65, typingStyle: 'bursty', typoRate: 0.1, emojiChance: 0.16, chronotype: 'night' }
};

export const TYPING_STYLES = Object.freeze(['bursty', 'fast', 'normal', 'careful', 'slow']);

// ms per character multiplier + split tendency per typing style.
const STYLE_FEEL = {
  bursty: { speed: 0.68, split: 1.7, pause: 0.55 },
  fast: { speed: 0.82, split: 1.25, pause: 0.75 },
  normal: { speed: 1, split: 1, pause: 1 },
  careful: { speed: 1.38, split: 0.35, pause: 1.3 },
  slow: { speed: 1.55, split: 0.6, pause: 1.45 }
};

export function normalizePersonality(personality) {
  const p = typeof personality === 'string' ? { name: personality }
    : (personality && typeof personality === 'object' ? personality : {});
  const rawName = String(p.name ?? p.style ?? p.personality ?? p.label ?? 'normal')
    .toLowerCase().replace(/[^a-z]/g, '');
  const base = STYLE_DEFAULTS[rawName] ?? STYLE_DEFAULTS.normal;

  const energy = clamp01(p.energy ?? p.hype ?? base.energy);
  let typingStyle = String(p.typingStyle ?? p.typing ?? '').toLowerCase();
  if (!TYPING_STYLES.includes(typingStyle)) typingStyle = base.typingStyle;

  // profileFor() profiles carry emoji as a small per-line chance
  // (0.01-0.08); an explicit emojiChance/reactChance is taken as-is.
  let emojiChance;
  if (p.emojiChance !== undefined) emojiChance = clamp01(p.emojiChance);
  else if (p.reactChance !== undefined) emojiChance = clamp01(p.reactChance);
  else if (p.emoji !== undefined) emojiChance = clamp(Number(p.emoji) * 3, 0.02, 0.4);
  else emojiChance = base.emojiChance;

  const typoRate = p.typoRate !== undefined
    ? clamp(Number(p.typoRate) || 0, 0, 0.5) : base.typoRate;

  let chronotype = String(p.chronotype ?? p.rhythm ?? '').toLowerCase();
  if (p.nightOwl === true) chronotype = 'night';
  if (p.earlyBird === true) chronotype = 'early';
  if (!['night', 'early', 'day'].includes(chronotype)) {
    chronotype = base.chronotype ?? 'day';
  }

  return {
    name: rawName || 'normal',
    energy,
    typingStyle,
    typoRate,
    emojiChance,
    chronotype,
    nightOwl: chronotype === 'night',
    label: p.label ?? null
  };
}

// --- Typing plan ------------------------------------------------------
// Split long thoughts at natural breaks (sentence ends, commas,
// conjunctions) into 2-3 parts; occasionally tack on a "wait actually"
// continuation message. Delays scale with part length, personality
// energy/style, and the global chat speed. `|||` in the text is an
// explicit split marker from the brain (same convention as human.js).

const CONTINUATIONS = [
  'wait actually yeah', 'wait nvm', 'nah wait',
  'ok that came out wrong', 'anyways', 'ignore how i worded that'
];

function splitPoints(body) {
  const points = [];
  const re = /[.!?]\s+(?=[a-zA-Z])|,\s+|\s+(?=(?:but|and|bc|because|so|tho|though|like)\s)/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const at = m.index + m[0].length;
    if (at >= 14 && body.length - at >= 12) points.push(at);
  }
  return points;
}

function splitBody(body, wantParts, rng) {
  const points = splitPoints(body);
  if (!points.length || wantParts < 2) return [body];
  const cuts = [];
  for (let i = 1; i < wantParts; i++) {
    const target = (body.length * i) / wantParts;
    const best = points
      .filter((pt) => cuts.every((c) => Math.abs(c - pt) > 12))
      .sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    if (best !== undefined) cuts.push(best);
  }
  if (!cuts.length) return [body];
  cuts.sort((a, b) => a - b);
  const parts = [];
  let prev = 0;
  for (const cut of cuts) {
    parts.push(body.slice(prev, cut).trim().replace(/,$/, ''));
    prev = cut;
  }
  parts.push(body.slice(prev).trim());
  return parts.map(stripDelimiter).filter(Boolean);
}

export function typingPlan(text, personality, { rng = Math.random, speed = 1 } = {}) {
  const raw = String(text ?? '').trim();
  const body = stripDelimiter(raw);
  if (!body) return { parts: [], delays: [], continuation: false };
  const who = normalizePersonality(personality);
  const feel = STYLE_FEEL[who.typingStyle];

  let parts;
  if (raw.includes('|||')) {
    // Explicit split marker: every segment becomes a part (extras
    // fold into the last), the delimiter itself never survives.
    parts = splitDelimiterParts(raw, 3);
  } else {
    // Longer thoughts split more; bursty/high-energy bots split most,
    // careful bots send one composed message.
    const lengthFactor = body.length >= 160 ? 0.85
      : body.length >= 100 ? 0.62 : body.length >= 60 ? 0.38 : 0;
    const splitChance = clamp(lengthFactor * feel.split * (0.55 + who.energy * 0.8), 0, 0.95);
    if (lengthFactor && rng() < splitChance) {
      const wantThree = body.length >= 150 && rng() < 0.45 * feel.split;
      parts = splitBody(body, wantThree ? 3 : 2, rng);
    } else {
      parts = [body];
    }
  }

  // Thought continuation: a short follow-up message right after.
  let continuation = false;
  const contChance = body.length >= 25 ? 0.05 + who.energy * 0.1 * feel.split : 0;
  if (parts.length < 3 && rng() < contChance) {
    parts = [...parts, pick(rng, CONTINUATIONS)];
    continuation = true;
  }

  // ~34ms/char for a low-energy bot down to ~16ms/char for hyper,
  // before style feel + jitter. First part carries the "thinking"
  // beat; follow-ups are quicker with a short between-message pause.
  const msPerChar = (34 - who.energy * 18) * feel.speed;
  const delays = parts.map((part, i) => {
    const jitter = 0.78 + rng() * 0.5;
    const think = i === 0 ? 260 + rng() * 420 * (1.15 - who.energy) : 0;
    const pause = i > 0 ? (240 + rng() * 560) * feel.pause : 0;
    const raw = think + pause + part.length * msPerChar * jitter;
    return scaleDelay(clamp(Math.round(raw), 180, 6500), speed, rng);
  });
  return { parts, delays, continuation };
}

// --- Typos ------------------------------------------------------------
// Occasional, self-corrected like a real person: send the typo'd text,
// then a "*word" correction. Never in short lines, never in serious /
// support lines, and never mangling mentions, urls, numbers, or names
// (any capitalised word is treated as a name and left alone).

const SERIOUS_RE = /\b(sorry|condolences|funeral|hospital|passed away|hope (ur|you'?re|you are) (ok|okay|alright)|are (u|you) ok|i'?m here for (u|you)|take your time|vent|venting|serious(ly)?|real talk|genuine question|i need advice|what should i do|help me|please help|emergency|grief|depressed|anxious|panic attack)\b/i;
const SAFE_WORD = /^[a-z]{4,}$/; // lowercase alpha only: no names/numbers/mentions

function typoTransform(word, rng) {
  const kind = Math.floor(rng() * 3) % 3;
  // Internal position only, so the word stays recognisable.
  const at = 1 + Math.floor(rng() * Math.max(1, word.length - 2)) % (word.length - 1);
  if (kind === 0 && at < word.length - 1) { // swap neighbours: that -> taht
    return word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2);
  }
  if (kind === 1) { // drop a letter: because -> becuse
    return word.slice(0, at) + word.slice(at + 1);
  }
  // double a letter: really -> reallly (or fall back to a swap at end)
  return word.slice(0, at) + word[at] + word.slice(at);
}

export function typoPlan(text, personality, { rng = Math.random, mood = null, sentiment = null } = {}) {
  const body = stripDelimiter(text);
  const who = normalizePersonality(personality);
  const moodName = mood ?? sentiment?.mood ?? null;
  if (['sad', 'venting', 'serious'].includes(moodName)) return null;
  if (body.trim().length < 18) return null;
  if (SERIOUS_RE.test(body)) return null;
  if (rng() >= who.typoRate) return null;

  const tokens = [...body.matchAll(/\S+/g)];
  const candidates = [];
  for (const tok of tokens) {
    const raw = tok[0];
    if (/[<@#]|https?:|www\.|\d/.test(raw)) continue; // mentions/urls/numbers
    const core = raw.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    if (!SAFE_WORD.test(core)) continue; // capitalised = name, leave it
    candidates.push({ raw, core, index: tok.index + raw.indexOf(core) });
  }
  if (!candidates.length) return null;

  const chosen = candidates[Math.floor(rng() * candidates.length) % candidates.length];
  let typoWord = typoTransform(chosen.core, rng);
  if (typoWord === chosen.core) typoWord = `${chosen.core.slice(0, -1)}${chosen.core.at(-1)}${chosen.core.at(-1)}`;
  const typoText = body.slice(0, chosen.index) + typoWord
    + body.slice(chosen.index + chosen.core.length);
  return {
    typoText,
    correction: `*${chosen.core}`,
    word: chosen.core,
    typoWord,
    // Small beat before the correction lands, like they noticed it.
    correctionDelayMs: Math.round(500 + rng() * 1100)
  };
}

// --- Reading + reacting ----------------------------------------------
// Longer incoming messages take longer to read before replying;
// careful/slow personalities read slower, hyper ones skim.
export function readDelayMs(incomingText, personality, { rng = Math.random } = {}) {
  const who = normalizePersonality(personality);
  const len = String(incomingText ?? '').length;
  const feel = STYLE_FEEL[who.typingStyle];
  const msPerChar = (15 - who.energy * 6) * Math.sqrt(feel.speed);
  const raw = 220 + len * msPerChar;
  return Math.round(clamp(raw * (0.9 + rng() * 0.2), 200, 5000));
}

const REACTION_POOLS = {
  hyped: ['🔥', '💀', '🫡', 'W'],
  joking: ['💀', '😭', '😂'],
  angry: ['👀', '💀'],
  chill: ['👀', '🔥', '💀', '🫡'],
  sad: ['🫡'],
  venting: [],
  serious: []
};

// Decide whether to drop a reaction first, then reply. Reply is
// always true here (whether to reply at all is the caller's budget /
// battery call); this only decides the reaction + its timing.
export function reactThenReply(personality, sentiment, rng = Math.random) {
  const who = normalizePersonality(personality);
  const mood = typeof sentiment === 'string' ? sentiment : (sentiment?.mood ?? 'chill');
  const pool = REACTION_POOLS[mood] ?? REACTION_POOLS.chill;
  if (!pool.length) return { react: false, reaction: null, reply: true, reactDelayMs: 0 };
  const moodScale = mood === 'sad' ? 0.35 : mood === 'hyped' || mood === 'joking' ? 1.3 : 1;
  const chance = clamp(who.emojiChance * moodScale, 0, 0.85);
  if (rng() >= chance) return { react: false, reaction: null, reply: true, reactDelayMs: 0 };
  return {
    react: true,
    reaction: pick(rng, pool),
    reply: true,
    reactDelayMs: Math.round(300 + rng() * 900 * (1.2 - who.energy))
  };
}

// --- Self-edit --------------------------------------------------------
// Rare: the bot edits its own message to append a clarification, the
// way people do when a line landed wrong. Never on short/serious text.
const EDIT_APPENDS = [
  ' (u know what i mean)', ' wait that sounded weird',
  ' (ignore how i worded that)', ' edit: ok that came out wrong',
  ' (not like that)', ' u get the point'
];

export function editPlan(text, rngOrOpts = Math.random, maybeOpts = {}) {
  const opts = typeof rngOrOpts === 'function' ? { ...maybeOpts, rng: rngOrOpts } : (rngOrOpts ?? {});
  const rng = opts.rng ?? Math.random;
  const body = stripDelimiter(text);
  const mood = opts.mood ?? opts.sentiment?.mood ?? null;
  if (body.length < 30 || SERIOUS_RE.test(body)) return null;
  if (['sad', 'venting', 'serious'].includes(mood)) return null;
  const rate = clamp(Number(opts.rate ?? 0.04), 0, 0.5);
  if (rng() >= rate) return null;
  const append = pick(rng, EDIT_APPENDS);
  return {
    edit: true,
    append,
    editedText: body + append,
    delayMs: Math.round(4000 + rng() * 9000) // noticed it a bit later
  };
}

// --- Social battery ---------------------------------------------------
// Per-bot state {battery: 0..1, lastAt}. Chatting drains it (longer /
// voice drains more), idle time refills it slowly, rest/sleep fast.
// Drained bots reply less and shorter until they recharge.

export function createBattery(now = Date.now()) {
  return { battery: 1, lastAt: now };
}

function ensureBattery(state, now) {
  const s = state && typeof state === 'object' ? state : {};
  if (!Number.isFinite(s.battery)) s.battery = 1;
  if (!Number.isFinite(s.lastAt)) s.lastAt = now;
  s.battery = clamp01(s.battery);
  return s;
}

const RECOVER_PER_HOUR = { idle: 0.16, resting: 0.4, sleeping: 0.5 };

export function recoverBattery(state, { now = Date.now(), resting = false, sleeping = false } = {}) {
  const s = ensureBattery(state, now);
  const hours = Math.max(0, now - s.lastAt) / 3_600_000;
  const rate = sleeping ? RECOVER_PER_HOUR.sleeping
    : resting ? RECOVER_PER_HOUR.resting : RECOVER_PER_HOUR.idle;
  s.battery = clamp01(s.battery + hours * rate);
  s.lastAt = now;
  return s;
}

export function drainBattery(state, { now = Date.now(), amount = null, chars = 0, voice = false } = {}) {
  const s = ensureBattery(state, now);
  recoverBattery(s, { now }); // idle time since last activity counts first
  const cost = amount !== null && amount !== undefined
    ? clamp01(amount)
    : 0.02 + Math.min(0.06, Math.max(0, chars) / 4000) + (voice ? 0.05 : 0);
  s.battery = clamp01(s.battery - cost);
  s.lastAt = now;
  return s;
}

// Alias with chat-flavoured naming for the wiring layer.
export const recordChat = (state, opts = {}) => drainBattery(state, opts);

export function batteryEffects(batteryOrState) {
  const battery = clamp01(
    typeof batteryOrState === 'number' ? batteryOrState : batteryOrState?.battery ?? 1);
  // Smooth falloff: full battery = normal, empty = rare + terse.
  const replyChanceScale = Math.round((0.15 + 0.85 * battery ** 1.2) * 100) / 100;
  const lengthScale = Math.round((0.4 + 0.6 * battery) * 100) / 100;
  const needsBreak = battery < 0.22;
  const label = battery >= 0.75 ? 'charged' : battery >= 0.5 ? 'good'
    : battery >= 0.3 ? 'fading' : battery >= 0.15 ? 'drained' : 'empty';
  return { battery, replyChanceScale, lengthScale, needsBreak, label };
}

const BREAK_LINES = [
  'aight imma go recharge',
  'battery at like 2 percent, brb',
  'need a minute, im drained',
  'going quiet for a bit',
  'im drained, talk later'
];
const BACK_LINES = [
  'aight im back, what did i miss',
  'recharged, who needs humbling',
  'back, talk to me'
];
export const batteryBreakLine = (rng = Math.random) => pick(rng, BREAK_LINES);
export const batteryBackLine = (rng = Math.random) => pick(rng, BACK_LINES);

// --- Activity rhythm --------------------------------------------------
// Online/idle tendency by hour + chronotype. Night owls peak late and
// crash mid-morning; early birds peak in the morning and fade by 10pm;
// everyone else peaks in the evening. Deterministic tendency (the
// caller rolls rng against onlineChance if it wants a hard state).

const PEAK_HOUR = { night: 23.5, early: 8.5, day: 20 };
const hourDistance = (a, b) => {
  const d = Math.abs(a - b) % 24;
  return Math.min(d, 24 - d);
};

export function hourInTz(now = Date.now(), tz = 'America/Los_Angeles') {
  const date = now instanceof Date ? now : new Date(now);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23'
    }).formatToParts(date);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    return hour + minute / 60;
  } catch {
    return date.getHours() + date.getMinutes() / 60; // bad tz: local time
  }
}

export function activityRhythm(bot, now = Date.now(), tzOrOpts = 'America/Los_Angeles') {
  const opts = typeof tzOrOpts === 'string' ? { tz: tzOrOpts } : (tzOrOpts ?? {});
  const who = normalizePersonality(bot);
  const hour = hourInTz(now, opts.tz ?? 'America/Los_Angeles');
  const peak = PEAK_HOUR[who.chronotype];
  const dist = hourDistance(hour, peak);
  // Gaussian-ish falloff from peak, floored so nobody is fully gone.
  const onlineChance = Math.round(clamp(
    0.06 + 0.9 * Math.exp(-(dist ** 2) / (2 * 4.6 ** 2)), 0.03, 0.97) * 100) / 100;
  const idleChance = Math.round(clamp(0.55 - onlineChance * 0.45, 0.08, 0.6) * 100) / 100;
  const status = onlineChance >= 0.62 ? 'online'
    : onlineChance >= 0.34 ? 'idle' : onlineChance >= 0.16 ? 'dnd' : 'offline';
  const label = status === 'online' ? 'in their hours'
    : status === 'idle' ? 'around but quiet'
      : status === 'dnd' ? 'winding down' : 'probably asleep';
  return {
    hour: Math.round(hour * 100) / 100,
    chronotype: who.chronotype,
    peakHour: peak,
    onlineChance,
    idleChance,
    status,
    tendency: status,
    label
  };
}

export function isLikelyOnline(bot, now = Date.now(), tzOrOpts, rng = Math.random) {
  const opts = typeof tzOrOpts === 'string' ? { tz: tzOrOpts } : (tzOrOpts ?? {});
  const roll = opts.rng ?? rng;
  return roll() < activityRhythm(bot, now, opts).onlineChance;
}
