-- Real coding-agent runs record which adapter ran and the token usage its CLI reported, when it reported any.
ALTER TABLE empire_core.scheduler_runs
    ADD COLUMN agent text CHECK (agent IN ('codex', 'claude')),
    ADD COLUMN usage jsonb CHECK (usage IS NULL OR (jsonb_typeof(usage) = 'object'
        AND usage ?& ARRAY['input_tokens', 'cached_input_tokens', 'output_tokens']));
