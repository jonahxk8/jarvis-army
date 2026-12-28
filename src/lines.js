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

export { hashSeed, seededRng };
export {
  ARCHETYPES, ARCHETYPE_IDS, BANTER_ROLES, HUMOR_STYLES, LENGTHS,
  NUMERIC_TRAITS, TYPING_STYLES, describePersonality, normalizeDrift,
  normalizePersonality, personalityFor, personalityPrompt,
  rerollPersonality, setPersonalityTrait, styleLine
} from './personality.js';

export function profileFor(bot) {
  return personalityFor(bot);
}

// Openers/tails are seasoning, not the meal: whether they appear at
// all scales with the bot's slang density, and address-word openers
// (bro/chat/twin) only come from bots whose address word that is.
const OPENERS = [
  '', 'yo', 'aye', 'ngl', 'lowkey', 'deadass', 'bro', 'nah',
  'wait', 'honestly', 'ok but', 'listen', 'no way', 'damn', 'hmm',
  'aight', 'bet', 'chat', 'twin', 'hold on', 'look', 'anyways',
  'bruh', 'man', 'well', 'actually', 'oh', 'lol', 'ok so', 'so',
  'right', 'eh', 'huh', 'no because', 'ok', 'yeah', 'nah wait',
  'wait actually', 'hmm ok', 'oh wait', 'wait no', 'okay so',
  'so yeah', 'right so', 'well then', 'hm', 'thing is'
];
// Low-slang bots stick to these; the rest is for slang-heavy bots.
const MILD_OPENERS = new Set(['', 'yo', 'aye', 'nah', 'wait', 'honestly',
  'ok but', 'hmm', 'look', 'anyways', 'well', 'actually', 'oh', 'damn',
  'bruh', 'man', 'listen', 'ok so', 'so', 'right', 'eh', 'huh', 'ok',
  'yeah', 'nah wait', 'wait actually', 'hmm ok', 'hold on']);

const TAILS = [
  '', 'fr', 'ngl', 'deadass', 'i swear', 'real', 'facts',
  'lowkey', 'no lie', 'trust', 'bro', 'chat', 'twin', 'idk',
  'though', 'honestly', 'whatever', 'rn', 'lol', 'smh', 'bruh', 'man',
  'tbh', 'i guess', 'probably', 'maybe', 'or something', 'you know',
  'honestly though', 'or whatever', 'at least', 'i think',
  'for once', 'again'
];
const MILD_TAILS = new Set(['', 'real', 'though', 'honestly', 'idk', 'whatever', 'rn', 'lol', 'smh', 'tbh', 'i guess', 'probably', 'maybe', 'or something', 'you know', 'honestly though', 'or whatever']);
const ADDRESS_WORDS = new Set(['bro', 'chat', 'twin', 'gang', 'bestie']);

