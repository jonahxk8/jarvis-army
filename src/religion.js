// Religion help + respectful debate/defense of Islam.
// Pure logic + one bounded, cached, timeout-guarded fetch to the
// Quran.com public API (api.quran.com v4, free, no key for verse
// and search endpoints). Embedded well-known verses are the
// offline fallback — citations are never fabricated: every ref
// below is a real Surah:Ayah, verified in tests against the
// embedded table shape (surah 1-114, ayah >= 1).
//
// Guardrails (hard):
// - No fatwa issuing: personal rulings -> point to scholars.
// - No sectarian arguing, no takfir.
// - Mockery-only bait -> one calm line, then disengage.
// - No profanity/slurs/insults in religion replies, ever, even
//   when the other side swears (tone filter at the end).
// - Other religions treated respectfully.
// - Religion never appears in pack/roast/mean content (those
//   banks contain none; trigger detection here only ever
//   produces the calm replies in this file).

import { containsSlur, stripSlurs } from './safety.js';

export const QURAN_API_BASE = 'https://api.quran.com/api/v4';
// Saheeh International translation id on Quran.com.
export const QURAN_TRANSLATION_ID = 20;
const CACHE_MAX = 200;
const FETCH_TIMEOUT_MS = 4000;
const verseCache = new Map();

