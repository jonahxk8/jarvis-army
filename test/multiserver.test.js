// Multi-guild isolation: config/presets/groups, people memory,
// receipts, lore, memory-long retrieval, slang, live-chat buffer,
// progression/familiarity budgets, panel scoping, and dashboard
// secrecy in bot-visible panel text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPreset, createGroup, deleteCustomPreset, deleteGroup,
  dutyGroup, ensureConfigState, getGroup, getPreset, groupMembership,
  listGroups, presetNames, resolveSetting, saveCustomPreset,
  setGroupSetting, snapshotPreset
} from '../src/config.js';
import { groupChannelAllowed } from '../src/channels.js';
import {
  callbackFor, forgetPersonEverywhere, getProfile, greetingFor,
  profileSnippet, recordInteraction, shortTermMemories
} from '../src/people-memory.js';
import {
  forgetReceipts, receiptCallback, recordReceipt, receiptsFor
} from '../src/receipts.js';
import {
  callbackLines, channelLoreSummary, debateMemory, forgetLoreUser,
  recordLore
} from '../src/lore.js';
import {
  pruneMemoryLong, recordMemoryLong, retrieveMemories
} from '../src/memory-long.js';
import {
  approvedSlang, approveSlang, channelCallbacks, maybeSlangInsert,
  observeSlang, recordChannelMemory, rejectSlang, slangCandidates,
  summaryFor
} from '../src/advanced.js';
import { createLiveBuffer } from '../src/live-chat.js';
import {
  awardXp, leaderboard, pruneProgression
} from '../src/progression.js';
import { recordPerson } from '../src/social.js';
import { buildPanelView, handlePanelAction } from '../src/panel.js';

const T0 = 1_700_000_000_000;
const DAY = 86_400_000;
const records = [
  { id: 'b1', label: 'friday', displayName: 'Friday', aliases: [] },
  { id: 'b2', label: 'edith', displayName: 'Edith', aliases: [] }
];
const freshConfig = () => ensureConfigState({
  channels: {
    c1: { guildId: 'g1', vibe: 'normal' },
    c2: { guildId: 'g2', vibe: 'normal' },
    c3: { vibe: 'normal' }
  },
  guilds: {
    g1: { welcome: { enabled: true, channelId: null }, defaults: {} },
    g2: { welcome: { enabled: true, channelId: null }, defaults: {} }
  },
  presenceEnabled: true, sleepEnabled: true, chatSpeed: 1,
  interactDefault: true
});

test('guild preset stays inside its guild', () => {
  const state = freshConfig();
  const result = applyPreset(state, 'ghost', 'guild',
    { channelId: 'c1', guildId: 'g1' });
  assert.equal(result.ok, true);
  assert.equal(state.channels.c1.autoChat, false);
  assert.equal(state.channels.c2.autoChat, undefined,
    'other guild channel untouched');
  assert.equal(state.channels.c3.autoChat, undefined,
    'untagged channel untouched at guild scope');
  assert.equal(state.guilds.g1.defaults.vibe, 'chill');
  assert.equal(state.guilds.g2.defaults.vibe, undefined);
  assert.equal(state.guilds.g1.activity.config.enabled, false);
  assert.equal(state.guilds.g2.activity, undefined,
    'other guild activity untouched');
  // Army-wide bundles do not land from inside one server.
  assert.equal(state.automation.revival, true);
  assert.equal(state.systems, undefined);
});

test('global preset with a ctx guild spares other tagged guilds', () => {
  const state = freshConfig();
  applyPreset(state, 'chaotic', 'global',
    { channelId: 'c1', guildId: 'g1' });
  assert.equal(state.channels.c1.vibe, 'chaotic');
  assert.equal(state.channels.c2.vibe, 'normal',
    'channel tagged g2 not rewritten from g1');
  assert.equal(state.guilds.g2.activity, undefined);
  assert.ok(state.guilds.g1.activity);
});

