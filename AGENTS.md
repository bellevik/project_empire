# Working on Project Empire

At the start of an implementation session, read [the constitution](docs/plan/constitution.md), [the execution protocol](docs/plan/execution.md), and [the current handoff](tasks/CURRENT.md). Confirm the checkout and working branch, then select a task from [plan.yaml](plan.yaml), read its linked phase specification and any contracts or prerequisite evidence it depends on, and record its evidence before advancing it. Consult the delivery gate when work affects other phases.

The split specifications in [docs/plan](docs/plan/README.md) govern day-to-day work. The original `Empire_v1.2.md` is the historical source for the split. Complete the selected task within its approval scope.

Record the owner's ideas and deferred suggestions in [docs/ideas.md](docs/ideas.md). An idea is not a task: start work on one only when the owner asks, and promote it into plan.yaml first.

Before ending a step, update the [current handoff](tasks/CURRENT.md) with the latest verified change, next task, blockers, and relevant local service state. Record partial progress when stopping mid-task. Follow the [checkpoint instructions](tasks/README.md#at-each-checkpoint) so another session can resume from Git.

Keep recurring operational workflows, especially builds, releases, and recovery, runnable by the owner from checked-in scripts and a short runbook. Document the required inputs, tool versions, artifacts, and approval boundaries. Keep credentials outside Git.

The owner runs the signed iOS build and TestFlight upload from Terminal. Prepare and verify the source, then hand off the [release commands](apps/ios/README.md#plan-archive-and-upload) and next build number. Run the signed build or upload only when the owner explicitly delegates that release.
