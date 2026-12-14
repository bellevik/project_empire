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

From `apps/ios` after installing the npm dependencies:

```sh
CI=1 EXPO_NO_TELEMETRY=1 ./node_modules/.bin/expo prebuild --platform ios --no-install
(cd ios && COCOAPODS_DISABLE_STATS=true pod install)
EXPO_NO_TELEMETRY=1 xcodebuild -workspace ios/Empire.xcworkspace -scheme Empire \
  -configuration Release -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath dist/simulator CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

Install `dist/simulator/Build/Products/Release-iphonesimulator/Empire.app` on a booted iPhone Duo simulator. Use the pose controls in Xcode Device Hub to check the folded outer display and unfolded inner display. Open an action or Treasury before switching displays and confirm the same screen remains open. [Apple iPhone Duo simulator guidance](https://developer.apple.com/iphone-duo/prepare/) The Release configuration embeds the synthetic bundle for testing without a Metro server. `local.projectempire.preview` identifies this simulator prototype. Confirm the distribution identifier during the Apple signing approval step.

The owner is the sole intended user and private TestFlight is the distribution channel. The app currently has no Core transport, tokens, cache of live data, push delivery or action submissions. Apple signing, TestFlight upload, spending and external exposure require separate owner approval.
