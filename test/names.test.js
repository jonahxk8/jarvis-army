// Rename tests: parsing/validation/slug/collision/reset (pure),
// nickname application against mocked discord.js-shaped objects,
// and wake-by-display-name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyNickname, formatNames, parseRenameArgs, planRename, planReset,
  reapplyNickname, resolveBot, sanitizeDisplayName, slugForName,
  summarizeNickResults
} from '../src/names.js';
import { parseWake } from '../src/interact.js';

const rec = (id, label, extra = {}) => ({
  id, label, displayName: null, aliases: [], discordId: null, ...extra
});

test('sanitizeDisplayName: multi-word ok, whitespace collapsed', () => {
  assert.deepEqual(sanitizeDisplayName('  Big   Jarvis Prime '),
    { ok: true, name: 'Big Jarvis Prime' });
  assert.equal(sanitizeDisplayName('🔥 Jarvis').ok, true);
  assert.equal(sanitizeDisplayName('x'.repeat(32)).ok, true);
});

test('sanitizeDisplayName: rejects pings, mentions, newlines, overlong, empty', () => {
  for (const bad of ['@everyone', 'hey @here', '<@123456>', '<@&123>', 'two\nlines',
    'x'.repeat(33), '', '   ', '🔥🔥', 'a\u200bb']) {
    assert.equal(sanitizeDisplayName(bad).ok, false, JSON.stringify(bad));
  }
  assert.match(sanitizeDisplayName('@everyone').error, /ping/);
  assert.match(sanitizeDisplayName('x'.repeat(33)).error, /32/);
});

test('slugForName: derived label is command/wake friendly', () => {
  assert.equal(slugForName('Big Jarvis Prime!'), 'big-jarvis-prime');
  assert.equal(slugForName('José 🔥'), 'jose');
  assert.equal(slugForName('  --Weird__Name-- '), 'weird-name');
  assert.equal(slugForName('🔥'), 'bot');
});

test('parseRenameArgs: label, mention, multi-word, reset, usage', () => {
  assert.deepEqual(parseRenameArgs(['friday', 'Big', 'Jarvis', 'Prime']),
    { ok: true, target: 'friday', reset: false, nameRaw: 'Big Jarvis Prime' });
  assert.deepEqual(parseRenameArgs(['<@123>', 'New', 'Name']),
    { ok: true, target: '<@123>', reset: false, nameRaw: 'New Name' });
  assert.deepEqual(parseRenameArgs(['friday', 'reset']),
    { ok: true, target: 'friday', reset: true, nameRaw: null });
  // "Reset Button" is a name, not a reset.
  assert.equal(parseRenameArgs(['friday', 'Reset', 'Button']).reset, false);
  assert.equal(parseRenameArgs([]).ok, false);
  assert.equal(parseRenameArgs(['friday']).ok, false);
});

test('resolveBot: mention, label, alias, display name; label wins ties', () => {
  const a = rec('1', 'friday', { discordId: '111', aliases: ['edith'], displayName: 'Big Friday' });
  const b = rec('2', 'edith');
  const all = [a, b];
  assert.equal(resolveBot(all, '<@111>').id, '1');
  assert.equal(resolveBot(all, '<@!111>').id, '1');
  assert.equal(resolveBot(all, 'FRIDAY').id, '1');
  assert.equal(resolveBot(all, 'edith').id, '2'); // real label beats a's alias
  assert.equal(resolveBot([a], 'edith').id, '1'); // alias when unclaimed
  assert.equal(resolveBot(all, 'big friday').id, '1');
  assert.equal(resolveBot(all, 'nope'), null);
  assert.equal(resolveBot(all, '<@999>'), null);
});

test('planRename: slug collision gets -2, old label kept as alias', () => {
  const a = rec('1', 'friday');
  const b = rec('2', 'big-jarvis');
  const plan = planRename(a, [a, b], 'Big Jarvis');
  assert.equal(plan.ok, true);
  assert.equal(plan.displayName, 'Big Jarvis');
  assert.equal(plan.label, 'big-jarvis-2');
  assert.deepEqual(plan.aliases, ['friday']);
  // Collision with another bot's alias also avoided.
  const c = rec('3', 'karen', { aliases: ['prime'] });
  assert.equal(planRename(a, [a, c], 'Prime').label, 'prime-2');
  // Renaming to its own current name is fine (no self-collision).
  const d = rec('4', 'prime', { displayName: 'Prime' });
  assert.equal(planRename(d, [d], 'Prime').label, 'prime');
  assert.equal(planRename(a, [a], '@everyone').ok, false);
});

