import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveResearchFrom, sourceHost } from './core-research.ts';

// Shaped like Core's GET /v1/mobile/research in packages/core/research-review.test.ts.
const item = {
  run_id: 'desk', item_id: 'a'.repeat(64), topic_terms: ['desk toolkit'], title: 'Synthetic finding 1',
  url: 'https://evidence.example/1?q=desk', published_on: null, retrieved_on: '2026-12-18', kind: 'summary',
  text: 'A desk toolkit for small offices.', claim: 'A synthetic claim for review.',
};
const response = { captured_at: '2026-12-19T10:00:00.000Z',
  research: { available: true, pending: 3, reviewed: 1, items: [item] } };

test('the research queue keeps Core figures and items', () => {
  assert.deepEqual(liveResearchFrom(response), response);
  assert.deepEqual(liveResearchFrom({ ...response, research: { available: false, pending: 0, reviewed: 0, items: [] } })
    .research.items, []);
  assert.equal(sourceHost(item.url), 'evidence.example');
});

test('a malformed research queue is rejected', () => {
  const broken = (patch) => ({ ...response, research: { ...response.research, ...patch } });
  for (const value of [
    null, { ...response, captured_at: 'later' }, broken({ pending: -1 }), broken({ available: 'yes' }),
    broken({ items: Array(21).fill(item) }), broken({ items: [{ ...item, url: 'javascript:alert(1)' }] }),
    broken({ items: [{ ...item, item_id: 'x' }] }), broken({ items: [{ ...item, topic_terms: [] }] }),
    broken({ items: [{ ...item, text: '' }] }),
  ]) {
    assert.throws(() => liveResearchFrom(value), /invalid research review/);
  }
});
