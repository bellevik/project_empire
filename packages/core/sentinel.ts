import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { insertProjectCommand } from './project-commands.ts';
import { inTransaction, readEmergencyIncident, supersedeProjectCommands } from './project-control.ts';
import { recordProjectTransition } from './project-lifecycle.ts';

type Schemas = components['schemas'];
type Input = Schemas['SentinelIncidentInput'];
type State = Schemas['ProjectLifecycleState'];
const base = '/v1/sentinel';
const incidentPath = `${base}/incidents/:id`;
const inputSchema = contract.components.schemas.SentinelIncidentInput;
const params = { type: 'object', required: ['id'], properties: { id: inputSchema.properties.incident_id } };
const incidentFields = 'incident_id, reason, opened_at, opened_by, cleared_at, cleared_by';

async function pauseProjects(client: PoolClient, incidentId: string) {
  const { rows } = await client.query<{ id: string; lifecycle_state: State; heartbeat_interval_seconds: number }>(`
    SELECT id, lifecycle_state, coalesce((manifest->>'health_interval_seconds')::integer, 60) AS heartbeat_interval_seconds
    FROM empire_core.projects ORDER BY id COLLATE "C" FOR UPDATE
  `);
  for (const project of rows) {
    const { id, lifecycle_state: previous, heartbeat_interval_seconds: interval } = project;
    const state = previous === 'active' ? 'paused' : previous;
    let transitionId = null;
    let commandId = null;
    if (state !== 'archived') {
      const command = await insertProjectCommand(client, id, { command_id: randomUUID(), type: 'pause', ttl_seconds: 300 });
      commandId = command?.command_id ?? null;
      await supersedeProjectCommands(client, id, commandId);
      transitionId = randomUUID();
      await recordProjectTransition(client, id, previous, state, {
        action: 'emergency_pause', transition_id: transitionId, incident_id: incidentId,
      }, commandId);
    }
    await client.query(`
      INSERT INTO empire_core.sentinel_targets
        (incident_id, project_id, state_at_activation, heartbeat_interval_seconds, transition_id, command_id)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [incidentId, id, state, interval, transitionId, commandId]);
  }
}

export function registerSentinelRoutes(app: FastifyInstance, pool: Pool) {
  app.get(base, async () => {
    const { rows: [control] } = await pool.query(`
      SELECT incident_id AS active_incident_id, incident_id IS NOT NULL AS dispatch_held
      FROM empire_core.sentinel_control WHERE singleton
    `);
    return control;
  });

  app.post<{ Body: Input }>(`${base}/incidents`, { schema: { body: inputSchema } }, async (request, reply) => {
    const { incident_id: id, reason } = request.body;
    const result = await inTransaction(pool, async (client) => {
      const active = await readEmergencyIncident(client, true);
      const { rows: [existing] } = await client.query(`
        SELECT ${incidentFields} FROM empire_core.sentinel_incidents WHERE incident_id = $1
      `, [id]);
      if (existing) return existing.reason === reason ? { status: 200, body: existing }
        : { status: 409, body: { error: 'incident_id_conflict' } };
      if (active) return { status: 409, body: { error: 'emergency_pause_active' } };
      const { rows: [incident] } = await client.query(`
        INSERT INTO empire_core.sentinel_incidents (incident_id, reason) VALUES ($1, $2) RETURNING ${incidentFields}
      `, [id, reason]);
      await client.query('UPDATE empire_core.sentinel_control SET incident_id = $1 WHERE singleton', [id]);
      await pauseProjects(client, id);
      return { status: 201, body: incident };
    });
    return reply.code(result.status).send(result.body);
  });

  app.get<{ Params: { id: string } }>(incidentPath, { schema: { params } }, async (request, reply) => {
    const { rows: [incident] } = await pool.query(`
      SELECT ${incidentFields}, ARRAY(
        SELECT jsonb_build_object(
          'project_id', target.project_id, 'state_at_activation', target.state_at_activation,
          'command_id', target.command_id, 'last_heartbeat_received_at', heartbeat.received_at,
          'contact', CASE
            WHEN least(heartbeat.received_at, heartbeat.occurred_at) >= statement_timestamp()
              - target.heartbeat_interval_seconds * interval '2 seconds' THEN 'recent_heartbeat'
            ELSE 'offline' END,
          'acknowledgement', CASE
            WHEN target.state_at_activation = 'archived' THEN 'archived'
            WHEN target.command_id IS NULL THEN 'unsupported'
            WHEN command.outcome IS NOT NULL THEN command.outcome
            WHEN command.superseded_at IS NOT NULL THEN 'superseded'
            WHEN command.expires_at <= statement_timestamp() THEN 'expired'
            ELSE 'pending' END,
          'acknowledged_at', command.acknowledged_at
        )
        FROM empire_core.sentinel_targets AS target
        LEFT JOIN empire_core.project_commands AS command
          ON command.project_id = target.project_id AND command.id = target.command_id
        LEFT JOIN LATERAL (
          SELECT received_at, occurred_at FROM empire_core.project_reports
          WHERE project_id = target.project_id AND kind = 'heartbeat'
          ORDER BY received_at DESC, report_id DESC LIMIT 1
        ) AS heartbeat ON true
        WHERE target.incident_id = incident.incident_id ORDER BY target.project_id COLLATE "C"
      ) AS projects FROM empire_core.sentinel_incidents AS incident WHERE incident_id = $1
    `, [request.params.id]);
    return incident ?? reply.code(404).send({ error: 'incident_not_found' });
  });

  app.post<{ Params: { id: string } }>(`${incidentPath}/clear`, { schema: { params } }, async (request, reply) => {
    const { id } = request.params;
    const incident = await inTransaction(pool, async (client) => {
      const active = await readEmergencyIncident(client, true);
      if (active === id) {
        await client.query(`
          UPDATE empire_core.sentinel_incidents
          SET cleared_at = clock_timestamp(), cleared_by = 'local-operator' WHERE incident_id = $1
        `, [id]);
        await client.query('UPDATE empire_core.sentinel_control SET incident_id = NULL WHERE singleton');
      }
      const { rows: [record] } = await client.query(`
        SELECT ${incidentFields} FROM empire_core.sentinel_incidents WHERE incident_id = $1
      `, [id]);
      return record;
    });
    return incident ?? reply.code(404).send({ error: 'incident_not_found' });
  });
}
