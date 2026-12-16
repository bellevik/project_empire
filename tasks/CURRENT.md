# Current handoff

Branch `claude/p04-sensitive-actions`, created from `main` at `45cd620`. The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

## Next: owner decides DarkHorse after the dataset search

G3 is current. [P08-01](P08-01.md#owner-decision-and-dataset-search-16-december-2026) is running. ATG's terms ban automated extraction and copying, the owner declines to email rights holders or pay for data, and no openly licensed Swedish race-by-race dataset exists among the candidates checked. The recommended outcome is to record DarkHorse as disabled for lack of compliant data, which completes P08-01; the owner decides. P07-02 waits for P07-01 (owner-designated investment repository or redacted contract). The three open ideas in [docs/ideas.md](../docs/ideas.md) still need the owner's answer. The installed app is build `0.1.0 (10)`; the next build number is 11, and build 10 expires around 16 March 2027. IG06 still waits for P16-02.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core, the worker, the mock scheduler and development PostgreSQL are stopped. The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with Shields Up restored, background Serve empty and the iPhone-only policy retained. Native PostgreSQL is 17.12. The development volume retains thirteen migrations. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. Migration `0014-push-notifications.sql` is committed but not yet applied to the development volume; `npm run core:migrate` applies it. The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build `0.1.0 (10)`. The build 10 cellular drill was stopped on 16 December 2026 at about 09:10 Stockholm time. Afterwards ports 4310, 4311 and 55433 were free, `.dev/mobile-drill/` was gone, Shields Up was on and Serve had no configuration.

## Last verified

- [P08-01](P08-01.md#findings-16-december-2026-read-only-no-login-0-sek) read ATG's account terms: automated copying or extraction is banned and database rights are reserved, with no private-use exception. Owner answers and proposed scope recorded. A dataset search on Kaggle, Hugging Face, Zenodo, Figshare and papers found no openly licensed Swedish race-by-race data. 0 SEK.

- The owner closed P04-03, P21-05 and G2 on 16 December 2026. Both records moved to `done.yaml`, the index lines are complete and `current_gate` is G3. Plan YAML parsed. 0 SEK.

- [P04-03](P04-03.md#physical-check-on-build-10) passed on build 10 over cellular: live December coverage, Treasury **Not verified** with reasons and the Mac mini goal, **Last known Core** after an offline relaunch, and the build expiry in Settings. 0 SEK.

- [P21-05](P21-05.md) reviewed G2 evidence. `npm run check` passed on a disposable PostgreSQL 17 cluster (43 Node, eight worker, 15 research tests), as did 18 app tests and the app type check. The cluster was removed. CI for the branch head was not checked because `gh` is not installed. 0 SEK.

- The owner closed P05-02 and P19-02 after build 9 checks. Life showed Last known Core offline. The downloaded APNs key was deleted.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
- P16-02 needs explicit real dispatch approval, authorized subscription access and a verified usage and reset snapshot. P07-01 needs the owner-designated existing repository or redacted contract.
