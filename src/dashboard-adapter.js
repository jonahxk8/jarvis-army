// Dashboard settings adapter — maps dashboard.js's snapshot/patch
// shape onto real state/store/alive, through the same setters the
// panel and commands use. Kept separate from index.js so the
// mapping is unit-testable with a fake state/store; index.js
// injects the live singletons + side-effect hooks (spawn/kill/
// ears for bot enabled/listener flips, autopilot refresh).
//
// Writable sections (validated upstream by dashboard.js):
//   global     presenceEnabled/sleepEnabled -> alive setters,
//              interactDefault/chatSpeed -> setGlobalSetting,
//              scheduleForceOff -> alive setScheduleForceOff
//   automation normalizeAutomation merge (panel 'auto' pattern)
//   systems    setSystemEnabled per key
//   channels   setChannelSetting per key (creates cfg if new)
//   guilds     welcome {enabled,channelId} + channelAccess
//   bots       enabled/listener/pitch via store.update (+ hook),
//              schedule via alive setBotSchedule

import {
  listGroups, normalizeAutomation, presetNames, setChannelSetting,
  setGlobalSetting
} from './config.js';
import { normalizeChannelAccess } from './channels.js';
import { SYSTEM_KEYS, setSystemEnabled, systemEnabled } from './v3.js';
import { formatSchedule } from './schedule.js';

