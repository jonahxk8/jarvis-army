# JARVIS ARMY — Enterprise Readiness Audit (v3.7.0)

Scope: static audit of the working tree at v3.6.5 + in-progress
multi-server work (74 `src/` modules, ~63.8k lines; 73 test files
incl. `test/observability.test.js` added with this audit). Method:
source inspection + targeted greps + related test runs. **No live
Discord, Railway, or provider verification was performed** — every
claim below is "code does X", not "observed live". Anything not
verifiable from the tree is marked **INCOMPLETE**.

Verdict up front: the codebase is unusually defensive for its size
(bounded state, redaction layers, owner gates, fallbacks, 795+
`test()` cases). It is **not** enterprise-ready in the formal sense:
single process, single replica, JSON-file state, no CI gate proven
green on this tree (**INCOMPLETE**), no external metrics/alerting
pipeline, and several fail-open paths documented in §5/§8. It is
ready for its actual deployment model (one Railway service, one
owner, a handful of guilds) with the risks in §10 accepted.

## 1. Dependency map

### 1.1 Module layers (imports flow downward; cycles broken via
`alert-sink.js` registry and injected hooks)

| Layer | Modules | Role |
|---|---|---|
| Entry/wiring | `index.js` (1,655) | mother client, dashboard hooks, alerts, backup timers, shutdown |
| Transport | `army.js`, `voice.js`, `dashboard.js` (6,363), `dashboard-adapter.js`, `panel.js`, `commands.js` (4,049), `ui.js` | Discord clients, VC/TTS/STT, web UI, slash/prefix/panel |
| Routing | `chat.js` (5,062), `directed.js`, `interact.js`, `channels.js`, `conversation-pacing.js`, `takeover.js`, `live-chat.js`, `autopilot.js`, `alive.js`, `presence.js`, `schedule.js`, `vc-auto.js`, `jtc.js` | who speaks, where, when; budgets/cooldowns; proactive life |
| Cognition | `intelligence.js`, `context-package.js`, `emotion.js`, `intent.js`/`intents.js`, `reference.js`, `entities.js`, `reasoning.js`, `thread-state.js`, `converse.js`, `engine.js` (2,717), `brain.js` (1,862), `lines.js`/`lines-extra.js`, `human.js`, `greetings.js`, `dialects.js` | perception → context → candidate → rank → gate |
| Identity/memory | `personality.js`, `advanced.js`, `social.js`, `people-memory.js`, `memory-long.js`, `lore.js`, `receipts.js`, `progression.js`, `ragebait.js`, `names.js`, `voice-profile.js`, `trends.js`, `content.js`, `religion.js`, `games.js`, `pack.js`, `welcome.js`, `repeat.js`, `activity.js`, `v3.js`, `realism.js`, `speed.js` | per-bot identity, per-person/per-guild memory, systems |
| Platform | `core.js` (env/config/health/console log), `config.js`, `state.js`, `store.js`, `backup.js`, `recovery.js`, `logging.js`, `alerts.js`, `alert-sink.js`, `safety.js`, `util.js`, `freestack.js`, `guild-keys.js` | config, persistence, safety filters, AI provider stack |

Hot spots / blast radius: `chat.js`, `dashboard.js`, `commands.js`
together are ~15k lines and import 30–40 modules each. A defect in
`state.js`/`store.js`/`safety.js` affects every path. Pure-logic
modules (no imports: `alerts`, `channels`, `context-package`,
`conversation-pacing`, `dialects`, `discord-actions`, `emotion`,
`freestack`, `greetings`, `intents`, `interact`, `jtc`, `pack`,
`ragebait`, `recovery`, `reference`, `safety`, `schedule`, `speed`,
`takeover`, `ui`, `util`, `vc-auto`) are the testable core — good.

### 1.2 Data flow: message → reply

