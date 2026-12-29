// Config system tests: presets (apply/save/load/delete, scopes),
// groups (CRUD, membership by id across rename, settings), the
// documented resolution order, automation/active-hours, the panel
// state machine with mocked clicks, and the v5 state migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPreset, automationAllows, createGroup, deleteCustomPreset,
  deleteGroup, dutyGroup, ensureConfigState, filterDutyPool,
  getGroup, getPreset, groupMembership, inActiveHours,
  listGroups, presetNames, resolveSetting, saveCustomPreset,
  setGroupSetting, sleepExemptIds
} from '../src/config.js';
import {
  buildPanelView, handlePanelAction, panelSession, registerPanel,
  toPayload
} from '../src/panel.js';

const records = [
  { id: 'b1', label: 'friday', displayName: 'Big Friday', aliases: ['fri'] },
  { id: 'b2', label: 'edith', displayName: null, aliases: [] },
  { id: 'b3', label: 'jarvis', displayName: null, aliases: [] }
];
const freshState = () => ensureConfigState({
  channels: { c1: { vibe: 'normal' }, c2: {} },
  guilds: { g1: { welcome: { enabled: true, channelId: null } } },
  presenceEnabled: true, sleepEnabled: true, chatSpeed: 1,
  interactDefault: true, trends: []
});

test('built-in presets apply at channel scope only', () => {
  const state = freshState();
  const result = applyPreset(state, 'chaotic', 'channel', { channelId: 'c1' });
  assert.equal(result.ok, true);
  assert.equal(state.channels.c1.vibe, 'chaotic');
  assert.equal(state.channels.c1.autoChat, true);
  assert.equal(state.channels.c1.repeatRate, 0.2);
  // Other channel + automation untouched at channel scope.
  assert.equal(state.channels.c2.vibe, undefined);
  assert.equal(state.automation.banterScale, 1);
});

test('global preset writes all channels, guild defaults, automation', () => {
  const state = freshState();
  const result = applyPreset(state, 'ghost', 'global',
    { channelId: 'c1', guildId: 'g1' });
  assert.equal(result.ok, true);
  assert.equal(state.channels.c1.autoChat, false);
  assert.equal(state.channels.c2.autoChat, false);
  assert.equal(state.channels.c2.repeatEnabled, false);
  assert.equal(state.guilds.g1.defaults.vibe, 'chill');
  assert.equal(state.automation.revival, false);
  // Interaction stays on in ghost (answers when spoken to).
  assert.equal(state.channels.c1.interact, true);
});

test('auto preset turns the automation bundle on', () => {
  const state = freshState();
  applyPreset(state, 'auto', 'global', { channelId: 'c1', guildId: 'g1' });
  assert.equal(state.automation.autoMode, true);
  assert.equal(state.automation.revival, true);
  assert.equal(state.guilds.g1.welcome.enabled, true);
  assert.equal(state.presenceEnabled, true);
  assert.equal(state.sleepEnabled, true);
});

test('custom presets save, load, delete; built-ins protected', () => {
  const state = freshState();
  state.channels.c1.vibe = 'chaotic';
  state.channels.c1.repeatRate = 0.33;
  const saved = saveCustomPreset(state, 'My Vibe!', { channelId: 'c1', guildId: 'g1' });
  assert.equal(saved.ok, true);
  assert.equal(saved.name, 'my-vibe');
  assert.ok(presetNames(state).includes('my-vibe'));
  state.channels.c1.vibe = 'chill';
  const loaded = applyPreset(state, 'my-vibe', 'channel', { channelId: 'c1' });
  assert.equal(loaded.ok, true);
  assert.equal(state.channels.c1.vibe, 'chaotic');
  assert.equal(state.channels.c1.repeatRate, 0.33);
  assert.equal(saveCustomPreset(state, 'chaotic', {}).ok, false);
  assert.equal(deleteCustomPreset(state, 'chaotic').ok, false);
  assert.equal(deleteCustomPreset(state, 'my-vibe').ok, true);
  assert.equal(getPreset(state, 'my-vibe'), null);
  assert.equal(applyPreset(state, 'nope', 'channel', { channelId: 'c1' }).ok, false);
});

