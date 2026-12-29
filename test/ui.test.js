// Bleed command UI (sniper4L/guard style): no color/author/footer/
// timestamp, plain title, fields per item, Components V2 container
// for message sends when builders exist, classic embed otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bleedEmbedData, bleedPayload, bleedText, commandOptions,
  commandPayload, stripEmbedChrome, supportsComponentsV2
} from '../src/ui.js';

class FakeEmbed {
  constructor() { this.data = {}; }
  setTitle(v) { this.data.title = v; return this; }
  setDescription(v) { this.data.description = v; return this; }
  addFields(...f) {
    this.data.fields = [...(this.data.fields ?? []), ...f.flat()];
    return this;
  }
}
class FakeText {
  setContent(v) { this.content = v; return this; }
}
class FakeContainer {
  constructor() { this.parts = []; }
  addTextDisplayComponents(...c) { this.parts.push(...c.flat()); return this; }
  addActionRowComponents(...r) { this.parts.push(...r.flat()); return this; }
}
const V2 = {
  EmbedBuilder: FakeEmbed,
  ContainerBuilder: FakeContainer,
  TextDisplayBuilder: FakeText,
  MessageFlags: { IsComponentsV2: 1 << 15, Ephemeral: 1 << 6 }
};

test('bleed embed data: title + fields only, zero chrome', () => {
  const data = bleedEmbedData({
    title: 'doctor',
    description: 'all good',
    fields: [{ name: 'bots', value: '3/3 online' }]
  });
  assert.deepEqual(Object.keys(data).sort(),
    ['description', 'fields', 'title']);
  assert.equal(data.title, 'doctor');
  for (const banned of ['color', 'author', 'footer', 'timestamp']) {
    assert.equal(banned in data, false, banned);
  }
  const small = bleedEmbedData({ description: 'owner only.' });
  assert.deepEqual(small, { description: 'owner only.' });
});

test('bleed payload: classic fallback without V2 builders', () => {
  assert.equal(supportsComponentsV2({}), false);
  assert.equal(supportsComponentsV2(V2), true);
  const classic = bleedPayload(
    { title: 'bots', fields: [{ name: 'zo', value: 'online' }] },
    { builders: { EmbedBuilder: FakeEmbed }, ephemeral: true });
  assert.equal(classic.embeds[0].data.title, 'bots');
  assert.equal(classic.ephemeral, true);
  assert.equal('flags' in classic, false);
  assert.equal('color' in classic.embeds[0].data, false);
  assert.equal('footer' in classic.embeds[0].data, false);
});

test('bleed payload: V2 container + flags when supported', () => {
  const row = { type: 1, components: [] };
  const payload = bleedPayload({
    title: 'chat',
    description: 'toggle stuff',
    fields: [{ name: 'interact', value: 'on' }]
  }, { builders: V2, components: [row], ephemeral: true });
  assert.equal(payload.flags, (1 << 15) | (1 << 6));
  assert.equal('embeds' in payload, false);
  assert.equal('content' in payload, false);
  const container = payload.components[0];
  assert.equal(container.parts[0].content,
    '**chat**\n\ntoggle stuff\n\n**interact**\non');
  assert.equal(container.parts[1], row, 'action rows ride inside');
  // Interaction replies force classic (editable), same look.
  const forced = bleedPayload({ title: 'chat' },
    { builders: V2, ephemeral: true, forceClassic: true });
  assert.equal(forced.embeds[0].data.title, 'chat');
  assert.equal(forced.ephemeral, true);
  // Over-long text falls back to classic instead of truncating.
  const long = bleedPayload(
    { title: 'doctor', description: 'x'.repeat(5000) },
    { builders: V2 });
  assert.ok(long.embeds, 'long doctor output stays complete');
});

test('commandOptions: fields per item, small replies plain', () => {
  const help = commandOptions([
    'commands — owner only unless noted',
    '!doctor — health check',
    '!names — list bots',
    '!quiet — silence everything'
  ].join('\n'), { title: 'commands' });
  assert.equal(help.title, 'commands');
  assert.equal(help.description, null);
  assert.deepEqual(help.fields.map((f) => f.name),
    ['commands', '!doctor', '!names', '!quiet']);
  const profile = commandOptions([
    'Jan Dark — regular',
    'level 4 · 120 clout',
    'messages 88 · streak 3d'
  ].join('\n'), { title: 'profile' });
  assert.ok(profile.fields.length >= 2);
  const small = commandOptions('owner only.');
  assert.deepEqual(small, { description: 'owner only.' });
  const payload = commandPayload('bots — status\nzo — online\njo — offline',
    { title: 'bots', builders: { EmbedBuilder: FakeEmbed } });
  assert.deepEqual(
    payload.embeds[0].data.fields.map((f) => [f.name, f.value]), [
      ['bots', 'status'], ['zo', 'online'], ['jo', 'offline']
    ]);
  assert.equal(bleedText({ title: 't', description: 'd' }), '**t**\n\nd');
});

test('stripEmbedChrome removes color/footer/author/timestamp', () => {
  const out = stripEmbedChrome({
    embeds: [{
      title: 'x', color: 0x2b2d31, footer: { text: 'f' },
      author: { name: 'a' }, timestamp: 'now', description: 'd'
    }],
    components: []
  });
  assert.deepEqual(out.embeds[0], { title: 'x', description: 'd' });
});
