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
    avatarUrl: cleanDiscordCdnUrl(avatarUrl),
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


// --- feed media -----------------------------------------------------
// Attachments, stickers, embeds, and Tenor/Giphy link unfurls for
// the dashboard feeds. Every URL that can reach an <img>/<video>
// src or a media link must be https on this exact host allowlist
// (CSP in dashboard.js mirrors it); anything else is dropped to
// null at shaping time and again in the dashboard sanitizer.

export const MEDIA_HOSTS = Object.freeze([
  'cdn.discordapp.com', 'media.discordapp.net',
  'media.tenor.com', 'tenor.com',
  'i.giphy.com', 'media.giphy.com', 'giphy.com'
]);
const MEDIA_HOST_SET = new Set(MEDIA_HOSTS);
const DISCORD_CDN_HOSTS = new Set(
  ['cdn.discordapp.com', 'media.discordapp.net']);
const UNFURL_HOSTS = new Set([
  'tenor.com', 'www.tenor.com', 'media.tenor.com',
  'giphy.com', 'www.giphy.com', 'i.giphy.com', 'media.giphy.com'
]);

export function cleanMediaUrl(value, hosts = MEDIA_HOST_SET) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !hosts.has(url.hostname)
      || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}
export const cleanDiscordCdnUrl = (value) =>
  cleanMediaUrl(value, DISCORD_CDN_HOSTS);

const cleanDim = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 && n <= 20_000 ? n : null;
};
const cleanSize = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= 500_000_000 ? n : null;
};
const cleanText = (v, max) => (typeof v === 'string' && v.trim()
  ? v.trim().slice(0, max) : null);

// discord.js Collections, Maps, and plain arrays all shape the same.
const collectionValues = (v) => {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  if (typeof v.values === 'function') {
    try { return [...v.values()]; } catch { return []; }
  }
  return [];
};

const IMAGE_EXTS = new Set(
  ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'ogg', 'wav', 'm4a', 'flac', 'opus']);
const extOf = (value) => {
  const clean = String(value ?? '').split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  return dot > 0 ? clean.slice(dot + 1).toLowerCase() : '';
};

// image (GIFs included — they animate in an <img>), video, audio,
// or a plain downloadable file. Content type wins; extension is
// the fallback when Discord omits it.
export function mediaKindFor({ contentType, name, url } = {}) {
  const type = String(contentType ?? '').toLowerCase();
  if (type.startsWith('image/') && type !== 'image/svg+xml') {
    return 'image';
  }
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  const ext = extOf(name) || extOf(url);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return 'file';
}

export function shapeAttachment(a) {
  if (!a || typeof a !== 'object') return null;
  const name = cleanText(a.name, 120) ?? 'attachment';
  const url = cleanMediaUrl(a.url) ?? cleanMediaUrl(a.proxyURL)
    ?? cleanMediaUrl(a.proxyUrl);
  const contentType = cleanText(a.contentType, 60);
  return {
    id: a.id != null ? String(a.id) : null,
    name,
    description: cleanText(a.description, 300),
    contentType,
    size: cleanSize(a.size),
    width: cleanDim(a.width),
    height: cleanDim(a.height),
    url,
    proxyUrl: cleanMediaUrl(a.proxyURL ?? a.proxyUrl),
    spoiler: Boolean(a.spoiler) || name.startsWith('SPOILER_'),
    kind: mediaKindFor({ contentType, name, url })
  };
}

const STICKER_FORMATS = { 1: 'png', 2: 'apng', 3: 'lottie', 4: 'gif' };

export function shapeSticker(sticker) {
  if (!sticker || typeof sticker !== 'object') return null;
  const id = sticker.id != null && /^\d{5,25}$/.test(String(sticker.id))
    ? String(sticker.id) : null;
  const format = typeof sticker.format === 'string'
    ? sticker.format.toLowerCase().slice(0, 10)
    : STICKER_FORMATS[sticker.format] ?? null;
  // discord.js exposes .url; otherwise the CDN path is derivable
  // from the id (GIF stickers keep animating, APNG rides .png).
  const derived = id
    ? `https://cdn.discordapp.com/stickers/${id}.${
      format === 'gif' ? 'gif' : format === 'lottie' ? 'json' : 'png'}`
    : null;
  return {
    id,
    name: cleanText(sticker.name, 60) ?? 'sticker',
    format,
    url: cleanMediaUrl(sticker.url) ?? cleanMediaUrl(derived)
  };
}

const shapeEmbedMedia = (m) => {
  if (!m || typeof m !== 'object') return null;
  const url = cleanMediaUrl(m.url) ?? cleanMediaUrl(m.proxyURL)
    ?? cleanMediaUrl(m.proxyUrl);
  if (!url) return null;
  return { url, width: cleanDim(m.width), height: cleanDim(m.height) };
};

const cleanEmbedColor = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)
    && v >= 0 && v <= 0xffffff) {
    return `#${Math.floor(v).toString(16).padStart(6, '0')}`;
  }
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim())
    ? v.trim().toLowerCase() : null;
};

