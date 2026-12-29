// Reference resolution — pure logic, no I/O, no AI, no imports.
//
// What "it / that / this / the other one / them / those / him"
// actually point at in a running conversation, resolved against
// the entities the thread has mentioned — not against the last
// keyword that happened to appear. The canonical case:
//
//   user: "i wanna buy a new PC"
//   user: "something with a 5080"
//   user: "you think it's worth it?"
//     -> it = "pc with a 5080" (the purchase decision), NOT "5080"
//        alone and NOT a fresh topic named "it".
//
// API for the integrator (chat/brain/engine):
//   noteEntities(thread, text, { speaker, bot, now })  // per turn
//   const { resolvedText, references, topic, unresolved } =
//     resolveReferences(text, thread);
//   // context may also be { entities, topic, pendingOptions,
//   //   messages: [{speaker, text, bot}], names, speaker } or a
//   //   bare messages array. A thread object works as-is: its
//   //   .entities / .topic / .pendingOptions are read, and
//   //   noteEntities maintains .entities + .focusEntity on it.
//   references: [{ pronoun, antecedent, kind, confidence, entity }]
//   resolvedText: pronouns replaced by their antecedent so a
//     downstream classifier sees the meaning ("you think the pc
//     with a 5080 is worth it?"). Dummy "it" ("worth it",
//     "it's raining", "forget it") is never replaced.
//
// Entities are plain JSON-safe objects so they persist inside a
// serialized thread: { text, kind, plural, person, mentions,
// firstAt, lastAt, lastTurn, byBot, parent, salience }.
// kind: 'thing' | 'person' | 'group' | 'option' | 'topic' |
//       'decision' (composite, e.g. pc + 5080) | 'model'.

export const MAX_ENTITIES = 24;

