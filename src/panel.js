// Config panel — bleed-style category panels as pure view models.
//
// Inspired by Jiah's other builds (sniper4L panel/configStyle,
// watchdog): clean dark embed, plain title, field rows with
// green/grey toggle indicators, a category select, label-left /
// control-right rows, Back last, minimal emojis. This module
// never imports discord.js: it builds plain view objects and
// handles actions against state; commands.js/index.js convert
// views to real components with toPayload() + discord.js builders,
// which keeps the whole panel unit-testable with mocked clicks.
//
// Custom ids: cfg:<action>[:args...] — see handlePanelAction().

import {
  BUILTIN_PRESETS, CHANNEL_DEFAULTS, GROUP_AUTOMATION_KEYS,
  applyPreset, describeGroup, ensureConfigState, getGroup,
  listGroups, normalizeAutomation, presetNames, resolveSetting,
  saveCustomPreset, setChannelSetting, setGlobalSetting,
  setGroupSetting
} from './config.js';
import { speedLabel } from './speed.js';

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
  ['voice', 'Voice', 'autojoin, join-to-create, ears'],
  ['presence', 'Presence', 'statuses + sleep schedule'],
  ['welcome', 'Welcome', 'welcome squad channel + toggle'],
  ['pack', 'Pack & Games', 'running sessions, stop controls'],
  ['automation', 'Automation', 'auto mode, active hours, revival'],
  ['groups', 'Groups', 'squads: members, settings, automation'],
  ['presets', 'Presets', 'one-tap bundles + your saved presets'],
  ['pool', 'Pool', 'army status summary']
];

const categorySelect = (current) => select(
  'cfg:page', 'Choose a category',
  CATEGORIES.map(([value, label, description]) => ({
    label, value, description, default: value === current
  }))
);

const chan = (ctx) => ctx.state.channels?.[ctx.channelId] ?? {};
const guild = (ctx) => (ctx.guildId ? ctx.state.guilds?.[ctx.guildId] ?? {} : {});
const setting = (ctx, key) => resolveSetting(ctx.state, key, {
  channelId: ctx.channelId, guildId: ctx.guildId
});
const pct = (v) => `${Math.round((v ?? 0) * 100)}%`;
const autoChatLabel = (v) => (v === true ? 'On' : v === false ? 'Off' : 'Auto');

