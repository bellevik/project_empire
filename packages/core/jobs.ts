import type { Pool } from 'pg';

type Claim = { id: string; lease_token: string };
type RetryStatus = 'queued' | 'dead';

async function retryJobs(pool: Pool, failed?: Claim): Promise<RetryStatus | undefined> {
  const { rows: [job] } = await pool.query<{ status: RetryStatus }>(`
    WITH eligible AS (
      SELECT id FROM empire_core.jobs
      WHERE status = 'running' AND (
        ($1::uuid IS NULL AND lease_expires_at <= statement_timestamp()) OR
        (id = $1 AND lease_token = $2 AND lease_expires_at > clock_timestamp())
      )
      ORDER BY lease_expires_at, id LIMIT 50 FOR UPDATE SKIP LOCKED
    )
    UPDATE empire_core.jobs AS job
    SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'dead' END,
        available_at = CASE WHEN attempts < max_attempts
          THEN statement_timestamp() + interval '1 second' * power(2, attempts - 1)
          ELSE statement_timestamp()
        END,
        last_error = CASE WHEN $1 IS NULL THEN 'lease_expired' ELSE 'handler_failed' END,
        lease_token = NULL, lease_expires_at = NULL, updated_at = statement_timestamp()
    FROM eligible WHERE job.id = eligible.id
    RETURNING job.status
  `, [failed?.id ?? null, failed?.lease_token ?? null]);
  return job?.status;
}

export async function claimNextJob(pool: Pool): Promise<Claim | undefined> {
  await retryJobs(pool);
  const { rows: [job] } = await pool.query<Claim>(`
    WITH candidate AS (
      SELECT id FROM empire_core.jobs WHERE status = 'queued' AND available_at <= statement_timestamp()
      ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE empire_core.jobs AS job
    SET status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(),
        lease_expires_at = clock_timestamp() + interval '30 seconds', updated_at = clock_timestamp()
    FROM candidate WHERE job.id = candidate.id
    RETURNING job.id, job.lease_token
  `);
  return job;
}

export async function publishJob(pool: Pool, claim: Claim): Promise<boolean> {
  const result = await pool.query(`
    WITH completed AS (
      UPDATE empire_core.jobs
      SET status = 'succeeded', lease_token = NULL, lease_expires_at = NULL,
          last_error = NULL, updated_at = clock_timestamp()
      WHERE id = $1 AND status = 'running' AND lease_token = $2 AND lease_expires_at > clock_timestamp()
      RETURNING id, audit_event_id, kind
    ), published AS (
      INSERT INTO empire_core.events (id, project_id, type, occurred_at)
      SELECT job.id, audit.project_id, job.kind, audit.created_at
      FROM completed AS job JOIN empire_core.audit_events AS audit ON audit.id = job.audit_event_id
      ON CONFLICT (id) DO NOTHING
    )
    SELECT id FROM completed
  `, [claim.id, claim.lease_token]);
  return result.rowCount === 1;
}

export async function processNextJob(pool: Pool) {
  const claim = await claimNextJob(pool);
  if (!claim) return undefined;
  try {
    const published = await publishJob(pool, claim);
    return { id: claim.id, status: published ? 'succeeded' : 'lease_lost' };
  } catch {
    const status = await retryJobs(pool, claim);
    return { id: claim.id, status: status ?? 'lease_lost' };
  }
}
