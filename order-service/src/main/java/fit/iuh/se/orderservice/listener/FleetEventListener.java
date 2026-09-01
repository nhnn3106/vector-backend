package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.IncidentReportedEvent;
import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderStatusChangedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import static fit.iuh.se.orderservice.service.impl.OrderServiceImpl.computeTotalDeclaredValue;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.Map;
import java.util.Optional;
import java.util.List;
import java.util.UUID;

@Slf4j
@Component
@RequiredArgsConstructor
public class FleetEventListener {

    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final RestTemplate restTemplate;
    private final OrderEventPublisher orderEventPublisher;
    // Chỉ những mốc này mới đáng để báo khách hàng; các trạng thái nội bộ
    // (ASSIGNED, PICKING_UP, PARTIALLY_*...) sẽ làm spam thông báo vô ích.
    private static final java.util.Set<OrderStatus> CUSTOMER_NOTIFIABLE_STATUSES = java.util.Set.of(
            OrderStatus.PICKED_UP, OrderStatus.IN_TRANSIT, OrderStatus.DELIVERED,
            OrderStatus.PARTIALLY_DELIVERED, OrderStatus.DELAYED, OrderStatus.RETURNING,
            OrderStatus.CANCELED);
    // Cứng "localhost" thì trong docker order-service tự gọi chính mình, không tới payment.
    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;
    private final SimpMessagingTemplate messagingTemplate;

    @RabbitListener(queues = RabbitMQConfig.TASK_STATUS_QUEUE)
    @Transactional
    public void handleTaskStatusChanged(TaskStatusChangedEvent event) {
        log.info("Received TaskStatusChangedEvent for orderId: {}, newStatus: {}", event.getOrderId(), event.getNewStatus());
        if (event.getOrderId() == null) {
            return;
        }

        Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for task status update: {}", event.getOrderId());
            return;
        }

        Order order = orderOpt.get();
        OrderStatus taskStatus = mapTaskStatusToOrderStatus(event.getTaskType(), event.getNewStatus());
        if (taskStatus == null) {
            return;
        }

        // New manifests identify every physical unit.  Aggregate their states
        // into the parent order, so a unit on another vehicle cannot make the
        // entire order look delivered early.  Empty ids keep old manifests
        // readable during the migration.
        if (event.getShipmentUnitIds() != null && !event.getShipmentUnitIds().isEmpty()) {
            handleShipmentUnitTransition(order, event, taskStatus);
            return;
        }

