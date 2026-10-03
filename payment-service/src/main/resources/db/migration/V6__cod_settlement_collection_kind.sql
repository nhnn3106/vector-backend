-- Đơn COD khai giá 0: người nhận được trả phí ship qua QR "VEC GIAO" thay cho
-- tiền mặt. Dùng chung bảng cod_settlements (một dòng / đơn / tài xế), phân biệt
-- bằng kind: GOODS = tiền hàng trả doanh nghiệp, SHIPPING_FEE = phí ship.
ALTER TABLE cod_settlements
    ADD COLUMN IF NOT EXISTS kind VARCHAR(24) NOT NULL DEFAULT 'GOODS';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_cod_settlement_kind') THEN
        ALTER TABLE cod_settlements
            ADD CONSTRAINT ck_cod_settlement_kind CHECK (kind IN ('GOODS', 'SHIPPING_FEE'));
    END IF;
END $$;
