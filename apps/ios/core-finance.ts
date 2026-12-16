import { sekMinor } from './life.ts';

// Core computes every figure. The app only checks the shape and formats what Core returned.
export type MobileLedger = {
  month: string;
  reconciliation_status: 'open' | 'pending' | 'reopened' | 'closed';
  target_sek_minor: string;
  qualifying_profit_sek_minor: string;
  meets_target: boolean;
  profit_after_subscription_sek_minor: string;
  after_tax_profit_sek_minor: string | null;
  current_streak: number;
  historical_best_streak: number;
  stable_break_even: boolean;
};
type GoalState = 'saving' | 'funded' | 'withdrawn' | 'completed';
type EvidenceStatus = 'current' | 'stale' | 'missing';
export type MobileGoal = {
  goal_id: string; name: string; target_sek_minor: string; withdrawn_sek_minor: string;
  reserved_sek_minor: string | null; remaining_sek_minor: string | null; state: GoalState;
};
export type MobileWithdrawal = {
  withdrawal_id: string; occurred_on: string; amount_sek_minor: string;
  goal_id: string | null; reverses_withdrawal_id: string | null;
};
export type MobileTreasury = {
  as_of: string;
  available_for_withdrawal_sek_minor: string | null;
  blockers: string[];
  cash_evidence_status: EvidenceStatus;
  tax_evidence_status: EvidenceStatus;
  unreconciled_journal_entries: number;
  realized_profit_after_subscription_sek_minor: string;
  eligible_after_tax_profit_sek_minor: string | null;
  tax_provision_sek_minor: string | null;
  protected_operating_reserves_sek_minor: string | null;
  cumulative_withdrawals_sek_minor: string;
  goals: MobileGoal[];
  withdrawals: MobileWithdrawal[];
};
export type LiveLedger = { captured_at: string; ledger: MobileLedger };
export type LiveTreasury = { captured_at: string; treasury: MobileTreasury };

const integer = /^-?(?:0|[1-9][0-9]{0,19})$/;
const natural = /^(?:0|[1-9][0-9]{0,19})$/;
const month = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/;
const day = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const is = (pattern: RegExp) => (value: unknown): value is string => typeof value === 'string' && pattern.test(value);
const nullable = (check: (value: unknown) => boolean) => (value: unknown) => value === null || check(value);
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const oneOf = (...values: string[]) => (value: unknown) => values.includes(value as string);
const time = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const blockerCodes = ['cash_evidence_missing', 'tax_evidence_missing', 'evidence_stale', 'journal_reconciliation_incomplete'];

function pick<T>(value: unknown, fields: Record<keyof T, (item: unknown) => boolean>, what: string): T {
  const data = value as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') throw new Error(`Core returned an invalid ${what}.`);
  const result: Record<string, unknown> = {};
  for (const [field, check] of Object.entries(fields) as [string, (item: unknown) => boolean][]) {
    if (!check(data[field])) throw new Error(`Core returned an invalid ${what}.`);
    result[field] = data[field];
  }
  return result as T;
}

export function ledgerFrom(value: unknown): MobileLedger {
  return pick<MobileLedger>(value, {
    month: is(month), reconciliation_status: oneOf('open', 'pending', 'reopened', 'closed'),
    target_sek_minor: is(natural), qualifying_profit_sek_minor: is(integer),
    meets_target: (item) => typeof item === 'boolean', profit_after_subscription_sek_minor: is(integer),
    after_tax_profit_sek_minor: nullable(is(integer)), current_streak: count, historical_best_streak: count,
    stable_break_even: (item) => typeof item === 'boolean',
  }, 'ledger summary');
}

export function treasuryFrom(value: unknown): MobileTreasury {
  const data = value as Record<string, unknown> | null;
  const base = pick<Omit<MobileTreasury, 'goals' | 'withdrawals'>>(value, {
    as_of: is(day), available_for_withdrawal_sek_minor: nullable(is(natural)),
    blockers: (item) => Array.isArray(item) && item.every((code) => blockerCodes.includes(code)),
    cash_evidence_status: oneOf('current', 'stale', 'missing'), tax_evidence_status: oneOf('current', 'stale', 'missing'),
    unreconciled_journal_entries: count, realized_profit_after_subscription_sek_minor: is(integer),
    eligible_after_tax_profit_sek_minor: nullable(is(integer)), tax_provision_sek_minor: nullable(is(natural)),
    protected_operating_reserves_sek_minor: nullable(is(natural)), cumulative_withdrawals_sek_minor: is(natural),
  }, 'Treasury view');
  if (!Array.isArray(data?.goals) || !Array.isArray(data?.withdrawals) || data.withdrawals.length > 20) {
    throw new Error('Core returned an invalid Treasury view.');
  }
  // Core withholds the balance exactly when it reports a blocker; anything else is not shown as spendable.
  if ((base.available_for_withdrawal_sek_minor === null) !== (base.blockers.length > 0)) {
    throw new Error('Core returned an inconsistent Treasury view.');
  }
  const goals = data.goals.map((goal) => pick<MobileGoal>(goal, {
    goal_id: is(uuid), name: (item) => typeof item === 'string' && item.length > 0, target_sek_minor: is(natural),
    withdrawn_sek_minor: is(natural), reserved_sek_minor: nullable(is(natural)),
    remaining_sek_minor: nullable(is(natural)), state: oneOf('saving', 'funded', 'withdrawn', 'completed'),
  }, 'reward goal'));
  const withdrawals = data.withdrawals.map((item) => pick<MobileWithdrawal>(item, {
    withdrawal_id: is(uuid), occurred_on: is(day), amount_sek_minor: is(integer),
    goal_id: nullable(is(uuid)), reverses_withdrawal_id: nullable(is(uuid)),
  }, 'withdrawal'));
  return { ...base, goals, withdrawals };
}

