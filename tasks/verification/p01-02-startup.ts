import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, lstat, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { buildApp } from '../../packages/core/app.ts';
import { processNextJob } from '../../packages/core/jobs.ts';
import { migrate } from '../../packages/core/migrate.ts';

const script = fileURLToPath(import.meta.url);
const repo = fileURLToPath(new URL('../..', import.meta.url));
const root = await realpath(join(repo, '.dev'));
const postgres = '/opt/homebrew/opt/postgresql@17/bin';
const servicePrefix = 'org.projectempire.p01-02';
const host = '127.0.0.1';
const corePort = 4310;
const databasePort = 55433;
const databaseUser = 'empire_drill';
const [mode, stateArgument] = process.argv.slice(2);

if (process.platform !== 'darwin' || !process.getuid?.()) {
  throw new Error('Run the startup drill as the non-root Mac operator.');
}

function command(program: string, args: string[], input?: string) {
  return execFileSync(program, args, { encoding: 'utf8', input, timeout: 45_000 });
}

if (mode === 'stage') {
  const state = await mkdtemp(join(root, 'p01-02-reboot-'));
  const dbSecret = join(state, 'database-password');
  await writeFile(dbSecret, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  await writeFile(join(state, 'operator-token'), randomBytes(32).toString('hex') + '\n', {
    mode: 0o600, flag: 'wx',
  });
  command(join(postgres, 'initdb'), [
    '-D', join(state, 'data'), '-U', databaseUser, '--auth=scram-sha-256', '--pwfile=' + dbSecret, '--no-locale',
  ]);
  const jobs = {
    postgres: [
      join(postgres, 'postgres'), '-D', join(state, 'data'), '-h', host, '-p', String(databasePort), '-k', '',
    ],
    core: [process.execPath, script, 'core', state],
    worker: [process.execPath, script, 'worker', state],
  };
  for (const [role, args] of Object.entries(jobs)) {
    const label = servicePrefix + '.' + role;
    const source = JSON.stringify({
      Label: label,
      ProgramArguments: args,
      WorkingDirectory: repo,
      UserName: userInfo().username,
      EnvironmentVariables: { LC_ALL: 'en_US.UTF-8' },
      RunAtLoad: true,
      KeepAlive: true,
      ThrottleInterval: 5,
      ExitTimeOut: 25,
    });
    const plist = join(state, label + '.plist');
    await writeFile(plist, command('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'], source), {
      mode: 0o600, flag: 'wx',
    });
    command('/usr/bin/plutil', ['-lint', '--', plist]);
  }
  console.log(state);
} else {
  if (!stateArgument) throw new Error('Pass the isolated state directory printed by stage.');
  const state = await realpath(resolve(stateArgument));
  const metadata = await lstat(state);
  if (dirname(state) !== root || !basename(state).startsWith('p01-02-reboot-')
    || metadata.uid !== process.getuid() || (metadata.mode & 0o777) !== 0o700) {
    throw new Error('Use an owner-only state directory created by stage.');
  }
  await run(mode, state);
}

async function retry<T>(check: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const until = performance.now() + 40_000;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await check();
    } catch (error) {
      if (performance.now() >= until) throw error;
      await delay(500, undefined, { signal });
    }
  }
}

function bootId() {
  return command('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid']).trim();
}

