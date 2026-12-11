import { Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseConfig, readCoreToken } from './config.ts';

const token = readCoreToken();
const actionDestinations = (process.env.EMPIRE_ACTION_DESTINATIONS ?? '').split(/\s+/).filter(Boolean);
const app = buildApp(new Pool({ ...databaseConfig(), max: 5 }), token, true, actionDestinations);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().catch((error: NodeJS.ErrnoException) => {
      app.log.error({ code: error.code }, 'Core shutdown failed');
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: '127.0.0.1', port: 4310 });
} catch (error) {
  await app.close();
  throw error;
}
