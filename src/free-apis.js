// Free, no-key public APIs — one bounded client for all of them.
//
// Every provider here was verified keyless (web check + live call
// where the endpoint answered, 2026-12-29/30):
//   Open-Meteo weather/geocoding  free non-commercial, CC BY 4.0
//     (attribution in replies), 600/min · 5k/hr · 10k/day
//   sunrise-sunset.org            keyless, no published limit
//   JokeAPI (safe-mode)           keyless, 120/min per IP
//   Open Trivia DB                keyless, 1 req / 5s per IP,
//     questions CC BY-SA 4.0 (attribution in replies)
//   catfact.ninja / dogapi.dog    keyless (dog: 300/min per IP)
//   Advice Slip / Useless Facts / chucknorris.io   keyless
//   meme-api.com                  keyless, scrapes Reddit —
//     nsfw/spoiler posts are filtered out before anything sends
//   dictionaryapi.dev             keyless, Wiktionary data
//     (CC BY-SA, attribution in replies), community-run
//   MyMemory translate            keyless anonymous lane:
//     5,000 chars/day per IP, 500 bytes per request
//   CoinGecko simple/price        keyless public lane exists but
//     is ~5 calls/min shared per IP and "not for production" —
//     so prices cache 60s and this client self-caps at 4/min
//   Frankfurter currency          keyless, no published cap,
//     daily central-bank reference rates (v2, v1 fallback)
//   Wikipedia REST summary        keyless, descriptive UA sent,
//     CC BY-SA (attribution + link in replies)
//   countries.dev                 keyless country data — stands
//     in for REST Countries, whose v3.1 went dark and whose v5
//     now requires an API key (500 req/month free tier)
//   Nager.Date holidays           keyless (v4 host primary,
//     v3 fallback); free for private/non-profit use
//
// Deliberately NOT wired (see SKIPPED_APIS): anything that now
// needs a key, a shared demo key, an unofficial scrape, or IP
// geolocation (privacy). No keys are read from env here — if a
// provider starts demanding one, it fails soft to a fallback
// line instead of breaking chat.
//
// Guarantees for every call: 3s timeout, per-provider rate limit
// (min interval + per-minute cap, stricter than the provider's),
// TTL cache with stale-if-error, in-flight dedupe, and random
// endpoints served from small batch pools so a busy channel does
// not hammer anyone. Failures throw ApiError; api-intents.js
// turns those into honest casual fallback lines.

export const API_TIMEOUT_MS = 3000;
const USER_AGENT = 'jarvis-army Discord bot (free public APIs; '
  + 'cached + rate-limited client)';

export class ApiError extends Error {
  constructor(kind, provider, detail = '') {
    super(`${provider}: ${kind}${detail ? ` (${detail})` : ''}`);
    this.kind = kind; // timeout|http|rate-limit|bad-data|not-found|quota
    this.provider = provider;
  }
}

// Dashboard Systems kill switches, one per group. Keys must stay
// in sync with v3.js SYSTEM_KEYS / config.js PRESET_SYSTEM_KEYS.
export const API_GROUPS = Object.freeze({
  weather: {
    systemKey: 'apiWeather', label: 'Weather APIs',
    desc: 'Open-Meteo weather + sunrise/sunset (free, no key)',
    apis: ['Open-Meteo', 'sunrise-sunset.org']
  },
  fun: {
    systemKey: 'apiFun', label: 'Fun APIs',
    desc: 'Jokes, trivia, facts, advice, memes (free, no key)',
    apis: ['JokeAPI', 'Open Trivia DB', 'catfact.ninja',
      'dogapi.dog', 'Advice Slip', 'Useless Facts',
      'chucknorris.io', 'meme-api.com']
  },
  words: {
    systemKey: 'apiWords', label: 'Word APIs',
    desc: 'Dictionary definitions + translation (free, no key)',
    apis: ['dictionaryapi.dev', 'MyMemory']
  },
  money: {
    systemKey: 'apiMoney', label: 'Money APIs',
    desc: 'Crypto prices + currency conversion (free, no key)',
    apis: ['CoinGecko', 'Frankfurter']
  },
  knowledge: {
    systemKey: 'apiKnowledge', label: 'Knowledge APIs',
    desc: 'Wikipedia, country info, public holidays (free, no key)',
    apis: ['Wikipedia', 'countries.dev', 'Nager.Date']
  }
});

