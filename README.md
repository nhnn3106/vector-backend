# Vector Backend

Backend của **Vector**, nền tảng điều phối vận tải hàng hoá nội thành (TP.HCM). Doanh nghiệp đặt đơn trên web, hệ thống tự gom đơn và chọn xe bằng bài toán định tuyến (VRP), tài xế nhận chuyến và giao hàng trên app di động. Backend lo phần tài khoản, đội xe, đơn hàng, điều phối, vị trí thời gian thực, ví và thanh toán, thông báo, chat và gọi thoại.

Hệ thống gồm 11 microservice. Mọi request từ client đi qua API Gateway; các service nói chuyện với nhau qua HTTP nội bộ (có khoá `X-Internal-Api-Key`) và sự kiện RabbitMQ.

Đây là một trong ba repo của dự án:

| Repo | Vai trò |
| :--- | :--- |
| **vector-backend** (repo này) | Microservice, hạ tầng, CI/CD lên EC2 |
| [vector-admin-web](https://github.com/nhnn3106/vector-admin-web) | Web cho doanh nghiệp và quản trị viên (Next.js) |
| [vector-driver-app](https://github.com/nhnn3106/vector-driver-app) | App tài xế (Expo / React Native) |

## Kiến trúc

```mermaid
flowchart LR
    Web[Web DN / Admin] --> Gateway
    App[App tài xế] --> Gateway
    Sim[driver-simulator] --> Gateway
    Gateway[API Gateway :8080] --> Services[Domain services]
    Services <--> MQ[RabbitMQ]
    Services <--> Redis[(Redis)]
    Services --> PG[(PostgreSQL)]
    Services --> Mongo[(MongoDB)]
    Services --> AI[ai-routing-service] --> OSRM[OSRM]
```

| Service | Công nghệ | Việc chính |
| :--- | :--- | :--- |
| `api-gateway` | NestJS | Xác thực JWT, chặn route nội bộ, proxy HTTP và WebSocket |
| `iam-service` | Spring Boot | Đăng ký, đăng nhập (một phiên mỗi tài khoản), vai trò, KYC tài xế, xác minh SĐT qua Firebase |
| `fleet-service` | Spring Boot | Hồ sơ tài xế, xe, hạn GPLX/đăng kiểm, sự cố (hỏng xe, tai nạn) |
| `order-service` | Spring Boot | Đơn hàng, kiện hàng, báo giá, khuyến mãi, hạng thành viên, chấm sao, báo cáo |
| `dispatcher-service` | NestJS | Gom đơn, gọi VRP, chào chuyến cho tài xế, manifest và điểm dừng, bàn giao giữa tài xế |
| `ai-routing-service` | FastAPI + OR-Tools | Giải VRP (OR-Tools, dự phòng LNS + A\*), chèn đơn vào tuyến, xếp thùng 3D, tính giá |
| `location-service` | NestJS + Socket.IO | Nhận GPS tài xế, truy vấn theo vị trí, đẩy vị trí realtime, bản đồ nhiệt nhu cầu |
| `payment-service` | Spring Boot | Ví, sổ cái, ký quỹ theo đơn, COD, nạp tiền qua Sepay, rút tiền |
| `storage-service` | Spring Boot | Lưu ảnh POD, giấy tờ KYC, có phân quyền truy cập |
| `notification-service` | NestJS | Chuông thông báo trong app và push (Expo/FCM) |
| `chat-service` | NestJS | Chat DN ↔ tài xế, admin ↔ tài xế theo sự cố, tín hiệu gọi thoại WebRTC, trợ lý AI |

Hạ tầng: PostgreSQL (mỗi service một database), MongoDB (location, chat, notification, một phần order), RabbitMQ, Redis, OSRM với dữ liệu bản đồ TP.HCM.

`driver-simulator` là công cụ phát triển (Node.js) giả lập vị trí và thao tác của tài xế, không chạy trong stack mặc định.

## Cấu trúc thư mục

```text
api-gateway/  iam-service/  fleet-service/  order-service/  dispatcher-service/
ai-routing-service/  location-service/  payment-service/  storage-service/
notification-service/  chat-service/      mỗi service một thư mục, có Dockerfile riêng
driver-simulator/        giả lập tài xế
contracts/events/        schema sự kiện RabbitMQ dùng chung
deploy/                  script deploy lên EC2 (deploy.sh, data.sh, restore-db.sh)
scripts/                 seed dữ liệu và kịch bản kiểm thử
docs/  specs/            tài liệu kiến trúc, event contract, đặc tả tính năng
docker-compose*.yml      xem mục bên dưới
```

## Chạy local

Yêu cầu: Docker Desktop (Compose ≥ 2.24), khoảng 8 GB RAM trống cho cả stack.

1. Tạo `.env` từ mẫu rồi điền secret (JWT, khoá nội bộ, Mapbox, Firebase…). Không commit `.env`.

   ```powershell
   Copy-Item .env.example .env
   ```

2. Chuẩn bị dữ liệu OSRM cho TP.HCM (chỉ làm một lần):

   ```powershell
   ./setup-osrm-hcmc.ps1
   ```

3. Bật stack. `docker-compose.local-db.yml` trỏ các service vào Postgres/Mongo chạy trong Docker local (container `vector_pg`, `vector_mongo`):

   ```powershell
   docker compose -f docker-compose.yml -f docker-compose.local-db.yml up -d --build
   ```

4. Gateway chạy ở `http://localhost:8080`. Các cổng service nội bộ không mở ra host.

Seed dữ liệu demo và kịch bản kiểm thử: xem [scripts/TEST_SCENARIOS_GUIDE.md](scripts/TEST_SCENARIOS_GUIDE.md).

### Các file Compose

| File | Dùng khi |
| :--- | :--- |
| `docker-compose.yml` | Stack chính, build từ source |
| `docker-compose.local-db.yml` | Dev local, DB trong Docker máy mình |
| `docker-compose.images.yml` | Máy chủ: chạy image có sẵn trên Docker Hub thay vì build |
| `docker-compose.db.yml` | Máy chủ: Postgres + Mongo chạy cùng máy |
| `docker-compose.prod.yml` | Máy chủ: chỉ mở gateway cho Nginx (127.0.0.1) |
| `docker-compose.data.yml` | Máy dữ liệu riêng: Postgres, Mongo (RabbitMQ, Redis không còn dùng) |
| `docker-compose.remote-data.yml` | Máy dịch vụ trỏ Postgres + Mongo sang máy dữ liệu riêng (socat); RabbitMQ + Redis chạy tại chỗ |

## Kiểm thử

Mỗi service có unit test riêng:

```powershell
cd order-service; ./mvnw test        # các service Spring Boot
cd dispatcher-service; npm test      # các service NestJS
cd ai-routing-service; pytest        # ai-routing-service
```

Kiểm thử tải bằng JMeter và kết quả nằm ngoài repo (thư mục đồ án).

## Triển khai

- **CI** (`.github/workflows/ci.yml`): pull request vào `main` chỉ chạy test của service có thay đổi.
- **CD** (`.github/workflows/main.yml`): merge vào `main` → test → build image đẩy lên Docker Hub (tag `<service>-<sha>`) → SSH vào EC2 chạy `deploy/deploy.sh`.
- Máy chủ: hai EC2 trong cùng VPC, một máy chạy service, một máy chạy dữ liệu (`docker-compose.data.yml`). Nginx + Let's Encrypt đứng trước gateway.

Cấu hình máy chủ nằm trong `deploy/ec2.env` (mẫu ở `deploy/ec2.env.example`).

## Tài liệu thêm

- [docs/README.md](docs/README.md): mục lục tài liệu
- [docs/event-contracts.md](docs/event-contracts.md): danh sách sự kiện RabbitMQ
- [docs/architecture/backend-architecture.html](docs/architecture/backend-architecture.html): sơ đồ kiến trúc
- [payment-service/MIGRATION_RUNBOOK.md](payment-service/MIGRATION_RUNBOOK.md): migration của payment-service
- [driver-simulator/README.md](driver-simulator/README.md): cách dùng bộ giả lập tài xế
- [ai-routing-service/benchmarks/vrp/README.md](ai-routing-service/benchmarks/vrp/README.md): benchmark thuật toán VRP

## Lưu ý

- Secret chỉ đặt trong biến môi trường; `.env.example` chỉ chứa placeholder.
- Không tin danh tính hay `X-Internal-Api-Key` do client gửi lên; gateway tự gắn sau khi xác thực.
- Consumer RabbitMQ phải chịu được việc nhận lại cùng một sự kiện (idempotency, outbox).
- Đổi schema phải qua migration của service đó, không sửa tay trên DB.
