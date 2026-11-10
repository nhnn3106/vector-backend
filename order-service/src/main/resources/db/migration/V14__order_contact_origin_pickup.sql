-- Toạ độ lấy hàng gốc doanh nghiệp khai báo. sender_lat/lng bị ghi đè bằng điểm
-- bàn giao khi điều phối lại sau sự cố (để web hiện đúng chỗ tài xế mới tới lấy),
-- nên chia cước theo km phải đo từ điểm gốc này (BUG-03: tài xế A nhận 0 đ).
ALTER TABLE order_contacts ADD COLUMN IF NOT EXISTS origin_sender_lat DOUBLE PRECISION;
ALTER TABLE order_contacts ADD COLUMN IF NOT EXISTS origin_sender_lng DOUBLE PRECISION;
UPDATE order_contacts
   SET origin_sender_lat = sender_lat,
       origin_sender_lng = sender_lng
 WHERE origin_sender_lat IS NULL;
