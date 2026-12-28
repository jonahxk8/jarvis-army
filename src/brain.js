import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, log } from './core.js';
import { voiceFor } from './lines.js';
import { personalityFor, personalityPrompt, styleLine } from './personality.js';
import { createFreeStack, describeStack, fileBudgetStore } from './freestack.js';
import { trendsSummary } from './trends.js';
import { pruneMap, traitFor } from './util.js';
import { maybeSlangInsert } from './advanced.js';
import {
  ensureEngineState, forgetEngineUser, generateReply,
  perceiveMessage, resolveReferences, splitDelimiterParts,
  stripDelimiter, tidyShortReply
} from './engine.js';

// Resolve persona/ relative to the repo, not the process cwd, so the
// bot starts the same from any working directory.
const personaPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'persona', 'jarvis.md');
const persona = fs.readFileSync(personaPath, 'utf8');

const memory = new Map(); // `${botId}:${contextId}` -> [{role, content, at, userId}]
const lastSpoke = new Map();
const MAX_TURNS = 12;
const MAX_CONTEXTS = 200;
const CONTEXT_TTL = 6 * 60 * 60_000;
const LLM_TIMEOUT_MS = 20_000;

// Callers that pass no persisted state (voice ears, convo turns from
// older call sites) still get a real engine dialogue instead of a
// fresh one per line. In-process only; guild chat passes the real
// state so learning/open loops persist.
const ephemeralEngineState = {};

export { traitFor };

const keyFor = (rec, contextId) => `${rec.id}:${contextId || 'default'}`;

function history(rec, contextId) {
  const k = keyFor(rec, contextId);
  const existing = memory.get(k);
  if (existing) {
    memory.delete(k); // refresh LRU position
    memory.set(k, existing);
    return existing;
  }
  pruneMap(memory, { maxSize: MAX_CONTEXTS - 1 });
  const fresh = [];
  memory.set(k, fresh);
  return fresh;
}

function remember(rec, contextId, role, content, userId = null) {
  const h = history(rec, contextId);
  h.push({ role, content, at: Date.now(), userId: userId ? String(userId) : null });
  while (h.length > MAX_TURNS) h.shift();
}

// reset(botId) wipes every context for that bot; reset() wipes all.
export function reset(botId) {
  if (!botId) { memory.clear(); return; }
  for (const k of memory.keys()) if (k.startsWith(`${botId}:`)) memory.delete(k);
}

// Forget-me for brain contexts: drop DM contexts for the user and
// any shared context that recorded a turn from them (context ids are
// channel-shaped, so the user id on each turn is the only link).
// Also wipes the engine's own per-user memory when state is given.
// Returns how many contexts were dropped.
export function forgetBrainUser({ userId, guildId = null, state = null, allGuilds = false } = {}) {
  const id = String(userId ?? '');
  if (!id) return 0;
  let dropped = 0;
  for (const [k, h] of memory) {
    const contextId = k.slice(k.indexOf(':') + 1);
    if (contextId === `dm:${id}` || h.some((turn) => turn.userId === id)) {
      memory.delete(k);
      dropped++;
    }
  }
  if (state) {
    callEngine(forgetEngineUser, {
      state,
      opts: { state, userId: id, guildId, allGuilds, now: Date.now() }
    });
  } else {
    callEngine(forgetEngineUser, {
      state: ephemeralEngineState,
      opts: { state: ephemeralEngineState, userId: id, guildId, allGuilds, now: Date.now() }
    });
  }
  return dropped;
}
export const resetUserContexts = (userId, opts = {}) =>
  forgetBrainUser({ ...opts, userId });

export const memoryStats = () => {
  const now = Date.now();
  for (const [k, h] of memory) {
    const last = h[h.length - 1]?.at ?? 0;
    if (now - last > CONTEXT_TTL) memory.delete(k);
  }
  pruneMap(memory, { maxSize: MAX_CONTEXTS, now });
  return { contexts: memory.size };
};

