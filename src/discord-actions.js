// Discord-native action comprehension — pure logic, no I/O.
//
// The failure mode this kills (real screenshots): "@cash ping arab"
// answered "ping ARAB?? nah ur tweaking" and "and ping me" got a
// latency joke. Those are commands to DO a Discord thing — mention
// someone — not topics to riff on. This module reads a messy message
// for a Discord-native action (ping / react / pin / vc / ...),
// resolves who or what it points at, and executes it through
// injected env functions so chat.js owns all the discord.js wiring.
//
// Safety invariants:
//   - @everyone / @here / roles are NEVER pinged — people only
//     (Jiah, 2026-12-29). They parse as a refused action, execute
//     re-checks, and relayed text has role-mention syntax stripped.
//   - Pings are rate-limited per target and per requester.
//   - Role requests are self-only and fail closed: a role is
//     assigned only when it resolves unambiguously, carries no
//     permission beyond the benign set, is not managed, sits below
//     the bot's highest role, and passes the per-user rate limit.
//     Unknown permissions/position refuse rather than guess.
//   - Blacklisted channels gate every action.
//   - Every execution attempt is audited via env.audit.

export const EVERYONE_REFUSAL =
  'nah. im not pinging everyone for you, do that yourself';

export const ROLE_REFUSAL = 'nah i only ping people';

const FILLER_TAIL =
  /\s+(rn|right now|now|pls|plz|please|asap|real quick|quick|fast|for me|bro|bruh|lol|lmao|😭|💀)+$/i;

// Words that read as a group/role rather than one person when pinged.
const GROUP_WORDS = new Set([
  'mods', 'mod', 'admins', 'admin', 'staff', 'helpers', 'helper',
  'boosters', 'booster', 'members', 'member', 'owners', 'owner',
  'devs', 'dev', 'team', 'everybody', 'yall', "y'all", 'guys',
  'chat', 'server', 'people', 'folks', 'vcs', 'gamers', 'og', 'ogs'
]);

export const EMOJI_WORDS = {
  skull: '💀', dead: '💀', fire: '🔥', lit: '🔥', heart: '❤️',
  love: '❤️', laugh: '😂', laughing: '😂', lol: '😂', cry: '😭',
  crying: '😭', sob: '😭', clown: '🤡', eyes: '👀', eye: '👀',
  thumbsup: '👍', 'thumbs up': '👍', like: '👍', thumbsdown: '👎',
  'thumbs down': '👎', dislike: '👎', wave: '👋', hi: '👋',
  pray: '🙏', please: '🙏', thinking: '🤔', think: '🤔',
  shrug: '🤷', cap: '🧢', crown: '👑', king: '👑', queen: '👑',
  goat: '🐐', star: '⭐', check: '✅', x: '❌', cross: '❌',
  hundred: '💯', '100': '💯', muscle: '💪', strong: '💪',
  sunglasses: '😎', cool: '😎', angry: '😡', mad: '😡',
  sleepy: '😴', sleep: '😴', party: '🎉', tada: '🎉',
  rocket: '🚀', money: '💸', cash: '💸', eyes2: '👀',
  raisedhands: '🙌', clap: '👏', point: '👉', down: '👇',
  up: '👆', ok: '👌', okay: '👌', handshake: '🤝', shake: '🤝',
  eyesclosed: '🙈', monkey: '🙈', poop: '💩', shit: '💩',
  rat: '🐀', snake: '🐍', pig: '🐷', cow: '🐄', dog: '🐶',
  cat: '🐱', butterfly: '🦋', wing: '🪽', wings: '🪽'
};

