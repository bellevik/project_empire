import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { parseReport, stableUuid } from './ledger-import-formats.ts';
import type { ParsedRow } from './ledger-import-formats.ts';
import type { ChangeSource } from './project-changes.ts';
import { inTransaction } from './project-control.ts';

// Payout report imports (P22-04). The Mac script and, in P05-07, the phone call these functions, so parsing,
// deduplication and currency conversion are the same for every caller; only the recorded source differs.
//
// Deduplication: each payout maps to one source reference and one entry ID derived from it. A retry, or another
// report that overlaps this one, finds the same entry and reports it as already recorded. A payout already in the
// ledger with a different amount refuses the whole import; a correction is a reversal, never an overwrite.

type Schemas = components['schemas'];
export type ImportInput = Schemas['LedgerImportInput'];
export type PreviewInput = Omit<ImportInput, 'import_id'>;
type Result = { status: number; body: object };
type RowState = 'new' | 'already_recorded' | 'conflict';

export const operatorImportSource: ChangeSource = { source: 'operator', actor: 'local-operator', provenance: 'core-ledger-import' };
export const phoneImportSource: ChangeSource = { source: 'phone', actor: 'owner-phone', provenance: 'core-mobile-touch-id' };

const { LedgerImportInput, LedgerImportPreviewInput } = contract.components.schemas;
export const importSchema = LedgerImportInput;
export const previewSchema = LedgerImportPreviewInput;
export const importBodyLimit = 3 * 1024 * 1024;

const entryId = (sourceSystem: string, reference: string) => stableUuid('empire-ledger-import', sourceSystem, reference);

type Existing = {
  entry_id: string; project_id: string | null; category: string; amount_minor: string; currency: string;
  recognized_on: string; settled_on: string | null; fx_rate: string | null; fx_rate_date: string | null;
  fx_source: string | null;
};

async function existingEntries(db: Pool | PoolClient, sourceSystem: string, references: string[]) {
  const { rows } = await db.query<Existing & { source_reference: string }>(`
    SELECT source_reference, entry_id, project_id, category, amount_minor::text, currency,
      to_char(recognized_on, 'YYYY-MM-DD') AS recognized_on, to_char(settled_on, 'YYYY-MM-DD') AS settled_on,
      trim_scale(fx_rate)::text AS fx_rate, to_char(fx_rate_date, 'YYYY-MM-DD') AS fx_rate_date, fx_source
    FROM empire_core.ledger_entries WHERE source_system = $1 AND source_reference = ANY($2)
  `, [sourceSystem, references]);
  return new Map(rows.map((row) => [row.source_reference, row]));
}

function trimRate(rate: string) {
  return rate.includes('.') ? rate.replace(/0+$/, '').replace(/\.$/, '') : rate;
}

function stateOf(row: ParsedRow, projectId: string, existing: Existing | undefined): RowState {
  if (!existing) return 'new';
  const same = existing.project_id === projectId && existing.category === row.category &&
    existing.amount_minor === row.amount_minor && existing.currency === row.currency &&
    existing.recognized_on === row.recognized_on && existing.settled_on === row.settled_on &&
    isDeepStrictEqual(
      existing.fx_rate === null ? null : [trimRate(existing.fx_rate), existing.fx_rate_date, existing.fx_source],
      row.fx === null ? null : [trimRate(row.fx.rate), row.fx.rate_date, row.fx.source_reference]);
  return same ? 'already_recorded' : 'conflict';
}

function summary(rows: { state: RowState; amount_sek_minor: string }[]) {
  const sum = (state: RowState) => rows.filter((row) => row.state === state)
    .reduce((total, row) => total + BigInt(row.amount_sek_minor), 0n).toString();
  return {
    new: rows.filter((row) => row.state === 'new').length,
    already_recorded: rows.filter((row) => row.state === 'already_recorded').length,
    conflicts: rows.filter((row) => row.state === 'conflict').length,
    new_sek_minor: sum('new'),
  };
}

async function projectExists(db: Pool | PoolClient, id: string) {
  return (await db.query('SELECT 1 FROM empire_core.projects WHERE id = $1', [id])).rowCount === 1;
}

/** What an import would record, without writing anything. The app and the Mac script show this before confirming. */
export async function previewImport(pool: Pool, input: PreviewInput): Promise<Result> {
  if (!await projectExists(pool, input.project_id)) return { status: 404, body: { error: 'project_not_found' } };
  const parsed = parseReport(input);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error, ...(parsed.detail ? { detail: parsed.detail } : {}) } };
  const existing = await existingEntries(pool, parsed.source_system, parsed.rows.map((row) => row.reference));
  const rows = parsed.rows.map((row) => ({
    ...row, entry_id: entryId(parsed.source_system, row.reference),
    state: stateOf(row, input.project_id, existing.get(row.reference)),
  }));
  return {
    status: 200,
    body: {
      project_id: input.project_id, format: input.format, source_system: parsed.source_system,
      report_sha256: parsed.report_sha256, rows, skipped: parsed.skipped, totals: summary(rows),
    },
  };
}

