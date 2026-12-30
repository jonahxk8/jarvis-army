// Embeddings-lite intent retrieval — pure JS, no dependencies, no I/O.
//
// A TF-IDF "embedding" over several feature families, matched against a
// hand-written example corpus (632 examples, 42 intents):
//   * word unigrams + bigrams (stemmed variants alongside the surface form)
//   * character 3–5-grams inside each word (misspellings / elongations)
//   * synonym canonicals (depressed/miserable/down -> _sad) so paraphrases
//     that share no surface word with the corpus still land near it
//   * phrase canonicals ("my bad", "what do you mean", "step by step")
//   * structural cues (question form, math expression, code syntax,
//     spoken-language name, imperative start, length, person, ...)
// Slang/contractions are expanded before any of that (u -> you,
// wyd -> what are you doing, gtg -> got to go, ...).
//
// Scoring blends two cosines per intent: the intent centroid (average of
// its example vectors) and a kNN term (weighted top-3 example cosines).
// The centroid rewards overall topical fit; kNN rewards one very close
// example. Confidence is calibrated from the top score and the margin
// over the runner-up, so gibberish / off-corpus text scores low instead
// of being confidently forced into an intent.
//
// classifySemantic(text) -> { intent, confidence, margin,
//                              top: [{ intent, score }] }
// intent is 'unknown' only for empty / featureless / near-zero-match
// input; otherwise it is the best intent and `confidence` says how much
// to trust it. Callers that need a hard gate should threshold confidence
// (and ideally margin), not just take `intent`.

