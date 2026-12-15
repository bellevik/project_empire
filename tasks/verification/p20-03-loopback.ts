import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { buildApp } from '../../packages/core/app.ts';
import { readCoreToken } from '../../packages/core/config.ts';
import { processNextJob } from '../../packages/core/jobs.ts';
import { migrate } from '../../packages/core/migrate.ts';

const postgres = process.argv[2] ?? '/opt/homebrew/opt/postgresql@17/bin';
const port = 55433;
const scratch = await mkdtemp(join(tmpdir(), 'empire-recovery-loopback-'));
const tokenFile = join(scratch, 'core-token');
const passwordFile = join(scratch, 'postgres-password');
const oldToken = randomBytes(32).toString('hex');
const newToken = randomBytes(32).toString('hex');
const password = randomBytes(32).toString('hex');
const config = { host: '127.0.0.1', port, user: 'empire_drill', database: 'postgres', password };
const project = { id: 'synthetic-recovery', name: 'Synthetic recovery check' };
let started = false;

function pg(command: string, args: string[]) {
  execFileSync(join(postgres, command), args, { stdio: 'pipe', timeout: 30_000 });
}

async function startCore() {
  const app = buildApp(new Pool(config), readCoreToken());
  try {
    const url = await app.listen({ host: config.host, port: 0 });
    return { app, url };
  } catch (error) {
    await app.close();
    throw error;
  }
}

function health(url: string, token?: string) {
  return fetch(url + '/v1/health', { headers: token ? { authorization: 'Bearer ' + token } : {} });
}

try {
  process.env.EMPIRE_CORE_TOKEN_FILE = tokenFile;
  await writeFile(passwordFile, password + '\n', { mode: 0o600 });
  pg('initdb', ['-D', scratch + '/data', '-U', config.user, '--auth=scram-sha-256', '--pwfile=' + passwordFile, '--no-locale']);
  pg('pg_ctl', ['-D', scratch + '/data', '-l', scratch + '/postgres.log', '-o', `-h 127.0.0.1 -p ${port} -k ''`, '-w', 'start']);
  started = true;
  await migrate(config);
  await writeFile(tokenFile, oldToken, { mode: 0o600 });
  const first = await startCore();
  try {
    assert.equal((await health(first.url, oldToken)).status, 200);
    assert.equal((await health(first.url)).status, 401);
    const response = await fetch(first.url + '/v1/projects/register', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + oldToken, 'content-type': 'application/json' },
      body: JSON.stringify(project),
    });
    assert.equal(response.status, 201);
  } finally {
    await first.app.close();
  }

  const rotationStart = performance.now();
  await writeFile(tokenFile, newToken);
  const second = await startCore();
  try {
    assert.equal((await health(second.url, oldToken)).status, 401);
    assert.equal((await health(second.url, newToken)).status, 200);
    const rotationMillis = Math.round(performance.now() - rotationStart);
    const worker = new Pool(config);
    try {
      assert.equal((await processNextJob(worker))?.status, 'succeeded');
      const { rows } = await worker.query(`
        SELECT a.action, a.project_id, j.status, e.type
        FROM empire_core.audit_events a
        JOIN empire_core.jobs j ON j.audit_event_id = a.id
        JOIN empire_core.events e ON e.id = j.id
      `);
      assert.deepEqual(rows, [{
        action: 'project.registered', project_id: project.id, status: 'succeeded', type: 'project.registered',
      }]);
    } finally {
      await worker.end();
    }
    console.log(`Loopback HTTP operator rotation verified in ${rotationMillis} ms. Synthetic audit, job and event survived.`);
  } finally {
    await second.app.close();
  }
} finally {
  if (started) pg('pg_ctl', ['-D', scratch + '/data', '-m', 'fast', '-w', 'stop']);
  await rm(scratch, { recursive: true, force: true });
}
