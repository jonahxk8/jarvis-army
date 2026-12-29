// Web dashboard: auth, CSRF, settings round-trip via the fake
// adapter, token-field absence, traversal, login rate limit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDashboard, createMemoryAdapter, sanitizeSettings,
  startDashboard, tokenMatches, validateSettingsPatch
} from '../src/dashboard.js';

const TOKEN = 'test-dashboard-token-123';
const SECRET = 'SECRET-BOT-TOKEN-VALUE-xyz';
let dashboard;
let base;
let adapter;

const initial = () => ({
  global: { presenceEnabled: true, sleepEnabled: true, interactDefault: true },
  automation: { autoMode: false, revival: true, banterScale: 1, activeHours: null },
  systems: { activity: true, voiceLife: true },
  channels: {
    '123456789012345678': { interact: true, vibe: 'normal', speakReplies: false }
  },
  guilds: {
    '987654321098765432': {
      welcome: { enabled: true, channelId: null },
      channelAccess: { mode: 'all', text: [], voice: [] }
    }
  },
  bots: [
    { id: 'b1', label: 'zo', token: SECRET, listener: false, schedule: null, online: true },
    { id: 'b2', label: 'jo', token: SECRET, listener: true, schedule: '18-2' }
  ],
  groups: [{ name: 'squad', leaderId: 'b1', memberIds: ['b1', 'b2'], settings: { vibe: 'chaotic' } }],
  presets: ['chill', 'chaotic'],
  status: { online: 2, total: 2, inVoice: 1, motherToken: SECRET, apiKey: SECRET },
  motherToken: SECRET
});

before(async () => {
  adapter = createMemoryAdapter(initial());
  dashboard = createDashboard({
    token: TOKEN, adapter, port: 0, host: '127.0.0.1',
    logger: { info() {}, warn() {}, error() {} }
  });
  const address = await dashboard.listen();
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => { await dashboard.close(); });

const bearer = { authorization: `Bearer ${TOKEN}` };

test('off unless DASHBOARD_TOKEN set (and long enough)', () => {
  const logger = { info() {}, warn() {}, error() {} };
  assert.equal(startDashboard({ env: {}, adapter, logger }), null);
  assert.equal(
    startDashboard({ env: { DASHBOARD_TOKEN: 'short' }, adapter, logger }), null);
  assert.throws(
    () => createDashboard({ token: 'short', adapter }), /at least 12/);
});

test('tokenMatches is exact', () => {
  assert.equal(tokenMatches(TOKEN, TOKEN), true);
  assert.equal(tokenMatches('wrong', TOKEN), false);
  assert.equal(tokenMatches('', TOKEN), false);
  assert.equal(tokenMatches(null, TOKEN), false);
});

test('auth required: no token and wrong token both 401', async () => {
  assert.equal((await fetch(`${base}/api/settings`)).status, 401);
  const wrong = await fetch(`${base}/api/settings`,
    { headers: { authorization: 'Bearer wrong-token-value' } });
  assert.equal(wrong.status, 401);
  const ok = await fetch(`${base}/api/settings`, { headers: bearer });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.settings.global.sleepEnabled, true);
  assert.ok(body.csrfToken);
  assert.equal(body.settings.categories.length, 14);
});

test('token fields never appear in any response', async () => {
  const res = await fetch(`${base}/api/settings`, { headers: bearer });
  const text = await res.text();
  assert.ok(!text.includes(SECRET), 'secret value leaked');
  assert.ok(!/"token"/i.test(text), 'token key leaked');
  assert.ok(!/motherToken|apiKey/.test(text));
  const home = await (await fetch(`${base}/`)).text();
  assert.ok(!home.includes(SECRET));
  // Sanitizer alone, fed raw store-shaped data:
  const clean = JSON.stringify(sanitizeSettings(initial()));
  assert.ok(!clean.includes(SECRET));
  assert.ok(!/"token"/i.test(clean));
});

