CREATE TABLE empire_core.project_credentials (
    project_id text PRIMARY KEY REFERENCES empire_core.projects (id),
    token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
    expires_at timestamptz NOT NULL
);

ALTER TABLE empire_core.audit_events ADD COLUMN command_id uuid;

CREATE TABLE empire_core.project_commands (
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    id uuid NOT NULL,
    type text NOT NULL CHECK (type IN ('pause', 'resume')),
    ttl_seconds integer NOT NULL CHECK (ttl_seconds BETWEEN 1 AND 3600),
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    outcome text CHECK (outcome IN ('applied', 'rejected')),
    acknowledged_at timestamptz,
    CHECK ((outcome IS NULL) = (acknowledged_at IS NULL)),
    CHECK (acknowledged_at < expires_at),
    PRIMARY KEY (project_id, id)
);

CREATE INDEX project_commands_pending_idx
    ON empire_core.project_commands (project_id, created_at, id) WHERE outcome IS NULL;
