# Changelog

All notable changes to jarvis-army. Versions before 3.7.0 are
summarized from the README release sections (the historical record);
3.7.0 is the first release with a dedicated changelog entry.
Nothing here claims live verification — see
`docs/AUDIT-ENTERPRISE.md` for what is and is not verified.

## 3.15.0 — server migration (invite-DM campaign, no kicks)

- Wrd-equivalent invite bot ported into the army: `!migrate`
  setinvite / setmessage (invite auto-appended) / preview /
  dry-run / startdm / stopdm / status (progress bar + ETA) /
  bots / log [sent|skipped|failed] / addbot / help, top-level
  `!setinvite` `!setmessage` `!startdm` `!stopdm` `!addbot`
  aliases, and `/migrate` slash subcommands. Army bots are the
  workers (addbot maps to /token add + /mybot add; tokens never
  travel in chat).
- Campaign: members chunked across worker bots in parallel,
  1 DM per 1.2s per bot, bots skipped, DMs-disabled = skipped
  (not failed), AbortController stopdm, pause/resume, persisted
  invite/message/stats/log in state.json; a restart pauses a
  running campaign for explicit resume/stop. NO kick or ban
  anywhere in the feature.
- Safeguards: bot owner or verified old-guild owner only
  (admins refused), dry-run preview by default sends nothing,
  real startdm needs the old server name typed exactly.
  Dashboard Migration page carries the same controls with live
  progress, ETA and log filter. New server whitelist
  auto-approves (recorded id / invite-code join match / manual
  approve) and gets the setup prompt on bot join.

## 3.14.0 — understanding deepening + voice signalling/speed fix

- Semantic intent retrieval (TF-IDF embeddings-lite, 632 examples /
  42 intents, held-out paraphrase top-1 86.9%), entity/relation/
  coreference/negation/quantifier/temporal understanding, knowledge
  base (278 entities, math word problems, logic, code concepts +
  output prediction, language detect + translation), multi-hop
  thread reasoning, uncertainty calibration, specific clarification,
  instruction constraints applied to final answers (local + AI).
  Comprehension eval 20/130 (15%) -> 130/130; see
  docs/COMPREHENSION-EVAL.md. AI prompt carries understanding summary.
- Voice: signalling-stuck connections destroy + fresh rejoin once,
  permission pre-check, close-code logging. Speed bug fixed:
  mastering resamples to 48kHz before asetrate (Piper 22050Hz was
  playing 2.18x fast); default rate 0.92, clamp 0.7-1.25, dashboard
  per-bot rate slider, longer pauses, duration guard.

## 3.13.0 — pristine voice quality

- Quality tiers (dashboard Voice picker / `!voice quality
  pristine|balanced|fast` / `TTS_QUALITY`, default pristine):
  pristine = Piper en_US-libritts-high (131MB) persistent worker
  (model loaded once; warm short line ~0.6-0.8s on shared vCPU),
  curated 24-speaker pool (objective scan of 904), prosody
  shaping, ffmpeg mastering (highpass/EQ/de-ess/compression/
  loudnorm -16 LUFS/limiter/48kHz wav). Balanced = medium +
  light mastering. Fast = medium, no mastering.
- Kokoro-82M evaluated and rejected for Railway CPU: int8
  measured RTF ~3.5 on shared vCPU (5.4s synth for 1.2s audio,
  109MB model + 27MB voices + ~198MB python env) vs Piper high
  persistent ~0.7s short line. Piper high spawn-per-line was
  1.5s — persistent worker is what makes pristine viable.
- Image +~131MB for the high model (total voice ~240MB).

## 3.12.0 — own speaking engine (Piper) + call-AI behaviors

- Local neural TTS: Piper binary (pinned rhasspy/piper
  2023.11.14-2, MIT, sha256-verified) + en_US-libritts_r-medium
  (75MB, 904 speakers) baked into the Docker image at build;
  per-bot seeded speaker, pitch/rate/energy shaping, LRU synth
  cache, text normalization (slang expansion, prosody).
  eSpeak NG fallback, Google fallback in auto mode.
  Dashboard Voice engine picker + `!voice engine own|google|auto`
  (persisted), `TTS_ENGINE`/`PIPER_BIN`/`PIPER_VOICES_DIR` env,
  doctor shows engine/voices. Image +~110MB; SKIP_PIPER=1 opts out.
