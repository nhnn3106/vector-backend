CREATE TABLE enterprise_loyalty_vouchers (
    id uuid PRIMARY KEY,
    code varchar(64) NOT NULL UNIQUE,
    enterprise_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    source_period_start timestamp NOT NULL,
    source_period_end timestamp NOT NULL,
    delivered_order_count integer NOT NULL CHECK (delivered_order_count > 0),
    historical_average_base_shipping_fee numeric(19,6) NOT NULL CHECK (historical_average_base_shipping_fee >= 0),
    milestone_order_count integer NOT NULL CHECK (milestone_order_count > 0),
    milestone_rate numeric(8,6) NOT NULL CHECK (milestone_rate > 0 AND milestone_rate <= 1),
    voucher_amount numeric(19,2) NOT NULL CHECK (voucher_amount >= 0),
    minimum_eligible_base_shipping_fee numeric(19,2) NOT NULL CHECK (minimum_eligible_base_shipping_fee >= 0),
    status varchar(32) NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','USED','EXPIRED','SUPERSEDED')),
    issued_at timestamp NOT NULL,
    expires_at timestamp NOT NULL,
    used_at timestamp,
    used_order_id uuid REFERENCES orders(id),
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (enterprise_id, source_period_start, source_period_end),
    CHECK (source_period_end > source_period_start AND expires_at > issued_at),
    CHECK ((status = 'USED' AND used_at IS NOT NULL AND used_order_id IS NOT NULL)
        OR (status <> 'USED' AND used_at IS NULL AND used_order_id IS NULL))
);
CREATE INDEX ix_enterprise_loyalty_owner_status_expiry
    ON enterprise_loyalty_vouchers (owner_user_id, status, expires_at);

ALTER TABLE orders ADD COLUMN loyalty_voucher_id uuid REFERENCES enterprise_loyalty_vouchers(id);
ALTER TABLE orders ADD COLUMN loyalty_voucher_code varchar(64);
ALTER TABLE orders ADD COLUMN loyalty_voucher_amount numeric(19,2) NOT NULL DEFAULT 0 CHECK (loyalty_voucher_amount >= 0);
