-- Điểm bàn giao kiện giữa hai tài xế (tài xế cũ gặp tai nạn, tài xế mới tới lấy
-- tại chỗ). Dùng để chia cước / phí hoàn theo quãng đường mỗi người đã chở —
-- xem HandoffFareSplit. Mỗi tài xế chỉ bàn giao một kiện một lần.
CREATE TABLE IF NOT EXISTS shipment_unit_handoffs (
    id UUID PRIMARY KEY,
    shipment_unit_id UUID NOT NULL,
    order_id UUID NOT NULL,
    from_driver_id UUID NOT NULL,
    direction VARCHAR(20) NOT NULL,
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION,
    incident_id UUID,
    created_at TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT uk_shipment_unit_handoffs_unit_driver UNIQUE (shipment_unit_id, from_driver_id)
);

CREATE INDEX IF NOT EXISTS idx_shipment_unit_handoffs_order ON shipment_unit_handoffs (order_id);