function mainView(ctx) {
  const s = ctx.state;
  const a = normalizeAutomation(s.automation);
  const live = ctx.liveIds?.size ?? 0;
  const total = ctx.records?.length ?? 0;
  return {
    page: 'main',
    title: 'jarvis-army config',
    description: [
      `${toggleGlyph(live > 0)} ${live}/${total} bots online · vibe **${setting(ctx, 'vibe')}** here · speed **${speedLabel(setting(ctx, 'speed'))}**`,
      `${toggleGlyph(a.autoMode)} auto mode ${a.autoMode ? 'on — army runs itself' : 'off'} · ${listGroups(s).length} group(s) · ${presetNames(s).length} presets`,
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
  const c = chan(ctx);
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
      toggleBtn('cfg:tgl:repeatEnabled', setting(ctx, 'repeatEnabled'), 'Repeat'),
      toggleBtn('cfg:tgl:revival', setting(ctx, 'revival'), 'Revival'),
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
    description: 'This channel. Vibe also sets roast meanness (chill light, normal mean, chaotic brutal).',
    fields: [
      { name: 'Interaction', value: `${toggleGlyph(setting(ctx, 'interact'))} ${setting(ctx, 'interact') ? 'people can wake bots' : 'wake/mention ignored'}`, inline: true },
      { name: 'Banter', value: autoChatLabel(setting(ctx, 'autoChat')), inline: true },
      { name: 'Repeat', value: `${toggleGlyph(setting(ctx, 'repeatEnabled'))} ${pct(setting(ctx, 'repeatRate'))}`, inline: true },
      { name: 'Reaction rate', value: pct(setting(ctx, 'reactRate')), inline: true },
      { name: 'Banter frequency', value: `${setting(ctx, 'banterScale')}x`, inline: true },
      { name: 'Channel', value: ctx.channelId ? `<#${ctx.channelId}>` : 'DM', inline: true }
    ],
    rows
  };
}

function voiceView(ctx) {
  const g = guild(ctx);
  const aj = g.autoJoin;
  const jtc = g.jtc;
  return {
    page: 'voice',
    title: 'Voice',
    description: 'Autojoin keeps a group in a VC; join-to-create spawns a temp VC + group when someone joins the lobby.',
    fields: [
      { name: 'Autojoin', value: aj?.channelId ? `<#${aj.channelId}> · ${aj.min ?? 3}-${aj.max ?? 8} bots` : 'off', inline: true },
      { name: 'Join-to-create', value: jtc?.channelId ? `<#${jtc.channelId}> · group ${jtc.min}-${jtc.max}` : 'not set', inline: true },
      { name: 'Ears (listen)', value: `${ctx.extras?.listeners ?? 0} bot(s) set`, inline: true },
      { name: 'In voice now', value: String(ctx.extras?.inVoice ?? 0), inline: true }
    ],
    rows: [
      [categorySelect('voice')],
      [channelSelect('cfg:voice:autojoin', 'Set autojoin voice channel', ['voice', 'stage'])],
      [channelSelect('cfg:voice:jtc', 'Set join-to-create lobby', ['voice'])],
      [
        btn('cfg:voice:autojoin:off', 'Autojoin off', 'secondary', !aj),
        btn('cfg:voice:jtc:off', 'JTC off', 'secondary', !jtc),
        btn('cfg:voice:listen:all', 'Ears: all on'),
        btn('cfg:voice:listen:off', 'Ears: off')
      ],
      backRow()
    ]
  };
}

function presenceView(ctx) {
  const s = ctx.state;
  return {
    page: 'presence',
    title: 'Presence',
    description: ctx.extras?.aliveSummary
      ?? 'Rotating statuses + staggered sleep schedule with night watch.',
    fields: [
      { name: 'Statuses', value: `${toggleGlyph(s.presenceEnabled !== false)} ${s.presenceEnabled !== false ? 'rotating' : 'off'}`, inline: true },
      { name: 'Sleep', value: `${toggleGlyph(s.sleepEnabled !== false)} ${s.sleepEnabled !== false ? 'on' : 'off'}`, inline: true },
      { name: 'Awake', value: String(ctx.extras?.awake ?? '—'), inline: true }
    ],
    rows: [
      [categorySelect('presence')],
      [
        toggleBtn('cfg:global:presenceEnabled', s.presenceEnabled !== false, 'Statuses'),
        toggleBtn('cfg:global:sleepEnabled', s.sleepEnabled !== false, 'Sleep'),
        btn('cfg:effect:shufflePresence', 'Shuffle statuses'),
        btn('cfg:effect:wakeAll', 'Wake all')
      ],
      backRow()
    ]
  };
}

function welcomeView(ctx) {
  const w = guild(ctx).welcome ?? { enabled: true, channelId: null };
  return {
    page: 'welcome',
    title: 'Welcome squad',
    description: 'Greets new members by name with a hook question. Joins are batched, raid-safe.',
    fields: [
      { name: 'Enabled', value: `${toggleGlyph(w.enabled !== false)} ${w.enabled !== false ? 'on' : 'off'}`, inline: true },
      { name: 'Channel', value: w.channelId ? `<#${w.channelId}>` : 'system channel (default)', inline: true }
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
      { name: 'Sleep / statuses', value: `${ctx.state.sleepEnabled !== false ? 'sleep on' : 'sleep off'} · ${ctx.state.presenceEnabled !== false ? 'statuses on' : 'statuses off'}`, inline: true }
    ],
    rows: [
      [categorySelect('automation')],
      [
        toggleBtn('cfg:auto:autoMode', a.autoMode, 'Auto mode'),
        toggleBtn('cfg:auto:revival', a.revival, 'Revival'),
        btn('cfg:preset:auto:global', 'Apply auto bundle', 'primary')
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
  const groups = listGroups(ctx.state);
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
              description: `${g.memberIds.length} bot(s)`
            })))]]
        : []),
      backRow()
    ]
  };
}

