import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client, Pool } from 'pg';
import { CoreApiError, createCoreClient } from '../project-sdk/client.ts';
import type {
  Heartbeat, LedgerEntryInput, LedgerMonthCloseInput, LedgerReconciliationInput, LedgerReversalInput, ProjectEvent,
  ActionDecisionInput, ActionInput, TreasuryEvidenceInput, TreasuryWithdrawalInput,
} from '../project-sdk/client.ts';
import { runNextMockTask } from '../scheduler/runner.ts';
import { enqueueMockTask, inspectMockTask, resumeMockScheduler } from '../scheduler/store.ts';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { readMobileLedger } from './ledger-report.ts';
import { readMobileTreasury } from './treasury.ts';
import { claimNextJob, processNextJob, publishJob } from './jobs.ts';
import { migrate } from './migrate.ts';

const run = promisify(execFile);

test('keeps the Compose database on the development boundary', async () => {
  const { stdout } = await run('docker', ['compose', 'config', '--format', 'json']);
  const config = JSON.parse(stdout);
  assert.equal(config.name, 'empire-dev');
  assert.deepEqual(Object.keys(config.services), ['db']);
  const db = config.services.db;
  assert.equal(db.network_mode, undefined);
  assert.deepEqual(Object.keys(db.networks), ['default']);
  assert.equal(config.networks.default.name, 'empire-dev_default');
  assert.ok(!config.networks.default.external);
  assert.deepEqual(db.ports.map(({ host_ip, published, target }: Record<string, unknown>) =>
    [host_ip, String(published), target]), [['127.0.0.1', '55432', 5432]]);
  assert.equal(db.environment.POSTGRES_DB, 'empire_dev');
  assert.equal(db.environment.POSTGRES_USER, 'empire_dev');
  assert.equal(db.environment.POSTGRES_PASSWORD, undefined);
  assert.deepEqual(db.secrets.map(({ source }: { source: string }) => source), ['empire_dev_db_password']);
  assert.equal(config.secrets.empire_dev_db_password.file, join(process.cwd(), '.dev/postgres-password'));
});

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
    assert.deepEqual(results.flat(), [
      '0001-projects.sql', '0002-audit-and-jobs.sql', '0003-project-reports.sql', '0004-project-controls.sql',
      '0005-ledger-journal.sql',
      '0006-ledger-reconciliation.sql',
      '0007-treasury-availability.sql',
      '0008-treasury-withdrawals.sql',
      '0009-action-center.sql',
      '0010-life-progression.sql',
      '0011-mock-scheduler.sql',
      '0012-project-lifecycle.sql',
      '0013-sentinel.sql',
      '0014-push-notifications.sql',
      '0015-push-policy.sql',
      '0016-agent-runs.sql',
      '0017-agent-usage.sql',
      '0018-gateway-routes.sql',
      '0019-gateway-models.sql',
      '0020-core-actions.sql',
      '0021-gateway-outcomes.sql',
      '0022-mobile-enrollment.sql',
      '0023-project-changes.sql',
      '0024-ledger-imports.sql',
    ]);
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
      const extra = new URL('9999-synthetic.sql', directory);
      const create = 'CREATE TABLE empire_core.synthetic_test (id integer);';
      await writeFile(extra, `${create}\nSELECT 1 / 0;`);
      await assert.rejects(migrate(testConfig, directory), { code: '22012' });
      assert.deepEqual(await migrate(testConfig), []);
      await writeFile(extra, create);
      assert.deepEqual(await migrate(testConfig, directory), ['9999-synthetic.sql']);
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

  await t.test('scopes credentials and commands over HTTP', async (t) => {
    const server = buildApp(new Pool(testConfig), token);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const operator = createCoreClient(token, origin);
    const adapter = (credential: string) => createCoreClient(credential, origin);
    const http = (status: number) => (error: unknown) =>
      error instanceof CoreApiError && error.status === status;
    const manifest = (await operator.getProject('synthetic-adapter')).manifest!;
    const id = 'synthetic-controls';
    await operator.registerProject({
      id, name: 'Synthetic controls', manifest: { ...manifest, permitted_controls: ['pause'] },
    });
    const first = await operator.rotateProjectCredential(id);
    const scoped = adapter(first.token);
    const other = adapter((await operator.rotateProjectCredential(project.id)).token);
    assert.equal((await scoped.getProject(id)).id, id);
    assert.equal((await other.getProject(project.id)).id, project.id);
    for (const action of [
      () => scoped.getProject(project.id),
      () => scoped.getProject('missing-project'),
      () => scoped.pollProjectCommands(project.id),
      () => scoped.acknowledgeProjectCommand(project.id, randomUUID(), { outcome: 'applied' }),
      () => operator.pollProjectCommands(id),
    ]) await assert.rejects(action(), http(403));
    for (const action of [
      () => scoped.listProjects(),
      () => scoped.health(),
      () => scoped.rotateProjectCredential(id),
      () => scoped.registerProject({ id: 'synthetic-denied', name: 'Synthetic denied' }),
      () => scoped.issueProjectCommand(id, { command_id: randomUUID(), type: 'pause', ttl_seconds: 60 }),
    ]) await assert.rejects(action(), http(401));

    const { rows: reports } = await pool.query<{ document: Heartbeat | ProjectEvent }>(`
      SELECT DISTINCT ON (kind) document FROM empire_core.project_reports
      WHERE project_id = 'synthetic-adapter' ORDER BY kind, received_at
    `);
    const [event, heartbeat] = reports.map(({ document }) => document);
    assert.ok('event_id' in event && 'heartbeat_id' in heartbeat);
    await assert.rejects(scoped.sendEvent(event), http(403));
    await assert.rejects(scoped.sendHeartbeat(heartbeat), http(403));
    assert.equal((await scoped.sendHeartbeat({ ...heartbeat, project_id: id })).status, 'accepted');
    assert.equal((await scoped.sendEvent({ ...event, project_id: id })).status, 'accepted');

    const command = { command_id: randomUUID(), type: 'pause', ttl_seconds: 60 } as const;
    await assert.rejects(operator.issueProjectCommand(id, { ...command, ttl_seconds: 0 }), http(400));
    await assert.rejects(operator.issueProjectCommand(id, { ...command, type: 'resume' }), http(403));
    await assert.rejects(operator.issueProjectCommand(project.id, command), http(403));
    await assert.rejects(operator.issueProjectCommand('missing-project', command), http(404));
    const issued = await Promise.all([
      operator.issueProjectCommand(id, command), operator.issueProjectCommand(id, command),
    ]);
    assert.deepEqual(issued[0], issued[1]);
    assert.equal(issued[0].project_id, id);
    await assert.rejects(operator.issueProjectCommand(id, { ...command, ttl_seconds: 30 }), http(409));
    assert.deepEqual(await scoped.pollProjectCommands(id), { commands: [issued[0]] });
    assert.deepEqual(await other.pollProjectCommands(project.id), { commands: [] });
    const applied = { outcome: 'applied' } as const;
    await assert.rejects(other.acknowledgeProjectCommand(id, command.command_id, applied), http(403));
    await assert.rejects(other.acknowledgeProjectCommand(project.id, command.command_id, applied), http(404));
    await assert.rejects(operator.acknowledgeProjectCommand(id, command.command_id, applied), http(403));
    const receipts = await Promise.all([
      scoped.acknowledgeProjectCommand(id, command.command_id, applied),
      scoped.acknowledgeProjectCommand(id, command.command_id, applied),
    ]);
    assert.deepEqual(receipts[0], receipts[1]);
    assert.equal(receipts[0].outcome, 'applied');
    await assert.rejects(
      scoped.acknowledgeProjectCommand(id, command.command_id, { outcome: 'rejected' }), http(409),
    );
    assert.deepEqual(await scoped.pollProjectCommands(id), { commands: [] });
    await pool.query(`
      UPDATE empire_core.project_commands SET expires_at = acknowledged_at + interval '1 microsecond'
      WHERE project_id = $1 AND id = $2
    `, [id, command.command_id]);
    assert.deepEqual(await scoped.acknowledgeProjectCommand(id, command.command_id, applied), receipts[0]);

    const expired = { ...command, command_id: randomUUID() };
    const expires = await operator.issueProjectCommand(id, expired);
    await pool.query(`
      UPDATE empire_core.project_commands
      SET created_at = created_at - interval '1 day', expires_at = expires_at - interval '1 day'
      WHERE project_id = $1 AND id = $2
    `, [id, expired.command_id]);
    assert.ok(Date.parse(expires.expires_at) > Date.parse(expires.created_at));
    assert.deepEqual(await scoped.pollProjectCommands(id), { commands: [] });
    await assert.rejects(scoped.acknowledgeProjectCommand(id, expired.command_id, applied), http(410));

    const replacement = await operator.rotateProjectCredential(id);
    const rotated = adapter(replacement.token);
    assert.notEqual(first.token, replacement.token);
    await assert.rejects(scoped.getProject(id), http(401));
    assert.equal((await rotated.getProject(id)).id, id);
    assert.equal((await other.getProject(project.id)).id, project.id);
    const { rows: [stored] } = await pool.query(`
      SELECT encode(token_digest, 'hex') AS digest FROM empire_core.project_credentials WHERE project_id = $1
    `, [id]);
    assert.notEqual(stored.digest, replacement.token);
    await pool.query(
      "UPDATE empire_core.project_credentials SET expires_at = now() - interval '1 second' WHERE project_id = $1",
      [id],
    );
    await assert.rejects(rotated.getProject(id), http(401));

    const { rows: audits } = await pool.query(`
      SELECT action, actor FROM empire_core.audit_events WHERE project_id = $1 ORDER BY action
    `, [id]);
    assert.deepEqual(audits, [
      { action: 'project.command.applied', actor: `project:${id}` },
      { action: 'project.command.issued', actor: 'local-operator' },
      { action: 'project.command.issued', actor: 'local-operator' },
      { action: 'project.credential.rotated', actor: 'local-operator' },
      { action: 'project.credential.rotated', actor: 'local-operator' },
      { action: 'project.event.received', actor: `project:${id}` },
      { action: 'project.heartbeat.received', actor: `project:${id}` },
      { action: 'project.registered', actor: 'local-operator' },
    ]);
  });

  await t.test('keeps untrusted reports inert and omits synthetic secrets from logs', async (t) => {
    const records: string[] = [];
    const stream = new Writable({
      write(chunk, _, done) { records.push(chunk.toString()); done(); },
    });
    const server = buildApp(new Pool(testConfig), token, stream);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const operator = createCoreClient(token, origin);
    const id = 'synthetic-boundary';
    await operator.registerProject({ id, name: 'Synthetic boundary' });
    const { token: scopedToken } = await operator.rotateProjectCredential(id);
    const scopedHeaders = { authorization: `Bearer ${scopedToken}` };
    const querySecret = randomBytes(32).toString('hex');
    const bodySecret = randomBytes(32).toString('hex');
    const event: ProjectEvent = {
      event_id: randomUUID(), project_id: id, schema_version: 1, type: 'job.completed',
      occurred_at: new Date().toISOString(), correlation_id: randomUUID(),
      payload: { job_id: randomUUID(), result: 'failed', duration_ms: 100 },
    };
    await pool.query(`
      CREATE FUNCTION empire_core.synthetic_report_error() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic storage failure %', NEW.document->>'correlation_id'; END;
      $$;
      CREATE TRIGGER synthetic_report_error BEFORE INSERT ON empire_core.project_reports
      FOR EACH ROW EXECUTE FUNCTION empire_core.synthetic_report_error();
    `);
    try {
      const error = await server.inject({ method: 'POST', url: '/v1/events', headers: scopedHeaders, payload: event });
      assert.equal(error.statusCode, 500);
      assert.deepEqual(error.json(), { error: 'internal_error' });
    } finally {
      await pool.query('DROP TRIGGER synthetic_report_error ON empire_core.project_reports');
      await pool.query('DROP FUNCTION empire_core.synthetic_report_error()');
    }

    const url = `/v1/events?token=${querySecret}`;
    for (const payload of [
      { ...event, type: 'project.command.issued' },
      { ...event, actor: 'local-operator' },
      { ...event, payload: { ...event.payload, instruction: bodySecret } },
      { ...event, payload: { ...event.payload, duration_ms: '100' } },
    ]) {
      const invalid = await server.inject({ method: 'POST', url, headers: scopedHeaders, payload });
      assert.equal(invalid.statusCode, 400);
      assert.deepEqual(invalid.json(), { error: 'invalid_input' });
    }
    const denied = await server.inject({ method: 'POST', url: `/v1/projects/${id}/commands`, headers: scopedHeaders,
      payload: { command_id: randomUUID(), type: 'pause', ttl_seconds: 30 } });
    assert.equal(denied.statusCode, 401);
    assert.deepEqual(await createCoreClient(scopedToken, origin).sendEvent(event),
      { report_id: event.event_id, status: 'accepted' });
    const { rows } = await pool.query(`
      SELECT action, actor FROM empire_core.audit_events WHERE project_id = $1 ORDER BY action
    `, [id]);
    assert.deepEqual(rows, [
      { action: 'project.credential.rotated', actor: 'local-operator' },
      { action: 'project.event.received', actor: `project:${id}` },
      { action: 'project.registered', actor: 'local-operator' },
    ]);
    assert.deepEqual((await pool.query('SELECT document FROM empire_core.project_reports WHERE project_id = $1', [id])).rows,
      [{ document: event }]);
    assert.equal((await pool.query('SELECT 1 FROM empire_core.project_commands WHERE project_id = $1', [id])).rowCount, 0);
    const logs = records.join('');
    assert.match(logs, /Core request failed/);
    // The real worker classifies the failure as an alert, or defers when a busy CI runner hits its load limit or
    // its 500 ms deadline. Either way the log carries a well-formed receipt and no cost.
    assert.match(logs, new RegExp('"gateway":(?:' +
      '\\{"route":"rules","outcome":"accepted","decision":"alert","reason":"classified","cost_sek_minor":0\\}|' +
      '\\{"route":null,"outcome":"defer","reason":"(?:resource_pressure|gateway_unavailable)","cost_sek_minor":0\\})'));
    assert.match(logs, /"url":"\/v1\/events"/);
    for (const secret of [token, scopedToken, querySecret, bodySecret, event.correlation_id]) {
      assert.equal(logs.includes(secret), false, 'synthetic secret appeared in request logs');
    }
  });

  await t.test('appends exact journal entries and deduplicates corrections over HTTP', async (t) => {
    const server = buildApp(new Pool(testConfig), token);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const sdk = createCoreClient(token, origin);
    const http = (status: number) => (error: unknown) =>
      error instanceof CoreApiError && error.status === status;
    const path = '/v1/ledger/entries';
    const sale: LedgerEntryInput = {
      entry_id: randomUUID(),
      project_id: project.id,
      category: 'revenue',
      amount_minor: '9007199254740993',
      currency: 'USD',
      recognized_on: '2026-10-31',
      settled_on: '2026-11-02',
      source_system: 'synthetic-platform-account',
      source_reference: 'sale-1',
      fx: { rate: '1.5', rate_date: '2026-10-31', source_reference: 'synthetic-fx-quote' },
    };
    const post = (payload: LedgerEntryInput) => server.inject({ method: 'POST', url: path, headers, payload });
    const replay = await Promise.all([post(sale), post(sale)]);
    assert.deepEqual(replay.map(({ statusCode }) => statusCode).sort(), [200, 201]);
    const stored = await sdk.getLedgerEntry(sale.entry_id);
    assert.deepEqual(replay.map((response) => response.json()), [stored, stored]);
    assert.deepEqual(stored, {
      ...sale, amount_sek_minor: '13510798882111490', reverses_entry_id: null, recorded_at: stored.recorded_at,
    });

    await assert.rejects(sdk.recordLedgerEntry({ ...sale, amount_minor: '1' }), http(409));
    await assert.rejects(sdk.recordLedgerEntry({ ...sale, entry_id: randomUUID() }), http(409));
    await assert.rejects(sdk.getLedgerEntry(randomUUID()), http(404));
    const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, origin);
    await assert.rejects(scoped.getLedgerEntry(sale.entry_id), http(401));
    await assert.rejects(scoped.recordLedgerEntry(sale), http(401));

    const refund: LedgerEntryInput = {
      ...sale,
      entry_id: randomUUID(), category: 'refund', amount_minor: '-1', source_reference: 'refund-1',
      settled_on: null,
    };
    assert.equal((await sdk.recordLedgerEntry(refund)).amount_sek_minor, '-2');
    const cost: LedgerEntryInput = {
      ...sale,
      entry_id: randomUUID(), category: 'shared_infrastructure', project_id: null, currency: 'SEK',
      amount_minor: '-15000', fx: null, source_reference: 'shared-cost-1',
    };
    assert.equal((await sdk.recordLedgerEntry(cost)).amount_sek_minor, cost.amount_minor);
    for (const change of [
      { amount_minor: '0' },
      { amount_minor: '1.5' },
      { amount_minor: '9223372036854775808' },
      { amount_minor: '-9223372036854775808' },
      { amount_minor: '9223372036854775807' }, // Fits original currency, overflows at the recorded rate.
      { recognized_on: '2026-02-29' },
      { currency: 'SEK' },
      { fx: null },
      { fx: { rate: '0', rate_date: '2026-10-31', source_reference: 'synthetic' } },
      { source_reference: '   ' },
    ]) await assert.rejects(sdk.recordLedgerEntry({ ...sale, ...change }), http(400));
    await assert.rejects(sdk.recordLedgerEntry({ ...sale, project_id: 'missing-project', entry_id: randomUUID(),
      source_reference: 'unregistered-project' }), http(404));

    const reversal: LedgerReversalInput = {
      entry_id: randomUUID(), recognized_on: '2026-11-03', settled_on: null,
      source_system: 'synthetic-correction', source_reference: 'sale-1-void',
    };
    const reverse = (entryId: string, payload: LedgerReversalInput) =>
      server.inject({ method: 'POST', url: `${path}/${entryId}/reversals`, headers, payload });
    const reversalResults = await Promise.all([
      reverse(sale.entry_id, reversal), reverse(sale.entry_id, reversal),
    ]);
    assert.deepEqual(reversalResults.map(({ statusCode }) => statusCode).sort(), [200, 201]);
    const reversed = await sdk.getLedgerEntry(reversal.entry_id);
    assert.deepEqual(reversalResults.map((response) => response.json()), [reversed, reversed]);
    assert.deepEqual(reversed, {
      ...stored, ...reversal, amount_minor: '-9007199254740993', amount_sek_minor: '-13510798882111490',
      reverses_entry_id: sale.entry_id, recorded_at: reversed.recorded_at,
    });
    assert.deepEqual(await sdk.getLedgerEntry(sale.entry_id), stored);
    await assert.rejects(sdk.reverseLedgerEntry(sale.entry_id, { ...reversal, settled_on: '2026-11-04' }), http(409));
    const anotherReversal = { ...reversal, entry_id: randomUUID(), source_reference: 'another-void' };
    await assert.rejects(sdk.reverseLedgerEntry(sale.entry_id, anotherReversal), http(409));
    await assert.rejects(sdk.reverseLedgerEntry(reversal.entry_id, anotherReversal), http(409));
    await assert.rejects(sdk.reverseLedgerEntry(randomUUID(), anotherReversal), http(404));
    await assert.rejects(scoped.reverseLedgerEntry(sale.entry_id, anotherReversal), http(401));

    await pool.query(`
      ALTER TABLE empire_core.audit_events ADD CONSTRAINT synthetic_reject_ledger
      CHECK (action <> 'ledger.entry.recorded') NOT VALID
    `);
    const rejected = { ...cost, entry_id: randomUUID(), source_reference: 'audit-rejected' };
    try {
      await assert.rejects(sdk.recordLedgerEntry(rejected), http(500));
      await assert.rejects(sdk.getLedgerEntry(rejected.entry_id), http(404));
    } finally {
      await pool.query('ALTER TABLE empire_core.audit_events DROP CONSTRAINT synthetic_reject_ledger');
    }

    for (const sql of [
      'UPDATE empire_core.ledger_entries SET recognized_on = recognized_on',
      'DELETE FROM empire_core.ledger_entries',
      `TRUNCATE empire_core.events, empire_core.jobs, empire_core.audit_events,
        empire_core.project_lifecycle_transitions, empire_core.sentinel_targets,
        empire_core.ledger_entries, empire_core.ledger_reconciliations`,
    ]) await assert.rejects(pool.query(sql), { code: '55000' });
    const { rows } = await pool.query(`
      SELECT audit.ledger_entry_id, audit.project_id, audit.actor, ledger.project_id AS entry_project_id
      FROM empire_core.audit_events AS audit
      JOIN empire_core.ledger_entries AS ledger ON ledger.entry_id = audit.ledger_entry_id
    `);
    const expected = [sale, refund, cost, { entry_id: reversal.entry_id, project_id: project.id }].map((entry) => ({
      ledger_entry_id: entry.entry_id, project_id: entry.project_id, actor: 'local-operator',
      entry_project_id: entry.project_id,
    }));
    assert.deepEqual(rows.sort((a, b) => a.ledger_entry_id.localeCompare(b.ledger_entry_id)),
      expected.sort((a, b) => a.ledger_entry_id.localeCompare(b.ledger_entry_id)));
  });

  await t.test('reconciles journal entries, closes months and recomputes break-even', async (t) => {
    const server = buildApp(new Pool(testConfig), token);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const sdk = createCoreClient(token, origin);
    const http = (status: number) => (error: unknown) =>
      error instanceof CoreApiError && error.status === status;
    const close: LedgerMonthCloseInput = { evidence_reference: 'synthetic-coverage', tax: null };
    const record = (category: LedgerEntryInput['category'], amount_minor: string, change: Partial<LedgerEntryInput> = {}) =>
      sdk.recordLedgerEntry({
        entry_id: randomUUID(), project_id: project.id, category, amount_minor, currency: 'SEK',
        recognized_on: '2024-01-31', settled_on: null, source_system: 'synthetic-months',
        source_reference: randomUUID(), fx: null, ...change,
      });
    const support = (entryId: string, qualifying_revenue = false) => sdk.reconcileLedgerEntry(entryId, {
      evidence_system: 'synthetic-review', evidence_reference: 'fixture-support', qualifying_revenue, statement: null,
    });
    const statement = (entry: Awaited<ReturnType<typeof record>>, reference: string, qualifying_revenue = false) => ({
      evidence_system: 'synthetic-bank-account', evidence_reference: reference, qualifying_revenue,
      statement: { amount_minor: entry.amount_minor, currency: entry.currency, settled_on: entry.settled_on! },
    } satisfies LedgerReconciliationInput);

    const sale = await record('revenue', '100000', {
      currency: 'USD', settled_on: '2024-02-01', source_reference: 'january-foreign-sale',
      fx: { rate: '1.5', rate_date: '2024-01-31', source_reference: 'synthetic-fx' },
    });
    const receipt = statement(sale, '=fixture,"foreign sale"', true);
    assert.equal((await sdk.getLedgerSummary('2024-01')).month.reconciliation_status, 'pending');
    await assert.rejects(sdk.closeLedgerMonth('2024-01', close), http(409));
    await assert.rejects(sdk.closeLedgerMonth('2024-02', close), http(409));
    await assert.rejects(sdk.reconcileLedgerEntry(sale.entry_id, {
      ...receipt, statement: { ...receipt.statement, amount_minor: '99999' },
    }), http(409));
    await assert.rejects(sdk.reconcileLedgerEntry(sale.entry_id, {
      ...receipt, statement: { ...receipt.statement, currency: 'SEK' },
    }), http(409));
    await assert.rejects(sdk.reconcileLedgerEntry(sale.entry_id, {
      ...receipt, statement: { ...receipt.statement, settled_on: '2024-01-31' },
    }), http(409));
    const evidence = await Promise.all([
      sdk.reconcileLedgerEntry(sale.entry_id, receipt), sdk.reconcileLedgerEntry(sale.entry_id, receipt),
    ]);
    assert.deepEqual(evidence[0], evidence[1]);
    await assert.rejects(sdk.reconcileLedgerEntry(sale.entry_id, { ...receipt, qualifying_revenue: false }), http(409));

    const second = await record('revenue', '30000', { project_id: 'synthetic-adapter', settled_on: '2024-01-31' });
    await sdk.reconcileLedgerEntry(second.entry_id, statement(second, 'january-second', true));
    const payout = await record('transfer', '30000', { settled_on: '2024-01-31' });
    await assert.rejects(sdk.reconcileLedgerEntry(payout.entry_id, statement(payout, 'january-second')), http(409));
    await sdk.reconcileLedgerEntry(payout.entry_id, statement(payout, 'january-payout'));
    const refund = await record('refund', '-10000', { settled_on: '2024-01-31' });
    await assert.rejects(support(refund.entry_id, true), http(400));
    await sdk.reconcileLedgerEntry(refund.entry_id, statement(refund, 'january-refund'));
    const deposit = await record('capital_contribution', '100000', { settled_on: '2024-01-31', project_id: null });
    await sdk.reconcileLedgerEntry(deposit.entry_id, statement(deposit, 'january-deposit'));
    const supportingEntries = [
      await record('direct_cost', '-10000'),
      await record('shared_infrastructure', '-20000', { project_id: null }),
      await record('ai_subscription', '-90000', { project_id: null }),
      await record('gambling_pl', '-5000'),
      await record('realized_investment_pl', '25000'),
      await record('transfer', '200000'),
      await record('unrealized_investment_pl', '500000'),
      await record('tax', '-3000', { project_id: null }),
    ];
    await Promise.all(supportingEntries.map(({ entry_id }) => support(entry_id)));

    const estimate: LedgerMonthCloseInput = {
      ...close, tax: { status: 'estimated', total_sek_minor: '10000', evidence_reference: 'synthetic-estimate' },
    };
    const januaryCloses = await Promise.all([
      sdk.closeLedgerMonth('2024-01', estimate), sdk.closeLedgerMonth('2024-01', estimate),
    ]);
    assert.deepEqual(januaryCloses[0], januaryCloses[1]);
    const january = (await sdk.getLedgerSummary('2024-01')).month;
    assert.equal(january.reconciliation_status, 'closed');
    assert.equal(january.unreconciled_entries, 0);
    assert.equal(january.qualifying_profit_sek_minor, '140000');
    assert.equal(january.target_sek_minor, '90000');
    assert.equal(january.qualifying_revenue_concentration_bps, 8333);
    assert.equal(january.profit_before_subscription_sek_minor, '160000');
    assert.equal(january.subscription_basis, 'journal');
    assert.equal(january.subscription_sek_minor, '90000');
    assert.equal(january.profit_after_subscription_sek_minor, '70000');
    assert.equal(january.booked_tax_sek_minor, '-3000');
    assert.equal(january.after_tax_profit_sek_minor, '60000');
    assert.equal(january.reconciled_cash_received_sek_minor, '30000');
    assert.equal(january.reconciled_net_cash_sek_minor, '120000');
    assert.equal(january.unrealized_investment_sek_minor, '500000');
    await sdk.closeLedgerMonth('2024-01', {
      evidence_reference: 'synthetic-coverage-confirmed',
      tax: { status: 'confirmed', total_sek_minor: '12000', evidence_reference: 'synthetic-confirmation' },
    });
    const confirmed = (await sdk.getLedgerSummary('2024-01')).month;
    assert.equal(confirmed.close?.tax?.status, 'confirmed');
    assert.equal(confirmed.after_tax_profit_sek_minor, '58000');

    const invoices = ['2024-02-29', '2024-03-01'] as const;
    const monthlySales = [];
    for (const [index, recognized_on] of invoices.entries()) {
      const revenue = await record('revenue', index === 0 ? '100000' : '110000', { recognized_on });
      monthlySales.push(revenue);
      await support(revenue.entry_id, true);
      const expense = await record('api_spend', '-10000', { recognized_on });
      await support(expense.entry_id);
      await sdk.closeLedgerMonth(recognized_on.slice(0, 7), close);
    }
    const february = (await sdk.getLedgerSummary('2024-02')).month;
    assert.equal(february.reconciled_cash_received_sek_minor, '150000');
    assert.equal(february.qualifying_profit_sek_minor, '90000');
    assert.equal(february.profit_after_subscription_sek_minor, '0');
    assert.equal(february.subscription_basis, 'configured');
    const march = await sdk.getLedgerSummary('2024-03');
    assert.equal(march.current_streak, 3);
    assert.equal(march.historical_best_streak, 3);
    assert.equal(march.stable_break_even, true);
    assert.equal(march.historical_achievement, true);
    assert.deepEqual(march.trailing[0], {
      months: 3, months_reported: 3, closed_months: 3, qualifying_profit_sek_minor: '330000',
      profit_after_subscription_sek_minor: '80000', reconciled_cash_received_sek_minor: '180000',
    });

    const aprilCost = await record('direct_cost', '-10000', {
      recognized_on: '2024-04-01', settled_on: '2024-04-02',
    });
    await support(aprilCost.entry_id);
    await sdk.closeLedgerMonth('2024-04', close);
    const april = await sdk.getLedgerSummary('2024-04');
    assert.equal(april.month.qualifying_profit_sek_minor, '-10000');
    assert.equal(april.month.settled_without_statement, 1);
    assert.equal(april.current_streak, 0);
    assert.equal(april.historical_achievement, true);
    await sdk.reconcileLedgerEntry(aprilCost.entry_id, statement(aprilCost, 'april-cost'));
    const matchedApril = (await sdk.getLedgerSummary('2024-04')).month;
    assert.equal(matchedApril.reconciliation_status, 'reopened');
    assert.equal(matchedApril.settled_without_statement, 0);
    assert.equal(matchedApril.reconciled_net_cash_sek_minor, '-10000');
    await sdk.closeLedgerMonth('2024-04', close);
    assert.equal((await sdk.getLedgerSummary('2024-04')).month.reconciliation_status, 'closed');

    const reversal = await sdk.reverseLedgerEntry(monthlySales[1].entry_id, {
      entry_id: randomUUID(), recognized_on: '2024-03-01', settled_on: null,
      source_system: 'synthetic-months', source_reference: 'march-correction',
    });
    const reopened = await sdk.getLedgerSummary('2024-03');
    assert.equal(reopened.month.reconciliation_status, 'reopened');
    assert.equal(reopened.month.qualifying_profit_sek_minor, '-10000');
    assert.equal(reopened.stable_break_even, false);
    await assert.rejects(sdk.closeLedgerMonth('2024-03', close), http(409));
    await support(reversal.entry_id);
    const replacement = await record('revenue', '80000', { recognized_on: '2024-03-01' });
    await support(replacement.entry_id, true);
    await sdk.closeLedgerMonth('2024-03', close);
    const corrected = await sdk.getLedgerSummary('2024-03');
    assert.equal(corrected.month.qualifying_profit_sek_minor, '70000');
    assert.equal(corrected.month.reconciliation_status, 'closed');
    assert.equal(corrected.historical_best_streak, 2);
    assert.equal(corrected.historical_achievement, false);

    const csv = await sdk.exportLedgerMonth('2024-02');
    assert.match(csv, /entry_id,project_id/);
    assert.ok(csv.includes('"2024-01-31","2024-02-01","150000","1.5"'));
    assert.ok(csv.includes(`"'=fixture,""foreign sale"""`));
    assert.ok(!csv.includes(second.entry_id));
    const current = (await sdk.getLedgerSummary()).month.month;
    const next = new Date(`${current}-01T00:00:00.000Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const policy = {
      effective_month: next.toISOString().slice(0, 7),
      target_sek_minor: '120000', subscription_sek_minor: '100000', qualifying_shared_cost_bps: 5000,
    };
    await assert.rejects(sdk.setLedgerPolicy({ ...policy, effective_month: current }), http(409));
    await assert.rejects(sdk.closeLedgerMonth(current, close), http(409));
    await assert.rejects(sdk.getLedgerSummary(policy.effective_month), http(400));
    const appliedPolicy = await sdk.setLedgerPolicy(policy);
    assert.deepEqual(await sdk.setLedgerPolicy(policy), appliedPolicy);
    assert.equal((await sdk.getLedgerSummary('2024-01')).month.target_sek_minor, '90000');
    // Install a synthetic already-effective policy to exercise historical reporting under different settings.
    await pool.query(`
      INSERT INTO empire_core.ledger_reporting_policies
        (effective_month, target_sek_minor, subscription_sek_minor, qualifying_shared_cost_bps)
      VALUES ('2024-05-01', 120000, 100000, 5000)
    `);
    const mayRevenue = await record('revenue', '125000', { recognized_on: '2024-05-01' });
    await support(mayRevenue.entry_id, true);
    const mayShared = await record('shared_infrastructure', '-15001', {
      recognized_on: '2024-05-01', project_id: null,
    });
    await support(mayShared.entry_id);
    const may = (await sdk.getLedgerSummary('2024-05')).month;
    assert.equal(may.qualifying_profit_sek_minor, '117499');
    assert.equal(may.target_sek_minor, '120000');
    assert.equal(may.subscription_sek_minor, '100000');
    assert.equal(may.profit_after_subscription_sek_minor, '9999');
    assert.equal(may.meets_target, false);
    const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, origin);
    await assert.rejects(scoped.getLedgerSummary('2024-03'), http(401));
    await assert.rejects(scoped.exportLedgerMonth('2024-03'), http(401));
  });

  await t.test('verifies Treasury availability against profit and cleared cash', async (t) => {
    const treasuryDb = `empire_test_${randomUUID().replaceAll('-', '')}`;
    const treasuryConfig = { ...config, database: treasuryDb };
    await admin.query(`CREATE DATABASE ${treasuryDb}`);
    const treasuryPool = new Pool(treasuryConfig);
    const server = buildApp(treasuryPool, token);
    t.after(async () => {
      try {
        await server.close();
      } finally {
        await admin.query(`DROP DATABASE ${treasuryDb}`);
      }
    });
    await migrate(treasuryConfig);
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const sdk = createCoreClient(token, origin);
    const http = (status: number) => (error: unknown) =>
      error instanceof CoreApiError && error.status === status;
    const empty = await sdk.getTreasuryAvailability();
    assert.equal(empty.available_for_withdrawal_sek_minor, null);
    assert.deepEqual(empty.blockers, ['cash_evidence_missing', 'tax_evidence_missing']);
    assert.equal(empty.subscription_sek_minor, '90000');

    await sdk.registerProject({ id: 'synthetic-treasury', name: 'Synthetic Treasury' });
    const record = (category: LedgerEntryInput['category'], amount_minor: string, settled = false) =>
      sdk.recordLedgerEntry({
        entry_id: randomUUID(), project_id: null, category, amount_minor, currency: 'SEK',
        recognized_on: empty.as_of, settled_on: settled ? empty.as_of : null,
        source_system: 'synthetic-treasury', source_reference: randomUUID(), fx: null,
      });
    const support = (entryId: string) => sdk.reconcileLedgerEntry(entryId, {
      evidence_system: 'synthetic-treasury-book', evidence_reference: 'fixture-support',
      qualifying_revenue: false, statement: null,
    });
    const match = (entry: Awaited<ReturnType<typeof record>>) => sdk.reconcileLedgerEntry(entry.entry_id, {
      evidence_system: 'synthetic-treasury-account', evidence_reference: entry.entry_id,
      qualifying_revenue: entry.category === 'revenue',
      statement: { amount_minor: entry.amount_minor, currency: entry.currency, settled_on: entry.settled_on! },
    });
    const cash: NonNullable<TreasuryEvidenceInput['cash']> = {
      eligible_liquid_cash_sek_minor: '4000000',
      outstanding_obligations_sek_minor: '300000',
      protected_operating_reserves_sek_minor: '400000',
      evidence_reference: 'synthetic-cash-coverage',
    };
    const tax: NonNullable<TreasuryEvidenceInput['tax']> = {
      status: 'estimated', total_tax_sek_minor: '800000', evidence_reference: 'synthetic-tax-assessment',
    };
    const review = (change: Partial<TreasuryEvidenceInput> = {}) =>
      sdk.recordTreasuryEvidence({ evidence_id: randomUUID(), cash, tax, ...change });
    await review({ tax: null });
    const unknownTax = await sdk.getTreasuryAvailability();
    assert.equal(unknownTax.cash_evidence_status, 'current');
    assert.equal(unknownTax.tax_evidence_status, 'missing');
    assert.equal(unknownTax.available_for_withdrawal_sek_minor, null);
    await review({ cash: null });
    const unknownCash = await sdk.getTreasuryAvailability();
    assert.equal(unknownCash.tax_evidence_status, 'current');
    assert.equal(unknownCash.cash_evidence_status, 'missing');
    assert.equal(unknownCash.available_for_withdrawal_sek_minor, null);

    const firstRevenue = await record('revenue', '3000000', true);
    await match(firstRevenue);
    const directCost = await record('direct_cost', '-3000000');
    const pending = await sdk.getTreasuryAvailability();
    assert.equal(pending.tax_evidence_status, 'stale');
    assert.ok(pending.blockers.includes('journal_reconciliation_incomplete'));
    await review();
    const unresolved = await sdk.getTreasuryAvailability();
    assert.equal(unresolved.available_for_withdrawal_sek_minor, null);
    assert.deepEqual(unresolved.blockers, ['journal_reconciliation_incomplete']);
    await support(directCost.entry_id);
    assert.deepEqual((await sdk.getTreasuryAvailability()).blockers, ['evidence_stale']);
    const subscription = await record('ai_subscription', '-90000');
    await support(subscription.entry_id);
    await review();
    const noProfit = await sdk.getTreasuryAvailability();
    assert.equal(noProfit.gross_revenue_sek_minor, '3000000');
    assert.equal(noProfit.realized_profit_before_subscription_sek_minor, '0');
    assert.equal(noProfit.subscription_sek_minor, '90000');
    assert.equal(noProfit.realized_profit_after_subscription_sek_minor, '-90000');
    assert.equal(noProfit.available_for_withdrawal_sek_minor, '0');

    for (const [category, amount] of [
      ['capital_contribution', '2000000'], ['transfer', '1000000'],
      ['unrealized_investment_pl', '3000000'], ['reserve', '-400000'],
      ['gambling_pl', '-10000'], ['revenue', '1000000'],
    ] as const) {
      const entry = await record(category, amount);
      await support(entry.entry_id);
    }
    await match(await record('gambling_pl', '500000', true));
    const cleared = await record('revenue', '5000000', true);
    await match(cleared);
    await match(await record('tax', '-200000', true));
    await match(await record('withdrawal', '-150000', true));

    const evidence = { evidence_id: randomUUID(), cash, tax };
    const responses = await Promise.all([
      sdk.recordTreasuryEvidence(evidence), sdk.recordTreasuryEvidence(evidence),
    ]);
    assert.deepEqual(responses[0], responses[1]);
    await assert.rejects(sdk.recordTreasuryEvidence({ ...evidence, tax: null }), http(409));
    await assert.rejects(review({ cash: { ...cash, outstanding_obligations_sek_minor: '-1' } }), http(400));
    await assert.rejects(review({ cash: { ...cash, eligible_liquid_cash_sek_minor: '9223372036854775808' } }), http(400));
    const cashLimited = await sdk.getTreasuryAvailability();
    assert.deepEqual(cashLimited.evidence, responses[0]);
    assert.deepEqual(cashLimited.blockers, []);
    assert.equal(cashLimited.gross_revenue_sek_minor, '9000000');
    assert.equal(cashLimited.realized_profit_before_subscription_sek_minor, '6490000');
    assert.equal(cashLimited.realized_profit_after_subscription_sek_minor, '6400000');
    assert.equal(cashLimited.eligible_realized_profit_sek_minor, '4900000');
    assert.equal(cashLimited.tax_paid_sek_minor, '200000');
    assert.equal(cashLimited.tax_provision_sek_minor, '800000');
    assert.equal(cashLimited.unpaid_tax_sek_minor, '600000');
    assert.equal(cashLimited.eligible_after_tax_profit_sek_minor, '4100000');
    assert.equal(cashLimited.cumulative_withdrawals_sek_minor, '150000');
    assert.equal(cashLimited.profit_headroom_sek_minor, '3550000');
    assert.equal(cashLimited.cash_headroom_sek_minor, '2700000');
    assert.equal(cashLimited.available_for_withdrawal_sek_minor, '2700000');

    const confirmedTax = { ...tax, status: 'confirmed' } as const;
    const higherCash = { ...cash, eligible_liquid_cash_sek_minor: '5000000' };
    await review({ cash: higherCash, tax: confirmedTax });
    const profitLimited = await sdk.getTreasuryAvailability();
    assert.equal(profitLimited.evidence?.tax?.status, 'confirmed');
    assert.equal(profitLimited.available_for_withdrawal_sek_minor, '3550000');

    const reversal = await sdk.reverseLedgerEntry(cleared.entry_id, {
      entry_id: randomUUID(), recognized_on: empty.as_of, settled_on: null,
      source_system: 'synthetic-treasury', source_reference: 'cleared-revenue-correction',
    });
    await support(reversal.entry_id);
    await match(await record('revenue', '2000000', true));
    const corrected = await sdk.getTreasuryAvailability();
    assert.equal(corrected.cash_evidence_status, 'stale');
    assert.equal(corrected.eligible_realized_profit_sek_minor, '1900000');
    assert.equal(corrected.available_for_withdrawal_sek_minor, null);
    await sdk.recordTreasuryEvidence(evidence);
    assert.equal((await sdk.getTreasuryAvailability()).cash_evidence_status, 'stale');
    await review({ cash: higherCash, tax: confirmedTax });
    assert.equal((await sdk.getTreasuryAvailability()).available_for_withdrawal_sek_minor, '550000');

    const previousMonth = new Date(`${empty.as_of.slice(0, 7)}-01T00:00:00.000Z`);
    previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
    const historicalCost = await sdk.recordLedgerEntry({
      entry_id: randomUUID(), project_id: null, category: 'direct_cost', amount_minor: '-200000',
      currency: 'SEK', recognized_on: previousMonth.toISOString().slice(0, 10), settled_on: null,
      source_system: 'synthetic-treasury', source_reference: 'prior-month-loss', fx: null,
    });
    await support(historicalCost.entry_id);
    await review({ cash: higherCash, tax: confirmedTax });
    const withPriorLoss = await sdk.getTreasuryAvailability();
    assert.equal(withPriorLoss.subscription_sek_minor, '180000');
    assert.equal(withPriorLoss.available_for_withdrawal_sek_minor, '260000');

    const scoped = createCoreClient((await sdk.rotateProjectCredential('synthetic-treasury')).token, origin);
    await assert.rejects(scoped.getTreasuryAvailability(), http(401));
    await assert.rejects(scoped.recordTreasuryEvidence(evidence), http(401));
    const transfer = await server.inject({ method: 'POST', url: '/v1/treasury/transfers', headers });
    assert.equal(transfer.statusCode, 404);
    await assert.rejects(treasuryPool.query('UPDATE empire_core.treasury_evidence SET tax_status = NULL'), { code: '55000' });
  });
  await t.test('records confirmed Treasury withdrawals, reversals and reward goals', async (t) => {
    const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
    const treasuryConfig = { ...config, database };
    await admin.query(`CREATE DATABASE ${database}`);
    const treasuryPool = new Pool(treasuryConfig);
    const server = buildApp(treasuryPool, token);
    t.after(async () => {
      try {
        await server.close();
      } finally {
        await admin.query(`DROP DATABASE ${database}`);
      }
    });
    await migrate(treasuryConfig);
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const sdk = createCoreClient(token, origin);
    const http = (status: number) => (error: unknown) =>
      error instanceof CoreApiError && error.status === status;
    const day = (await sdk.getTreasuryAvailability()).as_of;
    const [mac] = (await sdk.listTreasuryGoals()).goals;
    assert.equal(mac.name, 'New Mac mini');
    assert.equal(mac.target_sek_minor, '3000000');
    assert.equal(mac.reserved_sek_minor, null);
    assert.equal(mac.funded_notice_at, null);

    const other = { goal_id: randomUUID(), revision_id: randomUUID(), name: 'Synthetic second goal', target_sek_minor: '300000' };
    assert.deepEqual(await sdk.saveTreasuryGoal(other), other);
    const revision = { ...other, revision_id: randomUUID(), target_sek_minor: '600000' };
    assert.deepEqual(await sdk.saveTreasuryGoal(revision), revision);
    assert.deepEqual(await sdk.saveTreasuryGoal(other), other);
    const currentOther = (await sdk.listTreasuryGoals()).goals[1];
    assert.equal(currentOther.target_sek_minor, '600000');
    await assert.rejects(sdk.saveTreasuryGoal({ ...other, name: 'Different retry' }), http(409));

    const addRevenue = async (amount_minor: string) => {
      const entry = await sdk.recordLedgerEntry({
        entry_id: randomUUID(), project_id: null, category: 'revenue', amount_minor, currency: 'SEK',
        recognized_on: day, settled_on: day, source_system: 'synthetic-book', source_reference: randomUUID(), fx: null,
      });
      await sdk.reconcileLedgerEntry(entry.entry_id, {
        evidence_system: 'synthetic-account', evidence_reference: entry.entry_id, qualifying_revenue: true,
        statement: { amount_minor, currency: 'SEK', settled_on: day },
      });
    };
    await addRevenue('3090000');
    const review = (amount: string) => sdk.recordTreasuryEvidence({
      evidence_id: randomUUID(),
      cash: {
        eligible_liquid_cash_sek_minor: amount, outstanding_obligations_sek_minor: '0',
        protected_operating_reserves_sek_minor: '0', evidence_reference: 'synthetic-cash',
      },
      tax: { status: 'confirmed', total_tax_sek_minor: '0', evidence_reference: 'synthetic-tax' },
    });
    let evidenceId: string = randomUUID();
    const withdrawal = (amount: string, goal = mac.goal_id): TreasuryWithdrawalInput => ({
      withdrawal_id: randomUUID(), amount_sek_minor: amount, occurred_on: day, goal_id: goal,
      source_account_reference: 'synthetic-account', evidence_reference: randomUUID(),
      availability_evidence_id: evidenceId, owner_confirmed: true,
    });
    await assert.rejects(sdk.recordTreasuryWithdrawal(withdrawal('3000000')), http(409));
    evidenceId = (await review('3000000')).evidence_id;
    const [funded, saving] = (await sdk.listTreasuryGoals()).goals;
    assert.equal(funded.state, 'funded');
    assert.equal(funded.reserved_sek_minor, '3000000');
    assert.ok(funded.funded_notice_at);
    assert.equal(saving.state, 'saving');
    assert.equal(saving.reserved_sek_minor, '0');

    const before = await sdk.getLedgerSummary(day.slice(0, 7));
    const full = withdrawal('3000000');
    const missingConfirmation = await server.inject({
      method: 'POST', url: '/v1/treasury/withdrawals', headers, payload: { ...full, owner_confirmed: false },
    });
    assert.equal(missingConfirmation.statusCode, 400);
    await assert.rejects(sdk.recordTreasuryWithdrawal({ ...full, occurred_on: '9999-12-31' }), http(400));
    await assert.rejects(sdk.recordTreasuryWithdrawal({ ...full, goal_id: randomUUID() }), http(404));
    await assert.rejects(sdk.recordTreasuryWithdrawal({ ...full, goal_id: other.goal_id }), http(409));
    const [recorded, retry] = await Promise.all([sdk.recordTreasuryWithdrawal(full), sdk.recordTreasuryWithdrawal(full)]);
    assert.deepEqual(retry, recorded);
    assert.equal(recorded.actor, 'local-operator');
    assert.equal(recorded.reconciliation_status, 'owner_confirmed');
    await assert.rejects(sdk.recordTreasuryWithdrawal({ ...full, evidence_reference: 'changed-retry' }), http(409));

    const after = await sdk.getTreasuryAvailability();
    assert.equal(after.available_for_withdrawal_sek_minor, '0');
    assert.equal(after.realized_profit_after_subscription_sek_minor, '3000000');
    assert.equal(after.cumulative_withdrawals_sek_minor, '3000000');
    assert.deepEqual(await sdk.getLedgerSummary(day.slice(0, 7)), before);
    const completed = (await sdk.listTreasuryGoals()).goals[0];
    assert.equal(completed.state, 'completed');
    assert.equal(completed.withdrawn_sek_minor, '3000000');
    assert.equal(completed.funded_notice_at, funded.funded_notice_at);
    await assert.rejects(sdk.saveTreasuryGoal({ ...other, goal_id: mac.goal_id, revision_id: randomUUID() }), http(409));

    const reversal = { withdrawal_id: randomUUID(), occurred_on: day, evidence_reference: 'synthetic-reversal',
      owner_confirmed: true } as const;
    const reversed = await sdk.reverseTreasuryWithdrawal(full.withdrawal_id, reversal);
    assert.deepEqual(await sdk.reverseTreasuryWithdrawal(full.withdrawal_id, reversal), reversed);
    await assert.rejects(sdk.reverseTreasuryWithdrawal(full.withdrawal_id, {
      ...reversal, withdrawal_id: randomUUID(), evidence_reference: 'second-reversal',
    }), http(409));
    const restored = await sdk.getTreasuryAvailability();
    assert.equal(restored.available_for_withdrawal_sek_minor, '3000000');
    assert.equal(restored.cumulative_withdrawals_sek_minor, '0');
    assert.equal((await sdk.listTreasuryGoals()).goals[0].funded_notice_at, funded.funded_notice_at);
    await assert.rejects(sdk.recordTreasuryWithdrawal({
      ...full, withdrawal_id: randomUUID(), amount_sek_minor: '1',
    }), http(409));
    await assert.rejects(sdk.recordLedgerEntry({
      entry_id: randomUUID(), project_id: null, category: 'withdrawal', amount_minor: '-1', currency: 'SEK',
      recognized_on: day, settled_on: day, source_system: full.source_account_reference,
      source_reference: full.evidence_reference, fx: null,
    }), http(409));

    await addRevenue('1000000');
    evidenceId = (await review('3000000')).evidence_id;
    await assert.rejects(sdk.recordTreasuryWithdrawal({
      ...withdrawal('1'), availability_evidence_id: full.availability_evidence_id,
    }), http(409));
    const race = await Promise.allSettled([
      sdk.recordTreasuryWithdrawal(withdrawal('1800000')), sdk.recordTreasuryWithdrawal(withdrawal('1800000')),
    ]);
    const successes = race.filter((result) => result.status === 'fulfilled');
    assert.equal(successes.length, 1);
    const rejected = race.find((result) => result.status === 'rejected');
    assert.ok(rejected && http(409)(rejected.reason));
    const winner = successes[0].value;
    const limited = await sdk.getTreasuryAvailability();
    assert.equal(limited.profit_headroom_sek_minor, '2200000');
    assert.equal(limited.cash_headroom_sek_minor, '1200000');
    assert.equal(limited.available_for_withdrawal_sek_minor, '1200000');
    evidenceId = (await review('1200000')).evidence_id;
    assert.equal((await sdk.getTreasuryAvailability()).available_for_withdrawal_sek_minor, '1200000');

    const { goal_id, ...unassigned } = withdrawal('600000');
    const personal = await sdk.recordTreasuryWithdrawal(unassigned);
    assert.equal(personal.goal_id, null);
    const [partial, waiting] = (await sdk.listTreasuryGoals()).goals;
    assert.equal(partial.state, 'withdrawn');
    assert.equal(partial.withdrawn_sek_minor, '1800000');
    assert.equal(partial.reserved_sek_minor, '600000');
    assert.equal(partial.remaining_sek_minor, '600000');
    assert.equal(waiting.reserved_sek_minor, '0');

    await sdk.reverseTreasuryWithdrawal(winner.withdrawal_id, {
      ...reversal, withdrawal_id: randomUUID(), evidence_reference: 'correction-after-cash-review',
    });
    const unverified = await sdk.getTreasuryAvailability();
    assert.equal(unverified.available_for_withdrawal_sek_minor, null);
    assert.equal(unverified.cash_evidence_status, 'stale');
    assert.equal(unverified.tax_evidence_status, 'current');
    assert.equal((await sdk.listTreasuryGoals()).goals[0].reserved_sek_minor, null);
    await review('2400000');
    assert.equal((await sdk.getTreasuryAvailability()).available_for_withdrawal_sek_minor, '2400000');
    assert.equal((await sdk.listTreasuryWithdrawals()).withdrawals.length, 5);

    // The phone's projections carry the operator's figures, without account or evidence references.
    const phone = await readMobileTreasury(treasuryPool);
    const [availability, { goals }, { withdrawals }] = await Promise.all([
      sdk.getTreasuryAvailability(), sdk.listTreasuryGoals(), sdk.listTreasuryWithdrawals(),
    ]);
    assert.equal(phone.available_for_withdrawal_sek_minor, availability.available_for_withdrawal_sek_minor);
    assert.equal(phone.cumulative_withdrawals_sek_minor, availability.cumulative_withdrawals_sek_minor);
    assert.equal(phone.protected_operating_reserves_sek_minor,
      availability.evidence?.cash?.protected_operating_reserves_sek_minor ?? null);
    assert.deepEqual(phone.blockers, availability.blockers);
    assert.deepEqual(phone.goals.map(({ goal_id, state, reserved_sek_minor }) => [goal_id, state, reserved_sek_minor]),
      goals.map(({ goal_id, state, reserved_sek_minor }) => [goal_id, state, reserved_sek_minor]));
    assert.deepEqual(phone.withdrawals.map(({ withdrawal_id }) => withdrawal_id),
      withdrawals.map(({ withdrawal_id }) => withdrawal_id));
    const serialized = JSON.stringify(phone);
    for (const { evidence_reference, source_account_reference } of withdrawals) {
      assert.ok(!serialized.includes(evidence_reference) && !serialized.includes(source_account_reference));
    }
    const ledger = await readMobileLedger(treasuryPool);
    const summary = await sdk.getLedgerSummary();
    assert.equal(ledger.qualifying_profit_sek_minor, summary.month.qualifying_profit_sek_minor);
    assert.equal(ledger.profit_after_subscription_sek_minor, summary.month.profit_after_subscription_sek_minor);
    assert.equal(ledger.current_streak, summary.current_streak);
    assert.equal(ledger.month, summary.month.month);
    assert.equal((await treasuryPool.query('SELECT count(*)::int AS count FROM empire_core.treasury_goal_notices')).rows[0].count, 1);
    await assert.rejects(treasuryPool.query('DELETE FROM empire_core.treasury_withdrawals'), { code: '55000' });

    await sdk.registerProject({ id: 'synthetic-treasury', name: 'Synthetic Treasury' });
    const scoped = createCoreClient((await sdk.rotateProjectCredential('synthetic-treasury')).token, origin);
    await assert.rejects(scoped.listTreasuryGoals(), http(401));
    await assert.rejects(scoped.listTreasuryWithdrawals(), http(401));
    await assert.rejects(scoped.saveTreasuryGoal(other), http(401));
    await assert.rejects(scoped.recordTreasuryWithdrawal(withdrawal('1')), http(401));
    await assert.rejects(scoped.reverseTreasuryWithdrawal(full.withdrawal_id, reversal), http(401));
    for (const action of ['transfers', 'payments', 'purchases']) {
      const response = await server.inject({ method: 'POST', url: `/v1/treasury/${action}`, headers });
      assert.equal(response.statusCode, 404);
    }
  });

  await t.test('deduplicates Action Center proposals and audits the decision workflow', async (t) => {
    const destination = 'https://console.example.com/review';
    const actionPool = new Pool(testConfig);
    const server = buildApp(actionPool, token, false, [destination]);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const sdk = createCoreClient(token, origin);
    const http = (status: number) => (error: unknown) =>
      error instanceof CoreApiError && error.status === status;
    const project = { id: 'synthetic-actions', name: 'Synthetic Action Center' };
    const otherProject = { id: 'other-synthetic-actions', name: 'Other Synthetic Action Center' };
    await sdk.registerProject(project);
    await sdk.registerProject(otherProject);
    const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, origin);
    const dateIn = (milliseconds: number) => new Date(Date.now() + milliseconds).toISOString();
    const sourceEvent = (): ProjectEvent => ({
      project_id: project.id, event_id: randomUUID(), schema_version: 1, type: 'job.completed',
      occurred_at: dateIn(0), correlation_id: randomUUID(),
      payload: { job_id: randomUUID(), result: 'failed', duration_ms: 10 },
    });
    const event = sourceEvent();
    const events = await Promise.all([scoped.sendEvent(event), scoped.sendEvent(event)]);
    assert.deepEqual(events.map(({ status }) => status).sort(), ['accepted', 'duplicate']);
    assert.deepEqual(await sdk.listActions(), { actions: [] });

    const proposal: ActionInput = {
      project_id: project.id, source_event_id: event.event_id, title: 'Review synthetic job result',
      reason: 'A human decision is required', evidence_references: ['synthetic:job-log'], estimated_minutes: 5,
      deadline_at: dateIn(60_000), risk: 'medium', amount: { amount_minor: '1200', currency: 'SEK' },
      external_url: destination, instructions: 'Review this synthetic result.',
      approval: { scope: 'Review one synthetic result', expires_at: dateIn(30_000) },
    };
    const newProposal = async (change: Partial<ActionInput> = {}) => {
      const event = sourceEvent();
      await scoped.sendEvent(event);
      return { ...proposal, source_event_id: event.event_id, ...change };
    };

    await assert.rejects(scoped.createAction(proposal), http(401));
    await assert.rejects(sdk.createAction({ ...proposal, project_id: otherProject.id }), http(404));
    await assert.rejects(sdk.createAction({ ...proposal, source_event_id: randomUUID() }), http(404));
    await assert.rejects(sdk.createAction({ ...proposal, deadline_at: dateIn(-1_000), approval: null }), http(410));
    await assert.rejects(sdk.createAction({ ...proposal, approval: { scope: 'Synthetic', expires_at: dateIn(120_000) } }), http(400));
    for (const url of [
      'http://console.example.com/review', 'https://console.example.com.evil.example/review',
      'https://example.com@console.example.com/review', 'https://console.example.com:8443/review',
      'https://console.example.com/review?token=synthetic', 'https://console.example.com/review#synthetic',
      'https://console.example.com/redirect', 'https://console.example.com/review%2f',
      'https://console.example.com/tool/../review', 'https://console.example.com/review\n',
    ]) {
      await assert.rejects(sdk.createAction({ ...proposal, external_url: url }), http(400));
    }
    const [action, duplicate] = await Promise.all([sdk.createAction(proposal), sdk.createAction(proposal)]);
    const id = action.action_id;
    assert.deepEqual(duplicate, action);
    assert.deepEqual(await sdk.getAction(id), action);
    assert.equal(action.status, 'pending');
    assert.equal(action.source, 'project');
    assert.equal(action.external_host, 'console.example.com');
    assert.equal(action.external_url, destination);
    assert.deepEqual(await sdk.listActionDecisions(id), { decisions: [] });
    assert.equal((await sdk.listActions()).actions.length, 1);
    const laterRoutineAction = await sdk.createAction(await newProposal({ approval: null }));
    assert.deepEqual((await sdk.listActions()).actions.map(({ action_id }) => action_id),
      [id, laterRoutineAction.action_id]);
    await assert.rejects(sdk.createAction({ ...proposal, title: 'Changed proposal' }), http(409));
    await assert.rejects(scoped.listActions(), http(401));
    await assert.rejects(scoped.getAction(id), http(401));
    await assert.rejects(scoped.listActionDecisions(id), http(401));
    await assert.rejects(scoped.getCurrentActionApproval(id), http(401));

    const withoutDestination = buildApp(new Pool(testConfig), token);
    t.after(() => withoutDestination.close());
    const hidden = await withoutDestination.inject({ url: `/v1/actions/${id}`, headers });
    assert.equal(hidden.json().external_url, null);
    assert.equal(hidden.json().external_host, null);
    assert.equal(hidden.headers['cache-control'], 'no-store');

    const decision = (kind: ActionDecisionInput['decision'], fields: Partial<ActionDecisionInput> = {}): ActionDecisionInput =>
      ({ decision_id: randomUUID(), decision: kind, ...fields });
    const deferred = decision('defer', { defer_until: dateIn(15_000), note: 'Review after the synthetic check' });
    await assert.rejects(sdk.recordActionDecision(id, decision('defer')), http(400));
    await assert.rejects(sdk.recordActionDecision(id, { ...deferred, defer_until: dateIn(-5_000) }), http(400));
    await assert.rejects(sdk.recordActionDecision(id, { ...deferred, defer_until: proposal.deadline_at }), http(400));
    await sdk.recordActionDecision(id, deferred);
    assert.equal((await sdk.getAction(id)).status, 'deferred');
    const approve = decision('approve');
    await assert.rejects(scoped.recordActionDecision(id, approve), http(401));
    await assert.rejects(sdk.getCurrentActionApproval(id), http(409));
    const [receipt, retry] = await Promise.all([
      sdk.recordActionDecision(id, approve), sdk.recordActionDecision(id, approve),
    ]);
    assert.deepEqual(retry, receipt);
    assert.equal(receipt.actor, 'local-operator');
    const approved = await sdk.getCurrentActionApproval(id);
    assert.deepEqual(approved, {
      action_id: id, project_id: project.id, decision_id: approve.decision_id,
      scope: proposal.approval!.scope, expires_at: proposal.approval!.expires_at, amount: proposal.amount,
    });
    assert.equal((await sdk.getAction(id)).status, 'approved');
    await assert.rejects(sdk.recordActionDecision(id, { ...approve, decision: 'reject' }), http(409));
    await assert.rejects(sdk.recordActionDecision(id, decision('complete_manually')), http(400));
    assert.equal((await sdk.getAction(id)).status, 'approved');

    const research = decision('request_research', { note: 'Gather more evidence' });
    await sdk.recordActionDecision(id, research);
    assert.equal((await sdk.getAction(id)).status, 'research_requested');
    await assert.rejects(sdk.getCurrentActionApproval(id), http(409));
    const complete = decision('complete_manually', { completion_evidence_reference: 'synthetic:manual-receipt', actual_minutes: 3 });
    await sdk.recordActionDecision(id, complete);
    assert.equal((await sdk.getAction(id)).status, 'completed');
    await assert.rejects(sdk.recordActionDecision(id, decision('reject')), http(409));
    assert.deepEqual(await sdk.recordActionDecision(id, approve), receipt);
    await assert.rejects(sdk.getCurrentActionApproval(id), http(409));
    assert.deepEqual((await sdk.listActionDecisions(id)).decisions.map(({ decision }) => decision),
      ['defer', 'approve', 'request_research', 'complete_manually']);

    const audit = await actionPool.query(`
      SELECT action, actor FROM empire_core.audit_events WHERE action_id = $1 ORDER BY created_at, action
    `, [id]);
    assert.deepEqual(audit.rows.map(({ action }) => action),
      ['action.created', 'action.defer', 'action.approve', 'action.request_research', 'action.complete_manually']);
    assert.ok(audit.rows.every(({ actor }) => actor === 'local-operator'));
    await assert.rejects(actionPool.query('UPDATE empire_core.actions SET created_at = now() WHERE id = $1', [id]), { code: '55000' });
    await assert.rejects(actionPool.query('DELETE FROM empire_core.action_decisions WHERE action_id = $1', [id]), { code: '55000' });

    const rejectable = await sdk.createAction(await newProposal({ approval: null, external_url: null }));
    await assert.rejects(sdk.recordActionDecision(rejectable.action_id, decision('approve')), http(409));
    const reject = decision('reject');
    await actionPool.query(`ALTER TABLE empire_core.audit_events
      ADD CONSTRAINT synthetic_action_audit_failure CHECK (action <> 'action.reject') NOT VALID`);
    try {
      await assert.rejects(sdk.recordActionDecision(rejectable.action_id, reject), http(500));
      assert.equal((await sdk.getAction(rejectable.action_id)).status, 'pending');
      assert.deepEqual(await sdk.listActionDecisions(rejectable.action_id), { decisions: [] });
    } finally {
      await actionPool.query('ALTER TABLE empire_core.audit_events DROP CONSTRAINT synthetic_action_audit_failure');
    }
    await sdk.recordActionDecision(rejectable.action_id, reject);
    assert.equal((await sdk.getAction(rejectable.action_id)).status, 'rejected');
    await assert.rejects(sdk.recordActionDecision(rejectable.action_id, complete), http(409));

    const expires = dateIn(1_750);
    const briefScope = { scope: 'One synthetic review', expires_at: expires };
    const expiring = await sdk.createAction(await newProposal({ approval: briefScope }));
    const waiting = await sdk.createAction(await newProposal({ approval: briefScope }));
    const deadline = await sdk.createAction(await newProposal({ deadline_at: expires, approval: null }));
    const priorApproval = decision('approve');
    await sdk.recordActionDecision(expiring.action_id, priorApproval);
    assert.equal((await sdk.getAction(expiring.action_id)).status, 'approved');

    const lock = await actionPool.connect();
    let pendingApproval: Promise<void>;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM empire_core.actions WHERE id = $1 FOR UPDATE', [waiting.action_id]);
      pendingApproval = assert.rejects(sdk.recordActionDecision(waiting.action_id, decision('approve')), http(410));
      await lock.query('SELECT pg_sleep(GREATEST(0, extract(epoch FROM ($1::timestamptz - clock_timestamp()))) + 0.05)', [expires]);
    } finally {
      try {
        await lock.query('ROLLBACK');
      } finally {
        lock.release();
      }
    }
    await pendingApproval;

    assert.equal((await sdk.getAction(expiring.action_id)).status, 'approval_expired');
    assert.deepEqual((await sdk.listActionDecisions(waiting.action_id)).decisions, []);
    assert.deepEqual(await sdk.recordActionDecision(expiring.action_id, priorApproval),
      (await sdk.listActionDecisions(expiring.action_id)).decisions[0]);
    await assert.rejects(sdk.getCurrentActionApproval(expiring.action_id), http(410));
    await assert.rejects(sdk.recordActionDecision(expiring.action_id, decision('approve')), http(410));
    assert.equal((await sdk.getAction(deadline.action_id)).status, 'expired');
    await assert.rejects(sdk.recordActionDecision(deadline.action_id, decision('reject')), http(410));
  });

  await t.test('derives and audits cosmetic progression from corrected financial evidence', async (t) => {
    const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
    const lifeConfig = { ...config, database };
    await admin.query(`CREATE DATABASE ${database}`);
    const lifePool = new Pool(lifeConfig);
    const server = buildApp(lifePool, token);
    t.after(async () => {
      try {
        await server.close();
      } finally {
        await admin.query(`DROP DATABASE ${database}`);
      }
    });
    await migrate(lifeConfig);
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const sdk = createCoreClient(token, origin);
    const initial = await sdk.getLifeProgression();
    assert.equal(initial.lifestyle_id, 'cramped-apartment');
    assert.equal(initial.next_lifestyle_id, 'better-furniture');
    assert.equal(initial.wealth_sek_minor, '0');
    assert.equal(initial.qualifying_streak, 0);
    assert.deepEqual(initial.history, []);
    const project = { id: 'synthetic-life', name: 'Synthetic Empire Life' };
    await sdk.registerProject(project);
    const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, origin);
    await assert.rejects(scoped.getLifeProgression(),
      (error: unknown) => error instanceof CoreApiError && error.status === 401);
    const day = initial.as_of;
    const priorMonth = (months: number) => {
      const first = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
      first.setUTCMonth(first.getUTCMonth() - months);
      return first.toISOString().slice(0, 7);
    };
    const sourceSystem = 'synthetic-life-fixture';
    const record = (category: LedgerEntryInput['category'], amount_minor: string, change: Partial<LedgerEntryInput> = {}) =>
      sdk.recordLedgerEntry({
        entry_id: randomUUID(), category, amount_minor, currency: 'SEK', recognized_on: day, settled_on: day,
        project_id: null, source_system: sourceSystem, source_reference: randomUUID(), fx: null, ...change,
      });
    const reconcile = (entry: Awaited<ReturnType<typeof record>>, statement = true) => sdk.reconcileLedgerEntry(entry.entry_id, {
      evidence_system: 'synthetic-life-review', evidence_reference: entry.entry_id,
      qualifying_revenue: entry.category === 'revenue' && entry.reverses_entry_id === null,
      statement: statement ? { amount_minor: entry.amount_minor, currency: entry.currency, settled_on: entry.settled_on! } : null,
    });
    const sale = async (months: number, amount: string) => {
      const date = `${priorMonth(months)}-04`;
      const entry = await record('revenue', amount, { recognized_on: date, settled_on: date, project_id: project.id });
      await reconcile(entry);
      return entry;
    };
    const close = (month: string) => sdk.closeLedgerMonth(month, {
      evidence_reference: `synthetic-life-close-${randomUUID()}`, tax: null,
    });
    const earned = (state: Awaited<ReturnType<typeof sdk.getLifeProgression>>, id: string) =>
      state.rules.find((rule) => rule.id === id)?.earned_at;

    for (const [category, amount] of [
      ['capital_contribution', '5000000'], ['unrealized_investment_pl', '5000000'],
      ['gambling_pl', '5000000'], ['withdrawal', '-100'],
    ] as const) {
      await reconcile(await record(category, amount));
    }
    const backtest = await record('revenue', '5000000', { simulated: true });
    assert.equal(backtest.simulated, true);
    await reconcile(backtest);
    const simulatedReversal = await sdk.reverseLedgerEntry(backtest.entry_id, {
      entry_id: randomUUID(), recognized_on: day, settled_on: null, source_system: sourceSystem, source_reference: randomUUID(),
    });
    assert.equal(simulatedReversal.simulated, true);
    const excluded = await sdk.getLifeProgression();
    assert.equal(excluded.wealth_sek_minor, '0');
    assert.equal(excluded.confirmed_withdrawals_sek_minor, '0');
    assert.deepEqual(excluded.history, []);
    assert.equal((await sdk.getLedgerSummary()).month.qualifying_profit_sek_minor, '0');

    const oldest = await sale(4, '1300000');
    await sale(3, '1300000');
    await sale(2, '1300000');
    const subscriptionDate = `${priorMonth(4)}-04`;
    await reconcile(await record('ai_subscription', '-70000', { recognized_on: subscriptionDate, settled_on: subscriptionDate }));
    for (const months of [4, 3, 2]) await close(priorMonth(months));
    const [vested, replay] = await Promise.all([sdk.getLifeProgression(), sdk.getLifeProgression()]);
    assert.deepEqual(replay, vested);
    assert.equal(vested.wealth_sek_minor, '3470000');
    assert.equal(vested.lifestyle_id, 'nice-house');
    assert.equal(vested.next_lifestyle_id, 'luxury-house');
    assert.equal(vested.qualifying_streak, 0);
    assert.ok(earned(vested, 'the-machines-pay-rent'));
    assert.equal(vested.history.filter((event) => event.achievement_id === 'nice-house').length, 1);

    await sale(1, '250000');
    await close(priorMonth(1));
    const stable = await sdk.getLifeProgression();
    assert.equal(stable.qualifying_streak, 4);
    assert.equal(stable.latest_month_qualifying_profit_sek_minor, '250000');
    assert.equal(stable.wealth_sek_minor, '3720000');
    assert.equal(stable.lifestyle_id, vested.lifestyle_id);
    assert.deepEqual(stable.history, vested.history);

    const review = await sdk.recordTreasuryEvidence({
      evidence_id: randomUUID(),
      cash: {
        eligible_liquid_cash_sek_minor: '3000000', outstanding_obligations_sek_minor: '0',
        protected_operating_reserves_sek_minor: '0', evidence_reference: 'synthetic-life-cash',
      },
      tax: { status: 'confirmed', total_tax_sek_minor: '0', evidence_reference: 'synthetic-life-tax' },
    });
    const [mac] = (await sdk.listTreasuryGoals()).goals;
    assert.equal(mac.state, 'funded');
    assert.equal(earned(await sdk.getLifeProgression(), 'the-new-machine'), null);
    await reconcile(await record('revenue', '8000000', { simulated: true }));
    assert.equal((await sdk.getTreasuryAvailability()).cash_evidence_status, 'current');
    const withdrawal = await sdk.recordTreasuryWithdrawal({
      withdrawal_id: randomUUID(), occurred_on: day, amount_sek_minor: '3000000', goal_id: mac.goal_id,
      source_account_reference: 'synthetic-life-account', evidence_reference: 'synthetic-life-withdrawal',
      availability_evidence_id: review.evidence_id, owner_confirmed: true,
    });
    const rewarded = await sdk.getLifeProgression();
    assert.equal(rewarded.confirmed_withdrawals_sek_minor, '3000000');
    assert.equal(rewarded.wealth_sek_minor, stable.wealth_sek_minor);
    assert.ok(earned(rewarded, 'the-new-machine'));
    assert.ok(earned(rewarded, 'treat-yourself'));
    assert.ok(earned(rewarded, 'payday'));
    assert.equal(earned(rewarded, 'money-well-spent'), null);

    const lossDate = `${priorMonth(1)}-06`;
    await reconcile(await record('direct_cost', '-3750000', { recognized_on: lossDate, settled_on: lossDate }));
    await close(priorMonth(1));
    const downturn = await sdk.getLifeProgression();
    assert.equal(downturn.qualifying_streak, 0);
    assert.equal(downturn.latest_month_qualifying_profit_sek_minor, '-3500000');
    assert.equal(downturn.wealth_sek_minor, '-30000');
    assert.equal(downturn.lifestyle_id, 'nice-house');
    assert.equal(earned(downturn, 'nice-house'), earned(vested, 'nice-house'));

    await sdk.reverseTreasuryWithdrawal(withdrawal.withdrawal_id, {
      withdrawal_id: randomUUID(), occurred_on: day, evidence_reference: 'synthetic-life-withdrawal-reversal',
      owner_confirmed: true,
    });
    const correction = await sdk.reverseLedgerEntry(oldest.entry_id, {
      entry_id: randomUUID(), recognized_on: day, settled_on: null, source_system: sourceSystem,
      source_reference: 'synthetic-life-oldest-sale-reversal',
    });
    await reconcile(correction, false);
    const corrected = await sdk.getLifeProgression();
    assert.equal(corrected.confirmed_withdrawals_sek_minor, '0');
    assert.equal(corrected.wealth_sek_minor, '-1330000');
    assert.equal(earned(corrected, 'nice-house'), null);
    assert.equal(earned(corrected, 'the-machines-pay-rent'), null);
    assert.ok(earned(corrected, 'improved-workstation'));
    assert.equal(earned(corrected, 'the-new-machine'), null);
    for (const id of ['nice-house', 'the-new-machine', 'the-machines-pay-rent']) {
      const events = corrected.history.filter((event) => event.achievement_id === id);
      assert.deepEqual(events.map((event) => event.transition), ['earned', 'revoked']);
      assert.equal(events[1].previous_event_id, events[0].event_id);
      assert.equal(events[1].rule_version, 1);
    }
    await reconcile(await record('revenue', '8000000', { settled_on: null }), false);
    assert.equal((await sdk.getLifeProgression()).wealth_sek_minor, corrected.wealth_sek_minor);
    await reconcile(await record('realized_investment_pl', '500000'));
    const recovered = await sdk.getLifeProgression();
    assert.equal(recovered.wealth_sek_minor, '-830000');
    assert.deepEqual(recovered.history, corrected.history);
    const diversificationMonth = priorMonth(2);
    for (const id of ['second-synthetic-life', 'third-synthetic-life']) {
      await sdk.registerProject({ id, name: id });
      await reconcile(await record('revenue', '10000', {
        project_id: id, recognized_on: `${diversificationMonth}-04`, settled_on: `${diversificationMonth}-04`,
      }));
    }
    assert.equal(earned(await sdk.getLifeProgression(), 'diversification'), null);
    await close(diversificationMonth);
    const diversified = await sdk.getLifeProgression();
    assert.ok(earned(diversified, 'diversification'));
    assert.equal(earned(diversified, 'the-corporation'), null);
    await assert.rejects(lifePool.query('DELETE FROM empire_core.life_achievement_events'), { code: '55000' });
  });
  await t.test('pauses only the affected project on an operator-approved synthetic cap breach', async (t) => {
    const server = buildApp(new Pool(testConfig), token);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const operator = createCoreClient(token, origin);
    const controlled = 'synthetic-lifecycle-controls';
    const manifest = (await operator.getProject('synthetic-adapter')).manifest!;
    await operator.registerProject({ id: controlled, name: controlled,
      manifest: { ...manifest, permitted_controls: ['pause', 'resume'] } });
    const adapter = createCoreClient((await operator.rotateProjectCredential(controlled)).token, origin);
    const otherBefore = await operator.getProjectLifecycle(project.id);
    const ledgerBefore = await pool.query(`
      SELECT 'journal' AS source, to_jsonb(entry) AS data FROM empire_core.ledger_entries AS entry
      UNION ALL SELECT 'match', to_jsonb(match) FROM empire_core.ledger_reconciliations AS match
      UNION ALL SELECT 'close', to_jsonb(closed) FROM empire_core.ledger_month_closes AS closed
      ORDER BY 1, 2
    `);
    assert.ok(ledgerBefore.rowCount);
    const http = (status: number) => (error: unknown) => error instanceof CoreApiError && error.status === status;
    const breach = { transition_id: randomUUID(), action: 'simulate_budget_breach', cap_minor: 10_000,
      observed_minor: 10_000 } as const;
    await assert.rejects(adapter.transitionProjectLifecycle(controlled, breach), http(401));
    await assert.rejects(adapter.getProjectLifecycle(controlled), http(401));
    await assert.rejects(operator.transitionProjectLifecycle(controlled, { ...breach, observed_minor: 9_999 }), http(409));
    assert.deepEqual(await operator.getProjectLifecycle(controlled), {
      project_id: controlled, state: 'active', latest_transition: null,
    });
    const stale = await operator.issueProjectCommand(controlled, { command_id: randomUUID(), type: 'resume', ttl_seconds: 300 });
    const paused = await Promise.all([
      operator.transitionProjectLifecycle(controlled, breach), operator.transitionProjectLifecycle(controlled, breach),
    ]);
    assert.deepEqual(paused[0], paused[1]);
    const [pause] = paused;
    assert.equal(pause.previous_state, 'active');
    assert.equal(pause.state, 'paused');
    assert.ok(pause.command_id);
    assert.deepEqual((await operator.getProjectLifecycle(controlled)).latest_transition, pause);
    assert.deepEqual(await operator.getProjectLifecycle(project.id), otherBefore);
    assert.deepEqual(await adapter.pollProjectCommands(controlled).then(({ commands }) => commands.map(({ command_id }) => command_id)),
      [pause.command_id]);
    await assert.rejects(adapter.acknowledgeProjectCommand(controlled, stale.command_id, { outcome: 'applied' }), http(409));
    await adapter.acknowledgeProjectCommand(controlled, pause.command_id, { outcome: 'applied' });
    await assert.rejects(operator.transitionProjectLifecycle(controlled, { ...breach, observed_minor: 10_001 }), http(409));
    await assert.rejects(operator.issueProjectCommand(controlled, { command_id: randomUUID(), type: 'resume', ttl_seconds: 300 }), http(409));

    const advance = (action: 'quarantine' | 'wind_down' | 'return_to_paused' | 'resume') =>
      operator.transitionProjectLifecycle(controlled, { transition_id: randomUUID(), action });
    assert.equal((await advance('quarantine')).state, 'quarantined');
    assert.equal((await advance('wind_down')).state, 'winding_down');
    await assert.rejects(advance('resume'), http(409));
    assert.equal((await advance('return_to_paused')).state, 'paused');
    const resumed = await advance('resume');
    assert.equal(resumed.state, 'active');
    assert.ok(resumed.command_id);
    assert.equal((await adapter.pollProjectCommands(controlled)).commands[0]?.type, 'resume');
    await adapter.acknowledgeProjectCommand(controlled, resumed.command_id, { outcome: 'applied' });
    assert.deepEqual(await operator.transitionProjectLifecycle(controlled, breach), pause);
    assert.equal((await operator.getProjectLifecycle(controlled)).state, 'active');
    assert.equal((await pool.query(`
      SELECT 1 FROM empire_core.audit_events WHERE project_id = $1 AND action = 'project.lifecycle.simulate_budget_breach'
        AND actor = 'local-operator'
    `, [controlled])).rowCount, 1);
    assert.deepEqual((await pool.query(`
      SELECT 'journal' AS source, to_jsonb(entry) AS data FROM empire_core.ledger_entries AS entry
      UNION ALL SELECT 'match', to_jsonb(match) FROM empire_core.ledger_reconciliations AS match
      UNION ALL SELECT 'close', to_jsonb(closed) FROM empire_core.ledger_month_closes AS closed
      ORDER BY 1, 2
    `)).rows, ledgerBefore.rows);
    const manual = (action: 'pause' | 'resume') =>
      operator.transitionProjectLifecycle(project.id, { transition_id: randomUUID(), action });
    assert.equal((await manual('pause')).command_id, null);
    const manualResume = await manual('resume');
    assert.equal(manualResume.state, 'active');
    assert.equal(manualResume.command_id, null);
    await pool.query(`
      ALTER TABLE empire_core.audit_events ADD CONSTRAINT synthetic_lifecycle_failure
      CHECK (action <> 'project.lifecycle.pause') NOT VALID
    `);
    try {
      await assert.rejects(operator.transitionProjectLifecycle(controlled, { transition_id: randomUUID(), action: 'pause' }), http(500));
      assert.equal((await operator.getProjectLifecycle(controlled)).state, 'active');
      assert.deepEqual(await adapter.pollProjectCommands(controlled), { commands: [] });
    } finally {
      await pool.query('ALTER TABLE empire_core.audit_events DROP CONSTRAINT synthetic_lifecycle_failure');
    }
  });
  await t.test('archives a stopped project with reviewed obligations and live lifetime journal totals', async (t) => {
    const server = buildApp(new Pool(testConfig), token);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const operator = createCoreClient(token, origin);
    const id = 'synthetic-archive';
    const manifest = (await operator.getProject('synthetic-adapter')).manifest!;
    const registered = await operator.registerProject({ id, name: id, manifest: {
      ...manifest, permitted_controls: ['pause', 'resume'],
    } });
    const adapter = createCoreClient((await operator.rotateProjectCredential(id)).token, origin);
    const http = (status: number) => (error: unknown) => error instanceof CoreApiError && error.status === status;
    const notApplicable = { disposition: 'not_applicable', evidence_ref: 'synthetic-wind-down-assessment' } as const;
    const archive = {
      action: 'archive', transition_id: randomUUID(),
      review: {
        obligations: {
          refunds: notApplicable, support: { disposition: 'retained', evidence_ref: 'synthetic-support-handoff' },
          contracts: notApplicable, subscriptions: notApplicable, dns: notApplicable, credentials: notApplicable,
          backups: { disposition: 'resolved', evidence_ref: 'synthetic-backup-verification' },
        },
        retention_policy_ref: 'synthetic-retention-plan', shutdown_ref: 'synthetic-local-shutdown',
        code_ref: 'synthetic-commit', results_ref: 'synthetic-results', lessons_ref: 'synthetic-discovery-notes',
      },
    } as const;
    await assert.rejects(adapter.transitionProjectLifecycle(id, archive), http(401));
    await assert.rejects(adapter.getProjectArchive(id), http(401));
    await assert.rejects(operator.getProjectArchive(id), http(404));
    await assert.rejects(operator.transitionProjectLifecycle(id, archive), http(409));
    await operator.transitionProjectLifecycle(id, { transition_id: randomUUID(), action: 'pause' });
    const windDown = await operator.transitionProjectLifecycle(id, { transition_id: randomUUID(), action: 'wind_down' });
    assert.ok(windDown.command_id);
    const { credentials: _, ...incomplete } = archive.review.obligations;
    for (const review of [
      { ...archive.review, obligations: incomplete },
      { ...archive.review, retention_policy_ref: '   ' },
      { ...archive.review, unexpected: 'delete' },
    ]) {
      const { statusCode } = await app.inject({
        method: 'POST', url: `/v1/projects/${id}/lifecycle`, headers, payload: { ...archive, review },
      });
      assert.equal(statusCode, 400);
    }

    const entryId = randomUUID();
    const sale = await operator.recordLedgerEntry({
      entry_id: entryId, project_id: id, category: 'revenue', amount_minor: '9007199254740993',
      currency: 'SEK', recognized_on: '2024-01-01', settled_on: null, fx: null,
      source_system: id, source_reference: 'sale',
    });
    await operator.recordLedgerEntry({
      entry_id: randomUUID(), project_id: id, category: 'transfer', amount_minor: '500000',
      currency: 'SEK', recognized_on: '2024-01-01', settled_on: null, fx: null,
      source_system: id, source_reference: 'transfer',
    });
    await operator.recordLedgerEntry({
      entry_id: randomUUID(), project_id: id, category: 'revenue', amount_minor: '750000',
      currency: 'SEK', recognized_on: '2024-01-01', settled_on: null, fx: null, simulated: true,
      source_system: id, source_reference: 'simulation',
    });
    await pool.query(`
      ALTER TABLE empire_core.audit_events ADD CONSTRAINT synthetic_archive_failure
      CHECK (action <> 'project.lifecycle.archive') NOT VALID
    `);
    try {
      await assert.rejects(operator.transitionProjectLifecycle(id, archive), http(500));
      assert.equal((await operator.getProjectLifecycle(id)).state, 'winding_down');
      assert.equal((await adapter.pollProjectCommands(id)).commands[0]?.command_id, windDown.command_id);
      await assert.rejects(operator.getProjectArchive(id), http(404));
    } finally {
      await pool.query('ALTER TABLE empire_core.audit_events DROP CONSTRAINT synthetic_archive_failure');
    }
    const [receipt, replay] = await Promise.all([
      operator.transitionProjectLifecycle(id, archive), operator.transitionProjectLifecycle(id, archive),
    ]);
    assert.deepEqual(replay, receipt);
    assert.equal(receipt.state, 'archived');
    assert.equal(receipt.command_id, null);
    assert.deepEqual(await adapter.pollProjectCommands(id), { commands: [] });
    await assert.rejects(adapter.acknowledgeProjectCommand(id, windDown.command_id, { outcome: 'applied' }), http(409));
    await assert.rejects(operator.issueProjectCommand(id, { command_id: randomUUID(), type: 'pause', ttl_seconds: 300 }), http(409));
    await assert.rejects(operator.transitionProjectLifecycle(id, { action: 'resume', transition_id: randomUUID() }), http(409));
    await assert.rejects(operator.transitionProjectLifecycle(id, { ...archive, review: {
      ...archive.review, code_ref: 'different-commit',
    } }), http(409));
    assert.deepEqual(await operator.getProject(id), registered);
    assert.ok((await operator.listProjects()).projects.some((project) => project.id === id));
    assert.deepEqual(await operator.getLedgerEntry(entryId), sale);
    const saved = await operator.getProjectArchive(id);
    assert.deepEqual(saved, {
      project_id: id, transition_id: receipt.transition_id, archived_at: receipt.recorded_at, review: archive.review,
      lifetime_ledger: { entry_count: '2', profit_before_subscription_sek_minor: '9007199254740993' },
    });
    await operator.reverseLedgerEntry(entryId, {
      entry_id: randomUUID(), recognized_on: '2024-01-02', settled_on: null,
      source_system: id, source_reference: 'sale-correction',
    });
    assert.deepEqual(await operator.getProjectArchive(id), {
      ...saved, lifetime_ledger: { entry_count: '3', profit_before_subscription_sek_minor: '0' },
    });
    assert.equal((await pool.query(`
      SELECT 1 FROM empire_core.audit_events WHERE project_id = $1 AND action = 'project.lifecycle.archive'
    `, [id])).rowCount, 1);
  });

  await t.test('holds new dispatch and reports Sentinel acknowledgement and contact per project', async (t) => {
    const server = buildApp(new Pool(testConfig), token);
    t.after(() => server.close());
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    const operator = createCoreClient(token, origin);
    const manifest = (await operator.getProject('synthetic-adapter')).manifest!;
    const ids = ['sentinel-applied', 'sentinel-rejected', 'sentinel-expired', 'sentinel-offline'];
    const adapters = await Promise.all(ids.map(async (id) => {
      await operator.registerProject({ id, name: id, manifest: { ...manifest,
        health_interval_seconds: 300, permitted_controls: ['pause', 'resume'] } });
      return createCoreClient((await operator.rotateProjectCredential(id)).token, origin);
    }));
    const [applied, rejected, expired, offline] = ids;
    const healthy: Heartbeat = {
      project_id: applied, heartbeat_id: randomUUID(), schema_version: 1,
      occurred_at: new Date().toISOString(), health: 'healthy', stale_data: false,
      last_successful_job_at: null, next_scheduled_job_at: null,
      resource_usage: { cpu_millicores: 1, memory_bytes: 1 },
    };
    await adapters[0].sendHeartbeat(healthy);
    await adapters[1].sendHeartbeat({ ...healthy, project_id: rejected, heartbeat_id: randomUUID() });
    await adapters[2].sendHeartbeat({ ...healthy, project_id: expired, heartbeat_id: randomUUID(),
      occurred_at: new Date(Date.now() - 3_600_000).toISOString() });
    await operator.transitionProjectLifecycle(rejected, { transition_id: randomUUID(), action: 'quarantine' });
    const obsolete = await operator.issueProjectCommand(applied, { command_id: randomUUID(), type: 'resume', ttl_seconds: 300 });
    const input = { incident_id: randomUUID(), reason: 'operator_drill' } as const;
    const next = { incident_id: randomUUID(), reason: 'resource_limit' } as const;
    const pendingTask = 'synthetic-sentinel-task';
    await enqueueMockTask(pool, { id: pendingTask, taskType: 'implementation.complex', manualAgent: true,
      fixture: 'success', dependencies: [] });
    const http = (status: number) => (error: unknown) => error instanceof CoreApiError && error.status === status;
    await assert.rejects(adapters[0].getSentinelStatus(), http(401));
    await assert.rejects(adapters[0].activateSentinel(input), http(401));
    await assert.rejects(adapters[0].clearSentinelIncident(input.incident_id), http(401));
    await pool.query(`
      ALTER TABLE empire_core.audit_events ADD CONSTRAINT synthetic_sentinel_failure
      CHECK (action <> 'project.lifecycle.emergency_pause') NOT VALID
    `);
    try {
      await assert.rejects(operator.activateSentinel(input), http(500));
      assert.deepEqual(await operator.getSentinelStatus(), { active_incident_id: null, dispatch_held: false });
      await assert.rejects(operator.getSentinelIncident(input.incident_id), http(404));
      assert.equal((await operator.getProjectLifecycle(applied)).state, 'active');
      assert.equal((await adapters[0].pollProjectCommands(applied)).commands[0]?.command_id, obsolete.command_id);
    } finally {
      await pool.query('ALTER TABLE empire_core.audit_events DROP CONSTRAINT synthetic_sentinel_failure');
    }

    const receipts = await Promise.all([operator.activateSentinel(input), operator.activateSentinel(input)]);
    assert.deepEqual(receipts[0], receipts[1]);
    assert.equal(receipts[0].opened_by, 'local-operator');
    assert.deepEqual(await operator.getSentinelStatus(), { active_incident_id: input.incident_id, dispatch_held: true });
    await assert.rejects(operator.activateSentinel({ ...input, reason: 'security_incident' }), http(409));
    await assert.rejects(operator.activateSentinel(next), http(409));
    await assert.rejects(operator.registerProject({ id: 'sentinel-registration', name: 'Sentinel registration' }), http(409));
    await assert.rejects(operator.issueProjectCommand(applied, { command_id: randomUUID(), type: 'resume', ttl_seconds: 300 }), http(409));
    const restart = { transition_id: randomUUID(), action: 'resume' } as const;
    await assert.rejects(operator.transitionProjectLifecycle(applied, restart), http(409));
    assert.equal((await operator.getProjectLifecycle(applied)).latest_transition?.action, 'emergency_pause');
    assert.equal((await operator.getProjectLifecycle(rejected)).state, 'quarantined');
    await assert.rejects(adapters[0].acknowledgeProjectCommand(applied, obsolete.command_id, { outcome: 'applied' }), http(409));
    const commands = await Promise.all(adapters.map((adapter, index) => adapter.pollProjectCommands(ids[index])));
    const commandIds = commands.map(({ commands }) => {
      assert.deepEqual(commands.map(({ type }) => type), ['pause']);
      return commands[0].command_id;
    });
    await adapters[0].acknowledgeProjectCommand(applied, commandIds[0], { outcome: 'applied' });
    await adapters[1].acknowledgeProjectCommand(rejected, commandIds[1], { outcome: 'rejected' });
    await pool.query(`
      UPDATE empire_core.project_commands
      SET created_at = created_at - interval '1 day', expires_at = expires_at - interval '1 day' WHERE id = $1
    `, [commandIds[2]]);
    await assert.rejects(adapters[2].acknowledgeProjectCommand(expired, commandIds[2], { outcome: 'applied' }), http(410));
    const detail = await operator.getSentinelIncident(input.incident_id);
    const report = new Map(detail.projects.map((target) => [target.project_id, target]));
    assert.equal(report.get('synthetic-archive')?.acknowledgement, 'archived');
    assert.equal((await operator.getProjectLifecycle('synthetic-archive')).latest_transition?.action, 'archive');
    for (const [id, acknowledgement, contact] of [
      [applied, 'applied', 'recent_heartbeat'], [rejected, 'rejected', 'recent_heartbeat'],
      [expired, 'expired', 'offline'], [offline, 'pending', 'offline'],
      ['synthetic-boundary', 'unsupported', 'offline'],
    ]) {
      const target = report.get(id);
      assert.equal(target?.acknowledgement, acknowledgement, id);
      assert.equal(target?.contact, contact, id);
    }
    assert.equal(report.get(offline)?.last_heartbeat_received_at, null);
    assert.ok(report.get(expired)?.last_heartbeat_received_at);
    assert.equal((await inspectMockTask(pool, pendingTask))?.paused, true);
    assert.equal(await runNextMockTask(pool), undefined);
    assert.equal((await inspectMockTask(pool, pendingTask))?.attempts, 0);

    // An independent usage pause must survive clearing the emergency.
    await pool.query('UPDATE empire_core.scheduler_control SET paused = true WHERE singleton');
    const cleared = await operator.clearSentinelIncident(input.incident_id);
    assert.ok(cleared.cleared_at);
    assert.equal(cleared.cleared_by, 'local-operator');
    assert.deepEqual(await operator.getSentinelStatus(), { active_incident_id: null, dispatch_held: false });
    assert.equal(await runNextMockTask(pool), undefined);
    await operator.activateSentinel(next);
    assert.deepEqual(await operator.clearSentinelIncident(input.incident_id), cleared);
    assert.deepEqual(await operator.activateSentinel(input), cleared);
    assert.equal((await operator.getSentinelStatus()).active_incident_id, next.incident_id);
    await operator.clearSentinelIncident(next.incident_id);
    assert.equal((await operator.getProjectLifecycle(applied)).state, 'paused');
    assert.equal((await operator.transitionProjectLifecycle(applied, restart)).state, 'active');
    assert.equal((await operator.getSentinelIncident(next.incident_id)).projects.find((item) => item.project_id === applied)
      ?.acknowledgement, 'superseded');
    await resumeMockScheduler(pool);
    await runNextMockTask(pool);
    assert.equal((await inspectMockTask(pool, pendingTask))?.status, 'complete');
  });

});