const captured = <T>(value: unknown, field: string, parse: (item: unknown) => T, what: string) => {
  const data = value as Record<string, unknown> | null;
  if (!data || !time(data.captured_at)) throw new Error(`Core returned an invalid ${what} response.`);
  return { captured_at: data.captured_at, [field]: parse(data[field]) };
};
export const liveLedgerFrom = (value: unknown) => captured(value, 'ledger', ledgerFrom, 'ledger') as LiveLedger;
export const liveTreasuryFrom = (value: unknown) => captured(value, 'treasury', treasuryFrom, 'Treasury') as LiveTreasury;

const monthTitle = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const statusLabel = { open: 'Open', pending: 'Awaiting reconciliation', reopened: 'Reopened', closed: 'Closed' };

/** The Overview break-even panel. Progress is floored and kept between 0 and 100. */
export function coverageView(ledger: MobileLedger) {
  const target = BigInt(ledger.target_sek_minor);
  const qualifying = BigInt(ledger.qualifying_profit_sek_minor);
  const raw = target === 0n ? 100n : qualifying * 100n / target;
  return {
    title: `Subscription coverage · ${monthTitle.format(new Date(`${ledger.month}-01T00:00:00Z`))}`,
    qualifying: sekMinor(ledger.qualifying_profit_sek_minor),
    progress: Number(raw < 0n ? 0n : raw > 100n ? 100n : raw),
    target: sekMinor(ledger.target_sek_minor),
    afterSubscription: sekMinor(ledger.profit_after_subscription_sek_minor),
    afterTax: ledger.after_tax_profit_sek_minor === null ? 'Unavailable until the month closes with tax' :
      sekMinor(ledger.after_tax_profit_sek_minor),
    status: statusLabel[ledger.reconciliation_status],
    streak: `${Math.min(ledger.current_streak, 3)} of 3${ledger.stable_break_even ? ' · Stable' : ''}`,
  };
}

const blockerText: Record<string, string> = {
  cash_evidence_missing: 'No reviewed cash evidence yet.',
  tax_evidence_missing: 'No tax assessment recorded yet.',
  evidence_stale: 'Cash or tax evidence is out of date.',
  journal_reconciliation_incomplete: 'Some journal entries are not reconciled.',
};
const goalState = { saving: 'Saving', funded: 'Funded', withdrawn: 'Partly withdrawn', completed: 'Completed' };

export function treasuryView(treasury: MobileTreasury) {
  const available = treasury.available_for_withdrawal_sek_minor;
  return {
    available: available === null ? 'Not verified' : sekMinor(available),
    verified: available !== null,
    blockers: treasury.blockers.map((code) => blockerText[code]),
    lifetimeProfit: sekMinor(treasury.realized_profit_after_subscription_sek_minor),
    afterTax: treasury.eligible_after_tax_profit_sek_minor === null ? 'Unavailable' :
      sekMinor(treasury.eligible_after_tax_profit_sek_minor),
    reserves: treasury.protected_operating_reserves_sek_minor === null ? 'Not reviewed' :
      sekMinor(treasury.protected_operating_reserves_sek_minor),
    taxProvision: treasury.tax_provision_sek_minor === null ? 'Unavailable' : sekMinor(treasury.tax_provision_sek_minor),
    withdrawn: sekMinor(treasury.cumulative_withdrawals_sek_minor),
    goals: treasury.goals.map((goal) => ({
      id: goal.goal_id, name: goal.name, target: sekMinor(goal.target_sek_minor), state: goalState[goal.state],
      detail: goal.reserved_sek_minor === null
        ? `${sekMinor(goal.withdrawn_sek_minor)} withdrawn · Savings not verified`
        : `${sekMinor(goal.reserved_sek_minor)} reserved · ${sekMinor(goal.withdrawn_sek_minor)} withdrawn` +
          (goal.remaining_sek_minor === null ? '' : ` · ${sekMinor(goal.remaining_sek_minor)} to go`),
    })),
    withdrawals: treasury.withdrawals.map((item) => ({
      id: item.withdrawal_id, day: item.occurred_on, amount: sekMinor(item.amount_sek_minor),
      label: item.reverses_withdrawal_id ? 'Reversal' :
        treasury.goals.find(({ goal_id }) => goal_id === item.goal_id)?.name ?? 'Personal withdrawal',
    })),
  };
}
