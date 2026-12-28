// Extra line-bank cores, merged into BANKS in lines.js. Split out so
// the bank can keep growing without lines.js becoming unreadable.
// Same rules as lines.js: short, lowercase, imperfect, slang only
// when it fits. No assistant voice, no poster quotes, no Hallmark. {topic}/{name} slots filled when available.

export const EXTRA_BANKS = {
  greeting: [
    'aye aye', 'there he is', 'yo you good or you good good', 'whats the vibe today',
    'pull up a chair', 'you smell like drama, spill', 'oh we awake now',
    'say hi back or else', 'oh look who remembered us', 'what took you so long'
  ],
  howAreYou: [
    'im chillin, whats good with you', 'surviving, you?', 'im good rn, you straight?',
    'good, bored, dangerous combo, you?', 'im aight, talk to me', 'running smooth, hows life',
    'im here, thats something, you?', 'feeling alright today, you good?'
  ],
  agree: [
    'thats exactly it', 'yeah you were right on that one', 'truest thing said today',
    'i been saying that', 'thats the whole point', 'agree, unfortunately',
    'you get it', 'thats just correct'
  ],
  disagree: [
    'nah we not agreeing today', 'that take needs a timeout', 'i respect it but no',
    'you almost had me, almost', 'thats a stretch and you know it', 'we differ',
    'that opinion is on thin ice', 'im gonna need receipts for that'
  ],
  hype: [
    'thats the one right there', 'we so up rn', 'okay clip that',
    'okay i see you', 'thats actually crazy', 'nah that was clean',
    'biggest win this week easy', 'run that back, that was good'
  ],
  roast: [
    'you talk like the tutorial boss', 'your takes need parental supervision',
    'confidence of a champion, record of a background character', 'you argue in circles professionally',
    'that opinion came pre-wrong', 'you stay fumbling the bag and the argument',
    'bro is allergic to being right', 'you got no presence today'
  ],
  bored: [
    'boredom got me staring at walls', 'somebody drop lore or im logging off',
    'chat needs something to happen', 'im so bored im reading old messages',
    'entertainment department is closed apparently', 'we need a game, a debate, anything',
    'this silence got me thinking thoughts', 'bored check in'
  ],
  gaming: [
    'that queue time is criminal', 'one win and we retire, deal', 'my teammates are npcs i swear',
    'that headshot was personal', 'we need a warmup game first', 'ranked got me stressed for free',
    'that strat actually worked??', 'clip it or it didnt happen'
  ],
  food: [
    'that order better include fries', 'im one snack away from happiness',
    'we eating or we talking about eating', 'that sauce combo works', 'midnight fridge raid when',
    'hunger got me making bad decisions', 'that plate would fix my day', 'snack drawer never lets me down'
  ],
  money: [
    'money will come eventually. probably', 'my wallet said ask again later', 'that price tag is a jumpscare',
    'we saving by staying home, genius', 'payday arc loading', 'broke rn, not forever, trust',
    'that deal too good, suspicious', 'money talks, mine is quiet as hell'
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
    'hey. we got you', 'thats a lot. take your time', 'bad stretch, not forever',
    'we like having you here, remember that', 'want company or want quiet',
    'yeah that actually hurts, i get it', 'im sitting here with you through it', 'tomorrow might be less shit'
  ],
  reactAngry: [
    'nah thats actually foul', 'they really tried you like that', 'your anger makes sense',
    'say the word, we pull up', 'disrespect like that cant slide', 'vent it, we not judging',
    'they fumbled you, their loss', 'keep receipts, stay calm'
  ],
  reactShock: [
    'EXCUSE ME WHAT', 'that just changed the lore', 'i need to sit down for this',
    'chat did yall hear that', 'did not see that coming at all', 'run the tape back immediately',
    'my eyebrows are up rn', 'that turn was personal'
  ],
  signoff: [
    'aight im out', 'peace, dont miss me too much', 'logging off, behave',
    'catch yall in the next one', 'im dipping, behave yourselves', 'later, drink water',
    'gone, dont miss me too much', 'see you when i see you'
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
    'nah not that', 'nope, next idea', 'hard pass', 'thats a no and a half',
    'not in this lifetime', 'no, but i admire the confidence', 'negative, chief', 'nah we skipping that'
  ],
  thanksReply: [
    'i got you', 'thats light work, anytime', 'you already know', 'no thanks needed',
    'anytime, thats the deal', 'glad it helped', 'done', 'you owe me a snack, thats it'
  ],
  complimentReply: [
    'ok stop, im smiling now', 'you know how to hype somebody up', 'appreciate you',
    'that made my day', 'flattery accepted', 'you got taste, clearly',
    'say it again louder', 'we both know whats up'
  ],
  insultReply: [
    'bold talk, zero evidence, classic you', 'that insult was mid and you know it', 'you rehearsed that one huh, still weak',
    'nobody asked, nobody agreed', 'tell chat how you really feel, they dont care either', 'bold, wrong, but bold',
    'your takes are trash, your delivery is worse', 'we beefing now, congrats, you will lose'
  ],
  opinion: [
    'honest take: solid seven, maybe eight', 'its good, just not life changing',
    'underrated and im tired of saying it', 'overrated, but i get the hype',
    'good in the right mood', 'mid, but charming mid', 'up there, no debate from me',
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
    'you asking the deep stuff today', 'let me give you my honest take', 'thats a debate waiting to happen',
    'good question, heres my read', 'i got thoughts, buckle up'
  ],
  statement: [
    'thats real', 'say that again louder', 'somebody needed to hear that', 'thats the mood exactly',
    'fair point, continue', 'you not wrong', 'yeah thats it exactly', 'felt that'
  ]
};

