import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, log } from './core.js';
import { voiceFor } from './lines.js';
import { personalityFor, personalityPrompt, styleLine } from './personality.js';
import {
  aiDoctorInfo, createFreeStack, describeStack, fileBudgetStore
} from './freestack.js';
import { guildKeys } from './guild-keys.js';
import {
  forgetMemoryLongUser, markEpisodicCallback, memoryCallbackDecision,
  memoryLongSnippet
} from './memory-long.js';
import { processTurn } from './intelligence.js';
import { trendsSummary } from './trends.js';
import { pruneMap, traitFor } from './util.js';
import { containsSlur, hasBrokenGrammar, sanitizeBotOutput } from './safety.js';
import {
  EMBEDDED_VERSES, detectReligion, religionReply, religionReplySync
} from './religion.js';
import {
  bumpUserStat, crashoutLines, heatedLine, recordBait,
  userControlsFor
} from './ragebait.js';
import {
  forgetReceipts, receiptCallback, recordReceipt
} from './receipts.js';
import { logEvent } from './logging.js';
import {
  buildContextPackage, pickBestCandidate, rankReplyCandidates,
  renderContextPackage
} from './context-package.js';
import { maybeSlangInsert } from './advanced.js';
import {
  ensureEngineState, forgetEngineUser, generateReply, updateDialogueState,
  perceiveMessage, resolveReferences, splitDelimiterParts,
  stripDelimiter, tidyShortReply
} from './engine.js';
import { humanReply } from './human-engine.js';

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
  const wipeState = state ?? ephemeralEngineState;
  callEngine(forgetEngineUser, {
    state: wipeState,
    opts: { state: wipeState, userId: id, guildId, allGuilds, now: Date.now() }
  });
  // Longer memory (takes/bits/jokes) wipes with everything else —
  // forget-me means everywhere, no separate wiring needed.
  try {
    forgetMemoryLongUser(wipeState, { guildId, userId: id, allGuilds });
    forgetReceipts(wipeState, { guildId, userId: id });
  } catch { /* never block a forget-me on one store */ }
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

// --- per-server free AI keys (v3.7) -----------------------------------
// Stack selection for a turn, in order:
//   guild has its OWN key (guild-keys.js) -> that guild's stack,
//     its own quota + budget file (ai-budget-guild-<id>.json);
//     exhausted/bad own key falls back LOCAL, never to the
//     owner's key.
//   no guild key + DM (no guildId) -> global stack (owner's key).
//   no guild key + guild turn -> global stack ONLY when the owner
//     opted in with systems.shareAiKey === true (dashboard toggle,
//     default OFF); otherwise local only, so other servers cannot
//     drain the owner's free quota.
//   AI_MODE=off (or any unrecognized explicit mode) is a hard off
//     for every stack, guild keys included. AI_MODE unset/auto/
//     free lets a guild key work even with no global key at all.
// systems.freeAi === false stays the master kill in thinkWithMeta
// (aiRouteDecision), above this selection.
// Returns { stack|null, source: 'guild'|'global'|'local', reason,
// guildId }. Injectable (keys/fetchImpl/budgetDir/globalStack/
// hasGlobal/hardOff) so selection + budget isolation are testable
// without env or Discord.
const guildStacks = new Map(); // guildId -> { fingerprint, stack }
export function resetGuildStackCache() { guildStacks.clear(); }

