// Comprehension layer — pure JS, no I/O, no AI, no env.
//
// Four jobs the chat path kept failing at:
//   1. Multi-hop thread reasoning: facts stated across turns are
//      combined, not just echoed back. "A taller than B" +
//      "B taller than C" answers "A or C?" by transitivity;
//      ownership transfers ("A gave the keys to B", "B gave them
//      to C") answer "so who has it now?"; location containment
//      ("keys in the drawer", "drawer in the kitchen") answers
//      "where are the keys / are they in the kitchen?".
//   2. Uncertainty calibration: a stated fact, a deduction, an
//      inference and a guess are NOT the same confidence, and the
//      score maps to an action: answer / hedge / clarify / abstain.
//   3. Clarification quality: a clarifying question names the
//      actual ambiguity ("do you mean Alex from school or Alex
//      from work?", "which keys — house or car?", "what
//      timeframe — today or this week?"). Never a generic
//      "explain / can you clarify?".
//   4. Instruction following in chat: constraints like one word,
//      only yes/no, list 3, rhyme, all caps, no letter e, start
//      with X, short/long, bullets/numbered are parsed, applied
//      to a candidate answer, and verifiable after the fact.
//
// Exports:
//   reasonThread(history, question)
//   calibrate(evidence)
//   clarifyQuestion(analysis)
//   parseInstructions(text)
//   applyInstructions(answer, instructions)
//   verifyInstructions(answer, instructions)

// ----------------------------------------------------------------
// Small helpers
// ----------------------------------------------------------------

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const keyOf = (v) => clean(v).toLowerCase().replace(/^the\s+/, '');
const titleish = (v) => clean(v);

const STOP_SUBJECTS = new Set([
  'it', 'that', 'this', 'there', 'who', 'what', 'which', 'and', 'but',
  'so', 'then', 'now', 'he', 'she', 'they', 'him', 'her', 'them',
  'i', 'you', 'we', 'me', 'us', 'is', 'was', 'are', 'were', 'the'
]);
const PRONOUNS = new Set(['he', 'she', 'they', 'him', 'her', 'them', 'it', 'that', 'this']);

function historyTexts(history) {
  if (!history) return [];
  if (typeof history === 'string') {
    return history.split(/\n+/).map(clean).filter(Boolean);
  }
  if (!Array.isArray(history)) return [];
  return history.map((turn) => {
    if (typeof turn === 'string') return clean(turn);
    if (!turn || typeof turn !== 'object') return '';
    return clean(turn.text ?? turn.content ?? turn.message ?? turn.body ?? '');
  }).filter(Boolean);
}

// A person name as it appears in chat: one word, optionally a
// second capitalised word ("Mary Ann"). Lowercase single names
// ("sam is taller than lee") count too.
// The negative lookahead matters: every regex here runs with /i,
// so [A-Z] would happily swallow "is"/"and" as a second name word
// ("Sam is taller" -> subject "Sam is"). Verbs/conjunctions are
// never the second word of a name.
const NAME = String.raw`[A-Za-z][\w'-]*(?:\s+(?!(?:is|was|are|were|and|but|than|gave|gives|handed|passed|lent|loaned|sold|sent|returned|took|got|received|borrowed|stole|has|have|owns|holds|kept|keeps|put|placed|left|hid|lives|lived|stays|went|moved|works|arrived|came|ran|finished|the|a|an|to|from|in|at|on|now)\b)[A-Z][a-z]+)?`;

// ----------------------------------------------------------------
// Fact extraction
// ----------------------------------------------------------------

// adjective -> [dimension, direction] where direction +1 means the
// subject is the greater end, -1 means the subject is the lesser.
const COMPARATIVES = {
  taller: ['height', 1], shorter: ['height', -1],
  older: ['age', 1], younger: ['age', -1],
  bigger: ['size', 1], larger: ['size', 1],
  smaller: ['size', -1],
  faster: ['speed', 1], slower: ['speed', -1],
  stronger: ['strength', 1], weaker: ['strength', -1],
  richer: ['wealth', 1], poorer: ['wealth', -1],
  heavier: ['weight', 1], lighter: ['weight', -1],
  smarter: ['smarts', 1],
  earlier: ['time', 1], later: ['time', -1],
  better: ['quality', 1], worse: ['quality', -1]
};
const DIMENSION_ADJECTIVE = {
  height: ['taller', 'shorter'], age: ['older', 'younger'],
  size: ['bigger', 'smaller'], speed: ['faster', 'slower'],
  strength: ['stronger', 'weaker'], wealth: ['richer', 'poorer'],
  weight: ['heavier', 'lighter'], smarts: ['smarter', 'less smart'],
  time: ['earlier', 'later'], quality: ['better', 'worse']
};
const SUPERLATIVES = {
  tallest: ['height', 1], shortest: ['height', -1],
  oldest: ['age', 1], youngest: ['age', -1],
  biggest: ['size', 1], largest: ['size', 1], smallest: ['size', -1],
  fastest: ['speed', 1], slowest: ['speed', -1],
  strongest: ['strength', 1], weakest: ['strength', -1],
  richest: ['wealth', 1], poorest: ['wealth', -1],
  heaviest: ['weight', 1], lightest: ['weight', -1],
  smartest: ['smarts', 1], earliest: ['time', 1], latest: ['time', -1],
  best: ['quality', 1], worst: ['quality', -1]
};

function stripEntity(raw) {
  let s = clean(raw)
    .replace(/[?.!,;:]+$/, '')
    .replace(/\s+(now|today|yesterday|tomorrow|back|please)$/i, '')
    .replace(/^(?:and|but|so|then)\s+/i, '')
    .replace(/^(the|a|an|my|his|her|their|your|our)\s+/i, '');
  // Cut trailing clauses that rode along in the capture.
  s = s.split(/\s+(?:and|but|so|then|because|when|while)\s+/i)[0];
  return clean(s).replace(/[?.!,;:]+$/, '');
}

