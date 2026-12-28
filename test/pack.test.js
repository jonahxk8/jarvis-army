// Pack mode: choreography/roles, score, comeback handling,
// stop/upset guardrails, cooldown, self-volunteer trigger only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPackCooldown, createPackSession, parsePackTrigger, PACK_MAX_ROUNDS
} from '../src/pack.js';
import { seededRng } from '../src/lines.js';

const bots = ['jarvis', 'friday', 'edith', 'karen'];
const target = { id: 'u1', name: 'sam', likes: ['ranked'] };
const session = (opts = {}) => createPackSession({
  target, bots, rounds: 10, rng: seededRng('pack'), ...opts
});

test('trigger: self-volunteer only', () => {
  assert.deepEqual(parsePackTrigger('pack me'), { self: true });
  assert.deepEqual(parsePackTrigger('roast me'), { self: true });
  assert.equal(parsePackTrigger('pack @sam'), null);
  assert.equal(parsePackTrigger('roast him'), null);
});

test('choreography: opener, snipers, hype, verdict, no aura meter', () => {
  const s = session();
  const lines = [];
  let entry;
  while ((entry = s.next())) lines.push(entry);
  assert.equal(lines[0].role, 'opener');
  assert.match(lines[0].text, /sam/);
  assert.ok(lines.some((l) => l.role === 'sniper'));
  assert.ok(lines.some((l) => l.role === 'hype'));
  const last = lines[lines.length - 1];
  assert.equal(last.role, 'closer');
  assert.match(last.text, /all love/);
  assert.equal(s.ended, 'done');
  assert.equal(s.aura, undefined);
  assert.ok(lines.every((l) => !/aura meter/i.test(l.text)), 'no aura meter announcements');
  assert.ok(s.score.pack > 0);
  // No repeated roast lines inside one pack.
  const texts = lines.map((l) => l.text);
  assert.equal(new Set(texts).size, texts.length);
  // Roles are distinct bots where the cast allows.
  assert.notEqual(s.roles.opener, s.roles.hype);
});

test('hard round cap', () => {
  const s = session({ rounds: 999 });
  assert.equal(s.total, PACK_MAX_ROUNDS);
  let n = 0;
  while (s.next()) n++;
  assert.ok(n <= PACK_MAX_ROUNDS + 1, `${n} lines`);
});

test('target fights back: comebacks score, excuses clapped, laughs respected', () => {
  const s = session();
  s.next(); s.next();
  const strong = s.onTargetMessage('ratio, you bots got negative aura and no rizz at all');
  assert.equal(strong.kind, 'comeback-strong');
  assert.ok(s.score.target >= 2);
  const clap = s.next();
  assert.equal(clap.role, 'clapback');
  assert.match(clap.text, /landed|cooked back|got us|fights back/);

  const excuse = s.onTargetMessage('nah wait actually listen');
  assert.equal(excuse.kind, 'excuse');
  assert.equal(s.next().role, 'clapback');

  const laugh = s.onTargetMessage('lmao 💀');
  assert.equal(laugh.kind, 'laugh');
  assert.match(s.next().text, /respect|champ/);
});

test('stop words end instantly with respect; upset drops the bit', () => {
  const s = session();
  s.next();
  const stopped = s.onTargetMessage('stop');
  assert.equal(stopped.ended, true);
  assert.match(stopped.line.text, /all love|respect/);
  assert.equal(s.next(), null);

  const s2 = session();
  s2.next();
  const upset = s2.onTargetMessage('im actually upset, that hurts');
  assert.equal(upset.ended, true);
  assert.equal(upset.kind, 'upset');
  assert.match(upset.line.text, /you (actually )?good|you alright|got you/);
  assert.equal(s2.next(), null);

  const s3 = session();
  assert.equal(s3.onTargetMessage('uncle').ended, true);
});

test('per-target cooldown', () => {
  const cd = createPackCooldown({ cooldownMs: 60_000 });
  assert.equal(cd.canPack('u1', 1000), true);
  cd.mark('u1', 1000);
  assert.equal(cd.canPack('u1', 2000), false);
  assert.equal(cd.canPack('u2', 2000), true);
  assert.equal(cd.canPack('u1', 61_000), true);
});

test('personalization: name + known like used lightly, no sensitive stuff', () => {
  const s = session({ rounds: 16 });
  const texts = [];
  let e;
  while ((e = s.next())) texts.push(e.text);
  assert.ok(texts.some((t) => t.includes('sam')));
  assert.ok(!texts.some((t) => /\b(password|address|ugly|fat|skinny)\b/i.test(t)));
});
