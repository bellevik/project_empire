// The phone's Intelligence dashboard (IG06), with model drift reviews (IG07). Core computes every figure; the app checks the shape, keeps only the
// fields it shows, in Core's shape so a saved view parses the same way, and formats them. Each panel names where
// its figures come from.
type Pace = {
  agent: 'codex' | 'claude'; normal_work: 'allowed' | 'waiting'; reason: string | null;
  windows: { usage_window: 'five_hour' | 'weekly'; state: 'reported' | 'reset_since_snapshot' | 'missing';
    used_percent: number | null; elapsed_percent: number | null; resets_at: string | null }[];
};
export type MobileIntelligence = {
  versions: { gateway_policy: number; routing_policy: number; rules_model: string };
  routes: { entries: { task_type: string; route: string; outcome: 'accepted' | 'defer'; reason: string; count: number;
    p50_ms: number | null; p95_ms: number | null }[] };
  agents: { scheduler_paused: boolean; runs: { agent: 'codex' | 'claude'; runs: number; succeeded: number;
    usage_limits: number; input_tokens: string; cached_input_tokens: string; output_tokens: string }[] };
  pace: { agents: Pace[] };
  // Null when Core predates model reviews (IG07) or the saved view does.
  models: { tasks: ModelReview[] } | null;
};
type ModelReview = { task_type: string; active: string; verified_outcomes: number | null;
  drift: 'alert' | 'stable' | 'not_reviewed';
  drift_reasons: string[]; reviewed_at: string | null; rollback_to: string | null };
export type LiveIntelligence = { captured_at: string; intelligence: MobileIntelligence };

const fail = (): never => { throw new Error('Core returned an invalid Intelligence response.'); };
const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : fail());
const list = (value: unknown, max: number) => (Array.isArray(value) && value.length <= max ? value : fail());
const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : fail());
const percent = (value: unknown) => (value === null ? null
  : typeof value === 'number' && value >= 0 && value <= 100 ? value : fail());
const text = (value: unknown, pattern: RegExp) => (typeof value === 'string' && pattern.test(value) ? value : fail());
const oneOf = <T extends string>(value: unknown, ...options: T[]) => (options.includes(value as T) ? value as T : fail());
const time = (value: unknown) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : fail());
const tokens = (value: unknown) => text(value, /^(?:0|[1-9][0-9]{0,18})$/);
const word = /^[a-z_.-]{1,40}$/;
const version = /^[A-Za-z0-9._-]{1,32}$/;

export function intelligenceFrom(value: unknown): MobileIntelligence {
  const data = object(value);
  const versions = object(data.versions);
  const agents = object(data.agents);
  return {
    versions: { gateway_policy: count(versions.gateway_policy), routing_policy: count(versions.routing_policy),
      rules_model: text(versions.rules_model, version) },
    routes: { entries: list(object(data.routes).entries, 200).map((item) => {
      const row = object(item);
      return { task_type: text(row.task_type, word), route: text(row.route, /^[a-z-]{1,40}$/),
        outcome: oneOf(row.outcome, 'accepted', 'defer'), reason: text(row.reason, word), count: count(row.count),
        p50_ms: row.p50_ms === null ? null : count(row.p50_ms), p95_ms: row.p95_ms === null ? null : count(row.p95_ms) };
    }) },
    agents: {
      scheduler_paused: typeof agents.scheduler_paused === 'boolean' ? agents.scheduler_paused : fail(),
      runs: list(agents.runs, 4).map((item) => {
        const row = object(item);
        return { agent: oneOf(row.agent, 'codex', 'claude'), runs: count(row.runs), succeeded: count(row.succeeded),
          usage_limits: count(row.usage_limits), input_tokens: tokens(row.input_tokens),
          cached_input_tokens: tokens(row.cached_input_tokens), output_tokens: tokens(row.output_tokens) };
      }),
    },
    pace: { agents: list(object(data.pace).agents, 4).map((item) => {
      const row = object(item);
      return { agent: oneOf(row.agent, 'codex', 'claude'), normal_work: oneOf(row.normal_work, 'allowed', 'waiting'),
        reason: row.reason === null ? null : text(row.reason, word),
        windows: list(row.windows, 2).map((entry) => {
          const window = object(entry);
          return { usage_window: oneOf(window.usage_window, 'five_hour', 'weekly'),
            state: oneOf(window.state, 'reported', 'reset_since_snapshot', 'missing'),
            used_percent: percent(window.used_percent), elapsed_percent: percent(window.elapsed_percent),
            resets_at: window.resets_at === null ? null : time(window.resets_at) };
        }) };
    }) },
    models: data.models === undefined || data.models === null ? null : {
      tasks: list(object(data.models).tasks, 32).map((item) => {
        const row = object(item);
        return { task_type: text(row.task_type, word), active: text(row.active, version),
          // Null when Core predates automatic outcome collection.
          verified_outcomes: row.verified_outcomes == null ? null : count(row.verified_outcomes),
          drift: oneOf(row.drift, 'alert', 'stable', 'not_reviewed'),
          drift_reasons: list(row.drift_reasons, 8).map((reason) => text(reason, word)),
          reviewed_at: row.reviewed_at === null ? null : time(row.reviewed_at),
          rollback_to: row.rollback_to === null ? null : text(row.rollback_to, version) };
      }),
    },
  };
}

