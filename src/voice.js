import { stripSlurs } from './safety.js';
import { Readable } from 'node:stream';
import { spawn as spawnProc } from 'node:child_process';
import { config, log } from './core.js';
import { truncate } from './util.js';
import { parseNameCalls } from './interact.js';
import { resolveAiConfig } from './freestack.js';
import { logEvent } from './logging.js';
import { JTC_LOBBY_WAIT_MS, lobbyWaitState } from './jtc.js';
import {
  describeSpeakEngine, pickBackchannel, prewarmSpeech,
  speakEngineMode, speakQuality, splitSentences, synthesizeLocal
} from './speak-engine.js';
export {
  describeSpeakEngine, setSpeakEngineMode, setSpeakQuality,
  speakEngineMode, speakEngineStatus, speakQuality
} from './speak-engine.js';

// Heavy voice deps load defensively: the pure ears logic below
// (routing, echo/VAD guards, rate limits) must stay importable in
// tests without node_modules, and a missing native dep should
// degrade to speak-only/text-only instead of crashing the army.
// In production these are real dependencies and load normally.
const ffmpegPath = await import('ffmpeg-static')
  .then((m) => m.default ?? null).catch(() => null);
const googleTTS = await import('google-tts-api')
  .then((m) => m.default ?? null).catch(() => null);
const prism = await import('prism-media')
  .then((m) => m.default ?? null).catch(() => null);
const voiceLib = await import('@discordjs/voice').catch(() => null);
const {
  AudioPlayerStatus, EndBehaviorType, NoSubscriberBehavior, StreamType,
  VoiceConnectionStatus, createAudioPlayer, createAudioResource,
  entersState, generateDependencyReport, joinVoiceChannel,
  version: voiceLibVersion
} = voiceLib ?? {};

// Discord made DAVE end-to-end encryption mandatory for every
// voice call on 2026-03-01; pre-DAVE libraries (@discordjs/voice
// <= 0.18, no @snazzah/davey) are rejected by the voice gateway
// (close 4017) or sit in the channel unable to send/receive a
// single audible frame — bots "in VC" but silent, ears deaf.
// DAVE support landed in @discordjs/voice 0.19 (Node >= 22.12).
export const VOICE_LIB_VERSION = voiceLibVersion ?? null;
export const daveCapable = () => {
  const [maj, min] = String(voiceLibVersion ?? '0.0').split('.').map(Number);
  return maj > 0 || min >= 19;
};
export function voiceDependencyReport() {
  try {
    return generateDependencyReport?.() ?? '@discordjs/voice not installed';
  } catch (e) {
    return `dependency report failed: ${e.message}`;
  }
}
// One line for !doctor / !voicetest. Never includes secrets.
export function voiceStackSummary() {
  const report = voiceDependencyReport();
  const davey = report.match(/@snazzah\/davey: ([^\n]+)/)?.[1]?.trim();
  const opus = report.match(/@discordjs\/opus: ([^\n]+)/)?.[1]?.trim();
  const ffmpeg = report.match(/FFmpeg\n- version: ([^\n]+)/)?.[1]?.trim();
  return `voice lib @discordjs/voice ${voiceLibVersion ?? 'missing'}`
    + ` · DAVE ${daveCapable() ? `on (davey ${davey ?? '?'})`
      : 'MISSING — pre-0.19 lib cannot speak/hear since Discord '
        + 'made DAVE mandatory 2026-03-01; update @discordjs/voice '
        + 'to ^0.19.2 and run Node >= 22.12'}`
    + ` · opus ${opus ?? '?'} · ffmpeg ${ffmpeg ?? '?'}`
    + ` · node ${process.version}`
    + ` · tts ${config.elevenLabs ? 'elevenlabs'
      : config.openai ? 'openai' : describeSpeakEngine()}`;
}

// Per-bot TTS voice profiles (pure module, built alongside): loaded
// defensively so speech still works with local fallbacks if it is
// absent. Profile shape: {pitch, rate, lang, variant, energy, pauseMs}.
const voiceProfileModule = await import('./voice-profile.js')
  .catch(() => null);

// MULTI-SERVER: every voice singleton is keyed bot x guild
// (`${botId}:${guildId}`). A bot can sit in a VC in server A and
// server B at once; joining/leaving/moving/empty rules in one
// guild never touch the other. (Previously one slot per bot:
// joining B destroyed A's connection — the multi-server bug.)
export const voiceKey = (botId, guildId) => `${botId}:${guildId ?? ''}`;
const keyBot = (key) => String(key).split(':')[0];
const keyGuild = (key) => String(key).split(':').slice(1).join(':') || null;
export const connections = new Map(); // bot:guild -> VoiceConnection
const voiceStates = new Map(); // bot:guild -> {muted, deafened}
const players = new Map(); // bot:guild -> AudioPlayer
const queues = new Map(); // bot:guild -> {player, items, running}
const listening = new Map(); // bot:guild -> { conn, onStart, ... }
// Where Discord actually has each bot right now, per guild. A mod
// dragging a bot to another VC does not update the
// @discordjs/voice joinConfig, so tracked state (updated on
// VoiceStateUpdate via noteExternalVoiceMove) wins over
// joinConfig everywhere.
const trackedVoice = new Map(); // bot:guild -> {guildId, channelId, joinedAt}

// All live voice slots for one bot: [{guildId, channelId, conn, joinedAt}]
export function voiceSlotsOf(client) {
  const id = client?.user?.id;
  if (!id) return [];
  const out = [];
  for (const [key, conn] of connections) {
    if (keyBot(key) !== String(id)) continue;
    const guildId = keyGuild(key) ?? conn?.joinConfig?.guildId ?? null;
    out.push({
      guildId,
      channelId: trackedVoice.get(key)?.channelId
        ?? conn?.joinConfig?.channelId ?? null,
      conn,
      joinedAt: trackedVoice.get(key)?.joinedAt ?? null
    });
  }
  return out;
}
export const connectionFor = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) return connections.get(voiceKey(client.user.id, guildId)) ?? null;
  return voiceSlotsOf(client)[0]?.conn ?? null;
};
export const hasVoiceConnection = (client, guildId = null) =>
  guildId ? Boolean(connectionFor(client, guildId))
    : voiceSlotsOf(client).length > 0;
export const inVoiceChannel = (client, channelId) =>
  voiceSlotsOf(client).some((slot) => slot.channelId === channelId);

// No empty/disallowed eviction in the first two minutes after a
// bot lands in a VC: external join-to-create systems (Bleed
// voicemaster etc.) move/rename/lock temps around the bot, member
// caches lag the move, and a sweep ticking seconds after join must
// not bounce the bot straight back out. Blacklist / unapproved
// server / explicit leave still apply instantly.
export const VC_JOIN_GRACE_MS = 2 * 60_000;
export const voiceJoinedAt = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) {
    return trackedVoice.get(voiceKey(client.user.id, guildId))?.joinedAt ?? null;
  }
  return voiceSlotsOf(client)[0]?.joinedAt ?? null;
};
export const inVoiceGrace = (client, now = Date.now(), guildId = null) => {
  const at = voiceJoinedAt(client, guildId);
  return at !== null && now - at < VC_JOIN_GRACE_MS;
};

// Owner-summoned intent: if an external system (Bleed lock/limit,
// a mod, a temp shuffle) disconnects a bot the owner explicitly
// summoned, it may rejoin ONCE while a human is still there. A
// second disconnect is respected — no fight with the temp owner.
const summonedIntents = new Map(); // bot:guild -> intent
export const SUMMON_REJOIN_WINDOW_MS = 30 * 60_000;
export function noteSummoned(client, {
  guildId = null, channelId = null, byOwner = false, now = Date.now()
} = {}) {
  if (!client?.user?.id || !channelId) return null;
  const intent = {
    guildId, channelId, byOwner: Boolean(byOwner), at: now, rejoins: 0
  };
  summonedIntents.set(voiceKey(client.user.id, guildId), intent);
  return intent;
}
export const summonedIntent = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) {
    return summonedIntents.get(voiceKey(client.user.id, guildId)) ?? null;
  }
  for (const [key, intent] of summonedIntents) {
    if (keyBot(key) === String(client.user.id)) return intent;
  }
  return null;
};
export function clearSummoned(client, guildId = null) {
  if (!client?.user?.id) return;
  if (guildId) {
    summonedIntents.delete(voiceKey(client.user.id, guildId));
    return;
  }
  for (const key of [...summonedIntents.keys()]) {
    if (keyBot(key) === String(client.user.id)) summonedIntents.delete(key);
  }
}
// Pure: may this bot rejoin after an external disconnect?
export function rejoinDecision({
  intent = null, guildId = null, channelId = null, humans = 0,
  approved = true, blacklisted = false, channelExists = true,
  now = Date.now()
} = {}) {
  if (!intent?.byOwner) return { rejoin: false, reason: 'not-owner-summoned' };
  if (intent.rejoins >= 1) return { rejoin: false, reason: 'already-rejoined-once' };
  if (now - intent.at > SUMMON_REJOIN_WINDOW_MS) {
    return { rejoin: false, reason: 'summon-expired' };
  }
  if (channelId && intent.channelId !== channelId) {
    return { rejoin: false, reason: 'different-channel' };
  }
  if (guildId && intent.guildId && intent.guildId !== guildId) {
    return { rejoin: false, reason: 'different-server' };
  }
  if (!approved) return { rejoin: false, reason: 'unapproved-server' };
  if (blacklisted) return { rejoin: false, reason: 'blacklisted' };
  if (!channelExists) return { rejoin: false, reason: 'channel-gone' };
  if (humans <= 0) return { rejoin: false, reason: 'no-humans' };
  return { rejoin: true, reason: 'owner-summoned-human-present' };
}
export function claimRejoin(client, guildId = null) {
  const intent = summonedIntent(client, guildId);
  if (intent) intent.rejoins++;
  return intent;
}

// Last VC leave per bot, with reason — "why'd they leave" must be
// answerable from !logs/dashboard instead of guesswork.
const lastVcLeaves = new Map(); // bot:guild -> {reason, channelId, guildId, at}
export const lastVcLeave = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) {
    return lastVcLeaves.get(voiceKey(client.user.id, guildId)) ?? null;
  }
  let latest = null;
  for (const [key, rec] of lastVcLeaves) {
    if (keyBot(key) === String(client.user.id)
      && (!latest || rec.at > latest.at)) latest = rec;
  }
  return latest;
};

const MAX_QUEUE = 5;
const MAX_TTS_CHARS = 300;
// Every TTS provider fetch is time-bounded (audit D4): a hung
// ElevenLabs/OpenAI/Google endpoint must fail the line, not stall
// this bot's speak queue forever. The abort signal also covers
// reading the response body. Exported for tests.
export const TTS_FETCH_TIMEOUT_MS = 15_000;
export async function fetchTts(url, opts = {}, {
  fetchImpl = fetch, timeoutMs = TTS_FETCH_TIMEOUT_MS
} = {}) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs : TTS_FETCH_TIMEOUT_MS;
  return fetchImpl(url, {
    ...opts,
    signal: opts.signal ?? AbortSignal.timeout(ms)
  });
}
const clampNum = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

