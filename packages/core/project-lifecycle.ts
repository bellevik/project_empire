import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { realizedProfitCategories } from './ledger-profit.ts';
import { inTransaction, readEmergencyIncident, supersedeProjectCommands } from './project-control.ts';
import { projectParams } from './project-credentials.ts';
import { insertProjectCommand } from './project-commands.ts';

type Schemas = components['schemas'];
type State = Schemas['ProjectLifecycleState'];
type Input = Schemas['ProjectLifecycleInput'];
type Path = { id: string };

const transitions: Record<Input['action'], Partial<Record<State, State>>> = {
  pause: { active: 'paused' },
  simulate_budget_breach: { active: 'paused' },
  quarantine: { active: 'quarantined', paused: 'quarantined' },
  wind_down: { paused: 'winding_down', quarantined: 'winding_down' },
  return_to_paused: { winding_down: 'paused' },
  resume: { paused: 'active', quarantined: 'active' },
  archive: { winding_down: 'archived' },
};
const fields = 'project_id, transition_id, previous_state, state, command_id, recorded_at';
const path = '/v1/projects/:id/lifecycle';
const { ProjectLifecycleInput, ProjectArchiveReview, WindDownObligation } = contract.components.schemas;
const [standardTransition, budgetBreach, archiveTransition] = ProjectLifecycleInput.oneOf;
const obligations = ProjectArchiveReview.properties.obligations;
// Fastify validates the extracted request schema outside the OpenAPI document.
const archiveReviewSchema = {
  ...ProjectArchiveReview,
  properties: {
    ...ProjectArchiveReview.properties,
    obligations: {
      ...obligations,
      properties: Object.fromEntries(obligations.required.map((name) => [name, WindDownObligation])),
    },
  },
};
const lifecycleInputSchema = {
  oneOf: [standardTransition, budgetBreach, {
    ...archiveTransition,
    properties: { ...archiveTransition.properties, review: archiveReviewSchema },
  }],
};

export async function recordProjectTransition(client: PoolClient, id: string, previous: State, state: State,
  input: Input | { transition_id: string; action: 'emergency_pause'; incident_id: string }, commandId: string | null,
  source: { actor: string; provenance: string } = { actor: 'local-operator', provenance: 'core-lifecycle' }) {
  await client.query('UPDATE empire_core.projects SET lifecycle_state = $2 WHERE id = $1', [id, state]);
  const { rows: [receipt] } = await client.query(`
    WITH audited AS (
      INSERT INTO empire_core.audit_events (action, project_id, actor, command_id, provenance)
      VALUES ('project.lifecycle.' || ($6::jsonb->>'action'), $1, $7, $5, $8) RETURNING id
    )
    INSERT INTO empire_core.project_lifecycle_transitions
      (project_id, transition_id, previous_state, state, command_id, input, audit_event_id)
    SELECT $1, $2, $3, $4, $5, $6, id FROM audited
    RETURNING ${fields}, input->>'action' AS action
  `, [id, input.transition_id, previous, state, commandId, input, source.actor, source.provenance]);
  return receipt;
}

export function registerLifecycleRoutes(app: FastifyInstance, pool: Pool) {
  app.get<{ Params: Path }>(path, { schema: { params: projectParams } }, async (request, reply) => {
    const { rows: [project] } = await pool.query<Schemas['ProjectLifecycle']>(`
      SELECT p.id AS project_id, p.lifecycle_state AS state,
        CASE WHEN latest.transition_id IS NULL THEN NULL ELSE to_jsonb(latest) END AS latest_transition
      FROM empire_core.projects AS p LEFT JOIN LATERAL (
        SELECT ${fields}, input->>'action' AS action
        FROM empire_core.project_lifecycle_transitions
        WHERE project_id = p.id ORDER BY recorded_at DESC, transition_id DESC LIMIT 1
      ) AS latest ON true WHERE p.id = $1
    `, [request.params.id]);
    if (!project) return reply.code(404).send({ error: 'project_not_found' });
    if (project.latest_transition) {
      project.latest_transition.recorded_at = new Date(project.latest_transition.recorded_at).toISOString();
    }
    return project;
  });

  app.get<{ Params: Path }>('/v1/projects/:id/archive', { schema: { params: projectParams } }, async (request, reply) => {
    const { rows: [archive] } = await pool.query<Schemas['ProjectArchive']>(`
      SELECT project_id, transition_id, recorded_at AS archived_at, input->'review' AS review, lifetime_ledger
      FROM empire_core.project_lifecycle_transitions
      CROSS JOIN LATERAL (
        SELECT jsonb_build_object(
          'entry_count', count(*)::text,
          'profit_before_subscription_sek_minor', coalesce(
            sum(amount_sek_minor) FILTER (WHERE category IN (${realizedProfitCategories})), 0
          )::text
        ) AS lifetime_ledger
        FROM empire_core.financial_ledger_entries WHERE project_id = $1
      ) AS totals
      WHERE project_id = $1 AND state = 'archived'
    `, [request.params.id]);
    return archive ?? reply.code(404).send({ error: 'project_archive_not_found' });
  });

  app.post<{ Params: Path; Body: Input }>(path, {
    schema: { params: projectParams, body: lifecycleInputSchema },
  }, async (request, reply) => {
    const { id } = request.params;
    const input = request.body;
    const result = await inTransaction(pool, async (client) => {
      const emergency = await readEmergencyIncident(client);
      const { rows: [project] } = await client.query<{ lifecycle_state: State }>(`
        SELECT lifecycle_state FROM empire_core.projects WHERE id = $1 FOR UPDATE
      `, [id]);
      if (!project) return { status: 404, body: { error: 'project_not_found' } };
      const { rows: [existing] } = await client.query(`
        SELECT ${fields}, input->>'action' AS action, input = $3::jsonb AS identical
        FROM empire_core.project_lifecycle_transitions WHERE project_id = $1 AND transition_id = $2
      `, [id, input.transition_id, input]);
      if (existing) {
        const { identical, ...receipt } = existing;
        return identical ? { status: 200, body: receipt } : { status: 409, body: { error: 'transition_id_conflict' } };
      }
      if (emergency) return { status: 409, body: { error: 'emergency_pause_active' } };
      if (input.action === 'simulate_budget_breach' && input.observed_minor < input.cap_minor) {
        return { status: 409, body: { error: 'budget_cap_not_reached' } };
      }
      const previous = project.lifecycle_state;
      const state = transitions[input.action][previous];
      if (!state) return { status: 409, body: { error: 'lifecycle_transition_not_allowed' } };

      const command = state === 'archived' ? undefined : await insertProjectCommand(client, id, {
        command_id: randomUUID(), type: state === 'active' ? 'resume' : 'pause', ttl_seconds: 300,
      });
      await supersedeProjectCommands(client, id, command?.command_id);
      const receipt = await recordProjectTransition(client, id, previous, state, input, command?.command_id ?? null);
      return { status: 201, body: receipt };
    });
    return reply.code(result.status).send(result.body);
  });
}
