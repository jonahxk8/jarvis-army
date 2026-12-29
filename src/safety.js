// Shared language-safety layer — pure, no I/O.
//
// One place decides what words may never be treated as content:
// slurs (never output, never echoed, never topics/memory/slang),
// profanity and insult words (fine for a bot to *use* sparingly in
// its own clapback when personality allows, but never a topic,
// entity, callback or template slot — "who the fuck is cash" is an
// identity question, not a take about "fuck").
//
// Every generation path funnels user words through here before they
// can be inserted into a template, and every send path runs
// sanitizeBotOutput as the last line of defense.

const SLURS = new Set([
  'nigger', 'niggers', 'nigga', 'niggas', 'niggaz', 'negro', 'negroes',
  'faggot', 'faggots', 'fag', 'fags', 'dyke', 'dykes', 'tranny',
  'trannies', 'shemale', 'kike', 'kikes', 'chink', 'chinks', 'spic',
  'spics', 'wetback', 'wetbacks', 'gook', 'gooks', 'towelhead',
  'raghead', 'beaner', 'beaners', 'coon', 'coons', 'darkie',
  'jigaboo', 'porchmonkey', 'zipperhead', 'sandnigger', 'paki',
  'pakis', 'wop', 'wops', 'dago', 'kraut', 'slope', 'squaw',
  'redskin', 'redskins', 'injun', 'mongoloid', 'retard', 'retards',
  'retarded', 'cripple', 'cripples', 'spastic', 'spaz', 'homo',
  'homos', 'he-she', 'heshe'
]);

// Profanity: bots may swear in their own voice (personality-gated),
// but these words carry no topic. Variants matched by stem below.
export const PROFANITY_WORDS = new Set([
  'fuck', 'fucking', 'fuckin', 'fucked', 'fucker', 'fuckers', 'shit',
  'shitty', 'bullshit', 'bitch', 'bitches', 'bitchass', 'ass', 'asshole',
  'assholes', 'damn', 'dammit', 'goddamn', 'hell', 'dick', 'dicks',
  'piss', 'pissed', 'bastard', 'bastards', 'cunt', 'cunts', 'whore',
  'slut', 'motherfucker', 'motherfuckers', 'wtf', 'stfu', 'fml',
  'dumbass', 'jackass', 'smartass', 'pussy', 'cock', 'ballsack',
  'shithead', 'fuckface', 'fuckboy', 'hoe', 'hoes', 'thot'
]);

// Insult vocabulary: directed at someone these make an insult, not
// a topic. ("ur trash" -> clapback; "this game is trash" -> opinion
// about the game, topic = game, never "trash".)
export const INSULT_WORDS = new Set([
  'trash', 'garbage', 'dumb', 'stupid', 'idiot', 'moron', 'clown',
  'loser', 'useless', 'worthless', 'pathetic', 'annoying', 'suck',
  'sucks', 'sucked', 'ugly', 'chopped', 'cooked', 'washed', 'bum',
  'lame', 'weak', 'mid', 'dogshit', 'corny', 'cringe', 'npc',
  'fraud', 'fake', 'weird', 'freak',
  'creep', 'rat', 'snake', 'snitch', 'liar', 'cheater', 'racist',
  'sexist', 'bigot', 'hater', 'crybaby', 'coward', 'simp', 'incel',
  'virgin', 'fat', 'skinny', 'short', 'bald', 'broke', 'poor',
  'homeless', 'jobless', 'fatherless', 'motherless', 'braindead',
  'clueless', 'hopeless', 'embarrassing', 'disgusting', 'gross',
  'nasty', 'evil', 'toxic', 'dumbass', 'dipshit', 'shithead'
]);

// Accusation vocabulary: "that's racist" / "you're lying" is an
// accusation to answer, never a topic phrase to template.
export const ACCUSATION_WORDS = new Set([
  'racist', 'sexist', 'homophobic', 'transphobic', 'bigot', 'lying',
  'liar', 'cheating', 'cheater', 'cheated', 'stealing', 'stole',
  'thief', 'scamming', 'scammer', 'fake', 'fraud', 'snitch',
  'snitching', 'ratting', 'capping', 'cap', 'gaslighting', 'toxic',
  'manipulative', 'creepy', 'predator', 'groomer', 'pedo', 'abuser'
]);

const deLeet = (word) => String(word ?? '').toLowerCase()
  .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
  .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
  .replace(/@/g, 'a').replace(/\$/g, 's').replace(/!/g, 'i')
  .replace(/\|/g, 'i');
const collapseRepeats = (word) => word.replace(/(.)\1+/g, '$1');

// Canonical form for safety checks: lowercase, de-leeted, punctuation
// gone. "n1ggaaa" -> "niga" (collapsed check catches the rest).
export function normalizeSafetyWord(word) {
  return deLeet(word).replace(/[^a-z-]/g, '');
}