// Speaking rate: default a touch slower than Piper's native
// pace (0.92x = length_scale ~1.09) — native rate read as
// rushed in VC. Per-bot rate is clamped to a human band no
// matter what a stored profile/dashboard slider says.
export const DEFAULT_SPEECH_RATE = 0.92;
export const SPEECH_RATE_RANGE = Object.freeze([0.7, 1.25]);
export const clampSpeechRate = (v) =>
  clampNum(v, SPEECH_RATE_RANGE[0], SPEECH_RATE_RANGE[1],
    DEFAULT_SPEECH_RATE);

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
    rate: clampSpeechRate(normalized.rate ?? raw.rate),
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
  let profile = null;
  try {
    profile = voiceProfileModule?.voiceProfileFor?.(rec) ?? null;
  } catch { /* fall through to record fields */ }
  profile ??= rec?.voiceProfile ?? rec?.voice ?? { pitch: rec?.pitch ?? 1 };
  const normalized = normalizeSpeechProfile(profile);
  // Dashboard Voice rate slider (rec.voiceRate) is an absolute
  // owner choice; a stored voice.rate override likewise. Seeded
  // rates get the slower default pace folded in (relative
  // personality preserved: hyper still fastest, chill slowest).
  if (Number.isFinite(Number(rec?.voiceRate)) && rec?.voiceRate != null) {
    normalized.rate = clampSpeechRate(rec.voiceRate);
  } else if (profile?.rate != null
    && rec?.voice?.rate == null && rec?.voiceProfile?.rate == null) {
    normalized.rate = clampSpeechRate(
      normalized.rate * DEFAULT_SPEECH_RATE);
  }
  return normalized;
}

// Text a TTS voice should actually say: no links, mentions, emoji,
// markdown or code. Empty/link-only input becomes '' (skip speech).
export function spokenTextSafe(text) {
  try {
    const spoken = voiceProfileModule?.spokenText?.(text, { maxChars: MAX_TTS_CHARS });
    if (typeof spoken === 'string') return stripSlurs(spoken).trim();
  } catch { /* local fallback below */ }
  return stripSlurs(String(text ?? ''))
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

// One player + queue per bot x guild: an AudioPlayer subscribed
// by two guilds' connections would broadcast speech to both.
// Test hooks (mocked player/synth); production never sets these.
let voiceTestHooks = {};
export function setVoiceTestHooks(hooks = {}) {
  voiceTestHooks = hooks ?? {};
}

export function getPlayer(clientId, guildId = null) {
  const key = voiceKey(clientId, guildId);
  if (players.has(key)) return players.get(key);
  if (!createAudioPlayer && !voiceTestHooks.createPlayer) return null;
  const p = voiceTestHooks.createPlayer
    ? voiceTestHooks.createPlayer()
    : createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
  players.set(key, p);
  queues.set(key, { player: p, items: [], running: false });
  return p;
}

export function destroyPlayer(clientId, guildId = null) {
  if (!clientId) return;
  const keys = guildId ? [voiceKey(clientId, guildId)]
    : [...players.keys()].filter((k) => keyBot(k) === String(clientId));
  for (const key of keys) {
    players.get(key)?.stop(true);
    players.delete(key); queues.delete(key);
  }
}

// Pitch/rate/energy shaping + mastering via ffmpeg.
// Pristine chain (v3.13.0): highpass rumble cut, gentle presence
// EQ, de-ess, compression, loudnorm to -16 LUFS (Discord voice
// level), limiter (LibriTTS peaks hit 0dBFS raw), 48kHz wav.
// Balanced: light compression + loudnorm. Fast: shaping only.
// Pitch deviation is clamped tighter in pristine so formants
// stay natural. Mastering failure falls back to raw audio.
export function masteringFilters(quality, { pitch = 1, rate = 1, energy = null } = {}) {
  // Normalize to 48kHz FIRST. Piper/eSpeak wav is 22050Hz mono
  // and Google/OpenAI mp3 is 24kHz; asetrate reinterprets the
  // sample stream at the given rate without resampling, so
  // `asetrate=48000*p` on 22050Hz input played every line
  // 48000/22050 = 2.18x too fast (measured: 4.00s Piper wav ->
  // 1.84s out) at 2.18x pitch, for every bot whose pitch
  // deviated from 1 — i.e. essentially all of them. After
  // aresample=48000 the asetrate pitch shift is exactly p and
  // atempo=rate/p nets duration factor 1/rate, as intended.
  const filters = ['aresample=48000'];
  const pitchClamp = quality === 'pristine' ? [0.92, 1.08] : [0.7, 1.4];
  const p = clampNum(pitch, pitchClamp[0], pitchClamp[1], 1);
  if (Math.abs(p - 1) > 0.005) {
    filters.push(`asetrate=48000*${p.toFixed(4)}`, 'aresample=48000');
  }
  const tempo = clampSpeechRate(rate) / p;
  if (Math.abs(tempo - 1) > 0.01) {
    filters.push(`atempo=${clampNum(tempo, 0.5, 2, 1).toFixed(4)}`);
  }
  if (quality === 'pristine') {
    filters.push(
      'highpass=f=70',
      'equalizer=f=180:width_type=o:width=1:g=-1.5',
      'equalizer=f=3200:width_type=o:width=1.2:g=1.5',
      'equalizer=f=8000:width_type=o:width=1:g=1',
      'deesser=i=0.4:m=0.5:f=0.5',
      'acompressor=threshold=-18dB:ratio=3:attack=8:release=180:makeup=2',
      'loudnorm=I=-16:TP=-1.5:LRA=11',
      'alimiter=limit=0.89',
      'aresample=48000');
  } else if (quality === 'balanced') {
    filters.push(
      'highpass=f=60',
      'acompressor=threshold=-18dB:ratio=2.5:attack=10:release=200:makeup=2',
      'loudnorm=I=-16:TP=-1.5:LRA=11',
      'alimiter=limit=0.89',
      'aresample=48000');
  } else if (energy !== null) {
    filters.push(`volume=${(0.65 + energy * 0.7).toFixed(3)}`);
  }
  return filters;
}
// Duration of a RIFF/WAVE buffer from its header (data chunk
// bytes / byteRate), or null for non-wav. Used to sanity-check
// mastered output against the synth input: a sample-rate
// mixup anywhere in the chain shows up as a wild duration
// ratio and the raw (correct-speed) audio wins instead.
export function parseWavDurationMs(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44
    || buf.subarray(0, 4).toString() !== 'RIFF'
    || buf.subarray(8, 12).toString() !== 'WAVE') return null;
  let byteRate = null;
  let dataBytes = null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.subarray(off, off + 4).toString();
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && size >= 16 && off + 8 + 16 <= buf.length) {
      byteRate = buf.readUInt32LE(off + 8 + 8);
    } else if (id === 'data') {
      // Streaming writers leave 0xFFFFFFFF; trust actual bytes.
      dataBytes = Math.min(size, buf.length - (off + 8));
      if (size === 0xffffffff) dataBytes = buf.length - (off + 8);
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!byteRate || !dataBytes) return null;
  return Math.round((dataBytes / byteRate) * 1000);
}

function shapeAudio(buf, { pitch = 1, rate = 1, energy = null } = {}) {
  const quality = speakQuality();
  const filters = masteringFilters(quality, { pitch, rate, energy });
  if (!filters.length || !ffmpegPath) return Promise.resolve(buf);
  const pristine = quality !== 'fast';
  return new Promise((resolve) => {
    const ff = spawnProc(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-filter:a', filters.join(','),
      ...(pristine
        ? ['-ar', '48000', '-ac', '1', '-f', 'wav', 'pipe:1']
        : ['-f', 'mp3', 'pipe:1'])
    ]);
    const out = [];
    ff.stdout.on('data', (d) => out.push(d));
    ff.on('error', () => resolve(buf));
    ff.on('close', (c) => {
      const shaped = Buffer.concat(out);
      if (c !== 0 || shaped.length <= 100) { resolve(buf); return; }
      // Speed guard: mastered duration must be ~input/rate.
      // Anything wild means a rate/format mismatch in the
      // chain; raw synth audio at correct speed beats
      // mastered chipmunk audio every time.
      const inMs = parseWavDurationMs(buf);
      const outMs = parseWavDurationMs(shaped);
      if (inMs && outMs) {
        const expected = inMs / clampSpeechRate(rate);
        const ratio = outMs / expected;
        if (ratio < 0.6 || ratio > 1.67) {
          log.warn('tts', `mastering duration guard: in ${inMs}ms `
            + `out ${outMs}ms expected ~${Math.round(expected)}ms `
            + '— using raw audio');
          resolve(buf);
          return;
        }
      }
      resolve(shaped);
    });
    ff.stdin.end(buf);
  });
}

// Google free TTS (fallback / google mode). Returns mp3 buffer.
async function synthGoogle(text, profile) {
  if (!googleTTS) throw new Error('google-tts-api not installed');
  // lang + slow flag approximate the profile; remaining
  // rate/pitch/energy shaping happens in ffmpeg.
  const urls = googleTTS.getAllAudioUrls(text.slice(0, 180), {
    lang: profile.lang, slow: profile.rate < 0.9, splitPunct: ',.'
  });
  const parts = [];
  for (const u of urls) {
    const r = await fetchTts(u.url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; jarvis-army)' }
    });
    if (!r.ok) throw new Error(`google tts ${r.status}`);
    const part = Buffer.from(await r.arrayBuffer());
    // An HTML consent/block page is not audio; feeding it to the
    // player is silent failure. MP3 frames start FF Fx or ID3.
    const isMp3 = part.length > 100 && (part.subarray(0, 3).toString() === 'ID3'
      || (part[0] === 0xff && (part[1] & 0xe0) === 0xe0));
    if (!isMp3) {
      throw new Error(`google tts returned non-audio (${part.length} bytes, `
        + `${r.headers?.get?.('content-type') ?? 'unknown type'})`);
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
}