export const API_SYSTEM_KEYS = Object.freeze(
  Object.values(API_GROUPS).map((g) => g.systemKey));

// Checked and left out on purpose — surfaced by !apis so nobody
// re-adds them thinking they are still keyless.
export const SKIPPED_APIS = Object.freeze([
  ['REST Countries', 'v3.1 shut down; v5 needs an API key '
    + '(countries.dev covers it keyless)'],
  ['NASA APOD', 'legacy endpoint retired Dec 2026; DEMO_KEY is '
    + '30/hr + 50/day per IP — a shared demo key, not keyless'],
  ['Numbers API', 'http-only hobby service, unreliable — '
    + 'useless-facts covers the itch'],
  ['Urban Dictionary', 'no official API; unofficial scrapes '
    + 'break and the content is unmoderated'],
  ['IP geolocation', 'privacy — bots never look up where a '
    + 'member\'s IP points']
]);

// Per-provider self-limits, always at or under the provider's own.
const PROVIDER_LIMITS = {
  'open-meteo': { minIntervalMs: 250, maxPerMinute: 60 },
  'sunrise-sunset': { minIntervalMs: 500, maxPerMinute: 30 },
  jokeapi: { minIntervalMs: 500, maxPerMinute: 60 },
  opentdb: { minIntervalMs: 5100, maxPerMinute: 10 },
  catfact: { minIntervalMs: 500, maxPerMinute: 60 },
  dogapi: { minIntervalMs: 500, maxPerMinute: 60 },
  adviceslip: { minIntervalMs: 1100, maxPerMinute: 30 },
  uselessfacts: { minIntervalMs: 500, maxPerMinute: 60 },
  chucknorris: { minIntervalMs: 500, maxPerMinute: 60 },
  'meme-api': { minIntervalMs: 1000, maxPerMinute: 30 },
  dictionary: { minIntervalMs: 500, maxPerMinute: 60 },
  mymemory: { minIntervalMs: 1000, maxPerMinute: 20 },
  // Keyless CoinGecko is ~5/min shared per IP — stay under it.
  coingecko: { minIntervalMs: 3000, maxPerMinute: 4 },
  frankfurter: { minIntervalMs: 500, maxPerMinute: 60 },
  wikipedia: { minIntervalMs: 500, maxPerMinute: 60 },
  'countries.dev': { minIntervalMs: 500, maxPerMinute: 60 },
  nager: { minIntervalMs: 500, maxPerMinute: 60 }
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// --- text hygiene -------------------------------------------------
// Provider text is untrusted: never let it ping anyone, break the
// split delimiter, or blow past a chat-sized reply.
export function cleanApiText(text, max = 600) {
  let out = String(text ?? '')
    .replace(/@(everyone|here)/gi, '@\u200b$1')
    .replace(/<@[!&]?\d+>/g, '')
    .replace(/\|\|\|/g, '|')
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > max) out = `${out.slice(0, max - 1).trim()}…`;
  return out;
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç',
  ouml: 'ö', uuml: 'ü', auml: 'ä', ntilde: 'ñ', rsquo: '’',
  lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', deg: '°'
};
export function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi,
      (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi,
      (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

const fmtNum = (n, digits = 2) => Number(n).toLocaleString('en-US', {
  minimumFractionDigits: digits, maximumFractionDigits: digits
});
const fmtPrice = (n) => (Math.abs(n) >= 1
  ? fmtNum(n, 2)
  : Number(n).toPrecision(3).replace(/\.?0+$/, ''));

// WMO weather codes (Open-Meteo `weather_code`).
const WEATHER_CODES = {
  0: 'clear sky', 1: 'mostly clear', 2: 'partly cloudy',
  3: 'overcast', 45: 'foggy', 48: 'foggy', 51: 'light drizzle',
  53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle',
  57: 'freezing drizzle', 61: 'light rain', 63: 'rain',
  65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow',
  77: 'snow grains', 80: 'light showers', 81: 'showers',
  82: 'violent showers', 85: 'snow showers', 86: 'snow showers',
  95: 'thunderstorm', 96: 'thunderstorm w/ hail',
  99: 'thunderstorm w/ hail'
};

export const COIN_IDS = Object.freeze({
  btc: 'bitcoin', bitcoin: 'bitcoin',
  eth: 'ethereum', ethereum: 'ethereum',
  sol: 'solana', solana: 'solana',
  doge: 'dogecoin', dogecoin: 'dogecoin',
  xrp: 'ripple', ripple: 'ripple',
  ada: 'cardano', cardano: 'cardano',
  bnb: 'binancecoin', ltc: 'litecoin', litecoin: 'litecoin',
  dot: 'polkadot', polkadot: 'polkadot',
  link: 'chainlink', chainlink: 'chainlink',
  avax: 'avalanche-2', avalanche: 'avalanche-2',
  matic: 'matic-network', polygon: 'matic-network',
  shib: 'shiba-inu', pepe: 'pepe', ton: 'the-open-network',
  trx: 'tron', tron: 'tron', near: 'near', uni: 'uniswap',
  atom: 'cosmos', cosmos: 'cosmos', xlm: 'stellar',
  etc: 'ethereum-classic', fil: 'filecoin', arb: 'arbitrum',
  op: 'optimism', sui: 'sui', apt: 'aptos', inj: 'injective-protocol',
  usdt: 'tether', tether: 'tether', usdc: 'usd-coin'
});

// --- client -------------------------------------------------------
export function createFreeApis({
  fetchImpl = null, now = () => Date.now(),
  timeoutMs = API_TIMEOUT_MS, cacheMax = 300, rng = Math.random
} = {}) {
  const doFetch = fetchImpl ?? ((...a) => globalThis.fetch(...a));
  const cache = new Map(); // key -> { value, expires }
  const inflight = new Map(); // key -> Promise
  const pools = new Map(); // poolKey -> [items]
  const rate = new Map(); // provider -> { last, hits: [ts] }
  const stats = { calls: 0, cacheHits: 0, stale: 0, errors: 0 };

  async function checkRate(provider) {
    const limit = PROVIDER_LIMITS[provider]
      ?? { minIntervalMs: 500, maxPerMinute: 60 };
    const entry = rate.get(provider) ?? { last: 0, hits: [] };
    rate.set(provider, entry);
    // A short min-interval wait (geocode -> forecast on the same
    // provider) queues briefly instead of failing the ask; a
    // long one (OpenTDB's 5s rule, CoinGecko's keyless cap) or a
    // spent per-minute budget rejects to the fallback line.
    const wait = limit.minIntervalMs - (now() - entry.last);
    if (wait > 0 && wait <= 600) {
      await new Promise((r) => setTimeout(r, wait));
    }
    const t = now();
    entry.hits = entry.hits.filter((ts) => t - ts < MIN);
    if (t - entry.last < limit.minIntervalMs
      || entry.hits.length >= limit.maxPerMinute) {
      throw new ApiError('rate-limit', provider);
    }
    entry.last = t;
    entry.hits.push(t);
  }

  async function fetchJson(provider, url) {
    await checkRate(provider);
    stats.calls += 1;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(url, {
        signal: ctrl.signal,
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' }
      });
    } catch (e) {
      stats.errors += 1;
      throw new ApiError(
        e?.name === 'AbortError' ? 'timeout' : 'http', provider,
        String(e?.message ?? e).slice(0, 80));
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 404) {
      stats.errors += 1;
      throw new ApiError('not-found', provider);
    }
    if (res.status === 429) {
      stats.errors += 1;
      throw new ApiError('rate-limit', provider, 'provider 429');
    }
    if (!res.ok) {
      stats.errors += 1;
      throw new ApiError('http', provider, `HTTP ${res.status}`);
    }
    try {
      return await res.json();
    } catch {
      stats.errors += 1;
      throw new ApiError('bad-data', provider, 'not JSON');
    }
  }

  // Cached GET: fresh hit returns instantly, concurrent misses
  // share one request, and an expired entry is served stale if
  // the refetch fails (better a slightly old price than an error).
  async function cached(provider, key, ttlMs, url, parse) {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) {
      stats.cacheHits += 1;
      return hit.value;
    }
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
      try {
        const raw = await fetchJson(provider, url);
        const value = parse(raw);
        if (value == null) throw new ApiError('bad-data', provider);
        if (cache.size >= cacheMax) {
          cache.delete(cache.keys().next().value);
        }
        cache.set(key, { value, expires: now() + ttlMs });
        return value;
      } catch (e) {
        if (hit && e.kind !== 'not-found') {
          stats.stale += 1;
          return hit.value;
        }
        throw e;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, job);
    return job;
  }

  // Random endpoints: fetch a batch, serve one at a time.
  async function pooled(key, refill) {
    let pool = pools.get(key) ?? [];
    if (!pool.length) {
      pool = await refill();
      if (!pool.length) throw new ApiError('bad-data', key);
    }
    const idx = Math.floor(rng() * pool.length) % pool.length;
    const [item] = pool.splice(idx, 1);
    pools.set(key, pool);
    return item;
  }

  const enc = encodeURIComponent;

  // --- weather ----------------------------------------------------
  async function geocode(place) {
    const q = cleanApiText(place, 80);
    if (q.length < 2) throw new ApiError('not-found', 'open-meteo');
    return cached('open-meteo', `geo:${q.toLowerCase()}`, DAY,
      'https://geocoding-api.open-meteo.com/v1/search'
      + `?name=${enc(q)}&count=1&language=en&format=json`,
      (raw) => {
        const r = raw?.results?.[0];
        if (!r) throw new ApiError('not-found', 'open-meteo', q);
        return {
          name: r.name, country: r.country ?? '',
          admin1: r.admin1 ?? '', latitude: r.latitude,
          longitude: r.longitude, timezone: r.timezone ?? 'UTC',
          countryCode: r.country_code ?? ''
        };
      });
  }

  const placeLabel = (g) => [g.name,
    g.admin1 && g.admin1 !== g.name ? g.admin1 : null, g.country]
    .filter(Boolean).join(', ');

  async function weather(place) {
    const g = await geocode(place);
    const data = await cached('open-meteo',
      `wx:${g.latitude},${g.longitude}`, 10 * MIN,
      'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${g.latitude}&longitude=${g.longitude}`
      + '&current=temperature_2m,apparent_temperature,weather_code,'
      + 'wind_speed_10m,relative_humidity_2m'
      + '&daily=temperature_2m_max,temperature_2m_min,'
      + 'precipitation_probability_max&forecast_days=2&timezone=auto',
      (raw) => (raw?.current ? raw : null));
    const c = data.current;
    const cond = WEATHER_CODES[c.weather_code] ?? 'weird skies';
    const hi = data.daily?.temperature_2m_max?.[0];
    const lo = data.daily?.temperature_2m_min?.[0];
    const rain = data.daily?.precipitation_probability_max?.[0];
    let text = `${placeLabel(g).toLowerCase()} rn: `
      + `${Math.round(c.temperature_2m)}°C (feels `
      + `${Math.round(c.apparent_temperature)}°), ${cond}, `
      + `wind ${Math.round(c.wind_speed_10m)} km/h`;
    if (Number.isFinite(hi) && Number.isFinite(lo)) {
      text += `. today ${Math.round(lo)}–${Math.round(hi)}°`;
    }
    if (Number.isFinite(rain) && rain >= 30) {
      text += `, ${rain}% rain chance`;
    }
    return { text: `${text}. — Open-Meteo`, source: 'Open-Meteo' };
  }

  async function sunriseSunset(place) {
    const g = await geocode(place);
    const data = await cached('sunrise-sunset',
      `sun:${g.latitude},${g.longitude}:${new Date(now()).toISOString().slice(0, 10)}`,
      6 * HOUR,
      'https://api.sunrise-sunset.org/json'
      + `?lat=${g.latitude}&lng=${g.longitude}`
      + `&tzid=${enc(g.timezone)}&formatted=0`,
      (raw) => (raw?.status === 'OK' ? raw.results : null));
    const fmt = (iso) => new Intl.DateTimeFormat('en-US', {
      hour: 'numeric', minute: '2-digit', timeZone: g.timezone
    }).format(new Date(iso)).toLowerCase();
    return {
      text: `${placeLabel(g).toLowerCase()}: sunrise `
        + `${fmt(data.sunrise)}, sunset ${fmt(data.sunset)} `
        + `(local). — sunrise-sunset.org`,
      source: 'sunrise-sunset.org'
    };
  }

  // --- fun ----------------------------------------------------------
  const JOKE_CATEGORIES = {
    programming: 'Programming', code: 'Programming',
    pun: 'Pun', puns: 'Pun', misc: 'Misc',
    spooky: 'Spooky', christmas: 'Christmas'
  };

  async function joke(category = '') {
    const cat = JOKE_CATEGORIES[String(category).toLowerCase()]
      ?? 'Any';
    const text = await pooled(`joke:${cat}`, async () => {
      const raw = await fetchJson('jokeapi',
        `https://v2.jokeapi.dev/joke/${cat}`
        + '?safe-mode&blacklistFlags=nsfw,religious,political,'
        + 'racist,sexist,explicit&amount=5');
      const jokes = raw?.jokes ?? (raw?.error === false ? [raw] : []);
      return jokes
        .filter((j) => j.safe !== false)
        .map((j) => (j.type === 'twopart'
          ? `${j.setup} ${j.delivery}` : j.joke))
        .filter(Boolean)
        .map((t) => cleanApiText(decodeEntities(t), 500));
    });
    return { text, source: 'JokeAPI' };
  }

  async function trivia() {
    const q = await pooled('trivia', async () => {
      const raw = await fetchJson('opentdb',
        'https://opentdb.com/api.php?amount=5&type=multiple');
      if (raw?.response_code !== 0) {
        throw new ApiError('bad-data', 'opentdb');
      }
      return raw.results.map((r) => ({
        category: cleanApiText(decodeEntities(r.category), 60),
        question: cleanApiText(decodeEntities(r.question), 300),
        correct: cleanApiText(decodeEntities(r.correct_answer), 120),
        wrong: (r.incorrect_answers ?? [])
          .map((a) => cleanApiText(decodeEntities(a), 120))
      }));
    });
    const choices = [q.correct, ...q.wrong]
      .map((c) => [rng(), c]).sort((a, b) => a[0] - b[0])
      .map(([, c]) => c);
    const letters = ['a', 'b', 'c', 'd'];
    const list = choices
      .map((c, i) => `${letters[i]}) ${c}`).join('  ');
    return {
      text: `trivia (${q.category.toLowerCase()}): ${q.question}\n`
        + `${list}\nanswer: ||${q.correct}|| — Open Trivia DB`,
      source: 'Open Trivia DB'
    };
  }

  async function catFact() {
    const text = await pooled('catfact', async () => {
      const raw = await fetchJson('catfact',
        'https://catfact.ninja/facts?limit=5&max_length=220');
      const facts = (raw?.data ?? []).map((d) => d.fact).filter(Boolean);
      if (facts.length) return facts.map((t) => cleanApiText(t, 300));
      const one = await fetchJson('catfact', 'https://catfact.ninja/fact');
      return one?.fact ? [cleanApiText(one.fact, 300)] : [];
    });
    return { text: `cat fact: ${text}`, source: 'catfact.ninja' };
  }

  async function dogFact() {
    const text = await pooled('dogfact', async () => {
      const raw = await fetchJson('dogapi',
        'https://dogapi.dog/api/v2/facts?limit=5');
      return (raw?.data ?? [])
        .map((d) => d?.attributes?.body).filter(Boolean)
        .map((t) => cleanApiText(t, 300));
    });
    return { text: `dog fact: ${text}`, source: 'dogapi.dog' };
  }

  async function uselessFact() {
    const text = await pooled('useless', async () => {
      const raw = await fetchJson('uselessfacts',
        'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en');
      return raw?.text
        ? [cleanApiText(decodeEntities(raw.text), 300)] : [];
    });
    return { text: `useless fact: ${text}`, source: 'Useless Facts' };
  }

  async function advice() {
    // Advice Slip caches server-side for 2s; min interval covers it.
    const text = await pooled('advice', async () => {
      const raw = await fetchJson('adviceslip',
        'https://api.adviceslip.com/advice');
      return raw?.slip?.advice
        ? [cleanApiText(raw.slip.advice, 300)] : [];
    });
    return { text: text.toLowerCase(), source: 'Advice Slip' };
  }

  async function chuckNorris() {
    const text = await pooled('chuck', async () => {
      const raw = await fetchJson('chucknorris',
        'https://api.chucknorris.io/jokes/random');
      return raw?.value ? [cleanApiText(raw.value, 300)] : [];
    });
    return { text, source: 'chucknorris.io' };
  }

  async function meme(subreddit = '') {
    const sub = String(subreddit).replace(/[^a-z0-9_]/gi, '').slice(0, 30);
    const item = await pooled(`meme:${sub || 'any'}`, async () => {
      const raw = await fetchJson('meme-api',
        `https://meme-api.com/gimme/${sub ? `${enc(sub)}/` : ''}10`);
      const memes = raw?.memes ?? (raw?.url ? [raw] : []);
      return memes
        .filter((m) => m && !m.nsfw && !m.spoiler
          && /^https:\/\/i\.redd\.it\//.test(m.url ?? ''))
        .map((m) => ({
          title: cleanApiText(m.title, 140),
          url: m.url, subreddit: cleanApiText(m.subreddit, 40)
        }));
    });
    return {
      text: `${item.title} (r/${item.subreddit})\n${item.url}`,
      source: 'meme-api.com'
    };
  }

  async function fact(kind = '') {
    const k = String(kind).toLowerCase();
    if (k.includes('cat')) return catFact();
    if (k.includes('dog')) return dogFact();
    if (k.includes('useless') || k.includes('random')) {
      return uselessFact();
    }
    const pick = [catFact, dogFact, uselessFact][
      Math.floor(rng() * 3) % 3];
    return pick();
  }

  // --- words --------------------------------------------------------
  async function define(word) {
    const w = cleanApiText(word, 40).toLowerCase()
      .replace(/[^a-z'-]/g, '');
    if (!w) throw new ApiError('not-found', 'dictionary');
    const entry = await cached('dictionary', `def:${w}`, 7 * DAY,
      `https://api.dictionaryapi.dev/api/v2/entries/en/${enc(w)}`,
      (raw) => (Array.isArray(raw) && raw[0] ? raw[0] : null));
    const meaning = entry.meanings?.[0];
    const def = meaning?.definitions?.[0];
    if (!def?.definition) throw new ApiError('bad-data', 'dictionary');
    const phonetic = entry.phonetic
      ?? entry.phonetics?.find((p) => p.text)?.text ?? '';
    let text = `${w}${phonetic ? ` ${phonetic}` : ''} `
      + `(${meaning.partOfSpeech ?? 'word'}): `
      + cleanApiText(def.definition, 320);
    if (def.example) {
      text += ` — “${cleanApiText(def.example, 140)}”`;
    }
    return {
      text: `${text} (Wiktionary via dictionaryapi.dev)`,
      source: 'dictionaryapi.dev'
    };
  }

  async function translate(text, to, from = 'en') {
    const q = cleanApiText(text, 450);
    if (!q) throw new ApiError('bad-data', 'mymemory', 'empty text');
    const pair = `${from}|${to}`;
    const out = await cached('mymemory',
      `tr:${pair}:${q.toLowerCase()}`, DAY,
      'https://api.mymemory.translated.net/get'
      + `?q=${enc(q)}&langpair=${enc(pair)}&mt=1`,
      (raw) => {
        if (raw?.quotaFinished) {
          throw new ApiError('quota', 'mymemory',
            'daily free chars used up');
        }
        const t = raw?.responseData?.translatedText;
        if (!t || Number(raw.responseStatus) >= 400) {
          throw new ApiError('bad-data', 'mymemory');
        }
        return cleanApiText(decodeEntities(t), 500);
      });
    return { text: out, source: 'MyMemory' };
  }

  // --- money --------------------------------------------------------
  async function price(coin) {
    const key = String(coin ?? '').toLowerCase().trim()
      .replace(/^\$/, '');
    const id = COIN_IDS[key]
      ?? (/^[a-z0-9-]{2,40}$/.test(key) ? key : null);
    if (!id) throw new ApiError('not-found', 'coingecko', key);
    const data = await cached('coingecko', `price:${id}`, MIN,
      'https://api.coingecko.com/api/v3/simple/price'
      + `?ids=${enc(id)}&vs_currencies=usd&include_24hr_change=true`,
      (raw) => (raw?.[id]?.usd != null ? raw[id] : null));
    const change = data.usd_24h_change;
    const arrow = Number.isFinite(change)
      ? ` (${change >= 0 ? '+' : ''}${change.toFixed(1)}% 24h)` : '';
    return {
      text: `${key.toUpperCase()} $${fmtPrice(data.usd)}${arrow} `
        + '— CoinGecko',
      source: 'CoinGecko'
    };
  }

  async function convert(amount, from, to) {
    const amt = Number(amount);
    const f = String(from).toUpperCase();
    const t = String(to).toUpperCase();
    if (!Number.isFinite(amt) || amt <= 0
      || !/^[A-Z]{3}$/.test(f) || !/^[A-Z]{3}$/.test(t)) {
      throw new ApiError('bad-data', 'frankfurter', 'bad conversion');
    }
    if (f === t) {
      return { text: `${fmtNum(amt)} ${f} is ${fmtNum(amt)} ${t} lol`,
        source: 'Frankfurter' };
    }
    let rateInfo;
    try {
      rateInfo = await cached('frankfurter', `fx:${f}:${t}`, HOUR,
        `https://api.frankfurter.dev/v2/rate/${f}/${t}`,
        (raw) => (Number.isFinite(raw?.rate)
          ? { rate: raw.rate, date: raw.date } : null));
    } catch (e) {
      if (e.kind === 'not-found') throw e;
      // v1 stays available indefinitely per Frankfurter changelog.
      rateInfo = await cached('frankfurter', `fx1:${f}:${t}`, HOUR,
        'https://api.frankfurter.dev/v1/latest'
        + `?base=${f}&symbols=${t}`,
        (raw) => (Number.isFinite(raw?.rates?.[t])
          ? { rate: raw.rates[t], date: raw.date } : null));
    }
    return {
      text: `${fmtNum(amt)} ${f} ≈ ${fmtNum(amt * rateInfo.rate)} ${t} `
        + `(1 ${f} = ${fmtNum(rateInfo.rate, 4)} ${t}, `
        + `${rateInfo.date} rate) — Frankfurter`,
      source: 'Frankfurter'
    };
  }

  // --- knowledge ------------------------------------------------------
  async function wiki(topic) {
    const q = cleanApiText(topic, 100);
    if (!q) throw new ApiError('not-found', 'wikipedia');
    const title = q.replace(/\s+/g, '_');
    const page = await cached('wikipedia',
      `wiki:${q.toLowerCase()}`, DAY,
      'https://en.wikipedia.org/api/rest_v1/page/summary/'
      + enc(title),
      (raw) => (raw?.extract ? raw : null));
    const link = page.content_urls?.desktop?.page
      ?? `https://en.wikipedia.org/wiki/${enc(title)}`;
    const extract = cleanApiText(page.extract, 420);
    const note = page.type === 'disambiguation'
      ? ' (that name is ambiguous btw)' : '';
    return {
      text: `${cleanApiText(page.title, 80)}: ${extract}${note}\n`
        + `${link} — Wikipedia (CC BY-SA)`,
      source: 'Wikipedia'
    };
  }

  async function country(nameOrCode) {
    const q = cleanApiText(nameOrCode, 60);
    if (!q) throw new ApiError('not-found', 'countries.dev');
    const isCode = /^[a-z]{2,3}$/i.test(q) && q === q.toUpperCase()
      || /^[A-Z]{2,3}$/.test(q);
    const data = await cached('countries.dev',
      `country:${q.toLowerCase()}`, 7 * DAY,
      isCode
        ? `https://countries.dev/alpha/${enc(q.toUpperCase())}`
        : `https://countries.dev/name/${enc(q)}`,
      (raw) => {
        const c = Array.isArray(raw) ? raw[0] : raw;
        return c?.name ? c : null;
      });
    const langs = (data.languages ?? [])
      .map((l) => l.name).filter(Boolean).slice(0, 3).join(', ');
    const curr = (data.currencies ?? [])
      .map((c) => c.code).filter(Boolean).join(', ');
    const bits = [
      data.capital ? `capital ${data.capital}` : null,
      data.region ? data.region : null,
      Number.isFinite(data.population)
        ? `pop ~${(data.population / 1e6).toFixed(1)}m` : null,
      langs ? `speaks ${langs}` : null,
      curr ? `money ${curr}` : null
    ].filter(Boolean).join(' · ');
    return {
      text: `${data.flag ? `${data.flag} ` : ''}${data.name} — ${bits}.`,
      source: 'countries.dev'
    };
  }

  async function holidays(code, year = null) {
    const cc = String(code ?? '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) {
      throw new ApiError('bad-data', 'nager', 'need country code');
    }
    const y = Number(year) || new Date(now()).getUTCFullYear();
    let list;
    try {
      list = await cached('nager', `hol:${cc}:${y}`, DAY,
        `https://nagerholidays.com/api/v4/Holidays/${cc}/${y}`,
        (raw) => (Array.isArray(raw) ? raw.map((h) => ({
          date: h.date, name: h.name,
          national: h.nationalHoliday !== false
        })) : null));
    } catch (e) {
      if (e.kind === 'not-found') throw e;
      list = await cached('nager', `hol3:${cc}:${y}`, DAY,
        `https://date.nager.at/api/v3/PublicHolidays/${y}/${cc}`,
        (raw) => (Array.isArray(raw) ? raw.map((h) => ({
          date: h.date, name: h.name, national: h.global !== false
        })) : null));
    }
    const national = list.filter((h) => h.national);
    const today = new Date(now()).toISOString().slice(0, 10);
    const upcoming = national.filter((h) => h.date >= today);
    const show = (upcoming.length && y === new Date(now()).getUTCFullYear()
      ? upcoming : national).slice(0, 4);
    if (!show.length) throw new ApiError('not-found', 'nager', cc);
    const lines = show.map((h) => `${h.date} ${cleanApiText(h.name, 60)}`);
    return {
      text: `${cc} holidays${upcoming.length ? ' coming up' : ` ${y}`}: `
        + `${lines.join(' · ')} — Nager.Date`,
      source: 'Nager.Date'
    };
  }

  return {
    weather, sunriseSunset, joke, trivia, fact, catFact, dogFact,
    uselessFact, advice, chuckNorris, meme, define, translate,
    price, convert, wiki, country, holidays, geocode,
    stats: () => ({ ...stats, cached: cache.size }),
    clearCache: () => { cache.clear(); pools.clear(); }
  };
}

// Shared instance for the live bot; tests build their own.
export const freeApis = createFreeApis();
