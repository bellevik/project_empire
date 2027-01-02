import { createHash } from 'node:crypto';

// Payout report parsing for P22-04. Pure functions: a report's text and its options in, ledger rows or a precise
// error out. Core runs them behind one route, so the Mac script and the phone (P05-07) parse, deduplicate and
// convert currency the same way.
//
// The column names follow Apple's and Google's published field names, but no real report has been imported yet.
// P22-05 checks them against the first real report; a mismatch is refused with the missing column named, never
// guessed, and only the alias lists below should need to change.

export type ImportFormat = 'app-store' | 'ad-payments' | 'payouts';
export type FxRate = { currency: string; rate: string; rate_date: string; source_reference: string };
export type ImportOptions = {
  format: ImportFormat;
  report: string;
  source?: string;
  period?: string;
  paid_on?: string;
  fx_rates?: FxRate[];
};
export type ParsedRow = {
  line: number;
  reference: string;
  label: string;
  category: 'revenue' | 'refund';
  recognized_on: string;
  settled_on: string;
  amount_minor: string;
  currency: string;
  fx: { rate: string; rate_date: string; source_reference: string } | null;
  amount_sek_minor: string;
};
export type ParseResult =
  | { ok: true; source_system: string; report_sha256: string; rows: ParsedRow[]; skipped: { line: number; reason: string }[] }
  | { ok: false; error: string; detail?: unknown };

const sourcePattern = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const defaultSource: Partial<Record<ImportFormat, string>> = { 'app-store': 'app-store' };
const fxWindowDays = 7;

const fail = (error: string, detail?: unknown): ParseResult => ({ ok: false, error, ...(detail === undefined ? {} : { detail }) });

export function sha256(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** A stable UUID from a namespace and a key, so the same payout always maps to the same ledger entry. */
export function stableUuid(...parts: string[]) {
  const bytes = createHash('sha256').update(parts.join('\u0000'), 'utf8').digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // version 8: custom
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---- CSV ---------------------------------------------------------------------------------------------------

/** Splits delimited text with quoted fields. The delimiter is a tab, semicolon or comma, read from the header. */
export function parseDelimited(text: string): string[][] {
  const body = text.replace(/^﻿/, '');
  const header = body.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => header.split(ch).length - 1;
  const delimiter = count('\t') > 0 ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows.map((cells) => cells.map((cell) => cell.trim()));
}

const normalize = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim();

function columns(header: string[], wanted: Record<string, { aliases: string[]; required: boolean }>) {
  const names = header.map(normalize);
  const found: Record<string, number> = {};
  const missing: string[] = [];
  for (const [key, { aliases, required }] of Object.entries(wanted)) {
    const index = names.findIndex((name) => aliases.includes(name));
    if (index >= 0) found[key] = index;
    else if (required) missing.push(aliases[0]);
  }
  return { found, missing };
}

// ---- Values ------------------------------------------------------------------------------------------------

const months: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function validDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return date.toISOString().slice(0, 10);
}

/** ISO dates, "Feb 3, 2027" and US-style 2/3/2027 (month first, as Apple's and Google's English reports use). */
export function parseDate(value: string) {
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match) return validDate(+match[1], +match[2], +match[3]);
  match = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/.exec(value);
  if (match && months[match[1].toLowerCase()]) return validDate(+match[3], months[match[1].toLowerCase()], +match[2]);
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (match) return validDate(+match[3], +match[1], +match[2]);
  return undefined;
}

export function lastDayOf(period: string) {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** Currencies whose minor unit is a hundredth. The ledger converts minor units with one rate, so others are refused. */
export function hasCents(currency: string) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 2;
  } catch {
    return false;
  }
}

/**
 * A money string to minor units. Accepts a currency code or symbol around the number, spaces or commas as thousands
 * separators, a decimal point or a decimal comma with two digits, and a leading minus or parentheses for negatives.
 */
