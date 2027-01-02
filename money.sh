#!/usr/bin/env bash
# Import App Store and ad network payout reports, or add one income or cost, into the Empire ledger (P22-04).
# Imports show what they would record and ask first; running the same command again never double counts.
# Runbook: docs/runbooks/money.md
set -euo pipefail
cd "$(dirname "$0")"
exec node packages/core/money-cli.ts "$@"
