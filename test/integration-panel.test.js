// Integration panel tests: new categories/pages (channels,
// personality/slang/relationships, activity/events, progression,
// systems), group leader/channels, JTC group preservation, and
// preset systems/activity/progression bundles + snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPreset, createGroup, getGroup, saveCustomPreset, snapshotPreset
} from '../src/config.js';
import {
  CATEGORIES, buildPanelView, handlePanelAction
} from '../src/panel.js';
import { recordBotInteraction, setMood } from '../src/advanced.js';

function setup() {
  const records = [
    { id: 'b1', label: 'friday', displayName: 'Big Friday', aliases: [], pitch: 1 },
    { id: 'b2', label: 'edith', displayName: null, aliases: [], pitch: 1 },
    { id: 'b3', label: 'jarvis', displayName: null, aliases: [], pitch: 1 }
  ];
  const state = {
    channels: { c1: { vibe: 'normal' }, c2: {} },
    guilds: {
      g1: {
        welcome: { enabled: true, channelId: '888' },
        jtc: { channelId: '999', min: 2, max: 6, groupName: 'squad' },
        autoJoin: { channelId: '777', min: 3, max: 8 },
        channelAccess: { mode: 'all', text: [], voice: [] },
        activity: {
          totals: { tried: 10, replies: 14, outcomes: 8 },
          effectiveness: {
            question: {
              tried: 6, outcomes: 5, replies: 9, replyEvents: 4,
              lastAt: 1, lastReplyAt: 1
            },
            roast: {
              tried: 4, outcomes: 3, replies: 1, replyEvents: 1,
              lastAt: 1, lastReplyAt: 1
            }
          }
        }
      }
    },
    presenceEnabled: true, sleepEnabled: true, chatSpeed: 1, trends: [],
    systems: { converse: false },
    slang: {
      candidates: {
        'purple monkey': { count: 7, speakers: ['u1', 'u2', 'u3'], firstAt: 1, lastAt: 2 },
        'velvet hammer': { count: 6, speakers: ['u1', 'u2', 'u4'], firstAt: 1, lastAt: 2 }
      },
      approved: ['run it back'],
      rejected: []
    },
    progression: {
      enabled: true,
      users: {
        'g1:111': { xp: 900, level: 4, clout: 10, updatedAt: Date.now(), lastSeenAt: Date.now() },
        'g1:222': { xp: 100, level: 2, clout: 1, updatedAt: 1, lastSeenAt: 1 }
      }
    },
    onboarding: { 'g1:333': { stage: 'new', joinedAt: Date.now(), lastTouchAt: 0 } }
  };
  createGroup(state, 'squad', ['friday', 'edith'], records, { guildId: 'g1' });
  const ctx = {
    state, channelId: 'c1', guildId: 'g1', page: 'main',
    records, liveIds: new Set(['b1', 'b2']),
    extras: { engine: 'local slang', inVoice: 1 }
  };
  const act = (id, values = []) => {
    const out = handlePanelAction(ctx, id, values);
    ctx.page = out.page;
    return out;
  };
  return { state, records, ctx, act };
}

const fieldText = (view) => view.fields
  .map((f) => `${f.name}: ${f.value}`).join('\n');
const allIds = (view) => view.rows.flat().map((c) => c.id);

function assertLimits(view, page) {
  assert.ok(view.rows.length <= 5, `${page}: ${view.rows.length} rows`);
  assert.ok(view.fields.length <= 25, `${page}: fields`);
  for (const row of view.rows) {
    assert.ok(row.length <= 5, `${page}: row size ${row.length}`);
    assert.ok(row.length >= 1, `${page}: empty row`);
    for (const comp of row) {
      assert.ok(comp.id.startsWith('cfg:'), `${page}: id ${comp.id}`);
      if (comp.type === 'button') assert.ok(comp.label.length <= 80, `${page}: label`);
      if (comp.type === 'select') {
        assert.ok(comp.options.length <= 25, `${page}: options`);
        assert.ok(comp.options.length >= 1, `${page}: empty select`);
        assert.ok(comp.placeholder.length <= 150, `${page}: placeholder`);
        for (const o of comp.options) {
          assert.ok(String(o.label).length <= 100, `${page}: option label`);
          assert.ok(String(o.value).length <= 100, `${page}: option value`);
        }
      }
    }
  }
}

