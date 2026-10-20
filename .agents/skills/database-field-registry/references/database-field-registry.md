# Vector Backend Database Field Registry

## Scope and trust level

Snapshot from source code on 2026-08-23. The entity/schema files named in each section are the source of truth for this document. It covers persistent models only; request/response/event DTO fields are out of scope unless they materialize in a table or collection.

`Column/key` preserves an explicit `@Column`, `@JoinColumn`, TypeORM decorator, or Mongoose key. `implicit` means the source does not declare the physical name; consult the active ORM naming strategy or the migration/database before using a physical column name. Do not invent a migration from a camelCase property name.

| Service | Persistence | Models in scope | Not a local DB schema |
| --- | --- | --- | --- |
| IAM | JPA relational | users, profiles, KYC, authorization, sessions, audit | — |
| Fleet | JPA relational | drivers, vehicles, tasks, bookings, incidents | — |
| Order | JPA relational | orders, contacts, items, histories | — |
| Payment | JPA relational | wallets, transactions, T+0 advances | Identifier types require a design decision; see warnings. |
| Dispatcher | TypeORM PostgreSQL | merchant projection, routing/manifests, 3PL | — |
| Location | Mongoose/MongoDB | location history | Redis is a cache, not a persistent registry model. |
| API Gateway | none found | — | Routing only. |
| AI Routing | none found | — | VRP request/response models are not a local DB. |
| Storage | none found | — | Object store metadata schema is not implemented locally. |
| Driver Simulator | none found | — | Test/simulation utility. |

## Canonical concepts and owners

| Concept | Canonical owner and field | Allowed copies/references | Never treat as |
| --- | --- | --- | --- |
| User identity/login | IAM `users.id` (`UUID`) | `user_id` logical references; Fleet driver projection | Fleet driver ID or Payment `wallets.user_id` without type mapping |
| User profile/identity card | IAM `user_profiles.user_id` | API/event data only when needed | Driver KYC document or a generic profile blob |
| Driver KYC | IAM `drivers.id`, `drivers.user_id` | Fleet may receive operational setup | Fleet driver record or IAM `users` fields |
| Driver operational availability | Fleet `drivers.id`, `drivers.user_id`, `drivers.status` | Dispatcher/Fleet task/booking references | IAM `Driver.driverStatus`, whose meaning is KYC/setup lifecycle |
| Enterprise/merchant | IAM `enterprises.id` | Dispatcher `merchants.id` is a local projection of it | A second enterprise master record |
| Vehicle and capacity | Fleet `vehicles.id`, `vehicle_categories.id` | Dispatcher manifest references | A dispatcher-owned vehicle record |
| Order master | Order `orders.id`, `orders.order_code` | Fleet tasks, Dispatcher stops/orders, Payment transaction `order_id` reference | A routing snapshot or payment record |
| Money balance | Payment `wallets.balance` and related balances | Immutable transaction records | `Order.total_amount`, which is an order value not a wallet balance |
| Payment movement | Payment `payment_transactions.id` | Order/payment status reference | Wallet balance itself |
| Dispatch plan | Dispatcher `manifests.id` | Fleet `manifest_id`, Payment advance reference | An order or vehicle booking |
| Active-route add-on proposal | Dispatcher `manifest_addon_offers.id` | Driver-facing offer payload | A manifest replacement before acceptance |
| Location history | Location `LocationHistory` document | Redis current-location cache | An order contact coordinate or a generic address |

## Identifier and coordinate rules

- Treat every cross-service reference as a logical ID. The databases are independently owned and must not add cross-service foreign keys.
- `lat` means latitude and `lng` means longitude. In `LocationHistory.location.coordinates`, the GeoJSON order is `[longitude, latitude]`, not `[latitude, longitude]`.
- Use `order_code`, `booking_code`, `manifest_code`, `advance_code`, and `reference_code` only as human/external business identifiers; do not substitute them for primary keys.
- `created_at`/`updated_at` are audit timestamps. A domain timestamp such as `verified_at`, `disbursed_at`, `actual_start_at`, or `timestamp` must retain its own meaning.

## IAM service

Source: `iam-service/src/main/java/fit/iuh/se/iamservice/model/`.

### `users`

Source: `User.java`. `roles`, `userProfile`, `driverProfile`, and `enterpriseProfile` are relations, not scalar columns in `users`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Stable IAM identity. |
| `phoneNumber` | implicit | string, unique, max 20, nullable | Login/contact phone number; not proof of verification. |
| `email` | implicit | string, unique, max 100, nullable | Login/contact email; not proof of verification. |
| `passwordHash` | implicit | string, max 255, nullable | Password hash only; never raw password. |
| `displayName` | implicit | string, max 100, nullable | User-facing name, not KYC legal name. |
| `avatarUrl` | implicit | string, max 500, nullable | URL to avatar. |
| `isPhoneVerified` | implicit | boolean, required, default `false` | Whether the phone verification flow completed. |
| `isRoleSelected` | implicit | boolean, required, default `false` | Whether initial role selection completed. |
| `failedLoginAttempts` | implicit | int, required, default `0` | Consecutive/recorded failed login counter for lock logic. |
| `lockedUntil` | implicit | `Instant`, nullable | Lock expiry; absence means no timed lock. |
| `status` | `status` | `UserStatus`, required, default `ACTIVE`: `ACTIVE`, `LOCKED` | Account availability state. |
| `loginType` | implicit | `LoginType`, required, default `LOCAL`: `LOCAL`, `GLOBAL` | Authentication provider category; does not contain provider identity. |
| `providerId` | implicit | string, max 255, nullable | External provider's subject ID. |
| `isEmailVerified` | implicit | boolean, required, default `false` | Whether email verification completed. |
| `createdAt` | implicit | `Instant`, required, immutable audit | Record creation time. |
| `updatedAt` | implicit | `Instant`, required audit | Last persisted update time. |
| `deletedAt` | implicit | `Instant`, nullable | Soft-deletion timestamp. |

### `user_profiles`

Source: `UserProfile.java`. This is a one-to-one extension of IAM `users`; it shares the user primary key.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `userId` | `user_id` | UUID, PK and FK to `users.id` | Owner identity; there cannot be two profiles per user. |
| `dob` | implicit | `LocalDate`, nullable | Date of birth, not a timestamp. |
| `gender` | implicit | string, max 20, nullable | Self/profile gender value; no source enum constraint. |
| `address` | implicit | string, max 500, nullable | Main address. |
| `contactAddress` | implicit | string, max 500, nullable | Separate correspondence/contact address. |
| `identityCardNumber` | `identity_card_number` | string, max 50, nullable | Government identity-card number. |
| `identityCardIssueDate` | `identity_card_issue_date` | `LocalDate`, nullable | Identity-card issue date. |
| `identityCardIssuePlace` | `identity_card_issue_place` | string, max 255, nullable | Identity-card issuing authority/place. |
| `identityCardFrontImageUrl` | `identity_card_front_image_url` | string, max 500, nullable | Front-side identity-card image URL. |
| `identityCardBackImageUrl` | `identity_card_back_image_url` | string, max 500, nullable | Back-side identity-card image URL. |

