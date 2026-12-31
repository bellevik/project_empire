import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp } from './mobile.ts';
import { proposalsFrom, researchProposals } from './proposals.ts';

const cli = fileURLToPath(new URL('../research/cli.py', import.meta.url));
const criteria = ['demand_evidence', 'repeatability', 'automation', 'margin', 'speed', 'scalability',
  'differentiation', 'distribution', 'owner_time', 'upside'];
const scores = (n: number) => Object.fromEntries(criteria.map((name) => [name, n]));
const prior = { url: 'https://prior.example/', title: 'Prior', retrieved_on: '2026-12-31', similarity: 'distant',
  difference: 'No handoff.' };
const concept = (title: string) => ({ title, form: 'game', hook: 'One move each.', description: 'Synthetic.',
  mechanism_ids: ['compact-share', 'sort-rotation'], audience: 'Adults.', what_is_new: 'A two-goal handoff.',
  first_test: 'Paper.', prior_art: [prior],
  rights: { names_checked: 'EUIPO.', original_assets_only: true, notes: 'Original.' } });
const review = (concept_id: string, n: number) => ({ concept_id, verdict: 'advance', counterargument: 'Weak demand.',
  falsification_test: 'Paper test.', test_cost_sek_minor: 0, prior_art: [], rights_risk: 'low', rights_notes: 'None.',
  ethics: { dark_patterns: false, user_content: false, moderation_plan: null }, scores: scores(n),
  owner_minutes_per_week: 10, downside_sek_minor: 0 });

test('the phone compares proposals and records pursue or decline', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  const directory = mkdtempSync(join(tmpdir(), 'empire-proposals-'));
  const store = join(directory, 'research.sqlite3');
  const mobile = buildMobileApp(core, pool, { proposals: researchProposals(store) });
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
  const list = async () => {
    const response = await mobile.inject({ url: '/v1/mobile/proposals', headers });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    return response.json().proposals;
  };
  const decide = (payload: object) =>
    mobile.inject({ method: 'POST', url: '/v1/mobile/proposals/decisions', headers, payload });

  // No research store yet: nothing to compare, and no file is created.
  assert.deepEqual(await list(), { available: false, pending: 0, rejected: 0, pursued: 0, declined: 0, items: [] });
  assert.equal((await decide({ concept_id: 'invent-20261228-1', decision: 'pursue' })).statusCode, 404);
  assert.equal(existsSync(store), false);

  // A round run through the real research CLI: four concepts, one rejected by the skeptic.
  const research = (args: string[], input?: object) => JSON.parse(execFileSync('python3',
    ['-E', '-s', '-B', cli, '--db', store, ...args], { input: input ? JSON.stringify(input) : '' }).toString());
  research(['run-create'], { run_id: 'games', topic_terms: ['sort'], max_items: 2 });
  for (const n of [1, 2]) {
    research(['enqueue', 'games'], { cost_sek_minor: 0, evidence: { source: { url: `https://evidence.example/${n}`,
      title: `Sort ${n}`, retrieved_on: '2026-12-30', published_on: null, terms_status: 'unknown', kind: 'summary',
      text: 'Sort twists rotate.' }, claim: `Sort claim ${n}.`, stance: 'supports', confidence: 'medium' } });
  }
  const claims = research(['triage', 'games']).items.map((item: { claim_id: string }) => item.claim_id);
  research(['mechanism-record', '--by', 'test'], { mechanisms: [
    { mechanism_id: 'compact-share', kind: 'pattern', name: 'Compact share', summary: 'A shareable result.',
      recurs_every_days: null, observations: claims.map((claim_id: string) => ({ claim_id, period: '2022', note: 'Seen.' })) },
    { mechanism_id: 'sort-rotation', kind: 'cycle', name: 'Sort rotation', summary: 'Yearly twist.',
      recurs_every_days: 365, observations: ['2024', '2025'].map((period) => ({ claim_id: claims[0], period, note: 'Seen.' })) },
  ] });
  research(['round-create'], { round_id: 'invent-20261228', max_concepts: 5 });
  const file = join(directory, 'agent.json');
  writeFileSync(file, JSON.stringify({ concepts: ['One', 'Two', 'Three', 'Four'].map(concept), library: [] }));
  research(['concept-import', 'invent-20261228', '--file', file]);
  writeFileSync(file, JSON.stringify({ reviews: [review('invent-20261228-1', 2), review('invent-20261228-2', 5),
    review('invent-20261228-3', 3), { ...review('invent-20261228-4', 5), verdict: 'reject' }] }));
  research(['concept-review', 'invent-20261228', '--file', file]);

  // The best three, side by side, ranked by the moonshot score. The rejected concept never reaches the phone.
  const listed = await list();
  assert.deepEqual([listed.available, listed.pending, listed.rejected], [true, 3, 1]);
  assert.deepEqual(listed.items.map((item: { title: string }) => item.title), ['Two', 'Three', 'One']);
  assert.deepEqual(listed.items[0].mechanisms, ['Compact share', 'Sort rotation']);
  assert.equal(listed.items[0].score_out_of_100, 100);
  assert.equal(JSON.stringify(listed).includes('Four'), false);

  // Session and body checks.
  assert.equal((await mobile.inject({ url: '/v1/mobile/proposals' })).statusCode, 401);
  for (const payload of [
    { concept_id: 'invent-20261228-2' }, { concept_id: 'invent-20261228-2', decision: 'maybe' },
    { concept_id: 'other', decision: 'pursue' }, { concept_id: 'invent-20261228-2', decision: 'pursue', note: 'x' },
  ]) {
    assert.equal((await decide(payload)).statusCode, 400);
  }
  assert.equal((await decide({ concept_id: 'invent-20261228-4', decision: 'pursue' })).statusCode, 404);
  assert.equal((await decide({ concept_id: 'invent-20261228-5', decision: 'pursue' })).statusCode, 404);

  const recorded = await decide({ concept_id: 'invent-20261228-2', decision: 'pursue' });
  assert.deepEqual([recorded.statusCode, recorded.json()], [201, { recorded: true }]);
  assert.equal((await decide({ concept_id: 'invent-20261228-2', decision: 'pursue' })).statusCode, 201);
  const conflict = await decide({ concept_id: 'invent-20261228-2', decision: 'decline' });
  assert.deepEqual([conflict.statusCode, conflict.json()], [409, { error: 'proposal_decision_conflict' }]);
  assert.equal((await decide({ concept_id: 'invent-20261228-1', decision: 'decline' })).statusCode, 201);
  const after = await list();
  assert.deepEqual([after.pending, after.pursued, after.declined], [1, 1, 1]);
  assert.deepEqual(after.items.map((item: { title: string }) => item.title), ['Three']);
});

