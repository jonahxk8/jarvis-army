// Public Terms/Privacy pages (Discord verification): served
// unauthenticated by the dashboard server when a token is set,
// and by the health server when it is not. Content accuracy
// anchors + docs/ sync so the pages can't silently drift.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createDashboard, createMemoryAdapter } from '../src/dashboard.js';
import {
  LEGAL_CONTACT_URL, legalKindForPath, legalMarkdown, renderLegalPage
} from '../src/legal.js';

let dashboard;
let base;

before(async () => {
  dashboard = createDashboard({
    token: 'test-dashboard-token-123',
    adapter: createMemoryAdapter({}),
    port: 0,
    host: '127.0.0.1',
    logger: { info() {}, warn() {}, error() {} }
  });
  const address = await dashboard.listen();
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => { await dashboard.close(); });

test('legalKindForPath is exact-match only', () => {
  assert.equal(legalKindForPath('/terms'), 'terms');
  assert.equal(legalKindForPath('/privacy'), 'privacy');
  assert.equal(legalKindForPath('/terms/'), null);
  assert.equal(legalKindForPath('/Terms'), null);
  assert.equal(legalKindForPath('/api/settings'), null);
  assert.equal(legalKindForPath('/'), null);
});

test('GET /terms is public (no auth) with real content', async () => {
  const res = await fetch(`${base}/terms`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /Terms of Service/);
  assert.match(html, /JARVIS Army/);
  assert.match(html, /whitelist/i);
  assert.match(html, /Acceptable use/);
  assert.ok(html.includes(LEGAL_CONTACT_URL), 'owner contact link');
  assert.ok(html.includes('763299524789141525'), 'owner id');
  assert.ok(html.includes('href="/privacy"'), 'cross-link to privacy');
  assert.doesNotMatch(html, /dashboard/i, 'no operator-tooling leak');
  assert.doesNotMatch(html, /<script/i, 'no scripts on public page');
});

test('GET /privacy is public (no auth) with real content', async () => {
  const res = await fetch(`${base}/privacy`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /Privacy Policy/);
  assert.match(html, /Message content/);
  assert.match(html, /encrypted at rest/);
  assert.match(html, /Groq/);
  assert.match(html, /Gemini/);
  assert.match(html, /do not sell/i);
  assert.match(html, /jarvis forget me/);
  assert.match(html, /180 days/);
  assert.ok(html.includes(LEGAL_CONTACT_URL), 'owner contact link');
  assert.ok(html.includes('href="/terms"'), 'cross-link to terms');
  assert.doesNotMatch(html, /dashboard/i, 'no operator-tooling leak');
  assert.doesNotMatch(html, /<script/i, 'no scripts on public page');
});

test('legal routes reject non-GET and variants still 404', async () => {
  assert.equal((await fetch(`${base}/terms`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/privacy`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/terms/`)).status, 404);
  // Auth surface unchanged: settings still require the token.
  assert.equal((await fetch(`${base}/api/settings`)).status, 401);
});

test('docs/TERMS.md + docs/PRIVACY.md match the served content', () => {
  const terms = fs.readFileSync(new URL('../docs/TERMS.md', import.meta.url), 'utf8');
  const privacy = fs.readFileSync(new URL('../docs/PRIVACY.md', import.meta.url), 'utf8');
  assert.equal(terms, legalMarkdown('terms'));
  assert.equal(privacy, legalMarkdown('privacy'));
  // HTML and Markdown carry the same section headings.
  for (const kind of ['terms', 'privacy']) {
    const html = renderLegalPage(kind, 'test-nonce');
    for (const line of legalMarkdown(kind).split('\n')) {
      if (line.startsWith('## ')) {
        assert.ok(html.includes(line.slice(3)), `${kind}: ${line}`);
      }
    }
  }
});

test('health server serves /terms + /privacy with no dashboard token', async () => {
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port: free } = srv.address();
      srv.close(() => resolve(free));
    });
  });
  const child = spawn(process.execPath, [
    '--input-type=module', '-e',
    "import('./src/core.js').then((m) => m.startHealth())"
  ], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      ...process.env,
      MOTHER_TOKEN: 'test-mother-token',
      PORT: String(port),
      DATA_DIR: '/tmp/jarvis-legal-test-data'
    },
    stdio: 'ignore'
  });
  try {
    let terms;
    for (let i = 0; i < 50 && !terms; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/terms`);
        if (res.status === 200) terms = await res.text();
      } catch { /* not up yet */ }
      if (!terms) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(terms, 'health server answered /terms');
    assert.match(terms, /Terms of Service/);
    const privacy = await fetch(`http://127.0.0.1:${port}/privacy`);
    assert.equal(privacy.status, 200);
    assert.match(await privacy.text(), /Privacy Policy/);
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
  } finally {
    child.kill('SIGKILL');
  }
});
