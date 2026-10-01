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
 *
 * <p>Đúng hạn = giao trước ETA đã hứa + dung sai. Dung sai mặc định 15 phút;
 * nếu giao quá mức đó thì tra lượng mưa tại điểm giao trong khung trước lúc
 * giao và nới thêm theo mức mưa (xem {@link TierProperties.Driver#getRainTolerance()}).
 * Giao kịp hạn thường thì không tra thời tiết.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DeliveryOutcomeService {
    private static final Set<String> SUCCESS_STATUSES = Set.of("SUCCESS", "COMPLETED");

    private final DriverDeliveryOutcomeRepository outcomeRepository;
    private final TierProperties tierProperties;
    private final RainHistoryClient rainHistoryClient;

    /**
     * @param deliveryLat toạ độ điểm giao của đơn (để tra mưa); null thì không nới dung sai theo mưa.
     */
    public void record(TaskStatusChangedEvent event, Double deliveryLat, Double deliveryLng) {
        if (!"DELIVERY".equals(event.getTaskType())
                || event.getTaskId() == null
                || event.getDriverId() == null
                || event.getOrderId() == null) {
            return;
        }
        boolean success = SUCCESS_STATUSES.contains(event.getNewStatus());
        // Giao không thành công có lý do (không có người nhận, sai địa chỉ,
        // khách từ chối...) là lỗi phía người nhận/doanh nghiệp, không phải
        // tài xế — không tính vào kết quả xét hạng.
        boolean failed = "FAILED".equals(event.getNewStatus())
                && (event.getFailureReason() == null || event.getFailureReason().isBlank());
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
        Integer toleranceMinutes = null;
        Double rainMmPerHour = null;
        if (success && event.getPlannedEtaAt() != null) {
            TierProperties.Driver config = tierProperties.getDriver();
            toleranceMinutes = config.getOnTimeToleranceMinutes();
            onTime = !completedAt.isAfter(event.getPlannedEtaAt().plusMinutes(toleranceMinutes));
            if (!onTime && deliveryLat != null && deliveryLng != null) {
                rainMmPerHour = rainHistoryClient.maxRainMmPerHour(
                                deliveryLat, deliveryLng,
                                completedAt.minusMinutes(config.getRainWindowMinutes()), completedAt)
                        .orElse(null);
                toleranceMinutes += config.extraMinutesForRain(rainMmPerHour);
                onTime = !completedAt.isAfter(event.getPlannedEtaAt().plusMinutes(toleranceMinutes));
            }
        }

        outcomeRepository.save(DriverDeliveryOutcome.builder()
                .taskId(event.getTaskId())
                .driverId(event.getDriverId())
                .orderId(event.getOrderId())
                .outcome(success ? DriverDeliveryOutcome.SUCCESS : DriverDeliveryOutcome.FAILED)
                .completedAt(completedAt)
                .plannedEtaAt(event.getPlannedEtaAt())
                .onTime(onTime)
                .toleranceMinutes(toleranceMinutes)
                .rainMmPerHour(rainMmPerHour)
                .build());
    }
}
