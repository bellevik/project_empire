CREATE TABLE empire_core.ledger_entries (
    entry_id uuid PRIMARY KEY,
    project_id text REFERENCES empire_core.projects (id),
    category text NOT NULL CHECK (category IN (
        'revenue', 'refund', 'fee', 'direct_cost', 'shared_infrastructure', 'ai_subscription', 'api_spend',
        'capital_contribution', 'withdrawal', 'transfer', 'realized_investment_pl', 'unrealized_investment_pl',
        'gambling_pl', 'tax', 'reserve'
    )),
    amount_minor bigint NOT NULL CHECK (amount_minor <> 0 AND amount_minor > '-9223372036854775808'::bigint),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    recognized_on date NOT NULL,
    settled_on date,
    source_system text NOT NULL CHECK (source_system ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
    source_reference text NOT NULL CHECK (
        char_length(source_reference) BETWEEN 1 AND 256 AND btrim(source_reference) <> ''
    ),
    fx_rate numeric(30, 15),
    fx_rate_date date,
    fx_source text CHECK (char_length(fx_source) BETWEEN 1 AND 256 AND btrim(fx_source) <> ''),
    amount_sek_minor bigint GENERATED ALWAYS AS (
        round(amount_minor * coalesce(fx_rate, 1))::bigint
    ) STORED CHECK (amount_sek_minor > '-9223372036854775808'::bigint),
    reverses_entry_id uuid UNIQUE REFERENCES empire_core.ledger_entries (entry_id)
        CHECK (reverses_entry_id <> entry_id),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (source_system, source_reference),
    CHECK (
        (currency = 'SEK' AND fx_rate IS NULL AND fx_rate_date IS NULL AND fx_source IS NULL)
        OR (currency <> 'SEK' AND fx_rate IS NOT NULL AND fx_rate > 0
            AND fx_rate_date IS NOT NULL AND fx_source IS NOT NULL)
    )
);

CREATE FUNCTION empire_core.reject_ledger_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Ledger entries are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER ledger_entries_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON empire_core.ledger_entries
FOR EACH STATEMENT EXECUTE FUNCTION empire_core.reject_ledger_rewrite();

ALTER TABLE empire_core.audit_events
    ALTER COLUMN project_id DROP NOT NULL,
    ADD COLUMN ledger_entry_id uuid UNIQUE REFERENCES empire_core.ledger_entries (entry_id),
    ADD CONSTRAINT audit_event_scope CHECK (
        (action = 'ledger.entry.recorded' AND ledger_entry_id IS NOT NULL)
        OR (action <> 'ledger.entry.recorded' AND project_id IS NOT NULL AND ledger_entry_id IS NULL)
    );