// One chunk -> shaped audio + provenance. Paid keys (owner's
// deliberate choice) win; otherwise the OWN local engine
// (Piper/eSpeak, speak-engine.js) is primary in auto/own mode,
// Google is the auto-mode fallback. Returns
// { buf, engine, voice, speaker, cached }.
async function synth(rawText, profile, { botId = null } = {}) {
  const text = truncate(rawText, MAX_TTS_CHARS);
  let buf;
  let rateApplied = false;
  let meta = { engine: 'google', voice: profile.lang, speaker: null, cached: false };
  if (config.elevenLabs) {
    const r = await fetchTts('https://api.elevenlabs.io/v1/text-to-speech/onwK4e9ZLuTAKqWW03F9', {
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
    meta = { ...meta, engine: 'elevenlabs' };
  } else if (config.openai) {
    const r = await fetchTts('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.openai}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'tts-1', voice: 'onyx', input: text,
        speed: clampSpeechRate(profile.rate)
      })
    });
    if (!r.ok) throw new Error(`openai tts ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
    rateApplied = true;
    meta = { ...meta, engine: 'openai' };
  } else if (speakEngineMode() === 'google') {
    buf = await synthGoogle(text, profile);
  } else {
    try {
      const local = await synthesizeLocal(text, profile, { botId });
      buf = local.buf;
      rateApplied = local.rateApplied;
      meta = {
        engine: local.engine, voice: local.voice,
        speaker: local.speaker, cached: local.cached
      };
    } catch (e) {
      if (speakEngineMode() === 'own') throw e;
      log.warn('tts', `${e.message} — falling back to google`);
      buf = await synthGoogle(text, profile);
      meta = { ...meta, engine: 'google-fallback' };
    }
  }
  if (!buf?.length || buf.length < 100) {
    throw new Error(`tts returned ${buf?.length ?? 0} bytes`);
  }
  const shaped = await shapeAudio(buf, {
    pitch: profile.pitch,
    rate: rateApplied ? 1 : profile.rate,
    energy: profile.energy
  });
  return { buf: shaped, ...meta };
}

// speak(client, text, pitchOrProfile, {priority, channelId, guildId,
// leader}) — backward compatible with the old numeric pitch. Returns
// true if queued. Empty/link-only text and a full queue drop the
// line gracefully; speech failures never affect text chat.
export function speak(client, text, pitchOrProfile = 1, opts = {}) {
  try {
    if (!client?.user?.id) return false;
    // Resolve which guild's VC this line is for: explicit guild,
    // else the guild holding opts.channelId, else the sole slot.
    const slots = voiceSlotsOf(client);
    const slot = (opts.guildId
      && slots.find((x) => x.guildId === opts.guildId))
      || (opts.channelId
        && slots.find((x) => x.channelId === opts.channelId))
      || (!opts.guildId && !opts.channelId && slots.length === 1
        ? slots[0] : null);
    if (!slot) return false; // ambiguous multi-guild: never guess
    const key = voiceKey(client.user.id, slot.guildId);
    if (!queues.has(key)) getPlayer(client.user.id, slot.guildId);
    const q = queues.get(key);
    const spoken = spokenTextSafe(text);
    if (!q || !spoken) return false;
    if (q.items.length >= MAX_QUEUE) return false;
    // Backchannels ("mm", "yeah") only land in a gap: never over
    // another bot's line, never queued behind a real reply.
    if (opts.backchannel && (q.items.length || q.running
      || botSpeakingInChannel(opts.channelId ?? slot.channelId))) {
      return false;
    }
    // Legacy numeric-pitch callers (chat debate-in-VC, commands JTC
    // greeting, welcome-in-VC) still get the bot's individual voice:
    // resolve the profile from the speaking bot's record.
    const profile = (pitchOrProfile === null
      || typeof pitchOrProfile === 'number') && client.jarvis
      ? voiceProfileForBot(client.jarvis)
      : normalizeSpeechProfile(pitchOrProfile);
    const item = {
      // Kept so drain() can fresh-join once if the connection
      // turns out not-ready at playback time (speakTracked).
      client,
      text: truncate(spoken,
        Number.isFinite(opts.maxChars) ? opts.maxChars : MAX_TTS_CHARS),
      profile,
      priority: priorityValue(opts),
      channelId: opts.channelId ?? slot.channelId,
      guildId: slot.guildId,
      at: Date.now(),
      backchannel: Boolean(opts.backchannel),
      interrupted: false,
      onStage: typeof opts.onStage === 'function' ? opts.onStage : null
    };
    // Leader/owner lines jump this bot's own queue too.
    const insertAt = q.items.findIndex((i) => i.priority < item.priority);
    if (insertAt === -1) q.items.push(item);
    else q.items.splice(insertAt, 0, item);
    if (!q.running) drain(key);
    return true;
  } catch (e) {
    log.warn('tts queue', e.message);
    return false;
  }
}

// speak() + a promise that settles with the REAL outcome:
// { ok, stages: [{stage, at, detail}], error } where stage is
// queued -> tts-fetched -> connection-ready -> playing ->
// finished (or error). Dashboard speak test and !voicetest use
// this so "Speaking" is never claimed for silent failure.
export function speakTracked(client, text, pitchOrProfile = 1, opts = {}) {
  const stages = [];
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok, error = null) => {
      if (settled) return;
      settled = true;
      resolve({ ok, error, stages, ms: Date.now() - startedAt });
    };
    const queued = speak(client, text, pitchOrProfile, {
      ...opts,
      onStage: (stage, detail = null) => {
        stages.push({ stage, at: Date.now() - startedAt, detail });
        try { opts.onStage?.(stage, detail); } catch { /* hook */ }
        if (stage === 'finished') done(true);
        if (stage === 'interrupted') done(false, 'interrupted by a human');
        if (stage === 'error') done(false, detail);
      }
    });
    if (!queued) {
      stages.push({ stage: 'error', at: 0, detail: 'not queued (no voice slot, empty text, or queue full)' });
      done(false, stages[0].detail);
      return;
    }
    stages.unshift({ stage: 'queued', at: 0, detail: null });
    setTimeout(() => done(false, 'timed out waiting for playback'),
      opts.timeoutMs ?? 45_000).unref?.();
  });
}

// Who is audibly speaking right now, per bot x guild slot.
// Barge-in (a human talking over a bot) stops these players and
// drops their queued lines — call-AI turn-taking: the human
// always wins the floor.
const currentSpeech = new Map(); // key -> {channelId, guildId, botId, item, startedAt}
export const botSpeakingInChannel = (channelId) => Boolean(channelId)
  && [...currentSpeech.values()].some((x) =>
    String(x.channelId) === String(channelId) && !x.item.backchannel);
export const speakingNow = () => [...currentSpeech.values()].map((x) => ({
  botId: x.botId, channelId: x.channelId, guildId: x.guildId,
  startedAt: x.startedAt, backchannel: Boolean(x.item.backchannel)
}));

// Stop bot speech in a channel (human barge-in). Playing lines
// stop mid-sentence; queued lines for the channel are dropped.
// Returns how many bots were cut off.
export function interruptSpeech({ channelId, guildId = null } = {}) {
  if (!channelId) return 0;
  let stopped = 0;
  for (const [key, cur] of currentSpeech) {
    if (String(cur.channelId) !== String(channelId)) continue;
    if (guildId && cur.guildId && String(cur.guildId) !== String(guildId)) continue;
    cur.item.interrupted = true;
    try { players.get(key)?.stop(true); } catch { /* already idle */ }
    stopped++;
  }
  for (const [key, q] of queues) {
    const kept = [];
    for (const item of q.items) {
      if (String(item.channelId) === String(channelId)
        && (!guildId || !item.guildId
          || String(item.guildId) === String(guildId))) {
        item.interrupted = true;
        try { item.onStage?.('interrupted', 'dropped from queue'); } catch { /* hook */ }
      } else kept.push(item);
    }
    q.items = kept;
    void key;
  }
  if (stopped) {
    log.info('voice-barge-in', `human interrupted ${stopped} bot(s) in ${channelId}`);
    try {
      logEvent('voice-barge-in', {
        guildId: guildId ?? undefined,
        detail: `interrupted ${stopped} bot(s) in ${channelId}`
      });
    } catch { /* logging only */ }
  }
  return stopped;
}

async function drain(key) {
  const clientId = keyBot(key);
  const q = queues.get(key);
  if (!q || q.running) return;
  q.running = true;
  try {
    while (q.items.length) {
      const item = q.items.shift();
      let release = null;
      let finishSpeaking = null;
      const stage = (name, detail = null) => {
        try { item.onStage?.(name, detail); } catch { /* hook */ }
        log.info('voice-speak', `${clientId} ${name}${detail ? ` ${detail}` : ''}`);
        try {
          logEvent('voice-speak', {
            bot: clientId, guildId: item.guildId ?? undefined,
            detail: `${name}${detail ? ` ${detail}` : ''}`.slice(0, 200)
          });
        } catch { /* logging never blocks speech */ }
      };
      const synthChunk = async (chunk) => {
        const result = await (voiceTestHooks.synth ?? synth)(
          chunk, item.profile, { botId: clientId });
        // Test hooks may return a bare buffer.
        return Buffer.isBuffer(result)
          ? { buf: result, engine: 'test', voice: null, speaker: null, cached: false }
          : result;
      };
      try {
        if (item.interrupted) { stage('interrupted'); continue; }
        // Sentence-by-sentence streaming: synthesize chunk 1,
        // start playing it, synthesize chunk 2 DURING playback.
        // First words land in ~1s instead of after the whole
        // line renders — the low-latency call feel.
        const chunks = splitSentences(item.text);
        if (!chunks.length) throw new Error('nothing speakable');
        let nextSynth = synthChunk(chunks[0]);
        // Avoid unhandled rejection if playback setup fails first.
        nextSynth.catch(() => {});
        const first = await nextSynth;
        stage('tts-fetched',
          `${first.buf.length} bytes via ${first.engine}`
          + `${first.voice ? ` ${first.voice}` : ''}`
          + `${first.speaker != null ? ` speaker ${first.speaker}` : ''}`
          + `${first.cached ? ' (cached)' : ''}`
          + `${chunks.length > 1 ? ` · ${chunks.length} chunks` : ''}`);
        // One voice at a time per VC: synth first (parallel-safe),
        // then hold the channel lock only for playback + pause.
        // Backchannels skip the lock — they fill a human's pause.
        if (item.channelId && !item.backchannel) {
          release = await acquireSpeech({
            guildId: item.guildId, channelId: item.channelId,
            botId: clientId, priority: item.priority
          });
        }
        if (item.interrupted) { stage('interrupted'); continue; }
        // Echo guard: stamp the speaking interval so ears never
        // transcribe this bot (or any army bot) talking.
        // Backchannel intervals are exempt in echoDecision — a
        // human mid-story must not be dropped for our "mm".
        finishSpeaking = markBotSpeaking({
          botId: clientId, channelId: item.channelId,
          kind: item.backchannel ? 'backchannel' : 'speech'
        });
        noteBotSpoke(item.channelId);
        // Never play into a dead/unready connection: with
        // NoSubscriberBehavior.Play the player happily "plays"
        // to nobody and goes idle — the silent speak test.
        // Wait for Ready (DAVE handshake included), re-subscribe
        // this guild's player, and only then play.
        let conn = connections.get(key);
        if (VoiceConnectionStatus
          && conn?.state?.status !== VoiceConnectionStatus.Ready) {
          // Not ready at playback: wait briefly for a join
          // still in flight, then ONE fresh join (destroy +
          // rejoin, with join()'s own signalling retry)
          // before giving up — a stuck-signalling connection
          // never recovers by waiting on it.
          if (conn) {
            await entersState(conn, VoiceConnectionStatus.Ready, 10_000)
              .catch(() => {});
          }
          // Only retry a connection that exists but is stuck;
          // a gone connection means leave/kick — never fight it.
          if (conn
            && conn.state?.status !== VoiceConnectionStatus.Ready
            && item.client && item.channelId) {
            stage('connection-retry',
              `state ${conn?.state?.status ?? 'gone'} — fresh join`);
            conn = await join(item.client, item.channelId)
              .catch((e) => { throw new Error(
                `voice rejoin failed: ${e.message}`); });
          }
          if (conn?.state?.status !== VoiceConnectionStatus.Ready) {
            throw new Error('voice connection not ready (state '
              + `${conn?.state?.status ?? 'gone'}) after fresh-join `
              + 'retry — DAVE handshake or permissions?');
          }
        }
        if (!conn) throw new Error('voice connection gone before playback');
        stage('connection-ready', conn.state?.status ?? 'ready');
        conn.subscribe(q.player);
        currentSpeech.set(key, {
          channelId: item.channelId, guildId: item.guildId,
          botId: clientId, item, startedAt: Date.now()
        });
        let current = first;
        for (let i = 0; i < chunks.length; i++) {
          if (item.interrupted) break;
          // Prefetch the next chunk while this one plays.
          nextSynth = i + 1 < chunks.length
            ? synthChunk(chunks[i + 1]) : null;
          nextSynth?.catch(() => {});
          const buf = current.buf;
          await new Promise((res, rej) => {
            let played = false;
            const cleanup = () => {
              q.player.off('idle', onIdle);
              q.player.off('error', onError);
              q.player.off('stateChange', onState);
            };
            const onIdle = () => {
              cleanup();
              if (played || item.interrupted) res();
              else rej(new Error('player went idle without playing (no subscriber / undecodable audio)'));
            };
            const onError = (e) => { cleanup(); rej(e); };
            const onState = (oldState, newState) => {
              if (newState.status === (AudioPlayerStatus?.Playing ?? 'playing')) {
                played = true;
                if (i === 0) stage('playing');
              }
            };
            q.player.once('idle', onIdle);
            q.player.once('error', onError);
            q.player.on('stateChange', onState);
            const resource = voiceTestHooks.createResource
              ? voiceTestHooks.createResource(buf)
              : createAudioResource(Readable.from(buf),
                { inputType: StreamType.Arbitrary });
            resource.playStream?.once?.('error', onError);
            q.player.play(resource);
          });
          if (item.interrupted) break;
          if (nextSynth) {
            current = await nextSynth;
            // Natural breath between sentences, scaled by the
            // bot's pause profile but never a dead gap. Longer
            // than before: rushed sentence joins read as one
            // sped-up run-on even at correct sample rate.
            const gap = Math.min(500,
              Math.max(140, (item.profile.pauseMs ?? 180) * 0.75));
            await new Promise((r) => setTimeout(r, gap));
          }
        }
        currentSpeech.delete(key);
        if (item.interrupted) {
          stage('interrupted', 'human took the floor');
          continue;
        }
        stage('finished');
        if (item.profile.pauseMs > 0 && !item.backchannel) {
          await new Promise((r) => setTimeout(r, item.profile.pauseMs));
        }
      } catch (e) {
        currentSpeech.delete(key);
        if (item.interrupted) stage('interrupted', 'human took the floor');
        else {
          stage('error', e.message);
          log.warn('tts', e.message); // skip speech, never crash
        }
      } finally {
        try { finishSpeaking?.(); } catch { /* best-effort */ }
        try { release?.(); } catch { /* lock release is best-effort */ }
      }
    }
  } finally {
    q.running = false;
  }
}

// --- voice connection readiness -----------------------------------
// A connection stuck in `signalling` means the gateway never
// delivered VOICE_SERVER_UPDATE (or the DAVE handshake never
// started): missing Connect permission, a stale voice session,
// or an adapter bound to the wrong client all present exactly
// like this, and waiting longer on the SAME connection never
// fixes it. Policy: give Ready a long window (30s — DAVE +
// slow gateways), but if it is still signalling after 8s,
// destroy and rejoin fresh ONCE. `connecting` is progress and
// gets the full window.
export const VOICE_READY_TIMEOUT_MS = 30_000;
export const VOICE_SIGNALLING_STUCK_MS = 8_000;

// Pure: which of ViewChannel/Connect/Speak a permission set
// lacks. Accepts discord.js PermissionsBitField (.has(name)),
// a Set, or an array of names. Null/unknown -> [] (never block
// a join on a cache miss; Discord decides).
export function missingVoicePermissions(perms) {
  if (!perms) return [];
  const has = typeof perms.has === 'function'
    ? (name) => { try { return perms.has(name); } catch { return true; } }
    : Array.isArray(perms)
      ? (name) => perms.includes(name)
      : null;
  if (!has) return [];
  return ['ViewChannel', 'Connect', 'Speak'].filter((n) => !has(n));
}

// Wait for Ready with one destroy+fresh-rejoin if stuck in
// signalling. Injectable entersState/statuses for tests.
// Returns { conn, ready, retried, state } — never throws for a
// merely-unready connection; rejoin() may throw (propagated).
export async function waitReadyOrRetry(conn, {
  rejoin,
  entersStateImpl = entersState,
  readyStatus = VoiceConnectionStatus?.Ready ?? 'ready',
  signallingStatus = VoiceConnectionStatus?.Signalling ?? 'signalling',
  readyMs = VOICE_READY_TIMEOUT_MS,
  signallingMs = VOICE_SIGNALLING_STUCK_MS,
  pollMs = 200,
  onRetry = null
} = {}) {
  let current = conn;
  let retried = false;
  for (;;) {
    if (current?.state?.status === readyStatus) {
      return { conn: current, ready: true, retried, state: readyStatus };
    }
    const startedAt = Date.now();
    const outcome = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        resolve(v);
      };
      const timer = setInterval(() => {
        const status = current?.state?.status;
        if (status === readyStatus) { done('ready'); return; }
        if (status === 'destroyed') { done('destroyed'); return; }
        if (!retried && status === signallingStatus
          && Date.now() - startedAt >= signallingMs) {
          done('stuck-signalling');
        }
      }, pollMs);
      timer.unref?.();
      if (entersStateImpl) {
        entersStateImpl(current, readyStatus, readyMs)
          .then(() => done('ready'))
          .catch(() => done(
            current?.state?.status === readyStatus
              ? 'ready' : 'timeout'));
      } else {
        setTimeout(() => done('timeout'), readyMs).unref?.();
      }
    });
    if (outcome === 'ready'
      || current?.state?.status === readyStatus) {
      return { conn: current, ready: true, retried, state: readyStatus };
    }
    if (outcome === 'stuck-signalling' && !retried
      && typeof rejoin === 'function') {
      retried = true;
      try { onRetry?.(current); } catch { /* logging only */ }
      try { current.destroy(); } catch { /* already gone */ }
      current = await rejoin();
      continue;
    }
    return {
      conn: current, ready: false, retried,
      state: current?.state?.status ?? 'unknown'
    };
  }
}

export async function join(client, channelId, { summonedByOwner = false } = {}) {
  if (!joinVoiceChannel) throw new Error('@discordjs/voice not installed');
  // The channel may live in any guild this bot is in — not
  // necessarily the first one in its cache.
  const guild = [...client.guilds.cache.values()]
    .find((g) => g.channels.cache.has(channelId));
  if (!guild) {
    throw new Error('bot is not in that channel\'s server (or the channel is not cached)');
  }
  // The adapter MUST come from this bot's own client: a guild
  // object borrowed from another bot's cache sends the voice
  // state update as THAT bot, the server update lands on the
  // other gateway, and this connection sits in signalling
  // forever. The cache search above guarantees it; assert so a
  // future refactor fails loudly instead of hanging.
  if (guild.client && guild.client !== client) {
    throw new Error('voice adapter guild belongs to a different bot client');
  }
  // Permission pre-check: without Connect, Discord never sends
  // the voice server update and the connection hangs in
  // signalling with no error. Fail fast and say which perm.
  const channel = guild.channels.cache.get(channelId);
  const me = guild.members?.me
    ?? guild.members?.cache?.get?.(client.user.id) ?? null;
  let perms = null;
  try { perms = channel?.permissionsFor?.(me) ?? null; } catch { perms = null; }
  const missing = missingVoicePermissions(perms);
  if (missing.length) {
    const detail = `missing ${missing.join('/')} permission in `
      + `#${channel?.name ?? channelId} — grant it or pick another channel`;
    log.warn('voice', `${client.user.id} cannot join ${channelId}: ${detail}`);
    try {
      logEvent('voice-error', {
        bot: client.jarvis?.label ?? client.user.id,
        guildId: guild.id, detail: `join blocked: ${detail}`.slice(0, 200)
      });
    } catch { /* logging only */ }
    throw new Error(detail);
  }

  // Only THIS guild's slot is replaced. A connection in another
  // server is never touched by joining here.
  const key = voiceKey(client.user.id, guild.id);
  const existing = connections.get(key);
  if (existing
    && currentVoiceChannel(client, guild.id) === channelId
    && existing.state?.status === VoiceConnectionStatus?.Ready) {
    if (summonedByOwner) {
      noteSummoned(client, { guildId: guild.id, channelId, byOwner: true });
    }
    return existing;
  }
  if (existing) {
    // Same channel but NOT ready (stuck signalling/connecting)
    // or a different channel: never hand back a half-open
    // connection — destroy and join fresh below.
    if (currentVoiceChannel(client, guild.id) === channelId) {
      log.warn('voice', `${client.user.id} existing connection to `
        + `${channelId} not ready (state ${existing.state?.status ?? 'unknown'})`
        + ' — destroying for a fresh join');
    }
    unlisten(client, guild.id);
    try { existing.destroy(); } catch { /* already gone */ }
    connections.delete(key);
    trackedVoice.delete(key);
  }

  if (!daveCapable()) {
    log.warn('voice', `@discordjs/voice ${voiceLibVersion} has no DAVE `
      + 'support — Discord rejects/silences pre-DAVE voice since '
      + '2026-03-01. Update to ^0.19.2 on Node >= 22.12.');
  }
  // Fresh joins always land unmuted (a remembered dashboard
  // mute must not make a summoned bot silently unable to
  // speak); deafened state is kept so ears-off stays off.
  voiceStates.set(key, {
    muted: false,
    deafened: voiceStates.get(key)?.deafened ?? false
  });
  const createConn = () => {
    const conn = joinVoiceChannel({
      channelId, guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfMute: false,
      selfDeaf: voiceStates.get(key)?.deafened ?? false,
      // DAVE E2EE is mandatory; never opt out (max_dave_protocol_
      // version 0 makes the gateway refuse the handshake).
      daveEncryption: true,
      debug: true,
      group: key
    });
    // A VoiceConnection with no 'error' listener crashes the
    // process on gateway/DAVE errors; state changes + close
    // codes are the diagnostic trail for "joined but silent".
    conn.on('error', (e) => {
      log.warn('voice-connection', `${client.user.id} ${e.message}`);
      try {
        logEvent('voice-error', {
          bot: client.jarvis?.label ?? client.user.id,
          guildId: guild.id, detail: String(e.message).slice(0, 200)
        });
      } catch { /* logging only */ }
    });
    conn.on('debug', (msg) => {
      log.info('voice-debug',
        `${client.user.id} ${String(msg).slice(0, 200)}`);
    });
    conn.on('stateChange', (oldState, newState) => {
      log.info('voice-state',
        `${client.user.id} ${oldState.status} -> ${newState.status}`
        + (newState.reason !== undefined
          ? ` (reason ${newState.reason})` : '')
        + (newState.closeCode !== undefined
          ? ` (close ${newState.closeCode})` : ''));
      if (newState.closeCode !== undefined) {
        try {
          logEvent('voice-error', {
            bot: client.jarvis?.label ?? client.user.id,
            guildId: guild.id,
            detail: `voice ${oldState.status} -> ${newState.status} `
              + `close ${newState.closeCode}`
              + (newState.reason !== undefined
                ? ` reason ${newState.reason}` : '')
          });
        } catch { /* logging only */ }
      }
    });
    conn.on(VoiceConnectionStatus.Disconnected, async (oldState, newState) => {
      log.warn('voice', `${client.user.id} disconnected from ${channelId}`
        + (newState?.closeCode !== undefined
          ? ` (close ${newState.closeCode})` : '')
        + (newState?.reason !== undefined
          ? ` (reason ${newState.reason})` : ''));
      try {
        await Promise.race([
          entersState(conn, VoiceConnectionStatus.Signalling, 5000),
          entersState(conn, VoiceConnectionStatus.Connecting, 5000)
        ]);
      } catch {
        // Only tear down if this connection is still the live one —
        // a move/rejoin may have replaced it while we waited.
        if (connections.get(key) !== conn) return;
        // External disconnect (temp lock/limit kick, mod, network):
        // logged with reason; owner-summoned rejoin is decided by
        // the VoiceStateUpdate handler in commands.js. Scoped to
        // this guild — other servers' VCs stay connected.
        leave(client, 'connection-disconnected', guild.id);
      }
    });
    conn.subscribe(getPlayer(client.user.id, guild.id));
    connections.set(key, conn);
    trackedVoice.set(key, {
      guildId: guild.id, channelId, joinedAt: Date.now()
    });
    return conn;
  };
  if (summonedByOwner) {
    noteSummoned(client, { guildId: guild.id, channelId, byOwner: true });
  }
  // Joining the channel list is not being able to speak: wait
  // for the voice gateway + DAVE handshake (Ready) so callers
  // (speak test, !voicetest, greetings) never play into a
  // half-open connection. Stuck in signalling >8s = destroy +
  // fresh rejoin once (see waitReadyOrRetry). Still not ready
  // after that: keep the connection (it may still come up)
  // but tell the caller plainly via logs/events.
  const { conn, ready, retried, state } = await waitReadyOrRetry(
    createConn(), {
      rejoin: async () => createConn(),
      onRetry: () => log.warn('voice',
        `${client.user.id} stuck in signalling joining ${channelId} `
        + `for ${VOICE_SIGNALLING_STUCK_MS / 1000}s — destroying and `
        + 'rejoining fresh once')
    });
  if (ready) {
    log.info('voice', `${client.user.id} ready in ${channelId} (DAVE ${daveCapable() ? 'on' : 'MISSING'}${retried ? ', after signalling retry' : ''})`);
    // Warm backchannel/filler synthesis for this bot's voice so
    // "mm"/"yeah" land instantly mid-conversation. Local engine
    // only; fire-and-forget, never blocks the join.
    if (speakEngineMode() !== 'google' && !config.elevenLabs && !config.openai) {
      prewarmSpeech(voiceProfileForBot(client.jarvis),
        { botId: client.user.id }).catch(() => {});
    }
  } else {
    log.warn('voice', `${client.user.id} join to ${channelId} not ready `
      + `(state ${state}${retried ? ', signalling retry already used' : ''}) — `
      + 'check Connect/Speak permissions and DAVE lib version');
    try {
      logEvent('voice-error', {
        bot: client.jarvis?.label ?? client.user.id, guildId: guild.id,
        detail: `join not ready (state ${state})`
      });
    } catch { /* logging only */ }
  }
  return conn;
}

