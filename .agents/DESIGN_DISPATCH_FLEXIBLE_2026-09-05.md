# Thiết kế: Điều phối linh hoạt bằng kéo-thả (đơn / shipment unit)

> Lập 05/09/2026. Nguồn đối soát: `dispatcher-service/src/dispatch/dispatch.service.ts`
> (2426 dòng), `dispatch.controller.ts`, `dispatch.gateway.ts`, các entity `manifest*`;
> phía FE `vector-admin-web/src/app/(admin)/admin/dispatch/page.tsx` +
> `store/api/dispatchApi.ts` + `types/dispatch.ts`.
>
> **Trạng thái (cập nhật 05/09): ĐÃ TRIỂN KHAI XONG — code đã merge vào `develop`.**
> Cả 8 hạng mục §7 đã ✅ Xong (backend `a818155`, admin-web `2aadb6a`). Working tree sạch,
> đồng bộ `origin/develop`. Đã **smoke-test runtime một phần** (docker up 14/14 healthy;
> `GET /manifests/open`→200; guard 401/403; validation 400) — xem §7. Nợ liên quan §6.2 (cron
> Fleet-status) và §6.4 (COD `businessUserId`) nay **đã xử lý** — xem chi tiết tại chỗ.
> Tài liệu này giữ lại nội dung thiết kế gốc làm nguồn đối soát; các dòng "chưa viết code"
> bên dưới là ngữ cảnh lúc lập thiết kế.

## 0. Phạm vi đã chốt (hỏi-đáp 05/09)

| Quyết định | Chốt |
| :--- | :--- |
| Mức kéo-thả | (1) Kéo **nguyên đơn HOẶC từng shipment unit** thả lên **một xe**; (2) Kéo đơn/kiện **thả vào một manifest đang chạy** (chèn add-on). **KHÔNG** làm đổi thứ tự điểm dừng, **KHÔNG** chuyển đơn giữa 2 manifest trong đợt này. |
| Cơ chế nhận việc | Giữ **offer/accept 60s** cho cả hai path (tài xế vẫn có quyền từ chối). Không thêm force-assign. |
| Ràng buộc năng lực | **Chặn cứng**: quá tải / quá thể tích / quá khổ thùng → BE trả 400, FE không cho thả. |
| Ưu tiên phiên này | Viết thiết kế trước (tài liệu này). |

## 1. Hiện trạng & vì sao "chưa linh hoạt"

### 1.1 Backend
- `POST /api/v1/dispatch/manual-assign` (`manualAssignOrder`, service dòng 2108) chỉ nhận
  **`{orderId, vehicleId, driverId?}`** và luôn gán **nguyên đơn**: tạo đúng 2 stop
  (PICKUP+DELIVERY) với `shipmentUnitIds: null`, `weight/volume/declaredValue` cộng gộp
  **toàn bộ** items của đơn. → Không thể gán một phần kiện; không thể chèn vào chuyến
  đang chạy (luôn tạo manifest mới, và bị chặn 409 nếu xe/tài xế đang bận).
- Cơ chế **chèn đơn vào manifest đang chạy đã có sẵn** ở BE dưới dạng `ManifestAddonOffer`
  (proposal 60s, tài xế accept mới đổi tuyến) — nhưng **chỉ auto-VRP sinh ra**
  (`planAutoDispatch` dòng 780–834). Dispatcher không có đường chủ động tạo add-on offer
  thủ công.
- `manualAssignOrder` **không** đi qua VRP nên `stops` chỉ là PICKUP→DELIVERY thẳng, không
  merge vào lộ trình hiện có của xe (khác với add-on của auto-VRP).

### 1.2 Frontend (`dispatch/page.tsx`)
- Kéo-thả bằng HTML5 thô (`draggable` + `onDragOver/onDrop`), **không có thư viện dnd** →
  không kéo được phần tử lồng nhau (kiện trong đơn), không có drag preview/keyboard a11y.
- Chỉ kéo **nguyên đơn** (`Order`) từ 3 nguồn (CREATED / DELAYED / CANCELED) và chỉ có
  **một loại drop zone**: card xe (tab "Đội Xe") hoặc marker xe trên map. Manifest card và
  điểm dừng **không phải** drop zone.
