import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { migrate } from './migrate.ts';
import { registerDevice } from './push.ts';
import type { ApnsResponse, PushMessage, PushSender } from './push.ts';
import { digestSlot, inQuietHours, localClock, runNotifier } from './push-policy.ts';
import { createCoreClient } from '../project-sdk/client.ts';

const stockholm = 'Europe/Stockholm';
const deviceToken = 'ab'.repeat(32);

test('reads local time across daylight saving and finds quiet hours that cross midnight', () => {
  // 2026-03-29 is the spring change in Sweden: 01:30 UTC is 03:30 local, a Sunday.
  assert.deepEqual(localClock(Date.parse('2026-03-29T01:30:00Z'), stockholm), { date: '2026-03-29', weekday: 7, minutes: 210 });
  assert.deepEqual(localClock(Date.parse('2026-12-16T22:59:00Z'), stockholm), { date: '2026-12-16', weekday: 3, minutes: 1439 });
  const night = { quiet_start: '22:00', quiet_end: '07:00' };
  assert.equal(inQuietHours(night, 22 * 60), true);
  assert.equal(inQuietHours(night, 3 * 60), true);
  assert.equal(inQuietHours(night, 7 * 60), false);
  assert.equal(inQuietHours(night, 12 * 60), false);
  assert.equal(inQuietHours({ quiet_start: '13:00', quiet_end: '14:00' }, 13 * 60 + 30), true);
  assert.equal(inQuietHours({ quiet_start: '08:00', quiet_end: '08:00' }, 8 * 60), false);
});

test('names each weekly digest slot by its local date', () => {
  const sunday = { digest_weekday: 7, digest_time: '18:00' };
  // Wednesday 16 December: the last slot was Sunday 13 December.
  assert.deepEqual(digestSlot(sunday, { date: '2026-12-16', weekday: 3, minutes: 600 }),
    { slot: '2026-12-13', minutesSince: 3 * 1440 + 600 - 1080 });
  // Sunday before 18:00 still belongs to the previous week; at 18:00 the new slot begins.
  assert.equal(digestSlot(sunday, { date: '2026-12-20', weekday: 7, minutes: 1079 }).slot, '2026-12-13');
  assert.deepEqual(digestSlot(sunday, { date: '2026-12-20', weekday: 7, minutes: 1080 }), { slot: '2026-12-20', minutesSince: 0 });
  // Across a month and year boundary.
  assert.equal(digestSlot({ digest_weekday: 1, digest_time: '09:00' }, { date: '2027-01-01', weekday: 5, minutes: 0 }).slot,
    '2026-12-28');
});

function recorder() {
  const messages: PushMessage[] = [];
  const responses: (ApnsResponse | Error)[] = [];
  const sender: PushSender = {
    async send() { throw new Error('The policy sends messages only'); },
    async sendMessage(token, message) {
      assert.equal(token, deviceToken);
      messages.push(message);
      const next = responses.shift() ?? { status: 200 };
      if (next instanceof Error) throw next;
      return next;
    },
    close() {},
  };
  return { messages, responses, sender };
}

