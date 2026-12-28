// Activity engine + events — pure logic on plain state, no discord.js,
// no I/O, no AI. The parent runtime feeds signals in, sends whatever
// line/game the pick implies, then reports human replies back so the
// engine learns which interventions actually wake THIS server up.
//
// State shape (store one per guild, e.g. guild.activity = {}):
//   ensureActivityState(state) fills:
//   {
//     config:        DEFAULT_ACTIVITY_CONFIG-shaped toggles (panel edits this)
//     effectiveness: { [kind]: {tried, outcomes, replies, replyEvents,
//                               score, avgReplies, lastAt, lastReplyAt} }
//     interventions: [{kind, channelId, at}]            (bounded)
//     cooldowns:     {globalUntil, byKind: {[kind]: untilMs}}
//     lastInterventionAt, totals: {tried, replies, outcomes}
//     events: {
//       config:      {[type]: {enabled, schedule:{kind,days,hour,minute}}}
//       active:      {...} | null,  history: [...]      (bounded)
//       lastRun:     {[type]: atMs}
//       votes:       {[weekKey]: {counts:{botId:n}, voters:{userId:botId}}}
//       bracket:     {...} | null   (roast tournament)
//     }
//   }
// Every function also accepts a root state with an `.activity` object.
// rng/clock are injectable everywhere randomness/time matters.
// Organic rule: humans talking = bots mostly shut up. Interventions are
// for dead/quiet rooms, spaced by global + per-kind cooldowns.

export const SERVER_STATES = Object.freeze(
  ['dead', 'quiet', 'active', 'popping', 'vc-live']);

export const INTERVENTION_KINDS = Object.freeze([
  'question', 'game', 'debate', 'poll', 'story', 'roast', 'trend-topic',
  'vc-invite', 'wyr', 'trivia', 'hot-take', 'welcome-back'
]);

const MIN = 60_000;
export const DEFAULT_GLOBAL_COOLDOWN_MS = 30 * MIN;
export const DEFAULT_KIND_COOLDOWNS_MS = Object.freeze({
  question: 45 * MIN, game: 180 * MIN, debate: 60 * MIN, poll: 60 * MIN,
  story: 90 * MIN, roast: 120 * MIN, 'trend-topic': 45 * MIN,
  'vc-invite': 45 * MIN, wyr: 120 * MIN, trivia: 120 * MIN,
  'hot-take': 40 * MIN, 'welcome-back': 30 * MIN
});

export const MAX_INTERVENTION_HISTORY = 100;
export const MAX_EVENT_HISTORY = 50;
export const MAX_VOTE_WEEKS = 8;
export const MAX_PARTICIPANTS = 64;
export const MAX_BRACKET_SIZE = 32;
export const MAX_VOTERS_PER_WEEK = 1000;
// Effectiveness counters halve past this so learning stays adaptive
// (recent behaviour outweighs ancient history) and storage is bounded.
const EFFECTIVENESS_DECAY_AT = 200;
const SCORE_PRIOR = 0.5;   // untried kinds start neutral, not zero
const SCORE_PRIOR_WEIGHT = 4;
export const REPLY_WINDOW_MS = 30 * MIN;

const clone = (v) => JSON.parse(JSON.stringify(v));
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const pickRng = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

// ---------------------------------------------------------------- events
// days: 0=Sunday .. 6=Saturday. schedule.kind: daily | weekly | weekend.
export const EVENT_TYPES = Object.freeze({
  'daily-question': {
    label: 'Daily Question',
    description: 'One question a day at a set time. Easy to answer.',
    schedule: { kind: 'daily', days: [0, 1, 2, 3, 4, 5, 6], hour: 17, minute: 0 },
    durationMs: 3 * 60 * MIN, minHumans: 1
  },
  'trivia-night': {
    label: 'Trivia Night',
    description: 'Trivia rounds. First correct answer scores.',
    schedule: { kind: 'weekly', days: [5], hour: 20, minute: 0 },
    durationMs: 60 * MIN, minHumans: 3
  },
  'roast-tournament': {
    label: 'Roast Tournament',
    description: 'Scheduled roast bracket. Chat votes each round.',
    schedule: { kind: 'weekend', days: [6], hour: 19, minute: 0 },
    durationMs: 90 * MIN, minHumans: 4
  },
  'debate-league': {
    label: 'Debate League',
    description: 'One topic, two sides. Bots argue, chat picks a side.',
    schedule: { kind: 'weekly', days: [3], hour: 19, minute: 0 },
    durationMs: 60 * MIN, minHumans: 3
  },
  'wyr-marathon': {
    label: 'WYR Marathon',
    description: 'Would-you-rather questions back to back for an hour.',
    schedule: { kind: 'weekend', days: [0], hour: 16, minute: 0 },
    durationMs: 60 * MIN, minHumans: 2
  },
  'bot-of-week': {
    label: 'Bot of the Week',
    description: 'Weekly vote for the bot that carried chat.',
    schedule: { kind: 'weekly', days: [0], hour: 18, minute: 0 },
    durationMs: 2 * 60 * MIN, minHumans: 2
  },
  'chaos-hour': {
    label: 'Chaos Hour',
    description: 'One weekend hour with faster, meaner bot activity.',
    schedule: { kind: 'weekend', days: [5, 6], hour: 20, minute: 0 },
    durationMs: 60 * MIN, minHumans: 2
  }
});
export const EVENT_TYPE_LIST = Object.freeze(Object.keys(EVENT_TYPES));

// Panel-facing config. Every system + every kind + every event toggles
// independently; parent exposes these, runtime passes them back in ctx
// or just lets functions read state.config.
export const DEFAULT_ACTIVITY_CONFIG = Object.freeze({
  enabled: true,
  scheduler: {
    enabled: true,
    globalCooldownMs: DEFAULT_GLOBAL_COOLDOWN_MS,
    perKindCooldownMs: { ...DEFAULT_KIND_COOLDOWNS_MS },
    exploration: 0.15, // share of picks that ignore learned scores
    respectActiveHours: true
  },
  interventions: Object.fromEntries(INTERVENTION_KINDS.map((k) => [k, true])),
  events: { enabled: true, maxConcurrent: 1 },
  chaosHour: { enabled: true, days: [5, 6], startHour: 20, endHour: 21 }
});

// ------------------------------------------------------------------ state
function freshEffectiveness() {
  return Object.fromEntries(INTERVENTION_KINDS.map((k) => [k, {
    tried: 0, outcomes: 0, replies: 0, replyEvents: 0,
    score: SCORE_PRIOR, avgReplies: 0, lastAt: 0, lastReplyAt: 0
  }]));
}

