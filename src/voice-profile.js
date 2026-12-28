// Voice identity — pure, no I/O, no new deps.
//
// Every bot gets an individual TTS voice on the FREE stack by
// default: `lang` is a Google Translate TTS language code,
// `pitch`/`rate` are ffmpeg asetrate/atempo factors, `variant`
// is a treatment hint for the synth layer (standard/low/bright/
// flat/soft — e.g. lowpass, presence boost, flattened delivery,
// softer volume), and `energy`/`pauseMs` are pacing hints
// (volume/rate emphasis, gap before the next line). Nothing here
// names a paid voice: ElevenLabs/OpenAI only ever run when the
// owner deliberately keyed them in voice.js, and this profile
// still applies there as pitch/rate/lang where supported.
//
// Stored shape (what a parent may persist on bot.voice): a PARTIAL
// override, e.g. { pitch: 0.8, lang: 'en-GB' }. A stored preset is
// baked into the full preset values plus `preset`, so the owner
// can then tweak individual fields on top of it.
// voiceProfileFor(bot) merges: seeded identity (stable from bot
// id, label only as fallback, so renames keep the voice; stored
// personality archetype/traits bias the flavor) -> stored preset
// or seeded base -> stored field overrides -> legacy bot.pitch
// when no voice pitch/preset is stored.

import { clamp, hashSeed, seededRng } from './util.js';

export const VOICE_LANGS = Object.freeze([
  'en', 'en-US', 'en-GB', 'en-AU', 'en-IN',
  'es', 'fr', 'de', 'ja', 'ko', 'pt-BR', 'ar'
]);
export const DEFAULT_VOICE_LANG = 'en-US';
export const VOICE_VARIANTS = Object.freeze(
  ['standard', 'low', 'bright', 'flat', 'soft']);

const preset = (pitch, rate, lang, variant, energy, pauseMs, description) =>
  Object.freeze({ pitch, rate, lang, variant, energy, pauseMs, description });

export const VOICE_PRESETS = Object.freeze({
  deep: preset(0.72, 0.92, 'en-US', 'low', 0.35, 260, 'low and unhurried'),
  normal: preset(1, 1, 'en-US', 'standard', 0.5, 180, 'plain, middle of the road'),
  high: preset(1.32, 1.08, 'en-US', 'bright', 0.65, 120, 'bright and up a notch'),
  'robot-ish': preset(0.88, 0.94, 'en-GB', 'flat', 0.25, 320, 'flat, clipped, slightly off'),
  chill: preset(0.94, 0.88, 'en-AU', 'soft', 0.3, 340, 'soft, slow, unbothered'),
  hyper: preset(1.18, 1.28, 'en-US', 'bright', 0.95, 60, 'fast, bright, wired'),
  dry: preset(0.9, 0.96, 'en-GB', 'flat', 0.2, 420, 'flat, deadpan, long pauses'),
  warm: preset(1.04, 0.94, 'en-US', 'soft', 0.45, 240, 'soft, steady, easy to listen to')
});
export const VOICE_PRESET_IDS = Object.freeze(Object.keys(VOICE_PRESETS));

const PITCH_RANGE = [0.5, 1.8];
const RATE_RANGE = [0.6, 1.6];
const PAUSE_RANGE = [0, 1200];
const round3 = (n) => Math.round(n * 1000) / 1000;
const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');

// --- field parsing ---------------------------------------------------

const LANG_ALIASES = {
  english: 'en', american: 'en-US', british: 'en-GB',
  australian: 'en-AU', indian: 'en-IN', spanish: 'es',
  french: 'fr', german: 'de', japanese: 'ja', korean: 'ko',
  portuguese: 'pt-BR', arabic: 'ar'
};
const LANG_BY_SQUASH = new Map(VOICE_LANGS.map((l) => [squash(l), l]));

// Supported lang or null. Case/underscore tolerant ('EN_gb'),
// plus plain names ('british'). Unsupported -> null; callers
// decide between fallback (normalize) and error (set trait).
export function normalizeVoiceLang(value) {
  if (typeof value !== 'string') return null;
  const key = squash(value);
  return LANG_BY_SQUASH.get(key) ?? LANG_ALIASES[key] ?? null;
}

const PRESET_ALIASES = {
  robot: 'robot-ish', robotic: 'robot-ish', robotish: 'robot-ish',
  default: 'normal', plain: 'normal', low: 'deep', bass: 'deep',
  squeaky: 'high', bright: 'high', calm: 'chill', relaxed: 'chill',
  fast: 'hyper', wired: 'hyper', deadpan: 'dry', flat: 'dry',
  soft: 'warm', friendly: 'warm'
};
const PRESET_BY_SQUASH = new Map(VOICE_PRESET_IDS.map((id) => [squash(id), id]));