export function shapeEmbed(embed) {
  if (!embed || typeof embed !== 'object') return null;
  const author = embed.author && typeof embed.author === 'object'
    ? {
      name: cleanText(embed.author.name, 120),
      url: cleanMediaUrl(embed.author.url),
      iconUrl: cleanMediaUrl(embed.author.iconURL
        ?? embed.author.iconUrl ?? embed.author.proxyIconURL)
    } : null;
  const footer = embed.footer && typeof embed.footer === 'object'
    ? {
      text: cleanText(embed.footer.text, 200),
      iconUrl: cleanMediaUrl(embed.footer.iconURL
        ?? embed.footer.iconUrl ?? embed.footer.proxyIconURL)
    } : null;
  const shaped = {
    type: cleanText(embed.type, 20),
    title: cleanText(embed.title, 256),
    description: cleanText(embed.description, 1000),
    url: cleanMediaUrl(embed.url),
    color: cleanEmbedColor(embed.color),
    provider: cleanText(embed.provider?.name ?? embed.provider, 80),
    author: author?.name || author?.iconUrl ? author : null,
    footer: footer?.text || footer?.iconUrl ? footer : null,
    image: shapeEmbedMedia(embed.image
      ?? (embed.imageUrl ? { url: embed.imageUrl } : null)),
    thumbnail: shapeEmbedMedia(embed.thumbnail
      ?? (embed.thumbnailUrl ? { url: embed.thumbnailUrl } : null)),
    video: shapeEmbedMedia(embed.video
      ?? (embed.videoUrl ? { url: embed.videoUrl } : null)),
    fields: (Array.isArray(embed.fields) ? embed.fields : [])
      .slice(0, 10)
      .map((f) => ({
        name: cleanText(f?.name, 100),
        value: cleanText(f?.value, 500),
        inline: f?.inline === true
      }))
      .filter((f) => f.name || f.value)
  };
  const hasContent = shaped.title || shaped.description
    || shaped.image || shaped.thumbnail || shaped.video
    || shaped.author || shaped.footer || shaped.fields.length;
  return hasContent ? shaped : null;
}

// Tenor/Giphy links in message text -> media rows. Direct media
// hosts render inline; a giphy.com page link derives its direct
// GIF; a tenor.com page link cannot be derived, so it stays a
// link row (Discord's own gifv embed, when present, carries the
// playable media and the duplicate link row is dropped by the
// caller). www. page hosts normalize onto the allowlisted host.
export function extractMediaLinks(content) {
  const out = [];
  const seen = new Set();
  const text = String(content ?? '');
  for (const match of text.matchAll(/https:\/\/[^\s<>()[\]{}"'`|]+/g)) {
    if (out.length >= 5) break;
    // <url> is Discord's suppress-embed syntax: honor it.
    if (text[match.index - 1] === '<'
      && text[match.index + match[0].length] === '>') continue;
    const raw = match[0].replace(/[.,!?;:'"]+$/, '');
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (!UNFURL_HOSTS.has(url.hostname) || url.username) continue;
    const source = url.hostname.endsWith('tenor.com')
      ? 'tenor' : 'giphy';
    const direct = ['media.tenor.com', 'i.giphy.com', 'media.giphy.com']
      .includes(url.hostname);
    const ext = extOf(url.pathname);
    let row = null;
    if (direct || IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext)) {
      row = {
        url: cleanMediaUrl(url.href),
        pageUrl: null,
        kind: VIDEO_EXTS.has(ext) ? 'video' : 'image',
        source
      };
    } else if (source === 'giphy') {
      const segments = url.pathname.split('/').filter(Boolean);
      const last = segments[segments.length - 1] ?? '';
      const token = last.includes('-')
        ? last.slice(last.lastIndexOf('-') + 1) : last;
      const idLike = /^[A-Za-z0-9]{8,32}$/.test(token)
        && (/[0-9]/.test(token) || /[A-Z]/.test(token));
      const page = cleanMediaUrl(
        `https://giphy.com${url.pathname}`);
      row = idLike
        ? {
          url: `https://i.giphy.com/media/${token}/giphy.gif`,
          pageUrl: page, kind: 'image', source
        }
        : { url: page, pageUrl: page, kind: 'link', source };
    } else {
      const page = cleanMediaUrl(
        `https://tenor.com${url.pathname}`);
      row = { url: page, pageUrl: page, kind: 'link', source };
    }
    if (!row?.url || seen.has(row.url)) continue;
    seen.add(row.url);
    out.push(row);
  }
  return out;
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
  const attachments = collectionValues(msg.attachments)
    .slice(0, 10).map(shapeAttachment).filter(Boolean);
  const stickers = collectionValues(msg.stickers)
    .slice(0, 3).map(shapeSticker).filter(Boolean);
  const embeds = (Array.isArray(msg.embeds) ? msg.embeds : [])
    .slice(0, 10).map(shapeEmbed).filter(Boolean);
  const content = String(msg.content ?? '').slice(0, TAKEOVER_MAX_CHARS);
  // Unfurl rows that Discord already embedded (tenor gifv embeds
  // carry the playable file) or that duplicate an attachment
  // would render twice — drop them, keep the richer copy.
  const covered = new Set();
  for (const e of embeds) {
    for (const u of [e.url, e.image?.url, e.thumbnail?.url,
      e.video?.url]) if (u) covered.add(u);
  }
  for (const a of attachments) if (a.url) covered.add(a.url);
  const media = extractMediaLinks(content)
    .filter((m) => !covered.has(m.url)
      && !(m.pageUrl && covered.has(m.pageUrl)));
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
    avatarUrl: cleanDiscordCdnUrl(avatarUrl),
    bot: Boolean(author.bot),
    own: Boolean(botDiscordId && author.id != null
      && String(author.id) === String(botDiscordId)),
    content,
    at: created ? new Date(created).toISOString() : null,
    replyToId: msg.reference?.messageId != null
      ? String(msg.reference.messageId) : null,
    edited: Boolean(msg.editedTimestamp ?? msg.editedAt),
    attachments,
    stickers,
    embeds,
    media,
    reactions
  };
}
