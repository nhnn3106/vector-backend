package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import lombok.*;

import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class ShipmentUnitResponse {
    private UUID id;
    private UUID orderItemId;
    private String unitCode;
    private Integer unitNumber;
    private ShipmentUnitStatus status;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
