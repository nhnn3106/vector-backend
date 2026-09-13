# Tình hình tiến độ và luồng nghiệp vụ dự án Vector (Backend)

Tài liệu này lưu trữ và đối soát tiến độ triển khai các luồng nghiệp vụ cốt lõi trong hệ thống `vector-backend`.

## Bổ sung — xác nhận đến điểm dừng bằng server-side geofence (13/09/2026)

- Nguồn quyết định vận hành là `ManifestStop` của Dispatcher. Driver App chỉ gọi `PATCH /api/v1/manifests/stops/{stopId}/status` với trạng thái và metadata; không gửi tọa độ hay khoảng cách để quyết định `ARRIVED`.
- `DriverAuthGuard` xác minh JWT và ánh xạ `sub` sang Fleet driver; `assertStopOwner` chạy trước lời gọi Location. Dispatcher chỉ kiểm tra geofence khi trạng thái đích là `ARRIVED`.
- Dispatcher gọi `GET /api/v1/locations/internal/drivers/{driverId}` trong mạng nội bộ với `X-Internal-Api-Key`. Endpoint Location tự kiểm tra key; Gateway xóa key giả do client gửi. GPS thiếu, sai driver, sai tọa độ, lỗi/timeout Location hoặc cũ quá `ARRIVAL_GPS_MAX_AGE_SECONDS` đều fail-closed.
- Khoảng cách Haversine được tính server-side theo mét và chỉ chấp nhận `distanceMeters <= allowedRadiusMeters`. Mặc định: pickup 150m; delivery/return 100m; cấu hình bằng `ARRIVAL_GEOFENCE_*`, `ARRIVAL_GPS_MAX_AGE_SECONDS`, `ARRIVAL_LOCATION_TIMEOUT_MS` trong `.env` gốc/Compose.
- Ghi `ARRIVED` dùng conditional update theo `stopId + previousStatus`; request trùng thấy stop đã ARRIVED là idempotent, không phát event/history trùng. `task.status.changed` hiện có được phát sau DB update thành công; không có event, migration, hay Gateway route mới.
- ETA không đổi thuật toán: `ManifestStop.updatedAt` vẫn nằm trong cache fingerprint nên trạng thái ARRIVED tự làm cache countdown cũ mất hiệu lực và `actualArrivalAt` hiển thị đúng timestamp arrival.
- Endpoint Fleet task legacy bị từ chối nếu yêu cầu `ARRIVED`, để không bypass luồng ManifestStop đã xác minh geofence. Đây không phải admin override; admin override vẫn là backlog riêng có audit contract.

### Nghiệm thu runtime (13/09/2026)

- `docker compose up -d --build` chạy đủ **14/14** container `healthy` (Redis, RabbitMQ, 11 service và OSRM); smoke đi qua `api-gateway:8080` với dữ liệu demo thật.
- GPS ở điểm dừng cho `ARRIVED` thành công (`200`); GPS ngoài bán kính trả `409 OUTSIDE_ARRIVAL_GEOFENCE`; bản ghi Redis GEO có `last_seen` hơn 60 giây trả `409 DRIVER_LOCATION_STALE`; xóa GEO/heartbeat trả `409 DRIVER_LOCATION_UNAVAILABLE` (fail-closed).
- JWT của tài xế khác trả `403 This manifest belongs to another driver` trước khi có log `arrival_geofence_decision`; Location internal endpoint trả `401` cho cả thiếu key và key sai. Không ghi nhận đường client nào có thể đưa `X-Internal-Api-Key` qua Gateway.
- Hai `ARRIVED` đồng thời cùng nhận `200` theo idempotency, nhưng log Dispatcher chỉ có **một** `task.status.changed` với `Status: ARRIVED` cho order smoke. Wallet không token qua Gateway trả `401`.
- Tạo một Fleet task legacy thật rồi gọi `PATCH /api/v1/tasks/{id}/status` với `ARRIVED`: trả `409`, thông báo bắt buộc dùng manifest-stop endpoint; task vẫn `ASSIGNED`.
- Chưa có Android SDK/ADB hoặc emulator trên máy nghiệm thu, nên chưa thể xác nhận trực quan thông báo Driver App trên thiết bị. Code path hiện chỉ cập nhật UI sau `await updateStopStatus` thành công; cần chạy lại phần này trên thiết bị/emulator trước demo.

## 1. Đăng ký và KYC
### Tài xế (Drivers)
- **Tiến độ**: Đã triển khai.
- **Chi tiết**: `iam-service` đã có module xác minh danh tính (KYC) cho tài xế. Admin có API (`/v1/admin/kyc/drivers`) để xem và duyệt hồ sơ (`verifyDriver`). Bước đăng ký tài xế bao gồm việc nộp giấy phép, sau đó hệ thống sẽ chuyển sang trạng thái chờ duyệt (Pending KYC) để Admin xử lý.

### Doanh nghiệp (Enterprises)
- **Tiến độ**: Đã triển khai.
- **Chi tiết**: `iam-service` có API đăng ký tài khoản dành riêng cho doanh nghiệp (`/v1/auth/register-enterprise`), yêu cầu các thông tin pháp lý như `companyLegalName`. Tương tự tài xế, tài khoản doanh nghiệp cũng được đưa vào hệ thống duyệt KYC của Admin (`verifyEnterprise`) trước khi được cấp phép hoạt động.

## 2. Tiến trình Đặt xe của Doanh nghiệp
Luồng từ lúc khai báo đến khi giao hàng thành công đã được liên kết thông qua nhiều microservices:

1. **Khởi tạo và Báo giá**: 
   - `order-service` cung cấp API tạo đơn (`POST /api/v1/orders`) và lấy báo giá (`POST /api/v1/orders/quote`).
2. **Thanh toán**: 
   - Tích hợp `payment-service` với Ví (Wallet) và Webhook (Sepay).
