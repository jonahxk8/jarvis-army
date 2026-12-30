// Access flow — how people get the army for their server.
//
// One bleed-container embed everywhere it matters (chat access
// asks, the guild-owner setup prompt, the auto-leave DM), in the
// vanitys style: bold-label fields with markdown links, an
// optional big image, and a link-button row:
//
//   **Discord Account**
//   @username — [Add Friend](https://discord.com/users/<ownerId>)
//   **Discord Server**
//   https://discord.gg/uhh
//   [Join Discord] [Discord Acc] [Add the bot]
//
// The server invite is a plain URL, never a masked link:
// Discord refuses to render masked links whose label looks like
// a URL (anti-phishing), so [discord.gg/uhh](...) showed up
// literally in the container. Plain URLs auto-link.
//
// Owner username/avatar are fetched at runtime via config.ownerId
// (default Jiah, 763299524789141525 — see core.js). The big image
// is optional and configurable (ACCESS_EMBED_IMAGE env, stamped
// into the runtime registry by index.js); the server invite
// defaults to discord.gg/uhh (ACCESS_SERVER_INVITE overrides).
// Servers need owner approval before the bots wake up there
// (whitelist.js), and the copy says so plainly.
//
// No internal tooling is ever named in this text.

import { bleedPayload } from './ui.js';
import { isAccessAsk } from './intent.js';
import {
  armyInviteUrl, isClientId, motherInviteUrl, userProfileUrl
} from './invite.js';

export { isAccessAsk };

export const DEFAULT_SERVER_INVITE = 'https://discord.gg/uhh';