function mergeConfig(raw) {
  const cfg = clone(DEFAULT_ACTIVITY_CONFIG);
  if (!raw || typeof raw !== 'object') return cfg;
  if (raw.enabled !== undefined) cfg.enabled = Boolean(raw.enabled);
  const s = raw.scheduler ?? {};
  if (s.enabled !== undefined) cfg.scheduler.enabled = Boolean(s.enabled);
  if (Number.isFinite(s.globalCooldownMs)) {
    cfg.scheduler.globalCooldownMs = clamp(s.globalCooldownMs, 0, 24 * 60 * MIN);
  }
  for (const k of INTERVENTION_KINDS) {
    const v = s.perKindCooldownMs?.[k];
    if (Number.isFinite(v)) cfg.scheduler.perKindCooldownMs[k] = clamp(v, 0, 48 * 60 * MIN);
    if (raw.interventions?.[k] !== undefined) {
      cfg.interventions[k] = Boolean(raw.interventions[k]);
    }
  }
  if (Number.isFinite(s.exploration)) cfg.scheduler.exploration = clamp(s.exploration, 0, 0.6);
  if (s.respectActiveHours !== undefined) {
    cfg.scheduler.respectActiveHours = Boolean(s.respectActiveHours);
  }
  if (raw.events?.enabled !== undefined) cfg.events.enabled = Boolean(raw.events.enabled);
  if (Number.isFinite(raw.events?.maxConcurrent)) {
    cfg.events.maxConcurrent = clamp(Math.trunc(raw.events.maxConcurrent), 1, 4);
  }
  const ch = raw.chaosHour ?? {};
  if (ch.enabled !== undefined) cfg.chaosHour.enabled = Boolean(ch.enabled);
  if (Array.isArray(ch.days)) {
    cfg.chaosHour.days = [...new Set(ch.days.map((d) => clamp(Math.trunc(num(d)), 0, 6)))];
  }
  if (Number.isFinite(ch.startHour)) cfg.chaosHour.startHour = clamp(Math.trunc(ch.startHour), 0, 23);
  if (Number.isFinite(ch.endHour)) cfg.chaosHour.endHour = clamp(Math.trunc(ch.endHour), 0, 24);
  return cfg;
}

export function normalizeActivityConfig(raw) {
  return mergeConfig(raw);
}

function normalizeSchedule(raw, fallback) {
  const s = { ...clone(fallback), ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!['daily', 'weekly', 'weekend'].includes(s.kind)) s.kind = fallback.kind;
  s.days = Array.isArray(s.days) && s.days.length
    ? [...new Set(s.days.map((d) => clamp(Math.trunc(num(d)), 0, 6)))]
    : [...fallback.days];
  s.hour = clamp(Math.trunc(num(s.hour, fallback.hour)), 0, 23);
  s.minute = clamp(Math.trunc(num(s.minute, fallback.minute)), 0, 59);
  return s;
}

function scoreOf(entry) {
  // Smoothed reply rate: share of outcomes that drew >=1 human reply,
  // pulled toward the prior until there is real evidence.
  const denom = Math.max(entry.outcomes, 0) + SCORE_PRIOR_WEIGHT;
  return clamp((entry.replyEvents + SCORE_PRIOR * SCORE_PRIOR_WEIGHT) / denom, 0, 1);
}

// Resolve the activity sub-state: accepts the activity object itself or
// a root state carrying `.activity`. Creates it when missing.
function asActivity(state) {
  if (!state || typeof state !== 'object') return ensureActivityState({});
  if (state.activity && typeof state.activity === 'object'
      && !state.events && !state.effectiveness) {
    return ensureActivityState(state.activity);
  }
  return ensureActivityState(state);
}

export function ensureActivityState(state = {}) {
  const s = state && typeof state === 'object' ? state : {};
  if (s.activity && typeof s.activity === 'object' && !s.events && !s.effectiveness) {
    ensureActivityState(s.activity);
    return s.activity;
  }
  s.config = mergeConfig(s.config);
  if (!s.effectiveness || typeof s.effectiveness !== 'object') s.effectiveness = {};
  for (const k of Object.keys(s.effectiveness)) {
    if (!INTERVENTION_KINDS.includes(k)) delete s.effectiveness[k];
  }
  const fresh = freshEffectiveness();
  for (const k of INTERVENTION_KINDS) {
    const e = { ...fresh[k], ...(s.effectiveness[k] ?? {}) };
    for (const f of ['tried', 'outcomes', 'replies', 'replyEvents', 'lastAt', 'lastReplyAt']) {
      e[f] = Math.max(0, num(e[f]));
    }
    e.score = scoreOf(e);
    e.avgReplies = e.outcomes ? +(e.replies / e.outcomes).toFixed(2) : 0;
    s.effectiveness[k] = e;
  }
  if (!Array.isArray(s.interventions)) s.interventions = [];
  s.interventions = s.interventions
    .filter((i) => i && INTERVENTION_KINDS.includes(i.kind))
    .slice(-MAX_INTERVENTION_HISTORY);
  if (!s.cooldowns || typeof s.cooldowns !== 'object') s.cooldowns = {};
  s.cooldowns.globalUntil = Math.max(0, num(s.cooldowns.globalUntil));
  if (!s.cooldowns.byKind || typeof s.cooldowns.byKind !== 'object') s.cooldowns.byKind = {};
  for (const k of Object.keys(s.cooldowns.byKind)) {
    if (!INTERVENTION_KINDS.includes(k)) delete s.cooldowns.byKind[k];
    else s.cooldowns.byKind[k] = Math.max(0, num(s.cooldowns.byKind[k]));
  }
  s.lastInterventionAt = Math.max(0, num(s.lastInterventionAt));
  if (!s.totals || typeof s.totals !== 'object') s.totals = {};
  s.totals = {
    tried: Math.max(0, num(s.totals.tried)),
    replies: Math.max(0, num(s.totals.replies)),
    outcomes: Math.max(0, num(s.totals.outcomes))
  };

  if (!s.events || typeof s.events !== 'object') s.events = {};
  const ev = s.events;
  if (!ev.config || typeof ev.config !== 'object') ev.config = {};
  for (const type of EVENT_TYPE_LIST) {
    const raw = ev.config[type] ?? {};
    ev.config[type] = {
      enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
      schedule: normalizeSchedule(raw.schedule, EVENT_TYPES[type].schedule)
    };
  }
  for (const type of Object.keys(ev.config)) {
    if (!EVENT_TYPES[type]) delete ev.config[type];
  }
  if (!ev.active || typeof ev.active !== 'object' || !EVENT_TYPES[ev.active.type]) {
    ev.active = null;
  }
  if (!Array.isArray(ev.history)) ev.history = [];
  ev.history = ev.history.filter((h) => h && EVENT_TYPES[h.type]).slice(-MAX_EVENT_HISTORY);
  if (!ev.lastRun || typeof ev.lastRun !== 'object') ev.lastRun = {};
  for (const type of Object.keys(ev.lastRun)) {
    if (!EVENT_TYPES[type]) delete ev.lastRun[type];
    else ev.lastRun[type] = Math.max(0, num(ev.lastRun[type]));
  }
  if (!ev.votes || typeof ev.votes !== 'object') ev.votes = {};
  pruneVoteWeeks(ev);
  if (!ev.bracket || typeof ev.bracket !== 'object'
      || !Array.isArray(ev.bracket.rounds)) ev.bracket = null;
  // Legacy prediction-bet state from older saves is dropped on load;
  // that system no longer exists. (Stale config/history/active entries
  // for the removed event type are pruned by the loops above.)
  delete ev.predictions;
  return s;
}

function pruneVoteWeeks(ev) {
  const weeks = Object.keys(ev.votes).sort();
  for (const w of weeks.slice(0, Math.max(0, weeks.length - MAX_VOTE_WEEKS))) {
    delete ev.votes[w];
  }
  for (const w of Object.keys(ev.votes)) {
    const v = ev.votes[w];
    if (!v || typeof v !== 'object') { delete ev.votes[w]; continue; }
    if (!v.counts || typeof v.counts !== 'object') v.counts = {};
    if (!v.voters || typeof v.voters !== 'object') v.voters = {};
  }
}

// Panel helpers ----------------------------------------------------------
export function setInterventionEnabled(state, kind, enabled) {
  const s = asActivity(state);
  if (!INTERVENTION_KINDS.includes(kind)) return false;
  s.config.interventions[kind] = Boolean(enabled);
  return true;
}

