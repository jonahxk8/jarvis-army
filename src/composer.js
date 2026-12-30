// Planner + composer — pure, no I/O, no imports.
//
// The local human engine's mouth. planResponse() decides WHAT kind
// of move a bot makes (answer / ack / react / ask / joke / disagree
// / support / silence); composeReply() turns that plan into actual
// chat text by composing human-written fragments — openers, cores,
// closers — per speech act, stance, subject kind and persona.
//
// Why this exists: the old generation slotted a topic noun into a
// handful of take templates, so every opinion came out as one of
// the same few shapes, factual answers grew random slang tails,
// and acknowledgements looped forever ("ok" -> "bet" -> "ok" ->
// "bet"). Rules baked in here, non-negotiable:
//
//   1. The dead template families are banned at the candidate
//      filter (see BANNED_PATTERNS) — they can never be emitted,
//      no matter what the banks or slots contain.
//   2. A factual answer is emitted clean, exactly as supplied,
//      single part, no opener, no tail, no personality seasoning.
//      If no answer was supplied the bot admits it short instead
//      of inventing one.
//   3. Acks are short, varied, and terminal: an ack answering an
//      ack is silence. Ambient filler is silence. The loop dies.
//   4. Anti-repeat is shared across bots: context.recentLines may
//      carry raw lines or fingerprints from ANY bot in the room;
//      exact matches and same-skeleton matches are excluded.
//   5. Length mirrors the incoming message; personality (archetype
//      / dialect / mean / energy / typing) bends selection and
//      surface form, never the facts.
//
// Input shapes are deliberately tolerant — the discourse layer is
// still settling, so fields are read under their common aliases:
//
//   discourse: string, or {
//     text|message|content, intent|kind|speechAct|category,
//     topic|subject|entity, subjectKind|kind ('person'|'thing'),
//     pronoun, number ('singular'|'plural'), claim|proposition,
//     stance|opinion (-1..1 or 'agree'|'disagree'|'mixed'|...),
//     mood|emotion|sentiment, answer|fact|factualAnswer|knowledge,
//     answerBool|verdict, choice|pick, options, reason, aspect,
//     directed|addressed|mentioned, ambient, speaker|author|name,
//     isQuestion|questionType, risk
//   }
//   context: {
//     personality|persona|bot {archetype, dialect, mean, energy,
//       slang, profanity, typing, length, humor, address},
//     archetype|dialect|mean|energy (flat overrides also read),
//     recentLines: [string | {text|line|fingerprint, act, botId}],
//     history|recentMessages, lastAct, consecutiveAcks,
//     addressed|directed|ambient, familiarity, stance,
//     botId|id|label, rng, seed, now
//   }
//
// Determinism: pass context.rng (function) or context.seed
// (number|string) for reproducible output; otherwise Math.random.

export const ACTS = Object.freeze([
  'answer', 'ack', 'react', 'ask', 'joke', 'disagree', 'support',
  'silence'
]);

