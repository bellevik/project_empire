import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import contract from '../../docs/contracts/core.openapi.json' with { type: 'json' };
import type { components } from '../project-sdk/schema.ts';
import { defaultSubscriptionSekMinor, realizedProfitCategories, subscriptionCharge } from './ledger-profit.ts';
import { listTreasuryGoals, recordTreasuryFundedNotices } from './treasury-goals.ts';

type Schemas = components['schemas'];
type EvidenceInput = Schemas['TreasuryEvidenceInput'];
type Evidence = Schemas['TreasuryEvidence'];
type Availability = Schemas['TreasuryAvailability'];
type TreasuryData = {
  as_of: string;
  evidence: Evidence | null;
  evidence_current: boolean;
  cash_review_required: boolean;
  unreconciled_entries: number;
  gross_revenue: string;
  realized_profit: string;
  eligible_profit: string;
  tax_paid: string;
  withdrawals: string;
  unreviewed_cash_outflow: string;
  subscriptions: Array<{ booked_delta: string | null; eligible_delta: string | null; configured: string }>;
};

const stockholmToday = "(transaction_timestamp() AT TIME ZONE 'Europe/Stockholm')::date";
const stockholmMonth = `date_trunc('month', ${stockholmToday}::timestamp)::date`;
const schemas = contract.components.schemas;
const maxMoney = 9223372036854775807n;

