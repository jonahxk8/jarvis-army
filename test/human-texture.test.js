// Human texture — bots must not talk like bots: casual chat is
// lowercase fragments with contractions and split thoughts,
// factual is clean-but-casual, religion/support respectful but
// not formal essay, proper-ish bots slightly more proper.
process.env.MOTHER_TOKEN ??= 'test-mother-token';
import test from 'node:test';
import assert from 'node:assert/strict';
const {
  applyHumanTexture, textureParts, textureProfile, modeForCategory
} = await import('../src/human-texture.js');
const { humanReply } = await import('../src/human-engine.js');
const { cleanAiReply } = await import('../src/brain.js');
const { personalityFor } = await import('../src/personality.js');

const casual = { typing: 'lowercase-no-periods', slang: 0.45 };
const proper = { typing: 'proper-ish', slang: 0.3 };
const calm = () => 0.99; // no reaction / split / typo rolls land
const seq = (rolls) => {
  let i = 0;
  return () => rolls[i++ % rolls.length];
};
const FORMAL = /^[A-Z][^.!?]*\.$/; // capital start + full stop essay

test('casual: no capital-start formal lines, contractions land', () => {
  const samples = [
    'That is honestly a terrible idea. You should not do that.',
    'I do not think that is going to work out for you.',
    'You are not ready for that and it is not even close.',
    'Furthermore, we cannot afford it. It is important to note that rent is due.'
  ];
  for (const s of samples) {
    const out = applyHumanTexture(s, { profile: casual, rng: calm });
    assert.doesNotMatch(out, FORMAL, `${s} -> ${out}`);
    assert.match(out, /^[a-z]/, out);
    assert.doesNotMatch(out, /\b(do not|should not|cannot|it is|you are|furthermore)\b/i, out);
    assert.doesNotMatch(out, /\.$/, out);
  }
  assert.equal(
    applyHumanTexture('I do not think that is going to work.',
      { profile: casual, rng: calm }),
    'i dont think thats gonna work');
});

test('casual: split thoughts, reaction before answer, rare typo fix', () => {
  const parts = textureParts(
    ['That is a terrible idea. You should not do that because it will not work.'],
    { profile: casual, act: 'disagree', rng: seq([0.1, 0.1, 0, 0.99]) });
  assert.ok(parts.length >= 2, JSON.stringify(parts));
  assert.match(parts[0], /^(nah|wait|hold on),/, parts[0]);
  for (const p of parts) assert.doesNotMatch(p, FORMAL, p);

  const typo = textureParts(
    ['that plan is honestly terrible and everyone knows it'],
    { profile: casual, rng: seq([0.99, 0.99, 0.01, 0.5]) });
  assert.equal(typo.length, 2, JSON.stringify(typo));
  assert.match(typo[1], /^\*[a-z]+$/, typo[1]);
  assert.ok(!typo[0].includes(typo[1].slice(1)), JSON.stringify(typo));

  // Typo is rare: default rolls almost never produce one.
  let fixes = 0;
  for (let i = 0; i < 200; i++) {
    const p = textureParts(
      ['that plan is honestly terrible and everyone knows it'],
      { profile: casual });
    if (p.some((x) => x.startsWith('*'))) fixes++;
  }
  assert.ok(fixes <= 20, `typo fixes ${fixes}/200 is not rare`);
});

test('factual: clean but casual, one part, numbers intact', () => {
  const out = textureParts(
    ['The Eiffel Tower is 330 meters tall (1,083 feet) including '
      + 'its antenna; the iron structure itself is 300 meters.'],
    { profile: casual, mode: 'factual', rng: calm });
  assert.equal(out.length, 1);
  assert.match(out[0], /330 meters/);
  assert.match(out[0], /1083 ft with the antenna/);
  assert.match(out[0], /300 meters$/);
  assert.doesNotMatch(out[0], /;|\.$/);
  assert.match(out[0], /^the Eiffel Tower/, out[0]);

  assert.equal(
    applyHumanTexture('The capital of France is Paris.',
      { profile: casual, mode: 'factual', rng: calm }),
    'the capital of France is Paris');
});

test('religion: respectful, verses and terms preserved verbatim', () => {
  const verse = '"Indeed, with hardship comes ease"';
  const out = applyHumanTexture(
    `Allah knows best. The Quran says ${verse} in Surah 94:6, and `
      + 'that is not something to mock.',
    { profile: casual, mode: 'religion', rng: calm });
  assert.match(out, /^Allah knows best\./);
  assert.ok(out.includes(verse), out);
  assert.ok(out.includes('Surah 94:6'), out);
  assert.match(out, /that's|that isn't/);
  assert.doesNotMatch(out, /\b(gonna|wanna|dont|cant)\b/);
  // No split, no typo in religion mode even on hot rolls.
  const parts = textureParts(
    ['Allah knows best and the Quran is clear about patience here.'],
    { profile: casual, mode: 'religion', rng: () => 0 });
  assert.equal(parts.length, 1);
  assert.ok(!parts[0].startsWith('*'));
});