// Category cores. Short, talkable, combinable with openers/tails.
// {topic} and {name} slots are filled when available.
const BANKS = {
  greeting: [
    'yo what up', 'aye you good', 'whats good', 'yo yo', 'sup sup',
    'you alive over there', 'look who showed up', 'aye there you are',
    'what we on today', 'talk to me', 'you pulled up finally',
    'yo whats the word', 'oh you remembered us',
    'you been gone a minute', 'aye whats up', 'whats happening',
    'you look like you got news', 'spill it', 'yo stranger',
    'back again huh', 'thought you died or something', 'whats poppin'
  ],
  howAreYou: [
    'im straight, you good?', 'chillin honestly, you?', 'im good, wbu',
    'alive and causing problems', 'im good, whats up with you',
    'cant complain, you straight?', 'im vibing, talk to me',
    'awake unfortunately, you?', 'im cool, whats the move',
    'running on no sleep but we ball', 'im solid, you eaten yet',
    'good good, whats new', 'im here, thats something',
    'half asleep, you?', 'im chilling, hows your day going',
    'all good on my end, you?', 'im straight, dont worry about me',
    'good enough, you?', 'im good, you look tired though'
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
    'nah thats cap', 'i dont know about that one', 'hard disagree',
    'you lost me there', 'that aint it', 'yeah no',
    'we not doing that', 'thats a wild take', 'im not buying it',
    'you reaching now', 'nah run that back', 'that take is just wrong',
    'i see the vision but no', 'thats where you lost me',
    'absolutely not bro', 'you tweaking', 'that sounds made up',
    'counterpoint: nah', 'we gotta talk about this take', 'nah nah nah'
  ],
  hype: [
    'thats huge', 'thats what im talking about', 'we up', 'thats a win',
    'thats actually huge', 'you did that', 'no way thats clean',
    'we might actually be back', 'okay that was actually clean', 'okay go off then',
    'thats tough', 'nah you actually did that', 'since when can you do that',
    'okay that was a run', 'we winning today', 'say it louder',
    'thats actually good', 'okay i see you', 'the comeback is real',
    'thats how you do it', 'wait thats actually big'
  ],
  roast: [
    'you talk a lot for someone with that record', 'bold words, zero evidence',
    'your confidence is doing all the work', 'you built like a loading screen',
    'that take had no business being typed', 'you argue like the wifi is lagging',
    'background character energy, loudest mouth here', 'you talk like a background character who thinks hes the lead',
    'that was a lot of words for nothing', 'you got no presence and all the confidence',
    'you really said that with your whole chest', 'the delusion is impressive honestly',
    'you stay losing arguments to yourself', 'that opinion needs a helmet',
    'you type like you are speedrunning being wrong', 'bro thinks hes the main guy here',
    'your takes come with a warning label', 'that was brave and incorrect',
    'you lost and still talking', 'confidence level: unearned'
  ],
  bored: [
    'same, chat is dead rn', 'we need drama or snacks', 'boredom is winning today',
    'somebody start something', 'im about to start talking to myself',
    'this silence is loud', 'we need a topic asap', 'drop a hot take or something',
    'im so bored i might do homework', 'entertain me chat', 'we really got nothing going on',
    'someone queue a game', 'the group chat needs CPR', 'im refreshing nothing at this point',
    'bored as hell rn', 'we need chaos, controlled chaos', 'talk about anything, im begging',
    'this feels like a waiting room', 'somebody say something', 'we really got nothing to talk about huh'
  ],
  gaming: [
    'queue up then', 'one more game never means one', 'we running it back',
    'that lobby was not ready for us', 'my aim said not today',
    'ranked is a horror game', 'we got sold by matchmaking', 'carry me im begging',
    'that clutch was personal', 'lag is my final boss', 'we do not talk about that round',
    'controller diff honestly', 'i was doing fine till i wasnt', 'that play was actually nasty',
    'we need a rematch asap', 'my ping is doing parkour', 'that loss hurt my soul',
    'win streak starts now, trust', 'somebody clip that', 'we got robbed and you know it'
  ],
  food: [
    'now im hungry, thanks', 'food run when', 'that sounds good as hell rn',
    'i could eat that every day', 'snacks solve most problems', 'we need wings immediately',
    'that meal would fix my whole mood', 'dont talk about food, im starving',
    'leftovers at midnight again', 'that combo actually works',
    'im ordering, who wants in', 'food coma speedrun', 'that plate did not stand a chance',
    'we eating good today', 'hunger is making decisions for me', 'that snack never misses',
    'i need a bite of that', 'kitchen raid arc', 'that sounds like a cheat meal',
    'eat first, talk later'
  ],
  money: [
    'money talk makes me itchy', 'we need money', 'thats rent money bro',
    'my wallet just flinched', 'rich in spirit, broke in real life', 'that price is disrespectful',
    'we budgeting or we balling', 'payday cant come fast enough', 'thats a want not a need',
    'im saving by not looking', 'broke and it shows', 'that deal is actually solid',
    'money gone before it arrived', 'we need money that actually shows up', 'thats expensive for no reason',
    'my bank app judges me', 'we up one day. maybe', 'thats a future me problem',
    'spending money i dont have yet', 'the grind is grinding me'
  ],
  schoolWork: [
    'school is draining my battery', 'that assignment can wait, probably', 'work got me in a headlock',
    'deadline jumpscare again', 'i studied by osmosis', 'that class is a sleep aid',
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
    'my eyes are burning but im here', 'late night vc energy', 'we gotta fix this schedule someday',
    'dark outside, thoughts loud', 'insomnia speedrun any percent', 'bed is right there and im ignoring it',
    'night shift in the group chat'
  ],
  takes: [
    'hot take: most people just follow the crowd', 'unpopular opinion, mornings are a scam',
    'loyal people are rare and it shows fast', 'take: being early is overrated',
    'most arguments online are just boredom', 'people remember the embarrassing stuff forever, thats it',
    'confidence fixes half of everything, the other half is luck', 'the group chat decides the vibe, always',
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
    'rate it out of ten', 'you in or out', 'whats the move then',
    'you eaten today?', 'when did that happen', 'you serious rn?',
    'whats stopping you', 'you want the honest answer or the nice one'
  ],
  banterOpen: [
    'yo {name} you awake', '{name} talk to me', 'aye {name}, hot take, go',
    '{name} you been quiet, suspicious', 'its dead in here, {name} say something',
    '{name} you alive or what', 'yo {name} we settling this now',
    '{name} tell them what you told me', 'somebody get {name} in here',
    '{name} you owe me a rematch', 'aye {name} whats the move',
    '{name} say something', 'yo {name}, {topic}, thoughts',
    'we talking about {topic} today', '{name} defend yourself',
    'ok {name} explain yourself', '{name} you seeing this chat',
    'somebody wake {name} up', '{name} drop the lore', 'yo {name} dont hide'
  ],
  banterReply: [
    'nah you bugging {name}', 'ok {name}', '{name} always got something to say',
    'thats crazy coming from you', 'you would say that', 'ok and? keep going',
    '{name} thinks hes that guy', 'we not letting that slide', 'ok that was good, ill give you that',
    'thats cap and you know it', 'nah tell the truth {name}', 'you stay starting stuff',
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
    'my brain just blue screened', 'absolutely unhinged, continue'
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
    'obviously', 'yes, hurry up', 'thats a yes from me', 'bet, yes',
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
    'you owe me snacks now', 'always, thats the job', 'bet, anytime',
    'dont thank me, thank the vibe', 'i got you, dont make it weird', 'easy work',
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
    'that roast was mid at best', 'ouch, anyway', 'you done? cool',
    'you rehearsed that and it still sucked', 'that almost hurt, try again',
    'you argue slow and wrong', 'say it with your chest next time',
    'weird way to say you love me', 'nobody cares, and i say that as the one you are talking to',
    'you really typed that and hit send'
  ],
  opinion: [
    'overrated but fun, thats my take', 'honestly its solid, not great',
    'i rate it a strong seven', 'its good, people just hate for sport',
    'lowkey underrated, fight me', 'its mid with good marketing',
    'i respect it, wouldnt choose it', 'thats a good pick honestly',
    'its giving try-hard but it works', 'solid choice',
    'i have thoughts and theyre spicy', 'its fine, yall dramatic',
    'underrated, trust me', 'overhyped, there i said it',
    'its a classic for a reason', 'i mess with it heavy',
    'not for me but i get it', 'that take is actually fair',
    'its good when it wants to be', 'middle of the pack, honestly'
  ],
  why: [
    'because the universe said so', 'honestly? vibes', 'nobody knows, we just roll with it',
    'thats the million dollar question', 'because chat demanded it',
    'reasons above my clearance', 'it just be like that sometimes',
    'probably money, its always money', 'because somebody had to',
    'the lore is deep on that one', 'dont question the process',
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
    'thats the mood today', 'fair, continue', 'that tracks honestly',
    'chat is listening', 'thats a whole saga', 'you spitting facts rn',
    'i was just thinking that', 'thats it',
    'noted', 'thats wild, go on', 'same honestly',
    'you said what everyone thinking', 'thats the truth nobody admits',
    'ok i see you', 'wait thats actually true', 'good to hear honestly',
    'thats the post, thats it', 'mood, honestly', 'you get it'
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
    'good question, id check that before i cap', 'off top of my head? not sure, dont quote me',
    'thats a google question, id look it up', 'i got a guess but i wont sell it as fact',
    'chat probably knows, check with them', 'let me think... yeah id verify that one',
    'thats above my pay grade but interesting', 'honestly id look that up, dont trust a bot',
    'my brain says maybe, my gut says check', 'thats lore i dont have yet',
    'ask me about the group chat, that i can check', 'uncertain, and i wont invent a number'
  ],
  storyReact: [
    'wait wait, start from the top', 'nah this is getting good, continue',
    'oh story time, go', 'and then what happened??',
    'this is better than tv, continue', 'i need every detail, dont skip',
    'the plot thickens, go on', 'you cant drop that and stop',
    'im listening, continue', 'that escalated exactly how i feared',
    'so basically chaos, continue', 'this lore is crazy, more'
  ],
  flirtDeflect: [
    'im flattered but im literally software', 'im software, lower your standards elsewhere',
    'chat is watching, behave', 'im taken by the group chat, sorry',
    'thats sweet, im still a bot though', 'we can be friends, thats the offer',
    'my heart is a server rack. thanks though', 'smooth, but im out of your league and species',
    'ill take the compliment and run', 'date the vibe, not the bot'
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
    'back from the dead, respect', 'we were about to send a search party',
    'aye, missed you or whatever', 'back from the dead huh',
    'you been gone a minute, spill the lore', 'welcome back, what did we miss'
  ],
  newPerson: [
    'yo new face, welcome in', 'aye welcome, dont be shy',
    'new person alert, introduce yourself', 'welcome to the chaos',
    'yo, you picked a good chat, probably', 'new person, welcome',
    'we dont bite. the bots might', 'welcome in, say something'
  ],
  deadChat: [
    'chat died and nobody told me', 'somebody say something, anything',
    'the silence is actually loud rn', 'drop a hot take, i dare you',
    'who ate today, be honest', 'whats everyone actually doing rn',
    'unpopular opinion time, go', 'the vc is right there just saying',
    'rate your day out of ten, chat', 'who got lore, we need lore',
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
    'saving that one', 'ok photographer era',
    'that pic goes hard', 'wait thats actually fire', 'good pic'
  ],
  capsReact: [
    'WHY ARE WE YELLING', 'ok volume down, energy up, i hear you',
    'caps lock is doing overtime', 'i can hear you from here bro',
    'matching energy: LETS GO', 'breathe, then say it normal',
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
    'the vc lore tonight is gonna be crazy', 'yall in vc without me is foul',
    'mic check, who talking in there', 'vc is loud rn'
  ],
  callback: [
    'bro always talking about {topic}', 'not {topic} again, you obsessed',
    'here we go, {topic} arc returns', 'you and {topic}, a love story',
    'oh {topic} again', 'thats your whole personality at this point'
  ]
};

