package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.DispatchManualInterventionEvent;
import fit.iuh.se.orderservice.dto.event.DriverAssignedEvent;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.OrderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;
import java.util.Objects;
import java.util.Optional;

@Slf4j
@Component
@RequiredArgsConstructor
public class DispatcherEventListener {

    private final OrderService orderService;
    private final DriverEscrowService driverEscrowService;
    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final SimpMessagingTemplate messagingTemplate;

    @RabbitListener(queues = RabbitMQConfig.DRIVER_ASSIGNED_QUEUE)
    public void handleDriverAssigned(DriverAssignedEvent event) {
        if (orderRepository.findById(event.getOrderId())
                .map(order -> order.getStatus() == OrderStatus.PAYMENT_PENDING).orElse(false)) return;
        log.info("Received DriverAssignedEvent for order: {}", event.getOrderCode());

        try {
            UpdateOrderStatusRequest updateReq = UpdateOrderStatusRequest.builder()
                    .status(OrderStatus.ASSIGNED)
                    .driverId(event.getDriverId())
                    .description("Đã tìm thấy tài xế từ chuyến " + event.getManifestCode())
                    .build();

            orderService.updateOrderStatus(event.getOrderId(), updateReq);
            log.info("Successfully updated order {} to ASSIGNED with driver {}", event.getOrderId(), event.getDriverId());
        } catch (Exception e) {
            log.error("Failed to update order status for order {}: {}", event.getOrderId(), e.getMessage());
        }

        // Giữ ký quỹ cho CHÍNH tài xế này, kể cả khi đơn đã ASSIGNED từ tài xế
        // trước (đơn chia nhiều tài xế) — updateOrderStatus bỏ qua trường hợp đó.
        try {
            orderRepository.findById(event.getOrderId()).ifPresent(order ->
                    driverEscrowService.holdForAssignment(
                            order, event.getDriverId(), event.getManifestId(), event.getShipmentUnitIds()));
        } catch (Exception e) {
            log.error("Failed to hold driver escrow for order {} driver {}: {}",
                    event.getOrderId(), event.getDriverId(), e.getMessage(), e);
        }

        applyPickupHandoffIfProvided(event);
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
            log.error("Failed to sync pickup handoff for order {}: {}", event.getOrderId(), e.getMessage());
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

        for (var orderId : event.getOrderIds()) {
            try {
                var order = orderRepository.findById(orderId).orElse(null);
                if (order == null || order.getStatus() == OrderStatus.PAYMENT_PENDING || order.getStatus().isTerminal()) {
                    continue;
                }

                orderHistoryRepository.save(OrderHistory.builder()
                        .orderId(orderId)
                        .status(order.getStatus())
                        .description(reason)
                        .eventType(OrderHistory.DISPATCH_ATTENTION)
                        .build());

                messagingTemplate.convertAndSend("/topic/orders/" + orderId, (Object) Map.of(
                        "orderId", orderId.toString(),
                        "status", order.getStatus().name(),
                        "eventType", "DISPATCH_ATTENTION",
                        "message", reason));
            } catch (Exception exception) {
                log.error("Failed to record dispatch attention for order {}: {}", orderId, exception.getMessage());
            }
        }
    }
}
