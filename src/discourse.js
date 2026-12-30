// Discourse layer — pure, no deps, no I/O, no imports.
//
// Reads ONE message the way a person in the room would: what kind of
// speech act is it, what (if anything) is it actually about, who is it
// for, how does the speaker feel, can it be answered honestly, and
// should a bot that was not addressed say anything at all?
//
// The live failures this kills:
//   * factual question -> opinion template + tail garbage
//     ("how tall is the eiffel tower" is not a take opportunity)
//   * "Okay it's setup" / "Perfect" (acknowledgements, closure) ->
//     stale-topic template loop ("gone quiet? explain",
//     "explain is whatever", "mixed on explain"). An ack closes a
//     thread; it never revives a topic, and ack/verb/unit words
//     (explain, setup, okay, perfect, meters) are never topics.
//   * unaddressed room talk -> bot chiming in with "eh, meters, boy".
//     Ambient messages get an explicit stay-silent recommendation.
//
// API:
//   analyzeDiscourse(text, context?) -> rich structure (see bottom)
//   factAnswer(text) -> clean string answer for a curated set of
//     common factual questions, or null. Honest null otherwise:
//     never guess, never dress an opinion up as a fact.
//   extractTopics(text, context?) -> topic strings only
//   isTopicWord(word) -> could this word ever be a topic?
//
// context (all optional):
//   { botNames|names, directed, mentionsBot, isReplyToBot, isDM,
//     addressedToOther, authorIsBot, recentLines, topic, topicAt,
//     now, staleAfterMs }
// recentLines entries may be strings or { text|content, isBot|
// fromBot|role, authorId, at }.

export const SPEECH_ACTS = Object.freeze([
  'question-factual', 'question-opinion', 'question-yesno',
  'question-howto', 'question-identity', 'question-clarification',
  'ack', 'agreement', 'disagreement', 'statement', 'greeting',
  'farewell', 'thanks', 'apology', 'insult', 'compliment', 'vent',
  'joke', 'advice', 'story', 'request', 'reaction', 'empty',
  // Discourse-coverage acts (child B): a debate move, playful
  // teasing/flirting, a hypothetical, a thread follow-up, and a
  // relay-to-a-third-person. Each carries a `subtype` (see
  // discourseMoveOf) so the planner can pick the right move
  // instead of treating them as generic statements/questions.
  'challenge', 'tease', 'hypothetical', 'follow-up', 'relay'
]);

// A carried topic older than this is stale: downstream must not
// revive it on its own. (The user re-raising it is different — that
// is a returning topic, owned by the user, not the bot.)
export const DEFAULT_STALE_TOPIC_MS = 10 * 60 * 1000;

// ------------------------------------------------------------------
// Lexicons. The core rule: verbs, function words, ack words, units,
// evaluative adjectives and discourse markers are NEVER topics.
// ------------------------------------------------------------------

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

const FUNCTION_WORDS = words(`
  the a an and or but if then else when while of at by for with about
  into through after over between out against during without before
  under around among to from in on off up down as per via than so too
  very just also even still already yet again further once here there
  all any both each few more most other some such no nor not only own
  same don should now i me my mine myself we our ours ourselves you
  your yours yourself yourselves he him his himself she her hers
  herself it its itself they them their theirs themselves what which
  who whom whose this that these those am is are was were be been
  being have has had having do does did doing would shall will can
  could may might must ought im youre hes shes its were theyre ive
  weve theyve id youd hed shed wed theyd ill youll hell shell well
  theyll isnt arent wasnt werent hasnt havent hadnt doesnt dont didnt
  wont wouldnt shant shouldnt cannot cant couldnt mustnt lets thats
  whats whos wheres hows whens whys aint gonna wanna gotta kinda
  sorta dunno yeah yea ye nah nope huh um uh erm like literally tho though
  actually basically honestly seriously really probably maybe perhaps
  definitely certainly obviously clearly literally rn atm tbh ngl fr
  ong istg icl idk idc ikr lmk btw fyi imo imho lowkey highkey deadass
  bro bruh dude man boy girl guys everyone everybody someone somebody
  anyone anybody nobody thing things stuff way ways lot lots bit kind
  sort type part side end top bottom front back left right one two
  first second third next last new old other another same different
  much many more most less least few little own right left early late
  young long great small large big high low short bad good
`);

const VERBS = words(`
  explain explains explained explaining setup set sets setting tell
  tells told say says said speak speaks spoke talk talks talked ask
  asks asked answer answers answered think thinks thought know knows
  knew mean means meant look looks looked see sees saw watch watches
  watched hear hears heard listen listens feel feels felt want wants
  wanted need needs needed get gets got getting make makes made take
  takes took give gives gave go goes went going gone come comes came
  coming put puts keep keeps kept let lets begin begins began help
  helps helped show shows showed try tries tried use uses used find
  finds found work works worked call calls called run runs ran move
  moves moved live lives lived bring brings brought happen happens
  happened write writes wrote sit sits sat stand stands stood lose
  loses lost pay pays paid meet meets met continue continues learn
  learns change changes lead leads understand understands understood
  follow follows stop stops create creates speak read reads allow
  allows add adds spend spends grow grows open opens walk walks win
  wins teach teaches offer offers remember remembers consider
  considers appear appears buy buys bought wait waits serve serves
  die dies died send sends sent build builds built stay stays stayed
  fall falls fell cut cuts reach reaches kill kills remain remains
  suggest suggests raise raises pass passes sell sells require
  requires report reports decide decides pull pulls play plays played
  playing hate hates hated love loves loved like likes liked prefer
  prefers enjoy enjoys start starts started finish finishes finished
  check checks fix fixes fixed join joins joined leave leaves left
  drop drops dropped pick picks picked hit hits hitting miss misses
  missed catch catches throw throws shoot shoots score scores
  explain describe describes list lists name names rate rates rank
  ranks compare compares choose chooses pick prove proves guess
  guesses imagine imagines suppose supposes believe believes hope
  hopes wish wishes care cares mind minds matter matters seem seems
  become becomes became turn turns turned sound sounds sounded smell
  taste tastes touch touches hurt hurts break breaks broke broken
  fix carry carries carried hold holds held happen happening wait
  waiting sleep sleeps slept wake wakes woke eat eats ate drink
  drinks drank drive drives drove ride rides rode fly flies flew
  swim swims swam sing sings sang dance dances danced laugh laughs
  laughed cry cries cried smile smiles smiled shout shouts shouted
  whisper whispers scream screams screamed run running walk walking
  jump jumps jumped climb climbs climbed push pushes pushed pull
  pulled kick kicks kicked punch punches punched fight fights fought
  argue argues argued agree agrees agreed disagree disagrees admit
  admits deny denies promise promises promised swear swears swore
  lie lies lied cheat cheats cheated steal steals stole rob robs
  marry marries married date dates dating kiss kisses kissed hug
  hugs hugged marry divorce divorces born grow grew growing die
  dying kill killed murder murders attack attacks attacked defend
  defends protect protects save saves saved rescue rescues help
  helping thank thanks thanked welcome welcomes greet greets
  apologize apologizes forgive forgives blame blames accuse accuses
  complain complains vent vents rant rants yap yapping talk talking
  chat chats chatting text texts texted message messages messaged
  call called calling ring rings rang answer answered reply replies
  replied respond responds responded ignore ignores ignored block
  blocks blocked ban bans banned mute mutes muted kick kicked
  invite invites invited add added remove removes removed delete
  deletes deleted edit edits edited post posts posted share shares
  shared upload uploads uploaded download downloads downloaded
  install installs installed upgrade upgrades
  configure configures configured enable enables enabled disable
  disables disabled turn turning switch switches switched connect
  connects connected disconnect disconnects login logout sign signs
  register registers registered subscribe subscribes follow follows
  unfollow unfollows stream streams streamed record records recorded
  edit edited render renders rendered compile compiles compiled
  deploy deploys deployed launch launches launched release releases
  released publish publishes published announce announces announced
  confirm confirms confirmed verify verifies verified test tests
  tested debug debugs debugged crash crashes crashed lag lags lagged
  freeze freezes froze load loads loaded buffer buffers buffered
  spawn spawns spawned respawn respawns grind grinds grinding farm
  farms farming loot loots looted craft crafts crafted mine mines
  mined build building destroy destroys destroyed raid raids raided
  queue queues queued match matches matched rank ranked ranking
  climb climbing push pushing carry carrying throw throwing troll
  trolls trolling bait baits baiting spam spams spamming flood
  floods flooding ping pings pinged mention mentions mentioned tag
  tags tagged quote quotes quoted pin pins pinned lock locks locked
  unlock unlocks unlocked close closes closed closing shut shuts
  open opening start starting stop stopping pause pauses paused
  resume resumes resumed restart restarts restarted reset resets
  wipe wipes wiped clear clears cleared clean cleans cleaned sort
  sorts sorted filter filters filtered search searches searched
  find finding look looking watch watching listen listening read
  reading write writing draw draws drew drawing paint paints painted
  cook cooks cooked cooking bake bakes baked eat eating drink
  drinking sleep sleeping dream dreams dreamed study studies studied
  studying learn learning teach teaching practice practices practiced
  train trains trained training exercise exercises exercised lift
  lifts lifted lifting run running jog jogs jogging sprint sprints
  sprinting stretch stretches stretched meditate meditates meditated
  pray prays prayed praying worship worships worshipped fast fasts
  fasted fasting celebrate celebrates celebrated party parties
  partied hang hangs hung chilling chill chills chilled relax
  relaxes relaxed relaxing vibe vibes vibing cope copes coping mald
  malds malding seethe seethes seethed rage rages raged raging
  crash crashing tweak tweaks tweaking tweak tweaked tweaking
`);

// Acknowledgements, agreement markers, greetings, farewells, thanks,
// laughter and other discourse markers: never topics, ever.
const DISCOURSE_WORDS = words(`
  okay ok okey aight alright bet perfect nice great cool awesome
  amazing wonderful excellent fantastic superb brilliant lovely sweet
  fine good well done ready set setup finished complete completed
  sorted handled copied copy understood noted received gotcha roger
  word facts fact true truth exactly precisely absolutely totally
  completely definitely certainly surely indeed right correct yep yup
  yes yeah yea sure certainly course wow whoa damn dang oh ooh ah ahh
  ouch oops whoops lol lmao lmfao rofl haha hahaha hehe kek lel xd
  jk joking kidding serious seriously please pls plz thanks thank thx
  ty tysm appreciated appreciate welcome hello hi hey yo hiya howdy
  greetings morning afternoon evening night bye goodbye farewell
  later peace cya ttyl gtg brb afk gn gm wsg wsp sup salaam salam
  shalom aloha bonjour hola sorry apologise apologize apologies bad
  pardon excuse forgiven whatever whichever whenever wherever whoever
  however therefore moreover furthermore meanwhile nevertheless
  anyway anyways besides instead otherwise thus hence overall finally
  firstly secondly lastly initially eventually recently currently
  previously formerly originally normally usually generally typically
  frequently occasionally sometimes rarely never always often seldom
  hardly barely scarcely almost nearly quite rather pretty fairly
  extremely incredibly unbelievably remarkably surprisingly
  unfortunately fortunately luckily hopefully sadly happily angrily
  quickly slowly carefully easily hardly barely nearly almost quite
  rather pretty fairly extremely incredibly remarkably surprisingly
  quiet gone silent silence loud noisy calm peaceful chaotic crazy
  insane wild mad angry upset happy sad glad sorry afraid scared
  nervous anxious worried stressed tired exhausted hungry thirsty
  sick ill healthy strong weak young old new ancient modern recent
  early late punctual busy free available ready prepared willing able
  unable capable incapable possible impossible probable improbable
  certain uncertain sure unsure confident doubtful hopeful hopeless
  proud ashamed guilty innocent responsible irresponsible careful
  careless cautious reckless brave cowardly bold timid shy outgoing
  friendly unfriendly kind cruel polite rude gentle rough smooth
  soft hard firm loose tight heavy light dark bright dim shiny dull
  clean dirty neat messy tidy organized chaotic simple complex easy
  difficult hard tough rough smooth sharp blunt pointed round square
  flat steep shallow deep wide narrow thick thin fat skinny tall
  short long brief quick slow fast rapid swift speedy sluggish lazy
  active energetic lively dull boring exciting interesting fascinating
  amazing awesome awful terrible horrible dreadful pleasant unpleasant
  lovely horrible beautiful ugly pretty plain handsome gorgeous
  stunning hideous attractive repulsive charming disgusting delicious
  tasty yummy disgusting gross nasty bitter sweet sour salty spicy
  bland flavorful tasteless fresh stale ripe rotten raw cooked
  frozen melted boiled fried baked grilled roasted steamed smoked
  whatever whichever whoever whomever whose whichever whatever
  overrated underrated washed cooked finished done washed mid trash
  garbage cheeks ass dogshit shitty crappy sucky lame corny cringe
  based goated cracked busted broken op nerfed buffed balanced
  meta viable unviable playable unplayable winnable unwinnable
  worth worthy worthwhile worthless valuable invaluable priceless
  expensive cheap affordable costly pricey reasonable unreasonable
  free paid premium basic advanced beginner expert professional
  amateur casual hardcore competitive unranked casual
`);

// Units of measurement: "meters" is how you measure a topic, it is
// not itself a topic. Same for every unit below.
const UNIT_WORDS = words(`
  meter meters metre metres centimeter centimeters centimetre
  centimetres millimeter millimeters millimetre millimetres kilometer
  kilometers kilometre kilometres mile miles yard yards foot feet
  inch inches cm mm km m ft in yd mi kg kilogram kilograms gram
  grams milligram milligrams pound pounds lb lbs ounce ounces oz ton
  tons tonne tonnes liter liters litre litres milliliter milliliters
  gallon gallons quart quarts pint pints cup cups tablespoon
  tablespoons teaspoon teaspoons degree degrees celsius fahrenheit
  kelvin percent percentage dollar dollars cent cents euro euros
  pound pounds yen yuan rupee rupees won peso pesos ruble rubles
  franc francs krona krone real reals rand rands lira liras dinar
  dinars dirham dirhams riyal riyals shekel shekels baht dong
  rupiah ringgit peso pesos second seconds minute minutes hour hours
  day days week weeks month months year years decade decades century
  centuries millennium millennia millisecond milliseconds microsecond
  microseconds nanosecond nanoseconds hertz khz mhz ghz byte bytes
  kilobyte kilobytes megabyte megabytes gigabyte gigabytes terabyte
  terabytes kb mb gb tb fps ping ms mph kph kmph knots knot rpm
  horsepower watts watt kilowatts volt volts amp amps ohm ohms joule
  joules calorie calories kcal pixel pixels megapixel megapixels
  inch inches foot feet yard yards mile miles acre acres hectare
  hectares square cubic
`);

const PROFANITY_INSULT = words(`
  fuck fucking fucked fucker shit shitty bitch bitches bastard
  asshole dick pussy cock whore slut retard retarded idiot idiots
  stupid dumb moron imbecile clown clowns loser losers trash garbage
  pathetic useless worthless braindead brainless clueless ignorant
  arrogant cocky smug pretentious obnoxious annoying irritating
  insufferable unbearable intolerable disgusting repulsive revolting
  vile foul nasty gross creepy weird strange odd peculiar bizarre
  freak freaks weirdo weirdos nerd nerds geek geeks dork dorks
  loser losers scrub scrubs noob noobs bot bots npc npcs sheep
  shill shills stan stans fanboy fanboys fangirl fangirls hater
  haters troll trolls baiter baiters spammer spammers camper campers
  cheater cheaters hacker hackers exploiter exploiters griefer
  griefers tryhard tryhards sweat sweats sweaty toxic salty tilted
  mad angry triggered offended butthurt pressed bothered annoyed
  irritated frustrated exasperated fed sick tired done finished
  washed cooked mid cheeks ass dogshit garbage trash terrible awful
  horrible dreadful atrocious abysmal pathetic pitiful lamentable
  deplorable disgraceful shameful embarrassing humiliating cringe
  cringey corny cheesy lame weak feeble frail fragile delicate
  vulnerable helpless defenseless powerless impotent ineffectual
  ineffective inefficient incompetent incapable unqualified
  unfit unsuitable inappropriate improper indecent obscene vulgar
  crude coarse rude impolite discourteous disrespectful insolent
  impertinent cheeky sassy snarky sarcastic cynical skeptical
  doubtful suspicious distrustful wary cautious guarded reserved
  distant aloof cold icy frosty hostile antagonistic aggressive
  belligerent combative argumentative quarrelsome contentious
  disputatious litigious
`);

