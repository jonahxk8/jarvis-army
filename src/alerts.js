// Health alerts — the ONE exception to "DM replies only".
// When a bot dies, a token goes bad, intents get revoked, sends
// keep failing, or state corrupts, the owner gets a short dry DM
// from the mother bot. Nobody else. Ever. The dispatcher enforces
// the owner id in code, not by convention.
//
// Pure logic + injectable sender: no I/O, no discord.js, no
// core.js. Coordinator wires `send(ownerId, text)` to the mother
// client's DM path and persists state.alerts via saveState().
//
// Anti-spam, two layers:
//  1. Per issue (kind + subject): at most one notification per
//     hour. Repeats inside the hour are counted, not sent.
//  2. Digest batching: after an immediate DM, further distinct
//     issues inside the digest window queue up and go out as one
//     digest DM (flushDigest, called on an interval by the
//     coordinator) instead of a DM per problem.

export const ISSUE_KINDS = Object.freeze([
  'bot-died',        // army bot disconnected / failed to spawn
  'token-invalid',   // login rejected, token revoked/reset
  'intent-revoked',  // privileged intent turned off in dev portal
  'send-failures',   // repeated message-send errors for one bot
  'state-corrupt',   // state/tokens file unreadable, backup fallback
  'backup-failed'    // scheduled/manual backup could not be written
]);

export const ALERT_RATE_LIMIT_MS = 60 * 60_000; // 1 per issue per hour
export const DIGEST_WINDOW_MS = 10 * 60_000;
export const SEND_FAILURE_THRESHOLD = 5;
export const SEND_FAILURE_WINDOW_MS = 10 * 60_000;
const MAX_ISSUES = 64;
const MAX_DIGEST = 32;
const MAX_FAILURE_STAMPS = 32;

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

// Anything that looks like a Discord token (or a long secret-ish
// blob) never reaches a DM, a log line, or persisted state.
const TOKEN_RE = /\b[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}\b/g;
const LONG_SECRET_RE = /\b[A-Za-z0-9_-]{40,}\b/g;

export function sanitizeAlertText(value, max = 200, { multiline = false } = {}) {
  const cleaned = String(value ?? '')
    .replace(TOKEN_RE, '«token»')
    .replace(LONG_SECRET_RE, '«redacted»')
    .replace(/@(everyone|here)\b/g, '@ $1')
    .replace(/<@[!&]?\d+>/g, '@someone');
  return (multiline
    ? cleaned.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
    : cleaned.replace(/\s+/g, ' '))
    .trim()
    .slice(0, max);
}

const cleanSubject = (subject) =>
  sanitizeAlertText(subject, 64) || 'army';

export const issueKey = (kind, subject) =>
  `${ISSUE_KINDS.includes(kind) ? kind : 'bot-died'}:${cleanSubject(subject)}`;

export function ensureAlertsState(state = {}) {
  if (!isPlainObject(state)) state = {};
  if (!isPlainObject(state.alerts)) state.alerts = {};
  const a = state.alerts;
  a.version = 1;
  a.enabled ??= true;
  if (!isPlainObject(a.issues)) a.issues = {};
  if (!Array.isArray(a.pendingDigest)) a.pendingDigest = [];
  if (!Number.isFinite(a.lastDigestAt)) a.lastDigestAt = 0;
  if (!Number.isFinite(a.lastNotifiedAt)) a.lastNotifiedAt = 0;
  if (!isPlainObject(a.stats)) a.stats = {};
  for (const k of ['raised', 'suppressed', 'sent', 'digests']) {
    if (!Number.isFinite(a.stats[k])) a.stats[k] = 0;
  }
  for (const [key, issue] of Object.entries(a.issues)) {
    if (!isPlainObject(issue) || !ISSUE_KINDS.includes(issue.kind)) {
      delete a.issues[key];
    }
  }
  a.pendingDigest = a.pendingDigest
    .filter((d) => isPlainObject(d) && d.key).slice(-MAX_DIGEST);
  return state;
}

export const alertsEnabled = (state) => {
  ensureAlertsState(state);
  return state.alerts.enabled !== false;
};