export function setEventEnabled(state, type, enabled) {
  const s = asActivity(state);
  if (!EVENT_TYPES[type]) return false;
  s.events.config[type].enabled = Boolean(enabled);
  return true;
}

// ------------------------------------------------------------- scheduler
export function readServerStateDetailed(signals = {}) {
  const humans = Math.max(0, num(signals.humansActive30m));
  const msgs = Math.max(0, num(signals.messagesLastHour));
  const vc = Math.max(0, num(signals.vcHumans));
  const fresh = Math.max(0, num(signals.newMembersToday));
  const reasons = [];
  // Activity score 0..~100, humans weighted over raw message count so
  // one person spamming does not read as a popping server.
  const score = Math.round(clamp(
    humans * 9 + Math.min(msgs, 150) * 0.35 + vc * 6 + Math.min(fresh, 10), 0, 100));

  let label;
  if (vc >= 3 || (vc >= 2 && msgs < 60)) {
    label = 'vc-live';
    reasons.push(`${vc} humans in voice`);
  } else if (humans >= 8 || msgs >= 120 || (humans >= 5 && msgs >= 60)) {
    label = 'popping';
    reasons.push(`${humans} humans active, ${msgs} msgs/hr`);
  } else if (humans >= 3 || msgs >= 30) {
    label = 'active';
    reasons.push(`${humans} humans active, ${msgs} msgs/hr`);
  } else if (humans >= 1 || msgs >= 5 || vc >= 1) {
    label = 'quiet';
    reasons.push('a couple humans around, chat slow');
  } else {
    label = 'dead';
    reasons.push('no humans active in 30m');
  }
  if (fresh > 0) reasons.push(`${fresh} new member(s) today`);
  const hour = signals.hour === undefined ? null : clamp(Math.trunc(num(signals.hour)), 0, 23);
  if (hour !== null && (hour >= 2 && hour <= 5) && (label === 'dead' || label === 'quiet')) {
    reasons.push('deep night hours, low activity is normal');
  }
  return { label, score, reasons, humansActive30m: humans, messagesLastHour: msgs, vcHumans: vc };
}

export function readServerState(signals = {}) {
  return readServerStateDetailed(signals).label;
}

// Base candidate weights per server state. 'none' is a real candidate
// whenever humans are already talking — not interrupting is the feature.
// Conversation first: debate / question / trend-topic / hot-take carry
// almost all of the weight in every state. game / wyr / trivia are
// rare seasoning (single digits, long cooldowns, never explored into).
const RARE_KINDS = new Set(['game', 'wyr', 'trivia']);
const BASE_WEIGHTS = {
  dead: {
    question: 30, debate: 22, 'trend-topic': 22, 'hot-take': 16,
    poll: 6, story: 6, wyr: 4, trivia: 3, game: 2
  },
  quiet: {
    debate: 26, question: 24, 'trend-topic': 20, 'hot-take': 16,
    poll: 8, story: 5, roast: 4, wyr: 4, trivia: 3, game: 2
  },
  active: {
    none: 62, 'hot-take': 14, debate: 10, question: 8, 'trend-topic': 6
  },
  popping: { none: 85, 'hot-take': 15 },
  'vc-live': {
    'vc-invite': 34, question: 20, debate: 14, 'trend-topic': 10,
    'hot-take': 8, poll: 6, trivia: 3, wyr: 3, game: 2
  }
};

const REASONS = {
  dead: 'chat is dead, post something easy to answer',
  quiet: 'chat is quiet, start a topic people can argue with',
  active: 'humans are talking, keep it light or stay out of it',
  popping: 'chat is fine on its own, do not interrupt',
  'vc-live': 'voice is live, invite more people in'
};

function effectivenessMap(ctx) {
  const raw = ctx.effectiveness ?? ctx.stats?.perKind ?? ctx.stats
    ?? ctx.activityState?.effectiveness ?? ctx.state?.effectiveness
    ?? ctx.activity?.effectiveness ?? null;
  if (!raw || typeof raw !== 'object') return {};
  return raw.perKind && typeof raw.perKind === 'object' ? raw.perKind : raw;
}

function cooldownUntils(ctx, now) {
  const byKind = {};
  let globalUntil = 0;
  const cd = ctx.cooldowns ?? ctx.activityState?.cooldowns ?? ctx.state?.cooldowns ?? null;
  if (cd && typeof cd === 'object') {
    globalUntil = Math.max(globalUntil, num(cd.globalUntil), num(cd.global));
    const src = cd.byKind && typeof cd.byKind === 'object' ? cd.byKind : cd;
    for (const k of INTERVENTION_KINDS) {
      if (Number.isFinite(Number(src[k]))) byKind[k] = Number(src[k]);
    }
  }
  if (Number.isFinite(Number(ctx.cooldownUntil))) {
    globalUntil = Math.max(globalUntil, Number(ctx.cooldownUntil));
  }
  const globalMs = Number.isFinite(ctx.globalCooldownMs)
    ? ctx.globalCooldownMs
    : ctx.config?.scheduler?.globalCooldownMs ?? DEFAULT_GLOBAL_COOLDOWN_MS;
  if (Number.isFinite(Number(ctx.lastBotActionAt)) && ctx.lastBotActionAt) {
    globalUntil = Math.max(globalUntil, Number(ctx.lastBotActionAt) + globalMs);
  }
  return { globalUntil, byKind, globalMs, now };
}

function kindEnabled(kind, ctx) {
  if (Array.isArray(ctx.disabledKinds) && ctx.disabledKinds.includes(kind)) return false;
  if (ctx.enabled && typeof ctx.enabled === 'object' && ctx.enabled[kind] === false) return false;
  if (ctx.config?.interventions?.[kind] === false) return false;
  if (ctx.activityState?.config?.interventions?.[kind] === false) return false;
  if (ctx.state?.config?.interventions?.[kind] === false) return false;
  return true;
}

function vibeScale(kind, vibe) {
  if (vibe === 'chill') {
    if (kind === 'roast' || kind === 'debate') return 0.3;
    if (kind === 'question' || kind === 'story') return 1.3;
    if (kind === 'hot-take') return 0.7;
  }
  if (vibe === 'chaotic') {
    if (kind === 'roast' || kind === 'debate' || kind === 'hot-take') return 1.8;
    if (kind === 'story') return 0.6;
  }
  return 1;
}

