import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { config, log } from './core.js';
import { store } from './store.js';
import {
  capSpokenReply, currentVoiceChannel, destroyPlayer,
  hasVoiceConnection, join, leave, listen, registerArmyBotIds,
  speak, unlisten, voiceProfileForBot, voiceSlotsOf
} from './voice.js';
import { pickFiller } from './speak-engine.js';
import { isBlacklisted } from './channels.js';
import { adoptExternalTemp, externalTemps } from './jtc.js';
import { guildApproved } from './whitelist.js';
import { raiseAlert, resolveAlert } from './alert-sink.js';
import { maySpeak, think } from './brain.js';
import {
  contextStore, handleMemberJoin, onMessage as chatMessage, setResponderPool
} from './chat.js';
import { saveState, state } from './state.js';
import {
  claimJoinDm, markAutoLeft, registerGuildJoin
} from './whitelist.js';
import { joinDmRecipients, resolveInviter } from './inviter.js';
import { botAllowedInGuild, isScopedBot } from './mybot.js';
import { accessPayload } from './access.js';
import { resolveMigrationJoin } from './migration.js';
import { logEvent } from './logging.js';
import { systemEnabled, voiceGate } from './v3.js';
import { listGroups } from './config.js';
import { maybeSlangInsert, moodFor, vcOrder } from './advanced.js';
import { soundboardBits, vcSilencePrompt, voiceGameLines } from './content.js';
import { redactTokens } from './util.js';
import { intentsForTier, isDisallowedIntentsError } from './intents.js';
import { reapplyNickname, summarizeNickResults } from './names.js';
import {
  isAsleep, onSleepTransition, registerBot, unregisterBot, wakeBots
} from './alive.js';

export const live = new Map();

// index.js registers this: army-bot join into an approved guild
// where mother is present -> setup DM to inviter + owner.
let guildJoinPromptHook = null;
export function setGuildJoinPromptHook(fn) {
  guildJoinPromptHook = typeof fn === 'function' ? fn : null;
}
const spawning = new Set();

const intentBits = (tier) =>
  intentsForTier(tier).map((name) => GatewayIntentBits[name]);

// Sleep transitions and voice: a bot that falls asleep leaves VC
// (nobody wants a snoring bot in channel); ears re-attach on wake
// if it is somehow still connected.
onSleepTransition(async (t) => {
  const client = live.get(t.rec.id);
  if (!client) return;
  if (t.to === 'asleep') {
    detachEars(client);
    leave(client, 'sleep'); // every guild: sleeping bots sit out
  } else if (t.rec.listener && hasVoiceConnection(client)) {
    attachEars(client, t.rec);
  }
});

// --- real Discord identity ---------------------------------------
//
// Wake matching must answer to the name people actually see in
// Discord (username "xo", global name "XO", a guild nickname),
// not just the internal label / !rename displayName. Identity is
// captured from Discord on spawn and refreshed on member/user
// update events (army client here, mother in index.js) into the
// store record; wakeNames are derived, never stored.

