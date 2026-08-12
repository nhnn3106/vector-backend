---
name: order-service-management
description: Quy trình và tiêu chuẩn quản lý DB, Controller, và Service layer cho order-service
---
# Order Service Management

Khi làm việc với `order-service` (Quản lý đơn hàng và giao dịch), hãy tuân thủ các quy tắc sau:

1. **Database & Entity (DB Layer):**
   - Quản lý các thực thể về đơn hàng (Order, OrderItem) và trạng thái đơn.
   - Đặc thù của Order Service là thường sử dụng NoSQL (như MongoDB) hoặc SQL tuỳ theo cấu hình. Đảm bảo cấu hình đúng chuẩn theo document schema (đối với MongoDB) hoặc relational (đối với Postgres).

2. **Repository Layer:**
   - Đặt tại package `repository`.

3. **Service Layer:**
   - Là nơi thực thi logic quan trọng nhất: Xử lý quy trình trạng thái đơn hàng (State machine) từ lúc nhận đơn, giao tài xế, đến khi hoàn thành.
   - Xử lý tính nhất quán dữ liệu cao (có thể sử dụng SAGA pattern với RabbitMQ).

4. **Controller Layer:**
   - Xử lý các API tạo mới, hủy đơn, lấy lịch sử đơn hàng. Cần Validate cực kỳ chặt chẽ (đặc biệt là giá cả, khoảng cách).
