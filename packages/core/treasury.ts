import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { defaultSubscriptionSekMinor, realizedProfitCategories, subscriptionCharge } from './ledger-profit.ts';
import { stockholmMonth } from './ledger-reconciliation.ts';

type Schemas = components['schemas'];
type EvidenceInput = Schemas['TreasuryEvidenceInput'];
type Evidence = Schemas['TreasuryEvidence'];
type Availability = Schemas['TreasuryAvailability'];
type TreasuryData = {
  as_of: string;
  evidence: Evidence | null;
  evidence_current: boolean;
  unreconciled_entries: number;
  gross_revenue: string;
  realized_profit: string;
  eligible_profit: string;
  tax_paid: string;
  withdrawals: string;
  subscriptions: Array<{ booked_delta: string | null; eligible_delta: string | null; configured: string }>;
};

const stockholmToday = "(statement_timestamp() AT TIME ZONE 'Europe/Stockholm')::date";
const evidenceFields = `
  evidence_id, actor, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded_at,
  CASE WHEN eligible_liquid_cash_sek_minor IS NOT NULL THEN jsonb_build_object(
    'eligible_liquid_cash_sek_minor', eligible_liquid_cash_sek_minor::text,
    'outstanding_obligations_sek_minor', outstanding_obligations_sek_minor::text,
    'protected_operating_reserves_sek_minor', protected_operating_reserves_sek_minor::text,
    'evidence_reference', cash_evidence_reference
  ) END AS cash,
  CASE WHEN tax_status IS NOT NULL THEN jsonb_build_object(
    'status', tax_status, 'total_tax_sek_minor', total_tax_sek_minor::text, 'evidence_reference', tax_evidence_reference
  ) END AS tax
`;
const journalState = `
  SELECT ${stockholmToday} AS today, ${stockholmMonth} AS month, count(*) AS entry_count,
    coalesce(sum(reconciliation.review_count), 0)::bigint AS review_count,
    (SELECT count(*) FROM empire_core.ledger_month_closes) AS close_count,
    count(*) FILTER (WHERE recognized_on <= ${stockholmToday}) AS recognized_count,
    count(*) FILTER (WHERE settled_on <= ${stockholmToday}) AS settled_count,
    (count(*) FILTER (WHERE reconciliation.entry_id IS NULL
      AND (recognized_on <= ${stockholmToday} OR settled_on <= ${stockholmToday})))::integer AS unreconciled_entries
  FROM empire_core.ledger_entries
  LEFT JOIN empire_core.ledger_effective_reconciliations AS reconciliation USING (entry_id)
`;