test('planReset: display name cleared, label and aliases kept', () => {
  const a = rec('1', 'big-jarvis', { displayName: 'Big Jarvis', aliases: ['friday'] });
  assert.deepEqual(planReset(a),
    { ok: true, displayName: null, label: 'big-jarvis', aliases: ['friday'] });
});

// --- nickname application with mocked discord objects ---

const mockGuild = (id, me, name = `guild-${id}`) => ({
  id, name, members: { me }
});
const mockMe = ({ nickname = null, perms = ['ChangeNickname'], fail = null } = {}) => ({
  nickname,
  permissions: { has: (p) => perms.includes(p) },
  calls: [],
  async setNickname(nick) {
    this.calls.push(nick);
    if (fail) throw fail;
    this.nickname = nick;
  }
});
const mockClient = (guilds) => ({ guilds: { cache: new Map(guilds.map((g) => [g.id, g])) } });

test('applyNickname: sets in every guild, command guild first, skips already-correct', async () => {
  const me1 = mockMe();
  const me2 = mockMe({ nickname: 'Big Jarvis' });
  const client = mockClient([mockGuild('a', me1), mockGuild('b', me2)]);
  const results = await applyNickname(client, 'Big Jarvis', { guildId: 'b' });
  assert.equal(results[0].guildId, 'b'); // command guild first
  assert.deepEqual(results.map((r) => r.status), ['already', 'set']);
  assert.deepEqual(me1.calls, ['Big Jarvis']);
  assert.deepEqual(me2.calls, []); // no API spam when already correct
});

test('applyNickname: missing permission reported, not thrown', async () => {
  const me = mockMe({ perms: [] });
  const results = await applyNickname(mockClient([mockGuild('a', me)]), 'New Name');
  assert.equal(results[0].status, 'failed');
  assert.match(results[0].error, /Change Nickname/);
  assert.deepEqual(me.calls, []);
  // ManageNicknames also suffices.
  const me2 = mockMe({ perms: ['ManageNicknames'] });
  const ok = await applyNickname(mockClient([mockGuild('a', me2)]), 'New Name');
  assert.equal(ok[0].status, 'set');
});

test('applyNickname: Discord 50013 and hierarchy errors are friendly', async () => {
  const denied = Object.assign(new Error('Missing Permissions'), { code: 50013 });
  const r1 = await applyNickname(
    mockClient([mockGuild('a', mockMe({ fail: denied }))]), 'New Name');
  assert.match(r1[0].error, /missing permission/);
  const hier = new Error('Cannot change nickname of a member with higher role');
  const r2 = await applyNickname(
    mockClient([mockGuild('a', mockMe({ fail: hier }))]), 'New Name');
  assert.match(r2[0].error, /hierarchy/);
});

test('applyNickname: reset clears (null), fetchMe fallback, no guilds', async () => {
  const me = mockMe({ nickname: 'Big Jarvis' });
  const guild = { id: 'a', name: 'A', members: { me: null, fetchMe: async () => me } };
  const results = await applyNickname(mockClient([guild]), null);
  assert.equal(results[0].status, 'set');
  assert.deepEqual(me.calls, [null]);
  assert.deepEqual(await applyNickname(mockClient([]), 'X'), []);
  assert.deepEqual(await applyNickname(null, 'X'), []);
});

test('reapplyNickname: only when a display name is persisted', async () => {
  const me = mockMe();
  const client = mockClient([mockGuild('a', me)]);
  assert.deepEqual(await reapplyNickname(client, rec('1', 'friday')), []);
  assert.deepEqual(me.calls, []);
  const results = await reapplyNickname(
    client, rec('1', 'big-jarvis', { displayName: 'Big Jarvis' }));
  assert.equal(results[0].status, 'set');
  assert.deepEqual(me.calls, ['Big Jarvis']);
});

