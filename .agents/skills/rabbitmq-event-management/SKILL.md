---
name: rabbitmq-event-management
description: Tiêu chuẩn và quy trình quản lý event (RabbitMQ) truyền qua lại giữa các services
---
# RabbitMQ Event Management

Khi làm việc với hệ thống messaging (RabbitMQ) giữa các service trong Vector Backend, hãy tuân thủ nghiêm ngặt các quy định sau:

1. **Naming Conventions (Quy ước đặt tên):**
   - **Exchange:** Sử dụng định dạng `<domain>.exchange` (ví dụ: `user.exchange`, `vector.events`). Ưu tiên dùng `TopicExchange` để dễ dàng routing linh hoạt bằng wildcard.
   - **Queue:** Định dạng `<domain>.<action>.queue` (ví dụ: `business.created.queue`, `driver.setup.queue`).
   - **Routing Key:** Định dạng `<entity>.<action>` (ví dụ: `user.business.created`).

2. **Publishers (Gửi Event):**
   - Đặt logic publish event vào package `publisher` (ví dụ: `EnterpriseMessagePublisher`).
   - Các Event DTOs phải được đặt trong package `dto.event` hoặc `dto.message`.
   - Đảm bảo DTO có tính Serializable (hoặc dùng Jackson JSON converter thống nhất).

3. **Listeners/Consumers (Nhận Event):**
   - Đặt logic lắng nghe ở package `listener` hoặc `consumer`.
   - **Idempotency:** Xử lý message một cách an toàn để dù hệ thống có gửi trùng (duplicate), DB vẫn không bị lỗi (ví dụ: kiểm tra tồn tại trước khi insert).

4. **Configuration (Cấu hình):**
   - Khai báo Exchange, Queue và Binding rõ ràng trong file `RabbitMQConfig.java` của từng service.
   - **QUAN TRỌNG:** Đảm bảo cấu hình loại Exchange (như `TopicExchange`) phải hoàn toàn ĐỒNG NHẤT trên tất cả các service dùng chung Exchange đó để tránh lỗi `PRECONDITION_FAILED`.
