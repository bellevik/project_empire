import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';

type Schemas = components['schemas'];
type EntryInput = Schemas['LedgerEntryInput'];
type ReversalInput = Schemas['LedgerReversalInput'];
type EntryRow = Omit<Schemas['LedgerEntry'], 'recorded_at'> & { recorded_at: Date };
type EntryPath = { entryId: string };

const { LedgerEntryInput, LedgerReversalInput } = contract.components.schemas;
const path = '/v1/ledger/entries';
const entryParams = {
  type: 'object', required: ['entryId'], properties: { entryId: LedgerEntryInput.properties.entry_id },
};
const fields = `
  entry_id, project_id, category, amount_minor::text, currency,
  to_char(recognized_on, 'YYYY-MM-DD') AS recognized_on,
  to_char(settled_on, 'YYYY-MM-DD') AS settled_on,
  source_system, source_reference,
  CASE WHEN fx_rate IS NOT NULL THEN jsonb_build_object(
    'rate', trim_scale(fx_rate)::text, 'rate_date', to_char(fx_rate_date, 'YYYY-MM-DD'),
    'source_reference', fx_source
  ) END AS fx,
  amount_sek_minor::text, reverses_entry_id, recorded_at, simulated
`;

function presentEntry({ simulated, ...entry }: EntryRow) {
  return simulated ? { ...entry, simulated } : entry;
}

async function findEntry(pool: Pool, entryId: string) {
  const { rows: [entry] } = await pool.query<EntryRow>(`
    SELECT ${fields} FROM empire_core.ledger_entries WHERE entry_id = $1
  `, [entryId]);
  return entry;
}

async function appendEntry(pool: Pool, select: string, values: Array<string | boolean | null>) {
  const { rows: [entry] } = await pool.query<EntryRow>(`
    WITH recorded AS (
      INSERT INTO empire_core.ledger_entries (
        entry_id, recognized_on, settled_on, source_system, source_reference,
        project_id, category, amount_minor, currency, fx_rate, fx_rate_date, fx_source, reverses_entry_id, simulated
      )
      ${select}
      ON CONFLICT DO NOTHING
      RETURNING *
    ), audited AS (
      INSERT INTO empire_core.audit_events (action, project_id, actor, ledger_entry_id, provenance)
      SELECT 'ledger.entry.recorded', project_id, 'local-operator', entry_id, 'core-ledger' FROM recorded
    )
    SELECT ${fields} FROM recorded
  `, values);
  return entry;
}

function evidenceValues(input: ReversalInput) {
  return [input.entry_id, input.recognized_on, input.settled_on, input.source_system, input.source_reference];
}

function isTreasurySourceConflict(error: unknown) {
  return (error as { constraint?: string }).constraint === 'treasury_withdrawal_source';
}

export function registerLedgerRoutes(app: FastifyInstance, pool: Pool) {
  app.post<{ Body: EntryInput }>(path, { schema: { body: LedgerEntryInput } }, async (request, reply) => {
    const body = request.body;
    if ((body.currency === 'SEK') !== (body.fx === null)) {
      return reply.code(400).send({ error: 'invalid_ledger_fx' });
    }

    let created: EntryRow | undefined;
    try {
      created = await appendEntry(pool, 'SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL, $13', [
        ...evidenceValues(body), body.project_id, body.category, body.amount_minor, body.currency,
        body.fx?.rate ?? null, body.fx?.rate_date ?? null, body.fx?.source_reference ?? null, body.simulated ?? false,
      ]);
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string };
      if (isTreasurySourceConflict(error)) return reply.code(409).send({ error: 'ledger_entry_conflict' });
      if (code === '23503' && constraint === 'ledger_entries_project_id_fkey') {
        return reply.code(404).send({ error: 'project_not_found' });
      }
      if (code === '22003' || (code === '23514' &&
        (constraint === 'ledger_entries_amount_minor_check' || constraint === 'ledger_entries_amount_sek_minor_check'))) {
        return reply.code(400).send({ error: 'ledger_amount_out_of_range' });
      }
      throw error;
    }
    if (created) return reply.code(201).send(presentEntry(created));

    // A competing insert can win ON CONFLICT. Read it after its commit.
    const existing = await findEntry(pool, body.entry_id);
    if (existing) {
      const { amount_sek_minor, reverses_entry_id, recorded_at, ...stored } = existing;
      if (reverses_entry_id === null && isDeepStrictEqual(stored, { ...body, simulated: body.simulated ?? false })) {
        return presentEntry(existing);
      }
    }
    return reply.code(409).send({ error: 'ledger_entry_conflict' });
  });

  app.get<{ Params: EntryPath }>(`${path}/:entryId`, { schema: { params: entryParams } }, async (request, reply) => {
    const entry = await findEntry(pool, request.params.entryId);
    return entry ? presentEntry(entry) : reply.code(404).send({ error: 'ledger_entry_not_found' });
  });

  app.post<{ Params: EntryPath; Body: ReversalInput }>(`${path}/:entryId/reversals`, {
    schema: { params: entryParams, body: LedgerReversalInput },
  }, async (request, reply) => {
    const originalId = request.params.entryId;
    const { body } = request;
    let created: EntryRow | undefined;
    try {
      created = await appendEntry(pool, `
        SELECT $1, $2, $3, $4, $5, project_id, category, -amount_minor,
          currency, fx_rate, fx_rate_date, fx_source, entry_id, simulated
        FROM empire_core.ledger_entries
        WHERE entry_id = $6 AND reverses_entry_id IS NULL
      `, [...evidenceValues(body), originalId]);
    } catch (error) {
      if (isTreasurySourceConflict(error)) return reply.code(409).send({ error: 'ledger_reversal_conflict' });
      throw error;
    }
    if (created) return reply.code(201).send(presentEntry(created));

    const existing = await findEntry(pool, body.entry_id);
    if (existing?.reverses_entry_id === originalId && isDeepStrictEqual(evidenceValues(existing), evidenceValues(body))) {
      return presentEntry(existing);
    }
    if (!await findEntry(pool, originalId)) return reply.code(404).send({ error: 'ledger_entry_not_found' });
    return reply.code(409).send({ error: 'ledger_reversal_conflict' });
  });
}
