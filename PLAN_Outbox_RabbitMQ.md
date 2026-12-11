# Transactional outbox cho RabbitMQ

Nhánh `feature/rabbitmq-outbox` (cắt từ `origin/main` 2d5cb01), worktree `vector-backend-outbox`. Đã commit local, **chưa push, chưa deploy**.

## 1. Vấn đề

Trước đây các service gọi `rabbitTemplate.convertAndSend(...)` ngay trong code nghiệp vụ:

- broker lỗi hoặc mất kết nối thì event mất luôn (chỉ ghi log), dù DB đã commit;
- gửi trong transaction rồi transaction rollback thì consumer nhận "event ma" về một thay đổi không tồn tại;
- vài chỗ né rollback bằng cách gửi trong `afterCommit()`, nhưng vẫn mất event nếu broker lỗi đúng lúc đó.

## 2. Khảo sát publisher

### Java / Spring

| Service | Lớp publish | Exchange → routing key | Nơi gọi / transaction | Sau khi sửa |
|---|---|---|---|---|
| order | `OrderEventPublisher.publishOrderCreated` | `vector.events` → `order.created` | `OrderCreationState` (@Transactional); **trước đây gửi trong `afterCommit`** | outbox, ghi ở `beforeCommit` |
| order | `publishOrderCancellationRequested` | `vector.events` → `order.cancellation.requested` | `OrderServiceImpl.cancelOrder` (@Transactional) | outbox |
| order | `publishOrderStatusChanged` / `publishOrderDelivered` / `publishOrderReturned` | `vector.events` → `order.status.changed` / `order.delivered` / `order.returned` | `FleetEventListener` (@RabbitListener + @Transactional) | outbox |
| order | `PricingChangeNotificationService.broadcast` | `vector.events` → `notification.broadcast` | listener/lịch; không có transaction | outbox (mỗi lô một transaction riêng) |
| order | `EnterpriseLoyaltyOutboxPublisher` | `vector.events` → `event_type` trong bảng | đã là outbox riêng (`enterprise_loyalty_notification_outbox`) | **giữ nguyên** (xem mục 6) |
| payment | `PaymentTransactionNotifyListener` (JPA `@PostPersist/@PostUpdate`) | `vector.events` → `wallet.transaction.recorded` | trong flush của transaction lưu bút toán | outbox, ghi ngay trong flush |
| payment | `PaymentService.processOrderPayment` | `payment.exchange` → `payment.order.completed` | @Transactional | outbox |
| payment | `RepublishMessageRecoverer` (DLQ) | `payment.failed.*` | phía consumer, chuyển message lỗi | không đổi (không phải event nghiệp vụ) |
| iam | `UserEventPublisherServiceImpl` (8 hàm) | `user.exchange` → `user.driver.created`, `user.business.created`, `user.driver.verified`, `user.account.lock-changed`, `driver.document.submitted`; `vector.events` → `user.business.verified`, `user.kyc.reviewed`, `notification.broadcast` | `AuthServiceImpl.register*`, `AdminKycServiceImpl`, `DriverDocumentServiceImpl` (@Transactional); `DriverDocumentExpiryMonitor` (TransactionTemplate); `AdminUserServiceImpl` **trước đây gửi trong `afterCommit`**; `DataSeeder` (không transaction) | outbox; khoá/mở khoá giờ ghi trong transaction |
| iam | `EnterpriseMessagePublisher` | `vector.events` → `enterprise.created` | `AuthServiceImpl.registerEnterprise` (@Transactional), `DataSeeder` | outbox |
| iam | `AuthServiceImpl.revokeAllSessions` | Redis pub/sub (không phải RabbitMQ) | | không đổi |
| fleet | `FleetEventPublisher` | `vector.events` → `task.status.changed`, `incident.reported`, `driver.status.changed`, `accident.check.required`, `accident.confirmed` | `TasksServiceImpl`, `DriversServiceImpl`, `IncidentsServiceImpl` (@Transactional cấp lớp), `LocationEventListener` (@RabbitListener + @Transactional) | outbox |
| fleet | `DriverEventPublisherServiceImpl` | `driver.exchange` → `driver.setup.completed` | `DriversServiceImpl.create` (@Transactional) | outbox |
| storage | không publish RabbitMQ | | | |

### Node

