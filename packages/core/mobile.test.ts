import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { buildApp } from './app.ts';
import { approvalMessage, buildMobileApp } from './mobile.ts';

test('mobile pairing and read-only sessions enforce both listener boundaries', async (t) => {
  const project = { id: 'fixture', name: 'Synthetic mobile fixture', status: 'active' };
  const pool = new Pool();
  const query = t.mock.method(pool, 'query', async () => ({ rows: [project] }));
  const operatorToken = randomBytes(32).toString('hex');
  const core = buildApp(pool, operatorToken);
  let now = Date.now();
  const mobile = buildMobileApp(core, pool, { now: () => now });
  t.after(async () => { await mobile.close(); await core.close(); });
  const operator = { authorization: `Bearer ${operatorToken}` };
  const dashboard = '/v1/mobile/dashboard';
  const pairing = '/v1/mobile/pairing';
  const session = '/v1/mobile/session';
  const issue = async () => {
    const response = await core.inject({ method: 'POST', url: pairing, headers: operator });
    assert.equal(response.statusCode, 201);
    assert.equal(response.headers['cache-control'], 'no-store');
    return response.json().token as string;
  };
  const pair = (code: string) => mobile.inject({ method: 'POST', url: session, payload: { code } });
  const headers = (response: Awaited<ReturnType<typeof pair>>) => ({ authorization: `Bearer ${response.json().token}` });

  assert.equal((await core.inject({ method: 'POST', url: pairing })).statusCode, 401);
  assert.equal((await mobile.inject({ method: 'POST', url: pairing, headers: operator })).statusCode, 404);
  assert.equal((await mobile.inject({ url: dashboard, headers: operator })).statusCode, 401);
  const expiredCode = await issue();
  now += 5 * 60_000;
  assert.equal((await pair(expiredCode)).statusCode, 401);
  const code = await issue();
  const attempts = await Promise.all([pair(code), pair(code)]);
  assert.deepEqual(attempts.map(({ statusCode }) => statusCode).sort(), [201, 401]);
  const active = headers(attempts.find(({ statusCode }) => statusCode === 201)!);
  assert.equal((await core.inject({ url: '/v1/projects', headers: active })).statusCode, 401);
  assert.equal((await mobile.inject({ method: 'POST', url: '/v1/projects/register', headers: active })).statusCode, 404);
  assert.equal((await mobile.inject({ url: '/v1/projects', headers: active })).statusCode, 404);
  const fetched = await mobile.inject({ url: dashboard, headers: active });
  assert.equal(fetched.statusCode, 200);
  assert.equal(fetched.headers['cache-control'], 'no-store');
  assert.deepEqual(fetched.json(), { core_status: 'reachable', captured_at: new Date(now).toISOString(), projects: [project] });
  // One read for the dashboard; the other call clears the renewal key, since this pairing has no device key (P05-05).
  assert.deepEqual(query.mock.calls.map(({ arguments: [sql] }) => String(sql).trim().split(/\s+/)[0]), ['DELETE', 'SELECT']);
  now += 15 * 60_000;
  assert.equal((await mobile.inject({ url: dashboard, headers: active })).statusCode, 401);

  const first = headers(await pair(await issue()));
  const next = headers(await pair(await issue()));
  assert.equal((await mobile.inject({ method: 'DELETE', url: session, headers: first })).statusCode, 401);
  assert.equal((await mobile.inject({ url: dashboard, headers: next })).statusCode, 200);
  assert.equal((await mobile.inject({ method: 'DELETE', url: session, headers: next })).statusCode, 204);
  assert.equal((await mobile.inject({ url: dashboard, headers: next })).statusCode, 401);
  const revoked = headers(await pair(await issue()));
  const unusedCode = await issue();
  const queryStarted = Promise.withResolvers<void>();
  const releaseQuery = Promise.withResolvers<{ rows: typeof project[] }>();
  query.mock.mockImplementationOnce(async () => {
    queryStarted.resolve();
    return releaseQuery.promise;
  });
  const pendingRead = mobile.inject({ url: dashboard, headers: revoked }).then((response) => response);
  await queryStarted.promise;
  const revocation = await core.inject({ method: 'DELETE', url: pairing, headers: operator });
  releaseQuery.resolve({ rows: [project] });
  assert.equal(revocation.statusCode, 204);
  assert.equal((await pendingRead).statusCode, 401);
  assert.equal((await mobile.inject({ url: dashboard, headers: revoked })).statusCode, 401);
  assert.equal((await pair(unusedCode)).statusCode, 401);
});

