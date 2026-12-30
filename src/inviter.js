// Who added the bot? Pure-ish helpers, no discord.js import.
//
// On guild join the setup/access DM goes to the person who
// actually added the bot (audit log BOT_ADD executor) in
// addition to the guild owner. Reading the audit log needs the
// View Audit Log permission (now in the invite bits); without
// it — or when the entry has not landed yet — resolution
// returns null and callers fall back to the guild owner, which
// is exactly the pre-v3.7.5 behavior.

// Discord audit log event type BOT_ADD.
export const BOT_ADD_AUDIT_TYPE = 28;

// Audit entries can lag the guildCreate event by a moment, so
// resolution retries briefly; the whole lookup is time-boxed so
// instant-leave is never held hostage by a hung audit fetch.
export const INVITER_MAX_AGE_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 5_000;

const idOf = (v) => {
  const id = v?.id ?? v;
  return id === null || id === undefined || id === ''
    ? null : String(id);
};

const entryTime = (entry) => {
  const t = entry?.createdTimestamp
    ?? (entry?.createdAt ? new Date(entry.createdAt).getTime() : null);
  return Number.isFinite(t) ? t : null;
};

const entriesOf = (logs) => {
  // Array first: [].entries is a method, not audit entries.
  if (Array.isArray(logs)) return logs;
  const entries = logs?.entries ?? logs;
  if (!entries) return [];
  if (Array.isArray(entries)) return entries;
  if (typeof entries.values === 'function') return [...entries.values()];
  return [];
};

// Pick the BOT_ADD entry for this bot: target must be the bot
// (when its id is known), executor must be a human other than
// the bot itself, and the entry must be recent — an old add by
// someone else must never earn them today's DM. Newest wins.
export function pickInviterEntry(entries, {
  botId = null, now = Date.now(), maxAgeMs = INVITER_MAX_AGE_MS
} = {}) {
  const bot = idOf(botId);
  let best = null;
  let bestAt = -Infinity;
  for (const entry of entriesOf(entries)) {
    if (!entry) continue;
    const targetId = idOf(entry.targetId ?? entry.target);
    if (bot && targetId && targetId !== bot) continue;
    const executorId = idOf(entry.executorId ?? entry.executor);
    if (!executorId || executorId === bot) continue;
    if (entry.executor?.bot) continue;
    const at = entryTime(entry);
    if (at !== null) {
      if (now - at > maxAgeMs) continue; // stale add
      if (at - now > 5 * 60_000) continue; // clock skew guard
    }
    const sortAt = at ?? now;
    if (sortAt >= bestAt) { best = entry; bestAt = sortAt; }
  }
  return best;
}

// Resolve the inviter user object for a guild join, or null.
// Never throws: missing permission, missing method, hung fetch
// and absent entries all degrade to the guild-owner fallback.
export async function resolveInviter(guild, {
  botId = null, now = Date.now(), retries = 2, delayMs = 1_500,
  sleep = (ms) => new Promise((r) => {
    const t = setTimeout(r, ms);
    t.unref?.();
  }),
  maxAgeMs = INVITER_MAX_AGE_MS, timeoutMs = FETCH_TIMEOUT_MS
} = {}) {
  if (!guild?.fetchAuditLogs) return null;
  const bot = idOf(botId ?? guild.client?.user?.id);
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && delayMs > 0) await sleep(delayMs);
    let logs = null;
    try {
      logs = await Promise.race([
        guild.fetchAuditLogs({ type: BOT_ADD_AUDIT_TYPE, limit: 10 }),
        sleep(timeoutMs).then(() => null)
      ]);
    } catch {
      return null; // no View Audit Log permission, most likely
    }
    if (!logs) return null; // timed out — do not block leaving
    const entry = pickInviterEntry(logs, { botId: bot, now, maxAgeMs });
    if (entry) {
      const executor = entry.executor ?? null;
      if (executor?.send) return executor;
      const executorId = idOf(entry.executorId ?? executor);
      if (!executorId) return null;
      const fetched = guild.client?.users?.fetch
        ? await guild.client.users.fetch(executorId).catch(() => null)
        : null;
      return fetched ?? { id: executorId };
    }
    // No matching entry yet: audit lag, retry briefly.
  }
  return null;
}

// DM recipients for a guild join: inviter + guild owner,
// deduped when they are the same person. Either may be null
// (audit unavailable / owner fetch failed) — the other still
// gets the DM. Inviter first: they are the one mid-setup.
export function joinDmRecipients({ inviter = null, owner = null } = {}) {
  const out = [];
  const seen = new Set();
  for (const [user, role] of [[inviter, 'inviter'], [owner, 'owner']]) {
    const target = user?.user ?? user;
    if (!target) continue;
    const id = idOf(target);
    // Dedupe by id when known, by object identity otherwise.
    const key = id ?? target;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ user: target, id, role });
  }
  return out;
}
