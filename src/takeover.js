// Bot takeover (dashboard): the owner drives one bot in one
// channel by hand. While a takeover session is active for a
// bot+channel, that bot's AUTO replies there pause (chat.js gates
// line()/sendAsBot on isTakeoverPaused); other bots and other
// channels are unaffected. Sessions auto-expire after 30 minutes
// of inactivity (sending/typing/feed polls count as activity).
//
// This module is pure logic + an in-memory registry: no Discord
// imports, so pause/expiry/validation/mention rules are unit
// tested without clients. index.js owns the actual Discord calls
// (fetch feed, send as the bot's own client, react, delete) and
// the audit log entries.

export const TAKEOVER_TTL_MS = 30 * 60_000;
export const TAKEOVER_MAX_CHARS = 2000;
// Sends per bot+channel per minute from the dashboard. Generous
// for a human typing, useless for a runaway script.
export const TAKEOVER_SEND_LIMIT = 20;
export const TAKEOVER_SEND_WINDOW_MS = 60_000;
// People pings are stricter than sends: one message can mention
// several people, so count pings, not just messages.
export const TAKEOVER_PING_LIMIT = 10;
export const TAKEOVER_PING_WINDOW_MS = 60_000;
export const MENTION_SEARCH_LIMIT = 25;

// Kinds that still go out while taken over: the owner's own
// takeover sends and explicit owner/command traffic. Everything
// else (reply, banter, convo, chime, proactive, pack, welcome,
// game, repeat, ...) is auto behavior and pauses.
export const TAKEOVER_EXEMPT_KINDS = Object.freeze(
  ['takeover', 'owner', 'command', 'forget', 'group']);

const keyOf = (botId, channelId) => `${botId}:${channelId}`;

export function createTakeoverRegistry({
  ttlMs = TAKEOVER_TTL_MS,
  now = () => Date.now()
} = {}) {
  const sessions = new Map(); // key -> session

  const prune = () => {
    const t = now();
    for (const [key, s] of sessions) {
      if (s.expiresAt <= t) sessions.delete(key);
    }
  };

  return {
    // Start (or refresh) a takeover. Returns the session.
    start({ botId, channelId, guildId = null } = {}) {
      if (!botId || !channelId) return null;
      prune();
      const key = keyOf(botId, channelId);
      const existing = sessions.get(key);
      const t = now();
      const session = existing ?? {
        botId: String(botId),
        channelId: String(channelId),
        guildId: guildId ? String(guildId) : null,
        startedAt: t,
        sends: 0
      };
      if (guildId) session.guildId = String(guildId);
      session.lastActiveAt = t;
      session.expiresAt = t + ttlMs;
      sessions.set(key, session);
      return { ...session };
    },
    release(botId, channelId) {
      prune();
      return sessions.delete(keyOf(botId, channelId));
    },
    // Activity (send/typing/feed poll) pushes expiry out.
    // Returns false when there is no live session to touch.
    touch(botId, channelId) {
      prune();
      const session = sessions.get(keyOf(botId, channelId));
      if (!session) return false;
      const t = now();
      session.lastActiveAt = t;
      session.expiresAt = t + ttlMs;
      return true;
    },
    noteSend(botId, channelId) {
      prune();
      const session = sessions.get(keyOf(botId, channelId));
      if (!session) return false;
      session.sends++;
      const t = now();
      session.lastActiveAt = t;
      session.expiresAt = t + ttlMs;
      return true;
    },
    isActive(botId, channelId) {
      if (!botId || !channelId) return false;
      prune();
      return sessions.has(keyOf(botId, channelId));
    },
    get(botId, channelId) {
      prune();
      const session = sessions.get(keyOf(botId, channelId));
      return session ? { ...session } : null;
    },
    list() {
      prune();
      return [...sessions.values()]
        .sort((a, b) => a.startedAt - b.startedAt)
        .map((s) => ({ ...s }));
    },
    clear() {
      const n = sessions.size;
      sessions.clear();
      return n;
    }
  };
}

// Shared singleton: chat.js (pause gate) and index.js (dashboard
// actions) must see the same sessions.
export const takeovers = createTakeoverRegistry();

// Should this auto send be paused? Exempt kinds always pass.
export function isTakeoverPaused(registry, botId, channelId,
  kind = 'reply') {
  if (TAKEOVER_EXEMPT_KINDS.includes(kind)) return false;
  return registry.isActive(botId, channelId);
}

// --- send validation + mention safety ------------------------------
// People-only pings, same rule as the rest of the army: explicit
// <@user> mentions ping, role mentions and @everyone/@here are
// neutralized in the text itself (zero-width break / plain @role)
// AND excluded via allowedMentions at send time. Defense in depth:
// even a client that ignores allowedMentions cannot mass-ping.

