// Channel allowlist (channels.js), group leader + group channel
// restriction (config.js), and JTC group/leader ordering (jtc.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowChannel, channelAccessConflicts, channelAllowed,
  clearChannelAccess, denyChannel, describeChannelAccess,
  groupChannelAllowed, normalizeChannelAccess, setChannelMode
} from '../src/channels.js';
import {
  actingLeader, createGroup, describeGroup, ensureConfigState,
  getGroup, groupMembership, leaderOf, normalizeGroup,
  orderByLeader, setGroupLeader, setGroupSetting
} from '../src/config.js';
import {
  actingLeaderFrom, normalizeJtc, parseJtcArgs, selectGroup,
  staggerDelays, JTC_STAGGER_GAP_MS
} from '../src/jtc.js';
import { seededRng } from '../src/lines.js';

const records = [
  { id: 'b1', label: 'friday', displayName: 'Big Friday', aliases: [] },
  { id: 'b2', label: 'edith', displayName: null, aliases: [] },
  { id: 'b3', label: 'jarvis', displayName: null, aliases: [] },
  { id: 'b4', label: 'karen', displayName: null, aliases: [] }
];
const freshState = () => ensureConfigState({ channels: {}, guilds: {} });

// --- channels.js ---------------------------------------------------

test('normalizeChannelAccess tolerates legacy/missing/garbage', () => {
  assert.deepEqual(normalizeChannelAccess(null),
    { mode: 'all', text: [], voice: [], blacklist: [] });
  assert.deepEqual(normalizeChannelAccess('junk'),
    { mode: 'all', text: [], voice: [], blacklist: [] });
  assert.deepEqual(normalizeChannelAccess({}),
    { mode: 'all', text: [], voice: [], blacklist: [] });
  // Lists without a mode imply allowlist; ids deduped/stringified.
  assert.deepEqual(
    normalizeChannelAccess({ text: ['1', 1, '<#2>', null, '', {}] }),
    { mode: 'allowlist', text: ['1', '2'], voice: [], blacklist: [] });
  // Bare array = legacy allowlist for both kinds.
  assert.deepEqual(normalizeChannelAccess(['7', '7']),
    { mode: 'allowlist', text: ['7'], voice: ['7'], blacklist: [] });
  assert.deepEqual(
    normalizeChannelAccess({ mode: 'whitelist', channels: ['9'] }),
    { mode: 'allowlist', text: ['9'], voice: ['9'], blacklist: [] });
  assert.deepEqual(
    normalizeChannelAccess({ mode: 'all', text: ['1'] }),
    { mode: 'all', text: ['1'], voice: [], blacklist: [] });
});

test('channelAllowed: all vs allowlist, text vs voice, DMs', () => {
  assert.equal(channelAllowed(null, '123', 'text'), true);
  assert.equal(channelAllowed({ mode: 'all', text: [] }, '123'), true);
  const access = { mode: 'allowlist', text: ['1'], voice: ['2'] };
  assert.equal(channelAllowed(access, '1', 'text'), true);
  assert.equal(channelAllowed(access, '1', 'voice'), false);
  assert.equal(channelAllowed(access, '2', 'voice'), true);
  assert.equal(channelAllowed(access, '2', 'text'), false);
  assert.equal(channelAllowed(access, '3', 'text'), false);
  assert.equal(channelAllowed(access, '1', 'any'), true);
  assert.equal(channelAllowed(access, '2', 'any'), true);
  assert.equal(channelAllowed(access, '3', 'any'), false);
  // DMs are never restricted.
  assert.equal(channelAllowed(access, null, 'text'), true);
  assert.equal(channelAllowed(access, undefined, 'voice'), true);
});

