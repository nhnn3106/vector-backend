package iuh.fit.se.fleetservice.publisher;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.DriverStatusChangedEvent;
import iuh.fit.se.fleetservice.dto.event.IncidentReportedEvent;
import iuh.fit.se.fleetservice.dto.event.TaskStatusChangedEvent;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;

@Slf4j
@Component
@RequiredArgsConstructor
public class FleetEventPublisher {

    private final RabbitTemplate rabbitTemplate;

    public void publishTaskStatusChanged(TaskStatusChangedEvent event) {
        log.info("Publishing TaskStatusChangedEvent for taskId: {}, orderId: {}, newStatus: {}",
                event.getTaskId(), event.getOrderId(), event.getNewStatus());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.TASK_STATUS_CHANGED_ROUTING_KEY,
                event
        );
    }

    public void publishIncidentReported(IncidentReportedEvent event) {
        log.info("Publishing IncidentReportedEvent for incidentId: {}, orderId: {}, type: {}",
                event.getIncidentId(), event.getOrderId(), event.getIncidentType());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.INCIDENT_REPORTED_ROUTING_KEY,
                event
        );
    }

    public void publishDriverStatusChanged(DriverStatusChangedEvent event) {
        log.info("Publishing DriverStatusChangedEvent for driverId: {}, {} -> {}",
                event.getDriverId(), event.getPreviousStatus(), event.getNewStatus());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.DRIVER_STATUS_CHANGED_ROUTING_KEY,
                event
        );
    }
}