3. **Tìm kiếm tài xế (Dispatching)**: 
    - Xử lý bởi `dispatcher-service`. Hệ thống gom các đơn `CREATED` theo cụm điểm lấy: mỗi cụm có bán kính mặc định 3 km (`DISPATCH_PICKUP_CLUSTER_RADIUS_KM`) và tâm quét là centroid của các điểm lấy trong cụm. Các cụm được lập kế hoạch tuần tự để xe/tài xế đã được giữ cho cụm trước không thể bị offer ở cụm sau. Đây là phân vùng động theo batch, chưa phải ô lưới H3/geohash cố định. Mỗi cụm chỉ lấy xe `ACTIVE` gắn đúng tài xế Fleet `AVAILABLE` hoặc tuyến `BUSY` hợp lệ cho add-on. Danh sách này được giao với Redis GEO từ `location-service`: GPS phải còn heartbeat dưới 60 giây và nằm trong bán kính đang quét; thiếu hoặc cũ GPS bị loại, không bao giờ được gán tọa độ điểm lấy mặc định. Sau đó Dispatcher gọi AI (`ai-routing-service` qua mô hình VRP) để tối ưu lộ trình thành các chuyến xe (`Manifests`).
   - Dispatcher publishes `driver.assigned` for the Order projection and `manifest.created` as the sole Fleet task-creation contract. Fleet creates the complete pickup/delivery task set idempotently from the manifest snapshot.
    - An initial manifest offer is durable: `offer_expires_at` is checked every 5 seconds. `OFFERED`, `ASSIGNED`, and `IN_PROGRESS` reserve one Fleet driver and vehicle exclusively, preventing a second initial offer. On acceptance Dispatcher synchronizes that driver to `BUSY`; after all stops finish it synchronizes back to `AVAILABLE`. Reject or timeout cancels only its pending stops and immediately re-runs routing while excluding the previous Fleet driver and vehicle. After three re-dispatch attempts (four offers in total), the chain is marked `RETRY_EXHAUSTED` and emitted as a manual-intervention alert rather than looping forever.
    - Fleet cargo dimensions are stored in centimetres and payload in kilograms. Dispatcher converts cm to metres/m³ at the AI Routing boundary, so capacity and 3D checks use the same `kg`/`m³` contract as order shipment units.
   - Add-on routing for an active freelancer manifest is stored as a durable proposal. The current route is kept unchanged until the driver accepts; reject/expiry releases only the newly proposed orders for re-dispatch.
4. **Tiến trình giao hàng**: 
   - Các trạng thái của đơn hàng được triển khai theo chuỗi: `CREATED` -> `ASSIGNED` -> `PICKING_UP` -> `PICKED_UP` -> `IN_TRANSIT` -> `DELIVERED`.
   - Khi tài xế chấp nhận manifest, dispatcher tự chuyển các điểm lấy của các đơn vừa nhận thành `IN_PROGRESS` và phát `task.status.changed`; order-service chuyển đơn thành `PICKING_UP`.
   - **Ánh xạ trạng thái task → đơn** (nguồn sự thật: `order-service/.../listener/FleetEventListener.mapTaskStatusToOrderStatus`, cập nhật 27/08/2026):

     | Trạng thái task | Điểm lấy (`PICKUP`) | Điểm giao (`DELIVERY`) | Điểm trả hàng (`RETURN`) |
     | :--- | :--- | :--- | :--- |
     | `EN_ROUTE`, `IN_PROGRESS` | `PICKING_UP` | `IN_TRANSIT` | `RETURNING` |
     | `ARRIVED` | `PICKING_UP` | `IN_TRANSIT` | `RETURNING` |
     | `SUCCESS`, `COMPLETED` | `PICKED_UP` | `DELIVERED` | `CANCELED` |
     | `FAILED` | `DELAYED` | `DELAYED` | `DELAYED` |
     | `CANCELLED` / `CANCELED` | `CANCELED` | `CANCELED` | `CANCELED` |

     Trước 27/08, `ARRIVED` tại điểm lấy đẩy đơn thẳng sang `PICKED_UP` và `SUCCESS` đẩy sang `IN_TRANSIT`. Cách hiện tại đúng hơn: đến nơi thì vẫn đang lấy hàng, giao xong hàng lấy mới là đã lấy, và `IN_TRANSIT` bắt đầu khi tài xế lên đường tới điểm giao.
   - Sau khi tải evidence, tài xế xác nhận bàn giao (`SUCCESS`). URL ảnh và ghi chú evidence được lưu ở `manifest_stops`, sau đó snapshot vào `order_histories` cùng event chuyển trạng thái; không chỉ nằm trong bộ nhớ mobile hoặc log.
   - **Huỷ đơn và trả hàng**: `POST /api/v1/orders/{id}/cancel` duyệt từng shipment unit — kiện chưa lấy thì `CANCELED`, kiện đã lên xe thì `RETURNING`, kiện đã giao thì giữ nguyên. Đơn phát `order.cancellation.requested`; dispatcher huỷ các điểm dừng tương ứng và chèn một điểm `RETURN` về đúng địa chỉ lấy hàng. Tiền giữ của đơn `PREPAID` chỉ được hoàn khi **cả đơn** bị huỷ trước lúc lấy hàng; đơn chuyển `RETURNING` thì phần tiền đó để đối soát tay vì chuyến đã phát sinh chi phí.

## 3. Theo dõi tiến trình (Processing)
- **Tiến độ**: Đã có hệ thống lưu vết lịch sử (Timeline).
- **Chi tiết**: API `GET /api/v1/orders/{id}/histories` trong `order-service` trả về lịch sử thay đổi trạng thái của đơn hàng (`OrderHistoryResponse`). Frontend có thể sử dụng API này để render thanh timeline một cách trực quan, giúp doanh nghiệp và người dùng theo dõi toàn bộ quá trình xử lý đơn.

## 4. Quỹ (Ví) Tài xế & Thanh toán
Hệ thống xử lý thanh toán qua `payment-service` kết hợp thực thể `Wallet` và `Transaction`.

### Luồng nghiệp vụ COD vs Banking
* **Thanh toán BANKING (Ví Hệ Thống)**:
  - Khi doanh nghiệp chọn `paymentMethod = "BANKING"` hoặc `"WALLET"`.
  - Cước phí vận chuyển bị trừ trực tiếp từ Ví của doanh nghiệp (`PaymentService.processOrderPayment`).
  - Nạp tiền tự động qua Sepay. Trừ tiền thành công, trạng thái thanh toán chuyển thành `PAID` và đơn bắt đầu được điều phối.