const norm = (s) => String(s ?? '').toLowerCase()
  .replace(/['’]/g, '').replace(/[^a-z0-9@ ]/g, ' ')
  .replace(/\s+/g, ' ').trim();
const wordsOf = (s) => norm(s).split(' ').filter(Boolean);
const clamp01 = (n) => Math.min(1, Math.max(0, n));
const round2 = (n) => Math.round(n * 100) / 100;

// Words that can never head an entity / end a noun phrase.
const FUNCTION = new Set(('the a an and or but if so then than that this it its '
  + 'i you u he she they we me him her them us my your ur his their our '
  + 'is are was were be been being am do does did done have has had '
  + 'can could will would should may might must shall '
  + 'what why how when where who which whose whom '
  + 'not no yes yeah nah ok okay lol lmao fr bro bruh man dude gang chat '
  + 'just really very too also even still already yet ever never always '
  + 'about with without for from into onto over under after before '
  + 'there here now today tomorrow yesterday tonight '
  + 'one ones thing things stuff way lot bit kind sort').split(' '));
const VERBS = new Set(('buy bought get got getting want wanna need needs '
  + 'think thinks thought say said says tell told talk talking speak '
  + 'go going gone come came see saw look looking watch watching '
  + 'play playing played win won lose lost make made take took '
  + 'give gave keep kept put set try tried use using used work works '
  + 'like likes love hate prefer know knew feel feels felt '
  + 'worth cost costs price sell sold upgrade upgrading build building '
  + 'pick picked choose chose choosing decide decided deciding '
  + 'run runs ran hit hits beat beats drop dropped start started '
  + 'stop stopped finish finished happen happened mean means meant '
  + 'help helps ask asked answer answered call called text texted '
  + 'meet met hang hanging chill chilling sleep slept eat ate '
  + 'is are was were be been am do does did have has had').split(' '));
const ADJECTIVES = new Set(('new old other another same first second third '
  + 'last next big small good bad better best worse worst cheap expensive '
  + 'fast slow clean dirty red blue black white green purple pink '
  + 'real fake whole full').split(' '));

// Known thing-nouns: single tokens that are entities on their own,
// with the kind a pronoun expects. Tech first (the PC case), then
// the everyday objects chat actually argues about.
const THING_NOUNS = new Map(Object.entries({
  pc: 'thing', computer: 'thing', laptop: 'thing', gpu: 'thing',
  cpu: 'thing', monitor: 'thing', keyboard: 'thing', mouse: 'thing',
  headset: 'thing', headphones: 'thing', phone: 'thing',
  iphone: 'thing', android: 'thing', ps5: 'thing', ps4: 'thing',
  xbox: 'thing', switch: 'thing', console: 'thing', controller: 'thing',
  car: 'thing', bike: 'thing', shoes: 'group', jordans: 'group',
  sneakers: 'group', watch: 'thing', camera: 'thing', tv: 'thing',
  game: 'thing', song: 'thing', album: 'thing', movie: 'thing',
  show: 'thing', anime: 'thing', book: 'thing', pizza: 'thing',
  burger: 'thing', ramen: 'thing', homework: 'thing', exam: 'thing',
  job: 'thing', school: 'thing', server: 'thing', bot: 'thing',
  account: 'thing', channel: 'thing', video: 'thing', clip: 'thing',
  pic: 'thing', photo: 'thing', setup: 'thing', build: 'thing',
  ranked: 'topic', casual: 'topic', customs: 'topic',
  islam: 'topic', quran: 'topic'
}));
// Model numbers that read as parts/models, not quantities:
// "a 5080", "the 4070 ti", "iphone 16", "ps5" handled above.
const MODEL_RE = /\b(?:rtx\s*)?(5090|5080|5070|5060|4090|4080|4070|4060|3090|3080|3070|3060|7900|7800|7700|7600|9800x3d|7800x3d|7950x|14700k|14900k|13700k|13900k)\b/i;
const PURCHASE_RE = /\b(buy|bought|get|getting|upgrade|upgrading|worth|afford|cop|copping|order|ordered|price|cost|sell|sold|build|building|save|saved|saving)\b/i;

// ----------------------------------------------------------------
// Entity extraction from one message
// ----------------------------------------------------------------

// Extract candidate entities from a single turn. Deliberately
// conservative: known thing-nouns, model numbers, @mentions,
// capitalized names, quoted phrases, and "a/the <adj> <noun>"
// phrases whose head is not a verb/function word. Returns
// [{ text, kind, plural, person }] in mention order, deduped.
export function extractEntities(text, { names = [] } = {}) {
  const raw = String(text ?? '');
  const out = [];
  const seen = new Set();
  const push = (entityText, kind, extra = {}) => {
    const t = norm(entityText).replace(/^@/, '');
    if (!t || FUNCTION.has(t) || VERBS.has(t) || seen.has(t)) return;
    if (t.split(' ').length > 4) return;
    seen.add(t);
    out.push({
      text: t, kind,
      plural: extra.plural ?? (kind === 'group'),
      person: Boolean(extra.person)
    });
  };

  for (const m of raw.matchAll(/@([a-z0-9_.]{2,32})/gi)) {
    push(m[1], 'person', { person: true });
  }
  for (const name of [].concat(names ?? [])) {
    const n = norm(name);
    if (n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
      .test(norm(raw))) push(n, 'person', { person: true });
  }
  for (const m of raw.matchAll(/"([^"]{2,40})"|'([^']{2,40})'/g)) {
    push(m[1] ?? m[2], 'thing');
  }
  const model = raw.match(MODEL_RE);
  if (model) push(model[0].replace(/^rtx\s*/i, ''), 'model');

  const toks = wordsOf(raw);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (THING_NOUNS.has(tok)) {
      // "iphone 16" / "ps5 pro": keep the trailing model token.
      const next = toks[i + 1];
      if (/^\d{1,3}$/.test(next ?? '') || next === 'pro' || next === 'max') {
        push(`${tok} ${next}`, THING_NOUNS.get(tok));
        i++;
      } else push(tok, THING_NOUNS.get(tok));
      continue;
    }
    // "a new pc" is caught above; generic "a/the <noun>" phrases:
    // "the red car", "a ranked game", "my older brother".
    if (['a', 'an', 'the', 'my', 'your', 'ur', 'his', 'her', 'their']
      .includes(tok)) {
      const phrase = [];
      for (let j = i + 1; j < Math.min(i + 4, toks.length); j++) {
        const w = toks[j];
        if (FUNCTION.has(w) || VERBS.has(w)) break;
        phrase.push(w);
        // Head noun reached, unless a thing-noun follows it
        // ("ranked game", "gaming pc" are one entity).
        if (!ADJECTIVES.has(w) && !THING_NOUNS.has(toks[j + 1])) break;
      }
      const head = phrase[phrase.length - 1];
      if (head && !ADJECTIVES.has(head) && head.length >= 3
        && (phrase.length > 1 || !THING_NOUNS.has(head))) {
        const person = /\b(brother|sister|mom|dad|mother|father|friend|cousin|teacher|coach|guy|girl|boy|man|woman|kid|dude)\b/
          .test(head);
        let label = phrase.length > 1
          ? phrase.filter((w) => !['new', 'old', 'other', 'another', 'same'].includes(w)).join(' ')
          : phrase.join(' ');
        let consumed = phrase.length;
        const trailing = toks[i + 1 + phrase.length];
        if (THING_NOUNS.has(head)
          && (/^\d{1,3}$/.test(trailing ?? '')
            || trailing === 'pro' || trailing === 'max')) {
          label = `${label} ${trailing}`; // "the new iphone 16"
          consumed++;
        }
        push(label, person ? 'person' : 'thing', {
          person, plural: /s$/.test(head) && !/ss$/.test(head)
        });
        i += consumed;
      }
    }
  }
  // Capitalized names mid-sentence ("ask Maxim", "with Leen") and
  // sentence-initial names with a speech/stance verb ("Maxim said").
  for (const m of raw.matchAll(/(?<=[a-z,]\s)([A-Z][a-z]{2,20})\b/g)) {
    if (!FUNCTION.has(norm(m[1]))) push(m[1], 'person', { person: true });
  }
  for (const m of raw.matchAll(/\b([A-Z][a-z]{2,20}) (said|says|told|thinks|thought|wants|asked|is|was|got|did)\b/g)) {
    if (!FUNCTION.has(norm(m[1]))
      && !/^(The|This|That|What|Why|How|When|Where|Who|Yeah|Nah|Bro|Wait|Look|Honestly|Ranked|Islam|Allah|Quran)$/.test(m[1])) {
      push(m[1], 'person', { person: true });
    }
  }
  return out;
}

