// Live chat buffer (dashboard Live Chat page): mother sees every
// guild message, so index.js records each one here (humans AND
// bots — army replies are part of the chat) and the dashboard
// polls the buffer. Bounded ring per channel, in memory only,
// never persisted. Blacklisted channels are excluded at record
// time in index.js (and purged if blacklisted later); the
// filter below also drops them defensively.
//
// Pure logic, no Discord imports: shaping reuses takeover's
// shapeFeedMessage (attachments/stickers/embeds/media unfurls
// ride along in the row), buffer/filter/activity are unit tested.

import { shapeFeedMessage } from './takeover.js';

export const LIVE_PER_CHANNEL = 200;
export const LIVE_MAX_CHANNELS = 300;
export const LIVE_RECENT_MS = 5 * 60_000;

// Discord message -> live row: feed shape + where it happened.
export function shapeLiveMessage(msg, { blacklisted = false } = {}) {
  const base = shapeFeedMessage(msg);
  if (!base) return null;
  return {
    ...base,
    channelId: msg.channelId != null ? String(msg.channelId)
      : msg.channel?.id != null ? String(msg.channel.id) : null,
    channelName: msg.channel?.name
      ? String(msg.channel.name).slice(0, 100) : null,
    guildId: msg.guildId != null ? String(msg.guildId)
      : msg.guild?.id != null ? String(msg.guild.id) : null,
    guildName: msg.guild?.name
      ? String(msg.guild.name).slice(0, 100) : null,
    blacklisted: Boolean(blacklisted)
  };
}

const atMs = (row) => {
  const t = row?.at ? Date.parse(row.at) : NaN;
  return Number.isFinite(t) ? t : 0;
};

// Snowflakes grow with time; compare by length then lexically so
// ordering holds even when timestamps tie or are missing.
const compareRows = (a, b) => (atMs(a) - atMs(b))
  || (String(a.id).length - String(b.id).length)
  || String(a.id).localeCompare(String(b.id));