* **Thanh toán COD (Tiền mặt / Thu hộ)** — *đổi thiết kế 03/09/2026, commit `877182a`*:
  - Doanh nghiệp chọn `paymentMethod = "COD"`; **không còn khai `codAmount` riêng** — số tiền thu hộ chính là tổng `declaredValue` của các kiện hàng (hai khái niệm đã gộp làm một). Trạng thái thanh toán của đơn là `UNPAID`.
  - Tài xế thu tiền mặt từ người nhận cuối (cước phí + `declaredValue`).
  - **Ký quỹ tài xế**: khi tài xế nhận đơn COD, hệ thống giữ một khoản ký quỹ (`holdBalance`) đúng bằng `declaredValue` của phần kiện mình phụ trách (`WalletService.holdDriverEscrow`). Đơn nhiều tài xế được chia ký quỹ theo đúng phần `declaredValue` của từng người — trước đây cộng 100% cho một tài xế "chính", có thể sai người.
  - **Đối soát khi `DELIVERED`**: khoản ký quỹ `holdBalance` được **chuyển thẳng vào Ví doanh nghiệp** (bút toán `COD_REMITTANCE_TO_BUSINESS`), vì tài xế đã cầm tiền mặt của khách. Nguồn sự thật: `OrderDeliveredEventListener` → `WalletService.settleOrderDelivery` → `remitEscrowToBusiness`; an toàn khi gọi trùng (redeliver). Đơn không-COD (prepaid) thì escrow hoàn về ví tài xế (`refundDriverEscrow`).
  - **⚠️ Đã GỠ BỎ (03/09)**: toàn bộ hệ thống nợ COD của tài xế — các trường `codHoldingBalance`/`codLimit`/`isCodLocked` trên `Wallet`, luồng QR/webhook nộp COD, và cổng chặn điều phối theo COD. Tài xế **không còn** bị ghi công nợ âm hay phải tự chuyển khoản nộp lại tiền hàng.
  - **Bảo vệ chủ ví (05/09)**: khi tạo đơn, order-service gọi IAM với Bearer token gốc để xác minh `enterpriseId → userId` và chỉ lưu khi `customerId` đúng bằng IAM user ID chủ doanh nghiệp. Nhờ đó `OrderDeliveredEvent.businessUserId` cho COD không thể là null hoặc bị client thay bằng ID khác. Đơn lịch sử COD thiếu chủ ví không tự đoán lại; order-service không phát settlement event cho chúng và ghi lỗi để đối soát/chỉnh dữ liệu có kiểm toán rồi replay an toàn.

## 5. Xác thực và phân quyền
- **Tiến độ**: Đã triển khai (26/08/2026). Chi tiết đầy đủ ở `.agents/AGENT_HANDOVER.md`.
- **Mô hình**: `api-gateway` xác minh chữ ký JWT rồi truyền danh tính xuống qua `X-User-Id` / `X-Roles`; đồng thời `fleet-service`, `order-service`, `payment-service`, `storage-service` mỗi service có một `JwtAuthenticationFilter` riêng tự kiểm chữ ký. Gateway **xoá** `x-user-id`, `x-roles`, `x-internal-api-key` khỏi mọi request từ ngoài vào trước khi xử lý.
- **Lời gọi service-to-service**: dùng header `X-Internal-Api-Key` với giá trị `INTERNAL_API_KEY` dùng chung. Áp dụng cho dispatcher → fleet/order/location, location → fleet, order → payment, payment → fleet/dispatcher.
- **WebSocket**: `location-service` và `dispatcher-service` xác thực ngay ở bước bắt tay. Toạ độ tài xế phát theo phòng `driver:{id}` thay vì broadcast toàn hệ thống; tài xế chỉ ghi được toạ độ của chính mình.
- **Cổng nội bộ (28/08/2026)**: ánh xạ 8081–8089 trong `docker-compose.yml` đã đóng, chỉ còn `api-gateway` 8080 (cùng redis/rabbitmq hạ tầng). Cả ba client — driver app, admin-web, driver-simulator — đều đi qua gateway. Khối `ports` được comment lại kèm hướng dẫn, ai cần gọi thẳng service để debug thì mở trong bản local.
- **Đường public duy nhất ngoài `auth` và webhook Sepay**: `/v1/upload/registration/**` của storage-service, dành cho giấy phép kinh doanh nộp lúc đăng ký (chưa có tài khoản nên chưa thể có token). Thư mục cố định, không nhận `userId` từ client, chỉ nhận ảnh JPEG/PNG/WebP hoặc PDF. **Không mở rộng thành `/v1/upload/**`** — các nhánh còn lại nhận `driverId` từ client.
- **Gateway cắt tiền tố cho IAM**: `iamProxy` có `pathRewrite: { '^/api/v1': '/v1' }` vì IAM khai báo `/v1/auth` và `/v1/admin/kyc`. Thiếu bước này thì `/api/v1/admin/kyc/*` rơi vào 404.

## 6. Khoá ví thống nhất
- **Khoá chuẩn**: id người dùng **IAM** (chính là `sub` của JWT), cho cả tài xế lẫn doanh nghiệp.
- **Chuẩn hoá tại cửa ngõ**: `payment-service/service/WalletKeyResolver` đổi id hồ sơ Fleet sang id chủ sở hữu (hỏi fleet-service, có cache), các id khác giữ nguyên. Client cũ không phải sửa.
- **Đã loại bỏ**: `Math.abs(customerId.getMostSignificantBits())` trong `order-service` — hàm băm mất mát, một chiều, có thể đụng độ, khiến cổng doanh nghiệp không tra ra được ví của chính mình.
- **Lưu ý vận hành**: ví tạo trước thay đổi này bị mồ côi, phải `docker compose down -v` và seed lại.

## 7. Rút tiền và tài chính tài xế
- **Vòng đời lệnh rút**: tạo lệnh thì `balance` → `holdBalance` (tiền chưa rời ví); duyệt thì trừ `holdBalance`; từ chối thì trả lại `balance`.
- **Chặn**: tối thiểu 50.000 đ; phí 5.500 đ; mỗi lúc chỉ một lệnh chờ duyệt; khoá Redis chống bấm liên tục. *(Điều kiện "còn dư nợ COD thì không được rút" đã bỏ từ 03/09 cùng đợt gỡ hệ thống nợ COD — xem mục 4.)*
- **Vay ký quỹ**: điều kiện xét theo số liệu thật từ `GET /api/v1/drivers/:id/stats` của `dispatcher-service` (số manifest `COMPLETED` và số ngày kể từ chuyến đầu). Ngưỡng mặc định 30 ngày / 50 chuyến.
- **Điều phối (~~cod-locked~~ — GỠ BỎ 03/09)**: cổng `POST /api/v1/wallets/cod-locked` và bước loại tài xế bị khoá COD khỏi vòng chọn **đã bị gỡ** cùng đợt bỏ hệ thống nợ COD. Nay COD được chuyển thẳng về ví doanh nghiệp khi giao xong nên không còn khái niệm tài xế bị khoá vì ôm tiền hàng.
- **Bảng giá cước (28/08/2026)**: `ai-routing-service/app/config/pricing_config.py`. Cước mở cửa, đơn giá/km, hệ số EXPRESS, hệ số giờ cao điểm và các khung giờ cao điểm đều đọc từ biến `PRICING_*` (khai báo ở `.env` **gốc** của `vector-backend`, không phải `.env` của service — khối `environment` trong compose ghi đè `env_file`). Giá trị sai định dạng làm service không khởi động được, có chủ ý. Xem bảng đang áp dụng bằng `GET /api/v1/pricing/config`. Đây là cấu hình theo môi trường, chưa phải bảng giá sửa được từ giao diện admin.
- **~~Đối soát COD~~ (thêm 28/08, GỠ BỎ 03/09)**: endpoint `GET /api/v1/wallets/cod-outstanding` và trang `/admin/cod-outstanding` **đã bị gỡ** khi hệ thống nợ COD được thay bằng cơ chế chuyển thẳng escrow về ví doanh nghiệp (mục 4). Không còn "ví còn giữ tiền thu hộ" để đối soát vì tiền được quyết toán ngay lúc `DELIVERED`.

