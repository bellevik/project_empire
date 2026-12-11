# Current handoff

The working branch is `codex/g0-foundation`. [plan.yaml](../plan.yaml) is the source of truth for task status, dependencies, and commit references.

## Resume with P02-01 verification

The [Core scaffold](P02-01.md) is in review. Confirm the GitHub Actions allowance and branch push authorization, then verify the hosted workflow before marking P02-01 complete. P02-02 is queued to add audit and durable job handling once P02-01 closes. P03-01 also depends on P02-01.

## Last verified

- [P02-01](P02-01.md) passed clean migrations, TypeScript and Python checks, and live HTTP checks on the Mac mini. Core and PostgreSQL are stopped. The local volume contains the initial Core migration, and the ignored database password file remains in place. Use the [local development runbook](../docs/runbooks/local-development.md) to restart the services.
- [P01-01](P01-01.md) verified the pinned PostgreSQL development database, its loopback-only host binding, and password enforcement.
- [IG01](IG01.md) and [IG02](IG02.md) provide the local router and rules worker. The six routing tests and five worker tests passed during P01-01 verification.

## Open items

- [G0](G0.md) stays open while the owner confirms the existing investment-bot workload and Codex usage window. Existing limits are 0 SEK in new spend and manually initiated Codex work. IG03 benchmarking waits for G0 closure.