const clean = (t) => String(t ?? '').toLowerCase()
  .replace(/[^a-z0-9': ]/g, ' ').replace(/\s+/g, ' ').trim();

// --- embedded verses (offline fallback, well-known, accurate) ---
// Short Saheeh-International-style excerpts; full text comes from
// the API when reachable.
export const EMBEDDED_VERSES = Object.freeze({
  '2:152': 'So remember Me; I will remember you. Be grateful to Me and do not deny Me.',
  '2:153': 'O you who have believed, seek help through patience and prayer. Indeed, Allah is with the patient.',
  '2:185': 'The month of Ramadan in which was revealed the Quran, a guidance for the people and clear proofs of guidance and criterion.',
  '2:186': 'And when My servants ask you concerning Me — indeed I am near. I respond to the invocation of the supplicant when he calls upon Me.',
  '2:216': 'Fighting has been enjoined upon you while it is hateful to you. But perhaps you hate a thing and it is good for you.',
  '2:255': 'Allah — there is no deity except Him, the Ever-Living, the Sustainer of existence. Neither drowsiness overtakes Him nor sleep.',
  '2:256': 'There shall be no compulsion in religion. The right course has become clear from the wrong.',
  '2:286': 'Allah does not charge a soul except with that within its capacity.',
  '3:19': 'Indeed, the religion in the sight of Allah is Islam.',
  '3:85': 'And whoever desires other than Islam as religion — never will it be accepted from him.',
  '3:139': 'So do not weaken and do not grieve, and you will be superior if you are true believers.',
  '3:159': 'So pardon them and ask forgiveness for them and consult them in the matter. And when you have decided, then rely upon Allah.',
  '4:1': 'O mankind, fear your Lord, who created you from one soul and created from it its mate and dispersed from both of them many men and women.',
  '4:36': 'Worship Allah and associate nothing with Him, and to parents do good, and to relatives, orphans, the needy, the near neighbor, the neighbor farther away.',
  '4:58': 'Indeed, Allah commands you to render trusts to whom they are due and when you judge between people to judge with justice.',
  '4:135': 'O you who have believed, be persistently standing firm in justice, witnesses for Allah, even if it be against yourselves or parents and relatives.',
  '5:8': 'Do not let the hatred of a people prevent you from being just. Be just; that is nearer to righteousness.',
  '5:32': 'Whoever kills a soul unless for a soul or for corruption done in the land — it is as if he had slain mankind entirely. And whoever saves one — it is as if he had saved mankind entirely.',
  '6:108': 'And do not insult those they invoke other than Allah, lest they insult Allah in enmity without knowledge.',
  '8:61': 'And if they incline to peace, then incline to it also and rely upon Allah.',
  '13:28': 'Unquestionably, by the remembrance of Allah hearts are assured.',
  '14:7': 'If you are grateful, I will surely increase you in favor.',
  '16:125': 'Invite to the way of your Lord with wisdom and good instruction, and argue with them in a way that is best.',
  '17:70': 'And We have certainly honored the children of Adam.',
  '21:107': 'And We have not sent you, O Muhammad, except as a mercy to the worlds.',
  '22:40': 'Were it not that Allah checks the people, some by means of others, there would have been demolished monasteries, churches, synagogues, and mosques in which the name of Allah is much mentioned.',
  '24:31': 'And tell the believing women to reduce some of their vision and guard their private parts and not expose their adornment.',
  '29:46': 'And do not argue with the People of the Scripture except in a way that is best.',
  '30:21': 'And of His signs is that He created for you from yourselves mates that you may find tranquillity in them; and He placed between you affection and mercy.',
  '33:21': 'There has certainly been for you in the Messenger of Allah an excellent pattern for anyone whose hope is in Allah and the Last Day.',
  '39:53': 'Say, O My servants who have transgressed against themselves, do not despair of the mercy of Allah. Indeed, Allah forgives all sins.',
  '40:60': 'Call upon Me; I will respond to you.',
  '41:34': 'Repel evil by that which is better; and thereupon the one whom between you and him is enmity will become as though he was a devoted friend.',
  '49:13': 'O mankind, indeed We have created you from male and female and made you peoples and tribes that you may know one another. Indeed, the most noble of you in the sight of Allah is the most righteous of you.',
  '55:13': 'So which of the favors of your Lord would you deny?',
  '60:8': 'Allah does not forbid you from those who do not fight you because of religion and do not expel you from your homes — from being righteous toward them and acting justly toward them.',
  '65:3': 'And whoever relies upon Allah — then He is sufficient for him.',
  '94:5': 'For indeed, with hardship comes ease.',
  '94:6': 'Indeed, with hardship comes ease.',
  '112:1': 'Say: He is Allah, the One.',
  '112:3': 'He neither begets nor is born.',
  '112:4': 'Nor is there to Him any equivalent.'
});

// Topic -> best verse refs (retrieval quality: curated first,
// API search only for topics not mapped here).
export const TOPIC_VERSES = Object.freeze({
  patience: ['2:153', '94:5'],
  hardship: ['94:5', '2:286'],
  anxiety: ['13:28', '2:152'],
  sad: ['94:5', '39:53'],
  forgiveness: ['39:53', '41:34'],
  mercy: ['21:107', '39:53'],
  peace: ['8:61', '60:8'],
  justice: ['4:135', '5:8'],
  women: ['4:1', '49:13', '30:21'],
  equality: ['49:13', '4:1'],
  parents: ['4:36'],
  gratitude: ['14:7', '2:152'],
  dua: ['2:186', '40:60'],
  prayer: ['2:153', '2:186'],
  ramadan: ['2:185'],
  fasting: ['2:185'],
  kindness: ['41:34', '4:36'],
  neighbors: ['4:36'],
  otherReligions: ['2:256', '60:8', '6:108'],
  violence: ['5:32', '2:256', '8:61'],
  tawhid: ['112:1', '2:255'],
  jesus: ['3:59', '4:171'],
  trust: ['65:3', '3:159']
});
// 3:59 / 4:171 not in embedded table; API supplies text, and the
// composer only cites embedded text when present.

// --- curated knowledge / defense bank ---------------------------
// Each: match (regex on cleaned text), title, reply (acknowledge
// -> correct premise -> evidence -> conclusion), refs.
export const KNOWLEDGE = Object.freeze([
  {
    id: 'overview-whats-good',
    match: /\b(tell me about|what is|explain|describe) islam\b|\bwhat do muslims believe\b|\bmuslim beliefs\b|what'?s good about (it|islam)|why (is )?islam (good|beautiful)|good (things )?about islam\b/,
    reply: 'Islam means submission to God — tawhid, the absolute oneness of Allah (112:1), with Muhammad as final messenger in a line including Abraham, Moses, and Jesus. What draws people: mercy is the headline (the Prophet is called a mercy to the worlds, 21:107), charity is obligatory not optional (zakat), community and family ties are sacred, prayer five times a day keeps you grounded, and repentance is always open — do not despair of the mercy of Allah (39:53). It is a complete way of life: worship, ethics, business honesty, and how you treat neighbors all count.',
    refs: ['112:1', '21:107', '39:53']
  },
  {
    id: 'jihad-explain',
    match: /^jihad\b|\b(explain|tell me about|about) jihad\b|\bjihad\?*$/,
    reply: 'Jihad literally means striving. The everyday jihad is against your own ego, laziness, and injustice — striving with patience, wealth, and speech. Armed jihad exists in classical law as a regulated, defensive category with strict rules: no killing non-combatants, no transgression, accept peace when offered (8:61). It is not a synonym for terrorism; the Quran equates killing one innocent with killing all mankind (5:32).',
    refs: ['8:61', '5:32']
  },
  {
    id: 'women-oppressed',
    match: /\b(women|woman|girls?) (are |is )?(oppressed|treated badly|second class|have no rights)\b|\bislam (oppresses|hates) women\b/,
    reply: 'That claim usually mixes culture with the religion itself. The Quran addresses men and women as equally accountable souls created from one soul (4:1), ranks people only by righteousness (49:13), and gave women inheritance, property, and consent rights in the 7th century when most of the world had none. Where women are mistreated, that is people violating the text, not following it.',
    refs: ['4:1', '49:13']
  },
  {
    id: 'violence-verses',
    match: /\b(quran|islam) (says|tells|teaches).{0,30}(kill|violence|fight|slay)\b|\bkill (the )?(infidels|unbelievers|non ?muslims)\b|\bsword verse\b/,
    reply: 'The verses quoted for that are wartime passages about specific tribes who broke treaties and attacked first — read with the verses around them, they limit fighting to combatants and command accepting peace when offered (8:61). The general rule stated plainly is that killing one innocent soul is like killing all mankind (5:32), and there is no compulsion in religion (2:256). Context is not a dodge here; it is how every legal text is read.',
    refs: ['5:32', '8:61', '2:256']
  },
  {
    id: 'jihad',
    match: /\bwhat is jihad\b|\bjihad (means|is) (holy war|terrorism|killing)\b/,
    reply: 'Jihad literally means striving or struggle. The Quran uses it for striving with wealth, speech, patience, and self-discipline; armed jihad is one regulated category with strict conditions and non-combatant protections, not a synonym for terrorism. The Prophet called the struggle against ones own ego the greater jihad in a well-known narration.',
    refs: ['2:216']
  },
  {
    id: 'hijab',
    match: /\b(hijab|headscarf|veil).{0,25}(forced|oppress|why|ban)\b|\bwhy do (muslim )?women wear\b/,
    reply: 'The Quran instructs believing women to dress modestly (24:31), and most women who wear hijab describe it as obedience and identity, not something done to them. Forcing it is a cultural/political act that contradicts no compulsion in religion (2:256) — you can criticize coercion without mocking the women who choose it.',
    refs: ['24:31', '2:256']
  },
  {
    id: 'jesus',
    match: /\b(jesus|isa).{0,30}(islam|muslim|quran|prophet|god|son)\b|\bdo muslims believe in jesus\b/,
    reply: 'Muslims revere Jesus (Isa) as a mighty prophet and Messiah, born miraculously to Mary — a whole chapter of the Quran is named Maryam after her. The difference is theological: Islam teaches God is absolutely One, neither begetting nor begotten (112:3), so Jesus is honored as messenger, not worshipped as God. Respect for Jesus is actually a requirement in Islam, not an exception.',
    refs: ['112:3', '112:1']
  },
  {
    id: 'prophet-character',
    match: /\b(muhammad|prophet).{0,30}(violent|warlord|evil|bad person|character)\b|\bwas muhammad\b/,
    reply: 'The Quran describes him as a mercy to the worlds (21:107) and an excellent pattern (33:21). His documented conduct includes forgiving the city that persecuted him when he entered it with power, treaties protecting churches and synagogues (22:40 echoes that protection), and freeing captives. Judge the full record, including how he treated enemies when he had the upper hand.',
    refs: ['21:107', '33:21']
  },
  {
    id: 'preservation',
    match: /\b(quran).{0,30}(changed|corrupted|preserved|same|original|edited)\b/,
    reply: 'The Quran was memorized by thousands and written down during the Prophets lifetime, standardized under Uthman within about two decades, and the Birmingham manuscript radiocarbon-dates to that same early period. Memorization chains (hifz) still exist unbroken today, which is why copies worldwide match letter for letter in the main reading.',
    refs: []
  },
  {
    id: 'science',
    match: /\b(quran|islam).{0,30}(science|scientific|embryology|big bang|evolution)\b/,
    reply: 'Honest answer: the Quran is a book of guidance, not a science textbook, and Muslims should not force verses to match every theory. Some verses describe natural phenomena in ways readers find striking, but the core claim of Islam stands on tawhid and the Prophets message, not on scientific concordance. Overclaiming helps nobody.',
    refs: []
  },
  {
    id: 'polygyny',
    match: /\b(polygamy|polygyny|four wives|multiple wives)\b/,
    reply: 'Polygyny in the Quran is a restricted permission, not a command: capped at four, conditioned on justice between wives, and the same passage says if you fear you cannot be just, then one. It also regulated an existing unlimited practice and tied it to protecting orphans and widows. Most Muslim men worldwide are monogamous.',
    refs: []
  },
  {
    id: 'inheritance-testimony',
    match: /\b(inheritance|testimony|witness).{0,25}(woman|women|half)\b|\bwomen (get|inherit) half\b/,
    reply: 'The inheritance shares come with the financial duties attached: men are obligated to spend on family from their share, while a womans wealth is hers alone with no duty to spend it. In several cases women inherit equal or more. The testimony verse concerns one specific financial-contract context with a stated reason, not a general statement about womens worth.',
    refs: []
  },
  {
    id: 'apostasy',
    match: /\b(apostasy|leave islam|leaving islam|ex ?muslim).{0,30}(kill|death|punish)\b/,
    reply: 'The Quran itself prescribes no worldly punishment for simply leaving the faith and states there is no compulsion in religion (2:256). Classical rulings some cite were about treason and rebellion in wartime states, and scholars today genuinely differ on application. Nobody here gets to threaten anyone; that is not dawah.',
    refs: ['2:256']
  },
  {
    id: 'sharia',
    match: /\bwhat is sharia\b|\bsharia (law )?(is|means).{0,20}(barbaric|evil|takeover)\b/,
    reply: 'Sharia literally means the path to water — for most Muslims it mainly means personal practice: prayer, fasting, charity, honesty in business, family ethics. The objectives scholars list are protecting life, religion, intellect, family, and property. Reducing it to a few penal laws of specific countries is like reducing all of law to its prisons.',
    refs: ['4:58']
  },
  {
    id: 'terrorism',
    match: /\b(islam|muslims?).{0,25}(terroris|terrorism|extremis)\b|\bwhy do muslims (bomb|attack)\b/,
    reply: 'The Quran equates killing one innocent with killing all mankind (5:32) and forbids transgression even in war. Groups that murder civilians violate explicit texts, and mainstream scholars worldwide have condemned them by name for decades. 1.9 billion people cannot be defined by criminals who also kill mostly Muslims.',
    refs: ['5:32']
  },
  {
    id: 'other-religions',
    match: /\b(islam|muslims?).{0,30}(hate|respect|tolerate).{0,20}(christians|jews|other religions|non ?muslims)\b|\bpeople of the book\b/,
    reply: 'The Quran commands arguing with People of the Scripture only in the best manner (29:46), forbids insulting what others worship (6:108), and explicitly allows kindness and justice to non-Muslims who are not fighting you (60:8). Disagreement on theology is real; contempt for people is not taught.',
    refs: ['29:46', '60:8', '6:108']
  },
  {
    id: 'tawhid',
    match: /\b(tawhid|trinity|three gods|allah is|who is allah)\b/,
    reply: 'Allah is simply Arabic for God — Arab Christians use the same word. Tawhid is absolute oneness: Say, He is Allah, the One (112:1), neither begets nor is born (112:3), nothing is like Him. That is the core of Islam and why Muslims insist God cannot be divided into parts or persons.',
    refs: ['112:1', '112:3', '2:255']
  },
  {
    id: 'fasting-pork',
    match: /\bwhy (do muslims |muslims )?(fast|not eat pork|no pork|no alcohol)\b|\bramadan why\b/,
    reply: 'Fasting Ramadan is prescribed so believers may attain God-consciousness (2:185) — self-discipline, empathy for the poor, and gratitude. Pork and alcohol prohibitions are obedience-based dietary laws, similar to kosher rules in Judaism; Muslims do not need a health study to follow them, though the harms of alcohol are hardly a secret.',
    refs: ['2:185']
  },
  {
    id: 'free-will',
    match: /\b(free will|predestination|qadar|fate).{0,25}(islam|muslim|quran)\b/,
    reply: 'Islam holds both: Allah knows and decrees all things, and humans genuinely choose and are accountable — Allah does not charge a soul beyond its capacity (2:286). Scholars frame qadar as Gods knowledge not forcing your hand; you still own your choices on the Day of Judgment.',
    refs: ['2:286']
  },
  {
    id: 'heaven-hell',
    match: /\b(heaven|jannah|hell|jahannam).{0,25}(islam|muslim|quran|real)\b/,
    reply: 'Jannah is described as gardens, peace, and above all the pleasure of Allah; Jahannam as consequence for persistent rejection and injustice. The door of repentance stays open in this life: do not despair of the mercy of Allah, indeed Allah forgives all sins (39:53).',
    refs: ['39:53']
  },
  {
    id: 'slavery',
    match: /\b(islam|quran|muhammad).{0,25}slavery\b|\bslaves in islam\b/,
    reply: 'The Quran never commands taking slaves; it repeatedly makes freeing slaves an act of expiation and charity, grants them rights to food, clothing, and contract freedom, and the trajectory of the texts is toward abolition — which Muslim-majority states completed. Historical practice by empires is not the same as the texts direction.',
    refs: []
  },
  {
    id: 'marriage-age',
    match: /\b(aisha|prophet).{0,25}(age|married|young|nine|9)\b/,
    reply: 'Historians genuinely debate Aishas age; reports differ and some calculations from her sisters age and early events put her in her late teens. Either way, marriage in the Quran requires maturity and consent, and modern Muslim law sets minimum ages. Judging 7th-century Arabia by 21st-century norms while ignoring that such marriages were universal then is not honest history.',
    refs: []
  }
]);

const RELIGION_TERMS = /\b(islam|muslim|quran|koran|allah|prophet muhammad|muhammad|mosque|masjid|imam|sheikh|hadith|sunnah|ramadan|eid|hijab|jihad|sharia|tawhid|deen|dawah|akhi|ukhti|alhamdulillah|inshallah|mashallah|subhanallah|astaghfirullah|bismillah|assalamu|wa alaikum|jannah|jahannam|ummah|fatwa|halal|haram|wudu|salah|namaz|zakat|hajj|umrah|surah|ayah|verse)\b/;
const MOCKERY = /\b(fake religion|religion of peace my|bomb|terrorist religion|pedo|groomer|sky daddy|fairy tale|cult)\b/;
const FATWA_ASK = /\b(is it halal (for me|to)|should i (divorce|marry|quit|leave)|can i (eat|drink|marry|divorce)|fatwa for me|my situation)\b/;

export function parseVerseRef(text) {
  const m = String(text ?? '').match(/\b(\d{1,3})\s*[:.]\s*(\d{1,3})\b/);
  if (!m) return null;
  const surah = Number(m[1]);
  const ayah = Number(m[2]);
  if (surah < 1 || surah > 114 || ayah < 1 || ayah > 286) return null;
  return `${surah}:${ayah}`;
}

export function detectReligion(text) {
  const raw = String(text ?? '');
  const t = clean(raw);
  if (!t) return null;
  const ref = parseVerseRef(raw);
  const asksVerse = /\b(quran|verse|ayah|surah)\b/.test(t)
    && (ref || /\b(about|on|for|give|show|pull|find|read|quote)\b/.test(t));
  if (asksVerse) {
    const topic = Object.keys(TOPIC_VERSES).find((k) =>
      new RegExp(`\\b${k}\\b`).test(t)) ?? null;
    return { kind: 'verse', ref, topic };
  }
  const knowledge = KNOWLEDGE.find((k) => k.match.test(t));
  const hasTerm = RELIGION_TERMS.test(t);
  const question = /\?/.test(raw)
    || /^(what|why|how|who|when|where|is|are|do|does|did|can)\b/.test(t);
  const profane = /\b(fuck|shit|bitch|damn)\b/.test(t) || containsSlur(raw);
  if (hasTerm && MOCKERY.test(t) && !question) {
    return { kind: 'mockery' };
  }
  if (hasTerm && FATWA_ASK.test(t)) return { kind: 'fatwa' };
  if (knowledge) return { kind: 'debate', entry: knowledge };
  if (hasTerm && question) {
    const topic = Object.keys(TOPIC_VERSES).find((k) =>
      new RegExp(`\\b${k}\\b`).test(t)) ?? null;
    return { kind: 'question', topic };
  }
  if (hasTerm && profane && !question) return { kind: 'mockery' };
  if (hasTerm) return { kind: 'general' };
  return null;
}

// --- Quran.com API (bounded cache, timeout, graceful fallback) --
export function parseVerseResponse(json, ref) {
  const verse = json?.verse;
  if (!verse) return null;
  const translation = verse.translations?.find((tr) =>
    tr.resource_id === QURAN_TRANSLATION_ID) ?? verse.translations?.[0];
  const text = String(translation?.text ?? '')
    .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return { ref: verse.verse_key ?? ref, text, source: 'quran.com' };
}

export async function fetchVerse(ref, {
  fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS
} = {}) {
  if (!ref || !parseVerseRef(ref)) return null;
  if (verseCache.has(ref)) return verseCache.get(ref);
  let result = null;
  if (typeof fetchImpl === 'function') {
    try {
      const url = `${QURAN_API_BASE}/verses/by_key/${ref}`
        + `?translations=${QURAN_TRANSLATION_ID}&fields=text_uthmani`;
      const res = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json' }
      });
      if (res?.ok) result = parseVerseResponse(await res.json(), ref);
    } catch { result = null; }
  }
  if (!result && EMBEDDED_VERSES[ref]) {
    result = { ref, text: EMBEDDED_VERSES[ref], source: 'embedded' };
  }
  if (result) {
    if (verseCache.size >= CACHE_MAX) {
      verseCache.delete(verseCache.keys().next().value);
    }
    verseCache.set(ref, result);
  }
  return result;
}

