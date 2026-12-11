import type { components } from './schema.ts';

type Schemas = components['schemas'];
export type ProjectRegistration = Schemas['ProjectRegistration'];
export type Heartbeat = Schemas['Heartbeat'];
export type ProjectEvent = Schemas['Event'];

export class CoreApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Core returned HTTP ${status}`);
    this.name = 'CoreApiError';
    this.status = status;
  }
}

export function createCoreClient(token: string, origin = 'http://127.0.0.1:4310') {
  const url = new URL(origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.href !== `${url.origin}/`) {
    throw new Error('Use an IPv4 loopback Core origin');
  }

  async function request<Result>(path: string, body?: ProjectRegistration | Heartbeat | ProjectEvent): Promise<Result> {
    const response = await fetch(new URL(path, url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new CoreApiError(response.status);
    }
    return response.json();
  }

  return {
    health: () => request<Schemas['Health']>('/v1/health'),
    listProjects: () => request<Schemas['ProjectList']>('/v1/projects'),
    getProject: (id: string) => request<Schemas['Project']>(`/v1/projects/${encodeURIComponent(id)}`),
    registerProject: (project: ProjectRegistration) => request<Schemas['Project']>('/v1/projects/register', project),
    sendHeartbeat: (heartbeat: Heartbeat) => request<Schemas['ReportReceipt']>('/v1/heartbeats', heartbeat),
    sendEvent: (event: ProjectEvent) => request<Schemas['ReportReceipt']>('/v1/events', event),
  };
}
