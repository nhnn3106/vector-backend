-- Sổ ký quỹ tiền hàng theo (đơn × ví tài xế). wallets.hold_balance là con số
-- gộp (ký quỹ mọi đơn + lệnh rút đang chờ) nên trước đây đơn thiếu ký quỹ lấy
-- nhầm tiền của đơn khác khi tất toán.
CREATE TABLE IF NOT EXISTS driver_escrows (
    id BIGSERIAL PRIMARY KEY,
    order_id VARCHAR(100) NOT NULL,
    driver_user_id VARCHAR(100) NOT NULL,
    order_code VARCHAR(100),
    held_amount NUMERIC(19, 2) NOT NULL DEFAULT 0,
    released_amount NUMERIC(19, 2) NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    version BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT uk_driver_escrow_order_driver UNIQUE (order_id, driver_user_id),
    CONSTRAINT ck_driver_escrow_amounts CHECK (
        held_amount >= 0 AND released_amount >= 0 AND released_amount <= held_amount
    )
);

CREATE INDEX IF NOT EXISTS idx_driver_escrow_driver ON driver_escrows (driver_user_id);

-- Backfill từ sổ giao dịch: giữ = Σ DRIVER_ESCROW_HOLD, đã ra = Σ hoàn + chuyển
-- (chặn không vượt quá đã giữ — dữ liệu cũ có thể đã "trả" nhiều hơn vì đọc
-- hold_balance gộp; phần lệch hiện ở báo cáo đối soát). DB mới chưa có bảng
-- giao dịch lúc Flyway chạy nên bỏ qua.
DO $$
BEGIN
    -- Không gắn cứng schema public: theo search_path như các câu lệnh bên dưới.
    IF to_regclass('payment_transactions') IS NOT NULL
       AND to_regclass('wallets') IS NOT NULL THEN
        INSERT INTO driver_escrows (order_id, driver_user_id, order_code, held_amount, released_amount)
        SELECT t.order_id,
               w.user_id,
               NULL,
               SUM(CASE WHEN t.transaction_type = 'DRIVER_ESCROW_HOLD' THEN t.amount ELSE 0 END),
               LEAST(
                   SUM(CASE WHEN t.transaction_type = 'DRIVER_ESCROW_HOLD' THEN t.amount ELSE 0 END),
                   SUM(CASE WHEN t.transaction_type IN ('DRIVER_ESCROW_REFUND', 'DRIVER_ESCROW_REMITTED')
                            THEN t.amount ELSE 0 END))
        FROM payment_transactions t
        JOIN wallets w ON w.id = t.wallet_id
        WHERE t.order_id IS NOT NULL
          AND t.transaction_type IN ('DRIVER_ESCROW_HOLD', 'DRIVER_ESCROW_REFUND', 'DRIVER_ESCROW_REMITTED')
        GROUP BY t.order_id, w.user_id
        HAVING SUM(CASE WHEN t.transaction_type = 'DRIVER_ESCROW_HOLD' THEN t.amount ELSE 0 END) > 0
        ON CONFLICT (order_id, driver_user_id) DO NOTHING;
    END IF;
END $$;
