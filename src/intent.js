// Comprehension layer — pure, no I/O.
//
// Reads a messy Discord message for what it MEANS before any
// keyword/topic machinery touches it. The failure mode this kills:
// "nigga fuck your mom" -> statement about topic "nigga";
// "who the fuck is cash" -> take about "fuck"; "Cash that's
// racist" -> "nah that's fell off". Those are an insult, an
// identity question and an accusation. None of them has a topic.
//
// detectIntent returns a strong-signal read or null (fall through
// to the general classifier in lines.js). Strong intents carry
// topicAllowed:false — candidate generation must answer the
// meaning (clapback / identity answer / denial), never insert
// the user's words into a take template.

import {
  containsSlur, isAccusationWord, isInsultWord, isProfanityWord,
  tokenizeWords
} from './safety.js';

const nameTokensOf = (names) => new Set([].concat(names ?? [])
  .filter(Boolean).flatMap((n) => tokenizeWords(n)));

const SECOND_PERSON = new Set(['you', 'u', 'your', 'ur', 'youre', 'yours',
  'yourself', 'ya']);

// Strip profanity intensifiers so structure shows through:
// "who the fuck is cash" -> "who is cash".
function stripIntensifiers(tokens) {
  return tokens.filter((t) => !isProfanityWord(t) && t !== 'the');
}

