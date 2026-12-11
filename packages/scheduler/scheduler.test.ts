import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { databaseConfig } from '../core/config.ts';
import { migrate } from '../core/migrate.ts';
import { runNextMockTask } from './runner.ts';
import {
  cancelMockTask, claimMockRun, completeMockReview, enqueueMockTask, heartbeatMockRun, inspectMockTask,
  recordMockCli, resumeMockScheduler,
} from './store.ts';
import type { Fixture } from './fake-cli.ts';

test('durable mock scheduler on disposable PostgreSQL', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const otherWorker = new Pool(testConfig);
  let created = false;
  t.after(async () => {
    try {
      await Promise.all([pool.end(), otherWorker.end()]);
      if (created) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await migrate(testConfig);

  const enqueue = (id: string, fixture: Fixture = 'success', dependencies: string[] = []) =>
    enqueueMockTask(pool, { id, fixture, dependencies, taskType: 'implementation.complex', manualCodex: true });
  const inspect = async (id: string) => {
    const task = await inspectMockTask(pool, id);
    assert.ok(task);
    return task;
  };
  const releaseRetry = async (id: string) => {
    await pool.query(`
      UPDATE empire_core.scheduler_tasks SET available_at = clock_timestamp() - interval '1 second'
      WHERE id = $1 AND status = 'retry_wait'
    `, [id]);
  };

  await t.test('audits routing, validates dependencies and deduplicates submissions', async () => {
    assert.equal((await enqueueMockTask(pool, {
      id: 'without-opt-in', fixture: 'success', dependencies: [], taskType: 'implementation.complex', manualCodex: false,
    })).status, 'blocked');
    assert.deepEqual((await inspect('without-opt-in')).route, {
      kind: 'defer', reason: 'no_eligible_provider', policyVersion: 1,
    });
    assert.equal((await enqueueMockTask(pool, {
      id: 'routine', fixture: 'success', dependencies: [], taskType: 'ledger.sum', manualCodex: true,
    })).status, 'blocked');
    assert.equal((await inspect('routine')).reason, 'unsupported_route');
    assert.equal(await runNextMockTask(pool), undefined);
    await assert.rejects(enqueue('missing-parent', 'success', ['absent']), /must already be registered/);
    await assert.rejects(enqueue('cycle', 'success', ['cycle']), /Invalid mock task/);
    assert.equal(await inspectMockTask(pool, 'missing-parent'), undefined);

    const copies = await Promise.all([enqueue('parent'), enqueue('parent')]);
    assert.deepEqual(copies.map(({ replay }) => replay).sort(), [false, true]);
    await assert.rejects(enqueue('parent', 'failed_checks'), /already has different input/);
    assert.deepEqual((await inspect('parent')).events.map(({ status }) => status), ['queued']);
    await enqueue('dependent', 'success', ['parent']);
    assert.equal((await runNextMockTask(otherWorker))?.taskId, 'parent');
    const parent = await inspect('parent');
    assert.equal(parent.status, 'complete');
    assert.deepEqual(parent.events.map(({ status }) => status), ['queued', 'ready', 'running', 'verifying', 'review', 'complete']);
    assert.equal(parent.runs[0].session_id, parent.runs[0].id);
    assert.equal(parent.runs[0].cli_exit_code, 0);
    assert.equal(parent.runs[0].verification_exit_code, 0);
    assert.equal(parent.runs[0].verification_passed, true);
    assert.equal(parent.runs[0].usage_units, null);
    assert.equal((await runNextMockTask(pool))?.taskId, 'dependent');
  });

  await t.test('keeps a failed verification terminal and blocks the dependent subtree', async () => {
    await enqueue('failed-acceptance', 'failed_checks');
    await enqueue('after-failed-checks', 'success', ['failed-acceptance']);
    await enqueue('grandchild', 'success', ['after-failed-checks']);
    assert.equal((await runNextMockTask(pool))?.status, 'failed');
    const original = await inspect('failed-acceptance');
    assert.equal(original.runs[0].cli_result, 'completed');
    assert.equal(original.runs[0].verification_passed, false);
    assert.equal(original.runs[0].verification_exit_code, 1);
    assert.equal(original.reason, 'failed_checks');
    assert.ok(original.events.every(({ status }) => status !== 'complete' && status !== 'review'));
    assert.equal(await runNextMockTask(otherWorker), undefined);
    for (const id of ['after-failed-checks', 'grandchild']) {
      const task = await inspect(id);
      assert.equal(task.reason, 'dependency_unavailable');
      assert.deepEqual(task.runs, []);
    }
  });

  await t.test('enforces a shared slot and recovers a crashed worker with a fenced run ID', async () => {
    await enqueue('recoverable');
    await enqueue('recoverable-child', 'success', ['recoverable']);
    const claims = (await Promise.all([claimMockRun(pool), claimMockRun(otherWorker)])).filter((claim) => claim !== undefined);
    assert.equal(claims.length, 1);
    const [stale] = claims;
    assert.equal(stale.taskId, 'recoverable');
    assert.equal(await completeMockReview(pool, stale), 'lease_lost');

    // Simulate a worker disappearing after recording CLI success and before recording its checks.
    assert.equal(await recordMockCli(pool, stale, { kind: 'completed', exitCode: 0, sessionId: stale.runId }), 'verifying');
    assert.equal(await heartbeatMockRun(otherWorker, stale), 'active');
    assert.equal(await claimMockRun(otherWorker), undefined);
    await pool.query(`UPDATE empire_core.scheduler_tasks SET lease_expires_at = clock_timestamp() - interval '1 second'
      WHERE id = $1`, [stale.taskId]);
    assert.equal(await heartbeatMockRun(pool, stale), 'lease_lost');
    assert.equal(await claimMockRun(otherWorker), undefined);
    const expired = await inspect(stale.taskId);
    assert.equal(expired.status, 'retry_wait');
    assert.equal(expired.runs[0].outcome, 'lease_expired');
    assert.deepEqual((await inspect('recoverable-child')).runs, []);
    await releaseRetry(stale.taskId);

    const recovered = await runNextMockTask(otherWorker);
    assert.ok(recovered);
    assert.equal(recovered.status, 'complete');
    assert.notEqual(recovered.runId, stale.runId);
    assert.equal(await recordMockCli(pool, stale, { kind: 'completed', exitCode: 0, sessionId: stale.runId }), 'lease_lost');
    const completed = await inspect(stale.taskId);
    assert.deepEqual(completed.runs.map(({ outcome }) => outcome), ['lease_expired', 'succeeded']);
    assert.equal(completed.events.filter(({ status }) => status === 'complete').length, 1);
    assert.equal((await runNextMockTask(pool))?.taskId, 'recoverable-child');
  });

  await t.test('limits transient failures to two retries with backoff', async () => {
    await enqueue('transient-failure', 'cli_failure');
    for (const attempt of [1, 2, 3]) {
      assert.equal((await runNextMockTask(pool))?.status, attempt < 3 ? 'retry_wait' : 'failed');
      if (attempt < 3) {
        const { rows: [timing] } = await pool.query<{ seconds: string }>(`
          SELECT extract(epoch FROM (task.available_at - run.finished_at)) AS seconds
          FROM empire_core.scheduler_tasks AS task JOIN empire_core.scheduler_runs AS run
            ON run.task_id = task.id AND run.attempt = task.attempts WHERE task.id = 'transient-failure'
        `);
        assert.equal(Number(timing.seconds), 2 ** (attempt - 1));
        await releaseRetry('transient-failure');
      }
    }
    assert.equal(await runNextMockTask(otherWorker), undefined);
    const task = await inspect('transient-failure');
    assert.equal(task.attempts, 3);
    assert.deepEqual(task.runs.map(({ outcome }) => outcome), ['cli_failure', 'cli_failure', 'cli_failure']);
  });

  await t.test('persists a synthetic usage pause until explicit resume', async () => {
    await enqueue('usage-limit', 'usage_limit');
    await enqueue('held-by-usage');
    assert.equal((await runNextMockTask(pool))?.status, 'blocked');
    const limited = await inspect('usage-limit');
    assert.equal(limited.paused, true);
    assert.equal(limited.reason, 'usage_limit');
    assert.equal(limited.runs[0].cli_exit_code, 75);
    assert.equal(limited.runs[0].usage_units, null);
    assert.equal(await runNextMockTask(otherWorker), undefined);
    const held = await inspect('held-by-usage');
    assert.equal(held.status, 'ready');
    assert.deepEqual(held.runs, []);
    assert.equal(await resumeMockScheduler(otherWorker), true);
    assert.equal(await resumeMockScheduler(pool), false);
    assert.equal((await runNextMockTask(pool))?.taskId, 'held-by-usage');
  });

  await t.test('bounds a hung child and cancels without releasing a live process slot', async () => {
    await enqueue('slow', 'timeout');
    const timeout = await runNextMockTask(pool);
    assert.equal(timeout?.status, 'retry_wait');
    assert.equal((await inspect('slow')).runs[0].outcome, 'timeout');
    assert.equal(await cancelMockTask(pool, 'slow'), 'canceled');

    await enqueue('cancel-live', 'timeout');
    await enqueue('cancel-child', 'success', ['cancel-live']);
    await enqueue('independent-after-cancel');
    const run = runNextMockTask(pool);
    try {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        if ((await inspect('cancel-live')).status === 'running') break;
        await delay(10);
      }
      assert.equal(await cancelMockTask(otherWorker, 'cancel-live'), 'cancel_requested');
      assert.equal(await cancelMockTask(otherWorker, 'cancel-live'), 'cancel_requested');
      assert.equal(await claimMockRun(otherWorker), undefined);
    } finally {
      assert.equal((await run)?.status, 'canceled');
    }
    assert.equal((await inspect('cancel-live')).runs[0].outcome, 'canceled');
    assert.equal((await runNextMockTask(otherWorker))?.taskId, 'independent-after-cancel');
    assert.equal(await runNextMockTask(otherWorker), undefined);
    assert.equal((await inspect('cancel-child')).reason, 'dependency_unavailable');
    await assert.rejects(pool.query('DELETE FROM empire_core.scheduler_events'), { code: '55000' });
  });
});