- Sentence-by-sentence streaming synthesis (prefetch during
  playback), barge-in interruption (human speech cuts bots off,
  queued lines drop), backchannels while humans talk, thinking
  fillers, snappier 600ms endpointing.

## 3.11.0 — voice overhaul (DAVE E2EE)

- Root cause of silent VC / deaf ears: Discord made DAVE E2EE
  mandatory 2026-03-01; pinned @discordjs/voice ^0.18 on Node 20
  had no DAVE support. Upgraded @discordjs/voice ^0.19.2
  (@snazzah/davey), discord.js ^14.29.0, @discordjs/opus ^0.11.0,
  engines Node >=22.12, Dockerfile node:22.
- Join waits for Ready (DAVE handshake), daveEncryption always on,
  connection error/stateChange logging, boot dependency report.
- speakTracked stages queued/tts-fetched/connection-ready/playing/
  finished/error; dashboard Speak test awaits real playback and
  shows stages; !voicetest [label] command + catalog; !doctor
  voice stack line.
- TTS validation (non-audio rejected), ffmpeg shaping fallback,
  mute/deafen cleared for tests/ears, player idle-without-playing
  is an error not success.

## 3.10.0 — human engine deepening + human texture + free APIs

- Local engine: advice/story/debate/tease/hypothetical/follow-up/relay/multi-person discourse, venting/joke relevance, memory callbacks topic-gated with stance-flip lines, bot-to-bot chain caps, ambient silence in human-human convo.
- Human texture: casual lowercase fragments/contractions/splits/reaction-first, factual clean-but-casual, religion/support respectful; bot-ness detector in eval (rate 0.000).
- Free APIs (no key): weather, sunrise, joke, trivia, define, translate, crypto price, currency convert, wiki, facts, meme, advice, country, holidays; !apis list, dashboard Systems toggles, cached/rate-limited/timeout/fallback.
- Eval corpus expanded 414 -> 548 sims with anti-gaming relevance; harder corpus overall 0.668 relevance 0.542 (not comparable to 3.9.0 corpus), banned 0.

## 3.9.1 — unlimited AI replies (no artificial caps)

- Removed per-user (20/hr) and per-channel (60/hr) AI chat caps
  and the 15% budget-reserve gating. Directed AI replies now run
  until the provider's own free budget/rate limits say stop
  (then local fallback), subject only to channel anti-spam.
  Dashboard Free AI copy updated; toggles + `AI_MODE=off` hard
  off unchanged.

## 3.9.0 — local human dialogue engine + J2C lobby wait

- Discourse + planner/composer local engine primary; legacy
  template engine fallback only. Silence contract for ambient,
  clean factual answers, ack closure, template families banned,
  cross-bot anti-repeat, human-eval harness (414 sims).
- External J2C lobby: bots wait (bounded 5min), follow Bleed
  move to temp, stay; regression test included.

## 3.8.1 — dashboard Commands UI redo (buttons, no typing)

- Commands page: category tabs + command card grid
  (mobile-first, multi-column on wider screens), channel
  picker chips, search kept.
- Tap a card: bottom sheet with picker chips (bot/user/
  channel/voice/server/group with avatars), segmented
  options, steppers for counts, sliders for rate/pitch,
  known-value chips for text fields (system keys, event
  types, archetypes/dialects, presets, emoji, windows…),
  a tap-built `!group` builder, live command preview, big
  sticky Run. Free text only where genuinely free.
- Quick-action segmented toggles with live state on common
  cards; one-tap Run on no-option cards. State refreshes
  after every run so toggles stay truthful.
- Raw command box demoted to collapsed Advanced at bottom.
- Catalog, execution, confirm/secret safety unchanged.

## 3.8.0 — dashboard Commands page (every command runnable)

- New `src/command-catalog.js`: 81-entry catalog (all prefix
  commands + slash surface) with form fields; completeness is
  test-asserted against the `route()` switch and `!help` text.
- Dashboard Commands page (per-server scoped): search, group
  filter, per-command forms with bot/user/channel/server
  pickers, raw command input, output pane, confirm modal for
  destructive commands.