// ----------------------------------------------------------------
// Thread entity tracking
// ----------------------------------------------------------------

const entityListOf = (state) => {
  if (!state || typeof state !== 'object') return [];
  if (!Array.isArray(state.entities)) state.entities = [];
  return state.entities;
};

// Salience: recency + repetition + who said it. User mentions
// outrank bot filler; a just-mentioned entity beats an old one
// even if the old one was mentioned more.
export function entitySalience(entity, { turn = null, now = null } = {}) {
  if (!entity) return 0;
  let score = 0.45 + Math.min(0.25, (entity.mentions ?? 1) * 0.06);
  if (turn != null && entity.lastTurn != null) {
    score += 0.3 / (1 + Math.max(0, turn - entity.lastTurn));
  } else if (now != null && entity.lastAt != null) {
    score += 0.3 / (1 + Math.max(0, now - entity.lastAt) / 120_000);
  } else score += 0.15;
  if (entity.byBot) score -= 0.08;
  if (entity.speaker) score -= 0.25; // him/her is rarely the speaker
  if (entity.kind === 'decision') score += 0.12;
  return round2(clamp01(score));
}

// Record a turn's entities on a thread/state object (mutates
// state.entities + state.focusEntity). A part mentioned "with/for"
// a salient whole links to it (5080 -> pc) and the composite
// decision entity ("pc with a 5080") is created/refreshed, which
// is what a later "is it worth it?" resolves to.
// Returns the entities noted this turn (existing ones refreshed).
export function noteEntities(state, text, {
  speaker = null, bot = false, now = Date.now(), turn = null,
  names = [], max = MAX_ENTITIES
} = {}) {
  if (!state || typeof state !== 'object') return [];
  const list = entityListOf(state);
  const atTurn = turn ?? state.turnCount ?? null;
  const found = extractEntities(text, { names });
  const noted = [];
  const upsert = (candidate, parent = null) => {
    let entity = list.find((e) => e.text === candidate.text);
    if (!entity) {
      entity = {
        text: candidate.text, kind: candidate.kind,
        plural: Boolean(candidate.plural),
        person: Boolean(candidate.person),
        mentions: 0, firstAt: now, lastAt: now,
        lastTurn: atTurn, byBot: Boolean(bot),
        parent: parent ?? candidate.parent ?? null
      };
      list.push(entity);
    }
    entity.mentions++;
    entity.lastSeq = (state.entitySeq = (state.entitySeq ?? 0) + 1);
    entity.lastAt = now;
    if (atTurn != null) entity.lastTurn = atTurn;
    if (!bot) entity.byBot = false;
    if (parent && !entity.parent) entity.parent = parent;
    entity.salience = entitySalience(entity, { turn: atTurn, now });
    return entity;
  };

  for (const candidate of found) {
    let parent = null;
    // "something with a 5080" / "a gpu for the pc": link a part or
    // model to the salient whole it modifies.
    if (candidate.kind === 'model' || candidate.text === 'gpu'
      || candidate.text === 'cpu') {
      const whole = [...list].reverse().find((e) =>
        ['pc', 'computer', 'laptop', 'setup', 'build'].includes(e.text)
        && e.text !== candidate.text);
      if (whole) parent = whole.text;
    }
    noted.push(upsert(candidate, parent));
  }

  // Composite decision: whole + linked part, in a purchase frame
  // or whenever the link exists. This is the antecedent of
  // "worth it / should i get it / how much is it".
  for (const entity of [...list]) {
    if (!entity.parent || entity.kind === 'decision') continue;
    const label = `${entity.parent} with a ${entity.text}`;
    const composite = upsert(
      { text: label, kind: 'decision', plural: false, person: false });
    composite.parent = entity.parent;
    composite.part = entity.text;
    if (!noted.includes(composite)) noted.push(composite);
  }

  // Bound + order: keep the most salient/recent, oldest first so
  // "most recent" reads naturally off the tail.
  list.sort((a, b) => (a.lastTurn ?? 0) - (b.lastTurn ?? 0)
    || (a.lastAt ?? 0) - (b.lastAt ?? 0));
  while (list.length > max) {
    const idx = list.findIndex((e) => e.kind !== 'decision');
    list.splice(idx === -1 ? 0 : idx, 1);
  }
  const focus = salientEntities(state, { turn: atTurn, now })[0];
  state.focusEntity = focus?.text ?? null;
  return noted;
}

