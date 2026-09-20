---
name: fleet-service-knowledge
description: Knowledge about database tables, entities, controllers, and services for fleet-service
---
# fleet-service Knowledge Base

## 1. Database & Entities

### Entity: `Vehicles`
- **Table Name**: `vehicles`
- **Fields**:
  - `id` (`UUID`)
  - `plateNumber` (`String`)
  - `brand` (`String`)
  - `color` (`String`)
  - `registrationCertificateFrontImageUrl` (`String`)
  - `registrationCertificateBackImageUrl` (`String`)
  - `inspectionExpiryDate` (`LocalDate`)
  - `inspectionCertificateImageUrl` (`String`)
  - `currentDriverId` (`UUID`)
  - `vehicleCategories` (`VehicleCategories`)

### Entity: `VehicleCategories`
- **Table Name**: `vehicle_categories`
- **Fields**:
  - `id` (`UUID`)
  - `name` (`String`)
  - `vehicleType` (`VehicleType`)
  - `maxWeight` (`Double`)
  - `boxLength` (`Double`)
  - `boxWidth` (`Double`)
  - `boxHeight` (`Double`)

### Entity: `Incidents`
- **Table Name**: `driver_incidents`
- **Fields**:
  - `id` (`UUID`)
  - `driver` (`Drivers`)
  - `vehicle` (`Vehicles`)
  - `task` (`Tasks`)
  - `incidentType` (`IncidentType`)
  - `severity` (`Severity`)
  - `description` (`String`)
  - `lat` (`Double`)
  - `lng` (`Double`)
  - `evidenceImages` (`String`)
  - `createdAt` (`LocalDateTime`)
  - `resolvedAt` (`LocalDateTime`)

### Entity: `Tasks`
- **Table Name**: `driver_tasks`
- **Fields**:
  - `id` (`UUID`)
  - `manifestId` (`UUID`)
  - `orderId` (`UUID`)
  - `taskType` (`TaskType`)
  - `address` (`String`)
  - `lat` (`Double`)
  - `lng` (`Double`)
  - `sequenceOrder` (`Integer`)
  - `createdAt` (`LocalDateTime`)
  - `updatedAt` (`LocalDateTime`)

### Entity: `Manifests`
- **Table Name**: `manifests`
- **Fields**:
  - `id` (`UUID`)
  - `driver` (`Drivers`)
  - `vehicle` (`Vehicles`)

### Entity: `Drivers`
- **Table Name**: `drivers`
- **Fields**:
  - `id` (`UUID`)
  - `userId` (`UUID`)
  - `licenseNumber` (`String`)
  - `licenseClass` (`String`)
  - `licenseIssueDate` (`LocalDate`)
  - `licenseExpiryDate` (`LocalDate`)
  - `licenseFrontImageUrl` (`String`)
  - `licenseBackImageUrl` (`String`)
  - `currentVehicleId` (`UUID`)
  - `verifyStatus` (`PENDING | APPROVED | REJECTED`)

### IAM driver projection ordering

- `DriverProjectionService` applies `user.driver.created` and `user.driver.verified` with PostgreSQL `INSERT ... ON CONFLICT` under transactions.
- `verified` can create a minimal `APPROVED` row. A later `created` event fills only blank profile fields and preserves `APPROVED`.
- Duplicates and concurrent reversed delivery cannot create two rows because `drivers.user_id` is unique and the state-preserving update is atomic.
- Listener failures retry twice after the initial attempt, then are republished to `fleet.listener.dlx` / `fleet.listener.dlq` with error headers.

### Entity: `VehicleBookings`
- **Table Name**: `vehicle_bookings`
- **Fields**:
  - `id` (`UUID`)
  - `bookingCode` (`String`)
  - `vehicle` (`Vehicles`)
  - `driver` (`Drivers`)
  - `orderId` (`UUID`)
  - `manifestId` (`UUID`)
  - `taskId` (`UUID`)
  - `plannedStartAt` (`LocalDateTime`)
  - `plannedEndAt` (`LocalDateTime`)
  - `actualStartAt` (`LocalDateTime`)
  - `actualEndAt` (`LocalDateTime`)
  - `note` (`String`)
  - `createdAt` (`LocalDateTime`)
  - `updatedAt` (`LocalDateTime`)

## 2. Controllers

