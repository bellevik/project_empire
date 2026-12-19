import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import {
  evaluateShadow, reviewDrift, reviewedTasks, reviewPolicyVersion, type ShadowCase, type VerifiedCase,
} from '../intelligence-gateway/review.ts';
import { findAction, recordDecision, statusOf } from './actions.ts';

type Failure = { status: 400 | 404 | 409; error: string };
const fail = (status: Failure['status'], error: string): Failure => ({ status, error });

/**
 * The active model version for a task, or null when the task has none. Used by the gateway on every call. Core
 * classifies its own database failures through the gateway, so a failed read falls back to the last version read
 * in this process; with no earlier read the error reaches the gateway, which defers.
 */
export const activeModelResolver = (pool: Pool) => {
  const lastRead = new Map<string, string | null>();
  return async (taskType: string): Promise<string | null> => {
    try {
      const { rows: [row] } = await pool.query(
        "SELECT version FROM empire_core.gateway_models WHERE task_type = $1 AND status = 'active'", [taskType]);
      lastRead.set(taskType, row?.version ?? null);
      return row?.version ?? null;
    } catch (error) {
      if (lastRead.has(taskType)) return lastRead.get(taskType)!;
      throw error;
    }
  };
};

/**
 * Records a shadow evaluation: the candidate ran beside the active model on the same verified cases. The candidate
 * is registered as a shadow version; it never serves until the owner promotes it.
 */
export async function recordShadow(pool: Pool, taskType: string, version: string, provider: string,
  cases: ShadowCase[]) {
  if (!reviewedTasks.has(taskType)) return fail(404, 'unknown_task');
  let evaluation;
  try {
    evaluation = evaluateShadow(taskType, cases);
  } catch {
    return fail(400, 'invalid_case');
  }
  return transaction(pool, async (client) => {
    const active = await lockActive(client, taskType);
    if (!active) return fail(409, 'no_active_version');
    const { rows: [existing] } = await client.query(
      'SELECT status FROM empire_core.gateway_models WHERE task_type = $1 AND version = $2', [taskType, version]);
    if (existing?.status === 'active') return fail(409, 'version_active');
    await client.query(`
      INSERT INTO empire_core.gateway_models (task_type, version, provider, status) VALUES ($1, $2, $3, 'shadow')
      ON CONFLICT (task_type, version) DO UPDATE SET status = 'shadow', changed_at = clock_timestamp()
    `, [taskType, version, provider]);
    await addEvent(client, taskType, 'shadow_evaluated', version, active, 'owner', evaluation.reasons,
      { active: evaluation.active, candidate: evaluation.candidate }, evaluation.eligible);
    return { task_type: taskType, version, compared_with: active, ...evaluation };
  });
}

/** Reviews the active version's recent verified outcomes against its baseline and records an alert on drift. */
export async function recordDrift(pool: Pool, taskType: string, baseline: VerifiedCase[], recent: VerifiedCase[]) {
  if (!reviewedTasks.has(taskType)) return fail(404, 'unknown_task');
  let review;
  try {
    review = reviewDrift(taskType, baseline, recent);
  } catch {
    return fail(400, 'invalid_case');
  }
  return transaction(pool, async (client) => {
    const active = await lockActive(client, taskType);
    if (!active) return fail(409, 'no_active_version');
    // Too little evidence neither raises nor clears an alert.
    let actionId: string | null = null;
    if (review.status !== 'insufficient_evidence') {
      const eventId = await addEvent(client, taskType, review.status === 'drift' ? 'drift_alert' : 'drift_stable',
        active, null, 'core', review.reasons, { baseline: review.baseline, recent: review.recent });
      if (review.status === 'drift' && (await openDriftActions(pool, taskType)).length === 0) {
        actionId = await raiseDriftAction(client, eventId, taskType, active, review.reasons);
      }
    }
    return { task_type: taskType, version: active, ...review, action_id: actionId };
  });
}

