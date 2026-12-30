// Dashboard feed media: attachment/sticker/embed shaping,
// Tenor/Giphy unfurl detection, the https host-allowlist
// sanitizer (shaping + dashboard), CSP, and the client renderer
// (parse regression + DOM behavior in a stubbed browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  cleanMediaUrl, extractMediaLinks, mediaKindFor, shapeAttachment,
  shapeEmbed, shapeFeedMessage, shapeSticker, MEDIA_HOSTS
} from '../src/takeover.js';
import { filterLiveMessages, shapeLiveMessage } from '../src/live-chat.js';
import {
  createDashboard, createMemoryAdapter, dashboardPageHtml,
  sanitizeLiveFeed, sanitizeSettings, sanitizeTakeoverFeed
} from '../src/dashboard.js';

const CDN = 'https://cdn.discordapp.com';
const msg = (over = {}) => ({
  id: '123456789012345678',
  content: '',
  author: { id: '222222222222222222', username: 'pretz', bot: false },
  ...over
});

test('media hosts: exact allowlist, https only, no credentials', () => {
  assert.deepEqual([...MEDIA_HOSTS], [
    'cdn.discordapp.com', 'media.discordapp.net', 'media.tenor.com',
    'tenor.com', 'i.giphy.com', 'media.giphy.com', 'giphy.com'
  ]);
  for (const host of MEDIA_HOSTS) {
    assert.equal(cleanMediaUrl(`https://${host}/x.gif`),
      `https://${host}/x.gif`, host);
  }
  for (const bad of [
    'http://cdn.discordapp.com/x.png',
    'https://evil.example/x.png',
    'https://cdn.discordapp.com.evil.example/x.png',
    'https://evilcdn.discordapp.com/x.png',
    'https://user:pass@cdn.discordapp.com/x.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    '//cdn.discordapp.com/x.png',
    'https://www.tenor.com/view/x',
    null, 42, ''
  ]) {
    assert.equal(cleanMediaUrl(bad), null, String(bad));
  }
});

test('attachment shaping: kind/size/dimensions/spoiler, proxy fallback', () => {
  const gif = shapeAttachment({
    id: '333333333333333333', name: 'cat.gif',
    contentType: 'image/gif', size: 12_345, width: 480, height: 270,
    url: `${CDN}/attachments/1/2/cat.gif`,
    proxyURL: 'https://media.discordapp.net/attachments/1/2/cat.gif'
  });
  assert.equal(gif.kind, 'image');
  assert.equal(gif.size, 12_345);
  assert.equal(gif.width, 480);
  assert.equal(gif.height, 270);
  assert.equal(gif.proxyUrl,
    'https://media.discordapp.net/attachments/1/2/cat.gif');
  assert.equal(shapeAttachment({
    name: 'clip.mp4', contentType: 'video/mp4', size: 9,
    width: 1280, height: 720, url: `${CDN}/a/clip.mp4`
  }).kind, 'video');
  assert.equal(shapeAttachment({
    name: 'voice.ogg', contentType: 'audio/ogg', url: `${CDN}/a/v.ogg`
  }).kind, 'audio');
  assert.equal(shapeAttachment({
    name: 'notes.zip', contentType: 'application/zip',
    url: `${CDN}/a/n.zip`
  }).kind, 'file');
  // Extension fallback + svg never becomes an inline image.
  assert.equal(mediaKindFor({ name: 'photo.WEBP' }), 'image');
  assert.equal(mediaKindFor({ name: 'x.svg', contentType: 'image/svg+xml' }),
    'file');
  const spoiler = shapeAttachment({
    name: 'SPOILER_secret.png', contentType: 'image/png',
    url: `${CDN}/a/s.png`
  });
  assert.equal(spoiler.spoiler, true);
  // Off-allowlist url drops; proxy on the CDN rescues the row.
  const rescued = shapeAttachment({
    name: 'x.png', contentType: 'image/png',
    url: 'https://evil.example/x.png',
    proxyURL: 'https://media.discordapp.net/a/x.png'
  });
  assert.equal(rescued.url, 'https://media.discordapp.net/a/x.png');
  assert.equal(shapeAttachment({
    name: 'x.png', url: 'https://evil.example/x.png'
  }).url, null);
  // Garbage dimensions/size normalize to null.
  const junk = shapeAttachment({
    name: 'x.png', size: -5, width: 'wide', height: 999_999,
    url: `${CDN}/a/x.png`
  });
  assert.equal(junk.size, null);
  assert.equal(junk.width, null);
  assert.equal(junk.height, null);
});

