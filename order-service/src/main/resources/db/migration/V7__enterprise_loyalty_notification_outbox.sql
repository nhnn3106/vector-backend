CREATE TABLE enterprise_loyalty_notification_outbox (
    event_id uuid PRIMARY KEY,
    voucher_id uuid NOT NULL REFERENCES enterprise_loyalty_vouchers(id),
    event_type varchar(80) NOT NULL,
    payload jsonb NOT NULL,
    status varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PUBLISHED')),
    attempt_count integer NOT NULL DEFAULT 0,
    next_attempt_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at timestamp,
    last_error text,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX ix_loyalty_outbox_due
    ON enterprise_loyalty_notification_outbox (status, next_attempt_at, created_at);
