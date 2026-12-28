import { Readable } from 'node:stream';
import { spawn as spawnProc } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import googleTTS from 'google-tts-api';
import prism from 'prism-media';
import {
  AudioPlayerStatus, EndBehaviorType, NoSubscriberBehavior, StreamType,
  VoiceConnectionStatus, createAudioPlayer, createAudioResource,
  entersState, getVoiceConnection, joinVoiceChannel
} from '@discordjs/voice';
import { config, log } from './core.js';

export const connections = new Map();
const players = new Map();
const queues = new Map();

export function getPlayer(clientId) {
  if (players.has(clientId)) return players.get(clientId);
  const p = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
  players.set(clientId, p);
  queues.set(clientId, { player: p, items: [], running: false });
  return p;
}

export function destroyPlayer(clientId) {
  players.get(clientId)?.stop(true);
  players.delete(clientId); queues.delete(clientId);
}

function pitchShift(buf, factor) {
  return new Promise((resolve, reject) => {
    const ff = spawnProc(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-filter:a', `asetrate=48000*${factor},aresample=48000,atempo=${(1 / factor).toFixed(4)}`,
      '-f', 'mp3', 'pipe:1'
    ]);
    const out = [];
    ff.stdout.on('data', (d) => out.push(d));
    ff.on('error', reject);
    ff.on('close', (c) => (c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${c}`))));
    ff.stdin.end(buf);
  });
}

async function synth(text, pitch = 1) {
  let buf;
  if (config.elevenLabs) {
    const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/onwK4e9ZLuTAKqWW03F9', {
      method: 'POST',
      headers: { 'xi-api-key': config.elevenLabs, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_turbo_v2_5' })
    });
    if (!r.ok) throw new Error(`elevenlabs ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  } else if (config.openai) {
    const r = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.openai}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', voice: 'onyx', input: text })
    });
    if (!r.ok) throw new Error(`openai tts ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  } else {
    const urls = googleTTS.getAllAudioUrls(text.slice(0, 180), { lang: 'en', slow: false, splitPunct: ',.' });
    const parts = [];
    for (const u of urls) parts.push(Buffer.from(await (await fetch(u.url)).arrayBuffer()));
    buf = Buffer.concat(parts);
  }
  return Number(pitch) === 1 ? buf : pitchShift(buf, Number(pitch));
}

export function speak(client, text, pitch = 1) {
  const q = queues.get(client.user.id);
  if (!q) return;
  q.items.push({ text, pitch });
  if (!q.running) drain(client.user.id);
}

async function drain(clientId) {
  const q = queues.get(clientId);
  if (!q) return;
  q.running = true;
  while (q.items.length) {
    const { text, pitch } = q.items.shift();
    try {
      const buf = await synth(text, pitch);
      await new Promise((res) => {
        const finish = () => { q.player.off('idle', finish); q.player.off('error', finish); res(); };
        q.player.once('idle', finish);
        q.player.once('error', finish);
        q.player.play(createAudioResource(Readable.from(buf), { inputType: StreamType.Arbitrary }));
      });
    } catch (e) { log.error('tts', e.message); }
  }
  q.running = false;
}

export async function join(client, channelId) {
  const guild = client.guilds.cache.first();
  if (!guild) throw new Error('bot is in no guild');
  const ch = guild.channels.cache.get(channelId);
  if (!ch) throw new Error('channel gone');

  const existing = connections.get(client.user.id);
  if (existing) {
    if (existing.joinConfig.channelId === channelId) return existing;
    existing.destroy();
  }

  const conn = joinVoiceChannel({
    channelId, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
    selfMute: true, selfDeaf: false, group: client.user.id
  });

  conn.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(conn, VoiceConnectionStatus.Signalling, 5000),
        entersState(conn, VoiceConnectionStatus.Connecting, 5000)
      ]);
    } catch { conn.destroy(); connections.delete(client.user.id); }
  });

  conn.subscribe(getPlayer(client.user.id));
  connections.set(client.user.id, conn);
  return conn;
}

export function leave(client) {
  connections.get(client.user.id)?.destroy();
  connections.delete(client.user.id);
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24);
  h.writeUInt32LE(48000 * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export async function transcribe(pcm) {
  const form = new FormData();
  form.append('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'u.wav');
  form.append('model', config.stt.model);
  const r = await fetch(`${config.stt.baseUrl}/audio/transcriptions`, {
    method: 'POST', headers: { authorization: `Bearer ${config.stt.key}` }, body: form
  });
  if (!r.ok) throw new Error(`stt ${r.status}`);
  return (await r.json()).text?.trim() ?? '';
}

export function listen(client, onUtterance) {
  const conn = connections.get(client.user.id);
  if (!conn) return;
  const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });

  conn.receiver.speaking.on('start', (userId) => {
    const member = client.guilds.cache.first()?.members.cache.get(userId);
    if (member?.user.bot) return;
    const stream = conn.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 700 }
    });
    const chunks = [];
    stream.pipe(decoder).on('data', (c) => chunks.push(c));
    decoder.once('end', async () => {
      const pcm = Buffer.concat(chunks);
      if (pcm.length < 19200) return;
      try {
        const text = await transcribe(pcm);
        if (text) onUtterance({ member, text });
      } catch (e) { log.error('stt', e.message); }
    });
  });
}