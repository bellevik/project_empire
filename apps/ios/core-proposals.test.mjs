import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closestPriorArt, liveProposalsFrom } from './core-proposals.ts';

// Shaped like Core's GET /v1/mobile/proposals in packages/core/proposals.test.ts.
const scores = Object.fromEntries(['demand_evidence', 'repeatability', 'automation', 'margin', 'speed', 'scalability',
  'differentiation', 'distribution', 'owner_time', 'upside'].map((name) => [name, 4]));
const item = {
  concept_id: 'invent-20261228-2', round_id: 'invent-20261228', title: 'Synthetic relay', form: 'game',
  hook: 'One move each.', description: 'Synthetic.', mechanisms: ['Compact share', 'Sort rotation'],
  audience: 'Adults.', what_is_new: 'A two-goal handoff.', first_test: 'Paper.',
  prior_art: [{ title: 'Far', url: 'https://far.example/', similarity: 'distant', difference: 'Solo only.' },
    { title: 'Near', url: 'https://near.example/a', similarity: 'close', difference: 'No handoff.' }],
  rights_risk: 'low', rights_notes: 'None.', counterargument: 'Weak demand.', falsification_test: 'Paper test.',
  owner_minutes_per_week: 10, score_out_of_100: 80, scores, close_prior_art: 1,
};
const response = { captured_at: '2026-12-31T10:00:00.000Z',
  proposals: { available: true, pending: 1, rejected: 1, pursued: 0, declined: 0, items: [item] } };

test('the proposal list keeps Core figures and items', () => {
  assert.deepEqual(liveProposalsFrom(response), response);
  assert.deepEqual(closestPriorArt(item).map((entry) => entry.title), ['Near', 'Far']);
});

test('a malformed proposal list is rejected', () => {
  const broken = (patch) => ({ ...response, proposals: { ...response.proposals, ...patch } });
  for (const value of [
    null, { ...response, captured_at: 'later' }, broken({ pending: -1 }), broken({ items: Array(4).fill(item) }),
    broken({ items: [{ ...item, rights_risk: 'high' }] }), broken({ items: [{ ...item, concept_id: 'x' }] }),
    broken({ items: [{ ...item, prior_art: [{ ...item.prior_art[0], url: 'javascript:alert(1)' }] }] }),
    broken({ items: [{ ...item, prior_art: [{ ...item.prior_art[0], similarity: 'same' }] }] }),
    broken({ items: [{ ...item, scores: { ...scores, upside: 9 } }] }), broken({ items: [{ ...item, hook: '' }] }),
  ]) {
    assert.throws(() => liveProposalsFrom(value), /invalid proposals/);
  }
});
