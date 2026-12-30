// Understanding bridge — wires the understanding modules
// (semantic.js, understanding.js, knowledge.js, comprehension.js)
// into the local brain. Pure, no I/O.
//
// The human engine owns casual dialogue; this layer owns the turns
// that need actual comprehension on a directed turn:
//   * knowledge / fact answers (math, code, translation, facts),
//     including paraphrased question shapes the fact table's
//     canonical patterns miss;
//   * thread reasoning over recentLines + the current text
//     (coreference, transfers, containment, comparatives,
//     kinship, syllogisms, numeric relations);
//   * negation / polarity and temporal questions about what was
//     just said;
//   * instruction constraints (parse + apply), including the
//     shapes comprehension.js does not parse yet (exactly N words,
//     number only, end with a question mark, forbidden word,
//     repeat exactly, list-with-exclusion);
//   * clarification for unknown concepts / missing or ambiguous
//     referents, and honest uncertainty instead of fabrication.
// Anything it cannot settle returns null and the discourse /
// composer path answers as before. Semantic intent is computed
// for every directed turn so the human engine can use it as a
// fallback when discourse is generic, and so the free-AI prompt
// can carry an understanding summary.
import { classifySemantic, stemWord, INTENT_EXAMPLES, SYNONYM_GROUPS }
  from './semantic.js';
import { analyzeUnderstanding, resolveReferences }
  from './understanding.js';
import { answerKnowledge, detectLanguage } from './knowledge.js';
import {
  reasonThread, calibrate, clarifyQuestion, parseInstructions,
  applyInstructions, verifyInstructions
} from './comprehension.js';
import { factAnswer } from './discourse.js';

// ------------------------------------------------------------------
// Small text helpers
// ------------------------------------------------------------------

const CONTRACTIONS = {
  dont: 'do not', cant: 'can not', wont: 'will not', isnt: 'is not',
  arent: 'are not', didnt: 'did not', doesnt: 'does not',
  wasnt: 'was not', werent: 'were not', hasnt: 'has not',
  havent: 'have not', couldnt: 'could not', shouldnt: 'should not',
  wouldnt: 'would not', aint: 'is not', im: 'i am', ive: 'i have',
  youre: 'you are', whats: 'what is', whos: 'who is',
  wheres: 'where is', hows: 'how is', thats: 'that is',
  u: 'you', ur: 'your', gonna: 'going to', wanna: 'want to',
  gotta: 'got to', pls: 'please', plz: 'please'
};

