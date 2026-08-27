package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.DispatchManualInterventionEvent;
import fit.iuh.se.orderservice.dto.event.DriverAssignedEvent;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.OrderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;

@Slf4j
@Component
@RequiredArgsConstructor
public class DispatcherEventListener {

    private final OrderService orderService;
    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final SimpMessagingTemplate messagingTemplate;

    @RabbitListener(queues = RabbitMQConfig.DRIVER_ASSIGNED_QUEUE)
    public void handleDriverAssigned(DriverAssignedEvent event) {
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
                if (order == null || order.getStatus().isTerminal()) {
                    continue;
                }

                orderHistoryRepository.save(OrderHistory.builder()
                        .orderId(orderId)
                        .status(order.getStatus())
                        .description(reason)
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
