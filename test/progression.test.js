// Progression + retention: xp/levels/clout, anti-farm caps, streaks,
// achievements, leaderboard/profile, onboarding (in-server only),
// milestones, forget-me, bounds, dry copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACHIEVEMENTS, TITLES, XP_AWARDS, achievementLine, awardXp, checkAchievements,
  checkIn, ensureProgressionState, forgetUser, inactiveMembers, leaderboard,
  levelForXp, levelUpLine, markOnboardingTouch, milestoneCheck, onboardingStep, profileCard,
  progressionStats, pruneProgression, recordActivity,
  recordAward, recordStat,
  setProgressionEnabled, titleForLevel, xpForLevel, xpProgress
} from '../src/progression.js';
import * as progression from '../src/progression.js';

const DAY = 24 * 60 * 60_000;
const T0 = Date.parse('2026-12-28T12:00:00Z');

test('level curve: documented thresholds, xp to next, titles', () => {
  assert.equal(xpForLevel(1), 0);
  assert.equal(xpForLevel(2), 100);
  assert.equal(xpForLevel(3), 400);
  assert.equal(xpForLevel(10), 8100);
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(99), 1);
  assert.equal(levelForXp(100), 2);
  assert.equal(levelForXp(8099), 9);
  assert.equal(levelForXp(8100), 10);
  const p = xpProgress(250);
  assert.equal(p.level, 2);
  assert.equal(p.xpToNext, 150);
  assert.equal(titleForLevel(1), 'new');
  assert.equal(titleForLevel(3), 'regular');
  assert.equal(titleForLevel(5), 'known');
  assert.equal(titleForLevel(20), 'long-timer');
});

test('awardXp: level-up detection, clout bonus, default amounts', () => {
  const state = {};
  const r1 = awardXp(state, { guildId: 'g', userId: 'u', amount: 90, reason: 'owner', now: T0 });
  assert.equal(r1.levelUp, false);
  assert.equal(r1.user.level, 1);
  const r2 = awardXp(state, { guildId: 'g', userId: 'u', amount: 20, reason: 'owner', now: T0 });
  assert.equal(r2.levelUp, true);
  assert.equal(r2.fromLevel, 1);
  assert.equal(r2.toLevel, 2);
  assert.equal(r2.cloutBonus, 20);
  assert.ok(r2.user.clout >= 20);
  // Default amount comes from the source table.
  const r3 = awardXp(state, { guildId: 'g', userId: 'v', reason: 'gameWin', now: T0 });
  assert.equal(r3.awarded, XP_AWARDS.gameWin.xp);
  for (const src of ['chat', 'gameWin', 'debateWin', 'packSurvive', 'vcMinute',
    'welcomeFriend', 'dailyCheckIn']) {
    assert.ok(XP_AWARDS[src], `XP_AWARDS.${src}`);
  }
});

test('anti-farm: per-source daily caps, partial award, reset next day', () => {
  const state = {};
  let total = 0;
  for (let i = 0; i < 50; i++) {
    total += recordAward(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 }).awarded;
  }
  assert.equal(total, XP_AWARDS.chat.dailyCap);
  const capped = recordAward(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 });
  assert.equal(capped.awarded, 0);
  assert.equal(capped.capped, true);
  // Stats still count even when xp is capped out.
  assert.equal(capped.user.stats.messages, 51);
  // A different source has its own cap.
  assert.ok(recordAward(state, { guildId: 'g', userId: 'u', source: 'gameWin', now: T0 }).awarded > 0);
  // Next day the cap resets.
  const next = recordAward(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 + DAY });
  assert.equal(next.awarded, XP_AWARDS.chat.xp);
});

test('toggle: disabled progression awards nothing but state survives', () => {
  const state = {};
  awardXp(state, { guildId: 'g', userId: 'u', amount: 50, reason: 'owner', now: T0 });
  setProgressionEnabled(state, false);
  const r = recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 });
  assert.equal(r.disabled, true);
  assert.equal(r.awarded, 0);
  assert.equal(checkIn(state, { guildId: 'g', userId: 'u', now: T0 }).disabled, true);
  assert.equal(state.progression.users['g:u'].xp, 50);
  setProgressionEnabled(state, true);
  assert.ok(recordAward(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 }).awarded > 0);
  // Default is ON for fresh state.
  assert.equal(ensureProgressionState({}).enabled, true);
});

