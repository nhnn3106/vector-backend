package fit.iuh.se.orderservice.dto.event;

import lombok.*;

import java.io.Serializable;
import java.util.UUID;

/** Immutable routing snapshot for one physical shipment unit. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ShipmentUnitDispatchDto implements Serializable {
    private UUID shipmentUnitId;
    private UUID orderItemId;
    private String unitCode;
    private Double weightKg;
    private Double lengthCm;
    private Double widthCm;
    private Double heightCm;
    private Double volumeCbm;
    private Boolean fragile;
}
