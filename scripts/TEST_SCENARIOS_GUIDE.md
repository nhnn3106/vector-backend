# Hướng dẫn test luồng đặt đơn → giao hàng qua UI

Đi kèm [`seed-test-scenarios.js`](./seed-test-scenarios.js). Script tạo sẵn tài khoản/ví/đơn hàng cho 9 trong 12 kịch bản; 3 kịch bản còn lại (4, 9, 12B) cần thao tác live nên có lệnh thủ công riêng bên dưới.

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
| `driver03@vector.test` / `driver04@vector.test` / `driver05@vector.test` | DRIVER | ví bình thường, dự phòng cho KB4/12 |

> **Cập nhật 2026-09-15 — rà soát lại toàn bộ sau một đợt sửa lỗi lớn ở luồng tai nạn/điều phối:**
> - Đã verify sống KB1 (COD tiền mặt) chạy đúng nguyên vẹn end-to-end sau các thay đổi bên dưới — không có hồi quy ở luồng lõi đặt đơn → giao hàng → tất toán.
> - `seed-test-scenarios.js` từng **hỏng hoàn toàn ở bước tạo đơn COD** (báo lỗi "Customer IAM user ID is required") vì `customerId` giờ bắt buộc ở mọi phương thức thanh toán, không riêng PREPAID như comment cũ trong script — đã sửa, script chạy lại bình thường.
> - **Đừng tin `fleetDriverId` in ra trong output của script / `.seed-output.json`** — trường này lấy từ `GET /v1/auth/me` (iam-service), hiện đang trả về id KHÔNG khớp với driver thật trong fleet-service (bug riêng, đang chờ điều tra). Luôn lấy `fleetDriverId` chuẩn bằng: `GET /api/v1/drivers/user/{userId}` (fleet-service, qua gateway) ngay trước khi dùng trong lệnh nào cần driverId (vd. KB10 báo sự cố).
> - 3 timer của chuỗi phát hiện tai nạn tự động (mất tín hiệu GPS) giờ cấu hình được qua env, mặc định giữ nguyên: `DRIVER_SOFT_TIMEOUT_MS` (60000, location-service), `DRIVER_CRITICAL_TIMEOUT_MS` (300000, location-service), `ACCIDENT_CONFIRMATION_WINDOW_SECONDS` (30, fleet-service) — đặt giá trị nhỏ trong `.env` rồi `docker compose up -d --build location-service fleet-service` nếu muốn lặp test nhanh, nhớ xoá lại sau khi xong.
> - Xem thêm 3 kịch bản mới KB14/15/16 ở cuối file cho luồng tai nạn tự báo cáo (điều xe khác tới đúng vị trí sự cố) và race-condition doanh nghiệp hoàn hàng đúng lúc tài xế đang thao tác.
>
> **Cập nhật 2026-09-03 — gộp `codAmount` vào `declaredValue`:** đơn không còn nhận `codAmount` riêng khi tạo — với đơn COD, số tiền cần thu hộ từ người nhận **luôn bằng tổng `declaredValue` của các item** (giá trị khai báo cũng chính là ký quỹ tài xế phải giữ). Hệ quả quan trọng nhất lên luồng giao hàng: khi đơn COD giao **thành công**, khoản ký quỹ (`holdBalance`) tài xế đang giữ **không hoàn về ví tài xế nữa** — nó chuyển thẳng sang ví doanh nghiệp (coi như tài xế đã nộp lại đúng số tiền mặt vừa thu từ khách). Tài xế vẫn "lãi" đúng phần `shippingFee` (thu tiền mặt trực tiếp từ khách, không qua ví). Đơn PREPAID thì không đổi gì — ký quỹ vẫn hoàn về tài xế như trước. Toàn bộ cơ chế "khoá tài xế khi nợ COD vượt hạn mức" (`codHoldingBalance`/`codLimit`/`isCodLocked`, QR "Nộp COD") **đã bị xoá hoàn toàn** — hạn mức giờ tự nhiên nằm ở chỗ tài xế không đủ số dư để ký quỹ thì bị chặn ngay lúc nhận đơn (xem KB11). **Kịch bản 13 (khoá COD) vì vậy đã bị xoá khỏi tài liệu này**, không còn tính năng để test.

---

