# Task index

Start with the [current handoff](CURRENT.md). The plan has three files:
- The [task index](../plan/index.yaml) has the gates and one line per task, with status, dependencies and title.
- [plan/open.yaml](../plan/open.yaml) holds the full records of unfinished tasks: dependencies, risks, estimated hours, acceptance checks, specifications, evidence and commit references.
- [plan/done.yaml](../plan/done.yaml) archives the records of complete tasks.

Older handoff checkpoints are in [HISTORY.md](HISTORY.md). Sessions read only the index, the selected task's record and the current handoff at startup.

## Start a session

1. Read the [constitution](../docs/plan/constitution.md) and [execution protocol](../docs/plan/execution.md).
2. Check the [current handoff](CURRENT.md) and verify your checkout. Pick the requested task or the recommended ready task from the index, and read only that task's record in `open.yaml`. Verify dependency evidence and any approval needed for the action.
3. Read the task's `spec` and `evidence` files, by section where they are long. Open `done.yaml`, `HISTORY.md` or an earlier brief only for a specific dependency. Where applicable, read the specific [contracts](../docs/contracts/README.md), [decisions](../docs/decisions/README.md), and [runbooks](../docs/runbooks/README.md) that the task relies on.
4. Consult the [delivery gates](../docs/plan/p21-delivery.md) before closing a gate.

## At each checkpoint

1. Record test evidence, decisions, costs, and blockers in the task brief. Update the task's record in `open.yaml` and its line in the index with the verified status, evidence, and implementation commit when it exists. When a task completes, move its record unchanged to the end of `done.yaml` and set `file: done` in its index line.
2. Update the [current handoff](CURRENT.md) with the next task and where to start, the last verified step, any open blockers, and local state that affects resuming. Include unverified work and the exact recovery or verification step if pausing partway through. Keep at most five entries under **Last verified**; move older ones to the top of the checkpoint list in [HISTORY.md](HISTORY.md).
3. Commit the checkpoint on the working branch and push it when authorized. Verify the branch state and report the checkpoint commit.

Estimated hours cover hands-on work and exclude time waiting for approvals or observation windows. Risk labels flag the scope for review. Approval still depends on the specific action and the constitution.
