import { Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig, readCoreToken } from './config.ts';
import { buildMobileApp } from './mobile.ts';
import { apnsSender, loadApnsKey } from './push.ts';
import { startNotifier } from './push-policy.ts';

const token = readCoreToken();
const actionDestinations = (process.env.EMPIRE_ACTION_DESTINATIONS ?? '').split(/\s+/).filter(Boolean);
const pool = new Pool({ ...databaseConfig(), max: 5 });
const app = buildApp(pool, token, true, actionDestinations);
// Push needs the mobile listener: the phone registers through it.
const push = process.env.EMPIRE_MOBILE_ENABLED === '1' && process.env.EMPIRE_PUSH_ENABLED === '1'
  ? apnsSender(loadApnsKey(process.env.EMPIRE_APNS_DIRECTORY)) : undefined;
const mobile = process.env.EMPIRE_MOBILE_ENABLED === '1'
  ? buildMobileApp(app, pool, { logging: true, destinations: actionDestinations, push }) : undefined;

let stopNotifier: (() => void) | undefined;

async function close() {
  try {
    stopNotifier?.();
    push?.close();
    await mobile?.close();
  } finally {
    await app.close();
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void close().catch((error: NodeJS.ErrnoException) => {
      app.log.error({ code: error.code }, 'Core shutdown failed');
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: '127.0.0.1', port: 4310 });
  await mobile?.listen({ host: '127.0.0.1', port: 4311 });
  // The owner's push policy decides what is sent and when. Core is the only process that sends.
  if (push) stopNotifier = startNotifier(pool, push, (fields) => app.log.info(fields, 'Push policy'));
} catch (error) {
  await close();
  throw error;
}
