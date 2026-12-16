import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverageView, liveLedgerFrom, liveTreasuryFrom, treasuryView } from './core-finance.ts';
import { parseSnapshot, serializeSnapshot } from './core-snapshot.ts';
import { buildExpiry } from './build-expiry.ts';

const kr = (value) => new Intl.NumberFormat('sv-SE', {
  style: 'currency', currency: 'SEK', minimumFractionDigits: 0, maximumFractionDigits: 2,
}).format(value);
const goalId = '11111111-1111-4111-8111-111111111111';
const ledger = {
  month: '2026-12', reconciliation_status: 'open', target_sek_minor: '90000', qualifying_profit_sek_minor: '34050',
  meets_target: false, profit_after_subscription_sek_minor: '-55950', after_tax_profit_sek_minor: null,
  current_streak: 0, historical_best_streak: 0, stable_break_even: false,
};
const treasury = {
  as_of: '2026-12-16', available_for_withdrawal_sek_minor: '0', blockers: [],
  cash_evidence_status: 'current', tax_evidence_status: 'current', unreconciled_journal_entries: 0,
  realized_profit_after_subscription_sek_minor: '3000000', eligible_after_tax_profit_sek_minor: '3000000',
  tax_provision_sek_minor: '0', protected_operating_reserves_sek_minor: '0', cumulative_withdrawals_sek_minor: '3000000',
  goals: [{ goal_id: goalId, name: 'New Mac mini', target_sek_minor: '3000000', withdrawn_sek_minor: '3000000',
    reserved_sek_minor: '0', remaining_sek_minor: '0', state: 'completed' }],
  withdrawals: [{ withdrawal_id: '22222222-2222-4222-8222-222222222222', occurred_on: '2026-12-16',
    amount_sek_minor: '3000000', goal_id: goalId, reverses_withdrawal_id: null }],
};
const live = (field, value) => ({ captured_at: '2026-12-16T08:00:00.000Z', [field]: value });

test('renders Core’s break-even month without recalculating it', () => {
  const view = coverageView(liveLedgerFrom(live('ledger', ledger)).ledger);
  assert.equal(view.title, 'Subscription coverage · December 2026');
  assert.equal(view.qualifying, kr(340.5));
  assert.equal(view.progress, 37);
  assert.equal(view.afterSubscription, `−${kr(559.5)}`);
  assert.match(view.afterTax, /Unavailable/);
  assert.equal(view.streak, '0 of 3');
  assert.equal(coverageView({ ...ledger, qualifying_profit_sek_minor: '-5000' }).progress, 0);
  assert.equal(coverageView({ ...ledger, qualifying_profit_sek_minor: '200000', current_streak: 4,
    stable_break_even: true }).streak, '3 of 3 · Stable');
});

test('shows the 30,000 SEK withdrawal fixture as zero available and a completed goal', () => {
  const view = treasuryView(liveTreasuryFrom(live('treasury', treasury)).treasury);
  assert.equal(view.available, kr(0));
  assert.equal(view.verified, true);
  assert.equal(view.lifetimeProfit, kr(30000));
  assert.equal(view.withdrawn, kr(30000));
  assert.deepEqual(view.goals.map(({ name, state }) => [name, state]), [['New Mac mini', 'Completed']]);
  assert.deepEqual(view.withdrawals.map(({ label, amount }) => [label, amount]), [['New Mac mini', kr(30000)]]);
});

test('never shows a withheld balance as spendable', () => {
  const blocked = { ...treasury, available_for_withdrawal_sek_minor: null,
    blockers: ['cash_evidence_missing', 'tax_evidence_missing'], cash_evidence_status: 'missing',
    tax_evidence_status: 'missing', eligible_after_tax_profit_sek_minor: null, tax_provision_sek_minor: null,
    protected_operating_reserves_sek_minor: null,
    goals: [{ ...treasury.goals[0], reserved_sek_minor: null, remaining_sek_minor: null, state: 'saving',
      withdrawn_sek_minor: '0' }], withdrawals: [] };
  const view = treasuryView(liveTreasuryFrom(live('treasury', blocked)).treasury);
  assert.equal(view.available, 'Not verified');
  assert.equal(view.verified, false);
  assert.equal(view.blockers.length, 2);
  assert.match(view.goals[0].detail, /Savings not verified/);
  for (const inconsistent of [
    { ...blocked, available_for_withdrawal_sek_minor: '100' },
    { ...treasury, available_for_withdrawal_sek_minor: null },
    { ...treasury, blockers: ['unknown'] },
    { ...treasury, available_for_withdrawal_sek_minor: '-1' },
    { ...treasury, withdrawals: Array(21).fill(treasury.withdrawals[0]) },
  ]) {
    assert.throws(() => liveTreasuryFrom(live('treasury', inconsistent)));
  }
  assert.throws(() => liveLedgerFrom(live('ledger', { ...ledger, qualifying_profit_sek_minor: '1.5' })));
  assert.throws(() => liveLedgerFrom({ ledger }));
});

test('saves ledger and Treasury for offline relaunch without extra fields', () => {
  const origin = 'https://mac.example.ts.net';
  const dashboard = { captured_at: '2026-12-16T08:00:00.000Z', core_status: 'reachable', projects: [] };
  const withExtra = { ...treasury, withdrawals: [{ ...treasury.withdrawals[0], source_account_reference: 'bank-1' }] };
  const saved = serializeSnapshot({ origin, dashboard, ledger: live('ledger', ledger), treasury: live('treasury', withExtra) });
  assert.equal(saved.includes('bank-1'), false);
  const restored = parseSnapshot(saved, (value) => value);
  assert.deepEqual(restored.ledger, live('ledger', ledger));
  assert.deepEqual(restored.treasury, live('treasury', treasury));
  const v2 = JSON.stringify({ version: 2, origin, dashboard, life: null, ledger: live('ledger', ledger) });
  assert.equal(parseSnapshot(v2, (value) => value).ledger, undefined);
});

test('estimates the TestFlight expiry from the archive time', () => {
  const archived = '2026-12-16T09:00:00.000Z';
  const at = (days) => Date.parse(archived) + days * 86_400_000;
  assert.equal(buildExpiry(null, null, at(0)), undefined);
  assert.equal(buildExpiry('invalid', '10', at(0)), undefined);
  const fresh = buildExpiry(archived, '10', at(1));
  assert.equal(fresh.daysLeft, 89);
  assert.equal(fresh.warn, false);
  assert.equal(fresh.expiresOn, new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/Stockholm' })
    .format(new Date(at(90))));
  const soon = buildExpiry(archived, '10', at(76));
  assert.equal(soon.daysLeft, 14);
  assert.equal(soon.warn, true);
  assert.match(soon.message, /^Build 10 expires in TestFlight about .+, in 14 days\./);
  assert.match(buildExpiry(archived, '10', at(90)).message, /reached TestFlight’s 90-day limit/);
});
