// Personalities + anti-corny pass: seeded distinctness, overrides,
// drift/evolution, trait setting, reroll, typing styles, profanity
// gating, and a hard corny blocklist over the actual line banks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHETYPES, ARCHETYPE_IDS, describePersonality, normalizeDrift,
  normalizePersonality, personalityFor, personalityPrompt,
  rerollPersonality, setPersonalityTrait, styleLine
} from '../src/personality.js';
import {
  LINE_BANKS, LINE_OPENERS, LINE_TAILS, LINE_TOPIC_CORES,
  generateLine, profileFor, replyLine, seededRng
} from '../src/lines.js';

const bot = (label, personality) => ({ id: `${label}-id`, label, personality });
const withArchetype = (archetype, extra = {}) =>
  bot(archetype, { archetype, ...extra });

test('at least 10 distinct archetypes with full trait sets', () => {
  assert.ok(ARCHETYPES.length >= 10);
  for (const id of ['chill', 'hyper', 'dry', 'mean-girl', 'gym-bro',
    'anime-nerd', 'quiet-observer', 'instigator', 'wholesome-real',
    'degenerate-gamer']) {
    assert.ok(ARCHETYPE_IDS.includes(id), id);
  }
  for (const a of ARCHETYPES) {
    for (const trait of ['slang', 'profanity', 'mean', 'energy', 'emoji', 'opinion']) {
      assert.ok(a[trait] >= 0 && a[trait] <= 1, `${a.id}.${trait}`);
    }
    assert.ok(a.typing && a.length && a.humor && a.role, a.id);
    assert.ok(a.catchphrases.length >= 2, a.id);
    assert.ok(a.niches.length >= 1 && a.topics.length >= 2, a.id);
    assert.ok('address' in a, a.id);
  }
  // No two archetypes are the same bot with a new name.
  const signatures = new Set(ARCHETYPES.map((a) =>
    [a.slang, a.mean, a.energy, a.typing, a.role].join(':')));
  assert.equal(signatures.size, ARCHETYPES.length);
});

test('seeded bots instantly differ and stay stable', () => {
  const names = ['jarvis', 'friday', 'edith', 'karen', 'ultron',
    'vision', 'pepper', 'happy', 'rhodey', 'fury'];
  const profiles = names.map((n) => personalityFor(bot(n)));
  const archetypes = new Set(profiles.map((p) => p.archetype));
  assert.ok(archetypes.size >= 5, `only ${archetypes.size} archetypes: ${[...archetypes]}`);
  const signatures = new Set(profiles.map((p) =>
    [p.archetype, p.slang, p.mean, p.energy, p.typing].join(':')));
  assert.ok(signatures.size >= 8, 'profiles differ beyond archetype');
  // Stability: same bot, same profile, every call (restart-safe).
  assert.deepEqual(personalityFor(bot('jarvis')), personalityFor(bot('jarvis')));
  assert.deepEqual(profileFor(bot('jarvis')), personalityFor(bot('jarvis')));
  // String bots work too.
  assert.equal(personalityFor('jarvis').label, 'jarvis');
});

test('stored overrides merge over the seeded archetype', () => {
  const seeded = personalityFor(bot('jarvis'));
  const tweaked = personalityFor(bot('jarvis', { mean: 0.9, typing: 'terse' }));
  assert.equal(tweaked.archetype, seeded.archetype);
  assert.equal(tweaked.mean, 0.9);
  assert.equal(tweaked.typing, 'terse');
  const swapped = personalityFor(bot('jarvis', { archetype: 'dry' }));
  assert.equal(swapped.archetype, 'dry');
  assert.equal(swapped.archetypeLabel, 'dry');
  assert.equal(swapped.emoji, 0);
  // Percent scale + aliases normalize.
  const pct = personalityFor(bot('jarvis', { slangDensity: 80, banterRole: 'hype' }));
  assert.equal(pct.slang, 0.8);
  assert.equal(pct.role, 'hype');
  // Garbage is dropped, never thrown on.
  assert.deepEqual(normalizePersonality({ mean: 'banana', nope: 1, typing: 'wild' }), {});
  assert.deepEqual(normalizePersonality(null), {});
  assert.deepEqual(normalizePersonality('dry'), {});
});

