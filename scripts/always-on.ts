// Always-on Core for the phone (P05-05). Core runs as a login LaunchAgent on loopback; a background Tailscale
// Serve route forwards private HTTPS to its mobile listener. Installing Core changes nothing outside this Mac.
// Opening the route is the owner's step: `expose` and `close`.
//
// Scheduled research (P09-04) is a second, optional job: the scheduler runner with agent dispatch on. Installing
// it is the owner's step, because it lets the coding agent run unattended with web search.
//
//   node scripts/always-on.ts install | uninstall | status | expose | close | research-install | research-uninstall
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const label = 'org.projectempire.core';
const plist = join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
const logs = join(homedir(), 'Library', 'Logs', 'Empire');
const node = join(repo, '.dev', 'node-v24.24.0-darwin-arm64', 'bin', 'node');
const tokenFile = join(repo, '.dev', 'core-token');
const apnsDirectory = join(homedir(), 'Library', 'Application Support', 'Empire', 'apns');
const tailscale = '/opt/homebrew/bin/tailscale';
const domain = `gui/${userInfo().uid}`;
const mobileTarget = 'http://127.0.0.1:4311';
const researchLabel = 'org.projectempire.scheduler';
const researchPlist = join(homedir(), 'Library', 'LaunchAgents', `${researchLabel}.plist`);
const researchSchedule = join(homedir(), 'Library', 'Application Support', 'Empire', 'research-schedule.json');

