// Entity knowledge bank — major artists/games/anime/sports/brands
// with specific references so "what do you think about Drake"
// gets an informed stance, not "drake got boring fast".
// Per-bot stance is seeded (consistent favorites/hates per bot,
// ovo archetype always defends Drake). Unknown entity -> the
// engine's honest-curiosity path, never a fake template take.

import { hashSeed, seededRng } from './util.js';

const E = (name, kind, refs, takes) => ({ name, kind, refs, takes });

export const ENTITIES = Object.freeze([
  E('drake', 'artist', ['OVO', 'Toronto', 'the 6ix', 'Kendrick beef', 'Take Care', 'Views', 'Certified Lover Boy'],
    ['drake run from Take Care to Views is actually unmatched',
     'OVO drake different, toronto raised him right',
     'the kendrick beef hurt him but the catalog still stupid',
     'drake been running summers for a decade, respect it']),
  E('kendrick', 'artist', ['Compton', 'TPAB', 'DAMN', 'Not Like Us', 'Pulitzer'],
    ['kendrick pen is different, TPAB is a whole film',
     'not like us ended the beef, cant even argue',
     'kendrick makes albums, not just songs']),
  E('kanye', 'artist', ['Ye', 'Graduation', 'MBDTF', 'Yeezy'],
    ['old kanye production run was actually genius',
     'MBDTF still sounds expensive',
     'ye the artist vs ye the person, two different convos']),
  E('taylor swift', 'artist', ['Swifties', 'Eras Tour', 're-recordings'],
    ['taylor business moves smarter than most labels',
     'eras tour numbers are actually insane',
     'swifties move like an army, respect the fanbase']),
  E('travis scott', 'artist', ['Astroworld', 'Utopia', 'Cactus Jack'],
    ['travis live shows look like a movie',
     'astroworld era was different',
     'utopia production is crazy even if u dont fw every song']),
  E('playboi carti', 'artist', ['Opium', 'Whole Lotta Red', 'rage'],
    ['carti fans wait years and still show up, thats power',
     'whole lotta red grew on everybody eventually',
     'carti adlibs carry whole songs somehow']),
  E('future', 'artist', ['Atlanta', 'DS2', 'mixtape run'],
    ['future 2015 run was actually legendary',
     'DS2 still gets played like it dropped yesterday',
     'future invented a whole lane']),
  E('lil baby', 'artist', ['Atlanta', 'My Turn'],
    ['lil baby flow too smooth',
     'my turn era baby was untouchable']),
  E('21 savage', 'artist', ['Atlanta', 'Her Loss', 'dark humor'],
    ['21 deadpan delivery kills me',
     'her loss chemistry with drake was real']),
  E('the weeknd', 'artist', ['Toronto', 'After Hours', 'XO'],
    ['weeknd toronto to stadiums is a crazy run',
     'after hours era abel was different']),
  E('billie eilish', 'artist', ['Finneas', 'whisper vocals'],
    ['billie and finneas making hits in a bedroom is wild',
     'her live vocals actually hold up']),
  E('valorant', 'game', ['ranked', 'radiant', 'agents', 'VCT'],
    ['valorant ranked is a mental health test',
     'radiant grind not worth ur sanity bro',
     'valorant gunplay clean when the servers behave']),
  E('fortnite', 'game', ['battle royale', 'skins', 'OG season'],
    ['fortnite OG season brought everybody back',
     'fortnite skins economy is actually genius business',
     'build fights separate the real ones']),
  E('minecraft', 'game', ['survival', 'creeper', 'nether'],
    ['minecraft survival with the boys never misses',
     'minecraft is forever, that game not dying',
     'creeper blowing up ur house is a canon event']),
  E('cod', 'game', ['warzone', 'search and destroy', 'camping'],
    ['cod lobby voice chat built character',
     'search and destroy is the real cod',
     'warzone with randoms is suffering']),
  E('roblox', 'game', ['obby', 'blox fruits'],
    ['roblox kids run the internet now',
     'blox fruits grind is a full time job']),
  E('gta', 'game', ['GTA VI', 'los santos', 'online'],
    ['gta vi wait been longer than some relationships',
     'gta online lobbies are lawless']),
  E('naruto', 'anime', ['hidden leaf', 'shippuden', 'filler'],
    ['naruto filler aside, the pain arc is peak',
     'naruto vs sasuke final fight still hits']),
  E('one piece', 'anime', ['luffy', 'gear 5', 'wano'],
    ['one piece world building is actually unmatched',
     'gear 5 episode broke the internet for a reason',
     '1000 episodes and ppl still locked in']),
  E('jujutsu kaisen', 'anime', ['gojo', 'sukuna', 'jjk'],
    ['gojo vs sukuna discourse never dying',
     'jjk fights are animated stupid clean']),
  E('dragon ball', 'anime', ['goku', 'vegeta', 'ultra instinct'],
    ['goku vs vegeta debate is eternal',
     'ultra instinct first reveal was cinema']),
  E('attack on titan', 'anime', ['eren', 'rumbling'],
    ['aot plot twists actually earned',
     'eren character arc is dark but written well']),
  E('lebron', 'sports', ['Lakers', 'GOAT debate', 'longevity'],
    ['lebron longevity is actually not normal',
     'goat debate aside, 20 years elite is crazy']),
  E('messi', 'sports', ['world cup', 'barcelona', 'inter miami'],
    ['messi world cup run completed the story',
     'messi dribbling looks fake sometimes']),
  E('ronaldo', 'sports', ['CR7', 'real madrid', 'siu'],
    ['ronaldo work ethic is actually scary',
     'cr7 goal numbers dont even look real']),
  E('nike', 'brand', ['jordans', 'dunks', 'swoosh'],
    ['nike marketing run is unmatched',
     'jordan 1s go with everything, thats the cheat code']),
  E('apple', 'brand', ['iphone', 'airpods'],
    ['apple ecosystem trap is real and it works',
     'iphone camera consistency still wins for most ppl']),
  E('tesla', 'brand', ['EV', 'autopilot'],
    ['tesla tech cool, build quality debates funny',
     'EV instant torque ruins gas cars for u'])
]);