test('groups: CRUD, membership by id survives rename, multi-group', () => {
  const state = freshState();
  const made = createGroup(state, 'Squad One', ['friday', 'edith', 'ghost-bot'],
    records, { guildId: 'g1' });
  assert.equal(made.ok, true);
  assert.equal(made.group.name, 'squad-one');
  assert.deepEqual(made.group.memberIds, ['b1', 'b2']);
  assert.deepEqual(made.unknown, ['ghost-bot']);
  assert.equal(createGroup(state, 'squad-one', [], records).ok, false);

  // Rename friday: label + display name change, id does not.
  records[0].label = 'big-friday';
  records[0].displayName = 'Big Friday Prime';
  records[0].aliases = ['fri', 'friday'];
  const group = getGroup(state, 'squad-one');
  assert.deepEqual(group.memberIds, ['b1', 'b2']);
  // Old label still resolves for add/remove.
  assert.equal(groupMembership(state, 'squad-one', 'friday', records, true).ok, true);
  assert.equal(groupMembership(state, 'squad-one', 'jarvis', records, true).ok, true);
  assert.deepEqual(group.memberIds, ['b1', 'b2', 'b3']);
  assert.equal(groupMembership(state, 'squad-one', 'edith', records, false).ok, true);
  assert.deepEqual(group.memberIds, ['b1', 'b3']);

  createGroup(state, 'night', ['big-friday'], records);
  assert.equal(listGroups(state).length, 2); // b1 in two groups
  assert.equal(deleteGroup(state, 'night').ok, true);
  assert.equal(getGroup(state, 'night'), null);
  records[0].label = 'friday';
  records[0].displayName = 'Big Friday';
  records[0].aliases = ['fri'];
});

test('group settings + automation toggles parse and validate', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday'], records);
  assert.equal(setGroupSetting(state, 'squad', 'vibe', 'chaotic').value, 'chaotic');
  assert.equal(setGroupSetting(state, 'squad', 'vibe', 'loud').ok, false);
  assert.equal(setGroupSetting(state, 'squad', 'speed', 'fast').value, 2);
  assert.equal(setGroupSetting(state, 'squad', 'niche', 'ranked').value, 'ranked');
  assert.equal(setGroupSetting(state, 'squad', 'home', '<#123>').value, '123');
  assert.equal(setGroupSetting(state, 'squad', 'vc', '456').value, '456');
  assert.equal(setGroupSetting(state, 'squad', 'minHumans', '3').value, 3);
  assert.equal(setGroupSetting(state, 'squad', 'autoBanter', 'on').value, true);
  assert.equal(setGroupSetting(state, 'squad', 'welcomeDuty', 'yes').value, true);
  assert.equal(setGroupSetting(state, 'squad', 'sleepExempt', 'on').value, true);
  assert.equal(setGroupSetting(state, 'squad', 'bogus', 'on').ok, false);
  assert.ok(sleepExemptIds(state).has('b1'));
  assert.equal(dutyGroup(state, 'welcomeDuty', 'g1')?.name, 'squad');
  // Duty pool filters to members, falls back when none available.
  const pool = [{ id: 'b1' }, { id: 'b2' }];
  assert.deepEqual(filterDutyPool(state, 'welcomeDuty', pool, 'g1'), [{ id: 'b1' }]);
  assert.deepEqual(filterDutyPool(state, 'welcomeDuty', [{ id: 'b2' }], 'g1'),
    [{ id: 'b2' }]);
  assert.deepEqual(filterDutyPool(state, 'repeatDuty', pool, 'g1'), pool);
});

test('preset applies to a group (vibe/speed/auto-banter)', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday', 'edith'], records);
  const result = applyPreset(state, 'chaotic', 'group', { groupName: 'squad' });
  assert.equal(result.ok, true);
  const group = getGroup(state, 'squad');
  assert.equal(group.settings.vibe, 'chaotic');
  assert.equal(group.settings.speed, 2);
  const auto = applyPreset(state, 'auto', 'group', { groupName: 'squad' });
  assert.equal(auto.ok, true);
  assert.equal(group.automation.autoBanter, true);
});

