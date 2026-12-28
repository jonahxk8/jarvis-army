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
// Slang rules: normal, current, lowercase-casual, short. No butler
// act, no "fellow kids" stuff, emoji only occasionally.

import { EXTRA_BANKS } from './lines-extra.js';
import { detectNiche, nicheBanter, nicheLine, trendChance } from './trends.js';
import { hashSeed, seededRng } from './util.js';

export { hashSeed, seededRng };


// Each bot gets a flavour from its label/id: how it addresses people,
// how often it drops slang tails, whether it roasts or hypes more.
// Same bot = same profile across restarts; different bots diverge.
const STYLES = [
  { name: 'chill', address: 'bro', tailChance: 0.35, roast: 0.2, hype: 0.4, emoji: 0.03 },
  { name: 'hyper', address: 'chat', tailChance: 0.55, roast: 0.35, hype: 0.8, emoji: 0.08 },
  { name: 'dry', address: '', tailChance: 0.15, roast: 0.55, hype: 0.15, emoji: 0.01 },
  { name: 'roaster', address: 'twin', tailChance: 0.45, roast: 0.85, hype: 0.3, emoji: 0.05 },
  { name: 'hype', address: 'gang', tailChance: 0.5, roast: 0.25, hype: 0.9, emoji: 0.06 },
  { name: 'sleepy', address: 'bro', tailChance: 0.25, roast: 0.15, hype: 0.2, emoji: 0.02 },
  { name: 'competitive', address: 'twin', tailChance: 0.4, roast: 0.6, hype: 0.55, emoji: 0.04 },
  { name: 'laidback', address: '', tailChance: 0.3, roast: 0.3, hype: 0.45, emoji: 0.04 }
];

export function profileFor(bot) {
  const key = typeof bot === 'string' ? bot : `${bot?.label ?? ''}:${bot?.id ?? ''}`;
  const h = hashSeed(key);
  const style = STYLES[h % STYLES.length];
  return { ...style, seed: h, label: typeof bot === 'string' ? bot : bot?.label ?? 'jarvis' };
}

const OPENERS = [
  '', 'yo', 'aye', 'ngl', 'lowkey', 'deadass', 'bro', 'nah',
  'wait', 'real talk', 'honestly', 'fr though', 'ok but', 'listen',
  'highkey', 'no way', 'damn', 'sheesh', 'hmm', 'aight', 'bet',
  'chat', 'twin', 'gang', 'unc', 'hold on', 'pause', 'say less',
  'on god', 'no cap', 'trust me', 'look', 'so boom', 'anyways'
];

const TAILS = [
  '', 'fr', 'ngl', 'deadass', 'type shit', 'real', 'facts',
  'on god', 'lowkey', 'highkey', 'no lie', 'trust', 'say less',
  'bro', 'chat', 'twin', 'gang', 'period', 'respectfully',
  'no cap', 'bet', 'locked in', 'aura', 'unc', 'tweaking',
  'crash out', 'ratio', 'touch grass', 'glazing', 'cooked'
];

