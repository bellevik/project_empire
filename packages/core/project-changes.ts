import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { inTransaction, readEmergencyIncident, supersedeProjectCommands } from './project-control.ts';
import { projectParams } from './project-credentials.ts';
import { insertProjectCommand } from './project-commands.ts';
import { recordProjectTransition } from './project-lifecycle.ts';

// Owner management of the registry from the phone or a Mac script (P05-06). Both paths call these functions, so
// they share validation, idempotency and the archive-or-delete rule; only the recorded source differs.

type Schemas = components['schemas'];
export type RegistrationInput = Schemas['ProjectChangeRegistration'];
export type RemovalInput = Schemas['ProjectRemovalInput'];
export type RemovalPreview = Schemas['ProjectRemovalPreview'];
type State = Schemas['ProjectLifecycleState'];
type Result = { status: number; body: object };
export type ChangeSource = { source: 'operator' | 'phone'; actor: string; provenance: string };

export const operatorSource: ChangeSource = { source: 'operator', actor: 'local-operator', provenance: 'core-registry' };
export const phoneSource: ChangeSource = { source: 'phone', actor: 'owner-phone', provenance: 'core-mobile-touch-id' };

const { ProjectChangeRegistration, ProjectRemovalInput, ProjectKind } = contract.components.schemas;
// Fastify validates the extracted request schema outside the OpenAPI document, so references are resolved here.
export const registrationSchema = {
  ...ProjectChangeRegistration,
  properties: { ...ProjectChangeRegistration.properties, kind: ProjectKind },
};
export const removalSchema = ProjectRemovalInput;

/** The schema pattern admits only https URLs without credentials; this also checks the URL parses with a host. */
export function invalidLink(link: string | undefined) {
  if (link === undefined) return false;
  try {
    const url = new URL(link);
    return url.protocol !== 'https:' || url.username !== '' || url.password !== '' || !url.hostname.includes('.');
  } catch {
    return true;
  }
}

// History that makes a project worth keeping: any money, command, credential, transition, report or action, or
// any audit row besides its own registration. Only a project with none of these may be deleted outright.
const previewSelect = `
  SELECT p.id AS project_id, p.name, p.kind, p.link, p.lifecycle_state AS state, jsonb_build_object(
    'ledger_entries', (SELECT count(*) FROM empire_core.ledger_entries WHERE project_id = p.id),
    'commands', (SELECT count(*) FROM empire_core.project_commands WHERE project_id = p.id),
    'credentials', (SELECT count(*) FROM empire_core.project_credentials WHERE project_id = p.id),
    'transitions', (SELECT count(*) FROM empire_core.project_lifecycle_transitions WHERE project_id = p.id),
    'reports', (SELECT count(*) FROM empire_core.project_reports WHERE project_id = p.id),
    'actions', (SELECT count(*) FROM empire_core.actions WHERE project_id = p.id),
    'audit_events', (SELECT count(*) FROM empire_core.audit_events
      WHERE project_id = p.id AND action <> 'project.registered')
  ) AS history
  FROM empire_core.projects AS p`;

type PreviewRow = {
  project_id: string; name: string; kind: string | null; link: string | null; state: State;
  history: Record<string, number>;
};

function preview(row: PreviewRow, emergency: boolean): RemovalPreview & { kind: string | null; link: string | null } {
  const outcome = Object.values(row.history).some((count) => count > 0) ? 'archive' : 'delete';
  const reason = row.state === 'archived' ? 'project_already_archived' : emergency ? 'emergency_pause_active' : null;
  return {
    project_id: row.project_id, name: row.name, kind: row.kind, link: row.link, state: row.state, outcome,
    removable: reason === null, reason, history: row.history as RemovalPreview['history'],
  };
}

async function emergencyActive(db: Pool | PoolClient) {
  const { rows: [control] } = await db.query<{ incident_id: string | null }>(
    'SELECT incident_id FROM empire_core.sentinel_control WHERE singleton');
  return control?.incident_id != null;
}

/** Every project with what removing it would do. Archived projects stay listed with their history. */
export async function listProjects(pool: Pool) {
  const { rows } = await pool.query<PreviewRow>(`${previewSelect} ORDER BY p.id COLLATE "C"`);
  const emergency = await emergencyActive(pool);
  return rows.map((row) => {
    const { project_id, name, kind, link, state, outcome, removable, reason } = preview(row, emergency);
    return { id: project_id, name, kind, link, status: state, removal: { outcome, removable, reason } };
  });
}