- `types/dispatch.ts` **lạc hậu so với BE**: `ManifestStatus` còn `DRAFT`, thiếu
  `OFFERED/REJECTED`; `ManifestStopStatus` thiếu `ARRIVED/SUCCESS/CANCELED`; `ManifestStop`
  thiếu `shipmentUnitIds/weightKg/volumeCbm/declaredValue/paymentMethod/businessUserId`.
  → UI không hiển thị được kiện trên từng stop, trạng thái hiển thị sai chữ.
- Kiểm "vừa xe" (`checkVehicleFit`) tính theo **cả đơn**, chưa tính theo kiện lẻ và **chưa
  trừ tải trọng phần xe đang chở** (manifest đang chạy).

### 1.3 Điểm hở đã biết (brief 05/09) sẽ vá kèm — xem §6
Merchant projection không idempotent; nghi ngờ reservation không nhả sau
`RETRY_EXHAUSTED`; dispatcher 0 file test; `GET /manifests/open` chưa có; COD
`businessUserId` null.

## 2. Nguyên tắc thiết kế
1. **Tái dùng, không phát minh lại.** Path "thả vào manifest đang chạy" dùng lại nguyên
   `ManifestAddonOffer` + luồng accept/reject/expire/redispatch đã kiểm thử, chỉ thêm một
   "cửa vào" thủ công. Path "thả lên xe" mở rộng `manualAssignOrder` sẵn có.
2. **Server là nguồn kiểm tra cuối.** FE kiểm "vừa xe" chỉ để phản hồi nhanh; BE luôn kiểm
   lại và là nơi chặn cứng (giữ đúng ghi chú ở `page.tsx:158`).
3. **Giữ bất biến hiện có:** manifest OFFERED/ASSIGNED/IN_PROGRESS = giữ chỗ độc quyền
   (partial unique index `uq_active_manifest_driver/vehicle`); escrow COD kiểm ở accept;
   version manifest chống add-on cũ đè tuyến mới.
4. **Đơn vị định tuyến = shipment unit.** BE đã coi mỗi kiện là một OrderInputDto có
   `shipmentUnitId` + `parentOrderId` (xem `gatherCandidateOrders` dòng 1048). Manual assign
   theo kiện chỉ cần đi đúng khuôn đó thay vì gộp cả đơn.

## 3. Thiết kế Backend

### 3.1 Mở rộng hợp đồng `manual-assign`
`dto/dispatch.dto.ts` — `ManualAssignRequest`:
```ts
export class ManualAssignRequest {
  orderId: string;
  vehicleId?: string;          // Path A: thả lên xe (tạo chuyến mới)
  targetManifestId?: string;   // Path B: thả vào chuyến đang chạy (add-on thủ công)
  driverId?: string;           // override tài xế của xe (chỉ Path A)
  /** Tập kiện được chọn; bỏ trống = cả đơn (giữ tương thích ngược). */
  shipmentUnitIds?: string[];
}
```
Ràng buộc: đúng **một** trong `vehicleId` / `targetManifestId` (400 nếu cả hai/không có).

### 3.2 Path A — thả (đơn hoặc kiện) lên một xe → chuyến mới
Refactor `manualAssignOrder(orderId, vehicleId, driverId?, shipmentUnitIds?)`:
1. Lấy order từ order-service (đã có). Nếu `shipmentUnitIds` có: **lọc `order.shipmentUnits`
   theo tập được chọn**, chỉ nhận kiện `status='CREATED'` (kiện đã lên đường thì 409). Tính
   `weight/volume/declaredValue` từ **items của đúng các kiện đó** (map qua `orderItemId`),
   không cộng cả đơn.
2. Kiểm năng lực xe (giữ nguyên logic hiện có nhưng theo tập kiện): tải trọng, thể tích
   thùng, và 3D-box từng kiện (`itemFitsBox`). Quá → `BadRequestException` (400) — **chặn cứng**.