## 8. Tiến độ theo lộ trình 7 giai đoạn (đối chiếu code 09/09/2026)

Đối chiếu kế hoạch P0–P6 trong `Lộ Trình Hoàn Thiện Vector.html` (lập 26/08) với
mã nguồn thật trên nhánh `develop`: backend `2a7aa19`, admin-web `53fad11`, driver-app
`e92712f`. Đã fetch cả ba repo và xác nhận local `develop` khớp `origin/develop` ngày
09/09; không có PR mở. Kết quả kiểm thử mới và phạm vi còn thiếu được ghi ở mục 9.
Nhóm đã làm **P2 (bảo mật) và P4 (tài chính) sớm hơn
lịch** ngay từ 26/08, nên thứ tự thực tế lệch với kế hoạch.

| GĐ | Nội dung | Kế hoạch | Trạng thái | Ghi chú |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | Gỡ chặn & đồng bộ nền | 26–28/08 | ✅ **Theo nghiệm thu trước** | `paymentApi`/payment types đã có, driver-simulator dùng 9091. Đợt 09/09 chưa build lại cả ba repo; không coi rà source là nghiệm thu build. |
| **P1** | Đóng checklist mobile | 29/08–11/09 | 🔶 **Đang làm** | Xem chi tiết bên dưới. |
| **P2** | Bảo mật & phân quyền | 12–25/09 | 🔶 **Nền đã có, còn nợ** | Gateway JWT + 4 filter Spring + khoá nội bộ + phòng socket theo tài xế + **chat-service đã xác thực bắt tay**. Web hiện giới hạn cổng doanh nghiệp cho `BUSINESS`, cổng admin cho `SUPER_ADMIN`/`DISPATCHER`; ghi chú cũ về admin vào cổng doanh nghiệp đã lỗi thời. Còn cần rà quyền từng chức năng admin và xác thực HTTP tại location-service. |
| **P3** | Offline-first & thông báo | 26/09–09/10 | 🔶 **Một phần** | **Thông báo đã có code Expo Push** thay Firebase FCM: `DeviceToken`, `ExpoPushService`, consumer RabbitMQ. Mobile đã lưu **một GPS fix lỗi gần nhất/tài xế** bằng AsyncStorage để gửi lại; chưa có chuỗi GPS offline hoặc outbox bền vững cho trạng thái chuyến/POD. Chưa kiểm chứng push trên thiết bị trong đợt 09/09. |
| **P4** | Khép vòng tài chính | 10–23/10 | ✅ **Xong sớm** (26/08, "S4") **+ đổi thiết kế COD 03/09** | Rút tiền đầu-cuối (`WithdrawalController`), vay ký quỹ dùng số liệu thật, ví doanh nghiệp trên web, bảng giá cấu hình qua `PRICING_*`. ⚠️ **COD đã đổi mô hình** — xem mục 4: gộp `codAmount`→`declaredValue`, escrow chuyển thẳng về ví doanh nghiệp, **gỡ** nợ COD/cod-locked/cod-outstanding. |
| **P5** | Trải nghiệm B2B | 24/10–06/11 | ✅ **Hoàn thành** | **Sổ địa chỉ đã có**. Backend chat đã có API lịch sử `GET /api/v1/chat/orders/:orderId/messages` và đánh dấu đã đọc, có kiểm tra người tham gia. ETA từng điểm đã hoàn thành (route-durations internal, cache fingerprint, actualArrivalAt). UI chat web/mobile, đánh giá tài xế và nhập đơn Excel/CSV còn thiếu. |
| **P6** | Ổn định, đo lường & bảo vệ | 07–20/11 | 🔶 **Một phần** | **Chưa có CI** trong ba repo. Dispatcher có **19 test**; AI Routing có **20 test** screening/capacity/fallback và **6 test chạy OR-Tools thật** trong image Python 3.11 ngày 09/09 (mục 9). Order/payment đã có test, chưa chạy lại trong đợt này. Dashboard tài nguyên/incident đã có; chưa có bộ báo cáo doanh thu, đúng hạn, hiệu suất tài xế, benchmark VRP hoặc kịch bản demo một lệnh đã được kiểm chứng trọn vẹn. |

### Chi tiết P1 (đang làm)
- 🔶 Màn **"Nhận đơn"** cho tài xế: `AppNavigator.tsx` vẫn chỉ có tab Home/Wallet/History/Profile — icon `Discovery` có nhưng **không có `Tab.Screen`**. Backend **đã có** `GET /api/v1/manifests/open` (05/09 — trả các manifest `OFFERED` chưa hết hạn); còn thiếu tab + màn mobile để tài xế chủ động nhận. **Người dùng đã yêu cầu TẠM BỎ QUA hạng mục này (05/09).**
- ❌ **Xác nhận đến nơi phía server**: chưa thấy `updateStopStatus` đối chiếu toạ độ Redis GEO với điểm dừng — vẫn tin khoảng cách app tự tính.
- 🔶 **Test luồng từ chối**: dispatcher đã có `dispatch.service.spec.ts` (19 test), gồm nhánh hết retry và đối soát Fleet. Còn thiếu chuỗi reject/expire/redispatch đầy đủ, xử lý cạnh tranh và event trùng; chưa hoàn thành E2E.
- 🔶 **Test capacity/VRP**: `test_capacity_constraints.py` có 20 test cho screening kích thước/thể tích, fallback kg/m³ và validation; `test_ortools_routing.py` có 6 test chạy solver OR-Tools thật, khóa fallback và kiểm tra pairing, precedence, tải trọng/thể tích tại từng stop, unassigned và không gán trùng. `dispatcher-service` vẫn thiếu test `splitLargeOrder`; chưa chứng minh xếp hàng hình học 3D không chồng lấn.
- ✅ **Hiển thị evidence POD trên Admin Web (09/09)**: backend lưu và trả một URL ảnh qua `OrderHistoryResponse.evidenceImageUrl`; ghi chú POD nằm trong `description`. `OrderProgressDetails.tsx` nay hiển thị thumbnail, trạng thái tải/lỗi và dialog xem ảnh lớn, đồng thời giữ nguyên timeline khi history không có evidence. Đã type-check, build, kiểm tra component bằng fixture local và kiểm tra runtime qua Gateway với dữ liệu thật. Ảnh delivery mẫu tải/mở được; object S3 pickup lưu bằng URL không ký hiện trả **403**, UI cô lập lỗi đúng một thumbnail. Chưa chạy lại trọn chuỗi upload→RabbitMQ→timeline trong đợt này.

