# 📦 Hướng Dẫn Triển Khai: Tự Động Phân Chuyến & Gom Đơn (Standard Auto-Dispatching)

Tài liệu này cung cấp toàn bộ quy trình thiết lập (**Setup**), các giai đoạn triển khai (**Phases**), giải thuật tối ưu tuyến đường (**VRP Algorithm**) và giải thích chi tiết mã nguồn (**Code Explanation**) cho bài toán gom đơn và phân chuyến tự động (`STANDARD` Delivery) trong hệ thống **Vector Logistics Backend**.

---

## 🏛️ 1. Tổng Quan Kiến Trúc & Luồng Nghiệp Vụ

```mermaid
flowchart TD
    A["1. Danh sách Đơn Hàng (Order Service: 8083)<br/>Status: CREATED | Loại: STANDARD"] --> C
    B["2. Danh sách Tài xế & Xe (Fleet Service: 8082)<br/>Status: AVAILABLE | Tải trọng xe"] --> C
    C["3. Dispatcher Service (NestJS: 8086)<br/>Bộ điều phối gom đơn & Lập kế hoạch"] -->|Gửi tập đơn & đội xe| D
    D["4. AI Routing Service (FastAPI: 8087)<br/>Thuật toán VRP & Ma trận Khoảng cách"] -->|Trả về cụm đơn & Thứ tự Stops tối ưu| C
    C -->|Tạo bản ghi Manifest| E["5. Manifest (Bảng Kê Chuyến Hàng)"]
    E -->|Bắn Event: order.assigned| A
    E -->|Bắn Event: manifest.created| F["6. Fleet Service: Tự tạo chuỗi Tasks<br/>Stop 1 ➔ Stop 2 ➔ Stop 3..."]
```

### Các microservices tham gia:
1. **`order-service` (Port 8083 - Spring Boot)**: Nguồn cung cấp các đơn hàng chờ gom (`status: CREATED`).
2. **`fleet-service` (Port 8082 - Spring Boot)**: Nguồn cung cấp tài xế & xe đang rảnh (`status: AVAILABLE`), nhận kết quả để tạo Task.
3. **`ai-routing-service` (Port 8087 - Python FastAPI)**: "Bộ não tính toán" - Giải bài toán VRP (Vehicle Routing Problem) gom đơn và sắp xếp lộ trình ngắn nhất.
4. **`dispatcher-service` (Port 8086 - NestJS)**: "Nhạc trưởng điều phối" - Thu thập dữ liệu từ Order/Fleet, gọi AI Routing, tạo chuyến (`Manifest`) và phát event qua RabbitMQ.
5. **`rabbitmq` (Port 5672 - AMQP Broker)**: Kênh truyền thông điệp bất đồng bộ kết nối các dịch vụ.

---

## ⚙️ 2. Hướng Dẫn Cài Đặt Môi Trường (Setup Guide)

### 2.1 Yêu Cầu Tiên Quyết (Prerequisites)
* **Java JDK 21**
* **Node.js 20+ & npm / pnpm**
* **Python 3.10+ & pip**
* **Docker & Docker Compose**

### 2.2 Cấu Hình Biến Môi Trường (`.env`)

#### A. Tại `ai-routing-service` (`.env`):
```properties
PORT=8087
HOST=0.0.0.0
```

#### B. Tại `dispatcher-service` (`.env`):
```properties
PORT=8086
ORDER_SERVICE_URL=http://localhost:8083
FLEET_SERVICE_URL=http://localhost:8082
AI_ROUTING_SERVICE_URL=http://localhost:8087
RABBITMQ_URL=amqp://admin:rabbit123@localhost:5672
```

### 2.3 Khởi Động Hệ Thống Bằng Docker hoặc Chạy Cục Bộ (Local)

#### Cách 1: Khởi động hạ tầng nền (Docker)
```bash
# Tại thư mục gốc vector-backend
docker-compose up -d redis rabbitmq mongodb
```

#### Cách 2: Chạy từng service trong lúc phát triển
```bash
# 1. Chạy AI Routing Service (FastAPI)
cd ai-routing-service
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8087 --reload

# 2. Chạy Dispatcher Service (NestJS)
cd dispatcher-service
npm install
npm run start:dev

# 3. Chạy Order Service (Spring Boot)
cd order-service
./mvnw spring-boot:run

# 4. Chạy Fleet Service (Spring Boot)
cd fleet-service
./mvnw spring-boot:run
```

---

## 🚀 3. Các Giai Đoạn Triển Khai Chi Tiết (Implementation Phases)

### 📍 GIAI ĐOẠN 1: Xây Dựng Thuật Toán VRP Tại `ai-routing-service` (Python FastAPI)

