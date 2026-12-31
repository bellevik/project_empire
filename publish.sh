#!/usr/bin/env bash
# Upload the latest archive from ./build.sh to TestFlight (owner-only group). Asks before it uploads.
# The full steps are in apps/ios/README.md ("Plan, archive and upload").
set -euo pipefail
cd "$(dirname "$0")"

latest="apps/ios/dist/testflight/latest"
plist="$latest/Empire.xcarchive/Products/Applications/Empire.app/Info.plist"
[[ -f "$plist" ]] || { echo "No archive yet. Run ./build.sh first."; exit 1; }
build="$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$plist")"
commit="$(cut -c1-7 "$latest/source-commit" 2>/dev/null || echo unknown)"
read -r -p "Upload build $build (from commit $commit) to TestFlight? [y/N] " answer
[[ "$answer" == [Yy]* ]] || { echo "Cancelled. Nothing was uploaded."; exit 1; }

npm --prefix apps/ios run -s testflight:upload
echo
echo "Uploaded build $build. Apple takes a few minutes to process it; then install it from TestFlight on the phone."
echo "The three 'Upload Symbols Failed' warnings are expected (see apps/ios/README.md)."
