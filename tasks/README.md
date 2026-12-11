# Task index

[G0](G0.md) is the current delivery gate. Its brief records the host inventory, decisions, evidence, and steps needed to close it. The [machine-readable task graph](../plan.yaml) lists dependencies, risks, estimated hours, acceptance checks, specifications, and commit references.

## Start a session

1. Read the [constitution](../docs/plan/constitution.md) and [execution protocol](../docs/plan/execution.md).
2. Pick the requested task or a ready task from the graph. Verify dependency evidence and any approval needed for the action.
3. Read the task's `spec` and `evidence` files. Where applicable, read the specific [contracts](../docs/contracts/README.md), [decisions](../docs/decisions/README.md), and [runbooks](../docs/runbooks/README.md) that the task relies on.
4. Record tests, decisions, blockers, costs, and the resulting status. Record a commit reference once a stable commit exists. Consult the [delivery gates](../docs/plan/p21-delivery.md) before closing a gate.

Estimated hours cover hands-on work and exclude time waiting for approvals or observation windows. Risk labels flag the scope for review. Approval still depends on the specific action and the constitution.