const nameOf = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// Every name this bot answers to, deduped case-insensitively:
// label, rename display name, aliases, Discord username, global
// display name, and every known guild nickname.
export function wakeNamesFor(rec, client = null) {
  const seen = new Set();
  const out = [];
  const push = (v) => {
    const name = nameOf(v);
    if (!name || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    out.push(name);
  };
  push(rec?.label);
  push(rec?.displayName);
  for (const alias of rec?.aliases ?? []) push(alias);
  push(client?.user?.username);
  push(rec?.discordUsername);
  push(client?.user?.globalName);
  push(rec?.discordDisplayName);
  push(client?.user?.displayName);
  for (const nick of Object.values(rec?.nicknamesByGuild ?? {})) push(nick);
  return out;
}

// A member's real guild nickname, or null. member.displayName
// falls back to global name / username when there is no nickname,
// so only trust it when it differs from both.
function nicknameOf(member, user) {
  const nick = nameOf(member?.nickname);
  if (nick) return nick;
  const shown = nameOf(member?.displayName);
  if (shown && shown !== nameOf(user?.globalName)
    && shown !== nameOf(user?.username)) return shown;
  return null;
}

const sameNicknames = (a, b) => {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

// Refresh one bot's stored Discord identity from whatever source
// is at hand: its own client (ready cache sweep of every guild's
// members.me), a GuildMember (member update / join / voice), or a
// User (user update). Works with client=null for mother-side
// refreshes of offline bots. Writes via store.update only when
// something actually changed; returns the current record.
//
// Intent tiers: GuildMemberUpdate/Available need GuildMembers
// (tier 0 only). Tier >= 1 bots still get identity from the ready
// cache here, from mother events (index.js), and from chat-side
// message guild member lookup.
export function refreshBotIdentity(client, rec, { guildId = null, member = null, user = null } = {}) {
  const current = (rec?.id && store.byId(rec.id)) || rec;
  if (!current?.id) return current ?? null;
  try {
    const selfId = client?.user?.id ?? current.discordId ?? null;
    // Never absorb someone else's identity: a member/user source
    // must be this bot (when we know its Discord id at all).
    const memberId = member?.id ?? member?.user?.id ?? null;
    if (member && selfId && memberId && String(memberId) !== String(selfId)) {
      return current;
    }
    const srcUser = user ?? member?.user ?? client?.user ?? null;
    if (srcUser?.id && selfId && String(srcUser.id) !== String(selfId)) {
      return current;
    }

    const patch = {};
    const discordId = client?.user?.id ?? srcUser?.id ?? memberId ?? null;
    if (discordId && String(discordId) !== String(current.discordId ?? '')) {
      patch.discordId = String(discordId);
    }
    const username = nameOf(srcUser?.username);
    if (username && username !== current.discordUsername) {
      patch.discordUsername = username;
    }
    // Global display name: an explicit null (removed) clears it,
    // but a partial user must not wipe what we already know.
    if (srcUser && !srcUser.partial && 'globalName' in srcUser) {
      const global = nameOf(srcUser.globalName);
      if (global !== (current.discordDisplayName ?? null)) {
        patch.discordDisplayName = global;
      }
    } else {
      const shown = nameOf(srcUser?.displayName);
      if (shown && shown !== username
        && shown !== current.discordDisplayName) {
        patch.discordDisplayName = shown;
      }
    }

    const nicknames = { ...(current.nicknamesByGuild ?? {}) };
    const applyMember = (gid, m) => {
      if (!gid || !m) return;
      const nick = nicknameOf(m, m.user ?? srcUser);
      if (nick) nicknames[String(gid)] = nick;
      else delete nicknames[String(gid)];
    };
    if (member) {
      applyMember(guildId ?? member.guild?.id ?? member.guildId, member);
    } else if (client?.guilds?.cache) {
      // Ready / guild-create sweep: members.me is this bot's own
      // member object in each guild it can see.
      for (const guild of client.guilds.cache.values()) {
        if (guildId && String(guild.id) !== String(guildId)) continue;
        applyMember(guild.id, guild.members?.me ?? null);
      }
    }
    if (!sameNicknames(nicknames, current.nicknamesByGuild ?? {})) {
      patch.nicknamesByGuild = nicknames;
    }

    if (!Object.keys(patch).length) return current;
    return store.update(current.id, patch) ?? current;
  } catch (e) {
    log.warn(`[${current.label}] identity refresh failed: ${e.message}`);
    return current;
  }
}

// chat.js elects one responder per human message from this pool; it
// can't import army.js itself (circular), so army registers the list.
// Entries carry the bot's real Discord identity + derived wakeNames
// so chat/interact can match "Xo hi" in the message's guild.
setResponderPool(() => [...live.entries()]
  .map(([id, client]) => {
    const rec = store.byId(id) ?? client.jarvis;
    const discordUsername = nameOf(client.user?.username)
      ?? rec?.discordUsername ?? null;
    const discordDisplayName = nameOf(client.user?.globalName)
      ?? rec?.discordDisplayName ?? null;
    return {
      id, label: rec?.label, displayName: rec?.displayName, aliases: rec?.aliases,
      discordId: client.user?.id,
      discordUsername, username: discordUsername,
      discordDisplayName, globalName: discordDisplayName,
      globalDisplayName: discordDisplayName,
      nicknamesByGuild: { ...(rec?.nicknamesByGuild ?? {}) },
      wakeNames: wakeNamesFor(rec, client),
      // Intent status: limited = no Message Content (guild content
      // arrives empty; mother drives wake/chat for these bots).
      limited: Boolean(rec?.limited),
      membersLimited: Boolean(rec?.membersLimited),
      client, rec
    };
  })
  .filter((e) => e.rec && e.discordId));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function spawn(rec, retries = 3) {
  if (live.has(rec.id) || spawning.has(rec.id)) return live.get(rec.id) ?? null;
  spawning.add(rec.id);
  let tier = 0; // intent fallback tier, see intents.js
  try {
    for (let attempt = 1; attempt <= retries; attempt++) {
      const client = new Client({
        intents: intentBits(tier), partials: [Partials.Channel],
        // People-only pings: nothing parses by default; explicit
        // allowedMentions.users on a send is the only way to ping.
        allowedMentions: { parse: [], roles: [], repliedUser: false }
      });
      client.jarvis = rec;
      client.on(Events.MessageCreate, (m) => chatMessage(client, rec, m));
      // Identity refresh: nickname/username/global-name changes
      // land in the store so wake matching tracks Discord live.
      // GuildMemberUpdate/Available need the GuildMembers intent
      // (tier 0); higher tiers rely on the ready sweep below,
      // mother events, and chat-side member lookup.
      const isSelf = (id) => id
        && String(id) === String(client.user?.id ?? rec.discordId ?? '');
      client.on(Events.GuildMemberUpdate, (_old, member) => {
        if (isSelf(member?.id)) {
          refreshBotIdentity(client, rec,
            { guildId: member.guild?.id, member });
        }
      });
      client.on(Events.GuildMemberAvailable, (member) => {
        if (isSelf(member?.id)) {
          refreshBotIdentity(client, rec,
            { guildId: member.guild?.id, member });
        }
      });
      client.on(Events.UserUpdate, (_old, user) => {
        if (isSelf(user?.id)) refreshBotIdentity(client, rec, { user });
      });
      // Joined a new guild: capture whatever nickname it has
      // there, and register server access — a guild no bot has
      // been approved for starts pending until the bot owner
      // approves it. Instant leave (default on): this bot
      // leaves at once; mother DMs the guild owner the access
      // flow and leaves too. Approved/pre-approved guilds stay.
      client.on(Events.GuildCreate, async (guild) => {
        // Bring-your-own bot outside its home server: leave at
        // once, no registration, no DM — it only exists there.
        if (isScopedBot(rec) && !botAllowedInGuild(rec, guild.id)) {
          logEvent('mybot-scope-leave', {
            bot: rec.label, detail: `guild ${guild.id} not its home`
          });
          guild.leave?.().catch(() => {});
          return;
        }
        refreshBotIdentity(client, rec, { guildId: guild.id });
        // Migration target auto-approve (see index.js): checked
        // before registration so an army-first join into the new
        // server sticks instead of instant-leaving.
        try {
          const mig = await resolveMigrationJoin(state, guild, {
            fetchInvite: async (code) => {
              const inv = await client.fetchInvite(code)
                .catch(() => null);
              return inv?.guild?.id
                ? { guildId: inv.guild.id,
                    guildName: inv.guild.name }
                : null;
            }
          });
          if (mig.approved) {
            saveState();
            logEvent('migration-target-approved', {
              bot: rec.label,
              detail: `guild ${guild.id} via ${mig.via} (${mig.jobId})`
            });
          }
        } catch (e) { log.warn('migration join', e.message); }
        try {
          const result = registerGuildJoin(state, guild, {
            botOwnerId: config.ownerId, source: 'army-join'
          });
          if (result.changed) {
            saveState();
            logEvent(`whitelist-${result.status}`, {
              bot: rec.label,
              detail: `guild ${guild.id} via army join`
            });
          }
          if (!result.leave && result.status === 'approved'
            && !isScopedBot(rec) && guildJoinPromptHook) {
            Promise.resolve(guildJoinPromptHook({
              guild, rec, client
            })).catch((e) => log.warn('army-join setup', e.message));
          }
          if (result.leave && guild.leave) {
            // Access DM to the inviter (audit log) + guild
            // owner before leaving, deduped and claimed 1h
            // per guild + person so mother + army racing the
            // join never double-DM anyone; covers army-only
            // guilds. Audit unavailable = owner only.
            const dm = (async () => {
              const inviter = await resolveInviter(guild, {
                botId: client.user?.id ?? rec.discordId ?? null
              }).catch(() => null);
              const owner = guild.ownerId
                ? await client.users.fetch(guild.ownerId)
                  .catch(() => null)
                : null;
              const recipients = joinDmRecipients({ inviter, owner })
                .filter((r) => r.user?.send)
                .filter((r) => claimJoinDm(state, guild.id, r.id,
                  { kind: 'leave' }));
              if (!recipients.length) return null;
              saveState();
              const payload = {
                ...accessPayload({
                  ownerId: config.ownerId, status: result.status,
                  guildName: guild.name ?? null,
                  forceClassic: true, hideInvite: true
                }),
                allowedMentions: { parse: [] }
              };
              for (const recipient of recipients) {
                await recipient.user.send(payload).catch(() => null);
              }
              return null;
            })().catch(() => null);
            dm.finally(() => guild.leave()
              .then(() => {
                markAutoLeft(state, guild.id, Date.now(),
                  'instant-leave');
                saveState();
                logEvent('whitelist-instant-leave', {
                  bot: rec.label,
                  detail: `guild ${guild.id} via army join`
                });
              })
              .catch(() => {}));
          }
        } catch (e) { log.warn('whitelist', e.message); }
      });
      // Left/kicked: that guild's nickname no longer wakes it.
      client.on(Events.GuildDelete, (guild) => {
        const current = store.byId(rec.id) ?? rec;
        if (current.nicknamesByGuild?.[guild.id]) {
          const nicknamesByGuild = { ...current.nicknamesByGuild };
          delete nicknamesByGuild[guild.id];
          store.update(rec.id, { nicknamesByGuild });
        }
      });
      // Welcome squad: every bot with GuildMembers sees the join;
      // chat.js dedupes/batches so only one welcome fires.
      client.on(Events.GuildMemberAdd, (member) => {
        handleMemberJoin(member, client).catch((e) =>
          log.warn('welcome', e.message));
      });
      client.on(Events.Error, (e) => log.error(`[${rec.label}]`, e.message));
      // Register the ready waiter BEFORE login — ClientReady can fire
      // during login, and a listener added after would wait forever.
      let readyTimer = null;
      const ready = new Promise((res, rej) => {
        client.once(Events.ClientReady, res);
        readyTimer = setTimeout(() => rej(new Error('ready timeout')), 30000);
      });
      ready.catch(() => {}); // login may fail first; don't leak a rejection
      try {
        await client.login(rec.token);
        await ready;
        const limited = tier >= 2;
        const membersLimited = tier >= 1;
        store.update(rec.id, {
          discordId: client.user.id, lastError: null, limited, membersLimited
        });
        // Capture real Discord identity (username / global name /
        // guild nicknames) so "Xo hi" wakes it with no !rename.
        refreshBotIdentity(client, rec);
        live.set(rec.id, client);
        // Scoped own bot: leave any guild that is not its home
        // (added elsewhere while offline, scope changed, ...).
        if (isScopedBot(rec)) {
          for (const guild of client.guilds.cache.values()) {
            if (!botAllowedInGuild(rec, guild.id)) {
              guild.leave?.().catch(() => {});
            }
          }
        }
        registerBot(client, rec);
        registerArmyBotIds([client.user.id]);
        // Health alerts: a clean spawn resolves death/token issues.
        // Landing on a fallback intent tier means an intent really
        // is revoked in the dev portal — raise that instead.
        resolveAlert('bot-died', rec.label);
        resolveAlert('token-invalid', rec.label);
        if (tier > 0) {
          raiseAlert({
            kind: 'intent-revoked', subject: rec.label,
            detail: tier === 1
              ? 'running without GuildMembers intent'
              : 'running without Message Content intent'
          });
        } else resolveAlert('intent-revoked', rec.label);
        log.info(limited
          ? `online (limited, no Message Content intent): ${rec.label} — guild chat is mother-driven for this bot, mentions/DMs direct; enable Message Content in the Developer Portal + restart for direct guild chat`
          : membersLimited
            ? `online (no GuildMembers intent): ${rec.label} — chat fine, welcome squad relies on mother for join events`
            : `online: ${rec.label}`);
        // Re-apply a persisted rename as guild nicknames (best-
        // effort, skips servers already correct, never blocks boot).
        if (rec.displayName) {
          reapplyNickname(client, rec)
            .then((results) => {
              // Nicknames just (re)applied: re-capture identity in
              // case no GuildMemberUpdate fired (intent tier >= 1).
              refreshBotIdentity(client, rec);
              const summary = summarizeNickResults(results, rec.displayName);
              if (summary) log.info(`[${rec.label}] rename re-apply: ${summary}`);
            })
            .catch((e) => log.warn(`[${rec.label}] rename re-apply failed: ${e.message}`));
        }
        return client;
      } catch (e) {
        client.destroy();
        // Privileged intent off for this app: drop one tier and
        // retry instead of leaving the bot offline forever. Tier 1
        // loses GuildMembers only; tier 2 also loses MessageContent.
        if (tier < 2 && isDisallowedIntentsError(e)) {
          tier++;
          store.update(rec.id, {
            membersLimited: tier >= 1, limited: tier >= 2
          });
          log.warn(`${rec.label}: disallowed intents — retrying at intent tier ${tier} (${tier === 1 ? 'no GuildMembers' : 'no MessageContent'})`);
          attempt--; // the fallback retry is not a failed attempt
          continue;
        }
        store.update(rec.id, { lastError: redactTokens(e.message).slice(0, 200) });
        if (/invalid|unauthori/i.test(e.message)) {
          store.update(rec.id, { enabled: false });
          raiseAlert({
            kind: 'token-invalid', subject: rec.label,
            detail: 'login rejected; bot disabled until a new token is added'
          });
          throw e;
        }
        if (attempt === retries) {
          raiseAlert({
            kind: isDisallowedIntentsError(e)
              ? 'intent-revoked' : 'bot-died',
            subject: rec.label,
            detail: redactTokens(e.message).slice(0, 160)
          });
          throw e;
        }
        const wait = 2000 * 3 ** (attempt - 1);
        log.warn(`${rec.label}: ${e.message} — retry ${wait}ms`);
        await sleep(wait);
      } finally {
        clearTimeout(readyTimer);
      }
    }
  } finally { spawning.delete(rec.id); }
}

export async function spawnAll() {
  if (config.grace) await sleep(config.grace);
  for (const rec of store.enabled().slice(0, config.maxBots)) {
    await spawn(rec).catch(() => {});
    await sleep(config.stagger);
  }
}

export function kill(rec) {
  const c = live.get(rec.id);
  unregisterBot(rec);
  if (!c) return;
  live.delete(rec.id);
  leave(c, 'kill'); // every guild; guards a missing user itself
  if (c.user?.id) destroyPlayer(c.user.id);
  c.destroy();
}

export const killAll = () => store.all().forEach(kill);

// Which guild a voice channel lives in, from any live client's
// cache (army has no mother reference). Null when nobody can see it.
export function voiceGuildOf(channelId) {
  for (const client of live.values()) {
    for (const guild of client.guilds.cache.values()) {
      if (guild.channels.cache.has(channelId)) return guild.id;
    }
  }
  return null;
}

export { currentVoiceChannel };

export async function joinAll(channelId, { wake = false } = {}) {
  // Blacklist/unapproved wins even for an owner summon-all. A
  // mere allowlist miss does not: someone else's J2C temp (Bleed
  // voicemaster) with the owner/human in it is joinable.
  const guildId = voiceGuildOf(channelId);
  if (guildId && !voiceGate(state, guildId, channelId)) {
    const guild = [...live.values()]
      .map((c) => c.guilds?.cache?.get(guildId)).find(Boolean);
    const humans = guild ? humansInVc(guild, channelId) : 0;
    const hard = !guildApproved(state, guildId)
      || isBlacklisted(state.guilds?.[guildId]?.channelAccess, channelId);
    if (hard || (humans === 0 && !externalTemps.has(channelId))) {
      log.warn(`joinAll refused: ${channelId} is not on the voice allowlist`);
      return 0;
    }
    adoptExternalTemp({ channelId, guildId });
  }
  // Owner explicitly bringing the army in wakes sleepers; autopilot
  // wander-join never does (it filters awake bots itself).
  if (wake) wakeBots([...live.keys()].map((id) => store.byId(id)).filter(Boolean));
  // Group leaders first, then relationship order (allies adjacent).
  const leaderIds = new Set(listGroups(state)
    .filter((g) => !g.guildId || !guildId || g.guildId === guildId)
    .map((g) => g.leaderId).filter(Boolean));
  let entries = [...live.entries()]
    .map(([id, client]) => ({ id, client, rec: store.byId(id) }))
    .filter(({ id, rec }) => rec?.enabled && (wake || !isAsleep(id)));
  entries = [
    ...entries.filter((e) => leaderIds.has(e.id)),
    ...vcOrder(state, entries.filter((e) => !leaderIds.has(e.id)))
  ];
  let n = 0;
  for (const { client, rec } of entries) {
    try {
      await join(client, channelId, { summonedByOwner: wake });
      if (rec.listener) attachEars(client, rec, guildId);
      n++;
    } catch (e) { log.warn(`join ${rec.label}: ${e.message}`); }
    await sleep(config.stagger);
  }
  return n;
}

const soundboardAt = new Map(); // botId -> last soundboard bit

export function humansInVc(guild, channelId) {
  if (!guild || !channelId) return 0;
  const ids = new Set();
  const channel = guild.channels?.cache?.get(channelId);
  for (const m of channel?.members?.values?.() ?? []) {
    if (!m.user?.bot) ids.add(m.id);
  }
  for (const vs of guild.voiceStates?.cache?.values?.() ?? []) {
    if (vs.channelId === channelId && vs.member && !vs.member.user?.bot) {
      ids.add(vs.id);
    }
  }
  return ids.size;
}

// Ears may attach in a guild slot when allowlisted, or in an
// adopted/human-occupied external temp; never blacklisted or in
// an unapproved server.
const earsAllowedHere = (client, guildId, channelId) => {
  if (!guildId || !channelId) return false;
  if (!guildApproved(state, guildId)) return false;
  if (isBlacklisted(state.guilds?.[guildId]?.channelAccess, channelId)) {
    return false;
  }
  if (voiceGate(state, guildId, channelId)) return true;
  const guild = client.guilds?.cache?.get(guildId) ?? null;
  if (humansInVc(guild, channelId) > 0) {
    adoptExternalTemp({ channelId, guildId });
    return true;
  }
  return externalTemps.has(channelId);
};

// Attach ears per bot x guild slot. With guildId, that slot
// only; without, every slot the bot currently holds.
export function attachEars(client, rec, guildId = null) {
  const slots = voiceSlotsOf(client)
    .filter((slot) => !guildId || slot.guildId === guildId)
    .filter((slot) => earsAllowedHere(client, slot.guildId, slot.channelId));
  let attached = false;
  for (const slot of slots) {
    if (attachEarsInGuild(client, rec, slot.guildId, slot.channelId)) {
      attached = true;
    }
  }
  return attached;
}

function attachEarsInGuild(client, rec, guildId, channelId) {
  // Routing pool for voice.js: every live bot with identity +
  // in-VC/awake flags, so "zo you there" routes to zo (who answers
  // in zo's own voice) even when another bot transcribed it.
  const botMeta = (r, c) => ({
    id: r.id, label: r.label, displayName: r.displayName,
    aliases: r.aliases ?? [],
    discordUsername: r.discordUsername ?? c?.user?.username ?? null,
    discordDisplayName: r.discordDisplayName
      ?? c?.user?.globalName ?? null,
    nicknamesByGuild: r.nicknamesByGuild ?? {},
    listener: Boolean(r.listener),
    inChannel: Boolean(c) && currentVoiceChannel(c, guildId) === channelId,
    awake: !isAsleep(r.id)
  });
  return listen(client, async ({
    member, text, replyText, route,
    channelId: heardIn, guildId: heardGuild
  }) => {
    const gid = heardGuild ?? (heardIn ? voiceGuildOf(heardIn) : null);
    if (gid && heardIn && !earsAllowedHere(client, gid, heardIn)) return;
    // Who answers: the routed target when it is another live bot
    // in this VC (think + speak as THAT bot, its voice profile);
    // otherwise the listening bot whose handler ran.
    let speakClient = client;
    let speakRec = rec;
    const targetId = route?.targetIds?.[0] ?? null;
    if (targetId && String(targetId) !== String(rec.id)) {
      const targetClient = live.get(targetId);
      const targetRec = store.byId(targetId);
      if (targetClient && targetRec
        && currentVoiceChannel(targetClient, gid) === heardIn
        && !isAsleep(targetId)) {
        speakClient = targetClient;
        speakRec = targetRec;
      }
    }
    if (isAsleep(speakRec.id)) return; // sleeping bots don't reply
    const contextId = `voice:${heardIn ?? 'unknown'}`;
    const speaker = member?.displayName ?? 'someone';
    const lower = String(text ?? '').toLowerCase();
    const heard = String(replyText ?? text ?? '').trim() || text;
    try {
      contextStore.record(contextId, { speaker, text, bot: false });

      // Soundboard bits: only when a human actually asks, rare.
      const bitKind = /airhorn/.test(lower) ? 'airhorn'
        : /buzzer|wrong answer sound/.test(lower) ? 'buzzer'
          : /dramatic|dun dun/.test(lower) ? 'dramatic'
            : /narrator|previously on/.test(lower) ? 'narrator'
              : /soundboard|record scratch/.test(lower) ? null : undefined;
      if (bitKind !== undefined
        && Date.now() - (soundboardAt.get(speakRec.id) ?? 0) > 2 * 60_000) {
        soundboardAt.set(speakRec.id, Date.now());
        speak(speakClient, soundboardBits(Math.random, bitKind).text,
          voiceProfileForBot(speakRec), { channelId: heardIn, guildId: gid });
        return;
      }

      // Voice games on request: trivia / roast / would-you-rather.
      const gameKind = /\btrivia\b/.test(lower) ? 'trivia'
        : /would you rather|\bwyr\b/.test(lower) ? 'wyr'
          : /roast (me|us|round|battle)/.test(lower) ? 'roast' : null;
      if (gameKind && systemEnabled(state, 'voiceLife')) {
        const cast = [speaker,
          ...[...live.values()]
            .filter((c) => currentVoiceChannel(c, gid) === heardIn)
            .map((c) => store.byId(c.jarvis?.id)?.label).filter(Boolean)];
        for (const line of voiceGameLines(gameKind, cast).slice(0, 3)) {
          speak(speakClient, line, voiceProfileForBot(speakRec),
            { channelId: heardIn, guildId: gid });
        }
        return;
      }
      if (/say something|its quiet|too quiet|silence/.test(lower)
        && systemEnabled(state, 'voiceLife')) {
        speak(speakClient, vcSilencePrompt(), voiceProfileForBot(speakRec),
          { channelId: heardIn, guildId: gid });
        return;
      }

      const mood = systemEnabled(state, 'advanced')
        ? moodFor(state, speakRec.id).mood : null;
      const vibe = state.channels?.[heardIn]?.vibe ?? 'normal';
      // Call-AI filler: if thinking takes noticeably long, a
      // short "hmm" covers the gap instead of dead air. Sparing
      // (coin flip), cached synthesis, never over another bot.
      const fillerTimer = setTimeout(() => {
        if (Math.random() > 0.5) return;
        speak(speakClient, pickFiller(), voiceProfileForBot(speakRec),
          { channelId: heardIn, guildId: gid, backchannel: true, priority: -10 });
      }, 1800);
      fillerTimer.unref?.();
      let reply;
      try {
        reply = await think(speakRec, {
        speaker,
        text: heard,
        others: store.all()
          .filter((b) => b.id !== speakRec.id).map((b) => b.label),
        contextId,
        mood: mood && mood !== 'neutral' ? mood : null,
        vibe,
        ownerTrends: state.trends ?? [], state,
        guildId: gid, channelId: heardIn,
          contextSummary: contextStore.summary(contextId, 8)
        });
      } finally { clearTimeout(fillerTimer); }
      if (systemEnabled(state, 'slangLearning')) {
        reply = maybeSlangInsert(reply, state, Math.random, 0.06, gid);
      }
      reply = capSpokenReply(reply);
      if (!reply) return;
      contextStore.record(contextId,
        { speaker: speakRec.label, text: reply, bot: true });
      speak(speakClient, reply, voiceProfileForBot(speakRec),
        { channelId: heardIn, guildId: gid });

      // Other bots in THIS vc may chime in (cap 2, budget via maySpeak).
      let chimed = 0;
      for (const [id, other] of live) {
        if (chimed >= 2) break;
        if (id === speakRec.id) continue;
        if (currentVoiceChannel(other, gid) !== heardIn) continue;
        const orec = store.byId(id);
        if (!orec || isAsleep(id)) continue;
        if (!orec.listener && Math.random() > 0.35) continue;
        if (!maySpeak(orec, 12000)) continue;
        chimed++;
        speak(other, capSpokenReply(await think(orec, {
          speaker: speakRec.label, text: reply, contextId, vibe, state,
          guildId: gid, channelId: heardIn,
          ownerTrends: state.trends ?? []
        })), voiceProfileForBot(orec),
        { channelId: heardIn, guildId: gid, priority: -1 });
      }
    } catch (e) { log.error('brain', e.message); }
  }, {
    bot: botMeta(rec, client),
    getBots: () => [...live.entries()]
      .map(([id, c]) => {
        const r = store.byId(id);
        return r ? botMeta(r, c) : null;
      })
      .filter(Boolean),
    isAwake: (bot) => !isAsleep(bot?.id ?? rec.id),
    guildId
  });
}

export const detachEars = (client, guildId = null) =>
  unlisten(client, guildId);