test('custom presets are tagged and invisible to other guilds', () => {
  const state = freshConfig();
  state.channels.c1.vibe = 'chaotic';
  assert.equal(saveCustomPreset(state, 'mine',
    { channelId: 'c1', guildId: 'g1' }).ok, true);
  assert.equal(state.customPresets.mine.guildId, 'g1');
  assert.ok(presetNames(state, 'g1').includes('mine'));
  assert.ok(!presetNames(state, 'g2').includes('mine'));
  assert.equal(getPreset(state, 'mine', 'g2'), null);
  assert.equal(applyPreset(state, 'mine', 'channel',
    { channelId: 'c2', guildId: 'g2' }).ok, false);
  assert.equal(deleteCustomPreset(state, 'mine', 'g2').ok, false);
  assert.equal(saveCustomPreset(state, 'mine',
    { channelId: 'c2', guildId: 'g2' }).ok, false,
  'cannot overwrite another guild preset by name');
  assert.equal(deleteCustomPreset(state, 'mine', 'g1').ok, true);
});

test('preset snapshot never borrows another guild activity', () => {
  const state = freshConfig();
  applyPreset(state, 'ghost', 'guild',
    { channelId: 'c1', guildId: 'g1' });
  const snap = snapshotPreset(state, { channelId: 'c2', guildId: 'g2' });
  assert.equal(snap.activity.config.enabled, true,
    'g2 snapshot uses defaults, not g1 disabled activity');
  assert.equal(snap.guildId, 'g2');
});

test('groups: other guild squads invisible and uneditable', () => {
  const state = freshConfig();
  createGroup(state, 'alpha', ['friday'], records, { guildId: 'g1' });
  createGroup(state, 'beta', ['edith'], records, { guildId: 'g2' });
  createGroup(state, 'shared', ['friday'], records);
  assert.deepEqual(listGroups(state, 'g1').map((g) => g.name).sort(),
    ['alpha', 'shared']);
  assert.equal(getGroup(state, 'beta', 'g1'), null);
  assert.equal(setGroupSetting(state, 'beta', 'vibe', 'chill', 'g1').ok,
    false);
  assert.equal(groupMembership(state, 'beta', 'friday', records, true,
    'g1').ok, false);
  assert.equal(deleteGroup(state, 'beta', 'g1').ok, false);
  assert.ok(getGroup(state, 'beta', 'g2'));
  // Duty: guild-homed squad beats army-wide one.
  getGroup(state, 'shared').automation.welcomeDuty = true;
  getGroup(state, 'alpha').automation.welcomeDuty = true;
  assert.equal(dutyGroup(state, 'welcomeDuty', 'g1').name, 'alpha');
  assert.equal(dutyGroup(state, 'welcomeDuty', 'g2').name, 'shared');
});

test('resolveSetting ignores cross-guild channel/group layers', () => {
  const state = freshConfig();
  createGroup(state, 'alpha', ['friday'], records, { guildId: 'g1' });
  const group = getGroup(state, 'alpha');
  group.settings.vibe = 'chaotic';
  state.channels.c1.vibe = 'chaotic';
  state.guilds.g2.defaults = { vibe: 'chill' };
  assert.equal(resolveSetting(state, 'vibe',
    { channelId: 'c1', guildId: 'g2', group }), 'chill');
  assert.equal(resolveSetting(state, 'vibe',
    { channelId: 'c1', guildId: 'g1', group }), 'chaotic');
  assert.equal(groupChannelAllowed(
    { mode: 'all', text: [], voice: [], blacklist: [] },
    group, 'c2', 'text', 'g2'), false);
  assert.equal(groupChannelAllowed(
    { mode: 'all', text: [], voice: [], blacklist: [] },
    group, 'c1', 'text', 'g1'), true);
});

test('people memory: likes/bits/callbacks scoped by guild', () => {
  const state = {};
  for (let i = 0; i < 6; i++) {
    recordInteraction(state, {
      userId: 'u1', guildId: 'g1', name: 'sam',
      text: 'i love ranked', now: T0 + i
    });
  }
  recordInteraction(state, {
    userId: 'u1', guildId: 'g2', name: 'sam',
    text: 'i love chess', now: T0 + 10
  });
  recordInteraction(state, {
    userId: 'u1', guildId: 'g1', name: 'sam',
    text: 'not the ranked arc again', now: T0 + 11
  });
  const inG1 = getProfile(state, 'u1', 'g1');
  const inG2 = getProfile(state, 'u1', 'g2');
  assert.ok(inG1.likes.includes('ranked'));
  assert.ok(!inG1.likes.includes('chess'));
  assert.ok(inG2.likes.includes('chess'));
  assert.ok(!inG2.likes.includes('ranked'));
  assert.ok(inG1.bits.length >= 1);
  assert.equal(inG2.bits.length, 0);
  assert.ok(shortTermMemories(getProfile(state, 'u1'),
    { guildId: 'g2' }).every((m) => m.topic !== 'ranked'));
  assert.equal(callbackFor(getProfile(state, 'u1'), 'ranked',
    { guildId: 'g2' }), null);
  assert.ok(callbackFor(getProfile(state, 'u1'), 'ranked',
    { guildId: 'g1' }));
  assert.ok(!profileSnippet(getProfile(state, 'u1'), { guildId: 'g2' })
    .includes('ranked'));
  const hello = greetingFor(getProfile(state, 'u1'), {
    guildId: 'g2', now: T0 + DAY, gapMs: DAY, returning: true,
    rng: () => 0
  });
  assert.ok(!String(hello).includes('ranked'));
  // Retrieval short layer respects the same tags.
  const found = retrieveMemories(state, 'ranked',
    { guildId: 'g2', userId: 'u1', now: T0 + DAY });
  assert.ok(found.every((r) => r.topic !== 'ranked'));
});

