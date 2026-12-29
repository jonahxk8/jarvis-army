// Crash recovery — persist in-flight sessions so a restart resumes
// or gracefully closes them instead of silently dropping the bit.
//
// Pure logic + state hooks: no I/O, no discord.js, no core.js.
// The caller (chat.js / index.js, wired by the coordinator) owns
// sending and persistence; this module owns the snapshot shape,
// the idempotency markers, and the resume-vs-close decision.
//
// Snapshot shape (state.recovery.sessions[id]):
//   {
//     id, kind, channelId, guildId, status: 'active',
//     step,              // index of the NEXT unsent step
//     lastSentStep,      // index of the last confirmed-sent step (-1 = none)
//     lastSentMessageId, // Discord message id of that step, if known
//     lastSentText,      // truncated copy, for dedupe/debug
//     pendingStep,       // step claimed (beginStep) but not confirmed
//     sentKeys,          // ["<id>:<step>", ...] bounded idempotency log
//     cast, target,      // labels / {id,name} when relevant
//     payload,           // kind-specific serializable data; payload.plan
//                        // is [{label,text,role}] pre-generated lines
//     createdAt, updatedAt
//   }
//
// At-most-once sends: call beginStep() + persist BEFORE sending,
// markSent() + persist after. If the process dies between the two,
// the step is "pending" on boot and recovery SKIPS it (it may
// already be in the channel) rather than risking a duplicate line.
// A skipped line is a shrug; a repeated line reads broken.
//
// Resume windows: a session idle longer than its kind's window is
// stale — close it with one dry line instead of resuming a bit
// nobody remembers. Windows are per kind, overridable per call.

import crypto from 'node:crypto';

export const SESSION_KINDS = Object.freeze([
  'convo', 'debate', 'pack', 'game', 'event', 'activity'
]);

// How long a session may sit untouched and still resume on boot.
export const RESUME_WINDOW_MS = Object.freeze({
  convo: 15 * 60_000,
  debate: 15 * 60_000,
  pack: 10 * 60_000,
  game: 10 * 60_000,
  event: 30 * 60_000,
  activity: 30 * 60_000
});

// Older than this, don't even close gracefully — just drop it.
// Sending "anyway" a day later is worse than silence.
export const DROP_AFTER_MS = 24 * 60 * 60_000;

export const MAX_SESSIONS = 64;
export const MAX_CLOSED = 32;
export const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_SENT_KEYS = 64;
const MAX_PLAN_LINES = 64;

// One dry line per kind for a stale close. Candidates only — the
// coordinator may pick/skip; claimClose() makes sure whichever
// line is chosen is offered at most once across restarts.
export const CLOSE_LINES = Object.freeze({
  convo: 'lost the thread. moving on',
  debate: 'debate died. nobody won, both takes were mid',
  pack: 'pack got interrupted. ur free, for now',
  game: 'game died mid-round. pretend it never happened',
  event: 'event got cut short. thats on the servers, not me',
  activity: 'that died halfway. anyway'
});

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

// Deep-clone through JSON, rejecting anything that does not
// survive the trip intact (functions, Maps, cycles, BigInt...).
// Returns null when the value is not safely serializable.
export function serializableClone(value) {
  if (value === undefined) return null;
  let json;
  try { json = JSON.stringify(value); } catch { return null; }
  if (typeof json !== 'string') return null;
  if (json.length > MAX_PAYLOAD_BYTES) return null;
  // Functions/symbols inside objects are silently dropped by
  // JSON.stringify — that would corrupt a snapshot quietly, so
  // walk once and reject them outright.
  const seen = new Set();
  const walk = (v) => {
    if (typeof v === 'function' || typeof v === 'symbol'
      || typeof v === 'bigint') return false;
    if (v && typeof v === 'object') {
      if (seen.has(v)) return false;
      seen.add(v);
      if (!Array.isArray(v) && !isPlainObject(v)
        && Object.getPrototypeOf(v) !== null) return false;
      return Object.values(v).every(walk);
    }
    return true;
  };
  if (!walk(value)) return null;
  return JSON.parse(json);
}

