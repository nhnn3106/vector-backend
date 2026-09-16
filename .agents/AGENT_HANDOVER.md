# Bàn giao cho phiên làm việc sau

Tài liệu này tóm tắt hai đợt thay đổi lớn thực hiện ngày **26/08/2026**, trải trên
cả ba repository (`vector-backend`, `vector-admin-web`, `vector-driver-app`).
Đọc trước khi chạm vào xác thực hoặc payment-service.

---

## 0. Bối cảnh

Dự án đặt hạn hoàn thiện **15/10/2026** (~7 tuần kể từ 26/08). Kế hoạch chia
thành 7 sprint tuần; bản đầy đủ nằm ở `Lộ Trình Hoàn Thiện Vector.html` tại thư
mục gốc workspace. Ba quyết định đã chốt:

1. **Không làm ứng dụng khách hàng cá nhân (C2C)** — dồn cho cổng doanh nghiệp B2B.
2. **Bảo mật hai lớp**: api-gateway xác minh JWT *và* mỗi service Spring tự kiểm.
3. **Cắt khỏi phạm vi**: chat khách↔tài xế, dashboard thống kê đa chiều, phân
   quyền chi tiết theo `Permission`, và toàn bộ nhóm mở rộng trong
   `future_features_roadmap.md` (heatmap, surge động, voucher, CRM, gọi thoại, H3).

Sprint đã hoàn tất: **S1 (bảo mật)** và **S4 (tài chính)**. S4 được làm sớm hơn
lịch theo yêu cầu. Sprint kế tiếp theo kế hoạch là **S2 — đóng checklist mobile**.

---

## 1. Xác thực toàn hệ thống (S1)

### Mô hình

```
Client ──JWT──> api-gateway ──xoá header giả mạo, gắn X-User-Id/X-Roles──> service
                                                                             │
Service nội bộ ──X-Internal-Api-Key──────────────────────────────────────────┘
```

Mỗi service Spring **tự kiểm chữ ký JWT**, không tin header danh tính của
gateway. Lý do: nếu ai đó chạm thẳng được vào cổng nội bộ thì gateway không bảo
vệ được gì.

### Những gì đã có

| Thành phần | Trạng thái |
| :--- | :--- |
| `api-gateway/src/middleware/auth.middleware.ts` | Xác minh HS256 bằng `node:crypto`, không thêm dependency. 21 test trong `auth.middleware.spec.ts`. |
| `{fleet,order,payment,storage}-service/.../security/JwtAuthenticationFilter.java` | Cùng một file, chép 4 lần, chỉ khác package. |
| `{fleet,order,payment,storage}-service/.../security/SecurityConfig.java` | `anyRequest().authenticated()`, entry point trả 401 JSON. |
| `location-service/.../location.gateway.ts` | Xác thực bắt tay + phát theo phòng `driver:{id}`. |
| `dispatcher-service/.../dispatch.gateway.ts` | Xác thực bắt tay, ràng buộc danh tính tài xế. |

### Ba quy tắc không được phá

1. **Gateway xoá `x-user-id`, `x-roles`, `x-internal-api-key`** khỏi mọi request
   từ ngoài vào, *trước* mọi thứ khác, kể cả trên đường dẫn công khai. Bỏ bước
   này là ai cũng tự khai được mình là `SUPER_ADMIN`.
2. **`INTERNAL_API_KEY` phải giống nhau ở mọi máy.** Nó nằm trong `.env` (đã
   gitignore), không phải `.env.example`. Lệch giá trị là điều phối chết vì
   dispatcher bị fleet/order trả 401.
3. **Thiếu `JWT_SECRET` thì service không khởi động** — fail-fast có chủ ý.
   Tương tự với `SEPAY_WEBHOOK_API_KEY` ở payment-service.

### Đường dẫn công khai

