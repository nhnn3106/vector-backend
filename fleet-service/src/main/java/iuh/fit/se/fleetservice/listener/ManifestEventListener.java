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
import java.util.HashSet;
import java.util.List;
import java.util.Set;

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

        // `manifest.created` is the canonical task snapshot. A re-delivery or
        // add-on snapshot must add only absent physical stops, never create a
        // second pickup/delivery task for the same manifest and order.
        List<Tasks> existingTasks = tasksRepository.findByManifestId(event.getManifestId());
        List<Tasks> tasksToSave = new ArrayList<>();
        Set<String> taskKeys = new HashSet<>();
        existingTasks.forEach(task -> taskKeys.add(task.getOrderId() + ":" + task.getTaskType()));

        for (ManifestCreatedEvent.ManifestStopEventDto stop : event.getStops()) {
            TaskType type = "DELIVERY".equalsIgnoreCase(stop.getStopType())
                    ? TaskType.DELIVERY
                    : TaskType.PICKUP;
            String taskKey = stop.getOrderId() + ":" + type;
            if (!taskKeys.add(taskKey)) {
                log.debug("Task already exists or is duplicated in snapshot: {}", taskKey);
                continue;
            }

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

        if (!tasksToSave.isEmpty()) {
            // Flush in this transaction: a competing delivery of the same
            // event must fail and be retried, never be silently acknowledged.
            tasksRepository.saveAllAndFlush(tasksToSave);
            log.info("Successfully created {} tasks for manifest {} assigned to driver {}",
                    tasksToSave.size(), event.getManifestCode(), event.getDriverId());
        } else {
            log.info("Manifest {} task snapshot is already synchronized.", event.getManifestId());
        }
    }
}
