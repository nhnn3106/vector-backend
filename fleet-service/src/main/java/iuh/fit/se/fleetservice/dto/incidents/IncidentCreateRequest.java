package iuh.fit.se.fleetservice.dto.incidents;

import java.util.UUID;

import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.Severity;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Data;

@Data
public class IncidentCreateRequest {
    @NotNull(message = "Driver is required!")
    private UUID driverId;

    @NotNull(message = "Task is required!")
    private UUID taskId;

    private UUID vehicleId;

    @NotNull(message = "Incident type is required!")
    private IncidentType incidentType;

    @NotNull(message = "Severity is required!")
    private Severity severity;

    @NotBlank(message = "Description is required!")
    private String description;

    @NotNull(message = "Latitude is required!")
    private Double lat;
    @NotNull(message = "Longitude is required!")
    private Double lng;
    @NotNull(message = "Evidence image is required!")
    private String evidenceImages;
}
