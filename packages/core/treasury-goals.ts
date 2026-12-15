import type { PoolClient } from 'pg';
import type { components } from '../project-sdk/schema.ts';

type Schemas = components['schemas'];
type GoalInput = Schemas['TreasuryGoalInput'];
type Goal = Schemas['TreasuryGoal'];
type GoalRow = GoalInput & { withdrawn_sek_minor: string; funded_notice_at: Date | null };

export async function listTreasuryGoals(client: PoolClient, available: string | null): Promise<Goal[]> {
  const { rows } = await client.query<GoalRow>(`
    SELECT goals.goal_id, latest.revision_id, latest.name, latest.target_sek_minor::text,
      coalesce(movements.withdrawn, 0)::text AS withdrawn_sek_minor, notices.funded_at AS funded_notice_at
    FROM empire_core.treasury_goals AS goals
    CROSS JOIN LATERAL (
      SELECT revision_id, name, target_sek_minor FROM empire_core.treasury_goal_revisions
      WHERE goal_id = goals.goal_id ORDER BY revision DESC LIMIT 1
    ) AS latest
    LEFT JOIN (
      SELECT goal_id, sum(CASE WHEN reverses_withdrawal_id IS NULL THEN amount_sek_minor ELSE -amount_sek_minor END)
        AS withdrawn
      FROM empire_core.treasury_withdrawals WHERE goal_id IS NOT NULL GROUP BY goal_id
    ) AS movements USING (goal_id)
    LEFT JOIN empire_core.treasury_goal_notices AS notices USING (goal_id)
    ORDER BY goals.priority
  `);
  let unallocated = BigInt(available ?? 0);
  return rows.map(({ funded_notice_at, ...goal }) => {
    const withdrawn = BigInt(goal.withdrawn_sek_minor);
    const needed = BigInt(goal.target_sek_minor) - withdrawn;
    const reserved = needed < unallocated ? needed : unallocated;
    unallocated -= reserved;
    let state: Goal['state'] = withdrawn > 0n ? 'withdrawn' : 'saving';
    if (needed === 0n) state = 'completed';
    else if (needed === reserved) state = 'funded';
    return {
      ...goal,
      state,
      reserved_sek_minor: available === null && needed > 0n ? null : String(reserved),
      remaining_sek_minor: available === null && needed > 0n ? null : String(needed - reserved),
      funded_notice_at: funded_notice_at?.toISOString() ?? null,
    };
  });
}

export async function recordTreasuryFundedNotices(client: PoolClient, available: string | null) {
  if (available === null || available === '0') return;
  const goals = await listTreasuryGoals(client, available);
  const funded = goals.filter((goal) => goal.state === 'funded' && goal.funded_notice_at === null);
  if (!funded.length) return;
  await client.query(`
    INSERT INTO empire_core.treasury_goal_notices (goal_id)
    SELECT unnest($1::uuid[]) ON CONFLICT DO NOTHING
  `, [funded.map((goal) => goal.goal_id)]);
}
