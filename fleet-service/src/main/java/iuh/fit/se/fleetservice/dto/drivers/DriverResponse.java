package iuh.fit.se.fleetservice.dto.drivers;

import java.time.LocalDate;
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
    String licenseClass;
    LocalDate licenseIssueDate;
    LocalDate licenseExpiryDate;
    String licenseFrontImageUrl;
    String licenseBackImageUrl;
    UUID currentVehicleId;
    DriverStatus status;
}