// The voice channel this bot is connected to IN A GUILD, or
// null. Tracked state wins: it follows external moves (a mod
// dragging the bot), which joinConfig never hears about. Without
// a guildId it answers for the sole/first slot (legacy callers);
// multi-guild callers must pass guildId or use voiceSlotsOf.
export const currentVoiceChannel = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) {
    const key = voiceKey(client.user.id, guildId);
    return trackedVoice.get(key)?.channelId
      ?? connections.get(key)?.joinConfig.channelId ?? null;
  }
  return voiceSlotsOf(client)[0]?.channelId ?? null;
};
export const currentVoiceGuild = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) {
    return hasVoiceConnection(client, guildId) ? guildId : null;
  }
  return voiceSlotsOf(client)[0]?.guildId ?? null;
};

// Pure decision for a bot VoiceStateUpdate. Staying is the
// default: a move is not a leave. Only an explicit disconnect
// (newChannelId null), an unapproved server, or a BLACKLISTED
// destination ends the stay instantly. A merely not-allowlisted
// destination — the normal case for someone else's join-to-create
// temp (Bleed voicemaster "1umk's channel" is never on our voice
// allowlist and never in jtcTemps) — does NOT evict a bot while a
// human is in the channel, inside the join grace, or in an
// adopted external temp. Allowlist-miss eviction only applies to
// an empty channel past grace.
//
// External J2C lobby (Bleed "join to create"): the lobby is
// empty of humans BY DESIGN — the external system moves joiners
// into a temp seconds later. Landing in a lobby therefore
// starts a bounded wait (JTC_LOBBY_WAIT_MS) instead of an
// empty/allowlist eviction, and being moved OUT of a lobby is
// that system delivering the bot to its temp: follow the move
// and stay, even if the temp is not allowlisted, no human has
// landed in it yet (cache lag), and the join grace from the
// lobby arrival already expired. Arrival is judged on the move
// itself, never on joinedAt — that timestamp belongs to the
// PREVIOUS channel, and using it here is what bounced bots out
// of the lobby in the same minute they joined it.
export function voiceMoveDecision({
  trackedGuildId = null, trackedChannelId = null,
  guildId = null, oldChannelId = null, newChannelId = null,
  approved = true, allowed = true, blacklisted = false,
  humans = 0, joinedAt = null, now = Date.now(),
  graceMs = VC_JOIN_GRACE_MS, adopted = false,
  isLobby = false, fromLobby = false, lobbyAdoptedAt = null,
  lobbyWaitMs = JTC_LOBBY_WAIT_MS
} = {}) {
  if (!newChannelId) {
    return trackedChannelId || oldChannelId
      ? { action: 'disconnected', reason: 'removed-from-voice' }
      : { action: 'none', reason: 'not-in-voice' };
  }
  if (!approved) return { action: 'leave', reason: 'unapproved-server' };
  if (blacklisted) return { action: 'leave', reason: 'blacklisted' };
  const arrived = oldChannelId !== newChannelId
    || (trackedChannelId !== null && trackedChannelId !== newChannelId);
  if (fromLobby && arrived) {
    return { action: 'stay', reason: 'j2c-lobby-move' };
  }
  if (!allowed) {
    if (adopted) return { action: 'stay', reason: 'external-temp-adopted' };
    if (humans > 0) return { action: 'stay', reason: 'human-present' };
    if (isLobby && (arrived || lobbyWaitState({
      isLobby, joinedAt, lobbyAdoptedAt, now, waitMs: lobbyWaitMs
    }).waiting)) {
      return { action: 'stay', reason: 'j2c-lobby-wait' };
    }
    if (joinedAt !== null && now - joinedAt < graceMs) {
      return { action: 'stay', reason: 'join-grace' };
    }
    return { action: 'leave', reason: 'channel-not-allowed' };
  }
  if (trackedChannelId === newChannelId
    && (!guildId || !trackedGuildId || trackedGuildId === guildId)) {
    return { action: 'none', reason: 'already-tracked' };
  }
  return {
    action: 'stay',
    reason: oldChannelId && oldChannelId !== newChannelId
      ? 'moved' : 'joined'
  };
}

