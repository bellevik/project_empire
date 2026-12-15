import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';

type Heartbeat = components['schemas']['Heartbeat'];
type Event = components['schemas']['Event'];
type Report = Heartbeat | Event;
type ReportKind = 'heartbeat' | 'event';

async function storeReport(pool: Pool, kind: ReportKind, reportId: string, report: Report, actor: string) {
  const { rowCount } = await pool.query(`
    WITH stored AS (
      INSERT INTO empire_core.project_reports
        (project_id, kind, report_id, occurred_at, schema_version, document)
      SELECT id, $2, $3, $4, $5, $6 FROM empire_core.projects WHERE id = $1
      ON CONFLICT (project_id, kind, report_id) DO NOTHING
      RETURNING project_id, kind, report_id
    )
    INSERT INTO empire_core.audit_events (action, project_id, actor, report_id, provenance)
    SELECT 'project.' || kind || '.received', project_id, $7, report_id, 'core-reporting'
    FROM stored
  `, [report.project_id, kind, reportId, report.occurred_at, report.schema_version, report, actor]);
  if (rowCount === 1) return 'accepted';

  // A concurrent insert can win ON CONFLICT. Read it in a new statement after its commit.
  const { rows: [existing] } = await pool.query<{ identical: boolean }>(`
    SELECT document = $4::jsonb AS identical
    FROM empire_core.project_reports
    WHERE project_id = $1 AND kind = $2 AND report_id = $3
  `, [report.project_id, kind, reportId, report]);
  if (!existing) return 'project_not_found';
  return existing.identical ? 'duplicate' : 'report_id_conflict';
}

export function registerReportRoutes(app: FastifyInstance, pool: Pool) {
  const { schemas } = contract.components;
  for (const [url, kind, body] of [
    ['/v1/heartbeats', 'heartbeat', schemas.Heartbeat],
    ['/v1/events', 'event', schemas.Event],
  ] as const) {
    app.post<{ Body: Report }>(url, {
      config: { projectAccess: 'allowed' }, schema: { body },
    }, async (request, reply) => {
      const report = request.body;
      const projectId = request.credentialProjectId;
      if (projectId !== null && projectId !== report.project_id) {
        return reply.code(403).send({ error: 'project_scope_mismatch' });
      }
      const reportId = 'heartbeat_id' in report ? report.heartbeat_id : report.event_id;
      const result = await storeReport(pool, kind, reportId, report, projectId ? `project:${projectId}` : 'local-operator');
      if (result === 'project_not_found') return reply.code(404).send({ error: result });
      if (result === 'report_id_conflict') return reply.code(409).send({ error: result });
      return reply.code(result === 'accepted' ? 201 : 200).send({ report_id: reportId, status: result });
    });
  }
}