async function loadTreasuryData(pool: Pool) {
  const { rows: [data] } = await pool.query<TreasuryData>(`
    WITH state AS (${journalState}), entries AS (
      SELECT entry.*, state.today, review.statement_match,
        (entry.amount_minor < 0 OR original.entry_id IS NULL OR original.recognized_on <= state.today)
        AND (coalesce(original.amount_minor, entry.amount_minor) < 0
          OR (entry.category <> 'gambling_pl' AND source_review.statement_match
              AND coalesce(original.settled_on, entry.settled_on) <= state.today)) AS eligible
      FROM empire_core.ledger_entries AS entry
      LEFT JOIN empire_core.ledger_entries AS original ON original.entry_id = entry.reverses_entry_id
      LEFT JOIN empire_core.ledger_effective_reconciliations AS review ON review.entry_id = entry.entry_id
      LEFT JOIN empire_core.ledger_effective_reconciliations AS source_review
        ON source_review.entry_id = coalesce(entry.reverses_entry_id, entry.entry_id)
      CROSS JOIN state
    ), portfolio AS (
      SELECT min(least(recognized_on, settled_on)) FILTER (
          WHERE recognized_on <= today OR settled_on <= today
        ) AS first_entry_date,
        coalesce(sum(amount_sek_minor) FILTER (
          WHERE recognized_on <= today AND category = 'revenue'
        ), 0)::text AS gross_revenue,
        coalesce(sum(amount_sek_minor) FILTER (
          WHERE recognized_on <= today AND category IN (${realizedProfitCategories})
        ), 0)::text AS realized_profit,
        coalesce(sum(amount_sek_minor) FILTER (
          WHERE recognized_on <= today AND category IN (${realizedProfitCategories}) AND eligible
        ), 0)::text AS eligible_profit,
        coalesce(-sum(amount_sek_minor) FILTER (
          WHERE category = 'tax' AND settled_on <= today AND statement_match
        ), 0)::text AS tax_paid,
        coalesce(-sum(amount_sek_minor) FILTER (
          WHERE category = 'withdrawal' AND recognized_on <= today
        ), 0)::text AS withdrawals
      FROM entries
    ), periods AS (
      SELECT generate_series(
        date_trunc('month', least(state.month, portfolio.first_entry_date,
          (SELECT min(month) FROM empire_core.ledger_month_closes))::timestamp),
        state.month::timestamp, interval '1 month'
      )::date AS month
      FROM state CROSS JOIN portfolio
    ), booked AS (
      SELECT date_trunc('month', recognized_on::timestamp)::date AS month,
        sum(amount_sek_minor)::text AS booked_delta, (sum(amount_sek_minor) FILTER (WHERE eligible))::text AS eligible_delta
      FROM entries WHERE category = 'ai_subscription' AND recognized_on <= today
      GROUP BY 1
    ), subscription AS (
      SELECT booked_delta, eligible_delta, coalesce(policy.subscription_sek_minor::text, $1) AS configured
      FROM periods LEFT JOIN booked USING (month)
      LEFT JOIN LATERAL (
        SELECT subscription_sek_minor FROM empire_core.ledger_reporting_policies
        WHERE effective_month <= periods.month ORDER BY effective_month DESC LIMIT 1
      ) AS policy ON true
    ), evidence AS (
      SELECT to_jsonb(saved) AS record, reconciliation_month, journal_entry_count, journal_review_count,
        ledger_close_count, recognized_entry_count, settled_entry_count
      FROM empire_core.treasury_evidence
      CROSS JOIN LATERAL (SELECT ${evidenceFields}) AS saved
      ORDER BY revision DESC LIMIT 1
    )
    SELECT to_char(state.today, 'YYYY-MM-DD') AS as_of, portfolio.*, state.unreconciled_entries,
      evidence.record AS evidence,
      coalesce(evidence.reconciliation_month = state.month AND evidence.journal_entry_count = state.entry_count
        AND evidence.journal_review_count = state.review_count AND evidence.ledger_close_count = state.close_count
        AND evidence.recognized_entry_count = state.recognized_count
        AND evidence.settled_entry_count = state.settled_count, false) AS evidence_current,
      (SELECT jsonb_agg(subscription) FROM subscription) AS subscriptions
    FROM state CROSS JOIN portfolio LEFT JOIN evidence ON true
  `, [defaultSubscriptionSekMinor]);
  return data;
}

function nonnegative(value: bigint) {
  return value > 0n ? value : 0n;
}

