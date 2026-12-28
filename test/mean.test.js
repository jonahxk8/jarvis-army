// Meanness scaling: vibe tiers for roast/insult/banter, pack
// escalation to brutal, roast battle vibe. Hard lines: no slurs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { meanCategory, replyLine, seededRng, banterExchange } from '../src/lines.js';
import { createPackSession, PACK_MEAN, PACK_BRUTAL } from '../src/pack.js';
import { roastBattle } from '../src/games.js';

const SLUR_RE = /\b(nigger|nigga|faggot|retard|tranny|kike|spic|chink)\b/i;

test('meanCategory: chill light, normal mean, chaotic brutal', () => {
  const hi = () => 0.99; // rng high = stay at lower tier branch checks below
  const lo = () => 0;    // rng low = take the meaner branch
  assert.equal(meanCategory('roast', 'chill', lo), 'roast');
  assert.equal(meanCategory('insultReply', 'chill', lo), 'insultReply');
  assert.equal(meanCategory('roast', 'normal', lo), 'roastMean');
  assert.equal(meanCategory('insultReply', 'normal', lo), 'insultMean');
  assert.equal(meanCategory('banterReply', 'normal', lo), 'banterMean');
  assert.equal(meanCategory('roast', 'chaotic', lo), 'roastBrutal');
  assert.equal(meanCategory('insultReply', 'chaotic', lo), 'insultBrutal');
  // Non-roast categories never get meaner.
  assert.equal(meanCategory('reactSad', 'chaotic', lo), 'reactSad');
  assert.equal(meanCategory('greeting', 'chaotic', lo), 'greeting');
  void hi;
});

test('insult replies get meaner with vibe, never slurs', () => {
  for (const vibe of ['chill', 'normal', 'chaotic']) {
    for (let i = 0; i < 30; i++) {
      const line = replyLine('jarvis', 'shut up you stupid trash bot', {
        rng: seededRng(`insult-${vibe}-${i}`), vibe
      });
      assert.ok(!SLUR_RE.test(line), line);
      assert.ok(!/hurt my feelings/i.test(line), line);
    }
  }
});

test('pack escalates: final rounds draw brutal bank, no aura meter', () => {
  const s = createPackSession({
    target: { id: 'u1', name: 'sam', likes: ['ranked'] },
    bots: ['jarvis', 'friday', 'edith', 'karen'],
    rounds: 16, rng: seededRng('mean-pack'), vibe: 'chill'
  });
  const lines = [];
  let e;
  while ((e = s.next())) lines.push(e);
  assert.ok(lines.every((l) => !/aura meter/i.test(l.text)));
  const brutalTexts = new Set(PACK_BRUTAL.map((t) => t.replaceAll('{name}', 'sam')));
  const late = lines.slice(-6);
  assert.ok(late.some((l) => brutalTexts.has(l.text)),
    `expected a brutal line late: ${late.map((l) => l.text).join(' | ')}`);
  assert.ok(PACK_MEAN.length >= 20 && PACK_BRUTAL.length >= 20);
  for (const t of [...PACK_MEAN, ...PACK_BRUTAL]) assert.ok(!SLUR_RE.test(t), t);
});

test('roast battle + banter respect vibe tiers', () => {
  const chill = roastBattle(['jarvis', 'friday'], { rng: seededRng('rb1'), vibe: 'chill' });
  assert.match(chill[0].text, /light roasts/);
  const chaotic = roastBattle(['jarvis', 'friday'], { rng: seededRng('rb2'), vibe: 'chaotic' });
  assert.match(chaotic[0].text, /no mercy/);
  for (const l of [...chill, ...chaotic]) assert.ok(!SLUR_RE.test(l.text), l.text);
  const ex = banterExchange(['jarvis', 'friday'], { turns: 6, rng: seededRng('bx'), vibe: 'chaotic' });
  assert.ok(ex.length >= 4);
  for (const l of ex) assert.ok(!SLUR_RE.test(l.text), l.text);
});
