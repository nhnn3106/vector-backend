-- Durable create-order idempotency and PREPAID hold orchestration state.
--
-- A PREPAID order is persisted as PAYMENT_PENDING before order-service calls
-- payment-service. Only a successful, durably recorded hold may transition the
-- order to CREATED and make it visible to Dispatcher.

CREATE TABLE order_create_operations (
    idempotency_key uuid PRIMARY KEY,
    owner_user_id uuid NOT NULL,
    request_fingerprint char(64) NOT NULL,
    order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
    status varchar(32) NOT NULL DEFAULT 'PENDING',
    http_status smallint,
    response_snapshot jsonb,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at timestamp,
    CONSTRAINT ck_order_create_operations_status
        CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED_TERMINAL')),
    CONSTRAINT ck_order_create_operations_http_status
        CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
    CONSTRAINT ck_order_create_operations_completion
        CHECK (
            (status = 'PENDING'
                AND completed_at IS NULL
                AND http_status IS NULL
                AND response_snapshot IS NULL)
            OR
            (status IN ('SUCCEEDED', 'FAILED_TERMINAL')
                AND completed_at IS NOT NULL
                AND http_status IS NOT NULL
                AND response_snapshot IS NOT NULL)
        )
);

CREATE INDEX ix_order_create_operations_owner_created
    ON order_create_operations (owner_user_id, created_at DESC);

CREATE TABLE prepaid_hold_intents (
    operation_id uuid PRIMARY KEY,
    order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
    create_idempotency_key uuid NOT NULL UNIQUE
        REFERENCES order_create_operations(idempotency_key),
    owner_user_id uuid NOT NULL,
    order_code varchar(64) NOT NULL,
    amount numeric(19,2) NOT NULL,
    status varchar(32) NOT NULL DEFAULT 'PENDING',
    attempt_count integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL,
    next_attempt_at timestamp,
    last_attempt_at timestamp,
    last_error_code varchar(64),
    last_error_message text,
    payment_transaction_id bigint,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at timestamp,
    CONSTRAINT ck_prepaid_hold_intents_amount
        CHECK (amount > 0),
    CONSTRAINT ck_prepaid_hold_intents_status
        CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'FAILED_TERMINAL')),
    CONSTRAINT ck_prepaid_hold_intents_attempts
        CHECK (attempt_count >= 0 AND max_attempts > 0 AND attempt_count <= max_attempts),
    CONSTRAINT ck_prepaid_hold_intents_completion
        CHECK (
            (status IN ('PENDING', 'FAILED_RETRYABLE') AND completed_at IS NULL)
            OR
            (status IN ('SUCCEEDED', 'FAILED_TERMINAL') AND completed_at IS NOT NULL)
        ),
    CONSTRAINT ck_prepaid_hold_intents_retry_schedule
        CHECK (
            (status = 'FAILED_RETRYABLE' AND next_attempt_at IS NOT NULL)
            OR
            (status <> 'FAILED_RETRYABLE')
        )
);

CREATE INDEX ix_prepaid_hold_intents_retry_due
    ON prepaid_hold_intents (next_attempt_at, created_at)
    WHERE status IN ('PENDING', 'FAILED_RETRYABLE');

CREATE INDEX ix_prepaid_hold_intents_status_updated
    ON prepaid_hold_intents (status, updated_at DESC);