// Runtime registry: index.js stamps the mother client id at ready
// (chat's acting bot is an army bot, whose invite would add the
// wrong bot), plus owner id, big image and server invite from
// config. Callers may still pass any of these explicitly.
let runtime = {
  motherClientId: null, ownerId: null, imageUrl: null,
  serverInviteUrl: null
};
const cleanHttpsUrl = (v) => {
  if (typeof v !== 'string' || !v.trim() || v.length > 1000) return null;
  try {
    const url = new URL(v.trim());
    return url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
};
export function setAccessRuntime({
  motherClientId = null, ownerId = null, imageUrl = null,
  serverInviteUrl = null
} = {}) {
  runtime = {
    motherClientId: isClientId(motherClientId)
      ? String(motherClientId) : runtime.motherClientId,
    ownerId: isClientId(ownerId) ? String(ownerId) : runtime.ownerId,
    imageUrl: cleanHttpsUrl(imageUrl) ?? runtime.imageUrl,
    serverInviteUrl: cleanHttpsUrl(serverInviteUrl)
      ?? runtime.serverInviteUrl
  };
  return { ...runtime };
}
export const accessRuntime = () => ({ ...runtime });
export const resetAccessRuntime = () => {
  runtime = {
    motherClientId: null, ownerId: null, imageUrl: null,
    serverInviteUrl: null
  };
};

const resolveServerInvite = (v) =>
  cleanHttpsUrl(v) ?? runtime.serverInviteUrl
  ?? cleanHttpsUrl(process.env.ACCESS_SERVER_INVITE)
  ?? DEFAULT_SERVER_INVITE;
const resolveImage = (v) =>
  cleanHttpsUrl(v) ?? runtime.imageUrl
  ?? cleanHttpsUrl(process.env.ACCESS_EMBED_IMAGE);
// Owner profile (username + avatar) from any live client, cached
// for an hour so access asks never hammer the API. Failures
// degrade to username null — the links still work by id.
const profileCache = new Map(); // ownerId -> { at, profile }
const PROFILE_TTL_MS = 60 * 60_000;

export function ownerProfileFromUser(user, ownerId) {
  if (!user) return { id: String(ownerId ?? ''), username: null, avatarUrl: null };
  let avatarUrl = null;
  try {
    avatarUrl = user.displayAvatarURL?.({ size: 128 })
      ?? user.avatarURL?.({ size: 128 }) ?? null;
  } catch { avatarUrl = null; }
  return {
    id: String(user.id ?? ownerId ?? ''),
    username: typeof user.username === 'string' && user.username.trim()
      ? user.username.trim().slice(0, 32) : null,
    avatarUrl: typeof avatarUrl === 'string' ? avatarUrl : null
  };
}

export async function fetchOwnerProfile(client, ownerId, {
  now = Date.now()
} = {}) {
  const id = String(ownerId ?? '').trim();
  if (!isClientId(id)) return { id, username: null, avatarUrl: null };
  const cached = profileCache.get(id);
  if (cached && now - cached.at < PROFILE_TTL_MS) return cached.profile;
  let user = null;
  try {
    user = client?.users?.cache?.get?.(id)
      ?? (client?.users?.fetch
        ? await client.users.fetch(id).catch(() => null) : null);
  } catch { user = null; }
  const profile = ownerProfileFromUser(user, id);
  // Only cache a real hit; a miss retries next ask.
  if (profile.username) profileCache.set(id, { at: now, profile });
  return profile;
}
export const clearOwnerProfileCache = () => profileCache.clear();

const cleanUsername = (v) => (typeof v === 'string' && v.trim()
  ? v.trim().replace(/^@/, '').slice(0, 32) : null);

// Embed content, vanitys style: bold-label fields, markdown
// links. Bleed rules hold — no color/author/footer/timestamp.
// status: accepted for caller compatibility; the fuller embed
// carries no separate Status field (description + Access say it).
export function accessEmbedData({
  ownerId = null, ownerUsername = null, status = null,
  guildName = null, serverInviteUrl = null
} = {}) {
  const username = cleanUsername(ownerUsername);
  const id = isClientId(ownerId) ? String(ownerId) : runtime.ownerId;
  const serverInvite = resolveServerInvite(serverInviteUrl);
  const fields = [];
  if (id) {
    fields.push({
      name: 'Discord Account',
      value: `${username ? `@${username} — ` : ''}`
        + `[Add Friend](${userProfileUrl(id)})`
    });
  }
  fields.push({
    name: 'Discord Server',
    // Plain URL: masked links with URL-looking labels render
    // literally in Discord (see header note).
    value: serverInvite
  });
  fields.push({
    name: 'Access',
    value: 'add the owner and ask for access'
      + `${guildName ? ` for **${guildName}**` : ''}`
      + ' — once approved, add the bot below and the rest of '
      + 'the army follows.'
  });
  return {
    title: 'get the army',
    description: 'the army only moves into approved servers.',
    fields
  };
}

// Link-button row, vanitys order: Join Discord (community
// server), Discord Acc (owner profile), Add the bot (mother
// OAuth2 invite). Builders injected (discord.js in prod, raw
// component data otherwise — discord.js accepts both).
export function accessButtons({
  ownerId = null, motherClientId = null, serverInviteUrl = null,
  builders = {}, hideInvite = false
} = {}) {
  const buttons = [{
    label: 'Join Discord',
    url: resolveServerInvite(serverInviteUrl)
  }];
  const id = isClientId(ownerId) ? String(ownerId) : runtime.ownerId;
  if (id) buttons.push({ label: 'Discord Acc', url: userProfileUrl(id) });
  const motherId = isClientId(motherClientId)
    ? String(motherClientId) : runtime.motherClientId;
  if (motherId && !hideInvite) {
    buttons.push({ label: 'Add the bot', url: motherInviteUrl(motherId) });
  }
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = builders ?? {};
  if (typeof ActionRowBuilder === 'function'
    && typeof ButtonBuilder === 'function') {
    const row = new ActionRowBuilder();
    for (const b of buttons) {
      row.addComponents(new ButtonBuilder()
        .setLabel(b.label)
        .setStyle(ButtonStyle?.Link ?? 5)
        .setURL(b.url));
    }
    return row;
  }
  return {
    type: 1,
    components: buttons.map((b) => ({
      type: 2, style: 5, label: b.label, url: b.url
    }))
  };
}

// Full message payload: bleed container (Components V2) or
// classic embed + button row. Big image when configured
// (ACCESS_EMBED_IMAGE / imageUrl): embed image (classic) or
// media gallery (V2). Without one, the owner's avatar rides as
// the thumbnail/gallery item.
export function accessPayload({
  owner = null, ownerId = null, ownerUsername = null,
  ownerAvatarUrl = null, motherClientId = null, status = null,
  guildName = null, serverInviteUrl = null, imageUrl = null,
  builders = {}, ephemeral = false, forceClassic = false,
  hideInvite = false
} = {}) {
  const username = cleanUsername(ownerUsername ?? owner?.username);
  const avatarUrl = ownerAvatarUrl ?? owner?.avatarUrl ?? null;
  const id = ownerId ?? owner?.id ?? runtime.ownerId;
  const bigImage = resolveImage(imageUrl);
  const row = accessButtons({
    ownerId: id, motherClientId, serverInviteUrl, builders, hideInvite
  });
  const payload = bleedPayload(
    accessEmbedData({
      ownerId: id, ownerUsername: username, status, guildName,
      serverInviteUrl
    }),
    { builders, components: row ? [row] : [], ephemeral, forceClassic });
  if (Array.isArray(payload.embeds) && payload.embeds[0]) {
    const embed = payload.embeds[0];
    const set = (key, url) => {
      if (!url) return;
      const setter = key === 'image' ? 'setImage' : 'setThumbnail';
      if (typeof embed[setter] === 'function') embed[setter](url);
      else if (embed.data && typeof embed.data === 'object') {
        embed.data[key] = { url };
      } else embed[key] = { url };
    };
    set('image', bigImage);
    set('thumbnail', avatarUrl);
  } else if (Array.isArray(payload.components)
    && typeof builders?.MediaGalleryBuilder === 'function'
    && typeof builders?.MediaGalleryItemBuilder === 'function') {
    const galleryUrl = bigImage ?? avatarUrl;
    if (galleryUrl) {
      try {
        const gallery = new builders.MediaGalleryBuilder()
          .addItems(new builders.MediaGalleryItemBuilder()
            .setURL(galleryUrl));
        const container = payload.components[0];
        if (typeof container?.addMediaGalleryComponents === 'function') {
          container.addMediaGalleryComponents(gallery);
        }
      } catch { /* image is decoration; never break the send */ }
    }
  }
  return payload;
}

// Army bots offered in setup: name + id + OAuth invite link
// each. Capped list in the field (link list when many); the
// buttons below carry the first rows.
export const SETUP_ARMY_BUTTON_ROWS = 2;
export function cleanArmyBots(armyBots) {
  const out = [];
  const seen = new Set();
  for (const bot of armyBots ?? []) {
    const id = isClientId(bot?.id) ? String(bot.id) : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(bot.name ?? bot.label ?? 'bot').trim().slice(0, 32)
        || 'bot',
      inviteUrl: cleanHttpsUrl(bot.inviteUrl) ?? armyInviteUrl(id)
    });
  }
  return out;
}