export async function previewRemoval(pool: Pool, id: string) {
  const { rows: [row] } = await pool.query<PreviewRow>(`${previewSelect} WHERE p.id = $1`, [id]);
  if (!row) return undefined;
  const { kind: _kind, link: _link, ...result } = preview(row, await emergencyActive(pool));
  return result;
}

const receiptFields = 'change_id, project_id, change, outcome, source, recorded_at';

async function replay(client: PoolClient, changeId: string, change: string, input: object): Promise<Result | undefined> {
  const { rows: [existing] } = await client.query(`
    SELECT ${receiptFields}, change = $2 AND input = $3::jsonb AS identical
    FROM empire_core.project_changes WHERE change_id = $1
  `, [changeId, change, input]);
  if (!existing) return;
  const { identical, ...receipt } = existing;
  return identical ? { status: 200, body: receipt } : { status: 409, body: { error: 'change_id_conflict' } };
}

async function recordChange(client: PoolClient, changeId: string, projectId: string, change: 'register' | 'remove',
  outcome: 'registered' | 'archived' | 'deleted', input: object, source: ChangeSource, removed: object | null = null) {
  const { rows: [receipt] } = await client.query(`
    INSERT INTO empire_core.project_changes (change_id, project_id, change, outcome, input, source, provenance, removed)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${receiptFields}
  `, [changeId, projectId, change, outcome, input, source.source, source.provenance, removed]);
  return receipt;
}

export async function registerProject(pool: Pool, body: RegistrationInput, source: ChangeSource): Promise<Result> {
  const { change_id, ...input } = body;
  if (invalidLink(input.link)) return { status: 400, body: { error: 'invalid_link' } };
  return inTransaction(pool, async (client) => {
    const replayed = await replay(client, change_id, 'register', input);
    if (replayed) return replayed;
    if (await readEmergencyIncident(client)) return { status: 409, body: { error: 'emergency_pause_active' } };
    const { rows: [project] } = await client.query(`
      INSERT INTO empire_core.projects (id, name, kind, link) VALUES ($1, $2, $3, $4)
      ON CONFLICT (id) DO NOTHING
      RETURNING id, name, kind, link, lifecycle_state AS status
    `, [input.id, input.name.trim(), input.kind, input.link ?? null]);
    if (!project) return { status: 409, body: { error: 'project_already_exists' } };
    // The same audit event and job as the operator registration route.
    await client.query(`
      WITH audited AS (
        INSERT INTO empire_core.audit_events (action, project_id, actor, provenance)
        VALUES ('project.registered', $1, $2, $3) RETURNING id
      )
      INSERT INTO empire_core.jobs (audit_event_id, kind) SELECT id, 'project.registered' FROM audited
    `, [project.id, source.actor, source.provenance]);
    const receipt = await recordChange(client, change_id, project.id, 'register', 'registered', input, source);
    return { status: 201, body: { ...receipt, project } };
  });
}

// The lifecycle steps from each state to archived; removal walks them in one transaction.
const archivePath: Record<Exclude<State, 'archived'>, ['pause' | 'wind_down' | 'archive', State][]> = {
  active: [['pause', 'paused'], ['wind_down', 'winding_down'], ['archive', 'archived']],
  paused: [['wind_down', 'winding_down'], ['archive', 'archived']],
  quarantined: [['wind_down', 'winding_down'], ['archive', 'archived']],
  winding_down: [['archive', 'archived']],
};

/**
 * The archive review a removal records. Nothing here claims an obligation is settled: each is retained, with this
 * change as the reference, for the owner to follow up outside Empire.
 */
function removalReview(changeId: string, commandId: string | undefined) {
  const ref = `project-change:${changeId}`;
  const retained = { disposition: 'retained', evidence_ref: ref };
  return {
    obligations: Object.fromEntries(['refunds', 'support', 'contracts', 'subscriptions', 'dns', 'credentials', 'backups']
      .map((name) => [name, retained])),
    retention_policy_ref: ref,
    shutdown_ref: commandId ? `project-command:${commandId}` : ref,
    code_ref: ref,
    results_ref: ref,
    lessons_ref: ref,
  };
}

