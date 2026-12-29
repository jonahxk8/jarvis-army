import { containsSlur } from './safety.js';
// Army games — pure logic, no discord.js. Phase 3/4 of the overhaul:
// anyone can start these by talking to the bots ("jarvis would you
// rather", "jarvis debate pineapple pizza", "jarvis poll cats or
// dogs"). chat.js runs them with cooldowns + the message budget;
// owner stops them with !stopconvo / !quiet.

import { generateLine, hashSeed, meanCategory, seededRng, voiceFor } from './lines.js';
import { opinionFor, opinionLabel, relationship } from './social.js';

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const labelOf = (bot) => String(bot?.label ?? bot);
// User topics/options and generated lines never carry the internal
// `|||` split marker into a sent message.
const clean = (text) => String(text ?? '')
  .replace(/\|{3,}/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
const cleanLines = (lines) => lines.map((l) => ({ ...l, text: clean(l.text) }));

// Parse a game trigger from wake text (the part after "jarvis").
// Returns {game, topic?, options?} or null.
export function parseGameTrigger(text) {
  if (containsSlur(String(text ?? ''))) return null;
  const t = clean(text).replace(/[?!.]+$/, '');
  const lower = t.toLowerCase();
  if (/^(would you rather|wyr)\b/.test(lower)) {
    return { game: 'wyr', topic: t.replace(/^would you rather\s*/i, '').trim() || null };
  }
  let m = t.match(/^debate\s+(.+)$/i);
  if (m) return { game: 'debate', topic: m[1].trim().slice(0, 120) };
  if (/^roast battle\b/.test(lower)) return { game: 'roast' };
  if (/^(story|story time|chain story)\b/.test(lower)) {
    return { game: 'story', topic: t.replace(/^(story time|chain story|story)\s*/i, '').trim() || null };
  }
  m = t.match(/^rate\s+(.+)$/i);
  if (m) return { game: 'rate', topic: m[1].trim().slice(0, 120) };
  m = t.match(/^poll\s+(.+?)\s+or\s+(.+)$/i);
  if (m) {
    return {
      game: 'poll',
      options: [m[1].trim().slice(0, 80), m[2].trim().slice(0, 80)]
    };
  }
  return null;
}

export const WYR_PAIRS = Object.freeze([
  ['always be 10 minutes late', 'always be 20 minutes early'],
  ['have ur search history posted in chat', 'have ur camera roll posted in chat'],
  ['only whisper forever', 'only shout forever'],
  ['give up snacks forever', 'give up your phone for a month'],
  ['always have wet socks', 'always have an itch you cant scratch'],
  ['know the date you die', 'know how you die'],
  ['be stuck in an elevator with your ex', 'be stuck with your boss'],
  ['only eat pizza forever', 'never eat pizza again'],
  ['have unlimited money but no free time', 'have all the free time but be broke'],
  ['always say everything on your mind', 'never speak again'],
  ['live without music', 'live without movies and shows'],
  ['be famous for something dumb', 'be unknown forever'],
  ['always lose your phone charger', 'always lose your keys'],
  ['fight your clone', 'team up with your clone'],
  ['only text in all caps', 'only text with no punctuation at all'],
  ['have a personal chef', 'have a personal driver'],
  ['never wait in line again', 'never hit a red light again'],
  ['always be slightly too hot', 'always be slightly too cold'],
  ['know every language', 'play every instrument'],
  ['give up ranked forever', 'only play ranked forever']
]);

// Would-you-rather: opener + each bot votes with a reason, then the
// channel gets asked. Returns [{label, text}] lines to send in order.
export function wouldYouRather(cast, { rng = Math.random, topic = null } = {}) {
  const pair = topic && topic.includes(' or ')
    ? topic.split(/\s+or\s+/i).slice(0, 2)
    : pick(rng, WYR_PAIRS);
  const [a, b] = pair;
  const lines = [{
    label: labelOf(cast[0]),
    text: `would you rather ${a} or ${b}`
  }];
  for (const bot of cast.slice(0, 4)) {
    const side = rng() < 0.5 ? a : b;
    const reason = generateLine(bot, {
      category: pick(rng, ['opinion', 'takes', 'agree']), rng
    });
    lines.push({ label: labelOf(bot), text: `${side}. ${reason}` });
  }
  lines.push({
    label: labelOf(cast[cast.length - 1]),
    text: 'your turn chat'
  });
  return { options: pair.map(clean), lines: cleanLines(lines) };
}

// Debate: 2-3 bots argue sides of a topic using their persistent
// opinions (seeded, consistent). Returns lines + the sides taken so
// chat.js can shift opinions slightly afterwards.
export function debateLines(cast, topic, { rng = Math.random, botSocial = {}, turns = 6 } = {}) {
  const subject = topic || 'the group chat';
  const sides = cast.map((bot) => {
    const score = opinionFor(botSocial, bot, subject);
    return { bot, label: labelOf(bot), score, side: score >= 0 ? 'for' : 'against' };
  });
  // Guarantee an actual argument: if everyone agrees, the least
  // convinced bot plays devils advocate.
  if (sides.every((s) => s.side === sides[0].side) && sides.length > 1) {
    const flip = [...sides].sort((x, y) => Math.abs(x.score) - Math.abs(y.score))[0];
    flip.side = flip.side === 'for' ? 'against' : 'for';
    flip.devilsAdvocate = true;
  }
  const lines = [{
    label: sides[0].label,
    text: `debate time: ${subject}. ${sides.map((s) => `${s.label} is ${s.side}`).join(', ')}`
  }];
  for (let i = 0; i < turns; i++) {
    const s = sides[i % sides.length];
    const other = sides[(i + 1) % sides.length];
    const rel = relationship(s.bot, other.bot);
    const category = s.side === other.side
      ? pick(rng, ['agree', 'banterReply'])
      : rel === 'rivals'
        ? pick(rng, ['roast', 'disagree', 'banterReply'])
        : pick(rng, ['disagree', 'opinion', 'banterReply']);
    const voice = voiceFor(s.bot);
    const core = voice.line(category, { topic: subject, name: other.label, topicChance: 0.45 });
    lines.push({
      label: s.label,
      text: i === 0
        ? `${subject} is ${opinionLabel(s.score)}. ${core}`
        : core
    });
  }
  return { lines: cleanLines(lines), sides };
}

// Roast battle: bots roast each other. Meanness scales with vibe
// (chill light, normal mean, chaotic brutal) via meanCategory.
export function roastBattle(cast, { rng = Math.random, turns = 6, vibe = 'normal' } = {}) {
  const lines = [{
    label: labelOf(cast[0]),
    text: vibe === 'chill' ? 'roast battle. light roasts only' : 'roast battle. no mercy'
  }];
  for (let i = 0; i < turns; i++) {
    const bot = cast[i % cast.length];
    const target = cast[(i + 1) % cast.length];
    const text = voiceFor(bot).line(meanCategory('roast', vibe, rng), { name: labelOf(target) });
    lines.push({
      label: labelOf(bot),
      text: rng() < 0.5 ? `${labelOf(target)}, ${text}` : text
    });
  }
  lines.push({
    label: labelOf(cast[cast.length - 1]),
    text: 'chat who won'
  });
  return cleanLines(lines);
}

// Chain story: each bot adds a line; users can add theirs between
// bot lines (chat.js keeps the story open for a few minutes).
const STORY_OPENERS = [
  'it was 3am when someone sent that message',
  'vc went quiet when {name} said it',
  'nobody believed the screenshot at first',
  'it started as a food run. it did not stay that',
  'one person was still awake and saw it',
  'somebody forgot to mute and we heard everything'
];
const STORY_BEATS = [
  'then {name} did exactly what we told them not to',
  'wifi died right at the worst part',
  'thats when the screenshot dropped',
  'nobody said anything for a full minute',
  '{name} said it wasnt them. it was them',
  'then it got worse somehow',
  'food showed up and derailed everything',
  'chat lost it',
  'vc got so loud nobody could hear',
  'then came the apology nobody asked for'
];

export function storyOpener(cast, { rng = Math.random, topic = null } = {}) {
  const bot = cast[0];
  const base = topic
    ? `ok so it started with ${topic}`
    : pick(rng, STORY_OPENERS).replace('{name}', labelOf(cast[1] ?? bot));
  return { label: labelOf(bot), text: clean(`${base}. next`) };
}

export function nextStoryLine(bot, { rng = Math.random, cast = [], prevText = '' } = {}) {
  const others = cast.filter((b) => labelOf(b) !== labelOf(bot));
  const name = others.length ? labelOf(pick(rng, others)) : 'someone';
  const beat = pick(rng, STORY_BEATS).replace('{name}', name);
  const flavour = rng() < 0.4
    ? ` ${generateLine(bot, { category: 'reactShock', rng })}` : '';
  return clean(`${beat}${flavour}. next`);
}

// Rate a thing: bots score it from their persistent opinion.
export function rateThing(cast, thing, { rng = Math.random, botSocial = {} } = {}) {
  const subject = thing || 'that';
  return cast.slice(0, 4).map((bot) => {
    const score = opinionFor(botSocial, bot, subject);
    const rating = Math.max(0, Math.min(10, Math.round((score + 1) * 5 + (rng() - 0.5))));
    const reason = generateLine(bot, {
      category: score >= 0.2 ? 'hype' : score <= -0.2 ? 'disagree' : 'opinion',
      rng, topic: subject, topicChance: 0.5
    });
    return { label: labelOf(bot), text: clean(`${subject}: ${rating}/10. ${reason}`), rating };
  });
}

// Poll: opener line + bot votes (sent after a beat by chat.js).
export function pollLines(cast, options, { rng = Math.random } = {}) {
  const [a, b] = options;
  const opener = {
    label: labelOf(cast[0]),
    text: `poll: ${a} or ${b}. react 1 for ${a}, 2 for ${b}`
  };
  const votes = cast.slice(0, 4).map((bot) => {
    const choice = rng() < 0.5 ? a : b;
    return {
      label: labelOf(bot),
      text: `${choice}. not close`,
      choice
    };
  });
  return {
    opener: { ...opener, text: clean(opener.text) },
    votes: cleanLines(votes)
  };
}

// Deterministic game seed helper for tests/replays.
export const gameRng = (seed) => seededRng(hashSeed(`game:${seed}`));
