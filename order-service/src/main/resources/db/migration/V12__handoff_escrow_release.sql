-- Ký quỹ của tài xế gặp tai nạn / hỏng xe khi đang cầm hàng được giữ tới khi tài xế
-- thay lấy được kiện ở điểm bàn giao (trước đây hoàn ngay lúc báo sự cố, trong khi
-- hàng vẫn còn trong tay họ). Cột đánh dấu đã nhả để không nhả lần hai.
ALTER TABLE shipment_unit_handoffs ADD COLUMN IF NOT EXISTS escrow_released_at TIMESTAMP;