```
Discord gateway (mother + each army client; army.js registers
  MessageCreate per bot, mother also drives)
  → chat.js claimMessageForTreatment (sync check-and-set, exactly-once)
  → planFor: pool/awake/sleep, channel gate (allow/blacklist),
    wake/name-call parse, directed/ambient verdict, budgets reserved
  → reasoning.reasonTurn + intelligence.processTurn (intent, emotion,
    reference, pacing) → context-package.buildContextPackage
  → brain.thinkWithMeta: religion shortcut → free-AI stack for this
    guild (guild key > shared global if opted in > local) or local
    engine (engine.js candidates from lines.js, rankReplyCandidates)
  → reasoning.qualityGate (directed path only — §5)
  → chat.sendAsBot: gate re-check, sanitizeBotOutput, delimiter
    split, budget, typing delay, own-client send, noteBotMessage,
    alert success/failure accounting, logEvent('reply')
  → state mutations via saveState (400ms debounce) / flushState
```

Voice mirrors this: `voice.js` ears (STT) → name routing → same
brain → TTS (Google free default; ElevenLabs/OpenAI if keys set).

### 1.3 External dependencies & APIs

npm: `discord.js` ^14.16.3, `@discordjs/voice`, `@discordjs/opus`,
`prism-media`, `libsodium-wrappers`, `ffmpeg-static`,
`google-tts-api`, `dotenv`. Node ≥20. No database, no queue.

Network egress (all optional except Discord):
- Discord gateway + REST (mother + N army bot tokens).
- Groq `api.groq.com/openai/v1`, Gemini
  `generativelanguage.googleapis.com/v1beta/openai`, OpenRouter
  `openrouter.ai/api/v1`, or operator `LLM_BASE_URL` (freestack;
  20s `AbortSignal.timeout`, per-model daily budgets, rotation).
- Quran.com `api.quran.com/api/v4` (no key; cached, timeout,
  embedded-verse fallback).
- Google TTS (default), ElevenLabs / OpenAI TTS (paid, opt-in keys;
  **no fetch timeout — §8 defect D4**), STT endpoint (Groq Whisper
  default when free AI on; timeout present).
- Dashboard avatar/media URLs restricted to Discord CDN hosts.

### 1.4 State files (all under `DATA_DIR`, default `./data`)

| File | Owner | Contents | Sealed? | Backed up? |
|---|---|---|---|---|
| `state.json` | `state.js`/`store.js` | all runtime state (config, memory, systems, alerts, backups meta) | yes if `TOKENS_KEY` | yes |
| `tokens.json` | `store.js` | army bot tokens + records | yes if `TOKENS_KEY` | yes |
| `guild-keys.json` | `guild-keys.js` via store | per-guild Groq/Gemini keys | yes if `TOKENS_KEY` | **no — D2** |
| `ai-budget.json`, `ai-budget-guild-<id>.json` | `freestack.js` | daily AI attempt counters | no (counts only) | no (regenerable) |
| `events.jsonl` (+`.1`) | `logging.js` | structured events, 2MB rotate, 1 kept | redacted at write | no |
| `backups/<id>/…` + manifest | `backup.js` | raw-byte copies of state+tokens, keep 10, 6h + boot | as-on-disk | — |
| `*.corrupt-<ts>` | `store.js` | unreadable originals preserved aside | as-on-disk | — |

Writes are atomic (tmp + rename, mode 0600). `saveState` debounces
400ms; `flushState` is the synchronous path used before guarded
actions and on shutdown.

## 2. Unified intelligence interfaces & bounds

- `intelligence.processTurn(input)` → turn read (intent/emotion/
  reference/pacing/memory hooks); `evaluateCandidate(text, turn)`.
- `context-package.buildContextPackage / renderContextPackage /
  rankReplyCandidates / pickBestCandidate` — one structured context
  shared by local ranking and the optional LLM prompt; hallucinated-
  memory penalty in ranking.
- `conversation-pacing.pacingDecision / botToBotDecision /
  interruptionDecision / spokenShape` — speak/silence/react bounds.
- `emotion.readEmotion / responseGuidance`; `reasoning.reasonTurn /
  qualityGate`; `engine` candidate generation + `recordEngineOutcome`
  bounded learning.