### Controller: `VehiclesController`
- **Base Path**: `/api/v1/vehicles`
- **Endpoints**:
  - `PUT /api/v1/vehicles/{id}`
  - `GET /api/v1/vehicles/{id}`
  - `GET /api/v1/vehicles/{id}/status`

### Controller: `VehicleCategoryController`
- **Base Path**: `/api/v1/vehicle-categories`
- **Endpoints**:
  - `GET /api/v1/vehicle-categories/{id}`
  - `PUT /api/v1/vehicle-categories/{id}`
  - `DELETE /api/v1/vehicle-categories/{id}`

### Controller: `IncidentsController`
- **Base Path**: `/api/v1/incidents`
- **Endpoints**:
  - `PUT /api/v1/incidents/{id}/details`
  - `PATCH /api/v1/incidents/{id}/status`
  - `GET /api/v1/incidents/{id}`
  - `GET /api/v1/incidents/by-driver/{driverId}`
  - `GET /api/v1/incidents/by-task/{taskId}`
  - `GET /api/v1/incidents/by-vehicle/{vehicleId}`

### Controller: `TasksController`
- **Base Path**: `/api/v1/tasks`
- **Endpoints**:
  - `PUT /api/v1/tasks/{id}`
  - `PATCH /api/v1/tasks/{id}/status`
  - `GET /api/v1/tasks/{id}`
  - `GET /api/v1/tasks/by-order/{orderId}`
  - `GET /api/v1/tasks/by-manifest/{manifestId}`

### Controller: `DriverLocationController`
- **Base Path**: `/api/v1/drivers`
- **Endpoints**:
  - `POST /api/v1/drivers/location`
  - `GET /api/v1/drivers/{driverId}/location`

### Controller: `FleetAnalyticsController`
- **Base Path**: `/api/v1/fleet/analytics`
- **Endpoints**:
  - Method: `getAnalytics`

### Controller: `VehicleBookingsController`
- **Base Path**: `/api/v1/vehicle-bookings`
- **Endpoints**:
  - `PUT /api/v1/vehicle-bookings/{id}`
  - `PATCH /api/v1/vehicle-bookings/{id}/status`
  - `POST /api/v1/vehicle-bookings/{id}/start`
  - `POST /api/v1/vehicle-bookings/{id}/complete`
  - `POST /api/v1/vehicle-bookings/{id}/cancel`
  - `GET /api/v1/vehicle-bookings/{id}`
  - `GET /api/v1/vehicle-bookings/by-vehicle/{vehicleId}`
  - `GET /api/v1/vehicle-bookings/by-driver/{driverId}`
  - `GET /api/v1/vehicle-bookings/available-vehicles`

### Controller: `DriversController`
- **Base Path**: `/api/v1/drivers`
- **Endpoints**:
  - `PUT /api/v1/drivers/{id}`
  - `GET /api/v1/drivers/{id}`
  - `PATCH /api/v1/drivers/{id}/status`

## 3. Services

### Service: `DriversService`
- **Operations**:
  - `create`
  - `update`
  - `findAll`
  - `findById`
  - `updateStatus`

### Service: `TasksService`
- **Operations**:
  - `create`
  - `update`
  - `updateStatus`
  - `findById`
  - `findAll`
  - `findByOrderId`
  - `findByManifestId`

### Service: `DriverEventPublisherService`
- **Operations**:
  - `publishDriverSetupCompleted`

### Service: `VehicleCategoryService`
- **Operations**:
  - `getAllCategories`
  - `getCategoryById`
  - `createCategory`
  - `updateCategory`
  - `deleteCategory`

### Service: `VehicleBookingsService`
- **Operations**:
  - `create`
  - `update`
  - `updateStatus`
  - `startBooking`
  - `completeBooking`
  - `cancelBooking`
  - `findById`
  - `findAll`
  - `findByVehicleId`
  - `findByDriverId`
  - `findAvailableVehicleIds`

### Service: `VehiclesService`
- **Operations**:
  - `create`
  - `update`
  - `findAll`
  - `findById`
  - `findStatus`

### Service: `FleetAnalyticsService`
- **Operations**:
  - `getAnalytics`

### Service: `IncidentsService`
- **Operations**:
  - `create`
  - `updateDetails`
  - `updateStatus`
  - `findById`
  - `findAll`
  - `findByDriverId`
  - `findByTaskId`
  - `findByVehicleId`

