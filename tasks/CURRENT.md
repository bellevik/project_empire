# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## Resume with P03-02

Start with the [project integration specification](../docs/plan/p03-project-contract.md), [threat model](../docs/decisions/g0-threat-model.md), and [API and adapter evidence](P03-01.md). Confirm the credential and command security scope, then verify per-project access, command expiry, idempotent acknowledgement, and SDK compatibility. P06-01 and P16-01 also meet their task graph dependencies for the local journal and fake-CLI scheduler.

## Last verified

- [P03-01](P03-01.md) is complete. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48768812836) passed the OpenAPI type check and adapter replay tests. Core, the worker, and PostgreSQL are stopped. The development volume retains all three migrations. Use the [local development runbook](../docs/runbooks/local-development.md) to restart.
- [P02-02](P02-02.md) verified the audit and durable job checks locally and in GitHub Actions.
- [P02-01](P02-01.md) verified the authenticated API and initial migration on the Mac mini and in GitHub Actions.
- [P01-01](P01-01.md) verified the pinned PostgreSQL development database, its loopback-only host binding, and password enforcement.
- [IG01](IG01.md) and [IG02](IG02.md) provide the local router and rules worker. The six routing tests and five worker tests passed during P01-01 verification.

## Open items

- [G0](G0.md) stays open while the owner confirms the existing investment-bot workload and Codex usage window. Existing limits are 0 SEK in new spend and manually initiated Codex work. IG03 benchmarking waits for G0 closure.
