// Stay-in-VC after external move (v3.7.8): a mod dragging a bot
// to another VC retargets tracked state/ears/joinConfig and the
// bot stays — no leave/rejoin loop. Only explicit disconnect,
// unapproved server, or disallowed destination ends the stay.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const {
  claimRejoin, connections, currentVoiceChannel, currentVoiceGuild,
  hasVoiceConnection, inVoiceGrace, lastVcLeave, leave,
  noteExternalVoiceMove, noteSummoned, rejoinDecision,
  summonedIntent, voiceKey, voiceMoveDecision, voiceSlotsOf
} = await import('../src/voice.js');
import {
  adoptExternalTemp, externalTemps, jtcDecision, jtcTemps,
  looksLikeExternalTemp
} from '../src/jtc.js';

const fakeBot = (id, guildId, channelId) => {
  const client = { user: { id } };
  const conn = {
    joinConfig: { guildId, channelId },
    rejoins: [],
    destroyed: false,
    rejoin(opts) { this.rejoins.push(opts); },
    destroy() { this.destroyed = true; }
  };
  connections.set(voiceKey(id, guildId), conn);
  return { client, conn };
};

test('voiceMoveDecision: stay is default, gates leave', () => {
  assert.deepEqual(voiceMoveDecision({
    trackedGuildId: 'g1', trackedChannelId: 'a', guildId: 'g1',
    oldChannelId: 'a', newChannelId: 'b'
  }), { action: 'stay', reason: 'moved' });
  assert.equal(voiceMoveDecision({
    trackedChannelId: 'a', oldChannelId: 'a', newChannelId: 'a',
    guildId: 'g1', trackedGuildId: 'g1'
  }).action, 'none');
  assert.deepEqual(voiceMoveDecision({
    trackedChannelId: 'a', oldChannelId: 'a', newChannelId: null
  }), { action: 'disconnected', reason: 'removed-from-voice' });
  assert.equal(voiceMoveDecision({
    trackedChannelId: 'a', newChannelId: 'b', approved: false
  }).action, 'leave');
  assert.equal(voiceMoveDecision({
    trackedChannelId: 'a', newChannelId: 'b', allowed: false
  }).action, 'leave');
  assert.equal(voiceMoveDecision({}).action, 'none');
});

test('moved bot stays: tracked + joinConfig + rejoin follow', () => {
  const { client, conn } = fakeBot('bot-move-1', 'g1', 'temp1');
  const d = noteExternalVoiceMove(client, {
    guildId: 'g1', oldChannelId: 'temp1', newChannelId: 'vc2'
  });
  assert.equal(d.action, 'stay');
  assert.equal(d.fromChannelId, 'temp1');
  assert.equal(currentVoiceChannel(client), 'vc2');
  assert.equal(currentVoiceGuild(client), 'g1');
  assert.equal(conn.joinConfig.channelId, 'vc2');
  assert.equal(conn.destroyed, false);
  assert.deepEqual(conn.rejoins.map((r) => r.channelId), ['vc2']);
  // Repeat event for the same channel: no-op, no second rejoin.
  const again = noteExternalVoiceMove(client, {
    guildId: 'g1', oldChannelId: 'temp1', newChannelId: 'vc2'
  });
  assert.equal(again.action, 'none');
  assert.equal(conn.rejoins.length, 1);
  leave(client);
  assert.equal(currentVoiceChannel(client), null);
});

