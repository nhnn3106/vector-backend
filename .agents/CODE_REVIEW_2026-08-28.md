# Rà soát mã nguồn — 28/08/2026

Đối chiếu nhánh `develop` của cả ba repo sau đợt merge ngày 27/08 của Nhân
(`nhnn3106`) chồng lên đợt S1 (bảo mật) và S4 (tài chính) ngày 26/08.

Trạng thái git lúc rà soát: cả ba repo `develop` sạch, đồng bộ với `origin`.
HEAD: backend `344eb94`, admin-web `e43f839`, driver-app `81eaff7`.

## 0. Kết quả biên dịch và test

| Hạng mục | Kết quả |
| :--- | :--- |
| `mvn compile` — fleet / order / payment / storage / iam | sạch cả 5 |
| `tsc --noEmit` — api-gateway / dispatcher / location | sạch cả 3 |
| `tsc --noEmit` — driver-app | 34 lỗi, **toàn bộ có sẵn** (component mẫu Expo chưa dùng, `services/locationService.ts`, `store/` dùng redux chưa cài) |
| `tsc --noEmit` + `next build` — admin-web | sạch, 21/21 route |
| `jest` — api-gateway | 22/22 pass |
| `mvn test` — payment-service | 11/11 unit test pass; `PaymentServiceApplicationTests.contextLoads` lỗi vì **không có Postgres đang chạy**, không phải lỗi mã |
| `mvn test` — order-service | 4/4 unit test mới của Nhân pass; `contextLoads` lỗi cùng lý do trên |

Không có lỗi biên dịch nào. Toàn bộ vấn đề bên dưới là lỗi **thời gian chạy**
hoặc lỗi **hợp đồng giữa các service**.

## 1. Việc của Nhân đã bù được nợ S1

Nợ lớn nhất của S1 — "hai client còn gọi thẳng từng cổng 8081–8088" — nay đã
được Nhân xử lý ở phía client:

- `vector-driver-app/src/constants/config.ts`: xoá sạch `IAM_URL`, `FLEET_URL`,
  `ORDER_URL`… chỉ còn `GATEWAY_URL`. Các `walletApi` cũng bỏ đường dự phòng
  `axios.get(PAYMENT_URL…)`.
- `vector-admin-web/next.config.ts`: mọi rewrite gom về `API_GATEWAY_URL`.

Interceptor gắn token của S1 (`src/api/client.ts`, cả `apiClient` lẫn instance
`axios` mặc định) vẫn còn nguyên sau merge, chỉ thêm điều kiện
`!config.headers.Authorization` — không phá gì.

Ba chốt bảo mật của S1 kiểm lại vẫn nguyên vẹn: gateway vẫn xoá
`x-user-id`/`x-roles`/`x-internal-api-key` trước mọi thứ; 4 service Spring vẫn
có `JwtAuthenticationFilter` + `SecurityConfig`; cửa hậu
`sepay-secret-key-123` vẫn không còn trong mã.

---

## 2. Lỗi trong phần Nhân viết

**Tất cả đã được sửa trong phiên này.** Nội dung chẩn đoán giữ nguyên để Nhân
đọc lại; xem mục 3 để biết đã sửa thế nào và chỗ nào cần Nhân xác nhận lại
quyết định nghiệp vụ.

### 2.1 Đơn PREPAID bị huỷ nhưng KHÔNG hoàn tiền — nghiêm trọng, mất tiền thật `[ĐÃ SỬA]`

`order-service/.../service/impl/OrderServiceImpl.java:302`

Luồng hoàn tiền `PREPAID`/`HELD` bị chuyển vào `cancelLegacyOrder()`
(dòng 356), mà hàm đó **chỉ chạy khi `units.isEmpty()`**:

```java
if (units.isEmpty()) {
    cancelLegacyOrder(order, cancelUnitIds, returnUnitIds);   // ← có refund
    ...
} else {
    for (ShipmentUnit unit : units) { ... }                    // ← không có refund
    order.setStatus(deriveCancellationStatus(units));
}
```

