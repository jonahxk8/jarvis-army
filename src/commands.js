import { store } from './store.js';
import { attachEars, detachEars, joinAll, live } from './army.js';
import { connections, join, leave, listenerCount, speak } from './voice.js';
import { aiStackStatus, memoryStats, reset } from './brain.js';
import {
  convoCount, endAllSessions, endSession, gamesCount, interactionStats,
  moodTracker, noteHumanActivity, previewWelcome, reactAll,
  resetChannelMemory, packCount, runConvo, sendAsBot, sessionCount,
  startPack, startSession, stopAllConvos, stopConvo, stopGames
} from './chat.js';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder,
  ChannelType, EmbedBuilder, StringSelectMenuBuilder
} from 'discord.js';
import {
  applyPreset, createGroup, deleteCustomPreset, deleteGroup,
  describeGroup, getGroup, groupMembership, listGroups, presetNames,
  saveCustomPreset, setGroupSetting
} from './config.js';
import {
  buildPanelView, handlePanelAction, panelSession, registerPanel,
  toPayload
} from './panel.js';
import { voiceFor } from './lines.js';
import { normalizeVibe } from './human.js';
import { cfg, clearAllModes, guildCfg, modeCounts, saveState, setInteractAll, state, welcomeCounts } from './state.js';
import { refresh } from './autopilot.js';
import { brainMode, config, ttsProvider } from './core.js';
import { clamp, parseCommand, traitFor, truncate } from './util.js';
import {
  applyNickname, formatNames, parseRenameArgs, planRename, planReset,
  resolveBot, summarizeNickResults
} from './names.js';
import { effectiveSpeed, parseSpeedArgs, speedLabel } from './speed.js';
import {
  aliveStats, awakeRecords, pinPresence, presenceSummary,
  setPresenceEnabled, setSleepEnabled, shufflePresence, sleepBotNow,
  sleepSummary, wakeBot, wakeBots
} from './alive.js';
import {
  fetchAvatarImage, formatAvatarError, formatWindow, parseSleepWindow,
  sanitizeStatusText, validateAvatarUrl
} from './presence.js';
import { normalizeWelcomeConfig, parseWelcomeArgs } from './welcome.js';
import { parseRepeatArgs } from './repeat.js';
import {
  jtcDecision, normalizeJtc, parseJtcArgs, selectGroup,
  staggerDelays, tempChannelName
} from './jtc.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const followers = new Set();
const lastSaid = new Map();
const MAX_SAY_CHARS = 300;

export function trackMessage(m) {
  if (m.author.bot) return;
  if (m.guildId) noteHumanActivity(m.channelId, m.content);
  if (!m.content) return;
  lastSaid.delete(m.channelId);
  lastSaid.set(m.channelId, m.content);
  while (lastSaid.size > 200) lastSaid.delete(lastSaid.keys().next().value);
}

// Followers are persisted per bot (rec.follow); rebuild the live set
// after boot so !vcfollow survives restarts.
export function restoreFollowers() {
  followers.clear();
  for (const r of store.all()) if (r.follow && live.has(r.id)) followers.add(r.id);
  return followers.size;
}

const fmtUptime = (sec) => {
  const s = Math.floor(sec);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, `${m}m`].filter(Boolean).join(' ');
};

function helpText() {
  const p = config.prefix;
  return [
    `**voice** — ${p}jvc [n] · ${p}jtc <#voice> [min] [max] (join-to-create lobby: group joins you) · ${p}jtc off · ${p}summon <label> · ${p}leave · ${p}vcfollow [off] · ${p}vcmute/${p}vcunmute · ${p}listen <label|all|off> · ${p}say <label> <words> · ${p}mock [words]`,
    `**chat** — ${p}chat [@user] [label] · ${p}endchat · ${p}convo [turns] [topic] · ${p}stopconvo · ${p}react [emoji]`,
    `**modes** (this channel) — ${p}interact [off|all on|all off] · ${p}ai [off] · ${p}reactmode [off] · ${p}autochat [on|off|auto] · ${p}vibe chill|normal|chaotic (also roast meanness: light/mean/brutal) · ${p}speed slow|normal|fast|instant|<0.25-4> (here; ${p}speed global <...> everywhere, ${p}speed reset clears) · ${p}rate <0.02-1>`,
    '**anyone can start games** — say `jarvis would you rather` · `jarvis debate <topic>` · `jarvis roast battle` · `jarvis story` · `jarvis rate <thing>` · `jarvis poll <a> or <b>`',
    '**privacy** — say `jarvis forget me` and the army wipes what it remembers about you',
    `**pack** — ${p}pack @user [rounds] (army roasts a volunteer; anyone can say \`jarvis pack me\`, target can say stop anytime)`,
    `**trends** — ${p}trend add <text> · ${p}trend list · ${p}trend remove <n> (bots weave these into banter/replies)`,
    `**config** — ${p}config (panel: chat/voice/presence/welcome/automation/groups/presets) · ${p}preset <name> [global|group <g>] · ${p}preset save/load/list/delete · ${p}group create/add/remove/list/set/summon/convo/pack/say`,
    `**pool** — ${p}status · ${p}doctor · ${p}names · ${p}rename <old|@bot> <new name...> (sets its server nickname; ${p}rename <old> reset undoes) · ${p}pitch <label> <0.7-1.4> · ${p}reset · ${p}quiet (panic: everything stops, bots stay online)`,
    "anyone can talk to the bots: say `jarvis` anywhere for one elected bot, or say a bot's own name anywhere (`yo friday you seeing this`, `that was crazy friday`) and THAT bot answers — name several and each answers briefly (max 3). @mention, reply-to, and DMs work too.",
    'pool management (add/remove tokens) is `/token` — owner only, replies are private.'
  ].join('\n');
}


// --- Pfp helpers -------------------------------------------------------
// Discord rate-limits avatar changes to roughly 2/hour per bot, so
// every failure path says so plainly instead of a raw API error.
const avatarUrlOf = (client) =>
  client?.user?.avatarURL?.({ size: 512 })
  ?? client?.user?.displayAvatarURL?.({ size: 512 }) ?? null;

function captureOriginalAvatar(rec, client) {
  if (rec.originalAvatarCaptured) return;
  store.update(rec.id, {
    originalAvatarUrl: client?.user?.avatarURL?.({ size: 1024 }) ?? null,
    originalAvatarCaptured: true
  });
}

async function setBotPfp(rec, image, sourceUrl) {
  const client = live.get(rec.id);
  if (!client) return { ok: false, error: `${rec.label} is offline` };
  captureOriginalAvatar(rec, client);
  try {
    await client.user.setAvatar(image.buffer);
    store.update(rec.id, { customAvatarUrl: sourceUrl });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: formatAvatarError(e) };
  }
}

async function resetBotPfp(rec) {
  const client = live.get(rec.id);
  if (!client) return { ok: false, error: `${rec.label} is offline` };
  if (!rec.originalAvatarCaptured) {
    return { ok: false, error: `${rec.label} still has its original pfp — nothing to reset` };
  }
  try {
    if (rec.originalAvatarUrl) {
      const image = await fetchAvatarImage(rec.originalAvatarUrl);
      await client.user.setAvatar(image.buffer);
    } else {
      await client.user.setAvatar(null); // back to default avatar
    }
    store.update(rec.id, { customAvatarUrl: null });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message?.includes('rate-limit')
      ? e.message : formatAvatarError(e) };
  }
}

const firstAttachment = (msg) =>
  msg.attachments?.first?.()
  ?? [...(msg.attachments?.values?.() ?? [])][0] ?? null;

