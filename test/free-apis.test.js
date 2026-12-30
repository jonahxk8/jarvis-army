// Free APIs: mocked fetch only — no network in tests. Covers the
// client guarantees (cache, rate limit, timeout, stale-if-error,
// pool batching, nsfw meme filtering, mention hygiene) plus the
// natural-intent / !command parsing and toggle behavior.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ApiError, createFreeApis, cleanApiText, decodeEntities,
  API_GROUPS, API_SYSTEM_KEYS, SKIPPED_APIS
} from '../src/free-apis.js';
import {
  API_COMMANDS, parseApiIntent, parseApiCommand, runApiIntent,
  apiReplyForText, apisListText
} from '../src/api-intents.js';

const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

// Router mock: match URL substring -> body (or handler fn).
function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(String(url));
    for (const [needle, body] of Object.entries(routes)) {
      if (String(url).includes(needle)) {
        return typeof body === 'function'
          ? body(String(url), opts) : jsonRes(body);
      }
    }
    return jsonRes({ error: 'no route' }, 404);
  };
  return { fetchImpl, calls };
}

const GEO = {
  results: [{
    name: 'Berlin', country: 'Germany', admin1: 'State of Berlin',
    latitude: 52.52, longitude: 13.41, timezone: 'Europe/Berlin',
    country_code: 'DE'
  }]
};
const FORECAST = {
  current: {
    temperature_2m: 7.4, apparent_temperature: 4.1,
    weather_code: 61, wind_speed_10m: 12.3,
    relative_humidity_2m: 80
  },
  daily: {
    temperature_2m_max: [9.2], temperature_2m_min: [3.1],
    precipitation_probability_max: [70]
  }
};

