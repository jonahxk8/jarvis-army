// Per-server free AI keys: encrypted store, key-free status,
// stack selection (own key / share toggle / DM / hard off),
// per-guild budget isolation, guild key actually used by think,
// dashboard toggle + per-server status sanitizing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-guild-keys-'));
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID ??= '123456789012345678';
process.env.DATA_DIR = dataDir;
process.env.TOKENS_KEY = 'test-tokens-key';
process.env.AI_MODE = '';
const GLOBAL_KEY = `gsk_${'G'.repeat(52)}`;
process.env.GROQ_API_KEY = GLOBAL_KEY;
process.env.GEMINI_API_KEY = '';

const { createGuildKeys, guildKeys, validateGuildKey } =
  await import('../src/guild-keys.js');
const brain = await import('../src/brain.js');
const {
  sanitizeSettings, validateSettingsPatch, dashboardPageHtml
} = await import('../src/dashboard.js');
const { createDashboardAdapter } =
  await import('../src/dashboard-adapter.js');

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const GROQ_A = `gsk_${'A'.repeat(52)}`;
const GROQ_B = `gsk_${'B'.repeat(52)}`;
const GEMINI_A = `AIza${'C'.repeat(35)}`;
const GEMINI_NEW = `AQ.${'D'.repeat(50)}`;

function memoryKeys() {
  let saved = null;
  const keys = createGuildKeys({
    load: () => saved,
    save: (v) => { saved = structuredClone(v); },
    now: () => 1_700_000_000_000
  });
  return { keys, saved: () => saved };
}

test('guild-keys store: set/get/remove, status never leaks a key', () => {
  const { keys, saved } = memoryKeys();
  const st = keys.set('111111111111111111', 'groq', GROQ_A, '999');
  assert.deepEqual(st, {
    guildId: '111111111111111111', groq: true, gemini: false,
    updatedAt: 1_700_000_000_000, updatedBy: '999'
  });
  keys.set('111111111111111111', 'gemini', GEMINI_NEW, '999');
  assert.deepEqual(keys.get('111111111111111111'),
    { groq: GROQ_A, gemini: GEMINI_NEW });
  assert.equal(keys.status('111111111111111111').gemini, true);
  assert.ok(!JSON.stringify(keys.status('111111111111111111'))
    .includes(GROQ_A));
  assert.ok(!JSON.stringify(keys.allStatus()).includes(GEMINI_NEW));
  assert.deepEqual(keys.allStatus().map((r) => r.guildId),
    ['111111111111111111']);
  // Persisted shape carries the keys (sealing is store.js's job).
  assert.equal(saved().guilds['111111111111111111'].groq, GROQ_A);

  // Remove one provider, then all.
  assert.equal(keys.remove('111111111111111111', 'groq').groq, false);
  assert.deepEqual(keys.get('111111111111111111'),
    { groq: null, gemini: GEMINI_NEW });
  keys.remove('111111111111111111');
  assert.equal(keys.get('111111111111111111'), null);
  assert.deepEqual(keys.allStatus(), []);
  assert.equal(keys.status('nope').groq, false);
});

test('guild-keys validation: shapes, provider, no key echo in errors', () => {
  const { keys } = memoryKeys();
  assert.equal(validateGuildKey('groq', GROQ_A).ok, true);
  assert.equal(validateGuildKey('gemini', GEMINI_A).ok, true);
  assert.equal(validateGuildKey('gemini', GEMINI_NEW).ok, true);
  assert.equal(validateGuildKey('groq', GEMINI_A).ok, false);
  assert.equal(validateGuildKey('openrouter', GROQ_A).ok, false);
  assert.equal(validateGuildKey('groq', 'gsk_short').ok, false);
  assert.equal(validateGuildKey('groq', ` ${GROQ_A} `).value, GROQ_A);
  const bad = 'not-a-real-key-but-secret-looking-123456';
  assert.throws(() => keys.set('222', 'groq', bad),
    (e) => !e.message.includes(bad));
  assert.throws(() => keys.set('bad/guild', 'groq', GROQ_A),
    /invalid guild id/);
  assert.throws(() => keys.remove('222', 'openrouter'), /groq or gemini/);
});

