import { isAbsolute } from 'node:path';

/**
 * The remote coding agent behind the 'remote-agent' routing tier. Each adapter turns a task into one
 * non-interactive CLI invocation and reads that CLI's documented JSON events back into one shared result.
 * Adding another agent means adding one adapter here; the scheduler, governor and checks stay unchanged.
 */
export type AgentId = 'codex' | 'claude';
export type Sandbox = 'read_only' | 'workspace_write';
/** web: the agent may search and read public web pages. Only research collection (P09-04) and invention (P12-02) may. */
export type AgentTask = { prompt: string; workdir: string; sandbox: Sandbox; web?: boolean };
export type AgentUsage = { input_tokens: number; cached_input_tokens: number; output_tokens: number };
export type AgentResult =
  | { kind: 'completed'; sessionId: string; finalMessage: string; usage: AgentUsage | null }
  | { kind: 'usage_limit' | 'cli_failure' | 'invalid_output'; usage: AgentUsage | null };
export type Invocation = { file: string; args: string[] };

export type CodingAgent = {
  id: AgentId;
  /** Environment variables that would switch the CLI to paid API billing. They are never passed on. */
  billingVariables: readonly string[];
  invocation(binary: string, task: AgentTask): Invocation;
  parse(stdout: string, exitCode: number | null): AgentResult;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Matched against the CLI's own error text, which is the only limit signal either CLI documents for scripts.
const limitText = /usage limit|rate limit|limit reached|quota/i;

function events(stdout: string) {
  const parsed: Record<string, unknown>[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed.push(value as Record<string, unknown>);
      else return undefined;
    } catch {
      return undefined;
    }
  }
  return parsed;
}

const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null);
const record = (value: unknown) =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined);

function usageOf(input: unknown, cached: unknown, output: unknown): AgentUsage | null {
  const [a, b, c] = [count(input), count(cached ?? 0), count(output)];
  return a === null || b === null || c === null ? null : { input_tokens: a, cached_input_tokens: b, output_tokens: c };
}

/** A prompt is one argument. It may not look like a flag, and control characters other than newlines are refused. */
export function validTask(task: AgentTask) {
  return typeof task.prompt === 'string' && task.prompt.length > 0 && task.prompt.length <= 16_000 &&
    !task.prompt.startsWith('-') && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(task.prompt) &&
    typeof task.workdir === 'string' && isAbsolute(task.workdir) && ['read_only', 'workspace_write'].includes(task.sandbox) &&
    (task.web === undefined || typeof task.web === 'boolean');
}

/** OpenAI Codex CLI, `codex exec --json`. Verified with 0.179.0-alpha.5.1 on 18 December 2026 (P16-02). */
export const codex: CodingAgent = {
  id: 'codex',
  billingVariables: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  invocation(binary, task) {
    return {
      file: binary,
      args: ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
        '--sandbox', task.sandbox === 'read_only' ? 'read-only' : 'workspace-write', '-C', task.workdir,
        // Web search is a model-side tool; the sandbox still keeps commands off the network. Listed in
        // `codex exec --help` for 0.180.0-alpha.5.1 (30 December 2026).
        ...(task.web ? ['--web-search', 'live'] : []), task.prompt],
    };
  },
  parse(stdout, exitCode) {
    const list = events(stdout);
    if (!list) return { kind: 'invalid_output', usage: null };
    let sessionId: string | undefined;
    let finalMessage: string | undefined;
    let usage: AgentUsage | null = null;
    let failure: string | undefined;
    let completed = false;
    for (const event of list) {
      const item = record(event.item);
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') sessionId = event.thread_id;
      else if (event.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') {
        finalMessage = item.text;
      } else if (event.type === 'turn.completed') {
        completed = true;
        const reported = record(event.usage);
        usage = reported ? usageOf(reported.input_tokens, reported.cached_input_tokens, reported.output_tokens) : null;
      } else if (event.type === 'turn.failed' || event.type === 'error') {
        const error = record(event.error);
        failure = String(error?.message ?? event.message ?? 'failed');
      }
    }
    if (failure !== undefined) return { kind: limitText.test(failure) ? 'usage_limit' : 'cli_failure', usage };
    if (exitCode !== 0) return { kind: 'cli_failure', usage };
    if (completed && sessionId && uuid.test(sessionId) && finalMessage !== undefined) {
      return { kind: 'completed', sessionId, finalMessage, usage };
    }
    return { kind: 'invalid_output', usage };
  },
};

/**
 * Anthropic Claude Code, `claude -p --output-format stream-json`. Flags checked against `claude --help` for
 * 2.1.348 on 18 December 2026. No real Claude task has run yet; the event format follows the documented
 * stream-json result message and needs one owner-approved harmless run before Claude is selected.
 */
export const claude: CodingAgent = {
  id: 'claude',
  billingVariables: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'],
  invocation(binary, task) {
    // --restricted ignores user, project and local settings, removes the code-running tools and confines the file
    // tools; --permission-prompts none denies anything that would ask. Like Codex, unattended runs fail closed.
    // --restricted removes WebFetch unless --tools names it (`claude --help`, 2.1.355).
    const tools = (task.sandbox === 'read_only' ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write') +
      (task.web ? ',WebSearch,WebFetch' : '');
    return {
      file: binary,
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--restricted',
        '--strict-mcp-config', '--disable-slash-commands', '--permission-prompts', 'none',
        '--permission-mode', task.sandbox === 'read_only' ? 'dontAsk' : 'acceptEdits', '--tools', tools,
        '--', task.prompt],
    };
  },
  parse(stdout, exitCode) {
    const list = events(stdout);
    if (!list) return { kind: 'invalid_output', usage: null };
    const result = list.findLast((event) => event.type === 'result');
    if (!result) return { kind: exitCode === 0 ? 'invalid_output' : 'cli_failure', usage: null };
    const reported = record(result.usage);
    const usage = reported
      ? usageOf(reported.input_tokens, reported.cache_read_input_tokens, reported.output_tokens) : null;
    const text = typeof result.result === 'string' ? result.result : '';
    if (result.is_error === true || result.subtype !== 'success') {
      return { kind: limitText.test(text) ? 'usage_limit' : 'cli_failure', usage };
    }
    if (exitCode !== 0) return { kind: 'cli_failure', usage };
    const sessionId = result.session_id;
    if (typeof sessionId === 'string' && uuid.test(sessionId)) return { kind: 'completed', sessionId, finalMessage: text, usage };
    return { kind: 'invalid_output', usage };
  },
};

const agents: Record<AgentId, CodingAgent> = { codex, claude };

/**
 * The configured agent. EMPIRE_AGENT picks the adapter (default codex, the approved path) and EMPIRE_AGENT_BIN
 * its absolute CLI path. Selecting an agent does not authorize dispatch; see EMPIRE_AGENT_DISPATCH in the runner.
 */
export function configuredAgent(env: NodeJS.ProcessEnv = process.env) {
  const id = env.EMPIRE_AGENT ?? 'codex';
  if (id !== 'codex' && id !== 'claude') throw new Error('EMPIRE_AGENT must be codex or claude');
  const binary = env.EMPIRE_AGENT_BIN ??
    (id === 'codex' ? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' : undefined);
  if (!binary || !isAbsolute(binary)) throw new Error('EMPIRE_AGENT_BIN must be an absolute path to the agent CLI');
  return { agent: agents[id], binary };
}
