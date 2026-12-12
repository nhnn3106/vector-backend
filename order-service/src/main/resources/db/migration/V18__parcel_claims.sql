-- Báo thiếu/mất kiện (PLAN_BaoThieuKien.md):
--  * thêm trạng thái LOST cho kiện / đơn / lịch sử đơn: Hibernate 6 sinh CHECK
--    cho cột enum lúc tạo bảng và ddl-auto=update không cập nhật CHECK, nên bỏ
--    CHECK cũ của các cột status (entity vẫn ràng buộc bằng enum);
--  * shipment_units.missing_reason;
--  * bảng hồ sơ khiếu nại. DB trống (Flyway chạy trước Hibernate) thì bỏ qua,
--    Hibernate tự tạo từ entity.
DO $$
DECLARE
    con record;
BEGIN
    FOR con IN
        SELECT c.conname, t.relname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        WHERE c.contype = 'c'
          AND t.relname IN ('shipment_units', 'orders', 'order_histories')
          AND pg_get_constraintdef(c.oid) ILIKE '%status%'
          AND pg_get_constraintdef(c.oid) ILIKE '%CANCELED%'
    LOOP
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', con.relname, con.conname);
    END LOOP;

    IF to_regclass('shipment_units') IS NOT NULL THEN
        ALTER TABLE shipment_units ADD COLUMN IF NOT EXISTS missing_reason varchar(30);
    END IF;

    IF to_regclass('orders') IS NULL THEN
        RETURN;
    END IF;

    CREATE TABLE IF NOT EXISTS parcel_claims (
        id uuid PRIMARY KEY,
        claim_code varchar(30) NOT NULL UNIQUE,
        order_id uuid NOT NULL,
        order_code varchar(50),
        business_user_id uuid,
        source varchar(20) NOT NULL,
        status varchar(20) NOT NULL,
        liability varchar(20),
        reason varchar(30),
        description text,
        evidence_urls text,
        requested_amount numeric(15, 2),
        approved_amount numeric(15, 2),
        fare_refund_amount numeric(15, 2),
        driver_sanction varchar(20),
        decided_by uuid,
        decided_at timestamp,
        decision_note text,
        due_at timestamp,
        created_at timestamp NOT NULL,
        updated_at timestamp,
        version bigint
    );
    CREATE INDEX IF NOT EXISTS idx_parcel_claims_order ON parcel_claims (order_id);
    CREATE INDEX IF NOT EXISTS idx_parcel_claims_business ON parcel_claims (business_user_id);
    CREATE INDEX IF NOT EXISTS idx_parcel_claims_status ON parcel_claims (status);
    -- Mỗi đơn tối đa một hồ sơ đang mở.
    CREATE UNIQUE INDEX IF NOT EXISTS uk_parcel_claims_open_per_order ON parcel_claims (order_id)
        WHERE status IN ('AWAITING_BUSINESS', 'OPEN', 'UNDER_REVIEW', 'NEED_INFO');

    CREATE TABLE IF NOT EXISTS parcel_claim_units (
        id uuid PRIMARY KEY,
        claim_id uuid NOT NULL REFERENCES parcel_claims (id) ON DELETE CASCADE,
        shipment_unit_id uuid NOT NULL,
        unit_code varchar(60),
        item_name varchar(255),
        driver_id uuid,
        declared_value numeric(15, 2),
        goods_paid boolean NOT NULL DEFAULT false,
        fare_share numeric(15, 2),
        escrow_still_held boolean NOT NULL DEFAULT false
    );
    CREATE INDEX IF NOT EXISTS idx_parcel_claim_units_claim ON parcel_claim_units (claim_id);
    CREATE INDEX IF NOT EXISTS idx_parcel_claim_units_driver ON parcel_claim_units (driver_id);

    CREATE TABLE IF NOT EXISTS parcel_claim_events (
        id uuid PRIMARY KEY,
        claim_id uuid NOT NULL,
        actor_id uuid,
        actor_type varchar(20),
        from_status varchar(20),
        to_status varchar(20),
        note text,
        created_at timestamp NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_parcel_claim_events_claim ON parcel_claim_events (claim_id);
END $$;
