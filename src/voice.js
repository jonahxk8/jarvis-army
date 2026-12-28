import { Readable } from 'node:stream';
import { spawn as spawnProc } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import googleTTS from 'google-tts-api';
import prism from 'prism-media';
import {
  EndBehaviorType, NoSubscriberBehavior, StreamType, VoiceConnectionStatus,
  createAudioPlayer, createAudioResource, entersState, joinVoiceChannel
} from '@discordjs/voice';
import { config, log } from './core.js';
import { truncate } from './util.js';

export const connections = new Map();
const players = new Map();
const queues = new Map();
const listening = new Map(); // clientId -> { conn, onStart }

const MAX_QUEUE = 5;
const MAX_TTS_CHARS = 300;

export function getPlayer(clientId) {
  if (players.has(clientId)) return players.get(clientId);
  const p = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
  players.set(clientId, p);
  queues.set(clientId, { player: p, items: [], running: false });
  return p;
}

export function destroyPlayer(clientId) {
  if (!clientId) return;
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

async function synth(rawText, pitch = 1) {
  const text = truncate(rawText, MAX_TTS_CHARS);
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

// Returns true if queued. A full queue drops new lines instead of
// letting a bot talk for minutes after the moment has passed.
export function speak(client, text, pitch = 1) {
  const q = client?.user?.id ? queues.get(client.user.id) : null;
  if (!q || !String(text ?? '').trim()) return false;
  if (q.items.length >= MAX_QUEUE) return false;
  q.items.push({ text: truncate(text, MAX_TTS_CHARS), pitch });
  if (!q.running) drain(client.user.id);
  return true;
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
  // The channel may live in any guild this bot is in — not
  // necessarily the first one in its cache.
  const guild = [...client.guilds.cache.values()]
    .find((g) => g.channels.cache.has(channelId));
  if (!guild) {
    throw new Error('bot is not in that channel\'s server (or the channel is not cached)');
  }

  const existing = connections.get(client.user.id);
  if (existing) {
    if (existing.joinConfig.channelId === channelId) return existing;
    unlisten(client);
    existing.destroy();
    connections.delete(client.user.id);
  }

  const conn = joinVoiceChannel({
    channelId, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
    selfMute: false, selfDeaf: false, group: client.user.id
  });

  conn.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(conn, VoiceConnectionStatus.Signalling, 5000),
        entersState(conn, VoiceConnectionStatus.Connecting, 5000)
      ]);
    } catch {
      unlisten(client);
      conn.destroy();
      connections.delete(client.user.id);
    }
  });

  conn.subscribe(getPlayer(client.user.id));
  connections.set(client.user.id, conn);
  return conn;
}

export function leave(client) {
  if (!client?.user?.id) return;
  unlisten(client);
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
  if (!config.stt) return ''; // ears are optional; never crash voice
  const form = new FormData();
  form.append('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'u.wav');
  form.append('model', config.stt.model);
  const r = await fetch(`${config.stt.baseUrl}/audio/transcriptions`, {
    method: 'POST', headers: { authorization: `Bearer ${config.stt.key}` }, body: form
  });
  if (!r.ok) throw new Error(`stt ${r.status}`);
  return (await r.json()).text?.trim() ?? '';
}

const memberOf = (client, userId) => {
  for (const guild of client.guilds.cache.values()) {
    const member = guild.members.cache.get(userId);
    if (member) return member;
  }
  return null;
};

// Attach ears to the bot's current voice connection. Calling this
// again on the same connection just swaps the handler, so repeated
// joins/summons never stack duplicate speaking listeners.
export function listen(client, onUtterance) {
  if (!config.stt) {
    log.warn('listen requested but no STT configured — ears stay off');
    return false;
  }
  const conn = client?.user?.id ? connections.get(client.user.id) : null;
  if (!conn) return false;
  const existing = listening.get(client.user.id);
  if (existing?.conn === conn) { existing.onUtterance = onUtterance; return true; }
  if (existing) unlisten(client);

  const entry = { conn, onUtterance, active: new Set(), onStart: null };
  entry.onStart = (userId) => {
    if (entry.active.has(userId)) return; // one utterance per user at a time
    const member = memberOf(client, userId);
    if (member?.user.bot) return;
    entry.active.add(userId);

    // Fresh decoder per utterance: sharing one across speakers mixes
    // their audio and its single 'end' kills every later utterance.
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    const stream = conn.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 700 }
    });
    const chunks = [];
    let settled = false;
    const cleanup = () => {
      entry.active.delete(userId);
      stream.destroy?.();
      decoder.destroy?.();
    };
    decoder.on('data', (c) => chunks.push(c));
    decoder.once('error', (e) => {
      if (settled) return;
      settled = true;
      log.warn('stt decode', e.message);
      cleanup();
    });
    stream.once('error', (e) => {
      if (settled) return;
      settled = true;
      log.warn('stt stream', e.message);
      cleanup();
    });
    stream.pipe(decoder);
    decoder.once('end', async () => {
      if (settled) return;
      settled = true;
      const pcm = Buffer.concat(chunks);
      cleanup();
      if (pcm.length < 19200) return;
      try {
        const text = await transcribe(pcm);
        if (text) {
          await entry.onUtterance({
            member, text, channelId: conn.joinConfig.channelId
          });
        }
      } catch (e) { log.error('stt', e.message); }
    });
  };
  conn.receiver.speaking.on('start', entry.onStart);
  listening.set(client.user.id, entry);
  return true;
}

export function unlisten(client) {
  const id = client?.user?.id;
  if (!id) return;
  const entry = listening.get(id);
  if (!entry) return;
  entry.conn.receiver.speaking.off?.('start', entry.onStart);
  entry.active.clear();
  listening.delete(id);
}

export const listenerCount = () => listening.size;