// !alerts on|off. Turning off records issues silently (visible in
// !alerts status / !doctor) but sends nothing and queues no
// digest — re-enabling must not unleash a backlog burst.
export function setAlertsEnabled(state, on) {
  ensureAlertsState(state);
  state.alerts.enabled = Boolean(on);
  if (!state.alerts.enabled) state.alerts.pendingDigest = [];
  return state.alerts.enabled;
}

// Record an issue. Returns {issue, shouldNotify, suppressed,
// reason}: shouldNotify means "this issue is due a notification"
// (first time, or an hour since the last one). The dispatcher
// decides immediate-DM vs digest; pure callers can just read it.
export function raiseIssue(state, {
  kind, subject = 'army', detail = null, now = Date.now(),
  rateLimitMs = ALERT_RATE_LIMIT_MS
} = {}) {
  ensureAlertsState(state);
  const cleanKind = ISSUE_KINDS.includes(kind) ? kind : 'bot-died';
  const key = issueKey(cleanKind, subject);
  const a = state.alerts;
  let issue = a.issues[key];
  if (!issue) {
    issue = {
      key, kind: cleanKind, subject: cleanSubject(subject),
      detail: null, firstAt: now, lastAt: now, count: 0,
      notifiedCount: 0, lastNotifiedAt: 0, suppressedSinceNotify: 0,
      active: true, resolvedAt: null, failureStamps: []
    };
    a.issues[key] = issue;
    pruneIssues(state, now);
  }
  issue.count++;
  issue.lastAt = now;
  issue.active = true;
  issue.resolvedAt = null;
  if (detail) issue.detail = sanitizeAlertText(detail, 200) || issue.detail;
  a.stats.raised++;

  if (!a.enabled) {
    a.stats.suppressed++;
    return { issue, shouldNotify: false, suppressed: true, reason: 'disabled' };
  }
  const due = !issue.lastNotifiedAt
    || now - issue.lastNotifiedAt >= rateLimitMs;
  if (!due) {
    issue.suppressedSinceNotify++;
    a.stats.suppressed++;
    return { issue, shouldNotify: false, suppressed: true, reason: 'rate-limited' };
  }
  return { issue, shouldNotify: true, suppressed: false, reason: 'due' };
}

// Mark an issue as notified (immediate DM or included in a
// digest). Resets the suppressed counter the formatter reports.
export function markNotified(state, key, { now = Date.now() } = {}) {
  ensureAlertsState(state);
  const issue = state.alerts.issues[key];
  if (!issue) return null;
  issue.lastNotifiedAt = now;
  issue.notifiedCount++;
  issue.suppressedSinceNotify = 0;
  state.alerts.lastNotifiedAt = now;
  state.alerts.stats.sent++;
  return issue;
}

// Issue fixed (bot back online, token replaced...). No DM by
// default — a flapping bot must not generate "down/up/down/up"
// spam. The resolution rides the next digest if one is pending,
// and is always visible in alertsStatus().
export function resolveIssue(state, kind, subject, { now = Date.now() } = {}) {
  ensureAlertsState(state);
  const issue = state.alerts.issues[issueKey(kind, subject)];
  if (!issue || !issue.active) return { resolved: false, issue: issue ?? null };
  issue.active = false;
  issue.resolvedAt = now;
  issue.failureStamps = [];
  // Drop any queued digest entry for it: stale bad news is noise.
  state.alerts.pendingDigest = state.alerts.pendingDigest
    .filter((d) => d.key !== issue.key);
  return { resolved: true, issue };
}

export function pruneIssues(state, now = Date.now()) {
  ensureAlertsState(state);
  const entries = Object.entries(state.alerts.issues);
  if (entries.length <= MAX_ISSUES) return 0;
  // Resolved + oldest go first; active issues are kept longest.
  entries.sort(([, x], [, y]) =>
    (Number(x.active) - Number(y.active)) || ((x.lastAt ?? 0) - (y.lastAt ?? 0)));
  let dropped = 0;
  for (const [key] of entries.slice(0, entries.length - MAX_ISSUES)) {
    delete state.alerts.issues[key];
    dropped++;
  }
  return dropped;
}

