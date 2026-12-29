export type ActionAmount = { amount_minor: string; currency: string };
export type MobileAction = {
  action_id: string;
  // Core raises some items itself, such as gateway model drift alerts; those have no project.
  source: 'project' | 'core';
  project_id: string | null;
  title: string;
  reason: string;
  instructions: string;
  evidence_references: string[];
  estimated_minutes: number;
  risk: 'low' | 'medium' | 'high' | 'critical';
  amount: ActionAmount | null;
  deadline_at: string;
  approval: { scope: string; expires_at: string } | null;
  status: 'pending' | 'deferred' | 'research_requested' | 'approved' | 'approval_expired';
  external_host: string | null;
  external_url: string | null;
};
export type ActionList = { captured_at: string; approvals: boolean; actions: MobileAction[] };
export type Decision = 'approve' | 'reject' | 'defer' | 'request_research' | 'complete_manually';
export type Completion = { completion_evidence_reference: string; actual_minutes?: number };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const risks = new Set(['low', 'medium', 'high', 'critical']);
const statuses = new Set(['pending', 'deferred', 'research_requested', 'approved', 'approval_expired']);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const time = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

function actionFrom(value: unknown): MobileAction {
  const data = value as Record<string, unknown> | null;
  const amount = data?.amount as ActionAmount | null | undefined;
  const approval = data?.approval as MobileAction['approval'] | undefined;
  // Cores before IG07 send no source: their items all come from projects.
  const source = (data?.source ?? 'project') as MobileAction['source'];
  if (!data || typeof data.action_id !== 'string' || !uuid.test(data.action_id) ||
      !(source === 'project' ? text(data.project_id) : source === 'core' && data.project_id === null) ||
      !text(data.title) || !text(data.reason) || !text(data.instructions) || !time(data.deadline_at) ||
      !Array.isArray(data.evidence_references) || !data.evidence_references.every(text) ||
      typeof data.estimated_minutes !== 'number' || !risks.has(data.risk as string) ||
      !statuses.has(data.status as string) ||
      (amount !== null && (typeof amount !== 'object' || !/^(?:0|[1-9][0-9]{0,18})$/.test(String(amount?.amount_minor)) ||
        !/^[A-Z]{3}$/.test(String(amount?.currency)))) ||
      (approval !== null && (typeof approval !== 'object' || !text(approval?.scope) || !time(approval?.expires_at))) ||
      (data.external_host !== null && !text(data.external_host)) ||
      (data.external_url !== null && (typeof data.external_url !== 'string' || !data.external_url.startsWith('https://')))) {
    throw new Error('Core returned an invalid action.');
  }
  return {
    action_id: data.action_id, source, project_id: data.project_id as string | null, title: data.title, reason: data.reason,
    instructions: data.instructions, evidence_references: [...data.evidence_references],
    estimated_minutes: data.estimated_minutes, risk: data.risk as MobileAction['risk'],
    amount: amount ? { amount_minor: amount.amount_minor, currency: amount.currency } : null,
    deadline_at: data.deadline_at, approval: approval ? { scope: approval.scope, expires_at: approval.expires_at } : null,
    status: data.status as MobileAction['status'], external_host: data.external_host as string | null,
    external_url: data.external_url as string | null,
  };
}

export function actionsFrom(value: unknown): ActionList {
  const data = value as Partial<ActionList> | null;
  if (!data || !time(data.captured_at) || typeof data.approvals !== 'boolean' || !Array.isArray(data.actions)) {
    throw new Error('Core returned an invalid action list.');
  }
  return { captured_at: data.captured_at, approvals: data.approvals, actions: data.actions.map(actionFrom) };
}

/** Must match Core's `approvalMessage` byte for byte. */
export function approvalMessage(challenge: string, actionId: string, decisionId: string) {
  return `empire-mobile-approval-v1\n${challenge}\n${actionId}\n${decisionId}\napprove`;
}

/** Must match Core's `renewalMessage` byte for byte (P05-05). */
export function renewalMessage(challenge: string) {
  return `empire-mobile-session-v1\n${challenge}\nrenew`;
}

export function formatAmount(amount: ActionAmount) {
  const whole = amount.amount_minor.endsWith('00') || amount.amount_minor === '0';
  return new Intl.NumberFormat('sv-SE', {
    style: 'currency', currency: amount.currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
  }).format(Number(amount.amount_minor) / 100);
}

/** Touch ID shows this in the system prompt, so it names exactly what the fingerprint approves. */
export function approvalReason(action: MobileAction) {
  const title = action.title.length > 60 ? `${action.title.slice(0, 59)}…` : action.title;
  return action.amount ? `Approve “${title}” for ${formatAmount(action.amount)}` : `Approve “${title}”`;
}

const decidable = new Set(['pending', 'deferred', 'research_requested']);

export function canDecide(action: MobileAction, now: number) {
  return decidable.has(action.status) && Date.parse(action.deadline_at) > now;
}

export function canApprove(action: MobileAction, now: number) {
  return canDecide(action, now) && action.approval !== null && Date.parse(action.approval.expires_at) > now;
}

/** Any open action can be marked done before its deadline, including one already approved (P05-04). */
export function canComplete(action: MobileAction, now: number) {
  return statuses.has(action.status) && Date.parse(action.deadline_at) > now;
}

/**
 * Checks the owner's completion entry as Core will: an evidence reference of 1–256 characters without control
 * characters, and optional whole actual minutes from 1 to 1440.
 */
export function completionFrom(reference: string, minutes: string): Completion | { error: string } {
  const evidence = reference.trim();
  if (!evidence) return { error: 'Add evidence, such as a receipt or confirmation number.' };
  if (evidence.length > 256 || /[\u0000-\u001f\u007f]/.test(evidence)) {
    return { error: 'Keep the evidence to one line of at most 256 characters.' };
  }
  const time = minutes.trim();
  if (!time) return { completion_evidence_reference: evidence };
  if (!/^[0-9]{1,4}$/.test(time) || Number(time) < 1 || Number(time) > 1440) {
    return { error: 'Enter the minutes it took as a whole number from 1 to 1440, or leave it empty.' };
  }
  return { completion_evidence_reference: evidence, actual_minutes: Number(time) };
}

/** A one-day deferral, or none when the deadline is too close for it to be accepted. */
export function deferUntil(action: MobileAction, now: number) {
  const until = now + 24 * 60 * 60_000;
  return until < Date.parse(action.deadline_at) ? new Date(until).toISOString() : undefined;
}

export const decisionErrors: Record<string, string> = {
  approval_signature_invalid: 'Core did not accept the Touch ID approval. Try again.',
  approval_key_missing: 'Approvals need a new pairing with Touch ID. Revoke the session and pair again.',
  action_approval_expired: 'The approval window for this action has closed.',
  action_expired: 'This action passed its deadline.',
  action_already_closed: 'This action is already closed.',
  action_already_approved: 'This action is already approved.',
  action_approval_unavailable: 'This action does not ask for approval.',
  action_invalid_deferral: 'The deferral no longer fits before the deadline.',
  action_not_found: 'Core no longer lists this action.',
};
