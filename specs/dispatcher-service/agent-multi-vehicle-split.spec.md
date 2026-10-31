# agent-multi-vehicle-split

## Service
`vector-backend/dispatcher-service` — module `agent/`

## Purpose

Khi một đơn hàng quá lớn (tổng trọng lượng hoặc thể tích vượt sức chứa xe lớn nhất trong fleet), hệ thống hiện tại (`splitLargeOrder`) tách đơn thành nhiều phần rồi dispatch tuần tự (greedy) — mỗi phần tìm xe độc lập, không tối ưu phối hợp, dẫn đến:

1. **Phân bổ không đều**: phần đầu lấy xe gần nhất, phần sau có thể không còn xe phù hợp.
2. **Thời gian giao chênh lệch**: các phần đến địa chỉ giao ở thời điểm khác nhau, khách phải chờ nhiều lần.
3. **Chi phí routing cao hơn**: không tối ưu toàn cục, mỗi xe đi route riêng thay vì phối hợp.

Feature này thêm một **trigger mới cho Agent** (`NO_SINGLE_VEHICLE_CAPACITY`) — khi auto dispatch phát hiện không có xe đơn lẻ nào đủ sức chứa, Agent sẽ:
- Tìm tổ hợp 2–3 xe nhỏ hơn có tổng sức chứa đủ.
- Gọi VRP multi-vehicle để tối ưu phân bổ items + routing đồng thời.
- Đưa ra **ADVISORY proposal** (cần admin approve) với kế hoạch split + assign cụ thể.

## API / Interface

### 1. Event mới: `dispatch.no_capacity_split.v1`

```typescript
// agent/contracts/agent-events.ts
const NoCapacitySplitEventSchema = z.object({
  eventType: z.literal('dispatch.no_capacity_split.v1'),
  timestamp: z.string().datetime(),
  payload: z.object({
    orderId: z.string().uuid(),
    parentOrderId: z.string().uuid(),
    shipmentUnitIds: z.array(z.string().uuid()).min(2),
    totalWeightKg: z.number().positive(),
    totalVolumeCbm: z.number().positive(),
    maxSingleVehicleWeightKg: z.number().positive(),
    maxSingleVehicleVolumeCbm: z.number().positive(),
    attemptedVehicleCount: z.number().int().nonneg(),
    sourceManifestId: z.string().uuid().optional(),
  }),
});
```

**Publisher**: `dispatch.service.ts` — trong `planAutoDispatch()`, sau khi `preprocessOrdersForSplitting()` xác nhận cần split nhưng không tìm được xe đơn lẻ nào đủ capacity.

**Consumer**: `agent-event.consumer.ts` — bind thêm routing key `dispatch.no_capacity_split.v1` trên exchange `vector.events`.

### 2. Multi-Vehicle Proposal Schema

```typescript
// agent/contracts/vrp-proposal.schemas.ts
const MultiVehicleSplitProposalSchema = z.object({
  type: z.literal('MULTI_VEHICLE_SPLIT'),
  parentOrderId: z.string().uuid(),
  splitParts: z.array(z.object({
    partIndex: z.number().int().min(0),
    vehicleId: z.string().uuid(),
    driverId: z.string().uuid(),
    shipmentUnitIds: z.array(z.string().uuid()).min(1),
    weightKg: z.number().nonneg(),
    volumeCbm: z.number().nonneg(),
    stops: z.array(stopSchema).min(2).max(20),
    estimatedArrival: z.string().datetime(),
  })).min(2).max(3),
  reason: z.literal('NO_SINGLE_VEHICLE_CAPACITY'),
  totalWeightKg: z.number().positive(),
  totalVolumeCbm: z.number().positive(),
  verifiedConstraints: z.array(z.string()),
  vrpSolverStatus: z.enum(['OPTIMAL', 'FEASIBLE']),
  coordinationWindow: z.object({
    earliestArrival: z.string().datetime(),
    latestArrival: z.string().datetime(),
    spreadMinutes: z.number().nonneg(),
  }),
});
```

### 3. Agent API mở rộng

