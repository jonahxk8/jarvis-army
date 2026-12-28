// Trends + niche knowledge bank — pure, no I/O, no AI needed.
//
// Bots should sound current and actually know the niches people
// talk about: gaming, anime, rap, sports, gym, cars, sneakers, etc.
// Each pack: recognition keywords, takes, questions to ask, banter
// starters, debate angles. Recognition feeds the accuracy layer
// (lines.js replyLine) and bot-society banter/debates; each bot has
// 1-2 favorite niches it defends. Owner can add live trends with
// !trend add <text> (persisted in state.trends, woven into banter).
// To update the built-in bank, edit this file — that's the doc.

import { hashSeed, seededRng } from './util.js';

// Current slang, used naturally and sparingly. Brainrot terms are
// ONLY for joking about brainrot, never sincere.
// Current, sparingly: at most one per message, most messages none.
// Dead sincere slang (rizz, mid, slay, bet, no cap, based, bruh,
// sheesh, bussin, demure, its giving, periodt, gyatt...) is never
// used straight. 'aura farming' only as an accusation, 'clanker'
// only rarely and self-aware about bots.
export const SLANG = [
  'cooked', 'crash out', 'twin', 'unc', 'chopped', 'tuff',
  'glaze', 'glazing', 'fairs', 'motion', 'bop', 'lowkey', 'ngl',
  'fr', 'deadass', 'ong', 'icl', 'chat'
];
// Only ever as jokes ABOUT brainrot, never sincere.
export const BRAINROT_JOKES = [
  'that brainrot is terminal', 'chat we lost him to brainrot',
  'skibidi in 2026 is crazy, seek help', 'the gyatt jokes gotta retire someday',
  'fanum tax jokes are older than u now', 'brainrot speedrun any percent'
];

