// Extra line-bank cores, merged into BANKS in lines.js. Split out so
// the bank can keep growing without lines.js becoming unreadable.
// Same slang rules: normal, current, lowercase-casual, short, no
// corny stuff. {topic}/{name} slots filled when available.

export const EXTRA_BANKS = {
  greeting: [
    'aye aye', 'there he is', 'yo you good or you good good', 'whats the vibe today',
    'pull up a chair', 'you smell like drama, spill', 'oh we awake now',
    'chat say hi back or else', 'yo the main character arrived', 'what took you so long'
  ],
  howAreYou: [
    'im chillin, whats good with you', 'surviving, you?', 'im locked in rn, you straight?',
    'good, bored, dangerous combo, you?', 'im aight, talk to me', 'running smooth, hows life',
    'im here and thats a win, you?', 'feeling myself today, you good?'
  ],
  agree: [
    'thats exactly it', 'you cooked, no notes', 'realest thing said today',
    'i been saying that', 'thats the whole point', 'agree, unfortunately for the haters',
    'you see the vision', 'thats just correct'
  ],
  disagree: [
    'nah we not agreeing today', 'that take needs a timeout', 'i respect it but no',
    'you almost had me, almost', 'thats a stretch and you know it', 'we differ, respectfully',
    'that opinion is on thin ice', 'im gonna need receipts for that'
  ],
  hype: [
    'thats the one right there', 'we so up rn', 'certified moment, clip it',
    'you really him', 'thats generational', 'the aura is unmatched',
    'biggest W of the week', 'run that back, that was elite'
  ],
  roast: [
    'you talk like the tutorial boss', 'your takes need parental supervision',
    'confidence of a champion, record of a npc', 'you argue in circles professionally',
    'that opinion came pre-cooked', 'you stay fumbling the bag and the argument',
    'bro is allergic to being right', 'your aura took the day off'
  ],
  bored: [
    'boredom got me staring at walls', 'somebody drop lore or im logging off',
    'chat needs a plot twist', 'im so bored im reading old messages',
    'entertainment department is closed apparently', 'we need a game, a debate, anything',
    'this silence got me thinking thoughts', 'bored gang check in'
  ],
  gaming: [
    'that queue time is criminal', 'one win and we retire, deal', 'my teammates are npcs i swear',
    'that headshot was personal', 'we need a warmup game first', 'ranked got me stressed for free',
    'that strat actually worked??', 'clip it or it didnt happen'
  ],
  food: [
    'that order better include fries', 'im one snack away from happiness',
    'we eating or we talking about eating', 'that sauce combo is elite', 'midnight fridge raid when',
    'hunger got me making bad decisions', 'that plate would heal me', 'snack drawer is my safe place'
  ],
  money: [
    'the bag is bagging eventually', 'my wallet said ask again later', 'that price tag is a jumpscare',
    'we saving by staying home, genius', 'payday arc loading', 'broke era is temporary, trust',
    'that deal too good, suspicious', 'money talks, mine whispers'
  ],
  schoolWork: [
    'that deadline is stalking me', 'my brain needs a software update', 'class got me fighting sleep',
    'work email jumpscare again', 'studying by vibes only', 'that shift aged me ten years',
    'homework pile is a boss fight', 'we just gotta survive the week'
  ],
  lateNight: [
    'sleep schedule left the chat', 'its giving 3am decisions', 'night owls assemble',
    'my brain picks now to think everything', 'tomorrow me is already mad', 'one more video, i swear',
    'the group chat at night is unfiltered', 'bedtime is a rumor'
  ],
  takes: [
    'take: being on time is a superpower', 'most people just want to be heard, thats it',
    'the playlist tells you everything about a person', 'loyalty is quiet, fake is loud',
    'rest is productive, argue with the wall', 'first impressions lie sometimes',
    'the quiet ones clock everything', 'good energy is contagious, so is bad'
  ],
  questionBack: [
    'whats your side of it', 'you sure about that?', 'what happened after that',
    'who else was there', 'you want advice or just ears', 'rate the situation honestly',
    'whats the plan now', 'you told anyone else?'
  ],
  banterOpen: [
    '{name} the floor is yours, dont fumble', 'yo {name} defend your honor',
    '{name} we need your worst take', 'aye {name}, {topic}, settle it',
    '{name} chat has questions for you', 'somebody tell {name} hes wrong'
  ],
  banterReply: [
    'you always start and never finish {name}', 'ok that was almost smart',
    '{name} is talking again, brave', 'we keeping receipts on that one',
    'you wish that was true', 'nah you folded last time, remember'
  ],
  reactLaugh: [
    'that one took me out', 'im actually wheezing', 'bro said that so casually',
    'that joke should be illegal', 'chat is in shambles', 'you need a comedy special and a muzzle',
    'im laughing and its your fault', 'instant screenshot material'
  ],
  reactSad: [
    'hey, we got you, always', 'thats a lot, breathe with me', 'bad chapter, not the whole book',
    'you matter here, remember that', 'want company or quiet, either works',
    'that pain is real, no minimizing', 'we sitting with you through this', 'tomorrow gets a vote too'
  ],
  reactAngry: [
    'nah thats actually foul', 'they really tried you like that', 'your anger makes sense, fully',
    'we ride at dawn, say the word', 'disrespect like that cant slide', 'vent it, we not judging',
    'they fumbled you, their loss', 'keep receipts, stay calm, win later'
  ],
  reactShock: [
    'EXCUSE ME WHAT', 'that just changed the lore', 'i need to sit down for this',
    'chat did yall hear that', 'that was not on my bingo card', 'run the tape back immediately',
    'my eyebrows are in orbit', 'that plot twist was personal'
  ],
  signoff: [
    'aight gang im out', 'peace, dont miss me too much', 'logging off, stay elite',
    'catch yall in the next one', 'im dipping, behave yourselves', 'later, drink water or else',
    'gone, but the aura remains', 'see you when i see you'
  ],
  idk: [
    'genuinely no clue', 'my brain returned an error', 'thats a mystery for chat',
    'unknown, but im invested now', 'ask me after snacks', 'the answer is out there somewhere',
    'i plead no thoughts', 'coin flip territory honestly'
  ],
  yes: [
    'yes, send it', 'yep thats the one', 'absolutely, no hesitation', 'yes and make it snappy',
    'clear yes, moving on', 'yeah im in', 'yes, final answer', 'bet, yes yes'
  ],
  no: [
    'nah not that', 'nope, next idea', 'hard pass, respectfully', 'thats a no and a half',
    'not in this lifetime', 'no, but i admire the confidence', 'negative, chief', 'nah we skipping that'
  ],
  thanksReply: [
    'always got you', 'thats light, anytime', 'you know the vibes', 'no thanks needed, we family',
    'anytime, thats the deal', 'glad i could help fr', 'say less, done', 'you owe me a snack, thats it'
  ],
  complimentReply: [
    'ok stop, im smiling', 'you really know how to gas somebody', 'appreciate you heavy',
    'that just made my whole day', 'flattery accepted, carry on', 'you got elite taste, clearly',
    'say it again for chat', 'we both elite, lets not pretend'
  ],
  insultReply: [
    'wow, ok, noted hater', 'that was uncalled for and kinda funny', 'you rehearsed that one huh',
    'my aura survived worse', 'tell chat how you really feel', 'bold, wrong, but bold',
    'im gonna pretend that was a compliment', 'we beefing now, congrats'
  ],
  opinion: [
    'my honest take: solid seven, could be eight', 'its good, just not life changing',
    'underrated and im tired of pretending', 'overrated, but i get the hype',
    'elite in the right mood', 'mid, but charming mid', 'top tier, no debate from me',
    'i respect it from a distance'
  ],
  why: [
    'because thats how the lore goes', 'honestly, nobody fully knows', 'vibes and consequences',
    'because somebody said yes once', 'the universe has a sense of humor', 'reasons, probably money',
    'because normal was too easy', 'thats just human nature being human'
  ],
  how: [
    'start ugly, fix it later', 'small steps, no zero days', 'ask, watch, copy, repeat',
    'you just start before you feel ready', 'bring snacks and a plan b', 'consistency beats motivation',
    'one rep at a time, literally', 'google, attempt, adjust, thats the loop'
  ],
  question: [
    'ok thats a real question', 'hmm, thinking out loud here', 'short answer: probably, long answer: lore',
    'you asking the deep stuff today', 'let me give you my honest take', 'thats a chat debate waiting to happen',
    'good question, heres my read', 'i got thoughts, buckle up'
  ],
  statement: [
    'thats real as hell', 'say that again louder', 'chat needed to hear that', 'thats the mood exactly',
    'valid point, continue', 'you not wrong', 'thats a whole word', 'felt that in my soul'
  ]
};