function inSet(set, word) {
  const plain = normalizeSafetyWord(word);
  if (!plain) return false;
  if (set.has(plain)) return true;
  const collapsed = collapseRepeats(plain);
  if (set.has(collapsed)) return true;
  // Elongated spelling of a listed word: fuuuck, biiitch, niggaaa.
  for (const listed of set) {
    if (collapseRepeats(listed) === collapsed && plain.length >= listed.length) {
      return true;
    }
  }
  return false;
}

export const isSlurWord = (word) => inSet(SLURS, word)
  || inSet(SLURS, normalizeSafetyWord(word).replace(/-/g, ''));
export const isProfanityWord = (word) => inSet(PROFANITY_WORDS, word)
  || /^(fuck|shit|bitch|asshole|motherfuck)/.test(normalizeSafetyWord(word));
export const isInsultWord = (word) => inSet(INSULT_WORDS, word);
export const isAccusationWord = (word) => inSet(ACCUSATION_WORDS, word);

// A word that may never become a topic/entity/keyword/callback/
// memory item/slang candidate, whatever template wants it.
export const isNonTopicWord = (word) => isSlurWord(word)
  || isProfanityWord(word) || isInsultWord(word)
  || isAccusationWord(word);

export const tokenizeWords = (text) => String(text ?? '')
  .toLowerCase().replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, ' ')
  .split(/[^a-z0-9'@-]+/).filter(Boolean);

export const containsSlur = (text) =>
  tokenizeWords(text).some((t) => isSlurWord(t));
export const containsProfanityWord = (text) =>
  tokenizeWords(text).some((t) => isProfanityWord(t));

// Remove slur tokens from a string, preserving the rest. Used as
// the last line of defense on every bot output: a slur can never
// be sent, even if a bank/AI/user-echo path produced one.
export function stripSlurs(text) {
  return String(text ?? '')
    .replace(/[A-Za-z0-9@$!|]+/g, (tok) => (isSlurWord(tok) ? '' : tok))
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.?!])/g, '$1')
    .replace(/^[,.?\s]+/, '')
    .trim();
}

// Final output gate. Returns cleaned text; if cleaning emptied it
// (the whole line was a slur), returns the fallback instead.
export function sanitizeBotOutput(text, fallback = 'nah') {
  const clean = stripSlurs(text);
  return clean || fallback;
}

// Clean a candidate topic phrase: drop slur/profanity/insult/
// accusation words and function-ish fragments. Returns null when
// nothing sensible remains — "nigga fuck" -> null, "fuck ranked"
// -> "ranked", "that's racist" -> null.
const TOPIC_JUNK = new Set(('the a an and or but if then so to of in on at for with '
  + 'is are was were be been being i you he she it we they me him her us them '
  + 'my your his its our their this that these those what who when where why how '
  + 'which do does did can could will would should am as by from up down out '
  + 'just really very like about into than too also not no yes yeah nah thats '
  + 'whats youre ur u im ive dont cant wont isnt didnt havent lets thing stuff '
  + 'someone anyone everyone nobody something anything everything').split(' '));

export function cleanTopicWords(phrase, { names = [] } = {}) {
  const named = new Set([].concat(names).filter(Boolean)
    .flatMap((n) => tokenizeWords(n)));
  const words = tokenizeWords(phrase)
    .map((w) => w.replace(/'/g, ''))
    .filter((w) => w.length >= 2 && !TOPIC_JUNK.has(w)
      && !named.has(w) && !isNonTopicWord(w));
  if (!words.length) return null;
  const kept = words.slice(0, 4).join(' ');
  return kept.length >= 3 ? kept : null;
}

// Grammar shapes templates must never produce. "that's fell off"
// (topic = "that's") is the screenshot class; the rest are the
// same family: copula + past-tense verb, doubled copulas, topic
// slots filled with clause fragments.
export const GRAMMAR_PATTERNS = [
  /\b(that's|thats|this is|it is|he is|she is) (fell|got|went|came|sucked|died|won|lost)\b/i,
  /\b(that's|thats|this is|it is) is\b/i,
  /\b(is|are|was|were) (is|are|was|were)\b/i,
  /\bmixed on (that's|thats|this|that|it|you|your)\b/i,
  /\bi dont like (that's|thats|this is)\b/i,
  /\b(you|u) is\b/i,
  /\bi (is|are)\b/i,
  /\b(they|we) was\b/i,
  /\bcan wait, leg day\b/i // niche filler, not a reply to anything
];
export const hasBrokenGrammar = (text) =>
  GRAMMAR_PATTERNS.some((re) => re.test(String(text ?? '')));
