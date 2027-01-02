#!/usr/bin/env bash
# Register, list and remove Empire projects on the Mac, with the same Core routes and rules as the phone (P05-06).
# Removal asks first and says whether it deletes a project without history or stops and archives one with history.
# Runbook: docs/runbooks/projects.md
set -euo pipefail
cd "$(dirname "$0")"
exec node packages/core/projects-cli.ts "$@"