export const NICHES = {
  gaming: {
    label: 'gaming',
    keywords: ['ranked', 'fps', 'aim', 'clutch', 'camping', 'camper', 'skin', 'skins',
      'valorant', 'fortnite', 'minecraft', 'roblox', 'cod', 'apex', 'league', 'queue',
      'lobby', 'ping', 'lag', 'headshot', 'sniper', 'controller', 'kd', 'elo', 'grind'],
    takes: [
      'ranked is just suffering with a leaderboard', 'aim trainers are cope, game sense matters more',
      'camping is a strategy, yall just mad', 'skins dont make u good. they do make u feel good tho',
      'solo queue is a choice and a bad one', 'ur rank is lying to u'
    ],
    questions: [
      'what rank u actually at, be honest', 'controller or mouse',
      'who u maining rn', 'one more game or we done'
    ],
    banter: [
      'ranked tonight or nah', 'who carrying who today, be real',
      'that lobby was not ready', 'warmup then ranked'
    ],
    debate: ['camping is a valid strategy', 'aim matters more than game sense',
      'skins actually make you play better']
  },
  anime: {
    label: 'anime',
    keywords: ['anime', 'manga', 'naruto', 'one piece', 'jujutsu', 'jjk', 'gojo', 'goku',
      'dragon ball', 'attack on titan', 'aot', 'demon slayer', 'sub', 'dub', 'arc',
      'filler', 'shonen', 'weeb', 'episode', 'season finale'],
    takes: [
      'sub vs dub war is tired, watch how u want', 'filler is where the characters actually get to exist',
      'that arc carried the whole show', 'power scaling debates never end',
      'the manga is not always better', 'a good opening is half the show'
    ],
    questions: [
      'what u watching rn', 'sub or dub',
      'best arc of all time', 'who wins that fight, be honest'
    ],
    banter: [
      'new episode dropped and chat is silent', 'that finale had me staring at the wall',
      'power scaling debate, somebody start', 'strongest character in anime, go'
    ],
    debate: ['sub is always better than dub', 'filler arcs are underrated',
      'the manga beats the anime every time']
  },
  music: {
    label: 'music/rap',
    keywords: ['rap', 'album', 'song', 'beat', 'verse', 'hook', 'drake', 'kendrick',
      'travis', 'carti', 'yeat', 'future', 'metro', 'producer', 'playlist', 'aux',
      'leak', 'snippet', 'feature', 'bars', 'flow'],
    takes: [
      'aux is a position of power', 'a good beat carries a weak verse every time',
      'album of the year debates start fights here', 'features make or break the song',
      'snippets hype songs that never drop', 'old heads and new wave both got classics'
    ],
    questions: [
      'who u got on repeat rn', 'best album this year',
      'who got the best verse on that', 'aux is urs, whats first'
    ],
    banter: [
      'somebody put me on, playlist is stale', 'that beat switch was personal',
      'album debate, go', 'who running aux tonight'
    ],
    debate: ['beats matter more than lyrics', 'features ruin good songs',
      'new wave clears the old heads']
  },
  sports: {
    label: 'sports',
    keywords: ['nba', 'nfl', 'soccer', 'football', 'basketball', 'lakers', 'chiefs',
      'goal', 'touchdown', 'playoffs', 'championship', 'mvp', 'draft', 'trade',
      'ref', 'foul', 'penalty', 'world cup', 'champions league'],
    takes: [
      'refs decide more games than players', 'playoff basketball is a different sport',
      'that trade aged badly', 'defense wins championships is not just a saying',
      'bandwagon fans show up when they win', 'the draft is just gambling with suits'
    ],
    questions: [
      'who u got winning it all', 'best player rn, no bias', 'that call was rigged or nah',
      'who is actually washed'
    ],
    banter: [
      'game tonight or what', 'that ref needs a new job',
      'playoff games tonight', 'who getting traded first'
    ],
    debate: ['defense wins championships', 'the refs are ruining the game',
      'regular season barely matters']
  },
  gym: {
    label: 'gym',
    keywords: ['gym', 'workout', 'protein', 'creatine', 'bench', 'squat', 'deadlift',
      'leg day', 'gains', 'pr', 'bulk', 'cut', 'cardio', 'preworkout', 'reps', 'sets'],
    takes: [
      'leg day skippers expose themselves', 'protein is half of it honestly',
      'showing up beats the perfect program', 'cardio is a necessary evil',
      'ego lifting is how u meet the floor', 'rest days count too'
    ],
    questions: [
      'what u hitting today', 'bench numbers, be honest', 'bulk or cut rn',
      'creatine or nah'
    ],
    banter: [
      'gym today or excuses', 'who did legs this week',
      'protein goals or we failing', 'pr attempts when'
    ],
    debate: ['cardio kills gains', 'leg day is optional', 'creatine actually works']
  },
  cars: {
    label: 'cars',
    keywords: ['car', 'cars', 'bmw', 'mercedes', 'audi', 'mustang', 'supra', 'jdm',
      'turbo', 'horsepower', 'exhaust', 'drift', 'manual', 'automatic', 'v8', 'engine'],
    takes: [
      'manual drivers never shut up about it. theyre right tho', 'exhaust note is half the car',
      'jdm vs muscle debate will outlive us all', 'turbo lag builds character',
      'a clean build beats a loud build', 'horsepower numbers lie'
    ],
    questions: [
      'dream car, no budget', 'manual or automatic',
      'jdm or muscle', 'what u driving rn'
    ],
    banter: [
      'dream garage, go', 'that exhaust note tho',
      'car meet when', 'build plans or just dreaming'
    ],
    debate: ['manual beats automatic every time', 'jdm clears muscle cars',
      'loud exhaust is annoying, not cool']
  },
  fashion: {
    label: 'fashion/sneakers',
    keywords: ['sneakers', 'jordans', 'jordan', 'nike', 'adidas', 'dunks', 'yeezy',
      'fit', 'outfit', 'drip', 'resell', 'drop', 'cop', 'grails', 'streetwear', 'thrift'],
    takes: [
      'resell prices ruined sneakers', 'a clean fit beats an expensive fit',
      'thrift finds beat retail half the time', 'grails are personal, not price tags',
      'confidence carries half the fit', 'bots ate the whole drop again'
    ],
    questions: [
      'grail pair, what is it', 'fit check, describe it', 'cop or drop on that release',
      'thrift or retail'
    ],
    banter: [
      'fit checks, go', 'that drop sold out in seconds. rigged',
      'rotation talk', 'who got the cleanest fit here'
    ],
    debate: ['resellers ruined sneakers', 'thrift fits clear designer',
      'expensive does not mean clean']
  },
  tech: {
    label: 'tech/phones',
    keywords: ['iphone', 'android', 'samsung', 'phone', 'battery', 'charger', 'airpods',
      'pc', 'setup', 'monitor', 'keyboard', 'gpu', 'cpu', 'wifi', 'update', 'app'],
    takes: [
      'battery life is the only spec that matters daily', 'green bubble argument is tired',
      'a clean setup actually helps', 'updates break more than they fix',
      'wifi dying mid game is personal', 'cable management matters more than people admit'
    ],
    questions: [
      'iphone or android', 'setup tour when', 'battery health, be honest',
      'what app u live on rn'
    ],
    banter: [
      'setup pics or it didnt happen', 'wifi is fighting for its life again',
      'battery at 1 percent again', 'who upgrading their phone'
    ],
    debate: ['android clears iphone', 'battery matters more than camera',
      'a clean setup actually helps u play better']
  },
  streaming: {
    label: 'streaming/content',
    keywords: ['stream', 'streamer', 'twitch', 'youtube', 'tiktok', 'clip', 'clips',
      'viral', 'algorithm', 'views', 'subscribers', 'content', 'edit', 'thumbnail'],
    takes: [
      'the algorithm does whatever it wants', 'clips carry whole careers now',
      'posting consistently beats one viral moment', 'thumbnail is half the video',
      'chat makes or breaks a stream', 'one clip can change everything'
    ],
    questions: [
      'who u watching rn', 'clip it or it didnt happen', 'what content actually hits rn',
      'stream tonight or nah'
    ],
    banter: [
      'somebody clip that', 'who got boosted by the algorithm',
      'stream schedule when', 'viral or nothing'
    ],
    debate: ['clips matter more than full videos', 'the algorithm is rigged',
      'posting a lot beats being talented']
  },
  money: {
    label: 'money/hustle',
    keywords: ['money', 'hustle', 'grind', 'business', 'invest', 'stocks', 'crypto',
      'side hustle', 'passive income', 'budget', 'saving', 'rich', 'broke', 'payday'],
    takes: [
      'side hustle culture is exhausting', 'saving is boring. it works tho',
      'crypto talk ages people', 'passive income is never fully passive',
      'budgeting is just a spreadsheet that judges u', 'grinding without rest is just being tired'
    ],
    questions: [
      'side hustle or regular job', 'saving for what rn', 'investing or not',
      'payday plans'
    ],
    banter: [
      'money talk, go', 'payday when', 'budget or spend it',
      'side hustle ideas, drop them'
    ],
    debate: ['side hustles are overrated', 'saving beats investing for most people',
      'crypto is gambling with extra steps']
  },
  school: {
    label: 'school',
    keywords: ['school', 'homework', 'exam', 'class', 'teacher', 'college', 'grades',
      'assignment', 'deadline', 'study', 'semester', 'professor', 'lecture'],
    takes: [
      'group projects are just carrying strangers', 'the deadline teaches more than the class',
      '8am classes should be illegal', 'last minute studying is a lifestyle',
      'professors forget u have other classes', 'syllabus week is a lie'
    ],
    questions: [
      'what class is cooking u rn', 'exam soon or we chilling',
      'studying or procrastinating', 'grades, how we looking'
    ],
    banter: [
      'homework pile status', 'deadlines sneaking up again', 'study group or suffer solo',
      'semester status check'
    ],
    debate: ['8am classes should be banned', 'group projects are unfair',
      'grades dont mean ur smart']
  },
  food: {
    label: 'food',
    keywords: ['food', 'pizza', 'burger', 'wings', 'tacos', 'sushi', 'ramen', 'fries',
      'chicken', 'snack', 'snacks', 'dinner', 'lunch', 'breakfast', 'hungry', 'restaurant'],
    takes: [
      'midnight leftovers beat the original meal', 'sauce makes the meal',
      'breakfast at dinner is correct', 'fries are a food group',
      'the best spots never look fancy', 'snacks fix most problems'
    ],
    questions: [
      'what we eating tonight', 'best spot near u', 'sauce choice',
      'cook or order'
    ],
    banter: [
      'food run when', 'who eating rn', 'i need that meal rn',
      'kitchen raid tonight'
    ],
    debate: ['breakfast for dinner is correct', 'fries beat every other side',
      'pineapple on pizza is valid']
  }
};

