import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client, Pool } from 'pg';
import { CoreApiError, createCoreClient } from '../project-sdk/client.ts';
import type { Heartbeat, ProjectEvent } from '../project-sdk/client.ts';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { claimNextJob, processNextJob, publishJob } from './jobs.ts';
import { migrate } from './migrate.ts';

const run = promisify(execFile);

test('Core on a fresh PostgreSQL database', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const token = randomBytes(32).toString('hex');
  const pool = new Pool(testConfig);
  const app = buildApp(pool, token);
  let createdDatabase = false;
  t.after(async () => {
    try {
      await app.close();
      // Only remove the randomly named database created by this test.
      if (createdDatabase) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  createdDatabase = true;
  const headers = { authorization: `Bearer ${token}` };
  const project = { id: 'synthetic-project', name: 'Synthetic project' };

  await t.test('rejects unauthenticated access before evaluating the request', async () => {
    for (const url of ['/v1/health', '/v1/projects', '/v1/projects/synthetic-project']) {
      const response = await app.inject({ url });
      assert.equal(response.statusCode, 401);
      assert.equal(response.headers['www-authenticate'], 'Bearer');
    }
    const response = await app.inject({
      method: 'POST', url: '/v1/projects/register',
      headers: { authorization: `Bearer ${randomBytes(32).toString('hex')}` },
      payload: project,
    });
    assert.equal(response.statusCode, 401);
  });

  await t.test('applies migrations once when runners start concurrently', async () => {
    const unavailable = await app.inject({ url: '/v1/health', headers });
    assert.equal(unavailable.statusCode, 503);
    const results = await Promise.all([migrate(testConfig), migrate(testConfig)]);
    assert.deepEqual(results.flat(), ['0001-projects.sql', '0002-audit-and-jobs.sql', '0003-project-reports.sql']);
    assert.deepEqual(await migrate(testConfig), []);
    const ready = await app.inject({ url: '/v1/health', headers });
    assert.equal(ready.statusCode, 200);
    assert.deepEqual(ready.json(), { status: 'ok' });
  });

  await t.test('rolls back a failed migration and rejects edited history', async () => {
    const directory = pathToFileURL(`${await mkdtemp(join(tmpdir(), 'empire-migrations-'))}/`);
    const original = new URL('./migrations/', import.meta.url);
    try {
      await cp(original, directory, { recursive: true });
      const extra = new URL('0004-synthetic.sql', directory);
      const create = 'CREATE TABLE empire_core.synthetic_test (id integer);';
      await writeFile(extra, `${create}\nSELECT 1 / 0;`);
      await assert.rejects(migrate(testConfig, directory), { code: '22012' });
      assert.deepEqual(await migrate(testConfig), []);
      await writeFile(extra, create);
      assert.deepEqual(await migrate(testConfig, directory), ['0004-synthetic.sql']);
      await writeFile(extra, `${create}\n-- Edited after application`);
      await assert.rejects(migrate(testConfig, directory), /Migration history differs/);
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  await t.test('rolls back project and audit writes when queuing fails', async () => {
    await pool.query('ALTER TABLE empire_core.jobs ADD CONSTRAINT synthetic_block CHECK (false)');
    try {
      const response = await app.inject({
        method: 'POST', url: '/v1/projects/register', headers,
        payload: { id: 'synthetic-rollback', name: 'Synthetic rollback' },
      });
      assert.equal(response.statusCode, 500);
      const { rows } = await pool.query(`
        SELECT id FROM empire_core.projects
        UNION ALL SELECT project_id FROM empire_core.audit_events
      `);
      assert.deepEqual(rows, []);
    } finally {
      await pool.query('ALTER TABLE empire_core.jobs DROP CONSTRAINT synthetic_block');
    }
  });

  await t.test('validates input and persists one record for concurrent registrations', async () => {
    assert.deepEqual((await app.inject({ url: '/v1/projects', headers })).json(), { projects: [] });
    for (const payload of [
      { ...project, id: 'invalid id' }, { ...project, name: 7 }, { ...project, name: '  ' },
      { ...project, name: 'invalid\u0000name' }, { ...project, extra: true },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/v1/projects/register', headers, payload });
      assert.equal(response.statusCode, 400);
    }
    const register = () => app.inject({
      method: 'POST', url: '/v1/projects/register', headers, payload: project,
    });
    const responses = await Promise.all([register(), register()]);
    assert.deepEqual(responses.map(({ statusCode }) => statusCode).sort(), [201, 409]);
    const created = responses.find(({ statusCode }) => statusCode === 201)!;
    const location = `/v1/projects/${project.id}`;
    assert.equal(created.headers.location, location);

    const record = created.json();
    assert.deepEqual(record, {
      ...project, created_at: record.created_at, updated_at: record.created_at,
      provenance: 'core-registry', schema_version: 1,
    });
    assert.ok(Number.isFinite(Date.parse(record.created_at)));
    assert.deepEqual((await app.inject({ url: location, headers })).json(), record);
    assert.deepEqual((await app.inject({ url: '/v1/projects', headers })).json(), { projects: [record] });
    assert.equal((await app.inject({ url: '/v1/projects/missing', headers })).statusCode, 404);
    const audit = await pool.query('SELECT id, action, actor, project_id FROM empire_core.audit_events');
    assert.equal(audit.rowCount, 1);
    assert.deepEqual(audit.rows[0], {
      id: audit.rows[0].id, action: 'project.registered', actor: 'local-operator', project_id: project.id,
    });
    const jobs = await pool.query('SELECT audit_event_id, status, attempts FROM empire_core.jobs');
    assert.deepEqual(jobs.rows, [{ audit_event_id: audit.rows[0].id, status: 'queued', attempts: 0 }]);
  });

  await t.test('recovers abandoned claims and prevents stale workers from publishing', async () => {
    const abandonedPool = new Pool(testConfig);
    const competingPool = new Pool(testConfig);
    let abandoned;
    try {
      const competing = await Promise.all([claimNextJob(abandonedPool), claimNextJob(competingPool)]);
      const claims = competing.filter((claim) => claim !== undefined);
      assert.equal(claims.length, 1);
      abandoned = claims[0];
    } finally {
      await Promise.all([abandonedPool.end(), competingPool.end()]);
    }
    assert.ok(abandoned);
    await pool.query(`
      UPDATE empire_core.jobs SET lease_expires_at = now() - interval '1 second' WHERE id = $1
    `, [abandoned.id]);
    assert.equal(await publishJob(pool, abandoned), false);
    assert.equal(await claimNextJob(pool), undefined);
    const recovered = await pool.query(`
      SELECT status, last_error, available_at > updated_at AS delayed FROM empire_core.jobs WHERE id = $1
    `, [abandoned.id]);
    assert.deepEqual(recovered.rows, [{ status: 'queued', last_error: 'lease_expired', delayed: true }]);

    await pool.query('UPDATE empire_core.jobs SET available_at = now() WHERE id = $1', [abandoned.id]);
    const replacement = await claimNextJob(pool);
    assert.ok(replacement);
    assert.equal(replacement.id, abandoned.id);
    assert.notEqual(replacement.lease_token, abandoned.lease_token);
    assert.equal(await publishJob(pool, abandoned), false);
    assert.equal(await publishJob(pool, replacement), true);
    assert.equal(await publishJob(pool, replacement), false);
    const published = await pool.query(`
      SELECT id, project_id, type FROM empire_core.events
    `);
    assert.deepEqual(published.rows, [{
      id: replacement.id, project_id: project.id, type: 'project.registered',
    }]);
    const completed = await pool.query('SELECT status, attempts FROM empire_core.jobs WHERE id = $1', [replacement.id]);
    assert.deepEqual(completed.rows, [{ status: 'succeeded', attempts: 2 }]);
  });

  await t.test('bounds failed publishes and retains dead-letter evidence', async () => {
    const failedProject = 'synthetic-failure';
    await pool.query(`
      ALTER TABLE empire_core.events ADD CONSTRAINT synthetic_reject CHECK (project_id <> 'synthetic-failure')
    `);
    const response = await app.inject({
      method: 'POST', url: '/v1/projects/register', headers,
      payload: { id: failedProject, name: 'Synthetic failure' },
    });
    assert.equal(response.statusCode, 201);
    for (const [index, status] of ['queued', 'queued', 'dead'].entries()) {
      const result = await processNextJob(pool);
      assert.ok(result);
      assert.equal(result.status, status);
      const state = await pool.query(`
        SELECT status, attempts, last_error, lease_token,
          extract(epoch FROM available_at - updated_at)::integer AS delay_seconds
        FROM empire_core.jobs WHERE id = $1
      `, [result.id]);
      assert.deepEqual(state.rows, [{
        status, attempts: index + 1, last_error: 'handler_failed', lease_token: null,
        delay_seconds: status === 'queued' ? 2 ** index : 0,
      }]);
      await pool.query('UPDATE empire_core.jobs SET available_at = now() WHERE id = $1', [result.id]);
    }
    assert.equal(await processNextJob(pool), undefined);
    const events = await pool.query('SELECT id FROM empire_core.events WHERE project_id = $1', [failedProject]);
    assert.deepEqual(events.rows, []);
  });

  await t.test('replays the Python adapter outbox after an outage and a lost acknowledgement', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'empire-mock-adapter-'));
    t.after(() => rm(directory, { recursive: true }));
    const tokenFile = join(directory, 'token');
    await writeFile(tokenFile, token, { mode: 0o600 });
    const outbox = join(directory, 'outbox.sqlite3');
    const first = buildApp(new Pool(testConfig), token);
    t.after(() => first.server.listening ? first.close() : undefined);
    const origin = await first.listen({ host: '127.0.0.1', port: 0 });
    const args = ['--origin', origin, '--token-file', tokenFile, '--outbox', outbox];
    const adapter = (command: string) => run(
      'python3', ['packages/project-sdk/mock_adapter.py', command, ...args], { timeout: 10_000 },
    );
    const sdk = createCoreClient(token, origin);
    await adapter('register');
    await adapter('register');
    const registered = await sdk.getProject('synthetic-adapter');
    assert.deepEqual(registered.manifest?.capabilities, ['heartbeats', 'events']);
    assert.equal(registered.manifest?.reporting_currency, 'SEK');
    assert.equal((await sdk.getProject(project.id)).manifest, undefined);
    await first.close();

    await adapter('record');
    const unreachable = (error: unknown) =>
      error instanceof Error && 'stderr' in error && String(error.stderr).includes('Core is unreachable');
    await assert.rejects(adapter('sync'), unreachable);
    assert.equal((await pool.query('SELECT report_id FROM empire_core.project_reports')).rowCount, 0);

    const second = buildApp(new Pool(testConfig), token);
    t.after(() => second.close());
    let acknowledgementDropped = false;
    second.addHook('onSend', async (request, reply, payload) => {
      if (!acknowledgementDropped && request.url === '/v1/heartbeats' && reply.statusCode === 201) {
        acknowledgementDropped = true;
        request.raw.socket.destroy();
      }
      return payload;
    });
    await second.listen({ host: '127.0.0.1', port: Number(new URL(origin).port) });
    await assert.rejects(adapter('sync'), unreachable);
    assert.equal(acknowledgementDropped, true);
    assert.equal((await pool.query('SELECT report_id FROM empire_core.project_reports')).rowCount, 1);
    assert.match((await adapter('sync')).stdout, /Acknowledged 2 queued reports/);
    assert.match((await adapter('sync')).stdout, /Acknowledged 0 queued reports/);

    const reports = await pool.query<{ document: Heartbeat | ProjectEvent }>(`
      SELECT document FROM empire_core.project_reports WHERE project_id = $1 ORDER BY kind
    `, [registered.id]);
    assert.equal(reports.rowCount, 2);
    const [event, heartbeat] = reports.rows.map(({ document }) => document);
    assert.ok('event_id' in event && 'heartbeat_id' in heartbeat);
    assert.deepEqual(await sdk.sendHeartbeat(heartbeat), { report_id: heartbeat.heartbeat_id, status: 'duplicate' });
    assert.deepEqual(await sdk.sendEvent(event), { report_id: event.event_id, status: 'duplicate' });
    await assert.rejects(
      sdk.sendHeartbeat({ ...heartbeat, health: 'unhealthy' }),
      (error) => error instanceof CoreApiError && error.status === 409,
    );
    await assert.rejects(
      sdk.sendEvent({ ...event, project_id: 'missing' }),
      (error) => error instanceof CoreApiError && error.status === 404,
    );
    const audits = await pool.query(`
      SELECT action, report_id FROM empire_core.audit_events
      WHERE project_id = $1 AND report_id IS NOT NULL ORDER BY action
    `, [registered.id]);
    assert.deepEqual(audits.rows, [
      { action: 'project.event.received', report_id: event.event_id },
      { action: 'project.heartbeat.received', report_id: heartbeat.heartbeat_id },
    ]);

    const concurrent = { ...event, event_id: randomUUID() };
    const results = await Promise.all([sdk.sendEvent(concurrent), sdk.sendEvent(concurrent)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), ['accepted', 'duplicate']);
    const rejects = await Promise.all([
      second.inject({ method: 'POST', url: '/v1/heartbeats', payload: heartbeat }),
      second.inject({ method: 'POST', url: '/v1/heartbeats', headers, payload: { ...heartbeat, stale_data: 0 } }),
      second.inject({ method: 'POST', url: '/v1/events', headers, payload: { ...event, schema_version: 2 } }),
      second.inject({
        method: 'POST', url: '/v1/projects/register', headers,
        payload: { id: 'invalid-manifest', name: 'Invalid manifest', manifest: { version: '1.0.0' } },
      }),
    ]);
    assert.deepEqual(rejects.map(({ statusCode }) => statusCode), [401, 400, 400, 400]);
  });
});