// Repeated send failures: only becomes an issue at the threshold
// inside the window, so one flaky send never DMs the owner.
// Returns the raiseIssue result, or {issue:null, failures:n}.
export function noteSendFailure(state, {
  subject = 'army', detail = null, now = Date.now(),
  threshold = SEND_FAILURE_THRESHOLD,
  windowMs = SEND_FAILURE_WINDOW_MS
} = {}) {
  ensureAlertsState(state);
  const key = issueKey('send-failures', subject);
  let issue = state.alerts.issues[key];
  if (!issue) {
    // Pre-create silently so failure stamps have somewhere to live
    // before the threshold; count stays 0 until it actually raises.
    issue = {
      key, kind: 'send-failures', subject: cleanSubject(subject),
      detail: null, firstAt: now, lastAt: now, count: 0,
      notifiedCount: 0, lastNotifiedAt: 0, suppressedSinceNotify: 0,
      active: false, resolvedAt: null, failureStamps: []
    };
    state.alerts.issues[key] = issue;
  }
  issue.failureStamps = (issue.failureStamps ?? [])
    .filter((t) => now - t < windowMs);
  issue.failureStamps.push(now);
  if (issue.failureStamps.length > MAX_FAILURE_STAMPS) {
    issue.failureStamps.splice(0, issue.failureStamps.length - MAX_FAILURE_STAMPS);
  }
  if (issue.failureStamps.length < threshold) {
    return { issue: null, failures: issue.failureStamps.length, shouldNotify: false };
  }
  const result = raiseIssue(state, {
    kind: 'send-failures', subject, now,
    detail: detail ?? `${issue.failureStamps.length} send failures in ${Math.round(windowMs / 60_000)}m`
  });
  return { ...result, failures: issue.failureStamps.length };
}

// A successful send clears the failure streak (and resolves an
// active send-failures issue).
export function noteSendSuccess(state, { subject = 'army', now = Date.now() } = {}) {
  ensureAlertsState(state);
  const issue = state.alerts.issues[issueKey('send-failures', subject)];
  if (!issue) return { resolved: false };
  issue.failureStamps = [];
  if (issue.active) return resolveIssue(state, 'send-failures', subject, { now });
  return { resolved: false };
}

// --- Formatting: short, dry, no corny. ------------------------------

const KIND_LINES = Object.freeze({
  'bot-died': (s) => `${s} is down.`,
  'token-invalid': (s) => `${s} token is dead. login rejected, needs a new one.`,
  'intent-revoked': (s) => `${s} lost an intent. check the dev portal toggles.`,
  'send-failures': (s) => `${s} keeps failing to send.`,
  'state-corrupt': (s) => `${s} was corrupt. fell back to a backup.`,
  'backup-failed': (s) => `backup failed (${s}). check disk / data dir.`
});

export function formatAlert(issue) {
  if (!issue) return 'alert: something broke. check !doctor.';
  const line = (KIND_LINES[issue.kind] ?? KIND_LINES['bot-died'])(issue.subject);
  const parts = [`alert: ${line}`];
  if (issue.detail) parts.push(sanitizeAlertText(issue.detail, 160));
  if (issue.suppressedSinceNotify > 0) {
    parts.push(`(+${issue.suppressedSinceNotify} more since last alert)`);
  } else if (issue.count > 1 && issue.notifiedCount > 0) {
    parts.push(`(seen ${issue.count}x total)`);
  }
  return parts.join(' ');
}

export function formatDigest(issues, { now = Date.now() } = {}) {
  const list = (issues ?? []).filter(Boolean);
  if (!list.length) return null;
  const lines = list.map((issue) => `- ${formatAlert(issue).replace(/^alert: /, '')}`);
  return [`alerts digest (${list.length}):`, ...lines].join('\n');
}

export const TEST_ALERT_TEXT =
  'alerts test. this DM is the only unprompted one u get from me.';

// --- Dispatcher ------------------------------------------------------
// send(userId, text) is injected (mother bot DM in prod, a stub in
// tests). The dispatcher only ever calls it with ownerId:
// dispatchTo() refuses any other id outright, and raise/flush/
// test all route through it. That check is the enforcement for
// "DM replies only, except owner health alerts".

