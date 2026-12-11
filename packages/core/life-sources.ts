import type { PoolClient } from 'pg';
import { realizedProfitCategories, subscriptionCharge } from './ledger-profit.ts';
import { allocatedShare, loadLedgerHistory, monthName, monthNumber } from './ledger-report.ts';
import { listTreasuryGoals } from './treasury-goals.ts';

type LedgerRow = {
  project_id: string | null;
  category: string;
  amount: string;
  recognized_on: string;
  settled_on: string | null;
  recorded_at: string;
  statement_match: boolean;
  qualifies: boolean;
  cancelled: boolean;
};

type WithdrawalRow = {
  goal_id: string | null;
  amount: string;
  occurred_on: string;
  recorded_at: string;
};

type Snapshot = { as_of: string; evaluated_at: string };
type Month = { qualifying: bigint; shared: bigint; projects: Map<string, { profit: bigint; shared: bigint }> };
const operatingCosts = new Set(['refund', 'fee', 'direct_cost', 'api_spend']);

export async function loadLifeSources(client: PoolClient) {
  const { rows: [clock] } = await client.query<{ as_of: string; evaluated_at: string }>(`
    SELECT to_char(statement_timestamp() AT TIME ZONE 'Europe/Stockholm', 'YYYY-MM-DD') AS as_of,
      to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS evaluated_at
  `);
  const ledger = await loadLedgerHistory(client);
  const { rows: entries } = await client.query<LedgerRow>(`
    SELECT entry.project_id, entry.category, entry.amount_sek_minor::text AS amount,
      to_char(entry.recognized_on, 'YYYY-MM-DD') AS recognized_on, to_char(entry.settled_on, 'YYYY-MM-DD') AS settled_on,
      to_char(entry.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at,
      coalesce(review.statement_match, false) AS statement_match,
      coalesce(review.qualifying_revenue, false) AS qualifies,
      EXISTS (
        SELECT 1 FROM empire_core.financial_ledger_entries AS correction
        LEFT JOIN empire_core.ledger_effective_reconciliations AS reviewed ON reviewed.entry_id = correction.entry_id
        WHERE correction.reverses_entry_id = entry.entry_id AND correction.recognized_on <= $1
          AND (entry.amount_sek_minor >= 0 OR reviewed.entry_id IS NOT NULL)
      ) AS cancelled
    FROM empire_core.financial_ledger_entries AS entry
    LEFT JOIN empire_core.ledger_effective_reconciliations AS review ON review.entry_id = entry.entry_id
    WHERE entry.category <> 'gambling_pl' AND entry.category IN (${realizedProfitCategories}, 'ai_subscription')
      AND entry.recognized_on <= $1 AND entry.reverses_entry_id IS NULL
    ORDER BY entry.recognized_on
  `, [clock.as_of]);
  const { rows: withdrawals } = await client.query<WithdrawalRow>(`
    SELECT original.goal_id, original.amount_sek_minor::text AS amount,
      to_char(original.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at,
      to_char(original.occurred_on, 'YYYY-MM-DD') AS occurred_on
    FROM empire_core.treasury_withdrawals AS original
    WHERE original.reverses_withdrawal_id IS NULL AND original.occurred_on <= $1 AND NOT EXISTS (
      SELECT 1 FROM empire_core.treasury_withdrawals AS correction
      WHERE correction.reverses_withdrawal_id = original.withdrawal_id AND correction.occurred_on <= $1
    )
  `, [clock.as_of]);
  const goals = await listTreasuryGoals(client, null);
  const closed = new Set(ledger.months.filter((month) => month.reconciliation_status === 'closed').map(({ month }) => month));
  return {
    current: { as_of: clock.as_of, evaluated_at: clock.evaluated_at },
    latestMonth: monthName(monthNumber(clock.as_of.slice(0, 7)) - 1),
    entries: entries.map((entry) => ({ ...entry, value: BigInt(entry.amount) })),
    withdrawals: withdrawals.map((entry) => ({ ...entry, value: BigInt(entry.amount) })),
    goals: goals.map((goal) => ({ id: goal.goal_id, target: BigInt(goal.target_sek_minor) })),
    closed,
    firstClosed: ledger.months.find((month) => month.close !== null)?.month,
    policyFor: ledger.policyFor,
  };
}

