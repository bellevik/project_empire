#!/usr/bin/env bash
# Encrypted Empire backups to the NAS. Run with no arguments for help; see docs/runbooks/closing-core.md.
#   ./backup.sh setup HOST SHARE ACCOUNT   once    ./backup.sh check [OTHER_SHARE]
#   ./backup.sh now                                ./backup.sh status
#   ./backup.sh install | uninstall   daily job    ./backup.sh restore-test   (reads the key from Apple Passwords)
set -euo pipefail
cd "$(dirname "$0")"
[[ $# -gt 0 ]] || exec python3 -B scripts/backup.py --help
exec python3 -B scripts/backup.py "$@"