| Service | Publish | DB | Trạng thái |
|---|---|---|---|
| dispatcher | `driver.assigned`, `manifest.created` (`assignment_event_outbox`), `task.status.changed` (`stop_status_event_outbox`) | Postgres (TypeORM) | **đã có outbox riêng** từ trước |
| dispatcher | `dispatch.offer.created`, `dispatch.manual_intervention_required`, `dispatch.handoff.located`, `manifest.rejected`, `manifest.completed` qua `DispatchService.publishEvent` → `RabbitPublisher.publish` | Postgres | **chưa làm** (xem mục 6) |
| chat | `chat.message.created`, `chat.call.missed` | MongoDB | để lại: muốn atomic phải dùng transaction Mongo (cần replica set) hoặc outbox collection + change stream; event chỉ dùng cho push thông báo |
| location | `sendToQueue` các queue mất/hồi GPS (`driver.lost`, `recovered`...) | Mongo + Redis | để lại: event suy từ heartbeat trong Redis, không gắn với transaction DB nào; lần quét cron sau phát lại được |
| notification | chỉ `channel.publish` sang DLX khi xử lý lỗi | Mongo | phía consumer, không áp dụng |

## 3. Thiết kế

Mỗi service Java có package `outbox` (bản sao giống nhau, đúng quy ước "giữ bản sao" của đợt refactor):

- **Bảng `outbox_events`**: `id` (identity, quyết định thứ tự), `message_id` (UUID, gửi đi làm AMQP `message_id`), `aggregate`, `event_type`, `exchange`, `routing_key`, `payload` (JSON, kiểu `json` để giữ nguyên từng byte), `headers` (JSON, gồm `__TypeId__`...), `content_type`, `status` (`PENDING`/`PUBLISHED`/`FAILED`), `attempts`, `next_attempt_at`, `last_error`, `created_at`, `published_at`. Có partial index cho hàng chờ, cho thứ tự theo aggregate và cho việc dọn bảng.
- **`OutboxWriter.enqueue(aggregate, eventType, exchange, routingKey, event)`**: chuyển event thành message bằng **chính MessageConverter của RabbitTemplate**, nên body JSON, header `__TypeId__` và content-type y hệt lúc gửi thẳng. Sau đó INSERT với `PROPAGATION_REQUIRED`: rollback thì event mất theo, gọi ngoài transaction thì tự mở transaction ngắn, gặp transaction read-only thì dùng `REQUIRES_NEW`. Sau commit, writer đánh thức relay để gửi ngay, không phải đợi vòng poll.
- **`OutboxRelay`**:
  - poll mỗi `outbox.relay.poll-delay-ms` (mặc định 1 s), cộng thêm `wakeUp()` sau mỗi commit;
  - mỗi lô là một transaction `SELECT … FOR UPDATE OF o SKIP LOCKED LIMIT 50`. Nhiều instance chạy cùng lúc cũng không gửi trùng;
  - **giữ thứ tự theo aggregate** (`Order:<id>`, `User:<id>`, `Driver:<id>`, `Wallet:<userId>`): một event chỉ được chọn khi không còn event `PENDING` nào cũ hơn cùng aggregate;
  - gửi bằng `rabbitTemplate.send(..., CorrelationData)` rồi **chờ publisher confirm** (`spring.rabbitmq.publisher-confirm-type=correlated`, timeout 5 s). Nhận ack thì đánh `PUBLISHED`; bị nack, timeout hay ném lỗi thì `attempts+1` và hẹn lại theo backoff 1 s → 2 s → … tối đa 5 phút;
  - không kết nối được broker (`AmqpConnectException`) thì dừng cả lô, để khỏi tiêu attempts của các bản ghi còn lại;
  - `attempts >= outbox.relay.max-attempts` (mặc định 20, tức khoảng 1 giờ) thì `FAILED`. Bản ghi FAILED giữ lại để tra soát, relay không tự gửi lại;
  - dọn bản ghi `PUBLISHED` cũ hơn `outbox.cleanup.retention-hours` (72 h) mỗi giờ, mỗi lần tối đa 10 000 dòng.
- **Bảo đảm**: at-least-once. Broker đã nhận nhưng service chết trước khi UPDATE thì lần sau gửi lại, nên consumer phải idempotent (mục 5).
- Cấu hình (application.properties, có biến môi trường): `OUTBOX_RELAY_ENABLED`, `OUTBOX_RELAY_POLL_DELAY_MS`, `OUTBOX_RELAY_BATCH_SIZE`, `OUTBOX_RELAY_MAX_ATTEMPTS`, `OUTBOX_CLEANUP_RETENTION_HOURS`.