- Execution reuses real handlers: prefix commands run through
  `commands.js route()` with a captured-reply owner message in
  the selected channel; `/token` subcommands share the new
  `runTokenCommand()` with the slash handler (no duplicated
  logic). `runCommand`/`tokenBulk` actions validated in
  dashboard.js, routed via the adapter; server-side confirm
  gate + secret refusal + redacted audit log.

## 3.7.9 — multi-server voice + external J2C temp compatibility

- Root cause of bots joining then leaving a Bleed voicemaster
  temp ("1umk's channel") within a minute: external temps are
  not in `jtcTemps` and never on the voice allowlist, so the
  stay-after-move handler and the 60s autopilot sweep treated
  allowlist-miss as eviction. Also, all voice state was a
  single slot per bot, so VC activity in one server
  disconnected another.
- Voice singletons keyed bot x guild (`voiceKey`): connections,
  tracked channel/joinedAt, ears, TTS players/queues,
  mute/deafen, summoned intent, last-leave. `join` replaces
  only that guild's slot; `leave(client, reason, guildId)`
  scopes, no guild = all (quiet/sleep/owner-leave/kill).
  Dashboard occupants/`voiceStates`, voice-presence provider,
  host-bot lookup, autojoin/group/vc-social sweeps, JTC temps
  and cleanup are all per guild.
- External temps adopted (`externalTemps` in jtc.js) when a bot
  lands in one with a human present: never deleted by our JTC
  cleanup, never allowlist/empty-evicted while a human is
  there; summon/jvc/vcfollow/dashboard/chat join-vc may enter
  them. Blacklist + unapproved server still hard-refuse.
  Human counting unions channel.members + guild voice states
  so the temp owner never counts as absent.
- Join grace 2 min (`VC_JOIN_GRACE_MS`): no empty/disallowed/
  excess eviction inside it; own JTC temps younger than grace
  never cleaned up.
- Owner-summoned intent: external disconnect while a human is
  present rejoins once after 3s (`rejoinDecision`), second
  kick respected.
- Every VC leave logs a reason to events/logs (`vc-leave`
  with reason + channel + guild; `vc-disconnect`/`vc-rejoin`
  for external kicks). Fixed `bots.forEach(leave)` passing the
  array index as the reason.
- Tests: +5 (external temp human-present/adopted/blacklist,
  join grace, rejoin-once, two guilds simultaneous with
  scoped move/leave, young-temp cleanup grace). 907/907.

## 3.7.8 — join-to-create + stay after move + Live mobile actions

- External voice moves (mod drag, temp-channel shuffle) retarget
  tracked voice state, joinConfig and ears via
  `noteExternalVoiceMove` (pure `voiceMoveDecision`): the bot
  stays in the new channel, audio rejoins there, dashboard
  occupants/TTS follow. Only explicit disconnect/leave,
  empty-channel rules, blacklist/allowlist, unapproved server,
  or sleep ends the stay; duplicate move events are no-ops.
- JTC temp registry shared (`jtcTemps` in jtc.js): autopilot's
  disallowed-VC sweep now honors temp-inherits-lobby allowance
  and tracked (post-move) channels; temp cleanup only collects
  bots still inside the temp, never bots moved elsewhere.
  Per-server JTC settings (lobby/min/max/squad) already live on
  the dashboard Voice page; leader-first staggered joins and
  empty-temp cleanup unchanged.
- Live Chat mobile: message action bars no longer show on every
  message (touch CSS forced them visible, overlapping text).
  Desktop hover-only; touch tap shows one compact bar for that
  message, dismiss on scroll/other tap. Compose footer hint
  truncates on one line instead of wrapping.

## 3.7.7 — dashboard voice control

- Voice page: per-server voice channels + occupants, bot picker
  (one/group/all), vcJoin/vcLeave/vcState/vcSpeak actions
  (auth + CSRF, whitelist + voice blacklist gates, scoped own
  bots stay home), self-mute/deafen state kept across moves.

## 3.7.6 — Live Chat layout fix

- Fixed v3.7.5 Live Chat showing only the server-context card:
  the header is omitted on Live (server already named in the
  shell sidebar), #main stacks column-wise on Live/fullscreen,
  and the context bar can no longer stretch. Regression test
  renders Live at mobile width with an approved server selected.

