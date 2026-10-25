# peak-hour-batch-dispatch

## Service
`vector-backend/dispatcher-service` — module `dispatch/`

## Purpose

Hiện tại, `recoverUnassignedOrders()` chạy mỗi 20s, gom tất cả đơn CREATED rồi gọi `planAutoDispatch()` — mỗi vòng chỉ thấy những đơn đã tồn tại tại thời điểm cron tick. Trong giờ cao điểm (11h–13h, 17h–20h), đơn đổ về liên tục: một đơn đến ngay sau cron tick phải chờ ~20s, và mỗi vòng dispatch xử lý tập đơn nhỏ → VRP tối ưu cục bộ, dẫn đến:

1. **Phân bổ xe chưa tối ưu**: đơn đầu vòng giành xe gần nhất, đơn sau phải nhận xe xa hơn dù một xe đang trên đường đi ngang qua.
2. **Bỏ lỡ cơ hội gộp pickup**: hai đơn cùng khu vực lấy hàng nhưng rơi vào hai vòng khác nhau, mỗi đơn đi một xe thay vì gộp.
3. **Tần suất gọi VRP cao**: mỗi 20s một lần gọi AI Routing, tạo áp lực lên routing service khi fleet lớn.

Feature này thêm chế độ **Peak Hour Batch Dispatch** — khi hệ thống phát hiện đang ở giờ cao điểm (qua config thời gian hoặc demand pressure), nó:
- **Tích luỹ đơn** trong một cửa sổ dài hơn (mặc định 120s, tuỳ chỉnh được).
- Khi cửa sổ đóng, chạy **VRP toàn cục** cho TOÀN BỘ đơn tích luỹ + TOÀN BỘ xe khả dụng, thay vì xử lý tuần tự từng cụm nhỏ.
- Ngoài giờ cao điểm: giữ nguyên flow hiện tại (greedy tuần tự mỗi 20s).

Hai chiến lược song song:
- **Greedy tuần tự** (mặc định, off-peak): flow `recoverUnassignedOrders` hiện tại, không thay đổi.
- **VRP toàn cục** (peak-hour): batch lớn, tối ưu toàn cục, ít lần gọi VRP hơn nhưng mỗi lần hiệu quả hơn.

## API / Interface

### 1. Config mới: `PeakHourBatchConfig`

```typescript
// dispatch/dto/peak-hour-batch.config.ts
import { z } from 'zod';

export const PeakHourWindowSchema = z.object({
  startHour: z.number().int().min(0).max(23),
  startMinute: z.number().int().min(0).max(59),
  endHour: z.number().int().min(0).max(23),
  endMinute: z.number().int().min(0).max(59),
});

export const PeakHourBatchConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Các khung giờ cao điểm trong ngày (giờ địa phương, Asia/Ho_Chi_Minh). */
  windows: z.array(PeakHourWindowSchema).min(1).default([
    { startHour: 11, startMinute: 0, endHour: 13, endMinute: 0 },
    { startHour: 17, startMinute: 0, endHour: 20, endMinute: 0 },
  ]),
  /** Thời gian tích luỹ đơn trước khi batch dispatch (giây). */
  accumulationWindowSeconds: z.number().int().min(30).max(600).default(120),
  /** Số đơn tối thiểu để kích hoạt batch (nếu chưa đủ, chờ hết window rồi dispatch). */
  minOrdersForBatch: z.number().int().min(2).default(5),
  /** Số đơn tối đa mỗi batch (nếu vượt, tách thành nhiều batch). */
  maxOrdersPerBatch: z.number().int().min(10).max(500).default(200),
  /** Nếu true, dùng demand pressure từ DemandService để tự động bật batch khi demandRatio > threshold, bất kể có đang trong window hay không. */
  useDemandPressure: z.boolean().default(false),
  /** Ngưỡng demandRatio kích hoạt batch (chỉ dùng khi useDemandPressure = true). */
  demandPressureThreshold: z.number().min(1).default(3),
  /** Timeout cho VRP call khi batch lớn (ms). Batch lớn hơn cần thời gian tính lâu hơn. */
  vrpBatchTimeoutMs: z.number().int().min(5000).max(120000).default(60000),
});

export type PeakHourBatchConfig = z.infer<typeof PeakHourBatchConfigSchema>;
export type PeakHourWindow = z.infer<typeof PeakHourWindowSchema>;
```