## Kịch bản 1 — Giao thành công, COD tiền mặt
Đơn `[1-COD-CASH]` (1 item `declaredValue=400.000đ` → tiền thu hộ = 400.000đ). Trên driver-simulator: chọn driver01 → Online → chờ `manifest.offered` → Accept (ký quỹ 400.000đ bị trừ khỏi `balance`, cộng vào `holdBalance` ngay lúc này) → mở stop pickup → `ARRIVED` rồi `COMPLETED` → sang stop delivery → `ARRIVED` → `COMPLETED`. **Lưu ý:** driver-simulator **không có** nút chọn CASH hay QR — bấm "Giao hàng thành công" là mặc định đi thẳng theo đường tiền mặt, nên đây tự nhiên chính là kịch bản CASH, không cần thao tác gì thêm. Theo dõi trên admin-web (`business01`, trang lịch sử/tracking đơn) trạng thái chạy `ASSIGNED → PICKING_UP → PICKED_UP → IN_TRANSIT → DELIVERED`.

**Xác minh tất toán (khác hẳn trước 2026-09-03):**
```bash
curl http://localhost:8080/api/v1/wallets/transactions/{driver01_userId} -H "Authorization: Bearer <admin_token>"
curl http://localhost:8080/api/v1/wallets/transactions/{business01_userId} -H "Authorization: Bearer <admin_token>"
```
Kỳ vọng ở ví driver01: bút toán `DRIVER_ESCROW_HOLD` (-400.000đ, lúc accept) rồi `DRIVER_ESCROW_REMITTED` (-400.000đ khỏi `holdBalance`, lúc giao xong) — **không có** `DRIVER_ESCROW_REFUND`. `holdBalance` sau cùng phải về lại 0, `balance` **thấp hơn** lúc đầu đúng 400.000đ (đây là điều khác biệt lớn nhất: trước đây ký quỹ luôn hoàn, giờ đơn COD thì mất hẳn khỏi ví — bù lại bằng tiền mặt tài xế đã cầm ngoài đời thật, không đi qua hệ thống). Kỳ vọng ở ví business01: bút toán `COD_REMITTANCE_TO_BUSINESS` +400.000đ trạng thái `SUCCESS` ngay lập tức (không `PENDING` như KB2). Cả hai driver01 cũng nhận thêm `GROSS_EARNING`/`NET_PAYOUT` cho phần `shippingFee` như bình thường (không đổi so với trước).

## Kịch bản 2 — Giao thành công, COD chuyển khoản QR
Đơn `[2-COD-QR]` (1 item `declaredValue=400.000đ` → tiền thu hộ = 400.000đ). **Khác với suy nghĩ ban đầu: driver-simulator không có lựa chọn QR trên giao diện.** Cơ chế QR chỉ được kích hoạt bởi 1 lệnh gọi API riêng (giống app tài xế thật gọi khi driver bấm "Thu qua QR") — phải gọi **trước khi** bấm hoàn tất stop delivery, nếu không hệ thống sẽ mặc định xử lý như tiền mặt (kịch bản 1).

**Đây là trường hợp DUY NHẤT mà escrow COD vẫn hoàn về ví tài xế** (giống PREPAID) thay vì chuyển cho doanh nghiệp — vì khách đã tự trả tiền hàng thẳng vào tài khoản công ty qua QR, tài xế chưa từng cầm tiền mặt nào để "bù" cho phần ký quỹ bị trừ. `settleOrderDelivery` phát hiện điều này bằng cách kiểm tra xem đơn đã có bút toán `COD_REMITTANCE_TO_BUSINESS` (được lệnh QR ở bước 2 tạo sẵn) hay chưa.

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
     --data-urlencode "declaredValue=400000"
   ```
   Lệnh này tạo ngay một giao dịch `PENDING` loại `COD_REMITTANCE_TO_BUSINESS` — đây chính là cờ đánh dấu "đơn này thu qua QR" mà `settleOrderDelivery` sẽ kiểm tra.
3. Bây giờ mới bấm "Giao hàng thành công" trên driver-simulator để hoàn tất stop delivery.
4. Kiểm tra `GET /api/v1/wallets/transactions/{business01_userId}` — sẽ thấy giao dịch `COD_REMITTANCE_TO_BUSINESS` ở trạng thái `PENDING` (chưa `SUCCESS`) vì hệ thống đang chờ webhook ngân hàng thật xác nhận, khác hẳn KB1 (tiền chuyển ngay lúc giao xong). Kiểm tra thêm `GET /api/v1/wallets/transactions/{driverX_userId}` — phải thấy `DRIVER_ESCROW_REFUND` (không phải `DRIVER_ESCROW_REMITTED`), `holdBalance` về 0 và `balance` **quay lại y như trước lúc nhận đơn** (khác KB1, ở đây tài xế không mất tiền).
5. (Tuỳ chọn) Giả lập webhook ngân hàng xác nhận đã chuyển khoản, để thấy giao dịch chuyển `SUCCESS`:
   ```bash
   curl -X POST http://localhost:8080/api/v1/payments/sepay-webhook \
     -H "Content-Type: application/json" -H "X-Sepay-Api-Key: X2LFARP3DHW5IU9YEKGGB6CSNRSCEY2HLZR07AJZXGY7VXFTKCTBUPNJARO4V1ZK" \
     -d '{"id":"SEED-GIAO-1","gateway":"Test","transactionDate":"2026-09-02T00:00:00","accountNumber":"0","transferAmount":400000,"content":"VEC GIAO <orderCode>","transferType":1,"accumulated":0}'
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

