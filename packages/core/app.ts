import Fastify from 'fastify';
import type { FastifyError } from 'fastify';
import type { Pool } from 'pg';
import type { Writable } from 'node:stream';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import { routeRoutine, setActiveModelResolver, setRouteRecorder } from '../intelligence-gateway/routine.ts';
import type { components } from '../project-sdk/schema.ts';
import { registerActionRoutes } from './actions.ts';
import { registerLedgerRoutes } from './ledger.ts';
import { registerLedgerReconciliation } from './ledger-reconciliation.ts';
import { registerLedgerReports } from './ledger-report.ts';
import { registerLifeRoutes } from './life.ts';
import { registerLedgerImportRoutes } from './ledger-imports.ts';
import { registerProjectChangeRoutes } from './project-changes.ts';
import { registerCommandRoutes } from './project-commands.ts';
import { projectParams, registerProjectCredentials } from './project-credentials.ts';
import { inTransaction, readEmergencyIncident } from './project-control.ts';
import { registerLifecycleRoutes } from './project-lifecycle.ts';
import { registerReportRoutes } from './reports.ts';
import { registerSentinelRoutes } from './sentinel.ts';
import { registerIntelligenceRoutes, routeRecorder } from './intelligence.ts';
import { activeModelResolver, registerModelRoutes } from './intelligence-models.ts';
import { registerPushPolicyRoutes } from './push-policy.ts';
import { registerTreasuryRoutes } from './treasury.ts';

type ProjectInput = components['schemas']['ProjectRegistration'];
type ProjectRow = Omit<ProjectInput, 'manifest'> & {
  manifest: ProjectInput['manifest'] | null;
  created_at: Date;
  updated_at: Date;
  provenance: string;
  schema_version: number;
};

const { ProjectRegistration, ProjectManifest } = contract.components.schemas;
const projectFields = 'id, name, manifest, created_at, updated_at, provenance, schema_version';

function projectResponse({ manifest, ...project }: ProjectRow) {
  return manifest === null ? project : { ...project, manifest };
}