### `drivers` (IAM KYC)

Source: `Driver.java`. Do not confuse this with Fleet `drivers`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | IAM driver-KYC record ID. |
| `user` | `user_id` | UUID FK, required, unique | IAM user that owns this KYC record. |
| `fullName` | implicit | string, required, max 100 | Legal/full driver name submitted for KYC. |
| `nationalId` | implicit | string, required, unique, max 50 | National identity number. |
| `nationalIdFrontUrl` | implicit | string, required, max 500 | National-ID front image URL. |
| `nationalIdBackUrl` | implicit | string, required, max 500 | National-ID back image URL. |
| `licenseNumber` | implicit | string, required, unique, max 50 | Driving-licence number. |
| `licenseClass` | implicit | string, required, max 20 | Driving-licence class. |
| `licenseFrontUrl` | implicit | string, required, max 500 | Licence front image URL. |
| `licenseBackUrl` | implicit | string, required, max 500 | Licence back image URL. |
| `verifyStatus` | implicit | `VerifyStatus`, required, default `PENDING`: `PENDING`, `APPROVED`, `REJECTED` | KYC review decision. |
| `driverStatus` | implicit | IAM `DriverStatus`, required, default `NONE`: `NONE`, `INCOMPLETE`, `PENDING_APPROVAL`, `ACTIVE` | Driver onboarding/KYC readiness; not Fleet availability. |
| `rejectReason` | implicit | text, nullable | Reviewer-provided KYC rejection reason. |
| `verifiedBy` | `verified_by` | UUID FK to `users.id`, nullable | IAM reviewer who made the decision. |
| `verifiedAt` | implicit | `Instant`, nullable | Time KYC decision was recorded. |
| `expiresAt` | implicit | `Instant`, nullable | KYC/driver-document expiry time. |
| `createdAt` | implicit | `Instant`, required audit | Creation time. |
| `updatedAt` | implicit | `Instant`, required audit | Last update time. |

### `enterprises`

Source: `Enterprise.java`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Enterprise master ID. |
| `user` | `user_id` | UUID FK, required, unique | IAM user representing the enterprise account. |
| `companyLegalName` | implicit | string, required, max 255 | Legal registered company name. |
| `taxCode` | implicit | string, required, unique, max 50 | Company tax identifier. |
| `businessLicenseUrl` | implicit | string, required, max 500 | URL to business-registration evidence. |
| `longitude` | `longitude` | double, nullable | Enterprise location longitude. |
| `latitude` | `latitude` | double, nullable | Enterprise location latitude. |
| `streetAddress` | implicit | string, max 255, nullable | Human-readable enterprise street address. |
| `verifyStatus` | implicit | `VerifyStatus`, required, default `PENDING`: `PENDING`, `APPROVED`, `REJECTED` | Enterprise KYC review decision. |
| `rejectReason` | implicit | text, nullable | Reviewer-provided rejection reason. |
| `verifiedBy` | `verified_by` | UUID FK to `users.id`, nullable | IAM reviewer. |
| `verifiedAt` | implicit | `Instant`, nullable | Time KYC decision was recorded. |
| `createdAt` | implicit | `Instant`, required audit | Creation time. |
| `updatedAt` | implicit | `Instant`, required audit | Last update time. |

### Authorization, sessions, and audit

Sources: `Role.java`, `Permission.java`, `Session.java`, `AuditLog.java`.

| Table | Field | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- | --- |
| `roles` | `id` | `id` | UUID, generated PK | Role ID. |
| `roles` | `name` | implicit | `RoleType`, required, unique, max 50: `BUSINESS`, `DRIVER`, `SUPER_ADMIN` | System role code. `DISPATCHER` retired 2026-10-20; `RoleNameMigration` merges any leftover row into `SUPER_ADMIN`. |
| `roles` | `description` | implicit | string, max 255, nullable | Human-readable role explanation. |
| `permissions` | `id` | `id` | UUID, generated PK | Permission ID. |
| `permissions` | `name` | implicit | string, required, unique, max 100 | Unique permission code. |
| `permissions` | `description` | implicit | string, max 255, nullable | Human-readable permission explanation. |
| `user_roles` | `user_id` | join key | UUID FK to `users.id` | Membership of a user in a role. |
| `user_roles` | `role_id` | join key | UUID FK to `roles.id` | Assigned role. |
| `role_permissions` | `role_id` | join key | UUID FK to `roles.id` | Role receiving permission. |
| `role_permissions` | `permission_id` | join key | UUID FK to `permissions.id` | Permission granted to role. |
| `sessions` | `id` | `id` | UUID, generated PK | Session record ID. |
| `sessions` | `user` | `user_id` | UUID FK, required | Session owner. |
| `sessions` | `refreshToken` | implicit | string, required, unique, max 500 | Refresh-token value; sensitive credential. |
| `sessions` | `expiresAt` | implicit | `Instant`, required | Refresh-token expiry time. |
| `sessions` | `isRevoked` | implicit | boolean, required, default `false` | Explicit session revocation flag. |
| `sessions` | `deviceInfo` | implicit | string, max 255, nullable | Client device descriptor. |
| `sessions` | `ipAddress` | implicit | string, max 45, nullable | Client network address. |
| `sessions` | `createdAt` | implicit | `Instant`, required, immutable audit | Session creation time. |
| `audit_logs` | `id` | `id` | UUID, generated PK | Audit event ID. |
| `audit_logs` | `actorUser` | `actor_user_id` | UUID FK, required | User who executed the action. |
| `audit_logs` | `action` | implicit | string, required, max 100 | Audited action code/name. |
| `audit_logs` | `targetType` | implicit | string, required, max 50 | Entity type of the target. |
| `audit_logs` | `targetId` | implicit | UUID, required | Target entity ID. |
| `audit_logs` | `metadata` | implicit | text, nullable | Supplemental audit payload; define a versioned JSON structure before use. |
| `audit_logs` | `createdAt` | implicit | `Instant`, required, immutable audit | Audit-event time. |

## Fleet service

Source: `fleet-service/src/main/java/iuh/fit/se/fleetservice/entity/`.

### `drivers` (Fleet projection)

Source: `Drivers.java`. It represents operational driver data, not IAM KYC.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Fleet driver record ID. |
| `userId` | `user_id` | UUID, required, unique logical IAM reference | IAM identity of the driver projection. |
| `fullName` | `full_name` | string, nullable | Operational display snapshot of driver name. |
| `phoneNumber` | `phone_number` | string, nullable | Operational contact snapshot; not IAM source of truth. |
| `licenseNumber` | `license_number` | string, nullable | Operational licence snapshot. |
| `licenseClass` | `license_class` | string, max 20, nullable | Operational licence class snapshot. |
| `licenseIssueDate` | `license_issue_date` | `LocalDate`, nullable | Licence issue date. |
| `licenseExpiryDate` | `license_expiry_date` | `LocalDate`, nullable | Licence expiry date. |
| `licenseFrontImageUrl` | `license_front_image_url` | string, max 500, nullable | Licence front image URL. |
| `licenseBackImageUrl` | `license_back_image_url` | string, max 500, nullable | Licence back image URL. |
| `currentVehicleId` | `current_vehicle_id` | UUID, unique, nullable | Currently assigned vehicle; logical Fleet vehicle reference. |
| `status` | implicit | Fleet `DriverStatus`, default `AVAILABLE`: `AVAILABLE`, `BUSY`, `OFFLINE` | Dispatch availability; not KYC state. |

