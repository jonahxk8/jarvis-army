import { store } from './store.js';
import { attachEars, joinAll, kill, live } from './army.js';
import { connections, join, leave, speak } from './voice.js';
import { reset } from './brain.js';
import { endSession, reactAll, resetChannelMemory, runConvo, sessionCount, startSession } from './chat.js';
import { cfg, saveState } from './state.js';
import { refresh } from './autopilot.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const followers = new Set();
const lastSaid = new Map();

export const trackMessage = (m) => { if (!m.author.bot) lastSaid.set(m.channelId, m.content); };

export async function route(msg) {
  const [rawName, ...rest] = msg.content.slice(1).trim().split(/\s+/);
  const cmd = rawName.toLowerCase();
  const arg = rest.join(' ');
  const bots = [...live.values()];

  switch (cmd) {
    case 'react': {
      const emoji = arg || '🐰';
      const n = await reactAll(msg, live, emoji, 30);
      return msg.reply(`reacted with ${emoji} ×${n}`);
    }

    case 'mock': {
      const text = arg || lastSaid.get(msg.channelId);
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
        const m = msg.guild.members.cache.get(b.user.id);
        if (m?.voice.channel) { await m.voice.setMute(mute).catch(() => {}); n++; }
        await sleep(150);
      }
      return msg.reply(`${mute ? 'muted' : 'unmuted'} ${n}.`);
    }

    case 'vcfollow': {
      const on = (arg || 'on').toLowerCase() !== 'off';
      followers.clear();
      for (const r of store.all()) {
        r.follow = on;
        if (on && live.has(r.id)) followers.add(r.id);
      }
      return msg.reply(on ? `following you, ${followers.size} strong.` : 'standing down.');
    }

    case 'leave': {
      bots.forEach(leave); followers.clear();
      return msg.reply('all out.');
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
      c.autoChat = (arg || 'on').toLowerCase() !== 'off';
      saveState(); refresh();
      return msg.reply(`autochat ${c.autoChat ? 'on' : 'off'}.`);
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
      if (arg === 'off') {
        store.all().forEach((r) => store.update(r.id, { listener: false }));
        return msg.reply('ears off.');
      }
      const t = arg === 'all' ? store.all() : [store.get(arg)];
      t.forEach((r) => r && store.update(r.id, { listener: true }));
      return msg.reply(`listening: ${t.filter(Boolean).map((x) => x.label).join(', ')} — rejoin to apply.`);
    }

    case 'convo': {
      const cast = [...bots].sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return msg.reply('need two bots online.');
      const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
      const n = await runConvo(msg.channel, a, b, Math.min(Number(arg) || 6, 20), { clients: live });
      return n ? null : msg.reply('a convo is already running here.');
    }

    case 'say': {
      const [label, ...words] = arg.split(' ');
      const rec = store.get(label);
      const c = rec && live.get(rec.id);
      if (!c) return msg.reply('unknown bot.');
      return speak(c, words.join(' '), rec.pitch);
    }

    case 'status':
      return msg.reply(
        `online ${live.size}/${store.all().length} · voice ${connections.size} · ears ` +
        `${store.all().filter((b) => b.listener).length} · sessions ${sessionCount()}`
      );

    case 'reset':
      store.all().forEach((r) => reset(r.id));
      resetChannelMemory();
      return msg.reply('memory wiped.');

    default:
  }
}

export async function onVoiceState(oldS, newS) {
  if (newS.id !== process.env.OWNER_ID || !newS.channelId) return;
  for (const id of followers) {
    const c = live.get(id);
    if (!c) continue;
    if (c.guilds.cache.first()?.members.me?.voice.channelId === newS.channelId) continue;
    await join(c, newS.channelId).catch(() => {});
    await sleep(900);
  }
}