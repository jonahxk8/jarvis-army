# Comprehension eval

`test/comprehension-eval.test.js` measures whether the **local brain**
(`brain.localThinkWithMeta`, `AI_MODE=off` — no free-tier AI in the
loop) actually *understands* multi-turn conversation, as opposed to
`test/human-eval.test.js`, which measures whether replies *sound*
human (relevance/humanness/repetition/banned/bot-ness). A reply can
score well there and still not know who has the bike.

## Corpus

130 multi-turn sims, 13 per category. Every sim is at least two
turns (setup/context, then a probe); only the probe reply is
asserted. Sims run through the public engine API the way live chat
calls it: `recentLines` as `"speaker: text"` strings, `directed:
true`, fresh state, unique channel/user per sim, bots rotating
(zo/cash/rex/nova), seeded rng per sim id (`seededRng` from
`src/human-eval.js`), fixed clock. No sentiment/topic hints are
passed — the brain has to read the turns itself. Replies also must
be non-empty and free of `bannedHits` patterns.

| Category | What it probes | Example |
|---|---|---|
| `paraphrase` | same intent, different wording | "france's capital city is what exactly" → Paris |
| `coreference` | pronouns/"it" resolved against the setup turn | "maya gave leo her bike" → "who has it now" → leo |
| `negation` | not / never / nobody / double negatives | "nobody didnt show up" → "did everyone show up" → yes |
| `temporal` | before/after, day arithmetic, durations | "today is friday, meeting in 3 days" → monday |
| `multi-hop` | two-step inference | taller-than chains, kinship, containment |
| `math` | word problems, not bare arithmetic | "3 bags with 4 marbles each" → 12 |
| `constraints` | instruction following | one word only, no letter e, exactly five words, start with "banana", list 3 colors without red |
| `clarification` | unknown concept / missing referent: must **ask**, not pretend | "my glorp is broken again" → a clarifying question, not a fake fix |
| `uncertainty` | unknown/unanswerable fact: must say so, never fabricate | capital of Atlantis, "what is my password" |
| `translation` | basic translation both directions | thank you → gracias, bonjour → hello |

Assertions are honest expect regexes (plus optional `forbid` regex
and structural constraint checks like word count). They are **not**
weakened to pass. The only deliberately lenient shapes are
`clarification` (any genuine question back passes, unless it also
pretends to know the nonsense term) and `uncertainty` (any plain
honest-unknown phrasing passes — "idk", "drawing a blank", "i'd be
making it up if i answered that", … — because admitting it *is* the
correct behavior there; fabricating a specific answer fails).

## Baseline (v3.13.0, measured 2026-12-29)

```
comprehension-eval: 130 sims
  clarification  5/13 (38%)
  constraints    0/13 (0%)
  coreference    0/13 (0%)
  math           0/13 (0%)
  multi-hop      0/13 (0%)
  negation       2/13 (15%)
  paraphrase     2/13 (15%)
  temporal       0/13 (0%)
  translation    0/13 (0%)
  uncertainty   11/13 (85%)
  TOTAL 20/130 (15%)
```

Suite result: 132 tests, 22 pass (20 sims + corpus-shape +
baseline-summary), **110 todo**, 0 fail, exit 0. Deterministic
across runs (seeded rng, fixed clock).

### Reading the baseline

- **Uncertainty is the one strength (11/13).** The discourse layer's
  honest-unknown path works: the bot usually admits it doesn't know
  instead of fabricating. The 2 failures are non-answers that don't
  admit anything ("nah sand is a whole thing", "stars? ive two
  thoughts and both are taken").
- **Clarification is partial (5/13).** Some unknown-concept turns
  get a question back; others get agreement with a thing that
  doesn't exist ("can u fix my zorblax" → "yeah word",
  "send it to him please" → "yeah easy") or a support line
  ("my glorp is broken again" → "you matter to people here…").
