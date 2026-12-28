import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './core.js';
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

export async function think(rec, { speaker, text, others = [], contextId = 'default' }) {
  const sys = `${persona}

Designation: ${rec.label}. Trait: ${traitFor(rec.label)} — let it colour your delivery, subtly.
Time: ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.
Others present: ${others.length ? others.join(', ') : 'none'}.`;

  const past = history(rec, contextId).map(({ role, content }) => ({ role, content }));
  let r;
  try {
    r = await fetch(`${config.llm.baseUrl}/chat/completions`, {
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
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      throw new Error(`llm timed out after ${LLM_TIMEOUT_MS / 1000}s`);
    }
    throw e;
  }
  if (!r.ok) throw new Error(`llm ${r.status}`);
  const data = await r.json().catch(() => null);
  const raw = data?.choices?.[0]?.message?.content;
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('llm returned no reply');
  const out = raw
    .replace(/\*\*|__|`/g, '').replace(/^\s*[-*]\s*/gm, '').trim();
  remember(rec, contextId, 'user', `${speaker}: ${text}`);
  remember(rec, contextId, 'assistant', out);
  return out;
}

export function maySpeak(rec, minMs = 6000) {
  const now = Date.now();
  if (now - (lastSpoke.get(rec.id) ?? 0) < minMs) return false;
  lastSpoke.set(rec.id, now);
  pruneMap(lastSpoke, { maxAgeMs: 60 * 60_000, maxSize: 500, now });
  return true;
}
