package iuh.fit.se.fleetservice.dto.vehicles;

import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class VehicleUpdateRequest {
    private String plateNumber;
    private VehicleType vehicleType;
    private Double maxWeight;
    private Double boxLength;
    private Double boxWidth;
    private Double boxHeight;
}