// A bot was moved (or disconnected) by someone else. Update
// tracked state + joinConfig + ears so TTS, ears, dashboard
// occupants and empty-channel rules all see the NEW channel —
// no leave/rejoin loop. conn.rejoin points the audio connection
// at the new channel when the library still thinks it is in the
// old one. Returns the decision.
export function noteExternalVoiceMove(client, {
  guildId = null, oldChannelId = null, newChannelId = null,
  approved = true, allowed = true, blacklisted = false,
  humans = 0, adopted = false, now = Date.now(),
  isLobby = false, fromLobby = false, lobbyAdoptedAt = null
} = {}) {
  const id = client?.user?.id;
  if (!id) return { action: 'none', reason: 'no-client' };
  // Scoped to the guild the event came from; other guilds' slots
  // are never read or touched here.
  const conn = connectionFor(client, guildId);
  const decision = voiceMoveDecision({
    trackedGuildId: guildId,
    trackedChannelId: currentVoiceChannel(client, guildId),
    guildId, oldChannelId, newChannelId, approved, allowed,
    blacklisted, humans, adopted, now, isLobby, fromLobby,
    lobbyAdoptedAt,
    joinedAt: voiceJoinedAt(client, guildId)
  });
  if (!conn) return { ...decision, action: 'none', reason: 'no-connection' };
  if (decision.action === 'disconnected' || decision.action === 'leave') {
    leave(client, decision.reason, guildId);
    return decision;
  }
  if (decision.action !== 'stay') return decision;
  const fromChannelId = currentVoiceChannel(client, guildId);
  trackedVoice.set(voiceKey(id, guildId), {
    guildId,
    channelId: newChannelId,
    // Arrival in a new channel restarts the join grace; a stay
    // decision for the channel we already sit in keeps it.
    joinedAt: fromChannelId === newChannelId
      ? voiceJoinedAt(client, guildId) ?? now : now
  });
  try {
    if (conn.joinConfig) {
      conn.joinConfig.channelId = newChannelId;
      if (guildId) conn.joinConfig.guildId = guildId;
    }
  } catch { /* joinConfig frozen: tracked state still wins */ }
  const ears = listening.get(voiceKey(id, guildId));
  if (ears) {
    ears.channelId = newChannelId;
    if (guildId) ears.guildId = guildId;
  }
  if (fromChannelId === newChannelId) {
    // Already sitting there (own join event / adopted external
    // temp): staying means doing nothing, not a rejoin flicker.
    return { ...decision, fromChannelId, channelId: newChannelId };
  }
  try {
    conn.rejoin?.({
      channelId: newChannelId,
      selfMute: voiceStates.get(voiceKey(id, guildId))?.muted ?? false,
      selfDeaf: voiceStates.get(voiceKey(id, guildId))?.deafened ?? false
    });
  } catch (e) { log.warn('voice move rejoin', e.message); }
  log.info('voice', `${id} moved ${fromChannelId ?? '?'} -> ${newChannelId}, staying`);
  return { ...decision, fromChannelId, channelId: newChannelId };
}

// Where a bot's ears are attached in a guild (follows moves).
export const listeningChannelOf = (client, guildId = null) => {
  if (!client?.user?.id) return null;
  if (guildId) {
    return listening.get(voiceKey(client.user.id, guildId))?.channelId ?? null;
  }
  for (const [key, entry] of listening) {
    if (keyBot(key) === String(client.user.id)) return entry.channelId ?? null;
  }
  return null;
};

export const voiceStateOf = (client, guildId = null) => {
  const key = client?.user?.id
    ? voiceKey(client.user.id, guildId ?? voiceSlotsOf(client)[0]?.guildId)
    : null;
  return {
    muted: (key && voiceStates.get(key)?.muted) ?? false,
    deafened: (key && voiceStates.get(key)?.deafened) ?? false
  };
};

// Dashboard mute/deafen toggles: self-mute/self-deafen via the
// live connection's rejoin (no server-mute permission games).
// State is remembered so a move/rejoin keeps it; leave() resets.
export function setVoiceState(client, { muted, deafened } = {}, guildId = null) {
  if (!client?.user?.id) return null;
  const gid = guildId ?? voiceSlotsOf(client)[0]?.guildId ?? null;
  const conn = connectionFor(client, gid);
  if (!conn) return null;
  const next = {
    muted: muted === undefined
      ? voiceStateOf(client, gid).muted : Boolean(muted),
    deafened: deafened === undefined
      ? voiceStateOf(client, gid).deafened : Boolean(deafened)
  };
  voiceStates.set(voiceKey(client.user.id, gid), next);
  try {
    conn.rejoin({ selfMute: next.muted, selfDeaf: next.deafened });
  } catch (e) { log.warn('voice state', e.message); }
  return next;
}

