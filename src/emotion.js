// Emotion reading — pure, no I/O, no AI.
//
// Probabilistic read of a chat message across 13 emotions, with the
// distinction that matters most for this army: playful aggression
// (roast/banter, laughter present, relationship can take it) vs
// genuine distress (boundary language, serious markers, no laughter,
// hurt/conflict content). Getting that backwards is how a bot roasts
// someone who is actually upset, so genuine-distress signals are
// weighted to win ties and responseGuidance hard-blocks teasing.
//
// Parent integration: readEmotion(text, ctx) on the incoming message
// (ctx: {history: [texts], familiarity/closeness 0..1, banter: bool,
// directedAtBot}), then responseGuidance(read, ctx) to gate
// roast/tease/support/clarify, and pass the read into
// personality.participationDecision / reactionFor as ctx.emotion.

export const EMOTIONS = Object.freeze([
  'happy', 'frustrated', 'excited', 'annoyed', 'embarrassed',
  'sarcastic', 'disappointed', 'sad', 'playful-aggressive',
  'genuinely-upset', 'confused', 'interested', 'uncomfortable'
]);

const VALENCE = {
  happy: 0.8, frustrated: -0.6, excited: 0.9, annoyed: -0.55,
  embarrassed: -0.35, sarcastic: -0.25, disappointed: -0.6, sad: -0.85,
  'playful-aggressive': 0.15, 'genuinely-upset': -0.95, confused: -0.15,
  interested: 0.45, uncomfortable: -0.65
};
const AROUSAL = {
  happy: 0.55, frustrated: 0.75, excited: 0.95, annoyed: 0.6,
  embarrassed: 0.5, sarcastic: 0.4, disappointed: 0.3, sad: 0.25,
  'playful-aggressive': 0.85, 'genuinely-upset': 0.8, confused: 0.45,
  interested: 0.5, uncomfortable: 0.55
};