Các endpoint hiện có vẫn giữ nguyên. Thêm:

- `GET /api/v1/agent/cases/:caseId` — response thêm field `splitProposal?: MultiVehicleSplitProposal` khi case type là `MULTI_VEHICLE_SPLIT`.
- `POST /api/v1/dispatch/agent-proposals/:proposalId/approval` — xử lý thêm approval cho multi-vehicle proposal: approve tạo nhiều manifest cùng lúc (1 per vehicle).

### 4. Admin Dispatch Board (frontend notification)

Khi Agent tạo proposal xong, emit Socket.IO event:

```typescript
{
  event: 'agent:multi_vehicle_split_proposal',
  payload: {
    caseId: string,
    proposalId: string,
    parentOrderId: string,
    partCount: number,
    vehicles: Array<{ vehicleId: string, plate: string, capacityKg: number }>,
    expiresAt: string, // ISO datetime, TTL 120s
  }
}
```

Admin thấy notification → mở proposal detail → approve/reject.

## Logic

### Bước 0: Trigger từ auto dispatch

1. `planAutoDispatch()` gom orders, gọi `preprocessOrdersForSplitting()`.
2. `preprocessOrdersForSplitting()` phát hiện order có `totalWeight > maxVehicleCapacity` hoặc `totalVolume > maxVehicleVolume` của xe lớn nhất trong fleet.
3. Hiện tại: `splitLargeOrder()` tách → dispatch tuần tự (giữ nguyên flow này cho backward compat).
4. **Mới**: Nếu sau khi split, greedy dispatch thất bại (không đủ xe cho tất cả parts) HOẶC config `agentMultiVehicleSplitEnabled: true` → emit event `dispatch.no_capacity_split.v1` thay vì chỉ gọi `notifyManualInterventionRequired()`.

### Bước 1: Agent admission

5. `AgentEventConsumer` nhận event, parse bằng `NoCapacitySplitEventSchema`.
6. `AgentAdvisoryOrchestrator.admit()` mở rộng: ngoài `RedispatchExhaustedEvent`, nhận thêm `NoCapacitySplitEvent`.
7. Tạo `AgentRun` với type `MULTI_VEHICLE_SPLIT`, status `QUEUED`.

### Bước 2: Investigation (trusted reads)

8. Đọc order + shipment units từ DB (qua trusted adapter, giống flow hiện tại).
9. Đọc danh sách tất cả xe AVAILABLE trong fleet (fleet-wide, không giới hạn radius).
10. Tính toán: tổ hợp 2–3 xe nào có tổng capacity ≥ order requirements?
    - Sort xe theo remaining capacity descending.
    - Greedy combination: thử 2 xe lớn nhất trước, nếu không đủ thử 3 xe.
    - Tối đa thử 10 tổ hợp (C(n,2) + C(n,3), cắt ở 10).
11. Nếu không tìm được tổ hợp nào đủ → quyết định `SKIPPED`, reason `NO_FEASIBLE_COMBINATION`. Emit `notifyManualInterventionRequired()`.

### Bước 3: VRP multi-vehicle optimization

12. Với mỗi tổ hợp khả thi (tối đa 3 tổ hợp):
    a. Chuẩn bị VRP input: vehicles array (2–3 xe), all shipment units, pickup + delivery locations.
    b. Gọi AI Routing `/api/v1/routing/optimize-vrp` — endpoint đã hỗ trợ multi-vehicle VRP (gửi nhiều vehicle trong request).
    c. VRP solver quyết định: item nào lên xe nào, route từng xe.
    d. Gọi `/api/v1/routing/check-packing` cho mỗi xe — verify 3D bin packing.
13. Chọn solution tốt nhất theo tiêu chí:
    - Tổng distance ngắn nhất.
    - Spread thời gian đến (arrival spread) nhỏ nhất — các xe đến gần nhau.
    - Tất cả xe pass packing check.

### Bước 4: Verification (double-read)

14. Snapshot verification (giống `verifyPlan()` hiện tại):
    - Re-read order status (chưa bị cancel, chưa picked up).
    - Re-read vehicle status (vẫn AVAILABLE, capacity chưa thay đổi).
    - Hash comparison giữa 2 lần đọc.
