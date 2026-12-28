# jarvis-army

One "mother" Discord bot that commands a pool of other bots — the army.
Every army bot runs the JARVIS persona (`persona/jarvis.md`) — normal
group-chat slang, not a butler — each with its own label, voice pitch,
personality trait, and seeded slang voice, so they feel like people
rather than clones. They reply to users, banter with each other on
their own, join voice, listen, talk back, react, and follow you
between channels. You control all of it; nobody else can.

**Runs 100% free. No AI keys needed — AI is OFF by default.**
The built-in slang brain (`src/lines.js`) is THE brain: a
combinatorial bank — 54 categories, 1,255 cores, 34 openers, 30 tails —
**1.16 million+ reachable unique replies** (honest count in
`combinatorialSpace()`, proven by test), plus an accuracy layer that
reads intent, sentiment, negation ("i dont like X" ≠ "i like X"),
question type, topic, slang abbreviations (wyd/hbu/ngl/omw…), and
niche/trend vocabulary before answering. Even if AI keys happen to be
set, **zero AI calls happen** unless you explicitly opt in with
`AI_MODE=free` and configure a free-tier provider (see below). Voice
ears (STT) follow the same rule; TTS is free Google by default.

## The six-phase chat overhaul (v2.0.0)

1. **Human conversation engine** — per-channel rolling context (last
   30 messages, decaying topic tracking), per-user thread continuity,
   sentiment reads (venting gets support, never roasts; hype gets
   matched), human delivery: sometimes two short messages, typing
   delays, fitting reactions.
2. **Social awareness** — shallow people memory (name, likes/dislikes
   they mention, topics, inside jokes; never sensitive info),
   welcome-backs and new-person greetings (rate-limited), channel
   vibe tracking. Anyone can say `jarvis forget me` to wipe theirs.
3. **Bot society** — per-bot moods that drift, persistent opinions
   they stay consistent on, seeded rivalries/alliances, and games
   anyone can start: `jarvis would you rather`, `jarvis debate
   <topic>`, `jarvis roast battle`, `jarvis story`, `jarvis rate
   <thing>`, `jarvis poll <a> or <b>`.
4. **Proactive interaction** — dead-chat revival (quiet ~25 min after
   an active day, capped per day), reactions to links/images/caps/
   long messages, delayed answers to questions asked to the room
   (only if no human answers first), occasional VC-awareness lines.
5. **Advanced language** — deeper intents (advice, venting, bragging,
   fact questions, stories, apologies, flirt deflection), topic and
   reference resolution, callbacks to things people are known for.
   The optional free-AI prompt gets context, people snippets, mood,
   opinions, and vibe — and still falls back to slang on failure.
6. **Controls & safety** — `!vibe chill|normal|chaotic` per channel,
   adaptive anti-spam (fast human chat = bots back off; wake-word
   spam = growing cooldown; hard per-channel bot message budget),
   expanded `!doctor`.

### Optional free AI (`AI_MODE=free`) — a stack, not one provider

Only if you want it. Free tiers got cut hard (checked Dec 2026), so
one provider runs dry fast. `AI_MODE=free` runs a **stack**: paste
any of these keys and the bots rotate across every configured free
model under per-model daily budgets (persisted in
`DATA_DIR/ai-budget.json`, reset daily UTC), skip exhausted models,
try the next on 429, and fall back to the local slang brain
seamlessly when everything is spent. `!doctor` shows today's usage.

**Recommended stack:** Groq (chat rotation + Whisper ears, one key)
+ Gemini Flash-Lite (volume).

```bash
AI_MODE=free
GROQ_API_KEY=...      # gpt-oss-120b, qwen3.8-27b, gpt-oss-20b (~100 req/day each) + Whisper STT (~100/day)
GEMINI_API_KEY=...    # gemini-2.5-flash-lite (~500/day), gemma-3-27b-it (~14,400/day), gemini-2.5-flash (~20/day)
# OPENROUTER_API_KEY=...  # :free models (~50/day)
# LLM_BASE_URL=... LLM_API_KEY=... LLM_MODEL=...  # any OpenAI-compatible free tier still works
```

