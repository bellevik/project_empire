-- The paired phone's public Secure Enclave key (P05-05). It lets the phone renew its session with Touch ID after a
-- session expires or Core restarts, without a new pairing code. Only the public point is stored; sessions stay in
-- memory. Revoking phone access deletes the row.
CREATE TABLE empire_core.mobile_enrollment (
    singleton boolean PRIMARY KEY CHECK (singleton),
    device_key text NOT NULL CHECK (device_key ~ '^[A-Za-z0-9_-]{87}$'),
    enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
