# Fleet Service: Driver & Vehicle Schema Information

This document details the structures, data types, and status enums for **Drivers**, **Vehicles**, and **Vehicle Categories** within the `fleet-service` project.

---

## 1. Driver Information

### Drivers Entity (`Drivers.java`)
The `Drivers` class represents driver profiles and their association with users and vehicles.

| Field Name | Data Type | Database Mapping | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `@Id`, `UUID` (Auto-generated) | Unique driver profile ID. |
| `userId` | `UUID` | `user_id` (Unique, Nullable = false) | Foreign key pointing to the user account in the identity service. |
| `licenseNumber` | `String` | `license_number` | Driver's license registration number. |
| `currentVehicleId`| `UUID` | `current_vehicle_id` (Unique) | ID of the vehicle currently assigned to this driver. |
| `status` | `DriverStatus` | Enum (Mapped as String) | Current availability status of the driver. Default: `AVAILABLE`. |

### DriverStatus Enum (`DriverStatus.java`)
Represents the current operational status of a driver:
- `AVAILABLE`: The driver is ready to be assigned to a vehicle or task.
- `BUSY`: The driver is currently on a trip or performing a task.
- `OFFLINE`: The driver is off-duty.

---

## 2. Vehicle Information

### Vehicles Entity (`Vehicles.java`)
The `Vehicles` class defines the individual transport units in the fleet.

| Field Name | Data Type | Database Mapping | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `@Id`, `UUID` (Auto-generated) | Unique vehicle record ID. |
| `plateNumber` | `String` | `plate_number` (Unique, Nullable = false) | License plate number of the vehicle. |
| `currentDriverId`| `UUID` | `current_driver_id` (Unique) | ID of the driver currently operating this vehicle. |
| `vehicleCategories`| `VehicleCategories`| `@ManyToOne`, `category_id` | Associated type/category containing dimensional and weight constraints. |
| `status` | `VehicleStatus` | Enum (Mapped as String) | Current status of the vehicle. Default: `ACTIVE`. |

### VehicleStatus Enum (`VehicleStatus.java`)
Represents the current condition of the vehicle:
- `ACTIVE`: Available for scheduling and tasks.
- `MAINTENANCE`: Under routine checkup or servicing.
- `BROKEN`: Damaged/out of order and cannot be assigned.

---

## 3. Vehicle Categories Information

### VehicleCategories Entity (`VehicleCategories.java`)
Defines the dimensions, types, and capacities of vehicles.

| Field Name | Data Type | Database Mapping | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `@Id`, `UUID` (Auto-generated) | Unique category ID. |
| `name` | `String` | `name` (Unique, Nullable = false) | Name of the vehicle category. |
| `vehicleType` | `VehicleType` | `vehicle_type` (Enum as String) | Base vehicle type (e.g., Truck, Van). |
| `maxWeight` | `Double` | `max_weight` | Maximum carrying capacity in kilograms/tons. |
| `boxLength` | `Double` | `box_length` | Internal cargo hold length in meters. |
| `boxWidth` | `Double` | `box_width` | Internal cargo hold width in meters. |
| `boxHeight` | `Double` | `box_height` | Internal cargo hold height in meters. |

### VehicleType Enum (`VehicleType.java`)
Specifies the physical type classification of the vehicle:
- `TRUCK`: Medium to large cargo trucks.
- `VAN`: Commercial delivery vans.
- ~~`MOTORBIKE`~~: removed 2026-10-03 — the platform only accepts cargo trucks/vans.
