import { timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyError } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { registerReportRoutes } from './reports.ts';

type ProjectInput = components['schemas']['ProjectRegistration'];
type ProjectRow = Omit<ProjectInput, 'manifest'> & {
  manifest: ProjectInput['manifest'] | null;
  created_at: Date;
  updated_at: Date;
  provenance: string;
  schema_version: number;
};

const { ProjectRegistration, ProjectManifest } = contract.components.schemas;
const projectId = ProjectRegistration.properties.id;
const projectFields = 'id, name, manifest, created_at, updated_at, provenance, schema_version';

function projectResponse({ manifest, ...project }: ProjectRow) {
  return manifest === null ? project : { ...project, manifest };
}

export function buildApp(pool: Pool, token: string, logger = false) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid Core token configuration');
  const expectedToken = Buffer.from(token, 'hex');
  const app = Fastify({
    logger: logger && {
      serializers: {
        req: (request: { method: string; url: string }) => ({
          method: request.method, url: request.url.split('?')[0],
        }),
      },
    },
    bodyLimit: 16 * 1024,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  app.addHook('onRequest', async (request, reply) => {
    const match = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.authorization ?? '');
    if (!match || !timingSafeEqual(Buffer.from(match[1], 'hex'), expectedToken)) {
      return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'unauthorized' });
    }
  });
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const status = error.statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: error.validation ? 'invalid_input' : 'invalid_request' });
    }
    request.log.error({ code: error.code }, 'Core request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });
  pool.on('error', (error: NodeJS.ErrnoException) => {
    app.log.error({ code: error.code }, 'Idle database connection failed');
  });
  app.addHook('onClose', () => pool.end());

  app.get('/v1/health', async (request, reply) => {
    try {
      await pool.query(`
        SELECT 1 FROM empire_core.projects, empire_core.audit_events,
          empire_core.jobs, empire_core.events, empire_core.project_reports LIMIT 0
      `);
      return { status: 'ok' };
    } catch (error) {
      request.log.warn({ code: (error as NodeJS.ErrnoException).code }, 'Core readiness check failed');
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
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: projectId } },
    },
  }, async (request, reply) => {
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
    const { rows: [project] } = await pool.query<ProjectRow>(`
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
    if (!project) return reply.code(409).send({ error: 'project_already_exists' });
    return reply.header('Location', `/v1/projects/${project.id}`).code(201).send(projectResponse(project));
  });

  registerReportRoutes(app, pool);
  return app;
}
