// Live chat buffer (dashboard Live Chat page): mother sees every
// guild message, so index.js records each one here (humans AND
// bots — army replies are part of the chat) and the dashboard
// polls the buffer. Bounded ring per channel, in memory only,
// never persisted. Blacklisted channels are excluded at record
// time in index.js (and purged if blacklisted later); the
// filter below also drops them defensively.
//
// Pure logic, no Discord imports: shaping reuses takeover's
// shapeFeedMessage, buffer/filter/activity are unit tested.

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
  const channels = new Map(); // channelId -> { meta, rows: Map }

  const pruneChannels = () => {
    if (channels.size <= maxChannels) return;
    const sorted = [...channels.entries()]
      .sort((a, b) => (a[1].meta.lastAtMs ?? 0) - (b[1].meta.lastAtMs ?? 0));
    for (const [id] of sorted.slice(0, channels.size - maxChannels)) {
      channels.delete(id);
    }
  };

  const buffer = {
    // Insert or replace (edits/reaction refreshes re-record the
    // same id). Returns true when the row was kept.
    record(row) {
      if (!row || row.id == null || !row.channelId) return false;
      const channelId = String(row.channelId);
      let entry = channels.get(channelId);
      if (!entry) {
        entry = { meta: { channelId }, rows: new Map() };
        channels.set(channelId, entry);
      }
      const clean = { ...row, id: String(row.id), channelId };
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
        guildId: clean.guildId ?? entry.meta.guildId ?? null,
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
        out.push(...entry.rows.values());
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
    has(channelId) {
      return channels.get(String(channelId))?.rows.size > 0;
    },
    removeMessage(channelId, messageId) {
      return channels.get(String(channelId))?.rows
        .delete(String(messageId)) ?? false;
    },
    // Channel blacklisted after messages were buffered: drop them.
    purgeChannel(channelId) {
      return channels.delete(String(channelId));
    },
    // Forget-me reaches the live buffer too.
    removeAuthor(authorId) {
      let removed = 0;
      for (const entry of channels.values()) {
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
    return [m.content, m.authorName, m.channelName, m.guildName]
      .some((v) => String(v ?? '').toLowerCase().includes(q));
  });
}
