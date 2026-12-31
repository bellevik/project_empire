import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';
import { readEmergencyIncident } from '../core/project-control.ts';
import { routeTask } from '../intelligence-gateway/routing.ts';

import { validSpec } from './agent-run.ts';
import type { AgentSpec } from './agent-run.ts';
import type { AgentId, AgentUsage } from './agents.ts';
import { isFixture } from './fake-cli.ts';
import type { Fixture } from './fake-cli.ts';

/** A task runs either a fake-CLI fixture (tests and drills) or one real coding-agent turn. */
export type TaskInput = {
  id: string;
  taskType: string;
  manualAgent: boolean;
  dependencies: string[];
} & ({ fixture: Fixture; agent?: undefined } | { agent: AgentSpec; fixture?: undefined });
type ActiveStatus = 'running' | 'verifying' | 'review';
type Status = ActiveStatus | 'queued' | 'ready' | 'complete' | 'retry_wait' | 'blocked' | 'failed' | 'canceled';
type Outcome = 'succeeded' | 'cli_failure' | 'failed_checks' | 'usage_limit' | 'timeout' |
  'lease_expired' | 'interrupted' | 'canceled' | 'invalid_output';
type RunUsage = { agent?: AgentId; usage?: AgentUsage | null };
export type CliResult = ({ kind: 'completed'; exitCode: 0; sessionId: string } |
  { kind: 'cli_failure' | 'usage_limit' | 'timeout' | 'interrupted' | 'invalid_output'; exitCode: number | null }) & RunUsage;
type Verification = { passed: boolean; exitCode: number | null };
export type Claim = { taskId: string; runId: string; fixture?: Fixture; agent?: AgentSpec };
type ActiveTask = { status: ActiveStatus; attempts: number; cancel_requested: boolean };

const leaseSeconds = 15;
const maxAttempts = 3;
const taskIdPattern = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const observations = {
  'remote-agent': { available: true, quality: 1, latencyMs: 1, localMemoryMiB: 1 },
  script: { available: true, quality: 1, latencyMs: 1, localMemoryMiB: 1 },
};

function validId(id: string) {
  return typeof id === 'string' && taskIdPattern.exec(id)?.[0] === id;
}