## Kịch bản 10 — Sự cố giữa đường → đơn chuyển DELAYED
Đơn `[7-10-INCIDENT-THEN-CANCEL-BLOCKED]` (tag giữ nguyên trong seed script, nhưng **kịch bản 7 — hủy bị chặn — đã xoá**, xem lý do bên dưới). Cho tài xế accept đơn (chưa cần hoàn tất pickup). Lấy `taskId`:
```bash
curl "http://localhost:8080/api/v1/tasks/by-order/{orderId}" -H "Authorization: Bearer <driverX_token>"
```
Báo sự cố (thay `driverId` bằng **fleetDriverId** — lấy chuẩn qua `GET /api/v1/drivers/user/{userId}`, không dùng giá trị in ra từ seed script, xem ghi chú 2026-09-15 ở trên; `vehicleId` lấy từ task ở trên):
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
Kỳ vọng: đơn chuyển `DELAYED`, admin-web nhận cảnh báo qua socket (`/admin/incidents`), business01 nhận thông báo.

> **Cập nhật 2026-09-16 — kịch bản 7 (hủy bị chặn) đã xoá khỏi guide, xác nhận qua test thật**: trước đây guide ghi "thử hủy đơn này → kỳ vọng lỗi 400" — **sai**, đã verify sống là **HTTP 200, hủy thành công bình thường** (đơn chuyển `RETURNING`/`CANCELED` như KB5/6). Lý do: `OrderServiceImpl.cancelOrder` chỉ chặn hủy khi **shipment unit's status = DELAYED** (chỉ xảy ra khi tài xế tự đánh dấu 1 stop `FAILED`), còn báo sự cố qua `/api/v1/incidents` (như lệnh trên) chỉ set **order.status = DELAYED**, không đụng tới shipment unit — nên không bao giờ kích hoạt được chặn 400 đó. Đây là hành vi **đúng ý muốn** (đã xác nhận với người phụ trách 2026-09-16): đơn báo sự cố nhẹ (kẹt xe, hỏng xe) vẫn cho doanh nghiệp hủy bình thường, không cần admin duyệt trước.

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
    "paymentMethod": "COD",
    "notes": "[KB12B] Đơn add-on cho driver04 (tiền thu hộ = declaredValue = 200.000đ)",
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

## Kịch bản 9 — Không tìm được tài xế nào
Trên driver-simulator, chuyển **cả 5 tài xế** sang Offline. Tạo 1 đơn COD mới (mẫu curl ở KB12B). Kỳ vọng: không ai được offer, sau khi dò bán kính 3→50km, dispatcher phát `dispatch.manual_intervention_required` — xem cảnh báo trong admin-web (`admin@vector.com`, mục dispatch/incidents) hoặc log dispatcher-service. Đơn vẫn ở trạng thái `CREATED`.

