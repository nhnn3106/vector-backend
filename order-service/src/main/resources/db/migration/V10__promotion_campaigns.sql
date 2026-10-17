-- Chương trình khuyến mãi do admin tạo (PLAN_KhuyenMai_Admin.md). Voucher của
-- mọi chương trình dùng chung bảng enterprise_loyalty_vouchers và luồng tạo đơn
-- hiện có; voucher tri ân tháng trở thành chương trình MONTHLY_LOYALTY mặc định.
CREATE TABLE promotion_campaigns (
    id uuid PRIMARY KEY,
    name varchar(120) NOT NULL,
    description text,
    status varchar(16) NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED')),
    trigger_type varchar(32) NOT NULL
        CHECK (trigger_type IN ('ORDER_MILESTONE', 'BULK_GRANT', 'MONTHLY_LOYALTY')),
    -- Điều kiện nhận
    required_completed_orders integer CHECK (required_completed_orders IS NULL OR required_completed_orders > 0),
    counting_window varchar(32)
        CHECK (counting_window IS NULL OR counting_window IN ('CAMPAIGN_PERIOD', 'PREVIOUS_MONTH', 'LAST_N_DAYS', 'LIFETIME')),
    window_days integer CHECK (window_days IS NULL OR window_days > 0),
    min_counted_base_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK (min_counted_base_fee >= 0),
    repeatable boolean NOT NULL DEFAULT false,
    -- Danh sách cách nhau bởi dấu phẩy (vd. 'VANG,KIM_CUONG'); NULL = mọi hạng
    eligible_tiers varchar(64),
    new_enterprise_only boolean NOT NULL DEFAULT false,
    -- Phần thưởng
    discount_type varchar(16) NOT NULL CHECK (discount_type IN ('PERCENT', 'FIXED')),
    discount_value numeric(19,6) NOT NULL CHECK (discount_value >= 0),
    max_discount_amount numeric(19,2) CHECK (max_discount_amount IS NULL OR max_discount_amount >= 0),
    min_order_base_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK (min_order_base_fee >= 0),
    -- 'STANDARD', 'EXPRESS' hoặc 'STANDARD,EXPRESS'; NULL = mọi dịch vụ
    service_types varchar(32),
    -- Số lượng và ngân sách
    total_quota integer CHECK (total_quota IS NULL OR total_quota > 0),
    max_per_enterprise integer NOT NULL DEFAULT 1 CHECK (max_per_enterprise > 0),
    budget_amount numeric(19,2) CHECK (budget_amount IS NULL OR budget_amount > 0),
    -- Ngân sách tính theo giá trị TỐI ĐA của voucher đã phát (không bao giờ vượt).
    issued_count integer NOT NULL DEFAULT 0 CHECK (issued_count >= 0),
    issued_value numeric(19,2) NOT NULL DEFAULT 0 CHECK (issued_value >= 0),
    -- Thời gian
    starts_at timestamp NOT NULL,
    ends_at timestamp,
    voucher_valid_days integer NOT NULL DEFAULT 30 CHECK (voucher_valid_days > 0),
    voucher_expires_at timestamp,
    -- Riêng MONTHLY_LOYALTY: [{"orders":20,"rate":0.20}, ...] và tỉ lệ cước tối thiểu để dùng
    loyalty_milestones jsonb,
    min_redemption_ratio numeric(8,6) CHECK (min_redemption_ratio IS NULL OR (min_redemption_ratio > 0 AND min_redemption_ratio <= 1)),
    created_by uuid,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (ends_at IS NULL OR ends_at > starts_at),
    CHECK (discount_type <> 'PERCENT' OR trigger_type = 'MONTHLY_LOYALTY'
        OR (discount_value > 0 AND discount_value <= 1 AND max_discount_amount IS NOT NULL)),
    CHECK (trigger_type <> 'ORDER_MILESTONE' OR (required_completed_orders IS NOT NULL AND counting_window IS NOT NULL)),
    CHECK (counting_window IS DISTINCT FROM 'LAST_N_DAYS' OR window_days IS NOT NULL)
);
CREATE INDEX ix_promotion_campaigns_status_trigger ON promotion_campaigns (status, trigger_type);

