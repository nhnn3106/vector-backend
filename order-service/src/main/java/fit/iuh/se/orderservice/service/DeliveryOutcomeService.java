package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.DriverDeliveryOutcome;
import fit.iuh.se.orderservice.repositories.DriverDeliveryOutcomeRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Set;

/**
 * Ghi kết quả từng điểm giao của tài xế từ event {@code task.status.changed}.
 * Mọi mốc thời gian ở đây là giờ UTC — dispatcher gửi ISO có "Z" và Jackson đổi
 * về UTC, nên ETA đã hứa và giờ giao so được trực tiếp với nhau.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DeliveryOutcomeService {
    private static final Set<String> SUCCESS_STATUSES = Set.of("SUCCESS", "COMPLETED");

    private final DriverDeliveryOutcomeRepository outcomeRepository;
    private final TierProperties tierProperties;

    public void record(TaskStatusChangedEvent event) {
        if (!"DELIVERY".equals(event.getTaskType())
                || event.getTaskId() == null
                || event.getDriverId() == null
                || event.getOrderId() == null) {
            return;
        }
        boolean success = SUCCESS_STATUSES.contains(event.getNewStatus());
        boolean failed = "FAILED".equals(event.getNewStatus());
        if (!success && !failed) {
            return;
        }
        // Event gửi lại (RabbitMQ at-least-once) không được đếm hai lần.
        if (outcomeRepository.existsByTaskId(event.getTaskId())) {
            return;
        }

        LocalDateTime completedAt = event.getTimestamp() != null
                ? event.getTimestamp()
                : LocalDateTime.now(ZoneOffset.UTC);
        Boolean onTime = null;
        if (success && event.getPlannedEtaAt() != null) {
            LocalDateTime deadline = event.getPlannedEtaAt()
                    .plusMinutes(tierProperties.getDriver().getOnTimeToleranceMinutes());
            onTime = !completedAt.isAfter(deadline);
        }

        outcomeRepository.save(DriverDeliveryOutcome.builder()
                .taskId(event.getTaskId())
                .driverId(event.getDriverId())
                .orderId(event.getOrderId())
                .outcome(success ? DriverDeliveryOutcome.SUCCESS : DriverDeliveryOutcome.FAILED)
                .completedAt(completedAt)
                .plannedEtaAt(event.getPlannedEtaAt())
                .onTime(onTime)
                .build());
    }
}
