// Version 2 names the remote tier by role, 'remote-agent', so the coding agent behind it can change.
export const routingPolicyVersion = 2;

type ProviderId = 'script' | 'rules' | 'local-embedding' | 'local-encoder' | 'remote-agent';
type RiskClass = 'read_only' | 'advisory';
type DeferReason = 'unknown_task' | 'no_eligible_provider' | 'agent_quota_exhausted';

interface TaskPolicy {
  // Candidates are listed in increasing intelligence tier and cost.
  providers: readonly ProviderId[];
  minimumQuality: number;
  maximumLatencyMs: number;
  maximumLocalMemoryMiB: number;
  risk: RiskClass;
  fallback: 'defer';
}

const registry: ReadonlyMap<string, TaskPolicy> = new Map([
  ['ledger.sum', {
    providers: ['script'],
    minimumQuality: 1,
    maximumLatencyMs: 100,
    maximumLocalMemoryMiB: 32,
    risk: 'read_only',
    fallback: 'defer',
  }],
  ['logs.severity', {
    providers: ['rules', 'local-encoder'],
    minimumQuality: 0.9,
    maximumLatencyMs: 500,
    maximumLocalMemoryMiB: 1024,
    risk: 'advisory',
    fallback: 'defer',
  }],
  ['research.relevance', {
    providers: ['rules', 'local-encoder'],
    minimumQuality: 0.85,
    maximumLatencyMs: 1000,
    maximumLocalMemoryMiB: 1024,
    risk: 'advisory',
    fallback: 'defer',
  }],
  ['research.duplicate', {
    providers: ['rules', 'local-embedding'],
    minimumQuality: 0.9,
    maximumLatencyMs: 500,
    maximumLocalMemoryMiB: 1024,
    risk: 'advisory',
    fallback: 'defer',
  }],
  ['actions.triage', {
    providers: ['rules', 'local-encoder'],
    minimumQuality: 0.95,
    maximumLatencyMs: 500,
    maximumLocalMemoryMiB: 1024,
    risk: 'advisory',
    fallback: 'defer',
  }],
  // P09-04: scheduled collection of public sources. The owner's research schedule is the opt-in.
  ['research.collect', {
    providers: ['remote-agent'],
    minimumQuality: 0.85,
    maximumLatencyMs: 120_000,
    maximumLocalMemoryMiB: 128,
    risk: 'advisory',
    fallback: 'defer',
  }],
  // P12-02: scheduled invention rounds, an inventor and a separate skeptic. The schedule's invention block is the opt-in.
  ['moonshot.invent', {
    providers: ['remote-agent'],
    minimumQuality: 0.85,
    maximumLatencyMs: 120_000,
    maximumLocalMemoryMiB: 128,
    risk: 'advisory',
    fallback: 'defer',
  }],
  ['moonshot.review', {
    providers: ['remote-agent'],
    minimumQuality: 0.85,
    maximumLatencyMs: 120_000,
    maximumLocalMemoryMiB: 128,
    risk: 'advisory',
    fallback: 'defer',
  }],
  ['implementation.complex', {
    providers: ['remote-agent'],
    minimumQuality: 0.85,
    maximumLatencyMs: 120_000,
    maximumLocalMemoryMiB: 128,
    risk: 'advisory',
    fallback: 'defer',
  }],
]);

interface MockProviderObservation {
  available: boolean;
  quality: number;
  latencyMs: number;
  localMemoryMiB: number;
}

export type MockProviderObservations = Readonly<Partial<Record<ProviderId, MockProviderObservation>>>;

type Route =
  | {kind: 'selected'; policyVersion: number; risk: RiskClass; provider: ProviderId}
  | {kind: 'defer'; policyVersion: number; reason: DeferReason};

// IG01 consumes synthetic capability observations. Selection never dispatches a provider.
export function routeTask(
  taskType: string,
  observations: MockProviderObservations,
  {manualAgent = false, agentQuotaAvailable = true}:
    {manualAgent?: boolean; agentQuotaAvailable?: boolean} = {},
): Route {
  const policy = registry.get(taskType);
  if (!policy) {
    return {kind: 'defer', policyVersion: routingPolicyVersion, reason: 'unknown_task'};
  }

  for (const provider of policy.providers) {
    if (provider === 'remote-agent' && manualAgent !== true) continue;
    if (provider === 'remote-agent' && agentQuotaAvailable !== true) {
      return {kind: 'defer', policyVersion: routingPolicyVersion, reason: 'agent_quota_exhausted'};
    }

    const observation = observations[provider];
    if (
      observation?.available === true &&
      Number.isFinite(observation.quality) &&
      observation.quality >= policy.minimumQuality && observation.quality <= 1 &&
      Number.isFinite(observation.latencyMs) &&
      observation.latencyMs >= 0 && observation.latencyMs <= policy.maximumLatencyMs &&
      Number.isFinite(observation.localMemoryMiB) &&
      observation.localMemoryMiB >= 0 && observation.localMemoryMiB <= policy.maximumLocalMemoryMiB
    ) {
      return {kind: 'selected', policyVersion: routingPolicyVersion, risk: policy.risk, provider};
    }
  }

  return {kind: policy.fallback, policyVersion: routingPolicyVersion, reason: 'no_eligible_provider'};
}