test('mobile Life reads Core progression only within a current session', async (t) => {
  const pool = new Pool();
  t.mock.method(pool, 'query', async () => ({ rows: [] }));
  const progression = { as_of: '2026-12-15', lifestyle_id: 'cramped-apartment', rules: [], history: [] };
  let release = Promise.resolve();
  const reads: unknown[] = [];
  const operatorToken = randomBytes(32).toString('hex');
  const core = buildApp(pool, operatorToken);
  let now = Date.now();
  const mobile = buildMobileApp(core, pool, { now: () => now, progression: async (used) => {
    reads.push(used);
    await release;
    return progression;
  } });
  t.after(async () => { await mobile.close(); await core.close(); });
  const operator = { authorization: `Bearer ${operatorToken}` };
  const life = '/v1/mobile/life';
  const pair = async () => {
    const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    const response = await mobile.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code } });
    return { authorization: `Bearer ${response.json().token}` };
  };

  assert.equal((await mobile.inject({ url: life })).statusCode, 401);
  assert.equal((await mobile.inject({ url: life, headers: operator })).statusCode, 401);
  assert.equal((await mobile.inject({ method: 'HEAD', url: life, headers: operator })).statusCode, 404);
  assert.equal(reads.length, 0);
  const session = await pair();
  const read = await mobile.inject({ url: life, headers: session });
  assert.equal(read.statusCode, 200);
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.deepEqual(read.json(), { captured_at: new Date(now).toISOString(), progression });
  assert.deepEqual(reads, [pool]);

  const held = Promise.withResolvers<void>();
  release = held.promise;
  const pending = mobile.inject({ url: life, headers: session });
  while (reads.length < 2) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await core.inject({ method: 'DELETE', url: '/v1/mobile/pairing', headers: operator })).statusCode, 204);
  held.resolve();
  assert.equal((await pending).statusCode, 401);
  release = Promise.resolve();
  const expiring = await pair();
  now += 15 * 60_000;
  assert.equal((await mobile.inject({ url: life, headers: expiring })).statusCode, 401);
  assert.equal(reads.length, 2);
});

test('mobile ledger and Treasury reads stay inside a current session', async (t) => {
  const pool = new Pool();
  t.mock.method(pool, 'query', async () => ({ rows: [] }));
  const views = { ledger: { month: '2026-12', qualifying_profit_sek_minor: '0' }, treasury: { available_for_withdrawal_sek_minor: null } };
  const reads: string[] = [];
  let release = Promise.resolve();
  const reader = (name: keyof typeof views) => async (used: Pool) => {
    assert.equal(used, pool);
    reads.push(name);
    await release;
    return views[name];
  };
  const operatorToken = randomBytes(32).toString('hex');
  const core = buildApp(pool, operatorToken);
  let now = Date.now();
  const mobile = buildMobileApp(core, pool, { now: () => now, ledger: reader('ledger'), treasury: reader('treasury') });
  t.after(async () => { await mobile.close(); await core.close(); });
  const operator = { authorization: `Bearer ${operatorToken}` };
  const pair = async () => {
    const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    const response = await mobile.inject({ method: 'POST', url: '/v1/mobile/session', payload: { code } });
    return { authorization: `Bearer ${response.json().token}` };
  };

  for (const name of ['ledger', 'treasury'] as const) {
    const url = `/v1/mobile/${name}`;
    assert.equal((await mobile.inject({ url })).statusCode, 401);
    assert.equal((await mobile.inject({ url, headers: operator })).statusCode, 401);
    assert.equal((await mobile.inject({ method: 'HEAD', url, headers: operator })).statusCode, 404);
    assert.equal((await mobile.inject({ method: 'POST', url, headers: operator })).statusCode, 404);
  }
  // The operator routes are not on the mobile listener.
  const session = await pair();
  for (const url of ['/v1/ledger/summary', '/v1/treasury/availability', '/v1/treasury/goals', '/v1/treasury/withdrawals']) {
    assert.equal((await mobile.inject({ url, headers: session })).statusCode, 404);
    assert.equal((await core.inject({ url, headers: session })).statusCode, 401);
  }
  assert.deepEqual(reads, []);
  for (const name of ['ledger', 'treasury'] as const) {
    const read = await mobile.inject({ url: `/v1/mobile/${name}`, headers: session });
    assert.equal(read.statusCode, 200);
    assert.equal(read.headers['cache-control'], 'no-store');
    assert.deepEqual(read.json(), { captured_at: new Date(now).toISOString(), [name]: views[name] });
  }
  assert.deepEqual(reads, ['ledger', 'treasury']);

  const held = Promise.withResolvers<void>();
  release = held.promise;
  const pending = mobile.inject({ url: '/v1/mobile/treasury', headers: session });
  while (reads.length < 3) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await core.inject({ method: 'DELETE', url: '/v1/mobile/pairing', headers: operator })).statusCode, 204);
  held.resolve();
  assert.equal((await pending).statusCode, 401);
  release = Promise.resolve();
  const expiring = await pair();
  now += 15 * 60_000;
  assert.equal((await mobile.inject({ url: '/v1/mobile/ledger', headers: expiring })).statusCode, 401);
  assert.equal(reads.length, 3);
});

