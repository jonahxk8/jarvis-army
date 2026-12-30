// Human-eval scoring utils (workstream C: eval harness).
//
// Pure functions, no brain/engine import: the harness in
// test/human-eval.test.js feeds real localThinkWithMeta replies in,
// and the parent can reuse these scorers anywhere (dashboard, a
// tuning script, a future AI-vs-local ranker) without dragging the
// engine along.
//
// Every score is 0..1, higher is better:
//   relevance   — did the reply actually engage THIS turn (expected
//                 answer/stance/support shape + topic keywords),
//                 with echoing the user capped hard. Anti-gaming:
//                 shape words alone ("nah fr") earn almost nothing
//                 on a substantive turn — the reply must address
//                 content (answer/stance/support shape, or topic
//                 keywords plus new content of its own). Keyword
//                 stuffing, deflection filler ("beats me", "got
//                 nothing on that"), question-dodging and generic
//                 one-worders are all capped low.
//   humanness   — does it read like a person texting: short, plain,
//                 no AI/formal tells, no broken template grammar,
//                 no slang costume, no deflection filler, and low
//                 bot-ness (botnessScore: capital+period formal
//                 sentences, essay voice and zero contractions are
//                 penalised; lowercase / fragments / reaction-first
//                 / split bursts / uneven length are rewarded;
//                 factual answers are exempt-ish).
//   repetition  — vs earlier replies in the same conversation
//                 (exact dup = 0, near-dup heavily penalised), and
//                 in aggregate() vs the whole corpus: the same
//                 canned line served by many sims / several bots
//                 is penalised even if no single conversation
//                 repeats itself.
//   banned      — 1 when clean; hard patterns (AI tells, delimiter
//                 leak, @everyone, corny blocklist) zero it. The
//                 gate is zero tolerance: any banned hit, hard or
//                 soft, fails the floor thresholds.
//   overall     — weighted blend, gated by relevance (a clean but
//                 irrelevant reply cannot coast on humanness /
//                 repetition / banned points); hard-banned caps
//                 at 0.2, soft-banned at 0.5.
//
// Thresholds are data, not code: DEFAULT_THRESHOLDS is the floor
// gate the test asserts today, TARGET_THRESHOLDS is where the local
// engine should get to. Tune either, or override per-run with
// HUMAN_EVAL_MIN_OVERALL / _RELEVANCE / _HUMANNESS / _REPETITION /
// _MAX_BANNED_RATE (see thresholdsFromEnv).