### `vehicles` and `vehicle_categories`

Sources: `Vehicles.java`, `VehicleCategories.java`.

| Table | Field | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- | --- |
| `vehicles` | `id` | `id` | UUID, generated PK | Fleet vehicle ID. |
| `vehicles` | `plateNumber` | `plate_number` | string, required, unique | Vehicle registration plate. |
| `vehicles` | `brand` | implicit | string, max 100, nullable | Manufacturer/brand. |
| `vehicles` | `color` | implicit | string, max 50, nullable | Vehicle colour. |
| `vehicles` | `registrationCertificateFrontImageUrl` | `registration_certificate_front_image_url` | string, max 500, nullable | Registration certificate front image URL. |
| `vehicles` | `registrationCertificateBackImageUrl` | `registration_certificate_back_image_url` | string, max 500, nullable | Registration certificate back image URL. |
| `vehicles` | `inspectionExpiryDate` | `inspection_expiry_date` | `LocalDate`, nullable | Vehicle-inspection expiry date. |
| `vehicles` | `inspectionCertificateImageUrl` | `inspection_certificate_image_url` | string, max 500, nullable | Inspection certificate image URL. |
| `vehicles` | `currentDriverId` | `current_driver_id` | UUID, unique, nullable | Currently assigned Fleet driver reference. |
| `vehicles` | `vehicleCategories` | `category_id` | UUID FK, required | Capacity/type category. |
| `vehicles` | `status` | implicit | `VehicleStatus`, default `ACTIVE`: `ACTIVE`, `MAINTENANCE`, `BROKEN` | Operational vehicle condition. |
| `vehicle_categories` | `id` | `id` | UUID, generated PK | Vehicle-category ID. |
| `vehicle_categories` | `name` | implicit | string, required, unique | Category business name. |
| `vehicle_categories` | `vehicleType` | `vehicle_type` | `VehicleType`, nullable: `TRUCK`, `VAN` (`MOTORBIKE` removed 2026-10-03) | High-level vehicle kind. |
| `vehicle_categories` | `maxWeight` | `max_weight` | double, nullable, kilograms (kg) | Maximum supported cargo weight. Dispatcher maps this to VRP `maxWeightKg`; never treat it as pounds or a package count. |
| `vehicle_categories` | `boxLength` | `box_length` | double, nullable, centimetres (cm) | Internal cargo-box length. Dispatcher converts to `boxLengthM` exactly once before calling AI Routing. |
| `vehicle_categories` | `boxWidth` | `box_width` | double, nullable, centimetres (cm) | Internal cargo-box width; same cm unit as length/height. |
| `vehicle_categories` | `boxHeight` | `box_height` | double, nullable, centimetres (cm) | Internal cargo-box height; cubic capacity is `(length * width * height) / 1,000,000` in m³. |

### `vehicle_bookings`

Source: `VehicleBookings.java`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Vehicle-booking ID. |
| `bookingCode` | `booking_code` | string, required, unique | Human/business booking code. |
| `vehicle` | `vehicle_id` | UUID FK, required | Booked Fleet vehicle. |
| `driver` | `driver_id` | UUID FK, required | Driver allocated with vehicle. |
| `orderId` | `order_id` | UUID, nullable logical Order reference | Order requiring the booking. |
| `manifestId` | `manifest_id` | UUID, nullable logical Dispatcher reference | Route manifest requiring the booking. |
| `taskId` | `task_id` | UUID, nullable logical Fleet task reference | Task requiring the booking. |
| `plannedStartAt` | `planned_start_at` | `LocalDateTime`, required | Intended booking start. |
| `plannedEndAt` | `planned_end_at` | `LocalDateTime`, required | Intended booking end. |
| `actualStartAt` | `actual_start_at` | `LocalDateTime`, nullable | Actual vehicle-use start. |
| `actualEndAt` | `actual_end_at` | `LocalDateTime`, nullable | Actual vehicle-use end. |
| `note` | implicit | text, nullable | Booking-specific free text; not a task or order note. |
| `status` | implicit | `VehicleBookingStatus`, default `BOOKED`: `BOOKED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED` | Booking lifecycle. |
| `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Creation time. |
| `updatedAt` | `updated_at` | `LocalDateTime`, audit | Last update time. |

### `driver_tasks` and `driver_incidents`

Sources: `Tasks.java`, `Incidents.java`.

| Table | Field | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- | --- |
| `driver_tasks` | `id` | `id` | UUID, generated PK | Task ID. |
| `driver_tasks` | `manifestId` | `manifest_id` | UUID, nullable logical Dispatcher reference; unique with `orderId` + `taskType` | Parent route manifest. The composite uniqueness makes Dispatcher `manifest.created` idempotent per physical stop. |
| `driver_tasks` | `orderId` | `order_id` | UUID, required logical Order reference | Order being picked up/delivered. |
| `driver_tasks` | `driverId` | `driver_id` | UUID, nullable logical Fleet reference | Assigned Fleet driver. |
| `driver_tasks` | `vehicleId` | `vehicle_id` | UUID, nullable logical Fleet reference | Vehicle used for task. |
| `driver_tasks` | `taskType` | `task_type` | `TaskType`, nullable: `PICKUP`, `DELIVERY`; unique with `manifestId` + `orderId` | Physical action at this task stop. A pickup and delivery are distinct tasks, never duplicate rows. |
| `driver_tasks` | `address` | implicit | text, nullable | Task address snapshot. |
| `driver_tasks` | `lat` | implicit | double, nullable | Latitude for task stop. |
| `driver_tasks` | `lng` | implicit | double, nullable | Longitude for task stop. |
| `driver_tasks` | `sequenceOrder` | `sequence_order` | int, nullable | Route ordering position. |
| `driver_tasks` | `status` | implicit | `TaskStatus`, default `ASSIGNED`: `ASSIGNED`, `EN_ROUTE`, `ARRIVED`, `SUCCESS`, `FAILED`, `CANCELLED` | Task execution lifecycle. |
| `driver_tasks` | `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Creation time. |
| `driver_tasks` | `updatedAt` | `updated_at` | `LocalDateTime`, audit | Last update time. |
| `driver_incidents` | `id` | `id` | UUID, generated PK | Incident ID. |
| `driver_incidents` | `driver` | `driver_id` | UUID FK, required | Reporting/affected Fleet driver. |
| `driver_incidents` | `vehicle` | `vehicle_id` | UUID FK, nullable | Affected vehicle if applicable. |
| `driver_incidents` | `task` | `task_id` | UUID FK, nullable | Affected task if applicable. |
| `driver_incidents` | `incidentType` | `incident_type` | `IncidentType`, nullable: `BREAKDOWN`, `ACCIDENT`, `WEATHER`, `TRAFFIC_JAM`, `NETWORK_ISSUE` | Incident classification. |
| `driver_incidents` | `severity` | implicit | `Severity`, nullable: `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` | Operational urgency/impact. |
| `driver_incidents` | `description` | implicit | text, nullable | Human description of the incident. |
| `driver_incidents` | `lat` | implicit | double, nullable | Incident latitude. |
| `driver_incidents` | `lng` | implicit | double, nullable | Incident longitude. |
| `driver_incidents` | `evidenceImages` | `evidence_images` | text, nullable; JSON string | Evidence-image list serialized as JSON; maintain a versioned array-of-URLs contract. |
| `driver_incidents` | `status` | implicit | `IncidentStatus`, default `REPORTED`: `REPORTED`, `PROCESSING`, `RESOLVED` | Incident resolution lifecycle. |
| `driver_incidents` | `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Report creation time. |
| `driver_incidents` | `resolvedAt` | `resolved_at` | `LocalDateTime`, nullable | Time the incident was resolved. |

## Order service

Source: `order-service/src/main/java/fit/iuh/se/orderservice/entities/`.

### `orders`

Source: `Order.java`. `items`, `histories`, and `contact` are relations; their fields are documented in their own tables.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Order master ID. |
| `orderCode` | `order_code` | string, required, unique | Human/business order code. |
| `customerId` | `customer_id` | UUID, nullable logical IAM user reference | IAM account that submitted or is the customer-side actor for the order. It is not the merchant identity. |
| `enterpriseId` | `enterprise_id` | UUID, nullable logical IAM Enterprise reference | Enterprise that owns the business order. Dispatcher maps this exact ID to `dispatcher_orders.merchant_id`; never substitute `customerId`. |
| `totalAmount` | `total_amount` | `BigDecimal`, nullable | Goods/order amount before shipping/final calculation; not wallet balance. |
| `shippingFee` | `shipping_fee` | `BigDecimal`, nullable | Transport charge. |
| `finalAmount` | `final_amount` | `BigDecimal`, nullable | Final amount charged for the order. Define calculation/version before changing. |
| `paymentMethod` | `payment_method` | string, nullable; no entity enum | Chosen payment method. Values are not constrained by this entity, so do not introduce a new literal without an explicit contract. |
| `paymentStatus` | `payment_status` | string, nullable; no entity enum | Payment state projection on the order. It is not `OrderStatus`. |
| `codAmount` | `cod_amount` | `BigDecimal`, nullable | Cash-on-delivery goods amount collected from receiver; not automatically shipping fee. |
| `status` | `status` | `OrderStatus`, nullable: `CREATED`, `ASSIGNED`, `PICKING_UP`, `PICKED_UP`, `IN_TRANSIT`, `DELIVERED`, `DELAYED`, `RETURNING`, `RETURNED`, `CANCELED` | Order fulfilment state machine. |
| `serviceType` | `service_type` | `ServiceType`, nullable: `EXPRESS`, `STANDARD` | Delivery service tier. |
| `priorityType` | `priority_type` | `PriorityType`, nullable: `NORMAL`, `URGENT` | Operational dispatch priority. |
| `notes` | `notes` | text, nullable | Order-level instructions, not item or booking notes. |
| `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Order creation time. |
| `updatedAt` | `updated_at` | `LocalDateTime`, audit | Last persisted change time. |

