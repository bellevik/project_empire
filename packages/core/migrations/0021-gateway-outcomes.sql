-- Verified outcomes of gateway decisions, collected automatically from sources that record a real answer (IG07).
-- Each row pairs what the model version decided (null when it abstained) with the verified label. No content: the
-- source key is a hash the source computes, and labels come from the task's fixed pair.
CREATE TABLE empire_core.gateway_outcomes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source text NOT NULL CHECK (source IN ('research_filter_review')),
    source_key text NOT NULL CHECK (source_key ~ '^[0-9a-f]{64}$'),
    task_type text NOT NULL,
    model_version text NOT NULL,
    decision text CHECK (decision ~ '^[a-z_]{1,32}$'),
    verified text NOT NULL CHECK (verified ~ '^[a-z_]{1,32}$'),
    collected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (source, source_key),
    FOREIGN KEY (task_type, model_version) REFERENCES empire_core.gateway_models (task_type, version)
);
CREATE INDEX gateway_outcomes_review_idx ON empire_core.gateway_outcomes (task_type, model_version, collected_at);
