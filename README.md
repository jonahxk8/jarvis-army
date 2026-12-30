# jarvis-army

**v3.15.0** — one "mother" Discord bot that commands a pool of other
bots: the army. Every army bot runs the JARVIS persona
(`persona/jarvis.md`) — normal group-chat voice, not a butler — with
its own label, voice pitch, and a real personality (one of 12
archetypes incl. OVO/cuffem, deep identity axes, dialect, jittered per bot), so they read as different people
rather than clones with different tails. They reply to users, join
conversations already happening, banter with each other, join voice,
listen, talk back, react, and follow you between channels. You
control all of it; nobody else can.

**Runs 100% free. No AI keys needed — AI is OFF by default.**
The built-in local engine (below) is THE brain: a combinatorial
line bank — 60 categories, 2,023 cores, 47 openers, 34 tails —
**~2.83 million reachable unique replies per personality agent**
(2,827,935 by `combinatorialSpace()` in `src/lines.js`, proven by
test; each archetype styles that space differently), plus an
accuracy layer that reads intent, sentiment, negation ("i dont
like X" ≠ "i like X"), question type, topic, slang abbreviations
(wyd/hbu/ngl/omw…), and niche/trend vocabulary before answering.
Pasting a free key (`GROQ_API_KEY` etc.) **auto-enables** the
free-tier AI stack (see below); `AI_MODE=off` is a hard off with
zero AI calls even with keys set. Casual turns stay on the local
engine either way. Voice ears (STT) follow the same rule; TTS is
free Google by default.

Voice rule, hard: dry, short, lowercase-ish, a little mean, funny
because understated and specific. No brand-account energy, no
motivational poster lines, no forced meme-speak, no emoji spam.
`test/corny.test.js` audits every line bank against that rule.

## What's new in v3.15.0 — server migration (invite-DM campaign)

- **Move a server without kicking anyone:** `!migrate setinvite
  <invite>`, `!migrate setmessage <msg>` (invite auto-appended;
  `{invite}` `{server}` `{user}` placeholders), `!migrate
  preview` / `dry-run` (sends nothing), then `!migrate startdm
  --confirm "<exact old server name>"` DMs every human the new
  invite. Wrd-style verbs also work top-level (`!setinvite`,
  `!setmessage`, `!startdm`, `!stopdm`, `!addbot`) and as
  `/migrate` slash subcommands.
- **Army bots are the workers:** members are chunked across the
  bots in the old server and DMed in parallel, 1 DM per 1.2s
  per bot; bots are skipped and DMs-disabled counts as skipped,
  not failed. `!migrate status` shows a progress bar + ETA,
  `bots` lists workers, `log [sent|skipped|failed]` filters
  outcomes, `stopdm` aborts instantly, pause/resume work, and
  invite/message/stats/log persist across restarts (a running
  campaign comes back paused, never auto-resumed). `addbot`
  maps to the existing private flows: `/token add` (army) or
  `/mybot add` (server owner's own bot) — never paste a token
  in chat.
- **Safeguards:** bot owner or the verified owner of the old
  server only (admins refused); dry-run is the default shape;
  real sends need the server name typed exactly. The dashboard
  **Migration** page has the same controls with live progress
  and log filter. The new server is whitelist auto-approved
  (invite resolution, join match, or manual approve) and gets
  the setup prompt when the bots join. There is no kick or ban
  anywhere in this feature.

## What's new in v3.9.0 — actual local human engine

- **New local brain:** discourse understanding (speech acts,
  entities, stance, emotion, thread/stale-topic expiry) feeding a
  response planner (answer/ack/react/ask/disagree/support/silence)
  and compositional generation from 1,100+ human-written fragments
  (`src/discourse.js`, `src/composer.js`, `src/human-engine.js`).
  Template dialog ("mixed on X", "X is whatever", "X? explain")
  is banned at generation and in the legacy banks.
- Factual answers ship clean and single-part (curated facts +
  arithmetic locally; AI factual replies collapsed, no tails).
  Acks close threads short. Ambient bots stay silent on factual
  Q&A/acks instead of chiming in. Cross-bot anti-repeat via
  shared recent-line fingerprints.
- Eval harness: 414 multi-turn sims scored relevance/humanness/
  repetition (`test/human-eval.test.js`).
- VC: bots wait in external join-to-create lobbies (Bleed) and
  follow the move to the temp channel instead of leaving.

## What's new in v3.8.1 — Commands page, no typing

- **Commands page redo:** category tabs (Pool / Chat / Voice /
  Bots / Config / People / Access / System) over a grid of
  command cards. Tap a card and a bottom sheet opens with
  picker chips (bot / user / channel / server, with avatars),
  segmented toggles, steppers and sliders — typing only for
  genuinely free text (say words, a new name, a pasted token).
  A live preview shows the exact command line before Run.
- **Quick toggles on cards:** common on/off and mode commands
  (interact, autochat, vibe, speed, repeat, presence, sleep,
  ragebait, alerts, activity, welcome, vcjoin…) show their
  current state and run with one tap; no-option commands get a
  Run button right on the card. Channel is picked from chips.
- The raw command box is demoted to a collapsed
  "Advanced" section at the bottom. Search stays.

## What's new in v3.8.0 — every command in the dashboard

- **Commands page:** searchable catalog of every owner command
  (all `!` prefix commands plus `/token`, `/config`, `/setup`,
  `/aikey`, `/mybot`), grouped, each with a form (bot / server /
  channel / user pickers, selects, text) and a Run button.
  Plus a raw command box. Commands run as the owner in the
  selected server/channel through the same handlers as Discord;
  replies show on the page, bot actions happen in the channel.
- **Safety:** dashboard auth + CSRF as everywhere; destructive
  commands (`!quiet`, `!reset`, `!token remove/nuke`,
  `!backup restore`, whitelist deny/remove, group/preset delete,
  `!mybot remove`, `!channels clear`) need a confirm modal and
  the server refuses them without the confirm flag. Bot tokens
  never travel in a command line — `/token add`/`bulk` use the
  dedicated secret forms; token-shaped raw input is refused.
  Every run is audit-logged (redacted).

## What's new in v3.7.9 — multi-server voice + external J2C temps

- **Voice is per bot x per server:** connections, tracked
  channel, ears, TTS player/queue, mute/deafen and dashboard
  occupants are all keyed by guild. A bot can sit in a VC in
  server A and server B at once; joining, moving, leaving or
  empty-channel rules in one never touch the other. (Before,
  one slot per bot meant joining B disconnected A.)
- **Someone else's join-to-create temp works** (Bleed
  voicemaster "1umk's channel" etc.): external temps are adopted
  when a bot lands in one with a human present. Our JTC cleanup
  never deletes them, and allowlist-miss / empty rules never
  evict a bot from them while a human is there. Owner summon
  (`!summon`, `!jvc`, vcfollow, dashboard, "join vc") can bring
  bots into them; blacklist and unapproved servers still refuse.
- **Join grace:** no empty/disallowed eviction in the first
  2 minutes after a bot lands in a VC, and our own JTC temps
  younger than that are never cleaned up (owner mid-move).
- **Kicked bots rejoin once:** if an external system
  disconnects an owner-summoned bot while a human is still
  there, it rejoins once after 3s; a second kick is respected.
- **Every VC leave logs its reason** (`!logs` / dashboard
  Logs): `blacklisted`, `channel-not-allowed`, `empty-vc`,
  `jtc-temp-empty`, `removed-from-voice` (external kick),
  `dashboard-leave`, `sleep`, `quiet`, etc.
- **Bleed voicemaster settings that still kick bots:** locking
  the temp (`voicemaster lock` / deny Connect for @everyone),
  a user limit at/below current occupants, hiding/ghosting the
  channel from the bot roles, or the temp owner disconnecting
  members. If bots keep getting kicked, check the temp's
  permission overwrites for the army roles (Connect + View
  Channel) and raise/remove the user limit; the rejoin-once
  above covers a single accidental kick, not a locked channel.

## What's new in v3.7.8 — join-to-create + stay after move + Live mobile

- **Bots stay when moved:** drag a bot to another VC (or a
  join-to-create temp) and it stays there — tracked channel,
  ears, TTS and dashboard occupants follow the move, no
  leave/rejoin loop. Only an explicit disconnect, explicit
  leave, empty-channel rules, blacklist/allowlist, unapproved
  server, or sleep ends the stay.
- **Join-to-create, per server:** lobby, squad size and squad
  (leader first, followers staggered) are set per server in
  the dashboard Voice page or `!jtc`; temp channels clean up
  when the last human leaves, and cleanup never yanks a bot a
  mod already moved elsewhere.
- **Live Chat mobile decluttered:** action bars appear on hover
  (desktop) or tap of one message (touch), never on every
  message; compose hint stays on one line.

## What's new in v3.7.7 — dashboard voice control

- **Voice page controls the army in VC:** per-server voice
  channels with who's in them, pick one bot / a group / all,
  Join / move here, Leave, mute/deafen toggles, and a speak
  test. Whitelist + channel blacklist always respected.

## What's new in v3.7.6 — Live Chat layout fix

- **Live Chat renders again on mobile/desktop:** the per-server
  context header no longer sits beside the full-height Discord
  shell (it stretched over the whole screen in v3.7.5). Live
  names the server in its own sidebar; other scoped pages keep
  the compact header.

## What's new in v3.7.5 — inviter DMs, setup links, own bots

- **Join DMs reach the inviter:** setup/access DMs go to whoever
  added the bot (audit log BOT_ADD; View Audit Log is in the
  invite permissions now — existing bots may need it granted on
  their role) plus the guild owner, deduped, 1h claim per
  guild + person. No audit access = owner-only, as before.
- **Setup carries the army:** approved servers (mother present)
  get every army bot's name + id + OAuth Add link/button in the
  setup DM and `!setup`/`/setup` wizard. Non-whitelisted servers
  get the access DM with no setup/OAuth links and instant leave;
  army-only joins never trigger setup.
- **Bring your own bot:** server owner/admins run `/mybot add`
  and paste their bot token in the private box. It joins the
  army in **that server only** (leaves anywhere else, never
  DMs), stored encrypted (refused unless `TOKENS_KEY` is set),
  cap 5/server, `/mybot remove` deletes the token; resetting it
  in the developer portal kills it instantly. A token is full
  control of that bot — never paste one in chat (deleted +
  warned if you do).
- **Dashboard per-server pages:** the picker scopes Users, Chat,
  Takeover, Live, Voice, Groups, Settings and Logs to one server
  (All servers only where it makes sense), persists across
  reloads, and shows a server header (icon/name/members/
  whitelist status).

## What's new in v3.7.0 — multi-server + per-server keys

The army can now serve **multiple servers** with data isolation
between them (per-guild config/presets/groups, channel lists,
people memory, receipts, lore, progression), and each server can
bring its **own free AI key** so its AI turns run on its own quota:

- **Server owners/admins:** run `!setup` for the walkthrough, then
  `/aikey set` and paste a free Groq (console.groq.com/keys) or
  Gemini key into the **private box** that opens. Never paste a
  key in chat — pasted keys get deleted with a warning.
  `!aikey status|test|remove [groq|gemini]` manages it. No key =
  local engine, bots still talk, 100% free.
- **Army owner — share-my-key is OFF by default, keep it that way
  unless you mean it.** With it off, a server without its own key
  stays local and cannot drain your free quota. The dashboard
  toggle (`shareAiKey`) shares your global key *and its daily
  budget* with every server the army is in. A server's exhausted
  or bad key falls back to local — never to your key.
  `AI_MODE=off` is still a hard off for everything, guild keys
  included.
- **Server access (whitelist) + invite links:** unapproved
  servers lose the bots **instantly** (default on): the guild
  owner gets the access DM first, then mother + army leave.
  The pending record (with join-attempt count) stays on the
  dashboard **Servers** page — approve it, or pre-approve a
  server ID before any join, and the next join sticks. Servers
  the army was already in when this shipped were auto-approved
  on first boot, and servers the bot owner owns always pass.
  Approve/deny/remove on the Servers page or with
  `!whitelist list|approve|deny|remove [guildId]`. Turning
  instant leave off restores silent-pending, with optional
  grace-period auto-leave. Asking a bot "how do I add
  this bot" gets the access embed (owner profile + server +
  mother invite buttons); the dashboard **Invite** page has
  copyable per-bot invite links (mother first, then the army).
