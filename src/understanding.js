// Understanding layer — pure JS, no I/O, no AI, no imports.
//
// Structured comprehension of one message against thread history:
// entity extraction, simple relation extraction, coreference
// resolution, negation & scope, quantifiers, and temporal
// reasoning. This complements reference.js (thread entity tracking
// for the live chat path); here history is a plain array of prior
// turns (strings, or { text, speaker } objects) and the result is
// a single JSON-safe analysis object an integrator can reason over
// without re-parsing the sentence.
//
// API:
//   analyzeUnderstanding(text, history = [], options = {})
//     options: { now }  // ms | Date | ISO string, for temporal
//                       // resolution (defaults to Date.now())
//             { speaker } // who said `text`, for i/me
//     -> { text, normalized, tokens, entities, people,
//          properNouns, numbers, dates, times, money, urls,
//          relations, references, resolvedText, unresolved,
//          negation, quantifiers, temporal }
//   resolveReferences(text, history = [], options = {})
//     -> { text, resolvedText, references, unresolved }
//        references: [{ pronoun, antecedent, type, confidence,
//                       span, turn }]  (turn = history index of the
//                       antecedent's last mention, -1 = same turn)
//
// Everything is heuristic and conservative: unknown pronouns stay
// unresolved rather than guessed, dummy "it" ("worth it", "it's
// raining") and complementizer "that" ("i think that…") are never
// treated as references, and double negation cancels ("i don't
// not like it" is, reluctantly, a like).

// ----------------------------------------------------------------
// Small helpers
// ----------------------------------------------------------------

