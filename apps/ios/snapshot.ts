export const snapshots = {
  current: { capturedAt: '2026-12-14T09:00:00+01:00', stale: false },
  offline: { capturedAt: '2026-12-13T16:30:00+01:00', stale: true },
} as const;

export const ledger = {
  month: 'November 2026',
  qualifyingMinor: 34_000,
  subscriptionTargetMinor: 90_000,
  afterSubscriptionMinor: -56_000,
  afterTaxMinor: null,
  closedMonthsAtTarget: 0,
};

export const projects = [
  { id: 'toolkit', name: 'Foundation toolkit', status: 'Stopped', detail: 'Desk test stopped at 8 of 10 states.' },
  { id: 'sandbox', name: 'Adapter sandbox', status: 'Verified', detail: 'Synthetic health and report replay verified.' },
  { id: 'prototype', name: 'First prototype', status: 'Blocked', detail: 'Waiting for an eligible experiment.' },
];

export const health = [
  { label: 'Core API', value: 'Stopped' },
  { label: 'Worker and scheduler', value: 'Stopped' },
  { label: 'Development database', value: 'Stopped' },
];

export const pendingAction = {
  title: 'Review the next experiment brief',
  detail: 'Review the evidence and stop rule before approving a local prototype.',
  status: 'Awaiting owner',
  budgetMinor: 0,
};

export const opportunities = [
  { label: 'Foundation toolkit', value: 'Desk test stopped', detail: '8 of 10 states covered. Retain the result for a future screen.' },
  { label: 'First experiment', value: 'Blocked', detail: 'A new proposal needs a passing evidence screen and an owner-approved scope.' },
];

export const treasury = {
  availableMinor: 0,
  goal: 'New Mac mini',
  goalMinor: 3_000_000,
  reservedMinor: 0,
};

const currency = new Intl.NumberFormat('sv-SE', {
  style: 'currency',
  currency: 'SEK',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const snapshotDate = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Stockholm',
});

export const sek = (minor: number) => currency.format(minor / 100);
export const formatCapture = (isoTime: string) => snapshotDate.format(new Date(isoTime));