15. Verify constraints cho MỖI xe trong tổ hợp:
    - `CAPACITY_FIT`: weight + volume fit.
    - `PACKING_FIT`: 3D packing pass.
    - `ROUTING_VERIFIED`: ORTOOLS solver + OSRM matrices.
    - `LOCATION_FRESH`: GPS location không quá cũ.
    - `UNIT_COVERAGE`: mọi shipment unit được assign cho đúng 1 xe.
    - **Mới** — `SPLIT_COMPLETE`: tổng shipment units across all vehicles = original order units (không mất, không trùng).

### Bước 5: Proposal creation

16. Tạo `MultiVehicleSplitProposal` với TTL 120s (giống proposal hiện tại).
17. Persist proposal vào DB (bảng `agent_cases` + `agent_proposals`).
18. Emit Socket.IO event `agent:multi_vehicle_split_proposal` cho admin.
19. Nếu LLM reasoning enabled: gọi `reasoning.rank()` để xếp hạng giữa các tổ hợp, kèm explanation bằng tiếng Việt.

### Bước 6: Admin approval

20. Admin review proposal trên Dispatch Board.
21. `POST /dispatch/agent-proposals/:proposalId/approval` với `{ decision: 'APPROVE' | 'REJECT' }`.
22. Nếu APPROVE:
    a. Tạo N manifest (1 per vehicle) cùng lúc, trong 1 transaction.
    b. Mỗi manifest chứa stops (pickup → delivery) cho shipment units được assign.
    c. Link tất cả manifests về cùng `parentOrderId`.
    d. Emit `manifest.created` events cho từng manifest → driver nhận offer.
23. Nếu REJECT hoặc TTL hết:
    a. Mark proposal `EXPIRED` / `REJECTED`.
    b. Fallback: `notifyManualInterventionRequired()` — admin tự drag-and-drop.

## Dependencies

| Dependency | Vai trò | Giao tiếp |
|---|---|---|
| `dispatch.service.ts` | Emit event `no_capacity_split.v1`, tạo manifests khi approved | Internal call + RabbitMQ |
| `agent-event.consumer.ts` | Consume event mới | RabbitMQ |
| `agent-advisory.orchestrator.ts` | Orchestrate investigation → VRP → proposal | Internal |
| `agent-vrp.simulation.ts` | Mở rộng hỗ trợ multi-vehicle VRP call | Internal |
| AI Routing Service (`/optimize-vrp`) | Multi-vehicle VRP optimization | HTTP |
| AI Routing Service (`/check-packing`) | 3D bin packing verification per vehicle | HTTP |
| `agent-approval.service.ts` | Xử lý approve/reject, tạo nhiều manifests | Internal |
| `offline-decision.ts` | Thêm checks cho `MULTI_VEHICLE_SPLIT` case | Internal |
| Fleet Service | Query xe AVAILABLE fleet-wide | HTTP (qua gateway) |
| Order Service | Read order + shipment units, update split status | HTTP (qua gateway) |
| Socket.IO | Notify admin về proposal | WebSocket |
| PostgreSQL | Persist proposals, manifests | SQL |

## Edge Cases

### E1: Race condition — xe được assign giữa lúc VRP chạy
- **Hành vi**: Double-read verification (bước 14) phát hiện vehicle status thay đổi → reject combination → thử combination tiếp theo. Nếu hết combination → SKIPPED.

### E2: Order bị cancel trong lúc Agent xử lý
- **Hành vi**: Double-read verification check order status. Nếu `CANCELLED` → abort, mark case `SKIPPED`, reason `ORDER_CANCELLED_DURING_INVESTIGATION`.

### E3: TTL hết trước khi admin approve
- **Hành vi**: Proposal expires sau 120s. Agent KHÔNG tự retry. Emit `notifyManualInterventionRequired()` để admin xử lý bằng drag-and-drop.

