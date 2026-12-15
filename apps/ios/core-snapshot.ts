export type LiveDashboard = {
  captured_at: string;
  core_status: 'reachable';
  projects: { id: string; name: string; status: string }[];
};

export type SavedSnapshot = { origin: string; dashboard: LiveDashboard };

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

export function serializeSnapshot({ origin, dashboard }: SavedSnapshot) {
  return JSON.stringify({ version: 1, origin, dashboard: dashboardFrom(dashboard) });
}

export function parseSnapshot(payload: string, normalizeOrigin: (origin: string) => string): SavedSnapshot | undefined {
  try {
    const data = JSON.parse(payload);
    if (data.version !== 1 || typeof data.origin !== 'string' || normalizeOrigin(data.origin) !== data.origin) {
      return undefined;
    }
    return { origin: data.origin, dashboard: dashboardFrom(data.dashboard) };
  } catch {
    return undefined;
  }
}
