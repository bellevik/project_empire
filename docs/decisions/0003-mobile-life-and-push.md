# ADR 0003 — Mobile Life data and push delivery

Status: Accepted by the owner, 2026-12-15.

## Life progression on the phone

The mobile session may read Core's Empire Life progression at `GET /v1/mobile/life`. That covers cumulative verified wealth, the latest month's qualifying profit, the qualifying streak, confirmed withdrawals and award history. The app keeps the last progression, with its Core timestamp, in the existing offline snapshot. That file is device-protected and excluded from backups, and it unlocks only with Touch ID. Ledger entries, Treasury balances, accounts and statements remain operator-only. The [mobile contract](../contracts/mobile-core.md) records the route.

## Push delivery for P05-02

Core sends notifications directly to Apple Push Notification service. The Expo push service is not used. Only Apple handles notification traffic, and no additional account or data processor is involved. The owner creates one APNs token-signing key in the Apple Developer portal and keeps it outside Git. The app needs the push entitlement in a new signed build. Notification text stays generic and carries only the action ID; the app fetches details over the private connection. Neither path adds cost.