### `order_contacts`

Source: `OrderContact.java`. One contact record belongs to one order via `order_id`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Contact record ID. |
| `order` | `order_id` | UUID FK, required | Parent order. |
| `senderName` | `sender_name` | string, max 50, nullable | Pickup contact name. |
| `senderPhone` | `sender_phone` | string, max 20, nullable | Pickup contact phone. |
| `senderAddress` | `sender_address` | text, nullable | Full pickup address. |
| `senderProvince` | `sender_province` | string, nullable | Pickup province/city administrative label. |
| `senderDistrict` | `sender_district` | string, nullable | Pickup district label. |
| `senderWard` | `sender_ward` | string, nullable | Pickup ward label. |
| `senderLat` | `sender_lat` | double, nullable | Pickup latitude. |
| `senderLng` | `sender_lng` | double, nullable | Pickup longitude. |
| `receiverName` | `receiver_name` | string, max 50, nullable | Delivery contact name. |
| `receiverPhone` | `receiver_phone` | string, max 20, nullable | Delivery contact phone. |
| `receiverAddress` | `receiver_address` | text, nullable | Full delivery address. |
| `receiverProvince` | `receiver_province` | string, nullable | Delivery province/city administrative label. |
| `receiverDistrict` | `receiver_district` | string, nullable | Delivery district label. |
| `receiverWard` | `receiver_ward` | string, nullable | Delivery ward label. |
| `receiverLat` | `receiver_lat` | double, nullable | Delivery latitude. |
| `receiverLng` | `receiver_lng` | double, nullable | Delivery longitude. |

### `order_items` and `order_histories`

Sources: `OrderItem.java`, `OrderHistory.java`.

| Table | Field | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- | --- |
| `order_items` | `id` | `id` | UUID, generated PK | Order-item ID. |
| `order_items` | `order` | `order_id` | UUID FK, required | Parent order. |
| `order_items` | `itemName` | `item_name` | string, required | Descriptive item name. |
| `order_items` | `length` | `length` | double, nullable | Item length; unit must match width/height and dispatch volume calculation. |
| `order_items` | `height` | `height` | double, nullable | Item height. |
| `order_items` | `width` | `width` | double, nullable | Item width. |
| `order_items` | `weight` | `weight` | double, nullable | Item weight; unit must match vehicle category and manifest weight. |
| `order_items` | `quantity` | `quantity` | int, nullable | Number of like items. |
| `order_items` | `isFragile` | `is_fragile` | boolean, nullable | Whether special fragile handling is requested. |
| `order_items` | `declaredValue` | `declared_value` | `BigDecimal(15,2)`, nullable | Declared item value, not `totalAmount`. |
| `order_items` | `notes` | `notes` | text, nullable | Item-specific handling note. |
| `order_histories` | `id` | `id` | UUID, generated PK | History-event ID. |
| `order_histories` | `order` | `order_id` | UUID FK, required | Parent order. |
| `order_histories` | `status` | `status` | `OrderStatus`, required | Order state observed/entered at this history point. |
| `order_histories` | `locationHubId` | `location_hub_id` | int, nullable | Location-hub reference. This has no local FK in source; define owner/type before reuse. |
| `order_histories` | `driverId` | `driver_id` | UUID, nullable logical Fleet reference | Driver associated with this transition. |
| `order_histories` | `description` | `description` | text, nullable | Human explanation of history event. |
| `order_histories` | `updatedByUserId` | `updated_by_user_id` | UUID, nullable logical IAM reference | User who triggered/recorded the transition. |
| `order_histories` | `evidenceImageUrl` | `evidence_image_url` | text, nullable | Immutable storage URL snapshot received with a successful pickup or POD event. It is the order audit reference, not an image binary or transient mobile URI. |
| `order_histories` | `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Time history entry was created. |

## Payment service

Sources: `payment-service/src/main/java/fit/iuh/se/paymentservice/entity/`.

### Identifier contract

`wallets.user_id` is a string representation of the canonical IAM user UUID. Fleet profile IDs are not wallet keys: resolve `fleetDriverId -> driverUserId` through Fleet before financial writes. Payment stores Order UUIDs as strings in ledger/settlement tables because they are logical cross-service references, not cross-database foreign keys.

### `wallets`

Source: `Wallet.java`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | long, generated identity PK | Wallet record ID. |
| `userId` | `user_id` | string, required, unique, max 100 | Canonical IAM wallet owner ID. |
| `balance` | `balance` | `BigDecimal(19,2)`, required | Spendable wallet balance. |
| `holdBalance` | `hold_balance` | `BigDecimal(19,2)`, required, default `0` | Reserved/held balance, distinct from spendable balance. |
| `marginLoanBalance` | `margin_loan_balance` | `BigDecimal(19,2)`, required, default `0` | Outstanding margin-loan principal. |
| `creditLimit` | `credit_limit` | `BigDecimal(19,2)`, required, default `0` | Maximum configured margin credit. |
| `autoDeductRate` | `auto_deduct_rate` | double, required, default `0.5` | Fraction of eligible earnings automatically applied to debt. |
| `currency` | `currency` | string, required, max 10, default `VND` | ISO/currency code for every monetary amount. |
| `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Wallet creation time. |
| `updatedAt` | `updated_at` | `LocalDateTime`, audit | Last balance/configuration update time. |

