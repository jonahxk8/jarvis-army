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

// Per-bot TTS voice profiles (pure module, built alongside): loaded
// defensively so speech still works with local fallbacks if it is
// absent. Profile shape: {pitch, rate, lang, variant, energy, pauseMs}.
const voiceProfileModule = await import('./voice-profile.js')
  .catch(() => null);

export const connections = new Map();
const players = new Map();
const queues = new Map();
const listening = new Map(); // clientId -> { conn, onStart }

const MAX_QUEUE = 5;
const MAX_TTS_CHARS = 300;
const clampNum = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

// Normalize a pitch number or profile object into a full profile.
// Uses voice-profile.js when present; local clamps otherwise.
export function normalizeSpeechProfile(pitchOrProfile) {
  const raw = typeof pitchOrProfile === 'number'
    ? { pitch: pitchOrProfile }
    : (pitchOrProfile && typeof pitchOrProfile === 'object'
      ? pitchOrProfile : {});
  let normalized = raw;
  try {
    normalized = voiceProfileModule?.normalizeVoiceProfile?.(raw) ?? raw;
  } catch { normalized = raw; }
  const variant = normalized.variant ?? raw.variant ?? null;
  const lang = normalized.lang ?? raw.lang
    ?? (typeof variant === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(variant)
      ? variant : 'en-US');
  return {
    pitch: clampNum(normalized.pitch ?? raw.pitch, 0.5, 2, 1),
    rate: clampNum(normalized.rate ?? raw.rate, 0.5, 2, 1),
    lang: String(lang || 'en-US').slice(0, 12),
    variant: variant ?? null,
    energy: normalized.energy === undefined && raw.energy === undefined
      ? null : clampNum(normalized.energy ?? raw.energy, 0, 1, 0.5),
    pauseMs: clampNum(normalized.pauseMs ?? raw.pauseMs, 0, 3000, 0)
  };
}

// The speaking profile for a bot record (voice-profile.js owns the
// per-bot derivation; rec.pitch stays the legacy fallback).
export function voiceProfileForBot(rec) {
  try {
    const profile = voiceProfileModule?.voiceProfileFor?.(rec);
    if (profile) return normalizeSpeechProfile(profile);
  } catch { /* fall through to record fields */ }
  return normalizeSpeechProfile(
    rec?.voiceProfile ?? rec?.voice ?? { pitch: rec?.pitch ?? 1 });
}