export function sanitizeTakeoverMentions(text) {
  let neutralized = false;
  let content = String(text ?? '');
  content = content.replace(/<@&\d{5,25}>/g, () => {
    neutralized = true;
    return '@role';
  });
  content = content.replace(/@(everyone|here)\b/gi, (m, word) => {
    neutralized = true;
    return `@\u200b${word.toLowerCase()}`;
  });
  const userIds = [...new Set(
    [...content.matchAll(/<@!?(\d{5,25})>/g)].map((m) => m[1])
  )].slice(0, 20);
  return { content, userIds, neutralized };
}

// -> { ok:true, content, userIds, neutralized } | { ok:false, error }
// Rejects (never silently truncates) over-limit text so the owner
// knows exactly what will post.
export function validateTakeoverText(text) {
  if (typeof text !== 'string') {
    return { ok: false, error: 'message text is required' };
  }
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'message is empty' };
  if (trimmed.length > TAKEOVER_MAX_CHARS) {
    return {
      ok: false,
      error: `message is ${trimmed.length} chars, limit is ${TAKEOVER_MAX_CHARS}`
    };
  }
  const { content, userIds, neutralized } =
    sanitizeTakeoverMentions(trimmed);
  return { ok: true, content, userIds, neutralized };
}

// Sliding-window limiter keyed by bot+channel. allowN consumes
// several slots atomically (a message pinging 4 people counts 4).
export function createSendRateLimiter({
  limit = TAKEOVER_SEND_LIMIT,
  windowMs = TAKEOVER_SEND_WINDOW_MS,
  now = () => Date.now()
} = {}) {
  const hits = new Map(); // key -> [timestamps]
  const recentFor = (key, t) =>
    (hits.get(key) ?? []).filter((x) => t - x < windowMs);
  return {
    allow(key) { return this.allowN(key, 1); },
    allowN(key, n = 1) {
      const count = Math.max(0, Math.floor(Number(n)) || 0);
      if (!count) return true;
      const t = now();
      const recent = recentFor(key, t);
      if (recent.length + count > limit) {
        hits.set(key, recent);
        return false;
      }
      for (let i = 0; i < count; i++) recent.push(t);
      hits.set(key, recent);
      return true;
    },
    retryAfterMs(key) {
      const t = now();
      const recent = recentFor(key, t);
      if (recent.length < limit) return 0;
      return Math.max(0, windowMs - (t - recent[0]));
    }
  };
}

// --- compose @ / # autocomplete --------------------------------------
// The compose box shows a readable token (@Display Name / #channel);
// picker selections are remembered as { kind, id, token, guildId }
// and serialized to real Discord mentions only at send time. Text
// the owner typed by hand without picking never becomes a ping.