test('drift: clamped to +/-0.25, applied on top, identity stays', () => {
  assert.deepEqual(normalizeDrift({ mean: 0.9, slang: -0.9, bogus: 1 }),
    { mean: 0.25, slang: -0.25 });
  const base = personalityFor(withArchetype('dry'));
  const drifted = personalityFor(withArchetype('dry', { drift: { mean: 0.12 } }));
  assert.equal(drifted.archetype, 'dry');
  assert.ok(Math.abs(drifted.mean - (base.mean + 0.12)) < 0.001);
  assert.equal(drifted.base.mean, base.mean);
  // Even max drift cannot turn dry into hyper.
  const maxed = personalityFor(withArchetype('dry',
    { drift: { mean: 1, energy: 1, slang: 1, emoji: 1 } }));
  assert.ok(maxed.energy <= base.energy + 0.25);
  assert.ok(maxed.slang <= base.slang + 0.25);
  // Traits clamp at 0..1 after drift.
  const capped = personalityFor(withArchetype('mean-girl', { drift: { mean: 0.25 } }));
  assert.ok(capped.mean <= 1);
  const floored = personalityFor(withArchetype('wholesome-real', { drift: { mean: -0.25 } }));
  assert.ok(floored.mean >= 0);
});

test('describePersonality shows drift vs base when non-trivial', () => {
  const plain = describePersonality(personalityFor(withArchetype('dry')));
  assert.match(plain, /dry/);
  assert.doesNotMatch(plain, /drifted/);
  const drifted = describePersonality(
    personalityFor(withArchetype('dry', { drift: { mean: 0.12, slang: -0.1 } })));
  assert.match(drifted, /meaner than base \+0\.12/);
  assert.match(drifted, /drifted/);
  // Tiny drift is not worth mentioning.
  const tiny = describePersonality(
    personalityFor(withArchetype('dry', { drift: { mean: 0.01 } })));
  assert.doesNotMatch(tiny, /drifted/);
  // Accepts a bot record directly.
  assert.match(describePersonality(withArchetype('hyper')), /hyper/);
});

test('setPersonalityTrait validates and preserves drift', () => {
  const b = bot('jarvis', { archetype: 'chill', drift: { mean: 0.1 } });
  const ok = setPersonalityTrait(b, 'mean', 80);
  assert.equal(ok.ok, true);
  assert.equal(ok.error, null);
  assert.equal(ok.personality.mean, 0.8);
  assert.deepEqual(ok.personality.drift, { mean: 0.1 });
  assert.equal(setPersonalityTrait(b, 'slang', 0.5).personality.slang, 0.5);
  assert.equal(setPersonalityTrait(b, 'typing', 'caps').personality.typing, 'caps-when-hyped');
  assert.equal(setPersonalityTrait(b, 'role', 'instigator').personality.role, 'instigator');
  assert.equal(setPersonalityTrait(b, 'length', 'long').personality.length, 'long');
  assert.equal(setPersonalityTrait(b, 'humor', 'deadpan').personality.humor, 'deadpan');
  // Archetype change drops old trait overrides, keeps drift.
  const swapped = setPersonalityTrait(
    bot('jarvis', { archetype: 'chill', mean: 0.9, drift: { slang: 0.05 } }),
    'archetype', 'dry');
  assert.deepEqual(swapped.personality, { archetype: 'dry', drift: { slang: 0.05 } });
  // Validation errors.
  for (const [trait, value] of [['mean', 101], ['mean', -1], ['mean', 'x'],
    ['typing', 'wild'], ['role', 'boss'], ['archetype', 'wizard'],
    ['nonsense', 1], ['drift', { mean: 1 }]]) {
    const res = setPersonalityTrait(b, trait, value);
    assert.equal(res.ok, false, `${trait}=${value}`);
    assert.ok(res.error, 'error message present');
  }
  // Original record untouched.
  assert.deepEqual(b.personality, { archetype: 'chill', drift: { mean: 0.1 } });
});

