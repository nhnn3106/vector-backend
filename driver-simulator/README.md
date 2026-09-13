# driver-simulator

Bảng điều khiển Node/Express + Vue 3 (không build step) đứng thay
`vector-driver-app` (mobile) khi test backend: kéo-thả vị trí tài xế, chấp
nhận/từ chối manifest, nạp ví giả lập, v.v. cho 4 tài khoản test
(`driver01/02/04/05@vector.test` — `driver03` tạm không dùng).

## Chạy

```bash
cd vector-backend/driver-simulator
node index.js
```

`INTERNAL_API_KEY` được tự nạp từ `vector-backend/.env` (file dùng chung với
cả stack) lúc khởi động. Muốn override tạm thời (vd trỏ vào một iam-service
khác) thì set biến môi trường trước khi chạy, dotenv sẽ không ghi đè giá trị
đã có sẵn:

```bash
INTERNAL_API_KEY=<gia_tri_khac> node index.js
```

Khoá này phải trùng với biến môi trường iam-service đang chạy
(`vector-backend/.env`). Simulator dùng khoá này để gọi
`POST /v1/auth/simulator-token` — một endpoint chỉ tồn tại khi iam-service bật
`DRIVER_SIMULATOR_ENABLED=true` (mặc định `true` trong
`vector-backend/docker-compose.yml`, tức là bật sẵn khi chạy stack dev cục bộ
qua `docker compose up`). Endpoint này cấp access token cho tài khoản driver
test **mà không tạo dòng Session nào** trong iam-service, nên nó không tranh
chấp với cơ chế single-session (một tài khoản chỉ được đăng nhập trên 1 thiết
bị tại một thời điểm) — xem bên dưới.

## Test "nhận cuốc xe" trên mobile mà không cần GPS thật

Vì `location-service`/`dispatcher-service` không phân biệt vị trí do simulator
kéo-thả với vị trí GPS thật, có thể dùng simulator để mô phỏng toàn bộ hành
trình của tài xế trong khi test UI thật trên `vector-driver-app`:

1. Chạy backend (`docker compose up` trong `vector-backend/`) và
   `driver-simulator` như trên.
2. Chạy `vector-driver-app` với biến môi trường
   `EXPO_PUBLIC_DISABLE_DEVICE_LOCATION=true` — cờ này tắt việc app tự lấy
   GPS thật của máy (chỉ có tác dụng trong `__DEV__`), để vị trí kéo-thả từ
   simulator không bị máy thật ghi đè.
3. Đăng nhập app mobile bằng `driver01@vector.test` (mật khẩu thật, tạo
   Session bình thường), bật trạng thái AVAILABLE.
4. Trong simulator, kéo marker của `driver01` lại gần điểm lấy hàng của một
   đơn test — dispatcher-service sẽ offer manifest, app mobile nhận offer qua
   dispatch-socket như một cuốc thật.
5. Chấp nhận cuốc **trên app mobile**, rồi tiếp tục kéo marker trong simulator
   để mô phỏng hành trình tới điểm lấy/giao hàng — quan sát UI hành trình trên
   app cập nhật theo, không cần di chuyển thật ngoài đường.

App mobile thật (đăng nhập bằng mật khẩu, có Session) và simulator (đăng nhập
bằng `simulator-token`, không Session) chạy đồng thời cho cùng một tài khoản
`driver01` mà không đá nhau — đây chính là lý do simulator không dùng
`/v1/auth/login` nữa.
