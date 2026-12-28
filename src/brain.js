import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, log } from './core.js';
import { voiceFor } from './lines.js';
import { createFreeStack, describeStack, fileBudgetStore } from './freestack.js';
import { trendsSummary } from './trends.js';
import { pruneMap, traitFor } from './util.js';

// Resolve persona/ relative to the repo, not the process cwd, so the
// bot starts the same from any working directory.
const personaPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'persona', 'jarvis.md');
const persona = fs.readFileSync(personaPath, 'utf8');

const memory = new Map(); // `${botId}:${contextId}` -> [{role, content, at}]
const lastSpoke = new Map();
const MAX_TURNS = 12;
const MAX_CONTEXTS = 200;
const CONTEXT_TTL = 6 * 60 * 60_000;
const LLM_TIMEOUT_MS = 20_000;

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

function remember(rec, contextId, role, content) {
  const h = history(rec, contextId);
  h.push({ role, content, at: Date.now() });
  while (h.length > MAX_TURNS) h.shift();
}

// reset(botId) wipes every context for that bot; reset() wipes all.
export function reset(botId) {
  if (!botId) { memory.clear(); return; }
  for (const k of memory.keys()) if (k.startsWith(`${botId}:`)) memory.delete(k);
}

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
// line per message while the slang brain covers.
let lastFallbackLogAt = 0;
function logFallback(reason) {
  const now = Date.now();
  if (now - lastFallbackLogAt < 60_000) return;
  lastFallbackLogAt = now;
  log.warn(`llm unavailable (${reason}) — local slang brain covering`);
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

// The floor: a contextual slang line from this bot's own voice. Used
// when no LLM is configured and whenever the LLM fails for any
// reason, so chat/voice/convo never go silent.
export function localThink(rec, {
  speaker, text, others = [], sentiment = null, callback = null,
  opinion = null, topic = null, mood = null, vibe = 'normal', ownerTrends = []
} = {}) {
  const fromBot = Boolean(speaker) && others.includes(speaker);
  const voice = voiceFor(rec);
  // Mood/sentiment steering: venting and sad get support, never a
  // roast; hype gets matched. This is the floor when AI is off.
  let out;
  if (sentiment?.mood === 'venting') out = voice.line('venting');
  else if (sentiment?.mood === 'sad') out = voice.line('reactSad');
  else if (sentiment?.mood === 'hyped' && Math.random() < 0.5) out = voice.line('hype');
  else out = voice.reply(text || 'hello', { speaker, fromBot, vibe, ownerTrends });
  // Persistent opinion: stay consistent on topics the bot has a take on.
  if (opinion && topic && Math.abs(opinion.score) >= 0.55 && Math.random() < 0.5) {
    out = `${topic} is ${opinion.label}. ${out}`;
  }
  // Callback to something this person is known for, sparingly.
  if (callback && Math.random() < 0.35) {
    const cb = voice.line('callback', { topic: callback.value, topicChance: 1 });
    out = `${cb} — ${out}`;
  }
  if (mood === 'tired' && Math.random() < 0.3) out += ' (im half asleep rn)';
  return out;
}

// System prompt for the OPTIONAL free-AI path (AI_MODE=free only).
// Built for human texting: context, people snippets, mood/opinions,
// channel vibe, slang rules, and the ||| two-message delimiter.
export function buildSystemPrompt(rec, {
  others = [], contextSummary = '', personSnippet = null,
  mood = null, opinions = [], vibe = 'normal', sentiment = null, ownerTrends = []
} = {}) {
  const lines = [
    persona,
    '',
    `You are ${rec.label}, one bot in a crew. Trait: ${traitFor(rec.label)}.`,
    mood ? `Your current mood: ${mood}. Let it colour your energy.` : null,
    opinions.length
      ? `Your consistent takes: ${opinions.map((o) => `${o.topic} = ${o.label}`).join('; ')}. Stay consistent.`
      : null,
    others.length ? `Other bots here: ${others.join(', ')}. Bicker/back them by name when it fits.` : null,
    personSnippet ? `About the person talking: ${personSnippet}. Use it sparingly, never list it.` : null,
    sentiment ? `Their mood reads ${sentiment.mood}. ${sentiment.mood === 'venting' || sentiment.mood === 'sad' ? 'Supportive only, zero roasting.' : 'Match their energy.'}` : null,
    `Channel vibe: ${vibe}. ${vibe === 'chill' ? 'Keep it low-key, light teasing only.' : vibe === 'chaotic' ? 'Brutal roast energy when roasting/clapping back: profanity ok, genuinely disrespectful about what people say/do, never slurs or protected traits.' : 'Mean group-chat energy when roasting/clapping back: sharp and disrespectful, profanity ok sometimes, never slurs or protected traits.'}`,
    trendsSummary(ownerTrends),
    contextSummary ? `Recent chat:\n${contextSummary}` : null,
    'Reply like a human texting: 1 short message, lowercase casual slang, fragments ok.',
    'Occasionally (not often) split into two short messages separated by ||| .',
    'No lists, no markdown, no essays. Never say you are an AI model.'
  ];
  return lines.filter(Boolean).join('\n');
}

export async function think(rec, {
  speaker, text, others = [], contextId = 'default',
  sentiment = null, callback = null, opinion = null, topic = null,
  mood = null, contextSummary = '', personSnippet = null,
  opinions = [], vibe = 'normal', ownerTrends = []
} = {}) {
  const localOpts = { speaker, text, others, sentiment, callback, opinion, topic, mood, vibe, ownerTrends };
  const finish = (out) => {
    remember(rec, contextId, 'user', `${speaker}: ${text}`);
    remember(rec, contextId, 'assistant', out);
    return out;
  };

  if (!config.llm) return finish(localThink(rec, localOpts));

  const sys = buildSystemPrompt(rec, {
    others, contextSummary, personSnippet, mood, opinions, vibe, sentiment, ownerTrends
  });
  const past = history(rec, contextId).map(({ role, content }) => ({ role, content }));

  // Rotate across the free stack; null = all exhausted/down, and
  // the local slang brain covers seamlessly.
  const hit = await freeStack().tryChat([
    { role: 'system', content: sys },
    ...past,
    { role: 'user', content: `${speaker}: ${text}` }
  ]).catch(() => null);
  const out = hit?.text
    .replace(/\*\*|__|\`/g, '').replace(/^\s*[-*]\s*/gm, '').trim();
  if (out) return finish(out);
  logFallback('free stack exhausted or down');
  return finish(localThink(rec, localOpts));
}

export function maySpeak(rec, minMs = 6000) {
  const now = Date.now();
  if (now - (lastSpoke.get(rec.id) ?? 0) < minMs) return false;
  lastSpoke.set(rec.id, now);
  pruneMap(lastSpoke, { maxAgeMs: 60 * 60_000, maxSize: 500, now });
  return true;
}
