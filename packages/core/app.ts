import { timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyError } from 'fastify';
import type { Pool } from 'pg';

type ProjectInput = { id: string; name: string };
type Project = ProjectInput & {
  created_at: Date;
  updated_at: Date;
  provenance: string;
  schema_version: number;
};

const projectId = {
  type: 'string',
  minLength: 1,
  maxLength: 63,
  pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
};
const projectFields = 'id, name, created_at, updated_at, provenance, schema_version';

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
          empire_core.jobs, empire_core.events LIMIT 0
      `);
      return { status: 'ok' };
    } catch (error) {
      request.log.warn({ code: (error as NodeJS.ErrnoException).code }, 'Core readiness check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.get('/v1/projects', async () => {
    const { rows } = await pool.query<Project>(
      `SELECT ${projectFields} FROM empire_core.projects ORDER BY id COLLATE "C"`,
    );
    return { projects: rows };
  });

  app.get<{ Params: { id: string } }>('/v1/projects/:id', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: projectId } },
    },
  }, async (request, reply) => {
    const { rows: [project] } = await pool.query<Project>(
      `SELECT ${projectFields} FROM empire_core.projects WHERE id = $1`,
      [request.params.id],
    );
    return project ?? reply.code(404).send({ error: 'project_not_found' });
  });

  app.post<{ Body: ProjectInput }>('/v1/projects/register', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name'],
        properties: {
          id: projectId,
          name: { type: 'string', maxLength: 120, pattern: '\\S', not: { pattern: '\\u0000' } },
        },
      },
    },
  }, async (request, reply) => {
    const { id, name } = request.body;
    const { rows: [project] } = await pool.query<Project>(`
      WITH registered AS (
        INSERT INTO empire_core.projects (id, name) VALUES ($1, $2)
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
    `, [id, name.trim()]);
    if (!project) return reply.code(409).send({ error: 'project_already_exists' });
    return reply.header('Location', `/v1/projects/${project.id}`).code(201).send(project);
  });

  return app;
}
