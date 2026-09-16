# Chuẩn bị demo báo cáo tiến độ

Viết ngày **28/08/2026** cho buổi báo cáo **tuần 31/08 – 06/09/2026** (ngày chính
xác: _cần điền_). Yêu cầu của buổi báo cáo: **demo các chức năng chính của hệ
thống**.

Đọc theo thứ tự: file này → `AGENT_HANDOVER.md` → `CODE_REVIEW_2026-08-28.md` →
`PROJECT_PROGRESS_AND_FLOWS.md`.

---

## 0. Rủi ro lớn nhất, đọc trước khi làm bất cứ gì

**Hệ thống chưa từng được chạy end-to-end kể từ 26/08.** Từ đó tới nay có ba đợt
thay đổi chồng lên nhau:

1. 26/08 — S1 (bật xác thực toàn hệ thống) và S4 (tài chính)
2. 27/08 — Nhân merge luồng huỷ đơn / trả hàng, chuyển hai client sang gateway
3. 28/08 — sửa 7 lỗi trong phần Nhân viết, đóng cổng nội bộ, thêm 2 tính năng

Mọi thứ mới chỉ được kiểm tới mức **biên dịch và unit test**. Việc số một của
phiên tiếp theo là dựng hệ thống lên và đi hết luồng, **không phải viết thêm mã**.
Còn khoảng một tuần, đủ để sửa nếu vỡ — nhưng chỉ khi phát hiện sớm.

Ba chỗ có khả năng vỡ cao nhất, theo thứ tự:

| Chỗ | Vì sao | Dấu hiệu |
| :--- | :--- | :--- |
| Cổng nội bộ 8081–8089 vừa đóng | Client nào còn ngầm gọi thẳng sẽ chết | `ECONNREFUSED` ở console trình duyệt / app |
| Ví bị mồ côi sau đổi khoá ví (S4) | Ví cũ khoá theo id Fleet hoặc số băm | Số dư demo bằng 0 dù đã seed |
| `/api/v1/admin/kyc/*` vừa đổi đường | Sửa 28/08, chưa chạy thật lần nào | Trang KYC trắng hoặc 404 |

---

## 1. Trạng thái mã nguồn

**Toàn bộ thay đổi ngày 28/08 đang nằm trong working tree, CHƯA commit.** Ba repo
đều ở nhánh `develop`.

Nếu `git status` sạch trơn ở cả ba repo thì có người đã commit hộ — đọc
`git log` để biết, đừng làm lại từ đầu.

Thay đổi 28/08 gồm:

- `vector-backend`: order-service (hoàn tiền khi huỷ, cờ huỷ cả đơn),
  api-gateway (pathRewrite cho IAM, mở nhánh upload đăng ký), dispatcher
  (truy vấn manifest khi huỷ), payment-service (bảng COD chưa nộp),
  storage-service (endpoint upload lúc đăng ký), ai-routing-service (bảng giá
  cấu hình được), `docker-compose.yml` (đóng cổng 8081–8089), 3 file trong
  `.agents/`
- `vector-admin-web`: trang `/admin/cod-outstanding` (mới), sửa `next.config.ts`,
  `dashboard/history`, `register-business`
- `vector-driver-app`: **không đụng tới**

---

## 2. Dựng hệ thống

```bash
cd D:/KLTN/project/vector-backend
docker compose down -v && docker compose up -d --build
```

`down -v` là **bắt buộc**, không phải cho sạch sẽ: ví tạo trước lần đổi khoá ví ở
S4 khoá theo id hồ sơ Fleet hoặc theo một số băm, nay mồ côi. Không xoá volume
thì số dư demo biến mất và rất dễ tưởng là lỗi mới.

Trước khi chạy, kiểm `.env` gốc của `vector-backend` có đủ `JWT_SECRET` và
`INTERNAL_API_KEY` (giá trị phải giống nhau ở mọi service — chúng được truyền
xuống từ cùng một biến nên chỉ cần đặt một lần). Thiếu là service không khởi
động, có chủ ý.

Cổng ra host bây giờ **chỉ còn** `8080` (api-gateway), redis và rabbitmq. Nếu cần
gọi thẳng một service để debug (swagger chẳng hạn), bỏ comment khối `ports` của
service đó trong bản local — xem ghi chú đầu `docker-compose.yml` — nhưng **đừng
commit**.

### Ba file `.env` local phải kiểm trước khi `up` *(bổ sung 28/08, sau lần dựng thật)*

