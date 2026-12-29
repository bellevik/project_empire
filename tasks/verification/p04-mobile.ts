import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { Pool } from 'pg';
import { buildApp } from '../../packages/core/app.ts';
import { migrate } from '../../packages/core/migrate.ts';
import { approvalMessage, buildMobileApp } from '../../packages/core/mobile.ts';
import { createCoreClient } from '../../packages/project-sdk/client.ts';
import { apnsSender, loadApnsKey } from '../../packages/core/push.ts';
import { researchReview } from '../../packages/core/research-review.ts';

const flags = process.argv.slice(2);
const cellular = flags.includes('--cellular');
const withPush = flags.includes('--push');
// --owner-research=RUN serves the owner's research store instead of synthetic findings, so phone reviews are real (P09-03).
const ownerRun = flags.find((flag) => flag.startsWith('--owner-research='))?.slice('--owner-research='.length);
if (flags.some((flag) => flag !== '--cellular' && flag !== '--push' && !flag.startsWith('--owner-research=')) ||
    new Set(flags).size !== flags.length || (withPush && !cellular) ||
    (ownerRun !== undefined && (!cellular || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(ownerRun)))) {
  throw new Error('Usage: node tasks/verification/p04-mobile.ts [--cellular [--push] [--owner-research=RUN]]');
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
// Read the APNs key before anything starts, so a missing key fails early.
const push = withPush ? apnsSender(loadApnsKey(process.env.EMPIRE_APNS_DIRECTORY)) : undefined;
// A synthetic research store inside the drill directory, so phone reviews never reach the owner's store (IG08),
// unless the owner asks for their own store with --owner-research.
const researchStore = ownerRun ? (process.env.EMPIRE_RESEARCH_DB ?? '.dev/research.sqlite3') : join(scratch, 'research.sqlite3');
const researchRun = ownerRun ?? 'drill';
const mobile = buildMobileApp(core, pool, { logging: cellular, push, research: researchReview(researchStore) });
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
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
  // An empty ledger reads as zero, and Treasury withholds the balance until evidence exists.
  const ledgerRead = await fetch(mobileUrl + '/v1/mobile/ledger', { headers });
  assert.equal(ledgerRead.status, 200);
  const { ledger } = await ledgerRead.json();
  assert.equal(ledger.qualifying_profit_sek_minor, '0');
  assert.equal(ledger.target_sek_minor, '90000');
  const treasuryRead = await fetch(mobileUrl + '/v1/mobile/treasury', { headers });
  assert.equal(treasuryRead.status, 200);
  const { treasury } = await treasuryRead.json();
  assert.equal(treasury.available_for_withdrawal_sek_minor, null);
  assert.deepEqual(treasury.blockers, ['cash_evidence_missing', 'tax_evidence_missing']);
  assert.deepEqual(treasury.goals.map(({ name }: { name: string }) => name), ['New Mac mini']);
  for (const route of ['/v1/ledger/summary', '/v1/treasury/availability', '/v1/treasury/withdrawals']) {
    assert.equal((await fetch(operatorUrl + route, { headers })).status, 401);
    assert.equal((await fetch(mobileUrl + route, { headers })).status, 404);
  }
  for (const route of ['/v1/mobile/treasury', '/v1/mobile/ledger']) {
    assert.equal((await fetch(mobileUrl + route, { method: 'POST', headers })).status, 404);
  }
  assert.equal((await fetch(operatorUrl + paths.pairing, { method: 'DELETE', headers: owner })).status, 204);
  assert.equal((await fetch(mobileUrl + paths.dashboard, { headers })).status, 401);
  console.log('Loopback verified: paired dashboard, ledger and Treasury reads, operator isolation, mutation denied, and revocation.');

  // Synthetic actions reach Core the same way a project's would: an event, then an operator proposal.
  const sdk = createCoreClient(token, operatorUrl);
  const scoped = createCoreClient((await sdk.rotateProjectCredential(project.id)).token, operatorUrl);
  const propose = async (title: string, approvalMinutes: number, amountMinor: string | null) => {
    const event_id = randomUUID();
    await scoped.sendEvent({ project_id: project.id, event_id, schema_version: 1, type: 'job.completed',
      occurred_at: new Date().toISOString(), correlation_id: randomUUID(),
      payload: { job_id: randomUUID(), result: 'failed', duration_ms: 10 } });
    return sdk.createAction({ project_id: project.id, source_event_id: event_id, title,
      reason: 'Synthetic action for P04 sensitive-action verification.', evidence_references: ['synthetic:p04-drill'],
      estimated_minutes: 2, deadline_at: minutesFromNow(30), risk: 'high', instructions: 'Synthetic. No external step.',
      amount: amountMinor === null ? null : { amount_minor: amountMinor, currency: 'SEK' },
      approval: { scope: `${title} (synthetic only)`, expires_at: minutesFromNow(approvalMinutes) } });
  };
  const device = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = device.publicKey.export({ format: 'jwk' });
  const device_key = Buffer.concat([Buffer.of(4), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
  const pairApproval = async () => {
    const { token: approvalCode } = await (await fetch(operatorUrl + paths.pairing, { method: 'POST', headers: owner })).json();
    const response = await fetch(mobileUrl + paths.session, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: approvalCode, device_key }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.approvals, true);
    return { authorization: `Bearer ${body.token}`, 'content-type': 'application/json' };
  };
  const decide = (auth: Record<string, string>, actionId: string, body: object) =>
    fetch(`${mobileUrl}/v1/mobile/actions/${actionId}/decisions`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const signedApproval = async (auth: Record<string, string>, actionId: string) => {
    const decision_id = randomUUID();
    const issued = await fetch(`${mobileUrl}/v1/mobile/actions/${actionId}/approval-challenge`, {
      method: 'POST', headers: auth, body: JSON.stringify({ decision_id }) });
    assert.equal(issued.status, 201);
    const { challenge } = await issued.json();
    const signature = sign('sha256', approvalMessage(challenge, actionId, decision_id),
      { key: device.privateKey, dsaEncoding: 'der' }).toString('base64url');
    return { decision_id, decision: 'approve', signature };
  };
  const approved = await propose('Approve synthetic spend', 20, '12500');
  const brief = await propose('Approval expires before decision', 0.05, null);
  const rejected = await propose('Reject synthetic proposal', 20, null);
  const auth = await pairApproval();
  const listed = await (await fetch(mobileUrl + '/v1/mobile/actions', { headers: auth })).json();
  assert.equal(listed.approvals, true);
  assert.ok(listed.actions.some(({ action_id }: { action_id: string }) => action_id === approved.action_id));
  const unsigned = await decide(auth, approved.action_id, { decision_id: randomUUID(), decision: 'approve' });
  assert.equal(unsigned.status, 403);
  const approval = await signedApproval(auth, approved.action_id);
  assert.equal((await decide(auth, approved.action_id, approval)).status, 201);
  assert.equal((await decide(auth, approved.action_id, approval)).status, 403);
  const current = await fetch(`${operatorUrl}/v1/actions/${approved.action_id}/approval`, { headers: owner });
  assert.equal(current.status, 200);
  assert.deepEqual((await current.json()).amount, { amount_minor: '12500', currency: 'SEK' });
  await setTimeout(3_500);
  const late = await signedApproval(auth, brief.action_id);
  assert.equal((await decide(auth, brief.action_id, late)).status, 410);
  assert.equal((await decide(auth, rejected.action_id, { decision_id: randomUUID(), decision: 'reject' })).status, 201);
  const { rows: audit } = await pool.query<{ action: string; provenance: string }>(`
    SELECT action, provenance FROM empire_core.audit_events WHERE provenance LIKE 'core-mobile%' ORDER BY action
  `);
  // Audit IDs are random UUIDs, so the rows are compared in a fixed order by action.
  assert.deepEqual(audit, [
    { action: 'action.approve', provenance: 'core-mobile-touch-id' },
    { action: 'action.reject', provenance: 'core-mobile' },
  ]);
  const revokedApproval = await signedApproval(auth, rejected.action_id);
  assert.equal((await fetch(operatorUrl + paths.pairing, { method: 'DELETE', headers: owner })).status, 204);
  assert.equal((await decide(auth, rejected.action_id, revokedApproval)).status, 401);
  console.log('Loopback verified: signed approval, replay and unsigned denial, expired approval, audited rejection, revocation.');
  if (cellular) {
    const ready = [];
    for (const [title, amount] of [['Approve a synthetic 125 SEK test spend', '12500'], ['Decline a synthetic proposal', null],
      ['Approve a synthetic zero-cost step', null], ['Mark a synthetic step done', null]] as const) {
      ready.push(await propose(title, 25, amount));
    }
    console.log('Four synthetic actions are ready for the phone check.');
    const research = (args: string[], input?: object) => execFileSync('python3', ['-E', '-s', '-B',
      'packages/research/cli.py', '--db', researchStore, ...args], { input: input ? JSON.stringify(input) : '', timeout: 30_000 });
    if (ownerRun) {
      const { pending } = JSON.parse(research(['review-queue']).toString()) as { pending: number };
      console.log(`Owner research store: ${pending} items await review under Discover.`);
    } else {
      research(['run-create'], { run_id: 'drill', topic_terms: ['desk toolkit'], max_items: 4 });
      for (const [n, text] of [[1, 'Synthetic: a desk toolkit for small offices.'], [2, 'Synthetic: tools for desks, worded differently.'],
        [3, 'Synthetic: a recipe for bread.']] as const) {
        research(['enqueue', 'drill'], { cost_sek_minor: 0, evidence: {
          source: { url: `https://evidence.example/drill/${n}`, title: `Synthetic research finding ${n}`,
            retrieved_on: '2026-12-19', published_on: null, terms_status: 'unknown', kind: 'summary', text },
          claim: 'Synthetic claim for the phone review check.', stance: 'supports', confidence: 'medium' } });
      }
      research(['triage', 'drill']);
      console.log('Three synthetic research items are ready under Discover.');
    }
    if (push) {
      const target = ready[1];
      console.log(`Test push target: "${target.title}". After pairing and allowing notifications, send it with`);
      console.log(`EMPIRE_CORE_TOKEN_FILE=.dev/mobile-drill/core-token npm run core:push -- test ${target.action_id}`);
    }
  }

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
    const { rows: phone } = await pool.query<{ action: string; provenance: string; created_at: Date; title: string }>(`
      SELECT audit.action, audit.provenance, audit.created_at, actions.document ->> 'title' AS title
      FROM empire_core.audit_events AS audit JOIN empire_core.actions ON actions.id = audit.action_id
      WHERE audit.provenance LIKE 'core-mobile%' AND audit.action_id NOT IN ($1, $2, $3) ORDER BY audit.created_at
    `, [approved.action_id, brief.action_id, rejected.action_id]);
    console.log('Phone decisions recorded by Core:');
    for (const row of phone) console.log(`${row.created_at.toISOString()} ${row.action} ${row.provenance} ${row.title}`);
    if (!phone.length) console.log('None.');
    const reviews = JSON.parse(execFileSync('python3', ['-E', '-s', '-B', 'packages/research/cli.py', '--db', researchStore,
      'run-show', researchRun], { timeout: 30_000 }).toString()).items as { evidence: { source: { title: string } };
      state: string; review: { relevant: boolean } | null }[];
    console.log('Phone research reviews (filter decision → owner answer):');
    for (const item of reviews.filter(({ review }) => review)) {
      console.log(`${item.evidence.source.title}: ${item.state} → ${item.review!.relevant ? 'relevant' : 'not relevant'}`);
    }
    if (!reviews.some(({ review }) => review)) console.log('None.');
    if (push) {
      const { rows: deliveries } = await pool.query<{ requested_at: Date; outcome: string; apns_status: number | null;
        apns_reason: string | null; title: string }>(`
        SELECT delivery.requested_at, delivery.outcome, delivery.apns_status, delivery.apns_reason,
          action.document ->> 'title' AS title
        FROM empire_core.push_deliveries AS delivery JOIN empire_core.actions AS action ON action.id = delivery.action_id
        ORDER BY delivery.requested_at`);
      console.log('Test pushes recorded by Core:');
      for (const row of deliveries) {
        console.log(`${row.requested_at.toISOString()} ${row.outcome} ${row.apns_status ?? '-'} ${row.apns_reason ?? ''} ${row.title}`);
      }
      if (!deliveries.length) console.log('None.');
    }
  }
} finally {
  push?.close();
  await mobile.close();
  await core.close();
  if (started) command(join(postgres, 'pg_ctl'), ['-D', join(scratch, 'data'), '-m', 'fast', '-w', 'stop']);
  await rm(scratch, { recursive: true, force: true });
}
