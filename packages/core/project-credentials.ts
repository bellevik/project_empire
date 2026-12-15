import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };

declare module 'fastify' {
  interface FastifyContextConfig {
    projectAccess?: 'allowed' | 'required';
  }

  interface FastifyRequest {
    credentialProjectId: string | null;
  }
}

export const projectIdSchema = contract.components.schemas.ProjectRegistration.properties.id;
export const projectParams = { type: 'object', required: ['id'], properties: { id: projectIdSchema } };

function digest(token: Buffer) {
  return createHash('sha256').update(token).digest();
}

export function registerProjectCredentials(app: FastifyInstance, pool: Pool, operatorToken: string) {
  if (!/^[0-9a-f]{64}$/.test(operatorToken)) throw new Error('Invalid Core token configuration');
  const expectedToken = Buffer.from(operatorToken, 'hex');
  app.decorateRequest('credentialProjectId', null);

  app.addHook('onRequest', async (request, reply) => {
    const match = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.authorization ?? '');
    const access = request.routeOptions.config.projectAccess;
    if (match) {
      const suppliedToken = Buffer.from(match[1], 'hex');
      if (timingSafeEqual(suppliedToken, expectedToken)) {
        if (access === 'required') return reply.code(403).send({ error: 'project_credential_required' });
        return;
      }
      if (access) {
        const { rows: [credential] } = await pool.query<{ project_id: string }>(`
          SELECT project_id FROM empire_core.project_credentials
          WHERE token_digest = $1 AND expires_at > clock_timestamp()
        `, [digest(suppliedToken)]);
        if (credential) {
          request.credentialProjectId = credential.project_id;
          return;
        }
      }
    }
    return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'unauthorized' });
  });

  app.post<{ Params: { id: string } }>('/v1/projects/:id/credentials/rotate', {
    schema: { params: projectParams },
  }, async (request, reply) => {
    const token = randomBytes(32);
    const { rows: [credential] } = await pool.query<{ expires_at: Date }>(`
      WITH rotated AS (
        INSERT INTO empire_core.project_credentials (project_id, token_digest, expires_at)
        SELECT id, $2, clock_timestamp() + interval '24 hours'
        FROM empire_core.projects WHERE id = $1
        ON CONFLICT (project_id) DO UPDATE
        SET token_digest = excluded.token_digest, expires_at = excluded.expires_at
        RETURNING project_id, expires_at
      ), audited AS (
        INSERT INTO empire_core.audit_events (action, project_id, actor, provenance)
        SELECT 'project.credential.rotated', project_id, 'local-operator', 'core-credentials'
        FROM rotated
      )
      SELECT expires_at FROM rotated
    `, [request.params.id, digest(token)]);
    if (!credential) return reply.code(404).send({ error: 'project_not_found' });
    return reply.header('Cache-Control', 'no-store').send({
      token: token.toString('hex'), expires_at: credential.expires_at,
    });
  });
}