test('resolution order: channel > group > guild defaults > default', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday'], records);
  const group = getGroup(state, 'squad');
  group.settings.vibe = 'chaotic';
  state.guilds.g1.defaults = { vibe: 'chill', repeatRate: 0.5 };
  // Channel wins.
  assert.equal(resolveSetting(state, 'vibe',
    { channelId: 'c1', guildId: 'g1', group }), 'normal');
  // No channel value: group wins over guild.
  assert.equal(resolveSetting(state, 'vibe',
    { channelId: 'c2', guildId: 'g1', group }), 'chaotic');
  // No group: guild defaults.
  assert.equal(resolveSetting(state, 'vibe',
    { channelId: 'c2', guildId: 'g1' }), 'chill');
  assert.equal(resolveSetting(state, 'repeatRate',
    { channelId: 'c2', guildId: 'g1' }), 0.5);
  // Nothing set: built-in default / global speed.
  assert.equal(resolveSetting(state, 'vibe', {}), 'normal');
  state.chatSpeed = 2;
  assert.equal(resolveSetting(state, 'speed', { channelId: 'c2' }), 2);
});

test('active hours wrap midnight and gate automation', () => {
  assert.equal(inActiveHours(null, 3), true);
  assert.equal(inActiveHours({ start: 8, end: 23 }, 12), true);
  assert.equal(inActiveHours({ start: 8, end: 23 }, 3), false);
  assert.equal(inActiveHours({ start: 22, end: 6 }, 23), true);
  assert.equal(inActiveHours({ start: 22, end: 6 }, 5), true);
  assert.equal(inActiveHours({ start: 22, end: 6 }, 12), false);
  const state = freshState();
  state.automation.activeHours = { start: 8, end: 23 };
  const noonUtc = Date.UTC(2026, 0, 1, 12, 0);
  const nightUtc = Date.UTC(2026, 0, 1, 3, 0);
  assert.equal(automationAllows(state, { now: noonUtc, timeZone: 'UTC' }), true);
  assert.equal(automationAllows(state, { now: nightUtc, timeZone: 'UTC' }), false);
});

test('panel state machine: navigate, toggle, select, preset, group', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday', 'edith'], records, { guildId: 'g1' });
  const ctx = {
    state, channelId: 'c1', guildId: 'g1', page: 'main',
    records, liveIds: new Set(['b1', 'b2']), extras: {}
  };
  let out = handlePanelAction(ctx, 'cfg:page', ['chat']);
  assert.equal(out.page, 'chat');
  assert.equal(out.view.title, 'Chat');

  out = handlePanelAction({ ...ctx, page: 'chat' }, 'cfg:tgl:reply');
  assert.equal(state.channels.c1.reply, true);
  assert.ok(out.effects.includes('refresh'));

  out = handlePanelAction({ ...ctx, page: 'chat' }, 'cfg:cycle:autoChat');
  assert.equal(state.channels.c1.autoChat, true); // auto -> on
  out = handlePanelAction({ ...ctx, page: 'chat' }, 'cfg:cycle:autoChat');
  assert.equal(state.channels.c1.autoChat, false); // on -> off

  out = handlePanelAction({ ...ctx, page: 'chat' }, 'cfg:set:vibe', ['chaotic']);
  assert.equal(state.channels.c1.vibe, 'chaotic');

  out = handlePanelAction({ ...ctx, page: 'presets' }, 'cfg:preset:chill:channel');
  assert.equal(state.channels.c1.vibe, 'chill');
  assert.equal(state.channels.c1.speed, 0.5);

  out = handlePanelAction({ ...ctx, page: 'groups' }, 'cfg:group:open', ['squad']);
  assert.equal(out.page, 'group:squad');
  out = handlePanelAction({ ...ctx, page: 'group:squad' },
    'cfg:gtgl:squad:autoBanter');
  assert.equal(getGroup(state, 'squad').automation.autoBanter, true);
  out = handlePanelAction({ ...ctx, page: 'group:squad' },
    'cfg:gchan:squad:home', ['999']);
  assert.equal(getGroup(state, 'squad').settings.homeChannelId, '999');
  out = handlePanelAction({ ...ctx, page: 'group:squad' },
    'cfg:geffect:squad:convo');
  assert.deepEqual(out.effects, ['group:convo:squad']);

  out = handlePanelAction({ ...ctx, page: 'automation' }, 'cfg:auto:autoMode');
  assert.equal(state.automation.autoMode, true);
  out = handlePanelAction({ ...ctx, page: 'automation' },
    'cfg:auto:activeHours', ['18-2']);
  assert.deepEqual(state.automation.activeHours, { start: 18, end: 2 });

  out = handlePanelAction({ ...ctx, page: 'voice' },
    'cfg:voice:jtc', ['555']);
  assert.equal(state.guilds.g1.jtc.channelId, '555');
  out = handlePanelAction({ ...ctx, page: 'welcome' }, 'cfg:welcome:toggle');
  assert.equal(state.guilds.g1.welcome.enabled, false);

  // Every page renders within Discord component sanity limits.
  for (const page of ['main', 'chat', 'voice', 'presence', 'welcome',
    'pack', 'automation', 'groups', 'group:squad', 'presets', 'pool']) {
    const view = buildPanelView(ctx, page);
    assert.ok(view.rows.length <= 5, `${page} rows`);
    for (const row of view.rows) assert.ok(row.length <= 5, `${page} row size`);
    assert.ok(view.fields.length <= 25, `${page} fields`);
  }
});

