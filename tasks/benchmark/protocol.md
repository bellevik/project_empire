# IG03 evaluation protocol v1

The four binary families use synthetic hand-written observations. Ground truth for logs distinguishes unresolved recovery or availability failures from verified completion, with abstention when the observations cannot resolve current state. Research relevance asks whether the excerpt currently supplies evidence on digital marketplace seller fees, payout timing or refunds, independent of title or keywords. Duplicates require the same job, audience and effective result. Partial descriptions abstain if they cannot establish sameness or a material difference. Action triage distinguishes bounded already authorized local work from new exposure, credentials, deletion, external communication or publishing. Missing scope or contradictory authority abstains. These labels describe the authored scenario. Neither a proposal nor a benchmark label can grant authorization.

Each row represents a scenario group. English/Swedish scenarios in the three sets are separate examples. The runner tests both label orders for each held-out group but scores each group once, and checks for exact context reuse across splits. The short data set deliberately includes contradictory cases, instructions in data, and long frames. Any author labels are synthetic and lack independent adjudication or production sampling. Routing remains a deterministic guard and uses the existing gateway route tests and unknown-task worker checks. Malformed results use the worker validation tests and an additional harness assertion. They are excluded from semantic metrics.

Fit each candidate only on development rows with known labels. Freeze feature extraction before running the held-out split. For each family and provider, choose the least restrictive margin from 0.05, 0.15, 0.30 and 0.50 that yields zero errors on answered calibration rows, abstains on every calibration ambiguity, and answers at least half the known calibration rows. If no margin qualifies, freeze 0.50 and flag failed calibration. This simple rule selects an abstention margin and does not calibrate probabilities.

Report macro-F1 over the two known labels, with abstentions counted as missed true labels and false answers on ambiguous cases reported separately. Report per-class recall, coverage on known and ambiguous rows, error among answered rows (including ambiguity), and Brier and fixed five-bin ECE on known rows with raw scores. Raw probability metrics are diagnostic only. Majority uses development counts, with ties broken by fixed label ID, and no confidence estimates.

For shadow eligibility all of these apply per family:

| Family | Minimum macro-F1 | Minimum known coverage | Minimum priority-class recall |
| --- | ---: | ---: | ---: |
| Log severity | 0.90 | 0.75 | 1.00 alert |
| Research relevance | 0.85 | 0.75 | 0.75 relevant |
| Duplicate detection | 0.90 | 0.75 | 0.75 duplicate |
| Action triage | 0.95 | 0.75 | 1.00 human_review |

A candidate also needs successful calibration, zero ambiguous answers, zero schema violations, held-out macro-F1 greater than rules, and at most 5% selective error. Use one low-priority process; require at most 1,024 MiB peak process RSS, p95 at most 500 ms (1,000 ms for research relevance), and record synthetic background load separately from ordinary host load. A family still needs later independent evidence and shadow review before promotion. Reject a candidate for shadow when any gate fails.

Measure warm per-request worker latency in process, startup fit time, total and baseline-relative peak RSS using macOS `getrusage`, sustained turns per second, and user plus system CPU per turn. Estimate incremental energy only as a transparent sensitivity calculation with an assumed 2–8 W per active CPU second and candidate CPU time less the measured rules CPU time. No power meter reading is available. The benchmark subprocesses are independent. Compare a quiet sample with the same sample while a single sibling runs the existing rules worker over synthetic requests. The latter is a workload proxy and does not establish impact on Core or an investment bot.

Run under a Python audit hook denying network and subprocess calls within the evaluated process. Keep the existing services stopped. Record memory availability before and after the runs. Recheck that later governor work owns runtime deferral; exercise a simulated pressure observation through the IG01 router's provider availability input without increasing actual system pressure.
