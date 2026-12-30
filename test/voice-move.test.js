// Stay-in-VC after external move (v3.7.8): a mod dragging a bot
// to another VC retargets tracked state/ears/joinConfig and the
// bot stays — no leave/rejoin loop. Only explicit disconnect,
// unapproved server, or disallowed destination ends the stay.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const {
  connections, currentVoiceChannel, currentVoiceGuild, leave,
  noteExternalVoiceMove, voiceMoveDecision
} = await import('../src/voice.js');
import { jtcDecision, jtcTemps } from '../src/jtc.js';

const fakeBot = (id, guildId, channelId) => {
  const client = { user: { id } };
  const conn = {
    joinConfig: { guildId, channelId },
    rejoins: [],
    destroyed: false,
    rejoin(opts) { this.rejoins.push(opts); },
    destroy() { this.destroyed = true; }
  };
  connections.set(id, conn);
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
    assert.equal(connections.has(id), false);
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
