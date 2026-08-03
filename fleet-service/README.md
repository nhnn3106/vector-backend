# Vector Fleet Service

[![Java Version](https://img.shields.io/badge/Java-21-orange?logo=openjdk)](https://openjdk.org/)
[![Spring Boot Version](https://img.shields.io/badge/Spring%20Boot-4.1.0-brightgreen?logo=springboot)](https://spring.io/projects/spring-boot)
[![Swagger](https://img.shields.io/badge/OpenAPI-3.0-blue?logo=swagger)](https://swagger.io/)
[![Database](https://img.shields.io/badge/Database-PostgreSQL%20%7C%20H2-blue?logo=postgresql)](https://www.postgresql.org/)

**Fleet Service** is a core microservice of the Vector Delivery & Logistics platform. It is responsible for managing drivers, physical vehicles, vehicle load capacities, delivery tasks, vehicle bookings, and operational incidents.

---

## 🚀 Technology Stack

- **Language:** Java 21
- **Framework:** Spring Boot 4.1.0 (Spring Framework 7.0.8)
- **Database:** PostgreSQL (Production/Staging), H2 Database (Local Testing)
- **Persistence:** Spring Data JPA / Hibernate
- **Validation:** Jakarta Bean Validation
- **Documentation:** SpringDoc OpenAPI Web UI (Swagger)

---

## 📦 Core Business Modules & Business Rules

### 1. Drivers (`/api/v1/drivers`)
- **Business Rule:** Each driver profile must link to a valid `userId` from the **IAM Service**.
- **Assignment:** A driver can be assigned to only one vehicle at a time.
- **Workflow:** When a vehicle is assigned/revoked, the driver profile is automatically synchronized.

### 2. Vehicles (`/api/v1/vehicles`)
- **Business Rule:** Enforces strict **1-to-1 relationship** between active vehicles and active drivers.
- **Auto-Sync:** Assigning a driver to a vehicle (`POST /api/v1/vehicles/{vehicleId}/assign/{driverId}`) updates both the driver and vehicle entities in a transactional block. Revocation clears both sides simultaneously.

### 3. Vehicle Categories (`/api/v1/vehicle-categories`)
- **Core Function:** Standardizes physical capacities.
- **Properties:** Name, type, max weight limit, and box dimensions (length, width, height) to ensure safety and dispatcher load compatibility.

### 4. Tasks (`/api/v1/tasks`)
- **Lifecycle:** `PENDING` ➔ `ASSIGNED` ➔ `IN_PROGRESS` ➔ `COMPLETED` / `FAILED` / `CANCELLED`.
- **Constraint:** Once a task is `COMPLETED`, `FAILED`, or `CANCELLED`, status updates are locked to maintain historical auditing integrity.

### 5. Vehicle Bookings (`/api/v1/vehicle-bookings`)
- **Core Function:** Reservational bookings for vehicle-driver-shift pairs.
- **Overlap Validation:** The service prevents duplicate bookings for the same vehicle or driver within overlapping time ranges.
- **Helper Endpoints:** Find all available vehicles (`GET /available-vehicles`) in a given time frame for easy dispatch scheduling.

### 6. Incidents (`/api/v1/incidents`)
- **Lifecycle:** `REPORTED` ➔ `PROCESSING` ➔ `RESOLVED`.
- **Integrity:** Every incident must be linked to a driver and task. If a vehicle is specified, it must match the driver's currently assigned vehicle.
- **Audit Lock:** Once resolved, details are locked and the `resolvedAt` timestamp is set automatically.

### 🔗 Mối liên kết giữa Vehicle Bookings và Vehicle Assignment (Workflow)
Quy trình gán tài xế vào xe và đặt lịch ca xe chạy hoạt động theo luồng tuần tự như sau:
1. **Gán xe (Vehicle Assignment)**: Gọi `POST /api/v1/vehicles/{vehicleId}/assign/{driverId}` để gán xe cho tài xế. Logic này sẽ tự động:
   - Tạo liên kết hai chiều 1-1 giữa xe và tài xế.
   - Chuyển trạng thái của tài xế thành `BUSY` (bắt buộc đối với việc tạo booking tiếp theo).
2. **Tạo Booking (Create Booking)**: Gọi `POST /api/v1/vehicle-bookings` để tạo lịch ca xe. 
   - *Quy tắc nghiệp vụ:* Để tạo được booking, Driver được chỉ định phải đang được gán (assignment) cho chiếc xe đó và có trạng thái là `BUSY`.
3. **Bắt đầu ca chạy (Start Booking)**: Gọi `POST /api/v1/vehicle-bookings/{id}/start` để bắt đầu ca chạy.
   - *Lưu ý:* API start booking **không tự động thực hiện gán xe**. Việc gán xe (Bước 1) bắt buộc phải được thực hiện trước khi tạo/bắt đầu một booking. Frontend/Mobile chỉ cần gọi API `start` để ghi nhận thời gian chạy thực tế của ca đã lên lịch.

---

## 🌐 API Overview

| Tag | HTTP Method | Endpoint | Description |
| :--- | :--- | :--- | :--- |
| **Drivers** | `POST` | `/api/v1/drivers` | Create driver profile |
| | `PUT` | `/api/v1/drivers/{id}` | Update driver profile details |
| | `GET` | `/api/v1/drivers` | Find all drivers |
| | `GET` | `/api/v1/drivers/{id}` | Find driver profile by ID |
| | `PATCH` | `/api/v1/drivers/{id}/status` | Update driver status (`ACTIVE`, `INACTIVE`) |
| **Vehicles** | `POST` | `/api/v1/vehicles` | Create new vehicle |
| | `PUT` | `/api/v1/vehicles/{id}` | Update vehicle details |
| | `GET` | `/api/v1/vehicles` | List all vehicles |
| | `GET` | `/api/v1/vehicles/{id}` | Find vehicle by ID |
| | `POST` | `/api/v1/vehicles/{vehicleId}/assign/{driverId}` | Assign vehicle to driver (1-to-1 link) |
| | `POST` | `/api/v1/vehicles/{vehicleId}/revoke` | Revoke driver from vehicle |
| | `GET` | `/api/v1/vehicles/{id}/status` | Check current vehicle status |
| **Vehicle Categories** | `GET` | `/api/v1/vehicle-categories` | Get all vehicle categories |
| | `GET` | `/api/v1/vehicle-categories/{id}` | Get category by ID |
| | `POST` | `/api/v1/vehicle-categories` | Create vehicle category |
| | `PUT` | `/api/v1/vehicle-categories/{id}` | Update category |
| | `DELETE` | `/api/v1/vehicle-categories/{id}` | Delete category |
| **Tasks** | `POST` | `/api/v1/tasks` | Create task |
| | `PUT` | `/api/v1/tasks/{id}` | Update task details |
| | `PATCH` | `/api/v1/tasks/{id}/status` | Advance task status |
| | `GET` | `/api/v1/tasks` | Find tasks with optional query filters |
| | `GET` | `/api/v1/tasks/{id}` | Get task details by ID |
| | `GET` | `/api/v1/tasks/by-order/{orderId}` | Get tasks by Order ID |
| | `GET` | `/api/v1/tasks/by-manifest/{manifestId}` | Get tasks by Manifest ID |
| **Vehicle Bookings** | `POST` | `/api/v1/vehicle-bookings` | Reserve a booking slot |
| | `PUT` | `/api/v1/vehicle-bookings/{id}` | Update booking schedule |
| | `PATCH` | `/api/v1/vehicle-bookings/{id}/status` | Update booking status |
| | `POST` | `/api/v1/vehicle-bookings/{id}/start` | Start vehicle booking |
| | `POST` | `/api/v1/vehicle-bookings/{id}/complete` | Complete vehicle booking |
| | `POST` | `/api/v1/vehicle-bookings/{id}/cancel` | Cancel vehicle booking |
| | `GET` | `/api/v1/vehicle-bookings` | Search and filter bookings |
| | `GET` | `/api/v1/vehicle-bookings/available-vehicles`| Find available vehicles for a time slot |
| **Incidents** | `POST` | `/api/v1/incidents` | Report a route or vehicle incident |
| | `PUT` | `/api/v1/incidents/{id}/details` | Update incident notes/details |
| | `PATCH` | `/api/v1/incidents/{id}/status` | Update status (`REPORTED`, `PROCESSING`, `RESOLVED`)|
| | `GET` | `/api/v1/incidents` | Query incidents |

---

## 📘 Interactive API Documentation (Swagger UI)

When the service is running, you can access the interactive Swagger UI to test and inspect the API endpoints:

- **Swagger Web UI:** [http://localhost:8082/swagger-ui/index.html](http://localhost:8082/swagger-ui/index.html)
- **OpenAPI JSON Spec:** [http://localhost:8082/v3/api-docs](http://localhost:8082/v3/api-docs)

---
