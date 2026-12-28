import { store } from './store.js';
import { aiChannels, joinAll, live, kill } from './army.js';
import { connections, join, leave, speak } from './voice.js';
import { converse, reset } from './brain.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const followers = new Set();
const lastSaid = new Map();

export const trackMessage = (m) => { if (!m.author.bot) lastSaid.set(m.channelId, m.content); };

export async function route(msg) {
  const [name, ...rest] = msg.content.slice(1).trim().split(/\s+/);
  const arg = rest.join(' ');
  const bots = [...live.values()];
  const cmd = name.toLowerCase();

  switch (cmd) {
    case 'react': {
      const emoji = arg || '🐰';
      let n = 0;
      for (const b of bots) {
        await b.rest.put(`/channels/${msg.channelId}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}/@me`)
          .then(() => n++).catch(() => {});
        await sleep(120);
      }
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
    case 'ai': {
      const on = (arg || 'on').toLowerCase() !== 'off';
      on ? aiChannels.add(msg.channelId) : aiChannels.delete(msg.channelId);
      return msg.reply(`ambient chatter ${on ? 'on' : 'off'}.`);
    }
    case 'listen': {
      if (arg === 'off') { store.all().forEach((r) => store.update(r.id, { listener: false })); return msg.reply('ears off.'); }
      const t = arg === 'all' ? store.all() : [store.get(arg)];
      t.forEach((r) => r && store.update(r.id, { listener: true }));
      return msg.reply(`listening: ${t.filter(Boolean).map((x) => x.label).join(', ')} — restart to apply.`);
    }
    case 'convo': {
      const cast = [...bots].sort(() => Math.random() - 0.5).slice(0, 2);
      if (cast.length < 2) return msg.reply('need two bots in voice.');
      const [a, b] = cast.map((c) => store.byId(c.jarvis.id));
      await converse(a, b, Math.min(Number(arg) || 6, 20), async (rec, line) => {
        msg.channel.send(`**${rec.label}:** ${line}`).catch(() => {});
        const c = live.get(rec.id);
        if (c) speak(c, line, rec.pitch);
        await sleep(700);
      });
      return;
    }
    case 'say': {
      const [label, ...words] = arg.split(' ');
      const rec = store.get(label);
      const c = rec && live.get(rec.id);
      if (!c) return msg.reply('unknown bot.');
      return speak(c, words.join(' '), rec.pitch);
    }
    case 'status':
      return msg.reply(`online ${live.size}/${store.all().length} · voice ${connections.size} · ears ${store.all().filter((b) => b.listener).length}`);
    case 'reset':
      store.all().forEach((r) => reset(r.id));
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