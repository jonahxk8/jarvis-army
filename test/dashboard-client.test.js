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
  sandbox.PAGE = 'migration';
  assert.doesNotThrow(() => sandbox.render(),
    'migration renders with no campaign data');
  sandbox.PAGE = 'commands';
  assert.doesNotThrow(() => sandbox.render(),
    'commands renders with embedded catalog');
  assert.ok(Array.isArray(sandbox.COMMAND_CATALOG)
    && sandbox.COMMAND_CATALOG.length > 70, 'catalog embedded');
  assert.equal(typeof sandbox.pageCommands, 'function');
  assert.equal(sandbox.cmdBuildLine(
    sandbox.COMMAND_CATALOG.find((e) => e.id === 'pack'),
    { user: '123456789012345678', rounds: '2' }).line,
  '!pack <@123456789012345678> 2');
  assert.ok(sandbox.cmdIsDangerous('!quiet'));
  assert.ok(!sandbox.cmdIsDangerous('!doctor'));
});

test('live chat: server header cannot block the shell (v3.7.5)', async () => {
  // Screenshot regression: mobile, approved server selected, Live page
  // showed only the huge server-context card. #main is flex on Live, so
  // the context bar stretched full-height beside the shell.
  const guildId = '123456789012345678';
  const { sandbox, byId } = await runClient(sanitizeSettings({
    servers: [{
      id: guildId, name: '/chant', memberCount: 132,
      channels: [{ id: '222222222222222222', name: 'chat', type: 'text' }],
      botsPresent: ['111111111111111111']
    }],
    whitelist: { servers: [{ guildId, status: 'approved' }] }
  }));
  assert.equal(sandbox.innerWidth, 400, 'mobile-width stub');
  sandbox.PAGE = 'live';
  sandbox.SERVER = guildId;
  byId.main.children = [];
  sandbox.render();
  const classes = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.className) classes.push(node.className);
    (node.children || []).forEach(walk);
  };
  byId.main.children.forEach(walk);
  assert.ok(!classes.some((c) => c.includes('server-context')),
    'no server-context bar on Live (server is in the shell sidebar)');
  assert.equal(byId.main.children.length, 1, 'shell is the only child');
  assert.match(byId.main.children[0].className, /dc-shell/);
  for (const cls of ['dc-side', 'dc-chans', 'dc-pane', 'dc-feed',
    'dc-compose', 'dc-drawer-btn']) {
    assert.ok(classes.some((c) => c.split(' ').includes(cls)),
      cls + ' present in Live shell');
  }
  // Layout guards: column flex so any future sibling stacks above the
  // shell instead of squeezing it sideways; bar can never stretch.
  const html = dashboardPageHtml('testnonce');
  assert.match(html, /body\.lv-page #main\{[^}]*flex-direction:column/);
  assert.match(html, /body\.lv-full #main\{[^}]*flex-direction:column/);
  assert.match(html, /\.server-context\{[^}]*flex:none/);
  assert.match(html, /\.dc-shell\{flex:1 1 auto;min-height:0/);
  // Scoped non-Live pages still get the compact context bar.
  sandbox.PAGE = 'users';
  byId.main.children = [];
  sandbox.render();
  assert.ok(byId.main.children
    .some((c) => String(c.className).includes('server-context')),
  'context bar still shows on scoped pages');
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

test('live chat mobile: action bars not on every message', () => {
  // Screenshot regression: @media(hover:none) forced .dc-hover
  // visible on EVERY message, overlapping text on mobile.
  const html = dashboardPageHtml('testnonce');
  assert.ok(!/@media\(hover:none\)\{\.dc-hover\{display:flex/.test(html),
    'touch CSS must not force all action bars visible');
  assert.match(html,
    /@media\(hover:hover\) and \(pointer:fine\)\{\.dc-msg:hover \.dc-hover\{display:flex\}\}/,
    'desktop hover-only actions');
  assert.match(html, /\.dc-msg\.actions-open \.dc-hover\{display:flex\}/,
    'tapped message shows its actions');
  const code = clientScript();
  assert.match(code, /function lvCloseActions\b/, 'close helper defined');
  assert.match(code, /matchMedia\('\(hover: none\)'\)/,
    'tap toggle is touch-only');
  assert.match(code, /feed\.onscroll = function \(\) \{\s*lvCloseActions\(\)/,
    'scroll dismisses actions');
  assert.match(html, /\.dc-compose-hint\{[^}]*text-overflow:ellipsis/,
    'compose hint truncates instead of wrapping');
  assert.match(code, /'dc-compose-hint'/, 'hint uses truncating class');
});

test('commands page: tap-first cards, tabs, sheet chips (v3.8.1)', async () => {
  const guildId = '123456789012345678';
  const { sandbox, byId } = await runClient(sanitizeSettings({
    servers: [{
      id: guildId, name: '/uhh', memberCount: 300,
      channels: [
        { id: '222222222222222222', name: 'chat', type: 'text' },
        { id: '333333333333333333', name: 'vc', type: 'voice' }
      ],
      botsPresent: ['111111111111111111']
    }],
    channels: { '222222222222222222': { interact: true, vibe: 'chaotic' } },
    bots: [{ id: '111111111111111111', label: 'zo', displayName: 'zo',
      online: true, enabled: true }],
    users: [{ id: '444444444444444444', name: 'mina',
      guildIds: [guildId] }],
    groups: [{ name: 'squad', memberIds: [] }],
    whitelist: { servers: [{ guildId, status: 'approved' }] }
  }));
  const walk = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    (node.children || []).forEach((c) => walk(c, out));
    return out;
  };
  const byClass = (root, cls) => walk(root)
    .filter((n) => String(n.className || '').split(' ').includes(cls));
  sandbox.PAGE = 'commands';
  sandbox.SERVER = guildId;
  byId.main.children = [];
  sandbox.render();
  const nodes = walk(byId.main);
  const tabs = byClass(byId.main, 'cmd-tab');
  assert.ok(tabs.length >= 8, 'category tabs incl All: ' + tabs.length);
  assert.equal(byClass(byId.main, 'cmd-card').length,
    sandbox.COMMAND_CATALOG.length, 'one card per catalog command');
  assert.ok(byClass(byId.main, 'cmd-quick-btn').length > 20,
    'quick toggle/run buttons on cards');
  const advanced = byClass(byId.main, 'cmd-advanced');
  assert.equal(advanced.length, 1, 'raw box demoted to one advanced block');
  assert.ok(nodes.indexOf(advanced[0])
    > nodes.indexOf(byClass(byId.main, 'cmd-card')[0]),
  'advanced raw box sits after the cards, not on top');
  // Live quick toggle: interact is on in #chat, tapping Off runs it.
  const interactCard = byClass(byId.main, 'cmd-card')
    .find((c) => String(c.dataset.search).startsWith('!interact'));
  const offBtn = byClass(interactCard, 'cmd-quick-btn')
    .find((b) => b.textContent === 'Off');
  assert.ok(offBtn, 'interact card has Off quick button');
  assert.ok(byClass(interactCard, 'cmd-quick-btn')
    .find((b) => b.textContent === 'On').className.includes('active'),
  'live state: On is active');
  offBtn.onclick();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sandbox.CMD_RESULT.command, '!interact off');
  // Sheet: pack opens with user chips + stepper, no typing needed.
  const pack = sandbox.COMMAND_CATALOG.find((e) => e.id === 'pack');
  sandbox.cmdOpenSheet(pack);
  const sheetNodes = walk(byId.main).concat(walk(sandbox.document.body));
  const chips = sheetNodes.filter((n) =>
    String(n.className || '').split(' ').includes('cmd-chip'));
  const mina = chips.find((c) => walk(c)
    .some((n) => n.textContent === 'mina'));
  assert.ok(mina, 'user picker chip for mina');
  mina.onclick();
  const preview = sheetNodes.find((n) =>
    String(n.className || '').includes('cmd-preview'));
  assert.equal(preview.textContent, '!pack <@444444444444444444> 10',
    'preview builds exact line from taps');
  assert.ok(sheetNodes.some((n) =>
    String(n.className || '').split(' ').includes('cmd-run')),
  'big run button in sheet');
  // Group builder is taps too.
  sandbox.cmdOpenSheet(
    sandbox.COMMAND_CATALOG.find((e) => e.id === 'group'));
  const groupChips = walk(sandbox.document.body).filter((n) =>
    String(n.className || '').split(' ').includes('cmd-chip'));
  assert.ok(groupChips.some((c) => walk(c)
    .some((n) => n.textContent === 'create')), 'group action chips');
  const html = dashboardPageHtml('testnonce');
  for (const cls of ['cmd-tabs', 'cmd-grid', 'cmd-card', 'cmd-chip',
    'cmd-quick-btn', 'cmd-run']) {
    assert.match(html, new RegExp('\\.' + cls + '\\{'), cls + ' styled');
  }
  assert.match(html, /@media\(min-width:640px\)\{\.cmd-grid/,
    'cards go multi-column on wider screens');
});
