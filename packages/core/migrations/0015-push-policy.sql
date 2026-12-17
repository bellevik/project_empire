-- The owner's notification policy. Times are local to time_zone. Quiet hours may cross midnight;
-- equal start and end means no quiet hours.
CREATE TABLE empire_core.push_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT true,
    time_zone text NOT NULL DEFAULT 'Europe/Stockholm' CHECK (time_zone ~ '^[A-Za-z_]+(?:/[A-Za-z0-9_+-]+){0,2}$'),
    quiet_start time NOT NULL DEFAULT '22:00',
    quiet_end time NOT NULL DEFAULT '07:00',
    -- Critical notices break through quiet hours only after the owner consents.
    critical_bypass boolean NOT NULL DEFAULT false,
    critical_bypass_consented_at timestamptz,
    -- ISO weekday, 1 = Monday.
    digest_weekday smallint NOT NULL DEFAULT 7 CHECK (digest_weekday BETWEEN 1 AND 7),
    digest_time time NOT NULL DEFAULT '18:00',
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (NOT critical_bypass OR critical_bypass_consented_at IS NOT NULL)
);
INSERT INTO empire_core.push_policy DEFAULT VALUES;

-- One row per notification-worthy fact. source_key makes each fact notify at most once.
CREATE TABLE empire_core.push_notices (
    notice_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_key text NOT NULL UNIQUE CHECK (source_key ~ '^[a-z-]+:[A-Za-z0-9-]{1,64}$'),
    category text NOT NULL CHECK (category IN ('security', 'failure', 'budget', 'blocker')),
    priority text NOT NULL CHECK (priority IN ('critical', 'urgent', 'low')),
    action_id uuid REFERENCES empire_core.actions (id),
    detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    -- sent: Apple accepted it. resolved: the fact ended before delivery. dropped: Apple refused or retries ran out.
    -- digested: included in a weekly digest.
    state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'resolved', 'dropped', 'digested')),
    settled_at timestamptz,
    CHECK ((state = 'waiting') = (settled_at IS NULL))
);
CREATE INDEX push_notices_waiting_idx ON empire_core.push_notices (detected_at) WHERE state = 'waiting';

-- Weekly digests, one per local slot date.
CREATE TABLE empire_core.push_digests (
    slot date PRIMARY KEY,
    item_count integer NOT NULL CHECK (item_count >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Deliveries now also come from the policy and the digest; those may carry no action.
ALTER TABLE empire_core.push_deliveries
    ALTER COLUMN action_id DROP NOT NULL,
    DROP CONSTRAINT push_deliveries_reason_check,
    ADD CONSTRAINT push_deliveries_reason_check CHECK (reason IN ('operator_test', 'policy', 'digest')),
    ADD COLUMN notice_id uuid REFERENCES empire_core.push_notices (notice_id),
    ADD COLUMN digest_slot date REFERENCES empire_core.push_digests (slot),
    ADD CONSTRAINT push_deliveries_source_check CHECK (
        (reason = 'operator_test' AND action_id IS NOT NULL AND notice_id IS NULL AND digest_slot IS NULL) OR
        (reason = 'policy' AND notice_id IS NOT NULL AND digest_slot IS NULL) OR
        (reason = 'digest' AND digest_slot IS NOT NULL AND notice_id IS NULL AND action_id IS NULL));