// Entities ranked by salience (freshest/strongest first), with
// optional kind/number filters. Accepts a thread/state, a context
// object, or a bare entity array.
export function salientEntities(stateOrContext, {
  turn = null, now = null, kind = null, plural = null, person = null
} = {}) {
  const list = Array.isArray(stateOrContext)
    ? stateOrContext : (stateOrContext?.entities ?? []);
  return [...list]
    .filter((e) => e && typeof e.text === 'string')
    .filter((e) => kind == null || e.kind === kind)
    .filter((e) => plural == null || Boolean(e.plural) === plural)
    .filter((e) => person == null || Boolean(e.person) === person)
    .map((e) => ({
      ...e, salience: entitySalience(e, {
        turn: turn ?? stateOrContext?.turnCount ?? null, now
      })
    }))
    .sort((a, b) => b.salience - a.salience
      || (b.lastSeq ?? 0) - (a.lastSeq ?? 0)
      || (b.lastTurn ?? 0) - (a.lastTurn ?? 0));
}

export function focusEntity(stateOrContext, opts = {}) {
  return salientEntities(stateOrContext, opts)[0] ?? null;
}

export function clearEntities(state) {
  if (state && typeof state === 'object') {
    state.entities = [];
    state.focusEntity = null;
  }
}

// Standalone tracker for callers without a thread object.
export function createEntityTracker({ max = MAX_ENTITIES } = {}) {
  const state = { entities: [], focusEntity: null, turnCount: 0 };
  return {
    state,
    note(text, opts = {}) {
      state.turnCount++;
      return noteEntities(state, text, { ...opts, max });
    },
    resolve(text, context = {}) {
      return resolveReferences(text, { ...context, entities: state.entities, turnCount: state.turnCount });
    },
    entities: () => salientEntities(state),
    focus: () => focusEntity(state),
    clear: () => clearEntities(state),
    serialize: () => JSON.parse(JSON.stringify(state.entities))
  };
}

