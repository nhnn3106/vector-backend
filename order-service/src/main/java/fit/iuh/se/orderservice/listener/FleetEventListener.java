package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.IncidentReportedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;

import java.util.Map;
import java.util.Optional;

@Slf4j
@Component
@RequiredArgsConstructor
public class FleetEventListener {

    private final OrderRepository orderRepository;
    private final fit.iuh.se.orderservice.repositories.OrderHistoryRepository orderHistoryRepository;
    private final RestTemplate restTemplate;
    private final String PAYMENT_SERVICE_URL = "http://localhost:8084/api/v1/payments";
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
        OrderStatus targetStatus = mapTaskStatusToOrderStatus(event.getTaskType(), event.getNewStatus());
        
        if (targetStatus != null && order.getStatus() != targetStatus) {
            log.info("Updating order {} status from {} to {}", order.getId(), order.getStatus(), targetStatus);
            order.setStatus(targetStatus);

            if ("PREPAID".equals(order.getPaymentMethod())) {
                Long userId = order.getCustomerId() != null ? Math.abs(order.getCustomerId().getMostSignificantBits()) : 1L;
                
                try {
                    if (targetStatus == OrderStatus.DELIVERED && "HELD".equals(order.getPaymentStatus())) {
                        String url = PAYMENT_SERVICE_URL + "/release?userId=" + userId + "&amount=" + order.getFinalAmount() + "&action=SETTLE";
                        restTemplate.postForEntity(url, null, String.class);
                        order.setPaymentStatus("PAID");
                    } else if (targetStatus == OrderStatus.CANCELED && "HELD".equals(order.getPaymentStatus())) {
                        String url = PAYMENT_SERVICE_URL + "/release?userId=" + userId + "&amount=" + order.getFinalAmount() + "&action=REFUND";
                        restTemplate.postForEntity(url, null, String.class);
                        order.setPaymentStatus("REFUNDED");
                    }
                } catch (Exception e) {
                    log.error("Failed to process payment release for order {}: {}", order.getId(), e.getMessage());
                }
            }

            OrderHistory history = OrderHistory.builder()
                    .orderId(order.getId())
                    .status(targetStatus)
                    .driverId(event.getDriverId())
                    .description("Task " + event.getTaskId() + " status changed to " + event.getNewStatus())
                    .updatedByUserId(event.getDriverId())
                    .build();

            orderHistoryRepository.save(history);
            orderRepository.save(order);

            // Push WS event
            try {
                Map<String, String> payload = Map.of(
                    "orderId", order.getId().toString(),
                    "status", targetStatus.name(),
                    "driverId", event.getDriverId() != null ? event.getDriverId().toString() : ""
                );
                
                messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), (Object) payload);
                if (order.getCustomerId() != null) {
                    messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", (Object) payload);
                }
            } catch (Exception e) {
                log.error("Failed to push WS event for order {}: {}", order.getId(), e.getMessage());
            }
        }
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
    }

    private OrderStatus mapTaskStatusToOrderStatus(String taskType, String taskStatus) {
        if (taskStatus == null) return null;
        
        return switch (taskStatus.toUpperCase()) {
            case "EN_ROUTE", "IN_PROGRESS" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "ARRIVED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKED_UP : OrderStatus.IN_TRANSIT;
            case "SUCCESS", "COMPLETED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.IN_TRANSIT : OrderStatus.DELIVERED;
            case "FAILED" -> OrderStatus.DELAYED;
            case "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
            default -> null;
        };
    }
}
