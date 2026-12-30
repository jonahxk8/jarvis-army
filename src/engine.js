// Local AI engine — pure, no I/O, no external AI, no deps.
//
// The bots' own brain: perceive a message (slang normalization,
// intent, topic, entities, stance, references), resolve what "it /
// that / the other one / yeah same" points at using dialogue state,
// generate candidate replies several ways (TF-IDF-ish retrieval over
// LINE_BANKS, reaction+take+question template composition, exact
// entity/topic referencing, niche/trend/personality-conditioned
// lines, follow-up questions), then rank them for relevance,
// continuity, personality fit, novelty, dry/mean humor, opening
// potential and a bounded learning weight from past outcomes.
//
// Voice rules (Jiah, hard): dry, short, lowercase-ish, a little mean,
// slang sparse, never corny/dorkish. No quests, no mini-games or
// duels, no prediction bets, no proactive/cold DMs — the retention
// layer only ever suggests organic in-channel conversation moves,
// and hard-blocks when the channel/interaction/hours/cooldown/budget
// gates say no. Support/venting always gets support-only candidates:
// no roast, no debate, ever.
//
// State lives at state.engine (dialogue threads, learning buckets,
// open loops), everything bounded and repaired in place by
// ensureEngineState so a hand-edited or corrupt save cannot wedge it.

import {
  LINE_BANKS, LINE_TOPIC_CORES, analyzeMessage, extractTopic
} from './lines.js';
import {
  containsProfanity, personalityFor, styleLine
} from './personality.js';
import { readSentiment } from './human.js';
import { detectNiche, nicheLine } from './trends.js';
import { greetingReply } from './greetings.js';
import { DIALECTS } from './dialects.js';
import { entityTake, findEntity } from './entities.js';
import { detectStance, extractKeywords } from './converse.js';
import { clamp, hashSeed } from './util.js';
import {
  cleanTopicWords, containsSlur, hasBrokenGrammar, isNonTopicWord,
  sanitizeBotOutput
} from './safety.js';
import { MEANING_FIRST_CATEGORIES, detectIntent } from './intent.js';

// --- bounds ----------------------------------------------------------
const MAX_THREADS = 300;
const MAX_OPEN_QUESTIONS = 5;
const MAX_POINTS = 8;
const MAX_DIALOGUE_ENTITIES = 12;
const MAX_LEARNING_CHANNELS = 200;
const MAX_LEARNING_PEOPLE = 500;
const MAX_LEARNING_PERSONALITIES = 64;
const MAX_OPEN_LOOPS = 120;
const MAX_CANDIDATES = 28;
const MAX_LINE_CHARS = 140;
const LOOP_RESUME_COOLDOWN_MS = 30 * 60_000;
const LOOP_MAX_RESUMES = 3;
const OPEN_LOOP_TYPES = new Set(
  ['debate', 'story', 'question', 'rematch', 'topic', 'pack']);
const LOOP_DUE_MS = {
  debate: 20 * 60_000, story: 30 * 60_000, question: 15 * 60_000,
  rematch: 25 * 60_000, topic: 45 * 60_000, pack: 20 * 60_000
};
const LOOP_DEFAULT_TTL_MS = 6 * 60 * 60_000;

const SUPPORT_CATEGORIES = new Set(
  ['venting', 'reactSad', 'encouragement', 'apologyReply']);
const MEAN_CATEGORIES = new Set(
  ['roast', 'roastMean', 'roastBrutal', 'insultReply', 'insultMean',
    'insultBrutal', 'banterMean', 'banterBrutal']);

// --- small helpers ---------------------------------------------------
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v === null || v === undefined ? '' : String(v));
const arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const clamp01 = (n) => clamp(Number.isFinite(n) ? n : 0, 0, 1);
const round3 = (n) => Math.round(n * 1000) / 1000;
const nowOf = (v) => (Number.isFinite(v) ? v : Date.now());
const pick = (rng, list) => list[Math.floor(rng() * list.length) % list.length];
// The ||| split delimiter is an internal transport marker only. It
// must NEVER reach a sent message: every string this module (and
// brain/human/realism) returns is stripped of it, and multi-part
// replies travel as a parts array instead.
export const splitDelimiterParts = (text) => str(text)
  .split('|||').map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
export const stripDelimiter = (text) =>
  splitDelimiterParts(text).join(' ');
const cleanLine = (text) => stripDelimiter(text)
  .slice(0, MAX_LINE_CHARS).trim();
const wordCountOf = (text) => str(text).split(/\s+/).filter(Boolean).length;

// Final surface tidy for a short reply: lowercase by default (a
// capital + full stop reads like a brand account), no trailing
// period unless the bot is deliberately dry/deadpan, no trailing
// "..." on a fragment, delimiter always gone.
export function tidyShortReply(text, profile = {}, opts = {}) {
  let out = stripDelimiter(text);
  if (!out) return out;
  const words = wordCountOf(out);
  if (words <= 8) {
    const preserve = arr(opts.preserve).map((w) => str(w).toLowerCase());
    const first = out.split(' ')[0].replace(/[^A-Za-z]/g, '');
    if (first && !preserve.includes(first.toLowerCase())) {
      // Never mangle caps: "PROTEIN" -> "protein", not "pROTEIN".
      out = /^[A-Z]{2,}$/.test(first) && !['W', 'L'].includes(first)
        ? first.toLowerCase() + out.slice(first.length)
        : out.charAt(0).toLowerCase() + out.slice(1);
    }
    if (words <= 6) out = out.replace(/\.\.\.$/, '');
    const deadpan = ['dry', 'deadpan'].includes(profile?.humor)
      || profile?.archetype === 'dry'
      || profile?.archetype === 'quiet-observer';
    if (!deadpan) out = out.replace(/(?<!\.)\.$/, '');
  }
  if (opts.category === 'greeting') {
    out = out.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/\s+/g, ' ').trim();
  }
  return out;
}

const STOPWORDS = new Set(('the a an and or but so if then than that this it its '
  + 'is are was were be been being am do does did done have has had having '
  + 'i you he she we they me him her us them my your his our their mine yours '
  + 'what why how when where who whom which whose with without about into '
  + 'over under again once here there all any both each few more most other '
  + 'some such no nor not only own same too very can will just should now '
  + 'of at by for in on to from up down out off as like really actually '
  + 'honestly literally basically kinda sorta maybe probably right well '
  + 'yeah yep nah nope ok okay oh wait damn bro chat lol').split(' '));