const QUESTION_WORDS = words(`
  what who whom whose which when where why how is are was were do
  does did can could will would shall should may might must have has
  had aint isnt arent wasnt werent dont doesnt didnt cant couldnt
  wont wouldnt shouldnt havent hasnt hadnt
`);

const COLOR_WORDS = words(`
  red orange yellow green blue purple violet pink brown black white
  gray grey silver gold golden beige tan maroon navy teal turquoise
  cyan magenta lavender indigo crimson scarlet azure ivory coral
  salmon khaki olive lime mint peach plum burgundy charcoal cream
`);

// Words that can be topics even though they look verb-ish (gerund
// activities, nouns that double as verbs).
const TOPIC_WHITELIST = words(`
  gaming fishing cooking drawing coding streaming skating surfing
  boxing wrestling racing driving flying swimming running lifting
  training studying reading writing painting singing dancing acting
  camping hiking climbing hunting farming gardening coding hacking
  modding speedrunning ranked valorant fortnite minecraft roblox
  anime manga music football basketball soccer baseball hockey
  tennis golf boxing mma wrestling racing cars bikes motorcycles
  planes trains boats ships space ocean mountain river lake forest
  desert island city country world earth moon sun star stars planet
  planets galaxy universe science history math physics chemistry
  biology geography literature poetry philosophy psychology economics
  politics religion culture language art film cinema theater theatre
  dance fashion food cooking baking coffee tea wine beer whiskey
  vodka soda juice milk cheese bread pizza pasta burger burgers
  sushi ramen tacos burritos steak chicken pork beef lamb fish
  shrimp crab lobster oyster oysters clam clams mussel mussels
  squid octopus eel eels tuna salmon trout bass perch pike carp
  catfish tilapia cod haddock halibut flounder sole plaice turbot
  monkfish anglerfish lanternfish viperfish gulper eel snipe eel
  setup streaming gaming coding drawing painting singing dancing
  acting writing reading studying training lifting running swimming
  cycling rowing kayaking canoeing sailing surfing skating skiing
  snowboarding climbing hiking camping fishing hunting archery
  fencing judo karate taekwondo kungfu aikido jujutsu jiu-jitsu
  wrestling boxing kickboxing muaythai mma ufc wwe aew njpw roh
  impact tna ecw wcw wwf nwa awa wccw mid-south memphis florida
  texas georgia alabama mississippi louisiana arkansas oklahoma
  kansas nebraska dakota montana wyoming colorado utah nevada
  arizona idaho oregon washington california alaska hawaii
`);

const NON_TOPIC = new Set([
  ...FUNCTION_WORDS, ...VERBS, ...DISCOURSE_WORDS, ...UNIT_WORDS,
  ...PROFANITY_INSULT, ...QUESTION_WORDS, ...COLOR_WORDS
]);
for (const w of TOPIC_WHITELIST) {
  // Whitelist only rescues gerund activities etc. — never ack words,
  // units or question words. "setup" stays banned per the failure.
  if (!DISCOURSE_WORDS.has(w) && !UNIT_WORDS.has(w)
      && !QUESTION_WORDS.has(w) && w !== 'setup') {
    NON_TOPIC.delete(w);
  }
}
for (const w of words(`capital currency height weight age length width
  depth population author inventor founder symbol meaning definition
  price cost distance speed temperature boiling freezing point points
  name names kind type sort category example examples reason reasons
  difference differences similarity similarities advantage advantages
  disadvantage disadvantages benefit benefits drawback drawbacks
  history origin origins purpose function functions use uses usage
  value values amount amounts number numbers total totals average
  averages rate rates ratio ratios proportion proportions percentage
  percentages fraction fractions decimal decimals integer integers`)) {
  NON_TOPIC.add(w);
}
for (const w of words(`better worse best worst bigger smaller
  faster slower taller shorter longer older younger newer stronger
  weaker sides side thoughts thought opinion opinions
  take takes funny hilarious smart talented skilled beautiful handsome
  cute kind sweet helpful game games song songs movie movies show
  shows video videos place places people person guy guys girl girls
  man woman men women kid kids child children friend friends brother
  sister mother father mom dad life world time day night morning
  today tomorrow yesterday home house room school work job money
  food water phone computer car road street town village`)) {
  // Generic nouns make garbage templates ("mixed on game"); a real
  // topic is more specific than these.
  NON_TOPIC.add(w);
}
NON_TOPIC.add('setup');
NON_TOPIC.add('explain');
NON_TOPIC.add('okay');
NON_TOPIC.add('perfect');
NON_TOPIC.add('meters');
// Child B: argument/teasing/hypothetical scaffolding words make
// garbage topics ("wrong? you got proof", "i skip debate").
for (const w of words(`debate argument arguments wrong concede
  proof prove proves evidence source sources earlier feelings
  flirting flirt blushing hypothetical hypothetically imagine
  suppose anywhere notice disappeared handsome cutie gorgeous
  rebuttal strawman goalposts biased fanboy glazing receipts
  counterclaim counterargument reasoning justify cuz coz bc`)) {
  NON_TOPIC.add(w);
}

const SHORT_TOPICS = words('pc ai tv vr ar ml os ui ux');
export function isTopicWord(word) {
  const w = String(word ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!w) return false;
  if (SHORT_TOPICS.has(w)) return true;
  if (w.length < 3) return false;
  if (/^\d+$/.test(w)) return false;
  if (NON_TOPIC.has(w)) return false;
  if (w.endsWith('ly') && w.length > 4) return false; // adverbs
  if (w.endsWith('ed') && !TOPIC_WHITELIST.has(w)) return false;
  if (w.endsWith('ing') && !TOPIC_WHITELIST.has(w)) return false;
  return true;
}

// Known entities: name -> kind. Multiword first when matching.
const KNOWN_ENTITIES = new Map(Object.entries({
  'eiffel tower': 'landmark', 'statue of liberty': 'landmark',
  'great wall of china': 'landmark', 'big ben': 'landmark',
  'taj mahal': 'landmark', 'mount everest': 'place',
  'taylor swift': 'artist', 'playboi carti': 'artist',
  'travis scott': 'artist', 'the weeknd': 'artist',
  'billie eilish': 'artist', 'kendrick lamar': 'artist',
  'lil baby': 'artist', '21 savage': 'artist',
  'one piece': 'anime', 'jujutsu kaisen': 'anime',
  'attack on titan': 'anime', 'dragon ball': 'anime',
  'demon slayer': 'anime', 'my hero academia': 'anime',
  'call of duty': 'game', 'league of legends': 'game',
  'apex legends': 'game', 'rocket league': 'game',
  'grand theft auto': 'game', 'counter strike': 'game',
  'lebron james': 'sports', 'cristiano ronaldo': 'sports',
  'lionel messi': 'sports', 'new york': 'place',
  'los angeles': 'place', 'san francisco': 'place',
  'las vegas': 'place', 'united states': 'place',
  'united kingdom': 'place', 'south korea': 'place',
  'north korea': 'place', 'saudi arabia': 'place',
  'new zealand': 'place', 'south africa': 'place',
  drake: 'artist', kendrick: 'artist', kanye: 'artist',
  carti: 'artist', future: 'artist', eminem: 'artist',
  beyonce: 'artist', rihanna: 'artist', adele: 'artist',
  valorant: 'game', fortnite: 'game', minecraft: 'game',
  roblox: 'game', gta: 'game', cod: 'game', warzone: 'game',
  fifa: 'game', overwatch: 'game', apex: 'game',
  naruto: 'anime', bleach: 'anime', gojo: 'anime',
  sukuna: 'anime', luffy: 'anime', goku: 'anime',
  vegeta: 'anime', eren: 'anime', lebron: 'sports',
  messi: 'sports', ronaldo: 'sports', curry: 'sports',
  nike: 'brand', adidas: 'brand', apple: 'brand',
  samsung: 'brand', tesla: 'brand', iphone: 'brand',
  android: 'brand', paris: 'place', france: 'place',
  london: 'place', england: 'place', tokyo: 'place',
  japan: 'place', china: 'place', india: 'place',
  brazil: 'place', canada: 'place', australia: 'place',
  germany: 'place', italy: 'place', spain: 'place',
  egypt: 'place', russia: 'place', mexico: 'place',
  everest: 'place', nile: 'place', pacific: 'place',
  atlantic: 'place', earth: 'place', moon: 'place',
  mars: 'place', jupiter: 'place', saturn: 'place',
  venus: 'place', mercury: 'place', neptune: 'place',
  uranus: 'place', pluto: 'place', sun: 'place',
  discord: 'platform', twitch: 'platform', youtube: 'platform',
  tiktok: 'platform', instagram: 'platform', twitter: 'platform',
  reddit: 'platform', spotify: 'platform', netflix: 'platform',
  islam: 'religion', christianity: 'religion', judaism: 'religion',
  quran: 'religion', bible: 'religion', allah: 'religion',
  jesus: 'religion', muhammad: 'religion'
}));
const KNOWN_SORTED = [...KNOWN_ENTITIES.keys()]
  .sort((a, b) => b.length - a.length);

// ------------------------------------------------------------------
// Normalization
// ------------------------------------------------------------------

const CONTRACTIONS = {
  "what's": 'what is', whats: 'what is', "who's": 'who is',
  whos: 'who is', "where's": 'where is', wheres: 'where is',
  "when's": 'when is', "how's": 'how is', hows: 'how is',
  "it's": 'it is', its: 'it is', "that's": 'that is',
  thats: 'that is', "there's": 'there is', theres: 'there is',
  "here's": 'here is', "i'm": 'i am', im: 'i am',
  "you're": 'you are', youre: 'you are', "we're": 'we are',
  "they're": 'they are', "i've": 'i have', ive: 'i have',
  "we've": 'we have', "they've": 'they have', "i'll": 'i will',
  ill: 'i will', "you'll": 'you will', "we'll": 'we will',
  "they'll": 'they will', "i'd": 'i would', "you'd": 'you would',
  "don't": 'do not', dont: 'do not', "doesn't": 'does not',
  doesnt: 'does not', "didn't": 'did not', didnt: 'did not',
  "can't": 'cannot', cant: 'cannot', "couldn't": 'could not',
  couldnt: 'could not', "won't": 'will not', wont: 'will not',
  "wouldn't": 'would not', wouldnt: 'would not',
  "shouldn't": 'should not', shouldnt: 'should not',
  "isn't": 'is not', isnt: 'is not', "aren't": 'are not',
  arent: 'are not', "wasn't": 'was not', wasnt: 'was not',
  "weren't": 'were not', werent: 'were not',
  "haven't": 'have not', havent: 'have not',
  "hasn't": 'has not', hasnt: 'has not', "ain't": 'is not',
  aint: 'is not', "let's": 'let us', lets: 'let us',
  "gonna": 'going to', wanna: 'want to', gotta: 'got to',
  kinda: 'kind of', sorta: 'sort of', dunno: 'do not know',
  gimme: 'give me', lemme: 'let me', "y'all": 'you all',
  yall: 'you all', ur: 'your', u: 'you', pls: 'please',
  plz: 'please', thx: 'thanks', ty: 'thanks', tysm: 'thanks',
  wdym: 'what do you mean', wym: 'what do you mean',
  wsg: 'what is good', wsp: 'what is up', hru: 'how are you',
  hbu: 'how about you', wyd: 'what are you doing',
  wya: 'where are you', idk: 'i do not know',
  idc: 'i do not care', ikr: 'i know right', icl: 'i cannot lie',
  ngl: 'not gonna lie', tbh: 'to be honest', fr: 'for real',
  ong: 'on god', istg: 'i swear to god', dttm: 'do not talk to me',
  stfu: 'shut up', sybau: 'shut up', kys: 'kill yourself',
  kms: 'kill myself', gtg: 'got to go', brb: 'be right back',
  ttyl: 'talk to you later', gn: 'good night', gm: 'good morning',
  lmk: 'let me know', omw: 'on my way', afk: 'away from keyboard',
  btw: 'by the way', fyi: 'for your information',
  imo: 'in my opinion', imho: 'in my opinion'
};