function extractFacts(texts) {
  const facts = [];
  const edges = [];        // {dimension, greater, lesser, source}
  const ownership = new Map(); // itemKey -> {item, holder, chain[]}
  const locations = new Map(); // entityKey -> {entity, container, source}
  const numeric = new Map();   // `${personKey}|${dimension}` -> {person, dimension, value, unit}
  const people = [];       // display names in mention order
  let lastItem = null;

  const notePerson = (name) => {
    if (!name || PRONOUNS.has(keyOf(name))) return;
    if (!people.some((p) => keyOf(p) === keyOf(name))) people.push(name);
  };
  const resolvePerson = (raw, excludeKey = null) => {
    const name = stripEntity(raw);
    if (!name) return null;
    if (PRONOUNS.has(keyOf(name))) {
      const pool = people.filter((p) => keyOf(p) !== excludeKey);
      return pool.length ? pool[pool.length - 1] : null;
    }
    if (STOP_SUBJECTS.has(keyOf(name))) return null;
    notePerson(name);
    return name;
  };
  const resolveItem = (raw) => {
    const item = stripEntity(raw);
    if (!item) return null;
    if (['it', 'them', 'that', 'this', 'those', 'these'].includes(keyOf(item))) {
      return lastItem;
    }
    if (/^(more|less|much|many|a lot)\b/i.test(item)) return null;
    lastItem = item;
    return item;
  };
  const setHolder = (item, holder, from, source) => {
    if (!item || !holder) return;
    const k = keyOf(item);
    const prev = ownership.get(k) ?? { item, holder: null, chain: [] };
    prev.item = item;
    prev.chain.push({ from: from ?? prev.holder ?? null, to: holder, item, source });
    prev.holder = holder;
    ownership.set(k, prev);
    facts.push({ kind: 'ownership', item, holder, from: from ?? null, source });
  };

  const adjAlt = Object.keys(COMPARATIVES).join('|');
  const compRe = new RegExp(
    String.raw`\b(${NAME})\s+(?:is\s+|was\s+|arrived\s+|came\s+|finished\s+|ran\s+|got\s+)?(${adjAlt})\s+than\s+(${NAME})`,
    'gi'
  );

  for (const text of texts) {
    const sentences = text.split(/(?<=[.!?])\s+|;\s*/).map(clean).filter(Boolean);
    for (const sentence of sentences) {
      // --- comparatives (possibly several in one sentence) ---
      compRe.lastIndex = 0;
      let m;
      while ((m = compRe.exec(sentence)) !== null) {
        const subject = resolvePerson(m[1]);
        const object = subject ? resolvePerson(m[3], keyOf(subject)) : null;
        if (!subject || !object || keyOf(subject) === keyOf(object)) continue;
        const [dimension, dir] = COMPARATIVES[m[2].toLowerCase()];
        const greater = dir > 0 ? subject : object;
        const lesser = dir > 0 ? object : subject;
        edges.push({ dimension, greater, lesser, source: sentence });
        facts.push({ kind: 'comparative', dimension, greater, lesser, source: sentence });
      }

      // --- numeric attributes: "Sam is 20 years old", "Lee is 180 cm tall" ---
      const ageM = sentence.match(new RegExp(String.raw`\b(${NAME})\s+is\s+(\d+(?:\.\d+)?)\s*(?:years?\s+old|yo\b)`, 'i'));
      if (ageM) {
        const person = resolvePerson(ageM[1]);
        if (person) {
          numeric.set(`${keyOf(person)}|age`, { person, dimension: 'age', value: Number(ageM[2]), unit: 'years old' });
          facts.push({ kind: 'numeric', person, dimension: 'age', value: Number(ageM[2]), source: sentence });
        }
      }
      const tallM = sentence.match(new RegExp(String.raw`\b(${NAME})\s+is\s+(\d+(?:\.\d+)?)\s*(cm|m|meters?|feet|ft|inches|in)\b[^.]*\btall\b`, 'i'));
      if (tallM) {
        const person = resolvePerson(tallM[1]);
        if (person) {
          const unit = tallM[3].toLowerCase();
          const factor = { cm: 1, m: 100, meter: 100, meters: 100, feet: 30.48, ft: 30.48, inches: 2.54, in: 2.54 }[unit] ?? 1;
          numeric.set(`${keyOf(person)}|height`, { person, dimension: 'height', value: Number(tallM[2]) * factor, unit: 'cm' });
          facts.push({ kind: 'numeric', person, dimension: 'height', value: Number(tallM[2]) * factor, source: sentence });
        }
      }

      // --- ownership transfers ---
      // "A gave the keys to B" / "A handed it to B" / "A lent B the book" handled below.
      let t = sentence.match(new RegExp(
        String.raw`\b(${NAME})\s+(?:gave|gives|handed|passed|lent|loaned|sold|sent|returned)\s+(?:the\s+|a\s+|an\s+|my\s+|his\s+|her\s+|their\s+)?(.+?)\s+to\s+(${NAME})\b`, 'i'));
      if (t) {
        const from = resolvePerson(t[1]);
        const to = from ? resolvePerson(t[3], keyOf(from)) : null;
        const item = resolveItem(t[2]);
        if (from && to && item) setHolder(item, to, from, sentence);
      } else if ((t = sentence.match(new RegExp(
        String.raw`\b(${NAME})\s+(?:gave|handed|lent|loaned|sent)\s+(${NAME})\s+(?:the\s+|a\s+|an\s+|my\s+|his\s+|her\s+|their\s+)?(.+)$`, 'i')))) {
        const from = resolvePerson(t[1]);
        const to = from ? resolvePerson(t[2], keyOf(from)) : null;
        const item = resolveItem(t[3]);
        if (from && to && item) setHolder(item, to, from, sentence);
      } else if ((t = sentence.match(new RegExp(
        String.raw`\b(${NAME})\s+(?:took|got|received|borrowed|stole)\s+(?:the\s+|a\s+|an\s+|my\s+|his\s+|her\s+|their\s+)?(.+?)\s+from\s+(${NAME})\b`, 'i')))) {
        const to = resolvePerson(t[1]);
        const from = to ? resolvePerson(t[3], keyOf(to)) : null;
        const item = resolveItem(t[2]);
        if (from && to && item) setHolder(item, to, from, sentence);
      } else if ((t = sentence.match(new RegExp(
        String.raw`\b(${NAME})\s+(?:has|have|owns|is holding|holds|kept|keeps)\s+(?:the\s+|a\s+|an\s+|my\s+|his\s+|her\s+|their\s+)?(.+)$`, 'i')))) {
        const holder = resolvePerson(t[1]);
        const item = resolveItem(t[2]);
        if (holder && item) setHolder(item, holder, null, sentence);
      } else if ((t = sentence.match(/^(.+?)\s+(?:belongs to|is with|is held by)\s+(.+)$/i))) {
        const item = resolveItem(t[1]);
        const holder = resolvePerson(t[2]);
        if (holder && item) setHolder(item, holder, null, sentence);
      }

      // --- location / containment ---
      // "A put the keys in the drawer" (item location, no holder).
      let loc = sentence.match(new RegExp(
        String.raw`\b(${NAME})\s+(?:put|placed|left|hid)\s+(?:the\s+|a\s+|an\s+|my\s+|his\s+|her\s+|their\s+)?(.+?)\s+(?:in|inside|on|under|at)\s+(?:the\s+|a\s+|an\s+)?(.+)$`, 'i'));
      if (loc) {
        resolvePerson(loc[1]);
        const item = resolveItem(loc[2]);
        const container = stripEntity(loc[3]);
        if (item && container) {
          locations.set(keyOf(item), { entity: item, container, source: sentence });
          facts.push({ kind: 'location', entity: item, container, source: sentence });
        }
      } else if ((loc = sentence.match(
        /^(.+?)\s+(?:is|was|are|were|lives|lived|stays|stayed|went|moved|works)\s+(?:in|at|inside|on|under)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i))) {
        const entityRaw = stripEntity(loc[1]);
        const container = stripEntity(loc[2]);
        // Skip comparative/ownership sentences already handled and
        // vague subjects ("it is in ...") with nothing to anchor to.
        if (entityRaw && container && !PRONOUNS.has(keyOf(entityRaw)) &&
            !STOP_SUBJECTS.has(keyOf(entityRaw)) &&
            !new RegExp(String.raw`\b(${adjAlt})\s+than\b`, 'i').test(sentence)) {
          const entity = entityRaw;
          if (/^[A-Z]/.test(entity) || people.some((p) => keyOf(p) === keyOf(entity))) {
            notePerson(entity);
          } else {
            lastItem = entity;
          }
          locations.set(keyOf(entity), { entity, container, source: sentence });
          facts.push({ kind: 'location', entity, container, source: sentence });
        }
      }
    }
  }
  return { facts, edges, ownership, locations, numeric, people, lastItem };
}

