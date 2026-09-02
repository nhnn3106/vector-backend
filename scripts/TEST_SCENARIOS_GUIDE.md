# Hướng dẫn test luồng đặt đơn → giao hàng qua UI

Đi kèm [`seed-test-scenarios.js`](./seed-test-scenarios.js). Script tạo sẵn tài khoản/ví/đơn hàng cho 9 trong 13 kịch bản; 4 kịch bản còn lại (4, 9, 12B, 13) cần thao tác live nên có lệnh thủ công riêng bên dưới.

## 0. Chuẩn bị

1. Chạy backend: `docker compose up` tại `vector-backend/` (đảm bảo lần đầu chạy với `SEED_DEMO_DATA=true` cho `iam-service` + `fleet-service` để có sẵn tài khoản demo).
2. Chạy seed script:
   ```bash
   cd vector-backend/scripts
   node seed-test-scenarios.js
   ```
   Script in ra danh sách order đã tạo và lưu token vào `scripts/.seed-output.json` (đã thêm vào `.gitignore`, đừng commit).
3. Mở 2 UI:
   - **admin-web**: `cd vector-admin-web && npm run dev` → http://localhost:3000 — dùng để đăng nhập `business01@vector.test` (theo dõi/hủy đơn) và `admin@vector.com` (dispatch console, KYC...).
   - **driver-simulator**: `cd vector-backend/driver-simulator && npm start` → http://localhost:9091 — đóng vai trò app tài xế (online/offline, accept/reject manifest, cập nhật trạng thái điểm dừng, add-on offer) mà không cần mở app mobile thật.
   - (Tuỳ chọn) **driver-app** thật: `cd vector-driver-app && npm start`, cần sửa `EXPO_PUBLIC_API_GATEWAY_URL` trỏ về gateway local.

> **Lưu ý quan trọng:** ngay sau khi seed, dispatcher-service sẽ thử điều phối các đơn COD ngay lập tức nhưng **không tìm thấy tài xế nào** (log: `Eligible Fleet + fresh Redis GEO candidates: 0/5`) — vì chưa có driver nào gửi vị trí lên Redis GEO cả (driver-simulator/driver-app chưa mở). Kết quả là mọi đơn sẽ rơi ngay vào trạng thái `dispatch.manual_intervention_required` (giống hệt kịch bản 9), dù dữ liệu vẫn đúng. Đây là hành vi đúng, không phải lỗi. Chỉ cần mở driver-simulator và đưa ít nhất 1 tài xế **Online** (bước 3 dưới đây) — dispatcher sẽ tự thử lại theo cron định kỳ (~5 phút/lần), hoặc gọi ngay lệnh sau để dispatch lại tức thì thay vì đợi cron:
> ```bash
> curl -X POST http://localhost:8080/api/v1/dispatch/auto-plan -H "Authorization: Bearer <admin_token>"
> ```

> **Về nút bấm trên driver-simulator:** UI chỉ có 2 hành động cho mỗi điểm dừng — nút **"Xác nhận đến nơi"** (tương đương chuyển stop sang `ARRIVED`) rồi nút **"Giao hàng thành công"/"Hoàn tất"** (chuyển sang `COMPLETED`). Text bên dưới dùng tên trạng thái kỹ thuật `ARRIVED`/`COMPLETED` cho ngắn gọn — bấm đúng 2 nút đó theo thứ tự.

Tài khoản demo (mật khẩu chung `VectorDemo123!`, riêng admin là `admin`):
| Tài khoản | Vai trò | Ghi chú |
|---|---|---|
| `admin@vector.com` / `admin` | SUPER_ADMIN | admin-web `/admin/*` |
| `business01@vector.test` | BUSINESS | chủ các đơn test, ví đã nạp 8.000.000đ |
| `driver01@vector.test` | DRIVER | ví bình thường (3tr balance, 2tr ký quỹ) |
| `driver02@vector.test` | DRIVER | có ký quỹ nhưng balance = 0đ (dùng cho KB11) |
| `driver03@vector.test` | DRIVER | đã bị ép `isCodLocked=true` (dùng cho KB13) |
| `driver04@vector.test` / `driver05@vector.test` | DRIVER | ví bình thường, dự phòng cho KB4/12 |

