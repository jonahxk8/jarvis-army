# JARVIS ARMY — v3.5 Audit & Roadmap

Audit of v3.4.1 (`032003a`, 634 tests, 64 src modules ~49.5k lines,
52 test files ~14k lines). Written before v3.5 implementation.

## What exists and works (preserve)

- **Mother-drive routing** (`chat.js` ~5k lines): mother detects all
  guild chat, dispatches through the chosen army bot's own client;
  limited-intent bots still reply by name; exactly-once claims.
- **Local engine** (`engine.js`): perception → dialogue state →
  candidate generation → ranking, bounded learning, open loops.
  `lines.js` combinatorial bank (~2.83M replies), accuracy layer.
- **Intent/safety** (`intent.js`, `safety.js`): meaning-first reads
  for insults/accusations/identity/stance/appearance/farewell;
  profanity/slurs never topics, never output (hard filters at
  style/engine/brain/send/TTS boundaries).
- **Thread state** (`thread-state.js`): pending menu options,
  topic stack pivot/return, anti-repeat fingerprints.
- **Personalities**: 13 archetypes (incl. OVO, cuffem) × axes
  (humor/typing/dialect ×15/debate/greeting/vocab/warmth/chaos),
  seeded per bot, drift bounded, owner overrides.
- **Memory**: people-memory, memory-long (takes/jokes, decay,
  callbacks), lore graph, receipts, familiarity. Forget-me wipes.
- **Religion** (`religion.js`): Quran.com help/debate/defense,
  misconception bank, citations, mockery disengage.
- **Dashboard + users page**, channel blacklist/allowlist,
  ragebait, autonomous VC join, Discord-native actions
  (people-only pings), logging, backups, crash recovery, alerts.
- **Free stack** (`freestack.js`): AI off by default, zero calls
  with keys set unless `AI_MODE=free`; provider rotation, budgets.

## Weaknesses found

1. **Context loss**: reference resolution exists in engine but is
   shallow — "it/that/the other one" across a multi-turn decision
   (PC → 5080 → "worth it?") is not reliably resolved; entities
   aren't tracked as first-class thread objects with roles.
2. **Intent taxonomy gaps**: sarcasm, bragging, storytelling,
   flirting, advice, hypothetical, distress-vs-playful are
   partially or not classified; classification is mostly
   single-message, not contextual.
3. **Length straitjacket**: v3.1 voice rewrite capped most replies
   at 1–6 words. Right for greetings, wrong for discussion,
   serious, technical, story reactions. No explicit length policy.
4. **Personality convergence risk**: axes exist, but stance/worldview
   per bot is thin — same topic question can yield same framing
   with different seasoning. Identity dimensions (temperament,
   conflict style, social prefs, rhythm) not explicit.
5. **Memory retrieval**: callback logic is topic-return based;
   no unified relevance retrieval (semantic/recency/frequency/
   importance/relationship), no episodic future callbacks
   ("how'd that competition go?").
6. **Emotion**: sentiment exists, but no probabilistic emotion
   read; playful hostility vs genuine distress distinction is
   ad-hoc.
7. **Relationships**: familiarity tiers exist; trust/humor
   compatibility/shared experience dimensions don't.
8. **AI prompting**: context passed as loosely joined strings;
   no structured context package; single candidate, no ranking
   of AI candidates; hallucinated-memory guard is prompt-only.
9. **Bot-to-bot**: banter exists; opinion disagreement/callbacks
   between bots are shallow; loop prevention is budget-only.
10. **Voice**: ears route by name; text↔voice continuity of
    thread/personality is partial; interruption handling minimal.
11. **Docs drift**: README header still says v3.2.0 / 10 archetypes.
12. **Performance**: chat.js/dashboard.js monoliths; state JSON
    whole-file writes; retrieval scans unbounded-ish lists in
    places (caps exist but scoring is linear per call — fine at
    current scale, watch growth).

## Roadmap (priority order, functional after each phase)

- **P1 Conversational intelligence**: `reference.js` entity/
  pronoun resolution, contextual intent taxonomy, length policy,
  continuity (unanswered Qs, running jokes, natural end).
- **P2 Personality depth**: explicit identity dimensions, stance
  worldview, anti-convergence tests.
- **P3 Memory**: episodic events + due callbacks, relevance
  retrieval (local TF-IDF; embeddings rejected — no free/local
  model dependency justified at this scale, documented).
- **P4 Emotion/social**: probabilistic emotion read, playful vs
  distress, relationship dimensions.
- **P5 Natural conversation**: pacing/silence variation,
  bot-to-bot disagreement/callbacks within strict budgets.
- **P6 Voice**: thread continuity text↔voice, interruption,
  routing/timing polish.
- **P7 Optimization/testing**: conversational eval suite
  (20 categories, golden multi-turn, metrics), README refresh,
  state pruning checks.

## Standing constraints (unchanged)

Free AI only (local default, free opt-in, zero calls when off);
no quests/mini-games/duels/aura; DM replies only + owner health
alerts; people-only pings; religion help/debate preserved;
dashboard/users preserved; blacklist; ragebait/receipts with no
sensitive-attribute logging; not corny; mean with hard lines;
split replies coherent; owner controls preserved; kill switches;
backward-compatible migrations; no paid deps.