/** The owner promotes a shadow version whose latest evaluation, against the current active version, passed. */
export async function promote(pool: Pool, taskType: string, version: string) {
  if (!reviewedTasks.has(taskType)) return fail(404, 'unknown_task');
  return transaction(pool, async (client) => {
    const active = await lockActive(client, taskType);
    const { rows: [model] } = await client.query(
      'SELECT status FROM empire_core.gateway_models WHERE task_type = $1 AND version = $2', [taskType, version]);
    if (!model) return fail(404, 'unknown_version');
    if (model.status !== 'shadow') return fail(409, 'version_not_shadow');
    const { rows: [evaluation] } = await client.query(`
      SELECT eligible, previous_version FROM empire_core.gateway_model_events
      WHERE task_type = $1 AND version = $2 AND kind = 'shadow_evaluated' ORDER BY id DESC LIMIT 1
    `, [taskType, version]);
    if (!evaluation?.eligible) return fail(409, 'shadow_evaluation_not_passed');
    if (evaluation.previous_version !== active) return fail(409, 'shadow_evaluation_stale');
    await swap(client, taskType, active, version);
    const eventId = await addEvent(client, taskType, 'promoted', version, active, 'owner', [], {});
    return { task_type: taskType, active: version, replaced: active, event_id: eventId };
  });
}

/** Restores the version the active one replaced when it was promoted. */
export async function rollback(pool: Pool, taskType: string, reason: 'drift_alert' | 'owner_decision') {
  if (!reviewedTasks.has(taskType)) return fail(404, 'unknown_task');
  return transaction(pool, async (client) => {
    const active = await lockActive(client, taskType);
    const { rows: [promotion] } = await client.query(`
      SELECT previous_version FROM empire_core.gateway_model_events
      WHERE task_type = $1 AND version = $2 AND kind = 'promoted' ORDER BY id DESC LIMIT 1
    `, [taskType, active]);
    if (!active || !promotion) return fail(409, 'no_previous_version');
    await swap(client, taskType, active, promotion.previous_version);
    const eventId = await addEvent(client, taskType, 'rolled_back', promotion.previous_version, active, 'owner',
      [reason], {});
    return { task_type: taskType, active: promotion.previous_version, replaced: active, event_id: eventId };
  });
}

/** Model versions per task, each active version's latest drift review, and the recent review trail. */
export async function readModels(pool: Pool) {
  const { rows: tasks } = await pool.query(`
    SELECT model.task_type, model.version AS active, model.provider,
      coalesce((SELECT array_agg(shadow.version ORDER BY shadow.version) FROM empire_core.gateway_models AS shadow
        WHERE shadow.task_type = model.task_type AND shadow.status = 'shadow'), '{}') AS shadow,
      (SELECT count(*)::integer FROM empire_core.gateway_outcomes AS outcome
        WHERE outcome.task_type = model.task_type AND outcome.model_version = model.version) AS verified_outcomes,
      coalesce(drift.kind, 'not_reviewed') AS drift, coalesce(drift.reasons, '{}') AS drift_reasons,
      drift.recorded_at AS reviewed_at,
      (SELECT previous_version FROM empire_core.gateway_model_events AS promoted
        WHERE promoted.task_type = model.task_type AND promoted.version = model.version AND promoted.kind = 'promoted'
        ORDER BY promoted.id DESC LIMIT 1) AS rollback_to
    FROM empire_core.gateway_models AS model
    LEFT JOIN LATERAL (
      SELECT kind, reasons, recorded_at FROM empire_core.gateway_model_events AS event
      WHERE event.task_type = model.task_type AND event.version = model.version
        AND event.kind IN ('drift_alert', 'drift_stable')
      ORDER BY event.id DESC LIMIT 1
    ) AS drift ON true
    WHERE model.status = 'active' ORDER BY model.task_type
  `);
  const { rows: events } = await pool.query(`
    SELECT task_type, kind, version, previous_version, eligible, reasons, metrics, actor, recorded_at
    FROM empire_core.gateway_model_events ORDER BY id DESC LIMIT 20
  `);
  return {
    review_policy: reviewPolicyVersion,
    source: 'verified outcomes Core collects, and cases supplied to Core',
    tasks: tasks.map((row) => ({
      ...row, drift: row.drift === 'drift_alert' ? 'alert' : row.drift === 'drift_stable' ? 'stable' : row.drift,
      reviewed_at: row.reviewed_at?.toISOString() ?? null,
    })),
    events: events.map((row) => ({ ...row, recorded_at: row.recorded_at.toISOString() })),
  };
}

