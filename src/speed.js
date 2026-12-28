// Chat speed — pure helpers, no I/O. Speed scales human-pacing
// delays only (typing, split gaps, banter/convo/game/pack turns,
// chime-ins). It never touches the per-channel message budget,
// cooldowns, or rate limits: instant bots still can't spam.
//
// A speed value is a multiplier (1 = normal pacing, 2 = twice as
// fast, 0.5 = half speed) or the string 'instant'.

export const SPEED_PRESETS = Object.freeze({
  slow: 0.5, normal: 1, fast: 2, instant: 'instant'
});
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

// Anything unusable -> fallback (default normal). Numbers clamp to
// the sane range; 'instant' passes through.
export function normalizeSpeed(value, fallback = 1) {
  if (value === 'instant') return 'instant';
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, n));
}

export const speedLabel = (value) => {
  const v = normalizeSpeed(value);
  if (v === 'instant') return 'instant';
  const preset = Object.entries(SPEED_PRESETS)
    .find(([, mult]) => mult === v)?.[0];
  return preset ? `${preset} (${v}x)` : `${v}x`;
};

// Scale one pacing delay. Instant = near-zero with a tiny jitter so
// Discord doesn't choke on a burst; numeric speeds divide, with a
// small floor for the same reason. Zero stays zero.
export function scaleDelay(ms, speed, rng = Math.random) {
  const base = Number(ms) || 0;
  if (base <= 0) return 0;
  const v = normalizeSpeed(speed);
  if (v === 'instant') return Math.round(30 + rng() * 70);
  return Math.max(25, Math.round(base / v));
}

// Channel override wins, else global, else normal.
export const effectiveSpeed = (channelCfg, globalSpeed) =>
  normalizeSpeed(channelCfg?.speed ?? globalSpeed ?? 1);

// "!speed" / "!speed fast" (this channel) / "!speed global 2" /
// "!speed reset" (clear channel override) / "!speed 0.5".
export function parseSpeedArgs(rest = []) {
  const tokens = [...rest].map((t) => String(t).toLowerCase().trim()).filter(Boolean);
  if (!tokens.length) return { ok: true, scope: 'show' };
  if (tokens[0] === 'reset' && tokens.length === 1) return { ok: true, scope: 'reset' };
  let scope = 'channel';
  let word = tokens[0];
  if (tokens[0] === 'global') {
    scope = 'global';
    word = tokens[1];
    if (!word) return { ok: false, error: 'usage' };
  }
  if (tokens.length > (scope === 'global' ? 2 : 1)) return { ok: false, error: 'usage' };
  if (word in SPEED_PRESETS) return { ok: true, scope, value: SPEED_PRESETS[word] };
  const numeric = Number(word.replace(/x$/, ''));
  if (Number.isFinite(numeric) && numeric > 0) {
    return { ok: true, scope, value: normalizeSpeed(numeric) };
  }
  return { ok: false, error: 'usage' };
}