### Việc đã làm NGOÀI kế hoạch (02/09–05/09)
Những mục này không có trong lộ trình gốc nhưng đã vào code:
- **Điều phối thủ công**: kéo-thả gán tài xế trên dispatch board, panel re-dispatch, live fleet map, batch driver-location lookup (`f4707c4`, admin `e6fa9d5`).
- **Điều phối linh hoạt hơn (05/09)** — xem `DESIGN_DISPATCH_FLEXIBLE_2026-09-05.md`. `POST /api/v1/dispatch/manual-assign` mở rộng: (a) nhận `shipmentUnitIds[]` để gán **từng kiện** thay vì cả đơn (stop mang đúng id kiện, chặn cứng quá tải/khổ); (b) nhận `targetManifestId` để **thả vào chuyến đang chạy** — tạo add-on offer thủ công tính lại tuyến qua VRP rồi dùng lại nguyên luồng `ManifestAddonOffer` (accept/reject/expire/redispatch); (c) chỉ `DISPATCHER`/`SUPER_ADMIN` gọi được (`DispatcherAuthGuard` — trước đó không kiểm vai trò). **Không thêm** RabbitMQ event mới, **không** đổi gateway (đã route sẵn). Merchant projection nay **idempotent** (upsert / `ON CONFLICT DO NOTHING`) — hết log "duplicate key" khi nhận trùng verification event. Dispatcher có **spec đầu tiên** (`dispatch.service.spec.ts`, 15 test).
- **Khả năng phục hồi vận hành (05/09)**: dispatcher giới hạn timeout gọi Fleet, đối soát mỗi 5 phút các manifest terminal để trả `AVAILABLE` chỉ khi không có manifest active và Fleet vẫn `BUSY` trên đúng xe cũ. TypeORM/pg pool cho Neon có timeout, keepalive, xoay connection và retry khởi động giới hạn; Docker dành 120 giây cho dispatcher phục hồi DNS/TLS tạm thời trước khi đánh dấu healthcheck fail. Không retry thao tác ghi nghiệp vụ ở application layer.
- **Siết đăng ký tài xế**: check trùng SĐT/CCCD, quét/chọn ảnh giấy tờ từ thư viện, tự chữa `vehicle` sau đăng ký (`2e03d36`, `b135f25`).
- **Hạ tầng**: gộp toàn bộ env vào `.env` gốc cho docker compose (`1752ff6`); driver-app nâng **Expo SDK 54 → 57**; gộp waterfall thành 1 bút toán payout/chuyến (`53f9e00`); nâng đơn giá 2.000→5.000đ/km (`f178d14`).

### Smoke-test runtime (05/09 — một phần)
Đã dựng lại toàn hệ thống bằng `docker compose up`: **14/14 container healthy**; cổng nghiệm thu
`curl -i localhost:8080/api/v1/wallets/user/1` = **401** (auth còn nguyên). Xác minh feature điều
phối linh hoạt ở mức API: `GET /api/v1/manifests/open` → **200** `{success,count,data}`;
`POST /api/v1/dispatch/manual-assign` không token → **401**, vai trò BUSINESS → **403**
(`DispatcherAuthGuard`), admin thiếu đích → **400** (đúng thông điệp 1-đích). **CHƯA** chạy
happy-path Path A/B đầy đủ (cần seed order+vehicle qua `scripts/seed-test-scenarios.js` +
`driver-simulator` cổng 9091). ⚠️ Đăng nhập dùng field **`username`** (không phải `email`);
tài khoản admin `admin@vector.com` / `admin` (role `SUPER_ADMIN`).

> **Lưu ý cập nhật tài liệu**: mục "3 file `.env` local phải kiểm" trong `DEMO_RUNBOOK.md`
> đã lỗi thời sau khi env được gộp về `.env` gốc (03/09). Xem ghi chú bổ sung ở cuối
> `DEMO_RUNBOOK.md`.

## 9. Rà soát ba repo và đợt kiểm thử AI Routing — 09/09/2026

### Nguồn kiểm tra và tránh trùng công việc

- Đã đọc các `AGENTS.md`, tài liệu tiến độ/bàn giao/thiết kế điều phối và Git Workflow.
  Không có skill riêng cho `ai-routing-service` trong `.agents/skills/` ở snapshot này.
- Đã `git fetch origin` thành công ở **cả ba repo độc lập**. `develop` bằng
  `origin/develop`: backend `2a7aa19`, admin-web `53fad11`, driver-app `e92712f`.
  Working tree cả ba sạch trước khi bắt đầu. GitHub không có PR mở; không thấy commit
  từ 01/09 trên các nhánh remote nằm ngoài `origin/develop` tại thời điểm kiểm tra.
- Dựa trên tác giả `nhnn3106` và các commit 05–08/09, tạm tránh các phần Nhân vừa sửa:
  giấy phép PDF/KYC (`888c6c6`, `b3678b6`, `6c88d1c`), tai nạn/INCIDENT
  (`e2b4977`, `e28e3f5`, `d542158`, `8333836`), dispatch recovery/vị trí
  (`298fff3`, `380fec8`, `938cd35`) và thông báo mobile (`19fb309`).
  Lịch sử push không chứng minh được công việc chưa push trên máy Nhân.
- Chọn test AI Routing vì chưa có regression suite cho bin-packing và ít trùng các
  vùng sửa gần đây: `bin_packing_service.py` đổi lần cuối ở `fc81c63` (22/08,
  DarkThinh); `vrp_service.py` ở `7a2ec6e` (28/08, nhnn3106).

### Hiện trạng đã đối chiếu với source