// pickIntervention(serverState, ctx) -> {kind, reason, cooldownMs,
//   retryAfterMs, serverState, explored}
// cooldownMs: for a real kind, the cooldown to apply after sending it;
// for kind 'none' blocked by cooldown, ms until the next slot opens.
// ctx: {now, rng, cooldowns, effectiveness, enabled, config, vibe,
//       hasVc, vcHumans, newMembers, lastBotActionAt,
//       activeHoursOff | inActiveHours:false | activeHours:false}
export function pickIntervention(serverState, ctx = {}) {
  let label = serverState;
  if (label && typeof label === 'object') {
    ctx = { ...label, ...ctx };
    label = label.label ?? label.state ?? label.serverState;
  }
  if (!SERVER_STATES.includes(label)) label = 'quiet';
  const now = Number.isFinite(ctx.now) ? ctx.now : Date.now();
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  const none = (reason, retryAfterMs = 0) => ({
    kind: 'none', reason, cooldownMs: retryAfterMs, retryAfterMs,
    serverState: label, explored: false
  });

  if (ctx.enabled === false || ctx.schedulerEnabled === false
      || ctx.config?.enabled === false || ctx.config?.scheduler?.enabled === false
      || ctx.activityState?.config?.enabled === false
      || ctx.activityState?.config?.scheduler?.enabled === false) {
    return none('activity engine disabled');
  }
  if (ctx.activeHoursOff === true || ctx.inActiveHours === false
      || ctx.activeHours === false || ctx.quietHours === true) {
    return none('outside active hours');
  }
  if (ctx.greetingRecent === true || ctx.lightTouch === true) {
    return none('greeting exchange, backing off', 60_000);
  }

  const { globalUntil, byKind } = cooldownUntils(ctx, now);
  if (globalUntil > now) return none('global cooldown', globalUntil - now);

  const weights = { ...BASE_WEIGHTS[label] };
  const newMembers = ctx.newMembers === true ? 1 : Math.max(0, num(ctx.newMembers));
  if (newMembers > 0 && (label === 'dead' || label === 'quiet')) {
    weights['welcome-back'] = 18;
    weights.question = (weights.question ?? 0) + 6;
  }
  const hasVc = ctx.hasVc ?? (num(ctx.vcHumans) > 0);
  if (hasVc && label === 'dead') weights['vc-invite'] = 10;
  if (ctx.hasVc === false) delete weights['vc-invite'];
  if (ctx.chaosHour === true && label !== 'popping') {
    weights.roast = (weights.roast ?? 4) * 3;
    weights.debate = (weights.debate ?? 8) * 1.5;
    if (weights.none) weights.none *= 0.5;
  }

  const eff = effectivenessMap(ctx);
  const exploration = clamp(
    Number.isFinite(ctx.exploration) ? ctx.exploration
      : ctx.config?.scheduler?.exploration ?? 0.15, 0, 0.6);
  const vibe = ctx.vibe ?? ctx.channelVibe ?? 'normal';

  const candidates = [];
  let earliestRetry = Infinity;
  for (const [kind, base] of Object.entries(weights)) {
    if (kind !== 'none') {
      if (!kindEnabled(kind, ctx)) continue;
      const until = byKind[kind] ?? 0;
      if (until > now) { earliestRetry = Math.min(earliestRetry, until - now); continue; }
    }
    let weight = base * vibeScale(kind, vibe);
    if (kind !== 'none') {
      const entry = eff[kind];
      const score = entry && Number.isFinite(entry.score)
        ? clamp(entry.score, 0, 1)
        : entry && entry.tried
          ? clamp((num(entry.replies) > 0 ? 1 : 0), 0, 1)
          : SCORE_PRIOR;
      // Bounded learning: best kind gets at most ~4x the worst kind's
      // multiplier, so one lucky streak cannot collapse variety.
      weight *= 0.35 + score;
      // Small optimism bonus for barely-tried kinds.
      const tried = num(entry?.tried);
      if (tried < 3) weight *= 1.15;
    }
    if (weight > 0) candidates.push({ kind, weight });
  }
  if (!candidates.length) {
    return none('every fitting intervention is on cooldown or disabled',
      Number.isFinite(earliestRetry) ? earliestRetry : 0);
  }

  let chosen;
  let explored = false;
  const real = candidates.filter((c) => c.kind !== 'none');
  if (real.length > 1 && rng() < exploration) {
    // Bounded exploration: sqrt-weighted among eligible kinds (flatter
    // than the main weights so untried kinds get chances, but the
    // conversation kinds still dominate), never INTO interrupting a
    // popping/active room, and never into the rare game-ish kinds —
    // those stay rare on purpose.
    const explorable = real.filter((c) => !RARE_KINDS.has(c.kind));
    const pool = explorable.length ? explorable : real;
    const total = pool.reduce((sum, c) => sum + Math.sqrt(c.weight), 0);
    let roll = rng() * total;
    chosen = pool[pool.length - 1];
    for (const c of pool) {
      roll -= Math.sqrt(c.weight);
      if (roll <= 0) { chosen = c; break; }
    }
    explored = true;
  } else {
    const total = candidates.reduce((sum, c) => sum + c.weight, 0);
    let roll = rng() * total;
    chosen = candidates[candidates.length - 1];
    for (const c of candidates) {
      roll -= c.weight;
      if (roll <= 0) { chosen = c; break; }
    }
  }

  if (chosen.kind === 'none') return none(REASONS[label]);
  const perKind = ctx.config?.scheduler?.perKindCooldownMs
    ?? ctx.activityState?.config?.scheduler?.perKindCooldownMs
    ?? DEFAULT_KIND_COOLDOWNS_MS;
  const cooldownMs = Math.round(
    (perKind[chosen.kind] ?? DEFAULT_KIND_COOLDOWNS_MS[chosen.kind] ?? 45 * MIN)
    * (vibe === 'chill' ? 1.25 : vibe === 'chaotic' ? 0.8 : 1));
  return {
    kind: chosen.kind,
    reason: `${REASONS[label]} (${chosen.kind})`,
    cooldownMs, retryAfterMs: 0, serverState: label, explored
  };
}

// ---------------------------------------------------------- effectiveness
export function recordIntervention(state, { kind, channelId = null, at = Date.now() } = {}) {
  const s = asActivity(state);
  if (!INTERVENTION_KINDS.includes(kind)) return null;
  const entry = s.effectiveness[kind];
  entry.tried += 1;
  entry.lastAt = at;
  entry.score = scoreOf(entry);
  s.totals.tried += 1;
  s.lastInterventionAt = at;
  s.interventions.push({ kind, channelId: channelId ?? null, at });
  s.interventions = s.interventions.slice(-MAX_INTERVENTION_HISTORY);
  const cd = s.config.scheduler;
  s.cooldowns.globalUntil = Math.max(s.cooldowns.globalUntil, at + cd.globalCooldownMs);
  s.cooldowns.byKind[kind] = Math.max(
    s.cooldowns.byKind[kind] ?? 0,
    at + (cd.perKindCooldownMs[kind] ?? DEFAULT_KIND_COOLDOWNS_MS[kind]));
  return entry;
}

// Report what happened after an intervention. Call once per
// intervention, ideally ~15-30m later. Late replies still count, just
// discounted — a reply 3 hours later was probably not caused by us.
export function recordInterventionOutcome(state, {
  kind, humanReplies = 0, withinMs = REPLY_WINDOW_MS, at = Date.now()
} = {}) {
  const s = asActivity(state);
  if (!INTERVENTION_KINDS.includes(kind)) return null;
  const entry = s.effectiveness[kind];
  if (entry.tried === 0) entry.tried = 1; // outcome without a record still teaches
  const replies = clamp(Math.trunc(num(humanReplies)), 0, 50);
  const weight = withinMs <= 15 * MIN ? 1
    : withinMs <= 30 * MIN ? 0.7
      : withinMs <= 60 * MIN ? 0.4 : 0.15;
  entry.outcomes += 1;
  entry.replies += +(Math.min(replies, 10) * weight).toFixed(2);
  if (replies > 0) {
    entry.replyEvents += weight;
    entry.lastReplyAt = at;
  }
  // Rolling decay keeps counters bounded and recent data dominant.
  if (entry.tried > EFFECTIVENESS_DECAY_AT) {
    entry.tried = Math.ceil(entry.tried / 2);
    entry.outcomes = Math.ceil(entry.outcomes / 2);
    entry.replies = +(entry.replies / 2).toFixed(2);
    entry.replyEvents = +(entry.replyEvents / 2).toFixed(2);
  }
  entry.score = scoreOf(entry);
  entry.avgReplies = entry.outcomes ? +(entry.replies / entry.outcomes).toFixed(2) : 0;
  s.totals.outcomes += 1;
  s.totals.replies += replies;
  return entry;
}

