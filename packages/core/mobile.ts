import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import {
  actionDestinations, decisionSchema, findAction, invalidDecisionDetails, listActions, params, recordDecision,
} from './actions.ts';
import type { ActionDecisionInput } from './actions.ts';
import { readIntelligence } from './intelligence.ts';
import { readMobileLedger } from './ledger-report.ts';
import { readProgression } from './life.ts';
import { deviceTokenFormat, forgetDevice, pushAction, registerDevice } from './push.ts';
import type { PushSender } from './push.ts';
import { listProjects, phoneSource, previewRemoval, registerProject, registrationSchema, removalSchema, removeProject,
} from './project-changes.ts';
import type { RegistrationInput, RemovalInput } from './project-changes.ts';
import { projectParams } from './project-credentials.ts';
import { emptyProposals, proposalDecisionSchema } from './proposals.ts';
import type { Proposals } from './proposals.ts';
import { researchReviewSchema } from './research-review.ts';
import type { ResearchReview } from './research-review.ts';
import { readMobileTreasury } from './treasury.ts';

const pairingLifetime = 5 * 60_000;
const sessionLifetime = 15 * 60_000;
const challengeLifetime = 60_000;
const credentialFormat = /^[A-Za-z0-9_-]{43}$/;
// An uncompressed P-256 point (65 bytes) and a DER ECDSA signature (at most 72 bytes), unpadded base64url.
const deviceKeyFormat = /^[A-Za-z0-9_-]{87}$/;
const signatureFormat = /^[A-Za-z0-9_-]{8,96}$/;
const openStatuses = new Set(['pending', 'deferred', 'research_requested', 'approved', 'approval_expired']);
const digest = (token: string) => createHash('sha256').update(token).digest();

type Session = { digest: Buffer; expiresAt: number; deviceKey?: KeyObject };
type Challenge = { session: Session; actionId: string; decisionId: string; value: string; expiresAt: number };
type Renewal = { value: string; deviceKey: string; expiresAt: number };
type ChangeChallenge = { session: Session; changeId: string; value: string; expiresAt: number };
type MobileDecision = ActionDecisionInput & { signature?: string };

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

/** The exact bytes the device signs for one approval. Core never accepts a signature over anything else. */
export function approvalMessage(challenge: string, actionId: string, decisionId: string) {
  return Buffer.from(`empire-mobile-approval-v1\n${challenge}\n${actionId}\n${decisionId}\napprove`, 'utf8');
}

/**
 * The exact bytes the device signs, with Touch ID, for one project change (P05-06). The operation names everything
 * the owner confirmed, so a signature for one project, name, link or outcome is useless for any other.
 */
export function projectChangeMessage(challenge: string, changeId: string, operation: unknown[]) {
  return Buffer.from(`empire-mobile-project-v1\n${challenge}\n${changeId}\n${JSON.stringify(operation)}`, 'utf8');
}

export const registrationOperation = ({ id, name, kind, link }: Omit<RegistrationInput, 'change_id'>) =>
  ['register', id, name, kind, link ?? null];
export const removalOperation = (id: string, outcome: RemovalInput['expected_outcome']) => ['remove', id, outcome];

/** The exact bytes the device signs, with Touch ID, to renew its session (P05-05). */
export function renewalMessage(challenge: string) {
  return Buffer.from(`empire-mobile-session-v1\n${challenge}\nrenew`, 'utf8');
}

async function enrolledKey(pool: Pool) {
  const { rows: [row] } = await pool.query<{ device_key: string }>(
    'SELECT device_key FROM empire_core.mobile_enrollment WHERE singleton');
  return row?.device_key;
}

async function enroll(pool: Pool, deviceKey: string | undefined) {
  if (deviceKey === undefined) {
    await pool.query('DELETE FROM empire_core.mobile_enrollment');
    return;
  }
  await pool.query(`
    INSERT INTO empire_core.mobile_enrollment (singleton, device_key) VALUES (true, $1)
    ON CONFLICT (singleton) DO UPDATE SET device_key = EXCLUDED.device_key, enrolled_at = clock_timestamp()
  `, [deviceKey]);
}

/** Revoking phone access forgets its key and its notification registration. */
async function forgetPhone(pool: Pool) {
  await pool.query('DELETE FROM empire_core.mobile_enrollment');
  await forgetDevice(pool);
}