async function transaction<T>(pool: Pool, action: (client: PoolClient, paused: boolean) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Every mutation shares the same short lock. Subprocess execution is outside the transaction.
    const { rows: [control] } = await client.query<{ paused: boolean }>(
      'SELECT paused FROM empire_core.scheduler_control WHERE singleton FOR UPDATE',
    );
    const value = await action(client, control.paused);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function recordEvent(client: PoolClient, taskId: string, status: Status, runId: string | null, reason: string | null = null) {
  await client.query(`
    INSERT INTO empire_core.scheduler_events (task_id, run_id, status, reason) VALUES ($1, $2, $3, $4)
  `, [taskId, runId, status, reason]);
}

const webTaskTypes = ['research.collect', 'moonshot.invent', 'moonshot.review'];

export async function enqueueMockTask(pool: Pool, input: TaskInput) {
  const work = input.agent === undefined ? isFixture(input.fixture!)
    : input.fixture === undefined && validSpec(input.agent);
  if (!validId(input.id) || !validId(input.taskType) || typeof input.manualAgent !== 'boolean' || !work ||
    !Array.isArray(input.dependencies) || input.dependencies.length > 32 ||
    input.dependencies.some((id) => !validId(id) || id === input.id)) {
    throw new Error('Invalid mock task');
  }
  const base = { id: input.id, taskType: input.taskType, manualAgent: input.manualAgent,
    dependencies: Array.from(new Set(input.dependencies)).sort() };
  // Only research collection (P09-04) and invention rounds (P12-02) may read the web; every other agent task stays
  // offline.
  if (input.agent?.web && !webTaskTypes.includes(input.taskType)) throw new Error('Invalid mock task');
  const normalized: TaskInput = input.agent === undefined ? { ...base, fixture: input.fixture! } : { ...base, agent: {
    prompt: input.agent.prompt, workdir: input.agent.workdir, sandbox: input.agent.sandbox,
    ...(input.agent.web ? { web: true } : {}),
    timeout_seconds: input.agent.timeout_seconds, check: input.agent.check, priority: input.agent.priority ?? 'normal',
  } };
  const route = routeTask(input.taskType, observations, { manualAgent: input.manualAgent });
  return transaction(pool, async (client) => {
    const { rows: [existing] } = await client.query<{ input: TaskInput; status: Status }>(`
      SELECT input, status FROM empire_core.scheduler_tasks WHERE id = $1
    `, [input.id]);
    if (existing) {
      if (!isDeepStrictEqual(existing.input, normalized)) throw new Error('Mock task ID already has different input');
      return { id: input.id, status: existing.status, replay: true };
    }

    const { rowCount } = await client.query(`SELECT id FROM empire_core.scheduler_tasks WHERE id = ANY($1::text[])`,
      [normalized.dependencies]);
    if (rowCount !== normalized.dependencies.length) throw new Error('Mock dependencies must already be registered');
    const status = route.kind === 'selected' && route.provider === 'remote-agent' ? 'queued' : 'blocked';
    const reason = route.kind === 'defer' ? route.reason : status === 'blocked' ? 'unsupported_route' : null;
    await client.query(`
      INSERT INTO empire_core.scheduler_tasks (id, input, route, status, reason) VALUES ($1, $2, $3, $4, $5)
    `, [input.id, normalized, route, status, reason]);
    await client.query(`
      INSERT INTO empire_core.scheduler_dependencies (task_id, depends_on) SELECT $1, unnest($2::text[])
    `, [input.id, normalized.dependencies]);
    await recordEvent(client, input.id, status, null, reason);
    return { id: input.id, status, replay: false };
  });
}

async function finish(client: PoolClient, claim: Pick<Claim, 'taskId' | 'runId'>, task: ActiveTask, outcome: Outcome) {
  const result = task.cancel_requested ? 'canceled' : outcome;
  const retryable = ['cli_failure', 'timeout', 'lease_expired', 'interrupted'].includes(result);
  let status: Status = 'failed';
  if (result === 'succeeded') status = 'complete';
  else if (result === 'canceled') status = 'canceled';
  else if (result === 'usage_limit') status = 'blocked';
  else if (retryable && task.attempts < maxAttempts) status = 'retry_wait';
  const reason = status === 'complete' ? null : result;
  await client.query(`
    WITH closed AS (
      UPDATE empire_core.scheduler_runs SET outcome = $5, finished_at = statement_timestamp()
      WHERE id = $6 RETURNING finished_at
    )
    UPDATE empire_core.scheduler_tasks SET status = $2, reason = $3, active_run_id = NULL, lease_expires_at = NULL,
      cancel_requested = false, available_at = closed.finished_at + $4::integer * interval '1 second'
    FROM closed WHERE scheduler_tasks.id = $1
  `, [claim.taskId, status, reason, status === 'retry_wait' ? 2 ** (task.attempts - 1) : 0, result, claim.runId]);
  if (result === 'usage_limit') await client.query('UPDATE empire_core.scheduler_control SET paused = true WHERE singleton');
  await recordEvent(client, claim.taskId, status, claim.runId, reason);
  return status;
}

/**
 * Claims the next ready task. Real agent tasks are claimed only when the caller may dispatch them, and only at the
 * priorities the usage governor allows now. Critical agent tasks go first.
 */
export async function claimMockRun(pool: Pool, { agentPriorities = [] as string[] } = {}): Promise<Claim | undefined> {
  return transaction(pool, async (client, paused) => {
    const { rows: expired } = await client.query<ActiveTask & { id: string; active_run_id: string }>(`
      SELECT id, active_run_id, status, attempts, cancel_requested FROM empire_core.scheduler_tasks
      WHERE lease_expires_at <= clock_timestamp()
    `);
    for (const task of expired) {
      await finish(client, { taskId: task.id, runId: task.active_run_id }, task, 'lease_expired');
    }
    await client.query(`
      WITH RECURSIVE blocked(id) AS (
        SELECT id FROM empire_core.scheduler_tasks WHERE status IN ('blocked', 'failed', 'canceled')
        UNION
        SELECT edge.task_id FROM empire_core.scheduler_dependencies AS edge JOIN blocked ON blocked.id = edge.depends_on
      ), changed AS (
        UPDATE empire_core.scheduler_tasks SET status = 'blocked', reason = 'dependency_unavailable'
        WHERE id IN (SELECT id FROM blocked) AND status IN ('queued', 'ready', 'retry_wait') RETURNING id
      )
      INSERT INTO empire_core.scheduler_events (task_id, status, reason)
      SELECT id, 'blocked', 'dependency_unavailable' FROM changed
    `);
    if (paused || await readEmergencyIncident(client)) return undefined;
    const active = await client.query('SELECT 1 FROM empire_core.scheduler_tasks WHERE active_run_id IS NOT NULL LIMIT 1');
    if (active.rowCount) return undefined;

    await client.query(`
      WITH ready AS (
        UPDATE empire_core.scheduler_tasks AS task SET status = 'ready', reason = NULL
        WHERE task.status IN ('queued', 'retry_wait') AND task.available_at <= clock_timestamp()
          AND NOT EXISTS (
            SELECT 1 FROM empire_core.scheduler_dependencies AS edge
            JOIN empire_core.scheduler_tasks AS parent ON parent.id = edge.depends_on
            WHERE edge.task_id = task.id AND parent.status <> 'complete'
          )
        RETURNING task.id
      )
      INSERT INTO empire_core.scheduler_events (task_id, status) SELECT id, 'ready' FROM ready
    `);
    const { rows: [task] } = await client.query<{ id: string; fixture: Fixture | null; agent: AgentSpec | null;
      attempts: number }>(`
      SELECT id, input ->> 'fixture' AS fixture, input -> 'agent' AS agent, attempts FROM empire_core.scheduler_tasks
      WHERE status = 'ready' AND (input ? 'fixture' OR input -> 'agent' ->> 'priority' = ANY($1::text[]))
      ORDER BY coalesce(input -> 'agent' ->> 'priority' = 'critical', false) DESC, available_at, id LIMIT 1
    `, [agentPriorities]);
    if (!task) return undefined;
    const { rows: [run] } = await client.query<{ id: string }>(`
      INSERT INTO empire_core.scheduler_runs (task_id, attempt) VALUES ($1, $2) RETURNING id
    `, [task.id, task.attempts + 1]);
    await client.query(`
      UPDATE empire_core.scheduler_tasks
      SET status = 'running', attempts = attempts + 1, active_run_id = $2,
        lease_expires_at = clock_timestamp() + $3::integer * interval '1 second'
      WHERE id = $1
    `, [task.id, run.id, leaseSeconds]);
    await recordEvent(client, task.id, 'running', run.id);
    return task.agent ? { taskId: task.id, runId: run.id, agent: task.agent }
      : { taskId: task.id, runId: run.id, fixture: task.fixture! };
  });
}

async function activeTask(client: PoolClient, claim: Claim) {
  const { rows: [task] } = await client.query<ActiveTask>(`
    SELECT status, attempts, cancel_requested FROM empire_core.scheduler_tasks
    WHERE id = $1 AND active_run_id = $2 AND lease_expires_at > clock_timestamp()
  `, [claim.taskId, claim.runId]);
  return task;
}

export async function heartbeatMockRun(pool: Pool, claim: Claim) {
  return transaction(pool, async (client) => {
    const { rows: [task] } = await client.query<{ cancel_requested: boolean }>(`
      UPDATE empire_core.scheduler_tasks SET lease_expires_at = clock_timestamp() + $3::integer * interval '1 second'
      WHERE id = $1 AND active_run_id = $2 AND lease_expires_at > clock_timestamp()
      RETURNING cancel_requested
    `, [claim.taskId, claim.runId, leaseSeconds]);
    return !task ? 'lease_lost' : task.cancel_requested ? 'cancel_requested' : 'active';
  });
}

export async function recordMockCli(pool: Pool, claim: Claim, result: CliResult) {
  return transaction(pool, async (client) => {
    const task = await activeTask(client, claim);
    if (!task || task.status !== 'running') return 'lease_lost';
    await client.query(`
      UPDATE empire_core.scheduler_runs SET cli_result = $2, cli_exit_code = $3, session_id = $4, agent = $5, usage = $6
      WHERE id = $1
    `, [claim.runId, result.kind, result.exitCode, result.kind === 'completed' ? result.sessionId : null,
      result.agent ?? null, result.usage ?? null]);
    if (result.kind !== 'completed') return finish(client, claim, task, result.kind);
    if (task.cancel_requested) return finish(client, claim, task, 'canceled');
    await client.query(`UPDATE empire_core.scheduler_tasks SET status = 'verifying' WHERE id = $1`, [claim.taskId]);
    await recordEvent(client, claim.taskId, 'verifying', claim.runId);
    return 'verifying';
  });
}

export async function recordMockVerification(pool: Pool, claim: Claim, result: Verification,
  stopped?: 'interrupted' | 'timeout') {
  return transaction(pool, async (client) => {
    const task = await activeTask(client, claim);
    if (!task || task.status !== 'verifying') return 'lease_lost';
    await client.query(`
      UPDATE empire_core.scheduler_runs SET verification_passed = $2, verification_exit_code = $3 WHERE id = $1
    `, [claim.runId, result.passed, result.exitCode]);
    if (task.cancel_requested) return finish(client, claim, task, 'canceled');
    if (stopped) return finish(client, claim, task, stopped);
    if (!result.passed || result.exitCode !== 0) return finish(client, claim, task, 'failed_checks');
    await client.query(`UPDATE empire_core.scheduler_tasks SET status = 'review' WHERE id = $1`, [claim.taskId]);
    await recordEvent(client, claim.taskId, 'review', claim.runId);
    return 'review';
  });
}

export async function completeMockReview(pool: Pool, claim: Claim) {
  return transaction(pool, async (client) => {
    const task = await activeTask(client, claim);
    if (!task || task.status !== 'review') return 'lease_lost';
    const { rowCount } = await client.query(`
      SELECT 1 FROM empire_core.scheduler_runs WHERE id = $1 AND cli_result = 'completed' AND cli_exit_code = 0
        AND verification_passed AND verification_exit_code = 0
    `, [claim.runId]);
    return finish(client, claim, task, rowCount ? 'succeeded' : 'failed_checks');
  });
}

export async function cancelMockTask(pool: Pool, taskId: string) {
  return transaction(pool, async (client) => {
    const { rows: [task] } = await client.query<{ status: Status; active_run_id: string | null; cancel_requested: boolean }>(
      'SELECT status, active_run_id, cancel_requested FROM empire_core.scheduler_tasks WHERE id = $1', [taskId],
    );
    if (!task) return undefined;
    if (task.cancel_requested) return 'cancel_requested';
    if (['complete', 'failed', 'blocked', 'canceled'].includes(task.status)) return task.status;
    if (task.active_run_id) {
      // Retain the slot until the subprocess exits or the lease expires.
      await client.query('UPDATE empire_core.scheduler_tasks SET cancel_requested = true WHERE id = $1', [taskId]);
      await recordEvent(client, taskId, task.status, task.active_run_id, 'cancel_requested');
      return 'cancel_requested';
    }
    await client.query(`UPDATE empire_core.scheduler_tasks SET status = 'canceled', reason = 'canceled' WHERE id = $1`, [taskId]);
    await recordEvent(client, taskId, 'canceled', null, 'canceled');
    return 'canceled';
  });
}

export async function resumeMockScheduler(pool: Pool) {
  return transaction(pool, async (client, paused) => {
    if (paused) await client.query('UPDATE empire_core.scheduler_control SET paused = false WHERE singleton');
    return paused;
  });
}

type TaskInspection = {
  id: string;
  input: TaskInput;
  route: ReturnType<typeof routeTask>;
  status: Status;
  reason: string | null;
  paused: boolean;
  attempts: number;
  active_run_id: string | null;
  cancel_requested: boolean;
  runs: Array<{
    id: string; attempt: number; outcome: Outcome | null; cli_result: CliResult['kind'] | null;
    cli_exit_code: number | null; verification_exit_code: number | null; verification_passed: boolean | null;
    session_id: string | null; agent: AgentId | null; usage: AgentUsage | null; branch: null; artifact_path: null;
  }>;
  events: Array<{ status: Status; reason: string | null; run_id: string | null }>;
};

export async function inspectMockTask(pool: Pool, taskId: string): Promise<TaskInspection | undefined> {
  const { rows: [task] } = await pool.query<TaskInspection>(`
    SELECT tasks.*, (control.paused OR sentinel.incident_id IS NOT NULL) AS paused,
      ARRAY(SELECT to_jsonb(run) || '{"branch":null,"artifact_path":null}'::jsonb
        FROM empire_core.scheduler_runs AS run WHERE task_id = tasks.id ORDER BY attempt) AS runs,
      ARRAY(SELECT to_jsonb(event) FROM empire_core.scheduler_events AS event WHERE task_id = tasks.id
        ORDER BY sequence) AS events
    FROM empire_core.scheduler_tasks AS tasks CROSS JOIN empire_core.scheduler_control AS control
    CROSS JOIN empire_core.sentinel_control AS sentinel
    WHERE tasks.id = $1
  `, [taskId]);
  return task;
}
