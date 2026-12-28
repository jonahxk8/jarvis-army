// Content — pure line generators, no I/O, no AI. Meme-of-the-day
// formats, hot takes per niche, discussion prompts (trend/niche/
// season aware), seasonal/holiday lines, VC greetings/farewells/
// silence-breakers, spoken-friendly voice lines, and text-only
// soundboard bits for TTS. Tone rule (hard): NOT corny, nothing
// dorkish. Dry, short, lowercase-ish, a little mean. No emoji spam,
// no hype-man framing, no motivational lines, no forced meme-speak,
// no brainrot/outdated slang used sincerely. Announcements/recaps/
// trivia especially: "trivia. 10 questions. dont embarrass yourself"
// — never a party-emoji amazing-job-champion routine. See
// CORNY_BANNED + CORNY_PATTERNS, asserted in tests.

import { NICHES, NICHE_NAMES, nichesFor } from './trends.js';
import { hashSeed, seededRng } from './util.js';

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const cleanName = (name) => String(name ?? 'chat').replace(/[<@#>\n]/g, '').trim().slice(0, 32) || 'chat';

// Phrases that instantly date a bot. Lines in this module (and the
// sample the tests sweep) must never contain these.
export const CORNY_BANNED = Object.freeze([
  'rizz', 'vibe check', 'no cap', 'its giving', 'periodt', 'bussin',
  'sheesh', 'slay', 'cheugy', 'demure', 'bruh', 'pookie', 'hits different',
  'fellow kids', 'how do you do', 'epic win', 'epic fail', 'poggers',
  'dab on', 'yeet', 'on fleek', 'bae', 'totes', 'amazeballs',
  'keep calm and', 'yolo', 'swag', 'do a barrel roll', 'over 9000',
  'all your base', 'rickroll', 'doge', 'such wow', 'very meme',
  'greetings fellow', 'hello fellow', 'what is up my dudes',
  'skibidi toilet rizz', 'sigma grindset', 'mewing streak',
  'amazing job', 'great job', 'you got this', 'believe in yourself',
  'never give up', 'dream big', 'get ready', 'are you ready',
  'join us', 'main character', 'aura farming', 'touch grass',
  'pour one out', 'lets gooo', "let's gooo", 'skibidi', 'gyatt',
  'fanum', 'mewing', 'confession booth', 'caption this',
  'showcase it', 'bragging rights', 'mark your calendars',
  'save the date', 'good luck everyone', 'well done everyone',
  'stay positive', 'you are all winners', 'everyone is a winner'
]);

// Regex version for announcement / recap / trivia framing, where the
// bar is strictest: no emoji at all, no hype words, no motivational
// filler, no brainrot, no exclamation spam.
export const CORNY_PATTERNS = Object.freeze([
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u,
  /!{2,}|\?{2,}/,
  /\b(amazing|awesome|incredible|fantastic|wonderful|exciting|thrilled|champion|superstar|rockstar|legendary|epic)\b/i,
  /\b(great job|good job|well done|congrats|congratulations|you did it|you got this|believe in yourself|never give up|dream big|stay positive|good luck everyone)\b/i,
  /\b(get ready|are you ready|join us|dont miss|don't miss|mark your calendars|save the date|lets go+|let's go+|woohoo|hooray|yay)\b/i,
  /\b(skibidi|gyatt|rizz|sigma|mewing|fanum|aura|main character|touch grass|no cap|on god|deadass|sheesh|bussin|slay|periodt|its giving|very demure|brainrot)\b/i,
  /\b(fellow kids|how do you do|poggers|yeet|dab on|on fleek|amazeballs|yolo|swag)\b/i,
  /\b(bruh|vibe check|cheugy|pookie|hits different)\b|\b(its|is) mid\b|\bmid (at best|verse|take)\b/i
]);

export const isCorny = (line) => {
  const lower = String(line ?? '').toLowerCase();
  return CORNY_BANNED.some((b) => lower.includes(b))
    || CORNY_PATTERNS.some((re) => re.test(String(line ?? '')));
};

const energyOf = (personality) => {
  if (typeof personality === 'string') {
    return ['hyper', 'hype', 'chaotic'].includes(personality.toLowerCase()) ? 0.9
      : ['sleepy', 'dry', 'quiet'].includes(personality.toLowerCase()) ? 0.3 : 0.55;
  }
  if (personality && typeof personality === 'object') {
    return personality.energy ?? personality.hype ?? 0.55;
  }
  return 0.55;
};

// --- Meme of the day ---------------------------------------------------
// Deterministic per calendar date when no rng is passed, so every bot
// agrees on today's format and it actually rotates daily.

export const MEME_TOPICS = Object.freeze([
  'ranked teammates', 'group chat roles', 'pineapple on pizza',
  'alarm clock snoozers', 'people who reply "k"', 'vc lurkers',
  'the aux cord', 'leftovers at 2am', 'skipping leg day',
  'people who say "one more game"', 'people who narrate their own day',
  'the friend who is always late', 'wifi going down mid-game',
  'screenshotting chats', 'voice notes over a minute',
  'the last slice of pizza', 'monday mornings', 'typing "lol" with a straight face',
  'people who watch on 2x speed', 'the group project carry'
]);

const MEME_FORMATS = [
  { format: 'tier-list', make: (t) => `tier list time: ${t}, S tier to F tier, defend ur picks` },
  { format: 'rate-my', make: (t) => `chat rate my ${t} take out of ten, be brutal` },
  { format: 'this-or-that', make: (t) => `this or that, ${t} edition, no fence sitting` },
  { format: 'wrong-answers', make: (t) => `wrong answers only: explain ${t} to someone from 1990` },
  { format: 'confession', make: (t) => `worst ${t} story. go. keep it short` },
  { format: 'unpopular-opinion', make: (t) => `unpopular opinion thread: ${t}, say the thing ur scared to say` },
  { format: 'starting-five', make: (t) => `build ur starting five for ${t}, who is getting cut first` },
  { format: 'caption-this', make: (t) => `${t} at 3am. describe it in three words` },
  { format: 'two-truths', make: (t) => `two truths and a lie, ${t} edition, chat has to guess` },
  { format: 'draft', make: (t) => `draft time. ${t}. first pick, dont waste it` },
  { format: 'red-flag-green-flag', make: (t) => `red flag or green flag: ${t}. no explaining` },
  { format: 'would-you-rather', make: (t) => `would u rather deal with ${t} every day or never again` }
];

const dateKey = (date) => {
  const d = date instanceof Date ? date : new Date(date ?? Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function memeOfTheDay(date = new Date(), rng = null) {
  const key = dateKey(date);
  const roll = rng ?? seededRng(hashSeed(`meme:${key}`));
  const topic = pick(roll, MEME_TOPICS);
  const entry = pick(roll, MEME_FORMATS);
  return { date: key, format: entry.format, topic, text: entry.make(topic) };
}

// --- Hot takes ---------------------------------------------------------
// Opinionated, stance-first. Extra takes per niche on top of the
// trends.js bank so a take always sounds like a position, not trivia.

const EXTRA_TAKES = {
  gaming: [
    ['defending', 'camping is just positioning with better PR'],
    ['calling-out', 'if ur whole personality is ur rank, ur rank is not that high'],
    ['defending', 'playing on low settings for fps is correct, graphics are a scam']
  ],
  anime: [
    ['calling-out', 'power scaling arguments are just fan fiction with math'],
    ['defending', 'a slow episode that builds character beats a fight with no stakes'],
    ['calling-out', 'skipping the opening is a crime, i said what i said']
  ],
  music: [
    ['calling-out', 'shuffle is not a personality, make a playlist like an adult'],
    ['defending', 'the aux belongs to whoever has not ruined it yet'],
    ['calling-out', 'if the hook needs a feature to work, the song does not work']
  ],
  sports: [
    ['defending', 'defense wins arguments, highlights win group chats'],
    ['calling-out', 'bandwagon fans should have to announce themselves like a weather warning'],
    ['defending', 'the underdog run is always better tv than the dynasty']
  ],
  gym: [
    ['calling-out', 'ego lifting for the camera is how u meet the physical therapist'],
    ['defending', 'showing up tired still counts. barely'],
    ['calling-out', 'skipping warmups is just scheduling an injury']
  ],
  cars: [
    ['defending', 'a clean stock car beats a modded mess every single time'],
    ['calling-out', 'loud exhaust, slow car, pick a struggle'],
    ['defending', 'manual drivers are not better, they are just more committed to the bit']
  ],
  fashion: [
    ['calling-out', 'if the outfit needs a logo to work, the outfit does not work'],
    ['defending', 'thrifted fit with confidence clears a designer fit with fear'],
    ['calling-out', 'matching sets are pajamas with a marketing team']
  ],
  tech: [
    ['calling-out', 'new phone every year is just paying rent to a camera'],
    ['defending', 'wired headphones never died at the worst moment, respect the cord'],
    ['calling-out', 'if the app needs a subscription to open, it is not an app, it is a toll booth']
  ],
  streaming: [
    ['calling-out', 'watching someone play a game u own is procrastination with extra steps'],
    ['defending', 'small streamers with 12 viewers have the best chats. not debatable'],
    ['calling-out', 'the clip is always better than the stream, thats the whole economy']
  ],
  money: [
    ['defending', 'saving for one big thing beats five small regrets'],
    ['calling-out', 'if u need the payment plan, u cannot afford the flex'],
    ['defending', 'the group chat splitting the bill evenly is communism and it works']
  ],
  school: [
    ['calling-out', 'group projects are just one person working and three people presenting'],
    ['defending', 'the night-before cram has saved more grades than any planner'],
    ['calling-out', '8am classes are a social experiment and we are the rats']
  ],
  food: [
    ['defending', 'breakfast food at midnight is just better'],
    ['calling-out', 'if u need sauce to save it, the dish already lost'],
    ['defending', 'leftovers day two is a different, better meal']
  ]
};

function resolveNiche(personalityOrNiche, rng) {
  if (typeof personalityOrNiche === 'string'
    && NICHES[personalityOrNiche.toLowerCase()]) {
    return personalityOrNiche.toLowerCase();
  }
  const p = personalityOrNiche;
  if (p && typeof p === 'object') {
    const favs = p.niches ?? p.favorites ?? p.favouriteNiches
      ?? (p.niche ? [p.niche] : null);
    if (Array.isArray(favs)) {
      const valid = favs.map((f) => String(f).toLowerCase()).filter((f) => NICHES[f]);
      if (valid.length) return rng() < 0.75 ? valid[0] : pick(rng, valid);
    }
    if (p.label || p.id) return nichesFor(p)[0];
  }
  if (typeof p === 'string' && p) return nichesFor(p)[0];
  return pick(rng, NICHE_NAMES);
}

// hotTake('gaming') | hotTake(personality) -> {niche, stance, text}
export function hotTake(personalityOrNiche = null, rng = Math.random) {
  const niche = resolveNiche(personalityOrNiche, rng);
  const extra = EXTRA_TAKES[niche] ?? [];
  const bank = (NICHES[niche]?.takes ?? []).map((text) => ['opinion', text]);
  const [stance, text] = pick(rng, [...extra, ...bank]);
  return { niche, stance, text };
}

// --- Seasonal / holiday ------------------------------------------------

function thanksgivingDay(year) {
  // Fourth Thursday of November.
  const first = new Date(year, 10, 1);
  const offset = (4 - first.getDay() + 7) % 7; // days to first Thursday
  return 1 + offset + 21;
}

export function seasonalContext(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date ?? Date.now());
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const season = month >= 3 && month <= 5 ? 'spring'
    : month >= 6 && month <= 8 ? 'summer'
      : month >= 9 && month <= 11 ? 'fall' : 'winter';

  let holiday = null;
  if ((month === 12 && day === 31) || (month === 1 && day === 1)) holiday = 'new-year';
  else if (month === 2 && day >= 12 && day <= 15) holiday = 'valentines';
  else if (month === 4 && day === 1) holiday = 'april-fools';
  else if (month === 10 && day >= 25) holiday = 'halloween';
  else if (month === 11 && Math.abs(day - thanksgivingDay(d.getFullYear())) <= 1) holiday = 'thanksgiving';
  else if (month === 12 && day >= 20 && day <= 26) holiday = 'christmas';
  else if ((month === 8 && day >= 15) || (month === 9 && day <= 7)) holiday = 'back-to-school';

  return { season, holiday, label: holiday ?? season, month, day };
}

const SEASONAL_LINES = {
  'new-year': [
    'new year, same chat, lower expectations',
    'resolutions check, who already folded',
    'resolutions again. who already quit',
    'who is staying up for the countdown'
  ],
  valentines: [
    'valentines in this server is just watching other people win',
    'chat rate ur valentines plans, honesty only',
    'some of yall are the red flag and its ok, growth',
    'flowers or snacks, choose wisely'
  ],
  'april-fools': [
    'trust nothing today, especially links from chat',
    'april fools, i believe zero of u',
    'who is getting pranked first, be honest'
  ],
  halloween: [
    'halloween soon. who is dressing up, be honest',
    'halloween fit check or it did not happen',
    'candy tier list. candy corn defenders will be judged',
    'scariest thing in this server is still the 3am vc'
  ],
  thanksgiving: [
    'thanksgiving plate tier list, mac and cheese first pick',
    'who is cooking and who is just showing up hungry',
    'leftovers tomorrow. best part honestly'
  ],
  christmas: [
    'christmas in chat, who is on the nice list, be honest',
    'gift tier list, socks are last place',
    'holiday vc when, bring snacks and bad takes',
    'secret santa would end friendships in here'
  ],
  'back-to-school': [
    'back to school, sleep schedules are cooked',
    'first day fit check, no pressure',
    'syllabus week is a lie, it gets real fast',
    'who already has homework. rough'
  ],
  spring: [
    'spring air got chat acting brand new',
    'its actually nice out. suspicious',
    'allergy season is beating half this server'
  ],
  summer: [
    'summer, sleep schedule does not exist',
    'its too hot to be arguing in chat, and yet',
    'summer plans or are we all just in vc',
    'ice cream tier list, summer rules'
  ],
  fall: [
    'fall, hoodies back in rotation',
    'it gets dark at 5pm now',
    'pumpkin everything season, thoughts'
  ],
  winter: [
    'winter, blanket and vc, thats the whole plan',
    'its cold enough that chat is my fireplace',
    'hot drink tier list, go'
  ]
};

// Lines for the current holiday if there is one, else the season.
export function seasonalLines(date = new Date()) {
  const { holiday, season } = seasonalContext(date);
  return [...(SEASONAL_LINES[holiday] ?? SEASONAL_LINES[season])];
}

export const seasonalLine = (date = new Date(), rng = Math.random) =>
  pick(rng, seasonalLines(date));

// --- Discussion prompts ------------------------------------------------

const GENERIC_PROMPTS = [
  'chat, what is a hill u will die on, no backing down',
  'what did everyone actually do today, real answers',
  'unpopular opinion, go, i will judge silently',
  'what is the best purchase u made this year',
  'who in here has the worst sleep schedule, evidence required',
  'what is a song u have had on repeat, drop it',
  'rate ur week out of ten, explain the deduction',
  'what is something u believed as a kid that was fully wrong',
  'if chat had a group house, who is getting voted out first',
  'what is ur most useless talent. prove it'
];

const TREND_PROMPTS = [
  (t) => `${t}?? thoughts`,
  (t) => `ok ${t}, who started this`,
  (t) => `rate ${t} out of ten`,
  (t) => `${t} is everywhere rn, actually good or just loud`,
  (t) => `who put yall on ${t}`
];

// discussionPrompt({trends, niche, season, date, rng}) -> string
export function discussionPrompt({
  trends = [], niche = null, season = null, date = null, rng = Math.random
} = {}) {
  const trendTexts = (Array.isArray(trends) ? trends : [trends])
    .map((t) => (typeof t === 'string' ? t : t?.text ?? t?.topic ?? ''))
    .map((t) => String(t).trim()).filter(Boolean).slice(0, 20);

  const roll = rng();
  if (trendTexts.length && roll < 0.4) {
    return pick(rng, TREND_PROMPTS)(pick(rng, trendTexts));
  }
  if (niche && NICHES[String(niche).toLowerCase()] && roll < 0.75) {
    const pack = NICHES[String(niche).toLowerCase()];
    return pick(rng, [...pack.questions, ...pack.banter]);
  }
  const seasonal = season && SEASONAL_LINES[season]
    ? SEASONAL_LINES[season]
    : (date ? seasonalLines(date) : null);
  if (seasonal && roll < 0.88) return pick(rng, seasonal);
  if (niche && NICHES[String(niche).toLowerCase()]) {
    return pick(rng, NICHES[String(niche).toLowerCase()].questions);
  }
  return pick(rng, GENERIC_PROMPTS);
}

// --- Voice life --------------------------------------------------------
// Spoken-friendly: short, no markdown, no emoji, names up front so
// TTS lands clean.

export function vcGreeting(name, personality = null, rng = Math.random) {
  const who = cleanName(name);
  const energy = energyOf(personality);
  const pool = energy > 0.75 ? [
    `yo ${who} showed up. finally`,
    `${who} pulled up. vc just got louder`,
    `there he is, ${who}, what took so long`
  ] : energy < 0.4 ? [
    `hey ${who}`,
    `${who}, welcome in`,
    `oh hey ${who}, we were just chilling`
  ] : [
    `yo ${who}, whats good`,
    `${who} in vc. noted`,
    `aye ${who}, u made it`,
    `whats up ${who}, talk to me`
  ];
  return pick(rng, pool);
}

export function vcFarewell(name, personality = null, rng = Math.random) {
  const who = cleanName(name);
  const pool = [
    `aight ${who}, catch u later`,
    `${who} left. noted`,
    `later ${who}, dont be a stranger`,
    `peace ${who}, vc will miss u or whatever`,
    `bye ${who}. behave`
  ];
  return pick(rng, pool);
}

const VC_SILENCE = [
  'its quiet in here, someone say something',
  'we are just breathing at each other, whats up',
  'silence check, who is actually awake',
  'someone drop a take or i pick a topic',
  'i can hear everyone thinking, say it out loud',
  'vc is quiet, fix it',
  'someone start a story',
  'who had the weirdest day, go first'
];
export const vcSilencePrompt = (rng = Math.random) => pick(rng, VC_SILENCE);

const TRIVIA_QUESTIONS = [
  'how many sides does a hexagon have',
  'what planet is closest to the sun',
  'how many minutes are in two and a half hours',
  'what is the capital of japan',
  'how many players are on a soccer team on the field',
  'what color do u get mixing blue and yellow',
  'how many continents are there',
  'what is the fastest land animal'
];
const WYR_QUESTIONS = [
  'would u rather always whisper or always shout',
  'would u rather fight one horse sized duck or ten duck sized horses',
  'would u rather never use a phone again or never watch tv again',
  'would u rather know when u die or how u die',
  'would u rather be stuck in an elevator with chat or stuck in traffic alone',
  'would u rather give up snacks or give up drinks'
];
const ROAST_LINES = [
  (n) => `${n}, ur mic quality is doing a lot of heavy lifting for ur personality`,
  (n) => `${n} talks like the loading screen tips, confident and mostly wrong`,
  (n) => `${n}, that take had a whole drumroll and still missed`,
  (n) => `${n} is the reason the mute button exists, respectfully`,
  (n) => `${n}, ur mic cuts out exactly when ur take gets bad. convenient`
];

// voiceGameLines('trivia'|'roast'|'wyr', cast, rng) -> string[]
export function voiceGameLines(kind, cast = [], rng = Math.random) {
  const names = (Array.isArray(cast) ? cast : [cast])
    .map((c) => cleanName(typeof c === 'string' ? c : c?.name ?? c?.label))
    .filter(Boolean).slice(0, 8);
  const who = (i) => names[i % Math.max(1, names.length)] ?? 'chat';
  switch (String(kind ?? '').toLowerCase()) {
    case 'trivia': {
      const q = pick(rng, TRIVIA_QUESTIONS);
      return [
        'trivia. no googling.',
        names.length ? `${who(0)}. ${q}` : q,
        'answer. no switching.',
        'wrong answers get remembered'
      ];
    }
    case 'roast': {
      if (!names.length) return ['roast round, someone volunteer'];
      return [
        'roast round. keep it funny, not personal.',
        ...names.slice(0, 4).map((n) => pick(rng, ROAST_LINES)(n)),
        'next. volunteer'
      ];
    }
    case 'wyr':
    case 'would-you-rather': {
      const q = pick(rng, WYR_QUESTIONS);
      return [
        'would u rather. answer fast.',
        names.length ? `${who(0)}. ${q}` : q,
        'one sentence defense. go',
        names.length > 1 ? `${who(1)}. same question` : 'chat. same question'
      ];
    }
    default:
      return ['pick a topic. someone start, i will judge'];
  }
}

// --- Soundboard bits (text only, for TTS) ------------------------------

const SOUNDBOARD_BITS = [
  { kind: 'airhorn', text: 'BWAAAH BWAAAH BWAAAH' },
  { kind: 'airhorn', text: 'bwaaah. thats the whole bit' },
  { kind: 'narrator', text: 'and so, chat made a decision it would immediately regret' },
  { kind: 'narrator', text: 'little did they know, the vc was about to get loud' },
  { kind: 'narrator', text: 'previously, on this voice channel' },
  { kind: 'record-scratch', text: 'wait wait wait. run that back' },
  { kind: 'dramatic', text: 'dun dun duuun' },
  { kind: 'crowd', text: 'oooh, chat felt that one' },
  { kind: 'buzzer', text: 'bzzzt. wrong answer, next' },
  { kind: 'ding', text: 'ding. correct. dont celebrate yet' },
  { kind: 'sad-trombone', text: 'wah wah wahhh' },
  { kind: 'hype', text: 'chat is awake. unfortunately' }
];

// soundboardBits(rng) -> {kind, text}; pass a kind to force one.
export function soundboardBits(rng = Math.random, kind = null) {
  const pool = kind ? SOUNDBOARD_BITS.filter((b) => b.kind === kind) : SOUNDBOARD_BITS;
  const bit = pick(rng, pool.length ? pool : SOUNDBOARD_BITS);
  return { ...bit };
}
export const soundboardBit = soundboardBits;
export const SOUNDBOARD_KINDS = Object.freeze([...new Set(SOUNDBOARD_BITS.map((b) => b.kind))]);

// --- Event announcements / recaps / trivia framing ---------------------
// The strictest tone zone: minimal, dry, a little mean. Short
// declarative fragments, lowercase-ish, zero emoji, zero hype-man.
// "trivia. 10 questions. dont embarrass yourself" is the template;
// anything that sounds like a game-show host is banned (see
// CORNY_PATTERNS, asserted over these lines in tests).

const EVENT_KINDS = {
  trivia: 'trivia',
  tournament: 'tournament',
  tourney: 'tournament',
  movie: 'movie night',
  'movie-night': 'movie night',
  'game-night': 'game night',
  games: 'game night',
  giveaway: 'giveaway',
  stream: 'stream',
  watch: 'watch party',
  'watch-party': 'watch party'
};

const cleanDetail = (v, max = 60) => String(v ?? '')
  .replace(/[<@#>\n]/g, '').replace(/!+/g, '.').trim().slice(0, max);

// eventAnnouncement({kind, title, when, questions, prize, host}, rng)
// -> one dry line. e.g. "trivia. 10 questions. dont embarrass yourself"
export function eventAnnouncement({
  kind = 'trivia', title = null, when = null, questions = null,
  prize = null, host = null
} = {}, rng = Math.random) {
  const label = cleanDetail(title) || EVENT_KINDS[String(kind).toLowerCase()] || 'event';
  const whenBit = when ? ` ${cleanDetail(when, 40)}.` : '';
  const prizeBit = prize ? ` prize is ${cleanDetail(prize, 40)}. try not to choke.` : '';
  const hostBit = host ? ` ${cleanName(host)} is hosting. blame them.` : '';
  let core;
  if (String(kind).toLowerCase() === 'trivia') {
    const n = Number.isFinite(Number(questions)) && Number(questions) > 0
      ? Math.trunc(Number(questions)) : 10;
    core = pick(rng, [
      `${label}.${whenBit} ${n} questions. dont embarrass yourself.`,
      `${label}.${whenBit} ${n} questions. googling is cheating.`,
      `${label}.${whenBit} ${n} questions. winner gets respect, worth nothing here.`,
      `${label}.${whenBit} ${n} questions. last place gets remembered.`
    ]);
  } else {
    core = pick(rng, [
      `${label}.${whenBit} show up or dont.`,
      `${label}.${whenBit} be there. or dont, more room.`,
      `${label}.${whenBit} attendance will be judged.`,
      `${label}.${whenBit} late people get clowned.`
    ]);
  }
  return `${core}${prizeBit}${hostBit}`.replace(/\s+/g, ' ').trim();
}

// eventRecap({kind, winner, score, loser, note}, rng) -> dry recap.
export function eventRecap({
  kind = 'trivia', winner = null, score = null, loser = null, note = null
} = {}, rng = Math.random) {
  const label = EVENT_KINDS[String(kind).toLowerCase()] || 'event';
  if (!winner) {
    return pick(rng, [
      `${label} over. nobody impressed me.`,
      `${label} done. we do not speak of it.`,
      `${label} over. results were results.`
    ]);
  }
  const who = cleanName(winner);
  const scoreBit = score !== null && score !== undefined && score !== ''
    ? ` with ${cleanDetail(score, 20)}` : '';
  const loserBit = loser ? ` ${cleanName(loser)} came last. reflect.` : '';
  const noteBit = note ? ` ${cleanDetail(note, 80)}.` : '';
  const core = pick(rng, [
    `${label} done. ${who} won${scoreBit}. everyone else, reflect.`,
    `${who} took ${label}${scoreBit}. the rest of u were decoration.`,
    `${label} over. ${who} won${scoreBit}. do not let it go to ur head.`,
    `${who} won${scoreBit}. ${label} is over, go home.`
  ]);
  return `${core}${loserBit}${noteBit}`.replace(/\s+/g, ' ').trim();
}

// Trivia framing pieces for a host bot. All dry, all short.
export function triviaIntro({ questions = 10 } = {}, rng = Math.random) {
  const n = Number.isFinite(Number(questions)) && Number(questions) > 0
    ? Math.trunc(Number(questions)) : 10;
  return pick(rng, [
    `trivia. ${n} questions. dont embarrass yourself.`,
    `trivia. ${n} questions. no googling.`,
    `trivia. ${n} questions. wrong answers get remembered.`
  ]);
}

export function triviaQuestionLine({ index = 1, total = null, question = '', name = null } = {}) {
  const q = cleanDetail(question, 160).replace(/\?+$/, '');
  const head = total ? `question ${index} of ${total}.` : `question ${index}.`;
  const who = name ? ` ${cleanName(name)}.` : '';
  return q ? `${head}${who} ${q}?` : `${head}${who}`;
}

export function triviaResultLine({ name = null, correct = false, score = null } = {}, rng = Math.random) {
  const who = name ? cleanName(name) : 'chat';
  const scoreBit = score !== null && score !== undefined && score !== ''
    ? ` score is ${cleanDetail(score, 20)}.` : '';
  const core = correct
    ? pick(rng, [
      `correct. ${who} got it. dont celebrate yet.`,
      `right. ${who} is awake apparently.`,
      `correct. luck or knowledge, unclear.`
    ])
    : pick(rng, [
      `wrong. ${who}, that was painful.`,
      `no. ${who} guessed and it showed.`,
      `wrong answer. moving on before it gets worse.`
    ]);
  return `${core}${scoreBit}`.trim();
}

export const triviaFinalLine = ({ winner = null, score = null } = {}, rng = Math.random) =>
  eventRecap({ kind: 'trivia', winner, score }, rng);

// --- Intervention picker ------------------------------------------------
// What to drop into a quiet channel. Conversation only: discussion,
// debate, a topic, a hot take, a meme format, or a VC prompt. No
// mini-games, no duels, no bets (Jiah) — trivia framing above stays
// because trivia night is an event, not a duel.
// -> {kind, text, lines:[text]}

export const INTERVENTION_KINDS = Object.freeze([
  'discussion', 'debate', 'topic', 'hot-take', 'meme', 'vc-silence'
]);

const castNames = (cast) => (Array.isArray(cast) ? cast : [cast])
  .map((c) => cleanName(typeof c === 'string' ? c : c?.name ?? c?.label))
  .filter((n) => n && n !== 'chat').slice(0, 8);

const DEBATE_TOPICS = [
  'pineapple on pizza',
  'texting back fast is desperate',
  'breakfast food at night',
  'ranked is rigged',
  'the group chat needs a mute button',
  'leftovers taste better the next day',
  'being early is worse than being late'
];

export function pickIntervention({
  rng = Math.random, cast = [], recent = [], quietMs = 0,
  inVc = false, trends = [], niche = null, date = null, topic = null
} = {}) {
  const names = castNames(cast);
  const quietBoost = Math.min(0.2, Math.max(0, quietMs) / 3_600_000 / 5);
  const weights = {
    discussion: 0.34 + quietBoost,
    debate: 0.2 + quietBoost / 2,
    topic: 0.16,
    'hot-take': 0.16,
    meme: 0.14,
    'vc-silence': inVc ? 0.3 : 0
  };
  // Avoid repeating the last couple of kinds when alternatives exist.
  const recentKinds = new Set((Array.isArray(recent) ? recent : []).slice(-2));
  let pool = Object.entries(weights).filter(([k, w]) => w > 0 && !recentKinds.has(k));
  if (!pool.length) pool = Object.entries(weights).filter(([, w]) => w > 0);
  const total = pool.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng() * total;
  let kind = pool[pool.length - 1][0];
  for (const [k, w] of pool) { roll -= w; if (roll <= 0) { kind = k; break; } }

  let text;
  switch (kind) {
    case 'vc-silence':
      text = vcSilencePrompt(rng);
      break;
    case 'debate': {
      const subject = cleanDetail(topic, 60) || pick(rng, DEBATE_TOPICS);
      text = pick(rng, [
        `debate. ${subject}. pick a side, defend it`,
        `${subject}. for or against, no middle`,
        `chat, settle this: ${subject}`
      ]);
      break;
    }
    case 'topic':
      text = topic
        ? `${cleanDetail(topic, 60)}?? thoughts`
        : discussionPrompt({ trends, niche, date, rng });
      break;
    case 'hot-take': {
      const take = hotTake(niche, rng);
      return { kind, text: take.text, niche: take.niche, lines: [take.text] };
    }
    case 'meme': {
      const meme = memeOfTheDay(date ?? new Date(), rng);
      return { kind, text: meme.text, format: meme.format, topic: meme.topic, lines: [meme.text] };
    }
    default: // discussion
      text = discussionPrompt({ trends, niche, date, rng });
      if (names.length && rng() < 0.35) text = `${names[0]}, ${text}`;
  }
  return { kind, text, lines: [text] };
}
