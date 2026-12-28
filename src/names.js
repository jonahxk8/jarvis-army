// Bot naming — pure helpers + nickname application against a
// discord.js-shaped client (mockable in tests, no discord.js import).
//
// A rename sets three things on the bot record:
//   displayName — the human name people see ("Big Jarvis Prime"),
//                 applied as the bot's guild nickname in every
//                 server it's in. Nickname, not global username:
//                 Discord rate-limits bot username changes to a
//                 couple per hour and they're global, while a
//                 nickname is instant and per-server.
//   label       — unique internal slug derived from the name
//                 ("big-jarvis-prime"); commands/wake use it.
//   aliases     — previous labels, so old commands/wake still work.

import { uniqueLabel } from './util.js';
import { botIdentity } from './interact.js';

export const MAX_NICKNAME = 32; // Discord's nickname limit

const MENTION_RE = /^<@!?(\d+)>$/;

// Validate a requested display name. Returns { ok, name } or
// { ok: false, error } with a reply-ready reason.
export function sanitizeDisplayName(raw) {
  const input = String(raw ?? '');
  if (/[\r\n]/.test(input)) return { ok: false, error: 'names are one line — no newlines.' };
  // Control chars / zero-width tricks have no place in a nickname.
  if (/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]/.test(input)) {
    return { ok: false, error: 'that name has invisible/control characters in it.' };
  }
  const name = input.replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, error: 'give me an actual name.' };
  if (name.length > MAX_NICKNAME) {
    return { ok: false, error: `too long — Discord nicknames cap at ${MAX_NICKNAME} characters (that was ${name.length}).` };
  }
  if (/@(?:everyone|here)\b/i.test(name)) {
    return { ok: false, error: 'no @everyone/@here in a name — that would ping the server.' };
  }
  if (/<@[!&]?\d+>|<#\d+>/.test(name)) {
    return { ok: false, error: 'no mentions in a name.' };
  }
  if (!/[\p{L}\p{N}]/u.test(name)) {
    return { ok: false, error: 'name needs at least one letter or number so people can say it.' };
  }
  return { ok: true, name };
}

// "Big Jarvis Prime!" -> "big-jarvis-prime"; "José 🔥" -> "jose".
export function slugForName(name) {
  const slug = String(name ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NICKNAME)
    .replace(/-+$/, '');
  return slug || 'bot';
}

// "!rename <old|@bot> <new name...>" / "!rename <old> reset".
// rest = tokens after the command name. A multi-word target display
// name can't be typed unambiguously, so target is one token: a
// label/alias or an @mention of the bot.
export function parseRenameArgs(rest = []) {
  const tokens = [...rest].filter((t) => t !== undefined && t !== null && String(t) !== '');
  if (!tokens.length) return { ok: false, error: 'usage' };
  const target = String(tokens[0]);
  const nameRaw = tokens.slice(1).join(' ').trim();
  if (!nameRaw) return { ok: false, error: 'usage', target };
  if (/^reset$/i.test(nameRaw)) return { ok: true, target, reset: true, nameRaw: null };
  return { ok: true, target, reset: false, nameRaw };
}

// Find a bot record by @mention id, label, old label (alias), real
// Discord username, global display name, guild nickname, display
// name, or any explicit wake name — so "!rename xo ..." works when
// xo is the bot's actual Discord name, not just its label. Exact
// label wins over every other collision. Records may be pool entries
// with a nested `rec`. With opts.guildId, nicknamesByGuild only
// resolves for that guild; without one (command targeting), any
// known nickname resolves.
export function resolveBot(records, target, { guildId = null } = {}) {
  const list = [...records];
  const t = String(target ?? '').trim();
  const mention = t.match(MENTION_RE);
  const identities = list.map((r) => botIdentity(r, { guildId }));
  if (mention) {
    const i = identities.findIndex((id) => id.discordId === mention[1]);
    return i >= 0 ? list[i] : null;
  }
  const lower = t.replace(/^@/, '').toLowerCase();
  if (!lower) return null;
  const by = (pick) => {
    const i = identities.findIndex((id) => pick(id));
    return i >= 0 ? list[i] : null;
  };
  const eq = (v) => v != null && String(v).toLowerCase() === lower;
  return by((id) => eq(id.label))
    ?? by((id) => id.aliases.some(eq))
    ?? by((id) => eq(id.username))
    ?? by((id) => eq(id.globalDisplayName))
    ?? by((id) => eq(id.nickname)
      || (guildId == null
        && Object.values(id.nicknamesByGuild).some(eq)))
    ?? by((id) => eq(id.displayName))
    ?? by((id) => id.wakeNames.includes(lower))
    ?? null;
}

// Plan a rename without mutating: validated display name, unique
// slug (collisions against other bots' labels AND aliases get -2,
// -3...), and the alias list with the old label kept. Returns
// { ok, displayName, label, aliases } or { ok: false, error }.
export function planRename(rec, records, nameRaw) {
  const checked = sanitizeDisplayName(nameRaw);
  if (!checked.ok) return checked;
  const others = [...records].filter((r) => r.id !== rec.id);
  const taken = others.flatMap((r) => [r.label, ...(r.aliases ?? [])]);
  const label = uniqueLabel(slugForName(checked.name), taken);
  const aliases = [...new Set([...(rec.aliases ?? []), rec.label]
    .map((a) => String(a).toLowerCase()))]
    .filter((a) => a && a !== label)
    .slice(-8); // remember the last few names, not forever
  return { ok: true, displayName: checked.name, label, aliases };
}

