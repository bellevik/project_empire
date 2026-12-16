# Current handoff

Branch `claude/p04-sensitive-actions`, created from `main` at `45cd620`. The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

## Next: owner decision on G2

The [G2 evidence review](P21-05.md) is in review. The TestFlight MVP, Action Center and ledger are verified. One gap holds the gate: the phone's Treasury screen and break-even panel show synthetic fixtures, because Core serves ledger reporting and Treasury only to the operator. The owner chooses between a new task adding two read-only mobile routes and live screens in build 10 (recommended, about 4 hours, changes the mobile API boundary) or a recorded exception. The review also asks the owner to promote, keep or drop the three open ideas, and notes that no TestFlight expiry reminder exists (build 9 lapses around 16 March 2027). The installed app is build `0.1.0 (9)`, and the next build number is 10. P08-01, racing-data permissions for G3, is unblocked and needs owner input. IG06 still waits for P16-02.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core, the worker, the mock scheduler and development PostgreSQL are stopped. The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with Shields Up restored, background Serve empty and the iPhone-only policy retained. Native PostgreSQL is 17.12. The development volume retains thirteen migrations. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. Migration `0014-push-notifications.sql` is committed but not yet applied to the development volume; `npm run core:migrate` applies it. The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build `0.1.0 (9)`.

## Last verified

- [P21-05](P21-05.md) reviewed G2 evidence. `npm run check` passed on a disposable PostgreSQL 17 cluster (43 Node, eight worker, 15 research tests), as did 18 app tests and the app type check. The cluster was removed. CI for the branch head was not checked because `gh` is not installed. 0 SEK.

- The owner closed P05-02 and P19-02 after build 9 checks. Life showed Last known Core offline. The downloaded APNs key was deleted.

- [P05-02](P05-02.md#physical-check-on-build-9) passed the physical push check on build 9 over the private tailnet. Apple accepted two test pushes. The tap opened the exact action, and offline the action could not be decided. Shields Up was restored, Serve removed and the scratch cluster deleted. 0 SEK.

- [P05-02](P05-02.md#verification) added the Core APNs sender, device registration, the test route and the CorePush app module. 43 Node tests on a disposable cluster, 18 app tests, the loopback drill and a warning-free simulator build passed. A probe with a zero device token got `BadDeviceToken` from production APNs, which shows Apple accepted the installed key. 0 SEK.

- [P05-02](P05-02.md#progress) added `scripts/apns-key.py` and the push runbook. Throwaway keys verified the curve check, owner-only modes, deletion prompt and overwrite refusal. 0 SEK.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
- P16-02 needs explicit real dispatch approval, authorized subscription access and a verified usage and reset snapshot. P07-01 needs the owner-designated existing repository or redacted contract.
