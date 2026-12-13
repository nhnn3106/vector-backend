-- Báo thiếu/mất kiện: thêm các loại bút toán đền/hoàn cước/trừ tài xế vào CHECK
-- của transaction_type (ddl-auto=update không tự cập nhật CHECK, xem V2).
DO $$
BEGIN
    IF to_regclass('public.payment_transactions') IS NOT NULL THEN
        ALTER TABLE payment_transactions DROP CONSTRAINT IF EXISTS payment_transactions_transaction_type_check;
        ALTER TABLE payment_transactions ADD CONSTRAINT payment_transactions_transaction_type_check
            CHECK (transaction_type IN (
                'DEPOSIT', 'COLLATERAL_DEPOSIT', 'COLLATERAL_REFUND', 'WITHDRAWAL', 'PAYMENT', 'REFUND',
                'ADVANCE_T0_DISBURSEMENT', 'GROSS_EARNING', 'PLATFORM_FEE_DEDUCTION',
                'MARGIN_LOAN_DISBURSEMENT', 'MARGIN_LOAN_REPAYMENT', 'NET_PAYOUT',
                'DRIVER_ESCROW_HOLD', 'DRIVER_ESCROW_REFUND', 'DRIVER_ESCROW_REMITTED',
                'COD_REMITTANCE_TO_BUSINESS', 'SHIPPING_FEE_PAYOUT',
                'COD_COLLECTED', 'COD_SETTLEMENT', 'OVERDUE_COD_DEDUCTION',
                'UNMATCHED_SEPAY_TRANSFER', 'RETURN_FEE_CHARGE', 'SHIPPING_FEE_CHARGE',
                'HANDOFF_FARE_TRANSFER',
                'PARCEL_CLAIM_COMPENSATION', 'PARCEL_CLAIM_FARE_REFUND', 'PARCEL_CLAIM_DEDUCTION',
                'PARCEL_CLAIM_FARE_CLAWBACK', 'DRIVER_ESCROW_CLAIM_CONSUMED'));
    END IF;
END $$;