Nhưng `createShipmentUnits(order)` chạy trên **mọi** đơn tạo qua API
(`OrderServiceImpl.java:104`), nên đơn thật luôn có shipment unit. Hệ quả: đơn
trả trước bị huỷ thì tiền vẫn bị giữ (`paymentStatus` kẹt ở `HELD`), không có
lệnh gọi `/api/v1/payments/release?action=REFUND` nào được phát.

Trước đợt merge, refund chạy cho mọi lần huỷ. Đây là bước lùi.

Hướng sửa: tách phần refund ra khỏi `cancelLegacyOrder` thành một bước riêng
chạy sau khi đã chốt trạng thái, cho cả hai nhánh. Nếu chỉ một phần đơn bị huỷ
thì phải quyết định hoàn theo tỷ lệ hay hoàn toàn bộ — cần chốt nghiệp vụ.

### 2.2 Trang KYC của admin gọi vào ngõ cụt 404 `[ĐÃ SỬA]`

`vector-admin-web/next.config.ts` (rewrite `/api/v1/admin/kyc/:path*` bị xoá) +
`api-gateway/src/middleware/proxy.middleware.ts:24`

`iamProxy` **không có `pathRewrite`**, trong khi IAM khai báo
`@RequestMapping("/v1/admin/kyc")` và `@RequestMapping("/v1/auth")`. Đường đi
hiện tại:

```
admin-web  /api/v1/admin/kyc/drivers
  → next rewrite bắt vào /api/:path*  → gateway /api/v1/admin/kyc/drivers
  → iamProxy (không rewrite)          → IAM   /api/v1/admin/kyc/drivers → 404
```

Trước đây `next.config.ts` có rewrite riêng trỏ thẳng IAM:8081 nên chạy được.
Rewrite đó bị bỏ khi gom hết về gateway, nhưng gateway chưa cắt tiền tố `/api`.

Cùng gốc rễ này còn làm `/api/v1/auth/*` qua gateway trả 404 — Nhân đã né bằng
cách cho `driver-simulator` gọi `/v1/auth/login` và cho `next.config.ts` rewrite
`/api/v1/auth/:path*` → `${gateway}/v1/auth/:path*`. Đó là vá ở hai chỗ gọi chứ
không phải sửa gốc.

Hướng sửa gốc (một dòng): thêm `pathRewrite: { '^/api/v1': '/v1' }` vào
`iamProxy`, đúng như `storageProxy` đang làm. Sau đó bỏ được hai chỗ vá trên.

### 2.3 Trang lịch sử đơn của doanh nghiệp gọi API không kèm token `[ĐÃ SỬA]`

`vector-admin-web/src/app/dashboard/history/page.tsx:116`

```ts
const response = await fetch(`/api/v1/orders/${orderId}`);
```

Không có `Authorization`, mà `order-service` đã bật xác thực từ S1 → 401. Vòng
`setInterval` 10 giây bên dưới nên trang sẽ bắn 401 liên tục và panel chi tiết
đơn không bao giờ cập nhật.

Đây là chỗ **thứ tám** cùng kiểu; bảy chỗ kia đã chuyển sang
`src/lib/authFetch.ts` ở S1. Sửa: đổi `fetch` → `authFetch`, import từ
`@/lib/authFetch`.

### 2.4 `cancelWholeOrder` / `returnWholeOrder` luôn bằng `false` `[ĐÃ SỬA]`

`order-service/.../OrderServiceImpl.java:297`

Hai cờ này khởi tạo `false` và **chỉ được gán lại trong nhánh legacy**. Nhánh
đơn có shipment unit luôn phát sự kiện với `cancelWholeOrder=false`.