> **⚠️ Cập nhật 05/09/2026 — mục này đã lỗi thời một phần.** Commit `1752ff6` (03/09)
> đã **gộp toàn bộ biến môi trường của các service về `.env` gốc** của
> `vector-backend` cho docker compose. Bảng "hai file làm service chết" bên dưới
> viết cho cấu hình cũ (mỗi service một `.env`). Nay chỉ cần bảo đảm **`.env` gốc**
> đủ biến (bao gồm `SPRING_DATA_MONGODB_URI`, các `MONGODB_*` của location, cùng
> `JWT_SECRET` / `INTERNAL_API_KEY` / `SEPAY_WEBHOOK_API_KEY`). Kiểm lại
> `docker-compose.yml` để biết biến nào compose truyền xuống, biến nào còn đọc từ
> file service.

Các `.env` của từng service đều **gitignore**, nên bản trên máy này đã cũ so với
compose. Hai file làm service chết hẳn khi dựng lần đầu:

| File | Thiếu gì | Triệu chứng |
| :--- | :--- | :--- |
| `order-service/.env` | `SPRING_DATA_MONGODB_URI` | crash-loop, `Could not resolve placeholder`. Compose **cố ý không** khai biến này (xem comment ở khối `order-service`), nên phải có trong file local. Lấy giá trị từ `ORDER_MONGO_URI` ở `.env` gốc. |
| `location-service/.env` | `MONGODB_*` còn trỏ `MONGODB_HOST=mongodb` | `getaddrinfo EAI_AGAIN mongodb` — tên container Mongo cục bộ đã bỏ, nay dùng Atlas. Chép `MONGODB_HOST/PORT/NAME/USER/PASSWORD` từ `.env` gốc. Chưa sửa thì service không khởi động xong và socket vị trí trả **504** qua gateway. |

Bản cũ giữ ở `location-service/.env.bak-28-08`.

**`docker compose down -v` KHÔNG xoá được ví mồ côi.** Postgres là Neon và Mongo
là Atlas — đều trên mây. Volume docker chỉ có `redis_data` và `rabbitmq_data`,
nên `-v` chỉ dọn Redis và RabbitMQ. Ví cũ vẫn nằm nguyên trong Neon, và
`DataSeeder` là idempotent nên seed lại cũng không đụng tới. Vẫn nên chạy `-v`
(Redis giữ cache `WalletKeyResolver` và khoá GEO cũ), nhưng **số dư demo phải
tự nạp lại** — xem mục 3.

**Build tuần tự, đừng build song song.** `.wslconfig` giới hạn WSL2 ở 6 GB RAM;
`docker compose up --build` dựng 11 image cùng lúc (5 Maven + 4 npm + 1 pip) làm
hết RAM và **giết luôn Docker engine giữa chừng**. Dùng:

```bash
export COMPOSE_BAKE=false COMPOSE_PARALLEL_LIMIT=1
for s in api-gateway iam-service fleet-service order-service payment-service storage-service location-service dispatcher-service ai-routing-service notification-service chat-service; do docker compose build "$s" || echo "LOI $s"; done
docker compose up -d
```

Tuần tự mất ~3,5 phút cho cả 11 image; song song thì chưa xong một image sau 13 phút.

### Cổng nghiệm thu nhanh

```bash
curl -i http://localhost:8080/api/v1/wallets/user/1
```

Phải ra **401**. Ra 200 nghĩa là lớp xác thực đã hỏng ở đâu đó — dừng lại, sửa
trước khi đi tiếp.

---

## 3. Tài khoản demo

Do `iam-service/config/DataSeeder` tạo khi `SEED_DEMO_DATA=true`.

| Vai trò | Tài khoản | Mật khẩu |
| :--- | :--- | :--- |
| Quản trị | `admin@vector.com` | `admin` |
| Doanh nghiệp | `business01@vector.test` … `business05@vector.test` | `VectorDemo123!` |
| Tài xế | `driver01@vector.test` … `driver05@vector.test` | `VectorDemo123!` |

**Nạp số dư ví cho bước 6.** Ví mới luôn bắt đầu từ 0 (xem mục 2). Đăng nhập
`admin@vector.com` lấy token, lấy `userId` từ claim `sub` của token
`business01`, rồi `POST /api/v1/wallets/user/{userId}/setup-mock` với thân
`{"balance": 20000000, "creditLimit": 5000000}` và header `Authorization` của
admin. Script `smoke.sh` in sẵn `userId` của `business01`.

Endpoint này mang `@Profile("dev")` nhưng **chú thích đó không có tác dụng** —
Spring chỉ đọc `@Profile` ở mức bean, không đọc trên method `@RequestMapping`,
và compose cũng không đặt `SPRING_PROFILES_ACTIVE`. Đã kiểm bằng lời gọi thật:
trả 200. Tiện cho demo, nhưng là nợ phải trả sau 06/09.

