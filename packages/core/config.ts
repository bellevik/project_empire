import { readFileSync } from 'node:fs';
import type { ClientConfig } from 'pg';

export function databaseConfig(): ClientConfig {
  const password = readFileSync(
    process.env.EMPIRE_DB_PASSWORD_FILE ?? '.dev/postgres-password',
    'utf8',
  ).replace(/\r?\n$/, '');
  if (!password) throw new Error('The Empire database password file is empty');

  return {
    host: '127.0.0.1',
    port: 55432,
    database: 'empire_dev',
    user: 'empire_dev',
    password,
    ssl: false,
    connectionTimeoutMillis: 2_000,
    statement_timeout: 5_000,
  };
}

export function readCoreToken(): string {
  const token = readFileSync(
    process.env.EMPIRE_CORE_TOKEN_FILE ?? '.dev/core-token',
    'utf8',
  ).trim();
  if (!/^[0-9a-f]{64}$/.test(token)) {
    throw new Error('The Core token file must contain a 32-byte lowercase hex token');
  }
  return token;
}