export type LifeSources = Awaited<ReturnType<typeof loadLifeSources>>;
function withinSnapshot(date: string, recordedAt: string, basis: Snapshot) {
  return date < basis.as_of || (date === basis.as_of && recordedAt <= basis.evaluated_at);
}

export function lifeMetrics(sources: LifeSources, basis: Snapshot) {
  const endMonth = basis.as_of.slice(0, 7);
  let firstMonth = sources.firstClosed;
  let wealth = 0n;
  const months = new Map<string, Month>();
  const subscription = new Map<string, bigint>();

  for (const entry of sources.entries) {
    if (!withinSnapshot(entry.recognized_on, entry.recorded_at, basis)) continue;
    const month = entry.recognized_on.slice(0, 7);
    if (!firstMonth || month < firstMonth) firstMonth = month;
    if (entry.cancelled) continue;
    const verified = entry.statement_match && entry.settled_on !== null && entry.settled_on <= basis.as_of;
    if (entry.value > 0n && !verified) continue;
    if (entry.category === 'ai_subscription') {
      subscription.set(month, (subscription.get(month) ?? 0n) + entry.value);
      continue;
    }
    wealth += entry.value;

    const shared = entry.category === 'shared_infrastructure';
    const qualifying = entry.category === 'revenue' && entry.qualifies && verified;
    if (!shared && !qualifying && !operatingCosts.has(entry.category)) continue;

    const financials = months.get(month) ?? { qualifying: 0n, shared: 0n, projects: new Map() };
    if (shared) financials.shared += entry.value;
    else financials.qualifying += entry.value;
    if (entry.project_id) {
      const project = financials.projects.get(entry.project_id) ?? { profit: 0n, shared: 0n };
      if (shared) project.shared += entry.value;
      else project.profit += entry.value;
      financials.projects.set(entry.project_id, project);
    }
    months.set(month, financials);
  }

  if (firstMonth) {
    for (let month = monthNumber(firstMonth); month <= monthNumber(endMonth); month += 1) {
      const name = monthName(month);
      wealth -= subscriptionCharge(subscription.get(name)?.toString() ?? null, sources.policyFor(name).subscription_sek_minor);
    }
  }

  const income = new Map<string, bigint>();
  const profitableProjects = new Map<string, bigint>();
  for (const [month, stats] of months) {
    const bps = sources.policyFor(month).qualifying_shared_cost_bps;
    income.set(month, stats.qualifying + allocatedShare(stats.shared, bps));
    const profitable = [...stats.projects.values()].filter((row) => row.profit + allocatedShare(row.shared, bps) > 0n);
    profitableProjects.set(month, BigInt(profitable.length));
  }

  let withdrawals = 0n;
  const goalWithdrawals = new Map<string, bigint>();
  for (const row of sources.withdrawals) {
    if (!withinSnapshot(row.occurred_on, row.recorded_at, basis)) continue;
    withdrawals += row.value;
    if (row.goal_id) goalWithdrawals.set(row.goal_id, (goalWithdrawals.get(row.goal_id) ?? 0n) + row.value);
  }
  return { wealth, income, profitableProjects, withdrawals, goalWithdrawals };
}

export type LifeMetrics = ReturnType<typeof lifeMetrics>;

export function qualifyingStreak(
  metrics: LifeMetrics, month: string, threshold: bigint, closed: ReadonlySet<string> | null, limit = Infinity,
) {
  const end = monthNumber(month);
  let count = 0;
  while (count < limit) {
    const name = monthName(end - count);
    if ((closed && !closed.has(name)) || (metrics.income.get(name) ?? 0n) < threshold) break;
    count += 1;
  }
  return count;
}