---

## Kịch bản 1 — Giao thành công, COD tiền mặt
Đơn `[1-COD-CASH]`. Trên driver-simulator: chọn driver01 → Online → chờ `manifest.offered` → Accept → mở stop pickup → `ARRIVED` rồi `COMPLETED` → sang stop delivery → `ARRIVED` → `COMPLETED`. **Lưu ý:** driver-simulator **không có** nút chọn CASH hay QR — bấm "Giao hàng thành công" là mặc định đi thẳng theo đường tiền mặt (`remitCodToBusiness`), nên đây tự nhiên chính là kịch bản CASH, không cần thao tác gì thêm. Theo dõi trên admin-web (`business01`, trang lịch sử/tracking đơn) trạng thái chạy `ASSIGNED → PICKING_UP → PICKED_UP → IN_TRANSIT → DELIVERED`.

## Kịch bản 2 — Giao thành công, COD chuyển khoản QR
Đơn `[2-COD-QR]`. **Khác với suy nghĩ ban đầu: driver-simulator không có lựa chọn QR trên giao diện.** Cơ chế QR chỉ được kích hoạt bởi 1 lệnh gọi API riêng (giống app tài xế thật gọi khi driver bấm "Thu qua QR") — phải gọi **trước khi** bấm hoàn tất stop delivery, nếu không hệ thống sẽ mặc định xử lý như tiền mặt (kịch bản 1).

*(`<orderCode>` là mã thật của đơn `[2-COD-QR]`, lấy từ output của script hoặc `scripts/.seed-output.json` — không phải chuỗi cố định, mỗi lần seed lại sẽ khác.)*

1. Cho driver accept đơn `[2-COD-QR]` + hoàn tất stop pickup như KB1.
2. **Trước khi bấm "Giao hàng thành công" ở stop delivery**, gọi:
   ```bash
   curl -G "http://localhost:8080/api/v1/wallets/delivery-collection/qr" \
     -H "Authorization: Bearer <driverX_token>" \
     --data-urlencode "orderId=<orderId>" \
     --data-urlencode "orderCode=<orderCode>" \
     --data-urlencode "driverId=<driverX_userId>" \
     --data-urlencode "businessUserId=<business01_userId>" \
     --data-urlencode "codAmount=500000"
   ```
   Lệnh này tạo ngay một giao dịch `PENDING` loại `COD_REMITTANCE_TO_BUSINESS` — đây chính là cờ đánh dấu "đơn này thu qua QR" mà `settleOrderDelivery` sẽ kiểm tra.
3. Bây giờ mới bấm "Giao hàng thành công" trên driver-simulator để hoàn tất stop delivery.
4. Kiểm tra `GET /api/v1/wallets/transactions/{business01_userId}` — sẽ thấy giao dịch `COD_REMITTANCE_TO_BUSINESS` ở trạng thái `PENDING` (chưa `SUCCESS`) vì hệ thống đang chờ webhook ngân hàng thật xác nhận, khác hẳn KB1 (tiền chuyển ngay lúc giao xong).
5. (Tuỳ chọn) Giả lập webhook ngân hàng xác nhận đã chuyển khoản, để thấy giao dịch chuyển `SUCCESS`:
   ```bash
   curl -X POST http://localhost:8080/api/v1/payments/sepay-webhook \
     -H "Content-Type: application/json" -H "X-Sepay-Api-Key: X2LFARP3DHW5IU9YEKGGB6CSNRSCEY2HLZR07AJZXGY7VXFTKCTBUPNJARO4V1ZK" \
     -d '{"id":"SEED-GIAO-1","gateway":"Test","transactionDate":"2026-09-02T00:00:00","accountNumber":"0","transferAmount":500000,"content":"VEC GIAO <orderCode>","transferType":1,"accumulated":0}'
   ```

## Kịch bản 3 — Giao thành công, Prepaid
Đơn `[3-PREPAID]`. Kiểm tra `paymentStatus=HELD` ngay sau khi tạo (business01 đã có 8.000.000đ nên hold không lỗi). Chạy driver-simulator giao hết đơn như KB1, sau đó gọi:
```bash
curl http://localhost:8080/api/v1/orders/{orderId} -H "Authorization: Bearer <business01_token>"
```
xem `paymentStatus` chuyển `PAID`.

