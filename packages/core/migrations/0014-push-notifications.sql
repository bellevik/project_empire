-- One registered device: the owner's paired phone. Revoking mobile access removes it.
CREATE TABLE empire_core.push_registration (
    singleton boolean PRIMARY KEY CHECK (singleton),
    device_token text NOT NULL CHECK (device_token ~ '^([0-9a-f]{2}){32,100}$'),
    registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Delivery outcomes. Device tokens and provider tokens are never recorded.
CREATE TABLE empire_core.push_deliveries (
    delivery_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    action_id uuid NOT NULL REFERENCES empire_core.actions (id),
    reason text NOT NULL CHECK (reason IN ('operator_test')),
    outcome text NOT NULL CHECK (outcome IN ('accepted', 'rejected', 'failed')),
    apns_status integer CHECK (apns_status BETWEEN 100 AND 599),
    apns_reason text CHECK (apns_reason ~ '^[A-Za-z]{1,64}$'),
    apns_id uuid,
    requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX push_deliveries_action_idx ON empire_core.push_deliveries (action_id, requested_at DESC);