test('sticker shaping: derived CDN url per format, evil url replaced', () => {
  const gif = shapeSticker(
    { id: '444444444444444444', name: 'wave', format: 4 });
  assert.equal(gif.format, 'gif');
  assert.equal(gif.url, `${CDN}/stickers/444444444444444444.gif`);
  assert.equal(shapeSticker(
    { id: '444444444444444444', name: 'wave', format: 1 }).url,
  `${CDN}/stickers/444444444444444444.png`);
  assert.equal(shapeSticker(
    { id: '444444444444444444', name: 'wave', format: 3 }).format,
  'lottie');
  const evil = shapeSticker({
    id: '444444444444444444', name: 'wave', format: 2,
    url: 'https://evil.example/wave.png'
  });
  assert.equal(evil.url, `${CDN}/stickers/444444444444444444.png`);
  const row = shapeFeedMessage(msg({
    stickers: new Map([['1', {
      id: '444444444444444444', name: 'wave', format: 4
    }]])
  }));
  assert.equal(row.stickers.length, 1);
  assert.equal(row.stickers[0].name, 'wave');
});

test('embed shaping: title/desc/image/thumb/author/footer/fields', () => {
  const embed = shapeEmbed({
    type: 'rich', title: 'Patch notes', description: 'stuff changed',
    url: 'https://tenor.com/view/x', color: 0x5865f2,
    provider: { name: 'jarvis' },
    author: {
      name: 'zo', url: 'https://evil.example/zo',
      iconURL: `${CDN}/avatars/1/2.png`
    },
    footer: { text: 'jarvis-army', iconURL: `${CDN}/avatars/1/3.png` },
    image: { url: 'https://media.discordapp.net/a/i.png', width: 640, height: 360 },
    thumbnail: { url: 'https://i.giphy.com/media/x/giphy.gif' },
    video: { url: 'https://evil.example/v.mp4' },
    fields: [{ name: 'a', value: 'b', inline: true }, { name: '', value: '' }]
  });
  assert.equal(embed.title, 'Patch notes');
  assert.equal(embed.description, 'stuff changed');
  assert.equal(embed.color, '#5865f2');
  assert.equal(embed.author.name, 'zo');
  assert.equal(embed.author.url, null, 'off-allowlist author link drops');
  assert.equal(embed.author.iconUrl, `${CDN}/avatars/1/2.png`);
  assert.equal(embed.footer.text, 'jarvis-army');
  assert.equal(embed.image.width, 640);
  assert.equal(embed.thumbnail.url, 'https://i.giphy.com/media/x/giphy.gif');
  assert.equal(embed.video, null, 'off-allowlist video drops whole');
  assert.deepEqual(embed.fields, [{ name: 'a', value: 'b', inline: true }]);
  assert.equal(shapeEmbed({}), null, 'empty embed drops');
  assert.equal(shapeEmbed({
    title: 'x', image: { url: 'https://evil.example/i.png' }
  }).image, null);
});

