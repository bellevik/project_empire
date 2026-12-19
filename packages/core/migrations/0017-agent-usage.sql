-- Usage the owner reads from the agent's own status screen. The CLIs report per-turn tokens only, so these
-- snapshots are the only source for how much of a window is used. They are owner-reported, never inferred.
CREATE TABLE empire_core.agent_usage_snapshots (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    agent text NOT NULL CHECK (agent IN ('codex', 'claude')),
    usage_window text NOT NULL CHECK (usage_window IN ('five_hour', 'weekly')),
    used_percent numeric(5, 2) NOT NULL CHECK (used_percent BETWEEN 0 AND 100),
    resets_at timestamptz NOT NULL,
    reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    source text NOT NULL DEFAULT 'owner' CHECK (source = 'owner'),
    CHECK (resets_at > reported_at - interval '1 minute'),
    CHECK (resets_at <= reported_at + CASE usage_window WHEN 'five_hour' THEN interval '5 hours' ELSE interval '7 days' END
        + interval '1 minute')
);
CREATE INDEX agent_usage_latest_idx ON empire_core.agent_usage_snapshots (agent, usage_window, reported_at DESC, id DESC);