export function activityAnalytics(state) {
  const s = asActivity(state);
  const perKind = {};
  const kinds = [];
  for (const kind of INTERVENTION_KINDS) {
    const e = s.effectiveness[kind];
    const row = {
      kind, tried: e.tried, outcomes: e.outcomes, replies: e.replies,
      replyRate: e.outcomes ? +(e.replyEvents / e.outcomes).toFixed(3) : 0,
      score: +e.score.toFixed(3), avgReplies: e.avgReplies, lastAt: e.lastAt
    };
    perKind[kind] = row;
    kinds.push(row);
  }
  kinds.sort((a, b) => b.score - a.score || b.tried - a.tried);
  const triedKinds = kinds.filter((k) => k.tried > 0);
  const confident = triedKinds.filter((k) => k.outcomes >= 3);
  const pool = confident.length ? confident : triedKinds;
  const eventsRun = {};
  for (const h of s.events.history) eventsRun[h.type] = (eventsRun[h.type] ?? 0) + 1;
  return {
    totals: {
      tried: s.totals.tried, outcomes: s.totals.outcomes, replies: s.totals.replies,
      replyRate: s.totals.outcomes
        ? +(kinds.reduce((sum, k) => sum + s.effectiveness[k.kind].replyEvents, 0)
          / Math.max(1, kinds.reduce((sum, k) => sum + k.outcomes, 0))).toFixed(3)
        : 0
    },
    perKind, kinds,
    best: pool.length ? pool[0] : null,
    worst: pool.length ? pool[pool.length - 1] : null,
    lastInterventionAt: s.lastInterventionAt,
    events: {
      active: s.events.active?.type ?? null,
      run: eventsRun,
      totalRun: s.events.history.length,
      lastRun: { ...s.events.lastRun }
    }
  };
}

export function activityStats(state) {
  const s = asActivity(state);
  const a = activityAnalytics(s);
  return {
    enabled: s.config.enabled && s.config.scheduler.enabled,
    eventsEnabled: s.config.events.enabled,
    interventions: a.totals.tried,
    replies: a.totals.replies,
    replyRate: a.totals.replyRate,
    bestKind: a.best?.kind ?? null,
    worstKind: a.worst?.kind ?? null,
    lastInterventionAt: s.lastInterventionAt,
    activeEvent: s.events.active
      ? { type: s.events.active.type, endsAt: s.events.active.endsAt } : null,
    eventsRun: s.events.history.length,
    voteWeeks: Object.keys(s.events.votes).length,
    bracketChampion: bracketChampion(s)
  };
}

// ----------------------------------------------------------------- lines
// Tone rule (Jiah, hard): dry, short, lowercase, a little mean,
// understated. No emoji, no hype, no brand-account lines, no
// explained jokes. If a line sounds like a school assembly, cut it.
const ANNOUNCE = {
  'daily-question': [
    'daily question{topic}. answer it or dont',
    'question of the day{topic}. one answer each'
  ],
  'trivia-night': [
    'trivia night{topic}. first right answer gets the point',
    'trivia{topic}. wrong answers are public btw'
  ],
  'roast-tournament': [
    'roast tournament. bracket is set, chat votes each round',
    'roast tournament{topic}. chat votes'
  ],
  'debate-league': [
    'debate league{topic}. pick a side',
    'debate{topic}. both sides get argued either way'
  ],
  'wyr-marathon': [
    'wyr marathon. pick one, neither is not an answer',
    'would you rather, back to back. pick one'
  ],
  'bot-of-week': [
    'bot of the week vote is open. one vote each',
    'vote bot of the week. thats it'
  ],
  'chaos-hour': [
    'chaos hour. next 60 minutes the bots are worse',
    'chaos hour started. blame the schedule'
  ]
};

const RECAP = {
  'daily-question': ['daily question done{winner}. tomorrow again'],
  'trivia-night': ['trivia over{winner}. scores are final'],
  'roast-tournament': ['roast tournament done{winner}. bracket closed'],
  'debate-league': ['debate over{winner}. nobody changed their mind'],
  'wyr-marathon': ['wyr marathon done{winner}. noted'],
  'bot-of-week': ['bot of the week{winner}. the others know'],
  'chaos-hour': ['chaos hour over{winner}. back to normal settings']
};

const cleanLine = (text) => String(text ?? '')
  .replace(/\|{3,}/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();

export function eventAnnouncement(type, { topic = null, rng = Math.random } = {}) {
  const lines = ANNOUNCE[type];
  if (!lines) return null;
  const cleanTopic = topic ? cleanLine(topic).slice(0, 60) : null;
  return cleanLine(pickRng(rng, lines)
    .replace('{topic}', cleanTopic ? `: ${cleanTopic}` : ''));
}

export function eventRecap(type, results = {}, { rng = Math.random } = {}) {
  const lines = RECAP[type];
  if (!lines) return null;
  const winner = results?.winner ?? results?.champion ?? results?.top ?? null;
  const cleanWinner = winner ? cleanLine(winner).slice(0, 60) : null;
  return cleanLine(pickRng(rng, lines)
    .replace('{winner}', cleanWinner ? `: ${cleanWinner}` : ''));
}

// ------------------------------------------------------------ scheduling
function localParts(now, timeZone) {
  const d = new Date(now);
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone, weekday: 'short', hour: 'numeric', minute: 'numeric',
        hourCycle: 'h23'
      }).formatToParts(d);
      const get = (t) => parts.find((p) => p.type === t)?.value;
      const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      return {
        dayOfWeek: days[get('weekday')] ?? d.getDay(),
        hour: num(get('hour')) % 24, minute: num(get('minute'))
      };
    } catch { /* bad tz: fall through to local */ }
  }
  return { dayOfWeek: d.getDay(), hour: d.getHours(), minute: d.getMinutes() };
}

const MIN_EVENT_GAP_MS = {
  daily: 18 * 60 * MIN, weekly: 5.5 * 24 * 60 * MIN, weekend: 5.5 * 24 * 60 * MIN
};
// How late an event may still start after its slot (parent may tick
// hourly, server may have been quiet). Chaos hour only inside its hour.
const START_GRACE_MS = 4 * 60 * MIN;