export function normalizeVoicePreset(value) {
  if (typeof value !== 'string') return null;
  const key = squash(value);
  return PRESET_BY_SQUASH.get(key) ?? PRESET_ALIASES[key] ?? null;
}

const VARIANT_ALIASES = {
  normal: 'standard', default: 'standard', none: 'standard',
  dark: 'low', deep: 'low', crisp: 'bright', high: 'bright',
  monotone: 'flat', robot: 'flat', gentle: 'soft', warm: 'soft'
};

export function normalizeVoiceVariant(value) {
  if (typeof value !== 'string') return null;
  const key = squash(value);
  if (VOICE_VARIANTS.includes(key)) return key;
  return VARIANT_ALIASES[key] ?? null;
}

// Numbers and numeric strings; optional unit suffix ('1.2x',
// '300ms', '0.3s' for pause). Garbage -> null, never thrown on.
function parseNumber(value, { seconds = false } = {}) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const m = value.trim().toLowerCase()
    .match(/^(-?\d+(?:\.\d+)?)\s*(x|ms|s|%)?$/);
  if (!m) return null;
  let n = Number(m[1]);
  if (seconds && m[2] === 's') n *= 1000;
  return Number.isFinite(n) ? n : null;
}

const clampPitch = (n) => round3(clamp(n, ...PITCH_RANGE));
const clampRate = (n) => round3(clamp(n, ...RATE_RANGE));
// Energy input is 0..1; values over 1 read as a percentage
// (80 -> 0.8), matching personality traits, then clamp. Internal
// computed energy clamps plainly (1.09 is max, not 1.09%).
const clampEnergy = (n) => round3(clamp(n > 1 ? n / 100 : n, 0, 1));
const clampEnergy01 = (n) => round3(clamp(n, 0, 1));
const clampPause = (n) => Math.round(clamp(n, ...PAUSE_RANGE));

const FIELD_ALIASES = {
  pitch: 'pitch',
  rate: 'rate', speed: 'rate',
  lang: 'lang', language: 'lang', locale: 'lang',
  variant: 'variant',
  preset: 'preset', voicepreset: 'preset',
  energy: 'energy',
  pausems: 'pauseMs', pause: 'pauseMs'
};

