---
name: api-gateway-management
description: Quy trình và tiêu chuẩn quản lý cho api-gateway
---
# API Gateway Management

Human Approval API (2026-10-18): exact
`/api/v1/dispatch/agent-proposals/:proposalId/approval` defaults to
`DISPATCHER_SERVICE_URL`, before generic service matching. Optional
`DISPATCHER_AGENT_APPROVAL_SERVICE_URL` overrides only this exact approval path for an
isolated business API host; all other Dispatcher routes retain their original target.
It never implicitly uses the optional
read-only `DISPATCHER_AGENT_SERVICE_URL` target. Existing bearer authentication and
Dispatcher's DISPATCHER/SUPER_ADMIN guard remain authoritative; no path rewrite or
public-auth exception was added. Gateway tests verify target/bearer preservation and
401 without a token. The running local Gateway image has not been replaced in this
component; isolated native HTTP approval tests do not claim public Gateway rollout.

Khi làm việc với `api-gateway`, lưu ý đây là cổng giao tiếp tập trung và thường không có cấu trúc DB hay Service truyền thống như các microservice khác.

1. **Routing & Filtering:**
   - Tất cả cấu hình định tuyến (routes) tới `iam-service`, `fleet-service`, v.v. phải được định nghĩa rõ ràng (thường qua `application.yml` hoặc class cấu hình RouteLocator).
   - Filter (như JWT Authentication Filter) cần đặt ở đây để chặn các request không hợp lệ ngay tại cổng.

2. **Security:**
   - API Gateway là điểm chặn đầu tiên, phải validate tính toàn vẹn của Token (JWT) trước khi forward request xuống các service bên dưới (downstream).
   - Gateway xóa header `X-Internal-Api-Key` do client tự gửi trước khi proxy (trong `AuthMiddleware.SPOOFABLE_HEADERS`). Điều này đảm bảo endpoint internal-only như `/api/v1/routing/route-durations` không bị lộ ra bên ngoài.

3. **Rate Limiting & Resiliency:**
   - Áp dụng các quy tắc về Rate limit, Circuit Breaker để bảo vệ hệ thống khỏi các đợt tấn công DDoS hoặc khi một service nội bộ bị quá tải.

4. **Service Context Paths Map:**
   Để gateway hoạt động trơn tru với các service, bắt buộc `proxy.middleware.ts` phải phân giải đúng context path như sau:
   - `iam-service`: Controller khai báo `/v1/...`; `WebMvcConfig.java` không thêm tiền tố `/api`. Gateway dùng `iamProxy.pathRewrite: { '^/api/v1': '/v1' }`. Các context: `/api/v1/auth`, `/api/v1/admin/kyc`, `/api/v1/documents`, `/api/v1/enterprises`.
   - **Enterprise ownership (05/09/2026):** `GET /api/v1/enterprises/{enterpriseId}/owner` → IAM `/v1/enterprises/{enterpriseId}/owner`; alias `/v1/enterprises/...` cũng đi qua Gateway. `src/middleware/proxy.middleware.ts` khớp nguyên segment `enterprises` trước các route dùng substring để ID sai không bị gửi sang service khác. Route không nằm trong danh sách public; Gateway kiểm JWT và giữ Bearer token cho IAM tự xác minh. IAM chỉ cho BUSINESS tra doanh nghiệp của mình hoặc SUPER_ADMIN/DISPATCHER tra để tạo thay. Test proxy thật với upstream giả lập xác minh path rewrite, token forwarding, chặn request không token và ranh giới segment.
   - `storage-service`: `/v1/upload` (Lưu ý: Không có tiền tố `/api`. Vì vậy CẦN sử dụng `pathRewrite` trong Gateway để cắt bỏ `/api` từ Frontend Next.js truyền xuống).
   - `order-service`: `/api/v1/orders` (Cấu hình cứng trong @RequestMapping).
     - `GET /api/v1/orders/internal/**` is private service-to-service surface. `ProxyMiddleware` returns 404 for this prefix, and Order independently requires `ROLE_INTERNAL`. Gateway continues stripping client-supplied `X-Internal-Api-Key`.
   - `fleet-service`: `/api/v1/drivers`, `/api/v1/vehicles`, `/api/v1/tasks`, `/api/v1/incidents`, `/api/v1/vehicle-bookings`, v.v. (Cấu hình cứng trong @RequestMapping).
   - `dispatcher-service`: `/api/v1/dispatch`, `/api/v1/manifests`, `/api/v1/addon-offers`, and `/api/v1/drivers/:driverId/addon-offers`. Add-on offer paths must be routed to Dispatcher before the generic Fleet `/api` fallback.
   - `dispatcher-service` Agent operator reads (2026-10-13): exact segment `/api/v1/agent` forwards unchanged to Dispatcher before generic Fleet fallback. Optional `DISPATCHER_AGENT_SERVICE_URL` selects an isolated Agent host only for this segment; unset uses the existing Dispatcher target. Business Dispatcher routes retain `DISPATCHER_SERVICE_URL`. GET-only status/cases/by-manifest/case-ID endpoints require a signed SUPER_ADMIN/DISPATCHER JWT in Dispatcher, in addition to Gateway authentication. Agent disabled/unavailable returns an explicit state/503. Local synthetic-upstream tests cover bearer forwarding, segment boundary, isolated routing and missing-token denial; no actual host or business database was activated.
   - `ai-routing-service`: `/api/v1/routing`, `/api/v1/routes`, and `/api/v1/pricing`. The stop-ETA duration boundary `/api/v1/routing/route-durations` is covered by the existing `/routing` matcher, so adding it requires no proxy code change. **Endpoint `/api/v1/routing/route-durations` là internal-only: Gateway xóa `X-Internal-Api-Key` do client gửi, chỉ các lời gọi service-to-service (Dispatcher) mới có key.**

Human approval readback (2026-10-18): the same exact approval path also accepts
GET with decisionId query, keeps JWT authentication intact and routes to the
explicit approval target; no public auth exception or route rewrite was added.
Proxy regression and real isolated Gateway tests cover GET, POST, 401/403,
actor-scoped receipt readback and replay. Test runtime uses 127.0.0.1:18080;
production/business Gateway was not restarted. Its test-only bootstrap allows only
local auth-session sharing and E2E domain reads/approval writes; unrelated routes
(including Payment and IAM admin writes) are unavailable.
