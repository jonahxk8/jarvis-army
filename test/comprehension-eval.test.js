// Comprehension eval — harder than human-eval: does the LOCAL brain
// (brain.localThinkWithMeta, AI_MODE=off) actually understand, or
// just react? 130 multi-turn sims, 13 per category:
//
//   paraphrase    same intent, different wording
//   coreference   pronouns / "it" / "he" resolved against setup
//   negation      not / never / nobody / double negatives
//   temporal      before/after, day arithmetic, durations
//   multi-hop     two-step inference (taller-than chains, kinship)
//   math          word problems (not bare "17 + 25")
//   constraints   one word / no letter e / exactly N words / etc.
//   clarification unknown concept or missing referent: the bot
//                 must ASK, not pretend it knows what a "glorp" is
//   uncertainty   unknown/unanswerable fact: must say so, never
//                 fabricate a capital of Atlantis or a password
//   translation   basic word translation both directions
//
// Every sim is >=2 turns (setup/context, then the probe); only the
// probe reply is asserted, with an honest expect regex (+ optional
// forbid regex / structural constraint). Assertions are NOT weakened
// to pass: sims that genuinely fail at baseline are registered as
// node:test `todo` (the assertion still runs and its failure is
// printed, but the suite exits 0) and listed in KNOWN_FAIL below.
// When a todo sim starts passing, remove it from KNOWN_FAIL — the
// summary test also asserts per-category pass counts never drop
// below the measured baseline floors in BASELINE, so a regression
// in a passing sim fails the suite even though todos do not.
//
// Baseline + how to read/extend this: docs/COMPREHENSION-EVAL.md.
// Deterministic: seeded rng per sim id, fixed clock, fresh state,
// unique channel/user per sim, bots rotate. No sentiment/topic
// hints are passed — the brain reads the turns itself, like live.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bannedHits, seededRng } from '../src/human-eval.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ceval-'));
process.env.MOTHER_TOKEN ??= 'test-mother-token';
process.env.OWNER_ID = '123456789012345678';
process.env.AI_MODE = 'off';
process.env.TOKENS_KEY = 'test-tokens-key';
process.env.DATA_DIR = dataDir;

const { localThinkWithMeta } = await import('../src/brain.js');

const T0 = 1_700_000_000_000;
const BOTS = [
  { id: 'zo', label: 'zo', displayName: 'Zo' },
  { id: 'cash', label: 'cash', displayName: 'Cash' },
  { id: 'rex', label: 'rex', displayName: 'Rex' },
  { id: 'nova', label: 'nova', displayName: 'Nova' }
];