test('people memory: changed mind in one guild keeps other guild take', () => {
  const state = {};
  recordInteraction(state, {
    userId: 'u1', guildId: 'g1', text: 'i love ranked', now: T0
  });
  recordInteraction(state, {
    userId: 'u1', guildId: 'g2', text: 'i love ranked', now: T0 + 1
  });
  recordInteraction(state, {
    userId: 'u1', guildId: 'g1', text: 'i hate ranked', now: T0 + 2
  });
  assert.ok(getProfile(state, 'u1', 'g1').dislikes.includes('ranked'));
  assert.ok(getProfile(state, 'u1', 'g2').likes.includes('ranked'));
  assert.ok(!getProfile(state, 'u1', 'g2').dislikes.includes('ranked'));
});

test('scoped forget strips one guild, keeps the other', () => {
  const state = {};
  recordInteraction(state, {
    userId: 'u1', guildId: 'g1', text: 'i love ranked', now: T0
  });
  recordInteraction(state, {
    userId: 'u1', guildId: 'g2', text: 'i love chess', now: T0
  });
  recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'i love ranked', at: T0
  });
  recordLore(state, {
    channelId: 'c2', guildId: 'g2', userId: 'u1', name: 'sam',
    text: 'i love chess', at: T0
  });
  const counts = forgetPersonEverywhere(state,
    { userId: 'u1', guildId: 'g1' });
  assert.equal(counts.profiles, 0, 'profile survives with g2 entries');
  assert.ok(!getProfile(state, 'u1', 'g1').likes.includes('ranked'));
  assert.ok(getProfile(state, 'u1', 'g2').likes.includes('chess'));
  assert.equal(debateMemory(state, 'ranked', { guildId: 'g1' }).length, 0);
  assert.equal(debateMemory(state, 'chess', { guildId: 'g2' }).length, 1);
  forgetPersonEverywhere(state, { userId: 'u1', allGuilds: true });
  assert.equal(getProfile(state, 'u1'), null);
});

test('receipts: scoped read/callback/forget', () => {
  const state = {};
  recordReceipt(state, {
    guildId: 'g1', userId: 'u1', text: 'ranked is actually elite', at: T0
  });
  recordReceipt(state, {
    guildId: 'g2', userId: 'u1', text: 'chess is actually elite', at: T0
  });
  assert.equal(receiptsFor(state, { guildId: 'g1', userId: 'u1' }).length, 1);
  assert.ok(!String(receiptCallback(state, {
    guildId: 'g2', userId: 'u1', text: 'ranked is trash now',
    rng: () => 0
  })).includes('ranked is actually'));
  assert.equal(forgetReceipts(state, { guildId: 'g1', userId: 'u1' }), 1);
  assert.equal(receiptsFor(state, { guildId: 'g2', userId: 'u1' }).length, 1,
    'g1 forget leaves g2 receipts');
  assert.equal(forgetReceipts(state, { userId: 'u1' }), 1,
    'unscoped forget wipes the rest');
});