- **Attachments:** attachment-only messages are read as "sent an
  attachment" and image posts can draw reactions. Bots do **not**
  see image contents (no vision model) — don't expect commentary
  on what's in a picture.
- **Observability:** structured logs (severity/component/event/
  correlation id) behind `!logs` + dashboard, extended secret
  redaction, in-process metrics counters. Full audit:
  `docs/AUDIT-ENTERPRISE.md`; release history: `CHANGELOG.md`.

## What's new in v3.2.0

Memory, ears, schedules, and not dying silently:

- **Long-term memory** (`src/memory-long.js`): people's takes,
  inside jokes, and running bits kept for weeks, decayed by
  relevance (recency × references), called back sparingly when a
  topic returns. Support/venting turns record nothing, sensitive
  content is refused, `jarvis forget me` wipes it, owner reads it
  with `!memory @user`.
- **Free-AI polish + VC ears**: sharper factual/debate answers on
  the free stack (below), and bots in VC hear you (Groq Whisper,
  free tier), route by name-call — "zo you there" gets zo answering
  in zo's own TTS voice — with echo guards so bots never transcribe
  themselves. `!listen <bot>|all|off|<bot> off`.
- **Per-bot schedules** (`!schedule <bot> 18-2`): on-duty windows
  on top of sleep windows. Off-duty bots read as asleep, the
  night-watch guard drafts one only if *every* bot is off duty
  (`!schedule guard off` disables even that), and you calling an
  off-duty bot by name still gets a real reply.
- **Crash recovery**: pack/debate/game/convo snapshot their line
  plan and mark each step before/after sending. A restart resumes
  the remaining lines (at-most-once — a step that may have landed
  is skipped, never repeated); stale sessions get one dry close
  line instead of resuming a dead bit.
- **Health alerts** (`!alerts on|off|test|status`): the one
  exception to DM-replies-only — mother DMs *you* when a bot dies,
  a token/intent breaks, sends keep failing, state corrupts, or a
  backup fails. Max 1 DM per issue per hour, the rest digest.
- **Backups** (`!backup now|list|restore <id>|confirm <token>|cancel`):
  rotating snapshots of `state.json` + `tokens.json` (raw bytes —
  encrypted stays encrypted) on boot + every 6h, keeping 10.
  Corrupt state auto-falls-back to the newest readable backup.
  Restore needs a confirm token and restarts the process.
- **Web dashboard** (optional, `DASHBOARD_TOKEN`): clean dark
  single page + JSON API mirroring the `/config` panel categories.
  Off unless the token is set; see Dashboard below.

## What's new in v3.1.0

Voice quality emergency pass, from live screenshots where replies
were corny/AI-like ("Hey zo" got a debate take on the topic
"hey", `|||` split markers leaked into chat, an unaddressed bot
piled onto a greeting, slang in every line):

- **Short by default**: most replies 1-6 words, mirroring the
  input's energy/length. Greeting -> greeting ("yo", "wsg",
  "what"), name-only -> "yeah?", question -> answer first.
- **Greeting/function words are never topics**, and unmentioned
  trends/niches/dialogue topics never inject into social turns.
- **Delimiter guarantee**: `|||` always splits into separate
  messages or is stripped at every send boundary (chat, banter,
  games, pack, welcome, activity, converse, repeat, commands).
- **Named bot answers greetings**; unaddressed bots don't pile
  on, and a 90s backoff follows a greeting answer.
