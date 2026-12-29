// Regression: v3.6.1 shipped a literal newline inside a client
// string (join('\n') in the CLIENT_JS template literal), which made
// the whole inline script a SyntaxError and the dashboard a black
// screen. The client script must parse and its init path must run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { dashboardPageHtml, sanitizeSettings } from '../src/dashboard.js';

function clientScript() {
  const html = dashboardPageHtml('testnonce');
  const m = html.match(/<script nonce="testnonce">([\s\S]*?)<\/script>/);
  assert.ok(m, 'inline client script present');
  return m[1];
}

test('dashboard client script parses (no template-escape breakage)', () => {
  const code = clientScript();
  assert.doesNotThrow(() => new Function(code));
  // Init-path references the render dispatch relies on.
  for (const name of ['pageTakeover', 'tkStopPoll', 'pageLive',
    'lvStopPoll', 'lvLoad', 'lvSetFull', 'lvSend', 'lvEnsureTakeover',
    'lvBuildMsg', 'lvRenderFeed', 'load', 'render',
    'showLogin', 'showApp']) {
    assert.match(code, new RegExp(`function ${name}\\b`), `${name} defined`);
  }
  assert.match(code, /takeover: pageTakeover/, 'takeover in page dispatch');
  assert.match(code, /live: pageLive/, 'live chat in page dispatch');
});

function makeEl() {
  return {
    children: [], style: {}, dataset: {}, hidden: false,
    textContent: '', innerHTML: '', value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    prepend(c) { this.children.unshift(c); },
    remove() {}, replaceChildren(...cs) { this.children = cs; },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: () => makeEl(), querySelectorAll: () => [],
    closest: () => null, focus() {}, click() {}, scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 20 })
  };
}

async function runClient(settings) {
  const byId = {};
  const sandbox = {
    document: {
      getElementById: (id) => byId[id] || (byId[id] = makeEl()),
      createElement: () => makeEl(),
      createElementNS: () => makeEl(),
      createTextNode: (t) => ({ textContent: t }),
      querySelector: () => makeEl(), querySelectorAll: () => [],
      addEventListener() {}, body: makeEl(), documentElement: makeEl(),
      title: ''
    },
    console, setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval() {},
    location: { href: 'http://localhost/', reload() {}, hash: '' },
    history: { replaceState() {}, pushState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({
      status: settings ? 200 : 401,
      json: async () => settings
        ? { settings, csrfToken: 'x' } : { error: 'unauthorized' },
      text: async () => '{}'
    }),
    requestAnimationFrame: (fn) => fn(),
    getComputedStyle: () => ({}),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    confirm: () => true, alert() {}, scrollTo() {}, scrollY: 0,
    innerWidth: 400, innerHeight: 800,
    matchMedia: () => ({ matches: false, addEventListener() {} })
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(clientScript(), sandbox, { filename: 'client.js' });
  await new Promise((r) => setTimeout(r, 30));
  return { sandbox, byId };
}

test('dashboard client init: unauthenticated shows login', async () => {
  const { byId } = await runClient(null);
  assert.equal(byId.login.hidden, false);
  assert.equal(byId.app.hidden, true);
});

test('dashboard client init: empty settings render app + takeover', async () => {
  const { sandbox, byId } = await runClient(sanitizeSettings({}));
  assert.equal(byId.app.hidden, false);
  assert.equal(byId.login.hidden, true);
  sandbox.PAGE = 'takeover';
  assert.doesNotThrow(() => sandbox.render(),
    'takeover renders with no takeover data');
  sandbox.PAGE = 'live';
  assert.doesNotThrow(() => sandbox.render(),
    'live chat renders with no live data');
});

test('live chat: discord shell + grouping/image helpers', async () => {
  const html = dashboardPageHtml('testnonce');
  for (const cls of ['dc-shell', 'dc-side', 'dc-pane', 'dc-members',
    'dc-compose', 'dc-divider', 'lv-full', 'drawer-open']) {
    assert.match(html, new RegExp(cls), cls + ' styles present');
  }
  const { sandbox } = await runClient(sanitizeSettings({}));
  const t = Date.parse('2026-12-29T20:00:00Z');
  const msg = (id, at, over = {}) => ({
    id, authorId: '111', authorName: 'pretz', channelId: '222',
    at: new Date(at).toISOString(), ...over
  });
  const msgs = [msg('1', t), msg('2', t + 60_000),
    msg('3', t + 10 * 60_000), msg('4', t + 11 * 60_000,
      { authorId: '333' }), msg('5', t + 12 * 60_000,
      { replyToId: '1' })];
  assert.deepEqual(msgs.map((_, i) => sandbox.lvGroupStart(msgs, i)),
    [true, false, true, true, true]);
  assert.equal(sandbox.lvIsImage(
    { url: 'https://cdn.discordapp.com/x.png', name: 'x.png' }), true);
  assert.equal(sandbox.lvIsImage(
    { url: 'https://cdn.discordapp.com/x', name: 'x',
      contentType: 'image/gif' }), true);
  assert.equal(sandbox.lvIsImage(
    { url: 'https://cdn.discordapp.com/x.zip', name: 'x.zip' }), false);
});
