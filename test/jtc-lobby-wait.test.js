// External J2C lobby wait (Bleed "join to create"): cash/zo
// joined the lobby and left in the same minute, before Bleed
// moved them to a temp. The lobby is empty of humans by design
// while the external system moves joiners, so no empty /
// allowlist / vc-auto rule may evict a bot during the bounded
// lobby wait, and the Bleed move lobby -> temp must be followed
// and stayed in even with no human landed yet.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const {
  connections, currentVoiceChannel, leave, noteExternalVoiceMove,
  voiceKey, voiceMoveDecision, voiceSlotsOf
} = await import('../src/voice.js');
import {
  adoptExternalLobby, adoptExternalTemp, externalLobbies,
  externalTemps, JTC_LOBBY_WAIT_MS, lobbyWaitState,
  looksLikeJtcLobby, vcSweepDecision
} from '../src/jtc.js';
import { vcAutoDecision } from '../src/vc-auto.js';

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

test('looksLikeJtcLobby: Bleed lobby names, not temps/lounges', () => {
  for (const name of [
    'join to create', '➕ Join to Create', 'join-to-create',
    '【➕】create a vc', 'J2C', 'voicemaster', 'vc lobby', 'lobby',
    '➕ create channel'
  ]) {
    assert.equal(looksLikeJtcLobby({ name }), true, name);
  }
  for (const name of [
    'general', 'vc-1', "1umk's channel", 'lounge', 'music', '', null
  ]) {
    assert.equal(looksLikeJtcLobby({ name }), false, String(name));
  }
  assert.ok(JTC_LOBBY_WAIT_MS >= 60_000);
});

test('lobby join, no human yet: sweep ticks stay, Bleed move followed', () => {
  const t0 = Date.now();
  const lobbyId = 'bleed-lobby-1';
  const tempId = 'bleed-temp-1';
  adoptExternalLobby({
    channelId: lobbyId, guildId: 'g1', name: 'join to create', now: t0
  });
  const bots = ['cash', 'zo'].map((id) => fakeBot(`bot-${id}`, 'g1', 'old-vc'));
  try {
    for (const { client, conn } of bots) {
      // Sitting in another VC long past join grace, then landing
      // in the (not allowlisted, human-empty) Bleed lobby. The
      // old joinedAt must not evict them on arrival.
      noteExternalVoiceMove(client, {
        guildId: 'g1', oldChannelId: null, newChannelId: 'old-vc',
        now: t0 - 30 * 60_000
      });
      const d = noteExternalVoiceMove(client, {
        guildId: 'g1', oldChannelId: 'old-vc', newChannelId: lobbyId,
        allowed: false, humans: 0, isLobby: true,
        lobbyAdoptedAt: t0, now: t0
      });
      assert.equal(d.action, 'stay');
      assert.equal(d.reason, 'j2c-lobby-wait');
      assert.equal(currentVoiceChannel(client, 'g1'), lobbyId);
      assert.equal(conn.destroyed, false);
      // Arrival restarted the clock: wait runs from the lobby.
      assert.equal(voiceSlotsOf(client)[0].joinedAt, t0);
    }

    // Sweep ticks while Bleed has not moved them yet and no
    // human is in the lobby: stay every tick, empty clock runs
    // but cannot fire inside the wait. Both allowlist shapes.
    for (const allowed of [false, true]) {
      let emptySince = null;
      for (const offset of [0, 30_000, 60_000, 4 * 60_000]) {
        const d = vcSweepDecision({
          allowed, humans: 0, isLobby: true, joinedAt: t0,
          lobbyAdoptedAt: t0, emptySince, now: t0 + offset
        });
        assert.equal(d.action, 'stay', `allowed=${allowed} +${offset}`);
        assert.equal(d.reason, 'j2c-lobby-wait');
        emptySince = d.emptySince;
      }
      assert.equal(emptySince, t0);
    }
    // vc-auto agrees, even with leaveEmptyMs configured to 0.
    assert.equal(vcAutoDecision({
      config: { leaveEmptyMs: 0 }, humans: 0, botsHere: 2,
      isLobby: true, joinedAt: t0, emptySince: t0, now: t0 + 60_000
    }).reason, 'j2c-lobby-wait');
    assert.equal(vcAutoDecision({
      humans: 0, botsHere: 2, allowed: false,
      isLobby: true, joinedAt: t0, now: t0 + 60_000
    }).action, 'stay');

    // Bleed moves them to the temp: not allowlisted, no human
    // landed yet, one bot after grace+wait already expired.
    // Follow the move, stay, tracked state follows.
    const moveAt = [t0 + 90_000, t0 + JTC_LOBBY_WAIT_MS + 60_000];
    bots.forEach(({ client, conn }, i) => {
      const d = noteExternalVoiceMove(client, {
        guildId: 'g1', oldChannelId: lobbyId, newChannelId: tempId,
        allowed: false, humans: 0, fromLobby: true, now: moveAt[i]
      });
      assert.equal(d.action, 'stay');
      assert.equal(d.reason, 'j2c-lobby-move');
      assert.equal(currentVoiceChannel(client, 'g1'), tempId);
      assert.equal(conn.joinConfig.channelId, tempId);
      assert.equal(conn.destroyed, false);
      assert.equal(conn.rejoins.at(-1).channelId, tempId);
    });
    // Temp adopted (commands runtime does this on stay): sweep
    // keeps them with a human present, and while empty inside
    // the fresh arrival grace.
    adoptExternalTemp({ channelId: tempId, guildId: 'g1', now: moveAt[1] });
    assert.equal(vcSweepDecision({
      allowed: false, humans: 1, adopted: true,
      joinedAt: moveAt[0], now: moveAt[1]
    }).reason, 'external-temp-adopted');
    assert.equal(vcSweepDecision({
      allowed: false, humans: 0, adopted: true,
      joinedAt: moveAt[1], now: moveAt[1] + 30_000
    }).action, 'stay');
  } finally {
    for (const { client } of bots) leave(client, 'explicit', 'g1');
    externalLobbies.delete(lobbyId);
    externalTemps.delete(tempId);
  }
});