export async function removeProject(pool: Pool, id: string, body: RemovalInput, source: ChangeSource): Promise<Result> {
  const { change_id, expected_outcome } = body;
  const input = { project_id: id, expected_outcome };
  return inTransaction(pool, async (client) => {
    const replayed = await replay(client, change_id, 'remove', input);
    if (replayed) return replayed;
    if (await readEmergencyIncident(client)) return { status: 409, body: { error: 'emergency_pause_active' } };
    const { rows: [locked] } = await client.query(
      'SELECT id FROM empire_core.projects WHERE id = $1 FOR UPDATE', [id]);
    if (!locked) return { status: 404, body: { error: 'project_not_found' } };
    const { rows: [row] } = await client.query<PreviewRow>(`${previewSelect} WHERE p.id = $1`, [id]);
    const current = preview(row, false);
    if (current.reason) return { status: 409, body: { error: current.reason } };
    // The owner confirmed one outcome; if history appeared since, nothing happens and the app asks again.
    if (current.outcome !== expected_outcome) return { status: 409, body: { error: 'removal_outcome_changed' } };

    if (current.outcome === 'delete') {
      const { rows: [removed] } = await client.query(`
        SELECT to_jsonb(p) AS project,
          coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at) FROM empire_core.audit_events AS a
            WHERE a.project_id = p.id), '[]') AS audit_events,
          coalesce((SELECT jsonb_agg(to_jsonb(j)) FROM empire_core.jobs AS j
            JOIN empire_core.audit_events AS a ON a.id = j.audit_event_id WHERE a.project_id = p.id), '[]') AS jobs,
          coalesce((SELECT jsonb_agg(to_jsonb(e)) FROM empire_core.events AS e WHERE e.project_id = p.id), '[]') AS events
        FROM empire_core.projects AS p WHERE p.id = $1
      `, [id]);
      await client.query('DELETE FROM empire_core.events WHERE project_id = $1', [id]);
      await client.query(`DELETE FROM empire_core.jobs WHERE audit_event_id IN (
        SELECT id FROM empire_core.audit_events WHERE project_id = $1)`, [id]);
      await client.query('DELETE FROM empire_core.audit_events WHERE project_id = $1', [id]);
      await client.query('DELETE FROM empire_core.projects WHERE id = $1', [id]);
      const receipt = await recordChange(client, change_id, id, 'remove', 'deleted', input, source, removed);
      return { status: 201, body: receipt };
    }

    // Stop the project first: one pause command, if its manifest accepts it, then wind down and archive.
    const steps = archivePath[current.state as Exclude<State, 'archived'>];
    const command = steps[0][1] === 'archived' ? undefined : await insertProjectCommand(client, id, {
      command_id: randomUUID(), type: 'pause', ttl_seconds: 300,
    });
    await supersedeProjectCommands(client, id, command?.command_id);
    let previous = current.state;
    for (const [action, state] of steps) {
      const transition = action === 'archive'
        ? { transition_id: randomUUID(), action, review: removalReview(change_id, command?.command_id), change_id }
        : { transition_id: randomUUID(), action, change_id };
      await recordProjectTransition(client, id, previous, state, transition as never,
        state === 'archived' ? null : command?.command_id ?? null, source);
      previous = state;
    }
    const receipt = await recordChange(client, change_id, id, 'remove', 'archived', input, source);
    return { status: 201, body: receipt };
  });
}

export function registerProjectChangeRoutes(app: FastifyInstance, pool: Pool) {
  app.post<{ Body: RegistrationInput }>('/v1/projects/registrations', {
    schema: { body: registrationSchema },
  }, async (request, reply) => {
    const result = await registerProject(pool, request.body, operatorSource);
    return reply.code(result.status).send(result.body);
  });
  app.get<{ Params: { id: string } }>('/v1/projects/:id/removal', {
    schema: { params: projectParams },
  }, async (request, reply) => {
    const result = await previewRemoval(pool, request.params.id);
    return result ?? reply.code(404).send({ error: 'project_not_found' });
  });
  app.post<{ Params: { id: string }; Body: RemovalInput }>('/v1/projects/:id/removals', {
    schema: { params: projectParams, body: removalSchema },
  }, async (request, reply) => {
    const result = await removeProject(pool, request.params.id, request.body, operatorSource);
    return reply.code(result.status).send(result.body);
  });
}
