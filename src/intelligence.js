// Unified Intelligence orchestration (v3.5). One pipeline, one
// perception: global context + individual identity → memory →
// relationship → conversational reasoning → social decision →
// generation context → quality evaluation. Every subsystem read
// happens once here and feeds a single context package, so local
// generation, free-LLM prompting and candidate ranking never
// process the same context twice or contradict each other.
//
// This module decides and packages; it never sends. chat.js owns
// Discord delivery, brain.js owns generation.

import { classifyIntent, socialDecision } from './intent.js';
import { resolveReferences } from './reference.js';
import { readEmotion, responseGuidance } from './emotion.js';
import { lengthForContext } from './human.js';
import {
  generationPlan, identityFor, participationDecision, stanceFor
} from './personality.js';
import { dueEpisodicCallbacks, retrieveMemories } from './memory-long.js';
import { pacingDecision } from './conversation-pacing.js';
import { buildContextPackage } from './context-package.js';

const safe = (fn, fallback = null) => {
  try { return fn() ?? fallback; } catch { return fallback; }
};

// processTurn({ state, rec, text, speaker, userId, guildId,
//   channelId, directed, thread, recentLines, familiarity,
//   topic, others, vibe, mood, userControls, now, rng })
// → unified turn package (see docs/ARCHITECTURE.md).
export function processTurn(input = {}) {
  const {
    state = null, rec = {}, text = '', userId = null,
    guildId = null, channelId = null, directed = false,
    thread = null, recentLines = [], familiarity = null,
    topic = null, others = [], vibe = 'normal', mood = null,
    userControls = null, now = Date.now(), rng = Math.random
  } = input;
  const previousText = [...recentLines].reverse()
    .find((l) => typeof l === 'string') ?? null;

  // Conversational reasoning: intent + references + emotion, once.
  const intent = safe(() => classifyIntent(text, {
    names: [rec.label].filter(Boolean), previousText, familiarity,
    topic, directed
  }), { intent: 'statement', mode: 'casual', confidence: 0.3 });
  const references = safe(() => resolveReferences(text, {
    thread, recentLines, topic,
    entities: thread?.entities ?? input.entities ?? []
  }), null);
  const emotion = safe(() => readEmotion(text, {
    familiarity: typeof familiarity === 'number' ? familiarity : null,
    banter: intent.mode === 'teasing' || intent.intent === 'sarcasm'
  }), null);
  const emotionGuidance = emotion
    ? safe(() => responseGuidance(emotion), null) : null;

  // Individual identity: stance + generation plan + participation.
  const identity = safe(() => identityFor(rec), null);
  const aboutMatch = String(text).match(
    /\b(?:about|on|of)\s+([a-z][a-z0-9 -]{1,30}?)(?:\?|$)/i);
  const stanceTopic = references?.resolvedTopic ?? topic
    ?? (aboutMatch ? aboutMatch[1].trim() : null);
  const stance = stanceTopic
    ? safe(() => stanceFor(rec, stanceTopic), null) : null;
  const plan = safe(() => generationPlan(rec, {
    intent: intent.intent, mode: intent.mode, topic: stanceTopic,
    emotion: emotion?.primary, familiarity
  }), null);
  const participation = safe(() => participationDecision(rec, {
    directed, intent: intent.intent, topic: stanceTopic,
    familiarity, rng
  }), null);

  // Memory engine: relevance retrieval + due episodic callbacks.
  const memories = state && userId
    ? safe(() => retrieveMemories(state, text, {
      guildId, userId, channelId, now, limit: 5,
      contextTopics: [stanceTopic].filter(Boolean)
    }), []) : [];
  const episodicDue = state && userId
    ? safe(() => dueEpisodicCallbacks(state, {
      now, userId, guildId, text, topic: stanceTopic, commit: false
    }), []) : [];

  // Social decision: speak / silence / react + pacing.
  const social = safe(() => socialDecision(text, {
    directed, intent, familiarity, thread
  }), null);
  const serious = intent.intent === 'distress'
    || emotionGuidance?.supportOnly === true
    || emotionGuidance?.roastAllowed === false;
  const pacing = pacingDecision({
    directed, intent: intent.intent, serious,
    humanFlowPerMin: input.humanFlowPerMin,
    humansTalking: input.humansTalking,
    botShare: input.botShare,
    energy: plan?.energy ?? identity?.energy ?? 0.5,
    questionOpen: intent.needsAnswer, rng
  });
  const speak = directed
    ? true
    : pacing.action === 'reply'
      && social?.action !== 'silence'
      && participation?.speak !== false;

  // Length by situation: two words or a paragraph.
  const length = lengthForContext({
    intent, mode: intent.mode,
    topicDepth: thread?.turns ?? input.topicDepth ?? 0,
    seriousness: intent.seriousness ?? (serious ? 1 : 0),
    inputLength: text,
    personality: plan ?? identity ?? undefined
  });

  const contextPackage = buildContextPackage({
    rec,
    profile: { ...(identity ?? {}), archetype: identity?.archetype },
    opinions: stance ? [stance] : [],
    mood, familiarity, userControls,
    topic: stanceTopic, recentLines, others, vibe,
    memories: memories.map((m) => m.detail ?? m.topic).filter(Boolean),
    emotion: emotion
      ? {
        primary: emotion.primary, confidence: emotion.confidence,
        supportOnly: serious
      }
      : null,
    intent: intent.intent, length
  });

  return {
    intent, references, emotion, emotionGuidance,
    identity, stance, plan, participation,
    memories, episodicDue, social, pacing, speak, length,
    contextPackage,
    resolvedText: references?.resolvedText ?? text,
    resolvedTopic: stanceTopic
  };
}

// Quality evaluation gate for a generated candidate against the
// unified turn: repetition, generic-AI tells, length, support.
export function evaluateCandidate(text, turn = {}) {
  const out = String(text ?? '').trim();
  const problems = [];
  if (!out) problems.push('empty');
  if (/\b(as an ai|great question|certainly|in conclusion|furthermore)\b/i
    .test(out)) problems.push('generic-ai');
  const words = out.split(/\s+/).filter(Boolean).length;
  const max = turn.length?.maxWords;
  if (max && words > max * 2) problems.push('far-too-long');
  if ((turn.emotionGuidance?.supportOnly
    || turn.emotionGuidance?.roastAllowed === false)
    && /\b(lol|lmao|skill issue|ratio)\b/i.test(out)) {
    problems.push('roast-during-support');
  }
  return { ok: problems.length === 0, problems, words };
}
