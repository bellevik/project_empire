// Project management on the phone (P05-06). The owner registers a project or removes one with Touch ID. Core decides
// whether removal deletes a project without history or stops and archives one with history, and the app shows
// which before asking for the fingerprint. The Mac routes apply the same rules.
export type ProjectKind = 'app' | 'game' | 'service' | 'content' | 'other';
export type Outcome = 'delete' | 'archive';
export type Status = 'active' | 'paused' | 'quarantined' | 'winding_down' | 'archived';
export type RemovalReason = 'project_already_archived' | 'emergency_pause_active' | null;
export type Project = {
  id: string; name: string; kind: ProjectKind | null; link: string | null; status: Status;
  removal: { outcome: Outcome; removable: boolean; reason: RemovalReason };
};
export type LiveProjects = { captured_at: string; changes: boolean; projects: Project[] };
export type History = Record<'ledger_entries' | 'commands' | 'credentials' | 'transitions' | 'reports' | 'actions' |
  'audit_events', number>;
export type RemovalPreview = {
  project_id: string; name: string; state: Status; outcome: Outcome; removable: boolean; reason: RemovalReason;
  history: History;
};
export type Registration = { id: string; name: string; kind: ProjectKind; link?: string };

export const kinds: { value: ProjectKind; label: string }[] = [
  { value: 'app', label: 'App' }, { value: 'game', label: 'Game' }, { value: 'service', label: 'Service' },
  { value: 'content', label: 'Content' }, { value: 'other', label: 'Other' },
];
const statuses = ['active', 'paused', 'quarantined', 'winding_down', 'archived'] as const;
const reasons = ['project_already_archived', 'emergency_pause_active', null] as const;
const historyFields = ['ledger_entries', 'commands', 'credentials', 'transitions', 'reports', 'actions', 'audit_events'] as const;
const projectId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const linkFormat = /^https:\/\/[^/?#@\s]+([/?#]\S*)?$/;

const fail = (): never => { throw new Error('Core returned an invalid project response.'); };
const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : fail());
const oneOf = <T,>(value: unknown, options: readonly T[]) => (options.includes(value as T) ? value as T : fail());
const text = (value: unknown, max: number) => (typeof value === 'string' && value.length > 0 && value.length <= max
  ? value : fail());
const id = (value: unknown) => (typeof value === 'string' && value.length <= 63 && projectId.test(value) ? value : fail());
const time = (value: unknown) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : fail());

export function liveProjectsFrom(value: unknown): LiveProjects {
  const data = object(value);
  const list = Array.isArray(data.projects) && data.projects.length <= 500 ? data.projects : fail();
  return {
    captured_at: time(data.captured_at),
    changes: typeof data.changes === 'boolean' ? data.changes : fail(),
    projects: list.map((entry) => {
      const item = object(entry);
      const removal = object(item.removal);
      return {
        id: id(item.id), name: text(item.name, 120),
        kind: item.kind === null ? null : oneOf(item.kind, kinds.map(({ value }) => value)),
        link: item.link === null ? null : typeof item.link === 'string' && linkFormat.test(item.link) ? item.link : fail(),
        status: oneOf(item.status, statuses),
        removal: {
          outcome: oneOf(removal.outcome, ['delete', 'archive'] as const),
          removable: typeof removal.removable === 'boolean' ? removal.removable : fail(),
          reason: oneOf(removal.reason, reasons),
        },
      };
    }),
  };
}

export function removalPreviewFrom(value: unknown): RemovalPreview {
  const data = object(value);
  const history = object(data.history);
  return {
    project_id: id(data.project_id), name: text(data.name, 120), state: oneOf(data.state, statuses),
    outcome: oneOf(data.outcome, ['delete', 'archive'] as const),
    removable: typeof data.removable === 'boolean' ? data.removable : fail(),
    reason: oneOf(data.reason, reasons),
    history: Object.fromEntries(historyFields.map((field) => {
      const count = history[field];
      return [field, Number.isSafeInteger(count) && (count as number) >= 0 ? count as number : fail()];
    })) as History,
  };
}

/** A suggested project ID from the name: lower case letters and digits joined by single hyphens. */
export function projectIdFrom(name: string) {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
}