// Plan a reset: nickname cleared, displayName gone, label kept
// (commands/wake don't break), aliases kept.
export function planReset(rec) {
  return { ok: true, displayName: null, label: rec.label, aliases: rec.aliases ?? [] };
}

const friendlyNickError = (e) => {
  const msg = String(e?.message ?? e ?? 'unknown error');
  if (e?.code === 50013 || /missing permissions/i.test(msg)) {
    return 'missing permission (bot needs Change Nickname, or Manage Nicknames, in that server)';
  }
  if (e?.code === 50035 || /invalid form/i.test(msg)) return 'Discord rejected that nickname';
  if (/hierarchy|higher role/i.test(msg)) return 'role hierarchy blocks it (bot role is too low)';
  return msg.slice(0, 120);
};

// Can this member change its own nickname? Permission names are
// discord.js PermissionFlagsBits keys; has() accepts them as
// strings. If we can't tell, try anyway and let Discord answer.
function canNickname(me) {
  const perms = me?.permissions;
  if (!perms?.has) return true;
  try {
    return Boolean(perms.has('Administrator') || perms.has('ManageNicknames')
      || perms.has('ChangeNickname'));
  } catch { return true; }
}

// Apply (or clear, when displayName is null) the bot's nickname in
// every guild its client is in, command guild first. Skips guilds
// where the nickname is already correct so boot re-apply doesn't
// spam the API. Never throws. Returns one result per guild:
// { guildId, guildName, status: 'set'|'already'|'failed', error? }
export async function applyNickname(client, displayName, { guildId = null } = {}) {
  const cache = client?.guilds?.cache;
  const guilds = cache ? [...cache.values()] : [];
  guilds.sort((a, b) => (b.id === guildId) - (a.id === guildId));
  const wanted = displayName ?? null;
  const results = [];
  for (const guild of guilds) {
    const base = { guildId: guild.id, guildName: guild.name ?? guild.id };
    try {
      let me = guild.members?.me ?? null;
      if (!me && guild.members?.fetchMe) me = await guild.members.fetchMe();
      if (!me) {
        results.push({ ...base, status: 'failed', error: 'bot member not found in that server' });
        continue;
      }
      if ((me.nickname ?? null) === wanted) {
        results.push({ ...base, status: 'already' });
        continue;
      }
      if (!canNickname(me)) {
        results.push({
          ...base, status: 'failed',
          error: 'missing permission (bot needs Change Nickname, or Manage Nicknames, in that server)'
        });
        continue;
      }
      await me.setNickname(wanted, 'jarvis-army rename');
      results.push({ ...base, status: 'set' });
    } catch (e) {
      results.push({ ...base, status: 'failed', error: friendlyNickError(e) });
    }
  }
  return results;
}

// Boot path: re-apply a persisted display name (best-effort).
// displayName null = never renamed/reset — leave nicknames alone.
export async function reapplyNickname(client, rec) {
  if (!rec?.displayName) return [];
  return applyNickname(client, rec.displayName);
}

// One-line summary of applyNickname results for the owner reply.
// Returns null when there were no guilds to touch (bot offline).
export function summarizeNickResults(results, displayName) {
  if (!results.length) return null;
  const set = results.filter((r) => r.status === 'set').length;
  const already = results.filter((r) => r.status === 'already').length;
  const failed = results.filter((r) => r.status === 'failed');
  const verb = displayName ? `nickname set to "${displayName}"` : 'nickname cleared';
  const parts = [];
  if (set) parts.push(`${verb} in ${set} server${set === 1 ? '' : 's'}`);
  if (already) parts.push(`already correct in ${already}`);
  if (failed.length) {
    const why = [...new Set(failed.map((r) => r.error))].join('; ');
    parts.push(`nickname failed in ${failed.length} server${failed.length === 1 ? '' : 's'}: ${why}`);
  }
  return parts.join(' · ');
}

const escapeMd = (s) => String(s).replace(/([\\`*_~|])/g, '\\$1');

// !names listing: label, display name, online status, real Discord
// username / global display name / guild nickname (when known), and
// every wake name that triggers the bot — so "why didn't Xo answer"
// is answerable at a glance. opts.guildId scopes the nickname and
// wake list to that guild's nickname.
export function formatNames(records, liveIds = new Set(), { guildId = null } = {}) {
  const list = [...records];
  if (!list.length) return 'no bots in the pool.';
  const live = liveIds instanceof Set ? liveIds : new Set(liveIds ?? []);
  return list.map((r) => {
    const id = botIdentity(r, { guildId });
    const label = id.label ?? r.label ?? r.id ?? '?';
    const display = id.displayName
      ? `"${escapeMd(id.displayName)}"` : '(default name)';
    const parts = [
      `${label} — ${display} — ${live.has(r.id ?? r.rec?.id) ? 'online' : 'offline'}`
    ];
    if (id.username) parts.push(`discord: ${escapeMd(id.username)}`);
    if (id.globalDisplayName) parts.push(`global: ${escapeMd(id.globalDisplayName)}`);
    // Nickname: this guild's when known; without a guild context,
    // list known guild nicknames rather than hiding them.
    const nick = id.nickname
      ?? (guildId == null
        ? [...new Set(Object.values(id.nicknamesByGuild).filter(Boolean))]
          .join(', ') || null
        : null);
    if (nick) parts.push(`nick: ${escapeMd(nick)}`);
    if (id.aliases.length) {
      parts.push(`aka ${id.aliases.map(escapeMd).join(', ')}`);
    }
    if (id.wakeNames.length) {
      parts.push(`wakes: ${id.wakeNames.map(escapeMd).join(', ')}`);
    }
    return parts.join(' · ');
  }).join('\n');
}