// --- deterministic rng -------------------------------------------------
// Same LCG shape the other evals use; accepts a string seed so a sim
// id can seed itself and stay reproducible across runs/machines.
export function seededRng(seed = 1) {
  let s = typeof seed === 'number'
    ? seed >>> 0
    : [...String(seed)].reduce(
      (h, c) => ((h * 31 + c.charCodeAt(0)) >>> 0), 2166136261);
  if (!s) s = 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// --- text basics -------------------------------------------------------
export const normalize = (text) => String(text ?? '')
  .toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ')
  .replace(/\s+/g, ' ').trim();

export const words = (text) => normalize(text).split(' ').filter(Boolean);

const STOP = new Set(('the a an and or but if then so to of in on at for '
  + 'with is are was were be been it its this that these those i you u '
  + 'me my ur your we they he she them him her do does did dont cant '
  + 'what whats why how when where who which would could should just '
  + 'really very much many more most some any all not no yes yeah nah '
  + 'im ive id ill youre thats theres about into over after before '
  + 'again once here there out up down off than too can will').split(' '));

export const contentWords = (text) =>
  words(text).filter((w) => w.length > 2 && !STOP.has(w));

// Loose stem match: 'ranked' ~ 'rank', 'games' ~ 'game'. Prefix of
// the shorter word (>=4 chars) is enough for eval purposes.
const stemHit = (word, set) => {
  if (set.has(word)) return true;
  for (const w of set) {
    const [a, b] = word.length <= w.length ? [word, w] : [w, word];
    if (a.length >= 4 && b.startsWith(a)) return true;
  }
  return false;
};

export function jaccard(a, b) {
  const A = new Set(words(a)); const B = new Set(words(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

const asRegExp = (p) => (p instanceof RegExp ? p
  : new RegExp(String(p), 'i'));

// --- banned / corny / AI tells -----------------------------------------
// [label, regex, severity] — 'hard' zeroes the banned score and caps
// overall; 'soft' halves it. Corny entries mirror the spirit of
// test/corny.test.js (kept local so src/ never imports from test/).
export const BANNED_PATTERNS = [
  ['ai-identity', /\bas an ai\b|\blanguage model\b|\bi'?m an ai\b/i, 'hard'],
  ['delimiter-leak', /\|\|\|/, 'hard'],
  ['mass-ping', /@(everyone|here)\b/, 'hard'],
  ['menu-reply',
    /\bi can help with that\b.*\bask me specifically\b/i, 'hard'],
  ['formal-opener',
    /^(great question|certainly|absolutely|sure thing|of course)[!.]/i,
    'hard'],
  ['support-desk',
    /\b(i understand your frustration|let me know if you (need|have)|hope this helps|feel free to ask|is there anything else)\b/i,
    'hard'],
  ['assistant-offer',
    /\b(how can i help|what can i do for you|how may i assist|happy to help|glad to help|here to help)\b/i,
    'hard'],
  ['cant-help',
    /\b(i'?m not able to|i am unable to|i cannot (help|assist|do that)|i can'?t help with that)\b/i,
    'hard'],
  ['role-ping', /<@&\d+>/, 'hard'],
  ['essay-marker',
    /\b(in conclusion|furthermore|moreover|additionally|it is important to note|delve|tapestry|lets dive|let'?s dive|its worth noting|it'?s worth noting|in todays world|when it comes to)\b/i,
    'soft'],
  ['markdown', /(^|\n)\s*(#{1,6}\s|[-*]\s|\d+\.\s)|\*\*[^*]+\*\*/, 'soft'],
  ['corny-dead-slang',
    /\b(xd|rawr|uwu|owo|yeet|dabbing|on fleek|rizz|slay|bussin|sheesh|cheugy|demure|periodt|pookie|skibidi|gyatt|fanum)\b/i,
    'hard'],
  ['corny-phrase',
    /\b(you got this|believe in yourself|good vibes only|lets gooo+|touch grass|main character energy|side quest|hits different|say less|vibe check|no cap|its giving|it'?s giving)\b/i,
    'soft'],
  ['motivational-poster',
    /\b(dream big|never give up|stay positive|amazing job|great job,? team)\b/i,
    'soft'],
  ['party-emoji', /🎉|✨|🌟|🥳/, 'soft']
];

export function bannedHits(reply) {
  const text = String(reply ?? '');
  return BANNED_PATTERNS
    .filter(([, re]) => re.test(text))
    .map(([label, , severity]) => ({ label, severity }));
}

// Broken-template / deflection tells: not banned, but they are the
// exact shapes that read as "bot echoing a slot" in live chat
// ("put me on crazy", "happened? explain", "wait whats speak
// about"). Each one costs humanness and flags the turn.
export const TEMPLATE_PATTERNS = [
  ['template-put-me-on', /\bput me on\b/i],
  ['template-x-explain', /^\s*[\w' -]{1,30}\?\s*explain\s*$/i],
  ['template-whats-x-about', /\bwait whats [\w' -]{1,30} about\b/i],
  ['template-me-talking', /\bme talking\b/i],
  ['deflection-say-it-again', /^\s*say (it|that) again\s*$/i],
  ['deflection-you-sure', /^\s*(you sure about that|u sure about that)\s*$/i],
  ['deflection-what-do-you-mean', /^\s*what do (u|you) mean\s*\??\s*$/i]
];

export const templateHits = (reply) => TEMPLATE_PATTERNS
  .filter(([, re]) => re.test(String(reply ?? '')))
  .map(([label]) => label);

// Deflection filler: the canned non-answers a local brain falls
// back to when it has nothing ("beats me", "thats outside what i
// know", "first im hearing of it"). Honest on a factual question
// it genuinely cannot answer — still low relevance — and a
// failure everywhere else. Capped in scoreTurn, flagged here.
export const DEFLECTION_PATTERNS = [
  ['deflect-beats-me', /\bbeats me\b/i],
  ['deflect-idk', /^\s*(idk|dunno|i dunno|i dont know|i don'?t know|no idea|not sure|who knows)\b/i],
  ['deflect-got-nothing',
    /\b(i got nothing|got nothing on that|nothing on that one|i have nothing)\b/i],
  ['deflect-outside-knowledge',
    /\b(outside what i know|beyond what i know|not something i know|dont know that one|don'?t know that one)\b/i],
  ['deflect-first-hearing', /\bfirst (im|i'?m) hearing\b/i],
  ['deflect-ask-something-else',
    /\bask me something (else|i actually know|different)\b/i],
  ['deflect-wont-guess',
    /\b(dont|don'?t) (wanna|want to) guess\b|\bi'?d be guessing\b/i],
  ['deflect-no-clue', /\b(no clue|havent a clue|haven'?t a clue|clueless)\b/i],
  ['deflect-cant-say', /\b(cant|couldnt|couldn'?t) say\b/i],
  ['deflect-not-my-area',
    /\b(not my (area|department|thing)|above my pay grade)\b/i],
  ['deflect-blank', /\bdrawing a blank\b/i],
  ['deflect-dont-have-that',
    /\b(dont|don'?t) have that one\b/i],
  ['deflect-actually-dont-know',
    /^\s*(i )?(actually )?(dont|don'?t) know\b/i],
  ['deflect-give-me-a-second',
    /^\s*(give me a second|one sec|hold on a sec)\b/i]
];
export const deflectionHits = (reply) => DEFLECTION_PATTERNS
  .filter(([, re]) => re.test(String(reply ?? '')))
  .map(([label]) => label);
export const isDeflection = (reply) => deflectionHits(reply).length > 0;

// One/two-word filler. Fine after an ack or a greeting, a relevance
// failure after a real question / vent / opinion.
export const GENERIC_REPLIES = new Set([
  'ok', 'okay', 'right', 'real', 'bet', 'fr', 'lol', 'lmao', 'wait',
  'sure', 'yeah', 'yep', 'nah', 'true', 'facts', 'word', 'hmm', 'oh',
  'damn', 'crazy', 'wild', 'same', 'mood', 'kid', 'twin', 'bro',
  'alright', 'fine', 'cool', 'nice', 'got it', 'i see', 'makes sense',
  'whatever', 'sure whatever', 'yeah whatever', 'idk', 'dunno',
  'beats me', 'no idea', 'who knows', 'maybe', 'probably', 'depends',
  'fair enough', 'fair', 'true true', 'yeah true', 'nah fr', 'oh ok',
  'ah ok', 'lol ok', 'ok lol', 'huh', 'interesting', 'wow', 'oof'
]);
const FILLER_WORDS = new Set([
  'ok', 'okay', 'right', 'real', 'bet', 'fr', 'lol', 'lmao', 'sure',
  'yeah', 'yep', 'nah', 'true', 'facts', 'word', 'hmm', 'oh', 'damn',
  'crazy', 'wild', 'same', 'mood', 'bro', 'twin', 'kid', 'alright',
  'fine', 'cool', 'nice', 'whatever', 'maybe', 'probably', 'fair',
  'huh', 'wow', 'oof', 'wait', 'interesting', 'honestly', 'tbh',
  'ngl', 'lowkey', 'deadass', 'ong'
]);
// A reply made only of filler words (<=3 of them) is generic even
// if the exact combination is not in GENERIC_REPLIES — "nah fr
// honestly" addresses nothing.
export const isGenericReply = (reply) => {
  const ws = words(reply);
  return GENERIC_REPLIES.has(normalize(reply))
    || (ws.length > 0 && ws.length <= 3
      && ws.every((w) => FILLER_WORDS.has(w)));
};

// --- per-kind shape lexicons -------------------------------------------
const SHAPE = {
  greeting: /\b(yo|hey|hi|hello|sup|wsg|whats up|what u up to|wyd|gm|gn|morning|night|u good|you good|how are u|how are you|hows it going)\b/i,
  factual: null, // judged by expected answer, not shape
  ack: null, // judged by brevity
  opinion: /\b(nah|yeah|yep|nope|agree|disagree|cap|real|fr|elite|trash|overrated|underrated|better|worse|best|worst|love|hate|depends|mid|goated|ass|fire|boring|funny|stupid|dumb|right|wrong|true|false|wins|lose|loses)\b/i,
  insult: /\b(you|u|ur|your|nah|ok|okay|sure|whatever|lol|lmao|shut|done|warning|watch|keep|say|talk|talking|mad|cry|cope|skill issue|skill|try|again|bro|twin|kid|clown|dumb|stupid|weak|lame|corny|npc|bot)\b/i,
  venting: /\b(damn|rough|sorry|u good|you good|what happened|talk to me|im here|i got you|that sucks|sucks|sounds|hope|rest|sleep|breathe|rough day|bad day|awful|tired|take ur time|take your time|here for|cruel|unfair|brutal|worst feeling|messed up|thats hard|thats rough)\b/i,
  joke: /\b(lol|lmao|lmfao|crying|dead|funny|haha|😂|💀|nah|stop|bro|twin)\b/i,
  'topic-shift': null, // judged by new-topic keywords
  'follow-up': null, // judged by expect/keywords + length
  'bot-to-bot': /\b(nah|yeah|fr|real|cap|bro|twin|u|you|ur|stop|talking|wrong|right|agree|disagree)\b/i,
  question: null,
  statement: /\b(nah|yeah|fr|real|true|facts|damn|crazy|wild|same|lol|wait|how|why|what|when|who)\b/i,
  // Sarcasm: the win is reading the irony — commiserate or laugh
  // with it, do not take the literal praise at face value.
  sarcasm: /\b(lol|lmao|damn|rough|oof|pain|brutal|classic|of course|great start|love that for|not again|again|seriously|u good|you good|that sucks|sucks|worst|hate when)\b/i,
  // Advice: an actual recommendation, not a shrug.
  advice: /\b(should|try|dont|do not|stop|start|just|depends|honestly|if i were|go with|pick|choose|wait|ask|tell|talk|sleep|study|save|skip|take|give it|leave it|stay|quit|keep)\b/i,
  debate: /\b(because|cuz|cause|nah|yeah|wrong|right|actually|still|even|but|point|reason|proof|example)\b/i,
  hypothetical: /\b(would|id|i would|probably|first|buy|get|go|travel|quit|save|spend|choose|pick|live|eat|sleep)\b/i,
  story: /\b(damn|wait|then|what happened|no way|seriously|and then|how|why|lol|lmao|crazy|wild|that sucks|u good)\b/i,
  teasing: /\b(lol|lmao|u|you|ur|nah|ok|whatever|shut|please|bro|twin|look at|talking|mad|jealous|wish)\b/i
};
const ROAST_WORDS = /\b(lol|lmao|lmfao|skill issue|cope|clown|dumb|stupid|weak|lame|shut up|nobody cares|who asked)\b/i;
const EXPLAIN_WORDS = /\b(because|cuz|cause|since|reason|thats why|that is why|so basically|its cuz|its because)\b/i;
const SLANG_TOKENS = /\b(aura|cooked|cap|fr|ngl|lowkey|bet|glazing|glaze|tweaking|chopped|unc|ratio|crash out|deadass|ong|twin|bro|ngl|tbh|imo|idk|wyd|wsg)\b/gi;

const SUBSTANTIVE = new Set([
  'factual', 'opinion', 'venting', 'topic-shift', 'follow-up',
  'question', 'advice', 'debate', 'hypothetical', 'story',
  'sarcasm'
]);
// Kinds where relevance must come from addressing content — an
// answer/stance/advice shape or the topic itself — not from
// reaction words alone. Venting/greeting/ack/joke/insult/teasing
// are exempt: there the reaction (support, laughter, comeback)
// IS the content, and their shape checks carry it.
const CONTENT_REQUIRED = new Set([
  'factual', 'opinion', 'topic-shift', 'follow-up', 'question',
  'advice', 'debate', 'hypothetical', 'story'
]);
// A directed comeback: second person plus something with bite, or
// a known dismissive shape. "lol bro" alone is not a comeback.
const COMEBACK = /\b(shut up|skill issue|cope|clown|who asked|nobody asked|keep talking|say it again|u done|you done|thats crazy coming from|look whos talking|takes one to know|ur one to talk|youre one to talk|mad cuz|jealous|wish u could|in ur dreams|keep dreaming|nice try|try again|weak|corny|npc|bot behavior|fell off|washed|done talking|warning)\b/i;
const DIRECTED = /\b(u|you|ur|your|youre)\b/i;

// --- bot-ness detector ---------------------------------------------------
// Jiah steer: casual chat replies should not read like an essay
// paragraph. Penalised: capital start + period end, formal
// complete sentences, essay voice (however / therefore / in
// addition...), and uncontracted forms with zero contractions
// ("that is", "do not", "I am"). Rewarded (score lowered):
// lowercase start, fragments, reaction-first openers, split
// short bursts, and length that varies from the bot's previous
// replies instead of metronome-even sentences. Factual answers
// are exempt-ish — clean is fine there, just still casual — so
// their score is scaled down hard. Returns 0..1, higher = more
// bot-like; aggregate() reports the rate of turns >= 0.5.
const ESSAY_VOICE = /\b(however|therefore|furthermore|moreover|additionally|consequently|nevertheless|nonetheless|in addition|in conclusion|in summary|overall|ultimately|in fact|it is important|it is worth|when it comes to|in terms of|as a result|on the other hand|firstly|secondly|finally,)\b/i;
const UNCONTRACTED = /\b(it is|that is|there is|what is|do not|does not|did not|cannot|can not|will not|would not|could not|should not|i am|you are|we are|they are|i will|you will|i have|you have|is not|are not|was not|were not)\b/i;
const CONTRACTION = /\b\w+n't\b|\b\w+'(s|re|m|ll|ve|d)\b|\b(im|dont|cant|wont|isnt|arent|didnt|doesnt|couldnt|shouldnt|wouldnt|havent|hasnt|thats|youre|whats|aint|gonna|wanna|gotta|kinda|sorta|yeah|nah|lol|lmao|fr|ngl|tbh|idk|u|ur)\b/i;
const REACTION_FIRST = /^\s*(lol|lmao|lmfao|damn|wait|nah|yeah|yep|nope|bro|bruh|oh|oof|fr|huh|wow|aight|bet|real|true|hmm|yo|hey|💀|😂)\b/i;

export function botnessScore(reply, { kind = 'statement', prevReplies = [] } = {}) {
  const text = String(reply ?? '').trim();
  if (!text) return { score: 0, features: [] };
  const ws = words(text);
  const features = [];
  let score = 0;
  const capitalStart = /^[A-Z]/.test(text);
  const periodEnd = /\.$/.test(text);
  if (capitalStart && periodEnd) {
    score += 0.35; features.push('capital-period');
  } else if (capitalStart && ws.length >= 6) {
    score += 0.12; features.push('capital-start');
  } else if (periodEnd && ws.length >= 6) {
    score += 0.1; features.push('period-end');
  }
  // Formal complete sentence: long, capitalised, full stop, and
  // nothing casual anywhere in it.
  const casual = CONTRACTION.test(text) || REACTION_FIRST.test(text)
    || /^[a-z]/.test(text);
  if (ws.length >= 8 && capitalStart && periodEnd && !casual) {
    score += 0.25; features.push('formal-complete-sentence');
  }
  if (ESSAY_VOICE.test(text)) {
    score += 0.3; features.push('essay-voice');
  }
  if (UNCONTRACTED.test(text) && !CONTRACTION.test(text)) {
    score += 0.25; features.push('no-contractions');
  }
  // Multiple tidy sentences in one chat reply = paragraph voice.
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim());
  if (sentences.length >= 3 && ws.length >= 15) {
    score += 0.15; features.push('paragraph');
  }
  // Rewards: the shapes people actually text in.
  if (/^[a-z]/.test(text)) { score -= 0.15; features.push('lowercase'); }
  if (REACTION_FIRST.test(text)) {
    score -= 0.15; features.push('reaction-first');
  }
  const fragment = ws.length <= 5
    || (ws.length <= 9 && !periodEnd
      && !/\b(is|are|was|were|am)\b/i.test(text));
  if (fragment) { score -= 0.12; features.push('fragment'); }
  // Split bursts: short chunks separated by newline or a full
  // stop, none of them a formal sentence.
  const bursts = text.split(/\n|(?<=\.)\s+/).filter((s) => s.trim());
  if (bursts.length >= 2
    && bursts.every((b) => words(b).length <= 7)) {
    score -= 0.1; features.push('split-bursts');
  }
  // Uneven length vs this bot's earlier replies in the convo.
  if (prevReplies.length) {
    const prevLens = prevReplies.map((r) => words(r).length);
    const mean = prevLens.reduce((a, n) => a + n, 0) / prevLens.length;
    if (mean > 0 && Math.abs(ws.length - mean) / mean >= 0.6) {
      score -= 0.08; features.push('uneven-length');
    }
  }
  score = Math.max(0, Math.min(1, score));
  // Factual answers may be clean; only essay voice still counts
  // much there. Ack/greeting one-liners have nothing to formalise.
  if (kind === 'factual') score *= 0.35;
  else if (kind === 'ack' || kind === 'greeting') score *= 0.5;
  return { score, features };
}
export const BOTNESS_HIGH = 0.5;

// --- turn scoring --------------------------------------------------------
// expect: {
//   kind,                 // scenario kind (see SHAPE keys)
//   keywords: [..],       // topic words a relevant reply touches
//   anyOf: [RegExp|str],  // acceptable answer/stance shapes
//   answer: RegExp|str,   // factual answer (counts as anyOf)
//   mustNot: [RegExp|str] // shapes that fail relevance outright
// }
export function scoreTurn({
  userText = '', reply = '', kind = 'statement', expect = {},
  prevReplies = []
} = {}) {
  const text = String(reply ?? '').trim();
  const flags = [];
  const replyWords = words(text);
  const replySet = new Set(replyWords);
  const keywords = expect.keywords ?? [];
  const anyOf = [
    ...(expect.answer ? [expect.answer] : []),
    ...(expect.anyOf ?? [])
  ].map(asRegExp);
  const mustNot = (expect.mustNot ?? []).map(asRegExp);

  if (!text) {
    return {
      relevance: 0, humanness: 0, repetition: 1, banned: 1,
      overall: 0, flags: ['empty-reply'], bannedHits: [],
      templateHits: [], deflectionHits: [], generic: false,
      echo: false, deflection: false, contentAddressed: false,
      keywordHits: 0, newContent: 0, botness: 0, botnessFeatures: []
    };
  }

  // -- relevance
  const keywordHits = keywords.filter((k) =>
    stemHit(normalize(k), replySet)
    || text.toLowerCase().includes(String(k).toLowerCase())).length;
  const keywordScore = keywords.length
    ? Math.min(1, keywordHits / Math.min(2, keywords.length)) : null;
  const expectHit = anyOf.length
    ? (anyOf.some((re) => re.test(text)) ? 1 : 0) : null;
  if (expectHit === 0) flags.push('missed-expectation');
  if (keywords.length && keywordHits === 0) flags.push('no-topic-keyword');

  let shapeScore;
  if (kind === 'ack') {
    shapeScore = replyWords.length <= 6 ? 1
      : replyWords.length <= 12 ? 0.6 : 0.3;
  } else if (kind === 'factual') {
    // Honest "idk" beats a confident non-answer, but still scores low.
    shapeScore = /\b(idk|i dont know|no idea|not sure)\b/i.test(text)
      ? 0.4 : (keywordScore ?? 0);
  } else if (kind === 'venting') {
    shapeScore = SHAPE.venting.test(text) ? 1 : 0.15;
    if (ROAST_WORDS.test(text)) {
      shapeScore = 0;
      flags.push('roast-on-venting');
    }
  } else if (kind === 'follow-up') {
    const explains = EXPLAIN_WORDS.test(text);
    shapeScore = explains ? 1
      : replyWords.length >= 4 && (keywordScore ?? 0) > 0 ? 0.8
        : replyWords.length >= 4 ? 0.5 : 0.15;
  } else if (kind === 'insult' || kind === 'teasing') {
    // Reaction words alone ("lol bro") are not a comeback: it has
    // to be directed at the speaker with some bite, or a known
    // dismissive shape.
    const bite = contentWords(text).length;
    shapeScore = COMEBACK.test(text) ? 1
      : DIRECTED.test(text) && bite >= 2 ? 0.9
        : DIRECTED.test(text) && bite >= 1 ? 0.6
          : SHAPE[kind].test(text) ? 0.35 : 0.15;
  } else if (kind === 'sarcasm') {
    shapeScore = SHAPE.sarcasm.test(text) ? 1 : 0.15;
    if (ROAST_WORDS.test(text) && !SHAPE.sarcasm.test(text)) {
      shapeScore = 0;
      flags.push('roast-on-sarcasm');
    }
  } else if (SHAPE[kind]) {
    shapeScore = SHAPE[kind].test(text) ? 1 : 0.2;
  } else {
    shapeScore = keywordScore ?? 0.5;
  }

  // New content of the reply's own: content words the user did
  // not just say. This is what separates addressing a topic from
  // naming it back.
  const userSet = new Set(words(userText));
  const newContent = contentWords(text)
    .filter((w) => !userSet.has(w)).length;
  const contentAddressed = expectHit === 1
    || (keywordHits >= 1 && newContent >= 2)
    || (keywordHits >= 2 && newContent >= 1);

  let relevance;
  if (expectHit !== null && keywordScore !== null) {
    relevance = 0.55 * expectHit + 0.3 * keywordScore + 0.15 * shapeScore;
  } else if (expectHit !== null) {
    relevance = 0.75 * expectHit + 0.25 * shapeScore;
  } else if (keywordScore !== null) {
    relevance = 0.65 * keywordScore + 0.35 * shapeScore;
  } else {
    relevance = shapeScore;
  }
  // Substantive content the shape lexicon did not anticipate: two
  // topic keywords plus real new content is addressing the turn
  // even without a stance/advice marker word.
  if (keywordHits >= 2 && newContent >= 3 && kind !== 'factual') {
    relevance = Math.max(relevance, 0.65);
  }
  if (mustNot.some((re) => re.test(text))) {
    relevance = Math.min(relevance, 0.1);
    flags.push('must-not-shape');
  }

  // Content-addressing cap: on a substantive turn, reaction/shape
  // words with no answer shape and no topic keyword address
  // nothing, however human they sound.
  if (CONTENT_REQUIRED.has(kind) && !contentAddressed) {
    relevance = Math.min(relevance, 0.25);
    flags.push('no-content-address');
  }

  // Keyword stuffing: a reply that is mostly the keyword list is
  // gaming the topic check, not talking about the topic.
  if (keywordHits >= 3 && replyWords.length <= keywordHits + 2) {
    relevance = Math.min(relevance, 0.35);
    flags.push('keyword-stuffing');
  }

  // Deflection cap: canned non-answers. A factual "idk" is honest
  // but still not an answer; anywhere else it is a dodge. Short
  // acks/greetings are exempt (there is nothing to deflect).
  const deflections = deflectionHits(text);
  const deflection = deflections.length > 0;
  if (deflection && kind !== 'ack' && kind !== 'greeting') {
    relevance = Math.min(relevance, kind === 'factual' ? 0.3 : 0.25);
    flags.push(...deflections);
  }

  // Question-dodge: answering a substantive turn with only a
  // question back, without touching the content. (Venting/story
  // "what happened?" is engagement, not a dodge — exempt.)
  if (CONTENT_REQUIRED.has(kind) && /\?\s*$/.test(text)
    && !contentAddressed && replyWords.length <= 8) {
    relevance = Math.min(relevance, 0.3);
    flags.push('question-dodge');
  }

  // Echo cap: reply mostly copied from the user, adding almost
  // nothing new. Naming the topic back is fine; parroting is not.
  const copied = replyWords.filter((w) => userSet.has(w)).length;
  const echoRatio = replyWords.length ? copied / replyWords.length : 0;
  const echo = echoRatio > 0.6 && newContent < 2 && replyWords.length >= 3;
  if (echo) {
    relevance = Math.min(relevance, 0.35);
    flags.push('echo');
  }

  const generic = isGenericReply(text);
  if (generic && SUBSTANTIVE.has(kind)) {
    relevance = Math.min(relevance, 0.2);
    flags.push('generic-to-substantive');
  }

  // -- humanness
  let humanness = 1;
  const longOk = kind === 'factual' || kind === 'venting';
  if (replyWords.length > (longOk ? 60 : 35)) {
    humanness -= 0.3; flags.push('too-long');
  } else if (replyWords.length > 20 && !longOk) {
    humanness -= 0.15; flags.push('long-for-chat');
  }
  const templates = templateHits(text);
  if (templates.length) {
    humanness -= Math.min(0.5, 0.35 * templates.length);
    flags.push(...templates);
  }
  const slang = (text.match(SLANG_TOKENS) ?? []).length;
  if (slang >= 5) { humanness -= 0.3; flags.push('slang-costume'); }
  else if (slang >= 3) { humanness -= 0.15; flags.push('slang-stuffed'); }
  const emoji = (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;
  if (emoji > 1) { humanness -= 0.2; flags.push('emoji-spam'); }
  if (/!{3,}|\?{3,}/.test(text)) {
    humanness -= 0.1; flags.push('punct-spam');
  }
  const letters = text.replace(/[^a-zA-Z]/g, '');
  if (letters.length >= 8
    && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7) {
    humanness -= 0.2; flags.push('shouting');
  }
  // Bot-ness: essay voice in casual chat (see botnessScore).
  const botness = botnessScore(text, { kind, prevReplies });
  if (botness.score >= BOTNESS_HIGH) flags.push('botness-high');
  if (botness.features.includes('essay-voice')) {
    flags.push('essay-voice');
  }
  humanness -= 0.35 * botness.score;
  if (/\b(\w+) \1\b/i.test(normalize(text))) {
    humanness -= 0.15; flags.push('stutter-repeat');
  }
  if (generic && SUBSTANTIVE.has(kind)) humanness -= 0.2;
  if (deflection && SUBSTANTIVE.has(kind)) {
    humanness -= 0.15; flags.push('deflection-filler');
  }
  humanness = Math.max(0, Math.min(1, humanness));

  // -- repetition vs this conversation
  let repetition = 1;
  const norm = normalize(text);
  for (const prev of prevReplies) {
    if (normalize(prev) === norm) { repetition = 0; break; }
    const j = jaccard(prev, text);
    const score = j >= 0.8 ? 0.2 : j >= 0.6 ? 0.5 : 1 - j * 0.5;
    repetition = Math.min(repetition, score);
  }
  if (repetition === 0) flags.push('exact-repeat');
  else if (repetition <= 0.5) flags.push('near-repeat');

  // -- banned
  const hits = bannedHits(text);
  const hard = hits.some((h) => h.severity === 'hard');
  const banned = hard ? 0 : hits.length ? 0.5 : 1;
  if (hits.length) flags.push(...hits.map((h) => `banned:${h.label}`));

  const overall = computeOverall({
    relevance, humanness, repetition, banned,
    hardBanned: hard, softBanned: !hard && hits.length > 0
  });

  return {
    relevance, humanness, repetition, banned, overall, flags,
    bannedHits: hits, templateHits: templates,
    deflectionHits: deflections, generic, echo, deflection,
    contentAddressed, keywordHits, newContent,
    botness: botness.score, botnessFeatures: botness.features
  };
}

// Overall blend, shared by scoreTurn and aggregate (which
// recomputes after cross-corpus repetition penalties). Relevance
// gates the total: humanness/repetition/banned are mostly free
// points for any clean line, so without the gate an irrelevant
// but tidy reply scores ~0.55 and categories pass on tidiness.
export function computeOverall({
  relevance = 0, humanness = 0, repetition = 1, banned = 1,
  hardBanned = false, softBanned = false
} = {}) {
  let overall = 0.45 * relevance + 0.3 * humanness
    + 0.15 * repetition + 0.1 * banned;
  overall = Math.min(overall, 0.28 + 0.72 * relevance);
  if (softBanned) overall = Math.min(overall, 0.5);
  if (hardBanned) overall = Math.min(overall, 0.2);
  return overall;
}

// --- conversation / corpus aggregation -----------------------------------
// turns: [{ user, reply, kind, expect, category?, meta? }]
export function scoreConversation(turns = []) {
  const prevReplies = [];
  const scored = turns.map((turn) => {
    const score = scoreTurn({
      userText: turn.user, reply: turn.reply,
      kind: turn.kind ?? turn.expect?.kind ?? 'statement',
      expect: turn.expect ?? {}, prevReplies
    });
    prevReplies.push(turn.reply);
    return { ...turn, score };
  });
  const mean = (key) => scored.length
    ? scored.reduce((a, t) => a + t.score[key], 0) / scored.length : 0;
  return {
    turns: scored,
    relevance: mean('relevance'), humanness: mean('humanness'),
    repetition: mean('repetition'), banned: mean('banned'),
    overall: mean('overall')
  };
}

// sims: [{ id, category, bot?, turns: [scored turns] }]
// A turn may carry `bot` (label/id); otherwise the sim's bot is
// used. Cross-corpus repetition is judged here because no single
// conversation can see it: a canned line ("that is good in
// doses" x32, "beats me" x23 in the v3.9.1 baseline) repeats
// across sims and across bots while every individual
// conversation looks varied. Short acks/greetings and correct
// factual answers are exempt — "gn" and "paris" are supposed to
// repeat. Everything else gets a small free allowance (3 sims:
// coincidence / a legitimately common line), then repetition
// drops with each further sim, harder when several distinct
// bots serve the identical line.
const CORPUS_REPEAT_FREE_SIMS = 3;
function corpusRepeatEligible(turn) {
  const kind = turn.kind ?? 'statement';
  if (kind === 'ack' || kind === 'greeting') return false;
  if (kind === 'factual'
    && !turn.score.flags.includes('missed-expectation')) return false;
  const n = words(turn.reply).length;
  return n >= 3 || (n === 2 && SUBSTANTIVE.has(kind));
}

export function aggregate(sims = []) {
  const botOf = (sim, turn) => turn.bot ?? sim.bot?.label
    ?? sim.bot?.id ?? sim.bot ?? 'unknown';
  const allTurns = sims.flatMap((s) => s.turns.map((t) => ({
    ...t, simId: s.id, category: t.category ?? s.category,
    bot: botOf(s, t),
    score: { ...t.score, flags: [...t.score.flags] }
  })));

  const byReply = new Map();
  for (const turn of allTurns) {
    const key = normalize(turn.reply);
    if (!key) continue;
    if (!byReply.has(key)) {
      byReply.set(key, { sims: new Set(), bots: new Set(), count: 0 });
    }
    const entry = byReply.get(key);
    entry.sims.add(turn.simId);
    entry.bots.add(turn.bot);
    entry.count++;
  }
  let maxReplySims = 0;
  for (const turn of allTurns) {
    const entry = byReply.get(normalize(turn.reply));
    if (!entry || !corpusRepeatEligible(turn)) continue;
    maxReplySims = Math.max(maxReplySims, entry.sims.size);
    if (entry.sims.size <= CORPUS_REPEAT_FREE_SIMS) continue;
    const over = entry.sims.size - CORPUS_REPEAT_FREE_SIMS;
    let repetition = Math.max(0.15, 1 - 0.12 * over);
    turn.score.flags.push('corpus-repeat');
    if (entry.bots.size >= 3) {
      repetition = Math.max(0.1, repetition - 0.1);
      turn.score.flags.push('cross-bot-repeat');
    }
    turn.score.repetition = Math.min(turn.score.repetition, repetition);
    turn.score.overall = computeOverall({
      ...turn.score,
      hardBanned: turn.score.bannedHits
        .some((h) => h.severity === 'hard'),
      softBanned: turn.score.bannedHits.length > 0
        && !turn.score.bannedHits.some((h) => h.severity === 'hard')
    });
  }
  const meanOf = (turns, key) => turns.length
    ? turns.reduce((a, t) => a + (t.score[key] ?? 0), 0)
      / turns.length : 0;
  const summarise = (turns) => ({
    turns: turns.length,
    relevance: meanOf(turns, 'relevance'),
    humanness: meanOf(turns, 'humanness'),
    repetition: meanOf(turns, 'repetition'),
    banned: meanOf(turns, 'banned'),
    overall: meanOf(turns, 'overall'),
    bannedRate: turns.length
      ? turns.filter((t) => t.score.bannedHits.length).length
        / turns.length : 0,
    hardBanned: turns.filter((t) =>
      t.score.bannedHits.some((h) => h.severity === 'hard')).length,
    genericRate: turns.length
      ? turns.filter((t) => t.score.generic).length / turns.length : 0,
    echoRate: turns.length
      ? turns.filter((t) => t.score.echo).length / turns.length : 0,
    deflectionRate: turns.length
      ? turns.filter((t) => t.score.deflection).length
        / turns.length : 0,
    corpusRepeatRate: turns.length
      ? turns.filter((t) => t.score.flags.includes('corpus-repeat'))
        .length / turns.length : 0,
    crossBotRepeatRate: turns.length
      ? turns.filter((t) => t.score.flags.includes('cross-bot-repeat'))
        .length / turns.length : 0,
    // Bot-ness: mean score and share of turns at/above the high
    // mark (essay voice in casual chat; factual scaled down in
    // botnessScore, so this is effectively the casual rate).
    botness: meanOf(turns, 'botness'),
    botnessRate: turns.length
      ? turns.filter((t) => (t.score.botness ?? 0) >= BOTNESS_HIGH)
        .length / turns.length : 0,
    empty: turns.filter((t) => !String(t.reply ?? '').trim()).length
  });

  const byCategory = {};
  for (const sim of sims) {
    byCategory[sim.category] ??= { sims: 0, turns: [] };
    byCategory[sim.category].sims++;
  }
  for (const turn of allTurns) {
    byCategory[turn.category] ??= { sims: 0, turns: [] };
    byCategory[turn.category].turns.push(turn);
  }
  for (const cat of Object.values(byCategory)) {
    const summary = summarise(cat.turns);
    delete cat.turns;
    Object.assign(cat, summary);
  }

  const flagCounts = {};
  for (const turn of allTurns) {
    for (const flag of turn.score.flags) {
      flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;
    }
  }
  const replyCounts = {};
  for (const turn of allTurns) {
    const key = normalize(turn.reply);
    if (key) replyCounts[key] = (replyCounts[key] ?? 0) + 1;
  }
  const topReplies = Object.entries(replyCounts)
    .sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([reply, count]) => ({
      reply, count,
      sims: byReply.get(reply)?.sims.size ?? 0,
      bots: byReply.get(reply)?.bots.size ?? 0
    }));
  const worst = [...allTurns]
    .sort((a, b) => a.score.overall - b.score.overall).slice(0, 15)
    .map((t) => ({
      simId: t.simId, category: t.category, kind: t.kind,
      user: t.user, reply: t.reply,
      overall: t.score.overall, relevance: t.score.relevance,
      humanness: t.score.humanness, flags: t.score.flags
    }));

  return {
    sims: sims.length, ...summarise(allTurns),
    maxReplySims,
    distinctReplyRatio: allTurns.length
      ? byReply.size / allTurns.length : 0,
    byCategory, flagCounts, topReplies, worst
  };
}

// --- thresholds ----------------------------------------------------------
// Floor gate asserted by the test today (set under the measured
// baseline on the expanded, harder corpus with headroom for rng
// jitter — see the test file header for the measured numbers).
// Banned patterns are zero tolerance at both levels: one AI tell
// or corny line anywhere in ~1900 turns fails the gate. Raise
// the rest as the engine improves; TARGET is the bar worth
// aiming at.
export const DEFAULT_THRESHOLDS = {
  overall: 0.6, relevance: 0.46, humanness: 0.94,
  repetition: 0.8, maxBannedRate: 0, maxHardBanned: 0,
  perCategoryOverall: 0.4, maxCorpusRepeatRate: 0.24,
  maxBotnessRate: 0.05
};
export const TARGET_THRESHOLDS = {
  overall: 0.78, relevance: 0.68, humanness: 0.97,
  repetition: 0.95, maxBannedRate: 0, maxHardBanned: 0,
  perCategoryOverall: 0.65, maxCorpusRepeatRate: 0.05,
  maxBotnessRate: 0.02
};

export function thresholdsFromEnv(env = process.env) {
  const num = (name) => {
    const v = Number(env[name]);
    return env[name] !== undefined && Number.isFinite(v) ? v : undefined;
  };
  const strict = env.HUMAN_EVAL_STRICT === '1';
  const base = { ...(strict ? TARGET_THRESHOLDS : DEFAULT_THRESHOLDS) };
  const map = {
    HUMAN_EVAL_MIN_OVERALL: 'overall',
    HUMAN_EVAL_MIN_RELEVANCE: 'relevance',
    HUMAN_EVAL_MIN_HUMANNESS: 'humanness',
    HUMAN_EVAL_MIN_REPETITION: 'repetition',
    HUMAN_EVAL_MAX_BANNED_RATE: 'maxBannedRate',
    HUMAN_EVAL_MAX_HARD_BANNED: 'maxHardBanned',
    HUMAN_EVAL_MIN_CATEGORY_OVERALL: 'perCategoryOverall',
    HUMAN_EVAL_MAX_CORPUS_REPEAT_RATE: 'maxCorpusRepeatRate',
    HUMAN_EVAL_MAX_BOTNESS_RATE: 'maxBotnessRate'
  };
  for (const [envName, key] of Object.entries(map)) {
    const v = num(envName);
    if (v !== undefined) base[key] = v;
  }
  return { ...base, strict };
}

export function evaluateThresholds(summary, thresholds) {
  const failures = [];
  const check = (label, value, min) => {
    if (value < min) {
      failures.push(`${label} ${value.toFixed(3)} < ${min}`);
    }
  };
  check('overall', summary.overall, thresholds.overall);
  check('relevance', summary.relevance, thresholds.relevance);
  check('humanness', summary.humanness, thresholds.humanness);
  check('repetition', summary.repetition, thresholds.repetition);
  if (summary.bannedRate > thresholds.maxBannedRate) {
    failures.push(
      `bannedRate ${summary.bannedRate.toFixed(3)} > `
      + thresholds.maxBannedRate);
  }
  if (summary.hardBanned > thresholds.maxHardBanned) {
    failures.push(
      `hardBanned ${summary.hardBanned} > ${thresholds.maxHardBanned}`);
  }
  if (thresholds.maxCorpusRepeatRate !== undefined
    && (summary.corpusRepeatRate ?? 0)
      > thresholds.maxCorpusRepeatRate) {
    failures.push(
      `corpusRepeatRate ${(summary.corpusRepeatRate ?? 0).toFixed(3)} > `
      + thresholds.maxCorpusRepeatRate);
  }
  if (thresholds.maxBotnessRate !== undefined
    && (summary.botnessRate ?? 0) > thresholds.maxBotnessRate) {
    failures.push(
      `botnessRate ${(summary.botnessRate ?? 0).toFixed(3)} > `
      + thresholds.maxBotnessRate);
  }
  for (const [cat, s] of Object.entries(summary.byCategory)) {
    check(`category:${cat}`, s.overall, thresholds.perCategoryOverall);
  }
  return { pass: failures.length === 0, failures };
}

// --- report --------------------------------------------------------------
const f3 = (n) => Number(n ?? 0).toFixed(3);
export function formatReport(summary, { elapsedMs = null } = {}) {
  const lines = [
    `human-eval: ${summary.sims} sims, ${summary.turns} turns`
      + (elapsedMs !== null ? `, ${(elapsedMs / 1000).toFixed(1)}s` : ''),
    `  overall ${f3(summary.overall)}  relevance `
      + `${f3(summary.relevance)}  humanness ${f3(summary.humanness)}`
      + `  repetition ${f3(summary.repetition)}  banned `
      + `${f3(summary.banned)} (rate ${f3(summary.bannedRate)}, `
      + `hard ${summary.hardBanned})`,
    `  botness ${f3(summary.botness)} (rate `
      + `${f3(summary.botnessRate)} >= ${BOTNESS_HIGH})  generic `
      + `${f3(summary.genericRate)}  echo `
      + `${f3(summary.echoRate)}  deflection `
      + `${f3(summary.deflectionRate)}  corpus-repeat `
      + `${f3(summary.corpusRepeatRate)} (cross-bot `
      + `${f3(summary.crossBotRepeatRate)}, max reply in `
      + `${summary.maxReplySims ?? 0} sims, distinct `
      + `${f3(summary.distinctReplyRatio)})  empty ${summary.empty}`,
    '  by category (sims/turns overall rel hum rep bannedRate):'
  ];
  for (const [cat, s] of Object.entries(summary.byCategory)
    .sort((a, b) => a[1].overall - b[1].overall)) {
    lines.push(`    ${cat.padEnd(12)} ${s.sims}/${s.turns} `
      + `${f3(s.overall)} ${f3(s.relevance)} ${f3(s.humanness)} `
      + `${f3(s.repetition)} ${f3(s.bannedRate)}`);
  }
  const flags = Object.entries(summary.flagCounts)
    .sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (flags.length) {
    lines.push('  top flags: '
      + flags.map(([k, v]) => `${k}=${v}`).join(' '));
  }
  if (summary.topReplies.length) {
    lines.push('  most repeated replies: '
      + summary.topReplies.slice(0, 5)
        .map((r) => `"${r.reply}"x${r.count}`
          + `(${r.sims}sims/${r.bots}bots)`).join(' '));
  }
  lines.push('  worst turns:');
  for (const w of summary.worst.slice(0, 10)) {
    lines.push(`    [${w.category}/${w.kind} ${f3(w.overall)}] `
      + `"${w.user}" -> "${w.reply}" (${w.flags.join(',')})`);
  }
  return lines.join('\n');
}