export function buildApp(pool: Pool, token: string, logger: boolean | Writable = false, actionDestinations: string[] = []) {
  const app = Fastify({
    logger: logger && {
      stream: typeof logger === 'boolean' ? undefined : logger,
      serializers: {
        req: (request: { method: string; url: string }) => ({
          method: request.method, url: request.url.split('?')[0],
        }),
      },
    },
    bodyLimit: 16 * 1024,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  registerProjectCredentials(app, pool, token);
  app.setErrorHandler<FastifyError>(async (error, request, reply) => {
    const status = error.statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: error.validation ? 'invalid_input' : 'invalid_request' });
    }
    const gateway = await routeRoutine({ event: 'core_request_failed' });
    request.log.error({ code: error.code, gateway }, 'Core request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });
  pool.on('error', (error: NodeJS.ErrnoException) => {
    void routeRoutine({ event: 'idle_connection_failed' }).then((gateway) => {
      app.log.error({ code: error.code, gateway }, 'Idle database connection failed');
    });
  });
  app.addHook('onClose', () => pool.end());

  app.get('/v1/health', async (request, reply) => {
    try {
      await pool.query(`
        SELECT 1 FROM empire_core.projects, empire_core.audit_events,
          empire_core.jobs, empire_core.events, empire_core.project_reports,
          empire_core.project_credentials, empire_core.project_commands, empire_core.project_lifecycle_transitions, empire_core.ledger_entries,
          empire_core.ledger_reconciliations, empire_core.ledger_month_closes,
          empire_core.ledger_reporting_policies, empire_core.treasury_evidence, empire_core.treasury_withdrawals,
          empire_core.treasury_goals, empire_core.treasury_goal_revisions, empire_core.treasury_goal_notices,
          empire_core.actions, empire_core.action_decisions,
          empire_core.financial_ledger_entries, empire_core.life_achievement_events,
          empire_core.sentinel_incidents, empire_core.sentinel_control, empire_core.sentinel_targets,
          empire_core.push_registration, empire_core.push_deliveries, empire_core.push_policy,
          empire_core.push_notices, empire_core.push_digests, empire_core.gateway_routes,
          empire_core.gateway_models, empire_core.gateway_model_events, empire_core.gateway_outcomes,
          empire_core.agent_usage_snapshots, empire_core.project_changes, empire_core.ledger_imports LIMIT 0
      `);
      return { status: 'ok' };
    } catch (error) {
      const gateway = await routeRoutine({ event: 'core_readiness_failed' });
      request.log.warn({ code: (error as NodeJS.ErrnoException).code, gateway }, 'Core readiness check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.get('/v1/projects', async () => {
    const { rows } = await pool.query<ProjectRow>(
      `SELECT ${projectFields} FROM empire_core.projects ORDER BY id COLLATE "C"`,
    );
    return { projects: rows.map(projectResponse) };
  });

  app.get<{ Params: { id: string } }>('/v1/projects/:id', {
    config: { projectAccess: 'allowed' },
    schema: { params: projectParams },
  }, async (request, reply) => {
    if (request.credentialProjectId !== null && request.credentialProjectId !== request.params.id) {
      return reply.code(403).send({ error: 'project_scope_mismatch' });
    }
    const { rows: [project] } = await pool.query<ProjectRow>(
      `SELECT ${projectFields} FROM empire_core.projects WHERE id = $1`,
      [request.params.id],
    );
    return project ? projectResponse(project) : reply.code(404).send({ error: 'project_not_found' });
  });

  app.post<{ Body: ProjectInput }>('/v1/projects/register', {
    schema: {
      body: {
        ...ProjectRegistration,
        properties: { ...ProjectRegistration.properties, manifest: ProjectManifest },
      },
    },
  }, async (request, reply) => {
    const { id, name, manifest } = request.body;
    const project = await inTransaction(pool, async (client) => {
      if (await readEmergencyIncident(client)) return 'emergency_pause_active';
      const { rows: [registered] } = await client.query<ProjectRow>(`
        WITH registered AS (
          INSERT INTO empire_core.projects (id, name, manifest) VALUES ($1, $2, $3)
          ON CONFLICT (id) DO NOTHING
          RETURNING ${projectFields}
        ), audited AS (
          INSERT INTO empire_core.audit_events (action, project_id, actor)
          SELECT 'project.registered', id, 'local-operator' FROM registered
          RETURNING id
        ), queued AS (
          INSERT INTO empire_core.jobs (audit_event_id, kind)
          SELECT id, 'project.registered' FROM audited
          RETURNING id
        )
        SELECT registered.* FROM registered CROSS JOIN queued
      `, [id, name.trim(), manifest ?? null]);
      return registered;
    });
    if (project === 'emergency_pause_active') return reply.code(409).send({ error: project });
    if (!project) return reply.code(409).send({ error: 'project_already_exists' });
    return reply.header('Location', `/v1/projects/${project.id}`).code(201).send(projectResponse(project));
  });

  registerProjectChangeRoutes(app, pool);
  registerLedgerImportRoutes(app, pool);
  registerReportRoutes(app, pool);
  registerActionRoutes(app, pool, actionDestinations);
  registerCommandRoutes(app, pool);
  registerLifecycleRoutes(app, pool);
  registerSentinelRoutes(app, pool);
  registerPushPolicyRoutes(app, pool);
  registerIntelligenceRoutes(app, pool);
  // Routing decisions feed the Intelligence dashboard (IG06).
  setRouteRecorder(routeRecorder(pool));
  // Core's model registry decides which version the gateway may use; a rollback applies on the next call (IG07).
  registerModelRoutes(app, pool);
  setActiveModelResolver(activeModelResolver(pool));
  app.addHook('onClose', async () => {
    setRouteRecorder(undefined);
    setActiveModelResolver(undefined);
  });
  registerLedgerRoutes(app, pool);
  registerLedgerReconciliation(app, pool);
  registerLedgerReports(app, pool);
  registerTreasuryRoutes(app, pool);
  registerLifeRoutes(app, pool);
  return app;
}
