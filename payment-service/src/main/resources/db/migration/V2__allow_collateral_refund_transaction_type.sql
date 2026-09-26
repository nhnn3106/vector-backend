-- Hibernate sinh CHECK liệt kê cố định các giá trị enum TransactionType lúc tạo bảng
-- và ddl-auto=update không cập nhật lại, nên loại mới COLLATERAL_REFUND (hoàn ký quỹ)
-- bị từ chối. DB mới: bảng chưa tồn tại lúc Flyway chạy, Hibernate tự tạo CHECK đầy đủ.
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
                'UNMATCHED_SEPAY_TRANSFER'));
    END IF;
END $$;