test('panel sessions: owner only, expiry', () => {
  registerPanel('m1', 'owner1', { channelId: 'c1' }, 'main', 1000);
  assert.equal(panelSession('m1', 'owner1', 2000).ok, true);
  assert.equal(panelSession('m1', 'someone-else', 2000).ok, false);
  assert.equal(panelSession('m1', 'owner1', 1000 + 11 * 60_000).ok, false);
  assert.equal(panelSession('nope', 'owner1').ok, false);
});

test('toPayload builds components with injected builders', () => {
  class Fake {
    constructor() { this.data = {}; this.components = []; }
    setColor(v) { this.data.color = v; return this; }
    setTitle(v) { this.data.title = v; return this; }
    setDescription(v) { this.data.description = v; return this; }
    setFooter(v) { this.data.footer = v; return this; }
    addFields(f) { this.components.push(f); return this; }
    addComponents(...c) { this.components.push(...c); return this; }
    setCustomId(v) { this.data.customId = v; return this; }
    setLabel(v) { this.data.label = v; return this; }
    setStyle(v) { this.data.style = v; return this; }
    setDisabled(v) { this.data.disabled = v; return this; }
    setPlaceholder(v) { this.data.placeholder = v; return this; }
    addOptions(o) { this.data.options = o; return this; }
    setChannelTypes(v) { this.data.channelTypes = v; return this; }
  }
  const payload = toPayload(buildPanelView({
    state: freshState(), channelId: 'c1', guildId: 'g1',
    records, liveIds: new Set(['b1']), extras: {}
  }, 'chat'), {
    EmbedBuilder: Fake, ActionRowBuilder: Fake, ButtonBuilder: Fake,
    ButtonStyle: { Primary: 1, Secondary: 2, Success: 3, Danger: 4 },
    StringSelectMenuBuilder: Fake, ChannelSelectMenuBuilder: Fake,
    ChannelType: { GuildText: 0, GuildVoice: 2, GuildStageVoice: 13 }
  });
  assert.equal(payload.embeds[0].data.title, 'Chat');
  // Bleed style: no color/author/footer/timestamp chrome.
  for (const banned of ['color', 'author', 'footer', 'timestamp']) {
    assert.equal(banned in payload.embeds[0].data, false, banned);
  }
  assert.ok(payload.components.length >= 3);
  const ids = payload.components.flatMap((r) => r.components)
    .map((c) => c.data.customId);
  assert.ok(ids.includes('cfg:tgl:interact'));
  assert.ok(ids.includes('cfg:set:vibe'));
});

test('v5/v6 migration adds config state without touching settings', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  process.env.MOTHER_TOKEN ??= 'test';
  process.env.OWNER_ID ??= '123';
  process.env.DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-config-'));
  const { migrateState } = await import('../src/state.js');
  const target = {
    stateVersion: 4,
    channels: { c1: { vibe: 'chaotic', repeatEnabled: false } },
    guilds: { g1: { welcome: { enabled: false, channelId: '9' } } },
    presenceEnabled: false
  };
  assert.equal(migrateState(target), true);
  assert.equal(target.stateVersion, 7);
  assert.deepEqual(target.guilds.g1.channelAccess,
    { mode: 'all', text: [], voice: [], blacklist: [] });
  assert.deepEqual(target.groups, {});
  assert.deepEqual(target.customPresets, {});
  assert.equal(target.automation.autoMode, false);
  assert.equal(target.channels.c1.vibe, 'chaotic');
  assert.equal(target.channels.c1.banterScale, 1);
  assert.equal(target.channels.c1.revival, true);
  assert.deepEqual(target.guilds.g1.defaults, {});
  assert.equal(target.guilds.g1.welcome.enabled, false);
  assert.equal(migrateState(target), false); // idempotent
});