test('allow/deny/clear/mode mutators keep canonical shape', () => {
  const access = {};
  allowChannel(access, '<#1>', 'text');
  allowChannel(access, '2', 'both');
  allowChannel(access, '1', 'text'); // dupe is a no-op
  assert.deepEqual(access,
    { mode: 'allowlist', text: ['1', '2'], voice: ['2'], blacklist: [] });
  denyChannel(access, '2', 'voice');
  assert.deepEqual(access.voice, []);
  assert.deepEqual(access.text, ['1', '2']);
  denyChannel(access, '2', 'both');
  assert.deepEqual(access.text, ['1']);
  // Adding ids never flips the mode by itself.
  const open = { mode: 'all', text: [], voice: [] };
  allowChannel(open, '5', 'text');
  assert.equal(open.mode, 'all');
  assert.equal(channelAllowed(open, '6', 'text'), true);
  // Clear empties lists but keeps the mode (allowlist+empty =
  // nothing allowed, deliberately).
  clearChannelAccess(access);
  assert.deepEqual(access, { mode: 'allowlist', text: [], voice: [], blacklist: [] });
  assert.equal(channelAllowed(access, '1', 'text'), false);
  assert.equal(setChannelMode(access, 'all'), access);
  assert.equal(channelAllowed(access, '1', 'text'), true);
  assert.equal(setChannelMode(access, 'bogus'), null);
  assert.equal(access.mode, 'all'); // untouched on invalid mode
  assert.equal(setChannelMode(access, 'allowlist'), access);
});

test('groupChannelAllowed intersects guild and group restriction', () => {
  const access = { mode: 'allowlist', text: ['1', '2'], voice: ['3'] };
  const group = { settings: { channels: { text: ['2'], voice: [] } } };
  assert.equal(groupChannelAllowed(access, group, '2', 'text'), true);
  assert.equal(groupChannelAllowed(access, group, '1', 'text'), false);
  // Empty group voice list = no group restriction for voice.
  assert.equal(groupChannelAllowed(access, group, '3', 'voice'), true);
  // Guild still wins: group-listed but guild-unlisted is denied.
  const wide = { settings: { channels: { text: ['9'], voice: [] } } };
  assert.equal(groupChannelAllowed(access, wide, '9', 'text'), false);
  // No group / no restriction / DM all pass through to guild rule.
  assert.equal(groupChannelAllowed(access, null, '1', 'text'), true);
  assert.equal(groupChannelAllowed(access, {}, '1', 'text'), true);
  assert.equal(groupChannelAllowed(access, group, null, 'text'), true);
  assert.equal(groupChannelAllowed({ mode: 'all' }, group, '2', 'text'), true);
  assert.equal(groupChannelAllowed({ mode: 'all' }, group, '1', 'text'), false);
});

