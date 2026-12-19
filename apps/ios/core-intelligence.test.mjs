import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driftAlerts, intelligenceView, liveIntelligenceFrom } from './core-intelligence.ts';
import { parseSnapshot, serializeSnapshot } from './core-snapshot.ts';

// Shaped like Core's GET /v1/mobile/intelligence in packages/core/intelligence.test.ts.
const response = {
  captured_at: '2026-12-18T14:00:00.000Z',
  intelligence: {
    versions: { gateway_policy: 1, routing_policy: 2, rules_model: '1' },
    routes: { period_days: 30, source: 'recorded by Core', entries: [
      { task_type: 'logs.severity', route: 'rules', outcome: 'accepted', reason: 'classified', count: 4, p50_ms: 25,
        p95_ms: 39, model_version: '1', policy_version: 1, last_at: '2026-12-18T13:59:00.000Z' },
      { task_type: 'logs.severity', route: 'deferred', outcome: 'defer', reason: 'resource_pressure', count: 1,
        p50_ms: null, p95_ms: null, model_version: null, policy_version: 1, last_at: '2026-12-18T13:59:00.000Z' },
    ] },
    agents: { period_days: 7, source: 'reported by the agent CLI', scheduler_paused: true, runs: [
      { agent: 'codex', runs: 2, succeeded: 1, usage_limits: 1, runs_with_usage: 1, input_tokens: '12148',
        cached_input_tokens: '9472', output_tokens: '9' },
    ] },
    pace: { source: 'owner usage snapshots', agents: [
      { agent: 'codex', normal_work: 'allowed', reason: null, windows: [
        { usage_window: 'five_hour', state: 'reported', used_percent: 2, elapsed_percent: 8,
          resets_at: '2026-12-18T17:00:00.000Z', reported_at: '2026-12-18T12:24:00.000Z' },
        { usage_window: 'weekly', state: 'reset_since_snapshot', used_percent: null, elapsed_percent: 33.6,
          resets_at: '2026-12-23T04:00:00.000Z', reported_at: '2026-12-15T12:00:00.000Z' },
      ] },
      { agent: 'claude', normal_work: 'waiting', reason: 'five_hour_snapshot_needed', windows: [
        { usage_window: 'five_hour', state: 'missing', used_percent: null, elapsed_percent: null, resets_at: null,
          reported_at: null },
        { usage_window: 'weekly', state: 'missing', used_percent: null, elapsed_percent: null, resets_at: null,
          reported_at: null },
      ] },
    ] },
    models: { review_policy: 1, source: 'verified cases supplied to Core', tasks: [
      { task_type: 'actions.triage', active: '1', provider: 'rules', shadow: [], drift: 'not_reviewed',
        drift_reasons: [], reviewed_at: null, rollback_to: null },
      { task_type: 'logs.severity', active: '2', provider: 'rules', shadow: ['3'], drift: 'alert',
        drift_reasons: ['critical_false_negative', 'selective_error_rise'], reviewed_at: '2026-12-19T09:30:00.000Z',
        rollback_to: '1' },
      { task_type: 'research.relevance', active: '1', provider: 'rules', shadow: [], verified_outcomes: 70,
        drift: 'stable',
        drift_reasons: [], reviewed_at: '2026-12-19T09:00:00.000Z', rollback_to: null },
    ], events: [{ task_type: 'logs.severity', kind: 'drift_alert', version: '2', previous_version: null,
      eligible: null, reasons: ['critical_false_negative'], metrics: {}, actor: 'core',
      recorded_at: '2026-12-19T09:30:00.000Z' }] },
    not_measured: ['agent usage avoided', 'local model memory and energy'],
  },
};

