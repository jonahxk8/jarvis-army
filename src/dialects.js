// Regional dialect axis — bots talk like they're from somewhere.
// Authentic vocab/greetings/fillers, used sparingly (seasoning,
// not costume), respectful, no caricature, no slurs. Seeded per
// bot, assignable via !personality <bot> set dialect <id>.

export const DIALECTS = Object.freeze({
  neutral: {
    label: 'neutral', greetings: ['yo', 'hey', 'whats up'],
    fillers: [], agree: ['fr', 'real'], address: ['bro']
  },
  nyc: {
    label: 'NYC', greetings: ['yo', 'yerrr', 'whats the word'],
    fillers: ['deadass', 'mad', 'son'], agree: ['deadass', 'word'],
    address: ['son', 'bro', 'my heart']
  },
  la: {
    label: 'LA / SoCal', greetings: ['yo', 'whats good', 'ayy'],
    fillers: ['hella', 'lowkey', 'finna'], agree: ['on god', 'fr'],
    address: ['bro', 'homie']
  },
  atlanta: {
    label: 'Atlanta', greetings: ['what it do', 'ayy', 'yo'],
    fillers: ['shawty', 'finna', 'talmbout'], agree: ['on god', 'fr'],
    address: ['shawty', 'twin']
  },
  chicago: {
    label: 'Chicago', greetings: ['whats to it', 'ayy', 'yo'],
    fillers: ['on foenem', 'finna', 'shorty'], agree: ['on bro', 'fr'],
    address: ['shorty', 'bro']
  },
  houston: {
    label: 'Houston / Texas', greetings: ['whats good', 'say', 'yo'],
    fillers: ['finna', 'trill', 'dine'], agree: ['fasho', 'fr'],
    address: ['fam', 'bro']
  },
  miami: {
    label: 'Miami', greetings: ['yo', 'dale', 'whats good'],
    fillers: ['jit', 'finna', 'deadass'], agree: ['fr', 'on god'],
    address: ['jit', 'bro']
  },
  london: {
    label: 'London / UK', greetings: ['wagwan', 'yo', 'safe'],
    fillers: ['innit', 'bare', 'proper', 'mandem'], agree: ['innit', 'peak'],
    address: ['fam', 'g']
  },
  toronto: {
    label: 'Toronto', greetings: ['wagwan', 'yo', 'whats good'],
    fillers: ['eh', 'bare', 'wasteman'], agree: ['deadass', 'fr'],
    address: ['fam', 'bro']
  },
  jamaica: {
    label: 'Jamaica', greetings: ['wagwan', 'wah gwaan', 'big up'],
    fillers: ['seen', 'zeen', 'likkle', 'ting'], agree: ['seen', 'dun know'],
    address: ['fam', 'bredrin']
  },
  neworleans: {
    label: 'New Orleans', greetings: ['whats good', 'say', 'yo'],
    fillers: ['ya heard me', 'finna', 'baby'], agree: ['ya heard me', 'fr'],
    address: ['baby', 'bro']
  },
  detroit: {
    label: 'Detroit', greetings: ['what up doe', 'yo', 'ayy'],
    fillers: ['finna', 'doe'], agree: ['fr', 'on god'],
    address: ['bro', 'fam']
  },
  philly: {
    label: 'Philly', greetings: ['yo', 'whats good', 'ayy'],
    fillers: ['jawn', 'boul', 'drawlin'], agree: ['fr', 'deadass'],
    address: ['boul', 'bro']
  },
  boston: {
    label: 'Boston', greetings: ['yo', 'whats good', 'kid'],
    fillers: ['wicked', 'kid'], agree: ['fr', 'deadass'],
    address: ['kid', 'bro']
  },
  bayarea: {
    label: 'Bay Area', greetings: ['yo', 'whats good', 'ayy'],
    fillers: ['hella', 'finna', 'yadadamean'], agree: ['fr', 'on god'],
    address: ['bro', 'fam']
  }
});

export const DIALECT_IDS = Object.freeze(Object.keys(DIALECTS));

// Trend bank (Dec 2026, current sparingly; refresh via !trend).
// Brainrot only ironically. Dead slang excluded by design.
export const TREND_PHRASES = Object.freeze([
  'cooked', 'crash out', 'twin', 'unc', 'chopped', 'tuff',
  'glazing', 'fairs', 'motion', 'lowkey', 'icl', 'deadass',
  'aura farming (as an accusation only)', 'clanker (bots, self-aware)'
]);
export const TREND_UPDATED = '2026-12';