### `payment_transactions`

Source: `PaymentTransaction.java`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | long, generated identity PK | Payment transaction ID. |
| `wallet` | `wallet_id` | long FK, required | Wallet whose ledger movement is recorded. |
| `amount` | `amount` | `BigDecimal(19,2)`, required | Monetary amount of this movement; direction comes from transaction type, not the sign alone. |
| `balanceBefore` | `balance_before` | `BigDecimal(19,2)`, nullable | Structured balance snapshot before the wallet movement. |
| `balanceAfter` | `balance_after` | `BigDecimal(19,2)`, nullable | Structured balance snapshot after the wallet movement. |
| `referenceId` | `reference_id` | string, max 100, nullable | Domain reference; for COD settlement this is canonical `driverUserId`. |
| `referenceType` | `reference_type` | string, max 50, nullable | Domain namespace; COD uses `COD_SETTLEMENT`. |
| `transactionType` | `transaction_type` | enum, required | Includes escrow hold/refund/remittance, business COD remittance, deposits, withdrawals, payouts, and `UNMATCHED_SEPAY_TRANSFER`; legacy COD enum values remain readable only. |
| `status` | `status` | enum, required: `PENDING`, `SUCCESS`, `FAILED`, `CANCELLED`, `NEEDS_REVIEW` | Ledger processing/reconciliation state, not order fulfilment state. |
| `orderId` | `order_id` | string, nullable | Order reference as stored by Payment. Its type differs from Order UUID; see warning. |
| `description` | `description` | string, max 255, nullable | Human-readable transaction description. |
| `referenceCode` | `reference_code` | string, max 100, nullable, unique when non-null | Global Sepay/provider idempotency reference. |
| `createdAt` | `created_at` | `LocalDateTime`, immutable audit | Transaction creation time. |
| `updatedAt` | `updated_at` | `LocalDateTime`, audit | Last processing state update. |

### `cod_settlements`

Source: `CodSettlement.java` and Flyway `V1__create_cod_settlements.sql`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | long, generated identity PK | Settlement row ID. |
| `orderId` | `order_id` | string, required | Logical Order UUID. |
| `driverUserId` | `driver_user_id` | string, required | Canonical IAM driver wallet owner; unique with `order_id`. |
| `fleetDriverId` | `fleet_driver_id` | string, required | Fleet profile used to prove shipment-unit ownership. |
| `businessUserId` | `business_user_id` | string, required | Canonical IAM business wallet owner. |
| `orderCode` | `order_code` | string, nullable | Human-readable Order snapshot. |
| `amount` | `amount` | `numeric(19,2)`, required, positive | Declared value for this driver's shipment units. |
| `state` | `state` | string enum: `OPEN`, `CASH_SETTLED`, `QR_SETTLED`, `CANCELLED` | Mutual-exclusion state for cash, QR, and cancellation. |
| `winningReferenceCode` | `winning_reference_code` | string, nullable, unique when non-null | Sepay reference that won a QR settlement. |
| `settledAt` | `settled_at` | timestamp, nullable | Terminal transition time. |
| `version` | `version` | long, required | Optimistic audit/version field; row locking is the concurrency authority. |
| `createdAt`, `updatedAt` | `created_at`, `updated_at` | timestamp, required | Settlement audit timestamps. |

### `driver_advances_t0`

Source: `DriverAdvanceT0.java`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | long, generated identity PK | T+0 advance record ID. |
| `advanceCode` | `advance_code` | string, required, unique, max 50 | Human/business advance code. |
| `driverId` | `driver_id` | string, required | Canonical IAM driver wallet owner stored as a logical reference. |
| `manifestId` | `manifest_id` | string, required, max 100 | Dispatcher manifest reference stored as string. |
| `manifestCode` | `manifest_code` | string, max 100, nullable | Human-readable manifest code snapshot. |
| `tripEarnings` | `trip_earnings` | `BigDecimal(19,2)`, required | Gross earnings eligible for advance. |
| `feeRate` | `fee_rate` | `BigDecimal(5,4)`, required, default `0.015` | Fractional advance fee rate (`0.015` means 1.5%), not a percentage integer. |
| `feeAmount` | `fee_amount` | `BigDecimal(19,2)`, required | Currency fee deducted from earnings. |
| `netDisbursed` | `net_disbursed` | `BigDecimal(19,2)`, required | Net amount instantly credited/disbursed. |
| `status` | `status` | string, required, max 20, default `DISBURSED` | Advance settlement status. No enum exists in source; define transition contract before adding values. |
| `disbursedAt` | `disbursed_at` | `LocalDateTime`, immutable audit | Actual T+0 disbursement time. |

## Dispatcher service

Source: `dispatcher-service/src/entities/`. TypeORM has `synchronize: true`; still require a reviewed migration strategy for production changes.

### `merchants`, `dispatcher_orders`, and `external_hubs`

Sources: `merchant.entity.ts`, `dispatcher-order.entity.ts`, `external-hub.entity.ts`.

