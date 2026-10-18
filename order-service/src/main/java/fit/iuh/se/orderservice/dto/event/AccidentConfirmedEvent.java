package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Mirrors fleet-service's AccidentConfirmedEvent. Published once a driver's
 * accident is confirmed (self-reported, or auto-confirmed after the 30s "are
 * you OK?" window goes unanswered) — carries every order still in progress
 * for that driver so this service doesn't need a follow-up lookup.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AccidentConfirmedEvent implements Serializable {
    private UUID incidentId;
    private UUID driverId;
    private UUID vehicleId;
    private List<UUID> orderIds;
    private String description;
    private LocalDateTime timestamp;
    /** Toạ độ tai nạn từ báo cáo của tài xế; null khi tự phát hiện tài xế im lặng. */
    private Double lat;
    private Double lng;
    /** ACCIDENT hoặc BREAKDOWN (hỏng xe) — cùng luồng, khác nhãn lịch sử / thông báo. */
    private String incidentType;
    /** REPORTED / LIVE / SILENCE / HISTORY, null khi không có vị trí (xem fleet-service). */
    private String locationSource;
}
