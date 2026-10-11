# Vector Backend

Vector Backend là hệ thống backend dạng microservices cho nền tảng logistics Vector. Hệ thống quản lý danh tính, đội xe, đơn hàng, điều phối, vị trí thời gian thực, thanh toán, lưu trữ chứng từ, thông báo và trò chuyện. Luồng vào công khai đi qua API Gateway; các service nội bộ trao đổi bằng HTTP có xác thực và sự kiện RabbitMQ.

Tài liệu này được đối chiếu với source hiện hành ngày **2026-10-04**. Khi tài liệu và code mâu thuẫn, code, migration, cấu hình runtime và test là nguồn sự thật ưu tiên.

## Tổng quan hệ thống

```mermaid
flowchart LR
    Client[Web / Driver App / Simulator] --> Gateway[API Gateway :8080]
    Gateway --> Core[Domain services]
    Core <--> Events[RabbitMQ]
    Core <--> Cache[Redis]
    Core --> Data[(PostgreSQL / MongoDB)]
    Core --> Routing[AI Routing / OSRM]
```

Chỉ `api-gateway` mở cổng ứng dụng `8080` ra host trong cấu hình Docker Compose mặc định. Các cổng service nội bộ được đóng để tránh bỏ qua lớp xác thực và kiểm soát định tuyến của Gateway. RabbitMQ và Redis vẫn có cổng hạ tầng phục vụ môi trường phát triển.

## Thành phần chính

| Nhóm | Thành phần | Công nghệ | Trách nhiệm chính |
| :--- | :--- | :--- | :--- |
| Edge | `api-gateway` | NestJS | Xác thực request, chặn route nội bộ và proxy tới service đích |
| Identity | `iam-service` | Spring Boot | Người dùng, vai trò, xác thực, session và vòng đời tài khoản tài xế |
| Logistics | `fleet-service` | Spring Boot | Hồ sơ tài xế, phương tiện, trạng thái vận hành và sự cố |
| Logistics | `order-service` | Spring Boot | Đơn hàng, kiện hàng, trạng thái giao nhận và lịch sử |
| Logistics | `dispatcher-service` | NestJS | Manifest, offer, stop, điều phối và trạng thái thực thi chuyến |
| Routing | `ai-routing-service` | FastAPI | Tối ưu tuyến, chèn đơn, định giá và kiểm tra sức chứa 3D |
| Routing | `osrm` | OSRM | Thời lượng và khoảng cách tuyến đường trong môi trường local |
| Realtime | `location-service` | NestJS | Vị trí tài xế, geospatial lookup và kênh realtime |
| Finance | `payment-service` | Spring Boot | Ví, ledger, ký quỹ, payout và COD settlement |
| Supporting | `storage-service` | Spring Boot | Upload và truy cập chứng từ có phân quyền |
| Supporting | `notification-service` | NestJS | Thông báo trong hệ thống và push notification |
| Supporting | `chat-service` | NestJS | Hội thoại và tin nhắn |

`driver-simulator` là công cụ phát triển, không phải một service trong stack Docker Compose mặc định.

## Khởi động local

### Yêu cầu

- Docker Engine và Docker Compose.
- PostgreSQL và MongoDB có thể truy cập từ các container. Hai database này không được tạo bởi `docker-compose.yml` hiện tại.
- File `.env` ở thư mục gốc với các secret và endpoint hợp lệ. Không commit `.env`.

Tạo file cấu hình từ mẫu nếu chưa có, sau đó thay toàn bộ placeholder bắt buộc:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Kiểm tra cấu hình trước khi chạy stack:

```powershell
docker compose config
docker compose up -d --build
docker compose ps
```

Theo dõi Gateway khi cần chẩn đoán request:

```powershell
docker compose logs -f api-gateway
```

Điểm vào ứng dụng mặc định là `http://localhost:8080`. Không mở trực tiếp cổng của service nội bộ trong cấu hình được commit; nếu cần debug, chỉ sửa bản local và không đưa thay đổi đó lên repository.

## Tài liệu

- [Documentation index](docs/README.md): phạm vi, trạng thái và quy tắc duy trì tài liệu.
- [Backend architecture visual](docs/architecture/backend-architecture.html): sơ đồ HTML bổ trợ; luôn đối chiếu lại với source.
- [Test scenarios guide](scripts/TEST_SCENARIOS_GUIDE.md): các kịch bản seed và kiểm thử tích hợp.
- [Payment migration runbook](payment-service/MIGRATION_RUNBOOK.md): quy trình migration dành riêng cho Payment Service.
- [Driver simulator](driver-simulator/README.md): cách dùng công cụ mô phỏng tài xế.

## Nguyên tắc an toàn

- Mọi secret dùng giá trị môi trường; chỉ commit placeholder trong `.env.example`.
- Client không được tin cậy để tự cung cấp identity hoặc `X-Internal-Api-Key`.
- Event consumer phải chịu được redelivery; các luồng quan trọng dùng idempotency, outbox hoặc deduplication theo contract của từng service.
- Các thay đổi schema phải đi qua migration tương ứng, không dựa vào cập nhật thủ công trên database dùng chung.