export const NICHE_NAMES = Object.freeze(Object.keys(NICHES));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

// Which niche (if any) is this message about? Keyword hits, longest
// keyword wins ties so "leg day" beats "day"-style noise.
export function detectNiche(text) {
  const t = String(text ?? '').toLowerCase();
  let best = null;
  for (const [name, pack] of Object.entries(NICHES)) {
    for (const kw of pack.keywords) {
      const re = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      if (re.test(t) && (!best || kw.length > best.score)) {
        best = { name, keyword: kw, score: kw.length };
      }
    }
  }
  return best ? { name: best.name, keyword: best.keyword, pack: NICHES[best.name] } : null;
}

// Each bot: 1-2 favorite niches from its seed, stable across restarts.
export function nichesFor(bot) {
  const key = typeof bot === 'string' ? bot : `${bot?.label ?? ''}:${bot?.id ?? ''}`;
  const rng = seededRng(hashSeed(`niche:${key}`));
  const first = pick(rng, NICHE_NAMES);
  let second = pick(rng, NICHE_NAMES);
  if (second === first) second = NICHE_NAMES[(NICHE_NAMES.indexOf(first) + 1) % NICHE_NAMES.length];
  return [first, second];
}

// A topic-aware line for a detected niche: take, question, or both.
export function nicheLine(bot, niche, { rng = Math.random, kind = null } = {}) {
  const pack = typeof niche === 'string' ? NICHES[niche] : niche?.pack ?? niche;
  if (!pack) return null;
  const roll = kind ?? (rng() < 0.55 ? 'takes' : 'questions');
  return pick(rng, pack[roll] ?? pack.takes);
}

