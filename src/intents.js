// Pure intent selection — no discord.js, so it is unit testable.
// army.js maps these names onto GatewayIntentBits.
//
// MessageContent is a privileged intent: if the owner never enabled
// it for an army app in the Developer Portal, login is rejected with
// "disallowed intents" and that bot used to just stay offline. The
// limited set drops it (mentions and DMs still carry content), so
// the bot comes online and can still talk.

export const FULL_INTENTS = Object.freeze([
  'Guilds', 'GuildVoiceStates', 'GuildMessages', 'DirectMessages',
  'MessageContent'
]);

export const LIMITED_INTENTS = Object.freeze(
  FULL_INTENTS.filter((name) => name !== 'MessageContent' && name !== 'GuildMembers'));

export const intentsFor = ({ limited = false } = {}) =>
  [...(limited ? LIMITED_INTENTS : FULL_INTENTS)];

// Discord close code 4014 = disallowed intents.
export function isDisallowedIntentsError(error) {
  if (!error) return false;
  if (error.code === 4014 || error.code === '4014') return true;
  return /disallowed intents|privileged intent/i.test(String(error.message ?? error));
}
