// Bleed-style command UI, following sniper4L/guard (wild/embeds):
// no color (no accent bar), no author, no footer, no timestamp,
// plain title, one field per item, minimal emojis. Small replies
// are description-only with no title.
//
// Message sends use a Components V2 container when the installed
// discord.js provides ContainerBuilder/TextDisplayBuilder (the
// declared ^14.16.3 range resolves to a V2-capable 14.x on fresh
// installs); otherwise the same look as a classic embed. Builders
// are injected so this module stays importable/testable without
// discord.js installed.

export const BLEED_DARK = 0x2b2d31; // reference only; never rendered
export const COMPONENTS_V2_FLAG = 1 << 15; // MessageFlags.IsComponentsV2
export const EPHEMERAL_FLAG = 1 << 6; // MessageFlags.Ephemeral

const cleanTitle = (title) => String(title ?? '')
  .replace(/^⚠️\s*/, '')
  .trim()
  .slice(0, 256);

const cleanFields = (fields) => (fields ?? [])
  .filter((f) => f && f.value !== null && f.value !== undefined
    && String(f.value).trim().length)
  .slice(0, 25)
  .map((f) => ({
    name: String(f.name ?? 'item').replace(/^⚠️\s*/, '').trim()
      .slice(0, 256) || 'item',
    value: String(f.value).trim().slice(0, 1024),
    inline: Boolean(f.inline)
  }));

// Text edition (Components V2 container): bold title line, plain
// description, bold-label field lines. No footer line, ever.
export function bleedText({ title, description, fields = [] } = {}) {
  const parts = [];
  const heading = cleanTitle(title);
  if (heading) parts.push(`**${heading.slice(0, 240)}**`);
  const body = String(description ?? '').trim();
  if (body) parts.push(body);
  for (const field of cleanFields(fields)) {
    parts.push(`**${field.name}**\n${field.value}`);
  }
  const text = parts.join('\n\n');
  return text.length > 4000 ? `${text.slice(0, 3997)}...` : text;
}

// Classic embed data (plain object; discord.js accepts it as-is).
// Deliberately no color/author/footer/timestamp keys at all.
export function bleedEmbedData({ title, description, fields = [] } = {}) {
  const embed = {};
  const heading = cleanTitle(title);
  if (heading) embed.title = heading;
  const body = String(description ?? '').trim();
  if (body) embed.description = body.slice(0, 4096);
  const clean = cleanFields(fields);
  if (clean.length) embed.fields = clean;
  if (!embed.title && !embed.description && !embed.fields) {
    embed.description = ' ';
  }
  return embed;
}

// Same, as an EmbedBuilder when one is injected.
export function bleedEmbed(options = {}, builders = {}) {
  const data = bleedEmbedData(options);
  const EmbedBuilder = builders?.EmbedBuilder;
  if (typeof EmbedBuilder !== 'function') return data;
  const embed = new EmbedBuilder();
  if (data.title) embed.setTitle(data.title);
  if (data.description) embed.setDescription(data.description);
  for (const field of data.fields ?? []) embed.addFields(field);
  return embed;
}

export const supportsComponentsV2 = (builders = {}) =>
  typeof builders?.ContainerBuilder === 'function'
  && typeof builders?.TextDisplayBuilder === 'function';

// Full message payload: V2 container when supported, classic
// embed otherwise. `components` are action rows (builders or raw
// data) appended inside the container / alongside the embed.
export function bleedPayload(options = {}, {
  builders = {}, components = [], ephemeral = false,
  forceClassic = false, forceV2 = false
} = {}) {
  const rows = (components ?? []).filter(Boolean);
  // A V2 text display caps at 4000 chars; longer structured
  // output (doctor, big panel pages) keeps every field via the
  // classic embed instead of truncating.
  const fullText = bleedText(options);
  if (!forceClassic && supportsComponentsV2(builders)
    && (forceV2 || fullText.length < 4000)) {
    const container = new builders.ContainerBuilder();
    container.addTextDisplayComponents(
      new builders.TextDisplayBuilder()
        .setContent((bleedText(options) || ' ').slice(0, 4000)));
    for (const row of rows) container.addActionRowComponents(row);
    const flag = builders.MessageFlags?.IsComponentsV2
      ?? COMPONENTS_V2_FLAG;
    return {
      components: [container],
      flags: ephemeral ? flag | EPHEMERAL_FLAG : flag
    };
  }
  return {
    embeds: [bleedEmbed(options, builders)],
    ...(rows.length ? { components: rows } : {}),
    ...(ephemeral ? { ephemeral: true } : {})
  };
}

// Split one structured line into a field: "**label** — value",
// "label — value", "label: value", else first word as the label.
// Returns null for lines that should stay in the description.
export function lineToField(line) {
  const text = String(line ?? '').trim();
  if (!text) return null;
  const bold = text.match(/^\*\*(.+?)\*\*\s*[—:-]\s*(.+)$/s);
  if (bold) return { name: bold[1].trim(), value: bold[2].trim() };
  const dash = text.match(/^([^—\n]{2,48}?)\s+—\s+(.+)$/s);
  if (dash && !/[.!?]$/.test(dash[1].trim())) {
    return { name: dash[1].trim(), value: dash[2].trim() };
  }
  const colon = text.match(/^([A-Za-z][\w /-]{1,40}?):\s+(.+)$/s);
  if (colon) return { name: colon[1].trim(), value: colon[2].trim() };
  // Stat-style lines ("level 3 · 40 xp", "bots 3/3 online"):
  // first word is the label, the rest is the value.
  const stat = text.match(/^([A-Za-z][\w-]{1,24})\s+(.+)$/s);
  if (stat && /[\d·]/.test(stat[2])) {
    return { name: stat[1], value: stat[2].trim() };
  }
  return null;
}

// Plain command text -> bleed options. Multi-line structured
// output (help categories, doctor lines, profile rows) becomes
// title + one field per item; small replies stay description-only.
export function commandOptions(text, { title = null } = {}) {
  const body = String(text ?? '').replace(/\s*\|\|\|\s*/g, ' ').trim()
    || 'ok';
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!title || lines.length < 2) return { description: body };
  const fields = [];
  const intro = [];
  for (const line of lines) {
    const field = fields.length < 25 ? lineToField(line) : null;
    if (field && field.value.length <= 1024) fields.push(field);
    else intro.push(line);
  }
  // Only field-ify when most lines are items; prose stays prose.
  if (fields.length < 2 || fields.length < lines.length / 2) {
    return { title, description: body };
  }
  return {
    title,
    description: intro.length ? intro.join('\n') : null,
    fields
  };
}

export function commandPayload(text, {
  title = null, builders = {}, components = [], ephemeral = false,
  forceClassic = false
} = {}) {
  return bleedPayload(commandOptions(text, { title }),
    { builders, components, ephemeral, forceClassic });
}

// Strip bleed violations from an existing embed payload object
// (color/author/footer/timestamp) without touching content.
export function stripEmbedChrome(payload) {
  if (!payload || typeof payload !== 'object'
    || !Array.isArray(payload.embeds)) return payload;
  return {
    ...payload,
    embeds: payload.embeds.map((embed) => {
      const data = embed?.data ?? embed;
      if (!data || typeof data !== 'object') return embed;
      const {
        color, author, footer, timestamp, ...rest
      } = data;
      return rest;
    })
  };
}