test('mobile approvals require a fresh device signature bound to the action and decision', async (t) => {
  const actionId = '11111111-1111-4111-8111-111111111111';
  const otherAction = '22222222-2222-4222-8222-222222222222';
  const decisionId = '33333333-3333-4333-8333-333333333333';
  const created = new Date();
  const row = {
    id: actionId, created_at: created, deadline_at: new Date(created.valueOf() + 86_400_000),
    approval_expires_at: new Date(created.valueOf() + 3_600_000), checked_at: created, latest_decision: null,
    document: {
      project_id: 'fixture', source_event_id: '44444444-4444-4444-8444-444444444444', title: 'Synthetic approval',
      reason: 'Synthetic', evidence_references: ['fixture'], estimated_minutes: 5, risk: 'high',
      deadline_at: new Date(created.valueOf() + 86_400_000).toISOString(), instructions: 'Synthetic',
      amount: { amount_minor: '12500', currency: 'SEK' }, external_url: null,
      approval: { scope: 'Synthetic scope', expires_at: new Date(created.valueOf() + 3_600_000).toISOString() },
    },
  };
  const pool = new Pool();
  t.mock.method(pool, 'query', async (sql: string) => ({ rows: sql.includes('empire_core.actions') ? [row] : [] }));
  const connect = t.mock.method(pool, 'connect', async () => { throw new Error('synthetic database stop'); });
  const operatorToken = randomBytes(32).toString('hex');
  const core = buildApp(pool, operatorToken);
  let now = Date.now();
  const mobile = buildMobileApp(core, pool, { now: () => now });
  t.after(async () => { await mobile.close(); await core.close(); });
  const operator = { authorization: `Bearer ${operatorToken}` };
  const device = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const intruder = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const point = (key: KeyObject) => {
    const { x, y } = key.export({ format: 'jwk' });
    return Buffer.concat([Buffer.of(4), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
  };
  const pair = async (deviceKey?: string) => {
    const code = (await core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    const response = await mobile.inject({ method: 'POST', url: '/v1/mobile/session',
      payload: deviceKey === undefined ? { code } : { code, device_key: deviceKey } });
    return response;
  };
  const decide = (headers: Record<string, string>, payload: object, action = actionId) =>
    mobile.inject({ method: 'POST', url: `/v1/mobile/actions/${action}/decisions`, headers, payload });
  const challenge = async (headers: Record<string, string>, action = actionId, decision = decisionId) => {
    const response = await mobile.inject({ method: 'POST', url: `/v1/mobile/actions/${action}/approval-challenge`,
      headers, payload: { decision_id: decision } });
    return response;
  };
  const sign = (key: KeyObject, value: string, action = actionId, decision = decisionId) =>
    sign_(key, approvalMessage(value, action, decision));
  const sign_ = (key: KeyObject, message: Buffer) =>
    cryptoSign('sha256', message, { key, dsaEncoding: 'der' }).toString('base64url');
  const approve = { decision_id: decisionId, decision: 'approve' };

  const readOnly = await pair();
  assert.equal(readOnly.statusCode, 201);
  assert.equal(readOnly.json().approvals, false);
  const readOnlyHeaders = { authorization: `Bearer ${readOnly.json().token}` };
  assert.equal((await challenge(readOnlyHeaders)).statusCode, 403);
  const listed = await mobile.inject({ url: '/v1/mobile/actions', headers: readOnlyHeaders });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().approvals, false);
  assert.deepEqual(listed.json().actions.map(({ action_id, status, amount }: { action_id: string; status: string; amount: unknown }) =>
    ({ action_id, status, amount })), [{ action_id: actionId, status: 'pending', amount: row.document.amount }]);
  assert.equal('source_event_id' in listed.json().actions[0], false);

  assert.equal((await pair('A'.repeat(87))).statusCode, 400);
  const paired = await pair(point(device.publicKey));
  assert.equal(paired.json().approvals, true);
  const headers = { authorization: `Bearer ${paired.json().token}` };
  assert.equal((await challenge(readOnlyHeaders)).statusCode, 401);
  assert.equal((await mobile.inject({ url: '/v1/mobile/actions' })).statusCode, 401);

  // Each failure consumes the outstanding challenge and returns 403 rather than ending the session.
  assert.equal((await decide(headers, approve)).statusCode, 403);
  let issued = (await challenge(headers)).json().challenge;
  assert.equal((await decide(headers, approve)).statusCode, 403);
  assert.equal((await decide(headers, { ...approve, signature: sign(device.privateKey, issued) })).statusCode, 403);
  issued = (await challenge(headers)).json().challenge;
  assert.equal((await decide(headers, { ...approve, signature: sign(intruder.privateKey, issued) })).statusCode, 403);
  issued = (await challenge(headers)).json().challenge;
  assert.equal((await decide(headers, { ...approve, signature: sign(device.privateKey, issued, otherAction) })).statusCode, 403);
  issued = (await challenge(headers)).json().challenge;
  const otherDecision = '55555555-5555-4555-8555-555555555555';
  assert.equal((await decide(headers, { ...approve, decision_id: otherDecision,
    signature: sign(device.privateKey, issued, actionId, otherDecision) })).statusCode, 403);
  issued = (await challenge(headers)).json().challenge;
  assert.equal((await decide(headers, { ...approve, signature: sign_(device.privateKey,
    Buffer.from(`empire-mobile-approval-v1\n${issued}\n${actionId}\n${decisionId}\nreject`)) })).statusCode, 403);
  issued = (await challenge(headers)).json().challenge;
  now += 60_000;
  assert.equal((await decide(headers, { ...approve, signature: sign(device.privateKey, issued) })).statusCode, 403);
  assert.equal((await decide(headers, { decision_id: decisionId, decision: 'reject', signature: 'A'.repeat(20) })).statusCode, 400);
  assert.equal(connect.mock.callCount(), 0);

  // A valid signature reaches the decision workflow, which the synthetic database stop turns into 503.
  issued = (await challenge(headers)).json().challenge;
  const signature = sign(device.privateKey, issued);
  assert.equal((await decide(headers, { ...approve, signature })).statusCode, 503);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal((await decide(headers, { ...approve, signature })).statusCode, 403);
  assert.equal((await decide(headers, { decision_id: decisionId, decision: 'reject' })).statusCode, 503);
  assert.equal(connect.mock.callCount(), 2);

  issued = (await challenge(headers)).json().challenge;
  assert.equal((await core.inject({ method: 'DELETE', url: '/v1/mobile/pairing', headers: operator })).statusCode, 204);
  assert.equal((await decide(headers, { ...approve, signature: sign(device.privateKey, issued) })).statusCode, 401);
  assert.equal((await decide(headers, { decision_id: decisionId, decision: 'reject' })).statusCode, 401);
  assert.equal(connect.mock.callCount(), 2);
});
