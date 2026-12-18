import type { Pool } from 'pg';
import type { AgentId } from './agents.ts';

/**
 * The usage governor. It paces discretionary agent work against the owner's latest usage snapshot for each
 * window and keeps a reserve for critical fixes. It never estimates remaining allowance from tokens: the CLIs do
 * not say how tokens map to a window, so between snapshots the reported figure stands, labelled with its age.
 * The hard stop is still the CLI's own usage-limit answer, which pauses the scheduler.
 */
export type UsageWindow = 'five_hour' | 'weekly';
export type Priority = 'critical' | 'normal';
export type Snapshot = { usage_window: UsageWindow; used_percent: number; resets_at: Date; reported_at: Date };
export type WindowState = {
  usage_window: UsageWindow;
  state: 'reported' | 'reset_since_snapshot' | 'missing';
  used_percent: number | null;
  elapsed_percent: number | null;
  resets_at: string | null;
  reported_at: string | null;
};
export type Pace = { priorities: Priority[]; reason: string | null; windows: WindowState[] };

export const windowMs: Record<UsageWindow, number> = { five_hour: 5 * 3_600_000, weekly: 7 * 86_400_000 };
/** Discretionary work stops when a window has less than this share left; critical fixes may still run. */
export const reservePercent = 20;
/** Discretionary work may run this far ahead of the elapsed share of a window before it waits. */
export const paceMarginPercent = 10;

const round = (value: number) => Math.round(value * 10) / 10;

/**
 * One window's state now. After its reset passes, the window is new and its use is unknown (null), not zero:
 * the owner may have used the agent directly. Discretionary work then proceeds and the CLI's limit answer is the stop.
 */
export function windowState(window: UsageWindow, snapshot: Snapshot | undefined, now: number): WindowState {
  if (!snapshot) {
    return { usage_window: window, state: 'missing', used_percent: null, elapsed_percent: null, resets_at: null,
      reported_at: null };
  }
  let resets = snapshot.resets_at.valueOf();
  let used: number | null = Number(snapshot.used_percent);
  let state: WindowState['state'] = 'reported';
  if (now >= resets) {
    resets += Math.ceil((now - resets + 1) / windowMs[window]) * windowMs[window];
    used = null;
    state = 'reset_since_snapshot';
  }
  const elapsed = Math.min(100, Math.max(0, 100 * (1 - (resets - now) / windowMs[window])));
  return { usage_window: window, state, used_percent: used === null ? null : round(used), elapsed_percent: round(elapsed),
    resets_at: new Date(resets).toISOString(), reported_at: snapshot.reported_at.toISOString() };
}

/** Which priorities may run now. Critical fixes are only stopped by the CLI's limit answer or an emergency pause. */
export function pace(snapshots: Snapshot[], now: number): Pace {
  const windows = (['five_hour', 'weekly'] as const).map((window) => windowState(window,
    snapshots.filter((s) => s.usage_window === window).sort((a, b) => b.reported_at.valueOf() - a.reported_at.valueOf())[0],
    now));
  for (const window of windows) {
    if (window.state === 'missing') return { priorities: ['critical'], reason: `${window.usage_window}_snapshot_needed`, windows };
    if (window.used_percent === null) continue;
    if (window.used_percent >= 100 - reservePercent) return { priorities: ['critical'], reason: `${window.usage_window}_reserve`, windows };
    if (window.used_percent > window.elapsed_percent! + paceMarginPercent) {
      return { priorities: ['critical'], reason: `${window.usage_window}_ahead_of_pace`, windows };
    }
  }
  return { priorities: ['critical', 'normal'], reason: null, windows };
}

export async function readPace(pool: Pool, agent: AgentId, now = Date.now()): Promise<Pace> {
  const { rows } = await pool.query<Snapshot>(`
    SELECT DISTINCT ON (usage_window) usage_window, used_percent::float8 AS used_percent, resets_at, reported_at
    FROM empire_core.agent_usage_snapshots WHERE agent = $1
    ORDER BY usage_window, reported_at DESC, id DESC
  `, [agent]);
  return pace(rows, now);
}

export async function recordSnapshot(pool: Pool, agent: AgentId, window: UsageWindow, usedPercent: number, resetsAt: Date) {
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 || !Number.isFinite(resetsAt.valueOf())) {
    throw new Error('Usage must be 0 to 100 percent with a valid reset time');
  }
  await pool.query(`
    INSERT INTO empire_core.agent_usage_snapshots (agent, usage_window, used_percent, resets_at) VALUES ($1, $2, $3, $4)
  `, [agent, window, usedPercent, resetsAt]);
}

/** Reads "2026-12-23T05:00" as wall-clock time in the zone; an explicit offset or Z is taken as given. */
export function zonedTime(text: string, timeZone = 'Europe/Stockholm') {
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return new Date(text);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text);
  if (!match) return new Date(Number.NaN);
  const [, y, mo, d, h, mi] = match.map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Find the zone's offset at that moment, then correct once more in case the first guess crossed a DST change.
  const offset = (at: number) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric',
      month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - at;
  };
  let guess = asUtc - offset(asUtc);
  guess = asUtc - offset(guess);
  return new Date(guess);
}