- **Slang sparse and current** (cooked, crash out, twin, unc,
  chopped, tuff, glazing, clanker — one token max, usually
  none). Dead sincere slang (rizz, mid, slay, bet, no cap,
  based, bruh, sheesh, bussin, cheugy, demure, periodt) and
  formulaic templates ("holds up", "is solid", "situation right
  now", "talk rn is wild") are blocklisted in tests.
- Opener/tail seasoning cut from ~45-90%/~30-80% to ~10-25%/
  ~5-20%; question-backs rare; insults get short clapbacks,
  compliments short appreciation, never neutral "hmm".
- `test/voice-golden.test.js`: 112-case golden evaluation set
  (screenshot cases first) asserting category, length caps,
  no delimiter, no dead slang, no topic hallucination.

## What's new in v3.0.0

Twelve phases on top of the v2 chat overhaul, each with its own
kill switch (`!systems`, panel **Systems** page):

1. **Realism** — per-personality typing speed/splits, occasional
   self-corrected typos, read delays, react-then-reply, rare
   self-edits, a social battery that drains and recharges, and
   night-owl/early-bird activity rhythms.
2. **Deep conversation** — a bounded topic/lore graph per channel
   and person: who holds which take, running jokes, notable
   events, days-later callbacks, follow-up question chains, story
   continuity.
3. **Personality & emotion** — 10 archetypes with numeric traits
   (slang/profanity/mean/energy/emoji/opinion), typing styles,
   humor styles, banter roles, catchphrases; decaying moods with
   causes; drift from experience, clamped so a bot stays itself.
4. **Social graph** — bot-to-bot relationships (affinity/rivalry
   from actual interactions), per-bot familiarity with people
   (stranger/regular/close), defend/roast-target choices that
   follow the graph.
5. **Activity engine** — reads the room (dead/quiet/active/
   popping/vc-live) and, only when chat is actually quiet, drops
   one intervention: a question, debate, poll, story, roast,
   trend topic, hot take, VC invite, would-you-rather, trivia,
   or welcome-back. Global + per-kind cooldowns, and it learns
   which kinds wake *this* server up. Humans talking = bots
   mostly shut up.
6. **Events** — scheduled, toggleable, min-humans-gated: daily
   question, trivia night, roast tournament, debate league,
   would-you-rather marathon, bot-of-the-week vote, chaos hour.
   Dry announcements and recaps, never a hype routine.
7. **Progression** — XP, levels, titles, **clout** (the only
   points currency), daily streaks with milestone bonuses,
   achievements/badges, profile cards, leaderboards. Anti-farm
   daily caps per source; one toggle turns it all into a no-op.
8. **Conversation joining & debate participation** — bots read an
   ongoing human thread and join only when it helps: referencing
   the actual topic or a real person's point, holding a consistent
   side, rebutting specific points, conceding small ones, dropping
   it when it gets personal or the humans leave. Bots back off
   when they'd be more than ~40% of recent messages.
9. **Voice life** — VC greetings/farewells/silence-breakers,
   soundboard bits for TTS, group join-to-create with a leader
   (below), presence/sleep that matches what a bot is doing.
10. **Content & trends** — meme-of-the-day formats, per-niche hot
    takes, discussion prompts (trend/niche/season aware),
    seasonal lines, owner-added trends the bots weave in.
11. **Retention & onboarding, in-server only** — new-member stages
    (day 1 / day 3 / week 1), welcome-backs, member/message
    milestones, quiet-member re-engagement lines in channel.
    Bots reply to DMs; they never start one.
12. **Control, safety & analytics** — channel allowlist, group
    leaders, per-system kill switches, presets, `!engine` /
    `!activity` / `!systems` readouts, and the anti-corny audit
    over every bank.

Plus the **advanced layer** underneath: personality drift,
relationships, familiarity, server slang learning (candidates
only — the owner approves before a phrase is adopted), moods,
deterministic daily bot goals, and compressed per-channel memory.
Everything is bounded and pruned so `state.json` can't grow
without limit.

## The built-in brain (honest version)

It is **not an LLM** and doesn't pretend to be. It's a local
engine — deterministic, testable, zero network calls — that
perceives, decides, generates candidates, ranks them, and
delivers like a person:

1. **Perception** — intent, sentiment, negation, question type,
   topic and reference resolution, slang/abbreviation expansion,
   niche vocabulary, who is being addressed, venting vs bragging
   vs advice vs a fact question it shouldn't bluff on.
2. **Dialogue state** — per-channel rolling context with decaying
   topics, per-user threads, open loops (unanswered questions,
   live debates, story beats, follow-ups due), channel vibe,
   who spoke last, message budget and cooldowns.
3. **Candidate generation** — several possible replies, not one:
   line-bank cores for the read intent, topic/niche takes,
   callbacks from channel/people memory, debate/entry lines,
   personality-styled variants. The bank is combinatorial
   (opener × core × tail × styling), which is where the ~2.93M
   reachable replies per personality agent come from.
4. **Ranking** — candidates are scored on intent/sentiment fit
   (venting gets support, never a roast), topic relevance,
   personality fit, novelty (no-repeat windows), relationship/
   familiarity tone, and hard filters: anti-corny blocklist,
   safety lines, budget. Best candidate wins; ties break seeded,
   so behavior is reproducible in tests.
5. **Delivery** — typing delay scaled by personality and
   `!speed`, sometimes two short messages, an occasional fitting
   reaction first, split/typo/self-edit realism. Pacing only —
   budget and cooldowns always apply.

**Retrieval** over memory is TF-IDF-ish keyword weighting over
bounded stores (channel topics/takes/jokes/events, people
snippets, lore) — no embeddings, no vector DB, nothing leaves
the box. It exists so a bot can say "u still on that ranked
take?" three days later, not to build a dossier: sensitive info
is refused at the door (see Privacy).

**Learning loop** is small, bounded, and local: intervention
outcomes (did humans reply?), relationship/familiarity updates,
personality drift (each trait clamped to ±0.25, decaying with a
~14-day half-life), mood causes, and slang candidates that sit
unadopted until the owner approves them with `!slang`. No
training on chat logs, no external calls in the default mode,
and `jarvis forget me` wipes a person's slice of all of it.

**Open loops & retention:** unanswered room questions get one
delayed answer if no human beats the bots to it; follow-ups,
debate threads, and story beats persist across messages;
onboarding stages and welcome-backs happen in server channels
only. When free AI is on (key auto-enable or `AI_MODE=free`), the stack is tried inside
this same frame (context, mood, opinions, vibe in the prompt)
and any failure falls back to the local engine seamlessly.

## Channel allowlist

Per guild, bots act either everywhere (default) or only where
you list them — separately for text and voice:

- `!channels` — show mode + lists for this server
- `!channels mode allowlist` / `!channels mode all` — switch mode
- `!channels allow #general` · `!channels allow #vc voice` —
  add a text (default) or voice channel
- `!channels deny #general` — remove one
- `!channels clear` — empty both lists

Semantics: mode `all` ignores the lists. Mode `allowlist` means
chat, banter, interventions, events, welcomes, and voice joins
only happen in listed channels of that kind — an empty list for
a kind means nowhere for that kind, so list channels before
flipping the mode. DMs are never restricted (bots still only
reply, never initiate). A group's own channel restriction
(`!group set <name> channels text:<#id> voice:<#id>`) intersects
with the guild allowlist — both must allow the channel. Owner
commands still work anywhere, so you can always fix the list.
The panel **Channels** page edits the same thing with pickers.

## Personalities

Every bot is seeded from its label/id into one of 10 archetypes
— stable across restarts, different bot = different archetype
plus jittered traits, zero setup for an existing army:

| Archetype | Read |
| --- | --- |
| `chill` | low-key, unbothered, hard to rile up |
| `hyper` | loud, fast, reacts to everything at full volume |
| `dry` | deadpan one-liners, allergic to enthusiasm |
| `mean-girl` | sweet tone, knife underneath, clocks everything |
| `gym-bro` | everything is a workout metaphor, protein first |
| `anime-nerd` | long takes, arc rankings, power-scaling brain |
| `quiet-observer` | barely talks, lands one line, disappears |
| `instigator` | starts the argument, then watches it burn |
| `wholesome-real` | actually checks on people, no poster quotes |
| `degenerate-gamer` | ranked at 3am, swears at the lobby, never logs off |

Traits are 0–1 tendencies (slang, profanity, mean, energy,
emoji, opinion) plus typing style, message length, humor style,
banter role (instigator/reactor/hype/deadpan), address word,
favorite niches, catchphrases, and pet topics. Experience drifts
traits within ±0.25; owner overrides always win over drift.

Same prompt, three bots — "jarvis rate my setup a 7":

- **dry:** `i respect it from a distance`
- **hyper:** `chat ranked again, clockwork`
- **wholesome-real:** `Solid seven, could be eight you know.
  Actually whats your side of it?`

Controls (owner-only): `!personality` lists the army,
`!personality <bot>` shows one profile,
`!personality <bot> <archetype>` reassigns it,
`!personality <bot> <trait> <0-100>` sets a trait
(e.g. `!personality friday mean 80`), `!personality <bot> reroll`
re-seeds it, `!personality <bot> reset` clears overrides/drift.
The panel **Personality** page does the same with selects.

## Advanced systems

- `!relationships [bot]` — the bot-to-bot graph: allies, rivals,
  affinity/rivalry scores, who defends whom in pack/debate.
- `!slang` — slang-learning queue: candidates the server actually
  uses, with speaker counts. `!slang approve <phrase>` adopts
  one (bots start weaving it in, sparsely), `!slang reject
  <phrase>` drops it for good, `!slang list` shows approved.
  Known slang, bot names, links, pings, and anything sensitive
  never become candidates.
- Moods, familiarity, daily goals, and channel memory run
  underneath chat/banter/voice; `!systems` shows what's on and
  `!engine` shows the counters. Each system toggles on its own:
  `!systems advanced off`, `!systems slangLearning off`, etc.
  (activity, events, converse, advanced, realism, content,
  retention, voiceLife, slangLearning, progression).

## Activity, events, progression, retention

- `!activity` — room state, intervention totals/reply rate,
  best/worst kinds, cooldowns. `!activity on|off` toggles the
  engine; per-kind toggles live in the panel **Activity** page.
- `!events` — schedule, active event, last runs.
  `!events on|off`, `!events <type> on|off` per event type.
  Events need their minimum humans present and respect the
  allowlist, active hours, and message budget.
- `!profile [@user]` / `jarvis profile` — level, XP progress,
  clout, streak (best too), badges, stats, familiarity.
  `!leaderboard [clout|xp|streak]` ranks the server.
  `!checkin` claims the daily check-in (also automatic on first
  activity of the day). Announcements stay dry: "level 5.",
  "7 day streak. +50 clout."
- Retention/onboarding lines land in server channels only, are
  rate-limited, and stop the moment someone engages or the
  system is toggled off (`!systems retention off`).

## Free AI — paste a key, it auto-enables (a stack, not one provider)

Free tiers got cut hard (checked Dec 2026), so one provider runs
dry fast. Paste any free key and the stack **auto-enables**
(`AI_MODE` unset); the bots rotate across every configured free
model under per-model daily budgets (persisted in
`DATA_DIR/ai-budget.json`, reset daily UTC), skip exhausted models,
try the next on 429, and fall back to the local engine
seamlessly when everything is spent. `!doctor` and the dashboard
**Free AI** page show mode, providers, budget left, and a test
button. Disable anytime: `AI_MODE=off` (hard off, zero calls) or
the dashboard toggle. **Directed chat is AI-primary** (v3.6):
casual conversation, banter, follow-ups, clarification and
role-request reasoning go to the free stack with the full
reasoning package (thread, participants, topic, unknown
concepts); greetings/insults stay instant-local, ambient/banter
stays local. **No artificial AI caps** (v3.9.1): no per-user or
per-channel hourly limits and no budget reserve — AI replies are
bounded only by the provider's own free daily budget/rate limits
(local fallback when spent) and the channel anti-spam budget.
Toggle conversational AI separately: dashboard Settings → AI chat
(`!systems aiChat off`); factual/debate AI keeps running.
Every reply passes an anti-echo quality gate (echo/paraphrase/
pretend-understanding/circling = regenerate or silence), and
"put me on <role>" actually assigns safe roles only — any
elevated permission, managed role, or hierarchy problem is
refused with a staff suggestion; unknown roles get a clarification,
never a pretend-yes.

**Recommended stack:** Groq (chat rotation + Whisper ears, one key)
+ Gemini Flash-Lite (volume).

### Optional: free AI answers + VC ears (Groq)
The bots run 100% free on the built-in local engine — no key needed. For sharper factual answers, debate replies, and bots hearing you in VC, add a free Groq key. No card: 1. console.groq.com sign in. 2. API Keys → Create API Key. 3. Railway → Variables: GROQ_API_KEY=<key>, AI_MODE=free. 4. Redeploy; !doctor should say free ai ready. Rotates models under daily budgets, falls back local, resets 00:00 UTC. AI_MODE=off = zero AI calls even with keys.

```bash
# AI_MODE unset = auto-enable from key. AI_MODE=off = hard off.
GROQ_API_KEY=...      # gpt-oss-120b, qwen3.8-27b, gpt-oss-20b (~100 req/day each) + Whisper STT (~100/day)
GEMINI_API_KEY=...    # gemini-2.5-flash-lite (~500/day), gemma-3-27b-it (~14,400/day), gemini-2.5-flash (~20/day)
# OPENROUTER_API_KEY=...  # :free models (~50/day)
# LLM_BASE_URL=... LLM_API_KEY=... LLM_MODEL=...  # any OpenAI-compatible free tier still works
```

| Provider | Env | Default free models | Approx free limit* |
| --- | --- | --- | --- |
| Groq | `GROQ_API_KEY` | `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` + Whisper ears | 100 req/day per model |
| Google Gemini | `GEMINI_API_KEY` | `gemini-2.5-flash-lite`, `gemma-3-27b-it`, `gemini-2.5-flash` | 500 / 14,400 / 20 req/day |
| OpenRouter | `OPENROUTER_API_KEY` | `meta-llama/llama-3.3-70b-instruct:free` | 50 req/day |
| Custom | `LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL` | yours (comma-separate models to rotate) | 100/day default budget |

*Check current free limits/models before relying on these — they
change. Override models with `GROQ_MODELS=a,b`, `GEMINI_MODELS=`,
`OPENROUTER_MODELS=` and budgets with `GROQ_DAILY_BUDGET=` etc.
No paid anything, no card, never required. No key = local engine
only. `AI_MODE=off` = no AI calls at all, even with keys set.
Provider rows show successes vs attempts (failures never count as
"used") plus the last error per model; the dashboard **Test free
AI** button reports the actual per-provider status (401 bad key,
404 bad model id, 429 budget spent) instead of a generic failure. ElevenLabs/OpenAI TTS keys
are paid/optional and only used if you deliberately set them;
default TTS is free.

## Web dashboard (optional)

Off unless `DASHBOARD_TOKEN` is set. A clean minimal dark single
page + JSON API (`GET/POST /api/settings`) mirroring the `/config`
panel categories: global toggles (presence/sleep/interaction/chat
speed/schedule guard), automation, system kill switches, per-
channel settings, guild welcome + channel allowlist, and per-bot
enabled/listener/schedule/pitch. Groups/presets/status are
read-only. Writes go through the same setters as the panel, so
dashboard and Discord never disagree. Bot tokens can never leak
through it — responses are allowlist-sanitized.

Setup:

1. Pick a long random token (**at least 12 characters — use way
   more**) and set `DASHBOARD_TOKEN` in Railway → Variables.
   **Never share it**: anyone with the token can change army
   settings (same trust level as your owner commands).
2. Redeploy. With the token set, the dashboard owns `PORT` and
   serves `/health` itself, so Railway's healthcheck still passes
   with one server. (`DASHBOARD_PORT` exists for local dev when
   `PORT` is taken; on Railway leave it unset.)
3. Railway → service → Settings → Networking: enable **public
   networking** / generate a domain, then open it and log in with
   the token. Without public networking the dashboard is running
   but unreachable from your browser.
4. Auth is the token (login form → HttpOnly session cookie, or
   `Authorization: Bearer <token>` for the API), constant-time
   compared, login rate-limited, writes CSRF-protected.
   `DASHBOARD_SECURE_COOKIE=1` forces the Secure cookie flag
   behind a proxy that doesn't forward `x-forwarded-proto`.

No token (or a too-short one) = dashboard off, plain `/health`
server on `PORT` as before. `!doctor` and the boot log say which
mode you're in (never the token itself).

**Takeover page**: pick a bot + server/channel, hit **Take over**,
and drive that bot by hand — live message feed (auto-refresh),
compose/reply as the bot (Enter sends, 2000-char counter, typing
indicator while you type), quick reactions, delete the bot's own
messages. While a takeover is active that bot's auto replies pause
in that channel only (other bots/channels unaffected); it
auto-expires after 30 minutes idle, or hit **Release**. Sends go
through the bot's own client, people-only pings (@everyone/@here/
role mentions neutralized), rate-limited, and audit-logged on the
Logs page. Blacklisted channels warn first — owner override only.
In compose (Takeover and Live Chat), type `@` for a member picker
(search name/nickname/username, recent talkers first) or `#` for
a channel; the box shows the readable name and the send carries a
real `<@userId>` ping. People pings cap at 10/min per bot+channel.
The taken-over state is dashboard-only; nothing public changes.

