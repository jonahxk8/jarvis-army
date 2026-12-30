// Human texture — the last voice pass over a finished reply.
//
// People were clocking the bots as bots: complete sentences,
// capital start, full stop, essay connectors ("Furthermore, it is
// important to note that..."). Real group-chat texting is
// lowercase, fragments, contractions, uneven length, the odd
// split thought, a reaction before the answer. This module
// rewrites a finished line into that register WITHOUT changing
// what it says:
//
//   casual   lowercase, apostrophe-less contractions (dont/cant/
//            thats), no trailing period, fragments, split parts,
//            rare typo + "*correction" self-fix
//   support  same warmth, no slang conversion, no typo, no roast
//            reaction — present, not a poster quote
//   factual  clean but casual: "330 meters, 1083 ft with the
//            antenna", never a semicolon essay, one part
//   religion respectful sentence case, apostrophe contractions,
//            verses/quotes verbatim, no slang, no typo
//   proper   the slightly-more-proper bots (typing proper-ish):
//            sentence case + apostrophe contractions + period,
//            but still no essay connectors or formal filler
//
// Guards: URLs, mentions, channel/emoji codes, code spans,
// quoted text, verse references, religious terms (Allah, Quran,
// Prophet...), acronyms, multiword names (Eiffel Tower),
// mid-sentence capitalized names (Paris, Drake), numbers and
// anything in opts.preserve ship byte-identical. Transforms only
// touch casing, punctuation, contractions and filler words.
//
// Pure logic, no I/O. rng injectable; the transform is idempotent
// (already-human lines pass through unchanged), so wiring it at
// more than one delivery point cannot double-mangle a line.

const clamp01 = (n) => Math.min(1, Math.max(0, n));

// How casual a bot types, 0..1. Most bots are casual; proper-ish
// is the slightly-more-proper minority, not an essay voice.
const TYPING_CASUALNESS = {
  'lowercase-no-periods': 0.9,
  'caps-when-hyped': 0.9,
  terse: 0.85,
  rambler: 0.7,
  'proper-ish': 0.35
};
const ARCHETYPE_CASUALNESS = {
  chill: 0.9, hyper: 0.9, dry: 0.85, 'mean-girl': 0.9,
  'gym-bro': 0.9, 'anime-nerd': 0.7, 'quiet-observer': 0.85,
  instigator: 0.9, 'wholesome-real': 0.35, ovo: 0.9,
  cuffem: 0.9, 'degenerate-gamer': 0.9
};

export function textureProfile(profile = null) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const typing = p.typing ?? null;
  const archetype = p.archetype ?? p.archetypeId ?? null;
  let casualness = TYPING_CASUALNESS[typing]
    ?? ARCHETYPE_CASUALNESS[archetype] ?? 0.85;
  if (typeof p.slang === 'number') {
    casualness = clamp01(casualness + (p.slang - 0.45) * 0.15);
  }
  if (typeof p.casualness === 'number') casualness = clamp01(p.casualness);
  return {
    typing, archetype, casualness,
    slang: typeof p.slang === 'number' ? p.slang : 0.45,
    proper: typing === 'proper-ish' || casualness < 0.5
  };
}

const RELIGIOUS_TERMS = [
  'Allah', 'Quran', "Qur'an", 'Islam', 'Muslim', 'Muslims',
  'Prophet', 'Muhammad', 'Ramadan', 'Masjid', 'Jummah',
  'Alhamdulillah', 'InshaAllah', 'SubhanAllah', 'Bismillah',
  'Hadith', 'Sunnah', 'Ayah', 'Surah', 'Hajj', 'Eid', 'God'
];