export function liveIntelligenceFrom(value: unknown): LiveIntelligence {
  const data = object(value);
  return { captured_at: time(data.captured_at), intelligence: intelligenceFrom(data.intelligence) };
}

const agentName = { codex: 'Codex', claude: 'Claude Code' };
const windowName = { five_hour: '5-hour window', weekly: 'Week' };
const taskName: Record<string, string> = { 'logs.severity': 'Error triage', 'actions.triage': 'Action priority',
  'research.relevance': 'Research relevance', 'research.duplicate': 'Research duplicates' };
const driftText = { alert: 'Drift alert', stable: 'Stable', not_reviewed: 'Not reviewed' };
const driftReason: Record<string, string> = {
  critical_false_negative: 'missed cases that needed attention', coverage_drop: 'decides fewer cases',
  selective_error_rise: 'more wrong decisions',
};
const reasonText: Record<string, string> = {
  five_hour_snapshot_needed: 'Needs a usage reading', weekly_snapshot_needed: 'Needs a usage reading',
  five_hour_reserve: 'Keeping the reserve', weekly_reserve: 'Keeping the reserve',
  five_hour_ahead_of_pace: 'Ahead of pace', weekly_ahead_of_pace: 'Ahead of pace',
};
const stockholm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', weekday: 'short', hour: '2-digit',
  minute: '2-digit' });
const grouped = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

type Row = { label: string; value: string; detail?: string };

/** Names of the tasks whose active model has a drift alert, for the Overview warning. */
export function driftAlerts(view: MobileIntelligence) {
  return (view.models?.tasks ?? []).filter(({ drift }) => drift === 'alert')
    .map(({ task_type }) => taskName[task_type] ?? task_type);
}

/** Rows for the four panels. Empty sections say so instead of showing zeros that look like measurements. */
export function intelligenceView(view: MobileIntelligence) {
  const routes: Row[] = view.routes.entries.map((route) => ({
    label: taskName[route.task_type] ?? route.task_type,
    value: `${route.count} ${route.outcome === 'accepted' ? `by ${route.route}` : 'deferred'}`,
    detail: route.outcome === 'accepted' && route.p50_ms !== null
      ? `p50 ${route.p50_ms} ms · p95 ${route.p95_ms} ms` : route.reason.replaceAll('_', ' '),
  }));
  const agents: Row[] = view.agents.runs.map((run) => ({
    label: agentName[run.agent],
    value: `${run.succeeded} of ${run.runs} runs passed`,
    detail: `${grouped(run.input_tokens)} input (${grouped(run.cached_input_tokens)} cached) · ` +
      `${grouped(run.output_tokens)} output tokens${run.usage_limits ? ` · ${run.usage_limits} usage limit` : ''}`,
  }));
  const pace: Row[] = view.pace.agents.flatMap((agent) => [
    { label: agentName[agent.agent], value: agent.normal_work === 'allowed' ? 'Normal work allowed' : 'Normal work waits',
      detail: agent.reason ? reasonText[agent.reason] ?? agent.reason : undefined },
    ...agent.windows.filter(({ state }) => state !== 'missing').map((window) => ({
      label: `· ${windowName[window.usage_window]}`,
      value: window.used_percent === null ? 'Use unknown since reset' : `${window.used_percent}% used`,
      detail: `${window.elapsed_percent}% of window elapsed` +
        (window.resets_at ? ` · resets ${stockholm.format(new Date(window.resets_at))}` : ''),
    })),
  ]);
  const models: Row[] | null = view.models && view.models.tasks.map((task) => ({
    label: `${taskName[task.task_type] ?? task.task_type} · ${task.active}`,
    value: driftText[task.drift],
    detail: [
      task.drift === 'alert' ? task.drift_reasons.map((reason) => driftReason[reason] ?? reason.replaceAll('_', ' '))
        .join(', ') : '',
      task.reviewed_at ? `reviewed ${stockholm.format(new Date(task.reviewed_at))}` : '',
      task.verified_outcomes ? `${task.verified_outcomes} verified outcome${task.verified_outcomes === 1 ? '' : 's'}`
        : '',
      task.rollback_to ? `rollback to ${task.rollback_to} available` : '',
    ].filter(Boolean).join(' · ') || undefined,
  }));
  return {
    versions: `Gateway policy ${view.versions.gateway_policy} · routing policy ${view.versions.routing_policy} · ` +
      `rules ${view.versions.rules_model}`,
    routes, agents, pace, models, alerts: driftAlerts(view), paused: view.agents.scheduler_paused,
  };
}
