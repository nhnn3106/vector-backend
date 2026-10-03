-- C1 contract only: no fee charging and no cancellation outbox/saga.
-- Existing pickup progress is backfilled conservatively. In particular,
-- legacy PICKING_UP and ambiguous CANCELED/DELAYED rows remain UNKNOWN.

ALTER TABLE shipment_units
    ADD COLUMN IF NOT EXISTS pickup_progress varchar(32);

UPDATE shipment_units
SET pickup_progress = CASE
    WHEN status IN ('CREATED', 'ASSIGNED') THEN 'NOT_STARTED'
    WHEN status = 'PICKING_UP' THEN 'UNKNOWN'
    WHEN status IN ('PICKED_UP', 'IN_TRANSIT', 'RETURNING', 'DELIVERED', 'RETURNED') THEN 'COMPLETED'
    ELSE 'UNKNOWN'
END
WHERE pickup_progress IS NULL;

ALTER TABLE shipment_units
    ALTER COLUMN pickup_progress SET DEFAULT 'NOT_STARTED',
    ALTER COLUMN pickup_progress SET NOT NULL;

ALTER TABLE shipment_units
    DROP CONSTRAINT IF EXISTS ck_shipment_units_pickup_progress;

ALTER TABLE shipment_units
    ADD CONSTRAINT ck_shipment_units_pickup_progress
    CHECK (pickup_progress IN ('UNKNOWN', 'NOT_STARTED', 'EN_ROUTE', 'ARRIVED', 'COMPLETED'));

CREATE TABLE IF NOT EXISTS cancellation_requests (
    id uuid PRIMARY KEY,
    operation_key uuid NOT NULL,
    request_fingerprint varchar(64) NOT NULL,
    order_id uuid NOT NULL REFERENCES orders(id),
    reason_code varchar(64) NOT NULL,
    reason_note text,
    initiator_type varchar(32) NOT NULL,
    initiator_user_id uuid,
    policy_version varchar(64) NOT NULL DEFAULT 'CANCEL_POLICY_V1',
    status varchar(32) NOT NULL DEFAULT 'PENDING',
    final_action varchar(32),
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at timestamp,
    CONSTRAINT uk_cancellation_requests_operation_key UNIQUE (operation_key),
    CONSTRAINT ck_cancellation_requests_fingerprint
        CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_cancellation_requests_reason
        CHECK (reason_code IN (
            'CUSTOMER_CHANGED_MIND', 'RECIPIENT_UNAVAILABLE', 'RECIPIENT_REFUSED',
            'WRONG_ADDRESS', 'MERCHANT_REQUEST', 'DAMAGED_GOODS',
            'DRIVER_INCIDENT', 'SYSTEM_FAILURE', 'OTHER'
        )),
    CONSTRAINT ck_cancellation_requests_initiator
        CHECK (initiator_type IN ('CUSTOMER', 'MERCHANT', 'DRIVER', 'DISPATCHER', 'SUPER_ADMIN', 'SYSTEM')),
    CONSTRAINT ck_cancellation_requests_status
        CHECK (status IN ('PENDING', 'APPLIED', 'REJECTED', 'FAILED')),
    CONSTRAINT ck_cancellation_requests_final_action
        CHECK (final_action IS NULL OR final_action IN ('CANCELED', 'RETURNING', 'MIXED', 'NO_CHANGE'))
);

CREATE INDEX IF NOT EXISTS ix_cancellation_requests_order_created
    ON cancellation_requests (order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cancellation_decisions (
    id uuid PRIMARY KEY,
    request_id uuid NOT NULL REFERENCES cancellation_requests(id) ON DELETE CASCADE,
    order_id uuid NOT NULL REFERENCES orders(id),
    shipment_unit_id uuid REFERENCES shipment_units(id),
    stage varchar(32) NOT NULL,
    stage_source varchar(32) NOT NULL,
    reason_code varchar(64) NOT NULL,
    reason_note text,
    initiator_type varchar(32) NOT NULL,
    initiator_user_id uuid,
    fault_party varchar(32) NOT NULL DEFAULT 'UNDETERMINED',
    fee_amount numeric(19,2) NOT NULL DEFAULT 0,
    driver_compensation_amount numeric(19,2) NOT NULL DEFAULT 0,
    currency varchar(3) NOT NULL DEFAULT 'VND',
    policy_version varchar(64) NOT NULL DEFAULT 'CANCEL_POLICY_V1',
    status varchar(32) NOT NULL DEFAULT 'PENDING',
    payment_operation_id uuid,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at timestamp,
    CONSTRAINT ck_cancellation_decisions_stage
        CHECK (stage IN ('BEFORE_ASSIGNMENT', 'ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'AFTER_PICKUP')),
    CONSTRAINT ck_cancellation_decisions_stage_source
        CHECK (stage_source IN ('AUTHORITATIVE', 'LEGACY_INFERRED')),
    CONSTRAINT ck_cancellation_decisions_reason
        CHECK (reason_code IN (
            'CUSTOMER_CHANGED_MIND', 'RECIPIENT_UNAVAILABLE', 'RECIPIENT_REFUSED',
            'WRONG_ADDRESS', 'MERCHANT_REQUEST', 'DAMAGED_GOODS',
            'DRIVER_INCIDENT', 'SYSTEM_FAILURE', 'OTHER'
        )),
    CONSTRAINT ck_cancellation_decisions_initiator
        CHECK (initiator_type IN ('CUSTOMER', 'MERCHANT', 'DRIVER', 'DISPATCHER', 'SUPER_ADMIN', 'SYSTEM')),
    CONSTRAINT ck_cancellation_decisions_fault_party
        CHECK (fault_party IN ('CUSTOMER', 'MERCHANT', 'DRIVER', 'SYSTEM', 'NONE', 'UNDETERMINED')),
    CONSTRAINT ck_cancellation_decisions_amounts
        CHECK (fee_amount >= 0 AND driver_compensation_amount >= 0),
    CONSTRAINT ck_cancellation_decisions_status
        CHECK (status IN ('PENDING', 'APPLIED', 'REJECTED', 'FAILED'))
);

-- PostgreSQL ordinary UNIQUE constraints allow multiple NULL values. These
-- complementary partial indexes enforce one decision per physical unit and
-- at most one null-unit legacy decision inside a request.
CREATE UNIQUE INDEX IF NOT EXISTS uk_cancellation_decisions_request_unit
    ON cancellation_decisions (request_id, shipment_unit_id)
    WHERE shipment_unit_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uk_cancellation_decisions_request_legacy
    ON cancellation_decisions (request_id, order_id)
    WHERE shipment_unit_id IS NULL;

CREATE INDEX IF NOT EXISTS ix_cancellation_decisions_order_created
    ON cancellation_decisions (order_id, created_at DESC);
