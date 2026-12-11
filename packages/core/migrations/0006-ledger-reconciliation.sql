CREATE TABLE empire_core.ledger_reconciliations (
    entry_id uuid REFERENCES empire_core.ledger_entries (entry_id),
    evidence_system text NOT NULL CHECK (evidence_system ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
    evidence_reference text NOT NULL CHECK (
        char_length(evidence_reference) BETWEEN 1 AND 256 AND btrim(evidence_reference) <> ''
    ),
    statement_match boolean NOT NULL,
    qualifying_revenue boolean NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    actor text NOT NULL DEFAULT 'local-operator',
    PRIMARY KEY (entry_id, statement_match)
);

CREATE UNIQUE INDEX ledger_statement_match_unique
    ON empire_core.ledger_reconciliations (evidence_system, evidence_reference) WHERE statement_match;

CREATE VIEW empire_core.ledger_effective_reconciliations AS
SELECT DISTINCT ON (entry_id) *,
    count(*) OVER (PARTITION BY entry_id) AS review_count
FROM empire_core.ledger_reconciliations
ORDER BY entry_id, statement_match DESC;

CREATE TABLE empire_core.ledger_month_closes (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    month date NOT NULL CHECK (extract(day FROM month) = 1),
    entry_count integer NOT NULL CHECK (entry_count >= 0),
    review_count bigint NOT NULL CHECK (review_count >= entry_count),
    evidence_reference text NOT NULL CHECK (
        char_length(evidence_reference) BETWEEN 1 AND 256 AND btrim(evidence_reference) <> ''
    ),
    tax_status text CHECK (tax_status IN ('estimated', 'confirmed')),
    tax_sek_minor bigint,
    tax_evidence_reference text CHECK (
        char_length(tax_evidence_reference) BETWEEN 1 AND 256 AND btrim(tax_evidence_reference) <> ''
    ),
    closed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    actor text NOT NULL DEFAULT 'local-operator',
    CHECK ((tax_status IS NULL) = (tax_sek_minor IS NULL) AND
           (tax_status IS NULL) = (tax_evidence_reference IS NULL)),
    UNIQUE (month, entry_count, review_count, evidence_reference)
);

CREATE TABLE empire_core.ledger_reporting_policies (
    effective_month date PRIMARY KEY CHECK (extract(day FROM effective_month) = 1),
    target_sek_minor bigint NOT NULL CHECK (target_sek_minor > 0),
    subscription_sek_minor bigint NOT NULL CHECK (subscription_sek_minor >= 0),
    qualifying_shared_cost_bps integer NOT NULL CHECK (qualifying_shared_cost_bps BETWEEN 0 AND 10000),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    actor text NOT NULL DEFAULT 'local-operator'
);

CREATE INDEX ledger_recognition_date_idx ON empire_core.ledger_entries (recognized_on);
CREATE INDEX ledger_settlement_date_idx ON empire_core.ledger_entries (settled_on) WHERE settled_on IS NOT NULL;

CREATE TRIGGER ledger_reconciliation_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.ledger_reconciliations
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();

CREATE TRIGGER ledger_month_close_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.ledger_month_closes
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();

CREATE TRIGGER ledger_policy_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.ledger_reporting_policies
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();
