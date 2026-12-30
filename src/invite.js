// Invite links — pure, no I/O, no discord.js, no tokens.
//
// OAuth2 invite URLs for mother + army bots, with the minimal
// permission integer each role actually uses. Every bit below is
// justified by a real call site; anything not used is excluded on
// purpose (no Administrator, no AttachFiles — nothing sends file
// attachments — no UseExternalEmojis, no ManageNicknames: bots
// only ever rename themselves).
//
// Mother vs army differ because their jobs differ:
//   mother — commands/panels/setup prompts, JTC temp channels
//            (create/delete + move the human in), deleting pasted
//            API keys, !vcmute. She never joins voice herself and
//            never assigns roles, so no Connect/Speak/ManageRoles.
//   army   — chat + voice life: join/speak in VC, rename self,
//            assign safe roles on request ("give me X role").
//            No channel management, no message deletion.
//
// Client ids come from runtime bot records / the mother client
// (rec.discordId, mother.user.id) — never from tokens.

const bit = (n) => 1n << BigInt(n);

// name -> { bit, why }. `why` is shown on the Invite page so the
// permission ask is never a mystery integer.
export const PERMISSION_BITS = Object.freeze({
  ViewChannel: {
    bit: bit(10),
    why: 'see the channels the bots hang out in'
  },
  SendMessages: {
    bit: bit(11),
    why: 'talk in chat'
  },
  ManageMessages: {
    bit: bit(13),
    why: 'delete API keys pasted in chat before anyone reads them'
  },
  EmbedLinks: {
    bit: bit(14),
    why: 'config panels, setup and access embeds'
  },
  ReadMessageHistory: {
    bit: bit(16),
    why: 'read recent messages for context, reactions and replies'
  },
  AddReactions: {
    bit: bit(6),
    why: 'react to messages and welcomes'
  },
  Connect: {
    bit: bit(20),
    why: 'join voice channels'
  },
  Speak: {
    bit: bit(21),
    why: 'talk in voice'
  },
  MuteMembers: {
    bit: bit(22),
    why: '!vcmute silences the army bots in voice'
  },
  MoveMembers: {
    bit: bit(24),
    why: 'join-to-create moves people into their temp voice channel'
  },
  UseVoiceActivity: {
    bit: bit(25),
    why: 'speak in voice without push-to-talk'
  },
  ChangeNickname: {
    bit: bit(26),
    why: 'bots rename themselves (!rename)'
  },
  ManageRoles: {
    bit: bit(28),
    why: 'give safe roles when people ask ("give me X role"); '
      + 'the bot role must sit above the roles it hands out'
  },
  ManageChannels: {
    bit: bit(4),
    why: 'join-to-create makes and cleans up temp voice channels'
  },
  SendMessagesInThreads: {
    bit: bit(38),
    why: 'reply inside threads, not just top-level channels'
  },
  ViewAuditLog: {
    bit: bit(7),
    why: 'see who added the bot so setup/access instructions '
      + 'DM the right person'
  }
});

const CHAT_BITS = [
  'ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory',
  'AddReactions', 'SendMessagesInThreads', 'ViewAuditLog'
];

export const INVITE_PERMISSION_NAMES = Object.freeze({
  mother: Object.freeze([
    ...CHAT_BITS,
    'ManageMessages', 'ManageChannels', 'MoveMembers', 'MuteMembers'
  ]),
  army: Object.freeze([
    ...CHAT_BITS,
    'Connect', 'Speak', 'UseVoiceActivity', 'ChangeNickname',
    'ManageRoles'
  ])
});

// Named bits -> { names, permissions: BigInt, total: string }.
// Unknown names throw: a typo must never silently widen or drop
// a permission.
export function permissionsFromNames(names = []) {
  let total = 0n;
  const clean = [];
  for (const name of names ?? []) {
    const def = PERMISSION_BITS[name];
    if (!def) throw new Error(`unknown permission: ${name}`);
    if (clean.includes(name)) continue;
    clean.push(name);
    total |= def.bit;
  }
  return { names: clean, permissions: total, total: total.toString() };
}

// role: 'mother' | 'army'. Returns names + integer (BigInt + string)
// + per-bit justification rows for display.
export function invitePermissions(role = 'army') {
  const names = INVITE_PERMISSION_NAMES[role];
  if (!names) throw new Error(`unknown invite role: ${role}`);
  const { permissions, total } = permissionsFromNames(names);
  return {
    role,
    names: [...names],
    permissions,
    total,
    bits: names.map((name) => ({
      name,
      bit: PERMISSION_BITS[name].bit.toString(),
      why: PERMISSION_BITS[name].why
    }))
  };
}

export const MOTHER_PERMISSIONS = invitePermissions('mother').permissions;
export const ARMY_PERMISSIONS = invitePermissions('army').permissions;

const CLIENT_ID_RE = /^\d{5,25}$/;
export const isClientId = (v) => CLIENT_ID_RE.test(String(v ?? '').trim());

const toPermissionsInt = (permissions) => {
  if (typeof permissions === 'bigint') return permissions;
  if (Array.isArray(permissions)) {
    return permissionsFromNames(permissions).permissions;
  }
  if (typeof permissions === 'number'
    && Number.isSafeInteger(permissions) && permissions >= 0) {
    return BigInt(permissions);
  }
  if (typeof permissions === 'string' && /^\d+$/.test(permissions.trim())) {
    return BigInt(permissions.trim());
  }
  throw new Error('permissions must be a non-negative integer or name list');
};

// https://discord.com/oauth2/authorize?client_id=…&permissions=…
//   &scope=bot+applications.commands
// Throws on a bad client id so a token can never be pasted into
// an invite link by mistake (tokens are not snowflakes).
export function inviteUrl(clientId, permissions = ARMY_PERMISSIONS) {
  const id = String(clientId ?? '').trim();
  if (!isClientId(id)) throw new Error('invite needs a bot client id');
  const perms = toPermissionsInt(permissions);
  if (perms < 0n) throw new Error('permissions must not be negative');
  const params = new URLSearchParams({
    client_id: id,
    permissions: perms.toString(),
    scope: 'bot applications.commands'
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

export const motherInviteUrl = (clientId) =>
  inviteUrl(clientId, MOTHER_PERMISSIONS);
export const armyInviteUrl = (clientId) =>
  inviteUrl(clientId, ARMY_PERMISSIONS);
export const roleInviteUrl = (clientId, role = 'army') =>
  inviteUrl(clientId, invitePermissions(role).permissions);

// Discord profile link for a user id (access button target).
export function userProfileUrl(userId) {
  const id = String(userId ?? '').trim();
  if (!isClientId(id)) throw new Error('profile link needs a user id');
  return `https://discord.com/users/${id}`;
}
