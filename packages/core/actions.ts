import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import { routeRoutine } from '../intelligence-gateway/routine.ts';
import type { components } from '../project-sdk/schema.ts';

type Schemas = components['schemas'];
type Action = Schemas['Action'];
type ActionInput = Schemas['ActionInput'];
type DecisionInput = Schemas['ActionDecisionInput'];
type Decision = Schemas['ActionDecision'];
type Params = { actionId: string };
export type ActionDecisionInput = DecisionInput;
type ActionRow = {
  id: string;
  project_id: string | null;
  document: ActionInput;
  created_at: Date;
  deadline_at: Date;
  approval_expires_at: Date | null;
  checked_at: Date;
  latest_decision: Decision | null;
};
export type DecisionResult = { status: 200 | 201; body: Decision } |
  { status: 400 | 404 | 409 | 410; body: { error: string } };

const { ActionInput: inputSchema, ActionDecisionInput: decisionSchema, Event } = contract.components.schemas;
export { decisionSchema };
export const params = { type: 'object', required: ['actionId'], properties: { actionId: Event.properties.event_id } };
const path = '/v1/actions';
const actor = 'local-operator';
const decisionReceipt = `document || jsonb_build_object(
  'action_id', action_id, 'decided_at', to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'actor', '${actor}'
)`;

const actionRows = `
  SELECT action.*, statement_timestamp() AS checked_at, latest.receipt AS latest_decision
  FROM empire_core.actions AS action
  LEFT JOIN LATERAL (
    SELECT ${decisionReceipt} AS receipt
    FROM empire_core.action_decisions WHERE action_id = action.id ORDER BY sequence DESC LIMIT 1
  ) AS latest ON true
`;

function canonicalDestination(value: string) {
  const match = /^https:\/\/([^/]+)(\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*)?$/.exec(value);
  if (!match || match[0] !== value) return null;
  const [, host, pathname = '/'] = match;
  const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  if (host.length > 253 || hostname.exec(host)?.[0] !== host) return null;
  if (pathname.split('/').some((segment) => segment === '.' || segment === '..')) return null;
  return { host, url: `https://${host}${pathname}` };
}

export function actionDestinations(values: string[]) {
  const allowed = new Map<string, string>();
  for (const value of values) {
    const destination = canonicalDestination(value);
    if (!destination) throw new Error('Invalid configured Action Center destination');
    allowed.set(destination.url, destination.host);
  }
  return allowed;
}

export function statusOf(row: ActionRow): Action['status'] {
  const decision = row.latest_decision;
  if (decision?.decision === 'complete_manually') return 'completed';
  if (decision?.decision === 'reject') return 'rejected';
  if (row.checked_at >= row.deadline_at) return 'expired';
  if (decision?.decision === 'approve') {
    return row.approval_expires_at && row.checked_at < row.approval_expires_at ? 'approved' : 'approval_expired';
  }
  if (decision?.decision === 'request_research') return 'research_requested';
  if (decision?.decision === 'defer' && Date.parse(decision.defer_until!) > row.checked_at.valueOf()) return 'deferred';
  return 'pending';
}

export function presentAction(row: ActionRow, allowed: ReadonlyMap<string, string>): Action {
  const url = row.document.external_url ?? null;
  const external_host = allowed.get(url ?? '') ?? null;
  return {
    ...row.document, source: row.project_id === null ? 'core' : 'project', action_id: row.id,
    created_at: row.created_at.toISOString(), status: statusOf(row),
    latest_decision: row.latest_decision, external_host, external_url: external_host ? url : null,
  };
}

export async function findAction(pool: Pool, actionId: string) {
  const { rows: [row] } = await pool.query<ActionRow>(`${actionRows} WHERE action.id = $1`, [actionId]);
  return row;
}

