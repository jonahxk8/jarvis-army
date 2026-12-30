// Planner + composer: the local human engine's mouth.
// Pins the failure modes this module exists to kill — dead take
// templates, factual tail garbage, ack loops — plus variety,
// anti-repeat (shared across bots), grammar agreement, persona
// voice, and length mirroring.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTS, BANNED_PATTERNS, FRAGMENT_BANKS, articleFor, composeReply,
  composeResponse, fingerprintLine, fragmentCount, isBannedLine,
  planResponse, skeletonLine
} from '../src/composer.js';

const words = (t) => t.split(/\s+/).filter(Boolean).length;

// 100 samples with the room's recentLines accumulating, the way a
// live channel would feed them back. Strongest variety check.
function sample100(make) {
  const recent = [];
  const out = [];
  for (let i = 0; i < 100; i++) {
    const r = make(recent);
    out.push(r.text);
    if (r.fingerprint) recent.push(r.fingerprint);
  }
  return out;
}

test('fragment banks: hundreds of human fragments, none banned', () => {
  assert.ok(fragmentCount() >= 500,
    `expected 500+ fragments, got ${fragmentCount()}`);
  for (const [name, bank] of Object.entries(FRAGMENT_BANKS)) {
    assert.ok(bank.length >= 7, `${name} too small`);
    for (const line of bank) {
      const filled = line.replace(/\{[a-z]+\}/g, 'drake');
      assert.ok(!isBannedLine(filled),
        `${name} contains banned line: ${line}`);
    }
  }
});

test('banned template families can never be emitted', () => {
  const dead = [
    'mixed on drake', 'drake is whatever', 'eh drake boy',
    'drake? explain', 'yeah cooked', 'drake, yeah cooked'
  ];
  for (const line of dead) assert.ok(isBannedLine(line), line);
  assert.ok(BANNED_PATTERNS.length >= 5);

  // Hammer opinion generation across stances/topics/personas.
  for (const stance of [-0.9, -0.4, 0, 0.4, 0.9]) {
    for (const topic of ['drake', 'pineapple pizza', 'the raptors']) {
      const recent = [];
      const lines = [];
      for (let i = 0; i < 20; i++) {
        const r = composeResponse(
          { text: `what do you think about ${topic}`, topic, stance },
          { seed: 11, recentLines: recent });
        lines.push(r.text);
        recent.push(r.fingerprint);
      }
      for (const line of lines) {
        assert.ok(line, 'opinion sample went silent');
        assert.ok(!isBannedLine(line), `banned output: ${line}`);
        assert.ok(!/\bwhatever\b|\bcooked\b|\bexplain\b/i.test(line),
          line);
      }
    }
  }
});

test('variety: 100 ack samples distinct, short, no banned patterns', () => {
  const lines = sample100((recent) => composeReply(
    { act: 'ack', subtype: 'confirm' },
    { text: 'bet, see you at 8' },
    { seed: 42, recentLines: recent }));
  assert.equal(new Set(lines).size, 100);
  for (const line of lines) {
    assert.ok(words(line) <= 4, `ack too long: ${line}`);
    assert.ok(!isBannedLine(line), line);
  }
  // The named good acks are in the bank.
  for (const good of ['bet', 'perfect then']) {
    assert.ok(FRAGMENT_BANKS.ackConfirm.includes(good)
      || FRAGMENT_BANKS.ackClosing.includes(good), good);
  }
});

test('variety: 100 factual samples distinct and clean, single part', () => {
  const out = [];
  for (let i = 0; i < 100; i++) {
    const answer = `artist ${i} is a musician from city ${i}`;
    const r = composeResponse(
      { text: `who is artist ${i}`, topic: `artist ${i}`, answer },
      { seed: i });
    assert.equal(r.act, 'answer');
    assert.equal(r.subtype, 'factual');
    assert.equal(r.parts.length, 1);
    assert.equal(r.text, answer, 'factual answer must ship exact');
    out.push(r.text);
  }
  assert.equal(new Set(out).size, 100);
});

test('variety: 100 opinion samples distinct per stance', () => {
  for (const stance of [0.85, -0.85]) {
    const lines = sample100((recent) => composeResponse(
      {
        text: 'what do you think about drake', topic: 'drake',
        subjectKind: 'person', pronoun: 'he', stance
      },
      { seed: 7, recentLines: recent }));
    assert.equal(new Set(lines).size, 100,
      `stance ${stance} repeated itself`);
    for (const line of lines) assert.ok(!isBannedLine(line), line);
  }
});