export function armyInviteField(armyBots) {
  const bots = cleanArmyBots(armyBots);
  if (!bots.length) return null;
  const lines = [];
  let used = 0;
  for (const bot of bots) {
    const line = `${bot.name} · ${bot.id} — [Add](${bot.inviteUrl})`;
    if (used + line.length + 1 > 950) break;
    lines.push(line);
    used += line.length + 1;
  }
  const rest = bots.length - lines.length;
  if (rest > 0) lines.push(`+${rest} more — run !setup for the full list`);
  return { name: 'Add the rest of the army', value: lines.join('\n') };
}

// Per-bot link buttons, max SETUP_ARMY_BUTTON_ROWS rows of 5.
export function armyInviteButtonRows(armyBots, builders = {}) {
  const bots = cleanArmyBots(armyBots)
    .slice(0, SETUP_ARMY_BUTTON_ROWS * 5);
  if (!bots.length) return [];
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = builders ?? {};
  const rows = [];
  for (let i = 0; i < bots.length; i += 5) {
    const chunk = bots.slice(i, i + 5);
    if (typeof ActionRowBuilder === 'function'
      && typeof ButtonBuilder === 'function') {
      const row = new ActionRowBuilder();
      for (const bot of chunk) {
        row.addComponents(new ButtonBuilder()
          .setLabel(`Add ${bot.name}`.slice(0, 80))
          .setStyle(ButtonStyle?.Link ?? 5)
          .setURL(bot.inviteUrl));
      }
      rows.push(row);
    } else {
      rows.push({
        type: 1,
        components: chunk.map((bot) => ({
          type: 2, style: 5,
          label: `Add ${bot.name}`.slice(0, 80), url: bot.inviteUrl
        }))
      });
    }
  }
  return rows;
}