// Merge the extra bank (src/lines-extra.js) into every category.
for (const [cat, cores] of Object.entries(EXTRA_BANKS)) {
  BANKS[cat] = [...new Set([...(BANKS[cat] ?? []), ...cores])];
}

// Lines that name the thing they were talking about, so replies feel
// responsive instead of random.
const TOPIC_CORES = [
  'nah {topic} is actually crazy', '{topic}?? ok', 'we talking {topic} now',
  'everyone here has a {topic} opinion apparently', '{topic} is underrated honestly',
  '{topic} argument again, here we go', 'i got opinions about {topic}',
  '{topic} is either good or trash, no in between', 'dont get me started on {topic}',
  'oh {topic} again', 'people who know {topic} know',
  '{topic} is a whole personality for some people', 'that {topic} talk is fair',
  'we need to rank {topic} stuff at some point', '{topic} fans are intense',
  'honestly {topic} is good', '{topic} hate is loud in here',
  '{topic} has history, apparently', '{topic} at this hour is wild',
  'say what you want, {topic} holds up', '{topic} talk at this hour, bold',
  '{topic} is better than most things honestly', '{topic} fans are happy rn',
  'we need the full {topic} story', '{topic} again, clockwork',
  'the {topic} thing is real', 'everyone got opinions on {topic}',
  '{topic} arguments never end', 'rate {topic} out of ten, honest',
  '{topic} got presence, admit it', 'who put you on {topic}',
  'i think about {topic} more than i should', '{topic} people scare me a little'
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
const SLANG_TOKENS = new Set(['fr', 'ngl', 'deadass', 'lowkey', 'highkey', 'bro',
  'chat', 'twin', 'gang', 'bet', 'aura', 'cooked', 'slang', 'ong', 'type']);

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
    if (profile.length === 'short') w *= words <= 4 ? 1.4 : words <= 6 ? 1.05 : 0.8;
    else if (profile.length === 'long') w *= words >= 8 ? 1.8 : words >= 6 ? 1.25 : 0.7;
    if (containsProfanity(core)) {
      if (profile.profanity < 0.15) return 0;
      if (profile.profanity < 0.4) w *= 0.25;
      else if (profile.profanity > 0.65 && /roast|insult|banter/.test(category)) w *= 1.6;
    }
    if (name && core.includes('{name}')) w *= 3; // banter names names
    if (profile.slang < 0.3) {
      const slangy = core.toLowerCase().split(/[^a-z]+/)
        .filter((t) => SLANG_TOKENS.has(t)).length;
      w *= 0.55 ** slangy;
    }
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
  recent = null, topicChance = 0.38, profile = null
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
  const openerChance = 0.45 + prof.slang * 0.45;
  const tailChance = support ? 0.12 : 0.3 + prof.slang * 0.5;

  for (let attempt = 0; attempt < 30; attempt++) {
    const core = topic && rng() < topicChance
      ? pickCore(rng, TOPIC_CORES, prof, cat, name)
      : pickCore(rng, BANKS[cat], prof, cat, name);

    const parts = [];
    const opener = rng() < openerChance ? pick(rng, openerPool) : '';
    const coreStart = core.toLowerCase().split(/\s+/)[0];
    if (opener && coreStart !== opener.split(' ')[0]
      && !['yo', 'aye', 'ok', 'nah', 'wait', 'listen', 'bet', 'damn', 'hmm'].includes(coreStart)) {
      parts.push(opener);
    }
    parts.push(fill(core, { topic, name }));
    const questionCore = core.trim().endsWith('?')
      || /^(what|why|how|who|when|where|you good|you sure|rate)\b/i.test(core.trim());
    let catchphrase = null;
    if (!questionCore && !support && rng() < 0.08
      && prof.catchphrases?.length && core.split(/\s+/).length <= 6) {
      // Catchphrase instead of a generic tail, rarely, as its own beat.
      const phrase = pick(rng, prof.catchphrases);
      if (!parts.join(' ').toLowerCase().includes(phrase.toLowerCase())) catchphrase = phrase;
    } else if (!questionCore && rng() < tailChance * (parts.length > 1 ? 0.45 : 1)) {
      const tail = prof.address && rng() < 0.22 ? prof.address : pick(rng, tailPool);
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
  + 'should shall may might am an as by from up down out over under again just really very '
  + 'like about into than too also not no yes yeah nah bro fr ngl lowkey deadass lol lmao '
  + 'jarvis please tell say think know want get got go going gonna wanna gotta im ive dont cant '
  + 'wont isnt arent wasnt didnt havent hasnt lets thats whats hows').split(' '));

// Pull a topic phrase out of a message: "what do you think about
// pineapple pizza" -> "pineapple pizza". Null when nothing usable.
export function extractTopic(text) {
  const raw = String(text ?? '').replace(/<@!?\d+>|<#\d+>|https?:\/\/\S+/g, ' ');
  const quoted = raw.match(/["“]([^"”]{2,40})["”]/)?.[1];
  if (quoted) return quoted.trim().toLowerCase();

  const after = raw.match(/\b(?:about|on|of|like|rate|think of)\s+([a-z0-9][a-z0-9' -]{1,40})/i)?.[1];
  const clean = (phrase) => {
    const words = phrase.toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/)
      .filter(Boolean);
    while (words.length && STOPWORDS.has(words[0])) words.shift();
    while (words.length && STOPWORDS.has(words[words.length - 1])) words.pop();
    const kept = words.slice(0, 4).join(' ');
    return kept.length >= 3 ? kept : null;
  };
  if (after) {
    const topic = clean(after.replace(/\b(?:though|please|rn|today|now)\b.*$/i, ''));
    if (topic) return topic;
  }
  const words = raw.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  if (!words.length) return null;
  // Longest content word is usually the subject; category trigger
  // words themselves ("bored", "paid") make awkward topics.
  const triggers = new Set(['bored', 'paid', 'hungry', 'tired', 'sad', 'mad',
    'funny', 'stupid', 'thanks', 'ranked']);
  const sorted = words.sort((a, b) => b.length - a.length);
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
  broo: 'bro', damnn: 'damn', woww: 'wow', okk: 'ok', goo: 'go', letsgo: 'lets go'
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

// Classify an incoming message into a reply category. Order matters:
// specific feelings/topics before generic question shapes.
export function classifyMessage(text) {
  const normalized = expandAbbreviations(text);
  const t = ` ${normalized} `;
  const bare = normalized.replace(/[!?.\s]+$/, '');

  // One-word / tiny messages people actually send.
  const oneWord = {
    fr: 'agree', real: 'agree', facts: 'agree', bet: 'agree',
    yeah: 'agree', yep: 'agree', yes: 'agree', nah: 'disagree',
    nope: 'disagree', damn: 'reactShock', wow: 'reactShock',
    help: 'request', huh: 'confusion', what: 'confusion',
    lol: 'reactLaugh', lmao: 'reactLaugh', ok: 'statement',
    okay: 'statement', cool: 'statement', nice: 'hype', fire: 'hype'
  };
  if (oneWord[bare]) return oneWord[bare];

  if (has(t, /\b(what are you doing|what you doing|what you on|whats the move|what is the move)\b/)) return 'smalltalk';
  if (has(t, /\b(be right back|got to go|gtg|brb)\b/)) return 'signoff';
  if (has(t, /\bon my way\b/)) return 'hype';
  if (has(t, /\b(what do you mean|i dont get it|i don't get it|im confused|i'm confused|confusing)\b/)) return 'confusion';
  if (has(t, /\b(wish me luck|i give up|i cant do this|i can't do this|im nervous|i'm nervous|big day tomorrow|interview tomorrow|nervous about)\b/)) return 'encouragement';
  if (has(t, /\b(can you|could you|will you|please help|help me|do me a favor|send me|tell me a joke|give me)\b/)) return 'request';
  // Negation first: "i dont like X" is NOT "i like X".
  if (has(t, /\b(i )?(dont|don't|do not|never|not really) (like|love|enjoy)\b|\bi (hate|dislike|despise|cant stand|can't stand)\b/)) return 'dislikeReact';
  if (has(t, /\bi (really )?(love|like|enjoy|adore)\b(?! you jarvis| you$)/)) return 'likeReact';
  if (has(t, /\bwhy did the \w+\b.*\?/)) return 'reactLaugh'; // joke setup

  if (/^(bye|goodbye|see ya|later|im out|i'm out|gtg|good ?night|gn)\b/.test(bare)) return 'signoff';
  if (has(t, /\b(thanks|thank you|thx|ty|appreciate (it|you|that))\b/)) return 'thanksReply';
  if (has(t, /\b(how are you|how you doing|hows it going|how's it going|you good|wbu|what about you|how you been|you straight)\b/)) return 'howAreYou';
  if (/^(hi|hey|hello|yo|sup|whats up|what's up|hiya|heyy+|yoo+)\b/.test(bare) && bare.split(/\s+/).length <= 5) return 'greeting';
  if (has(t, /\b(good bot|best bot|(you'?re|you are) (so )?(funny|smart|cool|the best|elite|goated|him|awesome)|love you|you'?re awesome|nice one jarvis|well done)\b/)) return 'complimentReply';
  if (has(t, /\b(shut up|stupid|dumb|idiot|trash bot|hate you|you suck|useless|annoying bot|bad bot|(you'?re|you are) (dumb|stupid|trash|annoying|useless))\b/)) return 'insultReply';
  if (has(t, /\b(lol|lmao|lmfao|haha+|im dead|i'm dead|thats funny|that's funny|💀|😭)\b/) && bare.split(/\s+/).length <= 8) return 'reactLaugh';
  if (has(t, /\b(im|i'm|i am|feeling) (so )?(sad|down|depressed|crying|lonely|miserable)\b|\bbad day\b|\bi miss\b|\bwant to cry\b/)) return 'reactSad';
  if (has(t, /\b(im|i'm|i am|feeling) (so )?(mad|angry|pissed|annoyed|furious|heated)\b|\bthat (pissed|annoys|annoyed) me\b|\bi hate (this|that|it)\b/)) return 'reactAngry';
  if (has(t, /\b(wait what|no way|omg|oh my god|thats insane|that's insane|wtf|you'?re lying|for real\?)\b/)) return 'reactShock';
  if (has(t, /\b(sorry|my bad|i apologize|forgive me)\b/) && bare.split(/\s+/).length <= 8) return 'apologyReply';
  if (has(t, /\b(date me|marry me|kiss me|you'?re cute|be my (boyfriend|girlfriend|bf|gf)|i like you jarvis|love you jarvis)\b/)) return 'flirtDeflect';
  if (has(t, /\b(need to vent|venting|rant incoming|im so done|i'?m so done|everything sucks|worst day ever|im so tired of|i cant take this|i can't take this|so stressed|stressing me out)\b/)) return 'venting';
  if (has(t, /\b(need advice|what should i do|help me decide|advice please|should i .+ or )\b/)) return 'advice';
  if (has(t, /\b(guess what|i finally|i just (won|passed|aced|got the job|got promoted|got a promotion)|we won the|i did it|i won|got promoted|new personal record|hit a pr)\b/)) return 'bragging';
  if (has(t, /\b(so basically|long story|you wont believe|you won'?t believe|story time|guess what happened|yesterday i|last night i|so i was)\b/)) return 'storyReact';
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
    return bare.endsWith('?') || /\?$/.test(String(text ?? '').trim()) ? 'yesNo' : 'statement';
  }
  if (/^(what|who|when|where|which)\b/.test(bare) || /\?$/.test(String(text ?? '').trim())) return 'question';
  if (has(t, /\b(i agree|exactly|facts|so true|thats true|that's true)\b/)) return 'agree';
  if (has(t, /\b(i disagree|thats cap|that's cap|not true|you'?re wrong)\b/)) return 'disagree';
  if (has(t, /\b(lets go|let's go|we won|i won|got the job|passed|aced|huge w|big w)\b/)) return 'hype';
  return 'statement';
}


// Full read of a message: intent + topic + negation + question type
// + niche. This drives accurate replies and the accuracy test table.
export function analyzeMessage(text) {
  const normalized = expandAbbreviations(text);
  const category = classifyMessage(text);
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
  const pref = normalized.match(/\b(?:like|love|hate|dislike|enjoy|adore|stand)\s+([a-z0-9' -]{3,40})/)?.[1];
  if (pref && ['likeReact', 'dislikeReact'].includes(category)) {
    topic = pref.replace(/\b(so much|at all|anymore|fr|for real|right now).*$/, '').trim() || null;
  }
  if (!topic) topic = extractTopic(normalized);
  const letters = String(text ?? '').replace(/[^a-zA-Z]/g, '');
  const caps = letters.length >= 4
    && letters === letters.toUpperCase();
  return {
    category, topic, negated, questionType, caps, normalized,
    niche: detectNiche(normalized)?.name ?? null
  };
}

const LIKE_TOPIC = [
  '{topic}?? ok taste', 'oh {topic} is actually good',
  'fair, {topic} is good', '{topic} enjoyer, respect',
  '{topic} is up there, yeah', 'finally someone else who likes {topic}'
];
const DISLIKE_TOPIC = [
  'nah {topic} is actually bad', '{topic} hate is deserved honestly',
  'yeah {topic} aint it at all', 'respect, {topic} is mid at best',
  'we are united against {topic} here', '{topic} hate is justified, carry on'
];

// A contextual slang reply to a human (or bot) message.
export function replyLine(bot, text, {
  rng = Math.random, recent = null, speaker = null, fromBot = false,
  vibe = 'normal', ownerTrends = []
} = {}) {
  const profile = personalityFor(bot);
  const read = analyzeMessage(text);
  let category = meanCategory(read.category, vibe, rng, profile);
  if (category === 'yesNo') category = rng() < 0.62 ? 'yes' : 'no';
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
      return styleLine(`${trend} is actually crazy rn`, profile,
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
      ? 0.45 + profile.opinion * 0.35 : 0.3;
  let line = generateLine(bot, {
    category, rng, topic, name: fromBot ? speaker : null, recent, topicChance, profile
  });
  // Sometimes bounce it back so it feels like a conversation.
  // Reactors ask, deadpan bots don't.
  const askBack = ({ reactor: 0.3, hype: 0.22, instigator: 0.18, deadpan: 0.08 }[profile.role] ?? 0.22)
    + profile.energy * 0.08;
  if (!fromBot && rng() < askBack
    && !['signoff', 'thanksReply', 'howAreYou', 'reactSad', 'reactAngry', 'venting'].includes(category)
    && !/insult|roast|banter/.test(category)
    && !line.includes('?')) {
    const back = generateLine(bot, { category: 'questionBack', rng, recent, profile });
    line += line.endsWith('.') ? ` ${back}` : ` — ${back}`;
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
    else if (prevBase === 'banterOpen' || prevBase === 'questionBack') {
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
        `yo ${otherLabel}, ${t}, thoughts`,
        `${otherLabel} we need to talk about ${t}`,
        `${otherLabel}, ${t}. go`,
        `${t} again, who got opinions`
      ]), profile, { rng, category: 'banterOpen' });
    } else if (i === 0 && openRoll < 0.5) {
      const niche = nicheBanter(bot, { rng, ownerTrends });
      text = styleLine(niche.toLowerCase().includes(otherLabel.toLowerCase())
        ? niche : `${otherLabel}, ${niche}`, profile,
        { rng, category: 'banterOpen', catchphrase: false });
    } else {
      text = voice.line(category, { topic: subject, name, topicChance: i === 0 ? 0.55 : 0.16 });
    }
    let guard = 0;
    while (used.has(text) && guard++ < 10) {
      text = voice.line(category, { topic: subject, name, topicChance: i === 0 ? 0.55 : 0.16 });
    }
    used.add(text);
    const entry = { label, text, category, topic: subject };
    out.push(entry);
    prev = entry;
    prevCategory = category;
  }
  return out;
}

// Honest reachable-space count: unique cores x opener options x
// tail options, applying generateLine's actual suppression rules
// (no opener before yo/aye/ok/... cores, no tail after a question,
// a tail the core already ends with adds nothing). Topic-template
// lines, emoji variants, and question-back appends are NOT counted,
// so this is a lower bound on unique replies.
const OPENER_SUPPRESSED = new Set(['yo', 'aye', 'ok', 'nah', 'wait', 'listen', 'bet', 'damn', 'hmm']);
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