const receiptFields = `import_id, project_id, format, report_sha256, entries, source, recorded_at`;

function presentReceipt(receipt: { entries: { state: RowState; amount_sek_minor: string }[] }) {
  return { ...receipt, totals: summary(receipt.entries) };
}

export async function recordImport(pool: Pool, body: ImportInput, source: ChangeSource): Promise<Result> {
  const { import_id, report, ...options } = body;
  const input = { ...options, report_sha256: undefined as string | undefined };
  const parsed = parseReport(body);
  if (parsed.ok) input.report_sha256 = parsed.report_sha256;

  return inTransaction(pool, async (client) => {
    const { rows: [previous] } = await client.query(`
      SELECT ${receiptFields}, input = $2::jsonb AS identical FROM empire_core.ledger_imports WHERE import_id = $1
    `, [import_id, JSON.stringify(input)]);
    if (previous) {
      const { identical, ...receipt } = previous;
      return identical ? { status: 200, body: presentReceipt(receipt) } : { status: 409, body: { error: 'import_id_conflict' } };
    }
    if (!await projectExists(client, body.project_id)) return { status: 404, body: { error: 'project_not_found' } };
    if (!parsed.ok) return { status: 400, body: { error: parsed.error, ...(parsed.detail ? { detail: parsed.detail } : {}) } };

    // Serialize imports per source so two overlapping reports cannot both find a payout missing.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ledger-import:${parsed.source_system}`]);
    const existing = await existingEntries(client, parsed.source_system, parsed.rows.map((row) => row.reference));
    const entries = [];
    for (const row of parsed.rows) {
      const state = stateOf(row, body.project_id, existing.get(row.reference));
      if (state === 'conflict') {
        return { status: 409, body: { error: 'ledger_entry_conflict', detail: { line: row.line, reference: row.reference } } };
      }
      const id = existing.get(row.reference)?.entry_id ?? entryId(parsed.source_system, row.reference);
      if (state === 'new') {
        await client.query(`
          WITH recorded AS (
            INSERT INTO empire_core.ledger_entries (
              entry_id, project_id, category, amount_minor, currency, recognized_on, settled_on,
              source_system, source_reference, fx_rate, fx_rate_date, fx_source
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            RETURNING entry_id, project_id
          )
          INSERT INTO empire_core.audit_events (action, project_id, actor, ledger_entry_id, provenance)
          SELECT 'ledger.entry.recorded', project_id, $13, entry_id, $14 FROM recorded
        `, [id, body.project_id, row.category, row.amount_minor, row.currency, row.recognized_on, row.settled_on,
          parsed.source_system, row.reference, row.fx?.rate ?? null, row.fx?.rate_date ?? null,
          row.fx?.source_reference ?? null, source.actor, source.provenance]);
        // The payout report is the evidence. A bank statement match is a separate, later reconciliation.
        await client.query(`
          INSERT INTO empire_core.ledger_reconciliations
            (entry_id, evidence_system, evidence_reference, statement_match, qualifying_revenue, actor)
          VALUES ($1, $2, $3, false, $4, $5) ON CONFLICT DO NOTHING
        `, [id, `import.${body.format}`, `${parsed.report_sha256}:${row.line}`, row.category === 'revenue', source.actor]);
      }
      entries.push({ ...row, entry_id: id, state });
    }

    await client.query(`
      INSERT INTO empire_core.audit_events (action, project_id, actor, provenance)
      VALUES ('ledger.import.recorded', $1, $2, $3)
    `, [body.project_id, source.actor, source.provenance]);
    const { rows: [receipt] } = await client.query(`
      INSERT INTO empire_core.ledger_imports
        (import_id, project_id, format, report_sha256, report, input, entries, source, provenance)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${receiptFields}
    `, [import_id, body.project_id, body.format, parsed.report_sha256, report, JSON.stringify(input),
      JSON.stringify(entries), source.source, source.provenance]);
    return { status: 201, body: presentReceipt(receipt) };
  });
}

export function registerLedgerImportRoutes(app: FastifyInstance, pool: Pool) {
  app.post<{ Body: PreviewInput }>('/v1/ledger/imports/preview', {
    schema: { body: previewSchema }, bodyLimit: importBodyLimit,
  }, async (request, reply) => {
    const result = await previewImport(pool, request.body);
    return reply.code(result.status).send(result.body);
  });
  app.post<{ Body: ImportInput }>('/v1/ledger/imports', {
    schema: { body: importSchema }, bodyLimit: importBodyLimit,
  }, async (request, reply) => {
    const result = await recordImport(pool, request.body, operatorImportSource);
    return reply.code(result.status).send(result.body);
  });
}