// Sleek one-time setup DM for an approved server's owner: a
// few lines in one bleed embed, no wall of text. Buttons carry
// the profile/server links; the fields carry setup + key steps.
export function setupEmbedData({
  guildName = null, prefix = '!', ownerId = null,
  ownerUsername = null, armyBots = []
} = {}) {
  const username = cleanUsername(ownerUsername);
  const id = isClientId(ownerId) ? String(ownerId) : runtime.ownerId;
  const fields = [
    {
      name: 'Setup',
      value: `\`${prefix}setup\` — setup steps · \`${prefix}help\` — all commands`
    },
    {
      name: 'Advanced speak (optional, free)',
      value: '1) free key: console.groq.com/keys\n'
        + '2) run /aikey set, paste it in the private box'
    },
    {
      name: 'Your own bot (optional)',
      value: 'run /mybot add to bring your own bot into the army '
        + 'here — this server only, removable anytime'
    }
  ];
  const armyField = armyInviteField(armyBots);
  if (armyField) fields.push(armyField);
  if (id) {
    fields.push({
      name: 'Discord Account',
      value: `${username ? `@${username} — ` : ''}`
        + `[Add Friend](${userProfileUrl(id)})`
    });
  }
  return {
    title: 'jarvis army is in',
    description: guildName
      ? `the bots just joined **${guildName}** and work out of the box.`
      : 'the bots just joined your server and work out of the box.',
    fields
  };
}

export function setupPayload({
  owner = null, ownerId = null, ownerUsername = null,
  motherClientId = null, guildName = null, prefix = '!',
  serverInviteUrl = null, builders = {}, forceClassic = false,
  armyBots = [], ephemeral = false
} = {}) {
  const id = ownerId ?? owner?.id ?? runtime.ownerId;
  const row = accessButtons({
    ownerId: id, motherClientId, serverInviteUrl, builders
  });
  const components = [
    ...(row ? [row] : []),
    ...armyInviteButtonRows(armyBots, builders)
  ];
  return bleedPayload(
    setupEmbedData({
      guildName, prefix, ownerId: id,
      ownerUsername: ownerUsername ?? owner?.username, armyBots
    }),
    { builders, components, forceClassic, ephemeral });
}

// Plain-text fallback (DMs where embeds/buttons failed, logs).
export function accessText({
  ownerId = null, ownerUsername = null, motherClientId = null,
  status = null, serverInviteUrl = null
} = {}) {
  const username = cleanUsername(ownerUsername);
  const id = isClientId(ownerId) ? String(ownerId) : runtime.ownerId;
  const serverInvite = resolveServerInvite(serverInviteUrl);
  const lines = [
    'get the army — the army only moves into approved servers.',
    `Discord Account: ${username ? `@${username} — ` : ''}`
      + `[Add Friend](${userProfileUrl(id)})`,
    `Discord Server: ${serverInvite}`
  ];
  const motherId = isClientId(motherClientId)
    ? String(motherClientId) : runtime.motherClientId;
  if (motherId) lines.push(`Add the bot: ${motherInviteUrl(motherId)}`);
  if (status === 'pending') {
    lines.push('not approved yet — the bots leave until the owner says yes.');
  }
  return lines.join('\n');
}
