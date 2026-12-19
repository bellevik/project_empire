import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { reviewedTasks } from '../intelligence-gateway/review.ts';
import { recordDrift } from './intelligence-models.ts';

// Automatic drift review from verified outcomes (IG07). Windows and cadence are fixed here, like the thresholds in
// review policy 1: the recent window is compared with the active version's earlier outcomes.
export const outcomeReview = { recentDays: 28, baselineDays: 180, cadenceDays: 7 } as const;
const maxOutcomes = 10_000;
const researchCli = fileURLToPath(new URL('../research/cli.py', import.meta.url));

type Outcome = { key: string; task_type: string; model_version: string; decision: string | null; verified: string };
export type OutcomeExport = { source: 'research_filter_review'; outcomes: Outcome[] };
/** Reads one source's verified outcomes, or null while the source does not exist yet. */
export type OutcomeSource = () => Promise<unknown>;

/**
 * The research store's owner reviews of triaged items. The research package owns its SQLite schema, so Core asks
 * its CLI for an export that carries hashes and labels only. A missing store is no source yet, not an error.
 */
export const researchOutcomes = (path: string): OutcomeSource => async () => {
  if (!existsSync(path)) return null;
  const stdout = await new Promise<string>((resolve, reject) => {
    // Not -I: the CLI imports its sibling modules from the script directory. -E and -s still ignore the
    // environment and user site-packages.
    execFile('python3', ['-E', '-s', '-B', researchCli, '--db', path, 'outcomes'], {
      env: { PATH: process.env.PATH }, timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    }, (error, output) => error ? reject(error) : resolve(output));
  });
  return JSON.parse(stdout);
};

const version = /^[A-Za-z0-9._-]{1,32}$/;

/** Checks a source export completely; one bad entry rejects the whole export. */
export function outcomeExportFrom(value: unknown): OutcomeExport {
  const fail = (): never => { throw new Error('invalid_outcome_export'); };
  const data = value && typeof value === 'object' ? value as Record<string, unknown> : fail();
  if (data.source !== 'research_filter_review' || !Array.isArray(data.outcomes) || data.outcomes.length > maxOutcomes) {
    fail();
  }
  const outcomes = (data.outcomes as unknown[]).map((item) => {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : fail();
    const task = reviewedTasks.get(row.task_type as string);
    if (!task || row.task_type !== 'research.relevance' || typeof row.key !== 'string' ||
        !/^[0-9a-f]{64}$/.test(row.key) || typeof row.model_version !== 'string' || !version.test(row.model_version) ||
        !task.labels.includes(row.verified as string) ||
        (row.decision !== null && !task.labels.includes(row.decision as string))) {
      fail();
    }
    return { key: row.key, task_type: row.task_type, model_version: row.model_version,
      decision: row.decision, verified: row.verified } as Outcome;
  });
  return { source: 'research_filter_review', outcomes };
}

/** Stores new outcomes. Known keys and versions Core has never registered are skipped. */
export async function collectOutcomes(pool: Pool, exported: OutcomeExport): Promise<number> {
  const { rowCount } = await pool.query(`
    INSERT INTO empire_core.gateway_outcomes (source, source_key, task_type, model_version, decision, verified)
    SELECT $1, item.key, item.task_type, item.model_version, item.decision, item.verified
    FROM jsonb_to_recordset($2::jsonb)
      AS item(key text, task_type text, model_version text, decision text, verified text)
    WHERE EXISTS (SELECT 1 FROM empire_core.gateway_models AS model
      WHERE model.task_type = item.task_type AND model.version = item.model_version)
    ON CONFLICT (source, source_key) DO NOTHING
  `, [exported.source, JSON.stringify(exported.outcomes)]);
  return rowCount ?? 0;
}

/**
 * Reviews each active version from its verified outcomes, at most once per cadence and only when outcomes arrived
 * since the task's last review, so the same evidence does not raise the same alert every week. The recorded drift
 * review opens an Action Center item on drift, as an operator review would. Too little evidence records nothing.
 */
export async function reviewOutcomes(pool: Pool, now = Date.now()) {
  const reviews: { task_type: string; version: string; status: string; reasons: string[] }[] = [];
  const { rows: tasks } = await pool.query(`
    SELECT model.task_type, model.version FROM empire_core.gateway_models AS model
    LEFT JOIN LATERAL (
      SELECT max(event.recorded_at) AS at FROM empire_core.gateway_model_events AS event
      WHERE event.task_type = model.task_type AND event.kind IN ('drift_alert', 'drift_stable')
    ) AS last_review ON true
    WHERE model.status = 'active'
      AND (last_review.at IS NULL OR last_review.at <= $1::timestamptz - make_interval(days => $2))
      AND EXISTS (SELECT 1 FROM empire_core.gateway_outcomes AS outcome
        WHERE outcome.task_type = model.task_type AND outcome.model_version = model.version
          AND outcome.collected_at > coalesce(last_review.at, '-infinity'))
    ORDER BY model.task_type
  `, [new Date(now), outcomeReview.cadenceDays]);
  for (const { task_type, version } of tasks) {
    // The recent window has no upper bound, so outcomes collected a moment ago always count.
    const cases = async (fromDays: number, toDays: number | null) => (await pool.query(`
      SELECT verified, decision, count(*)::integer AS count FROM empire_core.gateway_outcomes
      WHERE task_type = $1 AND model_version = $2
        AND collected_at > $3::timestamptz - make_interval(days => $4)
        AND ($5::integer IS NULL OR collected_at <= $3::timestamptz - make_interval(days => $5))
      GROUP BY verified, decision ORDER BY verified, decision
    `, [task_type, version, new Date(now), fromDays, toDays])).rows;
    const recent = await cases(outcomeReview.recentDays, null);
    if (recent.length === 0) continue;
    const baseline = await cases(outcomeReview.baselineDays, outcomeReview.recentDays);
    const result = await recordDrift(pool, task_type, baseline, recent);
    if (!('error' in result)) reviews.push({ task_type, version, status: result.status, reasons: result.reasons });
  }
  return reviews;
}

/** One pass: collect from every source, then review. A failing source is reported and the others still count. */
export async function runOutcomePass(pool: Pool, sources: Record<string, OutcomeSource>, now?: number) {
  const collected: Record<string, number | 'missing' | 'failed'> = {};
  for (const [name, read] of Object.entries(sources)) {
    try {
      const value = await read();
      collected[name] = value === null ? 'missing' : await collectOutcomes(pool, outcomeExportFrom(value));
    } catch {
      collected[name] = 'failed';
    }
  }
  // Reviewed as of after collection, so what was just collected is inside the windows.
  return { collected, reviews: await reviewOutcomes(pool, now ?? Date.now()) };
}

/** Runs a pass every interval until stopped, one at a time. */
export function startOutcomeReview(pool: Pool, sources: Record<string, OutcomeSource>,
  log: (fields: object) => void, interval = 3_600_000) {
  let running = false;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runOutcomePass(pool, sources);
      if (Object.values(result.collected).some((value) => value !== 0 && value !== 'missing') ||
          result.reviews.length) {
        log({ event: 'outcome_review_pass', ...result });
      }
    } catch (error) {
      log({ event: 'outcome_review_failed', code: (error as NodeJS.ErrnoException).code });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void pass(), interval);
  void pass();
  return () => clearInterval(timer);
}
