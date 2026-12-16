# Current handoff

Branch `claude/p04-sensitive-actions`, created from `main` at `45cd620`. The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

## Next: build 10 and the P04-03 phone check

The owner approved [P04-03](P04-03.md): live ledger and Treasury on the phone plus a TestFlight expiry reminder. The code is done and verified locally; the status is verifying. Next, the owner archives and uploads build 10 (`npm --prefix apps/ios run testflight:archive`, then `testflight:upload`; [release commands](../apps/ios/README.md#plan-archive-and-upload)). Then run `node tasks/verification/p04-mobile.ts --cellular` with Wi-Fi off and follow the four checks in [P04-03](P04-03.md#next-step). When they pass, the [G2 review](P21-05.md) goes back to the owner to close G2. The open ideas in [docs/ideas.md](../docs/ideas.md) still need the owner's promote, keep or drop answer. The installed app is build `0.1.0 (9)`. P08-01 (G3) needs owner input. IG06 still waits for P16-02.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core, the worker, the mock scheduler and development PostgreSQL are stopped. The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with Shields Up restored, background Serve empty and the iPhone-only policy retained. Native PostgreSQL is 17.12. The development volume retains thirteen migrations. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. Migration `0014-push-notifications.sql` is committed but not yet applied to the development volume; `npm run core:migrate` applies it. The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build `0.1.0 (9)`.

## Last verified

- [P04-03](P04-03.md#verification) added `GET /v1/mobile/ledger` and `GET /v1/mobile/treasury`, live Overview and Treasury screens, snapshot version 3 and the build expiry reminder. `npm run check` passed on a disposable cluster (44 Node, 8 worker, 15 research tests), as did the loopback drill, 23 app tests, the app type check and both exports. The cluster was removed. 0 SEK.

- [P21-05](P21-05.md) reviewed G2 evidence. `npm run check` passed on a disposable PostgreSQL 17 cluster (43 Node, eight worker, 15 research tests), as did 18 app tests and the app type check. The cluster was removed. CI for the branch head was not checked because `gh` is not installed. 0 SEK.

- The owner closed P05-02 and P19-02 after build 9 checks. Life showed Last known Core offline. The downloaded APNs key was deleted.

- [P05-02](P05-02.md#verification) added the Core APNs sender, device registration, the test route and the CorePush app module. 43 Node tests on a disposable cluster, 18 app tests, the loopback drill and a warning-free simulator build passed. A probe with a zero device token got `BadDeviceToken` from production APNs, which shows Apple accepted the installed key. 0 SEK.

- [P05-02](P05-02.md#progress) added `scripts/apns-key.py` and the push runbook. Throwaway keys verified the curve check, owner-only modes, deletion prompt and overwrite refusal. 0 SEK.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
- P16-02 needs explicit real dispatch approval, authorized subscription access and a verified usage and reset snapshot. P07-01 needs the owner-designated existing repository or redacted contract.
