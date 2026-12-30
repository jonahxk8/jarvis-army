// Human local dialogue engine — discourse understanding feeding a
// response planner/composer. This is the primary local brain:
// speech-act + entity + stance + emotion + thread read first,
// then a planned move (answer/ack/react/ask/disagree/support/
// silence) composed from human-written fragments. The old
// template-slot engine remains only as a fallback for shapes this
// layer declines (identity/appearance/stance-question specials).
import { analyzeDiscourse } from './discourse.js';
import { composeResponse, isBannedLine } from './composer.js';
import { textureParts } from './human-texture.js';
import {
  analyzeTurnUnderstanding, understandingReply, SEMANTIC_TO_COMPOSER
} from './understanding-bridge.js';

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
  advice: 'advice', story: 'story',
  challenge: 'challenge', tease: 'tease',
  hypothetical: 'hypothetical', 'follow-up': 'followup',
  relay: 'relay',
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
    // Multi-person read (child B): who else is in the room, so
    // "maya what do you think" is not mistaken for bot address.
    participants: rich.participants ?? rich.reasoning?.participants
      ?? opts.participants ?? [],
    otherNames: rich.otherNames ?? opts.otherNames ?? [],
    speakerName: rich.speakerName ?? null,
    topic: opts.topic ?? rich.topic ?? null,
    topicAt: opts.topicAt ?? null,
    now: rich.now ?? Date.now()
  });
  // Addressed to another person by name, and nobody explicitly
  // directed this bot to answer: silence, even if `directed`
  // defaulted true upstream. An explicit directed flag (chat
  // chose this bot) or a DM always wins.
  const explicitDirected = opts.directed === true;
  if (!explicitDirected && !rich.isDM
      && discourse.directedness?.audience === 'other-person'
      && discourse.directedness?.hints?.includes('also-addresses-other')) {
    return {
      text: '', parts: [], category: 'statement', style: 'silence',
      archetype: rich.profile?.archetype ?? null, confidence: 0.9,
      silence: true, cleanAnswer: false, discourse, plan: null
    };
  }
  // Group-addressed ("chat is he serious", "everyone agree with
  // me") with no bot named and no explicit direction: the
  // planner's ambient join chance decides, like a person in the
  // room choosing whether to chime in.
  const groupAmbient = !explicitDirected && !rich.isDM
    && discourse.directedness?.audience === 'group'
    && !discourse.directedness?.addressedName;
  const effectiveDirected = directed && !groupAmbient;
  // Ambient silence: not addressed, closure/factual/ack between
  // other people — a human bot says nothing.
  if (!directed && discourse.recommendation === 'stay-silent') {
    return {
      text: '', parts: [], category: 'statement', style: 'silence',
      archetype: rich.profile?.archetype ?? null, confidence: 0.9,
      silence: true, cleanAnswer: false, discourse, plan: null
    };
  }
  // Understanding bridge (directed turns only): knowledge /
  // thread reasoning / negation / temporal / instruction
  // constraints / clarification / honest uncertainty. Anything
  // it cannot settle returns null and the composer answers.
  let analysis = null;
  if (effectiveDirected || rich.isDM) {
    try {
      analysis = analyzeTurnUnderstanding({
        text: cleanText,
        recentLines: rich.recentLines ?? [],
        botNames: rich.names ?? [rec?.label].filter(Boolean),
        speakerName: rich.speakerName ?? null,
        now: rich.now ?? Date.now(),
        discourse
      });
      const understood = understandingReply({
        text: cleanText,
        recentLines: rich.recentLines ?? [],
        botNames: rich.names ?? [rec?.label].filter(Boolean),
        speakerName: rich.speakerName ?? null,
        now: rich.now ?? Date.now(),
        discourse,
        rng: typeof opts.rng === 'function' ? opts.rng : Math.random,
        analysis
      });
      if (understood?.text && !isBannedLine(understood.text)) {
        // Factual bridge answers get the same clean-but-casual
        // texture composer factual answers always had. Code and
        // format-constrained answers stay verbatim.
        const constrained = (understood.understanding?.constraints ?? [])
          .length > 0;
        const textured = !constrained
          && ['fact', 'math', 'translation', 'thread', 'temporal',
            'negation'].includes(understood.style)
          ? textureParts([understood.text], {
            profile: rich.profile, mode: 'factual', act: 'answer',
            rng: typeof opts.rng === 'function' ? opts.rng : Math.random,
            allowSplit: false,
            preserve: [rich.speakerName].filter(Boolean)
          })
          : understood.parts;
        return {
          text: textured.join(' '),
          parts: textured,
          category: understood.category ?? 'factQuestion',
          style: understood.style ?? 'answer',
          source: 'human-engine',
          archetype: rich.profile?.archetype ?? null,
          confidence: understood.confidence ?? 0.85,
          cleanAnswer: understood.cleanAnswer !== false,
          silence: false,
          discourse,
          plan: {
            act: understood.category === 'questionBack' ? 'ask' : 'answer',
            subtype: understood.style ?? null
          },
          understanding: understood.understanding ?? null,
          semantic: analysis.semantic
            ? { intent: analysis.semantic.intent,
              confidence: analysis.semantic.confidence }
            : null
        };
      }
    } catch { analysis = null; /* bridge never breaks replies */ }
  }
  const options = choiceOptions(cleanText);
  // Last thing the human said before this turn, so a bare
  // follow-up ("should i stop inviting him", "that was funny
  // right") can anchor to the friend/joke it refers to instead
  // of floating generic. Entries arrive as "name: text" strings
  // (eval/chat) or {text, isBot} objects.
  const recentText = (() => {
    const lines = rich.recentLines ?? [];
    for (let i = lines.length - 1; i >= 0; i--) {
      const e = lines[i];
      if (e && typeof e === 'object') {
        if (e.isBot || e.fromBot || e.role === 'bot') continue;
        const t = String(e.text ?? e.content ?? '').trim();
        if (t && t.toLowerCase() !== cleanText.toLowerCase()) return t;
      } else if (typeof e === 'string') {
        const m = e.match(/^([^:]{1,30}):\s*(.+)$/);
        const speaker = m?.[1]?.toLowerCase();
        if (speaker && (rich.names ?? []).some(
          (n) => String(n).toLowerCase() === speaker)) continue;
        const t = (m ? m[2] : e).trim();
        if (t && t.toLowerCase() !== cleanText.toLowerCase()) return t;
      }
    }
    return '';
  })();
  const answer = discourse.guidance?.suggestedReply
    ?? discourse.answerability?.fact ?? null;
  const stancePolarity = discourse.stance?.polarity;
  let composerIntent = discourse.speechAct === 'advice' ? 'advice'
      : discourse.speechAct === 'story' ? 'story'
      // Detail continuation of a vent/story ("thats the second
      // time this month" after the car vent) stays in that mode
      // instead of dropping to a random statement reaction.
      : discourse.speechAct === 'statement' && recentText
        && cleanText.split(/\s+/).length <= 10
        && analyzeDiscourse(recentText, { directed: true })
          .speechAct === 'vent' ? 'vent'
      : discourse.speechAct === 'statement' && recentText
        && cleanText.split(/\s+/).length <= 12
        && analyzeDiscourse(recentText, { directed: true })
          .speechAct === 'story' ? 'story'
      : ['challenge', 'tease', 'hypothetical', 'follow-up', 'relay']
          .includes(discourse.speechAct)
        ? INTENT[discourse.speechAct]
      : /\b(gn|goodnight|gotta go|i gotta go|bye|later)\b/i.test(cleanText) && cleanText.split(/\s+/).length<=6 ? 'farewell'
      : /\byes or no\b/i.test(cleanText) ? 'choice'
      : /^what would (u|you) do\b/i.test(cleanText) ? 'opinion-question'
      : /^(u|you) (like|love|hate|fw)\b/i.test(cleanText)
        ? 'opinion-question'
      : options.length ? 'choice'
      : discourse.speechAct === 'statement' && discourse.topic
        && (discourse.stance?.polarity !== 'neutral'
          || /\b(clears|better|worse|overrated|underrated|best|worst|trash|elite|goated|washed|fell off)\b/i.test(text))
        ? 'opinion'
        : (INTENT[discourse.speechAct] ?? 'statement');
  // Semantic fallback: discourse generic (statement/reaction/ack)
  // or low-confidence, but the semantic classifier is sure
  // (>= 0.35) — trust its intent for the composer move. This is
  // what catches paraphrased greetings/farewells/thanks/vents
  // the discourse patterns miss.
  const discourseGeneric = ['statement', 'reaction', 'empty', 'ack']
    .includes(discourse.speechAct) || (discourse.confidence ?? 1) < 0.6;
  if (analysis?.semantic && discourseGeneric
    && analysis.semantic.confidence >= 0.35) {
    const mapped = SEMANTIC_TO_COMPOSER[analysis.semantic.intent];
    // Social moves (greeting/farewell/thanks/apology) at high
    // semantic confidence override even an opinion-shaped
    // composer intent; everything else only overrides the
    // generic statement/ack/react fallbacks.
    const socialOverride = ['greeting', 'farewell', 'thanks', 'apology']
        .includes(analysis.semantic.intent)
      && analysis.semantic.confidence >= 0.55
      && ['statement', 'ack', 'react', 'opinion'].includes(composerIntent);
    if (mapped && mapped !== composerIntent
      && (socialOverride
        || ['statement', 'ack', 'react'].includes(composerIntent))) {
      composerIntent = mapped;
    }
  }
  const composed = composeResponse({
    text,
    intent: composerIntent,
    // Follow-ups/challenges reference the carried topic without
    // naming it ("why tho", "prove it", "and him?"); thread
    // carry is stale-guarded in discourse.
    topic: discourse.topic
      ?? analysis?.resolvedTopic
      ?? (['challenge', 'follow-up', 'hypothetical']
          .includes(discourse.speechAct)
        ? discourse.thread?.carryTopic ?? opts.topic
          ?? rich.topic ?? undefined
        : undefined),
    claim: ['statement', 'challenge', 'follow-up']
        .includes(discourse.speechAct) ? cleanText : undefined,
    subtype: discourse.subtype ?? undefined,
    audience: discourse.directedness?.audience ?? undefined,
    speakerStance: discourse.stance?.polarity === 'positive'
      ? discourse.stance.strength
      : discourse.stance?.polarity === 'negative'
        ? -discourse.stance.strength : undefined,
    targetName: discourse.directedness?.addressedOtherName
      ?? undefined,
    stance: undefined,
    mood: discourse.emotion?.label,
    answer: answer ?? undefined,
    options: /\byes or no\b/i.test(cleanText) ? ['yes', 'no'] : options,
    directed: effectiveDirected,
    ambient: !effectiveDirected,
    recentText,
    isQuestion: discourse.isQuestion,
    speaker: rich.speakerName
  }, {
    personality: rich.profile,
    botId: rec?.id ?? rec?.label,
    recentLines: (rich.recentLines ?? []).map((e) =>
      typeof e === 'string'
        ? e.replace(/^[^:]{1,30}:\s*/, '') : e),
    directed: effectiveDirected,
    ambient: !effectiveDirected,
    rng: typeof opts.rng === 'function' ? opts.rng : Math.random,
    now: rich.now ?? Date.now()
  });
  if (!composed || composed.act === 'silence' || !composed.text) {
    if (!effectiveDirected) {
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
  // Greeting replies must read as greetings (discourse or
  // semantic-fallback greeting alike).
  if ((discourse.speechAct === 'greeting' || composerIntent === 'greeting')
    && !/\b(yo|hey|hi|hello|sup|wsg|whats up|whats good|gm|gn|morning|night|u good|wyd)\b/i
      .test(composed.text)) {
    const greet = ['yo', 'hey', 'whats good', 'yo whats up', 'hey, u good'];
    composed.text = greet[Math.floor(rng() * greet.length) % greet.length];
    composed.parts = [composed.text];
  }
  // Farewell / thanks replies must read as such when the
  // semantic fallback supplied the intent.
  if (composerIntent === 'farewell'
    && !/\b(later|bye|night|peace|see u|see you|gn|goodnight|catch u)\b/i
      .test(composed.text)) {
    const bye = ['later', 'peace', 'see u', 'catch u later'];
    composed.text = bye[Math.floor(rng() * bye.length) % bye.length];
    composed.parts = [composed.text];
  }
  if (composerIntent === 'thanks'
    && !/\b(anytime|ofc|np|no problem|yeah|bet|thanks|thank|fr|real|good|nice|love)\b/i
      .test(composed.text)) {
    const welcome = ['anytime', 'ofc', 'np', 'yeah anytime'];
    composed.text = welcome[Math.floor(rng() * welcome.length) % welcome.length];
    composed.parts = [composed.text];
  }
  // Opinion/react replies anchor to the topic, not a bare pronoun.
  // Vent/joke/story/advice replies are already detail-anchored by
  // the composer; gluing "wifi? " / "damn, the boss thing?" onto
  // them is exactly the template tell this layer exists to kill.
  const detailAnchored = ['vent', 'joke', 'story', 'advice',
      'challenge', 'tease', 'hypothetical', 'follow-up', 'relay']
    .includes(discourse.speechAct)
    || ['funny', 'story', 'advice', 'news-bad']
      .includes(composed.plan?.subtype);
  if (!detailAnchored && discourse.topic
    && ['react', 'disagree', 'ask', 'joke'].includes(composed.act)
    && !composed.text.toLowerCase().includes(discourse.topic)) {
    composed.text = composed.text.replace(/^(that|it)\b/i, discourse.topic);
    if (!composed.text.toLowerCase().includes(discourse.topic)) {
      composed.text = `${discourse.topic}? ${composed.text}`;
    }
    composed.parts = [composed.text];
  }
  // Support anchoring lives in the composer (situation lines name
  // the boss/exam/rent); no "damn, the X thing?" glue here.
  const cleanAnswer = composed.act === 'answer'
    || discourse.speechAct === 'question-factual';
  // Factual/ack: exactly one part, no split garbage.
  const rawParts = (cleanAnswer || composed.act === 'ack')
    ? [composed.text.replace(/\s*\n\s*/g, ' ')]
    : (composed.parts?.length ? composed.parts : [composed.text]);
  // Human texture delivery pass: casual lines ship lowercase /
  // contracted / fragment-shaped with split thoughts, factual
  // stays clean-but-casual in one part, support stays warm.
  // Proper-ish bots keep their slightly-more-proper typing.
  const parts = textureParts(rawParts, {
    profile: rich.profile,
    mode: cleanAnswer ? 'factual'
      : composed.act === 'support' || discourse.speechAct === 'vent'
        ? 'support' : 'casual',
    act: composed.act,
    rng,
    allowSplit: !cleanAnswer && composed.act !== 'ack',
    preserve: [rich.speakerName].filter(Boolean)
  });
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
    plan: composed.plan ?? null,
    understanding: analysis ? {
      semantic: analysis.semantic
        ? { intent: analysis.semantic.intent,
          confidence: analysis.semantic.confidence }
        : null,
      resolvedRefs: analysis.resolvedRefs,
      resolvedTopic: analysis.resolvedTopic,
      unresolved: analysis.unresolved,
      kind: null,
      constraints: []
    } : null,
    semantic: analysis?.semantic
      ? { intent: analysis.semantic.intent,
        confidence: analysis.semantic.confidence }
      : null
  };
}

export { analyzeDiscourse };