### E4: Một driver reject offer sau khi admin approve
- **Hành vi**: Manifest của driver đó chuyển RETRY → cron `recoverUnassignedOrders` xử lý phần đó như order bình thường. Các manifest khác vẫn tiếp tục. Admin nhận notification về phần bị reject.

### E5: Items không thể chia đều (1 item quá lớn cho xe nhỏ)
- **Hành vi**: Ở bước 10, khi tính toán tổ hợp, check rằng xe lớn nhất trong tổ hợp chứa được item lớn nhất. Nếu không → skip tổ hợp đó. Nếu hết tổ hợp → SKIPPED, reason `LARGEST_ITEM_EXCEEDS_ALL_VEHICLES`.

### E6: VRP solver timeout
- **Hành vi**: AI Routing trả timeout → thử combination tiếp theo. Nếu hết → SKIPPED. Timeout mặc định 30s per VRP call.

### E7: Concurrent split requests cho cùng 1 order
- **Hành vi**: `AgentAdvisoryOrchestrator.admit()` check dedup bằng `parentOrderId`. Nếu đã có case QUEUED/RUNNING cho order → reject admission, ACK message.

### E8: Escrow/payment chưa clear
- **Hành vi**: Offline decision check `PAYMENT_CLEAR` (giống flow hiện tại). Nếu payment chưa settle → SKIPPED, reason `PAYMENT_NOT_CLEARED`.

### E9: Tất cả xe khả dụng nhưng spread quá xa (xe ở 2 thành phố khác nhau)
- **Hành vi**: Coordination window tính `spreadMinutes`. Nếu `latestArrival - earliestArrival > maxSpreadMinutes` (config, default 60 phút) → penalize trong scoring, không hard-reject. Admin thấy spread trong proposal và tự quyết định.

## Tests

### T1: Happy path — 2 xe split thành công
- **Input**: Order 500kg, xe A capacity 300kg, xe B capacity 250kg. Cả 2 AVAILABLE.
- **Expected**: Agent tạo proposal với 2 parts. Items phân bổ sao cho mỗi xe không quá capacity. VRP trả FEASIBLE. Proposal status `ADVISORY`.

### T2: Happy path — admin approve tạo 2 manifests
- **Input**: Proposal T1 + admin gửi `{ decision: 'APPROVE' }`.
- **Expected**: 2 manifests tạo trong 1 transaction. Mỗi manifest link về `parentOrderId`. Events `manifest.created` emit cho cả 2.

### T3: Không tìm được tổ hợp đủ capacity
- **Input**: Order 1000kg, fleet chỉ có 3 xe mỗi xe 200kg.
- **Expected**: Case status `SKIPPED`, reason `NO_FEASIBLE_COMBINATION`. `notifyManualInterventionRequired()` được gọi.

### T4: Vehicle status thay đổi giữa 2 lần read
- **Input**: Xe A chuyển từ AVAILABLE → BUSY giữa bước 12 và bước 14.
- **Expected**: Hash mismatch → reject combination. Thử combination khác hoặc SKIPPED.

### T5: TTL expired
- **Input**: Proposal tạo xong, admin không approve trong 120s.
- **Expected**: Proposal status `EXPIRED`. `notifyManualInterventionRequired()` emit.

### T6: Dedup — event trùng cho cùng order
- **Input**: 2 events `no_capacity_split.v1` cho cùng `parentOrderId` trong 5s.
- **Expected**: Event thứ 2 bị reject ở `admit()`. Chỉ 1 case được tạo.

### T7: Item lớn nhất vượt capacity xe lớn nhất trong tổ hợp
- **Input**: Item A 400kg, xe lớn nhất 300kg.
- **Expected**: Skip tất cả tổ hợp. Case `SKIPPED`, reason `LARGEST_ITEM_EXCEEDS_ALL_VEHICLES`.

### T8: Reject → fallback manual
- **Input**: Admin gửi `{ decision: 'REJECT' }`.
- **Expected**: Proposal status `REJECTED`. `notifyManualInterventionRequired()` emit. Không retry.

### T9: 1 driver reject offer sau approve
- **Input**: 2 manifests tạo. Driver xe B reject.
- **Expected**: Manifest B → RETRY flow bình thường. Manifest A tiếp tục. Admin nhận notification.