- Bounds observed: per-channel/per-bot budgets (`BOT_BUDGET_PER_MIN`
  default 8), ambient cooldowns, claim-map pruning (`pruneMap` TTL +
  cap), memory/receipts/lore caps with decay/prune, personality
  drift clamped, slang learning owner-approved only, AI daily
  budgets per model (persisted), LLM timeout 20s, reply length caps
  by situation. **INCOMPLETE:** no single document enumerates every
  cap value; caps are per-module constants. A generated bounds
  inventory is recommended (§10 R6).

## 3. Conversational pipeline validation points

Validation that exists, in order:
1. Ingress: bot-author filtering, exactly-once claim, channel
   allow/blacklist gate (`gateAllows`), blacklist beats name-call.
2. Decision: directed/ambient verdict, sleep/schedule, user controls
   (ignore/favorite/target), light-touch greeting guard (only the
   addressed bot answers; no pile-on), budget reservation.
3. Generation: intent/safety reads (profanity/slurs never topics),
   candidate ranking with anti-repeat fingerprints (thread-state),
   `sanitizeBotOutput` in brain/engine.
4. **Quality gate** (`reasoning.qualityGate`): echo/paraphrase/
   pretend-understanding/not-addressing/false-action-claim/empty/
   delimiter checks; one regeneration, else clarification or silence.
5. Send boundary (`sendAsBot`): gate re-check (channel may have been
   blacklisted mid-generation), `sanitizeBotOutput`, `|||` split
   guarantee, budget, takeover pause, people-only mentions
   (`allowedMentions` parse:[] on clients; explicit user list only
   for ping actions).

**Known bypasses / gaps (by design or defect — coordinator to rule):**
- B1. Quality gate runs only on the directed `line()` path in
  `chat.js`. Ambient replies, banter/convo/chime/proactive/game/
  pack/welcome/repeat/announcement lines go through `sendAsBot`
  safety sanitization but **not** `qualityGate` anti-echo checks.
  Banter is line-bank generated (lower risk); ambient AI text is
  the exposure.
- B2. Quality gate is **fail-open**: wrapped in `try/catch {}` —
  a gate exception sends the ungated candidate. Deliberate
  ("gate never breaks chat") but must be a conscious risk accept.
- B3. `sendAsBot` logs the reply body (`detail: body.slice(0,120)`)
  and takeover-delete logs message text; receipt-callback logs the
  receipt. Bot-authored text, not user content, but it is content
  in `events.jsonl` + dashboard logs. `logging.js` now omits
  content-named fields; `detail` remains caller-trusted (D3).
- B4. Attachment-only messages become the literal text
  `sent an attachment` for the brain; attachment types are recorded
  for reactions. There is **no vision/media understanding** —
  media claims beyond attachment awareness are **INCOMPLETE**.

## 4. Security review

- **Tokens/env:** mother token + army tokens + provider keys from
  env/`tokens.json`; `TOKENS_KEY` seals store files AES-256-GCM
  (SHA-256-derived key, random IV, auth tag). Without it, plaintext
  at rest with a prod warning. Changing `TOKENS_KEY` makes the old
  store unreadable → preserved as `.corrupt-<ts>`, starts empty
  (documented in `.env.example`). Bootstrap tokens via env.
- **Per-server keys:** entered only via `/aikey set` modal (private);
  pasted-in-chat keys are detected, deleted, and warned
  (`commands.js`); status surfaces are boolean-only; validation
  errors never echo the key; provider errors scrubbed of the guild
  key; `shareAiKey` default **OFF** (other guilds stay local and
  cannot drain owner quota); exhausted guild key falls back local,
  never to owner key. Guild-key management requires guild owner or
  Administrator (`canManageGuildSetup`), not bot-owner-only — by
  design for multi-server.
- **Dashboard auth/CSRF:** off unless `DASHBOARD_TOKEN` (min 12
  chars enforced in `index.js` wiring); Bearer or HttpOnly
  SameSite=Strict session cookie (12h TTL); constant-time token
  compare (SHA-256 + `timingSafeEqual`); CSRF token required on
  writes (session-issued or Bearer-derived); login rate limit
  (10 failures/IP window → 429); 64KB body cap; security headers
  (CSP with nonce, frame DENY, nosniff, no-referrer, no-store,
  COOP). `/health` unauthenticated, returns only ok/stats shape.
  **INCOMPLETE:** no TLS in-process (relies on Railway/proxy);
  `DASHBOARD_SECURE_COOKIE` must be set behind a proxy or the
  session cookie may travel over HTTP if the domain allows it.
