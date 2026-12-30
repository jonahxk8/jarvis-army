// Natural chat intents + !commands for the free APIs.
//
// Two entry points, one executor:
//   parseApiIntent(text)   — conservative natural-language asks
//     ("whats the weather in berlin", "tell me a joke", "btc
//     price", "100 usd to eur"). Only explicit asks match; ambient
//     mentions ("weather is crazy today") never hijack a convo.
//     The brain only calls this on directed turns.
//   parseApiCommand(cmd, arg) — !weather/!joke/... for anyone.
//   runApiIntent(intent, { apis, enabled, prefix }) -> reply text
//     or null when the group is toggled off and the ask was
//     natural (the normal brain then handles the turn). Commands
//     always answer, even if only to say the group is off.
//
// Replies stay in the bots' casual voice; provider failures get
// an honest "couldn't reach it" line, never a made-up answer.

import { API_GROUPS, SKIPPED_APIS, freeApis } from './free-apis.js';

export const API_COMMANDS = Object.freeze([
  'weather', 'sunrise', 'sunset', 'joke', 'trivia', 'define',
  'translate', 'price', 'convert', 'wiki', 'fact', 'meme',
  'advice', 'country', 'holidays', 'holiday', 'apis'
]);

const GROUP_OF = {
  weather: 'weather', sunrise: 'weather',
  joke: 'fun', trivia: 'fun', fact: 'fun', meme: 'fun',
  advice: 'fun', chuck: 'fun',
  define: 'words', translate: 'words',
  price: 'money', convert: 'money',
  wiki: 'knowledge', country: 'knowledge', holidays: 'knowledge'
};

export const LANGUAGES = Object.freeze({
  english: 'en', spanish: 'es', french: 'fr', arabic: 'ar',
  bangla: 'bn', bengali: 'bn', urdu: 'ur', hindi: 'hi',
  german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru',
  japanese: 'ja', korean: 'ko', chinese: 'zh-CN', turkish: 'tr',
  dutch: 'nl', polish: 'pl', somali: 'so', amharic: 'am',
  persian: 'fa', farsi: 'fa', pashto: 'ps', punjabi: 'pa',
  tamil: 'ta', telugu: 'te', vietnamese: 'vi', thai: 'th',
  indonesian: 'id', malay: 'ms', filipino: 'tl', tagalog: 'tl',
  swahili: 'sw', yoruba: 'yo', igbo: 'ig', hausa: 'ha',
  hebrew: 'he', greek: 'el', ukrainian: 'uk', romanian: 'ro',
  czech: 'cs', hungarian: 'hu', swedish: 'sv', norwegian: 'no',
  danish: 'da', finnish: 'fi', yemen: 'ar', yemeni: 'ar'
});
const LANG_NAMES = Object.keys(LANGUAGES).join('|');

const CURRENCY_NAMES = {
  dollar: 'USD', dollars: 'USD', usd: 'USD', buck: 'USD',
  bucks: 'USD', euro: 'EUR', euros: 'EUR', eur: 'EUR',
  pound: 'GBP', pounds: 'GBP', gbp: 'GBP', yen: 'JPY',
  jpy: 'JPY', rupee: 'INR', rupees: 'INR', inr: 'INR',
  taka: 'BDT', bdt: 'BDT', riyal: 'SAR', sar: 'SAR',
  dirham: 'AED', aed: 'AED', dinar: 'KWD', kwd: 'KWD',
  franc: 'CHF', chf: 'CHF', won: 'KRW', krw: 'KRW',
  yuan: 'CNY', cny: 'CNY', ruble: 'RUB', rub: 'RUB',
  lira: 'TRY', try: 'TRY', peso: 'MXN', mxn: 'MXN',
  real: 'BRL', brl: 'BRL', rand: 'ZAR', zar: 'ZAR',
  naira: 'NGN', ngn: 'NGN', shilling: 'KES', kes: 'KES',
  cad: 'CAD', aud: 'AUD', nzd: 'NZD', pkr: 'PKR',
  rupiah: 'IDR', idr: 'IDR', ringgit: 'MYR', myr: 'MYR',
  baht: 'THB', thb: 'THB', dong: 'VND', vnd: 'VND',
  peso_ph: 'PHP', php: 'PHP', sek: 'SEK', nok: 'NOK',
  dkk: 'DKK', pln: 'PLN', czk: 'CZK', huf: 'HUF', ils: 'ILS',
  egp: 'EGP', qar: 'QAR', omr: 'OMR', bhd: 'BHD', jod: 'JOD',
  lbp: 'LBP', iqd: 'IQD', yer: 'YER', afn: 'AFN', lkr: 'LKR',
  npr: 'NPR', mmk: 'MMK', khr: 'KHR', sgd: 'SGD', hkd: 'HKD',
  twd: 'TWD'
};
const currencyCode = (raw) => {
  const k = String(raw ?? '').toLowerCase().trim();
  if (CURRENCY_NAMES[k]) return CURRENCY_NAMES[k];
  return /^[a-z]{3}$/.test(k) ? k.toUpperCase() : null;
};

