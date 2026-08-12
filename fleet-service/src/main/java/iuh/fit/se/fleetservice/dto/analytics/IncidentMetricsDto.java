package iuh.fit.se.fleetservice.dto.analytics;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class IncidentMetricsDto {
    private long totalIncidents;
    private long reportedIncidents;
    private long processingIncidents;
    private long resolvedIncidents;
    private long lowSeverityIncidents;
    private long mediumSeverityIncidents;
    private long highSeverityIncidents;
    private long criticalSeverityIncidents;
}
