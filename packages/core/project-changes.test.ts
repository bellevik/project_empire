import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp, projectChangeMessage, registrationOperation, removalOperation } from './mobile.ts';

const point = (key: KeyObject) => {
  const { x, y } = key.export({ format: 'jwk' });
  return Buffer.concat([Buffer.of(4), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
};

test('the owner registers and removes projects from the Mac and the phone (P05-06)', async (t) => {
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

  const operator = { authorization: `Bearer ${token}` };
  const register = (payload: object) =>
    core.inject({ method: 'POST', url: '/v1/projects/registrations', headers: operator, payload });
  const preview = (id: string) => core.inject({ url: `/v1/projects/${id}/removal`, headers: operator });
  const remove = (id: string, payload: object) =>
    core.inject({ method: 'POST', url: `/v1/projects/${id}/removals`, headers: operator, payload });
  const exists = async (id: string) =>
    (await pool.query('SELECT 1 FROM empire_core.projects WHERE id = $1', [id])).rowCount === 1;
  const changes = async () => (await pool.query('SELECT count(*)::int AS n FROM empire_core.project_changes')).rows[0].n;

  await t.test('validates a registration the same way for every caller', async () => {
    const valid = { change_id: randomUUID(), id: 'pour-tones', name: 'Pour Tones', kind: 'game' };
    for (const payload of [
      { ...valid, id: 'Pour Tones' },
      { ...valid, id: '' },
      { ...valid, name: '   ' },
      { ...valid, name: 'x'.repeat(121) },
      { ...valid, kind: 'casino' },
      { ...valid, kind: undefined },
      { ...valid, change_id: 'not-a-uuid' },
      { ...valid, link: 'http://apps.apple.com/app/id1' },
      { ...valid, link: 'https://owner:secret@github.com/owner/repo' },
      { ...valid, link: 'https://github.com/owner/repo with space' },
      { ...valid, link: 'https://localhost/app' },
      { ...valid, manifest: {} },
    ]) {
      assert.equal((await register(payload)).statusCode, 400, JSON.stringify(payload));
    }
    assert.equal(await changes(), 0);
    assert.equal((await core.inject({ method: 'POST', url: '/v1/projects/registrations', payload: valid })).statusCode, 401);
  });

  await t.test('registers once, replays a retry and refuses a reused id or change id', async () => {
    const input = { change_id: randomUUID(), id: 'pour-tones', name: ' Pour Tones ', kind: 'game',
      link: 'https://play.google.com/store/apps/details?id=org.example.pourtones' };
    const first = await register(input);
    assert.equal(first.statusCode, 201);
    assert.deepEqual(first.json().project, { id: 'pour-tones', name: 'Pour Tones', kind: 'game', link: input.link, status: 'active' });
    assert.equal(first.json().source, 'operator');
    const retry = await register(input);
    assert.equal(retry.statusCode, 200);
    const { project: _project, ...receipt } = first.json();
    assert.deepEqual(retry.json(), receipt);
    assert.deepEqual((await register({ ...input, name: 'Other' })).json(), { error: 'change_id_conflict' });
    assert.deepEqual((await register({ ...input, change_id: randomUUID() })).json(), { error: 'project_already_exists' });
    const { rows } = await pool.query(`SELECT action, actor, provenance FROM empire_core.audit_events WHERE project_id = 'pour-tones'`);
    assert.deepEqual(rows, [{ action: 'project.registered', actor: 'local-operator', provenance: 'core-registry' }]);
    // The operator registry lists it like any other project.
    const listed = (await core.inject({ url: '/v1/projects', headers: operator })).json().projects;
    assert.deepEqual(listed.map(({ id }: { id: string }) => id), ['pour-tones']);
  });

  await t.test('deletes a project without history and keeps the record of it', async () => {
    const before = await preview('pour-tones');
    assert.equal(before.statusCode, 200);
    assert.equal(before.json().outcome, 'delete');
    assert.equal(before.json().removable, true);
    assert.deepEqual((await remove('pour-tones', { change_id: randomUUID(), expected_outcome: 'archive' })).json(),
      { error: 'removal_outcome_changed' });
    const change_id = randomUUID();
    const removed = await remove('pour-tones', { change_id, expected_outcome: 'delete' });
    assert.equal(removed.statusCode, 201);
    assert.equal(removed.json().outcome, 'deleted');
    assert.equal(await exists('pour-tones'), false);
    const { rows: [record] } = await pool.query(`SELECT removed FROM empire_core.project_changes WHERE change_id = $1`, [change_id]);
    assert.equal(record.removed.project.name, 'Pour Tones');
    assert.deepEqual(record.removed.audit_events.map(({ action }: { action: string }) => action), ['project.registered']);
    assert.equal(record.removed.jobs.length, 1);
    // A retry after the project is gone still returns the original receipt.
    const retry = await remove('pour-tones', { change_id, expected_outcome: 'delete' });
    assert.deepEqual([retry.statusCode, retry.json()], [200, removed.json()]);
    assert.equal((await remove('pour-tones', { change_id: randomUUID(), expected_outcome: 'delete' })).statusCode, 404);
    await assert.rejects(pool.query('DELETE FROM empire_core.project_changes'), { code: '55000' });
  });

  await t.test('archives a project with history through the lifecycle', async () => {
    assert.equal((await register({ change_id: randomUUID(), id: 'epoch-hop', name: 'Epoch Hop', kind: 'game' })).statusCode, 201);
    assert.equal((await core.inject({ method: 'POST', url: '/v1/projects/epoch-hop/credentials/rotate', headers: operator }))
      .statusCode, 200);
    const shown = (await preview('epoch-hop')).json();
    assert.equal(shown.outcome, 'archive');
    assert.equal(shown.history.credentials, 1);
    // The owner confirmed deletion earlier, but history appeared: nothing happens.
    assert.deepEqual((await remove('epoch-hop', { change_id: randomUUID(), expected_outcome: 'delete' })).json(),
      { error: 'removal_outcome_changed' });
    const change_id = randomUUID();
    const archived = await remove('epoch-hop', { change_id, expected_outcome: 'archive' });
    assert.equal(archived.statusCode, 201);
    assert.equal(archived.json().outcome, 'archived');
    assert.equal(await exists('epoch-hop'), true);
    const { rows } = await pool.query(`SELECT previous_state, state, input->>'action' AS action, input->>'change_id' AS change
      FROM empire_core.project_lifecycle_transitions WHERE project_id = 'epoch-hop' ORDER BY recorded_at`);
    assert.deepEqual(rows, [
      { previous_state: 'active', state: 'paused', action: 'pause', change: change_id },
      { previous_state: 'paused', state: 'winding_down', action: 'wind_down', change: change_id },
      { previous_state: 'winding_down', state: 'archived', action: 'archive', change: change_id },
    ]);
    const archive = (await core.inject({ url: '/v1/projects/epoch-hop/archive', headers: operator })).json();
    assert.equal(archive.review.obligations.refunds.disposition, 'retained');
    assert.equal(archive.review.lessons_ref, `project-change:${change_id}`);
    assert.equal((await remove('epoch-hop', { change_id, expected_outcome: 'archive' })).statusCode, 200);
    const again = await preview('epoch-hop');
    assert.deepEqual([again.json().removable, again.json().reason], [false, 'project_already_archived']);
    assert.deepEqual((await remove('epoch-hop', { change_id: randomUUID(), expected_outcome: 'archive' })).json(),
      { error: 'project_already_archived' });
  });

  await t.test('counts money as history and stops a project that accepts pause', async () => {
    await core.inject({ method: 'POST', url: '/v1/projects/register', headers: operator, payload: {
      id: 'ledger-game', name: 'Ledger game', manifest: {
        version: '1.0.0', capabilities: ['heartbeats'], permitted_controls: ['pause', 'resume'], reporting_currency: 'SEK',
        health_interval_seconds: 60, resource_limits: { cpu_millicores: 100, memory_bytes: 1048576 }, dashboard_fields: [],
      },
    } });
    await pool.query(`INSERT INTO empire_core.ledger_entries (entry_id, project_id, category, amount_minor, currency,
      recognized_on, source_system, source_reference) VALUES ($1, 'ledger-game', 'revenue', 1200, 'SEK', '2027-01-02',
      'synthetic', 'p05-06-test')`, [randomUUID()]);
    const shown = (await preview('ledger-game')).json();
    assert.deepEqual([shown.outcome, shown.history.ledger_entries], ['archive', 1]);
    assert.equal((await remove('ledger-game', { change_id: randomUUID(), expected_outcome: 'archive' })).statusCode, 201);
    const { rows } = await pool.query(`SELECT type FROM empire_core.project_commands WHERE project_id = 'ledger-game'`);
    assert.deepEqual(rows, [{ type: 'pause' }]);
  });

  await t.test('the phone registers and removes with a Touch ID signature', async () => {
    const device = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    const session = await mobile.inject({ method: 'POST', url: '/v1/mobile/session',
      payload: { code, device_key: point(device.publicKey) } });
    const headers = { authorization: `Bearer ${session.json().token}` };
    const challenge = async (change_id: string) =>
      (await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/change-challenge', headers, payload: { change_id } }))
        .json().challenge as string;
    const signature = (value: string, changeId: string, operation: unknown[], key = device.privateKey) =>
      sign('sha256', projectChangeMessage(value, changeId, operation), { key, dsaEncoding: 'der' }).toString('base64url');

    const list = await mobile.inject({ url: '/v1/mobile/projects', headers });
    assert.equal(list.json().changes, true);
    assert.deepEqual(list.json().projects.map(({ id, status, removal }: { id: string; status: string; removal: object }) =>
      [id, status, removal]), [
      ['epoch-hop', 'archived', { outcome: 'archive', removable: false, reason: 'project_already_archived' }],
      ['ledger-game', 'archived', { outcome: 'archive', removable: false, reason: 'project_already_archived' }],
    ]);

    const input = { change_id: randomUUID(), id: 'word-loom', name: 'Word Loom', kind: 'app' as const, link: 'https://github.com/example/word-loom' };
    const { change_id, ...operation } = input;
    // A signature over a different name, a reused challenge or no challenge changes nothing.
    let value = await challenge(change_id);
    const forged = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/registrations', headers,
      payload: { ...input, signature: signature(value, change_id, registrationOperation({ ...operation, name: 'Other' })) } });
    assert.deepEqual([forged.statusCode, forged.json()], [403, { error: 'approval_signature_invalid' }]);
    const reused = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/registrations', headers,
      payload: { ...input, signature: signature(value, change_id, registrationOperation(operation)) } });
    assert.equal(reused.statusCode, 403);
    assert.equal(await exists('word-loom'), false);

    value = await challenge(change_id);
    const registered = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/registrations', headers,
      payload: { ...input, signature: signature(value, change_id, registrationOperation(operation)) } });
    assert.equal(registered.statusCode, 201);
    assert.equal(registered.json().source, 'phone');
    // A retried tap signs again with the same change id and gets the original receipt.
    value = await challenge(change_id);
    const retried = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/registrations', headers,
      payload: { ...input, signature: signature(value, change_id, registrationOperation(operation)) } });
    assert.equal(retried.statusCode, 200);
    const { rows: audit } = await pool.query(`SELECT actor, provenance FROM empire_core.audit_events WHERE project_id = 'word-loom'`);
    assert.deepEqual(audit, [{ actor: 'owner-phone', provenance: 'core-mobile-touch-id' }]);

    const shown = (await mobile.inject({ url: '/v1/mobile/projects/word-loom/removal', headers })).json();
    assert.deepEqual([shown.outcome, shown.removable], ['delete', true]);
    const removal = randomUUID();
    value = await challenge(removal);
    const wrongOutcome = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/word-loom/removals', headers,
      payload: { change_id: removal, expected_outcome: 'delete', signature: signature(value, removal, removalOperation('word-loom', 'archive')) } });
    assert.equal(wrongOutcome.statusCode, 403);
    value = await challenge(removal);
    const deleted = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/word-loom/removals', headers,
      payload: { change_id: removal, expected_outcome: 'delete', signature: signature(value, removal, removalOperation('word-loom', 'delete')) } });
    assert.deepEqual([deleted.statusCode, deleted.json().outcome, deleted.json().source], [201, 'deleted', 'phone']);
    assert.equal(await exists('word-loom'), false);

    // A revoked phone can neither read nor change the registry.
    assert.equal((await core.inject({ method: 'DELETE', url: '/v1/mobile/pairing', headers: operator })).statusCode, 204);
    const before = await changes();
    assert.equal((await mobile.inject({ url: '/v1/mobile/projects', headers })).statusCode, 401);
    assert.equal((await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/change-challenge', headers,
      payload: { change_id: randomUUID() } })).statusCode, 401);
    const late = { change_id: randomUUID(), id: 'late-game', name: 'Late game', kind: 'game' as const };
    assert.equal((await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/registrations', headers,
      payload: { ...late, signature: signature(value, late.change_id, registrationOperation(late)) } })).statusCode, 401);
    assert.equal(await changes(), before);
  });

  await t.test('a pairing without a device key cannot change projects', async () => {
    const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    const session = await mobile.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code } });
    const headers = { authorization: `Bearer ${session.json().token}` };
    assert.equal((await mobile.inject({ url: '/v1/mobile/projects', headers })).json().changes, false);
    const refused = await mobile.inject({ method: 'POST', url: '/v1/mobile/projects/change-challenge', headers,
      payload: { change_id: randomUUID() } });
    assert.deepEqual([refused.statusCode, refused.json()], [403, { error: 'approval_key_missing' }]);
  });
});