// ----------------------------------------------------------------
// Pronoun resolution
// ----------------------------------------------------------------

const PRONOUN_RE = /\b(the other one|the other|other one|that one|this one|same one|those ones|these ones|it|that|this|them|they|those|these|him|her|he|she)\b/gi;

// Dummy / non-referential uses that must never be replaced.
function isDummy(pronoun, raw, index, matchLength) {
  const before = norm(raw.slice(Math.max(0, index - 24), index));
  const after = norm(raw.slice(index + matchLength, index + matchLength + 28));
  if (pronoun === 'it') {
    if (/\b(worth|forget|damn|fuck|screw|get over|thats|that is)$/.test(before)) return true;
    if (/^(is|was) (raining|snowing|late|early|cold|hot|fine|ok|okay|what it is|over|done)\b/.test(after)) return true;
    if (/^s (raining|snowing|late|early|cold|hot|fine|ok|okay|over|done|whatever)\b/.test(after)) return true;
    if (/\b(make|made|take|took) (sure|it)$/.test(before)) return true;
  }
  if (pronoun === 'that') {
    // Complementizer: "i think that he...", "so that we...",
    // relative "the pc that i bought".
    if (/\b(think|know|say|said|hope|feel|guess|bet|so|now|fact|thing is)$/.test(before)) return true;
    if (/^(i|you|u|he|she|we|they|it) (is|are|was|were|do|does|did|can|could|will|would|have|has|had)\b/.test(after)) return true;
  }
  if (pronoun === 'this' && /^(is|was) (so|really|actually)? ?(funny|stupid|dumb|crazy|wild|insane|peak|trash|elite)\b/.test(after)
    && before === '') return false; // "this is stupid" -> the situation/topic
  return false;
}