function groupView(ctx, name) {
  const group = getGroup(ctx.state, name);
  if (!group) return groupsView(ctx);
  const s = group.settings;
  return {
    page: `group:${group.name}`,
    title: `Group: ${group.name}`,
    description: describeGroup(group, ctx.records ?? []),
    fields: [
      { name: 'Vibe', value: s.vibe ?? 'inherit', inline: true },
      { name: 'Speed', value: s.speed != null ? speedLabel(s.speed) : 'inherit', inline: true },
      { name: 'Niche', value: s.niche ?? '—', inline: true },
      { name: 'Home channel', value: s.homeChannelId ? `<#${s.homeChannelId}>` : '—', inline: true },
      { name: 'VC channel', value: s.vcChannelId ? `<#${s.vcChannelId}>` : '—', inline: true },
      { name: 'Sleep exempt', value: s.sleepExempt ? 'yes' : 'no', inline: true }
    ],
    rows: [
      GROUP_AUTOMATION_KEYS.map((key) => toggleBtn(
        `cfg:gtgl:${group.name}:${key}`, group.automation[key],
        { autoBanter: 'Auto-banter', autoJoinVc: 'Auto-join VC', welcomeDuty: 'Welcome duty', repeatDuty: 'Repeat duty' }[key]
      )),
      [select(`cfg:gset:${group.name}:vibe`, `Vibe: ${s.vibe ?? 'inherit'}`,
        ['chill', 'normal', 'chaotic'].map((v) => ({ label: v, value: v })))],
      [channelSelect(`cfg:gchan:${group.name}:home`, 'Set home channel (auto-banter)', ['text'])],
      [channelSelect(`cfg:gchan:${group.name}:vc`, 'Set VC channel (auto-join)', ['voice'])],
      [
        btn(`cfg:geffect:${group.name}:summon`, 'Summon to my VC'),
        btn(`cfg:geffect:${group.name}:convo`, 'Group convo here'),
        toggleBtn(`cfg:gtgl:${group.name}:sleepExempt`, Boolean(s.sleepExempt), 'Sleep exempt'),
        btn('cfg:page:groups', 'Back')
      ]
    ]
  };
}

function presetsView(ctx) {
  const custom = Object.keys(ctx.state.customPresets ?? {});
  const builtin = Object.keys(BUILTIN_PRESETS);
  return {
    page: 'presets',
    title: 'Presets',
    description: 'One-tap bundles. Buttons apply to this channel; the select applies guild-wide (all channels + automation).',
    fields: [
      ...builtin.map((name) => ({
        name, value: BUILTIN_PRESETS[name].description, inline: true
      })),
      ...(custom.length
        ? [{ name: 'Your presets', value: custom.join(', '), inline: false }]
        : [])
    ],
    rows: [
      [categorySelect('presets')],
      builtin.slice(0, 5).map((n) => btn(`cfg:preset:${n}:channel`, n)),
      builtin.slice(5).map((n) => btn(`cfg:preset:${n}:channel`, n)),
      [select('cfg:preset:global', 'Apply a preset guild-wide (global)',
        presetNames(ctx.state).slice(0, 25).map((n) => ({ label: n, value: n })))],
      [
        btn('cfg:preset:save', 'Save current as preset'),
        ...custom.slice(0, 3).map((n) => btn(`cfg:preset:${n}:channel`, n, 'primary')),
        btn('cfg:page:main', 'Back')
      ]
    ]
  };
}

