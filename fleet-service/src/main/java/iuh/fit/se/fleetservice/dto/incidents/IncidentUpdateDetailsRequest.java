package iuh.fit.se.fleetservice.dto.incidents;

import lombok.Data;

@Data
public class IncidentUpdateDetailsRequest {
    private String description;
    private String evidenceImages;
}