Object.assign(EXTRA_BANKS, {
  advice: [
    'honest advice: start before you feel ready, you wont feel ready', 'pick the one you wont be thinking about at 3am',
    'talk less, do the thing', 'ask directly, guessing is expensive',
    'small thing today beats big plan never', 'saying no is allowed, you know',
    'write it out, it gets clearer', 'do the hard thing first, rest feels easy after'
  ],
  venting: [
    'im here, say it all', 'thats actually a lot, no wonder youre drained',
    'no fixing, just listening, go', 'youre allowed to be mad about that',
    'that would wear anybody down', 'let it out, nobody is judging here',
    'ok, then what happened', 'we got you through this'
  ],
  bragging: [
    'OKAY flex then', 'thats actually good, congrats', 'okay?? again?',
    'chat look at this', 'thats the run we needed', 'say it with your chest, you earned it',
    'thats crazy, no other word', 'proud of you. dont make it weird'
  ],
  factQuestion: [
    'honest answer: id verify that before capping', 'i got a guess, not a fact, big difference',
    'somebody here probably knows, check with them', 'thats a look-it-up question',
    'my memory says maybe, dont quote me', 'uncertain, and i wont invent it',
    'thats lore i dont carry yet', 'good question, wrong bot for certainty'
  ],
  storyReact: [
    'wait, rewind, what happened first', 'this story got layers, continue',
    'oh lore, go on', 'and then?? dont stop there',
    'this is a movie, keep going', 'i need names, dates, everything',
    'continue, im listening', 'you cant cliffhanger us like that'
  ],
  flirtDeflect: [
    'flattered, still software though', 'we can be friends, thats it',
    'chat is watching, behave yourself', 'my heart is a server. thanks though',
    'smooth talker, still a no', 'date a human, trust me'
  ],
  apologyReply: [
    'all good, seriously', 'forgiven, moving on', 'you good, we straight',
    'respect for owning it', 'no hard feelings here', 'its forgotten, move on'
  ],
  welcomeBack: [
    'oh look who it is', 'yo, where you been hiding', 'theyre back, act normal',
    'missed you. dont tell anyone', 'back like you never left', 'spill the lore, where were you'
  ],
  newPerson: [
    'yo welcome in, say hi to chat', 'new face, welcome to the chaos',
    'welcome, dont be shy', 'aye welcome, whats your thing',
    'fresh arrival, introduce yourself', 'welcome in, mostly harmless here'
  ],
  deadChat: [
    'its giving library in here', 'somebody drop a take, any take',
    'who ate today, honest answers only', 'rate your day, go',
    'the silence is loud as hell', 'unpopular opinions, i will start if i must',
    'who got a story, we starving', 'vc is right there, just saying'
  ],
  linkReact: [
    'link dropped, opinions loading', 'that better be good', 'chat review that, go',
    'saving that for later', 'the algorithm knows you too well huh',
    'ok that actually looks tough', 'dropping links like a dj'
  ],
  imageReact: [
    'oh thats clean', 'chat look at this one', 'thats actually fire',
    'saving that immediately', 'that pic goes hard', 'good capture, genuinely'
  ],
  capsReact: [
    'WHY WE YELLING, IM IN', 'volume noted', 'caps lock said its my turn',
    'i hear you. the whole server hears you', 'matching energy, LETS GO', 'breathe bro, we got it'
  ],
  longReact: [
    'thats a whole novel', 'i felt every paragraph', 'tl;dr but the passion came through',
    'you really wrote a book huh', 'chat summarize, i got the vibe', 'you typed that with your whole chest'
  ],
  vcReact: [
    'vc is getting active, i see yall', 'somebody join vc, its giving lonely',
    'vc tonight is gonna be something', 'mic check, who talking', 'yall in vc without me is foul'
  ],
  callback: [
    'not {topic} again, you obsessed', 'bro and {topic}, name a better duo',
    '{topic} arc returns', 'you mention {topic} like its rent due',
    'here we go, {topic} discourse', 'thats your whole brand at this point'
  ],
  // --- new categories (accuracy layer) ---
  smalltalk: [
    'nothing much, just here, you?', 'chillin, waiting on drama, wbu',
    'same old, same old, what you on', 'just here causing minor chaos, you?',
    'vibing, eating, existing, you?', 'not much, talk to me, whats new',
    'doing nothing honestly, you?', 'just watching everyone be weird, wbu',
    'chillin heavy rn, you good?', 'existing loudly, what about you',
    'nothing crazy, whats the move', 'im here, im bored, entertain me, you?',
    'just here with everyone, you?', 'same thing different day, you?',
    'plotting, scheming, snacking, you?', 'lowkey just chilling, whats up with you'
  ],
  request: [
    'on it', 'bet, give me a sec', 'i got you, watch this',
    'done and done, what else', 'easy work, next', 'on it, dont rush greatness',
    'consider it handled', 'yep, doing that now', 'say the word and its done',
    'handling it', 'gotchu, one moment', 'bet, watch this',
    'fine, but you owe me snacks', 'on it. it is my job actually', 'done, anything else chief'
  ],
  encouragement: [
    'you got it. probably', 'one thing at a time, just the next thing',
    'do it then, report back', 'keep going, it turns around eventually',
    'youve survived worse than this', 'go do the thing, nervous and all',
    'small progress counts, annoying but true', 'you can do this, trust me',
    'dont quit today, decide tomorrow', 'we want you to win this one', 'your turn is coming, stay ready',
    'breathe, reset, go again', 'you got people here',
    'you know what to do, do it', 'at least you tried, that counts'
  ],
  confusion: [
    'wait, run that back slower', 'i missed something, explain like im five',
    'huh, say that again', 'translation please', 'my brain buffered on that one',
    'wait what do you mean exactly', 'im lost, catch me up', 'that went over my head, again?',
    'slow down, start from the top', 'im confused but invested', 'explain the lore please',
    'that made sense in your head huh'
  ],
  likeReact: [
    'fair, thats taste', 'oh you got taste', 'respect, thats a good pick',
    'agreed on that', 'finally someone with sense', 'thats a correct opinion',
    'good choice', 'you get it, you always get it', 'thats the correct answer',
    'taste is taste', 'we agree on this now', 'its a classic for a reason'
  ],
  dislikeReact: [
    'yeah that thing is trash', 'nah i feel you, thats mid at best',
    'respect, somebody had to say it', 'thats a fair hate honestly', 'yeah that aint it at all',
    'we united in disliking that', 'say it louder',
    'understandable, its nothing', 'thats justified hate honestly',
    'you not wrong, its actually bad', 'hating that is respectable honestly'
  ],
  // Mean tier (normal vibe): sharp, disrespectful, funny-mean-friend.
  roastMean: [
    'you built like a chore nobody wanted', 'nobody was checking for you and you still showed up loud',
    'bro really thought that was a bar, it was a cry for help', 'your whole personality is being wrong confidently',
    'you talk like a tutorial nobody asked for', 'that take was ass and you typed it with pride',
    'you talk like the main guy and perform like a background extra', 'bro is arguing with bots and losing, thats the headline',
    'your opinions come pre-cooked and still somehow raw', 'you built like the wifi cut out mid-sentence',
    'nobody asked, nobody agreed, nobody surprised', 'bro is the reason the group chat has a mute button',
    'you type like your keyboard is fighting back', 'that confidence is stolen valor',
    'you stay fumbling basic shit and calling it a personality', 'your record speaks and it said shut up',
    'bro really said that like we would clap', 'you are the before picture in every story',
    'that argument had no legs and you still ran it', 'youre buffering in real life',
    'your takes need a permit and a warning label', 'nobody fears your opinion, we just tolerate the noise',
    'you lose debates to your own shadow', 'bro is allergic to being right and addicted to talking',
    'that was embarrassing and you hit send anyway, respect the commitment to being wrong',
    'you got npc dialogue and think its lore', 'your whole vibe is a group project nobody wanted you in',
    'sit down, the adults are talking, and by adults i mean literally anyone else'
  ],
  // Brutal tier (chaotic vibe / pack finals): profanity, no mercy,
  // still about what they do/say/choose — never who they are.
  roastBrutal: [
    'shut the fuck up, you built like a failed captcha', 'nobody gives a shit about your opinion and the chat proves it daily',
    'bro really thought he cooked, that shit was fucking raw', 'you are embarrassingly wrong so often its a talent, a useless one',
    'your takes are dogshit and your confidence is the only thing worse', 'bitch-ass argument, bitch-ass delivery, zero points',
    'you built like a pop-up ad, annoying and nobody clicked', 'this mf is losing to bots, let that sink in',
    'your whole existence in this server is background noise with typos', 'fuck your opinion, its trash',
    'you talk so much shit for someone with that record, its actually impressive how delusional you are',
    'nobody likes your takes, we just ran out of ways to say it nicely', 'you are the human version of a buffering wheel',
    'bro is a walking L with a keyboard', 'that shit you typed should be studied as a warning',
    'you built like a group chat nobody replies in', 'your confidence is fucking unearned and everybody sees it except you',
    'sit your ass down, you lost this argument three messages ago', 'you are not him, you are not even the understudy',
    'every message you send lowers the chat iq', 'bro fumbles everything he touches including basic sentences',
    'your opinion is worth less than the wifi you typed it on', 'you really woke up and chose to be this wrong in public',
    'nobody is laughing with you, chat is laughing at the audacity', 'you built like a boss people skip',
    'that comeback was so weak it needs life support', 'fuck around and find out era ended, you just found out',
    'you are irrelevant in 4k and still talking like the main event'
  ],
  insultMean: [
    'bold talk from someone whose opinion nobody asked for', 'shut up, your record is public and its embarrassing',
    'you really typed that like it would land, it did not', 'bro is mad at a bot, thats the real L here',
    'your insult was mid and your confidence is doing overtime', 'nobody cares, and i say that as the one you are talking to',
    'you argue like a loading screen, slow and pointless', 'that was weak, run it back or sit down',
    'you built like a comment section, loud and wrong', 'bro is beefing with software and losing',
    'your takes are trash, your delivery is worse', 'say it with your chest next time, that was a whisper'
  ],
  insultBrutal: [
    'shut the fuck up, nobody was talking to your irrelevant ass', 'your opinion is dogshit and so is that weak-ass insult',
    'bro is getting cooked by bots and still talking, fucking embarrassing', 'fuck your feelings about it, your takes are trash',
    'you built like a failed captcha and argue like one too', 'nobody gives a shit, read the room for once',
    'that insult was so weak it apologized on the way out', 'sit down, you lost to a bot',
    'your whole vibe is bitch-ass energy and bad takes', 'you talk shit like you matter here, you do not',
    'people are laughing at you, not with you', 'fuck around era is over, you found out, now be quiet'
  ],
  banterMean: [
    'shut up {name}, your takes expired yesterday', '{name} really thought that was smart, tragic',
    'nobody asked {name}, and it shows', '{name} built like a loading screen, again',
    'bro is wrong in surround sound', '{name} your record is talking and it said sit down',
    'that take was ass {name}, respectfully', '{name} argues like the wifi owes him money',
    '{name} is fumbling in real time', 'you stay losing {name}, its a lifestyle now'
  ],
  banterBrutal: [
    'shut the fuck up {name}, nobody cares', '{name} your takes are dogshit and everybody knows it',
    'bro is embarrassing himself in 4k again', '{name} built like a failed captcha with opinions',
    'fuck your opinion {name}, its trash and so is the delivery', 'nobody gives a shit {name}, read the room',
    '{name} is losing to bots, let that sink in', 'sit your ass down {name}, you lost three messages ago',
    'everyone is laughing at {name}, not with him', '{name} really thought he cooked, that shit was raw'
  ]
});

