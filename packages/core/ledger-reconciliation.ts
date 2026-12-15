import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';

type Schemas = components['schemas'];
type Reconciliation = Schemas['LedgerReconciliationInput'];
type MonthClose = Schemas['LedgerMonthCloseInput'];
type Policy = Schemas['LedgerPolicyInput'];

const { LedgerEntryInput, LedgerReconciliationInput, LedgerMonthCloseInput, LedgerPolicyInput } =
  contract.components.schemas;
export const ledgerMonthSchema = LedgerPolicyInput.properties.effective_month;
export const stockholmMonth = "date_trunc('month', statement_timestamp() AT TIME ZONE 'Europe/Stockholm')::date";
export const closeFields = `
  to_char(month, 'YYYY-MM') AS month, entry_count, evidence_reference, actor, closed_at,
  CASE WHEN tax_status IS NOT NULL THEN jsonb_build_object(
    'status', tax_status, 'total_sek_minor', tax_sek_minor::text, 'evidence_reference', tax_evidence_reference
  ) END AS tax
`;
const policyFields = `
  to_char(effective_month, 'YYYY-MM') AS effective_month, target_sek_minor::text,
  subscription_sek_minor::text, qualifying_shared_cost_bps, actor, recorded_at
`;

function isMoneyInRange(value: string) {
  const amount = BigInt(value);
  return amount >= -9223372036854775808n && amount <= 9223372036854775807n;
}

