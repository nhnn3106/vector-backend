-- Kiện "Đã thanh toán": người nhận đã trả tiền hàng cho doanh nghiệp, tài xế
-- không thu tiền hàng của quy cách đó. paymentMethod (COD/PREPAID) từ nay chỉ
-- quyết định ai trả phí ship; việc thu tiền hàng do cờ này quyết định.
--
-- DB trống: Flyway chạy trước Hibernate (ddl-auto=update) nên order_items có thể
-- chưa tồn tại — khi đó Hibernate tự tạo cột goods_paid từ entity, không có đơn
-- cũ nào cần đánh dấu.
DO $$
BEGIN
    IF to_regclass('order_items') IS NULL THEN
        RETURN;
    END IF;

    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS goods_paid boolean NOT NULL DEFAULT false;

    -- Đơn PREPAID tạo trước thay đổi này vốn KHÔNG thu tiền hàng: đánh dấu đã
    -- thanh toán để đơn đang chạy giữ nguyên hành vi (tài xế không thu gì).
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name = 'orders' AND column_name = 'payment_method') THEN
        UPDATE order_items oi
           SET goods_paid = true
          FROM orders o
         WHERE oi.order_id = o.id
           AND upper(o.payment_method) = 'PREPAID';
    END IF;
END $$;
