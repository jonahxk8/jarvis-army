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

// --- Access asks ----------------------------------------------------
// "how do i get this bot", "can i add jarvis to my server",
// "invite link?" — people asking how to get the army for their
// own server. Chat answers with the access embed (add the owner
// + add the bot buttons), never a topic take.
//
// Strong forms name the bot/army/jarvis/you and match anywhere.
// Bare "invite link" is ambiguous (server invite vs bot invite),
// so it only counts when the message is directed at a bot
// (wake word, name, mention, reply, DM) — caller passes directed.
// Generic "how do i add a bot to my server" is NOT an access ask:
// "a bot" is any bot, not this one.
export function isAccessAsk(text, { names = [], directed = false } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return false;
  const bare = tokenizeWords(raw.replace(/<@!?\d+>/g, ' '))
    .map((t) => t.replace(/'/g, ''))
    .join(' ');
  if (!bare) return false;
  const named = nameTokensOf(names);
  const hasName = bare.split(' ').some((t) => named.has(t))
    || /\bjarvis\b/.test(bare);
  // The thing being asked for: this bot / the army / you / a name.
  const target = '(?:this bot|the bot|your bot|ur bot|this army|the army'
    + '|your army|ur army|these bots|the bots|jarvis|you|u|him|them)';
  const verb = '(?:get|add|invite|put|bring)';
  const strong = [
    // how do/can i get/add … ; how to get … ; where do i get …
    // ("get you/u" alone is not access — that needs a bot noun)
    new RegExp(`\\b(?:how|where) (?:do i|can i|to|do we|can we) (?:add|invite|put|bring) (?:${target}|\\w+ )`),
    new RegExp(`\\b(?:how|where) (?:do i|can i|to|do we|can we) get (?:this bot|the bot|your bot|ur bot|this army|the army|jarvis|these bots|the bots|\\w+ )`),
    new RegExp(`\\bhow (?:add|invite) ${target}\\b`),
    /\bhow get (?:this bot|the bot|jarvis|the army)\b/,
    // can i add/invite you/jarvis/this bot (to my server)?
    new RegExp(`\\bcan (?:i|we) (?:add|invite|put|bring) ${target}\\b`),
    /\bcan (?:i|we) get (?:this bot|the bot|your bot|ur bot|this army|the army|jarvis|these bots|the bots)\b/,
    // i want this bot / want to add you to my server
    // (bare "i want you" is not an access ask)
    /\b(?:i |we )?want (?:this bot|the bot|your bot|ur bot|this army|the army|jarvis|these bots|the bots)\b/,
    new RegExp(`\\b(?:i |we )?want to ${verb} ${target}\\b`),
    new RegExp(`\\bwanna ${verb} ${target}\\b`),
    // add you/jarvis to my server? · join my server · come to my server
    new RegExp(`\\b${verb} ${target} (?:to|in|into) (?:my|our|the) (?:server|srv|gc)\\b`),
    /\b(?:join|come to|pull up to) (?:my|our) (?:server|srv|gc)\b/,
    /\bcan (?:you|u) (?:join|come to) (?:my|our) (?:server|srv|gc)\b/,
    // is this bot public / can anyone add you
    /\bis (?:this|the) bot (?:public|invitable|available|free to add)\b/,
    new RegExp(`\\bcan (?:anyone|people|anybody) ${verb} ${target}\\b`),
    // bot invite / invite for the bot / link to add the bot
    /\b(?:bot|jarvis|army) invite\b/,
    /\binvite (?:link )?(?:for|to add) (?:the bot|this bot|jarvis|the army|you|u)\b/,
    /\blink to (?:add|get|invite) (?:the bot|this bot|jarvis|the army|you|u)\b/
  ];
  if (strong.some((re) => re.test(bare))) {
    // "how do i get <name> …" needs the name to be one of ours;
    // the \w+ arm above only counts with a known bot name present.
    if (hasName || !new RegExp(
      `\\b(?:how|where) (?:do i|can i|to) ${verb} \\w+`).test(bare)
      || new RegExp(`\\b(?:how|where) (?:do i|can i|to) ${verb} ${target}\\b`)
        .test(bare)) {
      return true;
    }
  }
  if (hasName && new RegExp(
    `\\b(?:how|where|can i|can we) (?:do i |can i |to )?${verb}\\b`).test(bare)) {
    return true;
  }
  // Directed-only: bare invite/link asks aimed at a bot.
  if (directed && (
    /\b(?:invite link|inv link|add link)\b/.test(bare)
    || /\b(?:send|drop|give|gimme|share) (?:me )?(?:the )?(?:invite|link)\b/.test(bare)
    || /\b(?:whats|what is|wheres|where is) (?:the )?(?:invite|link)\b/.test(bare)
    || /^(?:invite|link|inv)\??$/.test(bare)
  )) {
    return true;
  }
  return false;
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
  // --- Access ask: how to get/add the army. Chat answers with
  // the access embed; the words are never a topic. (Bare invite
  // links need directed context, which only chat knows — it
  // calls isAccessAsk directly for those.)
  if (isAccessAsk(raw, { names })) {
    return read('accessAsk', 'accessAsk', ['access-ask']);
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
  'smalltalk', 'signoff', 'flirtDeflect', 'confusion', 'accessAsk'
]);

// ----------------------------------------------------------------
// Contextual intent — the full conversational taxonomy.
//
// detectIntent above is the strong-signal safety net (null =
// fall through). classifyIntent always answers, and reads the
// SAME sentence differently by what came before it:
//
//   "yeah right"  after a boast      -> sarcasm
//   "yeah right"  after "u coming?"  -> continue (affirming)
//   "shut up lol" after a joke       -> tease
//   "shut up"     cold               -> insult
//   "nice"        after bad news     -> sarcasm
//   "nice"        after a win        -> compliment
//   "you think it's worth it?" with a pc/5080 thread -> advice
//
// context (all optional): {
//   thread, topic, previousTopics, entities, references,
//   resolvedText, lastBotText / previousText / lastUserText,
//   priorIntent, openQuestions, pendingOptions, mood,
//   names, familiarity ('new'|'known'|'regular'|'close'|0..1),
//   seriousness (0..1 hint), directedAtBot
// } — a string context is treated as previousText, an array as
// recent messages [{speaker, text, bot}].
//
// Returns { intent, mode, confidence, signals, alternatives,
//   seriousness, valence, isQuestion, needsAnswer, continuity,
//   topicAllowed, directedAtBot, legacyIntent, category }.
// mode is the conversational register the reply should live in:
// 'casual' | 'debate' | 'teasing' | 'storytelling' | 'humor' |
// 'meaningful' | 'spontaneous' | 'support' | 'factual'.
// ----------------------------------------------------------------

export const INTENT_TYPES = Object.freeze([
  'greeting', 'question', 'joke', 'sarcasm', 'compliment',
  'insult', 'argument', 'venting', 'distress', 'story', 'brag',
  'tease', 'flirt', 'advice', 'factual', 'hypothetical',
  'rhetorical', 'topic-change', 'continue',
  // Legacy strong-signal intents classifyIntent can still return:
  'farewell', 'confusion', 'accusation'
]);

export const CONVERSATION_MODES = Object.freeze([
  'casual', 'debate', 'teasing', 'storytelling', 'humor',
  'meaningful', 'spontaneous', 'support', 'factual'
]);

const MODE_BY_INTENT = {
  greeting: 'casual', question: 'casual', joke: 'humor',
  sarcasm: 'teasing', compliment: 'casual', insult: 'teasing',
  argument: 'debate', venting: 'support', distress: 'support',
  story: 'storytelling', brag: 'casual', tease: 'teasing',
  flirt: 'teasing', advice: 'meaningful', factual: 'factual',
  hypothetical: 'spontaneous', rhetorical: 'humor',
  'topic-change': 'spontaneous', continue: 'casual',
  farewell: 'casual', confusion: 'casual', accusation: 'debate'
};

export function conversationMode(intentOrResult, context = {}) {
  const intent = typeof intentOrResult === 'string'
    ? intentOrResult : intentOrResult?.intent;
  const ctx = normalizeIntentContext(context);
  if (ctx.mood === 'venting' || ctx.mood === 'sad') return 'support';
  if (intent === 'continue' && ctx.priorIntent === 'story') {
    return 'storytelling';
  }
  if (intent === 'continue' && ctx.priorIntent === 'argument') {
    return 'debate';
  }
  if (intent === 'question' && (ctx.seriousness ?? 0) >= 0.65) {
    return 'meaningful';
  }
  return MODE_BY_INTENT[intent] ?? 'casual';
}

function normalizeIntentContext(context) {
  if (typeof context === 'string') return { previousText: context };
  if (Array.isArray(context)) {
    const last = [...context].reverse()
      .find((m) => m && (typeof m === 'string' || m.text));
    const lastBot = [...context].reverse().find((m) => m?.bot);
    return {
      messages: context,
      previousText: typeof last === 'string' ? last : last?.text,
      lastBotText: lastBot?.text
    };
  }
  const ctx = { ...(context ?? {}) };
  const thread = ctx.thread ?? null;
  ctx.topic = ctx.topic ?? thread?.topic ?? null;
  ctx.previousTopics = ctx.previousTopics ?? thread?.previousTopics
    ?? thread?.topicStack ?? [];
  ctx.entities = ctx.entities ?? thread?.entities ?? [];
  ctx.openQuestions = ctx.openQuestions ?? thread?.openQuestions ?? [];
  ctx.pendingOptions = ctx.pendingOptions
    ?? thread?.pendingOptions ?? [];
  ctx.previousText = ctx.previousText ?? ctx.lastBotText
    ?? thread?.botLastText ?? thread?.botLastClaim ?? null;
  ctx.lastBotText = ctx.lastBotText ?? thread?.botLastText ?? null;
  ctx.familiarity = ctx.familiarity ?? thread?.familiarity ?? null;
  return ctx;
}

const familiarityScore = (f) => typeof f === 'number' ? f
  : { new: 0.1, known: 0.4, regular: 0.7, close: 0.95 }[f] ?? 0.3;

const BAD_NEWS_RE = /\b(died|dead|broke|broken|lost|failed|fail|sick|hurt|fired|dumped|rejected|worst|terrible|awful|my bad|sorry|accident|crashed|deleted|banned|cooked|fell off|missed|late|stuck|ruined)\b/;
const GOOD_NEWS_RE = /\b(won|win|passed|got it|finally|lets go|clutch|elite|goated|aced|promoted|accepted|huge|insane|new pc|bought|hit (diamond|radiant|masters|immortal))\b/;
const BOAST_RE = /\b(im him|i am him|best|goated|undefeated|never lose|nobody can|easy|too good|carried|1v5|clutched|trust me|watch this|i promise|guarantee)\b/;
const LAUGH_RE = /(lol|lmao|lmfao|haha|hehe|💀|😭|😂|jk|just kidding|joking|playing|playin)/;

// How the reply should play an intent. Sarcasm/tease/joke are
// PLAYFUL: play along or roast back lightly, never defensive,
// never a literal answer to the surface words, never explain
// the joke. This is what stops "yeah right" getting a sincere
// "thanks!" or an offended clapback.
export function responseGuidanceFor(intent, mode = null) {
  switch (intent) {
    case 'sarcasm': return {
      tone: 'playful', move: 'play-along',
      avoid: ['defensive', 'literal-answer', 'explaining-the-joke',
        'taking-offense'],
      lengthHint: 'short',
      hint: 'they are being sarcastic: match the bit, light roast back or dry acknowledgement, do not answer the literal words'
    };
    case 'tease': case 'joke': return {
      tone: 'playful', move: 'roast-back-lightly',
      avoid: ['defensive', 'literal-answer', 'explaining-the-joke'],
      lengthHint: 'short',
      hint: 'playful energy: laugh with it and volley back, keep it short'
    };
    case 'insult': case 'accusation': return {
      tone: 'dry', move: 'clapback',
      avoid: ['defensive-essay', 'taking-the-bait-hard'],
      lengthHint: 'short', hint: 'one dry clapback, do not escalate'
    };
    case 'venting': case 'distress': return {
      tone: 'supportive', move: 'acknowledge-first',
      avoid: ['roasting', 'dismissing', 'instant-advice-dump'],
      lengthHint: 'normal',
      hint: 'acknowledge what they said before any advice'
    };
    case 'argument': return {
      tone: 'debate', move: 'challenge-with-reason',
      avoid: ['agreeing-to-end-it', 'personal-insult'],
      lengthHint: 'normal',
      hint: 'push back on the claim with an actual reason'
    };
    case 'story': return {
      tone: 'engaged', move: 'story-hook',
      avoid: ['changing-subject', 'generic-reaction-only'],
      lengthHint: 'normal',
      hint: 'react to the specific beat and pull the next part'
    };
    case 'advice': case 'factual': return {
      tone: 'straight', move: 'answer-then-develop',
      avoid: ['menu-deflection', 'generic-hedging'],
      lengthHint: mode === 'meaningful' ? 'paragraph' : 'normal',
      hint: 'answer the actual question first, then one useful angle'
    };
    case 'greeting': case 'farewell': case 'compliment':
    case 'flirt': case 'rhetorical': return {
      tone: 'casual', move: 'match-energy',
      avoid: ['paragraph', 'over-explaining'],
      lengthHint: 'short', hint: 'short and natural, match their energy'
    };
    default: return {
      tone: 'casual', move: 'build',
      avoid: ['generic-reaction-only', 'repetitive-follow-up'],
      lengthHint: 'normal',
      hint: 'develop the conversation, do not just react'
    };
  }
}

export function classifyIntent(text, context = {}) {
  const raw = String(text ?? '').trim();
  const ctx = normalizeIntentContext(context);
  let bare = tokenizeWords(raw).map((t) => t.replace(/'/g, ''))
    .join(' ');
  // Vocative/greeting prefixes don't change the act: "jarvis what
  // is X" is factual, "yo whats up" is a greeting, "hey should i
  // buy it" is advice. Strip them for pattern matching (the raw
  // text still goes to detectIntent above via `strong`).
  const nameToks = new Set([].concat(context?.names ?? [])
    .flatMap((n) => tokenizeWords(n)));
  bare = bare.replace(/^(yo|hey|hi|hello|sup|wsg|wassup|whats up) (?=(yo|hey|hi|hello|sup|wsg|wassup|whats up)\b)/, '');
  const bareToks = bare.split(' ').filter(Boolean);
  while (bareToks.length > 2 && nameToks.has(bareToks[0])) bareToks.shift();
  if (bareToks.length > 3
    && ['yo', 'hey', 'hi', 'hello', 'sup'].includes(bareToks[0])) {
    bareToks.shift();
  }
  bare = bareToks.join(' ');
  const words = bare ? bare.split(' ') : [];
  const prev = String(ctx.previousText ?? '').toLowerCase();
  const prevBare = tokenizeWords(prev).join(' ');
  const laugh = LAUGH_RE.test(raw.toLowerCase());
  const question = /\?\s*$/.test(raw)
    || /^(who|what|whats|why|how|when|where|which|is|are|do|does|did|can|could|will|would|should|u think|you think)\b/.test(bare);
  const familiar = familiarityScore(ctx.familiarity);
  const strong = detectIntent(raw, { names: ctx.names ?? [] });

  const result = (intent, confidence, signals, extra = {}) => {
    const seriousness = extra.seriousness
      ?? (intent === 'distress' ? 1
        : intent === 'venting' ? 0.75
          : intent === 'advice' ? 0.65
            : intent === 'factual' ? 0.5
              : intent === 'argument' ? 0.55
                : intent === 'story' ? 0.35
                  : ['joke', 'tease', 'sarcasm', 'flirt'].includes(intent)
                    ? 0.1 : 0.25);
    return {
      intent,
      mode: extra.mode ?? conversationMode(intent, {
        ...ctx, seriousness: ctx.seriousness ?? seriousness
      }),
      confidence,
      signals,
      alternatives: extra.alternatives ?? [],
      seriousness: Math.min(1, Math.max(0,
        ctx.seriousness != null && intent !== 'distress'
          ? (seriousness + ctx.seriousness) / 2 : seriousness)),
      valence: extra.valence ?? 0,
      isQuestion: question,
      needsAnswer: extra.needsAnswer
        ?? (question && !['rhetorical', 'sarcasm'].includes(intent)),
      continuity: extra.continuity ?? null,
      topicAllowed: extra.topicAllowed
        ?? !['insult', 'compliment', 'greeting', 'tease', 'flirt',
          'sarcasm', 'rhetorical', 'farewell'].includes(intent),
      directedAtBot: extra.directedAtBot ?? ctx.directedAtBot
        ?? Boolean(strong?.directedAtBot),
      legacyIntent: strong?.intent ?? null,
      category: strong?.category ?? null,
      sarcasm: intent === 'sarcasm',
      responseGuidance: extra.responseGuidance
        ?? responseGuidanceFor(intent,
          extra.mode ?? conversationMode(intent, ctx))
    };
  };

  if (!raw) return result('continue', 0.3, ['empty']);

  // --- Distress first: never read as venting-with-roast or a joke,
  // whatever the surrounding register. Seriousness pinned at 1.
  if (/\b(cant do this anymore|can'?t do this anymore|i need help|kill myself|hurt myself|end it all|dont want to be here|don't want to be here|no point (in )?living|nobody would care if|panic attack|cant breathe|can't breathe|breaking down|crying (rn|right now|so hard)|i want to disappear|self harm)\b/.test(bare)
    || /\b(im|i am) (not ok|not okay|really not okay)\b/.test(bare)) {
    return result('distress', 0.95, ['distress'],
      { seriousness: 1, valence: -1, needsAnswer: true });
  }

  // --- Context flips: short ambiguous replies whose meaning is
  // entirely the prior turn. These run before generic rules.
  const prevWasQuestion = /\?\s*$/.test(String(ctx.previousText ?? ''))
    || ctx.openQuestions.length > 0;
  if (/^(yeah right|yea right|sure buddy|oh sure|right sure)$/.test(bare)) {
    if (prevWasQuestion && !BOAST_RE.test(prevBare)
      && !BAD_NEWS_RE.test(prevBare)) {
      return result('continue', 0.8, ['affirm-in-context'],
        { continuity: 'continue', valence: 0.3 });
    }
    return result('sarcasm', 0.9, ['yeah-right'],
      { valence: -0.3, alternatives: [{ intent: 'continue', confidence: 0.3 }] });
  }
  if (/^(nice|great|wow|amazing|perfect|lovely|wonderful|fantastic|cool)$/.test(bare)) {
    if (BAD_NEWS_RE.test(prevBare) && !GOOD_NEWS_RE.test(prevBare)) {
      return result('sarcasm', 0.85, ['praise-after-bad-news'],
        { valence: -0.3 });
    }
    if (GOOD_NEWS_RE.test(prevBare) || BOAST_RE.test(prevBare)) {
      return result('compliment', 0.88, ['praise-after-win'],
        { valence: 0.8 });
    }
    if (ctx.priorIntent === 'story') {
      return result('continue', 0.75, ['story-reaction'],
        { continuity: 'continue', valence: 0.4 });
    }
    return result('compliment', 0.65, ['bare-praise'], { valence: 0.6 });
  }
  if (/^thanks( a lot| so much| bro| man)?$/.test(bare)
    || /^thank you( so much)?$/.test(bare)) {
    if (BAD_NEWS_RE.test(prevBare)
      || /\b(your fault|because of you|now look)\b/.test(prevBare)) {
      return result('sarcasm', 0.8, ['thanks-after-harm'],
        { valence: -0.4 });
    }
    return result('compliment', 0.85, ['gratitude'], { valence: 0.8 });
  }
  if (/^(sure|fine|whatever|ok sure|yeah sure)$/.test(bare)) {
    if (prevWasQuestion || /\b(wanna|want to|come|join|play|help)\b/.test(prevBare)) {
      return result('continue', 0.8, ['agree-in-context'],
        { continuity: 'continue' });
    }
    if (BOAST_RE.test(prevBare) || ctx.priorIntent === 'brag') {
      return result('sarcasm', 0.8, ['sure-after-boast'],
        { valence: -0.2 });
    }
    if (bare === 'whatever') {
      return result('argument', 0.7, ['dismissive'],
        { valence: -0.4, mode: 'debate' });
    }
    return result('continue', 0.65, ['bare-agree'],
      { continuity: 'continue' });
  }
  // Playful insult vs real insult: laughter, a joke prior, or a
  // close-familiarity relationship flips it to tease. A stranger
  // saying the same words cold is an insult.
  const insultish = strong?.intent === 'insult'
    || /\b(shut up|i hate you|hate u|youre dumb|ur dumb|youre stupid|ur stupid|dumbass|idiot|clown)\b/.test(bare);
  if (insultish && (laugh || ctx.priorIntent === 'joke'
    || ctx.priorIntent === 'tease'
    || (familiar >= 0.7 && /\b(jk|playing|love you|bro)\b/.test(bare)))) {
    return result('tease', 0.88, ['playful-insult'],
      { valence: 0.2, mode: 'teasing' });
  }

  // --- Strong-signal legacy reads, mapped onto the taxonomy.
  if (strong) {
    const map = {
      insult: 'insult', rhetorical: 'rhetorical',
      farewell: 'farewell', confusion: 'confusion',
      accusation: 'argument', identity: 'question',
      botQuestion: 'question', stanceQuestion: 'question',
      appearance: 'question', religionIdentity: 'question',
      command: 'continue', request: 'question',
      joke: 'joke', stance: 'argument', selfStatement: 'continue'
    };
    const intent = map[strong.intent] ?? 'question';
    return result(intent, strong.confidence ?? 0.9,
      [...strong.signals, `legacy:${strong.intent}`],
      { topicAllowed: strong.topicAllowed });
  }

  // --- Greeting (incl. how-are-you; a greeting with a real
  // question attached is still greeting-first).
  if (/^(yo|hey|hi|hello|sup|wsg|wassup|whats up|what's up|hii+|heyy+|salam|salaam|asalamu alaikum|good (morning|afternoon|evening))( (bro|gang|chat|guys|yall|everyone|jarvis|cash|zo|jo))?[.!]*$/.test(bare)
    || /^(yo|hey|hi) (how are you|hru|how you been|wyd)\b/.test(bare)
    || /^(how are you|hru|how you doing|how you been|wyd|what you doing|what u doing)$/.test(bare)) {
    return result('greeting', 0.95, ['greeting'], { valence: 0.4 });
  }

  // --- Topic change / return: explicit pivots, and "what about X"
  // where X is new to the thread (change) vs known (return).
  const pivot = bare.match(/^(anyway|anyways|btw|by the way|new topic|switching topics|on another note|unrelated|oh also|also)[:, ]+(.+)$/);
  if (pivot) {
    return result('topic-change', 0.9, ['explicit-pivot'],
      { continuity: 'topic-change' });
  }
  const backTo = bare.match(/^(back to|return to|go back to) (.+)$/);
  if (backTo) {
    const known = (ctx.previousTopics ?? [])
      .some((t) => backTo[2].includes(String(t).toLowerCase()));
    return result('topic-change', 0.9, ['topic-return'],
      { continuity: known ? 'return' : 'topic-change' });
  }
  const whatAbout = bare.match(/^what about (.+?)[?]?$/);
  if (whatAbout && ctx.topic) {
    const target = whatAbout[1];
    const known = target.includes(String(ctx.topic).toLowerCase())
      || (ctx.previousTopics ?? [])
        .some((t) => target.includes(String(t).toLowerCase()))
      || (ctx.entities ?? []).some((e) =>
        target.includes(String(e.text ?? e).toLowerCase()));
    if (!known) {
      return result('topic-change', 0.82, ['what-about-new'],
        { continuity: 'topic-change' });
    }
    return result('continue', 0.8, ['what-about-known'],
      { continuity: 'return' });
  }

  // --- Continue: prompts to keep going, acks inside a thread,
  // short answers to the bot's open question, story reactions.
  if (/^(go on|continue|keep going|and then|then what|what then|tell me more|say more|more|elaborate|finish|finish that|im listening|listening|and|so|then|mhm|uh huh|yeah|yea|yep|fr|real|true|facts|exactly|right|ok|okay|aight|bet|word|valid|ong|makes sense|fair|nah|no|nope|not really)$/.test(bare)) {
    return result('continue', 0.9, ['continue-cue'],
      { continuity: 'continue', needsAnswer: false });
  }
  if (laugh && words.filter((w) => !LAUGH_RE.test(w)).length === 0) {
    return result('joke', 0.8, ['laugh-reaction'], { valence: 0.7 });
  }
  if (ctx.openQuestions.length && !question && words.length <= 8
    && !/\b(bye|gn|later)\b/.test(bare)) {
    return result('continue', 0.78, ['answers-open-question'],
      { continuity: 'continue', needsAnswer: false });
  }

  // --- Advice / decision: worth-it, should-i, recommend, X or Y
  // purchase. A resolved reference makes it advice, not a generic
  // question ("you think it's worth it?" about the pc/5080).
  if (/\b(should i|what should i|worth it|is it worth|recommend|advice|help me decide|which (one )?should|better to|or should i)\b/.test(bare)
    || (question && (ctx.references ?? []).length
      && /\b(worth|buy|get|upgrade|pick|choose)\b/.test(bare))) {
    return result('advice', 0.9, ['decision-advice'],
      { seriousness: 0.65, needsAnswer: true });
  }

  // --- Hypothetical / spontaneous play.
  if (/^(what if|imagine|suppose|hypothetically|if you could|would you rather|picture this)\b/.test(bare)
    || /\b(what if|would you rather)\b/.test(bare)) {
    return result('hypothetical', 0.9, ['hypothetical'],
      { mode: 'spontaneous' });
  }

  // --- Venting: complaint/rant energy, no real question.
  if (/\b(i need to vent|venting|rant|im so done|i am so done|everything sucks|worst day|i give up|so tired of|fed up|sick of|pissed me off|annoying asf|i hate (school|work|this|everything|my job|homework))\b/.test(bare)
    || (words.length >= 18 && /\b(hate|annoying|stupid|trash|sucks|worst|never|always)\b/.test(bare)
      && !question)) {
    return result('venting', 0.88, ['venting'],
      { seriousness: 0.75, valence: -0.7, needsAnswer: false });
  }
  if (/\b(im|i am|feeling) (so )?(sad|down|depressed|lonely|miserable|anxious|stressed|overwhelmed)\b/.test(bare)
    || /\b(bad day|rough day|awful day|terrible day|today (has been|was|is) (awful|terrible|rough|bad|trash)|i miss (him|her|them|you))\b/.test(bare)) {
    return result('venting', 0.85, ['low-mood'],
      { seriousness: 0.8, valence: -0.7, needsAnswer: false });
  }

  // --- Story: narrative framing or a past-tense sequence.
  if (/^(story time|so yesterday|so today|so last night|let me tell you|you wont believe|you won't believe|guess what happened|one time|back when)\b/.test(bare)
    || (words.length >= 14
      && /\b(then|after that|and then|suddenly|next thing)\b/.test(bare)
      && /\b(was|went|got|said|saw|did|happened)\b/.test(bare))) {
    return result('story', 0.88, ['story'], { needsAnswer: false });
  }

  // --- Brag: self-flex, achievement announcement.
  if (/\b(i just|just) (hit|won|got|passed|aced|clutched|dropped|bought|copped)\b/.test(bare)
    || /\b(im him|i am him|too easy|nobody better|undefeated|carried (the|my) (team|game)|look at my|check my (stats|setup|fit))\b/.test(bare)
    || /^(lets go+|let's go+|we won|i won|finally got)\b/.test(bare)) {
    return result('brag', 0.88, ['brag'], { valence: 0.8 });
  }

  // --- Flirt vs compliment: affection/attraction directed at the
  // bot or a person, beyond praise of a thing/achievement.
  if (/\b(youre cute|ur cute|youre fine|ur fine|youre hot|date me|be mine|miss you|love you|kiss|marry me|my type|beautiful|handsome|pretty girl|fine shyt|rizz)\b/.test(bare)
    && !/\b(jk|playing)\b/.test(bare)) {
    return result('flirt', 0.85, ['flirt'], { valence: 0.7 });
  }
  if (/\b(good job|well done|proud of you|youre (so |actually )?(smart|funny|talented|goated|valid|real|cool|hilarious)|ur (so |actually )?(smart|funny|talented|goated|valid|real|cool|hilarious)|nice (one|work|shot|play|fit|setup)|clean (fit|setup|shot)|respect|w (take|play|move)|big w)\b/.test(bare)) {
    return result('compliment', 0.88, ['compliment'],
      { valence: 0.8 });
  }

  // --- Tease: playful roast markers without a hard insult.
  if (/\b(nice try|skill issue|get good|git gud|imagine (losing|missing|being)|bro really|you really thought|sit down|stay mad|cope|mald|ratio|skill diff|diff)\b/.test(bare)) {
    return result('tease', 0.85, ['tease'], { valence: 0.1 });
  }

  // --- Joke: setups, puns, explicit joke framing.
  if (/^(knock knock|why did the|what do you call|how many .* does it take|joke:|hear (the|this) one)\b/.test(bare)
    || /\b(tell me a joke|say something funny|make me laugh)\b/.test(bare)) {
    return result('joke', 0.9, ['joke-setup'], { valence: 0.6 });
  }

  // --- Sarcasm markers without prior-turn help.
  if (/\b(just what i needed|great,? another|oh (great|wonderful|perfect|fantastic)|yeah (sure|ok|right) (buddy|bro)?|wow (so|very) (cool|smart|impressive)|thanks for nothing|real smooth|genius move|10\/10 would)\b/.test(bare)
    || /^(oh great|oh wonderful|oh perfect)[.!]*$/.test(bare)) {
    return result('sarcasm', 0.85, ['sarcasm-marker'],
      { valence: -0.3 });
  }

  // --- Argument: disagreement, challenge, counterclaim.
  if (/^(no|nah) (youre|ur|you are) wrong\b/.test(bare)
    || /\b(thats cap|that is cap|prove it|debate me|youre wrong|ur wrong|disagree|not true|cap\b|no way|thats not (right|true|how)|actually no|hard disagree)\b/.test(bare)
    || (/\bwhy\b/.test(bare) && ctx.priorIntent === 'argument')) {
    return result('argument', 0.87, ['argument'],
      { valence: -0.4, mode: 'debate' });
  }
  if (words.length >= 10 && /\b(because|the thing is|actually|in reality|people forget|nobody talks about)\b/.test(bare)
    && (ctx.topic || ctx.priorIntent === 'argument')) {
    return result('argument', 0.72, ['counterclaim'],
      { mode: 'debate' });
  }

  // --- Factual vs opinion question: who/what/when/how-many with
  // a concrete subject and no opinion markers is factual; "what
  // do you think / do you like" is a plain (opinion) question.
  if (question) {
    if (/\b(what do you think|do you think|u think|your opinion|do you like|do you fw|rate|rank|better|worse|favorite|favourite)\b/.test(bare)) {
      return result('question', 0.88, ['opinion-question'],
        { needsAnswer: true });
    }
    if (/^(who|what|when|where|how many|how much|how old|how long|which year|what year|what is|whats|what's|define|explain)\b/.test(bare)
      || /\b(who won|when did|when is|how many|how much (is|does|did)|capital of|meaning of|what does .* mean)\b/.test(bare)) {
      return result('factual', 0.87, ['factual-question'],
        { seriousness: 0.5, needsAnswer: true });
    }
    if (/^why\b/.test(bare) && (ctx.previousText || ctx.topic)) {
      return result('question', 0.82, ['why-followup'],
        { continuity: 'continue', needsAnswer: true });
    }
    return result('question', 0.8, ['question'],
      { needsAnswer: true });
  }

  // --- Indirect question: statement that invites an answer
  // ("i dont know if i should...", "kinda want a new pc but idk").
  if (/\b(idk|i dont know|not sure|kinda want|thinking about|been thinking|wondering)\b/.test(bare)) {
    return result('advice', 0.68, ['indirect-question'],
      { seriousness: 0.55, needsAnswer: true,
        alternatives: [{ intent: 'continue', confidence: 0.35 }] });
  }

  // Long substantive statement inside a thread = developing the
  // topic (argument/story by shape already handled); short one =
  // casual continue. Neither is a fresh Q&A prompt.
  if (words.length >= 12) {
    return result(ctx.topic ? 'argument' : 'story', 0.6,
      ['substantive-statement'], { needsAnswer: false });
  }
  return result('continue', 0.55, ['casual-statement'],
    { continuity: ctx.topic ? 'continue' : null,
      needsAnswer: false });
}

// ----------------------------------------------------------------
// Response necessity — knowing when NOT to speak.
//
// A bot that answers every message is a Q&A machine in the room;
// a bot that never speaks is furniture. This reads who the
// message is for and how the room is flowing:
//
//   direct question to bot        -> speak (fast)
//   greeting to bot               -> speak
//   distress (any audience)       -> speak, supportive
//   rhetorical to room            -> react-only / silence
//   joke in room                  -> react-only
//   venting not directed at bot   -> silence (or react if engaged)
//   fast human flow, not addressed-> silence (don't interrupt)
//   room talk, bot not engaged    -> silence
//   story told to bot             -> speak (build, don't just react)
//   bot just spoke + room moving  -> silence unless addressed
//
// context: classifyIntent context plus {
//   addressedToBot / directedAtBot / isReplyToBot, names,
//   humanRate (msgs/min), humanTurnsSinceBot, lastBotAt, now,
//   botEngaged (bot is part of this thread), intent (precomputed
//   classifyIntent result or string)
// }
// Returns { action: 'speak'|'silence'|'react-only', speak,
//   confidence, reason, reasons, delayMs, intent, mode }.
// delayMs is follow-up timing guidance: direct = near-instant,
// venting/story = a human pause, room openings = wait to see if
// a human takes it first.
// ----------------------------------------------------------------

export function responseNecessity(text, context = {}) {
  const ctx = normalizeIntentContext(context);
  const classified = context?.intent && typeof context.intent === 'object'
    ? context.intent
    : classifyIntent(text, {
      ...ctx,
      intent: typeof context?.intent === 'string'
        ? context.intent : undefined
    });
  const intent = typeof context?.intent === 'string'
    ? context.intent : classified.intent;
  const bare = tokenizeWords(String(text ?? '')).join(' ');
  const names = [].concat(ctx.names ?? [])
    .flatMap((n) => tokenizeWords(n));
  const named = names.some((n) => bare.split(' ').includes(n));
  const addressed = Boolean(context?.addressedToBot
    ?? context?.directedAtBot ?? ctx.directedAtBot
    ?? context?.isReplyToBot ?? named
    ?? classified.directedAtBot);
  const humanRate = context?.humanRate ?? ctx.humanRate ?? null;
  const humanTurns = context?.humanTurnsSinceBot
    ?? ctx.humanTurnsSinceBot ?? null;
  const fastFlow = (humanRate != null && humanRate >= 3)
    || (humanTurns != null && humanTurns >= 4);
  const botJustSpoke = context?.lastBotAt != null
    && (context?.now ?? Date.now()) - context.lastBotAt < 8_000;
  const engaged = Boolean(context?.botEngaged ?? ctx.botEngaged
    ?? ctx.topic ?? ctx.openQuestions.length);

  const decide = (action, confidence, reason, delayMs) => ({
    action, speak: action === 'speak', confidence, reason,
    reasons: [reason], delayMs, intent,
    mode: classified.mode ?? conversationMode(intent, ctx)
  });

  if (intent === 'distress') {
    return decide('speak', 0.97, 'distress-always-answered', 600);
  }
  if (addressed && classified.needsAnswer) {
    return decide('speak', 0.96, 'direct-question', 400);
  }
  if (addressed && ['greeting', 'compliment', 'insult', 'tease',
    'flirt', 'argument', 'accusation', 'farewell', 'confusion']
    .includes(intent)) {
    return decide('speak', 0.92, 'addressed-to-bot', 500);
  }
  if (intent === 'rhetorical') {
    return addressed
      ? decide('speak', 0.85, 'rhetorical-at-bot', 700)
      : decide('react-only', 0.85, 'rhetorical-room', 0);
  }
  if (intent === 'venting') {
    if (addressed || engaged) {
      return decide('speak', 0.88, 'venting-engaged', 1600);
    }
    return decide('silence', 0.85, 'venting-not-directed', 0);
  }
  if (fastFlow && !addressed) {
    return decide('silence', 0.9, 'fast-human-flow', 0);
  }
  if (botJustSpoke && !addressed && humanTurns != null
    && humanTurns >= 2) {
    return decide('silence', 0.82, 'dont-double-text-room', 0);
  }
  if (intent === 'joke' && !addressed) {
    return decide('react-only', 0.85, 'joke-in-room', 0);
  }
  if (intent === 'greeting' && !addressed) {
    return decide(fastFlow ? 'silence' : 'react-only', 0.8,
      'greeting-to-room', 0);
  }
  if (intent === 'story') {
    return addressed || engaged
      ? decide('speak', 0.88, 'story-engaged', 1400)
      : decide('react-only', 0.8, 'story-in-room', 0);
  }
  if (classified.needsAnswer && !addressed) {
    // Question to the room: wait, let a human take it; speak only
    // if the bot is the engaged thread partner.
    return engaged && !fastFlow
      ? decide('speak', 0.75, 'question-engaged-thread', 2500)
      : decide('silence', 0.8, 'question-to-room', 0);
  }
  if (addressed) return decide('speak', 0.85, 'addressed-to-bot', 600);
  if (engaged && ['continue', 'brag', 'sarcasm'].includes(intent)
    && !fastFlow) {
    return decide('speak', 0.7, 'engaged-thread-continue', 1200);
  }
  return decide('silence', 0.78, 'room-talk-not-addressed', 0);
}

// Alias under the participation name for callers that think in
// room-participation terms rather than necessity terms.
export const participationGuidance = responseNecessity;

// ----------------------------------------------------------------
// Sarcasm, end to end: detect -> non-literal intent -> playful
// guidance. The failure this kills: "oh great, ranked again"
// answered literally ("glad you're excited!") or defensively.
// sarcasmRead returns the literal reading it must NOT use, the
// intent to actually serve (sarcasm, played as tease/joke), and
// the response guidance for the generator.
// ----------------------------------------------------------------
const LITERAL_READINGS = [
  [/^(yeah right|yea right|sure|oh sure|right)$/, 'affirm'],
  [/^(nice|great|wow|amazing|perfect|lovely|wonderful|fantastic)$/,
    'compliment'],
  [/^thanks/, 'gratitude'],
  [/\b(genius|brilliant|real smooth|10\/10)\b/, 'compliment']
];

export function sarcasmRead(text, context = {}) {
  const classified = classifyIntent(text, context);
  const bare = tokenizeWords(String(text ?? ''))
    .map((t) => t.replace(/'/g, '')).join(' ');
  const literalIntent = LITERAL_READINGS
    .find(([re]) => re.test(bare))?.[1] ?? null;
  const isSarcasm = classified.intent === 'sarcasm';
  return {
    isSarcasm,
    confidence: isSarcasm ? classified.confidence : 0,
    // Serve it as banter, never as the surface words.
    intent: isSarcasm ? 'sarcasm' : classified.intent,
    playAs: isSarcasm ? 'tease' : classified.intent,
    mode: isSarcasm ? 'teasing' : classified.mode,
    literalIntent,
    literal: false,
    signals: classified.signals,
    guidance: isSarcasm
      ? responseGuidanceFor('sarcasm')
      : classified.responseGuidance,
    classified
  };
}

// ----------------------------------------------------------------
// Social decision for the unified pipeline: one call that says
// whether to speak, who owns the conversation right now, what
// not to repeat, and (given a candidate) whether contributing it
// adds anything. Duck-typed over thread state (structureHistory /
// followUps / usedOpeners / replyHistory / runningJokes) so this
// module stays import-light for the pipeline.
// ----------------------------------------------------------------

export function conversationOwnership(context = {}) {
  const ctx = normalizeIntentContext(context);
  const thread = context?.thread ?? null;
  const addressed = Boolean(context?.addressedToBot
    ?? context?.directedAtBot ?? context?.isReplyToBot);
  const humanTurns = context?.humanTurnsSinceBot ?? null;
  const humanRate = context?.humanRate ?? null;
  const botQuestionOpen = (thread?.unansweredQuestions ?? [])
    .some((q) => q.by === 'bot') || ctx.openQuestions.length > 0;
  const userQuestionOpen = (thread?.unansweredQuestions ?? [])
    .some((q) => q.by === 'user');

  if (addressed || userQuestionOpen) {
    return { owner: 'bot', handoff: 'take', confidence: 0.9,
      reason: addressed ? 'addressed-to-bot' : 'user-question-open' };
  }
  if ((humanRate != null && humanRate >= 3)
    || (humanTurns != null && humanTurns >= 4)) {
    return { owner: 'room', handoff: 'yield', confidence: 0.9,
      reason: 'fast-human-flow' };
  }
  if (botQuestionOpen) {
    return { owner: 'user', handoff: 'wait', confidence: 0.85,
      reason: 'bot-question-awaiting-answer' };
  }
  if (thread?.ended) {
    return { owner: 'user', handoff: 'wait', confidence: 0.85,
      reason: 'conversation-ended' };
  }
  if (ctx.topic || thread?.topic) {
    return { owner: 'shared', handoff: 'share', confidence: 0.7,
      reason: 'engaged-thread' };
  }
  return { owner: 'room', handoff: 'wait', confidence: 0.65,
    reason: 'not-engaged' };
}

// What the next reply must not repeat, read off thread state:
// openers, structures, follow-ups already asked, and a running
// joke that has been used enough for now.
export function duplicatePreventionHints(threadOrContext = {}) {
  const thread = threadOrContext?.thread ?? threadOrContext ?? {};
  const avoidOpeners = [...new Set(thread.usedOpeners ?? [])].slice(-6);
  const shapes = thread.structureHistory ?? [];
  const shapeCounts = {};
  for (const shape of shapes.slice(-5)) {
    shapeCounts[shape] = (shapeCounts[shape] ?? 0) + 1;
  }
  const avoidStructures = Object.entries(shapeCounts)
    .filter(([, count]) => count >= 2).map(([shape]) => shape);
  if (shapes.length >= 2
    && shapes[shapes.length - 1] === shapes[shapes.length - 2]
    && !avoidStructures.includes(shapes[shapes.length - 1])) {
    avoidStructures.push(shapes[shapes.length - 1]);
  }
  const avoidFollowUps = (thread.followUps ?? [])
    .map((f) => f.text ?? f.key).filter(Boolean).slice(-6);
  const joke = (thread.runningJokes ?? [])[0];
  const avoidPhrases = joke && joke.count >= 4 ? [joke.phrase] : [];
  const hints = [];
  if (avoidOpeners.length) hints.push(`avoid openers: ${avoidOpeners.join('/')}`);
  if (avoidStructures.length) hints.push(`vary structure, avoid: ${avoidStructures.join(', ')}`);
  if (avoidFollowUps.length) hints.push('do not re-ask follow-ups already asked');
  if (avoidPhrases.length) hints.push(`running joke "${avoidPhrases[0]}" is played out for now`);
  return { avoidOpeners, avoidStructures, avoidFollowUps,
    avoidPhrases, hints };
}

const GENERIC_CONTRIBUTIONS = [
  /^((lol|haha|lmao|fr|real|true|facts|yeah|nah|damn|wow|oh|bet|valid|same|mood|bro|ong|deadass) ?)+[.!]*$/,
  /\b(thats interesting|that is interesting|good point|i see|makes sense|fair enough|true that|real talk)\b/,
  /^(what about you|how about you|and you|wyd|anything else)[?]?$/
];
const contentTokenSet = (text) => new Set(tokenizeWords(text)
  .filter((t) => t.length >= 3
    && !['the', 'and', 'that', 'this', 'you', 'your', 'with', 'for',
      'are', 'was', 'just', 'like', 'really', 'lol', 'lmao', 'haha',
      'bro', 'fr', 'yeah', 'nah', 'damn', 'wow', 'bet', 'ong']
      .includes(t)));

// Autonomous contribution evaluation: does this candidate add
// anything — new information, humor, a callback, a real question
// — or is it noise the room does not need? Score 0..1 with the
// component breakdown, so the pipeline can threshold and log why.
export function contributionValue(candidate, context = {}) {
  const text = String(candidate ?? '').trim();
  const ctx = normalizeIntentContext(context);
  const thread = context?.thread ?? null;
  const bare = text.toLowerCase();
  const tokens = contentTokenSet(text);
  const reasons = [];
  const components = { newInfo: 0, humor: 0, callback: 0,
    question: 0, relevance: 0 };
  const penalties = { generic: 0, repetition: 0, interruption: 0,
    lengthMismatch: 0 };
  if (!text) {
    return { score: 0, verdict: 'skip', components, penalties,
      reasons: ['empty'] };
  }

  // Relevance + new information: shares the thread's subject but
  // brings tokens the thread has not already used.
  const topicTokens = contentTokenSet([
    ctx.topic ?? thread?.topic ?? '',
    ...(ctx.entities ?? thread?.entities ?? [])
      .map((e) => e.text ?? e),
    thread?.focusEntity ?? ''
  ].join(' '));
  const priorTokens = contentTokenSet([
    ...(thread?.replyHistory ?? []).map((r) => r.preview ?? ''),
    thread?.botLastClaim ?? '', ctx.previousText ?? ''
  ].join(' '));
  const sharedTopic = [...tokens].filter((t) => topicTokens.has(t));
  const fresh = [...tokens].filter((t) => !priorTokens.has(t));
  if (sharedTopic.length) {
    components.relevance = Math.min(1, 0.5 + sharedTopic.length * 0.25);
    reasons.push(`on-topic: ${sharedTopic.join('/')}`);
  } else if (!topicTokens.size) {
    components.relevance = 0.4;
  }
  const specifics = (text.match(/\d+/g) ?? []).length
    + (/\b(because|actually|specifically|instead|compared|percent|fps|ms)\b/.test(bare) ? 1 : 0);
  components.newInfo = Math.min(1,
    (tokens.size ? fresh.length / tokens.size : 0) * 0.7
    + Math.min(0.3, specifics * 0.15));
  if (components.newInfo >= 0.6) reasons.push('brings new information');

  if (LAUGH_RE.test(bare) || /\b(skill issue|cooked|diff|ratio|cope)\b/.test(bare)) {
    components.humor = 0.7;
    reasons.push('humor/playful');
  }
  const joke = (thread?.runningJokes ?? [])[0];
  const earlierTopic = (thread?.previousTopics ?? [])
    .find((t) => t !== (ctx.topic ?? thread?.topic)
      && bare.includes(String(t).toLowerCase()));
  if ((joke && bare.includes(joke.phrase)) || earlierTopic) {
    components.callback = 0.9;
    reasons.push(`callback: ${joke?.phrase ?? earlierTopic}`);
  }
  if (text.endsWith('?')) {
    const genericQ = GENERIC_CONTRIBUTIONS
      .some((re) => re.test(bare.replace(/\?$/, '').trim()));
    components.question = genericQ ? 0.1
      : sharedTopic.length || tokens.size >= 4 ? 0.85 : 0.45;
    if (components.question >= 0.8) reasons.push('specific question');
  }

  if (GENERIC_CONTRIBUTIONS.some((re) => re.test(bare))) {
    penalties.generic = 0.45;
    reasons.push('generic filler');
  }
  // Repetition vs what the bot already sent in this thread.
  let worstOverlap = 0;
  for (const entry of thread?.replyHistory ?? []) {
    const prior = new Set(entry.tokens ?? contentTokenSet(entry.preview));
    if (!prior.size || !tokens.size) continue;
    const shared = [...tokens].filter((t) => prior.has(t)).length;
    // Candidate coverage: a long reply building on a short prior
    // is development, not repetition; a candidate wholly inside
    // a prior reply is.
    worstOverlap = Math.max(worstOverlap, shared / tokens.size);
  }
  if (worstOverlap >= 0.6) {
    penalties.repetition = Math.min(0.6, worstOverlap * 0.7);
    reasons.push('repeats an earlier reply');
  }
  const addressed = Boolean(context?.addressedToBot
    ?? context?.directedAtBot);
  if (!addressed && ((context?.humanRate ?? 0) >= 3
    || (context?.humanTurnsSinceBot ?? 0) >= 4)) {
    penalties.interruption = 0.4;
    reasons.push('would interrupt fast human flow');
  }
  const intentName = typeof context?.intent === 'string'
    ? context.intent : context?.intent?.intent ?? null;
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (['greeting', 'farewell', 'tease', 'joke', 'sarcasm']
    .includes(intentName) && wordCount > 30) {
    penalties.lengthMismatch = 0.3;
    reasons.push('paragraph for a short beat');
  }

  const positive = components.newInfo * 0.3 + components.humor * 0.18
    + components.callback * 0.18 + components.question * 0.18
    + components.relevance * 0.16;
  const penalty = Object.values(penalties)
    .reduce((sum, value) => sum + value, 0);
  const score = Math.round(Math.min(1, Math.max(0,
    positive + 0.18 - penalty)) * 100) / 100;
  return {
    score,
    verdict: score >= 0.55 ? 'contribute'
      : score >= 0.35 ? 'maybe' : 'skip',
    components, penalties, reasons
  };
}
export const evaluateContribution = contributionValue;

// One social decision for the unified pipeline. Pass `candidate`
// in context to also get its contribution evaluation; the
// necessity decision can veto a high-value candidate in fast
// flow, and a low-value candidate can veto speaking at all.
export function socialDecision(text, context = {}) {
  const necessity = responseNecessity(text, context);
  const ownership = conversationOwnership(context);
  const duplicateHints = duplicatePreventionHints(context);
  const sarcasm = sarcasmRead(text, context);
  const contribution = context?.candidate
    ? contributionValue(context.candidate, {
      ...context, intent: necessity.intent
    })
    : null;
  let action = necessity.action;
  let reason = necessity.reason;
  if (action === 'speak' && contribution?.verdict === 'skip'
    && necessity.intent !== 'distress'
    && !context?.addressedToBot) {
    action = 'silence';
    reason = 'low-value-contribution';
  }
  return {
    action, speak: action === 'speak', reason,
    delayMs: necessity.delayMs,
    intent: necessity.intent, mode: necessity.mode,
    necessity, ownership, duplicateHints, sarcasm,
    guidance: sarcasm.guidance, contribution
  };
}
