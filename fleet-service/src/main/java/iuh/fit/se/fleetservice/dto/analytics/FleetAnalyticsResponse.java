package iuh.fit.se.fleetservice.dto.analytics;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class FleetAnalyticsResponse {
    private TaskMetricsDto taskMetrics;
    private FleetMetricsDto fleetMetrics;
    private IncidentMetricsDto incidentMetrics;
    private LocalDateTime generatedAt;
}