export function ensureRecoveryState(state = {}) {
  if (!isPlainObject(state)) state = {};
  if (!isPlainObject(state.recovery)) state.recovery = {};
  const r = state.recovery;
  r.version = 1;
  if (!isPlainObject(r.sessions)) r.sessions = {};
  if (!isPlainObject(r.closed)) r.closed = {};
  // Drop malformed entries rather than crashing boot on them.
  for (const [id, s] of Object.entries(r.sessions)) {
    if (!isPlainObject(s) || !SESSION_KINDS.includes(s.kind)
      || !s.channelId || !Number.isFinite(s.step)) delete r.sessions[id];
  }
  for (const [id, c] of Object.entries(r.closed)) {
    if (!isPlainObject(c)) delete r.closed[id];
  }
  return state;
}

const newId = (kind) =>
  `${kind}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

const cleanPlan = (plan) => {
  if (!Array.isArray(plan)) return null;
  const lines = plan.slice(0, MAX_PLAN_LINES)
    .filter((l) => l && typeof l.text === 'string' && l.text.trim())
    .map((l) => ({
      label: l.label != null ? String(l.label).slice(0, 64) : null,
      text: String(l.text).slice(0, 500),
      role: l.role != null ? String(l.role).slice(0, 32) : null
    }));
  return lines.length ? lines : null;
};

// Create or replace a session snapshot. Returns the snapshot, or
// null when the input is unusable (bad kind, no channel, payload
// not serializable / oversized). Re-snapshotting an existing id
// preserves its idempotency markers unless explicitly overridden,
// so a mid-session payload refresh can't resurrect sent steps.
export function snapshotSession(state, input = {}) {
  ensureRecoveryState(state);
  const kind = String(input.kind ?? '');
  if (!SESSION_KINDS.includes(kind)) return null;
  const channelId = input.channelId != null ? String(input.channelId) : '';
  if (!channelId) return null;
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const id = input.id != null && String(input.id)
    ? String(input.id).slice(0, 96) : newId(kind);
  const prev = state.recovery.sessions[id] ?? null;

  const payload = serializableClone(input.payload ?? {});
  if (payload === null || !isPlainObject(payload)) return null;
  if (input.plan !== undefined) payload.plan = cleanPlan(input.plan);
  else if (payload.plan !== undefined) payload.plan = cleanPlan(payload.plan);
  if (payload.plan === null) delete payload.plan;

  const step = Number.isFinite(input.step)
    ? Math.max(0, Math.floor(input.step))
    : (prev?.step ?? 0);
  const snap = {
    id,
    kind,
    channelId,
    guildId: input.guildId != null ? String(input.guildId)
      : (prev?.guildId ?? null),
    status: 'active',
    step,
    lastSentStep: Number.isFinite(input.lastSentStep)
      ? Math.floor(input.lastSentStep) : (prev?.lastSentStep ?? step - 1),
    lastSentMessageId: input.lastSentMessageId != null
      ? String(input.lastSentMessageId) : (prev?.lastSentMessageId ?? null),
    lastSentText: typeof input.lastSentText === 'string'
      ? input.lastSentText.slice(0, 300) : (prev?.lastSentText ?? null),
    pendingStep: Number.isFinite(input.pendingStep)
      ? Math.floor(input.pendingStep) : (prev?.pendingStep ?? null),
    sentKeys: Array.isArray(prev?.sentKeys) ? [...prev.sentKeys] : [],
    cast: Array.isArray(input.cast)
      ? input.cast.map((c) => String(c?.label ?? c).slice(0, 64)).filter(Boolean).slice(0, 16)
      : (prev?.cast ?? []),
    target: isPlainObject(input.target)
      ? {
        id: input.target.id != null ? String(input.target.id) : null,
        name: input.target.name != null
          ? String(input.target.name).slice(0, 64) : null
      }
      : (prev?.target ?? null),
    payload,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now
  };
  state.recovery.sessions[id] = snap;
  pruneSessions(state, now);
  return snap;
}

export const getSession = (state, id) => {
  ensureRecoveryState(state);
  return state.recovery.sessions[String(id)] ?? null;
};

export const listSessions = (state) => {
  ensureRecoveryState(state);
  return Object.values(state.recovery.sessions)
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
};

// Append a line to the plan (e.g. a pack clapback generated live).
// Lines append at the end; insertAtStep splices it in as the next
// unsent line. Returns the plan length, or null without a session.
export function appendPlanLine(state, id, line, { insertAtStep = false } = {}) {
  const snap = getSession(state, id);
  if (!snap || !line?.text) return null;
  const clean = cleanPlan([line])?.[0];
  if (!clean) return null;
  snap.payload.plan ??= [];
  if (snap.payload.plan.length >= MAX_PLAN_LINES) return null;
  if (insertAtStep) snap.payload.plan.splice(snap.step, 0, clean);
  else snap.payload.plan.push(clean);
  snap.updatedAt = Date.now();
  return snap.payload.plan.length;
}

// The next unsent planned line, or null when the plan is drained
// (or the session carries no plan — payload-driven kinds decide
// their own next step from payload + snap.step).
export function nextLine(snap) {
  const plan = snap?.payload?.plan;
  if (!Array.isArray(plan)) return null;
  return plan[snap.step] ?? null;
}

export const remainingLines = (snap) => {
  const plan = snap?.payload?.plan;
  return Array.isArray(plan) ? plan.slice(snap.step) : [];
};

export const isComplete = (snap) => {
  if (!snap) return true;
  const plan = snap.payload?.plan;
  if (Array.isArray(plan)) return snap.step >= plan.length;
  return snap.status !== 'active';
};

// Claim the next step before sending. Caller MUST persist state
// (flushState) after this and before the actual send, so a crash
// mid-send leaves the pending marker behind.
// Returns {ok, step, line} or {ok:false, reason}.
export function beginStep(state, id, { now = Date.now() } = {}) {
  const snap = getSession(state, id);
  if (!snap) return { ok: false, reason: 'no-session' };
  if (snap.pendingStep !== null && snap.pendingStep !== undefined) {
    return { ok: false, reason: 'step-pending', step: snap.pendingStep };
  }
  if (isComplete(snap)) return { ok: false, reason: 'complete' };
  const key = `${snap.id}:${snap.step}`;
  if (snap.sentKeys.includes(key)) {
    return { ok: false, reason: 'already-sent', step: snap.step };
  }
  snap.pendingStep = snap.step;
  snap.updatedAt = now;
  return { ok: true, step: snap.step, line: nextLine(snap), key };
}

// Confirm a step was sent. Only the expected next step advances
// the snapshot: replays (step < snap.step) are duplicates, skips
// (step > snap.step) are gaps — both refused, neither resends.
export function markSent(state, id, {
  step, messageId = null, text = null, now = Date.now()
} = {}) {
  const snap = getSession(state, id);
  if (!snap) return { ok: false, reason: 'no-session' };
  const s = Number.isFinite(step) ? Math.floor(step) : snap.pendingStep;
  if (s === null || s === undefined) return { ok: false, reason: 'no-step' };
  if (s < snap.step || snap.sentKeys.includes(`${snap.id}:${s}`)) {
    return { ok: false, reason: 'duplicate', duplicate: true, step: s };
  }
  if (s > snap.step) return { ok: false, reason: 'gap', step: s, expected: snap.step };
  snap.sentKeys.push(`${snap.id}:${s}`);
  if (snap.sentKeys.length > MAX_SENT_KEYS) {
    snap.sentKeys.splice(0, snap.sentKeys.length - MAX_SENT_KEYS);
  }
  snap.lastSentStep = s;
  snap.lastSentMessageId = messageId != null ? String(messageId) : null;
  const lineText = text ?? snap.payload?.plan?.[s]?.text ?? null;
  snap.lastSentText = lineText ? String(lineText).slice(0, 300) : null;
  snap.step = s + 1;
  snap.pendingStep = null;
  snap.updatedAt = now;
  return { ok: true, step: s, nextStep: snap.step, complete: isComplete(snap) };
}

// A send that definitely failed (API error before delivery):
// release the pending claim so the step can be retried. Only use
// when delivery is known not to have happened.
export function abortStep(state, id, { now = Date.now() } = {}) {
  const snap = getSession(state, id);
  if (!snap || snap.pendingStep === null || snap.pendingStep === undefined) {
    return { ok: false, reason: 'nothing-pending' };
  }
  const step = snap.pendingStep;
  snap.pendingStep = null;
  snap.updatedAt = now;
  return { ok: true, step };
}

export function touchSession(state, id, { now = Date.now(), payload = null } = {}) {
  const snap = getSession(state, id);
  if (!snap) return null;
  if (payload !== null) {
    const clone = serializableClone(payload);
    if (clone === null || !isPlainObject(clone)) return null;
    if (clone.plan !== undefined) {
      clone.plan = cleanPlan(clone.plan);
      if (clone.plan === null) delete clone.plan;
    }
    snap.payload = clone;
  }
  snap.updatedAt = now;
  return snap;
}

// Session finished normally (or owner stopped it): forget it.
export function completeSession(state, id) {
  ensureRecoveryState(state);
  const existed = Object.hasOwn(state.recovery.sessions, String(id));
  delete state.recovery.sessions[String(id)];
  return existed;
}
export const removeSession = completeSession;

// Bound the table: drop the oldest sessions past MAX_SESSIONS and
// anything older than DROP_AFTER_MS.
export function pruneSessions(state, now = Date.now()) {
  ensureRecoveryState(state);
  let dropped = 0;
  for (const [id, s] of Object.entries(state.recovery.sessions)) {
    if (now - (s.updatedAt ?? 0) > DROP_AFTER_MS) {
      delete state.recovery.sessions[id];
      dropped++;
    }
  }
  const ids = Object.keys(state.recovery.sessions)
    .sort((a, b) => (state.recovery.sessions[a].updatedAt ?? 0)
      - (state.recovery.sessions[b].updatedAt ?? 0));
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SESSIONS))) {
    delete state.recovery.sessions[id];
    dropped++;
  }
  const closedIds = Object.keys(state.recovery.closed)
    .sort((a, b) => (state.recovery.closed[a].closedAt ?? 0)
      - (state.recovery.closed[b].closedAt ?? 0));
  for (const id of closedIds.slice(0, Math.max(0, closedIds.length - MAX_CLOSED))) {
    delete state.recovery.closed[id];
  }
  return dropped;
}

// Classify every persisted session for boot, without mutating:
// resume (fresh, has work left), close (stale, offer a dry line),
// drop (ancient, complete, or malformed).
export function classifySessions(state, {
  now = Date.now(), resumeWindowMs = null, dropAfterMs = DROP_AFTER_MS
} = {}) {
  ensureRecoveryState(state);
  const resume = [];
  const close = [];
  const drop = [];
  for (const snap of Object.values(state.recovery.sessions)) {
    const idleMs = now - (snap.updatedAt ?? snap.createdAt ?? now);
    const window = Number.isFinite(resumeWindowMs)
      ? resumeWindowMs
      : (resumeWindowMs?.[snap.kind] ?? RESUME_WINDOW_MS[snap.kind] ?? 15 * 60_000);
    if (isComplete(snap)) {
      drop.push({ session: snap, reason: 'complete', idleMs });
    } else if (idleMs > dropAfterMs) {
      drop.push({ session: snap, reason: 'ancient', idleMs });
    } else if (idleMs > window) {
      close.push({
        session: snap, reason: 'stale', idleMs,
        closeLine: CLOSE_LINES[snap.kind] ?? CLOSE_LINES.convo
      });
    } else {
      resume.push({ session: snap, reason: 'fresh', idleMs });
    }
  }
  return { resume, close, drop };
}

// Boot recovery. Mutates state:
//  - drop: removed silently.
//  - close: moved to state.recovery.closed and CLAIMED by this
//    call — returned once so the caller can send the close line;
//    a second boot (crash before ackClose) will not re-offer it.
//    Call ackClose() after sending (or deciding not to).
//  - resume: pending steps are skipped (at-most-once, see header)
//    and reported in `skippedSteps`; the session stays persisted
//    so the caller continues from snap.step / nextLine(snap).
// Idempotent: calling twice returns the same resume set and no
// duplicate closes.
export function recoverOnBoot(state, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const { resume, close, drop } = classifySessions(state, { ...opts, now });
  const skippedSteps = [];

  for (const { session } of drop) delete state.recovery.sessions[session.id];

  const closeOffers = [];
  for (const entry of close) {
    const snap = entry.session;
    delete state.recovery.sessions[snap.id];
    if (state.recovery.closed[snap.id]?.closeClaimedAt) continue;
    state.recovery.closed[snap.id] = {
      id: snap.id, kind: snap.kind, channelId: snap.channelId,
      guildId: snap.guildId, target: snap.target,
      reason: entry.reason, closeLine: entry.closeLine,
      closedAt: now, closeClaimedAt: now, closeAckedAt: null
    };
    closeOffers.push({
      ...entry, closeRecord: state.recovery.closed[snap.id]
    });
  }

  const resumeOffers = [];
  for (const entry of resume) {
    const snap = entry.session;
    if (snap.pendingStep !== null && snap.pendingStep !== undefined) {
      // Claimed before the crash, never confirmed: assume it may
      // have landed. Skip it — never send the same step twice.
      const skipped = snap.pendingStep;
      snap.sentKeys.push(`${snap.id}:${skipped}`);
      snap.lastSentStep = Math.max(snap.lastSentStep ?? -1, skipped);
      snap.step = Math.max(snap.step, skipped + 1);
      snap.pendingStep = null;
      snap.updatedAt = now;
      skippedSteps.push({ id: snap.id, step: skipped });
    }
    if (isComplete(snap)) {
      delete state.recovery.sessions[snap.id];
      drop.push({ session: snap, reason: 'complete-after-skip', idleMs: entry.idleMs });
      continue;
    }
    resumeOffers.push({ ...entry, nextLine: nextLine(snap) });
  }

  pruneSessions(state, now);
  return { resume: resumeOffers, close: closeOffers, drop, skippedSteps };
}

// Caller sent (or chose not to send) the close line: forget it.
export function ackClose(state, id, { now = Date.now() } = {}) {
  ensureRecoveryState(state);
  const rec = state.recovery.closed[String(id)];
  if (!rec) return false;
  rec.closeAckedAt = now;
  delete state.recovery.closed[String(id)];
  return true;
}

// Serialize / restore just the recovery slice (tests, backups,
// debugging). Restore validates through ensureRecoveryState.
export const exportRecovery = (state) => {
  ensureRecoveryState(state);
  return JSON.stringify(state.recovery);
};

export function importRecovery(state, json) {
  if (!isPlainObject(state)) return null;
  let parsed;
  try { parsed = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { return null; }
  if (!isPlainObject(parsed)) return null;
  state.recovery = parsed;
  ensureRecoveryState(state);
  return state.recovery;
}

// --- Kind-specific snapshot helpers ---------------------------------
// These capture what chat.js already has in hand. For pack/game/
// debate the coordinator pre-generates the line plan (pack:
// drain createPackSession().next() up front, then pace the plan;
// debate: debateLines() already returns a full plan) so a resumed
// session continues the exact same script. Live-only extras
// (pack clapbacks from target messages) can be appendPlanLine()d
// while running; after a restart the plan continues without them.

export function snapshotPack(state, {
  id = null, channelId, guildId = null, target = null, cast = [],
  plan = [], rounds = null, vibe = null, score = null, now
} = {}) {
  return snapshotSession(state, {
    id, kind: 'pack', channelId, guildId, target, cast, plan, now,
    payload: { rounds, vibe, score }
  });
}

export function snapshotDebate(state, {
  id = null, channelId, guildId = null, debate = null, plan = [],
  cast = [], now
} = {}) {
  // debate is the converse.js record (topic/sides/botSides/points);
  // it is already plain JSON in state.converse, clone it in.
  const debateClone = debate ? serializableClone(debate) : null;
  return snapshotSession(state, {
    id, kind: 'debate', channelId, guildId, cast, plan, now,
    payload: { topic: debateClone?.topic ?? null, debate: debateClone }
  });
}

export function snapshotConvo(state, {
  id = null, channelId, guildId = null, cast = [], plan = [],
  payload = {}, now
} = {}) {
  return snapshotSession(state, {
    id, kind: 'convo', channelId, guildId, cast, plan, now, payload
  });
}

export function snapshotGame(state, {
  id = null, channelId, guildId = null, game = null, topic = null,
  cast = [], plan = [], payload = {}, now
} = {}) {
  return snapshotSession(state, {
    id, kind: 'game', channelId, guildId, cast, plan, now,
    payload: { ...payload, game, topic }
  });
}

export function snapshotEvent(state, {
  id = null, channelId, guildId = null, type = null, cast = [],
  plan = [], payload = {}, now
} = {}) {
  return snapshotSession(state, {
    id, kind: 'event', channelId, guildId, cast, plan, now,
    payload: { ...payload, type }
  });
}

export function snapshotActivity(state, {
  id = null, channelId, guildId = null, activityKind = null,
  cast = [], plan = [], payload = {}, now
} = {}) {
  return snapshotSession(state, {
    id, kind: 'activity', channelId, guildId, cast, plan, now,
    payload: { ...payload, activityKind }
  });
}

// Short status lines for !doctor / boot log. No payload contents.
export function recoveryStats(state) {
  ensureRecoveryState(state);
  const byKind = {};
  for (const s of Object.values(state.recovery.sessions)) {
    byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
  }
  return {
    active: Object.keys(state.recovery.sessions).length,
    closedPending: Object.keys(state.recovery.closed).length,
    byKind
  };
}
