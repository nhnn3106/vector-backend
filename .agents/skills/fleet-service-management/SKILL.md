---
name: fleet-service-management
description: Quy trình và tiêu chuẩn quản lý DB, Controller, và Service layer cho fleet-service
---
# Fleet Service Management

Khi làm việc với `fleet-service` (Quản lý đội xe và tài xế), hãy tuân thủ các quy tắc kiến trúc sau:

1. **Database & Entity (DB Layer):**
   - Quản lý các thực thể liên quan đến phương tiện (Vehicle), thông tin vận hành tài xế (DriverProfile, v.v.).
   - Đặt entity trong package `model` hoặc `entity`.
   - Sử dụng JPA/Hibernate chuẩn, khai báo Index cho các trường thường xuyên query (như biển số xe, trạng thái).

2. **Repository Layer:**
   - Đặt trong package `repository`. Kế thừa `JpaRepository`.

3. **Service Layer:**
   - Giao diện (Interface) nằm tại `service`, phần triển khai tại `service.impl`.
   - Chịu trách nhiệm thực hiện các nghiệp vụ như gán xe, duyệt hồ sơ tài xế, và đồng bộ dữ liệu từ RabbitMQ (ví dụ: nhận event từ iam-service khi một Driver được tạo mới).

4. **Controller Layer:**
   - Đặt trong package `controller`.
   - Xử lý routing RESTful, chú trọng quyền truy cập (Role-based access).

5. **Đồng bộ dữ liệu (Data Sync):**
   - `fleet-service` thường xuyên phải lắng nghe sự kiện từ các service khác (như `iam-service`). Đảm bảo logic xử lý dữ liệu đồng bộ được quản lý cẩn thận để tránh lỗi duplicate hoặc miss event.