test('lobby wait is bounded; blacklist still evicts instantly', () => {
  const t0 = Date.now();
  // Stranded in an allowlisted lobby (Bleed never moves bots):
  // normal empty leave once wait + empty window have passed.
  assert.equal(vcSweepDecision({
    allowed: true, humans: 0, isLobby: true, joinedAt: t0,
    emptySince: t0, now: t0 + 11 * 60_000
  }).reason, 'empty-vc');
  // Stranded in a not-allowlisted lobby: allowlist leave resumes
  // as soon as the wait is over.
  assert.equal(vcSweepDecision({
    allowed: false, humans: 0, isLobby: true, joinedAt: t0,
    emptySince: t0, now: t0 + JTC_LOBBY_WAIT_MS + 1_000
  }).reason, 'channel-not-allowed');
  // No tracked joinedAt: registry adoptedAt bounds the wait.
  assert.equal(lobbyWaitState({
    isLobby: true, joinedAt: null, lobbyAdoptedAt: t0,
    now: t0 + JTC_LOBBY_WAIT_MS + 1_000
  }).waiting, false);
  // Blacklist / unapproved win over the lobby wait everywhere.
  assert.equal(vcSweepDecision({
    allowed: false, blacklisted: true, humans: 0, isLobby: true,
    joinedAt: t0, now: t0 + 1_000
  }).reason, 'blacklisted');
  assert.equal(voiceMoveDecision({
    oldChannelId: 'old-vc', newChannelId: 'lobby', allowed: false,
    blacklisted: true, isLobby: true, humans: 0, now: t0
  }).action, 'leave');
  assert.equal(voiceMoveDecision({
    oldChannelId: 'lobby', newChannelId: 'temp', allowed: false,
    approved: false, fromLobby: true, humans: 0, now: t0
  }).reason, 'unapproved-server');
});