### 2. Endpoint mới: `POST /api/v1/dispatch/batch/trigger`

Cho phép admin/dispatcher chủ động trigger một batch dispatch ngoài cửa sổ tự động.

```
POST /api/v1/dispatch/batch/trigger
Authorization: Bearer <dispatcher-token>

Request body:
{
  "reason": "manual_peak_override",
  "maxOrders"?: number  // optional, override maxOrdersPerBatch
}

Response 200:
{
  "batchId": "uuid",
  "ordersIncluded": number,
  "vehiclesConsidered": number,
  "manifestsCreated": number,
  "unassignedOrderIds": string[],
  "durationMs": number,
  "strategy": "GLOBAL_VRP"
}

Response 409:
{ "message": "A batch dispatch is already running." }
```

### 3. Endpoint mới: `GET /api/v1/dispatch/batch/status`

Trả trạng thái batch hiện tại (đang tích luỹ, đang chạy VRP, hoặc idle).

```
GET /api/v1/dispatch/batch/status
Authorization: Bearer <dispatcher-token>

Response 200:
{
  "mode": "PEAK_BATCH" | "GREEDY_SEQUENTIAL",
  "isPeakHour": boolean,
  "currentBatch": {
    "batchId": "uuid",
    "status": "ACCUMULATING" | "DISPATCHING" | "IDLE",
    "accumulatedOrders": number,
    "windowOpensAt": "ISO datetime",
    "windowClosesAt": "ISO datetime",
    "nextDispatchAt": "ISO datetime"
  } | null,
  "lastBatch": {
    "batchId": "uuid",
    "completedAt": "ISO datetime",
    "ordersDispatched": number,
    "manifestsCreated": number,
    "unassignedCount": number,
    "durationMs": number
  } | null
}
```

### 4. Socket.IO events

```typescript
// Khi batch bắt đầu tích luỹ
{
  event: 'dispatch:batch_accumulating',
  payload: {
    batchId: string,
    windowClosesAt: string,    // ISO datetime
    accumulatedOrders: number, // cập nhật mỗi khi đơn mới vào
  }
}

// Khi batch dispatch bắt đầu chạy VRP
{
  event: 'dispatch:batch_dispatching',
  payload: {
    batchId: string,
    totalOrders: number,
    totalVehicles: number,
  }
}

// Khi batch dispatch xong
{
  event: 'dispatch:batch_completed',
  payload: {
    batchId: string,
    manifestsCreated: number,
    ordersDispatched: number,
    unassignedCount: number,
    durationMs: number,
  }
}
```

## Logic

### Bước 0: Khởi tạo PeakHourBatchService

1. `PeakHourBatchService` được inject vào `DispatchService`, đọc config từ env/DB.
2. Service quản lý state machine nội bộ: `IDLE → ACCUMULATING → DISPATCHING → IDLE`.
3. Đăng ký một scheduler riêng (không dùng chung cron `recoverUnassignedOrders`).

### Bước 1: Xác định chế độ hiện tại

4. Mỗi lần `recoverUnassignedOrders()` tick (20s), TRƯỚC khi gọi `planAutoDispatch`:
   a. Hỏi `PeakHourBatchService.isActive()`:
      - Nếu `config.enabled = false` → luôn trả `false`.
      - Nếu thời gian hiện tại nằm trong bất kỳ `config.windows` nào → `true`.
      - Nếu `config.useDemandPressure = true` VÀ `DemandService.getLatestPressure()` có `demandRatio >= config.demandPressureThreshold` → `true`.
   b. Nếu `isActive() = true` → **không** chạy `planAutoDispatch`, thay vào đó enqueue orders vào batch hiện tại.
   c. Nếu `isActive() = false` → chạy `planAutoDispatch` như bình thường (greedy tuần tự).