test('the push policy on PostgreSQL', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  let created = false;
  t.after(async () => {
    try {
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
  const origin = await core.listen({ host: '127.0.0.1', port: 0 });
  const sdk = createCoreClient(token, origin);
  const operator = { authorization: `Bearer ${token}` };
  const project = { id: 'synthetic-policy', name: 'Synthetic policy' };
  await sdk.registerProject(project);
  const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, origin);
  const action = async (risk: 'low' | 'medium' | 'high' | 'critical') => {
    const event = {
      project_id: project.id, event_id: randomUUID(), schema_version: 1 as const, type: 'job.completed' as const,
      occurred_at: new Date().toISOString(), correlation_id: randomUUID(),
      payload: { job_id: randomUUID(), result: 'failed' as const, duration_ms: 10 },
    };
    await scoped.sendEvent(event);
    return (await sdk.createAction({
      project_id: project.id, source_event_id: event.event_id, title: 'Synthetic policy action', reason: 'Synthetic',
      evidence_references: ['synthetic:policy'], estimated_minutes: 1, risk, amount: null, external_url: null,
      deadline_at: new Date(Date.now() + 3_600_000).toISOString(), instructions: 'Synthetic', approval: null,
    })).action_id;
  };
  const policy = (payload: object) =>
    core.inject({ method: 'PATCH', url: '/v1/push/policy', headers: operator, payload });
  const notices = async () => Object.fromEntries((await pool.query(
    'SELECT source_key, priority, state FROM empire_core.push_notices')).rows
    .map(({ source_key, priority, state }) => [source_key, `${priority}:${state}`]));
  // Wednesday 16 December 2026 at 12:00 and at 23:00 in Stockholm.
  const noon = Date.parse('2026-12-16T11:00:00Z');
  const night = Date.parse('2026-12-16T22:00:00Z');
  const { messages, responses, sender } = recorder();

  // Defaults and operator-only access.
  assert.equal((await core.inject({ method: 'GET', url: '/v1/push/policy' })).statusCode, 401);
  assert.deepEqual({ ...(await core.inject({ method: 'GET', url: '/v1/push/policy', headers: operator })).json() as object,
    updated_at: undefined }, {
    enabled: true, time_zone: stockholm, quiet_start: '22:00', quiet_end: '07:00', critical_bypass: false,
    critical_bypass_consented_at: null, digest_weekday: 7, digest_time: '18:00', updated_at: undefined,
  });
  assert.equal((await policy({ time_zone: 'Mars/Olympus' })).json().error, 'invalid_time_zone');
  assert.equal((await policy({ quiet_start: '25:00' })).statusCode, 400);
  assert.equal((await policy({})).statusCode, 400);

  // A routine success is never news: the registration job succeeds and nothing is recorded.
  await pool.query(`UPDATE empire_core.jobs SET status = 'succeeded'`);
  const low = await action('low');
  const high = await action('high');
  const critical = await action('critical');
  const security = randomUUID();
  assert.equal((await core.inject({ method: 'POST', url: '/v1/sentinel/incidents', headers: operator,
    payload: { incident_id: security, reason: 'security_incident' } })).statusCode, 201);
  const { rows: [job] } = await pool.query(`
    WITH audit AS (
      INSERT INTO empire_core.audit_events (action, project_id, actor) VALUES ('project.registered', $1, 'test')
      RETURNING id
    )
    INSERT INTO empire_core.jobs (audit_event_id, kind, status, attempts, last_error)
    SELECT id, 'project.registered', 'dead', 3, 'handler_failed' FROM audit RETURNING id
  `, [project.id]);
  await pool.query(`INSERT INTO empire_core.scheduler_tasks (id, input, route, status, reason)
    VALUES ('synthetic-limit', '{}', '{}', 'blocked', 'usage_limit')`);
  const { rows: [limit] } = await pool.query(`INSERT INTO empire_core.scheduler_events (task_id, status, reason)
    VALUES ('synthetic-limit', 'blocked', 'usage_limit') RETURNING sequence`);
  await pool.query('UPDATE empire_core.scheduler_control SET paused = true');

  // Without a registered phone, facts are recorded but nothing is sent.
  assert.deepEqual(await runNotifier(pool, sender, noon),
    { detected: 6, sent: 0, held: 0, resolved: 0, dropped: 0, digest: null });
  assert.equal(messages.length, 0);
  await registerDevice(pool, deviceToken);

  // At night with no consent, everything waits, including the critical items.
  assert.deepEqual(await runNotifier(pool, sender, night),
    { detected: 0, sent: 0, held: 5, resolved: 0, dropped: 0, digest: null });
  assert.equal(messages.length, 0);

  // Consent lets critical items through quiet hours; urgent ones still wait.
  const consented = (await policy({ critical_bypass: true })).json();
  assert.equal(consented.critical_bypass, true);
  assert.ok(consented.critical_bypass_consented_at);
  assert.deepEqual(await runNotifier(pool, sender, night),
    { detected: 0, sent: 2, held: 3, resolved: 0, dropped: 0, digest: null });
  // Equal priorities go out in the order they were detected.
  assert.deepEqual(messages.map(({ body, actionId }) => [body, actionId]), [
    ['A security incident needs your attention.', undefined],
    ['An action is waiting for your decision.', critical],
  ]);
  assert.deepEqual(messages.map(({ collapseId }) => collapseId), ['security', critical]);

  // The usage pause ends before morning, so its notice resolves unsent. The rest go out once.
  await pool.query('UPDATE empire_core.scheduler_control SET paused = false');
  messages.length = 0;
  assert.deepEqual(await runNotifier(pool, sender, noon),
    { detected: 0, sent: 2, held: 0, resolved: 1, dropped: 0, digest: null });
  assert.deepEqual(messages.map(({ body, actionId }) => [body, actionId ?? null]), [
    ['Something failed and needs a look.', null],
    ['An action is waiting for your decision.', high],
  ]);
  messages.length = 0;
  assert.deepEqual(await runNotifier(pool, sender, noon),
    { detected: 0, sent: 0, held: 0, resolved: 0, dropped: 0, digest: null });
  assert.deepEqual(await notices(), {
    [`action:${critical}`]: 'critical:sent',
    [`action:${high}`]: 'urgent:sent',
    [`action:${low}`]: 'low:waiting',
    [`incident:${security}`]: 'critical:sent',
    [`job:${job.id}`]: 'urgent:sent',
    [`usage-limit:${limit.sequence}`]: 'urgent:resolved',
  });

  // Failed sends retry up to three times; a rejected token stops the pass and removes the registration.
  const drill = randomUUID();
  await core.inject({ method: 'POST', url: `/v1/sentinel/incidents/${security}/clear`, headers: operator });
  await core.inject({ method: 'POST', url: '/v1/sentinel/incidents', headers: operator,
    payload: { incident_id: drill, reason: 'operator_drill' } });
  responses.push(new Error('offline'), new Error('offline'));
  assert.equal((await runNotifier(pool, sender, noon)).held, 1);
  assert.equal((await runNotifier(pool, sender, noon)).held, 1);
  responses.push({ status: 200 });
  assert.equal((await runNotifier(pool, sender, noon)).sent, 1);
  assert.equal(messages.at(-1)!.body, 'Sentinel paused your projects.');
  const second = await action('high');
  responses.push({ status: 410, reason: 'Unregistered' });
  assert.equal((await runNotifier(pool, sender, noon)).dropped, 1);
  assert.equal((await pool.query('SELECT 1 FROM empire_core.push_registration')).rowCount, 0);
  assert.equal((await pool.query(`SELECT state FROM empire_core.push_notices WHERE source_key = $1`,
    [`action:${second}`])).rows[0].state, 'dropped');
  await registerDevice(pool, deviceToken);

  // The weekly digest: Sunday 20 December at 18:30 local, once, at low APNs priority.
  const digestTime = Date.parse('2026-12-20T17:30:00Z');
  const another = await action('medium');
  messages.length = 0;
  assert.deepEqual(await runNotifier(pool, sender, digestTime),
    { detected: 1, sent: 0, held: 0, resolved: 0, dropped: 0, digest: 2 });
  assert.deepEqual(messages.map(({ body, priority, actionId }) => [body, priority, actionId]),
    [['Weekly digest: 2 items are waiting.', 5, undefined]]);
  assert.equal((await runNotifier(pool, sender, digestTime + 600_000)).digest, null);
  assert.deepEqual((await pool.query(`SELECT source_key, state FROM empire_core.push_notices
    WHERE source_key IN ($1, $2) ORDER BY source_key`, [`action:${low}`, `action:${another}`])).rows.map(({ state }) => state),
  ['digested', 'digested']);

  // A digest slot missed by more than a day is skipped, not sent late. Turning the policy off stops sending.
  assert.equal((await runNotifier(pool, sender, Date.parse('2026-12-29T12:00:00Z'))).digest, null);
  await policy({ enabled: false });
  await action('high');
  messages.length = 0;
  assert.deepEqual(await runNotifier(pool, sender, noon),
    { detected: 1, sent: 0, held: 0, resolved: 0, dropped: 0, digest: null });
  assert.equal(messages.length, 0);

  // Withdrawing consent clears its timestamp.
  assert.equal((await policy({ critical_bypass: false })).json().critical_bypass_consented_at, null);

  // Deliveries name the notice or digest and never the device token.
  const { rows } = await pool.query(`SELECT reason, outcome FROM empire_core.push_deliveries ORDER BY requested_at`);
  assert.deepEqual(rows.map(({ reason, outcome }) => `${reason}:${outcome}`), [
    'policy:accepted', 'policy:accepted', 'policy:accepted', 'policy:accepted',
    'policy:failed', 'policy:failed', 'policy:accepted', 'policy:rejected', 'digest:accepted',
  ]);
  const stored = JSON.stringify((await pool.query('SELECT * FROM empire_core.push_deliveries')).rows);
  assert.equal(stored.includes(deviceToken), false);
});
