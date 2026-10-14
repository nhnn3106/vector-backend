-- Ưu đãi & phí theo hạng do admin sửa trên web (PLAN_BangGia_ChinhSua_ThongBao.md,
-- bước 7): giảm cước doanh nghiệp theo hạng, phí nền tảng tài xế theo hạng, phí
-- hoàn hàng. Đổi phải hẹn trước (>= hôm nay + 30 ngày) như bảng giá cước; mỗi
-- lịch giữ nguyên chính sách đầy đủ để đơn tạo lúc nó hiệu lực tính đúng mức đó.
CREATE TABLE fee_policy_schedules (
    id uuid PRIMARY KEY,
    action varchar(16) NOT NULL CHECK (action IN ('UPDATE', 'RESET')),
    -- Chính sách đầy đủ sau khi đổi / trước khi đổi (FeePolicy#toJson)
    policy jsonb NOT NULL,
    before_policy jsonb NOT NULL,
    effective_at timestamptz NOT NULL,
    status varchar(16) NOT NULL CHECK (status IN ('SCHEDULED', 'APPLIED', 'CANCELED')),
    reason varchar(200) NOT NULL,
    created_by uuid,
    created_by_name varchar(120),
    created_at timestamptz NOT NULL DEFAULT now(),
    replaces uuid,
    replaced_by uuid,
    canceled_at timestamptz,
    canceled_by_name varchar(120),
    cancel_reason varchar(200),
    applied_at timestamptz,
    -- Đã phát thông báo từng mốc (outbox: job gửi xong mới ghi)
    notified_scheduled_at timestamptz,
    notified_reminder_at timestamptz,
    notified_applied_at timestamptz,
    notified_canceled_at timestamptz
);

-- Mỗi lúc chỉ một lịch đang chờ.
CREATE UNIQUE INDEX ux_fee_policy_one_pending ON fee_policy_schedules ((true)) WHERE status = 'SCHEDULED';
CREATE INDEX idx_fee_policy_effective ON fee_policy_schedules (effective_at DESC)
    WHERE status IN ('SCHEDULED', 'APPLIED');

-- Nhật ký thao tác; số dòng = phiên bản (chặn hai admin sửa chồng).
CREATE TABLE fee_policy_history (
    id bigserial PRIMARY KEY,
    action varchar(16) NOT NULL CHECK (action IN ('SCHEDULE', 'CANCEL', 'APPLY')),
    schedule_id uuid NOT NULL REFERENCES fee_policy_schedules (id),
    actor_id uuid,
    actor_name varchar(120),
    reason varchar(200),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Chính sách hiệu lực lúc tạo đơn; NULL = mặc định (biến môi trường tier.* /
-- app.return-fee-rate) hoặc đơn tạo trước khi có tính năng này.
ALTER TABLE orders ADD COLUMN fee_policy_id uuid REFERENCES fee_policy_schedules (id);
