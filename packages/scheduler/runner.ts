import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import {
  claimMockRun, completeMockReview, heartbeatMockRun, recordMockCli, recordMockVerification,
} from './store.ts';
import type { Claim, CliResult } from './store.ts';
import { runAgent, runCheck } from './agent-run.ts';
import type { Dispatch } from './agent-run.ts';
import { readPace } from './governor.ts';

const executeFile = promisify(execFile);
const fakeCli = fileURLToPath(new URL('./fake-cli.ts', import.meta.url));

function readEvent(output: string) {
  try {
    const event: unknown = JSON.parse(output.trim());
    if (event && typeof event === 'object' && !Array.isArray(event)) return event as Record<string, unknown>;
  } catch {
    // The scheduler records a bounded failure category for malformed output.
  }
  return undefined;
}

async function execute(claim: Claim & { fixture: NonNullable<Claim['fixture']> }, phase: 'run' | 'verify',
  signal: AbortSignal) {
  const options = { env: {}, cwd: tmpdir(), signal, timeout: 2_000, maxBuffer: 8_192, killSignal: 'SIGKILL' } as const;
  const child = executeFile(process.execPath, [fakeCli, phase, claim.fixture, claim.runId], options);
  // An abort can reject before the child closes. Retain the scheduler slot until it has exited.
  const closed = new Promise<void>((resolve) => child.child.once('close', () => resolve()));
  try {
    const { stdout } = await child;
    return { exitCode: 0, event: readEvent(stdout) };
  } catch (error) {
    const failure = error as { code?: string | number; killed?: boolean; stdout?: string };
    if (signal.aborted) return { exitCode: null, stopped: 'interrupted' as const };
    if (failure.killed && failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { exitCode: null, stopped: 'timeout' as const };
    }
    const exitCode = typeof failure.code === 'number' ? failure.code : null;
    const event = typeof failure.stdout === 'string' ? readEvent(failure.stdout) : undefined;
    return { exitCode, event };
  } finally {
    await closed;
  }
}

async function runCli(claim: Claim & { fixture: NonNullable<Claim['fixture']> }, signal: AbortSignal): Promise<CliResult> {
  const { event, exitCode, stopped } = await execute(claim, 'run', signal);
  if (stopped) return { kind: stopped, exitCode };
  if (exitCode === 0 && event?.kind === 'completed' && event.sessionId === claim.runId) {
    return { kind: 'completed', sessionId: claim.runId, exitCode };
  }
  if (exitCode === 75 && event?.kind === 'usage_limit') return { kind: 'usage_limit', exitCode };
  if (exitCode === 1 && event?.kind === 'cli_failure') return { kind: 'cli_failure', exitCode };
  return { kind: 'invalid_output', exitCode };
}

/**
 * Runs the next task: a fake-CLI fixture, or, only when a dispatch is configured, one real coding-agent turn
 * followed by its deterministic check.
 */
export async function runNextMockTask(pool: Pool, signal?: AbortSignal, dispatch?: Dispatch) {
  signal?.throwIfAborted();
  const agentPriorities = dispatch ? (await readPace(pool, dispatch.agent.id)).priorities : [];
  const claim = await claimMockRun(pool, { agentPriorities });
  if (!claim) return undefined;
  const monitorStop = new AbortController();
  const processStop = new AbortController();
  const runSignal = signal ? AbortSignal.any([signal, processStop.signal]) : processStop.signal;
  let heartbeatError: unknown;
  const monitor = (async () => {
    try {
      while (!monitorStop.signal.aborted) {
        await delay(500, undefined, { signal: monitorStop.signal });
        if (await heartbeatMockRun(pool, claim) !== 'active') {
          processStop.abort();
          break;
        }
      }
    } catch (error) {
      if (!monitorStop.signal.aborted) {
        heartbeatError = error;
        processStop.abort();
      }
    }
  })();

  try {
    let status: string;
    if (claim.agent) {
      const spec = claim.agent;
      const outcome = await runAgent(dispatch!, spec, runSignal);
      if (heartbeatError) throw heartbeatError;
      const result: CliResult = 'stopped' in outcome ? { kind: outcome.stopped, exitCode: null, agent: dispatch!.agent.id }
        : outcome.kind === 'completed'
          ? { kind: 'completed', exitCode: 0, sessionId: outcome.sessionId, agent: dispatch!.agent.id, usage: outcome.usage }
          : { kind: outcome.kind, exitCode: null, agent: dispatch!.agent.id, usage: outcome.usage };
      status = await recordMockCli(pool, claim, result);
      if (status === 'verifying' && !('stopped' in outcome) && outcome.kind === 'completed') {
        const check = await runCheck(spec, outcome.finalMessage, runSignal);
        if (heartbeatError) throw heartbeatError;
        status = 'stopped' in check
          ? await recordMockVerification(pool, claim, { passed: false, exitCode: null }, check.stopped)
          : await recordMockVerification(pool, claim, check);
        if (status === 'review') status = await completeMockReview(pool, claim);
      }
    } else {
      const fixtureClaim = { ...claim, fixture: claim.fixture! };
      const result = await runCli(fixtureClaim, runSignal);
      if (heartbeatError) throw heartbeatError;
      status = await recordMockCli(pool, claim, result);
      if (status === 'verifying') {
        const check = await execute(fixtureClaim, 'verify', runSignal);
        if (heartbeatError) throw heartbeatError;
        const passed = check.event?.kind === 'checks' && check.event.passed === true && check.exitCode === 0;
        status = await recordMockVerification(pool, claim, { passed, exitCode: check.exitCode }, check.stopped);
        if (status === 'review') status = await completeMockReview(pool, claim);
      }
    }
    return { taskId: claim.taskId, runId: claim.runId, status };
  } finally {
    monitorStop.abort();
    await monitor;
  }
}
