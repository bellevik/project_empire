import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { components } from '../project-sdk/schema.ts';
import { monthName, monthNumber } from './ledger-report.ts';
import { basicLifestyle, lifeRules, requiredMonths, stableMonthlyProfit } from './life-rules.ts';
import type { LifeRuleDefinition } from './life-rules.ts';
import { lifeMetrics, loadLifeSources, qualifyingStreak } from './life-sources.ts';
import type { LifeMetrics, LifeSources } from './life-sources.ts';

type Schemas = components['schemas'];
type Award = Schemas['LifeAwardEvent'];
type Basis = Schemas['LifeAwardBasis'];
type Cutoff = Pick<Basis, 'as_of' | 'evaluated_at' | 'through_month'>;
type GoalProof = Pick<Basis, 'goal_id' | 'goal_target_sek_minor'>;
type Proof = Cutoff & GoalProof;

const noGoal = { goal_id: null, goal_target_sek_minor: null };
const awardFields = `
  event_id, achievement_id, rule_version, transition, previous_event_id, basis,
  to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at
`;

function endOfMonth(month: string) {
  const next = new Date(`${monthName(monthNumber(month) + 1)}-01T00:00:00.000Z`);
  next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

function goalProof(rule: LifeRuleDefinition, metrics: LifeMetrics, sources: LifeSources): GoalProof {
  for (const goal of sources.goals) {
    if (rule.goal !== undefined && goal.id !== rule.goal) continue;
    const target = rule.goal && rule.threshold > goal.target ? rule.threshold : goal.target;
    if ((metrics.goalWithdrawals.get(goal.id) ?? 0n) >= target) {
      return { goal_id: goal.id, goal_target_sek_minor: String(target) };
    }
  }
  return noGoal;
}

function observed(rule: LifeRuleDefinition, metrics: LifeMetrics, proof: Proof) {
  if (rule.metric === 'completed_goal') {
    const withdrawn = metrics.goalWithdrawals.get(proof.goal_id ?? rule.goal ?? '') ?? 0n;
    if (rule.goal) return withdrawn;
    return proof.goal_target_sek_minor !== null && withdrawn >= BigInt(proof.goal_target_sek_minor) ? 1n : 0n;
  }
  if (rule.metric === 'withdrawals') return metrics.withdrawals;
  if (rule.metric === 'profitable_projects') return metrics.profitableProjects.get(proof.through_month) ?? 0n;
  return metrics.wealth;
}

function satisfies(rule: LifeRuleDefinition, metrics: LifeMetrics, proof: Proof, closed: ReadonlySet<string> | null) {
  if (rule.metric === 'profitable_projects' && closed && !closed.has(proof.through_month)) return false;
  if (rule.metric === 'completed_goal' && (proof.goal_id === null || proof.goal_target_sek_minor === null ||
      (metrics.goalWithdrawals.get(proof.goal_id) ?? 0n) < BigInt(proof.goal_target_sek_minor))) return false;
  if ((rule.threshold > 0n || rule.monthly === undefined) && observed(rule, metrics, proof) < rule.threshold) return false;
  return rule.monthly === undefined ||
    qualifyingStreak(metrics, proof.through_month, rule.monthly, closed, requiredMonths) >= requiredMonths;
}

function awardBasis(
  rule: LifeRuleDefinition, metrics: LifeMetrics, proof: Proof, closed: ReadonlySet<string> | null,
): Basis {
  return {
    ...proof,
    observed: String(observed(rule, metrics, proof)),
    qualifying_streak: rule.monthly === undefined ? null
      : qualifyingStreak(metrics, proof.through_month, rule.monthly, closed),
  };
}

async function appendAward(
  client: PoolClient, rule: LifeRuleDefinition, previous: Award | undefined,
  transition: Award['transition'], basis: Basis,
) {
  const { rows: [event] } = await client.query<Award>(`
    INSERT INTO empire_core.life_achievement_events (achievement_id, rule_version, transition, previous_event_id, basis)
    VALUES ($1, $2, $3, $4, $5) RETURNING ${awardFields}
  `, [rule.id, rule.version, transition, previous?.event_id ?? null, basis]);
  return event;
}

async function evaluateProgression(client: PoolClient): Promise<Schemas['LifeProgression']> {
  const sources = await loadLifeSources(client);
  const current = { ...sources.current, through_month: sources.latestMonth };
  const closedCutoffs = Array.from(sources.closed, (month) => ({
    as_of: endOfMonth(month), through_month: month, evaluated_at: current.evaluated_at,
  })).reverse();
  const metricsCache = new Map<string, LifeMetrics>();
  const metricsAt = (basis: Cutoff) => {
    const key = `${basis.as_of}/${basis.evaluated_at}`;
    const known = metricsCache.get(key);
    if (known) return known;
    const metrics = lifeMetrics(sources, basis);
    metricsCache.set(key, metrics);
    return metrics;
  };
  const currentMetrics = metricsAt(current);
  const { rows: history } = await client.query<Award>(`
    SELECT ${awardFields} FROM empire_core.life_achievement_events ORDER BY sequence
  `);
  const latest = new Map(history.map((event) => [event.achievement_id, event]));
  const rules: Schemas['LifeRule'][] = [];

  for (const rule of lifeRules) {
    let previous = latest.get(rule.id);
    // Compare each award against corrected evidence from its earning window. Later activity belongs to current progress.
    if (previous?.transition === 'earned' && previous.rule_version === rule.version) {
      const basis = previous.basis;
      const metrics = metricsAt(basis);
      if (!satisfies(rule, metrics, basis, null)) {
        previous = await appendAward(client, rule, previous, 'revoked', awardBasis(rule, metrics, basis, null));
        history.push(previous);
      }
    }

    const currentProof = {
      ...current,
      ...(rule.metric === 'completed_goal' ? goalProof(rule, currentMetrics, sources) : noGoal),
    };
    if (previous?.transition !== 'earned') {
      let basis: Proof | undefined;
      if (satisfies(rule, currentMetrics, currentProof, sources.closed)) {
        basis = currentProof;
      } else if (rule.track !== 'withdrawals') {
        const historical = closedCutoffs.find((cutoff) =>
          satisfies(rule, metricsAt(cutoff), { ...cutoff, ...noGoal }, sources.closed));
        if (historical) basis = { ...historical, ...noGoal };
      }
      if (basis) {
        previous = await appendAward(client, rule, previous, 'earned',
          awardBasis(rule, metricsAt(basis), basis, sources.closed));
        history.push(previous);
      }
    }

    rules.push({
      id: rule.id, title: rule.title, track: rule.track, metric: rule.metric, version: rule.version,
      threshold: String(rule.threshold), monthly_profit_sek_minor: rule.monthly?.toString() ?? null,
      consecutive_months: rule.monthly === undefined ? null : requiredMonths, asset: rule.asset ?? null,
      earned_at: previous?.transition === 'earned' ? previous.recorded_at : null,
      progress: String(observed(rule, currentMetrics, currentProof)),
      qualifying_streak: rule.monthly === undefined ? null
        : qualifyingStreak(currentMetrics, current.through_month, rule.monthly, sources.closed),
    });
  }

  const lifestyles = rules.filter((rule) => rule.asset !== null);
  const currentIndex = lifestyles.findLastIndex((rule) => rule.earned_at !== null);
  const lifestyle = lifestyles[currentIndex] ?? basicLifestyle;
  const income = currentMetrics.income.get(current.through_month);
  return {
    as_of: current.as_of,
    wealth_sek_minor: String(currentMetrics.wealth),
    confirmed_withdrawals_sek_minor: String(currentMetrics.withdrawals),
    latest_elapsed_month: current.through_month,
    latest_month_qualifying_profit_sek_minor: income?.toString() ?? (sources.closed.has(current.through_month) ? '0' : null),
    qualifying_streak: qualifyingStreak(currentMetrics, current.through_month, stableMonthlyProfit, sources.closed),
    lifestyle_id: lifestyle.id,
    lifestyle_asset: lifestyle.asset ?? basicLifestyle.asset,
    next_lifestyle_id: lifestyles[currentIndex + 1]?.id ?? null,
    rules, history,
  };
}

/** Evaluates and returns the authoritative progression. Both the operator and mobile listeners read it here. */
export async function readProgression(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    // Serialize evaluation before taking the evidence snapshot. Financial writers remain independent.
    await client.query('LOCK TABLE empire_core.life_achievement_events IN SHARE ROW EXCLUSIVE MODE');
    const progression = await evaluateProgression(client);
    await client.query('COMMIT');
    return progression;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function registerLifeRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/v1/life', async (_request, reply) =>
    reply.header('Cache-Control', 'no-store').send(await readProgression(pool)));
}
