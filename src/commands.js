import { store } from './store.js';
import { attachEars, detachEars, joinAll, live } from './army.js';
import { connections, join, leave, listenerCount, speak } from './voice.js';
import { aiStackStatus, memoryStats, reset } from './brain.js';
import {
  convoCount, endAllSessions, endSession, gamesCount, interactionStats,
  moodTracker, noteHumanActivity, reactAll, resetChannelMemory,
  packCount, runConvo, sessionCount, startPack, startSession,
  stopAllConvos, stopConvo, stopGames
} from './chat.js';
import { normalizeVibe } from './human.js';
import { cfg, clearAllModes, modeCounts, saveState, setInteractAll, state } from './state.js';
import { refresh } from './autopilot.js';
import { brainMode, config, ttsProvider } from './core.js';
import { clamp, parseCommand, traitFor, truncate } from './util.js';
import {
  applyNickname, formatNames, parseRenameArgs, planRename, planReset,
  resolveBot, summarizeNickResults
} from './names.js';
import { effectiveSpeed, parseSpeedArgs, speedLabel } from './speed.js';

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
    `**voice** — ${p}jvc · ${p}summon <label> · ${p}leave · ${p}vcfollow [off] · ${p}vcmute/${p}vcunmute · ${p}listen <label|all|off> · ${p}say <label> <words> · ${p}mock [words]`,
    `**chat** — ${p}chat [@user] [label] · ${p}endchat · ${p}convo [turns] [topic] · ${p}stopconvo · ${p}react [emoji]`,
    `**modes** (this channel) — ${p}interact [off|all on|all off] · ${p}ai [off] · ${p}reactmode [off] · ${p}autochat [on|off|auto] · ${p}vibe chill|normal|chaotic · ${p}speed slow|normal|fast|instant|<0.25-4> (here; ${p}speed global <...> everywhere, ${p}speed reset clears) · ${p}rate <0.02-1>`,
    '**anyone can start games** — say `jarvis would you rather` · `jarvis debate <topic>` · `jarvis roast battle` · `jarvis story` · `jarvis rate <thing>` · `jarvis poll <a> or <b>`',
    '**privacy** — say `jarvis forget me` and the army wipes what it remembers about you',
    `**pack** — ${p}pack @user [rounds] (army roasts a volunteer; anyone can say \`jarvis pack me\`, target can say stop anytime)`,
    `**trends** — ${p}trend add <text> · ${p}trend list · ${p}trend remove <n> (bots weave these into banter/replies)`,
    `**pool** — ${p}status · ${p}doctor · ${p}names · ${p}rename <old|@bot> <new name...> (sets its server nickname; ${p}rename <old> reset undoes) · ${p}pitch <label> <0.7-1.4> · ${p}reset · ${p}quiet (panic: everything stops, bots stay online)`,
    "anyone can talk to the bots: say `jarvis` anywhere for one elected bot, or say a bot's own name anywhere (`yo friday you seeing this`, `that was crazy friday`) and THAT bot answers — name several and each answers briefly (max 3). @mention, reply-to, and DMs work too.",
    'pool management (add/remove tokens) is `/token` — owner only, replies are private.'
  ].join('\n');
}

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
      for (const b of [...bots].sort(() => Math.random() - 0.5).slice(0, 8)) {
        speak(b, text, store.byId(b.jarvis.id)?.pitch ?? 1);
        await sleep(400);
      }
      return msg.react('😂');
    }

    case 'jvc': {
      const ch = msg.member?.voice?.channel;
      if (!ch) return msg.reply('get in a voice channel first.');
      await msg.react('⏳');
      return msg.reply(`brought ${await joinAll(ch.id)} online into ${ch.name}.`);
    }

    case 'summon': {
      const rec = store.get(arg);
      const ch = msg.member?.voice?.channel;
      if (!rec) return msg.reply('unknown bot.');
      if (!ch) return msg.reply('get in a voice channel first.');
      const c = live.get(rec.id);
      if (!c) return msg.reply(`${rec.label} is offline.`);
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
        return msg.reply(`usage: ${config.prefix}vibe chill|normal|chaotic — scales banter, chime-ins, ambient, roast heat (budget still caps spam)`);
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
      }, rounds);
      if (result === 'busy') return msg.reply('a pack is already running here');
      if (result === 'cooldown') return msg.reply('that target is on pack cooldown, let their aura recover');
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
      const rec = label
        ? store.get(label)
        : store.byId([...live.keys()][Math.floor(Math.random() * live.size)]);
      if (!rec || !live.has(rec.id)) return msg.reply('no bot available.');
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
        // Already in voice? Ears on now, no rejoin needed.
        if (c && connections.has(c.user.id) && attachEars(c, r)) attached++;
      }
      const names = targets.map((x) => x.label).join(', ');
      return msg.reply(attached
        ? `listening: ${names} (${attached} live now).`
        : `listening: ${names} — applies when they join voice.`);
    }

    case 'convo': {
      const cast = [...bots].sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return msg.reply('need two bots online.');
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

    default:
  }
}

export async function onVoiceState(oldS, newS) {
  if (newS.id !== config.ownerId || !newS.channelId) return;
  for (const id of followers) {
    const c = live.get(id);
    if (!c) continue;
    if (connections.get(c.user.id)?.joinConfig.channelId === newS.channelId) continue;
    const joined = await join(c, newS.channelId).then(() => true).catch(() => false);
    const rec = store.byId(id);
    if (joined && rec?.listener) attachEars(c, rec);
    await sleep(900);
  }
}