// Sanitize a stored voice override into canonical stored shape.
// A preset name (string raw, or raw.preset) bakes the preset
// values in; explicit fields then override them. Partial fields
// stay partial. Unsupported lang falls back to en-US (state
// files outlive code); other garbage fields are dropped.
// Empty/garbage -> {}. `bot` is accepted for signature symmetry.
export function normalizeVoiceProfile(raw, bot = null) {
  void bot;
  if (typeof raw === 'string') {
    const id = normalizeVoicePreset(raw);
    return id ? { preset: id, ...presetValues(id) } : {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const fields = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = FIELD_ALIASES[squash(key)];
    if (field && fields[field] === undefined) fields[field] = value;
  }

  const out = {};
  const presetId = normalizeVoicePreset(fields.preset);
  if (presetId) Object.assign(out, { preset: presetId }, presetValues(presetId));

  if (fields.pitch !== undefined) {
    const n = parseNumber(fields.pitch);
    if (n !== null) out.pitch = clampPitch(n);
  }
  if (fields.rate !== undefined) {
    const n = parseNumber(fields.rate);
    if (n !== null) out.rate = clampRate(n);
  }
  if (fields.lang !== undefined) {
    out.lang = normalizeVoiceLang(fields.lang) ?? DEFAULT_VOICE_LANG;
  }
  if (fields.variant !== undefined) {
    const v = normalizeVoiceVariant(fields.variant);
    if (v) out.variant = v;
  }
  if (fields.energy !== undefined) {
    const n = parseNumber(fields.energy);
    if (n !== null) out.energy = clampEnergy(n);
  }
  if (fields.pauseMs !== undefined) {
    const n = parseNumber(fields.pauseMs, { seconds: true });
    if (n !== null) out.pauseMs = clampPause(n);
  }
  return out;
}

function presetValues(id) {
  const { pitch, rate, lang, variant, energy, pauseMs } = VOICE_PRESETS[id];
  return { pitch, rate, lang, variant, energy, pauseMs };
}

// --- seeded identity -------------------------------------------------

const botIdOf = (bot) => (bot && typeof bot === 'object'
  ? bot.id ?? bot.botId ?? bot.discordId ?? bot.user?.id ?? null
  : null);
const botLabelOf = (bot) => (typeof bot === 'string' && bot.trim() ? bot.trim()
  : bot && typeof bot === 'object'
    ? String(bot.label ?? bot.displayName ?? bot.name ?? 'jarvis')
    : 'jarvis');
const storedOf = (bot) => normalizeVoiceProfile(
  bot && typeof bot === 'object' ? bot.voice ?? bot.voiceProfile : null, bot);

// Rename-safe seed: bot id when there is one, label only as the
// fallback (string bots, id-less records).
function seedOf(bot) {
  const id = botIdOf(bot);
  const key = id !== null && id !== undefined && String(id) !== ''
    ? `voice:id:${id}`
    : `voice:label:${botLabelOf(bot).toLowerCase()}`;
  return hashSeed(key);
}

// Stored personality archetype -> voice flavor. Mirrors the
// archetype energies in personality.js; only stored personality
// is read (never the label-seeded one) so renames stay safe.
const ARCHETYPE_VOICE = {
  chill: { preset: 'chill', energy: 0.35, pitchBias: -0.02 },
  hyper: { preset: 'hyper', energy: 0.95, pitchBias: 0.05 },
  dry: { preset: 'dry', energy: 0.25, pitchBias: -0.04 },
  'mean-girl': { preset: 'high', energy: 0.65, pitchBias: 0.08 },
  'gym-bro': { preset: 'deep', energy: 0.8, pitchBias: -0.06 },
  'anime-nerd': { preset: 'high', energy: 0.6, pitchBias: 0.07 },
  'quiet-observer': { preset: 'dry', energy: 0.15, pitchBias: -0.03 },
  instigator: { preset: 'hyper', energy: 0.85, pitchBias: 0.04 },
  'wholesome-real': { preset: 'warm', energy: 0.45, pitchBias: 0.02 },
  'degenerate-gamer': { preset: 'hyper', energy: 0.75, pitchBias: -0.02 }
};

function personalityOf(bot) {
  if (!bot || typeof bot !== 'object') {
    return { archetype: null, energy: null, mean: null, slang: null };
  }
  const p = bot.personality && typeof bot.personality === 'object'
    ? bot.personality : {};
  const rawArchetype = p.archetype ?? p.archetypeId
    ?? bot.archetype ?? bot.archetypeId ?? null;
  const archetype = typeof rawArchetype === 'string'
    ? rawArchetype.trim().toLowerCase().replace(/[\s_]+/g, '-')
    : null;
  const trait = (name) => {
    const n = parseNumber(p[name]);
    return n === null ? null : clampEnergy(n);
  };
  return {
    archetype: ARCHETYPE_VOICE[archetype] ? archetype : null,
    energy: trait('energy'),
    mean: trait('mean'),
    slang: trait('slang')
  };
}

// Seeded base flavor. Presets are the center of gravity; pitch,
// rate, lang, variant, energy and pause all jitter per bot so
// two bots on the same preset still sound like different people.
// Seeded lang stays an English variant (the lines are English);
// other langs are an owner choice via stored override/preset.
const SEEDED_PRESETS = [
  ['normal', 3], ['chill', 3], ['warm', 2], ['dry', 2],
  ['deep', 2], ['high', 1.5], ['hyper', 1.5], ['robot-ish', 1]
];
const SEEDED_LANGS = [
  ['en-US', 40], ['en-GB', 22], ['en-AU', 16], ['en-IN', 12], ['en', 10]
];

function weightedPick(rng, pairs) {
  const total = pairs.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng() * total;
  for (const [value, weight] of pairs) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return pairs[pairs.length - 1][0];
}

function seededProfile(bot, seed) {
  // Splitmix finalizer: FNV low bits cluster on similar ids.
  let mix = seed >>> 0;
  mix = Math.imul(mix ^ (mix >>> 16), 0x21f0aaad);
  mix = Math.imul(mix ^ (mix >>> 15), 0x735a2d97);
  mix = (mix ^ (mix >>> 15)) >>> 0;
  const rng = seededRng(mix ^ 0x766f6963); // 'voic'
  const personality = personalityOf(bot);
  const flavor = personality.archetype
    ? ARCHETYPE_VOICE[personality.archetype] : null;

  const presetId = flavor?.preset ?? weightedPick(rng, SEEDED_PRESETS);
  const base = VOICE_PRESETS[presetId];
  const jitter = (span) => (rng() * 2 - 1) * span;

  let pitch = base.pitch + jitter(0.13) + (flavor?.pitchBias ?? 0);
  if (personality.mean !== null) pitch -= (personality.mean - 0.5) * 0.06;

  let rate = base.rate + jitter(0.11);
  if (personality.energy !== null) rate += (personality.energy - 0.5) * 0.18;
  if (personality.slang !== null) rate += (personality.slang - 0.5) * 0.06;

  let energy = base.energy + jitter(0.14);
  if (flavor) energy = energy * 0.45 + flavor.energy * 0.55;
  if (personality.energy !== null) {
    energy = energy * 0.45 + personality.energy * 0.55;
  }

  let pauseMs = base.pauseMs + jitter(90);
  if (personality.energy !== null) pauseMs -= (personality.energy - 0.5) * 120;

  const lang = weightedPick(rng, SEEDED_LANGS);
  const variant = rng() < 0.55
    ? base.variant
    : VOICE_VARIANTS[Math.floor(rng() * VOICE_VARIANTS.length)
      % VOICE_VARIANTS.length];

  return {
    preset: presetId,
    pitch: clampPitch(pitch),
    rate: clampRate(rate),
    lang,
    variant,
    energy: clampEnergy01(energy),
    pauseMs: Math.round(clamp(pauseMs, 30, PAUSE_RANGE[1]) / 10) * 10
  };
}

// Full resolved voice for a bot record (or label string):
// { preset, pitch, rate, lang, variant, energy, pauseMs,
//   label, seed, stored }
// Stored overrides merge over the seeded identity; a stored
// preset replaces the seeded base with exact preset values
// (plus any explicit stored tweaks). Legacy bot.pitch is honored
// as a pitch override only when no voice pitch/preset is stored,
// so applying a preset actually changes the pitch.
export function voiceProfileFor(bot) {
  const seed = seedOf(bot);
  const stored = storedOf(bot);
  const resolved = stored.preset
    ? { preset: stored.preset, ...presetValues(stored.preset) }
    : seededProfile(bot, seed);
  for (const field of ['pitch', 'rate', 'lang', 'variant', 'energy', 'pauseMs']) {
    if (stored[field] !== undefined) resolved[field] = stored[field];
  }
  if (stored.pitch === undefined && bot && typeof bot === 'object') {
    const legacy = parseNumber(bot.pitch);
    if (legacy !== null) resolved.pitch = clampPitch(legacy);
  }
  return { ...resolved, label: botLabelOf(bot), seed, stored };
}

// --- setting traits --------------------------------------------------

const TRAIT_ALIASES = {
  pitch: 'pitch',
  rate: 'rate', speed: 'rate',
  lang: 'lang', language: 'lang', locale: 'lang',
  variant: 'variant',
  energy: 'energy',
  pause: 'pauseMs', pausems: 'pauseMs',
  preset: 'preset', voicepreset: 'preset'
};
const RESET_WORDS = new Set(['reset', 'clear', 'default', 'seeded', 'none', 'auto']);

// Set one voice trait on a bot's stored voice. Returns
// { ok, voice (new stored shape), error } and never mutates the
// bot — the caller persists `voice`. Applying a preset replaces
// the stored shape with preset + preset values (tweak after).
// Value 'reset' (or preset 'reset') clears back to the seeded
// identity / preset base. Numeric values clamp to range;
// unknown trait/preset/lang/variant and non-numbers error dry.
export function setVoiceTrait(bot, trait, value) {
  const current = storedOf(bot);
  const fail = (error) => ({ ok: false, voice: current, error });
  const field = TRAIT_ALIASES[squash(trait)];
  if (!field) {
    return fail(`unknown voice trait "${trait}" (try: preset, pitch, rate, lang, variant, energy, pause)`);
  }
  const isReset = typeof value === 'string'
    && RESET_WORDS.has(value.trim().toLowerCase());

  if (field === 'preset') {
    if (isReset) return { ok: true, voice: {}, error: null };
    const id = normalizeVoicePreset(value);
    if (!id) {
      return fail(`unknown voice preset "${value}" (try: ${VOICE_PRESET_IDS.join(', ')})`);
    }
    return { ok: true, voice: { preset: id, ...presetValues(id) }, error: null };
  }

  if (isReset) {
    const next = { ...current };
    delete next[field];
    // Re-normalize so a preset base refills its own field.
    return { ok: true, voice: normalizeVoiceProfile(next, bot), error: null };
  }

  const next = { ...current };
  if (field === 'lang') {
    const lang = normalizeVoiceLang(value);
    if (!lang) {
      return fail(`lang must be one of: ${VOICE_LANGS.join(', ')}`);
    }
    next.lang = lang;
  } else if (field === 'variant') {
    const variant = normalizeVoiceVariant(value);
    if (!variant) {
      return fail(`variant must be one of: ${VOICE_VARIANTS.join(', ')}`);
    }
    next.variant = variant;
  } else {
    const n = parseNumber(value, { seconds: field === 'pauseMs' });
    if (n === null) {
      const name = field === 'pauseMs' ? 'pause' : field;
      return fail(`${name} must be a number, got "${value}"`);
    }
    if (field === 'pitch') next.pitch = clampPitch(n);
    else if (field === 'rate') next.rate = clampRate(n);
    else if (field === 'energy') next.energy = clampEnergy(n);
    else next.pauseMs = clampPause(n);
  }
  return { ok: true, voice: normalizeVoiceProfile(next, bot), error: null };
}

// One dry line for panel/command output. Accepts a resolved
// profile, a stored voice shape, or a bot record/string.
export function describeVoiceProfile(profileOrBot) {
  const looksResolved = profileOrBot && typeof profileOrBot === 'object'
    && Number.isFinite(profileOrBot.pitch)
    && Number.isFinite(profileOrBot.rate)
    && typeof profileOrBot.lang === 'string';
  const p = looksResolved
    ? { ...VOICE_PRESETS.normal, preset: 'normal', ...normalizeVoiceProfile(profileOrBot),
        label: profileOrBot.label }
    : voiceProfileFor(profileOrBot);
  const parts = [
    p.label ? `${p.label} — ${p.preset}` : p.preset,
    `pitch ${Number(p.pitch).toFixed(2)}`,
    `rate ${Number(p.rate).toFixed(2)}`,
    `${p.lang}/${p.variant}`,
    `energy ${Math.round(p.energy * 100)}%`,
    `pause ${p.pauseMs}ms`
  ];
  return parts.join(', ');
}

// --- spoken text -----------------------------------------------------

const EXPANSIONS = {
  ngl: 'not gonna lie', fr: 'for real', frfr: 'for real',
  tbh: 'to be honest', idk: "i don't know", imo: 'in my opinion',
  imho: 'in my opinion', rn: 'right now', btw: 'by the way',
  omw: 'on my way', wyd: 'what are you doing', hbu: 'how about you',
  bc: 'because', bcz: 'because', pls: 'please', plz: 'please',
  thx: 'thanks', ty: 'thank you', vc: 'voice chat',
  vcs: 'voice chats', dm: 'DM', dms: 'DMs', gc: 'group chat',
  irl: 'in real life', brb: 'be right back', gtg: 'got to go',
  afk: 'away from keyboard', asap: 'as soon as possible',
  fyi: 'for your information', ikr: 'i know right',
  ofc: 'of course', prolly: 'probably', istg: 'i swear',
  u: 'you', smh: ''
};
// After 'ur', these read as "you are"; anything else is "your".
const UR_YOU_ARE = new Set(('going gonna so not never always just really '
  + 'actually probably still already welcome right wrong late early funny '
  + 'dumb stupid cooked done good bad ok okay sure serious kidding joking '
  + 'lying tripping better worse first last back home here there online '
  + 'offline awake asleep dead alive ready safe free busy tired hungry mad '
  + 'upset invited buggin wild crazy').split(' '));

const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{20E3}]/gu;