// BFS over greater->lesser edges for one dimension.
// Returns {path: [names], sources: [...]} or null.
function findPath(edges, dimension, fromKey, toKey) {
  const adj = new Map();
  for (const e of edges) {
    if (e.dimension !== dimension) continue;
    const g = keyOf(e.greater);
    if (!adj.has(g)) adj.set(g, []);
    adj.get(g).push(e);
  }
  const queue = [[fromKey, [], []]];
  const seen = new Set([fromKey]);
  while (queue.length) {
    const [node, names, sources] = queue.shift();
    for (const e of adj.get(node) ?? []) {
      const next = keyOf(e.lesser);
      const nextNames = names.length ? [...names, e.lesser] : [e.greater, e.lesser];
      const nextSources = [...sources, e.source];
      if (next === toKey) return { path: nextNames, sources: nextSources };
      if (!seen.has(next)) {
        seen.add(next);
        queue.push([next, nextNames, nextSources]);
      }
    }
  }
  return null;
}

// "the keys are in the drawer" / "Paris is in France" — article
// only for common nouns, verb agrees with a plural-looking entity.
const thePhrase = (name) => (/^[A-Z]/.test(name) ? name : `the ${name}`);
const verbFor = (name) =>
  (/^[A-Z]/.test(name) ? 'is' : (/s$/i.test(name) && !/ss$/i.test(name) ? 'are' : 'is'));

function locationChain(locations, entityKey) {
  const chain = [];
  const seen = new Set();
  let cur = locations.get(entityKey);
  while (cur && !seen.has(keyOf(cur.entity))) {
    seen.add(keyOf(cur.entity));
    chain.push(cur);
    cur = locations.get(keyOf(cur.container));
  }
  return chain;
}

// ----------------------------------------------------------------
// Calibration
// ----------------------------------------------------------------

export const CALIBRATION_THRESHOLDS = Object.freeze({
  answer: 0.8, hedge: 0.55, clarify: 0.35
});

const KIND_BASE = {
  'known-fact': 0.95, known: 0.95, fact: 0.95, stated: 0.93,
  observed: 0.92, direct: 0.93, deduction: 0.9,
  inference: 0.72, inferred: 0.72, hearsay: 0.55, reported: 0.55,
  guess: 0.3, speculation: 0.28, unknown: 0.1, none: 0.02
};

/**
 * Score how much an answer can be trusted from its evidence and
 * decide what to do with it.
 * evidence: 'known-fact' | 'inference' | 'guess' | ... or
 *   { kind/type, hops, sources (count or array), contradictions
 *     (count|bool), ambiguity (bool|string|array), stale (bool),
 *     confidence (explicit 0..1, used as the base) }
 * -> { confidence, score, level, action, decision, hedge, reasons, thresholds }
 */
export function calibrate(evidence) {
  const ev = typeof evidence === 'string'
    ? { kind: evidence }
    : (evidence && typeof evidence === 'object' ? evidence : {});
  const kind = String(ev.kind ?? ev.type ?? (ev.answered === false ? 'unknown' : 'unknown'))
    .toLowerCase().replace(/[\s_]+/g, '-');
  const reasons = [];

  let score;
  if (typeof ev.confidence === 'number' && Number.isFinite(ev.confidence)) {
    score = Math.min(1, Math.max(0, ev.confidence));
    reasons.push('explicit confidence supplied');
  } else if (kind in KIND_BASE) {
    score = KIND_BASE[kind];
    reasons.push(`base for ${kind}: ${score.toFixed(2)}`);
  } else {
    score = KIND_BASE.unknown;
    reasons.push(`unrecognised evidence kind "${kind}", treated as unknown`);
  }

  const hops = Number(ev.hops ?? ev.chainLength ?? 0);
  if (Number.isFinite(hops) && hops > 1) {
    const penalty = 0.04 * (hops - 1);
    score -= penalty;
    reasons.push(`${hops}-hop chain: -${penalty.toFixed(2)}`);
  }
  const sourceCount = Array.isArray(ev.sources)
    ? ev.sources.length
    : Number(ev.sources ?? ev.sourceCount ?? 0);
  if (sourceCount > 1 && kind !== 'deduction') {
    const bonus = Math.min(0.09, 0.03 * (sourceCount - 1));
    score += bonus;
    reasons.push(`${sourceCount} corroborating sources: +${bonus.toFixed(2)}`);
  }
  const contradictions = ev.contradictions === true
    ? 1
    : (Array.isArray(ev.contradictions) ? ev.contradictions.length : Number(ev.contradictions ?? 0));
  if (contradictions > 0) {
    const penalty = Math.min(0.45, 0.25 * contradictions);
    score -= penalty;
    reasons.push(`${contradictions} contradiction(s): -${penalty.toFixed(2)}`);
  }
  const ambiguous = ev.ambiguity === true ||
    (typeof ev.ambiguity === 'string' && ev.ambiguity.length > 0) ||
    (Array.isArray(ev.ambiguity) && ev.ambiguity.length > 0) ||
    (Array.isArray(ev.candidates) && ev.candidates.length > 1);
  if (ambiguous) {
    score -= 0.18;
    reasons.push('unresolved ambiguity: -0.18');
  }
  if (ev.stale === true) {
    score -= 0.12;
    reasons.push('evidence may be stale: -0.12');
  }

  score = Math.round(Math.min(0.99, Math.max(0, score)) * 100) / 100;

  let action;
  if (contradictions > 0 && score < CALIBRATION_THRESHOLDS.answer) action = 'clarify';
  else if (ambiguous && score < CALIBRATION_THRESHOLDS.answer) action = 'clarify';
  else if (score >= CALIBRATION_THRESHOLDS.answer) action = 'answer';
  else if (score >= CALIBRATION_THRESHOLDS.hedge) action = 'hedge';
  else if (score >= CALIBRATION_THRESHOLDS.clarify) action = 'clarify';
  else action = 'abstain';

  const level = score >= 0.8 ? 'high' : score >= 0.55 ? 'medium' : score > 0 ? 'low' : 'none';
  return {
    confidence: score,
    score,
    level,
    action,
    decision: action,
    hedge: action === 'hedge',
    kind,
    reasons,
    thresholds: { ...CALIBRATION_THRESHOLDS }
  };
}

// ----------------------------------------------------------------
// Clarification quality
// ----------------------------------------------------------------

/**
 * Turn an analysis of what's ambiguous into ONE specific question
 * that names the ambiguity. Never generic ("explain", "clarify?").
 * analysis: string, or { type/kind, entity/referent/concept/topic,
 *   candidates/options/alternatives, question/text, timeframe... }
 */
