-- One row per routine routing decision Core asked the gateway for. No request content is stored.
CREATE TABLE empire_core.gateway_routes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    task_type text NOT NULL CHECK (task_type ~ '^[a-z]+\.[a-z_]+$'),
    route text CHECK (route IN ('script', 'rules', 'local-embedding', 'local-encoder', 'remote-agent')),
    outcome text NOT NULL CHECK (outcome IN ('accepted', 'defer')),
    reason text NOT NULL CHECK (reason ~ '^[a-z_]{1,40}$'),
    policy_version integer NOT NULL CHECK (policy_version > 0),
    model_version text CHECK (model_version ~ '^[A-Za-z0-9._-]{1,32}$'),
    latency_ms integer NOT NULL CHECK (latency_ms >= 0),
    cost_sek_minor integer NOT NULL DEFAULT 0 CHECK (cost_sek_minor = 0),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((outcome = 'accepted') = (route IS NOT NULL))
);
CREATE INDEX gateway_routes_recent_idx ON empire_core.gateway_routes (recorded_at DESC);