Gateway: `/v1/auth/*`, `/api/v1/auth/*`, `/api/v1/sepay/*`, webhook Sepay,
swagger, và các đường socket (tự xác thực trong gateway riêng của chúng).
Spring: `/v3/api-docs/**`, `/swagger-ui/**`, `/actuator/**`, `/error`.

### Cạm bẫy đã gặp

Khi bật xác thực, mọi lời gọi **không kèm token** đều gãy. Đã vá:

- `vector-admin-web`: 7 chỗ `fetch('/api/...')` → dùng helper `src/lib/authFetch.ts`.
- `vector-driver-app`: nhiều `axios.get/post` gọi thẳng service → gắn interceptor
  lên instance axios mặc định trong `src/api/client.ts`. `apiClient` tạo bằng
  `axios.create` nên **không** thừa hưởng, không có chuyện gắn token hai lần.
- `storageApi.uploadImage`: bước xin presigned URL nay kèm token; bước PUT lên S3
  thì không cần vì đã có chữ ký trong URL.

### Việc còn nợ của S1

**Chưa bỏ ánh xạ cổng 8081–8088** trong `docker-compose.yml`. Lý do: driver app
trỏ thẳng vào từng cổng trong `src/constants/config.ts`, và `next.config.ts` của
admin-web cũng rewrite thẳng tới từng service chứ không qua gateway. Đóng cổng
bây giờ là gãy cả hai client. Phải chuyển hai client sang đi hết qua gateway
8080 trước. Chỉ cổng OSRM (5000) đã đóng.

---

## 2. Hoàn thiện payment (S4)

### Khoá ví — đọc kỹ phần này

Trước đây mỗi phía gọi payment-service bằng một loại id khác nhau, dẫn tới một
người có thể có nhiều ví:

| Phía gọi | Id dùng |
| :--- | :--- |
| app tài xế, event `order.delivered` | id hồ sơ **Fleet** |
| order-service | `Math.abs(customerId.getMostSignificantBits())` |
| token JWT | id người dùng **IAM** |

Cái thứ hai là hàm băm **mất mát và một chiều**: cổng doanh nghiệp không thể tra
ngược ra ví của chính mình, và hai UUID khác nhau có thể rơi vào cùng một ví.

**Khoá chuẩn hiện tại là id người dùng IAM.** Chuẩn hoá diễn ra ngay tại cửa ngõ
payment-service qua `service/WalletKeyResolver.java`: id hồ sơ Fleet được hỏi
ngược fleet-service ra chủ sở hữu (có cache), id khác giữ nguyên. Nhờ vậy client
cũ **không phải sửa dòng nào**.

Điểm chuẩn hoá duy nhất khi tạo ví là `WalletService.getOrCreateWallet`. Nếu
thêm đường tạo ví mới, phải đi qua đó hoặc tự gọi `walletKeyResolver.canonical`.

**Hai chỗ cố ý KHÔNG chuẩn hoá** — đừng "sửa" nhầm:

- `MarginLoanService.checkEligibility` hỏi dispatcher bằng id hồ sơ Fleet, vì đó
  là id dispatcher hiểu. Chỉ phần ví mới dùng khoá chuẩn.
- `WalletController.findCodLockedDrivers` trả về đúng id mà dispatcher đưa vào,
  không phải khoá đã chuẩn hoá, nếu không dispatcher không đối chiếu được.

> **Quan trọng:** ví cũ khoá theo id Fleet hoặc theo số băm giờ **mồ côi**. Phải
> `docker compose down -v` rồi seed lại, nếu không số dư demo biến mất và dễ bị
> tưởng là lỗi.

### Rút tiền

Vòng đời trong `service/WithdrawalService.java`:

```
Tạo lệnh  → balance giảm, holdBalance tăng   (tiền CHƯA rời ví)
Duyệt     → holdBalance giảm                 (tiền rời ví hẳn)
Từ chối   → holdBalance → balance            (trả lại nguyên vẹn)
```

