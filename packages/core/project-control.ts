import type { Pool, PoolClient } from 'pg';

export async function inTransaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function supersedeProjectCommands(client: PoolClient, id: string, keep: string | null = null) {
  // Retain every original command and acknowledgement for review.
  await client.query(`
    UPDATE empire_core.project_commands SET superseded_at = clock_timestamp()
    WHERE project_id = $1 AND ($2::uuid IS NULL OR id <> $2) AND outcome IS NULL
      AND superseded_at IS NULL AND expires_at > clock_timestamp()
  `, [id, keep]);
}


export async function readEmergencyIncident(client: PoolClient, exclusive = false) {
  // Hold a shared lock through dispatch. Activating and clearing an incident take the exclusive lock.
  const { rows: [control] } = await client.query<{ incident_id: string | null }>(`
    SELECT incident_id FROM empire_core.sentinel_control WHERE singleton FOR ${exclusive ? 'UPDATE' : 'SHARE'}
  `);
  return control.incident_id;
}