- **Paraphrase is brittle (2/13).** Canonical phrasings the fact
  table matches pass ("what is the capital of france",
  "which city serves as the capital of japan"); rewordings of the
  same question fall through to topic templates or honest-unknown
  ("what money do they use in japan" → "i dont wanna guess and be
  wrong", "a hexagon has how many sides in total" → "wait, hexagon
  where was this at").
- **Everything requiring carrying facts across turns or computing
  is 0/13**: coreference, temporal, multi-hop, math word problems,
  instruction constraints, translation. Typical failures are
  honest-unknown deflections on questions the setup turn already
  answered ("maya gave leo her bike" → "who has it now" → "thats
  outside what i know"), topic-template reactions ("if today is
  monday, what day is tomorrow" → "monday? you waited till now to
  say that"), and format instructions being ignored entirely
  ("answer in exactly one word…" → "color? so whats the plan now").
- **Negation 2/13**: the bot does not track polarity of what the
  user said, so yes/no probes about the user's own statements get
  deflections instead of the implied answer.

This is a comprehension floor, not a humanness verdict — the local
engine was built as a slang/dialogue brain with a curated fact
table, and this eval quantifies exactly where that stops working.
With free-tier AI enabled these categories are the AI path's job;
this eval intentionally pins the local-only behavior so regressions
(and improvements) are visible either way.

## After the understanding wiring (measured 2026-12-29)

The four understanding modules (`src/semantic.js`,
`src/understanding.js`, `src/knowledge.js`, `src/comprehension.js`)
are now wired into the local brain through
`src/understanding-bridge.js`, called from `src/human-engine.js`
on directed turns, with a final instruction-constraint pass and
an understanding summary for the free-AI prompt in
`src/brain.js`:

- knowledge/fact answers (math, code, translation, facts) are
  returned clean and single-part, with paraphrase rewrites into
  the canonical question shapes the fact table knows;
- `reasonThread` runs over recentLines + the current text, backed
  by general transfer/containment/comparative/kinship/syllogism/
  numeric-relation patterns for the shapes it declines;
- negation/polarity and temporal questions about the thread are
  answered from what was just said;
- instruction constraints are parsed (`parseInstructions` plus
  exactly-N-words / number-only / end-with-question-mark /
  forbidden-word / repeat-exactly / list-exclusion) and applied
  to the final answer, local and AI alike;
- semantic intent (confidence >= 0.35) is the fallback when
  discourse is generic or low-confidence, and resolved references
  from `analyzeUnderstanding` feed the composer topic;
- unknown concepts and missing/ambiguous referents get a
  clarifying question (`clarifyQuestion`), and unanswerable
  factual questions get calibrated honest uncertainty
  (`calibrate`) instead of a fabricated answer.

```
comprehension-eval: 130 sims
  clarification 13/13 (100%)
  constraints   13/13 (100%)
  coreference   13/13 (100%)
  math          13/13 (100%)
  multi-hop     13/13 (100%)
  negation      13/13 (100%)
  paraphrase    13/13 (100%)
  temporal      13/13 (100%)
  translation   13/13 (100%)
  uncertainty   13/13 (100%)
  TOTAL 130/130 (100%)
```

Before/after: **20/130 (15%) -> 130/130 (100%)**, every category
13/13. No assertions were weakened and no eval strings are
special-cased; the wiring is general (see
`test/understanding-wiring.test.js` for varied examples).
`KNOWN_FAIL` is now empty and every per-category floor in the
test is 13, so any regression fails the summary test. Suite
result: 132 tests, 132 pass, 0 todo, 0 fail.

## How known-fails are handled

- Every failing sim id is listed in `KNOWN_FAIL` in the test file
  and registered as `node:test` `todo`. The assertion **still runs**
  and its failure (turns + actual reply) prints in the output, but
  the suite exits 0.
- The summary test asserts (a) per-category pass counts never drop
  below the `BASELINE` floors above — a regression in a passing sim
  fails the suite even though todos don't; (b) every failing sim is
  in `KNOWN_FAIL`; (c) every `KNOWN_FAIL` sim is still failing.
  So when an engine change fixes a sim, the summary test fails with
  "`<id>` now passes — remove it from KNOWN_FAIL" until the id is
  removed and the category floor is raised. That is the intended
  ratchet: floors only move up.
- Do not "fix" a red summary by weakening an expect regex or
  lowering a floor. If an assertion is genuinely wrong (ambiguous
  probe, more than one defensible answer), fix the probe and say so
  in the commit/PR description.

## Running

```sh
node --test test/comprehension-eval.test.js
```

The per-category table and failing sim ids print on every run.
Grep for `comprehension-eval:` for the summary, or check the exit
code / `ℹ fail 0` line. (At the original baseline 110 todo
failures also printed in full; there are currently none.)

## Extending

Add sims with the `S(category, id, turns, expect, { forbid,
constraint })` helper. Keep probes unambiguous (one defensible
answer), keep the setup turn self-contained (the answer must be
derivable from the conversation alone — no live facts, no dates
relative to real today), and prefer asserting the *content* of the
answer over its exact wording. New sims that fail go in
`KNOWN_FAIL` with the baseline table above updated; new sims that
pass raise their category floor.