Phía nhận, `dispatcher-service/.../dispatch.service.ts:415`
(`stopMatchesInstruction`) khi cờ `false` thì đối chiếu theo
`stop.shipmentUnitIds`. Trường hợp thường thì chạy đúng, vì
`buildStopSnapshots` (dòng ~881) có gắn unit id vào stop. Nhưng nếu stop được
tạo với `shipmentUnitIds: []` — xảy ra khi bản chiếu đơn trong dispatcher không
có `shipmentUnitId`, ví dụ dữ liệu seed hoặc đơn cũ — thì **không stop nào khớp
và lệnh huỷ bị bỏ qua trong im lặng**: đơn ở order-service thành `CANCELED`
nhưng tài xế vẫn thấy điểm dừng đó trên lộ trình.

Sửa: tính `cancelWholeOrder = cancelUnitIds.size() == units.size()` (tương tự
cho return), hoặc bỏ hẳn hai cờ và bắt dispatcher đối chiếu cả theo `orderId`.

### 2.5 `applyOrderCancellation` quét toàn bộ manifest mỗi lần huỷ đơn `[ĐÃ SỬA]`

`dispatcher-service/.../dispatch.service.ts:274`

```ts
const manifests = await this.manifestRepo.find({ relations: { stops: true } });
```

Nạp **mọi** manifest kèm mọi stop rồi mới lọc trong bộ nhớ. Với dữ liệu demo thì
không thấy, nhưng đây là quét toàn bảng cho một sự kiện lẽ ra chỉ chạm vào một
đơn. Nên lọc ngay ở truy vấn theo `status IN ('OFFERED','ASSIGNED','IN_PROGRESS')`
và theo `stops.orderId = :orderId`.

### 2.6 Hợp đồng trạng thái lấy hàng đã đổi, tài liệu chưa đổi theo `[ĐÃ SỬA]`

`order-service/.../listener/FleetEventListener.java:288`

`mapTaskStatusToOrderStatus` đổi ngữ nghĩa điểm lấy:

| Sự kiện tại điểm lấy | Trước | Sau |
| :--- | :--- | :--- |
| `ARRIVED` | `PICKED_UP` | `PICKING_UP` |
| `SUCCESS` | `IN_TRANSIT` | `PICKED_UP` |

Cách mới hợp lý hơn (đến nơi thì vẫn đang lấy hàng; giao xong hàng lấy mới là đã
lấy). Nhưng `.agents/PROJECT_PROGRESS_AND_FLOWS.md` mục 2.4 vẫn ghi theo cách
cũ, và mọi UI timeline đang bám theo tài liệu đó. **Phải chốt một cách rồi sửa
tài liệu**, không để hai nguồn nói khác nhau.

### 2.7 Trang đăng ký doanh nghiệp xin presigned URL vào endpoint không tồn tại `[ĐÃ SỬA]`

`vector-admin-web/src/app/(auth)/register-business/page.tsx:107`

Gọi `${apiBaseUrl}/v1/upload/presigned-url` → `/api/v1/upload/presigned-url`.
`storage-service/.../UploadController.java` không có mapping nào tên đó — bản
thật là `/v1/upload/enterprise/business-license/presigned-url`. Chỗ này 404 từ
trước khi S1 bật xác thực, nay còn thêm rào 401 vì `/api/v1/upload` không nằm
trong danh sách đường công khai của gateway.

Cần quyết định nghiệp vụ trước khi sửa: đăng ký là luồng **chưa đăng nhập**, nên
muốn tải giấy phép lên trong bước đăng ký thì phải mở một endpoint công khai
riêng cho tài liệu đăng ký (ép sẵn tiền tố key, giới hạn content-type), chứ
không mở cả `/v1/upload`. Cách khác an toàn hơn: đăng ký trước, lấy token, rồi
mới tải giấy phép.

### 2.9 `driver-simulator` đọc danh sách tài xế không kèm token — chặn bước 4 của demo `[ĐÃ SỬA]`

