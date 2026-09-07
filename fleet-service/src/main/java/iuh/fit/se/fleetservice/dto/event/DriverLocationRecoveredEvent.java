package iuh.fit.se.fleetservice.dto.event;

import java.time.Instant;

public class DriverLocationRecoveredEvent {
    private String driverId;
    private Instant timestamp;

    public DriverLocationRecoveredEvent() {
    }

    public String getDriverId() {
        return driverId;
    }

    public void setDriverId(String driverId) {
        this.driverId = driverId;
    }

    public Instant getTimestamp() {
        return timestamp;
    }

    public void setTimestamp(Instant timestamp) {
        this.timestamp = timestamp;
    }
}