test('singleton persists sealed via store.js when TOKENS_KEY set', () => {
  guildKeys.set('333333333333333333', 'groq', GROQ_B, '777');
  const raw = fs.readFileSync(
    path.join(dataDir, 'guild-keys.json'), 'utf8');
  assert.ok(raw.startsWith('enc:v1:'), 'sealed at rest');
  assert.ok(!raw.includes(GROQ_B), 'key not in file bytes');
  assert.ok(!JSON.stringify(guildKeys.allStatus()).includes(GROQ_B));
  // providersFor: guild quota only, global providers never mixed in.
  const providers = guildKeys.providersFor('333333333333333333', {
    OPENROUTER_API_KEY: 'sk-or-global', LLM_API_KEY: 'x',
    LLM_BASE_URL: 'https://example.test/v1', LLM_MODEL: 'm'
  });
  assert.deepEqual(providers.map((p) => p.id), ['groq']);
  assert.equal(providers[0].key, GROQ_B);
  assert.deepEqual(guildKeys.providersFor('444444444444444444'), []);
  guildKeys.remove('333333333333333333');
});

test('routing selection: own / share off / share on / DM / hard off', () => {
  const { keys } = memoryKeys();
  keys.set('guild-own', 'groq', GROQ_A);
  const globalStack = { marker: 'global' };
  const base = {
    keys, globalStack, hasGlobal: true, budgetDir: dataDir,
    fetchImpl: async () => { throw new Error('no fetch in selection'); }
  };
  const own = brain.resolveStackForGuild('guild-own',
    { ...base, state: {} });
  assert.equal(own.source, 'guild');
  assert.notEqual(own.stack, globalStack);
  // Own key wins even when sharing is on.
  assert.equal(brain.resolveStackForGuild('guild-own',
    { ...base, state: { systems: { shareAiKey: true } } }).source,
  'guild');
  // No key + share absent/false -> local, global untouched.
  for (const state of [{}, { systems: {} },
    { systems: { shareAiKey: false } }, null]) {
    const r = brain.resolveStackForGuild('guild-none', { ...base, state });
    assert.equal(r.source, 'local');
    assert.equal(r.stack, null);
    assert.equal(r.reason, 'no-guild-key-share-off');
  }
  // Share on -> global. DM -> global regardless of share.
  const shared = brain.resolveStackForGuild('guild-none',
    { ...base, state: { systems: { shareAiKey: true } } });
  assert.equal(shared.source, 'global');
  assert.equal(shared.stack, globalStack);
  assert.equal(brain.resolveStackForGuild(null,
    { ...base, state: {} }).source, 'global');
  // Share on but no global key -> local.
  assert.equal(brain.resolveStackForGuild('guild-none', {
    ...base, hasGlobal: false,
    state: { systems: { shareAiKey: true } }
  }).reason, 'no-global-key');
  // Hard off beats own key + share + DM.
  for (const gid of ['guild-own', 'guild-none', null]) {
    const r = brain.resolveStackForGuild(gid, {
      ...base, hardOff: true,
      state: { systems: { shareAiKey: true } }
    });
    assert.equal(r.source, 'local');
    assert.equal(r.reason, 'ai-mode-off');
  }
  assert.equal(brain.resolveStackForGuild('guild-own',
    { ...base, env: { AI_MODE: 'off' } }).reason, 'ai-mode-off');
});