function poolView(ctx) {
  const live = ctx.liveIds?.size ?? 0;
  const total = ctx.records?.length ?? 0;
  return {
    page: 'pool',
    title: 'Pool',
    description: 'Add/remove bots with `/token` (private replies, raw tokens). Rename with `!rename`, pfps with `!pfp`.',
    fields: [
      { name: 'Online', value: `${live}/${total}`, inline: true },
      { name: 'In voice', value: String(ctx.extras?.inVoice ?? 0), inline: true },
      { name: 'Brain', value: ctx.extras?.brain ?? 'local slang (AI off)', inline: true },
      {
        name: 'Bots',
        value: (ctx.records ?? []).slice(0, 20)
          .map((r) => `${toggleGlyph(ctx.liveIds?.has(r.id))} ${r.displayName ?? r.label}`)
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
  ensureConfigState(ctx.state);
  if (page.startsWith('group:')) return groupView(ctx, page.slice(6));
  switch (page) {
    case 'chat': return chatView(ctx);
    case 'voice': return voiceView(ctx);
    case 'presence': return presenceView(ctx);
    case 'welcome': return welcomeView(ctx);
    case 'pack': return packView(ctx);
    case 'automation': return automationView(ctx);
    case 'groups': return groupsView(ctx);
    case 'presets': return presetsView(ctx);
    case 'pool': return poolView(ctx);
    default: return mainView(ctx);
  }
}

// Handle one panel click/select. Mutates state (caller persists).
// Returns { view, notice, effects } — effects are runtime actions
// for the caller (refresh autopilot, presence tick, welcome test,
// group summon/convo, ...). Unknown actions are a no-op re-render.
export function handlePanelAction(ctx, customId, values = []) {
  ensureConfigState(ctx.state);
  const state = ctx.state;
  const parts = String(customId ?? '').split(':');
  const effects = [];
  let notice = null;
  let page = ctx.page ?? 'main';
  const value = values?.[0];

  const needChannel = () => {
    if (ctx.channelId) return true;
    notice = 'that needs a server channel';
    return false;
  };

  if (parts[0] !== 'cfg') return { view: buildPanelView(ctx, page), notice, effects };
  const [, action, ...args] = parts;

  switch (action) {
    case 'page':
      page = value ?? args[0] ?? 'main';
      break;

    case 'tgl': { // channel boolean toggle
      if (!needChannel()) break;
      const key = args[0];
      const next = !setting(ctx, key);
      setChannelSetting(state, ctx.channelId, key, next);
      notice = `${key} ${next ? 'on' : 'off'} here`;
      page = 'chat';
      effects.push('refresh');
      break;
    }
    case 'cycle': { // autoChat: auto -> on -> off -> auto
      if (!needChannel()) break;
      const cur = setting(ctx, 'autoChat');
      const next = cur === null ? true : cur === true ? false : null;
      setChannelSetting(state, ctx.channelId, 'autoChat', next);
      notice = `banter ${autoChatLabel(next).toLowerCase()} here`;
      page = 'chat';
      effects.push('refresh');
      break;
    }
    case 'set': { // channel select setting
      if (!needChannel()) break;
      const key = args[0];
      const v = setChannelSetting(state, ctx.channelId, key,
        key === 'speed' && value !== 'instant' ? Number(value) : value);
      notice = v === undefined ? 'could not set that' : `${key} set here`;
      page = 'chat';
      effects.push('refresh');
      break;
    }
    case 'global': { // global toggle (presence/sleep)
      const key = args[0];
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
      } else {
        a[key] = !a[key];
        notice = `${key} ${a[key] ? 'on' : 'off'}`;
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
        const saved = saveCustomPreset(state, `custom-${n}`, ctx);
        notice = saved.ok
          ? `saved current settings as preset ${saved.name} (!preset load ${saved.name})`
          : saved.error;
        page = 'presets';
        break;
      }
      if (args[0] === 'global') { // select: value is preset name
        const result = applyPreset(state, value, 'global', ctx);
        notice = result.ok ? `preset ${result.name} applied guild-wide` : result.error;
        page = 'presets';
        effects.push('refresh', 'presence', 'sleep');
        break;
      }
      const [name, scope] = args;
      if (scope === 'channel' && !needChannel()) break;
      const result = applyPreset(state, name, scope ?? 'channel', ctx);
      notice = result.ok
        ? `preset ${result.name} applied ${scope === 'global' ? 'guild-wide' : 'here'}`
        : result.error;
      page = scope === 'global' && name === 'auto' ? 'automation' : 'presets';
      effects.push('refresh', 'presence', 'sleep');
      break;
    }
    case 'voice': {
      const [kind, sub] = args;
      if (!ctx.guildId) { notice = 'voice config is per-server'; break; }
      state.guilds[ctx.guildId] ??= {};
      const g = state.guilds[ctx.guildId];
      if (sub === 'off') {
        if (kind === 'autojoin') g.autoJoin = null;
        if (kind === 'jtc') g.jtc = null;
        notice = `${kind} off`;
      } else if (kind === 'listen') {
        effects.push(sub === 'off' ? 'listenOff' : 'listenAll');
        notice = sub === 'off' ? 'ears off' : 'ears on for the army';
      } else if (value) {
        if (kind === 'autojoin') {
          g.autoJoin = { channelId: value, min: g.autoJoin?.min ?? 3, max: g.autoJoin?.max ?? 8 };
          notice = 'autojoin channel set';
        } else if (kind === 'jtc') {
          g.jtc = { channelId: value, min: g.jtc?.min ?? 3, max: g.jtc?.max ?? 5 };
          notice = 'join-to-create lobby set';
        }
      }
      page = 'voice';
      effects.push('refresh');
      break;
    }
    case 'welcome': {
      if (!ctx.guildId) { notice = 'welcome is per-server'; break; }
      state.guilds[ctx.guildId] ??= {};
      const g = state.guilds[ctx.guildId];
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
      }
      page = 'welcome';
      break;
    }
    case 'group': // select: open a group page
      page = value ? `group:${value}` : 'groups';
      break;
    case 'gtgl': {
      const [name, key] = args;
      const group = getGroup(state, name);
      if (group) {
        if (GROUP_AUTOMATION_KEYS.includes(key)) {
          group.automation[key] = !group.automation[key];
          notice = `${name} ${key} ${group.automation[key] ? 'on' : 'off'}`;
        } else if (key === 'sleepExempt') {
          group.settings.sleepExempt = !group.settings.sleepExempt;
          notice = `${name} sleep exempt ${group.settings.sleepExempt ? 'on' : 'off'}`;
          effects.push('sleep');
        }
        page = `group:${name}`;
      }
      break;
    }
    case 'gset': {
      const [name, key] = args;
      const result = setGroupSetting(state, name, key, value);
      notice = result.ok ? `${name} ${key} = ${result.value}` : result.error;
      page = `group:${name}`;
      break;
    }
    case 'gchan': {
      const [name, kind] = args;
      if (value) {
        const result = setGroupSetting(state, name, kind, value);
        notice = result.ok ? `${name} ${kind} channel set` : result.error;
      }
      page = `group:${name}`;
      break;
    }
    case 'geffect': {
      const [name, kind] = args;
      effects.push(`group:${kind}:${name}`);
      notice = kind === 'summon'
        ? `summoning group ${name} to your VC`
        : `starting group ${name} convo here`;
      page = `group:${name}`;
      break;
    }
    case 'effect':
      effects.push(args[0]);
      page = ctx.page ?? 'main';
      break;
    default:
      break;
  }
  return { view: buildPanelView(ctx, page), notice, effects, page };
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
export function toPayload(view, {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType
}) {
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31) // bleed dark, no accent bar feel
    .setTitle(view.title)
    .setDescription(view.description?.slice(0, 4096) || null)
    .setFooter({ text: 'jarvis-army config · owner only · expires in 10m' });
  for (const f of (view.fields ?? []).slice(0, 25)) {
    embed.addFields({
      name: String(f.name).slice(0, 256),
      value: String(f.value || '—').slice(0, 1024),
      inline: Boolean(f.inline)
    });
  }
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
  return { embeds: [embed], components: rows };
}