// dueEvents(state, {now, timeZone, dayOfWeek, hour, minute, humans})
// -> [{type, label, schedule, durationMs, minHumans, reason}]
export function dueEvents(state, ctx = {}) {
  const s = asActivity(state);
  if (!s.config.enabled || !s.config.events.enabled) return [];
  if (s.events.active && s.config.events.maxConcurrent <= 1) return [];
  const now = Number.isFinite(ctx.now) ? ctx.now : Date.now();
  const parts = localParts(now, ctx.timeZone);
  const dayOfWeek = ctx.dayOfWeek === undefined ? parts.dayOfWeek : clamp(Math.trunc(ctx.dayOfWeek), 0, 6);
  const hour = ctx.hour === undefined ? parts.hour : clamp(Math.trunc(ctx.hour), 0, 23);
  const minute = ctx.minute === undefined ? parts.minute : clamp(Math.trunc(ctx.minute), 0, 59);
  const humans = ctx.humans ?? ctx.humansActive ?? ctx.humanCount;
  const due = [];
  for (const type of EVENT_TYPE_LIST) {
    const cfg = s.events.config[type];
    if (!cfg.enabled) continue;
    if (s.events.active?.type === type) continue;
    const sched = cfg.schedule;
    if (sched.kind !== 'daily' && !sched.days.includes(dayOfWeek)) continue;
    const slotMinutes = sched.hour * 60 + sched.minute;
    const nowMinutes = hour * 60 + minute;
    const grace = type === 'chaos-hour' ? 60 : START_GRACE_MS / MIN;
    if (nowMinutes < slotMinutes || nowMinutes >= slotMinutes + grace) continue;
    const last = s.events.lastRun[type] ?? 0;
    if (last && now - last < (MIN_EVENT_GAP_MS[sched.kind] ?? MIN_EVENT_GAP_MS.weekly)) continue;
    const meta = EVENT_TYPES[type];
    if (humans !== undefined && num(humans) < meta.minHumans) continue;
    due.push({
      type, label: meta.label, schedule: clone(sched),
      durationMs: meta.durationMs, minHumans: meta.minHumans,
      reason: `${meta.label} is scheduled now (${sched.kind})`
    });
  }
  return due;
}

const sanitizeParticipants = (list) => [...new Set(
  (Array.isArray(list) ? list : []).map((p) => String(p)).filter(Boolean)
)].slice(0, MAX_PARTICIPANTS);

export function startEvent(state, type, {
  now = Date.now(), topic = null, participants = [], channelId = null,
  rng = Math.random, force = false
} = {}) {
  const s = asActivity(state);
  const meta = EVENT_TYPES[type];
  if (!meta) return null;
  if (!force && (!s.config.enabled || !s.config.events.enabled
      || !s.events.config[type].enabled)) return null;
  if (s.events.active && !force) return null;
  const cleanTopic = topic ? String(topic).slice(0, 140) : null;
  const roster = sanitizeParticipants(participants);
  const active = {
    id: `${type}-${now}`,
    type, label: meta.label, status: 'active',
    startedAt: now, endsAt: now + meta.durationMs,
    topic: cleanTopic, channelId: channelId ?? null,
    participants: roster, scores: {}, rounds: 0,
    announcement: eventAnnouncement(type, { topic: cleanTopic, rng })
  };
  s.events.active = active;
  s.events.lastRun[type] = now;
  if (type === 'roast-tournament' && roster.length >= 2) {
    s.events.bracket = createBracket(roster);
  }
  return active;
}

function sanitizeResults(results) {
  if (!results) return {};
  if (typeof results === 'string') return { summary: results.slice(0, 200) };
  const out = {};
  for (const k of ['winner', 'champion', 'top', 'summary']) {
    if (results[k] !== undefined) out[k] = String(results[k]).slice(0, 200);
  }
  if (Number.isFinite(results.score)) out.score = results.score;
  if (Number.isFinite(results.participants)) out.participants = results.participants;
  if (Array.isArray(results.placements)) {
    out.placements = results.placements.slice(0, 10).map((p) => String(p).slice(0, 80));
  }
  if (results.scores && typeof results.scores === 'object') {
    out.scores = Object.fromEntries(Object.entries(results.scores)
      .slice(0, MAX_PARTICIPANTS)
      .map(([k, v]) => [String(k).slice(0, 64), num(v)]));
  }
  return out;
}

// endEvent(state, {now, results, rng}) -> {event, recap, results} | null
export function endEvent(state, { now = Date.now(), results = {}, rng = Math.random } = {}) {
  const s = asActivity(state);
  const active = s.events.active;
  if (!active) return null;
  const clean = sanitizeResults(results);
  if (!clean.winner && active.type === 'roast-tournament') {
    const champ = bracketChampion(s);
    if (champ) clean.winner = champ;
  }
  const recap = eventRecap(active.type, clean, { rng });
  const entry = {
    type: active.type, startedAt: active.startedAt, endedAt: now,
    topic: active.topic, participants: active.participants.length,
    results: clean, recap
  };
  s.events.history.push(entry);
  s.events.history = s.events.history.slice(-MAX_EVENT_HISTORY);
  s.events.active = null;
  return { event: entry, recap, results: clean };
}

export function eventExpired(state, now = Date.now()) {
  const s = asActivity(state);
  return Boolean(s.events.active && now >= s.events.active.endsAt);
}