export async function recordDecision(pool: Pool, actionId: string, input: DecisionInput,
  provenance = 'core-actions'): Promise<DecisionResult> {
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    // Keep decision ordering and expiry checks consistent even when a request waits behind another writer.
    const { rowCount } = await client.query('SELECT id FROM empire_core.actions WHERE id = $1 FOR UPDATE', [actionId]);
    if (!rowCount) return { status: 404, body: { error: 'action_not_found' } };

    const { rows: [existing] } = await client.query<{ receipt: Decision; identical: boolean }>(`
      SELECT ${decisionReceipt} AS receipt, document = $3::jsonb AS identical
      FROM empire_core.action_decisions WHERE action_id = $1 AND decision_id = $2
    `, [actionId, input.decision_id, input]);
    if (existing) {
      return existing.identical
        ? { status: 200, body: existing.receipt }
        : { status: 409, body: { error: 'action_decision_id_conflict' } };
    }

    const { rows: [row] } = await client.query<ActionRow>(`${actionRows} WHERE action.id = $1`, [actionId]);
    const status = statusOf(row);
    if (status === 'expired') return { status: 410, body: { error: 'action_expired' } };
    if (status === 'completed' || status === 'rejected') {
      return { status: 409, body: { error: 'action_already_closed' } };
    }

    if (input.decision === 'approve') {
      if (!row.approval_expires_at) return { status: 409, body: { error: 'action_approval_unavailable' } };
      if (row.checked_at >= row.approval_expires_at) {
        return { status: 410, body: { error: 'action_approval_expired' } };
      }
      if (status === 'approved') return { status: 409, body: { error: 'action_already_approved' } };
    }
    const deferUntil = input.defer_until === undefined ? null : new Date(input.defer_until);
    if (deferUntil && (deferUntil <= row.checked_at || deferUntil >= row.deadline_at)) {
      return { status: 400, body: { error: 'action_invalid_deferral' } };
    }

    const { rows: [saved] } = await client.query<{ receipt: Decision | null; decided_at: Date }>(`
      WITH checked AS MATERIALIZED (
        SELECT clock_timestamp() AS decided_at
      ), recorded AS (
        INSERT INTO empire_core.action_decisions (action_id, decision_id, document, decided_at)
        SELECT $1, $2, $3, decided_at FROM checked
        WHERE decided_at < $4 AND ($6::timestamptz IS NULL OR decided_at < $6)
          AND ($7::timestamptz IS NULL OR decided_at < $7)
        RETURNING *
      ), audited AS (
        INSERT INTO empire_core.audit_events
          (action, project_id, actor, action_id, action_decision_id, provenance)
        SELECT 'action.' || recorded.decision, actions.project_id, $5, action_id, decision_id, $8
        FROM recorded JOIN empire_core.actions ON actions.id = recorded.action_id
      )
      SELECT (SELECT ${decisionReceipt} FROM recorded) AS receipt, decided_at
      FROM checked
    `, [actionId, input.decision_id, input, row.deadline_at, actor,
      input.decision === 'approve' ? row.approval_expires_at : null, deferUntil, provenance]);
    if (!saved.receipt) {
      if (saved.decided_at >= row.deadline_at) return { status: 410, body: { error: 'action_expired' } };
      if (input.decision === 'approve') return { status: 410, body: { error: 'action_approval_expired' } };
      return { status: 400, body: { error: 'action_invalid_deferral' } };
    }
    await client.query('COMMIT');
    committed = true;
    return { status: 201, body: saved.receipt };
  } finally {
    try {
      // Read-only exits and failed writes release their lock without any side effects.
      if (!committed) await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}

export async function listActions(pool: Pool, allowed: ReadonlyMap<string, string>, log: FastifyBaseLogger) {
  const { rows } = await pool.query<ActionRow>(`${actionRows} ORDER BY action.created_at DESC, action.id`);
  const entries = rows.map((row) => {
    const action = presentAction(row, allowed);
    const awaitingApproval = (action.status === 'pending' || action.status === 'research_requested') &&
      row.approval_expires_at !== null && row.checked_at < row.approval_expires_at;
    const critical = action.risk === 'critical' && action.status === 'pending';
    return { action, rank: critical ? 2 : awaitingApproval ? 1 : 0, awaitingApproval };
  });
  if (entries.some(({ awaitingApproval }) => awaitingApproval)) {
    const gateway = await routeRoutine({ requires_approval: true });
    log.info({ gateway, task: 'actions.triage' }, 'Action Center priority advice');
    if (gateway.outcome === 'accepted') entries.sort((a, b) => b.rank - a.rank);
  }
  return entries.map(({ action }) => action);
}

export function invalidDecisionDetails(input: DecisionInput) {
  const defers = input.decision === 'defer';
  const completes = input.decision === 'complete_manually';
  return defers !== (input.defer_until !== undefined) || (defers && !Number.isFinite(Date.parse(input.defer_until!))) ||
    completes !== (input.completion_evidence_reference !== undefined) ||
    (!completes && input.actual_minutes !== undefined);
}

export function registerActionRoutes(app: FastifyInstance, pool: Pool, destinations: string[]) {
  const allowed = actionDestinations(destinations);

  app.post<{ Body: ActionInput }>(path, { schema: { body: inputSchema } }, async (request, reply) => {
    const input = request.body;
    const external = input.external_url == null ? null : canonicalDestination(input.external_url);
    const approvedDestination = input.external_url == null || (external !== null && allowed.has(external.url));
    const deadline = Date.parse(input.deadline_at);
    const approvalExpiry = input.approval ? Date.parse(input.approval.expires_at) : null;
    if (!Number.isFinite(deadline) || (approvalExpiry !== null &&
      (!Number.isFinite(approvalExpiry) || approvalExpiry > deadline))) {
      return reply.code(400).send({ error: 'action_invalid_deadline' });
    }
    const document = { ...input, amount: input.amount ?? null, external_url: external?.url ?? input.external_url ?? null,
      approval: input.approval ?? null };
    reply.header('Cache-Control', 'no-store');

    const { rows: [created] } = await pool.query<ActionRow>(`
      WITH recorded AS (
        INSERT INTO empire_core.actions (project_id, source_event_id, document, deadline_at, approval_expires_at, created_at)
        SELECT project_id, report_id, $3, $4, $5, statement_timestamp()
        FROM empire_core.project_reports
        WHERE project_id = $1 AND kind = 'event' AND report_id = $2 AND $6::boolean
          AND $4::timestamptz > statement_timestamp()
          AND ($5::timestamptz IS NULL OR $5::timestamptz > statement_timestamp())
        ON CONFLICT (project_id, source_event_id) DO NOTHING
        RETURNING *
      ), audited AS (
        INSERT INTO empire_core.audit_events (action, project_id, actor, report_id, action_id, provenance)
        SELECT 'action.created', project_id, $7, source_event_id, id, 'core-actions' FROM recorded
      )
      SELECT recorded.*, created_at AS checked_at, NULL AS latest_decision FROM recorded
    `, [input.project_id, input.source_event_id, document, new Date(deadline),
      approvalExpiry === null ? null : new Date(approvalExpiry), approvedDestination, actor]);
    if (created) return reply.code(201).send(presentAction(created, allowed));

    const { rows: [existing] } = await pool.query<ActionRow & { identical: boolean }>(`
      SELECT current.*, document = $3::jsonb AS identical FROM (${actionRows}) AS current
      WHERE project_id = $1 AND source_event_id = $2
    `, [input.project_id, input.source_event_id, document]);
    if (existing) {
      if (existing.identical) return presentAction(existing, allowed);
      return reply.code(409).send({ error: 'action_source_conflict' });
    }
    if (!approvedDestination) return reply.code(400).send({ error: 'action_destination_not_permitted' });
    const { rowCount } = await pool.query(`
      SELECT 1 FROM empire_core.project_reports WHERE project_id = $1 AND kind = 'event' AND report_id = $2
    `, [input.project_id, input.source_event_id]);
    if (!rowCount) return reply.code(404).send({ error: 'action_source_not_found' });
    return reply.code(410).send({ error: 'action_expired' });
  });

  app.get(path, async (request, reply) => {
    const actions = await listActions(pool, allowed, request.log);
    return reply.header('Cache-Control', 'no-store').send({ actions });
  });

  app.get<{ Params: Params }>(`${path}/:actionId`, { schema: { params } }, async (request, reply) => {
    const row = await findAction(pool, request.params.actionId);
    return row ? reply.header('Cache-Control', 'no-store').send(presentAction(row, allowed))
      : reply.code(404).send({ error: 'action_not_found' });
  });

  app.get<{ Params: Params }>(`${path}/:actionId/decisions`, { schema: { params } }, async (request, reply) => {
    const { actionId } = request.params;
    const { rows: [row] } = await pool.query<{ decisions: Decision[] }>(`
      SELECT ARRAY(
        SELECT ${decisionReceipt} FROM empire_core.action_decisions WHERE action_id = $1 ORDER BY sequence
      ) AS decisions
      FROM empire_core.actions WHERE id = $1
    `, [actionId]);
    return row ? reply.header('Cache-Control', 'no-store').send(row) : reply.code(404).send({ error: 'action_not_found' });
  });

  app.post<{ Params: Params; Body: DecisionInput }>(`${path}/:actionId/decisions`, {
    schema: { params, body: decisionSchema },
  }, async (request, reply) => {
    const input = request.body;
    if (invalidDecisionDetails(input)) return reply.code(400).send({ error: 'action_invalid_decision_details' });
    const result = await recordDecision(pool, request.params.actionId, input);
    return reply.header('Cache-Control', 'no-store').code(result.status).send(result.body);
  });

  app.get<{ Params: Params }>(`${path}/:actionId/approval`, { schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const row = await findAction(pool, request.params.actionId);
    if (!row) return reply.code(404).send({ error: 'action_not_found' });
    const status = statusOf(row);
    if (status === 'approval_expired' || status === 'expired') {
      return reply.code(410).send({ error: 'action_approval_expired' });
    }
    if (status !== 'approved' || !row.document.approval || !row.latest_decision || !row.approval_expires_at) {
      return reply.code(409).send({ error: 'action_no_active_approval' });
    }
    const approval: Schemas['CurrentActionApproval'] = {
      action_id: row.id, decision_id: row.latest_decision.decision_id, project_id: row.document.project_id,
      scope: row.document.approval.scope, expires_at: row.approval_expires_at.toISOString(),
      amount: row.document.amount ?? null,
    };
    return approval;
  });
}
