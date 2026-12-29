// Conversation joining & debate participation — pure logic, no I/O, no AI.
//
// Bots read an ongoing HUMAN thread, decide whether joining helps or
// just makes it about the bots, enter referencing the actual topic /
// a real person's point, and can hold a consistent side in a debate:
// rebutting specific points, conceding small ones occasionally,
// escalating only while humans are engaged, and dropping it when it
// gets personal, overheated, or the humans leave.
//
// Anti-corny hard rule for every line here: dry, short, lowercase-ish,
// a little mean, understated. No emoji, no hype, no motivational
// filler, no forced slang / brainrot said sincerely. CORNY_PATTERNS
// is exported so callers/tests can enforce that on generated lines.
//
// All randomness and time are injectable (rng / now) for tests.
// State shape (caller persists it):
//   state = {
//     debates:   { [channelId]: debate },
//     followUps: { [channelId]: [followUp, ...] },
//     stats:     { debatesStarted, pointsRecorded, duplicatesBlocked,
//                  followUpsSent, dropped }
//   }
//   debate = { channelId, topic, sides: { [participantId]:
//              { stance, name, points: [{text, keywords, at}] } },
//              botSides: { [botId]: stance }, startedAt, lastAt,
//              turns, heat, rebuttalKeys: [] }

import { clamp } from './util.js';
import { isNonTopicWord } from './safety.js';

export const ENTRY_STYLES = Object.freeze([
  'agree-extend', 'devils-advocate', 'question', 'related-take',
  'call-out', 'mediator', 'reactor'
]);
export const CONVERSE_ROLES = Object.freeze(
  ['instigator', 'reactor', 'commentator', 'mediator']);
export const STANCES = Object.freeze(['for', 'against', 'neutral']);

export const MAX_BOT_SHARE = 0.4;        // bots >40% of recent msgs: back off
export const FAST_FLOW_PER_MIN = 10;     // humans flowing faster than this…
export const FAST_FLOW_MIN_HUMANS = 3;   // …with this many humans: back off
export const STALE_THREAD_MS = 10 * 60_000;
export const FOLLOW_UP_AFTER_MS = 10 * 60_000;
const MAX_DEBATES = 50;
const MAX_POINTS_PER_SIDE = 12;
const MAX_PARTICIPANTS = 30;
const MAX_FOLLOW_UPS = 10;
const MAX_THREAD_MESSAGES = 80;