test('lore: debate/callbacks/summary guild-guarded', () => {
  const state = {};
  recordLore(state, {
    channelId: 'c1', guildId: 'g1', userId: 'u1', name: 'sam',
    text: 'i love ranked', at: T0
  });
  recordLore(state, {
    channelId: 'c2', guildId: 'g2', userId: 'u2', name: 'alex',
    text: 'i hate ranked', at: T0
  });
  assert.equal(debateMemory(state, 'ranked', { guildId: 'g1' }).length, 1);
  assert.equal(debateMemory(state, 'ranked', { guildId: 'g1' })[0].userId,
    'u1');
  assert.equal(channelLoreSummary(state, 'c1', { guildId: 'g2' }), '');
  assert.ok(channelLoreSummary(state, 'c1', { guildId: 'g1' })
    .includes('ranked'));
  assert.deepEqual(callbackLines(state, {
    channelId: 'c1', guildId: 'g2', now: T0 + 2 * DAY, rng: () => 0
  }), []);
  const removed = forgetLoreUser(state, 'g1', 'u1');
  assert.ok(removed.takes >= 1);
  assert.equal(debateMemory(state, 'ranked', { guildId: 'g2' }).length, 1,
    'other guild lore stands');
});

test('slang: counts, approval and use are per guild', () => {
  const state = {};
  for (let i = 0; i < 5; i++) {
    observeSlang(state, {
      text: 'purple monkey energy', userId: `u${i % 3}`,
      guildId: 'g1', at: T0 + i
    });
  }
  observeSlang(state, {
    text: 'purple monkey energy', userId: 'u9', guildId: 'g2', at: T0
  });
  const g1 = slangCandidates(state, { guildId: 'g1', all: true });
  const g2 = slangCandidates(state, { guildId: 'g2', all: true });
  assert.equal(g1.find((c) => c.phrase === 'purple monkey').count, 5);
  assert.equal(g1.find((c) => c.phrase === 'purple monkey').reviewable,
    true);
  assert.equal(g2.find((c) => c.phrase === 'purple monkey').count, 1);
  assert.equal(g2.find((c) => c.phrase === 'purple monkey').reviewable,
    false, 'reviewability not pooled across guilds');
  approveSlang(state, 'purple monkey', { guildId: 'g1' });
  assert.ok(approvedSlang(state, 'g1').includes('purple monkey'));
  assert.ok(!approvedSlang(state, 'g2').includes('purple monkey'));
  assert.equal(maybeSlangInsert('nice play', state, () => 0, 1, 'g2'),
    'nice play');
  assert.ok(maybeSlangInsert('nice play', state, () => 0, 1, 'g1')
    .includes('purple monkey'));
  rejectSlang(state, 'purple monkey', { guildId: 'g2' });
  assert.ok(approvedSlang(state, 'g1').includes('purple monkey'),
    'g2 rejection does not un-approve in g1');
});

test('channel memory guild guard', () => {
  const state = {};
  recordChannelMemory(state, {
    channelId: 'c1', guildId: 'g1', topic: 'ranked', at: T0
  });
  assert.ok(summaryFor(state, 'c1', 'g1').includes('ranked'));
  assert.equal(summaryFor(state, 'c1', 'g2'), '');
  assert.deepEqual(channelCallbacks(state, 'c1',
    { guildId: 'g2', now: T0 + DAY, rng: () => 0 }), []);
});

test('live buffer: same channel id in two guilds never mixes', () => {
  const buf = createLiveBuffer({ maxChannels: 2 });
  const row = (guildId, content, n) => ({
    id: String(n), channelId: 'c1', guildId, authorId: 'u1',
    authorName: 'sam', content,
    at: new Date(T0 + n * 1000).toISOString()
  });
  buf.record(row('g1', 'from g1', 1));
  buf.record(row('g2', 'from g2', 2));
  assert.deepEqual(buf.list({ guildId: 'g1' }).map((r) => r.content),
    ['from g1']);
  assert.deepEqual(buf.list({ guildId: 'g2' }).map((r) => r.content),
    ['from g2']);
  assert.equal(buf.activity({ guildId: 'g1' }).length, 1);
  buf.purgeChannel('c1', 'g1');
  assert.equal(buf.list({ guildId: 'g1' }).length, 0);
  assert.equal(buf.list({ guildId: 'g2' }).length, 1);
});

