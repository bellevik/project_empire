import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';

const pairingLifetime = 5 * 60_000;
const sessionLifetime = 15 * 60_000;
const credentialFormat = /^[A-Za-z0-9_-]{43}$/;
const digest = (token: string) => createHash('sha256').update(token).digest();

function issue(now: number, lifetime: number) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = now + lifetime;
  return {
    state: { digest: digest(token), expiresAt },
    response: { token, expires_at: new Date(expiresAt).toISOString() },
  };
}

function unauthorized(reply: FastifyReply) {
  return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'unauthorized' });
}

export function buildMobileApp(operator: FastifyInstance, pool: Pool, now = Date.now, logging = false) {
  const app = Fastify({
    bodyLimit: 1024,
    logger: logging && {
      serializers: { req: (request: FastifyRequest) => ({ method: request.method, url: request.url.split('?')[0] }) },
    },
  });
  let pairing: ReturnType<typeof issue>['state'] | undefined;
  let session: typeof pairing;
  function authorizedSession(request: FastifyRequest) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    if (session && session.expiresAt > now() && bearer && timingSafeEqual(session.digest, digest(bearer))) {
      return session;
    }
  }
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.setErrorHandler(async (error, request, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: 'invalid_request' });
    request.log.error({ code: (error as NodeJS.ErrnoException).code }, 'Mobile Core request failed');
    return reply.code(503).send({ error: 'unavailable' });
  });

  operator.post('/v1/mobile/pairing', async (_request, reply) => {
    const issued = issue(now(), pairingLifetime);
    pairing = issued.state;
    return reply.header('Cache-Control', 'no-store').code(201).send(issued.response);
  });
  operator.delete('/v1/mobile/pairing', async (_request, reply) => {
    pairing = session = undefined;
    return reply.header('Cache-Control', 'no-store').code(204).send();
  });

  app.post<{ Body: { code: string } }>('/v1/mobile/session', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['code'],
      properties: { code: { type: 'string', pattern: credentialFormat.source } },
    } },
  }, async (request, reply) => {
    if (!pairing || pairing.expiresAt <= now() || !timingSafeEqual(pairing.digest, digest(request.body.code))) {
      return unauthorized(reply);
    }
    pairing = undefined;
    const issued = issue(now(), sessionLifetime);
    session = issued.state;
    return reply.code(201).send(issued.response);
  });
  app.delete('/v1/mobile/session', async (request, reply) => {
    if (!authorizedSession(request)) return unauthorized(reply);
    session = undefined;
    return reply.code(204).send();
  });
  app.get('/v1/mobile/dashboard', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const { rows } = await pool.query<{ id: string; name: string; status: string }>(`
      SELECT id, name, lifecycle_state AS status FROM empire_core.projects ORDER BY id COLLATE "C"
    `);
    if (lease !== session || lease.expiresAt <= now()) return unauthorized(reply);
    request.log.info({ tailnet: typeof request.headers['tailscale-user-login'] === 'string' }, 'Mobile dashboard read');
    return { captured_at: new Date(now()).toISOString(), core_status: 'reachable', projects: rows };
  });
  return app;
}
