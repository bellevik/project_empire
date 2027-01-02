import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { readCoreToken } from './config.ts';
import { canonicalRate, parseAmount, parseDate, sha256, stableUuid } from './ledger-import-formats.ts';

// The Mac path for money (P22-04): import a payout report, or add one income or cost. Both use Core's routes with
// the operator token, so the phone (P05-07) gets the same parsing, deduplication and currency rules.
const usage = `Usage:
  ./money.sh import <project> app-store <file> --period <YYYY-MM> --paid-on <YYYY-MM-DD> [--fx ...] [--yes]
  ./money.sh import <project> ad-payments <file> --source <network, e.g. admob> [--fx ...] [--yes]
  ./money.sh import <project> payouts <file> --source <name> [--fx ...] [--yes]
  ./money.sh add <project> income|cost <amount> <currency> --date <YYYY-MM-DD> --note "<text>"
                 [--evidence "<where the proof is>"] [--fx ...]

  --fx CURRENCY:RATE_DATE:RATE:SOURCE   SEK per unit, e.g. --fx USD:2027-02-12:10.4821:riksbank-2027-02-12
                                        (for add, CURRENCY may be left out). Repeat for more currencies.`;
const origin = process.env.EMPIRE_CORE_URL ?? 'http://127.0.0.1:4310';
const token = readCoreToken();