test('reroll changes archetype and clears drift', () => {
  const b = bot('jarvis', { archetype: 'dry', mean: 0.9, drift: { mean: 0.2 } });
  for (const seed of ['a', 'b', 'c', 42]) {
    const next = rerollPersonality(b, seed);
    assert.notEqual(next.archetype, 'dry');
    assert.ok(ARCHETYPE_IDS.includes(next.archetype));
    assert.equal(next.drift, undefined);
    const profile = personalityFor({ ...b, personality: next });
    assert.equal(profile.archetype, next.archetype);
    assert.deepEqual(profile.drift, {});
  }
  // Deterministic with a seed.
  assert.deepEqual(rerollPersonality(b, 'same'), rerollPersonality(b, 'same'));
});

test('styleLine typing transforms', () => {
  const dry = personalityFor(withArchetype('dry'));
  const chill = personalityFor(withArchetype('chill'));
  const proper = personalityFor(withArchetype('wholesome-real'));
  const hyper = personalityFor(withArchetype('hyper'));
  const nerd = personalityFor(withArchetype('anime-nerd'));
  const rng = () => 0.99; // no random extras unless forced

  // lowercase, no final period, names keep their capital.
  assert.equal(styleLine('Honestly Sam that was bad.', chill, { rng }),
    'honestly Sam that was bad');
  // proper-ish: capital + period.
  assert.equal(styleLine('you eaten yet', proper, { rng }), 'You eaten yet.');
  // terse: long lines cut at a word boundary, no dangling filler.
  const cut = styleLine(
    'honestly that take was terrible and nobody asked for it at all today',
    dry, { rng });
  assert.ok(cut.split(' ').length <= 10, cut);
  assert.doesNotMatch(cut, /\b(and|the|at|all)$/);
  // caps-when-hyped shouts in hype categories, not in support.
  const hyped = styleLine('that was actually clean', hyper,
    { rng: () => 0.1, category: 'hype' });
  assert.match(hyped, /[A-Z]{3,}/);
  const sad = styleLine('damn you good', hyper,
    { rng: () => 0.1, category: 'reactSad' });
  assert.doesNotMatch(sad, /[A-Z]{3,}/);
  // rambler adds filler sometimes.
  const rambled = styleLine('that arc was good', nerd,
    { rng: () => 0.05, category: 'statement', catchphrase: false });
  assert.ok(rambled.length > 'that arc was good'.length, rambled);
  // no-emoji bots strip emoji; catchphrases never land on sad lines.
  assert.doesNotMatch(styleLine('thats funny 💀', dry, { rng: () => 0 }), /💀/);
  for (let i = 0; i < 20; i++) {
    const line = styleLine('damn you good', hyper,
      { rng: seededRng(i), category: 'reactSad' });
    assert.doesNotMatch(line, /clip it|WAIT/);
  }
});

test('styleLine never mangles mentions, urls, code, numbers, names', () => {
  const chill = personalityFor(withArchetype('chill'));
  const out = styleLine(
    'Yo <@123456> check https://Example.com/Path and <#789> Sam paid 42 for `CodeHere`.',
    chill, { rng: () => 0.99 });
  assert.ok(out.includes('<@123456>'), out);
  assert.ok(out.includes('https://Example.com/Path'), out);
  assert.ok(out.includes('<#789>'), out);
  assert.ok(out.includes('Sam'), out);
  assert.ok(out.includes('42'), out);
  assert.ok(out.includes('`CodeHere`'), out);
});