#### Mục tiêu:
Cung cấp API `POST /api/v1/routing/optimize-vrp` nhận danh sách đơn hàng và danh sách xe, trả về các chuyến hàng (`routes/manifests`) gom cụm tối ưu và thứ tự các điểm dừng (`stops`).

#### Cấu trúc dữ liệu Input & Output:
* **Input Request**:
  ```json
  {
    "vehicles": [
      { "id": "v-1", "driverId": "d-1", "maxWeightKg": 1000.0, "plateNumber": "51K-12345" }
    ],
    "orders": [
      {
        "id": "ord-1",
        "weightKg": 15.0,
        "pickup": { "lat": 10.8225, "lng": 106.6881, "address": "12 Nguyễn Văn Bảo, Gò Vấp" },
        "delivery": { "lat": 10.8350, "lng": 106.6720, "address": "45 Lê Đức Thọ, Gò Vấp" }
      },
      {
        "id": "ord-2",
        "weightKg": 25.0,
        "pickup": { "lat": 10.8240, "lng": 106.6890, "address": "18 Nguyễn Văn Bảo, Gò Vấp" },
        "delivery": { "lat": 10.8400, "lng": 106.6650, "address": "100 Quang Trung, Gò Vấp" }
      }
    ]
  }
  ```
* **Output Response**:
  ```json
  {
    "manifests": [
      {
        "vehicleId": "v-1",
        "driverId": "d-1",
        "totalWeightKg": 40.0,
        "totalDistanceKm": 8.5,
        "estimatedMinutes": 25,
        "stops": [
          { "sequence": 1, "orderId": "ord-1", "type": "PICKUP", "address": "12 Nguyễn Văn Bảo, Gò Vấp", "lat": 10.8225, "lng": 106.6881 },
          { "sequence": 2, "orderId": "ord-2", "type": "PICKUP", "address": "18 Nguyễn Văn Bảo, Gò Vấp", "lat": 10.8240, "lng": 106.6890 },
          { "sequence": 3, "orderId": "ord-1", "type": "DELIVERY", "address": "45 Lê Đức Thọ, Gò Vấp", "lat": 10.8350, "lng": 106.6720 },
          { "sequence": 4, "orderId": "ord-2", "type": "DELIVERY", "address": "100 Quang Trung, Gò Vấp", "lat": 10.8400, "lng": 106.6650 }
        ]
      }
    ]
  }
  ```

---

### 📍 GIAI ĐOẠN 2: Xây Dựng Dispatcher Orchestrator (NestJS)

#### Mục tiêu:
Cung cấp API `POST /api/v1/dispatch/auto-plan` để:
1. Gọi REST sang `order-service` lấy các đơn hàng đang ở trạng thái `CREATED` (hoặc lọc theo vùng).
2. Gọi REST sang `fleet-service` lấy danh sách xe/tài xế đang có trạng thái `AVAILABLE`.
3. Gửi toàn bộ dữ liệu sang `ai-routing-service` qua endpoint `/api/v1/routing/optimize-vrp`.
4. Lưu kế hoạch phân chuyến (`Manifest`) vào cơ sở dữ liệu của Dispatcher.
5. Bắn sự kiện RabbitMQ để kích hoạt các service khác.

---

### 📍 GIAI ĐOẠN 3: Tự Động Hóa Đồng Bộ Với Fleet & Order Service

1. **Với `order-service`**:
   - Khi nhận event `order.assigned`, chuyển trạng thái đơn sang `ASSIGNED`.
2. **Với `fleet-service`**:
   - Tự động sinh danh sách các `Tasks` với `manifestId`, `driverId`, `vehicleId` và thứ tự `sequenceOrder` (1, 2, 3, 4...).
   - Tài xế mở App Mobile hoặc kiểm tra Swagger sẽ thấy ngay một lịch trình giao nhận tuần tự đã được tối ưu đường đi ngắn nhất.

---

### 📍 GIAI ĐOẠN 4: Kịch Bản Kiểm Thử & Trình Diễn (Demo Playbook)

1. **Bước 1**: Tạo 4 đơn hàng `STANDARD` mẫu ở các địa chỉ tại TP.HCM trên Swagger của `order-service`.
2. **Bước 2**: Gọi API `POST /api/v1/dispatch/auto-plan` trên Swagger của `dispatcher-service`.
3. **Bước 3**: Kiểm tra kết quả trả về:
   - Hệ thống tự gom thành chuyến `Manifest` kèm danh sách Stops được đánh số thứ tự từ 1 đến 4.
