# Empire iOS

The Expo app uses bundled synthetic examples. Overview shows qualifying profit, the 900 SEK target, system health and the next owner decision. Projects, Actions, Discover, Life, Treasury and Intelligence display the same local dataset. Settings switches to a fixed last-known snapshot so the read-only offline presentation can be exercised without changing network settings.

From the repository root, with the Node version from `.nvmrc`:

```sh
npm --prefix apps/ios ci --ignore-scripts --no-audit --no-fund
npm --prefix apps/ios run check
npm --prefix apps/ios run bundle:ios
npm --prefix apps/ios run bundle:web
python3 -B -m http.server 4312 --bind 127.0.0.1 --directory apps/ios/dist/web
```

Open [the loopback web preview](http://127.0.0.1:4312/). In Settings, show the offline example, then open the action detail and verify the last-known timestamp and disabled approval. Check Overview and Treasury at narrow and wide viewport widths, then switch the system between dark and light mode. Stop the loopback server with Ctrl-C.

The iOS bundle command verifies Metro output without signing. A simulator build requires a matching Xcode installation, an installed iOS Simulator runtime and the native tools required by Expo. [Expo local development](https://docs.expo.dev/guides/local-app-development/)

The app currently has no Core transport, tokens, persistent cache, push delivery or action submissions. The offline switch exercises the presentation using a bundled example. The synthetic prototype is for local development. Apple signing, TestFlight upload, spending and external exposure require separate owner approval.
