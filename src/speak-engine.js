// Own speaking engine (v3.12.0) — local neural TTS, no Google.
//
// Piper (rhasspy/piper, MIT binary pinned in the Dockerfile) +
// the en_US-libritts_r-medium voice model: ONE 75MB ONNX file
// holding 904 distinct speakers, so every bot gets its own real
// voice (seeded from its id, stable across renames) instead of
// one Google voice pitch-shifted 40 ways. Synthesis is local
// CPU, ~0.35s for a 2s line on modest hardware (RTF ~0.17
// measured), no network, no quota, no per-line cost.
//
// Fallback chain, in order: Piper -> eSpeak NG (tiny, robotic,
// apt-installed) -> Google (voice.js, only in auto mode or when
// the local stack is missing). Paid ElevenLabs/OpenAI keys, when
// deliberately set, still win in voice.js — owner choice.
//
// Modes (dashboard Voice picker / !voice engine / TTS_ENGINE):
//   auto   local first, Google if local fails/missing (default)
//   own    local only; if Piper+eSpeak both fail, stay silent
//          rather than phoning Google
//   google skip local entirely (old behavior)
//
// This module is importable without the binary/models present:
// discovery is lazy + cached, synthesis spawn/fs are injectable
// for tests, and every failure is a thrown Error with a plain
// reason voice.js can log / fall back from.

import { spawn as spawnProc } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { stripSlurs } from './safety.js';

export const SPEAK_ENGINE_MODES = Object.freeze(['auto', 'own', 'google']);
export const DEFAULT_SPEAK_ENGINE_MODE = 'auto';

const clamp = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

// Speaking rate defaults: 0.92x native pace (Piper
// length_scale ~1.09) reads natural in VC; native rate read
// rushed. Rate is clamped 0.7-1.25 per bot.
export const DEFAULT_SPEECH_RATE = 0.92;
export const clampSpeechRate = (v) => clamp(v, 0.7, 1.25, DEFAULT_SPEECH_RATE);
// Piper length_scale: >1 slower, <1 faster. Inverse of rate.
export const piperLengthScale = (rate) =>
  clamp(1 / clampSpeechRate(rate), 0.8, 1.43, 1 / DEFAULT_SPEECH_RATE);

export function normalizeSpeakEngineMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  if (SPEAK_ENGINE_MODES.includes(mode)) return mode;
  if (['local', 'piper', 'offline', 'ours'].includes(mode)) return 'own';
  if (['gtts', 'cloud'].includes(mode)) return 'google';
  return null;
}

// Runtime mode: env seeds it, dashboard/!voice engine override it
// live (persisted by callers in state.voiceEngine, re-applied on
// boot from index.js). Env TTS_ENGINE=own|google|auto.
let runtimeMode = normalizeSpeakEngineMode(process.env.TTS_ENGINE)
  ?? DEFAULT_SPEAK_ENGINE_MODE;
export const speakEngineMode = () => runtimeMode;
export function setSpeakEngineMode(mode) {
  const normalized = normalizeSpeakEngineMode(mode);
  if (!normalized) return null;
  runtimeMode = normalized;
  return runtimeMode;
}

// Quality tiers (v3.13.0, dashboard Voice picker /
// !voice quality / TTS_QUALITY):
//   pristine  Piper libritts-HIGH persistent worker (model loaded
//             once), curated speakers only, prosody shaping,
//             ffmpeg mastering in voice.js. First chunk <1s warm.
//   balanced  libritts_r-medium + light mastering.
//   fast      medium, no mastering, lowest latency.
// Kokoro-82M was evaluated and rejected for Railway CPU: int8
// measured RTF ~3.5 on shared vCPU (5.4s for a 1.2s line) vs
// Piper high persistent ~0.7s short line. See README v3.13.0.
export const SPEAK_QUALITY_MODES = Object.freeze(
  ['pristine', 'balanced', 'fast']);