test('describe + conflicts warn about jtc/welcome/home', () => {
  assert.equal(describeChannelAccess(null), 'all channels allowed');
  const access = { mode: 'allowlist', text: ['1'], voice: ['2'] };
  assert.match(describeChannelAccess(access), /allowlist/);
  assert.match(describeChannelAccess(access), /<#1>/);
  assert.deepEqual(channelAccessConflicts({ mode: 'all' },
    { jtcChannelId: '9' }), []);
  assert.deepEqual(channelAccessConflicts(access,
    { jtcChannelId: '2', welcomeChannelId: '1', homeChannelIds: ['1'] }), []);
  const warnings = channelAccessConflicts(access, {
    jtcChannelId: '1', // text-listed only: still a voice conflict
    welcomeChannelId: '8',
    homeChannelIds: ['7', '7', null]
  });
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /jtc lobby <#1>.*voice allowlist/);
  assert.match(warnings[1], /welcome channel <#8>/);
  assert.match(warnings[2], /group home channel <#7>/);
});

// --- config.js leader ----------------------------------------------

test('leader defaults to first member; legacy groups normalize', () => {
  const state = freshState();
  const { group } = createGroup(state, 'squad', ['edith', 'friday'], records);
  assert.equal(group.leaderId, 'b2');
  assert.deepEqual(group.settings.channels, { text: [], voice: [] });
  const legacy = normalizeGroup({ name: 'old', memberIds: ['b3', 'b1'] });
  assert.equal(legacy.leaderId, 'b3');
  assert.deepEqual(legacy.settings.channels, { text: [], voice: [] });
  // Stale leader (not a member) falls back to first member.
  const stale = normalizeGroup(
    { name: 'x', memberIds: ['b1'], leaderId: 'gone' });
  assert.equal(stale.leaderId, 'b1');
  assert.equal(normalizeGroup({ memberIds: [] }).leaderId, null);
  assert.equal(leaderOf(group), 'b2');
  assert.equal(leaderOf(group, records).label, 'edith');
  assert.equal(leaderOf({ memberIds: [] }), null);
  assert.match(describeGroup(group, records), /leader edith/);
});

test('leader auto-promotion on leave; first into empty group leads', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday', 'edith', 'jarvis'], records);
  groupMembership(state, 'squad', 'friday', records, false);
  assert.equal(getGroup(state, 'squad').leaderId, 'b2');
  // Removing a non-leader keeps the leader.
  groupMembership(state, 'squad', 'jarvis', records, false);
  assert.equal(getGroup(state, 'squad').leaderId, 'b2');
  groupMembership(state, 'squad', 'edith', records, false);
  assert.equal(getGroup(state, 'squad').leaderId, null);
  groupMembership(state, 'squad', 'karen', records, true);
  assert.equal(getGroup(state, 'squad').leaderId, 'b4');
  // Adding to a non-empty group does not steal leadership.
  groupMembership(state, 'squad', 'friday', records, true);
  assert.equal(getGroup(state, 'squad').leaderId, 'b4');
});

test('setGroupLeader requires membership', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday', 'edith'], records);
  const ok = setGroupLeader(state, 'squad', 'edith', records);
  assert.equal(ok.ok, true);
  assert.equal(ok.group.leaderId, 'b2');
  assert.equal(ok.rec.id, 'b2');
  const notMember = setGroupLeader(state, 'squad', 'jarvis', records);
  assert.equal(notMember.ok, false);
  assert.match(notMember.error, /not in group squad — add them first/);
  assert.equal(getGroup(state, 'squad').leaderId, 'b2'); // unchanged
  assert.equal(setGroupLeader(state, 'nope', 'edith', records).ok, false);
  assert.equal(setGroupLeader(state, 'squad', 'ghost', records).ok, false);
});

test('actingLeader falls back in member order; orderByLeader', () => {
  const group = normalizeGroup(
    { name: 's', memberIds: ['b1', 'b2', 'b3'], leaderId: 'b2' });
  const cands = [
    { id: 'b1' }, { id: 'b2', asleep: true }, { id: 'b3' },
    { id: 'outsider' }
  ];
  // Leader asleep: first available member (b1), not the outsider.
  assert.equal(actingLeader(group, cands).id, 'b1');
  assert.equal(actingLeader(group,
    [{ id: 'b2' }, { id: 'b1' }]).id, 'b2');
  assert.equal(actingLeader(group,
    [{ id: 'b1', offline: true }, { id: 'b2', asleep: true }]), null);
  assert.equal(actingLeader(group, []), null);
  // rec-shaped candidates work too.
  assert.equal(actingLeader(group, [{ rec: { id: 'b3' } }]).rec.id, 'b3');

  const entries = [{ id: 'b3' }, { id: 'zz' }, { rec: { id: 'b1' } },
    { id: 'b2' }, { id: 'aa' }];
  assert.deepEqual(orderByLeader(group, entries).map((e) => e.id ?? e.rec.id),
    ['b2', 'b1', 'b3', 'zz', 'aa']);
  assert.equal(entries[0].id, 'b3'); // input untouched
});

test('group channels setting parses, merges per kind, clears', () => {
  const state = freshState();
  createGroup(state, 'squad', ['friday'], records);
  let r = setGroupSetting(state, 'squad', 'channels',
    'text:<#111>,222 voice:333');
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { text: ['111', '222'], voice: ['333'] });
  // Naming one kind leaves the other list alone.
  r = setGroupSetting(state, 'squad', 'channels', 'text:444');
  assert.deepEqual(r.value, { text: ['444'], voice: ['333'] });
  r = setGroupSetting(state, 'squad', 'channels', 'voice:none');
  assert.deepEqual(r.value, { text: ['444'], voice: [] });
  // Object form (parent passing parsed ids).
  r = setGroupSetting(state, 'squad', 'channels',
    { text: ['1', '1'], voice: [2] });
  assert.deepEqual(r.value, { text: ['1'], voice: ['2'] });
  r = setGroupSetting(state, 'squad', 'channels', 'none');
  assert.deepEqual(r.value, { text: [], voice: [] });
  assert.equal(setGroupSetting(state, 'squad', 'channels', 'banana').ok,
    false);
  assert.equal(setGroupSetting(state, 'squad', 'leader', 'edith').ok, false);
  assert.deepEqual(getGroup(state, 'squad').settings.channels,
    { text: [], voice: [] }); // failed sets changed nothing
});

