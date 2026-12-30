// v3.11.0 voice overhaul: DAVE stack + tracked speaking stages.
// Root cause of silent VC: Discord made DAVE E2EE mandatory
// 2026-03-01; @discordjs/voice 0.18 (pre-DAVE) on Node 20 could
// sit in channel but never send/receive audible audio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
process.env.MOTHER_TOKEN ??= 'test';
process.env.OWNER_ID ??= '123456789012345678';
const {
  connections, daveCapable, destroyPlayer, setVoiceTestHooks,
  speakTracked, voiceStackSummary, VOICE_LIB_VERSION
} = await import('../src/voice.js');
import { COMMAND_CATALOG } from '../src/command-catalog.js';

const root = new URL('../', import.meta.url);

test('voice stack is DAVE-capable (lib >= 0.19, node >= 22.12)', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', root)));
  assert.match(pkg.version, /^3\.(1[123]|[2-9]\d)\./);
  assert.match(pkg.dependencies['@discordjs/voice'], /0\.19/);
  assert.match(pkg.dependencies['discord.js'], /14\.29/);
  assert.match(pkg.engines.node, /22\.12/);
  const docker = readFileSync(new URL('Dockerfile', root), 'utf8');
  assert.match(docker, /node:22/);
  if (VOICE_LIB_VERSION) assert.equal(daveCapable(), true);
  assert.match(voiceStackSummary(), /DAVE on|DAVE MISSING/);
});

function fakeClient(id) {
  return { user: { id }, jarvis: { id, label: 'zo' },
    guilds: { cache: new Map() } };
}

function fakePlayer(behavior) {
  const p = new EventEmitter();
  p.play = () => {
    if (behavior === 'playing') {
      setImmediate(() => {
        p.emit('stateChange', { status: 'buffering' },
          { status: 'playing' });
        setImmediate(() => p.emit('idle'));
      });
    } else if (behavior === 'idle-only') {
      setImmediate(() => p.emit('idle'));
    } else if (behavior === 'error') {
      setImmediate(() => p.emit('error', new Error('opus boom')));
    }
  };
  p.stop = () => {};
  return p;
}

async function trackedWith(behavior) {
  const client = fakeClient(`bot-${behavior}`);
  const key = `${client.user.id}:g1`;
  connections.set(key, {
    state: { status: 'ready' },
    joinConfig: { guildId: 'g1', channelId: 'c1' },
    subscribe: () => {}, destroy: () => {}
  });
  setVoiceTestHooks({
    synth: async () => Buffer.alloc(2048, 0xff),
    createPlayer: () => fakePlayer(behavior),
    createResource: (buf) => ({ buf })
  });
  try {
    return await speakTracked(client, 'hi how are you', 1,
      { guildId: 'g1', channelId: 'c1', timeoutMs: 5000 });
  } finally {
    setVoiceTestHooks({});
    connections.delete(key);
    destroyPlayer(client.user.id, 'g1');
  }
}

test('speakTracked reports queued->tts->ready->playing->finished', async () => {
  const r = await trackedWith('playing');
  assert.equal(r.ok, true, r.error ?? '');
  assert.deepEqual(r.stages.map((s) => s.stage),
    ['queued', 'tts-fetched', 'connection-ready', 'playing', 'finished']);
});

test('speakTracked fails honestly when player idles without playing', async () => {
  const r = await trackedWith('idle-only');
  assert.equal(r.ok, false);
  assert.match(r.error, /idle without playing/);
  assert.equal(r.stages.at(-1).stage, 'error');
});

test('speakTracked surfaces player errors', async () => {
  const r = await trackedWith('error');
  assert.equal(r.ok, false);
  assert.match(r.error, /opus boom/);
});

test('speakTracked not-queued is an error, never "speaking"', async () => {
  const r = await speakTracked(fakeClient('nowhere'), 'hi', 1, {});
  assert.equal(r.ok, false);
  assert.match(r.error, /not queued/);
});

test('voicetest is in the dashboard command catalog', () => {
  const entry = COMMAND_CATALOG.find((c) => c.id === 'voicetest');
  assert.ok(entry);
  assert.equal(entry.group, 'Voice');
});
