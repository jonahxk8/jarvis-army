// Conversation pacing, bot-to-bot dynamics, voice continuity (v3.5
// P5/P6). Pure decisions; chat/voice execute. Humans stay center:
// bot-to-bot is seasoning with strict budgets, never a loop, and
// silence is a valid, personality-driven choice.

const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));

// When/how a bot joins: timing, splitting, silence.
// ctx: { directed, intent, humanFlowPerMin, humansTalking,
//        botShare, energy (0..1), battery (0..1), serious,
//        questionOpen, rng }
export function pacingDecision(ctx = {}) {
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  const reasons = [];
  if (ctx.serious || ctx.intent === 'distress') {
    return {
      action: ctx.directed ? 'reply' : 'support-or-silence',
      delayMs: 1200 + Math.floor(rng() * 1800),
      split: false, reasons: ['serious: slow down, no bit']
    };
  }
  if (!ctx.directed) {
    if ((ctx.humanFlowPerMin ?? 0) >= 10 && (ctx.humansTalking ?? 0) >= 3) {
      return { action: 'silence', delayMs: 0, split: false,
        reasons: ['humans flowing fast: do not interrupt'] };
    }
    if ((ctx.botShare ?? 0) > 0.4) {
      return { action: 'silence', delayMs: 0, split: false,
        reasons: ['bots already >40% of recent messages'] };
    }
    const energy = clamp01(ctx.energy ?? 0.5);
    const battery = clamp01(ctx.battery ?? 0.7);
    const p = 0.15 + energy * 0.45 * battery
      + (ctx.questionOpen ? 0.2 : 0);
    if (rng() > p) {
      return { action: 'silence', delayMs: 0, split: false,
        reasons: [`participation roll failed (p=${p.toFixed(2)})`] };
    }
    reasons.push('joining naturally');
  } else {
    reasons.push('directed: answer');
  }
  const base = ctx.directed ? 500 : 1500;
  const delayMs = base + Math.floor(rng() * (ctx.directed ? 1200 : 3500));
  return {
    action: 'reply', delayMs,
    split: rng() < 0.25, reasons
  };
}

// Bot-to-bot: disagreement/callback/rivalry, strict budget.
// ctx: { affinity (-1..1), stanceA, stanceB, sharedJoke,
//        botMessagesLast10Min, humansActive, topic }
export function botToBotDecision(ctx = {}) {
  const budget = ctx.budget ?? 6;
  if ((ctx.botMessagesLast10Min ?? 0) >= budget) {
    return { action: 'silence', kind: null, reasons: ['bot-to-bot budget spent'] };
  }
  if (!ctx.humansActive && !ctx.allowIdleBanter) {
    return { action: 'silence', kind: null,
      reasons: ['no humans around: no fake activity'] };
  }
  const disagree = ctx.stanceA && ctx.stanceB && ctx.stanceA !== ctx.stanceB
    && ctx.stanceA !== 'neutral' && ctx.stanceB !== 'neutral';
  if (disagree) {
    return { action: 'reply', kind: 'disagree',
      reasons: ['genuine stance difference'] };
  }
  if (ctx.sharedJoke) {
    return { action: 'reply', kind: 'callback',
      reasons: ['running joke callback'] };
  }
  if ((ctx.affinity ?? 0) < -0.4) {
    return { action: 'reply', kind: 'rivalry-jab',
      reasons: ['rivalry'] };
  }
  if ((ctx.affinity ?? 0) > 0.5) {
    return { action: 'reply', kind: 'back-up', reasons: ['alliance'] };
  }
  return { action: 'silence', kind: null,
    reasons: ['nothing genuine to add'] };
}

// Text <-> voice continuity: same thread key so personality,
// topic and memory carry across surfaces.
export const voiceThreadKey = ({ guildId, channelId, userId } = {}) =>
  `voice:${guildId ?? 'dm'}:${channelId ?? 'any'}:${userId ?? 'room'}`;
export const textThreadKey = ({ guildId, channelId, userId } = {}) =>
  `text:${guildId ?? 'dm'}:${channelId ?? 'any'}:${userId ?? 'room'}`;

// Interruption: human starts talking over bot TTS.
export function interruptionDecision(ctx = {}) {
  if (ctx.speakerIsBot) return { action: 'ignore', reasons: ['bot audio'] };
  if (ctx.addressedBot) {
    return { action: 'stop-and-listen',
      reasons: ['human addressed the bot mid-speech'] };
  }
  if ((ctx.speechMsRemaining ?? 0) > 4000) {
    return { action: 'yield',
      reasons: ['long TTS remaining: yield the floor'] };
  }
  return { action: 'finish-short', reasons: ['almost done speaking'] };
}

// Spoken reply shaping: same personality, spoken rhythm — shorter,
// no markdown/emoji/links, natural pauses via punctuation.
export function spokenShape(text, { maxWords = 28 } = {}) {
  let out = String(text ?? '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const ws = out.split(/\s+/).filter(Boolean);
  if (ws.length > maxWords) out = `${ws.slice(0, maxWords).join(' ')}…`;
  return out;
}
