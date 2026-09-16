package iuh.fit.se.fleetservice.dto.incidents;

import java.time.LocalDateTime;
import java.util.UUID;

import iuh.fit.se.fleetservice.enums.DriverConfirmationStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.Severity;
import lombok.Builder;
import lombok.Value;

@Value
@Builder
public class IncidentResponse {
    UUID id;

    UUID driverId;

    UUID vehicleId;

    UUID taskId;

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
