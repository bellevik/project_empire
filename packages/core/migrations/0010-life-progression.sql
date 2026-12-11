ALTER TABLE empire_core.ledger_entries
    ADD COLUMN simulated boolean NOT NULL DEFAULT false;

CREATE VIEW empire_core.financial_ledger_entries AS
SELECT * FROM empire_core.ledger_entries WHERE NOT simulated;

CREATE TABLE empire_core.life_achievement_events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
    achievement_id text NOT NULL CHECK (achievement_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    rule_version integer NOT NULL CHECK (rule_version > 0),
    transition text NOT NULL CHECK (transition IN ('earned', 'revoked')),
    previous_event_id uuid UNIQUE REFERENCES empire_core.life_achievement_events (event_id),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    basis jsonb NOT NULL CHECK (jsonb_typeof(basis) = 'object')
);

CREATE UNIQUE INDEX life_first_achievement ON empire_core.life_achievement_events (achievement_id)
    WHERE previous_event_id IS NULL;
CREATE INDEX life_latest_achievement ON empire_core.life_achievement_events (achievement_id, sequence DESC);

CREATE FUNCTION empire_core.reject_life_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Life achievement events are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER life_events_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.life_achievement_events
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_life_rewrite();
