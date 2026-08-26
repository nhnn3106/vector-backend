---
name: order-service-knowledge
description: Knowledge about database tables, entities, controllers, and services for order-service
---
# order-service Knowledge Base

## 1. Database & Entities

### Entity: `OrderHistory`
- **Table Name**: `order_histories`
- **Fields**:
  - `id` (`UUID`)
  - `order` (`Order`)
  - `status` (`OrderStatus`)
  - `locationHubId` (`Integer`)
  - `driverId` (`UUID`)
  - `description` (`String`)
  - `updatedByUserId` (`UUID`)
  - `createdAt` (`LocalDateTime`)

### Entity: `OrderContact`
- **Table Name**: `order_contacts`
- **Fields**:
  - `id` (`UUID`)
  - `order` (`Order`)
  - `senderName` (`String`)
  - `senderPhone` (`String`)
  - `senderAddress` (`String`)
  - `senderProvince` (`String`)
  - `senderDistrict` (`String`)
  - `senderWard` (`String`)
  - `senderLat` (`Double`)
  - `senderLng` (`Double`)
  - `receiverName` (`String`)
  - `receiverPhone` (`String`)
  - `receiverAddress` (`String`)
  - `receiverProvince` (`String`)
  - `receiverDistrict` (`String`)
  - `receiverWard` (`String`)
  - `receiverLat` (`Double`)
  - `receiverLng` (`Double`)

### Entity: `OrderItem`
- **Table Name**: `order_items`
- **Fields**:
  - `id` (`UUID`)
  - `order` (`Order`)
  - `itemName` (`String`)
  - `length` (`Double`)
  - `height` (`Double`)
  - `width` (`Double`)
  - `weight` (`Double`)
  - `quantity` (`Integer`)
  - `isFragile` (`Boolean`)
  - `declaredValue` (`BigDecimal`)
  - `notes` (`String`)

### Entity: `Order`
- **Table Name**: `orders`
- **Fields**:
  - `id` (`UUID`)
  - `orderCode` (`String`)
  - `customerId` (`UUID`)
  - `totalAmount` (`BigDecimal`)
  - `shippingFee` (`BigDecimal`)
  - `finalAmount` (`BigDecimal`)
  - `paymentMethod` (`String`)
  - `paymentStatus` (`String`)
  - `status` (`OrderStatus`)
  - `serviceType` (`ServiceType`)
  - `priorityType` (`PriorityType`)
  - `notes` (`String`)
  - `createdAt` (`LocalDateTime`)
  - `updatedAt` (`LocalDateTime`)
  - `contact` (`OrderContact`)

## 2. Controllers

### Controller: `OrderController`
- **Base Path**: `/api/v1/orders`
- **Endpoints**:
  - `GET /api/v1/orders/{id}`
  - `GET /api/v1/orders/code/{orderCode}`
  - `GET /api/v1/orders/{id}/histories`
  - `PATCH /api/v1/orders/{id}/status`
  - `PUT /api/v1/orders/{id}`
  - `POST /api/v1/orders/{id}/cancel`

## 3. Services

### Service: `OrderService`
- **Operations**:
  - `createOrder`
  - `getOrderById`
  - `getOrderByCode`
  - `getAllOrders`
  - `getOrdersByCustomerId`
  - `getOrdersByStatus`
  - `getOrderHistories`
  - `updateOrderStatus`
  - `updateOrderDetails`
  - `cancelOrder`

