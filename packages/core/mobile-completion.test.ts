import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import fixture from '../../tasks/fixtures/intelligence-drift.json' with { type: 'json' };
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { recordDrift } from './intelligence-models.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp } from './mobile.ts';

test('the phone marks an open action manually completed with evidence and no signature (P05-04)', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  const mobile = buildMobileApp(core, pool);
  let created = false;
  t.after(async () => {
    try {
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

  // A Core-raised drift alert is a real open action without a project.
  const drift = await recordDrift(pool, 'logs.severity', fixture.baseline_v1, fixture.drifted_v1);
  assert.ok('action_id' in drift && drift.action_id);
  const actionId = drift.action_id as string;

  const pairing = await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: { authorization: `Bearer ${token}` } });
  const session = await mobile.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code: pairing.json().token } });
  const headers = { authorization: `Bearer ${session.json().token}` };
  const open = async () => (await mobile.inject({ url: '/v1/mobile/actions', headers })).json().actions
    .map(({ action_id }: { action_id: string }) => action_id);
  const decide = (payload: object) =>
    mobile.inject({ method: 'POST', url: `/v1/mobile/actions/${actionId}/decisions`, headers, payload });
  assert.deepEqual(await open(), [actionId]);

  // Completion needs evidence; minutes only with completion; no signature.
  for (const payload of [
    { decision_id: randomUUID(), decision: 'complete_manually' },
    { decision_id: randomUUID(), decision: 'complete_manually', completion_evidence_reference: '   ' },
    { decision_id: randomUUID(), decision: 'complete_manually', completion_evidence_reference: 'x'.repeat(257) },
    { decision_id: randomUUID(), decision: 'complete_manually', completion_evidence_reference: 'Receipt', actual_minutes: 0 },
    { decision_id: randomUUID(), decision: 'complete_manually', completion_evidence_reference: 'Receipt', signature: 'A'.repeat(20) },
    { decision_id: randomUUID(), decision: 'reject', actual_minutes: 3 },
  ]) {
    assert.equal((await decide(payload)).statusCode, 400, JSON.stringify(payload));
  }
  assert.deepEqual(await open(), [actionId]);

  const decision_id = randomUUID();
  const completion = { decision_id, decision: 'complete_manually', completion_evidence_reference: 'Synthetic receipt 4711',
    actual_minutes: 4 };
  const done = await decide(completion);
  assert.equal(done.statusCode, 201);
  assert.equal(done.json().decision, 'complete_manually');
  // A retry with the same decision returns the same receipt; a later decision finds the action closed.
  assert.equal((await decide(completion)).statusCode, 200);
  const late = await decide({ decision_id: randomUUID(), decision: 'reject' });
  assert.deepEqual([late.statusCode, late.json()], [409, { error: 'action_already_closed' }]);
  assert.deepEqual(await open(), []);

  const { rows: [stored] } = await pool.query(`SELECT document FROM empire_core.action_decisions WHERE decision_id = $1`,
    [decision_id]);
  assert.equal(stored.document.completion_evidence_reference, 'Synthetic receipt 4711');
  assert.equal(stored.document.actual_minutes, 4);
  const { rows: audit } = await pool.query(`SELECT action, provenance FROM empire_core.audit_events
    WHERE action_id = $1 AND action <> 'action.created' ORDER BY created_at`, [actionId]);
  assert.deepEqual(audit, [{ action: 'action.complete_manually', provenance: 'core-mobile' }]);
  const operator = (await core.inject({ url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(operator.status, 'completed');
});