test('unfurl detection: tenor/giphy page + direct media links', () => {
  const rows = extractMediaLinks([
    'a https://tenor.com/view/cat-dance-12345',
    'b https://media.tenor.com/abc123/cat.gif',
    'c https://media.tenor.com/abc123/cat.mp4.',
    'd https://giphy.com/gifs/funny-cat-l0HlBO7eyXzSZkJri',
    'e https://i.giphy.com/media/xT9IgDEI1iZyb2wqo8/giphy.gif'
  ].join(' '));
  assert.deepEqual(rows.map((r) => [r.kind, r.source]), [
    ['link', 'tenor'], ['image', 'tenor'], ['video', 'tenor'],
    ['image', 'giphy'], ['image', 'giphy']
  ]);
  assert.equal(extractMediaLinks(
    'https://media.giphy.com/media/xT9IgDEI1iZyb2wqo8/giphy.mp4'
  )[0].kind, 'video');
  assert.equal(rows[3].url,
    'https://i.giphy.com/media/l0HlBO7eyXzSZkJri/giphy.gif',
    'giphy page link derives its direct GIF');
  assert.equal(rows[3].pageUrl,
    'https://giphy.com/gifs/funny-cat-l0HlBO7eyXzSZkJri');
  assert.equal(rows[2].url, 'https://media.tenor.com/abc123/cat.mp4',
    'trailing sentence punctuation trimmed');
  // www page hosts normalize onto the allowlisted host.
  const www = extractMediaLinks(
    'https://www.tenor.com/view/cat-1 https://www.giphy.com/gifs/cat-l0HlBO7eyXzSZkJri');
  assert.equal(www[0].url, 'https://tenor.com/view/cat-1');
  assert.equal(www[1].pageUrl,
    'https://giphy.com/gifs/cat-l0HlBO7eyXzSZkJri');
  // Lookalikes, http, and other hosts never unfurl.
  assert.deepEqual(extractMediaLinks(
    'https://tenor.com.evil.example/view/x https://eviltengor.com/x '
    + 'http://tenor.com/view/x https://youtube.com/watch?v=x '
    + 'https://cdn.discordapp.com/a/x.gif'), []);
  // <url> suppress-embed syntax and spoiler bars: no unfurl /
  // clean url respectively.
  assert.deepEqual(extractMediaLinks(
    '<https://tenor.com/view/cat-1>'), []);
  assert.equal(extractMediaLinks(
    '||https://media.tenor.com/a/x.gif||')[0].url,
    'https://media.tenor.com/a/x.gif');
  // Dedupe + cap.
  const many = extractMediaLinks(
    Array.from({ length: 8 },
      (_, i) => `https://media.tenor.com/${i}/x.gif`).join(' ')
    + ' https://media.tenor.com/0/x.gif');
  assert.equal(many.length, 5);
});

test('feed shaping: gifv embed covers the tenor link, no double render', () => {
  const row = shapeFeedMessage(msg({
    content: 'https://tenor.com/view/cat-dance-12345',
    embeds: [{
      type: 'gifv', url: 'https://tenor.com/view/cat-dance-12345',
      thumbnail: { url: 'https://media.tenor.com/abc/cat.gif' },
      video: {
        url: 'https://media.tenor.com/abc/cat.mp4',
        width: 480, height: 270
      }
    }]
  }));
  assert.deepEqual(row.media, [], 'embed already carries the GIF');
  assert.equal(row.embeds[0].video.url,
    'https://media.tenor.com/abc/cat.mp4');
  // Without the embed the link row survives for the client chip.
  const bare = shapeFeedMessage(msg({
    content: 'https://tenor.com/view/cat-dance-12345'
  }));
  assert.equal(bare.media.length, 1);
  assert.equal(bare.media[0].kind, 'link');
});

test('live shaping carries media; search hits names + embed text', () => {
  const row = shapeLiveMessage(msg({
    channelId: '555555555555555555', guildId: '666666666666666666',
    channel: { id: '555555555555555555', name: 'chat' },
    guild: { id: '666666666666666666', name: 'uhh' },
    attachments: [{ name: 'meme.png', contentType: 'image/png', url: `${CDN}/a/m.png` }],
    stickers: [{ id: '444444444444444444', name: 'wave', format: 1 }],
    embeds: [{ title: 'Release notes', description: 'v9' }]
  }));
  assert.equal(row.attachments[0].kind, 'image');
  assert.equal(row.stickers[0].name, 'wave');
  assert.equal(row.embeds[0].title, 'Release notes');
  assert.equal(filterLiveMessages([row], { search: 'meme' }).length, 1);
  assert.equal(filterLiveMessages([row], { search: 'wave' }).length, 1);
  assert.equal(filterLiveMessages([row], { search: 'release' }).length, 1);
  assert.equal(filterLiveMessages([row], { search: 'nope' }).length, 0);
});

