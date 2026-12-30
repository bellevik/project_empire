# Current handoff

Branch `main`. The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

**Scope (owner, 30 December 2026):** this repository builds the Empire app and its Core. Apps, games and services are created in their own repositories. Each connects back for revenue tracking either automatically (project contract and ledger API) or by the owner entering it manually, depending on the product.

## Next: P09-04 owner steps (first real scheduled research run)

[P09-04](P09-04.md) is implemented and verified locally (`fdbfa3d`, status `verifying`). The scheduler plans runs from the owner's schedule file and queues a gateway-routed `research.collect` task for the coding agent. The usage governor paces the task, and its check imports the agent's packets at 0 SEK and triages them for the phone's research review. No real agent has run. Acceptance needs the [owner steps](P09-04.md#remaining-for-acceptance-owner):

1. Approve web search for the unattended collection agent. This is a security boundary change.
2. Write the schedule from the [example](../docs/runbooks/research-schedule.example.json).
3. Record a fresh Codex usage snapshot.
4. Start the first collection, with `node scripts/always-on.ts research-install` or one `research-plan` plus `tick`.
5. Check the items on the phone. No new build is needed.

[Runbook](../docs/runbooks/scheduled-research.md). P12-02 (original concepts from patterns and cycles) waits for P09-04. The owner wants Core kept as the focus.

Games (P22) status: P22-01 to P22-03 complete and merged; [game briefs](../docs/games/README.md) for Pour Tones and Epoch Hop (Godot, Android kept possible). P22-04 (ledger import of game payouts, synthetic fixtures first) is ready. P22-05 waits for a released game. P22-06 (legal research) and P22-07 (a shared games playbook repository with the rules, a brief template, a guide AI agents follow to plan and build any new game, and the legal checklists) are on hold until the owner asks. Games are built in their own repositories.

The owner set a core-first focus on 17 December 2026: G3 is deferred and DarkHorse stays disabled. The owner installed build `0.1.0 (11)` (archived from `4874b67`) on 19 December 2026 and the [phone check](IG06.md#phone-check-on-build-11-19-december-2026) passed for [IG06](IG06.md) (Intelligence dashboard), [IG07](IG07.md) (model reviews panel) and [IG08](IG08.md) (research review under Discover). The owner marked all three complete on 19 December 2026. [P05-04](P05-04.md) (mark actions done on the phone, promoted by the owner on 19 December 2026) passed its [phone check on build 12](P05-04.md#phone-check-on-build-12-19-december-2026), and the owner marked it complete on 19 December 2026. The owner merged it into `main` (PR #3). The owner applied migrations 0014 to 0021 on 19 December 2026: the development volume holds all 21, and `gateway_models` has rules `1` active for the four routine tasks. Real Core can now collect outcomes and review drift. The owner recorded a Codex `/status` reading on 19 December 2026 at 15:53 Stockholm time: 0% used in both windows, five-hour reset 20:52 and weekly reset 25 December 16:52. Normal Codex tasks may run. A Claude Code reading is optional. [P05-05](P05-05.md) (always-on Core for the phone, asked for by the owner on 28 December 2026) is set up: the owner applied migration 0022, installed the Core LaunchAgent, opened the private route and paired build 13 on 28 December 2026. Build 14 [passed the recheck](P05-05.md#phone-check-on-build-14-29-december-2026) on 29 December 2026: one Touch ID prompt on unlock, and the Overview message after a Mac revoke. One cosmetic finding, a page flicker after cancelling the renewal prompt, is [fixed for build 15](P05-05.md#phone-check-on-build-14-29-december-2026). Pull to refresh, asked for by the owner on 29 December 2026, is also in source for build 15. Both [passed on build 15](P05-05.md#phone-check-on-build-15-29-december-2026) on 29 December 2026, and the owner marked P05-05 complete on 29 December 2026. The fix for a strip at the bottom of every screen (owner report, 29 December 2026) [passed on build 16](P05-05.md#phone-check-on-build-16-30-december-2026) on 30 December 2026. [P09-03](P09-03.md), the first real research run (20 public sources, 20 December 2026), was [reviewed blind by the owner](P09-03.md#owner-review-29-december-2026) on 29 December 2026. The owner marked it complete on 30 December 2026. The [next-run terms](P09-03.md#completion-and-next-run-terms-30-december-2026) are recorded, and none of its problems has become an opportunity review without the owner's approval. [P20-03](P20-03.md) needs the owner-run lost-device drill and the scheduled-backup decisions. Two open ideas in [docs/ideas.md](../docs/ideas.md) need the owner's answer; the games idea was promoted to P22. The owner installed build `0.1.0 (12)` on 19 December 2026. The owner installed build 13 on 28 December 2026 and build 14 on 29 December 2026. The owner installed build 15 (from `9b1f646`) on 29 December 2026. The owner installed build 16 (from `f6b1084`) on 30 December 2026. The next build number is 17, and build 12 expires around 19 March 2027.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core runs always-on as the login LaunchAgent `org.projectempire.core`, with the private Serve route open and Shields Up off ([runbook](../docs/runbooks/always-on-core.md)); the phone is paired again (build 14, 29 December 2026). The worker and the mock scheduler are stopped. The research scheduler login job (`org.projectempire.scheduler`) is not installed, and no research schedule file exists, so scheduled research is off. Development PostgreSQL is running in Docker Desktop on 127.0.0.1:55432 (started by the owner on 19 December 2026). The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with the iPhone-only policy retained. Native PostgreSQL is 17.12. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. All 22 migrations are applied to the development volume (0022 on 28 December 2026). The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build 16, installed 30 December 2026. The cellular drill is no longer needed for phone checks while always-on Core runs; it conflicts with it on ports 4310 and 4311.

## Last verified

- [P09-04](P09-04.md#verification-30-december-2026) scheduled research: planner, `research.collect` route, web flag for collection only, `collect-import` check, optional `org.projectempire.scheduler` login job (not installed). `npm run check` passed: 70 Node, eight worker, 24 research tests, including prompt-injection and budget fixtures with a stand-in agent. No real agent ran. 0 SEK.

- Plan updated on 30 December 2026: P09-04 and P12-02 added to the Core focus, P22 specification says game research runs inside Empire and seeks original concepts. Plan files parse. 0 SEK.

- [P22-03 briefs](../docs/games/README.md): written from P22-01 and P22-02; Epoch Hop and Pour Tones returned no App Store match on 30 December 2026 (not a trademark check). Plan files parse. 0 SEK.

- [P22-01 collection](P22-01.md#collection-30-december-2026): 20 packets, three spot-checked against their pages, dry run on a copy, then run created, enqueued and triaged; `run-show` reports 20 items and 0 SEK spent. 0 SEK.

- Games idea promoted to [P22](../docs/plan/p22-games.md): specification, six tasks in the index and open.yaml, the idea moved to Promoted. Both YAML files parse. Plan change only. 0 SEK.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
P07-01 needs the owner-designated existing repository or redacted contract.