### T10: Multi-vehicle VRP coordination — arrival spread
- **Input**: 2 xe, pickup cùng chỗ, delivery cùng chỗ nhưng xe A gần hơn xe B 30km.
- **Expected**: `coordinationWindow.spreadMinutes` > 0. Proposal vẫn tạo nhưng spread hiển thị cho admin.

## Notes / Constraints

- **Agent vẫn disabled by default**: feature gate bằng `agentMultiVehicleSplitEnabled` trong `agent-config.ts` (default `false`). Khi agent chưa bật, flow hiện tại (greedy split → cron retry → manual) vẫn hoạt động.
- **Giới hạn 3 xe per split**: Hơn 3 xe phối hợp giao 1 order là quá phức tạp về logistics và không thực tế. Nếu cần >3 xe → SKIPPED, chuyển manual.
- **Không thay đổi flow auto dispatch hiện tại**: Feature này BỔ SUNG agent path, không sửa greedy split. `splitLargeOrder()` vẫn là fallback.
- **VRP multi-vehicle đã có sẵn**: Endpoint `/optimize-vrp` của AI Routing đã hỗ trợ nhiều vehicle trong 1 request. Không cần sửa AI Routing service.
- **Schema migration**: Thêm cột `case_type` (enum: `REDISPATCH_EXHAUSTED`, `MULTI_VEHICLE_SPLIT`) vào bảng `agent_cases`. Thêm bảng `agent_split_proposals` hoặc mở rộng `agent_proposals` với JSON column `splitParts`.
- **Backward compat**: `VrpProposalSchema` (single-vehicle) giữ nguyên. `MultiVehicleSplitProposalSchema` là schema mới, riêng biệt.

### Corrections (khớp implementation trên PR nhnn3106/vector-backend#98)

