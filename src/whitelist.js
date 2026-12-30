// Server whitelist — pure state logic, no I/O, no discord.js.
//
// Access model: a server only gets the army after the bot owner
// approves it. State shape (persisted in state.json):
//
//   state.serverWhitelist = {
//     [guildId]: { status: 'approved'|'pending'|'denied',
//                  at, by, name, ownerId?, leftAt? }
//   }
//   state.whitelistConfig = { instantLeave: true, autoLeave: false,
//                             graceHours: 24 }
//   state.whitelistMigratedAt = epoch ms | null
//   state.whitelistAudit = [{ at, guildId, action, by, name }] (≤100)
//
// Rules:
//   - DMs always work (no guildId = approved).
//   - Guilds the bot owner owns are auto-approved, always.
//   - Migration: guilds the bots are already in at first boot
//     after this feature lands are approved — existing servers
//     never go silent. Only NEW joins after that start pending.
//   - Before migration runs, unknown guilds are allowed (legacy
//     behavior) so boot order can never silence a live server.
//   - After migration, an unknown guild is NOT approved: joins
//     register it pending, and the boot/periodic sweep registers
//     anything present-but-unknown the same way.
//   - Instant leave (default ON): a pending/denied guild's bots
//     leave on join, after the guild owner gets the access DM.
//     The pending record stays, so the owner can approve it and
//     a rejoin then sticks. Pre-approving a guild id before any
//     join works the same way.
//   - Denied stays denied across rejoins until the owner flips it.
//   - Remove deletes the record (back to unknown = silent after
//     migration, re-registered pending by the next sweep/join).
//
// Enforcement lives at the central gates: v3.js channelGate
// (textGate/voiceGate) consults guildApproved(), which covers
// chat, banter, welcome, reactions, VC joins and autopilot.

export const WHITELIST_STATUSES = Object.freeze([
  'approved', 'pending', 'denied'
]);

export const WHITELIST_DEFAULTS = Object.freeze({
  instantLeave: true, // default ON: unapproved guilds lose the bots at once
  autoLeave: false, // grace-period leave, only when instant is off
  graceHours: 24
});

const MAX_AUDIT = 100;
const MAX_JOIN_DM_CLAIMS = 40;
// Join-DM claims are keyed "<kind>:<userId>" (kind: leave|setup)
// so the access DM and the setup DM throttle independently,
// per guild + person.
const cleanJoinDmClaims = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [key, at] of Object.entries(raw)) {
    if (!/^(leave|setup):\d{5,25}$/.test(key)) continue;
    if (Number.isFinite(at)) out[key] = at;
  }
  const keys = Object.keys(out);
  if (!keys.length) return null;
  if (keys.length > MAX_JOIN_DM_CLAIMS) {
    keys.sort((a, b) => out[b] - out[a]);
    for (const key of keys.slice(MAX_JOIN_DM_CLAIMS)) delete out[key];
  }
  return out;
};
const cleanId = (v) => {
  const id = String(v ?? '').trim();
  return /^\d{5,25}$/.test(id) ? id : null;
};
const cleanName = (v) => (typeof v === 'string' && v.trim()
  ? v.trim().slice(0, 100) : null);
const cleanBy = (v) => (typeof v === 'string' && v.trim()
  ? v.trim().slice(0, 64) : null);

