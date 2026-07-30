package iuh.fit.se.fleetservice.dto.incidents;

import iuh.fit.se.fleetservice.enums.IncidentStatus;
import lombok.Data;

@Data
public class IncidentChangeStatusRequest {
    private IncidentStatus incidentStatus;
}
