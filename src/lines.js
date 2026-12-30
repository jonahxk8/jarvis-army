// Local slang brain — pure, no I/O, no LLM needed.
//
// Why this exists: every reply used to depend on an external LLM. If
// the endpoint/key was wrong or down, think() threw and the bots said
// nothing at all. This module is the floor: a combinatorial line bank
// (openers x cores x tails, per category) seeded per bot, so each bot
// has its own voice and can pull 1000+ unique lines without repeating
// itself inside a 100+ line window. brain.js uses it whenever the LLM
// is absent or fails; autopilot banter uses it directly.
//
// Slang rules: how people actually type in a group chat — short,
// lowercase, imperfect, slang only when it fits the bot saying it.
// Anti-corny: no assistant voice, no motivational posters, no
// Hallmark support lines, no forced slang in every message. Sad /
// venting still gets support, just real ("damn. you good?").
//
// Who a bot IS lives in personality.js (archetypes, traits, drift);
// this file is what it says. profileFor is kept as the old name for
// personalityFor so existing callers keep working.

import { EXTRA_BANKS } from './lines-extra.js';
import {
  ARCHETYPES, containsProfanity, personalityFor, styleLine
} from './personality.js';
import { detectNiche, nicheBanter, nicheLine, trendChance } from './trends.js';
import { hashSeed, seededRng } from './util.js';
import { cleanTopicWords, isNonTopicWord } from './safety.js';
import { MEANING_FIRST_CATEGORIES, detectIntent } from './intent.js';
import { religionReplySync } from './religion.js';

export { hashSeed, seededRng };
export {
  ARCHETYPES, ARCHETYPE_IDS, BANTER_ROLES, HUMOR_STYLES, LENGTHS,
  NUMERIC_TRAITS, TYPING_STYLES, describePersonality, normalizeDrift,
  normalizePersonality, personalityFor, personalityPrompt,
  rerollPersonality, setPersonalityTrait, styleLine
} from './personality.js';