**Live Chat page**: a Discord-like full-height chat (fullscreen
toggle, Esc exits) — channel sidebar with unread/activity,
grouped messages with hover reply/react/takeover actions, inline
images, members panel, and a compose bar that sends as the
selected bot directly (typing auto-takes-over that bot in the
channel). Combined all-channels stream or one channel,
incremental updates every 2.5s (scroll preserved, unread
divider), pause/resume, and search over loaded messages. Mother
records humans and bots into a bounded in-memory buffer (last
200 per channel, never persisted; history seeds on open).
Blacklisted channels are marked and excluded — their content
never reaches the page. Owner dashboard only, same auth/CSRF
as every other page.

## Backups, alerts, schedules, memory, ears

- **Backups** live in `DATA_DIR/backups/<id>/` (raw copies of
  `state.json` + `tokens.json` + a hash manifest; if `TOKENS_KEY`
  is set the token copy stays encrypted). Taken on boot and every
  6h, keeping the newest 10. `!backup now` snapshots immediately,
  `!backup list` shows them, `!backup restore <id>` issues a
  6-char confirm token (5m, single-use), `!backup confirm <token>`
  restores (after a pre-restore safety backup) and **restarts the
  process** to load the restored files — Railway's restart policy
  brings it back. If `state.json`/`tokens.json` ever corrupts,
  boot auto-falls-back to the newest readable backup, keeps the
  corrupt copy aside, and alerts you.
- **Alerts**: `!alerts on|off|test|status`. Mother DMs only the
  owner, only for: bot died/failed to spawn, token invalid, intent
  revoked, repeated send failures, corrupt state, failed backup.
  One DM per issue per hour; further issues batch into a digest.
  This is the sole exception to "bots never start a DM".
- **Schedules**: `!schedule <bot> 18-2` (also `9-17`, split shifts
  `9-12,18-2`, `6pm-2am`, `always`, `off`, `clear`), `!schedule
  list`, `!schedule guard off|on`. Times are `SLEEP_TZ` local.
  Off-duty = asleep for banter/games/pack/VC, but the owner
  calling that bot by name/mention/DM still gets a real reply.
  The `/config` presence page shows every bot's schedule + the
  guard toggle; the dashboard can edit schedules too.
- **Long memory**: `!memory @user` shows what the army remembers
  long-term about someone (takes/bits/jokes/phrases, relevance,
  age). Recorded only from allowed channels, never from commands,
  bots, or support/venting turns. `jarvis forget me` wipes it.
- **Ears**: `!listen <bot>|all|off|<bot> off` (needs `GROQ_API_KEY`, above — auto-enables). One bot transcribes each utterance;
  name-calls route to that bot in VC, who answers in its own
  voice, short. Bots never transcribe each other or themselves.
  `!doctor`'s ears line says exactly what's missing when off.

## Trends, niches & pack mode

- **Trends/niches** (`src/trends.js`): built-in current slang (cooked,
  glazing, crash out, tweaking…; brainrot terms only as jokes
  about brainrot, never said sincerely) plus 12 niche packs — gaming, anime,
  music/rap, sports, gym, cars, fashion/sneakers, tech, streaming,
  money, school, food — each with recognition keywords, takes,
  questions, banter and debate angles. Each bot has 1–2 favorite
  niches it defends. Keep it live with `!trend add <text>` /
  `!trend list` / `!trend remove <n>` (persisted; bots weave them
  into banter/replies). To update the built-in bank, edit
  `src/trends.js`. Trend density scales with `!vibe`.
- **Pack mode** (`src/pack.js`): the whole army teams up and roasts
  one volunteer — opener, snipers, hype man, callbacks,
  closer verdict ("all love tho"). Owner: `!pack @user [rounds]`.
  Anyone: `jarvis pack me` / `jarvis roast me` (self only, ever).
  The target can fight back — good comebacks get acknowledged in
  words, excuses get clapped back meaner. No score announcements
  — surviving the pack pays clout quietly through progression.
  Roasts are genuinely mean (profanity included);
  `!vibe` scales meanness everywhere (chill light teasing, normal
  mean, chaotic brutal) and pack always escalates to brutal by
  the final rounds. Hard lines: no slurs, no protected traits,
  no appearance/body cruelty, no sensitive info. Guardrails: hard round
  cap (16), per-target cooldown (10m), one pack per channel, budget
  respected, and the target saying **stop / uncle / chill** ends it
  instantly; genuinely upset signals drop the bit and check in.
  `!stopconvo`/`!quiet` kill it too.

## Alive presence, welcome squad & repeat mode

- **Statuses** (`src/presence.js` + `src/alive.js`): every bot rotates
  a presence every 10–25 minutes, staggered so they never change in
  lockstep. Lines are tied to mood, favorite niches, time of day, and
  what the bot is doing (in VC, in a game, pack mode, bantering) —
  "ranked (suffering)", "focused, allegedly", "do not disturb (disturb me)".
  `!presence` lists them, `!presence <bot> <text...>` pins one,
  `!presence <bot> auto` unpins, `!presence shuffle` re-rolls all,
  `!presence off` = plain online. Default **on**.
- **Pfps**: `!pfp <bot> <image-url>` or attach an image to the
  command; `!pfp all <url>` gives the whole army a matching set
  (sequential, per-bot report); `!pfp <bot>` shows the current one;
  `!pfp <bot> reset` restores the original (remembered before the
  first change). Only public https PNG/JPEG/GIF up to ~10MB — the
  download is type/size/magic-byte checked. **Discord rate-limits
  avatar changes to roughly 2/hour per bot**; failures say so with
  the retry wait instead of a raw API error.
