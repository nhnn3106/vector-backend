package iuh.fit.se.fleetservice.dto.incidents;

import iuh.fit.se.fleetservice.enums.IncidentStatus;
import jakarta.validation.constraints.NotNull;
import lombok.Data;

@Data
public class IncidentsStatusUpdateRequest {
    @NotNull(message = "Incident status is required")
    private IncidentStatus incidentStatus;
}