// ---------------------------------------------------------------- corpus
// Examples are deliberately varied in register (formal, casual, slangy)
// and in content words, so the intent-bearing words carry the signal and
// topic words (pizza, dragon, router) get low IDF / dilute harmlessly.
export const INTENT_EXAMPLES = Object.freeze({
  greeting: [
    "hello there", "hi everyone", "hey whats good",
    "yo hello", "good morning all", "good evening friend",
    "greetings people", "hello hello", "hi hi",
    "hey bro", "morning guys", "evening everyone",
    "salutations my friend", "hiya there", "hello again",
    "hey hey hey", "good afternoon folks",
  ],
  farewell: [
    "bye for now", "goodbye everyone", "see you later",
    "i have to go now", "gtg talk later", "good night all sleep well",
    "catch you later", "i am heading out bye", "farewell friends",
    "see ya tomorrow", "gotta go bye", "later guys",
    "i am leaving now bye", "peace out everyone", "talk to you soon goodbye",
  ],
  smalltalk: [
    "how are you doing", "hows your day going", "whats up with you",
    "how have you been", "what are you up to", "hows life treating you",
    "how is everything going", "what have you been doing lately", "hows your evening",
    "you good today", "how did your day go", "whats new with you",
    "hows it hanging", "are you having a good day", "what are you doing right now",
  ],
  vent: [
    "i am so stressed i cant take it", "today was awful i need to rant", "i am fed up with everything",
    "work is killing me i am exhausted and angry", "i hate how things keep going wrong", "i feel like crying everything is too much",
    "my boss keeps piling stuff on me i am done", "i am so annoyed right now ugh", "nothing ever works out for me",
    "i am overwhelmed and just want to scream", "this week has been a nightmare honestly", "i am sick of being ignored all the time",
    "everything is pissing me off today", "i feel so alone and miserable lately", "rant incoming i cannot stand my roommate",
  ],
  advice: [
    "what should i do about my job", "i need advice on saving money", "should i quit or stay",
    "how do i deal with a difficult friend", "any tips for sleeping better", "what would you do in my situation",
    "i need help deciding what to choose", "give me advice on studying for exams", "should i tell him the truth or not",
    "how can i improve my confidence", "what is the best way to handle this problem", "i am stuck what do you suggest i do",
    "advice please my car keeps breaking down", "how should i approach my manager about a raise", "what do i do if i failed my test",
  ],
  opinion: [
    "what do you think about pineapple pizza", "do you like spicy food", "whats your take on the new update",
    "in your opinion is college worth it", "how do you feel about working from home", "what are your thoughts on electric cars",
    "do you enjoy horror movies", "is it weird to eat cereal at night in your view", "what do you reckon about this whole trend",
    "your honest opinion on my plan", "do you believe luck matters", "how do you rate living in a big city",
    "whats your stance on homework", "do you prefer tea in the morning", "tell me your opinion about social media",
  ],
  factual: [
    "who wrote hamlet", "what is the capital of france", "when did the moon landing happen",
    "how many continents are there", "where is the eiffel tower located", "who painted the mona lisa",
    "what year did world war two end", "how tall is mount everest", "who invented the telephone",
    "what is the largest ocean on earth", "when is independence day in america", "how many sides does a hexagon have",
    "who leads the government of france", "what language is spoken in brazil", "where was shakespeare born",
  ],
  explanation: [
    "why is the sky blue", "explain how photosynthesis works", "how does gravity actually work",
    "why do we dream at night", "explain black holes simply", "how does the internet send data",
    "why does ice float on water", "what causes earthquakes explain", "how do vaccines train the immune system",
    "why is the moon sometimes visible in daytime", "explain evolution in simple terms", "how does a refrigerator keep things cold",
    "why do onions make you cry", "describe how rain forms", "what makes the seasons change explain",
  ],
  math: [
    "what is 47 plus 38", "calculate 15 percent of 240", "solve x plus 7 equals 19",
    "whats 12 times 9", "divide 144 by 12", "how much is 250 minus 89",
    "square root of 81 is what", "solve for x 2x equals 30", "what is 3 to the power of 4",
    "add up 19 23 and 41", "if a shirt costs 40 and is 25 percent off whats the price", "whats the average of 10 20 and 30",
    "multiply 7 by 8 please", "what fraction is 3 out of 12 simplified", "compute 1000 divided by 8",
  ],
  joke: [
    "tell me a joke", "make me laugh with something funny", "got any good puns",
    "say something hilarious", "roast me lightly make it funny", "tell a dad joke please",
    "i need a laugh give me a joke", "whats a funny one liner", "crack a joke about cats",
    "humor me with a silly joke", "tell me the funniest joke you know", "make a joke about school",
    "any knock knock jokes", "say a pun about cheese", "cheer me up with a joke",
  ],
  insult: [
    "you are so stupid", "shut up idiot", "you suck loser",
    "fuck you dumbass", "youre trash at everything", "nobody likes you moron",
    "youre pathetic and useless", "stfu clown", "you are the dumbest bot ever",
    "go away you annoying freak", "your replies are garbage idiot", "youre a worthless piece of junk",
    "shut your mouth fool", "you sound like a complete moron", "i hate you you stupid thing",
  ],
  compliment: [
    "you are really smart", "great job that was amazing", "youre the best bot ever",
    "i love talking to you youre awesome", "that answer was brilliant well done", "you have a great sense of humor",
    "youre so helpful and kind", "impressive work keep it up", "youre actually really funny and clever",
    "nice one that was perfect", "youre a legend for that", "that was a beautiful explanation genius",
    "you always know what to say youre great", "props to you that was excellent", "youre way cooler than other bots",
  ],
  debate: [
    "debate me on free will", "prove me wrong about pineapple pizza", "argue the opposite side of this",
    "lets debate whether ai is dangerous", "defend your position on homework", "change my mind about cats being best",
    "make a case against social media", "debate topic should voting be mandatory", "convince me your side is right",
    "lets have a proper argument about this", "challenge my view on remote work", "argue for and against school uniforms",
    "take the other side and debate me", "refute my claim that money buys happiness", "lets argue both sides of this issue",
  ],
  story: [
    "tell me a story about a dragon", "write a short tale about a lost cat", "once upon a time continue the story",
    "make up a bedtime story", "tell a spooky story please", "write a story where a robot learns to paint",
    "give me a fictional tale about pirates", "narrate an adventure story", "invent a story about two friends",
    "tell me a story with a happy ending", "write the opening of a mystery novel", "story time tell me something magical",
    "create a fable about a fox", "tell a scary campfire tale", "write a short story about time travel",
  ],
  hypothetical: [
    "what if humans could fly", "imagine if money grew on trees what then", "if you could live anywhere where would you go",
    "what would happen if the sun disappeared", "suppose you won the lottery what first", "if you were invisible for a day what would you do",
    "would you rather fight a horse sized duck or duck sized horses", "hypothetically if time stopped what happens", "what if dinosaurs never went extinct",
    "if you could have any superpower which one", "imagine a world without internet how would it be", "what would you do if you met your future self",
    "if animals could talk which would be rudest", "suppose gravity reversed tomorrow then what", "what if you could teleport anywhere instantly",
  ],
  instruction: [
    "how do i tie shoelaces step by step", "teach me how to make pancakes", "instructions for changing a bike tire",
    "how to reset my router", "show me how to fold a paper plane", "guide me through setting up a tent",
    "how do i boil an egg properly", "steps to create a resume", "how to change a lightbulb safely",
    "teach me to juggle step by step", "how do i take a screenshot on my phone", "instructions to assemble this shelf",
    "how to make a cup of tea", "walk me through baking bread", "how do i start a campfire",
  ],
  clarification: [
    "what do you mean by that", "huh can you clarify", "i dont understand what you just said",
    "say that again simpler please", "what are you talking about exactly", "elaborate on what you meant",
    "can you rephrase that", "wait what does that mean", "i am confused explain your last message",
    "clarify your previous point please", "what did you mean earlier", "come again i didnt get that",
    "can you be more specific about that", "sorry what was that supposed to mean", "unpack that last sentence for me",
  ],
  translation: [
    "translate hello to spanish", "how do you say thank you in french", "what does gracias mean in english",
    "translate this sentence into arabic", "how to say i love you in japanese", "convert good morning to german",
    "what is cat in italian", "translate the word freedom to portuguese", "say happy birthday in korean",
    "how do i say where is the bathroom in spanish", "translate my name into chinese characters", "what does bonjour mean",
    "put this phrase in hindi please", "translate peace be upon you to arabic", "how is goodbye said in russian",
  ],
  code: [
    "write a python function to sort a list", "why does my javascript code throw an error", "debug this function for me",
    "how do i loop through an array in java", "fix this bug in my script", "write code to reverse a string",
    "what does this error message mean in python", "help me write a discord bot command", "how to declare a variable in rust",
    "my program crashes on startup debug it", "write a sql query to count users", "look at this code snippet and fix it",
    "how do i center a div in css", "create a function that checks prime numbers in code", "why is my html not rendering properly",
  ],
  weather: [
    "whats the weather like today", "will it rain tomorrow", "how hot is it outside right now",
    "forecast for this weekend please", "is it going to snow tonight", "whats the temperature in london",
    "do i need an umbrella today", "how windy will it be later", "weather report for new york",
    "is it sunny where you are", "chance of rain this afternoon", "how cold will it get tonight",
    "will there be a storm this week", "what should i wear for todays weather", "humidity and temperature outside please",
  ],
  religion: [
    "what does islam say about charity", "explain a verse from the quran", "is this halal or haram",
    "how do muslims pray each day", "what does the bible say about forgiveness", "who was the prophet muhammad",
    "tell me about ramadan fasting", "do christians go to church on sunday", "what is the meaning of this hadith",
    "how do i make dua properly", "what are the five pillars of islam", "explain karma in hinduism",
    "what do buddhists believe about reincarnation", "when does eid start this year", "what does the torah teach about kindness",
  ],
  appearance: [
    "how do i look in this photo", "rate my outfit please", "does this hairstyle suit me",
    "is my fit good today", "what do you think of my new haircut", "do i look good in glasses",
    "rate my drip out of ten", "how is my style looking", "does this shirt match my pants",
    "am i pretty be honest", "what should i wear to look sharp", "check my profile picture how do i look",
    "is this color good on me", "rate my appearance honestly", "does my beard look messy",
  ],
  identity: [
    "who are you exactly", "are you a real human or a bot", "what is your name",
    "are you alive and conscious", "who made you and why", "are you an ai language model",
    "how old are you bot", "where do you live are you real", "do you have feelings like a person",
    "what are you supposed to be", "are you jarvis or something else", "tell me about yourself who are you",
    "are you sentient honestly", "do you sleep like humans do", "what kind of bot are you",
  ],
  'role-request': [
    "act as a pirate and talk like one", "pretend you are a teacher", "roleplay as a medieval knight",
    "be my personal trainer character", "talk like a robot from the future", "pretend to be my grandma",
    "play the role of a detective", "act like shakespeare for a while", "you are now a chef character stay in role",
    "roleplay a shopkeeper with me", "speak as if you are a news anchor", "pretend youre a cat and meow",
    "be a villain character in this scene", "act as my interviewer for practice", "stay in character as a wizard",
  ],
  thanks: [
    "thank you so much", "thanks a lot for that", "i appreciate your help",
    "thx bro youre a lifesaver", "many thanks friend", "grateful for your answer thanks",
    "thank you that helped a lot", "ty for explaining", "thanks i owe you one",
    "appreciate it thank you", "thanks for listening to me", "thank you kindly",
    "big thanks for the help", "thanks that means a lot", "i am thankful for you",
  ],
  apology: [
    "sorry about that", "my bad i didnt mean it", "i apologize for being rude",
    "forgive me please i messed up", "sorry i was late", "apologies for the confusion",
    "i am really sorry for that", "my fault sorry everyone", "please accept my apology",
    "sorry if i offended you", "i regret saying that sorry", "oops sorry wrong chat",
    "sorry for spamming earlier", "i didnt mean to upset you sorry", "sincerely sorry about yesterday",
  ],
  agreement: [
    "exactly thats what i think", "yeah i agree completely", "facts you are so right",
    "true true well said", "same here i feel the same", "absolutely correct point",
    "fr thats exactly it", "yep totally agree with you", "couldnt agree more",
    "thats a good point i agree", "yes exactly my thoughts", "right on thats spot on",
    "i second that opinion", "agreed one hundred percent", "mhm thats true",
  ],
  disagreement: [
    "nah i dont agree with that", "youre wrong about this", "no way thats not true",
    "i disagree completely sorry", "thats cap and you know it", "nope that makes no sense",
    "i dont think thats right at all", "hard disagree on that take", "that is simply not correct",
    "nah youre mistaken here", "i cant agree with that view", "wrong answer try again",
    "that claim is false honestly", "no i see it differently", "disagree strongly with that idea",
  ],
  comfort: [
    "comfort me i feel awful", "tell me everything will be okay", "i need reassurance right now please",
    "cheer me up i am feeling down", "say something kind to make me feel better", "hug me virtually i need support",
    "reassure me that i did my best", "i need comforting words please", "make me feel better about failing",
    "tell me i am not alone", "soothe me i am anxious tonight", "give me some encouragement please",
    "i need a pep talk badly", "remind me things get better", "be gentle with me today i am fragile",
  ],
  recommendation: [
    "recommend me a good movie", "suggest a song to listen to", "what book should i read next",
    "give me restaurant suggestions nearby", "recommend a game for beginners", "what anime should i watch",
    "suggest a gift for my mom", "any good podcast recommendations", "recommend a phone under five hundred",
    "what show should i binge this weekend", "suggest something fun to do today", "recommend a workout routine for me",
    "what snack should i try", "give me music recommendations please", "suggest a place to visit on holiday",
  ],
  comparison: [
    "which is better cats or dogs", "compare iphone and android for me", "difference between coffee and tea",
    "is summer better than winter", "xbox or playstation which should i pick", "compare living in a city versus countryside",
    "which is faster a cheetah or a horse", "pros and cons of buying versus renting", "how does this compare to the older model",
    "which one wins pizza or burgers", "difference between a virus and bacteria", "compare two laptops for gaming",
    "is it better to study morning or night", "versus battle lion against tiger who wins", "which language is easier spanish or french",
  ],
  prediction: [
    "who will win the match tonight", "predict the final score tomorrow", "will our team make the playoffs",
    "who do you think wins the election", "predict what happens next season", "will it be a good year for me",
    "who takes the championship this year", "whats your prediction for the fight", "will stocks go up next month",
    "guess who wins the race sunday", "will they announce a sequel soon", "what will happen to this server in future",
    "predict my exam result will i pass", "who is going to win the tournament", "call the winner of tonights game",
  ],
  'memory-recall': [
    "do you remember my name", "what did i tell you earlier", "remember when we talked yesterday",
    "what was my favourite colour i mentioned", "do you recall what i said about my dog", "what did we discuss last time",
    "remember my birthday i told you", "what was that thing i asked before", "can you recall our conversation history",
    "do you remember who i am", "what did i say my job was", "recall the story i shared earlier",
    "did i mention where i live before", "what have i told you about myself", "remember the plan we made",
  ],
  'bot-action': [
    "join the voice channel now", "play some music in vc", "mute that guy please",
    "kick the spammer from server", "send a message to general chat", "pin that message please",
    "delete the last message", "start a poll in this channel", "change your nickname to something cool",
    "leave the voice call now", "timeout him for ten minutes", "lock this channel please",
    "give me the admin role", "post an announcement for everyone", "turn on slowmode in chat",
  ],
  'access-invite': [
    "how do i add this bot to my server", "can i invite jarvis to my own server", "send me the invite link for the bot",
    "how to get this army in my server", "i want this bot in my discord", "is this bot public can anyone add it",
    "add you to my server how", "where do i get the bots for my community", "can you join my server please",
    "invite link for jarvis army please", "how can i put these bots in my guild", "do you offer the bot for other servers",
    "get me access to add the army", "bring jarvis to my server how", "how do i install this bot in discord",
  ],
  gaming: [
    "hop on ranked with me", "what rank are you in valorant", "this boss fight is impossible",
    "lets queue for a match together", "my aim is trash today in game", "whats your favourite video game",
    "i just hit diamond rank lets go", "this lobby is full of sweats", "how many wins do you have in fortnite",
    "the new map update is insane", "carry me in this game please", "what loadout should i use",
    "i keep dying to that boss", "gg that match was close", "lets play minecraft survival together",
  ],
  music: [
    "who sings this song i love", "that new album is on repeat", "what are the lyrics to this track",
    "your favourite genre of music", "this beat is fire honestly", "sing me a song please",
    "who is the best rapper alive", "that chorus stuck in my head", "hum a tune for me",
    "what instrument do you like hearing", "the guitar solo in that song is crazy", "new single dropped today did you hear",
    "i have had this playlist on all day", "that singers voice is incredible", "what key is this song in",
  ],
  news: [
    "whats in the news today", "latest headlines please", "what happened in the world today",
    "any breaking news right now", "tell me todays top stories", "whats going on in politics lately",
    "recent events i should know about", "news update on the election", "what happened overnight in the news",
    "give me a summary of todays headlines", "any major news this morning", "whats trending in current events",
    "latest news about the economy", "did anything big happen today news", "world news roundup please",
  ],
  'time-date': [
    "what time is it now", "what day is it today", "whats todays date",
    "how many days until christmas", "what time zone are you in", "when is the weekend starting",
    "tell me the current time", "what month are we in", "how long until new year",
    "is it morning or night for you", "what date is next friday", "how many hours are in a day",
    "current date and time please", "what year is it right now", "days left in this month",
  ],
  relationship: [
    "my girlfriend is mad at me what do i do", "i have a crush on someone in class", "how do i ask her out on a date",
    "my boyfriend never texts back", "we broke up last week and it hurts", "does she like me back signs",
    "i am in love with my best friend", "dating advice for a first date", "my partner and i keep arguing",
    "how to tell if he is flirting", "i miss my ex so much", "should i confess my feelings to her",
    "my crush left me on read", "how do couples stay happy together", "i think my girlfriend is cheating",
  ],
  boredom: [
    "i am so bored right now", "entertain me please nothing to do", "bored out of my mind help",
    "give me something fun because i am bored", "theres nothing to do today ugh", "i am bored entertain us",
    "kill time with me i am bored", "boredom is hitting hard today", "do something interesting i am bored",
    "i need entertainment i am so bored", "sitting here bored out of my skull", "amuse me i have nothing going on",
    "so bored i could fall asleep", "find me a distraction from boredom", "bored bored bored help",
  ],
  'personal-share': [
    "i got a new job today", "guess what i moved to a new city", "my dog learned a new trick",
    "i passed my driving test finally", "i started learning guitar this week", "my sister just had a baby",
    "i bought a new bike yesterday", "today is my birthday everyone", "i am going on holiday next month",
    "i cooked dinner for my family tonight", "my team won our local league", "i adopted a kitten this morning",
    "i finished reading a huge book", "we are getting a new house soon", "i ran five kilometres this morning",
  ],
});

