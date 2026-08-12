---
name: api-gateway-management
description: Quy trình và tiêu chuẩn quản lý cho api-gateway
---
# API Gateway Management

Khi làm việc với `api-gateway`, lưu ý đây là cổng giao tiếp tập trung và thường không có cấu trúc DB hay Service truyền thống như các microservice khác.

1. **Routing & Filtering:**
   - Tất cả cấu hình định tuyến (routes) tới `iam-service`, `fleet-service`, v.v. phải được định nghĩa rõ ràng (thường qua `application.yml` hoặc class cấu hình RouteLocator).
   - Filter (như JWT Authentication Filter) cần đặt ở đây để chặn các request không hợp lệ ngay tại cổng.

2. **Security:**
   - API Gateway là điểm chặn đầu tiên, phải validate tính toàn vẹn của Token (JWT) trước khi forward request xuống các service bên dưới (downstream).

3. **Rate Limiting & Resiliency:**
   - Áp dụng các quy tắc về Rate limit, Circuit Breaker để bảo vệ hệ thống khỏi các đợt tấn công DDoS hoặc khi một service nội bộ bị quá tải.