`vector-backend/driver-simulator/index.js:151` (`fetchDrivers`) và `:207`
(`syncFleetDriverStatuses`)

Phát hiện ở phiên nghiệm thu chiều 28/08, khi soát trước lúc dựng `docker compose`.

```js
const res = await fetch(`${API_GATEWAY_URL}/api/v1/drivers`);   // không có Authorization
```

`/api/v1/drivers` không nằm trong `PUBLIC_PREFIXES` của gateway
(`auth.middleware.ts:37`), nên từ khi S1 bật xác thực, hai lời gọi này trả **401**.
Hệ quả dây chuyền: `fetchDrivers` đẩy cả 5 tài khoản vào `missingAccounts`,
`drivers` rỗng, không có socket vị trí/điều phối nào được nối, và **không chọn
được tài xế nào để nhận offer** — tức bước 4 của kịch bản demo
(`DEMO_RUNBOOK.md` mục 4) không diễn được nếu dùng simulator.

Đáng chú ý là chính file này đã làm đúng ở mọi chỗ khác: `PATCH /api/v1/drivers/:id/status`
và các action dispatcher đều lấy token từ `driverAccessTokensByEmail`, có cả
nhánh đăng nhập lại khi gặp 401. Chỉ hai chỗ **đọc** danh sách là bỏ sót.

Lỗi này chỉ lộ ra khi cổng nội bộ đã đóng — trước 28/08 nó vẫn có thể im lặng đi
vòng nếu ai đó trỏ `API_GATEWAY_URL` sang `8082`.

### 2.10 Dispatcher gọi fleet không kèm khoá nội bộ — chết bước 3 và 4 của demo `[ĐÃ SỬA]`

`dispatcher-service/src/dispatch/dispatch.gateway.ts:196` (`resolveDriver`, bắt tay socket)
`dispatcher-service/src/dispatch/driver-auth.guard.ts:83` (`resolveDriver`, guard HTTP)

Phát hiện lúc chạy thật: simulator nối được nhưng bị đá ra với
`Unauthorized dispatch socket connection.` cho cả 5 tài xế.

Cả hai chỗ đều gọi `GET {fleet}/api/v1/drivers/user/{userId}` mà **không gắn
header nào** — không JWT, không `X-Internal-Api-Key`. Từ S1 fleet-service đòi
xác thực, nên lời gọi luôn trả 401. Đo trong container dispatcher:

```
fetch(fleet/api/v1/drivers/user/test-id)                        -> 401
fetch(..., headers: { 'X-Internal-Api-Key': INTERNAL_API_KEY }) -> 400  (400 vì id giả, tức đã qua xác thực)
```

Hệ quả: `resolveDriver` ném lỗi → khối `catch` nuốt nguyên nhân thật và trả về
`Unauthorized dispatch socket connection.`, nên đọc log không thấy được gốc rễ.
Không tài xế nào bắt tay được socket điều phối, và `DriverAuthGuard` che **6
endpoint** của `dispatch.controller` (gồm nhận/từ chối offer) nên đường HTTP
cũng chết theo. Tức là bước 3 (điều phối) và bước 4 (tài xế nhận chuyến) của
kịch bản demo đều không diễn được.

Đáng chú ý: `location-service/.../location.gateway.ts:204` gọi **đúng cùng một
endpoint** và có gắn `X-Internal-Api-Key`; `dispatch.service.ts` cũng có sẵn hàm
gắn khoá. Chỉ hai chỗ này bị bỏ sót.

### 2.8 Hai điểm nới lỏng nên biết

- `vector-admin-web/src/app/dashboard/layout.tsx`: cổng doanh nghiệp nay cho cả
  `SUPER_ADMIN` và `DISPATCHER` vào, không chỉ `BUSINESS`. Tiện để demo, nhưng
  là nới quyền so với thiết kế S1.
