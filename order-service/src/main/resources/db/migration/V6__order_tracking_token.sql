-- Link theo dõi công khai cho người nhận (GET /api/v1/orders/track/{token}).
--
-- Mã đơn (ORD-489736-5CC2) đoán/dò được nên không dùng làm khoá công khai:
-- mỗi đơn có một token ngẫu nhiên 128 bit (base64url, 22 ký tự). Đơn mới được
-- gán trong Order#assignTrackingToken (@PrePersist); đơn cũ được backfill ngay
-- dưới đây. Cột để nullable: dòng chèn bằng SQL tay (seeder) vẫn hợp lệ và được
-- gán token muộn khi doanh nghiệp lần đầu lấy link (OrderTrackingService).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_token varchar(64);

-- gen_random_uuid() có sẵn từ PostgreSQL 13 (không cần pgcrypto); 16 byte của
-- UUIDv4 = 122 bit ngẫu nhiên từ CSPRNG của Postgres. Đổi sang base64url không
-- padding để cùng định dạng với token sinh ở Java.
UPDATE orders
SET tracking_token = translate(
        encode(decode(replace(gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
        '+/=', '-_')
WHERE tracking_token IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_tracking_token ON orders (tracking_token);