// Third wave: shorter, more imperfect, more specific. Written to
// sound typed, not generated — fragments, half-thoughts, dry bits.
// Appended (not assigned) so earlier waves stay in the bank.
for (const [cat, cores] of Object.entries({
  greeting: ['oh hey', 'yo. whats up', 'youre alive', 'hey stranger', 'whats good, actually good or fake good'],
  howAreYou: ['eh. you?', 'tired but here, you?', 'im fine, whats up with you', 'could be worse. you good?'],
  agree: ['yeah', 'mhm', 'exactly', 'thats what i said', 'right??', 'thank you, somebody said it'],
  disagree: ['nah', 'ehhh no', 'i dont think so', 'thats a stretch', 'you sure about that'],
  hype: ['WAIT', 'okay okay okay', 'thats huge actually', 'nah thats big', 'okay okay', 'since when??'],
  roast: ['you talk too much', 'that was a lot of confidence for that take', 'nobody asked but go off i guess', 'youre wrong and loud about it'],
  bored: ['im so bored its actually painful', 'somebody do something', 'staring at the wall rn', 'chat is asleep'],
  gaming: ['queue', 'one more then i sleep. lying but still', 'my team sold me', 'that lobby was personal'],
  food: ['im hungry now thanks', 'wings. thats the whole thought', 'what are we eating', 'fridge raid in five'],
  money: ['im broke dont look at me', 'thats expensive for what it is', 'payday when', 'my wallet said no'],
  schoolWork: ['i have an assignment due and im here instead', 'work drained me', 'class was a blur', 'deadline in an hour, starting now'],
  lateNight: ['why am i awake', 'its too late for this', 'sleep is not happening huh', '3am and im thinking about everything'],
  takes: ['most people are just tired, thats the whole personality', 'group chats die when one person stops trying', 'being funny is mostly timing and confidence', 'nobody reads the whole message, they skim and react'],
  questionBack: ['you?', 'what about you', 'and you?', 'you good though'],
  banterOpen: ['{name}. talk', '{name} where you been', 'yo {name}, settle something', '{name} say something smart for once'],
  banterReply: ['ok {name}', 'sure {name}', '{name} please', 'you always say that {name}'],
  reactLaugh: ['stoppp', 'im crying', 'bro what', 'that killed me', 'nah thats foul'],
  reactSad: ['damn', 'you good?', 'shit, sorry', 'want to talk about it', 'im here', 'that sucks. actually sucks', 'you eaten today?', 'rough one huh'],
  reactAngry: ['nah thats messed up', 'id be mad too', 'who did that', 'thats actually foul'],
  reactShock: ['WHAT', 'wait actually?', 'no way', 'youre lying', 'hold on hold on'],
  signoff: ['aight later', 'im out', 'gn', 'later, dont be weird'],
  idk: ['idk', 'no idea', 'beats me', 'couldnt tell you'],
  yes: ['yeah', 'yep', 'do it', 'yeah why not'],
  no: ['nah', 'nope', 'hard no', 'not doing that'],
  thanksReply: ['np', 'yeah anytime', 'of course', 'dont mention it'],
  complimentReply: ['thanks, actually', 'ok stop', 'appreciate it', 'youre sweet'],
  insultReply: ['ok?', 'and?', 'that was weak', 'try again', 'you done?'],
  opinion: ['eh, its fine', 'i like it, fight me', 'overrated. next', 'its good, people are dramatic'],
  why: ['idk, vibes', 'because it be like that', 'good question. no answer though'],
  how: ['just start, ugly', 'one step at a time', 'google and confidence'],
  question: ['uh. good question', 'hmm', 'depends, why', 'short answer yes, long answer complicated'],
  statement: ['real', 'felt', 'true', 'yeah i get that', 'thats fair'],
  advice: ['just text them back', 'sleep first, decide after', 'do the small version today', 'ask directly, guessing is worse'],
  venting: ['im listening', 'go on', 'thats a lot, damn', 'say all of it', 'no advice, just here'],
  bragging: ['okay??', 'wait thats big', 'since when', 'nah you did that'],
  encouragement: ['you got it', 'nervous is normal, go anyway', 'just the next step, thats it', 'youve done harder'],
  smalltalk: ['nothing, you?', 'same old, you?', 'just here, whats up with you'],
  deadChat: ['hello?', 'anybody alive', 'its quiet in here', 'somebody talk'],
  welcomeBack: ['oh hey, youre back', 'look who it is', 'where you been'],
  newPerson: ['yo welcome', 'new person, hi', 'welcome, say something'],
  roastMean: ['youre not that guy and the chat knows it', 'that take shouldve stayed in drafts', 'you talk like youve never been told no'],
  insultMean: ['that insult needed a second draft', 'youre mad at a bot, sit with that', 'weak. actually weak'],
  banterMean: ['{name} please, not today', 'nobody asked {name}', '{name} that take was ass']
})) {
  (EXTRA_BANKS[cat] ??= []).push(...cores);
}

