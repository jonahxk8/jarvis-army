// Bring-your-own bots: a server owner/admin adds their OWN bot
// token in setup; that bot joins the army scoped to their
// server only. Pure logic here; commands.js owns the modal /
// slash surface, army.js enforces scope on join, chat.js guards
// sends. Tokens are never handled in this module beyond shape
// validation — storage is store.js (sealed with TOKENS_KEY).

export const MAX_OWN_BOTS_PER_GUILD = 5;

const cleanId = (v) => {
  const id = String(v ?? '').trim();
  return /^\d{5,25}$/.test(id) ? id : null;
};

export const isScopedBot = (rec) => Boolean(cleanId(rec?.scopeGuildId));

// A scoped (own) bot may only act in its home server: no other
// guilds, no DMs. Global pool bots act anywhere approved.
export function botAllowedInGuild(rec, guildId) {
  const scope = cleanId(rec?.scopeGuildId);
  if (!scope) return true;
  return Boolean(guildId) && String(guildId) === scope;
}

export const ownBotsForGuild = (bots, guildId) =>
  (bots ?? []).filter((b) => cleanId(b?.scopeGuildId)
    && String(b.scopeGuildId) === String(guildId));

// Global pool bots a server may add via invite links: unscoped
// bots with a known Discord id. Scoped bots of other servers
// are never offered.
export function invitableArmyBots(bots, guildId = null) {
  return (bots ?? [])
    .filter((b) => b?.discordId && cleanId(b.discordId))
    .filter((b) => !cleanId(b.scopeGuildId)
      || String(b.scopeGuildId) === String(guildId))
    .map((b) => ({
      id: String(b.discordId),
      name: b.displayName ?? b.discordUsername ?? b.label ?? 'bot',
      label: b.label ?? null
    }));
}

// Discord bot token shape: three base64url-ish segments. Loose
// on purpose (formats drift); login is the real validation.
export function looksLikeBotToken(token) {
  const t = String(token ?? '').trim();
  if (t.length < 50 || t.length > 200 || /\s/.test(t)) return false;
  const parts = t.split('.');
  return parts.length === 3
    && parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p) && p.length >= 5);
}

export function ownBotInstructionsText(prefix = '!') {
  return [
    '**add your own bot (optional)**',
    'your bot joins the army in this server only — it leaves '
      + 'any other server and never answers DMs.',
    '1) discord.com/developers/applications → New Application → Bot → Reset Token, copy it',
    '2) turn on Message Content + Server Members intents on that Bot page',
    '3) run /mybot add and paste the token in the private box',
    '4) invite it here with the link the bot gives you back',
    '**security:** a bot token is full control of that bot. '
      + 'only paste it in the private box — never in chat. it is '
      + 'stored encrypted and only used in this server. '
      + `/mybot remove takes it out and deletes the token; `
      + 'resetting the token in the portal kills it instantly.',
    `${prefix}mybot — your bots here · /mybot add · /mybot remove`
  ].join('\n');
}

export function ownBotListText(bots, guildId, liveIds = new Set()) {
  const own = ownBotsForGuild(bots, guildId);
  if (!own.length) {
    return 'no own bots in this server yet — /mybot add adds one.';
  }
  return own.map((b) => `${b.label} — ${b.discordUsername ?? 'bot'}`
    + `${b.discordId ? ` (${b.discordId})` : ''} · `
    + `${liveIds.has(b.id) ? 'online' : 'offline'}`).join('\n');
}