test('budget isolation: guild stacks spend only their own file/key', async () => {
  const { keys } = memoryKeys();
  keys.set('guild-budget-a', 'groq', GROQ_A);
  keys.set('guild-budget-b', 'groq', GROQ_B);
  const auths = [];
  const fetchImpl = async (url, opts) => {
    auths.push(opts.headers.authorization);
    return {
      status: 200, ok: true,
      json: async () => ({
        choices: [{ message: { content: 'ok from guild stack' } }]
      })
    };
  };
  const env = { AI_MODE: '', GROQ_DAILY_BUDGET: '1' };
  const a = brain.resolveStackForGuild('guild-budget-a',
    { keys, fetchImpl, budgetDir: dataDir, env, state: {} });
  const b = brain.resolveStackForGuild('guild-budget-b',
    { keys, fetchImpl, budgetDir: dataDir, env, state: {} });
  assert.notEqual(a.stack, b.stack);
  const msg = [{ role: 'user', content: 'hi' }];
  assert.equal((await a.stack.tryChat(msg)).provider, 'groq');
  assert.deepEqual(auths, [`Bearer ${GROQ_A}`],
    'guild A turn used guild A key');
  // A is now spent (budget 1/model, 3 models -> drain the rest).
  await a.stack.tryChat(msg);
  await a.stack.tryChat(msg);
  assert.equal(await a.stack.tryChat(msg), null, 'A exhausted');
  const callsAfterA = auths.length;
  // B untouched by A's spend: still has its full budget.
  assert.ok(b.stack.status().every((r) => r.attempts === 0));
  assert.equal((await b.stack.tryChat(msg)).provider, 'groq');
  assert.equal(auths.at(-1), `Bearer ${GROQ_B}`);
  assert.equal(auths.length, callsAfterA + 1);
  // Separate budget files; global budget file never created here.
  assert.ok(fs.existsSync(
    path.join(dataDir, 'ai-budget-guild-guild-budget-a.json')));
  assert.ok(fs.existsSync(
    path.join(dataDir, 'ai-budget-guild-guild-budget-b.json')));
  assert.ok(!fs.existsSync(path.join(dataDir, 'ai-budget.json')));
  // Cached per guild: same stack object on re-resolve.
  assert.equal(brain.resolveStackForGuild('guild-budget-a',
    { keys, fetchImpl, budgetDir: dataDir, env, state: {} }).stack,
  a.stack);
});

