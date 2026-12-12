import type { components } from './schema.ts';

type Schemas = components['schemas'];
export type ProjectRegistration = Schemas['ProjectRegistration'];
export type Heartbeat = Schemas['Heartbeat'];
export type ProjectEvent = Schemas['Event'];
export type SentinelIncidentInput = Schemas['SentinelIncidentInput'];
export type ProjectLifecycleInput = Schemas['ProjectLifecycleInput'];
export type CommandInput = Schemas['CommandInput'];
export type ProjectCommand = Schemas['ProjectCommand'];
export type CommandAcknowledgement = Schemas['CommandAcknowledgement'];
export type LedgerEntryInput = Schemas['LedgerEntryInput'];
export type LedgerReversalInput = Schemas['LedgerReversalInput'];
export type LedgerReconciliationInput = Schemas['LedgerReconciliationInput'];
export type LedgerMonthCloseInput = Schemas['LedgerMonthCloseInput'];
export type LedgerPolicyInput = Schemas['LedgerPolicyInput'];
export type TreasuryEvidenceInput = Schemas['TreasuryEvidenceInput'];
export type TreasuryWithdrawalInput = Schemas['TreasuryWithdrawalInput'];
export type TreasuryReversalInput = Schemas['TreasuryReversalInput'];
export type TreasuryGoalInput = Schemas['TreasuryGoalInput'];
export type ActionInput = Schemas['ActionInput'];
export type ActionDecisionInput = Schemas['ActionDecisionInput'];