// Country name -> ISO code for the common asks (holidays need a
// code; country info itself goes through countries.dev by name).
const COUNTRY_CODES = {
  usa: 'US', us: 'US', america: 'US', 'united states': 'US',
  uk: 'GB', britain: 'GB', england: 'GB', 'united kingdom': 'GB',
  canada: 'CA', mexico: 'MX', bangladesh: 'BD', india: 'IN',
  pakistan: 'PK', yemen: 'YE', 'saudi arabia': 'SA', uae: 'AE',
  dubai: 'AE', qatar: 'QA', kuwait: 'KW', oman: 'OM',
  bahrain: 'BH', jordan: 'JO', lebanon: 'LB', egypt: 'EG',
  turkey: 'TR', turkiye: 'TR', germany: 'DE', france: 'FR',
  spain: 'ES', italy: 'IT', portugal: 'PT', netherlands: 'NL',
  belgium: 'BE', switzerland: 'CH', austria: 'AT', poland: 'PL',
  ukraine: 'UA', russia: 'RU', japan: 'JP', korea: 'KR',
  'south korea': 'KR', china: 'CN', australia: 'AU',
  'new zealand': 'NZ', brazil: 'BR', argentina: 'AR',
  nigeria: 'NG', kenya: 'KE', 'south africa': 'ZA',
  ghana: 'GH', ethiopia: 'ET', somalia: 'SO', morocco: 'MA',
  algeria: 'DZ', tunisia: 'TN', iraq: 'IQ', iran: 'IR',
  afghanistan: 'AF', nepal: 'NP', 'sri lanka': 'LK',
  indonesia: 'ID', malaysia: 'MY', singapore: 'SG',
  thailand: 'TH', vietnam: 'VN', philippines: 'PH',
  sweden: 'SE', norway: 'NO', denmark: 'DK', finland: 'FI',
  ireland: 'IE', greece: 'GR', romania: 'RO', hungary: 'HU',
  'czech republic': 'CZ', czechia: 'CZ'
};
const countryCode = (raw) => {
  const k = String(raw ?? '').toLowerCase().trim()
    .replace(/^(the|in)\s+/, '');
  if (COUNTRY_CODES[k]) return COUNTRY_CODES[k];
  return /^[a-z]{2}$/.test(k) ? k.toUpperCase() : null;
};

const stripWake = (text) => String(text ?? '')
  .replace(/<@!?\d+>/g, ' ')
  .replace(/^\s*(yo|hey|ay|ok|okay|bro|pls|please|jarvis|bot)\b[\s,]*/i, '')
  .replace(/\s+/g, ' ')
  .trim();
const cleanArg = (s) => String(s ?? '')
  .replace(/[?.!]+$/, '').trim();