3. Tạo manifest `OFFERED` + 2 stop (PICKUP/DELIVERY) với **`shipmentUnitIds` = tập kiện**
   (thay vì null). Nhờ đó `task.status.changed` và POD cập nhật đúng từng kiện (khớp mapping
   ở order-service). `orderId` của stop = **parent order id** (đúng khuôn `buildStopSnapshots`).
4. Phần còn lại của luồng offer/accept/escrow **giữ nguyên**.

> Lưu ý COD (§6.4): stop lấy `businessUserId = order.customerId`. Với đơn COD hiện
> `customerId` có thể null (bug tất toán COD). Path A **không sửa gốc COD** nhưng phải map
> `businessUserId` nhất quán để không làm tệ thêm; ghi rõ phụ thuộc trong §6.4.

### 3.3 Path B — thả (đơn hoặc kiện) vào manifest đang chạy → add-on offer thủ công
Thêm `manualAppendToManifest(targetManifestId, orderId, shipmentUnitIds?)`:
1. Nạp manifest đích, phải ở `ASSIGNED`/`IN_PROGRESS` và có `driverId`+`vehicleId`; nếu đang
   có add-on `PENDING` → 409 (đúng ràng buộc unique `UQ_manifest_addon_offer_pending_manifest`).
2. Dựng `OrderInputDto` cho (các) kiện được chọn (khuôn như §3.2 bước 1).
3. **Tính tuyến mới qua đúng đường auto đang dùng**: gọi `callAiRoutingVrp` với **1 xe =
   xe của manifest đích** (kèm `pendingStops` = các stop chưa xong, `currentWeight/Volume` =
   tải đang chở — xây bằng logic sẵn có trong `gatherAvailableVehicles` dòng 1235–1260) và
   `orders` = kiện mới. Lấy plan trả về để `buildStopSnapshots` + `buildAddonOfferMetrics`.
4. **Chặn cứng năng lực**: nếu VRP không xếp được kiện vào xe (vượt tải/thể tích/khổ) →
   trả 400 với thông điệp rõ, **không** tạo offer rỗng.
5. Tạo `ManifestAddonOffer` `PENDING` (60s) y như nhánh auto (dòng 809–832), `emitManifestAddonOffered`.
6. Luồng tài xế accept/reject/expire/redispatch, cập nhật version, escrow **dùng lại 100%**
   code hiện có (`acceptAddonOffer`/`rejectAddonOffer`/`expireAddonOffer`).

→ Điểm mấu chốt: Path B **không thêm luồng trạng thái mới**, chỉ thêm một hàm khởi tạo add-on
offer từ hành động thủ công của dispatcher thay vì từ vòng VRP.

### 3.4 Controller
`dispatch.controller.ts` `manualAssign`: rẽ nhánh theo `vehicleId` vs `targetManifestId`; trả
`{success, data: manifest | addonOffer}`. Mã lỗi: 400 (không vừa / thiếu tham số), 404 (order/
vehicle/manifest), 409 (bận / đã có add-on pending / kiện không còn CREATED).

> **Bảo mật cần vá kèm (nhỏ):** `manual-assign` hiện **không** có guard vai trò — chỉ dựa
> vào JWT ở gateway. Nên chặn chỉ `DISPATCHER`/`SUPER_ADMIN` gọi được (đọc `X-Roles` do
> gateway truyền xuống). Ghi nhận, quyết định ở §8.

### 3.5 Endpoint phụ trợ (không bắt buộc cho kéo-thả, nhưng cần cho "linh hoạt")
- `GET /api/v1/manifests/open` — danh sách manifest `OFFERED` chưa ai nhận (màn "Nhận đơn"
  P1). Rẻ, dùng lại `manifestRepo.find`. **Đề xuất làm cùng đợt** vì bổ trợ trực tiếp.

### 3.6 Gateway / RabbitMQ / tài liệu
- **Gateway: KHÔNG đổi.** `proxy.middleware.ts:214` đã route `/dispatch`, `/manifests`,
  `/addon-offers` sang dispatcher.
