# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## Resume with P02-02

Implement audit and durable job handling. Start with the [Core specification](../docs/plan/p02-core.md) and the [verified scaffold](P02-01.md). Verify that a registry mutation writes its audit and outbox records atomically, and exercise job deduplication, bounded retries, and crash recovery. P03-01 is also ready for the API contract and mock adapter.

## Last verified

- [P02-01](P02-01.md) is complete. [GitHub Actions](https://github.com/bellevik/project_empire/actions/runs/48742063705) passed the same checks as the Mac mini. Local live HTTP checks also passed. Core and PostgreSQL are stopped. The local volume contains the initial Core migration, and the ignored database password file remains in place. Use the [local development runbook](../docs/runbooks/local-development.md) to restart the services.
- [P01-01](P01-01.md) verified the pinned PostgreSQL development database, its loopback-only host binding, and password enforcement.
- [IG01](IG01.md) and [IG02](IG02.md) provide the local router and rules worker. The six routing tests and five worker tests passed during P01-01 verification.

## Open items

- [G0](G0.md) stays open while the owner confirms the existing investment-bot workload and Codex usage window. Existing limits are 0 SEK in new spend and manually initiated Codex work. IG03 benchmarking waits for G0 closure.
