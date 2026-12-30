// Config panel — bleed-style category panels as pure view models.
//
// Inspired by Jiah's other builds (sniper4L panel/configStyle,
// watchdog): bleed look (no color/author/footer/timestamp, plain
// title, field rows with green/grey toggle indicators), a category
// select, label-left / control-right rows, Back last, minimal
// emojis. Components V2 container when builders support it,
// classic embed otherwise. This module
// never imports discord.js: it builds plain view objects and
// handles actions against state; commands.js/index.js convert
// views to real components with toPayload() + discord.js builders,
// which keeps the whole panel unit-testable with mocked clicks.
//
// Pages: main + one per category, plus subpages where the
// 5-row limit needs them (channels:remove, personality:<botId>,
// personality:<botId>:style, slang, relationships[:<botId>],
// activity:events, group:<name>, group:<name>:channels).
// Every view stays within Discord limits: <=5 rows, <=5
// components/row, <=25 fields, <=25 select options.
//
// Custom ids: cfg:<action>[:args...] — see handlePanelAction().
// Effects returned for the caller (commands.js) include the
// original refresh/presence/sleep/listen*/group:* set plus
// channelsChanged, personalityChanged:<botId>, slangChanged,
// systemsChanged, activityChanged, eventStart:<type>, eventEnd,
// progressionChanged, voiceChanged:<botId>.

import {
  BUILTIN_PRESETS, GROUP_AUTOMATION_KEYS,
  applyPreset, describeGroup, ensureConfigState, getGroup, leaderOf,
  listGroups, normalizeAutomation, presetNames, resolveSetting,
  saveCustomPreset, setChannelSetting, setGlobalSetting,
  setGroupLeader, setGroupSetting
} from './config.js';
import {
  allowChannel, blacklistChannel, channelAccessConflicts,
  channelAllowed, clearChannelAccess, denyChannel,
  describeChannelAccess, unblacklistChannel,
  normalizeChannelAccess, setChannelMode
} from './channels.js';
import {
  ARCHETYPES, BANTER_ROLES, HUMOR_STYLES, LENGTHS, TYPING_STYLES,
  describePersonality, personalityFor, rerollPersonality,
  setPersonalityTrait
} from './personality.js';
import {
  approvedSlang, approveSlang, describeGoal, driftFor, goalFor,
  moodFor, rejectSlang, rivalsOf, slangCandidates
} from './advanced.js';
import {
  EVENT_TYPES, EVENT_TYPE_LIST, INTERVENTION_KINDS,
  activityAnalytics, activityStats, ensureActivityState,
  setEventEnabled, setInterventionEnabled
} from './activity.js';
import { leaderboard, progressionStats } from './progression.js';
import {
  SYSTEM_KEYS, analyticsSummary, ensureV3State, normalizeSystems,
  setSystemEnabled, systemEnabled
} from './v3.js';
import {
  VOICE_PRESETS, describeVoiceProfile, setVoiceTrait, voiceProfileFor
} from './voice-profile.js';
import { speedLabel } from './speed.js';
import { describeSchedule, formatSchedule } from './schedule.js';
import { bleedPayload } from './ui.js';

export const PANEL_TTL_MS = 10 * 60_000;
export const toggleGlyph = (on) => (on ? '🟢' : '⚪');

const btn = (id, label, style = 'secondary', disabled = false) =>
  ({ type: 'button', id, label, style, disabled });
const toggleBtn = (id, on, label) =>
  btn(id, `${label}: ${on ? 'On' : 'Off'}`, on ? 'success' : 'secondary');
const select = (id, placeholder, options) =>
  ({ type: 'select', id, placeholder, options });
const channelSelect = (id, placeholder, channelTypes) =>
  ({ type: 'channelSelect', id, placeholder, channelTypes });
const backRow = () => [btn('cfg:page:main', 'Back')];

export const CATEGORIES = [
  ['chat', 'Chat', 'interact, banter, vibe, speed, repeat'],
  ['channels', 'Channels', 'allowlist: where bots may act'],
  ['voice', 'Voice', 'autojoin, join-to-create, ears'],
  ['personality', 'Personality', 'archetypes, traits, TTS voices, slang'],
  ['activity', 'Activity', 'interventions, events, chaos hour'],
  ['progression', 'Progression', 'xp, levels, onboarding'],
  ['systems', 'Systems', 'kill switches + analytics'],
  ['presence', 'Presence', 'statuses + sleep schedule'],
  ['welcome', 'Welcome', 'welcome squad channel + toggle'],
  ['pack', 'Pack & Games', 'running sessions, stop controls'],
  ['automation', 'Automation', 'auto mode, active hours, revival'],
  ['groups', 'Groups', 'squads: leader, channels, automation'],
  ['presets', 'Presets', 'one-tap bundles + your saved presets'],
  ['pool', 'Pool', 'army status summary']
];

const categorySelect = (current) => select(
  'cfg:page', 'Choose a category',
  CATEGORIES.map(([value, label, description]) => ({
    label, value, description, default: value === current
  }))
);

// --- ctx helpers ----------------------------------------------------
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function ensureCtx(ctx) {
  const c = isObj(ctx) ? ctx : {};
  if (!isObj(c.state)) c.state = {};
  for (const key of ['channels', 'guilds', 'groups', 'customPresets']) {
    if (!isObj(c.state[key])) c.state[key] = {};
  }
  ensureConfigState(c.state);
  ensureV3State(c.state);
  c.state.scheduleForceOff = c.state.scheduleForceOff === true;
  c.records = Array.isArray(c.records) ? c.records.filter(isObj) : [];
  c.extras = isObj(c.extras) ? c.extras : {};
  return c;
}

const guildOf = (ctx, create = false) => {
  if (!ctx.guildId) return null;
  if (create && !isObj(ctx.state.guilds[ctx.guildId])) {
    ctx.state.guilds[ctx.guildId] = {};
  }
  const g = ctx.state.guilds?.[ctx.guildId];
  return isObj(g) ? g : null;
};
const liveCount = (ctx) => (ctx.liveIds instanceof Set
  ? ctx.liveIds.size : Array.isArray(ctx.liveIds) ? ctx.liveIds.length : 0);
const isLive = (ctx, id) => (ctx.liveIds instanceof Set
  ? ctx.liveIds.has(id)
  : Array.isArray(ctx.liveIds) ? ctx.liveIds.includes(id) : false);
const guild = (ctx) => guildOf(ctx) ?? {};
const setting = (ctx, key) => resolveSetting(ctx.state, key, {
  channelId: ctx.channelId, guildId: ctx.guildId
});
const pct = (v) => `${Math.round((v ?? 0) * 100)}%`;
const autoChatLabel = (v) => (v === true ? 'On' : v === false ? 'Off' : 'Auto');
const botName = (ctx, id) => {
  const rec = (ctx.records ?? []).find((r) => String(r.id) === String(id));
  return rec ? (rec.displayName ?? rec.label ?? String(id)) : String(id ?? '—');
};
const systemsOff = (state) => {
  const systems = normalizeSystems(state.systems);
  // shareAiKey defaults off by design — never counts as "off".
  return SYSTEM_KEYS.filter((key) => key !== 'shareAiKey'
    && (!systems[key]
      || (key === 'progression' && state.progression?.enabled === false)));
};
const engineLabel = (ctx) =>
  ctx.extras?.engine ?? ctx.extras?.activityEngine ?? ctx.extras?.brain ?? null;

function accessOf(ctx) {
  const g = guildOf(ctx, true);
  if (!g) return null;
  g.channelAccess = normalizeChannelAccess(g.channelAccess);
  return g.channelAccess;
}

// Allowlist conflicts: caller-supplied (extras.channelConflicts)
// wins; otherwise compute the basic JTC/welcome/home/autojoin set.
function conflictsFor(ctx) {
  const supplied = ctx.extras?.channelConflicts;
  if (Array.isArray(supplied) && supplied.length) {
    return supplied.map((c) => String(
      isObj(c) ? (c.message ?? c.warning ?? JSON.stringify(c)) : c));
  }
  if (!ctx.guildId) return [];
  const g = guild(ctx);
  const access = normalizeChannelAccess(g.channelAccess);
  const warnings = channelAccessConflicts(access, {
    jtcChannelId: g.jtc?.channelId ?? null,
    welcomeChannelId: g.welcome?.channelId ?? null,
    homeChannelIds: listGroups(ctx.state, ctx.guildId ?? null)
      .map((group) => group.settings.homeChannelId).filter(Boolean)
  });
  if (access.mode === 'allowlist' && g.autoJoin?.channelId
    && !channelAllowed(access, g.autoJoin.channelId, 'voice')) {
    warnings.push(`autojoin <#${g.autoJoin.channelId}> is not in the voice allowlist — it will not work until allowed`);
  }
  return warnings;
}

function allowWarning(ctx, channelId, kind, label) {
  if (!ctx.guildId || !channelId) return null;
  const access = normalizeChannelAccess(guild(ctx).channelAccess);
  if (access.mode !== 'allowlist'
    || channelAllowed(access, channelId, kind)) return null;
  return `${label} <#${channelId}> is not in the ${kind} allowlist — bots will not act there`;
}

function activityOf(ctx) {
  const g = guildOf(ctx, true);
  if (!g) return null;
  g.activity = isObj(g.activity) ? g.activity : {};
  ensureActivityState(g.activity);
  return g.activity;
}

function bestKindLabel(ctx) {
  const extras = ctx.extras ?? {};
  const fromExtras = extras.bestKind ?? extras.activityBest
    ?? extras.analytics?.activity?.bestKind
    ?? extras.activity?.bestKind ?? null;
  if (fromExtras) return String(fromExtras?.kind ?? fromExtras);
  const g = guildOf(ctx);
  if (g?.activity) {
    try { return activityStats(g.activity).bestKind; } catch { return null; }
  }
  return null;
}

const noGuildView = (page, title, what) => ({
  page,
  title,
  description: `${what} is per-server. Open the panel in a server channel.`,
  fields: [{ name: 'Server', value: 'none (DM)', inline: true }],
  rows: [[categorySelect(page)], backRow()]
});

// --- views ----------------------------------------------------------

function mainView(ctx) {
  const s = ctx.state;
  const a = normalizeAutomation(s.automation);
  const live = liveCount(ctx);
  const total = ctx.records?.length ?? 0;
  const off = systemsOff(s);
  const access = ctx.guildId
    ? normalizeChannelAccess(guild(ctx).channelAccess) : null;
  const best = bestKindLabel(ctx);
  const engine = engineLabel(ctx);
  const summary = [
    access
      ? `channels: ${access.mode === 'allowlist'
        ? `allowlist (${access.text.length} text / ${access.voice.length} voice)`
        : 'all allowed'}`
      : 'channels: DM',
    `systems off: ${off.length ? off.join(', ') : 'none'}`,
    best ? `activity best: ${best}` : null,
    engine ? `engine: ${engine}` : null
  ].filter(Boolean).join(' · ');
  return {
    page: 'main',
    title: 'jarvis-army config',
    description: [
      `${toggleGlyph(live > 0)} ${live}/${total} bots online · vibe **${setting(ctx, 'vibe')}** here · speed **${speedLabel(setting(ctx, 'speed'))}**`,
      `${toggleGlyph(a.autoMode)} auto mode ${a.autoMode ? 'on — army runs itself' : 'off'} · ${listGroups(s, ctx.guildId ?? null).length} group(s) · ${presetNames(s, ctx.guildId ?? null).length} presets`,
      summary,
      'Pick a category. Changes apply immediately and persist.'
    ].join('\n'),
    fields: CATEGORIES.map(([value, label, description]) => ({
      name: label, value: description, inline: true
    })),
    rows: [
      [categorySelect('main')],
      [
        btn('cfg:preset:chill:channel', 'Preset: chill'),
        btn('cfg:preset:normal:channel', 'Preset: normal'),
        btn('cfg:preset:chaotic:channel', 'Preset: chaotic'),
        btn('cfg:preset:auto:global', 'Auto mode', a.autoMode ? 'success' : 'primary')
      ]
    ]
  };
}