- **Sleep schedule**: each bot has a seeded, staggered sleep window
  (starts 23:00–02:00, sleeps 5–8h) in `SLEEP_TZ` (default
  `America/Los_Angeles`). Sleeping bots show idle with a sleeping
  status, leave VC, and sit out of banter/chime-ins/games/pack/
  proactive/repeat/welcome. Say a sleeping bot's name and it mostly
  stays asleep — small chance of a groggy one-liner, and the owner
  **always** gets one. A night-watch guard guarantees at least 1–2
  bots awake at any moment, whatever the windows say. On waking, a
  bot sometimes drops a morning line in a recently active channel
  (hard rate-limited). Owner: `!sleep` (who's asleep + windows),
  `!sleep <bot> 23-7`, `!sleep <bot> now`, `!wake <bot|all>`,
  `!sleep off`. Default **on** — it's gentle, and `!sleep off` is
  right there. Explicit owner actions (summon, `!jvc`, `!pack`,
  `!chat <bot>`, `!say`) wake sleepers; casual stuff lets them sleep.
- **Welcome squad** (`src/welcome.js`): when a human joins, one lead
  greeter names them + asks a hook ("yo @sam welcome to /uhh, ranked
  or casual"), 1–2 other awake bots react or add a short line.
  Channel = guild system channel by default; `!welcome #channel`
  pins one, `!welcome off|on`, `!welcome test` previews, `!welcome
  reset` back to default (persisted per guild). Joins are batched
  (~8s) so a raid gets one group welcome + a longer cooldown, never
  a ping storm. Bots are never welcomed; leave/rejoin spam is
  ignored and genuine rejoins get a welcome-back line. Needs the
  **Server Members** privileged intent (mother already requests it;
  army bots now request it too with tiered fallback — see Setup).
- **Repeat mode** (`src/repeat.js`): bots randomly repeat what
  people say. Modes: `twist` (echo with a twist — mocking
  aLtErNaTiNg case, repeat + "fr"/"real"/"💀", funniest fragment),
  `exact` (verbatim), `random` (coin-flip exact/twist, random bot,
  random delay), `off`; occasionally 2–3 bots chant in staggered
  unison (`!speed` scales the stagger). Default **twist** at ~8% of
  eligible messages in interact-on channels.
  `!repeat [global] mode off|twist|exact|random [rate]`,
  `!repeat on|off`, `!repeat rate <0-1>`, `!repeat` shows state —
  per channel, or army-wide with `global` (channels with their own
  mode keep it). Dashboard Chat page has the global toggle/style/
  rate slider plus per-channel controls. Guardrails: never commands,
  pings (stripped, people-only mentions), links, long messages,
  slurs/hate, sensitive info, or bot messages; per-user +
  per-channel cooldowns; budget respected; sleeping bots don't
  repeat.


## Config panel, presets, groups & kill switches

Everything is manageable from one bleed-style panel — no command
memorization. `/config` (private/ephemeral) or `!config` opens it;
categories: **Chat, Channels, Voice, Presence, Welcome, Pack &
Games, Personality, Activity, Progression, Systems, Automation,
Groups, Presets, Pool**. Toggles and selects apply immediately
and persist. Owner-only clicks; panels expire after 10 minutes.
All the old commands keep working. Command replies (help, doctor,
profile, panel, `/token`, …) use the bleed look: plain title,
fields per item, no color/author/footer/timestamp — a Components
V2 container for message sends when the installed discord.js
supports it, a matching classic embed otherwise (interaction
replies stay classic so edits keep working). Bot chat replies
stay plain human text.

**Presets** are one-tap setting bundles: `chill`, `normal`,
`chaotic`, `dead-chat`, `vc-party`, `ghost` (quiet but awake),
`sleepy`, `raid`, and `auto` (the automation bundle — army runs
itself). Apply per channel, guild-wide, or to a group:

- `!preset chaotic` — this channel
- `!preset auto global` — every channel + guild defaults + automation
- `!preset chaotic group squad` — that squad's vibe/speed/auto-banter
- `!preset save <name>` snapshots current settings; `!preset load <name>`,
  `!preset list`, `!preset delete <name>` manage yours

**Kill switches:** every v3 system toggles independently —
`!systems` lists them, `!systems <name> on|off` flips one
(activity, events, converse, advanced, realism, content,
retention, voiceLife, slangLearning, progression), panel
**Systems** page mirrors it. Turning a system off stops its
behavior and its learning; stored state is kept, not wiped, so
turning it back on resumes where it left off. `!quiet` remains
the panic switch for everything at once.

**Groups (squads)** are named bot sets with their own settings,
automation, channel restriction, and a **leader**. Membership is
by bot id, so renames never break a group; a bot can be in
several groups. Every non-empty group has a leader — the first
member by default, auto-promoted to the next member if the
leader leaves the group.

- `!group create <name> <bot1> <bot2>...` · `!group add/remove <name> <bot>`
  · `!group delete <name>` · `!group list` · `!group <name>`
- `!group leader <name> <bot>` — make a member the leader (they
  must already be in the group; leadership never silently adds
  anyone). The leader speaks/joins first in group actions; if
  the leader is asleep, offline, or already in voice, the first
  available member is acting leader and still goes first.
- `!group set <name> vibe|speed|niche|sleepExempt|home|vc|minHumans <value>`
- `!group set <name> channels text:<#id>,<#id> voice:<#id>` —
  restrict this squad to those channels (intersects with the
  guild allowlist); `channels none` clears it
- Automation toggles: `autoBanter` (banters in its home channel),
  `autoJoinVc` (pulls into its VC when enough humans are there,
  leaves when empty), `welcomeDuty` / `repeatDuty` (only this
  squad greets/echoes)
- Actions: `!group summon <name>` (group joins your VC,
  leader first), `!group convo <name> [topic]`,
  `!group pack <name> @user`, `!group say <name> [words]`

**Join-to-create with a group:** `!jtc #lobby [min] [max]` sets
the lobby as before; `!jtc group <name>` designates a squad for
it (`!jtc group none` clears). When a human joins the lobby, a
temp VC is created, they're moved there, and the squad trickles
in staggered like real people — leader first with the shortest
delay, then the rest in member order (acting leader if the
leader can't come). Temp deletes when no humans remain. Needs
Manage Channels + Move Members on the mother, else the group
just joins the lobby. The voice allowlist still applies.

**Automation** (panel category): auto mode master switch, active
hours (proactive stuff only — people can always talk to bots),
dead-chat revival, banter frequency.

Settings resolution order: **channel > group (when that group is
acting) > guild defaults > global/built-in default**.


## How it works

| File | Job |
| --- | --- |
| `src/index.js` | Mother bot: `/token` slash commands, message/voice routing, shutdown |
| `src/army.js` | Spawning/killing pool bots, attaching ears |
| `src/store.js` | Token pool on disk, AES-256-GCM encrypted when `TOKENS_KEY` is set |
| `src/brain.js` | Chat brain: optional free-tier LLM stack with local-engine fallback, per-bot/per-channel memory |
| `src/lines.js` | Line bank + accuracy layer: 60 categories, ~2.93M reachable replies per personality agent, contextual replies, banter — pure, tested |
| `src/personality.js` | 10 archetypes, traits, typing/humor styles, drift merge, line styling — pure, tested |
| `src/advanced.js` | Drift, relationships, familiarity, slang learning, moods, daily goals, channel memory — pure, tested |
| `src/activity.js` | Activity engine + scheduled events: room state, interventions, effectiveness learning, trivia — pure, tested |
| `src/progression.js` | XP/levels/titles/clout/streaks/achievements, profiles, onboarding, milestones — pure, tested |
| `src/converse.js` | Conversation joining + debate participation: thread reads, entry lines, rebut/concede/drop — pure, tested |
| `src/content.js` | Meme-of-the-day, hot takes, discussion prompts, seasonal/VC/soundboard lines — pure, tested |
| `src/realism.js` | Typing/typo/read-delay plans, social battery, activity rhythm — pure, tested |
| `src/lore.js` | Bounded topic/lore graph: takes, jokes, events, callbacks, story continuity — pure, tested |
| `src/channels.js` | Channel allowlist logic (guild + group intersection) — pure, tested |
| `src/v3.js` | v3 glue: shared state shape, system kill switches, channel gate, forget-me across stores, analytics |
| `src/intents.js` | Intent sets + disallowed-intents detection for the limited-mode fallback |
| `src/chat.js` | Text interaction, sessions, convos, games, proactive layer, delivery |
| `src/human.js` | Sentiment, rolling context/topics, threads, delivery plans, vibe, budget — pure, tested |
| `src/social.js` | People memory (privacy-bounded), greetings, bot moods/opinions/rivalries — pure, tested |
| `src/games.js` | Would-you-rather, debate, roast battle, story, rate, poll — pure, tested |
| `src/lines-extra.js` | Extra line-bank cores merged into `lines.js` |
| `src/trends.js` | Slang + 12 niche packs, per-bot favorites, owner trends — pure, tested |
| `src/pack.js` | Pack-mode roast state machine: roles, comebacks, guardrails — pure, tested |
| `src/presence.js` | Alive presence logic: status bank/selection, sleep windows + night-watch guard, pfp validation/download — pure, tested |
| `src/alive.js` | Presence runtime: rotation heartbeat, sleep transitions, wake overrides |
| `src/welcome.js` | Welcome squad logic: line bank, join batching/cooldowns, greeter election — pure, tested |
| `src/repeat.js` | Repeat mode logic: eligibility/filter/transforms/unison — pure, tested |
| `src/freestack.js` | Free-tier AI stack: rotation, daily budgets, 429 fallback — pure, tested |
| `src/interact.js` | Pure interaction decisions: wake parsing, responder election — unit tested |
| `src/voice.js` | Voice join, TTS queue, listening + speech-to-text |
| `src/config.js` | Config system: settings, presets, groups + leaders, automation — pure, tested |
| `src/panel.js` | Bleed-style config panel view models + action handling — pure, tested |
| `src/commands.js` | Owner prefix commands (`!help` in Discord) + panel runtime |
| `src/autopilot.js` | Autojoin (bots wander into voice) and autochat banter |
| `src/state.js` | Per-channel modes and per-guild autojoin settings |
| `src/core.js` | Config, logging with token redaction, `/health` endpoint |
| `src/util.js` | Pure helpers (parsing, traits, pruning) — unit tested |

State lives in `DATA_DIR` (`tokens.json`, `state.json`; v3 slices —
allowlist, personalities/drift, relationships, progression, lore,
activity — live in `state.json` and are pruned/bounded). If a store file is
ever unreadable (corrupt, or `TOKENS_KEY` changed), it is renamed to
`*.corrupt-<timestamp>` and the bot starts empty — the old file is never
silently overwritten, so tokens stay recoverable.

## Setup

You need: a mother bot token, one token per army bot (each is its own
Discord application), and your Discord user ID. An LLM endpoint is
optional — without one the army talks on the local engine.
**v3.0.0 needs no new environment variables** — allowlist,
personalities, systems, and progression are runtime state,
managed by commands/panel and persisted in `DATA_DIR`.
Enable the **Message Content** and **Server Members** privileged
intents in the Developer Portal (Bot tab → Privileged Gateway
Intents) for the mother and every army bot, and invite the army bots
to your server. Server Members powers the welcome squad's join
events. Intent fallback is tiered: an army bot missing Server
Members comes online without it (chat intact; mother still sees
joins), and one also missing Message Content comes online
**limited** — it can't read normal chat itself, but that no longer
silences it: the **mother drives all guild chat detection**
(`jarvis hi`, name-calls like `hey zo`, @mentions, replies, ambient)
and dispatches the reply through the chosen army bot's own client,
so limited bots answer by name exactly like full ones. DMs stay
army-driven. Enable the intent + restart anyway for direct reads
and member events. `!doctor` and `/token list` mark limited bots,
show each bot's wake names + last name-call decision, and warn when
welcome can't fire. If a message gets no reply, say it again then
run `!whynot` — it explains the last decision (interact off,
allowlist, asleep, cooldown, budget, parse miss, limited).

**Smoke-test limitations, honestly:** the test suite is pure
logic — no live Discord test runs from the build environment,
so gateway behavior (intents, nickname/avatar rate limits,
voice joins, panel clicks) is only verified once the bots are
actually online in your server. After a Railway redeploy,
smoke-test in this order: `!doctor` (limited bots, intents,
brain mode, wake names), say `jarvis hi`, `hey <bot name>`, and
@mention a bot in an allowed channel, DM a bot, `!channels` + flip
allowlist on/off, `!personality`, `!voice <bot> test` from a VC,
`!systems`, `!profile`, join the JTC lobby (leader first), then
watch one intervention/event window. If bots are silent, run
`!whynot` right after the ignored message — it names the gate.

```bash
cp .env.example .env   # fill it in
npm install
npm start
```

### Environment

| Variable | Required | What it does |
| --- | --- | --- |
| `MOTHER_TOKEN` | yes | Token of the bot that takes your commands |
| `OWNER_ID` | no | Your Discord user ID — the only user who can run commands. Unset defaults to Jiah (`763299524789141525`); set it to override |
| `ACCESS_EMBED_IMAGE` | no | Optional big image URL for the access embed |
| `ACCESS_SERVER_INVITE` | no | Community server invite shown in the access embed, default `https://discord.gg/uhh` |
| `AI_MODE` | no | unset/`auto` = **auto-enable free AI when a free key is present**. `free` = force on. `off` = hard off, **no AI calls at all** even with keys |
| `GROQ_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | no | Free-tier stack keys; paste and go (auto-enables unless `AI_MODE=off`). See stack table above |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | no | Custom OpenAI-compatible free tier; auto-enables like the named keys. Broken/down = local fallback |
| `GROQ_MODELS` / `GEMINI_MODELS` / `OPENROUTER_MODELS`, `*_DAILY_BUDGET` | no | Override free model lists / per-model daily budgets |
| `TOKENS_KEY` | strongly recommended | Encrypts stored bot tokens at rest; any long random string |
| `STT_BASE_URL` / `STT_API_KEY` / `STT_MODEL` | no | Speech-to-text; runs when free AI is on (auto or `AI_MODE=free`). Otherwise ears off, chat/TTS unaffected |
| `TTS_ENGINE` | no | Speaking engine: `auto` (local Piper first, Google fallback, default), `own` (local only), `google` |
| `TTS_QUALITY` | no | Voice quality: `pristine` (libritts-high + curated speakers + mastering, default), `balanced`, `fast` |
| `PIPER_BIN` / `PIPER_VOICES_DIR` | no | Local Piper binary / voice models dir (Docker defaults `/opt/piper/...`) |
| `ELEVENLABS_API_KEY` | no | Use ElevenLabs TTS instead of the local speaking engine |
| `OPENAI_API_KEY` | no | Use OpenAI TTS (if no ElevenLabs key) |
| `BOOTSTRAP_TOKENS` | no | Seed the pool on boot: `label:token,label2:token2` |
| `PREFIX` | no | Prefix-command prefix, default `!` (multi-char works) |
| `DATA_DIR` | no | Where `tokens.json`/`state.json` live, default `./data` |
| `PORT` | no | Health endpoint port, default `8080`. With `DASHBOARD_TOKEN` set the dashboard owns `PORT` and serves `/health` |
| `MAX_BOTS` | no | Pool cap, default `40` |
| `JOIN_STAGGER_MS` | no | Delay between bot logins/joins, default `1200` |
| `BOOT_GRACE_MS` | no | Wait before spawning the pool on boot, default `3000` |
| `AUTOCHAT_MIN_MS` / `AUTOCHAT_MAX_MS` | no | Banter interval window, default 60s–180s (scaled by `!vibe`) |
| `BOT_BUDGET_PER_MIN` | no | Hard cap on bot messages per channel per minute, default `8` |
| `DEADCHAT_QUIET_MS` / `DEADCHAT_CAP_PER_DAY` | no | Dead-chat revival: quiet time before reviving (default 25m), max revivals/day/channel (default `4`) |
| `ROOM_QUESTION_WAIT_MS` | no | How long bots wait before answering a question to the room, default 30s |
| `GAME_COOLDOWN_MS` | no | Per-channel game cooldown, default 60s |
| `SLEEP_TZ` | no | Sleep-schedule timezone (IANA name), default `America/Los_Angeles` |
| `DASHBOARD_TOKEN` | no | Enables the web dashboard. Min 12 chars, long random string, never share. Unset/short = dashboard off |
| `DASHBOARD_PORT` / `DASHBOARD_HOST` | no | Dashboard bind override (local dev; on Railway leave unset so it owns `PORT`). Host default `0.0.0.0` |
| `DASHBOARD_SECURE_COOKIE` | no | `1` forces Secure session cookie behind a proxy |
| `LOG_LEVEL` | no | `error` / `warn` / `info` / `debug` |

## Railway deploy

The repo ships a `Dockerfile` and `railway.json` (healthcheck on
`/health`, one replica — keep it that way, two mothers would fight over
the pool).

1. Deploy the repo on Railway; it builds from the Dockerfile.
2. Set the environment variables above in Railway → Variables.
3. **Add a volume** and mount it at `/data` (the image already sets
   `DATA_DIR=/data`). Without a volume, the token pool is wiped on every
   redeploy and you will be re-adding bots forever.
4. Set `TOKENS_KEY` before adding any tokens.
5. Optional dashboard: set `DASHBOARD_TOKEN` (long random, min 12
   chars) and generate a Railway domain for the service;
   `DASHBOARD_SECURE_COOKIE=1` behind the Railway proxy. Anyone
   with the dashboard token has full control (add/remove bots,
   say-as-bot, restore backups) — treat it like a bot token.

### Health check

`GET /health` (unauthenticated, returns only ok/stats) is wired to
Railway's healthcheck and the Docker `HEALTHCHECK`. Healthy means
the process is up and at least one army bot is online (or the pool
is empty). It does **not** prove Discord gateway health per bot,
AI provider health, or dashboard auth — use `!doctor` for that
(limited bots, intents, brain mode, per-server key counts,
share-my-key state), `!alerts status` for active issues, and
`!logs` / dashboard Logs for recent events.

### Recovery

- **Corrupt state:** on boot, an unreadable `state.json`/
  `tokens.json` auto-falls back to the newest readable backup;
  the corrupt original is preserved as `*.corrupt-<timestamp>`,
  never overwritten. You get a health-alert DM.
- **Manual backup/restore:** `!backup now|list`, then
  `!backup restore <id>` + `!backup confirm <token>` (token
  expires in 5 minutes; restore restarts the process). Backups
  run on boot + every 6h, keeping 10, raw bytes — encrypted stays
  encrypted. Note: backups currently cover `state.json` +
  `tokens.json` only, and live on the same volume — copy them
  off-box if the data matters.
- **Changed `TOKENS_KEY`:** the old store can't be read and is
  preserved aside; restore the old key (or the preserved file
  with the old key) to recover — there is no re-key migration.
- **Bot token dead / intent revoked:** owner gets an alert DM;
  add a fresh token via `/token add`, re-enable intents in the
  Developer Portal, restart that bot.

### Rollback

Redeploy the previous release (Railway deployment rollback or
redeploy the prior commit/image). State files are forward-migrated
on boot and migrations are additive, but a rollback across a
release that changed state shape should pair with restoring the
pre-upgrade backup (`!backup list` before upgrading is the cheap
insurance). Per-server keys (`guild-keys.json`) are ignored by
older versions, not deleted. Keep one replica during rollback —
two mothers fight over the pool.

## Talking to the army

Anyone in the server can talk to the bots — no commands, no setup.
Interaction is **on by default** in every channel (unless the
channel allowlist says otherwise — see above). One bot answers
each message (several only if you name several — see below); the
whole army never piles on.

| How | Example | Who answers |
| --- | --- | --- |
| Say `jarvis` anywhere | `jarvis what do you think` · `that was crazy jarvis` | One elected bot (whoever spoke least recently, or the one you last talked to) |
| Say a bot's own name anywhere | `friday thoughts?` · `yo friday you seeing this` · `that was crazy friday` · `ask edith` · `big jarvis prime thoughts?` | **That specific bot**, never a random other (display names and old labels keep working after a rename) |
| Name several bots | `friday and edith thoughts?` | Each named bot answers briefly, first-named first, max 3, budget permitting |
| @mention | `@jarvis2 you seeing this` | That bot (one of them, if you mention several) |
| Reply to a bot's message | (Discord reply) `say more` | That same bot, keeping the thread |
| Just keep talking | `cash hi` → `yo` → `is Jan ugly` | That same bot — plain consecutive messages within ~3 minutes count as the same conversation (reply-to not required); questions/second-person/continuation words strengthen it, topic pivots are followed cleanly, @-ing another human or naming another bot breaks/switches it, and busy multi-human chat lowers the odds so bots don't hijack. `!whynot` shows the continuity call |
| DM a bot | `hello` | The bot you DM'd — replies only; bots never start a DM |
| Ask for your card | `jarvis profile` | Your level/clout/streak/badges, in channel |
| Pinned session | owner runs `!chat @you` | That bot answers you here for 12 turns; say `stop` or `bye` to end it early |

Names that are common words (a bot called `chat`, `love`, `friday`)
need to actually be addressed — start of message, after `yo`/`ask`,
comma-adjacent, or closing the message — so `the chat is dead`,
`i love this`, and `see you friday` don't wake anybody. Matching is
case/punctuation/repeated-letter tolerant (`fridaaay` works). Name
calls respect `!interact off`, `!quiet`, cooldowns, and the message
budget, and bots never wake each other by name in banter.

Ambient chatter is separate and **off by default**: with `!ai` on in a
channel, one bot sometimes chimes in on normal conversation — more
often on questions than statements, at most once every ~25–45 seconds
per channel, and never on link-only/attachment-only messages. When a
bot answers someone, there's also a ~20% chance another bot adds one
slang line reacting to it (max once a minute per channel, never chains).

### Bots talking to each other

Banter is **on by default (auto)**: in channels where interaction is on
and people have been active in the last 30 minutes, 2–3 bots have a
short slang exchange (2–5 lines, sent by each bot itself) every
~1–3 minutes, sometimes about whatever people were just talking about.
Controls per channel: `!autochat on` = banter even when the channel is
quiet, `!autochat off` = never, `!autochat auto` = back to default.
`!interact off` and `!quiet` stop banter too (`!interact all on` undoes
a quiet). Bots also occasionally answer each other's normal messages
(one bot, ~35%, channel cooldown) — tracked banter/convo lines never
feed that chain, so it can't loop.

Guardrails: command-looking messages (`!help`, `/roll`, other bots'
prefixes) are never treated as chat; adaptive per-user cooldowns stop
wake-word spam; a hard per-channel bot message budget caps everything;
bot messages don't trigger interaction. Owner controls: `!interact
off` silences wake/mention/reply-to in a channel (`!interact all off`
everywhere, including new channels; DMs and pinned sessions still
work), `!ai off` stops ambient, `!vibe chill` calms a channel down,
`!quiet` stops everything.

**Privacy:** people memory is shallow and casual — display name, when
you were around, likes/dislikes/topics/takes you mention in chat,
phrases chat laughed at, familiarity level, and progression stats
(XP/clout/streak/badges). Channel memory keeps compressed topics,
jokes, and events, bounded and pruned. Passwords, addresses,
contact info, health stuff and similar are refused at the door
and never stored; slang learning never adopts them either. Say
`jarvis forget me` (or `!forgetme`) any time to wipe your record
across **every** store — people memory, familiarity, progression,
onboarding, lore takes, debate/follow-up state, and your slang
speaker credit — in this server, or everywhere when said in DM.
That's the one non-owner command, and it works even with
interaction off. Nothing is sent anywhere in the default mode;
with free AI on, only the current conversation context goes
to the free provider you configured.

### Bots aren't replying?

1. **Message Content intent** — enable it in the Developer Portal for
   the mother *and every army bot application* (Bot tab → Privileged
   Gateway Intents), then restart. Army bots without it come online
   limited (mentions/DMs only) — `!doctor` shows how many. The mother
   still needs it for prefix commands.
2. **Channel permissions** — army bots need View Channel, Send
   Messages, and Read Message History in the channel (check channel
   overrides, not just role permissions).
3. **Modes** — run `!doctor`: it shows brain mode (free stack vs
   local engine), limited bots, and per-channel modes. Interaction
   must be on for the channel (`!interact on`, or `!interact all
   on` after a `!quiet`), the channel must pass the allowlist
   (`!channels`), and the relevant system must be on
   (`!systems`). Ambient replies additionally need `!ai` on. A
   broken free provider no longer silences anyone — the local
   engine covers automatically.
4. **Are they online?** `!status` / `/token list`. A label wake only
   works if that bot is online; generic `jarvis ...` needs any bot up.
5. **Cooldown** — direct address is rate-limited per user for a few
   seconds; wait a beat and try again.


## Commands

Owner-only, except chatting, `jarvis profile`, `jarvis forget me`,
and viewing your own `!profile` / `!leaderboard` / `!checkin`.
`/token` replies are always ephemeral (private), since adding
bots means pasting raw tokens.

### Slash — `/token`

| Command | What it does |
| --- | --- |
| `/token add token [label]` | Add a bot and bring it online |
| `/token bulk tokens` | Paste many tokens at once (capped at `MAX_BOTS`) |
| `/token list` | Pool status |
| `/token on/off/remove label` | Bring a bot back / take it offline / delete it |
| `/token nuke` | Disconnect the whole army |
| `/token summon label` | Pull one bot into your voice channel |
| `/token chat user [label] [turns]` | Pin a bot to a person in this channel |
| `/token convo [turns] [topic]` | Two bots talk to each other here |
| `/token react emoji [count] [message_id]` | Army reacts (default: latest message) |
| `/token autojoin [channel] [min] [max]` | Bots wander into a voice channel on their own; omit channel to turn off |
| `/token mode interact/reply/react/autochat/off` | Per-channel behaviour; each mode toggles independently, `off` clears all + interaction |
| `/token mode vibe chill/normal/chaotic` | Channel energy level |
| `/config [page]` | Config panel (ephemeral): chat/channels/voice/presence/welcome/pack & games/personality/activity/progression/systems/automation/groups/presets/pool |

### Prefix — `!` by default

| Command | What it does |
| --- | --- |
| `!help` | This list, in Discord |
| `!config [page]` | Config panel: every setting as toggles/selects, owner-only clicks, 10m expiry |
| `!preset <name> [global\|group <g>]` | Apply a preset (chill/normal/chaotic/dead-chat/vc-party/ghost/sleepy/raid/auto + yours) |
| `!preset save/load/list/delete <name>` | Manage custom presets |
| `!group create/add/remove/delete/list/<name>` | Squads: named bot groups (membership by id, rename-safe) |
| `!group set <name> <key> <value>` | Group vibe/speed/niche/sleepExempt/home/vc/minHumans + autoBanter/autoJoinVc/welcomeDuty/repeatDuty |
| `!group summon/convo/pack/say <name> ...` | Group actions: join your VC (leader first), banter, roast, speak |
| `!group leader <name> <bot>` | Make a group member its leader (first to speak/join; acting leader covers absence) |
| `!channels [mode all\|allowlist]` | Channel allowlist for this server: show mode + text/voice lists, or switch mode |
| `!channels allow/deny <#channel> [voice]` | Add/remove a channel (text by default); `!channels clear` empties both lists |
| `!personality [bot]` | List archetypes, or one bot's full profile (traits, typing, humor, role, drift) |
| `!personality <bot> <archetype\|trait 0-100\|reroll\|reset>` | Reassign archetype, set a trait, re-seed, or clear overrides/drift |
| `!relationships [bot]` | Bot-to-bot graph: allies, rivals, affinity/rivalry |
| `!slang [list\|approve <phrase>\|reject <phrase>]` | Slang-learning queue: review candidates, adopt or drop phrases |
| `!activity [on\|off]` | Activity engine: room state, intervention reply rate, best/worst kinds, cooldowns |
| `!events [on\|off\|<type> on\|off]` | Scheduled events: schedule, active event, per-type toggles |
| `!systems [<name> on\|off]` | v3 kill switches: activity/events/converse/advanced/realism/content/retention/voiceLife/slangLearning/progression |
| `!engine` | Local-engine readout: brain mode, memory/learning counters, system states |
| `!profile [@user]` | Profile card: level, XP, clout, streak, badges, stats (`jarvis profile` = yours) |
| `!leaderboard [clout\|xp\|streak]` | Server rankings |
| `!checkin` | Claim today's check-in (streak + clout) |
| `!trend add <text>` / `!trend list` / `!trend remove <n>` | Owner trends the bots weave into banter/replies |
| `!pack @user [rounds]` | Pack-mode roast of a volunteer (anyone: `jarvis pack me`, self only; stop/uncle ends it) |
| `!forgetme` | Wipe your record across every store (also `jarvis forget me`; works for anyone) |
| `!jvc` | Bring the whole army into your voice channel |
| `!jvc <n>` | Bring a group of n bots into your voice channel (staggered) |
| `!jtc <#voice> [min] [max]` | Join-to-create lobby: joining it spawns a temp vc, moves you there, and a group of min–max awake bots (default 3–5) trickles in; temp deletes when empty. Needs Manage Channels + Move Members on mother, else the group just joins the lobby. `!jtc group <name>` designates a squad (leader joins first), `!jtc group none` clears it, `!jtc off` disables, `!jtc` shows config |
| `!summon <label>` | One bot to your channel |
| `!leave` | Everyone out of voice |
| `!vcfollow [off]` | Army follows you between voice channels (survives restarts) |
| `!vcmute` / `!vcunmute` | Server-mute/unmute the army here |
| `!listen <label\|all\|off\|<label> off>` | Ears on/off per bot or all; applies immediately if already in voice. Needs `GROQ_API_KEY` (auto-enables); name-calls in VC route to that bot's own voice |
| `!say <label> <words>` | Make one bot speak |
| `!mock [words]` | Up to 8 bots repeat the last message (or your words) in voice |
| `!chat [@user] [label]` / `!endchat` | Pin/unpin a bot to a person here |
| `!convo [turns] [topic]` / `!stopconvo` | Bots talk to each other; stop it early |
| `!react [emoji]` | Army reacts to your message |
| `!interact [on\|off\|all on\|all off]` | Master switch for people talking to bots (default on) |
| `!ai [off]` / `!reactmode [off]` / `!autochat [on\|off\|auto]` | Ambient reply / reaction / bot-banter modes (banter default: auto) |
| `!rate <0.02-1>` | Reaction-mode probability |
| `!status` | Quick counts |
| `!doctor` | Full diagnostic: bots, voice, ears, sessions, modes, allowlist, systems, brain mode, TTS, encryption, uptime |
| `!names` | List bots: label, display name, Discord username, global display name, server nickname, and every wake name that triggers them |
| `!whynot [debug]` | Why the last chat message did/didn't get a reply: parse, target bot, interact/allowlist/sleep/cooldown/budget/limited gates |
| `!rename <old-label\|@bot> <new name...>` | Rename a bot for real: sets its **server nickname** in every server it's in (multi-word, up to 32 chars). Internal label becomes a unique slug of the name; old label still works for commands/wake. `!rename <old> reset` clears the nickname back to default |
| `!pitch <label> <0.7-1.4>` | Set a bot's voice pitch (alias into its voice profile) |
| `!voice list` / `!voice <bot>` | Individual TTS voices: every bot has its own seeded voice (pitch, rate, accent/language, variant, energy, pauses) from its id + personality, persisted across renames |
| `!voice <bot> preset deep\|normal\|high\|robot-ish\|chill\|hyper\|dry\|warm` | Apply a voice preset, then tweak |
| `!voice <bot> pitch\|rate\|lang\|variant\|energy\|pause <value>` | Tune one voice trait (`reset` clears it) |
| `!voice <bot> test [words]` | Bot joins your VC and speaks a test line in its own voice |
| `!speak [on\|off]` | Per channel: bots also speak short chat replies aloud when they're in a VC with humans (rate-limited, links/pings/long text never spoken, slang expanded: ngl → not gonna lie) |
| `!pack @user [rounds] vc` | Pack roast out loud in the target's VC, leader first, one voice at a time |
| `!reset` | Wipe conversation memory and sessions |
| `!vibe chill\|normal\|chaotic` | Channel energy + roast meanness: light / mean / brutal (budget still caps) |
| `!speed slow\|normal\|fast\|instant\|<0.25-4>` | Chat speed in this channel: scales typing/split/banter/convo/game/pack/chime-in pacing. `!speed` shows current, `!speed global <...>` sets everywhere, `!speed reset` clears the channel override. Pacing only — the per-channel message budget and cooldowns still apply, even on instant |
| `!presence [on\|off\|shuffle\|<bot> <status...>]` | Rotating statuses: list, toggle, re-roll all, or pin one bot's status (`!presence <bot> auto` unpins). Default on, rotates every 10–25m staggered |
| `!pfp <bot\|all> <image-url>` | Set a bot's avatar (or attach an image). `!pfp <bot>` shows it, `!pfp <bot> reset` restores the original. Discord allows roughly 2 avatar changes/hour per bot |
| `!sleep [on\|off\|<bot> now\|<bot> 23-7]` | Sleep schedule: who's asleep + windows, toggle, send one to bed, set a window (`!sleep <bot> reset` = seeded). Default on, `SLEEP_TZ` timezone, night watch keeps 1–2 awake |
| `!wake <bot\|all>` | Wake a sleeping bot (until its next window) |
| `!welcome [#channel\|on\|off\|test]` | Welcome squad per server: greet channel (default system channel), toggle, preview. Joins batched, raid-safe |
| `!repeat [global] [mode off\|twist\|exact\|random [rate]\|on\|off\|rate <0-1>]` | Bots randomly repeat what users say: twist/exact/random styles, per channel or global. Default twist at 8%; pings/links/long/slur messages never echo |
| `!memory @user` | Long-term memory for one person: takes/bits/jokes, relevance, age (`jarvis forget me` wipes it) |
| `!alerts on\|off\|test\|status` | Owner health DMs (bot down, dead token, lost intent, send failures, corrupt state, failed backup); 1 DM/issue/hour + digest |
| `!backup now\|list` | Snapshot state+tokens now (auto on boot + every 6h, keeps 10) / list backups |
| `!backup restore <id>` / `!backup confirm <token>` / `!backup cancel` | Restore with confirm token; takes a safety backup first, then restarts the process |
| `!schedule <bot> 18-2\|9-12,18-2\|always\|off\|clear` | Per-bot on-duty window (`SLEEP_TZ`); off-duty reads as asleep, owner name-call still answers |
| `!schedule list` / `!schedule guard off\|on` | Every bot's schedule + guard state / guard off = no night-watch draft when all off duty |
| `!quiet` | Panic switch: sessions, convos, games, followers, interaction, modes, autojoin, interventions/events all off, everyone leaves voice — bots stay online |

### Renaming bots

`!rename friday Big Jarvis Prime` changes the name people actually
see: it sets that bot's **guild nickname** in every server it's in,
persists it, and re-applies it on boot (skipping servers where it's
already correct). It deliberately does **not** change the bot's
global Discord username — Discord rate-limits bot username changes
hard (a couple per hour) and they're global, while nicknames are
instant and per-server. The bot needs the **Change Nickname**
permission (or Manage Nicknames) in a server; without it the rename
is still saved and the reply tells you which servers failed and why.
DMs and other servers where the bot has no nickname show its
original username. `!rename <old> reset` clears the nickname.

## Security notes

- **Bot tokens are passwords.** Never share them, never commit them, and
  only paste them into `/token add|bulk` (ephemeral replies) or
  `BOOTSTRAP_TOKENS`. Error messages and logs redact anything token-shaped.
- Set `TOKENS_KEY` so the pool is encrypted at rest. Without it,
  `tokens.json` is plaintext JSON (the bot warns about this in production).
- Only `OWNER_ID` can run any command, slash or prefix. There is no
  whitelist to misconfigure. Everyone else can only *chat* with the
  bots — interaction grants no commands.
- Keep the deployment at one replica and keep `DATA_DIR` on a private
  volume.
- `DASHBOARD_TOKEN` is a password for your army settings. Long,
  random, never shared, never committed. Unset it to turn the
  dashboard off entirely.
- **Per-server AI keys** are other people's credentials: they are
  stored sealed (with `TOKENS_KEY`), never shown back, and only
  used for that server's turns. Share-my-key stays **off** unless
  you deliberately want every server spending your free quota.


## Scaling past 75–100 servers (Discord verification)

Every army bot is its own Discord application, so verification is
per bot, not per fleet: app verification is required to grow past
100 servers (start around 75), and privileged-intent review
(Message Content / Server Members) is triggered by reachable
users, with annual reapplication. Full path, justification notes,
and the multi-bot caveats: [`docs/VERIFICATION.md`](docs/VERIFICATION.md)
(verify-current — Discord changes these thresholds). Public
Terms/Privacy pages for the portal checklist are served
unauthenticated at `/terms` and `/privacy` on the public port
(e.g. `https://jarvis-army-production.up.railway.app/terms` and
`https://jarvis-army-production.up.railway.app/privacy`); source
text in [`docs/TERMS.md`](docs/TERMS.md) /
[`docs/PRIVACY.md`](docs/PRIVACY.md).

## Development

```bash
npm test    # node:test unit tests (no Discord/LLM needed)
npm run lint
```

Tests cover the line bank and accuracy layer (combinatorial
space, per-personality divergence, no-repeat window, reply
classification, negation/abbreviation/niche reads, banter
shape), personalities (archetype seeding, trait/drift clamps,
styling), the advanced layer (drift decay, relationships,
familiarity, slang approval flow, moods, goals, channel
memory), activity/events (room-state reads, intervention
cooldowns/effectiveness, event scheduling), progression
(XP caps, streaks, achievements, profiles, onboarding,
forget-me), converse (thread reads, entry/debate decisions,
back-off rules), content/realism/lore, channel allowlist +
group leader/JTC ordering, v3 state repair and kill switches,
the interaction decision table (wake parsing, election,
cooldowns, ambient odds), the store (encryption roundtrip,
unique labels, corrupt-file backup), brain fallback (free-stack
500/empty/timeout/network and AI-off mode all answer locally),
intent fallback tiers, state migrations, presence/sleep
(windows, timezone, night-watch guard, overrides, groggy rules,
rotation, pfp validation/download), welcome/repeat (batching,
cooldowns, election, eligibility/filter/rate/unison), and the
anti-corny audit (`test/corny.test.js`) over every bank plus
sampled generated intervention/event/profile lines. All pure
logic with seeded rng/clocks — fast and deterministic, and no
live Discord test (see smoke-test limitations under Setup).


## v3.5.0 — unified intelligence

Audit + roadmap: `docs/AUDIT-v3.5.md`. Architecture:
`docs/ARCHITECTURE.md` (Unified Intelligence → Global Context +
Individual Identities → Memory → Relationship → Conversational
Reasoning → Social Decision → Generation → Quality Evaluation →
Discord, orchestrated in `src/intelligence.js`).

- **Conversational intelligence**: reference resolution
  (it/that/the other one across turns — PC → 5080 → "worth it?"),
  contextual intent taxonomy (sarcasm/brag/story/flirt/advice/
  hypothetical/rhetorical/venting/distress…), length by situation
  (two words or a paragraph), continuity (unanswered questions,
  topic return, running jokes, natural end), silence decisions.
- **Personality depth**: temperament/worldview/humor/habits/
  opinions/conflict/vocab/rhythm per bot, stance consistency,
  participation (incl. choosing silence), anti-generic-AI checks,
  differentiation metric in tests. 12 archetypes preserved.
- **Memory**: short/long/episodic with due callbacks ("how'd that
  competition go?"), relevance retrieval (local TF-IDF — embeddings
  evaluated and rejected, documented in code), forget-me all layers.
- **Emotion/relationships**: probabilistic emotion read, playful
  vs genuine distress, per bot×user multi-dimensional relationships
  (no transfer between bots).
- **AI brain**: structured context package
  (`src/context-package.js`), candidate ranking with
  hallucinated-memory penalty; local fallback preserved, AI off
  by default with zero calls.
- **Eval**: `test/intelligence-eval.test.js` — 20 categories,
  golden multi-turn, intent/length/silence/differentiation/
  episodic metrics.

## v3.4.0 — dashboard overhaul + Discord-native + conversation state

- **Dashboard redo**: professional bot-dashboard layout (sidebar Overview/Bots/Users/Chat/Voice/Personalities/Groups/Religion/Logs/Settings, server selector with icon, stat cards, search, mobile-first). Channel/server/bot **names everywhere** (raw IDs only in tooltips), bot avatars, plain-English toggles. Everything is controllable from the dashboard: presets, groups+leader, personalities/dialects, rename/pfp, sleep/schedules, welcome, channel allow/blacklist, VC auto-join + join-to-create, pack/convo/summon/say actions, ragebait, receipts, religion, live logs, backups list/restore, alerts, memory view, doctor, add/remove bot (token form, never echoed), quiet panic button.
- **Users page**: people the bots know with familiarity/receipts/anger/stats (roasted, crash-outs caused, glazing), leaderboard, per-user controls (favorite/target/ignore, ragebait sensitivity, welcome-back, repeat-me, nickname), pack/debate/hype/compliment buttons, memory/receipts view, forget user.
- **Discord-native actions**: "ping me / ping <name>" actually pings people only (rate-limited, never roles/@everyone/@here — "nah i only ping people"), react/edit/delete own/pin, join/leave VC, mute self, check channel, who's online/in VC, role info, send in #channel; Discord concepts (roles/threads/nitro/slowmode/perms) answered accurately. Blacklist respected, actions audit-logged.
- **Directed detection + remember people**: bursts ("Shut"+"Up"), third-person about the bot ("can cash die"), abbreviations ("dttm cash"), second-person after the bot spoke. Persistent per-person profiles (likes/dislikes/bits/relationship) used naturally; forget-me wipes.
- **Conversation state**: pending menu options resolve ("jihad" after a religion menu gets the full explanation with verses), topic stack with pivot/return, open questions, anti-repeat (same/near-duplicate reply in a thread banned), broad questions ("tell me about Islam, what's good about it") get substantive cited answers instead of a menu.

## v3.3.0 — comprehension engine overhaul

- Meaning-first intent layer (`src/intent.js` + `src/safety.js`): insult,
  accusation, rhetorical, identity, stance/rating, appearance, farewell,
  religion-identity and request reads beat keyword/topic templates.
  Profanity, slurs (incl. leetspeak/elongated), insult and function words
  never become topics/entities/callbacks/memory/slang; bots never output
  slurs (hard filter at style, engine, brain and send boundaries).
- Topic engagement: niche knowledge takes + follow-up questions, reasoning
  takes, honest curiosity for unknown topics. Direct questions to a bot
  answer the question; niche/trend injection banned there. Double-texts
  stay on-thread.
- Religion help/debate (`src/religion.js`, system toggle `religionHelp`,
  default on): `jarvis quran 2:255`, `verse about patience`,
  `what does islam say about women`, misconception defense with citations.
  Verses come from the Quran.com public API (api.quran.com v4, free, no
  key; Saheeh International translation id 20), cached + timeout-guarded,
  with embedded well-known verses as offline fallback. No fatwa issuing
  (scholar referral), no sectarian arguing, mockery disengages calmly,
  no profanity in religion replies.
- Channel blacklist: `!channels blacklist #chan` / `unblacklist` — bots
  never talk/react/join VC there; beats allowlist/interact/name-call;
  owner commands still work. Panel Channels page has blacklist toggles.
- Autonomous VC join: bots notice humans in allowed VCs and pull up
  staggered, scaled to room size, leader first, greeting by name.
  `!vcjoin auto on|off`, `!vcjoin min <humans>`, `!vcjoin max <bots>`.
- 200+ greeting replies and 200+ welcome lines (`src/greetings.js`),
  incl. Jamaican patois variants (wagwan, big up, bless up, mi deh yah).


## v3.11.0 — voice overhaul (DAVE)

Discord made DAVE end-to-end encryption mandatory for all voice
calls on 2026-03-01. The old stack (`@discordjs/voice@^0.18` on
Node 20) had no DAVE support, so bots could sit in VC but never
send or receive audible audio. v3.11.0 moves to
`@discordjs/voice@^0.19.2` (bundles `@snazzah/davey`),
`discord.js@^14.29.0`, `@discordjs/opus@^0.11.0`, Node >= 22.12
(Dockerfile `node:22-bookworm-slim`).

- Join waits for the voice gateway + DAVE handshake (Ready),
  `daveEncryption: true` always, connection error/state logging.
- Speaking is tracked end to end: queued -> tts-fetched ->
  connection-ready -> playing -> finished (or the real error).
  Dashboard Speak test and `!voicetest [label]` report every
  stage; "Speaking" is never claimed for silent failure.
- TTS responses validated (Google block pages are not audio);
  ffmpeg shaping failure falls back to raw audio; persisted
  dashboard mute/deafen cleared for speak test and ears.
- Boot logs the voice stack + dependency report; `!doctor`
  includes it. Ears undeafen on attach.


## v3.12.0 — own speaking engine + call-AI voice behaviors

Bots no longer depend on Google to talk. The Docker image bakes
in **Piper** (local neural TTS, pinned MIT binary) plus the
`en_US-libritts_r-medium` voice model — one 75MB file holding
**904 distinct speakers**, so every bot gets its own real voice
seeded from its id (stable across renames), shaped by its
pitch/rate/energy profile. Synthesis is local CPU (~0.35s for a
2s line measured, cached after first use), no network, no quota.
Image cost ~110MB; build still succeeds if the download fails.

- Modes: dashboard Voice page picker or `!voice engine
  own|google|auto` (persisted; `TTS_ENGINE` env seeds it).
  `auto` (default) = local first, Google only if local fails;
  `own` = local only, never phones Google; `google` = old path.
  eSpeak NG is the tiny robotic fallback between Piper and
  Google. Paid ElevenLabs/OpenAI keys still win if set.
- Text normalization for speech: slang expanded (ngl -> not
  gonna lie), links/mentions/emoji handled, caps/repeated
  letters tamed, punctuation kept for prosody.
- **Sentence-by-sentence streaming**: first chunk plays while
  later chunks synthesize — first words in ~1s, not after the
  whole line renders.
- **Barge-in**: talk over a bot and it stops mid-sentence and
  listens (sustained voiced speech cuts it off; mic bleed
  doesn't). Queued lines for the channel drop.
- **Backchannels**: mid-story, a listening bot drops a sparing
  "mm"/"yeah" (pre-synthesized, cooldown, never over a bot).
  **Fillers**: a short "hmm" covers long think time.
- `!doctor` / `!voice engine` show engine + voices + speakers.
