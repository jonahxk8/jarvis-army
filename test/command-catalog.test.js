// Dashboard Commands page: catalog completeness against the real
// command surface, form -> command-line building, dangerous/secret
// gates, payload text extraction, action validation + routing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COMMAND_CATALOG, buildCommandLine, catalogEntry,
  commandSecretProblem, isDangerousCommand, payloadToText,
  redactCommand
} from '../src/command-catalog.js';
import {
  DASHBOARD_ACTIONS, DASHBOARD_CATEGORIES, validateAction
} from '../src/dashboard.js';
import { createDashboardAdapter } from '../src/dashboard-adapter.js';

test('catalog covers every prefix command in route()', () => {
  const src = readFileSync(
    new URL('../src/commands.js', import.meta.url), 'utf8');
  const cases = [...src.matchAll(/case '([a-z]+)':/g)]
    .map((m) => m[1]);
  assert.ok(cases.length > 50, 'route switch found');
  const ids = new Set(COMMAND_CATALOG.map((e) => e.id));
  for (const name of cases) {
    assert.ok(ids.has(name), `!${name} missing from catalog`);
  }
});

test('catalog covers every command named in !help', () => {
  const ids = new Set(COMMAND_CATALOG.map((e) => e.id));
  // helpText lives in commands.js (importing it boots config);
  // parse its source for the !words it names instead.
  const src = readFileSync(
    new URL('../src/commands.js', import.meta.url), 'utf8');
  const helpBody = src.slice(src.indexOf('export function helpText'),
    src.indexOf('// --- server setup'));
  const named = new Set([...helpBody.matchAll(/\$\{p\}([a-z]+)/g)]
    .map((m) => m[1]));
  for (const name of named) {
    assert.ok(ids.has(name) || ids.has(`token-${name}`),
      `help names !${name} but catalog lacks it`);
  }
});

test('catalog covers slash surface (/token subs, /config, /setup, /aikey, /mybot)', () => {
  const ids = new Set(COMMAND_CATALOG.map((e) => e.id));
  for (const sub of ['add', 'bulk', 'list', 'remove', 'off', 'on',
    'nuke', 'summon', 'chat', 'convo', 'react', 'autojoin', 'mode']) {
    assert.ok(ids.has(`token-${sub}`), `/token ${sub} missing`);
  }
  for (const id of ['config', 'setup', 'aikey', 'mybot']) {
    assert.ok(ids.has(id), `/${id} missing`);
  }
  // Unique ids, grouped, described.
  assert.equal(ids.size, COMMAND_CATALOG.length);
  for (const e of COMMAND_CATALOG) {
    assert.ok(e.group && e.desc && e.usage, `${e.id} incomplete`);
    assert.ok(e.template || e.action, `${e.id} has no execution path`);
  }
  assert.ok(DASHBOARD_CATEGORIES.some(([id]) => id === 'commands'));
});

test('buildCommandLine: mentions, optionals, required, specials', () => {
  assert.equal(buildCommandLine(catalogEntry('pack'),
    { user: '123456789012345678', rounds: '3', vc: 'vc' }).line,
  '!pack <@123456789012345678> 3 vc');
  assert.equal(buildCommandLine(catalogEntry('rename'),
    { bot: 'zo', name: 'pall' }).line, '!rename zo pall');
  assert.equal(buildCommandLine(catalogEntry('doctor'), {}).line,
    '!doctor');
  assert.match(buildCommandLine(catalogEntry('pack'), {}).error,
    /required/);
  assert.equal(buildCommandLine(catalogEntry('welcome'),
    { channel: '222222222222222222' }).line,
  '!welcome <#222222222222222222>');
  assert.equal(buildCommandLine(catalogEntry('jtc'),
    { mode: 'off' }).line, '!jtc off');
  assert.equal(buildCommandLine(catalogEntry('channels'),
    { mode: 'blacklist', channel: '333333333333333333' }).line,
  '!channels blacklist <#333333333333333333>');
  // Non-snowflake user text passes raw (handler validates).
  assert.equal(buildCommandLine(catalogEntry('memory'),
    { user: 'mina' }).line, '!memory mina');
});