// --- jtc.js --------------------------------------------------------

test('parseJtcArgs group + normalizeJtc preserves groupName', () => {
  assert.deepEqual(parseJtcArgs('group squad-one'),
    { action: 'group', groupName: 'squad-one' });
  assert.deepEqual(parseJtcArgs('group none'),
    { action: 'group', groupName: null });
  assert.deepEqual(parseJtcArgs('group off'),
    { action: 'group', groupName: null });
  assert.equal(parseJtcArgs('group').action, 'usage');
  // Existing actions unchanged.
  assert.deepEqual(parseJtcArgs(''), { action: 'show' });
  assert.deepEqual(parseJtcArgs('off'), { action: 'off' });
  assert.deepEqual(parseJtcArgs('<#123456789> 2 4'),
    { action: 'set', channelId: '123456789', min: 2, max: 4 });
  assert.deepEqual(
    normalizeJtc({ channelId: '1', min: 3, max: 5, groupName: 'Squad' }),
    { channelId: '1', min: 3, max: 5, groupName: 'squad' });
  // Legacy shape preserved exactly when no group designated.
  assert.deepEqual(normalizeJtc({ channelId: '1', min: 9, max: 2 }),
    { channelId: '1', min: 9, max: 9 });
  assert.deepEqual(
    normalizeJtc({ channelId: '1', groupName: 'none' }),
    { channelId: '1', min: 3, max: 5 });
});

test('selectGroup leader-first: flagged, leaderId, memberOrder', () => {
  const cands = Array.from({ length: 8 }, (_, i) => ({ id: `a${i}` }));
  // Flagged leader always included + first, even in a full group.
  for (let i = 0; i < 30; i++) {
    const flagged = cands.map((c) =>
      c.id === 'a7' ? { ...c, isLeader: true } : c);
    const picked = selectGroup(flagged,
      { min: 3, max: 3, rng: seededRng(`f${i}`) });
    assert.equal(picked.length, 3);
    assert.equal(picked[0].id, 'a7');
  }
  // leaderId + memberOrder: leader first, followers member order,
  // members fill before non-members.
  const order = ['a5', 'a2', 'a6', 'a1'];
  for (let i = 0; i < 30; i++) {
    const picked = selectGroup(cands, {
      min: 3, max: 3, rng: seededRng(`m${i}`),
      leaderId: 'a5', memberOrder: order
    });
    assert.equal(picked[0].id, 'a5');
    assert.ok(picked.every((c) => order.includes(c.id)));
    const ranks = picked.slice(1).map((c) => order.indexOf(c.id));
    assert.deepEqual(ranks, [...ranks].sort((x, y) => x - y));
  }
  // Group smaller than min: non-members fill after members.
  const picked = selectGroup(cands, {
    min: 4, max: 4, rng: seededRng('fill'),
    leaderId: 'a5', memberOrder: ['a5', 'a2']
  });
  assert.deepEqual(picked.slice(0, 2).map((c) => c.id), ['a5', 'a2']);
  assert.equal(picked.length, 4);
});

