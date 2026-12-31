# Empire iOS

The Expo app uses bundled synthetic examples. Overview shows qualifying profit, the 900 SEK target, system health and the next owner decision. Projects, Actions, Discover, Life, Treasury and Intelligence display the same local dataset. Settings simulates an interruption and keeps the last-known synthetic snapshot visible. The app saves the fixture revision and offline setting locally and restores them on startup.

From the repository root, with the Node version from `.nvmrc`:

```sh
npm --prefix apps/ios ci --ignore-scripts --no-audit --no-fund
npm --prefix apps/ios test
npm --prefix apps/ios run check
npm --prefix apps/ios run bundle:ios
npm --prefix apps/ios run bundle:web
python3 -B -m http.server 4312 --bind 127.0.0.1 --directory apps/ios/dist/web
```

Open [the loopback web preview](http://127.0.0.1:4312/). In Settings, show the offline example and reload the page. Open the action detail and verify the original last-known timestamp and disabled approval. Switch back to the current example and reload again. Check Overview and Treasury at compact and expanded viewport widths, then switch the system between dark and light mode. Stop the loopback server with Ctrl-C.

## Unsigned iOS Simulator build

Use Xcode 27.1 or later, the iPhone Duo Simulator runtime, and CocoaPods. Select Xcode for the commands by setting `DEVELOPER_DIR` to that installation's `Contents/Developer` directory. On Xcode 27.2, select the Duo-specific runtime in Settings → Components or download build `24B91016s` with `xcodebuild -downloadPlatform iOS -buildVersion 24B91016s -architectureVariant arm64`. Confirm that `xcrun simctl list runtimes` lists the identifier ending in `iOS-27-2-iPhone19-4`. [Apple iPhone Duo preparation](https://developer.apple.com/iphone-duo/prepare/)

From the repository root after installing the npm dependencies:

```sh
npm --prefix apps/ios run build:simulator
```

Install `dist/simulator/Build/Products/Release-iphonesimulator/Empire.app` on a booted iPhone Duo simulator. Use the pose controls in Xcode Device Hub to check the folded outer display and unfolded inner display. Open an action or Treasury before switching displays and confirm the same screen remains open. [Apple iPhone Duo simulator guidance](https://developer.apple.com/iphone-duo/prepare/) The Release configuration embeds the synthetic bundle for testing without a Metro server. `local.projectempire.preview` identifies this simulator prototype. Confirm the distribution identifier during the Apple signing approval step.

## App icon

`scripts/generate-icon.mjs` draws the teal honeycomb: seven tiled hexagons, with Core as the bright centre cell and writes `assets/brand/empire-icon.svg` with the light, dark and tinted 1024 px iOS icons in `assets/images/`. To change the icon, edit the geometry or palette in the script and run `npm run generate:icon`. Then review the PNGs and commit them. Never edit the PNGs by hand. Rendering needs `rsvg-convert` from `brew install librsvg`. An offline Expo prebuild on 15 December 2026 produced an `AppIcon` set with all three appearances. The physical Duo check is pending TestFlight build 8.

## Owner-only TestFlight release

The owner runs the signed archive and TestFlight upload from Terminal.

The release uses Expo prebuild and the installed Xcode on the Mac mini. The scripts do not need an Expo account or EAS. They archive the committed iOS source with its npm lockfile, then upload an explicitly selected archive as a **TestFlight Internal Only** build. The upload step does not manage testers or submit for App Review. [Expo local release builds](https://docs.expo.dev/guides/local-app-production/) · [Apple distribution options](https://developer.apple.com/documentation/Xcode/distributing-your-app-for-beta-testing-and-releases)

### One-time Apple setup

With owner approval for Apple credentials and signing, register the release bundle ID and an App Store Connect app record for the same team. Configure the team in Xcode's Accounts settings so automatic signing can provision the app. In App Store Connect create a private internal TestFlight group with the owner as its sole tester. You can enable automatic distribution for that group once its membership is verified. The scripts can use the Apple account already configured in Xcode. For unattended upload, a team App Store Connect API key with upload access is an option. Keep the `.p8` file outside Git. [Apple build uploads](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds) · [Apple internal tester setup](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers)

### Register the bundle ID from Terminal

If Fastlane is not on your path, install it in the ignored local tool directory. These commands use the Mac mini's Homebrew Ruby:

```sh
export PATH="/opt/homebrew/opt/ruby/bin:$PATH"
GEM_HOME="$PWD/.dev/fastlane" gem install fastlane --version 2.243.0 --no-document --install-dir "$PWD/.dev/fastlane"
```

From the repository root, register the explicit ID. Fastlane can prompt for your Apple Account, team and two-factor verification in Terminal:

```sh
npm --prefix apps/ios run testflight:register-id -- com.bellevik.projectempire
```

Pass the 10-character Apple Developer Team ID after the bundle ID to select the team explicitly. This command registers the ID in Apple Developer. Create the iOS app record with that ID in App Store Connect before uploading. [Fastlane produce](https://docs.fastlane.tools/actions/produce/) · [Apple app records](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/)

### Plan, archive and upload

**Short version.** From the repository root:

```sh
./build.sh      # archive the next build; reuses the last bundle and team IDs, picks the build number, asks first
./publish.sh    # upload that archive to TestFlight; asks first
```

Both scripts wrap the commands below.

Run from the repository root. Replace the sample bundle ID and team ID with the registered values, and use a build number that is higher than the last uploaded build for this version. Xcode preserves the build number specified here.

```sh
npm --prefix apps/ios run testflight:plan -- com.example.empire ABCD123456 42
```

The plan prints the Git revision and Xcode upload options without building or contacting Apple. After approving signing and provisioning, run the guided local archive command. After the first archive, it reuses the bundle ID and Apple Team ID of the latest successful archive. It also selects a build number above every local archive and asks only for confirmation. Before the first archive, it asks for all three values. Xcode uses automatic signing for the selected team and handles any local account or Keychain prompts. Pass the same three values as positional arguments for a repeatable, prompt-free command.

```sh
npm --prefix apps/ios run testflight:archive
```

The archive command requires the iOS app changes to be committed. It keeps `Empire.xcarchive`, its source commit, team ID and `archive.log` in the printed release directory. Each successful archive updates the stable path `apps/ios/dist/testflight/latest/Empire.xcarchive`. Earlier releases and their logs remain available. A failed build leaves the previous default in place. The archive command uses a temporary working copy and derived data.

After reviewing the archive and approving the upload, run the upload command. It selects the latest successful archive automatically. Xcode uses its configured Apple account by default. To use a team API key, provide all three environment variables `APPLE_API_KEY_PATH` (absolute path to the `.p8`), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID`.

```sh
npm --prefix apps/ios run testflight:upload
```

The upload prints three expected `Upload Symbols Failed` warnings, for `React.framework`, `ReactNativeDependencies.framework` and `hermesvm.framework`. The app uses React Native's prebuilt frameworks (`RCT_USE_PREBUILT_RNCORE` and `RCT_USE_RN_DEP` in the Podfile), and those ship without debug symbols. The upload still succeeds. The only effect is that crash reports in App Store Connect show addresses instead of function names for frames inside React Native. The app's own code is still symbolicated.

To select an earlier release, pass its absolute directory after `--`. The upload keeps its Xcode options and log in a new `delivery.*` directory under the selected release. Check App Store Connect for processing and confirm the build is in the owner-only group. After an interrupted upload, check whether Apple received the build before retrying.

TestFlight builds stop opening 90 days after upload. The archive command records the archive time and build number in its temporary copy of `build-info.ts`. Settings shows the estimated expiry, and Overview shows a warning in the last 14 days. The estimate counts from the archive, so it errs a little early. Development and simulator builds show no expiry.

Apple signing, TestFlight upload, spending and external exposure require separate owner approval.

## Private Core connection

Use the [mobile Core contract](../../docs/contracts/mobile-core.md) and the existing iPhone-only Tailscale grant. With Core and its database configured, set `EMPIRE_MOBILE_ENABLED=1` for `npm run core:start`. Only forward private HTTPS to `http://127.0.0.1:4311`.

In a private terminal on the Mac, run `npm run core:mobile -- issue` using the same `EMPIRE_CORE_TOKEN_FILE` as Core. Enter the Mac’s Tailscale hostname and the one-time code in Empire under **Settings → Private Core connection**. Keep the code out of chat and logs. With Wi-Fi off and Tailscale connected, open Overview and refresh **Live Core · Read only**. Check **Core → Reachable** and the project registry. The other dashboard panels show labelled examples.

To verify offline storage, record the Core capture timestamp including seconds, enable airplane mode with Wi-Fi off, and return to Overview. **Offline Core · Read only** should show the same projects and timestamp. Force-quit and reopen Empire while still offline to verify the device saved the snapshot. Turn airplane mode off before verifying an online refresh or revocation.

On the Duo, open **Settings → Unlock with Touch ID** in Empire before pairing. Once an authenticated Core read has saved a snapshot, force-quit and reopen Empire with airplane mode on and Wi-Fi off. Cancel the iOS Touch ID prompt and confirm that **Core locked** shows without the project or capture time. Tap **Unlock with Touch ID**, authenticate, and verify that **Offline Core · Read only** shows the last Core capture time. Leave Touch ID enrolled in iOS Settings during this check.

To verify sensitive-action confirmation, run the cellular drill with `node tasks/verification/p04-mobile.ts --cellular`. After its loopback checks pass, it creates three synthetic high-risk actions with 25-minute approval windows. Pair the Duo again, because each pairing creates the Secure Enclave approval key. **Settings** should show **Approvals need Touch ID each time.** Open **Actions → Core actions · Live** and review **Approve a synthetic 125 SEK test spend**. Tap **Approve with Touch ID**. The system prompt must name the action and 125 kr. First cancel the prompt and confirm that nothing was approved. Then approve it with a fingerprint and check **Approved with Touch ID and recorded by Core.** Reject **Decline a synthetic proposal** and confirm that no Touch ID prompt appears. Turn on airplane mode and confirm that the remaining action shows **Decisions are unavailable offline.** with every decision disabled. When the window closes, the drill prints the phone's audit events before removing the disposable database. Expect `action.approve core-mobile-touch-id` and `action.reject core-mobile`.

The pairing form keeps its draft while you switch apps and hides it behind Touch ID when you return. The code is held in memory and clears on submission or when the app quits.

Run `npm run core:mobile -- revoke` from the Mac, then refresh again on the phone to verify the app no longer has a session. The app can also revoke its own session in Settings. Stop temporary Serve and restore its previous Shields Up state after a cellular drill. The Mac can issue a fresh code when a new session is needed.

On the Mac mini, `node tasks/verification/p04-mobile.ts` runs the disposable PostgreSQL 17 rehearsal. Use `--cellular` only with the approved iPhone-only grant, no configured Serve routes, and Shields Up enabled. It starts the same listeners and a synthetic registry, prints the local code-issuance command, and restores the host after Ctrl-C or 25 minutes. It requires the Node version from `.nvmrc` and an account permitted to operate Tailscale Serve and Shields Up. The test directory `.dev/mobile-drill/` exists only for the run.

The Expo config sets `ios.config.usesNonExemptEncryption` to `false` for the synthetic MVP. Expo writes Apple's `ITSAppUsesNonExemptEncryption` Boolean to the generated `Info.plist`. Review the declaration if the app or a bundled dependency adds its own encryption. For build 1, which was archived before this setting was added, select **None of the algorithms mentioned above** under the build's export compliance prompt in App Store Connect. [Apple encryption declaration guidance](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations)
