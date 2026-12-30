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
//              (incl. blacklist) + vcAuto {enabled,minHumans,maxBots}
//   bots       enabled/listener/pitch via store.update (+ hook),
//              schedule via alive setBotSchedule,
//              personality {archetype,dialect} via setPersonalityTrait
//   features   ragebait {enabled,rate} + religionHelp bool
//   receipts   {clearAll:true} wipes state.receipts.people
//
// Read-only snapshot extras: meta, servers (injected directory,
// incl. per-server member users), features, stats (counted from
// injected logs), users (people/familiarity/receipts/ragebait/
// userControls/userStats merged with directory members), backups
// (injected listBackups), alerts, doctor lines, presets
// [{name,builtin}], groups with full settings/automation,
// guilds[id].jtc, trends, slangCandidates, quiet.
//
// Writable extras: users[{id,controls}] -> state.userControls,
// guilds[id].jtc (channelId null = off).
//
// performAction(action, params) -> { ok, data?, error? }:
// state-only actions (trend/slang/groups/preset/memory/receipts/
// forget/alertsToggle/quiet fallback) run here; runtime actions
// (convo/say/pack/summon/backup/restore/bot pool/...) delegate to
// injected `actions` hooks from index.js. Unwired runtime actions
// answer honestly { ok:false, error:'... not wired' }.

import {
  applyPreset, BUILTIN_PRESETS, createGroup, deleteGroup,
  groupMembership, listGroups, normalizeAutomation, setChannelSetting,
  setGlobalSetting, setGroupLeader
} from './config.js';
import { normalizeChannelAccess } from './channels.js';
import {
  SYSTEM_KEYS, effectivePersonality, forgetEverywhere,
  setSystemEnabled, systemEnabled
} from './v3.js';
import { formatSchedule } from './schedule.js';
import { normalizeVcAuto } from './vc-auto.js';
import {
  angerFor, normalizeRagebait, normalizeUserStats, setUserControls,
  userControlsFor
} from './ragebait.js';
import {
  normalizePersonality, personalityFor, setPersonalityTrait
} from './personality.js';
import { normalizeJtc } from './jtc.js';
import {
  describeSpeakEngine, normalizeSpeakEngineMode, normalizeSpeakQuality,
  setSpeakEngineMode, setSpeakQuality, speakEngineMode,
  speakEngineStatus, speakQuality
} from './speak-engine.js';
import {
  approveSlang, familiarityLevel, rejectSlang, slangCandidates
} from './advanced.js';
import { setAlertsEnabled } from './alerts.js';
import { forgetReceipts } from './receipts.js';
import {
  ensureMemoryLong, forgetMemoryLongUser
} from './memory-long.js';
import { containsSlur } from './safety.js';
import { aiDoctorInfo, resolveAiConfig } from './freestack.js';
import {
  invitePermissions, isClientId, motherInviteUrl, armyInviteUrl,
  userProfileUrl
} from './invite.js';
import {
  ensureWhitelistState, removeWhitelist, setWhitelistConfig,
  setWhitelistStatus, whitelistStatus, whitelistSummary
} from './whitelist.js';
import { logEvent } from './logging.js';
import { migrationSnapshot } from './migration.js';

const CHANNEL_TYPES = new Set(
  ['text', 'voice', 'stage', 'category', 'thread']);
