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
    private long totalVehicles;
    private long activeVehicles;
    private long availableVehicles;
    private long maintenanceVehicles;
}