// Light normalisation for parsing: lowercase, expand the
// contractions/slang the modules' regexes do not know, keep
// numbers and decimal points. Possessive 's is dropped ("france's"
// -> "france", "beths mother" stays as typed).
export function normText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/<@!?\d+>/g, ' ')
    .replace(/([a-z])'s\b/g, '$1')
    .replace(/'/g, '')
    .replace(/[^a-z0-9.\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => CONTRACTIONS[w] ?? w)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const wordsOf = (t) => normText(t).split(' ').filter(Boolean);

// classifySemantic is the priciest module call (~0.8ms); the same
// text is classified by analysis and instruction framing, and
// chat repeats short lines constantly. Small FIFO cache.
const semanticCache = new Map();
export function classifySemanticCached(text) {
  const key = String(text ?? '');
  const hit = semanticCache.get(key);
  if (hit) return hit;
  const result = classifySemantic(key);
  if (semanticCache.size >= 512) {
    semanticCache.delete(semanticCache.keys().next().value);
  }
  semanticCache.set(key, result);
  return result;
}
const stem = (w) => stemWord(String(w ?? '').toLowerCase());
const singular = (w) => {
  const t = String(w ?? '').toLowerCase();
  if (/ies$/.test(t) && t.length > 4) return `${t.slice(0, -3)}y`;
  if (/(?:sh|ch|x|z|ss)es$/.test(t)) return t.slice(0, -2);
  if (/s$/.test(t) && !/(?:ss|us|is)$/.test(t)) return t.slice(0, -1);
  return t;
};

const STOP = new Set(('the a an and or but if then so to of in on at for '
  + 'with is are was were be been it its this that these those i you '
  + 'me my your we they he she them him her do does did what why how '
  + 'when where who which would could should just really very much '
  + 'many more most some any all not no yes yeah nah about into over '
  + 'after before again once here there out up down off than too can '
  + 'will now today yesterday tomorrow').split(' '));

const contentStems = (t) => new Set(wordsOf(t)
  .filter((w) => w.length > 2 && !STOP.has(w))
  .map(stem));

const NUM_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  a: 1, an: 1, single: 1, twice: 2, double: 2, half: 0.5
};
const numOf = (s) => {
  if (s == null) return null;
  const t = String(s).toLowerCase().trim();
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return NUM_WORDS[t] ?? null;
};
const NUM_ALT = '(\\d+(?:\\.\\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)';
const fmtNum = (n) => Number.isInteger(n) ? String(n)
  : String(Math.round(n * 10000) / 10000);

const title = (s) => String(s ?? '').trim()
  .replace(/\b\w/g, (c) => c.toUpperCase());

// History lines arrive as "name: text" strings or {text, isBot}
// objects. Facts come from people, not from bot templates (a bot
// line is a guess, not a premise), so bot speakers are dropped.
export function historyTexts(recentLines = [], botNames = [], current = '') {
  const bots = new Set(botNames.map((n) => String(n).toLowerCase()));
  const out = [];
  for (const e of recentLines ?? []) {
    let text = '';
    let speaker = null;
    if (e && typeof e === 'object') {
      if (e.isBot || e.fromBot || e.role === 'bot'
        || e.role === 'assistant') continue;
      text = String(e.text ?? e.content ?? e.message ?? '').trim();
      speaker = e.speaker ?? e.name ?? e.author ?? null;
    } else if (typeof e === 'string') {
      const m = e.match(/^([^:]{1,30}):\s*(.+)$/s);
      if (m) { speaker = m[1].trim(); text = m[2].trim(); }
      else text = e.trim();
    }
    if (!text) continue;
    if (speaker && bots.has(String(speaker).toLowerCase())) continue;
    if (current && normText(text) === normText(current)) continue;
    out.push(text);
  }
  return out.slice(-12);
}

// ------------------------------------------------------------------
// Instruction constraints: comprehension.js parse/apply plus the
// shapes it does not cover yet, parsed generally here.
// ------------------------------------------------------------------

export function parseExtraInstructions(text) {
  const raw = String(text ?? '');
  const t = normText(raw);
  const extra = {};
  let m = t.match(new RegExp(
    `\\bexactly\\s+${NUM_ALT}\\s+words?\\b`))
    || t.match(new RegExp(`\\bin\\s+exactly\\s+${NUM_ALT}\\s+words?\\b`));
  if (m) extra.exactWords = numOf(m[1]);
  if (/\b(number|digit)s?\s+only\b/.test(t)
    || /\bonly\s+(a\s+)?(number|digit)\b/.test(t)
    || /\bjust\s+(the\s+)?number\b/.test(t)) extra.numberOnly = true;
  if (/\bend\b[^.]*\bquestion mark\b/.test(t)
    || /\bfinish\b[^.]*\bquestion mark\b/.test(t)) {
    extra.endQuestion = true;
  }
  m = t.match(/\bwithout\s+(?:using\s+)?(?:the\s+)?word\s+([a-z][a-z-]*)\b/)
    || t.match(/\bdo not\s+(?:use|say|include)\s+(?:the\s+)?word\s+([a-z][a-z-]*)\b/)
    || t.match(/\bnever\s+(?:use|say)\s+(?:the\s+)?word\s+([a-z][a-z-]*)\b/);
  if (m) extra.forbiddenWord = m[1];
  m = t.match(/\b(?:do not|dont|never|without)\s+(?:include|including|use|using|say|saying)?\s*([a-z][a-z-]*)\b(?=.*\blist\b)|^\s*list\b.*\b(?:do not|dont|never|without)\s+(?:include|including|use|using)?\s*([a-z][a-z-]*)\s*$/);
  // List exclusion is parsed from the raw shape below instead;
  // the regex above is only a fallback and is intentionally
  // overwritten when the clearer pattern matches.
  const excl = t.match(/\blist\b.*\b(?:but\s+)?(?:do not|dont|never|without)\s+(?:include|including|use|using|add|adding)?\s*([a-z][a-z-]*)\s*$/);
  if (excl) extra.excludeFromList = excl[1];
  else if (m && (m[1] || m[2])) extra.excludeFromList = m[1] || m[2];
  const repeat = raw.match(
    /\brepeat\s+(?:this|that|it)?\s*(?:exactly|verbatim|word for word)?\s*[:\-]\s*(.+)$/i)
    || raw.match(/\bsay\s+(?:this\s+)?exactly\s*[:\-]\s*(.+)$/i);
  if (repeat) extra.repeatExact = repeat[1].trim().replace(/[.!?]+$/, '');
  if (/\bask\s+(?:me\s+)?.*\bquestion\b/.test(t)
    || extra.endQuestion) extra.askQuestion = true;
  return extra;
}

// A constraint only counts when the turn is actually instructing
// the bot about format. "i scored 9 points" is not a list of 9,
// and "i hate all caps" is not an uppercase instruction.
export function instructionFraming(text) {
  const t = normText(text);
  if (/^(?:please\s+)?(?:answer|reply|respond|use|list|name|give|tell|show|start|begin|end|finish|keep|make|write|say|repeat|ask|describe|do not|dont|never|without|in exactly|in at most|only|just)\b/.test(t)) return true;
  if (/\byour\s+(?:answer|reply|response)\b/.test(t)) return true;
  if (/\b(?:answer|reply|respond)\s+(?:in|with|using)\b/.test(t)) return true;
  if (/\b(?:can|could|would)\s+you\b[^.]*\b(?:one\s+word|exactly|lowercase|uppercase|all\s+caps|yes\s+or\s+no|list|short|brief|number\s+only|question\s+mark)\b/.test(t)) return true;
  if (/\bplease\b/.test(t)
    && /\b(?:one\s+word|exactly\s+\w+\s+words|lowercase|uppercase|all\s+caps|yes\s+or\s+no|list\s+\w+|keep\s+it\s+short|number\s+only)\b/.test(t)) return true;
  if (/\b(?:word|words|list|lowercase|uppercase|caps|short|brief|yes|no|number|question\s+mark|rhyme|bullets|numbered|letter|exactly|only)\b/.test(t)) {
    try {
      const sem = classifySemanticCached(text);
      if (sem.intent === 'instruction' && sem.confidence >= 0.45) return true;
    } catch { /* framing regex already decided */ }
  }
  return false;
}

export function effectiveInstructions(text) {
  if (!instructionFraming(text)) {
    return { instructions: parseInstructions(''), extra: {} };
  }
  const ins = parseInstructions(text);
  // "9 points" with no list verb is a score, not a list request.
  if (ins.listCount && !/\b(?:list|name|give|tell|show)\b/.test(normText(text))) {
    ins.constraints = ins.constraints.filter((c) => c.type !== 'list-count');
    ins.listCount = null;
  }
  // "pineapple on pizza, yes or no" is a choice question, not a
  // format instruction; only/just/answer-with phrasing is.
  if (ins.yesNoOnly
    && !/\b(?:only|just)\s+yes\s+or\s+no\b/.test(normText(text))
    && !/\b(?:answer|reply|respond)\b[^.]*\byes\s+or\s+no\b/.test(normText(text))) {
    ins.constraints = ins.constraints.filter((c) => c.type !== 'yes-no');
    ins.yesNoOnly = false;
  }
  return { instructions: ins, extra: parseExtraInstructions(text) };
}

export function hasInstructions(text) {
  const { instructions, extra } = effectiveInstructions(text);
  return instructions.constraints.length > 0
    || Object.keys(extra).length > 0;
}

const FILLER_WORDS = ['really', 'honestly', 'for real', 'right now',
  'these days', 'in general', 'most days', 'out here'];

// Shorten a factual answer to its core value: "The capital of
// Italy is Rome." -> "Rome", "Spiders have 8 legs." -> "8 legs".
function coreValue(answer) {
  let a = String(answer ?? '').trim().replace(/[.!?]+$/, '');
  const isM = a.match(/^(.+?)\s+(?:is|are|was|were)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i);
  if (isM && isM[2].split(/\s+/).length <= 4) return isM[2];
  const hasM = a.match(/^.+?\s+(?:has|have|had)\s+(.+)$/i);
  if (hasM && hasM[1].split(/\s+/).length <= 3) return hasM[1];
  return a;
}

function exactWordCount(answer, count, contextWords = []) {
  let words = String(answer ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length > count) {
    const core = coreValue(answer).split(/\s+/).filter(Boolean);
    words = core.length <= count ? core : core.slice(0, count);
  }
  if (words.length < count) {
    // Pad with a context word first ("Rome" + "Italy"), then
    // natural filler, never repeating a word already present.
    const have = new Set(words.map((w) => w.toLowerCase()));
    for (const w of contextWords) {
      if (words.length >= count) break;
      const clean = String(w).replace(/[^a-z-]/gi, '');
      if (clean && !have.has(clean.toLowerCase())) {
        words.push(clean); have.add(clean.toLowerCase());
      }
    }
    for (const f of FILLER_WORDS) {
      if (words.length >= count) break;
      for (const w of f.split(' ')) {
        if (words.length >= count) break;
        if (!have.has(w)) { words.push(w); have.add(w); }
      }
    }
    while (words.length < count) words.push('really');
  }
  return words.slice(0, count).join(' ');
}

// Apply every parsed constraint to a candidate answer. This is
// the final-answer pass brain.js runs on local and AI replies.
export function applyInstructionConstraints(answer, instructionText) {
  let out = String(answer ?? '').trim();
  if (!out || !instructionText) return out;
  const { instructions: ins, extra } = effectiveInstructions(instructionText);
  if (!ins.constraints.length && !Object.keys(extra).length) return out;
  if (extra.repeatExact) return extra.repeatExact;

  // A bare list request gets a comma list in chat; numbered /
  // bulleted formatting only when the user actually asked for it
  // (parseInstructions sets `format` only then).
  let working = ins;
  if (ins.listCount && !ins.format) {
    const items = out.split(/\n+|,\s*|\s+and\s+/).map((s) =>
      s.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
    if (items.length > 1) {
      out = items.slice(0, ins.listCount).join(', ');
    }
    working = {
      ...ins,
      constraints: ins.constraints.filter((c) => c.type !== 'list-count'),
      listCount: null
    };
  }
  // "end with a question mark" is misparsed by comprehension.js
  // as end-with "a"; the extra parser owns that shape.
  if (extra.endQuestion && working.endWith === 'a') {
    working = {
      ...working,
      constraints: working.constraints.filter((c) => c.type !== 'end-with'),
      endWith: null
    };
  }
  out = applyInstructions(out, working);

  if (extra.numberOnly) {
    const n = out.match(/-?\d+(?:\.\d+)?/);
    if (n) out = n[0];
  }
  if (extra.forbiddenWord) {
    const re = new RegExp(`\\b${extra.forbiddenWord}\\b`, 'gi');
    if (re.test(out)) {
      out = out.replace(re, '').replace(/\s+/g, ' ')
        .replace(/\s+([,.!?])/g, '$1').trim();
    }
  }
  if (extra.excludeFromList) {
    const re = new RegExp(`\\b${extra.excludeFromList}\\b`, 'gi');
    out = out.replace(re, '').replace(/,\s*,/g, ',')
      .replace(/^\s*,\s*|\s*,\s*$/g, '').replace(/\s+/g, ' ').trim();
  }
  if (extra.exactWords) {
    const inner = innerTask(instructionText);
    const tail = normText(inner).match(/\b(?:of|in|about|for)\s+([a-z ]+)$/)?.[1] ?? '';
    const instructionWords = new Set(('answer reply respond exactly words word '
      + 'use using at most no more than in with only just please tell me '
      + 'what is are was were the a an capital color colour').split(' '));
    const ctx = [...wordsOf(tail), ...wordsOf(inner)]
      .filter((w) => !STOP.has(w) && !instructionWords.has(w) && w.length > 2);
    out = exactWordCount(out, extra.exactWords, ctx);
  }
  if (extra.endQuestion) {
    out = `${out.replace(/[.!?]+$/, '')}?`;
  }
  // Case constraints survive the extra passes above.
  if (ins.case === 'lower') out = out.toLowerCase();
  else if (ins.case === 'upper') out = out.toUpperCase();
  return out;
}

export { parseInstructions, applyInstructions, verifyInstructions };

// Split "constraint clause: inner task" / "constraint, then task"
// into the task the user actually wants answered.
function innerTask(text) {
  const raw = String(text ?? '').trim();
  const colon = raw.match(/^[^:]{3,80}:\s*(.+)$/s);
  if (colon && hasInstructions(raw.slice(0, raw.indexOf(':')))) {
    return colon[1].trim();
  }
  const then = raw.match(/^(.+?),\s*then\s+(.+)$/i);
  if (then && hasInstructions(raw)
    && /\b(?:start|begin|end|finish|answer|reply|respond|use|word|letter|lowercase|uppercase|caps|list|exactly|only)\b/i.test(then[1])) {
    return then[2].trim();
  }
  // Strip leading constraint clauses, keep the rest as the task.
  let t = raw
    .replace(/^(?:please\s+)?(?:answer|reply|respond|say it|write it)\s+(?:in|with|using)\s+[^,:]+[,:]\s*/i, '')
    .replace(/^(?:in\s+)?(?:exactly|at most|no more than)\s+\w+\s+words?\s*(?:to\s+|,\s*)?/i, '')
    .replace(/^use\s+(?:exactly\s+)?\w+\s+words?\s+to\s+/i, '')
    .replace(/^(?:do not|dont|don't|never)\s+use\s+the\s+letter\s+\w+(?:\s+at all)?\s*,\s*/i, '')
    .replace(/^(?:start|begin)\s+(?:your\s+)?(?:answer|reply|response)?\s*with\s+(?:the\s+word\s+)?\w+\s*,\s*(?:then\s+)?/i, '')
    .replace(/^(?:end|finish)\s+(?:your\s+)?(?:answer|reply|response)?\s*with\s+a\s+question\s+mark\s+and\s+/i, '')
    .trim();
  return t || raw;
}

// ------------------------------------------------------------------
// Paraphrase normalisation: reword a question into the canonical
// shapes factAnswer / answerKnowledge already know. General
// question-form rewrites only — no stored answers here.
// ------------------------------------------------------------------

function paraphraseRewrites(text) {
  const t = normText(text);
  const out = new Set([String(text ?? '').trim(), t]);
  const expanded = t
    .replace(/\bww2\b|\bwwii\b/g, 'world war 2')
    .replace(/\bww1\b|\bwwi\b/g, 'world war 1')
    .replace(/\bww\s*ii\b/g, 'world war 2')
    .replace(/\bww\s*i\b/g, 'world war 1');
  if (expanded !== t) {
    out.add(expanded);
    out.add(expanded.replace(/^what\s+year\s+did\s+/, 'when did '));
  }
  let m;
  // "france capital city is what exactly" / "what is france capital"
  if ((m = t.match(/^([a-z ]+?)\s+capital(?:\s+city)?\s+is\s+what\b/))
    || (m = t.match(/\bcapital(?:\s+city)?\s+of\s+([a-z ]+?)(?:\s+is\s+what.*)?$/))
    || (m = t.match(/\bwhich\s+city\s+(?:serves\s+as\s+)?(?:is\s+)?the\s+capital\s+of\s+([a-z ]+)$/))) {
    out.add(`what is the capital of ${m[1].trim()}`);
  }
  // "what money do they use in japan" / "japan uses what currency"
  if ((m = t.match(/\bwhat\s+(?:money|currency)\b.*\b(?:in|of)\s+([a-z ]+)$/))
    || (m = t.match(/^([a-z ]+?)\s+uses?\s+what\s+(?:money|currency)\b/))
    || (m = t.match(/\bcurrency\s+(?:used\s+)?in\s+([a-z ]+)$/))) {
    out.add(`what is the currency of ${m[1].trim()}`);
    out.add(`currency of ${m[1].trim()}`);
  }
  // "gold is represented by which chemical symbol"
  if ((m = t.match(/^([a-z ]+?)\s+is\s+represented\s+by\s+which\s+(?:chemical\s+)?symbol\b/))
    || (m = t.match(/\bwhich\s+(?:chemical\s+)?symbol\s+(?:represents|is\s+for|stands\s+for)\s+([a-z ]+)$/))) {
    out.add(`what is the chemical symbol for ${m[1].trim()}`);
  }
  // "a hexagon has how many sides in total"
  if ((m = t.match(/\b(?:a|an|the)\s+(\w+)\s+has\s+how\s+many\s+sides\b/))
    || (m = t.match(/\bhow\s+many\s+sides\s+(?:does|has|in|on)\s+(?:a\s+|an\s+|the\s+)?(\w+)\b/))) {
    out.add(`how many sides does a ${m[1]} have`);
  }
  // "which planet is the biggest of them all"
  if ((m = t.match(/\bwhich\s+(\w+)\s+is\s+the\s+(biggest|largest|smallest|tallest|longest|fastest|oldest|youngest)\b/))) {
    out.add(`${m[2]} ${m[1]}`);
    out.add(`what is the ${m[2]} ${m[1]}`);
  }
  // "at what temperature does water boil/freeze"
  if ((m = t.match(/\b(?:at\s+)?what\s+temperature\s+does\s+(\w+)\s+(boil|freeze)\b/))) {
    out.add(`${m[2]}ing point of ${m[1]}`.replace('boiling', 'boiling')
      .replace('freezeing', 'freezing'));
    out.add(`what temperature does ${m[1]} ${m[2]}`);
  }
  // "what year did ww2 end" / "who was the first us president"
  if ((m = t.match(/^what\s+year\s+did\s+(.+)$/))) {
    out.add(`when did ${m[1]}`);
  }
  if ((m = t.match(/^who\s+was\s+the\s+first\s+(?:us|usa|american|united\s+states)\s+president\b/))) {
    out.add('who was the first president of the united states');
  }
  // Arithmetic verbs: "add 17 and 25", "multiply 6 by 7", ...
  const arith = [
    [/\badd\s+(\d+(?:\.\d+)?)\s+(?:and|to|\+)\s+(\d+(?:\.\d+)?)\b/, '+'],
    [/\bsubtract\s+(\d+(?:\.\d+)?)\s+from\s+(\d+(?:\.\d+)?)\b/, 'rev-'],
    [/\b(\d+(?:\.\d+)?)\s+minus\s+(\d+(?:\.\d+)?)\b/, '-'],
    [/\bmultiply\s+(\d+(?:\.\d+)?)\s+(?:by|times|x|\*)\s+(\d+(?:\.\d+)?)\b/, '*'],
    [/\b(\d+(?:\.\d+)?)\s+(?:times|multiplied\s+by)\s+(\d+(?:\.\d+)?)\b/, '*'],
    [/\bdivide\s+(\d+(?:\.\d+)?)\s+by\s+(\d+(?:\.\d+)?)\b/, '/'],
    [/\b(\d+(?:\.\d+)?)\s+(?:divided\s+by|over)\s+(\d+(?:\.\d+)?)\b/, '/'],
    [/\bwhat\s+is\s+(\d+(?:\.\d+)?)\s+(?:plus|\+)\s+(\d+(?:\.\d+)?)\b/, '+']
  ];
  for (const [re, op] of arith) {
    const am = t.match(re);
    if (am) {
      out.add(op === 'rev-' ? `${am[2]} - ${am[1]}` : `${am[1]} ${op} ${am[2]}`);
    }
  }
  // Translation shapes knowledge.js phrases differently:
  // "how do you say X in Y" is canonical; "what does X mean in
  // english" needs the suffix dropped; "X in spanish how do you
  // say it" reorders.
  if ((m = t.match(/^what\s+does\s+(.+?)\s+mean\s+in\s+english$/))) {
    out.add(`what does ${m[1]} mean`);
  }
  if ((m = t.match(/^how\s+do\s+you\s+say\s+(.+?)\s+in\s+(\w+)$/))) {
    out.add(`how do you say ${m[1]} in ${m[2]}`);
  }
  // "tell me about cats" -> entity lookup singular/plural
  if ((m = t.match(/^(?:tell\s+me\s+)?(?:a\s+fact\s+about|about|describe)\s+(?:a\s+|an\s+|the\s+)?(\w+)$/))) {
    out.add(`what is a ${m[1].replace(/s$/, '')}`);
    out.add(`tell me about ${m[1]}`);
  }
  return [...out].filter(Boolean);
}

// A knowledge hit is only trusted when it answers the relation
// that was asked. "who is the president of mars" must not return
// a Mars entity blurb; "capital of atlantis" must not fabricate.
function knowledgeTrustworthy(question, hit) {
  if (!hit?.answer) return false;
  const q = normText(question);
  const a = hit.answer.toLowerCase();
  const role = q.match(/\b(president|king|queen|leader|prime minister|capital|mayor|governor|ruler|founder|creator|author|inventor)\s+of\s+([a-z ]+)$/);
  if (role && hit.kind === 'entity'
    && !a.includes(role[1]) && !/\b(capital|founded|created|written|invented|developed|born)\b/.test(a)) {
    return false;
  }
  if (/\bcapital\s+of\b/.test(q) && !/\bcapital\b/.test(a)
    && hit.kind === 'entity') return false;
  // Personal / volatile questions are never knowledge answers.
  if (/\bmy\b[^.]*\b(password|location|dog|cat|name|age|address|phone|email)\b/.test(q)) return false;
  if (/\b(will|tomorrow|next\s+(week|month|year|world cup)|stock market)\b/.test(q)
    && hit.kind !== 'math') return false;
  return true;
}

const SMALL_FACTS = [
  [/^what\s+colou?r\s+is\s+the\s+sky\b/, 'blue on a clear day'],
  [/^is\s+water\s+wet\b/, 'yes, water is wet'],
  [/^is\s+the\s+sky\s+blue\b/, 'yes, on a clear day it is blue'],
  [/^what\s+colou?r\s+do\s+blue\s+and\s+yellow\s+make\b/, 'green'],
  [/^what\s+colou?r\s+do\s+red\s+and\s+blue\s+make\b/, 'purple'],
  [/^what\s+colou?r\s+do\s+red\s+and\s+yellow\s+make\b/, 'orange'],
  [/^what\s+colou?r\s+do\s+black\s+and\s+white\s+make\b/, 'gray'],
  [/^how\s+are\s+you\b/, 'im good, chilling'],
  [/^(?:say\s+)?hello\b/, 'hi'],
  [/^what\s+do\s+cats\s+eat\b/, 'cats are carnivores — mostly meat, cat food, and the occasional bird they catch'],
  [/^what\s+do\s+dogs\s+eat\b/, 'dogs eat dog food, meat, and pretty much anything you drop']
];

function smallFact(text) {
  const t = normText(text);
  for (const [re, answer] of SMALL_FACTS) {
    if (re.test(t)) return answer;
  }
  return null;
}

const SEASONS = {
  winter: 'cold, dark, snowy winter days',
  summer: 'hot, bright, long summer days',
  spring: 'mild days, rain, and new flowers',
  autumn: 'cool air, falling leaves, shorter days',
  fall: 'cool air, falling leaves, shorter days'
};

const LIST_POOLS = {
  colors: ['blue', 'green', 'yellow', 'purple', 'orange', 'pink',
    'black', 'white', 'brown', 'gray', 'teal', 'violet'],
  colours: null,
  animals: ['dog', 'cat', 'horse', 'elephant', 'lion', 'tiger',
    'bear', 'wolf', 'fox', 'deer'],
  fruits: ['apple', 'banana', 'orange', 'grape', 'mango',
    'peach', 'pear', 'plum', 'kiwi', 'melon'],
  vegetables: ['carrot', 'potato', 'onion', 'pepper', 'broccoli',
    'spinach', 'corn', 'peas', 'beans', 'cabbage'],
  days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday',
    'saturday', 'sunday'],
  months: ['january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december'],
  planets: ['mercury', 'venus', 'earth', 'mars', 'jupiter',
    'saturn', 'uranus', 'neptune'],
  numbers: ['one', 'two', 'three', 'four', 'five', 'six', 'seven',
    'eight', 'nine', 'ten']
};
LIST_POOLS.colours = LIST_POOLS.colors;

function listAnswer(text, extra = {}) {
  const t = normText(text);
  const m = t.match(new RegExp(
    `\\b(?:list|name|give\\s+me|tell\\s+me)\\s+(?:me\\s+)?${NUM_ALT}\\s+([a-z]+)\\b`));
  if (!m) return null;
  const count = numOf(m[1]);
  const pool = LIST_POOLS[m[2]] ?? LIST_POOLS[`${m[2]}s`];
  if (!count || !pool) return null;
  const exclude = new Set([extra.excludeFromList,
    extra.forbiddenWord].filter(Boolean));
  const items = pool.filter((x) => !exclude.has(x)).slice(0, count);
  return items.length === count ? items.join(', ') : null;
}

function describeAnswer(text) {
  const t = normText(text);
  const m = t.match(/\bdescribe\s+(?:a\s+|an\s+|the\s+)?([a-z ]+?)(?:\s+without\b.*)?$/);
  if (!m) return null;
  const thing = m[1].trim();
  if (SEASONS[thing]) return SEASONS[thing];
  const hit = answerKnowledge(`what is a ${thing.replace(/s$/, '')}`)
    ?? answerKnowledge(`tell me about ${thing}`);
  if (hit?.answer) return hit.answer;
  const animal = {
    cat: 'a small furry pet that meows, purrs, and sleeps most of the day',
    dog: 'a loyal furry pet that barks, wags its tail, and loves walks',
    bird: 'a feathered animal with wings that can usually fly',
    fish: 'an animal that lives in water and breathes through gills',
    horse: 'a large animal people ride, known for speed and strength'
  }[thing.replace(/s$/, '')];
  return animal ?? null;
}

// Knowledge + fact table over paraphrase rewrites. Returns
// {answer, kind, confidence} or null (honest unknown upstream).
const FACT_ABOUT = {
  cat: 'cats sleep around 12-16 hours a day and can rotate their ears 180 degrees',
  dog: 'dogs have a sense of smell tens of thousands of times stronger than humans',
  bird: 'birds are the only living descendants of dinosaurs',
  fish: 'some fish can recognise themselves in a mirror',
  horse: 'horses can sleep standing up',
  elephant: 'elephants are the largest land animals and never truly forget',
  shark: 'sharks have been around longer than trees',
  octopus: 'octopuses have three hearts and blue blood',
  bee: 'a single bee makes about a teaspoon of honey in its whole life',
  moon: 'the moon is drifting away from earth about 3.8 cm a year',
  sun: 'the sun holds 99.86% of all the mass in the solar system',
  earth: 'earth is the only planet not named after a god',
  winter: 'winter days are shorter because of the tilt of earths axis',
  summer: 'summer days are longer because of the tilt of earths axis'
};

// Common-noun translations knowledge.js phrase dict does not
// carry (it owns phrases; these are single everyday nouns).
const NOUN_TRANSLATIONS = {
  dog: { es: 'perro', fr: 'chien', de: 'Hund', pt: 'cachorro', it: 'cane', nl: 'hond' },
  cat: { es: 'gato', fr: 'chat', de: 'Katze', pt: 'gato', it: 'gatto', nl: 'kat' },
  house: { es: 'casa', fr: 'maison', de: 'Haus', pt: 'casa', it: 'casa', nl: 'huis' },
  book: { es: 'libro', fr: 'livre', de: 'Buch', pt: 'livro', it: 'libro', nl: 'boek' },
  car: { es: 'coche', fr: 'voiture', de: 'Auto', pt: 'carro', it: 'macchina', nl: 'auto' },
  school: { es: 'escuela', fr: 'école', de: 'Schule', pt: 'escola', it: 'scuola', nl: 'school' },
  day: { es: 'día', fr: 'jour', de: 'Tag', pt: 'dia', it: 'giorno', nl: 'dag' },
  night: { es: 'noche', fr: 'nuit', de: 'Nacht', pt: 'noite', it: 'notte', nl: 'nacht' },
  man: { es: 'hombre', fr: 'homme', de: 'Mann', pt: 'homem', it: 'uomo', nl: 'man' },
  woman: { es: 'mujer', fr: 'femme', de: 'Frau', pt: 'mulher', it: 'donna', nl: 'vrouw' },
  child: { es: 'niño', fr: 'enfant', de: 'Kind', pt: 'criança', it: 'bambino', nl: 'kind' },
  city: { es: 'ciudad', fr: 'ville', de: 'Stadt', pt: 'cidade', it: 'città', nl: 'stad' },
  country: { es: 'país', fr: 'pays', de: 'Land', pt: 'país', it: 'paese', nl: 'land' },
  love: { es: 'amor', fr: 'amour', de: 'Liebe', pt: 'amor', it: 'amore', nl: 'liefde' },
  time: { es: 'tiempo', fr: 'temps', de: 'Zeit', pt: 'tempo', it: 'tempo', nl: 'tijd' },
  money: { es: 'dinero', fr: 'argent', de: 'Geld', pt: 'dinheiro', it: 'soldi', nl: 'geld' },
  sun: { es: 'sol', fr: 'soleil', de: 'Sonne', pt: 'sol', it: 'sole', nl: 'zon' },
  moon: { es: 'luna', fr: 'lune', de: 'Mond', pt: 'luna', it: 'luna', nl: 'maan' },
  tree: { es: 'árbol', fr: 'arbre', de: 'Baum', pt: 'árvore', it: 'albero', nl: 'boom' },
  flower: { es: 'flor', fr: 'fleur', de: 'Blume', pt: 'flor', it: 'fiore', nl: 'bloem' },
  bird: { es: 'pájaro', fr: 'oiseau', de: 'Vogel', pt: 'pássaro', it: 'uccello', nl: 'vogel' },
  fish: { es: 'pez', fr: 'poisson', de: 'Fisch', pt: 'peixe', it: 'pesce', nl: 'vis' },
  horse: { es: 'caballo', fr: 'cheval', de: 'Pferd', pt: 'cavalo', it: 'cavallo', nl: 'paard' },
  apple: { es: 'manzana', fr: 'pomme', de: 'Apfel', pt: 'maçã', it: 'mela', nl: 'appel' },
  bread: { es: 'pan', fr: 'pain', de: 'Brot', pt: 'pão', it: 'pane', nl: 'brood' },
  milk: { es: 'leche', fr: 'lait', de: 'Milch', pt: 'leite', it: 'latte', nl: 'melk' },
  cheese: { es: 'queso', fr: 'fromage', de: 'Käse', pt: 'queijo', it: 'formaggio', nl: 'kaas' },
  door: { es: 'puerta', fr: 'porte', de: 'Tür', pt: 'porta', it: 'porta', nl: 'deur' },
  window: { es: 'ventana', fr: 'fenêtre', de: 'Fenster', pt: 'janela', it: 'finestra', nl: 'raam' },
  table: { es: 'mesa', fr: 'table', de: 'Tisch', pt: 'mesa', it: 'tavolo', nl: 'tafel' },
  chair: { es: 'silla', fr: 'chaise', de: 'Stuhl', pt: 'cadeira', it: 'sedia', nl: 'stoel' },
  red: { es: 'rojo', fr: 'rouge', de: 'rot', pt: 'vermelho', it: 'rosso', nl: 'rood' },
  blue: { es: 'azul', fr: 'bleu', de: 'blau', pt: 'azul', it: 'blu', nl: 'blauw' },
  green: { es: 'verde', fr: 'vert', de: 'grün', pt: 'verde', it: 'verde', nl: 'groen' },
  black: { es: 'negro', fr: 'noir', de: 'schwarz', pt: 'preto', it: 'nero', nl: 'zwart' },
  white: { es: 'blanco', fr: 'blanc', de: 'weiß', pt: 'branco', it: 'bianco', nl: 'wit' }
};
const LANG_CODES = { spanish: 'es', french: 'fr', german: 'de',
  portuguese: 'pt', italian: 'it', dutch: 'nl' };

function nounTranslation(text) {
  const t = normText(text);
  let m = t.match(/^(?:how\s+do\s+you\s+say|translate|say)\s+(?:the\s+word\s+)?([a-z]+)\s+(?:in|to|into)\s+([a-z]+)$/)
    || t.match(/^what\s+is\s+(?:the\s+word\s+for\s+)?([a-z]+)\s+in\s+([a-z]+)$/);
  if (m && NOUN_TRANSLATIONS[m[1]] && LANG_CODES[m[2]]) {
    const word = NOUN_TRANSLATIONS[m[1]][LANG_CODES[m[2]]];
    return `"${m[1]}" in ${title(m[2])} is "${word}".`;
  }
  m = t.match(/^what\s+does\s+([a-zà-ÿ]+)\s+mean(?:\s+in\s+english)?$/);
  if (m) {
    for (const [en, langs] of Object.entries(NOUN_TRANSLATIONS)) {
      for (const [code, word] of Object.entries(langs)) {
        if (word.toLowerCase() === m[1]) {
          const lang = Object.keys(LANG_CODES)
            .find((k) => LANG_CODES[k] === code);
          return `"${m[1]}" is ${title(lang)} for "${en}".`;
        }
      }
    }
  }
  return null;
}

export function knowledgeAnswer(text) {
  const small = smallFact(text);
  if (small) return { answer: small, kind: 'fact', confidence: 0.9 };
  const nounTr = nounTranslation(text);
  if (nounTr) return { answer: nounTr, kind: 'translation', confidence: 0.95 };
  const factAbout = normText(text).match(
    /^(?:tell\s+me\s+)?(?:a\s+fact\s+about|something\s+about)\s+(?:a\s+|an\s+|the\s+)?([a-z]+)$/);
  if (factAbout && FACT_ABOUT[singular(factAbout[1])]) {
    return { answer: FACT_ABOUT[singular(factAbout[1])],
      kind: 'fact', confidence: 0.9 };
  }
  const candidates = paraphraseRewrites(text);
  for (const candidate of candidates) {
    const fact = factAnswer(candidate);
    if (fact) return { answer: fact, kind: 'fact', confidence: 0.95 };
  }
  for (const candidate of candidates) {
    const hit = answerKnowledge(candidate);
    if (hit && knowledgeTrustworthy(text, hit)) {
      return { answer: hit.answer, kind: hit.kind, confidence: hit.confidence };
    }
  }
  return null;
}

// ------------------------------------------------------------------
// Math word problems (general templates, numbers may be words)
// ------------------------------------------------------------------

export function mathWordProblem(text) {
  const t = normText(text);
  if (!/\d|one|two|three|four|five|six|seven|eight|nine|ten|twice|half|dozen/.test(t)) {
    return null;
  }
  const N = NUM_ALT;
  let m;
  const ans = (value, explain) => ({
    answer: explain ? `${explain} = ${fmtNum(value)}` : fmtNum(value),
    kind: 'math', confidence: 0.95, value
  });
  // twice/double X plus/minus Y ; half of X is knowledge's job
  if ((m = t.match(new RegExp(`\\b(?:twice|double)\\s+${N}\\s+(?:plus|and)\\s+${N}\\b`)))) {
    return ans(2 * numOf(m[1]) + numOf(m[2]),
      `twice ${m[1]} plus ${m[2]}`);
  }
  if ((m = t.match(new RegExp(`\\b(?:twice|double)\\s+${N}\\b`)))
    && /\bwhat|how much\b/.test(t)) {
    return ans(2 * numOf(m[1]), `twice ${m[1]}`);
  }
  // groups: A bags/boxes/groups with B in each
  if ((m = t.match(new RegExp(
    `${N}\\s+(?:bags|boxes|groups|packs|rows|shelves|classes|teams)\\b[^.]*?\\b(?:with|of|holding|containing)\\s+${N}\\b[^.]*?\\beach\\b`)))
    || (m = t.match(new RegExp(
      `${N}\\s+\\w+\\s+(?:with|of)\\s+${N}\\s+\\w+\\s+in\\s+each\\b`)))) {
    return ans(numOf(m[1]) * numOf(m[2]), `${m[1]} x ${m[2]}`);
  }
  // shared equally: A things shared/split between/among B
  if ((m = t.match(new RegExp(
    `${N}\\s+\\w+\\s+(?:shared|split|divided)\\s+(?:equally\\s+)?(?:between|among|by)\\s+${N}\\b`)))) {
    const b = numOf(m[2]);
    if (b) return ans(numOf(m[1]) / b, `${m[1]} / ${m[2]}`);
  }
  // speed x time
  if ((m = t.match(new RegExp(
    `${N}\\s*(?:mph|miles\\s+per\\s+hour|km\\s*/?\\s*h|kph)\\b[^.]*?\\bfor\\s+${N}\\s+hours?\\b`)))) {
    return ans(numOf(m[1]) * numOf(m[2]), `${m[1]} x ${m[2]}`);
  }
  // rectangle / area
  if ((m = t.match(new RegExp(
    `${N}\\s+(?:units?\\s+)?(?:long|by|x)\\b[^.]*?${N}\\s+(?:units?\\s+)?wide\\b`)))
    && /\barea\b/.test(t)) {
    return ans(numOf(m[1]) * numOf(m[2]), `${m[1]} x ${m[2]}`);
  }
  if ((m = t.match(new RegExp(
    `\\barea\\b[^.]*?${N}\\s*(?:by|x)\\s*${N}\\b`)))) {
    return ans(numOf(m[1]) * numOf(m[2]), `${m[1]} x ${m[2]}`);
  }
  // dozen
  if ((m = t.match(new RegExp(`${N}\\s+dozen\\b`)))) {
    return ans(numOf(m[1]) * 12, `${m[1]} x 12`);
  }
  // cost / pay / change
  if ((m = t.match(new RegExp(
    `\\bcosts?\\s+${N}\\b[^.]*?\\bpay\\s+(?:with\\s+)?${N}\\b`)))
    || (m = t.match(new RegExp(
      `\\bpay\\s+(?:with\\s+)?${N}\\b[^.]*?\\bcosts?\\s+${N}\\b`)))) {
    const [a, b] = [numOf(m[1]), numOf(m[2])];
    return ans(Math.abs(b - a), `${fmtNum(Math.max(a, b))} - ${fmtNum(Math.min(a, b))}`);
  }
  // temperature / value rose or dropped by N
  if ((m = t.match(new RegExp(
    `${N}\\s*(?:degrees)?\\b[^.]*?\\b(dropped|fell|decreased|went\\s+down|rose|increased|went\\s+up|climbed)\\s+by\\s+${N}\\b`)))) {
    const down = /dropped|fell|decreased|down/.test(m[2]);
    return ans(numOf(m[1]) + (down ? -numOf(m[3]) : numOf(m[3])),
      `${m[1]} ${down ? '-' : '+'} ${m[3]}`);
  }
  // scored/got A, then B, then C — total
  if (/\b(total|altogether|in all)\b/.test(t)
    && /\b(scored|got|earned|points|goals)\b/.test(t)) {
    const nums = [...t.matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
    if (nums.length >= 2) {
      return ans(nums.reduce((a, b) => a + b, 0), nums.join(' + '));
    }
  }
  // have A, give away / eat / lose / spend B, how many left
  if ((m = t.match(new RegExp(
    `${N}\\s+(?:\\w+\\s+){0,3}?(?:and\\s+)?(?:give\\s+away|gave\\s+away|eat|ate|lose|lost|spend|spent|use|used|sell|sold|drop|dropped|remove|removed|take\\s+away|took\\s+away)\\s+${N}\\b`)))
    && /\b(left|remain|remaining|have|how many|how much)\b/.test(t)) {
    return ans(numOf(m[1]) - numOf(m[2]), `${m[1]} - ${m[2]}`);
  }
  if ((m = t.match(new RegExp(
    `\\b(?:has|have|had)\\s+${N}\\b[^.]*?\\b(?:gives?\\s+away|gave\\s+away|eats?|ate|loses?|lost|spends?|spent)\\s+${N}\\b`)))) {
    return ans(numOf(m[1]) - numOf(m[2]), `${m[1]} - ${m[2]}`);
  }
  // A slices/items, eat/take B, left (subject-first variant)
  if ((m = t.match(new RegExp(
    `${N}\\s+(?:slices|pieces|cookies|apples|marbles|coins|books|eggs|items)\\b[^.]*?\\b(?:eat|ate|take|took|give|gave|lose|lost|use|used)\\s+${N}\\b`)))
    && /\bleft|remain/.test(t)) {
    return ans(numOf(m[1]) - numOf(m[2]), `${m[1]} - ${m[2]}`);
  }
  // buy/get A more, total
  if ((m = t.match(new RegExp(
    `\\b(?:has|have|had)\\s+${N}\\b[^.]*?\\b(?:buys?|bought|gets?|got|receives?|received|finds?|found)\\s+${N}\\s+more\\b`)))) {
    return ans(numOf(m[1]) + numOf(m[2]), `${m[1]} + ${m[2]}`);
  }
  return null;
}

// ------------------------------------------------------------------
// Temporal reasoning: weekday arithmetic, event order, durations,
// clock arithmetic, year offsets. History + probe are both read,
// so "the meeting starts at 3" (setup) + "when does it end"
// (probe) and single-turn forms both work.
// ------------------------------------------------------------------

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday'];
const dayIndex = (d) => DAYS.indexOf(d);
const shiftDay = (d, n) => DAYS[((dayIndex(d) + n) % 7 + 7) % 7];

export function temporalAnswer(history, text) {
  const probe = normText(text);
  const all = [...history.map(normText), probe].join('. ');
  let m;
  const ans = (answer) => ({ answer, kind: 'temporal', confidence: 0.92 });

  // Weekday arithmetic with an explicit anchor day.
  const anchor = all.match(/\btoday\s+is\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  const yesterdayAnchor = all.match(/\byesterday\s+was\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  const tomorrowAnchor = all.match(/\btomorrow\s+(?:is|will\s+be)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  let today = anchor?.[1] ?? null;
  if (!today && yesterdayAnchor) today = shiftDay(yesterdayAnchor[1], 1);
  if (!today && tomorrowAnchor) today = shiftDay(tomorrowAnchor[1], -1);
  if (today) {
    if ((m = probe.match(new RegExp(`\\bin\\s+${NUM_ALT}\\s+days?\\b`)))
      && /\bwhat\s+day\b/.test(probe)) {
      return ans(shiftDay(today, numOf(m[1])));
    }
    if ((m = probe.match(new RegExp(`\\b${NUM_ALT}\\s+days?\\s+ago\\b`)))
      && /\bwhat\s+day\b/.test(probe)) {
      return ans(shiftDay(today, -numOf(m[1])));
    }
    if (/\bwhat\s+day\s+is\s+(?:it\s+)?today\b/.test(probe)) {
      return ans(today);
    }
    if (/\bwhat\s+day\s+is\s+tomorrow\b/.test(probe)
      || /\btomorrow\b/.test(probe) && /\bwhat\s+day\b/.test(probe)) {
      return ans(shiftDay(today, 1));
    }
    if (/\bwhat\s+day\s+was\s+yesterday\b/.test(probe)
      || /\byesterday\b/.test(probe) && /\bwhat\s+day\b/.test(probe)) {
      return ans(shiftDay(today, -1));
    }
  }

  // Born in year Y, how old in year Z.
  if ((m = all.match(/\bborn\s+in\s+(\d{4})\b/))
    && (probe.match(/\bhow\s+old\b[^.]*?\bin\s+(\d{4})\b/)
      || probe.match(/\bage\b[^.]*?\bin\s+(\d{4})\b/))) {
    const inYear = Number(probe.match(/\bhow\s+old\b[^.]*?\bin\s+(\d{4})\b/)?.[1]
      ?? probe.match(/\bage\b[^.]*?\bin\s+(\d{4})\b/)[1]);
    return ans(`${inYear} - ${m[1]} = ${inYear - Number(m[1])}`);
  }
  // Graduated/happened in Y, moved/happened N years later.
  if ((m = all.match(/\bin\s+(\d{4})\b[^.]*?\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+later\b/))
    && /\bwhat\s+year\b/.test(probe)) {
    return ans(String(Number(m[1]) + numOf(m[2])));
  }
  if ((m = all.match(/\bin\s+(\d{4})\b[^.]*?\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:earlier|before)\b/))
    && /\bwhat\s+year\b/.test(probe)) {
    return ans(String(Number(m[1]) - numOf(m[2])));
  }

  // Clock: "it is 11pm right now" + "in 2 hours".
  const clock = all.match(/\b(?:it\s+is|its|time\s+is)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (clock && (m = probe.match(new RegExp(`\\bin\\s+${NUM_ALT}\\s+hours?\\b`)))
    && /\bwhat\s+time\b/.test(probe)) {
    let h = Number(clock[1]) % 12;
    if (clock[3] === 'pm') h += 12;
    const total = (h + numOf(m[1])) % 24;
    const suffix = total >= 12 ? 'pm' : 'am';
    const shown = total % 12 === 0 ? 12 : total % 12;
    return ans(`${shown}${clock[2] ? `:${clock[2]}` : ''}${suffix}`);
  }

  // Start + duration -> end time.
  if ((m = all.match(new RegExp(
    `\\bstarts?\\s+at\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?\\b[^.]*?\\blasts?\\s+${NUM_ALT}\\s+hours?\\b`)))
    && /\b(?:end|finish|over)\b/.test(probe)) {
    let h = Number(m[1]);
    const dur = numOf(m[4]);
    let end = h + dur;
    let suffix = m[3] ?? '';
    if (suffix) {
      let h24 = (h % 12) + (suffix === 'pm' ? 12 : 0);
      const total = (h24 + dur) % 24;
      suffix = total >= 12 ? 'pm' : 'am';
      end = total % 12 === 0 ? 12 : total % 12;
    } else if (end > 12) end -= 12;
    return ans(`it ends at ${fmtNum(end)}${m[2] ? `:${m[2]}` : ''}${suffix}`);
  }
  // Left at A, arrived at B -> duration.
  if ((m = all.match(/\bleft\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b[^.]*?\barrived\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/))
    && /\bhow\s+(?:many\s+hours|long)\b/.test(probe)) {
    const to24 = (h, ap) => (Number(h) % 12) + (ap === 'pm' ? 12 : 0);
    let start = to24(m[1], m[3]);
    let end = to24(m[4], m[6] ?? m[3]);
    if (end < start) end += 12;
    const mins = (end * 60 + Number(m[5] ?? 0))
      - (start * 60 + Number(m[2] ?? 0));
    const hours = mins / 60;
    return ans(`${fmtNum(hours)} hour${hours === 1 ? '' : 's'}`);
  }

  // "i will call you after lunch and lunch ends at 1" ->
  // "will i call you before 1" = no, after.
  if ((m = all.match(/\bafter\s+(\w+)\b[^.]*?\b\1\s+ends\s+at\s+(\d{1,2})\b/))
    && new RegExp(`\\bbefore\\s+${m[2]}\\b`).test(probe)
    && /^(?:will|would|do|does|is|are)\b/.test(probe)) {
    return ans(`no, after ${m[2]}`);
  }

  // Event order: "before the movie we ate dinner" / "after
  // dinner we watched a movie" / "first we study, then we game".
  const orderQ = probe.match(/\bwhat\s+did\s+we\s+do\s+(first|second|last)\b/)
    || probe.match(/\bwhat\s+do\s+we\s+do\s+(first|second|last)\b/)
    || probe.match(/\bwhat\s+(?:happened|came)\s+(first|second|last)\b/);
  if (orderQ) {
    const events = [];
    for (const line of [...history.map(normText), probe]) {
      let em;
      if ((em = line.match(/\bfirst\s+(?:we\s+)?(.+?),?\s+then\s+(?:we\s+)?(.+)$/))) {
        events.push(em[1].trim(), em[2].trim());
      } else if ((em = line.match(/\bbefore\s+(?:the\s+|a\s+)?(\w+(?:\s+\w+)?)\s+we\s+(.+)$/))) {
        events.push(em[2].trim(), em[1].trim());
      } else if ((em = line.match(/\bafter\s+(?:the\s+|a\s+)?(\w+(?:\s+\w+)?)\s+we\s+(.+)$/))) {
        events.push(em[1].trim(), em[2].trim());
      } else if ((em = line.match(/^(.+?)\s+before\s+(.+)$/))
        && !/\bwhat\b/.test(line)) {
        events.push(em[1].trim(), em[2].trim());
      } else if ((em = line.match(/^(.+?)\s+after\s+(.+)$/))
        && !/\bwhat\b/.test(line)) {
        events.push(em[2].trim(), em[1].trim());
      }
    }
    const clean = events.map((e) => e
      .replace(/^(?:we\s+|i\s+|the\s+)/, '')
      .replace(/\s+(?:first|then)$/, '').trim()).filter(Boolean);
    if (clean.length >= 2) {
      const idx = orderQ[1] === 'first' ? 0
        : orderQ[1] === 'second' ? 1 : clean.length - 1;
      if (clean[idx]) return ans(clean[idx]);
    }
  }

  // Arrival / finishing order chains: "maya arrived after leo
  // but before sam" -> leo, maya, sam.
  if (/\bwho\s+(?:arrived|came|finished|got\s+there)\s+(first|second|third|last)\b/.test(probe)
    || /\bwho\s+was\s+(first|second|third|last)\b/.test(probe)) {
    const pos = probe.match(/\b(first|second|third|last)\b/)[1];
    for (const line of history.map(normText)) {
      const cm = line.match(/^(\w+)\s+(?:arrived|came|finished)\s+after\s+(\w+)\s+but\s+before\s+(\w+)\b/)
        || line.match(/^(\w+)\s+(?:arrived|came|finished)\s+before\s+(\w+)\s+but\s+after\s+(\w+)\b/);
      if (cm) {
        const order = /after\s+\w+\s+but\s+before/.test(line)
          ? [cm[2], cm[1], cm[3]] : [cm[3], cm[1], cm[2]];
        const idx = { first: 0, second: 1, third: 2, last: 2 }[pos];
        return ans(order[idx]);
      }
      const pair = line.match(/^(\w+)\s+(?:arrived|came|finished)\s+(before|after)\s+(\w+)\b/);
      if (pair) {
        const order = pair[2] === 'before'
          ? [pair[1], pair[3]] : [pair[3], pair[1]];
        const idx = pos === 'last' ? 1 : { first: 0, second: 1 }[pos];
        if (order[idx]) return ans(order[idx]);
      }
    }
  }
  return null;
}

// ------------------------------------------------------------------
// Negation / polarity: yes-no probe about a proposition the user
// just stated. Polarity is computed from negation markers
// (understanding.js analyzeNegation on contraction-expanded text,
// plus quantifier and antonym handling here).
// ------------------------------------------------------------------

const ANTONYMS = {
  like: 'hate', hate: 'like', love: 'hate', agree: 'disagree',
  disagree: 'agree', happy: 'unhappy', unhappy: 'happy',
  good: 'bad', bad: 'good', open: 'closed', closed: 'open',
  awake: 'asleep', asleep: 'awake', alive: 'dead', dead: 'alive',
  hot: 'cold', cold: 'hot', up: 'down', down: 'up',
  win: 'lose', lose: 'win', won: 'lost', lost: 'won',
  pass: 'fail', fail: 'pass', passed: 'failed', failed: 'passed',
  laughing: 'crying', crying: 'laughing'
};

function negationCount(t) {
  // Count effective negation markers in normalised text.
  const markers = t.match(
    /\b(not|never|no|nobody|no one|none|nothing|neither|nor|cannot|can not)\b/g) ?? [];
  return markers.length;
}

export function polarityAnswer(history, text, understanding) {
  const probe = normText(text);
  // Yes/no probe shapes only.
  const isYesNo = /^(?:so\s+)?(?:do|does|did|is|are|was|were|am|can|could|will|would|has|have)\b/.test(probe)
    || /\bor\s+not\s*$/.test(probe);
  if (!isYesNo || !history.length) return null;
  // "do you like X" asks the bot's opinion, not the thread's fact.
  if (/^(?:so\s+)?(?:do|does|did|is|are|was|were|can|could|will|would)\s+you\b/.test(probe)) return null;
  const probeStems = contentStems(probe);
  const ans = (yes, detail) => ({
    answer: detail ? `${yes ? 'yeah' : 'no'}, ${detail}` : (yes ? 'yeah' : 'no'),
    kind: 'negation', confidence: 0.88
  });

  for (const rawLine of [...history].reverse()) {
    const line = normText(rawLine);
    if (/^(?:what|who|where|when|why|how|which|do|does|did|is|are|was|were|can|could|will|would)\b/.test(line)) continue;
    const lineStems = contentStems(line);
    const overlap = [...probeStems].filter((s) => lineStems.has(s));
    // Antonym bridge counts as overlap ("hate" stated, "like" asked).
    const antonymHit = [...probeStems].some((s) => {
      const anti = ANTONYMS[s] ?? ANTONYMS[stem(s)];
      return anti && (lineStems.has(stem(anti)) || line.includes(anti));
    });
    if (!overlap.length && !antonymHit) continue;

    // "not everyone passed, but sam did" — exception clause wins
    // for the named person.
    let m = line.match(/\bnot\s+(?:everyone|everybody|all)\b[^.]*?\bbut\s+(\w+)\s+did\b/);
    if (m && probe.includes(m[1])) return ans(true, `${m[1]} did`);
    // "the party is next friday, not this friday" — contrasted
    // alternative is the false one.
    m = line.match(/\bis\s+(.+?)\s+not\s+((?:this|that|the)\s+.+)$/);
    if (m && probeStems.size
      && [...contentStems(m[2])].some((s) => probeStems.has(s))
      && ![...contentStems(m[1])].some((s) => probeStems.has(s)
        && !contentStems(m[2]).has(s))) {
      return ans(false, `it is ${m[1].trim()}`);
    }
    // "it is false that P" / "not true that P"
    if (/\b(?:false|not\s+true|untrue)\s+that\b/.test(line)) {
      return ans(false);
    }
    // "was going to X but did not" / "meant to X but never did"
    if (/\bbut\s+(?:i\s+|he\s+|she\s+|they\s+|we\s+)?(?:did\s+not|never\s+did|didnt)\b/.test(line)
      || /\bbut\s+(?:i\s+)?never\b/.test(line)) {
      return ans(false);
    }
    // Quantifier negation: "no one failed" -> anyone? no.
    // "nobody did not show up" -> everyone did (double negation).
    const quantNeg = /\b(no\s+one|nobody|none|not\s+anyone|not\s+anybody)\b/.test(line);
    if (quantNeg) {
      const rest = line.replace(/\b(no\s+one|nobody|none)\b/, '');
      const doubleNeg = /\b(not|never)\b/.test(rest);
      if (/\b(everyone|everybody|all)\b/.test(probe)) {
        return ans(doubleNeg, doubleNeg ? 'everyone did' : null);
      }
      if (/\b(anyone|anybody|someone|somebody)\b/.test(probe)) {
        return ans(doubleNeg, doubleNeg ? null : 'nobody did');
      }
      return ans(doubleNeg);
    }
    if (/\b(everyone|everybody)\b/.test(line)
      && /\b(anyone|anybody)\b/.test(probe)) {
      return ans(negationCount(line) % 2 === 0);
    }
    // "never have i ever liked olives" / "never liked X"
    if (/\bnever\b/.test(line) && negationCount(line) === 1) {
      return ans(antonymHit ? true : false);
    }
    // General parity: stated proposition polarity, flipped when
    // the probe asks the antonym predicate.
    const negs = negationCount(line);
    let stated = negs % 2 === 0;
    // "can not not laugh" — double negation in the statement.
    if (/\bcan\s+not\s+not\b/.test(line) || negs >= 2) stated = true;
    const yes = antonymHit ? !stated : stated;
    // Only answer when the probe really is about this line:
    // at least one shared content stem or an antonym bridge,
    // and the probe is short enough to be a check-back.
    if (wordsOf(probe).length <= 9) return ans(yes);
  }
  return null;
}

// ------------------------------------------------------------------
// Thread reasoning: facts stated across turns, combined.
// reasonThread (comprehension.js) handles comparative chains,
// superlatives, ownership and location when its parse is clean;
// the patterns below cover the shapes it declines (transfers with
// possessives, named things, beat/won, attribute contrast,
// kinship, syllogisms, numeric relations, containment chains).
// ------------------------------------------------------------------

const PERSON_STOP = new Set(['i', 'you', 'he', 'she', 'they', 'we',
  'it', 'the', 'a', 'an', 'my', 'his', 'her', 'their', 'this', 'that']);
const cleanName = (s) => String(s ?? '').trim()
  .replace(/^(?:my|his|her|their|the|a|an)\s+/, '')
  .replace(/\s+(?:for|because|yesterday|today|tomorrow|now|then).*$/, '')
  .trim();
const itemOf = (s) => cleanName(s)
  .replace(/^(?:my|his|her|their|the|a|an)\s+/, '').trim();

function transfers(history) {
  const out = [];
  for (const raw of history) {
    const line = normText(raw);
    let m = line.match(/^(\w+)\s+(?:gave|sent|handed|passed|lent|loaned|showed|offered)\s+(\w+)\s+((?:my|his|her|their|the|a|an)\s+[\w ]+?)(?:\s+(?:yesterday|today|last night|for\b.*|because\b.*))?$/);
    if (m) {
      out.push({ from: m[1], to: cleanName(m[2]), item: itemOf(m[3]) });
      continue;
    }
    m = line.match(/^(\w+)\s+(?:gave|sent|handed|passed|lent|loaned|showed|offered)\s+((?:my|his|her|their|the|a|an)\s+[\w ]+?)\s+to\s+(\w+)\b/);
    if (m) {
      out.push({ from: m[1], to: cleanName(m[3]), item: itemOf(m[2]) });
    }
  }
  return out;
}

function locations(history) {
  // entity -> container, from "X is/lives/sits on/in/at Y",
  // "put/left/placed X in/on Y", "X moved to Y".
  const map = new Map();
  const put = (entity, container, prep) => {
    const e = itemOf(entity);
    const c = itemOf(container);
    if (e && c && e !== c && e.split(' ').length <= 3
      && c.split(' ').length <= 3) {
      map.set(e, { entity: e, container: c, prep });
    }
  };
  for (const raw of history) {
    const line = normText(raw);
    for (const clause of line.split(/\s+and\s+|,\s*/)) {
      let m = clause.match(/^(?:the\s+|a\s+|an\s+)?([\w ]+?)\s+(?:is|are|was|were|lives|live|sits|sat|stands|stood)\s+(in|on|at|under|next to|near|inside)\s+(?:the\s+|a\s+|an\s+)?([\w ]+)$/);
      if (m && !PERSON_STOP.has(m[1].trim())) {
        put(m[1], m[3], m[2]);
        continue;
      }
      m = clause.match(/\b(?:put|placed|left|kept|stored)\s+(?:the\s+|my\s+|his\s+|her\s+)?([\w ]+?)\s+(in|on|at|under|inside)\s+(?:the\s+|a\s+|an\s+)?([\w ]+)$/);
      if (m) { put(m[1], m[3], m[2]); continue; }
      m = clause.match(/^([\w ]+?)\s+moved\s+to\s+([\w ]+?)(?:\s+(?:last|this)\s+\w+)?$/);
      if (m) {
        // "my brother tom moved to denver" -> tom, and brother
        const who = m[1].trim();
        put(who.split(' ').at(-1), m[2], 'in');
        put(who, m[2], 'in');
      }
    }
  }
  return map;
}

function locationChain(map, entity) {
  const chain = [];
  const seen = new Set();
  let cur = entity;
  while (map.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    const rec = map.get(cur);
    chain.push(rec);
    cur = rec.container;
  }
  return chain;
}

const KINSHIP = {
  // relation of A to B composed: "mother of mother" etc.
  'mother|mother': 'grandmother', 'mother|father': 'grandmother',
  'father|mother': 'grandfather', 'father|father': 'grandfather',
  'mother|brother': 'uncle', 'father|brother': 'uncle',
  'mother|sister': 'aunt', 'father|sister': 'aunt',
  'brother|son': 'nephew', 'sister|son': 'nephew',
  'brother|daughter': 'niece', 'sister|daughter': 'niece',
  'son|son': 'grandson', 'daughter|son': 'grandson',
  'son|daughter': 'granddaughter', 'daughter|daughter': 'granddaughter',
  'mother|son': 'brother', 'mother|daughter': 'sister',
  'father|son': 'brother', 'father|daughter': 'sister'
};
const KIN_WORDS = 'mother|mom|father|dad|sister|brother|son|daughter|uncle|aunt|grandmother|grandma|grandfather|grandpa|cousin|wife|husband';
const kinNorm = (w) => ({ mom: 'mother', dad: 'father',
  grandma: 'grandmother', grandpa: 'grandfather' }[w] ?? w);

function kinshipAnswer(history, probe) {
  const all = [...history.map(normText), probe].join('. ');
  let m;
  // "my mom brother is my what" / "what is my mothers brother"
  if ((m = all.match(new RegExp(
    `\\bmy\\s+(${KIN_WORDS})(?:s)?\\s+(${KIN_WORDS})\\b`)))
    && /\bwhat\b/.test(probe)) {
    const rel = KINSHIP[`${kinNorm(m[1])}|${kinNorm(m[2])}`];
    if (rel) return rel === 'uncle' || rel === 'aunt'
      ? `your ${rel}` : `your ${rel}`;
  }
  // "anna is beths mother and beth is carls mother" ->
  // "what is anna to carl"
  const links = [];
  for (const line of history.map(normText)) {
    for (const clause of line.split(/\s+and\s+|,\s*/)) {
      const lm = clause.match(new RegExp(
        `^(\\w+)\\s+is\\s+(\\w+?)(?:s)?\\s+(${KIN_WORDS})\\b`));
      if (lm) links.push({ who: lm[1], of: lm[2], rel: kinNorm(lm[3]) });
    }
  }
  if ((m = probe.match(/^what\s+is\s+(\w+)\s+to\s+(\w+)\b/))) {
    const [, a, c] = m;
    const first = links.find((l) => l.who === a);
    if (first) {
      const second = links.find((l) => l.who === first.of && l.of === c);
      if (second) {
        const rel = KINSHIP[`${first.rel}|${second.rel}`];
        if (rel) return `${a} is ${c}s ${rel}`;
      }
      if (first.of === c) return `${a} is ${c}s ${first.rel}`;
    }
  }
  return null;
}

function syllogismAnswer(history, probe) {
  const all = [...history.map(normText), probe].join('. ');
  // "all roses are flowers and this plant is a rose" ->
  // "is this plant a flower"
  let m = all.match(/\ball\s+(\w+)\s+are\s+(\w+)\b[^.]*?\b(?:this|that|the)\s+(\w+)\s+is\s+an?\s+(\w+)\b/);
  if (m && singular(m[1]) === singular(m[4])
    && new RegExp(`\\bis\\s+(?:this|that|the)\\s+${m[3]}\\s+an?\\s+${singular(m[2])}`).test(probe)) {
    return `yeah, it is a ${singular(m[2])}`;
  }
  m = all.match(/\ball\s+(\w+)\s+are\s+(\w+)\b[^.]*?\b(\w+)\s+is\s+an?\s+(\w+)\b/);
  if (m && singular(m[1]) === singular(m[4])
    && new RegExp(`\\bis\\s+${m[3]}\\s+an?\\s+${singular(m[2])}`).test(probe)) {
    return `yeah, ${m[3]} is a ${singular(m[2])}`;
  }
  return null;
}

function numericRelationAnswer(history, probe) {
  const all = [...history.map(normText), probe].join('. ');
  // "ben has 7 coins and tom has twice as many as ben"
  let m = all.match(new RegExp(
    `(\\w+)\\s+has\\s+${NUM_ALT}\\s+(\\w+)\\b[^.]*?(\\w+)\\s+has\\s+(twice|double|half|${NUM_ALT}\\s+times)\\s+as\\s+many(?:\\s+\\w+)?\\s+as\\s+\\1\\b`));
  if (m && probe.includes(m[4])) {
    const base = numOf(m[2]);
    const mult = m[5] === 'twice' || m[5] === 'double' ? 2
      : m[5] === 'half' ? 0.5 : numOf(m[5].split(' ')[0]);
    return `${m[4]} has ${fmtNum(base * mult)} ${m[3]}`;
  }
  // "ben has 5 marbles and amy has 3 more than ben, then amy
  // gives 2 away" -> how many does amy have left
  m = all.match(new RegExp(
    `(\\w+)\\s+has\\s+${NUM_ALT}\\s+(\\w+)\\b[^.]*?(\\w+)\\s+has\\s+${NUM_ALT}\\s+(more|less|fewer)\\s+than\\s+\\1\\b`));
  if (m && probe.includes(m[4])) {
    let value = numOf(m[2]) + (m[6] === 'more' ? numOf(m[5]) : -numOf(m[5]));
    const give = all.match(new RegExp(
      `\\b${m[4]}\\s+(?:gives?|gave)\\s+${NUM_ALT}\\s+away\\b`));
    const get = all.match(new RegExp(
      `\\b${m[4]}\\s+(?:gets?|got|receives?|received)\\s+${NUM_ALT}\\s+more\\b`));
    if (give) value -= numOf(give[1]);
    if (get) value += numOf(get[1]);
    return `${m[4]} has ${fmtNum(value)} ${m[3]}${give ? ' left' : ''}`;
  }
  // "amy has 3 more than ben" with ben's count elsewhere
  return null;
}

const COUNTRY_LANGUAGE = {
  france: 'french', spain: 'spanish', germany: 'german',
  italy: 'italian', portugal: 'portuguese', japan: 'japanese',
  china: 'mandarin chinese', korea: 'korean',
  'south korea': 'korean', russia: 'russian', brazil: 'portuguese',
  mexico: 'spanish', egypt: 'arabic', 'saudi arabia': 'arabic',
  india: 'hindi and english', canada: 'english and french',
  england: 'english', 'united kingdom': 'english',
  'united states': 'english', australia: 'english',
  netherlands: 'dutch', sweden: 'swedish', norway: 'norwegian',
  denmark: 'danish', finland: 'finnish', poland: 'polish',
  turkey: 'turkish', greece: 'greek', iran: 'persian',
  pakistan: 'urdu', bangladesh: 'bengali', thailand: 'thai',
  vietnam: 'vietnamese', indonesia: 'indonesian'
};

const COMPARATIVE_DIMENSIONS = {
  taller: ['height', 1], tallest: ['height', 1],
  shorter: ['height', -1], shortest: ['height', -1],
  older: ['age', 1], oldest: ['age', 1],
  younger: ['age', -1], youngest: ['age', -1],
  bigger: ['size', 1], biggest: ['size', 1],
  larger: ['size', 1], largest: ['size', 1],
  smaller: ['size', -1], smallest: ['size', -1],
  faster: ['speed', 1], fastest: ['speed', 1],
  slower: ['speed', -1], slowest: ['speed', -1],
  stronger: ['strength', 1], strongest: ['strength', 1],
  weaker: ['strength', -1], weakest: ['strength', -1],
  richer: ['wealth', 1], richest: ['wealth', 1],
  poorer: ['wealth', -1], poorest: ['wealth', -1],
  heavier: ['weight', 1], heaviest: ['weight', 1],
  lighter: ['weight', -1], lightest: ['weight', -1],
  longer: ['length', 1], longest: ['length', 1],
  hotter: ['temperature', 1], hottest: ['temperature', 1],
  colder: ['temperature', -1], coldest: ['temperature', -1],
  better: ['quality', 1], best: ['quality', 1],
  worse: ['quality', -1], worst: ['quality', -1],
  smarter: ['intelligence', 1], smartest: ['intelligence', 1],
  louder: ['volume', 1], loudest: ['volume', 1],
  quieter: ['volume', -1], quietest: ['volume', -1]
};

export function comparativeChainAnswer(history, probe) {
  const adjAlt = Object.keys(COMPARATIVE_DIMENSIONS)
    .filter((w) => w.endsWith('er')).join('|');
  const edges = [];
  for (const line of history.map(normText)) {
    for (const clause of line.split(/\s+and\s+|,\s*/)) {
      const m = clause.match(new RegExp(
        `^(?:the\\s+|a\\s+|an\\s+)?([\\w ]+?)\\s+is\\s+(${adjAlt})\\s+than\\s+(?:the\\s+|a\\s+|an\\s+)?([\\w ]+)$`));
      if (!m) continue;
      const [dimension, dir] = COMPARATIVE_DIMENSIONS[m[2]];
      const greater = dir > 0 ? m[1].trim() : m[3].trim();
      const lesser = dir > 0 ? m[3].trim() : m[1].trim();
      edges.push({ dimension, greater, lesser });
    }
  }
  if (!edges.length) return null;
  const probeAdj = Object.keys(COMPARATIVE_DIMENSIONS)
    .find((w) => new RegExp(`\\b${w}\\b`).test(probe));
  if (!probeAdj || !/\b(?:who|which)\b/.test(probe)) return null;
  const [dimension, dir] = COMPARATIVE_DIMENSIONS[probeAdj];
  const dimEdges = edges.filter((e) => e.dimension === dimension);
  if (!dimEdges.length) return null;
  const nodes = [...new Set(dimEdges.flatMap((e) => [e.greater, e.lesser]))];
  const beats = (a, b, seen = new Set()) => {
    if (a === b) return true;
    if (seen.has(a)) return false;
    seen.add(a);
    return dimEdges.filter((e) => e.greater === a)
      .some((e) => beats(e.lesser, b, seen));
  };
  for (const node of nodes) {
    const others = nodes.filter((n) => n !== node);
    const wins = dir > 0
      ? others.every((o) => beats(node, o))
      : others.every((o) => beats(o, node));
    if (wins) return `${node} is the ${probeAdj}`;
  }
  return null;
}

export function threadAnswer(history, text, understanding) {
  const probe = normText(text);
  if (!history.length && !/\b(all|my)\b/.test(probe)) {
    // Single-turn kinship/syllogism still work off the probe.
    const kin = kinshipAnswer(history, probe);
    if (kin) return { answer: kin, kind: 'thread', confidence: 0.9 };
    const syl = syllogismAnswer(history, probe);
    if (syl) return { answer: syl, kind: 'thread', confidence: 0.9 };
    return null;
  }
  const ans = (answer, confidence = 0.9) =>
    ({ answer, kind: 'thread', confidence });
  let m;

  const kin = kinshipAnswer(history, probe);
  if (kin) return ans(kin);
  const syl = syllogismAnswer(history, probe);
  if (syl) return ans(syl);
  const numeric = numericRelationAnswer(history, probe);
  if (numeric && /\bhow\s+many\b/.test(probe)) return ans(numeric);

  // Transfers: who has it / who gave it / whose is X using.
  const xfers = transfers(history);
  if (xfers.length) {
    const last = xfers.at(-1);
    if (/^who\s+(?:has|have|holds|got)\b/.test(probe)) {
      const itemM = probe.match(/\bwho\s+(?:has|have|holds|got)\s+(?:my\s+|the\s+|his\s+|her\s+)?([\w ]+?)(?:\s+now)?$/);
      const wanted = itemM ? itemOf(itemM[1]) : '';
      const hit = [...xfers].reverse().find((x) =>
        !wanted || ['it', 'them', 'that'].includes(wanted)
        || x.item.includes(wanted) || wanted.includes(x.item))
        ?? last;
      return ans(`${hit.to} has the ${hit.item} now`);
    }
    if (/^who\s+(?:gave|sent|handed|passed|lent)\b/.test(probe)) {
      return ans(`${last.from} gave it to ${last.to}`);
    }
    if (/^whose\s+(\w+)\s+is\s+(\w+)\s+using\b/.test(probe)) {
      const wm = probe.match(/^whose\s+(\w+)\s+is\s+(\w+)\s+using\b/);
      const hit = xfers.find((x) => x.to === wm[2]
        && x.item.includes(wm[1])) ?? last;
      return ans(`${hit.from}'s ${hit.item} — ${hit.to} is using ${hit.from}'s`);
    }
  }

  // Named things: "sara adopted a dog named rex" -> its name.
  if (/\bwhat\s+is\s+(?:its|his|her|their|the\s+\w+)\s+name\b/.test(probe)
    || /\bwhat\s+is\s+it\s+called\b/.test(probe)) {
    for (const line of history.map(normText)) {
      const nm = line.match(/\b(?:named|called)\s+(\w+)\b/);
      if (nm) return ans(`its name is ${nm[1]}`);
    }
  }

  // Beat / won / lost.
  for (const line of history.map(normText)) {
    const bm = line.match(/^(?:the\s+)?([\w ]+?)\s+(?:beat|defeated|won\s+against)\s+(?:the\s+)?([\w ]+?)(?:\s+(?:at|in)\s+\w+|\s+\d+\s+to\s+\d+.*)?$/);
    if (!bm) continue;
    const winner = bm[1].trim().replace(/\s+(?:at|in)\s+.*$/, '');
    const loser = bm[2].trim()
      .replace(/\s+\d+\s+to\s+\d+.*$/, '')
      .replace(/\s+(?:at|in)\s+.*$/, '')
      .replace(/\s+(?:last\s+night|yesterday|today|tonight)$/, '');
    if (/^who\s+(?:won|wins)\b/.test(probe)) return ans(`${winner} won`);
    if (/^who\s+(?:lost|loses)\b/.test(probe)) return ans(`${loser} lost`);
  }

  // Attribute contrast: "i bought a red car and a blue truck"
  // -> "which one is red"; "the book on the table is mine and
  // the one on the shelf is yours" -> "which one is mine".
  if (/^which\s+one\s+is\s+(\w+)\b/.test(probe)) {
    const wanted = probe.match(/^which\s+one\s+is\s+(\w+)\b/)[1];
    for (const line of history.map(normText)) {
      const pairs = [...line.matchAll(/\b(?:a|an|the)\s+(\w+)\s+(\w+)\b/g)];
      const hit = pairs.find((p) => p[1] === wanted);
      if (hit && pairs.length >= 2) return ans(`the ${hit[1]} ${hit[2]}`);
      const poss = [...line.matchAll(
        /\b(?:the\s+)?(\w+)\s+(?:on|in|at)\s+the\s+(\w+)\s+is\s+(mine|yours|his|hers|theirs)\b/g)];
      const phit = poss.find((p) => p[3] === wanted);
      if (phit) return ans(`the one on the ${phit[2]}`);
      const poss2 = [...line.matchAll(
        /\bthe\s+one\s+(?:on|in|at)\s+the\s+(\w+)\s+is\s+(mine|yours|his|hers|theirs)\b/g)];
      const phit2 = poss2.find((p) => p[2] === wanted);
      if (phit2) return ans(`the one on the ${phit2[1]}`);
    }
  }

  // Subject of a stated scene: "the cat sat on the mat" ->
  // "what sat on the mat".
  if ((m = probe.match(/^what\s+(\w+)\s+(?:on|in|at|under)\s+(?:the\s+)?([\w ]+)$/))) {
    for (const line of history.map(normText)) {
      const sm = line.match(new RegExp(
        `^(?:the\\s+|a\\s+|an\\s+)?(\\w+)\\s+${m[1]}\\s+(?:on|in|at|under)\\s+(?:the\\s+)?${m[2].trim()}\\b`));
      if (sm) return ans(`the ${sm[1]}`);
    }
  }

  // Location / containment, incl. country & room questions and
  // "is X near Y" through a chain.
  const locs = locations(history);
  if (locs.size) {
    const resolved = understanding?.resolvedText
      ? normText(understanding.resolvedText) : probe;
    const entityInProbe = [...locs.keys()].find((e) =>
      new RegExp(`\\b${e.split(' ').at(-1)}\\b`).test(resolved)
      || resolved.includes(e));
    if (/^where\s+(?:is|are|does|do)\b/.test(probe)
      || /\bwhich\s+(?:room|country|city|place)\b/.test(probe)
      || /\bwhat\s+(?:country|city|room)\b/.test(probe)) {
      const entity = entityInProbe
        ?? [...locs.keys()].at(-1);
      const chain = locationChain(locs, entity);
      if (chain.length) {
        const outer = chain.at(-1).container;
        const direct = chain[0].container;
        if (/\bwhat\s+country\b|\bwhich\s+country\b/.test(probe)) {
          return ans(`${entity} is in ${outer}`);
        }
        if (/\bwhich\s+room\b|\bwhat\s+room\b/.test(probe)) {
          return ans(`the ${entity} is in the ${outer}`);
        }
        if (/^where\s+does\s+(?:he|she|they|\w+)\s+live\b/.test(probe)) {
          return ans(`${entity} lives in ${direct}`);
        }
        const prep = chain[0].prep === 'on' ? 'on' : 'in';
        const extra = chain.length > 1
          ? `, which is in the ${outer}` : '';
        return ans(`the ${entity} ${entity.endsWith('s') ? 'are' : 'is'} ${prep} the ${direct}${extra}`);
      }
    }
    if (/^is\s+(?:the\s+)?([\w ]+?)\s+(?:near|close\s+to|next\s+to)\s+(?:the\s+)?([\w ]+)$/.test(probe)) {
      const nm = probe.match(/^is\s+(?:the\s+)?([\w ]+?)\s+(?:near|close\s+to|next\s+to)\s+(?:the\s+)?([\w ]+)$/);
      const chain = locationChain(locs, itemOf(nm[1]));
      const target = itemOf(nm[2]);
      if (chain.length) {
        const near = chain.some((r) => r.container === target
          || locationChain(locs, r.container)
            .some((r2) => r2.container === target));
        return ans(near
          ? `yeah, it is near the ${target}`
          : `no, it is in the ${chain[0].container}`);
      }
    }
  }

  // Capital -> country -> language, and country language in
  // general ("paris is the capital of france" -> "what language
  // do they speak in that country").
  if (/\bwhat\s+language\b/.test(probe)) {
    const all = [...history.map(normText), probe].join('. ');
    const capM = all.match(/\bcapital\s+of\s+([a-z ]+?)(?:\.|$)/);
    const inM = probe.match(/\b(?:in|of)\s+([a-z ]+)$/);
    const country = capM?.[1]?.trim()
      ?? (inM && COUNTRY_LANGUAGE[inM[1].trim()] ? inM[1].trim() : null);
    if (country && COUNTRY_LANGUAGE[country]) {
      return ans(`they mainly speak ${COUNTRY_LANGUAGE[country]} in ${country}`);
    }
  }

  // Comparative chains reasonThread's entity parse mangles
  // ("the red box is bigger than the blue box and ...").
  const comparative = comparativeChainAnswer(history, probe);
  if (comparative) return ans(comparative);

  // reasonThread over recentLines + text, validated: a malformed
  // holder ("leo her") or an answer that does not name a known
  // entity is declined rather than sent.
  if (!/\b(?:who|whose|where|which)\b/.test(probe)
    && !/\b(?:taller|shorter|older|younger|bigger|smaller|faster|slower|tallest|shortest|oldest|youngest|biggest|smallest|fastest|slowest)\b/.test(probe)) {
    return null;
  }
  try {
    const reasoned = reasonThread([...history, text], text);
    if (reasoned?.answered && reasoned.answer
      && calibrate({ kind: reasoned.kind, hops: reasoned.hops })
        .action !== 'abstain') {
      const value = String(reasoned.value ?? '');
      const malformed = /\b(?:her|his|for|because|the|a|an)\s+(?:has|is)\b/
        .test(reasoned.answer)
        || (value && value.split(' ').length > 2);
      if (!malformed) return ans(reasoned.answer, reasoned.confidence);
    }
  } catch { /* reasoning never breaks replies */ }
  return null;
}

// ------------------------------------------------------------------
// Clarification & honest uncertainty
// ------------------------------------------------------------------

// Vocabulary the bot can be assumed to know: semantic corpus +
// synonyms + a common-English core. A content word outside it,
// in a slot where a thing is being referred to ("my ___ is
// broken", "fix my ___"), is an unknown concept to ask about —
// never a thing to pretend to understand.
const KNOWN_WORDS = (() => {
  const set = new Set();
  for (const examples of Object.values(INTENT_EXAMPLES)) {
    for (const ex of examples) {
      for (const w of wordsOf(ex)) { set.add(w); set.add(stem(w)); }
    }
  }
  for (const group of Object.values(SYNONYM_GROUPS)) {
    for (const w of group) { set.add(w); set.add(stem(w)); }
  }
  const common = ('phone computer laptop car bike keys key door house room '
    + 'school work job money food water coffee wifi internet game games '
    + 'music song movie book dog cat bird fish horse head hand eye eyes '
    + 'hair face body heart brain stomach back leg arm foot feet teeth '
    + 'shirt shoes pants jacket hat bag wallet watch glasses charger '
    + 'battery screen keyboard mouse camera tv television radio clock '
    + 'table chair bed couch desk lamp window wall floor kitchen '
    + 'bathroom bedroom garden street city town store shop market bank '
    + 'hospital doctor teacher student friend friends family mother '
    + 'father sister brother baby kid kids man woman girl boy people '
    + 'person thing things stuff way day night morning week month year '
    + 'time today tomorrow yesterday home place world life love hate '
    + 'problem issue error bug glitch account password app website '
    + 'server channel message chat voice video photo picture name '
    + 'word words language question answer idea plan plans party '
    + 'birthday holiday trip travel weather rain snow sun wind fire '
    + 'earth ocean river mountain tree flower grass animal animals '
    + 'color colors red blue green yellow black white pink purple '
    + 'orange brown gray gold silver happy sad angry tired sick hungry '
    + 'thirsty hot cold warm cool big small large little good bad great '
    + 'nice cool funny weird crazy stupid smart fast slow easy hard '
    + 'new old young long short high low full empty open closed broken '
    + 'fixed ready busy free sure right wrong true false real fake '
    + 'glazing cooked chopped tuff aura vibe energy mood energy fit '
    + 'drip outfit style haircut tattoo piercing ring chain hoodie '
    + 'sneakers jordans nikes homework exam test class grade teacher '
    + 'boss manager coworker meeting deadline project code coding '
    + 'python javascript java rust golang discord twitch youtube '
    + 'tiktok instagram twitter snapchat spotify netflix anime manga '
    + 'football basketball soccer baseball tennis golf boxing ufc '
    + 'pizza burger sushi pasta salad soup bread cheese chicken beef '
    + 'pork fish rice noodles cake candy chocolate beer wine vodka '
    + 'cigarette weed vape blunt joint smoke smoking drinking drunk '
    + 'high sober sleep sleeping dream nightmare wake waking shower '
    + 'bath toilet mirror toothbrush towel soap shampoo laundry '
    + 'dishes trash garbage recycling rent bills taxes salary paycheck '
    + 'debt loan credit card cash dollars euros pounds yen crypto '
    + 'bitcoin stocks trading investing business company brand logo '
    + 'sniper rifle pistol gun knife sword shield armor potion spell '
    + 'dragon wizard knight castle dungeon quest level rank score '
    + 'points win winner lose loser champion tournament match race '
    + 'team player coach referee stadium concert festival ticket '
    + 'album track playlist artist rapper singer band guitar piano '
    + 'drums violin trumpet microphone speaker headphones earbuds '
    + 'console controller playstation xbox nintendo pc monitor '
    + 'graphics processor memory storage drive cable adapter router '
    + 'modem printer scanner tablet iphone android samsung apple '
    + 'google microsoft amazon meta tesla nike adidas gucci louis '
    + 'vuitton rolex ferrari lamborghini porsche bmw audi mercedes '
    + 'toyota honda ford chevy truck motorcycle bicycle scooter bus '
    + 'train plane boat ship helicopter rocket planet star moon '
    + 'galaxy universe comet asteroid telescope microscope atom '
    + 'molecule cell dna protein vitamin medicine vaccine virus '
    + 'bacteria infection fever cough cold flu allergy asthma cancer '
    + 'diabetes anxiety depression therapy therapist counselor '
    + 'religion god allah jesus church mosque temple prayer bible '
    + 'quran prophet angel heaven hell spirit soul ghost demon '
    + 'witch magic curse blessing luck fortune karma destiny fate '
    + 'horoscope zodiac astrology tarot crystal chakra meditation '
    + 'yoga workout gym exercise running swimming cycling hiking '
    + 'camping fishing hunting skiing surfing skating dancing '
    + 'singing drawing painting writing reading cooking baking '
    + 'gardening knitting sewing crafting building fixing repairing '
    + 'cleaning washing painting driving flying sailing rowing '
    + 'umbrella drawer shelf closet cabinet fridge oven stove sink '
    + 'toilet shower bathtub towel blanket pillow mattress sofa '
    + 'curtain carpet rug hardwood tile marble granite concrete '
    + 'brick wood metal plastic glass paper cardboard leather '
    + 'cotton silk wool linen denim velvet satin lace fur feather '
    + 'diamond ruby emerald sapphire pearl crystal amber jade opal '
    + 'breakfast lunch dinner snack dessert appetizer entree salad '
    + 'sandwich taco burrito ramen pho curry steak salmon shrimp '
    + 'lobster crab oyster clam mussel scallop octopus squid eel '
    + 'shark whale dolphin seal penguin polar bear panda koala '
    + 'kangaroo giraffe elephant rhino hippo crocodile alligator '
    + 'snake lizard turtle frog toad butterfly bee ant spider '
    + 'mosquito fly beetle moth cricket grasshopper ladybug snail '
    + 'worm caterpillar cocoon hive nest burrow den cave tunnel '
    + 'bridge tower castle palace mansion cottage cabin apartment '
    + 'condo townhouse villa bungalow farm barn silo windmill '
    + 'lighthouse harbor port airport station terminal depot garage '
    + 'warehouse factory office building skyscraper mall theater '
    + 'museum library park zoo aquarium stadium arena gym pool '
    + 'beach island peninsula cape bay gulf strait channel delta '
    + 'valley canyon cliff glacier volcano earthquake tsunami '
    + 'hurricane tornado thunderstorm lightning thunder rainbow '
    + 'sunset sunrise dawn dusk twilight midnight noon afternoon '
    + 'evening weekend weekday holiday vacation birthday wedding '
    + 'funeral graduation anniversary reunion celebration festival '
    + 'parade carnival circus fair market bazaar auction sale '
    + 'discount coupon voucher gift present surprise secret mystery '
    + 'riddle puzzle joke prank trick trap ambush attack defense '
    + 'shield sword spear arrow bow axe hammer dagger blade '
    + 'helmet armor gauntlet boots cloak robe crown throne scepter '
    + 'scroll potion elixir antidote poison venom toxin acid '
    + 'flame ember ash smoke steam vapor mist fog dew frost ice '
    + 'snowflake hail sleet drizzle shower downpour flood drought '
    + 'heatwave cold snap blizzard avalanche landslide wildfire '
    + 'thing things stuff item items object device gadget machine '
    + 'tool equipment gear kit set pack bundle box bag basket '
    + 'bottle jar can tin carton crate barrel bucket tank pipe '
    + 'wire cable cord rope chain string thread needle pin nail '
    + 'screw bolt nut washer hinge lock latch handle knob lever '
    + 'button switch dial gauge meter sensor alarm bell whistle '
    + 'horn siren beacon signal flag banner poster sign label '
    + 'ticket passport license permit certificate diploma degree '
    + 'medal trophy award prize reward bonus penalty fine fee '
    + 'tax toll fare rent lease mortgage insurance warranty '
    + 'contract agreement deal bargain trade swap exchange refund '
    + 'receipt invoice bill statement balance account budget '
    + 'savings investment portfolio dividend interest principal '
    + '').split(/\s+/);
  for (const w of common) { set.add(w); set.add(stem(w)); }
  return set;
})();

const isKnownWord = (w) => KNOWN_WORDS.has(w) || KNOWN_WORDS.has(stem(w));

function unknownConcept(text, semantic) {
  const t = normText(text);
  if (semantic && semantic.confidence >= 0.45) return null;
  const patterns = [
    /\bmy\s+([a-z]{4,})\s+is\s+(?:broken|dead|gone|missing|acting|not\s+working)\b/,
    /\bfix\s+(?:my|the|this|that)\s+([a-z]{4,})\b/,
    /\bthe\s+([a-z]{4,})\s+(?:is\s+at\s+it\s+again|needs\s+\w+|is\s+broken|keeps\s+\w+)\b/,
    /\bneed\s+more\s+([a-z]{4,})\b/,
    /\bdid\s+the\s+([a-z]{4,})\s+again\b/,
    /\bmy\s+([a-z]{4,})\s+(?:needs|keeps|won|will\s+not)\b/
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m && !isKnownWord(m[1])) return m[1];
  }
  return null;
}

export function clarificationAnswer(history, text, analysis) {
  const t = normText(text);
  const words = wordsOf(text);
  const ans = (answer) => ({ answer, kind: 'clarification', confidence: 0.85 });
  let m;

  // Ambiguous pronoun with two named candidates:
  // "sam told leo he won" — who won?
  if ((m = t.match(/^(\w+)\s+(?:told|asked|said\s+to)\s+(\w+)\s+(he|she|they)\s+(.+)$/))
    && !PERSON_STOP.has(m[1]) && !PERSON_STOP.has(m[2])
    && m[1] !== m[2]) {
    return ans(`wait, who do you mean — ${m[1]} or ${m[2]}?`);
  }

  // Unknown concept in a referential slot.
  const concept = unknownConcept(text, analysis?.semantic);
  if (concept) {
    return ans(clarifyQuestion({ type: 'concept', entity: concept }));
  }

  // Deictic definite with no antecedent in the thread.
  const historyText = history.map(normText).join(' ');
  if (/\b(?:the\s+)?usual\s+(?:place|spot)\b/.test(t)
    && !/\busual\s+(?:place|spot)\b/.test(historyText)) {
    return ans(clarifyQuestion({ type: 'place', text }));
  }
  if (/\bthat\s+thing\b/.test(t) && words.length <= 6
    && !contentStems(historyText).size) {
    return ans('which thing do you mean — can you name the specific one?');
  }

  // "she said yes" / "its broken again" with an empty thread:
  // the referent was never introduced. A thread with real
  // content counts as introducing it, so follow-ups there are
  // not interrupted.
  const threadHasContent = [...contentStems(historyText)].length >= 2;
  if (!threadHasContent && words.length <= 8
    && (/^(?:he|she|they)\s+(?:said|did|went|came|told|asked|called|texted|left|arrived)\b/.test(t)
      || /^(?:its|it\s+is)\s+(?:broken|dead|gone|missing|not\s+working)\b/.test(t))) {
    return ans(/^(?:he|she|they)\b/.test(t)
      ? clarifyQuestion({ type: 'person', text })
      : 'which thing do you mean — can you name the specific one?');
  }

  // Unresolved pronoun in a short directed turn: the referent is
  // genuinely missing, so ask instead of agreeing blindly.
  const unresolved = analysis?.understanding?.unresolved ?? [];
  const speechAct = analysis?.discourse?.speechAct;
  const narrative = ['vent', 'story', 'advice', 'insult', 'joke',
    'tease', 'challenge', 'hypothetical', 'greeting', 'thanks',
    'farewell', 'apology', 'agreement', 'disagreement', 'ack',
    'compliment', 'relay', 'follow-up', 'question-opinion', 'question-howto',
    'question-identity', 'question-clarification'].includes(speechAct);
  if (unresolved.length && !narrative && words.length <= 8) {
    const dummyIt = /^(?:it\s+is|its)\s+(?:raining|snowing|late|early|cold|hot|warm|fine|ok|okay|good|bad|time|what\s+it\s+is)\b/.test(t)
      || /^that\s+(?:was|is)\s+(?:funny|crazy|wild|insane|good|bad|great|terrible|hilarious)\b/.test(t)
      || /^it\s+(?:was|is)\s+(?:funny|crazy|wild|insane|good|bad|great|terrible|hilarious)\b/.test(t);
    const personPronoun = unresolved.some((p) =>
      ['he', 'she', 'him', 'her', 'they', 'them'].includes(p));
    // Generic they/them in a contentful factual question ("what
    // money do they use in japan", "biggest of them all") is not
    // a missing referent — it is just how people ask.
    const genericThey = speechAct === 'question-factual'
      && unresolved.every((p) => ['they', 'them'].includes(p))
      && contentStems(text).size >= 2;
    if (!dummyIt && !genericThey) {
      if (personPronoun) {
        return ans(clarifyQuestion({ type: 'person', text }));
      }
      if (unresolved.some((p) => ['it', 'its', 'that', 'this', 'there'].includes(p))) {
        return ans(/\bthere\b/.test(t)
          ? clarifyQuestion({ type: 'place', text })
          : 'which thing do you mean — can you name the specific one?');
      }
    }
  }
  return null;
}

const UNKNOWN_LINES = [
  'idk tbh, not gonna guess',
  'i dont know that one',
  'no idea honestly',
  'not sure, dont quote me',
  'drawing a blank on that',
  'thats outside what i know',
  'i actually dont know'
];

export function uncertaintyAnswer(text, analysis, rng = Math.random) {
  const t = normText(text);
  const questionLike = /^(?:what|who|where|when|why|how|which|whose|is|are|was|were|do|does|did|can|could|will|would)\b/.test(t)
    || /\bhow\s+(?:many|much|old|tall|far|long)\b/.test(t);
  if (!questionLike) return null;
  const speechAct = analysis?.discourse?.speechAct;
  if (['question-opinion', 'question-howto', 'question-identity',
    'question-clarification', 'hypothetical', 'challenge', 'tease',
    'advice', 'vent', 'story', 'follow-up', 'relay', 'joke',
    'reaction', 'greeting', 'thanks', 'farewell'].includes(speechAct)) return null;
  // Questions about the bot itself (abilities, preferences,
  // persona) are conversation, not unknown facts.
  if (/\b(?:are|were)\s+you\b/.test(t)
    || /\bdo\s+you\s+(?:like|love|hate|prefer|think|believe|want|feel)\b/.test(t)
    || /\bcan\s+you\s+(?!tell\s+me|say|translate|name|list)\w+/.test(t)
    || /\bhow\s+(?:spicy|much)\s+can\s+you\b/.test(t)) return null;
  if (/\bwhat\s+do\s+you\s+think\b|\byour\s+(?:favorite|opinion|take)\b|\bhow\s+are\s+you\b|\bwho\s+are\s+you\b|\bwhat\s+is\s+your\s+name\b/.test(t)) {
    return null;
  }
  const personal = /\bmy\b[^.]*\b(?:password|location|dog|cat|name|age|address|phone|email|dinner|thoughts?)\b/.test(t)
    || /\bwhat\s+am\s+i\s+thinking\b/.test(t)
    || /\bwhat\s+did\s+i\s+(?:eat|do|say)\b/.test(t);
  const future = /\b(?:will|tomorrow|next\s+(?:week|month|year|world\s+cup|game))\b/.test(t)
    && /\b(?:who|what|when|how)\b/.test(t);
  const exactCount = /\bexactly\s+how\s+many\b/.test(t)
    || /\bhow\s+many\s+(?:grains|stars|atoms|drops)\b/.test(t);
  const volatileFact = /\b(?:stock\s+market|won\s+the\s+game\s+last\s+night|score\s+last\s+night|weather\s+tomorrow)\b/.test(t);
  const factualAct = speechAct === 'question-factual'
    || speechAct === 'question-yesno'
    || analysis?.discourse?.answerability?.honestUnknown;
  const semanticFactual = ['factual', 'prediction', 'memory-recall',
    'explanation', 'time-date', 'news'].includes(analysis?.semantic?.intent)
    && (analysis?.semantic?.confidence ?? 0) >= 0.3;
  if (!(personal || future || exactCount || volatileFact
    || factualAct || semanticFactual)) return null;
  // Calibration gate: unknown evidence -> abstain honestly.
  const cal = calibrate({ kind: 'unknown' });
  if (cal.action !== 'abstain' && cal.action !== 'clarify') return null;
  const line = UNKNOWN_LINES[
    Math.floor(rng() * UNKNOWN_LINES.length) % UNKNOWN_LINES.length];
  return { answer: line, kind: 'uncertainty', confidence: 0.8 };
}

// ------------------------------------------------------------------
// Turn analysis + main entry
// ------------------------------------------------------------------

// Semantic intent -> composer intent, for the fallback when
// discourse is generic / low-confidence. Only intents the
// composer actually speaks are mapped.
export const SEMANTIC_TO_COMPOSER = {
  greeting: 'greeting', farewell: 'farewell', thanks: 'thanks',
  apology: 'ack', compliment: 'statement', vent: 'vent',
  comfort: 'vent', advice: 'advice', joke: 'funny', story: 'story',
  hypothetical: 'hypothetical', clarification: 'clarify',
  insult: 'insult', agreement: 'ack', disagreement: 'opinion',
  opinion: 'opinion', debate: 'challenge', comparison: 'opinion',
  recommendation: 'advice', boredom: 'statement',
  'personal-share': 'statement', smalltalk: 'greeting',
  relationship: 'statement', gaming: 'statement',
  music: 'opinion', factual: 'factual', explanation: 'factual',
  math: 'factual', translation: 'factual', code: 'factual',
  'time-date': 'factual', weather: 'factual', news: 'factual',
  prediction: 'factual', 'memory-recall': 'followup',
  instruction: 'request', 'bot-action': 'request',
  'access-invite': 'request', 'role-request': 'request',
  identity: 'factual', appearance: 'statement', religion: 'factual'
};

export function analyzeTurnUnderstanding({
  text = '', recentLines = [], botNames = [], speakerName = null,
  now = Date.now(), discourse = null
} = {}) {
  const history = historyTexts(recentLines, botNames, text);
  let semantic = null;
  try { semantic = classifySemanticCached(text); } catch { semantic = null; }
  let understanding = null;
  const needsUnderstanding = /\b(?:it|its|he|she|they|him|her|them|that|this|there|not|never|no|nobody|none|yesterday|tomorrow|today|tonight|before|after|later|earlier|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i
    .test(text) || history.length > 0;
  if (needsUnderstanding) {
    try {
      // Speaker is deliberately not passed as an antecedent: a
      // pronoun like "she" must not silently resolve to whoever
      // is talking when the thread never named anyone.
      understanding = analyzeUnderstanding(text, history, { now });
    } catch { understanding = null; }
  }
  const { instructions, extra } = effectiveInstructions(text);
  const resolvedRefs = (understanding?.references ?? [])
    .filter((r) => r.antecedent)
    .map((r) => ({ pronoun: r.pronoun, antecedent: r.antecedent }));
  const resolvedTopic = resolvedRefs.find((r) =>
    !['i', 'you', 'me'].includes(String(r.antecedent).toLowerCase()))
    ?.antecedent ?? null;
  let language = null;
  if (/[^\x00-\x7F]/.test(text)
    || semantic?.intent === 'translation'
    || /\b(?:language|translate|spanish|french|german|bonjour|gracias|merci|hola|danke)\b/i.test(text)) {
    try { language = detectLanguage(text); } catch { language = null; }
  }
  return {
    text, history, semantic, understanding, discourse,
    instructions, extraInstructions: extra,
    resolvedRefs, resolvedTopic, language,
    negation: understanding?.negation ?? null,
    temporal: understanding?.temporal ?? null,
    unresolved: understanding?.unresolved ?? []
  };
}

function constraintSummary(analysis) {
  const parts = [];
  const ins = analysis.instructions;
  const extra = analysis.extraInstructions;
  if (ins.oneWord) parts.push('exactly one word');
  if (extra.exactWords) parts.push(`exactly ${extra.exactWords} words`);
  if (ins.maxWords && !ins.oneWord) parts.push(`at most ${ins.maxWords} words`);
  if (ins.yesNoOnly) parts.push('only yes or no');
  if (ins.listCount) parts.push(`list of ${ins.listCount}`);
  if (extra.excludeFromList) parts.push(`exclude ${extra.excludeFromList}`);
  if (ins.noLetter) parts.push(`no letter ${ins.noLetter}`);
  if (extra.forbiddenWord) parts.push(`never say "${extra.forbiddenWord}"`);
  if (ins.startWith) parts.push(`start with "${ins.startWith}"`);
  if (ins.endWith && !extra.endQuestion) parts.push(`end with "${ins.endWith}"`);
  if (extra.endQuestion) parts.push('end with a question mark');
  if (extra.numberOnly) parts.push('number only');
  if (extra.repeatExact) parts.push('repeat the given text exactly');
  if (ins.case) parts.push(ins.case === 'lower' ? 'all lowercase' : 'all uppercase');
  if (ins.rhyme) parts.push('rhyme');
  if (ins.format) parts.push(ins.format);
  if (ins.length) parts.push(`${ins.length} answer`);
  if (ins.sentences) parts.push(`${ins.sentences} sentence(s)`);
  return parts;
}

// One-line understanding summary for the free-AI system prompt,
// so the AI answers the turn that was actually meant: semantic
// intent, resolved references, negation/temporal read, and any
// format constraints it must obey.
export function understandingSummary(analysis) {
  if (!analysis) return null;
  const bits = [];
  if (analysis.semantic?.intent
    && analysis.semantic.intent !== 'unknown') {
    bits.push(`intent reads as ${analysis.semantic.intent}`
      + ` (${Math.round((analysis.semantic.confidence ?? 0) * 100)}% confident)`);
  }
  if (analysis.resolvedRefs?.length) {
    bits.push('references resolved: '
      + analysis.resolvedRefs
        .map((r) => `"${r.pronoun}" = ${r.antecedent}`).join(', '));
  }
  if (analysis.unresolved?.length) {
    bits.push(`unresolved reference(s): ${analysis.unresolved.join(', ')}`
      + ' — if the referent is genuinely missing, ask one short'
      + ' clarifying question instead of guessing');
  }
  const neg = analysis.negation;
  if (neg && (neg.negated || neg.doubleNegation)) {
    bits.push(neg.doubleNegation
      ? 'negation: double negative, so the statement is effectively positive'
      : 'negation: the statement is negated — do not flip its polarity');
  }
  const temp = analysis.temporal;
  if (temp?.expressions?.length) {
    bits.push('time references: ' + temp.expressions
      .map((e) => e.text).join(', '));
  }
  if (analysis.language && analysis.language.code !== 'en'
    && analysis.language.confidence >= 0.7) {
    bits.push(`message language looks like ${analysis.language.language}`);
  }
  const constraints = constraintSummary(analysis);
  if (constraints.length) {
    bits.push(`format constraints to obey exactly: ${constraints.join('; ')}`);
  }
  if (!bits.length) return null;
  return `Understanding read on their last message: ${bits.join('. ')}.`
    + ' Answer that intent, use the resolved references, and if a'
    + ' fact is not actually known, say so plainly instead of'
    + ' inventing one.';
}

function answerInnerTask(task, analysis, rng) {
  const history = analysis.history;
  const extra = analysis.extraInstructions;
  // Ask-a-question tasks: "ask me about cats"
  const askM = normText(task).match(/^ask\s+(?:me\s+)?(?:about\s+)?(.+)$/);
  if (askM && extra.askQuestion) {
    const topic = askM[1].replace(/^about\s+/, '').trim();
    return `what do you think about ${topic}?`;
  }
  const list = listAnswer(task, extra)
    ?? listAnswer(analysis.text, extra);
  if (list) return list;
  const described = describeAnswer(task);
  if (described) {
    return extra.forbiddenWord
      ? described.replace(new RegExp(`\\b${extra.forbiddenWord}\\b`, 'gi'),
        extra.forbiddenWord === 'cat' ? 'pet' : 'it')
      : described;
  }
  const thread = threadAnswer(history, task, analysis.understanding);
  if (thread) return thread.answer;
  const temporal = temporalAnswer(history, task);
  if (temporal) return temporal.answer;
  const polarity = polarityAnswer(history, task, analysis.understanding);
  if (polarity) return polarity.answer;
  const math = mathWordProblem(task);
  if (math) return math.answer;
  const know = knowledgeAnswer(task);
  if (know) return know.answer;
  // Greeting / smalltalk inner tasks.
  if (/^(?:say\s+)?(?:hello|hi|hey)\b/.test(normText(task))) {
    return analysis.instructions.noLetter === 'e' ? 'hi' : 'hello';
  }
  if (/\bhow\s+are\s+you\b/.test(normText(task))) return 'im good';
  return null;
}

// Main entry for directed turns. Returns
// {text, parts, category, style, confidence, cleanAnswer,
//  understanding} or null to let discourse/composer answer.
export function understandingReply({
  text = '', recentLines = [], botNames = [], speakerName = null,
  now = Date.now(), discourse = null, rng = Math.random,
  analysis = null
} = {}) {
  const a = analysis ?? analyzeTurnUnderstanding({
    text, recentLines, botNames, speakerName, now, discourse
  });
  const history = a.history;
  const wrap = (hit, category = 'factQuestion') => {
    if (!hit?.answer) return null;
    const finalText = applyInstructionConstraints(hit.answer, text);
    if (!finalText) return null;
    return {
      text: finalText,
      parts: finalText.includes('\n')
        ? finalText.split('\n') : [finalText],
      category,
      style: hit.kind ?? 'answer',
      confidence: hit.confidence ?? 0.85,
      cleanAnswer: true,
      silence: false,
      understanding: {
        semantic: a.semantic
          ? { intent: a.semantic.intent, confidence: a.semantic.confidence }
          : null,
        resolvedRefs: a.resolvedRefs,
        resolvedTopic: a.resolvedTopic,
        unresolved: a.unresolved,
        kind: hit.kind ?? null,
        constraints: constraintSummary(a)
      }
    };
  };

  // 1. Instruction constraints: answer the inner task, then
  //    apply the format. Repeat-exact is its own answer.
  if (a.extraInstructions.repeatExact) {
    return wrap({ answer: a.extraInstructions.repeatExact,
      kind: 'instruction', confidence: 0.99 });
  }
  const hasConstraints = a.instructions.constraints.length > 0
    || Object.keys(a.extraInstructions).length > 0;
  const hasStrongConstraints = a.instructions.oneWord
    || a.instructions.yesNoOnly || a.instructions.noLetter
    || a.instructions.startWith || a.instructions.endWith
    || a.instructions.case || a.extraInstructions.exactWords
    || a.extraInstructions.numberOnly
    || a.extraInstructions.forbiddenWord
    || a.extraInstructions.endQuestion
    || a.extraInstructions.repeatExact;
  if (!hasStrongConstraints && ['challenge', 'follow-up', 'tease',
    'hypothetical', 'relay'].includes(discourse?.speechAct)) {
    return null;
  }
  if (hasConstraints) {
    const task = innerTask(text);
    const inner = answerInnerTask(task, a, rng);
    if (inner) return wrap({ answer: inner, kind: 'instruction', confidence: 0.92 });
    // Constraint with no answerable inner task: still honour the
    // format on an honest unknown rather than ignoring both.
    if (a.instructions.yesNoOnly || a.instructions.oneWord
      || a.extraInstructions.numberOnly) {
      return wrap({ answer: a.instructions.yesNoOnly ? 'no' : 'idk',
        kind: 'instruction', confidence: 0.6 });
    }
  }

  // 2. Math word problems in the probe itself, before thread
  //    reasoning can misread the numbers as thread attributes.
  const mathFirst = mathWordProblem(text);
  if (mathFirst) return wrap(mathFirst);

  // 3. Thread reasoning over recentLines + text.
  const thread = threadAnswer(history, text, a.understanding);
  if (thread) return wrap(thread);

  // 4. Temporal and negation questions about the thread.
  const temporal = /\b(?:day|tomorrow|yesterday|today|time|hour|hours|year|born|old|first|second|third|last|before|after|arrived|starts|ends|later|earlier|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/
      .test(normText(text))
    ? temporalAnswer(history, text) : null;
  if (temporal) return wrap(temporal);
  const polarity = polarityAnswer(history, text, a.understanding);
  if (polarity) return wrap(polarity);

  // 5. Clarification: unknown concept / ambiguous or missing
  //    referent. After thread/temporal so a referent the thread
  //    actually supplies is used, before knowledge/uncertainty
  //    so we never pretend to know a made-up thing.
  const clarify = clarificationAnswer(history, text, a);
  if (clarify) return wrap(clarify, 'questionBack');

  // 6. Knowledge/facts (paraphrase
  //    rewrites inside knowledgeAnswer). Gated to question-like
  //    or semantic factual/math/translation/code turns so casual
  //    statements are never hijacked into a fact answer.
  const t = normText(text);
  const questionLike = /^(?:what|who|where|when|why|how|which|whose|is|are|was|were|do|does|did|can|could|will|would|add|subtract|multiply|divide|calculate|translate|define|explain|describe|list|name|tell)\b/.test(t)
    || /\bhow\s+(?:many|much|old|tall|far|long|big|fast)\b/.test(t)
    || /\bwhat\s+(?:is|are|was|were|does|do|did)\b/.test(t)
    || /\b(?:what|which)\b[^.]*\b(?:exactly|represented|symbol|capital|temperature)\b/.test(t)
    || /\bhow\s+many\s+sides\b/.test(t);
  const semanticFactual = ['factual', 'math', 'translation', 'code',
    'explanation', 'time-date', 'instruction'].includes(a.semantic?.intent)
    && (a.semantic?.confidence ?? 0) >= 0.35;
  const discourseFactual = ['question-factual', 'question-yesno',
    'request'].includes(discourse?.speechAct);
  if (questionLike || semanticFactual || discourseFactual) {
    const know = knowledgeAnswer(text);
    if (know) return wrap(know);
  }

  // 7. Honest uncertainty for factual questions nothing above
  //    could answer — never fabricate.
  const unknown = uncertaintyAnswer(text, a, rng);
  if (unknown) return wrap(unknown);

  return null;
}

export { classifySemantic, analyzeUnderstanding, resolveReferences,
  answerKnowledge, detectLanguage, reasonThread, calibrate,
  clarifyQuestion };
