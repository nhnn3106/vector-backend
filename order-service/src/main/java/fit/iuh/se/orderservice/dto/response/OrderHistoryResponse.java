package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.entities.OrderHistory;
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
    private String description;
    private UUID updatedByUserId;
    private LocalDateTime createdAt;

    public static OrderHistoryResponse fromEntity(OrderHistory entity) {
        if (entity == null) return null;
        return OrderHistoryResponse.builder()
                .id(entity.getId())
                .status(entity.getStatus())
                .locationHubId(entity.getLocationHubId())
                .driverId(entity.getDriverId())
                .description(entity.getDescription())
                .updatedByUserId(entity.getUpdatedByUserId())
                .createdAt(entity.getCreatedAt())
                .build();
    }
}
