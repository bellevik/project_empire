ALTER TABLE empire_core.projects ADD COLUMN manifest jsonb
    CHECK (jsonb_typeof(manifest) = 'object');

ALTER TABLE empire_core.audit_events ADD COLUMN report_id uuid;

CREATE TABLE empire_core.project_reports (
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    kind text NOT NULL CHECK (kind IN ('heartbeat', 'event')),
    report_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    schema_version integer NOT NULL CHECK (schema_version = 1),
    provenance text NOT NULL DEFAULT 'project-adapter',
    document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
    PRIMARY KEY (project_id, kind, report_id)
);
