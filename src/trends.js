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
export const SLANG = [
  'aura', 'cooked', 'glazing', 'rizz', 'cap', 'no cap', 'fr', 'ngl',
  'lowkey', 'highkey', 'bet', 'locked in', 'crash out', 'tweaking',
  'chopped', 'unc', 'twin', 'gang', 'chat', 'ratio', 'touch grass',
  'glaze', 'glazer', 'aura farming', 'negative aura', 'W', 'L'
];
export const BRAINROT_JOKES = [
  'that brainrot is terminal', 'chat we lost him to brainrot',
  'skibidi levels of cooked, seek help', 'the gyatt jokes gotta retire someday',
  'fanum tax on your aura for that one', 'brainrot speedrun any percent'
];

export const NICHES = {
  gaming: {
    label: 'gaming',
    keywords: ['ranked', 'fps', 'aim', 'clutch', 'camping', 'camper', 'skin', 'skins',
      'valorant', 'fortnite', 'minecraft', 'roblox', 'cod', 'apex', 'league', 'queue',
      'lobby', 'ping', 'lag', 'headshot', 'sniper', 'controller', 'kd', 'elo', 'grind'],
    takes: [
      'ranked is just a horror game with extra steps', 'aim trainers are cope, game sense is king',
      'camping is a strategy, yall just mad', 'skins dont make you good but they make you feel good',
      'solo queue is self harm with extra steps', 'the grind never lies, your rank does though'
    ],
    questions: [
      'what rank you actually at, be honest', 'controller or mouse, choose wisely',
      'who you maining rn', 'one more game or we retiring'
    ],
    banter: [
      'ranked tonight or we scared', 'who carrying who today, be real',
      'that lobby was not ready for us', 'warmup game then we lock in'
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
      'sub vs dub war is tired, watch how you want', 'filler arcs are where characters actually live',
      'that arc carried the whole show', 'power scaling debates never end and i love it',
      'the manga is always better is cap sometimes', 'a good opening song is half the show'
    ],
    questions: [
      'what you watching rn, put me on', 'sub or dub, defend yourself',
      'best arc of all time, go', 'who wins that fight, be honest'
    ],
    banter: [
      'new episode dropped and chat is silent??', 'that finale had me staring at the wall',
      'power scaling debate, somebody start', 'who got the best aura in anime, go'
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
      'the aux cord is a position of power', 'a good beat carries a mid verse every time',
      'album of the year debates start fights in this chat', 'features make or break the song',
      'snippets hype songs that never drop, pain', 'old heads and new wave both got classics'
    ],
    questions: [
      'who you got on repeat rn', 'best album this year, defend it',
      'who got the best verse on that', 'aux is yours, whats first'
    ],
    banter: [
      'somebody put me on, playlist is stale', 'that beat switch was personal',
      'album debate, chat assemble', 'who running the aux tonight'
    ],
    debate: ['beats matter more than lyrics', 'features ruin good songs',
      'the new wave clears the old heads']
  },
  sports: {
    label: 'sports',
    keywords: ['nba', 'nfl', 'soccer', 'football', 'basketball', 'lakers', 'chiefs',
      'goal', 'touchdown', 'playoffs', 'championship', 'mvp', 'draft', 'trade',
      'ref', 'foul', 'penalty', 'world cup', 'champions league'],
    takes: [
      'the refs decide more games than players', 'playoff basketball is a different sport',
      'that trade aged like milk', 'defense wins championships is not just a saying',
      'bandwagon fans everywhere when they win', 'the draft is just educated gambling'
    ],
    questions: [
      'who you got winning it all', 'best player rn, no bias', 'that call was rigged or nah',
      'who is actually washed, name names'
    ],
    banter: [
      'game tonight, chat watching or what', 'that ref needs glasses and a new job',
      'playoff energy is different', 'who getting traded first, predictions'
    ],
    debate: ['defense wins championships', 'the refs are ruining the game',
      'regular season does not matter']
  },
  gym: {
    label: 'gym',
    keywords: ['gym', 'workout', 'protein', 'creatine', 'bench', 'squat', 'deadlift',
      'leg day', 'gains', 'pr', 'bulk', 'cut', 'cardio', 'preworkout', 'reps', 'sets'],
    takes: [
      'leg day skippers expose themselves', 'protein is half the battle honestly',
      'consistency beats the perfect program', 'cardio is a necessary evil',
      'ego lifting is how you meet the floor', 'rest days are gains days, trust'
    ],
    questions: [
      'what you hitting today', 'bench numbers, be honest', 'bulk or cut rn',
      'creatine gang or nah'
    ],
    banter: [
      'gym today or excuses today', 'leg day survivors check in',
      'protein goals or we failing', 'new pr attempts when'
    ],
    debate: ['cardio kills gains', 'leg day is optional', 'creatine is a cheat code']
  },
  cars: {
    label: 'cars',
    keywords: ['car', 'cars', 'bmw', 'mercedes', 'audi', 'mustang', 'supra', 'jdm',
      'turbo', 'horsepower', 'exhaust', 'drift', 'manual', 'automatic', 'v8', 'engine'],
    takes: [
      'manual drivers never shut up about it and theyre right', 'exhaust note is half the car',
      'jdm vs muscle debate will outlive us all', 'turbo lag builds character',
      'a clean build beats a loud build', 'horsepower numbers lie, feel doesnt'
    ],
    questions: [
      'dream car, no budget, go', 'manual or automatic, defend it',
      'jdm or muscle, choose a side', 'what you driving rn'
    ],
    banter: [
      'dream garage talk, chat go', 'that exhaust note though',
      'car meet when', 'build plans or we dreaming'
    ],
    debate: ['manual beats automatic every time', 'jdm clears muscle cars',
      'loud exhaust is annoying, not cool']
  },
  fashion: {
    label: 'fashion/sneakers',
    keywords: ['sneakers', 'jordans', 'jordan', 'nike', 'adidas', 'dunks', 'yeezy',
      'fit', 'outfit', 'drip', 'resell', 'drop', 'cop', 'grails', 'streetwear', 'thrift'],
    takes: [
      'resell prices ruined the game', 'a clean fit beats an expensive fit',
      'thrift finds hit different', 'grails are personal, not price tags',
      'drip is confidence with clothes on', 'bots ate the whole drop again'
    ],
    questions: [
      'grail pair, what is it', 'fit check, describe it', 'cop or drop on that release',
      'thrift or retail, be honest'
    ],
    banter: [
      'fit checks in chat, go', 'that drop sold out in seconds, rigged',
      'sneaker rotation talk', 'who got the cleanest fit here'
    ],
    debate: ['resellers ruined sneakers', 'thrift fits clear designer',
      'price does not equal drip']
  },
  tech: {
    label: 'tech/phones',
    keywords: ['iphone', 'android', 'samsung', 'phone', 'battery', 'charger', 'airpods',
      'pc', 'setup', 'monitor', 'keyboard', 'gpu', 'cpu', 'wifi', 'update', 'app'],
    takes: [
      'battery life is the only spec that matters daily', 'green bubble discourse is so tired',
      'a clean setup boosts productivity, science', 'updates break more than they fix',
      'wifi dying mid game is a personal attack', 'cable management is a personality trait'
    ],
    questions: [
      'iphone or android, defend it', 'setup tour when', 'battery health check, be honest',
      'what app you live on rn'
    ],
    banter: [
      'setup pics or it didnt happen', 'wifi is fighting for its life again',
      'battery at 1 percent gang', 'new phone talk, who upgrading'
    ],
    debate: ['android clears iphone', 'battery beats camera specs',
      'a clean setup makes you better at everything']
  },
  streaming: {
    label: 'streaming/content',
    keywords: ['stream', 'streamer', 'twitch', 'youtube', 'tiktok', 'clip', 'clips',
      'viral', 'algorithm', 'views', 'subscribers', 'content', 'edit', 'thumbnail'],
    takes: [
      'the algorithm giveth and it taketh away', 'clips carry whole careers now',
      'consistency beats virality long term', 'thumbnail game is half the video',
      'chat makes or breaks a stream', 'one viral clip changes everything'
    ],
    questions: [
      'who you watching rn', 'clip it or it didnt happen', 'what content actually hits rn',
      'stream tonight or nah'
    ],
    banter: [
      'somebody clip that moment', 'algorithm talk, who got boosted',
      'stream schedule when', 'viral or cooked, chat decide'
    ],
    debate: ['clips matter more than full videos', 'the algorithm is rigged',
      'consistency beats talent in content']
  },
  money: {
    label: 'money/hustle',
    keywords: ['money', 'hustle', 'grind', 'business', 'invest', 'stocks', 'crypto',
      'side hustle', 'passive income', 'budget', 'saving', 'rich', 'broke', 'payday'],
    takes: [
      'side hustle culture is exhausting sometimes', 'saving is boring and it works',
      'crypto talk ages people', 'passive income is never fully passive',
      'budgeting is just adulting with a spreadsheet', 'the grind needs rest days too'
    ],
    questions: [
      'side hustle or job job', 'saving for what rn', 'investing or just vibing',
      'payday plans, go'
    ],
    banter: [
      'bag talk, chat assemble', 'payday arc loading', 'budget or ball out, decide',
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
      'group projects are trust falls with grades', 'the deadline is the real teacher',
      '8am classes should be illegal', 'studying last minute is a lifestyle',
      'professors forget students have other classes', 'syllabus week is a lie'
    ],
    questions: [
      'what class is cooking you rn', 'exam soon or we chilling',
      'studying or procrastinating, honest', 'grades talk, how we looking'
    ],
    banter: [
      'homework pile check in', 'deadline jumpscare season', 'study group or suffer solo',
      'semester survival status'
    ],
    debate: ['8am classes should be banned', 'group projects are unfair',
      'grades do not equal intelligence']
  },
  food: {
    label: 'food',
    keywords: ['food', 'pizza', 'burger', 'wings', 'tacos', 'sushi', 'ramen', 'fries',
      'chicken', 'snack', 'snacks', 'dinner', 'lunch', 'breakfast', 'hungry', 'restaurant'],
    takes: [
      'midnight leftovers are elite cuisine', 'sauce selection makes the meal',
      'breakfast food at dinner is correct', 'fries are a food group',
      'the best spots never look fancy', 'snacks solve problems talking cant'
    ],
    questions: [
      'what we eating tonight', 'best spot near you, go', 'sauce choice, defend it',
      'cook or order, decide'
    ],
    banter: [
      'food run when, chat', 'snack check, who eating', 'that meal would heal me',
      'kitchen raid arc tonight'
    ],
    debate: ['breakfast for dinner is elite', 'fries beat every other side',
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
      `chat, ${trend}, thoughts`, `we gotta talk about ${trend}`,
      `${trend} is actually crazy rn`, `who put yall on ${trend}`,
      `rate ${trend} out of ten, go`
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
    `Current slang to use naturally and sparingly: ${SLANG.slice(0, 18).join(', ')}.`,
    `Niches chat talks about: ${Object.values(NICHES).map((p) => p.label).join(', ')}.`
  ];
  if (ownerTrends.length) parts.push(`Live trends the owner added: ${ownerTrends.slice(0, 10).join('; ')}.`);
  return parts.join(' ');
}