// Answers to a sincere question about whether this is a bot or a person.
// Every line admits it; none dodges. Keep playful, never deceptive.
export function isSincereBotQuestion(text) {
  const t = expandAbbreviations(String(text)).toLowerCase()
    .replace(/[?!.,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(\w+ )?(are|r) (you|u) (a |an )?(bot|ai|real|human|robot|app)( or what)?$/.test(t)
    || /^(are|r) (you|u) (even )?(real|a real person)$/.test(t)
    || /^(r|are) (u|you) ai( be honest)?$/.test(t);
}

export const HONEST_IDENTITY = [
  'yeah, im a bot', 'bot. yes', 'honest answer: a bot',
  'software, not a person. still me though', 'not human, no',
  'a bot. ask whatever u want'
];

export function profileFor(bot) {
  return personalityFor(bot);
}

// Openers/tails are seasoning, not the meal: whether they appear at
// all scales with the bot's slang density, and address-word openers
// (bro/chat/twin) only come from bots whose address word that is.
const OPENERS = [
  '', 'yo', 'aye', 'ngl', 'lowkey', 'deadass', 'bro', 'nah',
  'wait', 'honestly', 'ok but', 'listen', 'no way', 'damn', 'hmm',
  'aight', 'i mean', 'chat', 'twin', 'hold on', 'look', 'anyways',
  'yeah no', 'man', 'well', 'actually', 'oh', 'lol', 'ok so', 'so',
  'right', 'eh', 'huh', 'no because', 'ok', 'yeah', 'nah wait',
  'wait actually', 'hmm ok', 'oh wait', 'wait no', 'okay so',
  'so yeah', 'right so', 'well then', 'hm', 'thing is'
];
// Low-slang bots stick to these; the rest is for slang-heavy bots.
const MILD_OPENERS = new Set(['', 'yo', 'aye', 'nah', 'wait', 'honestly',
  'ok but', 'hmm', 'look', 'anyways', 'well', 'actually', 'oh', 'damn',
  'yeah no', 'man', 'listen', 'ok so', 'so', 'right', 'eh', 'huh', 'ok',
  'yeah', 'nah wait', 'wait actually', 'hmm ok', 'hold on']);

const TAILS = [
  '', 'fr', 'ngl', 'seriously', 'i swear', 'real', 'facts',
  'actually', 'no lie', 'trust', 'bro', 'chat', 'twin', 'idk',
  'though', 'honestly', 'whatever', 'rn', 'lol', 'smh', 'tho', 'man',
  'tbh', 'i guess', 'probably', 'maybe', 'or something', 'you know',
  'honestly though', 'or whatever', 'at least', 'i think',
  'for once', 'again'
];
const MILD_TAILS = new Set(['', 'real', 'though', 'honestly', 'idk', 'whatever', 'rn', 'lol', 'smh', 'tbh', 'i guess', 'probably', 'maybe', 'or something', 'you know', 'honestly though', 'or whatever']);
const ADDRESS_WORDS = new Set(['bro', 'chat', 'twin', 'gang', 'bestie']);
// Cores starting with these never get an opener stacked in front.
const OPENER_SUPPRESSED = new Set(['yo', 'aye', 'ok', 'nah', 'wait', 'listen', 'damn', 'hmm', 'hey', 'hi', 'sup', 'wsg']);

// Category cores. Short, talkable, combinable with openers/tails.
// {topic} and {name} slots are filled when available.
const BANKS = {
  greeting: [
    'yo', 'hey', 'wsg', 'sup', 'whats up', 'u good?', 'yo whats good',
    'hey whats up', 'oh hey', 'yo yo', 'what', 'yeah?', 'you alive',
    'where you been', 'hey u good', 'yo u good', 'whats good', 'hi',
    'oh hi', 'sup sup', 'youre alive', 'hey stranger', 'whats new'
  ],
  howAreYou: [
    'chillin u', 'nm u', 'im good u', 'fine u', 'tired u', 'eh u',
    'alive u', 'good u', 'im straight u', 'cant complain u',
    'im aight, you?', 'surviving, you?', 'half asleep, you?',
    'im good, wbu', 'chillin, wbu', 'nothing much, you?',
    'im here, you good?', 'awake unfortunately, you?'
  ],
  agree: [
    'facts', 'nah you right', 'real', 'yeah agreed', 'thats what im saying',
    'exactly bro', 'you get it', 'finally someone said it', 'yeah thats true',
    'yeah what he said', 'thats the one', '100 percent',
    'ok you might be right', 'fair enough', 'ok that one was right',
    'thats actually true', 'no argument here', 'we on the same page',
    'correct unfortunately', 'yeah thats real', 'agreed and moving on'
  ],
  disagree: [
    'nah thats not true', 'i dont know about that one', 'hard disagree',
    'you lost me there', 'that aint it', 'yeah no',
    'we not doing that', 'thats a wild take', 'im not buying it',
    'you reaching now', 'nah run that back', 'that take is just wrong',
    'i see the vision but no', 'thats where you lost me',
    'absolutely not bro', 'you tweaking', 'that sounds made up',
    'counterpoint: nah', 'we gotta talk about this take', 'nah nah nah'
  ],
  hype: [
    'thats huge', 'thats what im talking about', 'we won', 'thats a win',
    'thats actually huge', 'you did that', 'no way thats clean',
    'we might actually be back', 'okay that was actually clean', 'okay then',
    'thats tough', 'nah you actually did that', 'since when can you do that',
    'okay that was a run', 'we winning today', 'say it again',
    'thats actually good', 'okay i see you', 'the comeback is real',
    'thats how you do it', 'wait thats actually big'
  ],
  roast: [
    'you talk a lot for someone with that record', 'bold words, zero evidence',
    'your confidence is doing all the work', 'you built like a loading screen',
    'that take had no business being typed', 'you argue like the wifi is lagging',
    'loudest mouth here, least to say', 'you talk like you think youre the lead',
    'that was a lot of words for nothing', 'you got no presence and all the confidence',
    'you really said that with your whole chest', 'the delusion is impressive honestly',
    'you stay losing arguments to yourself', 'that opinion needs a helmet',
    'you type like you are speedrunning being wrong', 'bro thinks hes important here',
    'your takes come with a warning label', 'that was brave and incorrect',
    'you lost and still talking', 'confidence level: unearned'
  ],
  bored: [
    'same, chat is dead rn', 'we need drama or snacks', 'boredom is winning today',
    'somebody start something', 'im about to start talking to myself',
    'this silence is loud', 'we need a topic asap', 'drop a hot take or something',
    'im so bored i might do homework', 'entertain me chat', 'we really got nothing going on',
    'someone queue a game', 'chat is dead', 'im refreshing nothing at this point',
    'bored as hell rn', 'somebody start something', 'talk about anything, im begging',
    'this feels like a waiting room', 'somebody say something', 'we really got nothing to talk about huh'
  ],
  gaming: [
    'queue up then', 'one more game never means one', 'we running it back',
    'that lobby was not ready for us', 'my aim said not today',
    'ranked is a horror game', 'we got sold by matchmaking', 'carry me im begging',
    'that clutch was personal', 'lag is my final boss', 'we do not talk about that round',
    'controller diff honestly', 'i was doing fine till i wasnt', 'that play was actually nasty',
    'we need a rematch asap', 'my ping is terrible', 'that loss hurt my soul',
    'win streak starts now, trust', 'somebody clip that', 'we got robbed and you know it'
  ],
  food: [
    'now im hungry, thanks', 'food run when', 'that sounds good as hell rn',
    'i could eat that every day', 'snacks solve most problems', 'we need wings immediately',
    'that meal would fix my whole mood', 'dont talk about food, im starving',
    'leftovers at midnight again', 'that combo actually works',
    'im ordering, who wants in', 'food coma incoming', 'that plate did not stand a chance',
    'hunger is making decisions for me', 'that snack never misses',
    'i need a bite of that', 'kitchen raid', 'that sounds like a cheat meal',
    'eat first, talk later'
  ],
  money: [
    'money talk makes me itchy', 'we need money', 'thats rent money bro',
    'my wallet just flinched', 'rich in spirit, broke in real life', 'that price is disrespectful',
    'we budgeting or not', 'payday cant come fast enough', 'thats a want not a need',
    'im saving by not looking', 'broke and it shows', 'that deal is actually good',
    'money gone before it arrived', 'we need money that actually shows up', 'thats expensive for no reason',
    'my bank app judges me', 'one day. maybe', 'thats a future me problem',
    'spending money i dont have yet', 'the grind is grinding me'
  ],
  schoolWork: [
    'school is draining my battery', 'that assignment can wait, probably', 'work got me in a headlock',
    'deadline again', 'i studied by osmosis', 'that class is a sleep aid',
    'my brain clocked out hours ago', 'homework can wait till its due in an hour', 'that shift was brutal',
    'we surviving the week somehow', 'group project means i do everything', 'that exam humbled me',
    'coffee is the only reason im awake', 'i need a weekend from my weekend', 'that meeting couldve been a text',
    'studying last minute is a lifestyle', 'my schedule is fighting me', 'that grade is between me and god',
    'work life balance my ass', 'we just gotta get through today'
  ],
  lateNight: [
    'its too late to be making decisions', 'sleep schedule is ruined', '3am thoughts hitting again',
    'we should be asleep rn', 'up again huh', 'my brain wont shut up', 'tomorrow me is gonna be mad',
    'one more scroll, famous last words', 'the night is when chat gets real', 'im tired but wired',
    'sleep is a suggestion at this point', 'we up too late again', 'midnight snacks calling my name',
    'my eyes are burning but im here', 'late night vc', 'we gotta fix this schedule someday',
    'dark outside, thoughts loud', 'insomnia again', 'bed is right there and im ignoring it',
    'night shift in the group chat'
  ],
  takes: [
    'hot take: most people just follow the crowd', 'unpopular opinion, mornings are a scam',
    'loyal people are rare and it shows fast', 'take: being early is overrated',
    'most arguments online are just boredom', 'people remember the embarrassing stuff forever, thats it',
    'confidence fixes half of everything, the other half is luck', 'the group chat sets the mood, always',
    'sleep fixes more than people admit', 'nobody is as busy as they claim',
    'good snacks fix bad days, thats just true', 'being mysterious is just being quiet',
    'everybody is winging it, everybody', 'the aux cord is a position of power',
    'timing beats effort sometimes', 'people show you who they are, believe them',
    'boring and consistent beats talented and lazy', 'first impressions are usually right, people just ignore them',
    'most drama starts with screenshots', 'saying less would fix half this chat'
  ],
  questionBack: [
    'what about you though', 'you tell me first', 'why you asking, what happened',
    'whats your take on it', 'you good though?', 'how you feeling about it',
    'what made you think of that', 'you tried it yet', 'whats the full story',
    'who told you that', 'you believe that fr?', 'what would you do',
    'rate it out of ten', 'you in or out', 'what now',
    'you eaten today?', 'when did that happen', 'you serious rn?',
    'whats stopping you', 'you want the honest answer or the nice one'
  ],
  banterOpen: [
    'yo {name} you awake', '{name} talk to me', 'aye {name}, hot take, go',
    '{name} you been quiet, suspicious', 'its dead in here, {name} say something',
    '{name} you alive or what', 'yo {name} we settling this now',
    '{name} tell them what you told me', 'somebody get {name} in here',
    '{name} you owe me a rematch', 'aye {name} whats up',
    '{name} say something', 'yo {name}, {topic}, thoughts',
    'we talking about {topic} today', '{name} defend yourself',
    'ok {name} explain yourself', '{name} you seeing this chat',
    'somebody wake {name} up', '{name} what happened', 'yo {name} dont hide'
  ],
  banterReply: [
    'nah you bugging {name}', 'ok {name}', '{name} always got something to say',
    'thats crazy coming from you', 'you would say that', 'ok and? keep going',
    '{name} thinks hes that guy', 'we not letting that slide', 'ok that was good, ill give you that',
    'thats not true and you know it', 'nah tell the truth {name}', 'you stay starting stuff',
    'im listening, unfortunately', 'that take needs supervision', 'you right and i hate it',
    '{name} got jokes today', 'we arguing about this again?', 'you love drama bro',
    'fine, you win this round', 'dont make me pull up receipts'
  ],
  reactLaugh: [
    'im crying', 'nah thats actually funny', 'bro stop', 'that sent me',
    'im dead', 'you stupid for that', 'that was foul', 'chat im wheezing',
    'nah you wrong for that one', 'that joke landed too hard', 'im in tears rn',
    'you cant say that', 'that was personal and funny', 'ok comedian',
    'that one hurt my ribs', 'we laughing but its true', 'stop im at work',
    'that timing was perfect', 'you need to be stopped', 'instant classic'
  ],
  reactSad: [
    'damn, you good?', 'thats rough, talk to me', 'im here, talk or dont, either way',
    'that sucks, no sugarcoating', 'shit. that bad huh', 'you dont gotta act fine in here',
    'rough day or rough month, be honest', 'talk about it or want me to distract you',
    'that hurt to hear', 'we got you. say the word', 'take your time with it',
    'thats a lot. im listening', 'thats fucked, you didnt deserve that', 'just get through today first',
    'cry if you need, nobody cares here', 'that aint fair at all', 'i want it to work out for you, genuinely',
    'go rest, we will be here being annoying later', 'yeah no, that would mess me up too', 'bad days included, we are still here'
  ],
  reactAngry: [
    'who we fighting', 'nah thats actually messed up', 'id be mad too',
    'they got you messed up', 'say the word, we pull up', 'thats foul behavior',
    'you got every right to be heated', 'breathe first, then we figure it out',
    'that would send me over the edge', 'disrespectful, plain and simple',
    'we not letting that go', 'they knew exactly what they did',
    'im mad on your behalf', 'thats crossing a line', 'vent it out, im here',
    'nah thats personal now', 'they owe you an apology minimum',
    'keep your cool, they want a reaction', 'yeah id be pissed too',
    'we handling it, dont worry'
  ],
  reactShock: [
    'WAIT WHAT', 'nah run that back', 'you lying', 'thats actually insane',
    'my jaw is on the floor', 'did not see that coming', 'i was not ready for that',
    'say that again slower', 'thats wild behavior', 'chat are we seeing this',
    'that escalated fast', 'i need a minute to process', 'no way thats real',
    'that changed everything', 'im shook, genuinely', 'that came out of nowhere',
    'we need the full story NOW', 'thats a lot to drop casually',
    'my brain just blue screened', 'thats wild, continue'
  ],
  signoff: [
    'aight im out', 'catch you later', 'we talk soon', 'stay safe out there',
    'im dipping, behave', 'later', 'text me when you back', 'peace, dont do nothing dumb',
    'im gone but not forgotten', 'see you in the next vc', 'logging off, stay dangerous',
    'bye, dont die', 'im out, dont be weird', 'till next time',
    'im out, dont start drama without me', 'later, keep it real', 'adios chat',
    'im clocking out', 'gone, but ill be back', 'dont do anything stupid'
  ],
  idk: [
    'honestly idk', 'your guess is as good as mine', 'beats me bro',
    'no clue honestly', 'we might never know', 'shrug. next',
    'i plead the fifth', 'ask me tomorrow', 'my brain said buffering',
    'thats above my pay grade', 'unknown, moving on', 'coin flip it',
    'i got nothing, sorry', 'the answer is lost to history', 'idk but i got opinions',
    'nobody knows, moving on', 'we guessing at this point', 'no idea, sounds fun though',
    'ask everyone, they know everything', 'idk, lets find out'
  ],
  yes: [
    'yeah', 'yep, do it', 'absolutely', '100 percent yes', 'yeah, yes',
    'obviously', 'yes, hurry up', 'thats a yes from me', 'yeah, yes',
    'yeah thats the move', 'yes, no debate', 'yes. go',
    'yeah trust me', 'clear yes', 'yes, finally', 'yep yep',
    'yes, and ill help', 'thats correct', 'yeah do it', 'yeah why not'
  ],
  no: [
    'nah', 'nope, hard pass', 'absolutely not', 'thats a no from me',
    'not happening', 'no and heres why: no', 'negative, abort mission',
    'nah we good', 'no shot', 'not today', 'that aint the move',
    'no', 'hard no, next', 'not a chance bro',
    'nope, try again', 'we not doing that', 'denied',
    'no, and i mean it', 'thats a trap, no', 'nah im straight'
  ],
  thanksReply: [
    'anytime', 'i got you', 'of course bro', 'yeah yeah, anytime',
    'no problem at all', 'you already know', 'anytime, seriously',
    'dont mention it, seriously', 'glad it helped', 'thats light work',
    'you owe me snacks now', 'always', 'yeah, anytime',
    'dont thank me', 'i got you, dont make it weird', 'easy work',
    'thats literally my job', 'anytime', 'you good',
    'mention it again and ill do it twice'
  ],
  complimentReply: [
    'ok stop', 'keep going, im listening', 'i know, but say it again',
    'appreciate you fr', 'appreciate that, actually', 'you got taste',
    'finally somebody noticed', 'im just doing my thing', 'ok that was nice',
    'ok', 'see this is why i like you', 'flattery works on me',
    'ok now i gotta act right', 'that was sweet, thanks', 'i know, i know',
    'thanks, no autographs though', 'you get it, you always get it',
    'ok now im smiling, happy?', 'we both know whats up', 'appreciate it'
  ],
  insultReply: [
    'bold talk from someone nobody asked', 'shut up, your record is public',
    'bold from you specifically', 'ok hater, noted', 'you woke up choosing violence',
    'bro is mad at a bot, thats the real L', 'that was weak, run it back or sit down', 'fine, we beefing now',
    'you kiss your mother with that mouth', 'im telling chat on you',
    'that roast was weak', 'ouch, anyway', 'you done? cool',
    'you rehearsed that and it still sucked', 'that almost hurt, try again',
    'you argue slow and wrong', 'say it with your chest next time',
    'weird way to say you love me', 'nobody cares, and i say that as the one you are talking to',
    'you really typed that and hit send'
  ],
  identityQuestion: [
    'im {name}', 'the fuck u mean who is {name}', 'its me, {name}',
    'im {name}, obviously', 'yeah im a bot, and', 'a bot. a good one',
    'im {name}. who are u', 'the one ur talking to', 'me. {name}',
    'im literally right here', 'a bot with better takes than u',
    'im {name}, keep up', 'software. unfortunately for u', 'the one ur talking to', 'cash. obviously', 'a bot with opinions', 'not a human, keep up',
    'the bot u keep talking to', 'im {name}?? hello'
  ],
  accusationReply: [
    'nah thats not what happened', 'how', 'thats a reach',
    'u just making stuff up now', 'no??', 'prove it',
    'thats not even true', 'ok detective', 'wild accusation',
    'nah. try again', 'u heard that where', 'thats cap and u know it',
    'im not, but go off', 'say that again slower', 'based on what', 'u reaching hard rn', 'screenshot or it didnt happen', 'thats not even close', 'ok detective work'
  ],
  rhetoricalReply: [
    'what', 'u heard me', 'say it again', 'exactly', 'i said what i said',
    'u good?', 'thats what im saying', 'right??', 'dont act surprised', 'run that back', 'u serious rn', 'lol what', 'say that again slower',
    'and?', 'yeah and', 'u tell me', 'thats the question aint it'
  ],
  // Text chat answers access asks with the access embed; these
  // are the voice/no-embed fallback lines.
  accessAsk: [
    'add my owner and ask him, thats how u get us',
    'u gotta ask the owner first, then we pull up',
    'ask my owner for access, we dont just spawn anywhere',
    'add the owner, get approved, then add the bot. easy',
    'talk to my owner first, he decides where we go'
  ],
  botQuestion: [
    'yeah', 'nah', 'sometimes', 'depends', 'i can, yeah',
    'not really', 'only when i feel like it', 'try me',
    'yeah why', 'no. next question', 'probably', 'ask nicer', 'maybe', 'watch me', 'sure why not', 'im talking rn aint i', 'depends on the day', 'only for u', 'nah im chilling', 'yeah and'
  ],
  appearanceReply: [
    'nah u straight', 'u look fine, relax', 'nah not ugly',
    'u good bro', 'stop fishing, u fine', 'u look normal bro',
    'nah ur good', 'not ugly, just dramatic', 'u fine, next question',
    'leave urself alone lol', 'u straight twin', 'nah, solid',
    'ur good, stop asking chat', 'fine. happy now', 'not even close to ugly',
    'u look like u, thats fine', 'nah u valid', 'relax, u good',
    'u straight, i said what i said', 'not ugly. moving on'
  ],
  religionIdentity: [
    'im a bot akhi, islam questions i got u',
    'im code akhi, not a person',
    'no deen, im code. ask me tho',
    'bots dont pray akhi, but ask me anything',
    'im software, respectfully', 'no soul, just code akhi',
    'ask me about islam tho, i got verses',
    'im a bot, deen questions welcome',
    'code, not a person akhi', 'i respect it, im just a bot',
    'wallahi im code akhi', 'im built, not born akhi',
    'bot life akhi, ask me tho', 'no deen, all respect',
    'im code with quran access akhi'
  ],
  selfAwareReply: [
    'im getting fixed rn chill', 'yeah im being updated, relax',
    'new patch loading, give it a sec', 'they working on me rn',
    'update arc, give me a minute', 'im evolving rn relax',
    'patch notes soon', 'new brain loading', 'they tuning me up rn',
    'im in the shop rn', 'version upgrade in progress',
    'chill, im getting smarter', 'maintenance mode but make it fashion',
    'im being worked on, be patient', 'new me loading'
  ],
  stanceQuestion: [
    'u like a 6', 'nah', 'yeah i fw u', 'u valid', 'solid 7',
    'i fw u, dont make it weird', 'eh, 5', 'yeah u straight',
    'nah not really', 'u cool', 'lowkey yeah', 'ask again tomorrow', 'u a 7 on a good day', 'yeah u valid twin', 'nah u weird', 'i fw u a lil', 'solid 6.5', 'u cool ppl', 'yeah but dont tell nobody', 'eh ur alright'
  ],
  stanceReply: [
    'correct', 'nah i fw him', 'who said that', 'thats cap',
    'i fw everybody, relax', 'depends on the day', 'yeah and',
    'dont put words in my mouth', 'he fw who he fw', 'mind ur business', 'thats between us', 'cap, next', 'who told u that', 'i fw everybody til they weird', 'depends who asking', 'nah thats false'
  ],
  requestDeflect: [
    'absolutely not', 'find it urself', 'im a bot not a plug',
    'nah', 'u got google dont u', 'thats crazy, no',
    'ask chat', 'i dont got that', 'be serious', 'google it', 'not my department', 'u serious rn', 'hard pass', 'ask ur plug not me', 'im broke too twin', 'nah im good', 'find a human for that'
  ],
  opinion: [
    'overrated but fun, thats my take', 'honestly its fine, not great',
    'i rate it a strong seven', 'its good, people just hate for sport',
    'lowkey underrated, fight me', 'its just ok with good marketing',
    'i respect it, wouldnt choose it', 'thats a good pick honestly',
    'it tries too hard but it works', 'good choice',
    'i have thoughts and theyre spicy', 'its fine, yall dramatic',
    'underrated, trust me', 'overhyped, there i said it',
    'its a classic for a reason', 'i mess with it heavy',
    'not for me but i get it', 'that take is actually fair',
    'its good when it wants to be', 'middle of the pack, honestly'
  ],
  why: [
    'because the universe said so', 'honestly? idk', 'nobody knows, we just roll with it',
    'thats the million dollar question', 'because chat demanded it',
    'reasons above my clearance', 'it just be like that sometimes',
    'probably money, its always money', 'because somebody had to',
    'long story on that one', 'dont question the process',
    'because being normal is boring', 'thats just how the story goes',
    'ask the group chat, they started it', 'because yes', 'fate, probably',
    'we may never know, whatever', 'because it sounded good at the time',
    'human nature bro', 'because somebody had to do it'
  ],
  how: [
    'step one: actually start', 'you just gotta send it', 'practice and a little delusion',
    'start small, stay consistent', 'ask nicely and bring snacks',
    'youtube and confidence, thats the recipe', 'one step at a time bro',
    'fake it till it works', 'google it then pretend you knew',
    'with patience i do not have', 'you wing it like the rest of us',
    'trial, error, repeat', 'bring a friend, suffer together',
    'set a timer and just start', 'confidence first, skill second',
    'you ask us, obviously', 'slowly then all at once',
    'snacks nearby help, not gonna lie', 'you just do it scared',
    'plan A, then plan B when A flops'
  ],
  question: [
    'good question, short answer: probably', 'hmm, let me think on that',
    'thats actually a deep one', 'nobody asked that before, respect',
    'my answer might start a debate', 'ok so heres the thing',
    'thats above chat pay grade but ill try', 'real answer or fun answer?',
    'i got a take, you ready?', 'thats a whole conversation',
    'short version: yes, long version: complicated', 'you asking the right bot',
    'give me a sec on that one', 'interesting, go on', 'thats a thinker',
    'uh. one sec', 'i got you, heres my take',
    'that question has layers', 'ok deep question, relax', 'fair question honestly'
  ],
  statement: [
    'real', 'thats actually crazy', 'say more', 'i feel that',
    'thats today', 'fair, continue', 'that tracks honestly',
    'im listening', 'thats a lot', 'youre right rn',
    'i was just thinking that', 'thats it',
    'noted', 'thats wild, go on', 'same honestly',
    'you said what everyone thinking', 'thats the truth nobody admits',
    'ok i see you', 'wait thats actually true', 'good to hear honestly',
    'thats it', 'same', 'you get it'
  ]  ,
  advice: [
    'ok real answer: do the thing you keep avoiding', 'sleep on it, then send it',
    'pick the option future you wont hate', 'start small, like stupid small',
    'text them back, overthinking is the real enemy', 'save the money, trust me on this one',
    'say it straight, people respect that', 'take the break, you earned it',
    'ask directly, guessing wastes everyones time', 'do it scared, thats most of it',
    'write it down, then decide with a clear head', 'the boring option is usually the right one',
    'talk to them before it becomes a whole thing', 'do a little today instead of planning forever',
    'if it keeps you up at night its probably not worth it', 'your first instinct was probably right'
  ],
  venting: [
    'im listening, let it out', 'nah thats actually messed up, keep going',
    'vent away, no judgment here', 'that would break me too, honestly',
    'you dont gotta act fine here', 'say it all, we got time',
    'thats a lot to carry', 'im mad for you, continue',
    'let it out then we figure it out', 'youre not overreacting, thats foul',
    'ok. then what happened', 'we got you, keep going',
    'that sounds exhausting as hell', 'no advice, im just here'
  ],
  bragging: [
    'OKAY flex then', 'thats actually huge, run it back',
    'okay?? since when', 'knew you had it, mostly',
    'nah thats actually big', 'say it again, they werent listening',
    'that was a run, ill give you that', 'you actually did that',
    'chat he actually did it', 'thats the comeback story',
    'okay thats actually impressive', 'proud of you, dont make it weird',
    'thats how its done i guess', 'keep going then'
  ],
  factQuestion: [
    'good question, id check that first', 'off top of my head? not sure, dont quote me',
    'thats a google question, id look it up', 'i got a guess but i wont sell it as fact',
    'chat probably knows, check with them', 'let me think... yeah id verify that one',
    'thats above my pay grade but interesting', 'honestly id look that up, dont trust a bot',
    'my brain says maybe, my gut says check', 'i dont know that one yet',
    'ask me about the group chat, that i can check', 'uncertain, and i wont invent a number'
  ],
  storyReact: [
    'wait wait, start from the top', 'nah this is getting good, continue',
    'oh story time, go', 'and then what happened??',
    'this is better than tv, continue', 'i need every detail, dont skip',
    'the plot thickens, go on', 'you cant drop that and stop',
    'im listening, continue', 'that escalated exactly how i feared',
    'so basically chaos, continue', 'this is crazy, more'
  ],
  flirtDeflect: [
    'im flattered but im literally software', 'im software, lower your standards elsewhere',
    'chat is watching, behave', 'im taken by the group chat, sorry',
    'thats sweet, im still a bot though', 'we can be friends, thats the offer',
    'my heart is a server rack. thanks though', 'smooth, but im out of your league and species',
    'ill take the compliment and run', 'date a human, not the bot'
  ],
  apologyReply: [
    'you good, we move', 'apology accepted, dont stress it',
    'its nothing, seriously', 'its forgotten, dont stress',
    'all good bro, happens', 'respect for saying it, we straight',
    'no hard feelings at all', 'youre forgiven, now act right',
    'its cool, youre forgiven', 'we good'
  ],
  welcomeBack: [
    'look who finally showed up', 'yo stranger, where you been',
    'oh look who it is', 'oh theyre alive',
    'back from the dead, respect', 'where were you',
    'aye, missed you or whatever', 'back from the dead huh',
    'where you been', 'welcome back, what did we miss'
  ],
  newPerson: [
    'yo new face, welcome in', 'aye welcome, dont be shy',
    'new person, introduce yourself', 'welcome in',
    'yo welcome', 'new person, welcome',
    'we dont bite. the bots might', 'welcome in, say something'
  ],
  deadChat: [
    'chat died and nobody told me', 'somebody say something, anything',
    'the silence is actually loud rn', 'drop a hot take, i dare you',
    'who ate today, be honest', 'whats everyone actually doing rn',
    'unpopular opinion time, go', 'the vc is right there just saying',
    'rate your day out of ten, chat', 'who got a story',
    'im about to start talking to the other bots again', 'wake up, its dead in here'
  ],
  linkReact: [
    'oh we sharing links now, let me see', 'that better be good',
    'chat review this, good or trash', 'dropping links like its nothing',
    'cant watch it but ill trust you', 'thats getting saved, trust',
    'the algorithm sent you that for a reason', 'ok that actually looks tough',
    'link dropped, opinions loading', 'thats a classic'
  ],
  imageReact: [
    'oh thats clean', 'chat look at this', 'thats actually tough',
    'saving that, no shame', 'the quality on that is crazy',
    'saving that one', 'ok photographer',
    'that pic goes hard', 'wait thats actually fire', 'good pic'
  ],
  capsReact: [
    'WHY ARE WE YELLING', 'ok volume down, i hear you',
    'caps lock is doing overtime', 'i can hear you from here bro',
    'ok loud, i hear you', 'breathe, then say it normal',
    'the passion is noted. loudly', 'chat is awake now, thanks'
  ],
  longReact: [
    'thats a whole essay, respect', 'i read that in your voice, wild',
    'didnt read all that but i felt it', 'you typed all that with your chest',
    'somebody summarize, i got the point though', 'thats a lot in one message',
    'you really typed all that huh', 'ok author, we see you'
  ],
  vcReact: [
    'vc getting active, i see yall', 'somebody join vc, its lonely in there',
    'vc tonight is gonna be something', 'yall in vc without me is foul',
    'mic check, who talking in there', 'vc is loud rn'
  ],
  callback: [
    'not {topic} again', '{topic} again??', 'bro... {topic}',
    'you love {topic} huh', 'oh {topic} again', '{topic}, again',
    'we get it, {topic}', 'third {topic} mention today'
  ]
};

// Merge the extra bank (src/lines-extra.js) into every category.
for (const [cat, cores] of Object.entries(EXTRA_BANKS)) {
  BANKS[cat] = [...new Set([...(BANKS[cat] ?? []), ...cores])];
}

// Lines that name the thing they were talking about, so replies feel
// responsive instead of random.
const TOPIC_CORES = [
  '{topic}?? nah', 'ok {topic} is good tho', '{topic} is bad, sorry',
  'wait {topic} is actually good', '{topic}? eh', 'i fw {topic}',
  '{topic} is overrated', 'nah {topic} is fine', '{topic}?? since when',
  'people sleep on {topic}', '{topic} got boring fast',
  'i used to like {topic}', '{topic} is not for me',
  'ok but {topic} tho', '{topic} is better than u think',
  'u lost me at {topic}', '{topic} is a no from me',
  'honestly {topic} has its moments', '{topic} fans scare me',
  'i have never cared about {topic}', '{topic} is good sometimes',
  'that {topic} take is wrong', '{topic}?? ok explain',
  'nah i get the {topic} thing', '{topic} is washed',
  'u and {topic} again', 'i tried {topic}, not again',
  '{topic} is fine, yall dramatic', 'wait, {topic} is good actually',
  '{topic} is not that deep', 'i keep hearing about {topic}',
  'ok {topic} defender, relax', '{topic} is just ok, next',
  'lowkey {topic} is good', '{topic} is not it', 'fine, {topic} is good'
];

export const BANTER_TOPICS = [
  'the group chat', 'ranked', 'sleep schedules', 'who ate last',
  'the wifi', 'food runs', 'being late', 'the vc', 'homework',
  'the gym', 'phone batteries', 'the aux', 'snacks', 'who is funniest',
  'the weather', 'money', 'group projects', 'the playlist',
  'who carries this server', 'midnight snacks'
];

export const CATEGORIES = Object.freeze(Object.keys(BANKS));
// Exported for tests/audits (anti-corny checks read the actual banks).
export const LINE_BANKS = BANKS;
export const LINE_OPENERS = OPENERS;
export const LINE_TAILS = TAILS;
export const LINE_TOPIC_CORES = TOPIC_CORES;

// Meanness scales with vibe: chill = light teasing (base banks),
// normal = mean tier, chaotic = brutal tier. Applies to roast /
// insult-reply / banter-reply categories only — support, greetings
// and answers never get meaner.
const MEAN_MAP = {
  roast: ['roastMean', 'roastBrutal'],
  insultReply: ['insultMean', 'insultBrutal'],
  banterReply: ['banterMean', 'banterBrutal']
};
// Without a profile this is the pure vibe mapping (unchanged).
// With one, the bot's own mean trait bends the tier: a mean-girl in
// a chill channel still bites sometimes; a wholesome bot in a
// chaotic channel does not suddenly go brutal.
export function meanCategory(category, vibe = 'normal', rng = Math.random, profile = null) {
  const tiers = MEAN_MAP[category];
  if (!tiers) return category;
  const mean = profile?.mean;
  if (vibe === 'chill') {
    return mean >= 0.8 && rng() < 0.35 ? tiers[0] : category;
  }
  if (vibe === 'chaotic') {
    if (mean !== undefined && mean <= 0.25) return rng() < 0.5 ? tiers[0] : category;
    if (mean >= 0.65) return rng() < 0.85 ? tiers[1] : tiers[0];
    return rng() < 0.75 ? tiers[1] : tiers[0];
  }
  // normal
  if (mean !== undefined && mean <= 0.2) return rng() < 0.25 ? tiers[0] : category;
  if (mean >= 0.75) {
    const r = rng();
    return r < 0.35 ? tiers[1] : r < 0.9 ? tiers[0] : category;
  }
  return rng() < 0.7 ? tiers[0] : category;
}

const ALIASES = {
  greetings: 'greeting', hello: 'greeting', hi: 'greeting',
  howareyou: 'howAreYou', agreement: 'agree', disagreement: 'disagree',
  takes: 'takes', opinionq: 'opinion', questions: 'question',
  laugh: 'reactLaugh', sad: 'reactSad', angry: 'reactAngry',
  shock: 'reactShock', bye: 'signoff', thanks: 'thanksReply',
  compliment: 'complimentReply', insult: 'insultReply'
};

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

function fill(template, { topic, name }) {
  return template
    .replaceAll('{topic}', topic || 'that')
    .replaceAll('{name}', name || 'bro');
}

const SUPPORT_CATS = new Set(['reactSad', 'venting', 'encouragement', 'apologyReply']);
// One slang token is seasoning; two is a costume. Dead slang counts
// too: it should basically never be picked at all.
const SLANG_TOKENS = new Set(['fr', 'ngl', 'deadass', 'lowkey', 'highkey', 'bro',
  'chat', 'twin', 'gang', 'aura', 'cooked', 'ong', 'icl', 'tuff', 'chopped',
  'unc', 'glaze', 'glazing', 'motion', 'bop', 'fairs', 'clanker', 'crash',
  'ok', 'bruh', 'cap', 'mid', 'rizz', 'slay', 'sheesh', 'bussin', 'based',
  'fam', 'pookie', 'gyatt', 'skibidi', 'yeet', 'demure', 'periodt', 'cheugy']);
export const slangTokenCount = (core) => String(core).toLowerCase()
  .split(/[^a-z]+/).filter((t) => SLANG_TOKENS.has(t)).length;

// A bot whose personality can't carry a tier doesn't say it, even if
// a caller asked for that category directly: low-profanity bots
// never draw brutal cores, low-mean bots don't draw mean ones.
function fitCategory(category, profile) {
  const brutal = {
    roastBrutal: ['roastMean', 'roast'],
    insultBrutal: ['insultMean', 'insultReply'],
    banterBrutal: ['banterMean', 'banterReply']
  };
  const meanTier = { roastMean: 'roast', insultMean: 'insultReply', banterMean: 'banterReply' };
  if (brutal[category] && (profile.profanity < 0.15 || profile.mean < 0.25)) {
    const [meanCat, baseCat] = brutal[category];
    return profile.mean >= 0.35 && profile.profanity >= 0.15 ? meanCat : baseCat;
  }
  if (meanTier[category] && profile.mean < 0.18) return meanTier[category];
  return category;
}

// Weighted core pick: length tendency biases short/long cores,
// profanity level gates/reweights profane cores (low = never),
// low-slang bots shy away from slang-stacked cores.
function pickCore(rng, cores, profile, category, name = null) {
  let total = 0;
  const weights = cores.map((core) => {
    const words = core.split(/\s+/).length;
    let w = 1;
    // 1-6 words is the default register; long cores are the
    // exception unless this bot is actually a rambler.
    if (profile.length === 'short') w *= words <= 3 ? 4 : words <= 6 ? 2.4 : words <= 8 ? 0.35 : 0.15;
    else if (profile.length === 'long') w *= words >= 8 ? 1.9 : words >= 6 ? 1.3 : words <= 3 ? 0.55 : 0.85;
    else w *= words <= 3 ? 3 : words <= 6 ? 2.2 : words <= 8 ? 0.55 : 0.25;
    if (containsProfanity(core)) {
      if (profile.profanity < 0.15) return 0;
      if (profile.profanity < 0.4) w *= 0.25;
      else if (profile.profanity > 0.65 && /roast|insult|banter/.test(category)) w *= 1.6;
    }
    if (name && core.includes('{name}')) w *= 3; // banter names names
    // Slang density guard, every profile: 2+ slang tokens in one
    // core is trying hard, and trying hard is embarrassing.
    const slangy = slangTokenCount(core);
    if (slangy >= 3) w *= 0.03;
    else if (slangy === 2) w *= 0.12;
    else if (slangy === 1) w *= profile.slang < 0.3 ? 0.5 : 0.85;
    total += w;
    return w;
  });
  if (total <= 0) return pick(rng, cores); // styleLine strips profanity as backstop
  let roll = rng() * total;
  for (let i = 0; i < cores.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return cores[i];
  }
  return cores[cores.length - 1];
}

// One line for a bot, in that bot's personality: slang density
// scales opener/tail odds, the address word and catchphrases are
// the bot's own, and styleLine applies its typing style at the end.
// `rng` injectable; `recent` (Set/array) lines are avoided.
export function generateLine(bot, {
  category = 'statement', rng = Math.random, topic = null, name = null,
  recent = null, topicChance = 0.15, profile = null
} = {}) {
  const prof = profile ?? personalityFor(bot);
  const wanted = BANKS[category] ? category : (ALIASES[category] ?? 'statement');
  const cat = fitCategory(wanted, prof);
  const recentSet = recent instanceof Set ? recent : new Set(recent ?? []);
  const support = SUPPORT_CATS.has(cat);

  const openerPool = OPENERS.filter((o) =>
    (!ADDRESS_WORDS.has(o) || o === prof.address)
    && (prof.slang >= 0.4 || MILD_OPENERS.has(o)));
  const tailPool = TAILS.filter((t) =>
    (!ADDRESS_WORDS.has(t) || t === prof.address)
    && (prof.slang >= 0.4 || MILD_TAILS.has(t)));
  // Sparse on purpose: real people don't season every message.
  // Slang-heavy bots season more; nobody seasons everything, and
  // opener + tail together is the exception, not the default.
  // Drastically sparse: opener ~10-25%, tail ~5-20%, scaled by the
  // bot's slang. Greeting/smalltalk cores already ARE the opener,
  // so they get almost none. Support lines stay plain.
  const bareCat = ['greeting', 'howAreYou', 'smalltalk', 'welcomeBack', 'newPerson', 'confusion'].includes(cat);
  const openerChance = bareCat ? 0.02 : support ? 0.04 + prof.slang * 0.06
    : 0.16 + prof.slang * 0.18;
  const tailChance = bareCat ? 0.04 : support ? 0.03
    : 0.1 + prof.slang * 0.18;

  for (let attempt = 0; attempt < 30; attempt++) {
    const core = topic && rng() < topicChance
      ? pickCore(rng, TOPIC_CORES, prof, cat, name)
      : pickCore(rng, BANKS[cat], prof, cat, name);

    const parts = [];
    // A core that already carries slang gets no seasoning on top.
    const coreSlang = slangTokenCount(core);
    const season = coreSlang >= 2 ? 0 : coreSlang === 1 ? 0.3 : 1;
    const opener = rng() < openerChance * season ? pick(rng, openerPool) : '';
    const coreStart = core.toLowerCase().split(/\s+/)[0];
    if (opener && coreStart !== opener.split(' ')[0]
      && !OPENER_SUPPRESSED.has(coreStart)) {
      parts.push(opener);
    }
    parts.push(fill(core, { topic, name }));
    const questionCore = core.trim().endsWith('?')
      || /^(what|why|how|who|when|where|you good|you sure|rate)\b/i.test(core.trim());
    let catchphrase = null;
    if (!questionCore && !support && parts.length === 1 && rng() < 0.03
      && prof.catchphrases?.length && core.split(/\s+/).length <= 6) {
      // Catchphrase instead of a generic tail, rarely, as its own beat.
      const phrase = pick(rng, prof.catchphrases);
      if (!parts.join(' ').toLowerCase().includes(phrase.toLowerCase())) catchphrase = phrase;
    } else if (!questionCore
      && rng() < tailChance * season * (parts.length > 1 ? 0.15 : 1)) {
      const tail = prof.address && rng() < 0.12 ? prof.address : pick(rng, tailPool);
      if (tail && !parts.join(' ').toLowerCase().endsWith(tail)) parts.push(tail);
    }
    let line = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (catchphrase) line += `. ${catchphrase}`;
    if (line.length > 118) line = fill(core, { topic, name });
    line = styleLine(line, prof, { rng, category: cat, catchphrase: false });
    if (!recentSet.has(line) || attempt === 29) return line;
  }
  return styleLine('real', prof, { rng, category: cat, catchphrase: false });
}

// N unique lines for one bot, from its own seed by default. This is
// the "1000 lines each bot can say" proof, and the no-repeat window
// is the whole set.
export function generateLines(bot, count = 1000, { rng = null, category = null } = {}) {
  const rand = rng ?? seededRng(profileFor(bot).seed);
  const seen = new Set();
  const out = [];
  let guard = 0;
  while (out.length < count && guard++ < count * 60) {
    const cat = category ?? pick(rand, CATEGORIES);
    const line = generateLine(bot, { category: cat, rng: rand, recent: seen });
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

// --- Reading the room -------------------------------------------------

const STOPWORDS = new Set(('the a an and or but if then so to of in on at for with is are was were '
  + 'be been being i you he she it we they me him her us them my your his its our their '
  + 'this that these those what who when where why how which do does did can could will would '
  + 'should shall may might am as by from up down out over under again just really very '
  + 'like about into than too also not no yes yeah nah bro fr ngl lowkey deadass lol lmao '
  + 'jarvis please tell say think know want get got go going gonna wanna gotta im ive dont cant '
  + 'wont isnt arent wasnt didnt havent hasnt lets thats whats hows '
  // Greetings / function words / pronouns / aux are NEVER topics:
  // "hey zo" is a greeting to zo, not a take about "zo" or "hey".
  + 'hey hi hello yo sup wsg wassup thanks thank sorry pls plz ty np ok okay '
  + 'u ur youre your yours mine ours theirs himself herself itself myself yourself '
  + 'have has had having having been being were was are is am do does did done doing '
  + 'will would shall should can could may might must ought '
  + 'there here where when why how what who whom whose which whatever whoever '
  + 'actually literally basically kinda sorta maybe probably honestly tho though '
  + 'rn today now tonight tomorrow yesterday later soon always never sometimes '
  + 'thing things stuff someone somebody anyone anybody everyone everybody nobody '
  + 'one two first second next last other another same own more most much many '
  + 'hbu wbu wyd hru omw brb gtg idk idc tbh imo bc cuz smth ikr ofc btw wym '
  + 'ong icl deadass lowkey highkey aight aye hmm huh eh oh well right listen look explain setup perfect tho though meters cooked quiet gone '
  + 'wait hold anyways anyway rate find get give send bring fetch dont doesnt didnt isnt arent wasnt werent havent hasnt wont wouldnt couldnt shouldnt aint even actually literally said says saying mean means meant fw').split(' '));

// Words that can never be (or start) a topic on their own.
const NON_TOPIC = new Set(('hey hi hello yo sup wsg wassup wyd thanks thank sorry please '
  + 'pls plz ty np ok okay yeah yep nah nope lol lmao haha damn wow huh what '
  + 'bye goodbye gn later morning afternoon evening night welcome').split(' '));

const nameSet = (names) => new Set((Array.isArray(names) ? names : [names])
  .filter(Boolean).flatMap((n) => String(n).toLowerCase().split(/[^a-z0-9]+/))
  .filter(Boolean));

// Pull a topic phrase out of a message: "what do you think about
// pineapple pizza" -> "pineapple pizza". Null when nothing usable.
export function extractTopic(text, names = []) {
  const named = nameSet(names);
  const raw = String(text ?? '').replace(/<@!?>\d+>|<#\d+>|https?:\/\/\S+/g, ' ');
  const tokens = raw.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/)
    .filter(Boolean);
  // Greeting/thanks/sorry + a name (or nothing) is not a topic:
  // "hey zo", "hi jo", "thanks zo", "sorry" -> null.
  if (tokens.length <= 3 && tokens.length
    && NON_TOPIC.has(tokens[0])
    && tokens.slice(1).every((t) => NON_TOPIC.has(t) || STOPWORDS.has(t)
      || named.has(t) || t.length <= 3)) return null;
  if (tokens.length === 1
    && (NON_TOPIC.has(tokens[0]) || STOPWORDS.has(tokens[0])
      || named.has(tokens[0]) || tokens[0].length <= 3)) return null;

  const clean = (phrase) => {
    const words = String(phrase).toLowerCase().replace(/[^a-z0-9' -]/g, ' ')
      .split(/\s+/).filter(Boolean);
    const junk = (w) => STOPWORDS.has(w) || NON_TOPIC.has(w)
      || named.has(w) || isNonTopicWord(w);
    while (words.length && junk(words[0])) words.shift();
    while (words.length && junk(words[words.length - 1])) words.pop();
    if (!words.length || words.every(junk)) return null;
    // Profanity/insult/slur words inside a phrase are dropped, not
    // templated: "fuck ranked" -> "ranked", never "fuck".
    const keptWords = words.filter((w) => !isNonTopicWord(w));
    if (!keptWords.length) return null;
    words.length = 0; words.push(...keptWords);
    const kept = words.slice(0, 4).join(' ');
    return kept.length >= 3 ? kept : null;
  };

  const quoted = raw.match(/["\u201c]([^"\u201d]{2,40})["\u201d]/)?.[1];
  if (quoted) {
    const topic = clean(quoted);
    if (topic) return topic;
  }

  const after = raw.match(/\b(?:about|on|of|like|rate|think of)\s+([a-z0-9][a-z0-9' -]{1,40})/i)?.[1];
  if (after) {
    const topic = clean(after.replace(/\b(?:though|please|rn|today|now)\b.*$/i, ''));
    if (topic) return topic;
  }
  // Subject phrase: "pineapple pizza is elite" -> "pineapple pizza",
  // "the new update is good" -> "new update".
  const subject = raw.toLowerCase().match(
    /^(?:the |a |an )?([a-z0-9]+(?: [a-z0-9]+){0,2})\s+(?:is|are|was|were)\b/)?.[1];
  if (subject) {
    const topic = clean(subject);
    if (topic && topic.split(' ').length >= 2) return topic;
  }
  const words = tokens.filter((w) => w.length > 2 && !STOPWORDS.has(w)
    && !NON_TOPIC.has(w) && !named.has(w) && !isNonTopicWord(w));
  if (!words.length) return null;
  // Longest content word is usually the subject; category trigger
  // words themselves ("bored", "paid") make awkward topics.
  const triggers = new Set(['bored', 'paid', 'hungry', 'tired', 'sad', 'mad',
    'funny', 'stupid', 'thanks', 'ranked']);
  const sorted = [...words].sort((a, b) => b.length - a.length);
  return triggers.has(sorted[0]) && sorted.length === 1 ? null : sorted[0];
}

const has = (t, re) => re.test(t);


// --- Slang/abbreviation normalization --------------------------------
// "wyd", "hbu", "ngl thats crazy", "sooo tired", "💀" -> text the
// classifier actually understands. This is the "study how people
// really talk in Discord" layer.
const ABBREV = {
  wyd: 'what are you doing', hbu: 'what about you', wbu: 'what about you',
  hru: 'how are you', lmk: 'let me know', omw: 'on my way',
  brb: 'be right back', gtg: 'got to go', idk: 'i dont know',
  idc: 'i dont care', ngl: 'not gonna lie', tbh: 'to be honest',
  imo: 'in my opinion', rn: 'right now', pls: 'please', plz: 'please',
  thx: 'thanks', u: 'you', ur: 'your', gonna: 'going to',
  wanna: 'want to', gotta: 'got to', kinda: 'kind of', bc: 'because',
  cuz: 'because', ppl: 'people', smth: 'something', ikr: 'i know right',
  ofc: 'of course', btw: 'by the way', wym: 'what do you mean',
  istg: 'i swear to god', smh: 'shaking my head', fml: 'f my life',
  frfr: 'for real for real', ong: 'on god', istgfr: 'i swear',
  soo: 'so', yess: 'yes', heyy: 'hey', noo: 'no', yoo: 'yo',
  broo: 'bro', damnn: 'damn', woww: 'wow', okk: 'ok', goo: 'go', letsgo: 'lets go',
  wsg: 'whats good', wassup: 'whats up', sup: 'whats up', nm: 'not much',
  icl: 'i cant lie', ts: 'this', pmo: 'pisses me off'
};

export function expandAbbreviations(text) {
  let t = String(text ?? '').toLowerCase().replace(/[’]/g, "'")
    .replace(/💀|😭/g, ' lol ')
    .replace(/🔥/g, ' fire ')
    .replace(/❤️|❤/g, ' love ')
    .replace(/([a-z])\1{2,}/g, '$1$1'); // sooo -> soo, yesss -> yess
  t = t.replace(/\b[a-z']+\b/g, (w) => ABBREV[w.replace(/'/g, '')] ?? w);
  return t.replace(/\s+/g, ' ').trim();
}

const GREETING_FILLER = new Set(('there man bro chat twin gang bestie jarvis '
  + 'everyone everybody yall guys dude fam friend friends').split(' '));
export function isGreeting(bare) {
  const words = String(bare ?? '').toLowerCase().replace(/[^a-z' ]/g, ' ')
    .split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4) return false;
  const joined = words.join(' ');
  const m = joined.match(/^(whats up|what's up|whats good|what's good|hi|hey|hello|yo|sup|wsg|wassup|hiya|heyy+|yoo+)\b\s*(.*)$/);
  if (!m) return false;
  const rest = m[2] ? m[2].split(/\s+/).filter(Boolean) : [];
  // Nothing after it, a name (one unknown word), or filler only.
  return rest.length === 0
    || rest.every((w) => GREETING_FILLER.has(w) || NON_TOPIC.has(w))
    || (rest.length === 1 && rest[0].length <= 12)
    || (rest.length === 2 && GREETING_FILLER.has(rest[0]));
}

// Classify an incoming message into a reply category. Order matters:
// specific feelings/topics before generic question shapes.
export function classifyMessage(text, { names = [] } = {}) {
  const normalized = expandAbbreviations(text);
  const t = ` ${normalized} `;
  const bare = normalized.replace(/[!?.\s]+$/, '');
  // Name-only call ("zo") is a summon/greeting, never a statement
  // about a topic called zo.
  const nameWords = nameSet(names);
  if (bare && bare.split(/\s+/).every((w) => nameWords.has(w))) {
    return 'greeting';
  }

  // Meaning first: insult/accusation/identity/rhetorical reads
  // beat every keyword path below.
  const strong = detectIntent(text, { names });
  if (strong) return strong.category;
  if (/^skill issue$/.test(bare)) return 'insultReply';
  if (has(t, /\b(today was|this day was) (actually )?(the worst|terrible|awful|trash)\b/)) return 'venting';
  if (has(t, /\b(u|you) awake\b/)) return 'smalltalk';
  if (has(t, /\bguess what happened\b/)) return 'storyReact';
  if (/^(send|drop|post) the \w+/.test(bare)) return 'request';
  if (has(t, /\bthats actually (tuff|fire|clean|hard)\b|\bthat's actually (tuff|fire|clean)\b/)) return 'complimentReply';
  if (has(t, /\b(ur|your) (actually )?tweaking\b/)) return 'disagree';

  // One-word / tiny messages people actually send.
  const oneWord = {
    fr: 'agree', real: 'agree', facts: 'agree', bet: 'agree',
    yeah: 'agree', yep: 'agree', yes: 'agree', nah: 'disagree',
    nope: 'disagree', damn: 'reactShock', wow: 'reactShock',
    help: 'request', huh: 'confusion', what: 'confusion',
    lol: 'reactLaugh', lmao: 'reactLaugh', ok: 'statement',
    okay: 'statement', cool: 'statement', nice: 'hype', fire: 'hype',
    wsg: 'greeting', sup: 'greeting', thanks: 'thanksReply',
    sorry: 'apologyReply', please: 'request', what: 'confusion'
  };
  if (oneWord[bare]) return oneWord[bare];

  if (has(t, /\b(crash out|crashing out|finna crash|gonna crash|i cant do this anymore|everything is falling apart|wanna disappear|want to disappear)\b/)) return 'venting';
  if (has(t, /\b(what are you doing|what you doing|what you on|whats the move|what is the move)\b/)) return 'smalltalk';
  if (has(t, /\b(be right back|got to go|gtg|brb)\b/)) return 'signoff';
  if (has(t, /\bon my way\b/)) return 'hype';
  if (has(t, /\b(what do you mean|i dont get it|i don't get it|im confused|i'm confused|confusing)\b/)) return 'confusion';
  if (has(t, /\b(wish me luck|i give up|i cant do this|i can't do this|im nervous|i'm nervous|big day tomorrow|interview tomorrow|nervous about)\b/)) return 'encouragement';
  if (has(t, /\b(can you|could you|will you|please help|help me|do me a favor|send me|tell me a joke|give me)\b/)) return 'request';
  // Directed at the bot beats preference parsing: "i hate you"
  // is an insult, not a dislike of the topic "hate".
  if (has(t, /\b(hate you|love you|you suck|shut up)\b/)) {
    return /\blove you\b/.test(t) ? 'complimentReply' : 'insultReply';
  }
  // Negation first: "i dont like X" is NOT "i like X".
  if (has(t, /\b(i )?(dont|don't|do not|never|not really) (like|love|enjoy)\b|\bi (hate|dislike|despise|cant stand|can't stand)\b/)) return 'dislikeReact';
  if (has(t, /\bi (really )?(love|like|enjoy|adore)\b(?! you jarvis| you$)/)) return 'likeReact';
  if (has(t, /\bwhy did the \w+\b.*\?/)) return 'reactLaugh'; // joke setup

  if (/^(bye|goodbye|see ya|later|im out|i'm out|gtg|good ?night|gn)\b/.test(bare)) return 'signoff';
  if (has(t, /\b(thanks|thank you|thx|ty|appreciate (it|you|that))\b/)) return 'thanksReply';
  if (has(t, /\b(how are you|how you doing|hows it going|how's it going|you good|wbu|what about you|how you been|you straight)\b/)) return 'howAreYou';
  // Greeting = greeting words + at most a name/address word.
  // "hey zo" / "hi jo" / "yo jarvis" greet; "hey i love ranked"
  // does not (it falls through to likeReact below).
  if (isGreeting(bare)) return 'greeting';
  if (has(t, /\b(ur|your|youre|you are) (actually )?(funny|goated|tuff|the best|him|her)\b|\bthat (reply )?was (clean|tuff|fire)\b|\bu ate that\b|^w (cash|zo|jo|jarvis)\b|\b(cash|zo|jo|jarvis) (lowkey |actually )?(goated|funny|tuff|elite)\b|\b(ur|your) the best bot\b/)) return 'complimentReply';
  if (has(t, /\b(good bot|best bot|(you'?re|you are) (so )?(funny|smart|cool|the best|elite|goated|him|awesome)|love you|you'?re awesome|nice one( jarvis)?|well done|good job|good one)\b/)) return 'complimentReply';
  if (has(t, /\b(shut up|stupid|dumb|idiot|trash bot|hate you|you suck|useless|annoying bot|bad bot|(you'?re|you are) (dumb|stupid|trash|annoying|useless))\b/)) return 'insultReply';
  if (has(t, /\b(lol|lmao|lmfao|haha+|im dead|i'm dead|thats funny|that's funny|💀|😭)\b/) && bare.split(/\s+/).length <= 8) return 'reactLaugh';
  if (has(t, /\b(im|i'm|i am|feeling) (so )?(sad|down|depressed|crying|lonely|miserable)\b|\bbad day\b|\bi miss\b|\bwant to cry\b/)) return 'reactSad';
  if (has(t, /\b(im|i'm|i am|feeling) (so )?(mad|angry|pissed|annoyed|furious|heated)\b|\bthat (pissed|annoys|annoyed) me\b|\bi hate (this|that|it)\b/)) return 'reactAngry';
  if (has(t, /\b(wait what|no way|omg|oh my god|thats insane|that's insane|wtf|you'?re lying|for real\?|holy shit|deadass no way)\b/)) return 'reactShock';
  if (has(t, /\b(wym|what do you mean|i dont get it|bro said what|said what now|run that back|what does that even mean)\b/) || /^\?{2,}/.test(bare)) return 'confusion';
  if (has(t, /\b(sorry|my bad|i apologize|forgive me)\b/) && bare.split(/\s+/).length <= 8) return 'apologyReply';
  if (has(t, /\b(date me|marry me|kiss me|you'?re cute|be my (boyfriend|girlfriend|bf|gf)|i like you jarvis|love you jarvis)\b/)) return 'flirtDeflect';
  if (has(t, /\b(need to vent|venting|rant incoming|im so done|i'?m so done|everything sucks|worst day ever|im so tired of|i cant take this|i can't take this|so stressed|stressing me out)\b/)) return 'venting';
  if (has(t, /\b(need advice|what should i do|help me decide|advice please|should i .+ or )\b/)) return 'advice';
  if (has(t, /\b(guess what|i finally|i just (won|passed|aced|got the job|got promoted|got a promotion)|we won the|i did it|i won|got promoted|new personal record|hit a pr)\b/)) return 'bragging';
  if (has(t, /\b(so basically|long story|you wont believe|you won'?t believe|story time|guess what happened|yesterday i|last night i|so i was)\b/)) return 'storyReact';
  if (/^should i\b/.test(bare)) return 'opinion';
  if (/^do you (like|love|hate|fw)\b/.test(bare)) return 'opinion';
  if (/^(is|are|was|were|do|does|did|can|could|will|would|have|has|should)\b/.test(bare)
    && !/\b(better|best|worst|favorite|favourite)\b/.test(bare)) return 'yesNo';
  if (has(t, /\b(who invented|when did|how many|how much is|capital of|what year|who wrote|how tall is|how old is)\b/)) return 'factQuestion';
  if (has(t, /\b(what do you think|your (take|opinion|thoughts)|thoughts on|would you rather|should i|best|worst|favorite|favourite|rate (it|this|that)|do you like|you like)\b/)) return 'opinion';
  if (has(t, /\b(bored|boring|nothing to do|so dull)\b/)) return 'bored';
  if (has(t, /\b(hungry|starving|pizza|burger|wings|snack|snacks|food|eat|eating|dinner|lunch|breakfast|tacos|sushi|ramen|fries|chicken|meal)\b/)) return 'food';
  if (has(t, /\b(game|gaming|ranked|queue|lobby|clutch|aim|ping|lag|controller|valorant|fortnite|minecraft|roblox|cod|apex|league|rematch|win streak)\b/)) return 'gaming';
  if (has(t, /\b(money|paid|payday|broke|rich|rent|price|expensive|cheap|bank|wallet|bag|dollars|bucks|salary|bills)\b/)) return 'money';
  if (has(t, /\b(school|homework|exam|class|teacher|college|assignment|deadline|work|shift|boss|meeting|job|study|studying|grades)\b/)) return 'schoolWork';
  if (has(t, /\b(cant sleep|can't sleep|insomnia|3am|2am|4am|up late|no sleep|tired|sleep schedule|midnight)\b/)) return 'lateNight';
  if (has(t, /\b(idk|i don'?t know|not sure|no idea|dunno)\b/)) return 'idk';
  if (/^\s*why\b/.test(bare)) return 'why';
  if (/^\s*how\b/.test(bare)) return 'how';
  if (/^(is|are|was|were|do|does|did|can|could|will|would|have|has|should)\b/.test(bare)) {
    return 'yesNo';
  }
  if (/^(what|who|when|where|which)\b/.test(bare) || /\?$/.test(String(text ?? '').trim())) return 'question';
  if (has(t, /\b(i agree|exactly|facts|so true|thats true|that's true|same here|fr fr)\b/)) return 'agree';
  if (has(t, /\b(i disagree|thats cap|that's cap|nah thats cap|not true|you'?re wrong|ur wrong|ur tweaking|youre tweaking)\b/)) return 'disagree';
  if (has(t, /\b(lets go|let's go|we won|i won|got the job|passed|aced|huge w|big w)\b/)) return 'hype';
  return 'statement';
}


// Full read of a message: intent + topic + negation + question type
// + niche. This drives accurate replies and the accuracy test table.
export function analyzeMessage(text, { names = [] } = {}) {
  const normalized = expandAbbreviations(text);
  const category = classifyMessage(text, { names });
  const negated = /\b(dont|don't|do not|never|not|no longer|cant|can't|wont|won't)\b/.test(normalized);
  let questionType = null;
  if (category === 'yesNo') questionType = 'yesNo';
  else if (category === 'opinion') questionType = 'opinion';
  else if (category === 'factQuestion') questionType = 'fact';
  else if (category === 'why') questionType = 'why';
  else if (category === 'how') questionType = 'how';
  else if (category === 'question' || normalized.endsWith('?')) questionType = 'open';
  // Topic: preference phrase first ("i dont like pineapple pizza"),
  // then the generic extractor.
  let topic = null;
  // Social/function categories never carry a topic, whatever word
  // followed the greeting/thanks/sorry.
  const NO_TOPIC_CATS = new Set([...MEANING_FIRST_CATEGORIES,
    'venting', 'reactSad', 'encouragement', 'reactLaugh', 'agree',
    'disagree',
    'reactShock', 'capsReact']);
  const pref = normalized.match(/\b(?:like|love|hate|dislike|enjoy|adore|stand)\s+([a-z0-9' -]{3,40})/)?.[1];
  if (pref && ['likeReact', 'dislikeReact'].includes(category)) {
    topic = cleanTopicWords(
      pref.replace(/\b(so much|at all|anymore|fr|for real|right now).*$/, ''),
      { names });
  }
  if (!topic && !NO_TOPIC_CATS.has(category)) {
    topic = extractTopic(normalized, names);
  }
  const letters = String(text ?? '').replace(/[^a-zA-Z]/g, '');
  const caps = letters.length >= 4
    && letters === letters.toUpperCase();
  return {
    category, topic, negated, questionType, caps, normalized,
    niche: detectNiche(normalized)?.name ?? null
  };
}

const LIKE_TOPIC = [
  'ok {topic} is good tho', '{topic}?? yeah fair', 'i fw {topic}',
  'wait {topic} is actually good', 'nah {topic} is good',
  '{topic} enjoyer huh', 'finally, {topic} respect',
  'yeah {topic} is up there', 'ok taste', '{topic} is fine, yall hate for no reason',
  'i get it, {topic} is good', 'lowkey {topic} is good'
];
const DISLIKE_TOPIC = [
  'yeah {topic} is bad', '{topic}?? nah', 'nah i get it, {topic} sucks',
  '{topic} is not it', 'fair, {topic} is washed',
  'ok {topic} hate, valid', 'yeah {topic} got boring',
  '{topic} is just ok at best', 'respect, {topic} is bad',
  'i tried {topic}. no', '{topic} fans are loud about nothing',
  'yeah no, {topic} is bad'
];

// A contextual slang reply to a human (or bot) message.
// A question or a direct request, with the bot's name stripped off the front.
export function looksLikeAskOrCommand(text, bot = null) {
  let t = String(text).toLowerCase().trim();
  const label = String(bot?.label ?? '').toLowerCase();
  if (label) t = t.replace(new RegExp(`^@?${label}[ ,:]*`), '');
  return /\?/.test(t)
    || /^(can|could|do|does|did|are|is|what|who|why|how|when|where|will|would|should|speak|tell|explain|put|show|give|say|talk)\b/.test(t);
}

export function replyLine(bot, text, {
  rng = Math.random, recent = null, speaker = null, fromBot = false,
  vibe = 'normal', ownerTrends = []
} = {}) {
  // Religion questions get the sourced answer, never a random slang
  // bank ("tell me about islam" must not come back as "i tried islam").
  const religious = religionReplySync(text);
  if (religious) return religious;
  const profile = personalityFor(bot);
  const read = analyzeMessage(text, { names: [bot?.label, speaker].filter(Boolean) });
  let category = meanCategory(read.category, vibe, rng, profile);
  if (category === 'yesNo') category = rng() < 0.62 ? 'yes' : 'no';
  // A question or command the engine could not read must not get an
  // agree/hype/statement reply ("cash can u die" -> "not a chance bro").
  // Ask for a clearer version instead.
  if (looksLikeAskOrCommand(text, bot)
    && ['agree', 'disagree', 'statement', 'hype', 'storyReact', 'bragging', 'reactLaugh'].includes(category)) {
    category = 'confusion';
  }
  if (fromBot && ['statement', 'agree', 'disagree', 'question'].includes(category)) {
    // Banter role: instigators clap back, reactors react, deadpan
    // bots mostly let it sit.
    const clapBack = { instigator: 0.75, hype: 0.5, reactor: 0.4, deadpan: 0.3 }[profile.role] ?? 0.55;
    category = rng() < clapBack ? 'banterReply' : category;
  }
  // Niche/trend awareness: when they mention a niche (ranked, anime,
  // sneakers...) answer from that pack often — density scales with
  // vibe, never every message. Owner-added trends get referenced too.
  const nicheCats = ['statement', 'gaming', 'food', 'money',
    'schoolWork', 'bored', 'takes'];
  // A niche the bot actually cares about gets answered from that
  // pack most of the time; other niches only sometimes.
  const nicheChance = profile.niches?.includes(read.niche)
    ? 0.85 : 0.3 + trendChance(vibe) * 0.5;
  if (!fromBot && read.niche && nicheCats.includes(category)
    && rng() < nicheChance) {
    // Prefer a pack line that actually references what they said
    // (the detected keyword) over a generic niche line.
    const keyword = detectNiche(read.normalized)?.keyword ?? '';
    let line = nicheLine(bot, read.niche, { rng });
    for (let i = 0; i < 3 && line && keyword
      && !line.toLowerCase().includes(keyword); i++) {
      line = nicheLine(bot, read.niche, { rng });
    }
    if (line) return styleLine(line, profile, { rng, category, catchphrase: false });
  }
  if (!fromBot && ownerTrends.length && category === 'statement' && rng() < trendChance(vibe) * 0.5) {
    const trend = ownerTrends[Math.floor(rng() * ownerTrends.length) % ownerTrends.length];
    if (read.normalized.includes(String(trend).toLowerCase().split(' ')[0])) {
      return styleLine(pick(rng, [`${trend}??`, `ok ${trend}`,
        `${trend}, thoughts`, `wait ${trend}`]), profile,
        { rng, category, catchphrase: false });
    }
  }
  // Like/dislike replies name the actual thing, with the right sign.
  if (read.topic && (category === 'likeReact' || category === 'dislikeReact')) {
    const bank = category === 'likeReact' ? LIKE_TOPIC : DISLIKE_TOPIC;
    return styleLine(fill(pick(rng, bank), { topic: read.topic }), profile,
      { rng, category, catchphrase: false });
  }
  const topicCats = ['opinion', 'question', 'statement', 'food', 'gaming',
    'money', 'schoolWork', 'bored', 'takes', 'banterReply', 'agree', 'disagree',
    'likeReact', 'dislikeReact', 'factQuestion', 'why', 'how'];
  const topic = topicCats.includes(category) ? read.topic : null;
  // Opinion/question replies must take on THAT topic, not a random one.
  // Opinionated bots name the topic and take a side; quiet ones
  // answer around it.
  const topicChance = category === 'factQuestion' ? 0
    : ['opinion', 'question'].includes(category) && topic
      ? 0.45 + profile.opinion * 0.35 : 0.15;
  // Sincere "are you a bot?" gets a straight answer, never a dodge.
  if (read.category === 'identityQuestion' && isSincereBotQuestion(text)) {
    return styleLine(pick(rng, HONEST_IDENTITY), profile,
      { rng, category, catchphrase: false });
  }
  let line = generateLine(bot, {
    category, rng, topic, name: category === 'identityQuestion' ? (bot?.label ?? 'me') : fromBot ? speaker : null, recent, topicChance, profile
  });
  // Bounce it back rarely, and only when the message actually
  // gave us something to bounce: never on greetings, one-word
  // messages, or short reactions.
  const askBack = ({ reactor: 0.08, hype: 0.06, instigator: 0.05, deadpan: 0.02 }[profile.role] ?? 0.05)
    + profile.energy * 0.02;
  const inputWords = read.normalized.split(/\s+/).filter(Boolean).length;
  const askCats = ['statement', 'opinion', 'storyReact', 'bored', 'gaming',
    'food', 'money', 'schoolWork', 'agree', 'disagree', 'takes'];
  if (!fromBot && rng() < askBack && askCats.includes(category)
    && (inputWords >= 5 || category === 'storyReact')
    && !line.includes('?')) {
    const back = generateLine(bot, { category: 'questionBack', rng, recent, profile });
    line = `${line.replace(/\.+$/, '')}. ${back}`;
  }
  return line;
}

// Stateful per-bot voice: seeded RNG + recent-lines ring buffer, so a
// bot never repeats itself inside the last `window` lines it said.
export function createVoice(bot, { seed = null, window = 150, profile = null } = {}) {
  profile = profile ?? profileFor(bot);
  const rng = seededRng(seed ?? profile.seed);
  const recent = [];
  const recentSet = new Set();
  const remember = (line) => {
    recent.push(line);
    recentSet.add(line);
    while (recent.length > window) recentSet.delete(recent.shift());
    return line;
  };
  return {
    profile,
    personality: profile,
    recent: () => [...recent],
    line: (category = 'statement', opts = {}) =>
      remember(generateLine(bot, { category, rng, recent: recentSet, profile, ...opts })),
    reply: (text, opts = {}) =>
      remember(replyLine(bot, text, { rng, recent: recentSet, ...opts }))
  };
}

// Shared voices for the live army, keyed by bot id/label, bounded.
const voices = new Map();
export function voiceFor(bot) {
  // Key includes the stored personality, so a reroll/trait change/
  // drift update takes effect on the next message instead of being
  // stuck behind a cached voice.
  const profile = personalityFor(bot);
  const key = `${bot?.id ?? bot?.label ?? bot ?? 'jarvis'}:${JSON.stringify(profile.stored)}`;
  if (!voices.has(key)) {
    if (voices.size >= 200) voices.delete(voices.keys().next().value);
    voices.set(key, createVoice(bot, { profile }));
  }
  return voices.get(key);
}
export const resetVoices = () => voices.clear();

// A short exchange where bots actually talk to each other: opener,
// then each next line reacts to the previous line's category, names
// get dropped, no line repeats inside the exchange.
export function banterExchange(bots, { turns = 4, topic = null, rng = Math.random, ownerTrends = [], vibe = 'normal' } = {}) {
  const cast = (Array.isArray(bots) ? bots : [bots]).filter(Boolean);
  if (cast.length < 2) return [];
  const subject = topic || pick(rng, BANTER_TOPICS);
  const voicesByLabel = new Map(cast.map((b) => [
    String(b?.label ?? b), createVoice(b, { seed: hashSeed(`${b?.label ?? b}:${Math.floor(rng() * 1e9)}`) })
  ]));
  const used = new Set();
  const out = [];
  let prev = null;
  let prevCategory = null;
  let heatStreak = 0; // consecutive roast/disagree turns

  for (let i = 0; i < turns; i++) {
    const bot = cast[i % cast.length];
    const label = String(bot?.label ?? bot);
    const other = cast[(i + 1) % cast.length];
    const otherLabel = String(other?.label ?? other);
    const voice = voicesByLabel.get(label);

    const profile = voice.profile;
    let pool;
    const prevBase = String(prevCategory ?? '').replace(/Mean$|Brutal$/, '')
      .replace('insult', 'roast').replace('banter', 'banterReply');
    if (i === 0) pool = ['banterOpen'];
    else if (i === turns - 1 && turns > 2) {
      // Land it. The last line of an exchange that opens a new
      // question or plants a fresh take reads like a loop that
      // got cut off; a laugh/agree/dry reply reads like people
      // who are done and hand the room back.
      pool = ['agree', 'reactLaugh', 'banterReply'];
    } else if (heatStreak >= 2) {
      // Two roasts/disagreements in a row is the bit; a third is
      // bots beefing for nobody. De-escalate into humor.
      pool = ['reactLaugh', 'agree', 'banterReply'];
    } else if (prevBase === 'banterOpen' || prevBase === 'questionBack') {
      pool = ['banterReply', 'agree', 'disagree', 'takes', 'opinion'];
    } else if (prevBase === 'roast') pool = ['roast', 'banterReply', 'reactLaugh'];
    else if (prevBase === 'hype') pool = ['hype', 'agree', 'banterReply'];
    else if (prevBase === 'disagree') pool = ['banterReply', 'roast', 'agree'];
    else pool = ['banterReply', 'agree', 'disagree', 'roast', 'hype', 'questionBack', 'takes'];
    // Banter role bends the pool: instigators roast/start, reactors
    // agree/laugh/ask, hype bots hype, deadpan stays dry and short.
    const roleWeights = {
      instigator: { roast: 2.2, banterReply: 1.8, disagree: 1.6, hype: 0.6 },
      reactor: { agree: 2, reactLaugh: 1.8, questionBack: 1.6, roast: 0.5 },
      hype: { hype: 2.4, agree: 1.8, roast: 0.7 },
      deadpan: { agree: 1.6, disagree: 1.6, takes: 1.4, hype: 0.25, questionBack: 0.5 }
    }[profile.role] ?? {};
    let category = pool[0];
    if (pool.length > 1) {
      let total = 0;
      const weights = pool.map((c) => {
        let w = roleWeights[c] ?? 1;
        if (c === 'roast') w *= profile.mean >= 0.7 ? 1.6 : profile.mean <= 0.25 ? 0.4 : 1;
        total += w;
        return w;
      });
      let roll = rng() * total;
      for (let k = 0; k < pool.length; k++) {
        roll -= weights[k];
        if (roll <= 0) { category = pool[k]; break; }
      }
    }

    category = meanCategory(category, vibe, rng, profile);
    const name = i === 0 ? otherLabel : (rng() < 0.45 ? String(prev?.label ?? otherLabel) : null);
    // Openers: sometimes the bot's own topic/catchphrase, sometimes
    // its favorite niche / live trends, else the banter bank.
    let text;
    const openRoll = i === 0 ? rng() : 1;
    if (i === 0 && openRoll < 0.2 && profile.topics?.length) {
      const t = pick(rng, profile.topics);
      text = styleLine(pick(rng, [
        `yo ${otherLabel}, ${t}??`,
        `${otherLabel}, ${t}. thoughts`,
        `${t} again huh`,
        `ok ${t}, defend it`
      ]), profile, { rng, category: 'banterOpen' });
    } else if (i === 0 && openRoll < 0.5) {
      const niche = nicheBanter(bot, { rng, ownerTrends });
      text = styleLine(niche.toLowerCase().includes(otherLabel.toLowerCase())
        ? niche : `${otherLabel}, ${niche}`, profile,
        { rng, category: 'banterOpen', catchphrase: false });
    } else {
      // An explicit topic (the room's actual subject) anchors the
      // exchange; a picked banter topic stays seasoning. At 0.12
      // flat, exchanges about "ranked" never mentioned ranked.
      const topicChance = i === 0 ? 0.35 : topic ? 0.35 : 0.12;
      text = voice.line(category, { topic: subject, name, topicChance });
    }
    let guard = 0;
    while (used.has(text) && guard++ < 10) {
      const topicChance = i === 0 ? 0.35 : topic ? 0.35 : 0.12;
      text = voice.line(category, { topic: subject, name, topicChance });
    }
    used.add(text);
    const entry = { label, text, category, topic: subject };
    out.push(entry);
    prev = entry;
    prevCategory = category;
    heatStreak = /roast|disagree|insult/i.test(category)
      ? heatStreak + 1 : 0;
  }
  return out;
}

// Honest reachable-space count: unique cores x opener options x
// tail options, applying generateLine's actual suppression rules
// (no opener before yo/aye/ok/... cores, no tail after a question,
// a tail the core already ends with adds nothing). Topic-template
// lines, emoji variants, and question-back appends are NOT counted,
// so this is a lower bound on unique replies.
export function combinatorialSpace() {
  const openers = [...new Set(OPENERS)];
  const tails = [...new Set(TAILS)];
  const cores = new Set();
  for (const bank of Object.values(BANKS)) for (const c of bank) cores.add(c);
  let total = 0;
  for (const core of cores) {
    const first = core.toLowerCase().split(/\s+/)[0];
    let openerOptions = OPENER_SUPPRESSED.has(first) ? 1 : openers.length;
    if (!OPENER_SUPPRESSED.has(first) && openers.includes(first)) openerOptions -= 1;
    let tailOptions = core.trim().endsWith('?') ? 1 : tails.length;
    if (tailOptions > 1) {
      const lower = core.toLowerCase();
      tailOptions -= tails.filter((t) => t && lower.endsWith(t)).length;
    }
    total += openerOptions * tailOptions;
  }
  return total;
}

export function lineBankStats() {
  const cores = Object.values(BANKS).reduce((n, arr) => n + arr.length, 0);
  return {
    categories: CATEGORIES.length,
    cores,
    topicCores: TOPIC_CORES.length,
    openers: new Set(OPENERS).size,
    tails: new Set(TAILS).size,
    combinations: combinatorialSpace()
  };
}
