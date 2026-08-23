# Vector Order Service

[![Java Version](https://img.shields.io/badge/Java-21-orange?logo=openjdk)](https://openjdk.org/)
[![Spring Boot Version](https://img.shields.io/badge/Spring%20Boot-4.1.0-brightgreen?logo=springboot)](https://spring.io/projects/spring-boot)
[![Swagger](https://img.shields.io/badge/OpenAPI-3.0-blue?logo=swagger)](https://swagger.io/)
[![RabbitMQ](https://img.shields.io/badge/Messaging-RabbitMQ-orange?logo=rabbitmq)](https://www.rabbitmq.com/)
[![Database](https://img.shields.io/badge/Database-PostgreSQL%20%7C%20MongoDB-blue?logo=postgresql)](https://www.postgresql.org/)
[![Build Tool](https://img.shields.io/badge/Build-Maven-red?logo=apachemaven)](https://maven.apache.org/)

**Order Service** is a core microservice of the **Vector Delivery & Logistics Platform** (`nhnn3106/vector-backend`). It is responsible for managing the complete lifecycle of customer orders, package itemizations, sender/receiver contact details, pricing calculations, status progression, historical audit logs, and asynchronous event-driven integration with Fleet Service.

---

## 🚀 Technology Stack

- **Language:** Java 21
- **Framework:** Spring Boot 4.1.0 (Spring WebMVC, Spring Boot Actuator)
- **Messaging & Integration:** Spring AMQP / RabbitMQ (`spring-boot-starter-amqp`)
- **Documentation:** SpringDoc OpenAPI Web UI (Swagger 3.0)
- **Persistence & Databases:**
  - **Relational:** PostgreSQL (via Spring Data JPA / Hibernate)
  - **Document DB:** MongoDB (via Spring Data MongoDB)
- **Object Mapping & Utilities:** MapStruct (1.5.5.Final), Project Lombok
- **Validation:** Jakarta Bean Validation (`spring-boot-starter-validation`)
- **Containerization:** Docker (Multi-stage build with Eclipse Temurin JDK 21 Alpine)

---

## 📦 Core Business Modules & Architecture

### 1. Orders (`/api/v1/orders`)
- **Order Generation:** Generates a unique order code upon creation using the pattern `ORD-{timestamp}-{random4}` (e.g., `ORD-849201-A1B2`).
- **Financial Calculation:** 
  - `totalAmount` is calculated from the sum of declared values multiplied by quantity for all items.
  - `finalAmount` = `totalAmount` + `shippingFee`.
- **Default Settings:** Default `serviceType` is `STANDARD`, default `priorityType` is `NORMAL`, default `paymentStatus` is `UNPAID`, and initial `status` is `CREATED`.

### 2. Order Contacts (`OrderContact`)
- Embedded 1-to-1 relationship with `Order`.
- Stores complete sender and receiver information:
  - Full Name, Phone Number, Detailed Address
  - Administrative subdivisions (Province, District, Ward)
  - Geographic coordinates (`latitude`, `longitude`) for routing and distance calculation.

### 3. Order Items (`OrderItem`)
- 1-to-Many relationship with `Order`.
- Captures details of physical items being transported:
  - Name, Quantity, Weight (kg)
  - Dimensions: Length, Width, Height (cm)
  - Declared value (for insurance and order total calculation)

### 4. Order History (`OrderHistory`)
- 1-to-Many relationship with `Order`.
- Maintains an append-only timeline of every status transition.
- Stores contextual metadata for each state change:
  - `status`: New order status reached.
  - `locationHubId`: ID of the transit hub or facility handling the package.
  - `driverId`: ID of the driver assigned during the update step.
  - `description`: Custom message or status reason.
  - `updatedByUserId`: UUID of the user/system updating the status.

### 5. Event-Driven Messaging Integration (RabbitMQ)
- **Assignment contract**: Order Service consumes `driver.assigned` for its order projection. Dispatcher publishes `manifest.created` as the sole Fleet task-creation contract, so Order Service does not publish a competing `order.assigned` task event.
- **Inbound Event (`task.status.changed`)**: `FleetEventListener` consumes task updates from `order.task-status.queue` and maps them by stop type: pickup `IN_PROGRESS` ➔ `PICKING_UP`, pickup `ARRIVED` ➔ `PICKED_UP`, pickup `SUCCESS` ➔ `IN_TRANSIT`; delivery `IN_PROGRESS`/`ARRIVED` ➔ `IN_TRANSIT` and delivery `SUCCESS` ➔ `DELIVERED`. Every applied transition appends an `OrderHistory` record.
- **Inbound Event (`incident.reported`)**: `FleetEventListener` consumes incident alerts from `order.incident.queue`, automatically sets the Order status to `DELAYED`, and appends an incident audit log in `OrderHistory`.

---

## 🔄 Order Lifecycle & Business Rules

### Order Status Flow
```
[CREATED] ➔ [ASSIGNED] ➔ [PICKING_UP] ➔ [PICKED_UP] ➔ [IN_TRANSIT] ➔ [DELIVERED]
   │           │               │              │             │
   └───────────┴───────────────┴──────────────┴─────────────┴───► [CANCELED] / [DELAYED] / [RETURNING] ➔ [RETURNED]
```

#### Order Statuses (`OrderStatus`)
- `CREATED`: Order submitted by customer/system.
- `ASSIGNED`: Driver or vehicle assigned for pickup.
- `PICKING_UP`: Driver en route to pickup location.
- `PICKED_UP`: Package retrieved from sender.
- `IN_TRANSIT`: Package in transit between hubs or delivering to recipient.
- `DELIVERED`: Successfully delivered to recipient.
- `DELAYED`: Delivery or pickup encountered a delay.
- `RETURNING`: Package being returned to sender.
- `RETURNED`: Package successfully returned.
- `CANCELED`: Order cancelled prior to completion.

---

## 🌐 API Overview

| Tag | Method | Endpoint | Description |
| :--- | :--- | :--- | :--- |
| **Order Management** | `POST` | `/api/v1/orders/quote` | Get a route-based shipping quote, including active surge pricing |
| **Order Management** | `POST` | `/api/v1/orders` | Create a new order with items and contact details |
| | `GET` | `/api/v1/orders/{id}` | Get order details by UUID |
| | `GET` | `/api/v1/orders/code/{orderCode}` | Get order details by unique order code |
| | `GET` | `/api/v1/orders` | Query paginated orders (filter by `customerId` or `status`) |
| | `PUT` | `/api/v1/orders/{id}` | Update order details (fee, payment, service/priority type, notes) |
| | `PATCH` | `/api/v1/orders/{id}/status` | Advance order status with optional hub/driver context |
| | `POST` | `/api/v1/orders/{id}/cancel` | Cancel an order with optional reason |
| **Order Audit** | `GET` | `/api/v1/orders/{id}/histories` | Get status update history timeline for an order |

---

## 📘 Interactive API Documentation (Swagger UI)

When the service is running, you can access the interactive Swagger UI to inspect, test, and execute API endpoints:

- **Swagger Web UI:** [http://localhost:8083/swagger-ui/index.html](http://localhost:8083/swagger-ui/index.html)
- **OpenAPI JSON Spec:** [http://localhost:8083/v3/api-docs](http://localhost:8083/v3/api-docs)

---

## ⚙️ Configuration & Environment Variables

| Variable | Default Value | Description |
| :--- | :--- | :--- |
| `SERVER_PORT` | `8083` | HTTP server port |
| `SPRING_DATASOURCE_URL` | `jdbc:postgresql://localhost:5432/vector_order` | PostgreSQL JDBC connection URL |
| `SPRING_DATASOURCE_USERNAME` | `postgres` | Database username |
| `SPRING_DATASOURCE_PASSWORD` | `postgres` | Database password |
| `SPRING_JPA_HIBERNATE_DDL_AUTO` | `update` | Hibernate DDL auto schema management |
| `MONGODB_URI` | `mongodb://localhost:27017/vector_order` | MongoDB URI |
| `RABBITMQ_HOST` | `localhost` | RabbitMQ broker host |
| `RABBITMQ_PORT` | `5672` | RabbitMQ AMQP port |
| `RABBITMQ_USER` | `admin` | RabbitMQ username |
| `RABBITMQ_PASSWORD` | `rabbit123` | RabbitMQ password |

---

## 🛠️ Getting Started

### Prerequisites
- **Java JDK 21** or later
- **Maven 3.9+** (or use the provided `./mvnw` wrapper)
- **PostgreSQL 15+**
- **MongoDB 6+**
- **RabbitMQ 3.12+**

### Local Setup & Execution

1. **Navigate to the directory:**
   ```bash
   cd order-service
   ```

2. **Ensure infrastructure services are running via Docker Compose:**
   ```bash
   docker-compose up -d postgresql mongodb rabbitmq
   ```

3. **Build the service:**
   ```bash
   ./mvnw clean package -DskipTests
   ```

4. **Run the application:**
   ```bash
   ./mvnw spring-boot:run
   ```
   The service will start on port `8083`.