test('streaks: increment, same-day no-op, reset, milestone clout', () => {
  const state = {};
  let r = checkIn(state, { guildId: 'g', userId: 'u', now: T0, timeZone: 'UTC' });
  assert.equal(r.streak, 1);
  assert.equal(r.awarded, XP_AWARDS.dailyCheckIn.xp);
  r = checkIn(state, { guildId: 'g', userId: 'u', now: T0 + 3600_000, timeZone: 'UTC' });
  assert.equal(r.alreadyCheckedIn, true);
  assert.equal(r.streak, 1);
  r = checkIn(state, { guildId: 'g', userId: 'u', now: T0 + DAY, timeZone: 'UTC' });
  assert.equal(r.streak, 2);
  const cloutBefore = r.user.clout;
  r = checkIn(state, { guildId: 'g', userId: 'u', now: T0 + 2 * DAY, timeZone: 'UTC' });
  assert.equal(r.streak, 3);
  assert.deepEqual(r.milestone, { streak: 3, clout: 15 });
  assert.ok(r.user.clout > cloutBefore);
  // Skipping a day resets to 1 but bestStreak remembers.
  r = checkIn(state, { guildId: 'g', userId: 'u', now: T0 + 5 * DAY, timeZone: 'UTC' });
  assert.equal(r.streak, 1);
  assert.equal(r.reset, true);
  assert.equal(r.bestStreak, 3);
  // Timezone decides the day boundary.
  const tz = {};
  checkIn(tz, { guildId: 'g', userId: 'u', now: Date.parse('2026-12-28T04:00:00Z'), timeZone: 'America/Los_Angeles' });
  const same = checkIn(tz, { guildId: 'g', userId: 'u', now: Date.parse('2026-12-28T07:00:00Z'), timeZone: 'America/Los_Angeles' });
  assert.equal(same.alreadyCheckedIn, true); // both Dec 27 evening in PT
  const nextDay = checkIn(tz, { guildId: 'g', userId: 'u', now: Date.parse('2026-12-28T09:00:00Z'), timeZone: 'America/Los_Angeles' });
  assert.equal(nextDay.streak, 2); // Dec 28 01:00 PT
});

test('achievements: 15+, unlock once, clout paid once', () => {
  assert.ok(ACHIEVEMENTS.length >= 15);
  for (const id of ['pack-survived', 'debates-x5', 'messages-500', 'voice-2h',
    'welcomed-5', 'streak-7', 'wins-x10', 'night-messages', 'trends-x3']) {
    assert.ok(ACHIEVEMENTS.some((a) => a.id === id), id);
  }
  const state = {};
  const r = recordAward(state, { guildId: 'g', userId: 'u', source: 'packSurvive', now: T0 });
  assert.ok(r.newlyUnlocked.some((a) => a.id === 'pack-survived'));
  const clout = r.user.clout;
  assert.deepEqual(checkAchievements(state, r.user), []);
  assert.equal(r.user.clout, clout);
  // By reference works too.
  recordStat(state, { guildId: 'g', userId: 'u', kind: 'trendsStarted', amount: 3, now: T0 });
  assert.ok(state.progression.users['g:u'].achievements.includes('trends-x3'));
  assert.deepEqual(checkAchievements(state, { guildId: 'g', userId: 'ghost' }), []);
});

test('leaderboard order + profile card content', () => {
  const state = {};
  awardXp(state, { guildId: 'g', userId: 'a', amount: 500, reason: 'owner', now: T0 });
  awardXp(state, { guildId: 'g', userId: 'b', amount: 900, reason: 'owner', now: T0 });
  awardXp(state, { guildId: 'other', userId: 'c', amount: 99999, reason: 'owner', now: T0 });
  state.progression.users['g:a'].clout = 5000;
  const byXp = leaderboard(state, 'g', { by: 'xp' });
  assert.deepEqual(byXp.map((r) => r.userId), ['b', 'a']);
  assert.equal(byXp[0].rank, 1);
  assert.equal(leaderboard(state, 'g', { by: 'clout' })[0].userId, 'a');
  assert.equal(leaderboard(state, 'g', { limit: 1 }).length, 1);

  recordAward(state, { guildId: 'g', userId: 'b', source: 'packSurvive', now: T0 });
  const card = profileCard(state, { guildId: 'g', userId: 'b', name: 'sam', familiarity: 0.9 });
  assert.match(card.text, /sam — /);
  assert.match(card.text, /level \d+ · \d+ xp · \d+ to level/);
  assert.match(card.text, /clout \d+ · streak/);
  assert.match(card.text, /pack survived/);
  assert.match(card.text, /packs survived 1/);
  assert.match(card.text, /familiarity: known well/);
  assert.ok(card.lines.length >= 6);
  const ghost = profileCard(state, { guildId: 'g', userId: 'nobody', name: 'new' });
  assert.match(ghost.text, /new/);
  assert.match(ghost.text, /badges: none/);
});

