# Hợp đồng event RabbitMQ (exchange `vector.events`)

Mỗi service giữ DTO riêng ở cả hai phía (không có module dùng chung), nên hợp đồng nằm ở **mẫu JSON** trong `contracts/events/<routing-key>.json`. Bên phát có test serialize ra đủ field của mẫu; bên nhận có test đọc mẫu vào DTO của mình. Sửa DTO một bên mà quên bên kia thì test đỏ.

Cấu hình Jackson của các test lấy từ `RabbitMQConfig.jsonMessageConverter()` thật: `JavaTimeModule` + `FAIL_ON_UNKNOWN_PROPERTIES=false`. Thiếu jsr310 từng làm payment bỏ mọi `order.delivered`.

## Bốn event đã có test hợp đồng

| Routing key | Bên phát (class) | Bên nhận (class) | Mẫu | Test bên phát | Test bên nhận |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `order.delivered` | order-service `dto.event.OrderDeliveredEvent` | payment-service `dto.event.OrderDeliveredEvent` (`OrderDeliveredEventListener`) | `contracts/events/order.delivered.json` | `OrderEventContractTest` | `OrderEventContractTest` (payment) |
| `order.returned` | order-service `dto.event.OrderReturnedEvent` | payment-service `dto.event.OrderReturnedEvent` (`OrderReturnedEventListener`) | `contracts/events/order.returned.json` | `OrderEventContractTest` | `OrderEventContractTest` (payment) |
| `order.created` | order-service `dto.event.OrderCreatedEvent` (+ `ShipmentUnitDispatchDto`) | dispatcher-service `AppController.handleOrderCreated` → `AppService.processNewOrder` (kiểu `any`) | `contracts/events/order.created.json` | `OrderEventContractTest` | `src/contracts/order-created.contract.spec.ts` (jest, giả `DispatchService`) |
| `task.status.changed` | dispatcher-service `StopStatusEventOutboxService.transition` (object literal, không có class) | order-service `dto.event.TaskStatusChangedEvent` (`FleetEventListener.handleTaskStatusChanged`) | `contracts/events/task.status.changed.json` | `src/contracts/task-status-changed.contract.spec.ts` | `TaskStatusChangedContractTest` |

## Lệch giữa hai bên đã thấy (chưa sửa, chỉ ghi nhận)

| Event | Lệch | Hậu quả |
| :--- | :--- | :--- |
| `order.delivered` | DTO payment có thêm `eventId`, `eventType`, `manifestId`, `currency`; order-service **không phát** các field này | Luôn `null` ở payment. `WalletService` không dùng làm khoá chống trùng thì vô hại; cần xem lại nếu sau này dựa vào `eventId` |
| `order.returned` | DTO payment có thêm `failureReason`; order-service không phát | Luôn `null` ở payment |
| `order.delivered` / `order.returned` | `driverId`, `orderId`, `businessUserId` là `UUID` bên phát, `String` bên nhận | Tương thích (UUID serialize thành chuỗi) |
| `order.delivered`, `order.returned`, `order.created` | order-service **phát** `LocalDateTime` dạng mảng số `[2026,11,20,9,30,15]` (ObjectMapper thô chưa tắt `WRITE_DATES_AS_TIMESTAMPS`), không phải chuỗi ISO | Payment đọc được cả mảng lẫn chuỗi ISO (có test cho cả hai). Dispatcher không dùng `timestamp`. Mẫu JSON ghi đúng dạng mảng. Đổi sang chuỗi ISO là đổi hợp đồng, cần làm có chủ đích |
| `task.status.changed` | `timestamp` / `plannedEtaAt` do dispatcher gửi dạng ISO có hậu tố `Z` (`toISOString()`), order-service đọc vào `LocalDateTime` | Đã có test: Jackson đọc được và quy về giờ UTC |

## Event khác chưa có test hợp đồng

`order.status.changed`, `order.cancellation.requested`, `driver.assigned`, `dispatch.manual_intervention_required`, `dispatch.handoff.located`, `incident.reported`, `accident.confirmed`, `pricing.change.notice`, `notification.broadcast`, `payment.*`. Thêm theo cách trên: mẫu JSON + hai test.
