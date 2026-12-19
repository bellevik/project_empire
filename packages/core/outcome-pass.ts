// Runs one verified-outcome collection and drift review pass now, as Core does every hour (IG07).
import { Pool } from 'pg';
import { databaseConfig } from './config.ts';
import { researchOutcomes, runOutcomePass } from './intelligence-outcomes.ts';

const pool = new Pool({ ...databaseConfig(), max: 2 });
try {
  const result = await runOutcomePass(pool,
    { research: researchOutcomes(process.env.EMPIRE_RESEARCH_DB ?? '.dev/research.sqlite3') });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await pool.end();
}