| Table | Field | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- | --- |
| `merchants` | `id` | `id` | UUID PK, supplied | IAM `enterprises.id` projection key; never generate a second merchant master ID. |
| `merchants` | `merchantName` | `merchant_name` | varchar, required | Dispatch-facing enterprise name snapshot. |
| `merchants` | `phoneNumber` | `phone_number` | varchar, required | Dispatch-facing contact phone snapshot. |
| `merchants` | `address` | `address` | text, nullable | Merchant location/address snapshot. |
| `merchants` | `lat` | `lat` | float, nullable | Merchant latitude. |
| `merchants` | `lng` | `lng` | float, nullable | Merchant longitude. |
| `merchants` | `status` | `status` | varchar, default `ACTIVE`: comment documents `ACTIVE`, `INACTIVE`, `SUSPENDED` | Merchant availability in dispatcher. |
| `dispatcher_orders` | `id` | `id` | UUID, generated PK | Dispatcher-side order routing record. |
| `dispatcher_orders` | `orderId` | `order_id` | UUID, required, unique logical Order reference | One routing record per order. |
| `dispatcher_orders` | `merchantId` | `merchant_id` | UUID, required logical Merchant reference | Merchant/enterprise that owns the order. |
| `dispatcher_orders` | `is3pl` | `is_3pl` | boolean, required, default `false` | Whether third-party logistics is involved. |
| `dispatcher_orders` | `carrierName` | `carrier_name` | varchar, nullable | 3PL carrier name when applicable. |
| `dispatcher_orders` | `trackingCode3pl` | `tracking_code_3pl` | varchar, nullable | Carrier-provided tracking code. |
| `dispatcher_orders` | `externalPickupHubId` | `external_pickup_hub_id` | UUID, nullable logical `external_hubs` reference | 3PL/external pickup hub. |
| `dispatcher_orders` | `externalDeliveryHubId` | `external_delivery_hub_id` | UUID, nullable logical `external_hubs` reference | 3PL/external delivery hub. |
| `dispatcher_orders` | `createdAt` | `created_at` | timestamp audit | Creation time. |
| `dispatcher_orders` | `updatedAt` | `updated_at` | timestamp audit | Last update time. |
| `external_hubs` | `id` | `id` | UUID, generated PK | External/3PL hub ID. |
| `external_hubs` | `partnerName` | `partner_name` | varchar, required | 3PL partner organization. |
| `external_hubs` | `hubName` | `hub_name` | varchar, required | Hub name within partner network. |
| `external_hubs` | `address` | `address` | text, required | Full hub address. |
| `external_hubs` | `lat` | `lat` | float, required | Hub latitude. |
| `external_hubs` | `lng` | `lng` | float, required | Hub longitude. |
| `external_hubs` | `contactPhone` | `contact_phone` | varchar, required | Hub contact phone. |
| `external_hubs` | `status` | `status` | varchar, default `ACTIVE`: comment documents `ACTIVE`, `INACTIVE` | External hub activation state. |

### `zones`

Source: `zone.entity.ts`.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | varchar PK, supplied | Stable dispatcher zone code. |
| `zoneName` | `zone_name` | varchar, required | Human-readable zone name. |
| `polygonGeometry` | `polygon_geometry` | text, nullable | Serialized zone boundary. Define GeoJSON/WKT format and SRID before writing a new value; it is not a coordinate pair. |
| `status` | `status` | varchar, default `ACTIVE`: comment documents `ACTIVE`, `INACTIVE` | Zone availability for dispatch. |

### `manifests` and `manifest_stops`

Sources: `manifest.entity.ts`, `manifest-stop.entity.ts`. Manifest `version` is an optimistic-concurrency value and must be checked when replacing a route.

| Table | Field | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- | --- |
| `manifests` | `id` | `id` | UUID, generated PK | Dispatch-plan ID. |
| `manifests` | `manifestCode` | `manifest_code` | varchar, required, unique | Human/business dispatch plan code. |
| `manifests` | `driverId` | `driver_id` | UUID, nullable logical Fleet reference | Driver assigned to execute plan. |
| `manifests` | `vehicleId` | `vehicle_id` | UUID, nullable logical Fleet reference | Vehicle assigned to plan. |
| `manifests` | `zoneId` | `zone_id` | varchar, nullable logical Dispatcher reference | Dispatch zone code. |
| `manifests` | `status` | `status` | varchar, default `ASSIGNED`; active values include `OFFERED`, `ASSIGNED`, `IN_PROGRESS`, `COMPLETED`, `REJECTED`, `CANCELED` | Execution-plan lifecycle. `OFFERED`, `ASSIGNED`, and `IN_PROGRESS` are a durable exclusive reservation of both `driver_id` and `vehicle_id` for a new manifest. `REJECTED` closes an unaccepted offer; retry exhaustion is recorded separately in `offer_resolution`. |
| `manifests` | `offerExpiresAt` | `offer_expires_at` | timestamp with time zone, nullable | Deadline for a driver to accept an initial `OFFERED` manifest. The Dispatcher cron is the durable owner of timeout processing; it must not be replaced by an in-memory timer. |
| `manifests` | `offerAttempt` | `offer_attempt` | int, required, default `1` | One-based offer number in an automatic re-dispatch chain; an initial dispatch is attempt 1. |
| `manifests` | `excludedVehicleIds` | `excluded_vehicle_ids` | JSONB UUID string array, required, default `[]` | Fleet vehicles excluded from this offer because they rejected or timed out in an earlier attempt of the same chain. Logical references only. |
| `manifests` | `excludedDriverIds` | `excluded_driver_ids` | JSONB UUID string array, required, default `[]` | Fleet drivers excluded from this offer because they rejected or timed out in an earlier attempt of the same chain. Logical references only. |
| `manifests` | `offerResolution` | `offer_resolution` | varchar, nullable: `DRIVER_REJECTED`, `OFFER_TIMEOUT`, `RETRY_EXHAUSTED` | Reason an initial offer closed. `RETRY_EXHAUSTED` blocks periodic recovery for its units and requires dispatcher intervention; it is not a manifest execution status. |
| `manifests` | `totalWeight` | `total_weight` | float, default `0` | Aggregate cargo weight; unit must match order item and vehicle max weight. |
| `manifests` | `totalVolume` | `total_volume` | float, default `0` | Aggregate cargo volume; unit must match stop `volume_cbm`. |
| `manifests` | `totalOrders` | `total_orders` | int, default `0` | Number of orders in this plan, not stop count. |
| `manifests` | `totalDistanceKm` | `total_distance_km` | float, default `0` | Planned route distance in kilometres. |
| `manifests` | `estimatedDurationMinutes` | `estimated_duration_minutes` | float, default `0` | Planned route duration in minutes. |
| `manifests` | `weightUtilizationPercent` | `weight_utilization_percent` | float, default `0` | Weight-capacity utilisation as percent (0–100 by meaning). |
| `manifests` | `volumeUtilizationPercent` | `volume_utilization_percent` | float, default `0` | Volume-capacity utilisation as percent (0–100 by meaning). |
| `manifests` | `createdAt` | `created_at` | timestamp audit | Creation time. |
| `manifests` | `updatedAt` | `updated_at` | timestamp audit | Last update time. |
| `manifests` | `version` | `version` | int, default `1`, TypeORM version column | Optimistic-lock version; not a business revision label. |
| `manifest_stops` | `id` | `id` | UUID, generated PK | Stop ID. |
| `manifest_stops` | `manifestId` | `manifest_id` | UUID FK, required | Parent manifest; cascade delete on parent removal. |
| `manifest_stops` | `orderId` | `order_id` | UUID, required logical Order reference | Order handled by this stop. |
| `manifest_stops` | `orderCode` | `order_code` | varchar, nullable | Order-code snapshot for display, not order key. |
| `manifest_stops` | `sequenceOrder` | `sequence_order` | int, required | Execution sequence within manifest. |
| `manifest_stops` | `stopType` | `stop_type` | varchar, default `PICKUP`; comment documents `PICKUP`, `DELIVERY` | Stop action type. |
| `manifest_stops` | `address` | `address` | text, nullable | Route-address snapshot. |
| `manifest_stops` | `lat` | `lat` | float, nullable | Stop latitude. |
| `manifest_stops` | `lng` | `lng` | float, nullable | Stop longitude. |
| `manifest_stops` | `weightKg` | `weight_kg` | float, default `0` | Stop cargo weight in kilograms. |
| `manifest_stops` | `volumeCbm` | `volume_cbm` | float, default `0` | Stop cargo volume in cubic metres. |
| `manifest_stops` | `status` | `status` | varchar, default `PENDING`; active lifecycle is `PENDING` -> `IN_PROGRESS` -> `ARRIVED` -> `SUCCESS`; `FAILED`/`CANCELED` are terminal exceptions and legacy `COMPLETED` remains readable | Stop-execution lifecycle. `ARRIVED` means the driver confirmed physical arrival; `SUCCESS` means evidence-backed handover is complete. Map to Order status by stop type, never treat this value as an Order status. |
| `manifest_stops` | `evidenceImageUrl` | `evidence_image_url` | text, nullable | Storage-service URL captured when the driver completes pickup/POD. Persist before publishing the terminal status so it can be copied to Order history. |
| `manifest_stops` | `completionNotes` | `completion_notes` | text, nullable | Driver-entered completion or arrival note. It is stop-scoped and copied to the corresponding Order history event, not to order master notes. |
| `manifest_stops` | `actualArrivalAt` | `actual_arrival_at` | timestamp with time zone, nullable | Timestamp of the actual `ARRIVED` event. Set when stop transitions to `ARRIVED`. Not updated by generic `updatedAt`. Null if no reliable arrival timestamp. |
| `manifest_stops` | `createdAt` | `created_at` | timestamp audit | Creation time. |
| `manifest_stops` | `updatedAt` | `updated_at` | timestamp audit | Last update time. |

