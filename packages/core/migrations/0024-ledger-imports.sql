-- Payout report imports (P22-04). Each import keeps the report it parsed, the options it was given and the entries
-- it produced, so a retry with the same import ID replays the receipt and the evidence can be re-read later.
CREATE TABLE empire_core.ledger_imports (
    import_id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES empire_core.projects (id),
    format text NOT NULL CHECK (format IN ('app-store', 'ad-payments', 'payouts')),
    report_sha256 text NOT NULL CHECK (report_sha256 ~ '^[0-9a-f]{64}$'),
    report text NOT NULL CHECK (char_length(report) BETWEEN 1 AND 1048576),
    input jsonb NOT NULL,
    entries jsonb NOT NULL CHECK (jsonb_typeof(entries) = 'array'),
    source text NOT NULL CHECK (source IN ('operator', 'phone')),
    provenance text NOT NULL CHECK (char_length(provenance) BETWEEN 1 AND 64),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE INDEX ledger_imports_project_idx ON empire_core.ledger_imports (project_id, recorded_at);

CREATE TRIGGER ledger_imports_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.ledger_imports
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();
