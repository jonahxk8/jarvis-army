# Discord verification path for jarvis-army

> **Verify-current:** Discord changes these thresholds and forms.
> This page was checked against Discord's developer documentation
> on 2026-12-29; re-check the linked official pages before acting
> on any number here. Nothing here is a guarantee of approval, and
> no review timeline is promised by this project — Discord does
> not publish a guaranteed turnaround in the pages checked.

jarvis-army is not one Discord application. The mother bot and
**every army bot is its own Developer Portal application** with its
own token. That fact drives everything below.

## Two separate gates (do not conflate them)

| Gate | Trigger (verify-current) | What it unlocks |
|---|---|---|
| **App verification** | Required for an app to scale **past 100 servers**. Historically the portal surfaces the verification flow once an app is around **75+ servers**, so start preparing there — do not wait for server 100, where an unverified app stops joining new servers. | Joining more than 100 servers; verified badge; App Directory/discovery eligibility |
| **Privileged intent review** | Since **2026-06-10** this is based on **users, not servers**: if more than **10,000 unique users** can see the app across all its servers and it uses (or tries to enable) a privileged intent, Discord notifies you in the Developer Portal and you have **90 days** to apply. Approved access must be **reapplied for annually**. | Continued use of Message Content / Server Members / Presence intents at that scale |

Below both thresholds: toggle the privileged intents you actually
need on each app's **Bot** page in the
[Developer Portal](https://discord.com/developers/applications)
(**Privileged Gateway Intents**) and request the same intents in
code — jarvis-army already does the code side (`src/intents.js`,
with tiered fallback if an intent is missing). A mismatch between
portal and code is a `DisallowedIntents` login failure.

Official reference:
[Getting Started with Privileged Intent Review](https://docs.discord.com/developers/gateway/getting-started-with-privileged-intent-review)
and the
[Discord Developer Policy](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy).

## The army-of-bots caveat

- **Each bot app is verified separately.** There is no fleet-wide
  verification: the mother and each army bot has its own server
  count, its own reachable-user count, its own App Verification
  checklist, and its own privileged-intent application. A pool of
  20 bots heading for 100+ servers each is 20+ applications, not 1.
- Counts are **per application**. In practice the mother usually
  reaches thresholds first (it joins every server); army bots only
  hit them if they are invited just as widely. Track counts per
  app in the portal, not as a fleet total.
- Identity verification is done by the **owner of the developer
  team** that owns the app (through Discord's identity partner,
  Stripe, per Discord's help articles — verify-current). Decide
  team ownership **before** verifying: ownership transfer rules
  tighten after verification, and the person who verifies is the
  accountable owner for every app on that team.
- Do not split bots across applications/teams to dodge a
  threshold, a denial, or rate limits. That reads as evasion
  under the Developer Policy/Terms and can get the whole fleet
  actioned, not just one bot.

## What jarvis-army needs, and how to justify it

Request only what the code uses. jarvis-army requests two
privileged intents and **not** Presence — keep it that way.

### Message Content (`MESSAGE_CONTENT`)

Why: the product is conversational. Bots read ordinary channel
messages to tell when they are being talked to (name-calls,
replies, ongoing threads), to answer in context, and to run the
owner's prefix commands. Slash commands cannot replace this:
there is no interaction event for "someone said the bot's name in
chat" or for ambient conversation the bot is part of. Be specific
in the application — name the features, show screenshots/video of
a name-call conversation working, and explain why interactions
don't cover it. "Needs message content" alone is not a
justification and is the classic denial.

Data handling to state honestly: message text is processed to
generate replies; bounded per-guild memory/receipts derived from
conversations are persisted in the operator's `DATA_DIR` (sealed
at rest when `TOKENS_KEY` is set), with owner forget controls.
Do not claim "nothing is stored" — it isn't true for this
codebase, and an inaccurate application is itself a denial/
enforcement risk.

### Server Members (`GUILD_MEMBERS`)

Why: join/leave/update events drive the welcome squad and
member-aware features (greeting new members, tracking nickname/
role changes for people memory). On-demand member lookups cannot
replace join events — there is no event to react to without the
intent. Note the built-in mitigation: army bots already degrade
gracefully without it (intent tier 1, mother still sees joins),
which is worth stating — it shows the intent is scoped, not
load-bearing for basic chat.

### Presence (`GUILD_PRESENCES`) — do not request

The code does not request it. Requesting an intent you can't
demonstrate a need for hurts the whole submission.

## What to prepare before applying

1. **Team + identity:** apps owned by a developer team whose
   owner can complete identity verification; 2FA and verified
   email on the account(s) (verify-current checklist in the
   portal's **App Verification** tab — it is the source of truth,
   not this page).
2. **App profile:** accurate name, description, icon, and
   install settings for **each** app; Terms of Service and
   Privacy Policy URLs linked where the portal asks for them,
   describing what data is stored (see above) and how users/
   server owners can get it deleted. The service serves both
   publicly (no login) — paste these into the portal:
   `https://jarvis-army-production.up.railway.app/terms` and
   `https://jarvis-army-production.up.railway.app/privacy`
   (source: `src/legal.js`, mirrored in `docs/TERMS.md` /
   `docs/PRIVACY.md`). If the public domain changes, update
   these URLs in the portal to match.
3. **Intent justifications:** one specific write-up per intent
   per app (above), plus screenshots/video evidence of the
   feature working.
4. **Command hygiene:** slash commands for anything that can be
   a slash command (setup, token/key management already are);
   prefix commands are owner-only, which is worth stating.
5. **Data-minimization story:** bounded memory caps, per-guild
   isolation, redacted logs, no sale/sharing of message data,
   forget/delete controls. Keep it accurate to the deployed
   build.
6. **Calendar:** the 90-day application window after a
   privileged-intent notification, and the annual reapplication
   after approval. Missing either window removes intent access
   (the bots fall back to lower intent tiers — chat degrades,
   it does not fully die — but don't rely on that).

## Multi-bot / Terms considerations

- These are **bot accounts** created in the Developer Portal —
  never automate user accounts (self-bots), and never present a
  bot as a human. The army's personas are bot personas; keep
  them clearly bots.
- A fleet that talks a lot can look like spam or inauthentic
  engagement if misused. Keep the built-in budgets/cooldowns on,
  respect channel allowlists and server-owner opt-outs, no
  unsolicited DMs (replies only), and never use the army to
  inflate member/engagement metrics, raid, mass-mention, or
  harass. The Developer Policy and Community Guidelines apply to
  every app in the fleet, and enforcement can hit the team, not
  just one bot.
- Rate limits are per bot token; running more bots to evade
  limits or a verification denial is evasion, not scaling.
- Server owners inviting the army should know they are inviting
  multiple bots that read messages (Message Content) and member
  events — say so in the invite/setup flow and privacy policy.

## Practical sequencing for this project

1. **Now (< 75 servers/app, < 10k users/app):** intents toggled
   per app in the portal; nothing to apply for. Keep justifications
   and ToS/privacy text drafted while it's cheap.
2. **~75 servers on any app:** open that app's App Verification
   tab, work the checklist, finish identity verification before
   growth stalls at 100.
3. **Approaching 10k reachable users on any app:** submit the
   privileged-intent application for that app (don't wait for the
   90-day clock to start), then calendar the annual reapplication.
4. **Repeat per app.** Budget real time for this if the whole
   pool is going public — it is the main operational cost of the
   army model at scale.
