import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client, Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig } from './config.ts';
import { migrate } from './migrate.ts';

test('Core on a fresh PostgreSQL database', async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const token = randomBytes(32).toString('hex');
  const app = buildApp(new Pool(testConfig), token);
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
    assert.deepEqual(results.flat(), ['0001-projects.sql']);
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
      const second = new URL('0002-synthetic.sql', directory);
      const create = 'CREATE TABLE empire_core.synthetic_test (id integer);';
      await writeFile(second, `${create}\nSELECT 1 / 0;`);
      await assert.rejects(migrate(testConfig, directory), { code: '22012' });
      assert.deepEqual(await migrate(testConfig), []);
      await writeFile(second, create);
      assert.deepEqual(await migrate(testConfig, directory), ['0002-synthetic.sql']);
      await writeFile(second, `${create}\n-- Edited after application`);
      await assert.rejects(migrate(testConfig, directory), /Migration history differs/);
    } finally {
      await rm(directory, { recursive: true });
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
  });
});
