// Phase 3/4 games: trigger parsing, WYR, debate sides, roast battle,
// story chain, rate, poll.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  debateLines, gameRng, nextStoryLine, parseGameTrigger, pollLines,
  rateThing, roastBattle, storyOpener, wouldYouRather
} from '../src/games.js';

const cast = [
  { id: 'a', label: 'jarvis' }, { id: 'b', label: 'friday' },
  { id: 'c', label: 'edith' }
];

test('parseGameTrigger reads every game, ignores normal chat', () => {
  assert.equal(parseGameTrigger('would you rather').game, 'wyr');
  assert.deepEqual(parseGameTrigger('debate pineapple pizza'),
    { game: 'debate', topic: 'pineapple pizza' });
  assert.equal(parseGameTrigger('roast battle').game, 'roast');
  assert.equal(parseGameTrigger('story').game, 'story');
  assert.deepEqual(parseGameTrigger('rate my setup'),
    { game: 'rate', topic: 'my setup' });
  assert.deepEqual(parseGameTrigger('poll cats or dogs'),
    { game: 'poll', options: ['cats', 'dogs'] });
  assert.equal(parseGameTrigger('what do you think'), null);
  assert.equal(parseGameTrigger(''), null);
});

test('wouldYouRather: opener, bot votes, channel asked', () => {
  const { options, lines } = wouldYouRather(cast, { rng: gameRng(1) });
  assert.equal(options.length, 2);
  assert.match(lines[0].text, /would you rather/);
  assert.ok(lines.length >= 4);
  assert.match(lines[lines.length - 1].text, /your turn chat/);
});

test('debateLines: real sides, guaranteed argument, named opponents', () => {
  const social = {};
  const { lines, sides } = debateLines(cast, 'pineapple pizza',
    { rng: gameRng(2), botSocial: social, turns: 6 });
  assert.equal(sides.length, 3);
  assert.ok(new Set(sides.map((s) => s.side)).size > 1, 'bots actually disagree');
  assert.match(lines[0].text, /debate time: pineapple pizza/);
  assert.ok(lines.length >= 7);
  // Opinions persisted for consistency next time.
  assert.ok(Object.keys(social).length >= 3);
});

test('roastBattle + story chain + rate + poll', () => {
  const roast = roastBattle(cast, { rng: gameRng(3), turns: 6 });
  assert.match(roast[0].text, /roast battle/);
  assert.match(roast[roast.length - 1].text, /who won/);

  const opener = storyOpener(cast, { rng: gameRng(4) });
  assert.match(opener.text, /next/);
  const next = nextStoryLine(cast[1], { rng: gameRng(5), cast });
  assert.match(next, /next/);

  const rated = rateThing(cast, 'my setup', { rng: gameRng(6), botSocial: {} });
  assert.equal(rated.length, 3);
  for (const r of rated) assert.ok(r.rating >= 0 && r.rating <= 10);
  assert.match(rated[0].text, /\/10/);

  const poll = pollLines(cast, ['cats', 'dogs'], { rng: gameRng(7) });
  assert.match(poll.opener.text, /poll: cats or dogs/);
  assert.ok(poll.votes.every((v) => ['cats', 'dogs'].includes(v.choice)));
});