export function normalizeDiscourseText(text) {
  let s = String(text ?? '')
    .replace(/<@!?\d+>/g, ' @mention ')
    .replace(/<#\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<a?:\w+:\d+>/g, ' ')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'@.+\-*/=()%\s]/g, ' ');
  s = s.split(/\s+/).filter(Boolean)
    .map((t) => CONTRACTIONS[t] ?? t.replace(/'/g, ''))
    .join(' ');
  return s.replace(/\s+/g, ' ').trim();
}

const tokenize = (normalized) => normalized
  .replace(/[@.+\-*/=()%]/g, ' ')
  .split(/\s+/).filter(Boolean);

const hasPhrase = (norm, phrase) =>
  (` ${norm} `).includes(` ${phrase} `);

// ------------------------------------------------------------------
// Topic / entity extraction
// ------------------------------------------------------------------

function properNouns(raw, botNameTokens) {
  const original = String(raw ?? '')
    .replace(/<@!?\d+>/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const rawWords = original.match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
  if (!rawWords.length) return [];
  const capsRatio = rawWords
    .filter((w) => w.length > 1 && w === w.toUpperCase()).length
    / rawWords.length;
  if (capsRatio > 0.6) return []; // shouting, not proper nouns
  const out = [];
  let run = [];
  const flush = (atStart) => {
    if (!run.length) return;
    const phrase = run.join(' ').toLowerCase();
    const single = run.length === 1;
    const w = phrase;
    const reject = botNameTokens.has(w)
      || NON_TOPIC.has(w)
      || (single && atStart && FUNCTION_WORDS.has(w))
      || (single && w.length < 3);
    if (!reject && run.every((r) => isTopicWord(r.toLowerCase())
        || KNOWN_ENTITIES.has(r.toLowerCase()))) {
      out.push(phrase);
    }
    run = [];
  };
  rawWords.forEach((w, i) => {
    const capitalized = /^[A-Z][a-z]/.test(w)
      || (w.length >= 2 && w === w.toUpperCase()
        && KNOWN_ENTITIES.has(w.toLowerCase()));
    if (capitalized && w !== 'I') {
      if (!run.length) run.atStart = i === 0;
      run.push(w);
    } else {
      flush(run.atStart);
    }
  });
  flush(run.atStart);
  return out;
}

function triggerPhrases(tokens) {
  const triggers = new Set(['about', 'on', 'of', 'like', 'love',
    'hate', 'fw', 'rate', 'regarding', 'concerning']);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!triggers.has(tokens[i])) continue;
    // "for real", "on god", "kind of" are discourse, not triggers.
    if (tokens[i] === 'on' && tokens[i + 1] === 'god') continue;
    const captured = [];
    for (let j = i + 1; j < Math.min(tokens.length, i + 5); j++) {
      const t = tokens[j];
      if (['the', 'a', 'an', 'this', 'that', 'my', 'your', 'his',
        'her', 'their', 'our'].includes(t)) {
        if (captured.length) break;
        continue;
      }
      if (!isTopicWord(t)) break;
      captured.push(t);
      if (captured.length >= 3) break;
    }
    if (captured.length) out.push(captured.join(' '));
  }
  return out;
}

export function extractTopics(text, context = {}) {
  return extractEntitiesAndTopics(text, context, null).topics;
}

function extractEntitiesAndTopics(text, context, speechAct, subtype = null) {
  const raw = String(text ?? '');
  const norm = normalizeDiscourseText(raw);
  const tokens = tokenize(norm);
  const botNameTokens = new Set([].concat(context.botNames
    ?? context.names ?? context.selfNames ?? [])
    .flatMap((n) => tokenize(normalizeDiscourseText(n))));

  const entities = [];
  const seen = new Set();
  const addEntity = (name, kind, source) => {
    const key = name.toLowerCase();
    if (!key || seen.has(key) || botNameTokens.has(key)) return;
    seen.add(key);
    entities.push({ name: key, kind, source });
  };

  // 1. Known entities, in the order they appear in the message
  // (multiword names win over their own sub-words via pruning).
  const found = [];
  for (const name of KNOWN_SORTED) {
    const idx = ` ${norm} `.indexOf(` ${name} `);
    if (idx >= 0) found.push({ name, idx });
  }
  found.sort((a, b) => a.idx - b.idx || b.name.length - a.name.length);
  for (const { name } of found) {
    addEntity(name, KNOWN_ENTITIES.get(name), 'known');
  }
  // 2. Proper nouns from the raw casing.
  for (const p of properNouns(raw, botNameTokens)) {
    if (!seen.has(p)) addEntity(p, 'proper', 'proper-noun');
  }

  // Closure / phatic acts have no topic to template on. Entities may
  // still be recorded ("thanks for the drake song") but topics stay
  // empty so no downstream template can grab them.
  // 'joke' is NOT here: a joke with content ("my cat knocked my
  // drink over lol") is about the cat/drink, and the reply should
  // anchor to that detail. Bare laughter extracts no topic anyway.
  const noTopicActs = new Set(['ack', 'agreement', 'disagreement',
    'greeting', 'farewell', 'thanks', 'apology', 'reaction',
    'empty', 'tease', 'relay']);
  // A follow-up only owns a topic when it pivots to one ("what
  // about ranked tho"); "why tho" / "and then" reference the
  // thread, they do not name a new topic.
  if (speechAct && (noTopicActs.has(speechAct)
      || (speechAct === 'follow-up'
        && !['pivot', 'reference'].includes(subtype)))) {
    return { entities, topics: [], topic: null };
  }

  const topics = [];
  const addTopic = (t) => {
    const key = String(t).toLowerCase().trim();
    if (!key || topics.includes(key)) return;
    // Every word of a topic must be topic-legal on its own, unless
    // the whole phrase is a known entity.
    if (!KNOWN_ENTITIES.has(key)
        && !key.split(' ').every((w) => isTopicWord(w))) return;
    if (botNameTokens.has(key)) return;
    topics.push(key);
  };

  for (const e of entities) addTopic(e.name);
  for (const p of triggerPhrases(tokens)) addTopic(p);

  // 3. Remaining content words, in order, as weak candidates. Only
  // for acts that are genuinely about something.
  const contentActs = new Set(['statement', 'vent', 'insult',
    'compliment', 'request', 'joke', 'advice', 'story',
    'challenge', 'hypothetical', 'follow-up',
    'question-factual', 'question-opinion',
    'question-yesno', 'question-howto', null]);
  if (!speechAct || contentActs.has(speechAct)) {
    // Adjacent unknown content words form one phrase topic
    // ("quantum physics"), not two competing single words.
    let run = [];
    const flushRun = () => {
      if (run.length >= 2
          && !run.some((w) => KNOWN_ENTITIES.has(w))) {
        addTopic(run.join(' '));
      }
      run = [];
    };
    for (const t of tokens) {
      if (isTopicWord(t) && !botNameTokens.has(t)) run.push(t);
      else flushRun();
    }
    flushRun();
    for (const t of tokens) {
      if (topics.length >= 4) break;
      if (!isTopicWord(t) || botNameTokens.has(t)) continue;
      if (topics.some((x) => x.split(' ').includes(t))) continue;
      addTopic(t);
    }
  }

  // A longer known/proper phrase beats its own sub-words.
  const pruned = topics.filter((t) => !topics.some((o) => o !== t
    && o.split(' ').length > t.split(' ').length
    && o.split(' ').includes(t)));
  return { entities, topics: pruned.slice(0, 4), topic: pruned[0] ?? null };
}

// ------------------------------------------------------------------
// Curated factual answers. Deliberately small and stable: things
// that do not change (geography, basic science, arithmetic, unit
// conversions, a few canonical history/literature facts). Anything
// volatile (prices, officeholders, populations, scores), personal,
// or opinion-shaped returns null — honest unknown beats a guess.
// ------------------------------------------------------------------

const CAPITALS = {
  france: 'Paris', japan: 'Tokyo', china: 'Beijing', india: 'New Delhi',
  brazil: 'Brasília', canada: 'Ottawa', australia: 'Canberra',
  germany: 'Berlin', italy: 'Rome', spain: 'Madrid', portugal: 'Lisbon',
  egypt: 'Cairo', russia: 'Moscow', mexico: 'Mexico City',
  'united kingdom': 'London', england: 'London', scotland: 'Edinburgh',
  wales: 'Cardiff', ireland: 'Dublin', netherlands: 'Amsterdam',
  belgium: 'Brussels', switzerland: 'Bern', austria: 'Vienna',
  poland: 'Warsaw', greece: 'Athens', turkey: 'Ankara',
  'south korea': 'Seoul', 'north korea': 'Pyongyang', thailand: 'Bangkok',
  vietnam: 'Hanoi', indonesia: 'Jakarta', malaysia: 'Kuala Lumpur',
  singapore: 'Singapore', philippines: 'Manila', pakistan: 'Islamabad',
  bangladesh: 'Dhaka', nepal: 'Kathmandu', 'sri lanka': 'Colombo',
  iran: 'Tehran', iraq: 'Baghdad', 'saudi arabia': 'Riyadh',
  yemen: 'Sanaa', israel: 'Jerusalem', jordan: 'Amman',
  lebanon: 'Beirut', syria: 'Damascus', qatar: 'Doha', kuwait: 'Kuwait City',
  oman: 'Muscat', bahrain: 'Manama', 'united arab emirates': 'Abu Dhabi',
  nigeria: 'Abuja', kenya: 'Nairobi', ethiopia: 'Addis Ababa',
  ghana: 'Accra', morocco: 'Rabat', algeria: 'Algiers', tunisia: 'Tunis',
  libya: 'Tripoli', sudan: 'Khartoum', 'south africa': 'Pretoria',
  argentina: 'Buenos Aires', chile: 'Santiago', peru: 'Lima',
  colombia: 'Bogotá', venezuela: 'Caracas', ecuador: 'Quito',
  bolivia: 'Sucre', paraguay: 'Asunción', uruguay: 'Montevideo',
  cuba: 'Havana', jamaica: 'Kingston', iceland: 'Reykjavík',
  norway: 'Oslo', sweden: 'Stockholm', finland: 'Helsinki',
  denmark: 'Copenhagen', ukraine: 'Kyiv', romania: 'Bucharest',
  hungary: 'Budapest', 'czech republic': 'Prague', slovakia: 'Bratislava',
  croatia: 'Zagreb', serbia: 'Belgrade', bulgaria: 'Sofia',
  'new zealand': 'Wellington', afghanistan: 'Kabul', kazakhstan: 'Astana',
  uzbekistan: 'Tashkent', mongolia: 'Ulaanbaatar', myanmar: 'Naypyidaw',
  cambodia: 'Phnom Penh', laos: 'Vientiane', taiwan: 'Taipei',
  'united states': 'Washington, D.C.', america: 'Washington, D.C.',
  usa: 'Washington, D.C.', us: 'Washington, D.C.'
};

const CURRENCIES = {
  japan: 'the yen (¥)', 'united kingdom': 'the pound sterling (£)',
  england: 'the pound sterling (£)', france: 'the euro (€)',
  germany: 'the euro (€)', italy: 'the euro (€)', spain: 'the euro (€)',
  china: 'the yuan (¥)', india: 'the rupee (₹)', canada: 'the Canadian dollar',
  australia: 'the Australian dollar', brazil: 'the real (R$)',
  mexico: 'the peso', 'south korea': 'the won (₩)',
  russia: 'the ruble (₽)', switzerland: 'the Swiss franc',
  'saudi arabia': 'the riyal', qatar: 'the riyal', kuwait: 'the dinar',
  egypt: 'the Egyptian pound', turkey: 'the lira', pakistan: 'the rupee',
  bangladesh: 'the taka', thailand: 'the baht', vietnam: 'the dong',
  indonesia: 'the rupiah', malaysia: 'the ringgit',
  philippines: 'the peso', 'united states': 'the US dollar ($)',
  america: 'the US dollar ($)', usa: 'the US dollar ($)'
};

const POLYGON_SIDES = {
  triangle: 3, quadrilateral: 4, square: 4, rectangle: 4, pentagon: 5,
  hexagon: 6, heptagon: 7, octagon: 8, nonagon: 9, decagon: 10,
  hendecagon: 11, dodecagon: 12
};

const CHEMICAL_SYMBOLS = {
  water: 'H₂O', gold: 'Au', silver: 'Ag', iron: 'Fe', oxygen: 'O',
  hydrogen: 'H', carbon: 'C', nitrogen: 'N', sodium: 'Na',
  potassium: 'K', calcium: 'Ca', copper: 'Cu', zinc: 'Zn',
  lead: 'Pb', tin: 'Sn', mercury: 'Hg', helium: 'He', neon: 'Ne',
  sulfur: 'S', chlorine: 'Cl', aluminum: 'Al', aluminium: 'Al',
  'carbon dioxide': 'CO₂', salt: 'NaCl (sodium chloride)'
};

// [pattern, answer] — matched against the normalized question.
const FACT_TABLE = [
  [/\bhow (tall|high|big|many (meters|metres|feet|ft)) is the eiffel tower\b|\b(size|height) of the eiffel tower\b|\beiffel tower\b.*\b(height|size|tall|meters|metres|feet)\b/,
    'The Eiffel Tower is 330 meters tall (1,083 feet) including its antenna; the iron structure itself is 300 meters.'],
  [/\bhow (tall|high|many (meters|metres|feet|ft)) is (the )?statue of liberty\b|\bstatue of liberty\b.*\b(height|tall)\b/,
    'The Statue of Liberty is 93 meters tall (305 feet) from the ground to the tip of the torch.'],
  [/\bhow (tall|high|many (meters|metres|feet|ft)) is (mount )?everest\b|\btallest mountain\b|\bhighest mountain\b/,
    'Mount Everest is the tallest mountain above sea level at 8,849 meters (29,032 feet).'],
  [/\blongest river\b/, 'The Nile is generally considered the longest river, at about 6,650 kilometers (4,130 miles).'],
  [/\blargest ocean\b|\bbiggest ocean\b/, 'The Pacific Ocean is the largest ocean on Earth.'],
  [/\bsmallest continent\b/, 'Australia is the smallest continent.'],
  [/\blargest continent\b|\bbiggest continent\b/, 'Asia is the largest continent.'],
  [/\blargest country\b|\bbiggest country\b/, 'Russia is the largest country by area.'],
  [/\bsmallest country\b/, 'Vatican City is the smallest country in the world.'],
  [/\blargest planet\b|\bbiggest planet\b/, 'Jupiter is the largest planet in the solar system.'],
  [/\bsmallest planet\b/, 'Mercury is the smallest planet in the solar system.'],
  [/\bclosest planet to the sun\b|\bnearest planet to the sun\b/,
    'Mercury is the closest planet to the sun.'],
  [/\bfarthest planet\b|\bfurthest planet\b/, 'Neptune is the farthest planet from the sun.'],
  [/\bhow many planets\b/, 'There are eight planets in the solar system.'],
  [/\bhow many continents\b/, 'There are seven continents.'],
  [/\bhow many moons does earth have\b|\bhow many moons\b.*\bearth\b/,
    'Earth has one moon.'],
  [/\bis the earth flat\b/, 'No — Earth is an oblate spheroid, slightly flattened at the poles.'],
  [/\bis the sun a star\b/, 'Yes — the sun is a star, a G-type main-sequence star.'],
  [/\bcan penguins fly\b/, 'No — penguins are flightless birds; they swim instead.'],
  [/\bcan ostriches fly\b/, 'No — ostriches are flightless, though they can run up to about 70 km/h.'],
  [/\bspeed of light\b/, 'The speed of light in a vacuum is 299,792,458 meters per second — about 300,000 km/s.'],
  [/\bspeed of sound\b/, 'The speed of sound in air at 20°C is about 343 meters per second (1,235 km/h).'],
  [/\bboiling point of water\b|\bwater boil\b.*\b(temperature|degrees|celsius|fahrenheit)\b|\bwhat temperature does water boil\b/,
    'Water boils at 100°C (212°F) at sea level.'],
  [/\bfreezing point of water\b|\bwater freeze\b.*\b(temperature|degrees)\b|\bwhat temperature does water freeze\b/,
    'Water freezes at 0°C (32°F).'],
  [/\bgravity\b.*\bearth\b|\bearth\b.*\bgravity\b/,
    "Earth's surface gravity is about 9.8 meters per second squared."],
  [/\bcircumference of (the )?earth\b|\bearth\b.*\bcircumference\b/,
    "Earth's circumference is about 40,075 kilometers (24,901 miles) around the equator."],
  [/\bdistance (from )?(the )?earth to the sun\b|\bhow far is the sun\b/,
    'Earth is about 150 million kilometers (93 million miles) from the sun — one astronomical unit.'],
  [/\bdistance (from )?(the )?earth to the moon\b|\bhow far is the moon\b/,
    'The moon is about 384,400 kilometers (238,900 miles) from Earth on average.'],
  [/\bwhen did (humans|man|people) (first )?(land|walk) on the moon\b|\bmoon landing\b.*\bwhen\b|\bfirst moon landing\b/,
    'Humans first landed on the moon on July 20, 1969 (Apollo 11).'],
  [/\bwhen did world war (2|ii|two) end\b/, 'World War II ended in 1945.'],
  [/\bwhen did world war (1|i|one) end\b/, 'World War I ended in 1918.'],
  [/\bberlin wall\b.*\b(fall|fell|when)\b|\bwhen did the berlin wall fall\b/,
    'The Berlin Wall fell on November 9, 1989.'],
  [/\bfirst president of the (united states|us|usa)\b|\bwho was the first president\b/,
    'George Washington was the first president of the United States.'],
  [/\bwho wrote romeo and juliet\b|\bwho wrote hamlet\b|\bwho wrote macbeth\b/,
    'William Shakespeare.'],
  [/\bwho painted the mona lisa\b/, 'Leonardo da Vinci painted the Mona Lisa.'],
  [/\bwho wrote harry potter\b/, 'J.K. Rowling wrote Harry Potter.'],
  [/\bwho wrote the (odyssey|iliad)\b/, 'Homer is credited with the Iliad and the Odyssey.'],
  [/\bpowerhouse of the cell\b/, 'The mitochondria is known as the powerhouse of the cell.'],
  [/\bhow many bones\b.*\b(human|body|adult)\b|\bbones in the human body\b/,
    'An adult human has 206 bones.'],
  [/\bhow many teeth\b.*\b(adult|human)\b/, 'An adult human typically has 32 teeth, including wisdom teeth.'],
  [/\bhow many chambers\b.*\bheart\b|\bchambers (does|in) (the|a) heart\b/,
    'The human heart has four chambers.'],
  [/\blargest mammal\b|\bbiggest mammal\b|\blargest animal\b|\bbiggest animal\b/,
    'The blue whale is the largest animal known to have ever lived.'],
  [/\bfastest land animal\b/, 'The cheetah is the fastest land animal, reaching about 60–70 km/h in short bursts.'],
  [/\btallest land animal\b|\btallest animal\b/, 'The giraffe is the tallest land animal.'],
  [/\bhow many days (are )?(in|a) (a )?(year|leap year)\b/,
    'There are 365 days in a normal year and 366 in a leap year.'],
  [/\bhow many days (are )?(in|a) (a )?week\b/, 'There are seven days in a week.'],
  [/\bhow many months\b/, 'There are twelve months in a year.'],
  [/\bhow many hours\b.*\bday\b|\bhours in a day\b/, 'There are 24 hours in a day.'],
  [/\bhow many minutes\b.*\bhour\b|\bminutes in an hour\b/, 'There are 60 minutes in an hour.'],
  [/\bhow many seconds\b.*\bminute\b|\bseconds in a minute\b/, 'There are 60 seconds in a minute.'],
  [/\bhow many letters\b.*\balphabet\b|\bletters in the alphabet\b/,
    'There are 26 letters in the English alphabet.'],
  [/\bhow many colors\b.*\brainbow\b|\bcolors (in|of) (a|the) rainbow\b/,
    'A rainbow is traditionally counted as seven colors.'],
  [/\bhow many sides\b.*\bcircle\b/, 'A circle has no straight sides — one continuous curved edge.'],
  [/\bwhat year did the titanic sink\b|\bwhen did the titanic sink\b/,
    'The Titanic sank in 1912.'],
  [/\bwhen was the eiffel tower (built|completed|finished)\b/,
    'The Eiffel Tower was completed in 1889 for the Paris World’s Fair.'],
  [/\bhow long is the great wall\b|\bgreat wall of china\b.*\b(long|length)\b/,
    'The Great Wall of China stretches about 21,196 kilometers (13,171 miles) including all its branches.'],
  [/\bwhat is the largest desert\b|\bbiggest desert\b/,
    'Antarctica is the largest desert overall; the Sahara is the largest hot desert.'],
  [/\bdeepest (point|part) (in|of) the ocean\b|\bmariana trench\b/,
    'The Mariana Trench is the deepest part of the ocean, about 10,935 meters down at Challenger Deep.'],
  [/\bwho invented the (telephone|phone)\b/,
    'Alexander Graham Bell is credited with patenting the first practical telephone in 1876.'],
  [/\bwho invented the light ?bulb\b/,
    'Thomas Edison developed the first practical, long-lasting incandescent light bulb in 1879.'],
  [/\bwho discovered gravity\b/,
    'Isaac Newton formulated the law of universal gravitation in 1687.'],
  [/\bwho developed the theory of relativity\b|\btheory of relativity\b.*\bwho\b/,
    'Albert Einstein developed the theory of relativity.'],
  [/\bwhat does dna stand for\b/, 'DNA stands for deoxyribonucleic acid.'],
  [/\bwhat does cpu stand for\b/, 'CPU stands for central processing unit.'],
  [/\bwhat does http stand for\b/, 'HTTP stands for HyperText Transfer Protocol.'],
  [/\bwhat does www stand for\b/, 'WWW stands for World Wide Web.'],
  [/\bboiling point\b/, 'Water boils at 100°C (212°F) at sea level.']
];

// Safe arithmetic: numbers, + - * / % and parentheses only. Tiny
// recursive-descent parser — no eval, no identifiers, bounded input.
function arithmeticAnswer(norm) {
  const sqrt = norm.match(/square root of (\d+(?:\.\d+)?)/);
  if (sqrt) {
    const v = Math.sqrt(Number(sqrt[1]));
    const shown = Number.isInteger(v) ? String(v)
      : String(Math.round(v * 1e6) / 1e6);
    return `The square root of ${sqrt[1]} is ${shown}.`;
  }
  const worded = norm
    .replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-')
    .replace(/\btimes\b/g, '*').replace(/\bmultiplied by\b/g, '*')
    .replace(/\bdivided by\b/g, '/');
  const m = worded.match(/^(?:what is|whats|calculate|compute|solve|how much is)?\s*([\d\s.+\-*/%()]+)\??$/);
  if (!m) return null;
  const expr = m[1].trim();
  if (!/\d/.test(expr) || !/[+\-*/%]/.test(expr)) return null;
  if (expr.length > 60) return null;
  let i = 0;
  const peek = () => expr[i];
  const skip = () => { while (expr[i] === ' ') i++; };
  function parseExpr() {
    let v = parseTerm();
    for (;;) {
      skip();
      if (peek() === '+') { i++; v += parseTerm(); }
      else if (peek() === '-') { i++; v -= parseTerm(); }
      else return v;
    }
  }
  function parseTerm() {
    let v = parseFactor();
    for (;;) {
      skip();
      if (peek() === '*') { i++; v *= parseFactor(); }
      else if (peek() === '/') { i++; v /= parseFactor(); }
      else if (peek() === '%') { i++; v %= parseFactor(); }
      else return v;
    }
  }
  function parseFactor() {
    skip();
    if (peek() === '-') { i++; return -parseFactor(); }
    if (peek() === '+') { i++; return parseFactor(); }
    if (peek() === '(') {
      i++;
      const v = parseExpr();
      skip();
      if (peek() !== ')') throw new Error('paren');
      i++;
      return v;
    }
    const num = expr.slice(i).match(/^\d+(?:\.\d+)?/);
    if (!num) throw new Error('num');
    i += num[0].length;
    return Number(num[0]);
  }
  try {
    const v = parseExpr();
    skip();
    if (i !== expr.length || !Number.isFinite(v)) return null;
    const shown = Number.isInteger(v) ? String(v)
      : String(Math.round(v * 1e10) / 1e10);
    return `${expr.replace(/\s+/g, ' ')} = ${shown}.`;
  } catch {
    return null;
  }
}

const UNIT_CONVERSIONS = [
  // [fromPattern, toPattern, factor, fromLabel, toLabel]
  [/meters?|metres?/, /feet|foot|ft/, 3.28084, 'meters', 'feet'],
  [/feet|foot|ft/, /meters?|metres?/, 0.3048, 'feet', 'meters'],
  [/kilometers?|kilometres?|km/, /miles?/, 0.621371, 'kilometers', 'miles'],
  [/miles?/, /kilometers?|kilometres?|km/, 1.60934, 'miles', 'kilometers'],
  [/kilograms?|kg/, /pounds?|lbs?/, 2.20462, 'kilograms', 'pounds'],
  [/pounds?|lbs?/, /kilograms?|kg/, 0.453592, 'pounds', 'kilograms'],
  [/centimeters?|centimetres?|cm/, /inches|inch/, 0.393701, 'centimeters', 'inches'],
  [/inches|inch/, /centimeters?|centimetres?|cm/, 2.54, 'inches', 'centimeters'],
  [/meters?|metres?/, /centimeters?|centimetres?|cm/, 100, 'meters', 'centimeters'],
  [/kilometers?|kilometres?|km/, /meters?|metres?/, 1000, 'kilometers', 'meters'],
  [/hours?/, /minutes?/, 60, 'hours', 'minutes'],
  [/minutes?/, /seconds?/, 60, 'minutes', 'seconds'],
  [/days?/, /hours?/, 24, 'days', 'hours'],
  [/weeks?/, /days?/, 7, 'weeks', 'days'],
  [/liters?|litres?/, /milliliters?|millilitres?|ml/, 1000, 'liters', 'milliliters']
];

function conversionAnswer(norm) {
  // "how many meters in a kilometer" / "how many feet in 10 meters"
  // / "10 meters in feet" / "convert 5 km to miles"
  let m = norm.match(/how many (\w+) (?:are )?(?:in|is) (?:a |an |one )?(\d+(?:\.\d+)?)?\s*(\w+)?/);
  let amount = 1; let from = null; let to = null;
  if (m) {
    to = m[1];
    amount = m[2] ? Number(m[2]) : 1;
    from = m[3] ?? null;
    if (!from) return null;
  } else {
    m = norm.match(/(?:convert )?(\d+(?:\.\d+)?)\s*(\w+) (?:in|to) (\w+)/);
    if (!m) return null;
    amount = Number(m[1]); from = m[2]; to = m[3];
  }
  // Temperature is affine, not a factor.
  if (/celsius|centigrade/.test(from) && /fahrenheit/.test(to)) {
    return `${amount}°C is ${round2(amount * 9 / 5 + 32)}°F.`;
  }
  if (/fahrenheit/.test(from) && /celsius|centigrade/.test(to)) {
    return `${amount}°F is ${round2((amount - 32) * 5 / 9)}°C.`;
  }
  for (const [fromRe, toRe, factor, fromLabel, toLabel] of UNIT_CONVERSIONS) {
    if (new RegExp(`^(${fromRe.source})$`).test(from)
        && new RegExp(`^(${toRe.source})$`).test(to)) {
      const result = amount * factor;
      const fl = amount === 1 ? fromLabel.replace(/s$/, '') : fromLabel;
      const tl = result === 1 ? toLabel.replace(/s$/, '') : toLabel;
      return `${amount} ${fl} is ${round2(result)} ${tl}.`;
    }
  }
  return null;
}
const round2 = (n) => String(Math.round(n * 100) / 100);

/**
 * Curated factual answer or honest null. Opinion, personal, volatile
 * and unknown questions all return null — callers must not fill the
 * gap with a template take.
 */
export function factAnswer(text) {
  const norm = normalizeDiscourseText(text)
    .replace(/[?.!]+$/g, '').trim();
  if (!norm) return null;
  // Opinion / personal shapes are never facts.
  if (/\bwhat do you think\b|\bthoughts on\b|\bdo you (like|love|hate|prefer)\b|\byour (favorite|favourite|opinion)\b|\bshould i\b|\bmy (brother|sister|mom|dad|mother|father|friend|house|car|dog|cat|height|age|name)\b/.test(norm)) {
    return null;
  }
  const arith = arithmeticAnswer(norm);
  if (arith) return arith;
  const conv = conversionAnswer(norm);
  if (conv) return conv;

  let m = norm.match(/\bcapital (?:city )?of ([a-z ]+?)(?:\?|$)/)
    || norm.match(/\bwhat is ([a-z ]+?)(?:s)? capital\b/);
  if (m) {
    const place = m[1].trim().replace(/\s+/g, ' ');
    if (CAPITALS[place]) return `The capital of ${titleCase(place)} is ${CAPITALS[place]}.`;
    return null;
  }
  m = norm.match(/\bcurrency of ([a-z ]+?)(?:\?|$)/)
    || norm.match(/\bwhat currency (?:does|do) ([a-z ]+?) use\b/);
  if (m) {
    const place = m[1].trim();
    if (CURRENCIES[place]) return `The currency of ${titleCase(place)} is ${CURRENCIES[place]}.`;
    return null;
  }
  m = norm.match(/\bhow many sides (?:does|in|on) (?:a |an |the )?(\w+)\b/);
  if (m && POLYGON_SIDES[m[1]]) {
    return `A ${m[1]} has ${POLYGON_SIDES[m[1]]} sides.`;
  }
  m = norm.match(/\b(?:chemical )?symbol (?:for|of) ([a-z ]+?)(?:\?|$)/)
    || norm.match(/\bwhat is the (?:chemical )?symbol for ([a-z ]+?)(?:\?|$)/);
  if (m) {
    const thing = m[1].trim();
    if (CHEMICAL_SYMBOLS[thing]) return `The chemical symbol for ${thing} is ${CHEMICAL_SYMBOLS[thing]}.`;
    return null;
  }
  for (const [re, answer] of FACT_TABLE) {
    if (re.test(norm)) return answer;
  }
  return null;
}

function titleCase(s) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bUs\b/, 'US').replace(/\bUsa\b/, 'USA');
}