// Text a TTS voice should actually say: no links, mentions, emoji,
// markdown or code. Empty/link-only input becomes '' (skip speech).
export function spokenTextSafe(text) {
  try {
    const spoken = voiceProfileModule?.spokenText?.(text, { maxChars: MAX_TTS_CHARS });
    if (typeof spoken === 'string') return spoken.trim();
  } catch { /* local fallback below */ }
  return String(text ?? '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<@!?\d+>|<#\d+>|<@&\d+>/g, ' ')
    .replace(/<a?:\w+:\d+>/g, ' ')
    .replace(/[*_`~>#|]/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- VC speech lock ----------------------------------------------------
// One bot speaks at a time per voice channel so the army never
// talks over itself. Leader/owner lines jump the wait queue, never
// preempt the current speaker. Backed by voice-profile.js
// createSpeechLock (sync acquire + promotion on release; we poll
// for promotion), with a local fallback if the module is absent.
const moduleLock = (() => {
  try {
    return voiceProfileModule?.createSpeechLock?.({ staleMs: 60_000 }) ?? null;
  } catch { return null; }
})();

const localLockState = new Map(); // key -> {holder, queue:[{priority,at,grant}]}
function localAcquire(key, priority) {
  return new Promise((resolve) => {
    let settled = false;
    const grant = (release) => {
      if (settled) { release(); return; }
      settled = true;
      resolve(release);
    };
    let slot = localLockState.get(key);
    if (!slot) {
      slot = { holder: null, queue: [] };
      localLockState.set(key, slot);
    }
    const makeRelease = (token) => () => {
      if (slot.holder !== token) return;
      slot.holder = null;
      slot.queue.sort((a, b) => b.priority - a.priority || a.at - b.at);
      const next = slot.queue.shift();
      if (next) {
        const nextToken = Symbol(key);
        slot.holder = nextToken;
        next.grant(makeRelease(nextToken));
      } else if (!slot.queue.length) {
        localLockState.delete(key);
      }
    };
    if (!slot.holder) {
      const token = Symbol(key);
      slot.holder = token;
      grant(makeRelease(token));
      return;
    }
    slot.queue.push({ priority, at: Date.now(), grant });
    setTimeout(() => grant(() => {}), 20_000).unref?.();
  });
}

// Resolves to a release function once this bot may speak in the
// channel. Times out unlocked after 20s rather than going silent.
async function acquireSpeech({ guildId, channelId, botId, priority }) {
  if (!channelId || !botId) return () => {};
  if (!moduleLock) {
    return localAcquire(`${guildId ?? 'dm'}:${channelId}`, priority);
  }
  const deadline = Date.now() + 20_000;
  let entry = moduleLock.acquire({ guildId, channelId, botId, priority });
  while (entry?.ok && !entry.granted && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    // Re-acquiring returns the existing entry (promoted or queued).
    entry = moduleLock.acquire({ guildId, channelId, botId, priority });
  }
  if (entry?.ok && entry.granted) {
    const token = entry.token;
    return () => { try { moduleLock.release(token); } catch { /* best-effort */ } };
  }
  if (entry?.token) {
    try { moduleLock.release(entry.token); } catch { /* timed out queued */ }
  }
  return () => {};
}

const priorityValue = (opts = {}) => {
  let priority = Number.isFinite(opts.priority) ? opts.priority : 0;
  try {
    priority = Math.max(priority,
      voiceProfileModule?.speechPriority?.(opts) ?? 0);
  } catch { /* local mapping below */ }
  if (opts.priority === 'owner' || opts.owner || opts.ownerCommand) {
    priority = Math.max(priority, 100);
  } else if (opts.priority === 'leader' || opts.leader || opts.isLeader) {
    priority = Math.max(priority, 80);
  } else if (opts.actingLeader || opts.isActingLeader) {
    priority = Math.max(priority, 60);
  } else if (opts.priority === 'high') {
    priority = Math.max(priority, 40);
  }
  return priority;
};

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

// Pitch/rate/energy shaping via ffmpeg: asetrate shifts pitch,
// atempo restores duration scaled by rate, volume maps energy.
function shapeAudio(buf, { pitch = 1, rate = 1, energy = null } = {}) {
  const filters = [];
  if (pitch !== 1) filters.push(`asetrate=48000*${pitch}`, 'aresample=48000');
  const tempo = rate / pitch;
  if (Math.abs(tempo - 1) > 0.01) {
    filters.push(`atempo=${clampNum(tempo, 0.5, 2, 1).toFixed(4)}`);
  }
  if (energy !== null) filters.push(`volume=${(0.65 + energy * 0.7).toFixed(3)}`);
  if (!filters.length) return Promise.resolve(buf);
  return new Promise((resolve, reject) => {
    const ff = spawnProc(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-filter:a', filters.join(','),
      '-f', 'mp3', 'pipe:1'
    ]);
    const out = [];
    ff.stdout.on('data', (d) => out.push(d));
    ff.on('error', reject);
    ff.on('close', (c) => (c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${c}`))));
    ff.stdin.end(buf);
  });
}

async function synth(rawText, profile) {
  const text = truncate(rawText, MAX_TTS_CHARS);
  let buf;
  let rateApplied = false;
  if (config.elevenLabs) {
    const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/onwK4e9ZLuTAKqWW03F9', {
      method: 'POST',
      headers: { 'xi-api-key': config.elevenLabs, 'content-type': 'application/json' },
      body: JSON.stringify({
        text, model_id: 'eleven_turbo_v2_5',
        voice_settings: { speed: clampNum(profile.rate, 0.7, 1.2, 1) }
      })
    });
    if (!r.ok) throw new Error(`elevenlabs ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
    rateApplied = true;
  } else if (config.openai) {
    const r = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.openai}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'tts-1', voice: 'onyx', input: text,
        speed: clampNum(profile.rate, 0.25, 4, 1)
      })
    });
    if (!r.ok) throw new Error(`openai tts ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
    rateApplied = true;
  } else {
    // Free Google TTS: lang + slow flag approximate the profile;
    // remaining rate/pitch/energy shaping happens in ffmpeg.
    const urls = googleTTS.getAllAudioUrls(text.slice(0, 180), {
      lang: profile.lang, slow: profile.rate < 0.9, splitPunct: ',.'
    });
    const parts = [];
    for (const u of urls) parts.push(Buffer.from(await (await fetch(u.url)).arrayBuffer()));
    buf = Buffer.concat(parts);
  }
  return shapeAudio(buf, {
    pitch: profile.pitch,
    rate: rateApplied ? 1 : profile.rate,
    energy: profile.energy
  });
}