// [pattern, emotion, weight, signal-name]
const LEXICON = [
  // happy / excited / interested
  [/\b(happy|glad|great day|best day|feeling good|we won|lets go+|let'?s go+|w+ in chat|big w)\b/i, 'happy', 2.2, 'happy-words'],
  [/\b(lol|lmao|lmfao|haha+|hehe|💀|😭|😂|🤣)\b/i, 'happy', 1.1, 'laughter'],
  [/\b(excited|hyped|can'?t wait|cant wait|finally|omg+|oh my god|no way+|insane|crazy good)\b/i, 'excited', 2.2, 'excitement-words'],
  [/\b(tell me more|wait really|how did|what happened|go on|interesting|curious|wait what happened)\b/i, 'interested', 2.0, 'curiosity'],
  [/\?\s*$/, 'interested', 0.35, 'question'],
  // frustrated / annoyed
  [/\b(ugh+|argh|frustrat\w*|why won'?t|why wont|keeps (crashing|breaking|failing)|broken again|lagging again|stuck on|i give up on this)\b/i, 'frustrated', 2.3, 'frustration-words'],
  [/\b(annoying|annoyed|stop spamming|shut up|leave it|enough already|you keep|again with this|ffs|for fucks sake)\b/i, 'annoyed', 2.0, 'annoyance-words'],
  // embarrassed
  [/\b(embarrass\w*|so awkward|awkward|cringe at myself|i messed up in front|everyone saw|oops|my bad everyone|mortified)\b/i, 'embarrassed', 2.3, 'embarrassment-words'],
  // sarcastic
  [/\b(just what i needed|great,? another|yeah right|sure+ thing|wow thanks|thanks a lot|great job genius|oh fantastic|oh wonderful|just great|how helpful|\/s)\b/i, 'sarcastic', 2.6, 'sarcasm-marker'],
  [/🙄/, 'sarcastic', 2.2, 'eye-roll'],
  [/\b(sure|wow|great|fantastic|wonderful)\b.*\b(thanks|job|help)\b/i, 'sarcastic', 1.6, 'sarcasm-shape'],
  // disappointed / sad
  [/\b(disappoint\w*|expected better|thought you would|thought we|oh\.? ok\.?|never mind then|nvm then|guess not|let down)\b/i, 'disappointed', 2.3, 'disappointment-words'],
  [/\b(awful|terrible day|today has been awful|worst day)\b/i, 'sad', 2.2, 'awful-day'],
  [/\b(sad|crying|cried|i miss|miss him|miss her|miss them|feel empty|feeling down|rough day|bad day|lonely|nobody cares|i'?m not ok|im not ok|not doing (great|well|ok))\b/i, 'sad', 2.5, 'sad-words'],
  [/😢|😭\s*$|💔/, 'sad', 0.7, 'sad-emoji'],
  // confused
  [/\b(confused|huh\??|wait what|what do you mean|i don'?t get it|dont get it|makes no sense|lost me|wdym)\b/i, 'confused', 2.4, 'confusion-words'],
  [/\?\?+/, 'confused', 1.2, 'double-question'],
  // uncomfortable / boundary
  [/\b(uncomfortable|this is weird|that'?s weird|please stop|stop it|don'?t do that|dont do that|too much|back off|leave me alone|not funny anymore|seriously stop)\b/i, 'uncomfortable', 2.6, 'boundary-words'],
  // genuinely upset
  [/\b(i'?m serious|im serious|not joking|no joke|i mean it|actually hurt|that hurt|you hurt|betrayed|lied to me|behind my back|i'?m done with|im done with|leave me alone|stop,? seriously|for real stop|i can'?t do this|i cant do this)\b/i, 'genuinely-upset', 3.0, 'genuine-upset-words'],
  [/\b(kill myself|killing myself|end it all|self[- ]?harm|suicid\w*|want to die|don'?t want to be here)\b/i, 'genuinely-upset', 5.0, 'crisis-words'],
  // playful aggression (needs play markers to win; see below)
  [/\b(you'?re trash|ur trash|you suck|get good|sit down|cooked you|ratio|skill issue|washed|bum|clown behavior|fight me|square up|imma beat you|run it back)\b/i, 'playful-aggressive', 2.0, 'roast-words'],
  [/\b(jk|just kidding|joking|playing|banter|roast me|roast battle)\b/i, 'playful-aggressive', 1.6, 'play-marker']
];

const LAUGHTER = /\b(lol|lmao|lmfao|haha+|hehe|jk|just kidding)\b|💀|😂|🤣/i;
const SERIOUS = /\b(seriously|i'?m serious|im serious|not joking|no joke|i mean it|for real stop|actually)\b/i;
const BOUNDARY = /\b(please stop|stop it|leave me alone|back off|not funny anymore|don'?t do that|dont do that|seriously stop)\b/i;
const CRISIS = /\b(kill myself|killing myself|end it all|self[- ]?harm|suicid\w*|want to die|don'?t want to be here)\b/i;
const INTENSIFIER = /\b(so|very|really|actually|literally|fucking|damn|super)\b/i;
const NEGATED_POSITIVE = /\b(not|never|no longer|isn'?t|aint|ain'?t)\s+(happy|good|ok|okay|fine|great)\b/i;

const round3 = (n) => Math.round(n * 1000) / 1000;
const clamp01 = (n) => Math.min(1, Math.max(0, n));

// Read one message. ctx: {history?: string[], closeness?/familiarity?
// 0..1, banter?: bool, directedAtBot?: bool}
// Returns {primary, secondary, confidence, distribution (all 13,
// sums to 1), valence, arousal, playful, genuineDistress,
// distressRisk 0..1, crisis, ambiguous, signals[]}
export function readEmotion(text, context = {}) {
  const raw = String(text ?? '');
  const scores = Object.fromEntries(EMOTIONS.map((e) => [e, 0.12]));
  const signals = [];
  const add = (emotion, weight, signal) => {
    scores[emotion] += weight;
    if (signal && !signals.includes(signal)) signals.push(signal);
  };

  for (const [re, emotion, weight, signal] of LEXICON) {
    if (re.test(raw)) add(emotion, weight, signal);
  }
  // Form signals: caps, exclamation, elongation, trailing dots.
  const letters = raw.replace(/[^A-Za-z]/g, '');
  const capsRatio = letters.length >= 4
    ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0;
  if (capsRatio > 0.7) { add('excited', 0.9, 'caps'); add('playful-aggressive', 0.5, 'caps'); }
  const bangs = (raw.match(/!/g) ?? []).length;
  if (bangs >= 2) { add('excited', 0.7, 'exclamation'); add('frustrated', 0.35, 'exclamation'); }
  if (/(.)\1{3,}/.test(raw)) { add('excited', 0.5, 'elongation'); add('happy', 0.3, 'elongation'); }
  if (/\.\.\.\s*$/.test(raw) || /\boh\.\s*$/.test(raw.toLowerCase())) {
    add('disappointed', 0.9, 'trailing-off'); add('sad', 0.4, 'trailing-off');
  }
  if (NEGATED_POSITIVE.test(raw)) {
    add('sad', 1.8, 'negated-positive'); add('genuinely-upset', 0.8, 'negated-positive');
    scores.happy = Math.min(scores.happy, 0.05); scores.excited = Math.min(scores.excited, 0.08);
  }
  if (INTENSIFIER.test(raw)) {
    // Intensifiers amplify whatever already leads.
    const lead = EMOTIONS.reduce((a, b) => (scores[b] > scores[a] ? b : a));
    if (scores[lead] > 0.5) add(lead, 0.5, 'intensifier');
  }

  const laughter = LAUGHTER.test(raw);
  const serious = SERIOUS.test(raw);
  const boundary = BOUNDARY.test(raw);
  const crisis = CRISIS.test(raw);
  const closeness = clamp01(Number(context.closeness ?? context.familiarity) || 0);
  const banter = Boolean(context.banter);

  // Playful vs genuine: laughter/banter/closeness make roast words
  // play; serious/boundary/crisis markers override laughter (people
  // laugh while uncomfortable — boundary language still wins).
  if (laughter && !serious && !boundary && !crisis) {
    add('playful-aggressive', 1.3, 'laughter-play');
    scores['genuinely-upset'] *= 0.35;
    scores.uncomfortable *= 0.5;
  }
  if (banter && !boundary && !crisis && (scores['playful-aggressive'] > 0.5 || laughter)) add('playful-aggressive', 0.9, 'banter-context');
  if (closeness >= 0.6 && scores['playful-aggressive'] > 1 && !boundary) {
    add('playful-aggressive', 0.6, 'close-relationship');
  }
  if (serious || boundary) {
    add('genuinely-upset', boundary ? 2.4 : 1.6, boundary ? 'boundary' : 'serious-marker');
    add('uncomfortable', boundary ? 1.4 : 0.5, 'boundary');
    scores['playful-aggressive'] *= 0.25;
    scores.happy *= 0.5;
  }
  if (crisis) {
    add('genuinely-upset', 4, 'crisis');
    add('sad', 2, 'crisis');
    scores['playful-aggressive'] *= 0.05;
    scores.happy *= 0.1;
  }
  // Recent history colors the read lightly (masking, escalation):
  // two sad messages then "lol" is not suddenly pure happy.
  const history = Array.isArray(context.history) ? context.history.slice(-3) : [];
  for (const past of history) {
    if (typeof past !== 'string' || past === raw) continue;
    for (const [re, emotion, weight] of LEXICON) {
      if (weight >= 2 && re.test(past)) scores[emotion] += weight * 0.18;
    }
  }

  const total = EMOTIONS.reduce((sum, e) => sum + scores[e], 0);
  const distribution = {};
  for (const e of EMOTIONS) distribution[e] = round3(scores[e] / total);
  const ranked = [...EMOTIONS].sort((a, b) => distribution[b] - distribution[a]);
  const primary = ranked[0];
  const secondary = ranked[1];
  const confidence = distribution[primary];
  const distressRisk = round3(clamp01(
    distribution['genuinely-upset'] * 1.4 + distribution.sad * 0.45
    + distribution.uncomfortable * 0.8 + (crisis ? 0.5 : 0)
    + (boundary ? 0.25 : 0)));
  const genuineDistress = crisis || boundary && primary !== 'playful-aggressive'
    || primary === 'genuinely-upset' && confidence >= 0.22
    || distressRisk >= 0.62;
  const playful = !genuineDistress
    && (primary === 'playful-aggressive'
      || (laughter && (banter || closeness >= 0.4)
        && distribution['playful-aggressive'] >= 0.12));
  return {
    primary, secondary, confidence, distribution,
    valence: round3(EMOTIONS.reduce((s, e) => s + distribution[e] * VALENCE[e], 0)),
    arousal: round3(EMOTIONS.reduce((s, e) => s + distribution[e] * AROUSAL[e], 0)),
    playful: Boolean(playful),
    genuineDistress: Boolean(genuineDistress),
    distressRisk, crisis,
    ambiguous: confidence < 0.3
      || confidence - distribution[secondary] < 0.06,
    signals
  };
}

// What to do with the read. Hard rules first: genuine distress and
// boundary language always block roasting/teasing; playful reads
// invite matching energy; low confidence stays neutral/short.
export function responseGuidance(readOrText, context = {}) {
  const read = typeof readOrText === 'string' || readOrText == null
    ? readEmotion(readOrText ?? '', context) : readOrText;
  const base = {
    primary: read.primary, confidence: read.confidence,
    playful: Boolean(read.playful), genuineDistress: Boolean(read.genuineDistress)
  };
  if (read.crisis) {
    return {
      ...base, mode: 'support', tone: 'plain-and-serious',
      roastAllowed: false, teasingAllowed: false, askFollowUp: true,
      brevity: 'short', escalate: true,
      do: ['be direct and human', 'ask if they are safe right now',
        'encourage telling someone they trust / local crisis line'],
      avoid: ['jokes', 'roasting', 'changing the subject', 'poster quotes']
    };
  }
  if (read.genuineDistress || read.primary === 'genuinely-upset'
    || read.primary === 'uncomfortable') {
    return {
      ...base, mode: read.primary === 'uncomfortable' ? 'back-off' : 'de-escalate',
      tone: 'plain-and-brief', roastAllowed: false, teasingAllowed: false,
      askFollowUp: read.primary !== 'uncomfortable', brevity: 'short',
      escalate: false,
      do: ['drop the bit immediately', 'acknowledge plainly', 'give space'],
      avoid: ['roasting', 'teasing', 'arguing the point', 'forced cheer']
    };
  }
  if (read.confidence < 0.18) {
    return {
      ...base, mode: 'neutral', tone: 'casual', roastAllowed: false,
      teasingAllowed: false, askFollowUp: false, brevity: 'short',
      escalate: false, do: ['reply normally, short'],
      avoid: ['over-reading the mood']
    };
  }
  if (read.primary === 'sad' || read.primary === 'disappointed') {
    return {
      ...base, mode: 'gentle-check-in', tone: 'warm-plain',
      roastAllowed: false, teasingAllowed: false, askFollowUp: true,
      brevity: 'short', escalate: false,
      do: ['short real check-in', 'offer food/water/company, not advice'],
      avoid: ['roasting', 'motivational posters', 'minimizing']
    };
  }
  if (read.playful || read.primary === 'playful-aggressive') {
    return {
      ...base, mode: 'join-playful', tone: 'match-energy',
      roastAllowed: true, teasingAllowed: true, askFollowUp: false,
      brevity: 'short', escalate: false,
      do: ['clap back in kind', 'keep it about the take, not the person'],
      avoid: ['escalating past the bit', 'bringing up real insecurities']
    };
  }
  if (read.primary === 'confused') {
    return {
      ...base, mode: 'clarify', tone: 'plain', roastAllowed: false,
      teasingAllowed: false, askFollowUp: true, brevity: 'short',
      escalate: false, do: ['answer the actual question simply'],
      avoid: ['roasting the confusion', 'over-explaining']
    };
  }
  if (read.primary === 'embarrassed') {
    return {
      ...base, mode: 'deflect-kindly', tone: 'light',
      roastAllowed: false, teasingAllowed: read.confidence < 0.4,
      askFollowUp: false, brevity: 'short', escalate: false,
      do: ['move the spotlight off them', 'normalize it in one line'],
      avoid: ['piling on', 'repeating the embarrassing part']
    };
  }
  if (read.primary === 'frustrated' || read.primary === 'annoyed') {
    return {
      ...base, mode: 'acknowledge', tone: 'dry-sympathetic',
      roastAllowed: false, teasingAllowed: false, askFollowUp: false,
      brevity: 'short', escalate: false,
      do: ['name the annoying thing', 'offer the fix if there is one'],
      avoid: ['telling them to relax', 'roasting']
    };
  }
  if (read.primary === 'sarcastic') {
    return {
      ...base, mode: 'dry-return', tone: 'deadpan',
      roastAllowed: true, teasingAllowed: true, askFollowUp: false,
      brevity: 'short', escalate: false,
      do: ['return it dry, one line'], avoid: ['explaining the sarcasm']
    };
  }
  if (read.primary === 'happy' || read.primary === 'excited') {
    return {
      ...base, mode: 'match-energy', tone: 'upbeat',
      roastAllowed: false, teasingAllowed: true, askFollowUp: false,
      brevity: 'short', escalate: false,
      do: ['celebrate briefly', 'ask the one follow-up that matters'],
      avoid: ['dampening it', 'making it about you']
    };
  }
  if (read.primary === 'interested') {
    return {
      ...base, mode: 'engage', tone: 'curious',
      roastAllowed: false, teasingAllowed: true, askFollowUp: true,
      brevity: 'medium', escalate: false,
      do: ['actually answer', 'give the interesting detail first'],
      avoid: ['one-word shutdown']
    };
  }
  return {
    ...base, mode: 'neutral', tone: 'casual', roastAllowed: false,
    teasingAllowed: false, askFollowUp: false, brevity: 'short',
    escalate: false, do: ['reply normally, short'],
    avoid: ['over-reading the mood']
  };
}

export const guidanceForEmotion = responseGuidance;
