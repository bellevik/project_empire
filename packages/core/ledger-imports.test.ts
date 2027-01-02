import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import {
  hasCents, parseAmount, parseDate, parseDelimited, parseReport, stableUuid, toSek,
} from './ledger-import-formats.ts';
import { migrate } from './migrate.ts';

// Every report here is synthetic (see fixtures/ledger-imports/README.md).
const fixture = (name: string) => readFileSync(new URL(`./fixtures/ledger-imports/${name}`, import.meta.url), 'utf8');

test('payout reports parse strictly and say what is wrong (P22-04)', async (t) => {
  await t.test('reads money, dates and delimited text', () => {
    assert.deepEqual(parseAmount('1,204.50'), { minor: 120450n, currency: undefined });
    assert.deepEqual(parseAmount('1 204,50 kr'), { minor: 120450n, currency: undefined });
    assert.deepEqual(parseAmount('SEK 842'), { minor: 84200n, currency: 'SEK' });
    assert.deepEqual(parseAmount('(12.30)'), { minor: -1230n, currency: undefined });
    assert.deepEqual(parseAmount('−5.5'), { minor: -550n, currency: undefined });
    assert.deepEqual(parseAmount('$1,000,000.00'), { minor: 100000000n, currency: undefined });
    for (const bad of ['', 'abc', '1.234', '12.345', '1,2,3', '--1']) assert.equal(parseAmount(bad), undefined, bad);

    assert.equal(parseDate('2027-02-03'), '2027-02-03');
    assert.equal(parseDate('Feb 3, 2027'), '2027-02-03');
    assert.equal(parseDate('2/3/2027'), '2027-02-03');
    for (const bad of ['2027-02-30', '13/1/2027', '3 Feb 2027', '1999-01-01']) assert.equal(parseDate(bad), undefined, bad);

    assert.deepEqual(parseDelimited('﻿a\tb\n"x\ty"\t2\r\n'), [['a', 'b'], ['x\ty', '2']]);
    assert.deepEqual(parseDelimited('a;b\n"1,5";"say ""hi"""\n'), [['a', 'b'], ['1,5', 'say "hi"']]);

    assert.equal(toSek(12000n, '10.4821'), 125785n);
    assert.equal(toSek(-12000n, '10.4821'), -125785n);
    assert.equal(toSek(1n, '0.5'), 1n);
    assert.equal(toSek(-1n, '0.5'), -1n);
    assert.equal(hasCents('SEK'), true);
    assert.equal(hasCents('JPY'), false);
    assert.equal(stableUuid('a', 'b'), stableUuid('a', 'b'));
    assert.notEqual(stableUuid('a', 'b'), stableUuid('ab', ''));
    assert.match(stableUuid('x'), /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  await t.test('an App Store summary gives one payout per region', () => {
    const result = parseReport({ format: 'app-store', report: fixture('app-store-2027-01.csv'), period: '2027-01', paid_on: '2027-03-04' });
    assert.ok(result.ok);
    assert.equal(result.source_system, 'app-store');
    assert.deepEqual(result.rows.map((row) => [row.reference, row.amount_minor, row.currency, row.recognized_on, row.settled_on]), [
      ['payment:2027-01:Americas (USD)', '30084', 'SEK', '2027-01-31', '2027-03-04'],
      ['payment:2027-01:Euro-Zone (EUR)', '17255', 'SEK', '2027-01-31', '2027-03-04'],
      ['payment:2027-01:Sweden (SEK)', '6300', 'SEK', '2027-01-31', '2027-03-04'],
    ]);
    assert.deepEqual(result.skipped.map((row) => row.reason), ['zero amount', 'total or empty region']);
    assert.deepEqual(parseReport({ format: 'app-store', report: fixture('app-store-2027-01.csv'), paid_on: '2027-03-04' }),
      { ok: false, error: 'import_period_required' });
    assert.deepEqual(parseReport({ format: 'app-store', report: fixture('app-store-2027-01.csv'), period: '2027-01' }),
      { ok: false, error: 'import_paid_on_required' });
  });

  await t.test('an ad payment history keeps payments and skips earnings', () => {
    const result = parseReport({ format: 'ad-payments', source: 'admob', report: fixture('ad-payments-2027-q1.csv') });
    assert.ok(result.ok);
    assert.deepEqual(result.rows.map((row) => [row.reference, row.amount_minor, row.settled_on]), [
      ['payment:2027-01-21:1,204.50:SEK', '120450', '2027-01-21'],
      ['payment:2027-02-22:842.00:SEK', '84200', '2027-02-22'],
    ]);
    assert.deepEqual(result.skipped, [{ line: 3, reason: 'not a payment: Earnings' }]);
    assert.deepEqual(parseReport({ format: 'ad-payments', report: fixture('ad-payments-2027-q1.csv') }),
      { ok: false, error: 'import_source_required' });
  });

  await t.test('refuses what it cannot read instead of guessing', () => {
    const payouts = (report: string, extra = {}) => parseReport({ format: 'payouts', source: 'store', report, ...extra });
    const missing = payouts('date,amount\n2027-01-01,5\n');
    assert.equal(missing.ok, false);
    assert.equal(!missing.ok && missing.error, 'import_columns_missing');
    assert.deepEqual(!missing.ok && (missing.detail as { missing: string[] }).missing, ['paid_on', 'currency', 'reference']);

    const header = 'paid_on,amount,currency,reference\n';
    assert.equal((payouts(`${header}2027-01-01,5,JPY,a\n`) as { error: string }).error, 'import_currency_unsupported');
    assert.equal((payouts(`${header}2027-01-01,5.123,SEK,a\n`) as { error: string }).error, 'import_amount_invalid');
    assert.equal((payouts(`${header}2027-01-01,5,SEK,a\n2027-01-02,6,SEK,a\n`) as { error: string }).error, 'import_reference_repeated');
    assert.equal((payouts(`${header}2027-01-01,0,SEK,a\n`) as { error: string }).error, 'import_no_payouts');
    assert.equal((payouts(header) as { error: string }).error, 'import_report_empty');
    assert.equal(parseReport({ format: 'payouts', source: 'Bad Source', report: header }).ok, false);

    const usd = fixture('payouts-usd.csv');
    assert.deepEqual(payouts(usd), {
      ok: false, error: 'import_fx_rate_missing', detail: { needed: [{ currency: 'USD', date: '2027-02-15' }], window_days: 7 },
    });
    // A rate more than 7 days old, or dated after the payout, does not count.
    const stale = [
      { currency: 'USD', rate: '10', rate_date: '2027-02-07', source_reference: 'old' },
      { currency: 'USD', rate: '10', rate_date: '2027-02-16', source_reference: 'later' },
    ];
    assert.equal((payouts(usd, { fx_rates: stale }) as { error: string }).error, 'import_fx_rate_missing');
    const converted = payouts(usd, { fx_rates: [...stale, { currency: 'USD', rate: '10.4821', rate_date: '2027-02-12', source_reference: 'riksbank:2027-02-12' }] });
    assert.ok(converted.ok);
    assert.deepEqual(converted.rows[0].fx, { rate: '10.4821', rate_date: '2027-02-12', source_reference: 'riksbank:2027-02-12' });
    assert.equal(converted.rows[0].amount_sek_minor, '125785');
    assert.equal(converted.rows[0].recognized_on, '2027-01-31');
    const padded = payouts(usd, { fx_rates: [{ currency: 'USD', rate: '010.48210', rate_date: '2027-02-12', source_reference: 'r' }] });
    assert.ok(padded.ok);
    assert.equal(padded.rows[0].fx?.rate, '10.4821');
    assert.equal((payouts(usd, { fx_rates: [{ currency: 'USD', rate: '0.000', rate_date: '2027-02-12', source_reference: 'r' }] }) as { error: string }).error,
      'import_fx_rate_invalid');
  });
});

test('Core imports payout reports without double counting (P22-04)', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  let created = false;
  t.after(async () => {
    try {
      await core.close();
      if (created) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await migrate(testConfig);

  const operator = { authorization: `Bearer ${token}` };
  const post = (url: string, payload: object) => core.inject({ method: 'POST', url, headers: operator, payload });
  const count = async (table: string) =>
    (await pool.query(`SELECT count(*)::int AS n FROM empire_core.${table}`)).rows[0].n as number;
  assert.equal((await post('/v1/projects/registrations', {
    change_id: randomUUID(), id: 'pour-tones', name: 'Pour Tones', kind: 'game',
  })).statusCode, 201);

  const appStore = { project_id: 'pour-tones', format: 'app-store', report: fixture('app-store-2027-01.csv'), period: '2027-01', paid_on: '2027-03-04' };
  const adsText = (report: string) => ({ project_id: 'pour-tones', format: 'ad-payments', source: 'admob', report });
  const ads = (name: string) => adsText(fixture(name));

  await t.test('a preview writes nothing and the import records each payout with its evidence', async () => {
    const preview = await post('/v1/ledger/imports/preview', appStore);
    assert.equal(preview.statusCode, 200);
    assert.deepEqual(preview.json().totals, { new: 3, already_recorded: 0, conflicts: 0, new_sek_minor: '53639' });
    assert.equal(await count('ledger_entries'), 0);

    const importId = randomUUID();
    const recorded = await post('/v1/ledger/imports', { import_id: importId, ...appStore });
    assert.equal(recorded.statusCode, 201);
    const receipt = recorded.json();
    assert.equal(receipt.source, 'operator');
    assert.deepEqual(receipt.totals, preview.json().totals);
    assert.deepEqual(receipt.entries.map((row: { entry_id: string }) => row.entry_id),
      preview.json().rows.map((row: { entry_id: string }) => row.entry_id));
    assert.equal(await count('ledger_entries'), 3);

    const { rows: evidence } = await pool.query(`
      SELECT e.source_system, e.category, r.evidence_system, r.qualifying_revenue, r.statement_match
      FROM empire_core.ledger_entries AS e JOIN empire_core.ledger_reconciliations AS r USING (entry_id)`);
    assert.equal(evidence.length, 3);
    for (const row of evidence) {
      assert.deepEqual(row, { source_system: 'app-store', category: 'revenue', evidence_system: 'import.app-store', qualifying_revenue: true, statement_match: false });
    }
    const { rows: audit } = await pool.query(`
      SELECT action, actor, provenance, count(*)::int AS n FROM empire_core.audit_events
      WHERE action LIKE 'ledger.%' GROUP BY 1, 2, 3 ORDER BY 1`);
    assert.deepEqual(audit, [
      { action: 'ledger.entry.recorded', actor: 'local-operator', provenance: 'core-ledger-import', n: 3 },
      { action: 'ledger.import.recorded', actor: 'local-operator', provenance: 'core-ledger-import', n: 1 },
    ]);

    // The ledger's own summary counts the imported payouts as reconciled qualifying revenue in the recognition month.
    const summary = await core.inject({ url: '/v1/ledger/summary?month=2027-01', headers: operator });
    assert.equal(summary.statusCode, 200, summary.body);
    assert.equal(summary.json().month.qualifying_profit_sek_minor, '53639');
    assert.equal(summary.json().month.unreconciled_entries, 0);

    // A retry with the same ID replays the receipt; the same ID for other input is refused.
    const replay = await post('/v1/ledger/imports', { import_id: importId, ...appStore });
    assert.equal(replay.statusCode, 200);
    assert.deepEqual(replay.json(), receipt);
    assert.equal((await post('/v1/ledger/imports', { import_id: importId, ...appStore, paid_on: '2027-03-05' })).json().error,
      'import_id_conflict');

    // The same report under a new import ID records nothing new.
    const again = await post('/v1/ledger/imports', { import_id: randomUUID(), ...appStore });
    assert.equal(again.statusCode, 201);
    assert.deepEqual(again.json().totals, { new: 0, already_recorded: 3, conflicts: 0, new_sek_minor: '0' });
    assert.equal(await count('ledger_entries'), 3);
  });

  await t.test('overlapping reports record only the payouts that are new', async () => {
    assert.equal((await post('/v1/ledger/imports', { import_id: randomUUID(), ...ads('ad-payments-2027-q1.csv') })).statusCode, 201);
    const overlap = await post('/v1/ledger/imports/preview', ads('ad-payments-2027-overlap.csv'));
    assert.deepEqual(overlap.json().rows.map((row: { state: string }) => row.state), ['already_recorded', 'new']);
    const recorded = await post('/v1/ledger/imports', { import_id: randomUUID(), ...ads('ad-payments-2027-overlap.csv') });
    assert.deepEqual(recorded.json().totals, { new: 1, already_recorded: 1, conflicts: 0, new_sek_minor: '91325' });
    assert.equal(await count('ledger_entries'), 6);

    // Two imports of the same new report at once still record each payout once.
    const racing = { ...ads('ad-payments-2027-overlap.csv'), report: `${fixture('ad-payments-2027-overlap.csv')}"Apr 22, 2027",Payment,100.00,SEK\n` };
    const results = await Promise.all([1, 2].map(() => post('/v1/ledger/imports', { import_id: randomUUID(), ...racing })));
    assert.deepEqual(results.map((r) => r.statusCode), [201, 201]);
    assert.deepEqual(results.map((r) => r.json().totals.new).sort(), [0, 1]);
    assert.equal(await count('ledger_entries'), 7);
  });

  await t.test('a payout already recorded with another amount refuses the whole import', async () => {
    // Without a payment ID, the date and amount are the reference; with one, the same payment can differ in amount.
    const withIds = 'Date,Payment ID,Description,Amount,Currency\n"Jun 22, 2027",P-1,Payment,10.00,SEK\n';
    assert.equal((await post('/v1/ledger/imports', { import_id: randomUUID(), ...adsText(withIds) })).statusCode, 201);
    const before = await count('ledger_entries');
    const conflicting = `${withIds.replace('10.00', '11.00')}"Jul 22, 2027",P-2,Payment,20.00,SEK\n`;
    const preview = await post('/v1/ledger/imports/preview', adsText(conflicting));
    assert.deepEqual(preview.json().totals, { new: 1, already_recorded: 0, conflicts: 1, new_sek_minor: '2000' });
    const refused = await post('/v1/ledger/imports', { import_id: randomUUID(), ...adsText(conflicting) });
    assert.equal(refused.statusCode, 409);
    assert.deepEqual(refused.json(), { error: 'ledger_entry_conflict', detail: { line: 2, reference: 'payment:P-1' } });
    assert.equal(await count('ledger_entries'), before);
  });

  await t.test('converts foreign payouts with the rate given and stores it with the entry', async () => {
    const usd = { project_id: 'pour-tones', format: 'payouts', source: 'store', report: fixture('payouts-usd.csv') };
    assert.equal((await post('/v1/ledger/imports/preview', usd)).json().error, 'import_fx_rate_missing');
    const fx_rates = [{ currency: 'USD', rate: '10.4821', rate_date: '2027-02-12', source_reference: 'riksbank:2027-02-12' }];
    const recorded = await post('/v1/ledger/imports', { import_id: randomUUID(), ...usd, fx_rates });
    assert.equal(recorded.statusCode, 201);
    const { rows: [entry] } = await pool.query(`SELECT amount_minor::text, amount_sek_minor::text, trim_scale(fx_rate)::text AS rate
      FROM empire_core.ledger_entries WHERE source_system = 'store'`);
    assert.deepEqual(entry, { amount_minor: '12000', amount_sek_minor: '125785', rate: '10.4821' });
    assert.equal(recorded.json().entries[0].amount_sek_minor, entry.amount_sek_minor);
    // A retry with a trailing zero on the rate is the same payout.
    const retry = await post('/v1/ledger/imports', { import_id: randomUUID(), ...usd, fx_rates: [{ ...fx_rates[0], rate: '10.48210' }] });
    assert.deepEqual(retry.json().totals.already_recorded, 1);
  });

  await t.test('validates the caller and the project', async () => {
    assert.equal((await post('/v1/ledger/imports/preview', { ...appStore, project_id: 'missing' })).statusCode, 404);
    assert.equal((await post('/v1/ledger/imports', { import_id: randomUUID(), ...appStore, project_id: 'missing' })).statusCode, 404);
    assert.equal((await post('/v1/ledger/imports', { import_id: 'nope', ...appStore })).statusCode, 400);
    assert.equal((await post('/v1/ledger/imports/preview', { ...appStore, format: 'csv' })).statusCode, 400);
    assert.equal((await post('/v1/ledger/imports/preview', { ...appStore, report: 'x'.repeat(1048577) })).statusCode, 400);
    const anonymous = await core.inject({ method: 'POST', url: '/v1/ledger/imports/preview', payload: appStore });
    assert.equal(anonymous.statusCode, 401);
    // Imported money is history: removing the project now archives it.
    const removal = await core.inject({ url: '/v1/projects/pour-tones/removal', headers: operator });
    assert.equal(removal.json().outcome, 'archive');
    await assert.rejects(pool.query('DELETE FROM empire_core.ledger_imports'), /append-only/);
  });
});
