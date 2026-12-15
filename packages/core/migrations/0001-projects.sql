CREATE TABLE empire_core.projects (
    id text PRIMARY KEY CHECK (
        char_length(id) BETWEEN 1 AND 63 AND id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    ),
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    provenance text NOT NULL DEFAULT 'core-registry',
    schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0)
);
