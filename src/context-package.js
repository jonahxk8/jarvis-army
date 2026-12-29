// Structured context package for the optional free-LLM path (v3.5).
// Instead of loosely joined strings, the brain assembles one typed
// package — identity, personality, mood, relationship, memories,
// thread, constraints — renders it deterministically into the
// prompt, and ranks reply candidates against it. The package is
// also the hallucination guard: a candidate claiming a memory that
// is not in the package gets penalised/rejected, because the model
// may only "remember" what retrieval actually supplied.

const clean = (v, max = 240) => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim().slice(0, max);
  return s || null;
};
const cleanList = (v, maxItems = 8, maxLen = 160) => {
  if (!Array.isArray(v)) return [];
  return v.map((x) => clean(x, maxLen)).filter(Boolean).slice(0, maxItems);
};

export function buildContextPackage(input = {}) {
  const rec = input.rec ?? {};
  const profile = input.profile ?? {};
  return Object.freeze({
    identity: {
      label: clean(rec.label, 40),
      trait: clean(input.trait, 120),
      archetype: clean(profile.archetype, 40),
      dialect: clean(profile.dialect, 40)
    },
    personality: {
      humor: clean(profile.humor, 60),
      typing: clean(profile.typing, 60),
      temperament: clean(profile.temperament, 60),
      conflictStyle: clean(profile.conflictStyle, 60),
      warmth: Number.isFinite(profile.warmth) ? profile.warmth : null,
      chaos: Number.isFinite(profile.chaos) ? profile.chaos : null,
      opinions: cleanList((input.opinions ?? []).map(
        (o) => (typeof o === 'string' ? o : `${o.topic} = ${o.label}`)), 8)
    },
    mood: clean(input.mood, 60),
    relationship: {
      familiarity: clean(input.familiarity?.level ?? input.familiarity, 40),
      absentDays: Number.isFinite(input.familiarity?.absentDays)
        ? input.familiarity.absentDays : null,
      favorite: Boolean(input.userControls?.favorite),
      target: Boolean(input.userControls?.target),
      personSnippet: clean(input.personSnippet, 240)
    },
    thread: {
      topic: clean(input.topic, 80),
      dialogueSummary: clean(input.dialogueSummary, 400),
      recent: cleanList(input.recentLines ?? input.recent, 10, 200),
      others: cleanList(input.others, 8, 40),
      vibe: clean(input.vibe, 30) ?? 'normal'
    },
    memories: cleanList(input.memories, 6, 240),
    emotion: input.emotion
      ? {
        primary: clean(input.emotion.primary, 40),
        confidence: Number.isFinite(input.emotion.confidence)
          ? input.emotion.confidence : null,
        supportOnly: Boolean(input.emotion.supportOnly)
      }
      : null,
    intent: clean(input.intent, 40),
    length: input.length && typeof input.length === 'object'
      ? {
        mode: clean(input.length.mode, 20) ?? 'short',
        maxWords: Number.isFinite(input.length.maxWords)
          ? input.length.maxWords : null
      }
      : { mode: 'short', maxWords: null },
    constraints: [
      'never invent previous conversations or memories',
      'never claim real-world actions or experiences',
      'only use memories listed in this package',
      'no unrelated trends or topics',
      'no assistant voice, no lists, no markdown'
    ]
  });
}

