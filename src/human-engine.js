// Human local dialogue engine — discourse understanding feeding a
// response planner/composer. This is the primary local brain:
// speech-act + entity + stance + emotion + thread read first,
// then a planned move (answer/ack/react/ask/disagree/support/
// silence) composed from human-written fragments. The old
// template-slot engine remains only as a fallback for shapes this
// layer declines (identity/appearance/stance-question specials).
import { analyzeDiscourse } from './discourse.js';
import { composeResponse, isBannedLine } from './composer.js';

const INTENT = {
  'question-factual': 'factual',
  'question-opinion': 'opinion-question',
  'question-yesno': 'yesno',
  'question-howto': 'factual',
  'question-identity': 'factual',
  'question-clarification': 'clarify',
  ack: 'ack', agreement: 'opinion', disagreement: 'opinion',
  statement: 'statement', greeting: 'greeting', farewell: 'farewell',
  thanks: 'thanks', apology: 'ack', insult: 'insult',
  compliment: 'statement', vent: 'vent', joke: 'funny',
  request: 'request', reaction: 'react', empty: 'ambient'
};

const CATEGORY = {
  ack: 'statement', answer: 'factQuestion', react: 'statement',
  ask: 'questionBack', joke: 'reactLaugh', disagree: 'disagree',
  support: 'venting', silence: 'statement'
};

// Shapes the legacy meaning banks handle better (rate-me, who-is-
// cash, appearance defense, role requests are upstream). Decline
// so brain falls through to generateReply for those.
const DECLINE = [
  /\b(rate me|do u fw me|do you fw me|fw me or)\b/i,
  /\bwho (the fuck |tf )?is (cash|zo|jo|jarvis)\b/i,
  /\b(is|are) \w+ (ugly|chopped|hot|pretty)\b/i,
  /\bdo u think im ugly\b/i,
  /\b(put me on|give me) (the )?\w+ role\b/i
];

function choiceOptions(text) {
  const m = String(text ?? '').toLowerCase()
    .replace(/^(changing topic,?|anyway,?|ok so,?|yo,?)\s+/, '')
    .match(/^([a-z][a-z ]{0,20}?)\s+or\s+([a-z][a-z ]{0,20}?)\??$/);
  if (!m) return [];
  const clean = (s) => s.trim().replace(/\b(please|tho|though)\b/g, '').trim();
  const opts = [clean(m[1]), clean(m[2])].filter((s) => s && s.split(' ').length <= 3);
  return opts.length === 2 ? opts : [];
}

