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
| **C6 manifest/stops atomic persistence** | **no-op** | **no-op** | Existing Dispatcher offer announcement is invoked after manifest/stops commit; no outbox/retry added (C8) | Unchanged | No exchange, queue, routing key, consumer or payload change |
| **C3 escrow fencing/recovery** | **no-op** | **no-op** | Dispatcher assignment publishers and monetary Payment `wallet.transaction.recorded` remain unchanged; zero-value operation markers publish nothing | Unchanged | No new exchange, queue, routing key, consumer, or payload |
| **Arrival geofence** | **no-op** | **no-op** | Reuses Dispatcher `task.status.changed` after verified `ARRIVED` | Unchanged (`order-service`) | No exchange, queue, routing key, consumer, or payload change |
| **RedispatchExhaustedEvent v1** | `vector.events` (topic) | `dispatch.redispatch_exhausted.v1` | Existing Dispatcher PostgreSQL outbox publisher | Opt-in `AgentEventConsumer`, queue `dispatcher.agent.redispatch_exhausted.v1` | Runtime wiring prepared 2026-10-13; payload unchanged. ACK after attested durable case/run admission, episode deduplication in PostgreSQL. Quorum delivery-limit=3, dedicated `dispatcher.agent.dead` direct DLX, `.dead` quorum queue, at-least-once dead-lettering. Broker failure retires the session before bounded reconnect. No new event/publisher changes; actual broker compatibility/topology and runtime E2E remain unverified pending isolated activation approval. |
| **`DriverUserCreatedEvent`** | `user.exchange` | `user.driver.created` | `iam-service` | `fleet-service`, `iam-service` | 🟢 Đang sử dụng |
| **`BusinessUserCreatedEvent`** | `user.exchange` | `user.business.created` | `iam-service` | `iam-service` (chỉ log) | 🟡 Chờ phát triển |
| **`DriverVerifiedEvent`** | `user.exchange` | `user.driver.verified` | `iam-service` | `fleet-service` | 🟢 Đang sử dụng — Fleet atomically upserts an APPROVED minimal projection; later `user.driver.created` fills missing profile fields without downgrade. Duplicate and reversed ordering are idempotent. |
| **`EnterpriseVerifiedEvent`**| `vector.events` | `user.business.verified`| `iam-service` | `dispatcher-service` | 🟢 Đang sử dụng — includes enterprise contact/location snapshot so Dispatcher can create an active merchant safely if verification arrives before `enterprise.created`. |
| **`EnterpriseCreatedMessage`** | `vector.events` | `enterprise.created` | `iam-service` | `dispatcher-service` | 🟢 Đang sử dụng — creates the inactive merchant projection. |
| **`DriverSetupCompletedEvent`**| `driver.exchange` | `driver.setup.completed`| `fleet-service` | `iam-service` | 🟢 Đang sử dụng |
| **`TaskStatusChangedEvent`** | `vector.events` | `task.status.changed` | Dispatcher PostgreSQL `stop_status_event_outbox` publisher | Order `FleetEventListener` | Carries stable `eventId` (UUID), parent `orderId`, `shipmentUnitIds`, stop lifecycle, POD URL and notes. Dispatcher commits stop + event row atomically, publishes a persistent message with RabbitMQ confirm, and retries. Order deduplicates `eventId` in PostgreSQL `processed_task_status_events`; legacy messages without `eventId` still use lifecycle guards. |
| **`IncidentReportedEvent`** | `vector.events` | `incident.reported` | `fleet-service` | `order-service` | 🟢 Đang sử dụng |
| **`OrderCreatedEvent`** | `vector.events` | `order.created` | `order-service` | `dispatcher-service` | 🟢 Đang sử dụng |
| **`OrderDeliveredEvent`** | `vector.events` | `order.delivered` | `order-service` | `payment-service` | 🟢 Đang sử dụng — COD delivery competes atomically with matched QR on `(orderId, driverUserId)`; the payload schema is unchanged. |
| **`DriverAssignedEvent`** | `vector.events` | `driver.assigned` | Dispatcher `assignment_event_outbox` / `AssignmentEventPublisher` | Order `DispatcherEventListener` | C8: unchanged JSON fields (parent orderId, accepted shipmentUnitIds, driver/manifest/pickup metadata); stable AMQP messageId UUID. Acceptance+intent atomic; confirm/lease/retry publishing. Order `processed_assignment_events` marker+local business writes atomic; Payment stable-key check outside DB transaction. |
| **`ManifestCreatedEvent`** | `vector.events` | `manifest.created` | Dispatcher `assignment_event_outbox` / `AssignmentEventPublisher` | Fleet `ManifestEventListener` | C8: unchanged full accepted manifest/stops JSON; stable AMQP messageId UUID, durable confirmed retries. Existing transactional `(manifest_id, order_id, task_type)` unique task guard retained. |
| **Assignment dead-letter delivery** | `vector.events` | `order.driver-assigned.failed` | RabbitMQ DLX on `order.driver-assigned.queue` | Durable `order.driver-assigned.dlq` (operational replay) | C8: invalid events reject immediately; transient failures retry 3 total attempts, then reject/no requeue. Preserve original JSON/messageId on replay; queue DLX arguments require controlled rollout. |
| **`OrderAssignedEvent`** | `vector.events` | `order.assigned` | *(legacy)* | *(none)* | 🔴 Retired — do not recreate Fleet tasks from this event. |
