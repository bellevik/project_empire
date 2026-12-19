import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, Pool } from 'pg';
import { databaseConfig } from '../core/config.ts';
import { migrate } from '../core/migrate.ts';
import { agentEnvironment, insideWorkRoot, validSpec } from './agent-run.ts';
import type { AgentSpec } from './agent-run.ts';
import { claude, codex, configuredAgent, validTask } from './agents.ts';
import { runNextMockTask } from './runner.ts';
import { recordSnapshot } from './governor.ts';
import { enqueueMockTask, inspectMockTask, resumeMockScheduler } from './store.ts';

const smoke = readFileSync(new URL('../../tasks/verification/p16-02-codex-smoke.jsonl', import.meta.url), 'utf8');
const task = { prompt: 'Reply with OK', workdir: '/tmp/work', sandbox: 'read_only' as const };

test('the Codex adapter builds a closed, read-only invocation and reads the recorded P16-02 run', () => {
  assert.deepEqual(codex.invocation('/bin/codex', task), {
    file: '/bin/codex',
    args: ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
      '--sandbox', 'read-only', '-C', '/tmp/work', 'Reply with OK'],
  });
  assert.equal(codex.invocation('/bin/codex', { ...task, sandbox: 'workspace_write' }).args[7], 'workspace-write');
  assert.deepEqual(codex.parse(smoke, 0), {
    kind: 'completed', sessionId: '01a289da-e6c4-7e10-9e87-a21b38ad6f7c', finalMessage: 'EMPIRE_SMOKE_OK',
    usage: { input_tokens: 12148, cached_input_tokens: 9472, output_tokens: 9 },
  });
  const started = '{"type":"thread.started","thread_id":"01a289da-e6c4-7e10-9e87-a21b38ad6f7c"}\n';
  assert.equal(codex.parse(`${started}{"type":"turn.failed","error":{"message":"You've hit your usage limit."}}`, 1).kind,
    'usage_limit');
  assert.equal(codex.parse(`${started}{"type":"error","message":"stream disconnected"}`, 1).kind, 'cli_failure');
  assert.equal(codex.parse(smoke, 2).kind, 'cli_failure');
  assert.equal(codex.parse('not json', 0).kind, 'invalid_output');
  assert.equal(codex.parse(started, 0).kind, 'invalid_output');
});