// Placeholder-protect spans no transform may touch.
function protect(text, preserve = []) {
  const spans = [];
  const stash = (m) => {
    spans.push(m);
    return `\uE000${spans.length - 1}\uE001`;
  };
  let out = String(text ?? '');
  const names = [...preserve.map(String).filter(Boolean),
    ...RELIGIOUS_TERMS]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const patterns = [
    /```[\s\S]*?```/g,                       // code block
    /`[^`\n]+`/g,                            // code span
    /https?:\/\/\S+/g,                       // url
    /www\.\S+/g,
    /<a?:\w+:\d+>/g,                         // custom emoji
    /<[@#][!&]?\d+>/g,                       // mention / channel
    /"[^"\n]{2,}"/g,                         // quoted text
    /“[^”\n]{2,}”/g,
    /\b(?:Quran|Qur'an|Surah)\s+\d+:\d+(?:-\d+)?/gi, // verse ref
    new RegExp(`\\b(?:${names.join('|')})\\b`, 'gi'),
    /\b[A-Z]{2,}\b/g                         // acronym (NASA, USA)
  ];
  for (const re of patterns) out = out.replace(re, stash);
  // Multiword name (Eiffel Tower, New York) — but a leading
  // The/A/An is grammar, not part of the name, so it stays
  // outside the protection and can lowercase.
  out = out.replace(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g, (m) => {
    const lead = m.match(/^(The|A|An)\s+(.+)$/);
    return lead ? `${lead[1]} ${stash(lead[2])}` : stash(m);
  });
  return {
    text: out,
    restore: (s) => s.replace(/\uE000(\d+)\uE001/g,
      (_, i) => spans[Number(i)] ?? '')
  };
}

// Essay voice -> chat voice. Applied in every mode; religion and
// factual keep the respectful/clean replacements only.
function deEssay(text, { casual }) {
  let out = text;
  const swaps = [
    [/\bit(?:'s| is) important to note that\s*/gi, ''],
    [/\bit should be noted that\s*/gi, ''],
    [/\bin conclusion,?\s*/gi, ''],
    [/\b(?:furthermore|moreover|additionally),?\s*/gi, ''],
    [/\bnevertheless,?\s*/gi, casual ? 'but ' : ''],
    [/\bhowever,?\s*/gi, 'but '],
    [/\b(?:therefore|consequently|thus|hence),?\s*/gi, 'so '],
    [/\bdue to the fact that\b/gi, 'because'],
    [/\bin order to\b/gi, 'to'],
    [/\ba large number of\b/gi, 'a lot of'],
    [/\bin the event that\b/gi, 'if'],
    [/\bat this point in time\b/gi, casual ? 'rn' : 'now'],
    [/\bin my opinion,?\s*/gi, ''],
    [/\bto be honest,?\s*/gi, ''],
    [/\bhonestly,\s*/gi, ''],
    [/\bactually,\s*/gi, ''],
    [/\bbasically,\s*/gi, ''],
    [/\bliterally\s+/gi, casual ? '' : 'literally '],
    [/\bi think that\b/gi, 'i think'],
    [/\bapproximately\b/gi, 'about']
  ];
  if (casual) {
    swaps.push(
      [/\bfor example,?\s*/gi, 'like '],
      [/\bin fact,?\s*/gi, ''],
      [/\bthat being said,?\s*/gi, '']
    );
  }
  for (const [re, rep] of swaps) out = out.replace(re, rep);
  return out;
}

// Contractions. Casual/support texting drops the apostrophe
// (dont, cant, thats — the house slang-bank style); proper,
// factual and religion keep it (don't, can't, that's).
const CONTRACTIONS = [
  [/\bi do not know\b/gi, 'idk', 'idk'],
  [/\bdo not\b/gi, 'dont', "don't"],
  [/\bdoes not\b/gi, 'doesnt', "doesn't"],
  [/\bdid not\b/gi, 'didnt', "didn't"],
  [/\bcan ?not\b/gi, 'cant', "can't"],
  [/\bwill not\b/gi, 'wont', "won't"],
  [/\bwould not\b/gi, 'wouldnt', "wouldn't"],
  [/\bcould not\b/gi, 'couldnt', "couldn't"],
  [/\bshould not\b/gi, 'shouldnt', "shouldn't"],
  [/\bis not\b/gi, 'isnt', "isn't"],
  [/\bare not\b/gi, 'arent', "aren't"],
  [/\bwas not\b/gi, 'wasnt', "wasn't"],
  [/\bwere not\b/gi, 'werent', "weren't"],
  [/\bhave not\b/gi, 'havent', "haven't"],
  [/\bhas not\b/gi, 'hasnt', "hasn't"],
  [/\bhad not\b/gi, 'hadnt', "hadn't"],
  [/\bi am\b/gi, 'im', "i'm"],
  [/\byou are\b/gi, 'youre', "you're"],
  [/\bwe are\b/gi, "we're", "we're"],
  [/\bthey are\b/gi, 'theyre', "they're"],
  [/\bit is\b/gi, 'its', "it's"],
  [/\bthat is\b/gi, 'thats', "that's"],
  [/\bwhat is\b/gi, 'whats', "what's"],
  [/\bthere is\b/gi, 'theres', "there's"],
  [/\bhere is\b/gi, 'heres', "here's"],
  [/\bi will\b/gi, "i'll", "i'll"],
  [/\byou will\b/gi, 'youll', "you'll"],
  [/\bi have\b/gi, 'ive', "i've"],
  [/\byou have\b/gi, 'youve', "you've"],
  [/\bwe have\b/gi, 'weve', "we've"],
  [/\bi would\b/gi, "i'd", "i'd"],
  [/\byou would\b/gi, 'youd', "you'd"],
  [/\blet us\b/gi, 'lets', "let's"]
];

function contract(text, apostrophe) {
  let out = text;
  for (const [re, casualForm, properForm] of CONTRACTIONS) {
    out = out.replace(re, apostrophe ? properForm : casualForm);
  }
  return out;
}

// Natural slang, sparingly and only where it is how people
// actually type it — never sprinkled fr/ngl tails.
function slangify(text, slang) {
  let out = text;
  if (slang >= 0.4) {
    out = out
      .replace(/\bgoing to\b/gi, 'gonna')
      .replace(/\bwant to\b/gi, 'wanna')
      .replace(/\bkind of\b/gi, 'kinda')
      .replace(/\b(?:i|you|we) have to\b/gi, (m) =>
        `${m.split(' ')[0].toLowerCase()} gotta`);
  }
  if (slang >= 0.65) {
    out = out.replace(/\bbecause\b/gi, 'cause');
  }
  return out;
}

// Sentence-initial words that are grammar, not names — factual /
// religion keep a capital name at the start (Paris, Eiffel Tower
// is protected anyway) but never "The capital of..." formality.
const COMMON_STARTERS = new Set(('the a an it that this there here he she '
  + 'they we you i yes no well so but and or if when what why how who '
  + 'where which is are was were do does did can could would should '
  + 'its thats whats theres heres im youre theyre dont cant wont '
  + 'isnt arent wasnt didnt doesnt havent').split(' '));

function lowerSentenceStarts(text, { keepNameStart }) {
  return text.replace(/(^|[.!?]\s+|,\s+)([A-Z][a-z]*)/g,
    (m, pre, word) => {
      const isStart = pre === '' || /[.!?]/.test(pre);
      if (!isStart) return m; // after a comma is mid-thought
      if (keepNameStart && !COMMON_STARTERS.has(word.toLowerCase())) {
        return m;
      }
      return pre + word.charAt(0).toLowerCase() + word.slice(1);
    });
}

// Factual clean-but-casual: parenthetical measure folds into the
// line, units shorten, thousands commas drop, semicolons go.
function factualize(text) {
  return text
    .replace(/\((\d[\d,]*(?:\.\d+)?\s*(?:feet|ft|meters|metres|km|kilometers|kilometres|miles|kg|centimeters|centimetres))\)/gi,
      ', $1')
    .replace(/\bincluding (?:its|the)\b/gi, 'with the')
    .replace(/\b(\d[\d,]*(?:\.\d+)?)\s+feet\b/gi, '$1 ft')
    .replace(/\b(\d[\d,]*(?:\.\d+)?)\s+(?:kilometers|kilometres)\b/gi,
      '$1 km')
    .replace(/\b(\d[\d,]*(?:\.\d+)?)\s+(?:centimeters|centimetres)\b/gi,
      '$1 cm')
    .replace(/\b(\d{1,3}(?:,\d{3})+)\b/g,
      (m) => m.replace(/,/g, ''))
    .replace(/\bitself\b/gi, '')
    .replace(/\s*;\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.?!])/g, '$1')
    .trim();
}

const REACTIONS = {
  disagree: ['nah', 'wait', 'hold on'],
  challenge: ['nah', 'wait', 'hold on'],
  react: ['damn', 'oh', 'wait'],
  statement: ['damn', 'oh', 'wait'],
  opinion: ['damn', 'wait', 'oh'],
  ask: ['wait', 'hold on'],
  joke: ['wait', 'oh']
};
const ALREADY_REACTION =
  /^(nah|wait|hold on|damn|oh|yo|lol|lmao|bro|chat|fr|ngl|yeah|yep|nope|ok|okay|hmm|mm|ugh|oof|sheesh|real|facts|true|exactly|same)\b/i;

export function modeForCategory(category = '', act = '') {
  const c = String(category ?? '');
  const a = String(act ?? '');
  if (/religion/i.test(c) || a === 'religion') return 'religion';
  if (c === 'factQuestion' || a === 'answer') return 'factual';
  if (['venting', 'reactSad', 'encouragement'].includes(c)
    || a === 'support') return 'support';
  return 'casual';
}

// One line in, one line out. No splitting, no typo — those are
// delivery decisions (textureParts). opts: { profile, mode,
// category, act, rng, preserve, reaction = true }
export function applyHumanTexture(text, opts = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return raw;
  const tp = textureProfile(opts.profile);
  const mode = opts.mode ?? modeForCategory(opts.category, opts.act);
  const proper = mode === 'religion' || (mode === 'casual' && tp.proper);
  const casual = mode === 'casual' || mode === 'support';
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;

  const { text: guarded, restore } = protect(
    raw.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1'),
    opts.preserve ?? []);
  let out = guarded.replace(/\s+/g, ' ').trim();

  // A whole line in caps is shouting-essay; one caps word is a
  // reaction (WAIT) and stays.
  const letters = out.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 12
    && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8) {
    out = out.toLowerCase();
  }

  out = deEssay(out, { casual });
  out = contract(out, proper || mode === 'factual');
  if (mode === 'casual' && !proper) out = slangify(out, tp.slang);
  if (mode === 'factual') out = factualize(out);
  out = out.replace(/\s+—\s+/g, ', ').replace(/\s*;\s*/g, ', ');

  if (proper) {
    // Sentence case, period kept — slightly more proper, but the
    // contractions + de-essay above already killed the essay voice.
    // Source lines arrive slangy (dont / i), so restore the
    // apostrophes a proper typist would actually type.
    const apostrophize = {
      dont: "don't", cant: "can't", wont: "won't",
      shouldnt: "shouldn't", wouldnt: "wouldn't",
      couldnt: "couldn't", doesnt: "doesn't", didnt: "didn't",
      isnt: "isn't", arent: "aren't", wasnt: "wasn't",
      werent: "weren't", havent: "haven't", hasnt: "hasn't",
      hadnt: "hadn't", thats: "that's", whats: "what's",
      theres: "there's", heres: "here's", youre: "you're",
      theyre: "they're", im: "i'm", ive: "i've",
      youve: "you've", weve: "we've", youll: "you'll",
      youd: "you'd"
    };
    out = out.replace(/\b(dont|cant|wont|shouldnt|wouldnt|couldnt|doesnt|didnt|isnt|arent|wasnt|werent|havent|hasnt|hadnt|thats|whats|theres|heres|youre|theyre|im|ive|youve|weve|youll|youd)\b/gi,
      (m) => apostrophize[m.toLowerCase()] ?? m)
      .replace(/\bi\b/g, 'I');
    out = out.replace(/(^|[.!?]\s+)([a-z])/g,
      (m, pre, ch) => pre + ch.toUpperCase());
    if (mode === 'religion' && /[a-z0-9]$/i.test(out)
      && out.split(' ').length >= 4) out += '.';
  } else {
    out = lowerSentenceStarts(out, { keepNameStart: mode === 'factual' });
    out = out.replace(/\bI\b/g, 'i');
    // No trailing period in chat; ? and ! are real punctuation.
    out = out.replace(/(?<!\.)\.$/, '');
  }
  out = out
    .replace(/!{2,}/g, '!')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.?!])/g, '$1')
    .replace(/^[,.\s]+/, '')
    .trim();

  // Reaction before the answer, sometimes — how people actually
  // reply. Casual only, never support/religion/factual, never
  // stacked on a line that already opens with one.
  if (mode === 'casual' && !proper && opts.reaction !== false
    && out.split(' ').length >= 4 && !ALREADY_REACTION.test(out)
    && !out.startsWith('\uE000')) {
    const pool = REACTIONS[opts.act] ?? REACTIONS.statement;
    if (rng() < 0.22) {
      const r = pool[Math.floor(rng() * pool.length) % pool.length];
      out = `${r}, ${out.charAt(0).toLowerCase()}${out.slice(1)}`;
    }
  }
  return restore(out).trim() || raw;
}

// Delivery shape: texture each part, split long thoughts into
// uneven parts the way a person double-texts, and very rarely
// typo a word and self-correct it in the next part. Factual and
// religion never split (clean answer / verse integrity), support
// splits gently and never typos. Cap 3 parts.
export function textureParts(parts, opts = {}) {
  const list = (Array.isArray(parts) ? parts : [parts])
    .map((p) => String(p ?? '').trim()).filter(Boolean);
  if (!list.length) return list;
  const mode = opts.mode ?? modeForCategory(opts.category, opts.act);
  const tp = textureProfile(opts.profile);
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const textured = list.map((part, i) => applyHumanTexture(part, {
    ...opts, mode, rng,
    reaction: i === 0 ? opts.reaction : false
  }));
  if (mode === 'factual' || mode === 'religion'
    || opts.allowSplit === false) return textured;

  const splitChance = opts.splitChance
    ?? (mode === 'support' ? 0.35 : tp.proper ? 0.3 : 0.5);
  const out = [];
  for (const part of textured) {
    if (out.length >= 2 || part.split(' ').length < 6
      || rng() >= splitChance) {
      out.push(part);
      continue;
    }
    // Prefer a sentence boundary; fall back to a clause boundary
    // on long single sentences. Both sides must carry weight.
    let split = null;
    const sentences = part.split(/(?<=[.!?])\s+/);
    if (sentences.length > 1) {
      const head = sentences[0].replace(/[.!?]+$/, '');
      const tail = sentences.slice(1).join(' ');
      if (head.split(' ').length >= 2 && tail.split(' ').length >= 2) {
        split = [head, tail];
      }
    }
    if (!split && part.split(' ').length >= 10) {
      const m = part.match(/^(.{20,}?),\s+(but|and|so)\s+(.+)$/i);
      if (m && m[3].split(' ').length >= 3) {
        split = [m[1], `${m[2].toLowerCase()} ${m[3]}`];
      }
    }
    if (split) out.push(...split);
    else out.push(part);
  }

  // Rare typo + self-correct. Casual only, one word, correction
  // as its own part exactly like a person fixing it after send.
  const typoChance = opts.typoChance ?? 0.03;
  if (mode === 'casual' && !tp.proper && out.length < 3
    && rng() < typoChance) {
    const idx = out.findIndex((p) => /[a-z]{5,9}\b/.test(p)
      && !p.startsWith('*'));
    if (idx >= 0) {
      const words = out[idx].split(' ');
      // Longest plain word, never a contraction form (thats,
      // shouldnt) — a typo there reads as slang, not a typo.
      const plain = words
        .map((w, i) => [w, i])
        .filter(([w]) => /^[a-z]{5,9}$/.test(w)
          && !/(?:snt|dont|cant|wont|thats|whats|youre|theyre|theres)$/
            .test(w))
        .sort((a, b) => b[0].length - a[0].length);
      const wi = plain[0]?.[1] ?? -1;
      if (wi >= 0) {
        const w = words[wi];
        const at = 1 + Math.floor(rng() * (w.length - 3));
        const typo = w.slice(0, at) + w[at + 1] + w[at]
          + w.slice(at + 2);
        if (typo !== w) {
          words[wi] = typo;
          out[idx] = words.join(' ');
          out.push(`*${w}`);
        }
      }
    }
  }
  return out.slice(0, 3).filter(Boolean);
}
