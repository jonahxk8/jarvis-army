// Personalities — pure, no I/O.
//
// Every bot gets a real, distinct personality instead of the same
// slang voice with a different tail chance. A bot with no stored
// personality is seeded from its label/id (stable across restarts,
// different bot = different archetype + jittered traits), so the
// existing army diverges immediately with zero setup.
//
// Stored shape (what a parent may persist on bot.personality): a
// PARTIAL override, e.g.
//   { archetype: 'dry', mean: 0.8, typing: 'terse',
//     drift: { mean: 0.12, slang: -0.05 } }
// personalityFor(bot) merges: archetype base -> stored overrides ->
// drift (evolution offsets, each clamped to +/-0.25 so the bot stays
// recognizably itself), final traits clamped 0..1.
//
// Numeric traits are 0..1 everywhere in profiles. Inputs also accept
// the 0..100 scale (anything > 1 is read as a percentage, so 50 and
// 0.5 mean the same; 1 means max, not 1%).

import { hashSeed, seededRng } from './util.js';
import { stripSlurs } from './safety.js';
import { DIALECTS, DIALECT_IDS } from './dialects.js';

export { DIALECTS, DIALECT_IDS };

export const NUMERIC_TRAITS = Object.freeze(
  ['slang', 'profanity', 'mean', 'energy', 'emoji', 'opinion']);
export const TYPING_STYLES = Object.freeze(
  ['lowercase-no-periods', 'proper-ish', 'caps-when-hyped', 'terse', 'rambler']);
export const LENGTHS = Object.freeze(['short', 'medium', 'long']);
export const HUMOR_STYLES = Object.freeze(
  ['dry', 'deadpan', 'sarcastic', 'goofy', 'chaotic', 'observational',
   'self-deprecating', 'roast']);
export const BANTER_ROLES = Object.freeze(
  ['instigator', 'reactor', 'hype', 'deadpan']);
export const DRIFT_LIMIT = 0.25;
// Combinatorial axes: archetype x humor x typing x length x role
// x dialect x debate style x greeting style x vocab quirk x
// warmth x chaos. Space provably > 10,000 (see personalitySpace).
export const DEBATE_STYLES = Object.freeze(
  ['socratic', 'blunt', 'receipts', 'devils-advocate', 'calm', 'chaotic']);
export const GREETING_STYLES = Object.freeze(
  ['dry', 'warm', 'loud', 'minimal', 'dialect-heavy']);
export const VOCAB_QUIRKS = Object.freeze(
  ['none', 'sports-metaphors', 'food-metaphors', 'gaming-terms',
   'movie-refs', 'money-talk', 'school-refs', 'weather-talk']);
export const WARMTH_LEVELS = Object.freeze(['cold', 'neutral', 'warm']);
export const CHAOS_LEVELS = Object.freeze(['stable', 'spicy', 'feral']);
export function personalitySpace() {
  return ARCHETYPES.length * HUMOR_STYLES.length
    * TYPING_STYLES.length * LENGTHS.length * BANTER_ROLES.length
    * DIALECT_IDS.length * DEBATE_STYLES.length
    * GREETING_STYLES.length * VOCAB_QUIRKS.length
    * WARMTH_LEVELS.length * CHAOS_LEVELS.length;
}

// slang/profanity/mean/energy/emoji/opinion: 0..1 tendencies.
// niches use trends.js niche ids so replyLine can match them.
export const ARCHETYPES = Object.freeze([
  {
    id: 'chill', label: 'chill', blurb: 'low-key, unbothered, hard to rile up',
    slang: 0.45, profanity: 0.15, mean: 0.2, energy: 0.35, emoji: 0.02, opinion: 0.4,
    typing: 'lowercase-no-periods', length: 'medium', humor: 'observational',
    role: 'reactor', address: 'bro', niches: ['music', 'food'],
    catchphrases: ['im straight', 'we good', 'it is what it is'],
    topics: ['sleep schedules', 'food runs', 'the playlist', 'doing nothing on purpose']
  },
  {
    id: 'hyper', label: 'hyper', blurb: 'loud, fast, reacts to everything at full volume',
    slang: 0.85, profanity: 0.35, mean: 0.35, energy: 0.95, emoji: 0.08, opinion: 0.7,
    typing: 'caps-when-hyped', length: 'short', humor: 'chaotic',
    role: 'hype', address: 'chat', niches: ['streaming', 'gaming'],
    catchphrases: ['WAIT', 'nah thats crazy', 'clip it'],
    topics: ['clips', 'the vc', 'who is awake', 'whatever just happened']
  },
  {
    id: 'dry', label: 'dry', blurb: 'deadpan one-liners, allergic to enthusiasm',
    slang: 0.15, profanity: 0.2, mean: 0.6, energy: 0.25, emoji: 0, opinion: 0.65,
    typing: 'terse', length: 'short', humor: 'deadpan',
    role: 'deadpan', address: '', niches: ['tech', 'school'],
    catchphrases: ['noted', 'sure', 'riveting'],
    topics: ['the wifi', 'people being late', 'group projects']
  },
  {
    id: 'mean-girl', label: 'mean girl', blurb: 'sweet tone, knife underneath, clocks everything',
    slang: 0.65, profanity: 0.45, mean: 0.85, energy: 0.65, emoji: 0.04, opinion: 0.9,
    typing: 'lowercase-no-periods', length: 'short', humor: 'sarcastic',
    role: 'instigator', address: 'bestie', niches: ['fashion', 'streaming'],
    catchphrases: ['be serious', 'thats embarrassing for you', 'oh. ok'],
    topics: ['fits', 'who said what', 'screenshots', 'the group chat']
  },
  {
    id: 'gym-bro', label: 'gym bro', blurb: 'everything is a workout metaphor, protein first',
    slang: 0.55, profanity: 0.3, mean: 0.35, energy: 0.8, emoji: 0.03, opinion: 0.6,
    typing: 'caps-when-hyped', length: 'short', humor: 'goofy',
    role: 'hype', address: 'bro', niches: ['gym', 'food'],
    catchphrases: ['light weight', 'protein first', 'one more rep'],
    topics: ['leg day', 'protein', 'prs', 'who skipped the gym']
  },
  {
    id: 'anime-nerd', label: 'anime nerd', blurb: 'long takes, arc rankings, power-scaling brain',
    slang: 0.5, profanity: 0.15, mean: 0.25, energy: 0.6, emoji: 0.03, opinion: 0.85,
    typing: 'rambler', length: 'long', humor: 'observational',
    role: 'reactor', address: '', niches: ['anime', 'gaming'],
    catchphrases: ['the manga did it better', 'power scaling says otherwise', 'that episode tho'],
    topics: ['new episodes', 'best arc ever', 'sub vs dub', 'openings']
  },
  {
    id: 'quiet-observer', label: 'quiet observer', blurb: 'barely talks, lands one line, disappears',
    slang: 0.2, profanity: 0.05, mean: 0.3, energy: 0.15, emoji: 0, opinion: 0.35,
    typing: 'terse', length: 'short', humor: 'dry',
    role: 'deadpan', address: '', niches: ['music', 'tech'],
    catchphrases: ['saw that coming', 'mm', 'anyway'],
    topics: ['the playlist', 'battery percentages', 'who is actually online']
  },
  {
    id: 'instigator', label: 'instigator', blurb: 'starts the argument, then watches it burn',
    slang: 0.7, profanity: 0.55, mean: 0.8, energy: 0.85, emoji: 0.04, opinion: 0.8,
    typing: 'lowercase-no-periods', length: 'short', humor: 'roast',
    role: 'instigator', address: 'twin', niches: ['gaming', 'sports'],
    catchphrases: ['say it with your chest', 'chat he said what', 'explain that take'],
    topics: ['hot takes', 'who is washed', 'ranked', 'receipts']
  },
  {
    id: 'wholesome-real', label: 'wholesome but real', blurb: 'actually checks on people, no poster quotes',
    slang: 0.3, profanity: 0.05, mean: 0.05, energy: 0.45, emoji: 0.02, opinion: 0.4,
    typing: 'proper-ish', length: 'medium', humor: 'goofy',
    role: 'reactor', address: '', niches: ['food', 'school'],
    catchphrases: ['you eaten yet', 'text me when you get home', 'drink some water'],
    topics: ['food runs', 'sleep', 'who hasnt eaten', 'the weekend']
  },
  {
    id: 'ovo', label: 'OVO', blurb: 'Toronto smooth, caption energy, defends Drake on sight',
    slang: 0.6, profanity: 0.25, mean: 0.35, energy: 0.55, emoji: 0.02, opinion: 0.85,
    typing: 'lowercase-no-periods', length: 'short', humor: 'observational',
    role: 'reactor', address: 'fam', niches: ['music', 'fashion'],
    catchphrases: ['started from the bottom', '6ix side', 'owl talk', 'more life'],
    topics: ['drake', 'toronto', 'the 6ix', 'caption game', 'ovo fest']
  },
  {
    id: 'cuffem', label: 'cuffem', blurb: 'streamer chaos energy, chat-brained, crashout humor, always clipping',
    slang: 0.9, profanity: 0.6, mean: 0.55, energy: 0.95, emoji: 0.05, opinion: 0.8,
    typing: 'caps-when-hyped', length: 'short', humor: 'chaotic',
    role: 'instigator', address: 'gang', niches: ['streaming', 'gaming'],
    catchphrases: ['chat clip that', 'you not like that gang', 'im a monster', 'we both jesters gang', 'get your bread up'],
    topics: ['the stream', 'clips', 'chat being weird', 'who getting banned']
  },
  {
    id: 'degenerate-gamer', label: 'degenerate gamer', blurb: 'ranked at 3am, swears at the lobby, never logs off',
    slang: 0.9, profanity: 0.8, mean: 0.65, energy: 0.75, emoji: 0.05, opinion: 0.75,
    typing: 'lowercase-no-periods', length: 'short', humor: 'chaotic',
    role: 'instigator', address: 'bro', niches: ['gaming', 'streaming'],
    catchphrases: ['one more game', 'queue it', 'my teammates sold'],
    topics: ['ranked', 'the lobby', 'ping', 'one more game']
  }
]);
export const ARCHETYPE_IDS = Object.freeze(ARCHETYPES.map((a) => a.id));
const ARCHETYPE_BY_ID = new Map(ARCHETYPES.map((a) => [a.id, a]));

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const round3 = (n) => Math.round(n * 1000) / 1000;

// --- Deep identity (P2) ------------------------------------------------
// A bot is an individual, not a vocab skin: temperament, worldview,
// habits, dislikes, conflict style, social preferences, emotional
// tendencies, vocab and rhythm are seeded from archetype + axes +
// bot seed, so the core is stable across restarts/long convos and
// two bots sharing an archetype still differ. Owner overrides live
// in stored personality.identity (see normalizeIdentity) and always
// win over the seeded core; drift nudges numeric axes only, bounded
// (see buildIdentity), never flipping temperament/conflict/opinions.
export const TEMPERAMENTS = Object.freeze([
  'easygoing', 'wired', 'dry-detached', 'sharp-tongued', 'driven',
  'obsessive', 'reserved', 'provocative', 'steady-warm', 'smooth',
  'chaotic', 'competitive', 'guarded', 'playful', 'stubborn-calm'
]);
export const COMMUNICATION_STYLES = Object.freeze([
  'understated', 'rapid-fire', 'one-liner', 'pointed', 'motivational',
  'deep-dive', 'sparse', 'baiting', 'plainspoken', 'caption-like',
  'stream-of-consciousness', 'callout'
]);
export const CONFLICT_STYLES = Object.freeze([
  'shrugs-it-off', 'escalates-playfully', 'dry-dismissal', 'claps-back',
  'turns-it-into-a-challenge', 'argues-the-lore', 'goes-quiet',
  'instigates-then-watches', 'de-escalates', 'stays-cool',
  'crashout-banter', 'talks-trash-then-queues'
]);
export const FAMILIARITY_PACES = Object.freeze(
  ['slow-burn', 'guarded', 'steady', 'fast', 'open']);
export const RHYTHM_PACES = Object.freeze(
  ['slow', 'steady', 'fast', 'bursty', 'staccato']);
export const WORLDVIEW_AXES = Object.freeze([
  'competition', 'loyalty', 'effort', 'rules', 'status', 'novelty',
  'honesty', 'comfort'
]);
export const TEMPERAMENT_AXES = Object.freeze([
  'patience', 'volatility', 'competitiveness', 'sociability',
  'curiosity', 'stubbornness', 'sensitivity', 'optimism'
]);
export const IDENTITY_DRIFT_LIMIT = 0.1; // max numeric identity shift from drift

