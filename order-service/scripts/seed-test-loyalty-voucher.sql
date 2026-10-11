\set ON_ERROR_STOP on

SELECT EXISTS (
    SELECT 1 FROM orders
    WHERE customer_id = :'owner_user_id'::uuid AND enterprise_id = :'enterprise_id'::uuid
) AS ownership_valid \gset
\if :ownership_valid
\else
  \echo 'Owner/enterprise pair was not found in orders'
  \quit 3
\endif

INSERT INTO enterprise_loyalty_vouchers (
    id, code, enterprise_id, owner_user_id, source_period_start, source_period_end,
    delivered_order_count, historical_average_base_shipping_fee,
    milestone_order_count, milestone_rate, voucher_amount,
    minimum_eligible_base_shipping_fee, status, issued_at, expires_at
) VALUES (
    gen_random_uuid(), 'EV-TEST-LOYALTY-001', :'enterprise_id'::uuid, :'owner_user_id'::uuid,
    TIMESTAMP '2000-01-01 00:00:00', TIMESTAMP '2000-02-01 00:00:00',
    20, :'minimum_fee'::numeric, 20, 0.20, :'voucher_amount'::numeric,
    :'minimum_fee'::numeric, 'AVAILABLE', CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP + (:'expiry_days' || ' days')::interval
)
ON CONFLICT (code) DO UPDATE SET
    enterprise_id = EXCLUDED.enterprise_id,
    owner_user_id = EXCLUDED.owner_user_id,
    status = 'AVAILABLE', used_at = NULL, used_order_id = NULL,
    voucher_amount = EXCLUDED.voucher_amount,
    minimum_eligible_base_shipping_fee = EXCLUDED.minimum_eligible_base_shipping_fee,
    issued_at = EXCLUDED.issued_at, expires_at = EXCLUDED.expires_at,
    updated_at = CURRENT_TIMESTAMP;

INSERT INTO enterprise_loyalty_notification_outbox (event_id, voucher_id, event_type, payload)
SELECT '00000000-0000-0000-0000-000000000701'::uuid, id,
       'enterprise.loyalty.voucher.issued',
       jsonb_build_object(
           'eventId', '00000000-0000-0000-0000-000000000701',
           'occurredAt', CURRENT_TIMESTAMP::text, 'voucherId', id::text,
           'voucherCode', code, 'enterpriseId', enterprise_id::text,
           'ownerUserId', owner_user_id::text, 'voucherAmount', voucher_amount,
           'minimumEligibleBaseShippingFee', minimum_eligible_base_shipping_fee,
           'expiresAt', expires_at::text)
FROM enterprise_loyalty_vouchers WHERE code = 'EV-TEST-LOYALTY-001'
ON CONFLICT (event_id) DO UPDATE SET
    voucher_id = EXCLUDED.voucher_id, payload = EXCLUDED.payload,
    status = 'PENDING', attempt_count = 0, next_attempt_at = CURRENT_TIMESTAMP,
    published_at = NULL, last_error = NULL;

SELECT id, code, owner_user_id, enterprise_id, voucher_amount,
       minimum_eligible_base_shipping_fee, status, expires_at
FROM enterprise_loyalty_vouchers WHERE code = 'EV-TEST-LOYALTY-001';