const str = (s) => String(s ?? '');
const lower = (s) => str(s).toLowerCase();
const norm = (s) => lower(s).replace(/['’]/g, '')
  .replace(/[^a-z0-9@ ]/g, ' ').replace(/\s+/g, ' ').trim();
const clamp01 = (n) => Math.min(1, Math.max(0, n));
const round2 = (n) => Math.round(n * 100) / 100;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Word/number tokens with spans. Contractions stay one token
// ("don't", "it's") because negation and pronoun logic key off them.
function tokenize(text) {
  const tokens = [];
  for (const m of str(text).matchAll(
    /[A-Za-z]+(?:['’][A-Za-z]+)?|\d+(?:,\d{3})*(?:\.\d+)?/g)) {
    tokens.push({
      text: m[0], lower: lower(m[0]).replace(/’/g, "'"),
      start: m.index, end: m.index + m[0].length
    });
  }
  return tokens;
}

const FUNCTION = new Set(('the a an and or but if so then than that this '
  + 'these those it its i you u he she they we me him her them us my your '
  + 'ur his hers their our is are was were be been being am do does did '
  + 'done have has had can could will would should may might must shall '
  + 'what why how when where who which whose whom not no yes yeah nah ok '
  + 'okay just really very too also even still already yet ever never '
  + 'always about with without for from into onto over under after '
  + 'before there here now today tomorrow yesterday tonight of to in on '
  + 'at by as one ones thing things stuff way lot bit kind sort').split(' '));

const VERBS = new Set(('buy bought get got getting want wanna need needs '
  + 'think thinks thought say said says tell told talk talking speak '
  + 'go going gone come came see saw look looking watch watching play '
  + 'playing played win won lose lost make made take took give gave '
  + 'given keep kept put set try tried use using used work works like '
  + 'likes liked love loves loved hate hates hated prefer prefers know '
  + 'knew feel feels felt worth cost costs sell sold pick picked choose '
  + 'chose run runs ran hit hits beat beats drop dropped start started '
  + 'stop stopped finish finished happen happened mean means meant help '
  + 'helps ask asked answer answered call called text texted meet met '
  + 'hang hanging chill chilling sleep slept eat ate drive drives drove '
  + 'own owns owned live lives lived is are was were be been am do does '
  + 'did have has had sent send sends handed pass passed show showed '
  + 'paid pay pays offered lent lend').split(' '));

const ADJECTIVES = new Set(('new old other another same first second '
  + 'third last next big small good bad better best worse worst cheap '
  + 'expensive fast slow clean dirty red blue black white green purple '
  + 'pink yellow orange brown gray grey real fake whole full older '
  + 'younger little great').split(' '));

const TEMPORAL_WORDS = new Set(('yesterday tomorrow today tonight '
  + 'morning afternoon evening night week month year day days weeks '
  + 'monday tuesday wednesday thursday friday saturday sunday').split(' '));

// Person role nouns -> gender when the noun itself carries one.
const ROLE_GENDER = {
  brother: 'male', dad: 'male', father: 'male', guy: 'male', boy: 'male',
  man: 'male', dude: 'male', husband: 'male', boyfriend: 'male',
  son: 'male', uncle: 'male', grandpa: 'male', grandfather: 'male',
  king: 'male', prince: 'male', actor: 'male',
  sister: 'female', mom: 'female', mother: 'female', girl: 'female',
  woman: 'female', lady: 'female', wife: 'female', girlfriend: 'female',
  daughter: 'female', aunt: 'female', grandma: 'female',
  grandmother: 'female', queen: 'female', princess: 'female',
  actress: 'female'
};
const ROLE_NOUNS = new Set([...Object.keys(ROLE_GENDER),
  'friend', 'cousin', 'teacher', 'coach', 'kid', 'boss', 'neighbor',
  'neighbour', 'roommate', 'teammate', 'player', 'singer', 'rapper',
  'artist', 'person', 'people', 'guy', 'guys', 'boys', 'girls', 'men',
  'women', 'kids', 'friends', 'teammates', 'players', 'everyone',
  'everybody', 'someone', 'somebody', 'anyone', 'anybody']);

const MALE_NAMES = new Set(('marcus james john michael david chris '
  + 'daniel matthew andrew joshua ryan kevin brian justin adam noah '
  + 'liam ethan mason lucas logan drake kendrick maxim omar ahmed '
  + 'yusuf ali hassan ibrahim mohammed muhammad carlos jose juan pedro '
  + 'ivan dmitri kenji hiroshi raj arjun wei chen luke mark paul peter '
  + 'thomas george henry jack leo sam ben tom max leo').split(' '));
const FEMALE_NAMES = new Set(('sarah emma olivia sophia ava mia '
  + 'isabella charlotte amelia harper evelyn abigail ella grace chloe '
  + 'lily aisha fatima maryam layla noor hana zainab leen raghad '
  + 'maria ana lucia sofia valentina yuki sakura priya ananya mei '
  + 'anna julia laura emily jessica ashley amanda jennifer lisa karen '
  + 'nancy betty helen sandra donna carol ruth sharon michelle').split(' '));
// Names that are people but carry no reliable gender.
const AMBIGUOUS_NAMES = new Set(('alex jordan taylor casey riley jamie '
  + 'avery quinn skyler robin sam charlie jesse austin dakota').split(' '));

const THING_NOUNS = new Set(('pc computer laptop gpu cpu monitor '
  + 'keyboard mouse headset headphones phone iphone android ps5 ps4 '
  + 'xbox switch console controller car bike shoes jordans sneakers '
  + 'watch camera tv game song album movie show anime book pizza '
  + 'burger ramen homework exam job school server bot account channel '
  + 'video clip pic photo setup build gift present money cash ticket '
  + 'house apartment room door key bag jacket hat dress shirt').split(' '));

const singular = (w) => {
  if (w === 'men') return 'man';
  if (w === 'women') return 'woman';
  if (w === 'people') return 'person';
  if (/ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
  return w;
};
const isPluralWord = (w) => ['men', 'women', 'people', 'guys', 'boys',
  'girls', 'kids'].includes(w)
  || (/s$/.test(w) && !/ss$/.test(w) && singular(w) !== w);

// ----------------------------------------------------------------
// Entity extraction
// ----------------------------------------------------------------

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80,
  ninety: 90
};
const ORDINALS = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
  seventh: 7, eighth: 8, ninth: 9, tenth: 10
};
const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11,
  december: 12, jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7,
  aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12
};

// Parse a run of number words starting at token i ("twenty three",
// "one hundred", "three thousand"). Returns { value, length } | null.
function parseNumberWords(tokens, i) {
  let value = 0;
  let current = 0;
  let length = 0;
  let saw = false;
  for (let j = i; j < tokens.length; j++) {
    const w = tokens[j].lower;
    if (w in NUMBER_WORDS) { current += NUMBER_WORDS[w]; saw = true; }
    else if (w === 'hundred' && saw) current = Math.max(1, current) * 100;
    else if (w === 'thousand' && saw) {
      value += Math.max(1, current) * 1000; current = 0;
    } else if (w === 'million' && saw) {
      value += Math.max(1, current) * 1_000_000; current = 0;
    } else if (w === 'and' && saw
      && tokens[j + 1] && tokens[j + 1].lower in NUMBER_WORDS) {
      // "one hundred and five" — consume and continue.
    } else break;
    length++;
  }
  return saw ? { value: value + current, length } : null;
}

const SENTENCE_STARTERS = new Set(('the a an this that it i you he she '
  + 'they we what why how when where who which yeah nah bro wait look '
  + 'honestly yesterday tomorrow today tonight then so but and if '
  + 'okay ok well now just really').split(' '));

// Extract entities from one message, in mention order. Each:
// { text, normalized, type, span:{start,end}, value?, currency?,
//   gender?, plural?, proper? }
// type: person | proper | thing | mention | number | date | time |
//       money | url.  Spans claimed by a stronger type (url, money,
// date) are not re-reported as bare numbers inside them.
export function extractEntities(text) {
  const raw = str(text);
  const tokens = tokenize(raw);
  const entities = [];
  const occupied = [];
  const overlaps = (start, end) => occupied.some(
    ([s, e]) => start < e && end > s);
  const claim = (start, end) => occupied.push([start, end]);
  const push = (entity) => {
    if (overlaps(entity.span.start, entity.span.end)) return null;
    claim(entity.span.start, entity.span.end);
    entity.normalized = norm(entity.text);
    entities.push(entity);
    return entity;
  };
  const spanOf = (m) => ({ start: m.index, end: m.index + m[0].length });

  // URLs (incl. bare discord.gg/... invites).
  for (const m of raw.matchAll(
    /\b(?:https?:\/\/|www\.)[^\s<>()[\]]+|\bdiscord\.gg\/[A-Za-z0-9-]+/gi)) {
    const trimmed = m[0].replace(/[.,!?;:'")]+$/, '');
    push({ text: trimmed, type: 'url', value: trimmed,
      span: { start: m.index, end: m.index + trimmed.length } });
  }

  // Discord mentions: <@123> / <@!123> people, <#123> channels.
  for (const m of raw.matchAll(/<@!?(\d+)>/g)) {
    push({ text: m[0], type: 'person', mention: true, value: m[1],
      span: spanOf(m) });
  }
  for (const m of raw.matchAll(/<#(\d+)>/g)) {
    push({ text: m[0], type: 'mention', channel: true, value: m[1],
      span: spanOf(m) });
  }
  // @name mentions (not the @ inside an email-ish token).
  for (const m of raw.matchAll(/(?<![A-Za-z0-9_.])@([A-Za-z0-9_.]{2,32})/g)) {
    push({ text: `@${m[1]}`, type: 'person', mention: true,
      value: m[1], span: spanOf(m) });
  }

  // Money: $1,200.50 / $50k / €50 / £10 / 50 dollars / fifty bucks.
  const CURRENCY = { $: 'USD', '€': 'EUR', '£': 'GBP' };
  for (const m of raw.matchAll(
    /([$€£])\s?(\d+(?:,\d{3})*(?:\.\d+)?)\s?(k|m)?\b/gi)) {
    const mult = m[3]?.toLowerCase() === 'k' ? 1000
      : m[3]?.toLowerCase() === 'm' ? 1_000_000 : 1;
    push({ text: m[0].trim(), type: 'money',
      value: parseFloat(m[2].replace(/,/g, '')) * mult,
      currency: CURRENCY[m[1]], span: spanOf(m) });
  }
  for (const m of raw.matchAll(
    /\b(\d+(?:,\d{3})*(?:\.\d+)?)\s?(dollars?|bucks?|euros?|pounds?|usd|eur|gbp)\b/gi)) {
    const unit = lower(m[2]);
    const currency = /euro|eur/.test(unit) ? 'EUR'
      : /pound|gbp/.test(unit) ? 'GBP' : 'USD';
    push({ text: m[0], type: 'money',
      value: parseFloat(m[1].replace(/,/g, '')), currency,
      span: spanOf(m) });
  }
  for (let i = 0; i < tokens.length; i++) {
    const parsed = parseNumberWords(tokens, i);
    if (!parsed) continue;
    const unit = tokens[i + parsed.length]?.lower;
    if (!['dollar', 'dollars', 'buck', 'bucks', 'euro', 'euros',
      'pound', 'pounds'].includes(unit)) continue;
    const start = tokens[i].start;
    const end = tokens[i + parsed.length].end;
    const currency = /euro/.test(unit) ? 'EUR'
      : /pound/.test(unit) ? 'GBP' : 'USD';
    if (push({ text: raw.slice(start, end), type: 'money',
      value: parsed.value, currency, span: { start, end } })) {
      i += parsed.length;
    }
  }

  // Explicit calendar dates.
  for (const m of raw.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    const [, y, mo, d] = m.map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    push({ text: m[0], type: 'date',
      value: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      span: spanOf(m) });
  }
  for (const m of raw.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g)) {
    let [, mo, d, y] = m.map(Number);
    if (mo > 12 && d <= 12) [mo, d] = [d, mo]; // tolerate DD/MM/YYYY
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    if (y < 100) y += 2000;
    push({ text: m[0], type: 'date',
      value: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      span: spanOf(m) });
  }
  const monthAlt = Object.keys(MONTHS).join('|');
  for (const m of raw.matchAll(new RegExp(
    `\\b(${monthAlt})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?`
    + `(?:,?\\s+(\\d{4}))?\\b`, 'gi'))) {
    const mo = MONTHS[lower(m[1])];
    const d = Number(m[2]);
    if (d < 1 || d > 31) continue;
    push({ text: m[0], type: 'date',
      value: { month: mo, day: d, year: m[3] ? Number(m[3]) : null },
      span: spanOf(m) });
  }
  for (const m of raw.matchAll(new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthAlt})\\b`
    + `(?:,?\\s+(\\d{4}))?`, 'gi'))) {
    const d = Number(m[1]);
    if (d < 1 || d > 31) continue;
    push({ text: m[0], type: 'date',
      value: { month: MONTHS[lower(m[2])], day: d,
        year: m[3] ? Number(m[3]) : null },
      span: spanOf(m) });
  }

  // Times: 3:52 AM / 15:30 / 3pm / noon / midnight.
  for (const m of raw.matchAll(
    /\b(\d{1,2}):(\d{2})\s?(am|pm)?\b/gi)) {
    let h = Number(m[1]);
    const min = Number(m[2]);
    if (min > 59 || h > 23) continue;
    const ap = m[3]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    const timeText = m[0].trimEnd();
    push({ text: timeText, type: 'time',
      value: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
      span: { start: m.index, end: m.index + timeText.length } });
  }
  for (const m of raw.matchAll(/\b(\d{1,2})\s?(am|pm)\b/gi)) {
    let h = Number(m[1]);
    if (h < 1 || h > 12) continue;
    if (lower(m[2]) === 'pm' && h < 12) h += 12;
    if (lower(m[2]) === 'am' && h === 12) h = 0;
    push({ text: m[0], type: 'time',
      value: `${String(h).padStart(2, '0')}:00`, span: spanOf(m) });
  }
  for (const m of raw.matchAll(/\b(noon|midnight)\b/gi)) {
    push({ text: m[0], type: 'time',
      value: lower(m[1]) === 'noon' ? '12:00' : '00:00',
      span: spanOf(m) });
  }

  // Numbers: digits (incl. %), number words, ordinals before a noun.
  // Bare "one" is a pronoun, not a number, unless it counts a noun.
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (overlaps(tok.start, tok.end)) continue;
    if (/^\d/.test(tok.text)) {
      const pct = raw[tok.end] === '%'
        || tokens[i + 1]?.lower === 'percent';
      const end = raw[tok.end] === '%' ? tok.end + 1
        : pct ? tokens[i + 1].end : tok.end;
      push({ text: raw.slice(tok.start, end), type: 'number',
        value: parseFloat(tok.text.replace(/,/g, '')),
        ...(pct ? { unit: '%' } : {}),
        span: { start: tok.start, end } });
      continue;
    }
    if (tok.lower in ORDINALS) {
      const next = tokens[i + 1];
      if (next && !FUNCTION.has(next.lower) && !VERBS.has(next.lower)) {
        push({ text: tok.text, type: 'number', ordinal: true,
          value: ORDINALS[tok.lower],
          span: { start: tok.start, end: tok.end } });
      }
      continue;
    }
    const parsed = parseNumberWords(tokens, i);
    if (parsed) {
      const next = tokens[i + parsed.length];
      const countsNoun = next && !FUNCTION.has(next.lower)
        && !VERBS.has(next.lower) && !TEMPORAL_WORDS.has(next.lower);
      const standalone = parsed.value !== 1 || parsed.length > 1;
      // "in three days" / "three days ago" still count as numbers.
      const temporalCount = next && TEMPORAL_WORDS.has(next.lower);
      if (countsNoun || temporalCount || standalone) {
        const end = tokens[i + parsed.length - 1].end;
        if (push({ text: raw.slice(tok.start, end), type: 'number',
          value: parsed.value, span: { start: tok.start, end } })) {
          i += parsed.length - 1;
        }
      }
    }
  }

  // Proper nouns: capitalized sequences + acronyms. A lone
  // sentence-initial capital only counts with evidence (known
  // name, multiword, or a person-verb right after it), so "Pizza
  // is great" does not invent a person named Pizza.
  const personVerbAfter = /^\s+(said|says|told|thinks|thought|wants|asked|gave|likes|loves|hates)\b/;
  for (const m of raw.matchAll(
    /\b(?:Mr|Mrs|Miss|Ms|Dr)\.?\s+[A-Z][a-z]+|\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b|\b[A-Z]{2,}\b/g)) {
    const name = m[0];
    const first = lower(name.split(/\s+/)[0].replace(/\.$/, ''));
    if (first === 'i' || MONTHS[first]) continue;
    if (TEMPORAL_WORDS.has(first)) continue;
    const before = raw.slice(0, m.index).trimEnd();
    const sentenceInitial = before === ''
      || /[.!?]["')\]]?$/.test(before);
    const words = name.split(/\s+/);
    const titled = /^(Mr|Mrs|Miss|Ms|Dr)\.?$/.test(words[0]);
    const knownName = MALE_NAMES.has(first) || FEMALE_NAMES.has(first)
      || AMBIGUOUS_NAMES.has(first);
    if (sentenceInitial && words.length === 1 && !titled
      && !knownName
      && !personVerbAfter.test(raw.slice(m.index + name.length))) {
      continue;
    }
    if (SENTENCE_STARTERS.has(first) && words.length === 1) continue;
    const gender = titled
      ? (words[0].startsWith('Mr') && !words[0].startsWith('Mrs')
        ? 'male' : words[0] === 'Dr' || words[0] === 'Dr.' ? null
          : 'female')
      : MALE_NAMES.has(first) ? 'male'
        : FEMALE_NAMES.has(first) ? 'female' : null;
    const isPerson = titled || knownName;
    push({ text: name, type: isPerson ? 'person' : 'proper',
      proper: true, ...(gender ? { gender } : {}),
      span: spanOf(m) });
  }

  // Noun phrases: determiner + up to 3 content words. Head noun
  // decides person/thing/plural ("my brother", "the boys",
  // "a red car"). Possessive determiners keep the owner in the
  // label for people ("my brother") but not things ("her book"
  // -> "book"; the owner is a separate pronoun reference).
  const DETERMINERS = new Set(['the', 'a', 'an', 'my', 'your', 'ur',
    'his', 'her', 'their', 'our', 'this', 'that', 'these', 'those',
    'some', 'any', 'each', 'every']);
  for (let i = 0; i < tokens.length; i++) {
    const det = tokens[i].lower;
    if (!DETERMINERS.has(det) || overlaps(tokens[i].start, tokens[i].end)) {
      continue;
    }
    const phrase = [];
    for (let j = i + 1; j < Math.min(i + 4, tokens.length); j++) {
      const w = tokens[j].lower;
      if (FUNCTION.has(w) || VERBS.has(w) || TEMPORAL_WORDS.has(w)
        || overlaps(tokens[j].start, tokens[j].end)) break;
      phrase.push(tokens[j]);
      if (!ADJECTIVES.has(w)) break; // head noun reached
    }
    if (!phrase.length) continue;
    const head = phrase[phrase.length - 1].lower;
    if (ADJECTIVES.has(head) || head.length < 2) continue;
    const headSingular = singular(head);
    const isPerson = ROLE_NOUNS.has(head) || ROLE_NOUNS.has(headSingular);
    const plural = isPluralWord(head)
      || ['these', 'those'].includes(det);
    const label = isPerson && ['my', 'your', 'ur', 'his', 'her',
      'their', 'our'].includes(det)
      ? `${det} ${phrase.map((t) => t.lower).join(' ')}`
      : phrase.map((t) => t.lower).join(' ');
    const start = isPerson && label.startsWith(det)
      ? tokens[i].start : phrase[0].start;
    const end = phrase[phrase.length - 1].end;
    if (push({ text: label, type: isPerson ? 'person' : 'thing',
      plural, ...(ROLE_GENDER[headSingular]
        ? { gender: ROLE_GENDER[headSingular] } : {}),
      span: { start, end } })) {
      i += phrase.length;
    }
  }

  // Bare known thing-nouns and bare objects of stance verbs
  // ("car is fast", "likes pizza") so pronouns have antecedents.
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i].lower;
    if (overlaps(tokens[i].start, tokens[i].end)) continue;
    const stanceObject = i > 0 && ['like', 'likes', 'love', 'loves',
      'hate', 'hates', 'prefer', 'prefers'].includes(tokens[i - 1].lower);
    if ((THING_NOUNS.has(w) || THING_NOUNS.has(singular(w))
      || stanceObject)
      && !FUNCTION.has(w) && !VERBS.has(w) && !TEMPORAL_WORDS.has(w)) {
      push({ text: w, type: 'thing', plural: isPluralWord(w),
        span: { start: tokens[i].start, end: tokens[i].end } });
    }
  }

  return entities.sort((a, b) => a.span.start - b.span.start);
}

// ----------------------------------------------------------------
// Negation & scope
// ----------------------------------------------------------------

const NT_CONTRACTIONS = new Set(("don't doesnt doesn't didn't wont "
  + "won't cant can't couldn't shouldn't wouldn't isn't aren't wasn't "
  + "weren't hasn't haven't hadn't ain't aint").split(' '));
const NEGATIVE_WORDS = new Set(['not', 'never', 'none', 'nobody',
  'nothing', 'nowhere', 'neither', 'nor']);
const VERB_LEMMA = {
  likes: 'like', liked: 'like', loves: 'love', loved: 'love',
  hates: 'hate', hated: 'hate', prefers: 'prefer', wants: 'want',
  needs: 'need', owns: 'own', gave: 'give', gives: 'give',
  giving: 'give', sent: 'send', sends: 'send', is: 'be', are: 'be',
  was: 'be', were: 'be', am: 'be', has: 'have', had: 'have',
  does: 'do', did: 'do', goes: 'go', went: 'go', came: 'come',
  drives: 'drive', drove: 'drive', lives: 'live', thinks: 'think',
  got: 'get', left: 'leave', calls: 'call',
  said: 'say', says: 'say'
};
const lemma = (w) => VERB_LEMMA[w] ?? w;
const isVerbish = (w) => VERBS.has(w) || w in VERB_LEMMA
  || VERBS.has(singular(w)) || /(ed|ing)$/.test(w);

// Split into clauses on sentence/clause punctuation and " but ",
// keeping spans so scopes and relations stay clause-local. Two
// negations in different clauses are not a double negation.
function clausesOf(text) {
  const raw = str(text);
  const clauses = [];
  let start = 0;
  const boundary = /[,;.!?\n]|\s+but\s+/gi;
  let m;
  while ((m = boundary.exec(raw)) !== null) {
    clauses.push({ text: raw.slice(start, m.index), start,
      end: m.index });
    start = m.index + m[0].length;
  }
  clauses.push({ text: raw.slice(start), start, end: raw.length });
  return clauses.filter((c) => c.text.trim().length > 0);
}

// Negation analysis. `negated` is the *effective* polarity after
// cancellation: "i don't not like it" -> negated:false,
// doubleNegation:true. "not all of them" negates the quantifier,
// not the verb (quantifierNegation), so the clause is only
// partially negative. Negative concord ("ain't nobody") counts
// once, the way speakers mean it.
export function analyzeNegation(text) {
  const raw = str(text);
  const tokens = tokenize(raw);
  const markers = [];

  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i].lower;
    const next = tokens[i + 1]?.lower;
    let marker = null;
    if (w === 'no' && next === 'longer') {
      marker = { text: 'no longer', kind: 'no-longer', length: 2,
        formerly: true };
    } else if (w === 'not' && next === 'anymore') {
      marker = { text: 'not anymore', kind: 'no-longer', length: 2,
        formerly: true };
    } else if (NT_CONTRACTIONS.has(w)) {
      marker = { text: w, kind: 'contraction', length: 1 };
    } else if (NEGATIVE_WORDS.has(w)) {
      // "not only … but also" and "no doubt" are not negations.
      if (w === 'not' && next === 'only') continue;
      marker = { text: w, kind: w === 'never' ? 'never' : 'word',
        length: 1 };
    } else if (w === 'no') {
      if (next === 'doubt') continue;
      // "no" negates as a determiner ("no cars") or standalone
      // answer; "no longer" was handled above.
      marker = { text: 'no', kind: 'no', length: 1 };
    } else if (w === 'without') {
      marker = { text: 'without', kind: 'without', length: 1 };
    } else if (w === 'hardly' || w === 'barely') {
      marker = { text: w, kind: 'near-negation', length: 1 };
    }
    if (!marker) continue;

    const start = tokens[i].start;
    const end = tokens[i + marker.length - 1].end;
    // Scope: from the marker to the end of its clause.
    const clause = clausesOf(raw).find(
      (c) => start >= c.start && start < Math.max(c.end, c.start + 1))
      ?? { start: 0, end: raw.length };
    const scopeEnd = clause.end;
    // The verb/target the marker scopes over: first verbish token
    // after it (skipping adverbs/quantifiers), or the quantifier
    // itself for "not all/every…".
    let negatedVerb = null;
    let target = null;
    let quantifierNegation = false;
    const after = tokens.slice(i + marker.length)
      .filter((t) => t.start < scopeEnd);
    if (after[0] && ['all', 'every', 'each', 'any', 'some']
      .includes(after[0].lower)) {
      quantifierNegation = true;
      target = after[0].lower;
    }
    for (const t of after.slice(0, 6)) {
      if (isVerbish(t.lower)) { negatedVerb = lemma(t.lower); break; }
    }
    if (!negatedVerb && marker.kind === 'contraction') {
      // "don't" with no following verb found: the aux itself.
      negatedVerb = null;
    }
    if (!target && after[0] && !isVerbish(after[0].lower)
      && !NEGATIVE_WORDS.has(after[0].lower)
      && !NT_CONTRACTIONS.has(after[0].lower)) {
      target = after[0].lower;
    }
    // Copula before the marker: "he is not happy" negates "be".
    if (!negatedVerb) {
      const before = tokens.slice(Math.max(0, i - 2), i)
        .map((t) => t.lower);
      const copula = before.find((b) => ['is', 'are', 'was', 'were',
        'am'].includes(b));
      if (copula) negatedVerb = 'be';
    }

    markers.push({
      text: marker.text, kind: marker.kind,
      span: { start, end },
      scope: { start, end: scopeEnd,
        text: raw.slice(start, scopeEnd).trim() },
      negatedVerb, target, quantifierNegation,
      ...(marker.formerly ? { formerly: true } : {}),
      clauseStart: clause.start
    });
    i += marker.length - 1;
  }

  // Per-clause parity. Near-negations and "without" do not flip
  // polarity on their own; negative concord counts once.
  const byClause = new Map();
  for (const marker of markers) {
    if (!byClause.has(marker.clauseStart)) {
      byClause.set(marker.clauseStart, []);
    }
    byClause.get(marker.clauseStart).push(marker);
  }
  const clauses = [];
  let doubleNegation = false;
  let negativeConcord = false;
  for (const [clauseStart, clauseMarkers] of byClause) {
    const flipping = clauseMarkers.filter(
      (mk) => !['near-negation', 'without'].includes(mk.kind));
    let count = flipping.length;
    const hasAint = flipping.some(
      (mk) => mk.text === "ain't" || mk.text === 'aint');
    const hasNegativePronoun = flipping.some((mk) => ['nobody',
      'nothing', 'none', 'nowhere'].includes(mk.text));
    if (hasAint && hasNegativePronoun && count >= 2) {
      negativeConcord = true;
      count = 1;
    }
    const quantifierOnly = flipping.length > 0
      && flipping.every((mk) => mk.quantifierNegation);
    const isDouble = count >= 2 && count % 2 === 0;
    if (isDouble) doubleNegation = true;
    clauses.push({
      start: clauseStart,
      markers: clauseMarkers.map((mk) => mk.text),
      count,
      negated: count % 2 === 1 && !quantifierOnly,
      quantifierNegation: quantifierOnly,
      doubleNegation: isDouble,
      polarity: quantifierOnly ? 'partial'
        : count % 2 === 1 ? 'negative'
          : count > 0 ? 'positive' : 'neutral'
    });
  }

  const negated = clauses.some((c) => c.negated);
  const partial = clauses.some((c) => c.quantifierNegation);
  const polarity = negated && clauses.some(
    (c) => c.polarity === 'positive') ? 'mixed'
    : negated ? 'negative'
      : partial ? 'partial'
        : markers.length ? 'positive' : 'neutral';

  return {
    negated,
    polarity,
    count: markers.length,
    markers: markers.map(({ clauseStart, ...rest }) => rest),
    scopes: markers.map((mk) => mk.scope),
    negatedVerbs: [...new Set(
      markers.map((mk) => mk.negatedVerb).filter(Boolean))],
    doubleNegation,
    negativeConcord,
    quantifierNegation: partial,
    formerly: markers.some((mk) => mk.formerly),
    clauses
  };
}

// ----------------------------------------------------------------
// Quantifiers
// ----------------------------------------------------------------

const QUANTIFIERS = [
  // [phrase, kind, proportion estimate]
  ['not all', 'not-all', null], ['not every', 'not-all', null],
  ['not any', 'none', 0], ['a few', 'minority', 0.15],
  ['all', 'universal', 1], ['every', 'universal', 1],
  ['each', 'universal', 1], ['both', 'universal', 1],
  ['none', 'none', 0], ['neither', 'none', 0],
  ['most', 'majority', 0.75], ['many', 'majority', 0.65],
  ['several', 'minority', 0.3], ['some', 'existential', null],
  ['any', 'existential', null], ['either', 'existential', null],
  ['few', 'minority', 0.1], ['half', 'half', 0.5]
];

// Quantifier phrases with the noun phrase they scope over and
// their effective meaning under negation: "not all of them" is
// partial (some may, some may not), never "none of them".
// "all of them don't like it" is genuinely ambiguous between
// "none like it" and "not all like it" and is flagged as such.
export function analyzeQuantifiers(text) {
  const raw = str(text);
  const tokens = tokenize(raw);
  const out = [];
  const claimed = new Set();

  for (let i = 0; i < tokens.length; i++) {
    if (claimed.has(i)) continue;
    let hit = null;
    for (const [phrase, kind, proportion] of QUANTIFIERS) {
      const words = phrase.split(' ');
      if (words.every((w, k) => tokens[i + k]?.lower === w)) {
        hit = { phrase, kind, proportion, length: words.length };
        break;
      }
    }
    // "no" + noun is a zero quantifier ("no cars left").
    if (!hit && tokens[i].lower === 'no' && tokens[i + 1]
      && !FUNCTION.has(tokens[i + 1].lower)
      && tokens[i + 1].lower !== 'longer') {
      hit = { phrase: 'no', kind: 'none', proportion: 0, length: 1 };
    }
    if (!hit) continue;
    for (let k = 0; k < hit.length; k++) claimed.add(i + k);

    // Scope: "of them" / "of the boys" / following noun phrase.
    let j = i + hit.length;
    let scope = null;
    if (tokens[j]?.lower === 'of') {
      const rest = [];
      for (let k = j + 1; k < Math.min(j + 4, tokens.length); k++) {
        const w = tokens[k].lower;
        if (VERBS.has(w) || ['and', 'but'].includes(w)) break;
        rest.push(w);
        if (!['the', 'a', 'an', 'these', 'those'].includes(w)
          && !ADJECTIVES.has(w)) break;
      }
      if (rest.length) {
        scope = `of ${rest.join(' ')}`;
        j += 1 + rest.length;
      }
    } else if (tokens[j] && !FUNCTION.has(tokens[j].lower)
      && !VERBS.has(tokens[j].lower)) {
      const rest = [];
      for (let k = j; k < Math.min(j + 3, tokens.length); k++) {
        const w = tokens[k].lower;
        if (FUNCTION.has(w) || VERBS.has(w)) break;
        rest.push(w);
        if (!ADJECTIVES.has(w)) break;
      }
      if (rest.length) { scope = rest.join(' '); j += rest.length; }
    }

    const negated = hit.kind === 'not-all'
      || tokens[i - 1]?.lower === 'not';
    // "all/every … don't/never …" — scope ambiguity.
    const clauseTail = tokens.slice(j, j + 4).map((t) => t.lower);
    const ambiguousScope = hit.kind === 'universal'
      && clauseTail.some((w) => NT_CONTRACTIONS.has(w)
        || w === 'not' || w === 'never');

    const effective = hit.kind === 'not-all'
      ? 'some-not (partial: not universal, some may not)'
      : hit.kind === 'universal' ? 'all'
        : hit.kind === 'none' ? 'none'
          : hit.kind === 'majority' ? 'most'
            : hit.kind === 'minority' ? 'few'
              : hit.kind === 'half' ? 'half' : 'some';

    out.push({
      text: hit.phrase,
      quantifier: hit.phrase.replace(/^not /, ''),
      kind: hit.kind,
      proportion: hit.proportion,
      scope,
      negated,
      effective,
      ambiguousScope,
      span: { start: tokens[i].start,
        end: tokens[i + hit.length - 1].end }
    });
    i = Math.max(i, j - 1);
  }
  return out;
}

// ----------------------------------------------------------------
// Temporal reasoning
// ----------------------------------------------------------------

const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
  thursday: 4, friday: 5, saturday: 6 };
const UNIT_DAYS = { day: 1, week: 7, month: 30, year: 365 };
const UNIT_HOURS = { minute: 1 / 60, hour: 1, day: 24, week: 168 };

function parseNow(now) {
  if (now instanceof Date) return now;
  if (typeof now === 'number') return new Date(now);
  if (typeof now === 'string') {
    const d = new Date(now);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}
const isoDate = (date) => date.toISOString().slice(0, 10);

// Relative temporal expressions resolved to day/hour offsets from
// `now`, plus before/after ordering between events. Month/year
// offsets are approximate in days and say so; weekday offsets are
// exact ("last friday" from a Tuesday is -4).
export function analyzeTemporal(text, options = {}) {
  const raw = str(text);
  const now = parseNow(options.now);
  const expressions = [];
  const claimed = [];
  const overlaps = (s, e) => claimed.some(([a, b]) => s < b && e > a);
  const add = (m, fields) => {
    const start = m.index;
    const end = m.index + m[0].length;
    if (overlaps(start, end)) return;
    claimed.push([start, end]);
    const offsetDays = fields.offsetDays ?? null;
    expressions.push({
      text: m[0].toLowerCase(),
      span: { start, end },
      direction: offsetDays == null
        ? (fields.offsetHours > 0 ? 'future'
          : fields.offsetHours < 0 ? 'past' : 'present')
        : offsetDays > 0 ? 'future' : offsetDays < 0 ? 'past'
          : 'present',
      offsetDays,
      offsetHours: fields.offsetHours
        ?? (offsetDays == null ? null : offsetDays * 24),
      ...(offsetDays != null && Number.isInteger(offsetDays)
        ? { resolvedDate: isoDate(new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(),
            now.getUTCDate()) + offsetDays * 86_400_000)) }
        : {}),
      ...fields.extra
    });
  };

  const FIXED = [
    [/\bday after tomorrow\b/gi, 2], [/\bday before yesterday\b/gi, -2],
    [/\byesterday\b/gi, -1], [/\btomorrow\b/gi, 1],
    [/\btoday\b/gi, 0], [/\btonight\b/gi, 0],
    [/\blast night\b/gi, -1], [/\bthis morning\b/gi, 0],
    [/\bnext week\b/gi, 7], [/\blast week\b/gi, -7],
    [/\bnext month\b/gi, 30], [/\blast month\b/gi, -30],
    [/\bnext year\b/gi, 365], [/\blast year\b/gi, -365],
    [/\bthis week\b/gi, 0], [/\bthis weekend\b/gi, null]
  ];
  for (const [re, offset] of FIXED) {
    for (const m of raw.matchAll(re)) {
      if (offset == null) {
        // This weekend: days until Saturday (0 if already there).
        const dow = now.getUTCDay();
        const untilSat = (6 - dow + 7) % 7;
        add(m, { offsetDays: untilSat,
          extra: { approximate: dow === 0 } });
      } else {
        add(m, { offsetDays: offset,
          extra: Math.abs(offset) >= 30 ? { approximate: true } : {} });
      }
    }
  }

  // "in 3 days" / "in a week" / "3 days ago" / "two hours ago".
  const amount = (s) => {
    const t = lower(s).trim();
    if (t === 'a' || t === 'an') return 1;
    if (/^\d+$/.test(t)) return Number(t);
    const parsed = parseNumberWords(tokenize(t), 0);
    return parsed ? parsed.value : null;
  };
  const numAlt = '\\d+|a|an|one|two|three|four|five|six|seven|eight'
    + '|nine|ten|eleven|twelve|twenty|thirty';
  for (const m of raw.matchAll(new RegExp(
    `\\bin\\s+(${numAlt})\\s+(minute|hour|day|week|month|year)s?\\b`,
    'gi'))) {
    const n = amount(m[1]);
    const unit = lower(m[2]);
    if (n == null) continue;
    if (UNIT_DAYS[unit] && unit !== 'day' || unit === 'day'
      || unit === 'week') {
      add(m, { offsetDays: n * (UNIT_DAYS[unit] ?? 1),
        extra: ['month', 'year'].includes(unit)
          ? { approximate: true } : {} });
    } else {
      add(m, { offsetHours: n * UNIT_HOURS[unit] });
    }
  }
  for (const m of raw.matchAll(new RegExp(
    `\\b(${numAlt})\\s+(minute|hour|day|week|month|year)s?\\s+ago\\b`,
    'gi'))) {
    const n = amount(m[1]);
    const unit = lower(m[2]);
    if (n == null) continue;
    if (['day', 'week', 'month', 'year'].includes(unit)) {
      add(m, { offsetDays: -n * UNIT_DAYS[unit],
        extra: ['month', 'year'].includes(unit)
          ? { approximate: true } : {} });
    } else {
      add(m, { offsetHours: -n * UNIT_HOURS[unit] });
    }
  }

  // Weekdays: last/next/this <day>, and bare <day> (upcoming).
  const dow = now.getUTCDay();
  for (const m of raw.matchAll(
    /\b(last|next|this)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi)) {
    const target = WEEKDAYS[lower(m[2])];
    const kind = lower(m[1]);
    let offset;
    if (kind === 'last') {
      offset = -(((dow - target) + 7) % 7 || 7);
    } else if (kind === 'next') {
      offset = ((target - dow) + 7) % 7 || 7;
    } else {
      offset = ((target - dow) + 7) % 7;
    }
    add(m, { offsetDays: offset,
      extra: { weekday: lower(m[2]), weekdayKind: kind } });
  }
  for (const m of raw.matchAll(
    /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi)) {
    const target = WEEKDAYS[lower(m[1])];
    const offset = ((target - dow) + 7) % 7;
    add(m, { offsetDays: offset,
      extra: { weekday: lower(m[1]), weekdayKind: 'bare',
        ambiguous: true } });
  }

  expressions.sort((a, b) => a.span.start - b.span.start);

  // Before/after ordering: "dinner before the movie",
  // "he left before she arrived", "after school".
  const ordering = [];
  const cleanEvent = (s) => norm(s)
    .replace(/^(and|then|so|well)\s+/, '')
    .replace(/^(last|next|this)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|night|week)\s+/, '')
    .replace(/^(yesterday|tomorrow|today|tonight)\s+/, '')
    .replace(/\s+(yesterday|tomorrow|today|tonight)$/, '')
    .trim();
  for (const m of raw.matchAll(
    /([^,;.!?]+?)\s+\b(before|after)\b\s+([^,;.!?]+)/gi)) {
    const left = cleanEvent(m[1]);
    const right = cleanEvent(m[3]);
    if (!left || !right) continue;
    const relation = lower(m[2]);
    ordering.push({
      relation,
      earlier: relation === 'before' ? left : right,
      later: relation === 'before' ? right : left,
      subject: left,
      reference: right,
      text: m[0].trim()
    });
  }
  // "first X, then Y" sequence.
  const seq = raw.match(/\bfirst\b([^,;.!?]+)[,;]?\s+then\b([^,;.!?]+)/i);
  if (seq) {
    ordering.push({
      relation: 'before',
      earlier: cleanEvent(seq[1]),
      later: cleanEvent(seq[2]),
      subject: cleanEvent(seq[1]),
      reference: cleanEvent(seq[2]),
      text: seq[0].trim()
    });
  }

  // Coarse tense from auxiliaries / temporal direction.
  const tokens = tokenize(raw).map((t) => t.lower);
  const PAST_IRREGULAR = new Set(['left', 'gave', 'bought', 'sold',
    'took', 'went', 'came', 'saw', 'told', 'said', 'sent', 'got',
    'drove', 'ate', 'slept', 'won', 'lost', 'met', 'ran', 'knew']);
  const futureVerb = tokens.some((w) => ['will', "'ll", 'gonna']
    .includes(w));
  const pastVerb = tokens.some((w) => ['was', 'were', 'did', 'had']
    .includes(w) || /ed$/.test(w) || PAST_IRREGULAR.has(w));
  const tense = futureVerb && pastVerb ? 'mixed'
    : futureVerb ? 'future'
      : pastVerb ? 'past'
        : expressions.some((e) => e.direction === 'future')
          && expressions.some((e) => e.direction === 'past')
          ? 'mixed'
          : expressions.some((e) => e.direction === 'future')
            ? 'future'
            : expressions.some((e) => e.direction === 'past')
              ? 'past' : 'present';

  return { expressions, ordering, tense };
}

// ----------------------------------------------------------------
// Coreference resolution against thread history
// ----------------------------------------------------------------

function normalizeHistory(history) {
  const list = Array.isArray(history) ? history
    : Array.isArray(history?.messages) ? history.messages
      : Array.isArray(history?.recentLines) ? history.recentLines
        : Array.isArray(history?.context) ? history.context : [];
  return list.map((turn) => {
    if (typeof turn === 'string') return { text: turn, speaker: null };
    return {
      text: str(turn?.text ?? turn?.content ?? turn?.message ?? ''),
      speaker: turn?.speaker ?? turn?.author ?? turn?.name ?? null
    };
  }).filter((turn) => turn.text.trim().length > 0);
}

const PRONOUN_GENDER = {
  he: 'male', him: 'male', his: 'male', himself: 'male',
  she: 'female', her: 'female', hers: 'female', herself: 'female'
};

// Pronoun occurrences worth resolving. Dummy "it", complementizer
// / relative / demonstrative "that", demonstrative "this", and
// numeric "one" are filtered out here, once.
function pronounOccurrences(text) {
  const raw = str(text);
  const tokens = tokenize(raw);
  const tokenAt = (index) => tokens.findIndex((t) => t.start === index);
  const out = [];
  for (const m of raw.matchAll(
    /\b(it|he|she|they|that|this|one|him|her|them|his|hers|theirs|its|himself|herself|themselves)('s|'re|'ve|'ll)?\b/gi)) {
    const pronoun = lower(m[1]);
    const start = m.index;
    const end = start + m[1].length;
    const ti = tokenAt(start);
    const prev = tokens[ti - 1]?.lower;
    const next = tokens[ti + 1]?.lower;
    const contraction = m[2] ? lower(m[2]) : null;

    if (pronoun === 'it') {
      // Dummy it: worth it, forget it, it's raining/late, make it.
      if (['worth', 'forget', 'damn', 'screw'].includes(prev)) continue;
      if (contraction === "'s" && ['raining', 'snowing', 'late',
        'early', 'cold', 'hot', 'fine', 'ok', 'okay', 'over', 'done',
        'whatever'].includes(next)) continue;
      if ((next === 'is' || next === 'was') && ['raining', 'snowing',
        'late', 'early', 'cold', 'hot', 'fine', 'ok', 'okay', 'over',
        'done'].includes(tokens[ti + 2]?.lower)) continue;
      if (prev === 'make' || prev === 'made') continue;
    }
    if ((pronoun === 'that' || pronoun === 'this') && next === 'one') {
      continue;
    }
    if (pronoun === 'that') {
      // Complementizer: think/know/say/so that…; relative clause;
      // demonstrative + noun ("that car", "that one" -> the one).
      if (['think', 'know', 'say', 'said', 'hope', 'feel', 'guess',
        'bet', 'so', 'now', 'fact'].includes(prev)) continue;
      if (next && !FUNCTION.has(next) && !VERBS.has(next)) continue;
      if (next && ['i', 'you', 'u', 'he', 'she', 'we', 'they', 'it']
        .includes(next)) continue;
    }
    if (pronoun === 'this') {
      if (next && !FUNCTION.has(next) && !VERBS.has(next)) continue;
    }
    if (pronoun === 'one') {
      // Referential one: the red one / that one / which one /
      // another one / one is…  Numeric one counts a noun or
      // heads "one of them" / "one day".
      if (next === 'of') continue;
      const referentialPrev = ['the', 'this', 'that', 'which',
        'another', 'other', 'same', 'new', 'old'].includes(prev)
        || ADJECTIVES.has(prev ?? '');
      const subjectOne = ['is', 'was'].includes(next);
      if (!referentialPrev && !subjectOne) continue;
      if (next && !FUNCTION.has(next) && !VERBS.has(next)
        && !subjectOne) continue;
    }

    // Possessive vs object: "her book" / "his car" / "its color".
    const possessive = pronoun === 'its'
      || ((pronoun === 'her' || pronoun === 'his')
        && next && !FUNCTION.has(next) && !VERBS.has(next)
        && !TEMPORAL_WORDS.has(next));
    const role = possessive ? 'possessive'
      : ['he', 'she', 'they'].includes(pronoun) ? 'subject'
        : ['him', 'her', 'them', 'hers', 'theirs', 'himself',
          'herself', 'themselves'].includes(pronoun) ? 'object'
          : next && isVerbish(next) ? 'subject' : 'object';

    out.push({ pronoun, start, end, contraction, possessive, role,
      gender: PRONOUN_GENDER[pronoun] ?? null });
  }
  return out;
}

// Antecedent pool entry from an extracted entity.
function poolEntry(entity, turn) {
  const person = entity.type === 'person';
  return {
    text: entity.text.replace(/^@/, ''),
    normalized: norm(entity.text.replace(/^@/, '')),
    type: entity.type,
    person,
    gender: entity.gender ?? null,
    plural: Boolean(entity.plural),
    proper: Boolean(entity.proper),
    mentions: 1,
    lastTurn: turn,
    subjectBoost: entity.span.start <= 2,
    span: entity.span
  };
}

function mergeIntoPool(pool, entry) {
  const existing = pool.find((e) => e.normalized === entry.normalized);
  if (!existing) { pool.push(entry); return entry; }
  existing.mentions++;
  existing.lastTurn = Math.max(existing.lastTurn, entry.lastTurn);
  existing.subjectBoost = existing.subjectBoost || entry.subjectBoost;
  if (!existing.gender && entry.gender) existing.gender = entry.gender;
  if (entry.person) existing.person = true;
  return existing;
}

// Score candidates for one pronoun. Gender and number are hard
// filters when known (he never resolves to a known woman, it
// never to a person); recency, repetition, and subject position
// rank the rest. A person already used for a differently-gendered
// pronoun in the same sentence is penalized, so "he gave it to
// her" lands on two different people even with unknown genders.
function pickAntecedent(occurrence, candidates, turn, usedPeople) {
  const { pronoun, gender } = occurrence;
  const scored = [];
  for (const candidate of candidates) {
    let score = 3 / (1 + Math.max(0, turn - candidate.lastTurn))
      + Math.min(1, candidate.mentions * 0.25)
      + (candidate.subjectBoost ? 0.4 : 0);
    if (gender) {
      if (!candidate.person || candidate.plural) continue;
      if (candidate.gender && candidate.gender !== gender) continue;
      score += candidate.gender === gender ? 2 : 0.5;
      const usedAs = usedPeople.get(candidate.normalized);
      if (usedAs && usedAs !== gender) score -= 3;
    } else if (['they', 'them', 'theirs', 'themselves']
      .includes(pronoun)) {
      if (candidate.plural) score += 2;
      else if (candidate.person) score -= 1; // singular they
      else continue;
    } else {
      // it / its / that / this / one: singular non-person.
      if (candidate.person) continue;
      if (candidate.plural) continue;
      score += candidate.type === 'thing' ? 1 : 0.3;
    }
    scored.push({ candidate, score });
  }
  scored.sort((a, b) => b.score - a.score
    || b.candidate.lastTurn - a.candidate.lastTurn);
  if (!scored.length) return null;
  const top = scored[0];
  const gap = scored[1] ? top.score - scored[1].score : 2;
  const confidence = round2(clamp01(
    0.55 + Math.min(0.25, gap * 0.12)
    + (gender && top.candidate.gender === gender ? 0.12 : 0)
    + (top.candidate.lastTurn === turn ? 0.05 : 0)));
  return { antecedent: top.candidate, confidence };
}

// Resolve pronouns in one text against a prior pool plus entities
// mentioned earlier in the same text. Returns references (with the
// chosen pool entries, so callers can reinforce them), unresolved
// pronouns, and the rewritten text.
function resolveInText(text, pool, sameTurnEntities, turn, options) {
  const raw = str(text);
  const occurrences = pronounOccurrences(raw);
  const references = [];
  const unresolved = [];
  const usedPeople = new Map();
  const replacements = [];

  for (const occurrence of occurrences) {
    // i/me are the speaker, when the speaker is known.
    const candidates = [...pool];
    for (const entity of sameTurnEntities) {
      if (entity.span.start >= occurrence.start) continue;
      if (!['person', 'proper', 'thing', 'money', 'url']
        .includes(entity.type)) continue;
      const entry = poolEntry(entity, turn);
      if (!candidates.some((c) => c.normalized === entry.normalized)) {
        candidates.push(entry);
      }
    }
    const picked = pickAntecedent(occurrence, candidates, turn,
      usedPeople);
    if (!picked) {
      unresolved.push(occurrence.pronoun);
      continue;
    }
    const { antecedent, confidence } = picked;
    if (occurrence.gender) {
      usedPeople.set(antecedent.normalized, occurrence.gender);
      // Learn gender from pronoun use: "Alex said he…" -> Alex male.
      if (!antecedent.gender) antecedent.gender = occurrence.gender;
    }
    references.push({
      pronoun: occurrence.pronoun,
      antecedent: antecedent.text,
      type: antecedent.type,
      person: antecedent.person,
      gender: antecedent.gender,
      plural: antecedent.plural,
      role: occurrence.role,
      confidence,
      span: { start: occurrence.start, end: occurrence.end },
      turn: antecedent.lastTurn === turn && !pool.includes(antecedent)
        ? -1 : antecedent.lastTurn,
      entry: antecedent
    });

    // Rewrite: people bare, things with "the", possessives with 's,
    // contractions expanded ("it's" -> "the car is").
    let replacement;
    if (occurrence.possessive) {
      replacement = antecedent.person || antecedent.proper
        ? `${antecedent.text}'s` : `the ${antecedent.text}'s`;
    } else if (antecedent.proper || antecedent.type === 'money'
      || antecedent.type === 'url'
      || (antecedent.person
        && /^(my|your|ur|his|her|their|our)\s/.test(antecedent.text))) {
      replacement = antecedent.text;
    } else {
      replacement = `the ${antecedent.text}`;
    }
    let end = occurrence.end;
    if (occurrence.contraction) {
      const expansion = occurrence.contraction === "'s" ? ' is'
        : occurrence.contraction === "'re" ? ' are'
          : occurrence.contraction === "'ve" ? ' have' : ' will';
      replacement += expansion;
      end += occurrence.contraction.length;
    }
    if (occurrence.start === 0
      || /[.!?]\s*$/.test(raw.slice(0, occurrence.start))) {
      replacement = replacement[0].toUpperCase()
        + replacement.slice(1);
    }
    let replaceStart = occurrence.start;
    if (occurrence.pronoun === 'one') {
      const before = tokenize(raw.slice(0, occurrence.start));
      for (let k = before.length - 1; k >= 0; k--) {
        const w = before[k].lower;
        if (['the', 'a', 'an', 'this', 'that', 'another', 'other',
          'same'].includes(w) || ADJECTIVES.has(w)) {
          replaceStart = before[k].start;
          if (['the', 'a', 'an', 'this', 'that', 'another']
            .includes(w)) break;
        } else break;
      }
      if (replaceStart === 0) {
        replacement = replacement[0].toUpperCase()
          + replacement.slice(1);
      }
    }
    replacements.push({ start: replaceStart, end, replacement });
  }

  let resolvedText = raw;
  for (const r of replacements.reverse()) {
    resolvedText = resolvedText.slice(0, r.start) + r.replacement
      + resolvedText.slice(r.end);
  }
  return { references, unresolved, resolvedText };
}

// Build the antecedent pool from history, resolving each turn's
// pronouns against the turns before it. That sequential pass is
// what makes pronoun chains work: "Marcus bought a car" ->
// "he loves it" reinforces Marcus/car -> "he drives it" still
// lands on them three turns later.
function buildPool(history) {
  const pool = [];
  history.forEach((turn, index) => {
    const entities = extractEntities(turn.text);
    if (turn.speaker) {
      mergeIntoPool(pool, {
        text: str(turn.speaker), normalized: norm(turn.speaker),
        type: 'person', person: true, gender: null, plural: false,
        proper: true, mentions: 1, lastTurn: index,
        subjectBoost: false, speaker: true
      });
    }
    const { references } = resolveInText(
      turn.text, pool, entities, index, {});
    for (const ref of references) {
      if (pool.includes(ref.entry)) {
        ref.entry.mentions++;
        ref.entry.lastTurn = index;
      }
    }
    for (const entity of entities) {
      if (!['person', 'proper', 'thing', 'money', 'url']
        .includes(entity.type)) continue;
      const entry = poolEntry(entity, index);
      // Carry gender learned during this turn's resolution.
      const learned = references.find(
        (r) => r.entry.normalized === entry.normalized && r.gender);
      if (learned) entry.gender = learned.gender;
      const merged = mergeIntoPool(pool, entry);
      if (references.some((r) => r.entry.normalized
        === entry.normalized && !pool.includes(r.entry))) {
        merged.mentions++;
      }
    }
  });
  return pool;
}

// Resolve every pronoun in `text` against history (array of
// strings or { text, speaker }). Pure: history is read, not mutated.
export function resolveReferences(text, history = [], options = {}) {
  const raw = str(text);
  const turns = normalizeHistory(history);
  const pool = buildPool(turns);
  if (options.speaker) {
    mergeIntoPool(pool, {
      text: str(options.speaker), normalized: norm(options.speaker),
      type: 'person', person: true, gender: null, plural: false,
      proper: true, mentions: 1, lastTurn: turns.length,
      subjectBoost: false, speaker: true
    });
  }
  const entities = extractEntities(raw);
  const { references, unresolved, resolvedText } = resolveInText(
    raw, pool, entities, turns.length, options);
  return {
    text: raw,
    resolvedText,
    references: references.map(({ entry, ...rest }) => rest),
    unresolved
  };
}

// ----------------------------------------------------------------
// Relation extraction
// ----------------------------------------------------------------

const TRAILING_TEMPORAL = /\s+(yesterday|tomorrow|today|tonight|last night|every day|all day|a lot|really|so much)$/i;

function cleanPhrase(phrase) {
  let cleaned = str(phrase).trim()
    .replace(/^(and|then|so|well|yesterday|tomorrow|today|tonight),?\s+/i, '')
    .replace(/[.!?]+$/, '');
  while (TRAILING_TEMPORAL.test(cleaned)) {
    cleaned = cleaned.replace(TRAILING_TEMPORAL, '');
  }
  // Cut a conjoined second clause: "pizza and sarah hates it".
  const conj = cleaned.match(/^(.+?)\s+and\s+.+\b(likes?|loves?|hates?|gave|is|was)\b/i);
  if (conj) cleaned = conj[1];
  return cleaned.trim();
}

// A relation argument: pronoun arguments resolve through the
// coreference map (by span), articles/quantifiers are stripped
// into fields, proper names keep their case.
function relationArgument(phrase, phraseStart, references) {
  const rawPhrase = cleanPhrase(phrase);
  const leading = str(phrase).indexOf(rawPhrase.split(/\s+/)[0] ?? '');
  const start = phraseStart + Math.max(0, leading);
  const end = start + rawPhrase.length;

  let quantifier = null;
  let body = rawPhrase;
  const qMatch = body.match(/^(not all|not every|all|every|each|some|most|few|none)\s+(?:of\s+)?/i);
  if (qMatch) {
    quantifier = lower(qMatch[1]);
    body = body.slice(qMatch[0].length).trim();
  }
  body = body.replace(/^(the|a|an)\s+/i, '');

  const ref = references.find(
    (r) => r.span.start >= start && r.span.end <= end);
  const isPronoun = /^(it|he|she|they|that|this|one|him|her|them|me|us|i|you)$/i
    .test(body);
  const resolved = ref && (isPronoun || /one$/i.test(body))
    ? ref.antecedent : body;
  return { text: resolved, raw: rawPhrase, quantifier,
    resolvedFromPronoun: Boolean(ref && resolved !== body) };
}

const GIVE_VERBS = 'gave|gives|give|giving|sent|sends|send|handed'
  + '|passed|showed|offered|lent';
const STANCE_VERBS = 'likes?|loves?|hates?|dislikes?|prefers?'
  + '|wants?|needs?|owns?|has|have|had';

// Simple relation patterns per clause: X is Y, X likes/hates Y,
// X gave Y to Z, X gave Z Y, X is from Y, X lives in Y. Negation
// parity comes from the clause's markers, so "i don't not like
// it" yields a positive like relation with doubleNegation set,
// while "not all of them like it" stays partial, not negative.
export function extractRelations(text, references = []) {
  const raw = str(text);
  const negation = analyzeNegation(raw);
  const relations = [];

  const clauseNegation = (clause) => {
    const markers = negation.markers.filter(
      (mk) => mk.span.start >= clause.start
        && mk.span.start < clause.end
        && !['near-negation', 'without'].includes(mk.kind)
        && !mk.quantifierNegation);
    return {
      negated: markers.length % 2 === 1,
      doubleNegation: markers.length >= 2 && markers.length % 2 === 0,
      formerly: markers.some((mk) => mk.formerly)
    };
  };

  const patterns = [
    {
      kind: 'give-to',
      re: new RegExp(`^\\s*(.+?)\\s+(${GIVE_VERBS})\\s+(.+?)\\s+to\\s+(.+?)\\s*$`, 'id'),
      build: (m, clause) => ({
        subject: relationArgument(m[1], clause.start + m.indices[1][0], references),
        predicate: lemma(lower(m[2])),
        object: relationArgument(m[3], clause.start + m.indices[3][0], references),
        recipient: relationArgument(m[4], clause.start + m.indices[4][0], references)
      })
    },
    {
      kind: 'give-ditransitive',
      re: new RegExp(`^\\s*(.+?)\\s+(${GIVE_VERBS})\\s+(him|her|them|me|us|[A-Z][a-z]+|my\\s+\\w+)\\s+((?:the|a|an|my|his|her|their)\\s+.+?)\\s*$`, 'id'),
      build: (m, clause) => ({
        subject: relationArgument(m[1], clause.start + m.indices[1][0], references),
        predicate: lemma(lower(m[2])),
        object: relationArgument(m[4], clause.start + m.indices[4][0], references),
        recipient: relationArgument(m[3], clause.start + m.indices[3][0], references)
      })
    },
    {
      kind: 'stance',
      re: new RegExp(`^\\s*(.+?)\\s+((?:(?:do|does|did|don't|doesn't|didn't|never|not|no longer|really|just)\\s+)*)(${STANCE_VERBS})\\s+(.+?)\\s*$`, 'id'),
      build: (m, clause) => ({
        subject: relationArgument(m[1], clause.start + m.indices[1][0], references),
        predicate: lemma(lower(m[3])),
        object: relationArgument(m[4], clause.start + m.indices[4][0], references)
      })
    },
    {
      kind: 'copula-prep',
      re: /^\s*(.+?)\s+(is|are|was|were|am)\s+(from|in|at)\s+(.+?)\s*$/id,
      build: (m, clause) => ({
        subject: relationArgument(m[1], clause.start + m.indices[1][0], references),
        predicate: `is-${lower(m[3])}`,
        object: relationArgument(m[4], clause.start + m.indices[4][0], references)
      })
    },
    {
      kind: 'lives-works',
      re: /^\s*(.+?)\s+(lives|works)\s+(in|at|for)\s+(.+?)\s*$/id,
      build: (m, clause) => ({
        subject: relationArgument(m[1], clause.start + m.indices[1][0], references),
        predicate: `${lemma(lower(m[2]))}-${lower(m[3])}`,
        object: relationArgument(m[4], clause.start + m.indices[4][0], references)
      })
    },
    {
      kind: 'copula',
      re: /^\s*(.+?)\s+(is|are|was|were|am)\s+(.+?)\s*$/id,
      build: (m, clause) => {
        // "he is not happy": negation rides on the object phrase.
        const objectPhrase = m[3].replace(/^(not|never)\s+/i, '');
        return {
          subject: relationArgument(m[1], clause.start + m.indices[1][0], references),
          predicate: 'is',
          object: relationArgument(objectPhrase,
            clause.start + m.indices[3][0], references)
        };
      }
    }
  ];

  for (const clause of clausesOf(raw)) {
    for (const pattern of patterns) {
      const m = clause.text.match(pattern.re);
      if (!m) continue;
      const built = pattern.build(m, clause);
      const subjectNorm = norm(built.subject.text);
      // Questions and dummy subjects are not relations.
      if (!subjectNorm || ['what', 'who', 'how', 'why', 'when',
        'where', 'there'].includes(subjectNorm)) break;
      if (subjectNorm === 'it' && pattern.kind === 'copula'
        && /^(raining|snowing|late|early|cold|hot|fine|ok|okay)$/i
          .test(built.object.text)) break;
      if (!built.object.text) break;

      const neg = clauseNegation(clause);
      const quantifier = built.subject.quantifier;
      const partial = quantifier === 'not all'
        || quantifier === 'not every';
      relations.push({
        subject: built.subject.text,
        predicate: built.predicate,
        object: built.object.text,
        ...(built.recipient
          ? { recipient: built.recipient.text } : {}),
        negated: partial ? false : neg.negated,
        polarity: partial ? 'partial'
          : neg.negated ? 'negative' : 'positive',
        doubleNegation: neg.doubleNegation,
        ...(neg.formerly ? { formerly: true } : {}),
        ...(quantifier ? { quantifier } : {}),
        raw: {
          subject: built.subject.raw,
          object: built.object.raw,
          ...(built.recipient
            ? { recipient: built.recipient.raw } : {})
        },
        text: clause.text.trim(),
        confidence: pattern.kind.startsWith('give')
          || pattern.kind === 'stance' ? 0.85 : 0.75
      });
      break; // one relation per clause, strongest pattern first
    }
  }
  return relations;
}

// ----------------------------------------------------------------
// Top-level analysis
// ----------------------------------------------------------------

export function analyzeUnderstanding(text, history = [], options = {}) {
  const raw = str(text);
  const turns = normalizeHistory(history);
  const entities = extractEntities(raw);
  const { references, unresolved, resolvedText } = resolveReferences(
    raw, turns, options);
  const relations = extractRelations(raw, references);

  // Relation subjects/recipients that are proper nouns are people
  // even when the name itself was unknown ("Zorp gave it to her").
  for (const entity of entities) {
    if (entity.type !== 'proper') continue;
    const asActor = relations.some((r) =>
      (['give', 'send', 'like', 'love', 'hate', 'prefer']
        .includes(r.predicate)
        && norm(r.subject) === entity.normalized)
      || norm(r.recipient ?? '') === entity.normalized);
    if (asActor) entity.type = 'person';
  }

  const byType = (type) => entities.filter((e) => e.type === type);
  return {
    text: raw,
    normalized: norm(raw),
    tokens: tokenize(raw).map((t) => t.lower),
    entities,
    people: byType('person'),
    properNouns: entities.filter((e) => e.proper),
    numbers: byType('number'),
    dates: byType('date'),
    times: byType('time'),
    money: byType('money'),
    urls: byType('url'),
    relations,
    references,
    resolvedText,
    unresolved,
    negation: analyzeNegation(raw),
    quantifiers: analyzeQuantifiers(raw),
    temporal: analyzeTemporal(raw, options)
  };
}

export default analyzeUnderstanding;