export function createAlertDispatcher({
  state, ownerId, send, save = null,
  digestWindowMs = DIGEST_WINDOW_MS,
  rateLimitMs = ALERT_RATE_LIMIT_MS,
  now: nowFn = Date.now
} = {}) {
  if (!state || typeof state !== 'object') {
    throw new Error('alerts: state is required');
  }
  if (!ownerId) throw new Error('alerts: ownerId is required');
  if (typeof send !== 'function') throw new Error('alerts: send is required');
  ensureAlertsState(state);
  const owner = String(ownerId);
  const persist = () => { try { save?.(); } catch { /* never break alerting on save */ } };

  async function dispatchTo(userId, text) {
    if (String(userId) !== owner) {
      return { ok: false, reason: 'not-owner', sent: false };
    }
    const clean = sanitizeAlertText(text, 1800, { multiline: true });
    if (!clean) return { ok: false, reason: 'empty', sent: false };
    try {
      await send(owner, clean);
      return { ok: true, sent: true };
    } catch (e) {
      return { ok: false, reason: 'send-failed', sent: false, error: sanitizeAlertText(e?.message, 120) };
    }
  }

  const queueDigest = (issue, now) => {
    const a = state.alerts;
    const existing = a.pendingDigest.find((d) => d.key === issue.key);
    if (existing) {
      existing.count = issue.count;
      existing.at = now;
    } else {
      a.pendingDigest.push({ key: issue.key, at: now, count: issue.count });
      if (a.pendingDigest.length > MAX_DIGEST) {
        a.pendingDigest.splice(0, a.pendingDigest.length - MAX_DIGEST);
      }
    }
  };

  // Raise + notify. First due issue goes out immediately; further
  // due issues inside the digest window batch into the digest.
  async function raise(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : nowFn();
    const result = raiseIssue(state, { ...input, now, rateLimitMs });
    if (!result.shouldNotify) {
      persist();
      return { ...result, action: 'suppressed' };
    }
    const a = state.alerts;
    const inDigestWindow = a.lastNotifiedAt
      && now - a.lastNotifiedAt < digestWindowMs;
    if (inDigestWindow) {
      queueDigest(result.issue, now);
      persist();
      return { ...result, action: 'queued-digest' };
    }
    const sent = await dispatchTo(owner, formatAlert(result.issue));
    if (sent.ok) markNotified(state, result.issue.key, { now });
    else queueDigest(result.issue, now); // DM failed: retry via digest
    persist();
    return { ...result, action: sent.ok ? 'sent' : 'queued-digest', dispatch: sent };
  }

  // Send the pending digest if the window has elapsed (or force).
  // Coordinator calls this on an interval; safe to call often.
  async function flushDigest({ now = nowFn(), force = false } = {}) {
    ensureAlertsState(state);
    const a = state.alerts;
    if (!a.enabled || !a.pendingDigest.length) {
      return { ok: true, sent: false, reason: a.enabled ? 'empty' : 'disabled' };
    }
    if (!force && a.lastNotifiedAt && now - a.lastNotifiedAt < digestWindowMs) {
      return { ok: true, sent: false, reason: 'window' };
    }
    const issues = a.pendingDigest
      .map((d) => a.issues[d.key])
      .filter((i) => i && i.active);
    a.pendingDigest = [];
    if (!issues.length) {
      persist();
      return { ok: true, sent: false, reason: 'stale' };
    }
    const sent = await dispatchTo(owner, formatDigest(issues, { now }));
    if (sent.ok) {
      for (const issue of issues) markNotified(state, issue.key, { now });
      a.lastDigestAt = now;
      a.stats.digests++;
    } else {
      for (const issue of issues) queueDigest(issue, now);
    }
    persist();
    return { ok: sent.ok, sent: sent.ok, count: issues.length, dispatch: sent };
  }

  async function noteFailure(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : nowFn();
    const probe = noteSendFailure(state, { ...input, now });
    if (!probe.issue) {
      persist();
      return { ...probe, action: 'counted' };
    }
    // Threshold hit: route through raise() for rate-limit/digest,
    // without double-counting the failure stamp.
    if (!probe.shouldNotify) {
      persist();
      return { ...probe, action: 'suppressed' };
    }
    const a = state.alerts;
    const inDigestWindow = a.lastNotifiedAt
      && now - a.lastNotifiedAt < digestWindowMs;
    if (inDigestWindow) {
      queueDigest(probe.issue, now);
      persist();
      return { ...probe, action: 'queued-digest' };
    }
    const sent = await dispatchTo(owner, formatAlert(probe.issue));
    if (sent.ok) markNotified(state, probe.issue.key, { now });
    else queueDigest(probe.issue, now);
    persist();
    return { ...probe, action: sent.ok ? 'sent' : 'queued-digest', dispatch: sent };
  }

  // !alerts test — owner explicitly asked, so it sends even when
  // alerts are off (and says so). Still owner-only.
  async function test({ now = nowFn() } = {}) {
    const suffix = alertsEnabled(state) ? '' : ' (alerts are currently off)';
    const sent = await dispatchTo(owner, TEST_ALERT_TEXT + suffix);
    return { ...sent, at: now };
  }

  return {
    raise, flushDigest, noteFailure, test, dispatchTo,
    // Successful send: clear the failure streak / resolve the issue.
    noteSuccess: (subject) => {
      const r = noteSendSuccess(state,
        { subject: subject ?? 'army', now: nowFn() });
      if (r.resolved) persist(); // sends are hot; only persist a resolve
      return r;
    },
    resolve: (kind, subject, opts) => {
      const r = resolveIssue(state, kind, subject, opts);
      persist();
      return r;
    },
    setEnabled: (on) => {
      const v = setAlertsEnabled(state, on);
      persist();
      return v;
    },
    status: () => alertsStatus(state)
  };
}

