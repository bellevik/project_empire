import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { routeRoutine } from '../intelligence-gateway/routine.ts';
import { recordSnapshot } from '../scheduler/governor.ts';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { routeRecorder } from './intelligence.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp } from './mobile.ts';

test('the Intelligence dashboard on PostgreSQL', async (t) => {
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
  const operator = { authorization: `Bearer ${token}` };
  const read = async () => (await core.inject({ method: 'GET', url: '/v1/intelligence', headers: operator })).json();

  // An empty dashboard says so rather than showing invented figures.
  const empty = await read();
  assert.deepEqual(empty.routes.entries, []);
  assert.deepEqual(empty.agents.runs, []);
  assert.deepEqual(empty.versions, { gateway_policy: 1, routing_policy: 2, rules_model: '1' });
  assert.deepEqual(empty.pace.agents.map(({ agent, normal_work, reason }: Record<string, string>) => [agent, normal_work, reason]),
    [['codex', 'waiting', 'five_hour_snapshot_needed'], ['claude', 'waiting', 'five_hour_snapshot_needed']]);
  assert.equal((await core.inject({ method: 'GET', url: '/v1/intelligence' })).statusCode, 401);

  // A real routing call through the gateway is recorded; so are synthetic ones with known latency.
  const receipt = await routeRoutine({ requires_approval: true });
  const record = routeRecorder(pool);
  for (const latency_ms of [10, 20, 30, 40]) {
    await record({ task_type: 'logs.severity', route: 'rules', outcome: 'accepted', reason: 'classified',
      policy_version: 1, model_version: '1', latency_ms });
  }
  await record({ task_type: 'logs.severity', route: null, outcome: 'defer', reason: 'resource_pressure',
    policy_version: 1, model_version: null, latency_ms: 5 });
  await assert.rejects(record({ task_type: 'logs.severity', route: null, outcome: 'accepted', reason: 'classified',
    policy_version: 1, model_version: null, latency_ms: 5 }), { code: '23514' });

  // One Codex run with reported usage and one usage-limit run.
  await pool.query(`INSERT INTO empire_core.scheduler_tasks (id, input, route, status) VALUES
    ('t1', '{}', '{}', 'complete'), ('t2', '{}', '{}', 'blocked')`);
  await pool.query(`INSERT INTO empire_core.scheduler_runs (task_id, attempt, finished_at, outcome, session_id,
      cli_result, cli_exit_code, verification_exit_code, verification_passed, agent, usage) VALUES
    ('t1', 1, statement_timestamp(), 'succeeded', gen_random_uuid(), 'completed', 0, 0, true, 'codex',
      '{"input_tokens": 12148, "cached_input_tokens": 9472, "output_tokens": 9}'),
    ('t2', 1, statement_timestamp(), 'usage_limit', NULL, 'usage_limit', NULL, NULL, NULL, 'codex', NULL)`);
  await recordSnapshot(pool, 'codex', 'five_hour', 2, new Date(Date.now() + 4 * 3_600_000));
  await recordSnapshot(pool, 'codex', 'weekly', 5, new Date(Date.now() + 5 * 86_400_000));

  const view = await read();
  const severity = view.routes.entries.filter(({ task_type }: { task_type: string }) => task_type === 'logs.severity');
  assert.deepEqual(severity.map(({ route, outcome, reason, count, p50_ms, p95_ms }: Record<string, unknown>) =>
    ({ route, outcome, reason, count, p50_ms, p95_ms })), [
    { route: 'rules', outcome: 'accepted', reason: 'classified', count: 4, p50_ms: 25, p95_ms: 39 },
    { route: 'deferred', outcome: 'defer', reason: 'resource_pressure', count: 1, p50_ms: null, p95_ms: null },
  ]);
  const triage = view.routes.entries.find(({ task_type }: { task_type: string }) => task_type === 'actions.triage');
  assert.equal(triage.reason, receipt.reason);
  assert.deepEqual(view.agents.runs, [{ agent: 'codex', runs: 2, succeeded: 1, usage_limits: 1, runs_with_usage: 1,
    input_tokens: '12148', cached_input_tokens: '9472', output_tokens: '9' }]);
  assert.equal(view.agents.source, 'reported by the agent CLI');
  assert.equal(view.pace.agents[0].normal_work, 'allowed');
  assert.equal(view.pace.agents[0].windows[0].used_percent, 2);

  // The phone reads the same aggregate view with a mobile session only.
  assert.equal((await mobile.inject({ method: 'GET', url: '/v1/mobile/intelligence', headers: operator })).statusCode, 401);
  const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
  const session = (await mobile.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code } })).json().token;
  const phone = await mobile.inject({ method: 'GET', url: '/v1/mobile/intelligence',
    headers: { authorization: `Bearer ${session}` } });
  assert.equal(phone.statusCode, 200);
  assert.deepEqual(phone.json().intelligence.agents.runs, view.agents.runs);
  assert.ok(phone.json().captured_at);
});