4. **Bước 4**: Mở Swagger `fleet-service`, gọi `GET /api/v1/tasks/by-driver/{driverId}` -> Thấy danh sách Task đã sẵn sàng cho tài xế thực hiện.

---

## 💻 4. Giải Thích Chi Tiết Thuật Toán & Code (Code Walkthrough)

### 4.1 Giải Thuật VRP (Vehicle Routing Problem) Tại `ai-routing-service`

#### A. Công Thức Tính Khoảng Cách (Haversine Formula)
Để tính khoảng cách địa lý giữa 2 tọa độ bất kỳ $(lat_1, lng_1)$ và $(lat_2, lng_2)$ trên bề mặt Trái Đất:
$$d = 2R \times \arcsin\left(\sqrt{\sin^2\left(\frac{\Delta lat}{2}\right) + \cos(lat_1)\cos(lat_2)\sin^2\left(\frac{\Delta lng}{2}\right)}\right)$$
*(với $R = 6371\text{ km}$ là bán kính Trái Đất).*

#### B. Thuật Toán Gom Cụm & Sắp Xếp Tuyến (Clustering & Nearest Neighbor with Precedence Constraint):
1. **Kiểm tra Tải trọng (Capacity Constraint)**:
   - Thuật toán duyệt qua danh sách đơn hàng, tính tổng trọng lượng $\sum Weight$. Nếu vượt quá tải trọng xe $V_{max}$, đơn hàng tiếp theo sẽ được tách sang chuyến/xe thứ hai.
2. **Ràng buộc Tiên quyết Lấy trước - Giao sau (Precedence Constraint)**:
   - Một đơn hàng bắt buộc phải được ghé lấy (`PICKUP`) trước khi đến điểm giao (`DELIVERY`):
     $$\text{Index}(\text{PICKUP}_i) < \text{Index}(\text{DELIVERY}_i)$$
3. **Sắp xếp Điểm dừng Tối ưu (Nearest Neighbor Insertion)**:
   - Từ vị trí hiện tại của xe, chọn điểm lấy hàng gần nhất.
   - Sau khi lấy hàng, thuật toán tìm điểm tiếp theo (có thể là lấy tiếp đơn gần đó hoặc giao đơn đã lấy) sao cho tổng quãng đường tăng thêm là nhỏ nhất.

---

### 4.2 Luồng Xử Lý Bất Đồng Bộ Qua RabbitMQ

* **Idempotency (Chống xử lý trùng lặp)**:
  - Khi Dispatcher phân chuyến, mỗi đơn hàng được gắn cờ `ASSIGNED` kèm `manifestId`. Nếu có lệnh điều phối khác chạy đồng thời, hệ thống sẽ bỏ qua các đơn đã có `manifestId`.
* **Đảm bảo Tính Toàn Vẹn**:
  - Nếu quá trình tính toán AI hoàn tất nhưng tài xế từ chối nhận chuyến, Dispatcher kích hoạt cơ chế `Re-dispatch` để chuyển `Manifest` sang cho tài xế rảnh tiếp theo mà không cần giải lại bài toán từ đầu.

---

## 📋 5. Bảng Tổng Hợp Endpoint API Để Demo

| Service | HTTP Method | Endpoint | Chức Năng |
| :--- | :--- | :--- | :--- |
| **`ai-routing`** | `POST` | `/api/v1/routing/optimize-vrp` | Thuật toán AI gom đơn & tối ưu lộ trình |
| **`dispatcher`** | `POST` | `/api/v1/dispatch/auto-plan` | Tự động gom toàn bộ đơn `CREATED` và tạo Manifest |
| **`dispatcher`** | `GET` | `/api/v1/manifests/{id}` | Xem chi tiết lộ trình và danh sách stops của chuyến |
| **`dispatcher`** | `GET` | `/api/v1/drivers/{driverId}/addon-offers` | Khôi phục đề xuất ghép đơn đang chờ cho app tài xế |
| **`dispatcher`** | `POST` | `/api/v1/addon-offers/{id}/accept` | Tài xế chấp nhận; Dispatcher mới áp dụng lộ trình AI và phát `order.assigned` cho đơn mới |
| **`dispatcher`** | `POST` | `/api/v1/addon-offers/{id}/reject` | Tài xế từ chối; chỉ các đơn ghép được nhả để điều phối lại |
| **`order`** | `GET` | `/api/v1/orders` | Danh sách đơn hàng theo trạng thái |
| **`fleet`** | `GET` | `/api/v1/tasks/by-driver/{driverId}` | Xem danh sách Task đã được tối ưu của tài xế |
| **`fleet`** | `GET` | `/api/v1/fleet/analytics` | Xem thống kê số lượng Task, Xe và Tài xế real-time |