async function treasuryTransaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>, readOnly = false) {
  const client = await pool.connect();
  try {
    await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    if (!readOnly) {
      // Serialize all Treasury writes and keep the journal snapshot stable through the decision.
      await client.query('SELECT pg_advisory_xact_lock(4310, 608)');
      await client.query(`
        LOCK TABLE empire_core.ledger_entries, empire_core.ledger_reconciliations,
          empire_core.ledger_month_closes, empire_core.ledger_reporting_policies IN SHARE MODE
      `);
    }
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
const evidenceFields = `
  evidence_id, actor, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded_at,
  CASE WHEN eligible_liquid_cash_sek_minor IS NOT NULL THEN jsonb_build_object(
    'eligible_liquid_cash_sek_minor', eligible_liquid_cash_sek_minor::text,
    'outstanding_obligations_sek_minor', outstanding_obligations_sek_minor::text,
    'protected_operating_reserves_sek_minor', protected_operating_reserves_sek_minor::text,
    'evidence_reference', cash_evidence_reference
  ) END AS cash,
  CASE WHEN tax_status IS NOT NULL THEN jsonb_build_object(
    'status', tax_status, 'total_tax_sek_minor', total_tax_sek_minor::text, 'evidence_reference', tax_evidence_reference
  ) END AS tax
`;
const journalState = `
  SELECT ${stockholmToday} AS today, ${stockholmMonth} AS month, count(*) AS entry_count,
    coalesce(sum(reconciliation.review_count), 0)::bigint AS review_count,
    (SELECT count(*) FROM empire_core.ledger_month_closes) AS close_count,
    count(*) FILTER (WHERE recognized_on <= ${stockholmToday}) AS recognized_count,
    count(*) FILTER (WHERE settled_on <= ${stockholmToday}) AS settled_count,
    (count(*) FILTER (WHERE reconciliation.entry_id IS NULL
      AND (recognized_on <= ${stockholmToday} OR settled_on <= ${stockholmToday})))::integer AS unreconciled_entries
  FROM empire_core.financial_ledger_entries
  LEFT JOIN empire_core.ledger_effective_reconciliations AS reconciliation USING (entry_id)
`;

async function loadTreasuryData(db: Pool | PoolClient) {
  const { rows: [data] } = await db.query<TreasuryData>(`
    WITH state AS (${journalState}), entries AS (
      SELECT entry.*, state.today, review.statement_match,
        (entry.amount_minor < 0 OR original.entry_id IS NULL OR original.recognized_on <= state.today)
        AND (coalesce(original.amount_minor, entry.amount_minor) < 0
          OR (entry.category <> 'gambling_pl' AND source_review.statement_match
              AND coalesce(original.settled_on, entry.settled_on) <= state.today)) AS eligible
      FROM empire_core.financial_ledger_entries AS entry
      LEFT JOIN empire_core.financial_ledger_entries AS original ON original.entry_id = entry.reverses_entry_id
      LEFT JOIN empire_core.ledger_effective_reconciliations AS review ON review.entry_id = entry.entry_id
      LEFT JOIN empire_core.ledger_effective_reconciliations AS source_review
        ON source_review.entry_id = coalesce(entry.reverses_entry_id, entry.entry_id)
      CROSS JOIN state
    ), portfolio AS (
      SELECT min(least(recognized_on, settled_on)) FILTER (
          WHERE recognized_on <= today OR settled_on <= today
        ) AS first_entry_date,
        coalesce(sum(amount_sek_minor) FILTER (
          WHERE recognized_on <= today AND category = 'revenue'
        ), 0)::text AS gross_revenue,
        coalesce(sum(amount_sek_minor) FILTER (
          WHERE recognized_on <= today AND category IN (${realizedProfitCategories})
        ), 0)::text AS realized_profit,
        coalesce(sum(amount_sek_minor) FILTER (
          WHERE recognized_on <= today AND category IN (${realizedProfitCategories}) AND eligible
        ), 0)::text AS eligible_profit,
        coalesce(-sum(amount_sek_minor) FILTER (
          WHERE category = 'tax' AND settled_on <= today AND statement_match
        ), 0)::text AS tax_paid,
        coalesce(-sum(amount_sek_minor) FILTER (
          WHERE category = 'withdrawal' AND recognized_on <= today
        ), 0)::text AS journal_withdrawals
      FROM entries
    ), periods AS (
      SELECT generate_series(
        date_trunc('month', least(state.month, portfolio.first_entry_date,
          (SELECT min(month) FROM empire_core.ledger_month_closes))::timestamp),
        state.month::timestamp, interval '1 month'
      )::date AS month
      FROM state CROSS JOIN portfolio
    ), booked AS (
      SELECT date_trunc('month', recognized_on::timestamp)::date AS month,
        sum(amount_sek_minor)::text AS booked_delta, (sum(amount_sek_minor) FILTER (WHERE eligible))::text AS eligible_delta
      FROM entries WHERE category = 'ai_subscription' AND recognized_on <= today
      GROUP BY 1
    ), subscription AS (
      SELECT booked_delta, eligible_delta, coalesce(policy.subscription_sek_minor::text, $1) AS configured
      FROM periods LEFT JOIN booked USING (month)
      LEFT JOIN LATERAL (
        SELECT subscription_sek_minor FROM empire_core.ledger_reporting_policies
        WHERE effective_month <= periods.month ORDER BY effective_month DESC LIMIT 1
      ) AS policy ON true
    ), evidence AS (
      SELECT to_jsonb(saved) AS record, reconciliation_month, journal_entry_count, journal_review_count,
        ledger_close_count, recognized_entry_count, settled_entry_count, withdrawal_revision
      FROM empire_core.treasury_evidence
      CROSS JOIN LATERAL (SELECT ${evidenceFields}) AS saved
      ORDER BY revision DESC LIMIT 1
    ), movements AS (
      SELECT coalesce(sum(CASE WHEN movement.reverses_withdrawal_id IS NULL
          THEN movement.amount_sek_minor ELSE -movement.amount_sek_minor END), 0) AS withdrawn,
        coalesce(sum(CASE WHEN movement.reverses_withdrawal_id IS NULL
          THEN movement.amount_sek_minor ELSE -movement.amount_sek_minor END) FILTER (
            WHERE movement.revision > evidence.withdrawal_revision
          ), 0)::text AS cash_outflow,
        coalesce(bool_or(movement.revision > evidence.withdrawal_revision
          AND original.revision <= evidence.withdrawal_revision), false) AS needs_cash_review
      FROM empire_core.treasury_withdrawals AS movement
      LEFT JOIN empire_core.treasury_withdrawals AS original
        ON original.withdrawal_id = movement.reverses_withdrawal_id
      LEFT JOIN evidence ON true
    )
    SELECT to_char(state.today, 'YYYY-MM-DD') AS as_of, portfolio.*, state.unreconciled_entries,
      evidence.record AS evidence, movements.cash_outflow AS unreviewed_cash_outflow,
      movements.needs_cash_review AS cash_review_required,
      (portfolio.journal_withdrawals::numeric + movements.withdrawn)::text AS withdrawals,
      coalesce(evidence.reconciliation_month = state.month AND evidence.journal_entry_count = state.entry_count
        AND evidence.journal_review_count = state.review_count AND evidence.ledger_close_count = state.close_count
        AND evidence.recognized_entry_count = state.recognized_count
        AND evidence.settled_entry_count = state.settled_count, false) AS evidence_current,
      (SELECT jsonb_agg(subscription) FROM subscription) AS subscriptions
    FROM state CROSS JOIN portfolio CROSS JOIN movements LEFT JOIN evidence ON true
  `, [defaultSubscriptionSekMinor]);
  return data;
}

function nonnegative(value: bigint) {
  return value > 0n ? value : 0n;
}

function calculateAvailability(data: TreasuryData): Availability {
  const cash = data.evidence?.cash;
  const tax = data.evidence?.tax;
  const cashStatus = !cash ? 'missing' : data.evidence_current && !data.cash_review_required ? 'current' : 'stale';
  const taxStatus = !tax ? 'missing' : data.evidence_current ? 'current' : 'stale';
  const blockers: Availability['blockers'] = [];
  if (!cash) blockers.push('cash_evidence_missing');
  if (!tax) blockers.push('tax_evidence_missing');
  if (cashStatus === 'stale' || taxStatus === 'stale') blockers.push('evidence_stale');
  if (data.unreconciled_entries > 0) blockers.push('journal_reconciliation_incomplete');

  const subscriptions = data.subscriptions.reduce(
    (total, { booked_delta, configured }) => total + subscriptionCharge(booked_delta, configured), 0n,
  );
  const eligibleSubscriptions = data.subscriptions.reduce(
    (total, { eligible_delta, configured }) => total + subscriptionCharge(eligible_delta, configured), 0n,
  );
  const eligible = BigInt(data.eligible_profit) - eligibleSubscriptions;
  const withdrawals = nonnegative(BigInt(data.withdrawals));
  const paidTax = nonnegative(BigInt(data.tax_paid));
  let taxProvision: bigint | null = null;
  let unpaidTax: bigint | null = null;
  let afterTax: bigint | null = null;
  let profitHeadroom: bigint | null = null;
  let cashHeadroom: bigint | null = null;
  let available: bigint | null = null;
  if (tax && data.evidence_current) {
    const assessedTax = BigInt(tax.total_tax_sek_minor);
    unpaidTax = nonnegative(assessedTax - paidTax);
    taxProvision = paidTax + unpaidTax;
    afterTax = eligible - taxProvision;
    if (cash && blockers.length === 0) {
      const reserves = BigInt(cash.protected_operating_reserves_sek_minor);
      profitHeadroom = afterTax - withdrawals - reserves;
      cashHeadroom =
        BigInt(cash.eligible_liquid_cash_sek_minor) - BigInt(data.unreviewed_cash_outflow)
        - BigInt(cash.outstanding_obligations_sek_minor) - unpaidTax - reserves;
      available = nonnegative(profitHeadroom < cashHeadroom ? profitHeadroom : cashHeadroom);
    }
  }
  return {
    as_of: data.as_of,
    evidence: data.evidence,
    cash_evidence_status: cashStatus,
    tax_evidence_status: taxStatus,
    blockers,
    unreconciled_journal_entries: data.unreconciled_entries,
    gross_revenue_sek_minor: data.gross_revenue,
    realized_profit_before_subscription_sek_minor: data.realized_profit,
    subscription_sek_minor: String(subscriptions),
    realized_profit_after_subscription_sek_minor: String(BigInt(data.realized_profit) - subscriptions),
    eligible_realized_profit_sek_minor: String(eligible),
    tax_paid_sek_minor: String(paidTax),
    tax_provision_sek_minor: taxProvision?.toString() ?? null,
    unpaid_tax_sek_minor: unpaidTax?.toString() ?? null,
    eligible_after_tax_profit_sek_minor: afterTax?.toString() ?? null,
    cumulative_withdrawals_sek_minor: String(withdrawals),
    profit_headroom_sek_minor: profitHeadroom?.toString() ?? null,
    cash_headroom_sek_minor: cashHeadroom?.toString() ?? null,
    available_for_withdrawal_sek_minor: available?.toString() ?? null,
  };
}

export function registerTreasuryRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/v1/treasury/availability', async (_request, reply) => {
    return reply.header('Cache-Control', 'no-store').send(calculateAvailability(await loadTreasuryData(pool)));
  });

  app.post<{ Body: EvidenceInput }>('/v1/treasury/evidence', {
    schema: { body: contract.components.schemas.TreasuryEvidenceInput },
  }, async (request, reply) => {
    const { evidence_id, cash, tax } = request.body;
    const amounts = [cash?.eligible_liquid_cash_sek_minor, cash?.outstanding_obligations_sek_minor,
      cash?.protected_operating_reserves_sek_minor, tax?.total_tax_sek_minor];
    if (amounts.some((amount) => amount !== undefined && BigInt(amount) > maxMoney)) {
      return reply.code(400).send({ error: 'treasury_amount_out_of_range' });
    }
    reply.header('Cache-Control', 'no-store');
    return treasuryTransaction(pool, async (client) => {
      const { rows: [recorded] } = await client.query<Evidence>(`
        WITH state AS (${journalState}), recorded AS (
          INSERT INTO empire_core.treasury_evidence (
            evidence_id, reconciliation_month, journal_entry_count, journal_review_count, ledger_close_count,
            recognized_entry_count, settled_entry_count, eligible_liquid_cash_sek_minor,
            outstanding_obligations_sek_minor, protected_operating_reserves_sek_minor, cash_evidence_reference,
            tax_status, total_tax_sek_minor, tax_evidence_reference, withdrawal_revision
          )
          SELECT $1, month, entry_count, review_count, close_count, recognized_count, settled_count,
            $2, $3, $4, $5, $6, $7, $8,
            (SELECT coalesce(max(revision), 0) FROM empire_core.treasury_withdrawals)
          FROM state
          ON CONFLICT (evidence_id) DO NOTHING
          RETURNING *
        )
        SELECT ${evidenceFields} FROM recorded
      `, [evidence_id, cash?.eligible_liquid_cash_sek_minor ?? null, cash?.outstanding_obligations_sek_minor ?? null,
        cash?.protected_operating_reserves_sek_minor ?? null, cash?.evidence_reference ?? null,
        tax?.status ?? null, tax?.total_tax_sek_minor ?? null, tax?.evidence_reference ?? null]);
      if (recorded) {
        await refreshFundedNotices(client);
        reply.code(201);
        return recorded;
      }

      const { rows: [existing] } = await client.query<Evidence>(`
        SELECT ${evidenceFields} FROM empire_core.treasury_evidence WHERE evidence_id = $1
      `, [evidence_id]);
      if (existing && isDeepStrictEqual({ evidence_id, cash: existing.cash, tax: existing.tax }, request.body)) return existing;
      reply.code(409);
      return { error: 'treasury_evidence_conflict' };
    });
  });
  registerTreasuryRecords(app, pool);
}

