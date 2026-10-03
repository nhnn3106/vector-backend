package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import lombok.*;

import java.math.BigDecimal;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class OrderItemResponse {
    private UUID id;
    private String itemName;
    private Double length;
    private Double height;
    private Double width;
    private Double weight;
    private Integer quantity;
    private Boolean isFragile;
    private Boolean keepUpright;
    private TemperatureRequirement temperatureRequirement;
    private BigDecimal declaredValue;
    private String notes;
}