test('write requires CSRF, then round-trips via fake adapter', async () => {
  const get = await (await fetch(`${base}/api/settings`, { headers: bearer })).json();
  const patch = {
    global: { sleepEnabled: false, scheduleForceOff: true },
    automation: { autoMode: true, activeHours: { start: 18, end: 2 } },
    channels: { '123456789012345678': { vibe: 'chaotic', speakReplies: true } },
    bots: [{ id: 'b1', listener: true, schedule: '18-2' }]
  };
  const noCsrf = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { ...bearer, 'content-type': 'application/json' },
    body: JSON.stringify({ patch })
  });
  assert.equal(noCsrf.status, 403);

  const write = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: {
      ...bearer, 'content-type': 'application/json',
      'x-csrf-token': get.csrfToken
    },
    body: JSON.stringify({ patch })
  });
  assert.equal(write.status, 200);
  const body = await write.json();
  assert.equal(body.settings.global.sleepEnabled, false);
  assert.equal(body.settings.automation.activeHours.start, 18);
  assert.equal(body.settings.channels['123456789012345678'].vibe, 'chaotic');
  const zo = body.settings.bots.find((b) => b.id === 'b1');
  assert.equal(zo.listener, true);
  assert.equal(zo.schedule, '18:00-02:00');
  // Adapter really stored it (round-trip, not just echo).
  assert.equal(adapter._state().global.sleepEnabled, false);
  assert.equal(adapter._state().bots[0].listener, true);
});

test('invalid patches rejected whole: unknown, read-only, bad values', async () => {
  const get = await (await fetch(`${base}/api/settings`, { headers: bearer })).json();
  const post = (patch) => fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: {
      ...bearer, 'content-type': 'application/json',
      'x-csrf-token': get.csrfToken
    },
    body: JSON.stringify({ patch })
  });
  for (const patch of [
    { global: { motherToken: 'x' } },
    { bots: [{ id: 'b1', token: 'x' }] },
    { presets: ['chill'] },
    { global: { sleepEnabled: 'yes' } },
    { automation: { banterScale: 99 } },
    { bots: [{ id: 'b1', schedule: 'whenever' }] },
    { channels: { 'not-an-id': { interact: true } } },
    { nope: {} }
  ]) {
    const res = await post(patch);
    assert.equal(res.status, 400, JSON.stringify(patch));
  }
  // Pure validator agrees.
  assert.equal(validateSettingsPatch({ global: { sleepEnabled: true } }).ok, true);
  assert.equal(validateSettingsPatch({ status: { online: 9 } }).ok, false);
});

test('cookie login flow: wrong 401, right sets HttpOnly cookie + CSRF', async () => {
  const wrong = await fetch(`${base}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'nope-nope-nope' })
  });
  assert.equal(wrong.status, 401);

  const login = await fetch(`${base}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: TOKEN })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /dash_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const { csrfToken } = await login.json();
  const sessionCookie = cookie.split(';')[0];

  const get = await fetch(`${base}/api/settings`,
    { headers: { cookie: sessionCookie } });
  assert.equal(get.status, 200);

  const writeNoCsrf = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { cookie: sessionCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ patch: { global: { presenceEnabled: false } } })
  });
  assert.equal(writeNoCsrf.status, 403);

  const write = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: {
      cookie: sessionCookie, 'content-type': 'application/json',
      'x-csrf-token': csrfToken
    },
    body: JSON.stringify({ patch: { global: { presenceEnabled: false } } })
  });
  assert.equal(write.status, 200);
  assert.equal(adapter._state().global.presenceEnabled, false);
});

test('security headers, traversal 404, health is minimal', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  const html = await home.text();
  assert.match(html, /jarvis-army/);

  for (const path of ['/../package.json', '/%2e%2e/src/dashboard.js',
    '/src/dashboard.js', '/api', '/login/extra']) {
    const res = await fetch(`${base}${path}`, { headers: bearer });
    assert.equal(res.status, 404, path);
  }
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
});

test('login rate limit kicks in after repeated failures', async () => {
  const limited = createDashboard({
    token: TOKEN, adapter: createMemoryAdapter({}),
    port: 0, host: '127.0.0.1',
    logger: { info() {}, warn() {}, error() {} }
  });
  const address = await limited.listen();
  try {
    const url = `http://127.0.0.1:${address.port}/login`;
    let last = 0;
    for (let i = 0; i < 12; i++) {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'wrong-wrong-wrong' })
      });
      last = res.status;
    }
    assert.equal(last, 429);
  } finally {
    await limited.close();
  }
});
