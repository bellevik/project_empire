#!/usr/bin/env bash
set -euo pipefail

app_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(cd "$app_root/../.." && pwd)"
release_root="$app_root/dist/testflight"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 COCOAPODS_DISABLE_STATS=true

usage() {
  cat <<'HELP'
simulator
  Generate the native project and build the unsigned iOS Simulator app.
register-id BUNDLE_ID [TEAM_ID]
  Register the explicit App ID in the Apple Developer portal via Fastlane.
  Sign in to Apple in your terminal if prompted.
testflight-plan BUNDLE_ID TEAM_ID BUILD_NUMBER
  Print the source revision, target and internal-only upload options.
testflight-archive [BUNDLE_ID TEAM_ID BUILD_NUMBER]
  Sign and archive the committed app locally using the configured Xcode team.
  Without arguments, reuse the bundle and team IDs of the latest archive and the
  next build number, or ask for all three when there is no earlier archive.
  Only run after signing and provisioning are authorized.
testflight-upload [ABSOLUTE_RELEASE_DIRECTORY]
  Upload the signed archive as a TestFlight Internal Only build.
  Defaults to the latest successful local archive.
  Uses the Apple account configured in Xcode. For unattended authentication,
  supply APPLE_API_KEY_PATH, APPLE_API_KEY_ID and APPLE_API_ISSUER_ID together.
  Only run after upload is authorized.
HELP
}

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

prepare_ios() {
  ./node_modules/.bin/expo prebuild --platform ios --no-install
  (cd ios && pod install)
}

check_bundle_id() {
  [[ "$1" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ && "$1" != local.projectempire.* ]] ||
    fail "Use a distribution bundle ID, such as com.bellevik.projectempire."
}

check_team_id() {
  [[ "$1" =~ ^[A-Z0-9]{10}$ ]] || fail "Use the 10-character Apple Developer Team ID."
}

# Reads the bundle and team IDs from the latest successful archive, and picks a build number
# above every local archive attempt. Returns non-zero when there is no usable previous archive.
previous_release_values() {
  local latest plist dir number highest=0
  latest="$(cd "$release_root/latest" 2>/dev/null && pwd -P)" || return 1
  plist="$latest/Empire.xcarchive/Products/Applications/Empire.app/Info.plist"
  [[ -f "$plist" && -f "$latest/apple-team" ]] || return 1
  previous_bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$plist")" || return 1
  previous_team="$(<"$latest/apple-team")"
  highest="$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$plist")" || return 1
  for dir in "$release_root"/build-*; do
    number="${dir##*/build-}"
    number="${number%%.*}"
    [[ "$number" =~ ^[0-9]+$ ]] && (( number > highest )) && highest="$number"
  done
  next_build=$(( highest + 1 ))
  check_release_inputs "$previous_bundle" "$previous_team" "$next_build" >/dev/null
}

check_release_inputs() {
  check_bundle_id "$1"
  check_team_id "$2"
  [[ "$3" =~ ^[1-9][0-9]*$ ]] || fail "Use a positive integer build number."
}

export_options() {
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>destination</key><string>upload</string>
  <key>method</key><string>app-store-connect</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$1</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><true/>
</dict>
</plist>
PLIST
}