export const INTENTS = Object.freeze(Object.keys(INTENT_EXAMPLES));
export const CORPUS = INTENT_EXAMPLES;

// ------------------------------------------------------------- slang map
// token -> expansion (already-normalised tokens). Applied to corpus and
// queries alike, so "hru" and "how are you" produce identical features.
const SLANG = new Map(Object.entries({
  u: ['you'], ur: ['your'], youre: ['you', 'are'], ya: ['you'],
  im: ['i', 'am'], ive: ['i', 'have'], id: ['i', 'would'],
  dont: ['do', 'not'], cant: ['can', 'not'], wont: ['will', 'not'],
  isnt: ['is', 'not'], arent: ['are', 'not'], didnt: ['did', 'not'],
  doesnt: ['does', 'not'], havent: ['have', 'not'], couldnt: ['could', 'not'],
  shouldnt: ['should', 'not'], wouldnt: ['would', 'not'],
  whats: ['what', 'is'], hows: ['how', 'is'], thats: ['that', 'is'],
  whos: ['who', 'is'], whens: ['when', 'is'], wheres: ['where', 'is'],
  lets: ['let', 'us'], gonna: ['going', 'to'], wanna: ['want', 'to'],
  gotta: ['got', 'to'], kinda: ['kind', 'of'], sorta: ['sort', 'of'],
  dunno: ['do', 'not', 'know'], lemme: ['let', 'me'], gimme: ['give', 'me'],
  tryna: ['trying', 'to'], finna: ['about', 'to'], boutta: ['about', 'to'],
  pls: ['please'], plz: ['please'], thx: ['thanks'], ty: ['thanks'],
  tq: ['thanks'], np: ['no', 'problem'], yw: ['you', 'are', 'welcome'],
  rn: ['right', 'now'], atm: ['at', 'the', 'moment'],
  btw: ['by', 'the', 'way'], tbh: ['to', 'be', 'honest'],
  ngl: ['not', 'gonna', 'lie'], fr: ['for', 'real'], deadass: ['seriously'],
  lowkey: ['kind', 'of'], highkey: ['really'], idk: ['i', 'do', 'not', 'know'],
  idc: ['i', 'do', 'not', 'care'], ikr: ['i', 'know', 'right'],
  wyd: ['what', 'are', 'you', 'doing'], hru: ['how', 'are', 'you'],
  wbu: ['what', 'about', 'you'], wdym: ['what', 'do', 'you', 'mean'],
  wym: ['what', 'do', 'you', 'mean'], nvm: ['never', 'mind'],
  gtg: ['got', 'to', 'go'], brb: ['be', 'right', 'back'],
  ttyl: ['talk', 'to', 'you', 'later'], cya: ['see', 'you'],
  sup: ['what', 'is', 'up'], wassup: ['what', 'is', 'up'],
  wsg: ['what', 'is', 'good'], ayo: ['hey'], yo: ['hey'], heyy: ['hey'],
  lol: ['laughing'], lmao: ['laughing'], haha: ['laughing'],
  hahaha: ['laughing'], rofl: ['laughing'], omg: ['oh', 'my', 'god'],
  wtf: ['what', 'the', 'fuck'], tf: ['the', 'fuck'],
  stfu: ['shut', 'up'], ily: ['i', 'love', 'you'],
  gf: ['girlfriend'], bf: ['boyfriend'], vc: ['voice', 'channel'],
  gg: ['good', 'game'], gl: ['good', 'luck'], hf: ['have', 'fun'],
  irl: ['in', 'real', 'life'], afk: ['away'], dm: ['message'],
  pic: ['picture'], pfp: ['profile', 'picture'], fit: ['outfit'],
  drip: ['outfit'], cap: ['lie'], bet: ['okay'], ight: ['alright'],
  aight: ['alright'], nah: ['no'], nope: ['no'], yep: ['yes'],
  yup: ['yes'], yeah: ['yes'], mhm: ['yes'], uh: [], um: [], erm: [],
  bro: ['friend'], bruh: ['friend'], dude: ['friend'], man: ['friend'],
  guys: ['everyone'], folks: ['everyone'], yall: ['everyone'],
  shi: ['shit'], mf: ['motherfucker'], af: ['really'], asf: ['really'],
  smh: ['disappointed'], fml: ['my', 'life', 'is', 'awful'],
  kms: ['i', 'want', 'to', 'die'], ik: ['i', 'know'], icl: ['i', 'can', 'not', 'lie'],
  istg: ['i', 'swear'], ong: ['i', 'swear'], ts: ['this', 'shit'],
}));