Quy tắc nghiệp vụ: **còn nợ COD thì không được rút.** Tiền thu hộ là tiền công
ty đang nằm trong tay tài xế; cho rút phần cước trước là mở đường thất thoát.
Thêm: tối thiểu 50.000 đ, phí 5.500 đ (cấu hình qua
`app.withdrawal.min-amount` / `app.withdrawal.fee`), mỗi lúc chỉ một lệnh chờ,
khoá Redis chống bấm liên tục.

Thông tin ngân hàng được **chụp lại** vào `WithdrawalRequest` chứ không tham
chiếu `BankAccount`, vì người dùng có thể sửa hoặc xoá tài khoản sau đó còn
chứng từ đối soát thì phải giữ nguyên.

11 test ở `src/test/.../WithdrawalServiceTest.java` phủ **các nhánh chặn**, không
phải nhánh happy path.

### Vay ký quỹ

`checkDriverTierEligibilityMock` (trả cứng 35 ngày/60 chuyến cho mọi người) đã
bị thay bằng số liệu thật từ endpoint mới của dispatcher:

```
GET /api/v1/drivers/:driverId/stats
→ { driverId, completedManifests, firstManifestAt, daysActive }
```

Đếm manifest `COMPLETED` và ngày kể từ chuyến đầu tiên. Ngưỡng cấu hình qua
`app.margin-loan.min-days-active` / `min-completed-trips` (mặc định 30/50).
Không tra được thống kê thì **từ chối** — cho vay dựa trên số liệu không xác
minh được là rủi ro tài chính thật.

### Chặn điều phối khi âm quỹ

Dispatcher gọi `POST /api/v1/wallets/cod-locked` một lần mỗi lượt điều phối (một
truy vấn cho cả danh sách) và loại tài xế bị khoá COD khỏi vòng chọn. Nếu
payment không trả lời thì trả về tập rỗng — chặn nhầm cả đội xe vì một service
phụ im lặng còn tệ hơn bỏ sót một tài xế.

### Bốn lỗi đã vá trong payment

1. **Toàn bộ endpoint ví không kiểm quyền.** Chỉ cần biết id là xem được ví
   người khác, và `POST /advance-t0` cho phép **ứng tiền trên ví người khác**.
   Nay mọi endpoint đi qua `security/WalletAccessGuard`.
2. **Webhook Sepay có cửa hậu**: `else if ("sepay-secret-key-123".equals(key))
   isAuthorized = true` cộng với đúng chuỗi đó làm giá trị mặc định trong
   properties — ai quên set biến môi trường là bất kỳ ai cũng tự nạp tiền được.
   Đã bỏ cả đường dự phòng lẫn giá trị mặc định.
3. **`setup-mock` không hề ghi xuống DB** — controller gọi setter trên thực thể
   đã detached ngoài transaction. Đã chuyển vào `WalletService.setupDemoWallet`
   và giới hạn `@Profile("dev")`.
4. **`order-service` cứng `http://localhost:8084`** — trong docker nó tự gọi
   chính mình, luồng giữ/hoàn tiền PREPAID chết âm thầm. Nay dùng
   `payment-service.url`.

Ngoài ra sổ cái waterfall (`CashflowAllocationService`) trước đây ghi
`balanceBefore == balanceAfter` ở mọi bước trung gian, tức vô nghĩa. Nay mỗi bút
toán bám đúng pot mà nó thay đổi (nợ COD, dư nợ vay, số dư).

### Giao diện

- **Driver app**: `WithdrawScreen` thay số dư cứng `1250000` bằng ví thật, thêm
  `BankAccountsScreen` quản lý tài khoản nhận tiền.
- **Admin web**: `/admin/withdrawals` duyệt lệnh rút (có cột "chờ bao lâu rồi").
- **Cổng doanh nghiệp**: `/dashboard/wallet` — số dư, tiền đang giữ, tiền thu hộ
  chờ về, QR nạp VietQR, sổ giao dịch. Nội dung chuyển khoản `VEC NAP {userId}`
  khớp mẫu mà `SepayWebhookController` đang nhận dạng.

