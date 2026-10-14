-- Sổ doanh thu nền tảng: mỗi dòng là một khoản nền tảng giữ lại — phần cước
-- của một tài xế trong một đơn (giao xong / hoàn hàng) hoặc phí rút tiền. Trước đây phí nền tảng của đơn trả trước chỉ nằm trong chuỗi mô tả bút
-- toán NET_PAYOUT nên không cộng được thành báo cáo.
CREATE TABLE IF NOT EXISTS platform_revenue_entries (
    id BIGSERIAL PRIMARY KEY,
    kind VARCHAR(32) NOT NULL,
    -- Khoá chống ghi trùng khi event bị gửi lại / chạy ghi bù nhiều lần.
    source_key VARCHAR(200) NOT NULL,
    order_id VARCHAR(100),
    order_code VARCHAR(100),
    driver_user_id VARCHAR(100),
    business_user_id VARCHAR(100),
    -- Người trả phí với WITHDRAWAL_FEE.
    payer_user_id VARCHAR(100),
    reference_code VARCHAR(100),
    payment_method VARCHAR(32),
    service_type VARCHAR(32),
    gross_fare NUMERIC(19, 2),
    paid_fare NUMERIC(19, 2),
    fee_rate NUMERIC(6, 4),
    driver_share NUMERIC(19, 2),
    promotion_subsidy NUMERIC(19, 2),
    platform_amount NUMERIC(19, 2) NOT NULL,
    -- true = ghi bù từ dữ liệu cũ mà thiếu thông tin, số liệu là ước tính.
    estimated BOOLEAN NOT NULL DEFAULT FALSE,
    occurred_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_platform_revenue_source UNIQUE (source_key),
    CONSTRAINT ck_platform_revenue_kind CHECK (kind IN ('TRIP_FEE', 'RETURN_TRIP_FEE', 'WITHDRAWAL_FEE'))
);

CREATE INDEX IF NOT EXISTS idx_platform_revenue_occurred ON platform_revenue_entries (occurred_at);
CREATE INDEX IF NOT EXISTS idx_platform_revenue_business ON platform_revenue_entries (business_user_id);