async function core(path: string, body: object) {
  const response = await fetch(`${origin}${path}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  return { status: response.status, data };
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// Flags: --name value, repeatable for --fx; --yes stands alone.
const argv = process.argv.slice(2);
const args: string[] = [];
const flags: Record<string, string[]> = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--yes') flags.yes = ['yes'];
  else if (argv[i].startsWith('--')) (flags[argv[i].slice(2)] ??= []).push(argv[++i] ?? fail(usage));
  else args.push(argv[i]);
}
const one = (name: string) => flags[name]?.[0];
const [command, project, ...rest] = args;

const kr = (minor: string | bigint) => {
  const value = BigInt(minor);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return `${sign}${(abs / 100n).toLocaleString('sv-SE')},${(abs % 100n).toString().padStart(2, '0')}`;
};

function explain(error: string, detail: any) {
  switch (error) {
    case 'import_columns_missing':
      return `The report is missing the column(s) ${detail.missing.join(', ')}. Its header is: ${detail.header.join(' | ')}`;
    case 'import_fx_rate_missing':
      return `Payouts in another currency need an exchange rate dated on or up to ${detail.window_days} days before each payout:\n` +
        detail.needed.map((n: { currency: string; date: string }) => `  ${n.currency} paid on ${n.date}: add --fx ${n.currency}:<date>:<SEK per ${n.currency}>:<source>`).join('\n');
    case 'import_period_required': return 'App Store reports need --period YYYY-MM (the month the payment covers).';
    case 'import_paid_on_required': return 'App Store reports need --paid-on YYYY-MM-DD (the day the money reached the bank).';
    case 'import_source_required': return 'This format needs --source, the name of the network or store, e.g. --source admob.';
    case 'import_no_payouts': return 'The report has no payouts to record.';
    case 'project_not_found': return `Core has no project ${project}. Register it first with ./projects.sh add.`;
    default: return `${error}${detail ? ` ${JSON.stringify(detail)}` : ''}`;
  }
}

function fxRates() {
  return (flags.fx ?? []).map((value) => {
    const [currency, rate_date, rate, ...source] = value.split(':');
    if (!/^[A-Z]{3}$/.test(currency) || !parseDate(rate_date) || !/^\d+(\.\d+)?$/.test(rate ?? '') || !source.length) {
      fail(`--fx ${value} should look like USD:2027-02-12:10.4821:riksbank-2027-02-12`);
    }
    return { currency, rate_date, rate, source_reference: source.join(':') };
  });
}

if (command === 'import' && project && rest.length === 2) {
  const [format, file] = rest;
  let report: string;
  try { report = readFileSync(file, 'utf8'); } catch { fail(`Cannot read ${file}.`); }
  const options = {
    project_id: project, format, report,
    ...(one('source') ? { source: one('source') } : {}),
    ...(one('period') ? { period: one('period') } : {}),
    ...(one('paid-on') ? { paid_on: one('paid-on') } : {}),
    ...(flags.fx ? { fx_rates: fxRates() } : {}),
  };
  const { status, data } = await core('/v1/ledger/imports/preview', options).catch(() => fail('Core did not answer.'));
  if (status !== 200) fail(explain(data.error ?? `HTTP ${status}`, data.detail));

  console.log(`${data.rows.length} payout(s) in ${file} for ${project} (source ${data.source_system}):`);
  for (const row of data.rows) {
    const mark = row.state === 'new' ? 'new   ' : row.state === 'already_recorded' ? 'have  ' : 'DIFFER';
    const sek = row.currency === 'SEK' ? '' : ` = ${kr(row.amount_sek_minor)} SEK at ${row.fx.rate}`;
    console.log(`  ${mark} ${row.settled_on}  ${row.label}  ${kr(row.amount_minor)} ${row.currency}${sek}`);
  }
  for (const skip of data.skipped) console.log(`  skipped line ${skip.line}: ${skip.reason}`);
  const { totals } = data;
  if (totals.conflicts) {
    fail(`${totals.conflicts} payout(s) marked DIFFER are already in the ledger with other values. Nothing was imported. ` +
      'If the ledger is wrong, reverse the old entry first; if the report is wrong, get a corrected one.');
  }
  if (totals.new === 0) {
    console.log('Every payout is already in the ledger. Nothing to import.');
    process.exit(0);
  }
  console.log(`Import ${totals.new} new payout(s), ${kr(totals.new_sek_minor)} SEK; ${totals.already_recorded} already recorded.`);
  if (!flags.yes) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question('Import? [y/N] ');
    prompt.close();
    if (!/^y/i.test(answer)) fail('Cancelled. Nothing was imported.');
  }
  // The same file and options always give the same import ID, so running the command again cannot double count.
  const { report: _report, ...settings } = options;
  const importId = stableUuid('money-cli-import', sha256(report), JSON.stringify(settings));
  const result = await core('/v1/ledger/imports', { import_id: importId, ...options }).catch(() =>
    fail('Core did not answer. Run the same command again; it cannot double count.'));
  if (result.status === 201) console.log(`Imported ${result.data.totals.new} payout(s). Import ${importId}.`);
  else if (result.status === 200) console.log(`This exact import was already recorded (import ${importId}).`);
  else fail(explain(result.data.error ?? `HTTP ${result.status}`, result.data.detail));
} else if (command === 'add' && project && rest.length === 3 && (rest[0] === 'income' || rest[0] === 'cost')) {
  const [kind, amountText, currencyText] = rest;
  const currency = currencyText.toUpperCase();
  const date = parseDate(one('date') ?? '') ?? fail('Give --date YYYY-MM-DD, the day the money moved.');
  const note = one('note')?.trim() || fail('Give --note "<text>", what the money was for.');
  const amount = parseAmount(amountText);
  if (!amount || amount.minor <= 0n || amountText.trim().startsWith('-')) fail('Give the amount as a positive number, e.g. 149.50.');
  if (!/^[A-Z]{3}$/.test(currency)) fail(`${currencyText} is not a currency code such as SEK.`);
  let fx = null;
  if (currency !== 'SEK') {
    const value = one('fx') ?? fail(`Amounts in ${currency} need --fx <rate date>:<SEK per ${currency}>:<source>.`);
    const parts = value.split(':');
    const [rate_date, rate, ...source] = /^[A-Z]{3}$/.test(parts[0]) ? parts.slice(1) : parts;
    if (!parseDate(rate_date) || !/^\d+(\.\d+)?$/.test(rate ?? '') || !source.length) fail(`--fx ${value} should look like 2027-02-12:10.4821:riksbank-2027-02-12`);
    const canonical = canonicalRate(rate) ?? fail(`--fx rate ${rate} must be a positive number.`);
    fx = { rate: canonical, rate_date, source_reference: source.join(':') };
  }
  // The same command always gives the same entry, so a retry cannot double count. Change the note for a second one.
  const entryId = stableUuid('money-cli-add', project, kind, amount.minor.toString(), currency, date, note);
  const minor = kind === 'income' ? amount.minor : -amount.minor;
  const entry = {
    entry_id: entryId, project_id: project, category: kind === 'income' ? 'revenue' : 'direct_cost',
    amount_minor: minor.toString(), currency, recognized_on: date, settled_on: date,
    source_system: 'owner-entry', source_reference: `one-off:${entryId}:${note.slice(0, 200)}`, fx,
  };
  const { status, data } = await core('/v1/ledger/entries', entry).catch(() =>
    fail('Core did not answer. Run the same command again; it cannot double count.'));
  if (status === 404) fail(explain('project_not_found', undefined));
  if (status !== 201 && status !== 200) fail(`Core refused the entry (HTTP ${status}: ${data.error ?? 'unknown'}).`);
  const sek = currency === 'SEK' ? '' : ` (${kr(data.amount_sek_minor)} SEK)`;
  console.log(`${status === 201 ? 'Recorded' : 'Already recorded'}: ${kind} ${kr(minor)} ${currency}${sek} for ${project} on ${date}. Entry ${entryId}.`);
  const evidence = one('evidence');
  if (evidence) {
    const proof = await core(`/v1/ledger/entries/${entryId}/reconciliation`, {
      evidence_system: 'owner-entry', evidence_reference: evidence, qualifying_revenue: kind === 'income', statement: null,
    });
    if (proof.status === 201 || proof.status === 200) console.log(`Evidence recorded: ${evidence}.`);
    else fail(`Core refused the evidence (HTTP ${proof.status}: ${proof.data.error ?? 'unknown'}). The entry stays unreconciled.`);
  } else {
    console.log('No --evidence given, so the entry stays unreconciled until you add it (run again with --evidence).');
  }
} else {
  fail(usage);
}