function chatView(ctx) {
  const warning = allowWarning(ctx, ctx.channelId, 'text', 'this channel');
  const access = ctx.guildId
    ? normalizeChannelAccess(guild(ctx).channelAccess) : null;
  const rows = [
    [categorySelect('chat')],
    [
      toggleBtn('cfg:tgl:interact', setting(ctx, 'interact'), 'Interact'),
      toggleBtn('cfg:tgl:reply', setting(ctx, 'reply'), 'Ambient'),
      toggleBtn('cfg:tgl:react', setting(ctx, 'react'), 'React'),
      btn('cfg:cycle:autoChat', `Banter: ${autoChatLabel(setting(ctx, 'autoChat'))}`,
        setting(ctx, 'autoChat') === false ? 'secondary' : 'success')
    ],
    [
      btn('cfg:cycle:repeatMode',
        `Repeat: ${setting(ctx, 'repeatMode')}`,
        setting(ctx, 'repeatMode') === 'off' ? 'secondary' : 'success'),
      toggleBtn('cfg:tgl:revival', setting(ctx, 'revival'), 'Revival'),
      toggleBtn('cfg:tgl:speakReplies', setting(ctx, 'speakReplies'), 'Speak replies'),
      btn('cfg:page:main', 'Back')
    ],
    [select('cfg:set:vibe', `Vibe (roast meanness): ${setting(ctx, 'vibe')}`,
      ['chill', 'normal', 'chaotic'].map((v) => ({
        label: v, value: v, default: setting(ctx, 'vibe') === v,
        description: { chill: 'light teasing', normal: 'mean', chaotic: 'brutal' }[v]
      })))],
    [select('cfg:set:speed', `Chat speed: ${speedLabel(setting(ctx, 'speed'))}`,
      [['slow', '0.5'], ['normal', '1'], ['fast', '2'], ['instant', 'instant']]
        .map(([label, value]) => ({ label, value })))],
  ];
  return {
    page: 'chat',
    title: 'Chat',
    description: 'This channel. Vibe also sets roast meanness (chill light, normal mean, chaotic brutal).'
      + (warning ? `\n${warning}.` : ''),
    fields: [
      { name: 'Interaction', value: `${toggleGlyph(setting(ctx, 'interact'))} ${setting(ctx, 'interact') ? 'people can wake bots' : 'wake/mention ignored'}`, inline: true },
      { name: 'Banter', value: autoChatLabel(setting(ctx, 'autoChat')), inline: true },
      { name: 'Repeat', value: `${setting(ctx, 'repeatMode')} ${pct(setting(ctx, 'repeatRate'))}`, inline: true },
      { name: 'Reaction rate', value: pct(setting(ctx, 'reactRate')), inline: true },
      { name: 'Banter frequency', value: `${setting(ctx, 'banterScale')}x`, inline: true },
      { name: 'Speak replies', value: setting(ctx, 'speakReplies') ? 'on (TTS in voice)' : 'off', inline: true },
      { name: 'Channel', value: ctx.channelId ? `<#${ctx.channelId}>` : 'DM', inline: true },
      ...(access ? [{
        name: 'Allowlist',
        value: warning ?? (access.mode === 'allowlist'
          ? 'allowlist mode — this channel is allowed' : 'all channels allowed'),
        inline: false
      }] : [])
    ],
    rows
  };
}

const mentionList = (ids) => (ids.length
  ? ids.slice(0, 10).map((id) => `<#${id}>`).join(' ')
    + (ids.length > 10 ? ` +${ids.length - 10} more` : '')
  : 'none listed');

function channelsView(ctx) {
  if (!ctx.guildId) return noGuildView('channels', 'Channels', 'channel allowlist');
  const access = accessOf(ctx);
  const conflicts = conflictsFor(ctx);
  const listed = [
    ...access.text.map((id) => ({ kind: 'text', id })),
    ...access.voice.map((id) => ({ kind: 'voice', id }))
  ];
  const rows = [
    [categorySelect('channels')],
    [
      btn('cfg:channels:mode', `Mode: ${access.mode}`,
        access.mode === 'allowlist' ? 'success' : 'secondary'),
      btn('cfg:channels:clear', 'Clear lists', 'secondary', !listed.length),
      btn('cfg:page:channels:remove', 'Remove listed', 'secondary', !listed.length),
      btn('cfg:page:main', 'Back')
    ],
    [channelSelect('cfg:channels:add:text', 'Allow a text channel', ['text'])],
    [channelSelect('cfg:channels:add:voice', 'Allow a voice channel', ['voice', 'stage'])],
    [channelSelect('cfg:channels:blacklist', 'Blacklist a channel (bots never act there)', ['text', 'voice', 'stage'])]
  ];
  if (access.blacklist.length) {
    rows.push([select('cfg:channels:unblacklist', 'Unblacklist a channel',
      access.blacklist.slice(0, 25).map((id) => ({
        label: `#${id}`, value: id
      })))]);
  }
  if (listed.length) {
    rows.push([select('cfg:channels:remove', 'Remove a listed channel',
      listed.slice(0, 25).map(({ kind, id }) => ({
        label: `#${id} (${kind})`, value: `${kind}:${id}`
      })))]);
  }
  return {
    page: 'channels',
    title: 'Channels',
    description: access.mode === 'allowlist'
      ? 'Allowlist mode: bots only act in the listed channels. DMs always work.'
      : 'All channels allowed. Lists below stay inert until mode is allowlist.',
    fields: [
      { name: 'Mode', value: access.mode, inline: true },
      { name: 'Access', value: describeChannelAccess(access), inline: false },
      { name: 'Text allowed', value: mentionList(access.text), inline: false },
      { name: 'Voice allowed', value: mentionList(access.voice), inline: false },
      { name: 'Blacklisted', value: mentionList(access.blacklist), inline: false },
      ...(conflicts.length
        ? [{ name: 'Conflicts', value: conflicts.slice(0, 6).join('\n'), inline: false }]
        : [{ name: 'Conflicts', value: 'none', inline: true }])
    ],
    rows
  };
}

function channelsRemoveView(ctx) {
  if (!ctx.guildId) return noGuildView('channels', 'Channels', 'channel allowlist');
  const access = accessOf(ctx);
  const rows = [[categorySelect('channels')]];
  if (access.text.length) {
    rows.push([select('cfg:channels:remove:text', 'Remove a text channel',
      access.text.slice(0, 25).map((id) => ({ label: `#${id}`, value: id })))]);
  }
  if (access.voice.length) {
    rows.push([select('cfg:channels:remove:voice', 'Remove a voice channel',
      access.voice.slice(0, 25).map((id) => ({ label: `#${id}`, value: id })))]);
  }
  rows.push([
    btn('cfg:channels:clear', 'Clear lists', 'secondary',
      !access.text.length && !access.voice.length),
    btn('cfg:page:channels', 'Back')
  ]);
  return {
    page: 'channels:remove',
    title: 'Channels — remove',
    description: 'Pick a listed channel to remove it. Mode does not change.',
    fields: [
      { name: 'Mode', value: access.mode, inline: true },
      { name: 'Text allowed', value: mentionList(access.text), inline: false },
      { name: 'Voice allowed', value: mentionList(access.voice), inline: false }
    ],
    rows
  };
}

