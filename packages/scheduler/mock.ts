import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { databaseConfig } from '../core/config.ts';
import { isFixture } from './fake-cli.ts';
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

try {
  if (command === 'enqueue' && id && fixture && isFixture(fixture)) {
    print(await enqueueMockTask(pool, { id, fixture, dependencies, taskType: 'implementation.complex', manualCodex: true }));
  } else if (command === 'status' && id && fixture === undefined) {
    print(await inspectMockTask(pool, id));
  } else if (command === 'cancel' && id && fixture === undefined) {
    print(await cancelMockTask(pool, id));
  } else if (command === 'resume' && id === undefined) {
    print({ resumed: await resumeMockScheduler(pool) });
  } else if (command === 'tick' && id === undefined) {
    print(await runNextMockTask(pool, stop.signal));
  } else if (command === 'run' && id === undefined) {
    while (!stop.signal.aborted) {
      const run = await runNextMockTask(pool, stop.signal);
      if (run) print(run);
      else await delay(250, undefined, { signal: stop.signal });
    }
  } else {
    throw new Error('Use enqueue <id> <fixture> [dependencies...], status <id>, cancel <id>, resume, tick, or run');
  }
} catch (error) {
  if (!stop.signal.aborted || (error as Error).name !== 'AbortError') {
    console.error((error as NodeJS.ErrnoException).code ?? (error as Error).message);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
