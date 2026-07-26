package iuh.fit.se.fleetservice.dto.drivers;

import iuh.fit.se.fleetservice.enums.DriverStatus;
import lombok.Builder;
import lombok.Value;

import java.util.UUID;

@Value
@Builder
public class DriverResponse {
    UUID id;
    UUID userId;
    String licenseNumber;
    UUID currentVehicleId;
    DriverStatus status;
}