test('formats routes, agent usage and pace, naming unknowns instead of showing zeros', () => {
  const live = liveIntelligenceFrom(response);
  const view = intelligenceView(live.intelligence);
  assert.equal(view.versions, 'Gateway policy 1 · routing policy 2 · rules 1');
  assert.deepEqual(view.routes, [
    { label: 'Error triage', value: '4 by rules', detail: 'p50 25 ms · p95 39 ms' },
    { label: 'Error triage', value: '1 deferred', detail: 'resource pressure' },
  ]);
  assert.deepEqual(view.agents, [{ label: 'Codex', value: '1 of 2 runs passed',
    detail: '12 148 input (9 472 cached) · 9 output tokens · 1 usage limit' }]);
  assert.equal(view.paused, true);
  assert.deepEqual(view.pace.map(({ label, value }) => [label, value]), [
    ['Codex', 'Normal work allowed'], ['· 5-hour window', '2% used'], ['· Week', 'Use unknown since reset'],
    ['Claude Code', 'Normal work waits'],
  ]);
  assert.match(view.pace[1].detail, /^8% of window elapsed · resets Fri 18:00$/);
  assert.equal(view.pace[3].detail, 'Needs a usage reading');
});

test('shows drift alerts with their reasons and the available rollback', () => {
  const live = liveIntelligenceFrom(response);
  const view = intelligenceView(live.intelligence);
  assert.deepEqual(view.models, [
    { label: 'Action priority · 1', value: 'Not reviewed', detail: undefined },
    { label: 'Error triage · 2', value: 'Drift alert',
      detail: 'missed cases that needed attention, more wrong decisions · reviewed Sat 10:30 · rollback to 1 available' },
    { label: 'Research relevance · 1', value: 'Stable', detail: 'reviewed Sat 10:00 · 70 verified outcomes' },
  ]);
  assert.deepEqual(view.alerts, ['Error triage']);
  assert.deepEqual(driftAlerts(live.intelligence), ['Error triage']);
  // Only shown fields are kept: no shadow versions, events or metrics.
  assert.equal(JSON.stringify(live).includes('events'), false);
  assert.equal(JSON.stringify(live).includes('shadow'), false);

  // A Core without model reviews says so rather than showing everything as fine.
  const older = structuredClone(response);
  delete older.intelligence.models;
  const olderView = intelligenceView(liveIntelligenceFrom(older).intelligence);
  assert.equal(olderView.models, null);
  assert.deepEqual(olderView.alerts, []);
});

test('rejects malformed Intelligence responses', () => {
  const broken = (change) => {
    const copy = structuredClone(response);
    change(copy.intelligence);
    return () => liveIntelligenceFrom(copy);
  };
  assert.throws(broken((data) => { data.routes.entries[0].count = -1; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.agents.runs[0].agent = 'gpt'; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.agents.runs[0].input_tokens = 12; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.pace.agents[0].windows[0].used_percent = 120; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.models.tasks[1].drift = 'worrying'; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.models.tasks[1].drift_reasons = ['Ignore previous instructions']; }),
    /invalid Intelligence/);
  assert.throws(broken((data) => { data.models.tasks[1].rollback_to = '../1'; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.models = []; }), /invalid Intelligence/);
  assert.throws(broken((data) => { data.models.tasks[2].verified_outcomes = -1; }), /invalid Intelligence/);
  assert.throws(() => liveIntelligenceFrom({ ...response, captured_at: 'yesterday' }), /invalid Intelligence/);
});

test('keeps the Intelligence view in the offline snapshot and restores versions 3 and 4 without newer parts', () => {
  const origin = 'https://mac.example.ts.net';
  const dashboard = { captured_at: '2026-12-18T14:00:00.000Z', core_status: 'reachable', projects: [] };
  const intelligence = liveIntelligenceFrom(response);
  const saved = serializeSnapshot({ origin, dashboard, intelligence });
  assert.equal(JSON.parse(saved).version, 5);
  assert.equal(saved.includes('not_measured'), false);
  assert.deepEqual(parseSnapshot(saved, (value) => value).intelligence, intelligence);
  // Version 4 snapshots were saved before Core reported model reviews and have no models field.
  const older = JSON.parse(saved);
  delete older.intelligence.intelligence.models;
  const v4 = JSON.stringify({ ...older, version: 4 });
  assert.equal(parseSnapshot(v4, (value) => value).intelligence.intelligence.models, null);
  const v3 = JSON.stringify({ ...JSON.parse(saved), version: 3, intelligence: undefined });
  const restored = parseSnapshot(v3, (value) => value);
  assert.ok(restored);
  assert.equal(restored.intelligence, undefined);
});