test('budgets: busy guild evicts its own records first', () => {
  // Social people cap.
  const people = {};
  recordPerson(people, {
    guildId: 'quiet', userId: 'keep', name: 'keep', at: T0
  });
  for (let i = 0; i < 1005; i++) {
    recordPerson(people, {
      guildId: 'busy', userId: `u${i}`, name: 'x', at: T0 + i + 1
    });
  }
  assert.ok(people['quiet:keep'], 'quiet guild regular survives flood');
  assert.ok(Object.keys(people).length <= 1000);

  // Progression cap.
  const state = { progression: { enabled: true, users: {} }, onboarding: {} };
  state.progression.users['quiet:keep'] = { xp: 5, updatedAt: T0 };
  for (let i = 0; i < 10; i++) {
    state.progression.users[`busy:u${i}`] = { xp: 1, updatedAt: T0 + i };
  }
  pruneProgression(state, { maxUsers: 5, maxOnboarding: 5 });
  assert.ok(state.progression.users['quiet:keep']);
  assert.equal(Object.keys(state.progression.users).length, 5);

  // Memory-long people cap.
  const ml = { memoryLong: { v: 1, seq: 0, people: {} } };
  ml.memoryLong.people['quiet:keep'] = {
    name: 'keep', updatedAt: T0, items: [{
      id: 'a', kind: 'take', key: 'take:ranked', topic: 'ranked',
      refs: 1, lastAt: T0, firstAt: T0
    }], episodic: []
  };
  for (let i = 0; i < 405; i++) {
    ml.memoryLong.people[`busy:u${i}`] = {
      name: 'x', updatedAt: T0 + i + 1, items: [{
        id: `b${i}`, kind: 'take', key: 'take:chess', topic: 'chess',
        refs: 1, lastAt: T0 + i, firstAt: T0
      }], episodic: []
    };
  }
  pruneMemoryLong(ml, T0 + DAY);
  assert.ok(ml.memoryLong.people['quiet:keep'],
    'quiet guild memory survives busy guild flood');
});

test('progression xp and leaderboard are per guild', () => {
  const state = {};
  awardXp(state, { guildId: 'g1', userId: 'u1', amount: 500, reason: 'grant', now: T0 });
  awardXp(state, { guildId: 'g2', userId: 'u1', amount: 10, reason: 'grant', now: T0 });
  assert.equal(leaderboard(state, 'g1')[0].xp, 500);
  assert.equal(leaderboard(state, 'g2')[0].xp, 10);
});

test('memory-long takes do not callback across guilds', () => {
  const state = {};
  recordMemoryLong(state, {
    guildId: 'g1', userId: 'u1', text: 'i love ranked', at: T0
  });
  const found = retrieveMemories(state, 'ranked',
    { guildId: 'g2', userId: 'u1', now: T0 + DAY });
  assert.deepEqual(found, []);
});

test('panel: groups/presets/slang scoped, preset select contained', () => {
  const state = freshConfig();
  createGroup(state, 'alpha', ['friday'], records, { guildId: 'g1' });
  createGroup(state, 'beta', ['edith'], records, { guildId: 'g2' });
  saveCustomPreset(state, 'g2preset', { channelId: 'c2', guildId: 'g2' });
  const ctx = {
    state, channelId: 'c1', guildId: 'g1', page: 'groups',
    records, liveIds: new Set(['b1']), extras: {}
  };
  const groups = buildPanelView(ctx, 'groups');
  assert.ok(JSON.stringify(groups).includes('alpha'));
  assert.ok(!JSON.stringify(groups).includes('beta'));
  const presets = buildPanelView(ctx, 'presets');
  assert.ok(!JSON.stringify(presets).includes('g2preset'));
  // Opening another guild's group page falls back to the list.
  assert.equal(buildPanelView(ctx, 'group:beta').page, 'groups');
  // Server-wide preset select does not touch g2 or army systems.
  const out = handlePanelAction(
    { ...ctx, page: 'presets' }, 'cfg:preset:global', ['ghost']);
  assert.match(out.notice, /server-wide/);
  assert.equal(state.channels.c2.autoChat, undefined);
  assert.equal(state.systems.activity, true,
    'ghost systems bundle did not land army-wide');
  assert.equal(state.automation.revival, true);
});

test('panel text never mentions the dashboard', () => {
  const state = freshConfig();
  createGroup(state, 'alpha', ['friday'], records, { guildId: 'g1' });
  const ctx = {
    state, channelId: 'c1', guildId: 'g1', page: 'main',
    records, liveIds: new Set(['b1']), extras: {}
  };
  for (const page of ['main', 'chat', 'channels', 'voice',
    'personality', 'slang', 'activity', 'progression', 'systems',
    'presence', 'welcome', 'pack', 'automation', 'groups',
    'group:alpha', 'presets', 'pool']) {
    const view = buildPanelView(ctx, page);
    assert.ok(!/dashboard/i.test(JSON.stringify(view)),
      `${page} view mentions dashboard`);
  }
});
