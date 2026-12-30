// v3.7 observability: structured log fields, redaction depth,
// content omission, metrics counters/latency, alert metrics shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatLogs, logEvent, metricsSnapshot, newCorrelationId,
  observeLatency, recentLogs, recordMetric, redact, resetMetrics
} from '../src/logging.js';
import { alertMetrics, raiseIssue } from '../src/alerts.js';

test('structured entry keeps legacy fields + adds severity/component/event/correlation', () => {
  const e = logEvent('reply', {
    bot: 'zo', kind: 'convo', component: 'chat',
    correlationId: 'turn-abc123', detail: 'ok'
  });
  assert.equal(e.kind, 'reply');
  assert.equal(e.event, 'reply');
  assert.equal(e.sendKind, 'convo');
  assert.equal(e.level, 'info');
  assert.equal(e.severity, 'info');
  assert.equal(e.component, 'chat');
  assert.equal(e.correlationId, 'turn-abc123');
  assert.ok(Number.isFinite(e.ts));
  assert.match(e.at, /^\d{4}-\d{2}-\d{2}T/);
  // Caller cannot forge reserved fields.
  const forged = logEvent('boot', {
    at: 'x', level: 'error', severity: 'error', event: 'hacked', ts: 1
  });
  assert.equal(forged.level, 'info');
  assert.equal(forged.event, 'boot');
  assert.notEqual(forged.ts, 1);
  // Component derives from kind prefix; correlation id generated.
  const derived = logEvent('backup-failed', { detail: 'disk' }, 'error');
  assert.equal(derived.component, 'backup');
  assert.ok(derived.correlationId.length >= 8);
  assert.notEqual(newCorrelationId(), newCorrelationId());
  // Filters: component + correlation.
  assert.ok(recentLogs({ component: 'chat' })
    .some((x) => x.correlationId === 'turn-abc123'));
  assert.equal(
    recentLogs({ correlationId: 'turn-abc123' }).length, 1);
  assert.match(formatLogs([e]), /reply \(chat\) \[zo\] ok #turn-abc/);
});

test('redaction covers Gemini shapes, bearer, env assignments, nested secrets', () => {
  assert.doesNotMatch(redact('k AIzaSyA1234567890abcdefghij'), /AIzaSy/);
  assert.doesNotMatch(redact('k AQ.Ab8RN61234567890abcdefghij'), /Ab8RN6/);
  assert.doesNotMatch(redact('Authorization: Bearer abc.def.ghi'), /abc\.def/);
  assert.doesNotMatch(
    redact('GROQ_API_KEY=gsk_1234567890abcdefghij'), /gsk_1234/);
  const e = logEvent('test-redact', {
    token: 'should-not-appear',
    nested: { apiKey: 'also-secret', note: 'id 123456789012345678' },
    list: ['gsk_1234567890abcdefghijklmnop']
  });
  const blob = JSON.stringify(e);
  assert.doesNotMatch(blob, /should-not-appear|also-secret|gsk_1234/);
  assert.doesNotMatch(blob, /123456789012345678/);
  assert.equal(e.token, '[redacted]');
  assert.equal(e.nested.apiKey, '[redacted]');
});

test('content-named fields are omitted, only length kept', () => {
  const e = logEvent('test-content', {
    content: 'private user words here',
    prompt: 'system prompt text',
    detail: 'operator context'
  });
  assert.match(e.content, /content omitted: 23 chars/);
  assert.doesNotMatch(JSON.stringify(e), /private user|system prompt/);
  assert.equal(e.detail, 'operator context');
});

test('metrics: auto counters, explicit counters, latency histogram, snapshot is plain', () => {
  resetMetrics();
  logEvent('reply', { bot: 'zo', component: 'chat', latencyMs: 120 });
  logEvent('quality-gate', { bot: 'zo', detail: 'echo' });
  logEvent('ai-fallback', { outcome: 'fallback' });
  logEvent('backup-failed', { detail: 'disk' }, 'error');
  recordMetric('custom.thing', 3);
  observeLatency('chat', 30);
  observeLatency('chat', 9000);
  const snap = metricsSnapshot();
  assert.equal(snap.counters['replies.sent'], 1);
  assert.equal(snap.counters['quality_gate.rejections'], 1);
  assert.ok(snap.counters['fallbacks.total'] >= 1);
  assert.equal(snap.counters['backups.failed'], 1);
  assert.ok(snap.counters['failures.total'] >= 1);
  assert.equal(snap.counters['custom.thing'], 3);
  assert.equal(snap.latency.chat.count, 3);
  assert.equal(snap.latency.chat.maxMs, 9000);
  assert.ok(snap.latency.chat.avgMs > 0);
  assert.equal(snap.latency.chat.buckets.length,
    snap.latency.chat.bucketsMs.length);
  // Snapshot round-trips through JSON and carries no content.
  assert.deepEqual(JSON.parse(JSON.stringify(snap)).counters,
    snap.counters);
  assert.ok(snap.uptimeMs >= 0);
  // Bad input is refused, not thrown.
  assert.equal(recordMetric('', 1), null);
  assert.equal(observeLatency('chat', -5), null);
  assert.equal(observeLatency('chat', Number.NaN), null);
});

test('alertMetrics is counters-only', () => {
  const state = {};
  raiseIssue(state, { kind: 'bot-died', subject: 'zo', detail: 'gone' });
  raiseIssue(state, { kind: 'backup-failed', subject: 'state' });
  const m = alertMetrics(state);
  assert.equal(m.active, 2);
  assert.equal(m.activeByKind['bot-died'], 1);
  assert.equal(m.counters['alerts.raised'], 2);
  assert.doesNotMatch(JSON.stringify(m), /zo|gone/);
});