// Fallback logging is throttled: a dead LLM should warn, not spam a
// line per message while the local engine covers.
let lastFallbackLogAt = 0;
function logFallback(reason) {
  const now = Date.now();
  if (now - lastFallbackLogAt < 60_000) return;
  lastFallbackLogAt = now;
  log.warn(`llm unavailable (${reason}) — local engine covering`);
}

export const brainMode = () =>
  config.llm ? describeStack(config.aiProviders)
    : 'local slang (AI off — 100% free, no keys)';

// Lazily built free-tier stack with persisted daily counters.
let stack = null;
function freeStack() {
  if (!stack) {
    const providers = config.aiProviders?.length ? config.aiProviders
      : [{ id: 'custom', baseUrl: config.llm.baseUrl, key: config.llm.key,
           models: [{ model: config.llm.model, budget: 100 }] }];
    stack = createFreeStack({
      providers, store: fileBudgetStore(config.dataDir), timeoutMs: LLM_TIMEOUT_MS,
      onEvent: (e) => logFallback(`${e.provider}/${e.model} ${e.type}${e.status ? ` ${e.status}` : ''}`)
    });
  }
  return stack;
}
export const aiStackStatus = () =>
  (config.llm ? freeStack().status() : []);

// --- engine adapter ---------------------------------------------------
// engine.js is the local brain. Its functions follow the house style
// (state, opts) / (opts) / (rec, opts); callEngine reads the declared
// parameter names once per call and passes the rich payload in the
// shape that function asked for, so chat/brain never hard-code one
// positional guess. Payload opts carry every field under its common
// aliases (bot/rec, speaker/speakerName, approvedSlang/slang, ...).
// Discord objects are never passed through: ids + names only, so
// nothing circular can land in persisted engine state.
function paramNames(fn) {
  try {
    const src = Function.prototype.toString.call(fn);
    const open = src.indexOf('(');
    if (open < 0) return [];
    let depth = 0;
    let close = -1;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) return [];
    const inner = src.slice(open + 1, close).trim();
    if (!inner) return [];
    const parts = [];
    let cur = '';
    let nest = 0;
    for (const ch of inner) {
      if ('{[(<'.includes(ch)) nest++;
      if ('}])>'.includes(ch)) nest--;
      if (ch === ',' && nest === 0) { parts.push(cur); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map((p) => p.trim().replace(/^\.\.\./, '')
      .split('=')[0].trim());
  } catch { return []; }
}

export function engineCallArgs(fn, { state = null, rec = null, text = null, opts = {} } = {}) {
  const names = paramNames(fn);
  const rich = { ...opts, state: opts.state ?? state, bot: opts.bot ?? rec, rec: opts.rec ?? rec };
  if (!names.length) return [state ?? rich, rich];
  return names.map((name) => {
    if (name.startsWith('{') || name.startsWith('[')) return rich;
    switch (name) {
      case 'state': case 'root': case 'store': return state ?? rich;
      case 'rec': case 'bot': case 'record': case 'botRec': return rec ?? rich.bot ?? rich;
      case 'text': case 'messageText': case 'content': return text ?? rich.text ?? '';
      case 'message': case 'msg': return rich.message ?? text ?? rich.text ?? '';
      case 'opts': case 'options': case 'ctx': case 'context':
      case 'args': case 'input': case 'payload': case 'query':
        return rich;
      default:
        return rich[name] !== undefined ? rich[name] : rich;
    }
  });
}

// Never throws: a broken engine call degrades to the slang floor
// instead of silencing a bot. Returns null on failure.
export function callEngine(fn, payload = {}) {
  if (typeof fn !== 'function') return null;
  try {
    return fn(...engineCallArgs(fn, payload));
  } catch (e) {
    log.warn('engine', e.message);
    return null;
  }
}

// Engine replies may be a bare string or a metadata object; fold
// both into { text, parts, category, style, archetype, ... } for
// outcome learning in chat.js. The ||| split delimiter is internal
// transport only: it is ALWAYS split into parts here, and the
// single-string text field is the clean space-join. It must never
// reach a sent message, a DM, or voice.
export function normalizeEngineReply(raw) {
  if (typeof raw === 'string') {
    const parts = splitDelimiterParts(raw);
    return parts.length
      ? { text: parts.join(' '), parts, category: null, style: null }
      : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  let parts = Array.isArray(raw.parts)
    ? raw.parts.flatMap((part) => splitDelimiterParts(part)) : [];
  const rawText = raw.text ?? raw.reply ?? raw.line ?? raw.content
    ?? raw.message ?? null;
  if (!parts.length && rawText !== null && rawText !== undefined) {
    parts = splitDelimiterParts(rawText);
  }
  if (!parts.length) return null;
  const text = parts.join(' ');
  return {
    text,
    parts,
    category: raw.category ?? raw.intent ?? raw.kind ?? null,
    style: raw.style ?? raw.entryStyle ?? raw.tone ?? null,
    archetype: raw.archetype ?? null,
    confidence: Number.isFinite(raw.confidence) ? raw.confidence : null,
    meta: raw.meta ?? null,
    // Shallow copy with the delimiter scrubbed, so nothing
    // downstream can resurrect it from raw.text / raw.parts.
    raw: { ...raw, text, parts }
  };
}

const idOf = (v) => (v && typeof v === 'object' ? (v.id ?? null) : (v ?? null));
const nameOf = (v, fallback = null) =>
  (v && typeof v === 'object' ? (v.name ?? v.username ?? v.displayName ?? fallback) : fallback);

// Build the one rich payload every engine call shares.
function engineOpts(rec, opts = {}) {
  const profile = opts.personality?.archetypeId
    ? opts.personality
    : opts.personality && typeof opts.personality === 'object'
      ? personalityFor({ ...rec, personality: opts.personality })
      : personalityFor(rec);
  const moodName = typeof opts.mood === 'string' ? opts.mood
    : (opts.mood?.mood ?? null);
  const userId = opts.userId ?? idOf(opts.user) ?? opts.authorId ?? null;
  const guildId = opts.guildId ?? idOf(opts.guild) ?? null;
  const channelId = opts.channelId ?? idOf(opts.channel) ?? null;
  const approvedSlang = Array.isArray(opts.approvedSlang) ? opts.approvedSlang
    : (Array.isArray(opts.slang) ? opts.slang : []);
  const recentLines = opts.recentLines ?? opts.recentMessages ?? [];
  const supportOnly = Boolean(opts.supportOnly)
    || ['venting', 'sad', 'serious'].includes(opts.sentiment?.mood);
  return {
    state: opts.state ?? null,
    bot: rec, rec, botId: rec?.id ?? null, label: rec?.label ?? null,
    personality: profile, profile,
    drift: profile?.drift ?? opts.drift ?? {},
    mood: moodName, moodEntry: typeof opts.mood === 'object' ? opts.mood : null,
    opinion: opts.opinion && typeof opts.opinion === 'object'
      ? {
        ...opts.opinion,
        stance: opts.opinion.stance
          ?? (opts.opinion.score > 0.15 ? 'for'
            : opts.opinion.score < -0.15 ? 'against' : 'neutral')
      }
      : opts.opinion ?? null,
    opinionScore: opts.opinion?.score ?? opts.opinionScore ?? null,
    topic: opts.topic ?? null,
    text: opts.text ?? '', messageText: opts.text ?? '',
    speaker: opts.speaker ?? nameOf(opts.user) ?? 'someone',
    speakerName: opts.speaker ?? nameOf(opts.user) ?? 'someone',
    userId: userId ? String(userId) : null,
    authorId: userId ? String(userId) : null,
    userName: opts.speaker ?? nameOf(opts.user),
    guildId: guildId ? String(guildId) : null,
    channelId: channelId ? String(channelId) : null,
    context: opts.contextSummary ?? '',
    contextSummary: opts.contextSummary ?? '',
    recentLines, recentMessages: recentLines,
    dialogue: opts.dialogue ?? null,
    dialogueState: opts.dialogue ?? null,
    person: opts.person ?? null,
    personSnippet: opts.personSnippet ?? null,
    callback: opts.callback ?? null,
    familiarity: opts.familiarity ?? null,
    tone: opts.tone ?? null,
    vibe: opts.vibe ?? 'normal',
    sentiment: opts.sentiment ?? null,
    others: opts.others ?? [], otherBots: opts.others ?? [],
    // Addressed bot names, so perception can strip them: "hey zo"
    // is a greeting to zo, never a take on the topic "hey".
    names: [rec?.label, ...(opts.others ?? []),
      ...(Array.isArray(opts.names) ? opts.names : [])].filter(Boolean),
    botNames: [rec?.label, ...(opts.others ?? [])].filter(Boolean),
    perception: opts.perception ?? null,
    fromBot: Boolean(opts.speaker) && (opts.others ?? []).includes(opts.speaker),
    ownerTrends: opts.ownerTrends ?? [], trends: opts.ownerTrends ?? [],
    approvedSlang, slang: approvedSlang,
    loreSummary: opts.loreSummary ?? '',
    channelMemorySummary: opts.channelMemorySummary ?? '',
    goal: opts.goal ?? null,
    battery: opts.battery ?? null,
    role: opts.role ?? null,
    debate: opts.debate ?? null,
    stance: opts.stance ?? null,
    supportOnly, serious: supportOnly,
    full: Boolean(opts.full || opts.isDM),
    isDM: Boolean(opts.isDM),
    now: opts.now ?? Date.now(), at: opts.now ?? Date.now()
  };
}

// The slang floor, kept only for when the engine returns nothing:
// a contextual line from this bot's own voice so chat/voice/convo
// never go silent. Venting/sad get support, never a roast.
function slangFloor(rec, opts, rich) {
  const voice = voiceFor(rec);
  let out;
  if (opts.sentiment?.mood === 'venting') out = voice.line('venting');
  else if (opts.sentiment?.mood === 'sad') out = voice.line('reactSad');
  else if (opts.sentiment?.mood === 'hyped' && Math.random() < 0.5) out = voice.line('hype');
  else {
    out = voice.reply(opts.text || 'hello', {
      speaker: opts.speaker, fromBot: rich.fromBot,
      vibe: rich.vibe, ownerTrends: rich.ownerTrends
    });
  }
  // Opinion/callback prefixes only in a real exchange about that
  // topic — never injected into a greeting or one-word message.
  const inputWords = String(opts.text ?? '').split(/\s+/)
    .filter(Boolean).length;
  const topicMentioned = rich.topic
    && String(opts.text ?? '').toLowerCase()
      .includes(String(rich.topic).toLowerCase());
  if (rich.opinion && topicMentioned && inputWords >= 4
    && Math.abs(rich.opinion.score) >= 0.55
    && Math.random() < 0.5) {
    out = `${rich.topic} is ${rich.opinion.label}, ${stripDelimiter(out)}`;
  }
  if (rich.callback && inputWords >= 4 && Math.random() < 0.35) {
    const cb = voice.line('callback', { topic: rich.callback.value, topicChance: 1 });
    out = `${stripDelimiter(cb)}, ${stripDelimiter(out)}`;
  }
  if (rich.mood === 'tired' && inputWords >= 3 && Math.random() < 0.3) {
    out += ' (im half asleep rn)';
  }
  const category = opts.sentiment?.mood === 'venting' ? 'venting'
    : opts.sentiment?.mood === 'sad' ? 'reactSad' : 'statement';
  const parts = splitDelimiterParts(out);
  return {
    text: parts.join(' '), parts, category, style: 'slang-floor',
    archetype: rich.profile?.archetype ?? null
  };
}


// Style + tidy each part separately so part boundaries survive and
// the single-string text is always the clean space-join (never
// |||). Lowercase default, no trailing period on short replies
// (dry/deadpan excepted), emoji off. DMs/full replies keep length
// but still lose the delimiter.
function styledParts(picked, rich) {
  const rawParts = Array.isArray(picked.parts) && picked.parts.length
    ? picked.parts.flatMap((part) => splitDelimiterParts(part))
    : splitDelimiterParts(picked.text);
  const parts = rawParts.map((part) => {
    if (rich.full) return stripDelimiter(part);
    return tidyShortReply(styleLine(part, rich.profile, {
      category: picked.category ?? 'statement',
      catchphrase: false, emoji: false
    }), rich.profile, { category: picked.category ?? 'statement' });
  }).filter(Boolean);
  return parts.length ? parts : ['real'];
}

// Local brain = the engine. Perceive + dialogue-update first (unless
// chat already perceived this message), then generateReply ranked
// against personality/drift/mood/opinion/topic/context/person/
// callback/vibe/trends/approved slang. Returns { text, meta }.
export function localThinkWithMeta(rec, opts = {}) {
  const rich = engineOpts(rec, opts);
  const state = opts.state ?? ephemeralEngineState;
  rich.state = state;
  // Engine kill switch (panel Systems / !systems engine off): fall
  // back to the plain slang voice, no perception/dialogue writes.
  if (state?.systems?.engine === false) {
    const picked = slangFloor(rec, opts, rich);
    const parts = styledParts(picked, rich);
    return {
      text: parts.join(' '),
      meta: {
        source: 'slang-floor', category: picked.category ?? null,
        style: picked.style ?? null, parts,
        archetype: picked.archetype ?? rich.profile?.archetype ?? null,
        confidence: null, dialogue: rich.dialogue ?? null,
        perception: null
      }
    };
  }
  callEngine(ensureEngineState, { state, rec, opts: rich });

  let dialogue = rich.dialogue;
  // Perceive once (chat may hand over its perception), resolve
  // references against dialogue/context, then generate. Dialogue
  // state itself is updated by generateReply — or already was by
  // chat's plan, in which case updateDialogue:false avoids a
  // double-counted turn.
  // Always re-perceive with bot names in hand: a caller perception
  // may carry topic "hey" for "hey zo" and must not survive.
  let perception = rich.text
    ? callEngine(perceiveMessage,
      { state, rec, text: rich.text, opts: rich })
    : (opts.perception ?? rich.perception ?? null);
  if (perception && typeof perception === 'object') {
    const resolved = callEngine(resolveReferences, {
      state, rec, text: rich.text,
      opts: {
        ...rich, perception,
        dialogueOrContext: {
          dialogue, context: rich.recentLines, topic: rich.topic,
          entities: rich.entities ?? []
        }
      }
    });
    if (resolved && typeof resolved === 'object') {
      perception = resolved;
      rich.resolved = resolved;
      rich.references = resolved;
      if (!rich.topic && (resolved.resolvedTopic ?? resolved.topic)) {
        rich.topic = resolved.resolvedTopic ?? resolved.topic;
      }
    }
    rich.perception = perception;
  }
  rich.updateDialogue = !opts.dialogueUpdated;

  const generated = normalizeEngineReply(
    callEngine(generateReply, { state, rec, text: rich.text, opts: rich }));
  const picked = generated ?? slangFloor(rec, opts, rich);

  // Approved server slang, sparse: only in a real exchange, never
  // on support/social lines, never stacked.
  const inputWords = String(rich.text ?? '').split(/\s+/)
    .filter(Boolean).length;
  let pickedOut = picked;
  if (!rich.supportOnly && rich.approvedSlang.length
    && inputWords >= 5
    && !['greeting', 'thanksReply', 'signoff', 'smalltalk', 'howAreYou']
      .includes(picked.category)) {
    const chance = Math.min(0.08, 0.03 + (rich.profile?.slang ?? 0.4) * 0.08);
    const inserted = maybeSlangInsert(stripDelimiter(picked.text),
      { slang: { approved: rich.approvedSlang, candidates: {}, rejected: [] } },
      Math.random, chance);
    if (inserted !== picked.text) {
      pickedOut = { ...picked, text: inserted, parts: [inserted] };
    }
  }
  const parts = styledParts(pickedOut, rich);
  return {
    text: parts.join(' '),
    meta: {
      source: generated ? 'engine' : 'slang-floor',
      category: picked.category ?? null,
      style: picked.style ?? null, parts,
      archetype: picked.archetype ?? rich.profile?.archetype ?? null,
      confidence: picked.confidence ?? null,
      dialogue: picked.raw?.dialogue ?? dialogue,
      perception: picked.raw?.perception ?? rich.perception ?? null
    }
  };
}

export function localThink(rec, opts = {}) {
  return localThinkWithMeta(rec, opts).text;
}

// System prompt for the OPTIONAL free-AI path (AI_MODE=free only).
// Built for human texting: personality, context, people snippets,
// mood/opinions, channel vibe, approved slang, dialogue/lore
// summary. Voice rules are explicit: short, lowercase, slang
// sparse, mirror their length; the ||| delimiter is optional and
// rare, and is always split before anything is sent.
export function buildSystemPrompt(rec, opts = {}) {
  const rich = engineOpts(rec, opts);
  const profile = rich.profile;
  const dialogueSummary = typeof rich.dialogue === 'string' ? rich.dialogue
    : (rich.dialogue?.summary ?? null);
  const lines = [
    persona,
    '',
    `You are ${rec.label}, one bot in a crew. Trait: ${traitFor(rec.label)}.`,
    personalityPrompt(profile),
    rich.mood ? `Your current mood: ${rich.mood}. Let it colour your energy.` : null,
    (opts.opinions ?? []).length
      ? `Your consistent takes: ${opts.opinions.map((o) => `${o.topic} = ${o.label}`).join('; ')}. Stay consistent.`
      : null,
    rich.others.length ? `Other bots here: ${rich.others.join(', ')}. Bicker/back them by name when it fits.` : null,
    rich.personSnippet ? `About the person talking: ${rich.personSnippet}. Use it sparingly, never list it.` : null,
    rich.familiarity
      ? `Familiarity: ${rich.familiarity.level ?? 'stranger'}${rich.familiarity.absentDays >= 3 ? `, back after ${rich.familiarity.absentDays} days` : ''}. Talk to them like that, do not announce it.`
      : null,
    rich.sentiment ? `Their mood reads ${rich.sentiment.mood}. ${rich.supportOnly ? 'Supportive only, zero roasting.' : 'Match their energy.'}` : null,
    `Channel vibe: ${rich.vibe}. ${rich.vibe === 'chill' ? 'Keep it low-key, light teasing only.' : rich.vibe === 'chaotic' ? 'Brutal roast energy when roasting/clapping back, within your personality: genuinely disrespectful about what people say/do, never slurs or protected traits.' : 'Mean group-chat energy when roasting/clapping back, within your personality: sharp and disrespectful, never slurs or protected traits.'}`,
    `${trendsSummary(rich.ownerTrends)} Only mention a trend or niche if they brought it up first.`,
    rich.approvedSlang.length
      ? `Approved server slang (use at most one, most replies none): ${rich.approvedSlang.slice(0, 12).join(', ')}.`
      : null,
    rich.loreSummary ? `Channel lore: ${stripDelimiter(rich.loreSummary)}` : null,
    rich.channelMemorySummary ? `Channel memory: ${stripDelimiter(rich.channelMemorySummary)}` : null,
    dialogueSummary ? `Dialogue so far: ${stripDelimiter(dialogueSummary)}` : null,
    rich.contextSummary ? `Recent chat:\n${stripDelimiter(rich.contextSummary)}` : null,
    'Reply like a person texting in a group chat: usually 1-6 words, lowercase, no period at the end, fragments fine. Match their length and energy: a greeting gets a greeting back ("yo", "whats good"), a name on its own gets "yeah?", a one-word message gets a short reaction. Never write more than they did by much.',
    'Slang is sparse: most replies have none, never more than one slang word, never stack it. Trying hard is embarrassing. Never use dead slang: rizz, mid, slay, bet, no cap, based, bruh, sheesh, bussin, cheugy, demure, periodt, its giving. Current slang (cooked, twin, unc, chopped, tuff, glazing, clanker) only rarely, only if it fits.',
    'Answer questions first, short. Do not answer a question with a question. Do not bring up topics, trends or niches they did not mention. No formulaic takes ("holds up", "is solid", "situation right now", "discourse", "arc"). Dry, a little mean when roasting, never corny or hype, emoji almost never.',
    'One message normally. Rarely, two short messages separated by ||| — the delimiter is optional, and never appears inside a single message.',
    'No lists, no markdown, no essays, no motivational posters, no assistant voice. Never say you are an AI model.'
  ];
  return lines.filter(Boolean).join('\n');
}

// think() keeps its string contract for voice/convo callers;
// thinkWithMeta also returns engine metadata for outcome learning.
// No external AI unless AI_MODE=free configured a provider stack.
export async function thinkWithMeta(rec, opts = {}) {
  const { speaker, text, contextId = 'default' } = opts;
  const userId = opts.userId ?? idOf(opts.user) ?? opts.authorId ?? null;
  const finish = (out, meta) => {
    const clean = stripDelimiter(out);
    remember(rec, contextId, 'user', `${speaker}: ${text}`, userId);
    remember(rec, contextId, 'assistant', clean);
    return { text: clean, meta };
  };

  if (!config.llm) {
    const { text: out, meta } = localThinkWithMeta(rec, opts);
    return finish(out, meta);
  }

  const sys = buildSystemPrompt(rec, opts);
  const past = history(rec, contextId).map(({ role, content }) => ({ role, content }));

  // Rotate across the free stack; null = all exhausted/down, and
  // the local engine covers seamlessly.
  const hit = await freeStack().tryChat([
    { role: 'system', content: sys },
    ...past,
    { role: 'user', content: `${speaker}: ${text}` }
  ]).catch(() => null);
  const rawOut = hit?.text
    .replace(/\*\*|__|\`/g, '').replace(/^\s*[-*]\s*/gm, '').trim();
  if (rawOut) {
    // Split the optional ||| delimiter into parts immediately; the
    // returned text is the clean join, parts ride in meta.
    const rich = engineOpts(rec, opts);
    let parts = splitDelimiterParts(rawOut);
    // Style enforcement only when the caller supplied a personality
    // (chat does): direct legacy callers keep verbatim AI text.
    // Never cut DM/full replies, mentions, urls, or code.
    const safe = opts.personality && !rich.full && rawOut.length < 280
      && !/<[@#]|https?:|`/.test(rawOut);
    if (safe) {
      parts = parts.map((part) => tidyShortReply(
        styleLine(part, rich.profile, {
          category: rich.supportOnly ? 'venting' : 'statement',
          catchphrase: false, emoji: false
        }), rich.profile, {}));
    }
    if (parts.length) {
      return finish(parts.join(' '), {
        source: 'free-ai', category: null, style: null, parts,
        archetype: rich.profile?.archetype ?? null
      });
    }
  }
  logFallback('free stack exhausted or down');
  const local = localThinkWithMeta(rec, opts);
  return finish(local.text, local.meta);
}

export async function think(rec, opts = {}) {
  return (await thinkWithMeta(rec, opts)).text;
}

// --- mother-driven wake routing (pure) --------------------------------
// Live failure this fixes: army bots whose app lacks the Message
// Content intent (rec.limited) receive guild messages with EMPTY
// content. If such a handler ran first it cached a shared
// "ignore/no-trigger" plan by message id, poisoning the full/mother
// handler — "hey zo" / "pall hi" never replied even though commands,
// presence and renames worked. The mother client HAS MessageContent,
// so she drives guild human messages; army handlers defer or stand
// down. This pure decision is the one routing table both paths use
// (chat.js supplies the facts + the exactly-once claim), kept here
// so tests can simulate limited-army + mother without importing
// chat.js (voice native deps).
//
// Facts: source 'mother'|'army', isDM, authorBot, content (as THIS
// handler sees it — empty for a limited army bot), limited (this
// handler's bot has no Message Content), mentionedSelf (this bot is
// @mentioned; Discord then supplies content even when limited),
// replyToArmyBot (message replies to an army bot), isOwner, prefix,
// claimedBy (source that already claimed treatment, or null).
// Returns { drive, action, reason } with action one of
// 'drive' | 'defer' | 'stand-down' | 'ignore'.
export function motherDriveDecision({
  source = 'army', isDM = false, authorBot = false, content = '',
  limited = false, mentionedSelf = false, replyToArmyBot = false,
  isOwner = false, prefix = '!', claimedBy = null
} = {}) {
  const text = typeof content === 'string' ? content : '';
  const commandLike = Boolean(prefix) && text.startsWith(prefix);
  // Bot-authored messages stay army-only (bot-chain logic dedupes
  // itself); mother driving them too would double the chain.
  if (authorBot) {
    return { drive: false, action: 'ignore', reason: 'bot-author' };
  }
  // DMs belong to the army bot that received them; mother must not
  // intercept another bot's DM conversation.
  if (isDM) {
    return source === 'mother'
      ? { drive: false, action: 'ignore', reason: 'dm-army-only' }
      : { drive: true, action: 'drive', reason: 'dm' };
  }
  // Prefix messages are command-shaped: index routes owner commands
  // on mother, so mother never chat-drives them and army handlers
  // skip the owner's. A non-owner prefix message still goes through
  // the army plan (plan ignores it as 'command', except !forgetme).
  if (commandLike && source === 'mother') {
    return { drive: false, action: 'ignore', reason: 'command' };
  }
  if (commandLike && isOwner) {
    return { drive: false, action: 'ignore', reason: 'owner-command' };
  }
  // Exactly once: whoever claimed treatment first drives; every
  // other handler (mother or army, same source included) stands down.
  if (claimedBy) {
    return { drive: false, action: 'stand-down', reason: 'already-claimed' };
  }
  // A limited army handler — or any army handler staring at empty
  // content — must not plan/claim: its view is missing the words
  // that carry the wake name. Defer to mother, who sees content.
  // Mentions and replies-to-a-bot carry content even when limited,
  // so those handlers may drive (and win the claim) themselves.
  if (source === 'army' && !mentionedSelf && !replyToArmyBot
    && (limited || !text.trim())) {
    return {
      drive: false, action: 'defer',
      reason: limited ? 'limited-no-message-content' : 'empty-content'
    };
  }
  return {
    drive: true, action: 'drive',
    reason: source === 'mother' ? 'mother-guild' : 'army-guild'
  };
}

export function maySpeak(rec, minMs = 6000) {
  const now = Date.now();
  if (now - (lastSpoke.get(rec.id) ?? 0) < minMs) return false;
  lastSpoke.set(rec.id, now);
  pruneMap(lastSpoke, { maxAgeMs: 60 * 60_000, maxSize: 500, now });
  return true;
}
