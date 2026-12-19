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
import { outcomeExportFrom, researchOutcomes, runOutcomePass } from './intelligence-outcomes.ts';
import { migrate } from './migrate.ts';

const research = fileURLToPath(new URL('../research/', import.meta.url));
// Writes synthetic triaged and reviewed items straight into a research store, as triage and review would.
const seed = `
import json, sys
sys.path.insert(0, sys.argv[2])
from store import open_store
from triage import SCHEMA
db = open_store(sys.argv[1])
db.executescript(SCHEMA)
with db:
    db.execute("INSERT OR IGNORE INTO research_runs VALUES ('synthetic', '[]', 32, 1)")
    for item_id, state, relevant in json.load(sys.stdin):
        decision = {"shortlisted": "relevant", "filtered": "irrelevant"}.get(state)
        db.execute("INSERT INTO research_queue (run_id, item_id, evidence, state, advisory) VALUES (?, ?, '{}', ?, ?)",
                   ("synthetic", item_id, state, json.dumps({"decision": decision, "model_version": "1"})))
        db.execute("INSERT INTO research_filter_reviews VALUES ('synthetic', ?, ?, 'synthetic')", (item_id, relevant))
`;

test('verified outcomes collected from research reviews drive the automatic drift review', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  const directory = mkdtempSync(join(tmpdir(), 'empire-outcomes-'));
  let created = false;
  t.after(async () => {
    try {
      rmSync(directory, { recursive: true, force: true });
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
  const headers = { authorization: `Bearer ${token}` };
  const store = join(directory, 'research.sqlite3');
  const sources = { research: researchOutcomes(store) };
  let next = 0;
  const add = (state: string, relevant: number, count: number) => execFileSync('python3', ['-E', '-s', '-B', '-c', seed,
    store, research], { input: JSON.stringify(Array.from({ length: count }, () =>
    [(next++).toString(16).padStart(64, '0'), state, relevant])) });
  const relevance = async () => (await core.inject({ method: 'GET', url: '/v1/intelligence/models', headers })).json()
    .tasks.find(({ task_type }: { task_type: string }) => task_type === 'research.relevance');
  const actions = async () => (await core.inject({ method: 'GET', url: '/v1/actions', headers })).json().actions;

  // No research store yet: nothing collected, nothing reviewed, no file created.
  assert.deepEqual(await runOutcomePass(pool, sources), { collected: { research: 'missing' }, reviews: [] });
  assert.equal(existsSync(store), false);

  // A first batch of reviews matching the rules: collected, but no baseline yet, so nothing is recorded.
  add('filtered', 0, 30);
  add('shortlisted', 1, 10);
  const first = await runOutcomePass(pool, sources);
  assert.deepEqual(first.collected, { research: 40 });
  assert.deepEqual(first.reviews, [{ task_type: 'research.relevance', version: '1', status: 'insufficient_evidence',
    reasons: [] }]);
  assert.deepEqual([(await relevance()).verified_outcomes, (await relevance()).drift], [40, 'not_reviewed']);
  // The same export again adds nothing.
  assert.deepEqual((await runOutcomePass(pool, sources)).collected, { research: 0 });

  // A month later the rules start filtering out items the owner finds relevant.
  await pool.query("UPDATE empire_core.gateway_outcomes SET collected_at = collected_at - interval '60 days'");
  add('filtered', 0, 20);
  add('shortlisted', 1, 5);
  add('filtered', 1, 5);
  const drift = await runOutcomePass(pool, sources);
  assert.deepEqual(drift.collected, { research: 30 });
  assert.deepEqual(drift.reviews, [{ task_type: 'research.relevance', version: '1', status: 'drift',
    reasons: ['critical_false_negative', 'selective_error_rise'] }]);
  assert.deepEqual([(await relevance()).drift, (await relevance()).verified_outcomes], ['alert', 70]);
  const [item] = await actions();
  assert.deepEqual([item.source, item.title], ['core', 'Review gateway model drift: research relevance']);

  // No new outcomes and inside the cadence: no second review, no second item.
  add('filtered', 1, 1);
  assert.deepEqual((await runOutcomePass(pool, sources)).reviews, []);
  // A week later the new outcome is reviewed; the open item is not duplicated.
  const later = await runOutcomePass(pool, sources, Date.now() + 8 * 86_400_000);
  assert.equal(later.reviews[0].status, 'drift');
  assert.equal((await actions()).length, 1);

  // A malformed export fails as a whole; outcomes from versions Core never registered are skipped.
  const outcome = { key: 'f'.repeat(64), task_type: 'research.relevance', model_version: '1', decision: null,
    verified: 'relevant' };
  for (const bad of [{ ...outcome, key: 'run-id' }, { ...outcome, verified: 'maybe' },
    { ...outcome, task_type: 'logs.severity', verified: 'alert' }, { ...outcome, decision: 'urgent' }]) {
    assert.throws(() => outcomeExportFrom({ source: 'research_filter_review', outcomes: [bad] }));
  }
  assert.throws(() => outcomeExportFrom({ source: 'elsewhere', outcomes: [] }));
  const failing = await runOutcomePass(pool, {
    broken: async () => ({ source: 'research_filter_review', outcomes: [{ ...outcome, verified: 'maybe' }] }),
    unknown: async () => ({ source: 'research_filter_review', outcomes: [{ ...outcome, model_version: '9' }] }),
  });
  assert.deepEqual(failing.collected, { broken: 'failed', unknown: 0 });
  assert.equal((await relevance()).verified_outcomes, 71);
});
