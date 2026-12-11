CREATE TABLE empire_core.actions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id text NOT NULL,
    source_event_id uuid NOT NULL,
    source_kind text GENERATED ALWAYS AS ('event'::text) STORED,
    document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
    created_at timestamptz NOT NULL,
    deadline_at timestamptz NOT NULL CHECK (deadline_at > created_at),
    approval_expires_at timestamptz CHECK (approval_expires_at > created_at AND approval_expires_at <= deadline_at),
    FOREIGN KEY (project_id, source_kind, source_event_id)
        REFERENCES empire_core.project_reports (project_id, kind, report_id),
    UNIQUE (project_id, source_event_id)
);

CREATE TABLE empire_core.action_decisions (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    action_id uuid NOT NULL REFERENCES empire_core.actions (id),
    decision_id uuid NOT NULL,
    document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
    decision text GENERATED ALWAYS AS (document ->> 'decision') STORED NOT NULL
        CHECK (decision IN ('approve', 'reject', 'defer', 'complete_manually', 'request_research')),
    decided_at timestamptz NOT NULL,
    UNIQUE (action_id, decision_id)
);

CREATE INDEX action_decisions_latest ON empire_core.action_decisions (action_id, sequence DESC);

ALTER TABLE empire_core.audit_events
    ADD COLUMN action_id uuid REFERENCES empire_core.actions (id),
    ADD COLUMN action_decision_id uuid,
    ADD FOREIGN KEY (action_id, action_decision_id)
        REFERENCES empire_core.action_decisions (action_id, decision_id),
    ADD UNIQUE (action_id, action_decision_id),
    ADD CHECK (action_decision_id IS NULL OR action_id IS NOT NULL);

CREATE FUNCTION empire_core.reject_action_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Action proposals and decisions are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER actions_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.actions
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_action_rewrite();

CREATE TRIGGER action_decisions_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.action_decisions
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_action_rewrite();