### Bước 2: Tích luỹ đơn (ACCUMULATING)

5. Khi batch chuyển sang ACCUMULATING:
   a. Ghi nhận `windowOpensAt = now`, tính `windowClosesAt = now + accumulationWindowSeconds`.
   b. Emit Socket.IO `dispatch:batch_accumulating`.
6. Mỗi tick 20s của `recoverUnassignedOrders`:
   a. Gọi `gatherCandidateOrders()` như bình thường.
   b. Thay vì dispatch, chỉ đếm và log: `Batch accumulating: ${count} orders queued.`
   c. Emit cập nhật `dispatch:batch_accumulating` với `accumulatedOrders` mới.
7. **Early trigger**: nếu số đơn tích luỹ >= `maxOrdersPerBatch` trước khi window đóng → chuyển sang DISPATCHING ngay (không chờ hết window).
8. **Đơn EXPRESS**: đơn hỏa tốc KHÔNG chờ batch — dispatch ngay lập tức bằng flow riêng (giữ nguyên logic hiện tại trong `planAutoDispatch`). Chỉ đơn STANDARD mới vào batch.

### Bước 3: Dispatch batch (DISPATCHING)

9. Khi `windowClosesAt` hoặc early trigger:
   a. Đặt lock `isBatchDispatching = true` (tương tự `isRecoveringUnassignedOrders`).
   b. Gom TOÀN BỘ đơn CREATED + DELAYED (gọi `gatherCandidateOrders()`), lọc bỏ EXPRESS.
   c. Nếu `orders.length < minOrdersForBatch` → dispatch bằng `planAutoDispatch` bình thường (greedy), không cần VRP toàn cục cho batch nhỏ.
   d. Nếu `orders.length > maxOrdersPerBatch` → tách thành nhiều batch theo pickup cluster (dùng `clusterOrdersByPickup()` có sẵn), mỗi batch <= `maxOrdersPerBatch`.
10. Gom TOÀN BỘ xe khả dụng (không giới hạn radius — fleet-wide):
    a. Gọi `gatherAvailableVehicles()` với radius rất lớn (hoặc fleet-wide flag).
    b. Loại trừ xe đã có manifest ASSIGNED/IN_PROGRESS (chỉ xe rảnh).
11. Emit Socket.IO `dispatch:batch_dispatching`.
12. Gọi `callAiRoutingVrp(allOrders, allVehicles)` với timeout lớn hơn (`vrpBatchTimeoutMs`).
    - AI Routing VRP solver nhận tất cả đơn + tất cả xe → tối ưu toàn cục: item nào lên xe nào, route từng xe, minimize tổng khoảng cách + balance workload.
13. Persist manifests giống flow hiện tại (`persistNewManifest`, emit offers, etc.).
14. Đơn VRP không assign được → mark `WAITING_FOR_DRIVER`, sẽ được `recoverUnassignedOrders` cron pick up ở vòng kế (lúc đó nếu vẫn peak → chờ batch tiếp; nếu hết peak → dispatch greedy ngay).
15. Emit Socket.IO `dispatch:batch_completed`.
16. Reset state → IDLE.

### Bước 4: Chuyển tiếp peak ↔ off-peak

17. Khi hết giờ cao điểm (hoặc demand pressure giảm dưới threshold):
    a. Nếu đang ACCUMULATING → force dispatch batch hiện tại ngay lập tức (không chờ hết window).
    b. Nếu đang DISPATCHING → để batch chạy xong.
    c. Chuyển về chế độ greedy tuần tự — `recoverUnassignedOrders` hoạt động bình thường.