| Provider | Env | Default free models | Approx free limit* |
| --- | --- | --- | --- |
| Groq | `GROQ_API_KEY` | `gpt-oss-120b`, `qwen3.8-27b`, `gpt-oss-20b` + Whisper ears | 100 req/day per model |
| Google Gemini | `GEMINI_API_KEY` | `gemini-2.5-flash-lite`, `gemma-3-27b-it`, `gemini-2.5-flash` | 500 / 14,400 / 20 req/day |
| OpenRouter | `OPENROUTER_API_KEY` | `meta-llama/llama-3.3-70b-instruct:free` | 50 req/day |
| Custom | `LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL` | yours (comma-separate models to rotate) | 100/day default budget |

*Check current free limits/models before relying on these — they
change. Override models with `GROQ_MODELS=a,b`, `GEMINI_MODELS=`,
`OPENROUTER_MODELS=` and budgets with `GROQ_DAILY_BUDGET=` etc.
No paid anything, no card, never required. `AI_MODE=off` (default)
= no AI calls at all, even with keys set. ElevenLabs/OpenAI TTS keys
are paid/optional and only used if you deliberately set them;
default TTS is free.

### Trends, niches & pack mode

- **Trends/niches** (`src/trends.js`): built-in current slang (aura,
  cooked, glazing, rizz, locked in, crash out…; brainrot terms only
  as jokes about brainrot) plus 12 niche packs — gaming, anime,
  music/rap, sports, gym, cars, fashion/sneakers, tech, streaming,
  money, school, food — each with recognition keywords, takes,
  questions, banter and debate angles. Each bot has 1–2 favorite
  niches it defends. Keep it live with `!trend add <text>` /
  `!trend list` / `!trend remove <n>` (persisted; bots weave them
  into banter/replies). To update the built-in bank, edit
  `src/trends.js`. Trend density scales with `!vibe`.
- **Pack mode** (`src/pack.js`): the whole army teams up and roasts
  one volunteer — opener, snipers, hype man, callbacks, aura meter,
  closer verdict ("all love tho"). Owner: `!pack @user [rounds]`.
  Anyone: `jarvis pack me` / `jarvis roast me` (self only, ever).
  The target can fight back — good comebacks score and get respect,
  excuses get clapped back. Guardrails: playful only, hard round
  cap (16), per-target cooldown (10m), one pack per channel, budget
  respected, and the target saying **stop / uncle / chill** ends it
  instantly; genuinely upset signals drop the bit and check in.
  `!stopconvo`/`!quiet` kill it too.

## How it works

| File | Job |
| --- | --- |
| `src/index.js` | Mother bot: `/token` slash commands, message/voice routing, shutdown |
| `src/army.js` | Spawning/killing pool bots, attaching ears |
| `src/store.js` | Token pool on disk, AES-256-GCM encrypted when `TOKENS_KEY` is set |
| `src/brain.js` | Chat brain: optional LLM (any OpenAI-compatible API) with slang fallback, per-bot/per-channel memory |
| `src/lines.js` | Local slang brain: 1000+ lines per bot, contextual replies, banter exchanges — pure, unit tested |
| `src/intents.js` | Intent sets + disallowed-intents detection for the limited-mode fallback |
| `src/chat.js` | Text interaction, sessions, convos, games, proactive layer, delivery |
| `src/human.js` | Sentiment, rolling context/topics, threads, delivery plans, vibe, budget — pure, tested |
| `src/social.js` | People memory (privacy-bounded), greetings, bot moods/opinions/rivalries — pure, tested |
| `src/games.js` | Would-you-rather, debate, roast battle, story, rate, poll — pure, tested |
| `src/lines-extra.js` | Extra line-bank cores merged into `lines.js` |
| `src/trends.js` | Slang + 12 niche packs, per-bot favorites, owner trends — pure, tested |
| `src/pack.js` | Pack-mode roast state machine: roles, aura, comebacks, guardrails — pure, tested |
| `src/freestack.js` | Free-tier AI stack: rotation, daily budgets, 429 fallback — pure, tested |
| `src/interact.js` | Pure interaction decisions: wake parsing, responder election — unit tested |
| `src/voice.js` | Voice join, TTS queue, listening + speech-to-text |
| `src/commands.js` | Owner prefix commands (`!help` in Discord) |
| `src/autopilot.js` | Autojoin (bots wander into voice) and autochat banter |
| `src/state.js` | Per-channel modes and per-guild autojoin settings |
| `src/core.js` | Config, logging with token redaction, `/health` endpoint |
| `src/util.js` | Pure helpers (parsing, traits, pruning) — unit tested |