- **RabbitMQ: không thêm event mới.** Path A dùng `manifest.offered`(socket)→accept→
  `driver.assigned`/`manifest.created`; Path B dùng `manifest.addon.*`(socket) + khi accept
  thì `driver.assigned`/`task.status.changed` sẵn có. → **Không cần** sửa Event Registry
  (mục 5 `rabbitmq-event-management/SKILL.md`) trừ khi ta thêm event; ghi rõ "no-op" để khỏi
  quét lại.
- **Tài liệu phải cập nhật** (theo AGENTS.md): `PROJECT_PROGRESS_AND_FLOWS.md` mục 2 +
  mục 8 (P1/việc ngoài kế hoạch); nếu đổi entity (không dự kiến đổi) thì cập nhật skill
  tương ứng. DTO đổi → không có skill dispatcher riêng (chưa tồn tại); cân nhắc tạo
  `.agents/skills/dispatcher-service-*` (xem §8).

## 4. Thiết kế Frontend

### 4.1 Đồng bộ type (chặn trước, độc lập)
Sửa `types/dispatch.ts` khớp BE: `ManifestStatus = 'OFFERED'|'ASSIGNED'|'IN_PROGRESS'|
'COMPLETED'|'REJECTED'|'CANCELED'`; `ManifestStopStatus` thêm `ARRIVED|SUCCESS|CANCELED`
(bỏ/giữ `COMPLETED` cho client cũ); `ManifestStop` thêm `shipmentUnitIds, weightKg,
volumeCbm, shippingFee, paymentMethod, declaredValue, businessUserId`; mở rộng
`ManualAssignRequest` khớp §3.1.

### 4.2 Thư viện kéo-thả
Chuyển sang **@dnd-kit/core** (nhẹ, a11y, hỗ trợ nested draggable + nhiều droppable). Kiểm
phiên bản tương thích React của admin-web trước khi thêm (đọc `node_modules/next/dist/docs/`
theo AGENTS.md của admin-web trước khi viết code FE).

### 4.3 Draggable & droppable
- **Draggable:** thẻ đơn (như hiện tại) + **thẻ kiện con** hiển thị dưới mỗi đơn khi bung
  (accordion). Payload kéo: `{ orderId, shipmentUnitId? }`.
- **Droppable:**
  1. Card/marker **xe** → Path A (giữ như hiện tại, mở rộng payload theo kiện).
  2. Card **manifest** (tab "Chuyến Hàng") **đang ASSIGNED/IN_PROGRESS** → Path B.
- `checkVehicleFit` nâng cấp: nhận `shipmentUnitId?` (tính theo kiện) và, cho Path B, **trừ
  tải trọng phần xe đang chở** (lấy từ `manifest.stops`). Overlay đỏ = chặn (khớp "chặn cứng").
- Sau thả: gọi `manualAssignOrder({ orderId, vehicleId | targetManifestId, shipmentUnitIds })`
  → toast → refetch (giữ khuôn `handleDropOnVehicle` hiện có).

### 4.4 Phản hồi realtime
Trang đã có `useRealTimeServices`/socket. Lắng thêm `manifest.addon.*` để cập nhật khi tài xế
xử lý add-on do dispatcher tạo (hiện chỉ auto-VRP tạo nên chưa cần). Tối thiểu: refetch sau
khi tạo add-on + hiển thị badge "Đang chờ tài xế nhận add-on".

## 5. Luồng đầu-cuối (tóm tắt)

**Path A (kéo kiện lên xe):** FE kéo kiện → drop lên xe → `checkVehicleFit(kiện, xe)` OK →
`POST /dispatch/manual-assign {orderId, vehicleId, shipmentUnitIds:[u1]}` → BE kiểm lại, tạo
manifest OFFERED (stop mang `shipmentUnitIds:[u1]`) → `manifest.offered` tới tài xế → tài xế
accept (escrow, Fleet BUSY) → `driver.assigned`+`manifest.created` → order-service chuyển kiện
`ASSIGNED`.

**Path B (kéo kiện vào chuyến đang chạy):** FE kéo kiện → drop lên manifest ASSIGNED →
`checkVehicleFit` trừ tải đang chở OK → `POST /dispatch/manual-assign {orderId,
targetManifestId, shipmentUnitIds:[u1]}` → BE gọi VRP với xe đó + kiện → tạo `ManifestAddonOffer`
PENDING 60s → `manifest.addon.offered` tới tài xế → accept → tuyến đổi + `driver.assigned`/
`task.status.changed`; reject/timeout → chỉ kiện mới được redispatch (route cũ nguyên vẹn).