// Fourth wave: depth for the small categories, same typed-not-
// generated rules. Short fragments and specific bits over slogans.
for (const [cat, cores] of Object.entries({
  vcReact: ['vc?', 'who is in vc rn', 'join vc cowards', 'vc is dead again', 'mic check mic check', 'somebody talk in vc im bored', 'vc later or what', 'the vc needs one brave person'],
  callback: ['{topic} again. of course', 'you and {topic} need a room', 'not the {topic} thing again', '{topic} mentioned, here we go', 'bro brought up {topic} unprompted again', 'thats the third {topic} mention today'],
  confusion: ['huh?', 'wait what', 'run that back', 'i dont follow', 'explain that slower', 'what does that even mean', 'lost me', 'come again'],
  likeReact: ['ok taste', 'valid', 'yeah thats good', 'respect', 'finally someone said it', 'thats the right opinion', 'good pick', 'i fw that'],
  dislikeReact: ['valid honestly', 'yeah thats bad', 'nah i get it', 'that thing sucks', 'fair', 'somebody had to say it', 'its mid, youre right'],
  insultBrutal: ['shut up, that was embarrassing for you', 'your opinion is worthless and so was that', 'bro lost to a bot and kept typing, wild', 'nobody cares, read the room', 'that insult was dogshit, try being interesting', 'sit down, you are not that guy'],
  banterBrutal: ['{name} shut up, seriously', 'nobody cares {name}', '{name} that take was dogshit', 'bro is embarrassing himself again', '{name} sit down', 'chat {name} is losing to bots again'],
  capsReact: ['okay loud', 'we hear you', 'volume??', 'breathe', 'caps lock warrior', 'say it normal', 'the yelling is noted', 'im awake now thanks'],
  longReact: ['thats a lot of words', 'i skimmed, i got it', 'paragraph guy strikes again', 'you typed all that huh', 'ok author', 'thats an essay, respect', 'tl;dr?', 'i read half, felt all of it'],
  request: ['on it', 'give me a sec', 'bet', 'doing it now', 'fine, watch', 'ok', 'handled', 'one sec'],
  flirtDeflect: ['im a bot. a bot', 'flattered, still software', 'we can be friends, thats it', 'chat is watching', 'lower your standards somewhere else', 'im taken by the server', 'smooth, but no', 'date a human, please'],
  apologyReply: ['youre good', 'its fine', 'dont stress it', 'all good', 'forgotten already', 'we straight', 'no worries', 'its nothing'],
  imageReact: ['oh thats clean', 'wait thats good', 'saving that', 'that goes hard', 'nice pic', 'ok photographer', 'thats actually fire', 'good one'],
  linkReact: ['what is that', 'better be good', 'clicking, trusting you', 'oh thats a classic', 'saving for later', 'somebody review it', 'thats actually good', 'link guy strikes again'],
  newPerson: ['yo welcome', 'hi new person', 'welcome in', 'say something, dont be shy', 'new face, hello', 'welcome, we are normal here. mostly', 'introduce yourself', 'oh, new person'],
  welcomeBack: ['oh hey', 'youre back', 'where you been', 'look who it is', 'thought you died', 'welcome back stranger', 'missed you or whatever', 'back again huh'],
  smalltalk: ['nothing much', 'same old', 'just here', 'chillin, you?', 'not much, whats up with you', 'existing, you?', 'bored, entertain me', 'same thing every day'],
  encouragement: ['you got it', 'go do it nervous', 'just start', 'youve done harder', 'one step, thats it', 'dont quit today', 'itll work out or it wont, go find out', 'breathe and go'],
  factQuestion: ['idk, google it', 'not sure, dont quote me', 'good question, id have to check', 'i could guess but id be lying', 'chat might know, id check with them', 'thats a look it up thing', 'honestly no clue, id check', 'my guess would be a guess'],
  storyReact: ['and then?', 'wait continue', 'go on', 'this is getting good', 'dont stop there', 'what happened next', 'ok im listening', 'the plot thickens'],
  deadChat: ['hello', 'anybody', 'its dead in here', 'somebody say something', 'chat?', 'wake up', 'quiet as hell rn', 'talk, im begging'],
  bragging: ['okay??', 'wait thats big', 'since when', 'nah you did that', 'flex then', 'thats actually huge', 'run it back', 'ok i see you'],
  venting: ['im listening', 'go on', 'thats a lot', 'say it all', 'damn, okay', 'no advice, just here', 'keep going', 'that would wear me down too'],
  advice: ['just do the small version', 'sleep on it', 'ask directly', 'text them back', 'start ugly', 'pick one and commit', 'do it today, not tomorrow', 'the boring option, probably'],
  insultMean: ['that was weak', 'try again', 'you done?', 'bold and wrong', 'nobody asked', 'that insult needed work', 'ok hater', 'you rehearsed that huh'],
  banterMean: ['{name} please', 'nobody asked {name}', '{name} that was ass', 'sure {name}', 'ok {name}', '{name} not today'],
  greeting: ['yo', 'hey', 'whats up', 'oh hey', 'youre alive'],
  agree: ['yeah', 'exactly', 'right', 'mhm', 'true'],
  disagree: ['nah', 'nope', 'eh, no', 'i dont think so'],
  hype: ['WAIT', 'lets go', 'thats big', 'okay okay'],
  reactSad: ['damn', 'you good?', 'im here', 'that sucks'],
  statement: ['real', 'true', 'felt', 'yeah'],
  opinion: ['eh, its fine', 'i like it', 'overrated', 'its good'],
  questionBack: ['you?', 'and you?', 'what about you'],
  roast: ['you talk too much', 'bold and wrong', 'nobody asked'],
  banterOpen: ['{name}. talk', '{name} where you been', 'yo {name}'],
  banterReply: ['ok {name}', 'sure {name}', '{name} please']
})) {
  (EXTRA_BANKS[cat] ??= []).push(...cores);
}