## Kịch bản 4 — Đơn nhiều kiện, giao một phần (best-effort)
Cơ chế `PARTIALLY_*` chỉ xuất hiện khi đơn **quá tải một xe** và bị dispatcher tách sang nhiều xe/manifest độc lập (`splitLargeOrder`), mỗi manifest hoàn tất riêng lẻ. Test bằng 1 đơn rất nặng để buộc tách sang cả driver04 lẫn driver05 (cả hai đều lái xe tải "Demo Truck 3.000 kg"):
```bash
curl -X POST http://localhost:8080/api/v1/orders \
  -H "Authorization: Bearer <business01_token>" -H "Content-Type: application/json" \
  -d '{
    "enterpriseId": "<enterpriseId>",
    "paymentMethod": "COD",
    "notes": "[KB4] Đơn siêu trường buộc tách nhiều xe (tiền thu hộ = tổng declaredValue = 1.000.000đ)",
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

**Cập nhật 2026-09-03 — kiểm tra tất toán COD chia theo tài xế:** 2 kiện trong đơn mẫu trên khai giá bằng nhau (500.000đ mỗi kiện) nên khi CẢ HAI manifest giao xong, kỳ vọng (đơn này là COD, nên áp dụng đúng hành vi mới ở KB1, **không phải** hành vi hoàn ký quỹ của KB2/PREPAID):
- Ví driver04 và driver05 đều bị **trừ hẳn** đúng phần ký quỹ kiện mình cầm — mỗi người có bút toán `DRIVER_ESCROW_REMITTED` -500.000đ (không phải `DRIVER_ESCROW_REFUND`), `holdBalance` về 0 nhưng `balance` **không** được cộng lại. Kiểm tra `GET /api/v1/wallets/transactions/{driverX_userId}` cho cả 2 tài xế.
- Ví business01 nhận đủ 2 bút toán `COD_REMITTANCE_TO_BUSINESS` riêng biệt (+500.000đ mỗi cái, tổng +1.000.000đ) — kiểm tra `GET /api/v1/wallets/transactions/{business01_userId}`. Đây là phép thử quan trọng nhất: **trước khi gộp `codAmount`/`declaredValue` (trước 2026-09-03), business01 chỉ nhận được MỘT khoản** (COD gán cứng cho "tài xế chính" của đơn, tài xế còn lại bị bỏ sót hoàn toàn) — nếu chỉ thấy 1 bút toán thay vì 2 thì đó là dấu hiệu quay lại bug cũ.
- Phí ship của đơn vẫn chia đôi 50/50 cho driver04 và driver05 như trước (không đổi bởi lần cập nhật này) — mỗi người có 1 bút toán `GROSS_EARNING` riêng, cộng lại đúng bằng `shippingFee` của đơn.

## Kịch bản 14 — Tài xế tự báo tai nạn khi đã lấy hàng → tự điều xe khác tới đúng vị trí sự cố
Cần 1 tài xế **khác** đang `AVAILABLE` gần đó để nhận điều phối lại (vd. driver02 hoặc driver04). Cho tài xế A (vd. driver01) accept 1 đơn và hoàn tất **PICKUP** (chưa hoàn tất delivery — đơn đang `IN_TRANSIT`). Lấy `taskId` bất kỳ đã tồn tại của driver A (xem lưu ý ở mục 0 — `GET /api/v1/tasks/by-order/{orderId}` hiện đang trả rỗng do bug đồng bộ Task; dùng tạm 1 taskId cũ bất kỳ nếu có, trường này chỉ mang tính tham chiếu, không ảnh hưởng logic điều phối lại). Gọi:
```bash
curl -X POST http://localhost:8080/api/v1/incidents \
  -H "Authorization: Bearer <driverA_token>" -H "Content-Type: application/json" \
  -d '{
    "driverId": "<fleetDriverId của A, lấy chuẩn qua /api/v1/drivers/user/{userId}>",
    "taskId": "<taskId bất kỳ>",
    "vehicleId": "<vehicleId của A>",
    "incidentType": "ACCIDENT",
    "severity": "CRITICAL",
    "description": "Test: tai nạn khi đang giao hàng",
    "lat": 10.79, "lng": 106.68,
    "evidenceImages": ""
  }'