## 6. Bug/điểm hở vá kèm (ngoài kéo-thả)

### 6.1 Merchant projection idempotent
Sửa consumer tạo Merchant: chuyển sang **upsert** (`INSERT ... ON CONFLICT DO NOTHING`
hoặc kiểm tồn tại trước) để `duplicate key` khi nhận trùng verification event (Neon giữ dữ
liệu qua `down -v`) không còn ném lỗi. *Cần xác định file consumer merchant trong dispatcher
khi vào việc (chưa nằm trong `dispatch.service.ts`).* 

### 6.2 Reservation sau `RETRY_EXHAUSTED` — ✅ KIỂM CHỨNG, KHÔNG RÒ Ở MỨC LOGIC
Test `redispatchClosedManifestOffer` (spec "re-dispatch exhaustion releases the reservation")
xác nhận: khi cạn retry, manifest đã ở `REJECTED` (do `closeOfferedManifest`) → partial-unique
-index **đã nhả** driver/vehicle; nhánh exhausted chỉ set `offerResolution=RETRY_EXHAUSTED` và
**không** gọi `planAutoDispatch` (không sinh OFFERED mồ côi). Fleet driver chưa từng bị set
BUSY ở OFFERED nên không có gì để nhả. **Kết luận:** không có rò rỉ trên đường
reject/timeout/exhausted. Nếu thực tế vẫn thấy "tài xế bận" thì gốc nằm ở đường khác —
manifest đã *accept* rồi COMPLETED nhưng `synchronizeFleetDriverStatus(AVAILABLE)` **thất bại
và chỉ được log** (dòng ~2324). Đề xuất tách việc: thêm cron đối soát Fleet-status định kỳ,
không nằm trong đợt này.