// Category cores. Short, talkable, combinable with openers/tails.
// {topic} and {name} slots are filled when available.
const BANKS = {
  greeting: [
    'yo what up', 'aye you good', 'whats good', 'yo yo', 'sup sup',
    'you alive over there', 'look who showed up', 'aye there you are',
    'what we on today', 'talk to me', 'you pulled up finally',
    'yo whats the word', 'good to see you not gonna lie',
    'you been gone a minute', 'aye lock in', 'whats happening',
    'you look like you got news', 'spill it', 'yo stranger',
    'back again huh', 'we missed you or whatever', 'whats poppin'
  ],
  howAreYou: [
    'im straight, you good?', 'chillin honestly, you?', 'im locked in, wbu',
    'alive and causing problems', 'im good, whats up with you',
    'cant complain, you straight?', 'im vibing, talk to me',
    'better now that chat is awake', 'im cool, whats the move',
    'running on no sleep but we ball', 'im solid, you eaten yet',
    'good good, whats new', 'im here, thats something',
    'mentally in a vc somewhere', 'im chilling, hows your day going',
    'all good on my end, you?', 'im straight, dont worry about me',
    'feeling dangerous today', 'im good, you look tired though'
  ],
  agree: [
    'facts', 'nah you right', 'real', 'say less, agreed', 'thats what im saying',
    'exactly bro', 'you get it', 'finally someone said it', 'big facts',
    'couldnt have said it better', 'thats the one', '100 percent',
    'you spitting', 'valid point', 'ok you cooked with that one',
    'thats actually true', 'no argument here', 'we on the same page',
    'correct, next question', 'thats real talk', 'agreed and moving on'
  ],
  disagree: [
    'nah thats cap', 'i dont know about that one', 'hard disagree',
    'you lost me there', 'that aint it', 'respectfully, no',
    'we not doing that', 'thats a wild take', 'im not buying it',
    'you reaching now', 'nah run that back', 'that take is cooked',
    'i see the vision but no', 'thats where you lost me',
    'absolutely not bro', 'you tweaking', 'that sounds made up',
    'counterpoint: no', 'we gotta talk about this take', 'nah nah nah'
  ],
  hype: [
    'LETS GOOO', 'thats what im talking about', 'we up', 'big W',
    'thats actually huge', 'you did that', 'no way thats clean',
    'we are so back', 'thats aura right there', 'go off then',
    'thats tough', 'you ate that', 'main character behavior',
    'thats a generational run', 'we winning today', 'say it louder',
    'thats elite', 'you him fr', 'the comeback is real',
    'thats how you do it', 'certified W moment'
  ],
  roast: [
    'you talk a lot for someone with that record', 'bold words, zero evidence',
    'your confidence is doing all the work', 'you built like a loading screen',
    'that take had no business being typed', 'you argue like the wifi is lagging',
    'main character in a side quest', 'you got npc dialogue and protagonist confidence',
    'that was a lot of words for nothing', 'your aura is on airplane mode',
    'you really said that with your whole chest', 'the delusion is impressive honestly',
    'you stay losing arguments to yourself', 'that opinion needs a helmet',
    'you type like you are speedrunning being wrong', 'bro thinks hes the plot',
    'your takes come with a warning label', 'that was brave and incorrect',
    'you got cooked and still talking', 'confidence level: unearned'
  ],
  bored: [
    'same, chat is dead rn', 'we need drama or snacks', 'boredom is winning today',
    'somebody start something', 'im about to start talking to myself',
    'this silence is loud', 'we need a topic asap', 'drop a hot take or something',
    'im so bored i might do homework', 'entertain me chat', 'we really got nothing going on',
    'someone queue a game', 'the group chat needs CPR', 'im refreshing nothing at this point',
    'bored gang rise up', 'we need chaos, controlled chaos', 'talk about anything, im begging',
    'this is giving waiting room', 'somebody say something unhinged', 'we are down bad for content'
  ],
  gaming: [
    'queue up then', 'one more game never means one', 'we running it back',
    'that lobby was not ready for us', 'my aim said not today',
    'ranked is a horror game', 'we got sold by matchmaking', 'carry me im begging',
    'that clutch was personal', 'lag is my final boss', 'we do not talk about that round',
    'controller diff honestly', 'i was locked in till i wasnt', 'that play was actually nasty',
    'we need a rematch asap', 'my ping is doing parkour', 'that loss hurt my soul',
    'win streak starts now, trust', 'somebody clip that', 'we got robbed and you know it'
  ],
  food: [
    'now im hungry, thanks', 'food run when', 'that sounds elite rn',
    'i could eat that every day', 'snacks solve most problems', 'we need wings immediately',
    'that meal would fix my whole mood', 'dont talk about food, im starving',
    'leftovers at midnight hit different', 'that combo is actually genius',
    'im ordering, who wants in', 'food coma speedrun', 'that plate did not stand a chance',
    'we eating good today', 'hunger is making decisions for me', 'that snack is top tier',
    'i need a bite of that', 'kitchen raid arc', 'that sounds like a cheat meal',
    'eat first, talk later'
  ],
  money: [
    'money talk makes me itchy', 'we need the bag, respectfully', 'thats rent money bro',
    'my wallet just flinched', 'rich in spirit only', 'that price is disrespectful',
    'we budgeting or we balling', 'payday cant come fast enough', 'thats a want not a need',
    'im saving by not looking', 'broke but make it aesthetic', 'that deal is actually solid',
    'money gone before it arrived', 'we need a side quest that pays', 'thats expensive for no reason',
    'my bank app judges me', 'we up one day, trust', 'thats a future me problem',
    'spending money i dont have yet', 'the grind is grinding me'
  ],
  schoolWork: [
    'school is draining my battery', 'that assignment can wait, probably', 'work got me in a headlock',
    'deadline jumpscare again', 'i studied by osmosis', 'that class is a sleep aid',
    'my brain clocked out hours ago', 'homework is just side quests', 'that shift was brutal',
    'we surviving the week somehow', 'group project means i do everything', 'that exam humbled me',
    'coffee is doing the heavy lifting', 'i need a weekend from my weekend', 'that meeting couldve been a text',
    'studying last minute is a lifestyle', 'my schedule is fighting me', 'that grade is between me and god',
    'work life balance is a myth', 'we just gotta get through today'
  ],
  lateNight: [
    'its too late to be making decisions', 'sleep schedule is cooked', '3am thoughts hitting again',
    'we should be asleep rn', 'night owl gang', 'my brain wont shut up', 'tomorrow me is gonna be mad',
    'one more scroll, famous last words', 'the night is when chat gets real', 'im tired but wired',
    'sleep is a suggestion at this point', 'we up too late again', 'midnight snacks calling my name',
    'my eyes are burning but im here', 'late night vc energy', 'we gotta fix this schedule someday',
    'dark outside, thoughts loud', 'insomnia speedrun any percent', 'bed is right there and im ignoring it',
    'night shift in the group chat'
  ],
  takes: [
    'hot take: most people just follow the crowd', 'unpopular opinion, mornings are a scam',
    'real talk, loyalty beats talent', 'take: being early is overrated',
    'most arguments online are just boredom', 'people remember how you made them feel, thats it',
    'confidence fixes half of everything', 'the group chat decides the vibe, always',
    'sleep is the real cheat code', 'nobody is as busy as they claim',
    'good snacks fix bad days, science', 'being mysterious is just being quiet',
    'everybody is winging it, everybody', 'the aux cord is a position of power',
    'timing beats effort sometimes', 'people show you who they are, believe them',
    'boring and consistent wins long term', 'the vibe check is never wrong',
    'most drama starts with screenshots', 'saying less is a skill'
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
    '{name} you been quiet, suspicious', 'chat is dead, {name} fix it',
    '{name} rate my aura today', 'yo {name} we settling this now',
    '{name} tell them what you told me', 'somebody get {name} in here',
    '{name} you owe me a rematch', 'aye {name} whats the move',
    '{name} say something unhinged', 'yo {name}, {topic}, thoughts',
    'we talking about {topic} today', '{name} defend yourself',
    'ok {name} explain yourself', '{name} you seeing this chat',
    'somebody wake {name} up', '{name} drop the lore', 'yo {name} dont hide'
  ],
  banterReply: [
    'nah you bugging {name}', 'say less {name}', '{name} always got something to say',
    'thats crazy coming from you', 'you would say that', 'ok and? keep going',
    '{name} thinks hes him', 'we not letting that slide', 'you cooked, ill give you that',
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
    'damn, you good?', 'thats rough, talk to me', 'we here for you, real talk',
    'that sucks, no sugarcoating', 'sending you strength bro', 'you dont gotta carry that alone',
    'bad days happen, you still here', 'want to talk or want distraction',
    'that hurt to hear', 'we got you, always', 'take your time with it',
    'thats heavy, im listening', 'you deserve better than that', 'one day at a time',
    'cry it out, no judgment here', 'that aint fair at all', 'im rooting for you',
    'rest up, we not going anywhere', 'that feeling is valid', 'we ride through the bad days too'
  ],
  reactAngry: [
    'who we fighting', 'nah thats actually messed up', 'id be mad too',
    'they got you messed up', 'say the word and we ride', 'thats foul behavior',
    'you got every right to be heated', 'breathe bro, then we plot',
    'that would send me over the edge', 'disrespectful, plain and simple',
    'we not letting that go', 'they knew exactly what they did',
    'im mad on your behalf', 'thats crossing a line', 'vent it out, im here',
    'nah thats personal now', 'they owe you an apology minimum',
    'keep your cool, they want a reaction', 'that anger is justified',
    'we handling it, say less'
  ],
  reactShock: [
    'WAIT WHAT', 'nah run that back', 'you lying', 'thats actually insane',
    'my jaw is on the floor', 'plot twist of the century', 'i was not ready for that',
    'say that again slower', 'thats wild behavior', 'chat are we seeing this',
    'that escalated fast', 'i need a minute to process', 'no way thats real',
    'that changed everything', 'im shook, genuinely', 'that came out of nowhere',
    'we need the full story NOW', 'thats a lot to drop casually',
    'my brain just blue screened', 'absolutely unhinged, continue'
  ],
  signoff: [
    'aight im out', 'catch you later', 'we talk soon', 'stay safe out there',
    'im dipping, behave', 'later gang', 'text me when you back', 'peace, dont do nothing dumb',
    'im gone but not forgotten', 'see you in the next vc', 'logging off, stay dangerous',
    'bye, drink water', 'we out, love yall or whatever', 'till next time',
    'im out, dont start drama without me', 'later, keep it real', 'adios chat',
    'im clocking out', 'gone, but ill be back', 'stay locked in'
  ],
  idk: [
    'honestly idk', 'your guess is as good as mine', 'beats me bro',
    'no clue, and thats okay', 'we might never know', 'shrug, next topic',
    'i plead the fifth', 'ask me tomorrow', 'my brain said buffering',
    'thats above my pay grade', 'unknown, moving on', 'coin flip it',
    'i got nothing, sorry', 'the answer is lost to history', 'idk but i got opinions',
    'mystery for the ages', 'we guessing at this point', 'no idea, sounds fun though',
    'ask chat, they know everything', 'idk, lets find out'
  ],
  yes: [
    'yeah', 'yep, do it', 'absolutely', '100 percent yes', 'say less, yes',
    'obviously', 'yes and hurry up', 'thats a yes from me', 'bet, yes',
    'yeah thats the move', 'yes, no debate', 'affirmative, go go go',
    'yes bro trust', 'clear yes', 'yes, finally', 'yep yep',
    'yes, and ill help', 'thats correct', 'yes, lock it in', 'yeah why not'
  ],
  no: [
    'nah', 'nope, hard pass', 'absolutely not', 'thats a no from me',
    'not happening', 'no and heres why: no', 'negative, abort mission',
    'nah we good', 'no shot', 'not today', 'that aint the move',
    'no, respectfully', 'hard no, next', 'not a chance bro',
    'nope, try again', 'we not doing that', 'denied, with love',
    'no, and i mean it', 'thats a trap, no', 'nah im straight'
  ],
  thanksReply: [
    'anytime', 'say less, i got you', 'of course bro', 'thats what im here for',
    'no problem at all', 'you already know', 'anytime, seriously',
    'we family, dont mention it', 'glad it helped', 'thats light work',
    'you owe me snacks now', 'always, thats the job', 'bet, anytime',
    'dont thank me, thank the vibe', 'i got you forever', 'easy work',
    'thats what the army does', 'anytime gang', 'you good, always',
    'mention it again and ill do it twice'
  ],
  complimentReply: [
    'stop, im blushing', 'you too kind, keep going', 'i know, but say it again',
    'appreciate you fr', 'that means a lot, real talk', 'you got taste',
    'finally, recognition', 'im just doing my thing', 'you making my day',
    'say less, we locked in', 'thats why you my favorite', 'flattery works on me',
    'ok now i gotta act right', 'you sweet for that', 'im elite, its known',
    'thank you, thank you, no autographs', 'you get it, you always get it',
    'that just boosted my aura', 'we both great, lets be real', 'appreciate it gang'
  ],
  insultReply: [
    'bold talk from someone nobody asked', 'shut up, your record is public',
    'bold from you specifically', 'ok hater, noted', 'you woke up choosing violence',
    'bro is mad at a bot, thats the real L', 'that was weak, run it back or sit down', 'fine, we beefing now',
    'you kiss your mother with that mouth', 'im telling chat on you',
    'that roast was mid at best', 'ouch, anyway', 'you done? cool',
    'haters are just fans in denial', 'that almost hurt, try again',
    'you argue like a loading screen, slow and pointless', 'say it with your chest next time',
    'weird way to say you love me', 'nobody cares, and i say that as the one you are talking to',
    'you really typed that and hit send'
  ],
  opinion: [
    'my take? its overrated but fun', 'honestly its solid, not elite',
    'i rate it a strong seven', 'its good, people just hate for sport',
    'lowkey underrated, fight me', 'its mid with good marketing',
    'i respect it, wouldnt choose it', 'thats a top tier pick honestly',
    'its giving try-hard but it works', 'solid choice, no notes',
    'i have thoughts and theyre spicy', 'its fine, yall dramatic',
    'underrated gem, trust me', 'overhyped, there i said it',
    'its a classic for a reason', 'i mess with it heavy',
    'not for me but i get it', 'that take is actually valid',
    'its elite when it wants to be', 'middle of the pack, honestly'
  ],
  why: [
    'because the universe said so', 'honestly? vibes', 'nobody knows, we just roll with it',
    'thats the million dollar question', 'because chat demanded it',
    'reasons above my clearance', 'it just be like that sometimes',
    'probably money, its always money', 'because somebody had to',
    'the lore is deep on that one', 'dont question the process',
    'because being normal is boring', 'thats just how the story goes',
    'ask the group chat, they started it', 'because yes', 'fate, probably',
    'we may never know and thats beautiful', 'because it sounded good at the time',
    'human nature bro', 'because the plot needed it'
  ],
  how: [
    'step one: lock in', 'you just gotta send it', 'practice and a little delusion',
    'start small, stay consistent', 'ask nicely and bring snacks',
    'youtube and confidence, thats the recipe', 'one step at a time bro',
    'fake it till it works', 'google it then pretend you knew',
    'with patience i do not have', 'you wing it like the rest of us',
    'trial, error, repeat', 'bring a friend, suffer together',
    'set a timer and just start', 'confidence first, skill second',
    'you ask the army, obviously', 'slowly then all at once',
    'with snacks nearby, non-negotiable', 'you just do it scared',
    'plan A, then plan B when A flops'
  ],
  question: [
    'good question, short answer: probably', 'hmm, let me think on that',
    'thats actually a deep one', 'nobody asked that before, respect',
    'my answer might start a debate', 'ok so heres the thing',
    'thats above chat pay grade but ill try', 'real answer or fun answer?',
    'i got a take, you ready?', 'thats a whole conversation',
    'short version: yes, long version: lore', 'you asking the right bot',
    'let me cook on that', 'interesting, go on', 'thats a thinker',
    'answer loading, one sec', 'i got you, heres my take',
    'that question has layers', 'ok philosopher, relax', 'fair question honestly'
  ],
  statement: [
    'real', 'thats actually crazy', 'say more', 'i feel that',
    'thats the mood today', 'valid, continue', 'that tracks honestly',
    'chat is listening', 'thats a whole saga', 'you spitting facts rn',
    'i was just thinking that', 'thats the energy we need',
    'noted, and respected', 'thats wild, go on', 'big mood',
    'you said what everyone thinking', 'thats the truth nobody admits',
    'ok i see you', 'thats actually deep', 'we love to hear it',
    'thats the post, thats it', 'mood, honestly', 'you get it'
  ]  ,
  advice: [
    'ok real answer: do the thing you keep avoiding', 'sleep on it, then send it',
    'pick the option future you wont hate', 'start small, like stupid small',
    'text them back, overthinking is the real enemy', 'save the money, trust me on this one',
    'say it straight, people respect that', 'take the break, you earned it',
    'ask directly, guessing wastes everyones time', 'do it scared, thats the whole trick',
    'write it down, then decide with a clear head', 'the boring option is usually the right one',
    'talk to them before it becomes a whole thing', 'one step today beats a perfect plan tomorrow',
    'if it costs your peace, its too expensive', 'trust your first instinct, it knew'
  ],
  venting: [
    'im listening, let it out', 'nah thats actually messed up, keep going',
    'vent away, no judgment here', 'that would break me too, honestly',
    'you dont gotta be strong in this chat', 'say it all, we got time',
    'thats a lot to carry, real talk', 'im mad for you, continue',
    'let it out then we figure it out', 'youre not overreacting, thats foul',
    'deep breaths, then tell me the rest', 'we ride for you, always',
    'that sounds exhausting, genuinely', 'no advice, just here with you'
  ],
  bragging: [
    'OKAY big flex, we see you', 'thats actually huge, run it back',
    'main character arc confirmed', 'we knew you had it in you',
    'thats aura, thats legacy', 'say it louder for the haters',
    'generational run, no notes', 'you did that, period',
    'chat, applaud this person', 'thats the comeback story',
    'elite behavior, certified', 'we are so proud rn',
    'thats how legends move', 'keep going, this is your era'
  ],
  factQuestion: [
    'good question, id check that before i cap', 'off top of my head? not sure, dont quote me',
    'thats a google question and i respect it', 'i got a guess but i wont sell it as fact',
    'chat probably knows, chat knows everything', 'let me think... yeah id verify that one',
    'thats above my pay grade but interesting', 'honestly id look that up, dont trust a bot',
    'my brain says maybe, my gut says check', 'thats lore i dont have yet',
    'ask me about the group chat, that i know', 'uncertain, and i wont invent a number'
  ],
  storyReact: [
    'wait wait, start from the top', 'nah this is getting good, continue',
    'chat, story time, lock in', 'and then what happened??',
    'this is better than tv, keep going', 'i need every detail, dont skip',
    'the plot thickens, go on', 'you cant drop that and stop',
    'im seated, popcorn ready, continue', 'that escalated exactly how i feared',
    'so basically chaos, continue', 'this lore is elite, more'
  ],
  flirtDeflect: [
    'im flattered but im literally software', 'buy me dinner first, oh wait',
    'chat is watching, behave', 'im taken by the group chat, sorry',
    'thats sweet, im still a bot though', 'we can be besties, thats the offer',
    'my heart is a server rack, but thanks', 'smooth, but im out of your league and species',
    'ill take the compliment and run', 'date the vibe, not the bot'
  ],
  apologyReply: [
    'you good, we move', 'apology accepted, dont stress it',
    'its nothing, seriously', 'we family, its forgotten',
    'all good bro, happens', 'respect for saying it, we straight',
    'no hard feelings at all', 'youre forgiven, now act right',
    'its cool, chat forgives you', 'say less, we good'
  ],
  welcomeBack: [
    'look who finally showed up', 'yo stranger, where you been',
    'the legend returns', 'chat, theyre alive',
    'back from the dead, respect', 'we were about to send a search party',
    'aye, missed you or whatever', 'the prodigal chatter returns',
    'you been gone a minute, spill the lore', 'welcome back, catch up quick'
  ],
  newPerson: [
    'yo new face, welcome in', 'aye welcome, dont be shy',
    'new person alert, introduce yourself', 'welcome to the chaos',
    'yo, you picked a good chat, probably', 'fresh blood, welcome gang',
    'hey, we dont bite, the bots might', 'welcome in, say something unhinged'
  ],
  deadChat: [
    'chat died and nobody told me', 'somebody say something, anything',
    'the silence is actually loud rn', 'drop a hot take, i dare you',
    'who ate today, be honest', 'whats everyone actually doing rn',
    'unpopular opinion time, go', 'the vc is right there just saying',
    'rate your day out of ten, chat', 'who got lore, we need lore',
    'im about to start talking to the other bots again', 'wake up chat, its giving library'
  ],
  linkReact: [
    'oh we sharing links now, let me see', 'that better be worth the click',
    'chat, review this, is it elite or cooked', 'dropping links like its nothing',
    'i cant watch but the vibe says elite', 'thats getting saved, trust',
    'the algorithm sent you that for a reason', 'ok that actually looks tough',
    'link dropped, opinions loading', 'thats a classic, respect'
  ],
  imageReact: [
    'oh thats clean', 'chat look at this', 'thats actually tough',
    'saving that, no shame', 'the quality on that is crazy',
    'thats going in the hall of fame', 'ok photographer era',
    'that pic has aura', 'wait thats actually fire', 'elite capture, no notes'
  ],
  capsReact: [
    'WHY ARE WE YELLING', 'ok volume down, energy up, i hear you',
    'caps lock is doing overtime', 'i can hear you from here bro',
    'matching energy: LETS GO', 'breathe, then say it normal',
    'the passion is noted, loudly', 'chat is awake now, thanks'
  ],
  longReact: [
    'thats a whole essay, respect', 'i read that in your voice, wild',
    'tl;dr but i felt the passion', 'you typed all that with your chest',
    'chat, somebody summarize, i got the vibe though', 'thats a lot of lore in one message',
    'the dedication to that paragraph is elite', 'ok author, we see you'
  ],
  vcReact: [
    'vc getting active, i see yall', 'somebody join vc, its lonely in there',
    'the vc lore tonight is gonna be crazy', 'yall in vc without me is foul',
    'mic check, who talking in there', 'vc energy is unmatched rn'
  ],
  callback: [
    'bro always talking about {topic}', 'not {topic} again, you obsessed',
    'here we go, {topic} arc returns', 'you and {topic}, a love story',
    '{topic} mentioned, chat lock in', 'thats your whole personality at this point'
  ]
};

