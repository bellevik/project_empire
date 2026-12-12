# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## Resume with P18-02

The P20-01, P18-01, and P20-02 batch is complete locally. P18-02 is ready. Start with the [termination specification](../docs/plan/p18-termination.md) and [lifecycle evidence](P18-01.md). P20-03 still depends on P01-02 and P01-03. P16-02 still depends on IG04 and G0-06. P04-01 still depends on P01-02, with P05-02 and P19-02 following P04-01.

Core, the worker, the mock scheduler, and PostgreSQL are stopped. The development volume retains thirteen migrations. Sentinel was idle at the final readiness check. Restart using the [local development runbook](../docs/runbooks/local-development.md).

## Last verified

- [P20-02](P20-02.md) passed the full local suite and development upgrade. The drill held new mock dispatch, surfaced project outcomes and heartbeat gaps, and required a separate operator resume for affected projects.

- [P18-01](P18-01.md) passed the full local suite and the development upgrade. A simulated cap breach paused one project and preserved ledger evidence.
- [P20-01](P20-01.md) passed the full local suite. Hosted CI was unverified because automatic approval review rejected the branch push.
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

- The three batch checkpoints are local. Automatic approval review rejected the GitHub push because authorization for the remote export was unconfirmed. Hosted CI for this batch was unverified.

- [G0](G0.md) stays open while the owner confirms the existing investment-bot workload and Codex usage window. Existing limits are 0 SEK in new spend and manually initiated Codex work. IG03 benchmarking waits for G0 closure.
