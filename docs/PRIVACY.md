# JARVIS Army — Privacy Policy

Effective December 29, 2026.

## 1. Scope

This policy explains what data JARVIS Army — a set of Discord bots — collects, why, how long it is kept, and how to delete it. It covers the bots themselves; Discord's own privacy policy covers the Discord platform.

## 2. Data we collect

- Discord identifiers: user IDs, usernames and display names, server and channel IDs, and server configuration (which channels and features are enabled).
- Message content the bots can see in channels where they are present, processed to understand context and generate replies.
- Conversation memory: short snippets the bots keep to stay in character and remember people — such as stated preferences, recurring jokes, and topics discussed. Sensitive personal information is refused and not stored as memory.
- Voice input, only in voice channels where listening is enabled: audio is transcribed to text so a bot can respond, and is not kept as recordings.
- API keys a server owner chooses to provide for AI features, stored encrypted at rest and never displayed again.
- Operational logs and backups: event and error metadata needed to run and recover the service, with secrets redacted.

## 3. How data is used

Data is used only to operate the bots: generating replies, remembering conversation context and people, welcoming members, speaking and listening in voice, applying server configuration, preventing abuse, and keeping the service running. We do not sell personal data, and we do not use it for advertising.

## 4. Third-party AI and speech providers

When a server has AI features enabled, relevant message context is sent to the configured AI provider (such as Groq or Google Gemini) to generate a reply. Voice transcription uses a speech-to-text provider (such as Groq Whisper), and spoken replies use a text-to-speech provider (such as Google, ElevenLabs, or OpenAI). Religious questions may query the Quran.com API for sourced verses. Each provider processes that data under its own privacy policy. If AI features are off for a server, replies are generated locally and message content is not sent to an AI provider.

## 5. Retention

Short-term conversation context is kept only as long as needed to follow a discussion. Long-term conversation memory is capped per person and expires: items fade after about 120 days and are deleted by 180 days at the latest, sooner if you erase them. Server configuration and provided API keys are kept until the server removes them or the bots leave. Backups and logs rotate and are overwritten on a rolling basis.

## 6. Deleting your data

Say `jarvis forget me` (or use `!forgetme`) in any server with the bots and they will wipe what they remember about you across their memory stores. Server owners can remove a provided API key at any time with the key-management command, and removing the bots from a server stops further collection there. For anything else — including data a command cannot reach — contact the bot owner (below).

## 7. Security

Bot tokens and provided API keys are stored encrypted at rest, are never shown in chat or logs, and access to service configuration is restricted to the bot owner. No system is perfectly secure, but data collection is kept to what the bots need to function.

## 8. Children

The bots are for people who meet Discord's minimum age requirement in their country. We do not knowingly collect data from children below that age; contact the owner to have such data removed.

## 9. Changes to this policy

This policy may be updated as the bots change. The effective date at the top of this page shows the current version.

## 10. Contact

Questions about these terms, or requests about your data, go to the bot owner on Discord: [Add Friend](https://discord.com/users/763299524789141525) (Discord user ID 763299524789141525).
