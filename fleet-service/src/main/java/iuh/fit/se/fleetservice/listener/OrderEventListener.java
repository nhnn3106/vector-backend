package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.OrderAssignedEvent;
import iuh.fit.se.fleetservice.dto.tasks.TaskCreateRequest;
import iuh.fit.se.fleetservice.enums.TaskType;
import iuh.fit.se.fleetservice.service.TasksService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Slf4j
@Component
@RequiredArgsConstructor
public class OrderEventListener {

    private final TasksService tasksService;

    @RabbitListener(queues = RabbitMQConfig.ORDER_ASSIGNED_QUEUE)
    @Transactional
    public void handleOrderAssigned(OrderAssignedEvent event) {
        log.info("Received OrderAssignedEvent for orderId: {}, orderCode: {}", event.getOrderId(), event.getOrderCode());
        if (event.getOrderId() == null) {
            return;
        }

        // Check if task already exists for this orderId
        if (!tasksService.findByOrderId(event.getOrderId()).isEmpty()) {
            log.info("Tasks already exist for orderId: {}, skipping auto-creation.", event.getOrderId());
            return;
        }

        try {
            // Create Pickup Task
            TaskCreateRequest pickupTask = new TaskCreateRequest();
            pickupTask.setOrderId(event.getOrderId());
            pickupTask.setTaskType(TaskType.PICKUP);
            pickupTask.setAddress(event.getPickupAddress());
            pickupTask.setLat(event.getPickupLat());
            pickupTask.setLng(event.getPickupLng());
            pickupTask.setSequenceOrder(1);

            tasksService.create(pickupTask);
            log.info("Successfully created auto PICKUP task for orderId: {}", event.getOrderId());
        } catch (Exception e) {
            log.error("Failed to auto-create task for orderId {}: {}", event.getOrderId(), e.getMessage(), e);
        }
    }
}
