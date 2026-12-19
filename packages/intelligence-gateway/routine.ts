import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./worker/decision_worker.py', import.meta.url));
const scope = 'empire-core';
const deadlineMs = 500;
type CoreError = 'core_request_failed' | 'core_readiness_failed' | 'idle_connection_failed';
type Observation = { event: CoreError } | { requires_approval: true };
type Receipt =
  | { route: 'rules'; outcome: 'accepted'; decision: 'alert' | 'human_review';
      reason: 'classified'; cost_sek_minor: 0 }
  | { route: null; outcome: 'defer'; reason: string; cost_sek_minor: 0 };
/** What Core keeps about one routing decision for the Intelligence dashboard (IG06). No request content. */
export type RouteRecord = { task_type: string; route: string | null; outcome: 'accepted' | 'defer'; reason: string;
  policy_version: number; model_version: string | null; latency_ms: number };

let inFlight = false;
let recorder: ((record: RouteRecord) => Promise<void>) | undefined;
// The rules version the worker serves. Core decides which version is active for each task (IG07).
export const servedRulesVersion = '1';
let activeModel: (taskType: string) => Promise<string | null> = async () => servedRulesVersion;

/** Core registers one recorder. A failing recorder never changes the routing result. */
export function setRouteRecorder(record: ((record: RouteRecord) => Promise<void>) | undefined) {
  recorder = record;
}

/**
 * Core registers how to read the active model version for a task. A result from any other version defers, so a
 * rollback or a promotion takes effect on the next call. Without Core the served rules version is active.
 */
export function setActiveModelResolver(resolve: ((taskType: string) => Promise<string | null>) | undefined) {
  activeModel = resolve ?? (async () => servedRulesVersion);
}

export async function routeRoutine(observation: Observation): Promise<Receipt> {
  const started = performance.now();
  const task = 'event' in observation ? 'logs.severity' : 'actions.triage';
  const receipt = await decide(observation);
  if (recorder && receipt.reason !== 'gateway_busy') {
    await recorder({ task_type: task, route: receipt.route, outcome: receipt.outcome, reason: receipt.reason,
      policy_version: 1, model_version: receipt.route === 'rules' ? servedRulesVersion : null,
      latency_ms: Math.round(performance.now() - started) }).catch(() => {});
  }
  return receipt;
}

async function decide(observation: Observation): Promise<Receipt> {
  const defer = (reason: string): Receipt => ({ route: null, outcome: 'defer', reason, cost_sek_minor: 0 });
  const isError = 'event' in observation;
  const task = isError ? 'logs.severity' : 'actions.triage';
  let active: string | null;
  try {
    active = await activeModel(task);
  } catch {
    return defer('model_registry_unavailable');
  }
  // The worker serves one rules version; when another is active, nothing it returns may be used.
  if (active !== servedRulesVersion) return defer('model_version_inactive');
  // Checked after the only await before the worker starts, so two calls cannot both pass.
  if (inFlight) return defer('gateway_busy');
  const expected = isError ? 'alert' : 'human_review';
  const labels = [isError ? 'routine' : 'automatic', expected];
  const requestId = randomUUID();
  const request = {
    request_id: requestId,
    project_id: scope,
    task_type: task,
    schema_version: 1,
    policy_version: 1,
    deadline_ms: Date.now() + deadlineMs,
    context: observation,
    question: {
      kind: 'choice',
      labels: labels.map((id) => ({ id, definition: id })),
    },
  };
  inFlight = true;
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile('python3', ['-I', '-B', worker, '--gateway', scope], {
        env: { PATH: process.env.PATH },
        timeout: deadlineMs,
        maxBuffer: 8_192,
      }, (error, output) => error ? reject(error) : resolve(output));
      // execFile owns completion even if the child closes its input early.
      child.stdin?.on('error', () => {});
      child.stdin?.end(JSON.stringify(request) + '\n');
    });
    const reply = JSON.parse(stdout);
    const audit = reply.audit;
    if (reply.request_id !== requestId || reply.schema_version !== 1 || reply.policy_version !== 1 ||
        audit?.task_type !== task || audit.cost_sek_minor !== 0 || audit.selected_provider !== reply.route) {
      return defer('invalid_gateway_reply');
    }
    if (reply.status === 'decision' && reply.validation_status === 'valid' && reply.route === 'rules' &&
        reply.model_version === servedRulesVersion && reply.score_semantics === 'raw' &&
        reply.decision === expected && audit.outcome === 'accepted') {
      return { route: 'rules', outcome: 'accepted', decision: expected, reason: 'classified', cost_sek_minor: 0 };
    }
    return defer(reply.reason === 'resource_pressure' ? 'resource_pressure' : 'gateway_abstained');
  } catch {
    return defer('gateway_unavailable');
  } finally {
    inFlight = false;
  }
}
