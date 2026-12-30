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
    if (ctx.humanAddressedOther) {
      return { action: 'silence', delayMs: 0, split: false,
        reasons: ['message is addressed to another human'] };
    }
    if (Number.isFinite(ctx.lastBotSpokeMsAgo)
      && ctx.lastBotSpokeMsAgo < 8_000) {
      return { action: 'silence', delayMs: 0, split: false,
        reasons: ['a bot just spoke: no double-dip ambient'] };
    }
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
    let p = 0.15 + energy * 0.45 * battery
      + (ctx.questionOpen ? 0.2 : 0);
    // Soft brakes before the hard ones: bots creeping toward a
    // third of the room, or two humans mid-conversation, both
    // make joining less likely rather than flipping a switch.
    if ((ctx.botShare ?? 0) > 0.25) p *= 0.5;
    if ((ctx.humansTalking ?? 0) >= 2
      && (ctx.humanFlowPerMin ?? 0) >= 6) p *= 0.45;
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
//        botMessagesLast10Min, humansActive, topic, chainDepth,
//        humanSpokeMsAgo, lastKind, rng }
// One exchange, then back to the humans: chainDepth >= 2 is
// silence no matter how good the bit is, and the same kind twice
// in a row (disagree -> disagree -> disagree) is a loop wearing a
// costume. Affinity alone (no stance, no joke) is the weakest
// reason to talk, so it rolls instead of always firing.
export function botToBotDecision(ctx = {}) {
  const budget = ctx.budget ?? 6;
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  if ((ctx.chainDepth ?? 0) >= 2) {
    return { action: 'silence', kind: null,
      reasons: ['exchange over: hand the floor back to humans'] };
  }
  if ((ctx.botMessagesLast10Min ?? 0) >= budget) {
    return { action: 'silence', kind: null, reasons: ['bot-to-bot budget spent'] };
  }
  if (!ctx.humansActive && !ctx.allowIdleBanter) {
    return { action: 'silence', kind: null,
      reasons: ['no humans around: no fake activity'] };
  }
  if (Number.isFinite(ctx.humanSpokeMsAgo)
    && ctx.humanSpokeMsAgo > 10 * 60_000 && !ctx.allowIdleBanter) {
    return { action: 'silence', kind: null,
      reasons: ['humans went quiet: no performing for an empty room'] };
  }
  const disagree = ctx.stanceA && ctx.stanceB && ctx.stanceA !== ctx.stanceB
    && ctx.stanceA !== 'neutral' && ctx.stanceB !== 'neutral';
  const fresh = (kind) => ctx.lastKind !== kind || (ctx.chainDepth ?? 0) === 0;
  if (disagree && fresh('disagree')) {
    return { action: 'reply', kind: 'disagree',
      reasons: ['genuine stance difference'] };
  }
  if (ctx.sharedJoke && fresh('callback')) {
    return { action: 'reply', kind: 'callback',
      reasons: ['running joke callback'] };
  }
  if ((ctx.affinity ?? 0) < -0.4 && fresh('rivalry-jab')
    && rng() < 0.5) {
    return { action: 'reply', kind: 'rivalry-jab',
      reasons: ['rivalry'] };
  }
  if ((ctx.affinity ?? 0) > 0.5 && fresh('back-up')
    && rng() < 0.5) {
    return { action: 'reply', kind: 'back-up', reasons: ['alliance'] };
  }
  return { action: 'silence', kind: null,
    reasons: ['nothing genuine to add'] };
}

// Live bot-chain odds for chat.js: a bot line that asks something
// or plants a take invites one reply; a filler/ack bot line
// ("real", "lol") invites nothing. Bot share and fast human flow
// scale it down before the hard gates in chat.js cut it off.
export function botChainChance({
  text = '', botShare = 0, humanFlowRate = 0, base = 0.35
} = {}) {
  const body = String(text ?? '').trim();
  if (!body) return 0;
  const words = body.split(/\s+/).filter(Boolean);
  let p = base;
  if (/\?\s*$/.test(body)) p *= 1.6;                    // question invites
  else if (/\b(clears|better|worse|overrated|underrated|best|worst|trash|elite|goated|washed|fell off|mid)\b/i
    .test(body)) p *= 1.35;                              // take invites a side
  else if (words.length <= 3) p *= 0.35;                 // filler/ack: let it die
  if (botShare > 0.25) p *= 0.5;
  if (humanFlowRate > 6) p *= 0.6;
  return Math.min(0.65, Math.max(0, p));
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