function voiceView(ctx) {
  const g = guild(ctx);
  const aj = g.autoJoin;
  const jtc = g.jtc;
  const groups = listGroups(ctx.state, ctx.guildId ?? null);
  const jtcGroup = jtc?.groupName ? getGroup(ctx.state, jtc.groupName, ctx.guildId ?? null) : null;
  const leaderId = jtcGroup ? leaderOf(jtcGroup) : null;
  const warnings = [
    allowWarning(ctx, jtc?.channelId, 'voice', 'jtc lobby'),
    allowWarning(ctx, aj?.channelId, 'voice', 'autojoin channel')
  ].filter(Boolean);
  return {
    page: 'voice',
    title: 'Voice',
    description: 'Autojoin keeps a group in a VC; join-to-create spawns a temp VC + group when someone joins the lobby.'
      + (warnings.length ? `\n${warnings.join('\n')}` : ''),
    fields: [
      { name: 'Autojoin', value: aj?.channelId ? `<#${aj.channelId}> · ${aj.min ?? 3}-${aj.max ?? 8} bots` : 'off', inline: true },
      { name: 'Join-to-create', value: jtc?.channelId ? `<#${jtc.channelId}> · group ${jtc.min ?? 3}-${jtc.max ?? 5}` : 'not set', inline: true },
      {
        name: 'JTC group',
        value: jtc?.groupName
          ? `${jtc.groupName}${leaderId ? ` · leader ${botName(ctx, leaderId)}` : ''}`
          : 'none (any bots)',
        inline: true
      },
      { name: 'Ears (listen)', value: `${ctx.extras?.listeners ?? 0} bot(s) set`, inline: true },
      { name: 'In voice now', value: String(ctx.extras?.inVoice ?? 0), inline: true },
      { name: 'Bot voices', value: 'per-bot TTS preset/pitch/rate: Personality → bot → Voice', inline: false },
      ...(warnings.length
        ? [{ name: 'Allowlist', value: warnings.join('\n'), inline: false }] : [])
    ],
    rows: [
      [categorySelect('voice')],
      [channelSelect('cfg:voice:autojoin', 'Set autojoin voice channel', ['voice', 'stage'])],
      [channelSelect('cfg:voice:jtc', 'Set join-to-create lobby', ['voice'])],
      [select('cfg:voice:jtcGroup',
        `JTC group: ${jtc?.groupName ?? 'none'}`,
        [
          { label: 'none', value: 'none', description: 'any bots fill the temp VC', default: !jtc?.groupName },
          ...groups.slice(0, 24).map((group) => ({
            label: group.name, value: group.name,
            description: `${group.memberIds.length} bot(s) · leader ${botName(ctx, leaderOf(group))}`,
            default: jtc?.groupName === group.name
          }))
        ])],
      [
        btn('cfg:voice:autojoin:off', 'Autojoin off', 'secondary', !aj),
        btn('cfg:voice:jtc:off', 'JTC off', 'secondary', !jtc),
        btn('cfg:voice:listen:all', 'Ears: all on'),
        btn('cfg:voice:listen:off', 'Ears: off'),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

function presenceView(ctx) {
  const s = ctx.state;
  const guardOff = s.scheduleForceOff === true;
  const scheduleLines = (ctx.records ?? []).slice(0, 12).map((rec) =>
    `${rec.displayName ?? rec.label} — ${describeSchedule(rec)}`
    + `${rec.schedule ? ` [${formatSchedule(rec.schedule)}]` : ''}`);
  return {
    page: 'presence',
    title: 'Presence',
    description: ctx.extras?.aliveSummary
      ?? 'Rotating statuses + staggered sleep schedule with night watch.',
    fields: [
      { name: 'Statuses', value: `${toggleGlyph(s.presenceEnabled !== false)} ${s.presenceEnabled !== false ? 'rotating' : 'off'}`, inline: true },
      { name: 'Sleep', value: `${toggleGlyph(s.sleepEnabled !== false)} ${s.sleepEnabled !== false ? 'on' : 'off'}`, inline: true },
      { name: 'Awake', value: String(ctx.extras?.awake ?? '—'), inline: true },
      { name: 'Schedule guard', value: guardOff
        ? '⚪ off — everybody off duty stays off (no night-watch draft)'
        : '🟢 on — night watch drafts if every bot is off duty', inline: false },
      { name: 'Bot schedules', value: (scheduleLines.length
        ? scheduleLines.join('\n')
        : 'no bots yet — set one with !schedule <bot> 18-2').slice(0, 1024), inline: false }
    ],
    rows: [
      [categorySelect('presence')],
      [
        toggleBtn('cfg:global:presenceEnabled', s.presenceEnabled !== false, 'Statuses'),
        toggleBtn('cfg:global:sleepEnabled', s.sleepEnabled !== false, 'Sleep'),
        toggleBtn('cfg:global:scheduleForceOff', guardOff, 'Guard off'),
        btn('cfg:effect:shufflePresence', 'Shuffle statuses'),
        btn('cfg:effect:wakeAll', 'Wake all')
      ],
      backRow()
    ]
  };
}

function welcomeView(ctx) {
  const w = guild(ctx).welcome ?? { enabled: true, channelId: null };
  const warning = allowWarning(ctx, w.channelId, 'text', 'welcome channel');
  return {
    page: 'welcome',
    title: 'Welcome squad',
    description: 'Greets new members by name with a hook question. Joins are batched, raid-safe.'
      + (warning ? `\n${warning}.` : ''),
    fields: [
      { name: 'Enabled', value: `${toggleGlyph(w.enabled !== false)} ${w.enabled !== false ? 'on' : 'off'}`, inline: true },
      { name: 'Channel', value: w.channelId ? `<#${w.channelId}>` : 'system channel (default)', inline: true },
      ...(warning ? [{ name: 'Allowlist', value: warning, inline: false }] : [])
    ],
    rows: [
      [categorySelect('welcome')],
      [channelSelect('cfg:welcome:channel', 'Pin welcome channel', ['text'])],
      [
        toggleBtn('cfg:welcome:toggle', w.enabled !== false, 'Welcome'),
        btn('cfg:welcome:reset', 'Reset channel'),
        btn('cfg:effect:welcomeTest', 'Preview welcome')
      ],
      backRow()
    ]
  };
}

function packView(ctx) {
  return {
    page: 'pack',
    title: 'Pack & Games',
    description: 'Anyone can say `jarvis pack me`, `jarvis debate <topic>`, `jarvis poll <a> or <b>`. Pack escalates to brutal; stop/uncle ends it.',
    fields: [
      { name: 'Packs running', value: String(ctx.extras?.packs ?? 0), inline: true },
      { name: 'Games running', value: String(ctx.extras?.games ?? 0), inline: true },
      { name: 'Convos running', value: String(ctx.extras?.convos ?? 0), inline: true },
      { name: 'Live trends', value: String(ctx.state.trends?.length ?? 0), inline: true }
    ],
    rows: [
      [categorySelect('pack')],
      [
        btn('cfg:effect:stopConvo', 'Stop convo here'),
        btn('cfg:effect:stopGames', 'Stop games here')
      ],
      backRow()
    ]
  };
}

const ACTIVE_HOUR_CHOICES = [
  ['always', 'Always active', null],
  ['8-23', '08:00 - 23:00', { start: 8, end: 23 }],
  ['12-2', '12:00 - 02:00', { start: 12, end: 2 }],
  ['18-2', '18:00 - 02:00', { start: 18, end: 2 }],
  ['9-17', '09:00 - 17:00', { start: 9, end: 17 }]
];

function automationView(ctx) {
  const a = normalizeAutomation(ctx.state.automation);
  const hours = a.activeHours
    ? `${String(a.activeHours.start).padStart(2, '0')}:00 - ${String(a.activeHours.end).padStart(2, '0')}:00`
    : 'always';
  const off = systemsOff(ctx.state);
  return {
    page: 'automation',
    title: 'Automation',
    description: 'How the army runs itself. Active hours gate proactive stuff only — people can always talk to bots.',
    fields: [
      { name: 'Auto mode', value: `${toggleGlyph(a.autoMode)} ${a.autoMode ? 'on' : 'off'}`, inline: true },
      { name: 'Active hours', value: hours, inline: true },
      { name: 'Dead-chat revival', value: `${toggleGlyph(a.revival)} ${a.revival ? 'on' : 'off'}`, inline: true },
      { name: 'Banter frequency', value: `${a.banterScale}x`, inline: true },
      { name: 'Welcome', value: guild(ctx).welcome?.enabled === false ? 'off' : 'on', inline: true },
      { name: 'Sleep / statuses', value: `${ctx.state.sleepEnabled !== false ? 'sleep on' : 'sleep off'} · ${ctx.state.presenceEnabled !== false ? 'statuses on' : 'statuses off'}`, inline: true },
      { name: 'Systems off', value: off.length ? off.join(', ') : 'none', inline: false }
    ],
    rows: [
      [categorySelect('automation')],
      [
        toggleBtn('cfg:auto:autoMode', a.autoMode, 'Auto mode'),
        toggleBtn('cfg:auto:revival', a.revival, 'Revival'),
        btn('cfg:preset:auto:global', 'Apply auto bundle', 'primary'),
        btn('cfg:page:systems', 'Systems')
      ],
      [select('cfg:auto:activeHours', `Active hours: ${hours}`,
        ACTIVE_HOUR_CHOICES.map(([value, label]) => ({ label, value })))],
      [select('cfg:auto:banterScale', `Banter frequency: ${a.banterScale}x`,
        [0.25, 0.5, 1, 2, 3].map((v) => ({ label: `${v}x`, value: String(v) })))],
      backRow()
    ]
  };
}

function groupsView(ctx) {
  const groups = listGroups(ctx.state, ctx.guildId ?? null);
  return {
    page: 'groups',
    title: 'Groups',
    description: groups.length
      ? 'Squads with their own settings + automation. Pick one to configure.'
      : 'No groups yet. Create one: `!group create <name> <bot1> <bot2>...`',
    fields: groups.slice(0, 12).map((g) => ({
      name: g.name,
      value: describeGroup(g, ctx.records ?? []).replace(`${g.name} — `, ''),
      inline: false
    })),
    rows: [
      [categorySelect('groups')],
      ...(groups.length
        ? [[select('cfg:group:open', 'Configure a group',
            groups.slice(0, 25).map((g) => ({
              label: g.name, value: g.name,
              description: `${g.memberIds.length} bot(s) · leader ${botName(ctx, leaderOf(g))}`
            })))]]
        : []),
      backRow()
    ]
  };
}

// Group restriction / home / VC channels vs the guild allowlist.
function groupConflicts(ctx, group) {
  const warnings = [];
  const access = ctx.guildId
    ? normalizeChannelAccess(guild(ctx).channelAccess) : null;
  const restricted = group.settings.channels ?? { text: [], voice: [] };
  if (access?.mode === 'allowlist') {
    for (const id of restricted.text) {
      if (!channelAllowed(access, id, 'text')) {
        warnings.push(`restricted text <#${id}> is not in the guild allowlist`);
      }
    }
    for (const id of restricted.voice) {
      if (!channelAllowed(access, id, 'voice')) {
        warnings.push(`restricted voice <#${id}> is not in the guild allowlist`);
      }
    }
  }
  const home = group.settings.homeChannelId;
  if (home) {
    const w = allowWarning(ctx, home, 'text', 'home channel');
    if (w) warnings.push(w);
    if (restricted.text.length && !restricted.text.includes(String(home))) {
      warnings.push(`home channel <#${home}> is outside the group text restriction`);
    }
  }
  const vc = group.settings.vcChannelId;
  if (vc) {
    const w = allowWarning(ctx, vc, 'voice', 'vc channel');
    if (w) warnings.push(w);
    if (restricted.voice.length && !restricted.voice.includes(String(vc))) {
      warnings.push(`vc channel <#${vc}> is outside the group voice restriction`);
    }
  }
  return warnings;
}

function groupView(ctx, name) {
  const group = getGroup(ctx.state, name, ctx.guildId ?? null);
  if (!group) return groupsView(ctx);
  const s = group.settings;
  const leaderId = leaderOf(group);
  const restricted = s.channels ?? { text: [], voice: [] };
  const conflicts = groupConflicts(ctx, group);
  const rows = [
    GROUP_AUTOMATION_KEYS.map((key) => toggleBtn(
      `cfg:gtgl:${group.name}:${key}`, group.automation[key],
      { autoBanter: 'Auto-banter', autoJoinVc: 'Auto-join VC', welcomeDuty: 'Welcome duty', repeatDuty: 'Repeat duty' }[key]
    ))
  ];
  if (group.memberIds.length) {
    rows.push([select(`cfg:gleader:${group.name}`,
      `Leader: ${botName(ctx, leaderId)}`,
      group.memberIds.slice(0, 25).map((id) => ({
        label: botName(ctx, id), value: id,
        description: id === leaderId ? 'current leader' : 'make leader',
        default: id === leaderId
      })))]);
  }
  rows.push(
    [select(`cfg:gset:${group.name}:vibe`, `Vibe: ${s.vibe ?? 'inherit'}`,
      ['chill', 'normal', 'chaotic'].map((v) => ({ label: v, value: v })))],
    [channelSelect(`cfg:gchan:${group.name}:home`, 'Set home channel (auto-banter)', ['text'])],
    [
      btn(`cfg:geffect:${group.name}:summon`, 'Summon to my VC'),
      btn(`cfg:geffect:${group.name}:convo`, 'Group convo here'),
      toggleBtn(`cfg:gtgl:${group.name}:sleepExempt`, Boolean(s.sleepExempt), 'Sleep exempt'),
      btn(`cfg:page:group:${group.name}:channels`, 'Channels'),
      btn('cfg:page:groups', 'Back')
    ]
  );
  return {
    page: `group:${group.name}`,
    title: `Group: ${group.name}`,
    description: describeGroup(group, ctx.records ?? []),
    fields: [
      { name: 'Leader', value: leaderId ? botName(ctx, leaderId) : 'none', inline: true },
      { name: 'Members', value: group.memberIds.map((id) => botName(ctx, id)).join(', ') || 'no bots', inline: false },
      { name: 'Vibe', value: s.vibe ?? 'inherit', inline: true },
      { name: 'Speed', value: s.speed != null ? speedLabel(s.speed) : 'inherit', inline: true },
      { name: 'Niche', value: s.niche ?? '—', inline: true },
      { name: 'Home channel', value: s.homeChannelId ? `<#${s.homeChannelId}>` : '—', inline: true },
      { name: 'VC channel', value: s.vcChannelId ? `<#${s.vcChannelId}>` : '—', inline: true },
      { name: 'Sleep exempt', value: s.sleepExempt ? 'yes' : 'no', inline: true },
      {
        name: 'Channel restriction',
        value: restricted.text.length || restricted.voice.length
          ? `text ${mentionList(restricted.text)} · voice ${mentionList(restricted.voice)}`
          : 'none (guild allowlist only)',
        inline: false
      },
      ...(conflicts.length
        ? [{ name: 'Conflicts', value: conflicts.slice(0, 6).join('\n'), inline: false }]
        : [])
    ],
    rows: rows.slice(0, 5)
  };
}

function groupChannelsView(ctx, name) {
  const group = getGroup(ctx.state, name, ctx.guildId ?? null);
  if (!group) return groupsView(ctx);
  const s = group.settings;
  const restricted = s.channels ?? { text: [], voice: [] };
  const conflicts = groupConflicts(ctx, group);
  return {
    page: `group:${group.name}:channels`,
    title: `Group: ${group.name} — channels`,
    description: 'Restrictions narrow where this group may act, on top of the guild allowlist. Empty list = no restriction for that kind.',
    fields: [
      { name: 'Leader', value: botName(ctx, leaderOf(group)), inline: true },
      { name: 'Text restriction', value: mentionList(restricted.text), inline: false },
      { name: 'Voice restriction', value: mentionList(restricted.voice), inline: false },
      { name: 'Home channel', value: s.homeChannelId ? `<#${s.homeChannelId}>` : '—', inline: true },
      { name: 'VC channel', value: s.vcChannelId ? `<#${s.vcChannelId}>` : '—', inline: true },
      ...(conflicts.length
        ? [{ name: 'Conflicts', value: conflicts.slice(0, 6).join('\n'), inline: false }]
        : [{ name: 'Conflicts', value: 'none', inline: true }])
    ],
    rows: [
      [channelSelect(`cfg:gchannels:${group.name}:text`, 'Add a text channel to the restriction', ['text'])],
      [channelSelect(`cfg:gchannels:${group.name}:voice`, 'Add a voice channel to the restriction', ['voice', 'stage'])],
      [channelSelect(`cfg:gchan:${group.name}:home`, 'Set home channel (auto-banter)', ['text'])],
      [channelSelect(`cfg:gchan:${group.name}:vc`, 'Set VC channel (auto-join)', ['voice'])],
      [
        btn(`cfg:gchannels:${group.name}:clear`, 'Clear restrictions', 'secondary',
          !restricted.text.length && !restricted.voice.length),
        btn(`cfg:page:group:${group.name}`, 'Back')
      ]
    ]
  };
}

// --- personality -----------------------------------------------------

const TRAIT_LEVELS = {
  mean: { low: 0.15, med: 0.5, high: 0.85 },
  slang: { low: 0.15, med: 0.5, high: 0.85 },
  profanity: { low: 0.05, med: 0.35, high: 0.8 },
  energy: { low: 0.2, med: 0.5, high: 0.9 },
  emoji: { low: 0, med: 0.04, high: 0.12 },
  opinion: { low: 0.2, med: 0.5, high: 0.9 }
};
const PANEL_TRAITS = Object.keys(TRAIT_LEVELS);

const botSelect = (ctx, selectedId = null) => select(
  'cfg:personality:open', 'Pick a bot',
  (ctx.records ?? []).slice(0, 25).map((rec) => ({
    label: rec.displayName ?? rec.label ?? String(rec.id),
    value: String(rec.id),
    description: personalityFor(rec).archetypeLabel,
    default: String(rec.id) === String(selectedId)
  })));

function personalityListView(ctx) {
  const records = ctx.records ?? [];
  const candidates = slangCandidates(ctx.state,
    { all: true, limit: 25, guildId: ctx.guildId ?? null });
  return {
    page: 'personality',
    title: 'Personality',
    description: records.length
      ? 'Pick a bot to set archetype, traits and style. Slang candidates and bot relationships live here too.'
      : 'No bots in the pool yet.',
    fields: [
      ...records.slice(0, 12).map((rec) => ({
        name: rec.displayName ?? rec.label ?? String(rec.id),
        value: describePersonality(rec),
        inline: false
      })),
      {
        name: 'Slang',
        value: `${candidates.length} candidate(s) · ${approvedSlang(ctx.state, ctx.guildId ?? null).length} approved · learning ${systemEnabled(ctx.state, 'slangLearning') ? 'on' : 'off'}`,
        inline: false
      }
    ].slice(0, 25),
    rows: [
      [categorySelect('personality')],
      ...(records.length ? [[botSelect(ctx)]] : []),
      [
        btn('cfg:page:slang', 'Slang candidates'),
        btn('cfg:page:relationships', 'Relationships'),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

function personalityView(ctx, botId) {
  const rec = (ctx.records ?? []).find((r) => String(r.id) === String(botId));
  if (!rec) return personalityListView(ctx);
  const drift = driftFor(ctx.state, rec.id);
  const cleanDrift = Object.fromEntries(
    Object.entries(drift).filter(([k, v]) => k !== 'nicheWeights'
      && Number.isFinite(v) && Math.round(v * 1000) !== 0));
  const profile = personalityFor(Object.keys(cleanDrift).length
    ? { ...rec, personality: { ...(rec.personality ?? {}), drift: cleanDrift } }
    : rec);
  const mood = moodFor(ctx.state, rec.id);
  let goal = null;
  try { goal = goalFor(ctx.state, rec); } catch { goal = null; }
  const { rivals, allies } = rivalsOf(ctx.state, rec.id,
    { records: ctx.records, limit: 3 });
  const relLine = (rows, key) => rows.length
    ? rows.map((r) => `${botName(ctx, r.botId)} (${key} ${Number(r[key]).toFixed(2)})`).join(', ')
    : 'none';
  const driftLine = Object.keys(cleanDrift).length
    ? Object.entries(cleanDrift)
      .map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${Number(v).toFixed(2)}`).join(', ')
    : 'none';
  return {
    page: `personality:${rec.id}`,
    title: `Personality: ${rec.displayName ?? rec.label ?? rec.id}`,
    description: describePersonality(profile),
    fields: [
      { name: 'Archetype', value: `${profile.archetypeLabel} — ${profile.blurb}`, inline: false },
      {
        name: 'Traits',
        value: PANEL_TRAITS.map((t) => `${t} ${pct(profile[t])}`).join(' · '),
        inline: false
      },
      {
        name: 'Style',
        value: `${profile.typing} · ${profile.length} · ${profile.humor} humor · ${profile.role}`,
        inline: false
      },
      {
        name: 'Mood / goal',
        value: `${mood.mood}${mood.intensity ? ` (${pct(mood.intensity)})` : ''} · goal: ${goal ? describeGoal(goal) : 'none'}${goal?.done ? ' (done)' : ''}`,
        inline: false
      },
      { name: 'Drift', value: driftLine, inline: true },
      { name: 'Rivals', value: relLine(rivals, 'rivalry'), inline: true },
      { name: 'Allies', value: relLine(allies, 'affinity'), inline: true }
    ],
    rows: [
      [categorySelect('personality')],
      [botSelect(ctx, rec.id)],
      [select(`cfg:personality:archetype:${rec.id}`,
        `Archetype: ${profile.archetypeLabel}`,
        ARCHETYPES.map((a) => ({
          label: a.label, value: a.id, description: a.blurb,
          default: a.id === profile.archetype
        })))],
      // One compact select for all six numeric traits (18 options):
      // six separate trait selects cannot fit the 5-row limit.
      [select(`cfg:personality:trait:${rec.id}`,
        'Set a trait (low / med / high)',
        PANEL_TRAITS.flatMap((trait) => ['low', 'med', 'high'].map((level) => ({
          label: `${trait}: ${level}`,
          value: `${trait}:${level}`,
          description: `now ${pct(profile[trait])} → ${pct(TRAIT_LEVELS[trait][level])}`
        }))))],
      [
        btn(`cfg:personality:reroll:${rec.id}`, 'Reroll'),
        btn(`cfg:page:personality:${rec.id}:style`, 'Style'),
        btn(`cfg:page:personality:${rec.id}:voice`, 'Voice'),
        btn(`cfg:page:relationships:${rec.id}`, 'Relationships'),
        btn('cfg:page:personality', 'Back')
      ]
    ]
  };
}

function personalityStyleView(ctx, botId) {
  const rec = (ctx.records ?? []).find((r) => String(r.id) === String(botId));
  if (!rec) return personalityListView(ctx);
  const profile = personalityFor(rec);
  const styleSelect = (trait, label, values, current) => [select(
    `cfg:personality:style:${rec.id}:${trait}`, `${label}: ${current}`,
    values.map((v) => ({ label: v, value: v, default: v === current })))];
  return {
    page: `personality:${rec.id}:style`,
    title: `Personality: ${rec.displayName ?? rec.label ?? rec.id} — style`,
    description: describePersonality(profile),
    fields: [
      { name: 'Typing', value: profile.typing, inline: true },
      { name: 'Length', value: profile.length, inline: true },
      { name: 'Humor', value: profile.humor, inline: true },
      { name: 'Role', value: profile.role, inline: true }
    ],
    rows: [
      styleSelect('typing', 'Typing', TYPING_STYLES, profile.typing),
      styleSelect('length', 'Length', LENGTHS, profile.length),
      styleSelect('humor', 'Humor', HUMOR_STYLES, profile.humor),
      styleSelect('role', 'Role', BANTER_ROLES, profile.role),
      [
        btn(`cfg:personality:reroll:${rec.id}`, 'Reroll'),
        btn(`cfg:page:personality:${rec.id}:voice`, 'Voice'),
        btn(`cfg:page:personality:${rec.id}`, 'Back')
      ]
    ]
  };
}

// Per-bot TTS voice (voice-profile.js): preset + pitch/rate, plus
// the channel speak-replies toggle. Subpage of personality, so no
// category row — bot/preset/pitch/rate selects + buttons = 5 rows.
const VOICE_LEVELS = {
  pitch: { low: 0.8, normal: 1, high: 1.25 },
  rate: { low: 0.85, normal: 1, high: 1.2 }
};

function personalityVoiceView(ctx, botId) {
  const rec = (ctx.records ?? []).find((r) => String(r.id) === String(botId));
  if (!rec) return personalityListView(ctx);
  const profile = voiceProfileFor(rec);
  const speak = ctx.channelId ? setting(ctx, 'speakReplies') : false;
  const levelSelect = (trait, label) => [select(
    `cfg:voice:${trait}:${rec.id}`,
    `${label}: ${Number(profile[trait]).toFixed(2)}x`,
    Object.entries(VOICE_LEVELS[trait]).map(([level, value]) => ({
      label: `${level} (${value}x)`, value: level,
      default: Math.abs(profile[trait] - value) < 0.001
    })))];
  return {
    page: `personality:${rec.id}:voice`,
    title: `Voice: ${rec.displayName ?? rec.label ?? rec.id}`,
    description: describeVoiceProfile(rec),
    fields: [
      {
        name: 'Preset',
        value: `${profile.preset} — ${VOICE_PRESETS[profile.preset]?.description ?? ''}`,
        inline: false
      },
      { name: 'Pitch', value: `${Number(profile.pitch).toFixed(2)}x`, inline: true },
      { name: 'Rate', value: `${Number(profile.rate).toFixed(2)}x`, inline: true },
      { name: 'Lang / variant', value: `${profile.lang} / ${profile.variant}`, inline: true },
      {
        name: 'Speak replies',
        value: ctx.channelId
          ? `${speak ? 'on' : 'off'} in <#${ctx.channelId}>`
          : 'per-channel — open in a server channel',
        inline: false
      }
    ],
    rows: [
      [select('cfg:voice:open', 'Pick a bot',
        (ctx.records ?? []).slice(0, 25).map((r) => ({
          label: r.displayName ?? r.label ?? String(r.id),
          value: String(r.id),
          description: voiceProfileFor(r).preset,
          default: String(r.id) === String(rec.id)
        })))],
      [select(`cfg:voice:preset:${rec.id}`, `Preset: ${profile.preset}`,
        Object.entries(VOICE_PRESETS).map(([id, preset]) => ({
          label: id, value: id, description: preset.description,
          default: id === profile.preset
        })))],
      levelSelect('pitch', 'Pitch'),
      levelSelect('rate', 'Rate'),
      [
        btn(`cfg:voice:speak:${rec.id}`,
          `Speak replies: ${speak ? 'On' : 'Off'}`,
          speak ? 'success' : 'secondary', !ctx.channelId),
        btn('cfg:page:slang', 'Slang'),
        btn(`cfg:page:personality:${rec.id}`, 'Back')
      ]
    ]
  };
}

function slangView(ctx) {
  const candidates = slangCandidates(ctx.state,
    { all: true, limit: 25, guildId: ctx.guildId ?? null });
  const approved = approvedSlang(ctx.state, ctx.guildId ?? null);
  const top = candidates[0] ?? null;
  const rows = [[categorySelect('personality')]];
  if (candidates.length) {
    const options = candidates.map((c) => ({
      label: c.phrase.slice(0, 100), value: c.phrase.slice(0, 100),
      description: `heard ${c.count}x from ${c.speakerCount} people${c.reviewable ? '' : ' (early)'}`
    }));
    rows.push([select('cfg:slang:approve', 'Approve a slang candidate', options)]);
    rows.push([select('cfg:slang:reject', 'Reject a slang candidate', options)]);
  }
  rows.push([
    btn('cfg:slang:approveTop', top ? `Approve "${top.phrase}"`.slice(0, 80) : 'Approve top',
      'success', !top),
    btn('cfg:slang:rejectTop', top ? `Reject "${top.phrase}"`.slice(0, 80) : 'Reject top',
      'secondary', !top),
    btn('cfg:page:personality', 'Back')
  ]);
  return {
    page: 'slang',
    title: 'Slang candidates',
    description: 'Phrases chat actually says. Nothing enters the vocabulary without approval here.'
      + (systemEnabled(ctx.state, 'slangLearning')
        ? '' : ' Slang learning is off in Systems.'),
    fields: [
      {
        name: 'Candidates',
        value: candidates.length
          ? candidates.slice(0, 10)
            .map((c) => `"${c.phrase}" — ${c.count}x, ${c.speakerCount} people`).join('\n')
          : 'none yet',
        inline: false
      },
      {
        name: 'Approved',
        value: approved.length ? approved.slice(0, 30).join(', ') : 'none',
        inline: false
      },
      { name: 'Learning', value: systemEnabled(ctx.state, 'slangLearning') ? 'on' : 'off', inline: true }
    ],
    rows
  };
}

function relationshipsView(ctx, botId = null) {
  const rec = botId
    ? (ctx.records ?? []).find((r) => String(r.id) === String(botId)) : null;
  const pairs = Object.entries(ctx.state.relationships ?? {})
    .map(([key, e]) => {
      const [a, b] = key.split('|');
      return {
        a, b,
        affinity: Number(e?.affinity) || 0,
        rivalry: Number(e?.rivalry) || 0,
        interactions: Number(e?.interactions) || 0
      };
    })
    .filter((p) => p.a && p.b)
    .sort((x, y) => (Math.abs(y.affinity) + y.rivalry + y.interactions / 100)
      - (Math.abs(x.affinity) + x.rivalry + x.interactions / 100))
    .slice(0, 8);
  const fields = [{
    name: 'Top pairs',
    value: pairs.length
      ? pairs.map((p) => `${botName(ctx, p.a)} / ${botName(ctx, p.b)} — affinity ${p.affinity.toFixed(2)}, rivalry ${p.rivalry.toFixed(2)}, ${p.interactions} interactions`).join('\n')
      : 'no relationships recorded yet',
    inline: false
  }];
  if (rec) {
    const { rivals, allies } = rivalsOf(ctx.state, rec.id,
      { records: ctx.records, limit: 5 });
    fields.push(
      {
        name: `${rec.displayName ?? rec.label ?? rec.id} — rivals`,
        value: rivals.length
          ? rivals.map((r) => `${botName(ctx, r.botId)} (rivalry ${Number(r.rivalry).toFixed(2)})`).join(', ')
          : 'none',
        inline: false
      },
      {
        name: `${rec.displayName ?? rec.label ?? rec.id} — allies`,
        value: allies.length
          ? allies.map((r) => `${botName(ctx, r.botId)} (affinity ${Number(r.affinity).toFixed(2)})`).join(', ')
          : 'none',
        inline: false
      }
    );
  }
  return {
    page: rec ? `relationships:${rec.id}` : 'relationships',
    title: 'Relationships',
    description: 'Bot-to-bot affinity and rivalry, learned from how they treat each other.',
    fields,
    rows: [
      [categorySelect('personality')],
      ...((ctx.records ?? []).length ? [[botSelect(ctx, rec?.id ?? null)]] : []),
      [
        btn('cfg:page:slang', 'Slang'),
        btn(rec ? `cfg:page:personality:${rec.id}` : 'cfg:page:personality', 'Personality'),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

// --- activity / progression / systems --------------------------------

function activityFields(ctx, act) {
  const stats = activityStats(act);
  const analytics = activityAnalytics(act);
  const cfg = act.config;
  const offKinds = INTERVENTION_KINDS.filter((k) => !cfg.interventions[k]);
  const offEvents = EVENT_TYPE_LIST.filter((t) => !act.events.config[t].enabled);
  const systemNote = [
    !systemEnabled(ctx.state, 'activity') ? 'activity system is off (Systems)' : null,
    !systemEnabled(ctx.state, 'events') ? 'events system is off (Systems)' : null
  ].filter(Boolean);
  return { stats, analytics, cfg, offKinds, offEvents, systemNote };
}

function activityView(ctx) {
  if (!ctx.guildId) return noGuildView('activity', 'Activity', 'activity');
  const act = activityOf(ctx);
  const { stats, cfg, offKinds, offEvents, systemNote } = activityFields(ctx, act);
  const analytics = activityAnalytics(act);
  return {
    page: 'activity',
    title: 'Activity',
    description: 'Interventions for dead chat, scheduled events, chaos hour. Picking a kind/event below toggles it.'
      + (systemNote.length ? `\n${systemNote.join(' · ')}.` : ''),
    fields: [
      { name: 'Activity', value: `${toggleGlyph(cfg.enabled)} ${cfg.enabled ? 'on' : 'off'} · scheduler ${cfg.scheduler.enabled ? 'on' : 'off'}`, inline: true },
      { name: 'Events', value: `${toggleGlyph(cfg.events.enabled)} ${cfg.events.enabled ? 'on' : 'off'}`, inline: true },
      {
        name: 'Chaos hour',
        value: `${toggleGlyph(cfg.chaosHour.enabled)} ${cfg.chaosHour.enabled ? 'on' : 'off'} · days ${cfg.chaosHour.days.join(',')} ${cfg.chaosHour.startHour}:00-${cfg.chaosHour.endHour}:00`,
        inline: true
      },
      {
        name: 'Analytics',
        value: `tried ${stats.interventions} · replies ${stats.replies} · reply rate ${pct(stats.replyRate)}`,
        inline: false
      },
      { name: 'Best kind', value: stats.bestKind ?? 'no data yet', inline: true },
      { name: 'Worst kind', value: stats.worstKind ?? 'no data yet', inline: true },
      {
        name: 'Active event',
        value: stats.activeEvent ? EVENT_TYPES[stats.activeEvent.type]?.label ?? stats.activeEvent.type : 'none',
        inline: true
      },
      { name: 'Interventions off', value: offKinds.length ? offKinds.join(', ') : 'none', inline: false },
      { name: 'Events off', value: offEvents.length ? offEvents.join(', ') : 'none', inline: false }
    ],
    rows: [
      [categorySelect('activity')],
      [
        toggleBtn('cfg:activity:tgl:enabled', cfg.enabled, 'Activity'),
        toggleBtn('cfg:activity:tgl:scheduler', cfg.scheduler.enabled, 'Scheduler'),
        toggleBtn('cfg:activity:tgl:events', cfg.events.enabled, 'Events'),
        toggleBtn('cfg:activity:tgl:chaos', cfg.chaosHour.enabled, 'Chaos hour')
      ],
      [select('cfg:activity:intervention', 'Toggle an intervention',
        INTERVENTION_KINDS.map((kind) => ({
          label: `${kind} — ${cfg.interventions[kind] ? 'on' : 'off'}`,
          value: kind,
          description: `tried ${analytics.perKind[kind]?.tried ?? 0} · reply rate ${pct(analytics.perKind[kind]?.replyRate ?? 0)}`
        })))],
      [select('cfg:activity:eventToggle', 'Toggle an event type',
        EVENT_TYPE_LIST.map((type) => ({
          label: `${EVENT_TYPES[type].label} — ${act.events.config[type].enabled ? 'on' : 'off'}`,
          value: type,
          description: EVENT_TYPES[type].description
        })))],
      [
        btn('cfg:page:activity:events', 'Start / end event'),
        btn('cfg:activity:eventEnd', 'End active event', 'secondary', !stats.activeEvent),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

function activityEventsView(ctx) {
  if (!ctx.guildId) return noGuildView('activity', 'Activity', 'activity');
  const act = activityOf(ctx);
  const { stats, cfg, systemNote } = activityFields(ctx, act);
  return {
    page: 'activity:events',
    title: 'Activity — events',
    description: 'Start an event now, toggle event types, or end the running one.'
      + (systemNote.length ? `\n${systemNote.join(' · ')}.` : ''),
    fields: [
      {
        name: 'Active event',
        value: stats.activeEvent ? EVENT_TYPES[stats.activeEvent.type]?.label ?? stats.activeEvent.type : 'none',
        inline: true
      },
      { name: 'Events', value: cfg.events.enabled ? 'on' : 'off', inline: true },
      { name: 'Events run', value: String(stats.eventsRun), inline: true },
      {
        name: 'Chaos hour',
        value: `${cfg.chaosHour.enabled ? 'on' : 'off'} · days ${cfg.chaosHour.days.join(',')} ${cfg.chaosHour.startHour}:00-${cfg.chaosHour.endHour}:00`,
        inline: false
      }
    ],
    rows: [
      [categorySelect('activity')],
      [select('cfg:activity:eventStart', 'Start an event now',
        EVENT_TYPE_LIST.map((type) => ({
          label: EVENT_TYPES[type].label, value: type,
          description: act.events.config[type].enabled
            ? EVENT_TYPES[type].description : 'off — enable it first'
        })))],
      [select('cfg:activity:eventToggle', 'Toggle an event type',
        EVENT_TYPE_LIST.map((type) => ({
          label: `${EVENT_TYPES[type].label} — ${act.events.config[type].enabled ? 'on' : 'off'}`,
          value: type,
          description: EVENT_TYPES[type].description
        })))],
      [
        toggleBtn('cfg:activity:tgl:events', cfg.events.enabled, 'Events'),
        toggleBtn('cfg:activity:tgl:chaos', cfg.chaosHour.enabled, 'Chaos hour'),
        btn('cfg:activity:eventEnd', 'End active event', 'secondary', !stats.activeEvent),
        btn('cfg:page:activity', 'Back')
      ]
    ]
  };
}

function progressionView(ctx) {
  // Stats shown in a server are that server's only.
  const stats = ctx.guildId
    ? (() => {
      const users = Object.entries(ctx.state.progression?.users ?? {})
        .filter(([key]) => key.startsWith(`${ctx.guildId}:`))
        .map(([, u]) => u);
      return {
        users: users.length,
        totalXp: users.reduce((n, u) => n + (Number(u?.xp) || 0), 0),
        totalClout: users.reduce((n, u) => n + (Number(u?.clout) || 0), 0),
        topLevel: users.reduce(
          (n, u) => Math.max(n, Number(u?.level) || 0), 0),
        achievementsUnlocked: users.reduce(
          (n, u) => n + (Array.isArray(u?.achievements)
            ? u.achievements.length : 0), 0)
      };
    })()
    : progressionStats(ctx.state);
  const enabled = systemEnabled(ctx.state, 'progression');
  const board = ctx.guildId
    ? leaderboard(ctx.state, ctx.guildId, { limit: 5 }) : [];
  const onboardingEntries = Object.entries(ctx.state.onboarding ?? {})
    .filter(([key]) => !ctx.guildId || key.startsWith(`${ctx.guildId}:`));
  const stages = {};
  for (const [, rec] of onboardingEntries) {
    const stage = rec?.stage ?? 'new';
    stages[stage] = (stages[stage] ?? 0) + 1;
  }
  let inactive = ctx.extras?.inactiveCount ?? ctx.extras?.inactive ?? null;
  if (inactive === null || inactive === undefined) {
    const cutoff = Date.now() - 7 * 24 * 60 * 60_000;
    inactive = Object.entries(ctx.state.progression?.users ?? {})
      .filter(([key, u]) => (!ctx.guildId || key.startsWith(`${ctx.guildId}:`))
        && Number(u?.lastSeenAt ?? u?.updatedAt ?? 0) > 0
        && Number(u?.lastSeenAt ?? u?.updatedAt ?? 0) < cutoff).length;
  }
  return {
    page: 'progression',
    title: 'Progression',
    description: 'XP, levels and onboarding. No quests, no bets, no proactive DMs — this just tracks people who show up.',
    fields: [
      { name: 'Enabled', value: `${toggleGlyph(enabled)} ${enabled ? 'on' : 'off'}`, inline: true },
      { name: 'Users', value: String(stats.users), inline: true },
      { name: 'Total XP', value: String(stats.totalXp), inline: true },
      { name: 'Top level', value: String(stats.topLevel), inline: true },
      { name: 'Achievements', value: String(stats.achievementsUnlocked), inline: true },
      { name: 'Clout', value: String(stats.totalClout), inline: true },
      {
        name: 'Onboarding',
        value: onboardingEntries.length
          ? Object.entries(stages).map(([s, n]) => `${s} ${n}`).join(' · ')
          : 'none in progress',
        inline: false
      },
      { name: 'Inactive 7d+', value: String(inactive), inline: true },
      {
        name: 'Leaderboard',
        value: !ctx.guildId ? 'per-server — open in a server channel'
          : board.length
            ? board.map((row) => `${row.rank}. ${/^\d+$/.test(row.userId) ? `<@${row.userId}>` : row.userId} — level ${row.level}, ${row.xp} xp`).join('\n')
            : 'no xp yet',
        inline: false
      }
    ],
    rows: [
      [categorySelect('progression')],
      [
        toggleBtn('cfg:progression:tgl', enabled, 'Progression'),
        btn('cfg:page:systems', 'Systems'),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

const SYSTEM_LABELS = {
  activity: 'Activity', events: 'Events', converse: 'Converse',
  advanced: 'Advanced', realism: 'Realism', content: 'Content',
  retention: 'Retention', voiceLife: 'Voice life',
  slangLearning: 'Slang learning', progression: 'Progression',
  engine: 'Engine', religionHelp: 'Religion', freeAi: 'Free AI',
  aiChat: 'AI chat', shareAiKey: 'Share AI key',
  apiWeather: 'Weather APIs', apiFun: 'Fun APIs',
  apiWords: 'Word APIs', apiMoney: 'Money APIs',
  apiKnowledge: 'Knowledge APIs'
};

const compactStats = (obj, keys) => {
  if (!isObj(obj)) return '—';
  const parts = keys
    .filter((k) => obj[k] !== undefined && obj[k] !== null)
    .map((k) => `${k} ${typeof obj[k] === 'object' ? JSON.stringify(obj[k]) : obj[k]}`);
  return parts.length ? parts.join(' · ') : '—';
};

function systemsView(ctx) {
  const systems = normalizeSystems(ctx.state.systems);
  const off = systemsOff(ctx.state);
  let summary = null;
  try {
    summary = analyticsSummary(ctx.state, { guildId: ctx.guildId ?? null });
  } catch { summary = null; }
  const engine = engineLabel(ctx);
  const fields = [
    { name: 'Off', value: off.length ? off.join(', ') : 'none — everything on', inline: false }
  ];
  if (summary) {
    fields.push(
      {
        name: 'Advanced',
        value: compactStats(summary.advanced,
          ['relationships', 'slangApproved', 'slangReviewable', 'activeMoods', 'driftBots', 'channelMemories']),
        inline: false
      },
      {
        name: 'Progression',
        value: compactStats(summary.progression,
          ['users', 'totalXp', 'topLevel', 'achievementsUnlocked', 'onboarding']),
        inline: false
      },
      {
        name: 'Converse',
        value: isObj(summary.converse)
          ? Object.entries(summary.converse)
            .filter(([, v]) => ['number', 'string', 'boolean'].includes(typeof v))
            .slice(0, 6).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'
          : '—',
        inline: false
      },
      {
        name: 'Lore',
        value: `channels ${summary.lore?.channels ?? 0} · people ${summary.lore?.people ?? 0}`,
        inline: true
      },
      {
        name: 'Activity',
        value: summary.activity
          ? `tried ${summary.activity.interventions} · replies ${summary.activity.replies} · best ${summary.activity.bestKind ?? '—'}`
          : 'per-server — open in a server channel',
        inline: false
      }
    );
  }
  if (engine) fields.push({ name: 'Engine', value: String(engine), inline: true });
  const killRow = (keys) => keys.map((key) => toggleBtn(
    `cfg:systems:tgl:${key}`,
    key === 'progression' ? systemEnabled(ctx.state, key) : systems[key],
    SYSTEM_LABELS[key] ?? key));
  return {
    page: 'systems',
    title: 'Systems',
    description: 'Kill switches. Off means that system does nothing until turned back on.',
    fields: fields.slice(0, 25),
    // Discord caps a message at 5 rows x 5 buttons: category
    // select + kill switches chunked by 5 (shareAiKey is not a
    // kill switch and lives on the AI page, so it is excluded),
    // with All on riding the last row. The category select is
    // the way back to other pages.
    rows: (() => {
      const keys = SYSTEM_KEYS.filter((k) => k !== 'shareAiKey');
      const rows = [[categorySelect('systems')]];
      for (let i = 0; i < keys.length; i += 5) {
        rows.push(killRow(keys.slice(i, i + 5)));
      }
      const last = rows[rows.length - 1];
      if (last.length < 5) {
        last.push(btn('cfg:systems:allOn', 'All on', 'primary',
          !off.length));
      }
      return rows.slice(0, 5);
    })()
  };
}

function presetsView(ctx) {
  const builtin = Object.keys(BUILTIN_PRESETS);
  const custom = presetNames(ctx.state, ctx.guildId ?? null)
    .filter((name) => !builtin.includes(name));
  return {
    page: 'presets',
    title: 'Presets',
    description: 'One-tap bundles. Buttons apply channel settings here; the select applies server-wide (this server\'s channels, defaults, welcome, activity).',
    fields: [
      ...builtin.map((name) => ({
        name, value: BUILTIN_PRESETS[name].description, inline: true
      })),
      ...(custom.length
        ? [{ name: 'Your presets', value: custom.join(', '), inline: false }]
        : [])
    ].slice(0, 25),
    rows: [
      [categorySelect('presets')],
      builtin.slice(0, 5).map((n) => btn(`cfg:preset:${n}:channel`, n)),
      builtin.slice(5, 10).map((n) => btn(`cfg:preset:${n}:channel`, n)),
      [select('cfg:preset:global', 'Apply a preset server-wide',
        presetNames(ctx.state, ctx.guildId ?? null).slice(0, 25)
          .map((n) => ({ label: n, value: n })))],
      [
        btn('cfg:preset:save', 'Save current as preset'),
        ...custom.slice(0, 3).map((n) => btn(`cfg:preset:${n}:channel`, n, 'primary')),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

function poolView(ctx) {
  const live = liveCount(ctx);
  const total = ctx.records?.length ?? 0;
  const off = systemsOff(ctx.state);
  return {
    page: 'pool',
    title: 'Pool',
    description: 'Add/remove bots with `/token` (private replies, raw tokens). Rename with `!rename`, pfps with `!pfp`.',
    fields: [
      { name: 'Online', value: `${live}/${total}`, inline: true },
      { name: 'In voice', value: String(ctx.extras?.inVoice ?? 0), inline: true },
      { name: 'Brain', value: ctx.extras?.brain ?? ctx.extras?.engine ?? 'local slang (AI off)', inline: true },
      { name: 'Systems off', value: off.length ? off.join(', ') : 'none', inline: true },
      {
        name: 'Bots',
        value: (ctx.records ?? []).slice(0, 20)
          .map((r) => `${toggleGlyph(isLive(ctx, r.id))} ${r.displayName ?? r.label ?? r.id}`)
          .join('\n') || 'empty',
        inline: false
      }
    ],
    rows: [
      [categorySelect('pool')],
      [
        btn('cfg:effect:wakeAll', 'Wake all'),
        btn('cfg:effect:shufflePresence', 'Shuffle statuses')
      ],
      backRow()
    ]
  };
}

export function buildPanelView(ctx, page = 'main') {
  const c = ensureCtx(ctx);
  let p = typeof page === 'string' && page ? page : 'main';
  // A plain 'personality' build with the panel already sitting on
  // a bot keeps that bot selected (ctx.page carries it).
  if (p === 'personality' && typeof c.page === 'string'
    && c.page.startsWith('personality:')) p = c.page;
  if (p.startsWith('group:')) {
    const rest = p.slice(6);
    if (rest.endsWith(':channels')) {
      return groupChannelsView(c, rest.slice(0, -':channels'.length));
    }
    return groupView(c, rest);
  }
  if (p.startsWith('personality:')) {
    const rest = p.slice('personality:'.length);
    if (rest.endsWith(':style')) {
      return personalityStyleView(c, rest.slice(0, -':style'.length));
    }
    if (rest.endsWith(':voice')) {
      return personalityVoiceView(c, rest.slice(0, -':voice'.length));
    }
    return personalityView(c, rest);
  }
  if (p.startsWith('relationships:')) {
    return relationshipsView(c, p.slice('relationships:'.length));
  }
  switch (p) {
    case 'chat': return chatView(c);
    case 'channels': return channelsView(c);
    case 'channels:remove': return channelsRemoveView(c);
    case 'voice': return voiceView(c);
    case 'personality': return personalityListView(c);
    case 'slang': return slangView(c);
    case 'relationships': return relationshipsView(c);
    case 'activity': return activityView(c);
    case 'activity:events': return activityEventsView(c);
    case 'progression': return progressionView(c);
    case 'systems': return systemsView(c);
    case 'presence': return presenceView(c);
    case 'welcome': return welcomeView(c);
    case 'pack': return packView(c);
    case 'automation': return automationView(c);
    case 'groups': return groupsView(c);
    case 'presets': return presetsView(c);
    case 'pool': return poolView(c);
    default: return mainView(c);
  }
}

// Handle one panel click/select. Mutates state (and bot records
// for personality actions — caller persists both). Returns
// { view, notice, effects, page }. Unknown actions re-render the
// current page with a short notice; missing guild/records are
// handled per action, never thrown on.
export function handlePanelAction(ctx, customId, values = []) {
  const c = ensureCtx(ctx);
  const state = c.state;
  const parts = String(customId ?? '').split(':');
  const effects = [];
  let notice = null;
  let page = typeof c.page === 'string' && c.page ? c.page : 'main';
  const value = Array.isArray(values) ? values[0] : undefined;

  const needChannel = () => {
    if (c.channelId) return true;
    notice = 'that needs a server channel';
    return false;
  };
  const needGuild = (what) => {
    if (c.guildId) return true;
    notice = `${what} is per-server`;
    return false;
  };
  const findBot = (botId) => (c.records ?? [])
    .find((r) => String(r.id) === String(botId)) ?? null;

  if (parts[0] !== 'cfg') {
    const view = buildPanelView(c, page);
    return { view, notice, effects, page: view.page };
  }
  const [, action, ...args] = parts;

  switch (action) {
    case 'page':
      // Select value is a category; button ids carry the full page
      // (which may itself contain colons: group:x:channels).
      page = value ?? (args.length ? args.join(':') : 'main');
      break;

    case 'tgl': { // channel boolean toggle
      if (!needChannel()) { page = 'chat'; break; }
      const key = args[0];
      const next = !setting(c, key);
      setChannelSetting(state, c.channelId, key, next, c.guildId ?? null);
      notice = `${key} ${next ? 'on' : 'off'} here`;
      page = 'chat';
      effects.push('refresh');
      break;
    }
    case 'cycle': { // autoChat / repeatMode cycle buttons
      if (!needChannel()) { page = 'chat'; break; }
      if (args[0] === 'repeatMode') {
        const modes = ['twist', 'exact', 'random', 'off'];
        const curMode = setting(c, 'repeatMode');
        const nextMode = modes[(modes.indexOf(curMode) + 1) % modes.length]
          ?? 'twist';
        setChannelSetting(state, c.channelId, 'repeatMode', nextMode,
          c.guildId ?? null);
        notice = `repeat mode ${nextMode} here`;
        page = 'chat';
        effects.push('refresh');
        break;
      }
      const cur = setting(c, 'autoChat');
      const next = cur === null ? true : cur === true ? false : null;
      setChannelSetting(state, c.channelId, 'autoChat', next, c.guildId ?? null);
      notice = `banter ${autoChatLabel(next).toLowerCase()} here`;
      page = 'chat';
      effects.push('refresh');
      break;
    }
    case 'set': { // channel select setting
      if (!needChannel()) { page = 'chat'; break; }
      const key = args[0];
      const v = setChannelSetting(state, c.channelId, key,
        key === 'speed' && value !== 'instant' ? Number(value) : value,
        c.guildId ?? null);
      notice = v === undefined ? 'could not set that' : `${key} set here`;
      page = 'chat';
      effects.push('refresh');
      break;
    }
    case 'global': { // global toggle (presence/sleep/schedule guard)
      const key = args[0];
      if (key === 'scheduleForceOff') {
        // Not in GLOBAL_SETTINGS (config.js): plain state flag,
        // alive.js reads it as ownerForce. true = guard stands down.
        const next = state.scheduleForceOff !== true;
        state.scheduleForceOff = next;
        notice = next
          ? 'schedule guard off — everybody off duty stays off'
          : 'schedule guard on — night watch drafts if all off duty';
        page = 'presence';
        effects.push('scheduleGuard');
        break;
      }
      const next = state[key] === false;
      setGlobalSetting(state, key, next);
      notice = `${key === 'presenceEnabled' ? 'statuses' : 'sleep'} ${next ? 'on' : 'off'}`;
      page = 'presence';
      effects.push(key === 'presenceEnabled' ? 'presence' : 'sleep');
      break;
    }
    case 'auto': {
      const key = args[0];
      const a = normalizeAutomation(state.automation);
      if (key === 'activeHours') {
        const choice = ACTIVE_HOUR_CHOICES.find(([v]) => v === value);
        a.activeHours = choice ? choice[2] : null;
        notice = `active hours: ${choice?.[1] ?? 'always'}`;
      } else if (key === 'banterScale') {
        a.banterScale = Number(value) || 1;
        notice = `banter frequency ${a.banterScale}x`;
      } else if (key === 'autoMode' || key === 'revival') {
        a[key] = !a[key];
        notice = `${key} ${a[key] ? 'on' : 'off'}`;
      } else {
        notice = 'unknown automation setting';
        page = 'automation';
        break;
      }
      state.automation = normalizeAutomation(a);
      page = 'automation';
      effects.push('refresh');
      break;
    }
    case 'preset': {
      if (args[0] === 'save') {
        let n = 1;
        while (state.customPresets[`custom-${n}`]) n++;
        const saved = saveCustomPreset(state, `custom-${n}`, c);
        notice = saved.ok
          ? `saved current settings as preset ${saved.name} (!preset load ${saved.name})`
          : saved.error;
        page = 'presets';
        break;
      }
      if (args[0] === 'global') { // select: value is preset name
        // From inside a server, "server-wide" means THIS server
        // (guild scope) — never army-wide systems/automation or
        // other servers' channels. DM panel keeps global scope.
        const scope = c.guildId ? 'guild' : 'global';
        const result = applyPreset(state, value, scope, c);
        notice = result.ok ? `preset ${result.name} applied server-wide` : result.error;
        page = 'presets';
        if (result.ok) {
          effects.push('refresh', 'activityChanged');
          if (scope === 'global') {
            effects.push('presence', 'sleep', 'systemsChanged',
              'progressionChanged');
          }
        }
        break;
      }
      const [name, rawScope] = args;
      const scope = rawScope === 'global' && c.guildId
        ? 'guild' : rawScope;
      if (scope === 'channel' && !needChannel()) { page = 'presets'; break; }
      const result = applyPreset(state, name, scope ?? 'channel', c);
      notice = result.ok
        ? `preset ${result.name} applied ${scope === 'guild' || scope === 'global' ? 'server-wide' : 'here'}`
        : result.error;
      page = scope === 'global' && name === 'auto' ? 'automation' : 'presets';
      if (result.ok) {
        effects.push('refresh');
        if (scope === 'guild') effects.push('activityChanged');
        if (scope === 'global') {
          effects.push('presence', 'sleep', 'systemsChanged',
            'activityChanged', 'progressionChanged');
        }
      }
      break;
    }
    case 'channels': {
      page = 'channels';
      if (!needGuild('channel allowlist')) break;
      const g = guildOf(c, true);
      g.channelAccess = normalizeChannelAccess(g.channelAccess);
      const [kind, sub] = args;
      if (kind === 'mode') {
        const target = sub === 'all' || sub === 'allowlist'
          ? sub
          : (g.channelAccess.mode === 'allowlist' ? 'all' : 'allowlist');
        setChannelMode(g.channelAccess, target);
        notice = target === 'allowlist'
          ? (g.channelAccess.text.length || g.channelAccess.voice.length
            ? 'allowlist on — only listed channels'
            : 'allowlist on — nothing allowed until you add channels')
          : 'all channels allowed';
      } else if (kind === 'add' && (sub === 'text' || sub === 'voice')) {
        if (!value) { notice = 'pick a channel first'; break; }
        allowChannel(g.channelAccess, value, sub);
        notice = `${sub} channel allowed`;
      } else if (kind === 'remove') {
        // cfg:channels:remove value "text:<id>" (combined select),
        // or cfg:channels:remove:text|voice value "<id>".
        let removeKind = sub;
        let removeId = value;
        if (!removeKind && typeof value === 'string' && value.includes(':')) {
          [removeKind, removeId] = value.split(/:(.+)/).filter(Boolean);
          page = 'channels';
        } else {
          page = 'channels:remove';
        }
        if ((removeKind !== 'text' && removeKind !== 'voice') || !removeId) {
          notice = 'pick a listed channel first';
          break;
        }
        denyChannel(g.channelAccess, removeId, removeKind);
        notice = `${removeKind} channel removed`;
      } else if (kind === 'blacklist') {
        if (!value) { notice = 'pick a channel first'; break; }
        blacklistChannel(g.channelAccess, value);
        notice = 'channel blacklisted — bots will never act there';
      } else if (kind === 'unblacklist') {
        if (!value) { notice = 'pick a blacklisted channel first'; break; }
        unblacklistChannel(g.channelAccess, value);
        notice = 'channel unblacklisted';
      } else if (kind === 'clear') {
        clearChannelAccess(g.channelAccess);
        notice = g.channelAccess.mode === 'allowlist'
          ? 'lists cleared — allowlist still on, nothing allowed'
          : 'lists cleared';
      } else {
        notice = 'unknown channels action';
        break;
      }
      effects.push('channelsChanged', 'refresh');
      break;
    }
    case 'voice': {
      const [kind, sub] = args;
      // Per-bot TTS voice: cfg:voice:open|preset|pitch|rate|speak|
      // trait:<botId>[:<trait>] — distinct kinds from the guild
      // voice page (autojoin/jtc/jtcGroup/listen) below.
      if (['open', 'preset', 'pitch', 'rate', 'speak', 'trait'].includes(kind)) {
        if (kind === 'open') {
          const rec = findBot(value);
          page = rec ? `personality:${rec.id}:voice` : 'personality';
          if (!rec) notice = 'bot not in the pool';
          break;
        }
        const botId = kind === 'trait'
          ? args.slice(1, -1).join(':') : args.slice(1).join(':');
        const rec = findBot(botId);
        if (!rec) {
          notice = 'bot not in the pool';
          page = 'personality';
          break;
        }
        page = `personality:${rec.id}:voice`;
        if (kind === 'speak') {
          if (!needChannel()) break;
          const next = !setting(c, 'speakReplies');
          setChannelSetting(state, c.channelId, 'speakReplies', next, c.guildId ?? null);
          notice = `speak replies ${next ? 'on' : 'off'} here`;
          effects.push(`voiceChanged:${rec.id}`, 'refresh');
          break;
        }
        const trait = kind === 'trait' ? args[args.length - 1] : kind;
        const rawValue = (trait === 'pitch' || trait === 'rate')
          && VOICE_LEVELS[trait]?.[value] !== undefined
          ? VOICE_LEVELS[trait][value] : value;
        const result = setVoiceTrait(rec, trait, rawValue);
        if (!result.ok) { notice = result.error; break; }
        rec.voice = result.voice;
        rec.pitch = voiceProfileFor(rec).pitch; // keep legacy pitch in sync
        notice = `${botName(c, rec.id)} voice: ${describeVoiceProfile(rec)}`;
        effects.push(`voiceChanged:${rec.id}`, 'refresh');
        break;
      }
      page = 'voice';
      if (!needGuild('voice config')) break;
      const g = guildOf(c, true);
      if (kind === 'jtcGroup' || (kind === 'jtc' && sub === 'group')) {
        if (!g.jtc?.channelId) {
          notice = 'set the join-to-create lobby first';
          break;
        }
        if (!value || value === 'none') {
          const { groupName, ...rest } = g.jtc;
          void groupName;
          g.jtc = rest;
          notice = 'jtc group cleared';
        } else if (getGroup(state, value, c.guildId ?? null)) {
          g.jtc = {
            ...g.jtc,
            groupName: getGroup(state, value, c.guildId ?? null).name
          };
          notice = `jtc group: ${g.jtc.groupName}`;
        } else {
          notice = `no group ${value}`;
          break;
        }
        effects.push('channelsChanged', 'refresh');
      } else if (sub === 'off') {
        if (kind === 'autojoin') g.autoJoin = null;
        if (kind === 'jtc') g.jtc = null;
        notice = `${kind} off`;
        effects.push('channelsChanged', 'refresh');
      } else if (kind === 'listen') {
        effects.push(sub === 'off' ? 'listenOff' : 'listenAll');
        notice = sub === 'off' ? 'ears off' : 'ears on for the army';
        effects.push('refresh');
      } else if (value) {
        if (kind === 'autojoin') {
          g.autoJoin = {
            ...(g.autoJoin ?? {}), channelId: value,
            min: g.autoJoin?.min ?? 3, max: g.autoJoin?.max ?? 8
          };
          notice = 'autojoin channel set';
        } else if (kind === 'jtc') {
          // Preserve groupName/min/max: changing the lobby must not
          // drop the designated squad.
          g.jtc = {
            ...(g.jtc ?? {}), channelId: value,
            min: g.jtc?.min ?? 3, max: g.jtc?.max ?? 5
          };
          notice = 'join-to-create lobby set';
        } else {
          notice = 'unknown voice action';
          break;
        }
        effects.push('channelsChanged', 'refresh');
      } else {
        notice = 'pick a voice channel first';
      }
      break;
    }
    case 'welcome': {
      page = 'welcome';
      if (!needGuild('welcome')) break;
      const g = guildOf(c, true);
      g.welcome ??= { enabled: true, channelId: null };
      if (args[0] === 'toggle') {
        g.welcome.enabled = g.welcome.enabled === false;
        notice = `welcome ${g.welcome.enabled ? 'on' : 'off'}`;
      } else if (args[0] === 'reset') {
        g.welcome = { enabled: true, channelId: null };
        notice = 'welcome reset to system channel';
      } else if (args[0] === 'channel' && value) {
        g.welcome = { enabled: true, channelId: value };
        notice = 'welcome channel pinned';
      } else {
        notice = 'unknown welcome action';
        break;
      }
      effects.push('channelsChanged', 'refresh');
      break;
    }
    case 'personality': {
      const [kind, ...rest] = args;
      if (kind === 'open') {
        const rec = findBot(value);
        page = rec ? `personality:${rec.id}` : 'personality';
        if (!rec) notice = 'bot not in the pool';
        break;
      }
      // style: cfg:personality:style:<botId>:<trait> (trait last,
      // so bot ids containing colons still parse).
      const isStyle = kind === 'style';
      const botId = isStyle ? rest.slice(0, -1).join(':') : rest.join(':');
      const rec = findBot(botId);
      if (!rec) {
        notice = 'bot not in the pool';
        page = 'personality';
        break;
      }
      page = isStyle ? `personality:${rec.id}:style` : `personality:${rec.id}`;
      if (kind === 'reroll') {
        rec.personality = rerollPersonality(rec);
        if (isObj(state.personalityDrift)) delete state.personalityDrift[rec.id];
        notice = `${botName(c, rec.id)} rerolled: ${personalityFor(rec).archetypeLabel}`;
      } else if (kind === 'archetype') {
        const result = setPersonalityTrait(rec, 'archetype', value);
        if (!result.ok) { notice = result.error; break; }
        rec.personality = result.personality;
        notice = `${botName(c, rec.id)} archetype: ${value}`;
      } else if (kind === 'trait') {
        // Value "mean:high" from the compact select; also accept a
        // trait in the id (cfg:personality:trait:<id>:mean) with a
        // level or number as the value.
        let trait = null;
        let level = value;
        if (typeof value === 'string' && value.includes(':')) {
          [trait, level] = value.split(/:(.+)/).filter(Boolean);
        }
        if (!trait || !TRAIT_LEVELS[trait]) {
          notice = 'pick a trait first';
          break;
        }
        const numeric = TRAIT_LEVELS[trait][level] ?? Number(level);
        const result = setPersonalityTrait(rec, trait, numeric);
        if (!result.ok) { notice = result.error; break; }
        rec.personality = result.personality;
        notice = `${botName(c, rec.id)} ${trait}: ${level}`;
      } else if (isStyle) {
        const trait = rest[rest.length - 1];
        const result = setPersonalityTrait(rec, trait, value);
        if (!result.ok) { notice = result.error; break; }
        rec.personality = result.personality;
        notice = `${botName(c, rec.id)} ${trait}: ${value}`;
      } else {
        notice = 'unknown personality action';
        break;
      }
      effects.push(`personalityChanged:${rec.id}`);
      break;
    }
    case 'slang': {
      page = 'slang';
      const kind = args[0];
      let phrase = value ?? (args.length > 1 ? args.slice(1).join(':') : null);
      if (kind === 'approveTop' || kind === 'rejectTop') {
        phrase = slangCandidates(state,
          { all: true, limit: 1, guildId: c.guildId ?? null })[0]?.phrase ?? null;
        if (!phrase) { notice = 'no slang candidates'; break; }
      }
      if (kind === 'approve' || kind === 'approveTop') {
        const botNames = (c.records ?? [])
          .flatMap((r) => [r.label, r.displayName].filter(Boolean));
        const result = approveSlang(state, phrase,
          { botNames, guildId: c.guildId ?? null });
        notice = result.ok ? `slang approved: "${result.phrase}"` : 'could not approve that';
        if (result.ok) effects.push('slangChanged');
      } else if (kind === 'reject' || kind === 'rejectTop') {
        const result = rejectSlang(state, phrase, { guildId: c.guildId ?? null });
        notice = result.ok ? `slang rejected: "${result.phrase}"` : 'could not reject that';
        if (result.ok) effects.push('slangChanged');
      } else {
        notice = 'unknown slang action';
      }
      break;
    }
    case 'activity': {
      const [kind, sub] = args;
      page = kind === 'eventStart' || kind === 'eventEnd'
        ? 'activity:events' : 'activity';
      if (!needGuild('activity')) break;
      const act = activityOf(c);
      if (kind === 'tgl') {
        if (sub === 'enabled') act.config.enabled = !act.config.enabled;
        else if (sub === 'scheduler') act.config.scheduler.enabled = !act.config.scheduler.enabled;
        else if (sub === 'events') act.config.events.enabled = !act.config.events.enabled;
        else if (sub === 'chaos') act.config.chaosHour.enabled = !act.config.chaosHour.enabled;
        else { notice = 'unknown activity toggle'; break; }
        const nowOn = {
          enabled: act.config.enabled, scheduler: act.config.scheduler.enabled,
          events: act.config.events.enabled, chaos: act.config.chaosHour.enabled
        }[sub];
        notice = `${sub === 'chaos' ? 'chaos hour' : sub} ${nowOn ? 'on' : 'off'}`;
        effects.push('activityChanged');
      } else if (kind === 'intervention') {
        const interventionKind = value ?? sub;
        if (!INTERVENTION_KINDS.includes(interventionKind)) {
          notice = 'unknown intervention';
          break;
        }
        const next = !act.config.interventions[interventionKind];
        setInterventionEnabled(act, interventionKind, next);
        notice = `${interventionKind} ${next ? 'on' : 'off'}`;
        effects.push('activityChanged');
      } else if (kind === 'eventToggle') {
        const type = value ?? sub;
        if (!EVENT_TYPES[type]) { notice = 'unknown event'; break; }
        const next = !act.events.config[type].enabled;
        setEventEnabled(act, type, next);
        notice = `${EVENT_TYPES[type].label} ${next ? 'on' : 'off'}`;
        page = page === 'activity:events' || c.page === 'activity:events'
          ? 'activity:events' : 'activity';
        effects.push('activityChanged');
      } else if (kind === 'eventStart') {
        const type = value ?? sub;
        if (!EVENT_TYPES[type]) { notice = 'unknown event'; break; }
        if (!systemEnabled(state, 'events') || !act.config.events.enabled
          || !act.events.config[type].enabled) {
          notice = `${EVENT_TYPES[type].label} is off — enable it first`;
          break;
        }
        if (act.events.active) {
          notice = `${EVENT_TYPES[act.events.active.type]?.label ?? 'an event'} already running — end it first`;
          break;
        }
        notice = `starting ${EVENT_TYPES[type].label}`;
        effects.push(`eventStart:${type}`);
      } else if (kind === 'eventEnd') {
        if (!act.events.active) { notice = 'no event running'; break; }
        notice = `ending ${EVENT_TYPES[act.events.active.type]?.label ?? 'event'}`;
        effects.push('eventEnd');
      } else {
        notice = 'unknown activity action';
      }
      break;
    }
    case 'progression': {
      page = 'progression';
      if (args[0] === 'tgl' || args[0] === 'toggle' || !args[0]) {
        const next = !systemEnabled(state, 'progression');
        setSystemEnabled(state, 'progression', next);
        notice = `progression ${next ? 'on' : 'off'}`;
        effects.push('progressionChanged');
      } else {
        notice = 'unknown progression action';
      }
      break;
    }
    case 'systems': {
      page = 'systems';
      if (args[0] === 'tgl' && SYSTEM_KEYS.includes(args[1])) {
        const key = args[1];
        const next = !systemEnabled(state, key);
        setSystemEnabled(state, key, next);
        notice = `${SYSTEM_LABELS[key] ?? key} ${next ? 'on' : 'off'}`;
        effects.push('systemsChanged', 'refresh');
      } else if (args[0] === 'allOn' || (args[0] === 'all' && args[1] === 'on')) {
        // Kill switches only: "all on" must never start sharing
        // the owner's AI key — that toggle is explicit-only.
        for (const key of SYSTEM_KEYS) {
          if (key !== 'shareAiKey') setSystemEnabled(state, key, true);
        }
        notice = 'all systems on';
        effects.push('systemsChanged', 'refresh');
      } else {
        notice = 'unknown systems action';
      }
      break;
    }
    case 'group': // select: open a group page (or leader select alias)
      if (args[0] === 'leader' && args[1]) {
        const result = setGroupLeader(state, args[1], value, c.records,
          c.guildId ?? null);
        notice = result.ok
          ? `${args[1]} leader: ${botName(c, result.leaderId)}` : result.error;
        page = `group:${args[1]}`;
        if (result.ok) effects.push('refresh');
      } else {
        page = value ? `group:${value}` : 'groups';
      }
      break;
    case 'gleader': {
      const name = args.join(':');
      const result = setGroupLeader(state, name, value, c.records,
        c.guildId ?? null);
      notice = result.ok
        ? `${name} leader: ${botName(c, result.leaderId)}` : result.error;
      page = getGroup(state, name, c.guildId ?? null) ? `group:${name}` : 'groups';
      if (result.ok) effects.push('refresh');
      break;
    }
    case 'gtgl': {
      const [name, key] = args;
      const group = getGroup(state, name, c.guildId ?? null);
      if (group) {
        if (GROUP_AUTOMATION_KEYS.includes(key)) {
          group.automation[key] = !group.automation[key];
          notice = `${name} ${key} ${group.automation[key] ? 'on' : 'off'}`;
          effects.push('refresh');
        } else if (key === 'sleepExempt') {
          group.settings.sleepExempt = !group.settings.sleepExempt;
          notice = `${name} sleep exempt ${group.settings.sleepExempt ? 'on' : 'off'}`;
          effects.push('sleep', 'refresh');
        }
        page = `group:${name}`;
      } else {
        notice = `no group ${name}`;
        page = 'groups';
      }
      break;
    }
    case 'gset': {
      const [name, key] = args;
      const result = setGroupSetting(state, name, key, value, c.guildId ?? null);
      notice = result.ok ? `${name} ${key} = ${result.value}` : result.error;
      page = getGroup(state, name, c.guildId ?? null) ? `group:${name}` : 'groups';
      if (result.ok) effects.push('refresh');
      break;
    }
    case 'gchan': {
      const [name, kind] = args;
      if (value) {
        const result = setGroupSetting(state, name, kind, value, c.guildId ?? null);
        notice = result.ok ? `${name} ${kind} channel set` : result.error;
        if (result.ok) effects.push('channelsChanged', 'refresh');
      } else {
        notice = 'pick a channel first';
      }
      page = c.page === `group:${name}:channels`
        ? `group:${name}:channels` : `group:${name}`;
      if (!getGroup(state, name, c.guildId ?? null)) page = 'groups';
      break;
    }
    case 'gchannels': {
      const [name, kind] = args;
      const group = getGroup(state, name, c.guildId ?? null);
      if (!group) { notice = `no group ${name}`; page = 'groups'; break; }
      page = `group:${name}:channels`;
      if (kind === 'clear') {
        const result = setGroupSetting(state, name, 'channels', 'none',
          c.guildId ?? null);
        notice = result.ok ? `${name} channel restrictions cleared` : result.error;
        if (result.ok) effects.push('channelsChanged', 'refresh');
      } else if (kind === 'text' || kind === 'voice') {
        if (!value) { notice = 'pick a channel first'; break; }
        const current = group.settings.channels ?? { text: [], voice: [] };
        const next = {
          text: [...current.text], voice: [...current.voice]
        };
        if (!next[kind].includes(String(value))) next[kind].push(String(value));
        const result = setGroupSetting(state, name, 'channels', next,
          c.guildId ?? null);
        notice = result.ok
          ? `${name} ${kind} restriction updated` : result.error;
        if (result.ok) effects.push('channelsChanged', 'refresh');
      } else {
        notice = 'unknown group channels action';
      }
      break;
    }
    case 'geffect': {
      const [name, kind] = args;
      if (!getGroup(state, name, c.guildId ?? null)) {
        notice = `no group ${name}`;
        page = 'groups';
        break;
      }
      effects.push(`group:${kind}:${name}`);
      notice = kind === 'summon'
        ? `summoning group ${name} to your VC`
        : `starting group ${name} convo here`;
      page = `group:${name}`;
      break;
    }
    case 'effect':
      if (args[0]) effects.push(args[0]);
      page = typeof c.page === 'string' && c.page ? c.page : 'main';
      break;
    default:
      notice = 'unknown panel action';
      break;
  }
  // ctx.page follows the result so a plain 'personality' build in
  // buildPanelView does not resurrect the previous bot after the
  // owner navigates back to the list.
  const view = buildPanelView({ ...c, page }, page);
  return { view, notice, effects, page: view.page };
}

// --- Panel sessions -------------------------------------------------
// One live panel per message; owner-only; expires after TTL so a
// stale panel in chat can't be clicked forever.
const sessions = new Map(); // messageId -> { ownerId, ctx, page, at }

export function registerPanel(messageId, ownerId, ctx, page = 'main', now = Date.now()) {
  sessions.set(String(messageId), { ownerId, ctx, page, at: now });
  while (sessions.size > 50) sessions.delete(sessions.keys().next().value);
}

export function panelSession(messageId, userId, now = Date.now()) {
  const session = sessions.get(String(messageId));
  if (!session) return { ok: false, error: 'panel expired — run /config again' };
  if (now - session.at > PANEL_TTL_MS) {
    sessions.delete(String(messageId));
    return { ok: false, error: 'panel expired — run /config again', expired: true };
  }
  if (String(userId) !== String(session.ownerId)) {
    return { ok: false, error: 'owner only.' };
  }
  session.at = now; // activity extends the session
  return { ok: true, session };
}

export const dropPanel = (messageId) => sessions.delete(String(messageId));

// Convert a view to a discord.js payload. Builders are injected so
// this module stays importable (and testable) without discord.js.
// Bleed look: no color/author/footer/timestamp; Components V2
// container when ContainerBuilder/TextDisplayBuilder are present.
export function toPayload(view, builders = {},
  { forceClassic = false, forceV2 = false } = {}) {
  const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
    StringSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType
  } = builders;
  const styleMap = {
    primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary,
    success: ButtonStyle.Success, danger: ButtonStyle.Danger
  };
  const typeMap = {
    text: ChannelType.GuildText, voice: ChannelType.GuildVoice,
    stage: ChannelType.GuildStageVoice
  };
  const rows = (view.rows ?? []).slice(0, 5).map((row) => {
    const actionRow = new ActionRowBuilder();
    for (const comp of row.slice(0, 5)) {
      if (comp.type === 'button') {
        actionRow.addComponents(new ButtonBuilder()
          .setCustomId(comp.id)
          .setLabel(String(comp.label).slice(0, 80))
          .setStyle(styleMap[comp.style] ?? ButtonStyle.Secondary)
          .setDisabled(Boolean(comp.disabled)));
      } else if (comp.type === 'select') {
        actionRow.addComponents(new StringSelectMenuBuilder()
          .setCustomId(comp.id)
          .setPlaceholder(String(comp.placeholder).slice(0, 150))
          .addOptions(comp.options.slice(0, 25).map((o) => ({
            label: String(o.label).slice(0, 100),
            value: String(o.value).slice(0, 100),
            description: o.description
              ? String(o.description).slice(0, 100) : undefined,
            default: Boolean(o.default)
          }))));
      } else if (comp.type === 'channelSelect') {
        actionRow.addComponents(new ChannelSelectMenuBuilder()
          .setCustomId(comp.id)
          .setPlaceholder(String(comp.placeholder).slice(0, 150))
          .setChannelTypes((comp.channelTypes ?? ['text'])
            .map((t) => typeMap[t]).filter((t) => t !== undefined)));
      }
    }
    return actionRow;
  });
  return bleedPayload({
    title: view.title,
    description: view.description?.slice(0, 4096) || null,
    fields: (view.fields ?? []).slice(0, 25).map((f) => ({
      name: String(f.name).slice(0, 256),
      value: String(f.value || '—').slice(0, 1024),
      inline: Boolean(f.inline)
    }))
  }, { builders, components: rows, forceClassic, forceV2 });
}
