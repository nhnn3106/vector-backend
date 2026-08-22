package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.OrderStatus;
import jakarta.validation.constraints.NotNull;
import lombok.*;

import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UpdateOrderStatusRequest {
    @NotNull(message = "Order status is required")
    private OrderStatus status;

    private Integer locationHubId;

    private UUID driverId;

    private String description;

    private UUID updatedByUserId;

    private String evidenceImageUrl;
}