export function registerLedgerReconciliation(app: FastifyInstance, pool: Pool) {
  app.post<{ Params: { entryId: string }; Body: Reconciliation }>('/v1/ledger/entries/:entryId/reconciliation', {
    schema: {
      params: {
        type: 'object', required: ['entryId'], properties: { entryId: LedgerEntryInput.properties.entry_id },
      },
      body: LedgerReconciliationInput,
    },
  }, async (request, reply) => {
    const { entryId } = request.params;
    const { statement, qualifying_revenue, evidence_system, evidence_reference } = request.body;
    const { rows: [entry] } = await pool.query<{
      amount_minor: string; currency: string; settled_on: string | null;
      category: string; reverses_entry_id: string | null;
    }>(`
      SELECT amount_minor::text, currency, to_char(settled_on, 'YYYY-MM-DD') AS settled_on, category, reverses_entry_id
      FROM empire_core.ledger_entries WHERE entry_id = $1
    `, [entryId]);
    if (!entry) return reply.code(404).send({ error: 'ledger_entry_not_found' });
    if (statement && (statement.amount_minor !== entry.amount_minor ||
      statement.currency !== entry.currency || statement.settled_on !== entry.settled_on)) {
      return reply.code(409).send({ error: 'ledger_statement_mismatch' });
    }
    if (qualifying_revenue &&
      (entry.category !== 'revenue' || entry.reverses_entry_id !== null || BigInt(entry.amount_minor) <= 0n)) {
      return reply.code(400).send({ error: 'ledger_qualification_requires_positive_revenue' });
    }

    const { rows: [recorded] } = await pool.query<Pick<Schemas['LedgerReconciliation'], 'actor' | 'recorded_at'>>(`
      INSERT INTO empire_core.ledger_reconciliations
        (entry_id, evidence_system, evidence_reference, statement_match, qualifying_revenue)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT DO NOTHING
      RETURNING actor, recorded_at
    `, [entryId, evidence_system, evidence_reference, statement !== null, qualifying_revenue]);
    if (recorded) return reply.code(201).send({ entry_id: entryId, ...request.body, ...recorded });

    const { rows: [existing] } = await pool.query<
      Omit<Schemas['LedgerReconciliation'], 'statement'>
    >(`
      SELECT entry_id, evidence_system, evidence_reference, qualifying_revenue, actor, recorded_at
      FROM empire_core.ledger_reconciliations WHERE entry_id = $1 AND statement_match = $2
    `, [entryId, statement !== null]);
    if (existing && existing.evidence_system === evidence_system && existing.evidence_reference === evidence_reference &&
      existing.qualifying_revenue === qualifying_revenue) {
      return { ...existing, statement };
    }
    return reply.code(409).send({ error: 'ledger_reconciliation_conflict' });
  });

  app.post<{ Params: { month: string }; Body: MonthClose }>('/v1/ledger/months/:month/close', {
    schema: {
      params: { type: 'object', required: ['month'], properties: { month: ledgerMonthSchema } },
      body: LedgerMonthCloseInput,
    },
  }, async (request, reply) => {
    const monthStart = `${request.params.month}-01`;
    const { evidence_reference, tax } = request.body;
    if (tax && !isMoneyInRange(tax.total_sek_minor)) {
      return reply.code(400).send({ error: 'ledger_amount_out_of_range' });
    }
    const { rows: [result] } = await pool.query<{
      entry_count: number; review_count: string; elapsed: boolean; reconciled: boolean;
      receipt: Schemas['LedgerMonthClose'] | null;
    }>(`
      WITH bounds AS (
        SELECT $1::date AS month, $1::date + interval '1 month' AS next_month
      ), coverage AS (
        SELECT count(*)::integer AS entry_count,
          coalesce(sum(coalesce(reconciliation.review_count, 0) + coalesce(original.review_count, 0)), 0)::bigint
            AS review_count,
          count(*) = count(reconciliation.entry_id) AS reconciled
        FROM empire_core.financial_ledger_entries AS entry
        LEFT JOIN empire_core.ledger_effective_reconciliations AS reconciliation USING (entry_id)
        LEFT JOIN empire_core.ledger_effective_reconciliations AS original ON original.entry_id = entry.reverses_entry_id
        CROSS JOIN bounds
        WHERE (recognized_on >= month AND recognized_on < next_month)
           OR (settled_on >= month AND settled_on < next_month)
      ), saved AS (
        INSERT INTO empire_core.ledger_month_closes
          (month, entry_count, review_count, evidence_reference, tax_status, tax_sek_minor, tax_evidence_reference)
        SELECT month, entry_count, review_count, $2, $3, $4, $5 FROM coverage CROSS JOIN bounds
        WHERE reconciled AND month < ${stockholmMonth}
        ON CONFLICT DO NOTHING
        RETURNING *
      )
      SELECT entry_count, review_count::text, reconciled, bounds.month < ${stockholmMonth} AS elapsed,
        (SELECT to_jsonb(receipt) FROM (SELECT ${closeFields} FROM saved) AS receipt) AS receipt
      FROM coverage CROSS JOIN bounds
    `, [monthStart, evidence_reference, tax?.status ?? null, tax?.total_sek_minor ?? null,
      tax?.evidence_reference ?? null]);
    if (result.receipt) return reply.code(201).send(result.receipt);
    if (!result.elapsed || !result.reconciled) {
      return reply.code(409).send({ error: result.elapsed ? 'ledger_month_unreconciled' : 'ledger_month_in_progress' });
    }

    const { rows: [existing] } = await pool.query<{ receipt: Schemas['LedgerMonthClose'] }>(`
      SELECT to_jsonb(receipt) AS receipt FROM (
        SELECT ${closeFields} FROM empire_core.ledger_month_closes
        WHERE month = $1 AND entry_count = $2 AND review_count = $3 AND evidence_reference = $4
      ) AS receipt
    `, [monthStart, result.entry_count, result.review_count, evidence_reference]);
    if (existing && existing.receipt.evidence_reference === evidence_reference && isDeepStrictEqual(existing.receipt.tax, tax)) {
      return existing.receipt;
    }
    return reply.code(409).send({ error: 'ledger_month_close_conflict' });
  });

  app.post<{ Body: Policy }>('/v1/ledger/policies', {
    schema: { body: LedgerPolicyInput },
  }, async (request, reply) => {
    const { effective_month, target_sek_minor, subscription_sek_minor, qualifying_shared_cost_bps } = request.body;
    if (!isMoneyInRange(target_sek_minor) || !isMoneyInRange(subscription_sek_minor)) {
      return reply.code(400).send({ error: 'ledger_amount_out_of_range' });
    }
    const monthStart = `${effective_month}-01`;
    const { rows: [recorded] } = await pool.query<Schemas['LedgerPolicy']>(`
      INSERT INTO empire_core.ledger_reporting_policies
        (effective_month, target_sek_minor, subscription_sek_minor, qualifying_shared_cost_bps)
      SELECT $1::date, $2, $3, $4 WHERE $1::date > ${stockholmMonth}
      ON CONFLICT DO NOTHING
      RETURNING ${policyFields}
    `, [monthStart, target_sek_minor, subscription_sek_minor, qualifying_shared_cost_bps]);
    if (recorded) return reply.code(201).send(recorded);

    const { rows: [existing] } = await pool.query<Schemas['LedgerPolicy']>(`
      SELECT ${policyFields} FROM empire_core.ledger_reporting_policies WHERE effective_month = $1
    `, [monthStart]);
    if (existing && existing.target_sek_minor === target_sek_minor && existing.subscription_sek_minor === subscription_sek_minor &&
      existing.qualifying_shared_cost_bps === qualifying_shared_cost_bps) return existing;
    return reply.code(409).send({ error: 'ledger_policy_conflict' });
  });
}