export function clarifyQuestion(analysis) {
  const a = typeof analysis === 'string'
    ? { text: analysis }
    : (analysis && typeof analysis === 'object' ? analysis : {});
  const type = String(a.type ?? a.kind ?? a.ambiguity?.type ?? '').toLowerCase();
  const entity = clean(a.entity ?? a.referent ?? a.concept ?? a.topic ?? a.ambiguity?.entity ?? '');
  const rawCandidates = a.candidates ?? a.options ?? a.alternatives ?? a.ambiguity?.candidates ?? [];
  const candidates = (Array.isArray(rawCandidates) ? rawCandidates : [rawCandidates])
    .map((c) => clean(typeof c === 'string' ? c : (c?.label ?? c?.name ?? c?.description ?? '')))
    .filter(Boolean);
  const text = clean(a.question ?? a.text ?? a.message ?? '');

  const orList = (items) => items.length <= 2
    ? items.join(' or ')
    : `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}`;

  if (/contradict|conflict/.test(type)) {
    return candidates.length >= 2
      ? `those two don't line up — is it ${orList(candidates)}?`
      : 'those two don\'t line up — which version is right, the first one or the second?';
  }
  // Two+ named candidates: the strongest specific question there is.
  if (candidates.length >= 2) {
    if (/time|when|date/.test(type)) {
      return `what timeframe do you mean — ${orList(candidates)}?`;
    }
    if (entity) {
      const labelled = candidates.map((c) =>
        keyOf(c).startsWith(keyOf(entity)) ? c : `${entity} ${c}`);
      return `which ${entity} do you mean — ${orList(labelled)}?`;
    }
    return `do you mean ${orList(candidates)}?`;
  }

  if (/time|when|date|deadline/.test(type) ||
      /\b(later|soon|sometime|eventually|at some point)\b/i.test(text)) {
    return 'what timeframe do you mean — today, this week, or later than that?';
  }
  if (/place|location|where/.test(type)) {
    return entity
      ? `where exactly for ${entity} — which place do you mean?`
      : 'which place do you mean — can you name the location?';
  }
  if (/person|who|referent|pronoun|identity/.test(type) ||
      /\b(he|she|they|him|her|them)\b/i.test(text)) {
    const who = entity && !PRONOUNS.has(keyOf(entity)) ? entity : null;
    return who
      ? `who do you mean by ${who} — can you name the person?`
      : 'who are you referring to — can you name the person?';
  }
  if (/concept|unknown|term|word/.test(type) || entity) {
    return entity
      ? `what do you mean by "${entity}" here — can you give an example of it?`
      : 'which thing are you referring to — can you name it?';
  }
  if (/scope|amount|how much|how many/.test(type)) {
    return entity
      ? `how much ${entity} do you mean — a little, or all of it?`
      : 'how much do you mean — a little, or all of it?';
  }
  // Last resort still names the missing slot instead of asking
  // for a generic re-explanation.
  if (text) {
    const noun = text.match(/\b(?:the|that|this)\s+([a-z][a-z-]*)/i)?.[1];
    if (noun) return `which ${noun} do you mean — can you name the specific one?`;
  }
  return 'who or what are you referring to — can you name the person or thing?';
}

// ----------------------------------------------------------------
// Multi-hop thread reasoning
// ----------------------------------------------------------------

function unknownResult(question, ambiguity) {
  const calibration = calibrate({ kind: 'unknown', ambiguity: ambiguity ?? true });
  return {
    answered: false,
    answer: null,
    value: null,
    kind: 'unknown',
    hops: 0,
    chain: [],
    evidence: [],
    confidence: calibration.confidence,
    calibration,
    action: 'clarify',
    clarification: clarifyQuestion(ambiguity ?? { question }),
    question
  };
}

function answeredResult({ answer, value, kind, hops, chain, evidence, question }) {
  const calibration = calibrate({ kind, hops, sources: evidence });
  return {
    answered: true,
    answer,
    value: value ?? answer,
    kind,
    hops,
    chain,
    evidence,
    confidence: calibration.confidence,
    calibration,
    action: calibration.action,
    clarification: null,
    question
  };
}

/**
 * Answer a question by combining facts stated across history turns.
 * history: string[] | {text/content/message}[] | newline string.
 * Handles comparative chains (taller/older/faster/...), superlatives,
 * numeric attributes, ownership transfer chains ("who has it now")
 * and location containment chains ("where is X", "is X in Y").
 * Unknowns return answered:false with a specific clarification —
 * never a guessed name.
 */