test('testGuildAi proves the guild key, errors carry no key', async () => {
  const { keys } = memoryKeys();
  keys.set('guild-test', 'groq', GROQ_A);
  const okFetch = async (url, opts) => {
    assert.equal(opts.headers.authorization, `Bearer ${GROQ_A}`);
    return {
      status: 200, ok: true,
      json: async () => ({ choices: [{ message: { content: 'ok' } }] })
    };
  };
  const ok = await brain.testGuildAi('guild-test', {}, {
    keys, fetchImpl: okFetch, budgetDir: dataDir, env: { AI_MODE: '' }
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.provider, 'groq');
  const none = await brain.testGuildAi('guild-none', {}, {
    keys, fetchImpl: okFetch, budgetDir: dataDir, env: { AI_MODE: '' }
  });
  assert.equal(none.ok, false);
  assert.match(none.error, /no key saved/);
});

test('dashboard: share toggle validates + sanitizes, keys never shown', () => {
  assert.equal(validateSettingsPatch(
    { systems: { shareAiKey: true } }).ok, true);
  assert.equal(validateSettingsPatch(
    { systems: { shareAiKey: 'yes' } }).ok, false);
  assert.equal(validateSettingsPatch(
    { features: { ai: { shareAiKey: true } } }).ok, true);
  const clean = sanitizeSettings({
    systems: { shareAiKey: true },
    features: {
      ai: {
        mode: 'free', shareAiKey: true,
        guildKeys: [{
          guildId: '123456789012345678', name: 'srv', groq: true,
          gemini: false, updatedAt: 123,
          groqKey: GROQ_A, key: GROQ_A, apiKey: GROQ_A
        }, { guildId: 'not-an-id', groq: true }]
      }
    }
  });
  assert.equal(clean.systems.shareAiKey, true);
  assert.equal(clean.features.ai.shareAiKey, true);
  assert.deepEqual(clean.features.ai.guildKeys, [{
    guildId: '123456789012345678', name: 'srv',
    groq: true, gemini: false, updatedAt: 123
  }]);
  assert.ok(!JSON.stringify(clean).includes(GROQ_A));
  // Default off when absent.
  assert.equal(sanitizeSettings({}).features.ai.shareAiKey, false);
  assert.deepEqual(sanitizeSettings({}).features.ai.guildKeys, []);
  const html = dashboardPageHtml('nonce');
  assert.match(html, /Share my key with other servers/);
  assert.match(html, /Per-server keys/);
});

test('adapter: snapshot booleans only, toggle survives other saves', async () => {
  const state = {
    channels: {}, guilds: {}, systems: {}, groups: {},
    customPresets: {}
  };
  const store = { all: () => [], byId: () => null, update: () => {} };
  const adapter = createDashboardAdapter({
    state, store,
    directory: () => [{
      id: '123456789012345678', name: 'srv', iconUrl: null,
      memberCount: 3, channels: [], users: []
    }],
    guildKeysStatus: () => [{
      guildId: '123456789012345678', groq: true, gemini: false,
      updatedAt: 42, key: GROQ_A
    }, {
      guildId: '987654321098765432', groq: false, gemini: true,
      updatedAt: 43
    }]
  });
  const snap = adapter.getSettings();
  assert.equal(snap.features.ai.shareAiKey, false, 'default OFF');
  assert.equal(snap.systems.shareAiKey, false);
  assert.deepEqual(snap.features.ai.guildKeys, [
    { guildId: '123456789012345678', name: 'srv',
      groq: true, gemini: false, updatedAt: 42 },
    { guildId: '987654321098765432', name: null,
      groq: false, gemini: true, updatedAt: 43 }
  ]);
  assert.ok(!JSON.stringify(snap).includes(GROQ_A));

  await adapter.updateSettings({ systems: { shareAiKey: true } });
  assert.equal(state.systems.shareAiKey, true);
  assert.equal(adapter.getSettings().features.ai.shareAiKey, true);
  // An unrelated systems save must not reset sharing (v3
  // normalizeSystems does not know shareAiKey yet).
  await adapter.updateSettings({ systems: { freeAi: false } });
  assert.equal(state.systems.shareAiKey, true);
  await adapter.updateSettings({ features: { ai: { mode: 'free' } } });
  assert.equal(state.systems.shareAiKey, true);
  await adapter.updateSettings({ systems: { shareAiKey: false } });
  assert.equal(state.systems.shareAiKey, false);
});

// Last: builds the cached global/guild stacks around the mock
// fetch, so it runs after the injected-fetch tests above.
test('think: guild key used, share-off guild local, DM global', async () => {
  guildKeys.set('555555555555555555', 'groq', GROQ_A, '777');
  const auths = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    auths.push(opts.headers.authorization);
    return {
      status: 200, ok: true,
      json: async () => ({
        choices: [{ message: { content:
          'queue at this hour is just punishment fr' } }]
      })
    };
  };
  brain.resetAiChatRateLimits();
  brain.resetGuildStackCache();
  const rec = { id: 'bguild', label: 'jarvis' };
  const turn = (extra) => brain.thinkWithMeta(rec, {
    speaker: 'sam', text: 'ranked queue been cooking me all night',
    directed: true, contextId: `text:${extra.channelId}`,
    userId: extra.userId, ...extra
  });
  try {
    const own = await turn({
      guildId: '555555555555555555', channelId: 'c-own',
      userId: 'u-own', state: {}
    });
    assert.equal(own.meta.source, 'free-ai');
    assert.equal(own.meta.aiSource, 'guild');
    assert.deepEqual(auths, [`Bearer ${GROQ_A}`],
      'own-key guild spent its own key, not the global one');

    const noKey = await turn({
      guildId: '666666666666666666', channelId: 'c-none',
      userId: 'u-none', state: {}
    });
    assert.notEqual(noKey.meta.source, 'free-ai');
    assert.equal(noKey.meta.aiRoute, 'no-guild-key-share-off');
    assert.equal(auths.length, 1, 'share off: zero global calls');
    assert.ok(noKey.text.length > 1, 'local fallback, never silence');

    const shared = await turn({
      guildId: '666666666666666666', channelId: 'c-shared',
      userId: 'u-shared', state: { systems: { shareAiKey: true } }
    });
    assert.equal(shared.meta.source, 'free-ai');
    assert.equal(shared.meta.aiSource, 'global');
    assert.equal(auths.at(-1), `Bearer ${GLOBAL_KEY}`);

    const dm = await turn({
      guildId: null, channelId: 'c-dm', userId: 'u-dm', state: null
    });
    assert.equal(dm.meta.source, 'free-ai');
    assert.equal(dm.meta.aiSource, 'global');
    assert.equal(auths.at(-1), `Bearer ${GLOBAL_KEY}`);
  } finally {
    globalThis.fetch = realFetch;
    guildKeys.remove('555555555555555555');
    brain.resetGuildStackCache();
    brain.resetAiChatRateLimits();
  }
});
