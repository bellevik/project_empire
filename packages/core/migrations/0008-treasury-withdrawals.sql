CREATE TABLE empire_core.treasury_goals (
    goal_id uuid PRIMARY KEY,
    priority bigint GENERATED ALWAYS AS IDENTITY UNIQUE NOT NULL
);

CREATE TABLE empire_core.treasury_goal_revisions (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    revision_id uuid UNIQUE NOT NULL,
    goal_id uuid NOT NULL REFERENCES empire_core.treasury_goals (goal_id),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND btrim(name) <> ''),
    target_sek_minor bigint NOT NULL CHECK (target_sek_minor > 0),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    actor text NOT NULL DEFAULT 'local-operator'
);
CREATE INDEX treasury_goal_revisions_latest ON empire_core.treasury_goal_revisions (goal_id, revision DESC);

INSERT INTO empire_core.treasury_goals (goal_id)
VALUES ('00000000-0000-4000-8000-000000000001');
INSERT INTO empire_core.treasury_goal_revisions (revision_id, goal_id, name, target_sek_minor)
VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'New Mac mini', 3000000);

CREATE TABLE empire_core.treasury_withdrawals (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    withdrawal_id uuid UNIQUE NOT NULL,
    goal_id uuid REFERENCES empire_core.treasury_goals (goal_id),
    amount_sek_minor bigint NOT NULL CHECK (amount_sek_minor > 0),
    occurred_on date NOT NULL,
    source_account_reference text NOT NULL CHECK (source_account_reference ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
    evidence_reference text NOT NULL CHECK (
        char_length(evidence_reference) BETWEEN 1 AND 256 AND btrim(evidence_reference) <> ''
    ),
    reverses_withdrawal_id uuid UNIQUE REFERENCES empire_core.treasury_withdrawals (withdrawal_id)
        CHECK (reverses_withdrawal_id <> withdrawal_id),
    availability_evidence_id uuid REFERENCES empire_core.treasury_evidence (evidence_id),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    actor text NOT NULL DEFAULT 'local-operator',
    UNIQUE (source_account_reference, evidence_reference),
    CHECK ((availability_evidence_id IS NULL) = (reverses_withdrawal_id IS NOT NULL))
);

ALTER TABLE empire_core.treasury_evidence
    ADD COLUMN withdrawal_revision bigint NOT NULL DEFAULT 0 CHECK (withdrawal_revision >= 0);

CREATE TABLE empire_core.treasury_goal_notices (
    goal_id uuid PRIMARY KEY REFERENCES empire_core.treasury_goals (goal_id),
    funded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TRIGGER treasury_goal_revisions_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.treasury_goal_revisions
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();

CREATE TRIGGER treasury_withdrawals_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.treasury_withdrawals
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();

CREATE TRIGGER treasury_goal_notices_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.treasury_goal_notices
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();

-- Preserve journal imports of legacy withdrawals while rejecting an already recorded source.
CREATE FUNCTION empire_core.reject_duplicate_treasury_withdrawal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.category = 'withdrawal' AND EXISTS (
        SELECT 1 FROM empire_core.treasury_withdrawals
        WHERE source_account_reference = NEW.source_system AND evidence_reference = NEW.source_reference
    ) THEN
        RAISE EXCEPTION 'Source already recorded in Treasury' USING ERRCODE = '23505',
            CONSTRAINT = 'treasury_withdrawal_source';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_treasury_withdrawal_source
BEFORE INSERT ON empire_core.ledger_entries
FOR EACH ROW EXECUTE FUNCTION empire_core.reject_duplicate_treasury_withdrawal();
