ALTER TABLE empire_core.projects ADD COLUMN lifecycle_state text NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'paused', 'quarantined', 'winding_down', 'archived'));

ALTER TABLE empire_core.project_commands ADD COLUMN superseded_at timestamptz,
    ADD CHECK (superseded_at IS NULL OR outcome IS NULL);

CREATE TABLE empire_core.project_lifecycle_transitions (
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    transition_id uuid NOT NULL,
    input jsonb NOT NULL,
    previous_state text NOT NULL,
    state text NOT NULL,
    command_id uuid,
    audit_event_id uuid NOT NULL UNIQUE REFERENCES empire_core.audit_events (id),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (project_id, transition_id),
    FOREIGN KEY (project_id, command_id) REFERENCES empire_core.project_commands (project_id, id)
);

CREATE INDEX project_lifecycle_latest_idx
    ON empire_core.project_lifecycle_transitions (project_id, recorded_at DESC, transition_id DESC);