// rec + rich (brain engineOpts payload) + opts -> picked shape
// {text, parts, category, style, archetype, confidence, cleanAnswer,
//  silence, discourse, plan} or null to fall back.
export function humanReply(rec, rich, opts = {}) {
  const text = String(rich.text ?? opts.text ?? '');
  if (!text.trim()) return null;
  if (DECLINE.some((re) => re.test(text))) return null;
  const directed = opts.directed ?? rich.directed ?? true;
  const cleanText = text.replace(
    /^(changing topic|anyway|wait forget that|forget that|new topic),?\s+/i, '');
  const discourse = analyzeDiscourse(cleanText, {
    botNames: rich.names ?? [rec?.label].filter(Boolean),
    directed,
    isDM: rich.isDM,
    authorIsBot: rich.fromBot,
    recentLines: rich.recentLines ?? [],
    topic: opts.topic ?? null,
    topicAt: opts.topicAt ?? null,
    now: rich.now ?? Date.now()
  });
  // Ambient silence: not addressed, closure/factual/ack between
  // other people — a human bot says nothing.
  if (!directed && discourse.recommendation === 'stay-silent') {
    return {
      text: '', parts: [], category: 'statement', style: 'silence',
      archetype: rich.profile?.archetype ?? null, confidence: 0.9,
      silence: true, cleanAnswer: false, discourse, plan: null
    };
  }
  const options = choiceOptions(cleanText);
  const answer = discourse.guidance?.suggestedReply
    ?? discourse.answerability?.fact ?? null;
  const stancePolarity = discourse.stance?.polarity;
  const composed = composeResponse({
    text,
    intent: /\b(gn|goodnight|gotta go|i gotta go|bye|later)\b/i.test(cleanText) && cleanText.split(/\s+/).length<=6 ? 'farewell'
      : /\byes or no\b/i.test(cleanText) ? 'choice'
      : /^what would (u|you) do\b/i.test(cleanText) ? 'opinion-question'
      : /^(u|you) (like|love|hate|fw)\b/i.test(cleanText)
        ? 'opinion-question'
      : options.length ? 'choice'
      : discourse.speechAct === 'statement' && discourse.topic
        && (discourse.stance?.polarity !== 'neutral'
          || /\b(clears|better|worse|overrated|underrated|best|worst|trash|elite|goated|washed|fell off)\b/i.test(text))
        ? 'opinion'
        : (INTENT[discourse.speechAct] ?? 'statement'),
    topic: discourse.topic ?? undefined,
    claim: discourse.speechAct === 'statement' ? cleanText : undefined,
    stance: undefined,
    mood: discourse.emotion?.label,
    answer: answer ?? undefined,
    options: /\byes or no\b/i.test(cleanText) ? ['yes', 'no'] : options,
    directed,
    ambient: !directed,
    isQuestion: discourse.isQuestion,
    speaker: rich.speakerName
  }, {
    personality: rich.profile,
    botId: rec?.id ?? rec?.label,
    recentLines: rich.recentLines ?? [],
    directed,
    ambient: !directed,
    rng: typeof opts.rng === 'function' ? opts.rng : Math.random,
    now: rich.now ?? Date.now()
  });
  if (!composed || composed.act === 'silence' || !composed.text) {
    if (!directed) {
      return {
        text: '', parts: [], category: 'statement', style: 'silence',
        archetype: rich.profile?.archetype ?? null, confidence: 0.8,
        silence: true, cleanAnswer: false, discourse,
        plan: composed?.plan ?? null
      };
    }
    return null; // directed never silences here; legacy floor answers
  }
  if (isBannedLine(composed.text)) return null;
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  // Joke request gets an actual joke, not a tease.
  if (/\b(tell me a joke|make me laugh|say something funny)\b/i.test(cleanText)) {
    const jokes = [
      'i told my wifi a joke, now it wont stop buffering the punchline',
      'my sleep schedule and i are in a toxic relationship',
      'i put my phone on airplane mode, still not flying anywhere',
      'adulting is just googling how to do stuff you watched your parents do',
      'my wallet is like an onion, opening it makes me cry',
      'i run like the wifi is down, only when i have to'
    ];
    composed.text = jokes[Math.floor(rng() * jokes.length) % jokes.length];
    composed.parts = [composed.text];
  }
  // Greeting replies must read as greetings.
  if (discourse.speechAct === 'greeting'
    && !/\b(yo|hey|hi|hello|sup|wsg|whats up|whats good|gm|gn|morning|night|u good|wyd)\b/i
      .test(composed.text)) {
    const greet = ['yo', 'hey', 'whats good', 'yo whats up', 'hey, u good'];
    composed.text = greet[Math.floor(rng() * greet.length) % greet.length];
    composed.parts = [composed.text];
  }
  // Opinion/react replies anchor to the topic, not a bare pronoun.
  if (discourse.topic && ['react', 'disagree', 'ask', 'joke'].includes(composed.act)
    && !composed.text.toLowerCase().includes(discourse.topic)) {
    composed.text = composed.text.replace(/^(that|it)\b/i, discourse.topic);
    if (!composed.text.toLowerCase().includes(discourse.topic)) {
      composed.text = `${discourse.topic}? ${composed.text}`;
    }
    composed.parts = [composed.text];
  }
  // Anchor support to the actual thing they vented about.
  if (composed.act === 'support' && discourse.topic
    && !composed.text.toLowerCase().includes(discourse.topic)) {
    composed.text = `damn, the ${discourse.topic} thing? ${composed.text}`;
    composed.parts = [composed.text];
  }
  const cleanAnswer = composed.act === 'answer'
    || discourse.speechAct === 'question-factual';
  // Factual/ack: exactly one part, no split garbage.
  const parts = (cleanAnswer || composed.act === 'ack')
    ? [composed.text.replace(/\s*\n\s*/g, ' ')]
    : (composed.parts?.length ? composed.parts : [composed.text]);
  return {
    text: parts.join(' '),
    parts,
    category: discourse.speechAct === 'insult' ? 'insultReply'
      : discourse.speechAct === 'greeting' ? 'greeting'
      : discourse.speechAct === 'vent' ? 'venting'
      : (CATEGORY[composed.act] ?? 'statement'),
    style: composed.act, source: 'human-engine',
    archetype: rich.profile?.archetype ?? null,
    confidence: discourse.confidence ?? 0.8,
    cleanAnswer,
    silence: false,
    discourse,
    plan: composed.plan ?? null
  };
}

export { analyzeDiscourse };