const norm = (s) => String(s ?? '').toLowerCase()
  .replace(/[@#]/g, '').replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\s+/g, ' ').trim();

function stripTail(s) {
  let out = s.trim();
  for (let i = 0; i < 4; i++) {
    const next = out.replace(FILLER_TAIL, '').trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

// Remove how the message addresses the bot / opens, so the command
// shows through: "@cash ping arab" -> "ping arab",
// "yo cash can u ping me rn" -> "ping me rn", "and ping me" -> "ping me".
function stripAddress(raw, botNames) {
  let s = raw.trim();
  const names = [...new Set(['jarvis', ...botNames].map(norm).filter(Boolean))];
  for (let i = 0; i < 6; i++) {
    const before = s;
    s = s.replace(/^(and|so|then|also|but|yo+|ay+o?|hey+|hi+|bro+|bruh|pls|plz|please)[\s,]+/i, '');
    for (const n of names) {
      const re = new RegExp(`^@?${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s,:-]*`, 'i');
      s = s.replace(re, '');
    }
    // "@anyone ping arab" — a leading @name before a command verb is
    // addressing the bot, whoever it names.
    s = s.replace(/^@[\w.-]+\s+(?=(ping|tag|mention|react|pin|delete|join|hop|leave|mute|unmute|check|reply|edit|put|give|add)\b)/i, '');
    s = s.replace(/^(can|could|would|will)\s+(u|you|ya)\s+/i, '');
    s = s.replace(/^(pls|plz|please)\s+/i, '');
    if (s === before) break;
  }
  return s.trim();
}

// ------------------------------------------------------------------
// Resolution: exact > prefix > contains > typo, ties are ambiguous.
// ------------------------------------------------------------------

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 },
    (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // Adjacent transposition ("arba" -> "arab") costs 1.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[a.length][b.length];
}

function scoreField(q, field) {
  const f = norm(field);
  if (!q || !f) return 0;
  if (f === q) return 100;
  if (f.startsWith(q)) return 80;
  if (f.split(' ').some((w) => w.startsWith(q))) return 70;
  if (f.includes(q)) return 60;
  if (q.length >= 4 && editDistance(q, f) <= 1) return 40;
  return 0;
}

function resolve(query, items, fields, key) {
  const q = norm(query);
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!q || !list.length) return { status: 'not_found', candidates: [] };
  const scored = list
    .map((item) => ({
      item,
      score: Math.max(...fields.map((f) => scoreField(q, item[f])))
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { status: 'not_found', candidates: [] };
  const top = scored[0].score;
  const tied = scored.filter((s) => s.score === top).map((s) => s.item);
  if (tied.length > 1) return { status: 'ambiguous', candidates: tied };
  return { status: 'found', [key]: tied[0], match: tied[0], candidates: tied };
}

// members: [{ id, name, nickname, username, roles }]
export function resolveMember(query, members) {
  return resolve(query, members, ['name', 'nickname', 'username'], 'member');
}

// roles: [{ id, name, mentionable?, memberCount?, color? }]
export function resolveRole(query, roles) {
  return resolve(query, roles, ['name'], 'role');
}

// channels: [{ id, name, type? }]
export function resolveChannel(query, channels) {
  return resolve(query, channels, ['name'], 'channel');
}

// ------------------------------------------------------------------
// Ping rate limiting: per target (don't spam one person) and per
// requester (don't let one person spam everyone).
// ------------------------------------------------------------------

export function createPingLimiter({
  perTargetMs = 60_000, perRequesterMs = 15_000, now = Date.now
} = {}) {
  const byTarget = new Map();
  const byRequester = new Map();
  const check = ({ targetId, requesterId } = {}) => {
    const t = now();
    const waits = [];
    if (targetId != null && byTarget.has(String(targetId))) {
      waits.push({ reason: 'target', ms: perTargetMs - (t - byTarget.get(String(targetId))) });
    }
    if (requesterId != null && byRequester.has(String(requesterId))) {
      waits.push({ reason: 'requester', ms: perRequesterMs - (t - byRequester.get(String(requesterId))) });
    }
    const blocking = waits.filter((w) => w.ms > 0)
      .sort((a, b) => b.ms - a.ms)[0];
    if (blocking) {
      return { allowed: false, reason: blocking.reason, retryAfterMs: blocking.ms };
    }
    return { allowed: true, retryAfterMs: 0 };
  };
  const record = ({ targetId, requesterId } = {}) => {
    const t = now();
    if (targetId != null) byTarget.set(String(targetId), t);
    if (requesterId != null) byRequester.set(String(requesterId), t);
  };
  return {
    check,
    record,
    tryAcquire(args) {
      const verdict = check(args);
      if (verdict.allowed) record(args);
      return verdict;
    },
    reset() { byTarget.clear(); byRequester.clear(); }
  };
}

// ------------------------------------------------------------------
// Role requests: self-service only, fail closed.
//
// A role is assignable ONLY when every check is positively
// established: unambiguous resolution, permissions known and entirely
// within the benign set below, not managed, position strictly below
// the bot's highest role, and inside the per-user rate limit.
// Anything unknown (missing permissions, missing position, malformed
// limiter) refuses — never assign on a guess.
// ------------------------------------------------------------------

// The only permissions a self-service role may carry. Anything else
// (Administrator, ManageGuild, ManageRoles, ManageChannels,
// KickMembers, BanMembers, ModerateMembers, MentionEveryone,
// ManageMessages, ManageNicknames, ManageWebhooks,
// ManageEmojisAndStickers, ManageEvents, ManageThreads, ViewAuditLog,
// MoveMembers, MuteMembers, DeafenMembers, PrioritySpeaker, and every
// other flag, known or not) is elevated.
export const BENIGN_ROLE_PERMISSIONS = [
  'ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AddReactions',
  'Connect', 'Speak', 'Stream', 'UseApplicationCommands', 'EmbedLinks',
  'AttachFiles', 'ChangeNickname'
];

// Discord permission bit positions for the benign set.
const BENIGN_PERMISSION_BITS = [10, 11, 16, 6, 20, 21, 9, 31, 14, 15, 26];
const BENIGN_PERMISSION_MASK = BENIGN_PERMISSION_BITS
  .reduce((mask, bit) => mask | (1n << BigInt(bit)), 0n);

const permKey = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
const BENIGN_PERMISSION_KEYS = new Set(BENIGN_ROLE_PERMISSIONS.map(permKey));

// -> { status: 'safe' | 'elevated' | 'unknown', elevated: [...] }
// Accepts flag-name arrays, a single flag name, comma-separated flag
// names, a bitfield string/number/bigint, a Set, or a discord.js
// PermissionsBitField-like { bitfield } / { toArray() }.
export function rolePermissionVerdict(role) {
  const perms = role?.permissions;
  if (perms == null) return { status: 'unknown', elevated: [] };

  const fromBitfield = (value) => {
    let bits;
    try {
      if (typeof value === 'bigint') bits = value;
      else if (typeof value === 'number') {
        if (!Number.isFinite(value) || value < 0) return null;
        bits = BigInt(Math.trunc(value));
      } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        bits = BigInt(value.trim());
      } else return null;
    } catch { return null; }
    if (bits < 0n) return null;
    const elevatedBits = bits & ~BENIGN_PERMISSION_MASK;
    return elevatedBits === 0n
      ? { status: 'safe', elevated: [] }
      : { status: 'elevated', elevated: [`bitfield:${elevatedBits}`] };
  };

  if (typeof perms === 'number' || typeof perms === 'bigint') {
    return fromBitfield(perms) ?? { status: 'unknown', elevated: [] };
  }
  if (typeof perms === 'string') {
    const bitfield = fromBitfield(perms);
    if (bitfield) return bitfield;
    const names = perms.split(',').map((s) => s.trim()).filter(Boolean);
    if (!names.length) return { status: 'unknown', elevated: [] };
    const elevated = names.filter((n) => !BENIGN_PERMISSION_KEYS.has(permKey(n)));
    return elevated.length
      ? { status: 'elevated', elevated }
      : { status: 'safe', elevated: [] };
  }
  if (typeof perms === 'object') {
    if (perms.bitfield != null) {
      return fromBitfield(perms.bitfield) ?? { status: 'unknown', elevated: [] };
    }
    const list = perms instanceof Set ? [...perms]
      : Array.isArray(perms) ? perms
      : typeof perms.toArray === 'function' ? perms.toArray()
      : null;
    if (!list) return { status: 'unknown', elevated: [] };
    const elevated = [];
    for (const entry of list) {
      if (typeof entry === 'number' || typeof entry === 'bigint'
        || (typeof entry === 'string' && /^\d+$/.test(entry.trim()))) {
        const verdict = fromBitfield(entry);
        if (!verdict) return { status: 'unknown', elevated: [] };
        elevated.push(...verdict.elevated);
      } else if (!BENIGN_PERMISSION_KEYS.has(permKey(entry))) {
        // Unknown flag names are elevated by definition: fail closed.
        elevated.push(String(entry));
      }
    }
    return elevated.length
      ? { status: 'elevated', elevated }
      : { status: 'safe', elevated: [] };
  }
  return { status: 'unknown', elevated: [] };
}

// Per-user role-request limiter: default 3 successful-path acquires
// per hour. check() peeks, record() consumes, tryAcquire() does both.
export function createRoleLimiter({
  limit = 3, windowMs = 3_600_000, now = Date.now
} = {}) {
  const hits = new Map(); // key -> [timestamps]
  const keyOf = (args) => {
    const a = typeof args === 'string' ? { userId: args } : (args ?? {});
    const userId = a.userId ?? a.requesterId ?? null;
    return userId == null ? null : `${a.guildId ?? ''}:${userId}`;
  };
  const prune = (key, t) => {
    const kept = (hits.get(key) ?? []).filter((ts) => t - ts < windowMs);
    if (kept.length) hits.set(key, kept); else hits.delete(key);
    return kept;
  };
  const check = (args) => {
    const key = keyOf(args);
    if (key == null) return { allowed: false, retryAfterMs: windowMs };
    const t = now();
    const kept = prune(key, t);
    if (kept.length >= limit) {
      return { allowed: false, retryAfterMs: Math.max(0, kept[0] + windowMs - t) };
    }
    return { allowed: true, retryAfterMs: 0 };
  };
  const record = (args) => {
    const key = keyOf(args);
    if (key == null) return;
    const t = now();
    hits.set(key, [...prune(key, t), t]);
  };
  return {
    check,
    record,
    tryAcquire(args) {
      const verdict = check(args);
      if (verdict.allowed) record(args);
      return verdict;
    },
    reset() { hits.clear(); }
  };
}

// Shared default when env.roleLimiter is not injected. Inject a fresh
// createRoleLimiter() per guild/process (and per test) to isolate it.
const defaultRoleLimiter = createRoleLimiter();
export function resetDefaultRoleLimiter() { defaultRoleLimiter.reset(); }

// env.roleLimiter contract: { tryAcquire({userId, requesterId,
// guildId}) -> {allowed, retryAfterMs?} | boolean }, or
// { check(args), record(args) }, or a function (args) -> verdict.
// Returns { allowed, retryAfterMs }; throws on a malformed limiter
// so the caller can fail closed instead of assigning unlimited.
async function acquireRoleSlot(env, userId) {
  const limiter = env.roleLimiter ?? defaultRoleLimiter;
  const args = { userId, requesterId: userId, guildId: env.guildId ?? null };
  let verdict;
  if (typeof limiter === 'function') {
    verdict = await limiter(args);
  } else if (limiter && typeof limiter.tryAcquire === 'function') {
    verdict = await limiter.tryAcquire(args);
  } else if (limiter && typeof limiter.check === 'function') {
    verdict = await limiter.check(args);
    const allowed = typeof verdict === 'boolean' ? verdict
      : verdict?.allowed ?? verdict?.ok;
    if (allowed && typeof limiter.record === 'function') {
      await limiter.record(args);
    }
  } else {
    throw new Error('malformed roleLimiter');
  }
  if (typeof verdict === 'boolean') return { allowed: verdict, retryAfterMs: 0 };
  const allowed = verdict?.allowed ?? verdict?.ok ?? verdict?.success;
  if (typeof allowed !== 'boolean') throw new Error('malformed roleLimiter verdict');
  return { allowed, retryAfterMs: verdict.retryAfterMs ?? 0 };
}

// ------------------------------------------------------------------
// Parsing.
// ctx: { botNames?, authorId?, authorName?, referencedMessageId?,
//        referencedAuthor?: {id,name}, lastMentioned?: {id,name},
//        mentions?: [{id,name}], roleMentions?: [{id,name}],
//        channelMentions?: [{id,name}], members?, roles?, channels? }
// ------------------------------------------------------------------

export function parseDiscordAction(text, ctx = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const botNames = ctx.botNames ?? [];
  const body = stripAddress(raw, botNames);
  const lower = body.toLowerCase().replace(/[.!]+$/, '').trim();
  if (!lower) return null;
  const act = (action, extra = {}) => ({ action, raw, ...extra });

  // Negations / past tense / latency talk are conversation, not commands.
  if (/^(don'?t|do not|never|stop|quit|no)\b/.test(lower)
    && /\b(ping|tag|mention|react|pin|delete|mute|put|give|add)\b/.test(lower)) return null;
  if (/^(my|your|ur|the|this|that)\s+ping\b/.test(lower)
    || /\bping\s+(is|was|so|too)\b/.test(lower)
    || /^(what'?s|what is|how'?s|hows)\s+(your|ur|the)?\s*ping\b/.test(lower)
    || /\b(pinged|tagged|mentioned|reacted|pinned|deleted)\b/.test(lower)) {
    return null;
  }

  // @everyone / @here: refused, always. (Questions about them fall
  // through to discordConceptReply — those aren't imperatives.)
  if (/\b(ping|tag|mention|@)\s*@?(everyone|here|everybody|all)\b/.test(lower)
    || /^@(everyone|here)\b/.test(lower)
    || /\bping\s+(the\s+)?(whole\s+)?(server|chat)\b/.test(lower)) {
    return act('refused', {
      reason: 'everyonePing', target: 'everyone', reply: EVERYONE_REFUSAL
    });
  }

  let m;

  // roleRequest (self only): "put me on Gone Quiet",
  // "give me the Gone Quiet role", "can i get Gone Quiet",
  // "add me to Gone Quiet". Bot-name prefix already stripped by
  // stripAddress via ctx.botNames. X keeps its typed casing
  // (multiword names included); a trailing "role"/filler comes off.
  // "give me X" without "role" and "can i get a break" are not role
  // requests — too easily ordinary conversation.
  {
    const clean = body.replace(/[?!.]+$/, '').trim();
    let roleQuery = null;
    m = clean.match(/^put me on\s+(.+)$/i)
      || clean.match(/^add me to\s+(.+)$/i)
      || clean.match(/^give me\s+(?:the\s+)?role\s+(.+)$/i)
      || clean.match(/^(?:give me|gimme)\s+(?:the\s+)?(.+?)\s+role$/i)
      || clean.match(/^(?:can|could) i get\s+(.+)$/i)
      || clean.match(/^(?:can|could) i have\s+(?:the\s+)?(.+?)\s+role$/i);
    if (m) {
      const captured = m[1].trim();
      // "can i get a/some ..." is asking for a thing, not a named role.
      if (!/^(a|an|some|any|more)\s+/i.test(captured)) {
        roleQuery = stripTail(captured.replace(/^(the|a|an)\s+/i, ''));
        roleQuery = stripTail(roleQuery.replace(/\s+role$/i, '').trim());
      }
    }
    if (roleQuery
      && !/^(me|him|her|them|that|this|it|role|vc|voice|call|help)$/i.test(roleQuery)
      && !/^(in|on|to|into)\s+(the\s+)?(vc|voice|call)$/i.test(roleQuery)) {
      return act('roleRequest', {
        type: 'roleRequest', roleQuery, target: 'self'
      });
    }
  }

  // sendInChannel: "say hi in #general", "post in #announcements: x",
  // "send 'yo' to #chat", "tell #general we're live"
  m = body.match(/^(?:say|send|post|drop)\s+["']?(.+?)["']?\s+(?:in|to|into)\s+#?([\w-]+)\s*$/i)
    || body.match(/^(?:say|send|post|drop)\s+(?:in|to|into)\s+#?([\w-]+)\s*[:,-]?\s+(.+)$/i)
      && (() => {
        const mm = body.match(/^(?:say|send|post|drop)\s+(?:in|to|into)\s+#?([\w-]+)\s*[:,-]?\s+(.+)$/i);
        return mm && [mm[0], mm[2], mm[1]];
      })()
    || body.match(/^tell\s+#?([\w-]+)\s+(.+)$/i)
      && (() => {
        const mm = body.match(/^tell\s+#?([\w-]+)\s+(.+)$/i);
        return mm && [mm[0], mm[2], mm[1]];
      })();
  if (m && m[1] && m[2] && !/^(me|him|her|them)$/i.test(m[2])) {
    // "say hi to arab" is for a person, not a channel — when the
    // roster is known and the target is a member, not a channel.
    const isPerson = ctx.members?.length
      && resolveMember(m[2], ctx.members).status === 'found'
      && resolveChannel(m[2], ctx.channels ?? []).status !== 'found';
    if (!isPerson) {
      return act('sendInChannel', {
        channelName: m[2].toLowerCase(), text: m[1].trim()
      });
    }
  }

  // checkChannel: "check #general", "whats happening in #chat",
  // "what did i miss in #announcements", "summarize #general"
  m = lower.match(/^(?:check|look at|read|summarize|sum up|catch me up on)\s+#?([\w-]+)(?:\s+(?:rn|now|pls|please))?$/)
    || lower.match(/^what(?:'s| is| was)?\s+(?:happening|going on|popping|new)\s+in\s+#?([\w-]+)/)
    || lower.match(/^what did i miss\s+in\s+#?([\w-]+)/)
    || lower.match(/^anything\s+(?:new\s+)?in\s+#?([\w-]+)/);
  if (m) return act('checkChannel', { name: m[1] });

  // whosInVc before whosOnline ("who's in vc" contains neither, but
  // "who's online in vc" should mean vc).
  if (/^who(?:'s|s| is|se)?\s+(?:all\s+)?(?:in|on)\s+(?:the\s+)?(vc|voice|call)\b/.test(lower)
    || /^who\s+in\s+(vc|voice)\b/.test(lower)
    || /^(?:list\s+)?(?:vc|voice)\s+(?:check|list|people)\b/.test(lower)) {
    return act('whosInVc');
  }
  if (/^who(?:'s|s| is|se)?\s+(?:all\s+)?online\b/.test(lower)
    || /^who\s+online\b/.test(lower)
    || /^(?:anyone|anybody)\s+(?:online|on|awake|up)\b/.test(lower)
    || /^who(?:'s|s| is)\s+(?:on|awake|up|active)\b/.test(lower)) {
    return act('whosOnline');
  }

  // roleInfo: "who has the mod role", "what role is booster" is a
  // concept question; "info on the mod role" / "how many mods" is info.
  m = lower.match(/^who(?:'s| is| has| got)?\s+(?:has\s+)?(?:the\s+)?@?([\w -]+?)\s+role\b/)
    || lower.match(/^(?:info|details)\s+(?:on|about)\s+(?:the\s+)?@?([\w -]+?)(?:\s+role)?$/)
    || lower.match(/^how many\s+@?([\w-]+)(?:\s+role)?(?:\s+(?:are there|we got|is there))?$/);
  if (m && !/^(online|in vc|people|members in)/.test(m[1])) {
    return act('roleInfo', { name: stripTail(m[1].trim()) });
  }

  // slowmodeInfo (state of THIS channel; definition is a concept).
  if (/\bslowmode\b/.test(lower)
    && /\b(set to|on|off|enabled|here|this channel|how long|seconds?)\b/.test(lower)
    && !/^what\s+(is|does)\b/.test(lower)) {
    return act('slowmodeInfo');
  }

  // Voice.
  if (/^(hop|get|come|pull up|join|enter|go)\s+(in|into|on|to)?\s*(the\s+|my\s+|our\s+)?(vc|voice|call)\b/.test(lower)
    || /^(join|hop in|get in)\s+(my|our|the)\s+(vc|voice|call)\b/.test(lower)
    || /^come\s+(vc|voice)\b/.test(lower)) {
    return act('joinVc');
  }
  if (/^(gtfo|get out|hop out|leave|exit|dip|bounce|disconnect|dc)\b.*\b(vc|voice|call)\b/.test(lower)
    || /^(leave|exit)\s+(the\s+)?(vc|voice|call)\b/.test(lower)) {
    return act('leaveVc');
  }
  if (/^(unmute|un-mute)\s+(yourself|urself|you|u)\b/.test(lower)
    || /^unmute$/.test(lower)) {
    return act('unmuteSelf');
  }
  if (/^(mute|shut up)\s+(yourself|urself|you|u)\b/.test(lower)
    || /^mute\s+(up|your mic|ur mic)\b/.test(lower)) {
    return act('muteSelf');
  }

  // react: "react skull", "react with 💀", "react to that with fire",
  // "drop a skull reaction", "react 💀 to his message"
  m = body.match(/^react\s+(?:to\s+(that|this|it|him|her|them|his|hers|mine|my message|his message|her message|the last one)\s+)?(?:with\s+)?(\S+(?:\s+up|\s+down)?)(?:\s+(?:to|on)\s+(that|this|it|him|her|them|his|hers|mine))?/i)
    || body.match(/^(?:drop|add|put)\s+(?:a\s+)?(\S+)\s+reaction(?:\s+(?:to|on)\s+(that|this|it|him|her|them))?/i)
      && (() => {
        const mm = body.match(/^(?:drop|add|put)\s+(?:a\s+)?(\S+)\s+reaction(?:\s+(?:to|on)\s+(that|this|it|him|her|them))?/i);
        return mm && [mm[0], mm[2], mm[1]];
      })();
  if (m) {
    const token = stripTail(String(m[2]).toLowerCase());
    const emoji = EMOJI_WORDS[token]
      || EMOJI_WORDS[token.replace(/\s+/g, '')]
      || (/^\p{Extended_Pictographic}/u.test(token) ? token : null)
      || (/^<a?:\w+:\d+>$/.test(token) ? token : null);
    if (emoji) {
      return act('react', {
        emoji, targetRef: (m[1] || m[3] || 'that').toLowerCase()
      });
    }
    // "react to that" with no emoji named: token is a stray preposition.
    const stray = /^(to|with|on|that|this|it)$/.test(token);
    return act('react', {
      emoji: null, emojiWord: stray ? null : token, targetRef: 'that'
    });
  }

  // replyTo: "reply to that", "reply to him saying nah"
  m = body.match(/^reply\s+to\s+(that|this|it|him|her|them|his message|her message|that message|the last one)(?:\s+(?:saying|with|:)\s+(.+))?$/i);
  if (m) {
    return act('replyTo', {
      ref: m[1].toLowerCase(), text: m[2]?.trim() || null
    });
  }

  // editOwn: "edit your last message to x", "edit that to say x"
  m = body.match(/^(?:edit|change|fix)\s+(?:your|ur|that|it|the last one|your last message|ur last message|your message|ur message)(?:\s+message)?\s+(?:to\s+(?:say\s+)?|saying\s+|:\s*)(.+)$/i);
  if (m) return act('editOwn', { text: m[1].trim() });

  // deleteOwn: "delete that shi", "delete ur last message", "unsend that".
  // "delete his message" is moderation of someone else — not ours.
  if (/^(delete|remove|unsend|erase)\s+(that|it|this|your|ur)\b/.test(lower)
    && !/\b(his|her|their|that guy'?s)\s+(message|msg)\b/.test(lower)) {
    return act('deleteOwn', { targetRef: 'that' });
  }

  // pinThat / unpin.
  if (/^(pin)\s+(that|this|it|that message|this message)\b/.test(lower)) {
    return act('pinThat', { targetRef: 'that' });
  }
  if (/^(unpin)\s+(that|this|it)\b/.test(lower)) {
    return act('unpinThat', { targetRef: 'that' });
  }

  // ---- Ping family ----
  // "@ arab" / "@arab" bare mention command.
  m = lower.match(/^@\s*([\w.-]+)$/);
  if (m && !botNames.map(norm).includes(m[1])) {
    if (m[1] === 'me') return act('pingMe');
    return pingTarget(act, m[1], ctx, null);
  }

  m = body.match(/^(ping|tag|mention|@)\s+(.+)$/i);
  if (m) {
    let rest = m[2].trim();
    // "ping arab and tell him X" / "ping arab saying X"
    let message = null;
    const msgSplit = rest.match(/^(.+?)\s+(?:and\s+)?(?:tell\s+(?:him|her|them)\s+|saying\s+|say\s+)(.+)$/i);
    if (msgSplit) { rest = msgSplit[1]; message = msgSplit[2].trim(); }
    rest = stripTail(rest.replace(/^@\s*/, '').replace(/[.!?]+$/, ''));
    const target = rest.toLowerCase();
    if (!target) return null;
    if (/^(me|myself)$/.test(target)) return act('pingMe', { message });
    if (/^(him|her|them|that guy|that girl|that dude|that one)$/.test(target)) {
      const known = ctx.lastMentioned || ctx.referencedAuthor || null;
      return act('pingUser', {
        name: known?.name ?? null, targetId: known?.id ?? null,
        ref: target, message
      });
    }
    // Explicit role: "ping the mod role", "ping role mods"
    const roleMatch = target.match(/^(?:the\s+)?(.+?)\s+role$/)
      || target.match(/^role\s+(.+)$/);
    if (roleMatch) {
      return act('refused', {
        reason: 'rolePing', target: roleMatch[1].trim(), reply: ROLE_REFUSAL
      });
    }
    const bare = target.replace(/^the\s+/, '');
    // A real mention in the message beats name guessing.
    const mentioned = (ctx.mentions ?? []).find(
      (u) => norm(u.name) === norm(bare) || String(u.id) === bare);
    if (mentioned) {
      return act('pingUser', {
        name: mentioned.name ?? bare, targetId: mentioned.id, message
      });
    }
    const roleMentioned = (ctx.roleMentions ?? []).find(
      (r) => norm(r.name) === norm(bare));
    if (roleMentioned) {
      return act('refused', {
        reason: 'rolePing', target: roleMentioned.name, reply: ROLE_REFUSAL
      });
    }
    return pingTarget(act, bare, ctx, message);
  }

  return null;
}

function pingTarget(act, name, ctx, message) {
  const bare = name.replace(/^the\s+/, '');
  // If we know the roster, let resolution decide person vs role.
  if (ctx.members?.length || ctx.roles?.length) {
    const member = resolveMember(bare, ctx.members ?? []);
    const role = resolveRole(bare, ctx.roles ?? []);
    if (member.status === 'found' && role.status !== 'found') {
      return act('pingUser', { name: bare, targetId: member.member.id, message });
    }
    if (role.status === 'found' && member.status !== 'found') {
      return act('refused', {
        reason: 'rolePing', target: bare, reply: ROLE_REFUSAL
      });
    }
    if (member.status === 'found' && role.status === 'found') {
      return act('pingUser', { name: bare, targetId: member.member.id, message });
    }
  }
  if (GROUP_WORDS.has(bare)) {
    return act('refused', { reason: 'rolePing', target: bare, reply: ROLE_REFUSAL });
  }
  return act('pingUser', { name: bare, message });
}

// ------------------------------------------------------------------
// Discord concept knowledge: short, accurate, in-character.
// ------------------------------------------------------------------

const CONCEPTS = [
  [/\b(server\s+)?boost(s|ing|ed)?\b/, 'boosting is members paying to level the server up. more boosts = more emoji slots, better audio quality, animated icon n stuff. nitro comes with 2 boosts'],
  [/\bnitro\b/, 'nitro is discords paid sub. custom emoji in any server, animated avatar/banner, bigger uploads, hd streaming, and 2 server boosts. basic is the cheap version with less'],
  [/\bthreads?\b/, 'a thread is a side convo branching off a channel or message so it doesnt flood the main chat. it auto-archives when it goes quiet'],
  [/\bembeds?\b/, 'an embed is that formatted box with the colored bar bots send. regular users cant make them natively, its a bot/webhook thing'],
  [/\bslowmode\b/, 'slowmode makes everyone wait between messages in a channel, like 1 message every 10 seconds. mods with manage messages bypass it'],
  [/\btimeouts?\b|\btimed out\b/, 'a timeout is a mod muting you server-wide for a set time. you can still read, just cant send messages or join vc til it ends'],
  [/\breactions?\b/, 'reactions are the emoji under a message. tap one to add yours. using another servers custom emoji needs nitro'],
  [/\bpins?\b|\bpinned\b/, 'pinned messages are saved to the channel pins list so they dont get buried. 50 max per channel'],
  [/\bperms?\b|\bpermissions?\b/, 'perms come from your roles, and channels can override them per role. admin bypasses basically everything, and role order decides who can mod who'],
  [/\broles?\b/, 'roles are labels with perms and a color attached. your highest role decides your name color, and mods stack them to control who can do what'],
  [/(@everyone|@here|everyone ping|here ping)\b/, '@everyone pings the whole server, @here only pings people online. both need the perm, and both make everyone hate you'],
  [/\b(ping|mention)s?\b/, 'a ping is an @mention, it notifies that person even if the channel is muted for them. @name pings one person. i only ping people tho, not roles'],
  [/\bvanity\b/, 'a vanity is the custom invite link like discord.gg/uhh. servers get it from partner/verified status or enough boosts'],
  [/\bguild tag\b|\bserver tag\b/, 'the guild tag is that little badge next to your name showing which server you rep. you pick it in settings if the server has it set up'],
  [/\bchannels?\b/, 'channels split the server into topics. text channels for messages, voice channels for vc, and perms decide who sees what']
];

export function discordConceptReply(text) {
  const lower = String(text ?? '').toLowerCase().trim();
  if (!lower) return null;
  const asking = /\?/.test(lower)
    || /^(what|whats|what's|how|why|when|who|explain|tell me|define)\b/.test(lower)
    || /\b(what is|whats|what's|how does|how do|explain|mean|work)\b/.test(lower);
  if (!asking) return null;
  for (const [re, line] of CONCEPTS) {
    if (re.test(lower)) return line;
  }
  return null;
}

// ------------------------------------------------------------------
// Execution through injected env. env functions (all may be async):
//   send({content, mentions, roleMentions})   react({emoji,targetRef,messageId})
//   replyTo({ref,text,messageId})             editOwn({text})
//   deleteOwn({targetRef})                    pin({targetRef,messageId})
//   unpin({targetRef,messageId})              joinVc() / leaveVc()
//   setMute(muted)                            fetchChannelSummary(channel)
//   listOnline() -> [name|{name}]             listInVc() -> [name|{name}]
//   roleInfo(role) -> string|{memberCount,mentionable,color}
//   sendInChannel({channel,channelId,text})   getSlowmode() -> seconds
//   assignRole({roleId, userId})              isBlacklisted(channelId)
//   audit(record)
// env data: { channelId, guildId, authorId, authorName, members,
//             roles, channels, pingLimiter, referencedMessageId,
//             memberRoleIds (array|Set of the author's role ids),
//             botHighestRolePosition, roleLimiter? }
// role entries: { id, name, permissions (flag-name array or bitfield
//   string/number), position, managed } — permissions, position and
//   botHighestRolePosition are required for a roleRequest assign;
//   missing/unverifiable values refuse (fail closed). roleLimiter
//   defaults to a shared in-module limiter, 3/hour per user.
// Returns { ok, reply, reason? } — reply is a dry in-character line
// (null only when there is nothing worth saying).
// ------------------------------------------------------------------

const sanitizeMentions = (s) => String(s ?? '')
  .replace(/@(everyone|here)\b/gi, '@\u200b$1')
  .replace(/<@&[\w-]+>/g, '@role');

const displayName = (x) => (typeof x === 'string' ? x : x?.name ?? x?.username ?? 'someone');

function formatList(items, empty, label) {
  const names = (items ?? []).map(displayName).filter(Boolean);
  if (!names.length) return empty;
  const shown = names.slice(0, 15).join(', ');
  const extra = names.length > 15 ? ` +${names.length - 15} more` : '';
  return `${label}: ${shown}${extra}`;
}

export async function executeDiscordAction(action, env = {}) {
  const done = async (ok, reply, reason, extra = {}) => {
    const result = reason ? { ok, reply, reason } : { ok, reply };
    try {
      await env.audit?.({
        type: action?.type ?? action?.action ?? null,
        ...action, ...extra, ok, reason: reason ?? null
      });
    } catch { /* audit must never break the action */ }
    return result;
  };
  // Actions carry `action`; roleRequest also carries `type`, and a
  // type-only action object is accepted for it.
  const actionType = action?.action ?? action?.type;
  if (!actionType) return done(false, null, 'no_action');
  if (actionType === 'refused') {
    return done(false, action.reply ?? EVERYONE_REFUSAL, action.reason ?? 'refused');
  }
  if (env.isBlacklisted?.(env.channelId)) {
    return done(false, 'nah, not in this channel', 'blacklisted');
  }
  const unsupported = () => done(false, 'cant do that from here', 'unsupported');

  try {
    switch (actionType) {
      case 'pingRole':
        // Legacy/direct actions included: roles are never pinged.
        return done(false, ROLE_REFUSAL, 'rolePing');
      case 'pingMe':
      case 'pingUser': {
        let targetId = action.targetId ?? null;
        let label = action.name ?? null;
        if (actionType === 'pingMe') {
          targetId = env.authorId ?? null;
          label = env.authorName ?? 'you';
          if (!targetId) return done(false, 'ping who. i dont even know who you are', 'no_target');
        } else if (!targetId) {
          if (!action.name) {
            return done(false, 'ping who exactly', 'no_target');
          }
          const resolved = resolveMember(action.name, env.members ?? []);
          if (resolved.status === 'ambiguous') {
            const names = resolved.candidates.map(displayName).join(' or ');
            return done(false, `which one, ${names}?`, 'ambiguous');
          }
          if (resolved.status !== 'found') {
            return done(false, `cant find anyone called ${action.name}`, 'not_found');
          }
          targetId = resolved.match.id;
          label = displayName(resolved.match);
        }
        if (!env.send) return unsupported();
        if (env.pingLimiter) {
          const verdict = env.pingLimiter.tryAcquire({
            targetId, requesterId: env.authorId ?? null
          });
          if (!verdict.allowed) {
            const secs = Math.max(1, Math.ceil(verdict.retryAfterMs / 1000));
            return done(false,
              verdict.reason === 'target'
                ? `i just pinged them, chill ${secs}s`
                : `youre ping-happy. wait ${secs}s`,
              'cooldown');
          }
        }
        const mention = `<@${targetId}>`;
        const content = action.message
          ? `${mention} ${sanitizeMentions(action.message)}`
          : mention;
        await env.send({
          content,
          mentions: [targetId],
          roleMentions: []
        });
        return done(true, actionType === 'pingMe' ? 'there. happy?' : 'done');
      }

      case 'react': {
        if (!action.emoji) {
          return done(false, `react with what, "${action.emojiWord ?? '?'}" isnt an emoji`, 'bad_emoji');
        }
        if (!env.react) return unsupported();
        await env.react({
          emoji: action.emoji,
          targetRef: action.targetRef ?? 'that',
          messageId: env.referencedMessageId ?? null
        });
        return done(true, 'done');
      }

      case 'replyTo': {
        const text = sanitizeMentions(action.text ?? '');
        if (env.replyTo) {
          await env.replyTo({
            ref: action.ref, text: text || null,
            messageId: env.referencedMessageId ?? null
          });
        } else if (env.send && text) {
          await env.send({
            content: text, mentions: [], roleMentions: [],
            replyTo: env.referencedMessageId ?? action.ref
          });
        } else return unsupported();
        return done(true, 'done');
      }

      case 'editOwn': {
        if (!env.editOwn) return unsupported();
        await env.editOwn({ text: sanitizeMentions(action.text) });
        return done(true, 'fixed');
      }

      case 'deleteOwn': {
        if (!env.deleteOwn) return unsupported();
        await env.deleteOwn({ targetRef: action.targetRef ?? 'that' });
        return done(true, 'gone');
      }

      case 'pinThat': {
        if (!env.pin) return unsupported();
        await env.pin({
          targetRef: action.targetRef ?? 'that',
          messageId: env.referencedMessageId ?? null
        });
        return done(true, 'pinned');
      }

      case 'unpinThat': {
        if (!env.unpin) return unsupported();
        await env.unpin({
          targetRef: action.targetRef ?? 'that',
          messageId: env.referencedMessageId ?? null
        });
        return done(true, 'unpinned');
      }

      case 'joinVc': {
        if (!env.joinVc) return unsupported();
        await env.joinVc();
        return done(true, 'im in');
      }

      case 'leaveVc': {
        if (!env.leaveVc) return unsupported();
        await env.leaveVc();
        return done(true, 'fine, im out');
      }

      case 'muteSelf': {
        if (!env.setMute) return unsupported();
        await env.setMute(true);
        return done(true, 'muted. happy?');
      }

      case 'unmuteSelf': {
        if (!env.setMute) return unsupported();
        await env.setMute(false);
        return done(true, 'back');
      }

      case 'checkChannel': {
        const resolved = resolveChannel(action.name, env.channels ?? []);
        if (resolved.status === 'ambiguous') {
          const names = resolved.candidates.map((c) => `#${displayName(c)}`).join(' or ');
          return done(false, `which one, ${names}?`, 'ambiguous');
        }
        if (resolved.status !== 'found' && (env.channels ?? []).length) {
          return done(false, `theres no #${action.name}`, 'not_found');
        }
        if (!env.fetchChannelSummary) return unsupported();
        const channel = resolved.match ?? { name: action.name };
        const summary = await env.fetchChannelSummary(channel);
        const text = typeof summary === 'string' ? summary : summary?.summary;
        return done(true, text || `#${channel.name} is dead rn, nothing happening`);
      }

      case 'whosOnline': {
        if (!env.listOnline) return unsupported();
        return done(true, formatList(await env.listOnline(),
          'nobody. dead in here', 'online'));
      }

      case 'whosInVc': {
        if (!env.listInVc) return unsupported();
        return done(true, formatList(await env.listInVc(),
          'nobody in vc', 'in vc'));
      }

      case 'roleInfo': {
        const resolved = resolveRole(action.name, env.roles ?? []);
        if (resolved.status === 'ambiguous') {
          const names = resolved.candidates.map(displayName).join(' or ');
          return done(false, `which one, ${names}?`, 'ambiguous');
        }
        if (resolved.status !== 'found' && (env.roles ?? []).length) {
          return done(false, `theres no ${action.name} role`, 'not_found');
        }
        const role = resolved.match ?? { name: action.name };
        if (env.roleInfo) {
          const info = await env.roleInfo(role);
          if (typeof info === 'string' && info) return done(true, info);
          if (info && typeof info === 'object') {
            const bits = [];
            if (info.memberCount != null) bits.push(`${info.memberCount} people have it`);
            if (info.mentionable != null) bits.push(info.mentionable ? 'its mentionable' : 'not mentionable');
            if (info.color) bits.push(`color ${info.color}`);
            if (bits.length) return done(true, `${role.name} role: ${bits.join(', ')}`);
          }
        }
        if (role.memberCount != null) {
          return done(true, `${role.name} role: ${role.memberCount} people have it`);
        }
        return unsupported();
      }

      case 'sendInChannel': {
        const resolved = resolveChannel(action.channelName, env.channels ?? []);
        if (resolved.status === 'ambiguous') {
          const names = resolved.candidates.map((c) => `#${displayName(c)}`).join(' or ');
          return done(false, `which one, ${names}?`, 'ambiguous');
        }
        if (resolved.status !== 'found' && (env.channels ?? []).length) {
          return done(false, `theres no #${action.channelName}`, 'not_found');
        }
        const channel = resolved.match ?? { name: action.channelName };
        if (channel.id && env.isBlacklisted?.(channel.id)) {
          return done(false, 'nah, not in that channel', 'blacklisted');
        }
        if (!env.sendInChannel) return unsupported();
        await env.sendInChannel({
          channel, channelId: channel.id ?? null,
          text: sanitizeMentions(action.text)
        });
        return done(true, `sent in #${channel.name}`);
      }

      case 'slowmodeInfo': {
        if (!env.getSlowmode) return unsupported();
        const secs = await env.getSlowmode();
        if (!secs) return done(true, 'slowmodes off in here');
        return done(true, `slowmode is ${secs}s in here`);
      }

      case 'roleRequest': {
        // Self-service only, fail closed at every step. The order
        // matters: clarify/refuse before touching the rate limiter,
        // so refused or unknown requests never burn a user's quota,
        // and assignRole is reached only after every check passes.
        const query = String(action.roleQuery ?? action.name ?? '').trim();
        const userId = env.authorId ?? null;
        if (action.target != null && action.target !== 'self') {
          return done(false, 'nah, i only put people on roles they asked for themselves', 'not_self');
        }
        if (!userId) {
          return done(false, 'give it to who, i dont know who you are', 'no_target');
        }
        if (!query) {
          return done(false, 'which role. you didnt name one', 'no_target');
        }
        if (/^(everyone|here)$/i.test(norm(query))) {
          return done(false, 'nah thats not a role i hand out. ask staff', 'privileged_role');
        }
        const resolved = resolveRole(query, env.roles ?? []);
        if (resolved.status === 'ambiguous') {
          const names = resolved.candidates.map(displayName).join(' or ');
          return done(false, `which one, ${names}?`, 'ambiguous',
            { roleQuery: query, userId });
        }
        if (resolved.status !== 'found') {
          return done(false,
            `${query.toLowerCase()} is a role or what? i dont see it`,
            'not_found', { roleQuery: query, userId });
        }
        const role = resolved.match;
        const auditExtra = {
          roleQuery: query, roleId: role.id ?? null,
          roleName: role.name ?? null, userId
        };
        const memberRoleIds = new Set(
          [...(env.memberRoleIds ?? [])].map(String));
        if (role.id != null && memberRoleIds.has(String(role.id))) {
          return done(false, `you already got ${role.name}`, 'already_has', auditExtra);
        }
        if (role.id == null
          || (env.guildId != null && String(role.id) === String(env.guildId))
          || norm(role.name) === 'everyone') {
          return done(false, 'nah thats not a role i hand out. ask staff',
            'privileged_role', auditExtra);
        }
        if (role.managed) {
          return done(false,
            `nah ${role.name} is a bot/integration role, i cant hand that out. ask staff`,
            'managed_role', auditExtra);
        }
        const verdict = rolePermissionVerdict(role);
        if (verdict.status === 'elevated') {
          return done(false,
            `nah ${role.name} has actual perms attached, im not handing that out. ask staff if you need it`,
            'privileged_role',
            { ...auditExtra, elevatedPermissions: verdict.elevated });
        }
        const position = Number(role.position);
        const botHighest = Number(env.botHighestRolePosition);
        if (verdict.status !== 'safe'
          || role.position == null || !Number.isFinite(position)
          || env.botHighestRolePosition == null || !Number.isFinite(botHighest)) {
          return done(false,
            `nah i cant verify ${role.name} is safe to hand out, ask staff`,
            'unverified_role', auditExtra);
        }
        if (position >= botHighest) {
          return done(false,
            `nah ${role.name} sits above me, i cant touch it. ask staff`,
            'hierarchy', auditExtra);
        }
        if (!env.assignRole) {
          return done(false, 'i see it but i cant assign roles from here',
            'unsupported', auditExtra);
        }
        let slot;
        try {
          slot = await acquireRoleSlot(env, userId);
        } catch {
          return done(false, 'nah, role assigning is acting up rn. ask staff',
            'rate_limiter_error', auditExtra);
        }
        if (!slot.allowed) {
          const mins = Math.max(1, Math.ceil((slot.retryAfterMs || 0) / 60_000));
          const wait = mins >= 60
            ? `${Math.ceil(mins / 60)}h` : `${mins}m`;
          return done(false,
            `chill, thats enough role swapping for now. try again in ${wait}`,
            'rate_limited', auditExtra);
        }
        try {
          await env.assignRole({ roleId: role.id, userId });
        } catch (err) {
          return done(false,
            `tried to put you on ${role.name} and discord said no. not gonna pretend it worked`,
            'assign_failed',
            { ...auditExtra, error: String(err?.message ?? err) });
        }
        return done(true, `bet, youre on ${role.name}`, null, auditExtra);
      }

      default:
        return done(false, null, 'unknown_action');
    }
  } catch (err) {
    const noPerms = err?.code === 50013 || err?.code === 50001
      || /permission|missing access|forbidden/i.test(String(err?.message ?? err));
    return done(false,
      noPerms ? 'cant, i dont have perms for that' : 'tried. it broke, not on me tho',
      noPerms ? 'no_perms' : 'error');
  }
}
