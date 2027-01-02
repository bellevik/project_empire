# Recording money: payout reports and one-off entries

Record an external project's income and costs in the Empire ledger ([P22-04](../../tasks/P22-04.md)). Core does the parsing, deduplication and currency conversion behind one route. So `./money.sh` on the Mac, and later the phone ([P05-07](../../plan/index.yaml)), follow the same rules. The script uses the operator token in `.dev/core-token`.

## Once, after updating to P22-04

From the repository root:

```sh
npm run core:migrate                 # applies 0024-ledger-imports.sql (adds one table, removes nothing)
node scripts/always-on.ts install    # restarts the always-on Core so it runs the new code
node scripts/always-on.ts status     # Core job running, health 200
```

## Connect a game or app

Register it once as a project:

```sh
./projects.sh add pour-tones "Pour Tones" game "https://apps.apple.com/app/id..."
```

## Import the App Store payment

1. Open App Store Connect → **Payments and Financial Reports**.
2. Choose the month, and download the payment summary: one row per region, with the **Proceeds** in your bank account currency.
3. Note the day the money reached the bank.
4. Run:

```sh
./money.sh import pour-tones app-store ~/Downloads/financial_report.csv --period 2027-01 --paid-on 2027-03-04
```

`--period` is the month the payment covers, and `--paid-on` is the day the money arrived. Each region becomes one entry, recognised on the last day of the period and settled on the payment day. Total rows and zero rows are skipped.

## Import ad network payments

1. In the ad network's payments page, download the payment history as CSV.
2. Run:

```sh
./money.sh import pour-tones ad-payments ~/Downloads/payments.csv --source admob
```

- **Rows:** only rows that are payments are recorded. Earnings and balance lines are skipped, because revenue counts only when it is paid out.
- **`--source`:** names the network. Keep the same name every time, because deduplication depends on it.

## Any other report

Copy the payouts into Empire's plain format, a CSV with these columns:

```
paid_on,amount,currency,reference,earned_on,note
2027-02-15,120.00,USD,itch-2027-02,2027-01-31,Store payout for January
```

Then run:

```sh
./money.sh import pour-tones payouts payouts.csv --source itch
```

The `reference` column must be unique per payout within the source.

## What an import does

- **It shows first.** Every import lists each payout with one of three marks, then asks `[y/N]`; add `--yes` to skip the question.
  - `new`: this import records it.
  - `have`: it is already in the ledger.
  - `DIFFER`: it is already in the ledger with other values. If any payout differs, nothing is imported. Reverse the wrong entry first, or get a corrected report.
- **It never double counts.** Running the same command again, importing the same report twice, or importing a later report that overlaps an earlier one records each payout once.
- **It keeps the evidence.** Core keeps the report file and records it as each entry's reconciliation evidence. Positive payouts count as qualifying revenue. A match against a bank statement is a separate, later step.
- **It explains what is wrong.** A report it cannot read is refused with the reason. If a column is missing, it names the column and prints the header it found, so a changed report layout is obvious.

## Currencies

Payouts in SEK need nothing extra. For another currency, give the rate in SEK per unit, dated on or up to 7 days before the payout. The Riksbank publishes daily rates. Repeat `--fx` for each currency:

```sh
./money.sh import pour-tones payouts payouts.csv --source itch --fx USD:2027-02-12:10.4821:riksbank-2027-02-12
```

If a rate is missing, the script says which currency and date need one. Only currencies with two decimals (SEK, EUR, USD, GBP and the like) are accepted; others, such as JPY, are refused.

## One income or cost

```sh
./money.sh add pour-tones income 149.50 SEK --date 2027-02-01 --note "Sponsor banner, February" --evidence "invoice 2027-014"
./money.sh add pour-tones cost 99 SEK --date 2027-01-05 --note "Sound pack" --evidence "receipt email 2027-01-05"
./money.sh add pour-tones income 20 USD --date 2027-02-01 --note "Tip" --fx 2027-01-29:10.5:riksbank-2027-01-29
```

- **Amounts:** give them as positive numbers; `cost` records a negative direct cost.
- **`--evidence`:** says where the proof is. Without it, the entry stays unreconciled. Run the same command again with `--evidence` to add it.
- **Repeats:** running the same command twice records one entry. To record a second, identical payment, give it a different `--note`.

## Synthetic examples

`packages/core/fixtures/ledger-imports/` holds made-up reports for trying the script against a test Core. They record no real money. The real report layouts are checked against the first real reports in P22-05.