test('dangerous commands need confirm; safe ones do not', () => {
  for (const line of ['!quiet', '!reset', '!token remove zo',
    '!token nuke', '!backup restore abc', '!backup confirm xyz',
    '!whitelist deny 123', '!group delete squad',
    '!preset delete mine', '!mybot remove botty', '!channels clear']) {
    assert.ok(isDangerousCommand(line), line);
  }
  for (const line of ['!doctor', '!pack <@123456789> 3',
    '!backup list', '!whitelist approve 123', '!token list',
    '!group list', '!channels blacklist <#123456789>']) {
    assert.ok(!isDangerousCommand(line), line);
  }
  // Catalog danger flags line up with the gate.
  for (const e of COMMAND_CATALOG.filter((x) => x.danger)) {
    const built = buildCommandLine(e,
      Object.fromEntries((e.args ?? []).map((a) => [a.key, 'zo'])));
    if (built.line) {
      assert.ok(isDangerousCommand(built.line),
        `${e.id} flagged danger but gate misses ${built.line}`);
    }
  }
});

test('secrets never ride in a command line', () => {
  assert.ok(commandSecretProblem('!token add whatever'));
  assert.ok(commandSecretProblem('!token bulk a b c'));
  const fake = `${'A'.repeat(24)}.${'b'.repeat(6)}.${'C'.repeat(27)}`;
  assert.ok(commandSecretProblem(`!say zo ${fake}`));
  assert.equal(commandSecretProblem('!doctor'), null);
  assert.ok(!redactCommand(`!say zo ${fake}`).includes(fake));
});

test('payloadToText: string, embed, V2 container', () => {
  assert.equal(payloadToText('hi'), 'hi');
  assert.equal(payloadToText({
    embeds: [{ title: 'doctor', description: 'all good',
      fields: [{ name: 'pool', value: '3 online' }] }]
  }), 'doctor\nall good\npool: 3 online');
  assert.equal(payloadToText({
    components: [{ components: [{ content: '**commands**\n!doctor' }] }]
  }), '**commands**\n!doctor');
  assert.equal(payloadToText({
    embeds: [{ toJSON: () => ({ description: 'built' }) }]
  }), 'built');
  assert.equal(payloadToText(null), '');
});

test('validateAction: runCommand + tokenBulk shapes', () => {
  assert.ok(DASHBOARD_ACTIONS.includes('runCommand'));
  assert.ok(DASHBOARD_ACTIONS.includes('tokenBulk'));
  assert.equal(validateAction({ action: 'runCommand',
    params: { command: '!doctor', guildId: '123456789012345678',
      confirmed: true } }).ok, true);
  assert.equal(validateAction({ action: 'runCommand',
    params: { command: '!doctor\n!quiet' } }).ok, false);
  assert.equal(validateAction({ action: 'runCommand',
    params: { command: '!doctor', evil: 1 } }).ok, false);
  assert.equal(validateAction({ action: 'runCommand',
    params: {} }).ok, false);
  const tok = `${'A'.repeat(24)}.${'b'.repeat(6)}.${'C'.repeat(27)}`;
  const bulk = validateAction({ action: 'tokenBulk',
    params: { tokens: `${tok}\n${tok}` } });
  assert.equal(bulk.ok, true);
  assert.equal(validateAction({ action: 'tokenBulk',
    params: { tokens: 'not-a-token' } }).ok, false);
});

test('adapter routes runCommand/tokenBulk to runtime hooks', async () => {
  const calls = [];
  const adapter = createDashboardAdapter({
    state: {}, store: { all: () => [], byId: () => null },
    actions: {
      runCommand: async (p) => {
        calls.push(['runCommand', p]);
        return { ok: true, data: { output: 'ran' } };
      },
      tokenBulk: async (p) => {
        calls.push(['tokenBulk', p]);
        return { ok: true, data: { output: 'online' } };
      }
    }
  });
  const r1 = await adapter.performAction('runCommand',
    { command: '!doctor', confirmed: false });
  assert.equal(r1.ok, true);
  assert.equal(r1.data.output, 'ran');
  const r2 = await adapter.performAction('tokenBulk',
    { tokens: 'x y' });
  assert.equal(r2.ok, true);
  assert.deepEqual(calls.map((c) => c[0]),
    ['runCommand', 'tokenBulk']);
});