// --- natural intents ------------------------------------------------
export function parseApiIntent(rawText) {
  const text = stripWake(rawText);
  if (!text || text.length > 220) return null;
  const t = text.toLowerCase();
  let m;

  // Weather / sunrise — needs a place.
  m = t.match(/(?:weather|temperature|how (?:hot|cold|warm) is it|is it (?:raining|snowing|hot|cold))\s+(?:like\s+)?(?:in|at|for)\s+(.+)$/)
    ?? t.match(/^(?:whats|what's|what is) the weather\s+(?:like\s+)?(?:in|at)\s+(.+)$/);
  if (m) return { kind: 'weather', place: cleanArg(m[1]) };
  m = t.match(/(?:sunrise|sunset|when does the sun (?:rise|set))\s+(?:in|at)\s+(.+)$/);
  if (m) return { kind: 'sunrise', place: cleanArg(m[1]) };

  // Fun asks.
  if (/\bchuck norris\b.*\b(joke|fact)\b|\b(joke|fact)\b.*\bchuck norris\b/.test(t)) {
    return { kind: 'chuck' };
  }
  if (/^(?:tell|give|say|drop|send) (?:me |us )?(?:a |another )?(?:funny )?joke\b/.test(t)
    || /^(?:joke|make me laugh|say something funny)\b/.test(t)) {
    return { kind: 'joke', category: '' };
  }
  m = t.match(/^(?:tell|give) (?:me |us )?(?:a |another )?(programming|pun|spooky|christmas) joke\b/);
  if (m) return { kind: 'joke', category: m[1] };
  if (/^(?:trivia|quiz me|ask me (?:a )?trivia|trivia question|quiz question)\b/.test(t)) {
    return { kind: 'trivia' };
  }
  if (/^(?:cat|dog) fact\b/.test(t)
    || /^(?:tell|give) (?:me |us )?(?:a |another )?(cat|dog) fact\b/.test(t)) {
    return { kind: 'fact', factKind: t.includes('cat') ? 'cat' : 'dog' };
  }
  if (/^(?:tell|give) (?:me |us )?(?:a |another )?(?:random |useless |fun )?fact\b/.test(t)
    || /^random fact\b/.test(t)) {
    return { kind: 'fact', factKind: '' };
  }
  if (/^(?:give|tell) (?:me |us )?(?:some )?advice\b/.test(t)
    || /^advice (?:pls|please)\b/.test(t)) {
    return { kind: 'advice' };
  }
  if (/^(?:send|drop|give|show) (?:me |us )?(?:a )?meme\b/.test(t)
    || /^meme (?:pls|please)\b/.test(t)) {
    return { kind: 'meme', subreddit: '' };
  }

  // Words.
  m = t.match(/^(?:define|definition of|meaning of)\s+([a-z][a-z'-]*)$/)
    ?? t.match(/^what does ([a-z][a-z'-]*) mean\??$/)
    ?? t.match(/^what(?:'s| is) the meaning of ([a-z][a-z'-]*)\??$/);
  if (m) return { kind: 'define', word: m[1] };
  m = text.match(new RegExp(
    `^(?:translate\\s+)?["']?(.+?)["']?\\s+(?:in|to|into)\\s+(${LANG_NAMES})$`, 'i'));
  if (m && (/^translate\b/i.test(text)
    || /^(?:how do (?:you|i) say|what(?:'s| is))\b/i.test(text))) {
    const phrase = m[1]
      .replace(/^(?:how do (?:you|i) say|what(?:'s| is))\s+/i, '')
      .trim();
    if (phrase) {
      return {
        kind: 'translate', phrase,
        to: LANGUAGES[m[2].toLowerCase()],
        toName: m[2].toLowerCase()
      };
    }
  }

  // Money.
  m = t.match(/^(?:convert\s+)?\$?([\d,]+(?:\.\d+)?)\s*([a-z]{3,10})\s+(?:to|in|into)\s+([a-z]{3,10})$/);
  if (m) {
    const from = currencyCode(m[2]);
    const to = currencyCode(m[3]);
    if (from && to) {
      return {
        kind: 'convert',
        amount: Number(m[1].replace(/,/g, '')), from, to
      };
    }
  }
  m = t.match(/^\$?([a-z]{2,15})\s+(?:price|at rn|rn|today)\??$/)
    ?? t.match(/^(?:whats|what's|what is)(?: the)? price of \$?([a-z]{2,15})\??$/)
    ?? t.match(/^how much is \$?([a-z]{2,15})(?: rn| today)?\??$/)
    ?? t.match(/^price of \$?([a-z]{2,15})\??$/);
  if (m && !/^(it|that|this|the|a|an|one|everything)$/.test(m[1])) {
    return { kind: 'price', coin: m[1] };
  }

  // Knowledge — wiki stays explicit so "who is <member>" is never
  // hijacked from people memory.
  m = t.match(/^(?:wiki|wikipedia)\s+(.+)$/)
    ?? t.match(/^(?:look up|search)\s+(.+?)\s+on wikipedia$/)
    ?? t.match(/^what (?:is|was)\s+(.+?)\s+(?:on wikipedia|according to wikipedia)\??$/);
  if (m) return { kind: 'wiki', topic: cleanArg(m[1]) };
  m = t.match(/^(?:what(?:'s| is) the )?capital of\s+(.+?)\??$/);
  if (m) return { kind: 'country', name: cleanArg(m[1]) };
  m = t.match(/(?:public )?holidays?\s+(?:in\s+)?(.+?)(?:\s+(\d{4}))?\??$/);
  if (m && /^(?:when|what|next|upcoming|public|holidays?)\b/.test(t)) {
    const code = countryCode(m[1]);
    if (code) {
      return { kind: 'holidays', code, year: m[2] ? Number(m[2]) : null };
    }
  }
  return null;
}

// --- !commands --------------------------------------------------------
export const API_USAGE = Object.freeze({
  weather: 'weather <place>',
  sunrise: 'sunrise <place>',
  joke: 'joke [programming|pun|spooky|christmas]',
  trivia: 'trivia',
  define: 'define <word>',
  translate: 'translate <phrase> to <language>',
  price: 'price <btc|eth|sol|...>',
  convert: 'convert <amount> <USD> to <EUR>',
  wiki: 'wiki <topic>',
  fact: 'fact [cat|dog|useless]',
  meme: 'meme [subreddit]',
  advice: 'advice',
  country: 'country <name|US>',
  holidays: 'holidays <US|BD|...> [year]',
  apis: 'apis'
});

export function parseApiCommand(cmd, arg = '') {
  const name = String(cmd ?? '').toLowerCase();
  const a = String(arg ?? '').trim();
  switch (name) {
    case 'weather':
      return a ? { kind: 'weather', place: a }
        : { kind: 'usage', usage: API_USAGE.weather };
    case 'sunrise': case 'sunset':
      return a ? { kind: 'sunrise', place: a }
        : { kind: 'usage', usage: API_USAGE.sunrise };
    case 'joke':
      return { kind: 'joke', category: a.split(/\s+/)[0] ?? '' };
    case 'trivia': return { kind: 'trivia' };
    case 'define':
      return a ? { kind: 'define', word: a.split(/\s+/)[0] }
        : { kind: 'usage', usage: API_USAGE.define };
    case 'translate': {
      const m = a.match(new RegExp(
        `^(.+?)\\s+(?:to|in|into)\\s+(${LANG_NAMES}|[a-z]{2}(?:-[a-z]{2})?)$`,
        'i'));
      if (!m) return { kind: 'usage', usage: API_USAGE.translate };
      const lang = m[2].toLowerCase();
      return {
        kind: 'translate', phrase: m[1].trim(),
        to: LANGUAGES[lang] ?? lang, toName: lang
      };
    }
    case 'price':
      return a ? { kind: 'price', coin: a.split(/\s+/)[0] }
        : { kind: 'usage', usage: API_USAGE.price };
    case 'convert': {
      const m = a.toLowerCase().match(
        /^\$?([\d,]+(?:\.\d+)?)\s*([a-z]{3,10})(?:\s+(?:to|in|into)\s+|\s+)([a-z]{3,10})$/);
      const from = m && currencyCode(m[2]);
      const to = m && currencyCode(m[3]);
      if (!m || !from || !to) {
        return { kind: 'usage', usage: API_USAGE.convert };
      }
      return {
        kind: 'convert',
        amount: Number(m[1].replace(/,/g, '')), from, to
      };
    }
    case 'wiki':
      return a ? { kind: 'wiki', topic: a }
        : { kind: 'usage', usage: API_USAGE.wiki };
    case 'fact': return { kind: 'fact', factKind: a.toLowerCase() };
    case 'meme': return { kind: 'meme', subreddit: a.split(/\s+/)[0] ?? '' };
    case 'advice': return { kind: 'advice' };
    case 'country':
      return a ? { kind: 'country', name: a }
        : { kind: 'usage', usage: API_USAGE.country };
    case 'holidays': case 'holiday': {
      const parts = a.split(/\s+/).filter(Boolean);
      const code = countryCode(parts[0] ?? '')
        ?? (/^[a-z]{2}$/i.test(parts[0] ?? '')
          ? parts[0].toUpperCase() : null);
      if (!code) return { kind: 'usage', usage: API_USAGE.holidays };
      const year = parts.find((p) => /^\d{4}$/.test(p));
      return { kind: 'holidays', code, year: year ? Number(year) : null };
    }
    case 'apis': return { kind: 'apis' };
    default: return null;
  }
}

// --- executor ---------------------------------------------------------
const FALLBACKS = {
  weather: 'couldnt reach the weather rn, try again in a bit',
  sunrise: 'couldnt get sun times rn, try again in a bit',
  joke: 'joke machine is down rn, imagine something funny',
  trivia: 'trivia is down rn, ask me again in a bit',
  fact: 'fact machine is down rn',
  advice: 'no advice rn, trust ur gut ig',
  chuck: 'chuck is busy rn',
  meme: 'meme stash is unreachable rn',
  define: 'dictionary is down rn, try again in a bit',
  translate: 'translator is down rn (free lane might be used up today)',
  price: 'price feed is rate-limited rn, give it a minute',
  convert: 'currency feed is down rn, try again in a bit',
  wiki: 'wikipedia is unreachable rn',
  country: 'country lookup is down rn',
  holidays: 'holiday lookup is down rn'
};

export function apisListText(enabled = () => true, prefix = '!') {
  const lines = ['**free APIs** — no keys, cached + rate-limited. '
    + 'toggle groups in dashboard → Settings → Systems.'];
  for (const [group, info] of Object.entries(API_GROUPS)) {
    lines.push(`**${info.label}** ${enabled(group) ? 'on' : 'OFF'} — `
      + info.apis.join(', '));
  }
  lines.push('commands: ' + [
    'weather', 'sunrise', 'joke', 'trivia', 'define', 'translate',
    'price', 'convert', 'wiki', 'fact', 'meme', 'advice',
    'country', 'holidays'
  ].map((c) => `${prefix}${API_USAGE[c]}`).join(' · '));
  lines.push('or just ask naturally: "weather in berlin", '
    + '"tell me a joke", "btc price", "100 usd to eur", '
    + '"what does ephemeral mean", "translate hello to spanish".');
  lines.push('skipped on purpose: '
    + SKIPPED_APIS.map(([n]) => n).join(', ')
    + ' (key-required / demo-key / unofficial / privacy).');
  return lines.join('\n');
}

// enabled(group) -> bool. Returns reply text, or null for a
// natural ask whose group is off (brain handles the turn instead).
export async function runApiIntent(intent, {
  apis = freeApis, enabled = () => true, prefix = '!',
  fromCommand = false
} = {}) {
  if (!intent) return null;
  if (intent.kind === 'usage') {
    return `usage: ${prefix}${intent.usage}`;
  }
  if (intent.kind === 'apis') return apisListText(enabled, prefix);
  const group = GROUP_OF[intent.kind];
  if (group && !enabled(group)) {
    return fromCommand
      ? `${API_GROUPS[group].label.toLowerCase()} are off rn `
        + '(dashboard → Settings → Systems)'
      : null;
  }
  try {
    let out;
    switch (intent.kind) {
      case 'weather': out = await apis.weather(intent.place); break;
      case 'sunrise': out = await apis.sunriseSunset(intent.place); break;
      case 'joke': out = await apis.joke(intent.category); break;
      case 'trivia': out = await apis.trivia(); break;
      case 'fact': out = await apis.fact(intent.factKind); break;
      case 'advice': out = await apis.advice(); break;
      case 'chuck': out = await apis.chuckNorris(); break;
      case 'meme': out = await apis.meme(intent.subreddit); break;
      case 'define': out = await apis.define(intent.word); break;
      case 'translate': {
        const r = await apis.translate(intent.phrase, intent.to);
        out = { text: `${intent.toName}: ${r.text}` };
        break;
      }
      case 'price': out = await apis.price(intent.coin); break;
      case 'convert':
        out = await apis.convert(intent.amount, intent.from, intent.to);
        break;
      case 'wiki': out = await apis.wiki(intent.topic); break;
      case 'country': out = await apis.country(intent.name); break;
      case 'holidays':
        out = await apis.holidays(intent.code, intent.year);
        break;
      default: return null;
    }
    return out?.text ?? null;
  } catch (e) {
    if (e?.kind === 'not-found') {
      const what = intent.place ?? intent.word ?? intent.topic
        ?? intent.coin ?? intent.name ?? 'that';
      return `couldnt find ${String(what).slice(0, 60)} ngl, `
        + 'check the spelling?';
    }
    if (e?.kind === 'quota') {
      return 'free translator quota is used up for today, '
        + 'it resets tomorrow';
    }
    return FALLBACKS[intent.kind] ?? 'that api is down rn';
  }
}

// Convenience for the brain hook: text -> reply text or null.
export async function apiReplyForText(text, opts = {}) {
  const intent = parseApiIntent(text);
  if (!intent) return null;
  return runApiIntent(intent, opts);
}