export function parseAmount(value: string): { minor: bigint; currency?: string } | undefined {
  const code = /\b([A-Z]{3})\b/.exec(value)?.[1];
  let text = value.replace(/\b[A-Z]{3}\b/, '').replace(/[\s  ]/g, '').replace(/[$€£¥]|kr\.?/gi, '');
  let negative = false;
  if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
  if (/^[-−]/.test(text)) { negative = true; text = text.slice(1); }
  if (/,\d{1,2}$/.test(text) && !text.includes('.')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replace(/,/g, '');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return undefined;
  const minor = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0');
  return { minor: negative ? -minor : minor, currency: code };
}

const minorPattern = /^-?[1-9][0-9]{0,18}$/;

/** A rate in the ledger's canonical form (no leading or trailing zeros), or undefined if it is not a positive decimal. */
export function canonicalRate(rate: string) {
  const match = /^(\d{1,15})(?:\.(\d{1,15}))?$/.exec(rate);
  if (!match) return undefined;
  const whole = match[1].replace(/^0+(?=\d)/, '');
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  const canonical = fraction ? `${whole}.${fraction}` : whole;
  return /^0(\.0*)?$/.test(canonical) ? undefined : canonical;
}

/** The SEK value the ledger will store: round(amount × rate), halves away from zero, as PostgreSQL rounds numerics. */
export function toSek(amountMinor: bigint, rate: string | null) {
  if (rate === null) return amountMinor;
  const [whole, fraction = ''] = rate.split('.');
  const scale = 10n ** BigInt(fraction.length);
  const product = amountMinor * BigInt(whole + fraction);
  const sign = product < 0n ? -1n : 1n;
  const magnitude = product * sign;
  return sign * ((magnitude + scale / 2n) / scale);
}

function daysBetween(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

// ---- Formats -----------------------------------------------------------------------------------------------

type RawRow = { line: number; reference: string; label: string; recognized_on: string; settled_on: string; amount: string; currency?: string };

const formats: Record<ImportFormat, {
  columns: Record<string, { aliases: string[]; required: boolean }>;
  needs: ('source' | 'period' | 'paid_on')[];
  read: (cells: string[], at: Record<string, number>, line: number, options: ImportOptions) => RawRow | string;
}> = {
  // App Store Connect → Payments and Financial Reports: one row per region, proceeds in the bank account currency.
  'app-store': {
    columns: {
      region: { aliases: ['country or region (currency)', 'country or region', 'region'], required: true },
      proceeds: { aliases: ['proceeds', 'total proceeds'], required: true },
      currency: { aliases: ['bank account currency', 'currency of proceeds'], required: true },
    },
    needs: ['period', 'paid_on'],
    read: (cells, at, line, options) => {
      const region = cells[at.region] ?? '';
      if (region === '' || /^total/i.test(region)) return 'total or empty region';
      return {
        line, reference: `payment:${options.period}:${region}`, label: `App Store ${options.period} · ${region}`,
        recognized_on: lastDayOf(options.period!), settled_on: options.paid_on!,
        amount: cells[at.proceeds] ?? '', currency: cells[at.currency],
      };
    },
  },
  // An ad network's payment history: one row per payment to the bank. Earnings and balance lines are not payouts.
  'ad-payments': {
    columns: {
      date: { aliases: ['date', 'payment date', 'paid on'], required: true },
      amount: { aliases: ['amount', 'payment amount', 'payment'], required: true },
      currency: { aliases: ['currency', 'payment currency'], required: false },
      reference: { aliases: ['payment id', 'payment number', 'reference', 'transaction id'], required: false },
      description: { aliases: ['description', 'type', 'transaction type'], required: false },
    },
    needs: ['source'],
    read: (cells, at, line) => {
      const description = at.description === undefined ? 'Payment' : cells[at.description] ?? '';
      if (!/payment|payout/i.test(description)) return `not a payment: ${description || 'empty'}`;
      const date = parseDate(cells[at.date] ?? '');
      if (!date) return `invalid date: ${cells[at.date] ?? ''}`;
      const amount = cells[at.amount] ?? '';
      const currency = at.currency === undefined ? undefined : cells[at.currency];
      const reference = at.reference !== undefined && cells[at.reference]
        ? `payment:${cells[at.reference]}`
        : `payment:${date}:${amount.replace(/\s+/g, '')}${currency ? `:${currency}` : ''}`;
      return { line, reference, label: `Payment ${date}`, recognized_on: date, settled_on: date, amount, currency };
    },
  },
  // Empire's own plain format for any other report: paid_on, amount, currency, reference, optional earned_on, note.
  payouts: {
    columns: {
      paid_on: { aliases: ['paid_on', 'paid on'], required: true },
      amount: { aliases: ['amount'], required: true },
      currency: { aliases: ['currency'], required: true },
      reference: { aliases: ['reference'], required: true },
      earned_on: { aliases: ['earned_on', 'earned on'], required: false },
      note: { aliases: ['note'], required: false },
    },
    needs: ['source'],
    read: (cells, at, line) => {
      const paid = parseDate(cells[at.paid_on] ?? '');
      if (!paid) return `invalid paid_on: ${cells[at.paid_on] ?? ''}`;
      const earnedText = at.earned_on === undefined ? '' : cells[at.earned_on] ?? '';
      const earned = earnedText === '' ? paid : parseDate(earnedText);
      if (!earned) return `invalid earned_on: ${earnedText}`;
      const reference = cells[at.reference] ?? '';
      if (reference === '') return 'empty reference';
      const note = at.note === undefined ? '' : cells[at.note] ?? '';
      return {
        line, reference, label: note || reference, recognized_on: earned, settled_on: paid,
        amount: cells[at.amount] ?? '', currency: cells[at.currency],
      };
    },
  },
};

export function parseReport(options: ImportOptions): ParseResult {
  const format = formats[options.format];
  if (!format) return fail('import_format_unknown');
  const source = options.source ?? defaultSource[options.format];
  if (format.needs.includes('source') && !source) return fail('import_source_required');
  if (source !== undefined && !sourcePattern.test(source)) return fail('import_source_invalid');
  if (format.needs.includes('period') && !/^\d{4}-(0[1-9]|1[0-2])$/.test(options.period ?? '')) {
    return fail('import_period_required');
  }
  if (format.needs.includes('paid_on') && !parseDate(options.paid_on ?? '')) return fail('import_paid_on_required');

  for (const rate of options.fx_rates ?? []) {
    if (!canonicalRate(rate.rate)) return fail('import_fx_rate_invalid', { currency: rate.currency, rate: rate.rate });
  }
  const table = parseDelimited(options.report).filter((cells) => cells.some((cell) => cell !== ''));
  if (table.length < 2) return fail('import_report_empty');
  const { found, missing } = columns(table[0], format.columns);
  if (missing.length) return fail('import_columns_missing', { missing, header: table[0] });

  const rows: ParsedRow[] = [];
  const skipped: { line: number; reason: string }[] = [];
  const references = new Set<string>();
  const fxMissing = new Map<string, { currency: string; date: string }>();
  for (const [index, cells] of table.slice(1).entries()) {
    const line = index + 2;
    const raw = format.read(cells, found, line, options);
    if (typeof raw === 'string') { skipped.push({ line, reason: raw }); continue; }
    const amount = parseAmount(raw.amount);
    if (!amount) return fail('import_amount_invalid', { line, value: raw.amount });
    if (amount.minor === 0n) { skipped.push({ line, reason: 'zero amount' }); continue; }
    const currency = (raw.currency || amount.currency || '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return fail('import_currency_missing', { line });
    if (!hasCents(currency)) return fail('import_currency_unsupported', { line, currency });
    if (!minorPattern.test(amount.minor.toString())) return fail('import_amount_invalid', { line, value: raw.amount });
    if (raw.reference.length > 256) return fail('import_reference_too_long', { line });
    if (references.has(raw.reference)) return fail('import_reference_repeated', { line, reference: raw.reference });
    references.add(raw.reference);

    let fx: ParsedRow['fx'] = null;
    if (currency !== 'SEK') {
      const rate = (options.fx_rates ?? [])
        .filter((r) => r.currency === currency && r.rate_date <= raw.settled_on &&
          daysBetween(r.rate_date, raw.settled_on) <= fxWindowDays)
        .sort((a, b) => b.rate_date.localeCompare(a.rate_date))[0];
      if (!rate) { fxMissing.set(`${currency}:${raw.settled_on}`, { currency, date: raw.settled_on }); continue; }
      fx = { rate: canonicalRate(rate.rate)!, rate_date: rate.rate_date, source_reference: rate.source_reference };
    }
    rows.push({
      line, reference: raw.reference, label: raw.label,
      category: amount.minor > 0n ? 'revenue' : 'refund',
      recognized_on: raw.recognized_on, settled_on: raw.settled_on,
      amount_minor: amount.minor.toString(), currency, fx,
      amount_sek_minor: toSek(amount.minor, fx?.rate ?? null).toString(),
    });
  }
  if (fxMissing.size) return fail('import_fx_rate_missing', { needed: [...fxMissing.values()], window_days: fxWindowDays });
  if (rows.length === 0) return fail('import_no_payouts', { skipped });
  return { ok: true, source_system: source!, report_sha256: sha256(options.report), rows, skipped };
}