// speak(client, text, pitchOrProfile, {priority, channelId, guildId,
// leader}) — backward compatible with the old numeric pitch. Returns
// true if queued. Empty/link-only text and a full queue drop the
// line gracefully; speech failures never affect text chat.
export function speak(client, text, pitchOrProfile = 1, opts = {}) {
  try {
    const q = client?.user?.id ? queues.get(client.user.id) : null;
    const spoken = spokenTextSafe(text);
    if (!q || !spoken) return false;
    if (q.items.length >= MAX_QUEUE) return false;
    const conn = connections.get(client.user.id);
    // Legacy numeric-pitch callers (chat debate-in-VC, commands JTC
    // greeting, welcome-in-VC) still get the bot's individual voice:
    // resolve the profile from the speaking bot's record.
    const profile = (pitchOrProfile === null
      || typeof pitchOrProfile === 'number') && client.jarvis
      ? voiceProfileForBot(client.jarvis)
      : normalizeSpeechProfile(pitchOrProfile);
    const item = {
      text: truncate(spoken, MAX_TTS_CHARS),
      profile,
      priority: priorityValue(opts),
      channelId: opts.channelId ?? conn?.joinConfig.channelId ?? null,
      guildId: opts.guildId ?? conn?.joinConfig.guildId ?? null,
      at: Date.now()
    };
    // Leader/owner lines jump this bot's own queue too.
    const insertAt = q.items.findIndex((i) => i.priority < item.priority);
    if (insertAt === -1) q.items.push(item);
    else q.items.splice(insertAt, 0, item);
    if (!q.running) drain(client.user.id);
    return true;
  } catch (e) {
    log.warn('tts queue', e.message);
    return false;
  }
}

async function drain(clientId) {
  const q = queues.get(clientId);
  if (!q || q.running) return;
  q.running = true;
  try {
    while (q.items.length) {
      const item = q.items.shift();
      let release = null;
      try {
        const buf = await synth(item.text, item.profile);
        // One voice at a time per VC: synth first (parallel-safe),
        // then hold the channel lock only for playback + pause.
        if (item.channelId) {
          release = await acquireSpeech({
            guildId: item.guildId, channelId: item.channelId,
            botId: clientId, priority: item.priority
          });
        }
        await new Promise((res) => {
          const finish = () => { q.player.off('idle', finish); q.player.off('error', finish); res(); };
          q.player.once('idle', finish);
          q.player.once('error', finish);
          q.player.play(createAudioResource(Readable.from(buf), { inputType: StreamType.Arbitrary }));
        });
        if (item.profile.pauseMs > 0) {
          await new Promise((r) => setTimeout(r, item.profile.pauseMs));
        }
      } catch (e) {
        log.warn('tts', e.message); // skip speech, never crash
      } finally {
        try { release?.(); } catch { /* lock release is best-effort */ }
      }
    }
  } finally {
    q.running = false;
  }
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

// The voice channel this bot is currently connected to, or null.
export const currentVoiceChannel = (client) =>
  client?.user?.id
    ? connections.get(client.user.id)?.joinConfig.channelId ?? null
    : null;
export const currentVoiceGuild = (client) =>
  client?.user?.id
    ? connections.get(client.user.id)?.joinConfig.guildId ?? null
    : null;

export function leave(client) {
  if (!client?.user?.id) return;
  const q = queues.get(client.user.id);
  if (q) q.items.length = 0; // no ghost speech after leaving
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
            member, text,
            channelId: conn.joinConfig.channelId,
            guildId: conn.joinConfig.guildId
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