// Tiny non-crypto fingerprint so a rotated key rebuilds the stack
// (new key, same budget file) without keeping the key itself in
// the cache map. In-memory only, never logged.
const fingerprintOf = (providers) => providers.map((p) => {
  let h = 5381;
  const s = `${p.id}:${p.key}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `${p.id}.${h.toString(36)}.${p.key.length}`;
}).join('|');

function guildStackFor(guildId, providers, { fetchImpl, budgetDir }) {
  const fingerprint = fingerprintOf(providers);
  const cached = guildStacks.get(guildId);
  if (cached?.fingerprint === fingerprint) return cached.stack;
  const safeId = String(guildId).replace(/[^A-Za-z0-9_-]/g, '_');
  const stack = createFreeStack({
    providers,
    ...(fetchImpl ? { fetchImpl } : {}),
    store: fileBudgetStore(budgetDir, `ai-budget-guild-${safeId}.json`),
    timeoutMs: LLM_TIMEOUT_MS,
    onEvent: (e) => logFallback(
      `guild ${guildId} ${e.provider}/${e.model} ${e.type}`
      + `${e.status ? ` ${e.status}` : ''}`)
  });
  guildStacks.set(guildId, { fingerprint, stack });
  return stack;
}

export function resolveStackForGuild(guildId, {
  state = null,
  keys = guildKeys,
  fetchImpl = null,
  budgetDir = config.dataDir,
  globalStack = null,
  hasGlobal = Boolean(config.llm),
  hardOff = null,
  env = process.env
} = {}) {
  const gid = guildId == null || guildId === '' ? null : String(guildId);
  const rawMode = String(env?.AI_MODE ?? '').trim().toLowerCase();
  const off = hardOff ?? !['', 'auto', 'free'].includes(rawMode);
  if (off) {
    return { stack: null, source: 'local', reason: 'ai-mode-off', guildId: gid };
  }
  if (gid) {
    let providers = [];
    try { providers = keys.providersFor(gid, env) ?? []; } catch { providers = []; }
    if (providers.length) {
      return {
        stack: guildStackFor(gid, providers, { fetchImpl, budgetDir }),
        source: 'guild', reason: 'guild-key', guildId: gid
      };
    }
    if (state?.systems?.shareAiKey !== true) {
      return {
        stack: null, source: 'local',
        reason: 'no-guild-key-share-off', guildId: gid
      };
    }
    if (!hasGlobal) {
      return {
        stack: null, source: 'local',
        reason: 'no-global-key', guildId: gid
      };
    }
    return {
      stack: globalStack ?? freeStack(), source: 'global',
      reason: 'shared-global-key', guildId: gid
    };
  }
  // DM / no guild context: owner's global stack, share toggle
  // does not apply (there is no other server to protect).
  if (!hasGlobal) {
    return {
      stack: null, source: 'local', reason: 'no-global-key', guildId: null
    };
  }
  return {
    stack: globalStack ?? freeStack(), source: 'global',
    reason: 'dm-global-key', guildId: null
  };
}

// !aikey test / dashboard: one tiny call on THIS guild's own key
// (never the global stack — the point is proving their key works).
// -> { ok, provider?, model?, reply?, status? } | { ok:false, error }
export async function testGuildAi(guildId, state = null, opts = {}) {
  if (state?.systems?.freeAi === false) {
    return { ok: false, error: 'free ai toggled off in dashboard' };
  }
  const resolved = resolveStackForGuild(guildId, { state, ...opts });
  if (resolved.source !== 'guild' || !resolved.stack) {
    return {
      ok: false,
      error: resolved.reason === 'ai-mode-off'
        ? 'AI_MODE=off on the host — hard off, guild keys unused'
        : 'no key saved for this server yet'
    };
  }
  const { hit, errors } = await resolved.stack.tryChatDetailed([
    { role: 'system', content: 'Reply with exactly: ok' },
    { role: 'user', content: 'ping' }
  ], { temperature: 0, maxTokens: 5 })
    .catch((e) => ({ hit: null, errors: [{ type: 'network', message: e.message }] }));
  // Provider error text must never carry the guild's key back out.
  const scrub = (s) => {
    let out = String(s ?? '');
    try {
      const own = (opts.keys ?? guildKeys).get(guildId) ?? {};
      for (const k of [own.groq, own.gemini]) {
        if (k) out = out.split(k).join('«key»');
      }
    } catch { /* scrub is best-effort */ }
    return out;
  };
  if (!hit) {
    const detail = errors.length
      ? errors.map((e) => `${e.provider}/${e.model} -> `
        + `${e.status ?? e.type}${e.message ? `: ${scrub(e.message)}` : ''}`)
        .join(' | ')
      : 'no provider had budget left today (all spent/parked)';
    return {
      ok: false,
      error: `guild free ai test failed: ${detail} — local engine covering`,
      data: { errors, status: resolved.stack.status() }
    };
  }
  return {
    ok: true, provider: hit.provider, model: hit.model,
    reply: String(hit.text).trim().slice(0, 80),
    status: resolved.stack.status()
  };
}

// !doctor diagnosis: exactly what's missing (mode off / no key /
// budget spent) as plain strings, never a key value. Coordinator
// wires `.lines` into the doctor output.
export const aiDoctor = (state = null) => {
  const info = aiDoctorInfo({
    env: process.env,
    status: config.llm ? freeStack().status() : null
  });
  if (state?.systems?.freeAi === false && info.mode === 'free') {
    return {
      ...info, ok: false,
      lines: ['free ai configured but toggled OFF in dashboard/config — local engine only, zero ai calls',
        ...info.lines]
    };
  }
  // Per-server keys: counts + share state only, never a key value.
  try {
    const rows = guildKeys.allStatus();
    const share = state?.systems?.shareAiKey === true;
    if (rows.length || share) {
      const groq = rows.filter((r) => r.groq).length;
      const gemini = rows.filter((r) => r.gemini).length;
      return {
        ...info,
        lines: [...info.lines,
          `per-server keys: ${rows.length} server(s) with own key `
          + `(groq ${groq}, gemini ${gemini}) · share my key with `
          + `other servers: ${share ? 'ON' : 'off'}`
          + (share ? '' : ' — servers without a key stay local')]
      };
    }
  } catch { /* doctor never dies on the guild-key store */ }
  return info;
};

// Dashboard "test" button: one tiny free-stack call, honest result,
// never a key. Counts against the daily budget like any call.
export async function testFreeAi(state = null) {
  if (!config.llm) {
    return { ok: false, error: 'no free key configured — add GROQ_API_KEY in Railway Variables' };
  }
  if (state?.systems?.freeAi === false) {
    return { ok: false, error: 'free ai toggled off in dashboard' };
  }
  const { hit, errors } = await freeStack().tryChatDetailed([
    { role: 'system', content: 'Reply with exactly: ok' },
    { role: 'user', content: 'ping' }
  ], { temperature: 0, maxTokens: 5 })
    .catch((e) => ({ hit: null, errors: [{ type: 'network', message: e.message }] }));
  if (!hit) {
    // Actual per-provider status, never a generic shrug: 401 =
    // bad key, 404 = bad model id, 429 = daily budget spent.
    const detail = errors.length
      ? errors.map((e) => `${e.provider}/${e.model} -> `
        + `${e.status ?? e.type}${e.message ? `: ${e.message}` : ''}`)
        .join(' | ')
      : 'no provider had budget left today (all spent/parked)';
    return {
      ok: false,
      error: `free ai test failed: ${detail} — local engine covering`,
      data: { errors, status: freeStack().status() }
    };
  }
  return {
    ok: true, provider: hit.provider, model: hit.model,
    reply: String(hit.text).trim().slice(0, 80),
    status: freeStack().status()
  };
}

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
  let profile = opts.personality?.archetypeId
    ? opts.personality
    : opts.personality && typeof opts.personality === 'object'
      ? personalityFor({ ...rec, personality: opts.personality })
      : personalityFor(rec);
  // Dashboard user controls: favorite softens every bot toward
  // this person, target sharpens them (favorite wins if both).
  // Clone so the stored/cached profile is never mutated. The
  // nickname replaces the speaker name the brain inserts.
  const controlsUserId = opts.userId ?? idOf(opts.user)
    ?? opts.authorId ?? null;
  const userControls = opts.state && controlsUserId
    ? userControlsFor(opts.state, controlsUserId) : null;
  if (userControls?.favorite) {
    profile = {
      ...profile,
      mean: Math.min(Number(profile.mean) || 0, 0.15), warmth: 'warm'
    };
  } else if (userControls?.target) {
    profile = {
      ...profile,
      mean: Math.max(Number(profile.mean) || 0, 0.75), warmth: 'cold'
    };
  }
  const speakerName = userControls?.nickname
    ?? opts.speaker ?? nameOf(opts.user) ?? 'someone';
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
    speaker: speakerName,
    speakerName,
    userControls,
    userId: userId ? String(userId) : null,
    authorId: userId ? String(userId) : null,
    userName: speakerName,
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
    memoryCallbackLine: opts.memoryCallbackLine ?? null,
    aiKind: opts.aiKind ?? null,
    opponentPoint: opts.opponentPoint ?? null,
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
    // Human-engine lines are already voiced; restyling adds the
    // random tails ("..., anyway") that made replies sound fake.
    if (rich.full || picked.source === 'human-engine') {
      return stripDelimiter(part);
    }
    return tidyShortReply(styleLine(part, rich.profile, {
      category: picked.category ?? 'statement',
      catchphrase: false, emoji: false
    }), rich.profile, { category: picked.category ?? 'statement' });
  }).filter(Boolean);
  const safe = parts.map((part) => sanitizeBotOutput(part)).filter(Boolean);
  return safe.length ? safe : ['real'];
}

// --- free-AI turn shaping ---------------------------------------------
// Only ever consulted when AI_MODE=free configured a stack; with AI
// off these never run and zero fetch calls happen (tested). Three
// kinds, because one prompt shape fits none of them: factual wants
// a correct short answer, debate wants a rebuttal of their last
// point, chat wants 1-6 words.
const OPINION_QUESTION = /\b(what do (u|you) think|ur (take|opinion|thoughts)|your (take|opinion|thoughts)|thoughts on|should i|would you rather|best|worst|favou?rite|rate (it|this|that)|do you like|you like|who wins|which is better|better)\b/i;
const SMALLTALK_QUESTION = /\b(how are (u|you)|how (was|is) (ur|your) day|hows it going|how'?s it going|whats up|what's up|what is up|where are (u|you)|why are (u|you)|who are (u|you)|what (is|are) (that|this|it))\b/i;
const FACTUAL_PATTERNS = [
  /\b(who|when) (invented|wrote|won|founded|discovered|created|painted|built|died|born)\b/i,
  /\bcapital of\b/i,
  /\bhow (many|much|old|tall|far|long|big|fast|hot|cold)\b/i,
  /\bwhat (year|date|time|day) (is|was|did|does)\b/i,
  /\b(what|who|where|when) (is|are|was|were)\b/i,
  /\bwhy (is|are|was|were|does|do|did)\b/i,
  /\bhow (does|do|did|is|are|was|were)\b/i,
  /\b(define|definition of|translate|spell|convert)\b/i,
  /\bwhat does .{1,40} mean\b/i,
  /^\s*\d+\s*[-+*/x]\s*\d+/
];
const DISAGREE_MARKER = /\b(ur wrong|youre wrong|you're wrong|nah|cap|disagree|actually no|thats not|that's not|prove it|fight me|no way|wrong)\b/i;

export function classifyAiTurn(opts = {}) {
  if (['factual', 'debate', 'chat'].includes(opts.aiKind)) return opts.aiKind;
  const text = String(opts.text ?? '').trim();
  if (opts.debate || opts.stance === 'debate') return 'debate';
  if ((opts.opinion || opts.opponentPoint) && DISAGREE_MARKER.test(text)) {
    return 'debate';
  }
  if (!text || OPINION_QUESTION.test(text) || SMALLTALK_QUESTION.test(text)) {
    return 'chat';
  }
  if (opts.perception?.category === 'factQuestion') return 'factual';
  if (FACTUAL_PATTERNS.some((re) => re.test(text))) return 'factual';
  return 'chat';
}

// --- free-AI routing (v3.5.1, directed-primary) -----------------------
// Free AI is the PRIMARY conversational brain for DIRECTED chat —
// someone actually talking to this bot (named/mentioned/replied to/
// continuing a thread/DM): casual, banter, follow-ups, clarification,
// unknown concepts, role requests, questions. Local is the fallback
// when there is no key, the budget/rate limit is spent, the stack
// 429s, or the reply is rejected — plus greetings/insults (and
// venting/identity/appearance), which stay instant-local even when
// directed: faster, more personality, zero budget. AMBIENT chat
// (directed false) stays local for casual turns; the pre-existing
// factual/debate/complex-question AI routes are unchanged.
// Dashboard toggles: systems.freeAi === false is the master kill
// (zero AI routes); systems.aiChat === false turns off AI *chat*
// (directed casual/banter/complex/long) while factual/debate AI
// still runs. AI_MODE=off never builds a stack (config.llm null),
// so thinkWithMeta makes zero calls regardless of this decision.
// Pure + exported so routing is unit-testable without a key; the
// per-user/channel rate limit and the live budget status are
// enforced in thinkWithMeta (budgetStatus may be passed in here).
const INSTANT_LOCAL_INTENTS = new Set([
  'greeting', 'insult', 'insultReply', 'farewell', 'signoff',
  'thanksReply', 'identity', 'identityQuestion', 'appearance',
  'rhetorical', 'venting', 'support', 'distress'
]);
const LOCAL_INTENTS = new Set([...INSTANT_LOCAL_INTENTS, 'smalltalk']);
const SARCASM_MARKER = /(yeah right|sureee+|great,? another|just what i needed|wow,? thanks|\/s\b|🙄|oh great|fantastic,? another)/i;
const COMPLEX_QUESTION = /\b(explain|compare|difference between|pros and cons|how come|what happens if|is it worth|should i|recommend|help me (decide|choose|understand)|walk me through|in detail|why do people|what would happen)\b/i;
const RELIGION_CHALLENGE = /\b(oppress|violent|terror|contradict|prove|why does islam|why do muslims|islam says|quran says|defend|debate|actually|but what about)\b/i;
const GREETING_TEXT = /^((yo+|hey+|hi+|hello|sup|wassup|gm|gn|hola|salam|salaam|asalam|peace|good (morning|night|evening))\b[\s,]*((whats|what'?s|what is)\s+(good|up|poppin|crackin)\b)?|whats (good|up|poppin)|what'?s (good|up))[\s,]*(\w{1,15})?[!.?\s]*$/i;
const INSULT_TEXT = /\b(ur|youre|you'?re|u are|you are) (so )?(trash|dumb|stupid|an idiot|a loser|useless|cooked|chopped|ugly|mid|ass|garbage|a clown)\b|^(shut up|stfu|fuck (u|you|off)|kys|idiot|loser|clown|trash|dumbass)\b/i;
const ROLE_REQUEST = /\b(act as|act like|pretend (to be|ur|youre|you'?re)|roleplay( as)?|be my|you are now|ur now|talk like|answer like|speak like|play the role)\b/i;
const CLARIFICATION_TEXT = /^(wdym|what do (u|you) mean|huh+|wait what|what\?+|come again|say that again|explain that|how so)\b/i;
const FOLLOWUP_TEXT = /^(why|how|and then|then what|what about|so|ok and|yeah and|fr\?|really\?|u sure|you sure|since when|like what)\b/i;

// Is this turn directed at this bot? Canonical flag: opts.directed
// (boolean). Also accepted, so callers can hand over what they
// already computed: opts.directed as a directedScore() result
// ({ directed, score, ... }), opts.context.directed /
// opts.plan.directed / opts.reasoning.directed (boolean or that
// object), and opts.isDM (a DM to the bot is directed by definition).
export function isDirectedTurn(opts = {}) {
  const read = (v) => {
    if (typeof v === 'boolean') return v;
    if (v && typeof v === 'object' && typeof v.directed === 'boolean') {
      return v.directed;
    }
    return null;
  };
  for (const v of [opts.directed,
    opts.context && typeof opts.context === 'object'
      ? opts.context.directed : null,
    opts.plan?.directed, opts.reasoning?.directed,
    opts.contextPackage?.directed]) {
    const got = read(v);
    if (got !== null) return got;
  }
  return opts.isDM === true;
}

const unknownConceptsOf = (opts = {}) => {
  const list = opts.reasoning?.unknownConcepts ?? opts.unknownConcepts ?? [];
  return Array.isArray(list) ? list.filter(Boolean) : [];
};

// Fraction of today's free budget still remaining, from freestack
// status rows ({ used, budget, exhausted }). Null when unknown or
// unlimited (budget 0 = no cap in freestack), so callers never
// reserve against a budget they cannot see.
export const AI_BUDGET_RESERVE_FRACTION = 0.15;
export function aiBudgetFractionRemaining(status) {
  if (!Array.isArray(status) || !status.length) return null;
  let total = 0;
  let remaining = 0;
  for (const row of status) {
    const budget = Number(row?.budget) || 0;
    if (budget <= 0) return null; // an uncapped model = not scarce
    total += budget;
    remaining += row.exhausted
      ? 0 : Math.max(0, budget - (Number(row.used) || 0));
  }
  return total > 0 ? remaining / total : null;
}

// Budget reserve: under the reserve fraction, casual/banter chat
// goes local so the last calls stay for directed questions,
// clarification, unknown concepts, role requests, factual, debate.
function budgetReserveBlocks(opts, reason, question) {
  if (question) return false;
  if (!['directed-casual', 'directed-banter', 'directed-followup',
    'sarcasm-nuance', 'long-discussion'].includes(reason)) return false;
  const fraction = aiBudgetFractionRemaining(
    opts.budgetStatus ?? opts.aiBudgetStatus ?? null);
  if (fraction === null) return false;
  const reserve = Number.isFinite(opts.budgetReserveFraction)
    ? opts.budgetReserveFraction : AI_BUDGET_RESERVE_FRACTION;
  return fraction < reserve;
}

function directedReason(opts, text, intent, question) {
  if (unknownConceptsOf(opts).length) return 'directed-unknown-concept';
  if (ROLE_REQUEST.test(text) || opts.reasoning?.requestedRole
    || opts.reasoning?.roleRequest) return 'directed-role-request';
  if (['clarification', 'clarify'].includes(intent)
    || opts.reasoning?.clarificationNeeded
    || CLARIFICATION_TEXT.test(text)) return 'directed-clarification';
  if (['followup', 'follow-up', 'continue', 'continuation'].includes(intent)
    || FOLLOWUP_TEXT.test(text)) return 'directed-followup';
  if (['banter', 'tease', 'joke', 'compliment', 'complimentReply']
    .includes(intent) || /\b(lol|lmao|lmfao)\b/i.test(text)) {
    return 'directed-banter';
  }
  return question ? 'directed-question' : 'directed-casual';
}

export function aiRouteDecision(opts = {}) {
  const text = String(opts.text ?? '').trim();
  const words = text ? text.split(/\s+/).length : 0;
  const kind = classifyAiTurn(opts);
  const intent = opts.intent ?? opts.perception?.intent
    ?? opts.perception?.category ?? null;
  const recent = (opts.recentLines ?? opts.recentMessages ?? []).length;
  const directed = isDirectedTurn(opts);
  const question = /\?\s*$/.test(text)
    || /^(who|what|when|where|why|how|should|would|could|is|are|do|does|can|explain|compare|tell me|describe)\b/i.test(text)
    || CLARIFICATION_TEXT.test(text)
    || unknownConceptsOf(opts).length > 0;
  const decide = (useAi, k, reason) => ({
    useAi, kind: k, reason, directed, question,
    // Directed AI is primary: a cleaned, validated reply is sent,
    // not ranked against the local candidate (thinkWithMeta).
    primary: Boolean(useAi && directed)
  });
  if (!text) return decide(false, 'chat', 'empty');
  // Master toggle wins over everything, forceAi included.
  if (opts.state?.systems?.freeAi === false) {
    return decide(false, kind, 'free-ai-off');
  }
  if (opts.forceAi) return decide(true, kind, 'forced');
  // Religion: sourced path runs first in thinkWithMeta; a challenge
  // that reaches here gets AI debate WITH citation guardrails.
  try {
    if (detectReligion(text) && RELIGION_CHALLENGE.test(text)) {
      return decide(true, 'debate', 'religion-debate');
    }
  } catch { /* detector is best-effort */ }
  // Greetings/insults (and venting/identity/appearance/farewell)
  // are instant-local even when directed — unless a real factual/
  // debate/complex question rides along, which still gets answered.
  const instantIntent = intent && INSTANT_LOCAL_INTENTS.has(intent);
  const instantText = kind === 'chat' && !COMPLEX_QUESTION.test(text)
    && ((words <= 6 && GREETING_TEXT.test(text))
      || (words <= 8 && INSULT_TEXT.test(text)));
  if ((instantIntent || instantText) && kind === 'chat'
    && !COMPLEX_QUESTION.test(text)) {
    return decide(false, 'chat',
      `local-${instantIntent ? intent : GREETING_TEXT.test(text) && words <= 6 ? 'greeting' : 'insult'}`);
  }
  if (kind === 'factual') return decide(true, kind, 'factual');
  if (kind === 'debate') return decide(true, kind, 'debate');
  // AI-chat toggle: no conversational AI at all (factual/debate
  // above still run; systems.freeAi off kills those too).
  if (opts.state?.systems?.aiChat === false) {
    return decide(false, 'chat', 'ai-chat-off');
  }
  // Directed chat: AI primary for casual/banter/follow-up/
  // clarification/unknown-concept/role-request/question turns.
  if (directed) {
    const reason = directedReason(opts, text, intent, question);
    if (budgetReserveBlocks(opts, reason, question)) {
      return decide(false, 'chat', 'budget-reserve');
    }
    return decide(true, 'chat', reason);
  }
  // Ambient: casual stays local; only the old nuance routes spend.
  if (intent && LOCAL_INTENTS.has(intent)) {
    return decide(false, 'chat', `local-${intent}`);
  }
  if (SARCASM_MARKER.test(text)) {
    if (budgetReserveBlocks(opts, 'sarcasm-nuance', question)) {
      return decide(false, 'chat', 'budget-reserve');
    }
    return decide(true, 'chat', 'sarcasm-nuance');
  }
  if (question && (COMPLEX_QUESTION.test(text) || words >= 14)) {
    return decide(true, 'chat', 'complex-question');
  }
  if (words >= 28 || (recent >= 6 && words >= 12)) {
    if (budgetReserveBlocks(opts, 'long-discussion', question)) {
      return decide(false, 'chat', 'budget-reserve');
    }
    return decide(true, 'chat', 'long-discussion');
  }
  if (question && /\b(because|but|however|although|instead|rather)\b/i.test(text)
    && words >= 10) {
    return decide(true, 'chat', 'nuanced-question');
  }
  return decide(false, 'chat', 'casual-local');
}

// --- AI chat rate limits (in-memory) ----------------------------------
// One person (or one busy channel) must not burn the day's free
// budget now that directed chat is AI-primary. Sliding hour window;
// exceeded -> local engine, never silence. Fields are mutable so
// tests/dashboard wiring can retune without a code change; a single
// call may also pass opts.aiRateLimits to thinkWithMeta.
export const AI_CHAT_RATE_LIMITS = {
  userPerHour: 20, channelPerHour: 60, windowMs: 60 * 60_000
};
const aiChatHits = { user: new Map(), channel: new Map() };
export function resetAiChatRateLimits() {
  aiChatHits.user.clear();
  aiChatHits.channel.clear();
}
function pruneHits(map, now, windowMs) {
  for (const [k, hits] of map) {
    const kept = hits.filter((at) => now - at < windowMs);
    if (kept.length) map.set(k, kept);
    else map.delete(k);
  }
  while (map.size > 1000) map.delete(map.keys().next().value);
}
// { allowed, reason, userCount, channelCount } — consume:true records
// this attempt (attempts count, same as the freestack budget: a 429
// still spent a request). Missing user/channel ids skip that limit.
export function aiChatRateLimitDecision({
  userId = null, channelId = null, now = Date.now(),
  consume = false, limits = null
} = {}) {
  const lim = { ...AI_CHAT_RATE_LIMITS, ...(limits ?? {}) };
  pruneHits(aiChatHits.user, now, lim.windowMs);
  pruneHits(aiChatHits.channel, now, lim.windowMs);
  const userKey = userId ? String(userId) : null;
  const channelKey = channelId ? String(channelId) : null;
  const userCount = userKey ? (aiChatHits.user.get(userKey)?.length ?? 0) : 0;
  const channelCount = channelKey
    ? (aiChatHits.channel.get(channelKey)?.length ?? 0) : 0;
  if (userKey && lim.userPerHour > 0 && userCount >= lim.userPerHour) {
    return { allowed: false, reason: 'rate-limited-user', userCount, channelCount };
  }
  if (channelKey && lim.channelPerHour > 0
    && channelCount >= lim.channelPerHour) {
    return { allowed: false, reason: 'rate-limited-channel', userCount, channelCount };
  }
  if (consume) {
    if (userKey) {
      aiChatHits.user.set(userKey,
        [...(aiChatHits.user.get(userKey) ?? []), now]);
    }
    if (channelKey) {
      aiChatHits.channel.set(channelKey,
        [...(aiChatHits.channel.get(channelKey) ?? []), now]);
    }
  }
  return {
    allowed: true, reason: null,
    userCount: userCount + (consume && userKey ? 1 : 0),
    channelCount: channelCount + (consume && channelKey ? 1 : 0)
  };
}

// Reasoning package (opts.reasoning) -> bounded prompt block. Fields:
// thread (string | { topic, summary, lastPoint }), topic,
// participants ([name | { name, role }]), relationship (string |
// { label, level, summary }), personality (string | { archetype,
// traits, voice, summary }), unknownConcepts ([string]), intent,
// requestedRole/roleRequest, clarificationNeeded. Names only, never
// ids; every field clipped so a fat package can't blow the prompt.
export function renderReasoningPackage(reasoning) {
  if (!reasoning) return null;
  const clip = (v, n) => stripDelimiter(String(v ?? ''))
    .replace(/\s+/g, ' ').trim().slice(0, n);
  if (typeof reasoning === 'string') {
    const s = clip(reasoning, 800);
    return s ? `Reasoning package: ${s}` : null;
  }
  if (typeof reasoning !== 'object') return null;
  const lines = [];
  const thread = reasoning.thread;
  if (typeof thread === 'string' && clip(thread, 300)) {
    lines.push(`Thread: ${clip(thread, 300)}`);
  } else if (thread && typeof thread === 'object') {
    const bits = [thread.topic && `topic ${clip(thread.topic, 80)}`,
      thread.summary && clip(thread.summary, 300),
      thread.lastPoint && `last point: ${clip(thread.lastPoint, 200)}`]
      .filter(Boolean);
    if (bits.length) lines.push(`Thread: ${bits.join(' — ')}`);
  }
  if (reasoning.topic) lines.push(`Topic: ${clip(reasoning.topic, 80)}`);
  if (Array.isArray(reasoning.participants)
    && reasoning.participants.length) {
    const names = reasoning.participants.slice(0, 8).map((p) => {
      if (typeof p === 'string') return clip(p, 40);
      const name = clip(p?.name ?? p?.label ?? '', 40);
      return name && p?.role ? `${name} (${clip(p.role, 40)})` : name;
    }).filter(Boolean);
    if (names.length) lines.push(`Participants: ${names.join(', ')}`);
  }
  const rel = reasoning.relationship;
  if (typeof rel === 'string' && clip(rel, 200)) {
    lines.push(`Relationship: ${clip(rel, 200)}`);
  } else if (rel && typeof rel === 'object') {
    const bits = [rel.label, rel.level, rel.summary]
      .map((v) => clip(v, 200)).filter(Boolean);
    if (bits.length) lines.push(`Relationship: ${bits.join(' — ')}`);
  }
  const pers = reasoning.personality;
  if (typeof pers === 'string' && clip(pers, 200)) {
    lines.push(`Personality: ${clip(pers, 200)}`);
  } else if (pers && typeof pers === 'object') {
    const bits = [pers.archetype,
      Array.isArray(pers.traits) ? pers.traits.join(', ') : pers.traits,
      pers.voice, pers.summary].map((v) => clip(v, 200)).filter(Boolean);
    if (bits.length) lines.push(`Personality: ${bits.join(' — ')}`);
  }
  if (reasoning.intent) lines.push(`Intent: ${clip(reasoning.intent, 60)}`);
  const role = reasoning.requestedRole ?? reasoning.roleRequest;
  if (role) lines.push(`Requested role: ${clip(role, 120)}`);
  const unknown = unknownConceptsOf({ reasoning })
    .map((c) => clip(c, 60)).filter(Boolean).slice(0, 6);
  if (unknown.length) {
    lines.push(`Unknown concepts (do NOT pretend to know these — ask what they mean): ${unknown.join(', ')}`);
  }
  if (reasoning.clarificationNeeded) {
    lines.push('Clarification needed: ask one short question instead of guessing.');
  }
  if (!lines.length) return null;
  return `Reasoning package:\n${lines.join('\n')}`.slice(0, 1400);
}

// Echo detection: the model parroting the request back ("ranked is
// trash and ur wrong about it" -> same line) is the classic directed-
// chat failure. Normalized containment either way, or >=85% word
// overlap on a 4+ word reply, rejects. Short agreements ("yeah" ->
// "yeah") and real answers that reuse question words ("what is the
// capital of france" -> "the capital of france is paris", 67%
// overlap) pass.
const normWords = (s) => String(s ?? '').toLowerCase()
  .replace(/['’]/g, '').replace(/[^a-z0-9\s]/g, ' ')
  .split(/\s+/).filter(Boolean);
export function isEchoReply(reply, userText) {
  const r = normWords(reply);
  const u = normWords(userText);
  if (!r.length || !u.length) return false;
  const rStr = r.join(' ');
  const uStr = u.join(' ');
  if (u.length >= 3 && rStr.includes(uStr)) return true;
  if (r.length >= 4 && uStr.includes(rStr)) return true;
  const min = Math.min(r.length, u.length);
  if (min >= 4) {
    const uSet = new Set(u);
    const shared = r.filter((w) => uSet.has(w)).length;
    if (shared / min >= 0.85) return true;
  }
  return false;
}

// Reject AI output that echoes the user, invents memory, or invents
// scripture. Memory claims need a retrieved snippet behind them;
// verse citations must be in the embedded verified table (the
// Quran.com path supplies real verses — the model never gets to
// fabricate a reference).
const MEMORY_CLAIM_RE = /\b(last time you|you (said|told me|mentioned) (that|last|before)|remember when you|as you said earlier)\b/i;
export function validateAiReply(text,
  { memorySnippet = null, userText = null, input = null } = {}) {
  const out = String(text ?? '');
  if (!out.trim()) return { ok: false, reason: 'empty' };
  if (isEchoReply(out, userText ?? input)) {
    return { ok: false, reason: 'echo' };
  }
  if (containsSlur(out)) return { ok: false, reason: 'slur' };
  if (MEMORY_CLAIM_RE.test(out) && !memorySnippet) {
    return { ok: false, reason: 'hallucinated-memory' };
  }
  for (const m of out.matchAll(/\b(\d{1,3}):(\d{1,3})\b/g)) {
    const ref = `${m[1]}:${m[2]}`;
    if (!EMBEDDED_VERSES[ref]) {
      return { ok: false, reason: `unverified-citation ${ref}` };
    }
  }
  return { ok: true, reason: null };
}

// Rank the cleaned AI candidate against the local candidate.
// Factual/debate: AI wins ties (local deflects there). Chat: AI
// must actually beat local — personality stays local-flavoured.
export function rankAiVsLocal({ aiText, localText, kind = 'chat',
  input = '', topic = null, memories = [] } = {}) {
  const pkg = {
    thread: { topic }, memories,
    length: { maxWords: kind === 'factual' ? 50 : kind === 'debate' ? 25 : 40 }
  };
  const ranked = rankReplyCandidates(
    [{ text: aiText, source: 'free-ai' }, { text: localText, source: 'local' }],
    pkg, { input });
  const ai = ranked.find((r) => r.index === 0);
  const local = ranked.find((r) => r.index === 1);
  if (!ai) return { winner: 'local', aiScore: null, localScore: local?.score ?? null };
  if (!local) return { winner: 'free-ai', aiScore: ai.score, localScore: null };
  const margin = kind === 'chat' ? 0.5 : -0.5;
  return {
    winner: ai.score >= local.score + margin ? 'free-ai' : 'local',
    aiScore: ai.score, localScore: local.score,
    aiReasons: ai.reasons, localReasons: local.reasons
  };
}

// Their last point, for debate prompts: explicit opt wins, then the
// debate object, then the last non-bot recent line.
export function opponentPointOf(opts = {}) {
  const direct = opts.opponentPoint ?? opts.debate?.lastPoint
    ?? opts.debate?.opponentPoint ?? null;
  if (direct) return stripDelimiter(String(direct)).slice(0, 200);
  const lines = opts.recentLines ?? opts.recentMessages ?? [];
  for (const line of [...lines].reverse()) {
    if (typeof line === 'string' && line.trim()
      && line.trim() !== String(opts.text ?? '').trim()) {
      return stripDelimiter(line).slice(0, 200);
    }
    if (line && typeof line === 'object' && !line.bot && line.text
      && String(line.text).trim() !== String(opts.text ?? '').trim()) {
      return stripDelimiter(
        `${line.speaker ?? line.name ?? 'them'}: ${line.text}`).slice(0, 200);
    }
  }
  return null;
}

// Post-process a free-AI reply into something a person would text.
// Strips markdown/emoji/AI-tells, caps length by kind, styles case
// per personality. Returns null when the reply is corny/dead-slang/
// essay-shaped — caller falls back to the local engine rather than
// sending a brand-account line. Legacy callers (no profile) keep
// near-verbatim text, same contract as before.
const AI_REJECT = /\b(rizz|slay|bussin|sheesh|cheugy|demure|periodt|pookie|bruh|no cap|its giving|it's giving|vibe check|holds up|is solid|delve|furthermore|moreover|in conclusion|tapestry|as an ai|language model|great question)\b/i;
const AI_LEAD_INS = /^(great question|good question|certainly|of course|sure thing|sure|absolutely|happy to help|glad you asked|here'?s the thing|well,? actually)[!.,:]?\s+/i;

export function cleanAiReply(raw, { kind = 'chat', profile = null, full = false } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  // The ||| multi-part delimiter survives cleaning per-part.
  const rawParts = splitDelimiterParts(raw);
  if (!rawParts.length) return null;
  const caps = kind === 'factual'
    ? { chars: full ? 600 : 300, words: full ? 90 : 50 }
    : { chars: full ? 280 : 160, words: full ? 40 : 24 };
  const cleanedParts = [];
  for (const part of rawParts) {
    let out = part
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\*\*|__|[*_`#]/g, '')
      .replace(/^\s*[-*]\s*/gm, '')
      .replace(/^(answer|response)\s*:\s*/i, '')
      .replace(/\p{Extended_Pictographic}/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^["“](.*)["”]$/, '$1')
      .trim();
    // Drop whole sentences that out the model, strip lead-in tells.
    out = out.split(/(?<=[.!?])\s+/)
      .filter((s) => !/\bas an ai\b|\blanguage model\b/i.test(s))
      .join(' ');
    while (AI_LEAD_INS.test(out)) out = out.replace(AI_LEAD_INS, '').trim();
    out = out.replace(/\bit'?s important to note that\s*/i, '').trim();
    if (!out) continue;
    if (AI_REJECT.test(out) || containsSlur(out) || hasBrokenGrammar(out)) return null;
    // Essay = model ignored the brief; local engine says it better.
    if (kind !== 'factual' && out.length > caps.chars * 3) return null;
    if (kind === 'factual') {
      const sentences = out.split(/(?<=[.!?])\s+/).filter(Boolean);
      if (sentences.length > 2 && !full) out = sentences.slice(0, 2).join(' ');
    }
    if (out.length > caps.chars || out.split(/\s+/).length > caps.words) {
      // Cut at the last sentence/clause boundary inside the cap,
      // else hard-truncate on a word boundary. Never mid-word.
      const window = out.slice(0, caps.chars);
      const boundary = Math.max(
        window.lastIndexOf('. '), window.lastIndexOf('? '),
        window.lastIndexOf(', '), window.lastIndexOf(' — '));
      out = boundary >= 20
        ? window.slice(0, boundary + (window[boundary] === ',' ? 0 : 1)).trim()
        : window.split(/\s+/).slice(0, caps.words).join(' ')
          .replace(/[,;:]+$/, '').trim();
      if (out.split(/\s+/).length > caps.words) {
        out = out.split(/\s+/).slice(0, caps.words).join(' ')
          .replace(/[,;:]+$/, '').trim();
      }
    }
    if (!out) continue;
    if (profile && kind !== 'factual' && !full) {
      out = tidyShortReply(styleLine(out, profile, {
        category: 'statement', catchphrase: false, emoji: false
      }), profile, {});
    } else if (profile && kind === 'factual') {
      // Lowercase-ish per personality without mangling names/numbers:
      // only the first letter, only when it isn't an acronym/name
      // shape, and no trailing period on a short single sentence.
      const typing = profile.typing ?? '';
      if (/lowercase|terse/.test(typing) && /^[A-Z][a-z]/.test(out)) {
        out = out.charAt(0).toLowerCase() + out.slice(1);
      }
      if (out.split(/\s+/).length <= 8 && !/[.!?].*[.!?]/.test(out)) {
        out = out.replace(/(?<!\.)\.$/, '');
      }
    }
    if (out) cleanedParts.push(out);
  }
  return cleanedParts.length ? cleanedParts.join(' ||| ') : null;
}

// Longer-memory callback for this turn, or null. All gates
// (topic return, age, cooldowns, probability, never greeting/
// short/question/venting) live in memory-long.js; this just adapts
// brain opts. Commits cooldowns when a line is returned — callers
// always send the reply they asked for. Opt out per call with
// opts.memoryCallback === false; needs opts.state + a user id.
function memoryCallbackFor(opts, rich) {
  if (!opts.state || opts.memoryCallback === false || rich.supportOnly) {
    return null;
  }
  const userId = opts.userId ?? idOf(opts.user) ?? opts.authorId ?? null;
  if (!userId || !opts.text) return null;
  try {
    return memoryCallbackDecision(opts.state, {
      guildId: rich.guildId, userId, text: opts.text,
      topic: rich.topic, now: opts.now ?? Date.now(),
      sentiment: opts.sentiment,
      rng: typeof opts.rng === 'function' ? opts.rng : Math.random
    }).line;
  } catch { return null; }
}

// "is Jan ugly" — appearance questions about a named person get a
// dry, playful deflection, never an appearance verdict/roast and
// never the generic topic template ("mixed on jan ugly").
export function appearanceDeflection(text, rng = Math.random) {
  const m = String(text ?? '').trim().match(
    /^(?:is|are|was)\s+([a-z][a-z'-]{1,20}|he|she|they)\s+(?:really\s+|actually\s+)?(?:ugly|chopped|hot|pretty|fine|bad|mid|cooked)\b/i);
  if (!m) return null;
  const who = m[1].toLowerCase();
  const lines = ['he', 'she', 'they'].includes(who)
    ? ['nah they straight', 'leave them alone lol', 'they look fine idk']
    : [
      `nah ${who} straight`,
      `${who} look fine to me idk`,
      `leave ${who} alone lol`,
      `${who} not even ugly stop`
    ];
  return lines[Math.floor(rng() * lines.length) % lines.length];
}

// Local brain = the engine. Perceive + dialogue-update first (unless
// chat already perceived this message), then generateReply ranked
// against personality/drift/mood/opinion/topic/context/person/
// callback/vibe/trends/approved slang. Returns { text, meta }.
export function localThinkWithMeta(rec, opts = {}) {
  if (opts.state?.systems?.religionHelp !== false) {
    const religion = religionReplySync(opts.text);
    if (religion) {
      return {
        text: religion,
        meta: {
          source: 'religion', category: 'religionHelp', style: null,
          parts: [religion], archetype: null, confidence: 1,
          dialogue: null, perception: null, memoryCallback: null
        }
      };
    }
  }
  const deflect = appearanceDeflection(
    opts.text, typeof opts.rng === 'function' ? opts.rng : Math.random);
  if (deflect) {
    return {
      text: deflect,
      meta: {
        source: 'appearance-deflect', category: 'appearanceDeflect',
        style: null, parts: [deflect], archetype: null,
        confidence: 1, dialogue: null, perception: null,
        memoryCallback: null
      }
    };
  }
  const rich = engineOpts(rec, opts);
  const state = opts.state ?? ephemeralEngineState;
  rich.state = state;
  // Longer-memory callback (sparingly, all gates in memory-long.js).
  // The engine prepends it on the generateReply path; the slang
  // floor / kill-switch paths prepend it here.
  let memoryLine = memoryCallbackFor(opts, rich);
  // Unified intelligence turn (v3.5): one perception feeding
  // intent/emotion/length/social/memory. Episodic callback
  // ("how'd that competition go?") takes the callback slot when
  // due and relevant/returning — never both callbacks in a turn.
  let turn = null;
  try {
    turn = processTurn({
      state: opts.state ?? null, rec, text: opts.text ?? '',
      userId: opts.userId ?? opts.authorId ?? null,
      guildId: rich.guildId, channelId: opts.channelId ?? null,
      directed: opts.directed ?? true,
      recentLines: rich.recentLines ?? [],
      familiarity: rich.familiarity, topic: rich.topic,
      others: rich.others, vibe: rich.vibe, mood: rich.mood,
      userControls: rich.userControls,
      now: opts.now ?? Date.now(),
      rng: typeof opts.rng === 'function' ? opts.rng : Math.random
    });
    if (!memoryLine && turn.episodicDue?.length
      && !rich.supportOnly
      && !['greeting', 'thanksReply', 'signoff'].includes(
        turn.intent?.intent)) {
      const due = turn.episodicDue[0];
      // Mark asked only because this line is about to be sent.
      try {
        markEpisodicCallback(opts.state, {
          guildId: rich.guildId,
          userId: opts.userId ?? opts.authorId ?? null,
          eventId: due.eventId, now: opts.now ?? Date.now()
        });
      } catch { /* never break replies */ }
      memoryLine = due.line;
      rich.episodicCallback = due;
    }
  } catch { turn = null; }
  rich.memoryCallbackLine = memoryLine;
  rich.turn = turn;
  // Engine kill switch (panel Systems / !systems engine off): fall
  // back to the plain slang voice, no perception/dialogue writes.
  if (state?.systems?.engine === false) {
    const picked = slangFloor(rec, opts, rich);
    const styled = styledParts(picked, rich);
    const parts = memoryLine ? [memoryLine, ...styled] : styled;
    return {
      text: parts.join(' '),
      meta: {
        source: 'slang-floor', category: picked.category ?? null,
        style: picked.style ?? null, parts,
        archetype: picked.archetype ?? rich.profile?.archetype ?? null,
        confidence: null, dialogue: rich.dialogue ?? null,
        perception: null, memoryCallback: memoryLine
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

  // Human engine primary (v3.9): discourse + planner/composer.
  // Legacy template engine is fallback only for declined shapes.
  let human = null;
  try { human = humanReply(rec, rich, opts); } catch { human = null; }
  if (human?.silence) {
    return {
      text: '',
      meta: {
        source: 'human-engine', category: 'statement', style: 'silence',
        parts: [], archetype: rich.profile?.archetype ?? null,
        confidence: human.confidence, dialogue, perception,
        memoryCallback: null, silence: true, cleanAnswer: false,
        discourse: human.discourse?.speechAct ?? null
      }
    };
  }
  const generated = human ?? normalizeEngineReply(
    callEngine(generateReply, { state, rec, text: rich.text, opts: rich }));
  if (human && rich.updateDialogue) {
    try {
      callEngine(updateDialogueState,
        { state, rec, text: rich.text, opts: { ...rich, perception } });
    } catch { /* dialogue never breaks replies */ }
  }
  const picked = generated ?? slangFloor(rec, opts, rich);
  const cleanAnswer = Boolean(picked.cleanAnswer);

  // Approved server slang, sparse: only in a real exchange, never
  // on support/social lines, never stacked.
  const inputWords = String(rich.text ?? '').split(/\s+/)
    .filter(Boolean).length;
  let pickedOut = picked;
  if (!cleanAnswer && picked.style !== 'ack' && !rich.supportOnly && rich.approvedSlang.length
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
  // Favorite control: insults from a favorite get a warm
  // deflection, never a roast back, and never feed the meter.
  if (!cleanAnswer && rich.userControls?.favorite && !rich.supportOnly
    && ['insultReply', 'accusationReply'].includes(picked.category)) {
    const who = rich.speakerName && rich.speakerName !== 'someone'
      ? rich.speakerName : null;
    const bank = who ? [
      `ok ${who}, i deserved that one`,
      `fair enough ${who}, we good`,
      `lol alright ${who}, noted`
    ] : ['ok i deserved that one', 'fair enough, we good', 'lol alright, noted'];
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const text = bank[Math.floor(rng() * bank.length) % bank.length];
    pickedOut = { ...pickedOut, text, parts: [text] };
  }
  // Unified-intelligence generation overrides (v3.5): personality
  // stance and emotional read shape WHAT is said, not just style.
  if (!cleanAnswer && picked.style !== 'ack' && picked.style !== 'support' && rich.turn && !rich.supportOnly) {
    const rng2 = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const intentName = rich.turn.intent?.intent;
    if (['venting', 'distress'].includes(intentName)) {
      const bank = ['damn, what happened', 'u good? talk to me',
        'that sounds rough ngl', 'im here, whats going on'];
      const text = bank[Math.floor(rng2() * bank.length) % bank.length];
      pickedOut = { ...pickedOut, text, parts: [text],
        category: 'venting' };
    } else if (intentName === 'question' && rich.turn.stance?.known
      && /\b(what do you think|thoughts on|ur take|your take)\b/i
        .test(opts.text ?? '')) {
      const text = rich.turn.stance.line;
      pickedOut = { ...pickedOut, text, parts: [text] };
    } else if (intentName === 'argument'
      && /\bprove it\b/i.test(opts.text ?? '')) {
      const text = rich.turn.stance?.line
        ?? 'u first, ur the one talking';
      pickedOut = { ...pickedOut, text, parts: [text] };
    }
  }
  // Ragebait meter: repeated insults escalate annoyed -> heated
  // -> crash out burst, then exhaustion. Religion/support exempt.
  if (picked.category === 'insultReply' && opts.state
    && !rich.supportOnly && !rich.userControls?.favorite) {
    try {
      bumpUserStat(opts.state,
        opts.userId ?? opts.authorId, 'roasted');
      const anger = recordBait(opts.state, {
        botId: rec.id ?? rec.label,
        userId: opts.userId ?? opts.authorId ?? 'unknown',
        archetype: rich.profile?.archetype,
        config: opts.state.ragebaitConfig
      });
      if (anger.crashed) {
        bumpUserStat(opts.state,
          opts.userId ?? opts.authorId, 'crashoutsCaused');
        logEvent('crashout', { bot: rec.label });
        const parts = crashoutLines({
          dialect: rich.profile?.dialect,
          rng: typeof opts.rng === 'function' ? opts.rng : Math.random
        });
        return {
          text: parts.join(' '),
          meta: {
            source: 'ragebait-crashout', category: 'insultReply',
            style: 'roast', parts,
            archetype: rich.profile?.archetype ?? null,
            confidence: 1, dialogue: rich.dialogue ?? null,
            perception, memoryCallback: null, anger
          }
        };
      }
      if (anger.level === 'heated') {
        pickedOut = {
          ...pickedOut,
          text: heatedLine(typeof opts.rng === 'function'
            ? opts.rng : Math.random)
        };
        pickedOut.parts = [pickedOut.text];
      }
    } catch { /* meter never breaks replies */ }
  }
  if (opts.state && opts.text) {
    try {
      const receiptItem = recordReceipt(opts.state, {
        guildId: opts.guildId ?? null,
        userId: opts.userId ?? opts.authorId,
        name: opts.speaker ?? null, text: opts.text
      });
      if (receiptItem?.tag === 'glazing') {
        bumpUserStat(opts.state,
          opts.userId ?? opts.authorId, 'glazing');
      }
      if (!cleanAnswer && !rich.userControls?.favorite
        && ['disagree', 'insultReply', 'accusationReply']
          .includes(picked.category)) {
        const receipt = receiptCallback(opts.state, {
          guildId: opts.guildId ?? null,
          userId: opts.userId ?? opts.authorId, text: opts.text,
          rng: typeof opts.rng === 'function' ? opts.rng : Math.random
        });
        if (receipt) {
          pickedOut = { ...pickedOut, text: receipt, parts: [receipt] };
          // Ids/length only — never message/reply content in logs (D3).
          logEvent('receipt-callback', {
            bot: rec.label,
            detail: `len=${receipt.length}`,
            userId: String(opts.userId ?? opts.authorId ?? ''),
            guildId: String(opts.guildId ?? '')
          });
        }
      }
    } catch { /* receipts never break replies */ }
  }
  const styled = styledParts(pickedOut, rich);
  // Engine already prepended the callback when it generated; only
  // the slang-floor fallback needs it added here.
  const engineCallback = picked.raw?.memoryCallback ?? null;
  const parts = memoryLine && !cleanAnswer && picked.style !== 'ack'
    && (human || !generated)
    ? [memoryLine, ...styled] : styled;
  return {
    text: parts.join(' '),
    meta: {
      source: human ? 'human-engine' : generated ? 'engine' : 'slang-floor',
      cleanAnswer, silence: false,
      discourse: human?.discourse?.speechAct ?? null,
      category: picked.category ?? null,
      style: picked.style ?? null, parts,
      archetype: picked.archetype ?? rich.profile?.archetype ?? null,
      confidence: picked.confidence ?? null,
      dialogue: picked.raw?.dialogue ?? dialogue,
      perception: picked.raw?.perception ?? rich.perception ?? null,
      memoryCallback: engineCallback ?? memoryLine,
      intelligence: turn ? {
        intent: turn.intent?.intent ?? null,
        mode: turn.intent?.mode ?? null,
        emotion: turn.emotion?.primary ?? null,
        length: turn.length, speak: turn.speak,
        resolvedTopic: turn.resolvedTopic ?? null
      } : null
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
  const kind = classifyAiTurn(opts);
  const dialogueSummary = typeof rich.dialogue === 'string' ? rich.dialogue
    : (rich.dialogue?.summary ?? null);
  // Longer memory: their old takes/bits, for the model to use only
  // when it fits — never recited back as a list.
  let longSnippet = opts.memoryLongSnippet ?? null;
  if (!longSnippet && opts.state && rich.userId) {
    try {
      longSnippet = memoryLongSnippet(opts.state, {
        guildId: rich.guildId, userId: rich.userId,
        now: opts.now ?? Date.now()
      });
    } catch { longSnippet = null; }
  }
  const opponentPoint = kind === 'debate' ? opponentPointOf(opts) : null;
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
    rich.userControls?.favorite
      ? 'This person is a favorite: warm, defend them, no roasting them.'
      : rich.userControls?.target
        ? 'This person is a target: sharper and meaner with them than usual, within the hard lines.'
        : null,
    rich.sentiment ? `Their mood reads ${rich.sentiment.mood}. ${rich.supportOnly ? 'Supportive only, zero roasting.' : 'Match their energy.'}` : null,
    `Channel vibe: ${rich.vibe}. ${rich.vibe === 'chill' ? 'Keep it low-key, light teasing only.' : rich.vibe === 'chaotic' ? 'Brutal roast energy when roasting/clapping back, within your personality: genuinely disrespectful about what people say/do, never slurs or protected traits.' : 'Mean group-chat energy when roasting/clapping back, within your personality: sharp and disrespectful, never slurs or protected traits.'}`,
    `${trendsSummary(rich.ownerTrends)} Only mention a trend or niche if they brought it up first.`,
    rich.approvedSlang.length
      ? `Approved server slang (use at most one, most replies none): ${rich.approvedSlang.slice(0, 12).join(', ')}.`
      : null,
    rich.loreSummary ? `Channel lore: ${stripDelimiter(rich.loreSummary)}` : null,
    rich.channelMemorySummary ? `Channel memory: ${stripDelimiter(rich.channelMemorySummary)}` : null,
    longSnippet ? `Long memory on the person talking: ${stripDelimiter(longSnippet)}. Only bring it up if the topic actually returns, dry and short ("last time u said..."), never list it.` : null,
    dialogueSummary ? `Dialogue so far: ${stripDelimiter(dialogueSummary)}` : null,
    rich.contextSummary ? `Recent chat:\n${stripDelimiter(rich.contextSummary)}` : null,
    renderReasoningPackage(opts.reasoning),
    'Hard rules: never echo or parrot their message/request back at them, and never restate the request as your reply. Answer what was actually asked. If a name, concept, or slang term is unknown to you — especially anything listed as unknown above — do not pretend to understand it or invent a meaning: ask one short, natural clarification ("wait whats that mean") and stop there. If they ask you to take a role/persona, step into it for this chat while staying yourself, and actually do the thing they asked. Natural Discord voice, length by situation: banter/follow-up = a few words to one line, real question or role request = as much as the answer needs, never an essay.',
    (() => { try {
      return detectReligion(opts.text ?? '')
        ? 'Religion topic: respectful and firm, no profanity, no insults. Cite Quran only as Surah:Ayah you are certain of (e.g. 2:153, 94:5, 49:13, 5:32, 8:61) — NEVER invent a verse, hadith, or reference; if unsure, explain without a citation. No fatwas: personal rulings go to scholars.'
        : null;
    } catch { return null; } })(),
    kind === 'factual'
      ? 'This is a factual question. Answer it correctly first, in 1-2 short sentences, lowercase-ish, exact names and numbers. If you are not sure, say so plainly ("not sure, dont quote me") instead of guessing. No slang needed, no preamble, no "great question".'
      : kind === 'debate'
        ? `This is a debate${rich.topic ? ` about ${rich.topic}` : ''}. ${opponentPoint ? `Their last point: "${opponentPoint}". Answer THAT point directly, not the topic in general. ` : ''}Hold your take, max ~15 words, dry, a little mean. Do not concede unless they actually got you, and never both-sides it.`
        : `Reply like a person texting in a group chat. Length by situation: casual/greeting = a few words ("yo", "yeah?"); real discussion, serious or technical = a thoughtful short paragraph is fine. This turn: ${(() => { try { const t = processTurn({ rec, text: opts.text ?? '', directed: true, topic: rich.topic, recentLines: rich.recentLines ?? [] }); return `${t.intent?.intent ?? 'chat'} intent, ${t.length.mode} length, max ~${t.length.maxWords} words`; } catch { return 'short, max ~16 words'; } })()}. Match their energy, fragments fine for casual, never an essay, never pad.`,
    'Slang is sparse: most replies have none, never more than one slang word, never stack it. Trying hard is embarrassing. Never use dead slang: rizz, mid, slay, bet, no cap, based, bruh, sheesh, bussin, cheugy, demure, periodt, its giving. Current slang (cooked, twin, unc, chopped, tuff, glazing, clanker) only rarely, only if it fits.',
    'Answer questions first, short. Do not answer a question with a question. Do not bring up topics, trends or niches they did not mention. No formulaic takes ("holds up", "is solid", "situation right now", "discourse", "arc"). Dry, a little mean when roasting, never corny or hype, emoji almost never.',
    'One message normally. Rarely, two short messages separated by ||| — the delimiter is optional, and never appears inside a single message.',
    'No lists, no markdown, no essays, no motivational posters, no assistant voice. Never say you are an AI model.',
    renderContextPackage(buildContextPackage({
      rec, profile, trait: traitFor(rec.label),
      opinions: opts.opinions ?? [], mood: rich.mood,
      familiarity: rich.familiarity, userControls: rich.userControls,
      personSnippet: rich.personSnippet, topic: rich.topic,
      dialogueSummary, recentLines: rich.recentLines ?? [],
      others: rich.others, vibe: rich.vibe,
      memories: longSnippet ? [longSnippet] : [],
      emotion: rich.sentiment
        ? { primary: rich.sentiment.mood, supportOnly: rich.supportOnly }
        : null,
      intent: kind,
      length: kind === 'factual'
        ? { mode: 'normal', maxWords: 50 }
        : kind === 'debate'
          ? { mode: 'normal', maxWords: 25 }
          : { mode: 'short', maxWords: 16 }
    }))
  ];
  return lines.filter(Boolean).join('\n');
}

// think() keeps its string contract for voice/convo callers;
// thinkWithMeta also returns engine metadata for outcome learning.
// External AI only via the free stack (auto-enabled from a free
// key, or AI_MODE=free; AI_MODE=off = zero calls), routed per turn.
export async function thinkWithMeta(rec, opts = {}) {
  const { speaker, text, contextId = 'default' } = opts;
  const userId = opts.userId ?? idOf(opts.user) ?? opts.authorId ?? null;
  const finish = (out, meta) => {
    const clean = stripDelimiter(out);
    remember(rec, contextId, 'user', `${speaker}: ${text}`, userId);
    remember(rec, contextId, 'assistant', clean);
    return { text: clean, meta };
  };

  // Religion help/debate: Quran.com API verse fetch (cached,
  // timeout, embedded fallback) beats generic AI/local paths.
  if (opts.state?.systems?.religionHelp !== false) {
    const religion = await religionReply(text, {
      fetchImpl: opts.fetchImpl
    }).catch(() => null);
    if (religion) {
      return finish(religion, {
        source: 'religion', category: 'religionHelp', style: null,
        parts: [religion], archetype: null, memoryCallback: null
      });
    }
  }
  // Free AI gates, in order: stack selection (guild's own key ->
  // guild stack; DM -> global; guild without a key -> global only
  // when systems.shareAiKey, else local; AI_MODE=off = hard off
  // for all), dashboard toggles (systems.freeAi master,
  // systems.aiChat for conversational AI), per-turn routing
  // (directed chat is AI-primary, ambient casual +
  // greetings/insults stay local, budget reserve protects the
  // last calls for questions), then per-user/channel rate limits.
  // Every gate falls back local. Callers pass opts.guildId
  // (null/absent = DM) + opts.state for the share toggle.
  const guildId = opts.guildId ?? idOf(opts.guild) ?? null;
  const resolved = resolveStackForGuild(guildId, {
    state: opts.state ?? null, fetchImpl: opts.fetchImpl ?? null
  });
  let budgetStatus = opts.budgetStatus ?? opts.aiBudgetStatus ?? null;
  if (!budgetStatus && resolved.stack) {
    try { budgetStatus = resolved.stack.status(); } catch { budgetStatus = null; }
  }
  const route = aiRouteDecision({ ...opts, budgetStatus });
  if (!resolved.stack || opts.state?.systems?.freeAi === false
    || (opts.state?.systems?.aiChat === false && route.kind === 'chat')
    || !route.useAi) {
    const { text: out, meta } = localThinkWithMeta(rec, opts);
    return finish(out, {
      ...meta,
      // A turn that wanted AI but had no stack says why (share
      // off / no key / hard off); a local-routed turn keeps its
      // routing reason.
      aiRoute: route.useAi && !resolved.stack
        ? resolved.reason : route.reason,
      aiSource: resolved.source
    });
  }
  const rate = aiChatRateLimitDecision({
    userId,
    channelId: opts.channelId ?? idOf(opts.channel) ?? contextId,
    now: opts.now ?? Date.now(), consume: true,
    limits: opts.aiRateLimits ?? null
  });
  if (!rate.allowed) {
    const { text: out, meta } = localThinkWithMeta(rec, opts);
    return finish(out,
      { ...meta, aiRoute: rate.reason, rateLimited: true,
        aiSource: resolved.source });
  }

  const kind = route.kind;
  const sys = buildSystemPrompt(rec, { ...opts, aiKind: kind });
  const past = history(rec, contextId).map(({ role, content }) => ({ role, content }));
  const params = {
    factual: { temperature: 0.3, maxTokens: 160 },
    debate: { temperature: 0.8, maxTokens: 90 },
    chat: { temperature: 0.85, maxTokens: 140 }
  }[kind];

  // Local candidate first: ranking needs something to beat, and it
  // is the seamless fallback on 429/timeout/rejected output.
  const local = localThinkWithMeta(rec, opts);
  const hit = await resolved.stack.tryChat([
    { role: 'system', content: sys },
    ...past,
    { role: 'user', content: `${speaker}: ${text}` }
  ], params).catch(() => null);
  const rich = engineOpts(rec, opts);
  const protectedOut = hit?.text && /<[@#]|https?:|`/.test(hit.text);
  let cleaned = hit?.text && !protectedOut
    ? cleanAiReply(hit.text, {
      kind,
      profile: opts.personality ? rich.profile : null,
      // Role requests may need a real paragraph, not a one-liner.
      full: rich.full || route.reason === 'directed-role-request'
    })
    : (hit?.text?.trim() || null);
  if (cleaned) {
    const verdict = validateAiReply(cleaned, {
      memorySnippet: opts.memoryLongSnippet ?? null,
      userText: text
    });
    if (!verdict.ok) {
      logFallback(`free ai reply rejected (${verdict.reason})`);
      cleaned = null;
    }
  }
  if (cleaned && kind === 'factual') {
    // Clean answer only: first part, no tail sentence/question.
    cleaned = splitDelimiterParts(cleaned)[0] ?? cleaned;
    cleaned = cleaned.replace(/\s+(but|also|anyway|btw)\b[^.!?]*[.!?]?$/i, '').trim();
  }
  if (cleaned) {
    // Directed chat: AI is primary — a cleaned, validated reply is
    // sent as-is; local only covers no-key/budget/429/rejection.
    // Ambient factual/debate/complex keeps the ranking guard.
    const ranked = route.primary ? { winner: 'free-ai' } : rankAiVsLocal({
      aiText: cleaned, localText: local.text, kind,
      input: text, topic: rich.topic,
      memories: opts.memoryLongSnippet ? [opts.memoryLongSnippet] : []
    });
    if (ranked.winner === 'free-ai') {
      let parts = splitDelimiterParts(cleaned);
      const memoryLine = kind === 'factual'
        ? null : memoryCallbackFor(opts, rich);
      if (memoryLine) parts = [memoryLine, ...parts];
      if (parts.length) {
        return finish(parts.join(' '), {
          source: 'free-ai', category: null, style: null, parts,
          archetype: rich.profile?.archetype ?? null,
          aiKind: kind, cleanAnswer: kind === 'factual', aiRoute: route.reason, directed: route.directed,
          aiSource: resolved.source,
          aiProvider: hit.provider ?? null, aiModel: hit.model ?? null,
          memoryCallback: memoryLine
        });
      }
    }
    logFallback(`local candidate outranked free ai (${route.reason})`);
  } else {
    logFallback(hit
      ? 'free ai reply rejected by voice filter'
      : 'free stack exhausted or down');
  }
  return finish(local.text, {
    ...local.meta, aiRoute: route.reason, aiSource: resolved.source
  });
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
