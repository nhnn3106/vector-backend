CREATE TABLE prepaid_hold_operations (
    operation_id uuid PRIMARY KEY,
    order_id uuid NOT NULL,
    operation_type varchar(32) NOT NULL DEFAULT 'PREPAID_ORDER_HOLD',
    owner_user_id uuid NOT NULL,
    order_code varchar(64) NOT NULL,
    amount numeric(19,2) NOT NULL CHECK (amount > 0),
    request_fingerprint char(64) NOT NULL,
    status varchar(32) NOT NULL DEFAULT 'PENDING',
    transaction_id bigint,
    failure_code varchar(64),
    failure_message text,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at timestamp,
    UNIQUE (order_id, operation_type),
    CHECK (operation_type = 'PREPAID_ORDER_HOLD'),
    CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED_TERMINAL')),
    CHECK ((status = 'PENDING' AND completed_at IS NULL)
        OR (status = 'SUCCEEDED' AND completed_at IS NOT NULL AND transaction_id IS NOT NULL)
        OR (status = 'FAILED_TERMINAL' AND completed_at IS NOT NULL AND failure_code IS NOT NULL))
);
