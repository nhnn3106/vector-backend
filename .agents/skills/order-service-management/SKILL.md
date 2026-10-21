---
name: order-service-management
description: Quy trình và tiêu chuẩn quản lý DB, Controller, và Service layer cho order-service
---
# Order Service Management

## Voucher time contract (2026-10-21)

Campaign form datetimes remain Vietnam wall time at the API boundary; the existing
`VietnamTime` conversion and V13 migration store them as UTC. Do not shift those
rows again. `LoyaltyVoucherResponse` issuedAt/expiresAt/usedAt/revokedAt are UTC
instants serialized with `UtcTimestamps.PATTERN` (including Z), so browser display
and expiry checks use the same instant. Calendar source-period fields are unchanged.
Regression checks cover immediate grant, form round-trip, duplicate grant and JSON
serialization. Gateway routes and RabbitMQ Event Registry: no-op.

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

## C8 assignment inbox (2026-10-13)
- `DispatcherEventListener.handleDriverAssigned(event, Message)` consumes stable AMQP messageId. Legacy metadata-free messages use a deterministic UUID from manifest/driver/parent/sorted unit IDs; no new JSON field.
- `processed_assignment_events` UUID primary key and `INSERT ... ON CONFLICT DO NOTHING` fence concurrent local duplicates. Marker, Order/history/contact writes and selected unit driver binding run under the same TransactionTemplate/JPA transaction, with the existing Order status lock. Any required write failure propagates and rolls back the marker.
- Existing stable-key Payment escrow compatibility check runs BEFORE the local transaction and writes no local data. Repeated/concurrent calls rely on the unchanged Payment hold key. `applyAssignmentUnits` performs only local binding. Previously completed inbox events skip Payment entirely.
- Assignment AUTO acknowledgment occurs only after successful method return/transaction commit. Dedicated factory retries transient failures twice (3 total attempts, 500ms/1000ms backoff); invalid event/units/HTTP400 or422 cause immediate rejection, including wrapped causes. Exhaustion rejects to `order.driver-assigned.dlq` via `vector.events`/`order.driver-assigned.failed`. Durable DLQ requires monitored/manual replay with messageId preserved; no automated DLQ replay added.
- `updateOrderStatus` WebSocket notification runs after local commit, avoiding rolled-back business notifications. WebSockets remain best effort, not a second durable event mechanism.
- Migration FILE only: `V8__processed_assignment_events.sql`. Existing assignment queue must be drained/preserved and redeclared with its new DLX arguments during an approved maintenance rollout; incompatible in-place declaration fails RabbitMQ precondition checks.

- Escrow preflight reads `ShipmentUnitRepository.findForAssignmentEscrow` with explicit item join-fetch because ShipmentUnit.orderItem is LAZY; declared values are materialized before the Payment RPC. Existing unit queries remain unchanged; legacy parent items/contact use the existing OrderRepository.findById EntityGraph.