export function createLiveBuffer({
  perChannel = LIVE_PER_CHANNEL,
  maxChannels = LIVE_MAX_CHANNELS,
  now = () => Date.now()
} = {}) {
  // Keyed guild+channel: a channel id alone never mixes two
  // guilds' rows (defense in depth — snowflakes are unique, but
  // the buffer must not rely on that for isolation).
  const channels = new Map(); // `${guildId}:${channelId}` -> { meta, rows }
  const keyOf = (guildId, channelId) =>
    `${guildId != null ? String(guildId) : 'dm'}:${channelId}`;

  const pruneChannels = () => {
    // Fair-share per guild: evict the stalest channel of whichever
    // guild holds the most buffered channels, so one busy guild
    // cannot flush another guild's live view.
    while (channels.size > maxChannels) {
      const counts = new Map();
      for (const entry of channels.values()) {
        const g = entry.meta.guildId ?? 'dm';
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
      const biggest = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])[0][0];
      const victim = [...channels.entries()]
        .filter(([, e]) => (e.meta.guildId ?? 'dm') === biggest)
        .sort((a, b) => (a[1].meta.lastAtMs ?? 0)
          - (b[1].meta.lastAtMs ?? 0))[0];
      channels.delete(victim[0]);
    }
  };

  const buffer = {
    // Insert or replace (edits/reaction refreshes re-record the
    // same id). Returns true when the row was kept.
    record(row) {
      if (!row || row.id == null || !row.channelId) return false;
      const channelId = String(row.channelId);
      const guildId = row.guildId != null ? String(row.guildId) : null;
      const key = keyOf(guildId, channelId);
      let entry = channels.get(key);
      if (!entry) {
        entry = { meta: { channelId, guildId }, rows: new Map() };
        channels.set(key, entry);
      }
      const clean = { ...row, id: String(row.id), channelId, guildId };
      entry.rows.set(clean.id, clean);
      if (entry.rows.size > perChannel) {
        const sorted = [...entry.rows.values()].sort(compareRows);
        for (const old of sorted.slice(0, entry.rows.size - perChannel)) {
          entry.rows.delete(old.id);
        }
      }
      entry.meta = {
        channelId,
        channelName: clean.channelName ?? entry.meta.channelName ?? null,
        guildId: entry.meta.guildId ?? null,
        guildName: clean.guildName ?? entry.meta.guildName ?? null,
        blacklisted: Boolean(clean.blacklisted),
        lastAtMs: Math.max(entry.meta.lastAtMs ?? 0, atMs(clean) || now())
      };
      pruneChannels();
      return true;
    },
    seed(rows) {
      let kept = 0;
      for (const row of rows ?? []) if (buffer.record(row)) kept++;
      return kept;
    },
    // Ascending stream for one channel, one guild, or everything.
    list({ guildId = null, channelId = null, limit = 200 } = {}) {
      const cap = Math.min(500, Math.max(1, Math.floor(limit) || 200));
      const out = [];
      for (const entry of channels.values()) {
        if (channelId && entry.meta.channelId !== String(channelId)) {
          continue;
        }
        if (guildId && entry.meta.guildId !== String(guildId)) continue;
        for (const row of entry.rows.values()) {
          if (guildId && String(row.guildId ?? '') !== String(guildId)) {
            continue;
          }
          out.push(row);
        }
      }
      return out.sort(compareRows).slice(-cap);
    },
    // Per-channel activity for the channel list indicators.
    activity({ guildId = null } = {}) {
      const t = now();
      const out = [];
      for (const entry of channels.values()) {
        if (guildId && entry.meta.guildId !== String(guildId)) continue;
        const rows = [...entry.rows.values()];
        const last = rows.length
          ? rows.reduce((a, b) => (compareRows(a, b) >= 0 ? a : b))
          : null;
        out.push({
          channelId: entry.meta.channelId,
          channelName: entry.meta.channelName,
          guildId: entry.meta.guildId,
          guildName: entry.meta.guildName,
          blacklisted: Boolean(entry.meta.blacklisted),
          buffered: rows.length,
          recent: rows.filter((r) => t - atMs(r) < LIVE_RECENT_MS).length,
          lastAt: last?.at ?? null,
          lastAuthor: last?.authorName ?? null
        });
      }
      return out.sort((a, b) =>
        String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')));
    },
    has(channelId, guildId = null) {
      for (const entry of channels.values()) {
        if (entry.meta.channelId !== String(channelId)) continue;
        if (guildId != null
          && entry.meta.guildId !== String(guildId)) continue;
        if (entry.rows.size > 0) return true;
      }
      return false;
    },
    removeMessage(channelId, messageId, guildId = null) {
      let removed = false;
      for (const entry of channels.values()) {
        if (entry.meta.channelId !== String(channelId)) continue;
        if (guildId != null
          && entry.meta.guildId !== String(guildId)) continue;
        removed = entry.rows.delete(String(messageId)) || removed;
      }
      return removed;
    },
    // Channel blacklisted after messages were buffered: drop them.
    // Guild-scoped when guildId is given.
    purgeChannel(channelId, guildId = null) {
      let purged = false;
      for (const [key, entry] of [...channels.entries()]) {
        if (entry.meta.channelId !== String(channelId)) continue;
        if (guildId != null
          && entry.meta.guildId !== String(guildId)) continue;
        channels.delete(key);
        purged = true;
      }
      return purged;
    },
    // Forget-me reaches the live buffer too. Guild-scoped when
    // guildId is given; bare call (DM forget-me) wipes everywhere.
    removeAuthor(authorId, guildId = null) {
      let removed = 0;
      for (const entry of channels.values()) {
        if (guildId != null
          && entry.meta.guildId !== String(guildId)) continue;
        for (const [id, row] of entry.rows) {
          if (String(row.authorId) === String(authorId)) {
            entry.rows.delete(id);
            removed++;
          }
        }
      }
      return removed;
    },
    clear() {
      const n = channels.size;
      channels.clear();
      return n;
    },
    get size() { return channels.size; }
  };
  return buffer;
}

// Shared singleton: index.js records, dashboard action reads.
export const liveBuffer = createLiveBuffer();

// Client-mirrored filter (search runs over loaded messages in the
// browser; this is the tested reference implementation).
export function filterLiveMessages(messages, {
  guildId = null, channelId = null, search = '',
  includeBlacklisted = false
} = {}) {
  const q = String(search ?? '').trim().toLowerCase();
  return (messages ?? []).filter((m) => {
    if (!m) return false;
    if (!includeBlacklisted && m.blacklisted) return false;
    if (guildId && String(m.guildId) !== String(guildId)) return false;
    if (channelId && String(m.channelId) !== String(channelId)) {
      return false;
    }
    if (!q) return true;
    const mediaText = [
      ...(m.attachments ?? []).map((a) => a?.name),
      ...(m.stickers ?? []).map((st) => st?.name),
      ...(m.embeds ?? []).flatMap((e) => [e?.title, e?.description])
    ];
    return [m.content, m.authorName, m.channelName, m.guildName,
      ...mediaText]
      .some((v) => String(v ?? '').toLowerCase().includes(q));
  });
}
