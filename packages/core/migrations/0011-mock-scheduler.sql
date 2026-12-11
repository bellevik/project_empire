CREATE TYPE empire_core.scheduler_task_status AS ENUM
    ('queued', 'ready', 'running', 'verifying', 'review', 'complete', 'retry_wait', 'blocked', 'failed', 'canceled');

CREATE TABLE empire_core.scheduler_control (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    paused boolean NOT NULL DEFAULT false
);

INSERT INTO empire_core.scheduler_control DEFAULT VALUES;

CREATE TABLE empire_core.scheduler_tasks (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
    input jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object'),
    route jsonb NOT NULL CHECK (jsonb_typeof(route) = 'object'),
    status empire_core.scheduler_task_status NOT NULL,
    reason text,
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    active_run_id uuid,
    lease_expires_at timestamptz,
    cancel_requested boolean NOT NULL DEFAULT false,
    CHECK ((status IN ('running', 'verifying', 'review')) = (active_run_id IS NOT NULL)),
    CHECK ((active_run_id IS NULL) = (lease_expires_at IS NULL)),
    CHECK (NOT cancel_requested OR active_run_id IS NOT NULL),
    CHECK (status NOT IN ('queued', 'ready', 'retry_wait') OR attempts < 3)
);

CREATE TABLE empire_core.scheduler_dependencies (
    task_id text REFERENCES empire_core.scheduler_tasks (id),
    depends_on text REFERENCES empire_core.scheduler_tasks (id),
    PRIMARY KEY (task_id, depends_on),
    CHECK (task_id <> depends_on)
);

CREATE TABLE empire_core.scheduler_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id text NOT NULL REFERENCES empire_core.scheduler_tasks (id),
    attempt smallint NOT NULL CHECK (attempt BETWEEN 1 AND 3),
    started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    finished_at timestamptz,
    outcome text CHECK (outcome IN ('succeeded', 'cli_failure', 'failed_checks', 'usage_limit',
        'timeout', 'lease_expired', 'interrupted', 'canceled', 'invalid_output')),
    session_id uuid,
    cli_result text CHECK (cli_result IN ('completed', 'cli_failure', 'usage_limit', 'timeout', 'interrupted', 'invalid_output')),
    cli_exit_code integer CHECK (cli_exit_code BETWEEN 0 AND 255),
    verification_exit_code integer CHECK (verification_exit_code BETWEEN 0 AND 255),
    verification_passed boolean,
    UNIQUE (task_id, attempt),
    UNIQUE (task_id, id),
    CHECK ((finished_at IS NULL) = (outcome IS NULL)),
    CHECK (outcome <> 'succeeded' OR (cli_result = 'completed' AND cli_exit_code = 0 AND session_id IS NOT NULL
        AND verification_passed AND verification_exit_code = 0) IS TRUE)
);

ALTER TABLE empire_core.scheduler_tasks
    ADD FOREIGN KEY (id, active_run_id) REFERENCES empire_core.scheduler_runs (task_id, id);

CREATE TABLE empire_core.scheduler_events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    task_id text NOT NULL REFERENCES empire_core.scheduler_tasks (id),
    run_id uuid,
    status empire_core.scheduler_task_status NOT NULL,
    reason text,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    FOREIGN KEY (task_id, run_id) REFERENCES empire_core.scheduler_runs (task_id, id)
);

CREATE UNIQUE INDEX scheduler_single_active_slot ON empire_core.scheduler_tasks ((true))
    WHERE active_run_id IS NOT NULL;
CREATE INDEX scheduler_task_queue ON empire_core.scheduler_tasks (available_at, id)
    WHERE status IN ('queued', 'ready', 'retry_wait');
CREATE INDEX scheduler_event_history ON empire_core.scheduler_events (task_id, sequence);

CREATE FUNCTION empire_core.reject_scheduler_event_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Scheduler events are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER scheduler_events_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.scheduler_events
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_scheduler_event_rewrite();