- `location-service/src/location/location.controller.ts:35`: endpoint mới
  `GET /api/v1/locations/drivers/:driverId` trả toạ độ hiện tại của **bất kỳ**
  tài xế nào, không kiểm chủ sở hữu. Qua gateway thì ít nhất phải có token hợp
  lệ, nhưng bản thân location-service không tự kiểm JWT trên đường HTTP (chỉ
  socket mới kiểm) — nên chừng nào cổng 8085 còn mở thì ai chạm được vào cổng đó
  là đọc được vị trí toàn đội xe.

---

## 3. Đã sửa trong phiên này

### 3.1 Rewrite ví/thanh toán còn đi vòng qua mặt gateway *(mã của Thịnh)*

`vector-admin-web/next.config.ts` — bỏ hai rewrite còn trỏ thẳng
`PAYMENT_SERVICE_URL` (`localhost:8084`) cho `/api/v1/wallets/*` và
`/api/v1/payments/*`. Chúng là tàn dư của S4, viết khi admin-web còn gọi thẳng
từng service. Gateway đã định tuyến cả hai tiền tố sang payment-service
(`proxy.middleware.ts`, nhánh `includes('/wallets') || includes('/payments')`),
nên rewrite catch-all `/api/:path*` là đủ. Giữ lại chúng nghĩa là chừa một đường
vòng qua mặt gateway, và sẽ gãy đúng lúc đóng ánh xạ cổng nội bộ.

### 3.2 Hoàn tiền đơn PREPAID *(mục 2.1)*

`order-service/.../OrderServiceImpl.java` — tách khối hoàn tiền ra khỏi
`cancelLegacyOrder` thành `refundPrepaidHold(Order)`, gọi **sau** khi hai nhánh
đã chốt trạng thái nên đơn có shipment unit cũng được hoàn.

Quy tắc nghiệp vụ đã chọn, cần Nhân xác nhận: **chỉ hoàn khi cả đơn bị huỷ
trước lúc lấy hàng** (`order.getStatus() == CANCELED`). Đơn chuyển `RETURNING`
nghĩa là hàng đã lên xe, chuyến đã phát sinh chi phí — phần tiền giữ để đối
soát tay chứ không tự trả lại. Bản trước merge không phân biệt hai trường hợp
này vì chưa có khái niệm `RETURNING`.

`refundPrepaidHold` an toàn khi gọi lại: chỉ đơn còn `PREPAID`/`HELD` mới đi vào
thân hàm.

Thêm 2 test ở `OrderServiceImplCancellationTest`:
`refundsAPrepaidHoldWhenTheWholeOrderIsCancelledBeforePickup` và
`keepsThePrepaidHoldWhenGoodsAreAlreadyOnTheVehicle`.

### 3.3 Gateway cắt tiền tố `/api` cho IAM *(mục 2.2)*

`api-gateway/src/middleware/proxy.middleware.ts` — thêm
`pathRewrite: { '^/api/v1': '/v1' }` vào `iamProxy`, giống `storageProxy`.
`/api/v1/admin/kyc/*` và `/api/v1/auth/*` nay tới đúng controller của IAM.

Hai đường vá tạm vẫn để nguyên vì chúng không gãy: `driver-simulator` và rewrite
`/api/v1/auth/:path*` của `next.config.ts` đều gọi `/v1/auth/...`, mà chuỗi đó
không khớp `^/api/v1` nên đi thẳng. Driver app cũng gọi `/v1/auth/*`.

### 3.4 Poll chi tiết đơn thiếu token *(mục 2.3)*

`vector-admin-web/src/app/dashboard/history/page.tsx:116` — `fetch` → `authFetch`
(import đã có sẵn trong file).

### 3.5 Cờ "huỷ cả đơn" *(mục 2.4)*

`OrderServiceImpl.cancelOrder` nay tính:

```java
cancelWholeOrder = !cancelUnitIds.isEmpty() && cancelUnitIds.size() == units.size();
returnWholeOrder = !returnUnitIds.isEmpty() && returnUnitIds.size() == units.size();
```

Huỷ cả đơn thì dispatcher đối chiếu theo `orderId`, không phụ thuộc vào việc stop
có mang `shipmentUnitIds` hay không. Huỷ một phần vẫn đối chiếu theo unit id —
đúng, vì không được huỷ nguyên điểm dừng khi chỉ một phần kiện bị huỷ. Kiện đã
`DELIVERED` không rơi vào danh sách nào nên cờ tự động là `false`.

Thêm 2 test: `flagsAWholeOrderCancellationSoDispatcherCanMatchByOrderId` và
`doesNotFlagAWholeOrderCancellationWhenOneUnitIsAlreadyDelivered`.

### 3.6 Truy vấn manifest khi huỷ đơn *(mục 2.5)*

`dispatch.service.applyOrderCancellation` đổi từ nạp cả bảng sang hai bước: tìm
`manifestId` của các stop thuộc đơn đó, rồi nạp lại đúng những manifest ấy ở
trạng thái `OFFERED`/`ASSIGNED`/`IN_PROGRESS`, **kèm đầy đủ stop** — phần đánh
lại `sequenceOrder` và tính trạng thái manifest cần thấy hết stop chứ không chỉ
các stop khớp. Không có đơn nào dính thì thoát sớm.

### 3.7 Tài liệu ánh xạ trạng thái *(mục 2.6)*

Giữ mã của Nhân (đúng hơn), sửa tài liệu. `PROJECT_PROGRESS_AND_FLOWS.md` mục 2.4
nay có bảng ánh xạ đầy đủ ba loại điểm dừng `PICKUP`/`DELIVERY`/`RETURN`, kèm ghi
chú cách hiểu cũ đã bỏ. **Nhân xác nhận lại giúp** nếu có UI nào còn bám cách cũ.

### 3.8 Tải giấy phép lúc đăng ký *(mục 2.7)*

Thêm `GET /v1/upload/registration/business-license/presigned-url` ở
storage-service — endpoint **public** duy nhất của service, vì người đăng ký
chưa có tài khoản nên không thể có token. Bề mặt bị siết:

- thư mục cố định `registration/business-licenses`, không nhận `userId` từ client
- chỉ nhận `image/jpeg|jpg|png|webp` và `application/pdf`, sai thì 400
- URL ký hết hạn sau 10 phút (đã có sẵn)

Mở đúng một nhánh ở cả hai lớp: `SecurityConfig.PUBLIC_PATHS` của storage và
`AuthMiddleware.PUBLIC_PREFIXES` của gateway. **Không** mở `/v1/upload/**` — các
nhánh còn lại nhận `driverId` từ client và bắt buộc có token. Có 3 test ở
`auth.middleware.spec.ts` khoá lại điều này.

Rủi ro còn lại: người lạ xin được URL để đẩy tệp rác lên S3. Chấp nhận trong
phạm vi đồ án; muốn siết thì rate limit theo IP ở gateway, hoặc đổi luồng thành
đăng ký trước rồi tải giấy phép bằng token (cần thêm endpoint gắn URL vào hồ sơ).

Phía admin-web: `register-business` gọi đúng đường mới và chặn sẵn loại tệp
không hợp lệ để người dùng thấy lý do thay vì nhận 400 trống không.

### 3.9 Token cho hai lời gọi đọc tài xế của simulator *(mục 2.9)*

`driver-simulator/index.js` — gộp hai lời gọi vào một hàm `fetchFleetDrivers()`
gắn `Authorization: Bearer` lấy từ `driverAccessTokensByEmail` (phiên nào cũng
được, đây là lời gọi đọc danh sách chung chứ không phải thao tác của một tài xế
cụ thể), kèm nhánh đăng nhập lại và thử lần hai khi gặp 401 — giống hệt cách
`POST /api/drivers/:id/status` đang làm, để token hết hạn giữa buổi demo không
làm rỗng danh sách.

