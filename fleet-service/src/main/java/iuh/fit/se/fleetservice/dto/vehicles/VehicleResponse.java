package iuh.fit.se.fleetservice.dto.vehicles;

import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.Builder;
import lombok.Value;

import java.util.UUID;

@Value
@Builder
public class VehicleResponse {
    UUID id;
    String plateNumber;
    VehicleType vehicleType;
    Double maxWeight;
    Double boxLength;
    Double boxWidth;
    Double boxHeight;
    UUID currentDriverId;
    VehicleStatus status;
}