// Pack mode — the whole army teams up and roasts one volunteer.
//
// Choreography: opener sets it up, snipers rotate roast categories,
// a hype man drops OHHH lines, callbacks reference earlier roasts,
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
const fill = (tpl, { name, like, other }) => tpl
  .replaceAll('{name}', name || 'bro')
  .replaceAll('{like}', like || 'that')
  .replaceAll('{other}', other || 'the last bot');

// Roast material. {name} = target display name, {like} = a casual
// known like from people memory (light use only).
export const ROAST_BANKS = {
  aura: [
    '{name} aura is in the negatives and dropping', 'that aura farming attempt from {name} failed publicly',
    '{name} walked in and the vibe filed a complaint', 'negative aura, positive confidence, incredible combo {name}',
    '{name} got npc aura with protagonist delusions', 'the vibe just broke looking at {name}',
    '{name} is aura farming in an empty field', 'chat, {name} aura is giving loading screen',
    '{name} presence is a debuff to the whole party', 'that entrance was rough even by {name} standards',
    '{name} aura so low the bots feel rich', 'main character? {name} is the tutorial'
  ],
  fit: [
    '{name} fit is giving lost and found', 'that outfit said {name} got dressed in the dark, confidently',
    '{name} drip is a drought', 'the fit check failed before {name} even posed',
    '{name} wearing that like its a personality', 'that fit got zero aura and full commitment {name}',
    '{name} style is thrift store roulette', 'chat rate {name} fit, be honest, be kind-ish',
    '{name} fit is cooked but the confidence is raw', 'that outfit is a side quest {name}'
  ],
  gaming: [
    '{name} aim is a rumor at this point', 'ranked with {name} is a horror movie',
    '{name} kd is a cry for help', 'that clutch attempt from {name} needs a documentary',
    '{name} plays like the wifi is personal', 'carry {name}? we need a forklift',
    '{name} game sense left the lobby', 'that whiff from {name} echoed',
    '{name} is the reason matchmaking has trust issues', 'spectating {name} is a comedy show'
  ],
  typing: [
    '{name} types like the keyboard owes money', 'that message from {name} took three business days',
    '{name} grammar is freestyling', 'autocorrect gave up on {name} personally',
    '{name} sends typos with full confidence', 'that typing speed is giving hunt and peck {name}',
    '{name} messages need subtitles', 'chat, {name} really typed that and hit send'
  ],
  pfp: [
    '{name} pfp is doing heavy lifting for the personality', 'that pfp has seen things {name}',
    '{name} pfp aura is borrowed', 'the pfp says mysterious, the messages say otherwise {name}',
    '{name} changed pfps and the aura stayed negative', 'that pfp is a cry for help with a filter {name}'
  ],
  username: [
    '{name} username sounds like a wifi network name', 'that name took zero seconds to invent {name}',
    '{name} really looked at that username and said perfect', 'the username is giving generated at birth {name}',
    '{name} name has main character energy and side character results', 'chat, pronounce {name} username, i dare you'
  ],
  activity: [
    '{name} is online so much the bots got shifts', 'touch grass speedrun when {name}',
    '{name} sleep schedule is a myth', 'always in chat, never in the gym {name}',
    '{name} screen time report is a horror story', 'the vc knows {name} voice better than family',
    '{name} lurking arc is legendary and concerning', 'bro is in every channel at once {name}'
  ],
  clown: [
    '{name} is the group chat clown and the whole circus', 'certified clownery from {name}, again',
    '{name} fumbles professionally', 'that decision making is elite clown behavior {name}',
    '{name} stays in situations of their own making', 'chat, {name} really said that with their whole chest',
    '{name} delusion is impressive, honestly', 'the plot armor is the only armor {name} got',
    '{name} argues with bots and loses, case in point', 'bold words, zero evidence, classic {name}'
  ],
  niche: [
    '{name} and {like}, a love story nobody asked for', 'bro mentions {like} every five minutes {name}',
    '{like} is {name} whole personality at this point', 'chat, {name} brought up {like} again, shocker',
    '{name} would defend {like} in court', 'the {like} agenda from {name} is relentless'
  ],
  trend: [
    '{name} is cooked, no glaze, just facts', 'ratio plus {name} fell off',
    '{name} is tweaking in 4k', 'unc behavior from {name} and its not even noon',
    '{name} crash out arc is loading', 'glazing {name} would be charity work',
    '{name} rizz is in the negatives', 'chopped takes from {name} all day',
    '{name} locked in on being wrong', 'cap detector exploded reading {name} messages'
  ]
};


