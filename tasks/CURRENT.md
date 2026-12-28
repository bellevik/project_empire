# Current handoff

Branch `claude/p05-manual-completion`, created from `main` at `96b88b9` after the owner merged `claude/p04-sensitive-actions` (PR #2). The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

## Next: owner sets up always-on Core (P05-05), builds 13, then reviews P09-03 in the app

The owner set a core-first focus on 17 December 2026: G3 is deferred and DarkHorse stays disabled. The owner installed build `0.1.0 (11)` (archived from `4874b67`) on 19 December 2026 and the [phone check](IG06.md#phone-check-on-build-11-19-december-2026) passed for [IG06](IG06.md) (Intelligence dashboard), [IG07](IG07.md) (model reviews panel) and [IG08](IG08.md) (research review under Discover). The owner marked all three complete on 19 December 2026. [P05-04](P05-04.md) (mark actions done on the phone, promoted by the owner on 19 December 2026) passed its [phone check on build 12](P05-04.md#phone-check-on-build-12-19-december-2026), and the owner marked it complete on 19 December 2026. The owner merged it into `main` (PR #3). The owner applied migrations 0014 to 0021 on 19 December 2026: the development volume holds all 21, and `gateway_models` has rules `1` active for the four routine tasks. Real Core can now collect outcomes and review drift. The owner recorded a Codex `/status` reading on 19 December 2026 at 15:53 Stockholm time: 0% used in both windows, five-hour reset 20:52 and weekly reset 25 December 16:52. Normal Codex tasks may run. A Claude Code reading is optional. [P05-05](P05-05.md) (always-on Core for the phone, asked for by the owner on 28 December 2026) is built and verified locally. It needs the owner's [setup steps](P05-05.md#owner-steps): migration 0022, `node scripts/always-on.ts install` and `expose`, build 13 and one pairing. The phone then renews its session with Touch ID, with no drill. [P09-03](P09-03.md), the first real research run (20 public sources across the owner's three directions, 20 December 2026), is triaged in `.dev/research.sqlite3` and waits for the owner's blind review on the phone, in the app once P05-05 is set up, or with `node tasks/verification/p04-mobile.ts --cellular --owner-research=p09-03-first-real`. [P20-03](P20-03.md) needs the owner-run lost-device drill and the scheduled-backup decisions. Two open ideas in [docs/ideas.md](../docs/ideas.md) need the owner's answer. The owner installed build `0.1.0 (12)` on 19 December 2026. The next build number is 13 (needed for P05-05), and build 12 expires around 19 March 2027.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core, the worker and the mock scheduler are stopped. Development PostgreSQL is running in Docker Desktop on 127.0.0.1:55432 (started by the owner on 19 December 2026). The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with Shields Up restored, background Serve empty and the iPhone-only policy retained. Native PostgreSQL is 17.12. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. All 21 migrations are applied to the development volume (19 December 2026). The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build `0.1.0 (12)`, installed 19 December 2026. The build 12 cellular drill was stopped on 19 December 2026. Afterwards ports 4310, 4311 and 55433 were free, `.dev/mobile-drill/` was gone, Shields Up was on and Serve had no configuration.

## Last verified

- [P05-05](P05-05.md#verification-28-december-2026) always-on Core: Touch ID session renewal (migration 0022, two mobile routes, app renewal flow) and `scripts/always-on.ts` for a login LaunchAgent and the private route. `npm run check` passed (65 Node, eight worker, 17 research tests); 33 app tests, type checks, an iOS bundle export and the drill loopback passed. Nothing installed or exposed yet. 0 SEK.

- [P09-03](P09-03.md#collection-20-december-2026) first real research run: 20 public sources collected and spot-checked, enqueued at 0 SEK and triaged; 20 items pending review. The phone drill gained `--owner-research=RUN` to serve the owner's store; drill type check and loopback passed. 0 SEK.

- [Build 12 phone check](P05-04.md#phone-check-on-build-12-19-december-2026): over cellular with Wi-Fi off, the phone marked the synthetic step done and the drill printed `action.complete_manually core-mobile`; an approval still went through Touch ID. Host restored: Shields Up on, Serve empty, ports 4310, 4311 and 55433 free, `.dev/mobile-drill/` gone. 0 SEK.

- [P05-04](P05-04.md#verification-19-december-2026) mark done on the phone: a **Mark done** panel on action details with evidence and optional minutes; Core already accepted `complete_manually` on the mobile route, now covered by a PostgreSQL test with `core-mobile` provenance. `npm run check` passed (64 Node, eight worker, 17 research tests); 32 app tests, the app type check, an iOS bundle export and the drill loopback passed. 0 SEK.

- [Build 11 phone check](IG06.md#phone-check-on-build-11-19-december-2026): over cellular with Wi-Fi off, Intelligence showed four panels with Model reviews all *Not reviewed* and both agents needing a usage reading; Discover reviewed three synthetic research items blind, nothing left, buttons disabled offline; the drill printed `filtered → relevant` for the missed item. Host restored: Shields Up on, Serve empty, ports 4310, 4311 and 55433 free, `.dev/mobile-drill/` gone. 0 SEK.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
P07-01 needs the owner-designated existing repository or redacted contract.