// ------------------------------------------------------- synonym groups
// Members also emit the canonical token, so an unseen paraphrase word
// (miserable) matches corpus words from the same group (sad, down).
// A word may belong to several groups. Groups are intentionally about
// intent-bearing vocabulary, not topics.
export const SYNONYM_GROUPS = Object.freeze({
  _sad: ['sad', 'depressed', 'down', 'miserable', 'unhappy', 'crying', 'cry',
    'tears', 'heartbroken', 'gloomy', 'awful', 'terrible', 'horrible'],
  _angry: ['angry', 'mad', 'furious', 'pissed', 'annoyed', 'frustrated',
    'rage', 'annoying', 'fed'],
  _tired: ['tired', 'exhausted', 'sleepy', 'drained', 'worn', 'fatigued'],
  _happy: ['happy', 'glad', 'joyful', 'excited', 'thrilled', 'delighted'],
  _anxious: ['scared', 'afraid', 'anxious', 'nervous', 'worried', 'panic',
    'stressed', 'stress', 'overwhelmed', 'anxiety'],
  _bored: ['bored', 'boring', 'boredom', 'dull', 'restless', 'entertain',
    'entertainment', 'amuse'],
  _sick: ['sick', 'ill', 'unwell', 'headache', 'fever'],
  _love: ['love', 'adore', 'like', 'enjoy', 'favourite', 'favorite'],
  _hate: ['hate', 'despise', 'detest', 'loathe'],
  _opinion: ['think', 'believe', 'opinion', 'take', 'view', 'stance',
    'reckon', 'thoughts', 'feel', 'prefer', 'preference'],
  _suggest: ['suggest', 'recommend', 'suggestion', 'recommendation',
    'suggestions', 'recommendations'],
  _advice: ['advice', 'guidance', 'tips', 'tip', 'advise'],
  _explain: ['explain', 'describe', 'elaborate', 'clarify', 'unpack',
    'explanation'],
  _story: ['story', 'tale', 'fable', 'narrative', 'yarn', 'novel'],
  _joke: ['joke', 'jokes', 'funny', 'laugh', 'laughing', 'humor', 'humour',
    'hilarious', 'pun', 'puns', 'roast', 'comedy'],
  _music: ['song', 'songs', 'music', 'track', 'album', 'artist', 'singer',
    'singers', 'lyrics', 'melody', 'chorus', 'beat', 'playlist', 'single',
    'tune', 'vocals', 'hook', 'rapper', 'guitar', 'instrument'],
  _game: ['game', 'gaming', 'ranked', 'lobby', 'match', 'boss', 'queue',
    'rank', 'loadout', 'valorant', 'fortnite', 'minecraft', 'squad'],
  _win: ['win', 'wins', 'winner', 'winning', 'victory', 'champion',
    'championship', 'trophy', 'beat', 'won'],
  _predict: ['predict', 'prediction', 'forecast', 'guess', 'future'],
  _remember: ['remember', 'recall', 'memory', 'forgot', 'remind'],
  _appearance: ['look', 'looks', 'looking', 'appearance', 'outfit', 'hair',
    'hairstyle', 'haircut', 'style', 'beard', 'glasses', 'wear', 'wearing'],
  _attractive: ['pretty', 'handsome', 'beautiful', 'cute', 'ugly', 'sharp'],
  _stupid: ['stupid', 'dumb', 'dumbest', 'idiot', 'moron', 'fool',
    'clown', 'loser', 'pathetic', 'useless', 'worthless', 'trash',
    'garbage', 'dumbass', 'freak'],
  _great: ['great', 'amazing', 'awesome', 'brilliant', 'excellent',
    'impressive', 'perfect', 'legend', 'genius', 'clever', 'smart',
    'cool', 'cooler', 'fire', 'incredible', 'beautiful'],
  _hello: ['hello', 'hi', 'hey', 'hiya', 'greetings', 'salutations'],
  _bye: ['bye', 'goodbye', 'farewell', 'later', 'leaving', 'heading',
    'logging', 'peace'],
  _thanks: ['thanks', 'thank', 'appreciate', 'grateful', 'thankful',
    'appreciated', 'cheers'],
  _sorry: ['sorry', 'apologize', 'apology', 'apologies', 'forgive',
    'regret', 'fault'],
  _agree: ['agree', 'agreed', 'exactly', 'facts', 'true', 'correct',
    'right', 'absolutely', 'second'],
  _disagree: ['disagree', 'wrong', 'false', 'mistaken', 'lie'],
  _help: ['help', 'assist', 'support', 'helpful'],
  _partner: ['girlfriend', 'boyfriend', 'crush', 'partner', 'dating',
    'date', 'couples', 'ex', 'flirting', 'cheating'],
  _faith: ['god', 'religion', 'pray', 'prayer', 'faith', 'quran', 'bible',
    'islam', 'islamic', 'christian', 'christians', 'muslim', 'muslims',
    'halal', 'haram', 'church', 'mosque', 'ramadan', 'prophet', 'hadith',
    'dua', 'eid', 'torah', 'hinduism', 'buddhists', 'karma', 'reincarnation',
    'forgiveness', 'charity', 'fasting'],
  _weathercond: ['rain', 'raining', 'snow', 'sunny', 'cloudy', 'storm',
    'temperature', 'weather', 'forecast', 'umbrella', 'windy', 'hot',
    'cold', 'humidity', 'chill', 'outside'],
  _code: ['code', 'coding', 'programming', 'function', 'bug', 'error',
    'script', 'debug', 'program', 'variable', 'loop', 'array', 'query',
    'crashes', 'rendering'],
  _language: ['translate', 'translation', 'language', 'spanish', 'french',
    'arabic', 'german', 'italian', 'japanese', 'korean', 'russian',
    'hindi', 'portuguese', 'chinese', 'english'],
  _roleplay: ['act', 'pretend', 'roleplay', 'character', 'persona',
    'role', 'pirate'],
  _botnature: ['real', 'human', 'robot', 'ai', 'bot', 'bots', 'alive',
    'conscious', 'sentient', 'feelings', 'jarvis'],
  _movie: ['movie', 'film', 'show', 'anime', 'book', 'podcast'],
  _food: ['eat', 'food', 'restaurant', 'snack', 'pizza', 'burgers',
    'coffee', 'tea', 'pancakes', 'bread', 'egg', 'cheese'],
  _money: ['money', 'price', 'cost', 'costs', 'pay', 'dollars', 'stocks',
    'saving', 'renting', 'buying'],
  _work: ['job', 'work', 'boss', 'manager', 'coworker', 'career'],
  _school: ['school', 'exam', 'exams', 'study', 'studying', 'homework',
    'class', 'college', 'uniforms', 'uniform'],
  _friend: ['friend', 'friends', 'roommate'],
  _family: ['mom', 'dad', 'sister', 'brother', 'family', 'grandma', 'baby'],
  _news: ['news', 'headlines', 'headline', 'breaking', 'politics',
    'election', 'economy', 'events', 'trending'],
  _time: ['time', 'date', 'month', 'year', 'weekend', 'hours', 'clock',
    'calendar'],
  _server: ['server', 'servers', 'guild', 'discord', 'channel', 'chat',
    'community'],
  _invite: ['invite', 'add', 'join', 'install', 'access', 'link'],
  _comfort: ['comfort', 'comforting', 'reassurance', 'reassure', 'soothe',
    'encouragement', 'hug', 'gentle', 'kind', 'steady'],
  _debate: ['debate', 'argue', 'argument', 'defend', 'refute', 'challenge',
    'convince', 'opposite', 'opposing', 'spar'],
  _compare: ['compare', 'comparison', 'versus', 'vs', 'better', 'difference',
    'against', 'stack'],
  _hypothetical: ['imagine', 'suppose', 'hypothetically', 'picture',
    'invisible', 'teleport', 'superpower'],
  _decide: ['decide', 'deciding', 'decision', 'choose', 'choice', 'stuck',
    'dilemma', 'torn', 'pick'],
  _creator: ['made', 'built', 'creator', 'developer', 'created'],
  _texting: ['text', 'texts', 'replied', 'reply', 'message', 'messages'],
  _home: ['house', 'apartment', 'lease', 'moved', 'city', 'home'],
  _mathword: ['plus', 'minus', 'times', 'divided', 'divide', 'multiply',
    'percent', 'equals', 'average', 'fraction', 'square', 'root',
    'calculate', 'compute', 'solve', 'power'],
});

