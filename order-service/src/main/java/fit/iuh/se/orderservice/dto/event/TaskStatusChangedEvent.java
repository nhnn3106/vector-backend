package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;
import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class TaskStatusChangedEvent implements Serializable {
    private UUID eventId;
    private String eventType;
    private UUID taskId;
    private UUID orderId;
    private List<UUID> shipmentUnitIds;
    private UUID manifestId;
    private UUID driverId;
    private String taskType;
    private String previousStatus;
    private String newStatus;
    private String evidenceImageUrl;
    private String notes;
    /** Lý do giao không thành công (RECIPIENT_UNREACHABLE...) khi newStatus = FAILED; null với event cũ. */
    private String failureReason;
    /** Kiện tài xế không tick khi hoàn tất điểm dừng: PICKUP = shop không giao, DELIVERY = thiếu khi giao. */
    private List<UUID> missingUnitIds;
    private String missingReason;
    private LocalDateTime timestamp;
    /** ETA đã hứa cho stop này lúc tài xế nhận chuyến (UTC); null nếu dispatcher không tính được. */
    private LocalDateTime plannedEtaAt;
}