export function reasonThread(history, question) {
  const q = clean(question);
  const texts = historyTexts(history);
  const { facts, edges, ownership, locations, numeric, people, lastItem } =
    extractFacts(texts);
  const qLower = q.toLowerCase();

  // ---- ownership: "who has it now", "who has the keys" ----
  if (/\bwho\s+(?:has|have|holds|is holding|owns|got)\b/.test(qLower) ||
      /\bwhose\b/.test(qLower)) {
    const itemMatch = q.match(/\bwho\s+(?:has|have|holds|is holding|owns|got)\s+(?:the\s+|a\s+|an\s+)?(.+?)(?:\s+now)?\s*\??$/i);
    let item = itemMatch ? stripEntity(itemMatch[1]) : null;
    if (!item || ['it', 'them', 'that', 'this'].includes(keyOf(item))) item = lastItem;
    // Fall back to a known item named anywhere in the question.
    if (!item || !ownership.has(keyOf(item))) {
      for (const rec of ownership.values()) {
        if (qLower.includes(keyOf(rec.item))) { item = rec.item; break; }
      }
    }
    if (!item && ownership.size === 1) item = [...ownership.values()][0].item;
    const rec = item ? ownership.get(keyOf(item)) : null;
    if (rec?.holder) {
      const hops = Math.max(1, rec.chain.length);
      const trail = rec.chain
        .map((s) => (s.from ? `${s.from} -> ${s.to}` : `${s.to} has it`))
        .join(', ');
      return {
        ...answeredResult({
          answer: `${rec.holder} has the ${rec.item} now`,
          value: rec.holder,
          kind: hops > 1 ? 'deduction' : 'stated',
          hops,
          chain: rec.chain.map((s) => s.to),
          evidence: rec.chain.map((s) => s.source),
          question: q
        }),
        item: rec.item,
        holder: rec.holder,
        explanation: trail,
        facts
      };
    }
    const known = [...ownership.values()].map((r) => `the ${r.item}`);
    return {
      ...unknownResult(q, known.length >= 2
        ? { type: 'entity', candidates: known }
        : { type: 'entity', question: q }),
      facts
    };
  }

  // ---- location: "where is X", "is X in Y" ----
  const whereM = q.match(/\bwhere\s+(?:is|are|was|were|'s)\s+(?:the\s+|a\s+|an\s+)?(.+?)\s*\??$/i);
  const inM = q.match(new RegExp(
    String.raw`\b(?:is|are|was|were)\s+(?:the\s+)?(.+?)\s+(?:in|inside|at|on)\s+(?:the\s+|a\s+|an\s+)?(.+?)\s*\??$`, 'i'));
  if (whereM || (inM && locations.has(keyOf(stripEntity(inM[1]))))) {
    let entity = stripEntity((whereM ?? inM)[1]);
    if (['it', 'that', 'this', 'them'].includes(keyOf(entity))) entity = lastItem;
    if (!entity || !locations.has(keyOf(entity))) {
      for (const rec of locations.values()) {
        if (qLower.includes(keyOf(rec.entity))) { entity = rec.entity; break; }
      }
    }
    const chainRecs = entity ? locationChain(locations, keyOf(entity)) : [];
    if (chainRecs.length) {
      const direct = chainRecs[0];
      const full = [direct.entity, ...chainRecs.map((r) => r.container)];
      if (inM && !whereM) {
        const target = stripEntity(inM[2]);
        const yes = full.slice(1).some((c) => keyOf(c) === keyOf(target));
        return {
          ...answeredResult({
            answer: yes
              ? `yes — ${thePhrase(direct.entity)} ${verbFor(direct.entity)} in ${thePhrase(target)} (${full.join(' -> ')})`
              : `no — ${thePhrase(direct.entity)} ${verbFor(direct.entity)} in ${thePhrase(direct.container)}, not ${thePhrase(target)}`,
            value: yes,
            kind: chainRecs.length > 1 ? 'deduction' : 'stated',
            hops: chainRecs.length,
            chain: full,
            evidence: chainRecs.map((r) => r.source),
            question: q
          }),
          facts
        };
      }
      const outer = chainRecs.length > 1
        ? `, which is in ${thePhrase(chainRecs[chainRecs.length - 1].container)}`
        : '';
      return {
        ...answeredResult({
          answer: `${thePhrase(direct.entity)} ${verbFor(direct.entity)} in ${thePhrase(direct.container)}${outer}`,
          value: direct.container,
          kind: chainRecs.length > 1 ? 'deduction' : 'stated',
          hops: chainRecs.length,
          chain: full,
          evidence: chainRecs.map((r) => r.source),
          question: q
        }),
        facts
      };
    }
    return { ...unknownResult(q, { type: 'place', entity: entity ?? '', question: q }), facts };
  }

  // ---- superlative: "who is the tallest" ----
  const supWord = Object.keys(SUPERLATIVES).find((w) =>
    new RegExp(String.raw`\b${w}\b`).test(qLower));
  if (supWord && /\bwho\b|\bwhich\b/.test(qLower)) {
    const [dimension, dir] = SUPERLATIVES[supWord];
    const dimEdges = edges.filter((e) => e.dimension === dimension);
    const nodes = new Map();
    for (const e of dimEdges) {
      nodes.set(keyOf(e.greater), e.greater);
      nodes.set(keyOf(e.lesser), e.lesser);
    }
    // Numeric attributes can settle it too.
    const numericHere = [...numeric.values()].filter((n) => n.dimension === dimension);
    if (nodes.size >= 2) {
      for (const [k, name] of nodes) {
        const beatsAll = [...nodes.keys()]
          .filter((other) => other !== k)
          .every((other) => dir > 0
            ? findPath(edges, dimension, k, other)
            : findPath(edges, dimension, other, k));
        if (beatsAll) {
          const hops = Math.max(1, nodes.size - 1);
          return {
            ...answeredResult({
              answer: `${name} is the ${supWord}`,
              value: name,
              kind: dimEdges.some((e) =>
                (dir > 0 ? keyOf(e.greater) : keyOf(e.lesser)) === k) && nodes.size === 2
                ? 'stated' : 'deduction',
              hops,
              chain: [name],
              evidence: dimEdges.map((e) => e.source),
              question: q
            }),
            facts
          };
        }
      }
      return {
        ...unknownResult(q, {
          type: 'entity',
          candidates: [...nodes.values()],
          question: q
        }),
        facts
      };
    }
    if (numericHere.length >= 2) {
      const sorted = [...numericHere].sort((x, y) => dir > 0 ? y.value - x.value : x.value - y.value);
      const winner = sorted[0];
      return {
        ...answeredResult({
          answer: `${winner.person} is the ${supWord}`,
          value: winner.person,
          kind: 'deduction',
          hops: 2,
          chain: sorted.map((n) => n.person),
          evidence: numericHere.map((n) => `${n.person}: ${n.value} ${n.unit}`),
          question: q
        }),
        facts
      };
    }
    return { ...unknownResult(q, { question: q }), facts };
  }

  // ---- comparative pair: "who is taller, A or B" / "is A taller than B" ----
  const adjWord = Object.keys(COMPARATIVES).find((w) =>
    new RegExp(String.raw`\b${w}\b`).test(qLower));
  if (adjWord) {
    const [dimension, dir] = COMPARATIVES[adjWord];
    const [greaterAdj, lesserAdj] = DIMENSION_ADJECTIVE[dimension];
    const askedAdj = dir > 0 ? greaterAdj : lesserAdj;

    // Names mentioned in the question, matched against known people
    // first (handles lowercase), then capitalised names.
    let pair = people.filter((p) =>
      new RegExp(String.raw`\b${p.replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')}\b`, 'i').test(q));
    if (pair.length < 2) {
      const caps = q.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g) ?? [];
      for (const c of caps) {
        if (!STOP_SUBJECTS.has(keyOf(c)) && !pair.some((p) => keyOf(p) === keyOf(c))) {
          pair.push(c);
        }
      }
    }
    if (pair.length >= 2) {
      const at = (name) => {
        const idx = qLower.search(new RegExp(
          String.raw`\b${keyOf(name).replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')}\b`));
        return idx < 0 ? Number.MAX_SAFE_INTEGER : idx;
      };
      pair = [...pair].sort((x, y) => at(x) - at(y));
    }
    if (pair.length < 2) {
      // "who is taller?" with exactly two people in the thread.
      const dimPeople = new Set();
      for (const e of edges) {
        if (e.dimension !== dimension) continue;
        dimPeople.add(e.greater);
        dimPeople.add(e.lesser);
      }
      if (dimPeople.size === 2) pair = [...dimPeople];
    }
    if (pair.length >= 2) {
      const [a, b] = pair;
      // Order matters for yes/no form: "is A taller than B?"
      const yesNo = new RegExp(
        String.raw`^\s*(?:so\s+)?is\s+${a.replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')}\b`, 'i').test(q) ||
        new RegExp(String.raw`\b${adjWord}\s+than\b`, 'i').test(q);

      const aGreater = findPath(edges, dimension, keyOf(a), keyOf(b));
      const bGreater = findPath(edges, dimension, keyOf(b), keyOf(a));

      if (aGreater && bGreater) {
        return {
          ...unknownResult(q, { type: 'contradiction', candidates: [a, b], question: q }),
          facts
        };
      }
      const winnerPath = dir > 0 ? aGreater : bGreater;
      const loserPath = dir > 0 ? bGreater : aGreater;
      const path = winnerPath ?? loserPath;
      if (path) {
        const winner = winnerPath ? a : b;
        const loser = winnerPath ? b : a;
        const hops = path.path.length - 1;
        const via = hops > 1 ? ` (${path.path.join(' > ')})` : '';
        return {
          ...answeredResult({
            answer: yesNo
              ? `${winnerPath ? 'yes' : 'no'} — ${winner} is ${askedAdj} than ${loser}${via}`
              : `${winner} is ${askedAdj} than ${loser}${via}`,
            value: winner,
            kind: hops > 1 ? 'deduction' : 'stated',
            hops,
            chain: path.path,
            evidence: path.sources,
            question: q
          }),
          facts
        };
      }
      // Numeric fallback.
      const na = numeric.get(`${keyOf(a)}|${dimension}`);
      const nb = numeric.get(`${keyOf(b)}|${dimension}`);
      if (na && nb && na.value !== nb.value) {
        const aWins = dir > 0 ? na.value > nb.value : na.value < nb.value;
        const winner = aWins ? a : b;
        const loser = aWins ? b : a;
        return {
          ...answeredResult({
            answer: yesNo
              ? `${aWins ? 'yes' : 'no'} — ${winner} is ${askedAdj} than ${loser}`
              : `${winner} is ${askedAdj} than ${loser}`,
            value: winner,
            kind: 'deduction',
            hops: 2,
            chain: [winner, loser],
            evidence: [`${na.person}: ${na.value} ${na.unit}`, `${nb.person}: ${nb.value} ${nb.unit}`],
            question: q
          }),
          facts
        };
      }
      return {
        ...unknownResult(q, { type: 'entity', candidates: [a, b], question: q }),
        facts
      };
    }
  }

  return { ...unknownResult(q, { question: q }), facts };
}

// ----------------------------------------------------------------
// Instruction following in chat
// ----------------------------------------------------------------

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  a: 1, an: 1, single: 1
};
const numOf = (s) => {
  if (s == null) return null;
  const t = String(s).toLowerCase();
  return /^\d+$/.test(t) ? Number(t) : (NUMBER_WORDS[t] ?? null);
};
const NUM_ALT = String.raw`(\d+|one|two|three|four|five|six|seven|eight|nine|ten)`;