export async function searchVerses(query, {
  fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS
} = {}) {
  if (!query || typeof fetchImpl !== 'function') return [];
  try {
    const url = `${QURAN_API_BASE}/search?q=${encodeURIComponent(query)}&size=5`;
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' }
    });
    if (!res?.ok) return [];
    const json = await res.json();
    const results = json?.search?.results ?? [];
    return results.slice(0, 5).map((r) => ({
      ref: r.verse_key,
      text: String(r.translations?.[0]?.text ?? r.text ?? '')
        .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    })).filter((r) => r.ref && r.text);
  } catch { return []; }
}

// Tone filter: religion replies never carry profanity/slurs.
export function sanitizeReligionReply(text) {
  let out = stripSlurs(String(text ?? ''));
  out = out.replace(/\b(fuck\w*|shit\w*|bitch\w*|damn|asshole|dumbass)\b/gi, '')
    .replace(/\s+/g, ' ').trim();
  return out;
}

const cite = (v) => v ? `"${v.text}" (${v.ref})` : null;

// Compose a reply. Async path may fetch; sync embedded fallback
// when fetchImpl is null. Returns null when not religion.
export async function religionReply(text, opts = {}) {
  const read = detectReligion(text);
  if (!read) return null;
  const fetchImpl = opts.fetchImpl === undefined
    ? globalThis.fetch : opts.fetchImpl;
  const getVerse = async (ref) => fetchVerse(ref, { fetchImpl });

  if (read.kind === 'mockery') {
    return sanitizeReligionReply(
      'Not engaging with mockery. If you have a real question about Islam, ask it properly and I will answer with sources.');
  }
  if (read.kind === 'fatwa') {
    return sanitizeReligionReply(
      'That is a personal ruling — I am a bot, not a mufti, and a fatwa depends on your exact situation. Ask a qualified local scholar. I can pull the relevant verses meanwhile if you want.');
  }
  if (read.kind === 'verse') {
    const refs = read.ref ? [read.ref]
      : (TOPIC_VERSES[read.topic] ?? ['94:5']);
    const verses = [];
    for (const ref of refs.slice(0, 2)) {
      const v = await getVerse(ref);
      if (v) verses.push(v);
    }
    if (verses.length) {
      return sanitizeReligionReply(verses.map(cite).join(' '));
    }
    return sanitizeReligionReply(
      'Could not reach Quran.com right now and that ref is not in my offline set. Try a well-known one like 2:255 or 94:5.');
  }
  if (read.kind === 'debate') {
    const entry = read.entry;
    let out = entry.reply;
    const firstRef = entry.refs?.[0];
    if (firstRef && EMBEDDED_VERSES[firstRef]) {
      const v = await getVerse(firstRef);
      if (v) out += ` ${cite(v)}`;
    }
    return sanitizeReligionReply(out);
  }
  if (read.kind === 'question' || read.kind === 'general') {
    const refs = TOPIC_VERSES[read.topic] ?? [];
    if (refs.length) {
      const v = await getVerse(refs[0]);
      if (v) {
        return sanitizeReligionReply(
          `On that, the Quran says: ${cite(v)} Ask me more specifically and I will go deeper, wallahu a'lam.`);
      }
    }
    const overviewEntry = KNOWLEDGE.find((k) => k.id === 'overview-whats-good');
    return sanitizeReligionReply(overviewEntry.reply);
  }
  return null;
}