18. Khi vào giờ cao điểm:
    a. Nếu `recoverUnassignedOrders` đang chạy → để vòng hiện tại xong.
    b. Bắt đầu tích luỹ từ vòng kế tiếp.

### Bước 5: Metrics & observability

19. Log chi tiết mỗi batch: `batchId, ordersCount, vehiclesCount, vrpDurationMs, manifestsCreated, unassignedCount`.
20. Emit metrics cho monitoring:
    - `dispatch.batch.orders_accumulated` (gauge)
    - `dispatch.batch.vrp_duration_ms` (histogram)
    - `dispatch.batch.manifests_created` (counter)
    - `dispatch.batch.unassigned_orders` (counter)

## Dependencies

| Dependency | Vai trò | Giao tiếp |
|---|---|---|
| `dispatch.service.ts` | Gọi `gatherCandidateOrders()`, `gatherAvailableVehicles()`, `callAiRoutingVrp()`, `persistNewManifest()` | Internal method call |
| `demand.service.ts` | Cung cấp `DemandPressure` để tự động detect peak | Internal method call |
| AI Routing Service (`/optimize-vrp`) | VRP toàn cục cho batch lớn | HTTP |
| `dispatch.gateway.ts` | Emit Socket.IO events cho admin dashboard | WebSocket |
| `dispatch.controller.ts` | Mount endpoints `batch/trigger`, `batch/status` | HTTP |
| PostgreSQL | Persist manifests | SQL |
| Redis | Lưu trạng thái batch hiện tại (crash recovery) | Redis |

## Edge Cases

### E1: Dispatcher restart giữa lúc ACCUMULATING
- **Hành vi**: Trạng thái batch (batchId, windowOpensAt, accumulatedOrderCount) lưu trong Redis. Khi restart, `PeakHourBatchService.onModuleInit()` đọc Redis: nếu có batch đang ACCUMULATING và chưa hết window → tiếp tục tích luỹ. Nếu window đã hết → dispatch ngay.

### E2: Không có xe khả dụng khi batch dispatch
- **Hành vi**: Tất cả đơn mark `WAITING_FOR_DRIVER`. Khi có xe mới (`triggerFastRecoveryCheck`), nếu vẫn peak → đơn chờ batch tiếp. Nếu off-peak → dispatch greedy ngay.

### E3: VRP timeout cho batch lớn
- **Hành vi**: Nếu VRP trả timeout, tách batch thành 2 nửa theo pickup cluster, gọi VRP riêng cho mỗi nửa (fallback từ global VRP xuống cluster VRP). Nếu vẫn timeout → fallback sang greedy tuần tự (`planAutoDispatch` bình thường).

### E4: Đơn EXPRESS đến trong peak hour
- **Hành vi**: EXPRESS KHÔNG chờ batch. `recoverUnassignedOrders` vẫn gọi `planAutoDispatch` cho EXPRESS orders ngay lập tức. Chỉ STANDARD orders mới vào batch queue.

### E5: Batch chỉ có 1-2 đơn khi window đóng
- **Hành vi**: Nếu `orders.length < minOrdersForBatch` → dispatch bằng `planAutoDispatch` bình thường (greedy), không gọi VRP toàn cục cho batch quá nhỏ. Tránh overhead không cần thiết.

### E6: Đơn bị cancel trong lúc ACCUMULATING
- **Hành vi**: Không tracking đơn cụ thể trong accumulation — khi dispatch, `gatherCandidateOrders()` chỉ lấy đơn CREATED/DELAYED tại thời điểm đó. Đơn đã cancel tự nhiên không xuất hiện.

### E7: Hai batch chạy đồng thời (race condition)
- **Hành vi**: Lock `isBatchDispatching` (boolean + Redis lock) đảm bảo chỉ một batch chạy tại một thời điểm. Manual trigger khi đang DISPATCHING → trả 409 Conflict.

### E8: Peak window chồng lấn
- **Hành vi**: Config validation reject nếu hai window overlap. `isActive()` check OR logic trên danh sách windows nên không ảnh hưởng runtime.

