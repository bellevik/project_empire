CREATE TABLE empire_core.sentinel_incidents (
    incident_id uuid PRIMARY KEY,
    reason text NOT NULL CHECK (reason IN ('operator_drill', 'security_incident', 'resource_limit')),
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    cleared_at timestamptz CHECK (cleared_at >= opened_at),
    opened_by text NOT NULL DEFAULT 'local-operator',
    cleared_by text,
    CHECK ((cleared_at IS NULL) = (cleared_by IS NULL))
);

CREATE TABLE empire_core.sentinel_control (
    singleton boolean PRIMARY KEY CHECK (singleton),
    incident_id uuid REFERENCES empire_core.sentinel_incidents (incident_id)
);
INSERT INTO empire_core.sentinel_control (singleton) VALUES (true);

CREATE TABLE empire_core.sentinel_targets (
    incident_id uuid NOT NULL REFERENCES empire_core.sentinel_incidents (incident_id),
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    state_at_activation text NOT NULL,
    heartbeat_interval_seconds integer NOT NULL CHECK (heartbeat_interval_seconds BETWEEN 1 AND 86400),
    transition_id uuid,
    command_id uuid,
    PRIMARY KEY (incident_id, project_id),
    FOREIGN KEY (project_id, transition_id) REFERENCES empire_core.project_lifecycle_transitions (project_id, transition_id),
    FOREIGN KEY (project_id, command_id) REFERENCES empire_core.project_commands (project_id, id)
);

CREATE INDEX project_reports_latest_heartbeat_idx
    ON empire_core.project_reports (project_id, received_at DESC, report_id DESC) WHERE kind = 'heartbeat';
