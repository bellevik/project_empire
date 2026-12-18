# Current handoff

Branch `claude/p04-sensitive-actions`, created from `main` at `45cd620`. The [task index](../plan/index.yaml) holds task status and dependencies; full records for unfinished tasks are in [open.yaml](../plan/open.yaml). Older checkpoints are in [HISTORY.md](HISTORY.md), which sessions do not read at startup.

## Next: owner reviews P16-03; P16-04 needs reset times

The owner set a core-first focus on 17 December 2026: G3 (P07-01, P07-02) is deferred and DarkHorse stays disabled. The `focus` block in the [index](../plan/index.yaml) lists the core tasks. The owner closed P05-03 and P16-02 on 18 December 2026. [P16-03](P16-03.md) makes the coding agent replaceable ([ADR 0004](../docs/decisions/0004-replaceable-coding-agent.md)): Codex and Claude Code adapters, opt-in dispatch, usage recorded. It is verified locally and waits for review. [P16-04](../plan/open.yaml) (pacing from owner usage snapshots) is next and needs the exact five-hour and weekly reset times from Codex `/status`. IG06 and IG07 follow. [P20-03](P20-03.md) needs the owner-run lost-device drill and the scheduled-backup decisions. Three open ideas in [docs/ideas.md](../docs/ideas.md) need the owner's answer. The installed app is build `0.1.0 (10)`; the next build number is 11, and build 10 expires around 16 March 2027.

Owner ideas live in [docs/ideas.md](../docs/ideas.md). The owner runs signed iOS builds and TestFlight uploads from Terminal. Agents commit and push the working branch.

## Local state

Core, the worker, the mock scheduler and development PostgreSQL are stopped. The three temporary reboot jobs, isolated database and credentials were removed. Tailscale 1.106.5 is running with Shields Up restored, background Serve empty and the iPhone-only policy retained. Native PostgreSQL is 17.12. The development volume retains thirteen migrations. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The [synthetic dashboard preview](P04-PREVIEW.md) and [Expo prototype](P04-01.md) are available locally. Both preview servers and the disposable PostgreSQL test clusters are stopped. Migrations `0014-push-notifications.sql`, `0015-push-policy.sql` and `0016-agent-runs.sql` are committed but not yet applied to the development volume; `npm run core:migrate` applies them. The APNs key is installed at `~/Library/Application Support/Empire/apns/` ([runbook](../docs/runbooks/push-notifications.md)). The installed app is TestFlight build `0.1.0 (10)`. The build 10 cellular drill was stopped on 16 December 2026 at about 09:10 Stockholm time. Afterwards ports 4310, 4311 and 55433 were free, `.dev/mobile-drill/` was gone, Shields Up was on and Serve had no configuration.

## Last verified

- [P16-03](P16-03.md#verification-18-december-2026) added replaceable Codex and Claude Code adapters, opt-in dispatch and usage records. `npm run check` passed on a disposable PostgreSQL 17 cluster (52 Node, eight worker, 15 research tests); the cluster was removed. No real agent ran. 0 SEK.

- [P16-02](P16-02.md#real-harmless-task-18-december-2026) ran one owner-approved read-only Codex task: CLI 0.179.0-alpha.5.1 signed in with ChatGPT, no API key, exit 0 in 3 s, exact `EMPIRE_SMOKE_OK`, 12,148 input and 9 output tokens. Found that stdin must be closed. Owner snapshot: both windows at 100% after a reset. 0 SEK.

- [P05-03](P05-03.md#verification-17-december-2026) added the automatic push policy: quiet hours, consented critical bypass, weekly digest and one notice per fact. `npm run check` passed on a disposable PostgreSQL 17 cluster (48 Node, eight worker, 15 research tests); the cluster was removed. 0 SEK.

- [P08-01](P08-01.md#outcome-16-december-2026) is complete: DarkHorse is disabled, not removed, for lack of compliant data, and P08-02 is blocked. The specification carries the status and an idea records possible future approaches. 0 SEK.

- [P08-01](P08-01.md#findings-16-december-2026-read-only-no-login-0-sek) read ATG's account terms: automated copying or extraction is banned and database rights are reserved, with no private-use exception. Owner answers and proposed scope recorded. A dataset search on Kaggle, Hugging Face, Zenodo, Figshare and papers found no openly licensed Swedish race-by-race data. 0 SEK.

Earlier checkpoints: [HISTORY.md](HISTORY.md).

## Open items

- [P20-03](P20-03.md) still needs lost-device evidence.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
P07-01 needs the owner-designated existing repository or redacted contract.