test('moved into a JTC temp stays; temp cleanup spares moved bots', () => {
  const { client, conn } = fakeBot('bot-move-2', 'g1', 'vc9');
  jtcTemps.set('tempX', {
    channelId: 'tempX', guildId: 'g1', ownerId: 'u1', botIds: []
  });
  try {
    const d = noteExternalVoiceMove(client, {
      guildId: 'g1', oldChannelId: 'vc9', newChannelId: 'tempX'
    });
    assert.equal(d.action, 'stay');
    assert.equal(currentVoiceChannel(client), 'tempX');
    assert.equal(conn.destroyed, false);
    // Human leaves temp, bot already moved out by a mod: cleanup
    // decision still fires for the channel, and the runtime only
    // leaves bots still tracked inside it (commands.js guard).
    noteExternalVoiceMove(client, {
      guildId: 'g1', oldChannelId: 'tempX', newChannelId: 'vc3'
    });
    const decision = jtcDecision({
      config: { channelId: 'lobby', min: 3, max: 5 },
      temps: jtcTemps, guildId: 'g1', userId: 'u1',
      oldChannelId: 'tempX', newChannelId: null, humansInOld: 0
    });
    assert.equal(decision.action, 'cleanup');
    assert.notEqual(currentVoiceChannel(client), 'tempX');
    assert.equal(conn.destroyed, false);
  } finally {
    jtcTemps.delete('tempX');
    leave(client);
  }
});

test('disconnect / unapproved / disallowed ends the stay', () => {
  for (const [id, opts] of [
    ['bot-move-3', { newChannelId: null }],
    ['bot-move-4', { newChannelId: 'vc2', approved: false }],
    ['bot-move-5', { newChannelId: 'vc2', allowed: false }]
  ]) {
    const { client, conn } = fakeBot(id, 'g1', 'vc1');
    const d = noteExternalVoiceMove(client, {
      guildId: 'g1', oldChannelId: 'vc1', ...opts
    });
    assert.ok(['disconnected', 'leave'].includes(d.action), d.action);
    assert.equal(conn.destroyed, true);
    assert.equal(currentVoiceChannel(client), null);
    assert.equal(hasVoiceConnection(client, 'g1'), false);
  }
});

test('no connection: move event is a harmless no-op', () => {
  const client = { user: { id: 'bot-not-connected' } };
  const d = noteExternalVoiceMove(client, {
    guildId: 'g1', oldChannelId: 'a', newChannelId: 'b'
  });
  assert.equal(d.action, 'none');
  assert.equal(currentVoiceChannel(client), null);
});

test('external temp (Bleed voicemaster): human present never evicts', () => {
  // "1umk's channel" is not allowlisted and not in jtcTemps.
  assert.equal(looksLikeExternalTemp({ name: "1umk's channel" }), true);
  const { client, conn } = fakeBot('bot-bleed-1', 'g1', 'bleedTemp');
  const d = noteExternalVoiceMove(client, {
    guildId: 'g1', oldChannelId: null, newChannelId: 'bleedTemp',
    allowed: false, humans: 1
  });
  assert.equal(d.action, 'stay');
  assert.equal(d.reason, 'human-present');
  assert.equal(conn.destroyed, false);
  assert.equal(conn.rejoins.length, 0); // no rejoin flicker
  assert.equal(currentVoiceChannel(client, 'g1'), 'bleedTemp');
  // Adopted: stays even if a later sweep tick miscounts humans.
  adoptExternalTemp({ channelId: 'bleedTemp', guildId: 'g1' });
  const d2 = noteExternalVoiceMove(client, {
    guildId: 'g1', oldChannelId: 'bleedTemp', newChannelId: 'bleedTemp',
    allowed: false, humans: 0, adopted: externalTemps.has('bleedTemp')
  });
  assert.equal(d2.action, 'stay');
  externalTemps.delete('bleedTemp');
  // Blacklist still evicts instantly, reason logged.
  const d3 = noteExternalVoiceMove(client, {
    guildId: 'g1', oldChannelId: 'bleedTemp', newChannelId: 'bleedTemp',
    allowed: false, blacklisted: true, humans: 3
  });
  assert.equal(d3.action, 'leave');
  assert.equal(lastVcLeave(client, 'g1').reason, 'blacklisted');
});