**Không đổi** exchange, routing key, khai báo queue/exchange hay args (DLX) của bất kỳ queue nào. Message giữ nguyên body và header. Thêm duy nhất thuộc tính AMQP `message_id`, consumer hiện tại bỏ qua thuộc tính này.

## 4. Đã đổi (commit trên nhánh)

| Commit | Nội dung |
|---|---|
| `92fbbc9` order | outbox + `V16__create_outbox_events.sql`; `OrderEventPublisher` và broadcast đổi giá qua outbox; `order.created` chuyển từ `afterCommit` sang `beforeCommit` (cùng transaction tạo đơn) |
| `55b236c` payment | outbox + `V11__create_outbox_events.sql`; `wallet.transaction.recorded` (JPA listener, lấy `OutboxWriter` qua `ObjectProvider` để tránh vòng phụ thuộc với EntityManagerFactory), `payment.order.completed`; thêm `@EnableScheduling` |
| `89612d9` iam | outbox; **bật Flyway** (baseline 0, `V1__create_outbox_events.sql`; schema nghiệp vụ vẫn do `ddl-auto`); thêm dependency Flyway + Testcontainers; event khoá tài khoản ghi trong transaction thay cho `afterCommit` |
| `0e6ddd4` fleet | outbox; bật Flyway như iam; bản schema outbox chạy được trên cả H2 lẫn Postgres cho các `@SpringBootTest` dùng H2 (`src/test/resources/db/migration-h2`), relay tắt trong test |
| `d66745b` 4 service | ghi outbox bằng transaction riêng khi đang ở transaction read-only |

Số version migration: order V15 → **V16**, payment V10 → **V11**. iam và fleet trước đây chưa có Flyway nên bắt đầu từ **V1**.

### Test đã chạy (Docker Desktop + Testcontainers Postgres 16)

- `OutboxRelayTest` (mỗi service 9 test): gửi thành công thì đúng body, header `__TypeId__`, exchange và routing key như gửi thẳng, trạng thái thành PUBLISHED; **rollback transaction thì không có bản ghi và không gửi gì**; broker sập thì vẫn PENDING, có backoff, lần sau gửi được; bị nack thì thử lại; quá số lần thì FAILED và không gửi nữa; giữ thứ tự trong cùng aggregate; dọn bảng; backoff; transaction read-only. **9/9 qua ở cả order, payment, iam, fleet.**
- payment: `PaymentOutboxJpaIntegrationTest` (luồng JPA thật: commit thì có event, rollback thì không) 2/2; `PaymentServiceApplicationTests` (nạp context với Postgres) 1/1; `PaymentFlywayMigrationTest` 4/4; `WalletServiceEscrowBoundaryTest` 3/3.
- order: `OrderCreationStateIntegrationTest` 11/11 (đã sửa test cũ "publish sau commit" thành "ghi trong transaction đang commit"); `FleetEventListenerPostgresIntegrationTest` 2/2; `OrderServiceImplCancellationTest` 12/12; `PricingChangeNotificationServiceTest` 4/4.
- iam: `OutboxFlywayMigrationTest` (baseline DB đã có bảng do ddl-auto, giữ nguyên dữ liệu, khởi động lại không chạy thêm) 1/1; `UserEventPublisherServiceImplTest` 2/2; `AuthServiceImplTest` 32/32; `AdminUserServiceImplTest` 11/11; `DriverDocumentExpiryMonitorTest` 4/4. `IamServiceApplicationTests` bị bỏ qua như cũ vì cần `.env`.
- fleet: `OutboxFlywayMigrationTest` 1/1; `FleetServiceApplicationTests` 1/1; `TasksServiceTests` 2/2 (ghi outbox vào H2); `DriverProjectionServiceTest` 5/5; các test listener/service liên quan đều qua. Riêng `TasksServiceTests` khi chạy **chung** với các test Spring khác thì lỗi lúc Spring khởi động lại context cache: container `vector_rabbitmq` local (bật theo Docker Desktop) từ chối tài khoản `guest`. Lỗi do môi trường, chạy riêng thì qua.

## 5. Consumer và nhận trùng (at-least-once)