- **Permissions:** prefix/slash/panel control paths are owner-only
  (`OWNER_ID`) except `!setup`/`!aikey` (guild owner/admin, scoped
  to that guild's key). Army clients request privileged intents
  with tiered fallback (drop GuildMembers, then MessageContent)
  and alert on revocation. People-only pings enforced at client
  `allowedMentions` level plus takeover text validation + ping
  rate limiter.
- **Input validation:** dashboard settings patch + action params are
  allowlisted and type/range validated server-side (`dashboard.js`
  `ACTION_PARAMS`, validators); unknown params rejected. Avatar URLs
  CDN-restricted. Backup ids regex-validated; restore needs a
  5-minute confirm token. Guild ids shape-validated before use in
  budget filenames (path traversal closed; `storeFilePath` basenames).
- **Rate limits:** bot reply budget/min/channel, ambient cooldowns,
  takeover send/ping limiters, dashboard login limiter, AI daily
  budgets, alert DM limiter (1/issue/hour + digest). **Gap:** no
  general dashboard API rate limit beyond login (authenticated-only
  surface; acceptable, note it). Discord REST rate limits are left
  to discord.js.
- **Secrets in logs:** three redaction layers (console `core.log`,
  `logging.redact`, dashboard sanitizers) + alerts sanitizer.
  v3.7 extends `logging.redact`: Gemini `AIza…`/`AQ.…` shapes
  (previously missed — separator required), Bearer, `KEY=value`,
  nested secret-named keys, content-field omission. Remaining:
  `core.log` console redaction covers Discord-token shape only
  (D5); error messages from providers are truncated/scrubbed at
  most call sites but not uniformly (**INCOMPLETE** sweep).

## 5. Reliability

- **Fallback:** AI stack rotation on 429/401/timeout/empty → next
  model → local engine (always answers); religion API → embedded
  verses; STT/TTS failure → text path unaffected; intent-tier
  login fallback; corrupt state → newest readable backup → preserved-
  aside + empty start; dashboard adapter runtime-hook missing →
  explicit `{ok:false, error:'… not wired'}` (not silent).
- **Reconnect:** discord.js gateway resume is relied on; army spawn
  retries with backoff, disables bot on invalid token + owner alert.
  **INCOMPLETE:** no explicit watchdog for a silently-dead gateway
  session beyond health stats (`online>0`); a hung-but-connected
  client would still pass `/health`.
- **Shutdown:** SIGTERM/SIGINT drain — stop autopilot/alive, flush
  state, clear timers, kill army, close health/dashboard, exit 0.
  `unhandledRejection` logged, process kept alive (fail-operational;
  risk: masked corruption — accepted, note it). No
  `uncaughtException` handler (**INCOMPLETE**: default crash +
  Railway restart is the de-facto policy; state debounce may lose
  ≤400ms of mutations).
- **Backup/restore:** boot + 6h, keep 10, raw bytes (encrypted stays
  encrypted), manifest, validate-before-restore, confirm token,
  restore restarts process. Gaps: `guild-keys.json` not included
  (D2); backups live on the same volume as state (no off-box copy —
  volume loss = total loss; **INCOMPLETE** disaster recovery).
- **Timeouts:** LLM 20s, Quran fetch timeout, STT timeout, dashboard
  body cap; **missing** on ElevenLabs/OpenAI/Google TTS fetches (D4)
  and on some Discord fetches (discord.js defaults apply).
- **Idempotency:** exactly-once message claim (sync check-and-set);
  recovery sessions mark steps before/after send, at-most-once
  resume (possibly-landed step skipped, never repeated); alert
  issue keys dedupe; backup restore token single-purpose + TTL.
  Dashboard actions are **not** idempotency-keyed (double-click =
  double action; mitigated by UI confirmations on destructive ops).
- **Isolation (multi-server):** per-guild config/presets/groups,
  people memory/receipts/lore/memory-long keyed by guild, per-guild
  AI budget files, per-guild keys, panel scoping — covered by
  `test/multiserver.test.js` (19 cases). Shared by design: bot pool,
  personalities, owner systems toggles, `shareAiKey`. One process =
  one guild's crash loop can affect all guilds (no per-guild
  process isolation).

