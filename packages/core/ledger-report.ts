import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { components } from '../project-sdk/schema.ts';
import { defaultSubscriptionSekMinor, realizedProfitCategories, subscriptionCharge } from './ledger-profit.ts';
import { closeFields, ledgerMonthSchema, stockholmMonth } from './ledger-reconciliation.ts';

type Schemas = components['schemas'];
type Policy = Schemas['LedgerPolicyInput'];
type MonthSummary = Schemas['LedgerMonthSummary'];
type LedgerSummary = Schemas['LedgerSummary'];
type MonthRow = {
  month: string;
  entry_count: number;
  unreconciled_entries: number;
  settled_without_statement: number;
  close: Schemas['LedgerMonthClose'] | null;
  close_review_count: string | null;
  review_count: string;
  qualifying_revenue: string;
  qualifying_operating_cost: string;
  shared_cost: string;
  profit_before_subscription: string;
  subscription_delta: string | null;
  booked_tax: string;
  unrealized_investment: string;
  cash_received: string;
  net_cash: string;
  largest_revenue: string;
  total_positive_revenue: string;
};
type ReportData = { selected_month: string; current_month: string; months: MonthRow[]; policies: Policy[] };

const defaultPolicy = {
  target_sek_minor: '90000',
  subscription_sek_minor: defaultSubscriptionSekMinor,
  qualifying_shared_cost_bps: 10000,
};