| Phần việc | Kết luận và source tham chiếu |
| :--- | :--- |
| Dispatcher | Đã có 19 test tại `dispatcher-service/src/dispatch/dispatch.service.spec.ts`. Còn thiếu test trực tiếp cho `splitLargeOrder`, reject/expire/add-on, cạnh tranh và retry/duplicate resolution; `updateStopStatus` chưa kiểm tra khoảng cách/GPS freshness phía server. |
| Mobile offline | `vector-driver-app/src/services/locationService.ts` lưu một GPS fix lỗi gần nhất để gửi lại. `src/store/useTaskStore.ts` và `src/screens/manifest/ProofOfDeliveryScreen.tsx` chưa có outbox bền vững cho trạng thái/POD. |
| Mobile nhận đơn | `src/navigation/AppNavigator.tsx` chưa có `Tab.Screen` Discovery. Giữ quyết định tạm bỏ qua từ bàn giao 05/09. |
| Chat | `chat-service/src/chat/chat.controller.ts` đã có API lịch sử và đánh dấu đã đọc, kiểm tra người tham gia. Chưa có UI chat tương ứng trong web/mobile; không tạo lại endpoint đã có. |
| Web phân quyền | `vector-admin-web/src/app/dashboard/layout.tsx` chỉ nhận `BUSINESS`; admin layout nhận `SUPER_ADMIN`/`DISPATCHER`. Chưa coi gate trang là bằng chứng quyền mọi hành động backend. |
| Evidence POD | `order-service` đã lưu/trả `evidenceImageUrl`. `vector-admin-web/src/components/ui/OrderProgressDetails.tsx` chưa render ảnh evidence. |
| B2B và vận hành | Sổ địa chỉ, ví và dashboard tài nguyên/incident đã có. ETA từng stop đã hoàn thành và nghiệm thu code/test; còn thiếu rating, nhập CSV/Excel, báo cáo doanh thu/đúng hạn/hiệu suất, CI và benchmark VRP. |
| Casing mobile | Git theo dõi cả `src/services/LocationService.ts` và `src/services/locationService.ts`, cùng blob tại snapshot này. Đây là nợ tính di động Windows/Linux cần xử lý phối hợp với Nhân; chưa sửa hoặc chạy type-check mobile để kết luận lỗi build. |

### Thay đổi đã thực hiện trong đợt này

- Nhánh backend: `chore/ai-routing-service/bin-packing-regression-tests`, từ
  `develop` `2a7aa19`. Thay đổi đang ở working tree, **chưa commit/push/merge**.
- Đổi tên suite cũ thành `ai-routing-service/test_capacity_constraints.py`: **20 test methods**
  dùng stdlib `unittest` và model/service thật; một số method có nhiều ca qua `subTest`.
  Bao phủ cm→m, xoay kiện, biên vừa khít, quá khổ dù thể tích nhỏ, tổng thể tích vượt
  thùng, tải rỗng, kg/m³ còn lại khi xe đã có hàng, hàng nhẹ cồng kềnh/nặng gọn,
  không xe phù hợp, không mất/gán trùng đơn giữa nhiều xe, pickup trước delivery và
  validation âm/zero theo schema hiện hành. Tên file không còn ngụ ý đây là solver xếp 3D.
- Thêm `ai-routing-service/test_ortools_routing.py`: **6 test** chạy OR-Tools thật trong
  image Python 3.11; chỉ mock OSRM matrix để kết quả ổn định, không mock `pywrapcp`,
  `RoutingModel` hoặc `_solve_with_ortools`, đồng thời khóa fallback để suite không thể pass
  nhờ heuristic.
- Sửa `VrpService`: bỏ sàn capacity 100 kg/100 L, làm tròn demand lên và capacity xuống;
  buộc pickup/delivery cùng xe và cùng active state; loại xe không vừa kích thước của kiện;
  giữ kết quả OR-Tools khi toàn bộ đơn hợp lệ nằm trong `unassignedOrders` thay vì chạy fallback
  rồi gán lại sai. Không đổi DTO, trạng thái nghiệp vụ hoặc cơ chế tài chính.
- **Migration/DTO/API: no-op. API Gateway: no-op. RabbitMQ/Event Registry: no-op.**
  Không có thay đổi publisher/consumer hay service runtime nào. Tài liệu service
  trong các SKILL khác không cần sửa vì không đổi entity/API/luồng nghiệp vụ.

### Kiểm thử thực tế và giới hạn

| Lệnh / phạm vi | Kết quả ngày 09/09 |
| :--- | :--- |
| `docker compose run --rm --no-deps ai-routing-service python -m unittest test_capacity_constraints test_ortools_routing -v` | **26/26 pass**, Python 3.11, OR-Tools 9.15.6755, exit 0; 20 test capacity/fallback và 6 test OR-Tools thật. |
| `npx --no-install tsc --noEmit` tại `dispatcher-service` | **Pass**, exit 0; kiểm tra nền trước thay đổi. |
| `npx --no-install jest dispatch.service.spec --runInBand --forceExit` tại `dispatcher-service` | **19/19 pass**, exit 0; repo/external collaborators được mock trong suite có sẵn. |

- Chỉ `FallbackRoutingCapacityTests` ép `ORTOOLS_AVAILABLE=False`. Suite OR-Tools xác nhận
  import `ortools.constraint_solver.pywrapcp`, theo dõi `_solve_with_ortools` được await và
  làm test fail ngay nếu `_solve_with_heuristic` chạy. OSRM được thay bằng matrix xác định;
  chưa benchmark solver hoặc kiểm tra chất lượng tuyến với OSRM thật.
- `BinPackingService` chỉ screening kích thước từng kiện và tổng thể tích, **không
  chứng minh bố trí 3D không chồng lấn**. OR-Tools nay không gán một kiện có kích thước
  không vừa thùng, và vẫn chặn tổng thể tích tại từng điểm, nhưng đây chưa phải bài toán
  geometric bin-packing chính xác cho nhiều khối.
- Không có event hoặc dữ liệu lưu trữ mới nên không có bài toán duplicate event,
  transaction/concurrency mới trong đợt test này. Kiểm tra không gán trùng đơn ở
  fallback không thay thế test redelivery RabbitMQ hoặc tranh chấp DB.
- Không sửa Spring Boot/web/mobile nên không chạy lại build/test các phần đó trong đợt
  OR-Tools. Đã build lại image và recreate riêng `vector_ai_routing_service`; container healthy,
  import OR-Tools 9.15.6755. Smoke API thật qua Gateway trả **200**: hai kiện 60 kg được một xe
  100 kg phục vụ tuần tự `pickup→delivery→pickup→delivery` mà không vượt tải; ca 101 kg và kiện
  dài 2,5 m với thùng dài 2 m trả `totalManifests=0` và cả hai ID trong `unassignedOrders`.

### Admin Web — evidence POD trên timeline

- Contract nguồn giữ nguyên: `GET /api/v1/orders/{id}/histories` trả
  `ApiResponse<List<OrderHistoryResponse>>`; mỗi history có tối đa một
  `evidenceImageUrl`, còn ghi chú evidence được map vào `description`. API chi tiết đơn
  cũng nhúng danh sách histories nên các màn hiện tại không cần gọi endpoint mới.
- `vector-admin-web/src/types/order.ts` đã đồng bộ các field history nullable theo DTO.
  `OrderProgressDetails.tsx` chỉ tạo vùng ảnh khi URL khác rỗng và dùng component mới
  `EvidenceImage.tsx`: thumbnail cố định tỉ lệ 4:3, skeleton, fallback cục bộ, alt text,
  dialog xem lớn, đóng bằng nút/backdrop/Escape và trả focus về đúng thumbnail.
