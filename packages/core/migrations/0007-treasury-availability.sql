CREATE TABLE empire_core.treasury_evidence (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    evidence_id uuid NOT NULL UNIQUE,
    reconciliation_month date NOT NULL,
    journal_entry_count bigint NOT NULL CHECK (journal_entry_count >= 0),
    journal_review_count bigint NOT NULL CHECK (journal_review_count >= 0),
    ledger_close_count bigint NOT NULL CHECK (ledger_close_count >= 0),
    recognized_entry_count bigint NOT NULL CHECK (recognized_entry_count BETWEEN 0 AND journal_entry_count),
    settled_entry_count bigint NOT NULL CHECK (settled_entry_count BETWEEN 0 AND journal_entry_count),
    eligible_liquid_cash_sek_minor bigint CHECK (eligible_liquid_cash_sek_minor >= 0),
    outstanding_obligations_sek_minor bigint CHECK (outstanding_obligations_sek_minor >= 0),
    protected_operating_reserves_sek_minor bigint CHECK (protected_operating_reserves_sek_minor >= 0),
    cash_evidence_reference text CHECK (
        char_length(cash_evidence_reference) BETWEEN 1 AND 256 AND btrim(cash_evidence_reference) <> ''
    ),
    tax_status text CHECK (tax_status IN ('estimated', 'confirmed')),
    total_tax_sek_minor bigint CHECK (total_tax_sek_minor >= 0),
    tax_evidence_reference text CHECK (
        char_length(tax_evidence_reference) BETWEEN 1 AND 256 AND btrim(tax_evidence_reference) <> ''
    ),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    actor text NOT NULL DEFAULT 'local-operator',
    CHECK ((eligible_liquid_cash_sek_minor IS NULL) = (outstanding_obligations_sek_minor IS NULL)
       AND (eligible_liquid_cash_sek_minor IS NULL) = (protected_operating_reserves_sek_minor IS NULL)
       AND (eligible_liquid_cash_sek_minor IS NULL) = (cash_evidence_reference IS NULL)),
    CHECK ((tax_status IS NULL) = (total_tax_sek_minor IS NULL)
       AND (tax_status IS NULL) = (tax_evidence_reference IS NULL))
);

CREATE TRIGGER treasury_evidence_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.treasury_evidence
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();