## Kịch bản 5 — Hủy trước khi lấy hàng
Đơn `[5-CANCEL-BEFORE-PICKUP]` (PREPAID). **Không** cho tài xế lấy hàng. Trên admin-web (business01), mở chi tiết đơn → Hủy đơn — hoặc gọi:
```bash
curl -X POST "http://localhost:8080/api/v1/orders/{orderId}/cancel?reason=Khach%20doi%20y&cancelledByUserId={business01_userId}" \
  -H "Authorization: Bearer <business01_token>"
```
Kỳ vọng: đơn → `CANCELED` ngay, tiền hold PREPAID được hoàn (`paymentStatus=REFUNDED` hoặc tương đương).

## Kịch bản 6 — Hủy sau khi lấy hàng
Đơn `[6-CANCEL-AFTER-PICKUP]`. Cho tài xế (driver-simulator) accept + hoàn tất stop pickup (đơn đạt `PICKED_UP`). Sau đó mới gọi API hủy như KB5. Kỳ vọng: đơn chuyển `RETURNING` (không phải `CANCELED` ngay), dispatcher tự sinh thêm stop RETURN đưa hàng về điểm lấy — quan sát trong admin-web `/admin/dispatch` hoặc `/admin/tasks`.

## Kịch bản 10 rồi 7 — Sự cố giữa đường → DELAYED → hủy bị chặn
Đơn `[7-10-INCIDENT-THEN-CANCEL-BLOCKED]`. Cho tài xế accept đơn (chưa cần hoàn tất pickup). Lấy `taskId`:
```bash
curl "http://localhost:8080/api/v1/tasks/by-order/{orderId}" -H "Authorization: Bearer <driverX_token>"
```
Báo sự cố (thay `driverId` bằng **fleetDriverId**, `vehicleId` lấy từ task ở trên):
```bash
curl -X POST http://localhost:8080/api/v1/incidents \
  -H "Authorization: Bearer <driverX_token>" -H "Content-Type: application/json" \
  -d '{
    "driverId": "<fleetDriverId>",
    "taskId": "<taskId>",
    "vehicleId": "<vehicleId>",
    "incidentType": "TRAFFIC_JAM",
    "severity": "HIGH",
    "description": "Seed test: kẹt xe nghiêm trọng",
    "lat": 10.77, "lng": 106.66,
    "evidenceImages": "https://placehold.co/400x300"
  }'
```
Kỳ vọng: đơn chuyển `DELAYED`, admin-web nhận cảnh báo qua socket (`/admin/incidents`), business01 nhận thông báo. Sau đó **thử hủy đơn này** (như KB5) → kỳ vọng nhận lỗi 400 "requires manual review before cancellation" — đây chính là kịch bản 7.

## Kịch bản 8 — Tài xế từ chối / hết hạn offer → dispatch lại
Đơn `[8-REJECT-REDISPATCH]`. Khi driver-simulator hiện `manifest.offered` cho tài xế đầu tiên, bấm **Reject**. Quan sát log dispatcher-service / admin-web `/admin/dispatch`: hệ thống tự offer cho tài xế kế tiếp (tối đa 3 lần), nếu bạn để tất cả tài xế đều reject thì cuối cùng sẽ rơi vào tình huống giống kịch bản 9 (`dispatch.manual_intervention_required`). Có thể thay vì reject, chỉ cần **không thao tác gì trong 60 giây** để test nhánh hết hạn (timeout) thay vì reject chủ động.

## Kịch bản 11 — Ký quỹ không đủ, bị chặn ngay lúc NHẬN đơn
Đơn `[11-ESCROW-INSUFFICIENT]` (khai giá trị 3.000.000đ). **Cập nhật 2026-09-02**: ký quỹ giờ giữ ngay lúc tài xế NHẬN đơn (accept manifest), không phải lúc lấy hàng nữa — và dispatcher-service giờ **chủ động chặn** việc nhận đơn nếu ví không đủ, thay vì cho nhận rồi báo lỗi im lặng.