/** Checks the owner's entry as Core will, so a mistake is caught before Touch ID. */
export function registrationFrom(draft: { name: string; id: string; kind?: ProjectKind; link: string }):
  Registration | { error: string } {
  const name = draft.name.trim();
  if (!name) return { error: 'Enter a name.' };
  if (name.length > 120 || name.includes('\u0000')) return { error: 'Keep the name to at most 120 characters.' };
  const id = draft.id.trim();
  if (!id || id.length > 63 || !projectId.test(id)) {
    return { error: 'The ID uses lower case letters and digits joined by single hyphens, at most 63 characters.' };
  }
  if (!draft.kind) return { error: 'Choose what kind of project it is.' };
  const link = draft.link.trim();
  if (!link) return { id, name, kind: draft.kind };
  let url: URL | undefined;
  try {
    url = new URL(link);
  } catch {
    url = undefined;
  }
  if (link.length > 512 || !linkFormat.test(link) || !url || url.protocol !== 'https:' || !url.hostname.includes('.')) {
    return { error: 'The link must be an https address, such as an App Store, Google Play or GitHub page.' };
  }
  return { id, name, kind: draft.kind, link };
}

/** Must match Core's `projectChangeMessage` byte for byte. */
export function projectChangeMessage(challenge: string, changeId: string, operation: unknown[]) {
  return `empire-mobile-project-v1\n${challenge}\n${changeId}\n${JSON.stringify(operation)}`;
}
export const registrationOperation = ({ id, name, kind, link }: Registration) => ['register', id, name, kind, link ?? null];
export const removalOperation = (id: string, outcome: Outcome) => ['remove', id, outcome];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What removal will do, in the words the confirmation shows before Touch ID. */
export function removalSummary(preview: RemovalPreview) {
  if (preview.reason === 'project_already_archived') return `${preview.name} is already archived.`;
  if (preview.reason === 'emergency_pause_active') return 'An emergency pause is active, so projects cannot be removed now.';
  if (preview.outcome === 'delete') {
    return `Deletes ${preview.name}. It has no money, commands, credentials or lifecycle history, so nothing is kept.`;
  }
  const { history } = preview;
  const kept = [
    history.ledger_entries && plural(history.ledger_entries, 'ledger entry', 'ledger entries'),
    history.credentials && plural(history.credentials, 'credential', 'credentials'),
    history.commands && plural(history.commands, 'command', 'commands'),
    history.transitions && plural(history.transitions, 'lifecycle change', 'lifecycle changes'),
    history.reports && plural(history.reports, 'report', 'reports'),
    history.actions && plural(history.actions, 'action', 'actions'),
    history.audit_events && plural(history.audit_events, 'audit record', 'audit records'),
  ].filter(Boolean);
  return `Stops and archives ${preview.name}. It has history, so it stays listed as archived with ${kept.join(', ')}.`;
}

/** Touch ID shows this in the system prompt, so it names exactly what the fingerprint confirms. */
export function changeReason(change: { register: Registration } | { remove: RemovalPreview }) {
  const clip = (name: string) => (name.length > 50 ? `${name.slice(0, 49)}…` : name);
  if ('register' in change) return `Register “${clip(change.register.name)}”`;
  return `${change.remove.outcome === 'delete' ? 'Delete' : 'Archive'} “${clip(change.remove.name)}”`;
}

export function linkHost(link: string) {
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return link;
  }
}

export const statusLabel: Record<Status, string> = {
  active: 'Active', paused: 'Paused', quarantined: 'Quarantined', winding_down: 'Winding down', archived: 'Archived',
};

export const projectErrors: Record<string, string> = {
  project_already_exists: 'A project with this ID already exists. Choose another ID.',
  change_id_conflict: 'Core already recorded a different change with this request. Start again.',
  emergency_pause_active: 'An emergency pause is active, so projects cannot change now.',
  project_not_found: 'Core no longer lists this project.',
  project_already_archived: 'This project is already archived.',
  removal_outcome_changed: 'The project gained history since you looked. Review what removal will do now and confirm again.',
  approval_signature_invalid: 'Core did not accept the Touch ID confirmation. Try again.',
  approval_key_missing: 'Project changes need a pairing with Touch ID. Revoke the session and pair again.',
  invalid_link: 'Core did not accept the link. Use an https address.',
  invalid_request: 'Core did not accept these details. Check them and try again.',
};
