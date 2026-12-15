## 3A. Empire Intelligence Gateway (P02A, foundational)

### Objective and boundaries
Build a local-first decision service inspired by Jev/System One, not a chatbot and not a requirement to obtain proprietary Jev weights. It accepts context and runtime-defined typed questions, returns bounded choices/scores and can abstain. No text generation is needed for routine decisions. Preserve Codex quota for genuinely difficult research, innovation, coding and debugging. All local execution stays on the Mac mini; no other computers or hosted decision APIs. The gateway is optional to independent project runtime safety: when unavailable, projects follow deterministic safe fallback or defer discretionary work.

### Intelligence hierarchy
| Tier | Mechanism | Typical use |
|---|---|---|
| 0 | Scripts, SQL, exact validation | Accounting, schedules, API calls, tests |
| 1 | Rules, decision trees, state machines, heuristics | Known error handling, routing, lifecycle |
| 2 | Traditional ML and embeddings | Duplicates, anomaly detection, learned classifiers |
| 3 | Local Jev-style discriminative encoder | Runtime-defined choice, yes/no, ordinal scoring |
| 4 | Optional small local generative model | Ambiguous extraction or short synthesis when necessary |
| 5 | Codex | Complex analysis, invention, implementation |
| Authority | Owner and deterministic policy | Spending, permissions, irreversible actions |

Do not force a task through every tier. A versioned task-type registry specifies allowed providers, required quality, maximum latency, resource budget, fallback and risk class. Known coding tasks can go directly to Codex; routine tasks never launch Codex simply because it is available. The router is deterministic, not another agent. Unknown tasks are deferred or reviewed rather than guessed. Local LLM tier is optional and disabled until benchmarked; no mandatory large model.

### Candidate evaluation (not dependencies)
Start with compact CPU-capable encoder models, preferably hundreds of millions of parameters or less. Benchmark simple rules and embedding classifiers first. Investigate Laya (https://systemonemodels.org/examples/alternatives/), ModernBERT zero-shot NLI and GLiClass/GLiNER-style classifiers; compare the small NLI backend of local-jev (https://github.com/amithgc/local-jev) and Kev's smallest Apple Silicon-compatible checkpoint if hardware permits. Jev itself is hosted/closed according to current research; these are independent alternatives, not the original weights. Candidate descriptions and vendor benchmarks are leads, not verified Mac mini performance. See https://github.com/vnmartinez/jev-local-alternatives and https://arxiv.org/abs/2609.37647 for comparison context. Verify upstream repository, exact checkpoint, model and training-data commercial-use rights, dependencies, security and offline behavior before adoption. Pin hashes and versions; no remote code execution by default. Avoid training from scratch or reproducing proprietary training methods. Select one lightweight winner per task family; do not install every candidate in production.

### Service contract
Use a small Python worker behind a loopback-only authenticated API or local IPC; TypeScript SDK exposes `decide`, `classify`, `score`, `embed` and optional `summarize`. Provider interface is replaceable; no vendor-specific schema in projects. Requests contain request_id, project_id, task_type, schema_version, bounded context, typed questions (choice, boolean, ordinal), explicit labels and definitions, deadline and policy version. Response contains decision or abstain, per-label scores, score semantics (raw/calibrated), model/version, calibration version, latency, route, validation status and reason code. Reject unknown labels, nonfinite scores, malformed outputs and invalid distributions. Treat input text as data, not instructions. No tools, network access, credentials or side effects in the decision worker. Cache by normalized input, task schema, provider and policy version; do not share sensitive caches across projects. Log hashes and redacted metadata by default, not raw private content.

### Routing and escalation
1. Validate input, authorization and task schema; reject forbidden actions before inference.
2. Apply exact rules and cached verified results when appropriate.
3. Choose the cheapest eligible provider using task-specific measured quality and current resource/usage availability.
4. Validate result against schema and deterministic invariants. Use calibrated per-task thresholds and top-two margin where applicable; abstain on uncertainty, missing evidence, out-of-distribution input or provider failure.
5. Escalate only if the task policy permits and expected value justifies cost. Limit escalation attempts and total latency. If Codex quota unavailable, checkpoint and defer or create owner action; never silently use paid API.
6. Record route, outcome, cost and eventual verified label. A model's confidence is not proof; no model may authorize financial exposure, override security, certify compliance, or mark its own work complete.

### Mac mini resource management
Inventory chip, RAM, free disk and existing bot load at G0. Benchmark native CPU first, then Apple Silicon acceleration (Core ML/ONNX/MLX/MPS as supported) if useful. Start with one inference worker, bounded queue, batch low-priority jobs, lazy load/unload, timeouts and memory pressure monitoring. Proposed starting budget: one concurrent inference, target <= 1 GB incremental resident memory for the lightweight decision tier if achievable; adjust after measurement, not a guaranteed footprint. Protect investment bots and Core with priority, memory headroom and backpressure; suspend discretionary inference on sustained pressure or thermal throttling. Measure p50/p95 latency, peak RSS, CPU, throughput and estimated incremental energy; distinguish estimates from measurements. No GPU or additional host required. Model downloads are explicit setup actions; inference works offline after provisioning.

### Quality gates and continuous simplification
Build versioned labeled fixtures for routing, log classification, research relevance, duplicate detection, notification triage and abstention; include English/Swedish, ambiguous examples, malicious instructions, label permutations and long input. Separate training/calibration/test sets and avoid leakage. Compare against rules, majority baseline and existing verified decisions. Measure macro-F1, per-class recall, selective error/coverage, Brier/ECE where applicable, latency and resource use. Set per-task acceptance thresholds before testing; high-risk classes require deterministic checks or human review regardless of score. Shadow-test candidates against verified outcomes before promotion; track drift and false negatives. Codex outputs are candidate labels, not ground truth. Review recurring expensive tasks periodically, propose rules or compact classifiers, test on held-out data, shadow, approve promotion and retain rollback. Never automatically rewrite safety policies or optimize solely for token savings.

### Implementation tasks and acceptance
- IG01: inventory, ADR, task registry and deterministic router with mock providers.
- IG02: typed contract, local worker, rules and baseline classifier; offline and malformed-output tests.
- IG03: benchmark at least two viable lightweight candidates against baseline; publish reproducible report and select or reject each.
- IG04: calibration, abstention, escalation, resource governor, cache and audit; verify no paid API or other host is contacted.
- IG05: integrate research triage, error classification and action prioritization; demonstrate Codex is not invoked for accepted routine tasks.
- IG06: integrate usage governor, dashboard and shadow evaluation; optional generative provider only if justified.
- IG07: recurring simplification pipeline, model rollback and drift alerts.
Acceptance: local decisions work with internet disabled after setup; low confidence escalates/defer safely; invalid labels rejected; simulated pressure pauses inference; Codex quota exhaustion never triggers unauthorized spend; benchmark demonstrates acceptable quality and resource usage on actual Mac mini; existing projects continue safely if gateway stops. If no model meets requirements, ship rules-only with explicit blocker and revisit later.
