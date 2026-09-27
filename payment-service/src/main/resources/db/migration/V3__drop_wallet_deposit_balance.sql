-- Ký quỹ tài xế đã bỏ hẳn: ví không còn ô ký quỹ (Wallet#depositBalance đã xoá).
-- ddl-auto=update không tự drop cột, nên phải xoá ở đây. Số dư ký quỹ còn lại chỉ là
-- dữ liệu thử nghiệm nên bỏ luôn, không chuyển sang balance.
-- DB mới: bảng chưa tồn tại lúc Flyway chạy, Hibernate tự tạo không có cột này.
DO $$
BEGIN
    IF to_regclass('wallets') IS NOT NULL THEN
        ALTER TABLE wallets DROP COLUMN IF EXISTS deposit_balance;
    END IF;
END $$;