test('dashboard sanitizer: media allowlist enforced on every field', () => {
  const evil = 'https://evil.example/x.png';
  const feed = sanitizeTakeoverFeed({
    botId: 'zo', channelId: '555555555555555555', active: true,
    messages: [{
      id: '123456789012345678', authorName: 'pretz', content: 'hi',
      token: 'SECRET',
      attachments: [
        { name: 'a.gif', contentType: 'image/gif', size: 10,
          width: 100, height: 50, kind: 'image', spoiler: true,
          url: `${CDN}/a/a.gif`, proxyUrl: evil },
        { name: 'b.png', kind: 'image', url: evil },
        { name: 'c.mp4', kind: 'bogus', size: -1, width: 999_999,
          url: 'http://cdn.discordapp.com/a/c.mp4' },
        { name: 'd.png', url: 'javascript:alert(1)' }
      ],
      stickers: [
        { id: '444444444444444444', name: 'wave', format: 'gif',
          url: `${CDN}/stickers/444444444444444444.gif` },
        { name: 'bad', url: evil }
      ],
      embeds: [{
        title: 'T', description: 'D', url: evil, color: '#5865F2',
        author: { name: 'zo', iconUrl: evil },
        footer: { text: 'f', iconUrl: `${CDN}/avatars/1/2.png` },
        image: { url: 'https://media.tenor.com/a/x.gif', width: 10, height: 10 },
        thumbnail: { url: evil },
        video: { url: 'https://media.giphy.com/media/x/giphy.mp4' },
        fields: [{ name: 'n', value: 'v', inline: true }],
        secret: 'SECRET'
      }, { title: '', image: { url: evil } }],
      media: [
        { url: 'https://i.giphy.com/media/x/giphy.gif',
          pageUrl: 'https://giphy.com/gifs/x', kind: 'image',
          source: 'giphy' },
        { url: evil, kind: 'image', source: 'tenor' },
        { url: 'https://tenor.com/view/x', kind: 'weird',
          source: 'tenor' },
        { url: 'https://tenor.com/view/y', kind: 'link',
          source: 'youtube' }
      ]
    }]
  });
  const m = feed.messages[0];
  assert.equal(m.attachments[0].url, `${CDN}/a/a.gif`);
  assert.equal(m.attachments[0].proxyUrl, null);
  assert.equal(m.attachments[0].spoiler, true);
  assert.equal(m.attachments[0].size, 10);
  assert.equal(m.attachments[1].url, null, 'evil attachment host drops');
  assert.equal(m.attachments[2].url, null, 'http drops');
  assert.equal(m.attachments[2].kind, null, 'bogus kind drops');
  assert.equal(m.attachments[2].width, null);
  assert.equal(m.attachments[3].url, null, 'javascript: drops');
  assert.equal(m.stickers[0].url,
    `${CDN}/stickers/444444444444444444.gif`);
  assert.equal(m.stickers[1].url, null);
  assert.equal(m.embeds.length, 1, 'contentless embed drops');
  assert.equal(m.embeds[0].url, null);
  assert.equal(m.embeds[0].color, '#5865f2');
  assert.equal(m.embeds[0].author.iconUrl, null);
  assert.equal(m.embeds[0].image.url, 'https://media.tenor.com/a/x.gif');
  assert.equal(m.embeds[0].thumbnail, null);
  assert.equal(m.embeds[0].video.url,
    'https://media.giphy.com/media/x/giphy.mp4');
  assert.deepEqual(m.media.map((x) => x.kind), ['image', 'link'],
    'evil + unknown-source unfurls drop, bogus kind -> link');
  assert.ok(!JSON.stringify(feed).includes('SECRET'));
  const live = sanitizeLiveFeed({
    messages: [{ ...m, channelId: '555555555555555555' }]
  });
  assert.equal(live.messages[0].embeds[0].title, 'T',
    'live feed shares the media sanitizer');
});

test('CSP: img-src + media-src carry exactly the media hosts', async () => {
  const dashboard = createDashboard({
    token: 'test-dashboard-token-123',
    adapter: createMemoryAdapter({}),
    logger: { info() {}, warn() {}, error() {} }
  });
  const address = await dashboard.listen();
  try {
    const home = await fetch(`http://127.0.0.1:${address.port}/`);
    const csp = home.headers.get('content-security-policy');
    for (const directive of ['img-src', 'media-src']) {
      const part = csp.split(';').map((p) => p.trim())
        .find((p) => p.startsWith(directive));
      assert.ok(part, directive + ' present');
      for (const host of MEDIA_HOSTS) {
        assert.ok(part.includes(`https://${host}`),
          `${directive} allows ${host}`);
      }
      assert.ok(!part.includes('*'), directive + ' has no wildcard');
      assert.ok(!part.includes('data:'), directive + ' has no data:');
    }
  } finally {
    await dashboard.close();
  }
});

// --- client ---------------------------------------------------------

