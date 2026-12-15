# Intelligence Gateway benchmark design

Use the [synthetic smoke fixtures](../../tasks/fixtures/intelligence-smoke.json) to exercise rule routing, label validation, and abstention during IG01–IG02. They are readable development cases. Build separate versioned development, calibration and held-out sets in IG03. Group related examples before splitting, including translations, label permutations, and near duplicates.

Cover route selection, log severity, research relevance, duplicate detection, and action triage. Include English and Swedish, ambiguous and contradictory signals, malicious text, long inputs, permuted label order, and malformed provider results. Use adjudicated labels with evidence for semantic examples. Record grounds for abstention separately from failures to produce schema-valid output.

Freeze a per-family quality and coverage decision before inspecting held-out results. Compare rules, a majority baseline, and at least two viable candidates. Report macro-F1, per-class recall, selective error and coverage, calibration metrics where meaningful, and sample counts. Record p50 and p95 latency, incremental peak RSS, CPU, throughput, and any estimated energy with the estimation method. Measure with and without representative, owner-identified workload and test pressure-induced deferral. No model result authorizes a high-risk action.
