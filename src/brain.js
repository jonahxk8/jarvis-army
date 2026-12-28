import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, log } from './core.js';
import { voiceFor } from './lines.js';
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
  config.llm ? `llm (${config.llm.model}) + slang fallback` : 'local slang';

// The floor: a contextual slang line from this bot's own voice. Used
// when no LLM is configured and whenever the LLM fails for any
// reason, so chat/voice/convo never go silent.
export function localThink(rec, { speaker, text, others = [] }) {
  const fromBot = Boolean(speaker) && others.includes(speaker);
  return voiceFor(rec).reply(text || 'hello', { speaker, fromBot });
}

export async function think(rec, { speaker, text, others = [], contextId = 'default' }) {
  const finish = (out) => {
    remember(rec, contextId, 'user', `${speaker}: ${text}`);
    remember(rec, contextId, 'assistant', out);
    return out;
  };

  if (!config.llm) return finish(localThink(rec, { speaker, text, others }));

  const sys = `${persona}\n\nDesignation: ${rec.label}. Trait: ${traitFor(rec.label)} — let it colour your delivery, subtly.\nTime: ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.\nOthers present: ${others.length ? others.join(', ') : 'none'}.`;
  const past = history(rec, contextId).map(({ role, content }) => ({ role, content }));

  try {
    const r = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      headers: { authorization: `Bearer ${config.llm.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: config.llm.model, temperature: 0.9, max_tokens: 120,
        messages: [
          { role: 'system', content: sys },
          ...past,
          { role: 'user', content: `${speaker}: ${text}` }
        ]
      })
    });
    if (!r.ok) throw new Error(`llm ${r.status}`);
    const data = await r.json().catch(() => null);
    const raw = data?.choices?.[0]?.message?.content;
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('llm returned no reply');
    const out = raw
      .replace(/\*\*|__|`/g, '').replace(/^\s*[-*]\s*/gm, '').trim();
    if (!out) throw new Error('llm returned no reply');
    return finish(out);
  } catch (e) {
    const reason = (e.name === 'TimeoutError' || e.name === 'AbortError')
      ? `llm timed out after ${LLM_TIMEOUT_MS / 1000}s`
      : e.message;
    logFallback(reason);
    return finish(localThink(rec, { speaker, text, others }));
  }
}

export function maySpeak(rec, minMs = 6000) {
  const now = Date.now();
  if (now - (lastSpoke.get(rec.id) ?? 0) < minMs) return false;
  lastSpoke.set(rec.id, now);
  pruneMap(lastSpoke, { maxAgeMs: 60 * 60_000, maxSize: 500, now });
  return true;
}
