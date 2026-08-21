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
24.    - Khai báo Exchange, Queue và Binding rõ ràng trong file `RabbitMQConfig.java` của từng service.
25.    - **QUAN TRỌNG:** Đảm bảo cấu hình loại Exchange (như `TopicExchange`) phải hoàn toàn ĐỒNG NHẤT trên tất cả các service dùng chung Exchange đó để tránh lỗi `PRECONDITION_FAILED`.

## 5. Bảng Đăng ký Sự kiện (Event Registry)

> **Mục đích:** Khi cần phát triển tính năng mới liên quan đến RabbitMQ, BẮT BUỘC tra cứu bảng này. NẾU thêm event mới hoặc tạo thêm consumer, BẠN PHẢI cập nhật lại bảng này để đồng bộ.

| Event / Payload DTO | Exchange | Routing Key | Publisher (Nguồn phát) | Consumers (Nơi nhận) | Tình trạng (Status) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`DriverUserCreatedEvent`** | `user.exchange` | `user.driver.created` | `iam-service` | `fleet-service`, `iam-service` | 🟢 Đang sử dụng |
| **`BusinessUserCreatedEvent`** | `user.exchange` | `user.business.created` | `iam-service` | `iam-service` (chỉ log) | 🟡 Chờ phát triển |
| **`DriverVerifiedEvent`** | `user.exchange` | `user.driver.verified` | `iam-service` | *(Chưa có)* | 🔴 Chưa sử dụng |
| **`EnterpriseVerifiedEvent`**| `user.exchange` | `user.business.verified`| `iam-service` | *(Chưa có)* | 🔴 Chưa sử dụng |
| **`EnterpriseCreatedMessage`** | `vector.events` | `enterprise.created` | `iam-service` | *(Chưa có)* | 🔴 Chưa sử dụng |
| **`DriverSetupCompletedEvent`**| `driver.exchange` | `driver.setup.completed`| `fleet-service` | `iam-service` | 🟢 Đang sử dụng |
| **`TaskStatusChangedEvent`** | `vector.events` | `task.status.changed` | `fleet-service` | `order-service` | 🟢 Đang sử dụng |
| **`IncidentReportedEvent`** | `vector.events` | `incident.reported` | `fleet-service` | `order-service` | 🟢 Đang sử dụng |
| **`OrderCreatedEvent`** | `vector.events` | `order.created` | `order-service` | `dispatcher-service` | 🟢 Đang sử dụng |
| **`OrderAssignedEvent`** | `vector.events` | `order.assigned` | `order-service` | `fleet-service` | 🟢 Đang sử dụng |