test('categories include the new pages; every page fits Discord limits', () => {
  const { ctx, act } = setup();
  const values = CATEGORIES.map(([v]) => v);
  for (const v of ['channels', 'personality', 'activity', 'progression', 'systems']) {
    assert.ok(values.includes(v), `category ${v}`);
  }
  const pages = [
    'main', 'chat', 'channels', 'channels:remove', 'voice',
    'personality', 'personality:b1', 'personality:b1:style',
    'personality:b1:voice', 'slang', 'relationships',
    'relationships:b1', 'activity', 'activity:events',
    'progression', 'systems', 'presence', 'welcome', 'pack',
    'automation', 'groups', 'group:squad', 'group:squad:channels',
    'presets', 'pool'
  ];
  for (const page of pages) {
    const view = buildPanelView({ ...ctx, page }, page);
    assert.equal(view.page, page, `${page} page id`);
    assertLimits(view, page);
  }
  // Category select navigates to every category.
  for (const v of values) {
    const out = act('cfg:page', [v]);
    assert.equal(out.page, v, `category ${v}`);
    assertLimits(out.view, v);
  }
  // Main summary: allowlist mode, systems off, activity best, engine.
  ctx.state.guilds.g1.channelAccess = { mode: 'allowlist', text: ['c1'], voice: [] };
  const main = buildPanelView({ ...ctx, page: 'main' }, 'main');
  assert.match(main.description, /allowlist \(1 text \/ 0 voice\)/);
  assert.match(main.description, /systems off: converse/);
  assert.match(main.description, /activity best: question/);
  assert.match(main.description, /engine: local slang/);
  // Chat/welcome warn when their channel is outside the allowlist.
  const chat = buildPanelView({ ...ctx, page: 'chat', channelId: 'nope' }, 'chat');
  assert.match(fieldText(chat), /not in the text allowlist/);
  const welcome = buildPanelView({ ...ctx, page: 'welcome' }, 'welcome');
  assert.match(fieldText(welcome), /welcome channel <#888> is not in the text allowlist/);
});

test('channels page: mode, add, remove, clear, conflicts, DM notice', () => {
  const { state, ctx, act } = setup();
  let out = act('cfg:page', ['channels']);
  assert.equal(out.page, 'channels');

  out = act('cfg:channels:mode');
  assert.equal(state.guilds.g1.channelAccess.mode, 'allowlist');
  assert.deepEqual(out.effects, ['channelsChanged', 'refresh']);
  assert.match(out.notice, /nothing allowed/);
  // JTC lobby + welcome channel are outside the empty allowlist.
  assert.match(fieldText(out.view), /jtc lobby <#999>/);
  assert.match(fieldText(out.view), /welcome channel <#888>/);

  out = act('cfg:channels:add:text', ['111']);
  assert.deepEqual(state.guilds.g1.channelAccess.text, ['111']);
  assert.ok(out.effects.includes('channelsChanged'));
  out = act('cfg:channels:add:voice', ['222']);
  assert.deepEqual(state.guilds.g1.channelAccess.voice, ['222']);
  assert.ok(allIds(out.view).includes('cfg:channels:remove'));

  out = act('cfg:channels:remove', ['text:111']);
  assert.deepEqual(state.guilds.g1.channelAccess.text, []);
  assert.equal(out.page, 'channels');

  out = act('cfg:page:channels:remove');
  assert.equal(out.page, 'channels:remove');
  assert.ok(allIds(out.view).includes('cfg:channels:remove:voice'));
  out = act('cfg:channels:remove:voice', ['222']);
  assert.deepEqual(state.guilds.g1.channelAccess.voice, []);
  assert.equal(out.page, 'channels:remove');

  act('cfg:channels:add:text', ['111']);
  out = act('cfg:channels:clear');
  assert.deepEqual(state.guilds.g1.channelAccess,
    { mode: 'allowlist', text: [], voice: [], blacklist: [] }); // mode kept
  out = act('cfg:channels:mode');
  assert.equal(state.guilds.g1.channelAccess.mode, 'all');

  // DM: notice view + action is a dry no-op.
  const dm = { ...ctx, guildId: null, channelId: null, page: 'channels' };
  const dmView = buildPanelView(dm, 'channels');
  assert.match(dmView.description, /per-server/);
  const dmOut = handlePanelAction(dm, 'cfg:channels:mode');
  assert.match(dmOut.notice, /per-server/);
  assert.deepEqual(dmOut.effects, []);
});

test('personality page: bot, archetype, trait, style, reroll', () => {
  const { state, records, ctx, act } = setup();
  setMood(state, 'b1', 'salty', { intensity: 0.8 });
  recordBotInteraction(state, 'b1', 'b2', 'roasted');
  state.personalityDrift = { b1: { mean: 0.1 } };

  let out = act('cfg:page', ['personality']);
  assert.equal(out.page, 'personality');
  out = act('cfg:personality:open', ['b1']);
  assert.equal(out.page, 'personality:b1');
  assert.match(out.view.description, /slang \d+%/);
  assert.match(fieldText(out.view), /Mood \/ goal: salty/);
  assert.match(fieldText(out.view), /goal:/);
  assert.match(fieldText(out.view), /Drift: mean \+0\.10/);
  assert.match(fieldText(out.view), /Rivals: edith/);
  assert.ok(allIds(out.view).includes('cfg:personality:trait:b1'));
  const traitSelect = out.view.rows.flat()
    .find((c) => c.id === 'cfg:personality:trait:b1');
  assert.equal(traitSelect.options.length, 18); // 6 traits x low/med/high

  out = act('cfg:personality:archetype:b1', ['dry']);
  assert.equal(records[0].personality.archetype, 'dry');
  assert.deepEqual(out.effects, ['personalityChanged:b1']);
  assert.equal(out.page, 'personality:b1');

  out = act('cfg:personality:trait:b1', ['mean:high']);
  assert.equal(records[0].personality.mean, 0.85);
  assert.deepEqual(out.effects, ['personalityChanged:b1']);
  out = act('cfg:personality:trait:b1', ['emoji:low']);
  assert.equal(records[0].personality.emoji, 0);

  out = act('cfg:page:personality:b1:style');
  assert.equal(out.page, 'personality:b1:style');
  out = act('cfg:personality:style:b1:typing', ['terse']);
  assert.equal(records[0].personality.typing, 'terse');
  assert.equal(out.page, 'personality:b1:style');
  assert.deepEqual(out.effects, ['personalityChanged:b1']);

  out = act('cfg:personality:reroll:b1');
  assert.notEqual(records[0].personality.archetype, 'dry');
  assert.equal(state.personalityDrift.b1, undefined); // drift cleared
  assert.deepEqual(out.effects, ['personalityChanged:b1']);

  out = act('cfg:personality:open', ['nope']);
  assert.equal(out.page, 'personality');
  assert.match(out.notice, /not in the pool/);
  // ctx.page carries the selected bot into a plain personality build.
  const kept = buildPanelView({ ...ctx, page: 'personality:b2' }, 'personality');
  assert.equal(kept.page, 'personality:b2');
});

test('slang candidates: approve/reject selects and top buttons', () => {
  const { state, act } = setup();
  let out = act('cfg:page:slang');
  assert.equal(out.page, 'slang');
  assert.match(fieldText(out.view), /purple monkey/);
  assert.match(fieldText(out.view), /Approved: run it back/);
  assert.ok(allIds(out.view).includes('cfg:slang:approve'));
  assert.ok(allIds(out.view).includes('cfg:slang:reject'));

  out = act('cfg:slang:approve', ['purple monkey']);
  assert.deepEqual(out.effects, ['slangChanged']);
  assert.ok(state.slang.approved.includes('purple monkey'));
  assert.equal(state.slang.candidates['purple monkey'], undefined);

  out = act('cfg:slang:rejectTop');
  assert.deepEqual(out.effects, ['slangChanged']);
  assert.ok(state.slang.rejected.includes('velvet hammer'));
  assert.equal(state.slang.candidates['velvet hammer'], undefined);

  out = act('cfg:slang:approveTop');
  assert.match(out.notice, /no slang candidates/);
  assert.deepEqual(out.effects, []);
});

test('activity page: toggles, intervention/event toggles, start/end', () => {
  const { state, ctx, act } = setup();
  const actState = () => state.guilds.g1.activity;
  let out = act('cfg:page', ['activity']);
  assert.match(fieldText(out.view), /tried 10 · replies 14 · reply rate/);
  assert.match(fieldText(out.view), /Best kind: question/);
  assert.match(fieldText(out.view), /Active event: none/);

  out = act('cfg:activity:tgl:scheduler');
  assert.equal(actState().config.scheduler.enabled, false);
  assert.deepEqual(out.effects, ['activityChanged']);
  act('cfg:activity:tgl:scheduler');
  assert.equal(actState().config.scheduler.enabled, true);
  act('cfg:activity:tgl:chaos');
  assert.equal(actState().config.chaosHour.enabled, false);
  act('cfg:activity:tgl:enabled');
  assert.equal(actState().config.enabled, false);
  act('cfg:activity:tgl:enabled');
  act('cfg:activity:tgl:events');
  assert.equal(actState().config.events.enabled, false);
  act('cfg:activity:tgl:events');
  assert.equal(actState().config.events.enabled, true);

  out = act('cfg:activity:intervention', ['roast']);
  assert.equal(actState().config.interventions.roast, false);
  assert.deepEqual(out.effects, ['activityChanged']);
  out = act('cfg:activity:eventToggle', ['trivia-night']);
  assert.equal(actState().events.config['trivia-night'].enabled, false);
  assert.deepEqual(out.effects, ['activityChanged']);

  out = act('cfg:page:activity:events');
  assert.equal(out.page, 'activity:events');
  // Disabled event type cannot start.
  out = act('cfg:activity:eventStart', ['trivia-night']);
  assert.deepEqual(out.effects, []);
  assert.match(out.notice, /is off/);
  out = act('cfg:activity:eventStart', ['daily-question']);
  assert.deepEqual(out.effects, ['eventStart:daily-question']);
  assert.equal(out.page, 'activity:events');

  actState().events.active = { type: 'daily-question', endsAt: Date.now() + 1000 };
  out = act('cfg:activity:eventStart', ['chaos-hour']);
  assert.deepEqual(out.effects, []);
  assert.match(out.notice, /already running/);
  out = act('cfg:activity:eventEnd');
  assert.deepEqual(out.effects, ['eventEnd']);

  const dm = { ...ctx, guildId: null, channelId: null, page: 'activity' };
  assert.match(buildPanelView(dm, 'activity').description, /per-server/);
  assert.match(handlePanelAction(dm, 'cfg:activity:tgl:enabled').notice,
    /per-server/);
});

test('progression + systems toggles stay in sync', () => {
  const { state, act } = setup();
  let out = act('cfg:page', ['progression']);
  assert.match(fieldText(out.view), /Leaderboard: 1\. <@111>/);
  assert.match(fieldText(out.view), /Onboarding: new 1/);
  assert.match(fieldText(out.view), /Inactive 7d\+: 1/);

  out = act('cfg:progression:tgl');
  assert.equal(state.progression.enabled, false);
  assert.equal(state.systems.progression, false);
  assert.deepEqual(out.effects, ['progressionChanged']);
  assert.equal(out.page, 'progression');

  out = act('cfg:page', ['systems']);
  assert.match(fieldText(out.view), /Off: converse, progression/);
  assert.match(fieldText(out.view), /Advanced:/);
  assert.match(fieldText(out.view), /Lore: channels/);
  const killButtons = out.view.rows[1].concat(out.view.rows[2]);
  assert.equal(killButtons.length, 10); // two rows of five

  out = act('cfg:systems:tgl:progression');
  assert.equal(state.systems.progression, true);
  assert.equal(state.progression.enabled, true);
  assert.deepEqual(out.effects, ['systemsChanged', 'refresh']);

  out = act('cfg:systems:tgl:converse');
  assert.equal(state.systems.converse, true);
  act('cfg:systems:tgl:activity');
  assert.equal(state.systems.activity, false);
  out = act('cfg:systems:allOn');
  // Every kill switch on — but shareAiKey (default off, explicit
  // opt-in only) must never be flipped by "all on".
  assert.ok(Object.entries(state.systems)
    .every(([k, v]) => k === 'shareAiKey' ? v === false : Boolean(v)));
  assert.equal(state.progression.enabled, true);
});

test('group leader + channel restrictions', () => {
  const { state, act } = setup();
  let out = act('cfg:group:open', ['squad']);
  assert.equal(out.page, 'group:squad');
  assert.match(fieldText(out.view), /Leader: Big Friday/);
  assert.ok(allIds(out.view).includes('cfg:gleader:squad'));

  out = act('cfg:gleader:squad', ['b2']);
  assert.equal(getGroup(state, 'squad').leaderId, 'b2');
  assert.deepEqual(out.effects, ['refresh']);
  assert.match(fieldText(out.view), /Leader: edith/);
  out = act('cfg:gleader:squad', ['b3']); // not a member
  assert.match(out.notice, /not in group/);
  assert.equal(getGroup(state, 'squad').leaderId, 'b2');

  out = act('cfg:page:group:squad:channels');
  assert.equal(out.page, 'group:squad:channels');
  out = act('cfg:gchannels:squad:text', ['111']);
  assert.deepEqual(getGroup(state, 'squad').settings.channels.text, ['111']);
  assert.deepEqual(out.effects, ['channelsChanged', 'refresh']);
  out = act('cfg:gchannels:squad:voice', ['222']);
  assert.deepEqual(getGroup(state, 'squad').settings.channels.voice, ['222']);
  out = act('cfg:gchan:squad:vc', ['333']);
  assert.equal(getGroup(state, 'squad').settings.vcChannelId, '333');
  assert.equal(out.page, 'group:squad:channels');

  // Restriction outside the guild allowlist is flagged.
  state.guilds.g1.channelAccess = { mode: 'allowlist', text: [], voice: ['222'] };
  out = act('cfg:page:group:squad:channels');
  assert.match(fieldText(out.view), /restricted text <#111> is not in the guild allowlist/);

  out = act('cfg:gchannels:squad:clear');
  assert.deepEqual(getGroup(state, 'squad').settings.channels,
    { text: [], voice: [] });
  assert.deepEqual(out.effects, ['channelsChanged', 'refresh']);
});

test('voice page: JTC group select preserves lobby/min/max', () => {
  const { state, act } = setup();
  let out = act('cfg:page', ['voice']);
  assert.match(fieldText(out.view), /JTC group: squad · leader Big Friday/);
  assert.ok(allIds(out.view).includes('cfg:voice:jtcGroup'));

  // Changing the lobby keeps groupName + min/max.
  out = act('cfg:voice:jtc', ['666']);
  assert.deepEqual(state.guilds.g1.jtc,
    { channelId: '666', min: 2, max: 6, groupName: 'squad' });
  assert.ok(out.effects.includes('channelsChanged'));

  out = act('cfg:voice:jtcGroup', ['none']);
  assert.deepEqual(state.guilds.g1.jtc, { channelId: '666', min: 2, max: 6 });
  out = act('cfg:voice:jtcGroup', ['squad']);
  assert.equal(state.guilds.g1.jtc.groupName, 'squad');
  assert.equal(state.guilds.g1.jtc.channelId, '666');

  // Allowlist conflict warning for the lobby.
  state.guilds.g1.channelAccess = { mode: 'allowlist', text: [], voice: [] };
  out = act('cfg:page', ['voice']);
  assert.match(fieldText(out.view), /jtc lobby <#666> is not in the voice allowlist/);
});

test('presets: systems/activity/progression bundles by scope', () => {
  const { state, ctx } = setup();
  const guildAct = () => state.guilds.g1.activity;

  // Channel scope never flips systems/activity.
  let result = applyPreset(state, 'ghost', 'channel', { channelId: 'c1' });
  assert.equal(result.ok, true);
  assert.equal(state.systems.activity, undefined);
  assert.equal(state.channels.c1.speakReplies, false);

  // Global ghost: activity/events/converse/retention off everywhere.
  result = applyPreset(state, 'ghost', 'global',
    { channelId: 'c1', guildId: 'g1' });
  assert.equal(result.ok, true);
  for (const key of ['activity', 'events', 'converse', 'retention']) {
    assert.equal(state.systems[key], false, `ghost ${key}`);
  }
  assert.equal(guildAct().config.enabled, false);
  assert.equal(guildAct().config.scheduler.enabled, false);
  assert.ok(Object.values(guildAct().config.interventions)
    .every((v) => v === false));
  assert.ok(Object.values(guildAct().events.config)
    .every((v) => v.enabled === false));
  assert.equal(guildAct().config.chaosHour.enabled, false);
  assert.equal(state.progression.enabled, true);

  // Raid also quiets spoken replies; vc-party turns them on.
  applyPreset(state, 'raid', 'global', { channelId: 'c1', guildId: 'g1' });
  assert.equal(state.channels.c1.speakReplies, false);
  assert.equal(state.systems.slangLearning, false);
  applyPreset(state, 'vc-party', 'global', { channelId: 'c1', guildId: 'g1' });
  assert.equal(state.channels.c1.speakReplies, true);
  assert.equal(state.systems.voiceLife, true);

  // Dead-chat / auto turn the proactive systems back on.
  applyPreset(state, 'ghost', 'global', { channelId: 'c1', guildId: 'g1' });
  applyPreset(state, 'dead-chat', 'global', { channelId: 'c1', guildId: 'g1' });
  for (const key of ['activity', 'events', 'converse', 'retention']) {
    assert.equal(state.systems[key], true, `dead-chat ${key}`);
  }
  assert.equal(guildAct().config.enabled, true);
  assert.ok(Object.values(guildAct().events.config)
    .every((v) => v.enabled === true));

  // Chaotic: chaos hour on. Sleepy: slower banter, events off.
  applyPreset(state, 'chaotic', 'global', { channelId: 'c1', guildId: 'g1' });
  assert.equal(guildAct().config.chaosHour.enabled, true);
  applyPreset(state, 'sleepy', 'global', { channelId: 'c1', guildId: 'g1' });
  assert.equal(state.automation.banterScale, 0.4);
  assert.equal(state.systems.events, false);
  assert.equal(guildAct().config.events.enabled, false);
  assert.equal(guildAct().config.enabled, true);
  assert.equal(guildAct().config.interventions.question, true);
  assert.equal(guildAct().config.interventions.roast, false);

  // Group scope never flips global systems.
  applyPreset(state, 'ghost', 'global', { channelId: 'c1', guildId: 'g1' });
  const before = { ...state.systems };
  result = applyPreset(state, 'auto', 'group', { groupName: 'squad' });
  assert.equal(result.ok, true);
  assert.deepEqual(state.systems, before);
  assert.equal(getGroup(state, 'squad').automation.autoBanter, true);
  void ctx;
});

test('custom preset snapshot round-trips systems/activity/progression', () => {
  const { state } = setup();
  buildPanelView({ state, channelId: 'c1', guildId: 'g1', records: [] }, 'main');
  state.systems.converse = false;
  state.systems.progression = false;
  state.progression.enabled = false;
  state.guilds.g1.activity.config.interventions.roast = false;
  state.guilds.g1.activity.config.chaosHour.enabled = false;
  state.guilds.g1.activity.events.config['trivia-night'].enabled = false;
  state.channels.c1.speakReplies = true;

  const snap = snapshotPreset(state, { channelId: 'c1', guildId: 'g1' });
  assert.equal(snap.systems.converse, false);
  assert.equal(snap.activity.config.interventions.roast, false);
  assert.equal(snap.activity.events['trivia-night'], false);
  assert.deepEqual(snap.progression, { enabled: false });
  assert.equal(snap.channel.speakReplies, true);

  assert.equal(saveCustomPreset(state, 'mine',
    { channelId: 'c1', guildId: 'g1' }).ok, true);
  applyPreset(state, 'auto', 'global', { channelId: 'c1', guildId: 'g1' });
  assert.equal(state.systems.converse, true);
  assert.equal(state.progression.enabled, true);
  assert.equal(state.guilds.g1.activity.config.interventions.roast, true);

  const result = applyPreset(state, 'mine', 'global',
    { channelId: 'c1', guildId: 'g1' });
  assert.equal(result.ok, true);
  assert.ok(result.applied.includes('systems'));
  assert.ok(result.applied.includes('activity'));
  assert.ok(result.applied.includes('progression'));
  assert.equal(state.systems.converse, false);
  assert.equal(state.systems.progression, false);
  assert.equal(state.progression.enabled, false);
  assert.equal(state.guilds.g1.activity.config.interventions.roast, false);
  assert.equal(state.guilds.g1.activity.events.config['trivia-night'].enabled, false);
  assert.equal(state.channels.c1.speakReplies, true);
});

test('robust: unknown actions, missing guild/records, bad pages', () => {
  const { ctx, act } = setup();
  let out = act('cfg:bogus:thing');
  assert.match(out.notice, /unknown panel action/);
  assertLimits(out.view, out.page);
  out = act('not-a-panel-id');
  assert.deepEqual(out.effects, []);
  assert.equal(buildPanelView(ctx, 'no-such-page').page, 'main');
  assert.equal(buildPanelView(ctx, 'group:nope').page, 'groups');
  assert.equal(buildPanelView(ctx, 'personality:nope').page, 'personality');
  assert.equal(buildPanelView({}, 'systems').page, 'systems');
  assert.equal(buildPanelView(null, 'main').page, 'main');
  out = handlePanelAction({ state: {}, records: [] },
    'cfg:personality:reroll:b1');
  assert.match(out.notice, /not in the pool/);
  out = handlePanelAction({ state: {}, guildId: null, page: 'systems' },
    'cfg:systems:tgl:bogus');
  assert.match(out.notice, /unknown systems action/);
});

test('per-bot TTS voice: preset, pitch/rate, speak replies, pitch sync', async () => {
  const { voiceProfileFor } = await import('../src/voice-profile.js');
  const { state, records, act } = setup();

  let out = act('cfg:page:personality:b1:voice');
  assert.equal(out.page, 'personality:b1:voice');
  assertLimits(out.view, out.page);
  assert.match(out.view.description, /pitch \d\.\d\d, rate/);
  assert.match(fieldText(out.view), /Speak replies: off in <#c1>/);
  for (const id of ['cfg:voice:open', 'cfg:voice:preset:b1',
    'cfg:voice:pitch:b1', 'cfg:voice:rate:b1', 'cfg:voice:speak:b1']) {
    assert.ok(allIds(out.view).includes(id), id);
  }
  const presetSelect = out.view.rows.flat()
    .find((c) => c.id === 'cfg:voice:preset:b1');
  assert.ok(presetSelect.options.some((o) => o.value === 'deep'));

  out = act('cfg:voice:open', ['b2']);
  assert.equal(out.page, 'personality:b2:voice');
  out = act('cfg:voice:open', ['b1']);
  assert.equal(out.page, 'personality:b1:voice');

  out = act('cfg:voice:preset:b1', ['deep']);
  assert.equal(records[0].voice.preset, 'deep');
  assert.equal(records[0].pitch, voiceProfileFor(records[0]).pitch);
  assert.equal(records[0].pitch, 0.72);
  assert.deepEqual(out.effects, ['voiceChanged:b1', 'refresh']);
  assert.equal(out.page, 'personality:b1:voice');

  out = act('cfg:voice:pitch:b1', ['high']);
  assert.equal(records[0].voice.pitch, 1.25);
  assert.equal(records[0].pitch, 1.25); // legacy pitch synced
  assert.deepEqual(out.effects, ['voiceChanged:b1', 'refresh']);
  out = act('cfg:voice:rate:b1', ['low']);
  assert.equal(records[0].voice.rate, 0.85);
  assert.equal(records[0].voice.preset, 'deep'); // tweaks keep preset
  out = act('cfg:voice:pitch:b1', ['normal']);
  assert.equal(records[0].pitch, 1);

  // Speak-replies is a per-channel setting, default off.
  assert.equal(state.channels.c1.speakReplies, undefined);
  out = act('cfg:voice:speak:b1');
  assert.equal(state.channels.c1.speakReplies, true);
  assert.deepEqual(out.effects, ['voiceChanged:b1', 'refresh']);
  assert.match(fieldText(out.view), /Speak replies: on in <#c1>/);
  out = act('cfg:voice:speak:b1');
  assert.equal(state.channels.c1.speakReplies, false);

  // Chat page toggle drives the same channel setting.
  act('cfg:page', ['chat']);
  out = act('cfg:tgl:speakReplies');
  assert.equal(state.channels.c1.speakReplies, true);
  assert.equal(out.page, 'chat');

  out = act('cfg:voice:preset:nope', ['deep']);
  assert.match(out.notice, /not in the pool/);
  assert.deepEqual(out.effects, []);
});
