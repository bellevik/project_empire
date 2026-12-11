import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { databaseConfig } from './config.ts';
import { processNextJob } from './jobs.ts';

const pool = new Pool({ ...databaseConfig(), max: 1 });
const controller = new AbortController();
const { signal } = controller;
const stop = () => controller.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

pool.on('error', (error: NodeJS.ErrnoException) => {
  console.error(JSON.stringify({ component: 'core-worker', event: 'idle_connection_failed', code: error.code }));
});

try {
  while (!signal.aborted) {
    const result = await processNextJob(pool);
    if (result) {
      console.log(JSON.stringify({ component: 'core-worker', ...result }));
    } else {
      await delay(1_000, undefined, { signal });
    }
  }
} catch (error) {
  if (!signal.aborted || (error as Error).name !== 'AbortError') {
    console.error(JSON.stringify({
      component: 'core-worker', event: 'worker_failed', code: (error as NodeJS.ErrnoException).code,
    }));
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
