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
//                 with echoing the user capped hard.
//   humanness   — does it read like a person texting: short, plain,
//                 no AI/formal tells, no broken template grammar,
//                 no slang costume, no deflection filler.
//   repetition  — vs earlier replies in the same conversation
//                 (exact dup = 0, near-dup heavily penalised).
//   banned      — 1 when clean; hard patterns (AI tells, delimiter
//                 leak, @everyone, corny blocklist) zero it.
//   overall     — weighted blend; a hard-banned reply caps at 0.2.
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
  ['essay-marker',
    /\b(in conclusion|furthermore|moreover|additionally|it is important to note|delve|tapestry)\b/i,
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

// One/two-word filler. Fine after an ack or a greeting, a relevance
// failure after a real question / vent / opinion.
export const GENERIC_REPLIES = new Set([
  'ok', 'okay', 'right', 'real', 'bet', 'fr', 'lol', 'lmao', 'wait',
  'sure', 'yeah', 'yep', 'nah', 'true', 'facts', 'word', 'hmm', 'oh',
  'damn', 'crazy', 'wild', 'same', 'mood', 'kid', 'twin', 'bro',
  'alright', 'fine', 'cool', 'nice', 'got it', 'i see', 'makes sense'
]);
export const isGenericReply = (reply) =>
  GENERIC_REPLIES.has(normalize(reply));

// --- per-kind shape lexicons -------------------------------------------
const SHAPE = {
  greeting: /\b(yo|hey|hi|hello|sup|wsg|whats up|what u up to|wyd|gm|gn|morning|night|u good|you good|how are u|how are you|hows it going)\b/i,
  factual: null, // judged by expected answer, not shape
  ack: null, // judged by brevity
  opinion: /\b(nah|yeah|yep|nope|agree|disagree|cap|real|fr|elite|trash|overrated|underrated|better|worse|best|worst|love|hate|depends|mid|goated|ass|fire|boring|funny|stupid|dumb|right|wrong|true|false|wins|lose|loses)\b/i,
  insult: /\b(you|u|ur|your|nah|ok|okay|sure|whatever|lol|lmao|shut|done|warning|watch|keep|say|talk|talking|mad|cry|cope|skill issue|skill|try|again|bro|twin|kid|clown|dumb|stupid|weak|lame|corny|npc|bot)\b/i,
  venting: /\b(damn|rough|sorry|u good|you good|what happened|talk to me|im here|i got you|that sucks|sucks|sounds|hope|rest|sleep|breathe|rough day|bad day|awful|tired|take ur time|take your time|here for)\b/i,
  joke: /\b(lol|lmao|lmfao|crying|dead|funny|haha|😂|💀|nah|stop|bro|twin)\b/i,
  'topic-shift': null, // judged by new-topic keywords
  'follow-up': null, // judged by expect/keywords + length
  'bot-to-bot': /\b(nah|yeah|fr|real|cap|bro|twin|u|you|ur|stop|talking|wrong|right|agree|disagree)\b/i,
  question: null,
  statement: /\b(nah|yeah|fr|real|true|facts|damn|crazy|wild|same|lol|wait|how|why|what|when|who)\b/i
};
const ROAST_WORDS = /\b(lol|lmao|lmfao|skill issue|cope|clown|dumb|stupid|weak|lame|shut up|nobody cares|who asked)\b/i;
const EXPLAIN_WORDS = /\b(because|cuz|cause|since|reason|thats why|that is why|so basically|its cuz|its because)\b/i;
const SLANG_TOKENS = /\b(aura|cooked|cap|fr|ngl|lowkey|bet|glazing|glaze|tweaking|chopped|unc|ratio|crash out|deadass|ong|twin|bro|ngl|tbh|imo|idk|wyd|wsg)\b/gi;

const SUBSTANTIVE = new Set([
  'factual', 'opinion', 'venting', 'topic-shift', 'follow-up',
  'question'
]);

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
      templateHits: [], generic: false, echo: false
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
  } else if (SHAPE[kind]) {
    shapeScore = SHAPE[kind].test(text) ? 1 : 0.2;
  } else {
    shapeScore = keywordScore ?? 0.5;
  }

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
  if (mustNot.some((re) => re.test(text))) {
    relevance = Math.min(relevance, 0.1);
    flags.push('must-not-shape');
  }

  // Echo cap: reply mostly copied from the user, adding almost
  // nothing new. Naming the topic back is fine; parroting is not.
  const userSet = new Set(words(userText));
  const copied = replyWords.filter((w) => userSet.has(w)).length;
  const newContent = contentWords(text)
    .filter((w) => !userSet.has(w)).length;
  const echoRatio = replyWords.length ? copied / replyWords.length : 0;
  const echo = echoRatio > 0.65 && newContent < 2 && replyWords.length >= 3;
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
  if (/^[A-Z]/.test(text) && /\.$/.test(text) && replyWords.length >= 8) {
    humanness -= 0.1; flags.push('formal-sentence');
  }
  if (/\b(\w+) \1\b/i.test(normalize(text))) {
    humanness -= 0.15; flags.push('stutter-repeat');
  }
  if (generic && SUBSTANTIVE.has(kind)) humanness -= 0.2;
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

  let overall = 0.45 * relevance + 0.3 * humanness
    + 0.15 * repetition + 0.1 * banned;
  if (hard) overall = Math.min(overall, 0.2);

  return {
    relevance, humanness, repetition, banned, overall, flags,
    bannedHits: hits, templateHits: templates, generic, echo,
    keywordHits
  };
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

// sims: [{ id, category, turns: [scored turns from scoreConversation] }]
export function aggregate(sims = []) {
  const allTurns = sims.flatMap((s) => s.turns.map((t) => ({
    ...t, simId: s.id, category: t.category ?? s.category
  })));
  const meanOf = (turns, key) => turns.length
    ? turns.reduce((a, t) => a + t.score[key], 0) / turns.length : 0;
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
    .map(([reply, count]) => ({ reply, count }));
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
    byCategory, flagCounts, topReplies, worst
  };
}

// --- thresholds ----------------------------------------------------------
// Floor gate asserted by the test today (set under the measured
// v3.8.1 baseline with headroom for rng jitter — see the test file
// header for the measured numbers). Raise these as the engine
// improves; TARGET is the bar worth aiming at.
export const DEFAULT_THRESHOLDS = {
  overall: 0.78, relevance: 0.58, humanness: 0.95,
  repetition: 0.95, maxBannedRate: 0.02, maxHardBanned: 5,
  perCategoryOverall: 0.64
};
export const TARGET_THRESHOLDS = {
  overall: 0.82, relevance: 0.75, humanness: 0.93,
  repetition: 0.97, maxBannedRate: 0.01, maxHardBanned: 0,
  perCategoryOverall: 0.75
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
    HUMAN_EVAL_MIN_CATEGORY_OVERALL: 'perCategoryOverall'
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
    `  generic ${f3(summary.genericRate)}  echo `
      + `${f3(summary.echoRate)}  empty ${summary.empty}`,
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
        .map((r) => `"${r.reply}"x${r.count}`).join(' '));
  }
  lines.push('  worst turns:');
  for (const w of summary.worst.slice(0, 10)) {
    lines.push(`    [${w.category}/${w.kind} ${f3(w.overall)}] `
      + `"${w.user}" -> "${w.reply}" (${w.flags.join(',')})`);
  }
  return lines.join('\n');
}
