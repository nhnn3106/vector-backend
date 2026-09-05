# Bàn giao: Điều phối linh hoạt (kéo-thả đơn/kiện) — 05/09/2026

> Đọc cùng `DESIGN_DISPATCH_FLEXIBLE_2026-09-05.md` (thiết kế + tiến độ chi tiết).
> Tài liệu này là bản tóm tắt để một phiên làm việc mới tiếp nối được ngay.

## 1. Yêu cầu gốc & quyết định đã chốt
Task: (1) tối ưu dispatcher cho linh hoạt (BE + FE); (2) kéo-thả **đơn hàng hoặc nhỏ hơn là
shipment unit** để điều phối. Người dùng đã chốt:
- Phạm vi: kéo **đơn + kiện lẻ** thả lên **xe** (chuyến mới) **và** thả vào **manifest đang
  chạy** (chèn add-on). KHÔNG làm: đổi thứ tự điểm dừng, chuyển đơn giữa 2 manifest.
- Cơ chế nhận việc: giữ **offer/accept 60s** (không force-assign).
- Ràng buộc: **chặn cứng** khi quá tải/quá khổ.
- Guard vai trò `manual-assign`: **THÊM** (DISPATCHER/SUPER_ADMIN).
- Bug COD `businessUserId` null: **GHI NỢ** (sửa ở order-service, tách đợt).
- `GET /manifests/open`: làm **cùng đợt**.
- FE: **thêm `@dnd-kit/core`**.

## 2. Đã làm xong (8/8 hạng mục) — trạng thái code
Không tạo git commit (D:\KLTN không phải git repo). Mọi thay đổi nằm trên cây làm việc.

**Backend `vector-backend/dispatcher-service`** — `tsc --noEmit` sạch, `jest` 15/15 pass:
- `src/dispatch/dto/dispatch.dto.ts`: `ManualAssignRequest` thêm `vehicleId?`,
  `targetManifestId?`, `shipmentUnitIds?`.
- `src/dispatch/dispatch.service.ts`:
  - `manualAssignOrder(...)` thêm tham số `shipmentUnitIds?` (Path A) → helper mới
    `resolveManualAssignUnits`; stop mang `shipmentUnitIds` thay vì null.
  - `manualAppendToManifest(targetManifestId, orderId, shipmentUnitIds?)` (Path B) — helper
    mới `buildUnitOrderInputs`, `buildActiveVehicleInput`, `fetchDriverCurrentLocation`; tái
    dùng VRP + `ManifestAddonOffer` sẵn có.
  - `getOpenManifests()` (manifest OFFERED chưa hết hạn).
- `src/dispatch/dispatcher-auth.guard.ts` (MỚI): guard vai trò, verify JWT tự thân
  (khuôn `driver-auth.guard.ts`).
- `src/dispatch/dispatch.controller.ts`: `manual-assign` gắn `@UseGuards(DispatcherAuthGuard)`,
  rẽ nhánh vehicle vs manifest (400 nếu không đúng một đích); thêm route `GET manifests/open`
  (đặt TRƯỚC `manifests/:id`).
- `src/app.service.ts`: `handleEnterpriseCreated` dùng `insert().orIgnore()`;
  `handleEnterpriseVerified` nhánh tạo dùng `upsert(..., {conflictPaths:['id']})` → idempotent.
- `src/dispatch/dispatch.service.spec.ts` (MỚI, spec đầu tiên của service): 15 test — helper
  Path A/B, chặn cứng năng lực, guard trạng thái Path B, và **xác minh không rò giữ chỗ sau
  RETRY_EXHAUSTED**.

**Frontend `vector-admin-web`** — `tsc --noEmit` sạch cho code mới:
- `package.json`: thêm `@dnd-kit/core@^6.3.1`.
- `src/types/dispatch.ts`: đồng bộ khớp BE (ManifestStatus/StopStatus/ManifestStop đầy đủ
  field; `ManualAssignRequest` thêm targetManifestId/shipmentUnitIds).
- `src/app/(admin)/admin/dispatch/page.tsx`: chuyển sang `@dnd-kit` (`DndContext`,
  `PointerSensor` ngưỡng 6px, `pointerWithin`, `DragOverlay`); 2 wrapper `Draggable`/`Droppable`;
  kéo đơn + accordion kiện; drop lên xe (card + marker) và manifest ASSIGNED/IN_PROGRESS;
  `checkVehicleFit` nhận `unitId` + `currentLoad`, `getManifestLoad` mới.

## 3. Hợp đồng API sau thay đổi
`POST /api/v1/dispatch/manual-assign` (DISPATCHER/SUPER_ADMIN, qua gateway 8080):
```jsonc
// Path A — thả lên xe (chuyến mới OFFERED)
{ "orderId": "...", "vehicleId": "...", "shipmentUnitIds": ["unit-id"] } // bỏ shipmentUnitIds = cả đơn
// Path B — thả vào chuyến đang chạy (add-on offer PENDING 60s)
{ "orderId": "...", "targetManifestId": "...", "shipmentUnitIds": ["unit-id"] }
```
Trả `{ success, kind: 'manifest'|'addon-offer', data }`. Lỗi: 400 (không vừa/không đúng 1
đích), 403 (sai vai trò), 404, 409 (bận/kiện đã điều phối/đã có add-on pending).
`GET /api/v1/manifests/open` → `{ success, count, data: Manifest[] }`.
Gateway KHÔNG đổi (đã route `/dispatch`,`/manifests`,`/addon-offers`). RabbitMQ KHÔNG thêm event.

## 4. Việc CÒN LẠI / nợ (cho phiên sau)
1. **Smoke-test E2E runtime** — CHƯA chạy `docker compose up`. Cần kiểm Path A (kéo kiện →
   xe → tài xế accept → order kiện `ASSIGNED`) và Path B (kéo → manifest chạy → tài xế nhận
   add-on → tuyến đổi). Dùng `driver-simulator` (cổng 9091) + `seed-test-scenarios.js`.
   Nghiệm thu nền: `curl -i localhost:8080/api/v1/wallets/user/1` phải ra 401.
2. **Nợ COD `businessUserId` null** — gốc ở order-service (đơn COD `customerId` null →
   OrderDeliveredEvent.businessUserId null → payment bỏ remit COD). Chưa sửa, tách đợt.
3. **Màn "Nhận đơn" mobile** — BE đã có `GET /manifests/open`; driver-app còn thiếu
   `Tab.Screen` + màn dùng endpoint này (P1).
4. **Đối soát Fleet-status** (đề xuất) — nếu thấy "tài xế bận" sau chuyến xong, gốc là
   `synchronizeFleetDriverStatus(AVAILABLE)` fail-và-chỉ-log (dispatch.service ~dòng 2324);
   cân nhắc cron đối soát. KHÔNG phải rò từ RETRY_EXHAUSTED (đã kiểm chứng).
5. **git** — D:\KLTN chưa init git; nếu cần commit theo từng repo con thì hỏi người dùng
   (scope `(dispatcher)` / admin-web).
6. 2 lỗi `tsc` `.next/**/validator.ts` trỏ route `cod-outstanding` (đã gỡ 03/09) là **rác
   build cũ**, không liên quan; biến mất khi `next build` lại.

## 5. Lệnh kiểm nhanh
```bash
cd vector-backend/dispatcher-service && npx tsc --noEmit && npx jest dispatch.service.spec --runInBand --forceExit
cd vector-admin-web && npx tsc --noEmit   # bỏ qua 2 lỗi .next/cod-outstanding
```