type Withdrawal = Schemas['TreasuryWithdrawal'];
type WithdrawalInput = Schemas['TreasuryWithdrawalInput'];
type ReversalInput = Schemas['TreasuryReversalInput'];
type GoalInput = Schemas['TreasuryGoalInput'];
type Movement = Omit<Withdrawal, 'actor' | 'recorded_at' | 'reconciliation_status'>;
type MovementResult = { status: 200 | 201; body: Withdrawal } | { status: 400 | 404 | 409; body: { error: string } };

const withdrawalFields = `
  withdrawal_id, amount_sek_minor::text, to_char(occurred_on, 'YYYY-MM-DD') AS occurred_on,
  source_account_reference, evidence_reference, goal_id, reverses_withdrawal_id, availability_evidence_id,
  'owner_confirmed' AS reconciliation_status, actor, recorded_at
`;
const goalFields = 'goal_id, revision_id, name, target_sek_minor::text';

async function refreshFundedNotices(client: PoolClient) {
  const availability = calculateAvailability(await loadTreasuryData(client));
  await recordTreasuryFundedNotices(client, availability.available_for_withdrawal_sek_minor);
}

async function findWithdrawal(client: PoolClient, id: string) {
  const { rows: [record] } = await client.query<Withdrawal>(`
    SELECT ${withdrawalFields} FROM empire_core.treasury_withdrawals WHERE withdrawal_id = $1
  `, [id]);
  return record;
}