async function run(mode: string, state: string) {
  const config = {
    host,
    port: databasePort,
    database: 'postgres',
    user: databaseUser,
    password: (await readFile(join(state, 'database-password'), 'utf8')).trim(),
    connectionTimeoutMillis: 2_000,
    statement_timeout: 5_000,
  };
  const token = (await readFile(join(state, 'operator-token'), 'utf8')).trim();
  const authorization = 'Bearer ' + token;
  const base = `http://${host}:${corePort}`;
  const stop = new AbortController();
  const { signal } = stop;
  for (const name of ['SIGINT', 'SIGTERM'] as const) {
    process.once(name, () => stop.abort());
  }

  async function checkDatabase() {
    const client = new Client(config);
    try {
      await client.connect();
      const { rows } = await client.query<{ data_directory: string }>('SHOW data_directory');
      assert.equal(await realpath(rows[0].data_directory), join(state, 'data'));
    } finally {
      await client.end();
    }
  }

  async function recordReadiness(service: string) {
    await appendFile(join(state, 'service-evidence.jsonl'), JSON.stringify({
      service, boot: bootId(), utc: new Date().toISOString(),
    }) + '\n', { mode: 0o600 });
  }

  function health(auth = true) {
    return fetch(base + '/v1/health', {
      headers: auth ? { authorization } : {},
      signal: AbortSignal.timeout(3_000),
    });
  }

  try {
    await retry(checkDatabase, signal);
    if (mode === 'core') {
      await migrate(config);
      const app = buildApp(new Pool(config), token);
      const stopping = new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }));
      try {
        signal.throwIfAborted();
        await app.listen({ host, port: corePort });
        await recordReadiness('core');
        await stopping;
      } finally {
        await app.close();
      }
      return;
    }

    await retry(async () => assert.equal((await health()).status, 200), signal);
    const pool = new Pool(config);
    try {
      if (mode === 'worker') {
        await recordReadiness('worker');
        while (!signal.aborted) {
          if (!await processNextJob(pool)) await delay(500, undefined, { signal });
        }
        return;
      }

      assert.equal((await health(false)).status, 401);
      const marker = join(state, 'pre-reboot.json');
      const { rows: [databaseIdentity] } = await pool.query<{ id: string }>(
        'SELECT system_identifier::text AS id FROM pg_control_system()',
      );
      assert.match(databaseIdentity.id, /^\d+$/);
      if (mode === 'before') {
        await register('synthetic-pre-reboot');
        await verifyAudit('synthetic-pre-reboot');
        await writeFile(marker, JSON.stringify({
          boot: bootId(), databaseInstance: databaseIdentity.id, utc: new Date().toISOString(),
        }) + '\n', { mode: 0o600, flag: 'wx' });
        console.log('PRE-REBOOT authenticated readiness, sentinel and audited job verified');
      } else if (mode === 'after' || mode === 'rehearsal-after') {
        const before = JSON.parse(await readFile(marker, 'utf8'));
        assert.ok(typeof before.boot === 'string' && before.boot.length > 0);
        if (before.databaseInstance !== undefined) assert.equal(databaseIdentity.id, before.databaseInstance);
        if (mode === 'after') assert.notEqual(bootId(), before.boot, 'Mac boot identity did not change');
        const sentinel = await fetch(base + '/v1/projects/synthetic-pre-reboot', {
          headers: { authorization }, signal: AbortSignal.timeout(3_000),
        });
        assert.equal(sentinel.status, 200);
        assert.equal((await sentinel.json() as { id: string }).id, 'synthetic-pre-reboot');
        await verifyAudit('synthetic-pre-reboot');
        await register('synthetic-post-reboot');
        await verifyAudit('synthetic-post-reboot');
        console.log('RECOVERED authenticated readiness, prior sentinel and new audited job verified');
      } else {
        throw new Error('Expected core, worker, before, after or rehearsal-after.');
      }

      async function register(id: string) {
        const response = await fetch(base + '/v1/projects/register', {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify({ id, name: 'Synthetic startup recovery' }),
          signal: AbortSignal.timeout(3_000),
        });
        assert.ok(response.status === 201 || response.status === 409, 'Synthetic registration failed');
      }

      async function verifyAudit(id: string) {
        await retry(async () => {
          const { rows } = await pool.query(`
            SELECT j.status, e.type
            FROM empire_core.audit_events a
            JOIN empire_core.jobs j ON j.audit_event_id = a.id
            JOIN empire_core.events e ON e.id = j.id
            WHERE a.action = 'project.registered' AND a.project_id = $1
          `, [id]);
          assert.deepEqual(rows, [{ status: 'succeeded', type: 'project.registered' }]);
        }, signal);
      }
    } finally {
      await pool.end();
    }
  } catch (error) {
    if (!signal.aborted || (error as Error).name !== 'AbortError') throw error;
  }
}
