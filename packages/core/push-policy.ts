import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { findAction, statusOf } from './actions.ts';
import type { ApnsResponse, PushMessage, PushSender } from './push.ts';
import { actionWaitingText } from './push.ts';

export type Priority = 'critical' | 'urgent' | 'low';
type Category = 'security' | 'failure' | 'budget' | 'blocker';
export type PushPolicy = {
  enabled: boolean;
  time_zone: string;
  quiet_start: string;
  quiet_end: string;
  critical_bypass: boolean;
  critical_bypass_consented_at: string | null;
  digest_weekday: number;
  digest_time: string;
  updated_at: string;
};
type Notice = { notice_id: string; source_key: string; category: Category; priority: Priority; action_id: string | null;
  attempts: number };
export type NotifierResult = { detected: number; sent: number; held: number; resolved: number; dropped: number;
  digest: number | null };

// Owner-visible text. It passes through Apple and shows on the lock screen, so it names no project, amount or person.
const texts: Record<Exclude<Category, 'blocker'>, Partial<Record<Priority, string>>> = {
  security: { critical: 'A security incident needs your attention.', urgent: 'Sentinel paused your projects.' },
  failure: { urgent: 'Something failed and needs a look.' },
  budget: { urgent: 'The coding agent paused at its usage limit.' },
};
// Facts older than this are history, not news: enabling push later does not replay them.
const lookback = '7 days';
const digestWindow = 24 * 60;
const maxAttempts = 3;
const policyFields = `enabled, time_zone, to_char(quiet_start, 'HH24:MI') AS quiet_start,
  to_char(quiet_end, 'HH24:MI') AS quiet_end, critical_bypass, critical_bypass_consented_at, digest_weekday,
  to_char(digest_time, 'HH24:MI') AS digest_time, updated_at`;

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function validTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The local calendar date, ISO weekday and minute of the day at an instant. */
export function localClock(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    weekday: 'short',
  }).formatToParts(at).map(({ type, value }) => [type, value]));
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Quiet hours run from start up to end and may cross midnight. Equal times mean none. */
export function inQuietHours(policy: Pick<PushPolicy, 'quiet_start' | 'quiet_end'>, minutes: number) {
  const start = minutesOf(policy.quiet_start);
  const end = minutesOf(policy.quiet_end);
  if (start === end) return false;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/**
 * The most recent digest slot at or before this local time, and how many minutes ago it began. A slot is named
 * by its local date, so daylight saving changes cannot send two digests in one week.
 */
export function digestSlot(policy: Pick<PushPolicy, 'digest_weekday' | 'digest_time'>,
  clock: ReturnType<typeof localClock>) {
  const at = minutesOf(policy.digest_time);
  let daysBack = (clock.weekday - policy.digest_weekday + 7) % 7;
  if (daysBack === 0 && clock.minutes < at) daysBack = 7;
  const date = new Date(`${clock.date}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysBack);
  return { slot: date.toISOString().slice(0, 10), minutesSince: daysBack * 1440 + clock.minutes - at };
}

export async function readPolicy(pool: Pool): Promise<PushPolicy> {
  const { rows: [policy] } = await pool.query(`SELECT ${policyFields} FROM empire_core.push_policy WHERE singleton`);
  return policy;
}

/** Records each new notification-worthy fact once. Routine successes are never facts. */
async function detect(pool: Pool) {
  const { rowCount } = await pool.query(`
    INSERT INTO empire_core.push_notices (source_key, category, priority, action_id)
    SELECT 'incident:' || incident_id, 'security',
      CASE WHEN reason = 'security_incident' THEN 'critical' ELSE 'urgent' END, NULL::uuid
    FROM empire_core.sentinel_incidents WHERE cleared_at IS NULL
    UNION ALL
    SELECT 'job:' || id, 'failure', 'urgent', NULL FROM empire_core.jobs
    WHERE status = 'dead' AND updated_at > statement_timestamp() - interval '${lookback}'
    UNION ALL
    SELECT CASE WHEN reason = 'usage_limit' THEN 'usage-limit:' ELSE 'scheduler-failed:' END || sequence,
      CASE WHEN reason = 'usage_limit' THEN 'budget' ELSE 'failure' END, 'urgent', NULL
    FROM empire_core.scheduler_events
    WHERE (status = 'failed' OR reason = 'usage_limit') AND recorded_at > statement_timestamp() - interval '${lookback}'
    UNION ALL
    SELECT 'action:' || action.id, 'blocker',
      CASE action.document ->> 'risk' WHEN 'critical' THEN 'critical' WHEN 'high' THEN 'urgent' ELSE 'low' END, action.id
    FROM empire_core.actions AS action
    WHERE action.deadline_at > statement_timestamp() AND NOT EXISTS (
      SELECT 1 FROM empire_core.action_decisions WHERE action_id = action.id)
    ON CONFLICT (source_key) DO NOTHING
  `);
  return rowCount ?? 0;
}

/** True while the fact still needs the owner. A notice whose fact has ended is never sent. */
async function stillOpen(pool: Pool, notice: Notice) {
  const [kind, id] = notice.source_key.split(':');
  if (kind === 'action') {
    const action = await findAction(pool, id);
    return !!action && ['pending', 'research_requested'].includes(statusOf(action));
  }
  if (kind === 'incident') {
    const { rowCount } = await pool.query(
      'SELECT 1 FROM empire_core.sentinel_incidents WHERE incident_id = $1 AND cleared_at IS NULL', [id]);
    return rowCount === 1;
  }
  if (kind === 'usage-limit') {
    const { rows: [control] } = await pool.query('SELECT paused FROM empire_core.scheduler_control WHERE singleton');
    return control.paused === true;
  }
  return true;
}

async function settle(pool: Pool, noticeIds: string[], state: 'sent' | 'resolved' | 'dropped' | 'digested') {
  await pool.query(`
    UPDATE empire_core.push_notices SET state = $2, settled_at = clock_timestamp()
    WHERE notice_id = ANY($1::uuid[]) AND state = 'waiting'
  `, [noticeIds, state]);
}

async function deliver(pool: Pool, sender: PushSender, deviceToken: string, message: PushMessage,
  source: { reason: 'policy'; notice_id: string; action_id: string | null } | { reason: 'digest'; digest_slot: string }) {
  let response: ApnsResponse | undefined;
  try {
    response = await sender.sendMessage(deviceToken, message);
  } catch {
    response = undefined;
  }
  const outcome = !response ? 'failed' : response.status === 200 ? 'accepted' : 'rejected';
  if (response?.reason && ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(response.reason)) {
    await pool.query('DELETE FROM empire_core.push_registration WHERE device_token = $1', [deviceToken]);
  }
  const apnsId = response?.apnsId && /^[0-9a-fA-F-]{36}$/.test(response.apnsId) ? response.apnsId : null;
  await pool.query(`
    INSERT INTO empire_core.push_deliveries
      (action_id, reason, outcome, apns_status, apns_reason, apns_id, notice_id, digest_slot)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  `, [source.reason === 'policy' ? source.action_id : null, source.reason, outcome, response?.status ?? null,
    response?.reason ?? null, apnsId, source.reason === 'policy' ? source.notice_id : null,
    source.reason === 'digest' ? source.digest_slot : null]);
  return outcome;
}

/**
 * One pass of the push policy: record new facts, send what is due, hold what quiet hours hold, and send the weekly
 * digest of low-priority items. Core runs one pass at a time.
 */
export async function runNotifier(pool: Pool, sender: PushSender, now = Date.now()): Promise<NotifierResult> {
  const result: NotifierResult = { detected: await detect(pool), sent: 0, held: 0, resolved: 0, dropped: 0, digest: null };
  const policy = await readPolicy(pool);
  const { rows: [device] } = await pool.query<{ device_token: string }>(
    'SELECT device_token FROM empire_core.push_registration');
  if (!policy.enabled || !device) return result;
  const clock = localClock(now, policy.time_zone);
  const quiet = inQuietHours(policy, clock.minutes);

  const { rows: waiting } = await pool.query<Notice>(`
    SELECT notice_id, source_key, category, priority, action_id, attempts FROM empire_core.push_notices
    WHERE state = 'waiting'
    ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, detected_at, notice_id
  `);
  const low: string[] = [];
  for (const notice of waiting) {
    if (!await stillOpen(pool, notice)) {
      await settle(pool, [notice.notice_id], 'resolved');
      result.resolved += 1;
      continue;
    }
    if (notice.priority === 'low') {
      low.push(notice.notice_id);
      continue;
    }
    if (quiet && !(notice.priority === 'critical' && policy.critical_bypass)) {
      result.held += 1;
      continue;
    }
    let message: PushMessage;
    if (notice.category === 'blocker') {
      const action = (await findAction(pool, notice.action_id!))!;
      message = { body: actionWaitingText, collapseId: notice.action_id!, actionId: notice.action_id!,
        expiresAt: action.deadline_at };
    } else {
      message = { body: texts[notice.category][notice.priority]!, collapseId: notice.category,
        expiresAt: new Date(now + 24 * 3_600_000) };
    }
    const outcome = await deliver(pool, sender, device.device_token, message,
      { reason: 'policy', notice_id: notice.notice_id, action_id: notice.action_id });
    if (outcome === 'accepted') {
      await settle(pool, [notice.notice_id], 'sent');
      result.sent += 1;
    } else if (outcome === 'rejected' || notice.attempts + 1 >= maxAttempts) {
      await settle(pool, [notice.notice_id], 'dropped');
      result.dropped += 1;
    } else {
      await pool.query('UPDATE empire_core.push_notices SET attempts = attempts + 1 WHERE notice_id = $1',
        [notice.notice_id]);
      result.held += 1;
    }
    // A rejected token was removed: stop rather than send the rest into the void.
    if (outcome === 'rejected') return result;
  }

  // The weekly digest, sent once per slot within a day of its time and outside quiet hours.
  const { slot, minutesSince } = digestSlot(policy, clock);
  if (quiet || minutesSince >= digestWindow) return result;
  const { rowCount: taken } = await pool.query(
    'INSERT INTO empire_core.push_digests (slot, item_count) VALUES ($1, $2) ON CONFLICT DO NOTHING', [slot, low.length]);
  if (!taken) return result;
  result.digest = low.length;
  if (!low.length) return result;
  const outcome = await deliver(pool, sender, device.device_token, {
    body: low.length === 1 ? 'Weekly digest: 1 item is waiting.' : `Weekly digest: ${low.length} items are waiting.`,
    collapseId: 'digest', expiresAt: new Date(now + 3 * 24 * 3_600_000), priority: 5,
  }, { reason: 'digest', digest_slot: slot });
  if (outcome === 'accepted') await settle(pool, low, 'digested');
  return result;
}

/** Runs the notifier every interval until stopped. A failed pass is logged and retried at the next interval. */
export function startNotifier(pool: Pool, sender: PushSender, log: (fields: object) => void, interval = 60_000) {
  let running = false;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runNotifier(pool, sender);
      if (result.detected || result.sent || result.dropped || result.resolved || result.digest !== null) {
        log({ event: 'push_policy_pass', ...result });
      }
    } catch (error) {
      log({ event: 'push_policy_failed', code: (error as NodeJS.ErrnoException).code });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void pass(), interval);
  void pass();
  return () => clearInterval(timer);
}

const time = { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' };
const policyInput = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    enabled: { type: 'boolean' },
    time_zone: { type: 'string', maxLength: 64 },
    quiet_start: time,
    quiet_end: time,
    critical_bypass: { type: 'boolean' },
    digest_weekday: { type: 'integer', minimum: 1, maximum: 7 },
    digest_time: time,
  },
};
type PolicyInput = Partial<Omit<PushPolicy, 'critical_bypass_consented_at' | 'updated_at'>>;

/** Operator routes. The operator token is the owner's, so turning on the critical bypass records consent. */
export function registerPushPolicyRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/v1/push/policy', async (_request, reply) => reply.header('Cache-Control', 'no-store').send(await readPolicy(pool)));

  app.patch<{ Body: PolicyInput }>('/v1/push/policy', { schema: { body: policyInput } }, async (request, reply) => {
    const input = request.body;
    reply.header('Cache-Control', 'no-store');
    if (input.time_zone !== undefined && !validTimeZone(input.time_zone)) {
      return reply.code(400).send({ error: 'invalid_time_zone' });
    }
    const { rows: [policy] } = await pool.query(`
      WITH updated AS (
        UPDATE empire_core.push_policy SET
          enabled = coalesce($1, enabled), time_zone = coalesce($2, time_zone),
          quiet_start = coalesce($3::time, quiet_start), quiet_end = coalesce($4::time, quiet_end),
          critical_bypass = coalesce($5, critical_bypass),
          critical_bypass_consented_at = CASE
            WHEN $5 IS TRUE AND NOT critical_bypass THEN clock_timestamp()
            WHEN $5 IS FALSE THEN NULL ELSE critical_bypass_consented_at END,
          digest_weekday = coalesce($6, digest_weekday), digest_time = coalesce($7::time, digest_time),
          updated_at = clock_timestamp()
        WHERE singleton RETURNING *
      )
      SELECT ${policyFields} FROM updated
    `, [input.enabled ?? null, input.time_zone ?? null, input.quiet_start ?? null, input.quiet_end ?? null,
      input.critical_bypass ?? null, input.digest_weekday ?? null, input.digest_time ?? null]);
    request.log.info({ critical_bypass: policy.critical_bypass, enabled: policy.enabled }, 'Push policy updated');
    return reply.send(policy);
  });
}