async function lockActive(client: PoolClient, taskType: string): Promise<string | null> {
  // Locks every version of the task so promotions, rollbacks and reviews of one task run one at a time.
  const { rows } = await client.query(
    'SELECT version, status FROM empire_core.gateway_models WHERE task_type = $1 FOR UPDATE', [taskType]);
  return rows.find(({ status }) => status === 'active')?.version ?? null;
}

async function swap(client: PoolClient, taskType: string, from: string | null, to: string) {
  if (from !== null) {
    await client.query(`UPDATE empire_core.gateway_models SET status = 'retired', changed_at = clock_timestamp()
      WHERE task_type = $1 AND version = $2`, [taskType, from]);
  }
  await client.query(`UPDATE empire_core.gateway_models SET status = 'active', changed_at = clock_timestamp()
    WHERE task_type = $1 AND version = $2`, [taskType, to]);
}

async function addEvent(client: PoolClient, taskType: string, kind: string, version: string,
  previous: string | null, actor: 'owner' | 'core', reasons: string[], metrics: object,
  eligible: boolean | null = null): Promise<string> {
  const { rows: [event] } = await client.query(`
    INSERT INTO empire_core.gateway_model_events
      (task_type, kind, version, previous_version, eligible, reasons, metrics, review_policy_version, actor)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text
  `, [taskType, kind, version, previous, eligible, reasons, metrics, reviewPolicyVersion, actor]);
  return event.id;
}

const taskName: Record<string, string> = {
  'logs.severity': 'error triage', 'actions.triage': 'action priority', 'research.relevance': 'research relevance',
  'research.duplicate': 'research duplicates',
};
const reasonText: Record<string, string> = {
  critical_false_negative: 'it missed cases that needed attention', coverage_drop: 'it decides fewer cases',
  selective_error_rise: 'it makes more wrong decisions',
};
const closedStatuses = new Set(['completed', 'rejected', 'expired']);

/** Open Core items raised by drift alerts on a task. */
async function openDriftActions(pool: Pool, taskType: string): Promise<string[]> {
  const { rows } = await pool.query(`
    SELECT action.id FROM empire_core.actions AS action
    JOIN empire_core.gateway_model_events AS event ON event.id = action.model_event_id
    WHERE event.task_type = $1
  `, [taskType]);
  const open: string[] = [];
  for (const { id } of rows) {
    const action = await findAction(pool, id);
    if (action && !closedStatuses.has(statusOf(action))) open.push(id);
  }
  return open;
}

/**
 * Opens an Action Center item for a drift alert. It carries no approval: the owner decides on the Mac, and a
 * rollback or promotion of the task closes it. Push picks it up like any other open item.
 */
async function raiseDriftAction(client: PoolClient, eventId: string, taskType: string, version: string,
  reasons: string[]): Promise<string> {
  const name = taskName[taskType] ?? taskType;
  const deadline = new Date(Date.now() + 14 * 86_400_000);
  const document = {
    project_id: null, source_event_id: null,
    title: `Review gateway model drift: ${name}`,
    reason: `Version ${version} of ${name} (${taskType}) drifted: ${reasons.map((reason) =>
      reasonText[reason] ?? reason).join('; ')}. Its results are advisory; deterministic policy still decides.`,
    evidence_references: [`gateway-model-event:${eventId}`],
    estimated_minutes: 15, deadline_at: deadline.toISOString(), risk: 'high', amount: null, external_url: null,
    instructions: 'Compare the review under Intelligence, Model reviews. To restore the earlier version, roll back on ' +
      'the Mac (docs/runbooks/intelligence-models.md); a rollback or a promotion closes this item. To keep the ' +
      'current version, reject this item.',
    approval: null,
  };
  const { rows: [action] } = await client.query(`
    WITH recorded AS (
      INSERT INTO empire_core.actions (model_event_id, document, deadline_at, created_at)
      VALUES ($1, $2, $3, statement_timestamp()) RETURNING id
    ), audited AS (
      INSERT INTO empire_core.audit_events (action, actor, action_id, provenance)
      SELECT 'action.created', 'core', id, 'core-intelligence' FROM recorded
    )
    SELECT id FROM recorded
  `, [eventId, document, deadline]);
  return action.id;
}

/** After the owner rolls back or promotes, closes the task's open drift items with that event as evidence. */
async function closeDriftActions(pool: Pool, taskType: string, eventId: string, change: 'rollback' | 'promotion') {
  for (const id of await openDriftActions(pool, taskType)) {
    await recordDecision(pool, id, {
      decision_id: randomUUID(), decision: 'complete_manually',
      completion_evidence_reference: `gateway-model-event:${eventId}`,
      note: `Closed by the owner's ${change} of the gateway model.`,
    }, 'core-intelligence');
  }
}

