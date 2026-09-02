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

* **Thanh toán COD (Tiền mặt / Thu hộ)**:
  - Doanh nghiệp chọn `paymentMethod = "COD"` và khai báo thêm `codAmount` (tiền thu hộ hàng hóa). Trạng thái thanh toán của đơn là `UNPAID`.
  - Tài xế sẽ đi thu tiền mặt từ người nhận cuối (Bao gồm phí vận chuyển và tiền hàng `codAmount`).
  - **Đối soát**: Sau khi giao hàng thành công (`DELIVERED`), hệ thống sẽ trừ số tiền này (codAmount + cước phí nếu có) từ **Ví ký quỹ của tài xế** và cộng hoàn trả lại vào **Ví của doanh nghiệp**. 
  - Nếu số dư ví tài xế không đủ, tài xế sẽ bị ghi nhận công nợ âm và buộc phải nạp thêm tiền qua ngân hàng (Sepay) trước khi có thể nhận các chuyến tiếp theo.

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
- **Chặn**: còn dư nợ COD thì không được rút; tối thiểu 50.000 đ; phí 5.500 đ; mỗi lúc chỉ một lệnh chờ duyệt; khoá Redis chống bấm liên tục.
- **Vay ký quỹ**: điều kiện xét theo số liệu thật từ `GET /api/v1/drivers/:id/stats` của `dispatcher-service` (số manifest `COMPLETED` và số ngày kể từ chuyến đầu). Ngưỡng mặc định 30 ngày / 50 chuyến.
- **Điều phối**: `dispatcher-service` gọi `POST /api/v1/wallets/cod-locked` mỗi lượt để loại tài xế đang bị khoá COD khỏi vòng chọn.
- **Bảng giá cước (28/08/2026)**: `ai-routing-service/app/config/pricing_config.py`. Cước mở cửa, đơn giá/km, hệ số EXPRESS, hệ số giờ cao điểm và các khung giờ cao điểm đều đọc từ biến `PRICING_*` (khai báo ở `.env` **gốc** của `vector-backend`, không phải `.env` của service — khối `environment` trong compose ghi đè `env_file`). Giá trị sai định dạng làm service không khởi động được, có chủ ý. Xem bảng đang áp dụng bằng `GET /api/v1/pricing/config`. Đây là cấu hình theo môi trường, chưa phải bảng giá sửa được từ giao diện admin.
- **Đối soát COD (28/08/2026)**: `GET /api/v1/wallets/cod-outstanding` trả danh sách ví còn giữ tiền thu hộ, kèm cột tuổi nợ. Chỉ vai trò back-office gọi được. Tuổi nợ tính bằng đối trừ FIFO giữa bút toán `COD_COLLECTED` và `COD_SETTLEMENT` — nộp từng phần chỉ xoá được khoản cũ nhất, không làm mới tuổi của phần còn treo. Giao diện ở `vector-admin-web` `/admin/cod-outstanding`; tên và số điện thoại tài xế do admin-web tự ghép từ `Driver.userId` của fleet-service, payment-service không gọi chéo.