- Ảnh được tải trực tiếp từ URL S3 trong history với `referrerPolicy="no-referrer"`;
  không dùng `authFetch`, không gửi Bearer của Vector sang S3 và không đổi public access.
  Repository tạo `fileUrl` không ký; bucket policy không nằm trong source nên quyền GET
  thực tế vẫn cần xác minh ở runtime.
- `npx --no-install tsc --noEmit --incremental false`: pass.
  `npm run build`: pass, Next.js 16.3.4 tạo 23 static routes. Targeted ESLint chưa chạy
  được vì cấu hình có sẵn không resolve được `eslint-config-next/core-web-vitals` dưới
  ESLint 10.10.0; không đổi dependency/config trong task POD.
- Fixture local dùng component production đã kiểm: history không evidence; một/hai ảnh;
  ghi chú; loading chậm; URL 404/không hợp lệ; mở đúng ảnh của từng history; đổi URL cùng
  history; refetch không nhân bản mốc; dialog bằng chuột/Escape và viewport 375 px.
  Đây là kiểm thử UI cô lập, không phải E2E backend hoặc S3 thật.
- Runtime 09/09: Docker **14/14 healthy**; wallet không token qua Gateway trả **401**.
  Đăng nhập BUSINESS trên Admin Web, mở đơn `ORD-22990-74ED` có 6 history và 2 evidence:
  ảnh delivery `placehold.co` tải đúng 640×480, mở dialog và trả focus sau Escape; ảnh pickup
  ở `vector-iam-bucket.s3.ap-southeast-2.amazonaws.com` trả **403** và hiển thị fallback cục bộ.
  Sau refetch 10 giây vẫn đúng 6 mốc/2 evidence; đơn `ORD-701980-FD4C` không evidence không
  tạo vùng ảnh. Bề mặt Browser plugin đã dùng để kiểm tra; provider Microsoft Edge không được
  cấp trong phiên Codex (`Browser is not available: edge`), vì vậy không tuyên bố đã chạy bằng Edge.
- **Migration: no-op. API: no-op. Gateway: no-op. RabbitMQ/Event Registry: no-op.**

### Benchmark VRP-PDP OR-Tools (09/09/2026)

- Bộ benchmark được phát triển trên nhánh `test/ai-routing-service/vrp-benchmark`,
  tách từ `develop` sạch `2e87d3f`. Chỉ **thêm** bộ benchmark, **không sửa** production.
- Bộ benchmark ở `ai-routing-service/benchmarks/vrp/` (dataset xác định theo seed
  `20260909`, matrix adapter tách thời gian, kiểm bất biến, xuất JSON+CSV). Gọi
  thẳng code production: OR-Tools qua `_solve_with_ortools` thật (có pass xác minh
  spy `optimize_routes` để chắc chắn không rơi fallback), fallback qua
  `_solve_with_heuristic` thật. Không gọi Mapbox.
- **Hai mode tách biệt.** `solver-only` dùng matrix haversine cục bộ xác định;
  `local-integration` dùng OSRM thật (`vector_osrm`). OSRM `max-table-size=100` nên
  chỉ kịch bản 10 đơn (26 node) chạy được integration; 50 đơn (120 node) và 100 đơn
  (240 node) bị đánh **SKIPPED** đúng lý do, không giả pass, không âm thầm rơi về
  haversine nội bộ.
- **Time limit OR-Tools giữ nguyên 3s** (`vrp_service.py`), không sửa để làm đẹp số.
  Hệ quả: thời gian solver bị chặn ~3s bất kể số đơn; điểm khác biệt theo quy mô là
  **chất lượng lời giải**, không phải thời gian.
- **Kết quả thật đã chạy** (Python 3.11.16, OR-Tools 9.15.6755, trong container
  `vector_ai_routing_service`, warmup 2 + 10 lượt đo, seed 20260909):

  | Đơn | Mode | Solver | solver p50 (ms) | matrix p50 (ms) | assigned | unassigned | manifests | tổng km | valid |
  | ---: | :-- | :-- | ---: | ---: | ---: | ---: | ---: | ---: | :-- |
  | 10 | solver-only | ortools | 3002 | 1.1 | 8 | 2 | 1 | 53.6 | yes |
  | 10 | solver-only | fallback | 0.29 | 0 | 9 | 1 | 2 | 103.4 | yes |
  | 10 | local-integration | ortools | 3002 | 48.0 | 8 | 2 | 1 | 85.7 | yes |
  | 50 | solver-only | ortools | 3017 | 23.1 | 42 | 8 | 5 | 163.7 | yes |
  | 50 | solver-only | fallback | 1.86 | 0 | 46 | 4 | 8 | 443.0 | yes |
  | 50 | local-integration | ortools | SKIPPED (OSRM 120>100) | | | | | | |
  | 100 | solver-only | ortools | 3064 | 92.4 | 85 | 15 | 10 | 363.9 | yes |
  | 100 | solver-only | fallback | 3.64 | 0 | 92 | 8 | 16 | 942.0 | yes |
  | 100 | local-integration | ortools | SKIPPED (OSRM 240>100) | | | | | | |

  Nhận xét: OR-Tools gán ít đơn hơn fallback nhưng tổng quãng đường ngắn hơn nhiều
  (100 đơn: 364 km / 10 xe so với 942 km / 16 xe) và dùng ít manifest hơn — đánh đổi
  tối ưu quãng đường lấy độ phủ. **Không** khẳng định solver nào tốt hơn từ một lần chạy.
  Mọi lượt đều qua kiểm bất biến (0 vi phạm capacity/precedence/trùng/tách cặp).
- Kết quả mẫu (đã lược timestamp/hostname) ở `benchmarks/vrp/sample_results/`; kết quả
  chạy sống ghi vào `benchmarks/vrp/output/` (đã gitignore). Đây là **sample**, chưa phải
  baseline chính thức; p50/p95 không phải SLA; một máy không đại diện production.
- Regression sau khi thêm benchmark: `python -m unittest test_capacity_constraints
  test_ortools_routing -v` trong container → **26/26 pass**, không đổi (không sửa production).
- **Đây là benchmark solver-only + local-integration (chỉ 10 đơn), CHƯA phải E2E qua
  Gateway/Dispatcher.** Migration/API/Gateway/RabbitMQ/Event Registry: **no-op**.

### ETA từng điểm dừng của manifest (10/09/2026)

- Nhánh backend `feature/dispatcher-service/stop-eta` từ `develop` `8812091`; nhánh
  Admin Web `feature/admin-web/stop-eta` từ `develop` `57c74f6`.