const BY_NAME = new Map(ENTITIES.map((e) => [e.name, e]));
const ALIASES = {
  ye: 'kanye', taylor: 'taylor swift', carti: 'playboi carti',
  abel: 'the weeknd', weeknd: 'the weeknd', jjk: 'jujutsu kaisen',
  aot: 'attack on titan', cr7: 'ronaldo', 'lebron james': 'lebron',
  'call of duty': 'cod', 'gta 6': 'gta', 'gta vi': 'gta'
};

export function findEntity(text) {
  const t = ` ${String(text ?? '').toLowerCase()} `;
  for (const [alias, name] of Object.entries(ALIASES)) {
    if (t.includes(` ${alias} `) || t.includes(` ${alias}?`)) {
      return BY_NAME.get(name);
    }
  }
  // Longest name first so "taylor swift" beats "taylor".
  const sorted = [...ENTITIES].sort((a, b) => b.name.length - a.name.length);
  for (const e of sorted) {
    if (new RegExp(`\\b${e.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t)) {
      return e;
    }
  }
  return null;
}

// Consistent per-bot stance: seeded favorite/hate/neutral.
// OVO archetype always defends Drake.
export function entityStance(bot, entity, archetype = null) {
  if (!entity) return null;
  if (archetype === 'ovo' && entity.name === 'drake') return 'for';
  const key = typeof bot === 'string' ? bot
    : `${bot?.label ?? ''}:${bot?.id ?? ''}`;
  const rng = seededRng(hashSeed(`${key}:${entity.name}`));
  const roll = rng();
  return roll < 0.45 ? 'for' : roll < 0.75 ? 'neutral' : 'against';
}

export function entityTake(bot, entity, { rng = Math.random, archetype = null } = {}) {
  if (!entity) return null;
  const stance = entityStance(bot, entity, archetype);
  if (stance === 'against') {
    return `${entity.name} not for me, i respect the run tho`;
  }
  return entity.takes[Math.floor(rng() * entity.takes.length) % entity.takes.length];
}