async function loadReportData(pool: Pool | PoolClient, month: string | undefined) {
  const { rows: [report] } = await pool.query<ReportData>(`
    WITH bounds AS (
      SELECT coalesce($1::date, ${stockholmMonth}) AS selected_month, ${stockholmMonth} AS current_month
    ), entries AS (
      SELECT entry.*, reconciliation.entry_id IS NOT NULL AS reconciled,
        coalesce(reconciliation.review_count, 0) + coalesce(original.review_count, 0) AS review_count,
        coalesce(reconciliation.statement_match, false) AS statement_match,
        coalesce(original.qualifying_revenue, reconciliation.qualifying_revenue, false) AS qualifies,
        date_trunc('month', recognized_on::timestamp)::date AS recognition_month,
        date_trunc('month', settled_on::timestamp)::date AS settlement_month
      FROM empire_core.financial_ledger_entries AS entry
      LEFT JOIN empire_core.ledger_effective_reconciliations AS reconciliation USING (entry_id)
      LEFT JOIN empire_core.ledger_effective_reconciliations AS original ON original.entry_id = entry.reverses_entry_id
      CROSS JOIN bounds
      WHERE recognized_on < selected_month + interval '1 month'
         OR settled_on < selected_month + interval '1 month'
    ), affected AS (
      SELECT recognition_month AS month, reconciled, review_count FROM entries
      UNION ALL
      SELECT settlement_month, reconciled, review_count FROM entries
      WHERE settlement_month IS NOT NULL AND settlement_month <> recognition_month
    ), coverage AS (
      SELECT month, count(*)::integer AS entry_count,
        sum(review_count) AS review_count,
        (count(*) FILTER (WHERE NOT reconciled))::integer AS unreconciled_entries
      FROM affected GROUP BY month
    ), profit AS (
      SELECT recognition_month AS month,
        sum(amount_sek_minor) FILTER (WHERE category = 'revenue' AND qualifies) AS qualifying_revenue,
        sum(amount_sek_minor) FILTER (WHERE category IN ('refund', 'fee', 'direct_cost', 'api_spend'))
          AS qualifying_operating_cost,
        sum(amount_sek_minor) FILTER (WHERE category = 'shared_infrastructure') AS shared_cost,
        sum(amount_sek_minor) FILTER (WHERE category IN (${realizedProfitCategories})) AS profit_before_subscription,
        sum(amount_sek_minor) FILTER (WHERE category = 'ai_subscription') AS subscription_delta,
        sum(amount_sek_minor) FILTER (WHERE category = 'tax') AS booked_tax,
        sum(amount_sek_minor) FILTER (WHERE category = 'unrealized_investment_pl') AS unrealized_investment
      FROM entries GROUP BY recognition_month
    ), cash AS (
      SELECT settlement_month AS month,
        sum(amount_sek_minor) FILTER (WHERE statement_match) AS net_cash,
        sum(amount_sek_minor) FILTER (
          WHERE statement_match AND amount_sek_minor > 0 AND category NOT IN ('capital_contribution', 'withdrawal')
        ) AS cash_received,
        (count(*) FILTER (
          WHERE NOT statement_match AND reverses_entry_id IS NULL
        ))::integer AS settled_without_statement
      FROM entries
      WHERE settlement_month IS NOT NULL AND category NOT IN ('reserve', 'unrealized_investment_pl', 'transfer')
      GROUP BY settlement_month
    ), qualifying_projects AS (
      SELECT recognition_month AS month, sum(amount_sek_minor) AS revenue
      FROM entries WHERE category = 'revenue' AND qualifies
      GROUP BY recognition_month, project_id
      HAVING sum(amount_sek_minor) > 0
    ), concentration AS (
      SELECT month, max(revenue) AS largest_revenue, sum(revenue) AS total_positive_revenue
      FROM qualifying_projects GROUP BY month
    ), latest_close AS (
      SELECT DISTINCT ON (month) * FROM empire_core.ledger_month_closes
      ORDER BY month, entry_count DESC, review_count DESC, revision DESC
    ), closes AS (
      SELECT latest_close.month AS month_start, review_count AS close_review_count, to_jsonb(receipt) AS close
      FROM latest_close CROSS JOIN LATERAL (SELECT ${closeFields}) AS receipt
    ), observed_months AS (
      SELECT month FROM coverage UNION SELECT month_start AS month FROM closes
    ), monthly AS (
      SELECT to_char(observed.month, 'YYYY-MM') AS month, closes.close, closes.close_review_count::text,
        coalesce(coverage.review_count, 0)::text AS review_count,
        coalesce(coverage.entry_count, 0) AS entry_count,
        coalesce(coverage.unreconciled_entries, 0) AS unreconciled_entries,
        coalesce(cash.settled_without_statement, 0) AS settled_without_statement,
        coalesce(profit.qualifying_revenue, 0)::text AS qualifying_revenue,
        coalesce(profit.qualifying_operating_cost, 0)::text AS qualifying_operating_cost,
        coalesce(profit.shared_cost, 0)::text AS shared_cost,
        coalesce(profit.profit_before_subscription, 0)::text AS profit_before_subscription,
        profit.subscription_delta::text AS subscription_delta,
        coalesce(profit.booked_tax, 0)::text AS booked_tax,
        coalesce(profit.unrealized_investment, 0)::text AS unrealized_investment,
        coalesce(cash.cash_received, 0)::text AS cash_received,
        coalesce(cash.net_cash, 0)::text AS net_cash,
        coalesce(concentration.largest_revenue, 0)::text AS largest_revenue,
        coalesce(concentration.total_positive_revenue, 0)::text AS total_positive_revenue
      FROM observed_months AS observed
      LEFT JOIN coverage USING (month)
      LEFT JOIN profit USING (month)
      LEFT JOIN cash USING (month)
      LEFT JOIN concentration USING (month)
      LEFT JOIN closes ON closes.month_start = observed.month
      CROSS JOIN bounds
      WHERE observed.month <= selected_month
    ), policies AS (
      SELECT to_char(effective_month, 'YYYY-MM') AS effective_month, target_sek_minor::text,
        subscription_sek_minor::text, qualifying_shared_cost_bps
      FROM empire_core.ledger_reporting_policies CROSS JOIN bounds WHERE effective_month <= selected_month
    )
    SELECT to_char(selected_month, 'YYYY-MM') AS selected_month, to_char(current_month, 'YYYY-MM') AS current_month,
      (SELECT coalesce(jsonb_agg(monthly ORDER BY month), '[]'::jsonb) FROM monthly) AS months,
      (SELECT coalesce(jsonb_agg(policies ORDER BY effective_month), '[]'::jsonb) FROM policies) AS policies
    FROM bounds WHERE selected_month <= current_month
  `, [month ? `${month}-01` : null]);
  return report;
}

export function monthNumber(month: string) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

export function monthName(month: number) {
  return `${String(Math.floor(month / 12)).padStart(4, '0')}-${String(month % 12 + 1).padStart(2, '0')}`;
}

export function allocatedShare(amount: bigint, bps: number) {
  const scaled = amount * BigInt(bps);
  return (scaled + (scaled < 0n ? -5000n : 5000n)) / 10000n;
}

