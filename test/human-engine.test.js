// v3.9 human local engine — screenshot regressions + silence +
// clean factual answers + cross-bot anti-repeat.
process.env.MOTHER_TOKEN ??= 'test-mother-token';
import test from 'node:test';
import assert from 'node:assert/strict';
const { localThinkWithMeta } = await import('../src/brain.js');
const { extractTopic } = await import('../src/lines.js');

const zo = { id: 'zo1', label: 'zo' };
const cash = { id: 'cash1', label: 'cash' };
const think = (rec, text, opts = {}) => localThinkWithMeta(rec, {
  text, state: { systems: {} }, directed: true, rng: () => 0.42,
  recentLines: [], channelId: `c-${Math.random()}`, userId: 'u1', ...opts
});
const BANNED = /mixed on \w|is whatever|\? explain|^eh,? \w+,? boy|yeah,? cooked|gone quiet\?/i;

test('screenshot: factual answer clean, single part, no tail', () => {
  const r = think(zo, "Zo what's the size of the Eiffel Tower");
  assert.match(r.text, /330 meters/);
  assert.equal(r.meta.parts.length, 1);
  assert.equal(r.meta.cleanAnswer, true);
  assert.doesNotMatch(r.text, /sweet ass|will not eat|cooked|whatever/i);
});

test('screenshot: ack closure, no stale topic loop', () => {
  for (const t of ["Okay it's setup", 'Perfect', 'okay its setup']) {
    const r = think(zo, t, { topic: 'gone quiet' });
    assert.ok(r.text.split(/\s+/).length <= 4, `${t} -> ${r.text}`);
    assert.doesNotMatch(r.text, BANNED);
    assert.doesNotMatch(r.text, /setup|explain|gone quiet/i);
  }
});

test('screenshot: ambient bots stay silent on factual/ack', () => {
  for (const t of ["what's the size of the Eiffel Tower",
    "Okay it's setup", '330 meters boy', 'Perfect']) {
    const r = think(cash, t, { directed: false });
    assert.equal(r.meta.silence, true, `${t} -> ${r.text}`);
    assert.equal(r.text, '');
  }
});

test('verbs/function words are never topics', () => {
  for (const t of ['gone quiet? explain', "Okay it's setup", 'Perfect']) {
    const topic = extractTopic(t, ['zo', 'cash']);
    assert.ok(!['explain', 'setup', 'perfect', 'quiet', 'gone']
      .includes(topic), `${t} -> ${topic}`);
  }
});

test('no template dialog across many turns/bots', () => {
  const inputs = ['what do you think about ranked', 'ranked is trash',
    'i love ranked', 'drake clears kendrick', 'pineapple pizza is elite',
    'winter or summer', 'im so sad today', 'ur trash', 'hey zo'];
  for (const rec of [zo, cash]) {
    for (const t of inputs) {
      const r = think(rec, t);
      assert.ok(r.text, `${rec.label} ${t}`);
      assert.doesNotMatch(r.text, BANNED, `${t} -> ${r.text}`);
    }
  }
});

test('cross-bot anti-repeat: recent lines are avoided', () => {
  const first = think(zo, "Okay it's setup");
  const second = think(cash, "Okay it's setup", {
    recentLines: [{ text: first.text, bot: true, botId: 'zo1' }]
  });
  assert.notEqual(second.text.toLowerCase(), first.text.toLowerCase());
});

test('multi-turn: topic follows, ack closes', () => {
  const recent = [];
  const turn = (t) => {
    const r = think(zo, t, { recentLines: [...recent] });
    recent.push({ text: t, bot: false }, { text: r.text, bot: true });
    return r.text;
  };
  assert.match(turn("what's the size of the Eiffel Tower"), /330/);
  assert.ok(turn("Okay it's setup").split(/\s+/).length <= 4);
  assert.doesNotMatch(turn('Perfect'), /eiffel|setup|explain/i);
});