async function appendWithdrawal(client: PoolClient, movement: Movement): Promise<MovementResult> {
  const { rows: [record] } = await client.query<Withdrawal>(`
    INSERT INTO empire_core.treasury_withdrawals (
      withdrawal_id, amount_sek_minor, occurred_on, source_account_reference, evidence_reference,
      goal_id, reverses_withdrawal_id, availability_evidence_id
    )
    SELECT $1, $2, $3, $4, $5, $6, $7, $8
    WHERE NOT EXISTS (
      SELECT 1 FROM empire_core.ledger_entries
      WHERE category = 'withdrawal' AND source_system = $4 AND source_reference = $5
    )
    ON CONFLICT DO NOTHING
    RETURNING ${withdrawalFields}
  `, [movement.withdrawal_id, movement.amount_sek_minor, movement.occurred_on, movement.source_account_reference,
    movement.evidence_reference, movement.goal_id, movement.reverses_withdrawal_id, movement.availability_evidence_id]);
  if (!record) return { status: 409, body: { error: 'treasury_withdrawal_conflict' } };
  await refreshFundedNotices(client);
  return { status: 201, body: record };
}

async function registerConfirmedWithdrawal(client: PoolClient, input: WithdrawalInput): Promise<MovementResult> {
  const { owner_confirmed: confirmation, goal_id = null, ...required } = input;
  const details = { ...required, goal_id };
  const existing = await findWithdrawal(client, details.withdrawal_id);
  if (existing) {
    const { actor, recorded_at, reconciliation_status, ...stored } = existing;
    return confirmation && isDeepStrictEqual(stored, { ...details, reverses_withdrawal_id: null })
      ? { status: 200, body: existing }
      : { status: 409, body: { error: 'treasury_withdrawal_conflict' } };
  }

  const availability = calculateAvailability(await loadTreasuryData(client));
  const amount = BigInt(details.amount_sek_minor);
  if (amount > maxMoney || details.occurred_on > availability.as_of) {
    return { status: 400, body: { error: 'invalid_treasury_withdrawal' } };
  }
  const available = availability.available_for_withdrawal_sek_minor;
  if (available === null || availability.evidence?.evidence_id !== details.availability_evidence_id) {
    return { status: 409, body: { error: 'treasury_availability_unverified' } };
  }
  if (amount > BigInt(available)) {
    return { status: 409, body: { error: 'treasury_insufficient_availability' } };
  }
  if (details.goal_id !== null) {
    const goal = (await listTreasuryGoals(client, available)).find(({ goal_id }) => goal_id === details.goal_id);
    if (!goal) return { status: 404, body: { error: 'treasury_goal_not_found' } };
    if (amount > BigInt(goal.target_sek_minor) - BigInt(goal.withdrawn_sek_minor)) {
      return { status: 409, body: { error: 'treasury_goal_overallocation' } };
    }
  }
  return appendWithdrawal(client, { ...details, reverses_withdrawal_id: null });
}

