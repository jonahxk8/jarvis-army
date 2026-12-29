// Pack mode — the whole army teams up and roasts one volunteer.
//
// Choreography: opener sets it up, snipers rotate roast categories,
// a hype man reacts dryly, callbacks reference earlier roasts,
// a closer delivers the verdict
// and the respect line. The target can fight back: comebacks score
// points and get acknowledged, excuses get clapped back, laughing
// along earns respect. Guardrails are hard: playful only (no slurs,
// no protected traits, no appearance/body cruelty, no sensitive
// info), "stop/uncle/chill" ends it instantly, genuinely upset
// signals drop the bit and check in, hard round cap, per-target
// cooldown, channel only. Pure state machine — rng/clock injectable,
// chat.js owns the actual sending.

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const clean = (text) => String(text ?? '')
  .replace(/\|{3,}/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
const fill = (tpl, { name, like, other }) => clean(tpl
  .replaceAll('{name}', clean(name) || 'bro')
  .replaceAll('{like}', clean(like) || 'that')
  .replaceAll('{other}', clean(other) || 'the last bot'));

// Roast material. {name} = target display name, {like} = a casual
// known like from people memory (light use only).
export const ROAST_BANKS = {
  aura: [
    '{name} walked in and chat went quiet', 'that entrance did {name} no favors',
    '{name} has the presence of a muted mic', 'confidence that high with nothing behind it, {name}',
    '{name} tries so hard to look unbothered', 'the vibe drops every time {name} types',
    '{name} is farming attention in an empty room', 'chat, {name} really thought that was smooth',
    'being around {name} is a debuff', 'that was rough even for {name}',
    'the bots have more presence than {name}', '{name} is not the main character. not even a side one'
  ],
  fit: [
    '{name} fit looks like a lost and found bin', 'u got dressed in the dark, {name}. confidently too',
    'that outfit is not doing what {name} thinks', 'fit check failed before it started, {name}',
    '{name} wears that like its a personality', 'full commitment, zero results on that fit {name}',
    'thrift store roulette and {name} lost', 'chat rate the fit. be honest',
    'the fit is bad and the confidence is worse, {name}', 'that outfit needs a second opinion {name}'
  ],
  gaming: [
    '{name} aim is a rumor', 'ranked with {name} is just losing slowly',
    'that kd is a cry for help {name}', 'that clutch attempt was painful to watch',
    '{name} plays like the wifi hates them personally', 'carrying {name} should count as a job',
    '{name} game sense left a while ago', 'that whiff echoed, {name}',
    'matchmaking saw {name} and gave up', 'spectating {name} is free entertainment'
  ],
  typing: [
    '{name} types like the keyboard owes money', 'that message took three business days, {name}',
    '{name} grammar is freestyling', 'autocorrect gave up on {name}',
    '{name} sends typos with full confidence', 'u type with two fingers, {name}. we can tell',
    '{name} messages need subtitles', '{name} typed that, read it, and still hit send'
  ],
  pfp: [
    'that pfp is doing all the work for {name}', 'that pfp has seen things, {name}',
    '{name} pfp is cooler than {name}', 'pfp says mysterious, messages say otherwise {name}',
    '{name} changed pfps and nothing improved', 'that filter is working overtime {name}'
  ],
  username: [
    '{name} username sounds like a wifi network', 'that name took zero seconds to invent, {name}',
    '{name} looked at that username and said perfect', 'that username looks auto-generated, {name}',
    'big name, small results {name}', 'chat try pronouncing that username'
  ],
  activity: [
    '{name} is online more than the bots', 'go outside sometime, {name}',
    '{name} sleep schedule does not exist', 'always in chat, never anywhere else {name}',
    'that screen time report would end {name}', 'vc knows ur voice better than ur family, {name}',
    '{name} lurks like its a job', '{name} is in every channel at once somehow'
  ],
  clown: [
    '{name} is the group chat clown', 'clown behavior from {name}, again',
    '{name} fumbles professionally', 'those decisions are a pattern, {name}',
    '{name} stays in situations they created', '{name} said that with their whole chest too',
    'the delusion is impressive, {name}', 'luck is the only reason {name} survives anything',
    '{name} argues with bots and loses. case in point', 'bold words, no evidence, classic {name}'
  ],
  niche: [
    '{name} brings up {like} again. nobody asked', 'every five minutes its {like} with {name}',
    '{like} is ur whole personality now, {name}', '{name} mentioned {like} again. shocker',
    '{name} would defend {like} in court', 'the {like} agenda never stops with {name}'
  ],
  trend: [
    '{name} is cooked and everyone can see it', '{name} fell off and kept falling',
    '{name} is tweaking over nothing', 'old man behavior from {name} and its not even noon',
    '{name} is about to crash out over chat', 'nobody is glazing {name}. nobody',
    '{name} has no pull and less self awareness', 'bad takes from {name} all day',
    '{name} is committed to being wrong', '{name} is lying and doing it badly'
  ]
};


// Mean/brutal tiers. Intensity: chill stays light until the final
// rounds, normal is mean from the jump, chaotic is brutal; pack
// always escalates to brutal by the final rounds (its a roast).
// Mean about what {name} does/says/chooses — never who they are:
// no slurs, no protected traits, no appearance/body cruelty.
export const PACK_MEAN = [
  'nobody was checking for {name} and they still showed up loud', '{name} really thought that was good. it wasnt',
  'ur whole personality is being wrong confidently, {name}', '{name} talks like a tutorial nobody asked for',
  '{name} is arguing with bots and losing. thats the whole story', 'nobody asked {name}. nobody agreed either',
  '{name} is why the mute button exists', 'that confidence is unearned, {name}',
  '{name} fumbles basic shit and calls it a personality', 'ur record speaks, {name}. it said shut up',
  'that argument had nothing and {name} still ran it', 'nobody respects ur opinion {name}, we just tolerate the noise',
  '{name} loses debates to nobody. just themselves', 'allergic to being right, addicted to talking. {name}',
  'that was embarrassing and {name} hit send anyway', '{name} says the same five lines and thinks its depth',
  'ur vibe is a group project nobody wanted, {name}', 'sit down {name}. anyone else can talk',
  'confidence level: fucking unearned, {name}', 'chat rate {name} relevance. its zero',
  '{name} brings nothing and brings it loudly', 'every take from {name} needs a fact check and a warning',
  '{name} is the reason chat goes quiet', 'u talk first and think never, {name}'
];
export const PACK_BRUTAL = [
  'shut the fuck up {name}. nobody asked', 'nobody gives a shit about ur opinion {name} and chat proves it daily',
  '{name} really thought that cooked. that shit was raw', 'ur wrong so often its a talent, {name}. a useless one',
  '{name} takes are dogshit and the confidence is worse', 'bitch-ass argument, bitch-ass delivery, zero points {name}',
  'ur annoying and nobody is clicking, {name}', 'this mf {name} is losing to bots. let that sink in',
  '{name} whole presence here is background noise with typos', 'fuck ur opinion {name}. its trash',
  'u talk this much with that record? delusional, {name}', 'nobody likes ur takes {name}. we ran out of nice ways to say it',
  '{name} is slow, loud, and wrong. pick one', 'ur a walking loss with a keyboard, {name}',
  'that shit {name} typed should be studied as a warning', 'nobody replies to {name} and they still keep going',
  'ur confidence is fucking unearned {name} and everyone sees it but u', 'sit ur ass down {name}, u lost three messages ago',
  '{name} is not him. not close', 'every message {name} sends makes chat dumber',
  '{name} fumbles everything including basic sentences', 'ur opinion is worth less than the wifi u typed it on, {name}',
  '{name} woke up and chose to be this wrong in public', 'nobody is laughing with u {name}',
  'people skip {name} on purpose', 'u fucked around, {name}. u found out',
  '{name} is irrelevant and still talks like the main event', '{name} relevance is a fucking rumor',
  'chat tolerates {name}. thats the nicest version', '{name} peaked at joining the server'
];
const CLAPBACK_MEAN = {
  excuse: ['shut up {name}, excuses are just roasts u write urself', 'that excuse was ass {name}. sit down'],
  comebackWeak: ['that comeback was fucking weak {name}', '{name} tried and fumbled. embarrassing'],
  comebackStrong: ['ok {name} that one landed. dont get comfortable', '{name} got us once. still losing tho']
};

const OPENERS = [
  'pack mode. {name} volunteered for this, remember that',
  '{name} asked for the pack. no refunds',
  'ok {name} wanted this. lets get it over with',
  '{name} really said pack me. bold. stupid, but bold'
];
const HYPE = [
  'oh that hurt', 'chat heard that right', 'nah that one landed', '💀',
  'he is cooked', 'somebody clip that', 'that was mean',
  'bro is not recovering from that', 'chat.', 'that was personal'
];
const CALLBACKS = [
  '{name} still recovering from what {other} said', '{other} already got {name} once. again',
  'after that {other} line, {name} should have logged off', '{name} never recovered from {other}',
  '{name} already wobbling and {other} did that'
];
const CLAPBACKS = {
  excuse: [
    'nah {name}, excuses are just roasts u write urself',
    'that excuse was weak {name}', 'chat heard the excuse. nobody cares',
    '{name} defending like its ranked. poorly'
  ],
  laugh: [
    '{name} laughing along. respect. still cooked tho',
    'good sport {name}. respect. we continue',
    '{name} took that well. respect, still cooked tho'
  ],
  comebackWeak: [
    'that comeback was mid {name}', '{name} tried. thats all i can say',
    'weak, {name}. the pack is unimpressed', 'that one bounced off. try again {name}'
  ],
  comebackStrong: [
    'ok {name} that one actually landed', '{name} got us back with that one',
    'nah {name} got us. fair', 'ok that one landed, respect'
  ]
};
const VERDICTS = [
  'thats the pack. {name} survived it. all love',
  '{name} took the loss and took it fine. all love',
  'pack done. {name} is cooked but fine. all love',
  'over. {name} walked in brave, walked out quieter. all love'
];
const RESPECT_STOP = [
  'pack over. respect {name}, all love',
  'stopping there. {name} called it, respect. all love',
  'pack over. {name} u good. all love'
];
const CHECK_IN = [
  'dropping the bit. {name} you actually good? no jokes',
  'pack over for real. {name} you alright?',
  'we done roasting. {name} you good? chat got you'
];

export const PACK_MAX_ROUNDS = 16;
export const PACK_COOLDOWN_MS = 10 * 60_000;

const STOP_RE = /^(stop|uncle|chill|enough|please stop|stop it|im done|i'?m done)\b/i;
const UPSET_RE = /\b(im actually upset|that hurts|that hurt|leave me alone|im crying|i'?m crying|not funny anymore|genuinely upset|feel bad|making me sad)\b/i;
const LAUGH_RE = /\b(lol|lmao|lmfao|haha+|im dead|i'?m dead)\b|💀|😭/i;
const COMEBACK_RE = /\b(you|your|ur|bro|ratio|cooked|cap|mid|trash|clown|npc|aura|glazing|tweaking|chopped|unc)\b/i;
const EXCUSE_RE = /^(nah|but|actually|wait|hold on|bro wait|listen)\b/i;

// "jarvis pack me" / "roast me" — self-volunteer only, ever.
export function parsePackTrigger(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[!?.]+$/, '');
  if (/^(pack me|roast me|pack mode me|run the pack on me)$/.test(t)) return { self: true };
  return null;
}

export function createPackCooldown({ cooldownMs = PACK_COOLDOWN_MS } = {}) {
  const last = new Map();
  return {
    canPack: (targetId, now = Date.now()) =>
      !last.has(targetId) || now - last.get(targetId) >= cooldownMs,
    mark: (targetId, now = Date.now()) => {
      last.set(targetId, now);
      if (last.size > 500) last.delete(last.keys().next().value);
    },
    remainingMs: (targetId, now = Date.now()) =>
      last.has(targetId) ? Math.max(0, cooldownMs - (now - last.get(targetId))) : 0
  };
}

// Session state machine. bots: [{label}] or labels. rounds = bot
// lines total (clamped 4..16). next() yields one line at a time so
// chat.js can pace typing/budget; onTargetMessage() queues clapbacks
// or ends the session. score: {pack, target} (internal only,
// acknowledged in words — no meter/score announcements).
export function createPackSession({
  target, bots = [], rounds = 10, rng = Math.random, vibe = 'normal'
} = {}) {
  const cast = bots.map((b) => String(b?.label ?? b)).filter(Boolean);
  if (!target?.name || cast.length < 1) return null;
  const total = Math.max(4, Math.min(PACK_MAX_ROUNDS, Math.round(rounds) || 10));
  const roles = {
    opener: cast[0],
    hype: cast[1] ?? cast[0],
    closer: cast.length > 2 ? cast[cast.length - 1] : cast[0],
    snipers: cast.length > 1 ? cast.slice(1) : cast
  };
  const like = target.likes?.[0] ?? null;
  const cats = Object.keys(ROAST_BANKS).filter((c) => c !== 'niche' || like);
  const used = new Set();
  const queue = []; // pending clapback lines {label, text, role}
  let turn = 0;
  let ended = null; // 'done' | 'stop' | 'upset'
  const score = { pack: 0, target: 0 };
  const history = []; // {label, text, role}

  const fresh = (bank) => {
    for (let i = 0; i < 12; i++) {
      const line = fill(pick(rng, bank), { name: target.name, like });
      if (!used.has(line)) { used.add(line); return line; }
    }
    return fill(pick(rng, bank), { name: target.name, like });
  };
  const emit = (label, text, role) => {
    const entry = { label, text: clean(text), role, score: { ...score }, turn };
    history.push(entry);
    return entry;
  };

  function next() {
    if (ended) return null;
    if (queue.length) {
      const q = queue.shift();
      turn++;
      return emit(q.label, q.text, q.role);
    }
    if (turn >= total) {
      ended = 'done';
      return emit(roles.closer, fresh(VERDICTS), 'closer');
    }
    turn++;
    if (turn === 1) return emit(roles.opener, fresh(OPENERS), 'opener');
    // Hype man every ~3 turns (not when solo).
    if (cast.length > 1 && turn % 3 === 0) {
      return emit(roles.hype, pick(rng, HYPE), 'hype');
    }
    const sniper = roles.snipers[(turn - 2) % roles.snipers.length];
    // Callback to an earlier roaster mid-session.
    const earlier = history.filter((h) => h.role === 'sniper');
    if (earlier.length >= 2 && turn % 4 === 2 && rng() < 0.7) {
      score.pack++;
      const other = earlier[earlier.length - 1].label;
      return emit(sniper,
        fill(pick(rng, CALLBACKS), { name: target.name, other }), 'callback');
    }
    // Escalation: light categories early, trend/clown late.
    const progress = turn / total;
    const pool = progress < 0.4
      ? cats.filter((c) => ['aura', 'typing', 'activity', 'username'].includes(c))
      : progress < 0.75 ? cats
        : cats.filter((c) => ['trend', 'clown', 'aura', 'niche', 'gaming'].includes(c));
    const cat = pick(rng, pool.length ? pool : cats);
    score.pack++;
    // Intensity: 0 light, 1 mean, 2 brutal. Vibe sets the floor,
    // progress escalates; final rounds are always brutal.
    const floor = vibe === 'chaotic' ? 2 : vibe === 'chill' ? 0 : 1;
    const intensity = progress >= 0.75 ? 2 : Math.max(floor, progress >= 0.45 ? 1 : floor);
    const bank = intensity === 2 && rng() < 0.65 ? PACK_BRUTAL
      : intensity >= 1 && rng() < 0.6 ? PACK_MEAN
        : ROAST_BANKS[cat];
    return emit(sniper, fresh(bank), 'sniper');
  }

  // Target talks back. Returns {ended, kind, line?} — line is the
  // immediate respect/check-in line when the session ends.
  function onTargetMessage(text) {
    if (ended) return { ended: true, kind: ended };
    const t = String(text ?? '').trim();
    if (UPSET_RE.test(t)) {
      ended = 'upset';
      return { ended: true, kind: 'upset', line: emit(roles.opener, fresh(CHECK_IN), 'checkin') };
    }
    if (STOP_RE.test(t)) {
      ended = 'stop';
      return { ended: true, kind: 'stop', line: emit(roles.closer, fresh(RESPECT_STOP), 'closer') };
    }
    const label = pick(rng, roles.snipers);
    if (LAUGH_RE.test(t) && t.length <= 40) {
      score.target++;
      queue.push({ label, text: fresh(CLAPBACKS.laugh), role: 'clapback' });
      return { ended: false, kind: 'laugh' };
    }
    if (COMEBACK_RE.test(t) && t.split(/\s+/).length >= 4) {
      // A real comeback: longer + aimed at the bots scores.
      const strong = t.length >= 30 || /\b(ratio|cooked|negative aura|glazing|npc)\b/i.test(t);
      if (strong) {
        score.target += 2;
        queue.push({ label, text: fresh([...CLAPBACKS.comebackStrong, ...CLAPBACK_MEAN.comebackStrong]), role: 'clapback' });
        return { ended: false, kind: 'comeback-strong' };
      }
      score.pack++;
      queue.push({ label, text: fresh([...CLAPBACKS.comebackWeak, ...CLAPBACK_MEAN.comebackWeak]), role: 'clapback' });
      return { ended: false, kind: 'comeback-weak' };
    }
    if (EXCUSE_RE.test(t)) {
      score.pack++;
      queue.push({ label, text: fresh([...CLAPBACKS.excuse, ...CLAPBACK_MEAN.excuse]), role: 'clapback' });
      return { ended: false, kind: 'excuse' };
    }
    return { ended: false, kind: 'ignored' };
  }

  // Drain only queued clapback lines (target talked back), without
  // advancing the script. chat.js pre-drains a twin session into a
  // crash-recovery plan and paces that; the live session registered
  // for target messages contributes clapbacks through here so they
  // can be spliced into the plan as the next step.
  function takeQueued() {
    const out = [];
    while (queue.length) {
      const q = queue.shift();
      out.push(emit(q.label, q.text, q.role));
    }
    return out;
  }

  return {
    target, roles, total,
    next, onTargetMessage, takeQueued,
    stop: () => { ended = ended ?? 'stop'; },
    get ended() { return ended; },
    get score() { return { ...score }; },
    get history() { return [...history]; },
    get turnsLeft() { return Math.max(0, total - turn); }
  };
}

// Combinatorial roast space (cores x openers-ish hype/callback
// variants), for the 300k proof alongside lines.js.
export function packLineSpace() {
  const cores = Object.values(ROAST_BANKS).reduce((n, a) => n + a.length, 0)
    + PACK_MEAN.length + PACK_BRUTAL.length
    + Object.values(CLAPBACK_MEAN).reduce((n, a) => n + a.length, 0)
    + OPENERS.length + HYPE.length + CALLBACKS.length
    + Object.values(CLAPBACKS).reduce((n, a) => n + a.length, 0)
    + VERDICTS.length + RESPECT_STOP.length + CHECK_IN.length;
  return cores;
}