function contextEntities(context, text) {
  // Returns { entities, topic, options, turn } from any accepted
  // context shape, folding in entities from recent messages and
  // from earlier in the current message (same-turn antecedents:
  // "my pc is dying, is it worth fixing?").
  let entities = [];
  let topic = null;
  let options = [];
  let turn = null;
  const fold = (list) => {
    for (const e of list ?? []) {
      if (e && typeof e.text === 'string'
        && !entities.some((x) => x.text === e.text)) entities.push(e);
    }
  };
  const foldMessages = (messages) => {
    const scratch = { entities: [], turnCount: 0 };
    for (const m of messages ?? []) {
      const msgText = typeof m === 'string' ? m : m?.text;
      if (!msgText) continue;
      scratch.turnCount++;
      noteEntities(scratch, msgText, {
        bot: Boolean(m?.bot), speaker: m?.speaker ?? null,
        now: m?.at ?? Date.now()
      });
      if (m?.speaker && !m?.bot) {
        fold([{ text: norm(m.speaker), kind: 'person', person: true, plural: false, mentions: 1, lastTurn: scratch.turnCount, speaker: true }]);
      }
    }
    fold(scratch.entities);
    turn = scratch.turnCount;
  };

  if (Array.isArray(context)) foldMessages(context);
  else if (context && typeof context === 'object') {
    const thread = context.thread ?? context;
    fold(thread.entities);
    fold(context.entities);
    topic = context.topic ?? thread.topic ?? null;
    options = context.pendingOptions ?? thread.pendingOptions ?? [];
    turn = context.turnCount ?? thread.turnCount ?? null;
    foldMessages(context.messages ?? context.recentLines
      ?? context.context ?? []);
    if (topic && !entities.some((e) => e.text === norm(topic))) {
      fold([{ text: norm(topic), kind: 'topic', plural: false, person: false, mentions: 1, lastTurn: turn }]);
    }
    for (const option of options ?? []) {
      fold([{ text: norm(option), kind: 'option', plural: false, person: false, mentions: 1, lastTurn: turn }]);
    }
    if (context.botLastClaim) {
      const scratch = { entities: [], turnCount: turn ?? 0 };
      noteEntities(scratch, context.botLastClaim, { bot: true });
      fold(scratch.entities);
    }
  }
  // Same-message antecedents mentioned before the pronoun.
  const own = extractEntities(text);
  for (const e of own) {
    if (!entities.some((x) => x.text === e.text)) {
      entities.push({ ...e, mentions: 1, lastTurn: turn, sameTurn: true });
    }
  }
  // Composite from linked parts even if only messages were given.
  for (const e of [...entities]) {
    if (e.parent && !entities.some((x) => x.kind === 'decision'
      && x.parent === e.parent && x.part === e.text)) {
      entities.push({
        text: `${e.parent} with a ${e.text}`, kind: 'decision',
        plural: false, person: false, mentions: 1,
        parent: e.parent, part: e.text, lastTurn: e.lastTurn
      });
    }
  }
  return { entities, topic: topic ? norm(topic) : null, options, turn };
}

function pickAntecedent(pronoun, ranked, { text, topic }) {
  const things = ranked.filter((e) => !e.person);
  const people = ranked.filter((e) => e.person);
  const plurals = ranked.filter((e) => e.plural || e.kind === 'group');
  const purchaseFrame = PURCHASE_RE.test(text)
    || /\b(worth|should i|how much|expensive|cheap)\b/i.test(text);

  switch (pronoun) {
    case 'him': case 'her': case 'he': case 'she':
      return people[0] ?? null;
    case 'them': case 'they':
      // People group first ("them" = the boys), then plural things.
      return plurals.find((e) => e.person) ?? plurals[0]
        ?? people[0] ?? null;
    case 'those': case 'these': case 'those ones': case 'these ones':
      return plurals.find((e) => !e.person) ?? plurals[0] ?? null;
    case 'the other one': case 'the other': case 'other one': {
      // The salient thing that is NOT the current focus. Options
      // count: with a live menu, "the other one" is the option
      // that isn't focused/first-mentioned.
      const focus = things[0];
      const other = things.find((e) => e !== focus
        && e.text !== focus?.parent && e.parent !== focus?.text
        && e.kind !== 'decision');
      return other ?? null;
    }
    case 'that one': case 'this one': case 'same one':
      return things.find((e) => e.kind !== 'topic') ?? things[0] ?? null;
    case 'it': case 'that': case 'this': default: {
      if (purchaseFrame) {
        const decision = things.find((e) => e.kind === 'decision');
        if (decision) return decision;
      }
      const thing = things.find((e) => e.kind !== 'topic'
        && e.kind !== 'decision') ?? things[0] ?? null;
      if (thing) return thing;
      return topic ? { text: topic, kind: 'topic' } : null;
    }
  }
}

