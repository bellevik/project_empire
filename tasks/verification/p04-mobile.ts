import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { Pool } from 'pg';
import { buildApp } from '../../packages/core/app.ts';
import { migrate } from '../../packages/core/migrate.ts';
import { buildMobileApp } from '../../packages/core/mobile.ts';

const cellular = process.argv[2] === '--cellular';
if (process.argv.length > 2 && (!cellular || process.argv.length > 3)) {
  throw new Error('Usage: node tasks/verification/p04-mobile.ts [--cellular]');
}
const postgres = '/opt/homebrew/opt/postgresql@17/bin';
const tailscale = '/opt/homebrew/opt/tailscale/bin/tailscale';
const scratch = '.dev/mobile-drill';
const token = randomBytes(32).toString('hex');
const password = randomBytes(32).toString('hex');
const config = { host: '127.0.0.1', port: 55433, user: 'empire_drill', database: 'postgres', password };
const owner = { authorization: `Bearer ${token}` };
const paths = { pairing: '/v1/mobile/pairing', dashboard: '/v1/mobile/dashboard', session: '/v1/mobile/session' };
const stop = new AbortController();
process.on('SIGINT', () => stop.abort());
process.on('SIGTERM', () => stop.abort());

function command(binary: string, args: string[]) {
  return execFileSync(binary, args, { stdio: 'pipe', timeout: 30_000, encoding: 'utf8' });
}

type ServeStatus = {
  Web?: Record<string, { Handlers: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeStatus>;
};

function serveStatus(): ServeStatus {
  return JSON.parse(command(tailscale, ['serve', 'status', '--json']));
}

await mkdir(scratch, { mode: 0o700 });
let started = false;
let exposed = false;
let serve: ReturnType<typeof spawn> | undefined;
const pool = new Pool(config);
const core = buildApp(pool, token, cellular);
const mobile = buildMobileApp(core, pool, Date.now, cellular);
try {
  await writeFile(join(scratch, 'core-token'), token + '\n', { mode: 0o600 });
  await writeFile(join(scratch, 'postgres-password'), password + '\n', { mode: 0o600 });
  command(join(postgres, 'initdb'), ['-D', join(scratch, 'data'), '-U', config.user,
    '--auth=scram-sha-256', '--pwfile=' + join(scratch, 'postgres-password'), '--no-locale']);
  command(join(postgres, 'pg_ctl'), ['-D', join(scratch, 'data'), '-l', join(scratch, 'postgres.log'),
    '-o', `-h 127.0.0.1 -p ${config.port} -k ''`, '-w', 'start']);
  started = true;
  await migrate(config);
  const operatorUrl = await core.listen({ host: config.host, port: cellular ? 4310 : 0 });
  const mobileUrl = await mobile.listen({ host: config.host, port: cellular ? 4311 : 0 });
  const project = { id: 'mobile-cellular-drill', name: 'Synthetic cellular verification' };
  const registered = await fetch(operatorUrl + '/v1/projects/register', {
    method: 'POST', headers: { ...owner, 'content-type': 'application/json' }, body: JSON.stringify(project),
  });
  assert.equal(registered.status, 201);
  assert.equal((await fetch(mobileUrl + paths.dashboard)).status, 401);
  const paired = await fetch(operatorUrl + paths.pairing, { method: 'POST', headers: owner });
  assert.equal(paired.status, 201);
  const { token: code } = await paired.json();
  const session = await fetch(mobileUrl + paths.session, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
  });
  assert.equal(session.status, 201);
  const { token: mobileToken } = await session.json();
  const headers = { authorization: `Bearer ${mobileToken}` };
  const live = await fetch(mobileUrl + paths.dashboard, { headers });
  assert.equal(live.status, 200);
  assert.deepEqual((await live.json()).projects, [{ ...project, status: 'active' }]);
  assert.equal((await fetch(operatorUrl + '/v1/projects', { headers })).status, 401);
  assert.equal((await fetch(mobileUrl + '/v1/projects/register', { method: 'POST', headers })).status, 404);
  assert.equal((await fetch(operatorUrl + paths.pairing, { method: 'DELETE', headers: owner })).status, 204);
  assert.equal((await fetch(mobileUrl + paths.dashboard, { headers })).status, 401);
  console.log('Loopback verified: paired dashboard read, operator isolation, mutation denied, and revocation.');

  if (cellular && !stop.signal.aborted) {
    assert.deepEqual(serveStatus(), {});
    assert.equal(JSON.parse(command(tailscale, ['debug', 'prefs'])).ShieldsUp, true);
    serve = spawn(tailscale, ['serve', '--https=443', 'http://127.0.0.1:4311'], { stdio: 'inherit' });
    const exited = new Promise<number | null>((resolve, reject) => {
      serve!.once('exit', resolve);
      serve!.once('error', reject);
    });
    try {
      for (let attempt = 0; attempt < 30; attempt++) {
        if (Object.keys(serveStatus().Foreground ?? {}).length) break;
        if (serve.exitCode !== null) throw new Error('Private Serve exited before it configured the port.');
        await setTimeout(1000, undefined, { signal: stop.signal });
      }
      const status = serveStatus();
      const foreground = Object.values(status.Foreground ?? {});
      assert.equal(foreground.length, 1);
      assert.equal(Object.keys(status.Web ?? {}).length, 0);
      assert.equal([status, ...foreground].some((entry) => Object.values(entry.AllowFunnel ?? {}).some(Boolean)), false);
      const routes = Object.entries(foreground[0].Web ?? {});
      assert.equal(routes.length, 1);
      assert.ok(routes[0][0].endsWith(':443'));
      assert.deepEqual(routes[0][1].Handlers, { '/': { Proxy: 'http://127.0.0.1:4311' } });
      exposed = true;
      command(tailscale, ['set', '--shields-up=false']);
      console.log('Private cellular window open for at most 25 minutes. Ctrl-C restores Shields Up and stops the drill.');
      console.log('Issue the code privately with EMPIRE_CORE_TOKEN_FILE=.dev/mobile-drill/core-token npm run core:mobile -- issue');
      await Promise.race([exited, setTimeout(25 * 60_000, undefined, { signal: stop.signal, ref: false })]);
    } catch (error) {
      if (!stop.signal.aborted) throw error;
    } finally {
      try {
        if (exposed) command(tailscale, ['set', '--shields-up=true']);
      } finally {
        serve.kill('SIGTERM');
        await exited.catch(() => undefined);
      }
      assert.equal(JSON.parse(command(tailscale, ['debug', 'prefs'])).ShieldsUp, true);
      assert.deepEqual(serveStatus(), {});
      console.log('Shields Up restored and Serve removed.');
    }
  }
} finally {
  await mobile.close();
  await core.close();
  if (started) command(join(postgres, 'pg_ctl'), ['-D', join(scratch, 'data'), '-m', 'fast', '-w', 'stop']);
  await rm(scratch, { recursive: true, force: true });
}
