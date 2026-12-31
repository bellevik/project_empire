#!/usr/bin/env bash
# Guided lost-phone drill for P20-03: revoke, rotate, remove, recover, with timings. See docs/runbooks/closing-core.md.
set -euo pipefail
cd "$(dirname "$0")"
exec python3 -B scripts/lost-phone-drill.py "$@"