const MAX_SERVERS = 50;
const MAX_CHANNELS_PER_SERVER = 500;
const MAX_USERS_PER_SERVER = 200;
const MAX_USERS = 500;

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
  onBotPatch = null,
  // Live Discord directory (index.js, from mother.guilds.cache):
  // [{id,name,iconUrl,memberCount,channels:[{id,name,type,parentName}]}]
  directory = () => [],
  // (rec) -> avatar URL | null (live client avatar, else custom)
  botAvatar = null,
  // () -> Set/array of bot record ids currently in voice
  inVoiceIds = () => new Set(),
  // (rec) -> {channelId, guildId, muted, deafened} | null
  voiceStateOf = () => null,
  // ({n, level}) -> recent log entries (logging.recentLogs)
  logs = () => [],
  // () -> backup entries (backup.js listBackups shape:
  // [{id, createdAt, label, manifest:{files:{name:{bytes}}}}])
  listBackups = () => [],
  // () -> { status: aiStackStatus rows } live free-AI usage
  // (index.js injects brain's; default resolves env only).
  aiStatus = null,
  // () -> guildKeys.allStatus() rows [{guildId,groq,gemini,
  // updatedAt}] — booleans only, never key material. Injected
  // (index.js) so this adapter stays store-free; default = none.
  guildKeysStatus = null,
  // () -> live takeover sessions (index.js injects the registry)
  takeoverSessions = () => [],
  // () -> { clientId, name, username, avatarUrl, online } for the
  // mother bot (index.js, from mother.user). Client id only —
  // never a token. Invite page + access buttons read this.
  motherInfo = () => null,
  // () -> { id, username, avatarUrl } for the bot owner
  // (config.ownerId + runtime-fetched profile, index.js).
  ownerInfo = () => null,
  // Runtime action hooks from index.js, keyed by action name:
  // (params) -> {ok,data?,error?} | value | Promise<...>.
  // Optional onForgetUser(userId) extra wipe (brain contexts).
  actions = {}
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

  // Sanitized, size-capped copy of the injected directory; a
  // throwing/garbage directory degrades to "no servers known"
  // (names resolve to null) instead of breaking the snapshot.
  function servers() {
    let raw;
    try { raw = typeof directory === 'function' ? directory() : directory; }
    catch { raw = null; }
    if (!Array.isArray(raw)) return [];
    const str = (v) => (typeof v === 'string' && v ? v : null);
    return raw.slice(0, MAX_SERVERS).filter((s) => s && s.id != null)
      .map((s) => ({
        id: String(s.id),
        name: str(s.name),
        iconUrl: str(s.iconUrl),
        memberCount: Number.isFinite(s.memberCount) ? s.memberCount : null,
        ownerId: isClientId(s.ownerId) ? String(s.ownerId) : null,
        ownerName: str(s.ownerName),
        motherPresent: s.motherPresent !== false,
        botsPresent: (Array.isArray(s.botsPresent) ? s.botsPresent : [])
          .filter((b) => typeof b === 'string' && b.trim())
          .map((b) => b.trim().slice(0, 64)).slice(0, 50),
        botIdsPresent: (Array.isArray(s.botIdsPresent)
          ? s.botIdsPresent : [])
          .filter((b) => typeof b === 'string' && b.trim())
          .map((b) => b.trim().slice(0, 64)).slice(0, 50),
        channels: (Array.isArray(s.channels) ? s.channels : [])
          .slice(0, MAX_CHANNELS_PER_SERVER)
          .filter((c) => c && c.id != null)
          .map((c) => ({
            id: String(c.id),
            name: str(c.name),
            type: CHANNEL_TYPES.has(c.type) ? c.type : 'text',
            parentName: str(c.parentName),
            voiceMembers: (Array.isArray(c.voiceMembers)
              ? c.voiceMembers : []).slice(0, 100)
              .filter((m) => m && m.id != null)
              .map((m) => ({
                id: String(m.id), name: str(m.name),
                avatarUrl: str(m.avatarUrl), bot: Boolean(m.bot),
                selfMute: Boolean(m.selfMute),
                selfDeaf: Boolean(m.selfDeaf),
                serverMute: Boolean(m.serverMute),
                serverDeaf: Boolean(m.serverDeaf)
              }))
          })),
        // Directory members (non-bot, capped by index + here):
        // identity source for the users snapshot.
        users: (Array.isArray(s.users) ? s.users : [])
          .slice(0, MAX_USERS_PER_SERVER)
          .filter((u) => u && u.id != null && !u.bot)
          .map((u) => ({
            id: String(u.id),
            name: str(u.name),
            displayName: str(u.displayName) ?? str(u.name),
            nickname: str(u.nickname),
            username: str(u.username),
            globalName: str(u.globalName),
            avatarUrl: str(u.avatarUrl)
          }))
      }));
  }

  function logEntries(query) {
    try {
      const out = typeof logs === 'function' ? logs(query) : [];
      return Array.isArray(out) ? out : [];
    } catch { return []; }
  }

  // Passthrough for the dashboard log viewer; dashboard.js
  // sanitizes entries before they reach a response.
  function getLogs({ n = 50, level = null } = {}) {
    return logEntries({ n, level });
  }

  function statsToday() {
    const today = new Date().toISOString().slice(0, 10);
    const stats = {
      repliesToday: 0, crashoutsToday: 0,
      vcJoinsToday: 0, errorsToday: 0
    };
    for (const entry of logEntries({ n: 1000 })) {
      if (!entry || typeof entry.at !== 'string'
        || !entry.at.startsWith(today)) continue;
      if (entry.kind === 'reply') stats.repliesToday++;
      else if (entry.kind === 'crashout') stats.crashoutsToday++;
      else if (entry.kind === 'vc-join') stats.vcJoinsToday++;
      if (entry.level === 'error') stats.errorsToday++;
    }
    return stats;
  }

  function receiptsCounts() {
    const people = state.receipts?.people;
    if (!people || typeof people !== 'object') {
      return { people: 0, entries: 0 };
    }
    let entries = 0;
    for (const person of Object.values(people)) {
      if (Array.isArray(person?.items)) entries += person.items.length;
    }
    return { people: Object.keys(people).length, entries };
  }

  function backupsList() {
    let raw;
    try {
      raw = typeof listBackups === 'function' ? listBackups() : listBackups;
    } catch { raw = null; }
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, 50).filter((b) => b && b.id != null).map((b) => {
      let size = Number.isFinite(b.size) ? b.size : null;
      if (size === null && b.manifest?.files
        && typeof b.manifest.files === 'object') {
        size = Object.values(b.manifest.files)
          .reduce((n, f) => n + (Number(f?.bytes) || 0), 0) || null;
      }
      return {
        id: String(b.id),
        at: Number.isFinite(b.at) ? b.at
          : Number.isFinite(b.createdAt) ? b.createdAt : null,
        size,
        label: typeof b.label === 'string' ? b.label : null
      };
    });
  }

  // Panic state: explicit flag, or interaction off everywhere
  // (what !quiet / clearAllModes leaves behind).
  function quietState() {
    if (state.quiet === true) return true;
    if (state.interactDefault !== false) return false;
    return Object.values(state.channels ?? {})
      .every((c) => c?.interact === false);
  }

  const splitKey = (key) => {
    const at = String(key).lastIndexOf(':');
    return at > -1
      ? [String(key).slice(0, at), String(key).slice(at + 1)]
      : [null, String(key)];
  };
  const FAMILIARITY_RANK = { stranger: 0, regular: 1, close: 2 };

  // Merge every per-person store into one row per user id:
  // directory members (name/avatar), state.people (lastSeen),
  // state.familiarity (level/grudge), receipts.people (count,
  // glazing), ragebait meters/grudges (anger/crashouts),
  // state.userControls + state.userStats.
  function usersSnapshot(serverList) {
    const rows = new Map();
    const row = (id) => {
      const key = String(id);
      if (!rows.has(key)) {
        rows.set(key, {
          id: key, name: null, avatarUrl: null,
          familiarity: 'stranger', receipts: 0, anger: 0,
          grudge: false, lastSeenAt: null,
          glazingDerived: 0, crashoutsDerived: 0,
          guildIds: new Set()
        });
      }
      return rows.get(key);
    };
    for (const server of serverList) {
      for (const user of server.users ?? []) {
        const r = row(user.id);
        r.guildIds.add(String(server.id));
        r.name ??= user.name;
        r.avatarUrl ??= user.avatarUrl;
      }
    }
    for (const [key, person] of Object.entries(state.people ?? {})) {
      if (!person || typeof person !== 'object') continue;
      const [guildId, userId] = splitKey(key);
      const r = row(userId);
      if (guildId) r.guildIds.add(String(guildId));
      r.name ??= typeof person.name === 'string' ? person.name : null;
      if (Number.isFinite(person.lastSeen)) {
        r.lastSeenAt = Math.max(r.lastSeenAt ?? 0, person.lastSeen);
      }
    }
    for (const entry of Object.values(state.familiarity ?? {})) {
      if (!entry?.userId) continue;
      const r = row(entry.userId);
      r.name ??= typeof entry.name === 'string' ? entry.name : null;
      const level = familiarityLevel(entry);
      if (FAMILIARITY_RANK[level] > FAMILIARITY_RANK[r.familiarity]) {
        r.familiarity = level;
      }
      if (Number(entry.sentiment) <= -0.35) r.grudge = true;
      if (Number.isFinite(entry.lastAt)) {
        r.lastSeenAt = Math.max(r.lastSeenAt ?? 0, entry.lastAt);
      }
    }
    for (const [key, person] of
      Object.entries(state.receipts?.people ?? {})) {
      const [guildId, userId] = splitKey(key);
      const r = row(userId);
      if (guildId) r.guildIds.add(String(guildId));
      r.name ??= typeof person?.name === 'string' ? person.name : null;
      const items = Array.isArray(person?.items) ? person.items : [];
      r.receipts += items.length;
      r.glazingDerived += items.filter((i) => i?.tag === 'glazing').length;
      for (const item of items) {
        if (Number.isFinite(item?.at)) {
          r.lastSeenAt = Math.max(r.lastSeenAt ?? 0, item.at);
        }
      }
    }
    const rb = state.ragebait ?? {};
    for (const [key, meter] of Object.entries(rb.meters ?? {})) {
      const [botId, userId] = splitKey(key);
      if (!userId) continue;
      const r = row(userId);
      try {
        r.anger = Math.max(r.anger,
          angerFor(state, { botId, userId }).value);
      } catch { /* meter shape drift never breaks snapshot */ }
      r.crashoutsDerived += Math.max(0, Math.floor(meter?.crashes) || 0);
      if (Number.isFinite(meter?.lastAt)) {
        r.lastSeenAt = Math.max(r.lastSeenAt ?? 0, meter.lastAt);
      }
    }
    for (const [key, grudge] of Object.entries(rb.grudges ?? {})) {
      const [, userId] = splitKey(key);
      if (userId && Number(grudge) > 0) row(userId).grudge = true;
    }
    for (const id of Object.keys(state.userControls ?? {})) row(id);
    for (const id of Object.keys(state.userStats ?? {})) row(id);
    return [...rows.values()]
      .sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0)
        || String(a.name ?? '').localeCompare(String(b.name ?? '')))
      .slice(0, MAX_USERS)
      .map((r) => {
        const stats = normalizeUserStats(state.userStats?.[r.id]);
        return {
          id: r.id,
          guildIds: [...r.guildIds],
          name: r.name ?? 'someone',
          avatarUrl: r.avatarUrl,
          familiarity: r.familiarity,
          receipts: r.receipts,
          anger: r.anger,
          grudge: r.grudge,
          lastSeenAt: r.lastSeenAt,
          stats: {
            roasted: stats.roasted,
            crashoutsCaused: Math.max(
              stats.crashoutsCaused, r.crashoutsDerived),
            glazing: Math.max(stats.glazing, r.glazingDerived)
          },
          controls: userControlsFor(state, r.id)
        };
      });
  }

  function presetsList() {
    return [
      ...Object.keys(BUILTIN_PRESETS).map((name) => (
        { name, builtin: true })),
      ...Object.keys(state.customPresets ?? {})
        .filter((name) => !BUILTIN_PRESETS[name])
        .map((name) => ({ name, builtin: false }))
    ];
  }

  function slangList() {
    try {
      return slangCandidates(state, { all: true, limit: 100 })
        .map((c) => c.phrase);
    } catch { return []; }
  }

  // Compact doctor summary (full !doctor stays in commands.js).
  function doctorLines({ live, asleep, voiceIds, serverList, stats }) {
    const channels = Object.values(state.channels ?? {});
    // shareAiKey defaults off by design — not a system being off.
    const systemsOff = SYSTEM_KEYS
      .filter((k) => k !== 'shareAiKey' && !systemEnabled(state, k));
    const backups = backupsList();
    const receipts = receiptsCounts();
    const lines = [
      `bots ${live.size}/${store.all().length} online`
        + ` · ${asleep.size} asleep · ${voiceIds.size} in voice`,
      `servers ${serverList.length} · channels known ${channels.length}`
        + ` · interact on ${channels.filter((c) => c.interact !== false).length}`,
      `quiet ${quietState() ? 'ON (panic)' : 'off'}`
        + ` · interact default ${state.interactDefault !== false ? 'on' : 'off'}`,
      `systems off: ${systemsOff.length ? systemsOff.join(', ') : 'none'}`,
      `people remembered ${Object.keys(state.people ?? {}).length}`
        + ` · receipts ${receipts.entries} on ${receipts.people} people`,
      `alerts ${state.alerts?.enabled === false ? 'off' : 'on'}`
        + ` · backups ${backups.length}`
        + (backups[0] ? ` (latest ${backups[0].id})` : ''),
      `trends ${(state.trends ?? []).length}`
        + ` · slang candidates ${slangList().length}`,
      `today: ${stats.repliesToday} replies`
        + ` · ${stats.crashoutsToday} crashouts`
        + ` · ${stats.vcJoinsToday} vc joins`
        + ` · ${stats.errorsToday} errors`
    ];
    return lines.slice(0, 60);
  }

  // Free-AI snapshot for the dashboard AI page: mode reflects the
  // dashboard toggle (systems.freeAi) over env resolution; provider
  // rows are usage only, never keys. shareAiKey (default OFF) +
  // per-server key status (set-or-not booleans only) ride along.
  function aiSnapshot(serverList = []) {
    const resolved = resolveAiConfig(process.env);
    let rows = [];
    try { rows = aiStatus?.()?.status ?? []; } catch { rows = []; }
    const toggleOn = systemEnabled(state, 'freeAi');
    const configured = resolved.providers.length > 0;
    const mode = configured && toggleOn ? 'free' : 'off';
    const info = aiDoctorInfo({
      env: process.env,
      status: rows.length ? rows : null
    });
    const lines = [...info.lines];
    if (configured && !toggleOn) {
      lines.unshift('toggled off here — local engine only, zero ai calls');
    }
    const remaining = rows.length
      ? rows.reduce((n, r) => n + (r.exhausted || !r.budget
        ? 0 : Math.max(0, r.budget - (r.attempts ?? r.used))), 0)
      : null;
    // Per-server keys: every known server (directory) plus any
    // guild with a key that is no longer in the directory.
    // Booleans only — a key value must never reach this snapshot
    // (dashboard.js sanitizes again as a second line).
    let keyRows = [];
    try {
      const raw = typeof guildKeysStatus === 'function'
        ? guildKeysStatus() : guildKeysStatus;
      if (Array.isArray(raw)) keyRows = raw;
    } catch { keyRows = []; }
    const keyByGuild = new Map(keyRows
      .filter((r) => r && r.guildId != null)
      .map((r) => [String(r.guildId), r]));
    const guildIds = new Set([
      ...serverList.map((s) => s.id), ...keyByGuild.keys()
    ]);
    const nameByGuild = new Map(serverList.map((s) => [s.id, s.name]));
    const guildKeys = [...guildIds].slice(0, 100).map((guildId) => {
      const r = keyByGuild.get(guildId);
      return {
        guildId,
        name: nameByGuild.get(guildId) ?? null,
        groq: r?.groq === true,
        gemini: r?.gemini === true,
        updatedAt: Number.isFinite(r?.updatedAt) ? r.updatedAt : null
      };
    });
    return {
      mode, auto: resolved.auto, configured,
      providers: rows, remaining, lines,
      shareAiKey: state.systems?.shareAiKey === true,
      guildKeys
    };
  }

  // Invite page data: mother + every army bot with a known client
  // id (rec.discordId from the store, mother from index.js).
  // Invite URLs carry minimal per-role permissions (invite.js);
  // tokens never appear here.
  function invitesSnapshot(live) {
    let mother = null;
    try { mother = motherInfo() ?? null; } catch { mother = null; }
    let owner = null;
    try { owner = ownerInfo() ?? null; } catch { owner = null; }
    const str = (v) => (typeof v === 'string' && v.trim()
      ? v.trim().slice(0, 100) : null);
    const motherId = isClientId(mother?.clientId)
      ? String(mother.clientId) : null;
    const ownerId = isClientId(owner?.id) ? String(owner.id) : null;
    return {
      owner: ownerId ? {
        id: ownerId,
        username: str(owner.username),
        avatarUrl: str(owner.avatarUrl),
        profileUrl: userProfileUrl(ownerId)
      } : null,
      mother: {
        clientId: motherId,
        name: str(mother?.name) ?? str(mother?.username) ?? 'mother',
        username: str(mother?.username),
        avatarUrl: str(mother?.avatarUrl),
        online: mother?.online === true,
        inviteUrl: motherId ? motherInviteUrl(motherId) : null,
        permissions: invitePermissions('mother').bits
      },
      army: store.all().map((rec) => {
        let avatarUrl = null;
        try { avatarUrl = botAvatar ? botAvatar(rec) : null; }
        catch { avatarUrl = null; }
        const clientId = isClientId(rec.discordId)
          ? String(rec.discordId) : null;
        return {
          botId: rec.id,
          label: rec.label,
          displayName: rec.displayName ?? null,
          username: rec.discordUsername ?? null,
          avatarUrl: avatarUrl ?? rec.customAvatarUrl ?? null,
          clientId,
          online: live.has(rec.id),
          inviteUrl: clientId ? armyInviteUrl(clientId) : null
        };
      }),
      armyPermissions: invitePermissions('army').bits
    };
  }

  // Servers page data: every guild the bots are in (directory)
  // merged with every whitelist record (incl. guilds they left),
  // pending first so decisions surface at the top.
  function serverAccessSnapshot(serverList) {
    ensureWhitelistState(state);
    const byId = new Map();
    for (const s of serverList) {
      byId.set(s.id, {
        guildId: s.id,
        name: s.name,
        iconUrl: s.iconUrl,
        memberCount: s.memberCount,
        ownerId: s.ownerId ?? null,
        ownerName: s.ownerName ?? null,
        motherPresent: s.motherPresent !== false,
        botsPresent: s.botsPresent ?? [],
        present: true
      });
    }
    for (const [guildId, entry] of
      Object.entries(state.serverWhitelist)) {
      const row = byId.get(guildId) ?? {
        guildId, name: entry.name ?? null, iconUrl: null,
        memberCount: null, ownerId: entry.ownerId ?? null,
        ownerName: null, motherPresent: false, botsPresent: [],
        present: false
      };
      row.name ??= entry.name ?? null;
      row.ownerId ??= entry.ownerId ?? null;
      byId.set(guildId, row);
    }
    const rank = { pending: 0, denied: 1, unknown: 2, approved: 3 };
    const servers = [...byId.values()].map((row) => {
      const entry = state.serverWhitelist[row.guildId] ?? null;
      return {
        ...row,
        status: whitelistStatus(state, row.guildId),
        at: entry?.at ?? null,
        by: entry?.by ?? null,
        leftAt: entry?.leftAt ?? null,
        joins: entry?.joins ?? 0,
        lastJoinAt: entry?.lastJoinAt ?? null
      };
    }).sort((a, b) => rank[a.status] - rank[b.status]
      || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    return {
      config: { ...state.whitelistConfig },
      migratedAt: state.whitelistMigratedAt,
      summary: whitelistSummary(state),
      servers,
      audit: [...state.whitelistAudit].reverse().slice(0, 50)
    };
  }

  function getSettings() {
    const live = ids(liveIds);
    const asleep = ids(asleepIds);
    const voiceIds = ids(inVoiceIds);
    const serverList = servers();
    const serverById = new Map(serverList.map((s) => [s.id, s]));
    // channelId -> directory location, for name/guild/type lookup.
    const channelHome = new Map();
    for (const server of serverList) {
      for (const ch of server.channels) {
        if (!channelHome.has(ch.id)) {
          channelHome.set(ch.id, { ...ch, guildId: server.id,
            guildName: server.name });
        }
      }
    }
    const channels = {};
    for (const [id, c] of Object.entries(state.channels ?? {})) {
      const home = channelHome.get(id) ?? null;
      const blacklist = home
        ? normalizeChannelAccess(
          state.guilds?.[home.guildId]?.channelAccess).blacklist
        : [];
      channels[id] = {
        name: home?.name ?? null,
        guildId: home?.guildId ?? null,
        guildName: home?.guildName ?? null,
        type: home?.type ?? null,
        blacklisted: blacklist.includes(id),
        interact: c.interact !== false,
        reply: Boolean(c.reply),
        react: Boolean(c.react),
        autoChat: c.autoChat === undefined ? null : c.autoChat,
        vibe: c.vibe ?? 'normal',
        speed: c.speed ?? null,
        repeatEnabled: (c.repeatMode ?? state.repeatGlobal?.mode
          ?? 'twist') !== 'off' && c.repeatEnabled !== false,
        repeatMode: c.repeatMode ?? state.repeatGlobal?.mode ?? 'twist',
        repeatRate: c.repeatRate ?? state.repeatGlobal?.rate ?? 0.08,
        reactRate: c.reactRate ?? 0.15,
        banterScale: c.banterScale ?? 1,
        revival: c.revival !== false,
        speakReplies: Boolean(c.speakReplies)
      };
    }
    // State guilds plus any directory server with no state entry
    // yet (defaults shown; a patch creates the state entry).
    const guilds = {};
    const guildIds = new Set([
      ...Object.keys(state.guilds ?? {}),
      ...serverList.map((s) => s.id)
    ]);
    for (const id of guildIds) {
      const g = state.guilds?.[id] ?? {};
      const vcAuto = normalizeVcAuto(g.vcAuto);
      guilds[id] = {
        name: serverById.get(id)?.name ?? null,
        iconUrl: serverById.get(id)?.iconUrl ?? null,
        welcome: {
          enabled: g.welcome?.enabled !== false,
          channelId: g.welcome?.channelId ?? null
        },
        channelAccess: normalizeChannelAccess(g.channelAccess),
        vcAuto: {
          enabled: vcAuto.enabled,
          minHumans: vcAuto.minHumans,
          maxBots: vcAuto.maxBots
        },
        // Join-to-create lobby; channelId null = off (min/max/
        // groupName keep the last draft so re-enabling is easy).
        jtc: (() => {
          const jtc = normalizeJtc(g.jtc);
          if (jtc) {
            return {
              channelId: jtc.channelId, min: jtc.min, max: jtc.max,
              groupName: jtc.groupName ?? null
            };
          }
          const draft = (g.jtcDraft && typeof g.jtcDraft === 'object')
            ? g.jtcDraft : {};
          return {
            channelId: null,
            min: Number.isFinite(draft.min) ? draft.min : 3,
            max: Number.isFinite(draft.max) ? draft.max : 5,
            groupName: typeof draft.groupName === 'string'
              ? draft.groupName : null
          };
        })()
      };
    }
    const stats = statsToday();
    return {
      meta: {
        version: process.env.npm_package_version || '3.15.0',
        uptimeSec: Math.floor(process.uptime())
      },
      servers: serverList,
      invites: invitesSnapshot(live),
      whitelist: serverAccessSnapshot(serverList),
      migration: migrationSnapshot(state),
      features: {
        ragebait: normalizeRagebait(state.ragebaitConfig),
        religionHelp: systemEnabled(state, 'religionHelp'),
        receipts: receiptsCounts(),
        ai: aiSnapshot(serverList)
      },
      stats,
      global: {
        presenceEnabled: state.presenceEnabled !== false,
        sleepEnabled: state.sleepEnabled !== false,
        interactDefault: state.interactDefault !== false,
        chatSpeed: state.chatSpeed ?? 1,
        scheduleForceOff: state.scheduleForceOff === true,
        repeatMode: state.repeatGlobal?.mode ?? 'twist',
        repeatRate: state.repeatGlobal?.rate ?? 0.08,
        voiceEngine: state.voiceEngine ?? speakEngineMode(),
        voiceQuality: state.voiceQuality ?? speakQuality(),
        voiceEngineStatus: describeSpeakEngine(),
        voiceEngineVoices: speakEngineStatus().piper.voices
      },
      automation: normalizeAutomation(state.automation),
      systems: {
        ...Object.fromEntries(
          SYSTEM_KEYS.map((k) => [k, systemEnabled(state, k)])),
        // shareAiKey defaults OFF (unlike the kill switches):
        // only an explicit true counts.
        shareAiKey: state.systems?.shareAiKey === true
      },
      channels,
      guilds,
      bots: store.all().map((rec) => {
        let avatarUrl = null;
        try { avatarUrl = botAvatar ? botAvatar(rec) : null; }
        catch { avatarUrl = null; }
        const p = personalityFor(rec);
        return {
          id: rec.id,
          label: rec.label,
          displayName: rec.displayName ?? null,
          username: rec.discordUsername ?? null,
          avatarUrl: avatarUrl ?? rec.customAvatarUrl ?? null,
          enabled: rec.enabled !== false,
          listener: Boolean(rec.listener),
          schedule: rec.schedule ? formatSchedule(rec.schedule) : null,
          pitch: rec.pitch ?? null,
          voiceRate: rec.voiceRate ?? null,
          online: live.has(rec.id),
          guildIds: serverList
            .filter((s) => (s.botIdsPresent ?? []).includes(rec.id))
            .map((s) => s.id),
          scopeGuildId: rec.scopeGuildId ?? null,
          asleep: asleep.has(rec.id),
          inVoice: voiceIds.has(rec.id),
          ...(() => {
            let vs = null;
            try { vs = voiceStateOf(rec); } catch { vs = null; }
            return {
              voiceChannelId: vs?.channelId ?? null,
              voiceGuildId: vs?.guildId ?? null,
              voiceMuted: Boolean(vs?.muted),
              voiceDeafened: Boolean(vs?.deafened),
              // Multi-server: one entry per guild VC slot.
              voiceStates: (vs?.states ?? (vs ? [vs] : [])).map((x) => ({
                channelId: x.channelId ?? null,
                guildId: x.guildId ?? null,
                muted: Boolean(x.muted),
                deafened: Boolean(x.deafened)
              }))
            };
          })(),
          personality: {
            archetype: p.archetype,
            archetypeLabel: p.archetypeLabel,
            dialect: p.dialect,
            humor: p.humor,
            typing: p.typing,
            warmth: p.warmth,
            chaos: p.chaos,
            mean: p.mean,
            energy: p.energy
          }
        };
      }),
      groups: listGroups(state).map((g) => ({
        name: g.name,
        leaderId: g.leaderId ?? null,
        memberIds: g.memberIds ?? [],
        guildId: g.guildId ?? null,
        // Full settings/automation (dashboard sanitizes
        // primitives; channels lists ride along).
        settings: {
          ...(g.settings ?? {}),
          vibe: g.settings?.vibe ?? null,
          niche: g.settings?.niche ?? null,
          sleepExempt: Boolean(g.settings?.sleepExempt),
          channels: {
            text: [...(g.settings?.channels?.text ?? [])],
            voice: [...(g.settings?.channels?.voice ?? [])]
          }
        },
        automation: { ...(g.automation ?? {}) }
      })),
      presets: presetsList(),
      users: usersSnapshot(serverList),
      backups: backupsList(),
      alerts: { enabled: state.alerts?.enabled !== false },
      doctor: {
        lines: doctorLines({ live, asleep, voiceIds, serverList, stats })
      },
      trends: (Array.isArray(state.trends) ? state.trends : [])
        .filter((t) => typeof t === 'string').slice(0, 50),
      slangCandidates: slangList(),
      quiet: quietState(),
      takeover: (() => {
        try {
          const list = takeoverSessions();
          return Array.isArray(list) ? list : [];
        } catch { return []; }
      })(),
      status: {
        online: live.size,
        total: store.all().length,
        inVoice: typeof inVoice === 'function' ? inVoice() : inVoice
      }
    };
  }

  async function updateSettings(patch = {}) {
    // shareAiKey rides in state.systems (v3 default OFF). Capture
    // + re-apply it after every other section, so an unrelated
    // toggle/save can never reset sharing either way.
    let shareAiKey = state.systems?.shareAiKey === true
      ? true : undefined;
    if (typeof patch.systems?.shareAiKey === 'boolean') {
      shareAiKey = patch.systems.shareAiKey;
    }
    if (typeof patch.features?.ai?.shareAiKey === 'boolean') {
      shareAiKey = patch.features.ai.shareAiKey;
    }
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
      if (g.repeatMode !== undefined || g.repeatRate !== undefined) {
        state.repeatGlobal = {
          mode: g.repeatMode ?? state.repeatGlobal?.mode ?? 'twist',
          rate: g.repeatRate ?? state.repeatGlobal?.rate ?? 0.08
        };
      }
      if (g.voiceEngine !== undefined) {
        const mode = normalizeSpeakEngineMode(g.voiceEngine);
        if (mode) {
          state.voiceEngine = mode;
          setSpeakEngineMode(mode);
        }
      }
      if (g.voiceQuality !== undefined) {
        const quality = normalizeSpeakQuality(g.voiceQuality);
        if (quality) {
          state.voiceQuality = quality;
          setSpeakQuality(quality);
        }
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
    // Systems kill switches (shareAiKey handled above/below)
    if (patch.systems) {
      for (const [key, on] of Object.entries(patch.systems)) {
        if (key === 'shareAiKey') continue;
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
        if (guildPatch.jtc) {
          // Merge over current lobby (or draft when off);
          // channelId null turns JTC off, min/max/groupName
          // are kept as a draft for re-enabling.
          const current = normalizeJtc(guild.jtc);
          const draft = (guild.jtcDraft
            && typeof guild.jtcDraft === 'object') ? guild.jtcDraft : {};
          const merged = {
            channelId: current?.channelId ?? null,
            min: current?.min ?? draft.min ?? 3,
            max: current?.max ?? draft.max ?? 5,
            groupName: current?.groupName ?? draft.groupName ?? null
          };
          for (const key of ['channelId', 'min', 'max', 'groupName']) {
            if (guildPatch.jtc[key] !== undefined) {
              merged[key] = guildPatch.jtc[key];
            }
          }
          guild.jtc = normalizeJtc(merged);
          if (guild.jtc) delete guild.jtcDraft;
          else {
            guild.jtcDraft = {
              min: merged.min, max: merged.max,
              groupName: merged.groupName ?? null
            };
          }
        }
        if (guildPatch.vcAuto) {
          // Merge over current (keeps cooldownMs/leaveEmptyMs),
          // only the three dashboard-writable fields.
          const merged = { ...normalizeVcAuto(guild.vcAuto) };
          for (const key of ['enabled', 'minHumans', 'maxBots']) {
            if (guildPatch.vcAuto[key] !== undefined) {
              merged[key] = guildPatch.vcAuto[key];
            }
          }
          guild.vcAuto = normalizeVcAuto(merged);
        }
      }
    }
    // Features: ragebait config + religion-help kill switch
    if (patch.features) {
      if (patch.features.ragebait) {
        const merged = { ...normalizeRagebait(state.ragebaitConfig) };
        for (const key of ['enabled', 'rate']) {
          if (patch.features.ragebait[key] !== undefined) {
            merged[key] = patch.features.ragebait[key];
          }
        }
        state.ragebaitConfig = normalizeRagebait(merged);
      }
      if (patch.features.religionHelp !== undefined) {
        setSystemEnabled(state, 'religionHelp',
          Boolean(patch.features.religionHelp));
      }
      if (patch.features.ai?.mode) {
        setSystemEnabled(state, 'freeAi',
          patch.features.ai.mode === 'free');
      }
    }
    // Receipts: clear-all only (entries are never editable here)
    if (patch.receipts?.clearAll) {
      if (state.receipts && typeof state.receipts === 'object') {
        state.receipts.people = {};
      } else {
        state.receipts = { people: {} };
      }
    }
    // Users: controls only, merged into state.userControls[id].
    if (patch.users) {
      for (const entry of patch.users) {
        if (!entry?.id) {
          return { ok: false, error: 'users entry needs an id' };
        }
        setUserControls(state, entry.id, entry.controls ?? {});
      }
    }
    // Bots: enabled/listener/pitch/schedule, addressed by id.
    if (patch.bots) {
      for (const entry of patch.bots) {
        const rec = store.byId(entry.id);
        if (!rec) return { ok: false, error: `unknown bot ${entry.id}` };
        const { id, schedule, personality, ...rest } = entry;
        if (Object.keys(rest).length) store.update(id, rest);
        if (personality) {
          // Same persistence as !personality: sync advanced drift
          // into the record first, then setPersonalityTrait ->
          // store.update (which normalizes). Archetype first —
          // it resets stored traits (drift kept) — so a dialect
          // in the same patch lands on the new archetype.
          let current = store.byId(id) ?? rec;
          effectivePersonality(state, current);
          for (const trait of ['archetype', 'dialect']) {
            if (personality[trait] === undefined) continue;
            const result = setPersonalityTrait(
              current, trait, personality[trait]);
            if (!result.ok) return { ok: false, error: result.error };
            store.update(id, {
              personality: normalizePersonality(result.personality, current)
            });
            current = store.byId(id)
              ?? { ...current, personality: result.personality };
          }
        }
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
    // Server whitelist auto-leave config (toggle + grace hours).
    if (patch.whitelistConfig) {
      setWhitelistConfig(state, patch.whitelistConfig);
    }
    if (shareAiKey !== undefined) {
      state.systems = (state.systems && typeof state.systems === 'object')
        ? state.systems : {};
      state.systems.shareAiKey = shareAiKey;
    }
    save();
    refresh();
    return { ok: true };
  }

  // --- dashboard actions -------------------------------------------
  const RUNTIME_ACTIONS = new Set([
    'wakeAll', 'convo', 'stopConvo', 'summon', 'say', 'pack',
    'userDebate', 'userHype', 'userCompliment', 'backupNow',
    'restoreBackup', 'alertsTest', 'aiTest', 'renameBot', 'pfpBot',
    'addBot', 'removeBot', 'takeoverStart', 'takeoverRelease',
    'takeoverFeed', 'takeoverSend', 'takeoverTyping',
    'takeoverReact', 'takeoverDelete', 'mentionSearch', 'liveFeed',
    'vcJoin', 'vcLeave', 'vcState', 'vcSpeak', 'runCommand', 'tokenBulk',
    'migrationSetInvite', 'migrationSetMessage',
    'migrationPreview', 'migrationStart', 'migrationPause',
    'migrationResume', 'migrationStop', 'migrationStatus',
    'migrationApproveTarget'
  ]);

  function normalizeActionResult(result, action) {
    if (result && typeof result === 'object' && 'ok' in result) {
      return result.ok
        ? { ok: true, ...(result.data !== undefined
          ? { data: result.data } : {}) }
        : { ok: false, error: String(result.error ?? `${action} failed`) };
    }
    if (result === false) return { ok: false, error: `${action} failed` };
    return { ok: true, ...(result !== undefined && result !== true
      ? { data: result } : {}) };
  }

  async function runHook(action, params) {
    const hook = actions?.[action];
    if (typeof hook !== 'function') {
      return { ok: false, error: `${action} not wired` };
    }
    return normalizeActionResult(await hook(params), action);
  }

  const botNames = () => store.all()
    .flatMap((r) => [r.label, r.displayName, r.discordUsername])
    .filter(Boolean);

  function memoryView(userId) {
    const ml = ensureMemoryLong(state);
    const people = [];
    const lines = [];
    for (const [key, person] of Object.entries(ml.people ?? {})) {
      const [guildId, id] = splitKey(key);
      if (id !== String(userId)) continue;
      const items = (person.items ?? []).map((item) => ({
        kind: item.kind, topic: item.topic,
        detail: item.detail ?? null, stance: item.stance ?? null,
        refs: item.refs ?? 1, lastAt: item.lastAt ?? null
      }));
      people.push({ guildId, name: person.name ?? null, items });
      for (const item of items) {
        lines.push(`- ${item.kind}: ${item.topic}`
          + (item.detail ? ` — "${item.detail}"` : '')
          + (item.stance ? ` (${item.stance})` : ''));
      }
    }
    // People-memory summary alongside long memory.
    const facts = [];
    for (const [key, person] of Object.entries(state.people ?? {})) {
      const [, id] = splitKey(key);
      if (id !== String(userId) || !person) continue;
      const top = (list) => (list ?? []).slice(0, 3)
        .map((e) => e.value).filter(Boolean);
      facts.push({
        name: person.name ?? null, messages: person.messages ?? 0,
        likes: top(person.likes), dislikes: top(person.dislikes),
        topics: top(person.topics), lastSeen: person.lastSeen ?? null
      });
    }
    return {
      ok: true,
      data: {
        userId: String(userId), people, facts,
        lines: lines.length ? lines.slice(0, 40)
          : ['no long memory for this user']
      }
    };
  }

  function receiptsView(userId) {
    const items = [];
    for (const [key, person] of
      Object.entries(state.receipts?.people ?? {})) {
      const [guildId, id] = splitKey(key);
      if (id !== String(userId)) continue;
      for (const item of person?.items ?? []) {
        items.push({
          guildId, text: item.text, tag: item.tag, at: item.at ?? null
        });
      }
    }
    items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    return {
      ok: true,
      data: {
        userId: String(userId), items: items.slice(0, 60),
        lines: items.length
          ? items.slice(0, 30).map((i) => `[${i.tag}] ${i.text}`)
          : ['no receipts on this user yet']
      }
    };
  }

  function forgetUser(userId) {
    const id = String(userId);
    const counts = forgetEverywhere(state,
      { userId: id, allGuilds: true });
    const memory = forgetMemoryLongUser(state,
      { userId: id, allGuilds: true });
    const receipts = forgetReceipts(state, { userId: id });
    if (state.userControls) delete state.userControls[id];
    if (state.userStats) delete state.userStats[id];
    const rb = state.ragebait ?? {};
    for (const map of [rb.meters, rb.grudges]) {
      for (const key of Object.keys(map ?? {})) {
        if (splitKey(key)[1] === id) delete map[key];
      }
    }
    // Brain contexts live outside state (index hook).
    try { actions?.onForgetUser?.(id); } catch { /* state wipe stands */ }
    save();
    refresh();
    return {
      ok: true,
      data: { userId: id, counts, memory, receipts }
    };
  }

  // State-only quiet fallback (index hook does the full runtime
  // version: stops convos/games, leaves voice, systems off).
  function quietFallback(on) {
    if (on) {
      state.interactDefault = false;
      for (const c of Object.values(state.channels ?? {})) {
        c.reply = false; c.react = false;
        c.autoChat = null; c.interact = false;
      }
      for (const g of Object.values(state.guilds ?? {})) {
        g.autoJoin = null;
      }
    } else {
      state.interactDefault = true;
      for (const c of Object.values(state.channels ?? {})) {
        c.interact = true;
      }
    }
    save();
    refresh();
    return { ok: true, data: { quiet: quietState() } };
  }

  async function performAction(action, params = {}) {
    const p = (params && typeof params === 'object') ? params : {};
    try {
      if (RUNTIME_ACTIONS.has(action)) return await runHook(action, p);
      switch (action) {
        case 'quiet': {
          if (typeof actions?.quiet === 'function') {
            return await runHook('quiet', p);
          }
          return quietFallback(p.on !== false);
        }
        case 'alertsToggle': {
          if (typeof actions?.alertsToggle === 'function') {
            return await runHook('alertsToggle', p);
          }
          const enabled = setAlertsEnabled(
            state, (p.enabled ?? p.on) !== false);
          save();
          return { ok: true, data: { enabled } };
        }
        case 'applyPreset': {
          // No scope/channel (dashboard preset button) = global.
          const scope = ['channel', 'global', 'group']
            .includes(p.scope) ? p.scope
            : p.channelId ? 'channel' : 'global';
          let guildId = p.guildId ?? null;
          if (!guildId && p.channelId) {
            guildId = servers()
              .find((s) => s.channels.some((c) => c.id === String(p.channelId)))
              ?.id ?? null;
          }
          const result = applyPreset(state, p.name, scope, {
            channelId: p.channelId ?? null, guildId,
            groupName: p.groupName ?? p.group ?? null
          });
          if (!result.ok) return { ok: false, error: result.error };
          save();
          refresh();
          return { ok: true, data: result };
        }
        case 'groupCreate': {
          const result = createGroup(state, p.name,
            Array.isArray(p.memberIds) ? p.memberIds : [],
            store.all(), { guildId: p.guildId ?? null });
          if (!result.ok) return { ok: false, error: result.error };
          save();
          refresh();
          return {
            ok: true,
            data: {
              name: result.group.name,
              memberIds: result.group.memberIds,
              leaderId: result.group.leaderId
            }
          };
        }
        case 'groupDelete': {
          const result = deleteGroup(state, p.name);
          if (!result.ok) return { ok: false, error: result.error };
          save();
          refresh();
          return { ok: true, data: { name: result.name } };
        }
        case 'groupLeader': {
          const result = setGroupLeader(
            state, p.name, p.botId, store.all());
          if (!result.ok) return { ok: false, error: result.error };
          save();
          refresh();
          return {
            ok: true,
            data: { name: result.group.name, leaderId: result.leaderId }
          };
        }
        case 'groupMember': {
          const result = groupMembership(
            state, p.name, p.botId, store.all(), p.add !== false);
          if (!result.ok) return { ok: false, error: result.error };
          save();
          refresh();
          return {
            ok: true,
            data: {
              name: result.group.name,
              memberIds: result.group.memberIds,
              leaderId: result.leaderId
            }
          };
        }
        case 'trendAdd': {
          const text = String(p.text ?? '').trim().slice(0, 80);
          if (!text) return { ok: false, error: 'trend text is empty' };
          if (containsSlur(text)) {
            return { ok: false, error: 'not adding that as a trend' };
          }
          state.trends = Array.isArray(state.trends) ? state.trends : [];
          if (state.trends.length >= 50
            && !state.trends.includes(text)) {
            return { ok: false, error: 'trend list full (50)' };
          }
          if (!state.trends.includes(text)) state.trends.push(text);
          save();
          refresh();
          return { ok: true, data: { trends: [...state.trends] } };
        }
        case 'trendRemove': {
          const text = String(p.text ?? '').trim();
          state.trends = Array.isArray(state.trends) ? state.trends : [];
          const before = state.trends.length;
          state.trends = state.trends.filter((t) => t !== text);
          if (state.trends.length === before) {
            return { ok: false, error: `no trend "${text}"` };
          }
          save();
          refresh();
          return { ok: true, data: { trends: [...state.trends] } };
        }
        case 'slangApprove': {
          const result = approveSlang(state, p.word ?? p.phrase,
            { botNames: botNames() });
          if (!result.ok) {
            return {
              ok: false,
              error: `slang not approved (${result.reason})`
            };
          }
          save();
          refresh();
          return { ok: true, data: { phrase: result.phrase } };
        }
        case 'slangReject': {
          const result = rejectSlang(state, p.word ?? p.phrase);
          if (!result.ok) {
            return {
              ok: false,
              error: `slang not rejected (${result.reason})`
            };
          }
          save();
          refresh();
          return { ok: true, data: { phrase: result.phrase } };
        }
        case 'memoryView':
          if (!p.userId) return { ok: false, error: 'userId required' };
          return memoryView(p.userId);
        case 'receiptsView':
          if (!p.userId) return { ok: false, error: 'userId required' };
          return receiptsView(p.userId);
        case 'forgetUser':
          if (!p.userId) return { ok: false, error: 'userId required' };
          return forgetUser(p.userId);
        case 'whitelistApprove':
        case 'whitelistDeny':
        case 'whitelistRemove': {
          const guildId = isClientId(p.guildId)
            ? String(p.guildId) : null;
          if (!guildId) return { ok: false, error: 'guildId required' };
          ensureWhitelistState(state);
          const known = servers().find((s) => s.id === guildId);
          const name = known?.name
            ?? state.serverWhitelist[guildId]?.name ?? null;
          if (action === 'whitelistRemove') {
            if (!removeWhitelist(state, guildId, { by: 'dashboard' })) {
              return { ok: false, error: 'no whitelist record for that server' };
            }
          } else {
            // Approving a guild with no record and no bots in it
            // is a pre-approval: the record alone makes a later
            // join stick instead of instant-leaving.
            const preApprove = action === 'whitelistApprove'
              && !known && !state.serverWhitelist[guildId];
            setWhitelistStatus(state, guildId,
              action === 'whitelistApprove' ? 'approved' : 'denied',
              {
                by: 'dashboard', name,
                ownerId: known?.ownerId ?? null,
                auditAction: preApprove ? 'pre-approve' : null
              });
          }
          save();
          refresh();
          logEvent(action === 'whitelistRemove'
            ? 'whitelist-remove'
            : action === 'whitelistApprove'
              ? 'whitelist-approve' : 'whitelist-deny',
          { detail: `guild ${guildId} via dashboard` });
          return {
            ok: true,
            data: {
              guildId, name,
              status: whitelistStatus(state, guildId)
            }
          };
        }
        default:
          return { ok: false, error: `unknown action ${action}` };
      }
    } catch (e) {
      // Never echo a token back, even inside an error message.
      let message = String(e?.message ?? e ?? 'action failed');
      if (p.token) message = message.split(String(p.token)).join('«token»');
      return { ok: false, error: message.slice(0, 300) };
    }
  }

  return { getSettings, updateSettings, getLogs, performAction };
}