export function normalizeWhitelistConfig(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw : {};
  const hours = Number(src.graceHours);
  return {
    // Default ON — only an explicit false turns instant leave off,
    // so configs persisted before this field existed get it too.
    instantLeave: src.instantLeave !== false,
    autoLeave: src.autoLeave === true,
    graceHours: Number.isFinite(hours)
      ? Math.min(24 * 30, Math.max(1, Math.round(hours)))
      : WHITELIST_DEFAULTS.graceHours
  };
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!WHITELIST_STATUSES.includes(raw.status)) return null;
  return {
    status: raw.status,
    at: Number.isFinite(raw.at) ? raw.at : null,
    by: cleanBy(raw.by),
    name: cleanName(raw.name),
    ...(cleanId(raw.ownerId) ? { ownerId: cleanId(raw.ownerId) } : {}),
    ...(Number.isFinite(raw.leftAt) ? { leftAt: raw.leftAt } : {}),
    ...(Number.isFinite(raw.joins) && raw.joins > 0
      ? { joins: Math.floor(raw.joins) } : {}),
    ...(Number.isFinite(raw.lastJoinAt)
      ? { lastJoinAt: raw.lastJoinAt } : {}),
    ...(Number.isFinite(raw.leaveDmAt)
      ? { leaveDmAt: raw.leaveDmAt } : {}),
    ...(cleanJoinDmClaims(raw.joinDmAtBy)
      ? { joinDmAtBy: cleanJoinDmClaims(raw.joinDmAtBy) } : {})
  };
}

// Idempotent state slice setup. Never sets migratedAt — migration
// is an explicit boot step with the live guild list.
export function ensureWhitelistState(state) {
  if (!state || typeof state !== 'object') return state;
  const raw = state.serverWhitelist;
  const clean = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [guildId, entry] of Object.entries(raw)) {
      const id = cleanId(guildId);
      const normalized = id ? normalizeEntry(entry) : null;
      if (id && normalized) clean[id] = normalized;
    }
  }
  state.serverWhitelist = clean;
  state.whitelistConfig = normalizeWhitelistConfig(state.whitelistConfig);
  state.whitelistMigratedAt = Number.isFinite(state.whitelistMigratedAt)
    ? state.whitelistMigratedAt : null;
  state.whitelistAudit = (Array.isArray(state.whitelistAudit)
    ? state.whitelistAudit : [])
    .filter((e) => e && typeof e === 'object' && cleanId(e.guildId))
    .slice(-MAX_AUDIT)
    .map((e) => ({
      at: Number.isFinite(e.at) ? e.at : null,
      guildId: cleanId(e.guildId),
      action: cleanBy(e.action) ?? 'change',
      by: cleanBy(e.by),
      name: cleanName(e.name)
    }));
  return state;
}

export function recordWhitelistAudit(state, {
  guildId, action, by = null, name = null, now = Date.now()
} = {}) {
  ensureWhitelistState(state);
  const id = cleanId(guildId);
  if (!id || !action) return null;
  const entry = {
    at: now, guildId: id, action: String(action).slice(0, 32),
    by: cleanBy(by), name: cleanName(name)
  };
  state.whitelistAudit.push(entry);
  if (state.whitelistAudit.length > MAX_AUDIT) {
    state.whitelistAudit = state.whitelistAudit.slice(-MAX_AUDIT);
  }
  return entry;
}

// 'approved' | 'pending' | 'denied' | 'unknown' | 'dm'
export function whitelistStatus(state, guildId) {
  if (!guildId) return 'dm';
  const id = cleanId(guildId);
  if (!id) return 'unknown';
  return state?.serverWhitelist?.[id]?.status ?? 'unknown';
}

export const whitelistEntry = (state, guildId) => {
  const id = cleanId(guildId);
  return id ? state?.serverWhitelist?.[id] ?? null : null;
};

// The gate. Read-only and total: garbage state never throws and
// never accidentally approves a decided guild.
// Setup DM gate for army-bot joins: only when mother is in the
// guild AND the guild is approved. Army-only joins never trigger
// setup; scoped own-bot joins are handled by /mybot, not setup.
export function armyJoinSetupDue({ motherPresent, approved, scoped } = {}) {
  return Boolean(motherPresent && approved && !scoped);
}

export function guildApproved(state, guildId) {
  if (!guildId) return true; // DM always works
  const status = whitelistStatus(state, guildId);
  if (status === 'approved') return true;
  if (status === 'pending' || status === 'denied') return false;
  // Unknown: allowed only until migration has run (legacy servers
  // at first boot). After migration, unknown = not whitelisted.
  return !Number.isFinite(state?.whitelistMigratedAt);
}

