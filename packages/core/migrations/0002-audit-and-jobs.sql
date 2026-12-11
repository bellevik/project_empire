CREATE TABLE empire_core.audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    action text NOT NULL,
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    actor text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    provenance text NOT NULL DEFAULT 'core-registry',
    schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0)
);

CREATE TABLE empire_core.jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    audit_event_id uuid NOT NULL UNIQUE REFERENCES empire_core.audit_events (id),
    kind text NOT NULL CHECK (kind = 'project.registered'),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'dead')),
    max_attempts smallint NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 3),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND max_attempts),
    available_at timestamptz NOT NULL DEFAULT now(),
    lease_token uuid,
    lease_expires_at timestamptz,
    last_error text CHECK (last_error IN ('handler_failed', 'lease_expired')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    provenance text NOT NULL DEFAULT 'core-registry',
    schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
    CHECK (
        (status = 'running' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status <> 'running' AND lease_token IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (status <> 'queued' OR attempts < max_attempts)
);

CREATE INDEX jobs_ready_idx ON empire_core.jobs (available_at, id) WHERE status = 'queued';
CREATE INDEX jobs_expired_idx ON empire_core.jobs (lease_expires_at, id) WHERE status = 'running';

CREATE TABLE empire_core.events (
    id uuid PRIMARY KEY REFERENCES empire_core.jobs (id),
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    type text NOT NULL,
    occurred_at timestamptz NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    provenance text NOT NULL DEFAULT 'core-worker',
    schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0)
);
