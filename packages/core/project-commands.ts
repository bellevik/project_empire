import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { projectParams } from './project-credentials.ts';

type Schemas = components['schemas'];
type CommandInput = Schemas['CommandInput'];
type Acknowledgement = Schemas['CommandAcknowledgement'];
type ProjectPath = { id: string };
type CommandPath = ProjectPath & { commandId: string };
type CommandRow = Omit<Schemas['ProjectCommand'], 'created_at' | 'expires_at'> & {
  created_at: Date;
  expires_at: Date;
};
type AcknowledgementRow = Acknowledgement & { command_id: string; acknowledged_at: Date };

const { CommandInput, CommandAcknowledgement } = contract.components.schemas;
const fields = 'id AS command_id, project_id, type, created_at, expires_at';
const receiptFields = 'id AS command_id, outcome, acknowledged_at';
const path = '/v1/projects/:id/commands';
const projectOnly = { projectAccess: 'required' } as const;

export function registerCommandRoutes(app: FastifyInstance, pool: Pool) {
  app.post<{ Params: ProjectPath; Body: CommandInput }>(path, {
    schema: { params: projectParams, body: CommandInput },
  }, async (request, reply) => {
    const { id } = request.params;
    const { command_id, type, ttl_seconds } = request.body;
    const { rows: [created] } = await pool.query<CommandRow>(`
      WITH issued AS (
        INSERT INTO empire_core.project_commands
          (project_id, id, type, ttl_seconds, created_at, expires_at)
        SELECT id, $2, $3, $4::integer, statement_timestamp(),
          statement_timestamp() + $4::integer * interval '1 second'
        FROM empire_core.projects
        WHERE id = $1 AND (manifest->'permitted_controls') ? $3
        ON CONFLICT (project_id, id) DO NOTHING
        RETURNING *
      ), audited AS (
        INSERT INTO empire_core.audit_events (action, project_id, actor, command_id, provenance)
        SELECT 'project.command.issued', project_id, 'local-operator', id, 'core-commands' FROM issued
      )
      SELECT ${fields} FROM issued
    `, [id, command_id, type, ttl_seconds]);
    if (created) return reply.code(201).send(created);

    // Read after any competing insert has committed.
    const { rows: [existing] } = await pool.query<CommandRow & { identical: boolean }>(`
      SELECT ${fields}, (type = $3 AND ttl_seconds = $4) AS identical
      FROM empire_core.project_commands WHERE project_id = $1 AND id = $2
    `, [id, command_id, type, ttl_seconds]);
    if (existing) {
      const { identical, ...command } = existing;
      if (identical) return command;
      return reply.code(409).send({ error: 'command_id_conflict' });
    }

    const { rowCount } = await pool.query('SELECT 1 FROM empire_core.projects WHERE id = $1', [id]);
    if (!rowCount) return reply.code(404).send({ error: 'project_not_found' });
    return reply.code(403).send({ error: 'command_not_permitted' });
  });

  app.get<{ Params: ProjectPath }>(path, {
    config: projectOnly, schema: { params: projectParams },
  }, async (request, reply) => {
    const { id } = request.params;
    if (request.credentialProjectId !== id) {
      return reply.code(403).send({ error: 'project_scope_mismatch' });
    }
    const { rows } = await pool.query<CommandRow>(`
      SELECT ${fields} FROM empire_core.project_commands
      WHERE project_id = $1 AND outcome IS NULL AND expires_at > clock_timestamp()
      ORDER BY created_at, id LIMIT 1
    `, [id]);
    return reply.header('Cache-Control', 'no-store').send({ commands: rows });
  });

  app.post<{ Params: CommandPath; Body: Acknowledgement }>(`${path}/:commandId/acknowledge`, {
    config: projectOnly,
    schema: {
      params: {
        ...projectParams,
        required: ['id', 'commandId'],
        properties: { ...projectParams.properties, commandId: CommandInput.properties.command_id },
      },
      body: CommandAcknowledgement,
    },
  }, async (request, reply) => {
    const { id, commandId } = request.params;
    if (request.credentialProjectId !== id) {
      return reply.code(403).send({ error: 'project_scope_mismatch' });
    }
    const { outcome } = request.body;
    const { rows: [receipt] } = await pool.query<AcknowledgementRow>(`
      WITH locked AS MATERIALIZED (
        SELECT project_id, id, expires_at FROM empire_core.project_commands
        WHERE project_id = $1 AND id = $2 AND outcome IS NULL
        FOR UPDATE
      ), checked AS MATERIALIZED (
        SELECT *, clock_timestamp() AS checked_at FROM locked
      ), acknowledged AS (
        UPDATE empire_core.project_commands AS command
        SET outcome = $3, acknowledged_at = checked.checked_at
        FROM checked
        WHERE command.project_id = checked.project_id AND command.id = checked.id
          AND checked.checked_at < checked.expires_at
        RETURNING command.*
      ), audited AS (
        INSERT INTO empire_core.audit_events (action, project_id, actor, command_id, provenance)
        SELECT 'project.command.' || outcome, project_id, 'project:' || project_id, id, 'core-commands'
        FROM acknowledged
      )
      SELECT ${receiptFields} FROM acknowledged
    `, [id, commandId, outcome]);
    if (receipt) return reply.code(201).send(receipt);

    const { rows: [existing] } = await pool.query<{ outcome: Acknowledgement['outcome'] | null; acknowledged_at: Date | null; command_id: string }>(`
      SELECT ${receiptFields} FROM empire_core.project_commands WHERE project_id = $1 AND id = $2
    `, [id, commandId]);
    if (!existing) return reply.code(404).send({ error: 'command_not_found' });
    if (existing.outcome === outcome) return existing;
    if (existing.outcome !== null) return reply.code(409).send({ error: 'acknowledgement_conflict' });
    return reply.code(410).send({ error: 'command_expired' });
  });
}
