# Tình hình tiến độ và luồng nghiệp vụ dự án Vector (Backend)

Tài liệu này lưu trữ và đối soát tiến độ triển khai các luồng nghiệp vụ cốt lõi trong hệ thống `vector-backend`.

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

## 8. Tiến độ theo lộ trình 7 giai đoạn (cập nhật 05/09/2026)

Đối chiếu kế hoạch P0–P6 trong `Lộ Trình Hoàn Thiện Vector.html` (lập 26/08) với
mã nguồn thật trên nhánh `develop` (HEAD cập nhật 05/09: backend `a818155`, admin-web
`2aadb6a`, driver-app `ffc2165` — cả 3 sạch, đồng bộ `origin/develop`, đã merge
`merge: flexible dispatch feature`). Nhóm đã làm **P2 (bảo mật) và P4 (tài chính) sớm hơn
lịch** ngay từ 26/08, nên thứ tự thực tế lệch với kế hoạch.

| GĐ | Nội dung | Kế hoạch | Trạng thái | Ghi chú |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | Gỡ chặn & đồng bộ nền | 26–28/08 | ✅ **Xong** | admin-web build lại được (`admin/finance` + `paymentApi`), driver-simulator dời khỏi 8089 (nay 9091). |
| **P1** | Đóng checklist mobile | 29/08–11/09 | 🔶 **Đang làm** | Xem chi tiết bên dưới. |
| **P2** | Bảo mật & phân quyền | 12–25/09 | ✅ **Xong sớm** (26/08, "S1") | Gateway JWT + 4 filter Spring + khoá nội bộ + phòng socket theo tài xế + **chat-service đã xác thực bắt tay**. Còn hở: RBAC bị nới cho demo (SUPER_ADMIN/DISPATCHER vào được cổng doanh nghiệp), location HTTP chưa tự kiểm JWT. |
| **P3** | Offline-first & thông báo | 26/09–09/10 | 🔶 **Một phần** | **Thông báo: XONG** (khác kế hoạch: dùng **Expo Push** thay Firebase FCM) — có `DeviceToken` registry, `ExpoPushService`, consumer RabbitMQ bind `vector.events` (`notification.consumer.ts`). **Offline-first: CHƯA** — driver-app không có NetInfo/outbox/MMKV. |
| **P4** | Khép vòng tài chính | 10–23/10 | ✅ **Xong sớm** (26/08, "S4") **+ đổi thiết kế COD 03/09** | Rút tiền đầu-cuối (`WithdrawalController`), vay ký quỹ dùng số liệu thật, ví doanh nghiệp trên web, bảng giá cấu hình qua `PRICING_*`. ⚠️ **COD đã đổi mô hình** — xem mục 4: gộp `codAmount`→`declaredValue`, escrow chuyển thẳng về ví doanh nghiệp, **gỡ** nợ COD/cod-locked/cod-outstanding. |
| **P5** | Trải nghiệm B2B | 24/10–06/11 | 🔴 **Chưa (trừ Sổ địa chỉ)** | **Sổ địa chỉ: đã có** trong admin-web (`SavedAddressBookCard`, `SavedAddressQuickPick`, `EnterpriseAddressCard`). Chưa có: ETA từng điểm, **đánh giá tài xế (rating — chưa có entity nào)**, nhập đơn hàng loạt (Excel/CSV), giao diện chat khách↔tài xế (backend chat có + đã authed, thiếu API lịch sử + UI). |
| **P6** | Ổn định, đo lường & bảo vệ | 07–20/11 | 🔴 **Chưa** | **Chưa có CI** (không có `.github/workflows`). Test còn mỏng nhưng **dispatcher đã có spec đầu tiên** (`dispatch.service.spec.ts`, 15 test — 05/09); order-service có test huỷ/hoàn; payment có 11 test. Chưa có dashboard thống kê / đo hiệu năng VRP / kịch bản seed một lệnh hoàn chỉnh. |

### Chi tiết P1 (đang làm)
- 🔶 Màn **"Nhận đơn"** cho tài xế: `AppNavigator.tsx` vẫn chỉ có tab Home/Wallet/History/Profile — icon `Discovery` có nhưng **không có `Tab.Screen`**. Backend **đã có** `GET /api/v1/manifests/open` (05/09 — trả các manifest `OFFERED` chưa hết hạn); còn thiếu tab + màn mobile để tài xế chủ động nhận. **Người dùng đã yêu cầu TẠM BỎ QUA hạng mục này (05/09).**
- ❌ **Xác nhận đến nơi phía server**: chưa thấy `updateStopStatus` đối chiếu toạ độ Redis GEO với điểm dừng — vẫn tin khoảng cách app tự tính.
- ❌ **Test luồng từ chối + bin-packing của dispatcher**: chưa có file spec nào.
- ✅ **Đối chiếu evidence POD**: URL ảnh chảy đủ vào `order_histories`, hiện trên timeline (xem mục 2).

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
