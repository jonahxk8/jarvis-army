// Religion help/debate eval: triggers, verse parsing, API mock,
// offline fallback, tone (no profanity/insult), disengage mockery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMBEDDED_VERSES, KNOWLEDGE, TOPIC_VERSES, detectReligion,
  fetchVerse, parseVerseRef, parseVerseResponse, religionReply,
  religionReplySync, sanitizeReligionReply
} from '../src/religion.js';
import { containsSlur } from '../src/safety.js';

const CASES = [
  ['jarvis quran 2:255', 'verse'],
  ['cash verse about patience', 'verse'],
  ['give me a verse about hardship', 'verse'],
  ['what does islam say about women', 'question'],
  ['islam oppresses women', 'debate'],
  ['the quran says kill the infidels', 'debate'],
  ['what is jihad', 'debate'],
  ['why do muslims fast', 'debate'],
  ['do muslims believe in jesus', 'debate'],
  ['was muhammad a warlord', 'debate'],
  ['has the quran been changed', 'debate'],
  ['what is sharia', 'debate'],
  ['islam is a fake religion lol', 'mockery'],
  ['is it halal for me to eat this', 'fatwa'],
  ['who is allah', 'debate'],
  ['why do women wear hijab', 'debate'],
  ['ranked is rigged', null],
  ['yo cash whats good', null]
];

test('religion trigger detection', () => {
  for (const [input, kind] of CASES) {
    assert.equal(detectReligion(input)?.kind ?? null, kind, input);
  }
});

test('verse ref parsing', () => {
  assert.equal(parseVerseRef('2:255'), '2:255');
  assert.equal(parseVerseRef('quran 94.5'), '94:5');
  assert.equal(parseVerseRef('999:1'), null);
  assert.equal(parseVerseRef('no ref'), null);
});

test('embedded refs are valid surah:ayah', () => {
  for (const ref of Object.keys(EMBEDDED_VERSES)) {
    assert.equal(parseVerseRef(ref), ref, ref);
  }
  for (const refs of Object.values(TOPIC_VERSES)) {
    for (const ref of refs) assert.ok(parseVerseRef(ref), ref);
  }
  for (const entry of KNOWLEDGE) {
    for (const ref of entry.refs) assert.ok(parseVerseRef(ref), ref);
  }
});

test('API response parsing with mock fetch', async () => {
  const mock = async (url) => {
    assert.match(url, /api\.quran\.com\/api\/v4\/verses\/by_key\/2:255/);
    assert.match(url, /translations=20/);
    return {
      ok: true,
      json: async () => ({
        verse: {
          verse_key: '2:255',
          translations: [{ resource_id: 20, text: 'Allah — no deity except Him.<sup>1</sup>' }]
        }
      })
    };
  };
  const v = await fetchVerse('2:255', { fetchImpl: mock });
  assert.equal(v.ref, '2:255');
  assert.doesNotMatch(v.text, /<sup>/);
  assert.equal(parseVerseResponse({}, '2:255'), null);
});

test('offline fallback uses embedded verses', async () => {
  const v = await fetchVerse('94:5', { fetchImpl: null });
  assert.match(v.text, /hardship comes ease/);
  const reply = await religionReply('verse about patience',
    { fetchImpl: null });
  assert.match(reply, /\(2:153\)/);
});

test('debate replies cite and stay clean', async () => {
  for (const input of ['islam oppresses women',
    'the quran says kill the infidels', 'what is jihad',
    'do muslims believe in jesus']) {
    const reply = await religionReply(input, { fetchImpl: null });
    assert.ok(reply.length > 80, input);
    assert.doesNotMatch(reply, /\b(fuck|shit|bitch)\b/i, input);
    assert.equal(containsSlur(reply), false, input);
  }
  const women = await religionReply('islam oppresses women',
    { fetchImpl: null });
  assert.match(women, /4:1/);
});

test('mockery disengages, fatwa refers to scholars', async () => {
  assert.match(await religionReply('islam is a fake religion lol',
    { fetchImpl: null }), /Not engaging/);
  assert.match(await religionReply('is it halal for me to eat this',
    { fetchImpl: null }), /scholar/);
});

test('tone filter strips profanity', () => {
  assert.doesNotMatch(sanitizeReligionReply('fuck that shit'),
    /fuck|shit/);
  assert.ok(religionReplySync('jarvis quran 112:1').includes('112:1'));
});