const run = (file: string, args: string[], input?: string) =>
  execFileSync(file, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const quiet = (file: string, args: string[]) => {
  try {
    return run(file, args);
  } catch {
    return undefined;
  }
};

/**
 * Stops a login job and waits until launchd has let it go. `launchctl bootout` returns before a running job has
 * exited (Core may take up to its 25-second exit timeout), and bootstrapping it again too early fails with
 * "Bootstrap failed: 5: Input/output error".
 */
function unload(name: string) {
  quiet('/bin/launchctl', ['bootout', `${domain}/${name}`]);
  const deadline = Date.now() + 40_000;
  while (quiet('/bin/launchctl', ['print', `${domain}/${name}`]) !== undefined) {
    if (Date.now() > deadline) throw new Error(`${name} did not stop within 40 seconds; try again shortly.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
}

/** Loads a login job, retrying briefly if launchd still reports the previous instance as busy. */
function load(plistPath: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      run('/bin/launchctl', ['bootstrap', domain, plistPath]);
      return;
    } catch (error) {
      if (attempt >= 5) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
    }
  }
}

type Serve = { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, unknown> };
const serve = (): Serve => JSON.parse(run(tailscale, ['serve', 'status', '--json']) || '{}');
const shieldsUp = () => JSON.parse(run(tailscale, ['debug', 'prefs'])).ShieldsUp === true;
/** True when the only Serve route is HTTPS 443 to Core's mobile listener, with no Funnel. */
const onlyCoreRoute = (status: Serve) => {
  const web = Object.values(status.Web ?? {});
  return Object.keys(status.TCP ?? {}).join() === '443' && web.length === 1 &&
    JSON.stringify(Object.values(web[0].Handlers ?? {})) === JSON.stringify([{ Proxy: mobileTarget }]) &&
    !Object.values(status.AllowFunnel ?? {}).some(Boolean) && !Object.keys(status.Foreground ?? {}).length;
};

async function health() {
  try {
    const token = readFileSync(tokenFile, 'utf8').trim();
    const response = await fetch('http://127.0.0.1:4310/v1/health', {
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000),
    });
    return `${response.status} ${await response.text()}`;
  } catch (error) {
    return `unreachable (${(error as Error).message})`;
  }
}

const command = process.argv[2];
if (command === 'install') {
  if (!existsSync(node)) throw new Error(`The pinned Node.js is missing: ${node}`);
  if (!existsSync(join(repo, '.dev', 'postgres-password'))) throw new Error('The database password file is missing.');
  if (!existsSync(tokenFile)) {
    writeFileSync(tokenFile, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
    console.log('Created the Core operator token at .dev/core-token.');
  }
  const push = existsSync(join(apnsDirectory, 'apns.json'));
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  const definition = {
    Label: label,
    ProgramArguments: [node, 'packages/core/server.ts'],
    WorkingDirectory: repo,
    EnvironmentVariables: {
      PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      LC_ALL: 'en_US.UTF-8',
      EMPIRE_MOBILE_ENABLED: '1',
      ...(push ? { EMPIRE_PUSH_ENABLED: '1' } : {}),
    },
    RunAtLoad: true,
    // Restart after a crash or when the database is not up yet at login.
    KeepAlive: true,
    ThrottleInterval: 10,
    ExitTimeOut: 25,
    ProcessType: 'Background',
    StandardOutPath: join(logs, 'core.log'),
    StandardErrorPath: join(logs, 'core.log'),
  };
  const xml = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'], JSON.stringify(definition));
  unload(label);
  writeFileSync(plist, xml, { mode: 0o644 });
  run('/usr/bin/plutil', ['-lint', '--', plist]);
  load(plist);
  console.log(`Installed ${label}: Core starts at login and restarts if it stops. Push ${push ? 'on' : 'off (no APNs key)'}.`);
  console.log(`Logs: ${join(logs, 'core.log')}`);
} else if (command === 'uninstall') {
  quiet('/bin/launchctl', ['bootout', `${domain}/${label}`]);
  rmSync(plist, { force: true });
  console.log(`Removed ${label}. Core no longer starts at login.`);
} else if (command === 'research-install') {
  if (!existsSync(node)) throw new Error(`The pinned Node.js is missing: ${node}`);
  if (!existsSync(researchSchedule)) throw new Error(`Write the research schedule first: ${researchSchedule}`);
  const agent = process.env.EMPIRE_AGENT ?? 'codex';
  const binary = process.env.EMPIRE_AGENT_BIN;
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  const definition = {
    Label: researchLabel,
    ProgramArguments: [node, 'packages/scheduler/mock.ts', 'run'],
    WorkingDirectory: repo,
    EnvironmentVariables: {
      PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      LC_ALL: 'en_US.UTF-8',
      EMPIRE_AGENT_DISPATCH: '1',
      EMPIRE_AGENT: agent,
      ...(binary ? { EMPIRE_AGENT_BIN: binary } : {}),
    },
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 30,
    ExitTimeOut: 25,
    ProcessType: 'Background',
    StandardOutPath: join(logs, 'scheduler.log'),
    StandardErrorPath: join(logs, 'scheduler.log'),
  };
  const xml = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'], JSON.stringify(definition));
  unload(researchLabel);
  writeFileSync(researchPlist, xml, { mode: 0o644 });
  run('/usr/bin/plutil', ['-lint', '--', researchPlist]);
  load(researchPlist);
  console.log(`Installed ${researchLabel}: the scheduler runs at login with ${agent} dispatch on and plans research ` +
    `from ${researchSchedule}. Logs: ${join(logs, 'scheduler.log')}`);
} else if (command === 'research-uninstall') {
  quiet('/bin/launchctl', ['bootout', `${domain}/${researchLabel}`]);
  rmSync(researchPlist, { force: true });
  console.log(`Removed ${researchLabel}. No agent runs unattended.`);
} else if (command === 'status') {
  const job = quiet('/bin/launchctl', ['print', `${domain}/${label}`]);
  const state = job ? /^\s*state = (.+)$/m.exec(job)?.[1] ?? 'unknown' : 'not installed';
  console.log(`Core job: ${state}`);
  const scheduler = quiet('/bin/launchctl', ['print', `${domain}/${researchLabel}`]);
  console.log(`Research scheduler job: ${scheduler ? /^\s*state = (.+)$/m.exec(scheduler)?.[1] ?? 'unknown' : 'not installed'}`);
  console.log(`Core health: ${await health()}`);
  const status = serve();
  console.log(`Private route: ${onlyCoreRoute(status) ? 'open (HTTPS 443 → Core mobile listener, no Funnel)'
    : Object.keys(status).length ? `unexpected configuration ${JSON.stringify(status)}` : 'closed'}`);
  console.log(`Shields Up: ${shieldsUp() ? 'on' : 'off'}`);
} else if (command === 'expose') {
  const status = serve();
  if (Object.keys(status).length && !onlyCoreRoute(status)) {
    throw new Error(`Serve has another configuration; leaving it alone: ${JSON.stringify(status)}`);
  }
  if (!(await health()).startsWith('200')) throw new Error('Core is not healthy on loopback. Run install, then status.');
  if (!Object.keys(status).length) run(tailscale, ['serve', '--bg', '--https=443', mobileTarget]);
  if (!onlyCoreRoute(serve())) throw new Error('Serve did not configure exactly the Core route. Run close.');
  run(tailscale, ['set', '--shields-up=false']);
  console.log('Private route open: the iPhone allowed by the tailnet policy can reach Core. It stays open across reboots.');
} else if (command === 'close') {
  run(tailscale, ['set', '--shields-up=true']);
  if (onlyCoreRoute(serve())) run(tailscale, ['serve', '--https=443', 'off']);
  console.log(`Private route closed. Shields Up: ${shieldsUp() ? 'on' : 'off'}. Serve: ${JSON.stringify(serve())}`);
} else {
  throw new Error('Usage: node scripts/always-on.ts install | uninstall | status | expose | close | ' +
    'research-install | research-uninstall');
}
