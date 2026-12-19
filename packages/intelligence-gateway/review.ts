// Drift review and shadow evaluation for gateway models (IG07). Deterministic: thresholds are fixed here,
// before any review runs, and change only with a new review policy version.
export const reviewPolicyVersion = 1;

const thresholds = {
  minimumCases: 20,
  // Absolute changes against the baseline window that count as drift.
  coverageDrop: 0.10,
  selectiveErrorRise: 0.05,
} as const;

/**
 * Labels and the critical label for each task whose model can be reviewed. A critical false negative is a case
 * verified as the critical label that the model decided as another label. Abstaining is a safe deferral, not a
 * false negative.
 */
export const reviewedTasks: ReadonlyMap<string, {labels: readonly string[]; critical: string}> = new Map([
  ['logs.severity', {labels: ['routine', 'alert'], critical: 'alert'}],
  ['actions.triage', {labels: ['automatic', 'human_review'], critical: 'human_review'}],
  ['research.relevance', {labels: ['irrelevant', 'relevant'], critical: 'relevant'}],
  // Wrongly calling research a duplicate would drop it, so the critical label is 'distinct'.
  ['research.duplicate', {labels: ['distinct', 'duplicate'], critical: 'distinct'}],
]);

/** A verified outcome and the model's decision for it; null means the model abstained. */
export interface VerifiedCase {verified: string; decision: string | null; count: number}

export interface Metrics {
  cases: number;
  decided: number;
  coverage: number;
  // Share of decided cases that were wrong; null when nothing was decided.
  selective_error: number | null;
  critical_cases: number;
  critical_false_negatives: number;
}

export function measure(taskType: string, cases: readonly VerifiedCase[]): Metrics {
  const task = reviewedTasks.get(taskType);
  if (!task) throw new RangeError('unreviewed_task');
  let total = 0, decided = 0, wrong = 0, critical = 0, criticalMisses = 0;
  for (const {verified, decision, count} of cases) {
    if (!task.labels.includes(verified) || (decision !== null && !task.labels.includes(decision)) ||
        !Number.isSafeInteger(count) || count < 1) {
      throw new RangeError('invalid_case');
    }
    total += count;
    if (verified === task.critical) critical += count;
    if (decision === null) continue;
    decided += count;
    if (decision !== verified) {
      wrong += count;
      if (verified === task.critical) criticalMisses += count;
    }
  }
  return {
    cases: total, decided, coverage: total === 0 ? 0 : round(decided / total),
    selective_error: decided === 0 ? null : round(wrong / decided),
    critical_cases: critical, critical_false_negatives: criticalMisses,
  };
}

export type DriftReason = 'coverage_drop' | 'selective_error_rise' | 'critical_false_negative';
export type DriftReview =
  | {status: 'insufficient_evidence'; baseline: Metrics; recent: Metrics; reasons: []}
  | {status: 'stable'; baseline: Metrics; recent: Metrics; reasons: []}
  | {status: 'drift'; baseline: Metrics; recent: Metrics; reasons: DriftReason[]};

/** Compares a recent window of verified outcomes for the active model with its baseline window. */
export function reviewDrift(taskType: string, baselineCases: readonly VerifiedCase[],
  recentCases: readonly VerifiedCase[]): DriftReview {
  const baseline = measure(taskType, baselineCases);
  const recent = measure(taskType, recentCases);
  const reasons: DriftReason[] = [];
  // A critical miss is drift however few cases there are.
  if (recent.critical_false_negatives > 0) reasons.push('critical_false_negative');
  if (baseline.cases >= thresholds.minimumCases && recent.cases >= thresholds.minimumCases) {
    if (baseline.coverage - recent.coverage > thresholds.coverageDrop + 1e-9) reasons.push('coverage_drop');
    if ((recent.selective_error ?? 0) - (baseline.selective_error ?? 0) > thresholds.selectiveErrorRise + 1e-9) {
      reasons.push('selective_error_rise');
    }
  } else if (reasons.length === 0) {
    return {status: 'insufficient_evidence', baseline, recent, reasons: []};
  }
  reasons.sort();
  return reasons.length > 0 ? {status: 'drift', baseline, recent, reasons} :
    {status: 'stable', baseline, recent, reasons: []};
}

export type ShadowReason = 'too_few_cases' | 'label_missing' | 'critical_false_negative' | 'lower_coverage' |
  'higher_selective_error' | 'no_improvement';
export interface ShadowCase {verified: string; active: string | null; candidate: string | null; count: number}
export interface ShadowEvaluation {eligible: boolean; reasons: ShadowReason[]; active: Metrics; candidate: Metrics}

/**
 * Runs the candidate beside the active model on the same verified cases. Eligibility only allows the owner to
 * promote it; nothing is promoted automatically.
 */
export function evaluateShadow(taskType: string, cases: readonly ShadowCase[]): ShadowEvaluation {
  const active = measure(taskType, cases.map(({verified, active: decision, count}) => ({verified, decision, count})));
  const candidate = measure(taskType,
    cases.map(({verified, candidate: decision, count}) => ({verified, decision, count})));
  const reasons: ShadowReason[] = [];
  if (candidate.cases < thresholds.minimumCases) reasons.push('too_few_cases');
  const present = new Set(cases.map(({verified}) => verified));
  if (reviewedTasks.get(taskType)!.labels.some((label) => !present.has(label))) reasons.push('label_missing');
  if (candidate.critical_false_negatives > 0) reasons.push('critical_false_negative');
  if (candidate.coverage < active.coverage) reasons.push('lower_coverage');
  const activeError = active.selective_error ?? 0, candidateError = candidate.selective_error ?? 0;
  if (candidateError > activeError) reasons.push('higher_selective_error');
  if (candidate.coverage === active.coverage && candidateError === activeError) reasons.push('no_improvement');
  reasons.sort();
  return {eligible: reasons.length === 0, reasons, active, candidate};
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;