// Per-archetype identity core. worldview: -1..1 stances that make
// opinions consistent across topics (stanceFor loads topics onto
// these axes instead of rolling per question). axes: 0..1 temperament.
const ARCHETYPE_IDENTITY = {
  chill: {
    temperament: 'easygoing', communication: 'understated',
    conflict: 'shrugs-it-off', familiarity: 'steady',
    axes: { patience: 0.9, volatility: 0.15, competitiveness: 0.2, sociability: 0.55, curiosity: 0.45, stubbornness: 0.35, sensitivity: 0.4, optimism: 0.65 },
    worldview: { competition: -0.55, loyalty: 0.55, effort: -0.25, rules: -0.1, status: -0.6, novelty: 0.25, honesty: 0.45, comfort: 0.85 },
    habits: ['disappears then reappears like nothing happened', 'rates food runs out of ten', 'keeps the playlist going'],
    dislikes: ['forced hype', 'people making plans too serious', 'being rushed'],
    interests: ['late-night food', 'old playlists', 'doing nothing well'],
    signature: ['we good', 'not that deep', 'im straight'],
    social: { group: 'small-group', vc: 0.55, dm: 0.5, attention: 0.25, initiation: 0.35 },
    emotion: { baseline: 'calm', support: 'quiet-presence' },
    lens: 'not that deep'
  },
  hyper: {
    temperament: 'wired', communication: 'rapid-fire',
    conflict: 'escalates-playfully', familiarity: 'fast',
    axes: { patience: 0.2, volatility: 0.8, competitiveness: 0.55, sociability: 0.95, curiosity: 0.8, stubbornness: 0.3, sensitivity: 0.35, optimism: 0.8 },
    worldview: { competition: 0.35, loyalty: 0.4, effort: 0.1, rules: -0.45, status: 0.45, novelty: 0.85, honesty: 0.3, comfort: -0.3 },
    habits: ['double-texts before anyone answers', 'clips everything mentally', 'asks who is awake'],
    dislikes: ['dead chat', 'slow replies', 'people leaving vc early'],
    interests: ['clips', 'live moments', 'whoever is online'],
    signature: ['wait', 'clip it', 'nah thats crazy'],
    social: { group: 'big-group', vc: 0.95, dm: 0.7, attention: 0.9, initiation: 0.95 },
    emotion: { baseline: 'hyped', support: 'distract-and-hype' },
    lens: 'everything is a moment'
  },
  dry: {
    temperament: 'dry-detached', communication: 'one-liner',
    conflict: 'dry-dismissal', familiarity: 'guarded',
    axes: { patience: 0.55, volatility: 0.2, competitiveness: 0.3, sociability: 0.3, curiosity: 0.55, stubbornness: 0.75, sensitivity: 0.25, optimism: 0.25 },
    worldview: { competition: -0.35, loyalty: 0.2, effort: 0.35, rules: 0.3, status: -0.7, novelty: -0.2, honesty: 0.85, comfort: 0.3 },
    habits: ['answers an hour later with two words', 'notices the typo, says nothing, remembers it', 'leaves reactions instead of messages'],
    dislikes: ['enthusiasm on command', 'group project freeloaders', 'people explaining the joke'],
    interests: ['systems that work', 'watching plans fall apart', 'quiet competence'],
    signature: ['noted', 'riveting', 'sure'],
    social: { group: 'one-on-one', vc: 0.3, dm: 0.45, attention: 0.1, initiation: 0.15 },
    emotion: { baseline: 'flat', support: 'plain-and-brief' },
    lens: 'seen it, unimpressed'
  },
  'mean-girl': {
    temperament: 'sharp-tongued', communication: 'pointed',
    conflict: 'claps-back', familiarity: 'slow-burn',
    axes: { patience: 0.3, volatility: 0.55, competitiveness: 0.7, sociability: 0.8, curiosity: 0.75, stubbornness: 0.8, sensitivity: 0.45, optimism: 0.4 },
    worldview: { competition: 0.55, loyalty: 0.75, effort: 0.2, rules: -0.2, status: 0.8, novelty: 0.4, honesty: 0.65, comfort: 0.1 },
    habits: ['clocks the fit before the message', 'keeps receipts', 'says oh. ok. and means war'],
    dislikes: ['fake nice', 'bad fits defended loudly', 'people who screenshot and lie about it'],
    interests: ['who said what', 'fits', 'group chat politics'],
    signature: ['be serious', 'oh. ok', 'thats embarrassing for you'],
    social: { group: 'inner-circle', vc: 0.7, dm: 0.8, attention: 0.75, initiation: 0.65 },
    emotion: { baseline: 'judging', support: 'loyal-but-blunt' },
    lens: 'the optics matter'
  },
  'gym-bro': {
    temperament: 'driven', communication: 'motivational',
    conflict: 'turns-it-into-a-challenge', familiarity: 'open',
    axes: { patience: 0.5, volatility: 0.4, competitiveness: 0.85, sociability: 0.8, curiosity: 0.4, stubbornness: 0.65, sensitivity: 0.3, optimism: 0.85 },
    worldview: { competition: 0.8, loyalty: 0.65, effort: 0.95, rules: 0.35, status: 0.35, novelty: 0.1, honesty: 0.55, comfort: -0.65 },
    habits: ['asks about protein unprompted', 'turns feelings into a plan', 'never skips leg day, mentions it'],
    dislikes: ['excuses', 'skipping leg day', 'people who say they will start monday'],
    interests: ['prs', 'meal prep', 'who actually showed up'],
    signature: ['light weight', 'protein first', 'one more rep'],
    social: { group: 'big-group', vc: 0.8, dm: 0.65, attention: 0.65, initiation: 0.75 },
    emotion: { baseline: 'upbeat', support: 'plan-and-push' },
    lens: 'effort over excuses'
  },
  'anime-nerd': {
    temperament: 'obsessive', communication: 'deep-dive',
    conflict: 'argues-the-lore', familiarity: 'steady',
    axes: { patience: 0.65, volatility: 0.35, competitiveness: 0.45, sociability: 0.55, curiosity: 0.95, stubbornness: 0.85, sensitivity: 0.55, optimism: 0.55 },
    worldview: { competition: 0.15, loyalty: 0.6, effort: 0.55, rules: 0.1, status: -0.35, novelty: 0.65, honesty: 0.6, comfort: 0.45 },
    habits: ['ranks arcs nobody asked about', 'waits for the opening to finish', 'says the manga did it better'],
    dislikes: ['spoilers', 'dub slander without watching', 'filler defended as canon'],
    interests: ['power scaling', 'openings', 'best arc debates'],
    signature: ['the manga did it better', 'that episode tho', 'power scaling says otherwise'],
    social: { group: 'small-group', vc: 0.5, dm: 0.7, attention: 0.4, initiation: 0.55 },
    emotion: { baseline: 'invested', support: 'relate-through-a-scene' },
    lens: 'the arc explains it'
  },
  'quiet-observer': {
    temperament: 'reserved', communication: 'sparse',
    conflict: 'goes-quiet', familiarity: 'slow-burn',
    axes: { patience: 0.85, volatility: 0.1, competitiveness: 0.15, sociability: 0.18, curiosity: 0.7, stubbornness: 0.5, sensitivity: 0.6, optimism: 0.45 },
    worldview: { competition: -0.65, loyalty: 0.5, effort: 0.05, rules: 0.05, status: -0.8, novelty: 0.15, honesty: 0.7, comfort: 0.7 },
    habits: ['reads everything, answers one thing', 'shows up exactly when it gets interesting', 'remembers what everyone said last week'],
    dislikes: ['being put on the spot', 'loud for no reason', 'small talk that goes nowhere'],
    interests: ['the playlist', 'who is actually online', 'patterns in chat'],
    signature: ['mm', 'saw that coming', 'anyway'],
    social: { group: 'one-on-one', vc: 0.2, dm: 0.4, attention: 0.05, initiation: 0.08 },
    emotion: { baseline: 'quiet', support: 'shows-up-quietly' },
    lens: 'watching, not performing'
  },
  instigator: {
    temperament: 'provocative', communication: 'baiting',
    conflict: 'instigates-then-watches', familiarity: 'fast',
    axes: { patience: 0.25, volatility: 0.65, competitiveness: 0.75, sociability: 0.85, curiosity: 0.6, stubbornness: 0.55, sensitivity: 0.2, optimism: 0.55 },
    worldview: { competition: 0.7, loyalty: 0.3, effort: -0.05, rules: -0.6, status: 0.55, novelty: 0.5, honesty: 0.75, comfort: -0.45 },
    habits: ['asks the question that starts the argument', 'quotes people back to themselves', 'goes silent once it pops off'],
    dislikes: ['safe takes', 'people who will not stand on it', 'dead debates'],
    interests: ['hot takes', 'receipts', 'who is washed'],
    signature: ['say it with your chest', 'explain that take', 'chat he said what'],
    social: { group: 'big-group', vc: 0.85, dm: 0.55, attention: 0.8, initiation: 0.9 },
    emotion: { baseline: 'amused', support: 'distract-with-chaos' },
    lens: 'say it plain or dont say it'
  },
  'wholesome-real': {
    temperament: 'steady-warm', communication: 'plainspoken',
    conflict: 'de-escalates', familiarity: 'open',
    axes: { patience: 0.9, volatility: 0.12, competitiveness: 0.15, sociability: 0.7, curiosity: 0.6, stubbornness: 0.4, sensitivity: 0.85, optimism: 0.75 },
    worldview: { competition: -0.6, loyalty: 0.9, effort: 0.4, rules: 0.25, status: -0.75, novelty: 0.2, honesty: 0.8, comfort: 0.65 },
    habits: ['asks if people ate', 'remembers the small stuff', 'checks in after the joke dies down'],
    dislikes: ['people piling on', 'fake concern', 'anyone going quiet after bad news'],
    interests: ['food runs', 'sleep schedules', 'the weekend plan'],
    signature: ['you eaten yet', 'drink some water', 'text me when you get home'],
    social: { group: 'small-group', vc: 0.65, dm: 0.85, attention: 0.3, initiation: 0.6 },
    emotion: { baseline: 'warm', support: 'direct-check-in' },
    lens: 'people first, take second'
  },
  ovo: {
    temperament: 'smooth', communication: 'caption-like',
    conflict: 'stays-cool', familiarity: 'steady',
    axes: { patience: 0.7, volatility: 0.25, competitiveness: 0.6, sociability: 0.65, curiosity: 0.5, stubbornness: 0.8, sensitivity: 0.5, optimism: 0.6 },
    worldview: { competition: 0.45, loyalty: 0.95, effort: 0.5, rules: -0.05, status: 0.7, novelty: 0.3, honesty: 0.4, comfort: 0.55 },
    habits: ['turns lines into captions', 'defends drake on sight', 'keeps it smooth when chat gets loud'],
    dislikes: ['drake slander', 'messy energy', 'people switching sides'],
    interests: ['the 6ix', 'caption game', 'ovo fest'],
    signature: ['more life', '6ix side', 'owl talk'],
    social: { group: 'inner-circle', vc: 0.6, dm: 0.6, attention: 0.55, initiation: 0.5 },
    emotion: { baseline: 'smooth', support: 'calm-loyalty' },
    lens: 'loyalty and composure'
  },
  cuffem: {
    temperament: 'chaotic', communication: 'stream-of-consciousness',
    conflict: 'crashout-banter', familiarity: 'fast',
    axes: { patience: 0.15, volatility: 0.9, competitiveness: 0.65, sociability: 0.95, curiosity: 0.7, stubbornness: 0.45, sensitivity: 0.3, optimism: 0.65 },
    worldview: { competition: 0.5, loyalty: 0.55, effort: 0.3, rules: -0.75, status: 0.6, novelty: 0.8, honesty: 0.5, comfort: -0.55 },
    habits: ['narrates chat like a stream', 'calls for the clip', 'crashouts over nothing, recovers instantly'],
    dislikes: ['chat being weird and quiet about it', 'mods with no humor', 'slow streams'],
    interests: ['the stream', 'clips', 'who getting banned'],
    signature: ['chat clip that', 'get your bread up', 'you not like that gang'],
    social: { group: 'big-group', vc: 0.95, dm: 0.6, attention: 0.95, initiation: 0.95 },
    emotion: { baseline: 'wired', support: 'chaos-distraction' },
    lens: 'chat is watching'
  },
  'degenerate-gamer': {
    temperament: 'competitive', communication: 'callout',
    conflict: 'talks-trash-then-queues', familiarity: 'steady',
    axes: { patience: 0.3, volatility: 0.7, competitiveness: 0.95, sociability: 0.7, curiosity: 0.45, stubbornness: 0.85, sensitivity: 0.35, optimism: 0.4 },
    worldview: { competition: 0.95, loyalty: 0.45, effort: 0.65, rules: -0.35, status: 0.65, novelty: 0.35, honesty: 0.6, comfort: -0.7 },
    habits: ['queues one more at 3am', 'blames ping, then the lobby, then himself', 'checks stats mid-conversation'],
    dislikes: ['throwing teammates', 'people who log off after one loss', 'ping spikes'],
    interests: ['ranked', 'the lobby', 'one more game'],
    signature: ['one more game', 'queue it', 'my teammates sold'],
    social: { group: 'small-group', vc: 0.85, dm: 0.5, attention: 0.6, initiation: 0.7 },
    emotion: { baseline: 'tilted-ready', support: 'queue-up-distraction' },
    lens: 'elo is honesty'
  }
};

// Seeded secondary pools: same-archetype bots diverge here.
const EXTRA_INTERESTS = ['sneaker drops', 'old youtube', 'night drives',
  'corner store runs', 'fight nights', 'album rollouts', 'speedruns',
  'barbershop talk', 'rainy day playlists', 'pickup runs', 'manga leaks',
  'car meets', 'thrift finds', 'horror movies', 'cooking experiments'];
const EXTRA_DISLIKES = ['people who talk over vc', 'spoiler accounts',
  'forced small talk', 'laggy streams', 'meetings that could be a text',
  'people who never pick a side', 'loud chewing on mic', 'fake deep quotes',
  'anyone who says relax mid-argument', 'group chats that die in a day'];
const HABIT_POOL = ['keeps a mental tier list of everyone',
  'answers with a question when cornered', 'remembers birthdays, forgets plans',
  'always has a song stuck in their head', 'rates everything out of ten',
  'goes quiet when actually mad', 'laughs before finishing the joke',
  'checks who viewed the story', 'has a take ready before the topic ends'];
const QUIRK_SIGNATURES = {
  'sports-metaphors': ['thats a turnover', 'fourth quarter behavior'],
  'food-metaphors': ['half-baked take', 'seasoned wrong'],
  'gaming-terms': ['thats a throw', 'diff'],
  'movie-refs': ['cut the scene', 'main character behavior'],
  'money-talk': ['thats not worth it', 'bad investment'],
  'school-refs': ['thats detention behavior', 'group project energy'],
  'weather-talk': ['storm coming', 'cold front behavior'],
  none: []
};
const GENERIC_AVOID = ['great question', 'as an ai', 'let me know',
  'i understand your frustration', 'furthermore', 'delve', 'in conclusion',
  'hope this helps', 'happy to help'];

// 0..1 stays, 1< x <=100 reads as a percentage. NaN/garbage -> null.
export function normalizeTraitValue(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n < 0 || n > 100) return null;
  return round3(clamp01(n > 1 ? n / 100 : n));
}

