-- Core raises Action Center items itself, starting with gateway model drift alerts (IG07). A Core item has no
-- project or project event; it points at the drift alert that raised it. Project items are unchanged.
ALTER TABLE empire_core.gateway_model_events ADD CONSTRAINT gateway_model_events_id_kind_key UNIQUE (id, kind);

ALTER TABLE empire_core.actions
    ALTER COLUMN project_id DROP NOT NULL,
    ALTER COLUMN source_event_id DROP NOT NULL,
    ADD COLUMN model_event_id bigint UNIQUE;

ALTER TABLE empire_core.actions
    ADD COLUMN model_event_kind text
        GENERATED ALWAYS AS (CASE WHEN model_event_id IS NOT NULL THEN 'drift_alert' END) STORED,
    ADD CONSTRAINT actions_model_event_fkey FOREIGN KEY (model_event_id, model_event_kind)
        REFERENCES empire_core.gateway_model_events (id, kind),
    -- Exactly one source: a project event, or a Core drift alert.
    ADD CONSTRAINT actions_one_source CHECK (
        (project_id IS NOT NULL AND source_event_id IS NOT NULL AND model_event_id IS NULL)
        OR (project_id IS NULL AND source_event_id IS NULL AND model_event_id IS NOT NULL)
    );

-- Audit rows for a Core item and its decisions carry the action, not a project.
ALTER TABLE empire_core.audit_events
    DROP CONSTRAINT audit_event_scope,
    ADD CONSTRAINT audit_event_scope CHECK (
        (action = 'ledger.entry.recorded' AND ledger_entry_id IS NOT NULL)
        OR (action <> 'ledger.entry.recorded' AND ledger_entry_id IS NULL
            AND (project_id IS NOT NULL OR (action LIKE 'action.%' AND action_id IS NOT NULL)))
    );