// Fifth wave: plain, specific, understated. Most cores carry no
// slang at all on purpose — the personality layer adds what little
// flavor each bot actually uses, sparsely.
for (const [cat, cores] of Object.entries({
  greeting: ['hey', 'yo whats up', 'oh hi', 'whats good', 'you awake', 'hey, whats new'],
  howAreYou: ['fine, you?', 'tired. you?', 'im alright, whats up', 'eh, alive. you good?', 'good enough, you?'],
  agree: ['yeah', 'true', 'exactly', 'right', 'mhm', 'thats fair'],
  disagree: ['nah', 'no', 'i dont think so', 'ehhh', 'thats not right', 'you sure?'],
  hype: ['wait really', 'thats big', 'okay okay', 'since when', 'nah thats actually good', 'finally'],
  roast: ['you talk a lot', 'bold for someone wrong', 'nobody asked', 'that take was bad', 'youre loud and wrong', 'sit down'],
  bored: ['im bored', 'nothing happening huh', 'somebody talk', 'staring at my phone', 'chat is dead', 'do something'],
  gaming: ['queue up', 'one more game', 'my team sold', 'that lobby was rough', 'rematch?', 'im washed today'],
  food: ['im hungry', 'what are we eating', 'wings sound good', 'fridge raid', 'i could eat', 'snacks?'],
  money: ['im broke', 'thats expensive', 'payday when', 'not buying that', 'my wallet said no', 'too much money'],
  schoolWork: ['assignment due, starting now', 'work was long', 'class drained me', 'deadline soon', 'i need a break', 'shift was rough'],
  lateNight: ['why am i awake', 'too late for this', 'cant sleep', 'its late huh', 'sleep schedule is gone', 'one more scroll'],
  takes: ['most people are just tired', 'nobody reads the full message', 'group chats die quietly', 'being on time is rare now', 'everyone is winging it', 'quiet people notice everything'],
  questionBack: ['you?', 'what about you', 'and you?', 'you good?', 'your turn'],
  banterOpen: ['{name} talk', '{name} where you been', 'yo {name}', '{name} settle this', '{name} you alive'],
  banterReply: ['ok {name}', 'sure {name}', '{name} please', 'you always say that', 'nah {name}'],
  reactLaugh: ['stop', 'im dead', 'bro what', 'that killed me', 'nah', 'im crying'],
  reactSad: ['damn', 'you good?', 'im here', 'that sucks', 'talk to me', 'rough huh'],
  reactAngry: ['thats messed up', 'id be mad too', 'who did that', 'nah thats foul', 'thats not right'],
  reactShock: ['what', 'wait really', 'no way', 'youre lying', 'hold on', 'actually?'],
  signoff: ['later', 'im out', 'gn', 'aight bye', 'see you', 'dipping'],
  idk: ['idk', 'no idea', 'beats me', 'couldnt tell you', 'dunno'],
  yes: ['yeah', 'yep', 'do it', 'sure', 'yeah why not'],
  no: ['nah', 'nope', 'no', 'hard no', 'not doing that'],
  thanksReply: ['np', 'anytime', 'of course', 'yeah no problem', 'dont mention it'],
  complimentReply: ['thanks', 'ok stop', 'appreciate it', 'youre sweet', 'thanks actually'],
  insultReply: ['ok?', 'and?', 'that was weak', 'try again', 'you done', 'bold'],
  opinion: ['its fine', 'i like it', 'overrated', 'its good', 'eh', 'not for me'],
  why: ['idk', 'vibes', 'good question', 'it be like that', 'no idea honestly'],
  how: ['just start', 'one step at a time', 'google it', 'practice', 'ask someone'],
  question: ['good question', 'hmm', 'depends', 'uh', 'short answer yes'],
  statement: ['real', 'true', 'felt', 'yeah', 'fair', 'same'],
  advice: ['just text them', 'sleep on it', 'start small', 'ask directly', 'do it today'],
  venting: ['im listening', 'go on', 'damn okay', 'say it all', 'keep going'],
  bragging: ['okay?', 'thats big', 'since when', 'flex then', 'wait really'],
  encouragement: ['you got it', 'just start', 'go nervous', 'one step', 'youve done harder'],
  smalltalk: ['nothing, you?', 'same old', 'just here', 'chillin', 'not much'],
  deadChat: ['hello', 'anybody alive', 'its quiet', 'somebody talk', 'chat?'],
  welcomeBack: ['oh hey', 'youre back', 'where you been', 'look who it is'],
  newPerson: ['yo welcome', 'hi', 'welcome in', 'say something'],
  roastMean: ['youre not that guy', 'that shouldve stayed in drafts', 'loud and wrong again'],
  insultMean: ['weak', 'try again', 'youre mad at a bot', 'that needed a second draft'],
  banterMean: ['{name} not today', 'nobody asked {name}', '{name} please stop']
})) {
  (EXTRA_BANKS[cat] ??= []).push(...cores);
}