// Merge the extra bank (src/lines-extra.js) into every category.
for (const [cat, cores] of Object.entries(EXTRA_BANKS)) {
  BANKS[cat] = [...(BANKS[cat] ?? []), ...cores];
}

// Lines that name the thing they were talking about, so replies feel
// responsive instead of random.
const TOPIC_CORES = [
  'nah {topic} is actually crazy', '{topic}?? say less', 'we talking {topic} now? im in',
  '{topic} got the whole chat in a chokehold', 'lowkey {topic} is underrated',
  '{topic} discourse again, lets go', 'i got opinions about {topic}, buckle up',
  '{topic} is either elite or cooked, no in between', 'dont get me started on {topic}',
  '{topic} mentioned, now im locked in', 'real ones know about {topic}',
  '{topic} is a whole personality at this point', 'that {topic} talk is valid',
  'we need a {topic} tier list asap', '{topic} fans are a different breed',
  'honestly {topic} clears', '{topic} slander will not be tolerated',
  'the {topic} lore goes deep', '{topic} at this hour is wild',
  'say what you want, {topic} is iconic', '{topic} talk at this hour, bold',
  'not gonna lie {topic} clears most things', '{topic} fans eating good rn',
  'we need the {topic} documentary', '{topic} is a whole era',
  'the {topic} agenda is real', 'chat has opinions on {topic}, go',
  '{topic} discourse is my favorite sport', 'rate {topic} out of ten, honest',
  '{topic} got aura, admit it', 'who put yall on {topic}'
];