case "${1:-}" in
  -h|--help)
    usage
    ;;
  simulator)
    [[ "$#" == 1 ]] || fail "simulator takes no arguments."
    cd "$app_root"
    prepare_ios
    EXPO_OFFLINE=1 xcodebuild -workspace ios/Empire.xcworkspace -scheme Empire \
      -configuration Release -destination 'generic/platform=iOS Simulator' \
      -derivedDataPath dist/simulator -disableAutomaticPackageResolution \
      CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
    printf '\nApp: %s/dist/simulator/Build/Products/Release-iphonesimulator/Empire.app\n' "$app_root"
    ;;
  register-id)
    [[ "$#" == 2 || "$#" == 3 ]] || fail "Provide BUNDLE_ID and optionally TEAM_ID. See --help."
    check_bundle_id "$2"
    bundle_id="$2"
    if [[ "$#" == 3 ]]; then
      check_team_id "$3"
      set -- --team_id "$3"
    else
      set --
    fi

    if [[ -x "$repo_root/.dev/fastlane/bin/fastlane" ]]; then
      export GEM_HOME="$repo_root/.dev/fastlane"
      export PATH="/opt/homebrew/opt/ruby/bin:$GEM_HOME/bin:$PATH"
    fi
    command -v fastlane >/dev/null || fail "Install Fastlane using the iOS runbook first."
    unset CI
    export FASTLANE_SKIP_UPDATE_CHECK=1 FASTLANE_OPT_OUT_USAGE=1
    exec fastlane produce --app_identifier "$bundle_id" --app_name 'Project Empire' \
      --platform ios --skip_itc true "$@"
    ;;
  testflight-plan|testflight-archive)
    if [[ "$1" == testflight-archive && "$#" == 1 ]] && previous_release_values; then
      printf 'Reusing the previous archive: bundle ID %s, team ID %s. Next build number: %s.\n' \
        "$previous_bundle" "$previous_team" "$next_build"
      if [[ -t 0 ]]; then
        read -r -p "Archive build $next_build? [Y/n] " confirm || fail "Archive cancelled."
        [[ -z "$confirm" || "$confirm" == [Yy]* ]] || fail "Archive cancelled."
      fi
      set -- "$1" "$previous_bundle" "$previous_team" "$next_build"
    elif [[ "$1" == testflight-archive && "$#" == 1 && -t 0 ]]; then
      read -r -p 'Registered bundle ID: ' entered_bundle || fail "No bundle ID entered."
      read -r -p 'Apple Developer Team ID: ' entered_team || fail "No team ID entered."
      read -r -p 'Build number: ' entered_build || fail "No build number entered."
      set -- "$1" "$entered_bundle" "$entered_team" "$entered_build"
    fi
    [[ "$#" == 4 ]] || fail "Provide BUNDLE_ID TEAM_ID BUILD_NUMBER. See --help."
    check_release_inputs "$2" "$3" "$4"
    bundle_id="$2"
    team_id="$3"
    build_number="$4"
    revision="$(git -C "$repo_root" rev-parse HEAD)"

    if [[ "$1" == testflight-plan ]]; then
      printf 'Source commit: %s\nBundle ID: %s\nApple Team ID: %s\nBuild number: %s\n\n' \
        "$revision" "$bundle_id" "$team_id" "$build_number"
      export_options "$team_id"
      exit 0
    fi

    [[ -z "$(git -C "$repo_root" status --porcelain -- apps/ios)" ]] ||
      fail "Commit the iOS app changes before archiving."
    mkdir -p "$release_root"
    release="$(mktemp -d "$release_root/build-$build_number.XXXXXXXX")"
    work="$(mktemp -d "${TMPDIR:-/tmp}/empire-ios.XXXXXXXX")"
    trap 'rm -rf -- "$work"' EXIT
    printf 'Release directory: %s\n' "$release"

    (
      git -C "$repo_root" archive "$revision" apps/ios | tar -xf - -C "$work"
      cd "$work/apps/ios"
      node - "$bundle_id" "$team_id" "$build_number" <<'JS'
const fs = require('node:fs');
const [bundleIdentifier, appleTeamId, buildNumber] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync('app.json', 'utf8'));
Object.assign(config.expo.ios, { bundleIdentifier, appleTeamId, buildNumber });
fs.writeFileSync('app.json', JSON.stringify(config, null, 2) + '\n');
// The app estimates its 90-day TestFlight expiry from this time and warns in its last 14 days.
const archivedAt = new Date().toISOString();
fs.writeFileSync('build-info.ts', '// Written by scripts/ios.sh testflight-archive.\n' +
  `export const buildInfo: { archivedAt: string | null; buildNumber: string | null } = ${JSON.stringify({ archivedAt, buildNumber })};\n`);