// Mean/brutal tiers. Intensity: chill stays light until the final
// rounds, normal is mean from the jump, chaotic is brutal; pack
// always escalates to brutal by the final rounds (its a roast).
// Mean about what {name} does/says/chooses — never who they are:
// no slurs, no protected traits, no appearance/body cruelty.
export const PACK_MEAN = [
  '{name} built like a side quest nobody accepted', 'nobody was checking for {name} and they still showed up loud',
  '{name} really thought they cooked, that shit was raw', 'your whole personality is being wrong confidently {name}',
  '{name} talk like a tutorial nobody asked for', 'chat, {name} is arguing with bots and losing, thats the headline',
  '{name} opinions come pre-cooked and still somehow raw', 'nobody asked {name}, nobody agreed, nobody surprised',
  '{name} is the reason the group chat has a mute button', 'that confidence is stolen valor {name}',
  '{name} stay fumbling basic shit and calling it a personality', 'your record speaks {name} and it said shut up',
  '{name} is the before picture in every story', 'that argument had no legs and {name} still ran it',
  '{name} built like a loading screen with ads', 'nobody fears your opinion {name}, we tolerate the noise',
  '{name} lose debates to their own shadow', 'bro is allergic to being right and addicted to talking {name}',
  'that was embarrassing and {name} hit send anyway', '{name} got npc dialogue and thinks its lore',
  'your whole vibe is a group project nobody wanted you in {name}', 'sit down {name}, literally anyone else can talk',
  '{name} confidence level: fucking unearned', 'chat rate {name} relevance, be honest, its zero'
];
export const PACK_BRUTAL = [
  'shut the fuck up {name}, you built like a failed captcha', 'nobody gives a shit about your opinion {name} and chat proves it daily',
  '{name} really thought he cooked, that shit was fucking raw', 'you are embarrassingly wrong so often its a talent {name}, a useless one',
  '{name} takes are dogshit and the confidence is the only thing worse', 'bitch-ass argument {name}, bitch-ass delivery, zero points',
  '{name} built like a pop-up ad, annoying and nobody clicked', 'chat, this mf {name} is losing to bots, let that sink in',
  '{name} whole existence in this server is background noise with typos', 'fuck your opinion {name}, respectfully, its trash',
  '{name} talk so much shit for someone with that record, its delusional', 'nobody likes your takes {name}, we ran out of ways to say it nicely',
  '{name} is the human version of a buffering wheel', 'bro {name} is a walking L with a keyboard',
  'that shit {name} typed should be studied as a warning', '{name} built like a group chat nobody replies in',
  'your confidence is fucking unearned {name} and everybody sees it except you', 'sit your ass down {name}, you lost three messages ago',
  '{name} is not him, not even the understudy', 'every message {name} sends lowers the chat iq, thats the legacy',
  'bro fumbles everything including basic sentences {name}', 'your opinion is worth less than the wifi you typed it on {name}',
  '{name} really woke up and chose to be this wrong in public', 'nobody is laughing with you {name}, chat is laughing at the audacity',
  '{name} built like a tutorial boss people skip', 'fuck around and find out era ended {name}, you just found out',
  '{name} is irrelevant in 4k and still talking like the main event', 'chat, {name} relevance is a fucking rumor'
];
const CLAPBACK_MEAN = {
  excuse: ['shut up {name}, excuses are just roasts you write yourself', 'that excuse was ass {name}, sit down'],
  comebackWeak: ['that comeback was fucking weak {name}, run it back or be quiet', 'chat, {name} tried and fumbled, embarrassing'],
  comebackStrong: ['okay {name} that one landed, dont let it go to your head', 'chat, {name} cooked back once, still losing tho']
};

const OPENERS = [
  'PACK MODE. {name} volunteered for this, remember that',
  'chat, {name} asked for the pack. no refunds',
  'everybody lock in, {name} is the main event',
  'oh {name} really said pack me. bold. foolish. respect'
];
const HYPE = [
  'OHHHH', 'chat did yall hear that', 'NAH THAT ONE LANDED', '💀💀💀',
  'he is COOKED', 'somebody clip that', 'chat is SCREAMING',
  'bro is not recovering from that', 'CHAT. CHAT.', 'that was personal'
];
const CALLBACKS = [
  '{name} still recovering from what {other} said', 'and {other} already cooked {name}, this is the sequel',
  'after {other} line, {name} should have logged off', '{name} never recovered from {other}',
  'round two and {name} already wobbling, {other} did that'
];
const CLAPBACKS = {
  excuse: [
    'nah {name}, excuses are just roasts you write yourself',
    'that excuse had no aura {name}', 'chat heard the excuse, chat is unmoved',
    '{name} defending like its ranked, poorly'
  ],
  laugh: [
    '{name} laughing along, respect, still cooked though',
    'good sport {name}, the pack respects it, the pack continues',
    '{name} took that one like a champ, still cooked though'
  ],
  comebackWeak: [
    'that comeback was mid {name}, run it back', 'chat, {name} tried, participation trophy',
    'weak sauce {name}, the pack is unimpressed', 'that one bounced off, try again {name}'
  ],
  comebackStrong: [
    'OKAY {name} that one actually landed, respect', 'chat, {name} cooked back, points awarded',
    'nah {name} got us with that one, fair', 'the target fights back, ok that one landed'
  ]
};
const VERDICTS = [
  'verdict: {name} survived the pack. dignity intact-ish. all love tho',
  'final score says {name} took the L but took it like a champ. all love tho',
  'pack complete. {name} is cooked but loved. all love tho',
  'thats the pack. {name} walked in brave and walked out legendary. all love tho'
];
const RESPECT_STOP = [
  'say less, pack over. respect {name}, all love',
  'stopping right there. {name} called it, we respect it. all love',
  'pack dismissed. {name} you good, all love tho'
];
const CHECK_IN = [
  'hey, dropping the bit. {name} you actually good? we here, no jokes',
  'pack over, for real. {name} talk to us, you alright?',
  'nah we done roasting. {name} you good? chat got you'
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
    const entry = { label, text, role, score: { ...score }, turn };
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

  return {
    target, roles, total,
    next, onTargetMessage,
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
