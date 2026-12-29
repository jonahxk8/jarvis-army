# JARVIS ARMY — Architecture

```
JARVIS ARMY
    │
    ▼
Unified Intelligence            src/intelligence.js (orchestration)
    │
    ├── Global Context Engine   server awareness / shared events /
    │                           active topics / community lore
    │                           src/lore.js, src/thread-state.js,
    │                           src/converse.js, src/activity.js
    │
    └── Individual Identities   personality / opinions / humor /
                                interests — per bot, never shared
                                src/personality.js, src/dialects.js,
                                src/entities.js, src/trends.js
    │
    ▼
Memory Engine                   short / long / episodic, relevance
                                retrieval, privacy + forget-me
                                src/memory-long.js,
                                src/people-memory.js, src/lore.js
    │
    ▼
Relationship Intelligence       per bot×user, multi-dimensional,
                                no transfer between bots
                                src/social.js, src/advanced.js,
                                src/people-memory.js
    │
    ▼
Conversational Reasoning        intent, references, sarcasm,
                                emotion, topic/thread tracking
                                src/intent.js, src/reference.js,
                                src/thread-state.js, src/emotion.js,
                                src/engine.js (perception)
    │
    ▼
Social Decision Engine          speak / silence / react, timing,
                                ownership, budgets, autonomy
                                src/directed.js, src/interact.js,
                                src/conversation-pacing.js,
                                src/activity.js, src/channels.js
    │
    ▼
Response Generation             local engine first; optional
                                free-LLM with structured context
                                src/engine.js, src/lines.js,
                                src/brain.js, src/context-package.js,
                                src/freestack.js, src/religion.js
    │
    ▼
Quality Evaluation              candidate ranking, anti-repeat,
                                safety/voice filters, learning
                                src/context-package.js (ranking),
                                src/safety.js, src/engine.js
                                (rankCandidates, recordEngineOutcome)
    │
    ▼
Discord                         mother-drive routing, send as the
                                acting bot, people-only pings
                                src/chat.js, src/index.js,
                                src/army.js, src/voice.js
```

## Principles

- **Shared infrastructure, separate identities.** Global context
  (server topics, lore, atmosphere) is shared; personality,
  opinions, relationships and per-user memory are per-bot and
  never transfer between bots.
- **One pipeline, no duplicated context processing.** A message
  is perceived once; intent/reference/emotion/relationship reads
  feed one context package (`src/context-package.js`) used by
  both local generation ranking and the optional free-LLM prompt.
- **Silence is a decision.** The social decision engine can
  choose silence/react-only; bots are comfortable doing nothing.
- **Quality gate before Discord.** Candidates are ranked for
  relevance, personality consistency, repetition and
  hallucinated memory; safety filters (slurs, grammar, voice)
  run at every send boundary.
- **Learning is bounded.** Outcome learning, personality drift
  and slang learning are clamped, reversible, owner-configured,
  and never learn harmful patterns. Learned slang is
  owner-reviewed before permanent use.
- **Free by default.** Local engine is the brain; external AI is
  explicit free-tier opt-in (`AI_MODE=free`), zero calls when off.
- **Privacy boundaries.** Sensitive content is never stored;
  receipts/memory log what people said/did, never sensitive
  attributes; forget-me wipes every layer.

## Ultimate tests

1. Recognizable bot without username (personality differentiation).
2. Remember after weeks (episodic + long memory callbacks).
3. Distinct individuals together (bot-to-bot disagreement,
   no duplicate/circular chains).
4. Silence when nothing to say (social decision engine).
