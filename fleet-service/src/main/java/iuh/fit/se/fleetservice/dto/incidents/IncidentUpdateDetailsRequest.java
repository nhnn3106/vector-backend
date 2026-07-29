package iuh.fit.se.fleetservice.dto.incidents;

import iuh.fit.se.fleetservice.enums.Severity;
import lombok.Data;

@Data
public class IncidentUpdateDetailsRequest {
    private Severity severity;
    private String description;
    private String evidenceImages;
}
