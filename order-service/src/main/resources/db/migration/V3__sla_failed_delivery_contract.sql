-- Contract foundation only. No SLA backfill, late detection, redelivery,
-- payment action, fee, penalty, or compensation is introduced here.

CREATE TABLE IF NOT EXISTS shipment_unit_sla_snapshots (
    id uuid PRIMARY KEY,
    shipment_unit_id uuid NOT NULL REFERENCES shipment_units(id),
    sla_policy_version varchar(64) NOT NULL,
    service_type varchar(32) NOT NULL,
    sla_start_rule varchar(32) NOT NULL,
    sla_start_at timestamp NOT NULL,
    route_estimate_seconds bigint NOT NULL,
    route_estimate_source varchar(64) NOT NULL,
    route_estimate_calculated_at timestamp NOT NULL,
    route_multiplier numeric(8,4) NOT NULL,
    fixed_buffer_seconds bigint NOT NULL,
    sla_duration_seconds bigint NOT NULL,
    sla_deadline_at timestamp NOT NULL,
    grace_period_seconds bigint NOT NULL,
    effective_deadline_at timestamp NOT NULL,
    effective_on_time_deadline timestamp NOT NULL,
    sla_status varchar(32) NOT NULL,
    snapshot_created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_shipment_unit_sla_snapshots_unit UNIQUE (shipment_unit_id),
    CONSTRAINT ck_sla_snapshot_service_type CHECK (service_type IN ('STANDARD', 'EXPRESS')),
    CONSTRAINT ck_sla_snapshot_start_rule CHECK (sla_start_rule = 'PICKUP_COMPLETED_AT'),
    CONSTRAINT ck_sla_snapshot_status CHECK (sla_status IN (
        'NOT_STARTED', 'RUNNING', 'AT_RISK', 'BREACHED', 'MET', 'EXCLUDED', 'CANCELED'
    )),
    CONSTRAINT ck_sla_snapshot_nonnegative CHECK (
        route_estimate_seconds >= 0
        AND fixed_buffer_seconds >= 0
        AND sla_duration_seconds >= 0
        AND grace_period_seconds >= 0
        AND route_multiplier > 0
    )
);

CREATE INDEX IF NOT EXISTS ix_sla_snapshots_status_deadline
    ON shipment_unit_sla_snapshots (sla_status, effective_deadline_at);

CREATE TABLE IF NOT EXISTS failed_delivery_attempts (
    attempt_id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    shipment_unit_id uuid NOT NULL REFERENCES shipment_units(id),
    delivery_cycle_id uuid NOT NULL,
    delivery_stop_id uuid NOT NULL,
    manifest_id uuid,
    driver_id uuid,
    attempt_number integer NOT NULL,
    counts_toward_attempt_limit boolean NOT NULL,
    reason_code varchar(64) NOT NULL,
    reported_at timestamp NOT NULL,
    attempted_at timestamp NOT NULL,
    actor_type varchar(32) NOT NULL,
    actor_id uuid,
    gps_context jsonb NOT NULL DEFAULT '{}'::jsonb,
    context_references jsonb NOT NULL DEFAULT '{}'::jsonb,
    evidence_references jsonb NOT NULL DEFAULT '[]'::jsonb,
    delay_fault_party varchar(32) NOT NULL,
    attribution_status varchar(32) NOT NULL,
    attempt_status varchar(32) NOT NULL,
    final_decision varchar(32),
    decision_by uuid,
    decision_at timestamp,
    decision_custody_state varchar(32),
    decision_review jsonb NOT NULL DEFAULT '{}'::jsonb,
    policy_version varchar(64) NOT NULL,
    idempotency_key varchar(160) NOT NULL,
    request_fingerprint varchar(64) NOT NULL,
    CONSTRAINT uk_failed_delivery_attempts_idempotency UNIQUE (idempotency_key),
    CONSTRAINT ck_failed_attempt_number CHECK (attempt_number > 0),
    CONSTRAINT ck_failed_attempt_reason CHECK (reason_code IN (
        'RECIPIENT_UNAVAILABLE', 'WRONG_ADDRESS', 'ACCESS_RESTRICTED',
        'ROAD_ACCESS_BLOCKED', 'RECIPIENT_REFUSED', 'GOODS_DAMAGED',
        'DRIVER_INCIDENT', 'VEHICLE_BREAKDOWN', 'SYSTEM_FAILURE',
        'ROUTING_FAILURE', 'OTHER', 'UNDETERMINED'
    )),
    CONSTRAINT ck_failed_attempt_fault_party CHECK (delay_fault_party IN (
        'NONE', 'DRIVER', 'CUSTOMER', 'MERCHANT', 'SYSTEM', 'EXTERNAL', 'UNDETERMINED'
    )),
    CONSTRAINT ck_failed_attempt_attribution CHECK (attribution_status IN (
        'PENDING_REVIEW', 'CONFIRMED'
    )),
    CONSTRAINT ck_failed_attempt_status CHECK (attempt_status IN (
        'REPORTED', 'EVIDENCE_PENDING', 'UNDER_REVIEW', 'CONFIRMED', 'REJECTED', 'DECIDED'
    )),
    CONSTRAINT ck_failed_attempt_decision CHECK (final_decision IS NULL OR final_decision IN (
        'REDELIVERY_APPROVED', 'RETURN_APPROVED', 'MANUAL_REVIEW_REQUIRED', 'NO_ACTION'
    )),
    CONSTRAINT ck_failed_attempt_fingerprint CHECK (request_fingerprint ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS idx_failed_attempts_unit_cycle
    ON failed_delivery_attempts (shipment_unit_id, delivery_cycle_id, reported_at DESC);

CREATE INDEX IF NOT EXISTS idx_failed_attempts_order_reported
    ON failed_delivery_attempts (order_id, reported_at DESC);

-- Serialize concurrent business-attempt allocation without preventing
-- multiple technical recovery records from referencing the same attempt.
CREATE UNIQUE INDEX IF NOT EXISTS uk_failed_business_attempt_number
    ON failed_delivery_attempts (shipment_unit_id, delivery_cycle_id, attempt_number)
    WHERE counts_toward_attempt_limit = true;