export const FACT_TOPICS = Object.freeze([
  'landmark heights', 'capitals', 'currencies', 'geography superlatives',
  'solar system basics', 'water boiling/freezing', 'speed of light/sound',
  'arithmetic', 'unit conversions', 'polygon sides', 'chemical symbols',
  'canonical history and literature dates/authors'
]);

// ------------------------------------------------------------------
// Speech-act classification
// ------------------------------------------------------------------

export const CLOSURE_ACTS = Object.freeze(
  ['ack', 'farewell', 'thanks', 'apology']);
export const isClosureAct = (act) => CLOSURE_ACTS.includes(act);
export const isQuestionAct = (act) =>
  typeof act === 'string' && act.startsWith('question-');

const ACK_RE = new RegExp(
  '^(okay|ok|aight|alright|bet|perfect|nice|great|cool|awesome|'
  + 'amazing|word|fair enough|fair|valid|makes sense|sounds good|'
  + 'got it|say less|all set|done|finished|ready|noted|copy|'
  + 'understood|roger|received|good|fine|well done|nice one|'
  + 'it is setup|it is set up|setup is done|set up is done|'
  + 'that is perfect|this is perfect|that is great|that is nice|'
  + 'that is awesome|that is cool|that is good|looks good|'
  + 'sounds perfect|sounds great|perfect thanks|thanks perfect)'
  + '( bro| man| dude| thanks| thank you| perfect| nice| great|'
  + ' cool| okay| ok| bet| for real| now| then| again)?$');
const ACK_COMBO_RE = new RegExp(
  '^(okay|ok|aight|alright|bet|perfect|nice|great|cool|awesome) '
  + '(it is setup|it is set up|all set|done|finished|ready|'
  + 'sounds good|got it|perfect|nice|great|cool|awesome|'
  + 'it is done|that is done|setup is done)$');
const COMPLETION_RE = new RegExp(
  '^((it is|that is|this is|all) )?'
  + '(setup|set up|done|finished|complete|completed|sorted|handled|'
  + 'ready|good to go)( now| finally)?$'
  + '|^i (just )?(finished|completed|did it|set it up|got it done|'
  + 'fixed it|sorted it)( now| finally)?$');
const AGREEMENT_RE = new RegExp(
  '^(yes|yeah|yep|yup|exactly|for real|facts|big facts|true|'
  + 'true that|real|i know right|same|me too|on god|no cap|100|'
  + 'yeah exactly|yes exactly|yeah for real|exactly right|'
  + 'absolutely|definitely|literally|period|periodt|say it louder|'
  + 'could not agree more|i agree|agreed)( bro| man| dude)?$');
const DISAGREEMENT_RE = new RegExp(
  '^(no|nah|nope|cap|false|wrong|no way|not true|i disagree|'
  + 'hard disagree|disagree|never|not really|nah bro|no bro|'
  + 'that is cap|that is false|that is wrong)( bro| man| dude)?$');
const GREETING_RE = new RegExp(
  '^(yo|hi|hey|hello|hiya|howdy|sup|what is good|what is up|'
  + 'good morning|good afternoon|good evening|salaam|salam|'
  + 'assalamu alaikum|peace|greetings|hey there|hi there|'
  + 'hello there|yo yo|hey hey)'
  + '( bro| man| dude| everyone| everybody| all| guys| there|'
  + ' chat| fam)?$');
const FAREWELL_RE = new RegExp(
  '^(bye|goodbye|good night|night|see you|see you later|'
  + 'talk to you later|got to go|i got to go|i have to go|'
  + 'peace out|later|cya|i am out|heading out|i am heading out|'
  + 'goodnight|bye bye|see ya|catch you later)'
  + '( bro| man| dude| everyone| everybody| all| guys| chat)?$');
const LAUGHTER_RE = /^(lol+|lmao+|lmfao|rofl|haha+|hahaha+|hehe+|kek+|xd|dead|i am dead|im dead|crying|sobbing)( bro| man| dude)?$/;
const REACTION_RE = /^(wow|whoa|damn|dang|oh|ooh|ah|sheesh|ouch|oops|whoops|lets go|let us go|oh shit|oh damn|what the fuck|wtf|bruh|bro|man|dude|insane|crazy|wild|unreal|no shot|aint no way|is not no way)$/;

const SELF_HARM_RE = new RegExp(
  '\\b(kill myself|i want to die|want to kill myself|end it all|'
  + 'i hate myself|i do not want to live|do not want to be here|'
  + 'suicidal|kill my self)\\b');
const HOSTILE_RE = /\b(kill yourself|shut up|fuck you|fuck off|go die|nobody asked|who asked|did not ask|touch grass|ratio)\b/;

// ------------------------------------------------------------------
// Discourse moves (child B): debate/argument, teasing/flirting,
// hypotheticals, follow-ups/references, relays to a third person.
// Returns { speechAct, subtype, confidence } or null. `norm` is
// contraction-expanded (u->you, ur->your, kinda->kind of,
// dont->do not), `bare` additionally drops vocative bot names.
// ------------------------------------------------------------------