// Instant leave applies to decided-unapproved guilds only.
// Approved (incl. pre-approved by id and owner guilds) never
// leaves; unknown pre-migration guilds are legacy-approved.
export function instantLeaveApplies(state, status) {
  if (status !== 'pending' && status !== 'denied') return false;
  return normalizeWhitelistConfig(state?.whitelistConfig).instantLeave;
}

// Set a status (approve / deny / pending). `by` is who decided:
// a user id, 'dashboard', 'migration', 'auto' (owner's own guild),
// 'join'. Returns the entry, or null for a bad id/status.
export function setWhitelistStatus(state, guildId, status, {
  by = null, name = null, ownerId = null, now = Date.now(),
  auditAction = null
} = {}) {
  ensureWhitelistState(state);
  const id = cleanId(guildId);
  if (!id || !WHITELIST_STATUSES.includes(status)) return null;
  const prev = state.serverWhitelist[id] ?? null;
  const entry = {
    status,
    at: now,
    by: cleanBy(by),
    name: cleanName(name) ?? prev?.name ?? null,
    ...(cleanId(ownerId) ?? prev?.ownerId
      ? { ownerId: cleanId(ownerId) ?? prev.ownerId } : {}),
    // Join-attempt history survives decisions (pending list shows
    // how often they tried); leftAt deliberately dropped: a fresh
    // decision restarts the auto-leave grace clock from `at`.
    ...(prev?.joins ? { joins: prev.joins } : {}),
    ...(Number.isFinite(prev?.lastJoinAt)
      ? { lastJoinAt: prev.lastJoinAt } : {}),
    ...(Number.isFinite(prev?.leaveDmAt)
      ? { leaveDmAt: prev.leaveDmAt } : {}),
    ...(cleanJoinDmClaims(prev?.joinDmAtBy)
      ? { joinDmAtBy: cleanJoinDmClaims(prev.joinDmAtBy) } : {})
  };
  state.serverWhitelist[id] = entry;
  recordWhitelistAudit(state, {
    guildId: id,
    action: auditAction ?? status,
    by: entry.by, name: entry.name, now
  });
  // Audit's ensure-state normalizes the map into fresh objects;
  // return the live entry so caller mutations stick.
  return state.serverWhitelist[id];
}

export function removeWhitelist(state, guildId, {
  by = null, now = Date.now()
} = {}) {
  ensureWhitelistState(state);
  const id = cleanId(guildId);
  if (!id || !state.serverWhitelist[id]) return false;
  const name = state.serverWhitelist[id].name ?? null;
  delete state.serverWhitelist[id];
  recordWhitelistAudit(state, {
    guildId: id, action: 'remove', by, name, now
  });
  return true;
}

const guildShape = (guild) => ({
  id: cleanId(guild?.id ?? guild?.guildId),
  name: cleanName(guild?.name),
  ownerId: cleanId(guild?.ownerId)
});