test('weather: geocode + forecast, casual line, attribution, cached', async () => {
  const { fetchImpl, calls } = mockFetch({
    'geocoding-api': GEO, 'api.open-meteo.com': FORECAST
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.weather('berlin');
  assert.match(out.text, /berlin/i);
  assert.match(out.text, /7°C/);
  assert.match(out.text, /light rain/);
  assert.match(out.text, /Open-Meteo/);
  const again = await apis.weather('berlin');
  assert.equal(again.text, out.text);
  assert.equal(calls.length, 2, 'second call fully cached');
});

test('weather: unknown place is not-found, not a crash', async () => {
  const { fetchImpl } = mockFetch({
    'geocoding-api': { results: [] }
  });
  const apis = createFreeApis({ fetchImpl });
  await assert.rejects(() => apis.weather('zzzzqq'),
    (e) => e instanceof ApiError && e.kind === 'not-found');
});

test('sunrise: local times via geocoded timezone', async () => {
  const { fetchImpl } = mockFetch({
    'geocoding-api': GEO,
    'sunrise-sunset': {
      status: 'OK',
      results: {
        sunrise: '2026-12-30T07:15:00+00:00',
        sunset: '2026-12-30T15:00:00+00:00'
      }
    }
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.sunriseSunset('berlin');
  assert.match(out.text, /sunrise 8:15 am/); // Berlin = UTC+1
  assert.match(out.text, /sunset 4:00 pm/);
});

test('joke: safe-mode batch pool, one fetch serves many', async () => {
  const { fetchImpl, calls } = mockFetch({
    'jokeapi.dev': {
      error: false,
      jokes: [
        { type: 'single', joke: 'joke one', safe: true },
        { type: 'twopart', setup: 'setup?', delivery: 'punch',
          safe: true },
        { type: 'single', joke: 'unsafe one', safe: false }
      ]
    }
  });
  const apis = createFreeApis({ fetchImpl, rng: () => 0 });
  const a = await apis.joke();
  const b = await apis.joke();
  assert.notEqual(a.text, b.text);
  assert.ok(!a.text.includes('unsafe') && !b.text.includes('unsafe'));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /safe-mode/);
  assert.match(calls[0], /blacklistFlags=/);
});

test('trivia: entities decoded, answer spoilered, attributed', async () => {
  const { fetchImpl } = mockFetch({
    'opentdb.com': {
      response_code: 0,
      results: [{
        category: 'General', type: 'multiple',
        question: 'What is &quot;2+2&quot;?',
        correct_answer: '4',
        incorrect_answers: ['3', '5', '22']
      }]
    }
  });
  const apis = createFreeApis({ fetchImpl, rng: () => 0.5 });
  const out = await apis.trivia();
  assert.match(out.text, /What is "2\+2"\?/);
  assert.match(out.text, /\|\|4\|\|/);
  assert.match(out.text, /Open Trivia DB/);
});

test('facts: cat/dog/useless shapes', async () => {
  const { fetchImpl } = mockFetch({
    'catfact.ninja/facts': { data: [{ fact: 'cats sleep a lot' }] },
    'dogapi.dog': {
      data: [{ attributes: { body: 'dogs dream' } }]
    },
    'uselessfacts': { text: 'honey never spoils' }
  });
  const apis = createFreeApis({ fetchImpl });
  assert.match((await apis.fact('cat')).text, /cat fact: cats/);
  assert.match((await apis.fact('dog')).text, /dog fact: dogs/);
  assert.match((await apis.fact('useless')).text, /honey/);
});

test('advice + chuck', async () => {
  const { fetchImpl } = mockFetch({
    'adviceslip': { slip: { id: 1, advice: 'Drink water.' } },
    'chucknorris': { value: 'Chuck Norris counted to infinity.' }
  });
  const apis = createFreeApis({ fetchImpl });
  assert.equal((await apis.advice()).text, 'drink water.');
  assert.match((await apis.chuckNorris()).text, /infinity/);
});

test('meme: nsfw/spoiler filtered, only i.redd.it images', async () => {
  const { fetchImpl } = mockFetch({
    'meme-api.com': {
      count: 3,
      memes: [
        { title: 'bad', url: 'https://i.redd.it/a.jpg',
          nsfw: true, spoiler: false, subreddit: 'x' },
        { title: 'spoiled', url: 'https://i.redd.it/b.jpg',
          nsfw: false, spoiler: true, subreddit: 'x' },
        { title: 'good one', url: 'https://i.redd.it/c.jpg',
          nsfw: false, spoiler: false, subreddit: 'memes' }
      ]
    }
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.meme();
  assert.match(out.text, /good one/);
  assert.match(out.text, /i\.redd\.it\/c\.jpg/);
});

test('define: first meaning + phonetic + attribution', async () => {
  const { fetchImpl } = mockFetch({
    'dictionaryapi.dev': [{
      word: 'ephemeral', phonetic: '/ɪˈfɛm(ə)rəl/',
      meanings: [{
        partOfSpeech: 'adjective',
        definitions: [{
          definition: 'Lasting for a very short time.',
          example: 'fashions are ephemeral'
        }]
      }]
    }]
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.define('Ephemeral');
  assert.match(out.text, /ephemeral/);
  assert.match(out.text, /very short time/);
  assert.match(out.text, /Wiktionary/);
});

test('translate: MyMemory shape, quota error kind', async () => {
  const ok = mockFetch({
    'mymemory': {
      responseData: { translatedText: 'hola' },
      responseStatus: 200, quotaFinished: false
    }
  });
  const apis = createFreeApis({ fetchImpl: ok.fetchImpl });
  assert.equal((await apis.translate('hello', 'es')).text, 'hola');
  assert.match(ok.calls[0], /langpair=en%7Ces/);
  assert.match(ok.calls[0], /mt=1/);

  const spent = mockFetch({
    'mymemory': {
      responseData: { translatedText: 'QUERY LENGTH LIMIT' },
      responseStatus: 403, quotaFinished: true
    }
  });
  const apis2 = createFreeApis({ fetchImpl: spent.fetchImpl });
  await assert.rejects(() => apis2.translate('hello', 'es'),
    (e) => e.kind === 'quota');
});

test('price: symbol map, 24h change, 60s cache', async () => {
  const { fetchImpl, calls } = mockFetch({
    'coingecko': { bitcoin: { usd: 97412.5, usd_24h_change: 2.34 } }
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.price('btc');
  assert.match(out.text, /BTC \$97,412\.50 \(\+2\.3% 24h\)/);
  assert.match(out.text, /CoinGecko/);
  await apis.price('bitcoin');
  assert.equal(calls.length, 1, 'cached within the minute');
});

test('price: keyless rate cap is enforced client-side', async () => {
  let t = 1_000_000;
  const { fetchImpl } = mockFetch({
    'coingecko': (url) => {
      const id = new URL(url).searchParams.get('ids');
      return jsonRes({ [id]: { usd: 1, usd_24h_change: 0 } });
    }
  });
  const apis = createFreeApis({ fetchImpl, now: () => t });
  for (const coin of ['btc', 'eth', 'sol', 'doge']) {
    await apis.price(coin);
    t += 3100; // past min interval, inside the minute window
  }
  await assert.rejects(() => apis.price('xrp'),
    (e) => e.kind === 'rate-limit');
});

test('convert: Frankfurter v2 rate + date, v1 fallback', async () => {
  const v2 = mockFetch({
    'frankfurter.dev/v2': { date: '2026-12-30', base: 'USD',
      quote: 'EUR', rate: 0.93683 }
  });
  const apis = createFreeApis({ fetchImpl: v2.fetchImpl });
  const out = await apis.convert(100, 'USD', 'EUR');
  assert.match(out.text, /100\.00 USD ≈ 93\.68 EUR/);
  assert.match(out.text, /2026-12-30/);

  const fallback = mockFetch({
    'frankfurter.dev/v2': () => jsonRes({}, 500),
    'frankfurter.dev/v1': {
      amount: 1, base: 'USD', date: '2026-12-29',
      rates: { EUR: 0.93791 }
    }
  });
  // min-interval would block the instant fallback; advance clock
  let t = 5_000_000;
  const apis2 = createFreeApis({
    fetchImpl: async (url, opts) => {
      const r = await fallback.fetchImpl(url, opts);
      t += 1000;
      return r;
    },
    now: () => t
  });
  assert.match((await apis2.convert(10, 'USD', 'EUR')).text,
    /9\.38 EUR/);
});

test('wiki: extract + link + CC attribution, disambiguation note', async () => {
  const { fetchImpl, calls } = mockFetch({
    'wikipedia.org': {
      title: 'Dhaka', type: 'standard',
      extract: 'Dhaka is the capital of Bangladesh.',
      content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Dhaka' } }
    }
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.wiki('Dhaka');
  assert.match(out.text, /capital of Bangladesh/);
  assert.match(out.text, /CC BY-SA/);
  assert.match(calls[0], /page\/summary\/Dhaka/);
});

test('country: countries.dev v2-like shape', async () => {
  const { fetchImpl } = mockFetch({
    'countries.dev': {
      name: 'Bangladesh', capital: 'Dhaka', region: 'Asia',
      population: 169356251, flag: '🇧🇩',
      languages: [{ name: 'Bengali' }],
      currencies: [{ code: 'BDT' }]
    }
  });
  const apis = createFreeApis({ fetchImpl });
  const out = await apis.country('Bangladesh');
  assert.match(out.text, /capital Dhaka/);
  assert.match(out.text, /BDT/);
});

test('holidays: Nager v4 upcoming national only', async () => {
  const { fetchImpl } = mockFetch({
    'nagerholidays.com': [
      { date: '2026-01-01', name: "New Year's Day",
        nationalHoliday: true },
      { date: '2026-12-25', name: 'Christmas Day',
        nationalHoliday: true },
      { date: '2026-12-26', name: 'Regional Thing',
        nationalHoliday: false }
    ]
  });
  const apis = createFreeApis({
    fetchImpl,
    now: () => Date.parse('2026-12-20T00:00:00Z')
  });
  const out = await apis.holidays('US');
  assert.match(out.text, /2026-12-25 Christmas Day/);
  assert.doesNotMatch(out.text, /Regional/);
  assert.doesNotMatch(out.text, /New Year/);
});

test('timeout: slow provider aborts at the cap', async () => {
  const fetchImpl = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    });
  });
  const apis = createFreeApis({ fetchImpl, timeoutMs: 30 });
  await assert.rejects(() => apis.advice(),
    (e) => e.kind === 'timeout');
});

test('stale-if-error: expired cache beats an outage', async () => {
  let t = 10_000_000;
  let down = false;
  const fetchImpl = async () => (down
    ? jsonRes({}, 503)
    : jsonRes({ bitcoin: { usd: 100, usd_24h_change: 1 } }));
  const apis = createFreeApis({ fetchImpl, now: () => t });
  assert.match((await apis.price('btc')).text, /\$100/);
  t += 61_000; // cache expired, min interval long past
  down = true;
  assert.match((await apis.price('btc')).text, /\$100/);
  assert.equal(apis.stats().stale, 1);
});

test('provider text cannot ping or break the split marker', () => {
  assert.equal(cleanApiText('@everyone ||| <@123> hi'),
    '@\u200beveryone | hi');
  assert.equal(decodeEntities('&quot;a&quot; &#39;b&#39;'),
    '"a" \'b\'');
});

test('groups + skipped list are complete and honest', () => {
  assert.deepEqual([...API_SYSTEM_KEYS].sort(), [
    'apiFun', 'apiKnowledge', 'apiMoney', 'apiWeather', 'apiWords'
  ]);
  for (const g of Object.values(API_GROUPS)) {
    assert.ok(g.apis.length >= 2 && g.label && g.desc);
  }
  const skipped = SKIPPED_APIS.map(([n]) => n).join(' ');
  assert.match(skipped, /REST Countries/);
  assert.match(skipped, /NASA/);
  assert.match(skipped, /Urban Dictionary/);
  assert.match(skipped, /IP geolocation/);
});

// --- intents ---------------------------------------------------------

test('natural intents: explicit asks match', () => {
  assert.deepEqual(parseApiIntent('whats the weather in berlin'),
    { kind: 'weather', place: 'berlin' });
  assert.deepEqual(parseApiIntent('jarvis tell me a joke'),
    { kind: 'joke', category: '' });
  assert.deepEqual(parseApiIntent('btc price'),
    { kind: 'price', coin: 'btc' });
  assert.deepEqual(parseApiIntent('how much is eth rn'),
    { kind: 'price', coin: 'eth' });
  assert.deepEqual(parseApiIntent('100 usd to eur'),
    { kind: 'convert', amount: 100, from: 'USD', to: 'EUR' });
  assert.deepEqual(parseApiIntent('50 dollars to pounds'),
    { kind: 'convert', amount: 50, from: 'USD', to: 'GBP' });
  assert.deepEqual(parseApiIntent('what does ephemeral mean'),
    { kind: 'define', word: 'ephemeral' });
  assert.deepEqual(
    parseApiIntent('translate good morning to spanish'),
    { kind: 'translate', phrase: 'good morning', to: 'es',
      toName: 'spanish' });
  assert.deepEqual(parseApiIntent('how do you say thank you in french'),
    { kind: 'translate', phrase: 'thank you', to: 'fr',
      toName: 'french' });
  assert.deepEqual(parseApiIntent('cat fact'),
    { kind: 'fact', factKind: 'cat' });
  assert.deepEqual(parseApiIntent('quiz me'), { kind: 'trivia' });
  assert.deepEqual(parseApiIntent('wiki dhaka'),
    { kind: 'wiki', topic: 'dhaka' });
  assert.deepEqual(parseApiIntent('capital of bangladesh'),
    { kind: 'country', name: 'bangladesh' });
  assert.deepEqual(parseApiIntent('next holidays in us'),
    { kind: 'holidays', code: 'US', year: null });
  assert.deepEqual(parseApiIntent('sunset in dhaka'),
    { kind: 'sunrise', place: 'dhaka' });
});

test('natural intents: ambient talk does not hijack', () => {
  for (const text of [
    'the weather is crazy today',
    'that joke was ass',
    'btc is dumping rn',
    'who is maxim',
    'what does he mean by that',
    'translate this for me',
    'i need advice on my build',
    'that meme killed me',
    'price of fame is too high lol',
    'how much is that skin'
  ]) {
    // "how much is that" is excluded by the pronoun guard; the
    // rest simply are not explicit asks.
    const intent = parseApiIntent(text);
    assert.equal(intent, null, `should not match: ${text}`);
  }
});

test('commands: parse + usage', () => {
  for (const cmd of ['weather', 'joke', 'trivia', 'define',
    'translate', 'price', 'convert', 'wiki', 'fact', 'apis']) {
    assert.ok(API_COMMANDS.includes(cmd), cmd);
  }
  assert.deepEqual(parseApiCommand('weather', 'new york'),
    { kind: 'weather', place: 'new york' });
  assert.equal(parseApiCommand('weather', '').kind, 'usage');
  assert.deepEqual(parseApiCommand('convert', '100 usd eur'),
    { kind: 'convert', amount: 100, from: 'USD', to: 'EUR' });
  assert.deepEqual(parseApiCommand('translate', 'hello to arabic'),
    { kind: 'translate', phrase: 'hello', to: 'ar',
      toName: 'arabic' });
  assert.deepEqual(parseApiCommand('holidays', 'BD 2027'),
    { kind: 'holidays', code: 'BD', year: 2027 });
  assert.equal(parseApiCommand('doctor', ''), null);
});

test('executor: toggles, fallbacks, apis list', async () => {
  const { fetchImpl } = mockFetch({
    'jokeapi.dev': {
      error: false,
      jokes: [{ type: 'single', joke: 'a joke', safe: true }]
    }
  });
  const apis = createFreeApis({ fetchImpl });
  // natural ask, group off -> null (brain handles the turn)
  assert.equal(await apiReplyForText('tell me a joke', {
    apis, enabled: () => false
  }), null);
  // command, group off -> says so
  assert.match(await runApiIntent(
    parseApiCommand('joke', ''),
    { apis, enabled: () => false, fromCommand: true }),
  /off rn/);
  // on -> the joke
  assert.equal(await apiReplyForText('tell me a joke', { apis }),
    'a joke');
  // provider down -> honest fallback, never invented data
  const down = createFreeApis({
    fetchImpl: async () => jsonRes({}, 503)
  });
  assert.match(await runApiIntent(
    parseApiCommand('joke', ''), { apis: down, fromCommand: true }),
  /down rn/);
  // !apis lists groups, commands, skipped
  const list = apisListText(() => true, '!');
  assert.match(list, /Weather APIs/);
  assert.match(list, /!weather <place>/);
  assert.match(list, /REST Countries/);
});