// Turn a chat line into something safe to say out loud, or ''
// when nothing speakable survives. Strips mentions, channel/role
// refs, urls, code, markdown and emoji (a whole line of skull/
// crying emoji becomes a short 'ha'; inline they just vanish),
// expands slang abbreviations, keeps numbers, collapses repeats,
// and caps length at a sentence/word boundary. Link-only,
// ping-only and code-only lines return ''.
export function spokenText(text, { maxChars = 180 } = {}) {
  const cap = Math.floor(Number(maxChars));
  if (!Number.isFinite(cap) || cap <= 0) return '';
  let out = String(text ?? '').trim();
  if (!out) return '';

  // Whole line is just skull/crying emoji: one short laugh.
  if (/^[💀😭][💀😭\s.!?]*$/u.test(out)) return 'ha'.slice(0, cap);

  out = out
    .replace(/```[\s\S]*?(?:```|$)/g, ' ') // fenced code: never spoken
    .replace(/`[^`]*`/g, ' ') // inline code
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // markdown image
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // markdown link: keep text
    .replace(/<a?:\w+:\d+>/g, ' ') // custom emoji
    .replace(/<[@#][!&]?\d+>/g, ' ') // mentions, roles, channels
    .replace(/<\/[\w -]+:\d+>/g, ' ') // slash-command mentions
    .replace(/<t:\d+(?::[a-zA-Z])?>/g, ' ') // timestamps
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    .replace(/\b[\w-]+@[\w-]+\.[\w.]+\b/g, ' ') // emails
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/\S*)?/g, ' ') // IPs
    .replace(/\b[\w-]+\.(?:com|gg|net|org|io|co|tv|me|xyz|app|dev|site|link|live|online|info|biz)(?:\/\S*)?/gi, ' ')
    .replace(/@(everyone|here)\b/gi, ' ')
    .replace(/@[\w.]+/g, ' ') // plain @username pings
    .replace(/:[a-z0-9_+-]+:/gi, ' ') // :emoji_shortcode:
    .replace(/\|\|/g, ' ') // spoiler bars, keep the text
    .replace(/~~/g, ' ')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/[*_~]/g, ' ');

  // Line structure: drop quote/header/bullet markers, join lines
  // as sentences so TTS pauses instead of running them together.
  out = out.split(/\n+/)
    .map((line) => line.replace(/^\s*(?:>\s?|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, '').trim())
    .filter(Boolean)
    .join('. ');

  out = out
    .replace(EMOJI_RE, ' ')
    .replace(/(?:^|\s)[:;]-?[)D(Pp\/\\|](?=\s|$|[.!?])/g, ' ') // emoticons
    .replace(/[’‘]/g, "'")
    .replace(/["“”«»]/g, ' ')
    .replace(/\bw\/o\b/gi, 'without')
    .replace(/\bw\//gi, 'with ')
    .replace(/&/g, ' and ')
    .replace(/\s[—–-]\s/g, ', ')
    .replace(/[()[\]{}<>\\^|=+#]/g, ' ')
    .replace(/\//g, ' ');

  // 'ur' by context, then the abbreviation table. Laughs become
  // one light 'ha'; elongated forms (lmaooo, lolll) count too.
  out = out.replace(/\bur\s+([a-z']+)/gi, (m, next) => {
    const word = next.toLowerCase();
    return `${UR_YOU_ARE.has(word) || word.endsWith('ing') ? 'you are' : 'your'} ${next}`;
  });
  out = out.replace(/\b(lmao+|lmfao+|lol+|rofl)\b/gi, 'ha');
  out = out.replace(
    /\b(ngl|frfr|fr|tbh|idk|imho|imo|rn|btw|omw|wyd|hbu|bcz|bc|pls|plz|thx|ty|vcs|vc|dms|dm|gc|irl|brb|gtg|afk|asap|fyi|ikr|ofc|prolly|istg|smh|u)\b/gi,
    (m) => EXPANSIONS[m.toLowerCase()] ?? m);

  out = out
    .replace(/([a-z])\1{2,}/gi, '$1$1') // soooo -> soo
    .replace(/\b(\w+)(?:\s+\1\b){2,}/gi, '$1 $1') // no no no no -> no no
    .replace(/\bha(?:\s+ha\b)+/gi, 'ha')
    .replace(/([.!?])\1+/g, '$1') // !!! -> !, ... -> .
    .replace(/([!?])[!?]+/g, '$1')
    .replace(/,{2,}/g, ',')
    .replace(/\s+([,.!?;:])/g, '$1')
    // Space after punctuation, but never inside numbers (3.5, 1,000, 3:30).
    .replace(/([a-z])([,.!?;:])(?=[a-z0-9])/gi, '$1$2 ')
    .replace(/([0-9])([!?;:])(?=[a-z])/gi, '$1$2 ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.!?;:]+/, '')
    .replace(/[\s,;:]+$/, '')
    .trim();

  if (!/[\p{L}\p{N}]/u.test(out)) return '';
  if (out.length <= cap) return out;

  // Cap at a sentence boundary when one lands late enough to
  // keep the thought, else at the last word boundary. A single
  // over-long token (hash, id) is not speakable at all.
  const window = out.slice(0, cap + 1);
  const sentenceEnd = Math.max(
    window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
  if (sentenceEnd >= cap * 0.6) return out.slice(0, sentenceEnd + 1).trim();
  const wordEnd = window.lastIndexOf(' ');
  if (wordEnd <= 0) return '';
  return out.slice(0, wordEnd).replace(/[\s,;:]+$/, '').trim();
}

// --- speech lock -----------------------------------------------------

// Priority numbers: higher speaks sooner. Owner-commanded lines
// jump everything, the leader jumps regular bots, an acting
// leader sits between. Flags combine by max, never stack.
export function speechPriority(flags = {}) {
  const f = typeof flags === 'string' ? { [flags]: true } : flags ?? {};
  let priority = 0;
  if (f.actingLeader || f.isActingLeader) priority = Math.max(priority, 60);
  if (f.leader || f.isLeader) priority = Math.max(priority, 80);
  if (f.ownerCommand || f.owner) priority = Math.max(priority, 100);
  return priority;
}

// One speaker per voice channel, pure queue logic (no timers,
// no I/O): the runtime speaks when its entry is granted and
// calls release when done, which promotes the next entry.
// Higher priority jumps the queue (FIFO within a priority) but
// never preempts whoever is already speaking. Locks and queued
// entries go stale after staleMs (default 30s) so a crashed
// speaker or a minutes-old line cannot block the channel.
//
// acquire({ guildId, channelId, botId, priority, now }) ->
//   { ok, granted, queued, position, token, key, guildId,
//     channelId, botId, priority, queuedAt, acquiredAt, expiresAt }
//   position 0 = speaking now, 1.. = place in queue. Re-acquiring
//   for the same bot+channel returns the existing entry (priority
//   only upgrades). Snapshots, not live objects: check promotion
//   via release().next or current(channelId).
// release(tokenOrKey, now?) -> { ok, released, next, error }
//   Accepts the token string, an acquire() result, a
//   { channelId, botId } key object, or a "channelId:botId" key.
//   Releasing the speaker promotes the queue head into `next`.
// current(channelId, now?) -> speaking entry snapshot or null.
// queueLength(channelId?, now?) -> waiting count (one channel,
//   or all channels when omitted).
// clear(channelId?) -> entries removed (one channel or all).
export function createSpeechLock({ now = null, staleMs = 30000, maxQueue = 32 } = {}) {
  const channels = new Map(); // channelId -> { current, queue: [] }
  let seq = 0;
  let tokenSeq = 0;

  const resolveNow = (explicit) => {
    const n = typeof explicit === 'object' && explicit !== null
      ? explicit.now : explicit;
    if (Number.isFinite(n)) return n;
    if (typeof now === 'function') return now();
    if (Number.isFinite(now)) return now;
    return Date.now();
  };
  const stateFor = (channelId) => {
    let state = channels.get(channelId);
    if (!state) {
      state = { current: null, queue: [] };
      channels.set(channelId, state);
    }
    return state;
  };
  const snapshot = (entry, position) => (entry ? {
    ok: true,
    granted: entry.granted,
    queued: !entry.granted,
    position,
    token: entry.token,
    key: entry.key,
    guildId: entry.guildId,
    channelId: entry.channelId,
    botId: entry.botId,
    priority: entry.priority,
    queuedAt: entry.queuedAt,
    acquiredAt: entry.acquiredAt,
    expiresAt: entry.expiresAt
  } : null);
  const positionOf = (state, entry) => (state.current === entry
    ? 0 : state.queue.indexOf(entry) + 1);

  // Drop stale queued entries; promote the head when free.
  // Queue freshness is judged at `freshAt` (when the channel
  // actually freed up), so a late check does not punish entries
  // that were fresh when their turn came.
  function promote(state, at, freshAt = at) {
    state.queue = state.queue.filter(
      (entry) => freshAt - entry.queuedAt < staleMs);
    if (state.current || !state.queue.length) return null;
    const next = state.queue.shift();
    next.granted = true;
    next.acquiredAt = at;
    next.expiresAt = at + staleMs;
    state.current = next;
    return next;
  }
  // Expire a stale speaker, then promote whoever is next.
  function prune(state, at) {
    let freedAt = at;
    if (state.current && at >= state.current.expiresAt) {
      freedAt = state.current.expiresAt;
      state.current = null;
    }
    return promote(state, at, freedAt);
  }

  function acquire(request = {}) {
    const { guildId = null, channelId, botId } = request ?? {};
    if (!channelId || !botId) {
      return {
        ok: false, granted: false, queued: false, position: -1,
        token: null, key: null, guildId, channelId: channelId ?? null,
        botId: botId ?? null, priority: 0, queuedAt: null,
        acquiredAt: null, expiresAt: null,
        error: 'channelId and botId required'
      };
    }
    const at = resolveNow(request.now);
    const priority = Number.isFinite(request.priority) ? request.priority : 0;
    const state = stateFor(String(channelId));
    prune(state, at);

    const existing = state.current?.botId === String(botId)
      ? state.current
      : state.queue.find((entry) => entry.botId === String(botId));
    if (existing) {
      if (existing.granted) {
        existing.expiresAt = at + staleMs; // speaking again: extend
      } else if (priority > existing.priority) {
        existing.priority = priority;
        state.queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
      }
      return snapshot(existing, positionOf(state, existing));
    }

    if (state.current && state.queue.length >= maxQueue) {
      return {
        ok: false, granted: false, queued: false, position: -1,
        token: null, key: `${channelId}:${botId}`, guildId,
        channelId: String(channelId), botId: String(botId), priority,
        queuedAt: at, acquiredAt: null, expiresAt: null,
        error: 'speech queue full'
      };
    }

    const entry = {
      token: `spk_${++tokenSeq}_${channelId}_${botId}`,
      key: `${channelId}:${botId}`,
      guildId,
      channelId: String(channelId),
      botId: String(botId),
      priority,
      seq: ++seq,
      queuedAt: at,
      acquiredAt: null,
      expiresAt: null,
      granted: false
    };
    if (!state.current) {
      entry.granted = true;
      entry.acquiredAt = at;
      entry.expiresAt = at + staleMs;
      state.current = entry;
      return snapshot(entry, 0);
    }
    const insertAt = state.queue.findIndex((e) => e.priority < priority);
    if (insertAt === -1) state.queue.push(entry);
    else state.queue.splice(insertAt, 0, entry);
    return snapshot(entry, positionOf(state, entry));
  }

  function findEntry(tokenOrKey) {
    if (!tokenOrKey) return null;
    if (typeof tokenOrKey === 'object') {
      if (tokenOrKey.token) return findEntry(String(tokenOrKey.token));
      if (tokenOrKey.channelId && tokenOrKey.botId) {
        return findEntry(`${tokenOrKey.channelId}:${tokenOrKey.botId}`);
      }
      return null;
    }
    const needle = String(tokenOrKey);
    for (const state of channels.values()) {
      if (state.current
        && (state.current.token === needle || state.current.key === needle)) {
        return { state, entry: state.current };
      }
      const queued = state.queue.find(
        (entry) => entry.token === needle || entry.key === needle);
      if (queued) return { state, entry: queued };
    }
    return null;
  }

  function release(tokenOrKey, explicitNow) {
    const found = findEntry(tokenOrKey);
    if (!found) {
      return { ok: false, released: null, next: null, error: 'unknown speech token' };
    }
    const at = resolveNow(explicitNow);
    const { state, entry } = found;
    const released = snapshot(entry, positionOf(state, entry));
    let next = null;
    if (state.current === entry) {
      state.current = null;
      next = promote(state, at);
    } else {
      state.queue = state.queue.filter((e) => e !== entry);
    }
    if (!state.current && !state.queue.length) {
      channels.delete(entry.channelId);
    }
    return {
      ok: true,
      released,
      next: next ? snapshot(next, 0) : null,
      error: null
    };
  }

  function current(channelId, explicitNow) {
    if (!channelId) return null;
    const state = channels.get(String(channelId));
    if (!state) return null;
    prune(state, resolveNow(explicitNow));
    return snapshot(state.current, 0);
  }

  function queueLength(channelId, explicitNow) {
    const at = resolveNow(explicitNow);
    if (!channelId) {
      let total = 0;
      for (const state of channels.values()) {
        prune(state, at);
        total += state.queue.length;
      }
      return total;
    }
    const state = channels.get(String(channelId));
    if (!state) return 0;
    prune(state, at);
    return state.queue.length;
  }

  function clear(channelId) {
    if (!channelId) {
      let removed = 0;
      for (const state of channels.values()) {
        removed += (state.current ? 1 : 0) + state.queue.length;
      }
      channels.clear();
      return removed;
    }
    const state = channels.get(String(channelId));
    if (!state) return 0;
    const removed = (state.current ? 1 : 0) + state.queue.length;
    channels.delete(String(channelId));
    return removed;
  }

  return { acquire, release, current, queueLength, clear };
}

// --- voice test line -------------------------------------------------

const TEST_LINES = {
  deep: ['yeah. this is the voice.', 'heard. moving on.', '{label}. low enough.'],
  normal: ['yeah, i can hear myself. unfortunate.', 'voice works. thats the update.', '{label}. still here.'],
  high: ['okay thats higher than expected.', 'yeah i hear it too.', 'voice check. dont start.'],
  'robot-ish': ['voice online. enthusiasm not found.', 'audio confirmed. feelings pending.', 'this is the voice. deal with it.'],
  chill: ['yeah im here. no rush.', 'voice works. we good.', 'heard you. chilling.'],
  hyper: ['WAIT. voice works.', 'okay okay im here, what happened', 'talking now. nobody panic'],
  dry: ['noted. voice works.', 'riveting. anyway, im here.', 'sure. this is the voice.'],
  warm: ['yeah, im here. you good?', 'voice works. take your time.', 'heard you. go ahead.']
};
const ARCHETYPE_TEST_LINES = {
  chill: TEST_LINES.chill,
  hyper: TEST_LINES.hyper,
  dry: TEST_LINES.dry,
  'mean-girl': ['be so for real, this is the voice', 'oh. i can talk now. interesting', 'voice works. dont make it weird'],
  'gym-bro': ['voice works. light weight', 'yeah im here. protein first', '{label}. one more rep'],
  'anime-nerd': ['voice works. the manga did it better', 'yeah im here. that arc tho', 'audio confirmed. sub over dub'],
  'quiet-observer': ['mm. voice works.', 'saw that coming. anyway', 'yeah. im here.'],
  instigator: ['say it with your chest. i can hear you', 'voice works. defend that take', 'im here now. chat he said what'],
  'wholesome-real': TEST_LINES.warm,
  'degenerate-gamer': ['voice works. queue it', 'one more game. also i can talk', 'yeah im here. my teammates sold']
};

// Short dry line to hear the voice with, flavored by stored
// personality archetype when there is one, else by voice preset.
// Stable per bot without an rng; pass a function (or seed) to vary.
export function voiceTestLine(bot, rng = null) {
  const profile = bot && typeof bot === 'object'
    && bot.preset && bot.seed !== undefined && bot.stored !== undefined
    ? bot : voiceProfileFor(bot);
  const { archetype } = personalityOf(bot);
  const pool = (archetype && ARCHETYPE_TEST_LINES[archetype])
    || TEST_LINES[profile.preset] || TEST_LINES.normal;
  const roll = typeof rng === 'function'
    ? rng()
    : seededRng(rng === null || rng === undefined ? profile.seed : rng)();
  const line = pool[Math.floor(roll * pool.length) % pool.length];
  return line.replaceAll('{label}', profile.label ?? 'jarvis');
}