function clientScript() {
  const html = dashboardPageHtml('testnonce');
  const m = html.match(/<script nonce="testnonce">([\s\S]*?)<\/script>/);
  assert.ok(m, 'inline client script present');
  return { html, code: m[1] };
}

test('client parse regression: media code parses, no innerHTML', () => {
  const { html, code } = clientScript();
  assert.doesNotThrow(() => new Function(code),
    'client script must parse (template-escape breakage guard)');
  for (const name of ['safeMediaUrl', 'mediaKindOf', 'mediaEls',
    'attachmentEl', 'stickerEl', 'embedEl', 'unfurlEl',
    'openLightbox', 'closeLightbox', 'lvBuildMsg', 'tkRenderFeed']) {
    assert.match(code, new RegExp(`function ${name}\\b`),
      `${name} defined`);
  }
  assert.ok(!code.includes('innerHTML'),
    'user content never reaches innerHTML');
  for (const cls of ['md-img', 'md-video', 'md-sticker', 'md-embed',
    'media-lightbox', 'md-unfurl-link']) {
    assert.match(html, new RegExp(cls), cls + ' styles present');
  }
});

function makeEl(tag, byId) {
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [], style: {}, dataset: {}, hidden: false,
    className: '', textContent: '', value: '', id: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(c) {
      this.children.push(c);
      if (c && c.id) byId[c.id] = c;
      return c;
    },
    append(...cs) { cs.forEach((c) => this.appendChild(c)); },
    prepend(c) { this.children.unshift(c); },
    remove() {
      this.removed = true;
      if (this.id && byId[this.id] === this) delete byId[this.id];
    },
    replaceChildren(...cs) { this.children = cs; },
    setAttribute(k, v) { this[k] = v; },
    getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: () => makeEl('div', byId), querySelectorAll: () => [],
    closest: () => null, focus() {}, click() {}, scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 20 })
  };
  return node;
}