Driver simulator (giả lập tài xế chạy trên bản đồ) chạy ở cổng **9091**, dùng
chính các tài khoản `driver0x` trên.

---

## 4. Kịch bản demo

Diễn theo đúng thứ tự này; mỗi bước là một chức năng chính.

1. **Đăng ký và duyệt KYC** — đăng ký một doanh nghiệp mới trên admin-web (có
   tải giấy phép kinh doanh), rồi đăng nhập `admin@vector.com` vào `/admin/kyc`
   để duyệt. *Cả hai đầu đều vừa sửa 28/08, kiểm sớm.*
2. **Đặt đơn B2B** — đăng nhập `business01`, lấy báo giá rồi tạo đơn. Báo giá do
   `ai-routing-service` tính từ quãng đường thật (OSRM), không phải số cứng.
3. **Điều phối tự động** — `/admin/dispatch`: gom đơn theo cụm điểm lấy, gọi VRP,
   sinh manifest và chào tài xế.
4. **Tài xế nhận chuyến** — trên driver app hoặc simulator: nhận offer, bắn GPS.
   Quay lại web xem xe chạy trên bản đồ theo thời gian thực.
5. **Giao hàng và chứng từ** — xác nhận đến nơi, chụp ảnh POD, hoàn tất. Đơn
   chuyển `DELIVERED`, ảnh và ghi chú lưu vào lịch sử đơn.
6. **Tài chính** — `/dashboard/wallet` (ví doanh nghiệp, QR nạp tiền, sổ giao
   dịch), `/admin/withdrawals` (duyệt lệnh rút), `/admin/cod-outstanding` (COD
   chưa nộp — **mới 28/08**, chưa chạy thật lần nào).
7. **Huỷ đơn và trả hàng** — chức năng mới của Nhân: huỷ đơn chưa lấy thì hàng
   được huỷ và hoàn tiền; huỷ đơn đã lên xe thì sinh điểm trả hàng về kho.

> **⚠️ Cập nhật 05/09/2026 — mô hình COD đã đổi (commit `877182a`, 03/09).** Bước 6
> không còn màn "quyết toán COD / nộp tiền hàng qua QR" và trang `/admin/cod-outstanding`
> (đã gỡ). Nay khi đơn COD `DELIVERED`, ký quỹ tài xế được chuyển thẳng vào ví
> doanh nghiệp. Không khai `codAmount` riêng khi đặt đơn COD nữa — tiền thu hộ = tổng
> `declaredValue`. Xem `PROJECT_PROGRESS_AND_FLOWS.md` mục 4 khi giải thích cho hội đồng.

Bảng ánh xạ trạng thái task → trạng thái đơn nằm ở
`PROJECT_PROGRESS_AND_FLOWS.md` mục 2.4 — cần khi giải thích timeline trên màn
hình cho hội đồng.

---

## 5. Ba việc cần xác minh, kèm cách kiểm

Trích từ mục 4 của `CODE_REVIEW_2026-08-28.md`:

1. **KYC qua gateway** — đường đi mới là
   `admin-web /api/v1/admin/kyc/*` → gateway → `pathRewrite ^/api/v1 → /v1` →
   IAM `/v1/admin/kyc/*`. Trước 28/08 chỗ này 404.
2. **Tải giấy phép lúc đăng ký** — `/v1/upload/registration/business-license/presigned-url`
   là đường public duy nhất của storage-service. Kiểm tệp thật lên được S3, và
   kiểm ngược lại rằng `/api/v1/upload/driver/license/presigned-url` vẫn trả 401
   khi không có token.
3. **Không còn ai gọi cổng nội bộ** — mở DevTools trong lúc diễn hết luồng, tìm
   request nào trỏ tới `:8081`–`:8089`. Trên driver app thì xem log Metro.

---

## 6. Nếu có thời gian dư

Chỉ làm sau khi luồng demo đã chạy được từ đầu tới cuối:

- Sprint kế tiếp là **S2 — đóng checklist mobile**: màn "Nhận đơn" cho tài xế
  (thanh tab đã có icon `Discovery` nhưng chưa có screen nào đăng ký), xác nhận
  đến nơi kiểm ở phía server thay vì tin khoảng cách app tự tính, và bộ test cho
  dispatcher (service phức tạp nhất, đang có 0 file spec).
- Chi tiết ở `AGENT_HANDOVER.md` mục 4.

**Đừng bắt đầu S2 trước khi demo chạy được.** Một chức năng dở dang không cứu
được buổi báo cáo; một luồng chạy trót lọt thì có.
