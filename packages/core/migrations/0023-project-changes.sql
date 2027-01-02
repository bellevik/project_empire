-- Owner management of the project registry from the phone or a Mac script (P05-06).
-- A project registered this way has a kind and an optional store or repository link.
ALTER TABLE empire_core.projects
    ADD COLUMN kind text CHECK (kind IN ('app', 'game', 'service', 'content', 'other')),
    ADD COLUMN link text CHECK (
        link IS NULL OR (char_length(link) BETWEEN 9 AND 512 AND link ~ '^https://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$')
    );

-- Every register and remove, keyed by the caller's change id so a retried tap or script run changes nothing twice.
-- There is no foreign key to the project: removing a project without history deletes it together with its
-- registration audit rows, and this append-only record keeps what was deleted, by whom and when.
CREATE TABLE empire_core.project_changes (
    change_id uuid PRIMARY KEY,
    project_id text NOT NULL CHECK (
        char_length(project_id) BETWEEN 1 AND 63 AND project_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    ),
    change text NOT NULL CHECK (change IN ('register', 'remove')),
    outcome text NOT NULL CHECK (outcome IN ('registered', 'archived', 'deleted')),
    input jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object'),
    source text NOT NULL CHECK (source IN ('operator', 'phone')),
    provenance text NOT NULL,
    removed jsonb CHECK (jsonb_typeof(removed) = 'object'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((change = 'register') = (outcome = 'registered')),
    CHECK ((outcome = 'deleted') = (removed IS NOT NULL))
);

CREATE INDEX project_changes_project_idx ON empire_core.project_changes (project_id, recorded_at);

CREATE FUNCTION empire_core.reject_project_change_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Project changes are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER project_changes_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.project_changes
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_project_change_rewrite();
