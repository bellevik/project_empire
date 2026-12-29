import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { migrate } from './migrate.ts';
import { buildMobileApp, renewalMessage } from './mobile.ts';

const point = (key: KeyObject) => {
  const { x, y } = key.export({ format: 'jwk' });
  return Buffer.concat([Buffer.of(4), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
};
const signed = (key: KeyObject, challenge: string) =>
  sign('sha256', renewalMessage(challenge), { key, dsaEncoding: 'der' }).toString('base64url');

test('the enrolled phone renews its session with a signed challenge, across a Core restart (P05-05)', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  let pool = new Pool(testConfig);
  const token = randomBytes(32).toString('hex');
  let now = Date.now();
  const start = () => {
    const core = buildApp(pool, token);
    return { core, mobile: buildMobileApp(core, pool, { now: () => now }) };
  };
  let apps = start();
  let created = false;
  t.after(async () => {
    try {
      await apps.mobile.close();
      await apps.core.close();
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
  const device = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const intruder = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pair = async (deviceKey?: string) => {
    const code = (await apps.core.inject({ method: 'POST', url: '/v1/mobile/pairing', headers: operator })).json().token;
    return apps.mobile.inject({ method: 'POST', url: '/v1/mobile/session',
      payload: deviceKey === undefined ? { code } : { code, device_key: deviceKey } });
  };
  const challenge = () => apps.mobile.inject({ method: 'POST', url: '/v1/mobile/session/challenge', payload: {} });
  const renew = (payload: object) => apps.mobile.inject({ method: 'POST', url: '/v1/mobile/session/renew', payload });
  const dashboard = (bearer: string) =>
    apps.mobile.inject({ url: '/v1/mobile/dashboard', headers: { authorization: `Bearer ${bearer}` } });
  const enrolled = async () =>
    (await pool.query('SELECT count(*)::int AS n FROM empire_core.mobile_enrollment')).rows[0].n as number;

  // Without a pairing there is nothing to renew.
  assert.equal((await challenge()).statusCode, 401);

  // A read-only pairing (no device key) cannot renew.
  assert.equal((await pair()).statusCode, 201);
  assert.equal(await enrolled(), 0);
  assert.equal((await challenge()).statusCode, 401);

  // Pairing with a key enrolls it.
  const first = await pair(point(device.publicKey));
  assert.equal(first.statusCode, 201);
  assert.equal(await enrolled(), 1);

  // A signature from another key, a reused challenge and an expired challenge are refused.
  let issued = (await challenge()).json().challenge as string;
  assert.equal((await renew({ challenge: issued, signature: signed(intruder.privateKey, issued) })).statusCode, 401);
  assert.equal((await renew({ challenge: issued, signature: signed(device.privateKey, issued) })).statusCode, 401,
    'a challenge admits one attempt');
  issued = (await challenge()).json().challenge;
  const other = randomBytes(32).toString('base64url');
  assert.equal((await renew({ challenge: other, signature: signed(device.privateKey, other) })).statusCode, 401);
  issued = (await challenge()).json().challenge;
  now += 61_000;
  assert.equal((await renew({ challenge: issued, signature: signed(device.privateKey, issued) })).statusCode, 401);
  assert.equal((await renew({ challenge: 'short', signature: 'A'.repeat(20) })).statusCode, 400);

  // The session expires after 15 minutes; a renewal replaces it with an approval-capable session.
  now += 15 * 60_000;
  assert.equal((await dashboard(first.json().token)).statusCode, 401);
  issued = (await challenge()).json().challenge;
  const renewed = await renew({ challenge: issued, signature: signed(device.privateKey, issued) });
  assert.equal(renewed.statusCode, 201);
  assert.equal(renewed.json().approvals, true);
  assert.equal((await dashboard(renewed.json().token)).statusCode, 200);

  // A Core restart forgets sessions in memory, but the enrolled key still renews.
  await apps.mobile.close();
  await apps.core.close();
  pool = new Pool(testConfig);
  apps = start();
  assert.equal((await dashboard(renewed.json().token)).statusCode, 401);
  issued = (await challenge()).json().challenge;
  const afterRestart = await renew({ challenge: issued, signature: signed(device.privateKey, issued) });
  assert.equal(afterRestart.statusCode, 201);
  const bearer = afterRestart.json().token as string;
  assert.equal((await dashboard(bearer)).statusCode, 200);

  // Revoking from the phone ends renewal.
  assert.equal((await apps.mobile.inject({ method: 'DELETE', url: '/v1/mobile/session',
    headers: { authorization: `Bearer ${bearer}` } })).statusCode, 204);
  assert.equal(await enrolled(), 0);
  assert.equal((await challenge()).statusCode, 401);

  // Revoking from the Mac ends renewal, even with a challenge outstanding.
  assert.equal((await pair(point(device.publicKey))).statusCode, 201);
  issued = (await challenge()).json().challenge;
  assert.equal((await apps.core.inject({ method: 'DELETE', url: '/v1/mobile/pairing', headers: operator })).statusCode, 204);
  assert.equal(await enrolled(), 0);
  assert.equal((await renew({ challenge: issued, signature: signed(device.privateKey, issued) })).statusCode, 401);

  // Re-pairing with a new key replaces the old one.
  assert.equal((await pair(point(device.publicKey))).statusCode, 201);
  assert.equal((await pair(point(intruder.publicKey))).statusCode, 201);
  issued = (await challenge()).json().challenge;
  assert.equal((await renew({ challenge: issued, signature: signed(device.privateKey, issued) })).statusCode, 401);
  issued = (await challenge()).json().challenge;
  assert.equal((await renew({ challenge: issued, signature: signed(intruder.privateKey, issued) })).statusCode, 201);
});