async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('error' in (result as object) ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const version = { type: 'string', pattern: '^[A-Za-z0-9._-]{1,32}$' };
const taskType = { type: 'string', pattern: '^[a-z]+\\.[a-z_]+$', maxLength: 64 };
const label = { type: 'string', pattern: '^[a-z_]{1,32}$' };
const decision = { anyOf: [label, { type: 'null' }] };
const count = { type: 'integer', minimum: 1, maximum: 1_000_000 };
const verifiedCases = { type: 'array', maxItems: 256, items: {
  type: 'object', additionalProperties: false, required: ['verified', 'decision', 'count'],
  properties: { verified: label, decision, count },
} };
const shadowBody = { type: 'object', additionalProperties: false,
  required: ['task_type', 'version', 'provider', 'cases'], properties: {
    task_type: taskType, version,
    provider: { type: 'string', enum: ['script', 'rules', 'local-embedding', 'local-encoder'] },
    cases: { type: 'array', maxItems: 256, items: {
      type: 'object', additionalProperties: false, required: ['verified', 'active', 'candidate', 'count'],
      properties: { verified: label, active: decision, candidate: decision, count },
    } },
  } };
const driftBody = { type: 'object', additionalProperties: false, required: ['task_type', 'baseline', 'recent'],
  properties: { task_type: taskType, baseline: verifiedCases, recent: verifiedCases } };
const promoteBody = { type: 'object', additionalProperties: false, required: ['task_type', 'version'],
  properties: { task_type: taskType, version } };
const rollbackBody = { type: 'object', additionalProperties: false, required: ['task_type', 'reason'],
  properties: { task_type: taskType, reason: { type: 'string', enum: ['drift_alert', 'owner_decision'] } } };

/** Operator routes. The operator token is the owner's, so promotion and rollback are owner decisions. */
export function registerModelRoutes(app: FastifyInstance, pool: Pool) {
  const base = '/v1/intelligence/models';
  const send = (reply: { code: (status: number) => { send: (body: unknown) => unknown } }, result: object) =>
    'error' in result ? reply.code((result as Failure).status).send({ error: (result as Failure).error })
      : reply.code(200).send(result);
  app.get(base, async (_request, reply) => reply.header('Cache-Control', 'no-store').send(await readModels(pool)));
  app.post<{ Body: { task_type: string; version: string; provider: string; cases: ShadowCase[] } }>(
    `${base}/shadow`, { schema: { body: shadowBody } }, async ({ body }, reply) =>
      send(reply, await recordShadow(pool, body.task_type, body.version, body.provider, body.cases)));
  app.post<{ Body: { task_type: string; baseline: VerifiedCase[]; recent: VerifiedCase[] } }>(
    `${base}/drift`, { schema: { body: driftBody } }, async ({ body }, reply) =>
      send(reply, await recordDrift(pool, body.task_type, body.baseline, body.recent)));
  app.post<{ Body: { task_type: string; version: string } }>(
    `${base}/promote`, { schema: { body: promoteBody } }, async ({ body, log }, reply) => {
      const result = await promote(pool, body.task_type, body.version);
      if (!('error' in result)) {
        log.info(result, 'Gateway model promoted');
        // The model change stands even if closing the item fails; the item then stays open for the owner.
        await closeDriftActions(pool, body.task_type, result.event_id, 'promotion')
          .catch((error) => log.warn({ code: error.code }, 'Drift item left open'));
      }
      return send(reply, result);
    });
  app.post<{ Body: { task_type: string; reason: 'drift_alert' | 'owner_decision' } }>(
    `${base}/rollback`, { schema: { body: rollbackBody } }, async ({ body, log }, reply) => {
      const result = await rollback(pool, body.task_type, body.reason);
      if (!('error' in result)) {
        log.info(result, 'Gateway model rolled back');
        // The model change stands even if closing the item fails; the item then stays open for the owner.
        await closeDriftActions(pool, body.task_type, result.event_id, 'rollback')
          .catch((error) => log.warn({ code: error.code }, 'Drift item left open'));
      }
      return send(reply, result);
    });
}