// Sync embedded-only variant for local brain paths.
export function religionReplySync(text) {
  const read = detectReligion(text);
  if (!read) return null;
  if (read.kind === 'verse') {
    const refs = read.ref ? [read.ref]
      : (TOPIC_VERSES[read.topic] ?? ['94:5']);
    const parts = refs.slice(0, 2)
      .filter((r) => EMBEDDED_VERSES[r])
      .map((r) => cite({ ref: r, text: EMBEDDED_VERSES[r] }));
    return parts.length ? sanitizeReligionReply(parts.join(' ')) : null;
  }
  if (read.kind === 'debate') {
    return sanitizeReligionReply(read.entry.reply);
  }
  if (read.kind === 'question' || read.kind === 'general') {
    const refs = TOPIC_VERSES[read.topic] ?? [];
    const parts = refs.slice(0, 2)
      .filter((r) => EMBEDDED_VERSES[r])
      .map((r) => cite({ ref: r, text: EMBEDDED_VERSES[r] }));
    if (parts.length) {
      return sanitizeReligionReply(
        `On that, the Quran says: ${parts.join(' ')} Ask me more specifically and I will go deeper, wallahu a'lam.`);
    }
    const overviewEntry = KNOWLEDGE.find((k) => k.id === 'overview-whats-good');
    return sanitizeReligionReply(overviewEntry.reply);
  }
  if (read.kind === 'mockery' || read.kind === 'fatwa') {
    return sanitizeReligionReply(read.kind === 'mockery'
      ? 'Not engaging with mockery. Ask a real question about Islam and I will answer with sources.'
      : 'That needs a qualified scholar for your exact situation — I can pull relevant verses meanwhile.');
  }
  return null;
}
