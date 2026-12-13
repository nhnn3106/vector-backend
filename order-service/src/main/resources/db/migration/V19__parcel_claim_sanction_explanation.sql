-- Hồ sơ thiếu kiện, đợt 2 (PLAN_BaoThieuKien.md Q10 + giải trình tài xế):
--  * sanction_status: NONE / PENDING_TRIP (chờ tài xế xong chuyến mới khoá) /
--    APPLIED (đã gửi lệnh khoá sang iam). sanction_applied_at: lúc gửi lệnh khoá.
--  * driver_explanation: lời giải trình của tài xế (nối thêm mỗi lần gửi).
-- DB trống (Flyway chạy trước Hibernate) thì bỏ qua, Hibernate tự tạo từ entity.
DO $$
BEGIN
    IF to_regclass('parcel_claims') IS NULL THEN
        RETURN;
    END IF;
    ALTER TABLE parcel_claims ADD COLUMN IF NOT EXISTS sanction_status varchar(20);
    ALTER TABLE parcel_claims ADD COLUMN IF NOT EXISTS sanction_applied_at timestamp;
    ALTER TABLE parcel_claims ADD COLUMN IF NOT EXISTS driver_explanation text;
    ALTER TABLE parcel_claims ADD COLUMN IF NOT EXISTS driver_explained_at timestamp;
    CREATE INDEX IF NOT EXISTS idx_parcel_claims_sanction_status ON parcel_claims (sanction_status);
END $$;