export function renderContextPackage(pkg) {
  if (!pkg) return '';
  const lines = ['[context package]'];
  const id = pkg.identity;
  lines.push(`bot: ${id.label ?? 'jarvis'}${id.archetype ? ` (${id.archetype})` : ''}${id.dialect ? `, dialect ${id.dialect}` : ''}${id.trait ? `, trait: ${id.trait}` : ''}`);
  const p = pkg.personality;
  const pBits = [
    p.humor && `humor ${p.humor}`, p.typing && `typing ${p.typing}`,
    p.temperament && `temperament ${p.temperament}`,
    p.conflictStyle && `conflict ${p.conflictStyle}`
  ].filter(Boolean);
  if (pBits.length) lines.push(`personality: ${pBits.join('; ')}`);
  if (p.opinions.length) {
    lines.push(`consistent takes: ${p.opinions.join('; ')} — stay consistent`);
  }
  if (pkg.mood) lines.push(`mood: ${pkg.mood}`);
  const r = pkg.relationship;
  if (r.familiarity || r.personSnippet || r.favorite || r.target) {
    lines.push(`relationship: ${[
      r.familiarity, r.absentDays >= 3 ? `back after ${r.absentDays}d` : null,
      r.favorite ? 'favorite — warm, defend, no roasting' : null,
      r.target ? 'target — sharper than usual, hard lines hold' : null,
      r.personSnippet
    ].filter(Boolean).join('; ')}`);
  }
  if (pkg.emotion?.primary) {
    lines.push(`their emotion reads ${pkg.emotion.primary}`
      + `${pkg.emotion.supportOnly ? ' — supportive only, zero roasting' : ''}`);
  }
  const t = pkg.thread;
  if (t.topic) lines.push(`topic: ${t.topic}`);
  if (t.others.length) lines.push(`other bots here: ${t.others.join(', ')}`);
  lines.push(`channel vibe: ${t.vibe}`);
  if (t.dialogueSummary) lines.push(`dialogue so far: ${t.dialogueSummary}`);
  if (t.recent.length) lines.push(`recent:\n${t.recent.join('\n')}`);
  if (pkg.memories.length) {
    lines.push(`retrieved memories (use only if relevant, never list):\n- ${pkg.memories.join('\n- ')}`);
  } else {
    lines.push('retrieved memories: none — do not claim to remember anything specific');
  }
  if (pkg.intent) lines.push(`intent: ${pkg.intent}`);
  lines.push(`length: ${pkg.length.mode}${pkg.length.maxWords ? `, max ~${pkg.length.maxWords} words` : ''}`);
  lines.push(`constraints: ${pkg.constraints.join('; ')}`);
  return lines.join('\n');
}

const words = (s) => String(s ?? '').toLowerCase()
  .split(/[^a-z0-9']+/).filter((w) => w.length > 2);
const MEMORY_CLAIM = /\b(last time|you (said|told me|mentioned)|remember when|as you said|u said|you always|you never)\b/i;

// Rank reply candidates against the package. Deterministic.
// Scores: relevance to input/topic, length fit, repetition vs
// recent bot lines, hallucinated-memory penalty, generic penalty.
export function rankReplyCandidates(candidates = [], pkg = null, opts = {}) {
  const inputWords = new Set(words(opts.input));
  const topicWords = new Set(words(pkg?.thread?.topic));
  const memoryWords = new Set(words((pkg?.memories ?? []).join(' ')));
  const recentBot = (opts.recentBotLines ?? []).map((l) => new Set(words(l)));
  const maxWords = pkg?.length?.maxWords ?? null;
  return candidates
    .map((raw, index) => {
      const text = typeof raw === 'string' ? raw : raw?.text;
      if (!text || !String(text).trim()) return null;
      const ws = words(text);
      const wset = new Set(ws);
      let score = 0;
      const reasons = [];
      const overlap = [...wset].filter(
        (w) => inputWords.has(w) || topicWords.has(w)).length;
      if (overlap) { score += Math.min(3, overlap); reasons.push('relevant'); }
      if (MEMORY_CLAIM.test(text)) {
        const grounded = [...wset].some((w) => memoryWords.has(w));
        if (grounded && memoryWords.size) {
          score += 1.5; reasons.push('grounded-memory');
        } else {
          score -= 4; reasons.push('hallucinated-memory');
        }
      }
      if (maxWords && ws.length > maxWords * 1.6) {
        score -= 2; reasons.push('too-long');
      } else if (maxWords && ws.length <= maxWords) {
        score += 0.5; reasons.push('length-fit');
      }
      for (const prev of recentBot) {
        if (!prev.size) continue;
        const inter = [...wset].filter((w) => prev.has(w)).length;
        const jaccard = inter / Math.max(1, new Set([...wset, ...prev]).size);
        if (jaccard > 0.6) { score -= 3; reasons.push('repeat'); break; }
      }
      if (/^(great question|certainly|as an ai|in conclusion)\b/i.test(text)) {
        score -= 3; reasons.push('assistant-voice');
      }
      // Echo: mostly the user's words, nothing added.
      if (ws.length >= 3 && overlap / ws.length > 0.85) {
        score -= 2; reasons.push('echo');
      }
      return { text: String(text), score, reasons, index };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

export function pickBestCandidate(candidates, pkg, opts = {}) {
  return rankReplyCandidates(candidates, pkg, opts)[0] ?? null;
}