Object.assign(EXTRA_BANKS, {
  advice: [
    'honest advice: start before you feel ready', 'pick the option that lets you sleep at night',
    'say less, do more, thats the move', 'ask directly, guessing is expensive',
    'small win today beats big plan never', 'protect your peace, thats not selfish',
    'write it out, the answer shows up', 'do the hard thing first, rest is easy'
  ],
  venting: [
    'im here, say it all', 'thats actually a lot, no wonder youre drained',
    'no fixing, just listening, go', 'youre allowed to be mad about that',
    'that would wear anybody down', 'let it out, chat is a safe place rn',
    'deep breath, then the rest of the story', 'we got you through this one'
  ],
  bragging: [
    'OKAY we see the flex', 'thats actually elite, congrats', 'main character confirmed again',
    'chat, witness greatness', 'thats the run we prayed for', 'say it with your chest, you earned it',
    'generational, no other word', 'we proud of you in this chat'
  ],
  factQuestion: [
    'honest answer: id verify that before capping', 'i got a guess, not a fact, big difference',
    'chat probably knows, chat knows everything', 'thats a look-it-up question, respectfully',
    'my memory says maybe, dont quote me', 'uncertain, and i wont invent it',
    'thats lore i dont carry yet', 'good question, wrong bot for certainty'
  ],
  storyReact: [
    'wait, rewind, what happened first', 'this story got layers, continue',
    'chat lock in, lore dropping', 'and then?? dont stop there',
    'this is cinema, keep going', 'i need names, dates, everything',
    'the plot is plotting, continue', 'you cant cliffhanger us like that'
  ],
  flirtDeflect: [
    'flattered, still software though', 'we besties, thats the final offer',
    'chat is watching, behave yourself', 'my heart is a server, but thanks',
    'smooth talker, still a no', 'date a human, i believe in you'
  ],
  apologyReply: [
    'all good, seriously', 'forgiven, moving on', 'you good, we straight',
    'respect for owning it', 'no hard feelings here', 'we family, its forgotten'
  ],
  welcomeBack: [
    'the legend has returned', 'yo, where you been hiding', 'chat, theyre back, act normal',
    'missed you, dont tell anyone', 'back like you never left', 'spill the lore, where were you'
  ],
  newPerson: [
    'yo welcome in, say hi to chat', 'new face, welcome to the chaos',
    'welcome gang, dont be shy', 'aye welcome, whats your thing',
    'fresh arrival, introduce yourself', 'welcome in, we mostly harmless'
  ],
  deadChat: [
    'chat is giving library rn', 'somebody drop a take, any take',
    'who ate today, honest answers only', 'rate your day, chat, go',
    'the silence is actually deafening', 'unpopular opinions, i will start if i must',
    'who got lore, we starving', 'vc is right there, just saying'
  ],
  linkReact: [
    'link dropped, opinions loading', 'that better be elite', 'chat review that, go',
    'saving that for later, trust', 'the algorithm knows you too well',
    'ok that actually looks tough', 'dropping links like a dj'
  ],
  imageReact: [
    'oh thats clean as hell', 'chat look at this one', 'thats actually fire, no notes',
    'saving that immediately', 'the aura in that pic is crazy', 'elite capture, genuinely'
  ],
  capsReact: [
    'WHY WE YELLING, IM IN', 'volume noted, passion respected', 'caps lock said its my turn',
    'i hear you, the whole server hears you', 'matching energy, LETS GO', 'breathe bro, we got it'
  ],
  longReact: [
    'thats a whole novel, respect', 'i felt every paragraph', 'tl;dr but the passion came through',
    'author arc is crazy', 'chat summarize, i got the vibe', 'you typed that with your whole chest'
  ],
  vcReact: [
    'vc is getting active, i see yall', 'somebody join vc, its giving lonely',
    'vc lore tonight will be unmatched', 'mic check, who talking', 'yall in vc without me is foul'
  ],
  callback: [
    'not {topic} again, you obsessed', 'bro and {topic}, name a better duo',
    '{topic} arc returns, chat lock in', 'you mention {topic} like its rent due',
    'here we go, {topic} discourse', 'thats your whole brand at this point'
  ],
  // --- new categories (accuracy layer) ---
  smalltalk: [
    'nothing much, just vibing in chat, you?', 'chillin, waiting for drama, wbu',
    'same old, same old, what you on', 'just here causing minor chaos, you?',
    'vibing, eating, existing, you?', 'not much, talk to me, whats new',
    'locked in on nothing, honestly, you?', 'just watching chat be chat, wbu',
    'chillin heavy rn, you good?', 'existing loudly, what about you',
    'nothing crazy, whats the move', 'im here, im bored, entertain me, you?',
    'just vibing with the army, you?', 'same thing different day, you?',
    'plotting, scheming, snacking, you?', 'lowkey just chilling, whats up with you'
  ],
  request: [
    'say less, on it', 'bet, give me a sec', 'i got you, watch this',
    'done and done, what else', 'easy work, next', 'on it, dont rush greatness',
    'consider it handled', 'yep, doing that now', 'say the word and its done',
    'locked in, handling it', 'gotchu, one moment', 'bet bet, watch me cook',
    'fine, but you owe me snacks', 'on it like its my job, oh wait', 'done, anything else chief'
  ],
  encouragement: [
    'you got this, genuinely', 'one step at a time, you closer than you think',
    'we believe in you in this chat', 'keep going, the comeback is loading',
    'you survived worse, this is light', 'head up, chest out, go',
    'small progress is still progress', 'you are built for this, trust',
    'dont quit on a bad day', 'we rooting for you heavy', 'your era is coming, stay ready',
    'breathe, reset, run it back', 'you got people here, remember that',
    'lock in, you know what to do', 'proud of you for even trying'
  ],
  confusion: [
    'wait, run that back slower', 'i missed something, explain like im five',
    'huh, say that again', 'chat, translation please', 'my brain buffered on that one',
    'wait what do you mean exactly', 'im lost, catch me up', 'that went over my head, again?',
    'slow down, start from the top', 'im confused but invested', 'explain the lore please',
    'that made sense in your head huh'
  ],
  likeReact: [
    'valid, thats elite taste', 'oh you got taste taste', 'respect, thats a top tier pick',
    'say less, we locked in on that', 'finally someone with sense', 'thats a W opinion',
    'elite choice, no notes', 'you get it, you always get it', 'thats the correct answer',
    'taste level: immaculate', 'we bonding over this now', 'thats a classic for a reason'
  ],
  dislikeReact: [
    'valid, that thing is cooked', 'nah i feel you, thats mid at best',
    'respect, somebody had to say it', 'thats a fair hate honestly', 'yeah that aint it at all',
    'we united in disliking that', 'say it louder, that thing is trash',
    'understandable, its giving nothing', 'thats a justified L for them',
    'you not wrong, its actually bad', 'hating that is a personality trait i respect'
  ]
});