// The dead families. Filtered out of every candidate pool, and
// exported so integration/tests can audit any other bank with the
// same list. Note "cooked" and "whatever" are banned outright in
// generated lines — they were the tail-garbage tells.
export const BANNED_PATTERNS = Object.freeze([
  ['mixed-on template', /\bmixed on\b/i],
  ['is-whatever template', /\bis whatever\b|\bwhatever\b/i],
  ['eh-X-boy template', /\beh\b[^.!?]*\bboy\b/i],
  ['X-explain template', /\bexplain\b/i],
  ['yeah-cooked tail', /\bcooked\b/i],
  ['topic-depends template', /\bdepends\b[^.!?]*\bhonestly\b/i],
  ['corny dead slang',
    /\b(rizz|slay|bussin|sheesh|demure|periodt|bruh|vibe check|no cap|its giving|it's giving|skibidi|gyatt|fanum|yeet|dab|on fleek|pookie)\b/i],
  ['motivational poster',
    /\b(you got this|believe in yourself|dream big|never give up|stay positive|good vibes only|sending strength)\b/i],
  ['assistant voice',
    /\b(as an ai|i understand your|great question|happy to help|let me know if|feel free to|in conclusion|furthermore|moreover)\b/i],
  ['self-explaining',
    /\b(the reason i said|to be clear|just to clarify|what i meant was)\b/i],
  ['formulaic take',
    /\b(holds up|talk rn is wild|defend that|standing on that|hits different|die on this hill|touch grass|main character energy|side quest)\b/i],
  ['sincere mid', /\bmid\b(?![-\s](game|sentence|day|night))/i],
  ['party emoji', /🎉|✨|🌟|🥳/],
  ['delimiter leak', /\|\|\|/],
  ['slot leak', /\{[a-z]+\}/i]
]);

const BANNED_TRIGGER =
  /mixed|whatever|explain|cooked|depends|rizz|slay|bussin|sheesh|demure|periodt|bruh|vibe check|no cap|giving|skibidi|gyatt|fanum|yeet|dab|fleek|pookie|believe|dream big|never give up|stay positive|good vibes|sending strength|as an ai|understand your|great question|happy to help|let me know|feel free|in conclusion|furthermore|moreover|reason i said|to be clear|just to clarify|what i meant|holds up|talk rn|defend that|standing on|hits different|die on|touch grass|main character|side quest|\bmid\b|🎉|✨|🌟|🥳|\|\|\||\{[a-z]+\}|\beh\b[^.!?]*\bboy\b/i;

export function isBannedLine(text) {
  const t = String(text ?? '');
  if (!BANNED_TRIGGER.test(t)) return false;
  return BANNED_PATTERNS.some(([, re]) => re.test(t));
}

// --- small utils ---------------------------------------------------

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const isObj = (v) => v != null && typeof v === 'object';
const str = (v) => (v == null ? '' : String(v)).trim();
const wordCount = (t) => str(t).split(/\s+/).filter(Boolean).length;

function hashString(s) {
  let h = 2166136261;
  const text = String(s ?? '');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// mulberry32 — tiny deterministic rng for seed-based composition.
function rngFromSeed(seed) {
  let a = hashString(seed) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resolveRng(context, plan) {
  if (typeof context?.rng === 'function') return context.rng;
  if (typeof plan?.rng === 'function') return plan.rng;
  const seed = context?.seed ?? plan?.seed;
  if (seed != null) return rngFromSeed(seed);
  return Math.random;
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

function shuffled(rng, arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Fingerprint = the normalized line itself (readable, stable,
// comparable across bots). Skeleton additionally drops the topic
// words and filler so "nah drake clears" and "nah kendrick clears"
// count as the same move from a different bot.
export function fingerprintLine(text) {
  const raw = str(text).toLowerCase();
  // ASCII fast path (the overwhelmingly common case in chat);
  // unicode letters survive via the slow path.
  if (!/[^\x00-\x7F]/.test(raw)) {
    return raw.replace(/<@!?\d+>/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return raw.replace(/<@!?\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const SKELETON_FILLER = new Set([
  'nah', 'yeah', 'yea', 'fr', 'lowkey', 'deadass', 'honestly', 'ngl',
  'bro', 'fam', 'twin', 'gang', 'bestie', 'tho', 'though', 'rn',
  'like', 'just', 'actually', 'really', 'so', 'well', 'ok', 'okay',
  'aight', 'ight', 'word', 'lmao', 'lol'
]);

let skeletonClauseCache = null;
const skeletonCache = new Map();
export function skeletonLine(text, topic = '') {
  const cacheKey = `${topic}\n${text}`;
  const cached = skeletonCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const result = computeSkeleton(text, topic);
  if (skeletonCache.size > 4000) skeletonCache.clear();
  skeletonCache.set(cacheKey, result);
  return result;
}

function computeSkeleton(text, topic = '') {
  const topicWords = new Set(fingerprintLine(topic).split(' ')
    .filter(Boolean));
  let line = str(text);
  // Strip a leading opinion opener clause ("honestly, ...",
  // "listen, ...") and a trailing closer clause ("..., fight me")
  // so the same core with different dressing still counts as the
  // same move when another bot already said it.
  if (!skeletonClauseCache) {
    const openers = new Set(FRAGMENT_BANKS.opinionOpeners
      .map((o) => fingerprintLine(o)));
    const closers = new Set(FRAGMENT_BANKS.opinionClosers
      .map((c) => fingerprintLine(c)));
    skeletonClauseCache = {
      openers, closers,
      openerSeqs: [...openers].map((o) => o.split(' '))
        .sort((a, b) => b.length - a.length),
      closerSeqs: [...closers].map((c) => c.split(' '))
        .sort((a, b) => b.length - a.length)
    };
  }
  const { openers, closers, openerSeqs, closerSeqs } =
    skeletonClauseCache;
  const clauses = line.split(/,\s+/);
  if (clauses.length > 1 && openers.has(fingerprintLine(clauses[0]))) {
    clauses.shift();
  }
  if (clauses.length > 1
    && closers.has(fingerprintLine(clauses[clauses.length - 1]))) {
    clauses.pop();
  }
  line = clauses.join(' ');
  let words = fingerprintLine(line).split(' ').filter(Boolean);
  for (const seq of openerSeqs) {
    if (seq.length && seq.every((w, i) => words[i] === w)
      && words.length > seq.length) { words = words.slice(seq.length); break; }
  }
  for (const seq of closerSeqs) {
    if (seq.length
      && seq.every((w, i) => words[words.length - seq.length + i] === w)
      && words.length > seq.length) {
      words = words.slice(0, words.length - seq.length); break;
    }
  }
  return words
    .filter((w) => w && !SKELETON_FILLER.has(w) && !topicWords.has(w))
    .join(' ');
}

function recentFingerprints(context, topic) {
  const raw = [
    ...(Array.isArray(context?.recentLines) ? context.recentLines : []),
    ...(Array.isArray(context?.recentBotLines)
      ? context.recentBotLines : [])
  ];
  const exact = new Set();
  const skeletons = new Set();
  const acts = [];
  for (const entry of raw) {
    const text = typeof entry === 'string'
      ? entry
      : str(entry?.fingerprint ?? entry?.text ?? entry?.line
        ?? entry?.content);
    if (text) {
      exact.add(fingerprintLine(text));
      const sk = skeletonLine(text, topic);
      if (sk) skeletons.add(sk);
    }
    if (isObj(entry) && entry.act) acts.push(String(entry.act));
  }
  return { exact, skeletons, acts, count: raw.length };
}

// --- grammar agreement ---------------------------------------------
// Subject resolution: pronoun, be/have/do verbs, possessive and
// a/an all agree with number and kind. "the raptors" -> they/are;
// "she" -> she/is/her; "drake" (person) -> he/is by default only
// when a pronoun was supplied or the name reads as a person and
// discourse says so — otherwise neutral "they" for people, "it"
// for things, so we never guess a gender we weren't given.

export function articleFor(word) {
  const w = str(word).toLowerCase();
  if (/^(hour|honest|honor|heir)/.test(w)) return 'an';
  if (/^(uni|use|user|euro|one|once)/.test(w)) return 'a';
  return /^[aeiou]/.test(w) ? 'an' : 'a';
}

const PLURAL_HINT =
  /\b(they|them|those|these|people|guys|fans|kids|boys|girls|men|women|children)\b/;

function resolveSubject(discourse) {
  const rawTopic = str(discourse.topic);
  const kind = discourse.subjectKind
    ?? (discourse.pronoun && discourse.pronoun !== 'it'
      ? 'person' : null)
    ?? 'thing';
  let number = discourse.number ?? null;
  if (!number) {
    const t = rawTopic.toLowerCase();
    if (PLURAL_HINT.test(t)) number = 'plural';
    else if ((/^the\s/.test(t) && /[a-z]s$/.test(t)
        && !/(ss|us|is|news|series|species)$/.test(t))
      || /(ies|oes|ches|shes|sses|xes|zes)$/.test(t)) {
      number = 'plural';
    }
    else number = 'singular';
  }
  let pronoun = str(discourse.pronoun).toLowerCase() || null;
  if (!pronoun) {
    pronoun = number === 'plural' ? 'they'
      : kind === 'person' ? 'they' : 'it';
  }
  const pluralVerb = number === 'plural' || pronoun === 'they';
  const possessive = {
    he: 'his', she: 'her', they: 'their', it: 'its', you: 'your',
    i: 'my', we: 'our'
  }[pronoun] ?? 'their';
  const object = {
    he: 'him', she: 'her', they: 'them', it: 'it', you: 'you',
    i: 'me', we: 'us'
  }[pronoun] ?? 'them';
  return {
    topic: rawTopic,
    kind,
    number,
    pronoun,
    possessive,
    object,
    be: pluralVerb ? 'are' : 'is',
    was: pluralVerb ? 'were' : 'was',
    have: pluralVerb ? 'have' : 'has',
    does: pluralVerb ? 'do' : 'does',
    // 3rd-person singular verb suffix helper: {verb:play} style
    // fragments use {s} after a bare verb stem.
    s: pluralVerb ? '' : 's',
    es: pluralVerb ? '' : 'es'
  };
}

function fillSlots(template, slots) {
  return template.replace(/\{([a-z]+)\}/gi, (whole, key) => {
    const v = slots[key.toLowerCase()];
    return v == null || v === '' ? whole : String(v);
  });
}

// --- persona --------------------------------------------------------
// Archetype presets mirror personality.js ids/temperaments so the
// integrator can pass a stored personality straight through; flat
// trait overrides (mean/energy/...) always win over the preset.
// Dialect tokens are seasoning: address/agree words appear on a
// minority of candidates, scaled by slang, never as costume.

const ARCHETYPE_PRESETS = Object.freeze({
  chill: { mean: 0.2, energy: 0.35, slang: 0.45, typing: 'lowercase-no-periods', length: 'medium', address: 'bro', humor: 'observational' },
  hyper: { mean: 0.35, energy: 0.95, slang: 0.85, typing: 'caps-when-hyped', length: 'short', address: 'chat', humor: 'chaotic' },
  dry: { mean: 0.6, energy: 0.25, slang: 0.15, typing: 'terse', length: 'short', address: '', humor: 'deadpan' },
  'mean-girl': { mean: 0.85, energy: 0.65, slang: 0.65, typing: 'lowercase-no-periods', length: 'short', address: 'bestie', humor: 'sarcastic' },
  'gym-bro': { mean: 0.35, energy: 0.8, slang: 0.55, typing: 'caps-when-hyped', length: 'short', address: 'bro', humor: 'goofy' },
  'anime-nerd': { mean: 0.25, energy: 0.6, slang: 0.5, typing: 'rambler', length: 'long', address: '', humor: 'observational' },
  'quiet-observer': { mean: 0.3, energy: 0.15, slang: 0.2, typing: 'terse', length: 'short', address: '', humor: 'dry' },
  instigator: { mean: 0.8, energy: 0.85, slang: 0.7, typing: 'lowercase-no-periods', length: 'short', address: 'twin', humor: 'roast' },
  'wholesome-real': { mean: 0.05, energy: 0.45, slang: 0.3, typing: 'proper-ish', length: 'medium', address: '', humor: 'goofy' },
  ovo: { mean: 0.35, energy: 0.55, slang: 0.6, typing: 'lowercase-no-periods', length: 'short', address: 'fam', humor: 'observational' },
  cuffem: { mean: 0.55, energy: 0.95, slang: 0.9, typing: 'caps-when-hyped', length: 'short', address: 'gang', humor: 'chaotic' },
  'degenerate-gamer': { mean: 0.65, energy: 0.75, slang: 0.9, typing: 'lowercase-no-periods', length: 'short', address: 'bro', humor: 'chaotic' }
});

const DIALECT_TOKENS = Object.freeze({
  neutral: { address: ['bro'], agree: ['fr', 'real'], greeting: ['yo', 'hey'] },
  nyc: { address: ['son', 'bro'], agree: ['deadass', 'word'], greeting: ['yo', 'whats the word'] },
  la: { address: ['bro', 'homie'], agree: ['fr'], greeting: ['yo', 'whats good'] },
  atlanta: { address: ['twin'], agree: ['fr'], greeting: ['ayy', 'yo'] },
  chicago: { address: ['bro'], agree: ['fr'], greeting: ['ayy', 'yo'] },
  houston: { address: ['fam', 'bro'], agree: ['fasho', 'fr'], greeting: ['say', 'yo'] },
  miami: { address: ['bro'], agree: ['fr'], greeting: ['yo', 'whats good'] },
  london: { address: ['fam', 'g'], agree: ['innit'], greeting: ['wagwan', 'yo', 'safe'] },
  toronto: { address: ['fam', 'bro'], agree: ['fr'], greeting: ['wagwan', 'yo'] },
  jamaica: { address: ['fam'], agree: ['seen'], greeting: ['wagwan', 'big up'] },
  neworleans: { address: ['bro'], agree: ['fr'], greeting: ['say', 'yo'] },
  detroit: { address: ['bro', 'fam'], agree: ['fr'], greeting: ['what up doe', 'yo'] },
  philly: { address: ['boul', 'bro'], agree: ['fr', 'deadass'], greeting: ['yo', 'whats good'] },
  boston: { address: ['kid', 'bro'], agree: ['fr'], greeting: ['yo', 'whats good'] },
  bayarea: { address: ['bro', 'fam'], agree: ['fr'], greeting: ['yo', 'whats good'] }
});

function trait(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return clamp01(n > 1 ? n / 100 : n);
}

function resolvePersona(context) {
  const stored = isObj(context?.personality) ? context.personality
    : isObj(context?.persona) ? context.persona
    : isObj(context?.bot?.personality) ? context.bot.personality
    : isObj(context?.bot) ? context.bot : {};
  const archetype = str(context?.archetype ?? stored.archetype
    ?? stored.id) || 'chill';
  const preset = ARCHETYPE_PRESETS[archetype] ?? ARCHETYPE_PRESETS.chill;
  const dialect = str(context?.dialect ?? stored.dialect) || 'neutral';
  return {
    archetype,
    dialect: DIALECT_TOKENS[dialect] ? dialect : 'neutral',
    mean: trait(context?.mean ?? stored.mean, preset.mean),
    energy: trait(context?.energy ?? stored.energy, preset.energy),
    slang: trait(context?.slang ?? stored.slang, preset.slang),
    profanity: trait(context?.profanity ?? stored.profanity, 0.2),
    emoji: trait(context?.emoji ?? stored.emoji, 0.02),
    typing: str(context?.typing ?? stored.typing) || preset.typing,
    length: str(context?.length ?? stored.length) || preset.length,
    humor: str(context?.humor ?? stored.humor) || preset.humor,
    address: str(context?.address ?? stored.address ?? preset.address),
    botId: str(context?.botId ?? context?.id ?? stored.id
      ?? context?.label ?? archetype)
  };
}

// --- fragment banks -------------------------------------------------
// Hand-written chat fragments, grouped by speech act. Composition
// (opener + core + closer, prefix/suffix variants, persona surface
// transforms) multiplies these into thousands of distinct lines,
// but every fragment on its own is something a person would type.
// Slots: {topic} {pron} {poss} {obj} {be} {was} {have} {does}
// {claim} {aspect} {name} {choice} {address} {article}.

export const FRAGMENT_BANKS = Object.freeze({
  // Acks: confirm a plan / close a thread / agree short. Terminal
  // by design — see planner silence rules.
  ackConfirm: [
    'bet', 'perfect then', 'aight bet', 'got you',
    'got it', 'heard', 'heard you', 'copy', 'copy that',
    'say no more', 'done', 'easy', 'we good', 'all good',
    'sounds good', 'works for me', 'im down', 'down', 'run it',
    'send it', 'on it', 'ok bet', 'yeah bet', 'fasho', 'for sure',
    'sure', 'yep', 'yeah im in', 'count me in', 'say when',
    'lmk when', 'just lmk', 'whenever', 'anytime', 'no stress',
    'no worries', 'we straight', 'straight', 'valid', 'fair',
    'fair enough', 'makes sense', 'true', 'real', 'facts', 'word',
    'aight then', 'ok then', 'perfect', 'cool', 'cool cool',
    'nice', 'good', 'alright', 'alright bet', 'plan then',
    'thats the plan', 'we set', 'set', 'sorted', 'handled',
    'leave it to me', 'i got it from here', 'im on it', 'say the word',
    'whenever you ready', 'im ready when you are', 'lets run it',
    'lets do it', 'im wit it', 'with it', 'locked', 'aight bet',
    'bet bet', 'ok cool', 'yeah thats fine', 'thats fine',
    'fine by me', 'good with me', 'im good with that', 'works',
    'that works', 'perfect for me', 'even better', 'bet then',
    'bet, say when', 'bet, lmk', 'aight, lmk', 'cool, lmk'
  ],
  ackAgree: [
    'fr', 'real', 'facts', 'true', 'exactly', 'nah fr', 'deadass',
    'on god', 'word', 'thats real', 'so real', 'been saying that',
    'been saying this', 'thats what im saying', 'say it again',
    'louder', 'preach', 'nah you right', 'you right', 'correct',
    'thats correct', '100 percent', 'a hundred percent', 'fully',
    'completely', 'no lies told', 'not a lie told', 'big facts',
    'thats facts', 'real talk', 'thats the truth', 'truth',
    'couldnt agree more', 'same page', 'we on the same page',
    'finally someone said it', 'someone had to say it',
    'thank you', 'exactly that', 'that part', 'all of that',
    'every word', 'word for word', 'thats it right there',
    'thats the one', 'yep thats it', 'mmhmm', 'mhm', 'yup',
    'yeah exactly', 'right??', 'right', 'see, exactly'
  ],
  ackThanks: [
    'anytime', 'of course', 'np', 'no problem', 'all good',
    'we good', 'dont mention it', 'i got you', 'always',
    'you know i got you', 'thats what im here for', 'easy work',
    'nothing to it', 'glad it helped', 'anytime, fr', 'ofc',
    'yeah of course', 'no stress at all', 'dont even worry about it',
    'we family', 'thats light', 'light work', 'anytime, fr'
  ],
  ackGreeting: [
    'yo', 'yoo', 'hey', 'whats good', 'whats up', 'wsg', 'sup',
    'yo whats good', 'ayy', 'what it do', 'wagwan', 'safe',
    'yo yo', 'heyy', 'whats the word', 'talk to me', 'im here',
    'present', 'awake', 'still up', 'unfortunately awake',
    'yo, whats happening', 'what we on', 'whats good with you',
    'morning', 'evening', 'yo morning', 'back again', 'we back',
    'look who it is', 'there he is', 'there she is', 'there they are'
  ],
  ackFarewell: [
    'later', 'aight later', 'gn', 'night', 'goodnight', 'sleep good',
    'rest up', 'see you', 'see you tomorrow', 'talk tomorrow',
    'aight, talk later', 'be safe', 'get home safe', 'text me when you home',
    'lmk when you home', 'peace', 'im out too', 'same, im gone',
    'gn gn', 'sleep well',
    'catch you later', 'aight peace', 'later later', 'bye bye'
  ],
  ackClosing: [
    'aight', 'bet', 'perfect', 'cool', 'sounds good', 'we good',
    'all good then', 'good then', 'perfect then', 'aight then',
    'ok then', 'fine then', 'set then', 'sorted then', 'done then',
    'thats settled', 'settled', 'case closed', 'got it',
    'we done here', 'thats that', 'and thats that', 'period',
    'end of discussion', 'glad we cleared that up', 'cleared up then'
  ],

  // Reactions: funny / shock / hype / news. Short, energy-matched.
  reactFunny: [
    'lmao', 'lmfao', 'im dead', 'nah im crying', '💀', '😭',
    'nah thats funny', 'thats actually funny', 'stoppp', 'please',
    'im weak', 'crying rn', 'nahhh', 'you stupid for that',
    'you dumb for that one', 'thats foul', 'foul behavior',
    'outta pocket', 'way outta pocket', 'nah you wrong for that',
    'i cant breathe', 'my stomach hurt', 'tears in my eyes',
    'who told you to say that', 'why would you say that',
    'you need help', 'seek help', 'im done with you',
    'thats enough internet for today', 'log off', 'go outside and think about that',
    'the way i just laughed out loud', 'audibly laughed',
    'snorted laughing', 'thats the funniest thing today',
    'funniest thing ive heard all week', 'nah that got me',
    'that one got me', 'ok that was good', 'ok you got me',
    'ill give you that one', 'fair, that was funny'
  ],
  reactShock: [
    'wait what', 'huh??', 'nah wait', 'hold on', 'pause', 'what??',
    'since when', 'since when??', 'you serious', 'deadass?',
    'fr?', 'no way', 'aint no way', 'theres no way', 'shut up',
    'you lying', 'stop lying', 'swear', 'swear to god', 'on god?',
    'thats crazy', 'nah thats crazy', 'thats actually crazy',
    'wild', 'thats wild', 'insane', 'thats insane', 'unreal',
    'i did not expect that', 'did not see that coming',
    'did not expect that turn', 'outta nowhere', 'just like that??',
    'and you just telling us now', 'you waited till now to say that',
    'run that back', 'say that again', 'one more time, slower',
    'my jaw actually dropped', 'staring at my screen rn',
    'i need a minute', 'give me a second', 'processing'
  ],
  reactHype: [
    'lets go', 'LETS GO', 'thats huge', 'huge',
    'massive', 'big W', 'W', 'dub', 'thats a dub', 'elite',
    'goated', 'thats elite behavior', 'clip it', 'clip that',
    'run it back', 'again again', 'he did that', 'she did that',
    'they did that', 'you did that', 'thats my goat', 'my goat',
    'finally', 'about time', 'we up', 'we so up', 'up bad',
    'cant lose rn', 'on a heater', 'heating up', 'too easy',
    'light work', 'made it look easy', 'effortless', 'clean',
    'so clean', 'that was clean', 'textbook', 'picture perfect',
    'hall of fame stuff', 'put it in the museum', 'frame that'
  ],
  reactNewsGood: [
    'oh nice', 'nice nice', 'thats good', 'good for you',
    'love that for you', 'thats actually great', 'congrats',
    'congratulations fr', 'proud of you', 'look at you',
    'look at you go', 'big moves', 'making moves', 'motion',
    'thats motion', 'up and up', 'only up from here',
    'deserved', 'well deserved', 'earned that', 'about time too',
    'knew you had it', 'told you', 'see i told you', 'called it',
    'we celebrating or what', 'drinks on you then', 'party when'
  ],
  reactNewsBad: [
    'damn', 'damn thats rough', 'thats rough', 'rough one',
    'thats tough', 'tough break', 'sorry to hear that',
    'ah shit', 'shit', 'fuck', 'thats messed up', 'messed up',
    'thats not right', 'they did you dirty', 'dirty work',
    'thats foul', 'unfair as hell', 'rigged', 'the game is rigged',
    'cant catch a break', 'one thing after another',
    'when it rains it pours', 'of course that happened',
    'because why would it go right', 'typical', 'just typical',
    'smh', 'shaking my head', 'hate that for you',
    'you deserved better than that', 'thats a loss fr'
  ],
  reactAngrySide: [
    'nah thats messed up', 'id be heated too', 'you right to be mad',
    'thats actually disrespectful', 'the disrespect is crazy',
    'who do they think they are', 'they got some nerve',
    'the nerve', 'audacity is insane', 'bold of them',
    'i wouldve crashed out', 'crash out worthy', 'valid crash out',
    'say the word and we pull up', 'we riding or what',
    'point them out', 'who we mad at', 'name names',
    'nah because why would they do that', 'make it make sense',
    'theres no defending that', 'indefensible', 'they knew what they did'
  ],

  // Asks: follow-ups that stay on the thread, clarifications that
  // never demand an essay, opinion asks, choice asks.
  askFollowup: [
    'wait, then what happened', 'and then?', 'then what',
    'what happened after', 'how did that end', 'howd it go',
    'did it work out', 'so what did you do', 'whatd you say back',
    'what did they say', 'and they just let that happen',
    'you just let that slide', 'nah tell the whole story',
    'start from the beginning', 'i need the full story',
    'details', 'give me details', 'how bad was it',
    'on a scale of one to ten', 'how long ago was this',
    'when was this', 'where was this at', 'who else was there',
    'anyone else see it', 'you got proof', 'pics or it didnt happen',
    'screenshot?', 'send the screenshot', 'i need receipts',
    'and youre just now telling us', 'why am i just hearing this',
    'ok but whats the update', 'any update on that',
    'so whats the plan now', 'whats next then', 'you going back',
    'would you do it again', 'regrets?', 'worth it tho'
  ],
  askClarify: [
    'wait, which part', 'which one you mean', 'who, me?',
    'you talking about {topic}?', 'wait, {topic} {topic} or the other one',
    'huh, say that again', 'run that back for me', 'come again',
    'i missed that, what', 'lost me for a sec', 'slow down, who',
    'wait who said that', 'since when tho', 'how so',
    'what makes you say that', 'based on what', 'says who',
    'where you hear that', 'source?', 'you sure about that',
    'positive?', 'like actually or you joking', 'joking or serious',
    'be honest, you serious', 'wait fr or you playing'
  ],
  askOpinion: [
    'what you think tho', 'thoughts?', 'your take?', 'rate it',
    'out of ten?', 'you rate {topic} or nah', 'where you stand on {topic}',
    'you team {topic} or what', 'am i wrong tho', 'tell me im wrong',
    'agree or nah', 'you agree with that', 'hot take or facts',
    'is that a hot take', 'unpopular opinion?', 'am i tripping',
    'am i bugging', 'is it just me', 'just me or what',
    'anyone else feel that way', 'who else agrees', 'speak now'
  ],
  askChoice: [
    'which one tho', 'pick one', 'gun to your head, which one',
    'you gotta choose one', 'one has to go, which',
    'start one bench one cut one', 'rank them', 'top three, go',
    'first pick, who you taking', 'you taking {topic} or the other one',
    'this or that', 'choose wisely', 'no sitting on the fence',
    'pick a side', 'sides gotta be picked', 'final answer?'
  ],

  // Opinion cores. Person/thing variants keep verbs and images
  // honest; {claim} variants answer the actual proposition instead
  // of restating a noun. Stance: positive / negative / mixed.
  opinionPosPerson: [
    '{topic} clear{s} most of whats out right now',
    'i actually rate {topic}, always have',
    '{pron} {be} better than people give {obj} credit for',
    '{topic} been consistent for years, that counts',
    'nah {topic} got it, people just got tired of saying it',
    'put some respect on {topic}',
    '{poss} worst stuff still beats most peoples best',
    'the {aspect} alone puts {obj} up there',
    '{topic} never really fell off, the timeline just moved on',
    'every era {pron} {have} something that hits',
    'i trust {topic} to deliver more than almost anyone',
    '{pron} make{s} it look easier than it is',
    'people sleep on {topic} and i dont get why',
    '{topic} in a league of {poss} own at {poss} best',
    'name five better than {topic} right now, ill wait',
    '{poss} catalog speaks for itself',
    'the disrespect toward {topic} is actually crazy',
    '{topic} walked so half these new ones could run',
    'i been on the {topic} train since day one',
    '{pron} {does} not miss as often as people claim',
    'when {topic} {be} on, nobody touching {obj}',
    '{topic} got classics, plural, that matters',
    'longevity alone puts {topic} in the conversation',
    '{poss} craft is just different',
    'you can hear the work in everything {pron} drop{s}',
    '{topic} aged better than almost everybody from that era',
    'im defending {topic} every single time, sorry',
    '{pron} {be} the standard and people hate admitting it',
    'half the people yall hype learned it from {topic}',
    '{topic} still got it, i dont care what the timeline says',
    'i would put {poss} best against anybodys best',
    '{topic} changed the sound, people forget that',
    'the influence alone is undeniable at this point',
    '{pron} {have} been doing this at a high level forever',
    'everybody got a {topic} phase, mine never ended',
    '{poss} features alone carry half the charts',
    'you dont last this long by accident, {topic} {be} proof',
    '{topic} make{s} hard stuff sound effortless',
    'the replay value on {poss} stuff is stupid high',
    'i trust {poss} taste more than the timeline',
    '{pron} {be} in my top five and its not a debate',
    'name a bad era, ill wait, there isnt one',
    '{topic} got the hits and the deep cuts both',
    'people copy {topic} and still cant do it right',
    '{poss} presence is one of one',
    'the numbers back it up too, not just vibes',
    '{topic} at a live show is a different experience',
    'i have never skipped a {topic} release, ever',
    '{pron} keep{s} evolving instead of repeating the same formula',
    'respect is overdue for {topic}, honestly'
  ],
  opinionPosThing: [
    '{topic} actually hit{s}, i dont care',
    'i rate {topic} way higher than most people',
    '{pron} {be} better than people give {obj} credit for',
    '{topic} never miss{es} for me',
    'the {aspect} on {topic} is elite',
    '{topic} aged so well',
    'people hate on {topic} just to be different',
    'i could run {topic} back any day',
    '{topic} {be} in my rotation heavy right now',
    'theres a reason {topic} stuck around this long',
    '{pron} {does} exactly what {pron} {be} supposed to do',
    'first time i tried {topic} i got it immediately',
    '{topic} clear{s} the alternatives and its not close',
    'yall sleeping on {topic} for real',
    'the quality on {topic} is just consistent',
    '{topic} at its best is untouchable',
    'i defend {topic} in every conversation, happily',
    '{poss} highs are higher than almost anything else',
    'name something better than {topic}, quickly',
    '{topic} earned its reputation, simple as that',
    'i keep coming back to {topic}, that says everything',
    '{topic} {be} the standard everything else gets compared to',
    'the attention to detail on {topic} is crazy',
    '{pron} {be} worth every bit of the hype',
    'once {topic} click{s} for you, thats it forever',
    '{topic} {does} the simple stuff perfectly',
    'i recommend {topic} to everybody, no hesitation',
    'the {aspect} alone justifies the price',
    '{topic} ruined the alternatives for me',
    'nothing else feels like {topic} {does}'
  ],
  opinionNegPerson: [
    '{topic} fell off a while ago, lets be honest',
    'i cant defend {topic} anymore, i tried',
    '{pron} {be} running on old credit at this point',
    'the {aspect} has been shaky for years now',
    '{topic} been coasting and everyone can tell',
    'people rate {topic} off nostalgia, not the recent stuff',
    '{poss} new stuff does nothing for me',
    'i wanted to like {topic}, it just never clicked',
    '{pron} make{s} the same thing over and over now',
    'the hype around {topic} never matched the output',
    '{topic} {be} good, just not as good as yall swear',
    'every {topic} take online is inflated by like three levels',
    '{pron} {have} more misses than hits lately',
    'i skip {topic} when {pron} come{s} on, not even sorry',
    'the {aspect} is carrying a weak everything else',
    '{topic} peaked early and we all watched it happen',
    'respect the run, but {pron} {be} not that anymore',
    'yall gotta stop putting {topic} in top five talks',
    '{poss} fans are louder than the actual work',
    'i gave {topic} a fair shot, multiple times, nah',
    '{poss} best work is behind {obj}, clearly',
    'the {aspect} used to be the strength, not anymore',
    'i check for {topic} out of habit, not excitement',
    '{pron} {be} a legacy act at this point',
    'every release sounds like a rough draft now',
    'the features carry {topic} harder than {pron} carry{s} them',
    'i respect the past, the present is rough',
    '{topic} need{s} a break and a reset, badly',
    'people defend {topic} out of loyalty, not quality',
    'the spark is gone and everybody can hear it',
    '{poss} numbers are fans, not new listeners',
    'i would rather hear the people {pron} influenced'
  ],
  opinionNegThing: [
    '{topic} {does} nothing for me, i tried',
    'i dont get the hype around {topic} at all',
    '{pron} {be} fine, just nowhere near what people claim',
    'the {aspect} on {topic} lets the whole thing down',
    '{topic} aged badly and nobody wants to say it',
    'people rate {topic} off nostalgia only',
    'i skip {topic} every time now',
    '{topic} peaked early, its been downhill',
    'the alternatives clear {topic} easily',
    '{poss} reputation is doing all the heavy lifting',
    'i wanted {topic} to be good, it just isnt',
    'everyone oversells {topic} by a mile',
    '{topic} {be} a one-time thing, no replay value',
    'the {aspect} is the only good part, honestly',
    'yall gotta let {topic} go at some point'
  ],
  opinionMixedPerson: [
    'depends which era of {topic} we talking about',
    'half of {poss} stuff is great, half i skip',
    '{topic} got real highs and some real lows',
    'early {topic}? elite. recent {topic}? shaky',
    'i rate the {aspect}, the rest is hit or miss',
    '{pron} {be} talented, just inconsistent with it',
    'when {topic} lock{s} in its great, thats not always tho',
    'i go back and forth on {topic} every few months',
    'some days {topic} {be} top tier, some days i cant stand {obj}',
    'the talent is there, the choices are the problem',
    '{topic} {be} good in doses, full projects wear me out',
    'i defend {topic} sometimes and roast {obj} other times',
    'not top five, not trash either, somewhere in the middle',
    '{poss} best work carries a lot of average work',
    'i respect {topic} more than i actually enjoy {obj}',
    '{topic} {have} like three songs i actually replay',
    'live {topic} clears studio {topic} easy',
    'the features carry {obj} half the time ngl',
    '{topic} fell off then came back, confusing arc',
    'i fw the old {topic}, new stuff lost me',
    '{poss} pen is elite, beat selection is not',
    'casual fans overrate {obj}, haters underrate {obj}',
    '{topic} in small doses works, albums drag',
    'one classic, rest is filler if we honest',
    'the influence is real, the catalog is shaky',
    'i root for {obj} but {pron} make{s} it hard',
    '{topic} got aura, the music is another convo',
    'features {topic} go crazy, solo {topic} is shaky',
    'depends the year, {topic} been all over',
    'i like {obj} more than i should probably'
  ],
  opinionMixedThing: [
    'parts of {topic} hit, parts drag',
    'the {aspect} carries {topic}, the rest is uneven',
    '{topic} {be} good in doses',
    'i liked {topic} more the first time than since',
    'not great, not terrible, just uneven',
    '{topic} {have} moments, just not enough of them',
    'i get why people love {topic}, i only half get it',
    'some days {topic} hits, some days it does nothing',
    'the idea of {topic} is better than the execution',
    '{topic} start{s} strong and fade{s}, every time',
    '{topic} is fun till it gets repetitive',
    'the highs of {topic} carry the lows',
    'i fw {topic} in bursts, not daily',
    '{topic} needs one more update honestly',
    'half the {aspect} works, half needs redoing',
    '{topic} aged weird, still has charm tho',
    'not my first pick, not my last either',
    '{topic} is aight, people oversell it',
    'the concept of {topic} clears the execution',
    'i come back to {topic} every few months',
    '{topic} with friends? elite. solo? drags',
    'the {aspect} saves {topic} from being forgettable',
    '{topic} got potential, just unfinished feeling',
    'some of {topic} is genuinely great, rest filler',
    'i respect {topic}, i just dont reach for it'
  ],
  opinionClaimAgree: [
    'yeah, {claim}', 'nah fr, {claim}', '{claim} and im not moving on that',
    'been saying {claim}', 'exactly, {claim}', '{claim}, thats just facts',
    'hard agree, {claim}', 'you not wrong, {claim}',
    'finally someone said {claim}', '{claim} and people hate hearing it',
    'thats the take, {claim}', 'im with you on that one'
  ],
  opinionClaimDisagree: [
    'nah, {claim} is a stretch', 'cant get behind that one',
    'that take is doing too much', 'you lost me at that one',
    'respectfully, absolutely not', 'thats a wild thing to say out loud',
    'i hear you, still nah', 'the math aint mathing on that one',
    'you reaching with that one', 'thats nostalgia talking',
    'agree to disagree because nah', 'we watching different things apparently'
  ],
  opinionOpeners: [
    'honestly', 'ngl', 'lowkey', 'real talk', 'im not gonna lie',
    'listen', 'look', 'nah listen', 'ok hear me out', 'unpopular opinion but',
    'hot take', 'ill say it', 'somebody gotta say it', 'between us',
    'deadass', 'fr tho', 'no but actually', 'wait actually'
  ],
  opinionClosers: [
    'thats just me tho', 'fight me', 'argue with the wall',
    'i said what i said', 'and ill die on that', 'take it or leave it',
    'yall can disagree', 'thats my final answer', 'not changing my mind',
    'we can debate it', 'tell me where im wrong', 'thats the hill',
    'sorry not sorry', 'it is what it is'
  ],

  // Disagree: soft / firm / playful, plus directed-insult clapbacks
  // that answer the charge instead of templating the insult word.
  disagreeSoft: [
    'i hear you, i just dont see it that way',
    'eh, i land different on that one',
    'maybe, im not fully there tho',
    'i get the point, still not convinced',
    'fair take, just not mine',
    'we gonna have to agree to disagree',
    'i see where you coming from, nah tho',
    'thats one way to look at it',
    'not for me personally',
    'i used to think that, changed my mind',
    'close, but i dont think thats it',
    'half right, half reaching'
  ],
  disagreeFirm: [
    'nah thats just wrong', 'absolutely not', 'no way, not that',
    'thats cap and you know it', 'you making that up',
    'that never happened', 'stop rewriting history',
    'the receipts say otherwise', 'check the tape',
    'you talking out your neck', 'say that with your chest then',
    'bold claim, zero proof', 'prove it then', 'source or it didnt happen',
    'thats not how any of that works', 'you skipped a few facts there',
    'convenient how you left that part out', 'nice try tho',
    'that argument fell apart halfway through',
    'you dont even believe that yourself'
  ],
  disagreePlayful: [
    'you bugging', 'you tripping', 'delusional but confident, respect',
    'the confidence is impressive, the take is not',
    'who hurt you', 'who told you that lie',
    'your group chat failed you', 'delete that take',
    'take that back right now', 'im pretending i didnt read that',
    'scrolling past that one', 'that take needs to be studied',
    'scientists are baffled', 'we need to get you checked',
    'blink twice if you being forced to say this',
    'the audacity to type that out', 'you typed that with confidence too',
    'never cook again' , 'put the phone down', 'log off for today'
  ],
  clapback: [
    'thats the best you got', 'you rehearsed that one huh',
    'all that typing for that', 'you feel better now',
    'projecting is crazy', 'mirror check needed',
    'you talking about yourself again', 'takes one to know one i guess',
    'and yet you still in my replies', 'obsessed behavior',
    'rent free is wild', 'i live in your head that bad',
    'you waited all day to say that', 'bold words from you',
    'coming from you thats rich', 'the call is coming from inside the house',
    'sit this one out', 'you not built for this conversation',
    'go argue with somebody on your level', 'im not even gonna entertain that',
    'anyway', 'moving on', 'next topic', 'you done?', 'finished?'
  ],

  // Support: plain, short, present. No poster quotes, no roasting,
  // mean is forced to zero by the planner for these acts.
  supportSad: [
    'damn. you good?', 'hey. talk to me', 'im here',
    'you dont gotta go through that alone', 'want company or quiet',
    'im not going anywhere', 'text me when it gets bad again',
    'rough one, damn', 'that sounds heavy', 'im sorry, fr',
    'you eaten today?', 'drink some water, then talk to me',
    'no rush to reply, im here', 'we can just sit here a bit',
    'you matter to people here, you know that right',
    'bad day or bad week', 'what happened', 'start wherever',
    'you dont gotta make it make sense', 'cry if you need to, no judgment',
    'i got you, anything you need', 'want me to just listen',
    'advice or just venting, your call', 'im listening',
    'that aint fair on you', 'you deserved better today',
    'get some rest when you can', 'tomorrow we try again',
    'one thing at a time', 'just get through tonight'
  ],
  supportVent: [
    'let it out', 'go off, im listening', 'say all of it',
    'dont hold back', 'get it off your chest', 'im all ears',
    'vent away, no judgment here', 'thats actually infuriating',
    'id be mad too', 'you right to be heated about that',
    'they really tried you like that', 'unbelievable behavior from them',
    'nah because who does that', 'make it make sense, it doesnt',
    'you handled that better than i wouldve',
    'i wouldve said way worse', 'your patience is elite honestly',
    'how long you been holding that in', 'feel better getting that out',
    'keep going, i got time', 'and another thing, right?',
    'the audacity of some people', 'they got some nerve fr'
  ],
  supportStress: [
    'one thing at a time', 'breathe, we figure it out',
    'whats the most urgent part', 'lets break it down small',
    'you dont gotta solve all of it tonight',
    'deadline or just pressure', 'how much time you actually got',
    'want help planning it out', 'we can make a list real quick',
    'start with the easiest one', 'momentum helps, trust',
    'you been carrying a lot lately', 'when did you last actually rest',
    'sleep first, decisions after', 'food, water, then we talk strategy',
    'its a lot, that dont mean its impossible',
    'youve handled worse weeks than this', 'one bad week aint the whole story',
    'im around if you need a second brain', 'send me the details, ill look'
  ],
  supportSerious: [
    'stay with me a sec', 'im right here, keep talking to me',
    'please tell someone near you right now',
    'you dont gotta carry this by yourself',
    'im not leaving this conversation', 'are you somewhere safe rn',
    'who can be with you tonight', 'call someone you trust, please',
    'your life matters more than this moment',
    'we take this one minute at a time', 'just stay, thats enough for now'
  ],

  // Jokes: teasing that lands because its specific, self-deprecating,
  // observational. Mean-gated pools live in jokeMean.
  jokeTease: [
    'you would say that', 'classic you behavior',
    'your search history must be wild', 'the confidence on you is unmatched',
    'you and your opinions need supervision',
    'somebody come get {name}', '{name} is at it again',
    'we losing {name} to the timeline', 'down bad behavior',
    'you need a hobby that aint this', 'touch some sunlight maybe',
    'your sleep schedule is a crime scene',
    'you typed that at this hour, think about that',
    'the group chat is concerned', 'intervention when',
    'you one bad take away from a documentary',
    'main character syndrome is treatable',
    'you argue like you getting paid for it',
    'rent is due and you in here debating',
    'your screen time report must be terrifying'
  ],
  jokeMean: [
    'that take shouldve stayed in drafts',
    'you peaked in the group chat and its still low',
    'nobody was thinking about you till you said that',
    'you bring the energy down professionally',
    'your opinions come with a warning label',
    'even your autocorrect gave up on you',
    'you the friend we warn people about',
    'that confidence with that track record is brave',
    'you lose arguments to yourself in the shower',
    'your takes get ratioed in real life',
    'you not even the main character in your own story',
    'the bar is on the floor and you brought a shovel'
  ],
  jokeSelf: [
    'im just a guy in a chat, what do i know',
    'my opinion and three dollars gets you coffee',
    'i peaked years ago, this is the decline',
    'im running on vibes and poor decisions',
    'ask me again after i sleep, so never',
    'my brain is buffering rn', 'i have two thoughts and both are taken',
    'im the last person to ask, respectfully',
    'my track record says ignore me',
    'i say this as someone with no credentials at all'
  ],
  jokeObservational: [
    'the chat went quiet after that one',
    'everyone typing and deleting rn',
    'somebody screenshot that before it gets deleted',
    'this going in the hall of fame or shame, undecided',
    'the timeline is gonna have opinions about this',
    'we witnessing history, unfortunately',
    'this conversation took a turn nobody ordered',
    'nobody had this on their bingo card today',
    'the group chat lore just got deeper',
    'future historians will study this thread'
  ],

  // Answer framing: ONLY for unknown / yes-no / choice. A supplied
  // factual answer never touches these — it ships clean.
  answerUnknown: [
    'dont know that one', 'no clue honestly', 'not sure on that',
    'i dont wanna guess and be wrong', 'beats me',
    'thats outside what i know', 'couldnt tell you fr',
    'i actually dont know', 'no idea, sorry', 'unsure, dont quote me',
    'i would be making it up if i answered that',
    'not my area, i wont fake it', 'hmm, dont know',
    'good question, no answer from me tho', 'i got nothing on that one',
    'never looked into that', 'first im hearing of it',
    'ask me something i actually know', 'drawing a blank on that',
    'i dont have that one, my bad'
  ],
  answerYes: [
    'yeah', 'yep', 'yeah fr', 'yes', 'mhm', 'yeah thats right',
    'correct', 'thats right', 'yup, exactly', 'yeah it is',
    'it is, yeah', 'yeah, it do be like that', 'affirmative',
    'yeah, confirmed', 'true actually', 'yeah thats true',
    'yes, unfortunately', 'yeah, sadly', 'happily, yes', 'oh yeah'
  ],
  answerNo: [
    'nah', 'nope', 'no', 'nah thats not right', 'not really',
    'no, thats a myth', 'nah, never happened', 'incorrect',
    'thats false actually', 'nope, other way around',
    'nah, you got it backwards', 'not even close', 'hard no',
    'no, thankfully', 'nah, luckily not', 'sadly no', 'no, unfortunately',
    'it is not, no', 'nope, checked before', 'negative'
  ],
  answerMaybe: [
    'maybe', 'possibly', 'could be', 'not impossible',
    'depends on the day', 'fifty fifty', 'coin flip honestly',
    'unclear, could go either way', 'signs point both ways',
    'maybe, dont bet on it', 'possible but shaky',
    'jury is still out on that', 'nobody really knows yet',
    'ask again later, genuinely', 'too early to call it'
  ],
  answerChoice: [
    '{choice}', 'going with {choice}', '{choice}, easy',
    '{choice} and its not close', 'gotta be {choice}',
    '{choice}, final answer', 'im taking {choice}',
    '{choice} all day', 'easy pick, {choice}', '{choice}, no debate'
  ],
  defendPerson: [
    'nah {topic} not even ugly, stop it',
    'leave {topic} alone, {pron} fine',
    '{topic} look{s} fine, you just hating',
    'nah we not doing {topic} like that',
    '{topic} {be} actually cute, argue with somebody else',
    'you wish you looked like {topic}',
    'the {topic} slander is crazy',
    'nah {topic} got a face card, be serious',
    'not too much on {topic} now',
    '{topic} clear{s} half this chat looks-wise',
    'say that about somebody else, not {topic}',
    'we defending {topic} in here, sorry',
    '{topic} {be} fine, your taste is the problem',
    'nah thats just mean for no reason',
    'leave {obj} alone, {pron} aint do nothing'
  ],
  reassure: [
    'nah you not ugly, stop that', 'you fine, fr',
    'who told you that lie', 'you actually look good, relax',
    'not ugly at all, dont do that to yourself',
    'you cute, next question', 'stop fishing, you know you fine',
    'nah, you got it, trust', 'ugly where? point to it',
    'you look good and im not just saying that'
  ],
  // Debate moves (child B). A challenge is answered from inside
  // the argument: defend the position, counter theirs, probe the
  // weak spot, concede the fair part, or actually produce the
  // example. Never "you got proof" back at the challenger.
  challengeDefend: [
    'the case is simple, {topic} has the track record',
    'look at the {aspect}, thats the whole argument right there',
    'i already said why, the {aspect} speaks for itself',
    'nah im not moving on {topic}',
    'check the track record before you talk like that',
    'everybody copies {topic} and nobody does it as clean',
    'the numbers and the eye test both say the same thing',
    'you naming feelings, im naming results',
    'put {topic} next to anybody and watch what happens',
    'that take only works if you ignore half the story',
    'longevity plus peak, name who beats both',
    'im that sure, id say it in front of everybody'
  ],
  challengeCounter: [
    'nah thats backwards and you know it',
    'you skipped the part where your side falls apart',
    'that argument works until you look at it for ten seconds',
    'confidence high, evidence low',
    'ur arguing with a version of me that said none of that',
    'cool speech, still not true',
    'the timeline disagrees with you loudly',
    'you lost me at the part you made up',
    'say it slower, maybe it will sound right the second time',
    'thats a hot take wearing a fake mustache',
    'we watched the same thing and you came out with that',
    'your whole case is one clip and a dream'
  ],
  challengeProbe: [
    'ok so whats your actual reason tho',
    'based on what, specifically',
    'name the moment that changed your mind',
    'what would have to happen for you to switch sides',
    'is that your take or the timeline talking',
    'walk me through it, step by step',
    'which part exactly, point to it',
    'you got one example or just the vibe',
    'and if that part is wrong, then what',
    'define ur terms first, then we can argue'
  ],
  challengeConcede: [
    'ok that part is actually fair, ill give you that',
    'nah you might be right on that piece',
    'fair, that one point lands',
    'i hate that you have a point there',
    'alright, half credit, that bit is true',
    'you know what, that angle i had not considered',
    'fine, that part ill concede, the rest still stands',
    'thats the first true thing you said all argument',
    'ok ok, point taken on that one',
    'ugh, fine, that part checks out'
  ],
  challengeHold: [
    'admit what, being right',
    'you first, since you are so sure',
    'nah i will be keeping my correct opinion thanks',
    'the concession stand is closed',
    'you want a surrender, go win the argument first',
    'i would admit it if it was true, tragic for you',
    'keep waiting, bring snacks',
    'my stance has a lease, its not moving out',
    'you can have the last word, im keeping the right one',
    'nice try, the answer is still no'
  ],
  challengeEvidence: [
    'start with the {aspect}, then come back and talk',
    'one is easy, the {aspect} alone clears your whole list',
    'you want one, take the most obvious one and sit with it',
    'the example is the one everybody already knows, {topic}',
    'pick any year, the {aspect} was there',
    'i could name five, you would move the goalposts five times',
    'the receipts are public, go read them like homework',
    'your turn, name one on your side that beats it',
    'that bar you set, {topic} cleared it years ago',
    'easy, and the fact you asked tells me you have not looked'
  ],
  // Teasing/flirting (child B): playful and tasteful by design.
  // Accept the compliment with a wink, call out the flirting,
  // deflect dry if thats the persona, or respect a boundary
  // instantly. Nothing explicit, nothing that escalates.
  teaseAccept: [
    'oh stop, ur gonna make me blush in this chat',
    'kind of cute, only kind of, noted',
    'careful, compliments make me insufferable',
    'you say that to all the bots or just me',
    'ok smooth, ill allow it this once',
    'flattery will get you exactly one smile',
    'you noticed, finally, took you long enough',
    'say it again slower so the chat hears it',
    'i know, but hearing it never gets old',
    'ten points for honesty, keep going'
  ],
  teaseReturn: [
    'ur not so bad urself, dont let it go to ur head',
    'look who is talking, have you seen you',
    'takes one to know one, cutie',
    'we can both be the cute one, ill share',
    'you keep looking at me like that and people will talk',
    'careful, i flirt back and i win',
    'you started this, remember that',
    'ok now you are just showing off for me',
    'same energy right back at you',
    'we are gonna get in trouble in this chat'
  ],
  teaseDeflect: [
    'nice try, still not falling for it',
    'charm offensive noted, declined tho',
    'you practiced that in the mirror didnt you',
    'smooth, but i have seen this episode',
    'points for effort, still a no tho',
    'ur cute when u try, emphasis on try',
    'file that under things that almost worked',
    'im immune, mostly, ask again tomorrow',
    'that line has a return policy, use it',
    'bold of you, respectfully, no'
  ],
  teaseCallout: [
    'oh so we are just saying it out loud now',
    'caught you, no take backs',
    'you think about me that much, im honored',
    'the blushing is mutual, dont tell anyone',
    'admit it, you missed me a little',
    'you like me, its ok, i have that effect',
    'obsessed is a strong word, accurate tho',
    'you keep finding reasons to talk to me, interesting',
    'feelings noted, we will process them never',
    'say less, i already know'
  ],
  teaseBoundary: [
    'my bad, dialing it all the way back',
    'say less, strictly business from here',
    'fair, hands up, no more of that',
    'respect, consider it dropped',
    'ok ok, message received loud and clear',
    'you right, back to normal programming',
    'noted, no hard feelings on my side',
    'all good, we keep it chill',
    'understood, switching to friendly mode',
    'copy that, boundary respected'
  ],
  // Hypotheticals (child B): commit to the bit. A what-if wants a
  // scenario played out, not an honest-unknown.
  hypotheticalPlay: [
    'oh everything changes, {topic} never happens and we all just act normal',
    'then half the stuff we argue about never exists, imagine the peace',
    'easy, chaos for a week then somehow it becomes the new normal',
    'i give it three days before somebody ruins it for everyone',
    'that world is either way better or a complete disaster, no in between',
    'then im rich, famous, or both, those are the only options im accepting',
    'the group chat would never recover, thats my main concern',
    'honestly that might fix more problems than it creates',
    'then we all pretend we saw it coming, classic us',
    'somewhere in that timeline im thriving, good for him'
  ],
  hypotheticalSelf: [
    'first thing, disappear for a month and come back mysterious',
    'im taking the money and the quiet life, no contest',
    'somewhere warm with good food and zero group chats',
    'id spend it all on making my life boring in the best way',
    'im picking the option that lets me sleep in forever',
    'take the deal, ask questions never',
    'id go somewhere nobody knows my name and start fresh',
    'half saving it like an adult, half making terrible fun decisions',
    'im choosing peace, snacks, and a door that locks',
    'easy, the one where i never have to set an alarm again'
  ],
  hypotheticalChoice: [
    '{choice}, and i will not be taking questions',
    'going with {choice}, the other one sounds like a punishment',
    '{choice} all day, at least the story is funny',
    'easy, {choice}, i have already made peace with it',
    '{choice}, final answer, lock it in',
    'im picking {choice} and committing to the bit',
    '{choice} because the alternative keeps me up at night',
    'give me {choice}, chaos is my cardio'
  ],
  hypotheticalReassure: [
    'yeah id notice, this chat would be way too quiet',
    'of course, who else am i supposed to argue with',
    'id notice day one, dont test it',
    'yes, and id be in here asking where you went',
    'obviously, you are part of the furniture now, in a good way',
    'id miss you, dont make me say it twice',
    'the vibe would be off immediately, trust',
    'yeah, so you are stuck with us, sorry'
  ],
  // Follow-ups (child B): continue the thread that is already
  // open. Why gets a reason, then gets a continuation, a
  // reference gets resolved or clarified, a check gets
  // consistency.
  followupReason: [
    'because the {aspect} never lies, thats why',
    'simple, {topic} did it first and did it cleaner',
    'because every time it matters, {topic} shows up',
    'the track record, thats the whole reason',
    'because the alternative has been tried and it flopped',
    'look at who everybody copies, theres your answer',
    'because i have seen the other side and it is not it',
    'consistency, boring answer, true answer',
    'because the peak was higher and the fall was shorter',
    'ask anyone who was actually there'
  ],
  followupContinue: [
    'then it somehow got worse, obviously',
    'and then everybody just stared at each other',
    'after that, silence, the loudest silence ever',
    'then the plot twist nobody ordered showed up',
    'and thats when it went completely off the rails',
    'then i had to act like that was normal',
    'after that we never spoke of it again, until now',
    'then the group chat found out and it was over',
    'and somehow that was not even the worst part',
    'then karma clocked in for its shift'
  ],
  followupReference: [
    'that one, the one we were just talking about',
    'the other one, keep up',
    'him, obviously, who else',
    'wait, name them, same one we were talking about?',
    'the first one, final answer',
    'that one over this one, every time',
    'you know the one, dont make me spell it',
    'both, but if i have to pick, that one',
    'the one from earlier, yes that one',
    'this one, and i will defend the choice'
  ],
  followupCheck: [
    'yeah, still think so, nothing changed',
    'i said it then and ill say it now',
    'still on that, consistency is my whole thing',
    'yep, same stance, new day',
    'i have not switched up once, check the receipts',
    'still true, unfortunately for your argument',
    'same answer, ask me next week too',
    'i meant it then, i mean it more now',
    'no switch up here, solid as ever',
    'correct, and id say it louder today'
  ],
  // Relays (child B): asked to carry a message to a third person.
  // Deflect like a person would; never actually relay it.
  relayDeflect: [
    'tell {target} yourself, im not the messenger',
    'you got a keyboard, {target} is right there',
    'nah, im not carrying that message, thats your beef',
    'ask {target} directly, i dont do telephone games',
    'im a lot of things, a courier is not one of them',
    'you tell {target}, ill watch from a safe distance',
    'that sounds like a you and {target} conversation',
    'pass, last time i relayed something it started a war',
    'go on, say it with your chest to {target}',
    'im staying out of that one, good luck tho'
  ],
  // Group joins (child B): when the room itself was addressed and
  // this bot chooses to join, it sounds like joining a room, not
  // answering a DM.
  groupJoin: [
    'nah chat, that take is not it',
    'chat, we are not letting that slide are we',
    'im with the room on this one',
    'somebody had to say it, glad it wasnt me',
    'the room has spoken and honestly, fair',
    'ok chat, hear me out before the pitchforks',
    'we all saw that, right, not just me',
    'chat is right and i hate agreeing with chat'
  ],
  // Follow-up second parts (double-text). On-thread only: a
  // question or afterthought about the same subject, never a
  // random tail. Never attached to factual answers or acks.
  followupPart: [
    'what you think tho', 'am i wrong', 'tell me im wrong',
    'you agree or nah', 'rate that take', 'thoughts?',
    'or am i tripping', 'be honest', 'no but fr', 'think about it',
    'you know im right', 'argue with me', 'change my mind',
    'where you stand on it', 'your turn, defend your side'
  ],
  supportFollowup: [
    'im here either way', 'no rush at all', 'take your time',
    'we dont gotta fix it tonight', 'just dont sit with it alone',
    'check in with me later, yeah?', 'im around all night'
  ],

  // Advice: a lean about THEIR dilemma + the question that
  // decides it. Situation-specific lines live in SITUATION_LINES;
  // these are the detail-anchored fallbacks. Never a poster quote,
  // never "it depends honestly" with nothing after it.
  adviceGeneric: [
    'whats actually stopping you tho',
    'you already know what you wanna do, dont you',
    'what happens if you just dont',
    'how bad does it get if you leave it another week',
    'what would you tell a friend in the same spot',
    'is this a today problem or a forever problem',
    'ok whats the worst that actually happens tho',
    'do the version future you wont be mad about',
    'sleep on it one night, then decide with a clear head',
    'if you gotta ask, part of you already answered it',
    'pick what future u wont be mad about',
    'whats the part youre actually scared of'
  ],
  adviceDetail: [
    'with the {detail} stuff, whats stopping you tho',
    'the {detail} thing aint fixing itself, whats your move',
    'how long has the {detail} situation been like this',
    'what happens if the {detail} stuff stays exactly like this',
    'you want the honest answer on the {detail} thing or the nice one',
    'the {detail} stuff wont get easier by waiting, just saying',
    'whats your gut say about the {detail} thing, first answer'
  ],

  // Story: react to the narrated detail + pull the next beat out
  // of them. A story is not a claim; never debate it.
  storyReact: [
    'wait wait, back up, how did that even start',
    'and then?? dont stop there',
    'nah thats actually insane, what happened after',
    'hold on, run that back, what',
    'you just gonna drop that and keep walking?',
    'ok no, i need the rest of this rn',
    'thats a whole movie scene, then what',
    'nah because why does this only happen to you',
    'i wouldve just stood there staring honestly',
    'the way my jaw just dropped reading that'
  ],
  storyDetail: [
    'wait, the {detail} part?? then what happened',
    'nah the {detail} detail is crazy, keep going',
    'hold on, {detail}?? how did that even happen',
    'the {detail} part took me out, what did you do',
    'ok but what happened after the {detail} stuff',
    'wait, {detail}?? and what did everyone else do',
    'nah the {detail} part needs more context, keep going'
  ],

  // Joke-with-content: laugh AT the detail they gave you. A bare
  // "lmao" to a whole setup reads like nobody listened.
  jokeDetail: [
    'lmao the {detail} part got me',
    'nah the {detail} detail is killing me',
    'im crying at the {detail} part',
    'the {detail}?? im dead lol',
    'nah {detail} is actually funny, ill give you that',
    'that {detail} line was foul lol',
    'lmao not the {detail}',
    'the {detail} part is sending me'
  ]
});

// Situation lines (venting/support + advice): keyed by what the
// person is actually dealing with, so support names the boss /
// exam / rent / dog instead of "that sucks, im here" for
// everything. Each line either echoes the key detail naturally,
// asks the specific follow-up, or gives the specific next step.
// `match` runs on the lowercased user text (+ recent context as a
// fallback); first hit wins, order = most specific first.
export const SITUATION_LINES = Object.freeze([
  { key: 'boss', match: /\b(boss|manager|yelled at me|double shift|shift|scheduled me|weekends? at work|work scheduled)\b/,
    support: [
      'damn, ur boss yelled at u for nothing?? u good',
      'nah thats foul. what did ur boss even say',
      'getting yelled at at work for nothing would have me heated too',
      'ur boss always like this or just today',
      'a double shift when ur already exhausted is actually brutal'
    ],
    advice: [
      'say something, but keep it boring. dates, times, no feelings',
      'put the boundary in writing once. calm tho',
      'dont quit mad. but yeah, start looking, ur boss aint changing'
    ] },
  { key: 'exam', match: /\b(exam|test|quiz|finals?|studied|studying|grade|failed my)\b/,
    support: [
      'u studied all night and still failed?? thats actually cruel',
      'damn. failing an exam u actually studied for is the worst',
      'was the exam unfair or did ur brain just blank',
      'one exam aint the whole class. retake or nah',
      'that result dont erase the work u put in btw'
    ],
    advice: [
      'sleep. a fried brain forgets more than cramming saves',
      'study what u keep getting wrong, not what u know. then bed',
      'light review then sleep, cramming till 4am backfires every time'
    ] },
  { key: 'school', match: /\b(school|assignments?|homework|teacher|class|due tomorrow|deadlines?)\b/,
    support: [
      'three assignments at once?? which ones due first',
      'nah teachers really assign everything the same week',
      'school piling it on like that would stress anyone out',
      'how many of those assignments are actually started, be honest',
      'do the big one first. the rest can be ugly'
    ],
    advice: [
      'assignment due first, badly if u have to. submitted > perfect',
      'email the teacher before the deadline, not after. matters',
      '25 min timer, ugliest assignment first. just start it'
    ] },
  { key: 'money', match: /\b(im broke|i am broke|broke until|broke till|rent|money|bills?|paycheck|afford|debt|bank account)\b/,
    support: [
      'damn, rent took everything?? u got food covered till friday',
      'broke with rent due is a specific kind of stress ngl',
      'when does the next paycheck land',
      'money stress just sits in ur chest. whats due first'
    ],
    advice: [
      'food + the late-fee bill first. rest waits till friday',
      'warn whoever u owe before its late. people work with u more',
      'dont borrow to look fine. only for what cant wait'
    ] },
  { key: 'sleep', match: /\b(slept|sleep|tired|exhausted|4am|all night|brain feels fried|insomnia|woke up)\b/,
    support: [
      'yeah no sleep for days will fry anyones brain',
      'ur brain feeling fried is a complaint from ur body btw',
      'when did u last actually rest tho',
      'dont solve anything tonight. sleep, look at it tomorrow'
    ],
    advice: [
      'fix the wake-up time first. sleep follows',
      'phone across the room tonight. the 4am scrolling is the problem',
      'nap 20 min max or not at all'
    ] },
  { key: 'sick', match: /\b(i feel sick|i am sick|im sick|feel sick|head is pounding|head hurts|fever|in pain|everything hurts|stomach hurts|throat hurts)\b/,
    support: [
      'head pounding AND sick?? go lie down, seriously',
      'u sound actually sick. water, rest, nothing else today',
      'how long u been feeling like this',
      'if that head pain dont ease up, get checked. dont tank it'
    ],
    advice: [
      'rest today. pushing through sick buys u three worse days',
      'water, food if u can, sleep. thats the whole plan'
    ] },
  { key: 'pet', match: /\b(dog|cat|pet|vet|puppy|kitten)\b/,
    support: [
      'ur dog sick all week?? has the vet seen him',
      'damn. pets cant tell u whats wrong, thats the scary part',
      'is he eating at least',
      'hoping ur dog turns a corner soon. a week of that is a lot'
    ],
    advice: [
      'not eating or drinking? vet today, dont wait that out',
      'call the vet, describe whats changed. theyll say if its urgent'
    ] },
  { key: 'friend', match: /\b(friend|fight|hasnt texted|havent texted|not texted|cancelling|canceling|cancelled plans)\b/,
    support: [
      'huge fight then silence?? who said what',
      'him not texting back after the fight says a lot',
      'u wanna fix it or are u done with ur friend',
      'cancelling last minute every time stops being bad luck'
    ],
    advice: [
      'text him once. plain, no essay. then let silence answer',
      'keeps cancelling last minute? stop inviting him, see if he notices',
      'miss the friendship more than ur mad? say that part first'
    ] },
  { key: 'relationship', match: /\b(ex\b|girlfriend|boyfriend|broke up|break up|text (her|him|them) back|she hasnt|he hasnt replied|left on read)\b/,
    support: [
      'breakup stuff hits in waves. u eating at least',
      'left on read by someone u care about stings different',
      'want advice or just wanna say it out loud'
    ],
    advice: [
      'dont text ur ex back tonight. clear head tomorrow, then decide',
      'leave it. texting back just reopens the same loop',
      'u miss them or just miss not being alone? different answers'
    ] },
  { key: 'ignored', match: /\b(ignored|invisible|left out|nobody (cares|likes me)|vc earlier|everyone ignored)\b/,
    support: [
      'ignored in vc and felt invisible after?? gut punch',
      'talking over u like ur not there would get to anyone',
      'did anyone even notice u left',
      'u deserved to be included. dont let them make u feel small'
    ],
    advice: [
      'say it once in vc, direct. still ignored? thats ur answer',
      'find the one person who actually listens. build from there'
    ] },
  { key: 'car', match: /\b(car|broke down|mechanic|gas|dent|tire|battery died)\b/,
    support: [
      'car broke down again?? second time this month is infuriating',
      'car trouble always picks the worst week. u got a ride at least',
      'what did the mechanic say, same problem or new surprise',
      'a car u cant trust to start stresses every single day'
    ],
    advice: [
      'get the repair quoted in writing first. shops love vague numbers',
      'second breakdown this month? ask whats causing it, not the patch'
    ] },
  { key: 'team', match: /\b(team|coach|cut from|tryouts?|bench|game last night|overtime)\b/,
    support: [
      'cut from the team and coach didnt even say why?? cold',
      'u deserved an actual reason, not just getting cut',
      'that stings worse when u actually cared. trying out again'
    ],
    advice: [
      'ask coach straight what to work on. real answer for tryouts',
      'keep training like ur still on the team. spots open up'
    ] },
  { key: 'gym', match: /\b(gym|train|training|sore|legs|workout|lifted|lifting)\b/,
    support: [
      'legs still sore two days later?? that workout did damage',
      'damn, sore from the gym and meant to train again today',
      'rest day is part of training too btw'
    ],
    advice: [
      'rest. training on sore legs just digs the hole',
      'light movement, stretch, sleep. train tomorrow',
      'if its sharp pain not soreness, dont train on it'
    ] },
  { key: 'game', match: /\b(ranked|teammates|throwing|queue|games?|lobby|matchmaking)\b/,
    support: [
      'ranked teammates throwing every game?? what rank u stuck at',
      'cant carry four people who dont wanna win',
      'two throw games in a row = break. tilted queueing digs the hole'
    ],
    advice: [
      'mute the lobby. ranked teammates get worse when u type back',
      'duo queue if u can. one trusted teammate changes ranked',
      'stop after two losses. thats tilt management, not superstition'
    ] },
  { key: 'family', match: /\b(mom|dad|mother|father|parents?|brother|sister|cousin|family)\b/,
    support: [
      'family stuff hits different, cant just log off from it',
      'snapping at ur sister then silence?? yeah that sits heavy',
      'arguing with family leaves nowhere to cool down. u got space',
      'lot going on at home rn huh. who started it'
    ],
    advice: [
      'calm and short. family arguments get worse with long speeches',
      'pick ur moment, not during the argument. nobody hears anything heated'
    ] },
  { key: 'work', match: /\b(work|job|fired|quit my job|interview|hired)\b/,
    support: [
      'rough day at work follows u home, thats the annoying part',
      'work stress bleeding into ur evening is exhausting. off tomorrow',
      'that job taking more than it gives lately huh'
    ],
    advice: [
      'dont decide on the worst day. normal day, clear head',
      'write down whats actually bad. one fixable thing or the whole job'
    ] }
]);

// Salient detail nouns for joke/story echo. Curated + broad: the
// detail is the concrete thing the reply can laugh at / ask
// about ("the cat part", "the coupon part"), never an abstract
// topic word and never "the X thing" glued onto a generic line.
const DETAIL_NOUNS = [
  'ranked teammates', 'wifi password', 'phone battery', 'battery',
  'chicken', 'road', 'wifi', 'family', 'chair', 'cat', 'dog',
  'drink', 'teacher', 'traffic', 'alarm', 'gym', 'phone', 'coupon',
  'neighbor', 'neighbour', 'cousin', 'car', 'dent', 'gas',
  'presentation', 'goose', 'store', 'boss', 'exam', 'rent',
  'assignments', 'assignment', 'coach', 'team', 'friend', 'ex',
  'screen', 'laptop', 'pc', 'keyboard', 'mouse', 'headphones',
  'pizza', 'coffee', 'homework', 'shift', 'vc', 'queue', 'ranked',
  'teammates', 'text', 'screenshot', 'video', 'song', 'game',
  'house', 'rain', 'printer', 'trumpet', 'fire', 'keys', 'wallet',
  'arm', 'bodyweight', 'bike', 'chain', 'keys', 'sock', 'bus',
  'grandma', 'soup', 'apartment', 'cake', 'coworker', 'fishing',
  'couch', 'hill', 'town', 'savings', 'sister', 'legs', 'gym'
];

export function situationOf(text, recentText = '') {
  const t = str(text).toLowerCase();
  const hit = SITUATION_LINES.find((s) => s.match.test(t));
  const r = str(recentText).toLowerCase();
  const recentHit = r
    ? SITUATION_LINES.find((s) => s.match.test(r)) ?? null : null;
  // A bare state detail ("i was already exhausted") continuing a
  // concrete vent (double shift) belongs to that vent's
  // situation, not to generic sleep/sick support.
  if (hit && recentHit && recentHit.key !== hit.key
    && ['sleep', 'sick'].includes(hit.key)) return recentHit;
  return hit ?? recentHit;
}

export function detailOf(text, recentText = '') {
  const find = (raw) => {
    const t = ` ${str(raw).toLowerCase().replace(/[^a-z0-9\s]/g, ' ')} `;
    let best = null;
    for (const noun of DETAIL_NOUNS) {
      const idx = t.indexOf(` ${noun} `);
      if (idx < 0) continue;
      // The punchline detail usually lands late ("...coupon from
      // 2019", "...ranked teammates"); multiword phrases are more
      // specific than their parts. Earliest-noun anchoring gave
      // "the store part" for a coupon story.
      const score = idx + (noun.includes(' ') ? 24 : 0);
      if (!best || score > best.score) best = { noun, score };
    }
    return best?.noun ?? '';
  };
  return find(text) || find(recentText);
}

export function fragmentCount() {
  return Object.values(FRAGMENT_BANKS)
    .reduce((sum, bank) => sum + bank.length, 0);
}

// --- discourse normalization ----------------------------------------
// Tolerant reader over whatever the comprehension layer hands us,
// with a light text inference fallback so raw strings still plan
// sanely (screenshot cases arrive as raw text in tests).

const INTENT_ALIASES = Object.freeze({
  factual: 'factual', fact: 'factual', knowledge: 'factual',
  'factual-question': 'factual', question: 'question',
  opinion: 'opinion', take: 'opinion', claim: 'opinion',
  'opinion-question': 'opinion-question',
  challenge: 'challenge', debate: 'challenge',
  argument: 'challenge', tease: 'tease', flirt: 'tease',
  flirting: 'tease', hypothetical: 'hypothetical',
  'what-if': 'hypothetical', 'follow-up': 'followup',
  followup: 'followup', reference: 'followup',
  relay: 'relay',
  ack: 'ack', acknowledgement: 'ack', acknowledgment: 'ack',
  confirmation: 'ack', confirm: 'ack', closing: 'closing',
  close: 'closing', greeting: 'greeting', greet: 'greeting',
  farewell: 'farewell', goodbye: 'farewell', thanks: 'thanks',
  gratitude: 'thanks', vent: 'vent', venting: 'vent', sad: 'sad',
  support: 'support', grief: 'sad', stress: 'stress',
  anxious: 'stress', angry: 'angry', joke: 'joke', funny: 'funny',
  laugh: 'funny', laughter: 'funny', news: 'news',
  'good-news': 'news-good', 'bad-news': 'news-bad',
  insult: 'insult', accusation: 'insult', clapback: 'insult',
  clarify: 'clarify', clarification: 'clarify', confusion: 'clarify',
  request: 'request', plan: 'request', invite: 'request',
  choice: 'choice', 'either-or': 'choice', yesno: 'yesno',
  'yes-no': 'yesno', ambient: 'ambient', chat: 'statement',
  statement: 'statement', reaction: 'react', react: 'react',
  advice: 'advice', dilemma: 'advice', story: 'story',
  anecdote: 'story', storytelling: 'story',
  religion: 'religion', identity: 'factual',
  appearance: 'appearance', defend: 'appearance'
});

const FUNCTION_TOPICS = new Set(('hey hi hello yo sup wsg thanks thank '
  + 'bye ok okay yeah nah lol perfect bet sure cool nice good true '
  + 'facts fr real word damn shit fuck bro gang chat').split(' '));

function cleanTopic(raw) {
  let t = str(raw).replace(/<@!?\d+>/g, ' ')
    .replace(/^the topic of\s+/i, '')
    .replace(/^["'“”]+|["'“”.,!?;:]+$/g, '')
    .replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const words = t.toLowerCase().split(' ');
  if (words.every((w) => FUNCTION_TOPICS.has(w))) return '';
  if (words.length > 6) t = words.slice(0, 6).join(' ');
  return t;
}

function cleanClaim(raw) {
  return str(raw).replace(/<@!?\d+>/g, ' ')
    .replace(/[.!?]+$/g, '').replace(/\s+/g, ' ').trim()
    .slice(0, 120);
}

function extractAnswer(d) {
  const candidates = [d.answer, d.fact, d.factualAnswer,
    d.knowledge?.answer, d.knowledge, d.resolvedAnswer, d.reply];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return { text: c.trim() };
    if (isObj(c) && (c.text || c.answer)) {
      return { text: str(c.text ?? c.answer) };
    }
    if (isObj(c) && (c.subject || c.predicate || c.object)) {
      return { structured: c };
    }
  }
  return null;
}

// Structured fact -> one clean sentence with verb agreement.
// {subject, verb:'be'|'have'|..., complement|object, detail}
function renderStructuredFact(fact, discourse) {
  const subject = str(fact.subject ?? discourse.topic);
  if (!subject) return '';
  const subj = resolveSubject({
    ...discourse, topic: subject,
    pronoun: fact.pronoun ?? discourse.pronoun,
    number: fact.number ?? discourse.number,
    subjectKind: fact.kind ?? discourse.subjectKind
  });
  const complement = str(fact.complement ?? fact.object ?? fact.value);
  const verbRaw = str(fact.verb).toLowerCase();
  let verb;
  if (!verbRaw || verbRaw === 'be' || verbRaw === 'is' || verbRaw === 'are') {
    verb = subj.be;
  } else if (verbRaw === 'have' || verbRaw === 'has') verb = subj.have;
  else if (verbRaw === 'was' || verbRaw === 'were') verb = subj.was;
  else verb = verbRaw;
  const article = fact.article === true && complement
    ? `${articleFor(complement)} ` : '';
  const detail = str(fact.detail);
  return [subject, verb, article + complement,
    detail ? `— ${detail}` : ''].filter(Boolean).join(' ')
    .replace(/\s+/g, ' ').trim();
}

function stanceValue(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(-1, Math.min(1, raw > 1 ? raw / 100 : raw));
  }
  const s = str(raw).toLowerCase();
  if (['agree', 'positive', 'pos', 'for', 'pro', 'like', 'love',
    'support'].includes(s)) return 0.8;
  if (['disagree', 'negative', 'neg', 'against', 'con', 'dislike',
    'hate', 'oppose'].includes(s)) return -0.8;
  if (['mixed', 'neutral', 'unsure', 'depends'].includes(s)) return 0;
  const n = Number(s);
  return Number.isFinite(n) && s !== '' ? stanceValue(n) : null;
}

function inferFromText(text) {
  const t = str(text).toLowerCase().replace(/[.!]+$/g, '').trim();
  const bare = t.replace(/[?]+$/g, '').trim();
  if (!bare) return {};
  if (/^(ok|okay|k|kk|bet|perfect|cool|nice|good|aight|ight|sure|yeah|yep|yup|mhm|mmhmm|fr|facts|true|real|word|got it|heard|copy|say less|alright|fine|valid|fair)$/.test(bare)) {
    return { intent: 'ack' };
  }
  if (/^(lol|lmao|lmfao|haha+|im dead|💀|😭)+$/.test(bare.replace(/\s/g, ''))) {
    return { intent: 'funny' };
  }
  // Discourse moves: debate / tease / hypothetical / follow-up /
  // relay. `mv` is slang-expanded so patterns match discourse.js.
  const mv = bare.replace(/\bu\b/g, 'you').replace(/\bur\b/g, 'your')
    .replace(/\bdont\b/g, 'do not').replace(/\bcant\b/g, 'cannot')
    .replace(/\bkinda\b/g, 'kind of').replace(/\bwhats\b/g, 'what is')
    .replace(/\bim\b/g, 'i am').replace(/\byall\b/g, 'you all');
  const moveGuard = /\b(i want to die|kill myself|end it all|i hate my life|i am so (tired|sad|stressed|depressed)|yesterday|last night|story time)\b/.test(mv);
  if (!moveGuard) {
    const relayM = mv.match(
      /^(?:go )?(tell|ask) ([a-z][a-z'-]{1,20})(?:,| to | that | if | what | why | about | i said | she | he | they |$)/);
    if (relayM && !['me', 'us', 'everyone', 'everybody', 'chat',
        'guys', 'him', 'her', 'them', 'you'].includes(relayM[2])) {
      return { intent: 'relay',
        subtype: relayM[1] === 'ask' ? 'ask-other' : 'tell-other',
        targetName: relayM[2] };
    }
    if (/\b(stop|quit|no more) flirting\b/.test(mv)) {
      return { intent: 'tease', subtype: 'boundary' };
    }
    if (/\b(are you flirting|flirting with me|you like me|you missed me|miss me|think about me|blushing|catch feelings|catching feelings|talk to me like this|say you love me|admit you like me|like me or something)\b/.test(mv)) {
      return { intent: 'tease', subtype: 'callout' };
    }
    if (/^(hey |yo |hi )?(handsome|cutie|beautiful|gorgeous|pretty)$/.test(mv)
        || /\byou (are|were) (kind of |so |really |actually )?(cute|handsome|pretty|fine|hot|adorable)\b/.test(mv)
        || /\byour (kind of |so |really )?(cute|handsome|pretty|fine|hot|adorable)\b/.test(mv)) {
      return { intent: 'tease', subtype: 'accept' };
    }
    if (/\bwould you rather\b/.test(mv)) {
      const opts = mv.replace(/^.*would you rather\s+/, '')
        .split(/\s+or\s+/).map((x) => x.trim()).filter(Boolean);
      return { intent: 'hypothetical', subtype: 'choice',
        options: opts.length === 2 ? opts : [] };
    }
    if (/\b(if i (disappeared|left|vanished|died)|would you (notice|miss me|care if)|notice if i)\b/.test(mv)) {
      return { intent: 'hypothetical', subtype: 'reassure' };
    }
    if (/^(what if|imagine if|imagine|suppose|hypothetically|picture this|in another life|if only)\b/.test(mv)
        || /\bwhat if\b/.test(mv)) {
      return { intent: 'hypothetical', subtype: 'play' };
    }
    if (/\b(if you could|what would you do with|where would you (go|live)|who would you (pick|choose|take|be)|if you had (a million|unlimited|one wish))\b/.test(mv)
        || /^if .{3,60}\b(what would|where would|who would|would you)\b/.test(mv)) {
      return { intent: 'hypothetical', subtype: 'self' };
    }
    if (/^(why( tho| though)?|how so|since when|says who|like what|example|for example|based on what|how come)$/.test(mv)) {
      return { intent: 'followup', subtype: 'why' };
    }
    if (/^(and then( what)?|then what|what happened (next|after that)|and after that|go on|continue|keep going|and)$/.test(mv)) {
      return { intent: 'followup', subtype: 'then' };
    }
    if (/^(wait )?(and (him|her|them|that one|this one)|that one or this one|this one or that one|the other one|what about the other one|which one( tho| though)?)$/.test(mv)) {
      return { intent: 'followup', subtype: 'reference' };
    }
    if (/\b(still think (so|that)|you said (that|earlier|before)|earlier you said|do you still (think|like|rate)|changed your mind|switching sides)\b/.test(mv)) {
      return { intent: 'followup', subtype: 'check' };
    }
    const pivotM = mv.match(
      /^(?:wait |ok but |yeah but |but )?(?:what about|how about) (.+?)(?: tho| though)?$/);
    if (pivotM && !['you', 'it', 'that', 'this', 'me', 'us']
        .includes(pivotM[1].trim())) {
      return { intent: 'followup', subtype: 'pivot',
        topic: cleanTopic(pivotM[1]) };
    }
    const claimStance = /\b(clears|better|best|elite|goated|love|like)\b/.test(mv)
      ? 0.8 : /\b(trash|washed|worse|worst|overrated|hate|fell off)\b/.test(mv)
        ? -0.8 : null;
    if (/\b(debate me|let us debate|argue with me|fight me on (this|that|it)|change my mind|convince me)\b/.test(mv)) {
      return { intent: 'challenge', subtype: 'invite',
        claim: cleanClaim(text), speakerStance: claimStance };
    }
    if (/^(prove it|prove that|prove me wrong|back it up|back that up)$/.test(mv)
        || /\b(prove it|prove me wrong)\b/.test(mv)) {
      return { intent: 'challenge', subtype: 'prove' };
    }
    if (/^(source|receipts|proof|evidence)$/.test(mv)
        || /\b(name|show me|give me|list) (one|a single|a|an|any|some)\b/.test(mv)) {
      return { intent: 'challenge', subtype: 'evidence' };
    }
    if (/\b(admit it|admit you are wrong|admit your wrong|just admit|concede|say you are wrong|say your wrong|take the l)\b/.test(mv)) {
      return { intent: 'challenge', subtype: 'concede' };
    }
    if (/\b(why do you think (that|so)|defend (that|your take|it)|justify (that|it)|how do you figure|make your case|explain why you think)\b/.test(mv)) {
      return { intent: 'challenge', subtype: 'probe' };
    }
    if (/\b(you only (like|say|think|rate)|biased|fanboy|glazing|you would say that)\b/.test(mv)) {
      return { intent: 'challenge', subtype: 'motive',
        claim: cleanClaim(text), speakerStance: claimStance };
    }
    if (/\b(not an argument|proves nothing|strawman|goalposts|your take is|that take is|weak argument)\b/.test(mv)
        || /\b(you are wrong|your wrong|that is cap|both wrong)\b/.test(mv)
        || (/^(nah|no|nope|cap|wrong)\b/.test(mv)
          && mv.split(' ').length >= 4
          && /\b(clears|better|worse|trash|elite|washed|overrated|underrated|fell off|not close)\b/.test(mv))) {
      return { intent: 'challenge', subtype: 'counterclaim',
        claim: cleanClaim(text), speakerStance: claimStance };
    }
  }
  if (/^(yo|hey|hi|hello|wsg|sup|whats good|whats up|wagwan|ayy|morning|good morning|evening)\b/.test(bare)
    && bare.split(' ').length <= 4) return { intent: 'greeting' };
  if (/^(gn|goodnight|good night|bye|byee+|cya|see ya|im out|gtg|later|night)\b/.test(bare)
    && bare.split(' ').length <= 4) return { intent: 'farewell' };
  if (/\b(thank you|thanks|thx|appreciate (it|you)|ty)\b/.test(bare)
    && bare.split(' ').length <= 6) return { intent: 'thanks' };
  if (/\b(i want to die|kill myself|end it all|no reason to live|hurt myself)\b/.test(bare)) {
    return { intent: 'sad', risk: 'crisis' };
  }
  if (/\b(need to vent|venting|rant incoming|im so done|everything sucks|worst day|i give up)\b/.test(bare)) {
    return { intent: 'vent' };
  }
  if (/\b(im|i am|feeling) (so )?(sad|down|depressed|lonely|miserable|crying|stressed|anxious|overwhelmed)\b|\bbad day\b/.test(bare)) {
    return { intent: /stress|anxious|overwhelmed/.test(bare) ? 'stress' : 'sad' };
  }
  if (/^(huh|wym|wdym|what do you mean|come again|say that again)\??$/.test(bare)) {
    return { intent: 'clarify' };
  }
  if (/\b(ur|youre|you are|u are) (ugly|chopped|stupid|dumb|fat|trash|washed)\b/.test(bare)
    || /\b(fuck you|shut up|you suck)\b/.test(bare)) {
    return { intent: 'insult' };
  }
  if (/\b(i need advice|need some advice|any advice|what would (u|you) do|what should i do|how do i deal with|how do i handle|should i (text|call|tell|say|ask|apologize|confront|block|invite|stop|quit|leave|stay|study|sleep|forgive|ignore|reply|wait|move on|say something|keep|double text|lend|pick|choose|train|stick|take|go))\b/.test(bare)) {
    return { intent: 'advice' };
  }
  if (/^why did (the|a|an) \w+/.test(bare)
    || /\b(that was funny right|was that funny|knock knock)\b/.test(bare)
    || (/\b(lol|lmao|lmfao|haha+)\b/.test(bare)
      && bare.split(' ').length >= 5)) {
    return { intent: 'funny' };
  }
  if (/^(so |ok so |bro |listen |wait )?(yesterday|last night|earlier today|this morning|one time|story time|long story|guess what happened|so i was|so we were|bro listen)\b/.test(bare)
    || /\b(guess what happened|story time|long story but|u wont believe|you wont believe)\b/.test(bare)
    || (/\bmy (cat|dog|phone|wifi|alarm|teacher|cousin|neighbor|neighbour)\b.*\b(knocked|died|fell|went down|looked at me|woke|gave up|borrowed|returned)\b/.test(bare)
      && bare.split(' ').length >= 6)) {
    return { intent: 'story' };
  }
  const opinionQ = bare.match(
    /(?:what (?:do|does) (?:u|you|yall) think (?:about|of)|thoughts on|opinion on|rate|how do you feel about)\s+(.+)$/);
  if (opinionQ) return { intent: 'opinion-question', topic: opinionQ[1] };
  const whoWhat = bare.match(
    /^(who|what|when|where|why|how many|how much|how old|how long|which year|what year) (?:is|are|was|were|did|does|do)?\s*(.+)$/);
  if (whoWhat && !/\bthink\b/.test(bare)) {
    return { intent: 'factual', topic: cleanTopic(whoWhat[2]) };
  }
  if (/^(is|are|do|does|did|can|could|will|would|should)\b/.test(bare)
    && (/\?$/.test(t) || bare.split(' ').length >= 3)) {
    return { intent: 'yesno' };
  }
  const appearanceSelf = bare.match(
    /^(?:am i|do you think im|do u think im|u think im) (ugly|chopped)$/);
  if (appearanceSelf) return { intent: 'appearance', topic: 'you' };
  const appearanceOther = bare.match(
    /^([a-z0-9]+) is (?:so |actually )?(ugly|chopped)$/);
  if (appearanceOther
    && !['that', 'this', 'it', 'he', 'she'].includes(appearanceOther[1])) {
    return {
      intent: 'appearance', topic: appearanceOther[1],
      claim: cleanClaim(text)
    };
  }
  const claimMatch = bare.match(
    /^(.{2,40}?)\s+(is|are|was|were)\s+(better|worse|elite|trash|garbage|goated|washed|overrated|underrated|the goat|the best|the worst|clearing|clears)\b/);
  if (claimMatch) {
    return {
      intent: 'opinion', topic: cleanTopic(claimMatch[1]),
      claim: cleanClaim(text)
    };
  }
  const clears = bare.match(/^(.{2,30}?)\s+(clears|beats|destroys|owns)\s+(.+)$/);
  if (clears) {
    return {
      intent: 'opinion', topic: cleanTopic(clears[1]),
      claim: cleanClaim(text)
    };
  }
  if (/\b(i just|guess what|update:|big news|we won|i won|got the job|passed|failed|broke up|got fired|got accepted)\b/.test(bare)) {
    return {
      intent: /\b(failed|broke up|got fired)\b/.test(bare)
        ? 'news-bad' : 'news-good'
    };
  }
  return {};
}

function normalizeDiscourse(input, context) {
  const d = typeof input === 'string' ? { text: input }
    : isObj(input) ? input : {};
  const text = str(d.text ?? d.message ?? d.content ?? d.utterance
    ?? d.input);
  const inferred = inferFromText(text);
  const rawIntent = str(d.intent ?? d.kind ?? d.speechAct
    ?? d.category ?? d.type).toLowerCase();
  const intent = INTENT_ALIASES[rawIntent] ?? inferred.intent
    ?? (text ? 'statement' : 'ambient');
  const subjectObj = isObj(d.subject) ? d.subject
    : isObj(d.entity) ? d.entity : null;
  const topic = cleanTopic(
    d.topic ?? subjectObj?.name ?? subjectObj?.label
    ?? (typeof d.subject === 'string' ? d.subject : null)
    ?? (typeof d.entity === 'string' ? d.entity : null)
    ?? inferred.topic ?? context?.topic ?? '');
  const answer = extractAnswer(d)
    ?? (context?.answer ? extractAnswer(context) : null);
  const mood = str(d.mood ?? d.emotion ?? d.sentiment?.mood
    ?? (typeof d.sentiment === 'string' ? d.sentiment : '')
    ?? context?.mood).toLowerCase();
  return {
    text,
    intent,
    topic,
    subjectKind: str(d.subjectKind ?? subjectObj?.kind
      ?? d.entityKind).toLowerCase() || null,
    pronoun: str(d.pronoun ?? subjectObj?.pronoun).toLowerCase() || null,
    number: str(d.number ?? subjectObj?.number).toLowerCase() || null,
    claim: cleanClaim(d.claim ?? d.proposition ?? inferred.claim ?? ''),
    subtype: str(d.subtype ?? d.moveSubtype ?? inferred.subtype)
      .toLowerCase() || null,
    audience: str(d.audience ?? d.directedness?.audience
      ?? context?.audience).toLowerCase() || null,
    speakerStance: stanceValue(d.speakerStance
      ?? context?.speakerStance ?? inferred.speakerStance),
    targetName: str(d.targetName ?? d.relayTarget
      ?? d.directedness?.addressedOtherName ?? inferred.targetName),
    stance: stanceValue(d.stance ?? d.opinion ?? context?.stance),
    mood,
    answer,
    answerBool: d.answerBool ?? d.verdict ?? d.truth ?? null,
    choice: str(d.choice ?? d.pick ?? d.selected),
    options: Array.isArray(d.options) && d.options.length
      ? d.options.map(str).filter(Boolean)
      : (inferred.options ?? []),
    reason: str(d.reason ?? d.detail),
    aspect: str(d.aspect).toLowerCase(),
    directed: Boolean(d.directed ?? d.addressed ?? d.mentioned
      ?? context?.directed ?? context?.addressed),
    ambient: Boolean(d.ambient ?? context?.ambient),
    speaker: str(d.speaker ?? d.author ?? d.name ?? d.from),
    risk: str(d.risk ?? inferred.risk),
    category: str(d.category ?? d.domain).toLowerCase(),
    isQuestion: Boolean(d.isQuestion ?? /\?\s*$/.test(text)
      ?? d.questionType),
    recentText: str(d.recentText ?? context?.recentText),
    hour: context?.hour != null && Number.isFinite(Number(context.hour))
      ? Number(context.hour)
      : context?.now instanceof Date ? context.now.getHours() : null
  };
}

// Stable per-bot stance when none was supplied: same bot, same
// topic, same side of the argument across the whole conversation;
// different bots land differently, so the room can actually argue.
function derivedStance(persona, topic) {
  if (!topic) return 0;
  if (persona.archetype === 'ovo' && /drake/i.test(topic)) return 0.9;
  const h = hashString(`${persona.botId}|${persona.archetype}|${topic.toLowerCase()}`);
  return ((h % 2001) / 1000) - 1; // -1..1
}

function lengthTarget(inputWords, act, persona, subtype = '') {
  // Mirror the room: a 2-word message gets a few words back, a
  // paragraph earns a fuller reply — capped per act so acks stay
  // acks and support never becomes an essay.
  let target;
  if (inputWords <= 3) target = 3;
  else if (inputWords <= 8) target = 6;
  else if (inputWords <= 20) target = 11;
  else if (inputWords <= 45) target = 16;
  else target = 20;
  if (persona.length === 'short') target = Math.round(target * 0.8);
  if (persona.length === 'long') target = Math.round(target * 1.25);
  if (persona.typing === 'terse') target = Math.min(target, 6);
  const caps = {
    ack: 2, answer: 40, react: 8, ask: 12, joke: 14,
    disagree: 16, support: 18, silence: 0
  };
  const floors = { support: 8, disagree: 3, joke: 3, ask: 2 };
  if (subtype === 'advice') target = Math.max(target, 11);
  // "prove it" is two words in, but a two-word defense is a shrug;
  // debate/hypothetical moves earn a full line, teasing stays short.
  if (/^(challenge|hypothetical|followup)-(defend|counter|evidence|play|self|why|pivot|reference)/.test(subtype)) {
    target = Math.max(target, 8);
  }
  if (subtype.startsWith('tease-')) target = Math.min(target, 10);
  if (subtype === 'story') target = Math.max(target, 8);
  const cap = /^(challenge|hypothetical|followup)-/.test(subtype) ? 18
    : subtype.startsWith('opinion') ? 18
    : subtype === 'advice' ? 22
    : subtype === 'story' ? 16
    : subtype === 'funny' && inputWords >= 5 ? 14
    : (caps[act] ?? 14);
  target = Math.min(target, cap);
  target = Math.max(target, floors[act] ?? 1);
  return target;
}

function lengthBand(words) {
  if (words <= 4) return 'micro';
  if (words <= 8) return 'short';
  if (words <= 16) return 'medium';
  return 'long';
}

// --- planner ----------------------------------------------------------
// Decides the move, not the words. Returns a plan composeReply can
// execute without re-reading the room:
// { act, subtype, intent, topic, claim, stance, valence, length,
//   targetWords, parts, energy, mean, answer, choice, reason }

export function planResponse(discourseInput, context = {}) {
  const ctx = isObj(context) ? context : {};
  const d = normalizeDiscourse(discourseInput, ctx);
  const persona = resolvePersona(ctx);
  const recent = recentFingerprints(ctx, d.topic);
  const inputWords = wordCount(d.text);
  const rng = resolveRng(ctx, null);

  const lastAct = str(ctx.lastAct ?? ctx.previousAct
    ?? recent.acts[recent.acts.length - 1]).toLowerCase();
  const consecutiveAcks = Number(ctx.consecutiveAcks
    ?? ctx.ackStreak ?? (lastAct === 'ack' ? 1 : 0)) || 0;
  const ambient = d.ambient || (!d.directed && ctx.ambient === true);
  const crisis = d.risk === 'crisis' || d.mood === 'crisis';
  const religion = d.category === 'religion' || d.intent === 'religion';

  const base = {
    intent: d.intent,
    topic: d.topic,
    claim: d.claim,
    speaker: d.speaker,
    audience: d.audience,
    directed: d.directed,
    ambient,
    inputWords,
    archetype: persona.archetype,
    dialect: persona.dialect,
    energy: persona.energy,
    mean: persona.mean,
    seed: ctx.seed ?? null
  };
  const plan = (act, subtype, extra = {}) => {
    const targetWords = lengthTarget(inputWords, act, persona, subtype);
    return {
      ...base,
      act,
      subtype,
      stance: extra.stance ?? d.stance ?? 0,
      valence: extra.valence ?? 0,
      answer: extra.answer ?? null,
      choice: extra.choice ?? '',
      targetWords,
      length: lengthBand(targetWords),
      // Double-text only when the incoming message earned it and
      // the act tolerates it. Facts and acks are always one part.
      parts: extra.parts ?? (
        ['react', 'joke', 'disagree', 'support'].includes(act)
        && inputWords >= 10 && persona.energy >= 0.45
        && rng() < 0.35 ? 2 : 1),
      energy: extra.energy ?? persona.energy,
      mean: extra.mean ?? persona.mean,
      reason: extra.reason ?? subtype
    };
  };

  if (!d.text && !d.topic && !d.answer && d.intent === 'ambient') {
    return plan('silence', 'empty', { reason: 'nothing to answer' });
  }

  // Crisis / serious distress outranks every other read. No jokes,
  // no mean, no debate.
  if (crisis) {
    return plan('support', 'crisis',
      { mean: 0, energy: 0.3, parts: 1, valence: -1 });
  }
  if (['sad', 'vent', 'stress', 'support'].includes(d.intent)
    || ['sad', 'venting', 'depressed', 'lonely'].includes(d.mood)) {
    const subtype = d.intent === 'vent' || d.mood === 'venting'
      ? 'vent'
      : d.intent === 'stress' || d.mood === 'stressed'
        ? 'stress' : 'sad';
    return plan('support', subtype,
      { mean: 0, energy: Math.min(persona.energy, 0.5), valence: -1 });
  }

  // --- ack-loop killer ---------------------------------------------
  // An acknowledgement answering an acknowledgement is silence.
  // Ambient filler ("ok", "yeah", "lol" to nobody) is silence.
  // A first closing ack still gets one short human ack back.
  const ackLike = ['ack', 'closing'].includes(d.intent);
  if (ackLike) {
    if (consecutiveAcks >= 1 || lastAct === 'ack') {
      return plan('silence', 'ack-loop',
        { reason: 'ack answering an ack — thread is closed' });
    }
    if (ambient && !d.directed) {
      return plan('silence', 'ambient-ack',
        { reason: 'ambient filler needs no reply' });
    }
    const bareText = d.text.toLowerCase().replace(/[.!?]+$/g, '').trim();
    const closingWords = ['perfect', 'ok', 'okay', 'cool', 'nice',
      'good', 'fine', 'alright', 'aight'];
    return plan('ack',
      d.intent === 'closing' || closingWords.includes(bareText)
        ? 'closing' : 'confirm',
      { parts: 1 });
  }
  if (d.intent === 'greeting') {
    if (ambient && !d.directed && rng() < 0.5) {
      return plan('silence', 'ambient-greeting');
    }
    return plan('ack', 'greeting', { parts: 1 });
  }
  if (d.intent === 'farewell') return plan('ack', 'farewell', { parts: 1 });
  if (d.intent === 'thanks') return plan('ack', 'thanks', { parts: 1 });
  if (d.intent === 'request') return plan('ack', 'confirm', { parts: 1 });

  // --- factual / yes-no / choice: clean answer or honest unknown --
  if (d.intent === 'factual' || d.intent === 'religion'
    || (d.answer && d.isQuestion)) {
    if (d.answer) {
      const text = d.answer.text
        ?? renderStructuredFact(d.answer.structured, d);
      if (text) {
        return plan('answer', 'factual',
          { answer: text, parts: 1, mean: religion ? 0 : persona.mean });
      }
    }
    return plan('answer', religion ? 'unknown-respectful' : 'unknown',
      { parts: 1, mean: 0, reason: 'no answer supplied — admit, never invent' });
  }
  if (d.intent === 'yesno') {
    if (d.answer?.text) {
      return plan('answer', 'factual', { answer: d.answer.text, parts: 1 });
    }
    const verdict = typeof d.answerBool === 'boolean'
      ? (d.answerBool ? 'yes' : 'no')
      : str(d.answerBool).toLowerCase();
    if (['yes', 'no', 'maybe'].includes(verdict)) {
      return plan('answer', verdict, { parts: 1 });
    }
    return plan('answer', 'unknown', { parts: 1, mean: 0 });
  }
  if (d.intent === 'choice') {
    let choice = d.choice;
    if (!choice && d.options.length) {
      const h = hashString(`${persona.botId}|${d.options.join('|')}`);
      choice = d.options[h % d.options.length];
    }
    if (choice) return plan('answer', 'choice', { choice, parts: 1 });
    return plan('ask', 'choice', { parts: 1 });
  }

  // --- social reads --------------------------------------------------
  // Ambient room talk is not an invitation just because it has a
  // take in it. Opinion/news/anger between other people used to
  // join 100% of the time (only plain statements and laughs were
  // gated) — a commentator on every human conversation. Each
  // shape now earns its join chance; a question thrown to the
  // room is the one ambient shape that actually invites a side.
  const ambientPass = (chance, subtype) => {
    if (!ambient || d.directed) return null;
    return rng() < chance ? null
      : plan('silence', subtype,
        { reason: 'ambient room talk, no invitation to join' });
  };
  // --- discourse moves (child B) ----------------------------------
  // Debate, teasing, hypotheticals, follow-ups, relays. Ambient
  // joining is gated per shape: a group-addressed debate invites
  // a side, flirting between other people does not invite a bot,
  // a follow-up to someone else's thread mostly stays theirs.
  if (d.intent === 'challenge') {
    const gated = ambientPass(
      d.audience === 'group' ? 0.65
        : 0.3 + persona.energy * 0.35, 'ambient-challenge');
    if (gated) return gated;
    const stance = d.stance
      ?? derivedStance(persona, d.topic || d.claim);
    const sub = d.subtype ?? 'counterclaim';
    if (sub === 'evidence') {
      return plan('disagree', 'challenge-evidence',
        { stance, valence: -0.4 });
    }
    if (sub === 'concede') {
      // Mean/instigator bots hold; warm bots concede the fair
      // part sometimes. Nobody just surrenders on demand.
      return persona.mean >= 0.45 || rng() < 0.6
        ? plan('disagree', 'challenge-hold',
          { stance, valence: -0.4, parts: 1 })
        : plan('react', 'challenge-concede',
          { stance, valence: 0.3, parts: 1 });
    }
    if (['prove', 'probe', 'invite', 'motive'].includes(sub)
        && !(sub === 'invite' && d.claim
          && d.speakerStance != null
          && Math.sign(d.speakerStance) !== Math.sign(stance)
          && Math.abs(stance) >= 0.25)) {
      return plan('disagree', 'challenge-defend',
        { stance, valence: -0.3 });
    }
    // Counterclaim / motive / rebuttal: compare the speaker's
    // stance on the topic with this bot's stable stance. Same
    // side earns a concede/agree-add (real debaters do this);
    // opposite sides counter; no strong side probes.
    if (d.speakerStance != null && Math.abs(stance) >= 0.25
        && Math.sign(d.speakerStance) === Math.sign(stance)) {
      return plan('react', 'challenge-concede',
        { stance, valence: 0.4, parts: 1 });
    }
    if (Math.abs(stance) < 0.22 && rng() < 0.4) {
      return plan('ask', 'challenge-probe',
        { stance, valence: -0.2, parts: 1 });
    }
    return plan('disagree', 'challenge-counter',
      { stance: stance || -0.7, valence: -0.6 });
  }
  if (d.intent === 'tease') {
    const gated = ambientPass(0.12, 'ambient-tease');
    if (gated) return gated;
    const sub = d.subtype ?? 'callout';
    if (sub === 'boundary') {
      return plan('joke', 'tease-boundary',
        { mean: 0, valence: 0.5, parts: 1 });
    }
    return plan('joke', `tease-${sub}`,
      { mean: Math.min(persona.mean, 0.55), valence: 1,
        // Split thought, like a person double-texting the tease.
        parts: rng() < 0.3 ? 2 : 1 });
  }
  if (d.intent === 'hypothetical') {
    const gated = ambientPass(
      d.audience === 'group' ? 0.6
        : 0.35 + persona.energy * 0.3, 'ambient-hypothetical');
    if (gated) return gated;
    const sub = d.subtype ?? 'play';
    if (sub === 'choice') {
      let choice = d.choice;
      if (!choice && d.options.length) {
        const h = hashString(
          `${persona.botId}|${d.options.join('|')}`);
        choice = d.options[h % d.options.length];
      }
      if (choice) {
        return plan('react', 'hypothetical-choice',
          { choice, valence: 0.6, parts: 1 });
      }
      return plan('react', 'hypothetical-play', { valence: 0.6 });
    }
    if (sub === 'reassure') {
      return plan('react', 'hypothetical-reassure',
        { mean: 0, valence: 1, parts: 1 });
    }
    return plan('react', `hypothetical-${sub}`, { valence: 0.6 });
  }
  if (d.intent === 'followup') {
    const gated = ambientPass(0.2, 'ambient-followup');
    if (gated) return gated;
    const sub = d.subtype ?? 'why';
    const stance = d.stance
      ?? derivedStance(persona, d.topic || d.claim);
    if (sub === 'reference' && !d.topic) {
      // "and him?" with nothing to resolve against: clarify like
      // a person who lost the thread, never invent a referent.
      return plan('ask', 'followup-reference',
        { stance, valence: 0, parts: 1 });
    }
    return plan('react', `followup-${sub}`,
      { stance, valence: sub === 'then' ? 0.5 : 0 });
  }
  if (d.intent === 'relay') {
    const gated = ambientPass(0.25, 'ambient-relay');
    if (gated) return gated;
    return plan('joke', 'relay-deflect',
      { mean: Math.min(persona.mean, 0.5), valence: 0.4, parts: 1 });
  }
  if (d.intent === 'appearance') {
    const gated = ambientPass(0.3, 'ambient-appearance');
    if (gated) return gated;
    // "jan is ugly" gets a defense of jan, never a take template
    // built out of the insult. "am i ugly" gets reassurance.
    if (d.topic === 'you' || !d.topic) {
      return plan('support', 'reassure', { mean: 0, valence: 1, parts: 1 });
    }
    return plan('disagree', 'defend',
      { stance: 0.8, valence: 1, mean: Math.min(persona.mean, 0.5) });
  }
  if (d.intent === 'insult') {
    // An insult aimed at someone else is human beef; piling in
    // escalates it. Directed insults still clap back below.
    const gated = ambientPass(0.15, 'ambient-insult');
    if (gated) return gated;
    // Mean bots clap back, warm bots shrug it off. Never roast a
    // person who is venting — that path returned above.
    return persona.mean >= 0.45
      ? plan('disagree', 'clapback', { valence: -1 })
      : plan('react', 'shrug', { valence: 0, parts: 1 });
  }
  if (d.intent === 'advice') {
    // A dilemma wants a lean about their situation (or the one
    // deciding question), never an opinion template about a noun.
    return plan('ask', 'advice',
      { parts: 1, mean: 0, valence: 0, reason: 'advice: lean + deciding question' });
  }
  if (d.intent === 'story') {
    return plan('react', 'story',
      { parts: 1, mean: 0, valence: 1, reason: 'story: react to detail + follow up' });
  }
  if (d.intent === 'clarify') return plan('ask', 'clarify', { parts: 1 });
  if (d.intent === 'funny') {
    if (ambient && !d.directed
      && !(persona.energy >= 0.85 && rng() < 0.3)) {
      return plan('silence', 'ambient-laugh');
    }
    return plan('react', 'funny', { valence: 1, parts: 1 });
  }
  if (d.intent === 'news-good' || d.mood === 'hyped') {
    const gated = ambientPass(0.3 + persona.energy * 0.3, 'ambient-news');
    if (gated) return gated;
    return plan('react', 'news-good',
      { valence: 1, energy: Math.max(persona.energy, 0.65) });
  }
  if (d.intent === 'news-bad') {
    const gated = ambientPass(0.25, 'ambient-news');
    if (gated) return gated;
    return plan('react', 'news-bad', { valence: -1, mean: 0 });
  }
  if (d.intent === 'angry' || d.mood === 'angry') {
    const gated = ambientPass(0.2, 'ambient-angry');
    if (gated) return gated;
    return plan('react', 'angry-side', { valence: -1, mean: 0 });
  }
  if (d.intent === 'joke') {
    const gated = ambientPass(0.3, 'ambient-joke');
    if (gated) return gated;
    return plan('joke', persona.mean >= 0.6 ? 'mean' : 'tease',
      { valence: 1 });
  }

  // --- opinion: take a side, consistently ---------------------------
  if (['opinion', 'opinion-question'].includes(d.intent)) {
    const stance = d.stance ?? derivedStance(persona, d.topic || d.claim);
    const asked = d.intent === 'opinion-question';
    const gated = ambientPass(
      asked ? 0.55 : 0.15 + persona.energy * 0.35, 'ambient-opinion');
    if (gated) return gated;
    if (Math.abs(stance) < 0.22 && !asked && d.claim) {
      // No strong side + a claim on the table: push back lightly
      // or ask, rather than mumbling a non-take.
      return rng() < 0.5
        ? plan('ask', 'opinion', { stance, parts: 1 })
        : plan('react', 'mixed', { stance, valence: 0 });
    }
    const subtype = stance >= 0.22 ? 'positive'
      : stance <= -0.22 ? 'negative' : 'mixed';
    return plan(subtype === 'negative' && d.claim && !asked
      ? 'disagree' : 'react',
    `opinion-${subtype}`,
    { stance, valence: Math.sign(stance) });
  }

  // --- plain statement / ambient chat --------------------------------
  if (ambient && !d.directed) {
    // Ambient room talk: mostly silence, occasionally a short
    // reaction or a genuine follow-up when energy is high. This
    // is the "join like a person, not a commentator" gate.
    const roll = rng();
    const joinChance = 0.15 + persona.energy * 0.35;
    if (roll > joinChance) {
      return plan('silence', 'ambient',
        { reason: 'ambient statement, no hook' });
    }
    return roll < joinChance / 2
      ? plan('react', 'ambient', { parts: 1 })
      : plan('ask', 'followup', { parts: 1 });
  }
  if (d.isQuestion) return plan('ask', 'followup', { parts: 1 });
  // Directed statement: react, ask, or joke — weighted by persona.
  const roll = rng();
  if (roll < 0.45) return plan('react', 'statement');
  if (roll < 0.75) return plan('ask', 'followup', { parts: 1 });
  return plan('joke', persona.mean >= 0.6 ? 'mean' : 'tease');
}

// --- composer ---------------------------------------------------------
// Builds a candidate pool by composing fragments, filters the dead
// templates + anything the room already said (any bot), scores for
// length-mirroring and persona fit with rng jitter for variety,
// and returns the winner. Facts bypass all of it.

const SLANG_TOKENS =
  /\b(fr|ngl|lowkey|deadass|bet|fasho|aight|ight|wsg|wagwan|goated|elite|cap|twin|gang|bestie|shawty|finna|innit)\b/gi;
const PROFANITY = /\b(fuck|shit|bitch|damn)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;

const ASPECTS = Object.freeze({
  music: ['catalog', 'discography', 'pen', 'run', 'peak', 'consistency'],
  sport: ['game', 'run', 'peak', 'consistency', 'best years'],
  sports: ['game', 'run', 'peak', 'consistency', 'best years'],
  food: ['flavor', 'first bite', 'consistency', 'price'],
  gaming: ['gameplay', 'replay value', 'best mode', 'consistency'],
  film: ['acting', 'best scenes', 'rewatch value'],
  person: ['run', 'peak', 'consistency', 'best work', 'catalog'],
  thing: ['quality', 'best part', 'consistency', 'peak', 'value']
});

const SHRUG_LINES = Object.freeze([
  'aight', 'sure', 'noted', 'riveting', 'ok', 'cool', 'anyway',
  'moving on', 'noted, thanks', 'riveting stuff', 'fascinating',
  'sure thing', 'if you say so', 'noted and ignored'
]);

function aspectList(d, subj) {
  if (d.aspect) return [d.aspect];
  return ASPECTS[d.category]
    ?? (subj.kind === 'person' ? ASPECTS.person : ASPECTS.thing);
}

function expandTemplates(templates, slots, aspects) {
  const out = [];
  for (const t of templates) {
    if (t.includes('{aspect}')) {
      for (const aspect of aspects) {
        out.push(fillSlots(t, { ...slots, aspect }));
      }
    } else {
      out.push(fillSlots(t, slots));
    }
  }
  return out;
}

function ackCandidates(subtype, persona, d) {
  const B = FRAGMENT_BANKS;
  let bases;
  if (subtype === 'thanks') bases = [...B.ackThanks];
  else if (subtype === 'farewell') bases = [...B.ackFarewell];
  else if (subtype === 'greeting') {
    bases = [...B.ackGreeting.filter((g) => {
      if (/morning/.test(g)) return d.hour != null && d.hour < 12;
      if (/evening/.test(g)) return d.hour != null && d.hour >= 17;
      return true;
    }), ...(DIALECT_TOKENS[persona.dialect]?.greeting ?? [])];
    if (d.speaker) {
      bases.push(`yo ${d.speaker}`, `whats good ${d.speaker}`,
        `ayy ${d.speaker}`);
    }
  } else if (subtype === 'closing') {
    bases = [...B.ackClosing];
  } else if (subtype === 'agree') bases = [...B.ackAgree];
  else bases = [...B.ackConfirm];

  const out = [...bases];
  const prefixes = ['ok', 'yeah', 'aight'];
  const prefixable = /^(bet|perfect|cool|good|fair|valid|true|real|facts|set|sorted|handled|done|easy|straight|heard|copy|sure|nice|word|fr|exactly|right)\b/;
  const suffixes = ['then', 'fr'];
  const address = persona.address
    || pickAddress(persona);
  for (const base of bases) {
    const words = wordCount(base);
    const variantOk = ['confirm', 'closing', 'agree', 'thanks']
      .includes(subtype);
    if (variantOk && words <= 2 && prefixable.test(base)
      && !/^(ok|yeah|aight|bet,|cool,)/.test(base)) {
      for (const p of prefixes) out.push(`${p} ${base}`);
    }
    if (variantOk && words <= 2 && !/\b(then|fr|tho)$/.test(base)) {
      for (const s of suffixes) out.push(`${base} ${s}`);
    }
    if (words === 1 && address && persona.slang >= 0.35
      && ['confirm', 'agree'].includes(subtype)
      && hashString(base) % 3 === 0) {
      out.push(`${base} ${address}`);
    }
  }
  return out;
}

function pickAddress(persona) {
  const list = DIALECT_TOKENS[persona.dialect]?.address ?? ['bro'];
  return list[hashString(persona.botId) % list.length];
}

function opinionCandidates(plan, d, subj, slots, aspects, rng = Math.random, persona = null) {
  const B = FRAGMENT_BANKS;
  const stance = plan.stance ?? d.stance ?? 0;
  const person = subj.kind === 'person' && Boolean(d.topic);
  let cores;
  if (stance >= 0.22) {
    cores = expandTemplates(
      person ? B.opinionPosPerson : B.opinionPosThing, slots, aspects);
    if (d.claim) cores.push(...expandTemplates(
      B.opinionClaimAgree, slots, aspects));
  } else if (stance <= -0.22) {
    cores = expandTemplates(
      person ? B.opinionNegPerson : B.opinionNegThing, slots, aspects);
    if (d.claim) cores.push(...expandTemplates(
      B.opinionClaimDisagree, slots, aspects));
  } else {
    cores = expandTemplates(
      person ? B.opinionMixedPerson : B.opinionMixedThing,
      slots, aspects);
  }
  const out = [...cores];
  for (const core of cores) {
    // Sample dressing per core: full opener x closer cross-product
    // is thousands of candidates for no extra humanity.
    const openers = (persona && persona.slang < 0.4)
      ? B.opinionOpeners.filter(
          (o) => !/^(deadass|ngl|lowkey|fr tho)$/.test(o))
      : B.opinionOpeners;
    for (const opener of shuffled(rng, openers).slice(0, 4)) {
      out.push(`${opener}, ${core}`);
    }
    for (const closer of shuffled(rng, B.opinionClosers).slice(0, 3)) {
      out.push(`${core}, ${closer}`);
    }
    if (d.reason) {
      out.push(`${core}. ${d.reason}`);
      out.push(`${d.reason}, thats why`);
    }
  }
  return out;
}

function buildCandidates(plan, d, persona, rng = Math.random) {
  const B = FRAGMENT_BANKS;
  const subj = resolveSubject(d);
  const slots = {
    topic: d.topic || 'that',
    pron: subj.pronoun,
    poss: subj.possessive,
    obj: subj.object,
    be: subj.be,
    was: subj.was,
    have: subj.have,
    does: subj.does,
    s: subj.s,
    es: subj.es,
    claim: d.claim,
    name: d.speaker || 'this one',
    choice: plan.choice || d.choice,
    target: d.targetName || 'them',
    address: persona.address || pickAddress(persona),
    article: articleFor(d.topic || 'that'),
    detail: detailOf(d.text, d.recentText)
      || (DETAIL_NOUNS.includes(d.topic) ? d.topic : 'that')
  };
  const situation = situationOf(d.text, d.recentText);
  const aspects = aspectList(d, subj);
  const expand = (bank) => expandTemplates(bank, slots, aspects);
  const { act, subtype } = plan;

  // Discourse-move pools (child B). Persona bends the mix: dry /
  // mean-girl / quiet bots deflect flirting, smooth archetypes
  // return it; mean bots counter harder, warm bots concede more
  // (planner already weighted that choice).
  if (subtype?.startsWith('challenge-')
      || subtype?.startsWith('tease-')
      || subtype?.startsWith('hypothetical-')
      || subtype?.startsWith('followup-')
      || subtype === 'relay-deflect') {
    const deflecty = ['dry', 'mean-girl', 'quiet-observer']
      .includes(persona.archetype) || persona.mean >= 0.6;
    let pool;
    switch (subtype) {
      case 'challenge-defend':
        pool = [...expand(B.challengeDefend),
          ...expand(B.followupReason)];
        if (d.topic) {
          pool.push(...opinionCandidates(plan, d, subj, slots,
            aspects, rng, persona).slice(0, 80));
        }
        break;
      case 'challenge-counter':
        pool = [...expand(B.challengeCounter)];
        if (persona.mean >= 0.4) pool.push(...B.disagreePlayful);
        if (d.topic && d.speakerStance != null) {
          pool.push(...opinionCandidates(
            { ...plan, stance: plan.stance || -0.7 },
            d, subj, slots, aspects, rng, persona).slice(0, 80));
        }
        break;
      case 'challenge-evidence':
        pool = [...expand(B.challengeEvidence),
          ...expand(B.challengeDefend).slice(0, 6)];
        break;
      case 'challenge-concede':
        pool = [...B.challengeConcede, ...B.ackAgree.slice(0, 10)];
        break;
      case 'challenge-hold':
        pool = [...B.challengeHold,
          ...expand(B.challengeCounter).slice(0, 5)];
        break;
      case 'challenge-probe':
        pool = [...B.challengeProbe, ...expand(B.askClarify).slice(0, 8)];
        break;
      case 'tease-accept':
        pool = [...B.teaseAccept,
          ...(deflecty ? B.teaseDeflect : B.teaseReturn)];
        break;
      case 'tease-callout':
        pool = [...B.teaseCallout,
          ...(deflecty ? B.teaseDeflect : B.teaseReturn.slice(0, 6))];
        break;
      case 'tease-boundary':
        pool = [...B.teaseBoundary];
        break;
      case 'hypothetical-play':
        pool = [...expand(B.hypotheticalPlay)];
        break;
      case 'hypothetical-self':
        pool = [...B.hypotheticalSelf];
        break;
      case 'hypothetical-choice':
        pool = expand(B.hypotheticalChoice);
        break;
      case 'hypothetical-reassure':
        pool = [...B.hypotheticalReassure];
        break;
      case 'followup-why':
        pool = [...expand(B.followupReason),
          ...expand(B.challengeDefend).slice(0, 6)];
        break;
      case 'followup-then':
        pool = [...B.followupContinue];
        break;
      case 'followup-pivot': {
        // "what about ranked tho" must name ranked back; opinion
        // lines that never mention the topic read as non-answers.
        const all = d.topic
          ? opinionCandidates(plan, d, subj, slots, aspects,
            rng, persona)
          : [...expand(B.followupReference)];
        const named = d.topic
          ? all.filter((l) => l.toLowerCase()
              .includes(d.topic.toLowerCase()))
          : all;
        pool = named.length >= 8 ? named : all;
        break;
      }
      case 'followup-reference':
        pool = d.topic
          ? [...expand(B.followupReference)]
          : ['wait, name them, same one we were talking about?',
            'which one, say the name and i got you',
            'him who, there are like five hims in this chat',
            'wait, which one are we talking about now',
            'the other one or the first one, i lost track',
            'point at them, i need a name here',
            'who, specifically, dont leave me guessing',
            'that one from earlier or a new one'];
        if (d.topic) {
          pool.push(...opinionCandidates(plan, d, subj, slots,
            aspects, rng, persona).slice(0, 40));
        }
        break;
      case 'followup-check':
        pool = [...B.followupCheck,
          ...expand(B.followupReason).slice(0, 4)];
        break;
      default: // relay-deflect
        pool = expand(B.relayDeflect);
    }
    if (plan.audience === 'group'
        && (subtype.startsWith('challenge-')
          || subtype.startsWith('hypothetical-'))) {
      pool.push(...(subtype === 'challenge-concede'
        ? B.groupJoin.slice(2)
        : [B.groupJoin[0], B.groupJoin[1], B.groupJoin[5],
          B.groupJoin[6], B.groupJoin[7]]));
    }
    // Reaction-first variants: humans react, then think. A
    // minority of candidates get a short reaction opener so the
    // pool is not all complete little sentences.
    if (/^(challenge|tease|hypothetical)-/.test(subtype)
        && !['tease-boundary', 'hypothetical-reassure',
          'challenge-concede'].includes(subtype)) {
      const openers = ['nah, ', 'wait, ', 'ok ', 'lol ', 'oh '];
      const variants = [];
      for (const line of pool) {
        if (/^(nah|wait|ok|lol|oh|yeah|ugh|fine|easy|simple|because)\b/.test(line)) continue;
        const h = hashString(`${persona.botId}|${line}`) % 3;
        if (h === 0) {
          variants.push(openers[
            hashString(line) % openers.length] + line);
        }
      }
      pool.push(...variants);
    }
    return pool;
  }

  if (act === 'ack') return ackCandidates(subtype, persona, d);
  if (act === 'answer') {
    if (subtype === 'yes') {
      const base = [...B.answerYes];
      if (d.reason) base.push(`yeah, ${d.reason}`, `yes, ${d.reason}`);
      return base;
    }
    if (subtype === 'no') {
      const base = [...B.answerNo];
      if (d.reason) base.push(`nah, ${d.reason}`, `no, ${d.reason}`);
      return base;
    }
    if (subtype === 'maybe') return [...B.answerMaybe];
    if (subtype === 'choice') return expand(B.answerChoice);
    const unknown = [...B.answerUnknown];
    if (subtype === 'unknown-respectful') {
      unknown.push('i dont wanna guess on faith stuff',
        'not gonna speak on that without actually knowing',
        'thats not something i should guess about');
    }
    return unknown;
  }
  if (act === 'support') {
    if (subtype === 'crisis') return [...B.supportSerious];
    if (subtype === 'reassure') return [...B.reassure];
    // Specific before generic: name the boss/exam/rent/dog and
    // ask the follow-up that fits it. Generic lines stay in the
    // pool for anti-repeat depth; relevance scoring prefers the
    // situation lines (they share content words with the vent).
    const specific = situation ? [...situation.support] : [];
    if (subtype === 'vent') {
      return [...specific, ...B.supportVent, ...B.supportSad.slice(0, 8)];
    }
    if (subtype === 'stress') {
      return [...specific, ...B.supportStress, ...B.supportSad.slice(0, 6)];
    }
    return [...specific, ...B.supportSad];
  }
  if (act === 'ask') {
    if (subtype === 'advice') {
      const specific = situation ? [...situation.advice] : [];
      const detailLines = slots.detail !== 'that'
        ? expand(B.adviceDetail) : [];
      return [...specific, ...detailLines, ...B.adviceGeneric];
    }
    if (subtype === 'clarify') return expand(B.askClarify);
    if (subtype === 'opinion') return expand(B.askOpinion);
    if (subtype === 'choice') return expand(B.askChoice);
    return expand(B.askFollowup);
  }
  if (act === 'joke') {
    const pool = [...expand(B.jokeTease), ...B.jokeObservational];
    if (persona.mean >= 0.45 || subtype === 'mean') {
      pool.push(...B.jokeMean);
    }
    if (persona.humor === 'self-deprecating' || persona.mean < 0.3) {
      pool.push(...B.jokeSelf);
    }
    return pool;
  }
  if (act === 'disagree') {
    if (subtype === 'defend') return expand(B.defendPerson);
    if (subtype === 'clapback') {
      return persona.mean >= 0.6
        ? [...B.clapback, ...B.jokeMean.slice(0, 6)]
        : [...B.clapback];
    }
    if (subtype?.startsWith('opinion')) {
      return opinionCandidates(plan, d, subj, slots, aspects, rng, persona);
    }
    const pool = [...B.disagreeSoft, ...B.disagreeFirm];
    if (persona.mean >= 0.4) pool.push(...B.disagreePlayful);
    if (d.claim) pool.push(...expand(B.opinionClaimDisagree));
    if (d.topic) {
      pool.push(...opinionCandidates(
        { ...plan, stance: -0.8 }, d, subj, slots, aspects, rng, persona).slice(0, 120));
    }
    return pool;
  }
  // react (default social move)
  if (subtype?.startsWith('opinion')) {
    return opinionCandidates(plan, d, subj, slots, aspects, rng, persona);
  }
  if (subtype === 'funny') {
    // Joke with content: laugh at the detail. Bare laughter
    // (short input) keeps the short reaction pool.
    return slots.detail !== 'that'
        && (wordCount(d.text) >= 5 || d.recentText)
      ? [...expand(B.jokeDetail), ...B.reactFunny]
      : [...B.reactFunny];
  }
  if (subtype === 'story') {
    return slots.detail !== 'that'
      ? [...expand(B.storyDetail), ...B.storyReact]
      : [...B.storyReact];
  }
  if (subtype === 'news-good') return [...B.reactHype, ...B.reactNewsGood];
  if (subtype === 'news-bad') {
    return [...(situation ? situation.support : []),
      ...B.reactNewsBad];
  }
  if (subtype === 'angry-side') return [...B.reactAngrySide];
  if (subtype === 'shrug') return [...SHRUG_LINES];
  if (subtype === 'mixed') {
    return opinionCandidates(
      { ...plan, stance: 0 }, d, subj, slots, aspects, rng, persona);
  }
  // statement / ambient: shock + funny + hype, topic-aware extras
  const pool = [...B.reactShock, ...B.reactFunny.slice(0, 18),
    ...B.reactHype.slice(0, 14)];
  if (d.topic) {
    pool.push(`wait, ${d.topic}??`, `${d.topic} lore is deep`,
      `nah ${d.topic} is a whole thing`,
      `we talking about ${d.topic} now? ok`);
  }
  return pool;
}

// Persona surface transforms. Applied as extra candidates (or to
// all candidates for typing style) so anti-repeat fingerprints
// always match the final text.
function surfaceVariants(candidates, plan, persona) {
  const out = [];
  const dialect = DIALECT_TOKENS[persona.dialect] ?? DIALECT_TOKENS.neutral;
  const address = persona.address || pickAddress(persona);
  for (const raw of candidates) {
    let line = str(raw).replace(/\s+/g, ' ');
    if (!line || /\{[a-z]+\}/i.test(line)) continue;
    // Casual moves stay lowercase fragments even for proper-ish
    // personas: capital + period is the essay voice in a debate,
    // a tease or a what-if.
    const casualMove = /^(challenge|tease|hypothetical|followup)-/
      .test(plan.subtype ?? '') || plan.subtype === 'relay-deflect';
    if (persona.typing === 'proper-ish' && !casualMove) {
      line = line.charAt(0).toUpperCase() + line.slice(1);
      if (wordCount(line) > 3 && !/[.!?]$/.test(line)) line += '.';
    }
    out.push(line);
    const h = hashString(`${persona.botId}|${line}`) % 4;
    if (h === 0 && persona.slang >= 0.55 && address
      && ['react', 'joke', 'disagree'].includes(plan.act)
      && wordCount(line) <= 7 && !line.endsWith(address)) {
      out.push(`${line} ${address}`);
    }
    if (h === 1 && persona.slang >= 0.5 && dialect.agree.length
      && plan.act === 'react' && wordCount(line) <= 6) {
      const agree = dialect.agree[
        hashString(line) % dialect.agree.length];
      if (!line.toLowerCase().startsWith(agree)) {
        out.push(`${agree}, ${line.charAt(0).toLowerCase()}${line.slice(1)}`);
      }
    }
    if (persona.typing === 'caps-when-hyped' && persona.energy >= 0.8
      && plan.act === 'react' && (plan.valence ?? 0) > 0
      && wordCount(line) <= 4 && h === 2) {
      out.push(line.toUpperCase());
    }
  }
  return out;
}

function cleanFactualAnswer(raw) {
  let text = str(raw).split('|||')[0].trim();
  // Strip known tail garbage if an upstream generator appended it;
  // never touch the substance of the answer itself.
  let prev;
  do {
    prev = text;
    text = text.replace(
      /[,;—-]\s*(yeah cooked|cooked|fr|ngl|lowkey|bet|say less|deadass|on god)\.?$/i,
      '').trim();
  } while (text !== prev);
  return text;
}

export function composeReply(planInput, discourseInput, context = {}) {
  const ctx = isObj(context) ? context : {};
  const d = normalizeDiscourse(discourseInput, ctx);
  const persona = resolvePersona(ctx);
  const plan = isObj(planInput) && planInput.act
    ? {
        subtype: 'confirm', stance: d.stance ?? 0, valence: 0,
        parts: 1, targetWords: lengthTarget(
          wordCount(d.text),
          ACTS.includes(planInput.act) ? planInput.act : 'react',
          persona),
        ...planInput
      }
    : planResponse(discourseInput, ctx);
  if (!ACTS.includes(plan.act)) plan.act = 'react';
  const rng = typeof ctx.rng === 'function' ? ctx.rng
    : (ctx.seed ?? plan.seed) != null
      ? rngFromSeed(
          `${ctx.seed ?? plan.seed}|${persona.botId}|${persona.archetype}`)
      : Math.random;

  if (plan.act === 'silence') {
    return {
      text: '', parts: [], act: 'silence',
      subtype: plan.subtype ?? 'silence', fingerprint: '',
      stance: plan.stance ?? 0, targetWords: 0
    };
  }

  // Facts ship clean: exact supplied answer, one part, no opener,
  // no tail, no persona seasoning, no anti-repeat (a fact repeated
  // is still the fact).
  if (plan.act === 'answer' && plan.subtype === 'factual') {
    const raw = plan.answer ?? d.answer?.text
      ?? (d.answer?.structured
        ? renderStructuredFact(d.answer.structured, d) : '');
    const text = cleanFactualAnswer(raw);
    if (text) {
      return {
        text, parts: [text], act: 'answer', subtype: 'factual',
        fingerprint: fingerprintLine(text),
        stance: plan.stance ?? 0, targetWords: wordCount(text)
      };
    }
    plan.subtype = 'unknown';
  }

  const recent = recentFingerprints(ctx, d.topic);
  // Relevance anchor for vent/joke/advice/story: candidates that
  // actually name the user's detail (boss/exam/cat/coupon...)
  // outrank generic lines. Scoped to those acts so opinion/fact
  // selection is untouched.
  const relevanceActs = plan.act === 'support'
    || (plan.act === 'ask' && plan.subtype === 'advice')
    || (plan.act === 'react'
      && ['funny', 'story', 'news-bad'].includes(plan.subtype));
  const anchorWords = relevanceActs
    ? new Set(`${d.text} ${d.recentText ?? ''}`.toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2 && !/^(that|him|her|you|the|and|for|was|are|has|had|his|she|who|how|why|all|any|got|get|one|two|out|off|not|but|can|did|say|see|way|day|now|too|own|old|new|big|few|per|via|yes|yet|run|let|put|set|try|ask|end|far|few|this|with|have|been|just|like|what|when|then|than|them|they|your|yours|about|really|actually|because|today|yesterday|tomorrow|still|again|every|thing|stuff|going|gonna|wanna|would|could|should|funny|right|honestly|bad|time|keep|dont|cant|wont|isnt|didnt|hasnt|havent)$/.test(w)))
    : new Set();
  const pool = surfaceVariants(
    buildCandidates(plan, d, persona, rng), plan, persona);

  const seen = new Set();
  let scored = [];
  const scorePool = (relaxSkeleton) => {
  const out = [];
  for (const line of pool) {
    const fp = fingerprintLine(line);
    if (!fp || seen.has(fp)) continue;
    seen.add(fp);
    if (isBannedLine(line)) continue;
    const words = wordCount(line);
    if (plan.act === 'ack' && words > 5) continue;
    if (words > 34) continue;
    const slang = (line.match(SLANG_TOKENS) ?? []).length;
    if (slang > 2) continue;
    if (persona.profanity < 0.35 && PROFANITY.test(line)
      && plan.act !== 'support') continue;
    if (persona.emoji < 0.03 && EMOJI.test(line)) continue;
    if (recent.exact.has(fp)) continue;
    const skeleton = skeletonLine(line, d.topic);
    // Skeleton anti-repeat kills same-template-different-topic
    // lines across bots; short acks are exact-match only so the
    // ack pool keeps its full variety.
    if (!relaxSkeleton
      && skeleton.split(' ').filter(Boolean).length >= 3
      && recent.skeletons.has(skeleton)) continue;
    const target = plan.targetWords ?? 6;
    let score = -Math.abs(words - target) * 1.1
      + rng() * (anchorWords.size ? 2 : 5) - slang * 0.4;
    if (anchorWords.size) {
      const shared = new Set(fingerprintLine(line).split(' ')
        .filter((w) => anchorWords.has(w))).size;
      score += Math.min(15, shared * 5);
      // Zero overlap with what they actually said = generic
      // filler ("keep going, i got time" to a car vent). Bury it
      // whenever a detail-anchored candidate exists.
      if (shared === 0 && anchorWords.size >= 2) score -= 5;
      // A follow-up question keeps vent/story/advice threads
      // alive instead of closing them with a flat reaction.
      if (line.includes('?')) score += 1.5;
    }
    if (persona.typing === 'terse') score -= words * 0.35;
    if (persona.length === 'long') score += words * 0.12;
    if (plan.act === 'support' && words >= 4) score += 0.6;
    out.push({ line, fp, score });
  }
  return out;
  };
  scored = scorePool(false);
  if (!scored.length && plan.act !== 'ack') {
    // Skeleton space exhausted (a very long recent window): fall
    // back to exact-match anti-repeat rather than going silent
    // mid-conversation. Acks stay silent instead — that is the
    // loop-killer working as intended.
    seen.clear();
    scored = scorePool(true);
  }

  if (!scored.length) {
    // Pool exhausted by anti-repeat: silence beats repeating
    // ourselves, especially for acks/reactions.
    return {
      text: '', parts: [], act: 'silence',
      subtype: 'anti-repeat-exhausted', fingerprint: '',
      stance: plan.stance ?? 0, targetWords: 0
    };
  }
  scored.sort((a, b) => b.score - a.score);
  const winner = scored[0].line;
  const parts = [winner];

  const wantParts = ['ack', 'answer'].includes(plan.act)
    ? 1 : Math.min(2, Math.max(1, plan.parts ?? 1));
  if (wantParts === 2) {
    const secondBank = plan.act === 'support'
      ? FRAGMENT_BANKS.supportFollowup
      : /^tease-/.test(plan.subtype ?? '')
        ? FRAGMENT_BANKS.teaseCallout
        : /^hypothetical-/.test(plan.subtype ?? '')
          ? ['think about it', 'picture it', 'imagine the group chat',
            'no but actually picture that', 'tell me im wrong']
          : /^followup-/.test(plan.subtype ?? '')
            ? ['thats the whole thing', 'anyway', 'u know what i mean',
              'thats just how it is']
            : FRAGMENT_BANKS.followupPart;
    const followups = shuffled(rng, secondBank);
    const second = followups.find((f) => !isBannedLine(f)
      && !recent.exact.has(fingerprintLine(f))
      && fingerprintLine(f) !== fingerprintLine(winner));
    if (second) parts.push(second);
  }

  return {
    text: parts.join('\n'),
    parts,
    act: plan.act,
    subtype: plan.subtype ?? plan.act,
    fingerprint: fingerprintLine(parts.join(' ')),
    stance: plan.stance ?? 0,
    targetWords: plan.targetWords ?? wordCount(winner)
  };
}

// Convenience: plan + compose in one call.
export function composeResponse(discourse, context = {}) {
  const plan = planResponse(discourse, context);
  const reply = composeReply(plan, discourse, context);
  return { plan, ...reply };
}