export const DEFAULT_SPEAK_QUALITY = 'pristine';
export function normalizeSpeakQuality(value) {
  const q = String(value ?? '').trim().toLowerCase();
  if (SPEAK_QUALITY_MODES.includes(q)) return q;
  if (['best', 'high', 'studio'].includes(q)) return 'pristine';
  if (['normal', 'medium'].includes(q)) return 'balanced';
  if (['low', 'speed'].includes(q)) return 'fast';
  return null;
}
let runtimeQuality = normalizeSpeakQuality(process.env.TTS_QUALITY)
  ?? DEFAULT_SPEAK_QUALITY;
export const speakQuality = () => runtimeQuality;
export function setSpeakQuality(quality) {
  const normalized = normalizeSpeakQuality(quality);
  if (!normalized) return null;
  runtimeQuality = normalized;
  return runtimeQuality;
}

// Curated LibriTTS speakers: objective scan of every 17th of 904
// speakers on libritts-high (RMS near -16dBFS, sane duration,
// low silence ratio); top 24 kept. Weak/quiet/rambling speakers
// are never assigned in pristine/balanced. Explicit profile
// speaker overrides still win (owner choice).
export const CURATED_SPEAKERS = Object.freeze([
  153, 187, 255, 816, 663, 595, 68, 221, 323, 425, 357, 850,
  51, 629, 510, 17, 476, 85, 748, 204, 340, 0, 646, 833
]);

// --- text normalization -------------------------------------------
// What a human voice should actually say. Chat text is full of
// shorthand a phonemizer mangles ("ngl" -> "en-gee-el"), links,
// emoji, markdown, repeated letters and shout-caps. Expand the
// slang the army actually uses, verbalize a few symbols, keep
// sentence punctuation (Piper uses it for prosody/pauses), and
// never let a slur reach the speaker.

const SLANG_SPOKEN = Object.freeze({
  ngl: 'not gonna lie', icl: 'i cant lie', fr: 'for real',
  frfr: 'for real for real', ong: 'on god', tbh: 'to be honest',
  idk: 'i dont know', idc: 'i dont care', imo: 'in my opinion',
  imho: 'in my honest opinion', lol: 'ha', lmao: 'ha ha',
  lmfao: 'ha ha ha', rofl: 'ha ha', wyd: 'what you doing',
  wbu: 'what about you', hbu: 'how about you', rn: 'right now',
  btw: 'by the way', fyi: 'for your information', asap: 'as soon as possible',
  brb: 'be right back', gtg: 'got to go', omw: 'on my way',
  ttyl: 'talk to you later', gn: 'good night', gm: 'good morning',
  pls: 'please', plz: 'please', thx: 'thanks', ty: 'thank you',
  yw: 'youre welcome', np: 'no problem', ur: 'your', u: 'you',
  ya: 'you', gonna: 'gonna', wanna: 'wanna', gotta: 'gotta',
  kinda: 'kind of', sorta: 'sort of', dunno: 'dont know',
  cuz: 'because', bc: 'because', ppl: 'people', smth: 'something',
  smh: 'shaking my head', ffs: 'for fucks sake', wtf: 'what the fuck',
  stfu: 'shut the fuck up', tf: 'the fuck', af: 'as fuck',
  istg: 'i swear to god', lowkey: 'low key', highkey: 'high key',
  deadass: 'dead ass', cap: 'cap', nocap: 'no cap',
  bussin: 'bussin', yeet: 'yeet', bruh: 'bruh', bro: 'bro',
  twin: 'twin', unc: 'unc', vro: 'bro', fam: 'fam',
  gyatt: 'gyatt', rizz: 'rizz', aura: 'aura', cooked: 'cooked',
  glazing: 'glazing', larp: 'larp', pmo: 'piss me off',
  ts: 'this shit', sybau: 'shut your bitch ass up',
  dttm: 'dont talk to me', kys: 'k y s', kms: 'k m s',
  vc: 'voice chat', dc: 'discord', ig: 'instagram',
  yt: 'youtube', tt: 'tiktok', dm: 'd m', dms: 'd ms',
  irl: 'in real life', ofc: 'of course', def: 'definitely',
  prob: 'probably', prolly: 'probably', abt: 'about',
  w: 'with', wo: 'without', thru: 'through', tho: 'though',
  til: 'until', cause: 'because', aight: 'alright',
  ight: 'alright', bet: 'bet', sayless: 'say less',
  valid: 'valid', fairs: 'fair', tuff: 'tough', chopped: 'chopped',
  motion: 'motion', bop: 'bop', clanker: 'clanker',
  wagwan: 'wah gwaan', seen: 'seen', dun: 'done'
});

