-- Giờ bắt đầu/kết thúc chương trình khuyến mãi trước đây lưu thẳng giờ Việt Nam
-- (admin nhập trên web), trong khi order-service so với LocalDateTime.now() ở UTC:
-- chương trình chạy trễ 7 tiếng (voucher theo mốc không được phát lúc kích hoạt).
-- Từ V13 service đổi giờ VN -> UTC khi lưu, nên dời dữ liệu cũ về UTC cho khớp.
UPDATE promotion_campaigns
   SET starts_at = starts_at - interval '7 hours',
       ends_at = ends_at - interval '7 hours',
       voucher_expires_at = voucher_expires_at - interval '7 hours';