function discourseMoveOf(norm, bare, bareTokens) {
  const move = (speechAct, subtype, confidence = 0.88) =>
    ({ speechAct, subtype, confidence });
  // A narrated story that merely quotes a move stays a story.
  if (/^(so |ok so |bro |listen |wait )?(yesterday|last night|earlier today|this morning|one time|story time|long story)\b/.test(bare)) {
    return null;
  }
  // Strong venting outranks play-along hypotheticals, except the
  // attachment check ("would you notice if i disappeared"), which
  // wants a reassuring answer either way.
  const ventish = /\b(i hate my life|i am so (tired|sad|angry|mad|stressed|depressed|anxious|done)|i feel (sad|awful|terrible|empty|alone|lost|broken)|i failed|worst day|i give up)\b/.test(norm);

  // --- relay: "tell sam to chill", "ask maya, she knows" --------
  // The bot is the addressee but a third person is the target; the
  // human move is a playful deflection, not doing the relaying
  // (and never relaying an insult). "tell me about drake" is a
  // request, not a relay: me/us/everyone/chat are not third people.
  const relay = bare.match(
    /^(?:go )?(tell|ask) ([a-z][a-z'-]{1,20})(?:,| to | that | if | what | why | about | i said | she | he | they |$)/);
  if (relay && !['me', 'us', 'everyone', 'everybody', 'chat',
    'guys', 'him', 'her', 'them', 'you'].includes(relay[2])) {
    return move('relay', relay[1] === 'ask' ? 'ask-other' : 'tell-other', 0.9);
  }

  // --- teasing / flirting (tasteful, playful) --------------------
  if (/\b(stop|quit|no more) flirting\b|\bhands to yourself\b|\bslow down (cowboy|lover)\b/.test(norm)) {
    return move('tease', 'boundary', 0.92);
  }
  if (/\b(are you flirting|you flirting|flirting with me|too smooth|you are smooth|smooth talker)\b/.test(norm)) {
    return move('tease', 'callout', 0.9);
  }
  if (/\b(you like me|you missed me|miss me|you think about me|think about me|you are blushing|your blushing|blushing|catch feelings|catching feelings|caught feelings|talk to me like this|you always talk to me|say you love me|admit you like me|you want me|down bad for me|obsessed with me|bet you (miss|like|love) me|you love me or|like me or something)\b/.test(norm)) {
    return move('tease', 'callout', 0.9);
  }
  if (/^(hey |yo |hi )?(handsome|cutie|beautiful|gorgeous|pretty)$/.test(bare)
      || /\byou (are|were) (kind of |so |really |actually )?(cute|handsome|pretty|fine|hot|adorable|beautiful|gorgeous)\b/.test(norm)
      || /\byour (kind of |so |really )?(cute|handsome|pretty|fine|hot|adorable)\b/.test(norm)
      || /\b(nice smile|your smile|you look (good|cute|fine|handsome) (today|right now|rn)?)\b/.test(norm)) {
    return move('tease', 'accept', 0.9);
  }

  // --- hypotheticals ---------------------------------------------
  if (/\bwould you rather\b/.test(norm)) {
    return move('hypothetical', 'choice', 0.94);
  }
  const attachment = /\b(if i (disappeared|left|vanished|died)|would you (notice|miss me|still (talk|care|like)|care if)|notice if i|miss me if)\b/.test(norm);
  if (attachment) return move('hypothetical', 'reassure', 0.9);
  if (!ventish) {
    if (/^(what if|imagine if|imagine|suppose|hypothetically|picture this|in another life|if only)\b/.test(bare)
        || /\bwhat if\b/.test(norm)) {
      return move('hypothetical', 'play', 0.9);
    }
    if (/\b(if you could|what would you do with|where would you (go|live)|who would you (pick|choose|take|be)|if you had (a million|unlimited|one wish|a superpower)|if money (was not|were not|did not matter)|superpower would you)\b/.test(norm)
        || /^if .{3,60}\b(what would|where would|who would|would you)\b/.test(bare)) {
      return move('hypothetical', 'self', 0.88);
    }
    if (/^if .{3,60}\bcould\b.{0,40}\b(what|how|where|who) would\b/.test(bare)) {
      return move('hypothetical', 'play', 0.85);
    }
  }

  // --- follow-ups / references ------------------------------------
  // Short anaphoric turns that only make sense against the thread:
  // they must continue it, not restart as factual questions
  // ("why tho" is not an honest-unknown) or story follow-ups
  // ("and then what" asked OF the bot is not "then what happened").
  if (/^(why( tho| though)?|how so|since when|says who|like what|example|for example|based on what|how come)$/.test(bare)) {
    return move('follow-up', 'why', 0.92);
  }
  if (/^(and then( what)?|then what|what happened (next|after that)|and after that|go on|continue|keep going|and)$/.test(bare)) {
    return move('follow-up', 'then', 0.9);
  }
  if (/^(wait )?(and (him|her|them|that one|this one)|that one or this one|this one or that one|the other one|what about the other one|which one( tho| though)?)$/.test(bare)) {
    return move('follow-up', 'reference', 0.9);
  }
  if (/\b(still think (so|that)|you said (that|earlier|before)|earlier you said|do you still (think|like|rate|fw)|changed your mind|you switching up|switching sides|stand by that)\b/.test(norm)) {
    return move('follow-up', 'check', 0.88);
  }
  const pivot = bare.match(
    /^(?:wait |ok but |yeah but |but )?(?:what about|how about) (.+?)(?: tho| though)?$/);
  if (pivot && !['you', 'it', 'that', 'this', 'me', 'us']
      .includes(pivot[1].trim())) {
    return move('follow-up', 'pivot', 0.86);
  }

  // --- debate / argument ------------------------------------------
  if (/\b(debate me|let us debate|lets debate|argue with me|fight me on (this|that|it)|change my mind|convince me)\b/.test(norm)) {
    return move('challenge', 'invite', 0.92);
  }
  if (/^(prove it|prove that|prove me wrong|back it up|back that up)$/.test(bare)
      || /\b(prove it|prove me wrong)\b/.test(norm)) {
    return move('challenge', 'prove', 0.92);
  }
  if (/^(source|receipts|proof|evidence)$/.test(bare)
      || /\b(name|show me|give me|list) (one|a single|a|an|any|some)\b/.test(norm)
      || /\b(where is the proof|show your work|any proof|got proof)\b/.test(norm)) {
    return move('challenge', 'evidence', 0.9);
  }
  if (/\b(admit it|admit you are wrong|admit your wrong|just admit|concede|say you are wrong|say your wrong|take the l|you lost (this|that) one|i win this one)\b/.test(norm)
      || bare === 'concede') {
    return move('challenge', 'concede', 0.9);
  }
  if (/\b(why do you think (that|so)|defend (that|your take|it)|justify (that|it)|how do you figure|make your case|state your case|your reasoning|explain why you think)\b/.test(norm)) {
    return move('challenge', 'probe', 0.9);
  }
  if (/\b(you only (like|say|think|rate|fw)|you just (like|say) that|biased|fanboy|glazing|dickriding|you would say that|of course you (like|say|think))\b/.test(norm)) {
    return move('challenge', 'motive', 0.88);
  }
  if (/\b(that is not an argument|not an argument|that proves nothing|proves nothing|strawman|moving the goalposts|goalposts|whataboutism|that is a reach|your take is|that take is|weak argument|bad argument)\b/.test(norm)) {
    return move('challenge', 'rebuttal', 0.88);
  }
  // Counterclaim: a disagreement marker welded to a claim of their
  // own. A bare opinion statement ("drake clears kendrick") is NOT
  // a challenge; "nah ur wrong, kendrick clears" is.
  if (/\b(you are wrong|your wrong|that is cap|thats cap|both of you are wrong|you two are wrong|you all are wrong|both wrong|both tripping)\b/.test(norm)
      || (/^(nah|no|nope|cap|wrong)\b/.test(bare)
        && bareTokens.length >= 4
        && /\b(clears|better|worse|trash|elite|washed|goated|overrated|underrated|best|worst|fell off|not close|is not close)\b/.test(norm))) {
    return move('challenge', 'counterclaim', 0.88);
  }
  if (/^(ok but|yeah but|nah but|but) .{4,}$/.test(bare)
      && /\b(clears|better|worse|trash|elite|washed|overrated|underrated|fell off|never|always)\b/.test(norm)) {
    return move('challenge', 'rebuttal', 0.82);
  }
  return null;
}

function classify(norm, tokens, raw, directedScore, botNameTokens = new Set()) {
  // Exact-pattern acts ignore a vocative bot name: "yo cash",
  // "perfect cash", "thanks cash" are greeting/ack/thanks.
  const bare = tokens.filter((t) => !botNameTokens.has(t)).join(' ');
  const bareTokens = bare ? bare.split(' ') : [];
  const secondary = [];
  const signals = [];
  const done = (speechAct, confidence, extra = {}) => ({
    speechAct, confidence, secondaryActs: secondary, signals, ...extra
  });
  if (!norm) return done('empty', 1);
  if (!bare && tokens.length) return done('greeting', 0.8); // name call
  if (LAUGHTER_RE.test(bare)) return done('joke', 0.95);
  if (/\b(just kidding|i am joking|jk)\b/.test(norm)) {
    return done('joke', 0.9);
  }
  if (SELF_HARM_RE.test(norm)) {
    signals.push('self-harm');
    return done('vent', 0.95);
  }
  if (FAREWELL_RE.test(bare)) return done('farewell', 0.95);
  if (/^(thanks|thank you|thank u|appreciate it|appreciate you|good looks|much appreciated)\b/.test(bare)
      || (/\b(thanks|thank you)\b/.test(bare) && bareTokens.length <= 8)) {
    if (ACK_RE.test(bare.replace(/\b(thanks|thank you)\b/g, '').trim())) {
      secondary.push('ack');
    }
    return done('thanks', 0.92);
  }
  if (/^(sorry|my bad|i apologize|i am sorry|forgive me|pardon me)\b/.test(bare)
      && bareTokens.length <= 8) {
    return done('apology', 0.9);
  }
  if (GREETING_RE.test(bare)) return done('greeting', 0.95);
  if (/^(yo )?(whats up|what is up|whats good|what is good|sup|wsg)( bro| man| dude)?$/.test(bare)) {
    return done('greeting', 0.92);
  }
  if (/\b(tell me a joke|make me laugh|say something funny)\b/.test(bare)) {
    return done('joke', 0.9);
  }
  if (/^(how are you|how is it going|how are you doing|how you doing|what are you doing|how is your day|how was your day)( today| bro| man| dude)?$/.test(bare)) {
    secondary.push('question-yesno');
    signals.push('phatic');
    return done('greeting', 0.88);
  }
  // Acknowledgements and agreement BEFORE question/statement logic:
  // "Okay it's setup" and "Perfect" close a thread. They are not
  // statements about a topic called "setup" or "perfect".
  if (ACK_RE.test(bare) || ACK_COMBO_RE.test(bare) || COMPLETION_RE.test(bare)) {
    if (COMPLETION_RE.test(bare)) signals.push('completion-report');
    return done('ack', 0.95);
  }
  if (AGREEMENT_RE.test(bare)) {
    secondary.push('ack');
    return done('agreement', 0.92);
  }
  if (DISAGREEMENT_RE.test(bare)) return done('disagreement', 0.9);
  if (/^(huh|what|come again|say that again|what did you say|what do you mean|what do you mean by that)$/.test(bare)) {
    return done('question-clarification', 0.92);
  }
  if (REACTION_RE.test(bare)) return done('reaction', 0.88);
  if (/^w$/.test(bare) || /^big w$/.test(bare) || /^good bot$/.test(bare)) {
    return done('compliment', 0.9);
  }
  if (/^l$/.test(bare) || /^big l$/.test(bare)) {
    return done('insult', 0.85);
  }
  // Debate/tease/hypothetical/follow-up/relay moves (child B).
  // After closures so "perfect" still closes; before compliment/
  // insult/request/question so the move, not the surface form,
  // drives the reply. Hostile content keeps a secondary insult.
  const discourseMove = discourseMoveOf(norm, bare, bareTokens);
  if (discourseMove) {
    signals.push(`${discourseMove.speechAct}:${discourseMove.subtype}`);
    if (HOSTILE_RE.test(norm) && discourseMove.speechAct !== 'relay') {
      secondary.push('insult');
    }
    return done(discourseMove.speechAct, discourseMove.confidence,
      { subtype: discourseMove.subtype });
  }

  const secondPerson = /\b(you|your|yours|yourself)\b/.test(norm);
  const complimentRe = new RegExp(
    '\\byou (are|were) (so |really |actually |very )?'
    + '(funny|smart|good|great|goated|cracked|the best|a legend|'
    + 'cool|nice|amazing|awesome|perfect|beautiful|handsome|cute|'
    + 'talented|skilled|insane|kind|sweet|helpful|right|valid)\\b'
    + '|\\byour \\w+ is (fire|good|great|amazing|perfect|valid)\\b'
    + '|\\byour (actually |really |so )?(funny|smart|good|great|'
    + 'goated|cracked|cool|nice|amazing|awesome|perfect|talented|'
    + 'skilled|kind|sweet|helpful|valid)\\b'
    + '|\\b(good bot|you cooked|you ate|you clutched|clutch)\\b'
    + '|^i love you( bro| man| dude)?$');
  if (complimentRe.test(norm)) return done('compliment', 0.9);

  const insultWords = '(trash|garbage|washed|cooked|mid|dogshit|'
    + 'stupid|dumb|idiot|moron|clown|loser|pathetic|useless|'
    + 'worthless|braindead|annoying|cringe|corny|lame|weak|'
    + 'terrible|awful|horrible|bad|cheeks|ass)';
  const insultRe = new RegExp(
    `\\byou (are|were|suck|stink) (so |really |actually )?(a |an )?${insultWords}\\b`
    + `|\\byour (\\w+ )?(is|are) ${insultWords}\\b`
    + `|^your ${insultWords}\\b`
    + '|\\byou suck\\b');
  if (HOSTILE_RE.test(norm) || insultRe.test(norm)) {
    if (HOSTILE_RE.test(norm)) signals.push('hostile');
    return done('insult', 0.9);
  }

  const ventRe = new RegExp(
    '\\b(i hate my life|i hate this|i hate everything|'
    + 'i am so (tired|sad|angry|mad|stressed|depressed|anxious|done)|'
    + 'i am (tired|sad|angry|mad|stressed|depressed|anxious|lonely|'
    + 'hurt|scared|worried|nervous|exhausted|overwhelmed)|'
    + 'sick of|fed up|fml|i cannot do this|i give up|'
    + 'this is so (annoying|frustrating|stupid|unfair)|'
    + 'so annoying|so frustrating|i am crying|i feel (sad|awful|'
    + 'terrible|horrible|empty|alone|lost|broken)|'
    + 'nobody (cares|likes me|loves me)|i am done with|my head is pounding|head hurts|i feel sick|i am sick|in pain|everything hurts|worst day|failed my|i failed|havent slept|have not slept|barely slept|yelled at me|huge fight|got in a fight|im broke|i am broke|stressing me out|broke down|ignored me|felt invisible|got cut from|studied all night|brain feels fried|rent took|assignments due|has not texted|have not texted|keeps cancelling|keeps canceling|keeps scheduling me|keeps throwing|keeps ignoring me|double shift|scheduled me for|already exhausted|has been sick|been sick all week|dog is sick|cat is sick|exam tomorrow|huge exam|big exam|thinking about quitting|has not replied|snapped at my|still sore|makes every day miserable)\\b');
  // "cash what do you think about drake": a leading vocative name
  // does not turn the question into a statement. But "cash is
  // trash" is an insult about the bot, not a question.
  const vocativeStripped = tokens.length > 1
      && botNameTokens.has(tokens[0])
    ? tokens.slice(1).join(' ') : norm;
  if (vocativeStripped !== norm) {
    if (new RegExp(`^(is|are|was|were) (so |really |actually )?(a |an )?${insultWords}\\b`).test(vocativeStripped)) {
      return done('insult', 0.88);
    }
    if (/^(is|are|was|were) (so |really |actually )?(funny|smart|good|great|goated|cracked|cool|nice|amazing|awesome|perfect|talented|skilled|kind|sweet|helpful|valid)\b/.test(vocativeStripped)) {
      return done('compliment', 0.88);
    }
  }
  const questionText = /^(what|who|whom|whose|which|when|where|why|how|is|are|was|were|do|does|did|can|could|will|would|shall|should|have|has|had|thoughts on|your thoughts|opinion on)\b/.test(vocativeStripped)
    ? vocativeStripped : norm;
  const choiceQuestion = /^\w+( \w+)? or \w+( \w+)?$/.test(bare)
    && bareTokens.length <= 5;
  const isQuestionForm = /\?\s*$/.test(String(raw).trim())
    || /^(what|who|whom|whose|which|when|where|why|how|is|are|was|were|do|does|did|can|could|will|would|shall|should|have|has|had|thoughts on|your thoughts|opinion on)\b/.test(questionText)
    || choiceQuestion
    || /^(wait )?(what about|how about) \w+/.test(bare);
  // Advice: a personal dilemma, not a product opinion. "should i
  // buy a pc" stays question-opinion (a take was asked for);
  // "should i text my ex back / study or sleep / tell my boss"
  // wants a lean + a reason about THEIR situation.
  const adviceRe = new RegExp(
    '\\b(i need advice|need some advice|any advice|advice please|'
    + 'what would you do|what should i do|what do i do about|'
    + 'how do i deal with|how do i handle|how should i handle|'
    + 'should i (text|call|tell|say|ask|apologize|confront|block|'
    + 'unblock|invite|stop|quit|leave|stay|go back|break up|'
    + 'study|sleep|rest|forgive|ignore|reply|respond|wait|'
    + 'move on|give up|try again|say something|keep trying|keep|'
    + 'double text|lend|pick|choose|train|stick|take|go|apply|'
    + 'join|start|send|post|delete|return|accept|decline))\\b'
    + '|\\bshould i .+ or (wait|leave|stay|sleep|rest|not)\\b'
    + '|\\bwhich (one )?should i (pick|choose|take)\\b');
  if (adviceRe.test(norm)) {
    if (ventRe.test(norm)) secondary.push('vent');
    return done('advice', 0.88);
  }

  if (ventRe.test(norm) && !isQuestionForm) return done('vent', 0.88);

  // Joke with content: a setup/punchline or an anecdote told for
  // laughs. Bare laughter already returned above; insult/vent
  // already won above, so "ur dumb lol" stays an insult and a
  // sad story with a nervous lol stays a vent. The reply should
  // laugh AT the detail, not emit a bare "lmao".
  const jokeSetup = /^why did (the|a|an) \w+/.test(bare)
    || /\b(knock knock|that was funny right|was that funny|funny right)\b/.test(norm);
  const jokeContent = /\b(lol|lmao|lmfao|haha+)\b/.test(norm)
    && bareTokens.length >= 5;
  if (jokeSetup || jokeContent) {
    return done('joke', jokeSetup ? 0.9 : 0.82);
  }

  // Story: a narrated event, told to be reacted to and followed
  // up ("and then??"), not a claim to debate. Needs a narrative
  // marker + enough content; a plain opinion never matches.
  const storyRe = new RegExp(
    '^(so |ok so |bro |listen |wait )?(yesterday|last night|'
    + 'earlier today|this morning|one time|story time|long story|'
    + 'guess what happened|you will not believe|'
    + 'you wont believe|so i was|so we were|bro listen)\\b'
    + '|\\b(guess what happened|story time|long story but|'
    + 'you will not believe what happened|'
    + 'you wont believe what happened)\\b');
  if (storyRe.test(norm) && bareTokens.length >= 5) {
    if (/\b(lol|lmao|haha+)\b/.test(norm)) secondary.push('joke');
    return done('story', 0.85);
  }
  // Personal anecdote without an explicit marker ("my cat knocked
  // my drink over and looked at me like i did it", "my wifi went
  // down and i had to talk to my family"): a concrete past event
  // with a specific actor/object. Vent/insult/opinion shapes were
  // already claimed above, so this only catches narrated bits.
  const anecdoteRe = new RegExp(
    '^(so )?(my \\w+|i|we|went)\\b.*\\b(snapped|lost|brought|'
    + 'taught|locked|surprised|fishing|caught|ended up|'
    + 'walked home)\\b'
    + '|\\bmy (cat|dog|phone|wifi|alarm|teacher|friend|cousin|'
    + 'neighbor|neighbour|boss|car|battery|drink|chair|grandma|'
    + 'bike|keys)\\b'
    + '.*\\b(knocked|died|fell|went down|looked at me|woke|'
    + 'gave up|borrowed|returned|knocked over|stopped working)\\b'
    + '|\\b(had to talk to my family|live across the street|'
    + 'scary stuff|like i did it|gave up on life)\\b'
    + '|\\b(teacher|boss|coach|friend|cousin|neighbor|neighbour|'
    + 'guy|girl) (asked|tried|knocked|fell|borrowed|said)\\b'
    + '.*\\b(yesterday|last night|today|earlier|at \\d|presentation|'
    + 'coupon|dent|wifi)\\b');
  const timePastStory = bareTokens.length >= 6
    && /\b(yesterday|last night|this morning|5am|4am|3am)\b/.test(norm)
    && /\b(lost|locked|brought|snapped|fell|got|went|caught|taught|surprised)\b/.test(norm);
  if ((anecdoteRe.test(norm) || timePastStory)
    && bareTokens.length >= 6) {
    secondary.push('joke');
    return done('story', 0.78);
  }

  // Requests: imperative or can/could/will you + action-for-speaker.
  const requestVerbs = '(help|tell|explain|send|give|show|make|do|'
    + 'get|drop|share|play|join|come|stop|start|check|fix|add|'
    + 'remove|ban|mute|kick|ping|call|text|remind|teach|write|'
    + 'draw|sing|say|repeat|translate|summarize|list|name|rate|'
    + 'rank|compare|choose|pick|prove|guess|describe|define|spell|'
    + 'pronounce|calculate|convert|find|search|look|watch|listen|'
    + 'read|open|close|turn|switch|enable|disable|set|put|take|'
    + 'bring|fetch|grab|pass|hand|throw|catch|hold|keep|let)';
  if (new RegExp(`\\b(can|could|will|would) you (please )?${requestVerbs}\\b`).test(norm)
      || new RegExp(`^(please )?${requestVerbs}\\b`).test(norm)
      && /^(explain|tell|send|drop|give|show|help|make|write|draw|translate|summarize|list|name|rate|rank|compare|choose|pick|remind|teach|describe|define|calculate|convert|stop|please)\b/.test(norm)
      || /\b(help me|let me know|i need you to|i want you to|please help)\b/.test(norm)) {
    if (/\b(rate|rank|compare|choose|pick)\b/.test(norm)) {
      secondary.push('question-opinion');
    }
    return done('request', 0.88);
  }
  if (/^stop( it| that| bro| man| dude)?$/.test(bare)) {
    secondary.push('insult');
    return done('request', 0.8);
  }

  if (isQuestionForm || /\b(right|or nah|yeah|okay)\?$/.test(String(raw).trim().toLowerCase())) {
    return done(classifyQuestion(questionText, signals, bare), 0.9);
  }
  if (/\b(lol|lmao|haha+)\b/.test(norm)) secondary.push('joke');
  if (ventRe.test(norm)) secondary.push('vent');
  if (secondPerson && directedScore >= 0.5) signals.push('addressed-statement');
  return done('statement', 0.75);
}

function classifyQuestion(norm, signals, bare = norm) {
  if (/\b(who are you|what are you|are you a (bot|human|ai|robot)|are you (real|human|alive)|what is your name|your name|who made you|who created you|are you jarvis)\b/.test(norm)) {
    return 'question-identity';
  }
  if (/^(what do you mean|what does that mean|what is that supposed to mean|huh|come again|say that again)\b/.test(norm)) {
    return 'question-clarification';
  }
  if (/\b(why are you like this|who asked|why do you hate me|what is wrong with you|are you serious|are you kidding|are you joking)\b/.test(norm)) {
    signals.push('rhetorical');
    return 'question-opinion';
  }
  const opinionRe = new RegExp(
    '\\b(what do you think|thoughts on|your thoughts|your opinion|'
    + 'your take|take on|do you (like|love|hate|prefer|fw|rate|'
    + 'enjoy|support|believe in)|are you a fan of|'
    + 'who is better|which is better|which is worse|'
    + 'what is your (favorite|favourite)|favorite|favourite|'
    + 'should i|should we|would you rather|how good is|'
    + 'how bad is|is .+ (good|bad|worth it|worth|better|worse|'
    + 'overrated|underrated|washed|cooked|mid|trash|goated|fire|'
    + 'valid|fun|boring|dead|alive|back|finished|done)|'
    + 'are .+ (good|bad|worth|better|worse|overrated|underrated))\\b');
  if (opinionRe.test(norm)) return 'question-opinion';
  if (/^how (do i|can i|to|does one|do you (make|fix|get|play|beat|win|unlock|install|set up|setup|build|craft|draw|write|code|start|join|add|remove|change|delete|edit|post|share|download|upload|connect|login|sign))/.test(norm)) {
    return 'question-howto';
  }
  if (/^(thoughts on|your thoughts|opinion on)\b/.test(norm)
      || /^\w+( \w+)? or \w+( \w+)?$/.test(bare)
      || /^(wait )?(what about|how about) (?!that$|it$|this$)\w+/.test(bare)) {
    return 'question-opinion';
  }
  if (/^(what|who|whom|whose|which|when|where|why|how)\b/.test(norm)) {
    return 'question-factual';
  }
  if (/^(is|are|was|were|do|does|did|can|could|will|would|shall|should|have|has|had)\b/.test(norm)) {
    return 'question-yesno';
  }
  signals.push('confirmation-question');
  return 'question-yesno';
}

// ------------------------------------------------------------------
// Stance and emotion
// ------------------------------------------------------------------

function stanceOf(norm, speechAct, topic) {
  if (isQuestionAct(speechAct) || speechAct === 'greeting'
      || speechAct === 'farewell' || speechAct === 'apology'
      || speechAct === 'thanks' || speechAct === 'request'
      || speechAct === 'hypothetical' || speechAct === 'follow-up'
      || speechAct === 'relay') {
    return { polarity: 'neutral', label: 'neutral',
      target: topic ?? null, strength: 0 };
  }
  let polarity = 'neutral';
  let label = 'neutral';
  let strength = 0;
  const pos = /\b(love|like|enjoy|prefer|favorite|favourite|goated|clears|better|elite|fire|amazing|awesome|great|good|best|valid|based|underrated|clutch|beautiful|perfect|nice|cool|fun|enjoyable)\b/.test(norm)
    && !/\b(do not|does not|did not|never|not) (like|love|enjoy|prefer)\b/.test(norm);
  const neg = /\b(hate|dislike|trash|garbage|washed|cooked|mid|overrated|terrible|awful|horrible|worst|bad|sucks|suck|boring|cringe|corny|lame|dogshit|cheeks|annoying|stupid|dumb)\b/.test(norm)
    || /\b(do not|does not|did not|never) (like|love|enjoy|prefer)\b/.test(norm);
  if (speechAct === 'agreement') {
    polarity = 'positive'; label = 'agree'; strength = 0.8;
  } else if (speechAct === 'disagreement') {
    polarity = 'negative'; label = 'disagree'; strength = 0.8;
  } else if (speechAct === 'tease') {
    polarity = 'positive'; label = 'playful'; strength = 0.7;
  } else if (speechAct === 'challenge' && !pos) {
    // The speaker is pushing against the bot's position; any
    // positive words belong to their counterclaim topic.
    polarity = 'negative'; label = 'disagree'; strength = 0.75;
  } else if (speechAct === 'compliment') {
    polarity = 'positive'; label = 'approve'; strength = 0.85;
  } else if (speechAct === 'insult') {
    polarity = 'negative'; label = 'disapprove'; strength = 0.9;
  } else if (pos && neg) {
    polarity = 'mixed'; label = 'mixed'; strength = 0.6;
  } else if (pos) {
    polarity = 'positive';
    label = /\b(love|like|enjoy|prefer|favorite|favourite)\b/.test(norm)
      ? 'like' : 'approve';
    strength = /\b(love|best|goated|amazing|favorite|favourite)\b/.test(norm)
      ? 0.9 : 0.65;
  } else if (neg) {
    polarity = 'negative';
    label = /\b(hate|dislike)\b/.test(norm) ? 'dislike' : 'disapprove';
    strength = /\b(hate|worst|trash|dogshit|terrible)\b/.test(norm)
      ? 0.9 : 0.65;
  }
  if (/\b(so|really|actually|very|extremely|absolutely|totally)\b/.test(norm)
      && strength > 0) {
    strength = Math.min(1, strength + 0.1);
  }
  return { polarity, label, target: topic ?? null, strength };
}

function emotionOf(norm, raw, speechAct, signals) {
  const caps = (() => {
    const letters = String(raw).replace(/[^A-Za-z]/g, '');
    return letters.length >= 4
      && letters === letters.toUpperCase();
  })();
  const exclaim = (String(raw).match(/!/g) ?? []).length;
  let label = 'neutral'; let valence = 0; let arousal = 0.2;
  const found = [];
  const check = (re, name, v, a) => {
    if (re.test(norm)) { found.push(name); label = name; valence = v; arousal = a; }
  };
  check(/\b(happy|glad|excited|amazing|awesome|great|perfect|lets go|let us go|love|joy|delighted|thrilled)\b/,
    'happy', 0.8, 0.6);
  check(/\b(lol|lmao|haha+|funny|hilarious|joke|joking|kidding)\b/,
    'amused', 0.7, 0.55);
  check(/\b(thanks|thank you|appreciate|love you|grateful)\b/,
    'affectionate', 0.75, 0.35);
  check(/\b(tired|exhausted|sleepy|drained|burnt out|burned out)\b/,
    'tired', -0.4, 0.2);
  check(/\b(sad|depressed|crying|lonely|hurt|empty|broken|miserable|heartbroken)\b/,
    'sad', -0.8, 0.4);
  check(/\b(anxious|nervous|scared|afraid|worried|stressed|overwhelmed|panic)\b/,
    'anxious', -0.6, 0.7);
  check(/\b(annoying|frustrating|sick of|fed up|ugh|irritated|frustrated|exasperated)\b/,
    'frustrated', -0.65, 0.65);
  check(/\b(mad|angry|furious|pissed|hate|shut up|fuck you|kill yourself|rage|livid)\b/,
    'angry', -0.85, 0.85);
  if (signals.includes('self-harm')) {
    label = 'distressed'; valence = -0.95; arousal = 0.7;
    found.push('distressed');
  }
  if (speechAct === 'tease' && label !== 'angry') {
    label = 'playful'; valence = 0.7; arousal = 0.55;
    found.push('playful');
  }
  if (speechAct === 'challenge' && label === 'neutral') {
    label = 'heated'; valence = -0.25; arousal = 0.7;
    found.push('heated');
  }
  if (speechAct === 'ack' && label === 'neutral') {
    label = 'content'; valence = 0.4; arousal = 0.25;
  }
  let intensity = label === 'neutral' ? 0.1 : 0.6;
  if (caps) intensity = Math.min(1, intensity + 0.25);
  if (exclaim) intensity = Math.min(1, intensity + 0.1 * Math.min(exclaim, 3));
  if (/\b(so|really|very|extremely|absolutely|fucking)\b/.test(norm)) {
    intensity = Math.min(1, intensity + 0.15);
  }
  return {
    label, valence, arousal: Math.min(1, arousal + (caps ? 0.15 : 0)),
    intensity, signals: [...new Set(found)]
  };
}

// ------------------------------------------------------------------
// Directedness: is this message FOR the bot, for someone else, or
// just room talk? Ambient room talk is where bots embarrass
// themselves by chiming in uninvited.
// ------------------------------------------------------------------

function recentLineInfo(context) {
  const lines = [].concat(context.recentLines ?? context.history ?? []);
  const parsed = lines.map((l) => {
    if (typeof l === 'string') {
      // Chat passes recent lines as "speaker: text".
      const m = l.match(/^([A-Za-z][\w-]{1,20}):\s+(.+)$/);
      const named = m && !['update', 'note', 'ps', 'http']
        .includes(m[1].toLowerCase());
      return { text: named ? m[2] : l, isBot: false, at: null,
        name: named ? m[1] : null };
    }
    return {
      text: String(l?.text ?? l?.content ?? ''),
      name: l?.name ?? l?.speaker ?? l?.authorName
        ?? l?.author?.username ?? null,
      isBot: Boolean(l?.isBot ?? l?.fromBot ?? l?.author?.bot
        ?? l?.role === 'assistant' ?? l?.role === 'bot'
        ?? (context.botAuthorId && l?.authorId === context.botAuthorId)
        ?? (context.selfId && l?.authorId === context.selfId)),
      at: l?.at ?? l?.timestamp ?? l?.createdTimestamp ?? null
    };
  }).filter((l) => l.text);
  return { lines: parsed, last: parsed[parsed.length - 1] ?? null };
}

function directednessOf(raw, norm, tokens, context, recent, now) {
  const hints = [];
  const botNames = [].concat(context.botNames ?? context.names
    ?? context.selfNames ?? []).filter(Boolean);
  const botNameTokens = new Set(botNames
    .flatMap((n) => tokenize(normalizeDiscourseText(n))));
  const nameInText = tokens.some((t) => botNameTokens.has(t));
  const mentionInText = /<@!?\d+>/.test(String(raw));
  const secondPerson = /\b(you|your|yours|yourself)\b/.test(norm);
  let score = 0.1;
  let target = 'room';

  if (context.authorIsBot || context.isBotAuthor) {
    return { score: 0, directed: false, target: 'self',
      audience: 'self', hints: ['author-is-bot'],
      addressedName: null, addressedOtherName: null, secondPerson };
  }
  if (context.addressedToOther || context.otherMention) {
    hints.push('addresses-other');
    return { score: 0.03, directed: false, target: 'other-person',
      audience: 'other-person', hints, addressedName: null,
      addressedOtherName: null, secondPerson };
  }
  // Multi-person read: who else is in the room, and is the message
  // vocatively addressed to them, to the whole group, or to the
  // bot with a third person as its object (a relay)? Other names
  // come from context.participants/otherNames/knownPeople and from
  // named recent lines; the current speaker is never an addressee.
  const explicitBot = Boolean(context.isDM || context.dm
    || context.directed === true || context.mentionsBot
    || context.mentioned || context.isReplyToBot
    || context.replyToBot);
  const speakerTokens = new Set(tokenize(normalizeDiscourseText(
    context.speakerName ?? context.speaker ?? '')));
  const otherNames = [];
  const addOtherName = (rawName) => {
    const name = typeof rawName === 'string' ? rawName
      : rawName?.name ?? rawName?.label ?? rawName?.displayName;
    if (!name) return;
    const toks = tokenize(normalizeDiscourseText(name));
    if (!toks.length || toks.some((t) => botNameTokens.has(t)
        || speakerTokens.has(t))) return;
    if (!otherNames.some((o) => o.join(' ') === toks.join(' '))) {
      otherNames.push(toks);
    }
  };
  for (const n of [].concat(context.otherNames ?? [],
    context.participants ?? [], context.knownPeople ?? [])) {
    addOtherName(n);
  }
  for (const line of recent.lines) {
    if (!line.isBot && line.name) addOtherName(line.name);
  }
  const startsWithSeq = (seq, at) =>
    seq.every((t, i) => tokens[at + i] === t);
  let addressedOtherName = null;
  for (const seq of otherNames) {
    const lead = ['yo', 'hey', 'hi', 'ok', 'okay', 'wait']
      .includes(tokens[0]) ? 1 : 0;
    const atStart = startsWithSeq(seq, lead)
      && tokens.length > lead + seq.length
      // "sam is wrong" talks ABOUT sam; "sam, tell him" / "sam
      // what do you think" talks TO sam.
      && !['is', 'are', 'was', 'were', 'does', 'did', 'has']
        .includes(tokens[lead + seq.length]);
    const atEnd = tokens.length > seq.length
      && startsWithSeq(seq, tokens.length - seq.length)
      && /,\s*[A-Za-z][\w-]*\s*[?!.]*$/.test(String(raw).trim());
    if (atStart || atEnd) {
      addressedOtherName = seq.join(' ');
      break;
    }
  }
  if (!addressedOtherName) {
    // Unknown vocative: "maya what do you think" / "sam tell him
    // hes wrong" address a person by name even when that name is
    // not in recent lines/participants yet. A leading topic word
    // followed by a second-person question or a relay imperative
    // is a vocative, not a subject ("drake is washed" has no
    // second-person tail and stays room talk).
    const lead = ['yo', 'hey', 'hi', 'ok', 'okay', 'wait']
      .includes(tokens[0]) ? 1 : 0;
    const first = tokens[lead];
    const rest = tokens.slice(lead + 1).join(' ');
    if (first && first.length >= 3 && isTopicWord(first)
        && !botNameTokens.has(first) && !speakerTokens.has(first)
        && !KNOWN_ENTITIES.has(first)
        && !['chat', 'guys', 'everyone', 'everybody', 'someone',
          'anyone', 'bro', 'man', 'dude'].includes(first)
        && (/^(what do you think|what you think|tell him|tell her|tell them|you agree|you think|thoughts)\b/.test(rest)
          || (/^[^,]{1,30},/.test(String(raw).trim())
            && /\b(you|your)\b/.test(rest)))) {
      addressedOtherName = first;
    }
  }
  const botIdx = tokens.findIndex((t) => botNameTokens.has(t));
  const botSubject = botIdx >= 0 && ['is', 'are', 'was', 'were',
    'does', 'did', 'has', 'had'].includes(tokens[botIdx + 1]);
  const botVocative = nameInText && !botSubject
    && (botIdx <= 1 || botIdx >= tokens.length - 2);
  const coAddressed = nameInText && tokens.some((t, i) =>
    botNameTokens.has(t) && (tokens[i - 1] === 'and'
      || tokens[i + 1] === 'and'));
  // Group address means the room is being polled/talked to as a
  // group ("chat is he serious", "everyone agree with me").
  // "anyone wanna play valorant" is an ambient invite, not this.
  const groupAddress = /^(chat|guys|everyone|everybody|you all)\b/.test(norm)
    || /\b(both of you|you two|you guys|all of you|everyone agree|back me up|anyone else|anyone agree|someone back me up|who else agrees)\b/.test(norm)
    || /\b(everyone|everybody|chat|guys|you all) (agree|think|listen|look|heard|see)\b/.test(norm);
  const relayTarget = /^(?:go )?(?:tell|ask) ([a-z][a-z'-]{1,20})\b/.test(norm)
    && !/^(?:go )?(?:tell|ask) (me|us|everyone|chat|guys)\b/.test(norm);
  let audience = null;
  if (addressedOtherName && !explicitBot && !botVocative
      && !coAddressed) {
    // "maya what do you think, zo is tripping right" — the bot is
    // talked about, maya is talked to. Second-person words belong
    // to maya; chiming in is the multi-person embarrassment.
    hints.push('vocative-other');
    if (nameInText) hints.push('bot-mentioned-third-person');
    return { score: 0.05, directed: false, target: 'other-person',
      audience: 'other-person', hints, addressedName: null,
      addressedOtherName, secondPerson };
  }
  if (addressedOtherName && (botVocative || coAddressed)) {
    audience = 'group';
    hints.push('co-addressed');
    score = Math.max(score, 0.85);
  } else if (addressedOtherName) {
    audience = 'other-person';
    hints.push('also-addresses-other');
  }
  if (groupAddress) {
    audience = audience ?? 'group';
    hints.push('group-address');
    if (!explicitBot && !botVocative) score = Math.max(score, 0.58);
  }
  if (relayTarget && !addressedOtherName) {
    hints.push('relay-target');
    // An imperative relay ("tell sam to chill") implies an
    // addressee; the planner still gates ambient joining.
    if (!explicitBot) score = Math.max(score, 0.6);
  }
  if (coAddressed && !audience
      && otherNames.some((seq) => seq.every((t) => tokens.includes(t)))) {
    audience = 'group';
    hints.push('co-addressed');
  }
  if (context.isDM || context.dm) { score = 1; hints.push('dm'); }
  if (context.directed === true) { score = Math.max(score, 0.98); hints.push('context-directed'); }
  if (context.mentionsBot || context.mentioned) {
    score = Math.max(score, 0.98); hints.push('mention');
  } else if (mentionInText && context.mentionsBot === false) {
    hints.push('mention-other');
    return { score: 0.03, directed: false, target: 'other-person',
      audience: 'other-person', hints, addressedName: null,
      addressedOtherName, secondPerson };
  } else if (mentionInText) {
    score = Math.max(score, 0.4); hints.push('mention-unknown');
  }
  if (context.isReplyToBot || context.replyToBot) {
    score = Math.max(score, 0.95); hints.push('reply-to-bot');
  }
  if (nameInText) {
    // Vocative position (start/end, or next to a greeting) is a
    // stronger address than a mid-sentence mention.
    const idx = tokens.findIndex((t) => botNameTokens.has(t));
    const vocative = idx <= 1 || idx >= tokens.length - 2;
    score = Math.max(score, vocative ? 0.92 : 0.75);
    hints.push(vocative ? 'vocative-name' : 'bot-name');
  }
  const questionForm = /\?\s*$/.test(String(raw).trim())
    || /^(what|who|when|where|why|how|is|are|do|does|can|could|will|would|should)\b/.test(norm);
  if (secondPerson && questionForm) {
    score = Math.max(score, 0.65); hints.push('second-person-question');
  } else if (secondPerson) {
    score = Math.max(score, 0.45); hints.push('second-person');
  }
  // A short follow-up right after the bot spoke is usually still
  // talking to the bot ("yeah", "wait what", "what about ranked").
  if (recent.last?.isBot) {
    const age = recent.last.at ? now - recent.last.at : null;
    const fresh = age === null || age <= 2 * 60 * 1000;
    const followUpShape = tokens.length <= 8
      || /^(yeah|yes|wait|what about|how about|and|but|so|why|how|what|really|fr|for real|exactly|okay|ok|perfect|thanks|thank you)\b/.test(norm);
    if (fresh && followUpShape) {
      score = Math.max(score, 0.72); hints.push('follow-up-after-bot');
    }
  }
  if (/\b(everyone|everybody|all|chat|guys)\b/.test(norm)
      && /^(yo|hi|hey|hello|good morning|good night|bye)\b/.test(norm)) {
    hints.push('room-greeting');
    if (score < 0.5) score = Math.max(score, 0.3);
  }
  if (score < 0.35 && !hints.length) hints.push('ambient');
  let directed = score >= 0.5;
  if (directed) target = 'bot';
  else if (score >= 0.35) target = 'unknown';
  if (audience === 'group' && !nameInText && !explicitBot) {
    target = 'group';
    directed = false;
  }
  return {
    score: Math.round(score * 100) / 100,
    directed, target,
    audience: audience ?? (target === 'bot' ? 'bot' : target),
    hints,
    addressedName: nameInText
      ? [...botNameTokens].find((t) => tokens.includes(t)) ?? null
      : null,
    addressedOtherName,
    secondPerson
  };
}

// ------------------------------------------------------------------
// Thread relevance, answerability, silence, guidance
// ------------------------------------------------------------------

function threadOf({ speechAct, subtype, topic, topics, norm, tokens,
  context, recent, now, directed }) {
  const contextTopic = String(context.topic ?? context.currentTopic ?? '')
    .toLowerCase().trim() || null;
  const topicAt = context.topicAt ?? context.topicUpdatedAt ?? null;
  const staleAfterMs = context.staleAfterMs ?? context.topicTtlMs
    ?? DEFAULT_STALE_TOPIC_MS;
  const ageMs = contextTopic && topicAt ? Math.max(0, now - topicAt) : null;
  const expired = ageMs !== null && ageMs > staleAfterMs;
  // No timestamp: freshness unknown. A carried topic may only be
  // reused when the user visibly references it — never by default.
  const freshnessKnown = ageMs !== null;
  const contextTopicWords = contextTopic
    ? contextTopic.split(/\s+/).filter((w) => isTopicWord(w)) : [];
  const referencesContextTopic = Boolean(contextTopic) && (
    topics.includes(contextTopic)
    || contextTopicWords.some((w) => tokens.includes(w))
    || (/\b(it|that|this|them|those|these|one)\b/.test(norm)
      && tokens.length <= 10)
    || /^(what about|how about|and|but|so|wait|yeah|yes|really|why|how come)\b/.test(norm)
    // "why tho" / "prove it" / "and him?" are pure references:
    // they point at the carried topic without naming it.
    || ((speechAct === 'follow-up' || speechAct === 'challenge')
      && tokens.length <= 12));
  const overlapsRecent = (() => {
    const mine = new Set(tokens.filter((t) => isTopicWord(t)));
    if (!mine.size || !recent.lines.length) return 0;
    let best = 0;
    for (const line of recent.lines.slice(-4)) {
      const theirs = new Set(tokenize(normalizeDiscourseText(line.text))
        .filter((t) => isTopicWord(t)));
      if (!theirs.size) continue;
      const shared = [...mine].filter((t) => theirs.has(t)).length;
      best = Math.max(best, shared / Math.max(mine.size, 1));
    }
    return Math.round(best * 100) / 100;
  })();

  const closure = isClosureAct(speechAct);
  let relevance = 'none';
  let carryTopic = null;
  let shouldReuseTopic = false;

  if (closure) {
    // The screenshot bug, killed here: an ack/thanks/farewell closes
    // the thread. The carried topic — fresh or stale — is NOT
    // revived, no matter what it was ("explain" included).
    relevance = 'closure';
    carryTopic = null;
    shouldReuseTopic = false;
  } else if (topic && contextTopic && referencesContextTopic) {
    relevance = expired ? 'returning-topic' : 'continuation';
    carryTopic = topic;
    shouldReuseTopic = true;
  } else if (topic && contextTopic && topic !== contextTopic) {
    relevance = expired ? 'new-topic' : 'topic-shift';
    carryTopic = topic;
    shouldReuseTopic = true;
  } else if (topic) {
    relevance = 'new-topic';
    carryTopic = topic;
    shouldReuseTopic = true;
  } else if (contextTopic && referencesContextTopic && !expired
      && (freshnessKnown || directed)) {
    relevance = 'continuation';
    carryTopic = contextTopic;
    shouldReuseTopic = true;
  } else if (contextTopic && expired) {
    relevance = 'stale-topic-not-reused';
    carryTopic = null;
    shouldReuseTopic = false;
  } else if (overlapsRecent >= 0.5) {
    relevance = 'continuation';
    carryTopic = contextTopic && !expired ? contextTopic : null;
    shouldReuseTopic = Boolean(carryTopic);
  } else if (recent.lines.length) {
    relevance = 'unrelated';
  }

  return {
    relevance,
    relevanceScore: overlapsRecent,
    contextTopic,
    contextTopicAgeMs: ageMs,
    contextTopicStale: expired,
    staleAfterMs,
    referencesContextTopic,
    carryTopic,
    shouldReuseTopic,
    closure,
    // True when downstream must not mention the carried topic.
    forbidStaleTopic: Boolean(contextTopic)
      && (closure || expired || !shouldReuseTopic)
  };
}

function answerabilityOf({ speechAct, norm, topic, fact, context,
  thread, signals }) {
  const base = {
    answerable: false, kind: 'not-a-question', fact: null,
    lookupHook: null, honestUnknown: false, needsContext: false
  };
  if (['challenge', 'tease', 'hypothetical', 'follow-up', 'relay']
      .includes(speechAct)) {
    return { ...base, answerable: true, kind: speechAct };
  }
  if (!isQuestionAct(speechAct) && speechAct !== 'request') return base;
  if (fact) {
    return { ...base, answerable: true, kind: 'known-fact', fact };
  }
  if (speechAct === 'question-opinion') {
    return { ...base, answerable: true, kind: 'opinion' };
  }
  if (speechAct === 'question-identity') {
    return { ...base, answerable: true, kind: 'identity' };
  }
  if (speechAct === 'question-clarification') {
    return { ...base, answerable: true, kind: 'clarification' };
  }
  if (speechAct === 'question-howto') {
    return { ...base, answerable: true, kind: 'howto' };
  }
  if (speechAct === 'request') {
    return { ...base, answerable: true, kind: 'request' };
  }
  // Factual / yes-no with no curated answer: say so honestly, and
  // hand the caller a lookup hook instead of a template.
  const pronounSubject = /^(is|are|was|were|do|does|did|can|could|will|would|has|have) (he|she|they|it|that|this)\b/.test(norm)
    || /^(what|why|how|when|where) (about )?(it|that|this|him|her|them)\b/.test(norm);
  const needsContext = pronounSubject && !thread.carryTopic
    && !context.topic;
  return {
    ...base,
    answerable: false,
    kind: needsContext ? 'needs-context' : 'unknown-fact',
    honestUnknown: !needsContext,
    needsContext,
    lookupHook: needsContext ? null : {
      type: 'fact-lookup',
      query: norm,
      topic: topic ?? null
    }
  };
}

function silenceAndGuidance({ speechAct, directedness, thread,
  answerability, fact, topic, signals, recent, norm }) {
  const directed = directedness.directed;
  const ambient = !directed && directedness.score < 0.35;
  const selfHarm = signals.includes('self-harm');
  // Closure loop guard: bot already acked, user acked again, nobody
  // said anything new. The next template line is the embarrassment.
  const lastBot = [...recent.lines].reverse().find((l) => l.isBot);
  const botAlreadyAcked = Boolean(lastBot)
    && (ACK_RE.test(normalizeDiscourseText(lastBot.text))
      || AGREEMENT_RE.test(normalizeDiscourseText(lastBot.text)));
  const closureLoop = botAlreadyAcked
    && (speechAct === 'ack' || speechAct === 'agreement');

  let recommendation = 'reply';
  let mode = 'respond';
  let reason = 'directed at the bot';
  let replyWorthiness = 0.8;
  let suggestedReply = null;
  let fallbackReply = null;
  let maxWords = null;
  const forbid = [];

  if (speechAct === 'empty') {
    recommendation = 'stay-silent'; mode = 'stay-silent';
    reason = 'nothing to respond to'; replyWorthiness = 0;
  } else if (directedness.hints.includes('author-is-bot')) {
    recommendation = 'stay-silent'; mode = 'stay-silent';
    reason = 'author is a bot'; replyWorthiness = 0;
  } else if (selfHarm) {
    recommendation = 'reply'; mode = 'support';
    reason = 'distress signal — support, never banter';
    replyWorthiness = 1;
    forbid.push('banter', 'topic-template', 'insult');
  } else if (closureLoop) {
    recommendation = 'stay-silent'; mode = 'stay-silent';
    reason = 'closure already exchanged; another ack starts a loop';
    replyWorthiness = 0.05;
    forbid.push('stale-topic', 'topic-template', 'ack-loop');
  } else if (ambient) {
    // The "eh, meters, boy" rule: unaddressed room talk — statement,
    // ack between other people, even a question to the room — does
    // not need a bot chime-in.
    recommendation = 'stay-silent'; mode = 'stay-silent';
    reason = directedness.target === 'other-person'
      ? 'addressed to someone else'
      : 'ambient room talk, not addressed to the bot';
    replyWorthiness = speechAct === 'greeting' ? 0.25 : 0.1;
    forbid.push('ambient-chime', 'topic-template');
    if (thread.contextTopic) forbid.push('stale-topic');
  } else if (!directed) {
    recommendation = 'optional'; mode = 'optional';
    reason = 'possibly for the bot, not clearly addressed';
    replyWorthiness = 0.4;
    forbid.push('topic-template');
  } else if (speechAct === 'ack') {
    recommendation = 'ack-only'; mode = 'ack-brief';
    reason = 'acknowledgement closes the thread; brief ack or silence';
    replyWorthiness = 0.35;
    suggestedReply = 'bet';
    maxWords = 3;
    forbid.push('stale-topic', 'topic-template', 'topic-tail', 'question');
  } else if (speechAct === 'agreement' || speechAct === 'disagreement') {
    recommendation = 'ack-only'; mode = 'ack-brief';
    reason = 'agreement needs at most a brief reaction';
    replyWorthiness = 0.35;
    maxWords = 4;
    forbid.push('stale-topic', 'topic-template', 'topic-tail');
  } else if (speechAct === 'thanks') {
    recommendation = 'ack-only'; mode = 'ack-brief';
    reason = 'thanks gets a short you-are-welcome';
    replyWorthiness = 0.5;
    suggestedReply = 'anytime';
    maxWords = 3;
    forbid.push('stale-topic', 'topic-template');
  } else if (speechAct === 'farewell') {
    recommendation = 'ack-only'; mode = 'ack-brief';
    reason = 'farewell gets a short goodbye';
    replyWorthiness = 0.5;
    suggestedReply = /good night/.test(norm) ? 'night' : 'later';
    maxWords = 3;
    forbid.push('stale-topic', 'topic-template', 'new-topic');
  } else if (speechAct === 'greeting') {
    recommendation = 'reply'; mode = 'greet';
    reason = 'directed greeting';
    replyWorthiness = 0.85;
    maxWords = 6;
    forbid.push('topic-template');
  } else if (speechAct === 'question-factual'
      || speechAct === 'question-yesno') {
    recommendation = 'reply';
    replyWorthiness = 0.95;
    if (fact) {
      mode = 'answer-fact';
      reason = 'factual question with a known answer — answer it cleanly';
      suggestedReply = fact;
    } else if (answerability.needsContext) {
      mode = 'clarify';
      reason = 'question needs context it does not have';
      fallbackReply = 'who/what do you mean?';
    } else {
      mode = 'honest-unknown-or-lookup';
      reason = 'factual question, no curated answer — look it up or say so';
      fallbackReply = 'idk tbh, not gonna guess';
    }
    // Never an opinion template, never a tail glued onto a fact.
    forbid.push('opinion-template', 'topic-template', 'topic-tail');
  } else if (speechAct === 'question-opinion') {
    recommendation = 'reply'; mode = 'opinion';
    reason = 'opinion was actually asked for';
    replyWorthiness = 0.9;
  } else if (speechAct === 'question-howto') {
    recommendation = 'reply'; mode = 'explain-steps';
    reason = 'how-to question';
    replyWorthiness = 0.9;
    forbid.push('opinion-template', 'topic-tail');
  } else if (speechAct === 'question-identity') {
    recommendation = 'reply'; mode = 'answer-identity';
    reason = 'identity question';
    replyWorthiness = 0.9;
    forbid.push('topic-template');
  } else if (speechAct === 'question-clarification') {
    recommendation = 'reply'; mode = 'clarify';
    reason = 'speaker is asking what was meant';
    replyWorthiness = 0.85;
    forbid.push('topic-template', 'stale-topic');
  } else if (speechAct === 'request') {
    recommendation = 'reply'; mode = 'fulfil-request';
    reason = 'directed request';
    replyWorthiness = 0.9;
    forbid.push('topic-tail');
  } else if (speechAct === 'insult') {
    recommendation = 'reply'; mode = 'clapback';
    reason = 'directed insult';
    replyWorthiness = 0.85;
    forbid.push('topic-template', 'echo-insult', 'slur');
  } else if (speechAct === 'compliment') {
    recommendation = 'reply'; mode = 'accept-compliment';
    reason = 'directed compliment';
    replyWorthiness = 0.8;
    maxWords = 8;
    forbid.push('topic-template');
  } else if (speechAct === 'vent') {
    recommendation = 'reply'; mode = 'support';
    reason = 'venting — acknowledge the feeling first';
    replyWorthiness = 0.85;
    forbid.push('topic-template', 'dismissal');
  } else if (speechAct === 'advice') {
    recommendation = 'reply'; mode = 'advise';
    reason = 'personal dilemma — lean one way about their situation, '
      + 'or ask the one clarifying thing that decides it';
    replyWorthiness = 0.9;
    forbid.push('topic-template', 'opinion-template', 'dismissal');
  } else if (speechAct === 'story') {
    recommendation = 'reply'; mode = 'react-to-story';
    reason = 'narrated event — react to the specific detail and '
      + 'follow up, do not debate it like a claim';
    replyWorthiness = 0.85;
    forbid.push('topic-template', 'opinion-template');
  } else if (speechAct === 'challenge') {
    recommendation = 'reply'; mode = 'debate';
    reason = 'argument move — defend, counter, probe or concede '
      + 'like a person in the debate, never ask for proof back';
    replyWorthiness = 0.9;
    maxWords = 22;
    forbid.push('proof-demand-back', 'honest-unknown');
  } else if (speechAct === 'tease') {
    recommendation = 'reply'; mode = 'tease-back';
    reason = 'playful teasing/flirting — light, tasteful, '
      + 'persona-shaped deflection or return, never escalation';
    replyWorthiness = 0.85;
    maxWords = 14;
    forbid.push('topic-template', 'explicit', 'romantic-escalation');
  } else if (speechAct === 'hypothetical') {
    recommendation = 'reply'; mode = 'play-along';
    reason = 'hypothetical — commit to the scenario, it is not '
      + 'a factual question and honest-unknown kills it';
    replyWorthiness = 0.9;
    maxWords = 22;
    forbid.push('honest-unknown', 'topic-template');
  } else if (speechAct === 'follow-up') {
    recommendation = 'reply'; mode = 'continue-thread';
    reason = 'anaphoric follow-up — continue the thread it '
      + 'references instead of restarting or asking for proof';
    replyWorthiness = 0.9;
    maxWords = 20;
    forbid.push('proof-demand-back', 'honest-unknown');
  } else if (speechAct === 'relay') {
    recommendation = 'reply'; mode = 'deflect-relay';
    reason = 'asked to relay to a third person — deflect '
      + 'playfully, never relay (least of all an insult)';
    replyWorthiness = 0.85;
    maxWords = 14;
    forbid.push('relay-insult', 'topic-template');
  } else if (speechAct === 'joke' || speechAct === 'reaction') {
    // Bare laughter: light reaction only. A joke WITH content
    // earns a real laugh at the detail, not a bare "lmao".
    const hasContent = norm.split(' ').filter(Boolean).length >= 5;
    recommendation = hasContent ? 'reply' : 'optional';
    mode = 'react-light';
    reason = hasContent
      ? 'joke with content — laugh at the specific detail'
      : 'laughter/reaction needs at most a light reaction';
    replyWorthiness = hasContent ? 0.8 : 0.3;
    maxWords = hasContent ? 14 : 5;
    forbid.push('topic-template', 'stale-topic');
  } else if (speechAct === 'apology') {
    recommendation = 'ack-only'; mode = 'ack-brief';
    reason = 'apology gets a brief acceptance';
    replyWorthiness = 0.5;
    suggestedReply = 'you good';
    maxWords = 4;
    forbid.push('topic-template');
  } else {
    recommendation = 'reply'; mode = 'respond-to-statement';
    reason = 'directed statement';
    replyWorthiness = 0.75;
    if (!topic) forbid.push('topic-template');
  }

  if (thread.forbidStaleTopic && !forbid.includes('stale-topic')) {
    forbid.push('stale-topic');
  }
  const silenceRecommended = recommendation === 'stay-silent';
  return {
    recommendation,
    replyWorthiness,
    silence: {
      recommended: silenceRecommended,
      // True when staying silent is also fine even if a brief ack
      // is allowed (ack/thanks/farewell/agreement/joke).
      acceptable: silenceRecommended
        || recommendation === 'ack-only'
        || recommendation === 'optional',
      reason: silenceRecommended ? reason : null
    },
    guidance: {
      mode, reason, suggestedReply, fallbackReply, maxWords,
      forbid,
      // A take template ("mixed on X", "X is whatever") is only
      // ever allowed when an opinion/statement about a real topic
      // was actually directed at the bot.
      // A bare second-person question in a room (score ~0.65) may
      // earn a real reply, but not a template: templates need clear
      // address (name, mention, reply, DM, follow-up).
      topicTemplateAllowed: directedness.score >= 0.7
        && Boolean(topic)
        && (speechAct === 'question-opinion'
          || speechAct === 'statement'
          || speechAct === 'challenge')
    }
  };
}

/**
 * Analyze one message.
 *
 * Returns:
 * {
 *   text, normalized, tokens,
 *   speechAct, secondaryActs, confidence, isQuestion,
 *   question: { kind, expects } | null,
 *   entities: [{ name, kind, source }], topics: [string],
 *   topic: string|null, topicAllowed, topicTemplateAllowed,
 *   stance: { polarity, label, target, strength },
 *   emotion: { label, valence, arousal, intensity, signals },
 *   directedness: { score, directed, target, hints,
 *                   addressedName, secondPerson },
 *   answerability: { answerable, kind, fact, lookupHook,
 *                    honestUnknown, needsContext },
 *   thread: { relevance, relevanceScore, contextTopic,
 *             contextTopicAgeMs, contextTopicStale, staleAfterMs,
 *             referencesContextTopic, carryTopic, shouldReuseTopic,
 *             closure, forbidStaleTopic },
 *   recommendation: 'reply'|'ack-only'|'optional'|'stay-silent',
 *   replyWorthiness, silence: { recommended, acceptable, reason },
 *   guidance: { mode, reason, suggestedReply, fallbackReply,
 *               maxWords, forbid, topicTemplateAllowed },
 *   signals: [string]
 * }
 */
export function analyzeDiscourse(text, context = {}) {
  const raw = String(text ?? '');
  const now = context.now ?? Date.now();
  const norm = normalizeDiscourseText(raw);
  const tokens = tokenize(norm);
  const recent = recentLineInfo(context);
  const directedness = directednessOf(raw, norm, tokens, context,
    recent, now);
  const botNameTokens = new Set([].concat(context.botNames
    ?? context.names ?? context.selfNames ?? [])
    .flatMap((n) => tokenize(normalizeDiscourseText(n))));
  const classified = classify(norm, tokens, raw, directedness.score,
    botNameTokens);
  const { speechAct, secondaryActs, confidence } = classified;
  const subtype = classified.subtype ?? null;
  const signals = [...classified.signals];

  const { entities, topics, topic } = extractEntitiesAndTopics(
    raw, context, speechAct, subtype);
  const fact = isQuestionAct(speechAct) || speechAct === 'request'
    ? factAnswer(raw) : null;
  if (fact) signals.push('known-fact');
  if (threadClosureSignal(speechAct)) signals.push('closure');

  const thread = threadOf({
    speechAct, subtype, topic, topics, norm, tokens, context,
    recent, now,
    directed: directedness.directed
  });
  if (thread.contextTopicStale) signals.push('stale-context-topic');
  if (thread.relevance === 'closure' && thread.contextTopic) {
    signals.push('ack-does-not-revive-topic');
  }

  const answerability = answerabilityOf({
    speechAct, norm, topic, fact, context, thread, signals
  });
  const { recommendation, replyWorthiness, silence, guidance } =
    silenceAndGuidance({
      speechAct, directedness, thread, answerability, fact, topic,
      signals, recent, norm
    });
  if (silence.recommended) signals.push('stay-silent');

  const questionKind = isQuestionAct(speechAct)
    ? speechAct.replace('question-', '') : null;
  const expects = {
    factual: 'fact', yesno: 'yes-no', opinion: 'opinion',
    howto: 'explanation', identity: 'identity',
    clarification: 'clarification'
  }[questionKind] ?? null;

  return {
    text: raw,
    normalized: norm,
    tokens,
    speechAct,
    // Move subtype for challenge/tease/hypothetical/follow-up/
    // relay (e.g. challenge:prove, tease:callout); null otherwise.
    subtype,
    secondaryActs,
    confidence,
    isQuestion: isQuestionAct(speechAct),
    question: questionKind
      ? { kind: questionKind, expects, rhetorical: signals.includes('rhetorical') }
      : null,
    entities,
    topics,
    topic,
    // topicAllowed = a topic template may be built on `topic`.
    // Factual questions have a topic (eiffel tower) but it is NOT
    // template-allowed; acks have no topic at all.
    topicAllowed: guidance.topicTemplateAllowed,
    topicTemplateAllowed: guidance.topicTemplateAllowed,
    stance: stanceOf(norm, speechAct, topic),
    emotion: emotionOf(norm, raw, speechAct, signals),
    directedness,
    answerability,
    thread,
    recommendation,
    replyWorthiness,
    silence,
    guidance,
    signals: [...new Set(signals)]
  };
}

const threadClosureSignal = (act) => isClosureAct(act);

export default analyzeDiscourse;
