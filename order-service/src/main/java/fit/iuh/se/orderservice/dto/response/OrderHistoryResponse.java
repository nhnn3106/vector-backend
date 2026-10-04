package fit.iuh.se.orderservice.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import fit.iuh.se.orderservice.config.UtcTimestamps;
import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.*;

import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class OrderHistoryResponse {
    private UUID id;
    private OrderStatus status;
    private Integer locationHubId;
    private UUID driverId;
    private UUID shipmentUnitId;
    private UUID sourceEventId;
    private String sourceEventType;
    private UUID taskId;
    private String taskType;
    private String taskStatus;
    private String previousTaskStatus;
    private String description;
    private UUID updatedByUserId;
    private String evidenceImageUrl;
    /** Xem {@code OrderHistory#getEventType()}; null = dòng đổi trạng thái bình thường. */
    private String eventType;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime createdAt;
}