        handleLegacyOrderTransition(order, event, taskStatus);
    }

    private void handleShipmentUnitTransition(Order order, TaskStatusChangedEvent event, OrderStatus taskStatus) {
        ShipmentUnitStatus targetUnitStatus = ShipmentUnitStatus.valueOf(taskStatus.name());
        List<ShipmentUnit> units = shipmentUnitRepository.findByIdIn(event.getShipmentUnitIds()).stream()
                .filter(unit -> unit.getOrder().getId().equals(order.getId()))
                .toList();
        if (units.isEmpty()) {
            log.warn("No shipment units from task {} belong to order {}", event.getTaskId(), order.getId());
            return;
        }

        boolean changed = false;
        for (ShipmentUnit unit : units) {
            // A return command has already taken ownership of this physical
            // unit. Delayed pickup/delivery events must not put it back on the
            // normal delivery lifecycle; only completion of RETURN can close
            // it as CANCELED.
            if (unit.getStatus() == ShipmentUnitStatus.RETURNING
                    && targetUnitStatus != ShipmentUnitStatus.RETURNING
                    && targetUnitStatus != ShipmentUnitStatus.CANCELED) {
                continue;
            }
            if (unit.getStatus() == targetUnitStatus
                    || unit.getStatus().isTerminal()
                    || targetUnitStatus.isLifecycleRegressionFrom(unit.getStatus())) {
                continue;
            }
            unit.setStatus(targetUnitStatus);
            changed = true;
            orderHistoryRepository.save(OrderHistory.builder()
                    .orderId(order.getId())
                    .status(taskStatus)
                    .shipmentUnitId(unit.getId())
                    .driverId(event.getDriverId())
                    .description(event.getNotes() != null && !event.getNotes().isBlank()
                            ? event.getNotes()
                            : "Shipment unit " + unit.getUnitCode() + " status changed to " + event.getNewStatus())
                    .evidenceImageUrl(event.getEvidenceImageUrl())
                    .updatedByUserId(event.getDriverId())
                    .build());
        }

        if (!changed) {
            log.info("Ignoring duplicate or stale shipment-unit transition for order {}", order.getId());
            return;
        }

        shipmentUnitRepository.saveAll(units);
        OrderStatus derivedStatus = deriveOrderStatus(shipmentUnitRepository.findByOrderId(order.getId()));
        if (!order.getStatus().isTerminal()) {
            order.setStatus(derivedStatus);
        }
        settlePrepaidIfApplicable(order, derivedStatus);
        driverEscrowLifecycle(order, derivedStatus);
        orderRepository.save(order);
        pushOrderStatus(order, derivedStatus, event.getDriverId());
    }

    private void handleLegacyOrderTransition(Order order, TaskStatusChangedEvent event, OrderStatus targetStatus) {
        if (order.getStatus() == OrderStatus.RETURNING
                && targetStatus != OrderStatus.RETURNING
                && targetStatus != OrderStatus.CANCELED) {
            log.info("Ignoring stale task transition for returning order {}", order.getId());
            return;
        }
        if (order.getStatus() == targetStatus
                || order.getStatus().isTerminal()
                || targetStatus.isLifecycleRegressionFrom(order.getStatus())) {
            log.info("Ignoring duplicate or stale task transition for order {}: {} -> {}",
                    order.getId(), order.getStatus(), targetStatus);
            return;
        }

        order.setStatus(targetStatus);
        settlePrepaidIfApplicable(order, targetStatus);
        driverEscrowLifecycle(order, targetStatus);
        orderHistoryRepository.save(OrderHistory.builder()
                .orderId(order.getId())
                .status(targetStatus)
                .driverId(event.getDriverId())
                .description(event.getNotes() != null && !event.getNotes().isBlank()
                        ? event.getNotes()
                        : "Task " + event.getTaskId() + " status changed to " + event.getNewStatus())
                .evidenceImageUrl(event.getEvidenceImageUrl())
                .updatedByUserId(event.getDriverId())
                .build());
        orderRepository.save(order);
        pushOrderStatus(order, targetStatus, event.getDriverId());
    }

    private OrderStatus deriveOrderStatus(List<ShipmentUnit> units) {
        if (units.isEmpty()) return OrderStatus.CREATED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNING)) return OrderStatus.RETURNING;
        if (units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED)) return OrderStatus.CANCELED;
        if (units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) return OrderStatus.DELIVERED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) return OrderStatus.PARTIALLY_DELIVERED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELAYED)) return OrderStatus.DELAYED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.IN_TRANSIT)) {
            return allAtLeast(units, ShipmentUnitStatus.IN_TRANSIT) ? OrderStatus.IN_TRANSIT : OrderStatus.PARTIALLY_IN_TRANSIT;
        }
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.PICKED_UP)) {
            return allAtLeast(units, ShipmentUnitStatus.PICKED_UP) ? OrderStatus.PICKED_UP : OrderStatus.PARTIALLY_PICKED_UP;
        }
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.PICKING_UP)) return OrderStatus.PICKING_UP;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.ASSIGNED)) {
            return allAtLeast(units, ShipmentUnitStatus.ASSIGNED) ? OrderStatus.ASSIGNED : OrderStatus.PARTIALLY_ASSIGNED;
        }
        return OrderStatus.CREATED;
    }

    private boolean allAtLeast(List<ShipmentUnit> units, ShipmentUnitStatus minimum) {
        return units.stream().allMatch(unit -> unitRank(unit.getStatus()) >= unitRank(minimum));
    }

    private int unitRank(ShipmentUnitStatus status) {
        return switch (status) {
            case CREATED -> 0;
            case ASSIGNED -> 1;
            case PICKING_UP -> 2;
            case PICKED_UP -> 3;
            case IN_TRANSIT -> 4;
            case DELIVERED -> 5;
            default -> -1;
        };
    }

    private void settlePrepaidIfApplicable(Order order, OrderStatus targetStatus) {
        if (!"PREPAID".equals(order.getPaymentMethod())) {
            return;
        }
        // Trước đây dùng Math.abs(customerId.getMostSignificantBits()) — một hàm băm
        // mất mát, không tra ngược được và có thể đụng độ. Ví phải khoá theo đúng
        // id người dùng IAM thì cổng doanh nghiệp mới tra ra được ví của họ.
        if (order.getCustomerId() == null) {
            log.warn("Đơn {} không có customerId, bỏ qua bước đối soát tiền giữ.", order.getId());
            return;
        }
        String walletUserId = order.getCustomerId().toString();
        try {
            if (targetStatus == OrderStatus.DELIVERED && "HELD".equals(order.getPaymentStatus())) {
                String url = paymentServiceBaseUrl + "/api/v1/payments/release?userId=" + walletUserId + "&amount=" + order.getFinalAmount() + "&action=SETTLE";
                restTemplate.postForEntity(url, null, String.class);
                order.setPaymentStatus("PAID");
            } else if (targetStatus == OrderStatus.CANCELED && "HELD".equals(order.getPaymentStatus())) {
                String url = paymentServiceBaseUrl + "/api/v1/payments/release?userId=" + walletUserId + "&amount=" + order.getFinalAmount() + "&action=REFUND";
                restTemplate.postForEntity(url, null, String.class);
                order.setPaymentStatus("REFUNDED");
            }
        } catch (Exception e) {
            log.error("Failed to process payment release for order {}: {}", order.getId(), e.getMessage());
        }
    }

    /**
     * Escrow tài xế độc lập với việc giữ tiền PREPAID của doanh nghiệp
     * ({@link #settlePrepaidIfApplicable}): trừ ví tài xế đúng giá trị khai báo
     * (declaredValue) của kiện hàng lúc ĐÃ LẤY HÀNG, hoàn/tất toán lúc giao xong
     * hoặc huỷ. Không throw — payment-service lỗi không được chặn state machine
     * đơn hàng, vì hàng đã qua tay tài xế rồi (đặc biệt ở PICKED_UP). Nhưng vẫn
     * thử lại vài lần cho lỗi tạm thời (mạng chập chờn), và nếu vẫn thất bại thì
     * ghi một bút toán lịch sử đơn để vận hành thấy được thay vì chỉ nằm im
     * trong log — nếu không thì "đảm bảo escrow" chỉ là ảo, tài xế cầm hàng giá
     * trị cao mà không có gì ràng buộc, không ai biết cho tới khi mất hàng.
     */
    private void driverEscrowLifecycle(Order order, OrderStatus targetStatus) {
        if (order.getDriverId() == null) {
            return;
        }

        if (targetStatus == OrderStatus.PICKED_UP) {
            BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);
            if (totalDeclaredValue.compareTo(BigDecimal.ZERO) <= 0) {
                return;
            }
            String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/hold"
                    + "?driverId=" + order.getDriverId()
                    + "&orderId=" + order.getId()
                    + "&orderCode=" + order.getOrderCode()
                    + "&amount=" + totalDeclaredValue;
            if (!postWithRetry(url, "giữ escrow lấy hàng", order.getId())) {
                recordEscrowFailure(order, targetStatus,
                        "CẢNH BÁO: Không giữ được escrow " + totalDeclaredValue
                                + " của tài xế khi lấy hàng — cần kiểm tra thủ công.");
            }
        } else if (targetStatus == OrderStatus.DELIVERED) {
            try {
                OrderDeliveredEvent event = OrderDeliveredEvent.builder()
                        .orderId(order.getId())
                        .orderCode(order.getOrderCode())
                        .driverId(order.getDriverId())
                        .businessUserId(order.getCustomerId())
                        .paymentMethod(order.getPaymentMethod())
                        .codAmount(order.getCodAmount())
                        .declaredValue(computeTotalDeclaredValue(order))
                        .shippingFee(order.getShippingFee())
                        .deliveredAt(java.time.LocalDateTime.now())
                        .build();
                orderEventPublisher.publishOrderDelivered(event);
            } catch (Exception e) {
                log.error("Failed to publish OrderDeliveredEvent for order {}: {}", order.getId(), e.getMessage());
            }
        } else if (targetStatus == OrderStatus.CANCELED) {
            BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);
            if (totalDeclaredValue.compareTo(BigDecimal.ZERO) <= 0) {
                return;
            }
            String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/refund"
                    + "?driverId=" + order.getDriverId()
                    + "&orderId=" + order.getId()
                    + "&amount=" + totalDeclaredValue;
            if (!postWithRetry(url, "hoàn escrow huỷ đơn", order.getId())) {
                recordEscrowFailure(order, targetStatus,
                        "CẢNH BÁO: Không hoàn được escrow " + totalDeclaredValue
                                + " cho tài xế khi huỷ đơn — cần kiểm tra thủ công.");
            }
        }
    }

    /**
     * Thử gọi POST tối đa 3 lần, nghỉ ngắn giữa các lần — chịu được mạng chập
     * chờn nhất thời giữa order-service và payment-service mà không cần hàng
     * đợi/retry queue riêng cho một cuộc gọi vốn đã đồng bộ trong listener này.
     */
    private boolean postWithRetry(String url, String action, UUID orderId) {
        final int maxAttempts = 3;
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                restTemplate.postForEntity(url, null, String.class);
                return true;
            } catch (Exception e) {
                log.error("Attempt {}/{} failed to {} for order {}: {}", attempt, maxAttempts, action, orderId, e.getMessage());
                if (attempt < maxAttempts) {
                    try {
                        Thread.sleep(500L * attempt);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                }
            }
        }
        return false;
    }

    /** Ghi lại thất bại escrow vào lịch sử đơn để vận hành nhìn thấy trên timeline, không chỉ nằm trong log. */
    private void recordEscrowFailure(Order order, OrderStatus status, String description) {
        try {
            orderHistoryRepository.save(OrderHistory.builder()
                    .orderId(order.getId())
                    .status(status)
                    .driverId(order.getDriverId())
                    .description(description)
                    .build());
        } catch (Exception e) {
            log.error("Could not record escrow failure history for order {}: {}", order.getId(), e.getMessage());
        }
    }

    private void pushOrderStatus(Order order, OrderStatus status, UUID driverId) {
        try {
            Map<String, String> payload = Map.of(
                    "orderId", order.getId().toString(),
                    "status", status.name(),
                    "driverId", driverId != null ? driverId.toString() : "");
            messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), payload);
            if (order.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WebSocket event for order {}: {}", order.getId(), e.getMessage());
        }
        notifyCustomerOfStatus(order, status);
    }

    /**
     * Đẩy notification cho khách hàng qua notification-service, chỉ ở những
     * mốc có ý nghĩa (xem CUSTOMER_NOTIFIABLE_STATUSES) để tránh spam mỗi
     * bước chuyển trạng thái nội bộ.
     */
    private void notifyCustomerOfStatus(Order order, OrderStatus status) {
        if (order.getCustomerId() == null || !CUSTOMER_NOTIFIABLE_STATUSES.contains(status)) {
            return;
        }
        try {
            orderEventPublisher.publishOrderStatusChanged(OrderStatusChangedEvent.builder()
                    .orderId(order.getId())
                    .orderCode(order.getOrderCode())
                    .customerId(order.getCustomerId())
                    .status(status)
                    .description(describeStatusForCustomer(status))
                    .timestamp(java.time.LocalDateTime.now())
                    .build());
        } catch (Exception e) {
            log.error("Failed to publish OrderStatusChangedEvent for order {}: {}", order.getId(), e.getMessage());
        }
    }

    private String describeStatusForCustomer(OrderStatus status) {
        return switch (status) {
            case PICKED_UP -> "Đơn hàng đã được lấy thành công.";
            case IN_TRANSIT -> "Đơn hàng đang trên đường giao.";
            case DELIVERED -> "Đơn hàng đã giao thành công.";
            case PARTIALLY_DELIVERED -> "Một phần đơn hàng đã được giao thành công.";
            case DELAYED -> "Đơn hàng đang bị trễ.";
            case RETURNING -> "Đơn hàng đang được hoàn trả.";
            case CANCELED -> "Đơn hàng đã bị huỷ.";
            default -> "Đơn hàng có cập nhật mới.";
        };
    }

    @RabbitListener(queues = RabbitMQConfig.INCIDENT_QUEUE)
    @Transactional
    public void handleIncidentReported(IncidentReportedEvent event) {
        log.info("Received IncidentReportedEvent for orderId: {}, type: {}, severity: {}",
                event.getOrderId(), event.getIncidentType(), event.getSeverity());
        if (event.getOrderId() == null) {
            return;
        }

        Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for incident report: {}", event.getOrderId());
            return;
        }

        Order order = orderOpt.get();
        order.setStatus(OrderStatus.DELAYED);

        String historyDesc = String.format("[INCIDENT] Severity: %s, Type: %s - %s",
                event.getSeverity(), event.getIncidentType(), event.getDescription());

        OrderHistory history = OrderHistory.builder()
                .orderId(order.getId())
                .status(OrderStatus.DELAYED)
                .driverId(event.getDriverId())
                .description(historyDesc)
                .updatedByUserId(event.getDriverId())
                .build();

        orderHistoryRepository.save(history);
        orderRepository.save(order);

        // Push WS event
        try {
            Map<String, String> payload = Map.of(
                "orderId", order.getId().toString(),
                "status", OrderStatus.DELAYED.name(),
                "driverId", event.getDriverId() != null ? event.getDriverId().toString() : ""
            );
            
            messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), (Object) payload);
            if (order.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", (Object) payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WS event for order {}: {}", order.getId(), e.getMessage());
        }
        notifyCustomerOfStatus(order, OrderStatus.DELAYED);
    }

    private OrderStatus mapTaskStatusToOrderStatus(String taskType, String taskStatus) {
        if (taskStatus == null) return null;

        if ("RETURN".equalsIgnoreCase(taskType)) {
            return switch (taskStatus.toUpperCase()) {
                case "EN_ROUTE", "IN_PROGRESS", "ARRIVED" -> OrderStatus.RETURNING;
                case "SUCCESS", "COMPLETED", "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
                case "FAILED" -> OrderStatus.DELAYED;
                default -> null;
            };
        }
        
        return switch (taskStatus.toUpperCase()) {
            case "EN_ROUTE", "IN_PROGRESS" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "ARRIVED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "SUCCESS", "COMPLETED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKED_UP : OrderStatus.DELIVERED;
            case "FAILED" -> OrderStatus.DELAYED;
            case "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
            default -> null;
        };
    }
}