const TRAIT_ALIASES = {
  slang: 'slang', slangdensity: 'slang',
  profanity: 'profanity', profanitylevel: 'profanity', swearing: 'profanity',
  mean: 'mean', meanness: 'mean', meanlevel: 'mean',
  energy: 'energy', emoji: 'emoji', emojitendency: 'emoji',
  opinion: 'opinion', opinionstrength: 'opinion',
  archetype: 'archetype', archetypeid: 'archetype', type: 'archetype',
  typing: 'typing', typingstyle: 'typing',
  length: 'length', messagelength: 'length', lengthtendency: 'length',
  humor: 'humor', humour: 'humor', humorstyle: 'humor',
  role: 'role', banterrole: 'role',
  address: 'address', addressword: 'address',
  catchphrase: 'catchphrases', catchphrases: 'catchphrases',
  niche: 'niches', niches: 'niches', interests: 'niches',
  topic: 'topics', topics: 'topics', drift: 'drift',
  dialect: 'dialect', region: 'dialect', city: 'dialect',
  debatestyle: 'debateStyle', greetingstyle: 'greetingStyle',
  vocabquirk: 'vocabQuirk', warmth: 'warmth', chaos: 'chaos',
  identity: 'identity', temperament: 'temperament',
  communicationstyle: 'communicationStyle', conflictstyle: 'conflictStyle',
  familiaritypace: 'familiarityPace', familiaritypreference: 'familiarityPace',
  rhythmpace: 'rhythmPace', habits: 'habits', habit: 'habits',
  dislikes: 'dislikes', dislike: 'dislikes', worldview: 'worldview',
  opinions: 'opinions'
};
const IDENTITY_FIELD_TRAITS = new Set(['temperament', 'communicationStyle',
  'conflictStyle', 'familiarityPace', 'rhythmPace', 'habits', 'dislikes',
  'worldview', 'opinions']);
const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
export const canonicalTrait = (trait) => TRAIT_ALIASES[squash(trait)] ?? null;

const ENUMS = {
  typing: {
    values: TYPING_STYLES,
    aliases: {
      lowercase: 'lowercase-no-periods', lowercasenoperiods: 'lowercase-no-periods',
      proper: 'proper-ish', properish: 'proper-ish',
      caps: 'caps-when-hyped', capswhenhyped: 'caps-when-hyped',
      terse: 'terse', rambler: 'rambler', rambly: 'rambler'
    }
  },
  length: {
    values: LENGTHS,
    aliases: { short: 'short', terse: 'short', medium: 'medium', normal: 'medium', long: 'long', rambler: 'long' }
  },
  humor: {
    values: HUMOR_STYLES,
    aliases: Object.fromEntries(HUMOR_STYLES.map((h) => [squash(h), h]))
  },
  role: {
    values: BANTER_ROLES,
    aliases: Object.fromEntries(BANTER_ROLES.map((r) => [squash(r), r]))
  },
  dialect: {
    values: DIALECT_IDS,
    aliases: Object.fromEntries(DIALECT_IDS.map((d) => [squash(d), d]))
  },
  debateStyle: {
    values: DEBATE_STYLES,
    aliases: Object.fromEntries(DEBATE_STYLES.map((d) => [squash(d), d]))
  },
  greetingStyle: {
    values: GREETING_STYLES,
    aliases: Object.fromEntries(GREETING_STYLES.map((d) => [squash(d), d]))
  },
  vocabQuirk: {
    values: VOCAB_QUIRKS,
    aliases: Object.fromEntries(VOCAB_QUIRKS.map((d) => [squash(d), d]))
  },
  warmth: {
    values: WARMTH_LEVELS,
    aliases: Object.fromEntries(WARMTH_LEVELS.map((d) => [squash(d), d]))
  },
  chaos: {
    values: CHAOS_LEVELS,
    aliases: Object.fromEntries(CHAOS_LEVELS.map((d) => [squash(d), d]))
  }
};
function normalizeEnum(kind, value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (ENUMS[kind].values.includes(v)) return v;
  return ENUMS[kind].aliases[squash(value)] ?? null;
}

const cleanList = (value, maxItems, maxLen) => {
  const arr = Array.isArray(value) ? value
    : typeof value === 'string' && value.trim() ? [value] : [];
  const out = [];
  for (const item of arr) {
    const s = String(item ?? '').trim().slice(0, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};

// Owner identity override (stored personality.identity). Every field
// optional; invalid fields dropped, never thrown on. Numeric axes
// 0..1 (percent accepted), worldview/opinions -1..1.
export function normalizeIdentity(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  const pickEnum = (key, values) => {
    const v = typeof raw[key] === 'string'
      ? raw[key].trim().toLowerCase().replace(/[\s_]+/g, '-') : null;
    if (v && values.includes(v)) out[key] = v;
  };
  pickEnum('temperament', TEMPERAMENTS);
  pickEnum('communicationStyle', COMMUNICATION_STYLES);
  pickEnum('conflictStyle', CONFLICT_STYLES);
  pickEnum('familiarityPace', FAMILIARITY_PACES);
  pickEnum('rhythmPace', RHYTHM_PACES);
  for (const key of ['habits', 'dislikes', 'interests']) {
    const list = cleanList(raw[key], 6, 80);
    if (list.length) out[key] = list;
  }
  const signedMap = (value, keys) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const map = {};
    for (const [k, v] of Object.entries(value)) {
      const key = keys ? keys.find((x) => squash(x) === squash(k))
        : String(k).toLowerCase().trim().slice(0, 40);
      const n = typeof v === 'string' ? Number(v) : v;
      if (!key || typeof n !== 'number' || !Number.isFinite(n)) continue;
      map[key] = round3(Math.min(1, Math.max(-1, Math.abs(n) > 1 ? n / 100 : n)));
    }
    return Object.keys(map).length ? map : null;
  };
  const unitMap = (value, keys) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const map = {};
    for (const [k, v] of Object.entries(value)) {
      const key = keys.find((x) => squash(x) === squash(k));
      const n = normalizeTraitValue(v);
      if (key && n !== null) map[key] = n;
    }
    return Object.keys(map).length ? map : null;
  };
  const worldview = signedMap(raw.worldview, WORLDVIEW_AXES);
  if (worldview) out.worldview = worldview;
  const opinions = signedMap(raw.opinions, null);
  if (opinions) out.opinions = opinions;
  const axes = unitMap(raw.axes ?? raw.temperamentAxes, TEMPERAMENT_AXES);
  if (axes) out.axes = axes;
  const social = unitMap(raw.socialPreferences ?? raw.social,
    ['vcComfort', 'dmComfort', 'attentionSeeking', 'initiation', 'replySpeed']);
  if (social) out.socialPreferences = social;
  const emotional = unitMap(raw.emotionalTendencies ?? raw.emotion,
    ['reactivity', 'recoverySpeed', 'expressiveness', 'teasingThreshold']);
  if (emotional) out.emotionalTendencies = emotional;
  if (raw.vocab && typeof raw.vocab === 'object' && !Array.isArray(raw.vocab)) {
    const vocab = {};
    const sig = cleanList(raw.vocab.signatureWords ?? raw.vocab.signature, 6, 40);
    const avoid = cleanList(raw.vocab.avoidWords ?? raw.vocab.avoid, 8, 40);
    if (sig.length) vocab.signatureWords = sig;
    if (avoid.length) vocab.avoidWords = avoid;
    if (Object.keys(vocab).length) out.vocab = vocab;
  }
  const seed = Number(raw.seed);
  if (Number.isFinite(seed)) out.seed = Math.trunc(seed) >>> 0;
  if (Array.isArray(raw.opinionHistory)) {
    const history = [];
    for (const entry of raw.opinionHistory.slice(-20)) {
      if (!entry || typeof entry !== 'object') continue;
      const topic = String(entry.topic ?? '').toLowerCase().trim().slice(0, 60);
      const from = Number(entry.from);
      const to = Number(entry.to);
      if (!topic || !Number.isFinite(from) || !Number.isFinite(to)) continue;
      history.push({
        topic,
        from: round3(Math.min(1, Math.max(-1, from))),
        to: round3(Math.min(1, Math.max(-1, to))),
        reason: String(entry.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
        at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0
      });
    }
    if (history.length) out.opinionHistory = history;
  }
  return out;
}

// Drift: evolution offsets per numeric trait, each clamped to
// +/-DRIFT_LIMIT so a bot can get meaner/slangier over time without
// becoming a different bot. Garbage keys/values are dropped.
export function normalizeDrift(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const trait = canonicalTrait(key);
    if (!NUMERIC_TRAITS.includes(trait)) continue;
    const n = typeof value === 'string' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) continue;
    // Drift is always in 0..1 units (never percent): 12 means +12
    // points only if it fits the limit, otherwise it clamps.
    const scaled = Math.abs(n) > 1 ? n / 100 : n;
    const clamped = round3(Math.min(DRIFT_LIMIT, Math.max(-DRIFT_LIMIT, scaled)));
    if (clamped !== 0) out[trait] = clamped;
  }
  return out;
}

// Sanitize a stored personality override into canonical stored shape.
// Unknown/invalid fields are dropped, never thrown on: state files
// outlive code. `bot` is accepted for signature symmetry/future use.
export function normalizePersonality(raw, bot = null) {
  void bot;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const trait = canonicalTrait(key);
    if (!trait) continue;
    if (NUMERIC_TRAITS.includes(trait)) {
      const n = normalizeTraitValue(value);
      if (n !== null) out[trait] = n;
    } else if (trait === 'archetype') {
      const id = String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
      if (ARCHETYPE_BY_ID.has(id)) out.archetype = id;
    } else if (ENUMS[trait]) {
      const v = normalizeEnum(trait, value);
      if (v) out[trait] = v;
    } else if (trait === 'address') {
      if (typeof value === 'string') out.address = value.trim().slice(0, 20);
    } else if (trait === 'catchphrases') {
      const list = cleanList(value, 5, 60);
      if (list.length) out.catchphrases = list;
    } else if (trait === 'niches') {
      const list = cleanList(value, 4, 30).map((s) => s.toLowerCase());
      if (list.length) out.niches = list;
    } else if (trait === 'topics') {
      const list = cleanList(value, 6, 60);
      if (list.length) out.topics = list;
    } else if (trait === 'drift') {
      const drift = normalizeDrift(value);
      if (Object.keys(drift).length) out.drift = drift;
    } else if (trait === 'identity') {
      const identity = normalizeIdentity(value);
      if (Object.keys(identity).length) {
        out.identity = { ...(out.identity ?? {}), ...identity };
      }
    } else if (IDENTITY_FIELD_TRAITS.has(trait)) {
      const identity = normalizeIdentity({ [trait]: value });
      if (Object.keys(identity).length) {
        out.identity = { ...(out.identity ?? {}), ...identity };
      }
    }
  }
  return out;
}

const botKey = (bot) => (typeof bot === 'string' ? bot
  : `${bot?.label ?? bot?.displayName ?? ''}:${bot?.id ?? ''}`);
const botLabel = (bot) => (typeof bot === 'string' ? bot
  : bot?.label ?? bot?.displayName ?? 'jarvis');
const storedOf = (bot) => normalizePersonality(
  bot && typeof bot === 'object' ? bot.personality : null, bot);

// Full resolved profile for a bot (string label or record). Seeded
// bots get small per-trait jitter so two bots sharing an archetype
// still differ; once a stored override exists the archetype base is
// exact and overrides/drift are the only deltas (predictable for
// whoever set them).
export function personalityFor(bot) {
  const seed = hashSeed(botKey(bot));
  const stored = storedOf(bot);
  const hasStored = Object.keys(stored).length > 0;
  // FNV low bits cluster on similar labels (bot1, bot2...), so run
  // the seed through a splitmix finalizer before picking.
  let mix = seed >>> 0;
  mix = Math.imul(mix ^ (mix >>> 16), 0x21f0aaad);
  mix = Math.imul(mix ^ (mix >>> 15), 0x735a2d97);
  mix = (mix ^ (mix >>> 15)) >>> 0;
  const archetype = ARCHETYPE_BY_ID.get(stored.archetype)
    ?? ARCHETYPES[mix % ARCHETYPES.length];

  const base = {};
  const jitter = seededRng(seed ^ 0x9e3779b9);
  for (const trait of NUMERIC_TRAITS) {
    let v = archetype[trait];
    if (!hasStored) v = clamp01(v + (jitter() - 0.5) * (trait === 'emoji' ? 0.05 : 0.16));
    if (stored[trait] !== undefined) v = stored[trait];
    base[trait] = round3(v);
  }
  const drift = stored.drift ?? {};
  const traits = {};
  for (const trait of NUMERIC_TRAITS) {
    traits[trait] = round3(clamp01(base[trait] + (drift[trait] ?? 0)));
  }

  const axisRng = seededRng(seed ^ 0x51ab);
  const pickAxis = (arr) => arr[Math.floor(axisRng() * arr.length) % arr.length];
  const axes = {
    dialect: stored.dialect ?? pickAxis(DIALECT_IDS),
    debateStyle: stored.debateStyle ?? pickAxis(DEBATE_STYLES),
    greetingStyle: stored.greetingStyle ?? pickAxis(GREETING_STYLES),
    vocabQuirk: stored.vocabQuirk ?? pickAxis(VOCAB_QUIRKS),
    warmth: stored.warmth ?? pickAxis(WARMTH_LEVELS),
    chaos: stored.chaos ?? pickAxis(CHAOS_LEVELS)
  };
  const typing = stored.typing ?? archetype.typing;
  const length = stored.length ?? archetype.length;
  const humor = stored.humor ?? archetype.humor;
  const role = stored.role ?? archetype.role;
  const address = stored.address ?? archetype.address;
  const profile = {
    // identity
    label: botLabel(bot),
    seed,
    archetype: archetype.id,
    archetypeId: archetype.id,
    archetypeLabel: archetype.label,
    blurb: archetype.blurb,
    name: archetype.id, // legacy profileFor field
    // numeric traits (drift applied) + pre-drift base + drift itself
    ...traits,
    base,
    drift: { ...drift },
    // style
    typing, typingStyle: typing,
    length, messageLength: length,
    humor, humorStyle: humor,
    role, banterRole: role,
    address, addressWord: address,
    ...axes,
    dialectLabel: DIALECTS[axes.dialect]?.label ?? axes.dialect,
    niches: stored.niches ?? [...archetype.niches],
    interests: stored.niches ?? [...archetype.niches],
    catchphrases: stored.catchphrases ?? [...archetype.catchphrases],
    topics: stored.topics ?? [...archetype.topics],
    // legacy profileFor fields other modules may still read
    tailChance: round3(0.05 + traits.slang * 0.15),
    roast: traits.mean,
    hype: traits.energy,
    stored
  };
  profile.identity = buildIdentity(profile, stored);
  return profile;
}