```
Kỳ vọng: log dispatcher-service `... 1 order unit(s) auto-redispatchable, 0 need manual handoff.` (không phải `0 redispatchable, 1 need manual`), có `Manifest` mới `OFFERED` cho tài xế khác — `GET /api/v1/manifests/by-order/{orderId}` thấy stop `PICKUP` mới có toạ độ **đúng bằng `lat/lng` vừa báo cáo**, `address: "Vị trí xảy ra sự cố — bàn giao từ tài xế cũ"`, còn `DELIVERY` giữ nguyên địa chỉ khách hàng gốc. Nếu bỏ `lat/lng` (hoặc gửi thiếu như app cũ), kỳ vọng ngược lại: rơi vào `dispatch.manual_intervention_required`, không có manifest mới — đây là hành vi fallback khi không có GPS, không phải lỗi.

## Kịch bản 15 — Tài xế mất tín hiệu GPS giữa đường (không tự báo cáo)
Chuỗi tự động: mất tín hiệu 60s → `NETWORK_ISSUE` (chỉ hiện ở `/admin/incidents`, **không** hiện trên tracking đơn) → im lặng tiếp 5 phút → tạo nghi vấn tai nạn + popup "Bạn có ổn không?" (`accident.check_required`) → không phản hồi trong 30s → `AccidentConfirmedEvent` → điều phối lại (chỉ tự động khi tài xế **chưa lấy hàng**; đã lấy hàng thì luôn rơi vào can thiệp tay vì nhánh này không có GPS để biết hàng đang ở đâu).

Cách test nhanh nhất: set driver BUSY qua API (`PATCH /api/v1/drivers/{id}/status`, body `{"status":"BUSY"}`, driver phải có `currentVehicleId`), gửi 1 phát GPS (`POST /api/v1/locations/update`) rồi **ngừng gửi hẳn** — không dùng nút OFFLINE trên driver-simulator để "giả lập mất sóng" (nó PATCH thẳng status xuống `OFFLINE`, tự phá điều kiện BUSY cần thiết). Muốn lặp nhanh, rút ngắn 3 timer ở mục "Cập nhật 2026-09-15" phía trên. Theo dõi `GET /api/v1/incidents?driverId=` để thấy `driverConfirmationStatus` chuyển `PENDING → CONFIRMED_ACCIDENT`.

## Kịch bản 16 — Doanh nghiệp hoàn hàng đúng lúc tài xế đang thao tác màn hình giao hàng
Hai nửa của cùng 1 race condition, cả hai đều đã fix trong phiên 2026-09-15:

**16a — Hoàn hàng huỷ trước khi tài xế kịp bấm "Giao hàng thành công"**: tài xế mở màn hình "Bằng Chứng Giao Hàng" (`ProofOfDeliveryScreen`) nhưng chưa bấm submit. Doanh nghiệp gọi API hoàn hàng (như KB6) cho đúng đơn đó. Kỳ vọng: **app tài xế tự động hiện alert "Đơn hàng đã thay đổi" và đưa về Trang Chủ** (không cần tài xế tự thoát ra như trước) — do màn hình giờ lắng nghe `manifest.updated` trực tiếp. Nếu tài xế vẫn kịp bấm submit trước khi alert kịp hiện, kỳ vọng thấy đúng thông báo này thay vì lỗi 409 chung chung.

**16b — Tài xế giao thành công đúng lúc doanh nghiệp gọi hoàn hàng** (tức đã hoàn tất DELIVERY ở dispatcher trước khi lệnh hoàn hàng của doanh nghiệp tới): hoàn tất DELIVERY stop trước (`PATCH stops/{id}/status = COMPLETED`), **ngay sau đó** gọi API hoàn hàng cho đơn này. Kỳ vọng: dispatcher-service **không** tạo `RETURN` stop nữa (log cảnh báo "... delivery already succeeded before the request arrived — ignoring stale return instruction.") — trước đây sẽ tạo ra 1 task "đi hoàn hàng" vô lý cho đơn đã giao xong. **Lưu ý còn thiếu**: phần tài chính phía order-service (hoàn escrow sai cho tài xế thay vì tất toán đúng khi trúng đúng race này) **chưa được sửa** trong phiên này — xem ghi chú tương ứng nếu cần audit thêm.

---

## Mẹo chung
- Token đăng nhập hết hạn sau ~30 phút — chạy lại `seed-test-scenarios.js` (hoặc login lại) nếu lệnh trả 401.
- Toàn bộ trạng thái đơn có thể xem nhanh qua `GET /api/v1/orders/{id}/histories`.
- Muốn ép trạng thái thủ công (không qua flow thật) dùng `PATCH /api/v1/orders/{id}/status`, body `{"status": "...", "description": "..."}` — chỉ nên dùng để gỡ kẹt lúc test, không phản ánh flow thật.
