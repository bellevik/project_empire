# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## Resume with P02-01

Scaffold Core, initial migrations, authenticated health and registry endpoints, and CI. Start with the [Core specification](../docs/plan/p02-core.md) and [local development runbook](../docs/runbooks/local-development.md). P01-01 is complete and unblocks this work.

## Last verified

- [P01-01](P01-01.md) verified the pinned PostgreSQL development database, its loopback-only host binding, and password enforcement. The Empire database was stopped after verification. Its volume and ignored development password file remain on the Mac mini. Use the runbook to start it for migration tests.
- [IG01](IG01.md) and [IG02](IG02.md) provide the local router and rules worker. The six routing tests and five worker tests passed during P01-01 verification.

## Open items

- [G0](G0.md) stays open while the owner confirms the existing investment-bot workload and Codex usage window. Existing limits are 0 SEK in new spend and manually initiated Codex work. IG03 benchmarking waits for G0 closure. P02-01 can proceed locally.
