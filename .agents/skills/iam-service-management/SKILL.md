---
name: iam-service-management
description: Quy trình và tiêu chuẩn quản lý DB, Controller, và Service layer cho iam-service
---
# IAM Service Management

Khi làm việc với `iam-service` (Identity and Access Management), hãy tuân thủ các quy tắc sau về cấu trúc DB, Controller, và Service:

1. **Database & Entity (DB Layer):**
   - Các Entity đại diện cho người dùng (User, Driver, Enterprise, Role, v.v.) phải được đặt trong package `model` hoặc `entity`.
   - Sử dụng JPA/Hibernate chuẩn, áp dụng `@EntityListeners(AuditingEntityListener.class)` cho các trường audit (createdAt, updatedAt).
   - Tuyệt đối tuân thủ naming convention của database (ví dụ: snake_case cho tên bảng và cột nếu được yêu cầu, quản lý quan hệ rõ ràng).

2. **Repository Layer:**
   - Đặt trong package `repository`.
   - Kế thừa `JpaRepository`. Tránh viết custom query phức tạp nếu có thể dùng Derived Query Methods.

3. **Service Layer:**
   - Interface đặt ở `service`, implementation đặt ở `service.impl` với annotation `@Service`.
   - Mọi logic nghiệp vụ cốt lõi, gửi event RabbitMQ, và xử lý transaction `@Transactional` phải nằm ở layer này.

4. **Controller Layer:**
   - Đặt trong package `controller`.
   - Chỉ chịu trách nhiệm tiếp nhận request, validate DTO (sử dụng `@Valid`), và gọi Service.
   - Return dữ liệu chuẩn qua các class wrapper (ví dụ: `ResponseEntity<AuthResponse>`).

5. **DTOs:**
   - Sử dụng package `dto.request` và `dto.response` để cô lập dữ liệu giao tiếp với model nội bộ.