test('recordActivity: xp + stats + achievements, distinct-bot dedupe', () => {
  const state = {};
  const act = recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', units: 1, now: T0 });
  assert.equal(act.user.stats.messages, 1);
  assert.equal(act.awarded, XP_AWARDS.chat.xp);
  assert.equal('questProgress' in act, false);
  recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', botId: 'bot1', now: T0 });
  recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', botId: 'bot1', now: T0 });
  recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', botId: 'bot2', now: T0 });
  assert.equal(state.progression.users['g:u'].stats.botChats, 2);
  const win = recordActivity(state, { guildId: 'g', userId: 'u', source: 'debateWin', now: T0 });
  assert.equal(win.user.stats.debateWins, 1);
  assert.ok(win.newlyUnlocked.some((a) => a.id === 'debate-won'));
});

test('onboarding stages: day1 / day3 / week1 timing, sequential', () => {
  const state = {};
  const joinedAt = T0;
  const at = (days) => onboardingStep(state, {
    guildId: 'g', userId: 'u', joinedAt, now: T0 + days * DAY, name: 'sam'
  });
  assert.equal(at(0.5), null);
  assert.equal(at(1).action, 'day1-question');
  assert.match(at(1).line, /sam/);
  // Not advanced until marked.
  assert.equal(at(2).action, 'day1-question');
  markOnboardingTouch(state, { guildId: 'g', userId: 'u', action: 'day1-question', now: T0 + DAY });
  assert.equal(at(2), null);
  assert.equal(at(3).action, 'day3-game-invite');
  markOnboardingTouch(state, { guildId: 'g', userId: 'u', action: 'day3-game-invite', now: T0 + 3 * DAY });
  assert.equal(at(6), null);
  assert.equal(at(7).action, 'week1-profile');
  markOnboardingTouch(state, { guildId: 'g', userId: 'u', action: 'week1-profile', now: T0 + 7 * DAY });
  assert.equal(at(30), null);
  // Late-discovered member still starts at day1, one touch at a time.
  const late = onboardingStep(state, { guildId: 'g', userId: 'late', joinedAt: T0, now: T0 + 30 * DAY });
  assert.equal(late.action, 'day1-question');
});

test('in-server only: no DM opt-in API, channel always server', () => {
  for (const name of Object.keys(progression)) {
    assert.equal(/dm|optin/i.test(name), false, `export: ${name}`);
  }
  const state = {};
  // Even a legacy record claiming opt-in gets purged and ignored.
  state.onboarding = { 'g:quiet': { joinedAt: T0, stage: 'new', optInDm: true, lastTouchAt: 0 } };
  const step = onboardingStep(state, { guildId: 'g', userId: 'quiet', joinedAt: T0, now: T0 + DAY });
  assert.equal(step.channel, 'server');
  assert.equal('dmAllowed' in step, false);
  assert.equal('optInDm' in state.onboarding['g:quiet'], false);
  const rows = inactiveMembers(state, {
    guildId: 'g', now: T0 + 30 * DAY,
    lastSeenMap: {
      quiet: T0,
      ghost: T0 + DAY,
      active: T0 + 29 * DAY // not inactive
    }
  });
  assert.deepEqual(rows.map((r) => r.userId), ['quiet', 'ghost']);
  assert.ok(rows.every((r) => r.channel === 'server' && !('dmAllowed' in r)));
  assert.ok(rows.every((r) => r.daysInactive >= 7 && r.line.length > 0));
  // Map input + {lastSeen} objects work too.
  const viaMap = inactiveMembers(state, {
    guildId: 'g', now: T0 + 30 * DAY,
    lastSeenMap: new Map([['x', { lastSeen: T0, name: 'xena' }]])
  });
  assert.equal(viaMap[0].userId, 'x');
  assert.match(viaMap[0].line, /xena/);
});

