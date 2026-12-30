// Dashboard voice control: action validation, snapshot occupants +
// bot voice state, adapter runtime routing (auth/CSRF live in the
// dashboard server tests; whitelist/blacklist gates in index.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DASHBOARD_ACTIONS, dashboardPageHtml, sanitizeSettings,
  validateAction
} from '../src/dashboard.js';
import { createDashboardAdapter } from '../src/dashboard-adapter.js';

const G = '123456789012345678';
const C = '222222222222222222';

test('vc actions validate: one/all/group, mute/deafen, speak', () => {
  for (const a of ['vcJoin', 'vcLeave', 'vcState', 'vcSpeak']) {
    assert.ok(DASHBOARD_ACTIONS.includes(a), a + ' allowlisted');
  }
  assert.equal(validateAction({ action: 'vcJoin', params: {
    guildId: G, channelId: C } }).ok, true, 'all bots');
  assert.equal(validateAction({ action: 'vcJoin', params: {
    guildId: G, channelId: C, botIds: ['zo'] } }).ok, true, 'one bot');
  assert.equal(validateAction({ action: 'vcJoin', params: {
    guildId: G, channelId: C, group: 'squad-1' } }).ok, true, 'group');
  assert.equal(validateAction({ action: 'vcLeave', params: {
    guildId: G } }).ok, true);
  assert.equal(validateAction({ action: 'vcState', params: {
    guildId: G, botIds: ['zo'], muted: true } }).ok, true);
  assert.equal(validateAction({ action: 'vcState', params: {
    guildId: G, deafened: false } }).ok, true);
  assert.equal(validateAction({ action: 'vcSpeak', params: {
    guildId: G, channelId: C, botId: 'zo' } }).ok, true,
  'blank speak text = voice check');
  assert.equal(validateAction({ action: 'vcJoin', params: {
    guildId: 'nope', channelId: C } }).ok, false);
  assert.equal(validateAction({ action: 'vcState', params: {
    guildId: G, muted: 'yes' } }).ok, false, 'bool only');
  assert.equal(validateAction({ action: 'vcJoin', params: {
    guildId: G, channelId: C, token: 'x' } }).ok, false,
  'unknown params rejected');
});

test('snapshot sanitizer: voice occupants + bot voice state', () => {
  const clean = sanitizeSettings({
    servers: [{
      id: G, name: '/chant',
      channels: [{
        id: C, name: 'vc', type: 'voice',
        voiceMembers: [
          { id: '111111111111111111', name: 'pretz', bot: false,
            selfMute: true,
            avatarUrl: 'https://cdn.discordapp.com/a.png' },
          { id: 'bad', name: 'evil' },
          { id: '333333333333333333', name: 'zo', bot: true,
            avatarUrl: 'https://evil.example/x.png' }
        ]
      }]
    }],
    bots: [{
      id: 'zo', label: 'zo', online: true, inVoice: true,
      voiceChannelId: C, voiceGuildId: G,
      voiceMuted: true, voiceDeafened: false
    }]
  });
  const members = clean.servers[0].channels[0].voiceMembers;
  assert.equal(members.length, 2, 'bad id dropped');
  assert.equal(members[0].selfMute, true);
  assert.equal(members[1].avatarUrl, null, 'non-CDN avatar dropped');
  assert.equal(clean.bots[0].voiceChannelId, C);
  assert.equal(clean.bots[0].voiceMuted, true);
});

test('adapter: occupants/state snapshot + vc runtime routing', async () => {
  const bots = [{ id: 'zo', label: 'zo', enabled: true }];
  const calls = [];
  const adapter = createDashboardAdapter({
    state: { channels: {}, guilds: {}, systems: {}, groups: {} },
    store: {
      all: () => bots,
      byId: (id) => bots.find((b) => b.id === id),
      update: () => {}
    },
    liveIds: () => new Set(['zo']),
    inVoiceIds: () => new Set(['zo']),
    voiceStateOf: () => ({
      channelId: C, guildId: G, muted: true, deafened: false
    }),
    directory: () => [{
      id: G, name: '/chant', motherPresent: true,
      botsPresent: ['zo'], botIdsPresent: ['zo'],
      channels: [{
        id: C, name: 'vc', type: 'voice',
        voiceMembers: [{ id: '111111111111111111', name: 'pretz' }]
      }]
    }],
    actions: {
      vcJoin: async (p) => { calls.push(['vcJoin', p]); return { ok: true, data: { joined: ['zo'] } }; },
      vcLeave: (p) => { calls.push(['vcLeave', p]); return { ok: true, data: { left: ['zo'] } }; },
      vcState: (p) => { calls.push(['vcState', p]); return { ok: true, data: { changed: ['zo'] } }; },
      vcSpeak: async (p) => { calls.push(['vcSpeak', p]); return { ok: true, data: { bot: 'zo' } }; }
    }
  });
  const settings = adapter.getSettings();
  assert.equal(
    settings.servers[0].channels[0].voiceMembers[0].name, 'pretz');
  assert.equal(settings.bots[0].voiceChannelId, C);
  assert.equal(settings.bots[0].voiceMuted, true);
  for (const [action, params] of [
    ['vcJoin', { guildId: G, channelId: C, botIds: ['zo'] }],
    ['vcLeave', { guildId: G }],
    ['vcState', { guildId: G, muted: false }],
    ['vcSpeak', { guildId: G, channelId: C, botId: 'zo' }]
  ]) {
    const r = await adapter.performAction(action, params);
    assert.equal(r.ok, true, action + ' routed to runtime hook');
  }
  assert.deepEqual(calls.map((c) => c[0]),
    ['vcJoin', 'vcLeave', 'vcState', 'vcSpeak']);
});

test('voice page client: control card wired to vc actions', () => {
  const html = dashboardPageHtml('testnonce');
  for (const needle of ['voiceControlCard', "act('vcJoin'",
    "act('vcLeave'", "act('vcState'", "act('vcSpeak'",
    'Join / move here', 'Speak test', 'voiceMembers']) {
    assert.ok(html.includes(needle), needle + ' in client');
  }
});