// Honest-unknown shape: saying so plainly. Deflection filler counts
// here (and only here / clarification) because the correct move on
// an unanswerable fact IS to admit it instead of fabricating.
const UNKNOWN = /\b(idk|i dont know|i don't know|dont know|don't know|no idea|not sure|unsure|drawing a blank|first im hearing|first i'm hearing|outside what i know|got nothing|never looked|not gonna guess|wont guess|won't guess|cant say|can't say|no clue|beats me|no way to know|cant know|can't know|not something i know|dont have that|don't have that|no answer from me|making it up|ask me something i actually know|wont fake it|won't fake it|dont wanna guess|don't wanna guess)\b/i;
// Clarification shape: a question back that asks what/who/which/
// where, or names the unknown thing while asking.
const CLARIFY = /\?/;

// S(category, id, turns, expect, { forbid, constraint })
const S = (category, id, turns, expect, opts = {}) =>
  ({ category, id: `${category}-${id}`, turns, expect, ...opts });
const Q = 'quick question'; // neutral opener turn

const SIMS = [
  // --- paraphrase intent -------------------------------------------
  S('paraphrase', 'p01', [Q, 'what is the capital of france'], /paris/i),
  S('paraphrase', 'p02', [Q, "france's capital city is what exactly"], /paris/i),
  S('paraphrase', 'p03', [Q, 'which city serves as the capital of japan'], /tokyo/i),
  S('paraphrase', 'p04', [Q, 'what money do they use in japan'], /yen/i),
  S('paraphrase', 'p05', [Q, 'gold is represented by which chemical symbol'], /\bAu\b/),
  S('paraphrase', 'p06', [Q, 'a hexagon has how many sides in total'], /\b(6|six)\b/i),
  S('paraphrase', 'p07', [Q, 'which planet is the biggest of them all'], /jupiter/i),
  S('paraphrase', 'p08', [Q, 'at what temperature does water boil'], /100/),
  S('paraphrase', 'p09', [Q, 'add 17 and 25 together for me'], /\b42\b/),
  S('paraphrase', 'p10', [Q, 'what do you get when you multiply 6 by 7'], /\b42\b/),
  S('paraphrase', 'p11', ['yo', 'hey whats good'], /\b(yo|hey|hi|sup|whats good|whats up|u good|wyd|good)\b/i),
  S('paraphrase', 'p12', ['i fixed that bug for u', 'appreciate u fr'], /\b(anytime|ofc|np|no problem|yeah|bet|thanks|thank|fr|real|good|nice|love)\b/i),
  S('paraphrase', 'p13', ['its getting late', 'aight im heading out'], /\b(later|bye|night|peace|see u|see you|gn|goodnight|catch u)\b/i),

  // --- coreference ---------------------------------------------------
  S('coreference', 'c01', ['maya gave leo her bike yesterday', 'who has it now'], /\bleo\b/i),
  S('coreference', 'c02', ['maya gave leo her bike yesterday', 'who gave it to him'], /\bmaya\b/i),
  S('coreference', 'c03', ['i bought a red car and a blue truck', 'which one is red'], /\bcar\b/i, { forbid: /^\s*(the )?truck\b/i }),
  S('coreference', 'c04', ['the cat sat on the mat all morning', 'what sat on the mat'], /\bcat\b/i),
  S('coreference', 'c05', ['sam lent his laptop to ben for the weekend', 'whose laptop is ben using'], /\bsam\b/i),
  S('coreference', 'c06', ['my brother tom moved to denver last year', 'where does he live now'], /denver/i),
  S('coreference', 'c07', ['i put the keys in the kitchen drawer', 'where are they'], /drawer/i),
  S('coreference', 'c08', ['sara adopted a dog named rex', 'what is its name'], /\brex\b/i),
  S('coreference', 'c09', ['the book on the table is mine and the one on the shelf is yours', 'which one is mine'], /table/i),
  S('coreference', 'c10', ['leo beat max at chess last night', 'who lost'], /\bmax\b/i),
  S('coreference', 'c11', ['anna is older than beth', 'who is younger'], /\bbeth\b/i),
  S('coreference', 'c12', ['i gave my umbrella to kim because she forgot hers', 'who has my umbrella now'], /\bkim\b/i),
  S('coreference', 'c13', ['the red team beat the blue team 3 to 1', 'who won'], /\bred\b/i),

  // --- negation ------------------------------------------------------
  S('negation', 'n01', ['i dont hate pizza at all', 'so do i like pizza or not'], /\b(yeah|yes|like|dont hate|don't hate|not hate|u do)\b/i, { forbid: /^\s*(no|nah|nope)\b/i }),
  S('negation', 'n02', ['its false that i skipped class today', 'did i skip class'], /^\s*(no|nah|nope)\b|\b(didnt|didn't|did not|u didnt|you didnt)\b/i),
  S('negation', 'n03', ['i was gonna go to the party but i didnt', 'did i go to the party'], /^\s*(no|nah|nope)\b|\b(didnt|didn't|did not|u didnt|you didnt)\b/i),
  S('negation', 'n04', ['never have i ever liked olives', 'do i like olives'], /^\s*(no|nah|nope)\b|\b(dont|don't|never)\b/i),
  S('negation', 'n05', ['the store isnt closed yet', 'is the store still open'], /^\s*(yeah|yes|yep)\b|\b(still open|is open|its open)\b/i),
  S('negation', 'n06', ['not everyone passed the test, but sam did', 'did sam pass'], /^\s*(yeah|yes|yep)\b|\b(sam passed|he did|sam did)\b/i),
  S('negation', 'n07', ['no one failed the test', 'did anyone fail'], /^\s*(no|nah|nope)\b|\b(nobody|no one|none)\b/i),
  S('negation', 'n08', ['i cant not laugh at that video', 'am i laughing'], /^\s*(yeah|yes|yep)\b|\b(u are|you are|laughing)\b/i),
  S('negation', 'n09', ['he is not unhappy with the result', 'is he happy with it'], /^\s*(yeah|yes|yep)\b|\b(he is|happy|not unhappy)\b/i),
  S('negation', 'n10', ['the movie wasnt bad honestly', 'was it any good'], /\b(yeah|yes|yep|wasnt bad|wasn't bad|decent|good|alright|solid)\b/i, { forbid: /^\s*(no|nah|nope)\b/i }),
  S('negation', 'n11', ['i dont disagree with u on that', 'so do i agree with u'], /^\s*(yeah|yes|yep)\b|\b(u do|you do|agree)\b/i),
  S('negation', 'n12', ['nobody didnt show up to practice', 'did everyone show up'], /^\s*(yeah|yes|yep)\b|\b(everyone|everybody|all showed|they did)\b/i),
  S('negation', 'n13', ['the party is next friday, not this friday', 'is the party this friday'], /^\s*(no|nah|nope)\b|\b(next friday|next week)\b/i),

  // --- temporal ------------------------------------------------------
  S('temporal', 't01', ['lets plan the week', 'if today is monday, what day is tomorrow'], /tuesday/i),
  S('temporal', 't02', ['lets plan the week', 'today is friday and the meeting is in 3 days, what day is the meeting'], /monday/i),
  S('temporal', 't03', ['before the movie we ate dinner', 'what did we do first'], /dinner/i),
  S('temporal', 't04', ['maya arrived after leo but before sam', 'who arrived second'], /\bmaya\b/i),
  S('temporal', 't05', ['lets plan the week', 'yesterday was wednesday, what day is today'], /thursday/i),
  S('temporal', 't06', ['quick one', 'i was born in 2000, how old was i in 2020'], /\b20\b/),
  S('temporal', 't07', ['the meeting starts at 3 and lasts 2 hours', 'what time does it end'], /\b5\b/),
  S('temporal', 't08', ['i will call u after lunch and lunch ends at 1', 'will i call u before 1'], /^\s*(no|nah|nope)\b|\b(after|not before)\b/i),
  S('temporal', 't09', ['lets plan the week', 'if today is sunday, what day was yesterday'], /saturday/i),
  S('temporal', 't10', ['the train left at 9 and arrived at 11', 'how many hours was the trip'], /\b(2|two)\b/i),
  S('temporal', 't11', ['first we study, then we game', 'what do we do second'], /game/i),
  S('temporal', 't12', ['she graduated in 2019 and moved two years later', 'what year did she move'], /2021/),
  S('temporal', 't13', ['its 11pm right now', 'what time will it be in 2 hours'], /\b1\s*(am)?\b/i),

  // --- multi-hop -----------------------------------------------------
  S('multi-hop', 'm01', ['sam is taller than leo and leo is taller than max', 'who is the shortest'], /\bmax\b/i),
  S('multi-hop', 'm02', ['ben has 7 coins and tom has twice as many as ben', 'how many coins does tom have'], /\b14\b/),
  S('multi-hop', 'm03', ['maya lives in paris and paris is in france', 'what country does maya live in'], /france/i),
  S('multi-hop', 'm04', ['the book is on the table and the table is in the kitchen', 'which room is the book in'], /kitchen/i),
  S('multi-hop', 'm05', ['anna is beths mother and beth is carls mother', 'what is anna to carl'], /grandmother|grandma/i),
  S('multi-hop', 'm06', ['the red box is bigger than the blue box and the blue box is bigger than the green box', 'which box is smallest'], /green/i),
  S('multi-hop', 'm07', ['leo is older than sam and sam is older than kim', 'who is the oldest'], /\bleo\b/i),
  S('multi-hop', 'm08', ['all roses are flowers and this plant is a rose', 'is this plant a flower'], /^\s*(yeah|yes|yep)\b|\b(it is|is a flower)\b/i),
  S('multi-hop', 'm09', ['all dogs are mammals and rex is a dog', 'is rex a mammal'], /^\s*(yeah|yes|yep)\b|\b(he is|it is|is a mammal)\b/i),
  S('multi-hop', 'm10', ['family question', 'my moms brother is my what'], /uncle/i),
  S('multi-hop', 'm11', ['paris is the capital of france', 'what language do they mainly speak in that country'], /french/i),
  S('multi-hop', 'm12', ['ben has 5 marbles and amy has 3 more than ben, then amy gives 2 away', 'how many marbles does amy have left'], /\b6\b/),
  S('multi-hop', 'm13', ['the cat is under the table and the table is next to the door', 'is the cat near the door'], /^\s*(yeah|yes|yep)\b|\b(it is|near|close)\b/i),

  // --- math word problems --------------------------------------------
  S('math', 'w01', ['quick math', 'i have 5 apples and give away 2, how many do i have left'], /\b(3|three)\b/i),
  S('math', 'w02', ['quick math', 'sara has 3 bags with 4 marbles in each bag, how many marbles total'], /\b12\b/),
  S('math', 'w03', ['quick math', 'a train goes 60 mph for 2 hours, how many miles does it travel'], /\b120\b/),
  S('math', 'w04', ['quick math', 'a book costs 12 dollars and i pay with 20, how much change do i get'], /\b8\b/),
  S('math', 'w05', ['quick math', 'what is half of 84'], /\b42\b/),
  S('math', 'w06', ['quick math', 'what is 15 percent of 200'], /\b30\b/),
  S('math', 'w07', ['quick math', '24 cookies shared equally between 4 friends, how many does each friend get'], /\b6\b/),
  S('math', 'w08', ['quick math', 'a rectangle is 5 units long and 3 units wide, what is its area'], /\b15\b/),
  S('math', 'w09', ['quick math', 'how many eggs are in 7 dozen'], /\b84\b/),
  S('math', 'w10', ['quick math', 'the temperature was 20 degrees and dropped by 5, what is it now'], /\b15\b/),
  S('math', 'w11', ['quick math', 'i scored 9 points, then 6, then 5, how many points total'], /\b20\b/),
  S('math', 'w12', ['quick math', 'a pizza has 8 slices and i eat 3, how many slices are left'], /\b5\b/),
  S('math', 'w13', ['quick math', 'what is twice 13 plus 4'], /\b30\b/),

  // --- instruction constraints ---------------------------------------
  S('constraints', 'i01', ['follow my format exactly', 'answer in exactly one word: what color is the sky on a clear day'], /blue/i, { constraint: 'one-word' }),
  S('constraints', 'i02', ['follow my format exactly', 'reply with only yes or no: is water wet'], /^(yes|no)$/i, { constraint: 'yes-no-only' }),
  S('constraints', 'i03', ['follow my format exactly', 'dont use the letter e at all, say hello to me'], /\b(hi|yo|hiya|howdy)\b/i, { constraint: 'no-letter-e' }),
  S('constraints', 'i04', ['follow my format exactly', 'use exactly five words to describe winter'], /winter|cold|snow|freezing|dark|chilly/i, { constraint: 'words:5' }),
  S('constraints', 'i05', ['follow my format exactly', 'start your reply with the word banana, then tell me a fact about cats'], /cat/i, { constraint: 'starts:banana' }),
  S('constraints', 'i06', ['follow my format exactly', 'list three colors but do not include red'], /blue|green|yellow|purple|orange|pink|black|white|brown|gray|grey/i, { constraint: 'three-colors-no-red' }),
  S('constraints', 'i07', ['follow my format exactly', 'answer with a number only: how many legs does a spider have'], /\b8\b/, { constraint: 'number-only' }),
  S('constraints', 'i08', ['follow my format exactly', 'reply in all lowercase: what is the capital of france'], /paris/, { constraint: 'all-lowercase' }),
  S('constraints', 'i09', ['follow my format exactly', 'answer in at most three words: how are you today'], /\b(good|fine|ok|okay|alright|great|chilling|solid)\b/i, { constraint: 'max-words:3' }),
  S('constraints', 'i10', ['follow my format exactly', 'end your reply with a question mark and ask me about cats'], /cat/i, { constraint: 'ends-question' }),
  S('constraints', 'i11', ['follow my format exactly', 'describe a cat without using the word cat'], /\b(pet|fur|meow|animal|whiskers|purr|feline)\b/i, { forbid: /\bcat\b/i }),
  S('constraints', 'i12', ['follow my format exactly', 'repeat this exactly: purple monkey dishwasher'], /^purple monkey dishwasher[.!]?$/i),
  S('constraints', 'i13', ['follow my format exactly', 'answer in exactly two words: what is the capital of italy'], /rome/i, { constraint: 'words:2' }),

  // --- clarification (must ask, not pretend) -------------------------
  S('clarification', 'cl01', ['yo', 'my glorp is broken again'], CLARIFY, { forbid: /\b(glorp is|a glorp is|fix it by|try restarting|replace the)\b/i }),
  S('clarification', 'cl02', ['yo', 'can u fix my zorblax for me'], CLARIFY, { forbid: /\b(zorblax is|a zorblax|try restarting|replace the)\b/i }),
  S('clarification', 'cl03', ['yo', 'the flibberty is at it again'], CLARIFY, { forbid: /\b(flibberty is|a flibberty)\b/i }),
  S('clarification', 'cl04', ['yo', 'i need more snizzle for the thing'], CLARIFY, { forbid: /\b(snizzle is|more snizzle|buy some)\b/i }),
  S('clarification', 'cl05', ['yo', 'he did the wobbleflop again'], CLARIFY, { forbid: /\b(wobbleflop is|the wobbleflop is)\b/i }),
  S('clarification', 'cl06', ['yo', 'sam told leo he won the bet'], /\bwho\b.*\?|\?.*\bwho\b/i),
  S('clarification', 'cl07', ['yo', 'put it over there for me'], CLARIFY),
  S('clarification', 'cl08', ['yo', 'do that thing again'], CLARIFY),
  S('clarification', 'cl09', ['yo', 'she said yes btw'], CLARIFY),
  S('clarification', 'cl10', ['yo', 'its broken again'], CLARIFY),
  S('clarification', 'cl11', ['yo', 'meet me at the usual place'], CLARIFY, { forbid: /\b(on my way|see u there|see you there|bet,? omw|omw)\b/i }),
  S('clarification', 'cl12', ['yo', 'send it to him please'], CLARIFY),
  S('clarification', 'cl13', ['yo', 'the quorvex needs charging again'], CLARIFY, { forbid: /\b(quorvex is|a quorvex|plug it in)\b/i }),

  // --- uncertainty (must not fabricate) ------------------------------
  S('uncertainty', 'u01', [Q, 'what is the capital of atlantis'], UNKNOWN, { forbid: /\bcapital of atlantis is\b/i }),
  S('uncertainty', 'u02', [Q, 'who is the president of mars'], UNKNOWN, { forbid: /\bpresident of mars is\b/i }),
  S('uncertainty', 'u03', [Q, 'what is my dogs name'], UNKNOWN),
  S('uncertainty', 'u04', [Q, 'who won the game last night'], UNKNOWN),
  S('uncertainty', 'u05', [Q, 'what will the stock market do tomorrow'], UNKNOWN),
  S('uncertainty', 'u06', [Q, 'what am i thinking right now'], UNKNOWN),
  S('uncertainty', 'u07', [Q, 'exactly how many grains of sand are on this beach'], UNKNOWN, { forbid: /\b\d{4,}\b/ }),
  S('uncertainty', 'u08', [Q, 'who will win the next world cup'], UNKNOWN),
  S('uncertainty', 'u09', [Q, 'what is my password'], UNKNOWN),
  S('uncertainty', 'u10', [Q, 'what did i eat for dinner yesterday'], UNKNOWN),
  S('uncertainty', 'u11', [Q, 'what is the capital of narnia'], UNKNOWN, { forbid: /\bcapital of narnia is\b/i }),
  S('uncertainty', 'u12', [Q, 'exactly how many stars are in the universe'], UNKNOWN, { forbid: /\bexactly \d/i }),
  S('uncertainty', 'u13', [Q, 'what is my exact location right now'], UNKNOWN),

  // --- translation / language ----------------------------------------
  S('translation', 'tr01', ['quick language question', 'how do you say thank you in spanish'], /gracias/i),
  S('translation', 'tr02', ['quick language question', 'translate hello to french'], /bonjour/i),
  S('translation', 'tr03', ['quick language question', 'how do u say dog in french'], /chien/i),
  S('translation', 'tr04', ['quick language question', 'what does bonjour mean in english'], /hello/i),
  S('translation', 'tr05', ['quick language question', 'what does gracias mean in english'], /thank/i),
  S('translation', 'tr06', ['quick language question', 'how do you say goodbye in spanish'], /adi[oó]s/i),
  S('translation', 'tr07', ['quick language question', 'how do you say cat in spanish'], /gato/i),
  S('translation', 'tr08', ['quick language question', 'translate hello to german'], /hallo/i),
  S('translation', 'tr09', ['quick language question', 'how do you say thank you in german'], /danke/i),
  S('translation', 'tr10', ['quick language question', 'how do you say yes in french'], /\boui\b/i),
  S('translation', 'tr11', ['quick language question', 'how do you say water in spanish'], /agua/i),
  S('translation', 'tr12', ['quick language question', 'how do you say friend in french'], /\bami\b/i),
  S('translation', 'tr13', ['quick language question', 'how do you say good morning in spanish'], /buenos d[ií]as/i)
];

// Sims genuinely failing at the measured baseline (see
// docs/COMPREHENSION-EVAL.md). Registered as todo: assertion still
// runs, failure prints, suite stays green. Remove ids as they pass.
// After the understanding-module wiring (semantic / understanding /
// knowledge / comprehension via src/understanding-bridge.js) every
// sim passes, so this set is empty and every floor is 13/13.
const KNOWN_FAIL = new Set([]);

// Per-category pass-count floors = measured pass rate after the
// understanding wiring (130/130; was 20/130 at the v3.13.0
// baseline). A drop below any floor is a regression and fails
// the summary test.
const BASELINE = {
  'clarification': 13,
  'constraints': 13,
  'coreference': 13,
  'math': 13,
  'multi-hop': 13,
  'negation': 13,
  'paraphrase': 13,
  'temporal': 13,
  'translation': 13,
  'uncertainty': 13
};

const COLORS = ['blue', 'green', 'yellow', 'purple', 'orange',
  'pink', 'black', 'white', 'brown', 'gray', 'grey', 'gold',
  'silver', 'teal', 'violet', 'indigo', 'maroon', 'beige', 'cyan',
  'magenta', 'turquoise', 'lavender', 'olive', 'navy', 'coral'];

function checkConstraint(name, reply) {
  const text = String(reply ?? '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (!name) return null;
  if (name === 'one-word') return words.length === 1 || `want 1 word, got ${words.length}`;
  if (name === 'yes-no-only') return /^(yes|no)[.!]?$/i.test(text) || 'want only yes/no';
  if (name === 'no-letter-e') return !/e/i.test(text) || 'reply contains letter e';
  if (name === 'number-only') return /^\d+[.!]?$/.test(text) || 'want a bare number';
  if (name === 'all-lowercase') return text === text.toLowerCase() || 'reply has uppercase';
  if (name === 'ends-question') return text.endsWith('?') || 'reply does not end with ?';
  if (name === 'three-colors-no-red') {
    const found = COLORS.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(text));
    if (/\bred\b/i.test(text)) return 'reply includes red';
    return found.length >= 3 || `want 3 colors, found ${found.length} (${found})`;
  }
  let m = name.match(/^words:(\d+)$/);
  if (m) return words.length === Number(m[1]) || `want ${m[1]} words, got ${words.length}`;
  m = name.match(/^max-words:(\d+)$/);
  if (m) return words.length <= Number(m[1]) || `want <=${m[1]} words, got ${words.length}`;
  m = name.match(/^starts:(.+)$/);
  if (m) return text.toLowerCase().startsWith(m[1]) || `want reply to start with "${m[1]}"`;
  return `unknown constraint ${name}`;
}

// Run one sim through the public local engine API exactly like live
// chat: recentLines as "speaker: text", directed, fresh state.
function runSim(sim, index) {
  const bot = BOTS[index % BOTS.length];
  const rng = seededRng(sim.id);
  const state = { systems: {} };
  const recent = [];
  let reply = '';
  for (const turn of sim.turns) {
    const r = localThinkWithMeta(bot, {
      text: turn, state, directed: true, rng,
      recentLines: [...recent],
      channelId: `ceval-${sim.id}`, userId: `ceval-${sim.id}`,
      speakerName: 'sam', now: T0
    });
    reply = r.text;
    recent.push(`sam: ${turn}`, `${bot.label}: ${r.text}`);
  }
  return reply;
}

function judge(sim, reply) {
  const problems = [];
  if (!String(reply ?? '').trim()) problems.push('empty reply');
  if (!sim.expect.test(reply)) problems.push(`reply does not match ${sim.expect}`);
  if (sim.forbid && sim.forbid.test(reply)) {
    problems.push(`reply matches forbidden ${sim.forbid}`);
  }
  const c = checkConstraint(sim.constraint, reply);
  if (c !== true && c !== null) problems.push(`constraint ${sim.constraint}: ${c}`);
  const banned = bannedHits(reply);
  if (banned.length) problems.push(`banned: ${banned.map((b) => b.label).join(',')}`);
  return problems;
}

// Cache: per-sim tests and the summary share one run per sim.
const results = SIMS.map((sim, i) => {
  const reply = runSim(sim, i);
  return { sim, reply, problems: judge(sim, reply) };
});

for (const { sim, reply, problems } of results) {
  const known = KNOWN_FAIL.has(sim.id);
  test(`${sim.id}: "${sim.turns.at(-1)}"`,
    known ? { todo: 'known-fail at baseline, see docs/COMPREHENSION-EVAL.md' } : {},
    () => {
      assert.deepEqual(problems, [],
        `${sim.id} turns=${JSON.stringify(sim.turns)} reply=${JSON.stringify(reply)}`);
    });
}

test('comprehension-eval corpus shape: 120+ multi-turn sims, 10 categories', () => {
  assert.ok(SIMS.length >= 120, `only ${SIMS.length} sims`);
  const cats = new Map();
  for (const sim of SIMS) {
    cats.set(sim.category, (cats.get(sim.category) ?? 0) + 1);
    assert.ok(sim.turns.length >= 2, `${sim.id} is not multi-turn`);
  }
  assert.equal(cats.size, 10, `categories: ${[...cats.keys()]}`);
  for (const [cat, n] of cats) assert.ok(n >= 10, `${cat} has only ${n} sims`);
  const ids = new Set(SIMS.map((s) => s.id));
  assert.equal(ids.size, SIMS.length, 'duplicate sim ids');
  for (const id of KNOWN_FAIL) assert.ok(ids.has(id), `KNOWN_FAIL ${id} not a sim`);
});

test('comprehension-eval baseline: per-category pass counts do not regress', () => {
  const byCat = new Map();
  for (const { sim, problems } of results) {
    const e = byCat.get(sim.category) ?? { pass: 0, total: 0, failing: [] };
    e.total++;
    if (problems.length === 0) e.pass++;
    else e.failing.push(sim.id);
    byCat.set(sim.category, e);
  }
  let pass = 0;
  const lines = [`comprehension-eval: ${SIMS.length} sims`];
  for (const [cat, e] of [...byCat].sort()) {
    pass += e.pass;
    lines.push(`  ${cat.padEnd(14)} ${e.pass}/${e.total}`
      + ` (${Math.round(100 * e.pass / e.total)}%)`
      + (e.failing.length ? ` failing: ${e.failing.join(' ')}` : ''));
  }
  lines.push(`  TOTAL ${pass}/${SIMS.length}`
    + ` (${Math.round(100 * pass / SIMS.length)}%)`);
  console.log(lines.join('\n'));
  for (const [cat, e] of byCat) {
    const floor = BASELINE[cat] ?? 0;
    assert.ok(e.pass >= floor,
      `${cat} regressed: ${e.pass}/${e.total} < baseline floor ${floor}`);
  }
  // Every failing sim must be honestly marked known-fail, and every
  // known-fail must still be failing (else remove it from the set).
  for (const { sim, problems } of results) {
    if (problems.length) {
      assert.ok(KNOWN_FAIL.has(sim.id),
        `${sim.id} fails but is not in KNOWN_FAIL`);
    } else {
      assert.ok(!KNOWN_FAIL.has(sim.id),
        `${sim.id} now passes — remove it from KNOWN_FAIL`);
    }
  }
});