### E9: Demand pressure dao động nhanh (bật tắt liên tục)
- **Hành vi**: Một khi batch đã bắt đầu ACCUMULATING, nó chạy hết window bất kể demand pressure giảm giữa chừng. Chỉ check demand pressure khi quyết định bắt đầu batch MỚI, không cancel batch đang chạy.

### E10: Đơn nhiều kiện (multi-shipment-unit) trong batch
- **Hành vi**: `gatherCandidateOrders()` đã trả về per-shipment-unit entries. VRP toàn cục xử lý chúng như các "đơn" riêng — giống flow hiện tại. Các kiện cùng parent order có thể lên cùng xe hoặc khác xe tuỳ VRP quyết định.

## Tests

### T1: Happy path — batch dispatch trong peak hour
- **Input**: Config enabled, window 11:00–13:00, thời gian hiện tại 11:30. 15 đơn CREATED, 8 xe AVAILABLE. `accumulationWindowSeconds = 60`.
- **Expected**: Sau 60s tích luỹ, VRP toàn cục chạy với 15 đơn + 8 xe. Manifests tạo thành công. Event `dispatch:batch_completed` emit.

### T2: Off-peak fallback sang greedy
- **Input**: Config enabled, window 11:00–13:00, thời gian hiện tại 15:00. 5 đơn CREATED.
- **Expected**: `isActive() = false`. `recoverUnassignedOrders` gọi `planAutoDispatch` bình thường (greedy tuần tự). Không có batch nào.

### T3: EXPRESS không chờ batch
- **Input**: Peak hour, 3 đơn STANDARD + 1 đơn EXPRESS trong batch window.
- **Expected**: EXPRESS dispatch ngay trong cron tick tiếp theo. 3 đơn STANDARD chờ hết window rồi batch dispatch.

### T4: Early trigger khi đạt maxOrdersPerBatch
- **Input**: `maxOrdersPerBatch = 20`, `accumulationWindowSeconds = 120`. 25 đơn CREATED xuất hiện trong 30s đầu.
- **Expected**: Batch dispatch trigger sớm (không chờ hết 120s). 20 đơn vào batch 1, 5 đơn còn lại vào batch tiếp hoặc chờ window tiếp.

### T5: VRP timeout → fallback cluster → fallback greedy
- **Input**: 100 đơn, VRP timeout ở cả batch lớn lẫn mỗi nửa cluster.
- **Expected**: Fallback sang `planAutoDispatch` (greedy tuần tự). Log warning. Manifests vẫn được tạo.

### T6: Manual trigger batch
- **Input**: Admin gọi `POST /api/v1/dispatch/batch/trigger` lúc off-peak.
- **Expected**: Batch dispatch chạy ngay, bất kể có đang trong peak window hay không. Trả kết quả.

### T7: Manual trigger khi batch đang chạy → 409
- **Input**: Batch đang DISPATCHING. Admin gọi trigger.
- **Expected**: HTTP 409 `A batch dispatch is already running.`

### T8: Restart giữa accumulation
- **Input**: Batch ACCUMULATING, Redis có state. Dispatcher restart.
- **Expected**: Sau restart, đọc Redis, tiếp tục accumulation. Nếu window đã hết → dispatch ngay.

### T9: Demand pressure auto-trigger
- **Input**: `useDemandPressure = true`, `demandPressureThreshold = 3`. Off-peak nhưng `demandRatio = 5`.
- **Expected**: `isActive() = true`. Batch mode bật dù không trong time window.

### T10: Chuyển tiếp peak → off-peak giữa accumulation
- **Input**: Đang ACCUMULATING, peak window kết thúc.
- **Expected**: Force dispatch batch hiện tại ngay lập tức (không chờ hết accumulation window). Sau đó chuyển về greedy.