// Every VC leave carries a reason into events/logs (!logs +
// dashboard Logs): explicit, owner-leave, dashboard-leave, sleep,
// quiet, blacklisted, channel-not-allowed, unapproved-server,
// jtc-temp-empty, empty-vc, autojoin-over-max, group-vc-empty,
// removed-from-voice / connection-disconnected (external kick —
// Bleed lock/limit, mod disconnect, network), kill, asked-to-leave.
export function leave(client, reason = 'explicit', guildId = null) {
  if (!client?.user?.id) return;
  const guildIds = guildId ? [guildId]
    : voiceSlotsOf(client).map((slot) => slot.guildId);
  for (const gid of guildIds) {
    const key = voiceKey(client.user.id, gid);
    const wasConnected = connections.has(key) || trackedVoice.has(key);
    if (!wasConnected) continue;
    const channelId = currentVoiceChannel(client, gid);
    const q = queues.get(key);
    if (q) q.items.length = 0; // no ghost speech after leaving
    unlisten(client, gid);
    connections.get(key)?.destroy();
    connections.delete(key);
    trackedVoice.delete(key);
    voiceStates.delete(key);
    lastVcLeaves.set(key, {
      reason, channelId, guildId: gid, at: Date.now()
    });
    log.info('vc-leave',
      `${client.user.id} left ${channelId ?? '?'} in ${gid ?? '?'}: ${reason}`);
    try {
      logEvent('vc-leave', {
        bot: client.jarvis?.label ?? client.user.id,
        guildId: gid ?? undefined,
        detail: `${reason} <#${channelId ?? '?'}>`
      });
    } catch { /* logging never blocks a leave */ }
  }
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

// --- VC ears: Groq Whisper STT + guards + routing ---------------------
//
// Bots in VC hear humans, transcribe once per utterance (even when
// several army bots have ears on in the same channel), route by
// name-call ("zo you there" -> zo answers in zo's own TTS voice),
// and reply short out loud. Everything decision-shaped is pure and
// exported for tests; only the opus subscribe/decode + fetch are
// I/O. Ears are free-tier only: AI_MODE=free + GROQ_API_KEY (Groq
// Whisper), same gate core.js applies to config.stt. No key / mode
// off = speak-only, bots still talk, doctor says why.

export const EARS_DEFAULTS = Object.freeze({
  minUtteranceMs: 350,
  maxUtteranceMs: 30_000,
  minVoicedMs: 200,
  silenceMs: 600, // opus receiver end-after-silence (turn-taking: snappier endpoint)
  echoLeadMs: 300,
  echoTailMs: 1_000,
  replyMaxChars: 180,
  replyMaxWords: 30,
  sttTimeoutMs: 15_000,
  sttCooldownMs: 60_000 // after a 429, ears pause instead of hammering
});

// Resolve STT config from env and/or core config. The returned
// object carries the key for transcribe(); describeEars/earsStatus
// never expose it.
export function resolveSttConfig(env = process.env, cfg = config) {
  if (cfg?.stt?.baseUrl && cfg?.stt?.key) {
    return {
      enabled: true,
      provider: String(cfg.stt.baseUrl).includes('groq') ? 'groq' : 'custom',
      baseUrl: String(cfg.stt.baseUrl).replace(/\/+$/, ''),
      model: cfg.stt.model || 'whisper-large-v3-turbo',
      key: cfg.stt.key, reason: 'configured'
    };
  }
  const aiMode = resolveAiConfig(env ?? {}).mode;
  if (aiMode !== 'free') {
    return { enabled: false, provider: null, baseUrl: null, model: null,
      key: null, reason: 'ai-mode-off' };
  }
  const key = env?.STT_API_KEY || env?.GROQ_API_KEY || env?.LLM_API_KEY || null;
  const baseUrl = String(env?.STT_BASE_URL
    || (env?.GROQ_API_KEY ? 'https://api.groq.com/openai/v1' : env?.LLM_BASE_URL || ''))
    .trim().replace(/\/+$/, '');
  if (!key || !baseUrl) {
    return { enabled: false, provider: null, baseUrl: null, model: null,
      key: null, reason: 'no-key' };
  }
  return {
    enabled: true,
    provider: baseUrl.includes('groq') ? 'groq' : 'custom',
    baseUrl,
    model: env?.STT_MODEL || 'whisper-large-v3-turbo',
    key, reason: 'configured'
  };
}

// One line for !doctor. Never includes the key.
export function describeEars({ env = process.env, cfg = config,
  attached = null, set = null } = {}) {
  const stt = resolveSttConfig(env, cfg);
  const counts = attached !== null || set !== null
    ? ` (${set ?? 0} set, ${attached ?? 0} attached)` : '';
  if (!stt.enabled) {
    const why = stt.reason === 'ai-mode-off'
      ? 'AI_MODE=off' : 'no GROQ_API_KEY';
    return `ears off — speak-only (${why}; add GROQ_API_KEY for free `
      + `Groq Whisper STT — auto-enables)${counts}`;
  }
  const label = stt.provider === 'groq'
    ? `groq whisper ${stt.model} (free tier)` : `stt ${stt.model}`;
  return `ears on — ${label}, free ai${counts}`;
}

let sttCooldownUntil = 0;
export const earsStatus = ({ env = process.env, cfg = config } = {}) => {
  const stt = resolveSttConfig(env, cfg);
  return {
    enabled: stt.enabled, provider: stt.provider, model: stt.model,
    reason: stt.reason, cooldownUntil: sttCooldownUntil,
    attached: listening.size
  };
};

// Transcribe 48kHz stereo s16le PCM via an OpenAI-compatible
// /audio/transcriptions endpoint (Groq Whisper by default).
// fetch/stt injectable for tests — no real API in unit tests.
// Returns '' when ears are off/cooling down; throws on HTTP error
// (429 also arms the cooldown so listen() stops calling).
export async function transcribe(pcm, {
  fetchImpl = fetch, stt = null, env = process.env, cfg = config,
  timeoutMs = EARS_DEFAULTS.sttTimeoutMs, language = null,
  now = Date.now()
} = {}) {
  const resolved = stt ?? resolveSttConfig(env, cfg);
  if (!resolved?.enabled || !resolved.key) return '';
  if (now < sttCooldownUntil) return '';
  const form = new FormData();
  form.append('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'u.wav');
  form.append('model', resolved.model);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  if (language) form.append('language', language);
  const r = await fetchImpl(`${resolved.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${resolved.key}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) {
    if (r.status === 429) sttCooldownUntil = now + EARS_DEFAULTS.sttCooldownMs;
    throw Object.assign(new Error(`stt ${r.status}`), { status: r.status });
  }
  const data = await r.json().catch(() => null);
  return cleanTranscript(data?.text ?? '');
}

// Whisper hallucinates stock phrases on silence/noise. Drop those
// plus bracketed non-speech; keep real short speech ("zo", "hi").
const HALLUCINATIONS = new Set([
  'thanks for watching', 'thank you for watching',
  'please subscribe', 'subscribe to my channel',
  'subtitles by the amara.org community',
  'transcription by castingwords', 'www.mooji.org',
  'you', 'thanks for watching!'
]);
export function cleanTranscript(raw) {
  let text = String(raw ?? '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const key = text.toLowerCase().replace(/[.!?]+$/, '').trim();
  if (HALLUCINATIONS.has(key) || HALLUCINATIONS.has(text.toLowerCase())) return '';
  if (!/[a-z0-9]/i.test(text)) return '';
  if (/^(.)\1{7,}$/.test(text.replace(/\s/g, ''))) return ''; // char spam
  return text.slice(0, 500);
}

// VAD-ish gate over decoded PCM: duration + RMS + voiced frames.
// Runs BEFORE any STT call so silence/coughs never burn free quota.
export function analyzePcm(pcm, {
  sampleRate = 48000, channels = 2,
  minMs = EARS_DEFAULTS.minUtteranceMs,
  maxMs = EARS_DEFAULTS.maxUtteranceMs,
  minVoicedMs = EARS_DEFAULTS.minVoicedMs
} = {}) {
  const bytesPerFrame = 2 * channels;
  const frames = Math.floor((pcm?.length ?? 0) / bytesPerFrame);
  const durationMs = Math.round((frames / sampleRate) * 1000);
  const base = { durationMs, rms: 0, peak: 0, voicedMs: 0, ok: false };
  if (!frames) return { ...base, reason: 'empty' };
  if (durationMs < minMs) return { ...base, reason: 'too-short' };
  if (durationMs > maxMs) return { ...base, reason: 'too-long' };
  const frameSamples = Math.floor(sampleRate * 0.02); // 20ms frames
  let sumSquares = 0;
  let peak = 0;
  let voicedFrames = 0;
  let totalFrames = 0;
  for (let start = 0; start < frames; start += frameSamples) {
    const end = Math.min(frames, start + frameSamples);
    let frameSquares = 0;
    for (let i = start; i < end; i++) {
      // Mono mix of the interleaved channels.
      let sample = 0;
      for (let ch = 0; ch < channels; ch++) {
        sample += pcm.readInt16LE((i * channels + ch) * 2) / 32768;
      }
      sample /= channels;
      frameSquares += sample * sample;
      if (Math.abs(sample) > peak) peak = Math.abs(sample);
    }
    const frameRms = Math.sqrt(frameSquares / (end - start));
    sumSquares += frameSquares;
    totalFrames++;
    if (frameRms > 0.012) voicedFrames++;
  }
  const rms = Math.sqrt(sumSquares / frames);
  const voicedMs = Math.round((voicedFrames / Math.max(1, totalFrames)) * durationMs);
  const stats = { durationMs, rms, peak, voicedMs };
  if (peak < 0.03 || rms < 0.006) return { ...stats, ok: false, reason: 'too-quiet' };
  if (voicedMs < minVoicedMs) return { ...stats, ok: false, reason: 'silence' };
  return { ...stats, ok: true, reason: 'speech' };
}

// --- echo guards ------------------------------------------------------
// Army bots must never transcribe themselves or each other: bot
// speakers are dropped by id, and any human utterance overlapping
// an army speaking interval in the same channel is treated as
// echo (mic bleed of the TTS) and dropped.

const speakingIntervals = []; // { botId, channelId, startedAt, endedAt, kind }
const backchannelAt = new Map(); // channelId -> last backchannel at
const armyBotIds = new Set(); // extra ids (mother, offline bots)

export function registerArmyBotIds(ids = []) {
  for (const id of ids ?? []) if (id) armyBotIds.add(String(id));
  return armyBotIds.size;
}

export const isArmyBotId = (userId) => Boolean(userId) && (
  armyBotIds.has(String(userId))
  || [...connections.keys()].some((k) => keyBot(k) === String(userId))
  || [...listening.keys()].some((k) => keyBot(k) === String(userId)));

// Stamp a speaking interval; returns finish() to close it. Called
// by drain() around actual TTS playback.
const channelLastBotSpeech = new Map(); // channelId -> at
export function noteBotSpoke(channelId, at = Date.now()) {
  if (channelId) channelLastBotSpeech.set(String(channelId), at);
}
export const lastBotSpeechAt = (channelId) =>
  channelLastBotSpeech.get(String(channelId)) ?? null;

export function markBotSpeaking({ botId, channelId, at = Date.now(), kind = 'speech' } = {}) {
  const interval = {
    botId: botId ? String(botId) : null,
    channelId: channelId ? String(channelId) : null,
    startedAt: at, endedAt: null, kind
  };
  speakingIntervals.push(interval);
  if (speakingIntervals.length > 100) {
    speakingIntervals.splice(0, speakingIntervals.length - 100);
  }
  return (endedAt = Date.now()) => { interval.endedAt ??= endedAt; };
}

export const speakingIntervalsSnapshot = () =>
  speakingIntervals.map((i) => ({ ...i }));

export function echoDecision({
  channelId, startedAt, endedAt, intervals = speakingIntervals,
  leadMs = EARS_DEFAULTS.echoLeadMs, tailMs = EARS_DEFAULTS.echoTailMs
} = {}) {
  const duration = Math.max(1, (endedAt ?? startedAt) - startedAt);
  let overlapMs = 0;
  for (const interval of intervals ?? []) {
    // Our own backchannel ("mm") during a human's story is not
    // echo — never drop the human for it.
    if (interval.kind === 'backchannel') continue;
    if (channelId && interval.channelId
      && String(interval.channelId) !== String(channelId)) continue;
    const from = interval.startedAt - leadMs;
    const to = (interval.endedAt ?? endedAt ?? startedAt) + tailMs;
    if (startedAt >= from && startedAt <= to) {
      return { echo: true, reason: 'started-during-bot-speech', overlapMs: duration };
    }
    const overlap = Math.min(endedAt ?? startedAt, to)
      - Math.max(startedAt, from);
    if (overlap > 0) overlapMs += overlap;
  }
  const echo = overlapMs / duration >= 0.4;
  return { echo, reason: echo ? 'overlaps-bot-speech' : 'clear', overlapMs };
}

// --- rate limits ------------------------------------------------------
// Sliding windows per user, per replying bot, and per channel, plus
// a minimum gap between one bot's spoken replies. Checked before
// STT so floods cost no quota.

export function createEarsRateLimiter({
  perUser = { max: 6, windowMs: 60_000 },
  perBot = { max: 10, windowMs: 60_000 },
  perChannel = { max: 24, windowMs: 60_000 },
  botGapMs = 3_000
} = {}) {
  const hits = { user: new Map(), bot: new Map(), channel: new Map() };
  const lastBotAt = new Map();
  const prune = (map, key, windowMs, now) => {
    const list = (map.get(key) ?? []).filter((t) => now - t < windowMs);
    map.set(key, list);
    return list;
  };
  const checkOne = (kind, key, limit, now) => {
    if (!key || !limit) return null;
    const list = prune(hits[kind], String(key), limit.windowMs, now);
    if (list.length >= limit.max) {
      return {
        ok: false, reason: `rate-${kind}`,
        retryAfterMs: Math.max(0, limit.windowMs - (now - list[0]))
      };
    }
    return null;
  };
  return {
    check({ userId, botId, channelId, now = Date.now(), bypassUser = false } = {}) {
      if (botId && botGapMs > 0 && lastBotAt.has(String(botId))) {
        const last = lastBotAt.get(String(botId));
        if (now - last < botGapMs) {
          return { ok: false, reason: 'rate-bot-gap', retryAfterMs: botGapMs - (now - last) };
        }
      }
      return (!bypassUser && checkOne('user', userId, perUser, now))
        || checkOne('bot', botId, perBot, now)
        || checkOne('channel', channelId, perChannel, now)
        || { ok: true, reason: 'ok', retryAfterMs: 0 };
    },
    record({ userId, botId, channelId, now = Date.now() } = {}) {
      const push = (kind, key, limit) => {
        if (!key || !limit) return;
        prune(hits[kind], String(key), limit.windowMs, now).push(now);
      };
      push('user', userId, perUser);
      push('bot', botId, perBot);
      push('channel', channelId, perChannel);
      if (botId) lastBotAt.set(String(botId), now);
    },
    reset() {
      hits.user.clear(); hits.bot.clear(); hits.channel.clear();
      lastBotAt.clear();
    }
  };
}

const defaultRateLimiter = createEarsRateLimiter();

// --- utterance claim + queue ------------------------------------------
// Several listening bots receive the same speaking-start. Exactly
// one claims the utterance and transcribes; the rest stand down.

export function createUtteranceClaim() {
  const claims = new Map(); // key -> { botId, at }
  return {
    claim(key, botId, now = Date.now()) {
      const existing = claims.get(key);
      if (existing && now - existing.at < 45_000) {
        return existing.botId === String(botId);
      }
      claims.set(key, { botId: String(botId), at: now });
      return true;
    },
    release(key, botId) {
      if (claims.get(key)?.botId === String(botId)) claims.delete(key);
    },
    holder: (key) => claims.get(key)?.botId ?? null,
    clear: () => claims.clear()
  };
}

const utteranceClaim = createUtteranceClaim();

// Serialize utterance handling per channel so replies queue instead
// of piling up; drop beyond a small backlog.
export function createUtteranceQueue({ maxPending = 3 } = {}) {
  const channels = new Map(); // key -> { running, pending }
  return {
    enqueue(key, task) {
      const slot = channels.get(key) ?? { running: false, pending: 0 };
      channels.set(key, slot);
      if (slot.pending >= maxPending) {
        return Promise.resolve({ queued: false, reason: 'queue-full' });
      }
      slot.pending++;
      const run = async () => {
        while (slot.running) await new Promise((r) => setTimeout(r, 25));
        slot.running = true;
        try {
          const value = await task();
          return { queued: true, value };
        } finally {
          slot.running = false;
          slot.pending--;
          if (!slot.pending) channels.delete(key);
        }
      };
      return run();
    },
    pending: (key) => channels.get(key)?.pending ?? 0
  };
}

const utteranceQueue = createUtteranceQueue();

// --- routing ----------------------------------------------------------
// bots: [{ id, label, displayName, aliases, discordUsername,
//   discordDisplayName, nicknamesByGuild, listener, inChannel,
//   awake }] — inChannel/awake default true when omitted.
// Name-call -> that bot (even if its own ears are off, as long as
// it is in the VC and awake). "jarvis ..." -> one elected awake
// bot. No name -> ambient, the listening bot may answer.

export function electVoiceResponder(bots = [], {
  lastSpokeAt = new Map(), excludeIds = new Set()
} = {}) {
  const pool = (bots ?? []).filter((b) => b
    && b.inChannel !== false && b.awake !== false
    && !excludeIds.has(String(b.id)));
  if (!pool.length) return null;
  return [...pool].sort((a, b) =>
    (lastSpokeAt.get(String(a.id)) ?? 0) - (lastSpokeAt.get(String(b.id)) ?? 0)
    || String(a.label).localeCompare(String(b.label)))[0];
}

export function routeVoiceUtterance({
  text, bots = [], listenerBotId = null, guildId = null,
  lastSpokeAt = new Map()
} = {}) {
  const pool = (bots ?? []).filter(Boolean);
  const byLabel = new Map();
  for (const b of pool) {
    for (const name of [b.label, b.discordUsername, b.username, b.displayName]) {
      if (name) byLabel.set(String(name).toLowerCase(), b);
    }
  }
  const calls = parseNameCalls(String(text ?? ''), pool, { guildId });
  const named = calls.filter((c) => c.kind === 'label');
  const generic = calls.find((c) => c.kind === 'generic');
  const replyText = calls[0]?.text ?? String(text ?? '').trim();

  if (named.length) {
    const targets = [];
    const unavailable = [];
    for (const call of named.slice(0, 3)) {
      const bot = byLabel.get(String(call.label).toLowerCase());
      if (!bot) continue;
      if (bot.inChannel === false || bot.awake === false) {
        unavailable.push({
          id: bot.id, label: bot.label,
          reason: bot.inChannel === false ? 'not-in-vc' : 'asleep'
        });
      } else targets.push(bot);
    }
    return {
      kind: 'named', text: replyText, targets,
      targetIds: targets.map((b) => b.id),
      targetLabels: targets.map((b) => b.label),
      unavailable, phrase: named[0].phrase
    };
  }
  if (generic) {
    const elected = electVoiceResponder(pool, { lastSpokeAt });
    return {
      kind: 'generic', text: replyText,
      targets: elected ? [elected] : [],
      targetIds: elected ? [elected.id] : [],
      targetLabels: elected ? [elected.label] : [],
      unavailable: elected ? [] : [{ reason: 'no-awake-bot-in-vc' }],
      phrase: 'jarvis'
    };
  }
  const listener = pool.find((b) => String(b.id) === String(listenerBotId));
  const ambient = listener && listener.awake !== false
    ? listener : electVoiceResponder(pool, { lastSpokeAt });
  return {
    kind: 'ambient', text: replyText,
    targets: ambient ? [ambient] : [],
    targetIds: ambient ? [ambient.id] : [],
    targetLabels: ambient ? [ambient.label] : [],
    unavailable: [], phrase: null
  };
}

// Spoken replies stay short: sentence-boundary truncation.
export function capSpokenReply(text, {
  maxChars = EARS_DEFAULTS.replyMaxChars,
  maxWords = EARS_DEFAULTS.replyMaxWords
} = {}) {
  let spoken = spokenTextSafe(text);
  const words = spoken.split(/\s+/).filter(Boolean);
  if (words.length > maxWords) spoken = words.slice(0, maxWords).join(' ');
  if (spoken.length <= maxChars) return spoken;
  const cut = spoken.slice(0, maxChars);
  const sentenceEnd = Math.max(
    cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (sentenceEnd > maxChars * 0.4) return cut.slice(0, sentenceEnd + 1).trim();
  const wordEnd = cut.lastIndexOf(' ');
  return (wordEnd > 0 ? cut.slice(0, wordEnd) : cut).trim();
}

// --- !listen toggle state helpers -------------------------------------
// State shape stays rec.listener: boolean on the bot record.
// These are pure: coordinator persists patches via store.update
// and attaches/detaches ears for live bots.

const botMatchesRef = (rec, ref) => {
  const wanted = String(ref ?? '').trim().toLowerCase();
  if (!wanted) return false;
  return [rec?.label, rec?.displayName, rec?.discordUsername,
    rec?.discordDisplayName, ...(rec?.aliases ?? [])]
    .some((name) => name && String(name).toLowerCase() === wanted);
};

// "all" | "off" | "<label>" | "<label> off" | "<label> on"
export function parseListenArg(arg, records = []) {
  const text = String(arg ?? '').trim().toLowerCase();
  if (!text) return { kind: 'usage', targets: [], on: null };
  if (text === 'all' || text === 'all on') {
    return { kind: 'all', targets: [...records], on: true };
  }
  if (text === 'off' || text === 'all off' || text === 'none') {
    return { kind: 'off', targets: [...records], on: false };
  }
  const m = text.match(/^(.+?)(?:\s+(on|off))?$/);
  const target = (records ?? []).find((rec) => botMatchesRef(rec, m[1]));
  if (!target) return { kind: 'unknown', targets: [], on: null, ref: m[1] };
  return {
    kind: 'bot', targets: [target], on: m[2] !== 'off'
  };
}

// Patches for store.update; only bots whose state actually flips.
export function setListenerState(records = [], targets = [], on) {
  const ids = new Set((targets ?? []).map((t) => String(t?.id ?? t)));
  return (records ?? [])
    .filter((rec) => ids.has(String(rec.id)) && Boolean(rec.listener) !== Boolean(on))
    .map((rec) => ({ id: rec.id, patch: { listener: Boolean(on) } }));
}

export function listenerSummary(records = [], attachedIds = []) {
  const attached = new Set((attachedIds ?? []).map(String));
  const set = (records ?? []).filter((rec) => rec.listener);
  return {
    set: set.length,
    attached: set.filter((rec) => attached.has(String(rec.id))).length,
    names: set.map((rec) => rec.label),
    attachedNames: set
      .filter((rec) => attached.has(String(rec.id)))
      .map((rec) => rec.label)
  };
}

// Test/reset hook for module-level ears state.
export function resetEarsState() {
  speakingIntervals.length = 0;
  armyBotIds.clear();
  sttCooldownUntil = 0;
  defaultRateLimiter.reset();
  utteranceClaim.clear();
}

const memberOf = (client, userId) => {
  for (const guild of client.guilds?.cache?.values?.() ?? []) {
    const member = guild.members?.cache?.get?.(userId);
    if (member) return member;
  }
  return null;
};

// Attach ears to the bot's current voice connection. Calling this
// again on the same connection just swaps the handler/options, so
// repeated joins/summons never stack duplicate speaking listeners.
//
// opts (all optional, backward compatible):
//   bot        this bot's record/meta for routing
//   getBots    () -> bot metas in this VC (routing pool; defaults
//              to the listening bots in the channel)
//   isAwake    (bot) -> bool; asleep listeners defer the claim so
//              an awake bot transcribes instead
//   rateLimiter / fetchImpl / stt / now   injection for tests
//   onDrop     ({ reason, userId, channelId }) observability hook
//
// onUtterance payload: { member, userId, text, replyText, route,
//   channelId, guildId, listenerBotId, transcriberBotId,
//   startedAt, endedAt, durationMs }
// When a name-call targets another listening bot in the channel,
// THAT bot's handler runs (it replies in its own voice). When the
// target is in VC but not listening, the transcriber's handler
// runs with route.targetIds set — coordinator/army speaks as the
// target via its live client.
export function listen(client, onUtterance, opts = {}) {
  const stt = opts.stt ?? resolveSttConfig();
  if (!stt.enabled) {
    log.warn(`listen requested but ears are off (${stt.reason}) — speak-only`);
    return false;
  }
  if (!prism?.opus?.Decoder || !EndBehaviorType) {
    log.warn('listen requested but prism-media/@discordjs/voice missing — ears stay off');
    return false;
  }
  // Ears attach per bot x guild. opts.guildId picks the slot;
  // without it, the sole connection (ambiguous multi-guild with
  // no guild named attaches nothing rather than guessing).
  const slots = client?.user?.id ? voiceSlotsOf(client) : [];
  const slot = (opts.guildId
    && slots.find((x) => x.guildId === opts.guildId))
    || (slots.length === 1 ? slots[0] : null);
  const conn = slot?.conn ?? null;
  if (!conn) return false;
  const key = voiceKey(client.user.id, slot.guildId);
  const existing = listening.get(key);
  if (existing?.conn === conn) {
    existing.channelId = currentVoiceChannel(client, slot.guildId)
      ?? existing.channelId;
    existing.guildId = slot.guildId;
    existing.onUtterance = onUtterance;
    existing.opts = opts;
    existing.bot = opts.bot ?? existing.bot;
    return true;
  }
  if (existing) unlisten(client, slot.guildId);

  const entry = {
    conn, client, onUtterance, opts,
    channelId: conn.joinConfig.channelId,
    guildId: conn.joinConfig.guildId,
    bot: opts.bot ?? client.jarvis ?? null,
    clientId: String(client.user.id),
    active: new Set(), onStart: null
  };
  // entry.channelId/guildId are mutable: noteExternalVoiceMove
  // retargets them when a mod drags the bot, so ears follow.
  const drop = (reason, userId) => {
    try {
      opts.onDrop?.({
        reason, userId,
        channelId: entry.channelId, guildId: entry.guildId
      });
    } catch { /* hook */ }
  };

  entry.onStart = (userId) => {
    if (entry.active.has(userId)) return;
    // Never transcribe army bots (own TTS, other bots, mother) or
    // any bot account.
    if (isArmyBotId(userId)) return drop('army-bot', userId);
    const member = memberOf(client, userId);
    if (member?.user?.bot) return drop('bot-speaker', userId);

    const begin = () => {
      if (entry.active.has(userId)) return;
      const startedAt = (opts.now ?? Date.now)();
      // Barge-in candidate: a human starting while a bot speaks
      // is either mic bleed or a real interruption. Don't drop
      // it — decode, and if it's sustained voiced speech, cut
      // the bot off and take the utterance (human wins floor).
      const bargeCandidate = botSpeakingInChannel(entry.channelId);
      let bargedIn = false;
      // One transcriber per utterance across all listening bots.
      const claimKey = `${entry.channelId}:${userId}`;
      if (!utteranceClaim.claim(claimKey, entry.clientId, startedAt)) {
        return drop('claimed-by-other-bot', userId);
      }
      entry.active.add(userId);

      const decoder = new prism.opus.Decoder({
        rate: 48000, channels: 2, frameSize: 960
      });
      const stream = conn.receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: EARS_DEFAULTS.silenceMs
        }
      });
      const chunks = [];
      let bytes = 0;
      const maxBytes = (EARS_DEFAULTS.maxUtteranceMs / 1000) * 48000 * 4;
      let settled = false;
      const clearTimers = () => clearTimeout(backchannelTimerRef.timer);
      const backchannelTimerRef = { timer: null };
      const cleanup = () => {
        clearTimers();
        entry.active.delete(userId);
        utteranceClaim.release(claimKey, entry.clientId);
        stream.destroy?.();
        decoder.destroy?.();
      };
      let lastBargeCheck = 0;
      decoder.on('data', (c) => {
        if (bytes < maxBytes) { chunks.push(c); bytes += c.length; }
        if (bargeCandidate && !bargedIn
          && bytes - lastBargeCheck > 48000) { // ~250ms of audio
          lastBargeCheck = bytes;
          const vad = analyzePcm(Buffer.concat(chunks), {
            minMs: 250, minVoicedMs: 220
          });
          if (vad.ok && vad.voicedMs >= 220) {
            bargedIn = true;
            interruptSpeech({
              channelId: entry.channelId, guildId: entry.guildId
            });
          }
        }
      });
      // Backchannel: human still talking after ~2.8s in an
      // active bot conversation -> a short "mm"/"yeah" from the
      // listening bot. Sparing: cooldown per channel, coin flip,
      // never while a bot holds the floor.
      backchannelTimerRef.timer = setTimeout(() => {
        if (settled || bargedIn || bargeCandidate) return;
        if (!entry.active.has(userId)) return;
        if (botSpeakingInChannel(entry.channelId)) return;
        const lastBot = lastBotSpeechAt(entry.channelId);
        if (!lastBot || Date.now() - lastBot > 90_000) return;
        if (Date.now() - (backchannelAt.get(entry.channelId) ?? 0) < 18_000) return;
        if (Math.random() > 0.55) return;
        backchannelAt.set(entry.channelId, Date.now());
        speak(client, pickBackchannel(),
          voiceProfileForBot(client.jarvis ?? entry.bot),
          { channelId: entry.channelId, guildId: entry.guildId,
            backchannel: true, priority: -10 });
      }, 2800);
      backchannelTimerRef.timer.unref?.();
      const fail = (where) => (e) => {
        if (settled) return;
        settled = true;
        log.warn(`stt ${where}`, e.message);
        cleanup();
      };
      decoder.once('error', fail('decode'));
      stream.once('error', fail('stream'));
      stream.pipe(decoder);
      decoder.once('end', async () => {
        if (settled) return;
        settled = true;
        const endedAt = (opts.now ?? Date.now)();
        const pcm = Buffer.concat(chunks);
        cleanup();
        try {
          await processVoiceUtterance({
            entry, client, member, userId, pcm,
            startedAt, endedAt, bargeIn: bargedIn,
            channelId: entry.channelId, guildId: entry.guildId, drop
          });
        } catch (e) { log.error('stt', e.message); }
      });
    };

    // Asleep/off-duty listeners defer briefly so an awake bot in
    // the channel claims the utterance first.
    const awake = opts.isAwake
      ? opts.isAwake(entry.bot) : entry.bot?.awake !== false;
    if (awake) begin();
    else setTimeout(begin, 350).unref?.();
  };
  conn.receiver.speaking.on('start', entry.onStart);
  listening.set(key, entry);
  // A self-deafened bot receives nothing. Dashboard deafen state
  // persists across joins, so ears attaching must clear it.
  if (voiceStates.get(key)?.deafened) {
    setVoiceState(client, { deafened: false }, slot.guildId);
    log.info('ears', `${client.user.id} was self-deafened — undeafened for ears`);
  }
  log.info('ears', `${client.user.id} listening in ${entry.channelId} `
    + `(stt ${stt.provider}/${stt.model})`);
  return true;
}

// Exported for tests/coordinator: one decoded utterance through
// VAD -> echo -> rate limit -> STT -> routing -> handler dispatch.
export async function processVoiceUtterance({
  entry, member, userId, pcm, startedAt, endedAt,
  channelId, guildId, drop, bargeIn = false
}) {
  const opts = entry.opts ?? {};
  const now = (opts.now ?? Date.now)();
  // VAD/silence gate before spending any STT quota.
  const vad = analyzePcm(pcm);
  if (!vad.ok) return drop(`vad-${vad.reason}`, userId);
  // Echo re-check over the whole utterance interval. A proven
  // barge-in (sustained speech that cut the bot off) is exempt:
  // overlapping bot speech is the whole point.
  if (!bargeIn && echoDecision({ channelId, startedAt, endedAt }).echo) {
    return drop('echo', userId);
  }
  const limiter = opts.rateLimiter ?? defaultRateLimiter;
  const isOwner = String(userId) === String(config.ownerId);
  const gate = limiter.check({
    userId, botId: entry.bot?.id ?? entry.clientId, channelId,
    now, bypassUser: isOwner
  });
  if (!gate.ok) return drop(gate.reason, userId);

  const text = await transcribe(pcm, {
    fetchImpl: opts.fetchImpl, stt: opts.stt, now
  });
  if (!text) return drop('empty-transcript', userId);

  const bots = opts.getBots?.() ?? [...listening.values()]
    .filter((e) => (e.channelId ?? e.conn.joinConfig.channelId) === channelId && e.bot)
    .map((e) => ({ listener: true, inChannel: true, ...e.bot }));
  const route = routeVoiceUtterance({
    text, bots, listenerBotId: entry.bot?.id ?? null, guildId
  });
  const targetId = route.targetIds[0] ?? entry.bot?.id ?? entry.clientId;
  limiter.record({ userId, botId: targetId, channelId, now });

  const payload = {
    member, userId, text, replyText: route.text, route,
    channelId, guildId,
    listenerBotId: entry.bot?.id ?? null,
    transcriberBotId: entry.bot?.id ?? entry.clientId,
    startedAt, endedAt, durationMs: vad.durationMs, bargeIn
  };
  // Named target with its own ears in this channel answers itself,
  // in its own TTS voice. Otherwise the transcriber's handler runs
  // (route.targetIds tells army/coordinator who should speak).
  const targetEntry = [...listening.values()].find((e) =>
    (e.channelId ?? e.conn.joinConfig.channelId) === channelId
    && e.bot && String(e.bot.id) === String(targetId));
  const handler = targetEntry?.onUtterance ?? entry.onUtterance;
  const queued = await utteranceQueue.enqueue(
    `${channelId}`, () => handler(payload));
  if (!queued.queued) drop('queue-full', userId);
}

export function unlisten(client, guildId = null) {
  const id = client?.user?.id;
  if (!id) return;
  const keys = guildId ? [voiceKey(id, guildId)]
    : [...listening.keys()].filter((k) => keyBot(k) === String(id));
  for (const key of keys) {
    const entry = listening.get(key);
    if (!entry) continue;
    entry.conn.receiver.speaking.off?.('start', entry.onStart);
    entry.active.clear();
    listening.delete(key);
  }
}

export const listenerCount = () => listening.size;
export const attachedListenerIds = () =>
  [...new Set([...listening.keys()].map(keyBot))];
