import assert from 'node:assert/strict';
import { test } from 'node:test';
import fixture from '../../tasks/fixtures/intelligence-drift.json' with { type: 'json' };
import { evaluateShadow, measure, reviewDrift } from './review.ts';

test('metrics count abstentions as safe and misses of the critical label as false negatives', () => {
  assert.deepEqual(measure('logs.severity', fixture.regressed_v2), {
    cases: 40, decided: 40, coverage: 1, selective_error: 0.125, critical_cases: 15, critical_false_negatives: 5,
  });
  assert.deepEqual(measure('logs.severity', fixture.drifted_v1), {
    cases: 40, decided: 30, coverage: 0.75, selective_error: 0, critical_cases: 16, critical_false_negatives: 0,
  });
  assert.equal(measure('logs.severity', []).selective_error, null);
  for (const cases of [[{ verified: 'urgent', decision: null, count: 1 }],
    [{ verified: 'alert', decision: 'urgent', count: 1 }], [{ verified: 'alert', decision: 'alert', count: 0 }],
    [{ verified: 'alert', decision: 'alert', count: 1.5 }]]) {
    assert.throws(() => measure('logs.severity', cases), { message: 'invalid_case' });
  }
  assert.throws(() => measure('ledger.sum', []), { message: 'unreviewed_task' });
});

test('drift review flags coverage drops and critical misses and waits for enough evidence', () => {
  assert.equal(reviewDrift('logs.severity', fixture.baseline_v1, fixture.baseline_v1).status, 'stable');
  assert.deepEqual(reviewDrift('logs.severity', fixture.baseline_v1, fixture.drifted_v1).reasons, ['coverage_drop']);
  assert.deepEqual(reviewDrift('logs.severity', fixture.baseline_v2, fixture.regressed_v2).reasons,
    ['critical_false_negative', 'selective_error_rise']);
  const few = [{ verified: 'routine', decision: 'routine', count: 5 }];
  assert.equal(reviewDrift('logs.severity', fixture.baseline_v1, few).status, 'insufficient_evidence');
  // One critical miss is drift however small the window.
  assert.deepEqual(reviewDrift('logs.severity', fixture.baseline_v1,
    [{ verified: 'alert', decision: 'routine', count: 1 }]).reasons, ['critical_false_negative']);
  // Exactly at the threshold is not drift.
  const atThreshold = [{ verified: 'routine', decision: 'routine', count: 26 },
    { verified: 'alert', decision: 'alert', count: 10 }, { verified: 'alert', decision: null, count: 4 }];
  assert.equal(reviewDrift('logs.severity', fixture.baseline_v1, atThreshold).status, 'stable');
});

test('shadow evaluation passes only a candidate that is no worse and better somewhere', () => {
  const passing = evaluateShadow('logs.severity', fixture.shadow_v2);
  assert.equal(passing.eligible, true);
  assert.deepEqual([passing.active.coverage, passing.candidate.coverage], [0.75, 1]);
  assert.deepEqual(evaluateShadow('logs.severity', fixture.shadow_v3).reasons,
    ['critical_false_negative', 'higher_selective_error']);
  const same = fixture.shadow_v2.map((item) => ({ ...item, candidate: item.active }));
  assert.deepEqual(evaluateShadow('logs.severity', same).reasons, ['no_improvement']);
  assert.deepEqual(evaluateShadow('logs.severity', [{ verified: 'routine', active: null, candidate: 'routine', count: 5 }])
    .reasons, ['label_missing', 'too_few_cases']);
  const abstaining = fixture.shadow_v2.map((item) => ({ ...item, candidate: null }));
  assert.deepEqual(evaluateShadow('logs.severity', abstaining).reasons, ['lower_coverage']);
});