export function detectIntent(text, { names = [] } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const tokens = tokenizeWords(raw).map((t) => t.replace(/'/g, ''));
  const named = nameTokensOf(names);
  const hasName = tokens.some((t) => named.has(t));
  const secondPerson = tokens.some((t) => SECOND_PERSON.has(t));
  const slur = containsSlur(raw);
  const profane = tokens.some((t) => isProfanityWord(t));
  const insultWords = tokens.filter((t) => isInsultWord(t));
  const accusationWords = tokens.filter((t) => isAccusationWord(t));
  const bare = tokens.join(' ');
  const structural = stripIntensifiers(tokens).join(' ');
  const question = /\?\s*$/.test(raw)
    || /^(who|what|why|how|when|where|which|is|are|do|does|did|can|could|will|would|should)\b/.test(bare);

  const read = (intent, category, signals, extra = {}) => ({
    intent, category, topicAllowed: false, directedAtBot: true,
    confidence: 0.95, signals, ...extra
  });

  if (/^(huh|wym|what)\?{1,}$/.test(raw.trim().toLowerCase())
    || /^\?{2,}$/.test(raw.trim())) {
    return read('confusion', 'confusion', ['confusion']);
  }
  if (/^(talk|speak|say something)$/.test(bare)) {
    return read('command', 'botQuestion', ['talk-command']);
  }
  if (/\b(ur|youre|you are) (fat|ugly|chopped|stupid|dumb)\b/.test(bare)) {
    return read('insult', 'insultReply', ['directed-insult']);
  }
  // --- Farewell: gn/bye is never a yes/no question.
  if (/^(aiii? |ok |aight |ight )?(gn|goodnight|good night|bye|byee+|cya|see ya|im out|gtg|night)( guys| gang| chat| bro| yall| everyone)?[.!]*$/.test(bare)) {
    return read('farewell', 'signoff', ['farewell']);
  }
  // --- Appearance: adjective is never an abstract topic.
  // Self: reassure/playful. Third person: defend them.
  const appearanceSelf = /\b(do u think|do you think|am i|u think) (im |i am )?(ugly|chopped|mid looking)\b/.test(bare)
    || /^am i ugly$/.test(bare);
  const appearanceOther = bare.match(/^([a-z0-9]+) is (so |actually )?(ugly|chopped)$/);
  if (appearanceSelf) {
    return read('appearance', 'appearanceReply', ['appearance-self'],
      { subject: 'self' });
  }
  if (appearanceOther && !named.has(appearanceOther[1])
    && !['that', 'this', 'it', 'he', 'she'].includes(appearanceOther[1])) {
    return read('appearance', 'appearanceReply', ['appearance-other'],
      { subject: appearanceOther[1] });
  }
  const whyUgly = bare.match(/^why is ([a-z0-9]+) (so )?ugly$/);
  if (whyUgly) {
    return read('appearance', 'appearanceReply', ['appearance-other'],
      { subject: whyUgly[1] });
  }
  if (/^is ([a-z0-9]+) ugly$/.test(bare)) {
    return read('appearance', 'appearanceReply', ['appearance-other'],
      { subject: bare.match(/^is ([a-z0-9]+) ugly$/)[1] });
  }
  // --- Religion identity question to the bot: respectful answer,
  // religion module handles substance; never aired, never "absolutely not".
  if (/\bare (u|you) (muslim|christian|jewish|religious)\b/.test(bare)
    || /\bdo (u|you) (believe in god|pray|fast)\b/.test(bare)) {
    return read('religionIdentity', 'religionIdentity', ['religion-identity']);
  }
  // --- Disease/health insult-question: clapback, never aired.
  if (/\b(u|you) got (aids|hiv|cancer|std)\b/.test(bare)
    || /\bdo (u|you) have (aids|hiv)\b/.test(bare)) {
    return read('insult', 'insultReply', ['health-insult']);
  }
  // --- Third-person statement about the bot being updated/fixed.
  if (hasName && /\b(being updated|getting updated|being fixed|getting fixed|is updating|being worked on)\b/.test(bare)) {
    return read('selfStatement', 'selfAwareReply', ['bot-updated']);
  }

  // --- Identity questions: who/what is this bot, why is it here.
  // Profanity is just volume here, never the topic.
  if (/^who (is|are) (you|u|this|that)$/.test(structural)
    || /^who (is|are) [a-z0-9]+$/.test(structural) && hasName
    || /^(what|who) (are|is) (you|u)( supposed to be| even)?$/.test(structural)
    || /^(\w+ )?are (you|u) (a |an )?(bot|ai|real|human|robot|clanker|app)( or what)?$/.test(structural)
    || /^why (is|are) [a-z0-9]+ (even )?(here|in here|in this server|talking)$/.test(structural) && hasName
    || /^why are (you|u) (here|in here|talking)$/.test(structural)
    || /^what (is|are) (you|u) doing here$/.test(structural)
    || /^(who|what) (made|created|owns) (you|u)$/.test(structural)
    || /^are (you|u) (even )?(real|a real person)$/.test(structural)
    || /^(whats|what is) (ur|your) name( again)?$/.test(structural)
    || /^(r|are) (u|you) ai( be honest)?$/.test(structural)
    || /^wait (ur|youre|you are) not a real person$/.test(structural)
    || /^(cash|zo|jo|jarvis)? ?who is this (guy|bot|person)$/.test(structural)) {
    // A sincere "are you a bot / a real person?" gets an honest answer
    // (lines.js HONEST_IDENTITY). Teasing "who is this guy" does not.
    const sincere = /^(\w+ )?(are|r) (you|u) (a |an )?(bot|ai|real|human|robot|app)( or what)?$/.test(structural)
      || /^(are|r) (you|u) (even )?(real|a real person)$/.test(structural)
      || /^(r|are) (u|you) ai( be honest)?$/.test(structural);
    return read('identity', 'identityQuestion', ['identity-question'], sincere ? { sincere: true } : {});
  }

  // --- Accusations: "that's racist", "you're lying", "cash ur fake".
  // Answer the charge (dry denial/deflect), never template it.
  if (/\b(ur|youre|you are|u) (glazing|ignoring|copying|cheating|lying|stealing)\b/.test(bare)
    || /\b(stop ignoring me|u copied|you copied|u stole|you stole)\b/.test(bare)
    || /\bglazing (him|her|them) (again|so hard)?\b/.test(bare)
      && (secondPerson || hasName)) {
    return read('accusation', 'accusationReply', ['accusation']);
  }
  const accusationSubject = secondPerson || hasName
    || /^(that|thats|this|it)\b/.test(bare)
    || tokens.some((t, i) => accusationWords.includes(t)
      && i > 0 && ['is', 'are', 'was', 'so', 'being'].includes(tokens[i - 1]));
  if (accusationWords.length && accusationSubject
    && !/\b(i|im|i'm) (am|feel|was) (being )?(racist|fake|toxic)\b/.test(bare)) {
    // "racist" alone as a topic of discussion ("racism is bad")
    // is a statement; an accusation needs a subject being charged.
    if (tokens.length <= 8 || secondPerson || hasName) {
      return read('accusation', 'accusationReply',
        ['accusation', ...accusationWords]);
    }
  }

  // --- Directed insults. Slur/profanity aimed at the bot or its
  // mom, "fuck you/off", "shut up", second-person + insult word,
  // insult vocative. The reply is a clapback, never an echo.
  if (/\b(fuck|fck) (you|u|off|your|ur)\b/.test(bare)
    || /\b(your|ur) (mom|momma|mama|mother)\b/.test(bare)
    || /^(shut up|shutup|sunup|shush|shut it|stfu|shut the fuck up|shut yo ass up|shut ur .* up|shut your .* up)\b/.test(bare)
    || /\b(kill yourself|kys)\b/.test(bare)
    || (slur && (profane || secondPerson || tokens.length <= 5))
    || (secondPerson && insultWords.length)
    || (hasName && insultWords.length && tokens.length <= 7)
    || (/^(bitch|asshole|dumbass|idiot|moron|clown|loser|bum)\b/.test(bare)
      && tokens.length <= 4
      && !/^(bitch|bro|dude) (what|huh)$/.test(bare))
    || /\b(you|u) (suck|stink|lost|fell off)\b/.test(bare)
    || /\b(hate you|hate u|i hate you)\b/.test(bare)
    || /\bnobody likes (u|you)\b/.test(bare)
    || /\b(weak ass|dumb ass|stupid ass) bot\b/.test(bare)
    || /\b(ur|your) opinion is (dogshit|trash|garbage)\b/.test(bare)
    || (hasName && /\bis (an? )?(so |actually )?(dumb|stupid|trash|annoying|useless|idiot|moron|clown|loser)\b/.test(bare))
    || /\b(ur|youre|you are) (cooked|chopped|washed)\b/.test(bare)) {
    return read('insult', 'insultReply',
      ['directed-insult', ...(slur ? ['slur'] : []),
        ...(profane ? ['profanity'] : [])]);
  }

  // --- Rhetorical / shocked questions: no literal answer wanted,
  // a reaction is. "BITCH WHAT", "why are you like this",
  // "are you serious", "what is wrong with you".
  if (/^(bitch|bro|dude|man|yo)\s*(what|huh|excuse me|pardon)\s*[?!]*$/.test(bare)
      && (profane || /[?!]/.test(raw) || tokens.length <= 2)
    || /\bwhy are (you|u) like this\b/.test(bare)
    || /\bwhat is wrong with (you|u)\b/.test(bare)
    || /\bare (you|u) (serious|fr|for real|kidding|joking|deadass)\b/.test(bare)
    || /\bhow are (you|u) (real|alive|a real person)\b/.test(bare)
    || /^(wtf|what the fuck|what the hell)( is this| is that| was that| [a-z0-9]+)?$/.test(bare)
    || /\byou (cant|cannot) be serious\b/.test(bare)
    || /\bwho (even )?asked( bro| u| you)?\b/.test(bare)
    || /\bdo (you|u) ever shut up\b/.test(bare)
    || /\bhow are (u|you) this (bad|dumb|annoying)\b/.test(bare)
    || /\b(u|you) think (ur|youre) funny( huh)?\b/.test(bare)
    || /^really( [a-z]+)?\. really$/.test(bare)
    || /\bwho hurt (u|you)\b/.test(bare)) {
    return read('rhetorical', 'rhetoricalReply', ['rhetorical']);
  }

  // --- Stance/rating questions about a person: answer with a
  // stance, never a take on the verb ("rate got boring fast").
  if (/\b(rate|rank) (me|him|her|them|us)\b/.test(bare)
    || /\b(do|does) (u|you) (fw|fuck with|like|love|hate) (me|him|her|them)\b/.test(bare)
    || /\b(u|you) fw (me|him|her|them)( or (na|nah|not))?\b/.test(bare)
    || /\bam i (valid|him|her|goated|cool|funny)\b/.test(bare)) {
    return read('stanceQuestion', 'stanceQuestion', ['stance-question']);
  }
  // Stance statement about the bot: "cash don't fw you".
  if (/\b(dont|don't|do not|doesnt|doesn't) (fw|fuck with|like) (you|u|him|her|them|me)\b/.test(bare)
    || /\b(fw|fuck with) (you|u|him|her|them) (heavy|fr|for real)?$/.test(bare)) {
    return read('stance', 'stanceReply', ['stance-statement']);
  }
  // Absurd/object requests to the bot: joke/deflect, verb is
  // never the topic ("find me a bbl" -> not "find is good").
  if (/^(find|get|buy|send|give|bring|fetch) me\b/.test(bare)
    || /\b(find|get|buy) me a\b/.test(bare)) {
    return read('request', 'requestDeflect', ['object-request']);
  }

  // --- Questions about the bot itself (not identity): answer
  // about itself, short. "do you sleep", "can you hear me".
  if (/^(do|does|can|could|will|would) (you|u)\b/.test(bare)
    && !/\b(like|love|hate|think|prefer|want|help)\b/.test(bare)) {
    return read('botQuestion', 'botQuestion', ['bot-question']);
  }

  // --- Joke setups: react, don't take a stance on the setup words.
  if (/^(knock knock|why did the|what do you call|how many .* does it take)\b/.test(bare)
    || /\b(joke|funny) (incoming|alert)\b/.test(bare)) {
    return read('joke', 'reactLaugh', ['joke-setup'],
      { directedAtBot: false });
  }

  // Profanity-heavy short message with no other structure is
  // venting/insult energy, not a statement about a profane topic.
  if (profane && tokens.length <= 4 && !question
    && tokens.some((t) => ['fuck', 'bitch', 'shit'].includes(t))) {
    const content = tokens.filter((t) => !isProfanityWord(t)
      && !SECOND_PERSON.has(t) && !named.has(t));
    if (content.length <= 1) {
      return read('insult', 'insultReply', ['profanity-only']);
    }
  }

  return null;
}

// Intents whose replies must answer meaning and may never use
// topic-template insertion.
export const MEANING_FIRST_CATEGORIES = new Set([
  'insultReply', 'identityQuestion', 'accusationReply',
  'rhetoricalReply', 'botQuestion', 'stanceQuestion', 'stanceReply',
  'requestDeflect', 'appearanceReply', 'religionIdentity',
  'selfAwareReply', 'complimentReply',
  'thanksReply', 'apologyReply', 'greeting', 'howAreYou',
  'smalltalk', 'signoff', 'flirtDeflect', 'confusion'
]);
