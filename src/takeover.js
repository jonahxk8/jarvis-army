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

// Sliding-window limiter keyed by bot+channel.
export function createSendRateLimiter({
  limit = TAKEOVER_SEND_LIMIT,
  windowMs = TAKEOVER_SEND_WINDOW_MS,
  now = () => Date.now()
} = {}) {
  const hits = new Map(); // key -> [timestamps]
  return {
    allow(key) {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      return true;
    },
    retryAfterMs(key) {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
      if (recent.length < limit) return 0;
      return Math.max(0, windowMs - (t - recent[0]));
    }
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