- **Mô hình:** Dispatcher tính ETA on-demand, cache 30 giây theo
  `manifestId:Manifest.version:fingerprint` (fingerprint = trạng thái + `updatedAt` của các stop) và gộp request đồng thời. Sau network call service đọc lại
  version; route đổi giữa lúc tính thì kết quả cũ bị bỏ và tính lại một lần, không thể ghi
  đè/cache dưới version mới. Không gọi OSRM ở mỗi GPS heartbeat.
- **Nguồn route:** `ManifestStop.sequenceOrder` là thứ tự chính thức;
  `Manifest.version` là route version. Add-on `PENDING/REJECTED/EXPIRED` không đổi ETA;
  chỉ `ACCEPTED` thay pending stops trong transaction và tăng version.
- **Nguồn vị trí:** ưu tiên snapshot Redis GEO của Location Service, gồm
  `lastSeenAt/isStale`. GPS cũ được đánh dấu `FALLBACK` + stale. Thiếu GPS chỉ dùng stop
  `ARRIVED/SUCCESS/COMPLETED` gần nhất làm origin `ROUTE_PLAN`; nếu chưa có origin đáng tin
  cậy thì trả ETA `UNAVAILABLE`, không giả pickup/delivery là vị trí tài xế.
- **Nguồn duration:** endpoint AI Routing mới
  `POST /api/v1/routing/route-durations` đọc duration từng `leg` từ OSRM local và không gọi
  Mapbox. Endpoint **chỉ nội bộ (internal-only)**: yêu cầu header `X-Internal-Api-Key`, Gateway
  xóa header do client gửi trước khi proxy. Dispatcher gửi internal key khi gọi. Validation:
  tối đa 100 locations / 99 route legs, tọa độ finite trong giới hạn [-90,90] / [-180,180].
  Dispatcher có timeout riêng; OSRM lỗi thì dùng Haversine theo tốc độ cấu hình,
  trả rõ `etaSource=FALLBACK`, `routingProvider=HAVERSINE`, `etaStale=true`. Đây không phải
  ETA có live traffic.
- **Service duration cấu hình:** pickup 600 giây, delivery/return 300 giây mặc định;
  cấu hình bằng `ETA_*` trong `.env` gốc/docker compose. Duration của stop trước được cộng
  vào ETA stop sau; stop `ARRIVED` không còn countdown đến nơi; stop terminal không có ETA
  mới; stop `CANCELED` bị loại khỏi response.
- **actualArrivalAt:** chỉ dùng timestamp của sự kiện `ARRIVED` thật (set khi chuyển trạng thái
  sang `ARRIVED`), không dùng `updatedAt`. Nếu chưa có timestamp arrival đáng tin cậy, trả `null`.
- **Cache phân quyền:** key cache không chứa viewer. Response đầy đủ được cache, lọc theo
  viewer khi trả về. Business A gọi trước, Admin sau thấy toàn tuyến, Business B sau chỉ thấy
  stop của B, Business không liên quan nhận 404 trước khi gọi Location/OSRM.
- **API public qua Gateway:** `GET /api/v1/manifests/{manifestId}/etas` →
  `{success,data:{manifestId,routeVersion,etaCalculatedAt,etaSource,etaStale,
  routingProvider,gpsLastSeenAt,stops[]}}`. `DISPATCHER/SUPER_ADMIN` xem toàn tuyến;
  `BUSINESS` chỉ nhận stop có `businessUserId` đúng JWT `sub`. Dispatcher tự kiểm chữ ký
  JWT, không tin identity header từ client.
- **Admin Web:** component `ManifestEtaTimeline` dùng RTK Query, polling 30 giây và dừng
  khi tab mất focus. Hiển thị ETA/remaining time, nhãn ước tính, GPS/route/fallback/stale,
  trạng thái đã đến; có skeleton và lỗi cục bộ không làm mất stop list. Được dùng tại
  Dispatch Board và Order Tracking của doanh nghiệp.
- **Nghiệm thu (13/09):** Dispatcher `tsc --noEmit` pass; Jest **46/46 pass**. AI Routing:
  ETA + capacity **28/28 pass** trên Python 3.12, OR-Tools **6/6 pass** trong virtualenv Python
  3.12 có dependency từ `requirements.txt`, và `compileall` pass. Admin Web
  `tsc --noEmit --incremental false` và `next build` pass, tạo 23 static routes. Image AI Routing
  mới cũng chạy đủ ETA/capacity/OR-Tools **34/34 pass** trong container Python 3.11.
- **Security/integration smoke qua Gateway:** test proxy chạy qua `AuthMiddleware` +
  `ProxyMiddleware` thật: client không token bị `401` trước proxy; client có JWT nhưng tự gửi
  `X-Internal-Api-Key` bị Gateway xóa, AI upstream nhận header rỗng và trả `401`. AI Routing
  HTTP tests xác nhận thiếu key `401`, key sai `403`, key Dispatcher đúng `200`, payload hơn
  100 locations/99 legs và tọa độ ngoài giới hạn bị `422`. Dispatcher gắn key khi gọi trực tiếp
  AI Routing. Docker Compose **14/14 healthy** sau rebuild/recreate AI Routing, Dispatcher và
  Gateway. Runtime smoke qua port Gateway xác nhận wallet không token `401` và route-durations
  không token `401`; request có JWT hợp lệ nhưng tự gắn internal key vẫn tới AI với header đã bị
  xóa và nhận `401`. Từ Dispatcher container, key môi trường đúng gọi AI Routing/OSRM thành công
  (`200`, có leg duration); key sai `403`, payload 101 locations và tọa độ sai đều `422`.
- **Cache và phân quyền:** test cache xác nhận cùng `manifest.version`, stop đổi
  `IN_PROGRESS → ARRIVED` trong TTL vẫn trả stop `ARRIVED` với ETA `null` (không lặp OSRM cho
  GPS heartbeat). Cache chứa response toàn tuyến rồi mới lọc sau cache: Business A gọi trước,
  Admin vẫn thấy toàn tuyến, Business B chỉ thấy stop B; business không liên quan nhận `404`
  trước Location/OSRM. `actualArrivalAt` chỉ trả giá trị event `ARRIVED` đã lưu; `updatedAt`
  không được suy diễn thành thời điểm đến.
- **UI smoke:** Admin Dispatch hiển thị timeline ETA cạnh thứ tự stop; Business Order
  Tracking hiển thị timeline của manifest đang theo dõi trên desktop và viewport mobile
  390x844. Khi GPS hết freshness, cả hai UI chuyển sang nhãn `DỮ LIỆU CŨ`/không đủ dữ
  liệu, không dựng ETA giả.
- **Migration: no-op. API Gateway routing matcher: no-op** (matcher `/manifests` và `/routing`
  đã có; `AuthMiddleware` xóa internal header của client). **RabbitMQ/Event Registry: no-op.
  Driver App: no-op.** Không có publisher/consumer/event
  mới và không thay shared mobile contract.