const tokenize = (text) => str(text).toLowerCase()
  .replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
  .split(/[^a-z0-9']+/)
  .map((t) => t.replace(/'/g, ''))
  .filter(Boolean);

const contentTokens = (text) => tokenize(text)
  .filter((t) => t.length > 2 && !STOPWORDS.has(t));

const tokenSet = (text) => new Set(contentTokens(text));

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / (a.size + b.size - hit);
}

const GENERIC_TOPICS = new Set(['that', 'this', 'it', 'thing', 'stuff',
  'something', 'anything', 'everything', 'one', 'them', 'him', 'her',
  'people', 'someone', 'everyone', 'today', 'rn', 'now', 'chat',
  'same', 'yeah', 'yep', 'nah', 'exactly', 'real', 'facts', 'other',
  'true', 'right', 'okay', 'sure', 'agreed', 'actually', 'really',
  'good', 'bad', 'better', 'worse', 'great', 'best', 'worst']);

// Social/function words carry no topic. "hey", "sup", "wsg",
// "thanks", "bye", "wyd" must never become the thing a reply takes
// a stance on ("hey is SOLID" / "whats the hey situation").
const GREETING_WORDS = new Set(('hey hi hello heya hiya yo sup wsg '
  + 'wassup wsup greetings morning afternoon evening gm gn whats up '
  + 'howdy').split(' '));
const THANKS_WORDS = new Set(['thanks', 'thank', 'thx', 'ty', 'tysm']);
const SIGNOFF_WORDS = new Set(('bye goodbye cya later peace gn gtg '
  + 'brb night').split(' '));
const SMALLTALK_WORDS = new Set(('wyd hru hbu wbu doing awake alive '
  + 'there here bored').split(' '));
const FUNCTION_WORDS = new Set([
  ...GREETING_WORDS, ...THANKS_WORDS, ...SIGNOFF_WORDS,
  ...SMALLTALK_WORDS,
  ...('ok okay yeah yep nah nope lol lmao haha fr facts real exactly '
    + 'sure please sorry welcome back bro chat twin gang dude man '
    + 'guys everyone anyone somebody someone jarvis bot').split(' ')
]);
const SOCIAL_WORDS = new Set([
  ...GREETING_WORDS, ...THANKS_WORDS, ...SIGNOFF_WORDS,
  ...('whats up how are you good morning afternoon evening night '
    + 'you there awake alive').split(' ')
]);

function cleanTopicPhrase(raw) {
  const topic = cleanTopicWords(raw);
  if (!topic || GENERIC_TOPICS.has(topic)) return null;
  if (topic.split(' ').every((w) => FUNCTION_WORDS.has(w)
    || STOPWORDS.has(w) || GENERIC_TOPICS.has(w))) return null;
  return topic;
}

const entityText = (e) => (typeof e === 'string' ? e
  : str(e?.text ?? e?.name ?? e?.label ?? '')).trim();

function normalizeEntities(list, cap = 8) {
  const out = [];
  const seen = new Set();
  for (const e of arr(list)) {
    const text = entityText(e).slice(0, 60);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(isObj(e)
      ? { ...e, text, type: str(e.type || 'entity') }
      : { text, type: 'entity' });
    if (out.length >= cap) break;
  }
  return out;
}

// --- anti-corny / forbidden-language gate ----------------------------
// Every candidate passes through here. Retrieval can pull an old bank
// line; if it reads like a brand account, it never reaches ranking
// as a viable pick. Also blocks the removed systems' language.
const CORNY_PATTERNS = [
  /\b(xd|rawr|uwu|owo|yeet|dab|dabbing|on fleek|poggers|amazeballs)\b/i,
  /\b(fellow humans|greetings,? humans|hello fellow|fellow kids)\b/i,
  /\blets gooo+\b|\bgo team\b/i,
  /\b(you got this|you can do it|believe in yourself|dream big|never give up|stay positive|good vibes only|sending (you )?strength)\b/i,
  /\b(amazing job|great job|awesome sauce|weak sauce|well done everyone)\b/i,
  /\b(skibidi|gyatt|fanum|mewing|sigma grindset)\b/i,
  /🎉|✨|🌟|🥳/,
  /\b(main character|side quest) energy\b|\baura farming\b|\btouch grass\b/i,
  /\bcertified\b|\bin my \w+ era\b|\bhits? different\b/i,
  /\b(welcome (gang|squad|fam)|fresh blood|new face alert)\b/i,
  /\bdie on this hill\b|\bim team\b|\bplot twist\b/i,
  /\b(epic win|epic fail|how do you do|keep calm and|bragging rights)\b/i,
  // Dead slang: using it now reads as trying hard.
  /\b(rizz|mid|slay|bet|based|bruh|sheesh|bussin|cheugy|demure|periodt)\b/i,
  /\bno cap\b|\bit'?s giving\b|\brespectfully\b/i,
  // Formulaic template voice ("hey holds up", "whats the hey
  // situation right now", "talk rn is wild", discourse/arc takes).
  /\b(holds up|is solid|situation right now|talk rn is wild)\b/i,
  /\b(discourse|arc)\b/i,
  /\b(defend that|defend it|defend your take|standing on that)\b/i,
  /\b(eating good|good good twin|be so fr)\b/i
];
const FORBIDDEN_PATTERNS = [
  /\b(side )?quest(s|ing)?\b/i,
  /\bduel(s|ing)?\b/i,
  /\b(place|placing|make|making) (a )?bet\b|\bbet on\b|\bwager\b|\bprediction bet\b/i,
  /\b(dm me|check your dms|slide into (my|your) dms|message me privately)\b/i,
  // v3.9 template-dialog families (screenshot loops)
  /\bmixed on \w/i, /\bis whatever\b/i, /\? explain\b/i,
  /^eh,? \w+,? boy\b/i, /^yeah,? cooked\b/i, /\bgone quiet\?/i
];
// Current sparse slang only; dead slang is gated above. One per
// message at most — two already reads as trying hard.
const SLANG_TOKENS = new Set(['fr', 'ngl', 'deadass', 'lowkey',
  'bro', 'chat', 'twin', 'gang', 'cooked', 'ong', 'glazing',
  'tweaking', 'chopped', 'unc', 'tuff', 'clanker', 'bestie']);
const slangCount = (text) => tokenize(text)
  .filter((t) => SLANG_TOKENS.has(t)).length
  + (/\bcrash(ing)? out\b/i.test(str(text)) ? 1 : 0);

const isCleanLine = (text) => {
  const line = str(text);
  if (!line.trim() || line.length > MAX_LINE_CHARS) return false;
  if (line.includes('|||')) return false;
  if (containsSlur(line)) return false; // never, under any circumstance
  if (hasBrokenGrammar(line)) return false;
  if (CORNY_PATTERNS.some((re) => re.test(line))) return false;
  if (FORBIDDEN_PATTERNS.some((re) => re.test(line))) return false;
  if (slangCount(line) >= 2) return false; // slang is seasoning
  return true;
};

// --- profile resolution ----------------------------------------------
// ctx may carry a resolved profile, a partial stored personality, an
// archetype id, a bot record, or just a botId. All roads lead to a
// full profile with numeric traits.
const TRAIT_DEFAULTS = {
  slang: 0.4, profanity: 0.2, mean: 0.4, energy: 0.5, emoji: 0.02,
  opinion: 0.5
};

function fillProfile(p) {
  const out = { ...p };
  for (const [trait, fallback] of Object.entries(TRAIT_DEFAULTS)) {
    const n = Number(out[trait]);
    out[trait] = Number.isFinite(n)
      ? clamp01(n > 1 ? n / 100 : n) : fallback;
  }
  out.archetype = str(out.archetypeId || out.archetype || 'custom');
  out.archetypeId = out.archetype;
  out.typing = str(out.typing || out.typingStyle || 'lowercase-no-periods');
  out.length = str(out.length || out.messageLength || 'short');
  out.humor = str(out.humor || out.humorStyle || 'dry');
  out.role = str(out.role || out.banterRole || 'reactor');
  out.address = str(out.address ?? out.addressWord ?? '');
  out.niches = arr(out.niches ?? out.interests).map((n) => str(n).toLowerCase());
  out.catchphrases = arr(out.catchphrases).map(str).filter(Boolean);
  out.topics = arr(out.topics).map(str).filter(Boolean);
  return out;
}

function resolveProfile(ctx = {}) {
  const candidate = ctx.profile ?? ctx.personality ?? null;
  if (isObj(candidate) && (candidate.archetypeId
    || Object.keys(TRAIT_DEFAULTS).some((t) => Number.isFinite(Number(candidate[t])) && candidate[t] !== undefined))) {
    // A resolved (or hand-built trait) profile: trust it, fill gaps.
    // A partial stored override also lands here when it carries trait
    // numbers; personalityFor merges it over the archetype base so
    // typing/humor/address still come from the archetype.
    if (candidate.archetypeId) return fillProfile(candidate);
    return fillProfile(personalityFor({
      id: ctx.botId ?? ctx.bot?.id, label: ctx.bot?.label,
      personality: candidate
    }));
  }
  if (isObj(candidate) && candidate.archetype) {
    return fillProfile(personalityFor({
      id: ctx.botId ?? ctx.bot?.id, label: ctx.bot?.label,
      personality: candidate
    }));
  }
  if (typeof ctx.archetype === 'string' && ctx.archetype) {
    return fillProfile(personalityFor({
      id: ctx.botId ?? ctx.bot?.id, label: ctx.bot?.label,
      personality: { archetype: ctx.archetype }
    }));
  }
  return fillProfile(personalityFor(ctx.bot ?? ctx.botId ?? 'jarvis'));
}

// --- slang normalization ---------------------------------------------
const PHRASE_SLANG = [
  ['no cap', 'no lie'], ['for real for real', 'seriously'],
  ['on god', 'seriously'], ['type shit', 'yeah'],
  ['locked in', 'focused'], ['fell off', 'got worse'],
  ['crash out', 'lose it'], ['be so fr', 'be serious'],
  ['what about you', 'what about you']
];
const SLANG_MAP = {
  wyd: 'what are you doing', hbu: 'what about you', wbu: 'what about you',
  hru: 'how are you', lmk: 'let me know', omw: 'on my way',
  brb: 'be right back', gtg: 'got to go', idk: 'i dont know',
  idc: 'i dont care', idgaf: 'i dont care', ngl: 'not gonna lie',
  tbh: 'to be honest', imo: 'in my opinion', imho: 'in my opinion',
  rn: 'right now', pls: 'please', plz: 'please', thx: 'thanks',
  ty: 'thanks', u: 'you', ur: 'your', gonna: 'going to',
  wanna: 'want to', gotta: 'got to', kinda: 'kind of', sorta: 'sort of',
  bc: 'because', cuz: 'because', ppl: 'people', smth: 'something',
  ikr: 'i know right', ofc: 'of course', btw: 'by the way',
  wym: 'what do you mean', istg: 'i swear', smh: 'shaking my head',
  fr: 'for real', frfr: 'for real', ong: 'seriously',
  deadass: 'seriously', lowkey: 'kind of', highkey: 'really',
  af: 'very', asf: 'very', wtf: 'what the hell', stfu: 'shut up',
  cooked: 'finished', mid: 'mediocre', cap: 'lie', bet: 'okay',
  aight: 'alright', icl: 'i cant lie', ts: 'this', pmo: 'pisses me off',
  fml: 'my life sucks', istgfr: 'i swear', yall: 'you all',
  finna: 'going to', tryna: 'trying to', boutta: 'about to',
  sum: 'something', nun: 'nothing', ion: 'i dont', ian: 'i am not'
};

// "wyd ngl thats sooo cooked 💀" -> readable text + what changed.
// Returns { text, tokens, expansions: [{from, to}] }.
export function normalizeSlang(text) {
  const expansions = [];
  const seen = new Set();
  const note = (from, to) => {
    const key = `${from}->${to}`;
    if (from !== to && !seen.has(key)) {
      seen.add(key);
      expansions.push({ from, to });
    }
  };
  let work = str(text)
    .replace(/\|\|\|/g, ' ')
    .replace(/💀|😭/g, ' lol ')
    .replace(/🔥/g, ' fire ')
    .replace(/❤️|❤/g, ' love ')
    .replace(/[’]/g, "'")
    .toLowerCase();
  // Elongated spellings: sooo -> so, lmaooo -> lmao, yesss -> yes.
  work = work.replace(/\b[a-z']+\b/g, (word) => {
    const collapsed = word.replace(/([a-z])\1{2,}/g, '$1');
    if (collapsed !== word) note(word, collapsed);
    return collapsed;
  });
  for (const [phrase, expansion] of PHRASE_SLANG) {
    if (phrase === expansion) continue;
    const re = new RegExp(`\\b${phrase.replace(/ /g, '\\s+')}\\b`, 'g');
    if (re.test(work)) {
      note(phrase, expansion);
      work = work.replace(re, expansion);
    }
  }
  work = work.replace(/\b[a-z']+\b/g, (word) => {
    const key = word.replace(/'/g, '');
    const expansion = SLANG_MAP[key];
    if (expansion && expansion !== word) {
      note(key, expansion);
      return expansion;
    }
    return word;
  });
  const normalized = work.replace(/\s+/g, ' ').trim();
  return { text: normalized, tokens: tokenize(normalized), expansions };
}

// --- perception --------------------------------------------------------
const INTENT_BY_CATEGORY = {
  greeting: 'greeting', howAreYou: 'smalltalk', smalltalk: 'smalltalk',
  opinion: 'opinion', likeReact: 'opinion', dislikeReact: 'opinion',
  question: 'question', why: 'question', how: 'question',
  factQuestion: 'question', yesNo: 'question', confusion: 'question',
  venting: 'support', reactSad: 'support', encouragement: 'support',
  reactAngry: 'complaint', insultReply: 'insult',
  complimentReply: 'compliment', thanksReply: 'thanks',
  apologyReply: 'apology', request: 'request', agree: 'agree',
  disagree: 'disagree', bored: 'smalltalk', signoff: 'signoff',
  storyReact: 'story', bragging: 'brag', reactLaugh: 'reaction',
  reactShock: 'reaction', hype: 'reaction', idk: 'uncertain',
  yes: 'answer', no: 'answer', flirtDeflect: 'flirt',
  advice: 'advice', roast: 'insult',
  identityQuestion: 'identity', accusationReply: 'accusation',
  rhetoricalReply: 'rhetorical', botQuestion: 'question',
  stanceQuestion: 'question', stanceReply: 'statement',
  appearanceReply: 'statement', religionIdentity: 'question',
  selfAwareReply: 'statement',
  requestDeflect: 'request', accessAsk: 'question'
};

const SENTENCE_STARTERS = new Set(('the what why how when where who that this '
  + 'you your nah yeah wait damn bro ok okay so but and if it he she we they '
  + 'my his her please thanks sorry hello hi hey yo im i a an is are was '
  + 'do does did can could will would should').split(' '));

function extractEntities(raw, normalized) {
  const entities = [];
  for (const m of raw.matchAll(/<@!?(\d+)>/g)) {
    entities.push({ text: `<@${m[1]}>`, type: 'mention', id: m[1] });
  }
  for (const m of raw.matchAll(/(?<![\w.<])@([a-zA-Z0-9_]{2,32})\b/g)) {
    entities.push({ text: `@${m[1]}`, type: 'mention' });
  }
  for (const m of raw.matchAll(/["“]([^"”]{2,40})["”]/g)) {
    entities.push({ text: m[1].trim(), type: 'quote' });
  }
  for (const m of raw.matchAll(/#([a-zA-Z0-9_]{2,30})\b/g)) {
    entities.push({ text: `#${m[1]}`, type: 'tag' });
  }
  // Proper nouns keep their exact spelling — referencing the exact
  // word someone used is what makes a reply feel like it listened.
  for (const m of raw.matchAll(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)?\b/g)) {
    const first = m[0].split(' ')[0].toLowerCase();
    if (SENTENCE_STARTERS.has(first)) continue;
    entities.push({ text: m[0], type: 'name' });
  }
  const niche = detectNiche(normalized);
  if (niche?.keyword && niche.keyword.length > 2) {
    entities.push({ text: niche.keyword, type: 'niche' });
  }
  return normalizeEntities(entities, 8);
}

function detectReferences(normalized) {
  const refs = [];
  const add = (text, kind) => {
    if (!refs.some((r) => r.text === text)) refs.push({ text, kind });
  };
  const t = ` ${normalized} `;
  if (/\bthe other one\b/.test(t)) add('the other one', 'alternative');
  else if (/\bother one\b/.test(t)) add('other one', 'alternative');
  if (/\b(yeah|yep|yes|nah|no)?\s*same( here)?\b/.test(t)
    && normalized.split(/\s+/).length <= 5) add('same', 'agreement');
  if (/\bme too\b/.test(t)) add('me too', 'agreement');
  const shift = normalized.match(/\bwhat about\s+(.+?)[?.!]*$/);
  if (shift) add(`what about ${shift[1].trim()}`, 'shift');
  for (const pronoun of ['that thing', 'that guy', 'that girl', 'those',
    'them', 'him', 'her', 'that', 'this', 'it']) {
    if (new RegExp(`\\b${pronoun}\\b`).test(t)) add(pronoun, 'pronoun');
  }
  return refs;
}

// Addressed bot names from ctx, however the caller spelled them:
// names/botNames/others arrays, a single name/label, or bot/rec.
export function collectNameTokens(opts = {}) {
  const raw = [
    ...arr(opts.names), ...arr(opts.botNames), ...arr(opts.others),
    ...arr(opts.otherBots), opts.botName, opts.label,
    opts.bot?.label, opts.bot?.name, opts.rec?.label, opts.rec?.name
  ];
  const tokens = new Set();
  for (const name of raw) {
    for (const token of tokenize(str(name))) {
      if (token.length >= 2) tokens.add(token);
    }
  }
  return tokens;
}

// Read one message: what it means, what it's about, how it feels.
// opts: { topic, category, names/botNames/others, bot } overrides
// when the caller already knows. Greeting / name-only / one-word /
// function-word messages NEVER get a topic: "hey zo" is a greeting
// to zo, not a take on "hey". Topic comes only from real content
// words actually in the message, with addressed bot names stripped.
export function perceiveMessage(text, opts = {}) {
  const raw = str(text ?? opts.text ?? '');
  const norm = normalizeSlang(raw);
  const analysis = analyzeMessage(raw);
  const sentimentRead = readSentiment(raw);
  const nameTokens = collectNameTokens(opts);
  const rawTokens = tokenize(raw);
  // Elongated greetings ("heyyy") collapse in normalization; check
  // both spellings so they still read as social, not content.
  const socialToken = (t) => SOCIAL_WORDS.has(t)
    || SOCIAL_WORDS.has(t.replace(/([a-z])\1{2,}/g, '$1'))
    || nameTokens.has(t);
  const addressedNames = rawTokens.filter((t) => nameTokens.has(t));
  const contentRaw = rawTokens.filter((t) => t.length >= 2
    && !FUNCTION_WORDS.has(t) && !STOPWORDS.has(t)
    && !nameTokens.has(t) && !isNonTopicWord(t));
  const greetingOnly = rawTokens.length > 0
    && rawTokens.every(socialToken);
  const nameOnly = addressedNames.length > 0
    && rawTokens.every((t) => nameTokens.has(t)
      || GREETING_WORDS.has(t));

  // Meaning first: insult/accusation/identity/rhetorical reads
  // override caller/keyword categories. A caller category only
  // wins when there is no strong comprehension signal.
  const strong = detectIntent(raw, { names: [...nameTokens] });
  let category = str(strong?.category || opts.category
    || analysis.category || 'statement');
  if (greetingOnly && !strong
    && ['statement', 'greeting', 'thanksReply', 'signoff', 'smalltalk']
      .includes(category)) {
    category = rawTokens.some((t) => THANKS_WORDS.has(t))
      ? 'thanksReply'
      : rawTokens.some((t) => SIGNOFF_WORDS.has(t)
        && !GREETING_WORDS.has(t)) ? 'signoff' : 'greeting';
  }
  const intent = INTENT_BY_CATEGORY[category] ?? 'statement';

  // Topic only from real content: never for greeting/name-only/
  // one-word/function messages, never a bot name, never a social
  // word, and a caller-supplied topic must actually be mentioned
  // (dialogue/trend topics are not injected into smalltalk).
  let topic = null;
  // Directed at the bot (insult/compliment/thanks/apology): the
  // insult word itself is not a topic ("i hate you" -> topic hate
  // produced "hate fell off" nonsense).
  const directedAtBot = MEANING_FIRST_CATEGORIES.has(category)
    || SUPPORT_CATEGORIES.has(category)
    || ['reactLaugh', 'reactShock', 'capsReact', 'agree', 'disagree']
      .includes(category)
    || Boolean(strong);
  if (!greetingOnly && !directedAtBot
    && rawTokens.length > 1 && contentRaw.length > 0) {
    topic = cleanTopicPhrase(opts.topic ?? analysis.topic);
    if (topic) {
      const kept = topic.split(' ').filter((w) =>
        !FUNCTION_WORDS.has(w) && !nameTokens.has(w));
      topic = kept.length ? cleanTopicPhrase(kept.join(' ')) : null;
    }
    if (topic && opts.topic
      && !topic.split(' ').some((w) => contentRaw.includes(w)
        || norm.tokens.includes(w))) {
      topic = null; // supplied topic was never mentioned here
    }
  }
  // A one-word topic often lost its other half ("pineapple pizza is
  // elite" -> "pineapple"). Reattach an adjacent content word so
  // replies can name the exact phrase.
  if (topic && !topic.includes(' ') && !opts.topic) {
    const notNoun = new Set([...STOPWORDS, ...FUNCTION_WORDS,
      ...nameTokens, 'is', 'was', 'are', 'were',
      'has', 'had', 'got', 'gets', 'sucks', 'rules', 'wins', 'said',
      'says', 'think', 'thinks', 'looks', 'feels', 'goes', 'went',
      'starts', 'start', 'ends', 'wins', 'loses', 'hits', 'drops',
      'comes', 'runs', 'works', 'plays', 'costs', 'takes', 'makes',
      'ugly', 'worth', 'wet', 'clean', 'good', 'bad', 'elite', 'lie', 'gonna',
      'actually', 'really', 'new']);
    const after = norm.text.match(
      new RegExp(`\\b${topic}\\s+([a-z]{3,})\\b`))?.[1];
    const before = norm.text.match(
      new RegExp(`\\b([a-z]{3,})\\s+${topic}\\b`))?.[1];
    if (after && !notNoun.has(after)) topic = `${topic} ${after}`;
    else if (before && !notNoun.has(before)) topic = `${before} ${topic}`;
  }
  const entities = extractEntities(raw, norm.text).filter((e) => {
    const key = e.text.toLowerCase().replace(/^@/, '');
    return e.type === 'mention' && e.id
      ? true
      : !nameTokens.has(key) && !FUNCTION_WORDS.has(key)
        && !key.split(' ').some((w) => isNonTopicWord(w));
  });
  const keywords = [];
  for (const kw of [...contentTokens(topic ?? ''),
    ...extractKeywords(norm.text, 8)]) {
    if (FUNCTION_WORDS.has(kw) || GENERIC_TOPICS.has(kw)
      || nameTokens.has(kw) || isNonTopicWord(kw)) continue;
    if (!keywords.includes(kw) && kw.length > 2) keywords.push(kw);
    if (keywords.length >= 8) break;
  }
  const stanceRead = detectStance(norm.text);
  const nicheRead = detectNiche(norm.text);
  // Niche only when the message actually mentions it (keyword in
  // the text), never from a bot profile or a category guess.
  const nicheKeyword = !greetingOnly && nicheRead?.keyword
    && norm.text.includes(nicheRead.keyword.toLowerCase())
    ? nicheRead.keyword : null;
  const references = greetingOnly ? [] : detectReferences(norm.text);
  const words = norm.tokens.length;
  const isQuestion = !greetingOnly && (Boolean(analysis.questionType)
    || /\?\s*$/.test(raw.trim())
    || ['question', 'why', 'how', 'factQuestion', 'yesNo'].includes(category));
  const ellipsis = !greetingOnly && words <= 5 && !topic && (
    references.length > 0
    || /^(and|but|so|yeah|yep|nah|same|exactly|fr|real)\b/.test(norm.text));
  const support = intent === 'support'
    || SUPPORT_CATEGORIES.has(category)
    || ['venting', 'sad'].includes(sentimentRead.mood);
  return {
    text: raw,
    normalized: norm.text,
    intent,
    category,
    questionType: greetingOnly ? null
      : analysis.questionType ?? (isQuestion ? 'open' : null),
    topic,
    entities,
    keywords,
    stance: stanceRead.stance,
    stanceScore: stanceRead.score,
    sentiment: {
      mood: sentimentRead.mood,
      energy: round3(sentimentRead.energy),
      caps: Boolean(sentimentRead.caps)
    },
    slang: {
      found: norm.expansions.map((e) => e.from),
      density: words ? round3(norm.expansions.length / words) : 0,
      expansions: norm.expansions
    },
    references,
    ellipsis,
    negated: Boolean(analysis.negated),
    niche: nicheKeyword ? nicheRead.name : null,
    nicheKeyword,
    support,
    isQuestion,
    wordCount: words,
    rawWordCount: rawTokens.length,
    contentWordCount: contentRaw.length,
    greetingOnly,
    nameOnly,
    addressedNames,
    strongIntent: strong?.intent ?? null,
    subject: strong?.subject ?? null,
    topicAllowed: strong ? strong.topicAllowed
      : !MEANING_FIRST_CATEGORIES.has(category),
    signals: strong?.signals ?? []
  };
}

// --- state -------------------------------------------------------------
function pruneMapByAge(map, cap, ageOf) {
  const keys = Object.keys(map);
  if (keys.length <= cap) return;
  keys.sort((a, b) => ageOf(map[a]) - ageOf(map[b]));
  for (const key of keys.slice(0, keys.length - cap)) delete map[key];
}

function sanitizeStat(raw) {
  const n = Number(raw?.n);
  const score = Number(raw?.score);
  return {
    n: Number.isFinite(n) ? clamp(n, 0, 500) : 0,
    score: Number.isFinite(score) ? clamp(score, -500, 500) : 0
  };
}

function sanitizeLearningBucket(raw) {
  const bucket = isObj(raw) ? raw : {};
  const dims = {};
  for (const dim of ['styles', 'categories']) {
    dims[dim] = {};
    if (isObj(bucket[dim])) {
      for (const [key, stat] of Object.entries(bucket[dim]).slice(0, 64)) {
        dims[dim][str(key).slice(0, 48)] = sanitizeStat(stat);
      }
    }
  }
  return {
    ...dims,
    total: Number.isFinite(Number(bucket.total)) ? Number(bucket.total) : 0,
    updatedAt: Number.isFinite(Number(bucket.updatedAt))
      ? Number(bucket.updatedAt) : 0,
    ...(bucket.guildId !== undefined ? { guildId: bucket.guildId } : {}),
    ...(bucket.userId !== undefined ? { userId: bucket.userId } : {}),
    ...(bucket.channelId !== undefined ? { channelId: bucket.channelId } : {})
  };
}

function sanitizeThread(raw, key) {
  const t = isObj(raw) ? raw : {};
  return {
    key,
    guildId: t.guildId ?? null,
    channelId: t.channelId ?? null,
    userId: t.userId ?? null,
    botId: t.botId ?? null,
    topic: cleanTopicPhrase(t.topic),
    entities: normalizeEntities(t.entities, MAX_DIALOGUE_ENTITIES),
    openQuestions: arr(t.openQuestions).filter(isObj)
      .slice(-MAX_OPEN_QUESTIONS)
      .map((q) => ({
        text: str(q.text).slice(0, 200), at: nowOf(q.at),
        by: q.by ?? null
      })),
    points: arr(t.points).filter(isObj).slice(-MAX_POINTS)
      .map((p) => ({
        text: str(p.text).slice(0, 200),
        stance: ['for', 'against', 'neutral'].includes(p.stance)
          ? p.stance : 'neutral',
        topic: cleanTopicPhrase(p.topic),
        by: p.by ?? null, at: nowOf(p.at)
      })),
    participants: arr(t.participants).map(str).filter(Boolean).slice(0, 16),
    lastSpeaker: t.lastSpeaker ?? null,
    turns: Number.isFinite(Number(t.turns)) ? Number(t.turns) : 0,
    createdAt: nowOf(t.createdAt),
    updatedAt: nowOf(t.updatedAt)
  };
}

function sanitizeLoop(raw) {
  if (!isObj(raw)) return null;
  const type = OPEN_LOOP_TYPES.has(raw.type) ? raw.type : 'topic';
  const createdAt = nowOf(raw.createdAt);
  return {
    id: str(raw.id || `loop_${hashSeed(`${raw.channelId}:${raw.topic}:${createdAt}`).toString(36)}`),
    guildId: raw.guildId ?? null,
    channelId: raw.channelId ?? null,
    type,
    topic: cleanTopicPhrase(raw.topic) ?? (str(raw.topic).slice(0, 80) || null),
    summary: str(raw.summary).slice(0, 240),
    participants: arr(raw.participants).map(str).filter(Boolean).slice(0, 16),
    botId: raw.botId ?? null,
    status: ['open', 'closed', 'expired'].includes(raw.status)
      ? raw.status : 'open',
    createdAt,
    updatedAt: nowOf(raw.updatedAt ?? createdAt),
    dueAt: Number.isFinite(Number(raw.dueAt))
      ? Number(raw.dueAt) : createdAt + LOOP_DUE_MS[type],
    expiresAt: Number.isFinite(Number(raw.expiresAt))
      ? Number(raw.expiresAt) : createdAt + LOOP_DEFAULT_TTL_MS,
    resumeCount: raw.resumeCount !== null && raw.resumeCount !== undefined
      && Number.isFinite(Number(raw.resumeCount))
      ? Number(raw.resumeCount) : 0,
    lastResumedAt: raw.lastResumedAt !== null
      && raw.lastResumedAt !== undefined
      && Number.isFinite(Number(raw.lastResumedAt))
      ? Number(raw.lastResumedAt) : null,
    closedAt: raw.closedAt !== null && raw.closedAt !== undefined
      && Number.isFinite(Number(raw.closedAt))
      ? Number(raw.closedAt) : null
  };
}

// Repair/create state.engine in place. Safe on fresh and corrupt
// state; unknown extra fields on state.engine are preserved. The
// deep sanitize runs once per state object (WeakMap fast path after
// that) so per-message calls stay cheap with a full state; a
// replaced state.engine object re-triggers the full repair.
const ensuredEngines = new WeakMap();
export function ensureEngineState(state) {
  const s = isObj(state) ? state : {};
  if (!isObj(s.engine)) s.engine = {};
  const engine = s.engine;
  if (isObj(state) && ensuredEngines.get(state) === engine
    && isObj(engine.dialogue?.threads) && isObj(engine.learning)
    && Array.isArray(engine.openLoops)) {
    return engine;
  }
  engine.version = 1;
  engine.seq = Number.isFinite(Number(engine.seq)) ? Number(engine.seq) : 0;

  if (!isObj(engine.dialogue)) engine.dialogue = {};
  if (!isObj(engine.dialogue.threads)) engine.dialogue.threads = {};
  for (const [key, thread] of Object.entries(engine.dialogue.threads)) {
    engine.dialogue.threads[key] = sanitizeThread(thread, key);
  }
  pruneMapByAge(engine.dialogue.threads, MAX_THREADS,
    (t) => t.updatedAt ?? 0);

  if (!isObj(engine.learning)) engine.learning = {};
  for (const [bucket, cap] of [['channels', MAX_LEARNING_CHANNELS],
    ['personalities', MAX_LEARNING_PERSONALITIES],
    ['people', MAX_LEARNING_PEOPLE]]) {
    if (!isObj(engine.learning[bucket])) engine.learning[bucket] = {};
    for (const [key, entry] of Object.entries(engine.learning[bucket])) {
      engine.learning[bucket][key] = sanitizeLearningBucket(entry);
    }
    pruneMapByAge(engine.learning[bucket], cap, (e) => e.updatedAt ?? 0);
  }

  engine.openLoops = arr(engine.openLoops)
    .map(sanitizeLoop).filter(Boolean)
    .sort((a, b) => a.updatedAt - b.updatedAt)
    .slice(-MAX_OPEN_LOOPS);
  if (isObj(state)) ensuredEngines.set(state, engine);
  return engine;
}

// --- reference resolution ----------------------------------------------
// Accepts a dialogue thread, a context message array, or a bag
// { dialogue, context/recentLines/messages, topic, entities }.
function knownFrom(dialogueOrContext) {
  const topics = []; // most relevant first
  const entities = [];
  const pushTopic = (t) => {
    const topic = cleanTopicPhrase(t);
    if (topic && !topics.includes(topic)) topics.push(topic);
  };
  const pushEntities = (list) => {
    for (const e of normalizeEntities(list, 12)) {
      if (!entities.some((x) => x.text.toLowerCase() === e.text.toLowerCase())) {
        entities.push(e);
      }
    }
  };
  let dialogue = null;
  let messages = [];
  if (Array.isArray(dialogueOrContext)) {
    messages = dialogueOrContext;
  } else if (isObj(dialogueOrContext)) {
    dialogue = isObj(dialogueOrContext.dialogue)
      ? dialogueOrContext.dialogue
      : (dialogueOrContext.topic !== undefined
        || dialogueOrContext.entities !== undefined
        || dialogueOrContext.points !== undefined
        ? dialogueOrContext : null);
    messages = arr(dialogueOrContext.context
      ?? dialogueOrContext.recentLines
      ?? dialogueOrContext.messages);
    pushTopic(dialogueOrContext.topic);
    pushEntities(dialogueOrContext.entities);
  }
  if (dialogue) {
    pushTopic(dialogue.topic);
    pushEntities(dialogue.entities);
    for (const point of [...arr(dialogue.points)].reverse()) {
      pushTopic(point?.topic ?? perceiveMessage(point?.text ?? '').topic);
    }
  }
  // Human messages first (resolve to what people said, not bot
  // filler), then bot messages as a fallback.
  const texts = messages.map((m) => (typeof m === 'string'
    ? { text: m, bot: false } : m)).filter((m) => m?.text);
  for (const pass of [false, true]) {
    for (const m of [...texts].reverse()) {
      if (Boolean(m.bot) !== pass) continue;
      pushTopic(perceiveMessage(m.text).topic);
      pushEntities(extractEntities(str(m.text), normalizeSlang(m.text).text));
    }
  }
  return { topics, entities, dialogue };
}

// "it / that / the other one / yeah same / what about X" -> the
// thing they actually mean, using dialogue/context topics+entities.
// Returns a perception-like copy with resolvedTopic,
// resolvedEntities and referenceText; topic/entities are filled in
// from the resolution when the message itself didn't name them.
export function resolveReferences(perception, dialogueOrContext = {}) {
  const p = isObj(perception) ? perception : perceiveMessage(str(perception ?? ''));
  // Greetings / thanks / signoffs / name-only summons / smalltalk
  // never inherit a dialogue topic. "hey zo" after a pizza debate
  // is still just a greeting.
  const social = p.greetingOnly || p.nameOnly
    || ['greeting', 'thanks', 'signoff'].includes(p.intent)
    || (p.intent === 'smalltalk'
      && !arr(p.references).some((r) => r.kind === 'shift'));
  if (social) {
    return {
      ...p, topic: null, originalTopic: null, resolvedTopic: null,
      resolvedEntities: [], referenceText: null
    };
  }
  const known = knownFrom(dialogueOrContext);
  const refs = arr(p.references);
  const shift = refs.find((r) => r.kind === 'shift');
  const alternative = refs.find((r) => r.kind === 'alternative');
  const agreement = refs.find((r) => r.kind === 'agreement');
  const pronoun = refs.find((r) => r.kind === 'pronoun');

  let resolvedTopic = cleanTopicPhrase(p.topic);
  let resolvedEntities = normalizeEntities(p.entities, 8);

  if (shift) {
    const target = shift.text.replace(/^what about\s+/i, '');
    resolvedTopic = cleanTopicPhrase(target) ?? resolvedTopic;
    const targetEntities = extractEntities(target, normalizeSlang(target).text);
    if (targetEntities.length) resolvedEntities = targetEntities;
  } else if (alternative) {
    // "the other one": the known thing that ISN'T the current topic.
    // The current subject is the freshest known topic unless the
    // message itself named one of the known topics.
    const current = resolvedTopic && known.topics.includes(resolvedTopic)
      ? resolvedTopic : known.topics[0] ?? resolvedTopic;
    const otherTopic = known.topics.find((t) => t !== current) ?? null;
    const otherEntity = known.entities.find(
      (e) => e.text.toLowerCase() !== str(current).toLowerCase())
      ?? null;
    resolvedTopic = otherTopic ?? cleanTopicPhrase(otherEntity?.text)
      ?? resolvedTopic;
    if (otherEntity) resolvedEntities = [otherEntity];
  } else if ((agreement || pronoun || p.ellipsis) && !resolvedTopic) {
    resolvedTopic = known.topics[0]
      ?? cleanTopicPhrase(known.entities[0]?.text) ?? null;
    if (!resolvedEntities.length && known.entities.length) {
      resolvedEntities = [known.entities[0]];
    }
  }
  if (!resolvedEntities.length && resolvedTopic) {
    resolvedEntities = [{ text: resolvedTopic, type: 'topic' }];
  }
  const referenceText = resolvedTopic
    ?? entityText(resolvedEntities[0]) ?? null;
  return {
    ...p,
    originalTopic: cleanTopicPhrase(p.topic),
    topic: resolvedTopic ?? cleanTopicPhrase(p.topic),
    entities: normalizeEntities(
      [...arr(p.entities), ...resolvedEntities], 8),
    resolvedTopic,
    resolvedEntities,
    referenceText
  };
}

// --- dialogue state ------------------------------------------------------
const threadKey = ({ guildId, channelId, userId } = {}) =>
  `${guildId ?? 'dm'}:${channelId ?? 'unknown'}:${userId ?? 'channel'}`;

function lookupThread(state, { guildId, channelId, userId } = {}) {
  if (!isObj(state)) return null;
  const threads = ensureEngineState(state).dialogue.threads;
  const exact = threads[threadKey({ guildId, channelId, userId })];
  if (exact) return exact;
  // Fall back to the freshest thread in this channel so topic
  // continuity survives a new speaker joining mid-conversation.
  let best = null;
  for (const thread of Object.values(threads)) {
    if (str(thread.channelId) !== str(channelId)) continue;
    if (guildId && str(thread.guildId) !== str(guildId)) continue;
    if (!best || thread.updatedAt > best.updatedAt) best = thread;
  }
  return best;
}

// Persist one turn into the bounded dialogue thread for this
// guild/channel/user. Tracks topic, entities, open questions,
// stance points, last speaker and turn count.
export function updateDialogueState(state, opts = {}) {
  const engine = ensureEngineState(state);
  const {
    guildId = null, channelId = null, userId = null, botId = null,
    speaker = null, text = '', perception = null
  } = opts;
  const now = nowOf(opts.now);
  const p = isObj(perception) ? perception : perceiveMessage(text);
  const key = threadKey({ guildId, channelId, userId });
  const existingThread = engine.dialogue.threads[key];
  const thread = existingThread
    && Array.isArray(existingThread.openQuestions)
    && Array.isArray(existingThread.points)
    && Array.isArray(existingThread.entities)
    ? existingThread
    : sanitizeThread(existingThread
      ?? { guildId, channelId, userId, createdAt: now }, key);
  thread.guildId = guildId ?? thread.guildId;
  thread.channelId = channelId ?? thread.channelId;
  thread.userId = userId ?? thread.userId;
  if (botId) thread.botId = botId;

  const topic = cleanTopicPhrase(p.resolvedTopic ?? p.topic);
  if (topic) thread.topic = topic;
  thread.entities = normalizeEntities(
    [...thread.entities, ...arr(p.entities)], MAX_DIALOGUE_ENTITIES)
    .slice(-MAX_DIALOGUE_ENTITIES);

  const who = speaker ?? userId ?? botId ?? 'someone';
  if (p.isQuestion && str(text || p.text).trim()) {
    thread.openQuestions.push({
      text: str(text || p.text).slice(0, 200), at: now, by: who
    });
    thread.openQuestions = thread.openQuestions.slice(-MAX_OPEN_QUESTIONS);
  } else if (thread.openQuestions.length
    && str(thread.openQuestions[0].by) !== str(who)) {
    thread.openQuestions.shift(); // someone else spoke: answered/moved on
  }

  if ((p.stance && p.stance !== 'neutral')
    || ['opinion', 'disagree', 'agree'].includes(p.intent)) {
    thread.points.push({
      text: str(text || p.text).slice(0, 200),
      stance: p.stance ?? 'neutral',
      topic: topic ?? thread.topic,
      by: who, at: now
    });
    thread.points = thread.points.slice(-MAX_POINTS);
  }

  if (userId && !thread.participants.includes(str(userId))) {
    thread.participants.push(str(userId));
    thread.participants = thread.participants.slice(-16);
  }
  thread.lastSpeaker = who;
  thread.turns += 1;
  thread.updatedAt = now;
  // Refresh insertion order, then enforce the cap oldest-first.
  delete engine.dialogue.threads[key];
  engine.dialogue.threads[key] = thread;
  pruneMapByAge(engine.dialogue.threads, MAX_THREADS, (t) => t.updatedAt);
  return thread;
}

// --- shared ctx resolution ---------------------------------------------
function recentLineTexts(ctx) {
  const raw = ctx.recentLines ?? ctx.context ?? ctx.messages ?? [];
  return arr(raw).map((m) => (typeof m === 'string' ? m : str(m?.text)))
    .filter(Boolean).slice(-30);
}

function resolveCtx(ctx = {}) {
  const profile = resolveProfile(ctx);
  const rawText = str(ctx.text ?? ctx.message ?? ctx.perception?.text ?? '');
  const nameTokens = collectNameTokens(ctx);
  const names = [...nameTokens];
  // Re-perceive with the bot names in hand even when the caller
  // passed a perception: a stale perception may carry topic "hey"
  // for "hey zo", and that hallucination must not survive. A prior
  // resolved topic is kept only for real reference/ellipsis turns.
  let perception;
  if (rawText) {
    perception = perceiveMessage(rawText, { names });
    const prior = isObj(ctx.perception) ? ctx.perception : null;
    if (prior?.resolvedTopic && !perception.greetingOnly
      && (perception.ellipsis || perception.references.length)) {
      perception = {
        ...perception,
        resolvedTopic: cleanTopicPhrase(prior.resolvedTopic),
        referenceText: prior.referenceText ?? prior.resolvedTopic
      };
    }
  } else if (isObj(ctx.perception)) {
    perception = { ...ctx.perception };
    if (perception.greetingOnly
      || ['greeting', 'thanks', 'signoff'].includes(perception.intent)) {
      perception.topic = null;
      perception.resolvedTopic = null;
    } else {
      perception.topic = cleanTopicPhrase(perception.topic);
    }
  } else {
    perception = perceiveMessage(rawText, { names });
  }
  const guildId = ctx.guildId ?? ctx.guild?.id ?? null;
  const channelId = ctx.channelId ?? ctx.channel?.id ?? null;
  const userId = ctx.userId ?? ctx.user?.id ?? ctx.authorId ?? null;
  const botId = ctx.botId ?? ctx.bot?.id ?? null;
  const dialogue = isObj(ctx.dialogue) ? ctx.dialogue
    : (ctx.state ? lookupThread(ctx.state, { guildId, channelId, userId }) : null);
  if (!perception.resolvedTopic && !perception.referenceText) {
    perception = resolveReferences(perception, {
      dialogue,
      context: ctx.context ?? ctx.recentLines ?? [],
      topic: ctx.topic ?? null,
      entities: ctx.entities ?? []
    });
  }
  const inputWords = perception.rawWordCount
    ?? wordCountOf(rawText) ?? perception.wordCount ?? 0;
  // Topic lock: greetings/thanks/signoffs/name-only/one-word and
  // topic-less smalltalk get NO topic from dialogue, ctx, trends or
  // niches. Otherwise the message's own topic wins; a dialogue/ctx
  // topic only fills in for ellipsis/reference/agree/question turns
  // that actually point back at it.
  const topicLocked = Boolean(perception.greetingOnly
    || perception.nameOnly
    || perception.topicAllowed === false
    || MEANING_FIRST_CATEGORIES.has(perception.category)
    || ['greeting', 'thanks', 'signoff'].includes(perception.intent)
    || inputWords <= 1
    || (perception.intent === 'smalltalk' && !perception.topic));
  const continuityTurn = Boolean(perception.ellipsis
    || perception.references?.length
    || ['agree', 'disagree', 'question'].includes(perception.intent));
  let topic = null;
  if (!topicLocked) {
    topic = cleanTopicPhrase(perception.resolvedTopic ?? perception.topic)
      ?? (continuityTurn
        ? cleanTopicPhrase(ctx.topic) ?? cleanTopicPhrase(dialogue?.topic)
        : null);
    if (topic && topic.split(' ').every((w) =>
      FUNCTION_WORDS.has(w) || nameTokens.has(w))) topic = null;
  }
  const entities = normalizeEntities(
    [...arr(perception.entities), ...arr(ctx.entities)], 8)
    .filter((e) => {
      const key = e.text.toLowerCase().replace(/^@/, '');
      return !nameTokens.has(key) && !FUNCTION_WORDS.has(key);
    });
  const opinionStance = typeof ctx.opinion === 'string' ? ctx.opinion
    : str(ctx.opinion?.stance ?? '');
  const ownerTrends = arr(ctx.ownerTrends ?? ctx.trends
    ?? ctx.state?.trends ?? [])
    .map((t) => (typeof t === 'string' ? t : str(t?.text ?? t?.name ?? t?.topic)))
    .filter(Boolean);
  const approvedSlang = arr(ctx.approvedSlang
    ?? ctx.state?.slang?.approved ?? [])
    .map((s) => (typeof s === 'string' ? s : str(s?.phrase ?? s?.text)) )
    .map((s) => s.trim().toLowerCase()).filter(Boolean);
  return {
    ctx, profile, perception, dialogue, topic, entities,
    guildId, channelId, userId, botId, names, nameTokens,
    inputWords, topicLocked,
    archetype: profile.archetype,
    rng: typeof ctx.rng === 'function' ? ctx.rng : Math.random,
    vibe: ['chill', 'normal', 'chaotic'].includes(ctx.vibe)
      ? ctx.vibe : 'normal',
    mood: typeof ctx.mood === 'string' ? ctx.mood
      : str(ctx.mood?.mood ?? ctx.mood?.label ?? ''),
    opinionStance: ['for', 'against', 'neutral'].includes(opinionStance)
      ? opinionStance : null,
    ownerTrends, approvedSlang,
    name: str(ctx.speakerName ?? ctx.name ?? ctx.speaker ?? '')
      .replace(/[<@#>\n]/g, '').trim().slice(0, 32) || null,
    recentLines: recentLineTexts(ctx),
    support: Boolean(perception.support)
  };
}

// --- TF-IDF-ish retrieval over LINE_BANKS ------------------------------
let bankIndex = null;
function buildBankIndex() {
  if (bankIndex) return bankIndex;
  const docs = [];
  for (const [category, lines] of Object.entries(LINE_BANKS)) {
    for (const line of arr(lines)) {
      docs.push({
        text: str(line), category, source: 'retrieval',
        tokens: new Set(contentTokens(line))
      });
    }
  }
  for (const line of arr(LINE_TOPIC_CORES)) {
    docs.push({
      text: str(line), category: 'opinion', source: 'topic-core',
      tokens: new Set(contentTokens(line))
    });
  }
  const df = new Map();
  for (const doc of docs) {
    for (const token of doc.tokens) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const idf = new Map();
  for (const [token, count] of df) {
    idf.set(token, Math.log(1 + docs.length / count));
  }
  bankIndex = { docs, idf };
  return bankIndex;
}

const RELATED_CATEGORIES = {
  greeting: ['greeting', 'smalltalk', 'howAreYou'],
  howAreYou: ['howAreYou', 'smalltalk'],
  smalltalk: ['smalltalk', 'statement', 'bored'],
  opinion: ['opinion', 'takes', 'agree', 'disagree'],
  question: ['question', 'opinion', 'idk'],
  why: ['why', 'question', 'idk'],
  how: ['how', 'advice', 'question'],
  factQuestion: ['factQuestion', 'idk', 'question'],
  yesNo: ['yes', 'no', 'opinion'],
  statement: ['statement', 'takes', 'agree', 'disagree'],
  agree: ['agree', 'statement'],
  disagree: ['disagree', 'takes', 'statement'],
  likeReact: ['likeReact', 'agree', 'opinion'],
  dislikeReact: ['dislikeReact', 'disagree', 'opinion'],
  gaming: ['gaming', 'banterReply', 'hype'],
  food: ['food', 'statement'],
  money: ['money', 'statement'],
  schoolWork: ['schoolWork', 'statement'],
  lateNight: ['lateNight', 'statement'],
  bored: ['bored', 'deadChat', 'smalltalk'],
  venting: ['venting', 'reactSad'],
  reactSad: ['reactSad', 'venting', 'encouragement'],
  encouragement: ['encouragement', 'reactSad'],
  apologyReply: ['apologyReply', 'reactSad'],
  reactAngry: ['reactAngry', 'statement', 'disagree'],
  reactLaugh: ['reactLaugh', 'statement'],
  reactShock: ['reactShock', 'statement'],
  hype: ['hype', 'bragging', 'statement'],
  bragging: ['bragging', 'hype'],
  storyReact: ['storyReact', 'statement'],
  advice: ['advice', 'opinion'],
  insultReply: ['insultReply', 'banterReply', 'roast'],
  complimentReply: ['complimentReply', 'statement'],
  thanksReply: ['thanksReply'],
  signoff: ['signoff'],
  confusion: ['confusion', 'question'],
  request: ['request', 'statement'],
  idk: ['idk', 'statement'],
  takes: ['takes', 'opinion', 'disagree'],
  identityQuestion: ['identityQuestion'],
  accusationReply: ['accusationReply'],
  rhetoricalReply: ['rhetoricalReply', 'reactShock'],
  botQuestion: ['botQuestion', 'question']
};

const styleForCategory = (category) => {
  if (SUPPORT_CATEGORIES.has(category)) return 'support';
  if (MEAN_CATEGORIES.has(category)) return 'roast';
  if (category === 'questionBack') return 'question';
  if (['opinion', 'takes'].includes(category)) return 'take';
  if (category === 'agree') return 'agree';
  if (category === 'disagree') return 'disagree';
  if (category === 'greeting') return 'greeting';
  return 'reaction';
};

function meanTierAllowed(category, profile, vibe) {
  if (category.endsWith('Brutal')) {
    return profile.mean >= 0.55 && profile.profanity >= 0.3
      && vibe !== 'chill';
  }
  if (category.endsWith('Mean')) return profile.mean >= 0.35;
  return true;
}

function retrieveCandidates(r, limit = 7) {
  const { docs, idf } = buildBankIndex();
  const { perception, profile, vibe, support, topic, name } = r;
  // Social messages only ever pull social lines, short. A greeting
  // gets a greeting back, not a take, not a question-back.
  const socialCategory = {
    greeting: ['greeting'], thanksReply: ['thanksReply'],
    signoff: ['signoff'], howAreYou: ['howAreYou']
  }[perception.category];
  const wordCap = perception.intent === 'greeting' ? 4
    : ['thanks', 'signoff'].includes(perception.intent) ? 5
    : r.inputWords <= 1 ? 6
    : r.inputWords <= 2 ? 7 : Infinity;
  let allowed;
  if (support) {
    allowed = new Set(['venting', 'reactSad', 'encouragement']);
    if (perception.category === 'apologyReply') allowed.add('apologyReply');
  } else if (socialCategory) {
    allowed = new Set(socialCategory);
  } else if (perception.intent === 'smalltalk' && !topic) {
    allowed = new Set(['smalltalk', 'howAreYou', 'bored']);
  } else {
    allowed = new Set(RELATED_CATEGORIES[perception.category]
      ?? [perception.category, 'statement']);
    if (r.inputWords >= 3
      && !['signoff', 'thanksReply', 'howAreYou', 'greeting']
        .includes(perception.category)) {
      allowed.add('questionBack');
    }
    // Meaner tiers only for bots whose personality can carry them.
    if (['insultReply', 'banterReply', 'roast'].some((c) => allowed.has(c))) {
      for (const c of ['roastMean', 'insultMean', 'banterMean',
        'roastBrutal', 'insultBrutal', 'banterBrutal']) allowed.add(c);
    }
  }
  const query = new Set([
    ...arr(perception.keywords),
    ...contentTokens(topic ?? ''),
    ...r.entities.flatMap((e) => contentTokens(e.text)),
    ...contentTokens(perception.normalized ?? '')
  ].filter((t) => !FUNCTION_WORDS.has(t) && !r.nameTokens.has(t)
      && !isNonTopicWord(t)));
  const scored = [];
  for (const doc of docs) {
    if (!allowed.has(doc.category)) continue;
    if (doc.source === 'topic-core' && (!topic || support)) continue;
    if (doc.text.includes('{name}') && !name) continue;
    if (doc.text.includes('{topic}') && !topic) continue;
    if (!meanTierAllowed(doc.category, profile, vibe)) continue;
    if (profile.profanity < 0.15 && containsProfanity(doc.text)) continue;
    let overlap = 0;
    for (const token of query) {
      if (doc.tokens.has(token)) overlap += idf.get(token) ?? 1;
    }
    const relevance = overlap / (1 + Math.log(1 + doc.tokens.size));
    const categoryBonus = doc.category === perception.category ? 0.9
      : doc.category === 'questionBack' ? 0.15 : 0.4;
    const vibeBonus = vibe === 'chaotic' && MEAN_CATEGORIES.has(doc.category)
      ? 0.25 : vibe === 'chill' && MEAN_CATEGORIES.has(doc.category)
        ? -0.3 : 0;
    scored.push({ doc, score: relevance + categoryBonus + vibeBonus });
  }
  scored.sort((a, b) => b.score - a.score
    || a.doc.text.localeCompare(b.doc.text));
  const chosen = [];
  const perCategory = new Map();
  for (const { doc } of scored) {
    if (chosen.length >= limit) break;
    if ((perCategory.get(doc.category) ?? 0) >= 3) continue;
    const filled = cleanLine(doc.text
      .replaceAll('{topic}', topic ?? 'that')
      .replaceAll('{name}', doc.category === 'identityQuestion'
        ? ([...r.nameTokens][0] ?? 'me') : (name ?? 'bro')));
    if (!filled || wordCountOf(filled) > wordCap) continue;
    if (!isCleanLine(filled)) continue;
    if (chosen.some((c) => jaccard(tokenSet(c.text), tokenSet(filled)) > 0.8)) {
      continue;
    }
    perCategory.set(doc.category, (perCategory.get(doc.category) ?? 0) + 1);
    chosen.push({
      text: filled, style: styleForCategory(doc.category),
      category: doc.category, source: doc.source, parts: [filled]
    });
  }
  return chosen;
}

// --- template banks (short, varied, human) -----------------------------
// 1-6 words, lowercase, slang sparse. No formulaic take scaffolding
// ("holds up / is solid / situation right now / discourse / arc"):
// those patterns are gated in isCleanLine so retrieval lines that
// still carry them never reach ranking either.
const REACTIONS = {
  agree: ['real', 'yeah', 'exactly', 'nah you right'],
  disagree: ['nah', 'not really', 'i dont know about that'],
  shock: ['wait what', 'nah', 'you serious', 'no way'],
  laugh: ['im crying', 'nah thats funny', 'stop'],
  angry: ['who', 'thats messed up', 'id be mad too'],
  neutral: ['ok', 'wait', 'damn', 'oh', 'right', 'hmm']
};
const GREETINGS = {
  dry: ['yo', 'hey', 'mm hey'],
  'quiet-observer': ['yo', 'hey', 'mm'],
  hyper: ['yoo', 'yo whats good', 'hey hey'],
  'mean-girl': ['hey', 'oh hey', 'whats up'],
  'wholesome-real': ['hey, you good', 'hi, how are you', 'hey'],
  chill: ['yo', 'whats good', 'hey'],
  default: ['yo', 'hey', 'whats good', 'yo whats up']
};
const SUMMONS = ['yeah?', 'yo', 'whats up', 'im here'];
const THANKS_LINES = ['anytime', 'i got you', 'of course', 'yeah anytime',
  'no problem'];
const SIGNOFF_LINES = ['later', 'bye', 'see you', 'aight later', 'peace'];
// Directed at the bot: clap back short, never neutral "hmm".
// Mean tiers scale with personality/vibe in the branch below.
const INSULT_LINES = {
  soft: ['make me', 'nah', 'and?', 'ok hater', 'u done?', 'bold from u', 'cry about it', 'thats all u got'],
  normal: ['you done?', 'thats all you got', 'bold from you',
    'you typed that and hit send', 'cool story', 'say it again slower',
    'im devastated. anyway', 'you want a reaction or'],
  brutal: ['you talk a lot for someone losing to bots',
    'that insult took effort and still missed',
    'nobody asked, you volunteered that', 'weak. try again']
};
const COMPLIMENT_LINES = ['i know', 'thanks', 'appreciate it',
  'obviously', 'took you long enough', 'yeah', 'finally someone said it'];
const SMALLTALK_LINES = {
  howAreYou: ['im good, you', 'good, you', 'im straight, you', 'alive, you'],
  bored: ['same', 'chat is dead', 'im bored too', 'somebody say something'],
  smalltalk: ['nothing much, you', 'chillin, you', 'same old, you',
    'just here, you']
};
const TAKES_FOR = [
  '{topic} is good', 'i like {topic}', '{topic} works',
  'nah {topic} is fine', '{topic} is actually good'
];
const TAKES_AGAINST = [
  '{topic} is not it', 'i dont like {topic}', '{topic} is overrated',
  'nah {topic} fell off'
];
const TAKES_NEUTRAL = [
  '{topic} has its moments', 'depends on the day with {topic}', '{topic} is fine sometimes',
  'i dont know, {topic} is fine'
];
const SUPPORT_LINES = [
  'damn, you good?', 'thats rough, what happened',
  'im here, talk or dont', 'thats messed up, you straight?',
  'im listening', 'that sounds like a lot'
];
const ARCHETYPE_TAKES = {
  dry: ['{topic}. sure', 'noted', '{topic}, ok', 'sure'],
  'quiet-observer': ['mm', '{topic}. anyway', 'saw that coming'],
  'mean-girl': ['{topic}? be serious', 'thats embarrassing', 'oh. ok'],
  instigator: ['say it again', 'you sure about that', '{topic}? really'],
  hyper: ['wait {topic}?', 'nah thats crazy', '{topic}??'],
  chill: ['we good', 'im not mad at it', 'its alright'],
  'wholesome-real': ['you good tho', 'ok but how are you',
    '{topic} aside, you eaten'],
  'gym-bro': ['light work', 'protein first', 'we move'],
  'anime-nerd': ['the manga was better', 'sub or dub tho',
    '{topic} is fine i guess'],
  'degenerate-gamer': ['queue it', 'one more game', '{topic} is cooked'],
  ovo: ['6ix side', 'more life', '{topic} caption worthy'],
  cuffem: ['chat clip that', '{topic}?? nah ur tweaking', 'W mans']
};
const FOLLOWUPS = {
  deadpan: ['and?', 'why that one', 'since when'],
  reactor: ['who put you on that', 'you actually like it?', 'since when'],
  instigator: ['you sure?', 'say it again', 'rate it, honest'],
  hype: ['wait since when', 'who put you on', 'you actually like it?']
};
const ENTITY_LINES = [
  'wait, {entity}?', '{entity} again', 'nah {entity}', '{entity}? ok'
];
const MEAN_TAKES = [
  '{topic} defenders are loud', 'loud for no reason',
  'imagine saying that out loud', 'your opinion expired',
  'brave take from you'
];


// A niche candidate only when the message mentions the niche, and
// only a line that actually touches what was said. A random pack
// take ("fries are a food group" under a pizza message) is a topic
// hallucination with extra steps.
function addNicheCandidate(r, add, maxWords = 8) {
  const { perception, topic, rng } = r;
  if (!perception.niche || !perception.nicheKeyword) return;
  // Direct questions to the bot get answers, not niche filler.
  if (perception.topicAllowed === false
    || MEANING_FIRST_CATEGORIES.has(perception.category)) return;
  const ENGAGE = new Set(['opinion', 'statement', 'gaming', 'food',
    'money', 'schoolWork', 'bored', 'takes', 'agree', 'disagree',
    'likeReact', 'dislikeReact', 'question', 'yesNo', 'why', 'how',
    'storyReact', 'bragging', 'hype']);
  if (!ENGAGE.has(perception.category)) return;
  // Real engagement: a knowledge take from the pack + a follow-up
  // question, so the bot joins the topic instead of deflecting
  // with "ok ranked". Favorite-niche bots lean in harder (ranking).
  const bot = r.ctx.bot ?? { id: r.botId };
  const takeLine = nicheLine(bot, perception.niche, { rng, kind: 'takes' });
  if (takeLine && wordCountOf(takeLine) <= maxWords + 4) {
    add({
      text: takeLine, style: 'take', category: perception.category,
      source: 'niche'
    });
  }
  if (!perception.isQuestion) {
    const qLine = nicheLine(bot, perception.niche,
      { rng, kind: 'questions' });
    if (qLine && wordCountOf(qLine) <= maxWords) {
      add({
        text: qLine, style: 'question', category: 'questionBack',
        source: 'niche'
      });
    }
  }
}

// Generate candidate replies from every source. ctx may include
// bot/profile/personality, text/perception, dialogue, context/
// recentLines, topic, opinion, mood, vibe, ownerTrends, names,
// approvedSlang, state, channelId, rng. Support/venting contexts
// return support-only candidates. Greetings return greeting-only
// candidates (<=4 words); smalltalk/one-word messages stay short
// and never inherit a dialogue/trend/niche topic.
export function generateCandidates(ctx = {}) {
  const r = resolveCtx(ctx);
  const { profile, perception, topic, rng, support } = r;
  const candidates = [];
  const seen = new Set();
  const add = (candidate) => {
    const parts = arr(candidate?.parts).map(cleanLine).filter(Boolean);
    const text = cleanLine(candidate?.text)
      || (parts.length ? parts.join(' ') : '');
    if (!text || !isCleanLine(text)) return;
    if (parts.some((part) => !isCleanLine(part))) return;
    if (support && (candidate.style === 'roast'
      || MEAN_CATEGORIES.has(candidate.category)
      || candidate.style === 'disagree')) return;
    const key = text.toLowerCase();
    if (seen.has(key) || candidates.length >= MAX_CANDIDATES) return;
    seen.add(key);
    candidates.push({
      text,
      style: str(candidate.style || 'reaction'),
      category: str(candidate.category || perception.category),
      source: str(candidate.source || 'template'),
      parts: parts.length ? parts : [text],
      ...(candidate.archetype ? { archetype: candidate.archetype } : {})
    });
  };
  const fillTopic = (template) => template
    .replaceAll('{topic}', topic ?? 'that')
    .replaceAll('{name}', r.name ?? 'bro');

  const MEANING_BANKS = {
    identityQuestion: [
      `im ${[...r.nameTokens][0] ?? 'me'}`,
      `the fuck u mean who is ${[...r.nameTokens][0] ?? 'me'}`,
      'yeah im a bot, and', 'im literally right here',
      'a bot with better takes than u', 'me. who are u',
      'software. unfortunately for u'
    ],
    accusationReply: [
      'nah thats not what happened', 'how', 'thats a reach',
      'u just making stuff up now', 'no??', 'prove it',
      'thats not even true', 'ok detective', 'wild accusation',
      'based on what', 'thats cap and u know it'
    ],
    rhetoricalReply: [
      'what', 'u heard me', 'say it again', 'exactly',
      'i said what i said', 'u good?', 'right??', 'and?',
      'dont act surprised', 'yeah and'
    ],
    botQuestion: [
      'yeah', 'nah', 'sometimes', 'depends', 'i can, yeah',
      'not really', 'only when i feel like it', 'try me', 'probably',
      'im talking rn aint i', 'say less, what u want'
    ],
    appearanceReply: perception.subject
      && perception.subject !== 'self'
      ? [`nah ${perception.subject} straight`,
        `leave ${perception.subject} alone lol`,
        `${perception.subject} look fine to me idk`,
        `nah dont do ${perception.subject} like that`]
      : ['nah u straight', 'u look fine, relax', 'nah not ugly',
        'u good bro', 'stop fishing, u fine'],
    religionIdentity: [
      'im a bot akhi, islam questions i got u',
      'im code akhi, not a person',
      'no deen, im code. ask me tho'
    ],
    selfAwareReply: [
      'im getting fixed rn chill', 'yeah im being updated, relax',
      'new patch loading, give it a sec', 'they working on me rn'
    ],
    stanceQuestion: [
      'u like a 6', 'nah', 'yeah i fw u', 'u valid', 'solid 7',
      'i fw u, dont make it weird', 'eh, 5', 'yeah u straight',
      'nah not really', 'u cool', 'lowkey yeah'
    ],
    stanceReply: [
      'correct', 'nah i fw him', 'who said that', 'thats cap',
      'depends on the day', 'yeah and', 'dont put words in my mouth'
    ],
    requestDeflect: [
      'absolutely not', 'find it urself', 'im a bot not a plug',
      'nah', 'u got google dont u', 'thats crazy, no', 'be serious'
    ]
  };
  if (MEANING_BANKS[perception.category]) {
    for (const line of MEANING_BANKS[perception.category]) {
      add({
        text: line, style: 'reaction', category: perception.category,
        source: 'meaning', archetype: profile.archetype
      });
    }
    return candidates.filter((c) =>
      c.category === perception.category && wordCountOf(c.text) <= 8);
  }

  // 1. Retrieval from the line banks (already category/word capped
  // for social and short messages).
  for (const candidate of retrieveCandidates(r)) add(candidate);

  if (support) {
    for (const line of SUPPORT_LINES) {
      add({ text: line, style: 'support', category: 'venting', source: 'support' });
    }
    if (topic) {
      add({
        text: `the ${topic} thing sounds rough, you good?`,
        style: 'support', category: 'venting', source: 'support'
      });
    }
    return candidates;
  }

  // 2. Social messages: greeting/thanks/signoff/name-only/smalltalk
  // with no real topic. Short candidates only, nothing injected.
  if (perception.intent === 'greeting' || perception.nameOnly) {
    const bank = perception.nameOnly && !perception.text.match(/\b(hey|hi|hello|yo|sup)\b/i)
      ? SUMMONS
      : GREETINGS[profile.archetype] ?? GREETINGS.default;
    for (const line of bank) {
      add({
        text: line, style: 'greeting', category: 'greeting',
        source: 'greeting', archetype: profile.archetype
      });
    }
    const dialect = DIALECTS[profile.dialect];
    if (dialect && profile.dialect !== 'neutral') {
      for (const g of dialect.greetings) {
        add({
          text: g, style: 'greeting', category: 'greeting',
          source: 'dialect', archetype: profile.archetype
        });
      }
    }
    // 200+ greeting pool (incl. Jamaican patois), sampled with
    // no-repeat against recent lines.
    for (let i = 0; i < 6; i++) {
      add({
        text: greetingReply({
          name: r.name, rng, recent: r.recentLines
        }),
        style: 'greeting', category: 'greeting',
        source: 'greeting-pool', archetype: profile.archetype
      });
    }
    return candidates.filter((c) => wordCountOf(c.text) <= 6);
  }
  if (perception.intent === 'thanks') {
    for (const line of THANKS_LINES) {
      add({ text: line, style: 'reaction', category: 'thanksReply', source: 'thanks' });
    }
    return candidates.filter((c) => wordCountOf(c.text) <= 5);
  }
  if (perception.intent === 'signoff') {
    for (const line of SIGNOFF_LINES) {
      add({ text: line, style: 'reaction', category: 'signoff', source: 'signoff' });
    }
    return candidates.filter((c) => wordCountOf(c.text) <= 5);
  }
  if (perception.intent === 'smalltalk' && !topic) {
    const bank = SMALLTALK_LINES[perception.category]
      ?? SMALLTALK_LINES.smalltalk;
    for (const line of bank) {
      add({
        text: line, style: 'reaction', category: perception.category,
        source: 'smalltalk'
      });
    }
    return candidates.filter((c) => wordCountOf(c.text) <= 6);
  }
  // Insult/compliment directed at the bot: dedicated short banks,
  // never the neutral reaction pool ("youre trash" -> "hmm" bug).
  if (perception.category === 'insultReply') {
    const tier = profile.mean <= 0.25 ? 'soft'
      : (r.vibe === 'chaotic' && profile.mean >= 0.55) ? 'brutal'
      : 'normal';
    for (const line of INSULT_LINES[tier]) {
      add({
        text: line, style: 'roast', category: 'insultReply',
        source: 'insult', archetype: profile.archetype
      });
    }
    if (profile.profanity >= 0.3 && profile.mean >= 0.35) {
      for (const line of ['fuck u too', 'cry about it',
        'thats all u got', 'say it again, slower']) {
        add({
          text: line, style: 'roast', category: 'insultReply',
          source: 'insult', archetype: profile.archetype
        });
      }
    }
    return candidates.filter((c) =>
      c.category === 'insultReply' && wordCountOf(c.text) <= 8);
  }
  // Meaning-first categories: answer the charge/question, short,
  // personality-flavored, zero user-word insertion.
  if (perception.category === 'complimentReply') {
    for (const line of COMPLIMENT_LINES) {
      add({
        text: line, style: 'reaction', category: 'complimentReply',
        source: 'compliment', archetype: profile.archetype
      });
    }
    return candidates.filter((c) =>
      c.category === 'complimentReply' && wordCountOf(c.text) <= 6);
  }
  // One-word / no-content messages: mirror the length, react short.
  // An explicitly mentioned niche keyword may still answer.
  if (!topic && (r.inputWords <= 2
    || (perception.contentWordCount ?? 0) <= 1)) {
    const pool = perception.intent === 'agree' ? REACTIONS.agree
      : perception.intent === 'disagree' ? REACTIONS.disagree
      : perception.sentiment?.mood === 'joking' ? REACTIONS.laugh
      : perception.sentiment?.mood === 'hyped' ? REACTIONS.shock
      : perception.sentiment?.mood === 'angry' ? REACTIONS.angry
      : REACTIONS.neutral;
    for (const line of pool) {
      add({
        text: line, style: 'reaction', category: perception.category,
        source: 'reaction'
      });
    }
    addNicheCandidate(r, add, 6);
    return candidates.filter((c) => wordCountOf(c.text) <= 6);
  }

  // 3. A single short take on the actual topic. Reaction+take+
  // question composition is rare and only for longer messages;
  // the default candidate is one short line.
  const stance = r.opinionStance ?? perception.stance ?? 'neutral';
  const takePool = stance === 'for' ? TAKES_FOR
    : stance === 'against' ? TAKES_AGAINST : TAKES_NEUTRAL;
  const reactionPool = perception.intent === 'agree' ? REACTIONS.agree
    : perception.intent === 'disagree' ? REACTIONS.disagree
    : perception.sentiment?.mood === 'joking' ? REACTIONS.laugh
    : perception.sentiment?.mood === 'hyped' ? REACTIONS.shock
    : perception.sentiment?.mood === 'angry' ? REACTIONS.angry
    : REACTIONS.neutral;
  const followPool = FOLLOWUPS[profile.role] ?? FOLLOWUPS.reactor;
  const TAKE_CATEGORIES = new Set(['opinion', 'statement', 'agree',
    'disagree', 'likeReact', 'dislikeReact', 'gaming', 'food',
    'money', 'schoolWork', 'bored', 'takes', 'banterReply']);
  const takeAllowed = topic && TAKE_CATEGORIES.has(perception.category)
    && perception.topicAllowed !== false;
  const take = takeAllowed ? fillTopic(pick(rng, takePool)) : null;
  const reaction = pick(rng, reactionPool);
  const followUp = pick(rng, followPool);
  if (takeAllowed && take) {
    add({
      text: take, style: 'take', category: perception.category,
      source: r.opinionStance ? 'opinion' : 'template'
    });
    const entity = findEntity(perception.text);
    if (entity) {
      add({
        text: entityTake(r.ctx.bot ?? { id: r.botId }, entity,
          { rng, archetype: profile.archetype }),
        style: 'take', category: perception.category, source: 'entity-knowledge'
      });
    }
    // Reasoning-lite: stance + a because, so it reads as an
    // opinion held by someone, not a template slot filled.
    const REASONS = {
      for: [`${topic} is good bc it actually delivers`,
        `i fw ${topic}, it does what it says`,
        `${topic} works, ppl just hate for sport`],
      against: [`${topic} is overrated, the hype carries it`,
        `nah ${topic} fell off, it used to hit different`,
        `${topic} is not it, too much effort for nothing`],
      neutral: [`${topic} is fine, depends who u ask`,
        `${topic} has good days and bad days`]
    };
    add({
      text: pick(rng, REASONS[stance] ?? REASONS.neutral),
      style: 'take', category: perception.category, source: 'opinion'
    });
    // Unknown/non-niche topic: honest curiosity beats a fake take.
    if (!perception.niche
      && ['opinion', 'question', 'statement'].includes(perception.category)) {
      add({
        text: pick(rng, [`whats the deal with ${topic}`,
          `wait whats ${topic} about`,
          `wait whats ${topic} about`]),
        style: 'question', category: 'questionBack', source: 'curious'
      });
    }
    if (r.inputWords >= 8 && rng() < 0.2) {
      add({
        text: `${reaction}, ${take}`, style: 'take',
        category: perception.category, source: 'template',
        parts: [reaction, take]
      });
    }
    if (r.inputWords >= 9 && rng() < 0.15) {
      add({
        text: `${take}, ${followUp}`, style: 'take',
        category: perception.category, source: 'template',
        parts: [take, followUp]
      });
    }
  } else {
    add({
      text: reaction, style: 'reaction',
      category: perception.category, source: 'reaction'
    });
  }

  // 4. Exact-word / entity referencing, one short line.
  const named = r.entities.find((e) => e.type !== 'topic'
    && ['name', 'mention', 'quote', 'tag'].includes(e.type))
    ?? r.entities.find((e) => e.type !== 'topic'
      && !(topic && topic.includes(e.text.toLowerCase())));
  if (named && r.inputWords >= 3 && TAKE_CATEGORIES.has(perception.category)) {
    add({
      text: pick(rng, ENTITY_LINES).replaceAll('{entity}', named.text),
      style: 'reaction', category: perception.category, source: 'entity'
    });
  }
  const keyword = arr(perception.keywords)
    .find((kw) => topic && !topic.includes(kw) && kw.length > 3);
  if (keyword && r.inputWords >= 5 && TAKE_CATEGORIES.has(perception.category)) {
    add({
      text: `wait, ${keyword}?`, style: 'question',
      category: perception.category, source: 'keyword'
    });
  }

  // 5. Follow-up questions, only on a real topic in a real message.
  if (takeAllowed && r.inputWords >= 4) {
    const start = Math.floor(rng() * followPool.length) % followPool.length;
    for (const template of [followPool[start],
      followPool[(start + 1) % followPool.length]]) {
      add({
        text: fillTopic(template), style: 'question',
        category: 'questionBack', source: 'followup'
      });
    }
  }

  // 6. Niche + owner trends ONLY when the message actually mentions
  // them. No profile-niche injection, no random trend injection.
  addNicheCandidate(r, add);
  for (const trend of r.ownerTrends.slice(0, 6)) {
    const trendTokens = contentTokens(trend)
      .filter((t) => !FUNCTION_WORDS.has(t));
    if (!trendTokens.length) continue;
    const mentioned = perception.normalized.includes(trend.toLowerCase())
      || (trendTokens.length === 1
        && (arr(perception.keywords).includes(trendTokens[0])
          || topic?.includes(trendTokens[0])))
      || trendTokens.filter((t) =>
        arr(perception.keywords).includes(t)
        || topic?.includes(t)).length >= 2;
    if (!mentioned) continue;
    if (wordCountOf(trend) <= 5) {
      add({
        text: `wait, ${trend}?`, style: 'reaction',
        category: perception.category, source: 'trend'
      });
      add({
        text: `who put you on ${trend}`, style: 'question',
        category: 'questionBack', source: 'trend'
      });
    }
    break;
  }

  // 7. Personality-conditioned candidates. Archetype lines with a
  // {topic} slot only fire when there is a real topic; plain lines
  // may answer topic-less messages. Never fill with a fake "that".
  const archetypePool = (ARCHETYPE_TAKES[profile.archetype] ?? [])
    .filter((line) => (takeAllowed && topic) || !line.includes('{topic}'));
  if (archetypePool.length) {
    add({
      text: fillTopic(pick(rng, archetypePool)), style: 'take',
      category: perception.category, source: 'personality',
      archetype: profile.archetype
    });
    if (r.inputWords >= 8 && rng() < 0.3) {
      add({
        text: fillTopic(pick(rng, archetypePool)), style: 'take',
        category: perception.category, source: 'personality',
        archetype: profile.archetype
      });
    }
  }
  if (profile.address && topic && take && r.inputWords >= 5
    && rng() < 0.35) {
    add({
      text: `${profile.address}, ${take}`, style: 'take',
      category: perception.category, source: 'personality',
      archetype: profile.archetype
    });
  }
  if (profile.mean >= 0.8 && r.inputWords >= 4
    && ['opinion', 'statement', 'disagree', 'insultReply', 'takes']
      .includes(perception.category)) {
    const pool = MEAN_TAKES.filter((line) =>
      topic || !line.includes('{topic}'));
    if (pool.length) {
      add({
        text: fillTopic(pick(rng, pool)), style: 'roast',
        category: 'roast', source: 'personality',
        archetype: profile.archetype
      });
    }
  }
  if (profile.catchphrases.length && r.inputWords >= 4 && rng() < 0.12) {
    add({
      text: pick(rng, profile.catchphrases), style: 'reaction',
      category: perception.category, source: 'personality',
      archetype: profile.archetype
    });
  }

  // 8. Dialogue continuity, only in a real ongoing exchange —
  // never as a topic injection into social/short messages.
  if (!r.topicLocked && r.inputWords >= 4) {
    const dialogueTopic = cleanTopicPhrase(r.dialogue?.topic);
    if (dialogueTopic && dialogueTopic !== topic) {
      add({
        text: `wait, ${dialogueTopic} from earlier`,
        style: 'callback', category: 'callback', source: 'dialogue'
      });
    }
    const openQuestion = arr(r.dialogue?.openQuestions).at(-1);
    if (openQuestion && !perception.isQuestion) {
      const qTopic = cleanTopicPhrase(extractTopic(openQuestion.text));
      if (qTopic && qTopic !== topic) {
        add({
          text: `still no answer on ${qTopic}`, style: 'callback',
          category: 'callback', source: 'dialogue'
        });
      }
    }
  }

  // 9. One approved-slang variant, sparse by construction.
  const slangPhrase = r.approvedSlang
    .filter((p) => p.split(/\s+/).length <= 4 && isCleanLine(p))
    .at(Math.floor(rng() * Math.max(1, r.approvedSlang.length))
      % Math.max(1, r.approvedSlang.length));
  if (slangPhrase && topic && take && r.inputWords >= 5
    && slangCount(take) === 0
    && !take.toLowerCase().includes(slangPhrase)) {
    add({
      text: `${take}, ${slangPhrase}`, style: 'take',
      category: perception.category, source: 'approved-slang'
    });
  }

  if (!candidates.length) {
    add({
      text: 'real', style: 'reaction', category: 'statement',
      source: 'fallback'
    });
    add({
      text: 'say more', style: 'question', category: 'questionBack',
      source: 'fallback'
    });
  }
  return candidates;
}

// --- learning ----------------------------------------------------------
// Bounded outcome learning. Each bucket (channel / personality /
// person) keeps decayed {n, score} stats per style and category.
// Halving + time decay mean old evidence fades and no style can
// collapse to always/never: weights stay inside ~0.55..1.8.
const LEARNING_MIN = 0.55;
const LEARNING_MAX = 1.8;

function bumpStat(entry, dim, key, reward, now) {
  if (!key) return;
  const stat = entry[dim][key] ?? { n: 0, score: 0 };
  const ageDays = Math.max(0, (now - (entry.updatedAt || now)) / 86_400_000);
  if (ageDays > 1) {
    const factor = 0.5 ** (ageDays / 14); // two-week half-life
    stat.n *= factor;
    stat.score *= factor;
  }
  if (stat.n > 40) { // halving: recent evidence counts more
    stat.n /= 2;
    stat.score /= 2;
  }
  stat.n += 1;
  stat.score += reward;
  entry[dim][key] = {
    n: round3(stat.n), score: round3(stat.score)
  };
}

function statWeight(stat) {
  if (!stat || !(stat.n > 0)) return null;
  const avg = clamp(stat.score / stat.n, -0.6, 2.2);
  const confidence = stat.n / (stat.n + 4);
  return 1 + 0.32 * Math.tanh(avg * 1.2) * confidence;
}

// Multiplier for a style/category in this channel, for this
// personality, with this person. 1 when there's no evidence yet.
export function learningWeight(state, query = {}) {
  if (!isObj(state)) return 1;
  const engine = ensureEngineState(state);
  const { guildId, channelId, userId, archetype, botId, style, category } = query;
  const components = [];
  const collect = (bucket, key) => {
    const entry = key ? engine.learning[bucket]?.[key] : null;
    if (!entry) return;
    for (const [dim, dimKey] of [['styles', style], ['categories', category]]) {
      const w = statWeight(dimKey ? entry[dim]?.[dimKey] : null);
      if (w !== null) components.push(w);
    }
  };
  collect('channels', channelId ? `${guildId ?? 'dm'}:${channelId}` : null);
  collect('personalities', archetype ?? null);
  if (!components.length || archetype !== botId) {
    collect('personalities', botId ?? null);
  }
  collect('people', userId ? `${guildId ?? 'dm'}:${userId}` : null);
  if (!components.length) return 1;
  const logSum = components.reduce((sum, w) => sum + Math.log(w), 0);
  return round3(clamp(Math.exp(0.4 * logSum), LEARNING_MIN, LEARNING_MAX));
}

// Record how a line landed. responded/laughed/reaction are the
// signals; fast replies add a little. Returns { weight, reward,
// summary } with the post-update weight for the same query.
export function recordEngineOutcome(state, outcome = {}) {
  const engine = ensureEngineState(state);
  const {
    guildId = null, channelId = null, userId = null, botId = null,
    archetype = null, style = null, category = null,
    responded, laughed, reaction, latencyMs
  } = outcome;
  const now = nowOf(outcome.now);
  let reward = 0;
  if (responded === true) reward += 0.6;
  else if (responded === false) reward -= 0.35;
  if (laughed === true) reward += 1;
  if (reaction === true || (typeof reaction === 'string' && reaction)) {
    reward += 0.5;
  }
  if (Number.isFinite(latencyMs) && responded === true) {
    if (latencyMs <= 60_000) reward += 0.15;
    else if (latencyMs >= 15 * 60_000) reward -= 0.1;
  }
  reward = round3(clamp(reward, -0.6, 2.2));

  const touch = (bucket, key, extra = {}) => {
    if (!key) return;
    const rawEntry = engine.learning[bucket][key];
    const entry = rawEntry && isObj(rawEntry.styles)
      && isObj(rawEntry.categories)
      ? rawEntry : sanitizeLearningBucket(rawEntry ?? extra);
    Object.assign(entry, extra);
    bumpStat(entry, 'styles', style ? str(style).slice(0, 48) : null, reward, now);
    bumpStat(entry, 'categories',
      category ? str(category).slice(0, 48) : null, reward, now);
    entry.total += 1;
    entry.updatedAt = now;
    delete engine.learning[bucket][key];
    engine.learning[bucket][key] = entry;
  };
  touch('channels', channelId ? `${guildId ?? 'dm'}:${channelId}` : null,
    { guildId, channelId });
  touch('personalities', archetype ?? botId ?? 'unknown');
  touch('people', userId ? `${guildId ?? 'dm'}:${userId}` : null,
    { guildId, userId });
  pruneMapByAge(engine.learning.channels, MAX_LEARNING_CHANNELS,
    (e) => e.updatedAt);
  pruneMapByAge(engine.learning.people, MAX_LEARNING_PEOPLE,
    (e) => e.updatedAt);
  pruneMapByAge(engine.learning.personalities,
    MAX_LEARNING_PERSONALITIES, (e) => e.updatedAt);

  const weight = learningWeight(state, {
    guildId, channelId, userId, archetype, botId, style, category
  });
  return {
    weight,
    reward,
    summary: {
      style, category, archetype: archetype ?? botId ?? 'unknown',
      channelId, userId, weight
    }
  };
}

// --- ranking -------------------------------------------------------------
function scoreCandidate(candidate, r) {
  const { profile, perception, topic, dialogue, support } = r;
  const text = str(candidate.text);
  const lower = text.toLowerCase();
  const tokens = tokenSet(text);
  const words = text.split(/\s+/).filter(Boolean).length;

  // Relevance: exact topic/entity naming beats generic overlap.
  let relevance = 0.2;
  if (topic && lower.includes(topic)) relevance += 0.45;
  if (r.entities.some((e) => e.type !== 'topic'
    && lower.includes(e.text.toLowerCase()))) relevance += 0.25;
  const keywords = arr(perception.keywords);
  if (keywords.length) {
    const hits = keywords.filter((kw) => tokens.has(kw)).length;
    relevance += 0.3 * (hits / keywords.length);
  }
  if (candidate.category === perception.category) relevance += 0.15;
  if (['template', 'entity', 'personality', 'opinion', 'greeting',
    'thanks', 'signoff', 'smalltalk', 'reaction']
    .includes(candidate.source)) relevance += 0.05;
  if (candidate.source === 'niche' && perception.niche) relevance += 0.45;
  if (candidate.source === 'dialect') relevance += 0.35;
  if (candidate.source === 'entity-knowledge') relevance += 0.65;
  if (candidate.source === 'curious' && topic
    && lower.includes(topic)) relevance += 0.15;
  relevance = clamp01(relevance);

  // Continuity with the thread so far. Social/short messages get
  // no continuity reward: a greeting must not win by naming the
  // dialogue topic.
  let continuity = 0.4;
  const dialogueTopic = r.topicLocked
    ? null : cleanTopicPhrase(dialogue?.topic);
  if (dialogueTopic) {
    continuity = lower.includes(dialogueTopic) ? 0.95 : 0.35;
  }
  if (!r.topicLocked && arr(dialogue?.entities).some(
    (e) => lower.includes(entityText(e).toLowerCase()))) {
    continuity = Math.max(continuity, 0.85);
  }
  if (candidate.source === 'dialogue') continuity = Math.max(continuity, 0.9);

  // Personality fit: length, meanness, slang, profanity, archetype.
  // Length mirrors the input: people text 1-6 words, and a reply
  // much longer than the message reads as trying hard.
  const inputWords = r.inputWords ?? perception.rawWordCount ?? 4;
  const mirrorCap = Math.max(4, inputWords + 3);
  const lengthFit = words <= mirrorCap ? 1
    : words <= mirrorCap + 3 ? 0.6
    : words <= mirrorCap + 6 ? 0.35 : 0.15;
  const isRoast = candidate.style === 'roast'
    || MEAN_CATEGORIES.has(candidate.category);
  const isSupport = candidate.style === 'support'
    || SUPPORT_CATEGORIES.has(candidate.category);
  const meanFit = isRoast ? profile.mean
    : isSupport ? 1 - profile.mean * 0.4
    : 1 - Math.abs(profile.mean - 0.45);
  const slang = slangCount(text);
  const slangFit = slang === 0 ? 1 : slang === 1 ? 0.8 : 0.2;
  const profane = containsProfanity(text);
  const profanityFit = profane
    ? (profile.profanity < 0.15 ? 0 : 0.4 + profile.profanity * 0.6)
    : 0.85;
  let personality = 0.3 * lengthFit + 0.25 * meanFit
    + 0.2 * slangFit + 0.15 * profanityFit + 0.1;
  if (candidate.archetype && candidate.archetype === profile.archetype) {
    personality += 0.25;
  }
  if (profile.address
    && new RegExp(`\\b${profile.address}\\b`, 'i').test(text)) {
    personality += 0.08;
  }
  if (candidate.archetype && candidate.archetype === profile.archetype) {
    personality += 0.18;
  }
  if (candidate.source === 'dialect') personality += 0.4;
  if (profile.warmth === 'warm' && candidate.style === 'support') {
    personality += 0.1;
  }
  if (profile.chaos === 'feral' && candidate.style === 'roast') {
    personality += 0.08;
  }
  personality = clamp01(personality);

  // Novelty against what was just said in the channel.
  let novelty = 0.85;
  if (r.recentLines.length) {
    let worst = 0;
    for (const line of r.recentLines) {
      if (str(line).toLowerCase() === lower) { worst = 1; break; }
      worst = Math.max(worst, jaccard(tokens, tokenSet(line)));
    }
    novelty = clamp01(1 - worst);
  }

  // Dry/mean humor fit for this bot.
  let humorMean = 0.45;
  if (isRoast) humorMean = 0.35 + profile.mean * 0.65;
  else if (words <= 6 && !text.includes('!')) {
    humorMean = ['dry', 'deadpan'].includes(profile.humor) ? 0.9 : 0.55;
  }
  if (/\b(sure|riveting|noted|oh\. ok)\b/i.test(text)
    && ['sarcastic', 'deadpan', 'dry'].includes(profile.humor)) {
    humorMean = Math.max(humorMean, 0.85);
  }
  if ((text.includes('!') || /\b[A-Z]{3,}\b/.test(text))
    && profile.energy >= 0.7) {
    humorMean = Math.max(humorMean, 0.8);
  }
  humorMean = clamp01(humorMean);

  // Opening potential: does it invite a reply? Not rewarded on
  // greetings (a greeting back is enough) or when answering a
  // question (answer first, don't interview back).
  let opening = 0.35;
  const questionBack = candidate.style === 'question'
    || candidate.category === 'questionBack';
  if (!r.topicLocked && !perception.isQuestion) {
    if (text.trim().endsWith('?')) opening = 0.9;
    else if (/\b(say more|talk to me|explain|what about you|thoughts)\b/i
      .test(text)) opening = 0.8;
    if (questionBack) opening = Math.max(opening, 0.85);
  }
  if (profile.role === 'deadpan' && candidate.style === 'question'
    && words > 4) opening -= 0.15; // deadpan bots don't interview people
  opening = clamp01(opening);

  // Echo penalty: repeating the user's content words without a
  // stance/answer is the comprehension failure mode. Naming the
  // real topic in a take is fine; parroting keywords is not.
  const userContent = new Set(contentTokens(perception.normalized ?? '')
    .filter((t) => !isNonTopicWord(t) && !r.nameTokens.has(t)));
  const topicTokens = new Set(contentTokens(topic ?? ''));
  const echoHits = [...tokens].filter((t) => userContent.has(t)
    && !topicTokens.has(t)).length;
  const STANCE_MARKERS = /\b(nah|yeah|no|yes|real|exactly|wrong|right|good|bad|overrated|underrated|fine|whatever|prove|how|what|why|done|got|mean|heard|reach|cap|true|happened)\b/i;
  const hasStance = STANCE_MARKERS.test(text)
    || ['take', 'roast', 'support', 'agree', 'disagree'].includes(candidate.style)
    || candidate.source === 'meaning';
  let echoFactor = 1;
  if (echoHits >= 2 && !hasStance) echoFactor = 0.35;
  else if (echoHits >= 3) echoFactor = 0.6;
  else if (echoHits === 1 && words <= 3 && !hasStance) echoFactor = 0.55;
  // Archetype echo templates ("ranked. anyway") are not engagement.
  if (candidate.source === 'personality' && topic
    && new RegExp(`^${topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[.?!]? (anyway|sure|ok)$`, 'i').test(text)) {
    echoFactor *= 0.45;
  }
  const entityBonus = candidate.source === 'entity-knowledge' ? 1.6 : 1;
  const stanceBonus = entityBonus * (hasStance
    && ['insult', 'accusation', 'identity', 'rhetorical', 'question']
      .includes(perception.intent) ? 1.25 : 1);

  const learning = r.ctx.state
    ? learningWeight(r.ctx.state, {
      guildId: r.guildId, channelId: r.channelId, userId: r.userId,
      archetype: r.archetype, botId: r.botId,
      style: candidate.style, category: candidate.category
    })
    : 1;

  let score = 0.32 * relevance + 0.12 * continuity
    + 0.24 * personality + 0.12 * novelty
    + 0.10 * humorMean + 0.10 * opening;
  score *= learning * echoFactor * stanceBonus;
  if (!isCleanLine(text)) score *= 0.15;
  if (support && (isRoast || candidate.style === 'disagree')) score *= 0.1;

  // Mirror-energy hard penalties, applied after the soft score so
  // relevance can never talk its way past them.
  const greetingLike = perception.intent === 'greeting'
    || perception.nameOnly;
  if (greetingLike) {
    if (words > 6) score *= 0.02;
    else if (words > 4) score *= 0.25;
    if (questionBack) score *= 0.15;
    else if (text.trim().endsWith('?') && !perception.nameOnly) {
      score *= 0.6;
    }
  } else if (inputWords <= 1) {
    if (words > 6) score *= 0.05;
    else if (words > 4) score *= 0.5;
  } else if (words > mirrorCap) {
    score *= Math.max(0.15, 1 - (words - mirrorCap) * 0.14);
  }
  if (perception.isQuestion && questionBack) score *= 0.5;
  // Verbatim/near-verbatim repeat of a recent line: basically never.
  if (novelty < 0.05 && r.recentLines.length) score *= 0.25;
  if (perception.isQuestion && words > 9) score *= 0.6;
  if (slang >= 3) score *= 0.1;
  else if (slang === 2) score *= 0.35;
  // Caps shouting only fits a hyper bot or a caps input.
  const hyper = profile.archetype === 'hyper' || profile.energy >= 0.85;
  if (/\b[A-Z]{3,}\b/.test(text) && !hyper
    && candidate.source !== 'entity-knowledge'
    && !perception.sentiment?.caps) score *= 0.35;
  if (text.includes('!') && profile.energy < 0.5
    && !perception.sentiment?.caps) score *= 0.7;
  if (typeof r.ctx.rng === 'function') {
    // Social banks are all equally fitting; wider jitter there so
    // the same clapback doesn't win every time.
    const social = ['insultReply', 'complimentReply', 'greeting',
      'thanksReply', 'signoff'].includes(perception.category);
    score += (r.rng() - 0.5) * (social ? 0.3 : 0.06);
  }

  return {
    score: round3(score),
    scoreBreakdown: {
      relevance: round3(relevance),
      continuity: round3(continuity),
      personality: round3(personality),
      novelty: round3(novelty),
      humorMean: round3(humorMean),
      opening: round3(opening),
      learning: round3(learning)
    }
  };
}

// Sorted copy (input untouched) with score + scoreBreakdown
// { relevance, continuity, personality, novelty, humorMean,
// opening, learning }. Deterministic; ctx.rng adds only a whisper
// of jitter so seeded runs replay exactly.
export function rankCandidates(candidates, ctx = {}) {
  const r = resolveCtx(ctx);
  return arr(candidates)
    .map((candidate, index) => {
      // Delimiter never survives ranking, even for hand-fed
      // candidates: parts split, text is the clean join.
      const parts = arr(candidate.parts).length
        ? arr(candidate.parts).flatMap((part) => splitDelimiterParts(part))
        : splitDelimiterParts(candidate.text);
      const clean = {
        ...candidate,
        text: stripDelimiter(candidate.text) || parts.join(' '),
        parts: parts.length ? parts : [stripDelimiter(candidate.text)]
      };
      const { score, scoreBreakdown } = scoreCandidate(clean, r);
      return { ...clean, score, scoreBreakdown, _index: index };
    })
    .sort((a, b) => b.score - a.score || a._index - b._index)
    .map(({ _index, ...candidate }) => candidate);
}

// Full pipeline: perceive -> resolve references -> generate ->
// rank -> style in the bot's voice. When ctx.state + ids are
// supplied the dialogue thread is updated with this turn.
export function generateReply(ctx = {}) {
  const r = resolveCtx(ctx);
  const candidates = generateCandidates({ ...ctx, perception: r.perception });
  const ranked = rankCandidates(candidates, { ...ctx, perception: r.perception });
  const winner = ranked[0] ?? {
    text: 'real', style: 'reaction', category: 'statement',
    source: 'fallback', parts: ['real'], score: 0,
    scoreBreakdown: {
      relevance: 0, continuity: 0, personality: 0, novelty: 0,
      humorMean: 0, opening: 0, learning: 1
    }
  };

  let text = sanitizeBotOutput(stripDelimiter(winner.text));
  // Approved slang, integrated sparsely: occasionally one phrase
  // rides on the winning line. Never on support/social lines,
  // never stacked on existing slang, only in a real exchange.
  const slangPhrase = r.approvedSlang
    .filter((p) => p.split(/\s+/).length <= 4 && isCleanLine(p))[0];
  if (slangPhrase && !r.support && !r.topicLocked && r.topic
    && r.inputWords >= 5 && slangCount(text.replace(/^bro,?\s+/i, '')) === 0
    && winner.source !== 'approved-slang'
    && !text.toLowerCase().includes(slangPhrase)
    && r.rng() < 0.08 + r.profile.slang * 0.12) {
    const question = text.trim().endsWith('?');
    text = `${text.replace(/[.!?]+$/, '')}, ${slangPhrase}${question ? '?' : ''}`;
  }
  // Style each part, then tidy: lowercase default, no trailing
  // period on short replies (dry/deadpan excepted), emoji off.
  // parts travel as an array; text is their clean space-join and
  // never contains the ||| delimiter.
  const preserve = r.entities.map((e) => e.text);
  const stylePart = (part) => tidyShortReply(
    styleLine(stripDelimiter(part), r.profile, {
      rng: r.rng, category: winner.category,
      catchphrase: false, emoji: false
    }), r.profile, { category: winner.category, preserve });
  const rawParts = arr(winner.parts).length > 1
    && text === stripDelimiter(winner.text)
    ? arr(winner.parts).flatMap((part) => splitDelimiterParts(part))
    : [text];
  const styledParts = rawParts.map(stylePart).filter(Boolean);
  // Longer-memory callback (memory-long.js, via brain): the line
  // arrives pre-gated (topic returned, cooldowns, probability), so
  // the engine only re-checks the hard voice rules — never on
  // support, greetings/social (topicLocked), or short messages —
  // then prepends it as its own part.
  const memoryLine = typeof ctx.memoryCallbackLine === 'string'
    ? stripDelimiter(ctx.memoryCallbackLine).trim().slice(0, 120) : '';
  const memoryCallback = memoryLine && !r.support && !r.topicLocked
    && r.inputWords >= 4
    && !['greeting', 'thanksReply', 'signoff', 'venting', 'reactSad',
      'encouragement'].includes(winner.category)
    && isCleanLine(memoryLine)
    ? memoryLine : null;
  const parts = memoryCallback
    ? [memoryCallback, ...styledParts] : styledParts;
  const styled = parts.join(' ') || stylePart(text) || 'real';

  let dialogue = r.dialogue;
  if (ctx.state && (r.channelId || r.userId)
    && ctx.updateDialogue !== false) {
    dialogue = updateDialogueState(ctx.state, {
      guildId: r.guildId, channelId: r.channelId, userId: r.userId,
      botId: r.botId, speaker: ctx.speaker ?? r.userId,
      text: str(ctx.text ?? ctx.message ?? r.perception.text ?? ''),
      perception: r.perception, now: ctx.now
    });
  }

  return {
    text: styled,
    style: winner.style,
    category: winner.category,
    source: winner.source,
    score: winner.score,
    scoreBreakdown: winner.scoreBreakdown,
    perception: r.perception,
    dialogue,
    parts: parts.length ? parts : [styled],
    memoryCallback,
    candidates: ranked.slice(0, 8)
  };
}

// --- open loops ----------------------------------------------------------
// Unfinished business worth reopening later: a debate nobody won, a
// story that stopped mid-way, a question nobody answered. Bounded,
// expiring, and never resumed twice in quick succession.
export function recordOpenLoop(state, opts = {}) {
  const engine = ensureEngineState(state);
  const now = nowOf(opts.now);
  const type = OPEN_LOOP_TYPES.has(opts.type) ? opts.type : 'topic';
  const topic = cleanTopicPhrase(opts.topic)
    ?? (str(opts.topic).slice(0, 80) || null);
  const guildId = opts.guildId ?? null;
  const channelId = opts.channelId ?? null;
  const participants = arr(opts.participants).map(str).filter(Boolean);

  const existing = engine.openLoops.find((loop) =>
    loop.status === 'open'
    && str(loop.guildId) === str(guildId)
    && str(loop.channelId) === str(channelId)
    && loop.type === type
    && str(loop.topic).toLowerCase() === str(topic).toLowerCase());
  if (existing) {
    if (opts.summary) existing.summary = str(opts.summary).slice(0, 240);
    existing.participants = [...new Set(
      [...existing.participants, ...participants])].slice(0, 16);
    if (opts.botId) existing.botId = opts.botId;
    existing.updatedAt = now;
    if (Number.isFinite(opts.expiresAt)) existing.expiresAt = opts.expiresAt;
    return existing;
  }

  engine.seq += 1;
  const expiresAt = Number.isFinite(opts.expiresAt)
    ? opts.expiresAt : now + LOOP_DEFAULT_TTL_MS;
  let dueAt = Number.isFinite(opts.dueAt)
    ? opts.dueAt : now + LOOP_DUE_MS[type];
  if (dueAt >= expiresAt) dueAt = Math.max(now, expiresAt - 60_000);
  const loop = {
    id: `loop_${engine.seq}_${hashSeed(
      `${guildId}:${channelId}:${type}:${topic}:${now}`).toString(36)}`,
    guildId, channelId, type, topic,
    summary: str(opts.summary).slice(0, 240),
    participants: participants.slice(0, 16),
    botId: opts.botId ?? null,
    status: 'open',
    createdAt: now, updatedAt: now, dueAt, expiresAt,
    resumeCount: 0, lastResumedAt: null, closedAt: null
  };
  engine.openLoops.push(loop);
  engine.openLoops.sort((a, b) => a.updatedAt - b.updatedAt);
  engine.openLoops = engine.openLoops.slice(-MAX_OPEN_LOOPS);
  return loop;
}

const LOOP_LINES = {
  debate: [
    'we never settled {topic}',
    '{topic} argument still has no winner',
    'back to {topic}, somebody was wrong'
  ],
  story: [
    'wait, the {topic} story, finish it',
    'you never finished the {topic} story',
    '{topic} story, part two when'
  ],
  question: [
    'still no answer on {topic}',
    'that {topic} question from earlier',
    '{topic}, still waiting'
  ],
  rematch: [
    '{topic} rematch, run it back',
    'we running {topic} back or what',
    '{topic} needs a round two'
  ],
  topic: [
    '{topic} again or nah',
    'whatever happened with {topic}',
    'wait, {topic} from earlier'
  ],
  pack: [
    'the {topic} thing from earlier',
    '{topic} receipts are still right there',
    'we left {topic} unfinished'
  ]
};

function findLoop(engine, idOrLoop) {
  const id = typeof idOrLoop === 'string' ? idOrLoop : idOrLoop?.id;
  if (!id) return null;
  return engine.openLoops.find((loop) => loop.id === id) ?? null;
}

export function markOpenLoopResumed(state, idOrLoop, opts = {}) {
  const engine = ensureEngineState(state);
  const loop = findLoop(engine, idOrLoop);
  if (!loop) return null;
  const now = nowOf(opts.now);
  loop.resumeCount += 1;
  loop.lastResumedAt = now;
  loop.updatedAt = now;
  return loop;
}

export function closeOpenLoop(state, idOrLoop, opts = {}) {
  const engine = ensureEngineState(state);
  const loop = findLoop(engine, idOrLoop);
  if (!loop) return null;
  const now = nowOf(opts.now);
  loop.status = 'closed';
  loop.closedAt = now;
  loop.updatedAt = now;
  return loop;
}

// The next loop worth reopening in this channel, or null. Only
// due, unexpired, not-recently-resumed loops qualify; resuming
// marks it so it cannot fire again inside the cooldown.
export function resumeOpenLoop(state, opts = {}) {
  const engine = ensureEngineState(state);
  const now = nowOf(opts.now);
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const due = engine.openLoops.filter((loop) =>
    loop.status === 'open'
    && (opts.guildId === undefined || opts.guildId === null
      || str(loop.guildId) === str(opts.guildId))
    && (opts.channelId === undefined || opts.channelId === null
      || str(loop.channelId) === str(opts.channelId))
    && loop.dueAt <= now
    && loop.expiresAt > now
    && loop.resumeCount < LOOP_MAX_RESUMES
    && (loop.lastResumedAt === null
      || now - loop.lastResumedAt >= LOOP_RESUME_COOLDOWN_MS));
  if (!due.length) return null;
  due.sort((a, b) => a.dueAt - b.dueAt);
  const loop = due[Math.floor(rng() * Math.min(3, due.length))
    % Math.min(3, due.length)];
  const subject = loop.topic
    ?? cleanTopicPhrase(extractTopic(loop.summary)) ?? 'that';
  const line = cleanLine(pick(rng, LOOP_LINES[loop.type] ?? LOOP_LINES.topic)
    .replaceAll('{topic}', subject));
  const marked = markOpenLoopResumed(state, loop, { now }) ?? loop;
  return { loop: marked, line };
}

// --- retention -------------------------------------------------------------
// Should the bots do something to keep the room alive right now?
// Conversation-first and organic: hard gates (channel access,
// interaction, active hours, cooldown, budget) always win, a hot
// chat is left alone, and an empty room gets silence, not a monologue.
const RETENTION_COOLDOWNS = {
  none: 5 * 60_000, 'open-loop': 30 * 60_000, callback: 45 * 60_000,
  cliffhanger: 60 * 60_000, rematch: 45 * 60_000, 'vc-pull': 30 * 60_000,
  'new-member': 5 * 60_000, streak: 12 * 60 * 60_000,
  milestone: 60 * 60_000, 'topic-return': 30 * 60_000
};
const RETENTION_LINE_KINDS = {
  'open-loop': 'open-loop', callback: 'callback',
  cliffhanger: 'cliffhanger', rematch: 'rematch', 'vc-pull': 'vc',
  'new-member': 'welcome', streak: 'streak', milestone: 'milestone',
  'topic-return': 'topic-return'
};

export function retentionDecision(signals = {}) {
  const s = isObj(signals) ? signals : {};
  const none = (reason, cooldownMs = RETENTION_COOLDOWNS.none) => ({
    action: 'none', reason, lineKind: null, cooldownMs
  });
  const go = (action, reason) => ({
    action, reason,
    lineKind: RETENTION_LINE_KINDS[action],
    cooldownMs: RETENTION_COOLDOWNS[action]
  });

  // Hard blocks first, no exceptions.
  if (s.channelAllowed === false) return none('channel not allowed');
  if (s.interact === false) return none('interaction off');
  if (s.activeHours === false) return none('outside active hours');
  if (s.cooldownReady === false) return none('cooldown running');
  if (s.budgetRoom === false
    || (Number.isFinite(s.budgetRoom) && s.budgetRoom <= 0)) {
    return none('budget exhausted');
  }

  const quietMs = Number.isFinite(s.quietMs) ? s.quietMs : 0;
  const humansActive = Number.isFinite(s.humansActive)
    ? s.humansActive : null;
  const messagesLastHour = Number.isFinite(s.messagesLastHour)
    ? s.messagesLastHour : null;
  const vcHumans = Number.isFinite(s.vcHumans) ? s.vcHumans : 0;
  const newMembers = s.newMembers === true ? 1
    : Number.isFinite(s.newMembers) ? s.newMembers : 0;
  const textHot = s.textHot === true
    || (messagesLastHour !== null && messagesLastHour >= 60
      && (humansActive ?? 0) >= 3);

  // A join is the one move that stays natural in a busy room.
  if (newMembers > 0) return go('new-member', 'someone just joined');
  if (textHot) return none('chat already moving');
  if (humansActive === 0) return none('nobody around');

  if (s.openLoopDue) return go('open-loop', 'unfinished thread is due');
  if (s.debateEnded) return go('cliffhanger', 'debate ended unresolved');
  if (s.packEnded) return go('rematch', 'pack session just ended');
  if (s.topicReturned) return go('topic-return', 'old topic came back');
  if (vcHumans >= 2 && quietMs >= 3 * 60_000) {
    return go('vc-pull', 'vc is active, text is quiet');
  }
  if (vcHumans >= 1 && quietMs >= 15 * 60_000) {
    return go('vc-pull', 'someone is sitting in vc');
  }
  if (s.milestone) return go('milestone', 'milestone reached');
  if (s.streakDue) return go('streak', 'streak check-in due');
  if (quietMs >= 20 * 60_000
    && (messagesLastHour === null || messagesLastHour < 20)) {
    return go('callback', 'room went quiet, reopen a thread');
  }
  if (quietMs < 2 * 60_000) return none('conversation active');
  return none('nothing worth interrupting for');
}

// --- forget-me + stats -----------------------------------------------------
// Wipe everything the engine holds about one user: their dialogue
// threads (and their points/questions in other threads), people
// learning, and open-loop participant refs. Loops that were only
// theirs are removed entirely.
export function forgetEngineUser(state, opts = {}) {
  const engine = ensureEngineState(state);
  const guildId = isObj(opts) ? opts.guildId ?? null : opts;
  const userId = isObj(opts) ? opts.userId ?? null : arguments[2];
  const allGuilds = isObj(opts) ? Boolean(opts.allGuilds) : false;
  const counts = {
    dialogueThreads: 0, learningPeople: 0, openLoopRefs: 0,
    openLoopsRemoved: 0, points: 0, questions: 0, total: 0
  };
  if (userId === null || userId === undefined || userId === '') return counts;
  const uid = str(userId);
  const guildMatches = (g) => allGuilds || guildId === null
    || guildId === undefined || str(g) === str(guildId);

  for (const [key, thread] of Object.entries(engine.dialogue.threads)) {
    if (str(thread.userId) === uid && guildMatches(thread.guildId)) {
      delete engine.dialogue.threads[key];
      counts.dialogueThreads += 1;
      continue;
    }
    const pointsBefore = thread.points.length;
    thread.points = thread.points.filter((p) => str(p.by) !== uid);
    counts.points += pointsBefore - thread.points.length;
    const questionsBefore = thread.openQuestions.length;
    thread.openQuestions = thread.openQuestions
      .filter((q) => str(q.by) !== uid);
    counts.questions += questionsBefore - thread.openQuestions.length;
    thread.participants = thread.participants.filter((p) => p !== uid);
  }

  for (const [key, entry] of Object.entries(engine.learning.people)) {
    const entryUser = entry.userId ?? key.split(':').slice(1).join(':');
    const entryGuild = entry.guildId ?? key.split(':')[0];
    if (str(entryUser) === uid && guildMatches(entryGuild)) {
      delete engine.learning.people[key];
      counts.learningPeople += 1;
    }
  }

  engine.openLoops = engine.openLoops.filter((loop) => {
    if (!guildMatches(loop.guildId)
      || !arr(loop.participants).includes(uid)) return true;
    loop.participants = loop.participants.filter((p) => p !== uid);
    counts.openLoopRefs += 1;
    if (!loop.participants.length) {
      counts.openLoopsRemoved += 1;
      return false;
    }
    return true;
  });

  counts.total = counts.dialogueThreads + counts.learningPeople
    + counts.openLoopRefs + counts.points + counts.questions;
  return counts;
}

// Counts/weights summary for doctor/panel surfaces.
export function engineStats(state, opts = {}) {
  const engine = ensureEngineState(state);
  const now = nowOf(opts.now);
  const threads = Object.values(engine.dialogue.threads);
  const loops = engine.openLoops;
  const byType = {};
  for (const loop of loops) byType[loop.type] = (byType[loop.type] ?? 0) + 1;

  const weights = [];
  // Personalities bucket is touched by every outcome, so its total
  // is the outcome count (summing all buckets would triple-count).
  let totalOutcomes = 0;
  for (const entry of Object.values(engine.learning.personalities)) {
    totalOutcomes += entry.total ?? 0;
  }
  for (const bucket of Object.values(engine.learning)) {
    for (const entry of Object.values(bucket)) {
      for (const dim of ['styles', 'categories']) {
        for (const stat of Object.values(entry[dim] ?? {})) {
          const w = statWeight(stat);
          if (w !== null) weights.push(w);
        }
      }
    }
  }
  return {
    dialogue: {
      threads: threads.length,
      openQuestions: threads.reduce((n, t) => n + t.openQuestions.length, 0),
      points: threads.reduce((n, t) => n + t.points.length, 0),
      turns: threads.reduce((n, t) => n + t.turns, 0)
    },
    learning: {
      channels: Object.keys(engine.learning.channels).length,
      personalities: Object.keys(engine.learning.personalities).length,
      people: Object.keys(engine.learning.people).length,
      totalOutcomes,
      weights: weights.length ? {
        min: round3(Math.min(...weights)),
        max: round3(Math.max(...weights)),
        avg: round3(weights.reduce((a, b) => a + b, 0) / weights.length),
        samples: weights.length
      } : { min: 1, max: 1, avg: 1, samples: 0 }
    },
    openLoops: {
      total: loops.length,
      open: loops.filter((l) => l.status === 'open').length,
      closed: loops.filter((l) => l.status === 'closed').length,
      due: loops.filter((l) => l.status === 'open'
        && l.dueAt <= now && l.expiresAt > now).length,
      byType
    }
  };
}