function summarizeMonth(month: string, data: MonthRow | undefined, policy: Omit<Policy, 'effective_month'>): MonthSummary {
  const close = data?.close ?? null;
  const journalEntries = data?.entry_count ?? 0;
  const unreconciled = data?.unreconciled_entries ?? 0;
  const closed = close !== null && close.entry_count === journalEntries && unreconciled === 0 &&
    data?.close_review_count === data?.review_count;
  const qualifying = BigInt(data?.qualifying_revenue ?? 0) + BigInt(data?.qualifying_operating_cost ?? 0) +
    allocatedShare(BigInt(data?.shared_cost ?? 0), policy.qualifying_shared_cost_bps);
  const beforeSubscription = BigInt(data?.profit_before_subscription ?? 0);
  const bookedSubscription = data?.subscription_delta ?? null;
  const subscription = subscriptionCharge(bookedSubscription, policy.subscription_sek_minor);
  const afterSubscription = beforeSubscription - subscription;
  const totalRevenue = BigInt(data?.total_positive_revenue ?? 0);
  return {
    month,
    reconciliation_status: closed ? 'closed' : close ? 'reopened' : unreconciled ? 'pending' : 'open',
    journal_entries: journalEntries,
    unreconciled_entries: unreconciled,
    settled_without_statement: data?.settled_without_statement ?? 0,
    close,
    target_sek_minor: policy.target_sek_minor,
    qualifying_profit_sek_minor: String(qualifying),
    meets_target: qualifying >= BigInt(policy.target_sek_minor),
    qualifying_shared_cost_bps: policy.qualifying_shared_cost_bps,
    qualifying_revenue_concentration_bps: totalRevenue === 0n
      ? null
      : Number(BigInt(data?.largest_revenue ?? 0) * 10000n / totalRevenue),
    profit_before_subscription_sek_minor: String(beforeSubscription),
    subscription_sek_minor: String(subscription),
    subscription_basis: bookedSubscription === null ? 'configured' : 'journal',
    profit_after_subscription_sek_minor: String(afterSubscription),
    booked_tax_sek_minor: data?.booked_tax ?? '0',
    after_tax_profit_sek_minor: closed && close.tax ? String(afterSubscription - BigInt(close.tax.total_sek_minor)) : null,
    unrealized_investment_sek_minor: data?.unrealized_investment ?? '0',
    reconciled_cash_received_sek_minor: data?.cash_received ?? '0',
    reconciled_net_cash_sek_minor: data?.net_cash ?? '0',
  };
}

export async function loadLedgerHistory(client: PoolClient) {
  const { months, policies } = await loadReportData(client, undefined);
  const policyFor = (month: string) => policies.findLast((policy) => policy.effective_month <= month) ?? defaultPolicy;
  return { months: months.map((row) => summarizeMonth(row.month, row, policyFor(row.month))), policyFor };
}

function summarize(data: ReportData): LedgerSummary {
  const { policies, months, selected_month, current_month } = data;
  const policyFor = (month: string) => policies.findLast((policy) => policy.effective_month <= month) ?? defaultPolicy;
  const recorded = new Map(months.map((row) => [row.month, summarizeMonth(row.month, row, policyFor(row.month))]));
  const reportMonth = (month: string) => recorded.get(month) ?? summarizeMonth(month, undefined, policyFor(month));
  const selected = monthNumber(selected_month);
  const latestElapsed = Math.min(selected, monthNumber(current_month) - 1);
  const first = monthNumber(months[0]?.month ?? selected_month);
  let latestQualifying: number | undefined;
  let streak = 0;
  let historicalBest = 0;
  for (const [month, report] of recorded) {
    if (report.reconciliation_status !== 'closed' || !report.meets_target) continue;
    const index = monthNumber(month);
    streak = latestQualifying === index - 1 ? streak + 1 : 1;
    latestQualifying = index;
    historicalBest = Math.max(historicalBest, streak);
  }
  const currentStreak = latestElapsed === latestQualifying ? streak : 0;
  const trailing = ([3, 6, 12] as const).map((window) => {
    const start = Math.max(first, selected - window + 1);
    let qualifying = 0n;
    let profit = 0n;
    let cashReceived = 0n;
    let closed = 0;
    for (let month = start; month <= selected; month += 1) {
      const report = reportMonth(monthName(month));
      qualifying += BigInt(report.qualifying_profit_sek_minor);
      profit += BigInt(report.profit_after_subscription_sek_minor);
      cashReceived += BigInt(report.reconciled_cash_received_sek_minor);
      if (report.reconciliation_status === 'closed') closed += 1;
    }
    return {
      months: window, months_reported: selected - start + 1, closed_months: closed,
      qualifying_profit_sek_minor: String(qualifying), profit_after_subscription_sek_minor: String(profit),
      reconciled_cash_received_sek_minor: String(cashReceived),
    };
  });
  return {
    month: reportMonth(selected_month), trailing, current_streak: currentStreak, historical_best_streak: historicalBest,
    stable_break_even: currentStreak >= 3, historical_achievement: historicalBest >= 3,
  };
}

