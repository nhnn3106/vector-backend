package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.DispatchManualInterventionEvent;
import fit.iuh.se.orderservice.dto.event.DriverAssignedEvent;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.realtime.OrderRealtimeEvent;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.OrderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.nio.charset.StandardCharsets;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Slf4j
@Component
@RequiredArgsConstructor
public class DispatcherEventListener {

    private final OrderService orderService;
    private final DriverEscrowService driverEscrowService;
    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderRealtimeNotifier orderRealtimeNotifier;

    private final JdbcTemplate jdbcTemplate;
    private final PlatformTransactionManager transactionManager;

    @RabbitListener(queues = RabbitMQConfig.DRIVER_ASSIGNED_QUEUE, containerFactory = "assignmentListenerFactory")
    public void handleDriverAssigned(DriverAssignedEvent event, Message message) {
        if (event == null || event.getOrderId() == null || event.getDriverId() == null || event.getManifestId() == null) {
            throw new AmqpRejectAndDontRequeueException("Invalid assignment identity");
        }
        if (event.getShipmentUnitIds() != null && event.getShipmentUnitIds().stream().anyMatch(Objects::isNull)) {
            throw new AmqpRejectAndDontRequeueException("Invalid assignment unit identity");
        }
        UUID eventId = assignmentEventId(event, message);
        if (Boolean.TRUE.equals(jdbcTemplate.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM processed_assignment_events WHERE event_id = ?)", Boolean.class, eventId))) return;
        Order before = orderRepository.findById(event.getOrderId())
                .orElseThrow(() -> new IllegalStateException("Assignment order not available: " + event.getOrderId()));
        // Payment uses the existing stable hold key. Never retain a local DB transaction over HTTP.
        if (before.getStatus() != OrderStatus.PAYMENT_PENDING && !before.getStatus().isTerminal()) {
            driverEscrowService.ensureAssignmentEscrow(before, event.getDriverId(), event.getManifestId(), event.getShipmentUnitIds());
        }
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            // Concurrent duplicate inserts wait for the winner; its rollback permits a retry to claim the ID.
            int inserted = jdbcTemplate.update("INSERT INTO processed_assignment_events (event_id) VALUES (?) ON CONFLICT (event_id) DO NOTHING", eventId);
            if (inserted == 0) return;
            orderRepository.lockForStatusChange(event.getOrderId());
            Order order = orderRepository.findById(event.getOrderId()).orElseThrow();
            if (order.getStatus() == OrderStatus.PAYMENT_PENDING || order.getStatus().isTerminal()) return;
            orderService.updateOrderStatus(event.getOrderId(), UpdateOrderStatusRequest.builder()
                    .status(OrderStatus.ASSIGNED).driverId(event.getDriverId())
                    .description("Driver assigned from manifest " + event.getManifestCode()).build());
            driverEscrowService.applyAssignmentUnits(order, event.getDriverId(), event.getShipmentUnitIds());
            applyPickupHandoffIfProvided(event);
        });
        // AUTO acknowledgment is possible only after transaction commit returns successfully.
    }

    static UUID assignmentEventId(DriverAssignedEvent event, Message message) {
        String id = message.getMessageProperties().getMessageId();
        if (id != null && !id.isBlank()) {
            try { return UUID.fromString(id); }
            catch (IllegalArgumentException invalid) { throw new AmqpRejectAndDontRequeueException("Invalid assignment messageId", invalid); }
        }
        // Rolling upgrade compatibility for legacy messages lacking AMQP metadata.
        String units = event.getShipmentUnitIds() == null ? "" : event.getShipmentUnitIds().stream()
                .map(UUID::toString).sorted().distinct().collect(java.util.stream.Collectors.joining(","));
        return UUID.nameUUIDFromBytes(("legacy-assignment:" + event.getManifestId() + ":" + event.getOrderId()
                + ":" + event.getDriverId() + ":" + units).getBytes(StandardCharsets.UTF_8));
    }

    /**
     * Đồng bộ lại "điểm lấy hàng" hiển thị cho doanh nghiệp theo đúng stop
     * PICKUP thật của manifest vừa được gán.
     *
     * Trước đây order_contacts.sender_* chỉ được ghi lúc tạo đơn rồi không
     * bao giờ đổi nữa — bình thường vô hại vì tài xế luôn lấy đúng chỗ
     * merchant khai báo, nhưng sau khi điều phối lại vì tai nạn
     * (splitAccidentStopsByPickupState bên dispatcher-service), điểm lấy
     * THẬT là toạ độ bàn giao tại hiện trường + tên/SĐT tài xế cũ, không
     * phải merchant gốc nữa. Panel theo dõi đơn cứ hiện mãi địa chỉ merchant
     * dù tài xế mới không hề tới đó.
     *
     * Chạy độc lập với updateOrderStatus ở trên (không phụ thuộc guard
     * "status không đổi thì bỏ qua" của hàm đó) — cập nhật contact không
     * phải là một bước chuyển trạng thái đơn.
     */
    @Transactional
    public void applyPickupHandoffIfProvided(DriverAssignedEvent event) {
        if (event.getOrderId() == null || event.getPickupAddress() == null) {
            return;
        }

        try {
            Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
            if (orderOpt.isEmpty()) {
                return;
            }
            OrderContact contact = orderOpt.get().getContact();
            if (orderOpt.get().getStatus() == OrderStatus.PAYMENT_PENDING) return;
            if (contact == null) {
                log.warn("Order {} has no OrderContact to sync pickup handoff onto", event.getOrderId());
                return;
            }

            // Giữ điểm lấy gốc trước khi ghi đè — chia cước theo km cần nó (BUG-03).
            contact.rememberOriginPickupIfMissing();
            boolean changed = false;
            if (!Objects.equals(contact.getSenderAddress(), event.getPickupAddress())) {
                contact.setSenderAddress(event.getPickupAddress());
                changed = true;
            }
            if (event.getPickupLat() != null && !Objects.equals(contact.getSenderLat(), event.getPickupLat())) {
                contact.setSenderLat(event.getPickupLat());
                changed = true;
            }
            if (event.getPickupLng() != null && !Objects.equals(contact.getSenderLng(), event.getPickupLng())) {
                contact.setSenderLng(event.getPickupLng());
                changed = true;
            }
            // Chỉ ghi đè tên/SĐT người lấy hàng khi dispatcher-service có gửi
            // (bàn giao tại hiện trường) — merchant gốc mới tạo đơn thì
            // dispatcher không gửi 2 field này (xem publishDispatchEvents),
            // giữ nguyên senderName/senderPhone doanh nghiệp đã khai báo.
            if (event.getPickupContactName() != null
                    && !Objects.equals(contact.getSenderName(), event.getPickupContactName())) {
                contact.setSenderName(event.getPickupContactName());
                changed = true;
            }
            if (event.getPickupContactPhone() != null
                    && !Objects.equals(contact.getSenderPhone(), event.getPickupContactPhone())) {
                contact.setSenderPhone(event.getPickupContactPhone());
                changed = true;
            }

            if (!changed) {
                return;
            }

            orderRepository.save(orderOpt.get());
            log.info("Synced pickup handoff address for order {} from manifest {}", event.getOrderId(), event.getManifestCode());
        } catch (Exception e) {
            throw new IllegalStateException("Failed to sync pickup handoff for order " + event.getOrderId(), e);
        }
    }

    @RabbitListener(queues = RabbitMQConfig.DISPATCH_ATTENTION_QUEUE)
    @Transactional
    public void handleDispatchAttention(DispatchManualInterventionEvent event) {
        if (event.getOrderIds() == null || event.getOrderIds().isEmpty()) {
            return;
        }

        String reason = event.getReason() == null || event.getReason().isBlank()
                ? "Chưa tìm thấy tài xế phù hợp. Hệ thống sẽ tiếp tục thử điều phối."
                : event.getReason();

        // Nạp cả lô một lần (trước đây findById từng đơn); id trùng vẫn xử lý lặp như cũ qua map.
        var ordersById = new java.util.HashMap<java.util.UUID, fit.iuh.se.orderservice.entities.Order>();
        orderRepository.findAllById(event.getOrderIds()).forEach(found -> ordersById.put(found.getId(), found));
        for (var orderId : event.getOrderIds()) {
            try {
                var order = ordersById.get(orderId);
                if (order == null || order.getStatus() == OrderStatus.PAYMENT_PENDING || order.getStatus().isTerminal()) {
                    continue;
                }

                orderHistoryRepository.save(OrderHistory.builder()
                        .orderId(orderId)
                        .status(order.getStatus())
                        .description(reason)
                        .eventType(OrderHistory.DISPATCH_ATTENTION)
                        .build());

                orderRealtimeNotifier.publish(OrderRealtimeEvent.dispatchAttention(orderId, order.getStatus(), reason));
            } catch (Exception exception) {
                log.error("Failed to record dispatch attention for order {}: {}", orderId, exception.getMessage());
            }
        }
    }
}