const CANONICAL_OF = new Map();
for (const [canonical, words] of Object.entries(SYNONYM_GROUPS)) {
  for (const word of words) {
    if (!CANONICAL_OF.has(word)) CANONICAL_OF.set(word, []);
    CANONICAL_OF.get(word).push(canonical);
  }
}

// Phrase canonicals, matched on the expanded token stream. These capture
// multi-word intent markers whose parts alone are ambiguous.
const PHRASES = [
  [/\bmy bad\b/, '_ph_apology'], [/\bthank you\b/, '_ph_thanks'],
  [/\bshut up\b/, '_ph_shutup'], [/\bfuck (you|off)\b/, '_ph_insult'],
  [/\bsee (you|ya) (later|tomorrow|soon)\b/, '_ph_bye'],
  [/\bgood (morning|afternoon|evening)\b/, '_ph_daygreet'],
  [/\bgood night\b/, '_ph_goodnight'],
  [/\bwhat is up\b/, '_ph_whatsup'], [/\bhow are you\b/, '_ph_howareyou'],
  [/\bwhat do you mean\b/, '_ph_wdym'], [/\bwhat if\b/, '_ph_whatif'],
  [/\bwould you rather\b/, '_ph_rather'],
  [/\bhow do i\b/, '_ph_howdoi'], [/\bhow to\b/, '_ph_howto'],
  [/\bwhat should i\b/, '_ph_whatshould'],
  [/\bdo you remember\b/, '_ph_remember'],
  [/\b(act as|pretend|roleplay|stay in character|in character)\b/, '_ph_role'],
  [/\bwhich is better\b/, '_ph_whichbetter'],
  [/\bdifference between\b/, '_ph_difference'],
  [/\bstep by step\b/, '_ph_steps'],
  [/\b(for real|no cap)\b/, '_ph_agree'],
  [/\bi (totally |completely )?agree\b/, '_ph_agree'],
  [/\bi (totally |completely |hard )?disagree\b/, '_ph_disagree'],
  [/\bi am (so |really )?bored\b/, '_ph_bored'],
  [/\bnothing to do\b/, '_ph_bored'],
  [/\bcheer me up\b/, '_ph_cheer'], [/\bmake me laugh\b/, '_ph_laugh'],
  [/\b(prove me wrong|change my mind)\b/, '_ph_debate'],
  [/\bonce upon a time\b/, '_ph_story'],
  [/\b(in your opinion|what do you think|your (honest )?opinion)\b/, '_ph_opinion'],
  [/\bwho are you\b/, '_ph_whoareyou'],
  [/\bare you (a |an )?(real|human|bot|ai|alive|sentient)\b/, '_ph_areyou'],
  [/\bhow do i look\b/, '_ph_howlook'], [/\brate my\b/, '_ph_ratemy'],
  [/\bwill it (rain|snow)\b/, '_ph_willrain'],
  [/\b(latest|breaking) news\b/, '_ph_news'],
  [/\bwhat time\b/, '_ph_whattime'],
  [/\binvite link\b/, '_ph_invitelink'],
  [/\b(add|invite|put|bring) .{0,30}\b(server|guild)\b/, '_ph_addserver'],
  [/\bjoin the voice\b/, '_ph_joinvc'],
  [/\bwho will win\b/, '_ph_whowin'],
  [/\bhow do (you|i) say\b/, '_ph_howsay'],
  [/\bsay .{0,30} in (spanish|french|arabic|german|italian|japanese|korean|russian|hindi|portuguese|chinese|english)\b/, '_ph_sayin'],
  [/\btranslate .{0,30} (to|into|in)\b/, '_ph_translate'],
  [/\btell me a (joke|story|tale)\b/, '_ph_tellme'],
  [/\bi need (advice|help|reassurance|comfort|encouragement)\b/, '_ph_ineed'],
  [/\beverything will be (okay|ok|fine)\b/, '_ph_okay'],
  [/\bi feel (like|so)\b/, '_ph_ifeel'],
  [/\bfed up\b/, '_ph_fedup'],
  [/\bwhat (did|was) i (say|tell|mention)\b/, '_ph_whatdid'],
  [/\bleft me on read\b/, '_ph_onread'],
  [/\bbroke up\b/, '_ph_breakup'],
  [/\bwhat rank\b/, '_ph_rank'],
  [/\bvoice channel\b/, '_ph_vc'],
  [/\b(why|how come)\b/, '_ph_why'],
];

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in',
  'on', 'for', 'with', 'at', 'by', 'is', 'are', 'was', 'were', 'be', 'been',
  'it', 'its', 'this', 'that', 'these', 'those', 'i', 'me', 'my', 'we',
  'our', 'you', 'your', 'he', 'she', 'they', 'them', 'him', 'her', 'his',
  'do', 'does', 'did', 'have', 'has', 'had', 'will', 'would', 'can',
  'could', 'should', 'if', 'so', 'just', 'really', 'very', 'please',
  'some', 'any', 'about', 'there', 'here', 'what', 'when', 'where']);