> **✅ Cập nhật 05/09 — ĐÃ LÀM.** Cron đối soát đã có: `@Cron('30 */5 * * * *')
> `reconcileTerminalManifestFleetStatus()` (`dispatch.service.ts:551`) quét manifest
> COMPLETED/CANCELED, trả `AVAILABLE` chỉ khi driver không còn manifest active và Fleet vẫn
> `BUSY` trên đúng xe cũ; có cờ chống chạy chồng + spec test (`dispatch.service.spec.ts:312`).

### 6.3 Test dispatcher (P1/P6 — hiện 0 file)
Thêm `dispatch.service.spec.ts` bao ít nhất: `manualAssignOrder` (đơn/kiện, vừa/không vừa),
`manualAppendToManifest`, chuỗi reject→redispatch→exhausted (§6.2), `clusterOrdersByPickup`,
`stopMatchesInstruction`. Dùng repo mock/in-memory theo khuôn test order/payment.

### 6.4 COD `businessUserId`
Path A/B **giữ** map `businessUserId = order.customerId`. Bug gốc (đơn COD `customerId` null)
nằm ở order-service (§ brief). Ghi rõ đây là **phụ thuộc chéo**: nếu order-service chưa set
`customerId` cho đơn COD thì tất toán COD vẫn hở — **không** giải trong đợt dispatcher này,
nêu ở §8 để chốt phạm vi.

> **✅ Cập nhật 05/09 — nợ gốc order-service ĐÃ XỬ LÝ.** `FleetEventListener` (~dòng 361):
> đơn COD `customerId == null` → `log.error` + `return`, không phát poison `OrderDeliveredEvent`.
> Order-service còn xác minh `enterpriseId→userId` qua IAM khi tạo đơn nên `businessUserId` COD
> không thể null/giả (PROJECT_PROGRESS mục 4). Path A/B không phải sửa gì thêm.

## 7. Kế hoạch triển khai (PR nhỏ, nhánh `*/dispatcher-service/*`, scope `(dispatcher)`)

| # | PR | Repo | Phụ thuộc | Trạng thái |
| :-- | :--- | :--- | :--- | :--- |
| 1 | Đồng bộ `types/dispatch.ts` khớp BE | admin-web | — | ✅ Xong |
| 2 | Mở rộng DTO + `manualAssignOrder` theo kiện (Path A) + guard vai trò + test | backend | — | ✅ Xong |
| 3 | `manualAppendToManifest` (Path B) + test | backend | 2 | ✅ Xong |
| 4 | `GET /manifests/open` + test | backend | — | ✅ Xong |
| 5 | Merchant upsert idempotent (§6.1) | backend | — | ✅ Xong |
| 6 | Test chuỗi RETRY_EXHAUSTED (§6.2) — kiểm chứng không rò | backend | — | ✅ Xong |
| 7 | FE: @dnd-kit, draggable kiện, droppable manifest, fit theo kiện | admin-web | 1,2,3 | ✅ Xong |
| 8 | Cập nhật `.agents/PROJECT_PROGRESS_AND_FLOWS.md` (§3.6) | backend | 2,3,4 | ✅ Xong |

**Đã kiểm chứng BE:** `dispatcher-service` `tsc --noEmit` sạch; `jest dispatch.service.spec`
**15/15 pass** (spec đầu tiên của service này).
**Đã kiểm chứng FE:** `admin-web` `tsc --noEmit` sạch cho code mới (chỉ còn 2 lỗi rác
`.next/**/validator.ts` trỏ route `cod-outstanding` đã gỡ 03/09 — không liên quan, biến mất
khi build lại). Thêm dependency `@dnd-kit/core@^6.3.1`.

**Đã kiểm chứng RUNTIME (05/09, smoke-test một phần):** `docker compose up` → 14/14 container
healthy; cổng nền `wallets/user/1` = 401. Feature: `GET /manifests/open` → 200
`{success:true,count:0,data:[]}`; `POST /dispatch/manual-assign` không token → 401, vai trò
BUSINESS → 403, admin thiếu đích → 400 (message đúng). CHƯA chạy happy-path Path A/B đầy đủ
(cần seed order+vehicle + `driver-simulator` 9091). Ghi chú: login field là `username`.

## 9. Việc FE đã làm (PR #7)
`dispatch/page.tsx` chuyển từ HTML5 drag thô sang **@dnd-kit**:
- `<DndContext>` + `PointerSensor` (ngưỡng 6px để click bung danh sách kiện không bị nuốt) +
  `pointerWithin` (hợp cho marker xe trên bản đồ) + `<DragOverlay>` hiển thị nhãn khi kéo.
- **Draggable**: thẻ đơn (tab "Đơn Chờ Gom" + panel "Cần ĐP Lại") và **từng kiện** trong
  accordion (chỉ kiện `CREATED`).
- **Droppable**: thẻ xe (tab "Đội Xe"), marker xe trên map → Path A; thẻ manifest
  `ASSIGNED`/`IN_PROGRESS` → Path B (viền xanh nét đứt gợi ý khi đang kéo).
- `checkVehicleFit` nhận `unitId` (tính theo kiện) và `currentLoad` (trừ phần xe đang chở);
  `getManifestLoad` tính tải đang chở từ stop đã hoàn tất. Vẫn là kiểm nhanh — BE chặn cứng.

Mỗi PR: `tsc --noEmit` sạch (BE + FE), test mới xanh, và nghiệm thu
`curl -i localhost:8080/api/v1/wallets/user/1` → 401 sau khi dựng lại.

## 8. Quyết định đã chốt (05/09/2026)
1. **Guard vai trò cho `manual-assign`** (§3.4): ✅ **THÊM** chặn `DISPATCHER`/`SUPER_ADMIN`
   trong đợt này.
2. **Phạm vi COD `businessUserId`** (§6.4): ✅ **GHI NỢ** — giữ nguyên map, tách đợt sửa
   order-service.
3. **`GET /manifests/open` (PR #4)**: ✅ **LÀM CÙNG ĐỢT**.
4. **@dnd-kit**: ✅ **THÊM dependency FE** để kéo kiện lồng nhau.
5. **Skill dispatcher**: (chưa chốt) — sẽ cân nhắc ở PR #8 khi cập nhật tài liệu.