test('Core rejects a malformed proposal list as a whole', () => {
  const item = { concept_id: 'invent-20261228-1', round_id: 'invent-20261228', title: 'One', form: 'game',
    hook: 'Hook', description: 'Description', mechanisms: ['A', 'B'], audience: 'Adults', what_is_new: 'New',
    first_test: 'Paper', prior_art: [{ title: 'Prior', url: 'https://prior.example/', similarity: 'distant',
      difference: 'No handoff' }], rights_risk: 'low', rights_notes: 'None', counterargument: 'Weak',
    falsification_test: 'Paper', owner_minutes_per_week: 10, score_out_of_100: 80, scores: scores(4),
    close_prior_art: 0 };
  const list = { pending: 1, rejected: 0, pursued: 0, declined: 0, items: [item] };
  assert.deepEqual(proposalsFrom(list), { available: true, ...list });
  for (const bad of [
    null, { ...list, pending: -1 }, { ...list, items: Array(4).fill(item) },
    { ...list, items: [{ ...item, concept_id: 'x' }] }, { ...list, items: [{ ...item, rights_risk: 'high' }] },
    { ...list, items: [{ ...item, mechanisms: ['A'] }] }, { ...list, items: [{ ...item, owner_minutes_per_week: 30 }] },
    { ...list, items: [{ ...item, prior_art: [{ ...item.prior_art[0], similarity: 'same' }] }] },
    { ...list, items: [{ ...item, prior_art: [{ ...item.prior_art[0], url: 'javascript:x' }] }] },
    { ...list, items: [{ ...item, scores: { ...scores(4), upside: 6 } }] },
  ]) {
    assert.throws(() => proposalsFrom(bad), /invalid_proposals/);
  }
});
