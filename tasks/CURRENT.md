# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## G1 and first experiment decisions

IG04 and IG05 verified rules and defer and the three routine call sites. Both IG03 candidates remain ineligible. The owner approved the private drill categories, and the live iPhone and MacBook tests passed. The iPhone-only HTTPS grant is saved. Reboot recovery and resolution of the public WAN criterion are outstanding. [P01-03](P01-03.md) is complete after the encrypted NAS restore and independent credential checks. [P21-01](P21-01.md) keeps G1 open on the remaining P01-02 evidence. The Foundation private desk test met its stop rule and P14-01 remains blocked.

The mock scheduler and development PostgreSQL are stopped. The three temporary reboot jobs were loaded, but the original PostgreSQL job fails to start and its dependent Core and worker jobs are not ready. The corrected jobs await reload. The Mac has Tailscale 1.106.5 and native PostgreSQL 17.12. Tailscale is running with Shields Up enabled and an empty Serve configuration. The iPhone-only HTTPS policy is saved. The development volume retains thirteen migrations. Research evidence lives at `.dev/research.sqlite3` and is reproducible from the committed packets. The separate synthetic preview was left visible in the ChatGPT browser on the Mac at `http://127.0.0.1:4311/`.

## Last verified

- [P01-02](P01-02.md#reboot-startup-preflight) staged and linted three temporary system startup jobs and passed a local service restart. The owner loaded the system jobs, where PostgreSQL exited without a locale. A disposable minimal-environment check passed with the explicit locale now in the fixture. The corrected jobs await the owner running `reload.zsh` from `.dev/p01-02-reboot-I2Ubw2`. No reboot occurred.

- [P01-02](P01-02.md#wan-scope-preflight) reviewed the ASUS XT8 in read-only mode. The router uses shared WAN IPv4 space with IPv6 disabled. Its WAN web admin setting is enabled on 8443. There is no identified owner-assigned public test target, and the external reachability check remains unverified.

- [P01-02](P01-02.md#live-private-access-drill) verified iPhone HTTPS 401 and 200 through Serve and recorded the owner's MacBook port-443 timeout. The isolated loopback preflight verified thirteen migrations, authentication and a synthetic audited job. The drill was closed and cleanup verified.

- [P01-02](P01-02.md#tailnet-enrollment-preflight) verified the three drill devices, saved the owner-approved iPhone-only HTTPS rule and four policy assertions, and confirmed HTTPS certificates enabled after the owner accepted the public hostname disclosure.

- [P01-02](P01-02.md#tailnet-enrollment-preflight) refreshed Tailscale and PostgreSQL at 0 SEK and passed the isolated loopback rehearsal with a 53 ms operator-token rotation, including the audit, job and event checks. The [preflight checkpoint](https://github.com/bellevik/project_empire/actions/runs/49134062067) passed CI at `3c0d245`.

- [P01-03](P01-03.md#independent-nas-sign-in-verified) verified a read-only signed SMB volume query after the owner entered the NAS password from Apple Passwords in Terminal. The fresh temporary credential and its directory were removed. The check used 0 SEK and started no Empire services.

- [P01-03](P01-03.md#replacement-recipient-verified) verified the owner restored a synthetic NAS archive with the synced v2 Apple Passwords key. The simulated RPO was 0.492 s and the simulated RTO was 26.932 s, including the owner's retrieval and passphrase actions. The recipient fingerprint is recorded. The [replacement-recipient checkpoint](https://github.com/bellevik/project_empire/actions/runs/49130235011) passed at `bb12e3b`.

- [P01-03](P01-03.md) verified terminal-only SMB and encrypted NAS readback after the synthetic source cluster was removed. It restored the data into a separate native PostgreSQL cluster and checked Core readiness, the registry, audit/job/event history and the research claim. Synthetic RPO was 0.548 s and synthetic RTO was 1.525 s. The test object, temporary clusters and local scratch were removed. The [credential design checkpoint](https://github.com/bellevik/project_empire/actions/runs/49089162017) passed CI at `6764019`.

- [P01-03](P01-03.md) resolved the NAS over Bonjour, observed guest authentication denial, and found no mounted shares. The owner requires scripted scheduled backups. The [runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups) records a scoped NAS account and private credential-file design. The previous NAS discovery checkpoint passed [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/49031275346) at `9253031`.

- [P01-03](P01-03.md) discovered one SMB service through Bonjour and confirmed there was no mounted network share. Once the owner signs in to the intended NAS share, continue with the [encrypted backup and restore runbook](../docs/runbooks/recovery.md#read-back-and-restore-an-encrypted-backup). The previous preview and operator-recovery checkpoint passed [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/49016746747) at `3a72ca6`.

- [P04-PREVIEW](P04-PREVIEW.md) opened and visually verified the static browser preview with project list, system health and next owner decision. New spend was 0 SEK.

- [P01-02](P01-02.md) verified FileVault was off. [P20-03](P20-03.md) rehearsed operator-token replacement over localhost and completed the synthetic audited job. The old token returned 401, the new token returned 200, and the isolated cluster released its port. Local checks passed with 35 Node, eight gateway-worker and 15 research tests. The opening [CI run](https://github.com/bellevik/project_empire/actions/runs/49001852421) passed.

- [P13-02](P13-02.md) recorded the owner's exact scope. The [desk test](P13-02-desk-test.md) found eight of ten states covered in a fixed sample of free patterns and stopped. The previous checkpoint passed [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48999084327) at `fa820da`.

- [P20-03](P20-03.md) prepared the restore, reboot and lost-device runbook. Operational RPO and RTO are unverified.

- [P16-02](P16-02.md) verified CLI version 0.177.1 and help, reviewed the official documentation, and passed mock quota deferral, durable pause and unknown-usage checks. The full local suite passed with 35 Node, eight worker and 15 research tests. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48996694430) passed at the opening tip `e845aba`.

- [P07-01](P07-01.md) inspected Empire's reporting contract and searched available repository metadata. The owner-confirmed source contract remains missing.

- [P13-02](P13-02.md) replayed both independently reviewed proposals in the working research store and twice in a fresh store. Both commercial screens remain at needs review and all six forecasts are unsupported.

- [P01-03](P01-03.md) restored 31 PostgreSQL tables and a SQLite sentinel to separate local targets. Both damaged encrypted snapshots were rejected.

- [IG05](IG05.md) passed 35 Node, eight worker and 15 research tests. Research triage, error classification and action prioritization accepted local rules with zero Codex calls.

- [IG04](IG04.md) passed eight Python and seven Node tests for rules-only admission, scoped caching, pressure, offline operation, and quota deferral. No model was provisioned.

- [IG03](IG03.md) benchmarked two offline classifiers against rules and majority. Both stayed below 24 MiB peak RSS and 0.11 ms worst-family p95, and neither qualified for shadow. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48989023778) passed at `97bd2f6`.

- [P12-01](P12-01.md) screened Cue Handoff and Garden Postcard. Both have a sourced prior-art check, a testable distribution path or blocker, and a 0 SEK falsification test. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48983769715) passed at `473e260`.

- [P11-01](P11-01.md) replayed 16 sourced observations for nine historical cases. The library links each outcome to a transferable mechanism and a failure check. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48983606249) passed at `17fd9ac`.
- [P10-01](P10-01.md) compared three Foundation candidates through the research screen. The itch.io kit is the first research priority. Etsy listing spend exceeds the cap, and Gumroad needs a direct acquisition channel. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48983395464) passed at `6cda4a9`.

- [P13-01](P13-01.md) passed the full local suite and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48969673612) at `f7ab5c0`. A synthetic opportunity with a perfect score still failed screening, and later contradictory evidence changed a forecast's support label.
- [P09-02](P09-02.md) passed the full local suite and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48968555864). Synthetic intake respected the zero-spend and item caps, and a reviewer recovered a relevant filtered item.
- [P09-01](P09-01.md) passed the full local suite and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48967823430). A synthetic claim report retained its source editions and surfaced conflicting evidence.
- [G0](G0.md) recorded the owner-confirmed caps, manual Codex policy, and ordinary Mac mini load without an active investment bot. The gate check verified the task graph and its references. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48967453792) passed at `e1f2405`.

- [P18-02](P18-02.md) passed the full local suite and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48964804809) at `0da9d98`. A synthetic archive retained the obligations, registry, and journal. Lifetime profit reflected a correction posted after archival.

