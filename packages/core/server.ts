import { Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig, readCoreToken } from './config.ts';
import { buildMobileApp } from './mobile.ts';

const token = readCoreToken();
const actionDestinations = (process.env.EMPIRE_ACTION_DESTINATIONS ?? '').split(/\s+/).filter(Boolean);
const pool = new Pool({ ...databaseConfig(), max: 5 });
const app = buildApp(pool, token, true, actionDestinations);
const mobile = process.env.EMPIRE_MOBILE_ENABLED === '1' ? buildMobileApp(app, pool, Date.now, true, actionDestinations) : undefined;

async function close() {
  try {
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
} catch (error) {
  await close();
  throw error;
}