test('profanity gating: low-profanity bots never swear', () => {
  const wholesome = withArchetype('wholesome-real');
  const quiet = withArchetype('quiet-observer');
  const profane = /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*)\b/i;
  for (const b of [wholesome, quiet]) {
    for (const category of ['roastBrutal', 'insultBrutal', 'banterBrutal', 'roast', 'statement']) {
      for (let i = 0; i < 25; i++) {
        const line = generateLine(b, {
          category, rng: seededRng(`${category}-${i}`), name: 'sam'
        });
        assert.doesNotMatch(line, profane, `${b.label} ${category}: ${line}`);
      }
    }
    for (let i = 0; i < 25; i++) {
      const line = replyLine(b, 'shut up you stupid trash bot',
        { rng: seededRng(i), vibe: 'chaotic' });
      assert.doesNotMatch(line, profane, line);
    }
  }
  // styleLine strips profanity handed to a low-profanity bot.
  const styled = styleLine('that was fucking terrible shit',
    personalityFor(wholesome), { rng: () => 0.99 });
  assert.doesNotMatch(styled, profane);
  // And a degenerate gamer in chaotic vibe does swear sometimes.
  const degen = withArchetype('degenerate-gamer');
  let swore = 0;
  for (let i = 0; i < 40; i++) {
    if (profane.test(replyLine(degen, 'shut up you stupid trash bot',
      { rng: seededRng(i), vibe: 'chaotic' }))) swore++;
  }
  assert.ok(swore >= 5, `degenerate swore ${swore}/40`);
});

test('same prompt, contrasting bots visibly differ', () => {
  const dry = withArchetype('dry');
  const hyper = withArchetype('hyper');
  const proper = withArchetype('wholesome-real');
  const degen = withArchetype('degenerate-gamer');
  const sample = (b, text) => Array.from({ length: 30 }, (_, i) =>
    replyLine(b, text, { rng: seededRng(`same-${i}`), vibe: 'normal' }));
  const avgLen = (lines) => lines.reduce((n, l) => n + l.length, 0) / lines.length;

  const dryLines = sample(dry, 'yo what do you think about ranked');
  const hyperLines = sample(hyper, 'yo what do you think about ranked');
  assert.ok(avgLen(dryLines) < avgLen(hyperLines),
    `dry ${avgLen(dryLines)} vs hyper ${avgLen(hyperLines)}`);
  assert.ok(hyperLines.some((l) => /[A-Z]{3,}/.test(l)), 'hyper caps sometimes');
  assert.ok(!dryLines.some((l) => /[A-Z]{3,}/.test(l)), 'dry never caps');

  const properLines = sample(proper, 'yo whats up');
  assert.ok(properLines.filter((l) => /^[A-Z]/.test(l)).length >= 25,
    `proper-ish capitalizes: ${properLines.slice(0, 3)}`);
  const degenLines = sample(degen, 'yo whats up');
  assert.ok(degenLines.filter((l) => /^[a-z]/.test(l)).length >= 25,
    'degenerate stays lowercase');

  // Mean level shows: mean-girl roasts harder than wholesome-real.
  const meanGirl = withArchetype('mean-girl');
  const roastSample = (b) => Array.from({ length: 30 }, (_, i) =>
    replyLine(b, 'shut up you stupid trash bot',
      { rng: seededRng(`roast-${i}`), vibe: 'normal' }));
  const soft = roastSample(proper).join(' ');
  const sharp = roastSample(meanGirl).join(' ');
  assert.notEqual(soft, sharp);
});

test('personalityPrompt carries the character and anti-corny rules', () => {
  const prompt = personalityPrompt(personalityFor(withArchetype('mean-girl')));
  assert.match(prompt, /mean girl/);
  assert.match(prompt, /instigator/);
  assert.match(prompt, /anti-corny/i);
  assert.match(prompt, /brand account/);
  const dryPrompt = personalityPrompt(personalityFor(withArchetype('dry')));
  assert.match(dryPrompt, /[Nn]o emojis/);
});