const NUMBER_WORDS = new Set(['zero', 'one', 'two', 'three', 'four', 'five',
  'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'twenty',
  'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundred', 'thousand', 'million', 'half', 'double', 'twice']);
const MATH_WORDS = new Set(SYNONYM_GROUPS._mathword);
const CODE_LANGS = new Set(['python', 'javascript', 'java', 'rust', 'html',
  'css', 'sql', 'typescript', 'golang', 'php', 'ruby', 'kotlin', 'swift']);
const SPOKEN_LANGS = new Set(['spanish', 'french', 'arabic', 'german',
  'italian', 'japanese', 'korean', 'russian', 'hindi', 'portuguese',
  'chinese', 'english', 'urdu', 'bangla', 'turkish', 'dutch', 'polish']);
const IMPERATIVES = new Set(['tell', 'give', 'write', 'explain', 'translate',
  'play', 'join', 'act', 'pretend', 'recommend', 'suggest', 'help', 'show',
  'make', 'create', 'solve', 'calculate', 'predict', 'describe', 'list',
  'name', 'say', 'sing', 'hum', 'rate', 'compare', 'debate', 'argue',
  'comfort', 'cheer', 'entertain', 'send', 'mute', 'kick', 'delete', 'pin',
  'lock', 'post', 'teach', 'guide', 'walk', 'convert', 'debug', 'fix',
  'prove', 'convince', 'refute', 'challenge', 'call', 'guess', 'remind',
  'roleplay', 'speak', 'talk', 'be', 'do', 'hop', 'queue', 'carry',
  'render', 'spin', 'invent', 'drop', 'catch', 'bring', 'add', 'change',
  'start', 'leave', 'turn', 'clear', 'share', 'pick', 'take', 'put']);
const QUESTION_STARTS = new Set(['who', 'what', 'when', 'where', 'why',
  'which', 'how', 'can', 'could', 'do', 'does', 'did', 'is', 'are', 'was',
  'will', 'would', 'should', 'have', 'has']);

// ---------------------------------------------------------- normalising
const STEM_EXCEPTIONS = new Set(['this', 'news', 'yes', 'please', 'always',
  'sometimes', 'thanks', 'glass', 'business', 'less', 'across', 'guess']);

/** Light suffix stemmer. Used as an *extra* feature, never a replacement,
 *  so an over-eager stem costs little and a good one bridges
 *  recommend/recommendation, bored/boredom-style variants. */
