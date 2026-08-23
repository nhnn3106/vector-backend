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
   - Xử lý bởi `dispatcher-service`. Hệ thống gom các đơn `CREATED`, kiểm tra xe từ `fleet-service` và gọi AI (`ai-routing-service` qua mô hình VRP) để tối ưu lộ trình thành các chuyến xe (`Manifests`), sau đó tự động phân phối tài xế. 
   - Sự kiện gán tài xế được bắn qua RabbitMQ (`driver.assigned`, `order.assigned`).
   - Add-on routing for an active freelancer manifest is stored as a durable proposal. The current route is kept unchanged until the driver accepts; reject/expiry releases only the newly proposed orders for re-dispatch.
4. **Tiến trình giao hàng**: 
   - Các trạng thái của đơn hàng được thiết kế chuẩn: `CREATED` -> `ASSIGNED` -> `PICKING_UP` -> `PICKED_UP` -> `IN_TRANSIT` -> `DELIVERED`.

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