## 6. Dashboard control inventory (wired vs decorative)

Method: `ACTION_PARAMS` allowlist in `dashboard.js` (40 actions)
× client `act()/tkAct()` call sites × `dashboard-adapter.js`
`performAction` × runtime hooks in `index.js`.

- **Wired, state-only (adapter):** `quiet` (runtime hook preferred,
  state fallback), `alertsToggle`, `applyPreset`, `groupCreate/
  Delete/Leader/Member`, `trendAdd/Remove`, `slangApprove/Reject`,
  `memoryView`, `receiptsView`, `forgetUser`.
- **Wired, runtime hooks (index.js):** `wakeAll`, `convo`,
  `stopConvo`, `summon`, `say`, `pack`, `userDebate`, `userHype`,
  `userCompliment`, `backupNow`, `restoreBackup`, `alertsTest`,
  `aiTest`, `renameBot`, `pfpBot`, `addBot`, `removeBot`,
  `takeoverStart/Release/Feed/Send/Typing/React/Delete`,
  `mentionSearch`, `liveFeed`.
- **Settings patch surface:** validated per-field (bots, channels,
  guilds, systems incl. `shareAiKey`, features) — wired through
  adapter `updateSettings`.
- **Decorative/dead:** none found among allowlisted actions — every
  allowlisted action has an adapter case or runtime hook, and every
  client call site names an allowlisted action. Client shows
  "not wired up" toast only on server `{ok:false}`. **INCOMPLETE:**
  per-control live verification (clicking every toggle against a
  real guild) was not performed; wiring is proven statically +
  `dashboard.test.js`/`dashboard-client.test.js`, not live.
- Note: `dashboard-adapter.js` hardcodes version fallback `'3.6.5'`
  (D1) — dashboard may display a stale version when
  `npm_package_version` is unset.

## 7. QA inventory

72 pre-existing test files, 795 `test()` cases (counted statically;
some files loop golden cases inside one `test()`, so executed
assertions are far higher — e.g. voice-golden 112 cases,
comprehension-golden, conversation-eval). By category:

| Category | Files | test() |
|---|---|---|
| Conversation/engine/intelligence | accuracy, comprehension-golden, context-package, conversation-*, converse, directed, engine, human, identity-honesty, intelligence-eval, interact, name-wake, overhaul, reasoning-gate, thread-state, unreadable-asks, voice-golden, corny | ~190 |
| Memory/people/social | memory-*, people-memory, receipts-logging, realism-lore, social, advanced, emotion, personality* (4), names | ~150 |
| Multi-server/keys/setup | multiserver, guild-keys, setup-aikey, channels-leader, config, ai-chat-routing, freestack | ~85 |
| Dashboard/panel/ui | dashboard, dashboard-client, integration-panel, ui | ~35 |
| Ops/reliability | alerts-backup, recovery, store-brain, takeover, live-chat, schedule, presence, vc-auto, jtc, discord-actions | ~130 |
| Voice | voice-ears, voice-profile | ~35 |
| Systems/content | activity-events, games, greetings, lines, pack, progression, ragebait, religion*, speed, v3, welcome-repeat, util, integration-* | ~170 |

CI: `.github/workflows/ci.yml` exists; `npm test` = `node --test`,
`npm run lint` = `node --check` over src+test. **INCOMPLETE:** full
suite result on this exact tree and CI status were not verified in
this audit (parallel builders active); related suites run for this
change are listed in the delivery report. No coverage tooling, no
load/soak test, no live-Discord smoke in CI (by design — tokens).

## 8. Defects found (outside this change's file ownership — for coordinator)

Status update (enterprise-hardening pass, 2026-12-29; statuses
checked against the working tree, parallel builders active):