// Hard corny blocklist: fellow-humans/forced meme-speak, poster
// quotes, Hallmark support, brainrot/outdated slang used sincerely,
// emoji spam, dorky address words. Scans the actual banks + pools.
const CORNY_PATTERNS = [
  /\b(xd|uwu|rawr|yeet|dab|on fleek|bussin|cheugy|adulting|doggo|pupper|heckin|periodt)\b/i,
  /\b(skibidi|gyatt|fanum|sigma|rizz|aura|glazing|ratioed)\b/i,
  /\b(main character|certified|generational|locked in|lock in|touch grass)\b/i,
  /\b(sending you strength|you deserve better|protect your peace|bad chapter)\b/i,
  /\b(head up,? chest out|small progress is still progress|your era|witness greatness)\b/i,
  /\b(immaculate|we believe in you|rooting for you|breathe with me|safe place)\b/i,
  /\b(one day at a time|feeling is valid|comeback is loading|you matter here, remember)\b/i,
  /\b(say less|type shit|no cap|on god|lets gooo|gooo team|fellow (kids|humans))\b/i,
  /\b(slay|queen|champ|buddy|besties|hey champ|hey buddy)\b/i,
  /\b(motivational|brand account|school assembly|hustle|grindset|blessed|wholesome)\b/i,
  /!!/
];
// No emoji baked into banks, ever. (Generated lines may rarely get
// one from styleLine per profile; that rate is asserted separately.)
const BANK_EMOJI = /[\u{1F300}-\u{1FAFF}]/u;

test('anti-corny: banks contain no banned phrases or emoji spam', () => {
  const all = [
    ...Object.values(LINE_BANKS).flat(),
    ...LINE_OPENERS, ...LINE_TAILS, ...LINE_TOPIC_CORES
  ];
  assert.ok(all.length > 1500, `bank size ${all.length}`);
  for (const line of all) {
    for (const pattern of [...CORNY_PATTERNS, BANK_EMOJI]) {
      assert.doesNotMatch(line, pattern, `"${line}" matches ${pattern}`);
    }
  }
  // Archetype catchphrases/topics are clean too.
  for (const a of ARCHETYPES) {
    for (const phrase of [...a.catchphrases, ...a.topics]) {
      for (const pattern of CORNY_PATTERNS) {
        assert.doesNotMatch(phrase, pattern, `${a.id}: "${phrase}"`);
      }
    }
  }
});

test('anti-corny: generated sample stays clean and slang is sparse', () => {
  const bots = ARCHETYPE_IDS.map((id) => withArchetype(id));
  const slangy = /\b(fr|ngl|deadass|lowkey|bet|twin|gang|chat|bro)\b/i;
  let total = 0;
  let slangLines = 0;
  let emojiLines = 0;
  for (const b of bots) {
    for (let i = 0; i < 60; i++) {
      const line = generateLine(b, {
        category: ['statement', 'greeting', 'agree', 'opinion', 'bored'][i % 5],
        rng: seededRng(`${b.label}-${i}`)
      });
      total++;
      if (slangy.test(line)) slangLines++;
      if (/[\u{1F300}-\u{1FAFF}]/u.test(line)) emojiLines++;
      for (const pattern of CORNY_PATTERNS) {
        assert.doesNotMatch(line, pattern, `${b.label}: "${line}"`);
      }
    }
  }
  // Slang seasons some lines, never most of them.
  assert.ok(slangLines / total < 0.55, `slang in ${slangLines}/${total}`);
  assert.ok(emojiLines / total < 0.05, `emoji in ${emojiLines}/${total}`);
});

test('sad/venting support is real, not Hallmark', () => {
  const bots = ARCHETYPE_IDS.map((id) => withArchetype(id));
  for (const b of bots) {
    for (let i = 0; i < 20; i++) {
      const line = replyLine(b, 'im sad today', { rng: seededRng(`sad-${i}`) });
      assert.doesNotMatch(line,
        /sending|strength|deserve better|valid|journey|healing|warrior/i, line);
      assert.ok(line.length <= 90, line);
    }
  }
});
