package fit.iuh.se.orderservice.dto.response;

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
    private LocalDateTime createdAt;
}
