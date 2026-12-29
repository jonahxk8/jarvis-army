// Autonomous VC socializing — pure decision logic, no I/O.
// Bots notice humans in voice and pull up on their own, scaled
// to the room so they never flood a small VC. Runtime wiring
// (autopilot vcSocialTick) supplies live counts and does joins;
// allowlist/blacklist/sleep/schedule gates run before this.

export const VC_AUTO_DEFAULTS = Object.freeze({
  enabled: true,
  minHumans: 1,
  maxBots: 3,
  cooldownMs: 10 * 60_000,
  leaveEmptyMs: 3 * 60_000
});

export function normalizeVcAuto(raw) {
  const out = { ...VC_AUTO_DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  if (raw.enabled !== undefined) out.enabled = Boolean(raw.enabled);
  const int = (v, lo, hi, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };
  out.minHumans = int(raw.minHumans, 1, 20, out.minHumans);
  out.maxBots = int(raw.maxBots, 1, 8, out.maxBots);
  out.cooldownMs = int(raw.cooldownMs, 0, 3_600_000, out.cooldownMs);
  out.leaveEmptyMs = int(raw.leaveEmptyMs, 0, 3_600_000,
    out.leaveEmptyMs);
  return out;
}

// How many bots fit a room of N humans: 1-2 humans -> 1 bot,
// 3-5 -> 2, 6+ -> 3, capped by config maxBots.
export function targetBotsFor(humans, config = VC_AUTO_DEFAULTS) {
  const cfg = normalizeVcAuto(config);
  if (humans < cfg.minHumans) return 0;
  const scaled = humans <= 2 ? 1 : humans <= 5 ? 2 : 3;
  return Math.min(cfg.maxBots, scaled);
}

// Decide for one voice channel.
// -> { action: 'join'|'leave'|'stay', count, reason }
export function vcAutoDecision({
  config = VC_AUTO_DEFAULTS, humans = 0, botsHere = 0,
  userLimit = 0, members = 0, allowed = true, quiet = false,
  now = Date.now(), lastJoinAt = 0, emptySince = null
} = {}) {
  const cfg = normalizeVcAuto(config);
  if (!allowed) return { action: 'leave', count: botsHere, reason: 'not-allowed' };
  if (humans === 0) {
    if (botsHere > 0 && emptySince && now - emptySince >= cfg.leaveEmptyMs) {
      return { action: 'leave', count: botsHere, reason: 'empty' };
    }
    return { action: 'stay', count: 0, reason: 'no-humans' };
  }
  if (!cfg.enabled) return { action: 'stay', count: 0, reason: 'disabled' };
  if (quiet) return { action: 'stay', count: 0, reason: 'quiet' };
  // Private/locked-full channel: never squeeze in.
  if (userLimit > 0 && members >= userLimit) {
    return { action: 'stay', count: 0, reason: 'full' };
  }
  const target = targetBotsFor(humans, cfg);
  if (botsHere >= target) {
    return { action: 'stay', count: 0, reason: 'enough-bots' };
  }
  if (now - lastJoinAt < cfg.cooldownMs && botsHere > 0) {
    return { action: 'stay', count: 0, reason: 'cooldown' };
  }
  return {
    action: 'join',
    count: target - botsHere,
    reason: 'humans-present'
  };
}