### `manifest_addon_offers`

Source: `manifest-addon-offer.entity.ts`. It is a durable proposal for adding orders to an active manifest; it must not mutate the active route until accepted.

| Field (model) | Column/key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Add-on offer ID. |
| `manifestId` | `manifest_id` | UUID, required; indexed with status | Active manifest receiving the proposal. |
| `driverId` | `driver_id` | UUID, required; indexed with status/expiry | Driver who must accept/reject it. |
| `vehicleId` | `vehicle_id` | UUID, required | Vehicle capacity basis for proposal. |
| `baseManifestVersion` | `base_manifest_version` | int, required | Manifest version on which proposal was calculated; detect stale acceptance. |
| `newOrderIds` | `new_order_ids` | JSONB string array, required | IDs of only the newly proposed orders. |
| `newOrderSnapshots` | `new_order_snapshots` | JSONB `OrderInputDto[]`, required | Routing input snapshot for proposed new orders. |
| `proposedStops` | `proposed_stops` | JSONB `AddonOfferStopSnapshot[]`, required | Candidate full stop sequence. Each item uses `orderId`, optional `orderCode`, `sequence`, `type` (`PICKUP`/`DELIVERY`), optional address, `lat`, `lng`, optional `weightKg`, `volumeCbm`. |
| `proposedMetrics` | `proposed_metrics` | JSONB `AddonOfferMetrics`, required | Candidate totals: `totalOrders`, `totalWeightKg`, `totalVolumeCbm`, `totalDistanceKm`, `estimatedMinutes`, optional utilisation percents, `additionalDistanceKm`, `additionalMinutes`. |
| `status` | `status` | varchar, default `PENDING`: `PENDING`, `ACCEPTED`, `REJECTED`, `EXPIRED`, `SUPERSEDED` | Proposal lifecycle. There is a partial unique index allowing only one `PENDING` offer per manifest. |
| `expiresAt` | `expires_at` | `timestamp with time zone`, required | Deadline after which proposal cannot be accepted. |
| `createdAt` | `created_at` | timestamp audit | Proposal creation time. |
| `updatedAt` | `updated_at` | timestamp audit | Last proposal state update. |

## Location service

### Redis current-location cache contract (non-persistent)

`LocationHistory` below remains the persistent audit owner. Redis is only the
current-location cache used by Dispatcher candidate selection and must not be
treated as a second history store.

| Redis key | Value | Meaning and lifecycle |
| --- | --- | --- |
| `drivers:locations` | Redis GEO/ZSET; member is Fleet `drivers.id`, coordinates are `[longitude, latitude]` | Current dispatchable GPS position. A driver is eligible only when this key is returned by the radius query **and** has a fresh paired heartbeat. |
| `drivers:last_seen` | Hash `driverId -> epoch milliseconds` | Device heartbeat time recorded with the GEO update. After 60 seconds without a heartbeat, Location Service emits the connection-lost event and removes this hash entry **and** the corresponding GEO member. |

Source: `location-service/src/location/schemas/location-history.schema.ts`.

### `LocationHistory` collection (implicit MongoDB name)

Mongoose derives the collection name unless a collection option is set; the source defines no explicit collection name. Confirm the materialized MongoDB collection before scripts or migrations. Mongoose `timestamps: true` adds `createdAt` and `updatedAt`.

| Field (model) | Mongo key | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `_id` | `_id` | MongoDB ObjectId, generated | Location-history document ID. |
| `driverId` | `driverId` | string, required; indexed ascending with `timestamp` descending | Driver identifier as received by Location service. Treat as logical external reference; its UUID/string mapping must be explicit. |
| `location.type` | `location.type` | string, default/enum `Point` | GeoJSON geometry type. It must remain `Point` for the `2dsphere` index. |
| `location.coordinates` | `location.coordinates` | number array, required | GeoJSON `[longitude, latitude]` position. Do not reverse it. |
| `timestamp` | `timestamp` | `Date`, optional; indexed with `driverId` | Time at which device/location was observed. It differs from document creation time. |
| `createdAt` | `createdAt` | `Date`, Mongoose timestamp | Document persistence creation time. |
| `updatedAt` | `updatedAt` | `Date`, Mongoose timestamp | Document persistence update time. |

Indexes declared by source:

- `{ location: '2dsphere' }` for geospatial queries.
- `{ driverId: 1, timestamp: -1 }` for latest/history lookup by driver.

## Unresolved contracts that must be decided, not guessed