export function nicheBanter(bot, { rng = Math.random, ownerTrends = [] } = {}) {
  // Owner-added live trends get woven in regularly, not constantly.
  if (ownerTrends.length && rng() < 0.3) {
    const trend = pick(rng, ownerTrends);
    return pick(rng, [
      `${trend}??`, `ok ${trend}`, `${trend}, thoughts`,
      `wait ${trend}`, `who put yall on ${trend}`
    ]);
  }
  const [fav] = nichesFor(bot);
  return pick(rng, NICHES[fav].banter);
}

export function nicheDebateTopic(bot, { rng = Math.random } = {}) {
  const favs = nichesFor(bot);
  const pack = NICHES[rng() < 0.7 ? favs[0] : pick(rng, NICHE_NAMES)];
  return pick(rng, pack.debate);
}

// Trend density by vibe: chill sprinkles, chaotic pours.
export const trendChance = (vibe) =>
  vibe === 'chaotic' ? 0.4 : vibe === 'chill' ? 0.08 : 0.2;

// Summary for the optional free-AI prompt so AI replies stay current.
export function trendsSummary(ownerTrends = []) {
  const parts = [
    `Current slang, at most one token in a message and most messages none: ${SLANG.join(', ')}. ` +
    'Never sincere: rizz, mid, slay, bet, no cap/cap, based, bruh, vibe check, sheesh, ' +
    'bussin, cheugy, demure, its giving, periodt, gyatt, skibidi, yeet, dab, on fleek. ' +
    'Default register: lowercase, no end period, 1-6 words. Trying hard is embarrassing.',
    `Niches chat talks about: ${Object.values(NICHES).map((p) => p.label).join(', ')}.`
  ];
  if (ownerTrends.length) parts.push(`Live trends the owner added: ${ownerTrends.slice(0, 10).join('; ')}.`);
  return parts.join(' ');
}