test('support: warm and casual, no slang conversion or typo', () => {
  const parts = textureParts(
    ['I am really sorry you are going through this. You do not '
      + 'have to carry it alone.'],
    { profile: casual, mode: 'support', rng: () => 0 });
  const joined = parts.join(' ');
  assert.match(joined, /^im really sorry youre/);
  assert.match(joined, /you dont have to/);
  assert.doesNotMatch(joined, /\b(gonna|gotta)\b/);
  assert.ok(!parts.some((p) => p.startsWith('*')), JSON.stringify(parts));
});

test('personality variation: proper-ish is proper, not essay', () => {
  assert.ok(textureProfile(proper).proper);
  assert.ok(!textureProfile(casual).proper);
  assert.ok(textureProfile(casual).casualness
    > textureProfile(proper).casualness);
  const out = applyHumanTexture(
    'Furthermore, that is a terrible idea and you should not do that.',
    { profile: proper, rng: calm });
  assert.equal(out, "That's a terrible idea and you shouldn't do that.");
  // Slangy source line still reads proper from a proper bot.
  assert.equal(
    applyHumanTexture('drake actually hits, i dont care',
      { profile: proper, rng: calm }),
    "Drake actually hits, I don't care");
});

test('guards: names, links, mentions, numbers, quotes untouched', () => {
  const out = applyHumanTexture(
    'Check https://example.com/Path?A=1 and ask <@123456> in '
      + '<#789>, NASA confirmed Drake is 1,000 times better.',
    { profile: casual, rng: calm });
  assert.ok(out.includes('https://example.com/Path?A=1'), out);
  assert.ok(out.includes('<@123456>'), out);
  assert.ok(out.includes('<#789>'), out);
  assert.ok(out.includes('NASA'), out);
  assert.ok(out.includes('Drake'), out);
  assert.ok(out.includes('1,000'), out);

  const quoted = applyHumanTexture(
    'He said "That Is Not Fair At All" and then he left.',
    { profile: casual, rng: calm });
  assert.ok(quoted.includes('"That Is Not Fair At All"'), quoted);
});

test('idempotent: already-human lines pass through', () => {
  for (const line of [
    'nah thats actually crazy',
    'one exam aint the whole class. retake or nah',
    'drake ruined the alternatives for me'
  ]) {
    assert.equal(applyHumanTexture(line, { profile: casual, rng: calm }),
      line);
  }
  assert.equal(modeForCategory('factQuestion'), 'factual');
  assert.equal(modeForCategory('venting'), 'support');
  assert.equal(modeForCategory('statement'), 'casual');
});

test('wired: human-engine casual + factual delivery is textured', () => {
  const profile = personalityFor(
    { id: 'tex1', label: 'jarvis', personality: { archetype: 'chill' } });
  const fact = humanReply({ id: 'tex1', label: 'jarvis' }, {
    text: 'how tall is the eiffel tower', profile,
    names: ['jarvis'], directed: true
  }, { rng: calm });
  assert.equal(fact.parts.length, 1);
  assert.match(fact.text, /330 meters/);
  assert.match(fact.text, /1083 ft with the antenna/);
  assert.doesNotMatch(fact.text, /;|\.$/);

  const vent = humanReply({ id: 'tex1', label: 'jarvis' }, {
    text: 'i failed my exam today', profile,
    names: ['jarvis'], directed: true
  }, { rng: calm });
  assert.doesNotMatch(vent.text, FORMAL, vent.text);
});

test('wired: AI casual output shaped, factual clean, legacy kept', () => {
  const out = cleanAiReply(
    'That is honestly a terrible idea. You should not do that '
      + 'because it will not work out well for you.',
    { kind: 'chat', profile: casual, rng: calm });
  assert.ok(out, 'ai reply kept');
  assert.doesNotMatch(out, FORMAL, out);
  assert.match(out, /thats|shouldnt|wont/);

  assert.equal(
    cleanAiReply('The capital of France is Paris.',
      { kind: 'factual', profile: casual, rng: calm }),
    'the capital of France is Paris');
  // No profile: legacy near-verbatim contract unchanged.
  assert.equal(cleanAiReply('Very good, sir.', {}), 'Very good, sir.');
});
