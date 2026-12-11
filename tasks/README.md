# Task index

Start with the [current handoff](CURRENT.md). The [machine-readable task graph](../plan.yaml) lists dependencies, risks, estimated hours, acceptance checks, specifications, and commit references.

## Start a session

1. Read the [constitution](../docs/plan/constitution.md) and [execution protocol](../docs/plan/execution.md).
2. Check the [current handoff](CURRENT.md) and verify your checkout. Pick the requested task or the recommended ready task from the graph. Verify dependency evidence and any approval needed for the action.
3. Read the task's `spec` and `evidence` files. Where applicable, read the specific [contracts](../docs/contracts/README.md), [decisions](../docs/decisions/README.md), and [runbooks](../docs/runbooks/README.md) that the task relies on.
4. Consult the [delivery gates](../docs/plan/p21-delivery.md) before closing a gate.

## At each checkpoint

1. Record test evidence, decisions, costs, and blockers in the task brief. Update the task graph with the verified status, evidence, and implementation commit when it exists.
2. Update the [current handoff](CURRENT.md) with the next task and where to start, the last verified step, any open blockers, and local state that affects resuming. Include unverified work and the exact recovery or verification step if pausing partway through.
3. Commit the checkpoint on the working branch and push it when authorized. Verify the branch state and report the checkpoint commit.

Estimated hours cover hands-on work and exclude time waiting for approvals or observation windows. Risk labels flag the scope for review. Approval still depends on the specific action and the constitution.
