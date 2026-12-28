import fs from 'node:fs';
import path from 'node:path';
import { config, log } from './core.js';

const persona = fs.readFileSync(path.join(process.cwd(), 'persona', 'jarvis.md'), 'utf8');
const memory = new Map();
const lastSpoke = new Map();
const MAX_TURNS = 12;

const history = (id) => (memory.has(id) ? memory.get(id) : memory.set(id, []).get(id));

function remember(id, role, content) {
  const h = history(id);
  h.push({ role, content });
  while (h.length > MAX_TURNS) h.shift();
}

export const reset = (id) => memory.delete(id);

export async function think(rec, { speaker, text, others = [] }) {
  const sys = `${persona}

Designation: ${rec.label}. Time: ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.
Others present: ${others.length ? others.join(', ') : 'none'}.`;

  const r = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.llm.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.llm.model, temperature: 0.9, max_tokens: 1024,
      messages: [{ role: 'system', content: sys }, ...history(rec.id), { role: 'user', content: `${speaker}: ${text}` }]
    })
  });
  if (!r.ok) throw new Error(`llm ${r.status}`);
  const out = (await r.json()).choices[0].message.content
    .replace(/\*\*|__|`/g, '').replace(/^\s*[-*]\s*/gm, '').trim();
  remember(rec.id, 'user', `${speaker}: ${text}`);
  remember(rec.id, 'assistant', out);
  return out;
}

export function maySpeak(rec, minMs = 6000) {
  const now = Date.now();
  if (now - (lastSpoke.get(rec.id) ?? 0) < minMs) return false;
  lastSpoke.set(rec.id, now);
  return true;
}

export async function converse(a, b, turns, onLine) {
  let last = 'the room has gone quiet';
  let who = 'System';
  for (let i = 0; i < turns; i++) {
    const cur = i % 2 === 0 ? a : b;
    const text = await think(cur, { speaker: who, text: last, others: [a.label, b.label].filter((n) => n !== cur.label) });
    await onLine(cur, text);
    last = text; who = cur.label;
  }
}