Trên driver-simulator, chọn **driver02** (ví `balance` = 0đ) → khi có `manifest.offered`, bấm **Accept**. Kỳ vọng: một `alert` hiện ra ngay với nội dung dạng "Không nhận được đơn: Số dư không đủ để ký quỹ tiền hàng (cần 3.000.000đ, hiện có 0đ). Vui lòng nạp thêm tiền rồi thử nhận đơn lại." — manifest **vẫn còn ở trạng thái OFFERED**, driver02 có thể bấm Accept lại sau khi có tiền (không mất offer).

Đối chiếu bằng API nếu muốn chắc chắn:
```bash
curl -X POST "http://localhost:8080/api/v1/manifests/{manifestId}/accept" -H "Authorization: Bearer <driver02_token>"
```
Kỳ vọng `HTTP 409` với message tương tự trên. Nếu dùng **driver-app thật**, hành vi tương tự — nút "Nhận đơn" sẽ báo lỗi ngay, không phải chờ tới bước lấy hàng như trước.

## Kịch bản 12 — Add-on offer vào manifest đang chạy
Bước 1: cho **driver04** accept đơn `[12A-ADDON-BASE]` và hoàn tất stop pickup (đơn vào `IN_TRANSIT`, manifest `IN_PROGRESS`) nhưng **chưa** hoàn tất giao hàng.
Bước 2 (12B — tạo thủ công, địa chỉ gần đơn 12A để cùng cụm):
```bash
curl -X POST http://localhost:8080/api/v1/orders \
  -H "Authorization: Bearer <business01_token>" -H "Content-Type: application/json" \
  -d '{
    "enterpriseId": "<enterpriseId>",
    "paymentMethod": "COD", "codAmount": 200000,
    "notes": "[KB12B] Đơn add-on cho driver04",
    "contact": {
      "senderName": "Kho Vector Q1", "senderPhone": "0900000001",
      "senderAddress": "268 Lý Thường Kiệt, P.14, Q.10, TP.HCM", "senderLat": 10.7724, "senderLng": 106.6587,
      "receiverName": "Khách add-on", "receiverPhone": "0900000098",
      "receiverAddress": "230 Nguyễn Văn Cừ, P.4, Q.5, TP.HCM", "receiverLat": 10.759, "receiverLng": 106.681
    },
    "items": [{"itemName": "Thùng add-on", "length": 20, "width": 20, "height": 20, "weight": 2, "quantity": 1, "isFragile": false, "declaredValue": 200000}]
  }'
```
Nếu sau ~1 phút chưa thấy `manifest.addon.offered` trên driver-simulator (driver04), kích hoạt điều phối thủ công:
```bash
curl -X POST http://localhost:8080/api/v1/dispatch/auto-plan -H "Authorization: Bearer <admin_token>"
```
Trên driver-simulator, driver04 sẽ thấy offer add-on riêng (khác `manifest.offered`) — Accept/Reject qua nút tương ứng.

## Kịch bản 13 — Tài xế bị khoá COD, bị loại khỏi điều phối
driver03 đã bị script ép `isCodLocked=true`. Trên driver-simulator, đưa **chỉ driver03** Online (4 tài xế còn lại Offline), rồi tạo 1 đơn COD mới bằng business01 (dùng nguyên mẫu curl ở KB12B — đã sẵn `paymentMethod: COD`). Kỳ vọng: mặc dù driver03 đang online/AVAILABLE, đơn **không** được offer cho driver03 — sau khi hết bán kính tìm kiếm, hệ thống phát `dispatch.manual_intervention_required` (giống kịch bản 9), vì driver03 bị loại khỏi danh sách ứng viên ngay từ bước lọc COD-lock.

## Kịch bản 9 — Không tìm được tài xế nào
Trên driver-simulator, chuyển **cả 5 tài xế** sang Offline. Tạo 1 đơn COD mới (mẫu curl ở KB12B). Kỳ vọng: không ai được offer, sau khi dò bán kính 3→50km, dispatcher phát `dispatch.manual_intervention_required` — xem cảnh báo trong admin-web (`admin@vector.com`, mục dispatch/incidents) hoặc log dispatcher-service. Đơn vẫn ở trạng thái `CREATED`.