test('summarizeNickResults + formatNames', () => {
  assert.equal(summarizeNickResults([], 'X'), null);
  assert.match(summarizeNickResults(
    [{ status: 'set' }, { status: 'already' }], 'Big Jarvis'),
  /nickname set to "Big Jarvis" in 1 server · already correct in 1/);
  assert.match(summarizeNickResults(
    [{ status: 'failed', error: 'missing permission (x)' }], 'Big Jarvis'),
  /nickname failed in 1 server: missing permission/);
  const listing = formatNames([
    rec('1', 'big-jarvis', { displayName: 'Big Jarvis', aliases: ['friday'] }),
    rec('2', 'edith')
  ], new Set(['1']));
  assert.match(listing, /big-jarvis — "Big Jarvis" — online · aka friday/);
  assert.match(listing, /edith — \(default name\) — offline/);
  assert.equal(formatNames([]), 'no bots in the pool.');
});

test('parseWake: display name and old label wake the renamed bot', () => {
  const bots = [
    { label: 'big-jarvis-prime', displayName: 'Big Jarvis Prime', aliases: ['friday'] },
    { label: 'edith', displayName: null, aliases: [] }
  ];
  assert.deepEqual(parseWake('Big Jarvis Prime thoughts?', bots),
    {
      kind: 'label', label: 'big-jarvis-prime', text: 'thoughts?',
      phrase: 'big jarvis prime', wakeName: 'big jarvis prime'
    });
  assert.equal(parseWake('hey big jarvis prime, hi', bots).label, 'big-jarvis-prime');
  assert.equal(parseWake('friday hi', bots).label, 'big-jarvis-prime'); // old label
  assert.equal(parseWake('big-jarvis-prime hi', bots).label, 'big-jarvis-prime');
  assert.equal(parseWake('edith hi', bots).label, 'edith');
  // Longest name beats generic jarvis; plain jarvis still generic.
  assert.equal(parseWake('jarvis prime hi',
    [{ label: 'jarvis-prime', displayName: 'Jarvis Prime', aliases: [] }]).label,
  'jarvis-prime');
  assert.equal(parseWake('jarvis hi', bots).kind, 'generic');
  // Whole-name only: partial display name doesn't wake.
  assert.equal(parseWake('big jarvis primex hi', bots), null);
  assert.equal(parseWake('big jarvis hi', bots), null);
});

test('resolveBot: real Discord username/global/nickname/wake names', () => {
  const xo = rec('1', 'bot1', {
    discordUsername: 'xo', globalDisplayName: 'XO Prime',
    nicknamesByGuild: { g1: 'shadowfox' }, wakeNames: ['x-man']
  });
  const other = rec('2', 'edith', { username: 'edith_real' });
  const all = [xo, other];
  assert.equal(resolveBot(all, 'xo').id, '1');
  assert.equal(resolveBot(all, '@xo').id, '1');
  assert.equal(resolveBot(all, 'xo prime').id, '1');
  assert.equal(resolveBot(all, 'x-man').id, '1');
  assert.equal(resolveBot(all, 'edith_real').id, '2');
  // Guild nickname: scoped when a guild is given, any when not.
  assert.equal(resolveBot(all, 'shadowfox', { guildId: 'g1' }).id, '1');
  assert.equal(resolveBot(all, 'shadowfox', { guildId: 'g2' }), null);
  assert.equal(resolveBot(all, 'shadowfox').id, '1');
  // Label still wins over another bot's username.
  const clash = [rec('3', 'xo'), xo];
  assert.equal(resolveBot(clash, 'xo').id, '3');
});

test('formatNames: username, global display, nickname, wake names shown', () => {
  const listing = formatNames([
    rec('1', 'bot1', {
      discordUsername: 'xo', globalDisplayName: 'XO',
      nicknamesByGuild: { g1: 'shadowfox', g2: 'othernick' }
    }),
    rec('2', 'edith')
  ], new Set(['1']), { guildId: 'g1' });
  assert.match(listing, /bot1 — \(default name\) — online/);
  assert.match(listing, /discord: xo/);
  assert.match(listing, /global: XO/);
  assert.match(listing, /nick: shadowfox/);
  assert.doesNotMatch(listing, /othernick/); // other guild's nick hidden
  assert.match(listing, /wakes: bot1, xo, shadowfox/);
  assert.match(listing, /edith — \(default name\) — offline · wakes: edith/);
  // No guild context: known nicknames still listed, wake list has
  // no guild nickname (it would not trigger without the guild).
  const noGuild = formatNames([
    rec('1', 'bot1', {
      discordUsername: 'xo', nicknamesByGuild: { g1: 'shadowfox' }
    })
  ], new Set());
  assert.match(noGuild, /nick: shadowfox/);
  assert.match(noGuild, /wakes: bot1, xo$/m);
});