export const BANTER_TOPICS = [
  'the group chat', 'ranked', 'sleep schedules', 'who ate last',
  'the wifi', 'food runs', 'being late', 'the vc', 'homework',
  'the gym', 'phone batteries', 'the aux', 'snacks', 'who is funniest',
  'the weather', 'money', 'group projects', 'the playlist',
  'who carries this server', 'midnight snacks'
];

export const CATEGORIES = Object.freeze(Object.keys(BANKS));

// Meanness scales with vibe: chill = light teasing (base banks),
// normal = mean tier, chaotic = brutal tier. Applies to roast /
// insult-reply / banter-reply categories only — support, greetings
// and answers never get meaner.
const MEAN_MAP = {
  roast: ['roastMean', 'roastBrutal'],
  insultReply: ['insultMean', 'insultBrutal'],
  banterReply: ['banterMean', 'banterBrutal']
};
export function meanCategory(category, vibe = 'normal', rng = Math.random) {
  const tiers = MEAN_MAP[category];
  if (!tiers || vibe === 'chill') return category;
  if (vibe === 'chaotic') return rng() < 0.75 ? tiers[1] : tiers[0];
  return rng() < 0.7 ? tiers[0] : category; // normal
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

// One line for a bot. `rng` injectable; `recent` (Set/array) lines are
// avoided with retries. Combinatorial space per category is
// openers x cores x tails — tens of thousands of unique lines.
export function generateLine(bot, {
  category = 'statement', rng = Math.random, topic = null, name = null, recent = null, topicChance = 0.38
} = {}) {
  const profile = profileFor(bot);
  const cat = BANKS[category] ? category : (ALIASES[category] ?? 'statement');
  const recentSet = recent instanceof Set ? recent : new Set(recent ?? []);

  for (let attempt = 0; attempt < 30; attempt++) {
    let core;
    if (topic && rng() < topicChance) core = pick(rng, TOPIC_CORES);
    else core = pick(rng, BANKS[cat]);

    const parts = [];
    const opener = rng() < 0.85 ? pick(rng, OPENERS) : '';
    const coreStart = core.toLowerCase().split(/\s+/)[0];
    if (opener && coreStart !== opener.split(' ')[0]
      && !['yo', 'aye', 'ok', 'nah', 'wait', 'listen', 'bet', 'damn', 'hmm'].includes(coreStart)) {
      parts.push(opener);
    }
    parts.push(fill(core, { topic, name }));
    if (!core.trim().endsWith('?') && rng() < Math.max(profile.tailChance, 0.7)) {
      const tail = rng() < 0.12 && profile.address ? profile.address : pick(rng, TAILS);
      if (tail && !parts.join(' ').toLowerCase().endsWith(tail)) parts.push(tail);
    }
    let line = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (rng() < profile.emoji && ['reactLaugh', 'reactSad', 'reactShock', 'hype'].includes(cat)) {
      line += rng() < 0.5 ? ' 💀' : ' 😭';
    }
    if (!recentSet.has(line) || attempt === 29) return line;
  }
  return 'real talk';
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
  '{topic}?? elite taste, respect', 'oh {topic} is actually goated',
  'valid, {topic} clears', '{topic} enjoyer, we locked in',
  'say less, {topic} is top tier', 'finally someone who gets {topic}'
];
const DISLIKE_TOPIC = [
  'nah {topic} is actually cooked, valid', '{topic} slander is deserved honestly',
  'yeah {topic} aint it at all', 'respect, {topic} is mid at best',
  'we united against {topic} in this chat', '{topic} hate is justified, carry on'
];

// A contextual slang reply to a human (or bot) message.
export function replyLine(bot, text, {
  rng = Math.random, recent = null, speaker = null, fromBot = false,
  vibe = 'normal', ownerTrends = []
} = {}) {
  const read = analyzeMessage(text);
  let category = meanCategory(read.category, vibe, rng);
  if (category === 'yesNo') category = rng() < 0.62 ? 'yes' : 'no';
  if (fromBot && ['statement', 'agree', 'disagree', 'question'].includes(category)) {
    category = rng() < 0.55 ? 'banterReply' : category;
  }
  // Niche/trend awareness: when they mention a niche (ranked, anime,
  // sneakers...) answer from that pack often — density scales with
  // vibe, never every message. Owner-added trends get referenced too.
  const nicheCats = ['statement', 'gaming', 'food', 'money',
    'schoolWork', 'bored', 'takes'];
  if (!fromBot && read.niche && nicheCats.includes(category)
    && rng() < 0.45 + trendChance(vibe)) {
    const line = nicheLine(bot, read.niche, { rng });
    if (line) return line;
  }
  if (!fromBot && ownerTrends.length && category === 'statement' && rng() < trendChance(vibe) * 0.5) {
    const trend = ownerTrends[Math.floor(rng() * ownerTrends.length) % ownerTrends.length];
    if (read.normalized.includes(String(trend).toLowerCase().split(' ')[0])) {
      return `${trend} is actually crazy rn, chat thoughts`;
    }
  }
  // Like/dislike replies name the actual thing, with the right sign.
  if (read.topic && (category === 'likeReact' || category === 'dislikeReact')) {
    const bank = category === 'likeReact' ? LIKE_TOPIC : DISLIKE_TOPIC;
    return fill(bank[Math.floor(rng() * bank.length) % bank.length], { topic: read.topic });
  }
  const topicCats = ['opinion', 'question', 'statement', 'food', 'gaming',
    'money', 'schoolWork', 'bored', 'takes', 'banterReply', 'agree', 'disagree',
    'likeReact', 'dislikeReact', 'factQuestion', 'why', 'how'];
  const topic = topicCats.includes(category) ? read.topic : null;
  // Opinion/question replies must take on THAT topic, not a random one.
  const topicChance = category === 'factQuestion' ? 0
    : ['opinion', 'question'].includes(category) && topic ? 0.9 : 0.3;
  let line = generateLine(bot, {
    category, rng, topic, name: fromBot ? speaker : null, recent, topicChance
  });
  // Sometimes bounce it back so it feels like a conversation.
  if (!fromBot && rng() < 0.22
    && !['signoff', 'thanksReply', 'howAreYou', 'reactSad', 'reactAngry', 'insultReply'].includes(category)
    && !line.includes('?')) {
    line += ` — ${generateLine(bot, { category: 'questionBack', rng, recent })}`;
  }
  return line;
}

// Stateful per-bot voice: seeded RNG + recent-lines ring buffer, so a
// bot never repeats itself inside the last `window` lines it said.
export function createVoice(bot, { seed = null, window = 150 } = {}) {
  const profile = profileFor(bot);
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
    recent: () => [...recent],
    line: (category = 'statement', opts = {}) =>
      remember(generateLine(bot, { category, rng, recent: recentSet, ...opts })),
    reply: (text, opts = {}) =>
      remember(replyLine(bot, text, { rng, recent: recentSet, ...opts }))
  };
}