- D1. **FIXED.** `src/dashboard-adapter.js` version fallback
  `'3.6.5'` → `'3.7.0'` (one-line sed; dashboard-adapter otherwise
  untouched by this pass).
- D2. **FIXED in tree** (not this pass): `src/backup.js`
  `BACKUP_FILES` now includes `guild-keys.json`. Corrupt-recovery
  coverage for that file still to be confirmed by coordinator.
- D3. **PARTIAL.** `brain.js` receipt-callback log now carries
  ids/length only (`detail: len=<n>` + user/guild id fields).
  Still open for coordinator (chat/index owned by parallel
  builder): `chat.js` reply `detail: body.slice(0, 120)` and
  `index.js` takeover-delete message text — reduce both to
  ids/length (e.g. `len=` + message/channel id).
- D4. **FIXED.** `src/voice.js` `fetchTts()` wraps all three TTS
  provider fetches (ElevenLabs/OpenAI/Google) with
  `AbortSignal.timeout(TTS_FETCH_TIMEOUT_MS = 15s)`; caller signal
  respected, invalid timeout falls back to the default.
  `test/enterprise-hardening.test.js`.
- D5. **FIXED.** `src/core.js` `redactConsole()` extends console
  redaction to `AIza…`/`AQ.…`/`gsk_`/`sk-`/`ghp_`/`xox*` shapes,
  Bearer credentials, and secret-named `KEY=value` assignments —
  parity with `logging.js`. Same test file.
- D6. **OPEN** (dashboard owned by parallel builder):
  `src/dashboard.js` sanitizer regex
  `(sk|gsk|AIza|ghp|xox[bap])[-_]` still requires a separator, so
  `AIzaSy…` slips through, and `AQ.…` is absent. Fix: mirror the
  `logging.js`/`core.js` patterns.
- D7. README header still says v3.5.0 / archetype counts drift
  (fixed for version in this change; full drift sweep **INCOMPLETE**).

### Recommendation section — placeholder for coordinator

<!-- COORDINATOR: fold §10 R1–R7 disposition here once D3 (chat/
index) and D6 (dashboard) land and the access/whitelist/invite
work is merged. Suggested shape: one line per R-item —
done / accepted-risk / deferred with owner + date — plus the
verification path pointer (docs/VERIFICATION.md) and the
full-suite + CI green proof for the release. -->

## 9. Observability (this change)

- `src/logging.js`: structured entries (`ts`, `severity`,
  `component`, `event`, `correlationId`) backward-compatible with
  `!logs`/dashboard; extended redaction; content-field omission;
  bounded counters + latency histograms; `metricsSnapshot()`
  exportable for dashboard/doctor; auto-counters for replies,
  quality-gate rejections, fallbacks, failures, backups.
- `src/alerts.js`: `alertMetrics(state)` counters-only view.
- **INCOMPLETE wiring:** dashboard/doctor do not yet surface
  `metricsSnapshot()`/`alertMetrics()` (adapter/index outside
  ownership); correlation ids are generated per entry until callers
  thread one id per turn; no external sink (metrics die on restart,
  `events.jsonl` is the durable record).

## 10. Risks & recommendations (priority order)

- R1. Back up `guild-keys.json` (D2) before inviting other servers.
- R2. Decide B1/B2 consciously: extend quality gate to ambient AI
  replies or document acceptance; count gate exceptions (fail-open
  should at least be visible in metrics).
- R3. Off-volume backup copy (Railway volume snapshot/export) —
  current backups share fate with state.
- R4. TTS timeouts (D4) + console redaction parity (D5) done;
  dashboard sanitizer parity (D6) remains.
- R5. Surface metrics in dashboard/doctor; thread correlation ids
  from `planFor` through brain/send.
- R6. Generated bounds/caps inventory; full-suite + CI green proof
  per release; live smoke checklist executed and recorded.
- R7. Set `TOKENS_KEY` + `DASHBOARD_SECURE_COOKIE=1` in prod;
  treat dashboard token as full-compromise credential (it is:
  add/remove bots, say-as-bot, restore backups).