- Correction: Event là `dispatch.no_single_vehicle_capacity.v1` (không phải `dispatch.no_capacity_split.v1`), dạng phẳng theo envelope của `RedispatchExhaustedEvent` (`eventId`, `eventVersion: 1`, `aggregateType: 'Order'`, `orderId`, `shipmentUnitIds` ≥ 2, `totalWeightKg`, `totalVolumeCbm`, `maxFleetWeightKg`, `maxFleetVolumeCbm`, `occurredAt`, `correlationId`, `causationId`). Không có `parentOrderId`/`attemptedVehicleCount`/`sourceManifestId`. Chỉ phát khi `finalCode === 'NO_CAPACITY'` và tổng tải nhóm sub-order vượt xe lớn nhất của batch.
- Correction: Event dùng chung queue `dispatcher.agent.redispatch_exhausted.v1` (bind thêm routing key), không tạo queue mới.
- Correction: Proposal không có `type`, `totalWeightKg`, `totalVolumeCbm`; mỗi part có `distanceKm`, `estimatedMinutes` thay cho `estimatedArrival`. Proposal có thêm `proposalId`, `status: 'ADVISORY'`, `executionAuthority: false`, `snapshotAt`, `expiresAt` (= snapshotAt + 120s), `evidenceRefs`, `metricSource`. `reason` là `ELIGIBLE_MULTI_VEHICLE_SPLIT_AFTER_NO_SINGLE_CAPACITY`. `verifiedConstraints` là enum cố định 11 mã (`VERIFIED_MULTI_VEHICLE_CONSTRAINTS`), `MULTI_VEHICLE_COVERAGE` thay cho `SPLIT_COMPLETE`.
- Correction: Không có bảng `agent_proposals`/`agent_split_proposals`; proposal nằm trong decision ADVISORY (`multiVehicleSplitSimulation`). Migration agent `1791763200004` dùng cột có sẵn `case_kind` (không thêm `case_type`), thêm `source_order_id` + unique partial index `uq_agent_cases_split_order`.
- Correction: Approve dùng endpoint riêng `POST /api/v1/dispatch/agent-multi-vehicle-proposals/:proposalId/approval` (header `idempotency-key`, body `{ decisionId, action: 'APPROVE' | 'REJECT', reason? }`), không gộp vào endpoint đơn xe. Receipt idempotent cho cả APPROVE và REJECT; N manifest lưu ở bảng `agent_approval_receipt_parts` (migration dispatcher `1760000000007`). Trước khi ghi: chạy lại VRP đa xe và so khớp phân công xe + thứ tự stop (không so distance/ETA), prepare 2 lần so `businessFingerprint`.
- Correction: Bước 3.13 hiện chưa chấm điểm theo distance/spread: thử tối đa 3 tổ hợp, giữ mọi tổ hợp khả thi (tối đa 3 proposal), theo thứ tự tổ hợp. Bước 5.19 (LLM rank) chưa nối cho case multi-vehicle.
- Correction: Producer chỉ phát event khi payload qua được `NoSingleVehicleCapacityEventSchema`. Nếu thiếu thông tin tải (ví dụ thể tích bằng 0) thì không ghi outbox. Mỗi đơn cha phát tối đa một event trong 5 phút (cooldown giữ trong bộ nhớ, chỉ bắt đầu tính sau khi ghi outbox thành công). `shipmentUnitIds` được sort tăng dần. Outbox publisher cho phép routing key `dispatch.no_single_vehicle_capacity.v1`.
- Correction: Admission attest event với outbox producer theo `eventId` + `orderId` (`AgentProducerEventReader.attestEvent`, so `isDeepStrictEqual`, lỗi `AGENT_PRODUCER_EVENT_MISMATCH`), trước khi gọi `admitMultiVehicleSplit`. `shipmentUnitIds` đã sort được lưu ở `agent_cases.source_shipment_unit_ids uuid[]`. CHECK bắt buộc 2–100 phần tử cho `MULTI_VEHICLE_SPLIT` và `NULL` cho các kind khác. `claimNext` đọc units từ case, không đọc outbox (Agent storage và producer là hai DB khác nhau).
- Correction: E7/T6: một đơn chỉ có một episode (`multi-vehicle-split:<orderId>`, unique). Event lặp lại cho cùng đơn trả `replayed: true` và được ACK, không tạo run mới.
- Correction: Migration `1791763200004` (chạy sau `CascadingRejectionCase1791763200003`) được đăng ký trong danh sách migration của Agent storage. Migration này còn viết lại `ck_agent_audit_log_case_details` để audit `CASE_REGISTERED` chấp nhận `MULTI_VEHICLE_SPLIT` (mapper đổi theo). `down` bị chặn khi còn case hoặc audit của split.
- Correction: Sau khi merge `agent-cascading-rejection`: CHECK `ck_agent_cases_kind`, `ck_agent_cases_source_identity` và `ck_agent_audit_log_case_details` do `1791763200004` định nghĩa gồm đủ 4 kind (`REDISPATCH_EXHAUSTED`, `SYNTHETIC`, `CASCADING_REJECTION`, `MULTI_VEHICLE_SPLIT`). `source_shipment_unit_ids` phải `NULL` với mọi kind khác split, và `source_warning_id` phải `NULL` với split. `down` khôi phục đúng định nghĩa của `1791763200003`.
- Correction: Bước 14 (simulation): reservation kiểm ở cấp unit cho đơn (manifest OFFERED/ASSIGNED/IN_PROGRESS có stop chứa unit, hoặc addon PENDING của đơn) trước khi chọn tổ hợp (`RESERVATION_BLOCKED`). Xe có việc đang chạy bị loại khỏi ứng viên. Cả hai được kiểm lại ở lần đọc thứ hai. VRP trả về 1 xe bị loại với `SINGLE_VEHICLE_PLAN`.
- Correction: `splitParts[].stops` tối đa 100 (= 2 × tối đa 50 unit mỗi part).
- Correction: Chưa implement, chuyển sang spec `agent-split-proposal-lifecycle`: đọc case split qua `GET /api/v1/agent/cases*`, Socket.IO `agent:multi_vehicle_split_proposal` (bước 18), TTL hết → `EXPIRED` + fallback manual (bước 23, E3, T5), notify manual sau REJECT (T8).