async function registerWithdrawalReversal(client: PoolClient, originalId: string, input: ReversalInput): Promise<MovementResult> {
  const original = await findWithdrawal(client, originalId);
  if (!original) return { status: 404, body: { error: 'treasury_withdrawal_not_found' } };
  if (original.reverses_withdrawal_id !== null) {
    return { status: 409, body: { error: 'treasury_withdrawal_conflict' } };
  }
  const { owner_confirmed: confirmation, ...details } = input;
  const movement = {
    ...details, amount_sek_minor: original.amount_sek_minor, source_account_reference: original.source_account_reference,
    goal_id: original.goal_id, reverses_withdrawal_id: originalId, availability_evidence_id: null,
  };
  const existing = await findWithdrawal(client, details.withdrawal_id);
  if (existing) {
    const { actor, recorded_at, reconciliation_status, ...stored } = existing;
    return confirmation && isDeepStrictEqual(stored, movement)
      ? { status: 200, body: existing }
      : { status: 409, body: { error: 'treasury_withdrawal_conflict' } };
  }
  const { as_of } = await loadTreasuryData(client);
  if (details.occurred_on < original.occurred_on || details.occurred_on > as_of) {
    return { status: 400, body: { error: 'invalid_treasury_reversal_date' } };
  }
  return appendWithdrawal(client, movement);
}