// ---------------------------------------------------------------- trivia
// [category, question, choices, answerIndex, aliases?]
const TRIVIA_RAW = [
  ['general', 'what is the capital of japan?', ['seoul', 'tokyo', 'beijing', 'bangkok'], 1],
  ['science', 'h2o is better known as what?', ['salt', 'oxygen', 'water', 'hydrogen'], 2],
  ['science', 'which planet is the biggest in our solar system?', ['saturn', 'neptune', 'earth', 'jupiter'], 3],
  ['gaming', 'who is marios brother?', ['wario', 'luigi', 'toad', 'yoshi'], 1],
  ['science', 'what is the chemical symbol for gold?', ['gd', 'ag', 'au', 'go'], 2],
  ['general', 'how many continents are there?', ['5', '6', '7', '8'], 2],
  ['general', 'what is the fastest land animal?', ['lion', 'horse', 'cheetah', 'gazelle'], 2],
  ['anime', 'naruto comes from which village?', ['hidden sand', 'hidden leaf', 'hidden mist', 'hidden cloud'], 1, ['leaf', 'konoha']],
  ['anime', 'who captains the straw hats in one piece?', ['zoro', 'sanji', 'luffy', 'ace'], 2, ['monkey d luffy']],
  ['sports', 'the fifa world cup happens every how many years?', ['2', '3', '4', '5'], 2],
  ['sports', 'how high is a basketball hoop in feet?', ['8', '9', '10', '11'], 2],
  ['general', 'who was the first person on the moon?', ['buzz aldrin', 'neil armstrong', 'yuri gagarin', 'michael collins'], 1],
  ['science', 'at what temp does water boil at sea level, in celsius?', ['90', '95', '100', '120'], 2],
  ['general', 'who wrote hamlet?', ['dickens', 'shakespeare', 'austen', 'tolkien'], 1],
  ['general', 'what currency does the uk use?', ['euro', 'dollar', 'franc', 'pound'], 3, ['pound sterling']],
  ['geography', 'which is the largest ocean?', ['atlantic', 'indian', 'arctic', 'pacific'], 3],
  ['internet', 'discord launched in which year?', ['2013', '2015', '2017', '2019'], 1],
  ['gaming', 'valorant was made by which studio?', ['epic games', 'riot games', 'valve', 'bungie'], 1, ['riot']],
  ['gaming', 'fortnite was made by which studio?', ['epic games', 'ea', 'ubisoft', 'activision'], 0, ['epic']],
  ['gaming', 'gta v is set in which fictional city?', ['liberty city', 'vice city', 'los santos', 'san fierro'], 2],
  ['anime', 'pikachu is which type?', ['fire', 'water', 'electric', 'grass'], 2],
  ['anime', 'who is the main character of attack on titan?', ['levi', 'eren yeager', 'armin', 'mikasa'], 1, ['eren']],
  ['anime', 'who is the main character of demon slayer?', ['zenitsu', 'inosuke', 'tanjiro', 'rengoku'], 2, ['tanjiro kamado']],
  ['anime', 'gojos inherited technique in jujutsu kaisen is called what?', ['sharingan', 'limitless', 'bankai', 'gear fifth'], 1],
  ['music', 'which kendrick lamar album won a pulitzer prize?', ['good kid maad city', 'to pimp a butterfly', 'damn', 'mr morale'], 2, ['damn.']],
  ['music', 'beyonce first got famous in which group?', ['tlc', 'destinys child', 'spice girls', 'en vogue'], 1],
  ['music', 'michael jacksons nickname was king of what?', ['rock', 'soul', 'pop', 'funk'], 2],
  ['sports', 'which country has won the most fifa world cups?', ['germany', 'argentina', 'brazil', 'france'], 2],
  ['sports', 'how many rings are on the olympic flag?', ['4', '5', '6', '7'], 1],
  ['science', 'how many bones are in an adult human body?', ['186', '206', '226', '256'], 1],
  ['science', 'dna is shaped like a double what?', ['circle', 'helix', 'ladder', 'spiral staircase'], 1],
  ['science', 'roughly how fast is light, in km per second?', ['30000', '150000', '300000', '1000000'], 2],
  ['geography', 'what is the capital of australia?', ['sydney', 'melbourne', 'canberra', 'perth'], 2],
  ['geography', 'what is the capital of canada?', ['toronto', 'vancouver', 'ottawa', 'montreal'], 2],
  ['geography', 'what is the largest hot desert on earth?', ['gobi', 'sahara', 'mojave', 'kalahari'], 1],
  ['geography', 'mount everest sits in which mountain range?', ['andes', 'alps', 'himalayas', 'rockies'], 2],
  ['general', 'who wrote harry potter?', ['j r r tolkien', 'j k rowling', 'c s lewis', 'roald dahl'], 1, ['rowling']],
  ['movies', 'iron mans real name is what?', ['bruce wayne', 'tony stark', 'steve rogers', 'peter parker'], 1],
  ['movies', 'darth vaders birth name is what?', ['luke skywalker', 'anakin skywalker', 'obi wan kenobi', 'kylo ren'], 1, ['anakin']],
  ['tv', 'walter whites alias in breaking bad is what?', ['gus', 'heisenberg', 'saul', 'tuco'], 1],
  ['tv', 'who is the boss in the office (us)?', ['jim halpert', 'dwight schrute', 'michael scott', 'ryan howard'], 2],
  ['tv', 'the coffee shop in friends is called what?', ['central perk', 'lukes diner', 'the max', 'monks cafe'], 0],
  ['food', 'sushi comes from which country?', ['china', 'korea', 'japan', 'thailand'], 2],
  ['food', 'guacamole is mainly made from what?', ['tomato', 'avocado', 'onion', 'pepper'], 1],
  ['general', 'how many pieces does each chess player start with?', ['12', '14', '16', '18'], 2],
  ['general', 'opposite sides of a standard die always add up to what?', ['6', '7', '8', '9'], 1],
  ['general', 'how many cards are in a standard deck, no jokers?', ['48', '50', '52', '54'], 2],
  ['gaming', 'robloxs in game currency is called what?', ['v bucks', 'robux', 'minecoins', 'gems'], 1],
  ['gaming', 'the main map in league of legends is called what?', ['dust 2', 'summoners rift', 'kings canyon', 'bind'], 1],
  ['gaming', 'in cs2, the famous one shot sniper rifle is the what?', ['ak 47', 'awp', 'deagle', 'mp9'], 1],
  ['gaming', 'apex legends is what genre?', ['moba', 'battle royale', 'racing', 'rts'], 1],
  ['gaming', 'elden ring was made by which studio?', ['fromsoftware', 'cd projekt red', 'bethesda', 'santa monica'], 0],
  ['gaming', 'the hero of most zelda games is named what?', ['zelda', 'link', 'ganon', 'epona'], 1],
  ['gaming', 'sonic the hedgehog collects what?', ['coins', 'stars', 'rings', 'gems'], 2],
  ['gaming', 'in among us, the traitors are called what?', ['crewmates', 'impostors', 'ghosts', 'engineers'], 1, ['imposters']],
  ['internet', 'tiktoks parent company is called what?', ['meta', 'bytedance', 'tencent', 'alphabet'], 1],
  ['internet', 'youtube launched in which year?', ['2003', '2005', '2007', '2009'], 1],
  ['internet', 'the doge meme dog is which breed?', ['corgi', 'shiba inu', 'husky', 'pomeranian'], 1, ['shiba']],
  ['tech', 'in gaming, ping measures what?', ['frame rate', 'latency', 'download speed', 'resolution'], 1],
  ['tech', 'ram is which kind of memory?', ['permanent', 'volatile', 'optical', 'magnetic'], 1],
  ['gaming', 'minecrafts default character is named what?', ['alex', 'steve', 'creeper', 'herobrine'], 1],
  ['anime', 'in dragon ball, gokus signature move is the what?', ['rasengan', 'kamehameha', 'chidori', 'final flash'], 1],
  ['music', 'how many strings does a standard guitar have?', ['4', '5', '6', '7'], 2],
  ['food', 'which fruit keeps the doctor away, allegedly?', ['banana', 'apple', 'pear', 'grape'], 1]
];

export const TRIVIA_BANK = Object.freeze(TRIVIA_RAW.map(
  ([category, question, choices, answer, aliases = []], i) => Object.freeze({
    id: `trivia-${i + 1}`, category, question,
    choices: Object.freeze([...choices]), answer,
    answerText: choices[answer], aliases: Object.freeze([...aliases])
  })));

const normalizeGuess = (v) => String(v ?? '').toLowerCase()
  .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// triviaRound(rng, usedIds) or triviaRound({rng, usedIds, category}).
// Choices come back shuffled; `answer` is the index into the shuffled
// choices, `answerText` the text. Parent tracks usedIds per event.
export function triviaRound(rngOrOpts = Math.random, usedIdsArg = []) {
  const opts = typeof rngOrOpts === 'function'
    ? { rng: rngOrOpts, usedIds: usedIdsArg }
    : (rngOrOpts ?? {});
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const used = new Set(opts.usedIds ?? []);
  let pool = TRIVIA_BANK.filter((q) => !used.has(q.id));
  if (opts.category) {
    const inCat = pool.filter((q) => q.category === opts.category);
    if (inCat.length) pool = inCat;
  }
  if (!pool.length) pool = [...TRIVIA_BANK]; // exhausted: recycle rather than die
  const q = pickRng(rng, pool);
  const order = q.choices.map((text, i) => ({ text, correct: i === q.answer }));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return {
    id: q.id, category: q.category, question: q.question,
    choices: order.map((o) => o.text),
    answer: order.findIndex((o) => o.correct),
    answerText: q.answerText, aliases: [...q.aliases]
  };
}

