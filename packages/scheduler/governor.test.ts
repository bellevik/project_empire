import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { databaseConfig } from '../core/config.ts';
import { migrate } from '../core/migrate.ts';
import { codex } from './agents.ts';
import { pace, readPace, recordSnapshot, windowState, zonedTime } from './governor.ts';
import type { Snapshot } from './governor.ts';
import { runNextMockTask } from './runner.ts';
import { enqueueMockTask, inspectMockTask } from './store.ts';

const hour = 3_600_000;
const day = 24 * hour;

test('reads owner reset times as Stockholm wall-clock time across daylight saving', () => {
  assert.equal(zonedTime('2026-12-23T05:00').toISOString(), '2026-12-23T04:00:00.000Z');
  assert.equal(zonedTime('2026-07-01T05:00').toISOString(), '2026-07-01T03:00:00.000Z');
  assert.equal(zonedTime('2026-03-29T03:30').toISOString(), '2026-03-29T01:30:00.000Z');
  assert.equal(zonedTime('2026-12-23T05:00Z').toISOString(), '2026-12-23T05:00:00.000Z');
  assert.equal(Number.isNaN(zonedTime('Dec 23 5am').valueOf()), true);
});

test('paces discretionary work against the elapsed window and keeps a reserve', () => {
  // The owner's Claude snapshot of 18 December 2026: 2% of five hours with 4h36m left, 5% of the week on day 3.
  const now = Date.parse('2026-12-18T12:24:00Z');
  const reported = new Date(now);
  const claude: Snapshot[] = [
    { usage_window: 'five_hour', used_percent: 2, resets_at: new Date('2026-12-18T17:00:00Z'), reported_at: reported },
    { usage_window: 'weekly', used_percent: 5, resets_at: zonedTime('2026-12-23T05:00'), reported_at: reported },
  ];
  const allowed = pace(claude, now);
  assert.deepEqual([allowed.priorities, allowed.reason], [['critical', 'normal'], null]);
  assert.deepEqual(allowed.windows.map(({ used_percent, elapsed_percent, state }) => [state, used_percent, elapsed_percent]),
    [['reported', 2, 8], ['reported', 5, 33.6]]);

  const at = (window: 'five_hour' | 'weekly', used: number, resetsIn: number, others: Snapshot[] = []) => [...others,
    { usage_window: window, used_percent: used, resets_at: new Date(now + resetsIn), reported_at: reported }];
  const week = at('weekly', 10, 6 * day);
  // Ahead of pace: 31% used one hour into five is more than 20% elapsed plus the 10-point margin; 30% is not.
  assert.deepEqual(pace(at('five_hour', 31, 4 * hour, week), now).reason, 'five_hour_ahead_of_pace');
  assert.deepEqual(pace(at('five_hour', 31, 4 * hour, week), now).priorities, ['critical']);
  assert.equal(pace(at('five_hour', 30, 4 * hour, week), now).reason, null);
  // The reserve holds even late in a window.
  assert.equal(pace(at('five_hour', 80, 10 * 60_000, week), now).reason, 'five_hour_reserve');
  assert.equal(pace(at('five_hour', 79, 10 * 60_000, week), now).reason, null);
  // Missing windows wait for a snapshot; critical work may still run.
  assert.deepEqual(pace(week, now), { ...pace(week, now), priorities: ['critical'], reason: 'five_hour_snapshot_needed' });

  // After a reset the window rolls forward and its use is unknown, not zero.
  const rolled = windowState('five_hour', { usage_window: 'five_hour', used_percent: 90,
    resets_at: new Date(now - 6 * hour), reported_at: new Date(now - 9 * hour) }, now);
  assert.deepEqual([rolled.state, rolled.used_percent, rolled.resets_at],
    ['reset_since_snapshot', null, new Date(now + 4 * hour).toISOString()]);
  assert.equal(pace([...week, { usage_window: 'five_hour', used_percent: 90, resets_at: new Date(now - 6 * hour),
    reported_at: new Date(now - 9 * hour) }], now).reason, null);
});

test('critical agent tasks use the reserve and go first; normal ones wait for the governor', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'empire-governor-')));
  const root = join(scratch, 'work');
  const workdir = join(root, 'task');
  mkdirSync(workdir, { recursive: true });
  const fake = join(scratch, 'codex');
  writeFileSync(fake, `#!${process.execPath}
console.log(JSON.stringify({ type: 'thread.started', thread_id: '${randomUUID()}' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'DONE' } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }));
`);
  chmodSync(fake, 0o700);
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  let created = false;
  t.after(async () => {
    rmSync(scratch, { recursive: true, force: true });
    try {
      await pool.end();
      if (created) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await migrate(testConfig);
  const dispatch = { agent: codex, binary: fake, workRoot: root };
  const enqueue = (id: string, priority?: 'critical' | 'normal') =>
    enqueueMockTask(pool, { id, taskType: 'implementation.complex', manualAgent: true, dependencies: [],
      agent: { prompt: 'Do it', workdir, sandbox: 'read_only', timeout_seconds: 30, check: { final_message: 'DONE' },
        ...(priority ? { priority } : {}) } });

  await enqueue('normal-a');
  await enqueue('critical-b', 'critical');
  // No snapshot: only the critical task runs.
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.taskId, 'critical-b');
  assert.equal(await runNextMockTask(pool, undefined, dispatch), undefined);
  assert.equal((await inspectMockTask(pool, 'normal-a'))!.status, 'ready');
  assert.equal((await inspectMockTask(pool, 'normal-a'))!.input.agent!.priority, 'normal');

  // Inside the reserve: still held. A fresh, on-pace snapshot releases it.
  await recordSnapshot(pool, 'codex', 'five_hour', 85, new Date(Date.now() + 2 * hour));
  await recordSnapshot(pool, 'codex', 'weekly', 10, new Date(Date.now() + 5 * day));
  assert.equal((await readPace(pool, 'codex')).reason, 'five_hour_reserve');
  assert.equal(await runNextMockTask(pool, undefined, dispatch), undefined);
  await recordSnapshot(pool, 'codex', 'five_hour', 10, new Date(Date.now() + 4 * hour));
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.taskId, 'normal-a');
  // Snapshots belong to one agent; Claude has none.
  assert.equal((await readPace(pool, 'claude')).reason, 'five_hour_snapshot_needed');
  await assert.rejects(recordSnapshot(pool, 'codex', 'weekly', 101, new Date(Date.now() + day)), /0 to 100/);
  await assert.rejects(recordSnapshot(pool, 'codex', 'five_hour', 5, new Date(Date.now() + 6 * hour)), { code: '23514' });
});