function calculateAvailability(data: TreasuryData): Availability {
  const cash = data.evidence?.cash;
  const tax = data.evidence?.tax;
  const cashStatus = !cash ? 'missing' : data.evidence_current ? 'current' : 'stale';
  const taxStatus = !tax ? 'missing' : data.evidence_current ? 'current' : 'stale';
  const blockers: Availability['blockers'] = [];
  if (!cash) blockers.push('cash_evidence_missing');
  if (!tax) blockers.push('tax_evidence_missing');
  if (cashStatus === 'stale' || taxStatus === 'stale') blockers.push('evidence_stale');
  if (data.unreconciled_entries > 0) blockers.push('journal_reconciliation_incomplete');

  const subscriptions = data.subscriptions.reduce(
    (total, { booked_delta, configured }) => total + subscriptionCharge(booked_delta, configured), 0n,
  );
  const eligibleSubscriptions = data.subscriptions.reduce(
    (total, { eligible_delta, configured }) => total + subscriptionCharge(eligible_delta, configured), 0n,
  );
  const eligible = BigInt(data.eligible_profit) - eligibleSubscriptions;
  const withdrawals = nonnegative(BigInt(data.withdrawals));
  const paidTax = nonnegative(BigInt(data.tax_paid));
  let taxProvision: bigint | null = null;
  let unpaidTax: bigint | null = null;
  let afterTax: bigint | null = null;
  let profitHeadroom: bigint | null = null;
  let cashHeadroom: bigint | null = null;
  let available: bigint | null = null;
  if (tax && data.evidence_current) {
    const assessedTax = BigInt(tax.total_tax_sek_minor);
    unpaidTax = nonnegative(assessedTax - paidTax);
    taxProvision = paidTax + unpaidTax;
    afterTax = eligible - taxProvision;
    if (cash && blockers.length === 0) {
      const reserves = BigInt(cash.protected_operating_reserves_sek_minor);
      profitHeadroom = afterTax - withdrawals - reserves;
      cashHeadroom =
        BigInt(cash.eligible_liquid_cash_sek_minor) - BigInt(cash.outstanding_obligations_sek_minor) - unpaidTax - reserves;
      available = nonnegative(profitHeadroom < cashHeadroom ? profitHeadroom : cashHeadroom);
    }
  }
  return {
    as_of: data.as_of,
    evidence: data.evidence,
    cash_evidence_status: cashStatus,
    tax_evidence_status: taxStatus,
    blockers,
    unreconciled_journal_entries: data.unreconciled_entries,
    gross_revenue_sek_minor: data.gross_revenue,
    realized_profit_before_subscription_sek_minor: data.realized_profit,
    subscription_sek_minor: String(subscriptions),
    realized_profit_after_subscription_sek_minor: String(BigInt(data.realized_profit) - subscriptions),
    eligible_realized_profit_sek_minor: String(eligible),
    tax_paid_sek_minor: String(paidTax),
    tax_provision_sek_minor: taxProvision?.toString() ?? null,
    unpaid_tax_sek_minor: unpaidTax?.toString() ?? null,
    eligible_after_tax_profit_sek_minor: afterTax?.toString() ?? null,
    cumulative_withdrawals_sek_minor: String(withdrawals),
    profit_headroom_sek_minor: profitHeadroom?.toString() ?? null,
    cash_headroom_sek_minor: cashHeadroom?.toString() ?? null,
    available_for_withdrawal_sek_minor: available?.toString() ?? null,
  };
}

export function registerTreasuryRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/v1/treasury/availability', async (_request, reply) => {
    return reply.header('Cache-Control', 'no-store').send(calculateAvailability(await loadTreasuryData(pool)));
  });

  app.post<{ Body: EvidenceInput }>('/v1/treasury/evidence', {
    schema: { body: contract.components.schemas.TreasuryEvidenceInput },
  }, async (request, reply) => {
    const { evidence_id, cash, tax } = request.body;
    const amounts = [cash?.eligible_liquid_cash_sek_minor, cash?.outstanding_obligations_sek_minor,
      cash?.protected_operating_reserves_sek_minor, tax?.total_tax_sek_minor];
    if (amounts.some((amount) => amount !== undefined && BigInt(amount) > 9223372036854775807n)) {
      return reply.code(400).send({ error: 'treasury_amount_out_of_range' });
    }
    const { rows: [recorded] } = await pool.query<Evidence>(`
      WITH state AS (${journalState}), recorded AS (
        INSERT INTO empire_core.treasury_evidence (
          evidence_id, reconciliation_month, journal_entry_count, journal_review_count, ledger_close_count,
          recognized_entry_count, settled_entry_count, eligible_liquid_cash_sek_minor,
          outstanding_obligations_sek_minor, protected_operating_reserves_sek_minor, cash_evidence_reference,
          tax_status, total_tax_sek_minor, tax_evidence_reference
        )
        SELECT $1, month, entry_count, review_count, close_count, recognized_count, settled_count,
          $2, $3, $4, $5, $6, $7, $8 FROM state
        ON CONFLICT (evidence_id) DO NOTHING
        RETURNING *
      )
      SELECT ${evidenceFields} FROM recorded
    `, [evidence_id, cash?.eligible_liquid_cash_sek_minor ?? null, cash?.outstanding_obligations_sek_minor ?? null,
      cash?.protected_operating_reserves_sek_minor ?? null, cash?.evidence_reference ?? null,
      tax?.status ?? null, tax?.total_tax_sek_minor ?? null, tax?.evidence_reference ?? null]);
    reply.header('Cache-Control', 'no-store');
    if (recorded) return reply.code(201).send(recorded);

    const { rows: [existing] } = await pool.query<Evidence>(`
      SELECT ${evidenceFields} FROM empire_core.treasury_evidence WHERE evidence_id = $1
    `, [evidence_id]);
    if (existing && isDeepStrictEqual({ evidence_id, cash: existing.cash, tax: existing.tax }, request.body)) return existing;
    return reply.code(409).send({ error: 'treasury_evidence_conflict' });
  });
}