export function createDashboardAdapter({
  state,
  store,
  liveIds = () => new Set(),
  asleepIds = () => new Set(),
  inVoice = () => 0,
  save = () => {},
  refresh = () => {},
  setPresenceEnabled = null,
  setSleepEnabled = null,
  setScheduleForceOff = null,
  setBotSchedule = null,
  onBotPatch = null
} = {}) {
  if (!state || !store) {
    throw new Error('dashboard adapter needs state + store');
  }
  const ids = (fn) => {
    try {
      const v = typeof fn === 'function' ? fn() : fn;
      return v instanceof Set ? v : new Set(v ?? []);
    } catch { return new Set(); }
  };

  function getSettings() {
    const live = ids(liveIds);
    const asleep = ids(asleepIds);
    const channels = {};
    for (const [id, c] of Object.entries(state.channels ?? {})) {
      channels[id] = {
        interact: c.interact !== false,
        reply: Boolean(c.reply),
        react: Boolean(c.react),
        autoChat: c.autoChat === undefined ? null : c.autoChat,
        vibe: c.vibe ?? 'normal',
        speed: c.speed ?? null,
        repeatEnabled: c.repeatEnabled !== false,
        repeatRate: c.repeatRate ?? 0.08,
        reactRate: c.reactRate ?? 0.15,
        banterScale: c.banterScale ?? 1,
        revival: c.revival !== false,
        speakReplies: Boolean(c.speakReplies)
      };
    }
    const guilds = {};
    for (const [id, g] of Object.entries(state.guilds ?? {})) {
      guilds[id] = {
        welcome: {
          enabled: g.welcome?.enabled !== false,
          channelId: g.welcome?.channelId ?? null
        },
        channelAccess: normalizeChannelAccess(g.channelAccess)
      };
    }
    return {
      global: {
        presenceEnabled: state.presenceEnabled !== false,
        sleepEnabled: state.sleepEnabled !== false,
        interactDefault: state.interactDefault !== false,
        chatSpeed: state.chatSpeed ?? 1,
        scheduleForceOff: state.scheduleForceOff === true
      },
      automation: normalizeAutomation(state.automation),
      systems: Object.fromEntries(
        SYSTEM_KEYS.map((k) => [k, systemEnabled(state, k)])),
      channels,
      guilds,
      bots: store.all().map((rec) => ({
        id: rec.id,
        label: rec.label,
        displayName: rec.displayName ?? null,
        enabled: rec.enabled !== false,
        listener: Boolean(rec.listener),
        schedule: rec.schedule ? formatSchedule(rec.schedule) : null,
        pitch: rec.pitch ?? null,
        online: live.has(rec.id),
        asleep: asleep.has(rec.id)
      })),
      groups: listGroups(state).map((g) => ({
        name: g.name,
        leaderId: g.leaderId ?? null,
        memberIds: g.memberIds ?? [],
        settings: {
          vibe: g.settings?.vibe ?? null,
          niche: g.settings?.niche ?? null,
          sleepExempt: Boolean(g.settings?.sleepExempt)
        }
      })),
      presets: presetNames(state),
      status: {
        online: live.size,
        total: store.all().length,
        inVoice: typeof inVoice === 'function' ? inVoice() : inVoice
      }
    };
  }

  async function updateSettings(patch = {}) {
    // Global
    if (patch.global) {
      const g = patch.global;
      if (g.presenceEnabled !== undefined) {
        if (setPresenceEnabled) setPresenceEnabled(g.presenceEnabled);
        else state.presenceEnabled = g.presenceEnabled;
      }
      if (g.sleepEnabled !== undefined) {
        if (setSleepEnabled) setSleepEnabled(g.sleepEnabled);
        else state.sleepEnabled = g.sleepEnabled;
      }
      if (g.interactDefault !== undefined) {
        setGlobalSetting(state, 'interactDefault', g.interactDefault);
      }
      if (g.chatSpeed !== undefined) {
        setGlobalSetting(state, 'chatSpeed', g.chatSpeed);
      }
      if (g.scheduleForceOff !== undefined) {
        if (setScheduleForceOff) setScheduleForceOff(g.scheduleForceOff);
        else state.scheduleForceOff = g.scheduleForceOff;
      }
    }
    // Automation (panel pattern: merge + normalize)
    if (patch.automation) {
      state.automation = normalizeAutomation({
        ...normalizeAutomation(state.automation),
        ...patch.automation
      });
    }
    // Systems kill switches
    if (patch.systems) {
      for (const [key, on] of Object.entries(patch.systems)) {
        setSystemEnabled(state, key, on);
      }
    }
    // Channels
    if (patch.channels) {
      for (const [channelId, channelPatch] of
        Object.entries(patch.channels)) {
        for (const [key, value] of Object.entries(channelPatch)) {
          setChannelSetting(state, channelId, key, value);
        }
      }
    }
    // Guilds: welcome + channel allowlist
    if (patch.guilds) {
      for (const [guildId, guildPatch] of Object.entries(patch.guilds)) {
        state.guilds[guildId] ??= { autoJoin: null };
        const guild = state.guilds[guildId];
        if (guildPatch.welcome) {
          guild.welcome ??= { enabled: true, channelId: null };
          if (guildPatch.welcome.enabled !== undefined) {
            guild.welcome.enabled = guildPatch.welcome.enabled;
          }
          if (guildPatch.welcome.channelId !== undefined) {
            guild.welcome.channelId = guildPatch.welcome.channelId;
          }
        }
        if (guildPatch.channelAccess) {
          guild.channelAccess = normalizeChannelAccess({
            ...normalizeChannelAccess(guild.channelAccess),
            ...guildPatch.channelAccess
          });
        }
      }
    }
    // Bots: enabled/listener/pitch/schedule, addressed by id.
    if (patch.bots) {
      for (const entry of patch.bots) {
        const rec = store.byId(entry.id);
        if (!rec) return { ok: false, error: `unknown bot ${entry.id}` };
        const { id, schedule, ...rest } = entry;
        if (Object.keys(rest).length) store.update(id, rest);
        if (schedule !== undefined) {
          const result = setBotSchedule
            ? setBotSchedule(store.byId(id) ?? rec, schedule)
            : { ok: false, error: 'schedule setter not wired' };
          if (!result.ok) {
            return { ok: false, error: result.error ?? 'bad schedule' };
          }
        }
        if (onBotPatch) {
          await onBotPatch(store.byId(id) ?? rec, entry);
        }
      }
    }
    save();
    refresh();
    return { ok: true };
  }

  return { getSettings, updateSettings };
}