State lives in `DATA_DIR` (`tokens.json`, `state.json`). If a store file is
ever unreadable (corrupt, or `TOKENS_KEY` changed), it is renamed to
`*.corrupt-<timestamp>` and the bot starts empty — the old file is never
silently overwritten, so tokens stay recoverable.

## Setup

You need: a mother bot token, one token per army bot (each is its own
Discord application), and your Discord user ID. An LLM endpoint is
optional — without one the army talks on the local slang brain.
Enable the **Message Content** privileged intent in the Developer
Portal (Bot tab → Privileged Gateway Intents) for the mother and every
army bot, and invite the army bots to your server. If an army bot
lacks Message Content it now comes online **limited** instead of
failing: it still answers @mentions and DMs (those carry content),
but can't read normal chat until you enable the intent and restart.
`!doctor` and `/token list` mark limited bots.

```bash
cp .env.example .env   # fill it in
npm install
npm start
```

### Environment

| Variable | Required | What it does |
| --- | --- | --- |
| `MOTHER_TOKEN` | yes | Token of the bot that takes your commands |
| `OWNER_ID` | yes | Your Discord user ID — the only user who can run commands |
| `AI_MODE` | no | `off` (default) = **no AI calls at all**, local slang brain only. `free` = opt in to a free-tier provider below |
| `GROQ_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | no | Free-tier stack keys; paste and go (only with `AI_MODE=free`). See stack table above |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | no | Custom OpenAI-compatible free tier; only ever used when `AI_MODE=free`. Broken/down = slang fallback |
| `GROQ_MODELS` / `GEMINI_MODELS` / `OPENROUTER_MODELS`, `*_DAILY_BUDGET` | no | Override free model lists / per-model daily budgets |
| `TOKENS_KEY` | strongly recommended | Encrypts stored bot tokens at rest; any long random string |
| `STT_BASE_URL` / `STT_API_KEY` / `STT_MODEL` | no | Speech-to-text; only runs when `AI_MODE=free`. Otherwise ears off, chat/TTS unaffected |
| `ELEVENLABS_API_KEY` | no | Use ElevenLabs TTS instead of free Google TTS |
| `OPENAI_API_KEY` | no | Use OpenAI TTS (if no ElevenLabs key) |
| `BOOTSTRAP_TOKENS` | no | Seed the pool on boot: `label:token,label2:token2` |
| `PREFIX` | no | Prefix-command prefix, default `!` (multi-char works) |
| `DATA_DIR` | no | Where `tokens.json`/`state.json` live, default `./data` |
| `PORT` | no | Health endpoint port, default `8080` |
| `MAX_BOTS` | no | Pool cap, default `40` |
| `JOIN_STAGGER_MS` | no | Delay between bot logins/joins, default `1200` |
| `BOOT_GRACE_MS` | no | Wait before spawning the pool on boot, default `3000` |
| `AUTOCHAT_MIN_MS` / `AUTOCHAT_MAX_MS` | no | Banter interval window, default 60s–180s (scaled by `!vibe`) |
| `BOT_BUDGET_PER_MIN` | no | Hard cap on bot messages per channel per minute, default `8` |
| `DEADCHAT_QUIET_MS` / `DEADCHAT_CAP_PER_DAY` | no | Dead-chat revival: quiet time before reviving (default 25m), max revivals/day/channel (default `4`) |
| `ROOM_QUESTION_WAIT_MS` | no | How long bots wait before answering a question to the room, default 30s |
| `GAME_COOLDOWN_MS` | no | Per-channel game cooldown, default 60s |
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

## Talking to the army

Anyone in the server can talk to the bots — no commands, no setup.
Interaction is **on by default** in every channel. One bot answers
each message (several only if you name several — see below); the
whole army never piles on.

| How | Example | Who answers |
| --- | --- | --- |
| Say `jarvis` anywhere | `jarvis what do you think` · `that was crazy jarvis` | One elected bot (whoever spoke least recently, or the one you last talked to) |
| Say a bot's own name anywhere | `friday thoughts?` · `yo friday you seeing this` · `that was crazy friday` · `ask edith` · `big jarvis prime thoughts?` | **That specific bot**, never a random other (display names and old labels keep working after a rename) |
| Name several bots | `friday and edith thoughts?` | Each named bot answers briefly, first-named first, max 3, budget permitting |
| @mention | `@jarvis2 you seeing this` | That bot (one of them, if you mention several) |
| Reply to a bot's message | (Discord reply) `say more` | That same bot, keeping the thread |
| DM a bot | `hello` | The bot you DM'd |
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
you were around, likes/dislikes/topics you mention in chat, phrases
chat laughed at. Passwords, addresses, contact info, health stuff and
similar are refused at the door and never stored. Say
`jarvis forget me` (or `!forgetme`) any time to wipe your record —
that's the one non-owner command, and it works even with interaction
off.

### Bots aren't replying?

1. **Message Content intent** — enable it in the Developer Portal for
   the mother *and every army bot application* (Bot tab → Privileged
   Gateway Intents), then restart. Army bots without it come online
   limited (mentions/DMs only) — `!doctor` shows how many. The mother
   still needs it for prefix commands.
2. **Channel permissions** — army bots need View Channel, Send
   Messages, and Read Message History in the channel (check channel
   overrides, not just role permissions).
3. **Modes** — run `!doctor`: it shows brain mode (LLM vs local
   slang), limited bots, and per-channel modes. Interaction must be
   on for the channel (`!interact on`, or `!interact all on` after a
   `!quiet`). Ambient replies additionally need `!ai` on. A broken
   LLM no longer silences anyone — slang covers automatically.
4. **Are they online?** `!status` / `/token list`. A label wake only
   works if that bot is online; generic `jarvis ...` needs any bot up.
5. **Cooldown** — direct address is rate-limited per user for a few
   seconds; wait a beat and try again.


## Commands

Everything is owner-only. `/token` replies are always ephemeral (private),
since adding bots means pasting raw tokens.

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

### Prefix — `!` by default

| Command | What it does |
| --- | --- |
| `!help` | This list, in Discord |
| `!jvc` | Bring the whole army into your voice channel |
| `!summon <label>` | One bot to your channel |
| `!leave` | Everyone out of voice |
| `!vcfollow [off]` | Army follows you between voice channels (survives restarts) |
| `!vcmute` / `!vcunmute` | Server-mute/unmute the army here |
| `!listen <label\|all\|off>` | Ears on/off; applies immediately if already in voice |
| `!say <label> <words>` | Make one bot speak |
| `!mock [words]` | Up to 8 bots repeat the last message (or your words) in voice |
| `!chat [@user] [label]` / `!endchat` | Pin/unpin a bot to a person here |
| `!convo [turns] [topic]` / `!stopconvo` | Bots talk to each other; stop it early |
| `!react [emoji]` | Army reacts to your message |
| `!interact [on\|off\|all on\|all off]` | Master switch for people talking to bots (default on) |
| `!ai [off]` / `!reactmode [off]` / `!autochat [on\|off\|auto]` | Ambient reply / reaction / bot-banter modes (banter default: auto) |
| `!rate <0.02-1>` | Reaction-mode probability |
| `!status` | Quick counts |
| `!doctor` | Full diagnostic: bots, voice, ears, sessions, modes, model, TTS, encryption, uptime |
| `!names` | List bots: label, display name, online/offline |
| `!rename <old-label\|@bot> <new name...>` | Rename a bot for real: sets its **server nickname** in every server it's in (multi-word, up to 32 chars). Internal label becomes a unique slug of the name; old label still works for commands/wake. `!rename <old> reset` clears the nickname back to default |
| `!pitch <label> <0.7-1.4>` | Set a bot's voice pitch |
| `!reset` | Wipe conversation memory and sessions |
| `!vibe chill\|normal\|chaotic` | Channel energy: scales banter, chime-ins, ambient, roast heat (budget still caps) |
| `!speed slow\|normal\|fast\|instant\|<0.25-4>` | Chat speed in this channel: scales typing/split/banter/convo/game/pack/chime-in pacing. `!speed` shows current, `!speed global <...>` sets everywhere, `!speed reset` clears the channel override. Pacing only — the per-channel message budget and cooldowns still apply, even on instant |
| `!quiet` | Panic switch: sessions, convos, games, followers, interaction, modes, autojoin all off, everyone leaves voice — bots stay online |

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

## Development

```bash
npm test    # node:test unit tests (no Discord/LLM needed)
npm run lint
```

Tests cover the slang brain (1000 unique lines per bot, per-bot
divergence, no-repeat window, reply classification, banter shape),
the pure helpers, the interaction decision table (wake parsing,
election, cooldowns, ambient odds), the store (encryption roundtrip,
unique labels, corrupt-file backup), brain fallback (LLM 500/empty/
timeout/network and no-LLM mode all answer in slang), intent
fallback helpers, and the banter state migration.