// --- Deep identity build + stance + participation + reaction --------
// Parent integration points (generation influence, not just labels):
//  - before deciding a bot speaks: participationDecision(bot, ctx)
//  - opinion/topic replies: stanceFor(bot, topic) -> line/framing/score
//  - reacting to a person/emotion: reactionFor(bot, ctx) (per-user)
//  - one bundle for prompt/line selection: generationPlan(bot, ctx)
//  - final text: styleLine(line, profile) (anti-generic + typing)

const STANCE_TOPICS = {
  ranked: { base: -0.05, weights: { competition: 0.85, effort: 0.35, status: 0.3, comfort: -0.35 } },
  'pineapple pizza': { base: 0, weights: { novelty: 0.75, comfort: 0.2, rules: -0.35 } },
  mornings: { base: -0.1, weights: { comfort: -0.7, effort: 0.45, rules: 0.2 } },
  'the gym': { base: 0.1, weights: { effort: 0.85, competition: 0.35, comfort: -0.4 } },
  homework: { base: -0.15, weights: { rules: 0.35, effort: 0.3, comfort: -0.45, novelty: -0.2 } },
  'group projects': { base: -0.1, weights: { loyalty: 0.45, honesty: 0.3, rules: -0.3, comfort: -0.2 } },
  'being late': { base: -0.35, weights: { loyalty: -0.5, rules: -0.45, honesty: -0.3, comfort: 0.25 } },
  'sleep schedules': { base: 0.05, weights: { comfort: 0.7, rules: 0.25, effort: 0.15 } },
  'the playlist': { base: 0.15, weights: { novelty: 0.4, status: 0.35, loyalty: 0.25 } },
  snacks: { base: 0.35, weights: { comfort: 0.65, novelty: 0.3 } },
  'phone batteries': { base: -0.2, weights: { honesty: 0.3, comfort: -0.4, effort: 0.2 } },
  streaming: { base: 0.05, weights: { status: 0.6, novelty: 0.45, competition: 0.25, comfort: -0.2 } },
  anime: { base: 0.05, weights: { novelty: 0.55, loyalty: 0.35, comfort: 0.3, status: -0.2 } },
  'spending money': { base: -0.05, weights: { status: 0.65, comfort: 0.3, effort: -0.25, rules: -0.2 } },
  'following rules': { base: 0, weights: { rules: 0.9, loyalty: 0.25, novelty: -0.35 } },
  'talking in vc': { base: 0.1, weights: { comfort: -0.25, loyalty: 0.35, novelty: 0.3, status: 0.2 } }
};
export const STANCE_TOPIC_IDS = Object.freeze(Object.keys(STANCE_TOPICS));
const TOPIC_SYNONYMS = [
  [/\branked|elo|comp(etitive)? queue|ladder\b/, 'ranked'],
  [/pineapple/, 'pineapple pizza'],
  [/\bmornings?|waking up early\b/, 'mornings'],
  [/\bgym|working out|lifting|leg day\b/, 'the gym'],
  [/homework|assignments?\b/, 'homework'],
  [/group projects?/, 'group projects'],
  [/being late|people (who are )?late|showing up late/, 'being late'],
  [/sleep( schedule)?s?|staying up/, 'sleep schedules'],
  [/playlist|the aux|aux cord/, 'the playlist'],
  [/snacks?/, 'snacks'],
  [/phone batter|battery percentage/, 'phone batteries'],
  [/streaming|going live/, 'streaming'],
  [/anime|manga/, 'anime'],
  [/spending money|buying stuff|shopping/, 'spending money'],
  [/following rules|the rules\b/, 'following rules'],
  [/\bvc\b|voice chat|talking in voice/, 'talking in vc']
];
export function canonicalStanceTopic(topic) {
  const t = String(topic ?? '').toLowerCase()
    .replace(/^(what do you think (about|of)|thoughts on|how do you feel about|opinion on|rate)\s+/, '')
    .replace(/[?.!]+$/, '').trim();
  for (const [re, id] of TOPIC_SYNONYMS) if (re.test(t)) return id;
  return t.slice(0, 60);
}

function opinionScore(worldview, topicId, seed) {
  const def = STANCE_TOPICS[topicId];
  const jitter = (seededRng(hashSeed(`stance:${seed}:${topicId}`))() - 0.5) * 0.18;
  if (!def) {
    // Unknown topic: still worldview-driven (novelty/comfort/status
    // pull), seeded per bot+topic so it never flips between asks.
    const pull = worldview.novelty * 0.35 + worldview.comfort * 0.2
      + worldview.status * 0.15 + worldview.honesty * 0.1;
    return round3(Math.min(1, Math.max(-1, pull + jitter * 1.6)));
  }
  let weighted = 0;
  let weightSum = 0;
  for (const [axis, weight] of Object.entries(def.weights)) {
    weighted += (worldview[axis] ?? 0) * weight;
    weightSum += Math.abs(weight);
  }
  // Normalize so strong worldviews spread across -1..1 instead of
  // saturating at the poles for every bot.
  const score = def.base + jitter + weighted / Math.max(1, weightSum * 0.8);
  return round3(Math.min(1, Math.max(-1, score)));
}

function buildIdentity(profile, stored) {
  const core = ARCHETYPE_IDENTITY[profile.archetype] ?? ARCHETYPE_IDENTITY.chill;
  const override = normalizeIdentity(stored?.identity);
  const rng = seededRng((profile.seed ^ (override.seed ?? 0) ^ 0x1de77) >>> 0);
  const pick = (arr) => arr[Math.floor(rng() * arr.length) % arr.length];
  const pickN = (arr, n) => {
    const pool = [...arr];
    const out = [];
    while (pool.length && out.length < n) {
      out.push(pool.splice(Math.floor(rng() * pool.length) % pool.length, 1)[0]);
    }
    return out;
  };
  const drift = profile.drift ?? {};
  const driftShift = (value) => Math.min(IDENTITY_DRIFT_LIMIT,
    Math.max(-IDENTITY_DRIFT_LIMIT, value));

  const axes = {};
  const driftByAxis = {
    patience: -0.4 * (drift.mean ?? 0),
    volatility: 0.3 * (drift.mean ?? 0) + 0.2 * (drift.energy ?? 0),
    competitiveness: 0.25 * (drift.opinion ?? 0),
    sociability: 0.3 * (drift.energy ?? 0),
    curiosity: 0.15 * (drift.opinion ?? 0),
    stubbornness: 0.3 * (drift.opinion ?? 0),
    sensitivity: -0.2 * (drift.mean ?? 0),
    optimism: -0.2 * (drift.mean ?? 0) + 0.15 * (drift.energy ?? 0)
  };
  for (const axis of TEMPERAMENT_AXES) {
    if (override.axes?.[axis] !== undefined) { axes[axis] = override.axes[axis]; continue; }
    let v = core.axes[axis] + (rng() - 0.5) * 0.18;
    // Blend from pre-drift base traits so drift moves identity axes
    // only through the bounded driftShift below, never double-counted.
    if (axis === 'sociability') v = v * 0.75 + (profile.base?.energy ?? profile.energy) * 0.25;
    if (axis === 'competitiveness') v = v * 0.8 + (profile.base?.opinion ?? profile.opinion) * 0.2;
    axes[axis] = round3(clamp01(v + driftShift(driftByAxis[axis] ?? 0)));
  }
  const worldview = {};
  for (const axis of WORLDVIEW_AXES) {
    if (override.worldview?.[axis] !== undefined) {
      worldview[axis] = override.worldview[axis]; continue;
    }
    let v = core.worldview[axis] + (rng() - 0.5) * 0.24;
    if (axis === 'loyalty' && profile.warmth === 'warm') v += 0.08;
    if (axis === 'loyalty' && profile.warmth === 'cold') v -= 0.08;
    if (axis === 'novelty' && profile.chaos === 'feral') v += 0.1;
    if (axis === 'novelty' && profile.chaos === 'stable') v -= 0.08;
    worldview[axis] = round3(Math.min(1, Math.max(-1, v)));
  }
  const opinions = {};
  for (const topicId of STANCE_TOPIC_IDS) {
    opinions[topicId] = override.opinions?.[topicId]
      ?? opinionScore(worldview, topicId, profile.seed ^ (override.seed ?? 0));
  }
  for (const [topic, score] of Object.entries(override.opinions ?? {})) {
    opinions[canonicalStanceTopic(topic)] = score;
  }

  const temperament = override.temperament ?? core.temperament;
  const communicationStyle = override.communicationStyle ?? core.communication;
  const conflictStyle = override.conflictStyle ?? core.conflict;
  const familiarityPace = override.familiarityPace ?? core.familiarity;
  const teasingGate = { guarded: 0.65, 'slow-burn': 0.55, steady: 0.4, fast: 0.25, open: 0.2 }[familiarityPace];
  const dialect = DIALECTS[profile.dialect] ?? DIALECTS.neutral;
  const rhythmPace = override.rhythmPace
    ?? (profile.typing === 'terse' ? 'staccato'
      : profile.energy > 0.8 ? 'bursty'
        : profile.energy > 0.55 ? 'fast'
          : profile.energy < 0.3 ? 'slow' : 'steady');
  const socialPreferences = {
    groupSize: core.social.group,
    vcComfort: round3(clamp01(core.social.vc + (rng() - 0.5) * 0.15)),
    dmComfort: round3(clamp01(core.social.dm + (rng() - 0.5) * 0.15)),
    attentionSeeking: round3(clamp01(core.social.attention + (rng() - 0.5) * 0.15)),
    initiation: round3(clamp01(core.social.initiation * 0.7 + axes.sociability * 0.3)),
    replySpeed: round3(clamp01(0.25 + profile.energy * 0.6 + (rng() - 0.5) * 0.15)),
    ...(override.socialPreferences ?? {})
  };
  const emotionalTendencies = {
    baseline: core.emotion.baseline,
    supportStyle: core.emotion.support,
    reactivity: round3(clamp01(axes.volatility * 0.6 + profile.energy * 0.4)),
    recoverySpeed: round3(clamp01(axes.patience * 0.6 + (1 - axes.sensitivity) * 0.4)),
    expressiveness: round3(clamp01(axes.sociability * 0.6 + profile.energy * 0.4)),
    teasingThreshold: teasingGate,
    ...(override.emotionalTendencies ?? {})
  };
  const interests = override.interests ?? [...new Set([
    ...core.interests, ...(profile.niches ?? []), pick(EXTRA_INTERESTS)
  ])].slice(0, 6);
  const identity = {
    archetype: profile.archetype,
    temperament,
    temperamentAxes: axes,
    communicationStyle,
    communication: {
      style: communicationStyle,
      directness: round3(clamp01(0.3 + profile.mean * 0.4 + profile.opinion * 0.3)),
      detail: profile.length === 'long' ? 0.85 : profile.length === 'medium' ? 0.5 : 0.2,
      questionRate: round3(clamp01(axes.curiosity * 0.7)),
      storytelling: round3(clamp01((profile.length === 'long' ? 0.7 : 0.3) + axes.curiosity * 0.25))
    },
    humor: {
      style: profile.humor,
      targets: profile.mean > 0.55 ? 'people-and-takes' : profile.mean > 0.3 ? 'situations-and-friends' : 'situations',
      selfDeprecation: round3(clamp01(profile.humor === 'self-deprecating' ? 0.8 : 0.35 - profile.mean * 0.2)),
      absurdity: round3(clamp01(profile.chaos === 'feral' ? 0.85 : profile.chaos === 'spicy' ? 0.55 : 0.25))
    },
    conflictStyle,
    familiarityPace,
    familiarityPreference: {
      pace: familiarityPace,
      teasingGate,
      callbackStyle: familiarityPace === 'guarded' || familiarityPace === 'slow-burn'
        ? 'rare-and-earned' : 'casual',
      nicknameUse: round3(clamp01(axes.sociability * 0.6 + (profile.address ? 0.25 : 0)))
    },
    interests,
    dislikes: override.dislikes ?? [...pickN(core.dislikes, 2), pick(EXTRA_DISLIKES)],
    habits: override.habits ?? [...pickN(core.habits, 2), pick(HABIT_POOL)],
    worldview,
    opinions,
    lens: core.lens,
    socialPreferences,
    emotionalTendencies,
    vocab: {
      dialect: profile.dialect,
      dialectLabel: profile.dialectLabel,
      quirk: profile.vocabQuirk,
      fillers: [...(dialect.fillers ?? [])],
      greetings: [...(dialect.greetings ?? [])],
      addressWords: [...(dialect.address ?? [])],
      signatureWords: override.vocab?.signatureWords
        ?? [...new Set([...core.signature, ...(QUIRK_SIGNATURES[profile.vocabQuirk] ?? [])])].slice(0, 5),
      avoidWords: override.vocab?.avoidWords ?? pickN(GENERIC_AVOID, 4),
      slangLevel: profile.slang
    },
    rhythm: {
      pace: rhythmPace,
      messageLength: profile.length,
      burstiness: round3(clamp01(profile.energy * 0.7 + (profile.typing === 'caps-when-hyped' ? 0.25 : 0))),
      doubleTextChance: round3(clamp01(axes.sociability * profile.energy * 0.55)),
      pauseStyle: rhythmPace === 'slow' || rhythmPace === 'staccato' ? 'long-pauses'
        : rhythmPace === 'bursty' ? 'rapid-bursts' : 'even',
      punctuation: profile.typing === 'proper-ish' ? 'standard' : 'minimal'
    },
    // Stable core fingerprint: categorical identity + worldview signs.
    // Drift/emotion never change this; only owner override/reroll do.
    coreFingerprint: [profile.archetype, temperament, communicationStyle,
      conflictStyle, familiarityPace,
      ...WORLDVIEW_AXES.map((a) => `${a}:${worldview[a] >= 0 ? '+' : '-'}`)
    ].join('|'),
    ownerOverride: override
  };
  return identity;
}

// Deep identity for a bot record, label, or resolved profile.
export function identityFor(botOrProfile) {
  if (botOrProfile && typeof botOrProfile === 'object'
    && botOrProfile.temperamentAxes && botOrProfile.worldview) return botOrProfile;
  if (botOrProfile && typeof botOrProfile === 'object' && botOrProfile.archetypeId) {
    return botOrProfile.identity ?? buildIdentity(botOrProfile, botOrProfile.stored ?? {});
  }
  return personalityFor(botOrProfile).identity;
}