### T11: Batch nhỏ hơn minOrdersForBatch
- **Input**: Window đóng, chỉ có 2 đơn. `minOrdersForBatch = 5`.
- **Expected**: Dispatch bằng `planAutoDispatch` bình thường (greedy), không gọi VRP toàn cục. Log: "Batch too small, falling back to greedy dispatch."

### T12: GET /api/v1/dispatch/batch/status trả đúng trạng thái
- **Input**: Batch đang ACCUMULATING, 8 đơn queued.
- **Expected**: Response có `mode: "PEAK_BATCH"`, `currentBatch.status: "ACCUMULATING"`, `currentBatch.accumulatedOrders: 8`.

## Notes / Constraints

- **Feature gate**: `PEAK_HOUR_BATCH_ENABLED=false` (env) hoặc `peakHourBatch.enabled = false` (config). Mặc định tắt. Khi tắt, toàn bộ dispatch chạy greedy tuần tự như cũ.
- **Không thay đổi `planAutoDispatch`**: Feature này BỔ SUNG một orchestration layer bên trên. `planAutoDispatch` giữ nguyên, được dùng làm fallback (greedy) và cho EXPRESS.
- **Không thay đổi `callAiRoutingVrp`**: VRP endpoint đã hỗ trợ multi-vehicle, multi-order. Batch lớn chỉ cần tăng timeout.
- **Timezone**: Windows dùng `Asia/Ho_Chi_Minh` (UTC+7). Đọc giờ bằng `Intl.DateTimeFormat` hoặc `luxon` với timezone explicit, không dùng giờ hệ thống.
- **Redis key**: `dispatch:peak_batch:state` — JSON chứa `{ batchId, status, windowOpensAt, windowClosesAt }`. TTL = `accumulationWindowSeconds + 300` (dư 5 phút cho safety).
- **Lock**: `dispatch:peak_batch:lock` — Redis lock (SET NX EX) khi DISPATCHING. TTL = `vrpBatchTimeoutMs / 1000 + 60`.
- **Backward compat**: Khi feature tắt, `recoverUnassignedOrders` chạy đúng 20s cycle hiện tại. Không có code path nào bị ảnh hưởng.
- **File mới**:
  - `dispatch/peak-hour-batch.service.ts` — state machine, timer, orchestration.
  - `dispatch/dto/peak-hour-batch.config.ts` — Zod schemas cho config.
  - `dispatch/peak-hour-batch.service.spec.ts` — unit tests.

### Corrections (sau review IMPL_PLAN, 2026-10-25)