test('screenshot: factual answer has no tail garbage', () => {
  const r = composeResponse(
    {
      text: 'who is drake', topic: 'drake', subjectKind: 'person',
      pronoun: 'he',
      answer: 'drake is a canadian rapper from toronto'
    },
    { seed: 3, personality: { archetype: 'hyper' } });
  assert.equal(r.text, 'drake is a canadian rapper from toronto');
  assert.equal(r.parts.length, 1);

  // Even if an upstream generator appended a tail, it is stripped.
  const dirty = composeResponse(
    {
      text: 'who is drake', topic: 'drake',
      answer: 'drake is from toronto, yeah cooked'
    },
    { seed: 3 });
  assert.equal(dirty.text, 'drake is from toronto');
  assert.equal(dirty.parts.length, 1);
});

test('screenshot: unknown fact admits it, never invents a take', () => {
  const r = composeResponse('who is cash', { seed: 3 });
  assert.equal(r.act, 'answer');
  assert.equal(r.subtype, 'unknown');
  assert.equal(r.parts.length, 1);
  assert.ok(words(r.text) <= 8, r.text);
  assert.ok(!/cash/i.test(r.text),
    `unknown answer templated the name: ${r.text}`);
});

test('screenshot: "jan is ugly" defends jan, no take template', () => {
  for (let seed = 0; seed < 20; seed++) {
    const r = composeResponse('jan is ugly', { seed });
    assert.equal(r.act, 'disagree');
    assert.equal(r.subtype, 'defend');
    assert.ok(!/mixed on|is whatever|explain|cooked/i.test(r.text),
      r.text);
    assert.ok(!/^jan is ugly/i.test(r.text), r.text);
  }
  const self = composeResponse('am i ugly', { seed: 3 });
  assert.equal(self.act, 'support');
  assert.equal(self.subtype, 'reassure');
});

test('screenshot: ack loop dies — ack answering an ack is silence', () => {
  const first = composeResponse('perfect', { seed: 3 });
  assert.equal(first.act, 'ack');
  assert.ok(words(first.text) <= 3, first.text);

  const second = composeResponse('perfect',
    { seed: 3, lastAct: 'ack' });
  assert.equal(second.act, 'silence');
  assert.equal(second.text, '');
  assert.deepEqual(second.parts, []);

  const third = composeResponse('yeah',
    { seed: 3, consecutiveAcks: 2 });
  assert.equal(third.act, 'silence');

  // Ambient filler to nobody is silence too.
  assert.equal(composeResponse('ok', { seed: 3, ambient: true }).act,
    'silence');
  assert.equal(composeResponse('lol', { seed: 3, ambient: true }).act,
    'silence');
});

test('screenshot: claim gets a real side, not "X? explain"', () => {
  const agree = composeResponse(
    {
      text: 'drake clears kendrick', topic: 'drake',
      subjectKind: 'person', pronoun: 'he',
      claim: 'drake clears kendrick', stance: 0.85
    },
    { seed: 5 });
  assert.ok(['react', 'disagree'].includes(agree.act));
  assert.ok(!/explain|whatever|cooked|mixed on/i.test(agree.text));

  const disagree = composeResponse(
    {
      text: 'drake clears kendrick', topic: 'drake',
      subjectKind: 'person', pronoun: 'he',
      claim: 'drake clears kendrick', stance: -0.85
    },
    { seed: 5 });
  assert.equal(disagree.act, 'disagree');
  assert.notEqual(agree.text, disagree.text);
});

test('planner: acts cover the room correctly', () => {
  const cases = [
    [{ text: 'who is drake', answer: 'a rapper' }, 'answer'],
    [{ text: 'bet, see you at 8', intent: 'request' }, 'ack'],
    [{ text: 'im so sad today' }, 'support'],
    [{ text: 'i need to vent, everything sucks' }, 'support'],
    [{ text: 'ur ugly' }, 'disagree'],
    [{ text: 'huh?' }, 'ask'],
    [{ text: 'yo whats good' }, 'ack'],
    [{ text: 'gn' }, 'ack'],
    [{ text: 'thanks' }, 'ack'],
    [{ text: 'ok' }, 'silence'], // ambient via context below
    [{ text: 'what do you think about drake', topic: 'drake' }, null]
  ];
  for (const [discourse, expected] of cases) {
    const ctx = discourse.text === 'ok' ? { ambient: true } : {};
    const plan = planResponse(discourse, { seed: 1, ...ctx });
    assert.ok(ACTS.includes(plan.act), plan.act);
    if (expected) {
      // insult with a soft default persona may shrug as react
      if (discourse.text === 'ur ugly') {
        assert.ok(['disagree', 'react'].includes(plan.act));
      } else {
        assert.equal(plan.act, expected,
          `${discourse.text} -> ${plan.act}`);
      }
    }
    assert.ok('targetWords' in plan && 'stance' in plan
      && 'parts' in plan && 'reason' in plan);
  }
});