// A bot (mother or army) joined / became present in a guild.
// Owner-owned guilds auto-approve; known guilds keep their
// status (name/owner refreshed); new guilds start pending.
// Returns { entry, created, status, changed, prompt, leave } —
// prompt tells the caller to DM the guild owner the access flow
// (only for a genuinely new pending guild); leave tells the
// caller to DM-then-leave right now (instant leave, default on).
// Join attempts are counted on the entry (mother + army seeing
// the same join within a minute counts once) so the pending
// list records every attempt even though the bots left.
export function registerGuildJoin(state, guild, {
  botOwnerId = null, now = Date.now(), source = 'join'
} = {}) {
  ensureWhitelistState(state);
  const { id, name, ownerId } = guildShape(guild);
  if (!id) {
    return { entry: null, created: false, status: 'unknown',
      changed: false, prompt: false, leave: false };
  }
  const isJoin = /join/.test(String(source));
  const prev = state.serverWhitelist[id] ?? null;
  const ownerGuild = Boolean(botOwnerId && ownerId
    && String(ownerId) === String(botOwnerId));
  if (ownerGuild && prev?.status !== 'approved') {
    const entry = setWhitelistStatus(state, id, 'approved', {
      by: 'auto', name, ownerId, now, auditAction: 'auto-approve'
    });
    return { entry, created: !prev, status: 'approved',
      changed: true, prompt: false, leave: false };
  }
  if (prev) {
    // Refresh display facts; a rejoin after auto-leave restarts
    // the grace clock so the bots don't leave instantly again.
    let changed = false;
    if (name && prev.name !== name) { prev.name = name; changed = true; }
    if (ownerId && prev.ownerId !== ownerId) {
      prev.ownerId = ownerId; changed = true;
    }
    if (prev.leftAt) {
      delete prev.leftAt;
      prev.at = now;
      changed = true;
    }
    if (isJoin && !(Number.isFinite(prev.lastJoinAt)
      && now - prev.lastJoinAt < 60_000)) {
      prev.joins = (prev.joins ?? 0) + 1;
      prev.lastJoinAt = now;
      changed = true;
      if (prev.status !== 'approved') {
        recordWhitelistAudit(state, {
          guildId: id, action: 'join-attempt', by: source,
          name: prev.name, now
        });
      }
    }
    return { entry: state.serverWhitelist[id], created: false,
      status: prev.status, changed, prompt: false,
      leave: instantLeaveApplies(state, prev.status) };
  }
  const entry = setWhitelistStatus(state, id, 'pending', {
    by: source, name, ownerId, now, auditAction: 'pending'
  });
  if (isJoin) { entry.joins = 1; entry.lastJoinAt = now; }
  return { entry, created: true, status: 'pending',
    changed: true, prompt: true,
    leave: instantLeaveApplies(state, 'pending') };
}

// Boot step with every guild any bot is currently in.
// First run (migration): all present guilds are approved (a
// pre-existing denied record is respected) and migratedAt is
// stamped — existing servers never go silent.
// Later boots (sweep): present-but-unknown guilds register
// pending (owner-owned auto-approve), known ones keep status.
export function migrateWhitelist(state, guilds = [], {
  botOwnerId = null, now = Date.now()
} = {}) {
  ensureWhitelistState(state);
  const present = [];
  for (const guild of guilds ?? []) {
    const shape = guildShape(guild);
    if (!shape.id) continue;
    // Merge facts from every bot that sees the guild (mother
    // knows the owner; an army-only view may not).
    const existing = present.find((g) => g.id === shape.id);
    if (existing) {
      existing.name ??= shape.name;
      existing.ownerId ??= shape.ownerId;
    } else present.push(shape);
  }
  if (!Number.isFinite(state.whitelistMigratedAt)) {
    const approved = [];
    for (const guild of present) {
      const prev = state.serverWhitelist[guild.id];
      if (prev?.status === 'denied') continue; // a decision stands
      setWhitelistStatus(state, guild.id, 'approved', {
        by: 'migration', name: guild.name, ownerId: guild.ownerId,
        now, auditAction: 'migration-approve'
      });
      approved.push(guild.id);
    }
    state.whitelistMigratedAt = now;
    return { migrated: true, approved, pending: [], present: present.length };
  }
  const pending = [];
  const approved = [];
  for (const guild of present) {
    const result = registerGuildJoin(state, guild, {
      botOwnerId, now, source: 'sweep'
    });
    if (result.created && result.status === 'pending') {
      pending.push(guild.id);
    }
    if (result.changed && result.status === 'approved') {
      approved.push(guild.id);
    }
  }
  return { migrated: false, approved, pending, present: present.length };
}