| Consumer | Event | Idempotent? |
|---|---|---|
| payment `WalletService.settleOrderDelivery` | `order.delivered` | **Có**: cước chặn theo (orderId, ví tài xế, NET_PAYOUT/MARGIN_LOAN_REPAYMENT/PLATFORM_FEE_DEDUCTION); ký quỹ qua sổ `driver_escrows` (release lần hai trả 0); COD theo trạng thái `cod_settlements` |
| payment `settleOrderReturn` | `order.returned` | **Có** (`existsByOrderIdAndWalletAndTransactionTypeIn`) |
| order `FleetEventListener.handleTaskStatusChanged` | `task.status.changed` | **Có** khi event mang `eventId` (`processed_task_status_events`, ON CONFLICT DO NOTHING); event cũ không có `eventId` (từ fleet-service) dựa vào guard vòng đời trạng thái |
| dispatcher `handleOrderCreated` | `order.created` | **Có** (kiểm `dispatcher_orders` đã tồn tại) |
| dispatcher `handleEnterpriseCreated` | `enterprise.created` | **Có** (`orIgnore`) |
| notification `broadcast.handler` | `notification.broadcast` | **Có** (eventId = broadcastId:userId, unique index Mongo) |
| notification `loyalty-voucher.handler` | voucher | **Có** (eventId) |
| notification `wallet-transaction`, `order-status-changed`, `kyc-reviewed`, `chat-message` | | **Chưa**: không có eventId, nhận trùng sẽ báo 2 lần (chỉ là thông báo, không dính tiền). Cách sửa rẻ: dùng `msg.properties.messageId` (relay đã gán `message_id` của outbox) làm `eventId` |
| fleet `UserEventListener` (driver.created/verified/document) | | Projection dạng upsert theo userId. Chưa soát hết từng nhánh |

## 6. Còn lại

1. **dispatcher-service**: 5 event còn gửi thẳng qua `DispatchService.publishEvent` (`dispatch.offer.created`, `dispatch.manual_intervention_required`, `dispatch.handoff.located`, `manifest.rejected`, `manifest.completed`). Nên gom về một bảng outbox chung theo mẫu `stop_status_event_outbox` sẵn có (TypeORM migration + relay `publishConfirmed`). Chưa làm vì service này rất lớn (dispatch.service.ts khoảng 6 800 dòng) và đã có 2 outbox riêng.
2. `EnterpriseLoyaltyOutboxPublisher` (order) là outbox riêng có từ trước, gửi **không chờ confirm** và không có `FOR UPDATE SKIP LOCKED`. Có thể chuyển sang `OutboxWriter`. Để nguyên để không đụng luồng hạng thành viên.
3. notification-service: dùng AMQP `message_id` làm `eventId` cho các handler chưa chống trùng (mục 5).
4. chat-service, location-service: để lại (lý do ở mục 2).
5. Quan sát thêm (chưa sửa, ngoài phạm vi): `OrderCreationState.afterCommit` vẫn `histories.save(...)` trong `afterCommit()`. Theo tài liệu Spring, lúc đó transaction đã commit nên lệnh ghi có thể không được commit. Cần kiểm tra lịch sử "Order created successfully" có thật sự lưu không.
6. Chưa có màn hình hoặc API admin cho event FAILED. Hiện phải đẩy lại bằng SQL (mục 7).

## 7. Deploy (chưa làm)

1. Kiểm tra mỗi service dùng **DB riêng**: `IAM_DB_NAME`, `FLEET_DB_NAME`, `ORDER_DB_NAME`, `PAYMENT_DB_NAME` phải khác nhau. iam/fleet mới bật Flyway; dùng chung DB thì `flyway_schema_history` và `outbox_events` sẽ đè nhau.
2. Backup 4 DB trên máy dữ liệu trước khi deploy.
3. Build và deploy lại **order, payment, iam, fleet** (CI như thường lệ). Lúc khởi động:
   - order chạy V16, payment chạy V11;
   - iam và fleet baseline ở version 0 rồi chạy V1. Mọi lệnh đều `IF NOT EXISTS`, không động tới bảng nghiệp vụ.
4. Không xoá hay khai báo lại queue/exchange nào: nhánh này không đổi args queue.
5. Kiểm sau deploy:
   - `SELECT status, count(*) FROM outbox_events GROUP BY status;` trên từng DB: `PENDING` phải về 0 sau vài giây, không có `FAILED`;
   - log `[OUTBOX]` không có cảnh báo `publisher-confirm-type`;
   - tạo một đơn thử, thấy dispatcher nhận `order.created` như cũ.
6. Đẩy lại event FAILED sau khi đã xử lý nguyên nhân:
   ```sql
   UPDATE outbox_events SET status = 'PENDING', attempts = 0, next_attempt_at = now(), last_error = NULL
   WHERE status = 'FAILED';
   ```
7. Tắt khẩn cấp relay mà không rollback code: đặt `OUTBOX_RELAY_ENABLED=false`. Event vẫn được ghi vào bảng và sẽ được gửi khi bật lại.