> **Nhân đọc lại giúp.** Sửa thẳng thay vì chờ xác nhận vì nó chặn cứng bước 4
> của buổi báo cáo tuần 31/08 và phạm vi chỉ là hai dòng đọc dữ liệu, không đụng
> tới nghiệp vụ. Nếu có lý do cố ý để hai lời gọi đó ẩn danh thì báo lại.

### 3.10 Khoá nội bộ cho hai lời gọi fleet của dispatcher *(mục 2.10)*

Thêm `headers: internalApiKey ? { 'X-Internal-Api-Key': internalApiKey } : {}`
vào cả hai `resolveDriver`, chép đúng khuôn `location.gateway.ts` đang dùng
(giữ nguyên nhánh không có khoá thì gửi rỗng, để hành vi khi thiếu biến môi
trường không đổi). `tsc --noEmit` sạch.

Sau khi build lại dispatcher, simulator nối được cả 5 tài xế trên **cả hai**
socket, không còn lỗi:

```
Resolved 5/5 seeded mock drivers from fleet-service
Location socket connected for Vector Driver 01..05
Dispatch socket connected for Vector Driver 01..05
```

> **Nhân đọc lại giúp.** Sửa thẳng vì đây là lỗi chặn cứng buổi báo cáo và bản
> sửa chỉ là chép lại khuôn đã có sẵn trong cùng codebase, không đổi nghiệp vụ.
> Đề nghị thêm: khối `catch` ở `dispatch.gateway.ts:50` nên log nguyên nhân
> thật trước khi trả thông báo chung, nếu không lần sau lại mất một giờ để tìm.

### Kiểm chứng sau khi sửa

- `mvn test -Dtest=OrderServiceImplCancellationTest` — 6/6 pass
- `mvn compile` — fleet / order / payment / storage sạch
- api-gateway `tsc --noEmit` sạch, `jest` 26/26 pass
- dispatcher-service `tsc --noEmit` sạch
- admin-web `next build` sạch

---

## 4. Nợ S1 — đã đóng

Ánh xạ cổng 8081–8089 trong `docker-compose.yml` **đã đóng**. Sau đợt 27/08 của
Nhân cộng với mục 3 ở trên, phía client hết lý do cần chúng:

- driver-app: chỉ còn `GATEWAY_URL`
- admin-web: mọi rewrite về gateway
- driver-simulator: đã dùng `API_GATEWAY_URL`

Còn ra host: `api-gateway` 8080, cùng redis và rabbitmq (hạ tầng dev). Các khối
`ports` của service nội bộ được **comment lại chứ không xoá**, kèm ghi chú ở đầu
`docker-compose.yml`: ai cần gọi thẳng một service khi debug — chủ yếu là trang
swagger, thứ gateway không định tuyến tới — thì bỏ comment trong bản local, đừng
commit.

Dọn kèm: `fleet-service/config/WebMvcConfig` còn cho phép origin
`http://localhost:8090`, là cổng cũ của driver-simulator (nay 9091). Đã sửa và
ghi rõ danh sách này chỉ còn tác dụng khi chạy fleet-service lẻ ngoài docker.

### Chưa kiểm được ở phiên này

Toàn bộ xác minh dừng ở mức biên dịch và unit test. Chưa dựng
`docker compose up` để chạy thật, nên ba thứ sau cần kiểm khi có môi trường:

1. `/api/v1/admin/kyc/*` qua gateway trả đúng dữ liệu (mục 3.3).
2. Tải giấy phép lúc đăng ký doanh nghiệp đi trót lọt lên S3 (mục 3.8).
3. Không có client nào còn ngầm gọi cổng 8081–8089 — đóng cổng xong thì lỗi này
   hiện ra ngay ở lần chạy đầu.
