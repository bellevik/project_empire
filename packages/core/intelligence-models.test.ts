import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import fixture from '../../tasks/fixtures/intelligence-drift.json' with { type: 'json' };
import { routeRoutine } from '../intelligence-gateway/routine.ts';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { activeModelResolver } from './intelligence-models.ts';
import { buildMobileApp } from './mobile.ts';
import { actionWaitingText, registerDevice, type PushMessage, type PushSender } from './push.ts';
import { runNotifier } from './push-policy.ts';
import { migrate } from './migrate.ts';

test('drift from a fixture, shadow evaluation, promotion and rollback on PostgreSQL', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  const mobile = buildMobileApp(core, pool);
  let created = false;
  t.after(async () => {
    try {
      await mobile.close();
      await core.close();
      if (created) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await migrate(testConfig);
  const headers = { authorization: `Bearer ${token}` };
  const post = async (path: string, payload: object) =>
    core.inject({ method: 'POST', url: `/v1/intelligence/models/${path}`, headers, payload });
  const models = async () => (await core.inject({ method: 'GET', url: '/v1/intelligence/models', headers })).json();
  const severity = async () => (await models()).tasks.find(({ task_type }: { task_type: string }) =>
    task_type === 'logs.severity');
  const task_type = fixture.task_type;
  const classify = () => routeRoutine({ event: 'core_request_failed' });
  const active = activeModelResolver(pool);
  // With the served version active the gateway asks the real worker. The worker may still defer on host load or
  // its 500 ms deadline on a busy CI runner, so this checks only that the version gate let the call through.
  const served = async () => {
    assert.equal(await active('logs.severity'), '1');
    const receipt = await classify();
    assert.ok(['classified', 'resource_pressure', 'gateway_unavailable'].includes(receipt.reason), receipt.reason);
  };

  // Migration seeds the rules version the worker serves, not yet reviewed.
  assert.equal((await core.inject({ method: 'GET', url: '/v1/intelligence/models' })).statusCode, 401);
  assert.deepEqual(await severity(), { task_type, active: '1', provider: 'rules', shadow: [], verified_outcomes: 0,
    drift: 'not_reviewed', drift_reasons: [], reviewed_at: null, rollback_to: null });
  await served();

  // A stable window records no alert; the fixture's drifted window raises one for rules 1.
  assert.equal((await post('drift', { task_type, baseline: fixture.baseline_v1, recent: fixture.baseline_v1 }))
    .json().status, 'stable');
  const drift = await post('drift', { task_type, baseline: fixture.baseline_v1, recent: fixture.drifted_v1 });
  assert.equal(drift.statusCode, 200);
  assert.deepEqual([drift.json().status, drift.json().version, drift.json().reasons], ['drift', '1', ['coverage_drop']]);
  assert.deepEqual([(await severity()).drift, (await severity()).drift_reasons], ['alert', ['coverage_drop']]);

  // The alert opens one Core item in the Action Center, with no project and no approval.
  const actions = async () => (await core.inject({ method: 'GET', url: '/v1/actions', headers })).json().actions;
  const [item] = await actions();
  assert.equal(drift.json().action_id, item.action_id);
  assert.deepEqual([item.source, item.project_id, item.source_event_id, item.risk, item.status, item.approval],
    ['core', null, null, 'high', 'pending', null]);
  assert.equal(item.title, 'Review gateway model drift: error triage');
  assert.match(item.reason, /^Version 1 of error triage \(logs\.severity\) drifted: it decides fewer cases\./);
  const { rows: [alert] } = await pool.query(
    "SELECT id::text FROM empire_core.gateway_model_events WHERE kind = 'drift_alert'");
  assert.deepEqual(item.evidence_references, [`gateway-model-event:${alert.id}`]);
  const { rows: [audit] } = await pool.query(
    'SELECT action, project_id, actor, provenance FROM empire_core.audit_events WHERE action_id = $1', [item.action_id]);
  assert.deepEqual(audit, { action: 'action.created', project_id: null, actor: 'core', provenance: 'core-intelligence' });
  // Push sends it like any open item, with the generic lock-screen text.
  const messages: PushMessage[] = [];
  const sender: PushSender = { async send() { throw new Error('unused'); }, close() {},
    async sendMessage(_token, message) { messages.push(message); return { status: 200 }; } };
  await registerDevice(pool, 'ab'.repeat(32));
  assert.equal((await runNotifier(pool, sender, Date.parse('2026-12-16T11:00:00Z'))).sent, 1);
  assert.deepEqual([messages[0].body, messages[0].actionId], [actionWaitingText, item.action_id]);
  // The phone lists it as a Core item.
  const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers })).json().token;
  const session = (await mobile.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code } })).json().token;
  const phone = (await mobile.inject({ method: 'GET', url: '/v1/mobile/actions',
    headers: { authorization: `Bearer ${session}` } })).json();
  assert.deepEqual([phone.actions[0].source, phone.actions[0].project_id], ['core', null]);
  // A repeated alert while the item is open adds no second item.
  assert.equal((await post('drift', { task_type, baseline: fixture.baseline_v1, recent: fixture.drifted_v1 }))
    .json().action_id, null);
  assert.equal((await actions()).length, 1);
  // Nothing changes on its own: rules 1 still serves, and there is nothing earlier to roll back to.
  await served();
  assert.deepEqual((await post('rollback', { task_type, reason: 'drift_alert' })).json(),
    { error: 'no_previous_version' });

  // Shadow evaluation: candidate 3 misses alerts and cannot be promoted; candidate 2 passes.
  const failing = await post('shadow', { task_type, version: '3', provider: 'rules', cases: fixture.shadow_v3 });
  assert.deepEqual([failing.json().eligible, failing.json().reasons, failing.json().compared_with],
    [false, ['critical_false_negative', 'higher_selective_error'], '1']);
  assert.deepEqual((await post('promote', { task_type, version: '3' })).json(),
    { error: 'shadow_evaluation_not_passed' });
  const passing = await post('shadow', { task_type, version: '2', provider: 'rules', cases: fixture.shadow_v2 });
  assert.deepEqual([passing.json().eligible, passing.json().candidate.coverage], [true, 1]);
  assert.deepEqual((await severity()).shadow, ['2', '3']);
  // Shadow versions never serve.
  await served();

  // The owner promotes candidate 2. The worker serves only rules 1, so the gateway now defers safely.
  const promoted = (await post('promote', { task_type, version: '2' })).json();
  const promotedEvent = promoted.event_id;
  assert.deepEqual({ ...promoted, event_id: undefined }, { task_type, active: '2', replaced: '1', event_id: undefined });
  assert.deepEqual((await post('promote', { task_type, version: '2' })).json(), { error: 'version_not_shadow' });
  assert.equal(await active('logs.severity'), '2');
  assert.deepEqual(await classify(), { route: null, outcome: 'defer', reason: 'model_version_inactive',
    cost_sek_minor: 0 });
  assert.deepEqual([(await severity()).active, (await severity()).drift, (await severity()).rollback_to],
    ['2', 'not_reviewed', '1']);
  // The active version cannot go back into shadow.
  assert.equal((await post('shadow', { task_type, version: '2', provider: 'rules', cases: fixture.shadow_v2 }))
    .json().error, 'version_active');

  // Candidate 2 regresses: critical misses raise drift, and the owner rolls back to rules 1.
  const regressed = await post('drift', { task_type, baseline: fixture.baseline_v2, recent: fixture.regressed_v2 });
  assert.deepEqual([regressed.json().version, regressed.json().reasons],
    ['2', ['critical_false_negative', 'selective_error_rise']]);
  // The promotion closed the first item; the regression opens a new one, and the rollback closes it.
  const [first, second] = [item.action_id, regressed.json().action_id];
  assert.ok(second && second !== first);
  const rolled = (await post('rollback', { task_type, reason: 'drift_alert' })).json();
  assert.deepEqual({ ...rolled, event_id: undefined }, { task_type, active: '1', replaced: '2', event_id: undefined });
  for (const [id, evidence] of [[first, promotedEvent], [second, rolled.event_id]]) {
    const decisions = (await core.inject({ method: 'GET', url: `/v1/actions/${id}/decisions`, headers })).json();
    assert.deepEqual(decisions.decisions.map(({ decision, completion_evidence_reference, actor }:
      Record<string, string>) => [decision, completion_evidence_reference, actor]),
    [['complete_manually', `gateway-model-event:${evidence}`, 'local-operator']]);
  }
  assert.deepEqual((await actions()).map(({ status }: { status: string }) => status), ['completed', 'completed']);
  await served();
  const after = await severity();
  // Rules 1's own last review still shows its coverage drop: the new event defers rather than guessing.
  assert.deepEqual([after.active, after.drift, after.rollback_to], ['1', 'alert', null]);
  assert.deepEqual((await post('rollback', { task_type, reason: 'owner_decision' })).json(),
    { error: 'no_previous_version' });

  // The trail records every step with aggregate metrics only, newest first; the repeated alert is kept.
  const { events } = await models();
  assert.deepEqual(events.map(({ kind, version, previous_version, actor }: Record<string, string>) =>
    [kind, version, previous_version, actor]), [
    ['rolled_back', '1', '2', 'owner'],
    ['drift_alert', '2', null, 'core'],
    ['promoted', '2', '1', 'owner'],
    ['shadow_evaluated', '2', '1', 'owner'],
    ['shadow_evaluated', '3', '1', 'owner'],
    ['drift_alert', '1', null, 'core'],
    ['drift_alert', '1', null, 'core'],
    ['drift_stable', '1', null, 'core'],
  ]);
  assert.deepEqual(events[0].reasons, ['drift_alert']);
  const view = (await core.inject({ method: 'GET', url: '/v1/intelligence', headers })).json();
  assert.equal(view.models.tasks.length, 4);
  assert.equal(view.models.review_policy, 1);

  // Invalid input is refused before anything is recorded.
  assert.equal((await post('drift', { task_type: 'ledger.sum', baseline: [], recent: [] })).statusCode, 404);
  assert.deepEqual((await post('drift', { task_type, baseline: [], recent: [{ verified: 'urgent', decision: null,
    count: 1 }] })).json(), { error: 'invalid_case' });
  assert.equal((await post('promote', { task_type, version: '9' })).statusCode, 404);
  assert.equal((await post('rollback', { task_type, reason: 'because' })).statusCode, 400);
  assert.equal((await models()).events.length, 8);
});