## 3.7.5 — inviter DMs, setup army links, own bots, per-server dashboard

- Guild-join DMs go to the person who added the bot (audit log
  BOT_ADD executor, View Audit Log now in invite permissions)
  plus the guild owner, deduped, 1h claim per guild + person +
  kind. No audit permission/entry: guild-owner fallback as before.
- Setup DM/wizard (approved servers only, mother present) lists
  every army bot with name + id + OAuth invite link and per-bot
  Add buttons (max 2 rows; link list when many). Non-whitelisted
  servers get the access DM with no setup/OAuth links and instant
  leave as before; army-only joins never trigger setup.
- Bring your own bot: `/mybot add` (private modal, server
  owner/admin, approved servers) scopes a server's own bot token
  to that server only — encrypted at rest (refused without
  TOKENS_KEY), cap 5/server, `/mybot remove` deletes it, portal
  token reset kills it. Scoped bots leave any other server and
  never DM. Token-in-chat is deleted with a warning.
- Dashboard per-server pages: the server picker scopes Users,
  Chat, Takeover, Live, Voice, Groups, Settings and Logs to one
  server (All servers only on Overview/Servers and army-wide
  pages), selection + page persist across reloads, and a server
  header shows icon/name/members/whitelist status. Bots page
  marks in-this-server / own-bot badges with an in-server filter.

## 3.7.4 — random repeat mode

- Repeat styles: `twist` (default, as before), `exact` (verbatim),
  `random` (coin-flip exact/twist, random bot, random delay), `off`.
  `!repeat [global] mode <style> [rate]` per channel or army-wide;
  dashboard Chat page global toggle/style/rate slider + per-channel
  controls; config panel Repeat cycles styles. Safety unchanged:
  no pings/links/slurs/sensitive/commands/long messages.

## 3.7.3 — fuller access embed restored

- Access embed back to the fuller version: title "get the army",
  "the army only moves into approved servers.", owner avatar
  thumbnail, Discord Account / Discord Server / Access fields,
  Join Discord / Discord Acc / Add the bot buttons. Setup DM
  stays sleek (separate).
- Fixed literal markdown: the server invite is now a plain
  https://discord.gg/uhh URL — Discord does not render masked
  links whose label looks like a URL.

## 3.7.2 — sleek setup DM + instant leave

- Server-owner setup DM is now one small bleed embed (setup/help,
  3-line free-key steps, profile button) instead of a text wall.
- Instant leave (default on, dashboard toggle): bots DM the
  guild owner the access embed, then leave unapproved servers
  immediately on join. Pending records keep join-attempt counts;
  pre-approving a server ID on the Servers page makes a join
  stick. Grace-period auto-leave remains for instant-off.

## 3.7.1 — public Terms + Privacy pages

- `GET /terms` and `GET /privacy` serve public, unauthenticated
  Terms of Service / Privacy Policy pages for Discord app
  verification, from whichever server owns the public port
  (dashboard server when a token is set, health server
  otherwise). Content lives in `src/legal.js`;
  `docs/TERMS.md` / `docs/PRIVACY.md` are generated from the
  same source and kept in sync by test.

## 3.7.0 — multi-server, per-server keys, observability

### Multi-server
- The same army can serve multiple guilds with isolation between
  them: per-guild config/presets/groups, channel allow/blacklist,
  people memory, receipts, lore, long-term memory, progression and
  familiarity budgets, and panel scoping are keyed by guild
  (`test/multiserver.test.js`).
- Shared by design: the bot pool, personalities, and owner systems
  toggles. One process, one replica — guilds are isolated in data,
  not in process.

### Per-server free AI keys (`/aikey`)
- A guild owner/admin can bring their own free Groq/Gemini key so
  that server's AI turns run on **their** quota and daily budget
  (`ai-budget-guild-<id>.json`), not the army owner's.
- Keys are entered only through the private `/aikey set` modal —
  never paste a key in chat (pasted keys are deleted with a
  warning). `!aikey status|test|remove [groq|gemini]` manages it;
  status surfaces show booleans only, never key values.
- Keys persist in `DATA_DIR/guild-keys.json`, sealed with
  AES-256-GCM when `TOKENS_KEY` is set (same as bot tokens).
