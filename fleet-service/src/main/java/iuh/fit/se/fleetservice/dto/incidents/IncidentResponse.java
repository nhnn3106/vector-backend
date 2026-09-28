package iuh.fit.se.fleetservice.dto.incidents;

import java.time.LocalDateTime;
import java.util.UUID;

import iuh.fit.se.fleetservice.enums.DriverConfirmationStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.Severity;
import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.Builder;
import lombok.Value;

@Value
@Builder
public class IncidentResponse {
    UUID id;

    UUID driverId;

    String driverName;

    String driverPhone;

    String driverNationalId;

    UUID vehicleId;

    String vehiclePlateNumber;

    String vehicleBrand;

    VehicleType vehicleType;

    UUID taskId;

    UUID orderId;

    IncidentType incidentType;

    Severity severity;

    String description;

    Double lat;
    Double lng;

    String evidenceImages;

    IncidentStatus status;

    LocalDateTime createdAt;

    LocalDateTime resolvedAt;

    DriverConfirmationStatus driverConfirmationStatus;

    LocalDateTime driverConfirmationDeadline;
}