test('milestones: members, messages, anniversaries', () => {
  const hits = milestoneCheck({ memberCount: 250, prevCount: 240, now: T0 });
  assert.deepEqual(hits.map((h) => h.threshold), [250]);
  assert.match(hits[0].line, /250 members/);
  assert.deepEqual(milestoneCheck({ memberCount: 240, prevCount: 240, now: T0 }), []);
  // Jumping two thresholds celebrates both.
  assert.equal(milestoneCheck({ memberCount: 600, prevCount: 90, now: T0 }).length, 3);
  const msgs = milestoneCheck({ messageCount: 10000, prevMessageCount: 9990, now: T0 });
  assert.equal(msgs[0].kind, 'messages');
  const ann = milestoneCheck({ serverAgeDays: 366, prevAgeDays: 364, now: T0 });
  assert.equal(ann[0].kind, 'anniversary');
  assert.match(ann[0].line, /1 year/);
  const dated = milestoneCheck({
    anniversaries: [{ label: 'server birthday', at: T0 - 3600_000 }], now: T0
  });
  assert.match(dated[0].line, /server birthday/);
  assert.deepEqual(milestoneCheck({
    anniversaries: [{ label: 'old', at: T0 - 3 * DAY }], now: T0
  }), []);
});

test('forgetUser wipes progression + onboarding', () => {
  const state = {};
  recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 });
  onboardingStep(state, { guildId: 'g', userId: 'u', joinedAt: T0, now: T0 + DAY });
  recordActivity(state, { guildId: 'g', userId: 'other', source: 'chat', now: T0 });
  const r = forgetUser(state, 'g', 'u');
  assert.deepEqual(r, { progression: true, onboarding: true, removed: true });
  assert.equal(state.progression.users['g:u'], undefined);
  assert.equal(state.quests, undefined);
  assert.equal(state.onboarding['g:u'], undefined);
  assert.ok(state.progression.users['g:other']);
  assert.equal(forgetUser(state, 'g', 'u').removed, false);
});

test('bounds: prune caps every store, stats summarize', () => {
  const state = {};
  ensureProgressionState(state);
  for (let i = 0; i < 30; i++) {
    state.progression.users[`g:u${i}`] = { xp: i, updatedAt: T0 + i };
    state.onboarding[`g:u${i}`] = { joinedAt: T0 + i, stage: 'new', lastTouchAt: 0 };
  }
  const removed = pruneProgression(state, { maxUsers: 10, maxOnboarding: 10 });
  assert.equal(removed, 40);
  assert.equal(Object.keys(state.progression.users).length, 10);
  // Oldest evicted, newest kept.
  assert.ok(state.progression.users['g:u29']);
  assert.equal(state.progression.users['g:u0'], undefined);
  const stats = progressionStats(state);
  assert.equal(stats.users, 10);
  assert.equal(stats.enabled, true);
  assert.ok(stats.totalXp > 0);
  // Corrupt state repairs instead of throwing.
  const messy = { progression: { users: { 'g:x': { xp: 'lots', stats: null } } }, quests: { users: { 'g:x': {} } }, onboarding: null };
  ensureProgressionState(messy);
  assert.equal(profileCard(messy, { guildId: 'g', userId: 'x' }).xp, 0);
  assert.equal(messy.quests, undefined); // legacy store purged
});

test('no forbidden meter anywhere in the new files', () => {
  const banned = 'aur' + 'a';
  for (const f of ['../src/progression.js', './progression.test.js']) {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8').toLowerCase();
    assert.equal(text.includes(banned), false, f);
  }
});

