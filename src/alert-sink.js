// Alert sink registry — breaks the import cycle between the
// modules that NOTICE problems (army.js spawn failures, chat.js
// send failures, commands.js) and the dispatcher that DMs the
// owner (alerts.js createAlertDispatcher, wired in index.js with
// the mother client). This module imports nothing; index.js calls
// setAlertSink(dispatcher) once at boot, everyone else raises
// through the helpers below. No sink set (tests, early boot) =
// silent no-op, never a crash. The dispatcher itself enforces
// owner-only DMs; this registry adds no new send path.

let sink = null;

export function setAlertSink(dispatcher) {
  sink = dispatcher && typeof dispatcher === 'object' ? dispatcher : null;
  return sink;
}

export const getAlertSink = () => sink;

// Fire-and-forget wrappers: alerting must never break the caller,
// so sync throws and async rejections are swallowed here.
const safe = (fn) => {
  try {
    const out = fn?.();
    if (out?.catch) out.catch(() => {});
    return out ?? null;
  } catch { return null; }
};

export const raiseAlert = (issue) => safe(() => sink?.raise(issue));

export const resolveAlert = (kind, subject) =>
  safe(() => sink?.resolve(kind, subject));

export const noteAlertSendFailure = (input) =>
  safe(() => sink?.noteFailure(input));

export const noteAlertSendSuccess = (subject) =>
  safe(() => sink?.noteSuccess?.(subject));
