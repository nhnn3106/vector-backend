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

4. **Service Context Paths Map:**
   Để gateway hoạt động trơn tru với các service, bắt buộc `proxy.middleware.ts` phải phân giải đúng context path như sau:
   - `iam-service`: Nổi bật là service này cấu hình tiền tố `/api` một cách tự động thông qua `WebMvcConfig.java`. Do đó, mặc dù Controller khai báo là `@RequestMapping("/v1/auth")` thì thực tế URL sẽ là `/api/v1/auth`. Các endpoint: `/api/v1/auth`, `/api/v1/admin/kyc`.
   - `storage-service`: `/v1/upload` (Lưu ý: Không có tiền tố `/api`. Vì vậy CẦN sử dụng `pathRewrite` trong Gateway để cắt bỏ `/api` từ Frontend Next.js truyền xuống).
   - `order-service`: `/api/v1/orders` (Cấu hình cứng trong @RequestMapping).
   - `fleet-service`: `/api/v1/drivers`, `/api/v1/vehicles`, `/api/v1/tasks`, `/api/v1/incidents`, `/api/v1/vehicle-bookings`, v.v. (Cấu hình cứng trong @RequestMapping).
   - `dispatcher-service`: `/api/v1/dispatch`, `/api/v1/manifests`, `/api/v1/addon-offers`, and `/api/v1/drivers/:driverId/addon-offers`. Add-on offer paths must be routed to Dispatcher before the generic Fleet `/api` fallback.