const cleanMentionName = (value, fallback = 'someone') => {
  const clean = String(value ?? '')
    .replace(/[<>\n\r]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return clean || fallback;
};

// Discord member (or plain fake) -> dashboard-safe picker row.
// Names/avatar only; never roles, permissions, or join data.
export function shapeMentionMember(member) {
  if (!member) return null;
  const user = member.user ?? member;
  const id = member.id ?? user.id;
  if (!/^\d{5,25}$/.test(String(id ?? ''))) return null;
  const nickname = member.nickname ?? null;
  const displayName = cleanMentionName(
    member.displayName ?? nickname ?? user.globalName
    ?? user.username ?? member.name);
  const avatarUrl = typeof member.displayAvatarURL === 'function'
    ? member.displayAvatarURL({ size: 64 })
    : typeof user.displayAvatarURL === 'function'
      ? user.displayAvatarURL({ size: 64 })
      : (member.avatarUrl ?? user.avatarUrl ?? null);
  return {
    id: String(id),
    name: displayName,
    displayName,
    nickname: nickname ? cleanMentionName(nickname) : null,
    username: user.username
      ? cleanMentionName(user.username) : null,
    globalName: user.globalName
      ? cleanMentionName(user.globalName) : null,
    avatarUrl: typeof avatarUrl === 'string'
      && avatarUrl.startsWith('https://') ? avatarUrl : null,
    bot: Boolean(user.bot ?? member.bot)
  };
}

const mentionNames = (row) => [
  row.displayName, row.nickname, row.username, row.globalName, row.name
].filter(Boolean).map((v) => String(v).toLowerCase());

function mentionScore(names, query) {
  if (!query) return 0;
  let best = -1;
  for (const name of names) {
    if (name === query) best = Math.max(best, 100);
    else if (name.startsWith(query)) best = Math.max(best, 80);
    else if (name.split(/\s+/).some((w) => w.startsWith(query))) {
      best = Math.max(best, 65);
    } else if (name.includes(query)) best = Math.max(best, 40);
  }
  return best;
}

// Search picker members by display name / nickname / username /
// global name. Recent talkers rank first (empty query = recent
// talkers, then alphabetical); bots are excluded (people pings).
export function searchMentionMembers(members, {
  query = '', recentIds = [], limit = MENTION_SEARCH_LIMIT
} = {}) {
  const q = String(query ?? '').trim().replace(/^@/, '').toLowerCase();
  const recentRank = new Map(
    (recentIds ?? []).map((id, i) => [String(id), i]));
  const byId = new Map();
  for (const raw of members ?? []) {
    const row = shapeMentionMember(raw);
    if (!row || row.bot || byId.has(row.id)) continue;
    byId.set(row.id, row);
  }
  return [...byId.values()]
    .map((row) => ({
      row,
      score: mentionScore(mentionNames(row), q),
      recent: recentRank.has(row.id)
        ? recentRank.get(row.id) : Number.MAX_SAFE_INTEGER
    }))
    .filter(({ score }) => !q || score >= 0)
    .sort((a, b) => (b.score - a.score)
      || (a.recent - b.recent)
      || a.row.displayName.localeCompare(b.row.displayName))
    .slice(0, Math.min(50, Math.max(1, Math.floor(limit) || 25)))
    .map(({ row, recent }) => ({
      ...row,
      recent: recent !== Number.MAX_SAFE_INTEGER
    }));
}

export function shapeMentionChannel(channel) {
  if (!channel || !/^\d{5,25}$/.test(String(channel.id ?? ''))) {
    return null;
  }
  return {
    id: String(channel.id),
    name: cleanMentionName(channel.name, 'channel'),
    type: typeof channel.type === 'string' ? channel.type : 'text',
    parentName: channel.parentName ?? channel.parent?.name ?? null,
    guildId: channel.guildId != null ? String(channel.guildId)
      : channel.guild?.id != null ? String(channel.guild.id) : null,
    guildName: channel.guildName ?? channel.guild?.name ?? null,
    blacklisted: Boolean(channel.blacklisted)
  };
}

export function searchMentionChannels(channels, {
  query = '', limit = MENTION_SEARCH_LIMIT
} = {}) {
  const q = String(query ?? '').trim().replace(/^#/, '').toLowerCase();
  const byId = new Map();
  for (const raw of channels ?? []) {
    const row = shapeMentionChannel(raw);
    if (!row || byId.has(row.id)) continue;
    byId.set(row.id, row);
  }
  return [...byId.values()]
    .map((row) => ({
      row,
      score: mentionScore(
        [row.name.toLowerCase(),
          String(row.parentName ?? '').toLowerCase()], q)
    }))
    .filter(({ score }) => !q || score >= 0)
    .sort((a, b) => (b.score - a.score)
      || a.row.name.localeCompare(b.row.name))
    .slice(0, Math.min(50, Math.max(1, Math.floor(limit) || 25)))
    .map(({ row }) => row);
}

// Visible compose token for a picker row. Duplicate display names
// get the username appended so serialization stays unambiguous.
export function mentionTokenFor(row, { disambiguate = false } = {}) {
  if (!row) return '';
  if (row.kind === 'channel' || row.channel) {
    return `#${cleanMentionName(row.name, 'channel')}`;
  }
  const name = cleanMentionName(
    row.displayName ?? row.name ?? row.username);
  return disambiguate && row.username && row.username !== name
    ? `@${name} (${cleanMentionName(row.username)})`
    : `@${name}`;
}

// Detect an in-progress @member / #channel at the caret. The
// trigger must start the text or follow whitespace/opening
// punctuation (so emails and mid-word @ never open the picker).
export function findMentionTrigger(text, caret = null) {
  const value = String(text ?? '');
  const end = caret == null
    ? value.length
    : Math.min(value.length, Math.max(0, Math.floor(caret)));
  const before = value.slice(0, end);
  const match = before.match(/(^|[\s([{"'])([@#])([^\n@#<>]{0,40})$/);
  if (!match) return null;
  const query = match[3];
  // Channel names have no spaces; a space ends a # trigger. For @,
  // allow spaces (display names) but not a trailing sentence: two
  // spaces or sentence punctuation close the picker.
  if (match[2] === '#' && /\s/.test(query)) return null;
  if (/\s{2,}/.test(query) || /[.!?;:,]$/.test(query.trim())
    || /[.!?;:,]\s/.test(query)) {
    return null;
  }
  return {
    kind: match[2] === '@' ? 'user' : 'channel',
    trigger: match[2],
    query: query.trim(),
    start: end - match[2].length - query.length,
    end
  };
}

// Replace the trigger range with the visible token (+ trailing
// space when the next char is not already whitespace/punctuation).
export function insertMentionToken(text, trigger, token) {
  const value = String(text ?? '');
  if (!trigger || !token) return { text: value, caret: value.length };
  const head = value.slice(0, trigger.start);
  const tail = value.slice(trigger.end);
  const spacer = tail && !/^[\s.,!?;:]/.test(tail) ? ' ' : tail ? '' : ' ';
  const next = head + token + spacer + tail;
  return { text: next, caret: head.length + token.length + spacer.length };
}

// Serialize picker tokens to real mentions. Only exact tokens the
// picker inserted (still intact, word-bounded, same guild when
// known) become pings; edited/typed lookalikes stay plain text.
export function serializeComposeMentions(text, mentions = [], {
  guildId = null
} = {}) {
  let content = String(text ?? '');
  const userIds = [];
  const channelIds = [];
  const seen = new Set();
  const usable = (mentions ?? [])
    .filter((m) => m && m.token && /^\d{5,25}$/.test(String(m.id ?? ''))
      && (!guildId || !m.guildId || String(m.guildId) === String(guildId)))
    .sort((a, b) => String(b.token).length - String(a.token).length);
  for (const mention of usable) {
    const token = String(mention.token);
    const key = `${mention.kind}:${mention.id}:${token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const replacement = mention.kind === 'channel'
      ? `<#${mention.id}>` : `<@${mention.id}>`;
    let out = '';
    let at = 0;
    let replaced = false;
    for (;;) {
      const found = content.indexOf(token, at);
      if (found < 0) {
        out += content.slice(at);
        break;
      }
      const before = found ? content[found - 1] : '';
      const after = content[found + token.length] ?? '';
      const bounded = !/[\w@#]/.test(before)
        && !/[\w]/.test(after);
      out += content.slice(at, found);
      out += bounded ? replacement : token;
      if (bounded) replaced = true;
      at = found + token.length;
    }
    content = out;
    if (replaced) {
      const list = mention.kind === 'channel' ? channelIds : userIds;
      if (!list.includes(String(mention.id))) list.push(String(mention.id));
    }
  }
  return {
    content,
    userIds,
    channelIds,
    pingCount: userIds.length
  };
}

// --- feed shaping ---------------------------------------------------
// One Discord message (discord.js Message or a plain fake) ->
// dashboard-safe row. Content is the owner's own server chat,
// shown only behind dashboard auth; capped, never token-shaped
// redaction here (logging redacts separately).

export function shapeFeedMessage(msg, { botDiscordId = null } = {}) {
  if (!msg || msg.id == null) return null;
  const author = msg.author ?? {};
  const avatarUrl = typeof author.displayAvatarURL === 'function'
    ? author.displayAvatarURL({ size: 64 })
    : (author.avatarUrl ?? author.avatarURL ?? null);
  const reactions = [];
  const cache = msg.reactions?.cache;
  if (cache && typeof cache.values === 'function') {
    for (const r of cache.values()) {
      reactions.push({
        emoji: String(r.emoji?.name ?? r.emoji ?? '?').slice(0, 16),
        count: Number(r.count) || 0
      });
      if (reactions.length >= 10) break;
    }
  } else if (Array.isArray(msg.reactions)) {
    for (const r of msg.reactions.slice(0, 10)) {
      reactions.push({
        emoji: String(r.emoji ?? '?').slice(0, 16),
        count: Number(r.count) || 0
      });
    }
  }
  const attachments = [];
  const attCache = msg.attachments;
  const attList = attCache && typeof attCache.values === 'function'
    ? [...attCache.values()]
    : Array.isArray(attCache) ? attCache : [];
  for (const a of attList.slice(0, 5)) {
    attachments.push({
      name: String(a.name ?? 'attachment').slice(0, 80),
      contentType: typeof a.contentType === 'string'
        ? a.contentType.slice(0, 60) : null,
      url: typeof a.url === 'string' && a.url.startsWith('https://')
        ? a.url : null
    });
  }
  const created = msg.createdAt instanceof Date
    ? msg.createdAt.getTime()
    : Number(msg.createdTimestamp ?? msg.at) || null;
  return {
    id: String(msg.id),
    authorId: author.id != null ? String(author.id) : null,
    authorName: String(
      msg.member?.displayName ?? author.displayName
      ?? author.globalName ?? author.username ?? 'someone'
    ).slice(0, 80),
    avatarUrl: typeof avatarUrl === 'string'
      && avatarUrl.startsWith('https://') ? avatarUrl : null,
    bot: Boolean(author.bot),
    own: Boolean(botDiscordId && author.id != null
      && String(author.id) === String(botDiscordId)),
    content: String(msg.content ?? '').slice(0, TAKEOVER_MAX_CHARS),
    at: created ? new Date(created).toISOString() : null,
    replyToId: msg.reference?.messageId != null
      ? String(msg.reference.messageId) : null,
    edited: Boolean(msg.editedTimestamp ?? msg.editedAt),
    attachments,
    reactions
  };
}