test('join grace: allowlist-miss sweep seconds after join stays', () => {
  const now = Date.now();
  assert.equal(voiceMoveDecision({
    trackedChannelId: 'bleedTemp', newChannelId: 'bleedTemp',
    guildId: 'g1', allowed: false, humans: 0,
    joinedAt: now - 5_000, now
  }).reason, 'join-grace');
  assert.equal(voiceMoveDecision({
    trackedChannelId: 'bleedTemp', newChannelId: 'bleedTemp',
    guildId: 'g1', allowed: false, humans: 0,
    joinedAt: now - 10 * 60_000, now
  }).action, 'leave');
});

test('owner-summoned rejoin once, then respected', () => {
  const client = { user: { id: 'bot-rejoin-1' } };
  noteSummoned(client, { guildId: 'g1', channelId: 'bleedTemp', byOwner: true });
  const intent = summonedIntent(client, 'g1');
  assert.equal(rejoinDecision({
    intent, guildId: 'g1', channelId: 'bleedTemp', humans: 1
  }).rejoin, true);
  claimRejoin(client, 'g1');
  assert.equal(rejoinDecision({
    intent, guildId: 'g1', channelId: 'bleedTemp', humans: 1
  }).reason, 'already-rejoined-once');
  assert.equal(rejoinDecision({
    intent: { byOwner: false, rejoins: 0, at: Date.now() },
    humans: 1
  }).rejoin, false);
  assert.equal(rejoinDecision({
    intent: { byOwner: true, rejoins: 0, at: Date.now(),
      guildId: 'g1', channelId: 'bleedTemp' },
    guildId: 'g1', channelId: 'bleedTemp', humans: 0
  }).reason, 'no-humans');
});

test('multi-server: two guilds simultaneous, scoped leave/move', () => {
  const a = fakeBot('bot-multi-1', 'gA', 'vcA');
  const client = a.client;
  const connB = {
    joinConfig: { guildId: 'gB', channelId: 'vcB' },
    rejoins: [], destroyed: false,
    rejoin(opts) { this.rejoins.push(opts); },
    destroy() { this.destroyed = true; }
  };
  connections.set(voiceKey('bot-multi-1', 'gB'), connB);
  assert.equal(voiceSlotsOf(client).length, 2);
  assert.equal(currentVoiceChannel(client, 'gA'), 'vcA');
  assert.equal(currentVoiceChannel(client, 'gB'), 'vcB');
  // Move in B does not touch A.
  const d = noteExternalVoiceMove(client, {
    guildId: 'gB', oldChannelId: 'vcB', newChannelId: 'vcB2'
  });
  assert.equal(d.action, 'stay');
  assert.equal(currentVoiceChannel(client, 'gB'), 'vcB2');
  assert.equal(currentVoiceChannel(client, 'gA'), 'vcA');
  assert.equal(a.conn.destroyed, false);
  assert.equal(inVoiceGrace(client, Date.now(), 'gB'), true);
  // Leave B only; A stays connected.
  leave(client, 'empty-vc', 'gB');
  assert.equal(connB.destroyed, true);
  assert.equal(hasVoiceConnection(client, 'gB'), false);
  assert.equal(hasVoiceConnection(client, 'gA'), true);
  assert.equal(currentVoiceChannel(client, 'gA'), 'vcA');
  assert.equal(lastVcLeave(client, 'gB').reason, 'empty-vc');
  // Disconnect event in A leaves A; nothing else exists to hurt.
  const d2 = noteExternalVoiceMove(client, {
    guildId: 'gA', oldChannelId: 'vcA', newChannelId: null
  });
  assert.equal(d2.action, 'disconnected');
  assert.equal(hasVoiceConnection(client), false);
});

test('our JTC temp younger than grace is never cleaned up', () => {
  const temps = new Map([['t1', {
    channelId: 't1', guildId: 'g1', ownerId: 'u1',
    createdAt: Date.now() - 5_000
  }]]);
  const d = jtcDecision({
    config: { channelId: 'lobby', min: 3, max: 5 }, temps,
    guildId: 'g1', userId: 'u1', oldChannelId: 't1',
    newChannelId: null, humansInOld: 0
  });
  assert.equal(d.action, 'none');
  assert.equal(d.reason, 'temp-grace');
});