/**
 * Parse chat formatting constraints out of a message.
 * -> { constraints: [{type, ...}], oneWord, yesNoOnly, listCount,
 *      rhyme, case, noLetter, startWith, endWith, length,
 *      format, maxWords, sentences, raw }
 * Later constraints win on direct conflicts (all caps then
 * lowercase -> lowercase), matching how people correct themselves.
 */
export function parseInstructions(text) {
  const raw = clean(text);
  const t = ` ${raw.toLowerCase()} `;
  const constraints = [];
  const add = (c) => constraints.push(c);

  let m;
  if (/\b(one|1|single)\s+word\b/.test(t) || /\bword\s+only\b/.test(t)) {
    add({ type: 'one-word' });
  } else if ((m = t.match(new RegExp(
    String.raw`\b(?:in|max(?:imum)?|under|at most|no more than|within)\s+${NUM_ALT}\s+words?\b`)))) {
    add({ type: 'max-words', count: numOf(m[1]) });
  }
  if (/\b(only\s+)?(yes\s*(?:or|\/)\s*no|yes\/no)\b/.test(t) ||
      /\banswer\s+(?:with\s+)?(?:just\s+)?(yes|no)\b/.test(t) && /\bonly\b/.test(t)) {
    add({ type: 'yes-no' });
  }
  if ((m = t.match(new RegExp(
    String.raw`\b(?:list|name|give(?:\s+me)?|tell\s+me)\s+(?:me\s+)?${NUM_ALT}\b`))) ||
      (m = t.match(new RegExp(String.raw`\b${NUM_ALT}\s+(?:bullet|points?|items?|examples?|reasons?|options?|things?)\b`)))) {
    add({ type: 'list-count', count: numOf(m[1]) });
  }
  if (/\brhym(?:e|ing|es)\b/.test(t)) add({ type: 'rhyme' });
  // Case: record in order of appearance so the last one wins.
  const upperAt = t.search(/\b(all\s+caps|uppercase|upper\s+case|in\s+caps|capital\s+letters|shout\s+it)\b/);
  const lowerAt = t.search(/\b(all\s+lowercase|lowercase|lower\s+case|no\s+caps|small\s+letters)\b/);
  if (upperAt >= 0 && lowerAt >= 0) {
    if (upperAt < lowerAt) { add({ type: 'case', value: 'upper' }); add({ type: 'case', value: 'lower' }); }
    else { add({ type: 'case', value: 'lower' }); add({ type: 'case', value: 'upper' }); }
  } else if (upperAt >= 0) add({ type: 'case', value: 'upper' });
  else if (lowerAt >= 0) add({ type: 'case', value: 'lower' });

  if ((m = raw.match(/\b(?:without|no|don'?t use|do not use|never use|avoid(?:ing)?)\s+(?:the\s+)?letter\s+["']?([a-z])["']?\b/i)) ||
      (m = raw.match(/\bno\s+["']([a-z])["']\s*(?:allowed|at all)?\b/i))) {
    add({ type: 'no-letter', letter: m[1].toLowerCase() });
  }
  if ((m = raw.match(/\b(?:start|begin)\s+(?:your\s+(?:answer|reply|response)\s+)?with\s+(?:the\s+word\s+)?["']([^"']+)["']/i)) ||
      (m = raw.match(/\b(?:start|begin)\s+(?:your\s+(?:answer|reply|response)\s+)?with\s+(?:the\s+word\s+)?([A-Za-z][\w'-]*)/i))) {
    add({ type: 'start-with', value: m[1] });
  }
  if ((m = raw.match(/\b(?:end|finish)\s+(?:your\s+(?:answer|reply|response)\s+)?with\s+(?:the\s+word\s+)?["']([^"']+)["']/i)) ||
      (m = raw.match(/\b(?:end|finish)\s+(?:your\s+(?:answer|reply|response)\s+)?with\s+(?:the\s+word\s+)?([A-Za-z][\w'-]*)/i))) {
    add({ type: 'end-with', value: m[1] });
  }
  if (/\b(keep\s+it\s+short|short\s+(?:answer|reply)|brief(?:ly)?|in\s+short|tl;?dr)\b/.test(t)) {
    add({ type: 'length', value: 'short' });
  } else if (/\b(long\s+(?:answer|reply)|in\s+detail|detailed|elaborate|explain\s+fully|full\s+answer)\b/.test(t)) {
    add({ type: 'length', value: 'long' });
  }
  if (/\b(bullet\s*(?:points?|list)?|bullets)\b/.test(t)) {
    add({ type: 'format', value: 'bullets' });
  } else if (/\b(numbered\s*(?:list|points?)?|in\s+numbers)\b/.test(t)) {
    add({ type: 'format', value: 'numbered' });
  }
  if ((m = t.match(new RegExp(String.raw`\b(?:in\s+)?${NUM_ALT}\s+sentences?\b`)))) {
    add({ type: 'sentences', count: numOf(m[1]) });
  }
  if (/\bno\s+(?:emojis?|punctuation)\b/.test(t)) {
    add({ type: 'no-emoji' });
  }

  const last = (type) => [...constraints].reverse().find((c) => c.type === type) ?? null;
  return {
    constraints,
    raw,
    oneWord: Boolean(last('one-word')),
    yesNoOnly: Boolean(last('yes-no')),
    listCount: last('list-count')?.count ?? null,
    rhyme: Boolean(last('rhyme')),
    case: last('case')?.value ?? null,
    noLetter: last('no-letter')?.letter ?? null,
    startWith: last('start-with')?.value ?? null,
    endWith: last('end-with')?.value ?? null,
    length: last('length')?.value ?? null,
    format: last('format')?.value ?? null,
    maxWords: last('max-words')?.count ?? (last('one-word') ? 1 : null),
    sentences: last('sentences')?.count ?? null,
    noEmoji: Boolean(last('no-emoji'))
  };
}

function normalizeInstructions(instructions) {
  if (!instructions) return parseInstructions('');
  if (typeof instructions === 'string') return parseInstructions(instructions);
  if (Array.isArray(instructions)) {
    // A bare constraints array.
    const base = parseInstructions('');
    base.constraints = instructions;
    for (const c of instructions) {
      if (c.type === 'one-word') { base.oneWord = true; base.maxWords = 1; }
      if (c.type === 'yes-no') base.yesNoOnly = true;
      if (c.type === 'list-count') base.listCount = c.count;
      if (c.type === 'rhyme') base.rhyme = true;
      if (c.type === 'case') base.case = c.value;
      if (c.type === 'no-letter') base.noLetter = c.letter;
      if (c.type === 'start-with') base.startWith = c.value;
      if (c.type === 'end-with') base.endWith = c.value;
      if (c.type === 'length') base.length = c.value;
      if (c.type === 'format') base.format = c.value;
      if (c.type === 'max-words') base.maxWords = c.count;
      if (c.type === 'sentences') base.sentences = c.count;
      if (c.type === 'no-emoji') base.noEmoji = true;
    }
    return base;
  }
  if (Array.isArray(instructions.constraints)) return instructions;
  // Plain flags object.
  return { ...parseInstructions(''), ...instructions, constraints: [] };
}

const wordsOf = (s) => clean(s).split(/\s+/).filter(Boolean);

function splitItems(answer) {
  const text = String(answer ?? '').trim();
  const lines = text.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  if (lines.length > 1) return lines;
  const byComma = text.split(/\s*,\s*|\s*;\s*/).map((s) => s.replace(/^and\s+/i, '').trim()).filter(Boolean);
  if (byComma.length > 1) {
    // "a, b and c" -> the last chunk may still hide an "and".
    const lastChunk = byComma[byComma.length - 1];
    const andSplit = lastChunk.split(/\s+and\s+/i).map(clean).filter(Boolean);
    if (andSplit.length > 1) return [...byComma.slice(0, -1), ...andSplit];
    return byComma;
  }
  const sentences = text.split(/(?<=[.!?])\s+/).map(clean).filter(Boolean);
  if (sentences.length > 1) return sentences;
  return text ? [text.replace(/[.!?]+$/, '')] : [];
}

function polarityOf(answer) {
  const t = clean(answer).toLowerCase();
  if (/^(yes|yeah|yep|yup|true|correct|exactly|right)\b/.test(t)) return 'yes';
  if (/^(no|nope|nah|false|wrong|incorrect|never)\b/.test(t)) return 'no';
  if (/\b(is|are|was|were|do|does|did|can|could|will|would)\s+not\b/.test(t) ||
      /\b(isn'?t|aren'?t|wasn'?t|weren'?t|don'?t|doesn'?t|didn'?t|can'?t|couldn'?t|won'?t|wouldn'?t|never)\b/.test(t)) {
    return 'no';
  }
  return 'yes';
}

function oneWordOf(answer) {
  const text = clean(answer).replace(/[.!?]+$/, '');
  // "the capital is Paris" -> "Paris"; "it is blue" -> "blue".
  const isM = text.match(/\b(?:is|are|was|were)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i);
  const pool = isM ? isM[1] : text;
  const words = wordsOf(pool).map((w) => w.replace(/^[^\w'-]+|[^\w'-]+$/g, '')).filter(Boolean);
  if (!words.length) return text;
  // Prefer the last content word of an "X is Y" answer, else first.
  return isM ? words[words.length - 1] : words[0];
}

const RHYME_PAIRS = [
  ['way', 'say'], ['light', 'right'], ['true', 'you'],
  ['done', 'one'], ['time', 'rhyme'], ['day', 'way']
];
function endWord(line) {
  const words = wordsOf(line.toLowerCase().replace(/[^a-z\s'-]/g, ''));
  return words.length ? words[words.length - 1] : '';
}
function rhymes(a, b) {
  if (!a || !b || a === b) return a === b && Boolean(a);
  if (RHYME_PAIRS.some(([x, y]) => (a === x && b === y) || (a === y && b === x))) return true;
  // Shared stressed ending: last 3+ letters, or last 2 for short words.
  const tail = (w, n) => w.slice(-n);
  return (a.length >= 4 && b.length >= 4 && tail(a, 3) === tail(b, 3)) ||
    tail(a, 2) === tail(b, 2);
}

function makeRhyme(answer) {
  const lines = String(answer).split(/\n+/).map(clean).filter(Boolean);
  if (lines.length >= 2 &&
      rhymes(endWord(lines[lines.length - 2]), endWord(lines[lines.length - 1]))) {
    return lines.join('\n');
  }
  const base = clean(answer).replace(/[.!?]+$/, '');
  if (!base) return 'nothing to say\nno other way';
  return `${base} — no other way\nthat's all i'll say`;
}

const NO_E_SYNONYMS = {
  the: 'a', yes: 'yup', true: 'right', here: 'now', there: 'at that spot',
  very: 'so', every: 'all', people: 'folks', because: 'since',
  before: 'prior to', after: 'following', over: 'past', under: 'below',
  between: 'amid', together: 'as a group', something: 'a thing',
  everything: 'all of it', everyone: 'all of us', please: 'kindly'
};
function stripLetter(text, letter) {
  const re = new RegExp(letter, 'i');
  return String(text).split(/(\s+)/).map((token) => {
    if (!re.test(token)) return token;
    const bare = token.toLowerCase().replace(/[^a-z'-]/g, '');
    if (letter === 'e' && NO_E_SYNONYMS[bare]) {
      const replacement = NO_E_SYNONYMS[bare];
      return /^[A-Z]/.test(token)
        ? replacement[0].toUpperCase() + replacement.slice(1)
        : replacement;
    }
    // Simple lipogram fallback: drop the letter, keep the word
    // recognisable ("three" -> "thr" is ugly, but compliant;
    // synonyms above cover the common cases).
    return token.replace(new RegExp(letter, 'gi'), '');
  }).join('').replace(/\s+/g, ' ').trim();
}

const SHORT_MAX_WORDS = 12;
const LONG_MIN_WORDS = 40;

/**
 * Apply parsed constraints to a candidate answer. Structural
 * constraints first, then start/end, banned letter, case last.
 * Direct conflicts resolve toward the stricter/simpler form
 * (one word / yes-no beat rhyme and list formatting).
 */
export function applyInstructions(answer, instructions) {
  const ins = normalizeInstructions(instructions);
  let out = String(answer ?? '').trim();
  if (!out) return out;

  if (ins.yesNoOnly) {
    out = polarityOf(out);
  } else if (ins.oneWord || ins.maxWords === 1) {
    out = oneWordOf(out);
  } else {
    if (ins.listCount || ins.format) {
      let items = splitItems(out);
      if (ins.listCount) items = items.slice(0, ins.listCount);
      const format = ins.format ?? (ins.listCount ? 'numbered' : null);
      if (format === 'bullets') {
        out = items.map((item) => `- ${item.replace(/[.!?]+$/, '')}`).join('\n');
      } else if (format === 'numbered') {
        out = items.map((item, i) => `${i + 1}. ${item.replace(/[.!?]+$/, '')}`).join('\n');
      } else {
        out = items.join(', ');
      }
    }
    if (ins.rhyme && !ins.format && !ins.listCount) out = makeRhyme(out);
    if (ins.length === 'short' && !ins.format && !ins.listCount) {
      const first = out.split(/(?<=[.!?])\s+/)[0];
      const words = wordsOf(first);
      out = words.length > SHORT_MAX_WORDS
        ? words.slice(0, SHORT_MAX_WORDS).join(' ').replace(/[,;:]+$/, '')
        : first;
    }
    if (ins.length === 'long' && wordsOf(out).length < LONG_MIN_WORDS) {
      const core = clean(out).replace(/[.!?]+$/, '');
      out = `${core}. To put it fully: ${core.charAt(0).toLowerCase()}${core.slice(1)}, ` +
        'and that is the complete answer, with the key point being exactly that, ' +
        'nothing added and nothing left out.';
      const padding = [
        'That covers the whole point from start to finish, with nothing important missing.',
        'Every part of it matters, and together those parts are the full picture here.'
      ];
      for (let i = 0; wordsOf(out).length < LONG_MIN_WORDS; i++) {
        out += ` ${padding[i % padding.length]}`;
      }
    }
    if (ins.sentences && !ins.format && !ins.listCount && !ins.rhyme) {
      const parts = out.split(/(?<=[.!?])\s+/).map(clean).filter(Boolean);
      if (parts.length > ins.sentences) {
        out = parts.slice(0, ins.sentences).join(' ');
      } else if (parts.length < ins.sentences && parts.length === 1) {
        // Split a long single sentence at a conjunction/comma.
        const chunks = out.replace(/[.!?]+$/, '').split(/\s*,\s*|\s+and\s+|\s+but\s+/i)
          .map(clean).filter(Boolean);
        if (chunks.length >= ins.sentences) {
          out = chunks.slice(0, ins.sentences)
            .map((c) => `${c.charAt(0).toUpperCase()}${c.slice(1)}.`)
            .join(' ');
        }
      }
    }
    if (ins.maxWords && ins.maxWords > 1 && !ins.format && !ins.listCount) {
      const words = wordsOf(out);
      if (words.length > ins.maxWords) {
        out = words.slice(0, ins.maxWords).join(' ').replace(/[,;:]+$/, '');
      }
    }
  }

  if (ins.startWith && !ins.yesNoOnly) {
    const want = ins.startWith;
    if (!out.toLowerCase().startsWith(want.toLowerCase())) {
      out = ins.oneWord || ins.maxWords === 1
        ? want
        : `${want} ${out.charAt(0).toLowerCase()}${out.slice(1)}`;
    }
  }
  if (ins.endWith && !ins.yesNoOnly && !(ins.oneWord || ins.maxWords === 1)) {
    if (!out.toLowerCase().replace(/[.!?]+$/, '').endsWith(ins.endWith.toLowerCase())) {
      out = `${out.replace(/[.!?]+$/, '')} ${ins.endWith}`;
    }
  }
  if (ins.noEmoji) {
    out = out.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/\s+/g, ' ').trim();
  }
  if (ins.noLetter) {
    // A start/end word containing the banned letter loses to the
    // lipogram; verifyInstructions will flag that conflict.
    out = out.split('\n').map((line) => stripLetter(line, ins.noLetter)).join('\n');
  }
  if (ins.case === 'upper') out = out.toUpperCase();
  else if (ins.case === 'lower') out = out.toLowerCase();
  return out;
}

/**
 * Check an answer against constraints, constraint by constraint.
 * -> { ok, violations: [type...], checks: [{type, ok, detail}] }
 */
export function verifyInstructions(answer, instructions) {
  const ins = normalizeInstructions(instructions);
  const out = String(answer ?? '');
  const checks = [];
  const check = (type, ok, detail) => checks.push({ type, ok: Boolean(ok), detail });

  if (ins.yesNoOnly) {
    check('yes-no', /^(yes|no)[.!]?$/i.test(clean(out)), 'answer is only yes or no');
  }
  if (ins.oneWord || ins.maxWords === 1) {
    check('one-word', wordsOf(out).length === 1, `${wordsOf(out).length} word(s)`);
  } else if (ins.maxWords) {
    check('max-words', wordsOf(out).length <= ins.maxWords,
      `${wordsOf(out).length}/${ins.maxWords} words`);
  }
  if (ins.listCount) {
    const items = splitItems(out);
    check('list-count', items.length === ins.listCount,
      `${items.length}/${ins.listCount} items`);
  }
  if (ins.format === 'bullets') {
    const lines = out.split(/\n+/).filter((l) => clean(l));
    check('format', lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l)),
      'every line is a bullet');
  } else if (ins.format === 'numbered') {
    const lines = out.split(/\n+/).filter((l) => clean(l));
    check('format', lines.length > 0 &&
      lines.every((l, i) => new RegExp(String.raw`^\s*${i + 1}[.)]\s+`).test(l)),
      'lines numbered in order');
  }
  if (ins.rhyme && !ins.yesNoOnly && !ins.oneWord) {
    const lines = out.split(/\n+/).map(clean).filter(Boolean);
    check('rhyme', lines.length >= 2 &&
      rhymes(endWord(lines[lines.length - 2]), endWord(lines[lines.length - 1])),
      lines.length >= 2
        ? `ends "${endWord(lines[lines.length - 2])}" / "${endWord(lines[lines.length - 1])}"`
        : 'needs two lines to rhyme');
  }
  if (ins.case === 'upper') {
    check('case', out === out.toUpperCase() && /[A-Z]/.test(out), 'all uppercase');
  } else if (ins.case === 'lower') {
    check('case', out === out.toLowerCase(), 'all lowercase');
  }
  if (ins.noLetter) {
    check('no-letter', !new RegExp(ins.noLetter, 'i').test(out),
      `no letter "${ins.noLetter}"`);
  }
  if (ins.startWith) {
    check('start-with', clean(out).toLowerCase().startsWith(ins.startWith.toLowerCase()),
      `starts with "${ins.startWith}"`);
  }
  if (ins.endWith) {
    check('end-with',
      clean(out).toLowerCase().replace(/[.!?]+$/, '').endsWith(ins.endWith.toLowerCase()),
      `ends with "${ins.endWith}"`);
  }
  if (ins.length === 'short') {
    check('length', wordsOf(out).length <= SHORT_MAX_WORDS,
      `${wordsOf(out).length} words (short <= ${SHORT_MAX_WORDS})`);
  } else if (ins.length === 'long') {
    check('length', wordsOf(out).length >= LONG_MIN_WORDS,
      `${wordsOf(out).length} words (long >= ${LONG_MIN_WORDS})`);
  }
  if (ins.sentences && !ins.format && !ins.listCount) {
    const count = (out.match(/[.!?]+(?=\s|$)/g) ?? []).length || (clean(out) ? 1 : 0);
    check('sentences', count === ins.sentences, `${count}/${ins.sentences} sentences`);
  }
  if (ins.noEmoji) {
    check('no-emoji', !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(out), 'no emoji');
  }

  const violations = checks.filter((c) => !c.ok).map((c) => c.type);
  return { ok: violations.length === 0, violations, checks };
}