// Guilds the bots must leave now. Instant leave (default on):
// every pending/denied guild, no grace. Otherwise the opt-in
// grace-period auto-leave. Approved never counts; entries
// already left (leftAt) are skipped — a rejoin clears leftAt
// in registerGuildJoin, so they become due again.
export function autoLeaveDue(state, now = Date.now()) {
  ensureWhitelistState(state);
  const cfg = state.whitelistConfig;
  if (!cfg.instantLeave && !cfg.autoLeave) return [];
  const graceMs = cfg.instantLeave
    ? 0 : cfg.graceHours * 60 * 60_000;
  return Object.entries(state.serverWhitelist)
    .filter(([, e]) => e.status !== 'approved' && !e.leftAt
      && Number.isFinite(e.at) && now - e.at >= graceMs)
    .map(([guildId, e]) => ({ guildId, ...e }));
}

export function markAutoLeft(state, guildId, now = Date.now(),
  action = 'auto-leave') {
  ensureWhitelistState(state);
  const id = cleanId(guildId);
  const entry = id ? state.serverWhitelist[id] : null;
  if (!entry) return false;
  // Mother + army leaving the same join both mark; audit once.
  if (Number.isFinite(entry.leftAt) && now - entry.leftAt < 60_000) {
    return false;
  }
  entry.leftAt = now;
  recordWhitelistAudit(state, {
    guildId: id, action, by: 'auto',
    name: entry.name, now
  });
  return true;
}

// Join DMs (access instructions before leaving, setup on an
// approved join) go to the inviter + guild owner, throttled
// 1h per guild + person + kind so re-adding the bots in a loop
// — or mother and an army bot racing the same join — can never
// double-DM anyone. claimJoinDm is the synchronous check-and-set
// callers run right before sending.
export const LEAVE_DM_COOLDOWN_MS = 60 * 60_000;
export const JOIN_DM_COOLDOWN_MS = LEAVE_DM_COOLDOWN_MS;

const joinDmKey = (kind, personId) => {
  const id = cleanId(personId);
  return id ? `${kind === 'setup' ? 'setup' : 'leave'}:${id}` : null;
};

export function joinDmDue(state, guildId, personId, {
  now = Date.now(), kind = 'leave'
} = {}) {
  const entry = whitelistEntry(state, guildId);
  if (!entry) return true;
  const key = joinDmKey(kind, personId);
  if (!key) {
    // No person known: legacy per-guild throttle.
    return !(Number.isFinite(entry.leaveDmAt)
      && now - entry.leaveDmAt < JOIN_DM_COOLDOWN_MS);
  }
  const at = entry.joinDmAtBy?.[key];
  if (Number.isFinite(at)) return now - at >= JOIN_DM_COOLDOWN_MS;
  // Pre-v3.7.5 claims only recorded the guild-level leaveDmAt,
  // and that DM went to the guild owner — it throttles the
  // owner, never a newly-resolved inviter.
  if (kind !== 'setup' && cleanId(personId) === entry.ownerId
    && Number.isFinite(entry.leaveDmAt)) {
    return now - entry.leaveDmAt >= JOIN_DM_COOLDOWN_MS;
  }
  return true;
}

export function markJoinDm(state, guildId, personId, {
  now = Date.now(), kind = 'leave'
} = {}) {
  ensureWhitelistState(state);
  const id = cleanId(guildId);
  const entry = id ? state.serverWhitelist[id] : null;
  if (!entry) return false;
  // Legacy guild-level stamp: owner/unknown only, so an inviter
  // claim never throttles the owner's own DM.
  if (kind !== 'setup'
    && (!cleanId(personId) || cleanId(personId) === entry.ownerId)) {
    entry.leaveDmAt = now;
  }
  const key = joinDmKey(kind, personId);
  if (key) {
    entry.joinDmAtBy = cleanJoinDmClaims({
      ...(entry.joinDmAtBy ?? {}), [key]: now
    }) ?? { [key]: now };
  }
  return true;
}