const EMOJI_SPOKEN = [
  [/[\u{1F480}]/gu, ' skull '], // 💀
  [/[\u{1F62D}]/gu, ' crying '], // 😭
  [/[\u{1F525}]/gu, ' fire '], // 🔥
  [/\u{2764}\u{FE0F}?/gu, ' love '],
  [/[\u{1F602}]/gu, ' ha ha '],
  [/[\u{1F64F}]/gu, ' please '],
  [/[\u{1F440}]/gu, ' eyes ']
];

export function normalizeForSpeech(rawText, { maxChars = 600 } = {}) {
  let text = stripSlurs(String(rawText ?? ''));
  // Links/mentions/custom emoji never spoken.
  text = text
    .replace(/https?:\/\/\S+/gi, ' link ')
    .replace(/<@!?\d+>|<#\d+>|<@&\d+>/g, ' ')
    .replace(/@(everyone|here)\b/gi, ' ')
    .replace(/<a?:(\w+):\d+>/g, ' $1 ')
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/`([^`]*)`/g, '$1');
  for (const [re, word] of EMOJI_SPOKEN) text = text.replace(re, word);
  text = text
    // Remaining emoji/pictographs/symbols: drop, keep words.
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ' ')
    // Markdown emphasis/headers/quotes.
    .replace(/[*_~>#|]/g, ' ')
    // Symbols a voice can say.
    .replace(/\s*&\s*/g, ' and ')
    .replace(/(\d)\s*%\b/g, '$1 percent')
    .replace(/\$\s*(\d)/g, '$1 dollars')
    .replace(/\+/g, ' plus ')
    .replace(/=/g, ' equals ')
    .replace(/@/g, ' at ')
    // Shout-caps -> normal case (Piper reads caps oddly); keep
    // short acronyms the slang map handles below.
    .replace(/\b[A-Z]{4,}\b/g, (w) => w.toLowerCase())
    // Repeated letters: "soooo" -> "soo", "yesss" -> "yess".
    .replace(/([a-z])\1{2,}/gi, '$1$1')
    // Ellipsis / dashes become a real pause.
    .replace(/\.{3,}|…/g, ', ')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  // Slang expansion, word-boundary, case-insensitive. Multiword
  // keys first so "no cap" style phrases win over single words.
  text = text.replace(/[a-z']+/gi, (word) => {
    const key = word.toLowerCase().replace(/'/g, '');
    return SLANG_SPOKEN[key] ?? word;
  });
  text = text
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/([,.!?;:])([A-Za-z])/g, '$1 $2')
    .replace(/,{2,}/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '),
      cut.lastIndexOf('? '), cut.lastIndexOf(', '));
    text = (end > maxChars * 0.4 ? cut.slice(0, end + 1) : cut).trim();
  }
  // Piper prosody wants terminal punctuation.
  if (text && !/[.!?…]$/.test(text)) text += '.';
  return text;
}

// Prosody shaping: punctuation is Piper's intonation control.
// Questions rise, exclamations lift, commas breathe, clause
// breaks get a real pause. Emphasis caps -> spaced stress is
// handled by normalization; here we ensure terminal marks match
// intent and long clauses get comma pauses.
export function shapeProsody(rawText) {
  let text = normalizeForSpeech(rawText, { maxChars: 4000 });
  if (!text) return text;
  text = text
    .replace(/^(yeah|nah|wait|honestly|look|listen)\s+(?=[a-z])/i, '$1, ')
    .replace(/\s+(but|because|so|then|and then)\s+/gi, ', $1 ')
    .replace(/,{2,}/g, ',')
    .replace(/\s+,/g, ',')
    .replace(/([.!?])\1+/g, '$1');
  // Question intent without a mark gets the rising contour.
  if (/^(who|what|when|where|why|how|you|u|did|do|does|is|are|can|could|would|should)\b/i.test(text)
    && /\.$/.test(text) && text.split(' ').length <= 14) {
    text = text.replace(/\.$/, '?');
  }
  return text;
}

// Split into speakable chunks for sentence-by-sentence streaming:
// first chunk is short so first words play fast while later
// chunks synthesize during playback. Long sentences split on
// clause boundaries; chunks stay <= maxChars.
export function splitSentences(rawText, { maxChars = 160 } = {}) {
  const text = shapeProsody(rawText);
  if (!text) return [];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const chunks = [];
  for (const sentence of sentences) {
    let rest = sentence.trim();
    while (rest.length > maxChars) {
      const window = rest.slice(0, maxChars);
      const cut = Math.max(window.lastIndexOf(', '),
        window.lastIndexOf('; '), window.lastIndexOf(' — '),
        window.lastIndexOf(' '));
      const at = cut > maxChars * 0.35 ? cut + 1 : maxChars;
      chunks.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) chunks.push(rest);
  }
  // Merge tiny trailing fragments into the previous chunk so we
  // don't spawn Piper for "yeah." alone mid-line.
  const merged = [];
  for (const chunk of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && chunk.length < 18
      && prev.length + chunk.length + 1 <= maxChars) {
      merged[merged.length - 1] = `${prev} ${chunk}`;
    } else merged.push(chunk);
  }
  return merged.filter(Boolean);
}

// --- backchannels + fillers ---------------------------------------
// Call-AI texture: while a human is mid-story, a short "mm" /
// "yeah" says "still listening" without taking the turn. Cached
// synthesis makes these near-instant. Fillers are for the gap
// while a reply is still being thought up — sparingly, only
// when the wait is actually noticeable.

export const BACKCHANNELS = Object.freeze([
  'mm.', 'yeah.', 'mhm.', 'right.', 'mm, yeah.', 'oh?', 'damn.',
  'for real?', 'uh huh.', 'i hear you.'
]);
export const FILLERS = Object.freeze([
  'hmm.', 'uh,', 'let me think.', 'one sec.', 'hold on.'
]);
export const pickBackchannel = (rng = Math.random) =>
  BACKCHANNELS[Math.floor(rng() * BACKCHANNELS.length) % BACKCHANNELS.length];
export const pickFiller = (rng = Math.random) =>
  FILLERS[Math.floor(rng() * FILLERS.length) % FILLERS.length];

// --- voice discovery ----------------------------------------------

const DEFAULT_PIPER_BIN = process.env.PIPER_BIN || '/opt/piper/piper';
const DEFAULT_VOICES_DIR = process.env.PIPER_VOICES_DIR || '/opt/piper/voices';
const DEFAULT_ESPEAK_BIN = process.env.ESPEAK_BIN || 'espeak-ng';

let discoveryCache = null; // {at, key, result}
const DISCOVERY_TTL_MS = 60_000;

function readVoiceConfig(modelPath, fsImpl) {
  try {
    const cfg = JSON.parse(fsImpl.readFileSync(`${modelPath}.json`, 'utf8'));
    return {
      speakers: Math.max(1, Number(cfg.num_speakers) || 1),
      sampleRate: Number(cfg.audio?.sample_rate) || 22050,
      quality: cfg.audio?.quality ?? null,
      lang: cfg.language?.code ?? null
    };
  } catch {
    return { speakers: 1, sampleRate: 22050, quality: null, lang: null };
  }
}

// Scan the voices dir for Piper models. Injectable fs for tests.
export function discoverVoices({
  voicesDir = DEFAULT_VOICES_DIR, fsImpl = fs, now = Date.now()
} = {}) {
  const key = voicesDir;
  if (discoveryCache && discoveryCache.key === key
    && now - discoveryCache.at < DISCOVERY_TTL_MS
    && fsImpl === fs) {
    return discoveryCache.result;
  }
  let voices = [];
  try {
    voices = fsImpl.readdirSync(voicesDir)
      .filter((name) => name.endsWith('.onnx'))
      .sort()
      .map((name) => {
        const modelPath = path.join(voicesDir, name);
        let sizeMB = null;
        try {
          sizeMB = Math.round(
            (fsImpl.statSync(modelPath).size / 1048576) * 10) / 10;
        } catch { /* size is cosmetic */ }
        return {
          id: name.replace(/\.onnx$/, ''),
          modelPath,
          sizeMB,
          ...readVoiceConfig(modelPath, fsImpl)
        };
      })
      // A model without its .json config cannot phonemize.
      .filter((v) => {
        try { return fsImpl.existsSync(`${v.modelPath}.json`); }
        catch { return false; }
      });
  } catch { voices = []; }
  if (fsImpl === fs) {
    discoveryCache = { at: now, key, result: voices };
  }
  return voices;
}

const fileExists = (p, fsImpl = fs) => {
  try { return Boolean(p) && fsImpl.existsSync(p); } catch { return false; }
};

// eSpeak is usually on PATH; existsSync can't check that, so a
// bare command name counts as "maybe" and spawn failure decides.
let espeakKnown = null; // null unknown, true/false after a spawn
export function speakEngineStatus({
  piperBin = DEFAULT_PIPER_BIN, voicesDir = DEFAULT_VOICES_DIR,
  espeakBin = DEFAULT_ESPEAK_BIN, fsImpl = fs
} = {}) {
  const voices = discoverVoices({ voicesDir, fsImpl });
  const piperAvailable = fileExists(piperBin, fsImpl) && voices.length > 0;
  return {
    mode: runtimeMode,
    quality: runtimeQuality,
    piper: {
      available: piperAvailable,
      bin: piperBin,
      binPresent: fileExists(piperBin, fsImpl),
      voicesDir,
      voices: voices.map((v) => ({
        id: v.id, speakers: v.speakers,
        sampleRate: v.sampleRate, sizeMB: v.sizeMB, lang: v.lang
      })),
      totalSpeakers: voices.reduce((n, v) => n + v.speakers, 0)
    },
    espeak: {
      available: espeakKnown !== false,
      bin: espeakBin,
      verified: espeakKnown === true
    },
    cache: { entries: synthCache.size, bytes: synthCacheBytes }
  };
}

// One line for !doctor / !voice engine. Never includes secrets.
export function describeSpeakEngine(status = speakEngineStatus()) {
  const { piper, espeak } = status;
  const local = piper.available
    ? `piper local (${piper.voices.map((v) => `${v.id} ${v.speakers} speakers${v.sizeMB ? ` ${v.sizeMB}MB` : ''}`).join(', ')})`
    : `piper missing (${piper.binPresent ? 'no voice models in ' + piper.voicesDir : 'binary not at ' + piper.bin})`;
  return `speaking engine ${status.mode} · quality ${status.quality ?? runtimeQuality} — ${local}`
    + ` · espeak ${espeak.available ? 'fallback ready' : 'missing'}`
    + (status.mode === 'google' ? ' · using google'
      : status.mode === 'own' ? ' · google never used'
        : ' · google fallback if local fails');
}

// --- per-bot voice selection --------------------------------------
// Seeded from bot id (stable across renames/restarts): model by
// lang preference when several are installed, speaker spread
// across the model's speakers so two bots rarely share a voice.
// Profile overrides: voiceModel (id), speaker (index).

const hashInt = (seed) => {
  const h = createHash('sha256').update(String(seed ?? 'jarvis')).digest();
  return h.readUInt32BE(0);
};

export function voiceForBot(botId, profile = {}, voices = discoverVoices(), quality = runtimeQuality) {
  if (!voices.length) return null;
  const wanted = profile.voiceModel ?? profile.model ?? null;
  const lang = String(profile.lang ?? 'en-US').toLowerCase();
  const byLang = voices.filter((v) => {
    const id = v.id.toLowerCase();
    return id.startsWith(lang.replace('-', '_'))
      || id.startsWith(lang.split('-')[0] + '_');
  });
  let pool = (wanted && voices.find((v) => v.id === wanted))
    ? [voices.find((v) => v.id === wanted)]
    : (byLang.length ? byLang : voices);
  if (!wanted && pool.length > 1) {
    // Pristine wants the high model; balanced/fast the medium
    // (faster spawn, still audiobook corpus). Fall back to
    // whatever is installed rather than failing.
    const tier = quality === 'pristine' ? 'high' : 'medium';
    const tiered = pool.filter((v) => v.quality === tier
      || v.id.endsWith(`-${tier}`));
    if (tiered.length) pool = tiered;
  }
  const voice = pool[hashInt(`${botId}:model`) % pool.length];
  const speakerOverride = Number(profile.speaker);
  const curated = CURATED_SPEAKERS.filter((n) => n < voice.speakers);
  const speaker = Number.isFinite(speakerOverride) && profile.speaker != null
    ? Math.min(voice.speakers - 1, Math.max(0, Math.floor(speakerOverride)))
    : (quality !== 'fast' && voice.speakers > 100 && curated.length
      ? curated[hashInt(`${botId}:speaker`) % curated.length]
      : hashInt(`${botId}:speaker`) % voice.speakers);
  return { voice, speaker };
}

// --- synthesis -----------------------------------------------------

const synthCache = new Map(); // key -> {buf, at}
let synthCacheBytes = 0;
const CACHE_MAX_ENTRIES = 240;
const CACHE_MAX_BYTES = 32 * 1048576;
export function clearSynthCache() {
  synthCache.clear();
  synthCacheBytes = 0;
}
function cacheGet(key) {
  const hit = synthCache.get(key);
  if (!hit) return null;
  synthCache.delete(key);
  synthCache.set(key, hit); // LRU touch
  return hit.buf;
}
function cacheSet(key, buf) {
  if (buf.length > CACHE_MAX_BYTES / 4) return;
  const existing = synthCache.get(key);
  if (existing) synthCacheBytes -= existing.buf.length;
  synthCache.set(key, { buf, at: Date.now() });
  synthCacheBytes += buf.length;
  while (synthCache.size > CACHE_MAX_ENTRIES
    || synthCacheBytes > CACHE_MAX_BYTES) {
    const oldest = synthCache.keys().next().value;
    if (oldest === undefined) break;
    synthCacheBytes -= synthCache.get(oldest).buf.length;
    synthCache.delete(oldest);
  }
}

const isWav = (buf) => buf?.length > 100
  && buf.subarray(0, 4).toString() === 'RIFF'
  && buf.subarray(8, 12).toString() === 'WAVE';

// Spawn a synth binary, feed text on stdin, collect stdout wav.
// Injectable spawn for tests. Hard timeout: a hung synth must
// fail the line, not stall the speak queue.
function runSynth(bin, args, text, {
  spawnImpl = spawnProc, timeoutMs = 20_000
} = {}) {
  return new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawnImpl(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      reject(new Error(`${path.basename(bin)} spawn failed: ${e.message}`));
      return;
    }
    const out = [];
    const err = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch { /* already gone */ }
      reject(new Error(`${path.basename(bin)} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    proc.stdout?.on('data', (d) => out.push(d));
    proc.stderr?.on('data', (d) => {
      if (Buffer.concat(err).length < 4096) err.push(d);
    });
    proc.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${path.basename(bin)} unavailable: ${e.message}`));
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      if (code !== 0) {
        const detail = Buffer.concat(err).toString().trim().split('\n').pop();
        reject(new Error(
          `${path.basename(bin)} exited ${code}${detail ? `: ${detail.slice(0, 160)}` : ''}`));
        return;
      }
      if (!isWav(buf)) {
        reject(new Error(
          `${path.basename(bin)} returned non-wav (${buf.length} bytes)`));
        return;
      }
      resolve(buf);
    });
    try {
      proc.stdin?.end(text);
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    }
  });
}


// --- persistent Piper worker (pristine) ---------------------------
// Spawning Piper per chunk reloads the 131MB high model every
// line (measured 1.5s short line). A persistent --json-input
// worker loads once; warm short lines measured ~0.7s on shared
// vCPU, first audio <1s. Serialized per model, restarted on
// crash, temp wav per request (polled for stable size).
const piperWorkers = new Map();
export function stopPiperWorkers() {
  for (const w of piperWorkers.values()) {
    try { w.proc.kill('SIGKILL'); } catch { /* gone */ }
  }
  piperWorkers.clear();
}
function piperWorker(piperBin, voice, spawnImpl) {
  const key = `${piperBin}|${voice.modelPath}`;
  let w = piperWorkers.get(key);
  if (w && !w.dead) return w;
  const proc = spawnImpl(piperBin, [
    '--model', voice.modelPath, '--json-input',
    '--sentence_silence', '0.35', '--quiet'
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  w = { proc, queue: Promise.resolve(), seq: 0, dead: false };
  proc.on('error', () => { w.dead = true; });
  proc.on('close', () => { w.dead = true; piperWorkers.delete(key); });
  proc.stderr?.on('data', () => {});
  piperWorkers.set(key, w);
  return w;
}
async function synthPersistent(piperBin, voice, speaker, text, {
  spawnImpl = spawnProc, timeoutMs = 20_000
} = {}) {
  const w = piperWorker(piperBin, voice, spawnImpl);
  const run = async () => {
    if (w.dead) throw new Error('piper worker died');
    const out = path.join(os.tmpdir(),
      `jarvis-piper-${process.pid}-${++w.seq}.wav`);
    try { fs.unlinkSync(out); } catch { /* fresh */ }
    try {
      w.proc.stdin.write(JSON.stringify(
        { text, speaker_id: speaker, output_file: out }) + '\n');
    } catch (e) {
      w.dead = true;
      throw new Error(`piper worker write failed: ${e.message}`);
    }
    const started = Date.now();
    let last = -1;
    for (;;) {
      if (w.dead) throw new Error('piper worker died mid-line');
      if (Date.now() - started > timeoutMs) {
        try { w.proc.kill('SIGKILL'); } catch { /* gone */ }
        w.dead = true;
        throw new Error(`piper worker timed out after ${timeoutMs}ms`);
      }
      let size = -1;
      try { size = fs.statSync(out).size; } catch { /* not yet */ }
      if (size > 100 && size === last) break;
      last = size;
      await new Promise((r) => setTimeout(r, 15));
    }
    const buf = fs.readFileSync(out);
    if (!isWav(buf)) throw new Error('piper worker returned non-wav');
    return buf;
  };
  const result = w.queue.then(run, run);
  w.queue = result.catch(() => {});
  return result;
}

// Synthesize one chunk locally. Returns
// { buf, format:'wav', engine:'piper'|'espeak', voice, speaker,
//   cached, rateApplied:true, ms } or throws with a plain reason.
// Rate is baked in (Piper length_scale / eSpeak wpm); pitch and
// energy shaping stay with voice.js ffmpeg.
export async function synthesizeLocal(rawText, profile = {}, {
  botId = null,
  piperBin = DEFAULT_PIPER_BIN, voicesDir = DEFAULT_VOICES_DIR,
  espeakBin = DEFAULT_ESPEAK_BIN,
  spawnImpl = spawnProc, fsImpl = fs, timeoutMs = 20_000,
  useCache = true, quality = runtimeQuality
} = {}) {
  const startedAt = Date.now();
  const text = quality === 'fast'
    ? normalizeForSpeech(rawText) : shapeProsody(rawText);
  if (!text) throw new Error('nothing to say after normalization');
  // Default slower natural pace; per-bot rate clamped to the
  // human band (mirrors voice.js SPEECH_RATE_RANGE).
  const rate = clamp(profile.rate, 0.7, 1.25, DEFAULT_SPEECH_RATE);
  const voices = discoverVoices({ voicesDir, fsImpl });
  const picked = voiceForBot(botId ?? profile.botId ?? 'jarvis',
    profile, voices, quality);
  const errors = [];

  if (picked && fileExists(piperBin, fsImpl)) {
    const { voice, speaker } = picked;
    // Piper length_scale > 1 speaks slower (default rate
    // 0.92 -> 1.087). Energy nudges the generator noise:
    // livelier bots vary a touch more.
    const lengthScale = piperLengthScale(rate);
    const noiseScale = clamp(
      0.55 + (profile.energy ?? 0.5) * 0.3, 0.4, 0.9, 0.667);
    // The persistent worker's json-input carries no
    // length_scale, so pristine audio is synthesized at
    // native rate and voice.js applies the bot's rate via
    // ffmpeg atempo (rateApplied:false). Its cache key must
    // therefore NOT include lengthScale, and a cache hit must
    // also report rateApplied:false — previously hits claimed
    // rateApplied:true and skipped the atempo slow-down.
    const usePersistent = quality === 'pristine' && fsImpl === fs
      && spawnImpl === spawnProc;
    const key = createHash('sha256').update(
      `piper|${quality}|${voice.id}|${speaker}|`
      + `${usePersistent ? 'raw-rate' : lengthScale.toFixed(3)}|${text}`)
      .digest('hex');
    const cached = useCache ? cacheGet(key) : null;
    if (cached) {
      return {
        buf: cached, format: 'wav', engine: 'piper',
        voice: voice.id, speaker, cached: true,
        rateApplied: !usePersistent, ms: Date.now() - startedAt
      };
    }
    try {
      if (usePersistent) {
        const buf = await synthPersistent(
          piperBin, voice, speaker, text, { timeoutMs });
        if (useCache) cacheSet(key, buf);
        return {
          buf, format: 'wav', engine: 'piper', voice: voice.id,
          speaker, cached: false, rateApplied: false,
          quality, persistent: true, ms: Date.now() - startedAt
        };
      }
      const buf = await runSynth(piperBin, [
        '--model', voice.modelPath,
        '--speaker', String(speaker),
        '--length_scale', lengthScale.toFixed(3),
        '--noise_scale', noiseScale.toFixed(3),
        '--sentence_silence', quality === 'pristine' ? '0.35' : '0.28',
        '--output_file', '-',
        '--quiet'
      ], text, { spawnImpl, timeoutMs });
      if (useCache) cacheSet(key, buf);
      return {
        buf, format: 'wav', engine: 'piper', voice: voice.id,
        speaker, cached: false, rateApplied: true,
        ms: Date.now() - startedAt
      };
    } catch (e) {
      errors.push(e.message);
    }
  } else if (picked) {
    errors.push(`piper binary missing at ${piperBin}`);
  } else {
    errors.push(`no piper voice models in ${voicesDir}`);
  }

  // eSpeak NG fallback: robotic but instant and tiny. Pitch maps
  // to its -p (0-99, default 50); rate to words-per-minute.
  if (espeakKnown !== false) {
    const wpm = Math.round(clamp(165 * rate, 90, 320, 152));
    const pitch = Math.round(clamp(
      50 + (clamp(profile.pitch, 0.5, 1.8, 1) - 1) * 55, 0, 99, 50));
    const lang = String(profile.lang ?? 'en-US').toLowerCase();
    const key = createHash('sha256').update(
      `espeak|${lang}|${wpm}|${pitch}|${text}`).digest('hex');
    const cached = useCache ? cacheGet(key) : null;
    if (cached) {
      return {
        buf: cached, format: 'wav', engine: 'espeak',
        voice: lang, speaker: null, cached: true,
        rateApplied: true, ms: Date.now() - startedAt
      };
    }
    try {
      const buf = await runSynth(espeakBin, [
        '-v', lang, '-s', String(wpm), '-p', String(pitch),
        '--stdout'
      ], text, { spawnImpl, timeoutMs: Math.min(timeoutMs, 10_000) });
      espeakKnown = true;
      if (useCache) cacheSet(key, buf);
      return {
        buf, format: 'wav', engine: 'espeak', voice: lang,
        speaker: null, cached: false, rateApplied: true,
        ms: Date.now() - startedAt
      };
    } catch (e) {
      if (/unavailable|ENOENT/i.test(e.message)) espeakKnown = false;
      errors.push(e.message);
    }
  }

  throw new Error(`local speaking engine failed: ${errors.join(' · ')}`);
}

// Warm the cache with backchannels/fillers for a bot so they play
// near-instantly mid-conversation. Fire-and-forget, bounded.
export async function prewarmSpeech(profile = {}, opts = {}) {
  const lines = [...BACKCHANNELS.slice(0, 6), ...FILLERS.slice(0, 3)];
  let warmed = 0;
  for (const line of lines) {
    try {
      await synthesizeLocal(line, profile, opts);
      warmed++;
    } catch { break; } // local stack down; stop trying
  }
  return warmed;
}
