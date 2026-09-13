# Vector Fleet Service

[![Java Version](https://img.shields.io/badge/Java-21-orange?logo=openjdk)](https://openjdk.org/)
[![Spring Boot Version](https://img.shields.io/badge/Spring%20Boot-4.1.0-brightgreen?logo=springboot)](https://spring.io/projects/spring-boot)
[![Swagger](https://img.shields.io/badge/OpenAPI-3.0-blue?logo=swagger)](https://swagger.io/)
[![RabbitMQ](https://img.shields.io/badge/Messaging-RabbitMQ-orange?logo=rabbitmq)](https://www.rabbitmq.com/)
[![Database](https://img.shields.io/badge/Database-PostgreSQL%20%7C%20H2-blue?logo=postgresql)](https://www.postgresql.org/)

**Fleet Service** is a core microservice of the **Vector Delivery & Logistics Platform** (`nhnn3106/vector-backend`). It is responsible for managing drivers, physical vehicles, load capacities, delivery tasks, vehicle bookings, operational incidents, real-time driver telemetry, operational analytics, and asynchronous event synchronization with Order Service.

---

## 🚀 Technology Stack

- **Language:** Java 21
- **Framework:** Spring Boot 4.1.0 (Spring WebMVC, Spring Boot Actuator)
- **Messaging & Integration:** Spring AMQP / RabbitMQ (`spring-boot-starter-amqp`)
- **Documentation:** SpringDoc OpenAPI Web UI (Swagger 3.0)
- **Persistence:** Spring Data JPA / Hibernate (PostgreSQL in production/staging, H2 for local unit tests)
- **Object Mapping & Utilities:** MapStruct (1.5.5.Final), Project Lombok
- **Validation:** Jakarta Bean Validation (`spring-boot-starter-validation`)

---

## 📦 Core Business Modules & Architecture

### 1. Drivers (`/api/v1/drivers`)
- **Business Rule:** Each driver profile must link to a valid `userId` from the **IAM Service**.
- **Assignment:** A driver can be assigned to only one vehicle at a time.
- **Workflow:** When a vehicle is assigned/revoked, the driver profile status (`AVAILABLE`, `BUSY`, `OFFLINE`) is automatically synchronized.

### 2. Vehicles (`/api/v1/vehicles`)
- **Business Rule:** Enforces strict **1-to-1 relationship** between active vehicles and active drivers.
- **Auto-Sync:** Assigning a driver to a vehicle (`POST /api/v1/vehicles/{vehicleId}/assign/{driverId}`) updates both the driver and vehicle entities in a transactional block. Revocation clears both sides simultaneously.

### 3. Tasks (`/api/v1/tasks`)
- **Projection boundary:** Fleet tasks are the idempotent projection of `manifest.created`; Dispatcher `ManifestStop` is the operational source of truth for a driver's stop lifecycle.
- **Arrival protection:** The legacy Fleet task endpoint rejects direct `ARRIVED` updates. Drivers must use the authenticated Dispatcher manifest-stop endpoint, where server-side geofence verification runs before `ARRIVED` is persisted.
- **Event Sync:** Existing task-status events remain available for non-arrival projection changes; verified stop transitions are published by Dispatcher to `task.status.changed` for `order-service`.

### 4. Vehicle Bookings (`/api/v1/vehicle-bookings`)
- **Core Function:** Reservational bookings for vehicle-driver-shift pairs.
- **Overlap Validation:** The service prevents duplicate bookings for the same vehicle or driver within overlapping time ranges.

### 5. Incidents (`/api/v1/incidents`)
- **Lifecycle:** `REPORTED` ➔ `PROCESSING` ➔ `RESOLVED`.
- **Integrity:** Every incident must be linked to a driver and task.
- **Event Sync:** Incident creation publishes an `IncidentReportedEvent` to `order-service` to flag affected orders as `DELAYED`.

### 6. Fleet Analytics (`/api/v1/fleet/analytics`)
- **Real-Time Operational Dashboard:** Exposes aggregate metrics for dispatchers:
  - Task progress counts (`assignedTasks`, `enRouteTasks`, `arrivedTasks`, `successTasks`, `failedTasks`).
  - Driver & Vehicle utilization (`activeDrivers`, `idleDrivers`, `activeVehicles`, `maintenanceVehicles`).
  - Incident breakdown by status and severity (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`).

### 7. Driver Location Telemetry (`/api/v1/drivers/location`)
- **GPS Tracking:** Provides endpoints for mobile devices to push real-time GPS coordinates, heading, and speed during active delivery tasks (`POST /location`) and query cached positions (`GET /{driverId}/location`).

### 8. Event-Driven Integration (RabbitMQ)
- **Inbound Event (`manifest.created`)**: `ManifestEventListener` is the only task-creation consumer. It creates the complete pickup and delivery task set from the Dispatcher manifest snapshot.
- **Outbound Event (`task.status.changed`)**: `FleetEventPublisher` broadcasts task updates to routing key `task.status.changed`.
- **Outbound Event (`incident.reported`)**: `FleetEventPublisher` broadcasts incident reports to routing key `incident.reported`.

---

## 🌐 API Overview

| Tag | HTTP Method | Endpoint | Description |
| :--- | :--- | :--- | :--- |
| **Drivers** | `POST` | `/api/v1/drivers` | Create driver profile |
| | `PUT` | `/api/v1/drivers/{id}` | Update driver profile details |
| | `GET` | `/api/v1/drivers` | Find all drivers |
| | `GET` | `/api/v1/drivers/{id}` | Find driver profile by ID |
| | `PATCH` | `/api/v1/drivers/{id}/status` | Update driver status (`AVAILABLE`, `BUSY`, `OFFLINE`) |
| **Vehicles** | `POST` | `/api/v1/vehicles` | Create new vehicle |
| | `PUT` | `/api/v1/vehicles/{id}` | Update vehicle details |
| | `GET` | `/api/v1/vehicles` | List all vehicles |
| | `GET` | `/api/v1/vehicles/{id}` | Find vehicle by ID |
| | `POST` | `/api/v1/vehicles/{vehicleId}/assign/{driverId}` | Assign vehicle to driver (1-to-1 link) |
| | `POST` | `/api/v1/vehicles/{vehicleId}/revoke` | Revoke driver from vehicle |
| **Tasks** | `POST` | `/api/v1/tasks` | Create task |
| | `PUT` | `/api/v1/tasks/{id}` | Update task details |
| | `PATCH` | `/api/v1/tasks/{id}/status` | Advance task status |
| | `GET` | `/api/v1/tasks` | Find tasks with optional query filters |
| | `GET` | `/api/v1/tasks/by-order/{orderId}` | Get tasks by Order ID |
| **Vehicle Bookings** | `POST` | `/api/v1/vehicle-bookings` | Reserve a booking slot |
| | `POST` | `/api/v1/vehicle-bookings/{id}/start` | Start vehicle booking |
| | `POST` | `/api/v1/vehicle-bookings/{id}/complete` | Complete vehicle booking |
| **Incidents** | `POST` | `/api/v1/incidents` | Report a route or vehicle incident |
| | `PATCH` | `/api/v1/incidents/{id}/status` | Update status (`REPORTED`, `PROCESSING`, `RESOLVED`)|
| **Fleet Analytics** | `GET` | `/api/v1/fleet/analytics` | Get real-time operational dashboard metrics |
| **Driver Location** | `POST` | `/api/v1/drivers/location` | Push real-time driver GPS coordinates & telemetry |
| | `GET` | `/api/v1/drivers/{driverId}/location` | Query latest cached driver location |

---

## 📘 Interactive API Documentation (Swagger UI)

When the service is running, you can access the interactive Swagger UI to inspect, test, and execute API endpoints:

- **Swagger Web UI:** [http://localhost:8082/swagger-ui/index.html](http://localhost:8082/swagger-ui/index.html)
- **OpenAPI JSON Spec:** [http://localhost:8082/v3/api-docs](http://localhost:8082/v3/api-docs)

---

## ⚙️ Configuration & Environment Variables

| Variable | Default Value | Description |
| :--- | :--- | :--- |
| `SERVER_PORT` | `8082` | HTTP server port |
| `DB_HOST` | `localhost` | PostgreSQL database host |
| `DB_PORT` | `5432` | PostgreSQL database port |
| `DB_NAME` | `fleet_db` | PostgreSQL database name |
| `DB_USERNAME` | `postgres` | Database username |
| `DB_PASSWORD` | `postgres` | Database password |
| `RABBITMQ_HOST` | `localhost` | RabbitMQ broker host |
| `RABBITMQ_PORT` | `5672` | RabbitMQ AMQP port |
| `RABBITMQ_USER` | `admin` | RabbitMQ username |
| `RABBITMQ_PASSWORD` | `rabbit123` | RabbitMQ password |
| `SEED_DEMO_DATA` | `false` | When `true`, Fleet creates 2 demo vehicle categories and assigns 5 demo vehicles only after receiving IAM's `driver01`–`driver05@vector.test` events. Development only. |

---

## 🛠️ Getting Started

### Browser origins for local tools

The Fleet API permits browser calls only from the admin web UI
(`http://localhost:3000`) and driver simulator (`http://localhost:8089`).
The explicit allow-list lets the simulator update a driver's availability
without exposing Fleet endpoints to arbitrary browser origins.

### Prerequisites
- **Java JDK 21** or later
- **Maven 3.9+** (or use `./mvnw`)
- **PostgreSQL 15+**
- **RabbitMQ 3.12+**

### Execution

```bash
cd fleet-service
./mvnw clean package -DskipTests
./mvnw spring-boot:run
```
The service will start on port `8082`.