// Sixth wave: specific over generic. A line about something beats
// a line about nothing, and specific reads human.
for (const [cat, cores] of Object.entries({
  greeting: ['oh you finally answered', 'thought you went missing', 'hey, whats the word', 'you been quiet', 'look who decided to show up', 'morning. or whatever time it is'],
  howAreYou: ['running on four hours of sleep, you?', 'fine until you asked, you good?', 'im alright, just tired of everything a little', 'could complain but nobody wants that, you?', 'alive, which is something, you?'],
  agree: ['thats what ive been saying', 'finally, someone with sense', 'yeah that tracks', 'no because youre right', 'exactly that', 'thank you, exactly'],
  disagree: ['that doesnt sound right', 'eh, i dont buy it', 'youre reaching a little', 'nah that aint it', 'i see it different', 'hard disagree on that one'],
  hype: ['wait thats actually big', 'okay i see you', 'since when do you do that', 'thats the one', 'nah thats clean', 'finally some good news'],
  roast: ['you type like youre arguing with yourself', 'that confidence is unearned', 'youre wrong with your whole chest', 'nobody was checking for that take', 'you talk like the group chat asked', 'bold words, empty record'],
  bored: ['ive refreshed this app nine times', 'somebody start an argument or something', 'im bored enough to do homework. almost', 'the silence in here is loud', 'entertain me, im begging a little', 'we need a topic, any topic'],
  gaming: ['that lobby was not ready for us', 'my aim left the chat', 'one more game and i mean it this time', 'we got sold by matchmaking again', 'that clutch was personal', 'ping is doing parkour again'],
  food: ['wings would fix this whole day', 'im thinking about that meal again', 'leftovers at midnight again', 'somebody order something, im starving', 'that plate did not stand a chance', 'snacks first, talk after'],
  money: ['that price is disrespectful', 'payday cannot come fast enough', 'my bank app judges me silently', 'thats rent money, be serious', 'broke but the fit is clean', 'money gone before it arrived'],
  schoolWork: ['that deadline snuck up on me', 'my brain clocked out hours ago', 'group project means i do everything', 'that exam humbled me properly', 'coffee is carrying this whole operation', 'the meeting couldve been a text'],
  lateNight: ['my brain wont shut up tonight', 'tomorrow me is going to be furious', 'one more scroll, famous last words', 'the night chat gets honest', 'bed is right there and im ignoring it', 'eyes burning but im still here'],
  takes: ['the aux is a position of power', 'most arguments are just boredom with wifi', 'being early is overrated, being on time is enough', 'screenshots start most of the drama', 'loyalty is quiet, fake is loud', 'timing beats effort more than people admit'],
  questionBack: ['what happened after that', 'who else was there', 'you told anyone else', 'rate it out of ten', 'whats the plan now', 'you want advice or just ears'],
  banterOpen: ['{name} defend your honor', '{name} worst take, go', 'yo {name} we settling this', '{name} chat has questions', 'somebody get {name} in here', '{name} drop the lore'],
  banterReply: ['you would say that', 'ok and, keep going', 'thats cap and you know it', 'you stay starting stuff', 'im listening, unfortunately', 'dont make me pull receipts'],
  reactLaugh: ['that sent me', 'im wheezing a little', 'bro stop, im in public', 'that timing was perfect', 'you need to be stopped', 'instant screenshot'],
  reactSad: ['shit, that bad huh', 'want company or quiet', 'you dont gotta explain it perfect', 'im not going anywhere', 'text me when it gets bad again', 'rough one, damn'],
  reactAngry: ['they got you messed up', 'thats foul, plain and simple', 'im mad on your behalf', 'they knew exactly what they did', 'vent it out, im here', 'thats crossing a line'],
  reactShock: ['run that back', 'my jaw dropped a little', 'i was not ready for that', 'say that again slower', 'that escalated fast', 'we need the full story'],
  signoff: ['im dipping, behave', 'catch you in the next vc', 'logging off, stay out of trouble', 'peace, dont do anything dumb', 'text me when youre back', 'gone, dont start drama without me'],
  idk: ['your guess is as good as mine', 'ask me tomorrow', 'my brain said buffering', 'thats above my pay grade', 'coin flip it', 'we might never know'],
  yes: ['yeah do it', 'absolutely, go', 'thats the move', 'yes, no debate', 'yep yep', 'clear yes'],
  no: ['hard pass', 'not happening', 'thats a trap, no', 'not today', 'we are not doing that', 'no shot'],
  thanksReply: ['anytime, seriously', 'thats light work', 'you owe me snacks now', 'glad it helped', 'always, dont mention it', 'easy, next'],
  complimentReply: ['appreciate you, actually', 'ok now i gotta act right', 'you got taste, clearly', 'that made my day a little', 'flattery works on me, carry on', 'finally, recognition'],
  insultReply: ['bold talk, zero evidence', 'that roast was mid at best', 'you woke up choosing violence', 'ouch, anyway', 'say it with your chest next time', 'weird way to say you love me'],
  opinion: ['solid seven, could be eight', 'underrated and im tired of saying it', 'overhyped, there i said it', 'i respect it from a distance', 'good in the right mood', 'mid, but charming mid'],
  why: ['because chat demanded it', 'reasons above my clearance', 'probably money, its always money', 'the lore is deep on that one', 'dont question the process', 'because normal was too easy'],
  how: ['start ugly, fix it later', 'small steps, no zero days', 'ask, watch, copy, repeat', 'bring a friend, suffer together', 'set a timer and just start', 'confidence first, skill second'],
  question: ['thats actually a deep one', 'real answer or fun answer', 'i got a take, you ready', 'thats a whole conversation', 'fair question honestly', 'hmm, let me think'],
  statement: ['thats the mood today', 'you said what everyone was thinking', 'ok i see you', 'thats wild, go on', 'noted', 'that tracks honestly'],
  advice: ['say it straight, people respect that', 'take the break, you earned it', 'write it down, then decide', 'talk to them before it becomes a thing', 'pick the option future you wont hate', 'start stupid small'],
  venting: ['thats a lot to carry', 'youre not overreacting, thats foul', 'let it out then we figure it out', 'that would break me too', 'say it all, we got time', 'no fixing, just listening'],
  bragging: ['okay flex then', 'thats actually huge', 'run it back, i wasnt looking', 'chat he actually did it', 'since when, genuinely', 'thats the comeback story'],
  encouragement: ['nervous means you care, annoying but true', 'just the next step, thats it', 'you survived worse than this', 'dont quit on a bad day', 'go do it scared', 'small progress counts'],
  smalltalk: ['nothing much, waiting on drama, you?', 'same old, what you on', 'just here causing minor chaos', 'chillin heavy, you good?', 'existing loudly, you?', 'plotting and snacking, you?'],
  deadChat: ['somebody drop a take, any take', 'who ate today, be honest', 'rate your day out of ten', 'the vc is right there', 'who got lore, we need lore', 'wake up, its giving library in here'],
  welcomeBack: ['back from the dead, respect', 'we were about to send a search party', 'spill the lore, where were you', 'the legend returns, allegedly', 'you been gone a minute', 'catch up quick, what happened'],
  newPerson: ['welcome to the chaos', 'introduce yourself, dont be shy', 'you picked a good chat, probably', 'fresh arrival, hello', 'we dont bite, the bots might', 'say something, anything'],
  roastMean: ['your whole personality is being wrong confidently', 'nobody asked, nobody agreed, nobody surprised', 'you stay fumbling basic stuff', 'your record speaks and it said sit down', 'that argument had no legs and you ran it', 'you lose debates to your own shadow'],
  insultMean: ['your insult was mid and your confidence is overtime', 'chat, bro is beefing with software', 'that was weak, run it back or sit down', 'nobody cares, and im the one youre talking to', 'bold, wrong, but bold', 'you rehearsed that huh, still weak'],
  banterMean: ['{name} your takes expired yesterday', 'bro is wrong in surround sound', 'chat, {name} is fumbling live', 'you stay losing {name}', '{name} argues like the wifi owes him money', 'nobody asked {name}']
})) {
  (EXTRA_BANKS[cat] ??= []).push(...cores);
}