## Kịch bản 4 — Đơn nhiều kiện, giao một phần (best-effort)
Cơ chế `PARTIALLY_*` chỉ xuất hiện khi đơn **quá tải một xe** và bị dispatcher tách sang nhiều xe/manifest độc lập (`splitLargeOrder`), mỗi manifest hoàn tất riêng lẻ. Test bằng 1 đơn rất nặng để buộc tách sang cả driver04 lẫn driver05 (cả hai đều lái xe tải "Demo Truck 3.000 kg"):
```bash
curl -X POST http://localhost:8080/api/v1/orders \
  -H "Authorization: Bearer <business01_token>" -H "Content-Type: application/json" \
  -d '{
    "enterpriseId": "<enterpriseId>",
    "paymentMethod": "COD", "codAmount": 500000,
    "notes": "[KB4] Đơn siêu trường buộc tách nhiều xe",
    "contact": {
      "senderName": "Kho Vector Q1", "senderPhone": "0900000001",
      "senderAddress": "268 Lý Thường Kiệt, P.14, Q.10, TP.HCM", "senderLat": 10.7724, "senderLng": 106.6587,
      "receiverName": "Khách nhận demo", "receiverPhone": "0900000099",
      "receiverAddress": "227 Nguyễn Văn Cừ, P.4, Q.5, TP.HCM", "receiverLat": 10.7594, "receiverLng": 106.6822
    },
    "items": [
      {"itemName": "Kiện nặng 1", "length": 100, "width": 100, "height": 100, "weight": 1800, "quantity": 1, "isFragile": false, "declaredValue": 500000},
      {"itemName": "Kiện nặng 2", "length": 100, "width": 100, "height": 100, "weight": 1800, "quantity": 1, "isFragile": false, "declaredValue": 500000}
    ]
  }'
```
Đưa cả driver04 và driver05 Online. Nếu dispatcher tách được thành 2 manifest, hoàn tất giao 1 manifest trước — đơn sẽ hiện `PARTIALLY_DELIVERED` cho tới khi manifest còn lại cũng giao xong. Đây là kịch bản khó đảm bảo tái hiện 100% qua tham số vì phụ thuộc thuật toán VRP thực tế; nếu không tách, thử tăng trọng lượng hoặc xem trực tiếp code `splitLargeOrder`/`preprocessOrdersForSplitting` trong `dispatcher-service/src/dispatch/dispatch.service.ts` để biết ngưỡng chính xác đang cấu hình.

**Cập nhật 2026-09-02 — kiểm tra tất toán chia theo tài xế:** 2 kiện trong đơn mẫu trên khai giá bằng nhau (500.000đ mỗi kiện) nên khi CẢ HAI manifest giao xong, kỳ vọng:
- Ví driver04 và driver05 đều được cộng ký quỹ hoàn lại đúng phần kiện mình cầm (mỗi người +500.000đ vào `balance`, trừ khỏi `holdBalance`).
- Phí ship của đơn chia đôi 50/50 cho driver04 và driver05 (vì declaredValue bằng nhau) — kiểm tra `GET /api/v1/wallets/transactions/{driverX_userId}` tìm 2 bút toán `GROSS_EARNING` riêng biệt, một cho mỗi tài xế, cộng lại đúng bằng `shippingFee` của đơn.
- Trước đây (chưa sửa) chỉ MỘT trong hai tài xế được hoàn/trả — nếu thấy ví một trong hai người không đổi gì sau khi giao xong thì đó là dấu hiệu quay lại bug cũ.

---

## Mẹo chung
- Token đăng nhập hết hạn sau ~30 phút — chạy lại `seed-test-scenarios.js` (hoặc login lại) nếu lệnh trả 401.
- Toàn bộ trạng thái đơn có thể xem nhanh qua `GET /api/v1/orders/{id}/histories`.
- Muốn ép trạng thái thủ công (không qua flow thật) dùng `PATCH /api/v1/orders/{id}/status`, body `{"status": "...", "description": "..."}` — chỉ nên dùng để gỡ kẹt lúc test, không phản ánh flow thật.
