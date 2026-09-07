package iuh.fit.se.fleetservice.dto.analytics;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class FleetMetricsDto {
    private long totalDrivers;
    private long activeDrivers;
    private long idleDrivers;
    private long suspendedDrivers;
    /** Drivers locked out with an open accident incident (DriverStatus.INCIDENT) — kept separate so the other three buckets plus this one still sum to totalDrivers. */
    private long incidentDrivers;
    private long totalVehicles;
    private long activeVehicles;
    private long availableVehicles;
    private long maintenanceVehicles;
}
