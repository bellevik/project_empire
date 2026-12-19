# Current handoff

Branch `claude/p04-sensitive-actions`, created from `main` at `45cd620`. The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

## Next: apply migrations 0014 to 0021; Codex usage reading

The owner set a core-first focus on 17 December 2026: G3 is deferred and DarkHorse stays disabled. The owner installed build `0.1.0 (11)` (archived from `4874b67`) on 19 December 2026 and the [phone check](IG06.md#phone-check-on-build-11-19-december-2026) passed for [IG06](IG06.md) (Intelligence dashboard), [IG07](IG07.md) (model reviews panel) and [IG08](IG08.md) (research review under Discover). The owner marked all three complete on 19 December 2026. No core-focus task is left for an agent; remaining work needs the owner. Migrations 0014 to 0021 are still unapplied on the development volume: start Docker Desktop, then `docker --context desktop-linux compose up -d --wait --wait-timeout 60 db` and `npm run core:migrate`. Real Core needs them before it collects outcomes or reviews drift; build 11 can read Core-raised actions, so drift reviews may now run. A Codex `/status` reading is still needed before normal Codex tasks run. Real research reviews need a triaged research run on the Mac; there are none yet. [P20-03](P20-03.md) needs the owner-run lost-device drill and the scheduled-backup decisions. Three open ideas in [docs/ideas.md](../docs/ideas.md) need the owner's answer. The next build number is 12, and build 11 expires around 19 March 2027.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core, the worker, the mock scheduler and development PostgreSQL are stopped. The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with Shields Up restored, background Serve empty and the iPhone-only policy retained. Native PostgreSQL is 17.12. The development volume retains thirteen migrations. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. Migrations `0014-push-notifications.sql`, `0015-push-policy.sql`, `0016-agent-runs.sql`, `0017-agent-usage.sql`, `0018-gateway-routes.sql`, `0019-gateway-models.sql`, `0020-core-actions.sql` and `0021-gateway-outcomes.sql` are committed but not yet applied to the development volume; `npm run core:migrate` applies them. The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build `0.1.0 (11)`, installed 19 December 2026. The build 11 cellular drill was stopped on 19 December 2026. Afterwards ports 4310, 4311 and 55433 were free, `.dev/mobile-drill/` was gone, Shields Up was on and Serve had no configuration.

## Last verified

- [Build 11 phone check](IG06.md#phone-check-on-build-11-19-december-2026): over cellular with Wi-Fi off, Intelligence showed four panels with Model reviews all *Not reviewed* and both agents needing a usage reading; Discover reviewed three synthetic research items blind, nothing left, buttons disabled offline; the drill printed `filtered → relevant` for the missed item. Host restored: Shields Up on, Serve empty, ports 4310, 4311 and 55433 free, `.dev/mobile-drill/` gone. 0 SEK.

- [IG08](IG08.md#verification-19-december-2026) research filter review on the phone: a blind `review-queue` in the research CLI, `GET /v1/mobile/research` and `POST /v1/mobile/research/reviews` in Core, and a **Discover → Research review** panel. A review through Core becomes a verified outcome at the next collection. `npm run check` passed on a disposable PostgreSQL 17 cluster (63 Node, eight worker, 17 research tests); 30 app tests, the app type check and an iOS bundle export passed; the drill loopback passed. The cluster was removed. 0 SEK.

- [IG07](IG07.md#automatic-verified-outcomes-19-december-2026) automatic verified outcomes: research filter reviews export as hashed outcomes, Core collects them hourly and reviews drift weekly into the Action Center. `npm run check` passed on a disposable PostgreSQL 17 cluster (61 Node, eight worker, 16 research tests); 28 app tests passed; the cluster was removed. 0 SEK.

- [IG07](IG07.md#action-center-and-push-19-december-2026) Action Center and push: a drift alert opens a Core-raised item that push sends, and a rollback or promotion closes it; the `Action` contract gains `source`. `npm run check` passed on a disposable PostgreSQL 17 cluster (60 Node, eight worker, 15 research tests); 28 app tests passed; the cluster was removed. 0 SEK.

- [IG07](IG07.md#phone-19-december-2026) phone: drift alerts on Overview's System health panel and a Model reviews panel on Intelligence; snapshot version 5. 27 app tests, the app type check and an iOS bundle export passed; no simulator or signed build. 0 SEK.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
P07-01 needs the owner-designated existing repository or redacted contract.
