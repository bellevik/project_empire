#!/usr/bin/env bash
# Archive the next signed TestFlight build of the Empire iOS app, from any folder.
# Reuses the bundle ID and team ID of the last archive and picks the next build number; it asks before it starts.
# The full steps are in apps/ios/README.md ("Plan, archive and upload"). Upload afterwards with ./publish.sh.
set -euo pipefail
cd "$(dirname "$0")"

branch="$(git branch --show-current)"
printf 'Building from %s at %s.\n' "${branch:-a detached checkout}" "$(git rev-parse --short HEAD)"
if [[ "$branch" != main ]]; then
  read -r -p "This is not main. Build anyway? [y/N] " answer
  [[ "$answer" == [Yy]* ]] || { echo "Cancelled. Run: git switch main"; exit 1; }
fi
if [[ "$branch" == main ]] && git fetch -q origin main 2>/dev/null &&
  [[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]]; then
  echo "Note: main differs from GitHub. Run git pull first if you meant to build the latest."
fi

npm --prefix apps/ios run -s testflight:archive
echo
echo "Archived. When you are ready to send it to TestFlight, run ./publish.sh"