JS
      npm ci --ignore-scripts --no-audit --no-fund
      prepare_ios
      EXPO_OFFLINE=1 xcodebuild -workspace ios/Empire.xcworkspace -scheme Empire \
        -configuration Release -destination 'generic/platform=iOS' \
        -derivedDataPath "$work/DerivedData" -disableAutomaticPackageResolution \
        -archivePath "$release/Empire.xcarchive" -allowProvisioningUpdates archive
    ) 2>&1 | tee "$release/archive.log"

    printf '%s\n' "$revision" > "$release/source-commit"
    printf '%s\n' "$team_id" > "$release/apple-team"
    [[ -f "$release/Empire.xcarchive/Products/Applications/Empire.app/Info.plist" &&
      -f "$release/Empire.xcarchive/Info.plist" ]] || fail "Xcode did not produce an Empire archive."
    # Atomically publish the new default after the archive and metadata are ready.
    node - "$release" "$release_root/latest" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [release, latest] = process.argv.slice(2);
const link = path.join(release, '.latest-link');
fs.symlinkSync(path.basename(release), link);
fs.renameSync(link, latest);
JS
    printf 'Archive: %s/Empire.xcarchive\n' "$release"
    printf 'Default archive: %s/latest/Empire.xcarchive\n' "$release_root"
    ;;
  testflight-upload)
    if [[ "$#" == 1 ]]; then
      release="$(cd "$release_root/latest" 2>/dev/null && pwd -P)" ||
        fail "No default archive. Run testflight:archive or pass an absolute release directory."
    else
      [[ "$#" == 2 && "$2" == /* ]] || fail "Provide the absolute release directory printed during archiving."
      release="$(cd "$2" && pwd -P)" || fail "Release directory does not exist: $2"
    fi
    archive="$release/Empire.xcarchive"
    [[ -f "$archive/Info.plist" && -f "$release/apple-team" && -f "$release/source-commit" ]] ||
      fail "An Empire release archive and its metadata are required."
    app_plist="$archive/Products/Applications/Empire.app/Info.plist"
    [[ -f "$app_plist" ]] || fail "The archive does not contain Empire.app."
    bundle_id="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app_plist")"
    build_number="$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$app_plist")"
    team_id="$(<"$release/apple-team")"
    check_release_inputs "$bundle_id" "$team_id" "$build_number"
    if [[ -n "${APPLE_API_KEY_PATH:-}${APPLE_API_KEY_ID:-}${APPLE_API_ISSUER_ID:-}" ]]; then
      [[ "${APPLE_API_KEY_PATH:-}" == /* && -f "$APPLE_API_KEY_PATH" &&
        "${APPLE_API_KEY_ID:-}" =~ ^[A-Z0-9]{10}$ &&
        "${APPLE_API_ISSUER_ID:-}" =~ ^[A-Fa-f0-9]{8}(-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$ ]] ||
        fail "Provide an absolute API key file path, key ID and App Store Connect issuer ID together."
      set -- -authenticationKeyPath "$APPLE_API_KEY_PATH" -authenticationKeyID "$APPLE_API_KEY_ID" \
        -authenticationKeyIssuerID "$APPLE_API_ISSUER_ID"
    else
      set --
    fi

    delivery="$(mktemp -d "$release/delivery.XXXXXXXX")"
    export_options "$team_id" > "$delivery/ExportOptions.plist"
    printf 'Uploading %s build %s for internal TestFlight. Log: %s/upload.log\n' \
      "$bundle_id" "$build_number" "$delivery"
    xcodebuild -exportArchive -archivePath "$archive" -exportPath "$delivery/export" \
      -exportOptionsPlist "$delivery/ExportOptions.plist" -allowProvisioningUpdates "$@" \
      2>&1 | tee "$delivery/upload.log"
    ;;
  *)
    usage >&2
    exit 1
    ;;
esac