test('selectGroup acting-leader fallback when leader unavailable', () => {
  const order = ['lead', 'second', 'third', 'fourth'];
  const base = order.map((id) => ({ id }));
  // Leader asleep, non-owner: not picked; acting leader first.
  let cands = base.map((c) =>
    c.id === 'lead' ? { ...c, asleep: true } : c);
  let picked = selectGroup(cands, {
    min: 3, max: 3, rng: seededRng('x'),
    leaderId: 'lead', memberOrder: order
  });
  assert.deepEqual(picked.map((c) => c.id), ['second', 'third', 'fourth']);
  // Leader asleep but owner: leader wakes and leads.
  picked = selectGroup(cands, {
    min: 3, max: 3, rng: seededRng('x'), isOwner: true,
    leaderId: 'lead', memberOrder: order
  });
  assert.equal(picked[0].id, 'lead');
  assert.equal(picked.length, 3);
  // Leader already in voice: never yanked, acting leader first.
  cands = base.map((c) => c.id === 'lead' ? { ...c, inVoice: true } : c);
  picked = selectGroup(cands, {
    min: 2, max: 2, rng: seededRng('y'),
    leaderId: 'lead', memberOrder: order
  });
  assert.equal(picked[0].id, 'second');
  assert.ok(!picked.some((c) => c.id === 'lead'));
  // actingLeaderFrom mirrors the same decisions.
  assert.equal(actingLeaderFrom(cands, 'lead', order).id, 'second');
  assert.equal(actingLeaderFrom(base, 'lead', order).id, 'lead');
  assert.equal(actingLeaderFrom([], 'lead', order), null);
  assert.equal(actingLeaderFrom(
    [{ id: 'a', asleep: true }], 'a', ['a']), null);
  assert.equal(actingLeaderFrom(
    [{ id: 'a', asleep: true }], 'a', ['a'], { isOwner: true }).id, 'a');
});

test('staggerDelays cumulative: leader first, gap between joins', () => {
  for (const seed of ['s', 'a', 'b', 'c']) {
    const d = staggerDelays(5, seededRng(seed));
    assert.equal(d.length, 5);
    assert.ok(d[0] >= 300 && d[0] <= 600);
    for (let i = 1; i < d.length; i++) {
      assert.ok(d[i] >= d[i - 1] + JTC_STAGGER_GAP_MS,
        `${d[i]} after ${d[i - 1]}`);
    }
    assert.ok(d.every((x) => x <= 2400)); // legacy bound at count 5
  }
  assert.deepEqual(staggerDelays(0), []);
});

test('blacklist beats allowlist and all mode', async () => {
  const {
    blacklistChannel, unblacklistChannel, channelAllowed,
    describeChannelAccess, isBlacklisted
  } = await import('../src/channels.js');
  const access = { mode: 'all', text: [], voice: [] };
  blacklistChannel(access, '111');
  assert.equal(channelAllowed(access, '111', 'text'), false);
  assert.equal(channelAllowed(access, '111', 'voice'), false);
  assert.equal(channelAllowed(access, '222', 'text'), true);
  assert.equal(isBlacklisted(access, '111'), true);
  assert.match(describeChannelAccess(access), /blacklisted/);
  const listed = { mode: 'allowlist', text: ['111'], voice: ['111'] };
  blacklistChannel(listed, '111');
  assert.equal(channelAllowed(listed, '111', 'text'), false);
  unblacklistChannel(listed, '111');
  assert.equal(channelAllowed(listed, '111', 'text'), true);
});