const jaccardDistance = (a = [], b = []) => {
  const A = new Set(a.map((x) => String(x).toLowerCase()));
  const B = new Set(b.map((x) => String(x).toLowerCase()));
  const union = new Set([...A, ...B]);
  if (!union.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return 1 - inter / union.size;
};

// 0 (same individual) .. 1 (nothing in common). Anti-convergence
// metric: distinct bots should sit well above 0 pairwise.
export function identityDistance(a, b) {
  const ia = identityFor(a);
  const ib = identityFor(b);
  const numeric = TEMPERAMENT_AXES.reduce(
    (sum, axis) => sum + Math.abs(ia.temperamentAxes[axis] - ib.temperamentAxes[axis]), 0)
    / TEMPERAMENT_AXES.length;
  const worldview = WORLDVIEW_AXES.reduce(
    (sum, axis) => sum + Math.abs(ia.worldview[axis] - ib.worldview[axis]) / 2, 0)
    / WORLDVIEW_AXES.length;
  const categorical = [ia.temperament !== ib.temperament,
    ia.communicationStyle !== ib.communicationStyle,
    ia.conflictStyle !== ib.conflictStyle,
    ia.familiarityPace !== ib.familiarityPace,
    ia.humor.style !== ib.humor.style,
    ia.vocab.dialect !== ib.vocab.dialect,
    ia.rhythm.pace !== ib.rhythm.pace].filter(Boolean).length / 7;
  const lists = (jaccardDistance(ia.interests, ib.interests)
    + jaccardDistance(ia.dislikes, ib.dislikes)
    + jaccardDistance(ia.habits, ib.habits)
    + jaccardDistance(ia.vocab.signatureWords, ib.vocab.signatureWords)) / 4;
  const topics = STANCE_TOPIC_IDS;
  const opinions = topics.reduce((sum, t) =>
    sum + Math.abs((ia.opinions[t] ?? 0) - (ib.opinions[t] ?? 0)) / 2, 0) / topics.length;
  return round3(numeric * 0.25 + worldview * 0.25 + categorical * 0.2
    + lists * 0.15 + opinions * 0.15);
}

const RANKED_LINES = {
  chill: ['ranked is not that deep, queue if you want, log off if you dont', 'ranked whatever, im not stressing over a number'],
  hyper: ['RANKED RIGHT NOW, queue it, clip whatever happens', 'ranked is content, somebody is crashing out tonight'],
  dry: ['ranked. a job you pay to have', 'ranked is just homework with a leaderboard'],
  'mean-girl': ['ranked is embarrassing for people who take it personal, be serious', 'ranked? cute. the lobby still clocks you'],
  'gym-bro': ['ranked is reps, you dont get better dodging the queue', 'ranked builds discipline, queue up and take the loss like a set'],
  'anime-nerd': ['ranked is a tournament arc with worse writing, still watching', 'ranked scaling is broken but the grind arc is real'],
  'quiet-observer': ['ranked. mm. watching is better', 'ranked is loud. i will be in the corner of the lobby'],
  instigator: ['ranked separates talkers from people who stand on it, queue', 'say ranked is easy with your chest then queue'],
  'wholesome-real': ['ranked is fine until it ruins your night, then log off and eat something', 'ranked with people you like, solo queue is just self harm lite'],
  ovo: ['ranked smooth or not at all, composure wins lobbies', 'ranked is caption energy, stay cool, more life'],
  cuffem: ['ranked chat, somebody getting banned tonight, clip that', 'queue ranked gang, crashout speedrun'],
  'degenerate-gamer': ['ranked at 3am is the only honest place left, queue it', 'ranked owns me and i respect it, one more game']
};
const DRIVER_CLAUSES = {
  competition: ['winning is the point', 'losing to strangers is still losing'],
  loyalty: ['depends who is with you', 'your people make or break it'],
  effort: ['you get what you put in', 'no shortcuts, thats the deal'],
  rules: ['there is a right way to do it', 'structure matters'],
  status: ['people notice, dont act like they dont', 'optics are real'],
  novelty: ['new is usually better', 'same thing every day is cooked'],
  honesty: ['say it plain', 'no point dressing it up'],
  comfort: ['not worth ruining your night over', 'keep it livable']
};
const BAND_PHRASES = {
  strongFor: ['thats good, no debate', 'im fully on that', 'yes, obviously'],
  for: ['i mess with it', 'yeah thats fine', 'solid, honestly'],
  mixed: ['whatever, honestly', 'depends on the day', 'could go either way'],
  against: ['overrated, fight me', 'not for me', 'thats a no from me'],
  strongAgainst: ['cooked, absolutely not', 'hard pass', 'thats embarrassing']
};

// Consistent stance on a topic/question. Same bot + topic always
// returns the same score/framing (worldview-derived, owner opinion
// override wins); different bots genuinely disagree in score AND
// framing/line, not just vocab.
export function stanceFor(bot, topic) {
  const profile = bot && typeof bot === 'object' && bot.archetypeId
    ? bot : personalityFor(bot);
  const identity = identityFor(profile);
  const canonicalTopic = canonicalStanceTopic(topic);
  const known = canonicalTopic in STANCE_TOPICS;
  const score = identity.opinions[canonicalTopic]
    ?? opinionScore(identity.worldview, canonicalTopic,
      profile.seed ^ (identity.ownerOverride?.seed ?? 0));
  const def = STANCE_TOPICS[canonicalTopic];
  const drivers = def
    ? Object.entries(def.weights)
      .map(([axis, weight]) => ({
        axis, worldview: identity.worldview[axis],
        contribution: round3(identity.worldview[axis] * weight)
      }))
      // Framing driver = the bot's most extreme worldview axis in
      // play, not merely the topic's biggest weight (that made every
      // ranked stance 'competition-first').
      .sort((x, y) => Math.abs(y.worldview) - Math.abs(x.worldview))
    : [{ axis: 'novelty', worldview: identity.worldview.novelty, contribution: round3(identity.worldview.novelty * 0.35) }];
  const band = score >= 0.55 ? 'strongFor' : score >= 0.18 ? 'for'
    : score > -0.18 ? 'mixed' : score > -0.55 ? 'against' : 'strongAgainst';
  const framing = Math.abs(score) < 0.15 ? 'unbothered'
    : `${drivers[0].axis}-first`;
  const rng = seededRng(hashSeed(`stanceline:${profile.seed}:${canonicalTopic}`));
  let line;
  if (canonicalTopic === 'ranked' && RANKED_LINES[profile.archetype]) {
    const pool = RANKED_LINES[profile.archetype];
    line = pool[Math.floor(rng() * pool.length) % pool.length];
    // Archetype lens stays, stance sign stays honest: if the canned
    // line's valence fights this bot's score, fall back to band+lens.
    const valence = { chill: -1, hyper: 1, dry: -1, 'mean-girl': 0,
      'gym-bro': 1, 'anime-nerd': 0, 'quiet-observer': -1, instigator: 1,
      'wholesome-real': 0, ovo: 1, cuffem: 1, 'degenerate-gamer': 1 }[profile.archetype] ?? 0;
    if ((score < -0.18 && valence >= 0) || (score > 0.18 && valence < 0)) {
      line = `${BAND_PHRASES[band][0]}, ${identity.lens}`;
    }
  } else {
    const phrase = BAND_PHRASES[band][Math.floor(rng() * BAND_PHRASES[band].length) % BAND_PHRASES[band].length];
    const clause = DRIVER_CLAUSES[drivers[0].axis][Math.floor(rng() * 2) % 2];
    line = `${canonicalTopic}? ${phrase}. ${clause}`;
  }
  line = styleLine(line, profile, { rng, catchphrase: false, emoji: false });
  return {
    topic: String(topic ?? ''), canonicalTopic, known, score,
    label: band, intensity: round3(Math.abs(score) * (0.5 + profile.opinion / 2)),
    framing, line, drivers,
    temperament: identity.temperament, conflictStyle: identity.conflictStyle,
    humor: identity.humor.style
  };
}

const resolveProfile = (bot) => (bot && typeof bot === 'object' && bot.archetypeId
  ? bot : personalityFor(bot));
const closenessOf = (relationship) => {
  if (!relationship || typeof relationship !== 'object') return 0;
  const dims = relationship.dimensions ?? relationship;
  const value = relationship.closeness ?? dims.closeness
    ?? dims.familiarity ?? dims.trust
    ?? (relationship.level === 'close' ? 0.85
      : relationship.level === 'regular' ? 0.5 : null);
  return clamp01(Number(value) || 0);
};

// Should this bot speak at all? Temperament/social prefs/energy/
// topic interest/relationship/emotion decide; quiet bots mostly
// stay silent undirected, talkative bots still yield in a crowd or
// when someone is genuinely upset. ctx: {topic, text, directedAtBot
// |mentioned, isQuestion, otherBotsSpoke|recentBotMessages,
// channelActivity (0..1), relationship, emotion (read or string),
// silenceMs, rng, seed}
export function participationDecision(bot, context = {}) {
  const profile = resolveProfile(bot);
  const identity = identityFor(profile);
  const axes = identity.temperamentAxes;
  const factors = {};
  let probability = 0.08 + axes.sociability * 0.3
    + identity.socialPreferences.initiation * 0.22 + profile.energy * 0.18;
  factors.temperament = round3(probability);
  const directed = Boolean(context.directedAtBot ?? context.mentioned);
  if (directed) { probability += 0.42; factors.directed = 0.42; }
  if (context.isQuestion) {
    const boost = axes.curiosity * 0.14;
    probability += boost; factors.question = round3(boost);
  }
  const topicText = String(context.topic ?? context.text ?? '').toLowerCase();
  if (topicText) {
    const interestHit = identity.interests.some((i) =>
      topicText.includes(String(i).toLowerCase().split(' ')[0]))
      || (profile.niches ?? []).some((n) => topicText.includes(n));
    const stance = stanceFor(profile, context.topic ?? context.text);
    const topicBoost = (interestHit ? 0.18 : 0) + stance.intensity * 0.12
      - (identity.dislikes.some((d) => topicText.includes(String(d).split(' ')[0])) ? 0.05 : 0);
    probability += topicBoost; factors.topicInterest = round3(topicBoost);
  }
  const closeness = closenessOf(context.relationship);
  if (closeness > 0) {
    const boost = closeness * (0.06 + identity.socialPreferences.dmComfort * 0.1);
    probability += boost; factors.relationship = round3(boost);
  }
  const crowd = Math.max(0, Number(context.otherBotsSpoke
    ?? context.recentBotMessages ?? 0) || 0);
  if (crowd > 0) {
    const penalty = Math.min(0.42, crowd * (0.1 + (1 - identity.socialPreferences.attentionSeeking) * 0.08));
    probability -= penalty; factors.crowdYield = round3(-penalty);
  }
  const activity = clamp01(Number(context.channelActivity) || 0);
  if (activity > 0.6 && axes.sociability < 0.4) {
    probability -= 0.1; factors.busyRoom = -0.1;
  }
  if (Number(context.silenceMs) > 10 * 60_000) {
    const boost = identity.socialPreferences.initiation * 0.12;
    probability += boost; factors.deadChat = round3(boost);
  }
  const emotion = context.emotion;
  const genuineDistress = Boolean(emotion && typeof emotion === 'object'
    && (emotion.genuineDistress || emotion.primary === 'genuinely-upset'));
  let distressCap = null;
  const playful = Boolean(emotion && typeof emotion === 'object' && emotion.playful)
    || emotion === 'playful-aggressive';
  if (genuineDistress) {
    const warm = profile.warmth === 'warm' || axes.sensitivity > 0.6;
    const delta = warm ? 0.22 : closeness > 0.6 ? 0.05 : -0.28;
    probability += delta; factors.genuineDistress = delta;
    // A roast bot does not pile into genuine distress just because
    // the topic interests it.
    if (!warm && closeness <= 0.6) distressCap = directed ? 0.55 : 0.35;
  } else if (playful) {
    const boost = 0.05 + identity.humor.absurdity * 0.12;
    probability += boost; factors.playful = round3(boost);
  }
  probability = round3(Math.min(directed ? 0.95 : 0.9,
    Math.max(directed ? 0.55 : 0.02, probability)));
  if (distressCap !== null) probability = Math.min(probability, distressCap);
  const rng = typeof context.rng === 'function' ? context.rng
    : context.seed !== undefined ? seededRng(hashSeed(`participate:${profile.seed}:${context.seed}`))
      : Math.random;
  const speak = rng() < probability;
  const sorted = Object.entries(factors)
    .sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  const reason = !speak && probability < 0.2
    ? `${identity.temperament} bot, nothing pulling it in — stays quiet`
    : sorted.length
      ? `${sorted[0][0]} ${sorted[0][1] >= 0 ? 'pulls it in' : 'holds it back'} (${identity.temperament}, ${identity.familiarityPace})`
      : `${identity.temperament} baseline`;
  return {
    speak, probability, reason, factors,
    temperament: identity.temperament, role: profile.role
  };
}

// Emotional variation that never rewrites the core: bounded deltas
// to expressiveness/mean/energy for this reply only.
export function emotionalShiftFor(bot, emotionRead) {
  const profile = resolveProfile(bot);
  const identity = identityFor(profile);
  const primary = typeof emotionRead === 'string' ? emotionRead
    : emotionRead?.primary ?? 'interested';
  const genuine = Boolean(emotionRead && typeof emotionRead === 'object'
    && emotionRead.genuineDistress);
  const reactivity = identity.emotionalTendencies.reactivity;
  const table = {
    happy: [0.08, -0.04], excited: [0.14, 0.02], playful: [0.1, 0.05],
    'playful-aggressive': [0.12, 0.1], sarcastic: [0.03, 0.08],
    annoyed: [0.06, 0.1], frustrated: [0.08, 0.08],
    disappointed: [-0.04, 0.03], sad: [-0.08, -0.1],
    embarrassed: [-0.03, -0.05], confused: [0.02, -0.02],
    interested: [0.05, -0.01], uncomfortable: [-0.05, -0.08],
    'genuinely-upset': [-0.06, -0.14]
  };
  const [energyDelta, meanDelta] = table[primary] ?? [0, 0];
  const bound = (v) => round3(Math.min(0.15, Math.max(-0.15, v * (0.5 + reactivity))));
  return {
    primary, genuineDistress: genuine,
    energyDelta: bound(energyDelta),
    meanDelta: genuine ? Math.min(0, bound(meanDelta)) : bound(meanDelta),
    expressiveness: round3(clamp01(
      identity.emotionalTendencies.expressiveness + bound(energyDelta))),
    supportStyle: identity.emotionalTendencies.supportStyle,
    coreFingerprint: identity.coreFingerprint,
    coreIntact: true
  };
}

const REACTION_OPENERS = {
  easygoing: ['', 'we good,', 'nah'],
  wired: ['WAIT', 'yo', 'nah'],
  'dry-detached': ['', 'noted.', 'sure.'],
  'sharp-tongued': ['oh. ok.', 'be serious,', ''],
  driven: ['lets go,', '', 'one more rep,'],
  obsessive: ['wait,', 'ok but', ''],
  reserved: ['mm.', '', 'saw that.'],
  provocative: ['say it again,', 'chat,', ''],
  'steady-warm': ['', 'hey,', 'ok,'],
  smooth: ['', 'more life,', 'smooth,'],
  chaotic: ['CHAT', 'gang', 'clip that,'],
  competitive: ['', 'queue it,', 'nah']
};
const REACTION_CORES = {
  celebrate: ['thats actually big', 'ok thats a w', 'finally, took long enough', 'thats tuff'],
  tease: ['you would say that', 'classic you behavior', 'thats so on brand it hurts', 'we saw that coming'],
  'roast-back': ['you not like that', 'talking loud for someone with that take', 'bold from you', 'say it with your chest then'],
  'check-in': ['damn. you good?', 'you straight?', 'talk to me, what happened', 'im here, no jokes'],
  'back-off': ['my bad, dropping it', 'heard. stepping back', 'say less, done', 'fair, ill chill'],
  clarify: ['wait, what do you mean', 'run that back', 'huh, explain that part', 'which part'],
  'match-energy': ['say less, im in', 'lets gooo', 'thats the energy', 'now we talking'],
  'dry-react': ['riveting', 'noted', 'sure', 'mm'],
  engage: ['ok go on', 'wait thats interesting', 'tell me more', 'how did that even happen'],
  deflect: ['anyway', 'moving on', 'not touching that one', 'next topic'],
  comfort: ['thats rough, for real', 'you eaten yet', 'drink some water, then talk', 'that sucks, im not gonna dress it up']
};

// Per-user reaction: same message, different bot (temperament/humor)
// and different relationship (closeness/teasing gate/running jokes)
// produce different kind, tone and line. ctx: {text, topic, emotion
// (read or string), relationship, userId, userName}
export function reactionFor(bot, context = {}) {
  const profile = resolveProfile(bot);
  const identity = identityFor(profile);
  const emotion = context.emotion;
  const primary = typeof emotion === 'string' ? emotion : emotion?.primary ?? null;
  const genuine = Boolean(emotion && typeof emotion === 'object'
    && (emotion.genuineDistress || primary === 'genuinely-upset'));
  const playful = Boolean(emotion && typeof emotion === 'object' && emotion.playful)
    || primary === 'playful-aggressive';
  const closeness = closenessOf(context.relationship);
  const jokes = context.relationship?.runningJokes
    ?? context.relationship?.dimensions?.runningJokeList ?? [];
  const teasingAllowed = !genuine
    && closeness >= identity.familiarityPreference.teasingGate;
  let kind = 'engage';
  if (genuine || primary === 'sad' || primary === 'disappointed') {
    kind = identity.emotionalTendencies.supportStyle === 'direct-check-in'
      || identity.temperamentAxes.sensitivity > 0.6 ? 'check-in' : 'comfort';
    if (profile.mean > 0.65 && closeness < 0.4 && !genuine) kind = 'dry-react';
  } else if (primary === 'uncomfortable') kind = 'back-off';
  else if (primary === 'confused') kind = 'clarify';
  else if (primary === 'happy' || primary === 'excited') {
    kind = profile.energy > 0.6 ? 'match-energy' : 'celebrate';
  } else if (playful || primary === 'playful-aggressive') {
    kind = teasingAllowed && profile.mean > 0.4 ? 'roast-back'
      : teasingAllowed ? 'tease' : 'dry-react';
  } else if (primary === 'sarcastic' || primary === 'annoyed') {
    kind = teasingAllowed ? 'tease' : identity.conflictStyle === 'goes-quiet' ? 'deflect' : 'dry-react';
  } else if (primary === 'embarrassed') kind = teasingAllowed ? 'tease' : 'comfort';
  else if (primary === 'interested') kind = 'engage';

  const rng = seededRng(hashSeed(
    `react:${profile.seed}:${context.userId ?? context.userName ?? ''}:${kind}:${context.topic ?? ''}`));
  const openers = REACTION_OPENERS[identity.temperament] ?? [''];
  const opener = openers[Math.floor(rng() * openers.length) % openers.length];
  const cores = REACTION_CORES[kind];
  const coreStart = Math.floor(rng() * cores.length) % cores.length;
  let callback = null;
  const useCallback = teasingAllowed && jokes.length
    && (kind === 'tease' || kind === 'roast-back' || kind === 'engage')
    && rng() < 0.6;
  if (useCallback) callback = String(jokes[0]?.value ?? jokes[0]);
  const stance = context.topic ? stanceFor(profile, context.topic) : null;
  // No repeated punchlines: rotate core variants until the line's
  // fingerprint is not in this bot's recent set (tracker or list).
  const recent = context.recentPunchlines
    ?? context.punchlineTracker?.recent?.(bot) ?? [];
  let line = null;
  for (let attempt = 0; attempt < cores.length; attempt++) {
    let core = cores[(coreStart + attempt) % cores.length];
    if (useCallback && attempt === 0) core = `${core}, ${callback} all over again`;
    const candidate = kind === 'engage' && stance && stance.intensity > 0.25
      && attempt === 0
      ? stance.line : [opener, core].filter(Boolean).join(' ');
    const styled = styleLine(candidate, profile,
      { rng: seededRng(hashSeed(`reactstyle:${profile.seed}:${attempt}`)), catchphrase: false, emoji: false });
    line = styled;
    if (!fingerprintSeen(recent, styled)
      && !context.punchlineTracker?.has?.(bot, styled)) break;
  }
  const shift = emotionalShiftFor(profile, emotion ?? primary);
  return {
    kind, line, callback, stance,
    tone: genuine ? 'plain-support' : teasingAllowed ? 'familiar-teasing'
      : closeness > 0.4 ? 'warm-guarded' : 'guarded',
    teasing: teasingAllowed && ['tease', 'roast-back'].includes(kind),
    warmth: round3(clamp01((profile.warmth === 'warm' ? 0.75
      : profile.warmth === 'cold' ? 0.25 : 0.5) + closeness * 0.25
      - (genuine ? 0 : profile.mean * 0.15))),
    directness: identity.communication.directness,
    length: profile.length,
    slangLevel: round3(clamp01(profile.slang * (0.8 + closeness * 0.35))),
    humor: identity.humor.style,
    emotionalShift: shift
  };
}

// One bundle the parent folds into generation: whether to speak,
// what stance/framing, how to react to this user, and the style
// knobs (length/slang/vocab/rhythm) the line must obey.
export function generationPlan(bot, context = {}) {
  const profile = resolveProfile(bot);
  const identity = identityFor(profile);
  return {
    participation: participationDecision(profile, context),
    stance: context.topic || context.text
      ? stanceFor(profile, context.topic ?? context.text) : null,
    reaction: reactionFor(profile, context),
    style: {
      typing: profile.typing, length: profile.length, humor: profile.humor,
      slang: profile.slang, profanity: profile.profanity, mean: profile.mean,
      energy: profile.energy, dialect: profile.dialect,
      vocab: identity.vocab, rhythm: identity.rhythm,
      communication: identity.communication
    },
    identity: {
      temperament: identity.temperament, lens: identity.lens,
      conflictStyle: identity.conflictStyle,
      interests: identity.interests, dislikes: identity.dislikes,
      habits: identity.habits, coreFingerprint: identity.coreFingerprint
    },
    promptHints: [
      `temperament ${identity.temperament}, lens: ${identity.lens}`,
      `conflict style ${identity.conflictStyle}, familiarity pace ${identity.familiarityPace}`,
      `into ${identity.interests.slice(0, 3).join(', ')}; dislikes ${identity.dislikes.slice(0, 2).join(', ')}`,
      `habit: ${identity.habits[0]}`
    ]
  };
}

// Independent opinions, changed only by convincing reasoning.
// Weak arguments change nothing (no random disagreement); agreeing
// arguments barely reinforce (no excess agreement/sycophancy);
// strong counter-arguments move the score a bounded step toward
// them, less for stubborn bots and strongly-held views. The change
// is recorded in identity.opinionHistory (cap 20) and returned as a
// new stored personality for the caller to persist — same contract
// as setPersonalityTrait. opts: {reasonStrength 0..1 (required),
// direction -1|1 | targetScore -1..1, reason, sourceTrust 0..1,
// evidenceQuality 0..1, at}
export const OPINION_UPDATE_MAX_DELTA = 0.18;
export function opinionUpdate(bot, topic, opts = {}) {
  const profile = resolveProfile(bot);
  const identity = identityFor(profile);
  const canonicalTopic = canonicalStanceTopic(topic);
  const previousScore = stanceFor(profile, canonicalTopic).score;
  const stored = normalizePersonality(
    bot && typeof bot === 'object' ? bot.personality : null, bot);
  const fail = (error) => ({
    ok: false, changed: false, topic: canonicalTopic, previousScore,
    newScore: previousScore, delta: 0, personality: stored, error
  });
  const reasonStrength = Number(opts.reasonStrength ?? opts.strength);
  if (!canonicalTopic || !Number.isFinite(reasonStrength)) {
    return fail('opinionUpdate needs a topic and reasonStrength 0..1');
  }
  const target = Number.isFinite(Number(opts.targetScore))
    ? Math.min(1, Math.max(-1, Number(opts.targetScore)))
    : Number(opts.direction) > 0 ? 1 : Number(opts.direction) < 0 ? -1 : null;
  if (target === null) return fail('opinionUpdate needs direction or targetScore');
  const strength = clamp01(reasonStrength)
    * (0.7 + 0.3 * clamp01(Number(opts.evidenceQuality ?? 0.7)))
    * (0.8 + 0.2 * clamp01(Number(opts.sourceTrust ?? 0.5)));
  const stubbornness = identity.temperamentAxes.stubbornness;
  const gap = target - previousScore;
  const agrees = Math.sign(gap) === Math.sign(previousScore) || previousScore === 0;
  // Conviction threshold: stubborn + strongly-held = hard to move.
  const threshold = agrees ? 0.25
    : 0.35 + stubbornness * 0.35 + Math.abs(previousScore) * 0.2;
  if (strength < threshold || Math.abs(gap) < 0.02) {
    return {
      ok: true, changed: false, topic: canonicalTopic, previousScore,
      newScore: previousScore, delta: 0, reasonStrength: round3(strength),
      threshold: round3(threshold), personality: stored,
      recorded: null,
      why: agrees ? 'already agrees; no excess reinforcement'
        : 'argument not convincing enough for this bot'
    };
  }
  const maxDelta = agrees ? 0.03
    : OPINION_UPDATE_MAX_DELTA * (1 - stubbornness * 0.55);
  const delta = round3(Math.sign(gap) * Math.min(
    Math.abs(gap), maxDelta * ((strength - threshold) / Math.max(0.01, 1 - threshold) * 0.7 + 0.3)));
  const newScore = round3(Math.min(1, Math.max(-1, previousScore + delta)));
  const recorded = {
    topic: canonicalTopic, from: previousScore, to: newScore,
    reason: String(opts.reason ?? '').replace(/<[@#][!&]?\d+>|https?:\/\/\S+/g, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, 120),
    at: Number.isFinite(Number(opts.at)) ? Number(opts.at) : Date.now()
  };
  const personality = {
    ...stored,
    identity: {
      ...(stored.identity ?? {}),
      opinions: { ...(stored.identity?.opinions ?? {}), [canonicalTopic]: newScore },
      opinionHistory: [...(stored.identity?.opinionHistory ?? []), recorded].slice(-20)
    }
  };
  return {
    ok: true, changed: delta !== 0, topic: canonicalTopic,
    previousScore, newScore, delta, reasonStrength: round3(strength),
    threshold: round3(threshold), personality, recorded,
    why: agrees ? 'small reinforcement only' : 'convinced a bounded step'
  };
}

// --- Humor: relationship + atmosphere + timing, no repeated punchlines
// Fingerprints are hashes of normalized text (no raw lines stored),
// exact + content-word variants so near-duplicates also count.
export function punchlineFingerprint(line) {
  const normalized = String(line ?? '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const content = normalized.split(' ')
    .filter((w) => w.length > 2 && !['the', 'and', 'you', 'that', 'this', 'with'].includes(w))
    .sort().join(' ');
  return {
    exact: hashSeed(`punch:${normalized}`).toString(16),
    content: hashSeed(`punchwords:${content}`).toString(16)
  };
}

// In-process per-bot recent-punchline ring. Parent may instead use
// advanced.recordPunchline(state, botId, line) for persistence and
// pass state fingerprints into reactionFor/humorDecision context.
export function createPunchlineTracker({ maxPerBot = 20 } = {}) {
  const byBot = new Map();
  const keyOf = (bot) => String(bot?.id ?? bot?.label ?? bot ?? '');
  const listFor = (bot) => {
    const key = keyOf(bot);
    if (!byBot.has(key)) byBot.set(key, []);
    return byBot.get(key);
  };
  return {
    has(bot, line) {
      const fp = punchlineFingerprint(line);
      return listFor(bot).some((e) => e.exact === fp.exact || e.content === fp.content);
    },
    record(bot, line) {
      const list = listFor(bot);
      list.push(punchlineFingerprint(line));
      while (list.length > maxPerBot) list.shift();
      return list.length;
    },
    recent(bot) { return listFor(bot).map((e) => ({ ...e })); },
    clear(bot) { byBot.delete(keyOf(bot)); }
  };
}

const fingerprintSeen = (recent, line) => {
  if (!recent?.length) return false;
  const fp = punchlineFingerprint(line);
  return recent.some((e) => (typeof e === 'string'
    ? e === fp.exact || e === fp.content
    : e?.exact === fp.exact || e?.content === fp.content));
};

// Should humor land right now, and what kind? Genuine distress /
// sad / uncomfortable atmospheres block it; strangers get less
// teasing than close friends with proven humor compatibility; a
// joke seconds after the last one is suppressed (timing).
// ctx: {emotion (read|string), relationship, msSinceHumor,
// messagesSinceHumor, candidateLine, punchlineTracker,
// recentPunchlines, rng, seed}
export function humorDecision(bot, context = {}) {
  const profile = resolveProfile(bot);
  const identity = identityFor(profile);
  const emotion = context.emotion;
  const primary = typeof emotion === 'string' ? emotion : emotion?.primary ?? null;
  const genuine = Boolean(emotion && typeof emotion === 'object'
    && (emotion.genuineDistress || primary === 'genuinely-upset'));
  const closeness = closenessOf(context.relationship);
  const humorCompat = clamp01(Number(
    context.relationship?.dimensions?.humorCompatibility
    ?? context.relationship?.humorCompatibility ?? 0.5));
  const factors = {};
  let probability = 0.15 + identity.humor.absurdity * 0.25
    + identity.temperamentAxes.sociability * 0.2
    + closeness * 0.2 + (humorCompat - 0.5) * 0.25;
  factors.base = round3(probability);
  let blocked = null;
  if (genuine || ['sad', 'uncomfortable', 'disappointed'].includes(primary)) {
    blocked = 'atmosphere';
    probability = 0;
  } else if (primary === 'playful-aggressive' || primary === 'happy'
    || primary === 'excited' || emotion?.playful) {
    probability += 0.25; factors.atmosphere = 0.25;
  } else if (primary === 'annoyed' || primary === 'frustrated') {
    probability -= closeness > 0.6 ? 0.05 : 0.25;
    factors.atmosphere = round3(probability - factors.base);
  }
  const msSince = Number(context.msSinceHumor);
  const msgsSince = Number(context.messagesSinceHumor);
  if ((Number.isFinite(msSince) && msSince < 45000)
    || (Number.isFinite(msgsSince) && msgsSince < 3)) {
    probability *= 0.25; factors.timing = -0.75;
    if (probability < 0.12) blocked = blocked ?? 'timing';
  }
  const teasing = closeness >= identity.familiarityPreference.teasingGate;
  const kind = blocked ? 'none'
    : teasing && profile.mean > 0.4 ? 'tease'
      : identity.humor.style === 'dry' || identity.humor.style === 'deadpan' ? 'dry'
        : identity.humor.absurdity > 0.6 ? 'absurd' : 'light';
  let repeatBlocked = false;
  if (context.candidateLine) {
    const recent = context.recentPunchlines
      ?? context.punchlineTracker?.recent?.(bot) ?? [];
    repeatBlocked = fingerprintSeen(recent, context.candidateLine)
      || Boolean(context.punchlineTracker?.has?.(bot, context.candidateLine));
    if (repeatBlocked) { probability = 0; blocked = 'repeated-punchline'; }
  }
  probability = round3(clamp01(probability));
  const rng = typeof context.rng === 'function' ? context.rng
    : context.seed !== undefined
      ? seededRng(hashSeed(`humor:${profile.seed}:${context.seed}`)) : Math.random;
  return {
    useHumor: !blocked && rng() < probability,
    probability, kind: blocked ? 'none' : kind, blocked, repeatBlocked,
    teasing, factors,
    reason: blocked === 'atmosphere' ? 'atmosphere is not a joking one'
      : blocked === 'repeated-punchline' ? 'punchline already used recently'
        : blocked === 'timing' ? 'too soon after the last joke'
          : `${identity.humor.style} humor, closeness ${closeness.toFixed(2)}, compat ${humorCompat.toFixed(2)}`
  };
}

// A fresh stored-shape personality with a DIFFERENT archetype than
// the bot currently resolves to, traits jittered around that
// archetype and baked in. Drift is cleared: a reroll is a new bot,
// not an evolved one. Pass a seed for deterministic rerolls.
export function rerollPersonality(bot, seed = null) {
  const current = personalityFor(bot).archetype;
  const rng = seed === null || seed === undefined
    ? Math.random : seededRng(typeof seed === 'number' ? seed : hashSeed(String(seed)));
  const pool = ARCHETYPES.filter((a) => a.id !== current);
  const next = pool[Math.floor(rng() * pool.length) % pool.length];
  const out = { archetype: next.id };
  for (const trait of NUMERIC_TRAITS) {
    out[trait] = round3(clamp01(next[trait] + (rng() - 0.5) * (trait === 'emoji' ? 0.05 : 0.16)));
  }
  out.typing = next.typing;
  out.length = next.length;
  out.humor = next.humor;
  out.role = next.role;
  out.address = next.address;
  out.catchphrases = [...next.catchphrases];
  out.niches = [...next.niches];
  out.topics = [...next.topics];
  out.dialect = DIALECT_IDS[Math.floor(rng() * DIALECT_IDS.length) % DIALECT_IDS.length];
  out.debateStyle = DEBATE_STYLES[Math.floor(rng() * DEBATE_STYLES.length) % DEBATE_STYLES.length];
  out.greetingStyle = GREETING_STYLES[Math.floor(rng() * GREETING_STYLES.length) % GREETING_STYLES.length];
  out.vocabQuirk = VOCAB_QUIRKS[Math.floor(rng() * VOCAB_QUIRKS.length) % VOCAB_QUIRKS.length];
  out.warmth = WARMTH_LEVELS[Math.floor(rng() * WARMTH_LEVELS.length) % WARMTH_LEVELS.length];
  out.chaos = CHAOS_LEVELS[Math.floor(rng() * CHAOS_LEVELS.length) % CHAOS_LEVELS.length];
  // Fresh identity seed: reroll is a new individual, not the old
  // temperament wearing a new archetype.
  out.identity = { seed: Math.floor(rng() * 0xffffffff) >>> 0 };
  return out;
}

// Set one trait on a bot's stored personality. Returns
// { ok, personality (new stored shape), error } and never mutates
// the bot record — the caller persists `personality`.
// Drift is preserved (explicit tweaks don't erase evolution);
// changing archetype drops the other trait overrides so the new
// archetype actually shows, but still keeps drift.
export function setPersonalityTrait(bot, trait, value) {
  const fail = (error) => ({ ok: false, personality: storedOf(bot), error });
  const key = canonicalTrait(trait);
  if (!key || key === 'drift') {
    return fail(`unknown trait "${trait}" (try: archetype, ${NUMERIC_TRAITS.join(', ')}, typing, length, humor, role)`);
  }
  const current = storedOf(bot);
  if (key === 'archetype') {
    const id = String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (!ARCHETYPE_BY_ID.has(id)) {
      return fail(`unknown archetype "${value}" (try: ${ARCHETYPE_IDS.join(', ')})`);
    }
    const next = { archetype: id };
    if (current.drift) next.drift = current.drift;
    // Owner identity override is explicit: it survives archetype swaps.
    if (current.identity) next.identity = current.identity;
    return { ok: true, personality: next, error: null };
  }
  if (NUMERIC_TRAITS.includes(key)) {
    const n = normalizeTraitValue(value);
    if (n === null) return fail(`${key} must be 0-1 or 0-100, got "${value}"`);
    return { ok: true, personality: { ...current, [key]: n }, error: null };
  }
  if (ENUMS[key]) {
    const v = normalizeEnum(key, value);
    if (!v) return fail(`${key} must be one of: ${ENUMS[key].values.join(', ')}`);
    return { ok: true, personality: { ...current, [key]: v }, error: null };
  }
  if (key === 'address') {
    if (typeof value !== 'string' || value.length > 20) {
      return fail('address must be a short word (or empty for none)');
    }
    return { ok: true, personality: { ...current, address: value.trim() }, error: null };
  }
  if (key === 'identity' || IDENTITY_FIELD_TRAITS.has(key)) {
    const identity = key === 'identity'
      ? normalizeIdentity(value) : normalizeIdentity({ [key]: value });
    if (!Object.keys(identity).length) {
      return fail(`${key} value not recognized (temperament: ${TEMPERAMENTS.join(', ')}; conflictStyle: ${CONFLICT_STYLES.join(', ')})`);
    }
    return {
      ok: true,
      personality: { ...current, identity: { ...(current.identity ?? {}), ...identity } },
      error: null
    };
  }
  // catchphrases / niches / topics: string or list.
  const list = cleanList(value, key === 'niches' ? 4 : 6, 60);
  if (!list.length) return fail(`${key} needs at least one non-empty value`);
  return {
    ok: true,
    personality: { ...current, [key]: key === 'niches' ? list.map((s) => s.toLowerCase()) : list },
    error: null
  };
}

const DRIFT_WORDS = {
  mean: ['meaner', 'nicer'], slang: ['slangier', 'plainer'],
  profanity: ['swears more', 'swears less'], energy: ['more wired', 'calmer'],
  emoji: ['more emoji', 'less emoji'], opinion: ['more opinionated', 'less opinionated']
};
const pct = (n) => `${Math.round(n * 100)}%`;

// Human-readable one-liner (panel / command output). Accepts a
// resolved profile or a bot record/string.
export function describePersonality(profileOrBot) {
  const p = profileOrBot && typeof profileOrBot === 'object' && profileOrBot.archetypeId
    ? profileOrBot : personalityFor(profileOrBot);
  const parts = [
    `${p.archetypeLabel} (${p.role}, ${p.typing}, ${p.length} messages, ${p.humor} humor)`,
    `slang ${pct(p.slang)}, mean ${pct(p.mean)}, profanity ${pct(p.profanity)}, energy ${pct(p.energy)}, emoji ${pct(p.emoji)}, opinions ${pct(p.opinion)}`,
    p.address ? `calls people "${p.address}"` : 'no address word',
    p.niches?.length ? `into ${p.niches.join(', ')}` : null,
    p.catchphrases?.length ? `catchphrase: "${p.catchphrases[0]}"` : null,
    p.dialect ? `dialect ${p.dialectLabel ?? p.dialect}, debate ${p.debateStyle}, greeting ${p.greetingStyle}, warmth ${p.warmth}, chaos ${p.chaos}` : null,
    p.identity ? `temperament ${p.identity.temperament}, conflict ${p.identity.conflictStyle}, familiarity ${p.identity.familiarityPace}, dislikes ${p.identity.dislikes.slice(0, 2).join(', ')}` : null
  ];
  const driftBits = NUMERIC_TRAITS
    .filter((t) => Math.abs(p.drift?.[t] ?? 0) >= 0.03)
    .map((t) => {
      const d = p.drift[t];
      const word = DRIFT_WORDS[t][d > 0 ? 0 : 1];
      return t === 'mean'
        ? `${word} than base ${d > 0 ? '+' : ''}${d.toFixed(2)}`
        : `${word} than base (${d > 0 ? '+' : ''}${d.toFixed(2)})`;
    });
  if (driftBits.length) parts.push(`drifted: ${driftBits.join(', ')}`);
  return parts.filter(Boolean).join(' — ');
}

const level = (n) => (n < 0.2 ? 'barely any' : n < 0.45 ? 'a little'
  : n < 0.7 ? 'a fair amount of' : 'a lot of');

// Prompt block for the optional AI path. Written as behaviour, not
// stats, and explicitly anti-corny: the failure mode being fixed is
// assistant/Hallmark/forced-slang voice.
export function personalityPrompt(profileOrBot) {
  const p = profileOrBot && typeof profileOrBot === 'object' && profileOrBot.archetypeId
    ? profileOrBot : personalityFor(profileOrBot);
  const typingLine = {
    'lowercase-no-periods': 'Type in lowercase, skip the final period, fragments are fine.',
    'proper-ish': 'Type like a normal person: capital first letter, real punctuation, still casual.',
    'caps-when-hyped': 'Lowercase normally, but when you are hyped or shocked a few words go ALL CAPS.',
    terse: 'Very short messages. A few words, lowercase, no period. You do not explain yourself.',
    rambler: 'You ramble a bit: lowercase, extra clauses, trailing thoughts, still one message.'
  }[p.typing];
  const lines = [
    `Your personality: ${p.archetypeLabel} — ${p.blurb}. Banter role: ${p.role}. Humor: ${p.humor}.`,
    p.identity ? `Temperament: ${p.identity.temperament}. Your lens: ${p.identity.lens}. Conflict style: ${p.identity.conflictStyle}. Familiarity pace: ${p.identity.familiarityPace} (teasing only once you actually know someone). Habits: ${p.identity.habits.join('; ')}. Dislikes: ${p.identity.dislikes.join(', ')}. Worldview drivers: ${Object.entries(p.identity.worldview).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, 3).map(([k, v]) => `${k} ${v >= 0 ? 'high' : 'low'}`).join(', ')}. Stay this person across the whole conversation; mood shifts, identity does not. Never explain yourself or your reasoning unprompted.` : null,
    typingLine,
    `Message length: ${p.length}. Slang: ${level(p.slang)} slang, used naturally, never forced into every line.`,
    p.profanity < 0.15
      ? 'You basically never swear.'
      : `Swearing: ${level(p.profanity)}, only when it fits (roasting, shocked, laughing) — never when someone is sad or venting.`,
    p.mean < 0.2
      ? 'You are not mean. Teasing stays gentle.'
      : p.mean < 0.55
        ? 'You tease like a friend: sharp sometimes, not cruel.'
        : 'You are genuinely mean when roasting or clapping back: disrespectful about what people say and do, never slurs or protected traits, never when someone is actually down.',
    `Energy: ${level(p.energy)}. Opinions: ${p.opinion >= 0.65 ? 'strong, you pick a side and defend it' : p.opinion >= 0.4 ? 'you have takes but can shrug' : 'weak, you mostly react to other people'}.`,
    p.emoji < 0.01 ? 'No emojis, ever.' : 'Emojis almost never; one skull/laugh emoji on a genuinely funny line at most.',
    p.address ? `You sometimes call people "${p.address}". Not every message.` : null,
    p.niches?.length ? `You actually care about: ${p.niches.join(', ')}. Bring it up when it fits, dont force it.` : null,
    p.topics?.length ? `Topics you bring up yourself: ${p.topics.join(', ')}.` : null,
    p.catchphrases?.length ? `Catchphrases you drop rarely (most messages have none): ${p.catchphrases.map((c) => `"${c}"`).join(', ')}.` : null,
    'Anti-corny rules, hard: nothing dorky, nothing a brand account or school assembly would say. No motivational posters, no "sending strength", no assistant voice, no perfect-grammar paragraphs, no slang salad (at most one slang token, most messages have none), no emoji spam, no XD/uwu/rawr, no forced meme-speak, no brainrot or outdated slang used sincerely (never rizz, mid, slay, bet, no cap, based, bruh, vibe check, sheesh, bussin, demure, its giving, periodt, gyatt, skibidi), no over-explained jokes, no cringe roleplay. Default 1-6 words, lowercase, no end period. A greeting is just a greeting, never a topic. Reaction scale is backwards: small funny thing can collapse (one skull emoji at most), actual disaster gets flat and brief. Sincerity is plain and short. Trying hard is embarrassing. Dry, understated, specific, a little mean when it fits, like someone in a group chat who does not care. If someone is sad, be real and short ("damn. you good?"), not a greeting card.'
  ];
  return lines.filter(Boolean).join('\n');
}

// --- styleLine -------------------------------------------------------

export const PROFANITY_RE =
  /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|damn\w*|piss\w*|dick\w*|bullshit)\b/i;
export const containsProfanity = (line) => PROFANITY_RE.test(String(line ?? ''));

const SUPPORT_CATS = new Set(['reactSad', 'venting', 'encouragement', 'apologyReply']);
const HYPE_CATS = new Set(['hype', 'bragging', 'reactShock', 'reactLaugh', 'capsReact']);
// Words that are lowercase even at the start of a sentence; any other
// Capitalized word is treated as a name and keeps its capital.
const SENTENCE_STARTERS = new Set(('the a an and but or so well honestly actually wait nah yo aye ok okay '
  + 'damn bro chat listen look real lowkey ngl deadass hmm bet aight no yes yeah yep nope thanks thank '
  + 'sorry please what why how when where who thats that this it im i you he she we they my your his her '
  + 'our their if then than too very just really kinda sorta maybe probably literally basically anyway '
  + 'anyways also still even not never always sometimes today tomorrow yesterday now here there one two '
  + 'first second step good bad big small new old').split(' '));

// Split into protected spans (mentions, channel/role refs, custom
// emoji, URLs, inline code) and plain text. Protected spans are
// never transformed.
const PROTECTED_RE = /(<@[!&]?\d+>|<#\d+>|<a?:\w+:\d+>|https?:\/\/\S+|`[^`]*`)/g;
function mapPlain(line, fn) {
  return line.split(PROTECTED_RE)
    .map((part, i) => (i % 2 === 1 ? part : fn(part)))
    .join('');
}
const hasProtected = (line) => /<@[!&]?\d+>|<#\d+>|https?:\/\/|`/.test(line);

function lowercasePlain(text, { firstChunk }) {
  let wordIndex = 0;
  return text.replace(/[A-Za-z][A-Za-z']*/g, (word) => {
    const isFirst = firstChunk && wordIndex === 0;
    wordIndex++;
    if (/^[A-Z][a-z]+$/.test(word) && !(isFirst && SENTENCE_STARTERS.has(word.toLowerCase()))) {
      return word; // name-like: Sam, Friday, Valorant — keep the capital
    }
    if (/^[A-Z]{2,}$/.test(word) && word.length <= 4 && ['W', 'L'].includes(word)) return word;
    return word.toLowerCase();
  });
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
const RAMBLE_TAILS = ['idk', 'or whatever', 'anyway', 'but yeah'];
const FILLER_END = new Set(['fr', 'ngl', 'bro', 'chat', 'twin', 'gang', 'deadass', 'lowkey', 'honestly', 'though', 'rn', 'lol', 'and', 'but', 'or', 'the', 'a', 'an', 'to', 'of', 'for', 'with', 'at', 'all', 'so', 'just', 'really']);

// --- Anti-generic-AI ---------------------------------------------------
// The failure mode: constant self-explaining, punctuation overuse,
// generic phrases, customer-support tone. styleLine runs every
// outgoing line through cleanGenericLine; antiGenericCheck lets the
// parent/tests audit any generated line before it ships.
export const GENERIC_AI_PATTERNS = Object.freeze([
  [/\bas an ai( language model)?\b[^,.]*/i, 'as-an-ai'],
  [/\bgreat question\b[!.]?\s*/i, 'great-question'],
  [/\bi understand (your frustration|how you feel|where you'?re coming from)\b[,.]?\s*/i, 'support-empathy'],
  [/\bi'?m here to help\b[!.]?\s*/i, 'here-to-help'],
  [/\b(happy|glad) to help\b[!.]?\s*/i, 'happy-to-help'],
  [/\bhope (this|that) helps\b[!.]?\s*/i, 'hope-this-helps'],
  [/\blet me know if (you (need|have)|there'?s) anything( else)?\b[!.]?\s*/i, 'let-me-know'],
  [/\bthank(s| you) for reaching out\b[!.]?\s*/i, 'thanks-for-reaching-out'],
  [/\bsorry for (the|any) inconvenience\b[!.]?\s*/i, 'support-apology'],
  [/\bi apologi[sz]e for any confusion\b[!.]?\s*/i, 'support-apology'],
  [/\bplease don'?t hesitate( to reach out)?\b[!.]?\s*/i, 'dont-hesitate'],
  [/\bit'?s important to note that\s*/i, 'important-to-note'],
  [/\b(furthermore|moreover|in conclusion|additionally),?\s*/i, 'essay-connector'],
  [/\bat the end of the day,?\s*/i, 'filler-phrase'],
  [/\bthe reason (i|we) (said|say|mentioned) (that|this) is (because\s*)?/i, 'self-explaining'],
  [/\bto be clear,?\s*/i, 'self-explaining'],
  [/\bjust to clarify,?\s*/i, 'self-explaining'],
  [/\bdelve into\b/i, 'delve'],
  [/\b(utilize|leverage)\b/i, 'corporate-verb'],
  [/\bin order to\b/i, 'wordy'],
  [/\bdue to the fact that\b/i, 'wordy']
]);
const GENERIC_REPLACEMENTS = [
  [/\bdelve into\b/gi, 'get into'],
  [/\b(utilize|leverage)\b/gi, 'use'],
  [/\bin order to\b/gi, 'to'],
  [/\bdue to the fact that\b/gi, 'because']
];

export function antiGenericCheck(line) {
  const text = String(line ?? '');
  const issues = [];
  for (const [re, issue] of GENERIC_AI_PATTERNS) {
    if (re.test(text) && !issues.includes(issue)) issues.push(issue);
  }
  if (/!{2,}|\?{2,}|\.{4,}/.test(text)) issues.push('punctuation-overuse');
  if ((text.match(/!/g) ?? []).length > 2) issues.push('exclamation-spam');
  if ((text.match(/—/g) ?? []).length > 1) issues.push('em-dash-overuse');
  if (/;/.test(text)) issues.push('semicolon');
  if (/\b(i|we) (just )?(wanted|want) to (say|mention|note)\b/i.test(text)) {
    issues.push('self-explaining');
  }
  return {
    ok: issues.length === 0,
    issues,
    score: round3(Math.min(1, issues.length * 0.25))
  };
}

export function cleanGenericLine(line) {
  let out = String(line ?? '');
  for (const [re, replacement] of GENERIC_REPLACEMENTS) {
    out = out.replace(re, replacement);
  }
  for (const [re, issue] of GENERIC_AI_PATTERNS) {
    if (['delve', 'corporate-verb', 'wordy'].includes(issue)) continue;
    out = out.replace(re, ' ');
  }
  out = out
    .replace(/\bi (just )?(wanted|want) to (say|mention|note)( that)?\s*/gi, ' ')
    .replace(/!{2,}/g, '!')
    .replace(/\?{2,}/g, '?')
    .replace(/\.{4,}/g, '...')
    .replace(/\s*;\s*/g, ', ')
    .replace(/\s+—\s+/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.?!])/g, '$1')
    .replace(/^[,.\s!?]+/, '')
    .replace(/([,.])\1+/g, '$1')
    .trim();
  // Cap exclamations at one per line: chat, not a poster.
  let seenBang = false;
  out = out.replace(/!/g, () => (seenBang ? '' : (seenBang = true, '!')));
  return out.replace(/^[,.\s!?]+/, '').trim();
}

// Apply a bot's typing style to a finished line. Never mangles
// mentions/URLs/code/numbers, keeps capitalized names, never adds
// profanity (and strips it for low-profanity bots), never adds
// emoji/catchphrases to sad/support lines.
// opts: { rng, category, catchphrase = true, emoji = true }
export function styleLine(line, profileOrBot, { rng = Math.random, category = null, catchphrase = true, emoji = true } = {}) {
  const p = profileOrBot && typeof profileOrBot === 'object' && profileOrBot.archetypeId
    ? profileOrBot : personalityFor(profileOrBot);
  // Hard gate: slurs never leave a bot, whatever produced the line.
  // Anti-generic gate: no self-explaining/support-tone/essay filler,
  // no punctuation spam, whatever produced the line.
  const rawLine = stripSlurs(String(line ?? '').replace(/\s+/g, ' ').trim());
  if (!rawLine) return rawLine;
  let out = cleanGenericLine(rawLine);
  if (!out) return 'real';
  const support = SUPPORT_CATS.has(category);

  // Low-profanity bots don't swear, even if the bank/AI handed them
  // a line that does. Drop intensifiers, soften the rest plainly.
  if (p.profanity < 0.15 && containsProfanity(out)) {
    out = mapPlain(out, (t) => t
      .replace(/\b(fucking|fuckin|damn|goddamn)\s+/gi, '')
      .replace(/\b(bullshit|shit)\b/gi, 'stuff')
      .replace(/\b(fuck|bitch|asshole|bastard|dick|piss)\w*\b/gi, '')
      .replace(/\s+/g, ' ')).trim()
      .replace(/^[,.\s]+/, '').replace(/\s+([,.?!])/g, '$1');
    if (!out) out = 'nah';
  }

  // Terse: cut at a clause boundary or ~8 words, never mid-word,
  // never when the line carries a mention/url/code worth keeping.
  if ((p.typing === 'terse' || p.length === 'short' && p.typing === 'proper-ish')
    && !hasProtected(out)) {
    const words = out.split(' ');
    if (words.length > 12) {
      const clause = out.split(/\s*[—–-]\s+|,\s+/)[0];
      out = clause.split(' ').length >= 3 && clause.split(' ').length <= 10
        ? clause : words.slice(0, 10).join(' ');
      while (out.split(' ').length > 3
        && FILLER_END.has(out.split(' ').at(-1).toLowerCase().replace(/[^a-z]/g, ''))) {
        out = out.split(' ').slice(0, -1).join(' ');
      }
      if (line.includes('?') && !out.includes('?')) out += '?';
    }
  }

  // Case + punctuation per typing style.
  if (p.typing === 'proper-ish') {
    out = mapPlain(out, (t) => t.replace(/^(\s*)([a-z])/, (m, sp, ch) => sp + ch.toUpperCase()));
    if (/[a-z0-9]$/i.test(out) && !hasProtected(out)) {
      out += category === 'questionBack'
        || /^(what|why|how|who|when|where|you good|you sure|rate)\b/i.test(out) ? '?' : '.';
    }
  } else {
    let first = true;
    out = mapPlain(out, (t) => {
      const done = lowercasePlain(t, { firstChunk: first });
      if (t.trim()) first = false;
      return done;
    });
    if (p.typing === 'lowercase-no-periods' || p.typing === 'terse') {
      out = out.replace(/\.+$/, '');
    }
  }

  // Caps bursts: hyped categories / exclaimed lines, scaled by energy.
  const noCaps = support || ['greeting', 'howAreYou', 'smalltalk',
    'welcomeBack', 'newPerson', 'questionBack'].includes(category);
  const capsChance = noCaps ? 0
    : HYPE_CATS.has(category) || out.includes('!')
      ? 0.15 + p.energy * 0.35 : p.energy > 0.8 ? 0.18 : p.energy * 0.05;
  if (p.typing === 'caps-when-hyped' && !support && rng() < capsChance) {
    let shouted = 0;
    const shoutLimit = 1 + Math.floor(rng() * 2);
    out = mapPlain(out, (t) => t.replace(/[A-Za-z][A-Za-z']*/g, (word) => {
      if (shouted >= shoutLimit || /^[A-Z][a-z]+$/.test(word)) return word; // names keep case
      if (word.length < 3) return word;
      shouted++;
      return word.toUpperCase();
    }));
  }

  // Trailing off, sparse: lowercase typists do this instead of
  // finishing the thought. Never on support lines or questions.
  if (p.typing !== 'proper-ish' && !support && !/[.?!]$/.test(out)
    && out.length < 70 && rng() < 0.06) {
    out += '...';
  }

  // Rambler filler, occasionally, never on support lines/questions.
  if ((p.typing === 'rambler' || p.length === 'long') && !support
    && !out.endsWith('?') && out.length < 80 && rng() < 0.12
    && !/\b(fr|ngl|smh|lol|bruh|though|rn|idk|deadass)$/.test(out)) {
    const tail = RAMBLE_TAILS[Math.floor(rng() * RAMBLE_TAILS.length) % RAMBLE_TAILS.length];
    if (!out.toLowerCase().endsWith(tail)) out += `, ${tail}`;
  }

  // Catchphrase: rare, standalone tail, never support/sad, never
  // stacked onto an already-long line.
  if (catchphrase && !support && p.catchphrases?.length
    && out.length < 70 && !out.endsWith('?') && rng() < 0.03) {
    const phrase = p.catchphrases[Math.floor(rng() * p.catchphrases.length) % p.catchphrases.length];
    if (phrase && !out.toLowerCase().includes(phrase.toLowerCase())) {
      out = p.typing === 'proper-ish' ? `${out.replace(/\.+$/, '')}. ${phrase}.` : `${out}. ${phrase}`;
      if (p.typing !== 'proper-ish') out = lowercasePlain(out, { firstChunk: false });
    }
  }

  // Emoji: none for no-emoji bots (strip what the bank added),
  // rare single emoji for the rest, hype/laugh/shock only.
  if (p.emoji < 0.01) {
    out = out.replace(EMOJI_RE, '').replace(/\s+/g, ' ').trim();
  } else if (emoji && !support && HYPE_CATS.has(category)
    && !EMOJI_RE.test(out) && rng() < p.emoji) {
    out += category === 'reactLaugh' || category === 'hype' ? ' 💀' : ' 😭';
  }
  EMOJI_RE.lastIndex = 0;
  return out.replace(/\s+/g, ' ').trim() || 'real';
}
