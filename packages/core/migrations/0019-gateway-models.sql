-- Model versions per gateway task, and the review trail behind every change (IG07). One version per task is
-- active; the gateway uses only results from it. Shadow versions are evaluated beside it and never serve.
CREATE TABLE empire_core.gateway_models (
    task_type text NOT NULL CHECK (task_type ~ '^[a-z]+\.[a-z_]+$'),
    version text NOT NULL CHECK (version ~ '^[A-Za-z0-9._-]{1,32}$'),
    provider text NOT NULL CHECK (provider IN ('script', 'rules', 'local-embedding', 'local-encoder')),
    status text NOT NULL CHECK (status IN ('active', 'shadow', 'retired')),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (task_type, version)
);
CREATE UNIQUE INDEX gateway_models_one_active_idx ON empire_core.gateway_models (task_type) WHERE status = 'active';

-- The rules version the worker serves today.
INSERT INTO empire_core.gateway_models (task_type, version, provider, status) VALUES
    ('logs.severity', '1', 'rules', 'active'),
    ('actions.triage', '1', 'rules', 'active'),
    ('research.relevance', '1', 'rules', 'active'),
    ('research.duplicate', '1', 'rules', 'active');

-- Aggregate metrics only: no request content, cases or labels from real requests.
CREATE TABLE empire_core.gateway_model_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    task_type text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('shadow_evaluated', 'promoted', 'rolled_back', 'drift_alert', 'drift_stable')),
    -- The candidate for shadow_evaluated and promoted, the reviewed active version for drift events, and the
    -- restored version for rolled_back.
    version text NOT NULL,
    -- The active version a shadow evaluation compared against, or the version a promotion or rollback replaced.
    previous_version text,
    eligible boolean,
    reasons text[] NOT NULL DEFAULT '{}' CHECK (array_position(reasons, NULL) IS NULL),
    metrics jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metrics) = 'object'),
    review_policy_version integer NOT NULL CHECK (review_policy_version > 0),
    actor text NOT NULL CHECK (actor IN ('owner', 'core')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (task_type, version) REFERENCES empire_core.gateway_models (task_type, version),
    FOREIGN KEY (task_type, previous_version) REFERENCES empire_core.gateway_models (task_type, version),
    CHECK ((kind = 'shadow_evaluated') = (eligible IS NOT NULL)),
    CHECK (kind IN ('drift_alert', 'drift_stable') OR previous_version IS NOT NULL)
);
CREATE INDEX gateway_model_events_task_idx ON empire_core.gateway_model_events (task_type, id DESC);
