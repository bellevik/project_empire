import type { components } from '../../packages/project-sdk/schema.ts';

// The app renders Core's authoritative progression. It never calculates an unlock itself.
export type LifeProgression = components['schemas']['LifeProgression'];
export type LifeRule = components['schemas']['LifeRule'];
export type LifeAwardEvent = components['schemas']['LifeAwardEvent'];
type Track = LifeRule['track'];

export const basicLifestyle = { id: 'cramped-apartment', title: 'Cramped apartment' };

const tracks: Record<Track, string> = {
  lifestyle: 'Lifestyle', wealth: 'Wealth', withdrawals: 'Personal rewards', operations: 'Operations',
};
const metrics = new Set(['wealth', 'sustained_income', 'withdrawals', 'completed_goal', 'profitable_projects']);
const integer = /^-?(?:0|[1-9][0-9]{0,19})$/;
const natural = /^(?:0|[1-9][0-9]{0,19})$/;
const month = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/;
const day = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const time = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const nullable = <T>(value: unknown, check: (item: unknown) => item is T) => value === null || check(value);
const matches = (pattern: RegExp) => (value: unknown): value is string => typeof value === 'string' && pattern.test(value);
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

function ruleFrom(value: unknown): LifeRule {
  const data = value as Record<string, unknown> | null;
  if (!data || !text(data.id) || !text(data.title) || !count(data.version) || !(data.track as string in tracks) ||
      !metrics.has(data.metric as string) || !matches(natural)(data.threshold) || !matches(integer)(data.progress) ||
      !nullable(data.monthly_profit_sek_minor, matches(natural)) || !nullable(data.consecutive_months, count) ||
      !nullable(data.asset, text) || !nullable(data.earned_at, time) || !nullable(data.qualifying_streak, count)) {
    throw new Error('Core returned an invalid progression rule.');
  }
  const { id, title, version, track, metric, threshold, monthly_profit_sek_minor, consecutive_months, asset,
    earned_at, progress, qualifying_streak } = data as LifeRule;
  return { id, title, version, track, metric, threshold, monthly_profit_sek_minor, consecutive_months, asset,
    earned_at, progress, qualifying_streak };
}

function eventFrom(value: unknown): LifeAwardEvent {
  const data = value as Record<string, unknown> | null;
  const basis = data?.basis as Record<string, unknown> | undefined;
  if (!data || !matches(uuid)(data.event_id) || !text(data.achievement_id) || !count(data.rule_version) ||
      (data.transition !== 'earned' && data.transition !== 'revoked') || !nullable(data.previous_event_id, matches(uuid)) ||
      !time(data.recorded_at) || typeof basis !== 'object' || basis === null || !matches(day)(basis.as_of) ||
      !time(basis.evaluated_at) || !matches(month)(basis.through_month) || !matches(integer)(basis.observed) ||
      !nullable(basis.goal_id, text) || !nullable(basis.goal_target_sek_minor, matches(natural)) ||
      !nullable(basis.qualifying_streak, count)) {
    throw new Error('Core returned an invalid award event.');
  }
  const { event_id, achievement_id, rule_version, transition, previous_event_id, recorded_at } = data as LifeAwardEvent;
  const { as_of, evaluated_at, through_month, observed, goal_id, goal_target_sek_minor, qualifying_streak } =
    basis as LifeAwardEvent['basis'];
  return { event_id, achievement_id, rule_version, transition, previous_event_id, recorded_at,
    basis: { as_of, evaluated_at, through_month, observed, goal_id, goal_target_sek_minor, qualifying_streak } };
}

/** Accepts only a complete progression document, and copies just the fields the app renders. */
export function lifeFrom(value: unknown): LifeProgression {
  const data = value as Record<string, unknown> | null;
  if (!data || !matches(day)(data.as_of) || !matches(integer)(data.wealth_sek_minor) ||
      !matches(natural)(data.confirmed_withdrawals_sek_minor) || !matches(month)(data.latest_elapsed_month) ||
      !nullable(data.latest_month_qualifying_profit_sek_minor, matches(integer)) || !count(data.qualifying_streak) ||
      !text(data.lifestyle_id) || !text(data.lifestyle_asset) || !nullable(data.next_lifestyle_id, text) ||
      !Array.isArray(data.rules) || !Array.isArray(data.history)) {
    throw new Error('Core returned an invalid progression.');
  }
  const rules = data.rules.map(ruleFrom);
  const ids = new Set(rules.map(({ id }) => id));
  if (ids.size !== rules.length || (data.next_lifestyle_id !== null && !ids.has(data.next_lifestyle_id as string)) ||
      (data.lifestyle_id !== basicLifestyle.id && !ids.has(data.lifestyle_id as string))) {
    throw new Error('Core returned an inconsistent progression.');
  }
  return {
    as_of: data.as_of as string, wealth_sek_minor: data.wealth_sek_minor as string,
    confirmed_withdrawals_sek_minor: data.confirmed_withdrawals_sek_minor as string,
    latest_elapsed_month: data.latest_elapsed_month as string,
    latest_month_qualifying_profit_sek_minor: data.latest_month_qualifying_profit_sek_minor as string | null,
    qualifying_streak: data.qualifying_streak as number, lifestyle_id: data.lifestyle_id as string,
    lifestyle_asset: data.lifestyle_asset as string, next_lifestyle_id: data.next_lifestyle_id as string | null,
    rules, history: data.history.map(eventFrom),
  };
}

