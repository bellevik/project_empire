import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { routingPolicyVersion } from '../intelligence-gateway/routing.ts';
import type { RouteRecord } from '../intelligence-gateway/routine.ts';
import { readPace } from '../scheduler/governor.ts';
import { readModels } from './intelligence-models.ts';

/** Stores one routing decision. Used as the gateway's recorder. */
export const routeRecorder = (pool: Pool) => async (record: RouteRecord) => {
  await pool.query(`
    INSERT INTO empire_core.gateway_routes (task_type, route, outcome, reason, policy_version, model_version, latency_ms)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [record.task_type, record.route, record.outcome, record.reason, record.policy_version, record.model_version,
    record.latency_ms]);
};

/**
 * The Intelligence dashboard: observed routes over the last 30 days, the versions in use, gateway latency,
 * coding-agent runs and tokens as their CLIs reported them over 7 days, and each agent's pace from the owner's
 * usage snapshots. Every figure says where it comes from; nothing is projected.
 */
export async function readIntelligence(pool: Pool, now = Date.now()) {
  const { rows: routes } = await pool.query(`
    SELECT task_type, coalesce(route, 'deferred') AS route, outcome, reason, count(*)::integer AS count,
      -- Rounded up, so a latency figure never understates.
      ceil(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::integer AS p50_ms,
      ceil(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms))::integer AS p95_ms,
      max(model_version) AS model_version, max(policy_version) AS policy_version, max(recorded_at) AS last_at
    FROM empire_core.gateway_routes WHERE recorded_at > statement_timestamp() - interval '30 days'
    GROUP BY task_type, route, outcome, reason ORDER BY task_type, count(*) DESC, reason
  `);
  const { rows: agents } = await pool.query(`
    SELECT agent, count(*)::integer AS runs, count(*) FILTER (WHERE outcome = 'succeeded')::integer AS succeeded,
      count(*) FILTER (WHERE outcome = 'usage_limit')::integer AS usage_limits,
      count(usage)::integer AS runs_with_usage,
      coalesce(sum((usage ->> 'input_tokens')::bigint), 0)::text AS input_tokens,
      coalesce(sum((usage ->> 'cached_input_tokens')::bigint), 0)::text AS cached_input_tokens,
      coalesce(sum((usage ->> 'output_tokens')::bigint), 0)::text AS output_tokens
    FROM empire_core.scheduler_runs WHERE agent IS NOT NULL AND started_at > statement_timestamp() - interval '7 days'
    GROUP BY agent ORDER BY agent
  `);
  const pace = [];
  for (const agent of ['codex', 'claude'] as const) {
    const current = await readPace(pool, agent, now);
    pace.push({ agent, normal_work: current.reason === null ? 'allowed' : 'waiting', reason: current.reason,
      windows: current.windows });
  }
  const { rows: [control] } = await pool.query('SELECT paused FROM empire_core.scheduler_control WHERE singleton');
  return {
    versions: { gateway_policy: 1, routing_policy: routingPolicyVersion, rules_model: '1' },
    routes: { period_days: 30, source: 'recorded by Core', entries: routes.map((row) => ({
      ...row, last_at: row.last_at.toISOString(),
      p50_ms: row.outcome === 'accepted' ? row.p50_ms : null, p95_ms: row.outcome === 'accepted' ? row.p95_ms : null,
    })) },
    agents: { period_days: 7, source: 'reported by the agent CLI', scheduler_paused: control.paused, runs: agents },
    pace: { source: 'owner usage snapshots', agents: pace },
    models: await readModels(pool),
    not_measured: ['agent usage avoided', 'local model memory and energy'],
  };
}

export function registerIntelligenceRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/v1/intelligence', async (_request, reply) =>
    reply.header('Cache-Control', 'no-store').send(await readIntelligence(pool)));
}