test('the Claude adapter fails closed and reads a stream-json result', () => {
  const { args } = claude.invocation('/bin/claude', task);
  for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.deepEqual(args.slice(args.indexOf('--permission-prompts'), args.indexOf('--permission-prompts') + 2),
    ['--permission-prompts', 'none']);
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.deepEqual(args.slice(-2), ['--', 'Reply with OK']);
  const write = claude.invocation('/bin/claude', { ...task, sandbox: 'workspace_write' }).args;
  assert.equal(write[write.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write');
  assert.equal(write[write.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.equal(args.some((arg) => /Bash|bypass/i.test(arg)), false);

  const session = randomUUID();
  const result = (fields: object) => [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: session }),
    JSON.stringify({ type: 'result', session_id: session, usage: { input_tokens: 10, cache_read_input_tokens: 4,
      output_tokens: 2 }, ...fields }),
  ].join('\n');
  assert.deepEqual(claude.parse(result({ subtype: 'success', is_error: false, result: 'OK' }), 0), {
    kind: 'completed', sessionId: session, finalMessage: 'OK',
    usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 },
  });
  assert.equal(claude.parse(result({ subtype: 'success', is_error: true, result: 'Claude usage limit reached' }), 1).kind,
    'usage_limit');
  assert.equal(claude.parse(result({ subtype: 'error_max_turns', is_error: true, result: '' }), 1).kind, 'cli_failure');
  assert.equal(claude.parse('', 1).kind, 'cli_failure');
});

test('configuration picks an adapter but never a billing path', () => {
  assert.equal(configuredAgent({}).agent.id, 'codex');
  assert.throws(() => configuredAgent({ EMPIRE_AGENT: 'claude' }), /absolute path/);
  assert.equal(configuredAgent({ EMPIRE_AGENT: 'claude', EMPIRE_AGENT_BIN: '/usr/local/bin/claude' }).agent.id, 'claude');
  assert.throws(() => configuredAgent({ EMPIRE_AGENT: 'gpt' }), /codex or claude/);
  assert.throws(() => configuredAgent({ EMPIRE_AGENT_BIN: 'codex' }), /absolute path/);
  const source = { HOME: '/Users/owner', OPENAI_API_KEY: 'sk-x', ANTHROPIC_API_KEY: 'sk-y', SECRET: 'z', PATH: '/opt/bin' };
  for (const agent of [codex, claude]) {
    assert.deepEqual(agentEnvironment(agent, source),
      { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME: '/Users/owner' });
  }
  assert.equal(validTask({ ...task, prompt: '--sandbox danger' }), false);
  assert.equal(validTask({ ...task, prompt: 'a\u0000b' }), false);
  assert.equal(validTask({ ...task, workdir: 'relative' }), false);
  const spec: AgentSpec = { ...task, timeout_seconds: 60, check: { final_message: 'OK' } };
  assert.equal(validSpec(spec), true);
  assert.equal(validSpec({ ...spec, check: { command: ['npm', 'test'] } }), false);
  assert.equal(validSpec({ ...spec, check: { final_message: 'OK', command: ['/bin/true'] } as never }), false);
  assert.equal(validSpec({ ...spec, timeout_seconds: 5 }), false);
});

test('the scheduler runs a real agent turn only when dispatch is configured', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'empire-agent-')));
  const root = join(scratch, 'work');
  const workdir = join(root, 'task');
  mkdirSync(workdir, { recursive: true });
  symlinkSync(scratch, join(root, 'escape'));
  // A stand-in for the Codex CLI. It refuses to run if stdin is open or a billing variable leaks through.
  const fake = join(scratch, 'codex');
  writeFileSync(fake, `#!${process.execPath}
const { readFileSync } = require('node:fs');
const prompt = process.argv.at(-1);
const thread = '${randomUUID()}';
let input = '';
try { input = readFileSync(0, 'utf8'); } catch {}
if (input || process.env.OPENAI_API_KEY || process.cwd() !== ${JSON.stringify(workdir)}) { process.exit(9); }
const out = (event) => console.log(JSON.stringify(event));
out({ type: 'thread.started', thread_id: thread });
if (prompt.includes('limit')) {
  out({ type: 'turn.failed', error: { message: 'You have hit your usage limit.' } });
  process.exit(1);
}
out({ type: 'item.completed', item: { type: 'agent_message', text: prompt.includes('wrong') ? 'NO' : 'DONE' } });
out({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 3 } });
`);
  chmodSync(fake, 0o700);

  const config = databaseConfig();
  const admin = new Client(config);
  const database = `empire_test_${randomUUID().replaceAll('-', '')}`;
  const testConfig = { ...config, database };
  const pool = new Pool(testConfig);
  let created = false;
  process.env.OPENAI_API_KEY = 'sk-must-not-leak';
  t.after(async () => {
    delete process.env.OPENAI_API_KEY;
    rmSync(scratch, { recursive: true, force: true });
    try {
      await pool.end();
      if (created) await admin.query(`DROP DATABASE ${database}`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await migrate(testConfig);

  const dispatch = { agent: codex, binary: fake, workRoot: root };
  const enqueue = (id: string, prompt: string, check: AgentSpec['check'] = { final_message: 'DONE' }, dir = workdir) =>
    enqueueMockTask(pool, { id, taskType: 'implementation.complex', manualAgent: true, dependencies: [],
      agent: { prompt, workdir: dir, sandbox: 'read_only', timeout_seconds: 30, check } });
  const inspect = async (id: string) => (await inspectMockTask(pool, id))!;

  await enqueue('agent-ok', 'Do the thing');
  // Without a configured dispatch the task waits; nothing runs.
  assert.equal(await runNextMockTask(pool), undefined);
  assert.equal((await inspect('agent-ok')).status, 'ready');

  // Without a usage snapshot the governor holds normal work.
  assert.equal(await runNextMockTask(pool, undefined, dispatch), undefined);
  await recordSnapshot(pool, 'codex', 'five_hour', 0, new Date(Date.now() + 5 * 3_600_000 - 60_000));
  await recordSnapshot(pool, 'codex', 'weekly', 0, new Date(Date.now() + 7 * 86_400_000 - 60_000));
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'complete');
  const ok = await inspect('agent-ok');
  assert.deepEqual([ok.runs[0].agent, ok.runs[0].usage, ok.runs[0].outcome],
    ['codex', { input_tokens: 100, cached_input_tokens: 40, output_tokens: 3 }, 'succeeded']);

  // The agent's own claim of success does not complete a task whose check fails.
  await enqueue('agent-wrong', 'Answer wrong');
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'failed');
  assert.equal((await inspect('agent-wrong')).runs[0].outcome, 'failed_checks');
  await enqueue('agent-command', 'Do the thing', { command: ['/usr/bin/false'] });
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'failed');
  await enqueue('agent-command-ok', 'Do the thing', { command: ['/usr/bin/true'] });
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'complete');

  // A working directory outside the work root, also through a link, never starts the CLI.
  assert.equal(insideWorkRoot(join(root, 'escape'), root), false);
  assert.equal(insideWorkRoot(root, root), false);
  await enqueue('agent-outside', 'Do the thing', { final_message: 'DONE' }, join(root, 'escape'));
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'failed');
  assert.equal((await inspect('agent-outside')).runs[0].cli_result, 'invalid_output');

  // A usage limit blocks the task and pauses the scheduler until an explicit resume.
  await enqueue('agent-limit', 'Hit the limit');
  await enqueue('agent-after', 'Do the thing');
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'blocked');
  assert.equal((await inspect('agent-limit')).runs[0].cli_result, 'usage_limit');
  assert.equal((await inspect('agent-after')).paused, true);
  assert.equal(await runNextMockTask(pool, undefined, dispatch), undefined);
  assert.equal(await resumeMockScheduler(pool), true);
  assert.equal((await runNextMockTask(pool, undefined, dispatch))!.status, 'complete');
});
