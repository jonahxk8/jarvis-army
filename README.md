# jarvis-army

One "mother" Discord bot that commands a pool of other bots — the army.
Every army bot runs the JARVIS persona (`persona/jarvis.md`) — normal
group-chat slang, not a butler — each with its own label, voice pitch,
personality trait, and seeded slang voice, so they feel like people
rather than clones. They reply to users, banter with each other on
their own, join voice, listen, talk back, react, and follow you
between channels. You control all of it; nobody else can.

**No LLM key needed.** The built-in slang brain (`src/lines.js`) is a
combinatorial bank — 32 categories, 646 cores, openers and tails —
giving every bot 1000+ unique lines in its own voice, with contextual
replies (greetings, questions, roasts, hype, food, gaming, sad/mad,
and more) and bot-to-bot banter exchanges. An LLM is optional polish:
if configured it answers first, and on any failure the slang brain
covers instantly, so the bots never go silent.

## How it works

| File | Job |
| --- | --- |
| `src/index.js` | Mother bot: `/token` slash commands, message/voice routing, shutdown |
| `src/army.js` | Spawning/killing pool bots, attaching ears |
| `src/store.js` | Token pool on disk, AES-256-GCM encrypted when `TOKENS_KEY` is set |
| `src/brain.js` | Chat brain: optional LLM (any OpenAI-compatible API) with slang fallback, per-bot/per-channel memory |
| `src/lines.js` | Local slang brain: 1000+ lines per bot, contextual replies, banter exchanges — pure, unit tested |
| `src/intents.js` | Intent sets + disallowed-intents detection for the limited-mode fallback |
| `src/chat.js` | Text interaction (wake/mention/reply-to/DM/ambient), sessions, convos, reactions |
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
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | no | Optional OpenAI-compatible chat API (all three or none). Unset = local slang brain; broken/down = slang fallback |
| `TOKENS_KEY` | strongly recommended | Encrypts stored bot tokens at rest; any long random string |
| `STT_BASE_URL` / `STT_API_KEY` / `STT_MODEL` | no | Speech-to-text; defaults to the LLM provider. Unset = ears off, chat/TTS unaffected |
| `ELEVENLABS_API_KEY` | no | Use ElevenLabs TTS instead of free Google TTS |
| `OPENAI_API_KEY` | no | Use OpenAI TTS (if no ElevenLabs key) |
| `BOOTSTRAP_TOKENS` | no | Seed the pool on boot: `label:token,label2:token2` |
| `PREFIX` | no | Prefix-command prefix, default `!` (multi-char works) |
| `DATA_DIR` | no | Where `tokens.json`/`state.json` live, default `./data` |
| `PORT` | no | Health endpoint port, default `8080` |
| `MAX_BOTS` | no | Pool cap, default `40` |
| `JOIN_STAGGER_MS` | no | Delay between bot logins/joins, default `1200` |
| `BOOT_GRACE_MS` | no | Wait before spawning the pool on boot, default `3000` |
| `AUTOCHAT_MIN_MS` / `AUTOCHAT_MAX_MS` | no | Banter interval window, default 60s–180s |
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
Interaction is **on by default** in every channel. Exactly one bot
answers each message; the whole army never piles on.

| How | Example | Who answers |
| --- | --- | --- |
| Say the name | `jarvis what do you think` · `hey jarvis, status?` | One elected bot (whoever spoke least recently, or the one you last talked to) |
| Use a bot's label | `friday thoughts?` | That bot |
| @mention | `@jarvis2 you seeing this` | That bot (one of them, if you mention several) |
| Reply to a bot's message | (Discord reply) `say more` | That same bot, keeping the thread |
| DM a bot | `hello` | The bot you DM'd |
| Pinned session | owner runs `!chat @you` | That bot answers you here for 12 turns; say `stop` or `bye` to end it early |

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
prefixes) are never treated as chat; a short per-user cooldown stops
wake-word spam; bot messages don't trigger interaction. Owner
controls: `!interact off` silences wake/mention/reply-to in a channel
(`!interact all off` everywhere, including new channels; DMs and
pinned sessions still work), `!ai off` stops ambient, `!quiet` stops
everything.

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
| `!rename <old> <new>` | Rename a bot (labels are always unique) |
| `!pitch <label> <0.7-1.4>` | Set a bot's voice pitch |
| `!reset` | Wipe conversation memory and sessions |
| `!quiet` | Panic switch: sessions, convos, followers, interaction, modes, autojoin all off, everyone leaves voice — bots stay online |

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
