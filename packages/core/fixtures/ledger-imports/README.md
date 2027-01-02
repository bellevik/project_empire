# Synthetic payout reports (P22-04)

These files are made up for tests and for trying `./money.sh`. They are not real reports and record no real money. Their layout follows Apple's and Google's published field names. P22-05 checks the layout against the first real reports.

- `app-store-2027-01.csv`: an App Store payment summary for January 2027, with one row per region in the bank account currency (SEK).
- `ad-payments-2027-q1.csv`: an ad network's payment history, with an earnings line that is not a payout.
- `ad-payments-2027-overlap.csv`: a later export that repeats one payment from the first file and adds a new one.
- `payouts-usd.csv`: Empire's own plain format, with a payout in USD that needs an exchange rate.