async function runClient() {
  const byId = {};
  const body = makeEl('body', byId);
  const sandbox = {
    document: {
      getElementById: (id) => byId[id] || (byId[id] = makeEl('div', byId)),
      createElement: (tag) => makeEl(tag, byId),
      createElementNS: (ns, tag) => makeEl(tag, byId),
      createTextNode: (t) => ({ textContent: t }),
      querySelector: () => makeEl('div', byId), querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
      body, documentElement: makeEl('html', byId), title: ''
    },
    console, setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval() {},
    location: { href: 'http://localhost/', reload() {}, hash: '' },
    history: { replaceState() {}, pushState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({
      status: 200,
      json: async () => ({ settings: sanitizeSettings({}), csrfToken: 'x' }),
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
  vm.runInContext(clientScript().code, sandbox, { filename: 'client.js' });
  await new Promise((r) => setTimeout(r, 30));
  return { sandbox, byId, body };
}

const walk = (node, out = []) => {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const c of node.children || []) walk(c, out);
  return out;
};

test('client mediaEls: img/gif lazy, video controls, sticker, embed, unfurl', async () => {
  const { sandbox, body } = await runClient();
  assert.equal(sandbox.safeMediaUrl(`${CDN}/a/x.png`), true);
  assert.equal(sandbox.safeMediaUrl('https://media.tenor.com/a/x.gif'), true);
  assert.equal(sandbox.safeMediaUrl('https://cdn.discordapp.com.evil.example/x.png'), false);
  assert.equal(sandbox.safeMediaUrl('https://evil.example/x.png'), false);
  assert.equal(sandbox.safeMediaUrl('javascript:alert(1)'), false);

  const nodes = sandbox.mediaEls({
    attachments: [
      { name: 'cat.gif', kind: 'image', contentType: 'image/gif',
        url: `${CDN}/a/cat.gif`, width: 480, height: 270 },
      { name: 'clip.mp4', kind: 'video', contentType: 'video/mp4',
        size: 2048, url: `${CDN}/a/clip.mp4` },
      { name: 'evil.png', kind: 'image', url: 'https://evil.example/x.png' },
      { name: 'notes.zip', kind: 'file', size: 100, url: `${CDN}/a/n.zip` }
    ],
    stickers: [{ name: 'wave', format: 'gif', url: `${CDN}/stickers/1.gif` }],
    embeds: [{
      title: '<script>alert(1)</script>', description: 'desc',
      url: 'https://tenor.com/view/x', color: '#5865f2',
      author: { name: 'zo', iconUrl: `${CDN}/avatars/1/2.png` },
      footer: { text: 'foot', iconUrl: null },
      image: { url: 'https://media.discordapp.net/a/i.png' },
      thumbnail: { url: 'https://i.giphy.com/media/x/giphy.gif' },
      fields: [{ name: 'f', value: 'v' }]
    }],
    media: [
      { url: 'https://media.tenor.com/a/x.mp4', kind: 'video', source: 'tenor' },
      { url: 'https://tenor.com/view/cat-1', kind: 'link', source: 'tenor' }
    ]
  });
  const all = nodes.flatMap((n) => walk(n));
  const imgs = all.filter((n) => n.tagName === 'IMG');
  const gif = imgs.find((n) => n.src === `${CDN}/a/cat.gif`);
  assert.ok(gif, 'gif attachment renders as img');
  assert.equal(gif.loading, 'lazy');
  assert.equal(gif.width, 480);
  assert.ok(!imgs.some((n) => String(n.src).includes('evil.example')),
    'off-allowlist image never reaches an img src');
  const videos = all.filter((n) => n.tagName === 'VIDEO');
  const clip = videos.find((n) => n.src === `${CDN}/a/clip.mp4`);
  assert.equal(clip.controls, true, 'attachment video has controls');
  assert.equal(clip.preload, 'metadata');
  assert.ok(!clip.autoplay, 'attachment video does not autoplay');
  const tenor = videos.find((n) => n.src === 'https://media.tenor.com/a/x.mp4');
  assert.equal(tenor.autoplay, true, 'tenor mp4 loops like a GIF');
  assert.equal(tenor.muted, true);
  assert.equal(tenor.loop, true);
  assert.equal(tenor.controls, true);
  assert.ok(imgs.some((n) => n.className.includes('md-sticker')),
    'sticker renders');
  const embed = all.find((n) => n.className === 'md-embed');
  assert.ok(embed, 'embed card renders');
  assert.equal(embed.style.borderLeftColor, '#5865f2');
  const embedText = walk(embed).map((n) => n.textContent).join(' ');
  assert.ok(embedText.includes('<script>alert(1)</script>'),
    'embed title stays inert text');
  assert.ok(embedText.includes('desc') && embedText.includes('foot'));
  assert.ok(walk(embed).some((n) => n.className.includes('md-embed-img')));
  assert.ok(walk(embed).some((n) => n.className.includes('md-embed-thumb')));
  const chip = all.find((n) => n.className === 'md-unfurl-link');
  assert.equal(chip.href, 'https://tenor.com/view/cat-1');

  // Click image -> lightbox with enlarged img + original link.
  gif.onclick();
  const lightbox = body.children.find((n) => n.id === 'media-lightbox');
  assert.ok(lightbox, 'lightbox opens');
  assert.ok(walk(lightbox).some(
    (n) => n.tagName === 'IMG' && n.src === `${CDN}/a/cat.gif`));
  sandbox.closeLightbox();
  assert.equal(lightbox.removed, true, 'lightbox closes');

  // Spoiler: first click reveals, second opens the lightbox.
  const [spoiler] = sandbox.mediaEls({
    attachments: [{ name: 'SPOILER_x.png', kind: 'image', spoiler: true,
      url: `${CDN}/a/x.png` }]
  });
  assert.ok(spoiler.className.includes('spoiler'));
  spoiler.onclick();
  assert.ok(!spoiler.className.includes('spoiler'), 'revealed');
  assert.ok(!body.children.some(
    (n) => n.id === 'media-lightbox' && !n.removed));
});

test('client lvMsgSig: embed/sticker/media changes re-render the row', async () => {
  const { sandbox } = await runClient();
  const base = { content: 'hi', authorName: 'pretz', attachments: [] };
  const sig = sandbox.lvMsgSig(base, true);
  assert.notEqual(sandbox.lvMsgSig(
    { ...base, embeds: [{ title: 'T' }] }, true), sig);
  assert.notEqual(sandbox.lvMsgSig(
    { ...base, stickers: [{ name: 'wave', url: `${CDN}/stickers/1.png` }] },
    true), sig);
  assert.notEqual(sandbox.lvMsgSig(
    { ...base, media: [{ url: 'https://tenor.com/view/x' }] }, true), sig);
});