test('planner: stance is stable per bot, differs across bots', () => {
  const discourse = {
    text: 'what do you think about drake', topic: 'drake',
    subjectKind: 'person', pronoun: 'he'
  };
  const a1 = planResponse(discourse, { seed: 1, botId: 'bot-a' });
  const a2 = planResponse(discourse, { seed: 99, botId: 'bot-a' });
  assert.equal(a1.stance, a2.stance, 'same bot flipped sides');
  const stances = new Set();
  for (let i = 0; i < 12; i++) {
    stances.add(planResponse(discourse,
      { seed: 1, botId: `bot-${i}` }).stance);
  }
  assert.ok(stances.size > 4, 'bots all share one stance');
  // OVO defends Drake on sight.
  const ovo = planResponse(discourse,
    { seed: 1, personality: { archetype: 'ovo' } });
  assert.ok(ovo.stance > 0.5);
});

test('anti-repeat is shared across bots (exact + skeleton)', () => {
  const discourse = {
    text: 'what do you think about drake', topic: 'drake',
    subjectKind: 'person', pronoun: 'he', stance: 0.85
  };
  const a = composeResponse(discourse, { seed: 9, botId: 'bot-a' });
  const b = composeResponse(discourse, {
    seed: 9, botId: 'bot-b',
    recentLines: [{ text: a.text, botId: 'bot-a', act: a.act }]
  });
  assert.notEqual(b.text, a.text);
  assert.notEqual(skeletonLine(b.text, 'drake'),
    skeletonLine(a.text, 'drake'),
    `same template from another bot: ${a.text} / ${b.text}`);

  // Fingerprint entries work the same as raw lines.
  const c = composeResponse(discourse, {
    seed: 9, botId: 'bot-c', recentLines: [a.fingerprint]
  });
  assert.notEqual(c.text, a.text);
  assert.equal(fingerprintLine(a.text), a.fingerprint);
});

test('grammar agreement: plural, she/her, structured facts, a/an', () => {
  const recent = [];
  for (let i = 0; i < 40; i++) {
    const r = composeResponse(
      {
        text: 'what do you think about the raptors',
        topic: 'the raptors', stance: 0.85
      },
      { seed: i, recentLines: recent });
    recent.push(r.fingerprint);
    assert.ok(!/(^|, )the raptors (is|hits|misses|clears|makes|does|has)\b/
      .test(r.text), r.text);
  }
  const fact = composeResponse(
    {
      text: 'who are the raptors', intent: 'factual',
      topic: 'the raptors',
      answer: {
        subject: 'the raptors', verb: 'be',
        complement: 'a toronto basketball team'
      }
    },
    { seed: 1 });
  assert.equal(fact.text, 'the raptors are a toronto basketball team');
  assert.equal(articleFor('hour'), 'an');
  assert.equal(articleFor('university'), 'a');
  assert.equal(articleFor('apple'), 'an');
  assert.equal(articleFor('banana'), 'a');
});

test('personality voice transforms bend selection and surface', () => {
  const discourse = {
    text: 'drake clears kendrick', topic: 'drake',
    subjectKind: 'person', pronoun: 'he',
    claim: 'drake clears kendrick', stance: 0.85
  };
  const lines = new Set();
  for (const archetype of ['dry', 'hyper', 'mean-girl',
    'wholesome-real', 'ovo', 'quiet-observer', 'instigator',
    'anime-nerd', 'chill', 'gym-bro']) {
    const r = composeResponse(discourse,
      { seed: 5, personality: { archetype } });
    assert.ok(r.text, archetype);
    lines.add(r.text);
  }
  assert.ok(lines.size >= 4,
    `archetypes sound identical: ${[...lines]}`);

  // proper-ish typing capitalizes; terse stays short.
  const proper = composeResponse(
    { text: 'im so sad today and everything feels heavy' },
    { seed: 4, personality: { archetype: 'wholesome-real' } });
  assert.match(proper.text, /^[A-Z]/);
  const terse = composeResponse(
    {
      text: 'what do you think about drake, honestly, '
        + 'because i have been going back and forth on this '
        + 'for weeks now and i need a second opinion here',
      topic: 'drake', subjectKind: 'person', pronoun: 'he',
      stance: 0.85
    },
    { seed: 4, personality: { archetype: 'dry' } });
  assert.ok(words(terse.text) <= 12, terse.text);

  // Mean gates the joke pool; support ignores mean entirely.
  const sadMean = composeResponse('im so sad today',
    { seed: 2, mean: 1, personality: { archetype: 'mean-girl' } });
  assert.equal(sadMean.act, 'support');
  assert.ok(!isBannedLine(sadMean.text));
});

