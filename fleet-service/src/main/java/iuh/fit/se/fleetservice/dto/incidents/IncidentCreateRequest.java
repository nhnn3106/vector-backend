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

    /** Optional: not every incident happens mid-task (e.g. breakdown while idle between stops). */
    private UUID taskId;

    private UUID vehicleId;

    @NotNull(message = "Incident type is required!")
    private IncidentType incidentType;

    @NotNull(message = "Severity is required!")
    private Severity severity;

    @NotBlank(message = "Description is required!")
    private String description;

    /** Optional: driver app may fail to get a GPS fix (no permission, indoors...). Reporting must not be blocked on it. */
    private Double lat;
    private Double lng;
    @NotNull(message = "Evidence image is required!")
    private String evidenceImages;
}