// Shared voices for the live army, keyed by bot id/label, bounded.
const voices = new Map();
export function voiceFor(bot) {
  const key = String(bot?.id ?? bot?.label ?? bot ?? 'jarvis');
  if (!voices.has(key)) {
    if (voices.size >= 200) voices.delete(voices.keys().next().value);
    voices.set(key, createVoice(bot));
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

    let category;
    if (i === 0) category = 'banterOpen';
    else if (prevCategory === 'banterOpen' || prevCategory === 'questionBack') {
      category = pick(rng, ['banterReply', 'agree', 'disagree', 'takes', 'opinion']);
    } else if (prevCategory === 'roast') category = pick(rng, ['roast', 'banterReply', 'reactLaugh']);
    else if (prevCategory === 'hype') category = pick(rng, ['hype', 'agree', 'banterReply']);
    else if (prevCategory === 'disagree') category = pick(rng, ['banterReply', 'roast', 'agree']);
    else category = pick(rng, ['banterReply', 'agree', 'disagree', 'roast', 'hype', 'questionBack', 'takes']);

    category = meanCategory(category, vibe, rng);
    const name = i === 0 ? otherLabel : (rng() < 0.45 ? String(prev?.label ?? otherLabel) : null);
    // Openers sometimes pull from the bot's favorite niche / live trends.
    let text = i === 0 && rng() < 0.35
      ? nicheBanter(bot, { rng, ownerTrends })
      : voice.line(category, { topic: subject, name, topicChance: i === 0 ? 0.55 : 0.16 });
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
