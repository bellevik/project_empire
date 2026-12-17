import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp } from './mobile.ts';
import { apnsSender, http2Transport, loadApnsKey, providerToken } from './push.ts';
import type { ApnsKey, ApnsResponse, ApnsTransport } from './push.ts';
import { createCoreClient } from '../project-sdk/client.ts';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const credentials: ApnsKey = { keyId: 'KEY1234567', teamId: '82GL999WDL', topic: 'com.example.empire', key: privateKey };
const deviceToken = 'ab'.repeat(32);
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

function recorder(responses: ApnsResponse[] = []) {
  const calls: { path: string; headers: Record<string, string>; body: string }[] = [];
  const transport: ApnsTransport = {
    async post(path, headers, body) {
      calls.push({ path, headers, body });
      return responses.shift() ?? { status: 200, apnsId: randomUUID() };
    },
    close() {},
  };
  return { calls, transport };
}

test('signs an ES256 provider token that the key’s public half verifies', () => {
  const token = providerToken(credentials, Date.parse('2026-12-16T08:00:00Z'));
  const [header, claims, signature] = token.split('.');
  assert.deepEqual(decode(header), { alg: 'ES256', kid: 'KEY1234567' });
  assert.deepEqual(decode(claims), { iss: '82GL999WDL', iat: 1797408000 });
  assert.equal(Buffer.from(signature, 'base64url').length, 64);
  assert.equal(verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url')), true);
});

test('sends generic text naming only the action and reuses the provider token for 40 minutes', async () => {
  let now = Date.parse('2026-12-16T08:00:00Z');
  const { calls, transport } = recorder([{ status: 200 }, { status: 200 }, { status: 403, reason: 'ExpiredProviderToken' },
    { status: 200 }, { status: 200 }]);
  const sender = apnsSender(credentials, transport, () => now);
  const actionId = randomUUID();
  const expires = new Date('2026-12-17T08:00:00Z');
  await sender.send(deviceToken, actionId, expires);
  const [first] = calls;
  assert.equal(first.path, `/3/device/${deviceToken}`);
  assert.deepEqual({ ...first.headers, authorization: undefined }, {
    authorization: undefined, 'apns-topic': 'com.example.empire', 'apns-push-type': 'alert', 'apns-priority': '10',
    'apns-expiration': String(expires.valueOf() / 1000), 'apns-collapse-id': actionId, 'content-type': 'application/json',
  });
  assert.deepEqual(JSON.parse(first.body), {
    aps: { alert: { title: 'Empire', body: 'An action is waiting for your decision.' }, sound: 'default' },
    action_id: actionId,
  });
  now += 39 * 60_000;
  await sender.send(deviceToken, actionId, expires);
  assert.equal(calls[1].headers.authorization, first.headers.authorization);
  assert.match(first.headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  // Apple asks for a new token after this answer, even inside the reuse window.
  await sender.send(deviceToken, actionId, expires);
  await sender.send(deviceToken, actionId, expires);
  assert.notEqual(calls[3].headers.authorization, first.headers.authorization);
  now += 41 * 60_000;
  await sender.send(deviceToken, actionId, expires);
  assert.notEqual(calls[4].headers.authorization, calls[3].headers.authorization);
  await assert.rejects(sender.send('not-a-token', actionId, expires), /Invalid device token/);
  assert.equal(calls.length, 5);
});

test('a message without an action carries no action ID and may ask for low priority', async () => {
  const { calls, transport } = recorder();
  const sender = apnsSender(credentials, transport);
  await sender.sendMessage(deviceToken, { body: 'Weekly digest: 2 items are waiting.', collapseId: 'digest',
    expiresAt: new Date('2026-12-20T18:00:00Z'), priority: 5 });
  assert.deepEqual(JSON.parse(calls[0].body),
    { aps: { alert: { title: 'Empire', body: 'Weekly digest: 2 items are waiting.' }, sound: 'default' } });
  assert.equal(calls[0].headers['apns-priority'], '5');
  assert.equal(calls[0].headers['apns-collapse-id'], 'digest');
  await assert.rejects(sender.sendMessage(deviceToken, { body: 'x', collapseId: 'bad id', expiresAt: new Date() }),
    /Invalid collapse ID/);
});

test('loads only an owner-only P-256 key with complete settings', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'empire-apns-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  chmodSync(directory, 0o700);
  const write = (name: string, value: string) => {
    writeFileSync(join(directory, name), value, { mode: 0o600 });
    chmodSync(join(directory, name), 0o600);
  };
  const settings = { key_id: 'KEY1234567', team_id: '82GL999WDL', topic: 'com.example.empire', environment: 'production' };
  write('AuthKey.p8', privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
  write('apns.json', JSON.stringify(settings));
  const loaded = loadApnsKey(directory);
  assert.deepEqual({ ...loaded, key: undefined }, { keyId: 'KEY1234567', teamId: '82GL999WDL', topic: 'com.example.empire', key: undefined });

  chmodSync(join(directory, 'AuthKey.p8'), 0o644);
  assert.throws(() => loadApnsKey(directory), /mode 0600/);
  chmodSync(join(directory, 'AuthKey.p8'), 0o600);
  chmodSync(directory, 0o755);
  assert.throws(() => loadApnsKey(directory), /mode 0700/);
  chmodSync(directory, 0o700);
  write('apns.json', JSON.stringify({ ...settings, environment: 'development' }));
  assert.throws(() => loadApnsKey(directory), /incomplete/);
  write('apns.json', JSON.stringify(settings));
  const other = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey;
  write('AuthKey.p8', other.export({ type: 'pkcs8', format: 'pem' }) as string);
  assert.throws(() => loadApnsKey(directory), /P-256/);
});

test('the HTTP/2 transport reports status, APNs ID and reason, and reuses one connection', async (t) => {
  const server = createServer();
  const sessions = new Set();
  const seen: Record<string, unknown>[] = [];
  server.on('session', (session) => sessions.add(session));
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.on('data', (chunk) => { body += chunk; });
    stream.on('end', () => {
      seen.push({ ...headers, body });
      if (headers['apns-topic'] === 'gone') {
        stream.respond({ ':status': 410, 'apns-id': '11111111-1111-4111-8111-111111111111' });
        stream.end(JSON.stringify({ reason: 'Unregistered', timestamp: 1 }));
      } else {
        stream.respond({ ':status': 200, 'apns-id': '22222222-2222-4222-8222-222222222222' });
        stream.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const transport = http2Transport(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  t.after(() => { transport.close(); server.close(); });
  assert.deepEqual(await transport.post('/3/device/aa', { 'apns-topic': 'ok' }, '{"a":1}'),
    { status: 200, apnsId: '22222222-2222-4222-8222-222222222222', reason: undefined });
  assert.deepEqual(await transport.post('/3/device/bb', { 'apns-topic': 'gone' }, '{}'),
    { status: 410, apnsId: '11111111-1111-4111-8111-111111111111', reason: 'Unregistered' });
  assert.equal(seen[0][':path'], '/3/device/aa');
  assert.equal(seen[0][':method'], 'POST');
  assert.equal(seen[0].body, '{"a":1}');
  assert.equal(sessions.size, 1);
});

test('push registration and test delivery on PostgreSQL', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  const core = buildApp(pool, token);
  const { calls, transport } = recorder();
  const responses: ApnsResponse[] = [];
  const sender = apnsSender(credentials, {
    post: async (...args) => { const result = await transport.post(...args); return responses.shift() ?? result; },
    close() {},
  });
  const withPush = buildMobileApp(core, pool, { push: sender });
  let created = false;
  t.after(async () => {
    try {
      await withPush.close();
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
  const project = { id: 'synthetic-push', name: 'Synthetic push' };
  await sdk.registerProject(project);
  const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, origin);
  const action = async (approval = true) => {
    const event = {
      project_id: project.id, event_id: randomUUID(), schema_version: 1 as const, type: 'job.completed' as const,
      occurred_at: new Date().toISOString(), correlation_id: randomUUID(),
      payload: { job_id: randomUUID(), result: 'failed' as const, duration_ms: 10 },
    };
    await scoped.sendEvent(event);
    return (await sdk.createAction({
      project_id: project.id, source_event_id: event.event_id, title: 'Synthetic push action', reason: 'Synthetic',
      evidence_references: ['synthetic:push'], estimated_minutes: 1, risk: 'low', amount: null, external_url: null,
      deadline_at: new Date(Date.now() + 3_600_000).toISOString(), instructions: 'Synthetic',
      approval: approval ? { scope: 'Synthetic', expires_at: new Date(Date.now() + 1_800_000).toISOString() } : null,
    })).action_id;
  };
  const testPush = (action_id: string, app = core) =>
    app.inject({ method: 'POST', url: '/v1/push/test', headers: operator, payload: { action_id } });
  const pair = async () => {
    const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    const session = await withPush.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code } });
    return { authorization: `Bearer ${session.json().token}` };
  };
  const register = (headers: Record<string, string>, device_token = deviceToken) =>
    withPush.inject({ method: 'PUT', url: '/v1/mobile/push-registration', headers, payload: { device_token } });
  const registered = async () =>
    (await pool.query('SELECT device_token FROM empire_core.push_registration')).rows.map(({ device_token }) => device_token);

  const open = await action();
  assert.equal((await testPush(open)).json().error, 'no_device');
  assert.equal((await testPush(randomUUID())).statusCode, 404);
  assert.equal((await core.inject({ method: 'POST', url: '/v1/push/test', payload: { action_id: open } })).statusCode, 401);

  assert.equal((await register({})).statusCode, 401);
  assert.equal((await register(operator)).statusCode, 401);
  const session = await pair();
  for (const bad of ['AB'.repeat(32), 'ab'.repeat(31), `${'ab'.repeat(32)}a`, 'zz'.repeat(32)]) {
    assert.equal((await register(session, bad)).statusCode, 400);
  }
  assert.equal((await register(session)).statusCode, 204);
  assert.equal((await register(session, 'cd'.repeat(32))).statusCode, 204);
  assert.deepEqual(await registered(), ['cd'.repeat(32)]);

  const sent = await testPush(open);
  assert.equal(sent.statusCode, 201);
  assert.deepEqual({ ...(sent.json() as object), delivery_id: undefined },
    { delivery_id: undefined, outcome: 'accepted', apns_status: 200, apns_reason: null });
  assert.equal(calls.at(-1)!.path, `/3/device/${'cd'.repeat(32)}`);
  assert.equal(JSON.parse(calls.at(-1)!.body).action_id, open);

  const rejected = await action();
  await sdk.recordActionDecision(rejected, { decision_id: randomUUID(), decision: 'reject' });
  assert.equal((await testPush(rejected)).json().error, 'action_closed');

  responses.push({ status: 410, reason: 'Unregistered' });
  assert.deepEqual({ ...((await testPush(open)).json() as object), delivery_id: undefined },
    { delivery_id: undefined, outcome: 'rejected', apns_status: 410, apns_reason: 'Unregistered' });
  assert.deepEqual(await registered(), []);

  assert.equal((await register(session)).statusCode, 204);
  assert.equal((await withPush.inject({ method: 'DELETE', url: '/v1/mobile/session', headers: session })).statusCode, 204);
  assert.deepEqual(await registered(), []);
  assert.equal((await register(await pair())).statusCode, 204);
  assert.equal((await core.inject({ method: 'DELETE', url: '/v1/mobile/pairing', headers: operator })).statusCode, 204);
  assert.deepEqual(await registered(), []);

  const { rows } = await pool.query(`
    SELECT action_id, reason, outcome, apns_status FROM empire_core.push_deliveries ORDER BY requested_at`);
  assert.deepEqual(rows, [
    { action_id: open, reason: 'operator_test', outcome: 'accepted', apns_status: 200 },
    { action_id: open, reason: 'operator_test', outcome: 'rejected', apns_status: 410 },
  ]);
  const stored = JSON.stringify((await pool.query('SELECT * FROM empire_core.push_deliveries')).rows);
  assert.equal(stored.includes('cd'.repeat(32)) || stored.includes('ab'.repeat(32)), false);

  // Without a configured key the operator route says so instead of failing.
  const noPushCore = buildApp(new Pool(testConfig), token);
  const noPushMobile = buildMobileApp(noPushCore, pool);
  const unavailable = await testPush(open, noPushCore);
  await noPushMobile.close();
  await noPushCore.close();
  assert.deepEqual([unavailable.statusCode, unavailable.json()], [503, { error: 'push_unavailable' }]);
});