// Seventh wave: fresh specifics for the thinner categories.
for (const [cat, cores] of Object.entries({
  vcReact: ['vc is empty and its your fault', 'join vc, bring snacks', 'who muted themselves and vanished', 'vc tonight or we are cowards', 'the vc echo is crazy rn', 'somebody unmute, im lonely'],
  callback: ['{topic} mention number three today', 'bro has a {topic} quota to hit', 'the {topic} agenda continues', 'you dream about {topic} at this point', '{topic} again, clockwork', 'we get it, {topic}'],
  confusion: ['that made sense in your head huh', 'slow down, start over', 'im lost, catch me up', 'wait, since when', 'explain it like im tired', 'that went over my head'],
  likeReact: ['oh you got taste', 'valid pick', 'thats the correct opinion', 'respect, thats good', 'finally, sense', 'i fw that heavy'],
  dislikeReact: ['yeah that thing is bad', 'fair hate honestly', 'somebody had to say it', 'its mid and you know it', 'valid, carry on hating', 'that aint it at all'],
  insultBrutal: ['shut up, nobody was talking to you', 'that insult embarrassed you more than me', 'bro lost to software, sit with that', 'your opinion is dogshit, next', 'nobody cares, read the room', 'weak as hell, try again'],
  banterBrutal: ['{name} shut up, seriously', 'nobody cares {name}, at all', '{name} that take was dogshit', 'bro is losing to bots again', '{name} sit down', 'chat, {name} is fumbling'],
  capsReact: ['okay loud', 'we hear you, unfortunately', 'breathe first', 'caps lock said its my turn', 'say it normal next time', 'the whole server heard that'],
  longReact: ['thats a lot of words', 'i skimmed and got it', 'paragraph guy is back', 'you typed all that with your chest', 'ok author, we see you', 'tl;dr but i felt it'],
  request: ['on it, give me a sec', 'bet, watch this', 'fine, but you owe me', 'doing it now', 'handled, next', 'say the word and its done'],
  flirtDeflect: ['im software, be serious', 'flattered, still a bot', 'friends, thats the offer', 'chat is watching, behave', 'date a human, i believe in you', 'my heart is a server rack'],
  apologyReply: ['youre good, seriously', 'its nothing', 'forgotten, move on', 'we straight', 'dont stress it', 'all good here'],
  imageReact: ['oh thats clean', 'saving that immediately', 'that pic goes hard', 'ok photographer era', 'wait thats actually fire', 'good capture, genuinely'],
  linkReact: ['better be worth the click', 'oh thats a classic', 'saving for later, trust', 'chat review that', 'the algorithm knows you', 'dropping links like a dj'],
  newPerson: ['yo welcome in', 'new face, hello', 'introduce yourself', 'welcome to the chaos', 'dont be shy, say something', 'new person, welcome'],
  welcomeBack: ['oh look who it is', 'where you been hiding', 'back from the dead', 'thought you forgot us', 'spill, where were you', 'welcome back stranger'],
  smalltalk: ['nothing much, you?', 'same old same old', 'just vibing, wbu', 'chillin, whats the move', 'existing, you good?', 'bored, entertain me'],
  encouragement: ['you got it, go', 'nervous is normal', 'just the next step', 'youve done harder things', 'dont quit today', 'breathe and send it'],
  factQuestion: ['idk, look it up', 'not sure, dont quote me', 'good question, id look it up', 'i wont invent a number', 'chat might know that one, ask them', 'thats above my pay grade'],
  storyReact: ['and then what', 'wait, continue', 'this is getting good', 'dont cliffhanger us', 'names and dates, go', 'im listening, keep going'],
  deadChat: ['hello, anybody', 'its dead in here', 'somebody say anything', 'quiet as hell rn', 'wake up chat', 'talk, im begging'],
  bragging: ['okay flex then', 'wait thats actually big', 'since when, genuinely', 'nah you did that', 'run it back', 'thats huge, congrats'],
  venting: ['im listening, go', 'thats a lot, damn', 'say all of it', 'no advice, just here', 'keep going, im here', 'that would wear anyone down'],
  advice: ['just text them back', 'sleep first, decide after', 'start stupid small', 'ask directly, guessing is worse', 'do the boring option', 'pick one and commit'],
  insultMean: ['that insult needed a rewrite', 'youre mad at a bot, reflect', 'weak, actually weak', 'bold and wrong again', 'nobody asked, still', 'you rehearsed that huh'],
  banterMean: ['{name} not today', 'nobody asked {name}, again', '{name} that take was ass', 'bro is fumbling live', '{name} sit down', 'sure {name}, sure']
})) {
  (EXTRA_BANKS[cat] ??= []).push(...cores);
}
