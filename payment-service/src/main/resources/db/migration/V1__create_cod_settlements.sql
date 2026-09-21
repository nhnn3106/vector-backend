-- IF NOT EXISTS: databases that already ran a build with Hibernate ddl-auto=update
-- have this table before Flyway is baselined.
CREATE TABLE IF NOT EXISTS cod_settlements (
    id BIGSERIAL PRIMARY KEY,
    order_id VARCHAR(100) NOT NULL,
    driver_user_id VARCHAR(100) NOT NULL,
    fleet_driver_id VARCHAR(100) NOT NULL,
    business_user_id VARCHAR(100) NOT NULL,
    order_code VARCHAR(100),
    amount NUMERIC(19, 2) NOT NULL,
    state VARCHAR(24) NOT NULL,
    winning_reference_code VARCHAR(100),
    settled_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    version BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT uk_cod_settlement_order_driver UNIQUE (order_id, driver_user_id),
    CONSTRAINT ck_cod_settlement_amount_positive CHECK (amount > 0),
    CONSTRAINT ck_cod_settlement_state CHECK (
        state IN ('OPEN', 'CASH_SETTLED', 'QR_SETTLED', 'CANCELLED')
    )
);

CREATE INDEX IF NOT EXISTS idx_cod_settlement_lookup
    ON cod_settlements (order_id, driver_user_id);

CREATE INDEX IF NOT EXISTS idx_cod_settlement_state
    ON cod_settlements (state);

CREATE UNIQUE INDEX IF NOT EXISTS uk_cod_settlement_winning_reference
    ON cod_settlements (winning_reference_code)
    WHERE winning_reference_code IS NOT NULL;

-- Legacy databases already have this table when Flyway baselines them. A
-- clean database gets the same uniqueness from the JPA mapping after V1.
DO $$
BEGIN
    IF to_regclass('public.payment_transactions') IS NOT NULL THEN
        CREATE UNIQUE INDEX IF NOT EXISTS uk_payment_transaction_reference_code
            ON payment_transactions (reference_code)
            WHERE reference_code IS NOT NULL;
    END IF;
END $$;