| Area | Current source fact | Required decision before extension |
| --- | --- | --- |
| Payment user/driver references | Payment uses `Long`; IAM/Fleet use UUID. | Canonical identifier migration or an explicit mapping table/service. |
| Payment order reference | Payment uses `String`; Order uses UUID. | Whether field carries UUID string, order code, or a new typed reference; then validate and index appropriately. |
| Order payment strings | `paymentMethod` and `paymentStatus` are plain strings. | Central allowed-values and transition contract. |
| Size/weight units | Fleet category and order-item contracts are now explicit. | `maxWeight`/item `weight` are kg; vehicle-box/item dimensions are cm; Dispatcher converts box dimensions to m and volume to m³ only at the AI Routing boundary. New consumers must reuse these units. |
| Serialized geometry/evidence | `polygonGeometry` and `evidenceImages` are text. | JSON/GeoJSON/WKT schema, versioning and validation. |
| Default physical JPA names | Several JPA fields have no explicit `@Column(name = ...)`. | Active ORM naming strategy or materialized schema before SQL references. |

## Shipment-unit and pricing extension (2026-08-23)

This section supersedes the older order-item, order-status, manifest-stop and
money descriptions above where they conflict.

### Ownership and non-duplication rules

| Concept | Canonical owner | Required rule |
| --- | --- | --- |
| Physical-package identity | Order `shipment_units.id` / `shipment_units.unit_code` | A shipment unit is one real package. Do not create dispatcher fake `*_PART_n` identifiers. |
| Package specification | Order `order_items` | Dimensions are centimetres, weight is kilograms, and fragile/declared value belong here once per homogeneous package specification. |
| Quantity | Order `order_items.quantity` | Creation expands every quantity into a `shipment_units` row. Each unit refers to its source item; never copy package dimensions/weight/value to the unit table. |
| Unit allocation | Dispatcher `manifest_stops.shipment_unit_ids` | A stop persists the parent Order UUID in `order_id` and the physical UUIDs in `shipment_unit_ids`. Several units may share one pickup/delivery stop only on the same manifest. |
| Unit progress/POD | Order `shipment_units.status` and `order_histories.shipment_unit_id` | A task event must carry `shipmentUnitIds`; POD URL/notes are retained in the history row for every affected unit. |

### `shipment_units`

Source: `order-service/.../entities/ShipmentUnit.java`.

| Field | Column | Type / constraint | Meaning |
| --- | --- | --- | --- |
| `id` | `id` | UUID, generated PK | Stable technical ID of one physical package. |
| `order` | `order_id` | UUID FK, required | Parent Order master. |
| `orderItem` | `order_item_id` | UUID FK, required; unique with `unit_number` | The package specification this unit inherits from. |
| `unitCode` | `unit_code` | string, required, unique, immutable | Human-readable package code (`<order-code>-Pnnn`); do not use it as a foreign key. |
| `unitNumber` | `unit_number` | int, required | Sequence within the source OrderItem, starting at one. |
| `status` | `status` | `ShipmentUnitStatus`, required | Individual operational state. |
| `createdAt` / `updatedAt` | `created_at` / `updated_at` | `LocalDateTime` audit | Unit creation and most recent persisted update. |

### Updated order, history, and stop contracts

- `orders.status` is the aggregate across all units. In addition to the normal lifecycle it may be `PARTIALLY_ASSIGNED`, `PARTIALLY_PICKED_UP`, `PARTIALLY_IN_TRANSIT`, or `PARTIALLY_DELIVERED`; this means valid units are on different vehicles or stages.
- `order_histories.shipment_unit_id` is a nullable UUID logical reference. It is required for newly emitted unit status/POD history and stays null only for legacy order-level history.
- `manifest_stops.shipment_unit_ids` is a nullable JSONB UUID array. It is the only Dispatcher-side persistence of unit allocation; `manifest_stops.order_id` remains the parent Order UUID.
- `order_items.declared_value` is a declared value **per physical package**, a claim/insurance cap. It must not contribute to `orders.total_amount`, `orders.final_amount`, or `cod_amount`.
- With Payment Service out of scope, `orders.total_amount` and `orders.final_amount` record the current transport charge and equal `shipping_fee`; `cod_amount` remains the receiver collection amount.
- `PricingQuoteRequest.packages` contains the same package measurements and quantity as the order request. Quote responses expose `packageCount`, `totalWeightKg`, and `totalVolumeCbm`; monetary package/weight/volume surcharges require an approved pricing policy before non-zero values are introduced.


## C8 durable assignment transport extension (2026-10-13)

Migration files are the physical-column source, not evidence of applied runtime schema. Exactly two new tables; no cross-service FK. Outbox is an immutable transport snapshot, never a second Order/Fleet master. No retention purge is introduced: deleting inbox IDs prematurely would allow old deliveries to replay business effects.

### Dispatcher `assignment_event_outbox`
Source: `dispatcher-service/src/migrations/1760000000003-AssignmentEventOutbox.ts`; writer `enqueueAssignmentEvents`, delivery `AssignmentEventPublisher`.

| Column | Type / constraint / default | Owner and meaning |
|---|---|---|
| `id` | UUID primary key, application generated | Dispatcher stable event identity and AMQP messageId, unchanged on retries. |
| `operation_id` | UUID required, local FK escrow_acceptance_operations(id) | C3 acceptance operation that owns the committed assignment intent; unique with event_key. |
| `manifest_id` | UUID required, local FK manifests(id) | Accepted local manifest aggregate, not an Order ID. |
| `event_key` | varchar(120) required | driver.assigned:{parent UUID} or manifest.created; unique per operation. |
| `routing_key` | varchar(80) required, CHECK driver.assigned or manifest.created | Existing vector.events routing contract. |
| `payload` | JSONB required | Immutable existing event JSON: parent order/unit/driver/manifest/pickup metadata, or full manifest/stops snapshot; frozen at acceptance, not live master data. |
| `status` | varchar(20), required, PENDING default; CHECK PENDING/PROCESSING/RETRY_WAIT/PUBLISHED | Delivery lifecycle; PUBLISHED means broker confirm, not consumer completion. |
| `attempt_count` | integer required, 0 default | Number of claimed publish attempts. |
| `next_attempt_at` | timestamptz required, now default | Eligibility time for pending/retry publication; due index includes created_at. |
| `lease_token` | UUID nullable | Attempt fencing identity checked atomically on publication/retry status update. |
| `lease_until` | timestamptz nullable | Expired PROCESSING rows can be claimed after worker crash/restart. |
| `created_at` | timestamptz required, now default | Local intent insertion time, not assignment business timestamp. |
| `published_at` | timestamptz nullable | Local successful broker-confirm recording time. |
| `last_error` | text nullable | Latest publish/confirm/status failure diagnostic, bounded by writer; no credentials stored. |

### Order `processed_assignment_events`
Source: `order-service/src/main/resources/db/migration/V8__processed_assignment_events.sql`; writer `DispatcherEventListener`.

| Column | Type / constraint / default | Owner and meaning |
|---|---|---|
| `event_id` | UUID primary key | Order inbox identity from AMQP messageId; deterministic compatibility identity only for legacy messages missing metadata. Unique insert and all local assignment writes share one transaction. |
| `processed_at` | timestamptz required, now default | Local inbox insertion time; row is visible to other transactions only after successful business commit. Not a broker ACK timestamp. |