- **Share-my-key is OFF by default.** A guild without its own key
  stays on the local engine and cannot drain the owner's free
  quota. The owner can opt in via the dashboard
  (`systems.shareAiKey`); turning it on shares the owner's global
  free key — and its daily budget — with every guild the army is
  in. An exhausted/bad guild key falls back to local, never to the
  owner's key. `AI_MODE=off` remains a hard off for every stack,
  guild keys included.
- `!setup` walks a new server owner through invite, channels, and
  optional `/aikey set`.

### Media / attachments
- Attachment-aware turns: attachment-only messages are understood
  as "sent an attachment" (instead of silence/hello), attachment
  count/types feed reaction decisions (image reactions), and
  ambient chime-ins never fire on attachment-only messages.
- Honest limit: there is no vision model — bots do not see image
  contents. Media understanding beyond attachment awareness is
  not in this release.

### Observability & enterprise readiness
- Structured logs: entries carry `ts`, `severity`, `component`,
  `event`, and `correlationId` alongside the legacy
  `at/level/kind/bot/detail` shape (`!logs` and dashboard
  unchanged). Redaction extended (Gemini `AIza…`/`AQ.…` key shapes,
  Bearer headers, `KEY=value`, nested secret-named fields);
  content-named fields are omitted, length only.
- Metrics: bounded in-process counters + latency histograms
  (`metricsSnapshot()` in `src/logging.js`) — replies, quality-gate
  rejections, fallbacks, failures, backups auto-counted from log
  events; `alertMetrics()` counters view in `src/alerts.js`.
  Dashboard/doctor surfacing is not wired yet (see audit §9).
- `docs/AUDIT-ENTERPRISE.md`: full audit — dependency map, data
  flow, security, reliability, dashboard control inventory, QA
  inventory, risks, and defects flagged for follow-up.
- README: multi-server + `/aikey` setup, share-my-key warning,
  deploy/env/recovery/rollback/health-check sections.

### Known gaps carried into 3.7.0 (see audit §8/§10)
- `guild-keys.json` is not yet included in backups.
- Quality gate covers directed replies; ambient/banter paths rely
  on send-boundary sanitization only, and the gate fails open on
  exception.
- Backups live on the same volume as state (no off-box copy).

## 3.6.x — conversation simulation & hardening (summary)
- v3.6 conversation simulation/eval suites, free-stack budget
  accounting fixes (attempts vs used), dashboard live-chat and
  takeover refinements. (Summarized; no per-patch record kept.)

## 3.5.0 — unified intelligence
- Reference resolution, contextual intent taxonomy, length-by-
  situation, continuity, silence decisions; personality depth;
  short/long/episodic memory with due callbacks; emotion and
  per-bot×user relationships; structured context package with
  candidate ranking; intelligence eval suite. Audit:
  `docs/AUDIT-v3.5.md`, architecture: `docs/ARCHITECTURE.md`.
- v3.5.1: free AI auto-enables when a free key is pasted;
  `AI_MODE=off` hard off.

## 3.4.0 — dashboard overhaul + Discord-native + conversation state
- Professional dashboard (sidebar, server selector, users page,
  per-user controls, backups/alerts/logs/doctor), Discord-native
  actions (people-only pings, react/edit/delete-own/pin, VC),
  directed detection, persistent people profiles, conversation
  state (menus, topic stack, anti-repeat).

## 3.3.0 — comprehension engine overhaul
- Meaning-first intent/safety layer, topic engagement, religion
  help/debate via Quran.com API with embedded fallback, channel
  blacklist, autonomous VC join, greeting/welcome banks.

## 3.2.0 — memory, ears, schedules, resilience
- Long-term memory, free-AI polish + VC ears (Groq Whisper),
  per-bot schedules, crash recovery (at-most-once resume), health
  alerts (owner DM, rate-limited + digest), rotating backups with
  corrupt-state fallback, optional web dashboard.

## 3.1.0 — voice quality emergency pass
- Short-by-default replies, greeting/topic separation, delimiter
  guarantee, sparse current slang with dead-slang blocklist,
  112-case golden voice evaluation.

## 3.0.0 — twelve systems
- Realism, deep conversation, personality/emotion, social graph,
  activity engine, events, progression, conversation joining,
  voice life, content/trends, retention/onboarding, control/
  safety/analytics — each with a kill switch.
