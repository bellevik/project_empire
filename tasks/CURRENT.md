# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## Resume with P03-01

Start with the [project integration specification](../docs/plan/p03-project-contract.md) and the [Core worker evidence](P02-02.md). Publish the API contract and build a synthetic adapter that registers, reports heartbeats, and replays after disconnecting. P06-01 and P16-01 also meet their task graph dependencies for the local journal and fake-CLI scheduler.

## Last verified

- [P02-02](P02-02.md) is complete. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48743906700) passed the audit and durable job checks. Core, the worker, and PostgreSQL are stopped. The development volume retains both Core migrations. Use the [local development runbook](../docs/runbooks/local-development.md) to restart.
- [P02-01](P02-01.md) verified the authenticated API and initial migration on the Mac mini and in GitHub Actions.
- [P01-01](P01-01.md) verified the pinned PostgreSQL development database, its loopback-only host binding, and password enforcement.
- [IG01](IG01.md) and [IG02](IG02.md) provide the local router and rules worker. The six routing tests and five worker tests passed during P01-01 verification.

## Open items

- [G0](G0.md) stays open while the owner confirms the existing investment-bot workload and Codex usage window. Existing limits are 0 SEK in new spend and manually initiated Codex work. IG03 benchmarking waits for G0 closure.
