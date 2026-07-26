package iuh.fit.se.fleetservice.dto.vehicles;

import iuh.fit.se.fleetservice.enums.VehicleType;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class VehicleCreateRequest {
    @NotBlank(message = "plateNumber is required")
    private String plateNumber;

    @NotNull(message = "vehicleType is required")
    private VehicleType vehicleType;

    private Double maxWeight;
    private Double boxLength;
    private Double boxWidth;
    private Double boxHeight;
}