- Correction (Q1): Không có `DemandService.getLatestPressure()`. Thêm `DemandService.getFleetPressure(): Promise<{ demandRatio: number | null }>` (đơn chờ toàn hệ thống / tài xế online, cache 30s). `demandRatio = null` → KHÔNG kích hoạt batch. `DemandModule` export `DemandService`.
- Correction (Q2): `callAiRoutingVrp` được thêm tham số optional `timeoutMs` (mặc định `aiRoutingVrpTimeoutMs` như cũ). Thay thế ý "Không thay đổi `callAiRoutingVrp`".
- Correction (Q3): Batch không gọi trực tiếp các method private. Tách đoạn persist của `planAutoDispatch` thành `private persistVrpResult(...)` (hành vi không đổi) và thêm `public DispatchService.planGlobalBatch(orders, { timeoutMs })`: xe fleet-wide (IDLE), không add-on insertion, không vòng mở rộng bán kính; lỗi/timeout VRP → throw để `PeakHourBatchService` fallback.
- Correction (Q4): Hook batch nằm trong `recoverUnassignedOrders`, nên cả cron 20s lẫn `triggerFastRecoveryCheck` đều tuân batch mode.
- Correction (Q5): Đơn vượt `maxOrdersPerBatch` được chia thành nhiều sub-batch theo `clusterOrdersByPickup()` và chạy tuần tự TRONG CÙNG lần dispatch. T4 expected đổi thành: "25 đơn → dispatch sớm, chia ≥2 sub-batch trong cùng lần dispatch".
- Correction (Q6): Không dùng `luxon`. Giờ cao điểm tính bằng `Intl.DateTimeFormat` với `timeZone: 'Asia/Ho_Chi_Minh'`, `hourCycle: 'h23'`. Hỗ trợ window qua nửa đêm (start > end).
- Correction (Q7): Không có thư viện metrics; bước 20 chỉ làm log có cấu trúc (1 dòng JSON/batch). Metrics thật để spec khác.
- Correction (Q8): Config chỉ đọc từ env: `PEAK_HOUR_BATCH_ENABLED`, `PEAK_HOUR_BATCH_WINDOWS` (vd `11:00-13:00,17:00-20:00`), `PEAK_HOUR_BATCH_ACCUMULATION_SECONDS`, `PEAK_HOUR_BATCH_MIN_ORDERS`, `PEAK_HOUR_BATCH_MAX_ORDERS`, `PEAK_HOUR_BATCH_USE_DEMAND_PRESSURE`, `PEAK_HOUR_BATCH_DEMAND_THRESHOLD`, `PEAK_HOUR_BATCH_VRP_TIMEOUT_MS`. Parse qua Zod; lỗi → log error, coi như `enabled = false`.
- Correction (Q9): Window chồng lấn bị chặn bằng `superRefine` trong schema → parse fail → feature tắt (theo Q8).
- Correction (Q10): Code triển khai trên branch `feature/pt-peak-hour-batch-dispatch` tạo từ branch spec này sau Gate 1.
- Correction (Bước 1–3, thứ tự trong tick): `PeakHourBatchService.intercept(orders)` không tự dispatch; trả `{ dispatchNow, batchDue }`. `recoverUnassignedOrders` dispatch `dispatchNow` (EXPRESS) bằng `planAutoDispatch` TRƯỚC, rồi mới gọi `dispatchDueBatch()` nếu `batchDue` — tuần tự trong cùng tick để EXPRESS không chờ VRP batch và hai luồng không tranh xe.
- Correction (E9 vs bước 17): Batch ghi nguồn mở (`TIME_WINDOW` | `DEMAND_PRESSURE` | `MANUAL`). Chỉ batch `TIME_WINDOW` bị force-dispatch sớm khi hết khung giờ (17a); batch mở do demand pressure luôn chạy hết accumulation window (E9).
- Correction (E1/T8): Khi restart, `onModuleInit` chỉ dọn state `DISPATCHING` mà lock đã hết hạn. Batch `ACCUMULATING` đã quá hạn được dispatch ở tick kế tiếp (≤20s), không chạy trong `onModuleInit`.
- Correction (Socket `dispatch:batch_dispatching`): `totalVehicles` là `number | null`; gửi `null` vì số xe chỉ biết sau khi `planGlobalBatch` gom xe. Số xe thật có trong `BatchResult.vehiclesConsidered`.
- Correction (E3 + declined offers): Đơn có offer bị từ chối gần đây không vào VRP toàn cục (`planGlobalBatch` trả về `deferredOrders`) mà đi `planAutoDispatch` để giữ loại trừ tài xế/xe đã từ chối.
- Correction (đơn mới qua `OrderCreatedEvent`): `AppService.processOrderCreation` hiện gọi thẳng `planAutoDispatch` khi đơn vừa tạo, bỏ qua batch. Khi batch mode active, đơn STANDARD từ event KHÔNG dispatch ngay mà để ở `CREATED` cho tick `recoverUnassignedOrders` kế tiếp (≤20s) gom vào batch; đơn EXPRESS vẫn dispatch ngay. Không active, hoặc không đọc được trạng thái batch → dispatch ngay như cũ. Logic đặt trong `DispatchService.dispatchNewOrders(orders)`.
- Correction (Bước 0.3): Không dùng scheduler/timer riêng. State machine được tick 20s của `recoverUnassignedOrders` điều khiển (window đóng trễ tối đa ~20s, không mất timer khi restart).