export async function route(msg) {
  const parsed = parseCommand(msg.content, config.prefix);
  if (!parsed) return;
  const { name: cmd, arg, rest } = parsed;
  const bots = [...live.values()];

  switch (cmd) {
    case 'help':
      return msg.reply(helpText());

    case 'doctor': {
      const modes = modeCounts();
      const listeners = store.all().filter((b) => b.listener).length;
      return msg.reply([
        `bots ${live.size}/${store.all().length} online · ${connections.size} in voice · ears ${listeners} set, ${listenerCount()} attached`,
        `sessions ${sessionCount()} · convos ${convoCount()} · followers ${followers.size} · memory contexts ${memoryStats().contexts}`,
        `modes — interact on ${modes.interact} ch, off ${modes.interactOff} ch · reply ${modes.reply} ch · react ${modes.react} ch · banter on ${modes.autoChat} ch, auto ${modes.banterAuto} ch, off ${modes.banterOff} ch · autojoin ${modes.autoJoin} guild(s)`,
        `brain ${brainMode()} · stt ${config.stt ? config.stt.model : 'off (no STT configured)'} · tts ${ttsProvider()} · tokens ${config.tokensKey ? 'encrypted (TOKENS_KEY set)' : 'PLAINTEXT (no TOKENS_KEY)'}`,
        `limited bots ${store.all().filter((b) => b.limited && live.has(b.id)).length} (no Message Content intent — mentions/DMs only) · human-active channels ${interactionStats().activeChannels}`,
        `people remembered ${interactionStats().people} · games running ${gamesCount()} · packs running ${packCount()} · live trends ${(state.trends ?? []).length} · context channels ${interactionStats().contextChannels} · threads ${interactionStats().threads}`,
        `vibe — chill ${modes.vibeChill} ch · normal ${modes.vibeNormal} ch · chaotic ${modes.vibeChaotic} ch · bot moods ${moodTracker.summary(store.all().filter((b) => live.has(b.id)))}`,
        `chat speed ${speedLabel(state.chatSpeed)} global · ${modes.speedOverrides} channel override(s) · here ${speedLabel(effectiveSpeed(msg.guildId ? cfg(msg.channelId) : null, state.chatSpeed))}`,
        ...(aiStackStatus().length
          ? [`free AI today — ${aiStackStatus().map((a) => `${a.provider}/${a.model} ${a.used}/${a.budget || '∞'}${a.exhausted ? ' (spent)' : ''}`).join(' · ')}`]
          : []),
        `budget ${config.botBudgetPerMin} bot msgs/min/channel · dead-chat revival after ${Math.round(config.deadChatQuietMs / 60000)}m quiet, cap ${config.deadChatCapPerDay}/day`,
        (() => { const a = aliveStats(); return `alive — presence ${a.presenceEnabled ? 'on' : 'off'} (${a.pinned} pinned) · sleep ${a.sleepEnabled ? 'on' : 'off'} ${a.tz}: ${a.awake} awake, ${a.asleep} asleep${a.asleepNames.length ? ` (${a.asleepNames.join(', ')})` : ''}${a.guardNames.length ? ` · night watch ${a.guardNames.join(', ')}` : ''}`; })(),
        (() => { const w = welcomeCounts(); const st = interactionStats(); return `welcome squad — ${w.on} guild(s) on, ${w.off} off, ${w.pinned} pinned channel(s) · welcomed ${st.welcomed} in ${st.welcomeBatches} batch(es)${st.welcomeNoChannel ? ` · ⚠️ ${st.welcomeNoChannel} welcome(s) had no channel (set !welcome #channel)` : ''} · repeat here ${msg.guildId ? (cfg(msg.channelId).repeatEnabled === false ? 'off' : `on @ ${Math.round((cfg(msg.channelId).repeatRate ?? 0.08) * 100)}%`) : 'n/a'} (${st.repeats} echoes, ${st.repeatUnisons} unisons)`; })(),
        ...(aliveStats().membersLimited
          ? [`⚠️ ${aliveStats().membersLimited} bot(s) lack the GuildMembers intent — welcome join events rely on mother; enable Server Members Intent in the Developer Portal for every app`]
          : []),
        (() => { const g = msg.guildId ? guildCfg(msg.guildId) : null; const j = normalizeJtc(g?.jtc); const me = msg.guild?.members?.me; const perms = me?.permissions; const missing = j && perms ? ['ManageChannels', 'MoveMembers'].filter((x) => !perms.has(x)) : []; return `jtc — ${j ? `lobby <#${j.channelId}> group ${j.min}-${j.max}` : 'not set (!jtc #voice)'} · ${jtcTemps.size} temp vc(s) live${missing.length ? ` · ⚠️ mother missing ${missing.join(' + ')} — group joins lobby instead of creating a temp vc` : ''}`; })(),
        `config — groups ${listGroups(state).length}${listGroups(state).length ? ` (${listGroups(state).map((g) => g.name).join(', ')})` : ''} · presets ${presetNames(state).join(', ')} · auto mode ${state.automation?.autoMode ? 'on' : 'off'} · active hours ${state.automation?.activeHours ? `${state.automation.activeHours.start}:00-${state.automation.activeHours.end}:00` : 'always'}`,
        `uptime ${fmtUptime(process.uptime())} · prefix ${config.prefix} · max bots ${config.maxBots}`
      ].join('\n'));
    }

    case 'quiet': {
      const sessions = endAllSessions();
      const convos = stopAllConvos() + stopGames();
      const following = followers.size;
      followers.clear();
      for (const r of store.all()) if (r.follow) store.update(r.id, { follow: false });
      const modes = clearAllModes();
      refresh();
      const inVoice = connections.size;
      bots.forEach(leave);
      return msg.reply(
        `quiet. stopped ${sessions} session(s), ${convos} convo(s), ${following} follower(s); ` +
        `interaction off everywhere (was on in ${modes.interact} ch); modes off ` +
        `(reply ${modes.reply}, react ${modes.react}, autochat ${modes.autoChat}, ` +
        `autojoin ${modes.autoJoin}); ${inVoice} left voice. bots stay online. ` +
        `turn interaction back on with ${config.prefix}interact all on.`
      );
    }

    case 'names':
      return msg.reply(formatNames(store.all(), new Set(live.keys())));

    case 'rename': {
      const parsedRename = parseRenameArgs(rest);
      if (!parsedRename.ok) {
        return msg.reply(
          `usage: ${config.prefix}rename <old-label|@bot> <new name...> — ` +
          `multi-word ok, up to 32 chars; ${config.prefix}rename <old> reset clears it. ` +
          `${config.prefix}names lists the pool.`);
      }
      const rec = resolveBot(store.all(), parsedRename.target);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      const plan = parsedRename.reset
        ? planReset(rec)
        : planRename(rec, store.all(), parsedRename.nameRaw);
      if (!plan.ok) return msg.reply(plan.error);
      const was = rec.displayName ?? rec.label;
      store.update(rec.id, {
        label: plan.label, displayName: plan.displayName, aliases: plan.aliases
      });
      // Actually change the visible name: guild nickname via the
      // bot's own client, every server it's in (this one first).
      const client = live.get(rec.id);
      let nickLine;
      if (!client) {
        nickLine = 'bot is offline — nickname applies when it next comes online.';
      } else {
        const results = await applyNickname(client, plan.displayName, { guildId: msg.guildId });
        nickLine = summarizeNickResults(results, plan.displayName)
          ?? 'bot is in no servers yet — nickname applies when it joins one.';
        if (results.some((r) => r.status === 'failed')
          && !results.some((r) => r.status !== 'failed')) {
          nickLine = `label/display name saved, but ${nickLine}`;
        }
      }
      return msg.reply(parsedRename.reset
        ? `${was} reset — back to its default name (label ${rec.label}). ${nickLine}`
        : `${was} is now "${plan.displayName}" (label ${rec.label}, ${traitFor(rec.label)}). ` +
          `${nickLine} Say "${plan.displayName} ..." or "${rec.label} ..." to wake it; old name still works.`);
    }


    case 'presence': {
      const first = (rest[0] || '').toLowerCase();
      if (!rest.length) {
        return msg.reply(
          `presence ${state.presenceEnabled !== false ? 'on' : 'off'} — statuses rotate every 10-25m per bot.\n`
          + presenceSummary());
      }
      if (first === 'on' || first === 'off') {
        setPresenceEnabled(first === 'on');
        return msg.reply(first === 'on'
          ? 'presence on — statuses rotating again.'
          : 'presence off — plain online, no status text (sleep still shows idle).');
      }
      if (first === 'shuffle') {
        await shufflePresence();
        return msg.reply(`shuffled.\n${presenceSummary()}`);
      }
      const rec = resolveBot(store.all(), rest[0]);
      if (!rec) {
        return msg.reply(`usage: ${config.prefix}presence [on|off|shuffle|<bot> <status...>|<bot> auto]`);
      }
      const textRaw = rest.slice(1).join(' ').trim();
      if (!textRaw) {
        return msg.reply(rec.presencePin
          ? `${rec.label} status pinned: "${rec.presencePin}" (${config.prefix}presence ${rec.label} auto to unpin)`
          : `${rec.label} status is auto-rotating. Pin one: ${config.prefix}presence ${rec.label} <text...>`);
      }
      if (/^auto$/i.test(textRaw)) {
        pinPresence(rec, null);
        return msg.reply(`${rec.label} status back to auto-rotate.`);
      }
      const text = sanitizeStatusText(textRaw);
      if (!text) return msg.reply('that status has no usable text.');
      pinPresence(rec, text);
      return msg.reply(`${rec.label} status pinned: "${text}" (sleep still overrides it).`);
    }

    case 'pfp': {
      const targetRaw = rest[0];
      if (!targetRaw) {
        return msg.reply(
          `usage: ${config.prefix}pfp <bot|all> <image-url> — or attach an image to the command. `
          + `${config.prefix}pfp <bot> shows its pfp, ${config.prefix}pfp <bot> reset restores the original. `
          + 'Heads up: Discord rate-limits avatar changes to roughly 2/hour per bot.');
      }
      const attachment = firstAttachment(msg);
      const argRaw = rest[1] ?? null;
      const isReset = /^reset$/i.test(argRaw ?? '');
      const urlRaw = !isReset && argRaw ? argRaw : attachment?.url ?? null;

      if (/^all$/i.test(targetRaw)) {
        if (!isReset && !urlRaw) {
          return msg.reply(`usage: ${config.prefix}pfp all <image-url> (or attach an image) · ${config.prefix}pfp all reset`);
        }
        const targets = store.all().filter((r) => live.has(r.id));
        if (!targets.length) return msg.reply('no bots online.');
        let image = null;
        if (!isReset) {
          try { image = await fetchAvatarImage(urlRaw); }
          catch (e) { return msg.reply(e.message); }
        }
        const results = [];
        for (const rec of targets) {
          const result = isReset
            ? await resetBotPfp(rec)
            : await setBotPfp(rec, image, urlRaw);
          results.push(result.ok ? `✅ ${rec.label}` : `❌ ${rec.label}: ${result.error}`);
          await sleep(600); // sequential, gentle on the API
        }
        return msg.reply(
          `${isReset ? 'pfp reset' : 'matching pfp set'}:\n${results.join('\n')}`.slice(0, 1900));
      }

      const rec = resolveBot(store.all(), targetRaw);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      const client = live.get(rec.id);
      if (!argRaw && !attachment) {
        const url = client ? avatarUrlOf(client) : rec.customAvatarUrl;
        return msg.reply(url
          ? `${rec.label} pfp: ${url}${rec.customAvatarUrl ? ' (custom; reset restores original)' : ''}`
          : `${rec.label} is offline and has no custom pfp saved.`);
      }
      if (!client) return msg.reply(`${rec.label} is offline — bring it online first.`);
      if (isReset) {
        const result = await resetBotPfp(rec);
        return msg.reply(result.ok
          ? `${rec.label} pfp restored to the original.`
          : result.error);
      }
      const checked = validateAvatarUrl(urlRaw);
      if (!checked.ok) return msg.reply(checked.error);
      let image;
      try { image = await fetchAvatarImage(checked.url); }
      catch (e) { return msg.reply(e.message); }
      const result = await setBotPfp(rec, image, checked.url);
      return msg.reply(result.ok
        ? `${rec.label} pfp updated. (Discord allows roughly 2 avatar changes/hour per bot.)`
        : result.error);
    }

    case 'sleep': {
      const first = (rest[0] || '').toLowerCase();
      if (!rest.length) {
        return msg.reply(
          `sleep ${state.sleepEnabled !== false ? 'on' : 'off'} (${config.sleepTz}). `
          + 'Sleeping bots sit out of banter/games/pack; saying their name might get a groggy reply (you always do).\n'
          + sleepSummary());
      }
      if (first === 'on' || first === 'off') {
        setSleepEnabled(first === 'on');
        return msg.reply(first === 'on'
          ? `sleep schedule on (${config.sleepTz}) — staggered windows, night watch keeps 1-2 awake.`
          : 'sleep schedule off — whole army awake around the clock.');
      }
      const rec = resolveBot(store.all(), rest[0]);
      if (!rec) {
        return msg.reply(`usage: ${config.prefix}sleep [on|off|<bot> now|<bot> 23-7|<bot> reset]`);
      }
      const argRaw = rest.slice(1).join(' ').trim();
      if (!argRaw) {
        return msg.reply(`${rec.label} sleeps ${formatWindow(rec.sleepWindow)} (${config.sleepTz}). `
          + `${config.prefix}sleep ${rec.label} 23-7 to change, ${config.prefix}sleep ${rec.label} now to send it to bed.`);
      }
      if (/^now$/i.test(argRaw)) {
        sleepBotNow(rec);
        return msg.reply(`${rec.label} sent to sleep until its next window change `
          + '(night watch may keep it up if the whole army would be out).');
      }
      if (/^reset$/i.test(argRaw)) {
        store.update(rec.id, { sleepWindow: null, sleepOverride: null });
        return msg.reply(`${rec.label} sleep window reset to its seeded schedule.`);
      }
      const window = parseSleepWindow(argRaw);
      if (!window) {
        return msg.reply(`usage: ${config.prefix}sleep <bot> 23-7 (24h or 11pm-7am, 1-16h window)`);
      }
      store.update(rec.id, { sleepWindow: window, sleepOverride: null });
      return msg.reply(`${rec.label} now sleeps ${formatWindow(window)} (${config.sleepTz}).`);
    }

    case 'wake': {
      const targetRaw = rest[0];
      if (!targetRaw) return msg.reply(`usage: ${config.prefix}wake <bot|all>`);
      if (/^all$/i.test(targetRaw)) {
        wakeBots(store.all());
        return msg.reply('whole army woken up (until their next sleep window).');
      }
      const rec = resolveBot(store.all(), targetRaw);
      if (!rec) return msg.reply(`unknown bot — ${config.prefix}names lists labels.`);
      wakeBot(rec);
      return msg.reply(`${rec.label} is up.`);
    }

    case 'welcome': {
      if (!msg.guildId) return msg.reply('welcome squad is per-server — use this in a server.');
      const parsedWelcome = parseWelcomeArgs(rest);
      const usage = `usage: ${config.prefix}welcome [#channel|on|off|test|reset]`;
      if (!parsedWelcome.ok) return msg.reply(usage);
      const g = guildCfg(msg.guildId);
      const current = normalizeWelcomeConfig(g.welcome);
      if (parsedWelcome.action === 'show') {
        return msg.reply(
          `welcome squad ${current.enabled ? 'on' : 'off'} here — channel `
          + `${current.channelId ? `<#${current.channelId}>` : 'server system channel (default)'}. `
          + `${config.prefix}welcome #channel to pin one, ${config.prefix}welcome test to preview.`);
      }
      if (parsedWelcome.action === 'on' || parsedWelcome.action === 'off') {
        g.welcome = { ...current, enabled: parsedWelcome.action === 'on' };
        saveState();
        return msg.reply(`welcome squad ${parsedWelcome.action} here.`);
      }
      if (parsedWelcome.action === 'channel') {
        g.welcome = { ...current, enabled: true, channelId: parsedWelcome.channelId };
        saveState();
        return msg.reply(`welcome squad will greet new members in <#${parsedWelcome.channelId}>.`);
      }
      if (parsedWelcome.action === 'reset') {
        g.welcome = { enabled: true, channelId: null };
        saveState();
        return msg.reply('welcome squad reset — on, using the server system channel.');
      }
      // test
      const lead = await previewWelcome(msg.channel, {
        name: msg.member?.displayName ?? msg.author.username,
        mention: `<@${msg.author.id}>`,
        guildName: msg.guild?.name
      });
      return lead
        ? undefined
        : msg.reply('no awake bots online to preview the welcome.');
    }

    case 'repeat': {
      if (!msg.guildId) return msg.reply('repeat mode is per-channel — use this in a server.');
      const parsedRepeat = parseRepeatArgs(rest);
      const usage = `usage: ${config.prefix}repeat [on|off|rate <0-1>]`;
      if (!parsedRepeat.ok) return msg.reply(usage);
      const c = cfg(msg.channelId);
      if (parsedRepeat.action === 'show') {
        return msg.reply(
          `repeat mode ${c.repeatEnabled === false ? 'off' : 'on'} here at `
          + `${Math.round((c.repeatRate ?? 0.08) * 100)}% of eligible messages `
          + `(commands/pings/links/long/slur messages never echo; sleeping bots sit out). ${usage}`);
      }
      if (parsedRepeat.action === 'on' || parsedRepeat.action === 'off') {
        c.repeatEnabled = parsedRepeat.action === 'on';
        saveState();
        return msg.reply(`repeat mode ${parsedRepeat.action} here.`);
      }
      c.repeatRate = parsedRepeat.value;
      c.repeatEnabled = parsedRepeat.value > 0;
      saveState();
      return msg.reply(`repeat rate ${Math.round(parsedRepeat.value * 100)}% here`
        + `${parsedRepeat.value === 0 ? ' (effectively off)' : ''}.`);
    }

    case 'pitch': {
      const [label, raw] = rest;
      const rec = label ? store.get(label) : null;
      if (!rec) return msg.reply(`usage: ${config.prefix}pitch <label> <0.7-1.4>`);
      const value = Number(raw);
      if (!Number.isFinite(value)) return msg.reply('pitch must be a number, 0.7 to 1.4.');
      store.update(rec.id, { pitch: clamp(value, 0.7, 1.4) });
      return msg.reply(`${rec.label} pitch ${rec.pitch}.`);
    }

    case 'react': {
      const emoji = (rest[0] || '🐰').slice(0, 64);
      const n = await reactAll(msg, live, emoji, 30);
      return msg.reply(`reacted with ${emoji} ×${n}`);
    }

    case 'mock': {
      const text = truncate(arg || lastSaid.get(msg.channelId) || '', MAX_SAY_CHARS);
      if (!text) return msg.reply('nothing to mock yet.');
      const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
      const cast = bots.filter((b) => awakeIds.has(b.jarvis.id));
      if (!cast.length) return msg.reply('whole army is asleep.');
      for (const b of cast.sort(() => Math.random() - 0.5).slice(0, 8)) {
        speak(b, text, store.byId(b.jarvis.id)?.pitch ?? 1);
        await sleep(400);
      }
      return msg.react('😂');
    }

    case 'jvc': {
      const ch = msg.member?.voice?.channel;
      if (!ch) return msg.reply('get in a voice channel first.');
      await msg.react('⏳');
      const n = Math.round(Number(rest[0]));
      if (Number.isFinite(n) && n > 0) {
        const { brought } = await joinGroup(ch.id, n, { wake: true });
        return msg.reply(`brought a group of ${brought} into ${ch.name}.`);
      }
      return msg.reply(`brought ${await joinAll(ch.id, { wake: true })} online into ${ch.name}.`);
    }

    case 'jtc': {
      if (!msg.guildId) return msg.reply('join-to-create is per-server — use this in a server.');
      const parsedJtc = parseJtcArgs(arg);
      const usage = `usage: ${config.prefix}jtc <#voice-channel> [min] [max] · ${config.prefix}jtc off · ${config.prefix}jtc shows config`;
      const g = guildCfg(msg.guildId);
      const current = normalizeJtc(g.jtc);
      if (parsedJtc.action === 'show') {
        return msg.reply(current
          ? `join-to-create lobby is <#${current.channelId}> — joining it spawns a temp vc with a group of ${current.min}-${current.max} bots. ${config.prefix}jtc off to disable.`
          : `join-to-create not set here. ${usage}`);
      }
      if (parsedJtc.action === 'off') {
        g.jtc = null; saveState();
        return msg.reply('join-to-create off here.');
      }
      if (parsedJtc.action === 'usage') return msg.reply(usage);
      const lobby = msg.guild.channels.cache.get(parsedJtc.channelId);
      if (!lobby || lobby.type !== 2) {
        return msg.reply('that is not a voice channel in this server.');
      }
      g.jtc = { channelId: parsedJtc.channelId, min: parsedJtc.min, max: parsedJtc.max };
      saveState();
      const me = msg.guild.members.me;
      const missing = ['ManageChannels', 'MoveMembers']
        .filter((x) => me && !me.permissions.has(x));
      return msg.reply(
        `join-to-create set: anyone joining <#${parsedJtc.channelId}> gets a temp vc + a group of ${parsedJtc.min}-${parsedJtc.max} bots.` +
        (missing.length
          ? ` ⚠️ mother is missing ${missing.join(' + ')} — until granted, the group will just join the lobby instead.`
          : ''));
    }

    case 'summon': {
      const rec = store.get(arg);
      const ch = msg.member?.voice?.channel;
      if (!rec) return msg.reply('unknown bot.');
      if (!ch) return msg.reply('get in a voice channel first.');
      const c = live.get(rec.id);
      if (!c) return msg.reply(`${rec.label} is offline.`);
      wakeBot(rec); // owner explicitly summoned it
      await join(c, ch.id);
      if (rec.listener) attachEars(c, rec);
      return msg.react('✅');
    }

    case 'vcmute':
    case 'vcunmute': {
      const mute = cmd === 'vcmute';
      let n = 0;
      for (const b of bots) {
        const m = msg.guild?.members.cache.get(b.user.id);
        if (m?.voice.channel) { await m.voice.setMute(mute).catch(() => {}); n++; }
        await sleep(150);
      }
      return msg.reply(`${mute ? 'muted' : 'unmuted'} ${n}.`);
    }

    case 'vcfollow': {
      const on = (arg || 'on').toLowerCase() !== 'off';
      followers.clear();
      for (const r of store.all()) {
        store.update(r.id, { follow: on });
        if (on && live.has(r.id)) followers.add(r.id);
      }
      return msg.reply(on ? `following you, ${followers.size} strong.` : 'standing down.');
    }

    case 'leave': {
      bots.forEach(leave); followers.clear();
      return msg.reply('all out.');
    }

    case 'interact': {
      const words = arg.toLowerCase().split(/\s+/).filter(Boolean);
      if (words[0] === 'all') {
        if (words[1] !== 'on' && words[1] !== 'off') {
          return msg.reply(`usage: ${config.prefix}interact [on|off|all on|all off]`);
        }
        const on = words[1] === 'on';
        setInteractAll(on);
        return msg.reply(on
          ? 'interaction on everywhere — say jarvis, @mention a bot, or reply to one.'
          : 'interaction off everywhere — wake/mention/reply-to ignored. DMs and pinned sessions still work.');
      }
      if (words.length && words[0] !== 'on' && words[0] !== 'off') {
        return msg.reply(`usage: ${config.prefix}interact [on|off|all on|all off]`);
      }
      const c = cfg(msg.channelId);
      c.interact = words[0] !== 'off';
      saveState();
      return msg.reply(c.interact
        ? 'interaction on here — say jarvis, @mention a bot, or reply to one.'
        : 'interaction off here — wake/mention/reply-to ignored. sessions and reactions unchanged.');
    }

    case 'ai':
    case 'replymode': {
      const c = cfg(msg.channelId);
      c.reply = (arg || 'on').toLowerCase() !== 'off';
      saveState(); refresh();
      return msg.reply(`reply mode ${c.reply ? 'on' : 'off'}.`);
    }

    case 'reactmode': {
      const c = cfg(msg.channelId);
      c.react = (arg || 'on').toLowerCase() !== 'off';
      saveState();
      return msg.reply(`reaction mode ${c.react ? 'on' : 'off'}.`);
    }

    case 'autochat': {
      const c = cfg(msg.channelId);
      const word = (arg || 'on').toLowerCase();
      if (!['on', 'off', 'auto'].includes(word)) {
        return msg.reply(`usage: ${config.prefix}autochat [on|off|auto] — auto (default) banters when people are around`);
      }
      c.autoChat = word === 'on' ? true : word === 'off' ? false : null;
      saveState(); refresh();
      return msg.reply(word === 'auto'
        ? 'autochat auto — bots banter here when people have been around recently.'
        : `autochat ${word}${word === 'on' ? ' — bots banter here on their own' : ' — no bot banter here'}.`);
    }

    case 'vibe': {
      const word = (arg || '').toLowerCase().trim();
      if (!['chill', 'normal', 'chaotic'].includes(word)) {
        return msg.reply(`usage: ${config.prefix}vibe chill|normal|chaotic — scales banter, chime-ins, ambient + roast meanness (chill light, normal mean, chaotic brutal; pack always escalates)`);
      }
      const c = cfg(msg.channelId);
      c.vibe = normalizeVibe(word);
      saveState(); refresh();
      return msg.reply(`vibe ${c.vibe} here.`);
    }

    case 'speed': {
      const parsedSpeed = parseSpeedArgs(rest);
      const usage = `usage: ${config.prefix}speed slow|normal|fast|instant|<0.25-4> (this channel) · ` +
        `${config.prefix}speed global <...> (everywhere) · ${config.prefix}speed reset (clear channel override)`;
      if (!parsedSpeed.ok) return msg.reply(usage);
      const c = msg.guildId ? cfg(msg.channelId) : null;
      if (parsedSpeed.scope === 'show') {
        return msg.reply(
          `chat speed here ${speedLabel(effectiveSpeed(c, state.chatSpeed))}` +
          `${c?.speed != null ? ' (channel override)' : ''} · global ${speedLabel(state.chatSpeed)}. ${usage}`);
      }
      if (parsedSpeed.scope === 'reset') {
        if (!c) return msg.reply('channel override only makes sense in a server channel.');
        c.speed = null;
        saveState();
        return msg.reply(`speed override cleared here — back to global ${speedLabel(state.chatSpeed)}.`);
      }
      if (parsedSpeed.scope === 'global') {
        state.chatSpeed = parsedSpeed.value;
        saveState();
        return msg.reply(`chat speed ${speedLabel(state.chatSpeed)} everywhere` +
          `${c?.speed != null ? ' (this channel keeps its override)' : ''}. ` +
          'Pacing only — message budget/cooldowns unchanged.');
      }
      if (!c) {
        return msg.reply(`in DMs use ${config.prefix}speed global <...> — channel speed needs a server channel.`);
      }
      c.speed = parsedSpeed.value;
      saveState();
      return msg.reply(`chat speed ${speedLabel(c.speed)} here ` +
        `(global ${speedLabel(state.chatSpeed)}). Pacing only — budget/cooldowns unchanged.`);
    }

    case 'pack': {
      const targetUser = msg.mentions.users.first();
      if (!targetUser) {
        return msg.reply(`usage: ${config.prefix}pack @user [rounds] — anyone can also say jarvis pack me`);
      }
      if (targetUser.bot) return msg.reply('pack is for volunteers, not bots');
      const rounds = Number.parseInt(rest.find((w) => /^\d+$/.test(w)), 10) || 10;
      const pool = [...live.entries()]
        .map(([id, client]) => {
          const rec = store.byId(id) ?? client.jarvis;
          return { id, label: rec?.label, client, rec };
        })
        .filter((e) => e.rec);
      const person = state.people?.[`${msg.guildId}:${targetUser.id}`];
      const result = await startPack(pool, msg.channel, {
        id: targetUser.id,
        name: msg.mentions.members?.first()?.displayName ?? targetUser.username,
        likes: (person?.likes ?? []).map((l) => l.value)
      }, rounds, { wakeSleeping: true });
      if (result === 'busy') return msg.reply('a pack is already running here');
      if (result === 'cooldown') return msg.reply('that target is on pack cooldown, give it a minute');
      if (result === 'empty') return msg.reply('no bots online to pack with');
      return undefined;
    }

    case 'trend': {
      const sub = (rest[0] || '').toLowerCase().trim();
      state.trends = Array.isArray(state.trends) ? state.trends : [];
      if (sub === 'list' || !sub) {
        return msg.reply(state.trends.length
          ? state.trends.map((t, i) => `${i + 1}. ${t}`).join('\n')
          : `no live trends yet — ${config.prefix}trend add <text>`);
      }
      if (sub === 'add') {
        const text = rest.slice(1).join(' ').trim().slice(0, 80);
        if (!text) return msg.reply(`usage: ${config.prefix}trend add <text>`);
        if (state.trends.length >= 50) return msg.reply('trend list full (50) — remove one first');
        if (!state.trends.includes(text)) state.trends.push(text);
        saveState();
        return msg.reply(`trend added: ${text} — bots will work it in`);
      }
      if (sub === 'remove') {
        const n = Number.parseInt(rest[1], 10);
        if (!n || n < 1 || n > state.trends.length) {
          return msg.reply(`usage: ${config.prefix}trend remove <1-${state.trends.length}>`);
        }
        const [gone] = state.trends.splice(n - 1, 1);
        saveState();
        return msg.reply(`trend removed: ${gone}`);
      }
      return msg.reply(`usage: ${config.prefix}trend add <text> · list · remove <n>`);
    }

    case 'rate': {
      const c = cfg(msg.channelId);
      c.reactRate = Math.min(1, Math.max(0.02, Number(arg) || 0.15));
      saveState();
      return msg.reply(`reaction rate ${Math.round(c.reactRate * 100)}%.`);
    }

    case 'chat': {
      const target = msg.mentions.users.first() ?? msg.author;
      const label = arg.replace(/<@!?\d+>/g, '').trim().split(/\s+/)[0];
      const awakeIds = awakeRecords(store.all())
        .filter((r) => live.has(r.id)).map((r) => r.id);
      const rec = label
        ? store.get(label)
        : store.byId(awakeIds[Math.floor(Math.random() * awakeIds.length)]);
      if (!rec || !live.has(rec.id)) return msg.reply('no bot available.');
      if (label) wakeBot(rec); // owner explicitly pinned this bot
      startSession(msg.channelId, target.id, rec.id, 12);
      return msg.reply(`${rec.label} is talking to ${target.username}. 12 turns or 15 min idle.`);
    }

    case 'endchat': {
      const target = msg.mentions.users.first() ?? msg.author;
      endSession(msg.channelId, target.id);
      return msg.reply('session closed.');
    }

    case 'listen': {
      if (!arg) return msg.reply(`usage: ${config.prefix}listen <label|all|off>`);
      if (arg === 'off') {
        for (const r of store.all()) store.update(r.id, { listener: false });
        bots.forEach(detachEars);
        return msg.reply('ears off.');
      }
      const targets = arg === 'all' ? store.all() : [store.get(arg)].filter(Boolean);
      if (!targets.length) return msg.reply('unknown bot.');
      let attached = 0;
      for (const r of targets) {
        store.update(r.id, { listener: true });
        const c = live.get(r.id);
        // Already in voice + awake? Ears on now, no rejoin needed.
        const awake = awakeRecords([r]).length > 0;
        if (c && awake && connections.has(c.user.id) && attachEars(c, r)) attached++;
      }
      const names = targets.map((x) => x.label).join(', ');
      return msg.reply(attached
        ? `listening: ${names} (${attached} live now).`
        : `listening: ${names} — applies when they join voice.`);
    }

    case 'convo': {
      const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
      const cast = bots.filter((b) => awakeIds.has(b.jarvis.id))
        .sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return msg.reply('need two awake bots online (!wake all).');
      const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
      // !convo · !convo 8 · !convo space travel · !convo 8 space travel
      let turns = 6;
      let topicWords = rest;
      if (rest.length && /^\d+$/.test(rest[0])) {
        turns = clamp(Number(rest[0]), 1, 20);
        topicWords = rest.slice(1);
      }
      const topic = truncate(topicWords.join(' '), 200) || null;
      const n = await runConvo(msg.channel, a, b, turns, { clients: live, topic });
      return n ? null : msg.reply('a convo is already running here, or it stopped early.');
    }

    case 'stopconvo':
      return msg.reply(stopConvo(msg.channelId)
        ? 'stopping the convo here.'
        : 'no convo running here.');

    case 'say': {
      const [label, ...words] = rest;
      if (!label || !words.length) {
        return msg.reply(`usage: ${config.prefix}say <label> <words>`);
      }
      const rec = store.get(label);
      if (!rec) return msg.reply('unknown bot.');
      const c = live.get(rec.id);
      if (!c) return msg.reply(`${rec.label} is offline.`);
      wakeBot(rec);
      const queued = speak(c, truncate(words.join(' '), MAX_SAY_CHARS), rec.pitch);
      return queued ? msg.react('✅') : msg.reply(`${rec.label}'s speech queue is full.`);
    }

    case 'status':
      return msg.reply(
        `online ${live.size}/${store.all().length} · voice ${connections.size} · ears ` +
        `${store.all().filter((b) => b.listener).length} · sessions ${sessionCount()} · ` +
        `limited ${store.all().filter((b) => b.limited && live.has(b.id)).length} · brain ${brainMode()}`
      );

    case 'reset':
      reset();
      resetChannelMemory();
      return msg.reply('memory wiped.');


    case 'config': {
      const page = (rest[0] || 'main').toLowerCase();
      const ctx = panelCtx({
        channelId: msg.channelId, guildId: msg.guildId, page
      });
      const sent = await msg.reply(panelPayload(ctx, page));
      registerPanel(sent.id, msg.author.id,
        { channelId: msg.channelId, guildId: msg.guildId }, page);
      return undefined;
    }

    case 'preset': {
      const p = config.prefix;
      const usage = `usage: ${p}preset <name> [global|group <group>] · ${p}preset list · ${p}preset save <name> · ${p}preset load <name> [global|group <group>] · ${p}preset delete <name>`;
      const sub = (rest[0] || '').toLowerCase();
      const ctx = { channelId: msg.channelId, guildId: msg.guildId };
      if (!sub || sub === 'list') {
        return msg.reply(
          `presets: ${presetNames(state).join(', ')}\n${usage}\n` +
          'channel scope = this channel; global = every channel + guild defaults + automation; group = squad vibe/speed/auto-banter.');
      }
      if (sub === 'save') {
        const saved = saveCustomPreset(state, rest[1], ctx);
        if (saved.ok) saveState();
        return msg.reply(saved.ok
          ? `saved current settings as preset ${saved.name}.`
          : saved.error);
      }
      if (sub === 'delete' || sub === 'remove') {
        const gone = deleteCustomPreset(state, rest[1]);
        if (gone.ok) saveState();
        return msg.reply(gone.ok ? `preset ${gone.name} deleted.` : gone.error);
      }
      const name = sub === 'load' ? rest[1] : rest[0];
      const tail = (sub === 'load' ? rest.slice(2) : rest.slice(1))
        .map((w) => w.toLowerCase());
      if (!name) return msg.reply(usage);
      let scope = 'channel';
      if (tail[0] === 'global') scope = 'global';
      else if (tail[0] === 'group') {
        scope = 'group';
        ctx.groupName = tail[1];
        if (!ctx.groupName) return msg.reply(usage);
      } else if (tail.length) return msg.reply(usage);
      const result = applyPreset(state, name, scope, ctx);
      if (!result.ok) return msg.reply(result.error);
      saveState();
      refresh();
      setPresenceEnabled(state.presenceEnabled !== false);
      setSleepEnabled(state.sleepEnabled !== false);
      return msg.reply(
        `preset ${result.name} applied ${scope === 'global'
          ? 'guild-wide (all channels + defaults + automation)'
          : scope === 'group' ? `to group ${result.group}` : 'here'}.`);
    }

    case 'group': {
      const p = config.prefix;
      const usage = `usage: ${p}group create <name> <bot...> · add/remove <name> <bot> · delete <name> · list · <name> · set <name> <key> <value> · summon <name> · convo <name> [topic] · pack <name> @user [rounds] · say <name> [words]`;
      const sub = (rest[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const groups = listGroups(state);
        return msg.reply(groups.length
          ? groups.map((g) => describeGroup(g, store.all())).join('\n')
          : `no groups yet — ${p}group create <name> <bot1> <bot2>...`);
      }
      if (sub === 'create') {
        const result = createGroup(state, rest[1], rest.slice(2),
          store.all(), { guildId: msg.guildId });
        if (!result.ok) return msg.reply(result.error);
        saveState();
        return msg.reply(
          `group ${describeGroup(result.group, store.all())} created.` +
          (result.unknown.length
            ? ` unknown bots skipped: ${result.unknown.join(', ')}` : ''));
      }
      if (sub === 'delete' || sub === 'remove-group') {
        const gone = deleteGroup(state, rest[1]);
        if (gone.ok) saveState();
        return msg.reply(gone.ok ? `group ${gone.name} deleted.` : gone.error);
      }
      if (sub === 'add' || sub === 'remove') {
        const result = groupMembership(state, rest[1], rest[2],
          store.all(), sub === 'add');
        if (!result.ok) return msg.reply(result.error);
        saveState();
        return msg.reply(
          `${result.rec.label} ${sub === 'add' ? 'added to' : 'removed from'} ${result.group.name}.`);
      }
      if (sub === 'set') {
        const result = setGroupSetting(state, rest[1], rest[2],
          rest.slice(3).join(' '));
        if (!result.ok) return msg.reply(result.error);
        saveState();
        if (result.key === 'sleepExempt') {
          setSleepEnabled(state.sleepEnabled !== false);
        }
        return msg.reply(`${result.group.name} ${result.key} = ${result.value}.`);
      }
      if (sub === 'summon') {
        const group = getGroup(state, rest[1]);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        const vc = msg.member?.voice?.channel;
        if (!vc) return msg.reply('get in a voice channel first.');
        const brought = await joinBots(vc.id, groupRecords(group));
        return msg.reply(`group ${group.name}: ${brought} bot(s) pulled up to ${vc.name}.`);
      }
      if (sub === 'convo') {
        const group = getGroup(state, rest[1]);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        const topic = truncate(rest.slice(2).join(' '), 200) || null;
        const n = await runGroupConvo(msg.channel, group, topic);
        return n ? undefined
          : msg.reply('group convo could not start (need 2+ online members, no convo already running here).');
      }
      if (sub === 'pack') {
        const group = getGroup(state, rest[1]);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        const targetUser = msg.mentions.users.first();
        if (!targetUser || targetUser.bot) {
          return msg.reply(`usage: ${p}group pack <name> @user [rounds]`);
        }
        const rounds = Number.parseInt(
          rest.find((w) => /^\d+$/.test(w)), 10) || 10;
        const memberIds = new Set(group.memberIds);
        const pool = [...live.entries()]
          .filter(([id]) => memberIds.has(id))
          .map(([id, client]) => {
            const rec = store.byId(id) ?? client.jarvis;
            return { id, label: rec?.label, client, rec };
          })
          .filter((e) => e.rec);
        const person = state.people?.[`${msg.guildId}:${targetUser.id}`];
        const result = await startPack(pool, msg.channel, {
          id: targetUser.id,
          name: msg.mentions.members?.first()?.displayName
            ?? targetUser.username,
          likes: (person?.likes ?? []).map((l) => l.value)
        }, rounds, { wakeSleeping: true });
        if (result === 'busy') return msg.reply('a pack is already running here');
        if (result === 'cooldown') return msg.reply('that target is on pack cooldown, give it a minute');
        if (result === 'empty') return msg.reply('no group bots online to pack with');
        return undefined;
      }
      if (sub === 'say') {
        const group = getGroup(state, rest[1]);
        if (!group) return msg.reply(`no group ${rest[1] ?? ''} — ${p}group list`);
        const words = truncate(rest.slice(2).join(' '), MAX_SAY_CHARS);
        const cast = groupRecords(group).filter((r) => live.has(r.id));
        if (!cast.length) return msg.reply('no group bots online.');
        for (const rec of cast.slice(0, 8)) {
          wakeBot(rec);
          const text = words || voiceFor(rec).line('smalltalk', {
            topic: group.settings.niche ?? undefined,
            topicChance: group.settings.niche ? 0.5 : 0
          });
          await sendAsBot(live.get(rec.id), rec, msg.channel, text, 'group');
        }
        return undefined;
      }
      const group = getGroup(state, sub);
      if (group) {
        const s = group.settings;
        return msg.reply([
          describeGroup(group, store.all()),
          `settings — vibe ${s.vibe ?? 'inherit'} · speed ${s.speed != null ? speedLabel(s.speed) : 'inherit'} · niche ${s.niche ?? '—'} · sleep exempt ${s.sleepExempt ? 'on' : 'off'} · home ${s.homeChannelId ? `<#${s.homeChannelId}>` : '—'} · vc ${s.vcChannelId ? `<#${s.vcChannelId}>` : '—'} · min humans ${s.minHumans ?? 1}`,
          `automation — ${Object.entries(group.automation).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(' · ')}`,
          `change with ${p}group set ${group.name} <key> <value> or ${p}config`
        ].join('\n'));
      }
      return msg.reply(usage);
    }

    default:
  }
}

// --- Join-to-create runtime -------------------------------------
// Mother client only (index.js wires VoiceStateUpdate on mother),
// so army clients never double-create temps. temps: channelId ->
// {channelId, guildId, ownerId, botIds}
export const jtcTemps = new Map();
const jtcBusy = new Set(); // userIds mid-creation (dedupe rapid joins)

// Bring a group of n bots into a voice channel, staggered.
export async function joinGroup(channelId, n, { wake = false, isOwner = false } = {}) {
  const awakeIds = new Set(awakeRecords(store.all()).map((r) => r.id));
  const candidates = [...live.entries()].map(([id, client]) => ({
    id, client, rec: store.byId(id),
    asleep: !awakeIds.has(id),
    inVoice: Boolean(client.user?.id && connections.has(client.user.id)
      && connections.get(client.user.id).joinConfig.channelId !== channelId)
  })).filter((c) => c.rec?.enabled);
  const picked = selectGroup(candidates, {
    min: n, max: n, isOwner: isOwner || wake
  });
  const delays = staggerDelays(picked.length);
  let brought = 0;
  for (let i = 0; i < picked.length; i++) {
    const { client, rec, asleep } = picked[i];
    if (asleep && wake) wakeBot(rec);
    await sleep(delays[i]);
    try {
      await join(client, channelId);
      if (rec.listener) attachEars(client, rec);
      brought++;
      if (brought === 1) {
        // One light voice greeting, no text spam.
        setTimeout(() => speak(client, 'yo, we pulled up', rec.pitch ?? 1), 1200);
      }
    } catch { /* bot may lack access to that vc; group continues */ }
  }
  return { brought, botIds: picked.map((c) => c.id) };
}

async function handleJtc(oldS, newS) {
  const guild = newS.guild ?? oldS.guild;
  if (!guild) return;
  const g = guildCfg(guild.id);
  const jtc = normalizeJtc(g.jtc);
  // Humans left in the old channel (for temp cleanup decision).
  let humansInOld = null;
  if (oldS.channelId && jtcTemps.has(oldS.channelId)) {
    const oldCh = guild.channels.cache.get(oldS.channelId);
    humansInOld = oldCh
      ? [...oldCh.members.values()].filter((m) => !m.user.bot).length
      : 0;
  }
  const decision = jtcDecision({
    config: jtc, temps: jtcTemps, guildId: guild.id,
    userId: newS.id, isBot: Boolean(newS.member?.user?.bot),
    oldChannelId: oldS.channelId, newChannelId: newS.channelId,
    humansInOld
  });
  if (decision.action === 'cleanup') {
    const temp = decision.temp;
    jtcTemps.delete(temp.channelId);
    for (const botId of temp.botIds ?? []) {
      const c = live.get(botId);
      if (c) leave(c);
    }
    const ch = guild.channels.cache.get(temp.channelId);
    await ch?.delete('join-to-create: empty').catch(() => {});
    return;
  }
  if (decision.action === 'move-existing') {
    await newS.member?.voice?.setChannel(decision.temp.channelId).catch(() => {});
    return;
  }
  if (decision.action !== 'create') return;
  if (jtcBusy.has(newS.id)) return;
  jtcBusy.add(newS.id);
  try {
    const lobby = guild.channels.cache.get(jtc.channelId);
    const member = newS.member;
    if (!lobby || !member) return;
    const isOwner = newS.id === config.ownerId;
    const count = jtc.min + Math.floor(Math.random() * (jtc.max - jtc.min + 1));
    let targetId = lobby.id; // fallback: group joins the lobby
    let temp = null;
    try {
      temp = await guild.channels.create({
        name: tempChannelName(member.displayName ?? member.user.username),
        type: 2, // GuildVoice
        parent: lobby.parentId ?? undefined,
        permissionOverwrites: lobby.permissionOverwrites?.cache
          ? [...lobby.permissionOverwrites.cache.values()].map((o) => ({
            id: o.id, allow: o.allow, deny: o.deny, type: o.type
          }))
          : undefined,
        reason: 'join-to-create'
      });
      await member.voice.setChannel(temp.id);
      targetId = temp.id;
    } catch {
      // Missing Manage Channels / Move Members: never crash, the
      // group simply joins the lobby VC instead (!doctor explains).
      if (temp) await temp.delete().catch(() => {});
      temp = null;
      targetId = lobby.id;
    }
    const { botIds } = await joinGroup(targetId, count, { isOwner });
    if (temp) {
      jtcTemps.set(temp.id, {
        channelId: temp.id, guildId: guild.id,
        ownerId: newS.id, botIds
      });
    }
  } finally {
    jtcBusy.delete(newS.id);
  }
}

export async function onVoiceState(oldS, newS) {
  // Join-to-create first (any human), then owner vcfollow.
  await handleJtc(oldS, newS).catch(() => {});
  if (newS.id !== config.ownerId || !newS.channelId) return;
  for (const id of followers) {
    const c = live.get(id);
    if (!c) continue;
    const followerRec = store.byId(id);
    if (followerRec) wakeBot(followerRec); // following the owner = up
    if (connections.get(c.user.id)?.joinConfig.channelId === newS.channelId) continue;
    const joined = await join(c, newS.channelId).then(() => true).catch(() => false);
    const rec = store.byId(id);
    if (joined && rec?.listener) attachEars(c, rec);
    await sleep(900);
  }
}

// --- Config panel runtime ------------------------------------------
// Bleed-style category panel (panel.js view models -> discord.js
// components). /config is ephemeral; !config posts in channel.
// Either way only the owner can click, sessions expire in 10m.

const PANEL_BUILDERS = {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType
};

export function panelCtx({ channelId = null, guildId = null, page = 'main' } = {}) {
  const alive = aliveStats();
  return {
    state,
    channelId,
    guildId,
    page,
    records: store.all(),
    liveIds: new Set(live.keys()),
    extras: {
      listeners: store.all().filter((b) => b.listener).length,
      inVoice: connections.size,
      packs: packCount(),
      games: gamesCount(),
      convos: convoCount(),
      brain: brainMode(),
      awake: alive.awake,
      aliveSummary: `presence ${alive.presenceEnabled ? 'on' : 'off'} · sleep ${alive.sleepEnabled ? 'on' : 'off'} (${alive.tz}) · ${alive.awake} awake, ${alive.asleep} asleep`
    }
  };
}

export const panelPayload = (ctx, page = 'main') =>
  toPayload(buildPanelView(ctx, page), PANEL_BUILDERS);

// Bring specific bots into a voice channel, staggered (group
// summon / panel). Owner-explicit, so sleepers wake.
export async function joinBots(channelId, recs, { wake = true } = {}) {
  let brought = 0;
  for (const rec of recs) {
    const client = live.get(rec.id);
    if (!client) continue;
    if (wake) wakeBot(rec);
    const ok = await join(client, channelId).then(() => true).catch(() => false);
    if (ok) {
      brought++;
      if (rec.listener) attachEars(client, rec);
    }
    await sleep(700);
  }
  return brought;
}

export function groupRecords(group) {
  return (group?.memberIds ?? [])
    .map((id) => store.byId(id)).filter(Boolean);
}

async function runGroupConvo(channel, group, topic = null) {
  const cast = groupRecords(group).filter((r) => live.has(r.id));
  if (cast.length < 2) return 0;
  return runConvo(channel, cast[0], cast[1],
    4 + Math.floor(Math.random() * 4), {
      clients: live, cast: cast.slice(0, 3),
      topic: topic ?? group.settings.niche ?? null,
      wakeSleeping: true,
      vibe: group.settings.vibe ?? undefined,
      speedScale: group.settings.speed === 'instant'
        ? 4 : (group.settings.speed ?? 1)
    });
}

// Runtime side effects panel actions ask for. ctx carries the
// interaction/message context (channel, member voice, author).
export async function runPanelEffects(effects, ctx) {
  for (const effect of effects ?? []) {
    try {
      if (effect === 'refresh') refresh();
      else if (effect === 'presence') setPresenceEnabled(state.presenceEnabled !== false);
      else if (effect === 'sleep') setSleepEnabled(state.sleepEnabled !== false);
      else if (effect === 'shufflePresence') await shufflePresence();
      else if (effect === 'wakeAll') wakeBots(store.all());
      else if (effect === 'welcomeTest' && ctx.channel) {
        await previewWelcome(ctx.channel, {
          name: ctx.member?.displayName ?? ctx.user?.username ?? 'owner',
          mention: `<@${ctx.user.id}>`,
          guildName: ctx.guild?.name
        });
      } else if (effect === 'stopConvo') stopConvo(ctx.channelId);
      else if (effect === 'stopGames') stopGames();
      else if (effect === 'listenAll' || effect === 'listenOff') {
        const on = effect === 'listenAll';
        for (const r of store.all()) {
          store.update(r.id, { listener: on });
          const c = live.get(r.id);
          if (!c) continue;
          if (!on) detachEars(c);
          else if (connections.has(c.user.id)) attachEars(c, r);
        }
      } else if (effect.startsWith('group:')) {
        const [, kind, name] = effect.split(':');
        const group = getGroup(state, name);
        if (!group) continue;
        if (kind === 'summon') {
          const vc = ctx.member?.voice?.channel;
          if (vc) await joinBots(vc.id, groupRecords(group));
        } else if (kind === 'convo' && ctx.channel) {
          await runGroupConvo(ctx.channel, group);
        }
      }
    } catch (e) {
      // Panel effects are best-effort; the setting already saved.
      console.warn('[panel]', effect, e.message);
    }
  }
}

// Component interactions from the panel (index.js wires this).
export async function handlePanelInteraction(i) {
  const found = panelSession(i.message.id, i.user.id);
  if (!found.ok) {
    return i.reply({ content: found.error, ephemeral: true }).catch(() => {});
  }
  const { session } = found;
  const ctx = {
    ...panelCtx({
      channelId: session.ctx.channelId ?? i.channelId,
      guildId: session.ctx.guildId ?? i.guildId,
      page: session.page
    }),
    channel: i.channel,
    guild: i.guild,
    member: i.member,
    user: i.user
  };
  const { view, notice, effects, page } = handlePanelAction(
    ctx, i.customId, i.values ?? []);
  session.page = page;
  session.ctx = { channelId: ctx.channelId, guildId: ctx.guildId };
  saveState();
  await i.update(toPayload(view, PANEL_BUILDERS)).catch(() => {});
  if (notice) {
    await i.followUp({ content: notice, ephemeral: true }).catch(() => {});
  }
  await runPanelEffects(effects, ctx);
}

export { registerPanel };