// Synchronous claim: true (and recorded) when this person may
// be DM'd now. Mother + army racing one join: exactly one wins
// per person.
export function claimJoinDm(state, guildId, personId, opts = {}) {
  if (!joinDmDue(state, guildId, personId, opts)) return false;
  // No whitelist entry (shouldn't happen on join paths, which
  // register first): nothing to record against, don't block.
  if (!whitelistEntry(state, guildId)) return true;
  return markJoinDm(state, guildId, personId, opts);
}

export function leaveDmDue(state, guildId, now = Date.now(),
  personId = null) {
  return joinDmDue(state, guildId, personId, { now, kind: 'leave' });
}
export function markLeaveDm(state, guildId, now = Date.now(),
  personId = null) {
  return markJoinDm(state, guildId, personId, { now, kind: 'leave' });
}

export function setWhitelistConfig(state, patch = {}) {
  ensureWhitelistState(state);
  state.whitelistConfig = normalizeWhitelistConfig({
    ...state.whitelistConfig,
    ...(patch && typeof patch === 'object' ? patch : {})
  });
  return state.whitelistConfig;
}

export function whitelistSummary(state) {
  ensureWhitelistState(state);
  const counts = { approved: 0, pending: 0, denied: 0 };
  for (const entry of Object.values(state.serverWhitelist)) {
    if (counts[entry.status] !== undefined) counts[entry.status]++;
  }
  return {
    ...counts,
    migratedAt: state.whitelistMigratedAt,
    config: { ...state.whitelistConfig }
  };
}

// !whitelist list|approve|deny|remove <guildId> — pure parse.
// Bare !whitelist = list. Guild id may be omitted for approve/
// deny/remove when run inside the target guild (caller fills it).
export function parseWhitelistCommand(rest = []) {
  const args = (rest ?? []).map((t) => String(t).trim()).filter(Boolean);
  const sub = (args[0] ?? 'list').toLowerCase();
  if (['list', 'ls', 'status', 'show'].includes(sub)) {
    return { action: 'list' };
  }
  if (['approve', 'allow', 'accept', 'yes'].includes(sub)) {
    return { action: 'approve', guildId: cleanId(args[1]) };
  }
  if (['deny', 'reject', 'block', 'no'].includes(sub)) {
    return { action: 'deny', guildId: cleanId(args[1]) };
  }
  if (['remove', 'rm', 'delete', 'forget'].includes(sub)) {
    return { action: 'remove', guildId: cleanId(args[1]) };
  }
  // !whitelist <guildId> = show that one guild in the list.
  if (cleanId(args[0])) return { action: 'list', guildId: cleanId(args[0]) };
  return { action: null, usage: 'list|approve|deny|remove <guildId>' };
}

const fmtAt = (at) => (Number.isFinite(at)
  ? new Date(at).toISOString().slice(0, 10) : '—');

// Owner-facing list lines (pending first — those need a decision).
export function formatWhitelistList(state, { guildId = null } = {}) {
  ensureWhitelistState(state);
  const rank = { pending: 0, denied: 1, approved: 2 };
  const rows = Object.entries(state.serverWhitelist)
    .filter(([id]) => !guildId || id === String(guildId))
    .sort((a, b) => rank[a[1].status] - rank[b[1].status]
      || (b[1].at ?? 0) - (a[1].at ?? 0));
  if (!rows.length) {
    return guildId
      ? [`${guildId} — no whitelist record (bots stay silent there until approved)`]
      : ['no servers on the whitelist yet'];
  }
  return rows.map(([id, e]) =>
    `${e.status} — ${e.name ?? 'server'} (${id}) · since ${fmtAt(e.at)}`
    + `${e.by ? ` · by ${e.by}` : ''}`
    + `${e.joins > 1 ? ` · ${e.joins} join attempts` : ''}`
    + `${e.leftAt ? ' · bots left' : ''}`);
}