// --- Command helpers (!alerts on|off|test|status) --------------------

export function parseAlertsCommand(args) {
  const parts = Array.isArray(args)
    ? args.map((a) => String(a).toLowerCase())
    : String(args ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const [first] = parts;
  if (!first || first === 'status') return { action: 'status' };
  if (['on', 'enable', 'enabled'].includes(first)) return { action: 'on' };
  if (['off', 'disable', 'disabled'].includes(first)) return { action: 'off' };
  if (first === 'test') return { action: 'test' };
  return { action: null, usage: '!alerts on|off|test|status' };
}

export function alertsStatus(state, { now = Date.now() } = {}) {
  ensureAlertsState(state);
  const a = state.alerts;
  const active = Object.values(a.issues).filter((i) => i.active);
  return {
    enabled: a.enabled !== false,
    active: active.length,
    pendingDigest: a.pendingDigest.length,
    lastNotifiedAt: a.lastNotifiedAt || null,
    stats: { ...a.stats },
    issues: active
      .sort((x, y) => (y.lastAt ?? 0) - (x.lastAt ?? 0))
      .map((i) => ({
        kind: i.kind, subject: i.subject, count: i.count,
        lastAt: i.lastAt, detail: i.detail
      })),
    text: [
      `alerts ${a.enabled !== false ? 'on' : 'off'} — ${active.length} active issue(s), `
        + `${a.pendingDigest.length} queued for digest, `
        + `${a.stats.sent} DM(s) sent, ${a.stats.suppressed} suppressed`,
      ...active.slice(0, 8).map((i) => `- ${formatAlert(i).replace(/^alert: /, '')}`)
    ].join('\n')
  };
}

// Metrics-shaped view of alert state for the dashboard/doctor
// (v3.7 observability): counters only, no subjects/details, so it
// can ride a metrics snapshot without leaking operator context.
export function alertMetrics(state) {
  ensureAlertsState(state);
  const a = state.alerts;
  const byKind = {};
  let active = 0;
  for (const issue of Object.values(a.issues)) {
    if (!issue.active) continue;
    active++;
    byKind[issue.kind] = (byKind[issue.kind] ?? 0) + 1;
  }
  return {
    enabled: a.enabled !== false,
    active,
    pendingDigest: a.pendingDigest.length,
    counters: {
      'alerts.raised': a.stats.raised,
      'alerts.suppressed': a.stats.suppressed,
      'alerts.sent': a.stats.sent,
      'alerts.digests': a.stats.digests
    },
    activeByKind: byKind
  };
}