test('copy stays dry: banned patterns absent from all exported text', () => {
  const state = {};
  recordActivity(state, { guildId: 'g', userId: 'u', source: 'packSurvive', now: T0 });
  const texts = [
    ...ACHIEVEMENTS.flatMap((a) => [a.id, a.name, a.desc]),
    ...TITLES.map((t) => t.title),
    ...Object.values(XP_AWARDS).map((a) => a.label),
    profileCard(state, { guildId: 'g', userId: 'u', name: 'sam', familiarity: 0.9 }).text,
    profileCard(state, { guildId: 'g', userId: 'ghost', name: 'new' }).text,
    levelUpLine(5),
    achievementLine(ACHIEVEMENTS[0]),
    ...milestoneCheck({
      memberCount: 1000, prevCount: 90, messageCount: 100000,
      prevMessageCount: 900, serverAgeDays: 800, prevAgeDays: 300, now: T0
    }).map((m) => m.line),
    ...inactiveMembers(state, {
      guildId: 'g', now: T0 + 30 * DAY,
      lastSeenMap: { a: T0, b: T0 + DAY, c: T0 + 2 * DAY }
    }).map((r) => r.line)
  ];
  // Every onboarding line, both variants per stage.
  for (const days of [1, 3, 7]) {
    for (let i = 0; i < 8; i++) {
      const s2 = {};
      const step = onboardingStep(s2, {
        guildId: 'g', userId: `u${i}`, joinedAt: T0, now: T0 + days * DAY,
        name: 'sam', rng: () => i / 8
      });
      if (step) texts.push(step.line);
      // Walk the same record to later stages too.
      markOnboardingTouch(s2, { guildId: 'g', userId: `u${i}`, now: T0 + days * DAY });
      const later = onboardingStep(s2, {
        guildId: 'g', userId: `u${i}`, joinedAt: T0, now: T0 + 30 * DAY,
        name: 'sam', rng: () => i / 8
      });
      if (later) texts.push(later.line);
    }
  }
  const banned = [
    /\bngl\b/i, /\bfr\b/i, /no cap/i, /locked in/i, /main character/i,
    /certified/i, /\byap/i, /grind/i, /demon/i, /\bera\b/i, /legend/i,
    /mythic/i, /royalty/i, /menace/i, /new blood/i, /pull up/i,
    /run it back/i, /unhinged/i, /whole chest/i, /miss you/i, /big brain/i,
    /built different/i, /\bquests?\b/i, /\bchallenges?\b/i,
    /bet you/i, /prove me wrong/i, /clock is ticking/i, /army is watching/i,
    /pick your fighter/i, /seat in vc/i, /warming up/i, /unbreakable/i,
    /clout heavy/i, /chatterbox/i, /night owl/i,
    /trendsetter/i, /welcome wagon/i, /show face/i, /get a w\b/i,
    /talk your talk/i, /democracy enjoyer/i, /philosopher/i, /greeter/i,
    /survived week one/i, /tell a friend/i, /never stop/i, /respect\b/i,
    /officially invited/i, /confidence only/i, /dont fold/i, /easy .* xp/i,
    /!/, /\b[A-Z]{3,}\b/
  ];
  for (const text of texts) {
    for (const pattern of banned) {
      assert.equal(pattern.test(text), false, `${pattern} in: ${text}`);
    }
    // No emoji spam: at most one pictograph per exported string.
    const emoji = text.match(/\p{Extended_Pictographic}/gu) ?? [];
    assert.ok(emoji.length <= 1, `emoji spam in: ${text}`);
  }
  // Badges: exactly one symbol each.
  for (const a of ACHIEVEMENTS) {
    assert.equal([...a.badge].filter((c) => /\p{Extended_Pictographic}/u.test(c)).length <= 1, true, a.id);
  }
  // The dry formatters, exactly.
  assert.equal(achievementLine(ACHIEVEMENTS[0]), 'achievement: first message. +10 clout.');
  assert.equal(levelUpLine(5), 'level 5.');
});

test('removed feature stays removed: no exports, state, or text', () => {
  for (const name of Object.keys(progression)) {
    assert.equal(/quest|challenge/i.test(name), false, `export: ${name}`);
  }
  const state = { quests: { users: { 'g:u': { daily: [] } } } };
  recordActivity(state, { guildId: 'g', userId: 'u', source: 'chat', now: T0 });
  checkIn(state, { guildId: 'g', userId: 'u', now: T0 });
  assert.equal(state.quests, undefined);
  assert.equal('questsCompleted' in state.progression.users['g:u'].stats, false);
  const texts = [
    ...ACHIEVEMENTS.flatMap((a) => [a.id, a.name, a.desc]),
    ...TITLES.map((t) => t.title),
    ...Object.values(XP_AWARDS).map((a) => a.label),
    profileCard(state, { guildId: 'g', userId: 'u', name: 'sam' }).text
  ];
  for (const text of texts) {
    assert.equal(/\bquests?\b|\bchallenges?\b/i.test(text), false, text);
  }
});