// Accepts a round object or a bank id; guess may be an index, a letter
// (a-d), or free text ("Tokyo", "the hidden leaf village").
export function checkTriviaAnswer(roundOrId, guess) {
  const round = typeof roundOrId === 'string'
    ? TRIVIA_BANK.find((q) => q.id === roundOrId)
    : roundOrId;
  if (!round) return false;
  if (typeof guess === 'number') return guess === round.answer;
  const g = normalizeGuess(guess);
  if (!g) return false;
  if (/^[a-d]$/.test(g)) return g.charCodeAt(0) - 97 === round.answer;
  const answerText = round.answerText ?? round.choices?.[round.answer] ?? '';
  const accepted = [answerText, ...(round.aliases ?? [])].map(normalizeGuess);
  if (accepted.includes(g)) return true;
  // Forgiving containment for typed answers: "its tokyo obviously".
  return accepted.some((a) => a.length >= 3
    && new RegExp(`(^| )${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(g));
}

// -------------------------------------------------------- roast bracket
export function createBracket(participants = []) {
  const roster = sanitizeParticipants(participants).slice(0, MAX_BRACKET_SIZE);
  const bracket = {
    participants: roster, rounds: [], round: 0,
    champion: roster.length === 1 ? roster[0] : null, createdAt: Date.now()
  };
  if (roster.length >= 2) bracket.rounds.push(pairRound(roster));
  return bracket;
}

function pairRound(players) {
  const matches = [];
  let rest = [...players];
  if (rest.length % 2 === 1) {
    // Top seed gets the bye, everyone else fights.
    matches.push({ a: rest[0], b: null, winner: rest[0], bye: true });
    rest = rest.slice(1);
  }
  for (let i = 0; i < rest.length; i += 2) {
    matches.push({ a: rest[i], b: rest[i + 1], winner: null, bye: false });
  }
  return matches;
}

function resolveBracket(stateOrBracket) {
  if (!stateOrBracket || typeof stateOrBracket !== 'object') return null;
  if (Array.isArray(stateOrBracket.rounds)) return stateOrBracket;
  const s = asActivity(stateOrBracket);
  return s.events.bracket;
}

export function currentMatch(stateOrBracket) {
  const bracket = resolveBracket(stateOrBracket);
  if (!bracket || bracket.champion) return null;
  const round = bracket.rounds[bracket.round] ?? [];
  return round.find((m) => !m.winner && m.a && m.b) ?? null;
}

export function bracketChampion(stateOrBracket) {
  return resolveBracket(stateOrBracket)?.champion ?? null;
}

// advanceBracket(stateOrBracket, winnerId)
// -> {bracket, champion, nextMatch, advanced, round}
export function advanceBracket(stateOrBracket, winnerId) {
  const bracket = resolveBracket(stateOrBracket);
  if (!bracket) return { bracket: null, champion: null, nextMatch: null, advanced: false, round: 0 };
  const fail = { bracket, champion: bracket.champion, nextMatch: currentMatch(bracket), advanced: false, round: bracket.round };
  if (bracket.champion) return fail;
  const match = currentMatch(bracket);
  if (!match || (winnerId !== match.a && winnerId !== match.b)) return fail;
  match.winner = winnerId;
  const round = bracket.rounds[bracket.round];
  if (round.every((m) => m.winner)) {
    const winners = round.map((m) => m.winner);
    if (winners.length === 1) {
      bracket.champion = winners[0];
    } else {
      bracket.round += 1;
      bracket.rounds.push(pairRound(winners));
    }
  }
  return {
    bracket, champion: bracket.champion,
    nextMatch: currentMatch(bracket), advanced: true, round: bracket.round
  };
}

// --------------------------------------------------------- bot-of-week
export function weekKeyFor(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day); // nearest Thursday decides the ISO year
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function castVote(state, userId, botId, weekKey = weekKeyFor()) {
  const s = asActivity(state);
  if (!userId || !botId) return null;
  const key = String(weekKey);
  if (!s.events.votes[key]) s.events.votes[key] = { counts: {}, voters: {} };
  const week = s.events.votes[key];
  const voter = String(userId);
  const bot = String(botId);
  const previous = week.voters[voter];
  if (!previous && Object.keys(week.voters).length >= MAX_VOTERS_PER_WEEK) return null;
  let changed = false;
  if (previous && previous !== bot) {
    week.counts[previous] = Math.max(0, (week.counts[previous] ?? 0) - 1);
    if (week.counts[previous] === 0) delete week.counts[previous];
    changed = true;
  }
  if (previous !== bot) week.counts[bot] = (week.counts[bot] ?? 0) + 1;
  week.voters[voter] = bot;
  pruneVoteWeeks(s.events);
  return {
    weekKey: key, botId: bot, votes: week.counts[bot] ?? 0,
    total: Object.keys(week.voters).length, changed
  };
}

export function tallyVotes(state, weekKey) {
  const s = asActivity(state);
  const weeks = Object.keys(s.events.votes).sort();
  const key = weekKey ? String(weekKey) : weeks[weeks.length - 1] ?? weekKeyFor();
  const week = s.events.votes[key] ?? { counts: {}, voters: {} };
  const ranking = Object.entries(week.counts)
    .map(([botId, votes]) => ({ botId, votes }))
    .sort((a, b) => b.votes - a.votes || a.botId.localeCompare(b.botId));
  return {
    weekKey: key, counts: { ...week.counts }, ranking,
    total: Object.keys(week.voters).length,
    winner: ranking[0]?.botId ?? null
  };
}

// ------------------------------------------------------------- chaos hour
// isChaosHour(configOrState, now, {timeZone, dayOfWeek, hour})
// config may be: activity state, activity config, events config for
// 'chaos-hour', or a bare {enabled, days, startHour, endHour}.
export function isChaosHour(config = {}, now = Date.now(), opts = {}) {
  let chaos = null;
  let enabled = true;
  if (config && typeof config === 'object') {
    if (config.config?.chaosHour || config.events) { // activity state
      const s = asActivity(config);
      chaos = s.config.chaosHour;
      enabled = s.config.enabled && s.config.events.enabled
        && s.events.config['chaos-hour'].enabled;
    } else if (config.chaosHour) { // activity config
      chaos = { ...DEFAULT_ACTIVITY_CONFIG.chaosHour, ...config.chaosHour };
      enabled = config.enabled !== false;
    } else if (config['chaos-hour']) { // events config map
      const sched = config['chaos-hour'].schedule ?? {};
      chaos = {
        enabled: config['chaos-hour'].enabled !== false,
        days: sched.days ?? [5, 6],
        startHour: sched.hour ?? 20, endHour: (sched.hour ?? 20) + 1
      };
    } else if (config.schedule) { // single event config
      chaos = {
        enabled: config.enabled !== false,
        days: config.schedule.days ?? [5, 6],
        startHour: config.schedule.hour ?? 20,
        endHour: (config.schedule.hour ?? 20) + 1
      };
    } else {
      chaos = { ...DEFAULT_ACTIVITY_CONFIG.chaosHour, ...config };
    }
  }
  chaos ??= { ...DEFAULT_ACTIVITY_CONFIG.chaosHour };
  if (!enabled || chaos.enabled === false) return false;
  let dayOfWeek; let hour;
  if (now && typeof now === 'object' && !(now instanceof Date)
      && (now.dayOfWeek !== undefined || now.hour !== undefined)) {
    dayOfWeek = now.dayOfWeek; hour = now.hour;
  } else {
    const parts = localParts(now instanceof Date ? now.getTime() : num(now, Date.now()),
      opts.timeZone);
    dayOfWeek = parts.dayOfWeek; hour = parts.hour;
  }
  if (opts.dayOfWeek !== undefined) dayOfWeek = opts.dayOfWeek;
  if (opts.hour !== undefined) hour = opts.hour;
  const days = Array.isArray(chaos.days) && chaos.days.length ? chaos.days : [5, 6];
  if (!days.includes(clamp(Math.trunc(num(dayOfWeek)), 0, 6))) return false;
  const start = clamp(Math.trunc(num(chaos.startHour, 20)), 0, 23);
  const end = clamp(Math.trunc(num(chaos.endHour, 21)), 0, 24);
  const h = clamp(Math.trunc(num(hour)), 0, 23);
  if (start === end) return false;
  return start < end ? (h >= start && h < end) : (h >= start || h < end);
}
