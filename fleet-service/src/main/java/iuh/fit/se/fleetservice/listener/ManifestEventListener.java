package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.ManifestCreatedEvent;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;

@Slf4j
@Component
@RequiredArgsConstructor
public class ManifestEventListener {

    private final TasksRepository tasksRepository;

    @RabbitListener(queues = RabbitMQConfig.MANIFEST_CREATED_QUEUE)
    @Transactional
    public void handleManifestCreated(ManifestCreatedEvent event) {
        log.info("Received ManifestCreatedEvent for manifestId: {}, manifestCode: {}, stops count: {}",
                event.getManifestId(), event.getManifestCode(), event.getStops() != null ? event.getStops().size() : 0);

        if (event.getManifestId() == null || event.getStops() == null || event.getStops().isEmpty()) {
            return;
        }

        // Check if tasks already exist for this manifest
        List<Tasks> existingTasks = tasksRepository.findByManifestId(event.getManifestId());
        if (!existingTasks.isEmpty()) {
            log.info("Tasks already exist for manifestId: {}, skipping duplicate creation.", event.getManifestId());
            return;
        }

        try {
            List<Tasks> tasksToSave = new ArrayList<>();

            for (ManifestCreatedEvent.ManifestStopEventDto stop : event.getStops()) {
                TaskType type = "DELIVERY".equalsIgnoreCase(stop.getStopType())
                        ? TaskType.DELIVERY
                        : TaskType.PICKUP;

                Tasks task = Tasks.builder()
                        .manifestId(event.getManifestId())
                        .orderId(stop.getOrderId())
                        .driverId(event.getDriverId())
                        .vehicleId(event.getVehicleId())
                        .taskType(type)
                        .address(stop.getAddress())
                        .lat(stop.getLat())
                        .lng(stop.getLng())
                        .sequenceOrder(stop.getSequenceOrder() != null ? stop.getSequenceOrder() : 1)
                        .status(TaskStatus.ASSIGNED)
                        .build();

                tasksToSave.add(task);
            }

            tasksRepository.saveAll(tasksToSave);
            log.info("Successfully created {} tasks for manifest {} assigned to driver {}",
                    tasksToSave.size(), event.getManifestCode(), event.getDriverId());
        } catch (Exception e) {
            log.error("Failed to process ManifestCreatedEvent for manifest {}: {}", event.getManifestId(), e.getMessage(), e);
        }
    }
}