// Lines matching any of these are corny and must never ship.
export const CORNY_PATTERNS = Object.freeze([
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u,          // emoji
  /\b(let'?s go+|lets go+|lfg|hype|hyped)\b/i,
  /\b(you got this|believe in yourself|stay strong|keep your head up|proud of you|you'?re amazing|great job|well done)\b/i,
  /\b(slay|bestie|queen|king behavior|mother is mothering|serving|ate that)\b/i,
  /\b(no cap|fr fr|on god|bussin|rizz|gyatt|skibidi|sigma|fanum|mewing|ohio)\b/i,
  /\b(vibe check|good vibes|positive vibes|energy is unmatched)\b/i,
  /!{2,}/,
  /\b(amazing|incredible job|fantastic|wonderful|awesome sauce)\b/i
]);
export const isCorny = (line) =>
  CORNY_PATTERNS.some((re) => re.test(String(line ?? '')));

// --- small helpers ----------------------------------------------------

const asArray = (v) => (Array.isArray(v) ? v : []);
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];
const cleanName = (name) =>
  String(name ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').split(/\s+/)[0] || null;
const botIdOf = (bot) =>
  String(bot?.id ?? bot?.label ?? bot?.name ?? bot ?? '').trim() || null;

const STOPWORDS = new Set((
  'the a an and or but if then else when while of at by for with about into ' +
  'to from in on is are was were be been being it its this that these those ' +
  'i you he she we they me him her us them my your his our their mine yours ' +
  'do does did done have has had having can could will would should may ' +
  'just really very so too also not no yes yeah nah ok okay lol lmao like ' +
  'what why how who whom which where there here all any some one two get ' +
  'got going go gonna wanna think know say said says thing things stuff ' +
  'bro dude man guys chat literally actually basically honestly tbh imo ' +
  'hey hello hiya sup wsp wsg morning afternoon evening everyone ' +
  'everybody anybody someone lol lmao haha thanks thank bye goodbye ' +
  'dont cant wont isnt arent wasnt didnt doesnt havent im youre hes shes ' +
  'thats whats lets u ur r uhh umm hmm well right now today'
).split(/\s+/));

// Stance vocabulary is topic-relative: "X is elite" = for X,
// "X is cooked" = against X. Negation flips the word after it.
const FOR_WORDS = new Set((
  'love loves loved like likes liked elite valid goated goat best better ' +
  'good great amazing fire peak correct right agree agreed wins winner ' +
  'underrated solid worth favorite favourite prefer prefers enjoy enjoyed'
).split(/\s+/));
const AGAINST_WORDS = new Set((
  'hate hates hated dislike dislikes trash cooked worst worse bad terrible ' +
  'awful overrated wrong disagree disagreed mid garbage sucks suck boring ' +
  'annoying stupid dumb pointless useless broken washed fraud'
).split(/\s+/));
const NEGATORS = new Set(
  ['not', 'never', 'no', 'dont', 'cant', 'wont', 'isnt', 'arent', 'wasnt',
   'didnt', 'doesnt', 'havent', 'aint', 'hardly', 'barely']);

const tokens = (text) =>
  String(text ?? '').toLowerCase().replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean);

// Content keywords of a message/point, order-preserving, bounded.
export function extractKeywords(text, max = 8) {
  const out = [];
  for (const t of tokens(text)) {
    if (t.length < 3 || STOPWORDS.has(t) || FOR_WORDS.has(t) ||
        AGAINST_WORDS.has(t) || NEGATORS.has(t) || isNonTopicWord(t) || out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

// Stance of one text toward its subject: 'for' | 'against' | 'neutral',
// plus the raw score so callers can judge strength.
export function detectStance(text) {
  const raw = String(text ?? '').toLowerCase();
  const toks = tokens(raw);
  let score = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    let v = FOR_WORDS.has(t) ? 1 : AGAINST_WORDS.has(t) ? -1 : 0;
    if (!v) continue;
    // Negator within the 3 words before flips it: "is not trash",
    // "dont like", "never liked". "not a fan" handled below.
    if (toks.slice(Math.max(0, i - 3), i).some((w) => NEGATORS.has(w))) v = -v;
    score += v;
  }
  if (/\bnot a fan\b|\bno fan of\b/.test(raw)) score -= 1;
  if (/\bfan of\b/.test(raw) && !/\bnot a fan\b/.test(raw)) score += 1;
  if (/\b(is|are) (so )?(valid|elite|peak)\b/.test(raw)) score += 1;
  if (/\b(is|are) (so )?(cooked|washed|mid|trash)\b/.test(raw)) score -= 1;
  const stance = score > 0 ? 'for' : score < 0 ? 'against' : 'neutral';
  return { stance, score };
}

const snippet = (text, maxWords = 7) => {
  const words = String(text ?? '').replace(/\|{3,}/g, ' ').trim().toLowerCase()
    .replace(/["“”]/g, '').replace(/\s+/g, ' ').split(' ').filter(Boolean);
  const cut = words.slice(0, maxWords).join(' ').replace(/[.!?,;:]+$/, '');
  return cut || null;
};

// --- 1. thread reading --------------------------------------------------

const VENTING_RE = /\b(vent|venting|crying|cried|breakdown|overwhelmed|can'?t do this|cant do this|falling apart|i'?m done with everything|hate my life|so tired of everything|nobody cares|i give up)\b/i;
const SUPPORT_RE = /\b(need advice|what should i do|help me|i'?m struggling|im struggling|don'?t know what to do|dont know what to do|how do i deal|serious question|need someone to talk)\b/i;
// Partner/ex + life-event language. Bare family mentions ("my mom
// made pizza") are normal chat and deliberately not personal.
const PERSONAL_RE = /\b(my (girlfriend|boyfriend|wife|husband|ex)|broke up|breakup|divorce|died|passed away|hospital|funeral|depressed|depression|anxiety|panic attack|self harm|suicidal|therapy|diagnosed|pregnant|kicked out|grounded for)\b/i;
const DEBATE_MARKER_RE = /\b(debate|argue|argument|disagree|you'?re wrong|ur wrong|defend that|hot take|unpopular opinion|change my mind|prove it)\b/i;
const QUESTION_START_RE = /^(why|what|how|who|when|where|which|is|are|do|does|did|can|could|would|should|anyone|anybody)\b/i;

function readSeriousness(humanMessages) {
  let venting = 0, support = 0, personal = 0;
  // Recent messages weigh more; one old vent shouldn't mute a channel.
  humanMessages.slice(-12).forEach((m, i, arr) => {
    // Last message weighs 1, older ones decay — one clear vent as the
    // latest message is serious on its own.
    const w = Math.max(0.45, 1 - (arr.length - 1 - i) * 0.09);
    if (VENTING_RE.test(m.text)) venting += w;
    if (SUPPORT_RE.test(m.text)) support += w;
    if (PERSONAL_RE.test(m.text)) personal += w;
  });
  const level = clamp(Math.max(venting, support, personal) / 1.2, 0, 1);
  const kind = level < 0.34 ? 'none'
    : venting >= personal && venting >= support ? 'venting'
    : personal >= support ? 'personal' : 'support';
  return {
    level: Math.round(level * 100) / 100,
    kind,
    serious: level >= 0.34,
    venting: venting > 0, support: support > 0, personal: personal > 0
  };
}

function extractTopic(messages) {
  const scores = new Map();
  const names = new Set(messages.map((m) => cleanName(m.name)).filter(Boolean));
  messages.slice(-25).forEach((m, i, arr) => {
    const w = (m.bot ? 0.4 : 1) * (0.6 + (i / Math.max(1, arr.length)) * 0.7);
    const kws = extractKeywords(m.text, 10).filter((k) => !names.has(k));
    for (const k of kws) scores.set(k, (scores.get(k) ?? 0) + w);
    // Repeated bigrams ("pineapple pizza") beat their parts.
    const toks = tokens(m.text).filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !names.has(t) && !isNonTopicWord(t));
    for (let j = 0; j + 1 < toks.length; j++) {
      const bi = `${toks[j]} ${toks[j + 1]}`;
      if (FOR_WORDS.has(toks[j + 1]) || AGAINST_WORDS.has(toks[j + 1])) continue;
      scores.set(bi, (scores.get(bi) ?? 0) + w * 1.6);
    }
  });
  let best = null, bestScore = 0;
  for (const [k, s] of scores) {
    // A lone mention is not a topic; repetition (or a bigram) is.
    const threshold = k.includes(' ') ? 1.2 : 1.5;
    if (s >= threshold && s > bestScore) { best = k; bestScore = s; }
  }
  return best;
}

// messages: [{authorId, name, bot, text, at}] oldest-first.
export function analyzeThread(messages, { now = Date.now() } = {}) {
  const msgs = asArray(messages).slice(-MAX_THREAD_MESSAGES)
    .filter((m) => m && String(m.text ?? '').trim())
    .map((m) => ({
      authorId: String(m.authorId ?? m.id ?? m.name ?? 'unknown'),
      name: m.name ?? null, bot: Boolean(m.bot),
      text: String(m.text), at: num(m.at, now)
    }))
    .sort((a, b) => a.at - b.at);
  const humans = msgs.filter((m) => !m.bot);
  const bots = msgs.filter((m) => m.bot);

  const byAuthor = new Map();
  for (const m of msgs) {
    const p = byAuthor.get(m.authorId) ?? {
      id: m.authorId, authorId: m.authorId, name: m.name, bot: m.bot,
      count: 0, lastAt: m.at, stanceScore: 0, lastText: m.text
    };
    p.count++; p.lastAt = m.at; p.lastText = m.text;
    if (m.name) p.name = m.name;
    p.stanceScore += detectStance(m.text).score;
    byAuthor.set(m.authorId, p);
  }
  const participants = [...byAuthor.values()].map((p) => ({
    ...p,
    stance: p.stanceScore > 0 ? 'for' : p.stanceScore < 0 ? 'against' : 'neutral'
  }));
  const humanCount = participants.filter((p) => !p.bot).length;
  const botCount = participants.filter((p) => p.bot).length;

  // Flow over the recent burst, not diluted by an old thread start.
  const flowOf = (list) => {
    const recent = list.slice(-12);
    if (recent.length < 2) return 0;
    const spanMin = Math.max((recent.at(-1).at - recent[0].at) / 60_000, 1 / 60);
    return Math.round(((recent.length - 1) / spanMin) * 100) / 100;
  };
  const flowRate = flowOf(msgs);
  const humanFlowRate = flowOf(humans);

  const topic = extractTopic(msgs);
  const sides = {};
  for (const p of participants) if (!p.bot) sides[p.id] = p.stance;
  const humanStances = new Set(Object.values(sides).filter((s) => s !== 'neutral'));
  const debateActive = humanStances.size >= 2 ||
    (humanStances.size >= 1 && msgs.some((m) => !m.bot && DEBATE_MARKER_RE.test(m.text)) &&
     participants.some((p) => !p.bot && p.stance !== 'neutral') &&
     participants.filter((p) => !p.bot && p.stance !== 'neutral').length >= 2);

  const unansweredQuestions = [];
  msgs.forEach((m, i) => {
    if (m.bot) return;
    const isQ = m.text.includes('?') || QUESTION_START_RE.test(m.text.trim());
    if (!isQ) return;
    const answered = msgs.slice(i + 1).some((n) => n.authorId !== m.authorId);
    if (!answered) {
      unansweredQuestions.push({
        authorId: m.authorId, name: m.name, text: m.text, at: m.at,
        keywords: extractKeywords(m.text, 5)
      });
    }
  });

  const recent = msgs.slice(-20);
  const botShare = recent.length
    ? recent.filter((m) => m.bot).length / recent.length : 0;
  const caps = msgs.filter((m) => /[A-Z]{4,}/.test(m.text)).length;
  const bangs = msgs.filter((m) => m.text.includes('!')).length;
  const energy = clamp(
    Math.min(flowRate / 15, 1) * 0.6 +
    (msgs.length ? (caps + bangs) / msgs.length : 0) * 0.4, 0, 1);

  const lastHuman = humans.at(-1) ?? null;
  return {
    topic,
    participants,
    humanCount,
    botCount,
    humanMessages: humans.length,
    botMessages: bots.length,
    botShare: Math.round(botShare * 1000) / 1000,
    flowRate,
    humanFlowRate,
    seriousness: readSeriousness(humans),
    debate: { active: debateActive, topic, sides },
    unansweredQuestions: unansweredQuestions.slice(-5),
    lastHumanAt: lastHuman?.at ?? null,
    lastHuman: lastHuman
      ? { authorId: lastHuman.authorId, name: lastHuman.name, text: lastHuman.text, at: lastHuman.at }
      : null,
    energy: Math.round(energy * 100) / 100,
    greetingExchange: Boolean(lastHuman
      && isGreetingOrSmalltalk(lastHuman.text)),
    messages: msgs
  };
}

// Humans-stay-center check over the recent window.
export function threadShare(messages, { recent = 20 } = {}) {
  const list = asArray(messages).slice(-recent);
  const botMessages = list.filter((m) => m?.bot).length;
  const humanMessages = list.length - botMessages;
  const botShare = list.length ? botMessages / list.length : 0;
  return {
    total: list.length, humanMessages, botMessages,
    botShare: Math.round(botShare * 1000) / 1000,
    ok: botShare <= MAX_BOT_SHARE
  };
}
export const threadShareOk = (messages, opts) => threadShare(messages, opts).ok;

// Greetings / name-calls / one-word / smalltalk: an unaddressed bot
// never joins these, and never joins right after another bot
// answered one. Humans do not all answer a greeting.
const LIGHT_TOKENS = new Set((
  'hi hey hello yo sup hiya heyy hii yoo gm gn morning afternoon ' +
  'evening night good whats what up wsp wsg how are you u doing ' +
  'hru wyd there everyone everybody anybody anyone someone chat ' +
  'guys all lol lmao lmfao haha hahaha dead fr real ok okay k kk ' +
  'yeah yea yep yup nah nope no yes thanks thank ty thx np bye ' +
  'goodbye see ya later same true facts mood valid crazy wild damn ' +
  'bruh bro dude man pls please sorry mb my bad wait hold on ' +
  'actually btw tho though just like honestly tbh idk idc ikr ong ' +
  'smh wow oh oof rip gg wp nice cool awesome great fine alright bet ' +
  'this that it its is are was were be been the a an and or but if ' +
  'then so as at by for with about into to from in on of i me my ' +
  'we our they them their he she him her his can could do does ' +
  'did have has had will would should when where why who which '
).split(/\s+/));
const GREETING_TOKENS = new Set([
  'hi', 'hey', 'hello', 'yo', 'sup', 'hiya', 'heyy', 'hii', 'yoo',
  'gm', 'gn', 'morning', 'afternoon', 'evening', 'wsp', 'wsg'
]);

export function isGreetingOrSmalltalk(text) {
  const toks = tokens(text);
  if (!toks.length) return true;
  if (toks.length === 1) return true;
  if (toks.length <= 6 && toks.every((t) => LIGHT_TOKENS.has(t))) return true;
  // Name + greeting ("hey zo", "hi jo"): greeting plus at most one
  // non-light word (the name) in a short message.
  if (GREETING_TOKENS.has(toks[0]) && toks.length <= 3
    && toks.slice(1).filter((t) => !LIGHT_TOKENS.has(t)).length <= 1) {
    return true;
  }
  return false;
}

// A real topic/debate to join: an active debate, a validated topic,
// an unanswered question with content keywords, or a latest human
// message carrying >=2 content keywords. Function words and
// greeting fragments are not a topic.
export function hasRealTopic(thread) {
  if (!thread) return false;
  if (thread.debate?.active) return true;
  const topic = String(thread.topic ?? '').replace(/\|{3,}/g, ' ').trim();
  if (topic && extractKeywords(topic, 3).length >= 1
    && !isGreetingOrSmalltalk(topic)) return true;
  if (asArray(thread.unansweredQuestions)
    .some((q) => extractKeywords(q?.text ?? q, 3).length >= 1
      && !isGreetingOrSmalltalk(q?.text ?? q))) return true;
  const last = thread.lastHuman?.text
    ?? asArray(thread.messages).filter((m) => !m.bot).at(-1)?.text ?? '';
  return extractKeywords(last, 4).length >= 2
    && !isGreetingOrSmalltalk(last);
}

function greetingExchange(thread, now) {
  const msgs = asArray(thread?.messages);
  const lastHuman = [...msgs].reverse().find((m) => !m.bot)
    ?? (thread?.lastHuman ? { text: thread.lastHuman.text, at: thread.lastHuman.at } : null);
  if (lastHuman && isGreetingOrSmalltalk(lastHuman.text)) return 'greeting-exchange';
  // A bot just answered a greeting: back off for a bit instead of
  // piling a second unaddressed bot onto the exchange.
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m.bot) continue;
    if (now - (m.at ?? now) > 90_000) break;
    const before = [...msgs.slice(0, i)].reverse().find((x) => !x.bot);
    if (isGreetingOrSmalltalk(m.text)
      || (before && isGreetingOrSmalltalk(before.text))) {
      return 'greeting-just-answered';
    }
    break;
  }
  return null;
}

// --- 2. entry decision --------------------------------------------------

// Personality may be a string ('dry'), an archetype id, or a profile
// object from personality.js ({archetype, role, mean, opinion, energy}).
export function resolvePersonality(bot, ctxPersonality) {
  const raw = ctxPersonality ?? bot?.personality ?? bot?.archetype ?? null;
  if (typeof raw === 'string') return { archetype: raw.toLowerCase() };
  if (raw && typeof raw === 'object') {
    return {
      archetype: String(raw.archetype ?? raw.id ?? '').toLowerCase() || null,
      role: raw.role ?? null,
      mean: raw.mean, opinion: raw.opinion, energy: raw.energy
    };
  }
  return { archetype: null };
}

const trait01 = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return clamp(n > 1 ? n / 100 : n, 0, 1);
};

function styleFor(personality, thread, ctx) {
  const a = personality.archetype ?? '';
  const role = personality.role ?? '';
  const mean = trait01(personality.mean);
  const opinion = trait01(personality.opinion);
  const energy = trait01(personality.energy);
  const debate = Boolean(thread?.debate?.active);
  const hasQuestion = asArray(thread?.unansweredQuestions).length > 0;

  // A strong persistent opinion decides agree vs devil's advocate
  // before archetype flavour does.
  const score = Number(ctx.opinionScore);
  if (Number.isFinite(score) && Math.abs(score) >= 0.5 && debate) {
    const sides = Object.values(thread.debate.sides ?? {});
    const majority = sides.filter((s) => s === 'for').length >=
      sides.filter((s) => s === 'against').length ? 'for' : 'against';
    const mine = score > 0 ? 'for' : 'against';
    if (mine !== majority && (mean ?? 0) >= 0.4) return 'devils-advocate';
    if (mine === majority) return 'agree-extend';
  }

  if (a === 'instigator' || role === 'instigator' || a === 'mean-girl') {
    return debate ? 'call-out' : 'devils-advocate';
  }
  if (a === 'degenerate-gamer') return debate ? 'call-out' : 'related-take';
  if (a === 'dry' || a === 'quiet-observer' || role === 'deadpan') return 'reactor';
  if (a === 'wholesome-real' || a === 'wholesome') {
    return debate ? 'mediator' : hasQuestion ? 'question' : 'agree-extend';
  }
  if (a === 'chill') return hasQuestion ? 'question' : debate ? 'mediator' : 'agree-extend';
  if (a === 'anime-nerd') return debate ? 'devils-advocate' : 'related-take';
  if (a === 'hyper' || a === 'gym-bro' || role === 'hype') return 'reactor';
  if (mean !== null && mean >= 0.65 && (opinion ?? 0) >= 0.6) {
    return debate ? 'call-out' : 'devils-advocate';
  }
  if (mean !== null && mean <= 0.2) return debate ? 'mediator' : 'question';
  if (energy !== null && energy <= 0.3) return 'reactor';
  if (hasQuestion) return 'question';
  return debate ? 'related-take' : 'agree-extend';
}

// ctx: {channelAllowed, interact, vibe, personality, battery,
//       cooldownUntil, now, namedBot, opinionScore, rng}
// A named bot may always join (even serious/fast/bot-heavy threads —
// support-only in serious ones) EXCEPT allowlist/interact-off, which
// are never overridden.
export function entryDecision(thread, bot, ctx = {}) {
  const now = num(ctx.now, Date.now());
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  const named = Boolean(ctx.namedBot);
  const no = (reason) => ({ join: false, style: null, reason, delayMs: 0 });

  if (ctx.channelAllowed === false) return no('channel-not-allowed');
  if (ctx.interact === false) return no('interact-off');

  const personality = resolvePersonality(bot, ctx.personality);
  const serious = thread?.seriousness?.serious ||
    (thread?.seriousness?.level ?? 0) >= 0.34;

  if (!named) {
    if (num(ctx.cooldownUntil, 0) > now) return no('cooldown');
    const battery = trait01(ctx.battery ?? bot?.battery);
    if (battery !== null && battery <= 0.15) return no('low-battery');
    if (serious) return no('serious-thread');
    if (!thread || (thread.humanCount ?? 0) === 0) return no('no-humans');
    if (thread.lastHumanAt && now - thread.lastHumanAt > STALE_THREAD_MS) {
      return no('stale-thread');
    }
    const share = Number.isFinite(thread.botShare)
      ? thread.botShare : threadShare(thread.messages ?? []).botShare;
    const recentCount = Math.min(asArray(thread.messages).length, 20);
    if (share > MAX_BOT_SHARE && recentCount >= 5) return no('bot-share-cap');
    const flow = thread.humanFlowRate ?? thread.flowRate ?? 0;
    if (flow > FAST_FLOW_PER_MIN && (thread.humanCount ?? 0) >= FAST_FLOW_MIN_HUMANS) {
      return no('humans-flowing');
    }
    const greeting = greetingExchange(thread, now);
    if (greeting) return no(greeting);
    if (!hasRealTopic(thread)) return no('no-real-topic');
  }

  const style = serious && named ? 'mediator' : styleFor(personality, thread, ctx);

  if (!named) {
    const vibe = String(ctx.vibe ?? 'normal').toLowerCase();
    let p = vibe === 'chaotic' ? 0.75 : vibe === 'chill' ? 0.35 : 0.55;
    if (thread?.debate?.active) p += 0.2;
    if (asArray(thread?.unansweredQuestions).length) p += 0.15;
    const energy = trait01(personality.energy);
    if (energy !== null) p += (energy - 0.5) * 0.2;
    if (rng() > clamp(p, 0.05, 0.95)) return no('passed');
  }

  const vibe = String(ctx.vibe ?? 'normal').toLowerCase();
  const base = style === 'reactor' ? 1200 : style === 'mediator' ? 4500 : 2800;
  const vibeScale = vibe === 'chaotic' ? 0.6 : vibe === 'chill' ? 1.7 : 1;
  const delayMs = Math.round(clamp(
    base * vibeScale * (named ? 0.5 : 1) + rng() * 2500, 600, 12_000));
  return {
    join: true, style,
    reason: named ? (serious ? 'named-support' : 'named') : 'joining-thread',
    delayMs
  };
}

// --- 3. entry lines -------------------------------------------------------

// Every template references {topic}, {name}, or {point} — an entry
// that could be pasted into any channel is a failed entry.
const ENTRY_LINES = Object.freeze({
  'agree-extend': [
    '{name} not wrong about {topic}. annoying that this is still a debate',
    'yeah {name} has the only sane {topic} take in here so far',
    '{topic} discourse again and {name} is somehow the reasonable one',
    'agreeing with {name} on {topic} was not on my list today but here we are'
  ],
  'devils-advocate': [
    'wait why is nobody saying {topic} falls apart the second u look at it properly',
    'counterpoint nobody asked for: {topic} is only good until u actually think about it',
    '{name} is confident about {topic} which is usually where it goes wrong',
    'devils advocate since nobody else will: {topic} has one good argument and it is not the one being made'
  ],
  'question': [
    'genuine question, why does {topic} get a pass when nothing else does',
    '{name} explain the {topic} thing again but slower, for the people pretending to follow',
    'ok but what is the actual argument for {topic} beyond repetition and confidence',
    'who decided {topic} was settled. asking because nobody here seems sure'
  ],
  'related-take': [
    'this is the {topic} argument again, just with worse examples this time',
    '{topic} takes in here age like milk and everyone keeps drinking it',
    'related: {name} said the quiet part about {topic} and everyone walked past it',
    'the {topic} thing only works if u ignore half of what {name} just said'
  ],
  'call-out': [
    '{name} saying "{point}" with full confidence is something',
    '{name} explain the {topic} take. quickly',
    '"{point}" — {name} really typed that and hit send',
    '{name} has been wrong about {topic} for six messages now, respect the commitment'
  ],
  'mediator': [
    'both sides of the {topic} thing are half right and fully annoying about it',
    '{name} has a point on {topic}. so does the other side. nobody wants to hear that tho',
    'u are arguing about {topic} like one of u is getting paid for it',
    'the {topic} argument would end faster if either side admitted the obvious part'
  ],
  'reactor': [
    '{topic}. again. incredible',
    'watching the {topic} argument restart in real time',
    '{name} really said that about {topic} out loud',
    'the {topic} discourse never dies it just waits'
  ]
});

// Named entry into a serious thread: support, dry, no bit.
const SUPPORT_LINES = Object.freeze([
  '{name} that sounds actually rough. not gonna make it a bit',
  'yeah that is a lot {name}. u do not have to explain more than u want',
  'heard u {name}. no jokes from me on this one'
]);

function lastHumanPoint(thread) {
  const msgs = asArray(thread?.messages).filter((m) => !m.bot);
  const substantive = [...msgs].reverse()
    .find((m) => extractKeywords(m.text, 3).length >= 1 && m.text.trim().length >= 8);
  const m = substantive ?? (thread?.lastHuman
    ? { name: thread.lastHuman.name, text: thread.lastHuman.text } : null);
  if (!m) return null;
  return { name: cleanName(m.name) ?? 'someone', text: m.text, point: snippet(m.text) };
}

// Returns null when there is nothing real to reference — caller
// should stay silent rather than send a generic line.
export function entryLine({ style, topic, thread, bot, rng = Math.random } = {}) {
  const point = lastHumanPoint(thread);
  if (point && isGreetingOrSmalltalk(point.text)
    && !thread?.debate?.active) return null;
  const topicText = String(topic ?? thread?.topic ?? '')
    .replace(/\|{3,}/g, ' ').trim().toLowerCase() ||
    extractKeywords(point?.text ?? '', 2).join(' ') || null;
  if (!topicText && !point) return null;
  if (topicText && isGreetingOrSmalltalk(topicText)) return null;
  const serious = thread?.seriousness?.serious;
  const bank = serious ? SUPPORT_LINES
    : ENTRY_LINES[style] ?? ENTRY_LINES['related-take'];
  const name = point?.name ?? 'someone';
  const line = pick(rng, bank)
    .replaceAll('{topic}', topicText ?? 'this')
    .replaceAll('{name}', name)
    .replaceAll('{point}', point?.point ?? topicText ?? 'that')
    .replace(/\|{3,}/g, ' ');
  return isCorny(line) ? null : line;
}

// --- 4. debate participation ----------------------------------------------

export function ensureConverseState(state = {}) {
  if (!state || typeof state !== 'object') state = {};
  if (!state.debates || typeof state.debates !== 'object') state.debates = {};
  if (!state.followUps || typeof state.followUps !== 'object') state.followUps = {};
  if (!state.stats || typeof state.stats !== 'object') state.stats = {};
  for (const k of ['debatesStarted', 'pointsRecorded', 'duplicatesBlocked',
                   'followUpsSent', 'dropped']) {
    if (!Number.isFinite(state.stats[k])) state.stats[k] = 0;
  }
  return state;
}

const topicOverlap = (a, b) => {
  const ka = new Set(extractKeywords(a, 8));
  return extractKeywords(b, 8).some((k) => ka.has(k));
};

function pruneDebates(state) {
  const ids = Object.keys(state.debates);
  if (ids.length <= MAX_DEBATES) return;
  ids.sort((x, y) => (state.debates[x].lastAt ?? 0) - (state.debates[y].lastAt ?? 0));
  for (const id of ids.slice(0, ids.length - MAX_DEBATES)) delete state.debates[id];
}

// Bot picks a side from its persistent opinion (score sign). Near-zero
// opinion: contrarian personalities take the minority side; otherwise
// align with the participant it has the best relationship with, else
// rng. Once on a side, a bot stays on it for that debate.
export function startOrJoinDebate(state, {
  channelId, topic, bot, opinionScore, relationships,
  personality, now = Date.now(), rng = Math.random
} = {}) {
  ensureConverseState(state);
  const id = String(channelId ?? '');
  const botId = botIdOf(bot);
  if (!id || !botId) return { debate: null, stance: null, created: false };
  const topicText = String(topic ?? '').trim().toLowerCase() || 'this';
  let debate = state.debates[id];
  let created = false;
  if (!debate || (debate.topic !== topicText && !topicOverlap(debate.topic, topicText))) {
    debate = {
      channelId: id, topic: topicText, sides: {}, botSides: {},
      startedAt: now, lastAt: now, turns: 0, heat: 0.3, rebuttalKeys: []
    };
    state.debates[id] = debate;
    state.stats.debatesStarted++;
    created = true;
    pruneDebates(state);
  }
  if (debate.botSides[botId]) {
    debate.lastAt = now;
    return { debate, stance: debate.botSides[botId], created };
  }
  let stance = null;
  const score = Number(opinionScore);
  if (Number.isFinite(score) && score > 0.15) stance = 'for';
  else if (Number.isFinite(score) && score < -0.15) stance = 'against';
  if (!stance) {
    const p = resolvePersonality(bot, personality);
    const contrarian = ['instigator', 'mean-girl', 'degenerate-gamer']
      .includes(p.archetype ?? '') || (trait01(p.mean) ?? 0) >= 0.65;
    const counts = { for: 0, against: 0 };
    for (const s of Object.values(debate.sides)) {
      if (counts[s.stance] !== undefined) counts[s.stance]++;
    }
    for (const s of Object.values(debate.botSides)) {
      if (counts[s] !== undefined) counts[s]++;
    }
    if (contrarian && counts.for !== counts.against) {
      stance = counts.for < counts.against ? 'for' : 'against';
    } else if (relationships && typeof relationships === 'object') {
      let best = null, bestScore = -Infinity;
      for (const [pid, rel] of Object.entries(relationships)) {
        const r = Number(rel?.score ?? rel);
        const side = debate.sides[pid]?.stance;
        if (Number.isFinite(r) && r > bestScore &&
            (side === 'for' || side === 'against')) {
          best = side; bestScore = r;
        }
      }
      stance = best;
    }
    if (!stance) stance = rng() < 0.5 ? 'for' : 'against';
  }
  debate.botSides[botId] = stance;
  debate.turns++;
  debate.lastAt = now;
  return { debate, stance, created };
}

const jaccard = (a, b) => {
  const A = new Set(a), B = new Set(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return hit / (A.size + B.size - hit);
};

// Records a participant's point. Near-duplicate points (keyword
// overlap >= 0.6 with any point already made in this debate) are
// rejected so bots/humans don't loop the same argument.
export function recordPoint(state, {
  channelId, participantId, text, name, stance, now = Date.now()
} = {}) {
  ensureConverseState(state);
  const debate = state.debates[String(channelId ?? '')];
  if (!debate) return { recorded: false, reason: 'no-debate', duplicate: false };
  const pid = String(participantId ?? '');
  const clean = String(text ?? '').trim().slice(0, 180);
  if (!pid || !clean) return { recorded: false, reason: 'empty', duplicate: false };
  if (isGreetingOrSmalltalk(clean)) {
    return { recorded: false, reason: 'greeting', duplicate: false };
  }
  const keywords = extractKeywords(clean, 8);
  if (!keywords.length) return { recorded: false, reason: 'no-substance', duplicate: false };

  for (const [ownerId, side] of Object.entries(debate.sides)) {
    for (const point of side.points) {
      if (jaccard(keywords, point.keywords) >= 0.6) {
        state.stats.duplicatesBlocked++;
        return { recorded: false, reason: 'duplicate', duplicate: true,
                 point, ownerId };
      }
    }
  }
  if (!debate.sides[pid]) {
    if (Object.keys(debate.sides).length >= MAX_PARTICIPANTS) {
      return { recorded: false, reason: 'full', duplicate: false };
    }
    debate.sides[pid] = { stance: 'neutral', name: name ?? null, points: [] };
  }
  const side = debate.sides[pid];
  if (name) side.name = name;
  const detected = STANCES.includes(stance) ? stance : detectStance(clean).stance;
  if (detected !== 'neutral') side.stance = detected;
  const point = { text: clean, keywords, at: now, participantId: pid };
  side.points.push(point);
  if (side.points.length > MAX_POINTS_PER_SIDE) {
    side.points.splice(0, side.points.length - MAX_POINTS_PER_SIDE);
  }
  // Heat: raised by shouting/insults, decays with quiet time.
  const idleMin = Math.max(0, (now - (debate.lastAt ?? now)) / 60_000);
  debate.heat = clamp((debate.heat ?? 0.3) * Math.pow(0.9, idleMin) +
    0.04 + (/[A-Z]{4,}/.test(clean) ? 0.08 : 0) +
    (/\b(stupid|dumb|idiot|shut up|wrong)\b/i.test(clean) ? 0.06 : 0), 0, 1);
  debate.turns++;
  debate.lastAt = now;
  state.stats.pointsRecorded++;
  return { recorded: true, duplicate: false, point, keywords };
}

function opponentPointOf(debate, bot, opponentPoint) {
  if (opponentPoint) {
    return typeof opponentPoint === 'string'
      ? { text: opponentPoint, name: null }
      : { text: opponentPoint.text ?? '', name: opponentPoint.name ?? null,
          participantId: opponentPoint.participantId };
  }
  if (!debate) return null;
  const botId = botIdOf(bot);
  const mySide = debate.botSides?.[botId];
  let latest = null;
  for (const [pid, side] of Object.entries(debate.sides ?? {})) {
    if (mySide && side.stance === mySide) continue;
    for (const p of side.points) {
      if (!latest || p.at >= latest.at) {
        latest = { ...p, name: side.name, participantId: pid };
      }
    }
  }
  return latest;
}

const REBUTTALS = Object.freeze([
  'u said {point}. that falls apart when u apply it to anything else',
  '"{point}" ok and? that proves less than u think it does',
  'the {kw} part is doing all the work in that argument and it is weak',
  '{name} the {kw} argument only works if nobody checks it',
  'that {kw} point again. it was not convincing the first time either',
  'sure, if we ignore everything except {kw}, ur argument almost works'
]);

// References the opponent's specific point. Tracks used
// template+point combos on the debate so rebuttals don't repeat.
export function rebuttalLine({ debate, bot, opponentPoint, rng = Math.random } = {}) {
  const opp = opponentPointOf(debate, bot, opponentPoint);
  if (!opp?.text) return null;
  const point = snippet(opp.text, 6);
  const kw = extractKeywords(opp.text, 3).join(' ') || point;
  const name = cleanName(opp.name) ?? 'u';
  const used = debate ? (debate.rebuttalKeys ??= []) : [];
  const fresh = REBUTTALS.filter((t) => !used.includes(`${t}|${kw}`));
  const template = pick(rng, fresh.length ? fresh : REBUTTALS);
  if (debate) {
    used.push(`${template}|${kw}`);
    if (used.length > 40) used.splice(0, used.length - 40);
  }
  const line = template.replaceAll('{point}', point)
    .replaceAll('{kw}', kw).replaceAll('{name}', name)
    .replace(/\|{3,}/g, ' ');
  return isCorny(line) ? null : line;
}

const CONCESSIONS = Object.freeze([
  'fine, the {kw} part is fair. rest of it still is not',
  'ok {kw} i will give u. that is where it ends tho',
  'the {kw} point is not wrong. does not save the rest of the take'
]);

// Small-point concession: fires only with `chance` probability, and
// never for sweeping claims ("always/never/everyone") — those get
// challenged, not conceded. Returns null when not conceding.
export function concedeLine({
  debate, bot, opponentPoint, rng = Math.random, chance = 0.18
} = {}) {
  const opp = opponentPointOf(debate, bot, opponentPoint);
  if (!opp?.text) return null;
  const sweeping = /\b(always|never|everyone|nobody|everybody|all of)\b/i.test(opp.text);
  if (rng() >= (sweeping ? chance * 0.25 : chance)) return null;
  const kw = extractKeywords(opp.text, 3).join(' ') || snippet(opp.text, 4);
  const line = pick(rng, CONCESSIONS).replaceAll('{kw}', kw)
    .replace(/\|{3,}/g, ' ');
  return isCorny(line) ? null : line;
}

const CHALLENGES = Object.freeze([
  '"{point}" — explain that. actually explain it',
  'bold take. wrong, but bold. explain the {kw} part',
  '{name} u cannot just say "{point}" and walk away',
  'that {kw} take needs receipts or it is just noise'
]);

// challengeLine(bot, humanTake) — humanTake is a string or
// {text, name}. Direct, dry, references the actual take.
export function challengeLine(bot, humanTake, { rng = Math.random } = {}) {
  const text = typeof humanTake === 'string' ? humanTake : humanTake?.text;
  if (!String(text ?? '').trim()) return null;
  const point = snippet(text, 6);
  const kw = extractKeywords(text, 3).join(' ') || point;
  const name = cleanName(typeof humanTake === 'object' ? humanTake.name : null) ?? 'u';
  const line = pick(rng, CHALLENGES).replaceAll('{point}', point)
    .replaceAll('{kw}', kw).replaceAll('{name}', name)
    .replace(/\|{3,}/g, ' ');
  return isCorny(line) ? null : line;
}

// Accept either a debate object or (state, {channelId, ...}).
function resolveDebate(debateOrState, opts) {
  if (debateOrState?.debates) {
    return { state: debateOrState,
             debate: debateOrState.debates[String(opts.channelId ?? '')] ?? null };
  }
  return { state: opts.state ?? null, debate: debateOrState ?? null };
}

// Another bot joins the opposite/minority side — only when the debate
// is hot AND humans are still engaged. Bots arguing with bots is the
// failure mode this guards against.
export function escalateDecision(debateOrState, opts = {}) {
  const { debate } = resolveDebate(debateOrState, opts);
  const { thread, now = Date.now() } = opts;
  const no = (reason) => ({ escalate: false, reason, side: null });
  if (!debate) return no('no-debate');
  if (thread && greetingExchange(thread, now)) return no('greeting-exchange');
  if ((debate.heat ?? 0) < 0.65) return no('not-hot-enough');
  if ((debate.turns ?? 0) < 3) return no('too-early');
  if (Object.keys(debate.botSides ?? {}).length >= 3) return no('enough-bots');
  const humansEngaged = thread
    ? (thread.humanCount ?? 0) >= 2 &&
      (!thread.lastHumanAt || now - thread.lastHumanAt <= 3 * 60_000)
    : Object.keys(debate.sides ?? {}).length >= 2 &&
      now - (debate.lastAt ?? 0) <= 3 * 60_000;
  if (!humansEngaged) return no('humans-not-engaged');
  const counts = { for: 0, against: 0 };
  for (const s of Object.values(debate.botSides ?? {})) {
    if (counts[s] !== undefined) counts[s]++;
  }
  const side = counts.for <= counts.against ? 'for' : 'against';
  return { escalate: true, reason: 'hot-and-humans-engaged', side };
}

const EXIT_LINES = Object.freeze([
  'yeah i am done with the {topic} thing, it is going nowhere',
  'dropping the {topic} argument before it gets dumber',
  'that is enough {topic} for one day honestly'
]);

// Exit when: too hot, turned personal/serious, humans stopped, or the
// thread drifted off the debate topic. Returns an exit line on drop.
export function dropItDecision(debateOrState, opts = {}) {
  const { state, debate } = resolveDebate(debateOrState, opts);
  const { thread, now = Date.now(), rng = Math.random } = opts;
  const no = { drop: false, reason: null, line: null };
  if (!debate) return no;
  let reason = null;
  if (thread?.seriousness?.serious) reason = 'turned-personal';
  else if ((debate.heat ?? 0) >= 0.9) reason = 'too-hot';
  else if (thread && ((thread.humanCount ?? 0) === 0 ||
      (thread.lastHumanAt && now - thread.lastHumanAt > 5 * 60_000))) {
    reason = 'humans-stopped';
  } else if (!thread && now - (debate.lastAt ?? 0) > 15 * 60_000) {
    reason = 'humans-stopped';
  } else if (thread?.topic && debate.topic &&
      !topicOverlap(thread.topic, debate.topic) &&
      asArray(thread.messages).length >= 4) {
    reason = 'topic-drift';
  } else if ((debate.turns ?? 0) > 40) reason = 'ran-its-course';
  if (!reason) return no;
  if (state) {
    ensureConverseState(state);
    delete state.debates[debate.channelId];
    state.stats.dropped++;
  }
  const line = pick(rng, EXIT_LINES)
    .replaceAll('{topic}', String(debate.topic ?? 'this').replace(/\|{3,}/g, ' '));
  return { drop: true, reason, line: isCorny(line) ? null : line };
}

// --- 5. multi-bot roles ---------------------------------------------------

const ROLE_SCORES = {
  instigator: { instigator: 5, 'mean-girl': 4, 'degenerate-gamer': 3, hyper: 2 },
  reactor: { dry: 5, 'quiet-observer': 4, hyper: 3, chill: 3, 'gym-bro': 2 },
  commentator: { 'anime-nerd': 5, chill: 3, dry: 2, 'quiet-observer': 2 },
  mediator: { 'wholesome-real': 5, wholesome: 5, chill: 4, 'quiet-observer': 2 }
};

// assignRoles(bots, personalities?) -> { [botId]: role }
// personalities: map botId->personality, array parallel to bots, or
// omitted (read bot.personality). First four bots get distinct roles
// by best archetype fit; extras repeat reactor/commentator (the two
// roles that don't start or settle arguments).
export function assignRoles(bots, personalities) {
  const list = asArray(bots).slice(0, 12);
  const profileOf = (bot, i) => {
    const raw = Array.isArray(personalities) ? personalities[i]
      : personalities && typeof personalities === 'object'
        ? personalities[botIdOf(bot)] : undefined;
    return resolvePersonality(bot, raw);
  };
  const scored = list.map((bot, i) => {
    const p = profileOf(bot, i);
    const scores = {};
    for (const role of CONVERSE_ROLES) {
      scores[role] = ROLE_SCORES[role][p.archetype ?? ''] ?? 0;
      if (p.role === role) scores[role] += 4;
      if (role === 'instigator' && (trait01(p.mean) ?? 0) >= 0.65) scores[role] += 2;
      if (role === 'mediator' && p.mean !== undefined &&
          (trait01(p.mean) ?? 1) <= 0.2) scores[role] += 2;
    }
    return { id: botIdOf(bot) ?? `bot-${i}`, scores };
  });
  const out = {};
  const taken = new Set();
  // Greedy: strongest bot/role fit first, each role once.
  const pairs = [];
  scored.forEach((b, i) => {
    for (const role of CONVERSE_ROLES) pairs.push({ i, role, s: b.scores[role] });
  });
  pairs.sort((x, y) => y.s - x.s);
  const assigned = new Set();
  for (const { i, role } of pairs) {
    if (assigned.has(i) || taken.has(role)) continue;
    out[scored[i].id] = role;
    assigned.add(i); taken.add(role);
    if (taken.size >= CONVERSE_ROLES.length) break;
  }
  scored.forEach((b, i) => {
    if (!assigned.has(i)) {
      out[b.id] = i % 2 ? 'commentator' : 'reactor';
    }
  });
  return out;
}

// --- 6. unanswered-question follow-ups -------------------------------------

export function trackUnanswered(state, {
  channelId, question, authorId, name, topic, at, now = Date.now()
} = {}) {
  ensureConverseState(state);
  const id = String(channelId ?? '');
  const text = String(question?.text ?? question ?? '').trim();
  if (!id || !text || isGreetingOrSmalltalk(text)) return null;
  const list = state.followUps[id] ??= [];
  const key = extractKeywords(text, 6).join(' ');
  if (list.some((f) => f.key === key && !f.remindedAt)) return null;
  const item = {
    channelId: id, text: text.slice(0, 180), key,
    authorId: authorId ?? question?.authorId ?? null,
    name: name ?? question?.name ?? null,
    topic: topic ?? extractKeywords(text, 3).join(' ') ?? null,
    at: num(at ?? question?.at, now), remindedAt: null
  };
  list.push(item);
  if (list.length > MAX_FOLLOW_UPS) list.splice(0, list.length - MAX_FOLLOW_UPS);
  return item;
}

// Feed a fresh thread analysis in: track its unanswered questions,
// clear follow-ups somebody has since answered (any later message
// from a different author).
export function syncFollowUps(state, channelId, thread, now = Date.now()) {
  ensureConverseState(state);
  const id = String(channelId ?? '');
  for (const q of asArray(thread?.unansweredQuestions)) {
    trackUnanswered(state, { channelId: id, question: q, now });
  }
  const msgs = asArray(thread?.messages);
  const list = state.followUps[id] ?? [];
  state.followUps[id] = list.filter((f) =>
    !msgs.some((m) => m.at > f.at && String(m.authorId) !== String(f.authorId)));
  return state.followUps[id];
}

const FOLLOW_UP_LINES = Object.freeze([
  'still no answer on {topic} btw',
  '{name} never got an answer on {topic} btw',
  'circling back because nobody answered the {topic} question'
]);

// Returns {followUp, line} once a question has sat unanswered past
// afterMs (and isn't ancient), marking it reminded so it fires once.
export function followUpDue(state, channelId, now = Date.now(), {
  afterMs = FOLLOW_UP_AFTER_MS, maxAgeMs = 6 * 60 * 60_000, rng = Math.random
} = {}) {
  ensureConverseState(state);
  const list = state.followUps[String(channelId ?? '')] ?? [];
  const due = list.find((f) => !f.remindedAt &&
    now - f.at >= afterMs && now - f.at <= maxAgeMs);
  if (!due) return null;
  due.remindedAt = now;
  state.stats.followUpsSent++;
  const topic = due.topic || snippet(due.text, 4) || 'that';
  const line = pick(rng, FOLLOW_UP_LINES)
    .replaceAll('{topic}', String(topic).replace(/\|{3,}/g, ' '))
    .replaceAll('{name}', cleanName(due.name) ?? 'someone');
  return { followUp: due, line: isCorny(line) ? null : line };
}

// --- 7. stats / forget / prune ----------------------------------------------

export function converseStats(state) {
  ensureConverseState(state);
  const debates = Object.values(state.debates);
  return {
    debates: debates.length,
    points: debates.reduce((n, d) => n + Object.values(d.sides ?? {})
      .reduce((m, s) => m + s.points.length, 0), 0),
    botsInDebates: debates.reduce(
      (n, d) => n + Object.keys(d.botSides ?? {}).length, 0),
    followUpsPending: Object.values(state.followUps)
      .flat().filter((f) => !f.remindedAt).length,
    ...state.stats
  };
}

// Remove every trace of a user (or bot): debate sides/points,
// botSides, and their pending follow-ups. Returns removal count.
export function forgetConverseUser(state, userId) {
  ensureConverseState(state);
  const id = String(userId ?? '');
  if (!id) return 0;
  let removed = 0;
  for (const debate of Object.values(state.debates)) {
    if (debate.sides[id]) { delete debate.sides[id]; removed++; }
    if (debate.botSides[id]) { delete debate.botSides[id]; removed++; }
    for (const side of Object.values(debate.sides)) {
      const before = side.points.length;
      side.points = side.points.filter((p) => String(p.participantId) !== id);
      removed += before - side.points.length;
    }
  }
  for (const [channelId, list] of Object.entries(state.followUps)) {
    const kept = list.filter((f) => String(f.authorId) !== id);
    removed += list.length - kept.length;
    state.followUps[channelId] = kept;
  }
  return removed;
}

export function pruneConverse(state, now = Date.now(), {
  debateMaxAgeMs = 2 * 60 * 60_000, followUpMaxAgeMs = 24 * 60 * 60_000
} = {}) {
  ensureConverseState(state);
  let removed = 0;
  for (const [id, debate] of Object.entries(state.debates)) {
    if (now - (debate.lastAt ?? 0) > debateMaxAgeMs) {
      delete state.debates[id]; removed++;
    }
  }
  for (const [id, list] of Object.entries(state.followUps)) {
    const kept = list.filter((f) => now - f.at <= followUpMaxAgeMs);
    removed += list.length - kept.length;
    if (kept.length) state.followUps[id] = kept;
    else delete state.followUps[id];
  }
  return removed;
}
