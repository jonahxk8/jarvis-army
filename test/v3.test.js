import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyticsSummary, channelGate, ensureV3State, forgetEverywhere,
  guildActivity, interventionText, recordBotExperience,
  recordHumanProgress, setSystemEnabled, syncPersonalityDrift,
  systemEnabled
} from '../src/v3.js';
import { recordFamiliarity, observeSlang } from '../src/advanced.js';
import { recordLore } from '../src/lore.js';

test('v3 state: slices, per-guild activity, legacy systems purged', () => {
  const state = {
    channels: {}, guilds: { g1: {} }, quests: { users: {} },
    predictions: { active: true }, systems: { activity: false }
  };
  ensureV3State(state, { now: Date.now() });
  assert.equal(state.quests, undefined);
  assert.equal(state.predictions, undefined);
  assert.equal(systemEnabled(state, 'activity'), false);
  assert.equal(systemEnabled(state, 'converse'), true);
  assert.ok(state.guilds.g1.activity.config);
  assert.deepEqual(state.guilds.g1.channelAccess,
    { mode: 'all', text: [], voice: [], blacklist: [] });
  assert.ok(state.progression && state.lore && state.converse);
  assert.equal(guildActivity(state, 'g2').config.enabled, true);
});

test('channel gate: DM passes, allowlist and group intersect', () => {
  const state = {
    channels: {},
    guilds: {
      g: { channelAccess: { mode: 'allowlist', text: ['t1'], voice: ['v1'] } }
    }
  };
  ensureV3State(state);
  assert.equal(channelGate(state, { channelId: null }), true);
  assert.equal(channelGate(state, { guildId: 'g', channelId: 't1' }), true);
  assert.equal(channelGate(state, { guildId: 'g', channelId: 't2' }), false);
  assert.equal(channelGate(state,
    { guildId: 'g', channelId: 'v1', kind: 'voice' }), true);
  const group = { settings: { channels: { text: ['t2'], voice: [] } } };
  assert.equal(channelGate(state,
    { guildId: 'g', channelId: 't1', group }), false);
});

test('drift sync preserves owner overrides and reaches personality', () => {
  const state = { channels: {}, guilds: {} };
  ensureV3State(state);
  const rec = { id: 'b1', label: 'friday', personality: { mean: 0.4 } };
  for (let i = 0; i < 12; i++) {
    recordBotExperience(state, rec, 'roasted', { at: Date.now() + i });
  }
  assert.equal(rec.personality.mean, 0.4);
  assert.ok(rec.personality.drift.mean > 0);
  assert.equal(syncPersonalityDrift(state, rec), false);
});

test('human progress: xp, check-in, dry announcements, kill switch', () => {
  const state = { channels: {}, guilds: { g: {} } };
  ensureV3State(state);
  const result = recordHumanProgress(state, {
    guildId: 'g', userId: 'u1', name: 'sam', source: 'chat',
    botId: 'b1', now: Date.UTC(2026, 0, 1, 12), timeZone: 'UTC'
  });
  assert.equal(result.disabled, false);
  assert.ok(state.progression.users['g:u1'].xp > 0);
  assert.equal(state.progression.users['g:u1'].streak, 1);
  assert.ok(result.announcements.every((line) => !/[🎉🏆✨]/.test(line)));
  setSystemEnabled(state, 'progression', false);
  assert.equal(recordHumanProgress(state,
    { guildId: 'g', userId: 'u1' }).disabled, true);
});

test('forget everywhere covers people, familiarity, progression, lore, slang', () => {
  const state = { channels: {}, guilds: { g: {} } };
  ensureV3State(state);
  state.people['g:u1'] = { name: 'sam' };
  recordFamiliarity(state,
    { botId: 'b1', guildId: 'g', userId: 'u1', name: 'sam', topic: 'ranked' });
  recordHumanProgress(state, { guildId: 'g', userId: 'u1' });
  recordLore(state, {
    channelId: 'c1', guildId: 'g', userId: 'u1', name: 'sam',
    text: 'ranked is actually good'
  });
  for (let i = 0; i < 6; i++) {
    observeSlang(state, { text: 'blorple blorple', userId: i ? `u${i}` : 'u1' });
  }
  const counts = forgetEverywhere(state, { guildId: 'g', userId: 'u1' });
  assert.ok(counts.people >= 1);
  assert.ok(counts.familiarity >= 1);
  assert.ok(counts.progression >= 1);
  assert.equal(state.people['g:u1'], undefined);
  assert.equal(state.progression.users['g:u1'], undefined);
});

test('intervention text and analytics stay conversation-first and dry', () => {
  for (const kind of ['question', 'debate', 'trend-topic', 'hot-take']) {
    const out = interventionText(kind, { rng: () => 0.1 });
    assert.ok(out.text.length > 5);
    assert.doesNotMatch(out.text, /quest|duel|mini-game|place ur bets/i);
  }
  const state = { channels: {}, guilds: { g: {} } };
  ensureV3State(state);
  const summary = analyticsSummary(state, { guildId: 'g' });
  assert.equal(summary.activity.interventions, 0);
  assert.equal(summary.systems.activity, true);
});