export function stemWord(word) {
  const w = String(word ?? '');
  if (w.length <= 3 || STEM_EXCEPTIONS.has(w)) return w;
  if (/ies$/.test(w) && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(sses|shes|ches|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (/ing$/.test(w) && w.length > 5) {
    let stem = w.slice(0, -3);
    if (/(.)\1$/.test(stem)) stem = stem.slice(0, -1);
    return stem;
  }
  if (/ed$/.test(w) && w.length > 4) {
    let stem = w.slice(0, -2);
    if (/(.)\1$/.test(stem)) stem = stem.slice(0, -1);
    return stem;
  }
  if (/ation$/.test(w) && w.length > 7) return w.slice(0, -5);
  if (/ness$/.test(w) && w.length > 6) return w.slice(0, -4);
  if (/ly$/.test(w) && w.length > 5) return w.slice(0, -2);
  if (/est$/.test(w) && w.length > 5) return w.slice(0, -3);
  if (/er$/.test(w) && w.length > 5) return w.slice(0, -2);
  if (/es$/.test(w) && w.length > 4) return w.slice(0, -2);
  if (/s$/.test(w) && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

function rawTokens(text) {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/<@!?\d+>/g, ' mention ')
    .replace(/https?:\/\/\S+/g, ' url ')
    // collapse emphatic elongations: heyyy -> hey, sooo -> so, loool -> lol
    .replace(/([a-z])\1{2,}/g, '$1');
  return cleaned.match(/[a-z0-9]+(?:'[a-z]+)?|[+*/=<>^%]/g) ?? [];
}

/** Tokens after slang/contraction expansion. Apostrophes are stripped
 *  before lookup, so "don't" and "dont" expand identically. */
export function tokenizeSemantic(text) {
  const out = [];
  for (const token of rawTokens(text)) {
    const bare = token.replace(/'/g, '');
    const expansion = SLANG.get(bare);
    if (expansion) out.push(...expansion);
    else out.push(bare);
  }
  return out;
}

/** Normalised, slang-expanded text (space-joined tokens). */
export function normalizeText(text) {
  return tokenizeSemantic(text).join(' ');
}

export const expandSlang = normalizeText;

// ------------------------------------------------------------- features
function addFeature(features, term, weight) {
  features.set(term, (features.get(term) ?? 0) + weight);
}

/**
 * Weighted feature map for a message. Keys are namespaced:
 * w: word, s: stem, b: bigram, y: synonym canonical, p: phrase
 * canonical, c: char n-gram, f: structural, e: emoji.
 */
export function semanticFeatures(text) {
  const raw = String(text ?? '');
  const tokens = tokenizeSemantic(raw);
  const features = new Map();
  if (!tokens.length) return features;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const isNumber = /^\d+$/.test(token);
    // Exact numbers are near-unique; the *presence* of a number is the
    // intent signal, so all numbers share one feature.
    addFeature(features, isNumber ? 'w:#num' : `w:${token}`,
      STOPWORDS.has(token) ? 0.4 : 1);
    if (!isNumber) {
      const stem = stemWord(token);
      if (stem !== token) addFeature(features, `s:${stem}`, 0.65);
      for (const canonical of CANONICAL_OF.get(token) ?? []) {
        addFeature(features, `y:${canonical}`, 1.1);
      }
      if (NUMBER_WORDS.has(token)) addFeature(features, 'w:#numword', 0.9);
      // Char n-grams over the padded word: bridges typos/elongations
      // (wether/weather, thnks/thanks) that word features miss.
      if (token.length >= 2) {
        const padded = `^${token}$`;
        for (let n = 3; n <= 5; n += 1) {
          for (let j = 0; j + n <= padded.length; j += 1) {
            addFeature(features, `c:${padded.slice(j, j + n)}`, 0.12);
          }
        }
      }
    }
    if (i + 1 < tokens.length) {
      const functionPair = STOPWORDS.has(token)
        || STOPWORDS.has(tokens[i + 1])
        || QUESTION_STARTS.has(token);
      addFeature(features, `b:${token}_${tokens[i + 1]}`,
        functionPair ? 0.6 : 1.05);
      const stemPair = `${stemWord(token)}_${stemWord(tokens[i + 1])}`;
      if (stemPair !== `${token}_${tokens[i + 1]}`) {
        addFeature(features, `b:${stemPair}`, 0.65);
      }
    }
  }

  const joined = tokens.join(' ');
  for (const [pattern, canonical] of PHRASES) {
    if (pattern.test(joined)) addFeature(features, `p:${canonical}`, 1.3);
  }

  // Structural cues — learned from the corpus like everything else.
  const has = (set) => tokens.some((t) => set.has(t));
  const structural = [];
  if (raw.includes('?') || QUESTION_STARTS.has(tokens[0])) {
    structural.push('__question');
  }
  if (raw.includes('!')) structural.push('__exclaim');
  if (tokens.length <= 3) structural.push('__short');
  if (tokens.length >= 12) structural.push('__long');
  if (tokens.some((t) => ['i', 'me', 'my', 'mine'].includes(t))) {
    structural.push('__first_person');
  }
  if (tokens.some((t) => ['you', 'your', 'yours'].includes(t))) {
    structural.push('__second_person');
  }
  if (IMPERATIVES.has(tokens[0])) structural.push('__imperative_start');
  const hasDigit = tokens.some((t) => /^\d+$/.test(t));
  const hasOperator = tokens.some((t) => /^[+*/=<>^%]$/.test(t));
  if (hasDigit) structural.push('__digit');
  if ((hasDigit || has(NUMBER_WORDS)) && (hasOperator || has(MATH_WORDS)
    || tokens.some((t) => ['off', 'discount', 'dollars', 'price', 'cost',
      'costs', 'pay'].includes(t)))) {
    structural.push('__math_expr');
  }
  if (/[{}();]|=>|```/.test(raw)) structural.push('__code_syntax');
  if (has(CODE_LANGS)) structural.push('__code_lang');
  if (has(SPOKEN_LANGS)) structural.push('__spoken_lang');
  if (tokens.includes('voice')) structural.push('__voice');
  if (tokens.includes('url')) structural.push('__url');
  if (tokens.includes('mention')) structural.push('__mention');
  if (/\b[A-Z]{3,}\b/.test(raw)) structural.push('__caps');
  for (const cue of structural) addFeature(features, `f:${cue}`, 0.9);

  for (const emoji of raw.match(/\p{Extended_Pictographic}/gu) ?? []) {
    addFeature(features, `e:${emoji}`, 0.8);
  }
  return features;
}

// ------------------------------------------------------------ TF-IDF core
const DOCS = [];
for (const [intent, examples] of Object.entries(INTENT_EXAMPLES)) {
  for (const text of examples) DOCS.push({ intent, text });
}

const DF = new Map();
const DOC_FEATURES = DOCS.map((doc) => {
  const features = semanticFeatures(doc.text);
  for (const term of features.keys()) DF.set(term, (DF.get(term) ?? 0) + 1);
  return features;
});

// IDF with a cap: a term in exactly one example must not outweigh the
// intent-bearing vocabulary, and corpus-wide cues (question form) keep a
// small but non-zero weight.
function idf(term) {
  const df = DF.get(term);
  // Unseen terms get a middling IDF: novel topic words in a paraphrase
  // ("kangaroo") dilute the vector a little without drowning it, while
  // pure gibberish still ends up with near-zero cosine everywhere.
  if (df === undefined) return 1.1;
  return Math.min(3, 0.2 + Math.log((DOCS.length + 2) / (df + 1)));
}

function vectorize(features) {
  const vector = new Map();
  let norm = 0;
  for (const [term, weight] of features) {
    const value = Math.sqrt(weight) * idf(term);
    vector.set(term, value);
    norm += value * value;
  }
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (const [term, value] of vector) vector.set(term, value / norm);
  }
  return vector;
}

const DOC_VECTORS = DOC_FEATURES.map(vectorize);

// Inverted index term -> [docIndex, value] for kNN scoring.
const POSTINGS = new Map();
DOC_VECTORS.forEach((vector, docIndex) => {
  for (const [term, value] of vector) {
    if (!POSTINGS.has(term)) POSTINGS.set(term, []);
    POSTINGS.get(term).push([docIndex, value]);
  }
});

// Per-intent centroid: mean of its (normalised) example vectors, then
// re-normalised so centroid cosine is comparable across intents.
const CENTROIDS = new Map();
for (const intent of INTENTS) {
  const centroid = new Map();
  const docs = DOCS.map((doc, i) => [doc, i])
    .filter(([doc]) => doc.intent === intent);
  for (const [, i] of docs) {
    for (const [term, value] of DOC_VECTORS[i]) {
      centroid.set(term, (centroid.get(term) ?? 0) + value / docs.length);
    }
  }
  let norm = 0;
  for (const value of centroid.values()) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  for (const [term, value] of centroid) centroid.set(term, value / norm);
  CENTROIDS.set(intent, centroid);
}

export function corpusStats() {
  return {
    intents: INTENTS.length,
    examples: DOCS.length,
    vocabulary: DF.size,
    perIntent: Object.fromEntries(
      INTENTS.map((intent) => [intent, INTENT_EXAMPLES[intent].length])),
  };
}

// ----------------------------------------------------------- classifying
const INTENT_ORDER = new Map(INTENTS.map((intent, i) => [intent, i]));
const CENTROID_WEIGHT = 0.5;
const KNN_WEIGHT = 0.5;
const KNN_RANK_WEIGHTS = [1, 0.45, 0.2];
const UNKNOWN_THRESHOLD = 0.04;

const round = (value, places = 6) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

/**
 * Calibrated confidence in [0, 1] from the top score and its margin.
 * Blends a logistic over (score, margin) with a tempered softmax over
 * all intent scores: a clear winner with a real cosine scores high;
 * a weak, contested, or off-corpus match scores low.
 */
function calibrate(topScore, margin, scores, coverage = 1) {
  const logistic = 1 / (1 + Math.exp(-(-2.2 + 6 * topScore + 4 * margin)));
  const temperature = 0.07;
  const peak = Math.max(...scores);
  let denominator = 0;
  for (const score of scores) {
    denominator += Math.exp((score - peak) / temperature);
  }
  const softmax = 1 / denominator;
  // Coverage: fraction of query words seen in the corpus vocabulary.
  // Char-gram-only matches (gibberish) must not read as confident.
  const coverageFactor = 0.4 + 0.6 * coverage;
  return Math.min(1, Math.max(0,
    (0.65 * logistic + 0.35 * softmax) * coverageFactor));
}

/**
 * Classify a message into one of INTENTS.
 * @param {string} text
 * @param {{k?: number}} [options] how many entries `top` carries (1..42)
 * @returns {{intent: string, confidence: number, margin: number,
 *            top: Array<{intent: string, score: number}>}}
 */
export function classifySemantic(text, { k = 5 } = {}) {
  const features = semanticFeatures(text);
  if (!features.size) {
    return { intent: 'unknown', confidence: 0, margin: 0, top: [] };
  }
  const query = vectorize(features);

  // kNN: cosine against every example via the inverted index.
  const docScores = new Float64Array(DOCS.length);
  for (const [term, value] of query) {
    for (const [docIndex, docValue] of POSTINGS.get(term) ?? []) {
      docScores[docIndex] += value * docValue;
    }
  }
  const bestByIntent = new Map(INTENTS.map((intent) => [intent, []]));
  DOCS.forEach((doc, i) => {
    if (docScores[i] > 0) bestByIntent.get(doc.intent).push(docScores[i]);
  });

  const scored = INTENTS.map((intent) => {
    const centroid = CENTROIDS.get(intent);
    let centroidCosine = 0;
    for (const [term, value] of query) {
      centroidCosine += value * (centroid.get(term) ?? 0);
    }
    const neighbours = bestByIntent.get(intent)
      .sort((a, b) => b - a)
      .slice(0, KNN_RANK_WEIGHTS.length);
    let knn = 0;
    neighbours.forEach((score, rank) => {
      knn += KNN_RANK_WEIGHTS[rank] * score;
    });
    knn /= KNN_RANK_WEIGHTS.reduce((sum, w) => sum + w, 0);
    return {
      intent,
      score: CENTROID_WEIGHT * centroidCosine + KNN_WEIGHT * knn,
    };
  }).sort((a, b) => b.score - a.score
    || INTENT_ORDER.get(a.intent) - INTENT_ORDER.get(b.intent));

  const topScore = scored[0].score;
  const margin = topScore - (scored[1]?.score ?? 0);
  const limit = Math.min(INTENTS.length, Math.max(1, Math.floor(k) || 5));
  const top = scored.slice(0, limit)
    .map(({ intent, score }) => ({ intent, score: round(score) }));

  // Word-level evidence: known word/stem/bigram/synonym/phrase features.
  // Structural + char-gram overlap alone (gibberish, random letters) is
  // not enough to name an intent.
  const tokens = tokenizeSemantic(text)
    .filter((token) => !/^\d+$/.test(token) && !/^[+*/=<>^%]$/.test(token));
  const known = tokens.filter((token) => DF.has(`w:${token}`)
    || DF.has(`s:${stemWord(token)}`)).length;
  const coverage = tokens.length ? known / tokens.length : 0;
  const hasEvidence = [...features.keys()].some((term) =>
    /^(w|s|b|y|p):/.test(term) && DF.has(term));
  const confidence = round(calibrate(topScore, margin,
    scored.map((s) => s.score), coverage), 4);

  if (topScore < UNKNOWN_THRESHOLD || !hasEvidence) {
    return { intent: 'unknown', confidence, margin: round(margin), top };
  }
  return {
    intent: scored[0].intent,
    confidence,
    margin: round(margin),
    top,
  };
}

/** classifySemantic plus the evidence behind it: expanded tokens, the
 *  heaviest query features, and the nearest corpus examples. */
export function explainSemantic(text, { k = 5 } = {}) {
  const result = classifySemantic(text, { k });
  const features = semanticFeatures(text);
  const query = vectorize(features);
  const docScores = new Float64Array(DOCS.length);
  for (const [term, value] of query) {
    for (const [docIndex, docValue] of POSTINGS.get(term) ?? []) {
      docScores[docIndex] += value * docValue;
    }
  }
  const nearestExamples = DOCS
    .map((doc, i) => ({ intent: doc.intent, text: doc.text, score: docScores[i] }))
    .filter((doc) => doc.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((doc) => ({ ...doc, score: round(doc.score) }));
  const topFeatures = [...query.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([term, weight]) => ({ term, weight: round(weight, 4) }));
  return { ...result, tokens: tokenizeSemantic(text), topFeatures, nearestExamples };
}