---

## 3. Trạng thái kiểm chứng

Đã verify tới mức biên dịch và unit test:

- 4 service Spring `mvn compile` sạch
- api-gateway / dispatcher / location `nest build` sạch
- payment 11 test pass, api-gateway 21 test pass
- admin-web `next build` 19/19 route
- driver app không phát sinh lỗi type mới (36 lỗi còn lại là có sẵn, nằm ở
  component mẫu Expo chưa dùng và `services/LocationService.ts` cũ)

**Chưa chạy runtime end-to-end.** Cổng nghiệm thu cần chạy:

```bash
docker compose down -v && docker compose up -d --build
curl -i http://localhost:8084/api/v1/wallets/user/1   # phải ra 401
```

Rồi diễn lại luồng: đăng nhập web → đặt đơn → điều phối → tài xế nhận trên app →
bắn GPS → web thấy xe chạy → chụp POD → đơn `DELIVERED`.

---

## 4. Việc kế tiếp

> **Cập nhật 05/09/2026.** Tiến độ theo 7 giai đoạn P0–P6 của lộ trình đã được
> đối soát lại với code `develop` hiện tại — xem **mục 8 mới trong
> `PROJECT_PROGRESS_AND_FLOWS.md`**. Tóm tắt: P0/P2/P4 xong (P2, P4 làm sớm),
> P1 đang làm, P3 mới xong phần thông báo (Expo Push), P5/P6 gần như chưa. ⚠️ Mô
> hình COD đã đổi 03/09 (gộp `codAmount`→`declaredValue`, gỡ nợ COD) — các mục
> nói về COD/cod-locked/cod-outstanding bên dưới đã lỗi thời.

> **Cập nhật 28/08/2026.** Đã rà soát lại toàn bộ sau đợt merge 27/08 của Nhân
> — kết quả và các lỗi còn treo nằm ở `.agents/CODE_REVIEW_2026-08-28.md`. Đọc
> file đó trước file này.

Còn lại của S4:

- ~~Danh sách COD chưa nộp cho admin~~ — **xong 28/08**:
  `GET /api/v1/wallets/cod-outstanding` + trang `/admin/cod-outstanding`.
- ~~Cấu hình bảng giá~~ — **xong 28/08**: các hằng số trong `pricing_service.py`
  chuyển sang `ai-routing-service/app/config/pricing_config.py`, đọc từ biến
  môi trường `PRICING_*`. Đây là cấu hình theo môi trường, **không phải** bảng
  giá admin sửa được trên web — muốn vậy phải có chỗ lưu (DB) và một trang
  quản trị, chưa làm.

**S4 đã đóng.** Sprint kế tiếp là **S2 — đóng checklist mobile**: màn "Nhận đơn"
cho tài xế (thanh tab đã có icon `Discovery` nhưng chưa có screen nào đăng ký),
xác nhận đến nơi kiểm ở phía server thay vì chỉ tin khoảng cách app tự tính,
bảng điều khiển sửa lat/lng cho môi trường dev, và bộ test cho luồng từ chối +
bin-packing của dispatcher (service phức tạp nhất mà đang có 0 file spec).

Hai việc nợ ngoài sprint đã dọn xong trong phiên 28/08: các mục 2.1–2.7 của
`.agents/CODE_REVIEW_2026-08-28.md`, và đóng ánh xạ cổng 8081–8089 trong
`docker-compose.yml`. Chỉ còn `api-gateway` (8080), redis và rabbitmq mở ra host.

Việc còn lại **chỉ chạy được khi có môi trường thật** — xem mục 4 của file rà
soát: dựng `docker compose up` rồi kiểm KYC qua gateway, tải giấy phép lúc đăng
ký, và soát xem còn client nào ngầm gọi cổng nội bộ không.
