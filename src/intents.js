// Pure intent selection — no discord.js, so it is unit testable.
// army.js maps these names onto GatewayIntentBits.
//
// MessageContent and GuildMembers are privileged intents: if the
// owner never enabled one for an army app in the Developer Portal,
// login is rejected with "disallowed intents" and that bot used to
// just stay offline. Fallback is tiered so one missing intent never
// costs the other:
//   tier 0  everything (chat + member-join events for welcome squad)
//   tier 1  no GuildMembers (chat intact; mother still sees joins)
//   tier 2  no MessageContent either (mentions/DMs still carry
//           content, so the bot comes online and can still talk)

export const FULL_INTENTS = Object.freeze([
  'Guilds', 'GuildVoiceStates', 'GuildMessages', 'DirectMessages',
  'MessageContent', 'GuildMembers'
]);

export const NO_MEMBERS_INTENTS = Object.freeze(
  FULL_INTENTS.filter((name) => name !== 'GuildMembers'));

export const LIMITED_INTENTS = Object.freeze(
  FULL_INTENTS.filter((name) => name !== 'MessageContent' && name !== 'GuildMembers'));

export const INTENT_TIERS = Object.freeze([
  FULL_INTENTS, NO_MEMBERS_INTENTS, LIMITED_INTENTS
]);

export const intentsForTier = (tier = 0) =>
  [...INTENT_TIERS[Math.min(Math.max(tier, 0), INTENT_TIERS.length - 1)]];

export const intentsFor = ({ limited = false } = {}) =>
  [...(limited ? LIMITED_INTENTS : FULL_INTENTS)];

// Discord close code 4014 = disallowed intents.
export function isDisallowedIntentsError(error) {
  if (!error) return false;
  if (error.code === 4014 || error.code === '4014') return true;
  return /disallowed intents|privileged intent/i.test(String(error.message ?? error));
}
