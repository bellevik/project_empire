import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { researchOutcomes, runOutcomePass } from './intelligence-outcomes.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp } from './mobile.ts';
import { researchReview, reviewQueueFrom } from './research-review.ts';

const cli = fileURLToPath(new URL('../research/cli.py', import.meta.url));
const finding = (url: string, text: string) => ({ cost_sek_minor: 0, evidence: {
  source: { url, title: `Synthetic finding ${url.slice(-1)}`, retrieved_on: '2026-12-18', published_on: null,
    terms_status: 'unknown', kind: 'summary', text },
  claim: 'A synthetic claim for review.', stance: 'supports', confidence: 'medium',
} });

test('the phone reviews research items blind and each review becomes a verified outcome', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  const directory = mkdtempSync(join(tmpdir(), 'empire-research-review-'));
  const store = join(directory, 'research.sqlite3');
  const mobile = buildMobileApp(core, pool, { research: researchReview(store) });
  let created = false;
  t.after(async () => {
    try {
      rmSync(directory, { recursive: true, force: true });
      await mobile.close();
      await core.close();
      if (created) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await migrate(testConfig);

  const pairing = await core.inject({ method: 'POST', url: '/v1/mobile/pairing',
    headers: { authorization: `Bearer ${token}` } });
  const session = await mobile.inject({ method: 'POST', url: '/v1/mobile/session',
    payload: { code: pairing.json().token } });
  const headers = { authorization: `Bearer ${session.json().token}` };
  const queue = async () => {
    const response = await mobile.inject({ url: '/v1/mobile/research', headers });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    return response.json().research;
  };
  const review = (payload: object) =>
    mobile.inject({ method: 'POST', url: '/v1/mobile/research/reviews', headers, payload });

  // No research store yet: nothing to review, and no file is created.
  assert.deepEqual(await queue(), { available: false, pending: 0, reviewed: 0, items: [] });
  assert.equal(existsSync(store), false);
  assert.equal((await review({ run_id: 'desk', item_id: 'a'.repeat(64), relevant: true })).statusCode, 404);
  assert.equal(existsSync(store), false);

  // A run triaged by the real research CLI: one shortlisted, two filtered out.
  const research = (args: string[], input?: object) => JSON.parse(execFileSync('python3',
    ['-E', '-s', '-B', cli, '--db', store, ...args], { input: input ? JSON.stringify(input) : '' }).toString());
  research(['run-create'], { run_id: 'desk', topic_terms: ['desk toolkit'], max_items: 8 });
  research(['enqueue', 'desk'], finding('https://evidence.example/1', 'A desk toolkit for small offices.'));
  research(['enqueue', 'desk'], finding('https://evidence.example/2', 'Tools for desks, worded differently.'));
  research(['enqueue', 'desk'], finding('https://evidence.example/3', 'A recipe for bread.'));
  const triaged = research(['triage', 'desk']).items as { item_id: string; state: string }[];
  assert.deepEqual(triaged.map(({ state }) => state).sort(), ['filtered', 'filtered', 'shortlisted']);

  const listed = await queue();
  assert.equal(listed.available, true);
  assert.deepEqual([listed.pending, listed.reviewed, listed.items.length], [3, 0, 3]);
  // Blind: nothing in the queue says which pile an item landed in.
  const body = JSON.stringify(listed);
  for (const hidden of ['shortlisted', 'filtered', 'advisory', 'matched_terms', 'decision']) {
    assert.equal(body.includes(hidden), false, hidden);
  }
  assert.deepEqual(listed.items[0].topic_terms, ['desk toolkit']);
  const missed = triaged.find(({ item_id, state }) => state === 'filtered' &&
    listed.items.find((item: { item_id: string; text: string }) => item.item_id === item_id).text.includes('desks'))!;

  // Session, body and item checks.
  assert.equal((await mobile.inject({ url: '/v1/mobile/research' })).statusCode, 401);
  assert.equal((await mobile.inject({ method: 'POST', url: '/v1/mobile/research/reviews',
    payload: { run_id: 'desk', item_id: missed.item_id, relevant: true } })).statusCode, 401);
  for (const payload of [
    { run_id: 'desk', item_id: missed.item_id }, { run_id: 'desk', item_id: missed.item_id, relevant: 'yes' },
    { run_id: 'Desk!', item_id: missed.item_id, relevant: true },
    { run_id: 'desk', item_id: missed.item_id, relevant: true, notes: 'extra' },
  ]) {
    assert.equal((await review(payload)).statusCode, 400);
  }
  assert.equal((await review({ run_id: 'other', item_id: missed.item_id, relevant: true })).statusCode, 404);
  assert.equal((await review({ run_id: 'desk', item_id: 'b'.repeat(64), relevant: true })).statusCode, 404);

  // A relevant item the filter threw away; the same answer again is accepted, a different one refused.
  const recorded = await review({ run_id: 'desk', item_id: missed.item_id, relevant: true });
  assert.deepEqual([recorded.statusCode, recorded.json()], [201, { recorded: true }]);
  assert.equal((await review({ run_id: 'desk', item_id: missed.item_id, relevant: true })).statusCode, 201);
  const conflict = await review({ run_id: 'desk', item_id: missed.item_id, relevant: false });
  assert.deepEqual([conflict.statusCode, conflict.json()], [409, { error: 'research_review_conflict' }]);
  const after = await queue();
  assert.deepEqual([after.pending, after.reviewed], [2, 1]);
  assert.equal(after.items.some(({ item_id }: { item_id: string }) => item_id === missed.item_id), false);
  const shown = research(['run-show', 'desk']).items.find(({ item_id }: { item_id: string }) => item_id === missed.item_id);
  assert.deepEqual(shown.review, { relevant: true, notes: 'Reviewed on the phone' });

  // Core's next collection turns the phone review into a verified outcome: a missed relevant item.
  const pass = await runOutcomePass(pool, { research: researchOutcomes(store) });
  assert.deepEqual(pass.collected, { research: 1 });
  const { rows } = await pool.query('SELECT decision, verified FROM empire_core.gateway_outcomes');
  assert.deepEqual(rows, [{ decision: 'irrelevant', verified: 'relevant' }]);
});

test('Core rejects a malformed review queue as a whole', () => {
  const item = { run_id: 'desk', item_id: 'a'.repeat(64), topic_terms: ['desk'], title: 'Title',
    url: 'https://evidence.example/', published_on: null, retrieved_on: '2026-12-18', kind: 'summary', text: 'Text',
    claim: 'Claim' };
  assert.deepEqual(reviewQueueFrom({ pending: 1, reviewed: 0, items: [item] }),
    { available: true, pending: 1, reviewed: 0, items: [item] });
  for (const bad of [
    null, { pending: -1, reviewed: 0, items: [] }, { pending: 1, reviewed: 0, items: [{ ...item, url: 'javascript:x' }] },
    { pending: 1, reviewed: 0, items: [{ ...item, item_id: 'x' }] },
    { pending: 1, reviewed: 0, items: [{ ...item, kind: 'full' }] },
    { pending: 21, reviewed: 0, items: Array(21).fill(item) },
  ]) {
    assert.throws(() => reviewQueueFrom(bad), /invalid_review_queue/);
  }
});