- [P20-02](P20-02.md) passed the full local suite and development upgrade. The drill held new mock dispatch, surfaced project outcomes and heartbeat gaps, and required a separate operator resume for affected projects. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48957043066) passed at `d50371e` for the previous batch.
- [P18-01](P18-01.md) passed the full local suite and the development upgrade. A simulated cap breach paused one project and preserved ledger evidence.
- [P20-01](P20-01.md) passed the full local suite. The hosted run at `d50371e` also covered its boundary checks.
- [P16-01](P16-01.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48853215596) for deterministic routing, dependencies, verification, bounded retries, lease recovery, simulated usage pause, timeout, and cancellation.
- [P19-01](P19-01.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48843726303) for verified financial progression, excluded sources, corrections, later losses, closed-month qualifications, and concurrent replay.
- [P05-01](P05-01.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48841133214) for event and decision replay, reviewed destinations, expiry, manual completion, and audit atomicity.
- [P06A-02](P06A-02.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48839121233) for confirmed withdrawals, competing requests, reversals, reservations, and the 30,000 SEK goal fixture.
- [P06A-01](P06A-01.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48826786238) for the profit and cash limits, tax and reserves, unsettled revenue, prior losses, and missing or stale evidence.
- [P06-02](P06-02.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48823627909) for statement reconciliation, monthly close and correction, break-even, single subscription deduction, and CSV export.
- [P06-01](P06-01.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48800742297) for exact currency amounts, source deduplication, journal reversals, append-only enforcement, and audit rollback.
- [P03-02](P03-02.md) passed local checks and [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48798189239) for project isolation, credential rotation, command expiry, acknowledgement replay, and SDK compatibility.
- [P03-01](P03-01.md) is complete. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48768812836) passed the OpenAPI type check and adapter replay tests.
- [P02-02](P02-02.md) verified the audit and durable job checks locally and in GitHub Actions.
- [P02-01](P02-01.md) verified the authenticated API and initial migration on the Mac mini and in GitHub Actions.
- [P01-01](P01-01.md) verified the pinned PostgreSQL development database, its loopback-only host binding, and password enforcement.
- [IG01](IG01.md) and [IG02](IG02.md) provide the local router and rules worker. The six routing tests and five worker tests passed during P01-01 verification.

## Open items

- Resume with [P01-02](P01-02.md#reboot-startup-preflight) by verifying that the locale-corrected jobs loaded and running the fixture's pre-reboot verification. Preserve the existing remote desktop session independently of the drill. Coordinate private HTTPS availability across the reboot and an owner window after authenticated access and local recovery preflight pass. Keep the public reachability check unverified until there is an authorized target or a gate decision on the shared WAN address. Capture overlapping [P20-03](P20-03.md) observations once, then review [P21-01](P21-01.md) against all G1 criteria. P04-01 depends on P01-02, with P05-02 and P19-02 following P04-01.
- Scheduled backups remain pending exact scope, verification of the long-lived job account's restricted permissions, archive retention, and a client check under the intended job identity with the graphical session closed. [Recovery runbook](../docs/runbooks/recovery.md#credential-setup-for-unattended-nas-backups).
- The Foundation desk test is stopped. P14-01 needs a passing approved experiment and separate prototype approval.
- P16-02 needs explicit real dispatch approval, authorized subscription access and a verified usage and reset snapshot. P07-01 needs the owner-designated existing repository or redacted contract.