// Resolve every pronoun/reference in `text` against context.
// Pure: context is read, never mutated (noteEntities is the
// mutating half). Returns { text, resolvedText, references,
// unresolved, entities, topic } where references entries are
// { pronoun, antecedent, kind, confidence, entity } and
// unresolved lists pronouns with no antecedent found.
export function resolveReferences(text, context = {}) {
  const raw = String(text ?? '');
  const { entities, topic, turn } = contextEntities(context, raw);
  const ranked = salientEntities(entities, { turn });
  const references = [];
  const unresolved = [];
  let resolvedText = '';
  let cursor = 0;

  for (const match of raw.matchAll(PRONOUN_RE)) {
    const pronoun = match[1].toLowerCase();
    const index = match.index;
    // "that pc" / "this game": demonstrative + noun — the noun is
    // the antecedent, no lookup needed.
    const afterWords = wordsOf(raw.slice(index + match[0].length));
    const demonstrativeNoun = (pronoun === 'that' || pronoun === 'this')
      && afterWords[0] && !FUNCTION.has(afterWords[0])
      && !VERBS.has(afterWords[0])
      ? afterWords[0] : null;

    if (isDummy(pronoun, raw, index, match[0].length)) continue;
    // A pronoun naming an entity mentioned earlier in this same
    // message still resolves via ranked (sameTurn entities), but
    // an entity that IS the pronoun's own noun phrase does not
    // count as its own antecedent for bare pronouns.
    let antecedent = demonstrativeNoun
      ? { text: demonstrativeNoun, kind: 'thing', salience: 0.9 }
      : pickAntecedent(pronoun, ranked, { text: raw, topic });
    if (antecedent && pronoun === 'it'
      && norm(raw.slice(0, index)).endsWith(antecedent.text)) {
      antecedent = ranked.find((e) => !e.person
        && e.text !== antecedent.text) ?? antecedent;
    }
    if (!antecedent) {
      unresolved.push(pronoun);
      continue;
    }
    // Confidence: salience, discounted when a runner-up is nearly
    // as salient (genuine ambiguity), boosted for composites in a
    // purchase frame and for demonstrative+noun.
    const rivals = ranked.filter((e) => e.text !== antecedent.text
      && Boolean(e.person) === Boolean(antecedent.person)
      && Boolean(e.plural) === Boolean(antecedent.plural));
    let confidence = 0.55 + (antecedent.salience ?? 0.5) * 0.4;
    if (rivals[0] && (antecedent.salience ?? 0) - rivals[0].salience < 0.08
      && pronoun !== 'the other one') confidence -= 0.15;
    if (antecedent.kind === 'decision') confidence += 0.08;
    if (demonstrativeNoun) confidence = 0.92;
    confidence = round2(clamp01(confidence));

    references.push({
      pronoun, antecedent: antecedent.text, kind: antecedent.kind,
      confidence, entity: antecedent
    });

    // Rewrite for downstream meaning: "it's" -> "the pc ... is",
    // bare pronoun -> "the <antecedent>" (people keep bare name).
    resolvedText += raw.slice(cursor, index);
    const article = antecedent.person || /^(the|a|an) /.test(antecedent.text)
      ? '' : 'the ';
    const rest = raw.slice(index + match[0].length);
    if (/^'s\b/i.test(rest) || /^s\b/.test(rest) && pronoun === 'it') {
      resolvedText += `${article}${antecedent.text} is`;
      cursor = index + match[0].length + rest.match(/^'?s\b/i)[0].length;
    } else if (demonstrativeNoun) {
      resolvedText += `${article}${antecedent.text}`;
      cursor = index + match[0].length
        + raw.slice(index + match[0].length)
          .match(new RegExp(`^\\s*${demonstrativeNoun}\\b`, 'i'))[0].length;
    } else {
      resolvedText += `${article}${antecedent.text}`;
      cursor = index + match[0].length;
    }
  }
  resolvedText += raw.slice(cursor);

  return {
    text: raw,
    resolvedText: references.length ? resolvedText : raw,
    references,
    unresolved,
    entities: ranked,
    topic: references[0]?.antecedent ?? topic ?? null
  };
}

// One-line entity context for prompts/debug.
export function entitySummary(stateOrContext) {
  const ranked = salientEntities(stateOrContext).slice(0, 6);
  if (!ranked.length) return '';
  return `entities: ${ranked.map((e) => e.text).join(', ')}`;
}