function deviceKeyFrom(encoded: string) {
  const point = Buffer.from(encoded, 'base64url');
  if (point.length !== 65 || point[0] !== 0x04) return undefined;
  try {
    return createPublicKey({
      format: 'jwk',
      key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
    });
  } catch {
    return undefined;
  }
}

export type MobileOptions = {
  now?: () => number;
  logging?: boolean;
  destinations?: string[];
  progression?: (pool: Pool) => Promise<unknown>;
  ledger?: (pool: Pool) => Promise<unknown>;
  treasury?: (pool: Pool) => Promise<unknown>;
  intelligence?: (pool: Pool) => Promise<unknown>;
  /** The APNs sender, when Core was started with push enabled. */
  push?: PushSender;
  /** The research store's blind review queue (IG08). Without one the phone sees no research to review. */
  research?: ResearchReview;
  /** Ranked invention proposals (P12-02). Without them the phone sees no proposals. */
  proposals?: Proposals;
};

export function buildMobileApp(operator: FastifyInstance, pool: Pool, {
  now = Date.now, logging = false, destinations = [], progression = readProgression, push,
  ledger = readMobileLedger, treasury = readMobileTreasury, intelligence = readIntelligence, research, proposals,
}: MobileOptions = {}) {
  const allowed = actionDestinations(destinations);
  const app = Fastify({
    bodyLimit: 4096,
    logger: logging && {
      serializers: { req: (request: FastifyRequest) => ({ method: request.method, url: request.url.split('?')[0] }) },
    },
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  let pairing: ReturnType<typeof issue>['state'] | undefined;
  let session: Session | undefined;
  let challenge: Challenge | undefined;
  let renewal: Renewal | undefined;
  let changeChallenge: ChangeChallenge | undefined;
  function authorizedSession(request: FastifyRequest) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    if (session && session.expiresAt > now() && bearer && timingSafeEqual(session.digest, digest(bearer))) {
      return session;
    }
  }
  const current = (lease: Session) => lease === session && lease.expiresAt > now();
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
    pairing = session = challenge = renewal = changeChallenge = undefined;
    // Revoking phone access also stops notifications to it and ends Touch ID renewal.
    await forgetPhone(pool);
    return reply.header('Cache-Control', 'no-store').code(204).send();
  });
  operator.post<{ Body: { action_id: string } }>('/v1/push/test', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['action_id'],
      properties: { action_id: params.properties.actionId },
    } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!push) return reply.code(503).send({ error: 'push_unavailable' });
    const result = await pushAction(pool, push, request.body.action_id);
    if (result === 'action_not_found') return reply.code(404).send({ error: result });
    if (typeof result === 'string') return reply.code(409).send({ error: result });
    request.log.info({ outcome: result.outcome, apns_status: result.apns_status, apns_reason: result.apns_reason },
      'Test push requested');
    return reply.code(201).send(result);
  });

  app.post<{ Body: { code: string; device_key?: string } }>('/v1/mobile/session', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['code'],
      properties: {
        code: { type: 'string', pattern: credentialFormat.source },
        device_key: { type: 'string', pattern: deviceKeyFormat.source },
      },
    } },
  }, async (request, reply) => {
    const deviceKey = request.body.device_key === undefined ? undefined : deviceKeyFrom(request.body.device_key);
    if (request.body.device_key !== undefined && !deviceKey) return reply.code(400).send({ error: 'invalid_device_key' });
    if (!pairing || pairing.expiresAt <= now() || !timingSafeEqual(pairing.digest, digest(request.body.code))) {
      return unauthorized(reply);
    }
    pairing = challenge = renewal = changeChallenge = undefined;
    // A pairing without a device key is read-only and cannot renew.
    await enroll(pool, deviceKey && request.body.device_key);
    const issued = issue(now(), sessionLifetime);
    session = { ...issued.state, deviceKey };
    return reply.code(201).send({ ...issued.response, approvals: deviceKey !== undefined });
  });
  // Renewal: the enrolled phone signs a fresh challenge with Touch ID and gets a new session (P05-05).
  app.post('/v1/mobile/session/challenge', {
    schema: { body: { type: 'object', additionalProperties: false, properties: {} } },
  }, async (_request, reply) => {
    const deviceKey = await enrolledKey(pool);
    if (!deviceKey) return unauthorized(reply);
    const value = randomBytes(32).toString('base64url');
    const expiresAt = now() + challengeLifetime;
    renewal = { value, deviceKey, expiresAt };
    return reply.code(201).send({ challenge: value, expires_at: new Date(expiresAt).toISOString() });
  });
  app.post<{ Body: { challenge: string; signature: string } }>('/v1/mobile/session/renew', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['challenge', 'signature'],
      properties: {
        challenge: { type: 'string', pattern: credentialFormat.source },
        signature: { type: 'string', pattern: signatureFormat.source },
      },
    } },
  }, async (request, reply) => {
    // Consume the challenge before verifying, so every challenge admits at most one attempt.
    const pending = renewal;
    renewal = undefined;
    const enrolled = await enrolledKey(pool);
    const key = enrolled === undefined ? undefined : deviceKeyFrom(enrolled);
    const valid = pending !== undefined && key !== undefined && pending.deviceKey === enrolled &&
      pending.expiresAt > now() &&
      timingSafeEqual(digest(pending.value), digest(request.body.challenge)) &&
      verify('sha256', renewalMessage(pending.value), { key, dsaEncoding: 'der' },
        Buffer.from(request.body.signature, 'base64url'));
    if (!valid) {
      request.log.warn('Mobile session renewal rejected');
      return unauthorized(reply);
    }
    challenge = changeChallenge = undefined;
    const issued = issue(now(), sessionLifetime);
    session = { ...issued.state, deviceKey: key };
    request.log.info('Mobile session renewed with Touch ID');
    return reply.code(201).send({ ...issued.response, approvals: true });
  });
  app.delete('/v1/mobile/session', async (request, reply) => {
    if (!authorizedSession(request)) return unauthorized(reply);
    session = challenge = renewal = changeChallenge = undefined;
    await forgetPhone(pool);
    return reply.code(204).send();
  });
  // The registration outlives the fifteen-minute session so notifications can arrive later.
  app.put<{ Body: { device_token: string } }>('/v1/mobile/push-registration', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['device_token'],
      properties: { device_token: { type: 'string', pattern: deviceTokenFormat.source } },
    } },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    await registerDevice(pool, request.body.device_token);
    // A revocation during the write wins.
    if (!current(lease)) {
      await forgetDevice(pool);
      return unauthorized(reply);
    }
    return reply.code(204).send();
  });
  app.get('/v1/mobile/dashboard', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const { rows } = await pool.query<{ id: string; name: string; status: string }>(`
      SELECT id, name, lifecycle_state AS status FROM empire_core.projects ORDER BY id COLLATE "C"
    `);
    if (!current(lease)) return unauthorized(reply);
    request.log.info({ tailnet: typeof request.headers['tailscale-user-login'] === 'string' }, 'Mobile dashboard read');
    return { captured_at: new Date(now()).toISOString(), core_status: 'reachable', projects: rows };
  });

  // Read-only Empire Life progression. Core evaluates it exactly as for the operator route.
  app.get('/v1/mobile/life', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const life = await progression(pool);
    if (!current(lease)) return unauthorized(reply);
    return { captured_at: new Date(now()).toISOString(), progression: life };
  });

  // Read-only break-even and Treasury views, approved for the phone on 16 December 2026 (P04-03), and the
  // aggregate Intelligence dashboard (IG06): counts, versions, latency and usage figures, no request content.
  for (const [route, field, load] of [['ledger', 'ledger', ledger], ['treasury', 'treasury', treasury],
    ['intelligence', 'intelligence', intelligence]] as const) {
    app.get(`/v1/mobile/${route}`, { exposeHeadRoute: false }, async (request, reply) => {
      const lease = authorizedSession(request);
      if (!lease) return unauthorized(reply);
      const view = await load(pool);
      if (!current(lease)) return unauthorized(reply);
      return { captured_at: new Date(now()).toISOString(), [field]: view };
    });
  }

  // Research filter review, approved by the owner on 19 December 2026 (IG08). The phone sees unreviewed items
  // without the filter's decision and answers relevant or not; each answer becomes a verified gateway outcome.
  app.get('/v1/mobile/research', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const queue = research ? await research.queue() : { available: false, pending: 0, reviewed: 0, items: [] };
    if (!current(lease)) return unauthorized(reply);
    return { captured_at: new Date(now()).toISOString(), research: queue };
  });
  app.post<{ Body: { run_id: string; item_id: string; relevant: boolean } }>('/v1/mobile/research/reviews', {
    schema: { body: researchReviewSchema },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const result = research ? await research.review(request.body) : 'not_found';
    request.log.info({ result }, 'Mobile research review');
    if (result === 'not_found') return reply.code(404).send({ error: 'research_item_not_found' });
    if (result === 'conflict') return reply.code(409).send({ error: 'research_review_conflict' });
    // The review stands even if the session expired meanwhile; the phone learns that on its next request.
    return reply.code(201).send({ recorded: true });
  });

  // Invention proposals, asked for by the owner on 31 December 2026 (P12-02). The phone compares the best concepts
  // that passed the skeptic and the gates, and records pursue or decline. A decision starts no work by itself.
  app.get('/v1/mobile/proposals', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const list = proposals ? await proposals.list() : emptyProposals;
    if (!current(lease)) return unauthorized(reply);
    return { captured_at: new Date(now()).toISOString(), proposals: list };
  });
  app.post<{ Body: { concept_id: string; decision: 'pursue' | 'decline' } }>('/v1/mobile/proposals/decisions', {
    schema: { body: proposalDecisionSchema },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const result = proposals ? await proposals.decide(request.body) : 'not_found';
    request.log.info({ result }, 'Mobile proposal decision');
    if (result === 'not_found') return reply.code(404).send({ error: 'proposal_not_found' });
    if (result === 'conflict') return reply.code(409).send({ error: 'proposal_decision_conflict' });
    return reply.code(201).send({ recorded: true });
  });

  // Project management, asked for by the owner on 2 January 2027 (P05-06). Registering and removing need a Touch ID
  // signature over the exact change; Core then applies it through the same functions as the Mac routes.
  function signedChange(lease: Session, changeId: string, operation: unknown[], signature: string) {
    // Consume the challenge before verifying, so every challenge admits at most one attempt.
    const pending = changeChallenge;
    changeChallenge = undefined;
    return lease.deviceKey !== undefined && pending !== undefined && pending.session === lease &&
      pending.expiresAt > now() && pending.changeId === changeId &&
      verify('sha256', projectChangeMessage(pending.value, changeId, operation),
        { key: lease.deviceKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64url'));
  }
  const signed = { signature: { type: 'string', pattern: signatureFormat.source } };

  app.get('/v1/mobile/projects', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const projects = await listProjects(pool);
    if (!current(lease)) return unauthorized(reply);
    return { captured_at: new Date(now()).toISOString(), changes: lease.deviceKey !== undefined, projects };
  });
  app.get<{ Params: { id: string } }>('/v1/mobile/projects/:id/removal', {
    exposeHeadRoute: false, schema: { params: projectParams },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const removal = await previewRemoval(pool, request.params.id);
    if (!current(lease)) return unauthorized(reply);
    return removal ?? reply.code(404).send({ error: 'project_not_found' });
  });
  app.post<{ Body: { change_id: string } }>('/v1/mobile/projects/change-challenge', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['change_id'],
      properties: { change_id: removalSchema.properties.change_id },
    } },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    if (!lease.deviceKey) return reply.code(403).send({ error: 'approval_key_missing' });
    const value = randomBytes(32).toString('base64url');
    const expiresAt = now() + challengeLifetime;
    changeChallenge = { session: lease, changeId: request.body.change_id, value, expiresAt };
    return reply.code(201).send({ challenge: value, expires_at: new Date(expiresAt).toISOString() });
  });
  app.post<{ Body: RegistrationInput & { signature: string } }>('/v1/mobile/projects/registrations', {
    schema: { body: {
      ...registrationSchema, required: [...registrationSchema.required, 'signature'],
      properties: { ...registrationSchema.properties, ...signed },
    } },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const { signature, ...input } = request.body;
    const { change_id, ...operation } = input;
    if (!signedChange(lease, change_id, registrationOperation(operation), signature)) {
      request.log.warn('Mobile project registration signature rejected');
      return reply.code(403).send({ error: 'approval_signature_invalid' });
    }
    if (!current(lease)) return unauthorized(reply);
    const result = await registerProject(pool, input, phoneSource);
    request.log.info({ status: result.status }, 'Mobile project registration');
    return reply.code(result.status).send(result.body);
  });
  app.post<{ Params: { id: string }; Body: RemovalInput & { signature: string } }>('/v1/mobile/projects/:id/removals', {
    schema: { params: projectParams, body: {
      ...removalSchema, required: [...removalSchema.required, 'signature'],
      properties: { ...removalSchema.properties, ...signed },
    } },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const { signature, ...input } = request.body;
    const { id } = request.params;
    if (!signedChange(lease, input.change_id, removalOperation(id, input.expected_outcome), signature)) {
      request.log.warn('Mobile project removal signature rejected');
      return reply.code(403).send({ error: 'approval_signature_invalid' });
    }
    if (!current(lease)) return unauthorized(reply);
    const result = await removeProject(pool, id, input, phoneSource);
    request.log.info({ status: result.status }, 'Mobile project removal');
    return reply.code(result.status).send(result.body);
  });

  app.get('/v1/mobile/actions', { exposeHeadRoute: false }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const actions = await listActions(pool, allowed, request.log);
    if (!current(lease)) return unauthorized(reply);
    return {
      captured_at: new Date(now()).toISOString(),
      approvals: lease.deviceKey !== undefined,
      actions: actions.filter(({ status }) => openStatuses.has(status)).slice(0, 50).map((action) => ({
        action_id: action.action_id, source: action.source, project_id: action.project_id, title: action.title, reason: action.reason,
        instructions: action.instructions, evidence_references: action.evidence_references,
        estimated_minutes: action.estimated_minutes, risk: action.risk, amount: action.amount ?? null,
        deadline_at: action.deadline_at, approval: action.approval ?? null, status: action.status,
        external_host: action.external_host, external_url: action.external_url ?? null,
      })),
    };
  });

  app.post<{ Params: { actionId: string }; Body: { decision_id: string } }>(
    '/v1/mobile/actions/:actionId/approval-challenge', {
      schema: { params, body: {
        type: 'object', additionalProperties: false, required: ['decision_id'],
        properties: { decision_id: decisionSchema.properties.decision_id },
      } },
    }, async (request, reply) => {
      const lease = authorizedSession(request);
      if (!lease) return unauthorized(reply);
      if (!lease.deviceKey) return reply.code(403).send({ error: 'approval_key_missing' });
      const row = await findAction(pool, request.params.actionId);
      if (!current(lease)) return unauthorized(reply);
      if (!row) return reply.code(404).send({ error: 'action_not_found' });
      const value = randomBytes(32).toString('base64url');
      const expiresAt = now() + challengeLifetime;
      challenge = { session: lease, actionId: row.id, decisionId: request.body.decision_id, value, expiresAt };
      return reply.code(201).send({ challenge: value, expires_at: new Date(expiresAt).toISOString() });
    });

  app.post<{ Params: { actionId: string }; Body: MobileDecision }>('/v1/mobile/actions/:actionId/decisions', {
    schema: { params, body: {
      ...decisionSchema,
      properties: { ...decisionSchema.properties, signature: { type: 'string', pattern: signatureFormat.source } },
    } },
  }, async (request, reply) => {
    const lease = authorizedSession(request);
    if (!lease) return unauthorized(reply);
    const { signature, ...input } = request.body;
    const { actionId } = request.params;
    if (invalidDecisionDetails(input) || (input.decision !== 'approve' && signature !== undefined)) {
      return reply.code(400).send({ error: 'action_invalid_decision_details' });
    }
    let provenance = 'core-mobile';
    if (input.decision === 'approve') {
      // Consume the challenge before verifying, so every challenge admits at most one attempt.
      const pending = challenge;
      challenge = undefined;
      const valid = signature !== undefined && lease.deviceKey !== undefined && pending !== undefined &&
        pending.session === lease && pending.expiresAt > now() && pending.actionId === actionId &&
        pending.decisionId === input.decision_id &&
        verify('sha256', approvalMessage(pending.value, actionId, input.decision_id),
          { key: lease.deviceKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64url'));
      if (!valid) {
        request.log.warn({ action: actionId }, 'Mobile approval signature rejected');
        return reply.code(403).send({ error: 'approval_signature_invalid' });
      }
      provenance = 'core-mobile-touch-id';
    }
    if (!current(lease)) return unauthorized(reply);
    const result = await recordDecision(pool, actionId, input, provenance);
    request.log.info({ action: actionId, decision: input.decision, status: result.status }, 'Mobile action decision');
    return reply.code(result.status).send(result.body);
  });
  return app;
}
