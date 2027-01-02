import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { readCoreToken } from './config.ts';

// The Mac path for project management (P05-06): the same Core routes and rules as the phone, with the operator token.
const usage = `Usage:
  ./projects.sh list
  ./projects.sh add <id> "<name>" <app|game|service|content|other> [https link] [--change-id <uuid>]
  ./projects.sh remove <id> [--change-id <uuid>]`;
const origin = process.env.EMPIRE_CORE_URL ?? 'http://127.0.0.1:4310';
const token = readCoreToken();

async function core(method: 'GET' | 'POST', path: string, body?: object) {
  const response = await fetch(`${origin}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  return { status: response.status, data };
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [command, ...rest] = process.argv.slice(2);
const flag = rest.indexOf('--change-id');
const changeId = flag >= 0 ? rest[flag + 1] ?? fail(usage) : randomUUID();
const args = flag >= 0 ? rest.slice(0, flag) : rest;
const retryHint = (again: string) => `Nothing is lost by retrying the same change: ${again} --change-id ${changeId}`;

if (command === 'list' && args.length === 0) {
  const { status, data } = await core('GET', '/v1/projects');
  if (status !== 200) fail(`Core refused the list (HTTP ${status}).`);
  if (data.projects.length === 0) console.log('The Core registry is empty.');
  for (const { id, name } of data.projects) {
    const { data: preview } = await core('GET', `/v1/projects/${id}/removal`);
    const removal = preview.removable ? `remove would ${preview.outcome}` : `cannot remove: ${preview.reason}`;
    console.log(`${id}\t${preview.state}\t${name}\t(${removal})`);
  }
} else if (command === 'add' && (args.length === 3 || args.length === 4)) {
  const [id, name, kind, link] = args;
  const body = { change_id: changeId, id, name, kind, ...(link ? { link } : {}) };
  const { status, data } = await core('POST', '/v1/projects/registrations', body).catch(() =>
    fail(`Core did not answer. ${retryHint(`./projects.sh add ${id} "${name}" ${kind}${link ? ` ${link}` : ''}`)}`));
  if (status === 201) console.log(`Registered ${data.project.id} (${data.project.kind}). Change ${data.change_id}.`);
  else if (status === 200) console.log(`Already recorded by this change: ${data.project_id} ${data.outcome}.`);
  else fail(`Core refused the registration (HTTP ${status}: ${data.error ?? 'unknown'}).`);
} else if (command === 'remove' && args.length === 1) {
  const [id] = args;
  const { status, data: preview } = await core('GET', `/v1/projects/${id}/removal`);
  if (status !== 200) fail(`Core has no project ${id} (HTTP ${status}).`);
  if (!preview.removable) fail(`${id} cannot be removed: ${preview.reason}.`);
  const history = Object.entries(preview.history as Record<string, number>).filter(([, count]) => count > 0)
    .map(([name, count]) => `${count} ${name.replace('_', ' ')}`).join(', ');
  console.log(preview.outcome === 'delete'
    ? `Removing ${id} DELETES it: it has no money, commands, credentials or lifecycle history.`
    : `Removing ${id} STOPS AND ARCHIVES it and keeps its history (${history}).`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`${preview.outcome === 'delete' ? 'Delete' : 'Archive'} ${id}? [y/N] `);
  prompt.close();
  if (!/^y/i.test(answer)) fail('Cancelled. Nothing changed.');
  const { status: removed, data } = await core('POST', `/v1/projects/${id}/removals`,
    { change_id: changeId, expected_outcome: preview.outcome }).catch(() =>
    fail(`Core did not answer. ${retryHint(`./projects.sh remove ${id}`)}`));
  if (removed === 201 || removed === 200) console.log(`${id} ${data.outcome}. Change ${data.change_id}.`);
  else fail(`Core refused the removal (HTTP ${removed}: ${data.error ?? 'unknown'}).`);
} else {
  fail(usage);
}
