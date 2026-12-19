import { execFile } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';
import { promisify } from 'node:util';
import type { AgentResult, AgentTask, CodingAgent } from './agents.ts';
import { validTask } from './agents.ts';

const executeFile = promisify(execFile);

/** A deterministic acceptance check. The task is complete only when it passes, never because the agent says so. */
export type AgentCheck = { final_message: string } | { command: string[] };
/** priority: 'critical' fixes may use the reserve the governor keeps; everything else is 'normal' (the default). */
export type AgentSpec = AgentTask & { timeout_seconds: number; check: AgentCheck; priority?: 'critical' | 'normal' };
export type Dispatch = { agent: CodingAgent; binary: string; workRoot: string };
type Stopped = { stopped: 'timeout' | 'interrupted' };

export function validSpec(spec: AgentSpec) {
  const check = spec?.check as Record<string, unknown> | undefined;
  const finalMessage = check && Object.keys(check).length === 1 && typeof check.final_message === 'string' &&
    check.final_message.length > 0 && check.final_message.length <= 2_000;
  const command = check && Object.keys(check).length === 1 && Array.isArray(check.command) &&
    check.command.length > 0 && check.command.length <= 32 && isAbsolute(String(check.command[0])) &&
    check.command.every((part) => typeof part === 'string' && part.length > 0 && part.length <= 1_000);
  return validTask(spec) && Number.isSafeInteger(spec.timeout_seconds) && spec.timeout_seconds >= 10 &&
    spec.timeout_seconds <= 3_600 && Boolean(finalMessage || command) &&
    (spec.priority === undefined || spec.priority === 'critical' || spec.priority === 'normal');
}

/** The working directory must already exist inside the configured work root, after resolving links. */
export function insideWorkRoot(workdir: string, workRoot: string) {
  try {
    const root = realpathSync(workRoot);
    const resolved = realpathSync(workdir);
    return statSync(resolved).isDirectory() && resolved !== root && resolved.startsWith(root + sep);
  } catch {
    return false;
  }
}

/** Only what a signed-in CLI needs. Billing variables never pass, so a run cannot fall back to paid API use. */
export function agentEnvironment(agent: CodingAgent, source: NodeJS.ProcessEnv = process.env) {
  const env: Record<string, string> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
  for (const name of ['HOME', 'USER', 'LOGNAME', 'TMPDIR']) {
    if (source[name]) env[name] = source[name]!;
  }
  for (const name of agent.billingVariables) delete env[name];
  return env;
}

async function run(file: string, args: string[], cwd: string, env: Record<string, string>, timeoutMs: number,
  signal: AbortSignal) {
  // stdin is closed: the Codex CLI otherwise waits for more input before it starts the turn (P16-02).
  const child = executeFile(file, args, {
    cwd, env, signal, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, killSignal: 'SIGKILL',
  });
  child.child.stdin?.end();
  const closed = new Promise<void>((resolve) => child.child.once('close', () => resolve()));
  try {
    const { stdout } = await child;
    return { exitCode: 0, stdout };
  } catch (error) {
    const failure = error as { code?: string | number; killed?: boolean; stdout?: string };
    if (signal.aborted) return { stopped: 'interrupted' as const };
    if (failure.killed && failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { stopped: 'timeout' as const };
    return { exitCode: typeof failure.code === 'number' ? failure.code : null, stdout: failure.stdout ?? '' };
  } finally {
    await closed;
  }
}

/** One agent turn. Prompt text and output stay in memory; only the parsed result is returned. */
export async function runAgent(dispatch: Dispatch, spec: AgentSpec, signal: AbortSignal): Promise<AgentResult | Stopped> {
  if (!validSpec(spec) || !insideWorkRoot(spec.workdir, dispatch.workRoot)) return { kind: 'invalid_output', usage: null };
  const { file, args } = dispatch.agent.invocation(dispatch.binary, spec);
  const result = await run(file, args, spec.workdir, agentEnvironment(dispatch.agent), spec.timeout_seconds * 1000, signal);
  if ('stopped' in result) return { stopped: result.stopped! };
  return dispatch.agent.parse(result.stdout, result.exitCode);
}

/** Runs the task's deterministic check. A command check runs without a shell, in the working directory. */
export async function runCheck(spec: AgentSpec, finalMessage: string, signal: AbortSignal):
  Promise<{ passed: boolean; exitCode: number | null } | Stopped> {
  if ('final_message' in spec.check) {
    const passed = finalMessage.trim() === spec.check.final_message;
    return { passed, exitCode: passed ? 0 : 1 };
  }
  const [file, ...args] = spec.check.command;
  const env: Record<string, string> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
  for (const name of ['HOME', 'TMPDIR']) if (process.env[name]) env[name] = process.env[name]!;
  const result = await run(file, args, spec.workdir, env, 600_000, signal);
  if ('stopped' in result) return { stopped: result.stopped! };
  return { passed: result.exitCode === 0, exitCode: result.exitCode };
}
