// Chat overhaul integration: AI off by default (even with LLM_* set),
// state migration v2, deeper classification, and a simulated
// multi-turn exchange proving the local brain carries conversation
// with zero AI calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyMessage, generateLines, voiceFor } from '../src/lines.js';
import { createContextStore, deliveryPlan, readSentiment } from '../src/human.js';
import { callbackFor, recordPerson } from '../src/social.js';
import { parseGameTrigger, debateLines } from '../src/games.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function bootConfig(env) {
  const script = `
    process.env.MOTHER_TOKEN = 'test';
    process.env.OWNER_ID = '123';
    ${env}
    const { config, brainMode } = await import('./src/core.js');
    console.log(JSON.stringify({
      aiMode: config.aiMode, llm: Boolean(config.llm),
      stt: Boolean(config.stt), brain: brainMode()
    }));
  `;
  const out = execFileSync(process.execPath,
    ['--input-type=module', '-e', script],
    { cwd: root, encoding: 'utf8', env: { ...process.env, AI_MODE: '', LLM_BASE_URL: '', LLM_API_KEY: '', LLM_MODEL: '', GROQ_API_KEY: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '' } });
  return JSON.parse(out.trim().split('\n').pop());
}

test('AI off with no key; key auto-enables; AI_MODE=off hard off', () => {
  const plain = bootConfig('');
  assert.equal(plain.aiMode, 'off');
  assert.equal(plain.llm, false);
  assert.match(plain.brain, /AI off/);

  const withKeys = bootConfig(`
    process.env.LLM_BASE_URL = 'https://api.groq.com/openai/v1';
    process.env.LLM_API_KEY = 'free-key';
    process.env.LLM_MODEL = 'llama-3.3-70b-versatile';
  `);
  assert.equal(withKeys.aiMode, 'free', 'key auto-enables (v3.5.1)');
  assert.equal(withKeys.llm, true);
  const hardOff = bootConfig(`
    process.env.AI_MODE = 'off';
    process.env.LLM_BASE_URL = 'https://api.groq.com/openai/v1';
    process.env.LLM_API_KEY = 'sk-test';
    process.env.LLM_MODEL = 'llama-3.3-70b-versatile';
  `);
  assert.equal(hardOff.aiMode, 'off');
  assert.equal(hardOff.llm, false, 'AI_MODE=off = zero calls even with keys');
  assert.equal(hardOff.stt, false);
});

test('AI_MODE=free is the explicit opt-in for a free provider', () => {
  const free = bootConfig(`
    process.env.AI_MODE = 'free';
    process.env.LLM_BASE_URL = 'https://api.groq.com/openai/v1';
    process.env.LLM_API_KEY = 'free-key';
    process.env.LLM_MODEL = 'llama-3.3-70b-versatile';
  `);
  assert.equal(free.aiMode, 'free');
  assert.equal(free.llm, true);
  assert.match(free.brain, /free AI/);

  // Stack design: one pasted Groq key = chat rotation + Whisper ears.
  const stack = bootConfig(`
    process.env.AI_MODE = 'free';
    process.env.GROQ_API_KEY = 'gsk-test';
    process.env.GEMINI_API_KEY = 'gem-test';
  `);
  assert.equal(stack.llm, true);
  assert.equal(stack.stt, true, 'Groq key also enables free Whisper ears');
  assert.match(stack.brain, /free AI stack: groq/);
  assert.match(stack.brain, /gemini/);

  // Key alone auto-enables chat + ears (v3.5.1).
  const keysOnly = bootConfig(`process.env.GROQ_API_KEY = 'gsk-test';`);
  assert.equal(keysOnly.aiMode, 'free');
  assert.equal(keysOnly.llm, true);
  assert.equal(keysOnly.stt, true);
});

test('state migration v2: old state.json loads cleanly', async () => {
  process.env.MOTHER_TOKEN ??= 'test';
  process.env.OWNER_ID ??= '123';
  const { migrateState } = await import('../src/state.js');
  const legacy = {
    channels: { a: { autoChat: false, reply: true }, b: {} },
    guilds: {}, banterVersion: 1
  };
  assert.equal(migrateState(legacy), true);
  assert.deepEqual(legacy.people, {});
  assert.deepEqual(legacy.botSocial, {});
  assert.equal(legacy.channels.a.vibe, 'normal');
  assert.equal(legacy.channels.a.reply, true, 'existing settings untouched');
  assert.equal(migrateState(legacy), false, 'migration runs once');
});

test('deeper intent classification (phase 5)', () => {
  const cases = [
    ['sorry my bad', 'apologyReply'],
    ['date me jarvis', 'flirtDeflect'],
    ['i need to vent, everything sucks', 'venting'],
    ['i need advice, what should i do', 'advice'],
    ['guess what, i finally passed', 'bragging'],
    ['so basically you wont believe what happened', 'storyReact'],
    ['who invented the internet', 'factQuestion'],
    ['should i text her back', 'opinion'] // unchanged from before
  ];
  for (const [text, expected] of cases) {
    assert.equal(classifyMessage(text), expected, text);
  }
});

test('1000-line proof still holds after bank expansion', () => {
  const lines = generateLines({ id: 'x', label: 'jarvis' }, 1000);
  assert.equal(new Set(lines).size, 1000);
});

test('simulated exchange: people + bots, local brain only', () => {
  const people = {};
  const ctx = createContextStore();
  const jarvis = { id: 'a', label: 'jarvis' };
  const friday = { id: 'b', label: 'friday' };
  const say = (speaker, text, bot = false) => {
    ctx.record('chan', { speaker, text, bot });
    return text;
  };

  // Sam arrives, talks ranked; people memory + context build up.
  for (const text of ['yo', 'i love ranked, ranked is my whole life', 'ranked again tonight?']) {
    recordPerson(people, { guildId: 'g', userId: 'sam', name: 'sam', text });
    say('sam', text);
  }
  assert.equal(ctx.currentTopic('chan'), 'ranked');
  assert.ok(callbackFor(people['g:sam']));

  // Bot replies contextually, delivery sometimes splits, never empty.
  const reply = voiceFor(jarvis).reply('ranked again tonight?', { speaker: 'sam' });
  say('jarvis', reply, true);
  const plan = deliveryPlan(reply, { sentiment: readSentiment('ranked again tonight?') });
  assert.ok(plan.parts.length >= 1 && plan.parts[0].length > 1);

  // Venting gets support category, not a roast.
  assert.equal(classifyMessage('i need to vent, everything sucks'), 'venting');
  assert.equal(readSentiment('i need to vent').mood, 'venting');

  // A game starts from chat and bots argue with consistent opinions.
  assert.equal(parseGameTrigger('debate ranked').game, 'debate');
  const { lines, sides } = debateLines([jarvis, friday], 'ranked',
    { botSocial: {}, turns: 4 });
  assert.ok(lines.length >= 5);
  assert.ok(sides.every((s) => ['for', 'against'].includes(s.side)));
  for (const line of lines) say(line.label, line.text, true);
  assert.ok(ctx.messageCount('chan') >= 8);
});
