import { setTimeout as delay } from 'node:timers/promises';

const fixtures = ['success', 'cli_failure', 'failed_checks', 'usage_limit', 'timeout'] as const;
export type Fixture = typeof fixtures[number];

export function isFixture(value: string): value is Fixture {
  return fixtures.some((fixture) => fixture === value);
}

if (import.meta.main) {
  const [phase, fixture, runId] = process.argv.slice(2);
  if (!isFixture(fixture) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(runId)) {
    process.exitCode = 64;
  } else if (phase === 'run') {
    if (fixture === 'timeout') await delay(4_000);
    if (fixture === 'cli_failure') {
      console.log(JSON.stringify({ kind: 'cli_failure' }));
      process.exitCode = 1;
    } else if (fixture === 'usage_limit') {
      console.log(JSON.stringify({ kind: 'usage_limit' }));
      process.exitCode = 75;
    } else {
      console.log(JSON.stringify({ kind: 'completed', sessionId: runId }));
    }
  } else if (phase === 'verify') {
    const passed = fixture !== 'failed_checks';
    console.log(JSON.stringify({ kind: 'checks', passed }));
    process.exitCode = passed ? 0 : 1;
  } else {
    process.exitCode = 64;
  }
}