type RequestBody = SentinelIncidentInput | ProjectLifecycleInput | ProjectRegistration | Heartbeat | ProjectEvent | CommandInput | CommandAcknowledgement
  | LedgerEntryInput | LedgerReversalInput | LedgerReconciliationInput | LedgerMonthCloseInput | LedgerPolicyInput
  | TreasuryEvidenceInput | TreasuryWithdrawalInput | TreasuryReversalInput | TreasuryGoalInput | ActionInput | ActionDecisionInput;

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

  async function send(method: 'GET' | 'POST', path: string, body?: RequestBody) {
    const response = await fetch(new URL(path, url), {
      method,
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
    return response;
  }

  async function request<Result>(method: 'GET' | 'POST', path: string, body?: RequestBody): Promise<Result> {
    return (await send(method, path, body)).json();
  }

  const actionPath = (id: string) => `/v1/actions/${encodeURIComponent(id)}`;
  const incidentPath = (id: string) => `/v1/sentinel/incidents/${encodeURIComponent(id)}`;
  const projectPath = (id: string) => `/v1/projects/${encodeURIComponent(id)}`;

  return {
    createAction: (action: ActionInput) => request<Schemas['Action']>('POST', '/v1/actions', action),
    listActions: () => request<Schemas['ActionList']>('GET', '/v1/actions'),
    getAction: (id: string) => request<Schemas['Action']>('GET', actionPath(id)),
    listActionDecisions: (id: string) =>
      request<Schemas['ActionDecisionHistory']>('GET', `${actionPath(id)}/decisions`),
    recordActionDecision: (id: string, decision: ActionDecisionInput) =>
      request<Schemas['ActionDecision']>('POST', `${actionPath(id)}/decisions`, decision),
    getCurrentActionApproval: (id: string) =>
      request<Schemas['CurrentActionApproval']>('GET', `${actionPath(id)}/approval`),
    health: () => request<Schemas['Health']>('GET', '/v1/health'),
    listProjects: () => request<Schemas['ProjectList']>('GET', '/v1/projects'),
    getProject: (id: string) => request<Schemas['Project']>('GET', projectPath(id)),
    registerProject: (project: ProjectRegistration) => request<Schemas['Project']>('POST', '/v1/projects/register', project),
    sendHeartbeat: (heartbeat: Heartbeat) => request<Schemas['ReportReceipt']>('POST', '/v1/heartbeats', heartbeat),
    sendEvent: (event: ProjectEvent) => request<Schemas['ReportReceipt']>('POST', '/v1/events', event),
    rotateProjectCredential: (id: string) =>
      request<Schemas['ProjectCredential']>('POST', `${projectPath(id)}/credentials/rotate`),
    getSentinelStatus: () => request<Schemas['SentinelStatus']>('GET', '/v1/sentinel'),
    activateSentinel: (input: SentinelIncidentInput) =>
      request<Schemas['SentinelIncident']>('POST', '/v1/sentinel/incidents', input),
    getSentinelIncident: (id: string) => request<Schemas['SentinelIncidentDetail']>('GET', incidentPath(id)),
    clearSentinelIncident: (id: string) => request<Schemas['SentinelIncident']>('POST', `${incidentPath(id)}/clear`),
    getProjectLifecycle: (id: string) => request<Schemas['ProjectLifecycle']>('GET', `${projectPath(id)}/lifecycle`),
    getProjectArchive: (id: string) => request<Schemas['ProjectArchive']>('GET', `${projectPath(id)}/archive`),
    transitionProjectLifecycle: (id: string, input: ProjectLifecycleInput) =>
      request<Schemas['ProjectLifecycleReceipt']>('POST', `${projectPath(id)}/lifecycle`, input),
    issueProjectCommand: (id: string, command: CommandInput) =>
      request<ProjectCommand>('POST', `${projectPath(id)}/commands`, command),
    pollProjectCommands: (id: string) =>
      request<Schemas['PendingCommands']>('GET', `${projectPath(id)}/commands`),
    acknowledgeProjectCommand: (id: string, commandId: string, acknowledgement: CommandAcknowledgement) =>
      request<Schemas['CommandReceipt']>(
        'POST', `${projectPath(id)}/commands/${encodeURIComponent(commandId)}/acknowledge`, acknowledgement,
      ),
    recordLedgerEntry: (entry: LedgerEntryInput) =>
      request<Schemas['LedgerEntry']>('POST', '/v1/ledger/entries', entry),
    getLedgerEntry: (entryId: string) =>
      request<Schemas['LedgerEntry']>('GET', `/v1/ledger/entries/${encodeURIComponent(entryId)}`),
    reverseLedgerEntry: (entryId: string, reversal: LedgerReversalInput) =>
      request<Schemas['LedgerEntry']>('POST', `/v1/ledger/entries/${encodeURIComponent(entryId)}/reversals`, reversal),
    reconcileLedgerEntry: (entryId: string, evidence: LedgerReconciliationInput) =>
      request<Schemas['LedgerReconciliation']>(
        'POST', `/v1/ledger/entries/${encodeURIComponent(entryId)}/reconciliation`, evidence,
      ),
    closeLedgerMonth: (month: string, close: LedgerMonthCloseInput) =>
      request<Schemas['LedgerMonthClose']>('POST', `/v1/ledger/months/${encodeURIComponent(month)}/close`, close),
    setLedgerPolicy: (policy: LedgerPolicyInput) => request<Schemas['LedgerPolicy']>('POST', '/v1/ledger/policies', policy),
    getLedgerSummary: (month?: string) =>
      request<Schemas['LedgerSummary']>('GET', '/v1/ledger/summary' + (month ? `?month=${encodeURIComponent(month)}` : '')),
    exportLedgerMonth: async (month: string) =>
      (await send('GET', `/v1/ledger/export?month=${encodeURIComponent(month)}`)).text(),
    getLifeProgression: () => request<Schemas['LifeProgression']>('GET', '/v1/life'),
    getTreasuryAvailability: () => request<Schemas['TreasuryAvailability']>('GET', '/v1/treasury/availability'),
    recordTreasuryEvidence: (evidence: TreasuryEvidenceInput) =>
      request<Schemas['TreasuryEvidence']>('POST', '/v1/treasury/evidence', evidence),
    listTreasuryWithdrawals: () => request<Schemas['TreasuryWithdrawalHistory']>('GET', '/v1/treasury/withdrawals'),
    recordTreasuryWithdrawal: (withdrawal: TreasuryWithdrawalInput) =>
      request<Schemas['TreasuryWithdrawal']>('POST', '/v1/treasury/withdrawals', withdrawal),
    reverseTreasuryWithdrawal: (withdrawalId: string, reversal: TreasuryReversalInput) =>
      request<Schemas['TreasuryWithdrawal']>(
        'POST', `/v1/treasury/withdrawals/${encodeURIComponent(withdrawalId)}/reversals`, reversal,
      ),
    listTreasuryGoals: () => request<Schemas['TreasuryGoals']>('GET', '/v1/treasury/goals'),
    saveTreasuryGoal: (goal: TreasuryGoalInput) => request<TreasuryGoalInput>('POST', '/v1/treasury/goals', goal),
  };
}