const currency = new Intl.NumberFormat('sv-SE', {
  style: 'currency', currency: 'SEK', minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/Stockholm' });

/** Exact SEK from a minor-unit integer string, without passing through a float. */
export function sekMinor(minor: string | bigint) {
  const value = BigInt(minor);
  const negative = value < 0n;
  const whole = (negative ? -value : value) / 100n;
  const cents = (negative ? -value : value) % 100n;
  // Number keeps whole kronor exact up to 2^53, far beyond any threshold in the catalog.
  const formatted = currency.format(Number(whole) + Number(cents) / 100);
  return negative ? `−${formatted}` : formatted;
}
export const formatMonth = (value: string) => monthFormat.format(new Date(`${value}-01T00:00:00Z`));
export const formatDay = (value: string) => dayFormat.format(new Date(value));

export function requirement(rule: LifeRule) {
  const threshold = BigInt(rule.threshold);
  switch (rule.metric) {
    case 'wealth':
      return `${sekMinor(threshold)} cumulative verified wealth`;
    case 'sustained_income': {
      const monthly = `${sekMinor(rule.monthly_profit_sek_minor ?? '0')} qualifying profit in each of ` +
        `${rule.consecutive_months ?? 0} consecutive closed months`;
      return threshold > 0n ? `${monthly}, and ${sekMinor(threshold)} cumulative verified wealth` : monthly;
    }
    case 'withdrawals':
      return threshold <= 1n ? 'First confirmed personal withdrawal'
        : `${sekMinor(threshold)} in confirmed personal withdrawals`;
    case 'completed_goal':
      return threshold <= 1n ? 'Complete a personal Treasury goal'
        : `Complete the ${sekMinor(threshold)} Treasury goal`;
    case 'profitable_projects':
      return `${threshold} independently profitable projects in one closed month`;
  }
}

export type Meter = { label: string; value: string; fraction: number };

function fraction(observed: bigint, target: bigint) {
  if (target <= 0n) return 1;
  if (observed <= 0n) return 0;
  return observed >= target ? 1 : Number(observed * 1000n / target) / 1000;
}

/** Separate progress meters for each condition, so a reader sees exactly what is still missing. */
export function meters(rule: LifeRule): Meter[] {
  const result: Meter[] = [];
  const threshold = BigInt(rule.threshold);
  const progress = BigInt(rule.progress);
  if (rule.metric === 'sustained_income') {
    const months = rule.consecutive_months ?? 0;
    const streak = Math.min(rule.qualifying_streak ?? 0, months);
    result.push({ label: 'Qualifying closed months', value: `${streak} of ${months}`, fraction: months ? streak / months : 1 });
    if (threshold > 0n) {
      result.push({ label: 'Cumulative wealth', value: `${sekMinor(progress)} of ${sekMinor(threshold)}`,
        fraction: fraction(progress, threshold) });
    }
  } else if (rule.metric === 'profitable_projects') {
    result.push({ label: 'Profitable projects', value: `${progress} of ${threshold}`, fraction: fraction(progress, threshold) });
  } else if (rule.metric === 'completed_goal' && threshold <= 1n) {
    result.push({ label: 'Completed goals', value: `${progress} of 1`, fraction: fraction(progress, 1n) });
  } else {
    const label = { wealth: 'Cumulative wealth', withdrawals: 'Confirmed withdrawals', completed_goal: 'Goal withdrawals' }[rule.metric];
    result.push({ label, value: `${sekMinor(progress)} of ${sekMinor(threshold)}`, fraction: fraction(progress, threshold) });
  }
  return result;
}

export type LifeItem = { id: string; title: string; requirement: string; earnedAt: string | null; meters: Meter[] };

export function lifeView(progression: LifeProgression) {
  const titles = new Map(progression.rules.map((rule) => [rule.id, rule.title]));
  const item = (rule: LifeRule): LifeItem => ({
    id: rule.id, title: rule.title, requirement: requirement(rule), earnedAt: rule.earned_at, meters: meters(rule),
  });
  const lifestyles = progression.rules.filter((rule) => rule.asset !== null);
  const level = lifestyles.findIndex(({ id }) => id === progression.lifestyle_id) + 1;
  const next = lifestyles.find(({ id }) => id === progression.next_lifestyle_id);
  const current = lifestyles[level - 1];
  const latest = progression.latest_month_qualifying_profit_sek_minor;
  return {
    asOf: progression.as_of,
    lifestyle: {
      id: progression.lifestyle_id, asset: progression.lifestyle_asset, level,
      title: titles.get(progression.lifestyle_id) ?? basicLifestyle.title,
    },
    next: next && item(next),
    homes: [{ id: basicLifestyle.id, title: basicLifestyle.title, requirement: 'Where everyone starts',
      earnedAt: null, meters: [] }, ...lifestyles.map(item)],
    tracks: (Object.keys(tracks) as Track[]).map((track) => ({
      track, title: tracks[track],
      items: progression.rules.filter((rule) => rule.track === track && rule.asset === null).map(item),
    })).filter(({ items }) => items.length > 0),
    reality: {
      wealth: sekMinor(progression.wealth_sek_minor),
      withdrawals: sekMinor(progression.confirmed_withdrawals_sek_minor),
      latestMonth: formatMonth(progression.latest_elapsed_month),
      latestProfit: latest === null ? null : sekMinor(latest),
      streak: progression.qualifying_streak,
      // Trophies stay unlocked, so say plainly when current results no longer cover the home on display.
      belowHome: current !== undefined && meters(current).some((meter) => meter.fraction < 1),
    },
    history: [...progression.history].reverse().map((event) => ({
      id: event.event_id,
      title: titles.get(event.achievement_id) ?? event.achievement_id,
      transition: event.transition === 'earned' ? 'Earned' : 'Revoked after correction',
      detail: `Evidence through ${formatMonth(event.basis.through_month)} · recorded ${formatDay(event.recorded_at)}`,
    })),
  };
}

export type LifeView = ReturnType<typeof lifeView>;
