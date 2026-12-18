import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { databaseConfig } from '../core/config.ts';
import { isFixture } from './fake-cli.ts';
import { configuredAgent } from './agents.ts';
import type { Dispatch } from './agent-run.ts';
import { readPace, recordSnapshot, zonedTime } from './governor.ts';
import { runNextMockTask } from './runner.ts';
import { cancelMockTask, enqueueMockTask, inspectMockTask, resumeMockScheduler } from './store.ts';

const [command, id, fixture, ...dependencies] = process.argv.slice(2);
const pool = new Pool({ ...databaseConfig(), max: 2 });
const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());

function print(result: unknown) {
  console.log(JSON.stringify(result ?? null));
}

// Real agent turns run only when the owner starts the runner with EMPIRE_AGENT_DISPATCH=1.
function dispatch(): Dispatch | undefined {
  if (process.env.EMPIRE_AGENT_DISPATCH !== '1') return undefined;
  const { agent, binary } = configuredAgent();
  const workRoot = process.env.EMPIRE_AGENT_WORKROOT ?? join(homedir(), 'Library/Application Support/Empire/agent-work');
  return { agent, binary, workRoot };
}

try {
  if (command === 'enqueue' && id && fixture && isFixture(fixture)) {
    print(await enqueueMockTask(pool, { id, fixture, dependencies, taskType: 'implementation.complex', manualAgent: true }));
  } else if (command === 'enqueue-agent' && id && fixture) {
    // The second argument is a JSON file with prompt, workdir, sandbox, timeout_seconds and check.
    const agent = JSON.parse(readFileSync(fixture, 'utf8'));
    print(await enqueueMockTask(pool, { id, agent, dependencies, taskType: 'implementation.complex', manualAgent: true }));
  } else if (command === 'usage' && (id === 'codex' || id === 'claude') && fixture === undefined) {
    print(await readPace(pool, id));
  } else if (command === 'usage' && (id === 'codex' || id === 'claude') &&
      (fixture === 'five_hour' || fixture === 'weekly') && dependencies.length === 2) {
    // usage <agent> <five_hour|weekly> <percent used> <reset, e.g. 2026-12-23T05:00 Stockholm time>
    const [used, resets] = dependencies;
    await recordSnapshot(pool, id, fixture, Number(used), zonedTime(resets));
    print(await readPace(pool, id));
  } else if (command === 'status' && id && fixture === undefined) {
    print(await inspectMockTask(pool, id));
  } else if (command === 'cancel' && id && fixture === undefined) {
    print(await cancelMockTask(pool, id));
  } else if (command === 'resume' && id === undefined) {
    print({ resumed: await resumeMockScheduler(pool) });
  } else if (command === 'tick' && id === undefined) {
    print(await runNextMockTask(pool, stop.signal, dispatch()));
  } else if (command === 'run' && id === undefined) {
    const configured = dispatch();
    while (!stop.signal.aborted) {
      const run = await runNextMockTask(pool, stop.signal, configured);
      if (run) print(run);
      else await delay(250, undefined, { signal: stop.signal });
    }
  } else {
    throw new Error('Use enqueue <id> <fixture> [dependencies...], enqueue-agent <id> <spec.json> [dependencies...], ' +
      'usage <codex|claude> [<five_hour|weekly> <percent used> <reset YYYY-MM-DDTHH:MM>], ' +
      'status <id>, cancel <id>, resume, tick, or run');
  }
} catch (error) {
  if (!stop.signal.aborted || (error as Error).name !== 'AbortError') {
    console.error((error as NodeJS.ErrnoException).code ?? (error as Error).message);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
