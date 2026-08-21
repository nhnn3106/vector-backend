package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.DriverAssignedEvent;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.service.OrderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Slf4j
@Component
@RequiredArgsConstructor
public class DispatcherEventListener {

    private final OrderService orderService;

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
}
