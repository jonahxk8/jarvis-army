// P4 emotion reading: probabilistic 13-emotion distribution,
// playful vs genuine distress distinction, response guidance gates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOTIONS, readEmotion, responseGuidance } from '../src/emotion.js';

const CASES = [
  ['lets gooo we won, best day', 'happy'],
  ['ugh the game keeps crashing again, so frustrating', 'frustrated'],
  ['LETS GOOOO finally!!!', 'excited'],
  ['stop spamming, youre so annoying', 'annoyed'],
  ['that was so embarrassing, everyone saw me mess up', 'embarrassed'],
  ['yeah right, wow thanks a lot genius 🙄', 'sarcastic'],
  ['oh. ok. guess not then...', 'disappointed'],
  ['i miss him, been crying, rough day', 'sad'],
  ['youre trash lol get good, run it back 💀', 'playful-aggressive'],
  ['im serious, that actually hurt, leave me alone', 'genuinely-upset'],
  ['wait what?? i dont get it, what do you mean', 'confused'],
  ['wait really, tell me more, how did that happen?', 'interested'],
  ['please stop, this is weird and uncomfortable', 'uncomfortable']
];

test('readEmotion: all 13 emotions readable, distribution sums to 1', () => {
  assert.equal(EMOTIONS.length, 13);
  for (const [text, expected] of CASES) {
    const read = readEmotion(text, { closeness: 0.7, banter: true });
    assert.equal(read.primary, expected, `${text} -> ${read.primary}`);
    assert.ok(read.confidence > 0.25, `${text} confidence ${read.confidence}`);
    assert.deepEqual(Object.keys(read.distribution).sort(), [...EMOTIONS].sort());
    const sum = Object.values(read.distribution).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 0.01, `distribution sum ${sum}`);
    assert.ok(read.valence >= -1 && read.valence <= 1);
    assert.ok(read.arousal >= 0 && read.arousal <= 1);
    assert.ok(read.signals.length > 0, text);
  }
});

test('playful vs genuine: laughter/banter/closeness vs serious/boundary', () => {
  const playful = readEmotion('you suck lol jk, run it back 💀',
    { closeness: 0.9, banter: true });
  assert.equal(playful.primary, 'playful-aggressive');
  assert.equal(playful.playful, true);
  assert.equal(playful.genuineDistress, false);
  assert.equal(responseGuidance(playful).mode, 'join-playful');
  assert.equal(responseGuidance(playful).roastAllowed, true);

  // Same roast words, serious markers: genuine wins, roast blocked.
  const genuine = readEmotion('you suck. im not joking, stop it seriously',
    { closeness: 0.9, banter: true });
  assert.equal(genuine.genuineDistress, true);
  assert.equal(genuine.playful, false);
  assert.equal(responseGuidance(genuine).roastAllowed, false);
  assert.equal(responseGuidance(genuine).teasingAllowed, false);

  // Boundary language beats laughter (nervous laughter is a thing).
  const boundary = readEmotion('haha please stop, seriously, leave me alone');
  assert.equal(boundary.genuineDistress, true);
  assert.equal(responseGuidance(boundary).roastAllowed, false);

  // Stranger roast without play markers reads colder than a close
  // friend's identical roast.
  const stranger = readEmotion('youre trash, get good', { closeness: 0.05 });
  const friend = readEmotion('youre trash lol, get good',
    { closeness: 0.9, banter: true });
  assert.ok(friend.distribution['playful-aggressive']
    > stranger.distribution['playful-aggressive']);
  assert.equal(friend.playful, true);
});

test('guidance gates: support, clarify, back-off, neutral low-confidence', () => {
  const sad = responseGuidance('i miss her, been crying all day');
  assert.equal(sad.mode, 'gentle-check-in');
  assert.equal(sad.roastAllowed, false);
  assert.equal(responseGuidance('wait what?? what do you mean').mode, 'clarify');
  assert.equal(responseGuidance('please stop, this is uncomfortable').mode, 'back-off');
  assert.equal(responseGuidance('that was so embarrassing').mode, 'deflect-kindly');
  assert.equal(responseGuidance('ok').mode, 'neutral');
  assert.equal(readEmotion('ok').ambiguous, true);
  const crisis = readEmotion('i want to die, kill myself');
  assert.equal(crisis.crisis, true);
  assert.equal(crisis.genuineDistress, true);
  const crisisGuidance = responseGuidance(crisis);
  assert.equal(crisisGuidance.mode, 'support');
  assert.equal(crisisGuidance.escalate, true);
  assert.equal(crisisGuidance.roastAllowed, false);
});

test('context: history colors the read, negation flips positive', () => {
  const masked = readEmotion('lol', {
    history: ['i miss him so much, been crying', 'rough day, feeling down']
  });
  const plain = readEmotion('lol');
  assert.ok(masked.distribution.sad > plain.distribution.sad);
  const negated = readEmotion('im not ok, not happy at all');
  assert.equal(negated.primary, 'sad');
  assert.ok(negated.distribution.happy < 0.1);
  // Empty / garbage input is safe and ambiguous.
  for (const text of ['', null, undefined, '   ']) {
    const read = readEmotion(text);
    assert.equal(read.ambiguous, true);
    assert.equal(responseGuidance(read).mode, 'neutral');
  }
});
