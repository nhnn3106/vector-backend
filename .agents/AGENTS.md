# Vector Backend — Quy tắc bắt buộc (Global Rules)

> Các quy tắc dưới đây **BẮT BUỘC** với mọi phiên làm việc trên `vector-backend`.
> Chúng ưu tiên cao hơn thói quen mặc định. Đọc trước khi sửa bất cứ gì; nếu một
> thay đổi chạm tới nhiều mục, phải thoả tất cả các mục liên quan.

## 0. Đọc trước khi vào việc
1. `.agents/PROJECT_PROGRESS_AND_FLOWS.md` — luồng nghiệp vụ + tiến độ P0–P6 (nguồn đối soát).
2. `.agents/HANDOVER_DISPATCH_FLEXIBLE_2026-09-05.md` — bàn giao đợt điều phối linh hoạt gần nhất.
3. Skill của service đang sửa trong `.agents/skills/` và `.agents/<service>/skills/`.

## 1. Git Workflow (BẮT BUỘC)
- Tuân thủ skill `Git Workflow` ở `.agents/skills/git-workflow/SKILL.md`.
- **Nhánh**: đặt theo tiền tố `<loại>/<service>/<mô-tả-ngắn>`, ví dụ `feature/iam-service/...`,
  `feature/dispatcher-service/...`, `fix/order-service/...`. Đợt gộp nhiều service dùng
  tiền tố `*/global/*`.
- **Commit scope**: khớp service — `(iam-service)`, `(dispatcher)`, `(order-service)`,
  `(payment-service)`, `(admin-web)`… Một commit chỉ nên gói một mối quan tâm.
- **KHÔNG** commit `.env` của service (đã gitignore), file build (`.next/**`, `dist/**`,
  `target/**`), hay khối `ports` service mở tạm để debug local (xem mục 4).
- Ba repo (`vector-backend`, `vector-admin-web`, `vector-driver-app`) là **git repo độc lập**;
  `D:\KLTN` KHÔNG phải git repo. Commit theo từng repo con, không gộp chéo.
- Nếu người dùng chưa yêu cầu commit thì **không tự commit/push**; hỏi trước khi tạo commit.

## 2. Đồng bộ SKILL & tài liệu (Architecture & Doc Sync — BẮT BUỘC)
Khi có bất kỳ thay đổi nào về:
- **Cấu trúc service** (thêm/sửa DB entity, đổi luồng Controller/Service, đổi hợp đồng API), hoặc
- **Cấu hình RabbitMQ** (đổi tên Exchange/Queue/Routing Key, đổi payload sự kiện),

bạn **PHẢI** chủ động cập nhật tài liệu SKILL tương ứng trong `.agents/skills/`
(và `.agents/<service>/skills/`) **trong cùng đợt sửa**, để tài liệu luôn phản ánh
đúng source code. Không để tài liệu trôi khỏi code.

- Mã mới, refactor, và cấu trúc thư mục phải tuân `Tech Convention` skill của service
  (ví dụ `.agents/iam-service/skills/tech-convention/SKILL.md`): quy ước đặt tên,
  đóng gói package, kiến trúc. Không lệch trừ khi người dùng yêu cầu rõ.

## 3. Đồng bộ API Gateway — `proxy.middleware.ts` (BẮT BUỘC)
Khi **tạo hoặc sửa bất kỳ controller/endpoint** ở các microservice (iam, fleet, order,
storage, dispatcher, payment, location, ai-routing, notification, chat), bạn **BẮT BUỘC**
kiểm tra và cập nhật `api-gateway/src/proxy.middleware.ts` để frontend/mobile giao tiếp
được qua Gateway (cổng 8080) mà không dính 404.
- Tuân đúng bảng ánh xạ path (Context Paths Map) định nghĩa trong skill
  `api-gateway-management`.
- Lưu ý `pathRewrite`: IAM dùng `pathRewrite: { '^/api/v1': '/v1' }` (IAM khai `/v1/...`);
  thêm endpoint IAM mới phải khớp quy ước này, nếu không sẽ 404.
- Chỉ `api-gateway` mở cổng ra host (8080). Các cổng nội bộ 8081–8089 đã đóng trong
  `docker-compose.yml`. Nếu cần gọi thẳng một service để debug, mở khối `ports` trong bản
  local nhưng **KHÔNG commit**.

## 4. RabbitMQ Event Registry (BẮT BUỘC)
Khi phát triển tính năng liên quan RabbitMQ (**thêm/sửa Publisher hoặc Consumer**), bạn
**BẮT BUỘC** đọc và cập nhật bảng **Event Registry** ở **mục 5** của
`.agents/skills/rabbitmq-event-management/SKILL.md`, để tài liệu luôn đồng bộ với code.
- Ghi rõ: tên event/routing key, exchange, publisher, (các) consumer, payload.
- Nếu một thay đổi **không** thêm event mới (chỉ tái dùng event sẵn có), ghi chú "no-op"
  vào phần liên quan để phiên sau khỏi phải rà lại.

## 5. Nghiệm thu tối thiểu trước khi coi là xong
- Backend service (NestJS): `npx tsc --noEmit` sạch; test liên quan xanh
  (`npx jest <spec> --runInBand --forceExit`).
- Backend service (Spring): build + test module liên quan xanh.
- Sau khi dựng lại stack: `curl -i http://localhost:8080/api/v1/wallets/user/1` phải trả **401**
  (chứng tỏ lớp xác thực còn nguyên). Ra 200 = auth hỏng, dừng sửa trước khi đi tiếp.
- Cập nhật tài liệu (mục 2/3/4) trước khi đóng đợt việc.
