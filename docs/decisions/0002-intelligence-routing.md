# ADR 0002 — Intelligence routing and host capacity

Status: Proposed at G0, 2026-12-10.

Start with the deterministic route registry and mock providers on the M1 Mac mini. Benchmark rules and lightweight local classifiers on CPU before evaluating accelerated inference. Use one low-priority worker and the blueprint's provisional target of at most 1 GiB incremental resident memory for lightweight inference. Pin the task policy, provider versions and qualification criteria before evaluation. Test the memory target under representative load at IG03 and repeat the baseline if an investment bot starts. The [G0 inventory](../../tasks/G0.md) records the current workload and readings.

Keep model decisions advisory. The worker has no credentials, tools or side effects. Deterministic validation and policy enforce labels, escalation, abstention and approvals. Defer discretionary work under pressure or when quota is exhausted. Projects continue independently using their local safe fallback. Keep paid APIs disabled.

A rules-only release remains viable if no model qualifies. Evaluate compact discriminative candidates against rules before considering a local generative model. Record the [fixture design](../contracts/intelligence-benchmark.md), resources and held-out results at IG03.