function registerTreasuryRecords(app: FastifyInstance, pool: Pool) {
  const withdrawalsPath = '/v1/treasury/withdrawals';
  const goalsPath = '/v1/treasury/goals';
  app.get(withdrawalsPath, async (_request, reply) => {
    const { rows } = await pool.query<Withdrawal>(`
      SELECT ${withdrawalFields} FROM empire_core.treasury_withdrawals ORDER BY revision DESC
    `);
    return reply.header('Cache-Control', 'no-store').send({ withdrawals: rows });
  });

  app.post<{ Body: WithdrawalInput }>(withdrawalsPath, {
    schema: { body: schemas.TreasuryWithdrawalInput },
  }, async (request, reply) => {
    const result = await treasuryTransaction(pool, (client) => registerConfirmedWithdrawal(client, request.body));
    return reply.header('Cache-Control', 'no-store').code(result.status).send(result.body);
  });

  app.post<{ Params: { withdrawalId: string }; Body: ReversalInput }>(`${withdrawalsPath}/:withdrawalId/reversals`, {
    schema: {
      params: {
        type: 'object', required: ['withdrawalId'],
        properties: { withdrawalId: schemas.TreasuryReversalInput.properties.withdrawal_id },
      },
      body: schemas.TreasuryReversalInput,
    },
  }, async (request, reply) => {
    const result = await treasuryTransaction(pool,
      (client) => registerWithdrawalReversal(client, request.params.withdrawalId, request.body));
    return reply.header('Cache-Control', 'no-store').code(result.status).send(result.body);
  });

  app.get(goalsPath, async (_request, reply) => {
    const goals = await treasuryTransaction(pool, async (client) => {
      const availability = calculateAvailability(await loadTreasuryData(client));
      return listTreasuryGoals(client, availability.available_for_withdrawal_sek_minor);
    }, true);
    return reply.header('Cache-Control', 'no-store').send({ goals });
  });

  app.post<{ Body: GoalInput }>(goalsPath, { schema: { body: schemas.TreasuryGoalInput } }, async (request, reply) => {
    const input = request.body;
    const target = BigInt(input.target_sek_minor);
    reply.header('Cache-Control', 'no-store');
    if (target > maxMoney) return reply.code(400).send({ error: 'treasury_amount_out_of_range' });

    return treasuryTransaction(pool, async (client) => {
      const { rows: [existing] } = await client.query<GoalInput>(`
        SELECT ${goalFields} FROM empire_core.treasury_goal_revisions WHERE revision_id = $1
      `, [input.revision_id]);
      if (existing) {
        if (isDeepStrictEqual(existing, input)) return existing;
        reply.code(409);
        return { error: 'treasury_goal_revision_conflict' };
      }

      const current = (await listTreasuryGoals(client, null)).find(({ goal_id }) => goal_id === input.goal_id);
      if (current && (current.state === 'completed' || target <= BigInt(current.withdrawn_sek_minor))) {
        reply.code(409);
        return { error: 'treasury_goal_target_conflict' };
      }
      await client.query(`
        INSERT INTO empire_core.treasury_goals (goal_id) VALUES ($1) ON CONFLICT DO NOTHING
      `, [input.goal_id]);
      await client.query(`
        INSERT INTO empire_core.treasury_goal_revisions (goal_id, revision_id, name, target_sek_minor)
        VALUES ($1, $2, $3, $4)
      `, [input.goal_id, input.revision_id, input.name, input.target_sek_minor]);
      await refreshFundedNotices(client);
      reply.code(201);
      return input;
    });
  });
}

const mobileWithdrawalLimit = 20;

/** The Treasury view the phone may read: balances, goals and history, without account or evidence references. */
export async function readMobileTreasury(pool: Pool) {
  return treasuryTransaction(pool, async (client) => {
    const availability = calculateAvailability(await loadTreasuryData(client));
    const goals = await listTreasuryGoals(client, availability.available_for_withdrawal_sek_minor);
    const { rows } = await client.query<Withdrawal>(`
      SELECT ${withdrawalFields} FROM empire_core.treasury_withdrawals ORDER BY revision DESC LIMIT ${mobileWithdrawalLimit}
    `);
    return {
      as_of: availability.as_of,
      available_for_withdrawal_sek_minor: availability.available_for_withdrawal_sek_minor,
      blockers: availability.blockers,
      cash_evidence_status: availability.cash_evidence_status,
      tax_evidence_status: availability.tax_evidence_status,
      unreconciled_journal_entries: availability.unreconciled_journal_entries,
      realized_profit_after_subscription_sek_minor: availability.realized_profit_after_subscription_sek_minor,
      eligible_after_tax_profit_sek_minor: availability.eligible_after_tax_profit_sek_minor,
      tax_provision_sek_minor: availability.tax_provision_sek_minor,
      protected_operating_reserves_sek_minor:
        availability.evidence?.cash?.protected_operating_reserves_sek_minor ?? null,
      cumulative_withdrawals_sek_minor: availability.cumulative_withdrawals_sek_minor,
      goals: goals.map(({ goal_id, name, target_sek_minor, withdrawn_sek_minor, reserved_sek_minor,
        remaining_sek_minor, state }) => ({
        goal_id, name, target_sek_minor, withdrawn_sek_minor, reserved_sek_minor, remaining_sek_minor, state,
      })),
      withdrawals: rows.map(({ withdrawal_id, occurred_on, amount_sek_minor, goal_id, reverses_withdrawal_id }) => ({
        withdrawal_id, occurred_on, amount_sek_minor, goal_id, reverses_withdrawal_id,
      })),
    };
  }, true);
}
