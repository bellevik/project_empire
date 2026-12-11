import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';
import type { ClientConfig } from 'pg';
import { databaseConfig } from './config.ts';

export async function migrate(
  config: ClientConfig,
  directory = new URL('./migrations/', import.meta.url),
): Promise<string[]> {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  if (files.length === 0 || files.some((name) => !/^\d{4}-[a-z0-9-]+\.sql$/.test(name))) {
    throw new Error('Expected numbered SQL migrations');
  }
  if (new Set(files.map((name) => name.slice(0, 4))).size !== files.length) {
    throw new Error('Migration numbers must be unique');
  }
  const migrations = await Promise.all(files.map(async (name) => {
    const sql = await readFile(new URL(name, directory), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    return { name, sql, checksum };
  }));

  const client = new Client(config);
  try {
    await client.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1832583100, 1)');
    await client.query('CREATE SCHEMA IF NOT EXISTS empire_core');
    await client.query(`
      CREATE TABLE IF NOT EXISTS empire_core.schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM empire_core.schema_migrations ORDER BY name COLLATE "C"',
    );
    for (const [index, applied] of rows.entries()) {
      const expected = migrations[index];
      if (applied.name !== expected?.name || applied.checksum !== expected.checksum) {
        throw new Error(`Migration history differs at ${applied.name}`);
      }
    }

    const pending = migrations.slice(rows.length);
    for (const { name, sql, checksum } of pending) {
      await client.query(sql);
      await client.query(
        'INSERT INTO empire_core.schema_migrations (name, checksum) VALUES ($1, $2)',
        [name, checksum],
      );
    }
    await client.query('COMMIT');
    return pending.map(({ name }) => name);
  } finally {
    // Disconnecting rolls back any open transaction and releases the migration lock.
    await client.end();
  }
}

if (import.meta.main) {
  const applied = await migrate(databaseConfig());
  console.log(applied.length ? `Applied ${applied.join(', ')}` : 'Core migrations are current');
}