const exportFields = [
  'entry_id', 'project_id', 'category', 'amount_minor', 'currency', 'recognized_on', 'settled_on',
  'amount_sek_minor', 'fx_rate', 'fx_rate_date', 'fx_source', 'source_system', 'source_reference',
  'reverses_entry_id', 'reconciliation_basis', 'evidence_system', 'evidence_reference', 'qualifying_revenue',
] as const;
type ExportRow = Record<(typeof exportFields)[number], string | null>;

function csvCell(value: string | null, safeNumeric: boolean) {
  const text = value ?? '';
  const escaped = !safeNumeric && /^\s*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${escaped.replaceAll('"', '""')}"`;
}

export function registerLedgerReports(app: FastifyInstance, pool: Pool) {
  const query = { type: 'object', additionalProperties: false, properties: { month: ledgerMonthSchema } };
  app.get<{ Querystring: { month?: string } }>('/v1/ledger/summary', {
    schema: { querystring: query },
  }, async (request, reply) => {
    const data = await loadReportData(pool, request.query.month);
    return data ? summarize(data) : reply.code(400).send({ error: 'ledger_month_in_future' });
  });

  app.get<{ Querystring: { month: string } }>('/v1/ledger/export', {
    schema: { querystring: { ...query, required: ['month'] } },
  }, async (request, reply) => {
    const { month } = request.query;
    const { rows: [result] } = await pool.query<{ entries: ExportRow[] }>(`
      WITH bounds AS (SELECT $1::date AS month, $1::date + interval '1 month' AS next_month),
      entries AS (
        SELECT entry_id, entry.project_id, entry.category, entry.amount_minor::text, entry.currency,
          to_char(entry.recognized_on, 'YYYY-MM-DD') AS recognized_on,
          to_char(entry.settled_on, 'YYYY-MM-DD') AS settled_on, entry.amount_sek_minor::text,
          trim_scale(entry.fx_rate)::text AS fx_rate, to_char(entry.fx_rate_date, 'YYYY-MM-DD') AS fx_rate_date,
          entry.fx_source, entry.source_system, entry.source_reference, entry.reverses_entry_id,
          CASE WHEN reconciliation.statement_match THEN 'statement'
               WHEN reconciliation.entry_id IS NOT NULL THEN 'supporting' END AS reconciliation_basis,
          reconciliation.evidence_system, reconciliation.evidence_reference, reconciliation.qualifying_revenue::text
        FROM empire_core.financial_ledger_entries AS entry
        LEFT JOIN empire_core.ledger_effective_reconciliations AS reconciliation USING (entry_id)
        CROSS JOIN bounds
        WHERE (entry.recognized_on >= month AND entry.recognized_on < next_month)
           OR (entry.settled_on >= month AND entry.settled_on < next_month)
      )
      SELECT (SELECT coalesce(jsonb_agg(entries ORDER BY recognized_on, entry_id), '[]'::jsonb) FROM entries)
        AS entries FROM bounds WHERE month <= ${stockholmMonth}
    `, [`${month}-01`]);
    if (!result) return reply.code(400).send({ error: 'ledger_month_in_future' });
    const lines = result.entries.map((entry) => exportFields.map((field) =>
      csvCell(entry[field], field === 'amount_minor' || field === 'amount_sek_minor' || field === 'fx_rate')).join(','));
    return reply.type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="empire-ledger-${month}.csv"`)
      .send([exportFields.join(','), ...lines, ''].join('\r\n'));
  });
}

/** The break-even view the phone may read: no entries, accounts or evidence references. */
export async function readMobileLedger(pool: Pool) {
  const data = await loadReportData(pool, undefined);
  if (!data) throw new Error('The current ledger month is unavailable');
  const { month, current_streak, historical_best_streak, stable_break_even } = summarize(data);
  return {
    month: month.month, reconciliation_status: month.reconciliation_status,
    target_sek_minor: month.target_sek_minor, qualifying_profit_sek_minor: month.qualifying_profit_sek_minor,
    meets_target: month.meets_target, profit_after_subscription_sek_minor: month.profit_after_subscription_sek_minor,
    after_tax_profit_sek_minor: month.after_tax_profit_sek_minor,
    current_streak, historical_best_streak, stable_break_even,
  };
}
