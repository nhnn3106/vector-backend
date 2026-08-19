package iuh.fit.se.fleetservice.dto.drivers;

import java.util.UUID;

import iuh.fit.se.fleetservice.enums.DriverStatus;
import lombok.Builder;
import lombok.Value;

@Value
@Builder
public class DriverResponse {
    UUID id;
    UUID userId;
    String fullName;
    String phoneNumber;
    String licenseNumber;
    UUID currentVehicleId;
    DriverStatus status;
}