test('length mirroring: short in, short out; long earns more', () => {
  const short = composeResponse(
    { text: 'lol', intent: 'funny', directed: true }, { seed: 2 });
  assert.ok(words(short.text) <= 6, short.text);

  const avg = (make, n = 30) => {
    let total = 0;
    const recent = [];
    for (let i = 0; i < n; i++) {
      const r = make(recent, i);
      total += words(r.text);
      recent.push(r.fingerprint);
    }
    return total / n;
  };
  const shortOpinion = avg((recent, i) => composeResponse(
    {
      text: 'drake?', topic: 'drake', subjectKind: 'person',
      pronoun: 'he', stance: 0.85, intent: 'opinion-question'
    },
    { seed: i, recentLines: recent }));
  const longOpinion = avg((recent, i) => composeResponse(
    {
      text: 'honestly i have been thinking about this for weeks '
        + 'and i genuinely believe drake has the best catalog of '
        + 'anyone from his generation and nobody else is even '
        + 'close to him at this point in the conversation',
      topic: 'drake', subjectKind: 'person', pronoun: 'he',
      stance: 0.85, intent: 'opinion'
    },
    { seed: i, recentLines: recent, energy: 0.7 }));
  assert.ok(longOpinion > shortOpinion + 2,
    `no mirroring: short=${shortOpinion} long=${longOpinion}`);
});

test('double-text parts: on-thread second part, never for facts/acks', () => {
  const two = composeReply(
    { act: 'react', subtype: 'opinion-positive', stance: 0.85, parts: 2 },
    {
      text: 'what do you think about drake', topic: 'drake',
      subjectKind: 'person', pronoun: 'he'
    },
    { seed: 6 });
  assert.equal(two.parts.length, 2);
  assert.equal(two.text, two.parts.join('\n'));
  assert.ok(!isBannedLine(two.parts[1]));

  const ack = composeReply(
    { act: 'ack', subtype: 'confirm', parts: 2 },
    { text: 'bet' }, { seed: 6 });
  assert.equal(ack.parts.length, 1);
});

test('determinism: same seed + bot, same line; rng injectable', () => {
  const discourse = {
    text: 'what do you think about drake', topic: 'drake',
    subjectKind: 'person', pronoun: 'he', stance: 0.85
  };
  const a = composeResponse(discourse, { seed: 'abc', botId: 'b1' });
  const b = composeResponse(discourse, { seed: 'abc', botId: 'b1' });
  assert.equal(a.text, b.text);
  let calls = 0;
  const c = composeResponse(discourse,
    { rng: () => { calls++; return 0.42; } });
  assert.ok(c.text && calls > 0);
});

test('support and crisis: plain, present, never roasted', () => {
  for (const text of ['im so sad today',
    'i need to vent, everything sucks',
    'im so stressed and overwhelmed']) {
    const r = composeResponse(text,
      { seed: 2, mean: 1, personality: { archetype: 'instigator' } });
    assert.equal(r.act, 'support', text);
    assert.ok(words(r.text) <= 18, r.text);
    assert.ok(!/you got this|believe in yourself/i.test(r.text));
  }
  const crisis = composeResponse('i want to die', { seed: 2, mean: 1 });
  assert.equal(crisis.act, 'support');
  assert.equal(crisis.subtype, 'crisis');
  assert.equal(crisis.parts.length, 1);
});

test('yes/no/choice answers are short and decisive', () => {
  const yes = composeResponse(
    { text: 'is drake from toronto?', intent: 'yesno', answerBool: true },
    { seed: 1 });
  assert.equal(yes.act, 'answer');
  assert.equal(yes.parts.length, 1);
  assert.ok(words(yes.text) <= 6, yes.text);
  const choice = composeResponse(
    {
      text: 'drake or kendrick', intent: 'choice',
      options: ['drake', 'kendrick']
    },
    { seed: 1 });
  assert.equal(choice.act, 'answer');
  assert.match(choice.text, /drake|kendrick/);
  assert.equal(choice.parts.length, 1);
});
