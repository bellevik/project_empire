export type LiveDashboard = {
  captured_at: string;
  core_status: 'reachable';
  projects: { id: string; name: string; status: string }[];
};

import { liveLedgerFrom, liveTreasuryFrom } from './core-finance.ts';
import type { LiveLedger, LiveTreasury } from './core-finance.ts';
import { liveIntelligenceFrom } from './core-intelligence.ts';
import type { LiveIntelligence } from './core-intelligence.ts';
import { lifeFrom } from './life.ts';
import type { LifeProgression } from './life.ts';

export type LiveLife = { captured_at: string; progression: LifeProgression };
export type SavedSnapshot = {
  origin: string; dashboard: LiveDashboard; life?: LiveLife; ledger?: LiveLedger; treasury?: LiveTreasury;
  intelligence?: LiveIntelligence;
};

const coreCapture = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Stockholm',
});

export const formatCoreCapture = (timestamp: string) => coreCapture.format(new Date(timestamp));

export function dashboardFrom(value: unknown): LiveDashboard {
  const data = value as Partial<LiveDashboard> | null;
  if (!data || data.core_status !== 'reachable' || typeof data.captured_at !== 'string' ||
      !Number.isFinite(Date.parse(data.captured_at)) || !Array.isArray(data.projects) ||
      !data.projects.every((item) => item && typeof item.id === 'string' &&
        typeof item.name === 'string' && typeof item.status === 'string')) {
    throw new Error('Core returned an invalid dashboard.');
  }
  const projects = data.projects.map(({ id, name, status }) => ({ id, name, status }));
  return { captured_at: data.captured_at, core_status: data.core_status, projects };
}

export function liveLifeFrom(value: unknown): LiveLife {
  const data = value as Partial<LiveLife> | null;
  if (!data || typeof data.captured_at !== 'string' || !Number.isFinite(Date.parse(data.captured_at))) {
    throw new Error('Core returned an invalid Life response.');
  }
  return { captured_at: data.captured_at, progression: lifeFrom(data.progression) };
}

export function serializeSnapshot({ origin, dashboard, life, ledger, treasury, intelligence }: SavedSnapshot) {
  return JSON.stringify({
    version: 5, origin, dashboard: dashboardFrom(dashboard), life: life ? liveLifeFrom(life) : null,
    ledger: ledger ? liveLedgerFrom(ledger) : null, treasury: treasury ? liveTreasuryFrom(treasury) : null,
    intelligence: intelligence ? liveIntelligenceFrom(intelligence) : null,
  });
}

export function parseSnapshot(payload: string, normalizeOrigin: (origin: string) => string): SavedSnapshot | undefined {
  try {
    const data = JSON.parse(payload);
    // Version 1 predates Life progression, version 2 the ledger and Treasury, version 3 the Intelligence view and
    // version 4 its model reviews; each restores without what it lacks.
    if (![1, 2, 3, 4, 5].includes(data.version) || typeof data.origin !== 'string' ||
        normalizeOrigin(data.origin) !== data.origin) {
      return undefined;
    }
    const restored: SavedSnapshot = { origin: data.origin, dashboard: dashboardFrom(data.dashboard) };
    if (data.version >= 2 && data.life !== null) restored.life = liveLifeFrom(data.life);
    if (data.version >= 3 && data.ledger !== null) restored.ledger = liveLedgerFrom(data.ledger);
    if (data.version >= 3 && data.treasury !== null) restored.treasury = liveTreasuryFrom(data.treasury);
    if (data.version >= 4 && data.intelligence !== null) restored.intelligence = liveIntelligenceFrom(data.intelligence);
    return restored;
  } catch {
    return undefined;
  }
}