-- Chương trình chỉ dành cho một số doanh nghiệp; không có dòng nào = mọi doanh nghiệp.
CREATE TABLE promotion_campaign_targets (
    campaign_id uuid NOT NULL REFERENCES promotion_campaigns(id) ON DELETE CASCADE,
    enterprise_id uuid NOT NULL,
    PRIMARY KEY (campaign_id, enterprise_id)
);

ALTER TABLE enterprise_loyalty_vouchers
    ADD COLUMN campaign_id uuid REFERENCES promotion_campaigns(id),
    ADD COLUMN issue_round integer CHECK (issue_round IS NULL OR issue_round > 0),
    ADD COLUMN discount_type varchar(16) NOT NULL DEFAULT 'FIXED' CHECK (discount_type IN ('PERCENT', 'FIXED')),
    ADD COLUMN discount_rate numeric(8,6) CHECK (discount_rate IS NULL OR (discount_rate > 0 AND discount_rate <= 1)),
    ADD COLUMN service_types varchar(32),
    ADD COLUMN revoked_at timestamp,
    ADD COLUMN revoked_by uuid;

-- Các cột chỉ có nghĩa với voucher tri ân tháng.
ALTER TABLE enterprise_loyalty_vouchers
    ALTER COLUMN source_period_start DROP NOT NULL,
    ALTER COLUMN source_period_end DROP NOT NULL,
    ALTER COLUMN delivered_order_count DROP NOT NULL,
    ALTER COLUMN historical_average_base_shipping_fee DROP NOT NULL,
    ALTER COLUMN milestone_order_count DROP NOT NULL,
    ALTER COLUMN milestone_rate DROP NOT NULL;

ALTER TABLE enterprise_loyalty_vouchers DROP CONSTRAINT IF EXISTS enterprise_loyalty_vouchers_status_check;
ALTER TABLE enterprise_loyalty_vouchers ADD CONSTRAINT enterprise_loyalty_vouchers_status_check
    CHECK (status IN ('AVAILABLE', 'USED', 'EXPIRED', 'SUPERSEDED', 'REVOKED'));

-- Không bao giờ phát trùng một lượt của cùng chương trình cho cùng doanh nghiệp.
CREATE UNIQUE INDEX ux_enterprise_loyalty_vouchers_campaign_round
    ON enterprise_loyalty_vouchers (campaign_id, enterprise_id, issue_round)
    WHERE issue_round IS NOT NULL;
CREATE INDEX ix_enterprise_loyalty_vouchers_campaign ON enterprise_loyalty_vouchers (campaign_id, status);

-- Voucher tri ân tháng: giữ đúng mốc/tỉ lệ đang chạy (EnterpriseLoyaltyProperties).
INSERT INTO promotion_campaigns (id, name, description, status, trigger_type, discount_type, discount_value,
                                 max_discount_amount, max_per_enterprise, starts_at, voucher_valid_days,
                                 loyalty_milestones, min_redemption_ratio)
VALUES ('00000000-0000-0000-0000-00000000a001', 'Tri ân hằng tháng',
        'Tự động phát ngày 1 hằng tháng theo số đơn giao thành công tháng trước.',
        'ACTIVE', 'MONTHLY_LOYALTY', 'FIXED', 0, 50000, 1, TIMESTAMP '2026-01-01 00:00:00', 30,
        '[{"orders":20,"rate":0.20},{"orders":50,"rate":0.30},{"orders":100,"rate":0.50}]'::jsonb, 0.80);

UPDATE enterprise_loyalty_vouchers SET campaign_id = '00000000-0000-0000-0000-00000000a001' WHERE campaign_id IS NULL;
UPDATE promotion_campaigns c
SET issued_count = s.n, issued_value = s.v
FROM (SELECT count(*) AS n, coalesce(sum(voucher_amount), 0) AS v
      FROM enterprise_loyalty_vouchers WHERE campaign_id = '00000000-0000-0000-0000-00000000a001') s
WHERE c.id = '00000000-0000-0000-0000-00000000a001';
